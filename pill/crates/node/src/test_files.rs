//! Files the crate's own tests write and then run, and files and folders
//! whose times they set.

use std::io::Write as _;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::SystemTime;

/// Writes an executable (mode 755) through a child of its own, never
/// through a descriptor of this process. Tests run in parallel threads:
/// another test's child forked in the moment a file is open here for
/// writing holds that descriptor until it execs, and running the file
/// meanwhile fails with `ETXTBSY` ("Text file busy"). The child that
/// writes it forks nothing while it does.
pub(crate) fn write_executable(path: &Path, body: impl AsRef<[u8]>) {
    let mut writer = Command::new("/bin/sh").args(["-c", "cat > \"$1\" && chmod 755 \"$1\"", "sh"]).arg(path).stdin(Stdio::piped()).spawn().unwrap();
    writer.stdin.take().unwrap().write_all(body.as_ref()).unwrap();
    assert!(writer.wait().unwrap().success(), "{} was not written", path.display());
}

/// Folders in one another in `top`, made with it, a file in the last: more than
/// a call for each could take away on [`on_a_workers_stack`]. Each is made in the
/// one before it held open, as no path is as long.
pub(crate) fn very_deep(top: &Path) {
    use pill_platform::sealed_root::at;
    std::fs::create_dir_all(top).unwrap();
    let mut here = at::open_path(top).unwrap();
    for _ in 0..12_500 {
        at::make_dir(&here, "d".as_ref(), 0o755).unwrap();
        here = at::open_dir(&here, "d".as_ref()).unwrap();
    }
    drop(at::open_file(&here, "leaf".as_ref(), at::OpenFile::create_new(0o600)).unwrap());
}

/// `work` on a stack as large as a worker thread's of the node.
pub(crate) fn on_a_workers_stack<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> T {
    std::thread::Builder::new().stack_size(2 * 1024 * 1024).spawn(work).unwrap().join().unwrap()
}

/// Sets when a file was last changed. `File::open` alone cannot on
/// Windows: times are set only through a handle with
/// `FILE_WRITE_ATTRIBUTES`, which one opened to read lacks.
pub(crate) fn set_file_modified(file: &Path, at: SystemTime) {
    set_modified(file, at, 0);
}

/// Sets when a folder was last changed: as [`set_file_modified`], and on
/// Windows a folder opens only with `FILE_FLAG_BACKUP_SEMANTICS`.
pub(crate) fn set_dir_modified(dir: &Path, at: SystemTime) {
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
    set_modified(dir, at, FILE_FLAG_BACKUP_SEMANTICS);
}

/// Sets the time of what is at `path`, opened on Windows with `flags`.
#[cfg_attr(not(windows), allow(unused_variables))]
fn set_modified(path: &Path, at: SystemTime, flags: u32) {
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_WRITE_ATTRIBUTES: u32 = 0x0100;
        options.access_mode(FILE_WRITE_ATTRIBUTES).custom_flags(flags);
    }
    options.open(path).and_then(|open| open.set_modified(at)).unwrap_or_else(|err| panic!("{}'s time was not set: {err}", path.display()));
}

/// Whether a process is a zombie: ended, not yet reaped by its parent (or
/// being reaped).
#[cfg(unix)]
fn zombie(pid: i32) -> bool {
    std::fs::read_to_string(format!("/proc/{pid}/stat")).is_ok_and(|stat| stat.rsplit_once(')').is_some_and(|(_, rest)| rest.trim_start().starts_with(['Z', 'X'])))
}

/// Whether a process ends within a few seconds: gone, or ended and
/// waiting to be reaped (an orphan's reaper may be slow, or none).
#[cfg(unix)]
pub(crate) fn ends(pid: i32) -> bool {
    let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
    loop {
        // SAFETY: signal 0 only asks whether the process is there.
        if unsafe { libc::kill(pid, 0) } != 0 || zombie(pid) {
            return true;
        }
        if std::time::Instant::now() >= until {
            return false;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
}
