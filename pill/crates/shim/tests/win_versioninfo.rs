//! The version resource Pill's Windows programs carry
//! (`pill/crates/win_versioninfo.rs`, which build scripts `include!`): the
//! file's own bytes, read back as Windows reads them. Here, in the smallest
//! crate with one, on every system: what a linker makes of it is
//! `pill/scripts/check-windows-crt.py --check-versioninfo`'s to check.

#![allow(dead_code)] // what a build script alone calls

include!("../../build_version.rs");
include!("../../win_versioninfo.rs");

fn u16_at(b: &[u8], at: usize) -> u16 {
    u16::from_le_bytes(b[at..at + 2].try_into().unwrap())
}

fn u32_at(b: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(b[at..at + 4].try_into().unwrap())
}

/// A block of a version resource, its own reading of the bytes.
struct Block {
    key: String,
    text: bool,
    value: Vec<u8>,
    inner: Vec<Block>,
}

impl Block {
    fn read(b: &[u8], at: usize) -> Block {
        assert_eq!(at % 4, 0, "a block starts on 4 bytes");
        let (end, size, text) = (at + usize::from(u16_at(b, at)), usize::from(u16_at(b, at + 2)), u16_at(b, at + 4) == 1);
        let units: Vec<u16> = (at + 6..end).step_by(2).map(|i| u16_at(b, i)).take_while(|u| *u != 0).collect();
        let from = (at + 6 + 2 * units.len() + 2).next_multiple_of(4);
        let to = from + if text { 2 * size } else { size };
        assert!(to <= end || size == 0, "a value within its block");
        let mut inner = Vec::new();
        let mut next = to.next_multiple_of(4);
        while next < end {
            assert!(b[to..next].iter().all(|byte| *byte == 0) || !inner.is_empty(), "padding of zeroes");
            inner.push(Block::read(b, next));
            next = (next + usize::from(u16_at(b, next))).next_multiple_of(4);
        }
        Block { key: String::from_utf16(&units).unwrap(), text, value: if size == 0 { Vec::new() } else { b[from..to].to_vec() }, inner }
    }

    fn child(&self, key: &str) -> &Block {
        self.inner.iter().find(|block| block.key == key).unwrap_or_else(|| panic!("no {key} in {}", self.key))
    }

    /// A string's value, which ends in one NUL.
    fn string(&self) -> String {
        assert!(self.text);
        let units: Vec<u16> = self.value.as_chunks::<2>().0.iter().map(|two| u16::from_le_bytes(*two)).collect();
        let (end, text) = units.split_last().expect("a value");
        assert_eq!(*end, 0);
        String::from_utf16(text).unwrap()
    }
}

fn strings(version: &str, program: &str) -> Vec<(String, String)> {
    let info = version_info(version, program);
    let root = Block::read(&info, 0);
    let table = root.child("StringFileInfo").child("040904B0");
    table.inner.iter().map(|block| (block.key.clone(), block.string())).collect()
}

#[test]
fn a_program_says_who_made_it_and_what_it_is() {
    let want = [
        ("CompanyName", "Pill Technologies OÜ"),
        ("FileDescription", "Pill Hub"),
        ("FileVersion", "1.0.3.0"),
        ("InternalName", "pill-hub"),
        ("LegalCopyright", "Copyright © 2026 Pill Technologies OÜ"),
        ("OriginalFilename", "pill-hub.exe"),
        ("ProductName", "Pill"),
        ("ProductVersion", "1.0.3-redpill.1"),
    ];
    assert_eq!(strings("1.0.3-redpill.1", "pill-hub"), want.map(|(key, value)| (key.to_owned(), value.to_owned())));
}

#[test]
fn the_fixed_part_and_the_language_are_as_windows_reads_them() {
    let info = version_info("1.20.300", "pill");
    assert_eq!(info.len(), usize::from(u16_at(&info, 0)), "its length is all of it");
    let root = Block::read(&info, 0);
    assert_eq!((root.key.as_str(), root.text, root.value.len()), ("VS_VERSION_INFO", false, 52));
    let fixed: Vec<u32> = (0..13).map(|i| u32_at(&root.value, 4 * i)).collect();
    let (high, low) = (1 << 16 | 20, 300 << 16);
    assert_eq!(fixed, [0xFEEF_04BD, 0x0001_0000, high, low, high, low, 0x3F, 0, 0x0004_0004, 1, 0, 0, 0]);
    assert_eq!(root.child("VarFileInfo").child("Translation").value, [0x09, 0x04, 0xB0, 0x04]);
}

#[test]
fn the_file_is_an_empty_entry_and_the_version() {
    let (info, res) = (version_info("1.0.2", "pill-node"), version_res("1.0.2", "pill-node"));
    let mut want = vec![0u8; 32];
    want[4] = 32;
    for at in [8, 12] {
        want[at..at + 2].fill(0xFF);
    }
    assert_eq!(res[..32], want);
    assert_eq!((u32_at(&res, 32), u32_at(&res, 36)), (info.len() as u32, 32));
    // RT_VERSION, 1, in en-US.
    assert_eq!((u32_at(&res, 40), u32_at(&res, 44), u16_at(&res, 54)), (0x0010_FFFF, 0x0001_FFFF, 0x0409));
    assert_eq!(res[64..64 + info.len()], info);
    assert_eq!(res.len(), (64 + info.len()).next_multiple_of(4));
}

#[test]
fn every_program_has_one_whatever_the_length_of_its_name() {
    for (program, description) in WINDOWS_PROGRAMS {
        let read = strings("0.1.0", program);
        assert!(read.contains(&("FileDescription".into(), (*description).into())), "{program}");
        assert!(read.contains(&("OriginalFilename".into(), format!("{program}.exe"))), "{program}");
        assert_eq!(version_res("0.1.0", program), version_res("0.1.0", program), "{program}: the same bytes each time");
    }
}

#[test]
fn every_program_the_windows_app_carries_is_named() {
    let conf = include_str!("../../../desktop/tauri.windows.conf.json");
    let conf: serde_json::Value = serde_json::from_str(conf).unwrap();
    let carried: Vec<&str> = conf["bundle"]["externalBin"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().trim_start_matches("binaries/")).collect();
    assert!(carried.len() > 20);
    for program in carried {
        // Cua's own, and Go's (pill/crates/node/vm/net/internal/tools/winres).
        if !matches!(program, "cua-driver" | "pill-vm-net") {
            assert!(WINDOWS_PROGRAMS.iter().any(|(name, _)| *name == program), "{program} is not in win_versioninfo.rs");
        }
    }
}

#[test]
#[should_panic(expected = "0 to 65535")]
fn a_part_windows_has_no_room_for_stops_the_build() {
    version_info("1.65536.0", "pill");
}

#[test]
#[should_panic(expected = "no description")]
fn so_does_a_program_nobody_described() {
    version_info("1.0.0", "pill-other");
}
