//! Dialling a hub's local socket on Windows: what `unix:<path>` names there.
//!
//! On Unix the hub's local socket is a file its own node dials. On Windows it
//! is a named pipe with a name no other has, new at each start of the hub
//! (`\\.\pipe\pill-hub-<pid>-<seq>-<random>`), and the file at the socket's
//! path is a pointer: it holds that name. A caller reads the pointer (a plain
//! file, never a link or junction, naming a `\\.\pipe\pill-hub-` pipe:
//! [`pipe_named`]), opens the pipe, and refuses it before a word is written
//! unless it is this user's alone ([`check_server`]): a hub that ended leaves
//! its name free for another account to take.
//!
//! The hub (`pill_hub::win_os`), which makes the pipe and the pointer, and
//! the node, which dials it, read both through here.

/// What a hub's pipe is named first: the only pipes a pointer may name, so
/// it never leads a caller to another of Pill's (the gateway's, a shim's).
pub const PIPE_PREFIX: &str = r"\\.\pipe\pill-hub-";

/// The one pipe a pointer's `text` names: [`PIPE_PREFIX`], then letters,
/// digits and `-` alone, so nothing past the pipe namespace can be named.
/// None for anything else.
pub fn pipe_named(text: &str) -> Option<&str> {
    let name = text.trim();
    let rest = name.strip_prefix(PIPE_PREFIX)?;
    let plain = !rest.is_empty() && rest.len() <= 200 && rest.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
    plain.then_some(name)
}

#[cfg(windows)]
pub use dial::*;

#[cfg(windows)]
mod dial {
    use std::fs::{File, Metadata};
    use std::io::{self, Read as _};
    use std::os::windows::fs::{MetadataExt as _, OpenOptionsExt as _};
    use std::os::windows::io::AsRawHandle;
    use std::path::Path;
    use std::ptr::null_mut;

    use windows_sys::Win32::Foundation::{ERROR_SUCCESS, HANDLE};
    use windows_sys::Win32::Security::Authorization::{GetSecurityInfo, SE_KERNEL_OBJECT};
    use windows_sys::Win32::Security::{
        AclSizeInformation, EqualSid, GetAce, GetAclInformation, ACCESS_ALLOWED_ACE, ACE_HEADER, ACL, ACL_SIZE_INFORMATION, DACL_SECURITY_INFORMATION, OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR,
        PSID,
    };
    use windows_sys::Win32::Storage::FileSystem::{FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT};

    use super::pipe_named;
    use crate::storage::windows::{Local, User};

    /// An ACE that allows (`ACCESS_ALLOWED_ACE_TYPE`).
    const ACCESS_ALLOWED: u8 = 0;
    /// The most a pointer holds: a name [`pipe_named`] takes, and room for an
    /// end of line.
    const POINTER_MOST: u64 = 512;

    fn not_plain(path: &Path) -> io::Error {
        io::Error::new(io::ErrorKind::InvalidInput, format!("{}: not a plain file (a link or a junction is refused)", path.display()))
    }

    /// Refuses a link (a symbolic link or a junction) or anything but a file
    /// at `path`.
    pub fn refuse_link(path: &Path) -> io::Result<Metadata> {
        let meta = std::fs::symlink_metadata(path)?;
        if meta.file_type().is_symlink() || !meta.is_file() {
            return Err(not_plain(path));
        }
        Ok(meta)
    }

