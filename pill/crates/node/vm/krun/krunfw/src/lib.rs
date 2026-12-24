//! pill-krunfw: Pill's own kernel behind libkrunfw's ABI 6.
//!
//! libkrun v2.0.0 boots no external kernel file on Windows (its builder
//! reaches `unreachable!()` for one) and loads `libkrunfw.dll` instead
//! (`src/libkrun/src/api/payload.rs`), asking for two symbols:
//!
//! ```c
//! int   krunfw_get_version(void);                                       // 6
//! char *krunfw_get_kernel(uint64_t *load_addr, uint64_t *entry_addr, size_t *size);
//! ```
//!
//! `krunfw_get_kernel` gives the kernel already laid out as guest memory: a
//! host buffer libkrun copies to guest physical `load_addr`, then starts at
//! `entry_addr` (`Payload::KernelCopy`). So the vmlinux that
//! `PILL_KRUNFW_KERNEL` names (an x86_64 ELF64, the guest image's kernel) is
//! read once and flattened here: every PT_LOAD segment at its physical
//! address, in order, the gaps between them and each segment's .bss zeroed,
//! as libkrunfw's own bin2cbundle lays its kernel out. The buffer lives as
//! long as the process, like libkrunfw's static data.
//!
//! Nothing here panics across the C boundary: a failure is said on stderr
//! and answered with null, which libkrun turns into "krunfw_get_kernel
//! returned null".

use std::ffi::{OsString, c_char, c_int};
use std::sync::OnceLock;

/// The libkrunfw ABI libkrun v2.0.0 requires (`KRUNFW_ABI`).
pub const KRUNFW_ABI: c_int = 6;

/// The variable naming the kernel to give (set by pill-vm-krun).
pub const KERNEL_VAR: &str = "PILL_KRUNFW_KERNEL";

/// The most a laid-out kernel may take (256 MiB): what a corrupt or hostile
/// file can make this allocate.
pub const MOST: u64 = 256 << 20;

const PT_LOAD: u32 = 1;
const EM_X86_64: u16 = 62;

/// A kernel laid out as guest memory.
#[derive(Debug, PartialEq, Eq)]
pub struct Flat {
    /// Guest physical address of `image[0]`.
    pub load: u64,
    /// Guest physical address execution starts at.
    pub entry: u64,
    pub image: Vec<u8>,
}

fn field<const N: usize>(b: &[u8], at: usize) -> Result<[u8; N], String> {
    at.checked_add(N).and_then(|end| b.get(at..end)).map(|s| s.try_into().expect("N bytes")).ok_or_else(|| format!("the file is cut short at byte {at}"))
}
fn u16_at(b: &[u8], at: usize) -> Result<u16, String> {
    field::<2>(b, at).map(u16::from_le_bytes)
}
fn u32_at(b: &[u8], at: usize) -> Result<u32, String> {
    field::<4>(b, at).map(u32::from_le_bytes)
}
fn u64_at(b: &[u8], at: usize) -> Result<u64, String> {
    field::<8>(b, at).map(u64::from_le_bytes)
}

struct Segment {
    offset: u64,
    vaddr: u64,
    paddr: u64,
    filesz: u64,
    memsz: u64,
}

