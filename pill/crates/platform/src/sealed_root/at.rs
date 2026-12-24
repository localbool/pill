//! File system calls relative to a folder held open. A thread's working
//! folder is shared, read and write, with what runs in it (an Isolated VM
//! mounts it): a path in it may be a link by the next call, even one that
//! was checked. So nothing there is walked again by path: each folder is
//! opened a part at a time from one held open, never through a link, and
//! every read, write and removal is relative to it (B55 follow-up, Review 1
//! P1-1).
//!
//! On Unix a folder held open is a descriptor ([`Dir`] is [`OwnedFd`]) and
//! each call is the `*at` system call. On Windows it is a handle ([`Dir`]
//! is [`std::os::windows::io::OwnedHandle`]) and each part is opened with
//! `NtCreateFile` relative to it, `FILE_OPEN_REPARSE_POINT`, and refused when
//! it is any reparse point; names are held to [`super::check_windows_name`].
//! Windows makes no symbolic link here ([`symlink`] is refused) and reads
//! none ([`read_link`]): a link is never followed, so none is needed.

use std::ffi::{OsStr, OsString};
use std::io;
use std::path::{Component, Path};

use super::FileIdentity;

#[cfg(unix)]
pub use unix::*;
#[cfg(windows)]
pub use super::windows::at::*;

/// A folder listed holds at most this many names: more is refused.
pub const MAX_NAMES: usize = 1 << 16;

/// How [`open_file`] opens a file: to read, to write, or made new; on Unix
/// optionally never waiting (`O_NONBLOCK`: a pipe put in its place opens at
/// once). Never through a link, whatever is asked.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OpenFile {
    pub(crate) write: bool,
    pub(crate) create_new: bool,
    pub(crate) nonblocking: bool,
    pub(crate) mode: u32,
}

impl OpenFile {
    /// An existing file, to read (`O_RDONLY`).
    pub const fn read() -> OpenFile {
        OpenFile { write: false, create_new: false, nonblocking: false, mode: 0 }
    }

    /// An existing file, to write, nothing cut (`O_WRONLY`).
    pub const fn write() -> OpenFile {
        OpenFile { write: true, create_new: false, nonblocking: false, mode: 0 }
    }

    /// A file made new, to write, failing when anything is there
    /// (`O_WRONLY | O_CREAT | O_EXCL`), with permissions `mode` (on Unix;
    /// less the umask, as any file made).
    pub const fn create_new(mode: u32) -> OpenFile {
        OpenFile { write: true, create_new: true, nonblocking: false, mode }
    }

    /// Never waiting to open (`O_NONBLOCK`, Unix): what is no plain file
    /// opens at once, to be refused.
    pub const fn nonblocking(self) -> OpenFile {
        OpenFile { nonblocking: true, ..self }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Dir,
    File,
    /// A link; on Windows any reparse point the system shows (a symbolic
    /// link, a junction, a mount point, an App Execution alias; a Cloud
    /// Files placeholder is hidden from Pill and is a plain file).
    Link,
    Other,
}

/// What a name in a folder is: a link itself, never where it leads.
#[derive(Debug)]
pub struct Stat {
    pub kind: Kind,
    pub len: u64,
    /// Its permissions: on Unix its own; on Windows what its attributes
    /// say (`0o755` a folder, `0o644` a file, `0o444` read-only).
    pub mode: u32,
    pub modified: Option<std::time::SystemTime>,
    /// When it was last changed in any way (its content, its mode, its
    /// times): the system's own, never set back by a write.
    pub changed: Option<std::time::SystemTime>,
    /// Its identity in two words, as a record keeps it
    /// ([`FileIdentity::compact`]): its device and inode on Unix.
    pub id: [u64; 2],
    /// Its identity whole ([`FileIdentity`]).
    pub identity: FileIdentity,
    /// How many names it has (a file with more: a hard link).
    pub links: u64,
}

/// What a folder or file held open may be: a descriptor on Unix, a handle
/// on Windows ([`Dir`], [`std::fs::File`]).
#[cfg(unix)]
pub trait Held: std::os::fd::AsRawFd {}
#[cfg(unix)]
impl<T: std::os::fd::AsRawFd> Held for T {}
#[cfg(windows)]
pub trait Held: std::os::windows::io::AsRawHandle {}
#[cfg(windows)]
impl<T: std::os::windows::io::AsRawHandle> Held for T {}

/// The folder `relative` in `dir`, opened a part at a time, never
/// through a link; with `make`, a folder not there is made.
pub fn open_under(dir: &Dir, relative: &Path, make: bool) -> io::Result<Dir> {
    let mut here = dir.try_clone()?;
    for part in relative.components() {
        let Component::Normal(name) = part else {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, format!("{} is not a plain relative path", relative.display())));
        };
        here = match open_dir(&here, name) {
            Err(err) if make && err.kind() == io::ErrorKind::NotFound => {
                match make_dir(&here, name, 0o755) {
                    Err(err) if err.kind() != io::ErrorKind::AlreadyExists => return Err(err),
                    _ => {}
                }
                open_dir(&here, name)?
            }
            opened => opened?,
        };
    }
    Ok(here)
}

