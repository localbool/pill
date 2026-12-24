//! What is done to a process no [`ProcessTree`](super::ProcessTree) holds:
//! one an earlier run of the node left behind, found by its mark. Asked or
//! made to end, looked for, its group read.
//!
//! A pid read from the process table may be another's by the time it is
//! used; these act on what the caller found, and say nothing of whose it
//! is. Within a tree the node started, use the tree instead: it signals
//! only while its leader is unreaped, so never another's.
//!
//! - Unix: `kill`/`killpg` with `SIGTERM` or `SIGKILL`; process groups.
//! - Windows: `TerminateProcess` for either signal (a process that is not
//!   the node's console child has no gentler ask), no process groups.

use std::io;

/// What to tell a process.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Signal {
    /// Asked to end (`SIGTERM`). On Windows the same as [`Signal::Kill`].
    Terminate,
    /// Made to end (`SIGKILL`; `TerminateProcess`).
    Kill,
}

impl Signal {
    /// The Unix signal number.
    #[cfg(unix)]
    pub fn raw(self) -> libc::c_int {
        match self {
            Signal::Terminate => libc::SIGTERM,
            Signal::Kill => libc::SIGKILL,
        }
    }
}

/// A pid fit to signal: never 0 (on Unix, the caller's own group) nor one
/// that does not fit the OS's type.
#[cfg(unix)]
fn unix_pid(pid: u32) -> io::Result<libc::pid_t> {
    match libc::pid_t::try_from(pid) {
        Ok(pid) if pid > 0 => Ok(pid),
        _ => Err(io::Error::new(io::ErrorKind::InvalidInput, format!("{pid} is not a process id to signal"))),
    }
}

/// Tells process `pid` `signal`. `Ok` when it was told, or is already gone
/// (on Unix `ESRCH`; on Windows a pid that names no process).
pub fn signal(pid: u32, signal: Signal) -> io::Result<()> {
    #[cfg(unix)]
    {
        let pid = unix_pid(pid)?;
        // SAFETY: a plain signal to a process id; touches no memory.
        if unsafe { libc::kill(pid, signal.raw()) } != 0 {
            let err = io::Error::last_os_error();
            if err.raw_os_error() != Some(libc::ESRCH) {
                return Err(err);
            }
        }
        Ok(())
    }
    #[cfg(windows)]
    {
        let _ = signal;
        windows::terminate(pid)
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = (pid, signal);
        Err(io::Error::new(io::ErrorKind::Unsupported, "processes are signalled on Unix and Windows only"))
    }
}

/// Tells every process in group `group` `signal` (Unix `killpg`). `Ok` when
/// told or the group is gone. A group of 0 or 1 (the caller's own, init's)
/// is refused. Windows has no process groups: [`io::ErrorKind::Unsupported`].
pub fn signal_group(group: u32, signal: Signal) -> io::Result<()> {
    #[cfg(unix)]
    {
        let group = unix_pid(group)?;
        if group == 1 {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "init's group is never signalled"));
        }
        // SAFETY: a plain signal to a process group; touches no memory.
        if unsafe { libc::killpg(group, signal.raw()) } != 0 {
            let err = io::Error::last_os_error();
            if err.raw_os_error() != Some(libc::ESRCH) {
                return Err(err);
            }
        }
        Ok(())
    }
    #[cfg(not(unix))]
    {
        let _ = (group, signal);
        Err(io::Error::new(io::ErrorKind::Unsupported, "Windows has no process groups"))
    }
}

/// Whether anything is in group `group` (zombies too, on Unix). Always
/// `false` on Windows.
pub fn group_exists(group: u32) -> bool {
    #[cfg(unix)]
    {
        // SAFETY: signal 0 only asks whether the group has a member.
        unix_pid(group).is_ok_and(|group| group > 1 && unsafe { libc::killpg(group, 0) } == 0)
    }
    #[cfg(not(unix))]
    {
        let _ = group;
        false
    }
}

/// Whether process `pid` is there: running, or (on Unix) ended and not yet
/// reaped. On Unix one the caller may not signal is there too (`EPERM`).
/// On Windows, a process that has ended is not, though a handle holds it.
pub fn exists(pid: u32) -> bool {
    #[cfg(unix)]
    {
        let Ok(pid) = unix_pid(pid) else { return false };
        // SAFETY: signal 0 only asks whether the process exists.
        unsafe { libc::kill(pid, 0) == 0 || io::Error::last_os_error().raw_os_error() == Some(libc::EPERM) }
    }
    #[cfg(windows)]
    {
        windows::running(pid)
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = pid;
        false
    }
}

/// The group process `pid` is in (Unix `getpgid`); `None` when it is gone,
/// and always on Windows.
pub fn group_of(pid: u32) -> Option<u32> {
    #[cfg(unix)]
    {
        let pid = unix_pid(pid).ok()?;
        // SAFETY: a read-only syscall; a pid gone since gives -1.
        let group = unsafe { libc::getpgid(pid) };
        u32::try_from(group).ok().filter(|group| *group > 0)
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
        None
    }
}

/// This process's own group (Unix); `None` on Windows.
pub fn own_group() -> Option<u32> {
    #[cfg(unix)]
    {
        // SAFETY: getpgid(0) only reads this process's own group.
        u32::try_from(unsafe { libc::getpgid(0) }).ok().filter(|group| *group > 0)
    }
    #[cfg(not(unix))]
    {
        None
    }
}

