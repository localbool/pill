//! Processes the shim runs on Windows (W1e): in a pseudo-console (ConPTY)
//! or on pipes, always inside a Job of the shim's own that kills the whole
//! tree when closed and lets nothing break away from it; and the shim's own
//! detached start. Plain `std` and `windows-sys` alone: no `tokio`, no
//! `portable-pty`, no harness (the shim links this lean).
//!
//! - [`Job`]: `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, never
//!   `JOB_OBJECT_LIMIT_BREAKAWAY_OK`; the child joins it as it is made
//!   (`PROC_THREAD_ATTRIBUTE_JOB_LIST`), so nothing it starts runs outside
//!   it, not for a moment. [`Job::terminate`] ends the child and every
//!   process it started at once.
//! - [`spawn`] with a terminal: `CreatePseudoConsole`, the child attached by
//!   `PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE`, started suspended so its output
//!   is read from its first byte ([`Child::resume`]). [`PseudoConsole::close`]
//!   is meant to be called while the output is still read: ConPTY flushes
//!   on close, and a reader that stopped would block it.
//! - [`spawn`] on pipes: only the child's three standard handles are
//!   inherited (`PROC_THREAD_ATTRIBUTE_HANDLE_LIST`), no window
//!   (`CREATE_NO_WINDOW`).
//! - [`spawn_detached`]: `bInheritHandles = FALSE`, so a detached shim keeps
//!   nothing of whoever started it (no pipe that would hold a reader open).

use std::ffi::{c_void, OsStr, OsString};
use std::fs::File;
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};
use std::path::{Path, PathBuf};
use std::ptr::{null, null_mut};
use std::sync::Mutex;
use std::time::Duration;

use windows_sys::Win32::Foundation::{GetLastError, SetHandleInformation, HANDLE, HANDLE_FLAG_INHERIT, INVALID_HANDLE_VALUE, WAIT_OBJECT_0, WAIT_TIMEOUT};
use windows_sys::Win32::Security::SECURITY_ATTRIBUTES;
use windows_sys::Win32::System::Console::{ClosePseudoConsole, CreatePseudoConsole, ResizePseudoConsole, SetConsoleCtrlHandler, COORD, HPCON};
use windows_sys::Win32::System::Pipes::CreatePipe;
use windows_sys::Win32::System::Threading::{
    CreateProcessW, DeleteProcThreadAttributeList, GetExitCodeProcess, InitializeProcThreadAttributeList, ResumeThread, UpdateProcThreadAttribute, WaitForSingleObject, CREATE_NO_WINDOW, CREATE_SUSPENDED,
    CREATE_UNICODE_ENVIRONMENT, EXTENDED_STARTUPINFO_PRESENT, INFINITE, LPPROC_THREAD_ATTRIBUTE_LIST, PROCESS_INFORMATION, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, PROC_THREAD_ATTRIBUTE_JOB_LIST,
    PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, STARTF_USESTDHANDLES, STARTUPINFOEXW, STARTUPINFOW,
};

use super::{batch_safe, command_line, plain_dir, program_name_ok};

fn owned(handle: HANDLE) -> OwnedHandle {
    // SAFETY: every caller passes a handle it just made and owns alone.
    unsafe { OwnedHandle::from_raw_handle(handle as RawHandle) }
}

fn wide(text: &OsStr) -> Vec<u16> {
    text.encode_wide().chain(std::iter::once(0)).collect()
}

pub use crate::process::windows::Job;

/// A pseudo-console, closed once (by [`PseudoConsole::close`] or on drop).
pub struct PseudoConsole(Mutex<Option<HPCON>>);

impl PseudoConsole {
    /// Tells the program its terminal is now `cols` by `rows`.
    pub fn resize(&self, cols: u16, rows: u16) -> io::Result<()> {
        let held = self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let Some(hpc) = *held else { return Err(io::Error::new(io::ErrorKind::BrokenPipe, "the terminal is closed")) };
        // SAFETY: a pseudo-console this value holds open (the lock keeps
        // `close` from closing it meanwhile).
        let result = unsafe { ResizePseudoConsole(hpc, size(cols, rows)) };
        if result < 0 {
            return Err(io::Error::from_raw_os_error(result & 0xFFFF));
        }
        Ok(())
    }

