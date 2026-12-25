//! Private local endpoints between the node and the helpers it starts (the
//! shim that keeps a process alive across a node restart, the VM helper):
//! reachable by this user on this machine alone.
//!
//! - Unix: Unix domain sockets in an owner-only folder.
//! - Windows ([`windows`], W1e): named pipes, each named per user and key
//!   ([`pipe_name`]: `\\.\pipe\pill-<purpose>-<user16>-<key32>`, hashes of the
//!   user's SID and of the key, so a socket's path of any length maps to a
//!   pipe name of fixed length), made with a protected owner-only DACL,
//!   `PIPE_REJECT_REMOTE_CLIENTS` and `FILE_FLAG_FIRST_PIPE_INSTANCE` (a name
//!   another process holds is refused as `AddrInUse`); every client checked
//!   to be this user (`ImpersonateNamedPipeClient`), and every server checked
//!   by its pipe's owner and DACL before a byte is sent to it. An `AF_UNIX`
//!   stream adapter only where a peer speaks nothing else (libkrun's exec and
//!   network sockets).
//! - The hub's own local sockets are pipes too, named by a pointer file:
//!   [`hub_pipe`].

use std::ffi::{OsStr, OsString};
use std::io;
use std::path::PathBuf;

use crate::PlatformCapability;

pub mod hub_pipe;
#[cfg(windows)]
pub mod windows;

/// A local endpoint's name: a socket path on Unix (which need not be UTF-8),
/// a pipe name (`\\.\pipe\…`) on Windows. Made by the backend from a
/// purpose and an id, never from user input.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Endpoint(pub OsString);

impl Endpoint {
    pub fn as_os_str(&self) -> &OsStr {
        &self.0
    }
}

impl From<OsString> for Endpoint {
    fn from(name: OsString) -> Self {
        Endpoint(name)
    }
}

impl From<PathBuf> for Endpoint {
    fn from(path: PathBuf) -> Self {
        Endpoint(path.into_os_string())
    }
}

impl From<String> for Endpoint {
    fn from(name: String) -> Self {
        Endpoint(name.into())
    }
}

/// Private local endpoints.
pub trait LocalTransport {
    /// A connected stream (sync or async, as the backend chooses).
    type Stream;
    /// A bound endpoint that accepts streams.
    type Listener;

    /// This backend's capability (held under [`capability()`]).
    fn capability(&self) -> PlatformCapability;

    /// The endpoint for `purpose` (`shim`, `vm-helper`) and `id`, private to
    /// this user.
    fn endpoint(&self, purpose: &str, id: &str) -> io::Result<Endpoint>;

    /// Binds `endpoint`, refusing one another process holds.
    fn bind(&self, endpoint: &Endpoint) -> io::Result<Self::Listener>;

    /// Connects to `endpoint`, checking its server is this user's.
    fn connect(&self, endpoint: &Endpoint) -> io::Result<Self::Stream>;
}

/// A purpose (`shim`, `vm-helper`) as a pipe's name may hold it: ASCII
/// letters, digits, `-` and `_`, never empty.
pub fn check_purpose(purpose: &str) -> io::Result<()> {
    if purpose.is_empty() || purpose.len() > 32 || !purpose.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, format!("{purpose:?} is not a local endpoint's purpose (ASCII letters, digits, `-`, `_`)")));
    }
    Ok(())
}

/// A path as a pipe's key: absolute, its verbatim prefix (`\\?\`, `\\?\UNC\`)
/// taken off, `/` read as `\`, every letter lower case, so one file named
/// two ways (`C:\Foo\a.sock`, `\\?\c:\foo\a.sock`) is one key. Refused: a
/// relative path, a NUL.
pub fn path_key(path: &std::path::Path) -> io::Result<String> {
    let text = path.to_string_lossy();
    if text.contains('\0') {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "a path with a NUL in it"));
    }
    let text = text.replace('/', "\\");
    let text = if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        rest.to_owned()
    } else {
        text
    };
    let absolute = text.starts_with(r"\\") || (text.as_bytes().first().is_some_and(u8::is_ascii_alphabetic) && text.as_bytes().get(1..3) == Some(b":\\".as_slice()));
    if !absolute {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, format!("{} is not a full path", path.display())));
    }
    Ok(text.to_lowercase())
}

