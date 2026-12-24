//! What the link needs of Windows: a security descriptor that lets this
//! process's user alone in, files made with it, the pipe's name and the
//! file that holds it, and a file's identity.
//!
//! Every object made here is made with the owner-only descriptor
//! `O:<this user's SID>D:P(A;;GA;;;<this user's SID>)` from its first
//! moment. Where that descriptor cannot be had, nothing is made: there is
//! never a fall back to the default one, which a folder's inherited entries
//! may widen. The owner is named, not left to the token's default: an
//! elevated process's default owner is the Administrators group.
//!
//! What the gateway connects to is held to the same: a pipe at the link's
//! name that is not this user's, closed to everyone else, is refused
//! before a word is written to it ([`check_server`]).

use std::ffi::OsStr;
use std::fs::File;
use std::io::{self, Write};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle};
use std::path::{Path, PathBuf};
use std::ptr::null_mut;
use std::sync::atomic::{AtomicU64, Ordering};

use windows_sys::core::PWSTR;
use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, LocalFree, ERROR_SUCCESS, HANDLE, HLOCAL, INVALID_HANDLE_VALUE,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, GetSecurityInfo,
    SDDL_REVISION_1, SE_KERNEL_OBJECT,
};
use windows_sys::Win32::Security::Cryptography::{
    BCryptGenRandom, BCRYPT_USE_SYSTEM_PREFERRED_RNG,
};
use windows_sys::Win32::Security::{
    AclSizeInformation, EqualSid, GetAce, GetAclInformation, GetTokenInformation, TokenUser,
    ACCESS_ALLOWED_ACE, ACE_HEADER, ACL, ACL_SIZE_INFORMATION, DACL_SECURITY_INFORMATION,
    OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID, SECURITY_ATTRIBUTES, TOKEN_QUERY,
    TOKEN_USER,
};
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, CREATE_ALWAYS,
    FILE_ATTRIBUTE_NORMAL, FILE_CREATION_DISPOSITION, FILE_GENERIC_READ, FILE_GENERIC_WRITE,
    FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_ALWAYS,
};
use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

/// What every pipe the hub serves the link on is named first.
pub(crate) const PIPE_PREFIX: &str = r"\\.\pipe\pill-gw-";

fn last_error(what: &str) -> io::Error {
    // SAFETY: GetLastError only reads this thread's last error code.
    let code = unsafe { GetLastError() };
    io::Error::new(
        io::Error::from_raw_os_error(code as i32).kind(),
        format!("{what} failed (Windows error {code})"),
    )
}

/// Frees what Windows allocated with `LocalAlloc` when it goes.
struct Local(HLOCAL);

impl Drop for Local {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: the pointer came from a call that allocates with
            // LocalAlloc (ConvertSidToStringSidW, GetSecurityInfo,
            // ConvertStringSecurityDescriptorToSecurityDescriptorW) and is
            // freed here once.
            unsafe { LocalFree(self.0) };
        }
    }
}

fn wide(text: &OsStr) -> Vec<u16> {
    text.encode_wide().chain(Some(0)).collect()
}

/// This process's user: its `TOKEN_USER`, the SID inside it.
struct User(Vec<u64>);

