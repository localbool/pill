//! What the hub needs of Windows that Unix gives it for nothing: the local
//! sockets (`hub.sock`, `local.sock`) as named pipes only this user may
//! open, the processes it starts and stops, and a file's identity.
//!
//! **The sockets.** A Unix socket is a file in the hub's own folder, mode
//! `0600`, its peer's uid checked. On Windows each is a named pipe of a
//! name no other has (`\\.\pipe\pill-hub-<pid>-<seq>-<random>`), made with
//! the owner-only descriptor `O:<SID>D:P(A;;GA;;;<SID>)`, the first
//! instance of its name (`FILE_FLAG_FIRST_PIPE_INSTANCE`) and closed to
//! other machines; its name is written, whole and owner-only, to the file
//! the Unix socket would be (the pointer, through `pill_platform::storage`),
//! and the pointer is taken away when the pipe goes, if it still names it.
//! Where that descriptor cannot be had, no pipe is made: never the
//! default DACL.
//!
//! A caller reads the pointer (a regular file, never a link or junction,
//! naming a `\\.\pipe\pill-` pipe), opens the pipe, and refuses it before
//! it writes a word (a key, a token, a command) unless the pipe is this
//! user's alone ([`check_server`]): a hub that ended leaves its name free
//! for another account to take.
//!
//! **Processes.** Children the hub keeps (its gateway, its node) start in
//! a process group of their own, with no console window
//! ([`CREATE_NEW_PROCESS_GROUP`], [`CREATE_NO_WINDOW`]): the watchdog's
//! `CTRL_BREAK_EVENT` to the hub's group never reaches them, and the hub
//! sends each its own ([`send_ctrl_break`]) before it terminates it.

use std::ffi::{OsStr, OsString};
use std::fs::File;
use std::io::{self, Read, Write};
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::os::windows::io::{AsRawHandle, FromRawHandle, RawHandle};
use std::path::{Path, PathBuf};
use std::ptr::null_mut;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use pill_platform::storage::{OsStorage, PrivateStorage};
use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeClient, NamedPipeServer, ServerOptions};
use windows_sys::core::PWSTR;
use windows_sys::Win32::Foundation::{
    CloseHandle, GetHandleInformation, GetLastError, LocalFree, SetHandleInformation, ERROR_PIPE_BUSY, HANDLE_FLAG_INHERIT, ERROR_SUCCESS, GENERIC_READ, GENERIC_WRITE, HANDLE, HLOCAL,
    INVALID_HANDLE_VALUE, STILL_ACTIVE,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, GetSecurityInfo, SDDL_REVISION_1,
    SE_KERNEL_OBJECT,
};
use windows_sys::Win32::Security::{
    AclSizeInformation, EqualSid, GetAce, GetAclInformation, GetTokenInformation, TokenUser, ACCESS_ALLOWED_ACE, ACE_HEADER,
    ACL, ACL_SIZE_INFORMATION, DACL_SECURITY_INFORMATION, OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID,
    SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER,
};
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, OPEN_EXISTING, SECURITY_IDENTIFICATION,
    SECURITY_SQOS_PRESENT,
};
use windows_sys::Win32::System::Console::{GenerateConsoleCtrlEvent, GetConsoleProcessList, CTRL_BREAK_EVENT};
use windows_sys::Win32::System::Pipes::WaitNamedPipeW;
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, GetCurrentProcessId, GetExitCodeProcess, OpenProcess, OpenProcessToken, QueryFullProcessImageNameW,
    TerminateProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE,
};

/// A child in a process group of its own: a console control event to the
/// hub's group (the watchdog's stop) never reaches it.
pub const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
/// A child with no console window of its own.
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Whether this process is attached to a console.
pub fn has_console() -> bool {
    let mut ids = [0u32; 4];
    // SAFETY: the buffer is as long as the count passed; the call only
    // writes ids into it and says how many processes share the console.
    unsafe { GetConsoleProcessList(ids.as_mut_ptr(), ids.len() as u32) > 0 }
}

/// How a child the hub keeps (its gateway, its node) is started: always
/// in a process group of its own, so the watchdog's `CTRL_BREAK_EVENT` to
/// the hub's group never reaches it. Where the hub has a console, the child
/// shares it as its group's leader, so the hub's own `CTRL_BREAK_EVENT`
/// ([`send_ctrl_break`]) reaches it and it stops gracefully; where the hub
/// has none, with no window of its own either (none would pop up), and a
/// stop falls to its link or to termination.
pub fn child_creation_flags() -> u32 {
    if has_console() {
        CREATE_NEW_PROCESS_GROUP
    } else {
        CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW
    }
}

/// What every pipe the hub serves is named first; what a caller admits.
pub const PIPE_PREFIX: &str = r"\\.\pipe\pill-";
/// The hub's own pipes.
const HUB_PIPE_PREFIX: &str = r"\\.\pipe\pill-hub-";

