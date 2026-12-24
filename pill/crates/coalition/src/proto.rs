//! The frames on a worker's socket, and the descriptors that ride with them.
//!
//! One request per connection. A frame is a big-endian `u32` length and
//! that many bytes of JSON, at most [`MAX_FRAME_BYTES`]. A spawn request
//! carries exactly [`SPAWN_FDS`] descriptors in one `SCM_RIGHTS` message
//! sent with the frame's first bytes: the child's stdin, stdout and stderr,
//! and the write end of the pipe the worker reports the child's wait status
//! on. Ping and shutdown requests carry none. The worker answers with one
//! [`Response`] frame and closes the connection.
//!
//! Both ends check that the other runs as the same user, and every request
//! carries the worker's token, compared in constant time, and the protocol
//! version ([`PROTOCOL_VERSION`]): a worker from another build refuses a
//! request it does not speak, and the pool treats it as down.
//!
//! Every exchange runs against one deadline for the whole connection, not
//! per call, so a peer trickling bytes cannot hold a worker longer than it.

use std::ffi::{OsStr, OsString};
use std::fmt;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::time::Instant;

use serde::{Deserialize, Serialize};

/// The largest frame either side reads: 1 MiB.
pub const MAX_FRAME_BYTES: usize = 1 << 20;
/// The descriptors a spawn request carries: stdin, stdout, stderr, and the
/// exit-status pipe's write end.
pub const SPAWN_FDS: usize = 4;
/// Room for more descriptors than any request carries, so a peer that sends
/// too many is told so instead of having the extra ones dropped unseen.
const RECV_FD_ROOM: usize = 8;
/// The message of the answer to a request whose token is wrong.
pub const UNAUTHORIZED: &str = "unauthorized";
/// Random bytes in a worker's token (hex-encoded on the wire).
pub const TOKEN_BYTES: usize = 32;
/// The protocol this build speaks. A request or answer of another version
/// is refused.
pub const PROTOCOL_VERSION: u8 = 1;

/// A path, argument or environment string: JSON text when it is UTF-8, its
/// raw bytes otherwise, so nothing is lost on the way.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum WireOs {
    Text(String),
    Bytes(Vec<u8>),
}

impl WireOs {
    pub fn from_os(value: &OsStr) -> Self {
        match value.to_str() {
            Some(text) => WireOs::Text(text.to_owned()),
            None => WireOs::Bytes(value.as_bytes().to_vec()),
        }
    }

    pub fn to_os(&self) -> OsString {
        match self {
            WireOs::Text(text) => OsString::from(text),
            WireOs::Bytes(bytes) => OsString::from_vec(bytes.clone()),
        }
    }

    pub fn is_empty(&self) -> bool {
        match self {
            WireOs::Text(text) => text.is_empty(),
            WireOs::Bytes(bytes) => bytes.is_empty(),
        }
    }
}

/// Start one child. The worker applies the environment as `env_clear`,
/// then `env_remove`, then `env`, so a key in both is set.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SpawnRequest {
    /// [`PROTOCOL_VERSION`]; absent reads as 0, which no worker speaks.
    #[serde(default)]
    pub v: u8,
    pub token: String,
    pub exe: WireOs,
    #[serde(default)]
    pub args: Vec<WireOs>,
    #[serde(default)]
    pub cwd: Option<WireOs>,
    #[serde(default)]
    pub env_clear: bool,
    #[serde(default)]
    pub env: Vec<(WireOs, WireOs)>,
    #[serde(default)]
    pub env_remove: Vec<WireOs>,
    /// `Some(0)`: the child leads a process group of its own, and the
    /// worker signals the whole group when it stops.
    #[serde(default)]
    pub process_group: Option<i32>,
}

impl fmt::Debug for SpawnRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SpawnRequest")
            .field("v", &self.v)
            .field("token", &"<redacted>")
            .field("exe", &self.exe)
            .field("args", &self.args)
            .field("cwd", &self.cwd)
            .field("env_clear", &self.env_clear)
            .field("env", &format_args!("<{} entries>", self.env.len()))
            .field("env_remove", &self.env_remove)
            .field("process_group", &self.process_group)
            .finish()
    }
}

/// Stop: the worker ends its children and exits.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ShutdownRequest {
    #[serde(default)]
    pub v: u8,
    pub token: String,
}

impl ShutdownRequest {
    pub fn new(token: &str) -> Self {
        ShutdownRequest {
            v: PROTOCOL_VERSION,
            token: token.to_owned(),
        }
    }
}

impl fmt::Debug for ShutdownRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ShutdownRequest")
            .field("v", &self.v)
            .field("token", &"<redacted>")
            .finish()
    }
}

/// Are you there, and how busy: answered [`Response::Pong`].
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PingRequest {
    #[serde(default)]
    pub v: u8,
    pub token: String,
}

impl PingRequest {
    pub fn new(token: &str) -> Self {
        PingRequest {
            v: PROTOCOL_VERSION,
            token: token.to_owned(),
        }
    }
}