impl User {
    fn current() -> io::Result<User> {
        // SAFETY: the token handle is written by OpenProcessToken and closed
        // on every path after it succeeds; the buffer is as long as the
        // length passed, in u64s so the TOKEN_USER in it is aligned.
        unsafe {
            let mut token: HANDLE = null_mut();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
                return Err(last_error("OpenProcessToken"));
            }
            let mut len = 0u32;
            GetTokenInformation(token, TokenUser, null_mut(), 0, &mut len);
            let mut buf = vec![0u64; (len as usize).div_ceil(8).max(1)];
            let ok = GetTokenInformation(
                token,
                TokenUser,
                buf.as_mut_ptr().cast(),
                (buf.len() * 8) as u32,
                &mut len,
            );
            let error = last_error("GetTokenInformation");
            CloseHandle(token);
            if ok == 0 {
                return Err(error);
            }
            Ok(User(buf))
        }
    }

    fn sid(&self) -> PSID {
        // SAFETY: the buffer holds the TOKEN_USER GetTokenInformation wrote;
        // its SID points inside the same buffer, which lives as long as
        // `self`.
        unsafe { (*(self.0.as_ptr() as *const TOKEN_USER)).User.Sid }
    }

    /// The user's SID as `S-1-…`. An error where it cannot be read: never
    /// a stand-in.
    fn sid_text(&self) -> io::Result<String> {
        let mut text: PWSTR = null_mut();
        // SAFETY: the SID is valid while `self` lives; the string
        // ConvertSidToStringSidW gives is LocalAlloc'd, NUL-ended, read up
        // to its NUL and freed by `Local`.
        unsafe {
            if ConvertSidToStringSidW(self.sid(), &mut text) == 0 || text.is_null() {
                return Err(last_error("ConvertSidToStringSidW"));
            }
            let _text = Local(text.cast());
            let len = (0..).take_while(|&i| *text.add(i) != 0).count();
            let sid = String::from_utf16(std::slice::from_raw_parts(text, len)).map_err(|_| {
                io::Error::new(io::ErrorKind::InvalidData, "the user's SID is not text")
            })?;
            if !sid.starts_with("S-1-") {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "the user's SID is not a SID",
                ));
            }
            Ok(sid)
        }
    }
}

/// A security descriptor owned by this process's user, whose DACL lets
/// that user alone in, with every right, and inherits nothing (`P`:
/// protected).
pub(crate) struct OwnerOnly(Local);

impl OwnerOnly {
    pub(crate) fn new() -> io::Result<OwnerOnly> {
        let sid = User::current()?.sid_text()?;
        let sddl = wide(OsStr::new(&format!("O:{sid}D:P(A;;GA;;;{sid})")));
        let mut sd: PSECURITY_DESCRIPTOR = null_mut();
        // SAFETY: the SDDL is NUL-ended and lives for the call; the
        // descriptor it writes is LocalAlloc'd and freed by `Local`.
        let ok = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                SDDL_REVISION_1,
                &mut sd,
                null_mut(),
            )
        };
        if ok == 0 || sd.is_null() {
            return Err(last_error(
                "ConvertStringSecurityDescriptorToSecurityDescriptorW",
            ));
        }
        Ok(OwnerOnly(Local(sd)))
    }

    /// Attributes that give what is made with them this descriptor, and no
    /// handle a child inherits. They point into `self`: used while it lives.
    pub(crate) fn attributes(&self) -> SECURITY_ATTRIBUTES {
        SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: self.0 .0,
            bInheritHandle: 0,
        }
    }
}

/// Opens a file to read and write, made for its owner alone where it is
/// not there. One that is there keeps the DACL it has, as a Unix file
/// keeps its mode. Shared to read, write and delete, as std opens files:
/// so it may be renamed over, and renamed, while it is open.
fn open_private(path: &Path, disposition: FILE_CREATION_DISPOSITION) -> io::Result<File> {
    let owner_only = OwnerOnly::new()?;
    let attributes = owner_only.attributes();
    let name = wide(path.as_os_str());
    // SAFETY: the name is NUL-ended, and the attributes and the descriptor
    // they point to live for the call; the handle given back is owned by
    // the File made of it alone.
    unsafe {
        let handle = CreateFileW(
            name.as_ptr(),
            FILE_GENERIC_READ | FILE_GENERIC_WRITE,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            &attributes,
            disposition,
            FILE_ATTRIBUTE_NORMAL,
            null_mut(),
        );
        if handle == INVALID_HANDLE_VALUE {
            return Err(last_error("CreateFileW"));
        }
        Ok(File::from_raw_handle(handle))
    }
}