    /// Closes the pseudo-console: the program's terminal goes, and its
    /// output reaches its end. Call while the output is still read.
    pub fn close(&self) {
        let taken = self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take();
        if let Some(hpc) = taken {
            // SAFETY: a pseudo-console opened by `spawn`, closed once.
            unsafe { ClosePseudoConsole(hpc) };
        }
    }
}

impl Drop for PseudoConsole {
    fn drop(&mut self) {
        self.close();
    }
}

fn size(cols: u16, rows: u16) -> COORD {
    COORD { X: cols.clamp(1, i16::MAX as u16) as i16, Y: rows.clamp(1, i16::MAX as u16) as i16 }
}

/// A child the shim started, in its Job.
pub struct Child {
    pub pid: u32,
    process: OwnedHandle,
    /// Its first thread while it waits to be resumed.
    thread: Option<OwnedHandle>,
    /// Its Job, shared with whoever signals it.
    pub job: std::sync::Arc<Job>,
    /// Its input: its standard input's pipe, or the terminal's input.
    pub stdin: Option<File>,
    /// Its output: standard output's pipe, or everything the terminal shows.
    pub stdout: Option<File>,
    /// Its standard error's pipe (none in a terminal).
    pub stderr: Option<File>,
    pub console: Option<std::sync::Arc<PseudoConsole>>,
}

impl Child {
    /// Lets the child run (it starts suspended, so its output is read from
    /// its first byte).
    pub fn resume(&mut self) -> io::Result<()> {
        if let Some(thread) = self.thread.take() {
            // SAFETY: the child's first thread, owned here, suspended once.
            if unsafe { ResumeThread(thread.as_raw_handle() as HANDLE) } == u32::MAX {
                return Err(io::Error::last_os_error());
            }
        }
        Ok(())
    }

    /// Waits for the child to end: its exit code.
    pub fn wait(&self) -> io::Result<u32> {
        wait_process(&self.process, None).map(|code| code.unwrap_or(u32::MAX))
    }

    /// The child's process handle (to wait on beside others).
    pub fn process(&self) -> &OwnedHandle {
        &self.process
    }
}

/// Waits up to `timeout` (`None`: for ever) for `process` to end: its exit
/// code, or `None` when it still runs.
pub fn wait_process(process: &OwnedHandle, timeout: Option<Duration>) -> io::Result<Option<u32>> {
    let millis = timeout.map_or(INFINITE, |t| u32::try_from(t.as_millis()).unwrap_or(INFINITE - 1).min(INFINITE - 1));
    // SAFETY: a process handle the caller holds.
    match unsafe { WaitForSingleObject(process.as_raw_handle() as HANDLE, millis) } {
        WAIT_OBJECT_0 => {
            let mut code = 0u32;
            // SAFETY: as above.
            if unsafe { GetExitCodeProcess(process.as_raw_handle() as HANDLE, &mut code) } == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(Some(code))
        }
        WAIT_TIMEOUT => Ok(None),
        _ => Err(io::Error::last_os_error()),
    }
}

/// A process attribute list of `count` entries, deleted when dropped. The
/// values the entries point at must outlive it (and the create call).
struct Attributes {
    buffer: Vec<u64>,
}

impl Attributes {
    fn new(count: u32) -> io::Result<Attributes> {
        let mut size = 0usize;
        // SAFETY: a size query; it fails with ERROR_INSUFFICIENT_BUFFER.
        unsafe { InitializeProcThreadAttributeList(null_mut(), count, 0, &mut size) };
        let mut buffer = vec![0u64; size.div_ceil(8).max(1)];
        // SAFETY: the buffer is at least `size` bytes, aligned for the list.
        if unsafe { InitializeProcThreadAttributeList(buffer.as_mut_ptr().cast(), count, 0, &mut size) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Attributes { buffer })
    }

    fn list(&mut self) -> LPPROC_THREAD_ATTRIBUTE_LIST {
        self.buffer.as_mut_ptr().cast()
    }