impl fmt::Debug for PingRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PingRequest")
            .field("v", &self.v)
            .field("token", &"<redacted>")
            .finish()
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Request {
    Spawn(SpawnRequest),
    Shutdown(ShutdownRequest),
    Ping(PingRequest),
}

impl Request {
    pub fn token(&self) -> &str {
        match self {
            Request::Spawn(req) => &req.token,
            Request::Shutdown(req) => &req.token,
            Request::Ping(req) => &req.token,
        }
    }

    pub fn version(&self) -> u8 {
        match self {
            Request::Spawn(req) => req.v,
            Request::Shutdown(req) => req.v,
            Request::Ping(req) => req.v,
        }
    }
}

/// The answer to any request: a spawn's or shutdown's `Ok` (the child's
/// pid, or the worker's own for a shutdown), a ping's `Pong`, or `Err`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum Response {
    Ok {
        #[serde(default)]
        v: u8,
        pid: i32,
    },
    Pong {
        #[serde(default)]
        v: u8,
        pid: i32,
        active_children: usize,
    },
    Err {
        #[serde(default)]
        v: u8,
        errno: i32,
        message: String,
    },
}

/// The name the first version of this crate gave [`Response`].
pub type SpawnResponse = Response;

impl Response {
    pub fn ok(pid: i32) -> Self {
        Response::Ok {
            v: PROTOCOL_VERSION,
            pid,
        }
    }

    pub fn pong(pid: i32, active_children: usize) -> Self {
        Response::Pong {
            v: PROTOCOL_VERSION,
            pid,
            active_children,
        }
    }

    pub fn err(errno: i32, message: impl Into<String>) -> Self {
        Response::Err {
            v: PROTOCOL_VERSION,
            errno,
            message: message.into(),
        }
    }

    pub fn version(&self) -> u8 {
        match self {
            Response::Ok { v, .. } | Response::Pong { v, .. } | Response::Err { v, .. } => *v,
        }
    }

    /// An error as an answer: its OS error number, or for one of std's own
    /// errors the number its kind stands for, and its words.
    pub fn from_error(err: &io::Error) -> Self {
        let errno = err.raw_os_error().unwrap_or(match err.kind() {
            io::ErrorKind::InvalidInput => libc::EINVAL,
            io::ErrorKind::NotFound => libc::ENOENT,
            io::ErrorKind::PermissionDenied => libc::EACCES,
            io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock => libc::ETIMEDOUT,
            io::ErrorKind::InvalidData | io::ErrorKind::UnexpectedEof => libc::EPROTO,
            _ => libc::EIO,
        });
        Response::err(errno, err.to_string())
    }
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

/// Whether two tokens are equal, in time that depends only on their lengths.
pub fn token_eq(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    let mut diff = a.len() ^ b.len();
    for i in 0..a.len().max(b.len()) {
        diff |= usize::from(a.get(i).copied().unwrap_or(0) ^ b.get(i).copied().unwrap_or(0));
    }
    diff == 0
}

/// A fresh token: [`TOKEN_BYTES`] random bytes, hex-encoded.
pub fn generate_token() -> io::Result<String> {
    let mut raw = [0u8; TOKEN_BYTES];
    getrandom::fill(&mut raw).map_err(|err| io::Error::other(format!("no random bytes: {err}")))?;
    Ok(hex(&raw))
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        let _ = write!(out, "{b:02x}");
    }
    out
}

/// Write a token to a new file only this user may read. An old file there
/// is replaced; a symlink there is never followed.
pub fn write_token_file(path: &Path, token: &str) -> io::Result<()> {
    match fs::remove_file(path) {
        Ok(()) => {}
        Err(err) if err.kind() == io::ErrorKind::NotFound => {}
        Err(err) => return Err(err),
    }
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(path)?;
    file.write_all(token.as_bytes())?;
    file.sync_all()
}

/// Read a token file and remove it. It must be this user's, readable by
/// nobody else, and not a symlink.
pub fn take_token_file(path: &Path) -> io::Result<String> {
    let mut file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() || meta.uid() != euid() || meta.mode() & 0o077 != 0 {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            format!(
                "{}: the token file must be this user's alone (mode 600)",
                path.display()
            ),
        ));
    }
    let mut text = String::new();
    (&mut file).take(4096).read_to_string(&mut text)?;
    let _ = fs::remove_file(path);
    let token = text.trim().to_owned();
    if token.is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("{}: the token file is empty", path.display()),
        ));
    }
    Ok(token)
}

// ---------------------------------------------------------------------------
// Users, folders, descriptors
// ---------------------------------------------------------------------------

pub(crate) fn euid() -> u32 {
    // SAFETY: takes nothing and cannot fail.
    unsafe { libc::geteuid() }
}

