//! Named pipes as private local endpoints (W1e).
//!
//! - **Names** ([`endpoint`], [`endpoint_for_path`]): per user and key
//!   ([`super::pipe_name`]), never from what a peer says.
//! - **Server** ([`bind`], [`PipeListener`]): every instance made with a
//!   protected owner-only DACL (`storage::windows::OwnerOnly`),
//!   `PIPE_REJECT_REMOTE_CLIENTS`, overlapped; the first with
//!   `FILE_FLAG_FIRST_PIPE_INSTANCE`, so a name another process holds is
//!   refused (`AddrInUse`) rather than shared. One instance always waits for
//!   the next client, so the name never goes while the server runs (no
//!   squatting between two clients). Every client is checked to be this
//!   user (`ImpersonateNamedPipeClient`, its token's SID, `RevertToSelf`
//!   whatever happens) and dropped if not.
//! - **Client** ([`connect`]): opened with `SECURITY_IDENTIFICATION` (a
//!   server can only learn who connects, never act as it), a busy pipe
//!   waited for up to the timeout, and the server's pipe checked by its
//!   owner and DACL (`storage::windows::check_descriptor`) before a byte is
//!   sent: a pipe another user made under this name is refused.
//! - **Streams** ([`PipeStream`]): every read and write overlapped, each
//!   with an event of its own, so one thread may read while another writes
//!   on the same pipe. A read or write that times out is cancelled
//!   (`CancelIoEx`) and waited for (`GetOverlappedResult(.., TRUE)`) before
//!   its buffer and `OVERLAPPED` go: the kernel never writes into freed
//!   memory. [`PipeCloser::close`] ends the stream from any thread, a
//!   blocked read returning end of file.

use std::io::{self, Read, Write};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};
use std::path::Path;
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::{
    GetLastError, ERROR_ACCESS_DENIED, ERROR_BROKEN_PIPE, ERROR_FILE_NOT_FOUND, ERROR_IO_PENDING, ERROR_NO_DATA, ERROR_OPERATION_ABORTED, ERROR_PIPE_BUSY, ERROR_PIPE_CONNECTED, ERROR_PIPE_NOT_CONNECTED,
    ERROR_SEM_TIMEOUT, ERROR_SUCCESS, GENERIC_READ, GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE, WAIT_OBJECT_0, WAIT_TIMEOUT,
};
use windows_sys::Win32::Security::Authorization::{GetSecurityInfo, SE_KERNEL_OBJECT};
use windows_sys::Win32::Security::{EqualSid, GetTokenInformation, RevertToSelf, TokenUser, ACL, DACL_SECURITY_INFORMATION, OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID, TOKEN_QUERY, TOKEN_USER};
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, ReadFile, WriteFile, FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAG_OVERLAPPED, OPEN_EXISTING, PIPE_ACCESS_DUPLEX, SECURITY_IDENTIFICATION, SECURITY_SQOS_PRESENT,
};
use windows_sys::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, ImpersonateNamedPipeClient, WaitNamedPipeW, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
};
use windows_sys::Win32::System::Threading::{CreateEventW, GetCurrentThread, OpenThreadToken, WaitForSingleObject, INFINITE};
use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};

use super::{path_key, pipe_name, Endpoint, LocalTransport};
use crate::storage::windows::{check_descriptor, sid_text, Local, OwnerOnly, User};
use crate::PlatformCapability;

/// How long a client waits for a busy pipe unless told: 2 seconds.
pub const DEFAULT_CONNECT_TIMEOUT: Duration = Duration::from_secs(2);
/// Each pipe instance's buffers, each way.
const BUFFER: u32 = 64 * 1024;

fn wide(text: &std::ffi::OsStr) -> Vec<u16> {
    text.encode_wide().chain(std::iter::once(0)).collect()
}

fn last_error() -> u32 {
    // SAFETY: reads this thread's last error code.
    unsafe { GetLastError() }
}

fn os_error(code: u32) -> io::Error {
    io::Error::from_raw_os_error(code as i32)
}

/// The SID of the user this process runs as, as `S-1-…`.
fn user_sid_text() -> io::Result<String> {
    let user = User::current()?;
    Ok(sid_text(user.sid()))
}