fn last_error(what: &str) -> io::Error {
    // SAFETY: GetLastError only reads this thread's last error code.
    let code = unsafe { GetLastError() };
    io::Error::new(io::Error::from_raw_os_error(code as i32).kind(), format!("{what} failed (Windows error {code})"))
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

/// Closes a handle when it goes.
struct Owned(HANDLE);

impl Drop for Owned {
    fn drop(&mut self) {
        if !self.0.is_null() && self.0 != INVALID_HANDLE_VALUE {
            // SAFETY: a handle opened here and closed once.
            unsafe { CloseHandle(self.0) };
        }
    }
}

fn wide(text: &OsStr) -> Vec<u16> {
    text.encode_wide().chain(Some(0)).collect()
}

// ------------------------------------------------------------------ the user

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
            let token = Owned(token);
            let mut len = 0u32;
            GetTokenInformation(token.0, TokenUser, null_mut(), 0, &mut len);
            let mut buf = vec![0u64; (len as usize).div_ceil(8).max(1)];
            if GetTokenInformation(token.0, TokenUser, buf.as_mut_ptr().cast(), (buf.len() * 8) as u32, &mut len) == 0 {
                return Err(last_error("GetTokenInformation"));
            }
            Ok(User(buf))
        }
    }

    fn sid(&self) -> PSID {
        // SAFETY: the buffer holds the TOKEN_USER GetTokenInformation wrote;
        // its SID points inside the same buffer, which lives as `self` does.
        unsafe { (*(self.0.as_ptr() as *const TOKEN_USER)).User.Sid }
    }

    /// The SID as `S-1-…`; an error where it cannot be read, never a
    /// stand-in.
    fn sid_text(&self) -> io::Result<String> {
        let mut text: PWSTR = null_mut();
        // SAFETY: the SID is valid while `self` lives; the string given is
        // LocalAlloc'd, NUL-ended, read up to its NUL and freed by `Local`.
        unsafe {
            if ConvertSidToStringSidW(self.sid(), &mut text) == 0 || text.is_null() {
                return Err(last_error("ConvertSidToStringSidW"));
            }
            let _text = Local(text.cast());
            let len = (0..).take_while(|&i| *text.add(i) != 0).count();
            let sid = String::from_utf16(std::slice::from_raw_parts(text, len))
                .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "the user's SID is not text"))?;
            if !sid.starts_with("S-1-") {
                return Err(io::Error::new(io::ErrorKind::InvalidData, "the user's SID is not a SID"));
            }
            Ok(sid)
        }
    }
}

/// A security descriptor owned by this process's user, whose DACL lets
/// that user alone in, with every right, and inherits nothing.
pub struct OwnerOnly(Local);

impl OwnerOnly {
    pub fn new() -> io::Result<OwnerOnly> {
        let sid = User::current()?.sid_text()?;
        let sddl = wide(OsStr::new(&format!("O:{sid}D:P(A;;GA;;;{sid})")));
        let mut sd: PSECURITY_DESCRIPTOR = null_mut();
        // SAFETY: the SDDL is NUL-ended and lives for the call; the
        // descriptor it writes is LocalAlloc'd and freed by `Local`.
        let ok = unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.as_ptr(), SDDL_REVISION_1, &mut sd, null_mut()) };
        if ok == 0 || sd.is_null() {
            return Err(last_error("ConvertStringSecurityDescriptorToSecurityDescriptorW"));
        }
        Ok(OwnerOnly(Local(sd)))
    }

    /// Attributes that give what is made with them this descriptor, and no
    /// handle a child inherits. They point into `self`: used while it lives.
    pub fn attributes(&self) -> SECURITY_ATTRIBUTES {
        SECURITY_ATTRIBUTES { nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32, lpSecurityDescriptor: self.0 .0, bInheritHandle: 0 }
    }
}

/// An ACE that allows (`ACCESS_ALLOWED_ACE_TYPE`).
const ACCESS_ALLOWED: u8 = 0;

/// Refuses the server end of a pipe unless it is this user's and closed to
/// everyone else: owned by this process's user, with a DACL (a missing one
/// lets everyone in) every entry of which allows that user alone. Anything
/// it cannot read, and any other entry (another account's, a group's, a
/// deny, an audit), is refused: so is a pipe made with the default DACL,
/// which lets SYSTEM and the Administrators in.
pub fn check_server(pipe: &impl AsRawHandle) -> io::Result<()> {
    check_server_raw(pipe.as_raw_handle())
}