/// A folder only this user may use: made `0700` when missing, refused when
/// it is a symlink, not a folder, someone else's, or open to anyone else.
pub fn ensure_private_dir(dir: &Path) -> io::Result<()> {
    match fs::symlink_metadata(dir) {
        Ok(_) => {}
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            if let Some(parent) = dir.parent() {
                fs::create_dir_all(parent)?;
            }
            match fs::DirBuilder::new().mode(0o700).create(dir) {
                Ok(()) => {}
                Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {}
                Err(err) => return Err(err),
            }
        }
        Err(err) => return Err(err),
    }
    check_private_dir(dir)
}

/// [`ensure_private_dir`]'s check alone, for a folder that must be there.
pub fn check_private_dir(dir: &Path) -> io::Result<()> {
    let meta = fs::symlink_metadata(dir)?;
    if meta.file_type().is_symlink()
        || !meta.is_dir()
        || meta.uid() != euid()
        || meta.mode() & 0o077 != 0
    {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            format!(
                "{}: must be a folder of this user's alone (mode 700), not a symlink",
                dir.display()
            ),
        ));
    }
    Ok(())
}

/// The uid of whoever is at the other end of a Unix socket.
#[cfg(any(target_os = "linux", target_os = "android"))]
pub fn peer_uid(stream: &UnixStream) -> io::Result<u32> {
    let mut cred = libc::ucred {
        pid: 0,
        uid: 0,
        gid: 0,
    };
    let mut len = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
    // SAFETY: `cred` and `len` are valid for the call and sized for it.
    let r = unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_SOCKET,
            libc::SO_PEERCRED,
            (&mut cred as *mut libc::ucred).cast(),
            &mut len,
        )
    };
    if r != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(cred.uid)
}

/// The uid of whoever is at the other end of a Unix socket.
#[cfg(not(any(target_os = "linux", target_os = "android")))]
pub fn peer_uid(stream: &UnixStream) -> io::Result<u32> {
    let (mut uid, mut gid) = (0, 0);
    // SAFETY: plain out-parameters for the call.
    if unsafe { libc::getpeereid(stream.as_raw_fd(), &mut uid, &mut gid) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(uid)
}

/// Refuse a peer that is not this user.
pub fn verify_peer_uid(stream: &UnixStream) -> io::Result<()> {
    let uid = peer_uid(stream)?;
    if uid != euid() {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            format!("peer uid {uid} is not this user"),
        ));
    }
    Ok(())
}

pub(crate) fn set_cloexec(fd: RawFd) -> io::Result<()> {
    // SAFETY: flags of a descriptor this process holds.
    unsafe {
        let flags = libc::fcntl(fd, libc::F_GETFD);
        if flags < 0 || libc::fcntl(fd, libc::F_SETFD, flags | libc::FD_CLOEXEC) < 0 {
            return Err(io::Error::last_os_error());
        }
    }
    Ok(())
}