    /// Sets `attribute` to `size` bytes at `value` (kept alive by the caller).
    fn set(&mut self, attribute: u32, value: *const c_void, size: usize) -> io::Result<()> {
        // SAFETY: an initialized list; the value outlives it (the caller's).
        if unsafe { UpdateProcThreadAttribute(self.list(), 0, attribute as usize, value, size, null_mut(), null()) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
}

impl Drop for Attributes {
    fn drop(&mut self) {
        // SAFETY: a list initialized by `new`, deleted once.
        unsafe { DeleteProcThreadAttributeList(self.list()) };
    }
}

/// A pipe's two ends, inheritable or not.
fn pipe(inheritable: bool) -> io::Result<(OwnedHandle, OwnedHandle)> {
    let attributes = SECURITY_ATTRIBUTES { nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32, lpSecurityDescriptor: null_mut(), bInheritHandle: i32::from(inheritable) };
    let (mut read, mut write): (HANDLE, HANDLE) = (null_mut(), null_mut());
    // SAFETY: plain out-parameters; the handles are owned below.
    if unsafe { CreatePipe(&mut read, &mut write, &attributes, 0) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok((owned(read), owned(write)))
}

/// `handle` kept from any child (the parent's end of a pipe).
fn not_inherited(handle: &OwnedHandle) -> io::Result<()> {
    // SAFETY: a handle this process owns.
    if unsafe { SetHandleInformation(handle.as_raw_handle() as HANDLE, HANDLE_FLAG_INHERIT, 0) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// The program `name` is, as the shim runs it: a path as it is (with an
/// extension from `PATHEXT` when it has none and is not there as named),
/// else found in `PATH` (never the current folder). `NotFound` otherwise.
pub fn resolve_program(name: &OsStr) -> io::Result<PathBuf> {
    let text = name.to_string_lossy();
    let exts: Vec<String> = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into()).split(';').filter(|e| !e.is_empty()).map(str::to_owned).collect();
    let has_ext = Path::new(name).extension().is_some();
    let candidates = |base: PathBuf| -> Vec<PathBuf> {
        let mut out = vec![];
        if has_ext {
            out.push(base.clone());
        }
        for ext in &exts {
            let mut with = base.clone().into_os_string();
            with.push(ext);
            out.push(PathBuf::from(with));
        }
        out
    };
    if text.contains(['\\', '/', ':']) {
        let base = PathBuf::from(name);
        if base.is_file() {
            return Ok(base);
        }
        return candidates(base).into_iter().find(|p| p.is_file()).ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, format!("{text}: no such program")));
    }
    let path = std::env::var_os("PATH").unwrap_or_default();
    for dir in std::env::split_paths(&path).filter(|d| d.is_absolute()) {
        if let Some(found) = candidates(dir.join(name)).into_iter().find(|p| p.is_file()) {
            return Ok(found);
        }
    }
    Err(io::Error::new(io::ErrorKind::NotFound, format!("{text}: not found in PATH")))
}

/// What `CreateProcessW` is given to run `cmd`: the program's own path and
/// a command line. A batch file (`.bat`, `.cmd`) runs through `cmd.exe /d
/// /s /c`, and only with arguments `cmd.exe` cannot read as anything else
/// ([`super::batch_safe`]); anything else is refused, never escaped.
fn program_and_line(cmd: &[OsString]) -> io::Result<(Vec<u16>, Vec<u16>)> {
    let first = cmd.first().ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "no command to run"))?;
    let program = resolve_program(first)?;
    // A name Windows reads another way (`run.bat `, `run.bat.`,
    // `run.bat::$DATA`) is never classified, let alone run: it could be a
    // batch file that does not look like one.
    if !program.file_name().is_some_and(program_name_ok) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, format!("{}: a program's name Windows would read another way", program.display())));
    }
    let batch = program.extension().is_some_and(|e| e.eq_ignore_ascii_case("bat") || e.eq_ignore_ascii_case("cmd"));
    if !batch {
        return Ok((wide(program.as_os_str()), command_line(program.as_os_str(), &cmd[1..])?));
    }
    if !batch_safe(program.as_os_str()) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, format!("{}: a batch file's path cmd.exe could read as its own", program.display())));
    }
    for arg in &cmd[1..] {
        if !batch_safe(arg) {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, format!("{}: an argument a batch file cannot be given safely: {arg:?}", program.display())));
        }
    }
    let comspec = crate::process::windows::system_folder()?.join("cmd.exe");
    let inner = command_line(program.as_os_str(), &cmd[1..])?;
    let mut line: Vec<u16> = "cmd.exe /d /s /c \"".encode_utf16().collect();
    line.extend_from_slice(&inner[..inner.len() - 1]);
    line.push(u16::from(b'"'));
    line.push(0);
    Ok((wide(comspec.as_os_str()), line))
}