fn check_server_raw(handle: RawHandle) -> io::Result<()> {
    let user = User::current()?;
    let refused = |why: &str| io::Error::new(io::ErrorKind::PermissionDenied, format!("the hub's pipe is not this user's alone: {why}"));
    let mut owner: PSID = null_mut();
    let mut dacl: *mut ACL = null_mut();
    let mut sd: PSECURITY_DESCRIPTOR = null_mut();
    // SAFETY: the handle is the pipe's, open for the call; the owner and
    // DACL it gives point inside the descriptor, LocalAlloc'd and freed by
    // `_sd` after the last use of either.
    let error = unsafe {
        GetSecurityInfo(handle, SE_KERNEL_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION, &mut owner, null_mut(), &mut dacl, null_mut(), &mut sd)
    };
    let _sd = Local(sd);
    if error != ERROR_SUCCESS {
        return Err(io::Error::new(io::Error::from_raw_os_error(error as i32).kind(), format!("the hub's pipe: its security could not be read (Windows error {error})")));
    }
    // SAFETY: both SIDs are valid while `_sd` and `user` live.
    if owner.is_null() || unsafe { EqualSid(owner, user.sid()) } == 0 {
        return Err(refused("another account owns it"));
    }
    if dacl.is_null() {
        return Err(refused("it has no access list, so everyone may open it"));
    }
    let mut size = ACL_SIZE_INFORMATION { AceCount: 0, AclBytesInUse: 0, AclBytesFree: 0 };
    // SAFETY: the DACL is valid while `_sd` lives; the structure is as long
    // as the length passed.
    let ok = unsafe {
        GetAclInformation(dacl, (&mut size as *mut ACL_SIZE_INFORMATION).cast(), std::mem::size_of::<ACL_SIZE_INFORMATION>() as u32, AclSizeInformation)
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

// ----------------------------------------------------------- pipe & pointer

/// A name for one of the hub's pipes that no other has: this process, a
/// count in it, and sixteen random bytes, so no other process takes it
/// first.
pub fn pipe_name() -> io::Result<String> {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let mut random = [0u8; 16];
    getrandom::fill(&mut random).map_err(|err| io::Error::other(format!("no random bytes: {err}")))?;
    let hex: String = random.iter().map(|byte| format!("{byte:02x}")).collect();
    Ok(format!("{HUB_PIPE_PREFIX}{}-{}-{hex}", std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed)))
}

/// Refuses a link (a symbolic link or a junction) or anything but a file at
/// `path`.
fn refuse_link(path: &Path) -> io::Result<std::fs::Metadata> {
    let meta = std::fs::symlink_metadata(path)?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, format!("{}: not a plain file (a link or a junction is refused)", path.display())));
    }
    Ok(meta)
}

/// Puts the pipe's `name` in the pointer file at `path`, whole and
/// owner-only: a new owner-only file beside it (`create_file_private`),
/// then put in its place (`replace_atomic`). A link or junction at `path`
/// is refused, never followed.
pub fn write_pointer(path: &Path, name: &str) -> io::Result<()> {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    match std::fs::symlink_metadata(path) {
        Ok(_) => {
            refuse_link(path)?;
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => {}
        Err(err) => return Err(err),
    }
    let file_name = path.file_name().ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "the pointer has no name"))?;
    let mut fresh = file_name.to_os_string();
    fresh.push(format!(".{}.{}.new", std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed)));
    let fresh = path.with_file_name(fresh);
    let written = (|| {
        let mut file = OsStorage.create_file_private(&fresh)?;
        file.write_all(name.as_bytes())?;
        file.flush()?;
        drop(file);
        OsStorage.replace_atomic(&fresh, path)
    })();
    if written.is_err() {
        let _ = std::fs::remove_file(&fresh);
    }
    written
}

/// Writes `text` to the file at `path`, whole and owner-only, what is there
/// replaced: what a Unix file made `0600` is. A new owner-only file beside
/// it, then put in its place; a link or junction at `path` is refused.
pub fn write_private(path: &Path, text: &str) -> io::Result<()> {
    write_pointer(path, text)
}

/// The pipe the pointer at `path` names: a plain file (never a link or a
/// junction) holding one `\\.\pipe\pill-` name.
pub fn read_pointer(path: &Path) -> io::Result<String> {
    refuse_link(path)?;
    let mut text = String::new();
    File::open(path)?.take(512).read_to_string(&mut text)?;
    let name = text.trim();
    let rest = name.strip_prefix(PIPE_PREFIX).ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, format!("{}: names no pipe of Pill's", path.display())))?;
    if rest.is_empty() || rest.len() > 200 || !rest.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        return Err(io::Error::new(io::ErrorKind::InvalidData, format!("{}: names no pipe of Pill's", path.display())));
    }
    Ok(name.to_owned())
}

/// One instance of a hub pipe, owner-only, local clients alone. The first
/// is made only where no pipe of that name is there. Made in a Tokio
/// runtime's context.
fn instance(name: &str, first: bool) -> io::Result<NamedPipeServer> {
    // Owner-only, or not made at all: never the default DACL.
    let owner_only = OwnerOnly::new()?;
    let mut attributes = owner_only.attributes();
    // SAFETY: the attributes, and the descriptor they point to, live for
    // the call, which copies what it needs of them.
    unsafe {
        ServerOptions::new()
            .first_pipe_instance(first)
            .reject_remote_clients(true)
            .create_with_security_attributes_raw(name, (&mut attributes as *mut SECURITY_ATTRIBUTES).cast())
    }
}