/// Opens the file at `path`, or makes it for its owner alone.
pub(crate) fn open_or_make_private(path: &Path) -> io::Result<File> {
    open_private(path, OPEN_ALWAYS)
}

/// Which file this is: its volume and its index on the volume, as Unix's
/// `(dev, ino)`.
pub(crate) fn file_id(file: &File) -> io::Result<(u32, u64)> {
    // SAFETY: the handle is the File's, open for the call; the structure is
    // written whole by it.
    unsafe {
        let mut info: BY_HANDLE_FILE_INFORMATION = std::mem::zeroed();
        if GetFileInformationByHandle(file.as_raw_handle(), &mut info) == 0 {
            return Err(last_error("GetFileInformationByHandle"));
        }
        Ok((
            info.dwVolumeSerialNumber,
            (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow),
        ))
    }
}

/// The identity of what is at `path` now.
pub(crate) fn path_id(path: &Path) -> io::Result<(u32, u64)> {
    file_id(&File::open(path)?)
}

/// An ACE that allows (`ACCESS_ALLOWED_ACE_TYPE`, which windows-sys keeps
/// in `System_SystemServices`).
const ACCESS_ALLOWED: u8 = 0;

/// Refuses the server end of a pipe unless it is this user's and closed to
/// everyone else: owned by this process's user, with a DACL (a missing
/// one lets everyone in) every entry of which allows that user alone.
/// Anything it cannot read, and any other entry (another account's, a
/// group's, a deny, an audit), is refused: so is a pipe made with the
/// default DACL, which lets SYSTEM and the Administrators in.
///
/// Called on the gateway's end, connected, before it writes a word: the
/// hub's pipe is made with [`OwnerOnly`], so a pipe at its name that is
/// not is someone else's, waiting where a hub that ended left its name
/// free.
pub(crate) fn check_server(pipe: &impl AsRawHandle) -> io::Result<()> {
    let user = User::current()?;
    let refused = |why: &str| {
        io::Error::new(
            io::ErrorKind::PermissionDenied,
            format!("the hub's pipe is not this user's alone: {why}"),
        )
    };
    let mut owner: PSID = null_mut();
    let mut dacl: *mut ACL = null_mut();
    let mut sd: PSECURITY_DESCRIPTOR = null_mut();
    // SAFETY: the handle is the pipe's, open for the call; the owner and
    // DACL it gives point inside the descriptor, LocalAlloc'd and freed by
    // `_sd` after the last use of either.
    let error = unsafe {
        GetSecurityInfo(
            pipe.as_raw_handle(),
            SE_KERNEL_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            &mut owner,
            null_mut(),
            &mut dacl,
            null_mut(),
            &mut sd,
        )
    };
    let _sd = Local(sd);
    if error != ERROR_SUCCESS {
        return Err(io::Error::new(
            io::Error::from_raw_os_error(error as i32).kind(),
            format!("the hub's pipe: its security could not be read (Windows error {error})"),
        ));
    }
    // SAFETY: both SIDs are valid while `_sd` and `user` live.
    if owner.is_null() || unsafe { EqualSid(owner, user.sid()) } == 0 {
        return Err(refused("another account owns it"));
    }
    if dacl.is_null() {
        return Err(refused("it has no access list, so everyone may open it"));
    }
    let mut size = ACL_SIZE_INFORMATION {
        AceCount: 0,
        AclBytesInUse: 0,
        AclBytesFree: 0,
    };
    // SAFETY: the DACL is valid while `_sd` lives; the structure is as long
    // as the length passed.
    let ok = unsafe {
        GetAclInformation(
            dacl,
            (&mut size as *mut ACL_SIZE_INFORMATION).cast(),
            std::mem::size_of::<ACL_SIZE_INFORMATION>() as u32,
            AclSizeInformation,
        )
    };
    if ok == 0 {
        return Err(last_error("GetAclInformation"));
    }
    for index in 0..size.AceCount {
        let mut ace: *mut std::ffi::c_void = null_mut();
        // SAFETY: the index is below the DACL's count; the entry points
        // inside the DACL, valid while `_sd` lives. An allowing entry is an
        // ACCESS_ALLOWED_ACE, its SID starting at `SidStart`, inside it.
        let theirs = unsafe {
            if GetAce(dacl, index, &mut ace) == 0 || ace.is_null() {
                return Err(last_error("GetAce"));
            }
            if (*(ace as *const ACE_HEADER)).AceType != ACCESS_ALLOWED {
                return Err(refused("its access list has an entry that is not an allow"));
            }
            let sid = std::ptr::addr_of!((*(ace as *const ACCESS_ALLOWED_ACE)).SidStart);
            EqualSid(sid as PSID, user.sid()) == 0
        };
        if theirs {
            return Err(refused("its access list lets another account in"));
        }
    }
    Ok(())
}