/// The pipe a purpose and key map to for the user whose SID is `sid`:
/// `\\.\pipe\pill-<purpose>-<16 hex of the SID's SHA-256>-<32 hex of the
/// key's>`, at most 81 characters whatever the key's length.
pub fn pipe_name(purpose: &str, sid: &str, key: &str) -> io::Result<String> {
    check_purpose(purpose)?;
    Ok(format!(r"\\.\pipe\pill-{purpose}-{}-{}", crate::sha256::hex_prefix(sid.as_bytes(), 16), crate::sha256::hex_prefix(key.as_bytes(), 32)))
}

/// This build's ceiling for local transport on this OS.
pub fn capability() -> PlatformCapability {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        PlatformCapability::Available
    }
    #[cfg(windows)]
    {
        PlatformCapability::Available
    }
    #[cfg(all(unix, not(any(target_os = "macos", target_os = "linux"))))]
    {
        crate::not_on_this_unix("local transport")
    }
    #[cfg(not(any(unix, windows)))]
    {
        PlatformCapability::unavailable("local transport is built for Unix and Windows only")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoint_takes_any_os_name() {
        let path = PathBuf::from("/run/user/501/pill/shim-1.sock");
        assert_eq!(Endpoint::from(path.clone()).as_os_str(), path.as_os_str());
        assert_eq!(Endpoint::from(String::from("shim")), Endpoint(OsString::from("shim")));
        #[cfg(unix)]
        {
            use std::os::unix::ffi::OsStringExt;
            let raw = OsString::from_vec(vec![b's', 0xff, b'k']);
            assert_eq!(Endpoint::from(raw.clone()).0, raw);
        }
    }

    #[test]
    fn a_path_is_one_key_however_it_is_spelled() {
        let key = |p: &str| path_key(std::path::Path::new(p)).unwrap();
        assert_eq!(key(r"C:\Users\Ana\Pill\shims\a.sock"), r"c:\users\ana\pill\shims\a.sock");
        assert_eq!(key(r"\\?\C:\Users\Ana\Pill\shims\a.sock"), key(r"c:/users/ana/pill/shims/a.sock"));
        assert_eq!(key(r"\\?\UNC\host\share\x.sock"), r"\\host\share\x.sock");
        for bad in ["relative.sock", r"C:relative.sock", r"\rooted.sock", "a\0b"] {
            assert!(path_key(std::path::Path::new(bad)).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn a_pipe_name_is_per_user_per_key_and_of_fixed_length() {
        let long = format!(r"c:\{}\x.sock", "deep\\".repeat(80));
        let a = pipe_name("shim", "S-1-5-21-1-2-3-1001", r"c:\a.sock").unwrap();
        assert!(a.starts_with(r"\\.\pipe\pill-shim-"), "{a}");
        assert_eq!(a.len(), r"\\.\pipe\pill-shim-".len() + 16 + 1 + 32);
        assert_eq!(pipe_name("shim", "S-1-5-21-1-2-3-1001", &long).unwrap().len(), a.len());
        assert_ne!(a, pipe_name("shim", "S-1-5-21-1-2-3-1002", r"c:\a.sock").unwrap(), "another user, another pipe");
        assert_ne!(a, pipe_name("shim", "S-1-5-21-1-2-3-1001", r"c:\b.sock").unwrap(), "another key, another pipe");
        assert_ne!(a, pipe_name("vm-helper", "S-1-5-21-1-2-3-1001", r"c:\a.sock").unwrap());
        assert_eq!(a, pipe_name("shim", "S-1-5-21-1-2-3-1001", r"c:\a.sock").unwrap(), "the same every time");
        for bad in ["", "a b", "a\\b", "pipe/x", "é", &"x".repeat(33)] {
            assert!(pipe_name(bad, "S-1", "k").is_err(), "{bad:?}");
        }
    }
}