/// A stream close-on-exec and (on macOS, where `send` has no
/// `MSG_NOSIGNAL`) with no `SIGPIPE` on writes to a closed peer.
///
/// Its blocking mode does not matter: every call on it here is
/// `MSG_DONTWAIT`, waited for with `poll` against the exchange's deadline.
/// Socket timeouts (`SO_RCVTIMEO`/`SO_SNDTIMEO`) are never used: on macOS
/// `setsockopt` on a Unix socket fails with `EINVAL` once the peer has
/// closed, even with its answer still waiting to be read.
pub fn prepare_stream(stream: &UnixStream) -> io::Result<()> {
    // Blocking, for anyone reading it with plain std calls afterwards (a
    // stream accepted from a non-blocking listener is non-blocking on
    // macOS). Best effort: nothing here relies on it.
    let _ = stream.set_nonblocking(false);
    set_cloexec(stream.as_raw_fd())?;
    #[cfg(any(target_os = "macos", target_os = "ios", target_os = "freebsd"))]
    {
        let one: libc::c_int = 1;
        // SAFETY: SO_NOSIGPIPE reads one int.
        let r = unsafe {
            libc::setsockopt(
                stream.as_raw_fd(),
                libc::SOL_SOCKET,
                libc::SO_NOSIGPIPE,
                (&one as *const libc::c_int).cast(),
                std::mem::size_of::<libc::c_int>() as libc::socklen_t,
            )
        };
        if r != 0 {
            let err = io::Error::last_os_error();
            // macOS refuses socket options once the peer has closed. What
            // it sent can still be read, and a write to it fails with
            // EPIPE: SIGPIPE is ignored in the worker, as in every Rust
            // program by default.
            if err.raw_os_error() != Some(libc::EINVAL) {
                return Err(err);
            }
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Frames
// ---------------------------------------------------------------------------

#[cfg(any(target_os = "linux", target_os = "android"))]
const SEND_FLAGS: libc::c_int = libc::MSG_NOSIGNAL | libc::MSG_DONTWAIT;
#[cfg(not(any(target_os = "linux", target_os = "android")))]
const SEND_FLAGS: libc::c_int = libc::MSG_DONTWAIT;

#[cfg(any(target_os = "linux", target_os = "android"))]
const RECV_FLAGS: libc::c_int = libc::MSG_CMSG_CLOEXEC | libc::MSG_DONTWAIT;
#[cfg(not(any(target_os = "linux", target_os = "android")))]
const RECV_FLAGS: libc::c_int = libc::MSG_DONTWAIT;

/// A control buffer for `n` descriptors, aligned for `cmsghdr` (whose
/// alignment is at most 8).
fn control_buffer(fd_count: usize) -> (Vec<u64>, usize) {
    let fd_bytes = fd_count * std::mem::size_of::<libc::c_int>();
    // SAFETY: CMSG_SPACE only computes a size (it is an unsafe fn in some
    // libc versions).
    #[allow(unused_unsafe)]
    let space = unsafe { libc::CMSG_SPACE(fd_bytes as libc::c_uint) } as usize;
    (vec![0u64; space.div_ceil(8)], space)
}

fn timed_out() -> io::Error {
    io::Error::new(
        io::ErrorKind::TimedOut,
        "the exchange ran past its deadline",
    )
}

/// Wait until `fd` is ready for `events` (or has hung up, or failed: the
/// next call then reads what is left, EOF, or the error), or the deadline
/// passes.
fn wait_for(fd: RawFd, events: libc::c_short, deadline: Instant) -> io::Result<()> {
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err(timed_out());
        }
        let ms = left.as_millis().clamp(1, i32::MAX as u128) as libc::c_int;
        let mut pfd = libc::pollfd {
            fd,
            events,
            revents: 0,
        };
        // SAFETY: one pollfd.
        let n = unsafe { libc::poll(&mut pfd, 1, ms) };
        if n > 0 {
            return Ok(());
        }
        if n < 0 {
            let err = io::Error::last_os_error();
            if err.kind() != io::ErrorKind::Interrupted {
                return Err(err);
            }
        }
        // Timed out (perhaps a rounding short) or interrupted: the deadline
        // check above decides.
    }
}

/// Run a non-blocking socket call until it does something, waiting for
/// `events` between tries, by `deadline`.
fn by_deadline<T>(
    fd: RawFd,
    events: libc::c_short,
    deadline: Instant,
    mut call: impl FnMut() -> io::Result<T>,
) -> io::Result<T> {
    loop {
        if Instant::now() >= deadline {
            return Err(timed_out());
        }
        match call() {
            Err(err) if err.kind() == io::ErrorKind::WouldBlock => wait_for(fd, events, deadline)?,
            done => return done,
        }
    }
}

/// One `sendmsg` of `data` with `fds` attached; how many bytes went.
fn sendmsg_with_fds(fd: RawFd, data: &[u8], fds: &[RawFd]) -> io::Result<usize> {
    let fd_bytes = std::mem::size_of_val(fds);
    let (mut control, space) = control_buffer(fds.len());
    let mut iov = libc::iovec {
        iov_base: data.as_ptr() as *mut libc::c_void,
        iov_len: data.len(),
    };
    // SAFETY: msghdr is plain data; zeroed is a valid empty header (and
    // fills the padding fields some targets have). The control buffer is
    // `space` bytes, aligned, and holds exactly one SCM_RIGHTS cmsg of
    // `fds.len()` ints, written through the CMSG_* accessors.
    unsafe {
        let mut msg: libc::msghdr = std::mem::zeroed();
        msg.msg_iov = &mut iov;
        msg.msg_iovlen = 1;
        msg.msg_control = control.as_mut_ptr().cast();
        msg.msg_controllen = space as _;
        let cmsg = libc::CMSG_FIRSTHDR(&msg);
        if cmsg.is_null() {
            return Err(io::Error::other("no room for the descriptors"));
        }
        (*cmsg).cmsg_level = libc::SOL_SOCKET;
        (*cmsg).cmsg_type = libc::SCM_RIGHTS;
        (*cmsg).cmsg_len = libc::CMSG_LEN(fd_bytes as libc::c_uint) as _;
        std::ptr::copy_nonoverlapping(fds.as_ptr().cast::<u8>(), libc::CMSG_DATA(cmsg), fd_bytes);
        loop {
            let n = libc::sendmsg(fd, &msg, SEND_FLAGS);
            if n > 0 {
                return Ok(n as usize);
            }
            if n == 0 {
                return Err(io::Error::new(
                    io::ErrorKind::WriteZero,
                    "sendmsg sent nothing",
                ));
            }
            let err = io::Error::last_os_error();
            if err.kind() != io::ErrorKind::Interrupted {
                return Err(err);
            }
        }
    }
}

/// One `send` of some of `data`; how many bytes went.
fn send_some(fd: RawFd, data: &[u8]) -> io::Result<usize> {
    loop {
        // SAFETY: `data` is valid for its length.
        let n = unsafe { libc::send(fd, data.as_ptr().cast(), data.len(), SEND_FLAGS) };
        if n > 0 {
            return Ok(n as usize);
        }
        if n == 0 {
            return Err(io::Error::new(
                io::ErrorKind::WriteZero,
                "send sent nothing",
            ));
        }
        let err = io::Error::last_os_error();
        if err.kind() != io::ErrorKind::Interrupted {
            return Err(err);
        }
    }
}

/// One `recvmsg` into `buf`, keeping any descriptors that came with it in
/// `fds` (close-on-exec). Ends in an error when the control data was cut
/// short (more descriptors than [`RECV_FD_ROOM`]); those that did arrive
/// are in `fds`, to be closed with it.
fn recvmsg_with_fds(fd: RawFd, buf: &mut [u8], fds: &mut Vec<OwnedFd>) -> io::Result<usize> {
    let (mut control, space) = control_buffer(RECV_FD_ROOM);
    let mut iov = libc::iovec {
        iov_base: buf.as_mut_ptr().cast(),
        iov_len: buf.len(),
    };
    // SAFETY: as in `sendmsg_with_fds`; the kernel fills at most `space`
    // bytes of control data, read back only through the CMSG_* accessors,
    // and each descriptor in it is this process's to own from here on.
    unsafe {
        let mut msg: libc::msghdr = std::mem::zeroed();
        msg.msg_iov = &mut iov;
        msg.msg_iovlen = 1;
        msg.msg_control = control.as_mut_ptr().cast();
        msg.msg_controllen = space as _;
        let n = loop {
            let n = libc::recvmsg(fd, &mut msg, RECV_FLAGS);
            if n >= 0 {
                break n as usize;
            }
            let err = io::Error::last_os_error();
            if err.kind() != io::ErrorKind::Interrupted {
                return Err(err);
            }
        };
        let header = libc::CMSG_LEN(0) as usize;
        let mut cmsg = libc::CMSG_FIRSTHDR(&msg);
        while !cmsg.is_null() {
            if (*cmsg).cmsg_level == libc::SOL_SOCKET && (*cmsg).cmsg_type == libc::SCM_RIGHTS {
                let len = ((*cmsg).cmsg_len as usize).saturating_sub(header);
                let data = libc::CMSG_DATA(cmsg).cast::<libc::c_int>();
                // Own every descriptor first, so none leaks if a later step
                // fails.
                for i in 0..len / std::mem::size_of::<libc::c_int>() {
                    let raw = std::ptr::read_unaligned(data.add(i));
                    if raw >= 0 {
                        fds.push(OwnedFd::from_raw_fd(raw));
                    }
                }
            }
            cmsg = libc::CMSG_NXTHDR(&msg, cmsg);
        }
        // Linux set it atomically (MSG_CMSG_CLOEXEC). The worker is
        // single-threaded, so here nothing forks between the receive and
        // this.
        #[cfg(not(any(target_os = "linux", target_os = "android")))]
        for owned in fds.iter() {
            set_cloexec(owned.as_raw_fd())?;
        }
        if msg.msg_flags & libc::MSG_CTRUNC != 0 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "too many descriptors in one message",
            ));
        }
        Ok(n)
    }
}