/// A name for a pipe no other has: this process, a count in it, and
/// sixteen random bytes, so another process cannot take it first.
pub(crate) fn pipe_name() -> io::Result<String> {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let mut random = [0u8; 16];
    // SAFETY: the buffer is as long as the length passed, and lives for the
    // call; the system's preferred generator needs no algorithm handle.
    let status = unsafe {
        BCryptGenRandom(
            null_mut(),
            random.as_mut_ptr(),
            random.len() as u32,
            BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        )
    };
    if status != 0 {
        return Err(io::Error::other(format!(
            "BCryptGenRandom failed ({status:#x})"
        )));
    }
    let hex: String = random.iter().map(|byte| format!("{byte:02x}")).collect();
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    Ok(format!("{PIPE_PREFIX}{}-{seq}-{hex}", std::process::id()))
}

/// Puts `text` in the file at `path`, whole, for its owner alone: written
/// to a new file beside it, made owner-only, then put in its place, so
/// whoever reads `path` reads the old text or the new, never a part.
pub(crate) fn write_private(path: &Path, text: &str) -> io::Result<()> {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let name = path.file_name().ok_or_else(|| {
        io::Error::new(io::ErrorKind::InvalidInput, "the link's file has no name")
    })?;
    let mut fresh = name.to_os_string();
    fresh.push(format!(
        ".{}.{}.new",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    let fresh: PathBuf = path.with_file_name(fresh);
    let written = (|| {
        let mut file = open_private(&fresh, CREATE_ALWAYS)?;
        file.write_all(text.as_bytes())?;
        file.flush()?;
        drop(file);
        std::fs::rename(&fresh, path)
    })();
    if written.is_err() {
        let _ = std::fs::remove_file(&fresh);
    }
    written
}

/// The pipe's name the file at `path` holds, if it is a link pipe's.
pub(crate) fn read_pipe_name(path: &Path) -> io::Result<String> {
    let text = std::fs::read_to_string(path)?;
    let name = text.trim();
    let rest = name.strip_prefix(PIPE_PREFIX).ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            "the link's file names no link pipe",
        )
    })?;
    let fine = !rest.is_empty()
        && rest.len() <= 200
        && rest.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
    if !fine {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "the link's file names no link pipe",
        ));
    }
    Ok(name.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pipe_name_is_the_links_and_never_the_same() {
        let one = pipe_name().unwrap();
        let two = pipe_name().unwrap();
        assert!(one.starts_with(PIPE_PREFIX));
        assert_ne!(one, two);
    }

    #[test]
    fn the_file_gives_back_the_name_written_and_refuses_another() {
        let path = std::env::temp_dir().join(format!("pill-gw-link-test-{}", std::process::id()));
        let name = pipe_name().unwrap();
        write_private(&path, &name).unwrap();
        assert_eq!(read_pipe_name(&path).unwrap(), name);
        write_private(&path, r"\\.\pipe\someone-else").unwrap();
        assert!(read_pipe_name(&path).is_err());
        let _ = std::fs::remove_file(&path);
    }
}