/// Whether a hub of this user's answers at the pipe named `name`: one that
/// opens (all instances busy: waited for a moment, once) and is this
/// user's alone ([`check_server`]). A pipe of that name another account
/// made since is not a hub, and never keeps one from starting.
fn answers(name: &str) -> bool {
    let opened = match open_sync(name) {
        Err(err) if err.raw_os_error() == Some(ERROR_PIPE_BUSY as i32) => {
            let wide_name = wide(OsStr::new(name));
            // SAFETY: a NUL-ended name alive for the call.
            unsafe { WaitNamedPipeW(wide_name.as_ptr(), 200) };
            open_sync(name)
        }
        opened => opened,
    };
    opened.is_ok_and(|pipe| check_server(&pipe).is_ok())
}

/// A hub socket on Windows: an owner-only pipe and the pointer at `path`
/// that names it ([module](self)). Dropping it takes the pointer away, if
/// it still names this pipe.
pub struct PipeListener {
    path: PathBuf,
    name: String,
    /// The instance waiting for the next caller. None only where one could
    /// not be made after the last: made again at the next accept.
    waiting: Option<NamedPipeServer>,
}

impl PipeListener {
    /// Listens at `path`. A pointer there whose pipe answers is a hub
    /// already listening: refused (`AddrInUse`). One that is stale is
    /// replaced. Made in a Tokio runtime's context.
    pub fn bind(path: &Path) -> io::Result<PipeListener> {
        if let Ok(old) = read_pointer(path) {
            if answers(&old) {
                return Err(io::Error::new(io::ErrorKind::AddrInUse, "a hub is already listening there"));
            }
        }
        let name = pipe_name()?;
        let first = instance(&name, true)?;
        write_pointer(path, &name)?;
        Ok(PipeListener { path: path.to_path_buf(), name, waiting: Some(first) })
    }