/// Send one frame, `fds` attached to its first bytes, by `deadline`.
pub fn send_msg_with_fds(
    stream: &UnixStream,
    payload: &[u8],
    fds: &[RawFd],
    deadline: Instant,
) -> io::Result<()> {
    if payload.len() > MAX_FRAME_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!(
                "a frame of {} bytes is over the {MAX_FRAME_BYTES}-byte limit",
                payload.len()
            ),
        ));
    }
    let mut buf = Vec::with_capacity(4 + payload.len());
    buf.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    buf.extend_from_slice(payload);
    let fd = stream.as_raw_fd();
    let mut sent = 0;
    if !fds.is_empty() {
        // EAGAIN means nothing went, the descriptors with it: try again.
        sent = by_deadline(fd, libc::POLLOUT, deadline, || {
            sendmsg_with_fds(fd, &buf, fds)
        })?;
    }
    while sent < buf.len() {
        let n = by_deadline(fd, libc::POLLOUT, deadline, || send_some(fd, &buf[sent..]))?;
        sent += n;
    }
    Ok(())
}

/// Read one frame and the descriptors that came with it, by `deadline`.
/// `None` when the peer closed before a frame began. A frame over
/// [`MAX_FRAME_BYTES`], or more than `max_fds` descriptors, is an error
/// (the descriptors closed).
pub fn recv_msg_with_fds(
    stream: &UnixStream,
    max_fds: usize,
    deadline: Instant,
) -> io::Result<Option<(Vec<u8>, Vec<OwnedFd>)>> {
    let fd = stream.as_raw_fd();
    let mut fds = Vec::new();
    let mut header = [0u8; 4];
    let mut got = 0;
    while got < header.len() {
        let n = by_deadline(fd, libc::POLLIN, deadline, || {
            recvmsg_with_fds(fd, &mut header[got..], &mut fds)
        })?;
        if n == 0 {
            if got == 0 && fds.is_empty() {
                return Ok(None);
            }
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "the peer closed mid-frame",
            ));
        }
        got += n;
    }
    let len = u32::from_be_bytes(header) as usize;
    if len > MAX_FRAME_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("a frame of {len} bytes is over the {MAX_FRAME_BYTES}-byte limit"),
        ));
    }
    let mut body = vec![0u8; len];
    let mut got = 0;
    while got < len {
        let n = by_deadline(fd, libc::POLLIN, deadline, || {
            recvmsg_with_fds(fd, &mut body[got..], &mut fds)
        })?;
        if n == 0 {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "the peer closed mid-frame",
            ));
        }
        got += n;
    }
    if fds.len() > max_fds {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("{} descriptors where at most {max_fds} belong", fds.len()),
        ));
    }
    Ok(Some((body, fds)))
}