/// Starts `cmd` in a new Job, suspended ([`Child::resume`] lets it run),
/// in `cwd` (else the shim's own folder): in a pseudo-console of `pty`
/// (`cols`, `rows`), or on pipes. It inherits the shim's environment.
pub fn spawn(cmd: &[OsString], cwd: Option<&Path>, pty: Option<(u16, u16)>) -> io::Result<Child> {
    let (program, mut line) = program_and_line(cmd)?;
    let cwd = cwd.map(plain_dir).transpose()?.map(|dir| wide(dir.as_os_str()));
    let cwd_ptr = cwd.as_ref().map_or(null(), |dir| dir.as_ptr());
    let job = std::sync::Arc::new(Job::new()?);
    let jobs = [job.raw()];
    let mut info = STARTUPINFOEXW::default();
    info.StartupInfo.cb = std::mem::size_of::<STARTUPINFOEXW>() as u32;
    let mut process = PROCESS_INFORMATION::default();
    match pty {
        Some((cols, rows)) => {
            let (pty_input, input) = pipe(false)?;
            let (output, pty_output) = pipe(false)?;
            let mut hpc: HPCON = 0;
            // SAFETY: the two pipe ends are valid; ConPTY duplicates them.
            let result = unsafe { CreatePseudoConsole(size(cols, rows), pty_input.as_raw_handle() as HANDLE, pty_output.as_raw_handle() as HANDLE, 0, &mut hpc) };
            if result < 0 {
                return Err(io::Error::from_raw_os_error(result & 0xFFFF));
            }
            let console = std::sync::Arc::new(PseudoConsole(Mutex::new(Some(hpc))));
            let mut attributes = Attributes::new(2)?;
            // The HPCON itself is the value (not a pointer to it).
            attributes.set(PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, hpc as *const c_void, std::mem::size_of::<HPCON>())?;
            attributes.set(PROC_THREAD_ATTRIBUTE_JOB_LIST, jobs.as_ptr().cast(), std::mem::size_of_val(&jobs))?;
            info.lpAttributeList = attributes.list();
            // No standard handles of the shim's reach the child: everything
            // it reads and writes is the terminal's.
            info.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
            info.StartupInfo.hStdInput = INVALID_HANDLE_VALUE;
            info.StartupInfo.hStdOutput = INVALID_HANDLE_VALUE;
            info.StartupInfo.hStdError = INVALID_HANDLE_VALUE;
            // Ctrl+C reaches the child as ^C (a detached shim ignores it,
            // and a child inherits that).
            // SAFETY: no handler: restores the default processing.
            unsafe { SetConsoleCtrlHandler(None, 0) };
            // SAFETY: every pointer is alive for the call (program, line,
            // cwd, the attribute list and the values it points at).
            let ok = unsafe {
                CreateProcessW(
                    program.as_ptr(),
                    line.as_mut_ptr(),
                    null(),
                    null(),
                    0,
                    EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_SUSPENDED,
                    null(),
                    cwd_ptr,
                    (&info as *const STARTUPINFOEXW).cast::<STARTUPINFOW>(),
                    &mut process,
                )
            };
            drop(attributes);
            if ok == 0 {
                return Err(io::Error::last_os_error());
            }
            // The terminal's own ends: ConPTY holds its copies.
            drop((pty_input, pty_output));
            Ok(Child {
                pid: process.dwProcessId,
                process: owned(process.hProcess),
                thread: Some(owned(process.hThread)),
                job,
                stdin: Some(File::from(input)),
                stdout: Some(File::from(output)),
                stderr: None,
                console: Some(console),
            })
        }
        None => {
            // The process-wide spawn lock, from the first inheritable pipe
            // end to the last one closed: no other spawn of this process
            // inherits the child's ends meanwhile.
            let spawning = crate::process::spawn_lock();
            let (child_in, input) = pipe(true)?;
            not_inherited(&input)?;
            let (output, child_out) = pipe(true)?;
            not_inherited(&output)?;
            let (errors, child_err) = pipe(true)?;
            not_inherited(&errors)?;
            let inherited = [child_in.as_raw_handle() as HANDLE, child_out.as_raw_handle() as HANDLE, child_err.as_raw_handle() as HANDLE];
            let mut attributes = Attributes::new(2)?;
            attributes.set(PROC_THREAD_ATTRIBUTE_HANDLE_LIST, inherited.as_ptr().cast(), std::mem::size_of_val(&inherited))?;
            attributes.set(PROC_THREAD_ATTRIBUTE_JOB_LIST, jobs.as_ptr().cast(), std::mem::size_of_val(&jobs))?;
            info.lpAttributeList = attributes.list();
            info.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
            info.StartupInfo.hStdInput = inherited[0];
            info.StartupInfo.hStdOutput = inherited[1];
            info.StartupInfo.hStdError = inherited[2];
            // SAFETY: as above; only the three handles listed are inherited.
            let ok = unsafe {
                CreateProcessW(
                    program.as_ptr(),
                    line.as_mut_ptr(),
                    null(),
                    null(),
                    1,
                    EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW | CREATE_SUSPENDED,
                    null(),
                    cwd_ptr,
                    (&info as *const STARTUPINFOEXW).cast::<STARTUPINFOW>(),
                    &mut process,
                )
            };
            drop(attributes);
            if ok == 0 {
                return Err(io::Error::last_os_error());
            }
            drop((child_in, child_out, child_err));
            drop(spawning);
            Ok(Child {
                pid: process.dwProcessId,
                process: owned(process.hProcess),
                thread: Some(owned(process.hThread)),
                job,
                stdin: Some(File::from(input)),
                stdout: Some(File::from(output)),
                stderr: Some(File::from(errors)),
                console: None,
            })
        }
    }
}