/// Lays out an x86_64 ELF64 kernel's PT_LOAD segments by physical address.
pub fn flatten(elf: &[u8]) -> Result<Flat, String> {
    if elf.get(0..4) != Some(b"\x7fELF") {
        return Err("not an ELF file".into());
    }
    if elf.get(4) != Some(&2) || elf.get(5) != Some(&1) {
        return Err("not a 64-bit little-endian ELF (EI_CLASS 2, EI_DATA 1)".into());
    }
    let machine = u16_at(elf, 18)?;
    if machine != EM_X86_64 {
        return Err(format!("not an x86_64 kernel (e_machine {machine})"));
    }
    let e_entry = u64_at(elf, 24)?;
    let phoff = usize::try_from(u64_at(elf, 32)?).map_err(|_| "e_phoff is out of range")?;
    let phentsize = usize::from(u16_at(elf, 54)?);
    let phnum = usize::from(u16_at(elf, 56)?);
    if phentsize < 56 {
        return Err(format!("program headers of {phentsize} bytes, not 56"));
    }
    let mut segments = Vec::new();
    for i in 0..phnum {
        let ph = i.checked_mul(phentsize).and_then(|o| o.checked_add(phoff)).ok_or("the program headers overflow")?;
        if u32_at(elf, ph)? != PT_LOAD {
            continue;
        }
        let s = Segment { offset: u64_at(elf, ph + 8)?, vaddr: u64_at(elf, ph + 16)?, paddr: u64_at(elf, ph + 24)?, filesz: u64_at(elf, ph + 32)?, memsz: u64_at(elf, ph + 40)? };
        if s.filesz > s.memsz {
            return Err(format!("PT_LOAD {i} has more file bytes ({}) than memory ({})", s.filesz, s.memsz));
        }
        if s.offset.checked_add(s.filesz).is_none_or(|end| end > elf.len() as u64) {
            return Err(format!("PT_LOAD {i} reaches past the end of the file"));
        }
        if s.paddr.checked_add(s.memsz).is_none() || s.vaddr.checked_add(s.memsz).is_none() {
            return Err(format!("PT_LOAD {i} wraps the address space"));
        }
        if s.memsz > 0 {
            segments.push(s);
        }
    }
    if segments.is_empty() {
        return Err("no PT_LOAD segment".into());
    }
    segments.sort_by_key(|s| s.paddr);
    for pair in segments.windows(2) {
        if pair[1].paddr < pair[0].paddr + pair[0].memsz {
            return Err(format!("PT_LOAD segments overlap at {:#x}", pair[1].paddr));
        }
    }
    let load = segments[0].paddr;
    let last = segments.last().expect("one at least");
    let end = last.paddr + last.memsz;
    if end - load > MOST {
        return Err(format!("the kernel lays out to {} bytes, over the {MOST} allowed", end - load));
    }
    let mut image = vec![0u8; (end - load) as usize];
    for s in &segments {
        let at = (s.paddr - load) as usize;
        let from = s.offset as usize;
        image[at..at + s.filesz as usize].copy_from_slice(&elf[from..from + s.filesz as usize]);
    }
    // vmlinux's e_entry is physical on x86_64 (startup_64), inside a
    // segment (never in a zeroed gap between two); one that is virtual is
    // moved to the physical address of the segment holding it.
    let entry = if segments.iter().any(|s| e_entry >= s.paddr && e_entry - s.paddr < s.memsz) {
        e_entry
    } else {
        segments.iter().find(|s| e_entry >= s.vaddr && e_entry - s.vaddr < s.memsz).map(|s| s.paddr + (e_entry - s.vaddr)).ok_or_else(|| format!("the entry {e_entry:#x} is in no PT_LOAD segment"))?
    };
    Ok(Flat { load, entry, image })
}

/// Reads and lays out the kernel `var` names (the value of KERNEL_VAR).
pub fn load(var: Option<OsString>) -> Result<Flat, String> {
    let path = var.filter(|v| !v.is_empty()).ok_or_else(|| format!("{KERNEL_VAR} is not set"))?;
    let path = std::path::PathBuf::from(path);
    let said = |e: &dyn std::fmt::Display| format!("{}: {e}", path.display());
    let mut file = std::fs::File::open(&path).map_err(|e| said(&e))?;
    // Measured before it is read: a file over the ceiling is never loaded.
    let len = file.metadata().map_err(|e| said(&e))?.len();
    if len > MOST {
        return Err(said(&format!("the file is {len} bytes, over the {MOST} allowed")));
    }
    let bytes = read_most(&mut file, len, MOST).map_err(|e| said(&e))?;
    flatten(&bytes).map_err(|e| said(&e))
}

/// Reads `from` whole, but never more than one byte over `most`: a file
/// that grew after it was measured is still read bounded, and refused.
fn read_most(from: &mut impl std::io::Read, len: u64, most: u64) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::with_capacity(len.min(most) as usize);
    std::io::Read::read_to_end(&mut std::io::Read::take(&mut *from, most.saturating_add(1)), &mut bytes).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > most {
        return Err(format!("the file grew past the {most} bytes allowed while it was read"));
    }
    Ok(bytes)
}

static KERNEL: OnceLock<Result<Flat, String>> = OnceLock::new();

/// libkrunfw ABI: the version libkrun checks first.
#[unsafe(no_mangle)]
pub extern "C" fn krunfw_get_version() -> c_int {
    KRUNFW_ABI
}