fn invalid(err: serde_json::Error) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, err)
}

pub fn write_request(
    stream: &UnixStream,
    request: &Request,
    fds: &[RawFd],
    deadline: Instant,
) -> io::Result<()> {
    let payload = serde_json::to_vec(request).map_err(invalid)?;
    send_msg_with_fds(stream, &payload, fds, deadline)
}

pub fn read_request(
    stream: &UnixStream,
    deadline: Instant,
) -> io::Result<Option<(Request, Vec<OwnedFd>)>> {
    let Some((body, fds)) = recv_msg_with_fds(stream, SPAWN_FDS, deadline)? else {
        return Ok(None);
    };
    let request = serde_json::from_slice(&body).map_err(invalid)?;
    Ok(Some((request, fds)))
}

pub fn write_response(
    stream: &UnixStream,
    response: &Response,
    deadline: Instant,
) -> io::Result<()> {
    let payload = serde_json::to_vec(response).map_err(invalid)?;
    send_msg_with_fds(stream, &payload, &[], deadline)
}

/// Read the worker's answer, whatever its protocol version.
pub fn read_response_any(stream: &UnixStream, deadline: Instant) -> io::Result<Response> {
    match recv_msg_with_fds(stream, 0, deadline)? {
        Some((body, _)) => serde_json::from_slice(&body).map_err(invalid),
        None => Err(io::Error::new(
            io::ErrorKind::UnexpectedEof,
            "the worker closed without an answer",
        )),
    }
}

/// Read the worker's answer; one of another protocol version is an error.
pub fn read_response(stream: &UnixStream, deadline: Instant) -> io::Result<Response> {
    let response = read_response_any(stream, deadline)?;
    if response.version() != PROTOCOL_VERSION {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!(
                "the worker speaks protocol {}, this build {PROTOCOL_VERSION}",
                response.version()
            ),
        ));
    }
    Ok(response)
}

// ---------------------------------------------------------------------------
// Pipes
// ---------------------------------------------------------------------------

/// A pipe, both ends close-on-exec: `(read, write)`.
pub fn pipe_cloexec() -> io::Result<(File, File)> {
    let mut fds = [0 as libc::c_int; 2];
    #[cfg(any(target_os = "linux", target_os = "android"))]
    {
        // SAFETY: `fds` holds two ints.
        if unsafe { libc::pipe2(fds.as_mut_ptr(), libc::O_CLOEXEC) } != 0 {
            return Err(io::Error::last_os_error());
        }
    }
    #[cfg(not(any(target_os = "linux", target_os = "android")))]
    {
        // SAFETY: `fds` holds two ints. macOS has no pipe2: the flag is set
        // right after, as std's own pipes do.
        if unsafe { libc::pipe(fds.as_mut_ptr()) } != 0 {
            return Err(io::Error::last_os_error());
        }
    }
    // SAFETY: both descriptors are new and this function's alone.
    let (r, w) = unsafe { (File::from_raw_fd(fds[0]), File::from_raw_fd(fds[1])) };
    #[cfg(not(any(target_os = "linux", target_os = "android")))]
    {
        set_cloexec(r.as_raw_fd())?;
        set_cloexec(w.as_raw_fd())?;
    }
    Ok((r, w))
}