/// Move `from` onto `to`, both in `dir`.
pub fn rename(dir: &Dir, from: &OsStr, to: &OsStr) -> io::Result<()> {
    rename_between(dir, from, dir, to)
}

/// Take away `name` in `dir` and all in it, never following a link (a
/// link is taken away itself), at most `depth` folders deep. Nothing
/// there is no error.
pub fn remove_all(dir: &Dir, name: &OsStr, depth: usize) -> io::Result<()> {
    match stat(dir, name) {
        Ok(now) if now.kind == Kind::Dir => {}
        Ok(_) => return remove_file(dir, name),
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(err),
    }
    let Some(deeper) = depth.checked_sub(1) else {
        return Err(io::Error::other("folders too deep to take away"));
    };
    let inner = match open_dir(dir, name) {
        Ok(inner) => inner,
        // A link (or a file) put there since: taken away itself.
        Err(err) if super::is_link_or_not_dir(&err) => return remove_file(dir, name),
        Err(err) => return Err(err),
    };
    for entry in names(&inner)? {
        remove_all(&inner, &entry, deeper)?;
    }
    // Let go of it first: Windows takes no folder away while a handle to
    // it is open.
    drop(inner);
    remove_dir(dir, name)
}

/// A time as the system keeps it, before 1970 too.
#[cfg_attr(not(unix), allow(dead_code))]
pub(crate) fn time(secs: i64, nanos: i64) -> Option<std::time::SystemTime> {
    let nanos = u32::try_from(nanos).ok().filter(|nanos| *nanos < 1_000_000_000)?;
    match u64::try_from(secs) {
        Ok(secs) => std::time::UNIX_EPOCH.checked_add(std::time::Duration::new(secs, nanos)),
        Err(_) => std::time::UNIX_EPOCH.checked_sub(std::time::Duration::from_secs(secs.unsigned_abs()))?.checked_add(std::time::Duration::from_nanos(u64::from(nanos))),
    }
}

/// `names` and one more, refused past [`MAX_NAMES`].
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn push_name(out: &mut Vec<OsString>, name: OsString) -> io::Result<()> {
    if out.len() >= MAX_NAMES {
        return Err(io::Error::other(format!("more than {MAX_NAMES} names in one folder")));
    }
    out.push(name);
    Ok(())
}

#[cfg(unix)]
mod unix {
    use std::ffi::{CStr, CString, OsStr, OsString};
    use std::io;
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    use std::os::unix::ffi::{OsStrExt, OsStringExt};
    use std::path::{Component, Path, PathBuf};

    use super::{FileIdentity, Held, Kind, OpenFile, Stat};

    /// A folder held open: its descriptor.
    pub type Dir = OwnedFd;

    /// Open a folder only to go through it: search permission is enough.
    #[cfg(any(target_os = "linux", target_os = "android"))]
    const SEARCH: libc::c_int = libc::O_PATH;
    #[cfg(target_vendor = "apple")]
    const SEARCH: libc::c_int = libc::O_SEARCH;
    #[cfg(not(any(target_os = "linux", target_os = "android", target_vendor = "apple")))]
    const SEARCH: libc::c_int = libc::O_RDONLY;