    /// The pipe's name.
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Waits for the next caller. The next instance is made before this
    /// one is handed on, so the name is never without one of the hub's;
    /// where it cannot be, the caller is still served, and the next one is
    /// made at the next call.
    pub async fn accept(&mut self) -> io::Result<NamedPipeServer> {
        loop {
            let waiting = match self.waiting.as_mut() {
                Some(waiting) => waiting,
                None => {
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    self.waiting = instance(&self.name, false).ok();
                    continue;
                }
            };
            let connected = waiting.connect().await;
            let next = instance(&self.name, false).ok();
            let Some(this) = std::mem::replace(&mut self.waiting, next) else { continue };
            match connected {
                Ok(()) => return Ok(this),
                // A caller that came and went: let go, and wait again.
                Err(_) => {
                    drop(this);
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            }
        }
    }
}

impl Drop for PipeListener {
    fn drop(&mut self) {
        // Only the pointer this one wrote: a later hub may have put its own
        // in its place.
        if read_pointer(&self.path).is_ok_and(|name| name == self.name) {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

/// Opens the pipe named in the pointer at `path` and checks it is this
/// user's alone ([`check_server`]) before anything is written to it. A pipe
/// whose every instance is taken is tried again a moment later, for at
/// most `within`.
pub async fn connect_pipe_from_file(path: &Path, within: Duration) -> io::Result<NamedPipeClient> {
    let name = read_pointer(path)?;
    let until = std::time::Instant::now() + within;
    let pipe = loop {
        match ClientOptions::new().open(&name) {
            Err(err) if err.raw_os_error() == Some(ERROR_PIPE_BUSY as i32) && std::time::Instant::now() < until => {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            opened => break opened?,
        }
    };
    check_server(&pipe)?;
    Ok(pipe)
}

/// The blocking twin of [`connect_pipe_from_file`], for the command line:
/// a file to write requests to and read answers from.
pub fn connect_pipe_from_file_sync(path: &Path, within: Duration) -> io::Result<File> {
    let name = read_pointer(path)?;
    let until = std::time::Instant::now() + within;
    let pipe = loop {
        match open_sync(&name) {
            Err(err) if err.raw_os_error() == Some(ERROR_PIPE_BUSY as i32) && std::time::Instant::now() < until => {
                let wide_name = wide(OsStr::new(&name));
                // SAFETY: a NUL-ended name alive for the call.
                unsafe { WaitNamedPipeW(wide_name.as_ptr(), 100) };
            }
            opened => break opened?,
        }
    };
    check_server(&pipe)?;
    Ok(pipe)
}

fn open_sync(name: &str) -> io::Result<File> {
    let wide_name = wide(OsStr::new(name));
    // SAFETY: a NUL-ended name alive for the call; the handle given is
    // owned by the File made of it alone. No security attributes: the
    // client's handle is not inherited. The server may identify this
    // caller, never impersonate it (as tokio's async client asks).
    let handle = unsafe {
        CreateFileW(wide_name.as_ptr(), GENERIC_READ | GENERIC_WRITE, 0, std::ptr::null(), OPEN_EXISTING, SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, null_mut())
    };
    if handle == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: a handle just opened and owned by nothing else.
    Ok(unsafe { File::from_raw_handle(handle) })
}

// ---------------------------------------------------------------- processes

/// A process opened for `access`, if it can be.
fn open_process(pid: u32, access: u32) -> Option<Owned> {
    if pid == 0 {
        return None;
    }
    // SAFETY: opens a process by id; the handle is owned by `Owned`.
    let handle = unsafe { OpenProcess(access, 0, pid) };
    (!handle.is_null()).then_some(Owned(handle))
}

fn still_active(process: &Owned) -> bool {
    let mut code = 0u32;
    // SAFETY: a process handle opened with query rights, alive for the call.
    unsafe { GetExitCodeProcess(process.0, &mut code) != 0 && code == STILL_ACTIVE as u32 }
}

fn image_of(process: &Owned) -> Option<PathBuf> {
    let mut buf = vec![0u16; 32 * 1024];
    let mut len = buf.len() as u32;
    // SAFETY: a process handle opened with query rights; the buffer is as
    // long as the length passed, which is written back.
    let ok = unsafe { QueryFullProcessImageNameW(process.0, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len) };
    (ok != 0).then(|| PathBuf::from(OsString::from_wide(&buf[..len as usize])))
}

/// Whether the process `pid` is running.
pub fn is_alive(pid: u32) -> bool {
    open_process(pid, PROCESS_QUERY_LIMITED_INFORMATION).is_some_and(|process| still_active(&process))
}

/// The program the process `pid` runs, as a full path.
pub fn process_image_path(pid: u32) -> Option<PathBuf> {
    open_process(pid, PROCESS_QUERY_LIMITED_INFORMATION).and_then(|process| image_of(&process))
}

/// Sends `CTRL_BREAK_EVENT` to the process group `pid` leads: only for a
/// child this hub started in a group of its own
/// ([`CREATE_NEW_PROCESS_GROUP`]) on its console, never group 0 (the whole
/// console) and never another console it would have to attach to.
pub fn send_ctrl_break(pid: u32) -> bool {
    if pid == 0 || pid == std::process::id() {
        return false;
    }
    // SAFETY: an event to one process group, a child's own.
    unsafe { GenerateConsoleCtrlEvent(CTRL_BREAK_EVENT, pid) != 0 }
}

/// Terminates the process `pid`.
pub fn terminate_process(pid: u32) -> bool {
    // SAFETY: never this process.
    if pid == unsafe { GetCurrentProcessId() } {
        return false;
    }
    // SAFETY: a process handle opened with terminate rights.
    open_process(pid, PROCESS_TERMINATE).is_some_and(|process| unsafe { TerminateProcess(process.0, 1) } != 0)
}

/// Terminates the process `pid` only if it runs and its program is named
/// `expected_name` (case aside): checked and terminated through one handle
/// held throughout, so a process id reused meanwhile is never hit. Never
/// this process.
pub fn terminate_if_image(pid: u32, expected_name: &str) -> bool {
    // SAFETY: reads this process's id.
    if pid == unsafe { GetCurrentProcessId() } {
        return false;
    }
    let Some(process) = open_process(pid, PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE) else {
        return false;
    };
    if !still_active(&process) {
        return false;
    }
    let named = image_of(&process)
        .and_then(|image| image.file_name().map(|name| name.to_string_lossy().eq_ignore_ascii_case(expected_name)))
        .unwrap_or(false);
    // SAFETY: the same handle, opened with terminate rights.
    named && unsafe { TerminateProcess(process.0, 1) } != 0
}

/// `ProcessCommandLineInformation`: a process's command line, as a
/// `UNICODE_STRING` (Windows 8.1 and later, with query-limited rights).
const PROCESS_COMMAND_LINE_INFORMATION: u32 = 60;
/// `STATUS_INFO_LENGTH_MISMATCH`: the buffer was too small; the length
/// wanted is said.
const STATUS_INFO_LENGTH_MISMATCH: i32 = 0xC000_0004_u32 as i32;

#[link(name = "ntdll")]
extern "system" {
    fn NtQueryInformationProcess(process: HANDLE, class: u32, info: *mut std::ffi::c_void, length: u32, returned: *mut u32) -> i32;
}

/// `UNICODE_STRING`: a length in bytes and a pointer to UTF-16.
#[repr(C)]
struct UnicodeString {
    length: u16,
    maximum_length: u16,
    buffer: *const u16,
}

/// A process's command line, as it was started (as `pill-watchdog` reads
/// its gateway's).
fn command_line_of(process: &Owned) -> Option<String> {
    let mut buffer = vec![0u64; 4096];
    loop {
        let mut returned = 0u32;
        // SAFETY: a live handle opened with query rights; the buffer is as
        // long as said, 8-byte aligned for the UNICODE_STRING the call
        // writes at its start, whose text it puts after it.
        let status = unsafe { NtQueryInformationProcess(process.0, PROCESS_COMMAND_LINE_INFORMATION, buffer.as_mut_ptr().cast(), (buffer.len() * 8) as u32, &mut returned) };
        if status == STATUS_INFO_LENGTH_MISMATCH && (returned as usize) > buffer.len() * 8 {
            buffer = vec![0u64; (returned as usize).div_ceil(8)];
            continue;
        }
        if status < 0 {
            return None;
        }
        return text_at_start(&buffer, returned);
    }
}

/// The text of the `UNICODE_STRING` at the start of `buffer`, of which the
/// call filled `returned` bytes: only where that text lies wholly within
/// them, after the string itself, and is aligned for UTF-16. What the
/// kernel says is checked, never taken on trust, before a slice is made.
fn text_at_start(buffer: &[u64], returned: u32) -> Option<String> {
    let head = std::mem::size_of::<UnicodeString>();
    let filled = (returned as usize).min(std::mem::size_of_val(buffer));
    if filled < head {
        return None;
    }
    // SAFETY: the buffer is 8-byte aligned and at least a UnicodeString
    // long; any bits are a UnicodeString (two u16 and a raw pointer).
    let text = unsafe { &*buffer.as_ptr().cast::<UnicodeString>() };
    let start = buffer.as_ptr() as usize;
    let at = text.buffer as usize;
    let len = usize::from(text.length);
    if text.buffer.is_null() || !at.is_multiple_of(2) || at < start + head || at.checked_add(len)? > start + filled {
        return None;
    }
    // SAFETY: `[at, at + len)` lies within the filled part of `buffer`, is
    // 2-aligned, and is only read while `buffer` is borrowed.
    Some(String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(text.buffer, len / 2) }))
}

/// Whether the process behind `process` runs `image` (its file's name, case
/// aside) with `needle` in its command line (case aside, as Windows' paths
/// are): the same test Unix makes of `/proc/<pid>/cmdline`.
fn runs_as(process: &Owned, image: &str, needle: &str) -> bool {
    still_active(process)
        && image_of(process).and_then(|path| path.file_name().map(|name| name.to_string_lossy().eq_ignore_ascii_case(image))).unwrap_or(false)
        && !needle.is_empty()
        && command_line_of(process).is_some_and(|command| command.to_lowercase().contains(&needle.to_lowercase()))
}

/// Whether the process `pid` runs `image` with `needle` (a setup's path) in
/// its command line: another program in that id, or another setup's
/// process of the same program, is not it.
pub fn is_process_of(pid: u32, image: &str, needle: &str) -> bool {
    open_process(pid, PROCESS_QUERY_LIMITED_INFORMATION).is_some_and(|process| runs_as(&process, image, needle))
}

/// Terminates the process `pid` only if it runs `image` with `needle` in
/// its command line ([`is_process_of`]), checked and terminated through one
/// handle held throughout, so an id reused meanwhile is never hit. Never
/// this process.
pub fn terminate_if_ours(pid: u32, image: &str, needle: &str) -> bool {
    // SAFETY: reads this process's id.
    if pid == unsafe { GetCurrentProcessId() } {
        return false;
    }
    let Some(process) = open_process(pid, PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE) else {
        return false;
    };
    // SAFETY: the same handle, opened with terminate rights.
    runs_as(&process, image, needle) && unsafe { TerminateProcess(process.0, 1) } != 0
}

// ------------------------------------------------------------------ handles

/// Has a handle this process holds no longer be inherited by what it
/// starts.
///
/// # Safety
/// `handle` must be a handle this process holds, open for the call.
pub unsafe fn not_inherited(handle: RawHandle) -> io::Result<()> {
    // SAFETY: the caller's: a handle this process holds; only its inherit
    // flag changes.
    if unsafe { SetHandleInformation(handle, HANDLE_FLAG_INHERIT, 0) } == 0 {
        return Err(last_error("SetHandleInformation"));
    }
    Ok(())
}

/// Whether a handle this process holds would be inherited by what it
/// starts.
///
/// # Safety
/// `handle` must be a handle this process holds, open for the call.
pub unsafe fn is_inherited(handle: RawHandle) -> io::Result<bool> {
    let mut flags = 0u32;
    // SAFETY: a handle this process holds; its flags are written.
    if unsafe { GetHandleInformation(handle, &mut flags) } == 0 {
        return Err(last_error("GetHandleInformation"));
    }
    Ok(flags & HANDLE_FLAG_INHERIT != 0)
}

// ------------------------------------------------------------ file identity

/// Reads into `buf` from `at` until it is full (`pread`'s whole read): each
/// read names its own offset, so readers of one handle never race over a
/// shared position (the handle's position is moved, and never used).
pub fn read_exact_at(file: &File, mut buf: &mut [u8], mut at: u64) -> io::Result<()> {
    use std::os::windows::fs::FileExt;
    while !buf.is_empty() {
        match file.seek_read(buf, at) {
            Ok(0) => return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "the file ended first")),
            Ok(n) => {
                buf = &mut buf[n..];
                at += n as u64;
            }
            Err(err) if err.kind() == io::ErrorKind::Interrupted => {}
            Err(err) => return Err(err),
        }
    }
    Ok(())
}

/// Attributes alone: what a file's identity needs.
const FILE_READ_ATTRIBUTES: u32 = 0x0080;
/// Opens a folder as well as a file.
const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
/// Opens a link itself, never what it names.
const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;

/// A file's identity and what changes with it, as Windows keeps them:
/// Unix's `(dev, ino)`, `nlink`, size and modification time.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FileInfo {
    pub volume_serial: u32,
    pub file_index: u64,
    pub links: u32,
    pub size: u64,
    /// The last write, in 100 ns ticks since 1601.
    pub modified: u64,
}