/// A close-on-exec duplicate of one of this process's descriptors.
pub fn dup_cloexec(fd: RawFd) -> io::Result<OwnedFd> {
    // SAFETY: F_DUPFD_CLOEXEC makes a new descriptor or fails.
    let new = unsafe { libc::fcntl(fd, libc::F_DUPFD_CLOEXEC, 0) };
    if new < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: the new descriptor is ours alone.
    Ok(unsafe { OwnedFd::from_raw_fd(new) })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn soon() -> Instant {
        Instant::now() + std::time::Duration::from_secs(5)
    }

    fn is_cloexec(fd: RawFd) -> bool {
        // SAFETY: reads a descriptor's flags.
        let flags = unsafe { libc::fcntl(fd, libc::F_GETFD) };
        flags >= 0 && flags & libc::FD_CLOEXEC != 0
    }

    #[test]
    fn tokens_compare_whole() {
        assert!(token_eq("abc", "abc"));
        assert!(!token_eq("abc", "abd"));
        assert!(!token_eq("abc", "ab"));
        assert!(!token_eq("", "a"));
        let t = generate_token().unwrap();
        assert_eq!(t.len(), TOKEN_BYTES * 2);
        assert!(t.bytes().all(|b| b.is_ascii_hexdigit()));
        assert_ne!(t, generate_token().unwrap());
    }

    #[test]
    fn wire_strings_keep_non_utf8() {
        let raw = OsString::from_vec(vec![b'a', 0xff, b'b']);
        let wire = WireOs::from_os(&raw);
        assert!(matches!(wire, WireOs::Bytes(_)));
        let json = serde_json::to_string(&wire).unwrap();
        let back: WireOs = serde_json::from_str(&json).unwrap();
        assert_eq!(back.to_os(), raw);
        let text = WireOs::from_os(OsStr::new("héllo"));
        assert_eq!(serde_json::to_string(&text).unwrap(), "\"héllo\"");
    }

    #[test]
    fn requests_round_trip_and_hide_the_token() {
        let req = Request::Spawn(SpawnRequest {
            v: PROTOCOL_VERSION,
            token: "secret".into(),
            exe: WireOs::Text("/bin/echo".into()),
            args: vec![WireOs::Text("hi".into())],
            cwd: None,
            env_clear: true,
            env: vec![(WireOs::Text("A".into()), WireOs::Text("1".into()))],
            env_remove: vec![],
            process_group: Some(0),
        });
        let json = serde_json::to_vec(&req).unwrap();
        assert_eq!(serde_json::from_slice::<Request>(&json).unwrap(), req);
        assert!(!format!("{req:?}").contains("secret"));
        let stop = Request::Shutdown(ShutdownRequest::new("secret"));
        assert!(!format!("{stop:?}").contains("secret"));
        assert_eq!(
            serde_json::from_slice::<Request>(&serde_json::to_vec(&stop).unwrap()).unwrap(),
            stop
        );
        let ping = Request::Ping(PingRequest::new("secret"));
        assert!(!format!("{ping:?}").contains("secret"));
        assert_eq!(ping.version(), PROTOCOL_VERSION);
        assert_eq!(
            serde_json::from_slice::<Request>(&serde_json::to_vec(&ping).unwrap()).unwrap(),
            ping
        );
    }

    #[test]
    fn a_request_without_a_version_reads_as_version_zero() {
        let old: Request = serde_json::from_str(r#"{"op":"ping","token":"t"}"#).unwrap();
        assert_eq!(old.version(), 0);
        for response in [Response::ok(7), Response::pong(7, 2), Response::err(1, "x")] {
            assert_eq!(response.version(), PROTOCOL_VERSION);
            let back: Response =
                serde_json::from_slice(&serde_json::to_vec(&response).unwrap()).unwrap();
            assert_eq!(back, response);
        }
    }

    #[test]
    fn answers_of_another_version_are_refused() {
        let (a, b) = UnixStream::pair().unwrap();
        let other = Response::Ok { v: 9, pid: 1 };
        send_msg_with_fds(&a, &serde_json::to_vec(&other).unwrap(), &[], soon()).unwrap();
        let err = read_response(&b, soon()).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidData);
        assert!(err.to_string().contains("protocol 9"), "{err}");
    }

    #[test]
    fn errors_keep_their_kind_on_the_wire() {
        let invalid = io::Error::new(io::ErrorKind::InvalidInput, "4 descriptors");
        match Response::from_error(&invalid) {
            Response::Err { errno, message, .. } => {
                assert_eq!(errno, libc::EINVAL);
                assert_eq!(message, "4 descriptors");
            }
            other => panic!("{other:?}"),
        }
        match Response::from_error(&io::Error::from_raw_os_error(libc::ENOENT)) {
            Response::Err { errno, .. } => assert_eq!(errno, libc::ENOENT),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn a_trickling_peer_runs_out_of_time() {
        let (a, b) = UnixStream::pair().unwrap();
        prepare_stream(&b).unwrap();
        let deadline = Instant::now() + std::time::Duration::from_millis(400);
        let writer = std::thread::spawn(move || {
            // A byte every 150 ms: each read alone would be quick.
            for byte in [0u8, 0, 0, 9, b'{', b'"'] {
                if (&a).write_all(&[byte]).is_err() {
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(150));
            }
        });
        let started = Instant::now();
        let err = recv_msg_with_fds(&b, 0, deadline).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::TimedOut, "{err}");
        assert!(started.elapsed() < std::time::Duration::from_secs(2));
        drop(b);
        writer.join().unwrap();
    }

    #[test]
    fn frames_carry_descriptors() {
        let (a, b) = UnixStream::pair().unwrap();
        let (r, mut w) = pipe_cloexec().unwrap();
        let (r2, _w2) = pipe_cloexec().unwrap();
        send_msg_with_fds(&a, b"hello", &[r.as_raw_fd(), r2.as_raw_fd()], soon()).unwrap();
        drop(r);
        let (body, fds) = recv_msg_with_fds(&b, 4, soon()).unwrap().unwrap();
        assert_eq!(body, b"hello");
        assert_eq!(fds.len(), 2);
        assert!(fds.iter().all(|fd| is_cloexec(fd.as_raw_fd())));
        // The received read end is the same pipe.
        w.write_all(b"x").unwrap();
        let mut got = [0u8; 1];
        File::from(fds.into_iter().next().unwrap())
            .read_exact(&mut got)
            .unwrap();
        assert_eq!(&got, b"x");
    }

    #[test]
    fn frames_refuse_too_many_descriptors_and_oversize() {
        let (a, b) = UnixStream::pair().unwrap();
        let (r, _w) = pipe_cloexec().unwrap();
        send_msg_with_fds(&a, b"x", &[r.as_raw_fd(), r.as_raw_fd()], soon()).unwrap();
        let err = recv_msg_with_fds(&b, 1, soon()).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidData);

        let (a, b) = UnixStream::pair().unwrap();
        let mut raw = &a;
        raw.write_all(&((MAX_FRAME_BYTES as u32) + 1).to_be_bytes())
            .unwrap();
        let err = recv_msg_with_fds(&b, 0, soon()).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidData);

        let too_big = vec![b'x'; MAX_FRAME_BYTES + 1];
        assert_eq!(
            send_msg_with_fds(&a, &too_big, &[], soon())
                .unwrap_err()
                .kind(),
            io::ErrorKind::InvalidInput
        );
    }

    #[test]
    fn closed_peer_is_none_and_half_frame_is_an_error() {
        let (a, b) = UnixStream::pair().unwrap();
        drop(a);
        assert!(recv_msg_with_fds(&b, 0, soon()).unwrap().is_none());
        let (a, b) = UnixStream::pair().unwrap();
        let mut raw = &a;
        raw.write_all(&[0, 0, 0, 9, b'{']).unwrap();
        drop(a);
        assert_eq!(
            recv_msg_with_fds(&b, 0, soon()).unwrap_err().kind(),
            io::ErrorKind::UnexpectedEof
        );
    }

    #[test]
    fn buffered_frame_reads_after_peer_closes() {
        // The worker answers and closes at once; on macOS any socket option
        // set on the client's end after that fails with EINVAL.
        let (a, b) = UnixStream::pair().unwrap();
        let (r, _w) = pipe_cloexec().unwrap();
        send_msg_with_fds(&a, b"answer", &[r.as_raw_fd()], soon()).unwrap();
        let response = serde_json::to_vec(&Response::pong(7, 1)).unwrap();
        send_msg_with_fds(&a, &response, &[], soon()).unwrap();
        drop(a);
        prepare_stream(&b).unwrap();
        let (body, fds) = recv_msg_with_fds(&b, 1, soon()).unwrap().unwrap();
        assert_eq!(body, b"answer");
        assert_eq!(fds.len(), 1);
        assert_eq!(read_response(&b, soon()).unwrap(), Response::pong(7, 1));
        assert!(recv_msg_with_fds(&b, 0, soon()).unwrap().is_none());
    }

    #[test]
    fn a_peer_that_never_writes_times_out() {
        let (_a, b) = UnixStream::pair().unwrap();
        let started = Instant::now();
        let err = recv_msg_with_fds(
            &b,
            0,
            Instant::now() + std::time::Duration::from_millis(150),
        )
        .unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::TimedOut, "{err}");
        assert!(started.elapsed() >= std::time::Duration::from_millis(140));
        assert!(started.elapsed() < std::time::Duration::from_secs(2));
    }

    #[test]
    fn peer_is_this_user() {
        let (a, _b) = UnixStream::pair().unwrap();
        verify_peer_uid(&a).unwrap();
    }

    #[test]
    fn token_files_are_private_and_taken_once() {
        let dir = std::env::temp_dir().join(format!("pill-co-tok-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        ensure_private_dir(&dir).unwrap();
        let path = dir.join("t");
        write_token_file(&path, "abc123").unwrap();
        assert_eq!(fs::metadata(&path).unwrap().mode() & 0o777, 0o600);
        assert_eq!(take_token_file(&path).unwrap(), "abc123");
        assert!(!path.exists());
        assert!(take_token_file(&path).is_err());
        // Open to others: refused.
        write_token_file(&path, "abc").unwrap();
        fs::set_permissions(&path, std::os::unix::fs::PermissionsExt::from_mode(0o644)).unwrap();
        assert_eq!(
            take_token_file(&path).unwrap_err().kind(),
            io::ErrorKind::PermissionDenied
        );
        let _ = fs::remove_dir_all(&dir);
    }
}