    fn c(text: &OsStr) -> io::Result<CString> {
        CString::new(text.as_bytes()).map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "a name with a NUL in it"))
    }

    /// One part of a path: never empty, `.`, `..`, nor with a `/` in it.
    fn one(name: &OsStr) -> io::Result<CString> {
        let bytes = name.as_bytes();
        if bytes.is_empty() || bytes == b"." || bytes == b".." || bytes.contains(&b'/') {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, format!("{name:?} is not one folder's name")));
        }
        c(name)
    }

    fn fd(ret: libc::c_int) -> io::Result<OwnedFd> {
        if ret < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: a descriptor the call just opened, owned by nothing else.
        Ok(unsafe { OwnedFd::from_raw_fd(ret) })
    }

    fn done(ret: libc::c_int) -> io::Result<()> {
        if ret < 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        }
    }

    /// The folder at `path`, held open: only for a path nothing else writes
    /// on the way to (the node's own folders).
    pub fn open_path(path: &Path) -> io::Result<OwnedFd> {
        let path = c(path.as_os_str())?;
        // SAFETY: a NUL-terminated path; the flags open no file for writing.
        fd(unsafe { libc::open(path.as_ptr(), libc::O_RDONLY | libc::O_DIRECTORY | libc::O_CLOEXEC) })
    }

    /// The folder `name` in `dir`, never through a link.
    pub fn open_dir(dir: &OwnedFd, name: &OsStr) -> io::Result<OwnedFd> {
        let name = one(name)?;
        // SAFETY: a NUL-terminated name relative to a descriptor held open.
        fd(unsafe { libc::openat(dir.as_raw_fd(), name.as_ptr(), libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC) })
    }

    /// A file `name` in `dir`, opened as `how` says, never through a link.
    pub fn open_file(dir: &OwnedFd, name: &OsStr, how: OpenFile) -> io::Result<std::fs::File> {
        let name = one(name)?;
        let mut flags = if how.write { libc::O_WRONLY } else { libc::O_RDONLY };
        if how.create_new {
            flags |= libc::O_CREAT | libc::O_EXCL;
        }
        if how.nonblocking {
            flags |= libc::O_NONBLOCK;
        }
        let flags = flags | libc::O_NOFOLLOW | libc::O_CLOEXEC;
        // SAFETY: a NUL-terminated name relative to a descriptor held open;
        // the mode is read only with O_CREAT.
        fd(unsafe { libc::openat(dir.as_raw_fd(), name.as_ptr(), flags, how.mode as libc::c_uint) }).map(std::fs::File::from)
    }

    // `mode_t` is a `u32` on Linux and a `u16` on macOS; `dev_t` a `u64`
    // and an `i32`; `time_t` and its nanoseconds `i64` on both.
    #[allow(clippy::useless_conversion, clippy::unnecessary_cast)]
    fn from_raw(st: &libc::stat) -> Stat {
        let format = u32::from(st.st_mode) & u32::from(libc::S_IFMT);
        let kind = match format {
            f if f == u32::from(libc::S_IFDIR) => Kind::Dir,
            f if f == u32::from(libc::S_IFREG) => Kind::File,
            f if f == u32::from(libc::S_IFLNK) => Kind::Link,
            _ => Kind::Other,
        };
        Stat {
            kind,
            len: u64::try_from(st.st_size).unwrap_or(0),
            mode: u32::from(st.st_mode) & 0o777,
            modified: super::time(i64::from(st.st_mtime), i64::from(st.st_mtime_nsec)),
            changed: super::time(i64::from(st.st_ctime), i64::from(st.st_ctime_nsec)),
            // Only ever compared: a negative device number keeps its bits.
            id: [st.st_dev as u64, u64::from(st.st_ino)],
            identity: FileIdentity { volume: st.st_dev as u64, file: u128::from(u64::from(st.st_ino)) },
            links: st.st_nlink as u64,
        }
    }

    pub fn stat(dir: &OwnedFd, name: &OsStr) -> io::Result<Stat> {
        let name = one(name)?;
        // SAFETY: plain data, filled in whole by the call before it is read.
        let mut st: libc::stat = unsafe { std::mem::zeroed() };
        // SAFETY: a NUL-terminated name relative to a descriptor held open.
        done(unsafe { libc::fstatat(dir.as_raw_fd(), name.as_ptr(), &mut st, libc::AT_SYMLINK_NOFOLLOW) })?;
        Ok(from_raw(&st))
    }

    /// What the folder or file held open as `held` is.
    pub fn fstat(held: &impl Held) -> io::Result<Stat> {
        // SAFETY: plain data, filled in whole by the call before it is read.
        let mut st: libc::stat = unsafe { std::mem::zeroed() };
        // SAFETY: a descriptor held open.
        done(unsafe { libc::fstat(held.as_raw_fd(), &mut st) })?;
        Ok(from_raw(&st))
    }

    /// The folder at the absolute `path`, opened a part at a time from `/`,
    /// never through a link: for a path as it really is (canonical), where
    /// a link put on the way since it was resolved must not be followed.
    ///
    /// The folders above it are opened only to go through them: search
    /// permission on them is enough, as it was for a path, so a skill below
    /// a home folder others may only pass through (`0711`) is still reached
    /// (#1852 Minor 2). The folder itself is opened to be read.
    pub fn open_root(path: &Path) -> io::Result<OwnedFd> {
        let rest = path.strip_prefix("/").map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, format!("{} is not a full path", path.display())))?;
        let parts: Vec<&OsStr> = rest
            .components()
            .map(|part| match part {
                Component::Normal(name) => Ok(name),
                _ => Err(io::Error::new(io::ErrorKind::InvalidInput, format!("{} is not a plain full path", path.display()))),
            })
            .collect::<io::Result<_>>()?;
        let Some((last, up)) = parts.split_last() else { return open_path(Path::new("/")) };
        let slash = c(OsStr::new("/"))?;
        // SAFETY: a NUL-terminated path; the flags open nothing to read or write.
        let mut here = fd(unsafe { libc::open(slash.as_ptr(), SEARCH | libc::O_DIRECTORY | libc::O_CLOEXEC) })?;
        for part in up {
            let name = one(part)?;
            // SAFETY: a NUL-terminated name relative to a descriptor held open.
            here = fd(unsafe { libc::openat(here.as_raw_fd(), name.as_ptr(), SEARCH | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC) })?;
        }
        open_dir(&here, last)
    }

    /// Where the link `name` in `dir` leads, as it says.
    pub fn read_link(dir: &OwnedFd, name: &OsStr) -> io::Result<PathBuf> {
        let name = one(name)?;
        let mut buf = vec![0u8; 4096];
        // SAFETY: the buffer is as long as said; the name is NUL-terminated.
        let len = unsafe { libc::readlinkat(dir.as_raw_fd(), name.as_ptr(), buf.as_mut_ptr().cast(), buf.len()) };
        let len = usize::try_from(len).map_err(|_| io::Error::last_os_error())?;
        buf.truncate(len);
        Ok(PathBuf::from(OsString::from_vec(buf)))
    }

    /// Take away the name `name` in `dir`: a file or a link, never what a
    /// link leads to.
    pub fn remove_file(dir: &OwnedFd, name: &OsStr) -> io::Result<()> {
        let name = one(name)?;
        // SAFETY: a NUL-terminated name relative to a descriptor held open.
        done(unsafe { libc::unlinkat(dir.as_raw_fd(), name.as_ptr(), 0) })
    }

    /// Take away the empty folder `name` in `dir` (a link there fails).
    pub fn remove_dir(dir: &OwnedFd, name: &OsStr) -> io::Result<()> {
        let name = one(name)?;
        // SAFETY: as above.
        done(unsafe { libc::unlinkat(dir.as_raw_fd(), name.as_ptr(), libc::AT_REMOVEDIR) })
    }

    /// Set the permissions of the folder or file held open as `held`.
    #[allow(clippy::useless_conversion)]
    pub fn chmod(held: &impl Held, mode: u32) -> io::Result<()> {
        let mode = libc::mode_t::try_from(mode).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
        // SAFETY: a descriptor held open.
        done(unsafe { libc::fchmod(held.as_raw_fd(), mode) })
    }

    #[allow(clippy::useless_conversion)]
    pub fn make_dir(dir: &OwnedFd, name: &OsStr, mode: u32) -> io::Result<()> {
        let name = one(name)?;
        let mode = libc::mode_t::try_from(mode).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
        // SAFETY: as above.
        done(unsafe { libc::mkdirat(dir.as_raw_fd(), name.as_ptr(), mode) })
    }

    /// Make `name` in `dir` a link to `target`.
    pub fn symlink(target: &Path, dir: &OwnedFd, name: &OsStr) -> io::Result<()> {
        let (target, name) = (c(target.as_os_str())?, one(name)?);
        // SAFETY: NUL-terminated strings; the name is relative to a
        // descriptor held open.
        done(unsafe { libc::symlinkat(target.as_ptr(), dir.as_raw_fd(), name.as_ptr()) })
    }

    /// Move `from` in `from_dir` onto `to` in `to_dir`: each name in its own
    /// folder held open, never through a link on the way (one at `from`
    /// is moved itself).
    pub fn rename_between(from_dir: &OwnedFd, from: &OsStr, to_dir: &OwnedFd, to: &OsStr) -> io::Result<()> {
        let (from, to) = (one(from)?, one(to)?);
        // SAFETY: NUL-terminated names, each relative to a descriptor held
        // open.
        done(unsafe { libc::renameat(from_dir.as_raw_fd(), from.as_ptr(), to_dir.as_raw_fd(), to.as_ptr()) })
    }

    /// The names in `dir`, `.` and `..` aside: at most [`super::MAX_NAMES`].
    pub fn names(dir: &OwnedFd) -> io::Result<Vec<OsString>> {
        let own = dir.try_clone()?;
        // SAFETY: a descriptor of a folder; on success the stream owns it.
        let stream = unsafe { libc::fdopendir(own.as_raw_fd()) };
        if stream.is_null() {
            return Err(io::Error::last_os_error());
        }
        std::mem::forget(own);
        let mut out = Vec::new();
        let listed = (|| {
            // SAFETY: a stream opened above, read and closed here alone; a
            // copy of a descriptor shares its offset, so it starts over.
            unsafe { libc::rewinddir(stream) };
            loop {
                // SAFETY: as above; the entry is read before the next call.
                let entry = unsafe { libc::readdir(stream) };
                if entry.is_null() {
                    return Ok(());
                }
                // SAFETY: an entry's name is NUL-terminated.
                let name = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) }.to_bytes();
                if name != b"." && name != b".." {
                    if out.len() >= super::MAX_NAMES {
                        return Err(io::Error::other(format!("more than {} names in one folder", super::MAX_NAMES)));
                    }
                    out.push(OsStr::from_bytes(name).to_owned());
                }
            }
        })();
        // SAFETY: the stream opened above, closed once.
        unsafe { libc::closedir(stream) };
        listed.map(|()| out)
    }

    /// The file `source` cloned as `name` in `dir` (made new): a copy on
    /// write that shares its blocks until either is written (APFS
    /// `fclonefileat`, Linux `FICLONE` on btrfs or xfs), never a link to
    /// it. False where the disk cannot (another disk, another kind of
    /// disk): nothing is left then.
    pub fn clone_file(source: &std::fs::File, dir: &OwnedFd, name: &OsStr) -> bool {
        #[cfg(target_vendor = "apple")]
        {
            let Ok(cname) = std::ffi::CString::new(name.as_bytes()) else { return false };
            // SAFETY: descriptors held open by the caller; a NUL-terminated name.
            unsafe { libc::fclonefileat(source.as_raw_fd(), dir.as_raw_fd(), cname.as_ptr(), 0) == 0 }
        }
        #[cfg(any(target_os = "linux", target_os = "android"))]
        {
            let Ok(out) = open_file(dir, name, OpenFile::create_new(0o600)) else { return false };
            // SAFETY: two descriptors held open; FICLONE reads the source's.
            let cloned = unsafe { libc::ioctl(out.as_raw_fd(), libc::FICLONE, source.as_raw_fd()) } == 0;
            drop(out);
            if !cloned {
                let _ = remove_file(dir, name);
            }
            cloned
        }
        #[cfg(not(any(target_vendor = "apple", target_os = "linux", target_os = "android")))]
        {
            let _ = (source, dir, name);
            false
        }
    }
}
