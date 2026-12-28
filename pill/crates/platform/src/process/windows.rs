//! A child of a std-shaped command held in a Job (Windows): for a caller
//! that needs std's own way of starting a program (its quoting of a batch
//! file's arguments above all) and still must end all it started.
//!
//! - [`Job`]: `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, never `BREAKAWAY_OK`;
//!   the terminal's children run in one too. Closing it ends them without
//!   waiting; [`Job::end`] waits until they are gone.
//! - [`spawn_in_job`]: a tokio `Command` in a Job from its first
//!   instruction. std has no stable way to name a Job at create
//!   (`PROC_THREAD_ATTRIBUTE_JOB_LIST`), so the child starts suspended, joins
//!   its Job, and only then runs: nothing it starts is ever outside.
//!   [`spawn_std_in_job`] is the same for a std `Command`.
//! - [`system_folder`]: a folder to start one in that no user can plant a
//!   program in.

use std::io;
use std::os::windows::ffi::OsStringExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};
use std::path::PathBuf;
use std::ptr::{null, null_mut};

use windows_sys::Win32::Foundation::HANDLE;
use windows_sys::Win32::System::JobObjects::{
    CreateJobObjectW, JobObjectBasicAccountingInformation, JobObjectExtendedLimitInformation, QueryInformationJobObject, SetInformationJobObject, TerminateJobObject, JOBOBJECT_BASIC_ACCOUNTING_INFORMATION,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::SystemInformation::GetSystemDirectoryW;

/// For [`spawn_in_job`]: a console program gets a console with no window,
/// so one started by a process with no console (a service) flashes none.
pub use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

/// How often [`Job::end`] looks again.
#[cfg(feature = "async")]
const JOB_LOOK_EVERY: std::time::Duration = std::time::Duration::from_millis(10);

fn owned(handle: HANDLE) -> OwnedHandle {
    // SAFETY: every caller passes a handle it just made and owns alone.
    unsafe { OwnedHandle::from_raw_handle(handle as RawHandle) }
}

/// A Job that kills every process in it when its last handle closes, and
/// lets none break away.
pub struct Job(OwnedHandle);

impl Job {
    pub fn new() -> io::Result<Job> {
        // SAFETY: no attributes, no name.
        let handle = unsafe { CreateJobObjectW(null(), null()) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = Job(owned(handle));
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        // Kill on close; never BREAKAWAY_OK or SILENT_BREAKAWAY_OK.
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: the structure is the class's own, alive for the call.
        let ok = unsafe { SetInformationJobObject(job.raw(), JobObjectExtendedLimitInformation, (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(), std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32) };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(job)
    }

    pub(crate) fn raw(&self) -> HANDLE {
        self.0.as_raw_handle() as HANDLE
    }

    /// Ends every process in the Job (the child and all it started), each
    /// with `code`.
    pub fn terminate(&self, code: u32) -> io::Result<()> {
        // SAFETY: a Job handle this value owns.
        if unsafe { TerminateJobObject(self.raw(), code) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    /// How many processes in the Job have not ended.
    pub fn active(&self) -> io::Result<u32> {
        let mut info = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        // SAFETY: the structure is the class's own, alive for the call, and
        // no length is asked back.
        let ok = unsafe {
            QueryInformationJobObject(self.raw(), JobObjectBasicAccountingInformation, (&mut info as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(), std::mem::size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32, null_mut())
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(info.ActiveProcesses)
    }

    /// Ends every process in the Job and waits until none is left, `within`
    /// at most: whether none is. Windows ends them in its own time, so one
    /// may still hold its files open just after [`Job::terminate`]; and one
    /// being made at that moment may join only after it, so what is left is
    /// told to end again at each look.
    #[cfg(feature = "async")]
    pub async fn end(&self, within: std::time::Duration) -> io::Result<bool> {
        ended(|| self.terminate(1), || self.active(), within).await
    }
}

/// [`Job::end`], by what it calls. The first `terminate` that fails is the
/// caller's to know: nothing was told to end. After it, all were told once,
/// so whether any is left is for `active` alone to say.
#[cfg(feature = "async")]
async fn ended(terminate: impl Fn() -> io::Result<()>, active: impl Fn() -> io::Result<u32>, within: std::time::Duration) -> io::Result<bool> {
    let until = tokio::time::Instant::now() + within;
    terminate()?;
    loop {
        if active()? == 0 {
            return Ok(true);
        }
        if tokio::time::Instant::now() >= until {
            return Ok(false);
        }
        tokio::time::sleep(JOB_LOOK_EVERY).await;
        let _ = terminate();
    }
}

/// Windows' own system folder (`C:\Windows\System32`), as the system says
/// it, never the environment: local, and only an administrator writes in it.
pub fn system_folder() -> io::Result<PathBuf> {
    let mut buffer = [0u16; 261];
    // SAFETY: the buffer and its length in characters.
    let length = unsafe { GetSystemDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) } as usize;
    match buffer.get(..length) {
        Some([]) => Err(io::Error::last_os_error()),
        Some(path) => Ok(std::ffi::OsString::from_wide(path).into()),
        None => Err(io::Error::new(io::ErrorKind::InvalidData, "the system folder's path is too long")),
    }
}

/// Starts `command` in a new [`Job`], under the process-wide spawn lock
/// ([`super::spawn_lock`]). The child and everything it starts end when the
/// Job drops, whoever still runs. One that cannot be put in its Job is
/// killed before it runs an instruction, never started without it.
///
/// `flags` are the child's creation flags ([`CREATE_NO_WINDOW`], a process
/// group of its own; 0 for none): any set on `command` before are replaced,
/// as std keeps one set and cannot be asked for it.
#[cfg(feature = "async")]
pub fn spawn_in_job(command: &mut tokio::process::Command, flags: u32) -> io::Result<(tokio::process::Child, Job)> {
    use windows_sys::Win32::System::Threading::CREATE_SUSPENDED;
    let job = Job::new()?;
    command.creation_flags(flags | CREATE_SUSPENDED);
    let mut child = super::with_spawn_lock(|| command.spawn())?;
    let gone = || io::Error::new(io::ErrorKind::NotFound, "the child is gone already");
    let joined = child.raw_handle().ok_or_else(gone).and_then(|process| join_and_run(&job, process, child.id().ok_or_else(gone)?));
    match joined {
        Ok(()) => Ok((child, job)),
        Err(err) => {
            let _ = child.start_kill();
            Err(err)
        }
    }
}

/// [`spawn_in_job`] for a std `Command`: for a caller with no runtime.
pub fn spawn_std_in_job(command: &mut std::process::Command, flags: u32) -> io::Result<(std::process::Child, Job)> {
    use std::os::windows::process::CommandExt;
    use windows_sys::Win32::System::Threading::CREATE_SUSPENDED;
    let job = Job::new()?;
    command.creation_flags(flags | CREATE_SUSPENDED);
    let mut child = super::spawn_std(command)?;
    match join_and_run(&job, child.as_raw_handle(), child.id()) {
        Ok(()) => Ok((child, job)),
        Err(err) => {
            let _ = child.kill();
            let _ = child.wait();
            Err(err)
        }
    }
}

/// Puts the suspended child `pid` in `job`, then lets it run. `process` is
/// the handle its `Child` holds.
fn join_and_run(job: &Job, process: RawHandle, pid: u32) -> io::Result<()> {
    use windows_sys::Win32::System::JobObjects::AssignProcessToJobObject;
    // SAFETY: both handles are open for the call: `job`'s own, and the
    // child's, which its `Child` holds.
    if unsafe { AssignProcessToJobObject(job.raw(), process as HANDLE) } == 0 {
        return Err(io::Error::last_os_error());
    }
    // The `Child` holds the process open, so its id is no other's.
    resume(pid)
}

/// Resumes the threads of the process `pid`, started suspended. std keeps
/// no handle to a child's first thread, so it is found by a system snapshot.
fn resume(pid: u32) -> io::Result<()> {
    use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD, THREADENTRY32};
    use windows_sys::Win32::System::Threading::{OpenThread, ResumeThread, THREAD_SUSPEND_RESUME};
    // SAFETY: takes no pointer; the handle it makes is owned below.
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) };
    if snapshot == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    let snapshot = owned(snapshot);
    let mut entry = THREADENTRY32 { dwSize: std::mem::size_of::<THREADENTRY32>() as u32, ..Default::default() };
    let mut resumed = false;
    // SAFETY: an open snapshot, and an entry of the size it says.
    let mut more = unsafe { Thread32First(snapshot.as_raw_handle() as HANDLE, &mut entry) } != 0;
    while more {
        if entry.th32OwnerProcessID == pid {
            // SAFETY: takes no pointer; the handle is owned below.
            let thread = unsafe { OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID) };
            if thread.is_null() {
                return Err(io::Error::last_os_error());
            }
            let thread = owned(thread);
            // SAFETY: a thread handle opened just now with the right it needs.
            if unsafe { ResumeThread(thread.as_raw_handle() as HANDLE) } == u32::MAX {
                return Err(io::Error::last_os_error());
            }
            resumed = true;
        }
        // SAFETY: as for the first.
        more = unsafe { Thread32Next(snapshot.as_raw_handle() as HANDLE, &mut entry) } != 0;
    }
    if resumed {
        Ok(())
    } else {
        Err(io::Error::new(io::ErrorKind::NotFound, "the child's first thread was not found"))
    }
}

#[cfg(all(test, feature = "async"))]
mod tests {
    use super::*;
    use std::cell::Cell;
    use std::time::Duration;

    /// `terminate` refused from its `from`th call on (the first is 1).
    fn refused_from(calls: &Cell<u32>, from: u32) -> io::Result<()> {
        calls.set(calls.get() + 1);
        if calls.get() >= from {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        Ok(())
    }

    #[tokio::test]
    async fn only_the_first_refusal_to_end_a_job_is_an_error() {
        let within = Duration::from_secs(5);
        let (calls, looks) = (Cell::new(0), Cell::new(0));
        let first = ended(|| refused_from(&calls, 1), || panic!("not looked at"), within).await;
        assert_eq!(first.unwrap_err().kind(), io::ErrorKind::PermissionDenied);
        assert_eq!(calls.get(), 1);

        // Refused later, two still ending: waited for until none is left.
        calls.set(0);
        let two_looks_long = || {
            looks.set(looks.get() + 1);
            Ok(if looks.get() <= 2 { 2 } else { 0 })
        };
        assert!(ended(|| refused_from(&calls, 2), two_looks_long, within).await.unwrap());
        assert_eq!((calls.get(), looks.get()), (3, 3), "told again at each look");
    }

    #[tokio::test]
    async fn a_job_that_never_empties_is_waited_for_no_longer_than_asked() {
        let calls = Cell::new(0);
        let began = std::time::Instant::now();
        assert!(!ended(|| refused_from(&calls, 2), || Ok(1), Duration::from_millis(100)).await.unwrap());
        assert!(began.elapsed() >= Duration::from_millis(100) && calls.get() > 1, "{:?}, {} calls", began.elapsed(), calls.get());
        assert!(ended(|| Ok(()), || Err(io::ErrorKind::Other.into()), Duration::from_secs(5)).await.is_err(), "one that cannot be looked at");
    }
}