/// The pipe for `purpose` and `id`, private to this user.
pub fn endpoint(purpose: &str, id: &str) -> io::Result<Endpoint> {
    if id.contains('\0') {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "an id with a NUL in it"));
    }
    Ok(Endpoint::from(pipe_name(purpose, &user_sid_text()?, id)?))
}

/// The pipe for `purpose` keyed by the full path `path` (a shim's
/// `--socket`): the same pipe however the path is spelled
/// ([`super::path_key`]), private to this user.
pub fn endpoint_for_path(purpose: &str, path: &Path) -> io::Result<Endpoint> {
    Ok(Endpoint::from(pipe_name(purpose, &user_sid_text()?, &path_key(path)?)?))
}

/// A manual-reset event, owned.
fn event() -> io::Result<OwnedHandle> {
    // SAFETY: no attributes, no name; the handle is owned below.
    let handle = unsafe { CreateEventW(null(), 1, 0, null()) };
    if handle.is_null() {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: a handle just made, owned by nothing else.
    Ok(unsafe { OwnedHandle::from_raw_handle(handle as RawHandle) })
}

/// A pipe's handle, shared by a stream's clones and its closer.
pub struct PipeHandle {
    handle: OwnedHandle,
    closed: AtomicBool,
    /// Timeouts in milliseconds; 0 waits for ever.
    read_timeout: AtomicU64,
    write_timeout: AtomicU64,
}

impl PipeHandle {
    /// A pipe's end, closed (never disconnected: an instance is not used
    /// again, and a close lets the other end read what is buffered before
    /// it sees the pipe broken) when the last clone goes.
    fn new(handle: OwnedHandle) -> PipeHandle {
        PipeHandle { handle, closed: AtomicBool::new(false), read_timeout: AtomicU64::new(0), write_timeout: AtomicU64::new(0) }
    }

    fn raw(&self) -> HANDLE {
        self.handle.as_raw_handle() as HANDLE
    }

    fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
        // SAFETY: the handle is alive (held by `self`); every pending
        // operation on it is cancelled, each waited for by its own caller.
        unsafe { CancelIoEx(self.raw(), null()) };
    }

    /// One overlapped read or write, waited for up to `timeout`.
    ///
    /// The `OVERLAPPED` is boxed and both it and the buffer outlive the
    /// operation on every path: a wait that times out cancels it and then
    /// waits (`GetOverlappedResult(.., TRUE)`) until the kernel lets go.
    fn transfer(&self, buf: *mut u8, len: u32, write: bool, timeout: Option<Duration>) -> io::Result<usize> {
        if self.closed.load(Ordering::SeqCst) {
            return if write { Err(io::Error::from(io::ErrorKind::BrokenPipe)) } else { Ok(0) };
        }
        let event = event()?;
        // SAFETY: a zeroed OVERLAPPED is a valid one; it gets its event.
        let mut overlapped: Box<OVERLAPPED> = Box::new(unsafe { std::mem::zeroed() });
        overlapped.hEvent = event.as_raw_handle() as HANDLE;
        let ov: *mut OVERLAPPED = &mut *overlapped;
        // SAFETY: the buffer is `len` bytes, alive (borrowed by the caller)
        // until this function returns, which is never before the operation
        // has finished, as is the boxed OVERLAPPED.
        let started = unsafe {
            if write {
                WriteFile(self.raw(), buf, len, null_mut(), ov)
            } else {
                ReadFile(self.raw(), buf, len, null_mut(), ov)
            }
        };
        if started == 0 {
            let code = last_error();
            if code != ERROR_IO_PENDING {
                return self.finished(code, write);
            }
            // Closed by another thread between the check above and the
            // start: its CancelIoEx may have come first, so cancel this.
            if self.closed.load(Ordering::SeqCst) {
                // SAFETY: the operation started above, on a live handle.
                unsafe { CancelIoEx(self.raw(), ov) };
            }
            let millis = timeout.map_or(INFINITE, |t| u32::try_from(t.as_millis()).unwrap_or(INFINITE - 1).clamp(1, INFINITE - 1));
            // SAFETY: an event this function owns.
            let waited = unsafe { WaitForSingleObject(overlapped.hEvent, millis) };
            if waited == WAIT_TIMEOUT {
                // SAFETY: the operation is the one started above; it is
                // cancelled, then waited for to its end before the box and
                // the buffer may go.
                unsafe { CancelIoEx(self.raw(), ov) };
                let mut done = 0u32;
                // SAFETY: as above; TRUE waits for the cancelled operation.
                let ok = unsafe { GetOverlappedResult(self.raw(), ov, &mut done, 1) };
                if ok != 0 {
                    // It ended just as it was cancelled: what it moved counts.
                    return Ok(done as usize);
                }
                let code = last_error();
                if code == ERROR_OPERATION_ABORTED {
                    // Part of it moved before the cancel took: that counts.
                    if done > 0 {
                        return Ok(done as usize);
                    }
                    // Closed meanwhile: end of file, as any closed read.
                    if self.closed.load(Ordering::SeqCst) {
                        return self.finished(code, write);
                    }
                    return Err(io::Error::new(io::ErrorKind::TimedOut, "the pipe did not answer in time"));
                }
                return self.finished(code, write);
            }
            if waited != WAIT_OBJECT_0 {
                // A wait that failed: cancel and wait as above before going.
                let err = io::Error::last_os_error();
                let mut done = 0u32;
                // SAFETY: as above.
                unsafe {
                    CancelIoEx(self.raw(), ov);
                    GetOverlappedResult(self.raw(), ov, &mut done, 1);
                }
                return Err(err);
            }
        }
        let mut done = 0u32;
        // SAFETY: the operation has completed (its event is set, or it
        // finished at once); this only reads its result.
        let ok = unsafe { GetOverlappedResult(self.raw(), ov, &mut done, 1) };
        if ok == 0 {
            return self.finished(last_error(), write);
        }
        Ok(done as usize)
    }

    /// What an operation that failed with `code` means to its caller: end
    /// of file for a read of a pipe the other side (or a closer) ended.
    fn finished(&self, code: u32, write: bool) -> io::Result<usize> {
        let ended = matches!(code, ERROR_BROKEN_PIPE | ERROR_NO_DATA | ERROR_PIPE_NOT_CONNECTED) || (code == ERROR_OPERATION_ABORTED && self.closed.load(Ordering::SeqCst));
        match (ended, write) {
            (true, false) => Ok(0),
            (true, true) => Err(io::Error::from(io::ErrorKind::BrokenPipe)),
            (false, _) => Err(os_error(code)),
        }
    }
}