impl FileInfo {
    /// Of an open file.
    pub fn of(file: &File) -> io::Result<FileInfo> {
        // SAFETY: a plain structure of integers, all-zero a valid value.
        let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
        // SAFETY: the handle is the File's, open for the call; the structure
        // is written whole by it.
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
            return Err(last_error("GetFileInformationByHandle"));
        }
        Ok(FileInfo {
            volume_serial: info.dwVolumeSerialNumber,
            file_index: (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow),
            links: info.nNumberOfLinks,
            size: (u64::from(info.nFileSizeHigh) << 32) | u64::from(info.nFileSizeLow),
            modified: (u64::from(info.ftLastWriteTime.dwHighDateTime) << 32) | u64::from(info.ftLastWriteTime.dwLowDateTime),
        })
    }

    /// Of what is at `path` (a folder too), following no link at its end.
    pub fn at(path: &Path) -> io::Result<FileInfo> {
        FileInfo::open(path, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
    }

    /// Of the file `path` names, through a link at its end to what it
    /// names, as `std::fs::metadata` reads it and a process runs it.
    pub fn following(path: &Path) -> io::Result<FileInfo> {
        FileInfo::open(path, FILE_FLAG_BACKUP_SEMANTICS)
    }

    fn open(path: &Path, flags: u32) -> io::Result<FileInfo> {
        use std::os::windows::fs::OpenOptionsExt;
        // No access asked: attributes are readable anyway. Shared every
        // way, so a file open elsewhere is still read.
        let file = std::fs::OpenOptions::new().access_mode(FILE_READ_ATTRIBUTES).share_mode(7).custom_flags(flags).open(path)?;
        FileInfo::of(&file)
    }

    /// The same file as `other`: one volume, one index.
    pub fn same_file(&self, other: &FileInfo) -> bool {
        self.volume_serial == other.volume_serial && self.file_index == other.file_index
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn room(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pill-hub-win-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A pipe the hub serves is opened by its own user, checked as its
    /// own, and its pointer leaves with it; a second listener on a live
    /// pointer is refused.
    #[tokio::test]
    async fn an_owner_only_pipe_round_trips_and_its_pointer_leaves_with_it() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let dir = room("pipe");
        let path = dir.join("hub.sock");
        let mut listener = PipeListener::bind(&path).unwrap();
        assert_eq!(read_pointer(&path).unwrap(), listener.name());
        let err = PipeListener::bind(&path).err().expect("a live pipe is not taken over");
        assert_eq!(err.kind(), io::ErrorKind::AddrInUse);
        let served = tokio::spawn(async move {
            let mut pipe = listener.accept().await.unwrap();
            let mut got = [0u8; 4];
            pipe.read_exact(&mut got).await.unwrap();
            pipe.write_all(&got).await.unwrap();
            listener
        });
        let mut client = connect_pipe_from_file(&path, Duration::from_secs(5)).await.unwrap();
        client.write_all(b"ping").await.unwrap();
        let mut back = [0u8; 4];
        client.read_exact(&mut back).await.unwrap();
        assert_eq!(&back, b"ping");
        drop(served.await.unwrap());
        assert!(!path.exists(), "the pointer left with its pipe");
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A pipe made with the default DACL at a pointer's name is refused
    /// before a word is written to it.
    #[tokio::test]
    async fn a_pipe_that_is_not_this_users_alone_is_refused() {
        let dir = room("theirs");
        let path = dir.join("hub.sock");
        let name = pipe_name().unwrap();
        let _theirs = ServerOptions::new().first_pipe_instance(true).create(&name).unwrap();
        write_pointer(&path, &name).unwrap();
        let refused = connect_pipe_from_file(&path, Duration::from_secs(1)).await.unwrap_err();
        assert_eq!(refused.kind(), io::ErrorKind::PermissionDenied, "{refused}");
        let refused = connect_pipe_from_file_sync(&path, Duration::from_secs(1)).unwrap_err();
        assert_eq!(refused.kind(), io::ErrorKind::PermissionDenied, "{refused}");
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A pointer that is a link, or names a pipe not Pill's, is refused.
    #[test]
    fn a_pointer_that_is_a_link_or_names_another_pipe_is_refused() {
        let dir = room("pointer");
        let path = dir.join("hub.sock");
        std::fs::write(&path, r"\\.\pipe\someone-else").unwrap();
        assert!(read_pointer(&path).is_err());
        let target = dir.join("target");
        write_pointer(&target, r"\\.\pipe\pill-hub-1-0-ab").unwrap();
        let link = dir.join("link.sock");
        // Making a link may need a right this user lacks: then there is
        // nothing to refuse.
        if std::os::windows::fs::symlink_file(&target, &link).is_ok() {
            assert!(read_pointer(&link).is_err(), "a link is never followed");
            assert!(write_pointer(&link, r"\\.\pipe\pill-hub-1-0-cd").is_err(), "nor written through");
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A process is seen running, its program named; it is never
    /// terminated for another program's name, and never this process.
    #[test]
    fn processes_are_seen_and_terminated_only_by_their_programs_name() {
        let me = std::process::id();
        assert!(is_alive(me));
        let image = process_image_path(me).unwrap();
        let name = image.file_name().unwrap().to_string_lossy().into_owned();
        assert!(!terminate_if_image(me, &name), "never this process");
        assert!(!terminate_process(me), "never this process");
        let mut child = std::process::Command::new("cmd.exe").args(["/C", "ping -n 30 127.0.0.1 > NUL"]).spawn().unwrap();
        let pid = child.id();
        assert!(is_alive(pid));
        assert!(!terminate_if_image(pid, "not-this.exe"), "another program's name");
        assert!(is_alive(pid));
        assert!(terminate_if_image(pid, "CMD.EXE"), "its own, case aside");
        let _ = child.wait();
        assert!(!is_alive(pid));
    }

    /// One file seen through two handles is the same file.
    #[test]
    fn a_files_identity_is_the_same_through_any_handle() {
        let dir = room("identity");
        let path = dir.join("f");
        std::fs::write(&path, b"x").unwrap();
        let one = FileInfo::of(&File::open(&path).unwrap()).unwrap();
        let two = FileInfo::at(&path).unwrap();
        assert!(one.same_file(&two));
        assert_eq!((one.links, one.size), (1, 1));
        let other = dir.join("g");
        std::fs::write(&other, b"y").unwrap();
        assert!(!one.same_file(&FileInfo::at(&other).unwrap()));
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Review 1 M2: a pipe another account made at an old pointer's name
    /// (here: one with the default DACL) is not a hub listening, and never
    /// keeps a new one from binding.
    #[tokio::test]
    async fn a_pipe_at_an_old_pointers_name_that_is_not_this_users_never_blocks_a_bind() {
        let dir = room("squat");
        let path = dir.join("hub.sock");
        let name = pipe_name().unwrap();
        let _theirs = ServerOptions::new().first_pipe_instance(true).create(&name).unwrap();
        write_pointer(&path, &name).unwrap();
        let listener = PipeListener::bind(&path).expect("not taken for a hub");
        assert_ne!(listener.name(), name);
        assert_eq!(read_pointer(&path).unwrap(), listener.name());
        drop(listener);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Review 1 P2-1: a process is taken for one only by its program and
    /// the setup its command names, read on the handle that would end it:
    /// another setup's, or another program, is left alone.
    #[test]
    fn a_process_is_ours_only_by_its_program_and_the_setup_its_command_names() {
        let setup = r"C:\pill-hub-test\gateway.json";
        let mut child = std::process::Command::new("cmd.exe").args(["/C", &format!("ping -n 30 127.0.0.1 > NUL & rem {setup}")]).spawn().unwrap();
        let pid = child.id();
        assert!(is_alive(pid));
        assert!(is_process_of(pid, "cmd.exe", setup));
        assert!(is_process_of(pid, "CMD.EXE", &setup.to_uppercase()), "case aside, as Windows' paths are");
        assert!(!is_process_of(pid, "cmd.exe", r"C:\elsewhere\gateway.json"), "another setup's");
        assert!(!is_process_of(pid, "pill-gateway.exe", setup), "another program");
        assert!(!terminate_if_ours(pid, "cmd.exe", r"C:\elsewhere\gateway.json"));
        assert!(is_alive(pid), "left alone");
        assert!(!terminate_if_ours(std::process::id(), "cmd.exe", setup), "never this process");
        assert!(terminate_if_ours(pid, "cmd.exe", setup));
        let _ = child.wait();
        assert!(!is_alive(pid));
    }
}