/// The environment block for a child: this process's, less `remove`, with
/// `add`; sorted as Windows keeps it, UTF-16, double-NUL-ended.
fn environment(remove: &[OsString], add: &[(OsString, OsString)]) -> Vec<u16> {
    let upper = |name: &OsStr| name.to_string_lossy().to_uppercase();
    let removed: Vec<String> = remove.iter().chain(add.iter().map(|(name, _)| name)).map(|name| upper(name)).collect();
    let mut vars: Vec<(OsString, OsString)> = std::env::vars_os().filter(|(name, _)| !removed.contains(&upper(name))).collect();
    vars.extend(add.iter().cloned());
    vars.sort_by_key(|(name, _)| upper(name));
    let mut block = Vec::new();
    for (name, value) in vars {
        block.extend(name.encode_wide());
        block.push(u16::from(b'='));
        block.extend(value.encode_wide());
        block.push(0);
    }
    if block.is_empty() {
        block.push(0);
    }
    block.push(0);
    block
}

/// Starts `program` with `args`, inheriting no handle at all, with
/// `flags` (`DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | …`), this
/// process's environment less `remove` and with `add`: its process handle
/// and id. It runs at once.
pub fn spawn_detached(program: &Path, args: &[OsString], flags: u32, remove: &[OsString], add: &[(OsString, OsString)]) -> io::Result<(OwnedHandle, u32)> {
    let app = wide(program.as_os_str());
    let mut line = command_line(program.as_os_str(), args)?;
    let env = environment(remove, add);
    let info = STARTUPINFOW { cb: std::mem::size_of::<STARTUPINFOW>() as u32, ..STARTUPINFOW::default() };
    let mut process = PROCESS_INFORMATION::default();
    // SAFETY: every pointer is alive for the call; no handle is inherited.
    let ok = unsafe { CreateProcessW(app.as_ptr(), line.as_mut_ptr(), null(), null(), 0, flags | CREATE_UNICODE_ENVIRONMENT, env.as_ptr().cast(), null(), &info, &mut process) };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    drop(owned(process.hThread));
    Ok((owned(process.hProcess), process.dwProcessId))
}

/// The last Windows error, as a number (for a caller that retries on one).
pub fn last_error_code() -> u32 {
    // SAFETY: reads this thread's last error code.
    unsafe { GetLastError() }
}