    /// The pipe the pointer at `path` names: a plain file (never a link or a
    /// junction) holding one name [`pipe_named`] takes and nothing else. The
    /// file is opened itself, a link at its name never followed, and what was
    /// opened is what is checked and read.
    pub fn read_pointer(path: &Path) -> io::Result<String> {
        let file = File::options().read(true).custom_flags(FILE_FLAG_OPEN_REPARSE_POINT).open(path)?;
        let meta = file.metadata()?;
        if !meta.is_file() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(not_plain(path));
        }
        let mut text = String::new();
        let read = file.take(POINTER_MOST + 1).read_to_string(&mut text)?;
        let name = pipe_named(&text).filter(|_| read as u64 <= POINTER_MOST);
        name.map(str::to_owned).ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, format!("{}: names no hub's pipe", path.display())))
    }

    /// Refuses the server end of a pipe unless it is this user's and closed
    /// to everyone else: owned by this process's user, with a DACL (a missing
    /// one lets everyone in) every entry of which allows that user alone.
    /// Anything it cannot read, and any other entry (another account's, a
    /// group's, a deny, an audit), is refused: so is a pipe made with the
    /// default DACL, which lets SYSTEM and the Administrators in.
    pub fn check_server(pipe: &impl AsRawHandle) -> io::Result<()> {
        let user = User::current()?;
        let refused = |why: &str| io::Error::new(io::ErrorKind::PermissionDenied, format!("the hub's pipe is not this user's alone: {why}"));
        let mut owner: PSID = null_mut();
        let mut dacl: *mut ACL = null_mut();
        let mut descriptor: PSECURITY_DESCRIPTOR = null_mut();
        // SAFETY: the handle is the pipe's, open for the call; the owner and
        // DACL it gives point inside the descriptor, LocalAlloc'd and freed
        // by `_descriptor` after the last use of either.
        let error = unsafe {
            GetSecurityInfo(pipe.as_raw_handle() as HANDLE, SE_KERNEL_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION, &mut owner, null_mut(), &mut dacl, null_mut(), &mut descriptor)
        };
        if error != ERROR_SUCCESS {
            return Err(io::Error::new(io::Error::from_raw_os_error(error as i32).kind(), format!("the hub's pipe: its security could not be read (Windows error {error})")));
        }
        let _descriptor = Local(descriptor);
        // SAFETY: both SIDs are valid while `_descriptor` and `user` live.
        if owner.is_null() || unsafe { EqualSid(owner, user.sid()) } == 0 {
            return Err(refused("another account owns it"));
        }
        if dacl.is_null() {
            return Err(refused("it has no access list, so everyone may open it"));
        }
        let mut size = ACL_SIZE_INFORMATION::default();
        // SAFETY: the DACL is valid while `_descriptor` lives; the structure
        // is as long as the length passed.
        if unsafe { GetAclInformation(dacl, (&mut size as *mut ACL_SIZE_INFORMATION).cast(), std::mem::size_of::<ACL_SIZE_INFORMATION>() as u32, AclSizeInformation) } == 0 {
            return Err(io::Error::last_os_error());
        }
        for index in 0..size.AceCount {
            let mut ace: *mut std::ffi::c_void = null_mut();
            // SAFETY: the index is below the DACL's count; the entry points
            // inside the DACL, valid while `_descriptor` lives. An allowing
            // entry is an ACCESS_ALLOWED_ACE, its SID starting at
            // `SidStart`, inside it.
            let theirs = unsafe {
                if GetAce(dacl, index, &mut ace) == 0 || ace.is_null() {
                    return Err(io::Error::last_os_error());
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

    /// Opens the pipe named in the pointer at `path` and checks it is this
    /// user's alone ([`check_server`]) before anything is written to it. The
    /// server may identify this caller, never impersonate it. A pipe whose
    /// every instance is taken is tried again a moment later, by the name the
    /// pointer holds then, for at most `within`. Called in a Tokio runtime.
    #[cfg(feature = "async")]
    pub async fn connect(path: &Path, within: std::time::Duration) -> io::Result<tokio::net::windows::named_pipe::NamedPipeClient> {
        use windows_sys::Win32::Foundation::ERROR_PIPE_BUSY;
        use windows_sys::Win32::Storage::FileSystem::SECURITY_IDENTIFICATION;
        let until = std::time::Instant::now() + within;
        let pipe = loop {
            match tokio::net::windows::named_pipe::ClientOptions::new().security_qos_flags(SECURITY_IDENTIFICATION).open(read_pointer(path)?) {
                Err(err) if err.raw_os_error() == Some(ERROR_PIPE_BUSY as i32) && std::time::Instant::now() < until => {
                    tokio::time::sleep(std::time::Duration::from_millis(20)).await;
                }
                opened => break opened?,
            }
        };
        check_server(&pipe)?;
        Ok(pipe)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A pointer names one of Pill's pipes and nothing else: no other
    /// program's pipe, no path out of the pipe namespace, no second line.
    #[test]
    fn a_pointer_names_one_of_pills_pipes_and_nothing_else() {
        let name = r"\\.\pipe\pill-hub-9780-0-12f6c692ef3e5ed3dc577eace9602b8b";
        assert_eq!(pipe_named(name), Some(name));
        assert_eq!(pipe_named(&format!("{name}\r\n")), Some(name), "an end of line aside");
        let long = format!("{PIPE_PREFIX}{}", "a".repeat(201));
        for other in [
            "",
            PIPE_PREFIX,
            r"\\.\pipe\someone-else",
            r"\\.\pipe\pill-gw-1-0-ab",
            r"\\.\pipe\pill-shim-0123456789abcdef",
            r"\\server\pipe\pill-hub-1",
            r"\\.\pipe\pill-hub-1\..\..\C:",
            r"\\.\pipe\pill-hub 1",
            "\\\\.\\pipe\\pill-hub-1\n\\\\.\\pipe\\pill-hub-2",
            r"C:\pill\hub.sock",
            &long,
        ] {
            assert_eq!(pipe_named(other), None, "{other:?}");
        }
    }

    #[cfg(all(windows, feature = "async"))]
    mod dialled {
        use std::io::{self, Read as _, Write as _};
        use std::time::Duration;

        use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

        use super::super::*;
        use crate::transport::Endpoint;

        fn room(name: &str) -> std::path::PathBuf {
            let dir = std::env::temp_dir().join(format!("pill-hub-pipe-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            dir
        }

        /// The pipe a pointer names is dialled where it is this user's
        /// alone, and words go both ways over it.
        #[tokio::test]
        async fn the_pipe_a_pointer_names_is_dialled_and_words_go_both_ways() {
            let dir = room("dial");
            let name = format!("{PIPE_PREFIX}test-dial-{}", std::process::id());
            let listener = crate::transport::windows::bind(&Endpoint::from(name.clone())).unwrap();
            let pointer = dir.join("node.sock");
            std::fs::write(&pointer, &name).unwrap();
            let served = std::thread::spawn(move || {
                let mut stream = listener.accept().unwrap();
                let mut got = [0u8; 4];
                stream.read_exact(&mut got).unwrap();
                stream.write_all(&got).unwrap();
                // Held until the other end has read and gone.
                let _ = stream.read(&mut got);
            });
            let mut pipe = connect(&pointer, Duration::from_secs(5)).await.unwrap();
            pipe.write_all(b"ping").await.unwrap();
            let mut back = [0u8; 4];
            pipe.read_exact(&mut back).await.unwrap();
            assert_eq!(&back, b"ping");
            drop(pipe);
            // Waited for off this runtime's thread: a dropped pipe closes
            // only once its runtime has run again.
            tokio::task::spawn_blocking(move || served.join().unwrap()).await.unwrap();
            let _ = std::fs::remove_dir_all(dir);
        }

        /// A pipe made with the default DACL is refused before a word is
        /// written; a pointer whose hub is gone, or that is not there, is
        /// not found.
        #[tokio::test]
        async fn a_pipe_open_to_others_is_refused_and_one_gone_is_not_found() {
            let dir = room("refused");
            let name = format!("{PIPE_PREFIX}test-refused-{}", std::process::id());
            let pointer = dir.join("node.sock");
            let missing = connect(&pointer, Duration::from_millis(200)).await.unwrap_err();
            assert_eq!(missing.kind(), io::ErrorKind::NotFound, "{missing}");
            std::fs::write(&pointer, &name).unwrap();
            let gone = connect(&pointer, Duration::from_millis(200)).await.unwrap_err();
            assert_eq!(gone.kind(), io::ErrorKind::NotFound, "{gone}");
            let _open = tokio::net::windows::named_pipe::ServerOptions::new().first_pipe_instance(true).create(&name).unwrap();
            let refused = connect(&pointer, Duration::from_secs(1)).await.unwrap_err();
            assert_eq!(refused.kind(), io::ErrorKind::PermissionDenied, "{refused}");
            // More than a name, whatever it starts with, names nothing.
            std::fs::write(&pointer, format!("{name}{}", " ".repeat(600))).unwrap();
            assert_eq!(read_pointer(&pointer).unwrap_err().kind(), io::ErrorKind::InvalidData);
            // Nor does a link to a pointer, where this user may make one.
            std::fs::write(dir.join("target"), &name).unwrap();
            if std::os::windows::fs::symlink_file(dir.join("target"), dir.join("link.sock")).is_ok() {
                assert_eq!(read_pointer(&dir.join("link.sock")).unwrap_err().kind(), io::ErrorKind::InvalidInput);
            }
            let _ = std::fs::remove_dir_all(dir);
        }
    }
}