/// libkrunfw ABI: the laid-out kernel, its guest physical load address,
/// entry and size; null (with the reason on stderr) when there is none.
///
/// # Safety
/// Each pointer is null or valid for one write (libkrun passes its locals).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn krunfw_get_kernel(load_addr: *mut u64, entry_addr: *mut u64, size: *mut usize) -> *mut c_char {
    if load_addr.is_null() || entry_addr.is_null() || size.is_null() {
        eprintln!("pill-krunfw: krunfw_get_kernel was given a null pointer");
        return std::ptr::null_mut();
    }
    match KERNEL.get_or_init(|| load(std::env::var_os(KERNEL_VAR))) {
        Ok(flat) => {
            // SAFETY: the caller's pointers, checked not null above.
            unsafe {
                *load_addr = flat.load;
                *entry_addr = flat.entry;
                *size = flat.image.len();
            }
            // libkrun only copies from it.
            flat.image.as_ptr().cast_mut().cast()
        }
        Err(why) => {
            eprintln!("pill-krunfw: {why}");
            std::ptr::null_mut()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const K: u64 = 0xffff_ffff_8000_0000;

    /// An ELF64 x86_64 file with these PT_LOAD segments (paddr, vaddr,
    /// bytes, memsz) and entry.
    fn elf(entry: u64, segments: &[(u64, u64, &[u8], u64)]) -> Vec<u8> {
        let phoff = 64u64;
        let data_at = phoff + 56 * segments.len() as u64;
        let mut f = vec![0u8; data_at as usize];
        f[0..4].copy_from_slice(b"\x7fELF");
        f[4] = 2;
        f[5] = 1;
        f[6] = 1;
        f[16..18].copy_from_slice(&2u16.to_le_bytes());
        f[18..20].copy_from_slice(&EM_X86_64.to_le_bytes());
        f[24..32].copy_from_slice(&entry.to_le_bytes());
        f[32..40].copy_from_slice(&phoff.to_le_bytes());
        f[54..56].copy_from_slice(&56u16.to_le_bytes());
        f[56..58].copy_from_slice(&(segments.len() as u16).to_le_bytes());
        let mut off = data_at;
        for (i, (paddr, vaddr, bytes, memsz)) in segments.iter().enumerate() {
            let ph = (phoff + 56 * i as u64) as usize;
            f[ph..ph + 4].copy_from_slice(&PT_LOAD.to_le_bytes());
            f[ph + 8..ph + 16].copy_from_slice(&off.to_le_bytes());
            f[ph + 16..ph + 24].copy_from_slice(&vaddr.to_le_bytes());
            f[ph + 24..ph + 32].copy_from_slice(&paddr.to_le_bytes());
            f[ph + 32..ph + 40].copy_from_slice(&(bytes.len() as u64).to_le_bytes());
            f[ph + 40..ph + 48].copy_from_slice(&memsz.to_le_bytes());
            off += bytes.len() as u64;
        }
        for (_, _, bytes, _) in segments {
            f.extend_from_slice(bytes);
        }
        f
    }

    #[test]
    fn segments_land_at_their_physical_addresses_with_gaps_and_bss_zeroed() {
        // Given out of order: laid out by physical address all the same.
        let f = elf(0x100_0000, &[(0x100_0010, K + 0x100_0010, b"DATA", 8), (0x100_0000, K + 0x100_0000, b"TEXT", 4)]);
        let flat = flatten(&f).unwrap();
        assert_eq!((flat.load, flat.entry), (0x100_0000, 0x100_0000));
        assert_eq!(flat.image, b"TEXT\0\0\0\0\0\0\0\0\0\0\0\0DATA\0\0\0\0");
    }

    #[test]
    fn a_virtual_entry_moves_to_its_physical_address() {
        let f = elf(K + 0x100_0002, &[(0x100_0000, K + 0x100_0000, b"TEXT", 4)]);
        assert_eq!(flatten(&f).unwrap().entry, 0x100_0002);
        let f = elf(K + 0x200_0000, &[(0x100_0000, K + 0x100_0000, b"TEXT", 4)]);
        assert!(flatten(&f).unwrap_err().contains("in no PT_LOAD segment"));
    }

    #[test]
    fn an_entry_in_the_gap_between_segments_is_refused() {
        let f = elf(0x100_0008, &[(0x100_0000, 0x100_0000, b"TEXT", 4), (0x100_0010, 0x100_0010, b"DATA", 4)]);
        assert!(flatten(&f).unwrap_err().contains("in no PT_LOAD segment"));
        let f = elf(0x100_0012, &[(0x100_0000, 0x100_0000, b"TEXT", 4), (0x100_0010, 0x100_0010, b"DATA", 4)]);
        assert_eq!(flatten(&f).unwrap().entry, 0x100_0012);
    }

    #[test]
    fn a_file_over_the_ceiling_is_refused_before_it_is_read() {
        let dir = std::env::temp_dir().join(format!("pill-krunfw-big-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("vmlinux");
        // Sparse: nothing is written, and nothing would be read.
        std::fs::File::create(&path).unwrap().set_len(MOST + 1).unwrap();
        let err = load(Some(path.clone().into())).unwrap_err();
        assert!(err.contains("over the") && err.contains(&(MOST + 1).to_string()), "{err}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_file_that_grows_past_the_ceiling_while_read_is_refused() {
        let mut grown = std::io::Cursor::new(vec![0u8; 17]);
        assert!(read_most(&mut grown, 8, 16).unwrap_err().contains("grew past the 16 bytes"));
        assert_eq!(grown.position(), 17, "read one byte over, no more");
        let mut grown = std::io::Cursor::new(vec![0u8; 64]);
        assert!(read_most(&mut grown, 8, 16).is_err());
        assert_eq!(grown.position(), 17, "a far larger file is still read one byte over, no more");
        assert_eq!(read_most(&mut std::io::Cursor::new(vec![7u8; 16]), 16, 16).unwrap(), vec![7u8; 16]);
    }

    #[test]
    fn what_is_not_a_sound_x86_64_kernel_is_refused() {
        assert!(flatten(b"MZ").unwrap_err().contains("not an ELF"));
        assert!(flatten(b"\x7fELF").unwrap_err().contains("64-bit"));
        let mut f = elf(0x1000, &[(0x1000, 0x1000, b"x", 1)]);
        f[18] = 183; // aarch64
        assert!(flatten(&f).unwrap_err().contains("x86_64"));
        let mut f = elf(0x1000, &[(0x1000, 0x1000, b"xyz", 3)]);
        f.truncate(f.len() - 1);
        assert!(flatten(&f).unwrap_err().contains("past the end"));
        let f = elf(0x1000, &[(0x1000, 0x1000, b"xyz", 2)]);
        assert!(flatten(&f).unwrap_err().contains("more file bytes"));
        let f = elf(0x1000, &[(u64::MAX - 1, 0x1000, b"x", 4)]);
        assert!(flatten(&f).unwrap_err().contains("wraps"));
        let f = elf(0x1000, &[(0x1000, 0x1000, b"ab", 8), (0x1004, 0x1004, b"cd", 2)]);
        assert!(flatten(&f).unwrap_err().contains("overlap"));
        let f = elf(0x1000, &[(0x1000, 0x1000, b"x", MOST + 1)]);
        assert!(flatten(&f).unwrap_err().contains("over the"));
        let f = elf(0x1000, &[]);
        assert!(flatten(&f).unwrap_err().contains("no PT_LOAD"));
        let mut f = elf(0x1000, &[(0x1000, 0x1000, b"x", 1)]);
        f[32..40].copy_from_slice(&u64::MAX.to_le_bytes());
        assert!(flatten(&f).is_err(), "program headers past the end");
    }

    #[test]
    fn a_missing_or_unreadable_kernel_is_said() {
        assert!(load(None).unwrap_err().contains("PILL_KRUNFW_KERNEL is not set"));
        assert!(load(Some(OsString::new())).unwrap_err().contains("is not set"));
        assert!(load(Some("/nonexistent/vmlinux".into())).unwrap_err().contains("/nonexistent/vmlinux"));
    }

    #[test]
    fn a_null_pointer_is_answered_with_null_and_nothing_written() {
        let mut size = 7usize;
        // SAFETY: nulls and one valid local.
        let p = unsafe { krunfw_get_kernel(std::ptr::null_mut(), std::ptr::null_mut(), &mut size) };
        assert!(p.is_null());
        assert_eq!(size, 7);
    }

    #[test]
    fn the_abi_answers_as_libkrun_expects() {
        assert_eq!(krunfw_get_version(), 6);
        let dir = std::env::temp_dir().join(format!("pill-krunfw-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("vmlinux");
        std::fs::write(&path, elf(0x100_0000, &[(0x100_0000, K + 0x100_0000, b"KERNEL", 16)])).unwrap();
        // SAFETY: no other test of this crate reads or writes the environment.
        unsafe { std::env::set_var(KERNEL_VAR, &path) };
        let (mut load_addr, mut entry_addr, mut size) = (0u64, 0u64, 0usize);
        // SAFETY: valid locals.
        let p = unsafe { krunfw_get_kernel(&mut load_addr, &mut entry_addr, &mut size) };
        assert!(!p.is_null());
        assert_eq!((load_addr, entry_addr, size), (0x100_0000, 0x100_0000, 16));
        // SAFETY: `size` bytes, alive for the process.
        assert_eq!(unsafe { std::slice::from_raw_parts(p.cast::<u8>(), 6) }, b"KERNEL");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