fn millis(timeout: Option<Duration>) -> io::Result<u64> {
    match timeout {
        None => Ok(0),
        Some(t) if t.is_zero() => Err(io::Error::new(io::ErrorKind::InvalidInput, "a zero timeout")),
        Some(t) => Ok(u64::try_from(t.as_millis()).unwrap_or(u64::MAX).max(1)),
    }
}

fn duration(millis: u64) -> Option<Duration> {
    (millis != 0).then(|| Duration::from_millis(millis))
}

/// A connected pipe: `Read` and `Write`, cloned to read on one thread and
/// write on another ([`PipeStream::try_clone`]).
pub struct PipeStream {
    pipe: Arc<PipeHandle>,
}

impl PipeStream {
    /// Another handle on the same pipe (the same timeouts, the same closer).
    pub fn try_clone(&self) -> io::Result<PipeStream> {
        Ok(PipeStream { pipe: self.pipe.clone() })
    }

    /// How long a read may wait; `None`: for ever. Shared by every clone.
    pub fn set_read_timeout(&self, timeout: Option<Duration>) -> io::Result<()> {
        self.pipe.read_timeout.store(millis(timeout)?, Ordering::Release);
        Ok(())
    }

    /// How long a write may wait; `None`: for ever. Shared by every clone.
    pub fn set_write_timeout(&self, timeout: Option<Duration>) -> io::Result<()> {
        self.pipe.write_timeout.store(millis(timeout)?, Ordering::Release);
        Ok(())
    }

    /// Something that ends this pipe from another thread.
    pub fn closer(&self) -> PipeCloser {
        PipeCloser(self.pipe.clone())
    }

    /// Ends the pipe: reads return end of file and writes fail, on every
    /// clone, a blocked one at once.
    pub fn shutdown(&self) {
        self.pipe.close();
    }

    /// The pipe's handle (for a check of its security).
    pub fn as_raw_handle(&self) -> RawHandle {
        self.pipe.handle.as_raw_handle()
    }
}

impl Read for PipeStream {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        (&*self).read(buf)
    }
}