/// Raises this process's limit on open files as far as the system allows
/// (on macOS at most 10240, which it takes, however high the hard limit
/// reads). `(before, after)`; `None` where there is no such limit to raise
/// (Windows: handles have none) or it cannot be read.
#[allow(clippy::unnecessary_cast)] // rlim_t is u64 on Linux and macOS, not everywhere
pub fn raise_open_files() -> Option<(u64, u64)> {
    #[cfg(unix)]
    {
        let mut limit = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
        // SAFETY: `limit` is a valid rlimit for each call to read or write.
        unsafe {
            if libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) != 0 {
                return None;
            }
            let before = limit.rlim_cur;
            // Some systems refuse the hard limit itself however high it reads.
            let mut want = limit.rlim_max;
            if cfg!(target_os = "macos") {
                want = want.min(10_240);
            }
            if limit.rlim_cur < want {
                limit.rlim_cur = want;
                if libc::setrlimit(libc::RLIMIT_NOFILE, &limit) != 0 {
                    return Some((before as u64, before as u64));
                }
            }
            Some((before as u64, limit.rlim_cur as u64))
        }
    }
    #[cfg(not(unix))]
    {
        None
    }
}

#[cfg(windows)]
mod windows {
    use std::io;

    use windows_sys::Win32::Foundation::{CloseHandle, ERROR_INVALID_PARAMETER, HANDLE};
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE, TerminateProcess,
    };

    /// `GetExitCodeProcess`'s word for one still running.
    const STILL_ACTIVE: u32 = 259;

    /// A process handle, closed when dropped.
    struct Process(HANDLE);

    impl Process {
        fn open(pid: u32, access: u32) -> io::Result<Process> {
            // SAFETY: no handle is inherited; the result is checked.
            let handle = unsafe { OpenProcess(access, 0, pid) };
            if handle.is_null() {
                return Err(io::Error::last_os_error());
            }
            Ok(Process(handle))
        }
    }

    impl Drop for Process {
        fn drop(&mut self) {
            // SAFETY: a handle this owns, closed once.
            unsafe { CloseHandle(self.0) };
        }
    }

    pub(super) fn running(pid: u32) -> bool {
        if pid == 0 {
            return false;
        }
        let process = match Process::open(pid, PROCESS_QUERY_LIMITED_INFORMATION) {
            Ok(process) => process,
            // There, but not ours to look at.
            Err(err) => return err.kind() == io::ErrorKind::PermissionDenied,
        };
        let mut code = 0u32;
        // SAFETY: a live handle and a place for the code.
        unsafe { GetExitCodeProcess(process.0, &mut code) != 0 && code == STILL_ACTIVE }
    }

    pub(super) fn terminate(pid: u32) -> io::Result<()> {
        if pid == 0 {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "0 is not a process id to end"));
        }
        let process = match Process::open(pid, PROCESS_TERMINATE) {
            Ok(process) => process,
            // No such process (any more).
            Err(err) if err.raw_os_error() == Some(ERROR_INVALID_PARAMETER as i32) => return Ok(()),
            Err(err) => return Err(err),
        };
        // SAFETY: a live handle opened for termination.
        if unsafe { TerminateProcess(process.0, 1) } == 0 {
            let err = io::Error::last_os_error();
            // Already ending: access is denied to a process past its end.
            if running(pid) {
                return Err(err);
            }
        }
        Ok(())
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn signals_end_a_process_and_a_gone_one_is_ok() {
        let mut child = std::process::Command::new("sleep").arg("60").spawn().unwrap();
        let pid = child.id();
        assert!(exists(pid));
        assert_eq!(group_of(pid), own_group(), "a plain child is in our group");
        signal(pid, Signal::Kill).unwrap();
        child.wait().unwrap();
        assert!(!exists(pid));
        signal(pid, Signal::Terminate).unwrap();
    }

    #[test]
    fn nothing_that_reaches_this_process_or_init_is_signalled() {
        assert_eq!(signal(0, Signal::Kill).unwrap_err().kind(), io::ErrorKind::InvalidInput);
        assert_eq!(signal_group(0, Signal::Kill).unwrap_err().kind(), io::ErrorKind::InvalidInput);
        assert_eq!(signal_group(1, Signal::Kill).unwrap_err().kind(), io::ErrorKind::InvalidInput);
        assert_eq!(signal(u32::MAX, Signal::Kill).unwrap_err().kind(), io::ErrorKind::InvalidInput);
        assert!(!group_exists(0) && !group_exists(1));
        assert!(!exists(0));
    }

    #[test]
    fn a_group_is_signalled_whole() {
        use std::os::unix::process::CommandExt;
        let mut child = std::process::Command::new("sleep").arg("60").process_group(0).spawn().unwrap();
        let group = child.id();
        assert_eq!(group_of(group), Some(group));
        assert!(group_exists(group));
        signal_group(group, Signal::Kill).unwrap();
        child.wait().unwrap();
        assert!(!group_exists(group));
    }

    #[test]
    fn the_open_files_limit_only_goes_up() {
        let (before, after) = raise_open_files().unwrap();
        assert!(after >= before);
    }
}