impl Read for &PipeStream {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        let len = u32::try_from(buf.len()).unwrap_or(u32::MAX);
        let timeout = duration(self.pipe.read_timeout.load(Ordering::Acquire));
        self.pipe.transfer(buf.as_mut_ptr(), len, false, timeout)
    }
}

impl Write for PipeStream {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        (&*self).write(buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl Write for &PipeStream {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        let len = u32::try_from(buf.len()).unwrap_or(u32::MAX);
        let timeout = duration(self.pipe.write_timeout.load(Ordering::Acquire));
        // WriteFile only reads the buffer; the pointer is cast for the
        // shared transfer path.
        self.pipe.transfer(buf.as_ptr().cast_mut(), len, true, timeout)
    }

    /// A pipe write is done once the pipe holds it: nothing to flush. Never
    /// `FlushFileBuffers`, which would wait for the reader.
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// Ends a [`PipeStream`] from another thread.
#[derive(Clone)]
pub struct PipeCloser(Arc<PipeHandle>);

impl PipeCloser {
    pub fn close(&self) {
        self.0.close();
    }
}

/// One server instance of the pipe `name`, owner-only.
fn instance(name: &[u16], security: &mut OwnerOnly, first: bool) -> io::Result<OwnedHandle> {
    let attributes = security.attributes();
    let open = PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | if first { FILE_FLAG_FIRST_PIPE_INSTANCE } else { 0 };
    let mode = PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS;
    // SAFETY: `name` is NUL-ended; `attributes` and the descriptor it points
    // at (kept by `security`) live for the call.
    let handle = unsafe { CreateNamedPipeW(name.as_ptr(), open, mode, PIPE_UNLIMITED_INSTANCES, BUFFER, BUFFER, 0, &attributes) };
    if handle == INVALID_HANDLE_VALUE {
        let code = last_error();
        if first && code == ERROR_ACCESS_DENIED {
            return Err(io::Error::new(io::ErrorKind::AddrInUse, format!("{} is held by another process", String::from_utf16_lossy(&name[..name.len() - 1]))));
        }
        return Err(os_error(code));
    }
    // SAFETY: a handle just made, owned by nothing else.
    Ok(unsafe { OwnedHandle::from_raw_handle(handle as RawHandle) })
}

/// A bound pipe, accepting clients of this user.
pub struct PipeListener {
    name: Vec<u16>,
    security: std::sync::Mutex<OwnerOnly>,
    /// The instance waiting for the next client: there is always one, so
    /// the name stays this server's between two clients.
    waiting: std::sync::Mutex<Option<OwnedHandle>>,
}

// SAFETY: the security descriptor `OwnerOnly` holds is only read (by the
// create calls), under the mutex; the handles are owned and Send.
unsafe impl Send for PipeListener {}
// SAFETY: as above; every field is behind a mutex.
unsafe impl Sync for PipeListener {}

/// Binds `endpoint` (a pipe name, `\\.\pipe\…`): refused as `AddrInUse`
/// when another process holds the name.
pub fn bind(endpoint: &Endpoint) -> io::Result<PipeListener> {
    let shown = endpoint.as_os_str().to_string_lossy().into_owned();
    if !shown.starts_with(r"\\.\pipe\") {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, format!("{shown} is not a pipe's name")));
    }
    let name = wide(endpoint.as_os_str());
    let mut security = OwnerOnly::new(Path::new(&shown), false)?;
    let first = instance(&name, &mut security, true)?;
    Ok(PipeListener { name, security: std::sync::Mutex::new(security), waiting: std::sync::Mutex::new(Some(first)) })
}

/// Restores the thread's own token whatever happens.
struct Revert;

impl Drop for Revert {
    fn drop(&mut self) {
        // SAFETY: ends the impersonation this thread started.
        unsafe { RevertToSelf() };
    }
}

/// Whether the client connected on `pipe` is this user.
fn client_is_user(pipe: HANDLE) -> io::Result<bool> {
    let user = User::current()?;
    // SAFETY: a connected pipe; impersonation ends with `_revert`.
    if unsafe { ImpersonateNamedPipeClient(pipe) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let _revert = Revert;
    let mut token: HANDLE = null_mut();
    // SAFETY: the thread's impersonation token, opened as this process
    // (TRUE), closed below.
    if unsafe { OpenThreadToken(GetCurrentThread(), TOKEN_QUERY, 1, &mut token) } == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: a token handle just opened.
    let token = unsafe { OwnedHandle::from_raw_handle(token as RawHandle) };
    let mut len = 0u32;
    // SAFETY: a size query; the buffer below is as long as said.
    unsafe { GetTokenInformation(token.as_raw_handle() as HANDLE, TokenUser, null_mut(), 0, &mut len) };
    let mut buf = vec![0u64; (len as usize).div_ceil(8).max(1)];
    // SAFETY: as above.
    if unsafe { GetTokenInformation(token.as_raw_handle() as HANDLE, TokenUser, buf.as_mut_ptr().cast(), (buf.len() * 8) as u32, &mut len) } == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: the buffer holds a TOKEN_USER whose SID points inside it.
    let sid: PSID = unsafe { (*(buf.as_ptr() as *const TOKEN_USER)).User.Sid };
    // SAFETY: both SIDs are valid for the call.
    Ok(unsafe { EqualSid(sid, user.sid()) } != 0)
}

impl PipeListener {
    fn next_instance(&self) -> io::Result<OwnedHandle> {
        let mut security = self.security.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        instance(&self.name, &mut security, false)
    }

    /// The next client of this user, waiting for ever.
    pub fn accept(&self) -> io::Result<PipeStream> {
        loop {
            if let Some(stream) = self.accept_timeout(None)? {
                return Ok(stream);
            }
        }
    }

    /// The next client of this user, waiting up to `timeout` (`None`: for
    /// ever): `Ok(None)` when none came. A client that is not this user is
    /// dropped and refused as `PermissionDenied`.
    pub fn accept_timeout(&self, timeout: Option<Duration>) -> io::Result<Option<PipeStream>> {
        // Made before an instance is taken, so a failure here leaves the
        // waiting instance where it was.
        let event = event()?;
        let mut waiting = self.waiting.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let pipe = match waiting.take() {
            Some(pipe) => pipe,
            None => self.next_instance()?,
        };
        let raw = pipe.as_raw_handle() as HANDLE;
        // Every way out but a handed-out client puts the instance back,
        // disconnected, so the name never lapses (no squat between two).
        let keep = |waiting: &mut Option<OwnedHandle>, pipe: OwnedHandle| {
            // SAFETY: the instance this function holds.
            unsafe { DisconnectNamedPipe(pipe.as_raw_handle() as HANDLE) };
            *waiting = Some(pipe);
        };
        // SAFETY: a zeroed OVERLAPPED is valid; it gets its event.
        let mut overlapped: Box<OVERLAPPED> = Box::new(unsafe { std::mem::zeroed() });
        overlapped.hEvent = event.as_raw_handle() as HANDLE;
        let ov: *mut OVERLAPPED = &mut *overlapped;
        // SAFETY: the instance and the boxed OVERLAPPED outlive the
        // operation on every path below.
        if unsafe { ConnectNamedPipe(raw, ov) } == 0 {
            match last_error() {
                ERROR_PIPE_CONNECTED => {}
                ERROR_IO_PENDING => {
                    let millis = timeout.map_or(INFINITE, |t| u32::try_from(t.as_millis()).unwrap_or(INFINITE - 1).clamp(1, INFINITE - 1));
                    // SAFETY: an event this function owns.
                    let waited = unsafe { WaitForSingleObject(overlapped.hEvent, millis) };
                    let mut done = 0u32;
                    if waited != WAIT_OBJECT_0 {
                        // SAFETY: the connect started above is cancelled and
                        // waited for to its end before the box may go.
                        unsafe { CancelIoEx(raw, ov) };
                    }
                    // SAFETY: as above.
                    if unsafe { GetOverlappedResult(raw, ov, &mut done, 1) } == 0 {
                        let code = last_error();
                        keep(&mut waiting, pipe);
                        // No client (the wait ran out), or one that came and
                        // went: the instance waits for the next call.
                        return if matches!(code, ERROR_OPERATION_ABORTED | ERROR_NO_DATA | ERROR_BROKEN_PIPE) { Ok(None) } else { Err(os_error(code)) };
                    }
                }
                // A client that connected and closed before the call.
                ERROR_NO_DATA => {
                    keep(&mut waiting, pipe);
                    return Ok(None);
                }
                code => {
                    keep(&mut waiting, pipe);
                    return Err(os_error(code));
                }
            }
        }
        // The next instance before this one is handed out: the name never
        // lapses while the server runs. Without one, this client is let go
        // and its instance waits again.
        match self.next_instance() {
            Ok(next) => *waiting = Some(next),
            Err(err) => {
                keep(&mut waiting, pipe);
                return Err(err);
            }
        }
        drop(waiting);
        let stream = PipeStream { pipe: Arc::new(PipeHandle::new(pipe)) };
        match client_is_user(raw) {
            Ok(true) => Ok(Some(stream)),
            Ok(false) => Err(io::Error::new(io::ErrorKind::PermissionDenied, "refused: a client of another user")),
            Err(err) => Err(io::Error::new(io::ErrorKind::PermissionDenied, format!("refused: the client could not be told ({err})"))),
        }
    }
}

/// Connects to `endpoint`, waiting up to `timeout` for a busy pipe, and
/// checks that the server's pipe is this user's alone before using it.
pub fn connect(endpoint: &Endpoint, timeout: Duration) -> io::Result<PipeStream> {
    let shown = endpoint.as_os_str().to_string_lossy().into_owned();
    let name = wide(endpoint.as_os_str());
    let deadline = Instant::now() + timeout;
    let handle = loop {
        // SAFETY: `name` is NUL-ended; no security attributes, no template.
        let handle = unsafe { CreateFileW(name.as_ptr(), GENERIC_READ | GENERIC_WRITE, 0, null(), OPEN_EXISTING, FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, null_mut()) };
        if handle != INVALID_HANDLE_VALUE {
            break handle;
        }
        match last_error() {
            ERROR_PIPE_BUSY => {
                let left = deadline.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    return Err(io::Error::new(io::ErrorKind::TimedOut, format!("{shown} stayed busy")));
                }
                let millis = u32::try_from(left.as_millis()).unwrap_or(u32::MAX - 1).max(1);
                // SAFETY: `name` is NUL-ended.
                if unsafe { WaitNamedPipeW(name.as_ptr(), millis) } == 0 && last_error() == ERROR_SEM_TIMEOUT {
                    return Err(io::Error::new(io::ErrorKind::TimedOut, format!("{shown} stayed busy")));
                }
            }
            ERROR_FILE_NOT_FOUND => return Err(io::Error::new(io::ErrorKind::NotFound, format!("nothing listens at {shown}"))),
            code => return Err(os_error(code)),
        }
    };
    // SAFETY: a handle just opened, owned by nothing else.
    let handle = unsafe { OwnedHandle::from_raw_handle(handle as RawHandle) };
    check_server(&handle, &shown)?;
    Ok(PipeStream { pipe: Arc::new(PipeHandle::new(handle)) })
}

/// The server's pipe is this user's alone (owner and DACL), or refused: a
/// pipe another account made under this name is never spoken to.
fn check_server(handle: &OwnedHandle, shown: &str) -> io::Result<()> {
    let user = User::current()?;
    let mut owner: PSID = null_mut();
    let mut dacl: *mut ACL = null_mut();
    let mut descriptor: PSECURITY_DESCRIPTOR = null_mut();
    // SAFETY: the handle is alive for the call; `owner` and `dacl` point
    // into the descriptor it allocates, freed by `Local` after their use.
    let error = unsafe {
        GetSecurityInfo(handle.as_raw_handle() as HANDLE, SE_KERNEL_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION, &mut owner, null_mut(), &mut dacl, null_mut(), &mut descriptor)
    };
    if error != ERROR_SUCCESS {
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, format!("{shown}: its owner could not be read (Windows error {error})")));
    }
    let _descriptor = Local(descriptor);
    check_descriptor(owner, dacl, &user, Path::new(shown), "a local endpoint's pipe")
}

/// The OS's local transport on Windows: named pipes.
#[derive(Clone, Copy, Debug, Default)]
pub struct PipeTransport;

impl LocalTransport for PipeTransport {
    type Stream = PipeStream;
    type Listener = PipeListener;

    fn capability(&self) -> PlatformCapability {
        super::capability()
    }

    fn endpoint(&self, purpose: &str, id: &str) -> io::Result<Endpoint> {
        endpoint(purpose, id)
    }

    fn bind(&self, endpoint: &Endpoint) -> io::Result<PipeListener> {
        bind(endpoint)
    }

    fn connect(&self, endpoint: &Endpoint) -> io::Result<PipeStream> {
        connect(endpoint, DEFAULT_CONNECT_TIMEOUT)
    }
}
