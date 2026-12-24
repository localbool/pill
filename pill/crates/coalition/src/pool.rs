//! The node's side: a pool of workers, and the handle of a child one of
//! them spawned.
//!
//! [`CoalitionPool::spawn`] picks the healthy worker with the fewest live
//! children (ties taken in turn), hands it the child's descriptors, and
//! returns a [`SpawnedChild`] that reads like a `std::process::Child`. A
//! worker that cannot be reached is marked down and the next one tried.
//! One that is down is first asked whether it is there after all (an
//! authenticated ping), and put back in rotation, children and all, when it
//! answers; only one that does not answer is restarted, in the background,
//! with a per-worker cooldown that doubles with each failed restart (up to
//! five minutes). With none up, [`PoolError::Unavailable`] says to spawn
//! directly, at once when every worker is waiting out its cooldown.
//!
//! The child gets the environment and working folder a
//! `std::process::Command` in this process would give it (this process's,
//! with the spec's changes), not the worker's: the request carries them
//! whole. It gets this process's open-file limit too ([`PoolConfig::nofile`]).

use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};
use std::fmt;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read};
use std::os::fd::{AsFd, AsRawFd, BorrowedFd, OwnedFd, RawFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::FileTypeExt;
use std::os::unix::net::UnixStream;
use std::os::unix::process::ExitStatusExt;
use std::path::{Path, PathBuf};
use std::process::ExitStatus;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};

use crate::launchd::{label_for, LaunchdBackend, WorkerLaunch};
use crate::proto::{
    self, PingRequest, Request, Response, ShutdownRequest, SpawnRequest, WireOs, MAX_FRAME_BYTES,
    PROTOCOL_VERSION, UNAUTHORIZED,
};
use crate::worker::WorkerArgs;
use crate::MAX_POOL_SIZE;

/// The longest socket path the pool uses: macOS's `sun_path` holds 104
/// bytes with the NUL, and this leaves room.
pub const MAX_SOCKET_PATH: usize = 96;
/// How long a spawn request may take in all, both ways.
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
/// How long a worker gets to answer a ping.
const PING_TIMEOUT: Duration = Duration::from_secs(2);
/// How long a worker gets to answer a shutdown.
const SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(2);
/// Extra time a shutdown waits for restarts in flight (one `launchctl`
/// call's bound).
const RESPAWN_SETTLE: Duration = Duration::from_secs(6);
/// The longest a worker that keeps failing to start waits between tries.
pub const MAX_RESPAWN_BACKOFF: Duration = Duration::from_secs(300);

// The worker must give a connection longer than the pool gives a request,
// so the pool always gives up first and never mistakes the worker's
// giving up for a dead worker.
const _: () = assert!(crate::worker::CONNECTION_DEADLINE.as_secs() > REQUEST_TIMEOUT.as_secs());

// ---------------------------------------------------------------------------
// What to spawn
// ---------------------------------------------------------------------------

/// What a child's stdin, stdout or stderr is.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum StdioSpec {
    /// A new pipe; this process keeps the other end.
    Pipe,
    /// `/dev/null`.
    Null,
    /// This process's own.
    #[default]
    Inherit,
}

/// A child to spawn, built like a `std::process::Command`.
#[derive(Clone)]
pub struct SpawnSpec {
    program: OsString,
    args: Vec<OsString>,
    cwd: Option<PathBuf>,
    env_clear: bool,
    /// In order: `Some` sets, `None` removes.
    env: Vec<(OsString, Option<OsString>)>,
    process_group: Option<i32>,
    stdin: StdioSpec,
    stdout: StdioSpec,
    stderr: StdioSpec,
}

/// Environment values may be secrets (API keys, tokens): only their keys
/// are shown.
impl fmt::Debug for SpawnSpec {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let env: Vec<String> = self
            .env
            .iter()
            .map(|(key, value)| match value {
                Some(_) => format!("{}=<redacted>", key.to_string_lossy()),
                None => format!("-{}", key.to_string_lossy()),
            })
            .collect();
        f.debug_struct("SpawnSpec")
            .field("program", &self.program)
            .field("args", &self.args)
            .field("cwd", &self.cwd)
            .field("env_clear", &self.env_clear)
            .field("env", &env)
            .field("process_group", &self.process_group)
            .field("stdin", &self.stdin)
            .field("stdout", &self.stdout)
            .field("stderr", &self.stderr)
            .finish()
    }
}

impl SpawnSpec {
    pub fn new(program: impl AsRef<OsStr>) -> Self {
        SpawnSpec {
            program: program.as_ref().to_owned(),
            args: Vec::new(),
            cwd: None,
            env_clear: false,
            env: Vec::new(),
            process_group: None,
            stdin: StdioSpec::Inherit,
            stdout: StdioSpec::Inherit,
            stderr: StdioSpec::Inherit,
        }
    }

    pub fn program(&self) -> &OsStr {
        &self.program
    }

    pub fn arg(&mut self, arg: impl AsRef<OsStr>) -> &mut Self {
        self.args.push(arg.as_ref().to_owned());
        self
    }

    pub fn args<I, S>(&mut self, args: I) -> &mut Self
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        self.args
            .extend(args.into_iter().map(|a| a.as_ref().to_owned()));
        self
    }

    /// The child's working folder; this process's when not set.
    pub fn current_dir(&mut self, dir: impl AsRef<Path>) -> &mut Self {
        self.cwd = Some(dir.as_ref().to_owned());
        self
    }

    pub fn env(&mut self, key: impl AsRef<OsStr>, value: impl AsRef<OsStr>) -> &mut Self {
        self.env
            .push((key.as_ref().to_owned(), Some(value.as_ref().to_owned())));
        self
    }

    pub fn envs<I, K, V>(&mut self, vars: I) -> &mut Self
    where
        I: IntoIterator<Item = (K, V)>,
        K: AsRef<OsStr>,
        V: AsRef<OsStr>,
    {
        for (key, value) in vars {
            self.env(key, value);
        }
        self
    }

    pub fn env_remove(&mut self, key: impl AsRef<OsStr>) -> &mut Self {
        self.env.push((key.as_ref().to_owned(), None));
        self
    }

    /// Start from an empty environment instead of this process's.
    pub fn env_clear(&mut self) -> &mut Self {
        self.env_clear = true;
        self.env.clear();
        self
    }

    /// `0`: the child leads a group of its own, and a stopping worker
    /// signals the whole group.
    pub fn process_group(&mut self, pgroup: i32) -> &mut Self {
        self.process_group = Some(pgroup);
        self
    }

    pub fn stdin(&mut self, stdio: StdioSpec) -> &mut Self {
        self.stdin = stdio;
        self
    }

    pub fn stdout(&mut self, stdio: StdioSpec) -> &mut Self {
        self.stdout = stdio;
        self
    }

    pub fn stderr(&mut self, stdio: StdioSpec) -> &mut Self {
        self.stderr = stdio;
        self
    }

    /// The child's whole environment: this process's (unless cleared) with
    /// the changes applied in order.
    pub fn resolved_env(&self) -> Vec<(OsString, OsString)> {
        let mut env: BTreeMap<OsString, OsString> = if self.env_clear {
            BTreeMap::new()
        } else {
            std::env::vars_os().collect()
        };
        for (key, value) in &self.env {
            match value {
                Some(value) => {
                    env.insert(key.clone(), value.clone());
                }
                None => {
                    env.remove(key);
                }
            }
        }
        env.into_iter().collect()
    }

    /// The request a worker gets: environment and folder resolved here.
    pub fn to_request(&self, token: &str) -> SpawnRequest {
        let cwd = self.cwd.clone().or_else(|| std::env::current_dir().ok());
        SpawnRequest {
            v: PROTOCOL_VERSION,
            token: token.to_owned(),
            exe: WireOs::from_os(&self.program),
            args: self.args.iter().map(|a| WireOs::from_os(a)).collect(),
            cwd: cwd.map(|dir| WireOs::from_os(dir.as_os_str())),
            env_clear: true,
            env: self
                .resolved_env()
                .iter()
                .map(|(k, v)| (WireOs::from_os(k), WireOs::from_os(v)))
                .collect(),
            env_remove: Vec::new(),
            process_group: self.process_group,
        }
    }
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

#[derive(Debug)]
pub enum PoolError {
    /// The pool is turned off (`PILL_MACOS_COALITION_POOL=0`).
    Disabled,
    /// No worker could take the request, and nothing was started: spawn
    /// directly.
    Unavailable(String),
    /// A worker tried, and the program failed to start, as
    /// `Command::spawn` would have.
    Spawn(io::Error),
    /// Setting up here failed (pipes, descriptors) before anything was
    /// sent: nothing was started.
    Io(io::Error),
    /// A worker took the request but never answered: the child may be
    /// running. Spawning again may start it twice.
    Uncertain(io::Error),
}

impl PoolError {
    /// Whether nothing was started and the caller should spawn directly.
    pub fn should_fall_back(&self) -> bool {
        matches!(
            self,
            PoolError::Disabled | PoolError::Unavailable(_) | PoolError::Io(_)
        )
    }
}

impl fmt::Display for PoolError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            PoolError::Disabled => write!(f, "the coalition pool is turned off"),
            PoolError::Unavailable(why) => write!(f, "the coalition pool is unavailable: {why}"),
            PoolError::Spawn(err) => write!(f, "{err}"),
            PoolError::Io(err) => write!(f, "coalition spawn setup failed: {err}"),
            PoolError::Uncertain(err) => write!(
                f,
                "a coalition worker never answered (the child may be running): {err}"
            ),
        }
    }
}

impl std::error::Error for PoolError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            PoolError::Spawn(err) | PoolError::Io(err) | PoolError::Uncertain(err) => Some(err),
            PoolError::Disabled | PoolError::Unavailable(_) => None,
        }
    }
}

// ---------------------------------------------------------------------------
// A spawned child
// ---------------------------------------------------------------------------

/// Counts a live child against its worker until the child is reaped or the
/// last handle that can learn of its exit is dropped.
struct SlotGuard(Arc<Slot>);

impl Drop for SlotGuard {
    fn drop(&mut self) {
        self.0.active.fetch_sub(1, Ordering::AcqRel);
    }
}

impl fmt::Debug for SlotGuard {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_tuple("SlotGuard").field(&self.0.index).finish()
    }
}

/// A raw wait status, as a worker reports it, as an `ExitStatus`.
pub fn decode_status(bytes: [u8; 4]) -> ExitStatus {
    ExitStatus::from_raw(i32::from_ne_bytes(bytes))
}

fn lost() -> io::Error {
    io::Error::new(
        io::ErrorKind::UnexpectedEof,
        "the coalition worker ended before it reported the child's exit",
    )
}

/// The pipe a child's wait status comes on: four bytes, native order, for
/// [`decode_status`]; EOF before them means the worker is gone.
///
/// The worker writes the status without reaping the child: it stays a
/// zombie, its pid reserved, until this pipe is closed. So read exactly the
/// four bytes, then drop the pipe, which both frees the pid and uncounts
/// the child from its worker. Never read on to EOF (`read_to_end`): the
/// worker keeps its end open while it holds the pid, so that read waits for
/// as long as the pipe is held. Dropping the pipe unread is also fine once
/// the child's status no longer matters. For an async runtime: it is
/// `AsRawFd`, so `AsyncFd` takes it as it is.
pub struct ExitPipe {
    file: File,
    guard: Option<SlotGuard>,
}

impl fmt::Debug for ExitPipe {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ExitPipe")
            .field("fd", &self.file.as_raw_fd())
            .field("counted", &self.guard.is_some())
            .finish()
    }
}

impl Read for ExitPipe {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.file.read(buf)
    }
}

impl AsFd for ExitPipe {
    fn as_fd(&self) -> BorrowedFd<'_> {
        self.file.as_fd()
    }
}

impl AsRawFd for ExitPipe {
    fn as_raw_fd(&self) -> RawFd {
        self.file.as_raw_fd()
    }
}

/// A [`SpawnedChild`] taken apart.
#[derive(Debug)]
pub struct ChildParts {
    pub pid: u32,
    pub stdin: Option<File>,
    pub stdout: Option<File>,
    pub stderr: Option<File>,
    /// `None` when the status was already read (or the pipe taken).
    pub exit: Option<ExitPipe>,
}

/// A child a worker spawned: its pid, the ends of its pipes this process
/// kept, and the pipe its wait status comes on. Dropping it neither waits
/// for nor signals the child, as with `std::process::Child`.
#[derive(Debug)]
pub struct SpawnedChild {
    pid: u32,
    stdin: Option<File>,
    stdout: Option<File>,
    stderr: Option<File>,
    exit: Option<File>,
    buf: [u8; 4],
    got: usize,
    status: Option<ExitStatus>,
    lost: bool,
    guard: Option<SlotGuard>,
}

impl SpawnedChild {
    fn new(
        pid: u32,
        stdin: Option<File>,
        stdout: Option<File>,
        stderr: Option<File>,
        exit: File,
    ) -> Self {
        SpawnedChild {
            pid,
            stdin,
            stdout,
            stderr,
            exit: Some(exit),
            buf: [0; 4],
            got: 0,
            status: None,
            lost: false,
            guard: None,
        }
    }

    pub fn pid(&self) -> u32 {
        self.pid
    }

    /// The pid until the child is known to have been reaped.
    pub fn id(&self) -> Option<u32> {
        self.status.is_none().then_some(self.pid)
    }

    pub fn take_stdin(&mut self) -> Option<File> {
        self.stdin.take()
    }

    pub fn take_stdout(&mut self) -> Option<File> {
        self.stdout.take()
    }

    pub fn take_stderr(&mut self) -> Option<File> {
        self.stderr.take()
    }

    /// The pipe the child's wait status comes on, now counting the child
    /// against its worker in this handle's place. `None` once the status
    /// was read (or the pipe taken). After it, [`Self::try_wait`] and
    /// [`Self::wait`] cannot be used. Take it before reading any status.
    pub fn take_exit_pipe(&mut self) -> Option<ExitPipe> {
        let file = self.exit.take()?;
        Some(ExitPipe {
            file,
            guard: self.guard.take(),
        })
    }

    /// The child's pid, its pipes' ends and its exit pipe, apart.
    pub fn into_parts(mut self) -> ChildParts {
        let exit = self.take_exit_pipe();
        ChildParts {
            pid: self.pid,
            stdin: self.stdin.take(),
            stdout: self.stdout.take(),
            stderr: self.stderr.take(),
            exit,
        }
    }

    pub fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> {
        self.pump(false)
    }

    /// Wait for the child (closing its stdin first, as `Child::wait` does).
    pub fn wait(&mut self) -> io::Result<ExitStatus> {
        drop(self.stdin.take());
        loop {
            if let Some(status) = self.pump(true)? {
                return Ok(status);
            }
        }
    }

    fn pump(&mut self, block: bool) -> io::Result<Option<ExitStatus>> {
        if let Some(status) = self.status {
            return Ok(Some(status));
        }
        if self.lost {
            return Err(lost());
        }
        let Some(file) = self.exit.as_mut() else {
            return Err(io::Error::other("the child's exit pipe was taken"));
        };
        loop {
            if !block && !readable(file.as_raw_fd())? {
                return Ok(None);
            }
            match file.read(&mut self.buf[self.got..]) {
                Ok(0) => {
                    self.exit = None;
                    self.lost = true;
                    self.guard = None;
                    return Err(lost());
                }
                Ok(n) => {
                    self.got += n;
                    if self.got == self.buf.len() {
                        let status = decode_status(self.buf);
                        self.status = Some(status);
                        self.exit = None;
                        self.guard = None;
                        return Ok(Some(status));
                    }
                }
                Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
                Err(err) => return Err(err),
            }
        }
    }
}

/// Whether a read of `fd` would not block (data, or EOF).
fn readable(fd: RawFd) -> io::Result<bool> {
    let mut pfd = libc::pollfd {
        fd,
        events: libc::POLLIN,
        revents: 0,
    };
    loop {
        // SAFETY: one pollfd.
        let n = unsafe { libc::poll(&mut pfd, 1, 0) };
        if n >= 0 {
            return Ok(n > 0 && pfd.revents != 0);
        }
        let err = io::Error::last_os_error();
        if err.kind() != io::ErrorKind::Interrupted {
            return Err(err);
        }
    }
}

// ---------------------------------------------------------------------------
// Talking to one worker
// ---------------------------------------------------------------------------

enum Attempt {
    /// Failed here before anything was sent.
    Local(io::Error),
    /// The worker could not be reached, refused the token, or speaks
    /// another protocol: nothing started, another worker may be tried.
    Transport(io::Error),
    /// Sent, never answered.
    Uncertain(io::Error),
    /// The worker answered that the spawn failed.
    Refused(io::Error),
}

impl Attempt {
    fn into_pool_error(self) -> PoolError {
        match self {
            Attempt::Local(err) => PoolError::Io(err),
            Attempt::Transport(err) => PoolError::Unavailable(err.to_string()),
            Attempt::Uncertain(err) => PoolError::Uncertain(err),
            Attempt::Refused(err) => PoolError::Spawn(err),
        }
    }
}

/// The child's end of one of its stdio streams, and this process's end
/// when it is a pipe.
fn stdio_ends(
    spec: StdioSpec,
    own_fd: RawFd,
    child_reads: bool,
) -> io::Result<(OwnedFd, Option<File>)> {
    match spec {
        StdioSpec::Pipe => {
            let (r, w) = proto::pipe_cloexec()?;
            Ok(if child_reads {
                (r.into(), Some(w))
            } else {
                (w.into(), Some(r))
            })
        }
        StdioSpec::Null => {
            // std opens files close-on-exec.
            let null = OpenOptions::new()
                .read(true)
                .write(true)
                .open("/dev/null")?;
            Ok((null.into(), None))
        }
        StdioSpec::Inherit => Ok((proto::dup_cloexec(own_fd)?, None)),
    }
}

fn spawn_error(errno: i32, message: String) -> io::Error {
    if errno > 0 {
        let os = io::Error::from_raw_os_error(errno);
        if os.to_string() == message {
            return os;
        }
        return io::Error::new(os.kind(), message);
    }
    io::Error::other(message)
}

/// An answer that says the worker will not deal with this request at all:
/// a wrong token, a protocol of another build, or a request it could not
/// read (`EPROTO`, a frame it read short or could not parse). Nothing was
/// started, so another worker may be tried.
///
/// Only an `Err` says so. An `Ok` or `Pong` of another protocol version is
/// [`cross_version`]: such a worker may well have acted on the request.
fn refused_outright(response: &Response) -> Option<io::Error> {
    let Response::Err { errno, message, .. } = response else {
        return None;
    };
    if response.version() != PROTOCOL_VERSION {
        return Some(io::Error::new(
            io::ErrorKind::InvalidData,
            format!(
                "the worker speaks protocol {}, this build {PROTOCOL_VERSION}",
                response.version()
            ),
        ));
    }
    match *errno {
        libc::EACCES if message == UNAUTHORIZED => Some(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "the worker refused the token",
        )),
        libc::EPROTONOSUPPORT | libc::EPROTO => {
            Some(io::Error::new(io::ErrorKind::InvalidData, message.clone()))
        }
        _ => None,
    }
}

/// A success (`Ok` or `Pong`) of another protocol version: the worker may
/// have started something, so a spawn is uncertain, not refused.
fn cross_version(response: &Response) -> Option<io::Error> {
    (response.version() != PROTOCOL_VERSION && !matches!(response, Response::Err { .. })).then(
        || {
            io::Error::new(
                io::ErrorKind::InvalidData,
                format!(
                    "the worker answered in protocol {}, this build {PROTOCOL_VERSION}",
                    response.version()
                ),
            )
        },
    )
}

/// Connect to a worker and check it is this user.
fn connect(socket: &Path) -> io::Result<UnixStream> {
    let stream = UnixStream::connect(socket)?;
    proto::prepare_stream(&stream)?;
    proto::verify_peer_uid(&stream)?;
    Ok(stream)
}

fn try_spawn(socket: &Path, token: &str, spec: &SpawnSpec) -> Result<SpawnedChild, Attempt> {
    let deadline = Instant::now() + REQUEST_TIMEOUT;
    let request = Request::Spawn(spec.to_request(token));
    let payload = serde_json::to_vec(&request)
        .map_err(|err| Attempt::Local(io::Error::new(io::ErrorKind::InvalidInput, err)))?;
    if payload.len() > MAX_FRAME_BYTES {
        return Err(Attempt::Local(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!(
                "the spawn request is {} bytes, over the {MAX_FRAME_BYTES}-byte limit",
                payload.len()
            ),
        )));
    }
    let (child_in, mine_in) = stdio_ends(spec.stdin, 0, true).map_err(Attempt::Local)?;
    let (child_out, mine_out) = stdio_ends(spec.stdout, 1, false).map_err(Attempt::Local)?;
    let (child_err, mine_err) = stdio_ends(spec.stderr, 2, false).map_err(Attempt::Local)?;
    let (exit_r, exit_w) = proto::pipe_cloexec().map_err(Attempt::Local)?;

    let stream = connect(socket).map_err(Attempt::Transport)?;
    let fds = [
        child_in.as_raw_fd(),
        child_out.as_raw_fd(),
        child_err.as_raw_fd(),
        exit_w.as_raw_fd(),
    ];
    // A frame that did not go whole is never acted on: the worker reads it
    // short and spawns nothing.
    proto::send_msg_with_fds(&stream, &payload, &fds, deadline).map_err(Attempt::Transport)?;
    // The worker holds its own copies now. Ours would keep the child's
    // pipes open, and EOF would never come.
    drop((child_in, child_out, child_err, exit_w));

    let response = proto::read_response_any(&stream, deadline).map_err(Attempt::Uncertain)?;
    if let Some(err) = refused_outright(&response) {
        return Err(Attempt::Transport(err));
    }
    if let Some(err) = cross_version(&response) {
        return Err(Attempt::Uncertain(err));
    }
    match response {
        // Never pid 0 or 1: as a group, either would reach far more than
        // the child (this process's own group, or every process).
        Response::Ok { pid, .. } if pid > 1 => Ok(SpawnedChild::new(
            pid as u32, mine_in, mine_out, mine_err, exit_r,
        )),
        Response::Ok { pid, .. } => Err(Attempt::Uncertain(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("the worker answered pid {pid}"),
        ))),
        Response::Pong { .. } => Err(Attempt::Uncertain(io::Error::new(
            io::ErrorKind::InvalidData,
            "the worker answered a spawn with a pong",
        ))),
        Response::Err { errno, message, .. } => Err(Attempt::Refused(spawn_error(errno, message))),
    }
}

/// Spawn through one worker, by its socket and token, outside any pool.
pub fn spawn_via(socket: &Path, token: &str, spec: &SpawnSpec) -> Result<SpawnedChild, PoolError> {
    try_spawn(socket, token, spec).map_err(Attempt::into_pool_error)
}

/// What a worker says to a ping.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Pong {
    pub pid: i32,
    pub active_children: usize,
}

/// Ask one worker whether it is there and how many children it has. An
/// error for one that does not answer, refuses the token, or speaks
/// another protocol.
pub fn ping_via(socket: &Path, token: &str) -> io::Result<Pong> {
    let deadline = Instant::now() + PING_TIMEOUT;
    let stream = connect(socket)?;
    proto::write_request(
        &stream,
        &Request::Ping(PingRequest::new(token)),
        &[],
        deadline,
    )?;
    let response = proto::read_response_any(&stream, deadline)?;
    if let Some(err) = refused_outright(&response).or_else(|| cross_version(&response)) {
        return Err(err);
    }
    match response {
        Response::Pong {
            pid,
            active_children,
            ..
        } => Ok(Pong {
            pid,
            active_children,
        }),
        Response::Err { errno, message, .. } => Err(spawn_error(errno, message)),
        Response::Ok { .. } => Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "the worker answered a ping with ok",
        )),
    }
}

/// Ask one worker to stop: it ends its children and exits.
pub fn shutdown_via(socket: &Path, token: &str) -> io::Result<()> {
    let deadline = Instant::now() + SHUTDOWN_TIMEOUT;
    let stream = connect(socket)?;
    proto::write_request(
        &stream,
        &Request::Shutdown(ShutdownRequest::new(token)),
        &[],
        deadline,
    )?;
    let response = proto::read_response_any(&stream, deadline)?;
    if let Some(err) = refused_outright(&response).or_else(|| cross_version(&response)) {
        return Err(err);
    }
    match response {
        Response::Ok { .. } => Ok(()),
        Response::Err { errno, message, .. } => Err(spawn_error(errno, message)),
        Response::Pong { .. } => Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "the worker answered a shutdown with a pong",
        )),
    }
}

// ---------------------------------------------------------------------------
// The socket folder, limits
// ---------------------------------------------------------------------------

/// Whether every slot's socket in `dir` fits [`MAX_SOCKET_PATH`].
pub fn socket_fits(dir: &Path) -> bool {
    dir.join(format!("w{}.sock", MAX_POOL_SIZE - 1))
        .as_os_str()
        .len()
        <= MAX_SOCKET_PATH
}

/// The workers' folder: `<data_dir>/coalition`, or, when its sockets'
/// paths would be too long, `pill-co-<uid>-<12 hex of the data folder>` in
/// the temp folder (in `/tmp` when even that is too long).
pub fn socket_dir_for(data_dir: &Path) -> PathBuf {
    let preferred = data_dir.join("coalition");
    if socket_fits(&preferred) {
        return preferred;
    }
    let canonical = fs::canonicalize(data_dir).unwrap_or_else(|_| data_dir.to_path_buf());
    let digest = Sha256::digest(canonical.as_os_str().as_bytes());
    let name = format!("pill-co-{}-{}", proto::euid(), &proto::hex(&digest)[..12]);
    let temp = std::env::temp_dir().join(&name);
    if socket_fits(&temp) {
        temp
    } else {
        Path::new("/tmp").join(name)
    }
}

/// This process's soft open-file limit; `None` when unlimited or unknown.
pub fn current_nofile() -> Option<u64> {
    let mut limit = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    // SAFETY: an out-parameter for the call.
    if unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) } != 0 {
        return None;
    }
    let soft: u64 = limit.rlim_cur;
    (soft != libc::RLIM_INFINITY && soft > 0).then_some(soft)
}

/// The cooldown before a worker's next restart, after `failures` straight
/// failed ones: `base`, doubling from the second failure on, at most 32
/// times `base` and never over [`MAX_RESPAWN_BACKOFF`].
pub fn respawn_backoff(base: Duration, failures: u32) -> Duration {
    let doublings = failures.saturating_sub(1).min(5);
    base.saturating_mul(1u32 << doublings)
        .min(MAX_RESPAWN_BACKOFF)
}

// ---------------------------------------------------------------------------
// The pool
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct PoolConfig {
    /// Workers to run (at most [`MAX_POOL_SIZE`]); 0 is none.
    pub size: usize,
    /// The node's data folder: the workers' folder and labels derive from
    /// it.
    pub data_dir: PathBuf,
    /// The program a worker runs.
    ///
    /// On macOS this must be the node's own signed binary
    /// (`std::env::current_exe()`, e.g.
    /// `PillNode.app/Contents/MacOS/pill-node`), not the bare
    /// `pill-coalition-worker` test binary. A launchd job is its own
    /// responsible process, so the privacy (TCC) grants its children run
    /// under, Full Disk Access and removable volumes among them, are those
    /// of this program: anything else leaves pooled agents unable to read
    /// what the node can, or waiting on a prompt nobody sees.
    pub worker_exe: PathBuf,
    /// Arguments before the worker's own: with the node's binary as
    /// [`Self::worker_exe`], the subcommand whose handler calls
    /// [`crate::run_worker_from_args`] with the rest, first thing in
    /// `main`, before any runtime or other thread starts.
    pub worker_args: Vec<String>,
    /// The workers' environment, such as `PILL_NODE_RUN`.
    pub env_passthrough: Vec<(String, String)>,
    /// Where workers write their own errors.
    pub log: Option<PathBuf>,
    /// The soft open-file limit workers (and so their children) run with.
    /// `None`: this process's own, read when the pool starts (launchd's
    /// default for a job is 256).
    pub nofile: Option<u64>,
    /// How long workers get to start listening.
    pub startup_timeout: Duration,
    /// The least time between two restarts of one worker; it doubles with
    /// each straight failed restart (see [`respawn_backoff`]).
    pub respawn_cooldown: Duration,
}

impl PoolConfig {
    /// [`crate::default_pool_size`] workers, this process's open-file
    /// limit, 5 seconds to start, 10 between restarts.
    pub fn new(data_dir: impl Into<PathBuf>, worker_exe: impl Into<PathBuf>) -> Self {
        PoolConfig {
            size: crate::default_pool_size(),
            data_dir: data_dir.into(),
            worker_exe: worker_exe.into(),
            worker_args: Vec::new(),
            env_passthrough: Vec::new(),
            log: None,
            nofile: None,
            startup_timeout: Duration::from_secs(5),
            respawn_cooldown: Duration::from_secs(10),
        }
    }
}

struct SlotState {
    token: String,
    /// Bumped on every (re)start, so a failure seen on an older worker
    /// never marks a newer one down.
    generation: u64,
    last_respawn: Option<Instant>,
    /// Restarts that failed in a row; reset when the worker is up.
    consecutive_failures: u32,
}

struct Slot {
    index: usize,
    label: String,
    socket: PathBuf,
    token_path: PathBuf,
    plist_path: PathBuf,
    state: Mutex<SlotState>,
    healthy: AtomicBool,
    respawning: AtomicBool,
    active: AtomicUsize,
}

impl Slot {
    fn lock(&self) -> MutexGuard<'_, SlotState> {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Restarting, with no failed restart behind it: worth a spawn's wait.
    fn worth_awaiting(&self) -> bool {
        self.respawning.load(Ordering::Acquire) && self.lock().consecutive_failures == 0
    }

    /// Up: in rotation, its failures forgotten.
    fn mark_up(&self) {
        let mut state = self.lock();
        state.consecutive_failures = 0;
        self.healthy.store(true, Ordering::Release);
    }
}

struct Inner {
    config: PoolConfig,
    backend: Arc<dyn LaunchdBackend>,
    dir: PathBuf,
    slots: Vec<Arc<Slot>>,
    cursor: AtomicUsize,
    shut: AtomicBool,
    parent_pid: i32,
    nofile: Option<u64>,
}

/// A pool of coalition workers. Dropping it shuts it down: every worker
/// ends its children and exits.
pub struct CoalitionPool {
    inner: Arc<Inner>,
}

impl fmt::Debug for CoalitionPool {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CoalitionPool")
            .field("dir", &self.inner.dir)
            .field("size", &self.inner.slots.len())
            .field("healthy", &self.healthy_slots())
            .finish()
    }
}

impl CoalitionPool {
    /// Start a pool of launchd workers. Elsewhere than macOS there is no
    /// coalition to leave: always [`PoolError::Unavailable`].
    pub fn start(config: PoolConfig) -> Result<Self, PoolError> {
        #[cfg(target_os = "macos")]
        {
            Self::start_with_backend(config, Arc::new(crate::launchd::RealLaunchd::new()))
        }
        #[cfg(not(target_os = "macos"))]
        {
            drop(config);
            Err(PoolError::Unavailable(
                "launchd coalitions exist only on macOS".to_owned(),
            ))
        }
    }

    /// Start a pool whose workers `backend` starts. Works with whichever of
    /// them come up in time; none is [`PoolError::Unavailable`].
    pub fn start_with_backend(
        config: PoolConfig,
        backend: Arc<dyn LaunchdBackend>,
    ) -> Result<Self, PoolError> {
        if config.size == 0 {
            return Err(PoolError::Disabled);
        }
        let size = config.size.min(MAX_POOL_SIZE);
        let dir = socket_dir_for(&config.data_dir);
        proto::ensure_private_dir(&dir)
            .map_err(|err| PoolError::Unavailable(format!("{}: {err}", dir.display())))?;
        let slots = (0..size)
            .map(|index| {
                Arc::new(Slot {
                    index,
                    label: label_for(&config.data_dir, index),
                    socket: dir.join(format!("w{index}.sock")),
                    token_path: dir.join(format!("w{index}.token")),
                    plist_path: dir.join(format!("w{index}.plist")),
                    state: Mutex::new(SlotState {
                        token: String::new(),
                        generation: 0,
                        last_respawn: None,
                        consecutive_failures: 0,
                    }),
                    healthy: AtomicBool::new(false),
                    respawning: AtomicBool::new(false),
                    active: AtomicUsize::new(0),
                })
            })
            .collect();
        let nofile = config.nofile.or_else(current_nofile);
        let pool = CoalitionPool {
            inner: Arc::new(Inner {
                config,
                backend,
                dir,
                slots,
                cursor: AtomicUsize::new(0),
                shut: AtomicBool::new(false),
                // SAFETY: takes nothing and cannot fail.
                parent_pid: unsafe { libc::getpid() },
                nofile,
            }),
        };
        let inner = &pool.inner;
        // One deadline for all the launches, so a launchd that stalls (each
        // call bounded on its own) cannot hold the caller for every slot's
        // worth of them; and none after one that says launchd cannot take
        // workers at all. A slot not launched is left to the background
        // restarts, its cooldown begun.
        let launch_deadline = Instant::now()
            + inner
                .config
                .startup_timeout
                .saturating_mul(2)
                .max(Duration::from_secs(10));
        let mut launched = Vec::new();
        let mut halt: Option<String> = None;
        for slot in &inner.slots {
            if halt.is_none() && Instant::now() >= launch_deadline {
                halt = Some("the launches ran out of time".to_owned());
            }
            if let Some(why) = &halt {
                let mut state = slot.lock();
                state.consecutive_failures = 1;
                state.last_respawn = Some(Instant::now());
                drop(state);
                eprintln!("pill-coalition: worker {} not started: {why}", slot.label);
                continue;
            }
            match inner.launch(slot) {
                Ok(()) => launched.push(slot.clone()),
                Err(err) => {
                    let mut state = slot.lock();
                    state.consecutive_failures = 1;
                    state.last_respawn = Some(Instant::now());
                    drop(state);
                    eprintln!("pill-coalition: worker {} did not start: {err}", slot.label);
                    if err.kind() == io::ErrorKind::Unsupported {
                        halt = Some(format!("launchd cannot take workers ({err})"));
                    }
                }
            }
        }
        // The launches run one after another (each a `launchctl` call or
        // two): the time to come up starts once they are all made.
        let deadline = Instant::now() + inner.config.startup_timeout;
        for slot in launched {
            if inner.wait_ready(&slot, deadline) {
                slot.mark_up();
            } else {
                slot.lock().consecutive_failures = 1;
                eprintln!(
                    "pill-coalition: worker {} did not come up in time",
                    slot.label
                );
                inner.backend.stop(&slot.label);
            }
        }
        if pool.healthy_slots() == 0 {
            pool.shutdown();
            return Err(PoolError::Unavailable(
                "no coalition worker started".to_owned(),
            ));
        }
        Ok(pool)
    }

    /// Spawn a child through the least-loaded healthy worker.
    pub fn spawn(&self, spec: &SpawnSpec) -> Result<SpawnedChild, PoolError> {
        let inner = &self.inner;
        if inner.shut.load(Ordering::Acquire) {
            return Err(PoolError::Unavailable("the pool is shut down".to_owned()));
        }
        inner.heal();
        // Per slot, the generation tried in this call: a restarted worker
        // may be tried again.
        let mut tried: Vec<Option<u64>> = vec![None; inner.slots.len()];
        let mut waited = false;
        let mut last_error: Option<io::Error> = None;
        loop {
            let Some(slot) = inner.pick(&tried) else {
                if !waited {
                    waited = true;
                    if inner.await_healthy() {
                        continue;
                    }
                }
                let why = match last_error {
                    Some(err) => format!("no coalition worker answered: {err}"),
                    None => "no coalition worker is up".to_owned(),
                };
                return Err(PoolError::Unavailable(why));
            };
            let (token, generation) = {
                let state = slot.lock();
                (state.token.clone(), state.generation)
            };
            tried[slot.index] = Some(generation);
            slot.active.fetch_add(1, Ordering::AcqRel);
            let guard = SlotGuard(slot.clone());
            match try_spawn(&slot.socket, &token, spec) {
                Ok(mut child) => {
                    child.guard = Some(guard);
                    return Ok(child);
                }
                Err(Attempt::Transport(err)) => {
                    drop(guard);
                    inner.mark_down(&slot, generation, &err);
                    last_error = Some(err);
                }
                Err(Attempt::Uncertain(err)) => {
                    drop(guard);
                    inner.mark_down(&slot, generation, &err);
                    return Err(PoolError::Uncertain(err));
                }
                Err(other) => return Err(other.into_pool_error()),
            }
        }
    }

    /// Workers in the pool, up or down.
    pub fn size(&self) -> usize {
        self.inner.slots.len()
    }

    /// Workers taking requests.
    pub fn healthy_slots(&self) -> usize {
        self.inner
            .slots
            .iter()
            .filter(|slot| slot.healthy.load(Ordering::Acquire))
            .count()
    }

    /// Live children per worker, in slot order.
    pub fn slot_loads(&self) -> Vec<usize> {
        self.inner
            .slots
            .iter()
            .map(|slot| slot.active.load(Ordering::Acquire))
            .collect()
    }

    /// Restarts that failed in a row, per worker, in slot order.
    pub fn slot_failures(&self) -> Vec<u32> {
        self.inner
            .slots
            .iter()
            .map(|slot| slot.lock().consecutive_failures)
            .collect()
    }

    /// The workers' launchd labels, in slot order.
    pub fn labels(&self) -> Vec<String> {
        self.inner
            .slots
            .iter()
            .map(|slot| slot.label.clone())
            .collect()
    }

    /// The workers' folder.
    pub fn socket_dir(&self) -> &Path {
        &self.inner.dir
    }

    /// The open-file limit workers run with.
    pub fn nofile(&self) -> Option<u64> {
        self.inner.nofile
    }

    /// Mark a worker down as a failed request would, for tests of the
    /// pool's recovery.
    #[doc(hidden)]
    pub fn debug_mark_down(&self, index: usize) {
        let slot = &self.inner.slots[index];
        let generation = slot.lock().generation;
        self.inner
            .mark_down(slot, generation, &io::Error::other("marked down by a test"));
    }

    /// Stop every worker (each ends its children) and remove their files.
    /// Idempotent; `Drop` does it too.
    pub fn shutdown(&self) {
        let inner = &self.inner;
        if inner.shut.swap(true, Ordering::AcqRel) {
            return;
        }
        // A restart in flight stops what it started once it sees the pool
        // is shut; let it finish first.
        let settle = Instant::now() + inner.config.startup_timeout + RESPAWN_SETTLE;
        while inner
            .slots
            .iter()
            .any(|slot| slot.respawning.load(Ordering::Acquire))
            && Instant::now() < settle
        {
            std::thread::sleep(Duration::from_millis(10));
        }
        for slot in &inner.slots {
            slot.healthy.store(false, Ordering::Release);
            let token = slot.lock().token.clone();
            if !token.is_empty() {
                let _ = shutdown_via(&slot.socket, &token);
            }
        }
        for slot in &inner.slots {
            inner.backend.stop(&slot.label);
            let _ = fs::remove_file(&slot.token_path);
            let _ = fs::remove_file(&slot.plist_path);
            if fs::symlink_metadata(&slot.socket)
                .map(|meta| meta.file_type().is_socket())
                .unwrap_or(false)
            {
                let _ = fs::remove_file(&slot.socket);
            }
        }
        let _ = fs::remove_dir(&inner.dir);
    }
}

impl Drop for CoalitionPool {
    fn drop(&mut self) {
        self.shutdown();
    }
}

impl Inner {
    /// Start a slot's worker with a fresh token.
    fn launch(&self, slot: &Slot) -> io::Result<()> {
        let token = proto::generate_token()?;
        if fs::symlink_metadata(&slot.socket)
            .map(|meta| meta.file_type().is_socket())
            .unwrap_or(false)
        {
            fs::remove_file(&slot.socket)?;
        }
        proto::write_token_file(&slot.token_path, &token)?;
        {
            let mut state = slot.lock();
            state.token = token;
            state.generation += 1;
        }
        let own = WorkerArgs {
            socket: slot.socket.clone(),
            token_file: slot.token_path.clone(),
            parent_pid: Some(self.parent_pid),
            nofile: self.nofile,
        };
        let mut args = self.config.worker_args.clone();
        for arg in own.to_args() {
            let arg = arg.into_string().map_err(|arg| {
                io::Error::new(
                    io::ErrorKind::InvalidInput,
                    format!("not UTF-8: {}", arg.to_string_lossy()),
                )
            })?;
            args.push(arg);
        }
        let launch = WorkerLaunch {
            label: slot.label.clone(),
            program: self.config.worker_exe.clone(),
            args,
            env: self.config.env_passthrough.clone(),
            log: self.config.log.clone(),
            nofile: self.nofile,
            plist_path: slot.plist_path.clone(),
        };
        if let Err(err) = self.backend.start(&launch) {
            let _ = fs::remove_file(&slot.token_path);
            return Err(err);
        }
        Ok(())
    }

    /// Wait until the slot's worker answers a ping with its token.
    fn wait_ready(&self, slot: &Slot, deadline: Instant) -> bool {
        let token = slot.lock().token.clone();
        loop {
            if ping_via(&slot.socket, &token).is_ok() {
                return true;
            }
            if Instant::now() >= deadline || self.shut.load(Ordering::Acquire) {
                return false;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    /// The healthy slot with the fewest live children not yet tried in its
    /// current generation; ties go round the slots in turn.
    fn pick(&self, tried: &[Option<u64>]) -> Option<Arc<Slot>> {
        let n = self.slots.len();
        let start = self.cursor.fetch_add(1, Ordering::Relaxed) % n;
        let mut best: Option<(&Arc<Slot>, usize)> = None;
        for k in 0..n {
            let slot = &self.slots[(start + k) % n];
            if !slot.healthy.load(Ordering::Acquire)
                || tried[slot.index] == Some(slot.lock().generation)
            {
                continue;
            }
            let load = slot.active.load(Ordering::Acquire);
            if best.is_none_or(|(_, least)| load < least) {
                best = Some((slot, load));
            }
        }
        best.map(|(slot, _)| slot.clone())
    }

    fn mark_down(self: &Arc<Self>, slot: &Arc<Slot>, generation: u64, err: &io::Error) {
        // The generation check and the change under one lock, so a restart
        // finishing in between is never marked down for its predecessor.
        let was_up = {
            let state = slot.lock();
            if state.generation != generation {
                return;
            }
            slot.healthy.swap(false, Ordering::AcqRel)
        };
        if was_up {
            eprintln!(
                "pill-coalition: worker {} is not answering ({err}); using the others",
                slot.label
            );
        }
        self.respawn_async(slot);
    }

    /// Recover every worker that is down, each at most once per cooldown.
    fn heal(self: &Arc<Self>) {
        for slot in &self.slots {
            if !slot.healthy.load(Ordering::Acquire) {
                self.respawn_async(slot);
            }
        }
    }

    /// With every worker down: recover those it is time for and wait for
    /// any to come up. At once `false` when every one is waiting out its
    /// cooldown, so the caller falls back without a stall. Only a restart
    /// with no failures behind it is waited for: one already failing (in
    /// backoff) is unlikely to come up, and waiting on it would stall every
    /// spawn for a whole startup timeout.
    fn await_healthy(self: &Arc<Self>) -> bool {
        self.heal();
        let deadline = Instant::now() + self.config.startup_timeout + Duration::from_millis(500);
        loop {
            if self
                .slots
                .iter()
                .any(|slot| slot.healthy.load(Ordering::Acquire))
            {
                return true;
            }
            if !self.slots.iter().any(|slot| slot.worth_awaiting()) || Instant::now() >= deadline {
                return false;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    /// Recover a slot's worker in the background, unless one is already at
    /// it, its cooldown (with backoff) has not passed, or the pool is shut.
    fn respawn_async(self: &Arc<Self>, slot: &Arc<Slot>) {
        if self.shut.load(Ordering::Acquire) || slot.healthy.load(Ordering::Acquire) {
            return;
        }
        {
            let mut state = slot.lock();
            let cooldown =
                respawn_backoff(self.config.respawn_cooldown, state.consecutive_failures);
            if state.last_respawn.is_some_and(|at| at.elapsed() < cooldown) {
                return;
            }
            if slot.respawning.swap(true, Ordering::AcqRel) {
                return;
            }
            state.last_respawn = Some(Instant::now());
        }
        let inner = self.clone();
        let slot_for_thread = slot.clone();
        let started = std::thread::Builder::new()
            .name("pill-coalition-respawn".to_owned())
            .spawn(move || inner.respawn(&slot_for_thread));
        if started.is_err() {
            slot.respawning.store(false, Ordering::Release);
        }
    }

    /// Bring a slot back: the worker it has if that one still answers (its
    /// children untouched), else a new one.
    fn respawn(&self, slot: &Slot) {
        if !self.shut.load(Ordering::Acquire) {
            let token = slot.lock().token.clone();
            if !token.is_empty() {
                if let Ok(pong) = ping_via(&slot.socket, &token) {
                    slot.mark_up();
                    eprintln!(
                        "pill-coalition: worker {} answers again ({} children); back in rotation",
                        slot.label, pong.active_children
                    );
                    slot.respawning.store(false, Ordering::Release);
                    return;
                }
            }
            let active = slot.active.load(Ordering::Acquire);
            if active > 0 {
                eprintln!(
                    "pill-coalition: replacing worker {}, which does not answer: its {active} children will be ended",
                    slot.label
                );
            }
        }
        let up = !self.shut.load(Ordering::Acquire)
            && match self.launch(slot) {
                Ok(()) => self.wait_ready(slot, Instant::now() + self.config.startup_timeout),
                Err(err) => {
                    eprintln!(
                        "pill-coalition: worker {} did not restart: {err}",
                        slot.label
                    );
                    false
                }
            };
        if self.shut.load(Ordering::Acquire) {
            self.backend.stop(&slot.label);
        } else if up {
            slot.mark_up();
        } else {
            self.backend.stop(&slot.label);
            // The cooldown runs from the failure, not from the try: a slow
            // failed start (or bootout) must not use up its own cooldown.
            let mut state = slot.lock();
            state.consecutive_failures += 1;
            state.last_respawn = Some(Instant::now());
        }
        slot.respawning.store(false, Ordering::Release);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pcu-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn short_data_folders_keep_their_sockets() {
        let data = Path::new("/var/pill");
        assert_eq!(socket_dir_for(data), Path::new("/var/pill/coalition"));
    }

    #[test]
    fn long_data_folders_move_sockets_to_a_short_private_place() {
        let long = PathBuf::from(format!("/nonexistent/{}", "d".repeat(100)));
        let dir = socket_dir_for(&long);
        assert!(socket_fits(&dir), "{}", dir.display());
        let name = dir.file_name().unwrap().to_string_lossy().into_owned();
        assert!(
            name.starts_with(&format!("pill-co-{}-", proto::euid())),
            "{name}"
        );
        assert_eq!(name.rsplit('-').next().unwrap().len(), 12);
        assert_eq!(socket_dir_for(&long), dir);
        let other = PathBuf::from(format!("/nonexistent/{}", "e".repeat(100)));
        assert_ne!(socket_dir_for(&other), dir);
        // The longest socket of a pool is within the limit.
        assert!(dir.join("w31.sock").as_os_str().len() <= MAX_SOCKET_PATH);
    }

    #[test]
    fn private_folders_refuse_symlinks_and_open_modes() {
        let base = scratch("priv");
        fs::create_dir_all(&base).unwrap();
        let good = base.join("good");
        proto::ensure_private_dir(&good).unwrap();
        let meta = fs::metadata(&good).unwrap();
        assert_eq!(
            std::os::unix::fs::PermissionsExt::mode(&meta.permissions()) & 0o777,
            0o700
        );

        let open = base.join("open");
        fs::create_dir(&open).unwrap();
        fs::set_permissions(&open, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(
            proto::ensure_private_dir(&open).unwrap_err().kind(),
            io::ErrorKind::PermissionDenied
        );

        let link = base.join("link");
        std::os::unix::fs::symlink(&good, &link).unwrap();
        assert_eq!(
            proto::ensure_private_dir(&link).unwrap_err().kind(),
            io::ErrorKind::PermissionDenied
        );

        let file = base.join("file");
        fs::write(&file, b"x").unwrap();
        assert!(proto::ensure_private_dir(&file).is_err());
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn specs_resolve_like_a_command() {
        let mut spec = SpawnSpec::new("prog");
        spec.env_clear()
            .env("A", "1")
            .env("B", "2")
            .env_remove("A")
            .env("C", "3")
            .current_dir("/x")
            .arg("a")
            .args(["b", "c"]);
        let req = spec.to_request("tok");
        assert!(req.env_clear);
        let env: Vec<(OsString, OsString)> = req
            .env
            .iter()
            .map(|(k, v)| (k.to_os(), v.to_os()))
            .collect();
        assert_eq!(
            env,
            vec![("B".into(), "2".into()), ("C".into(), "3".into())]
        );
        assert_eq!(req.cwd, Some(WireOs::Text("/x".into())));
        assert_eq!(req.args.len(), 3);
        assert_eq!(req.token, "tok");

        // Not cleared: this process's environment, with the changes.
        let mut inherit = SpawnSpec::new("prog");
        inherit.env("PILL_COALITION_TEST_ONLY", "yes");
        let env = inherit.resolved_env();
        assert!(env
            .iter()
            .any(|(k, v)| k == "PILL_COALITION_TEST_ONLY" && v == "yes"));
        if let Some(path) = std::env::var_os("PATH") {
            assert!(env.iter().any(|(k, v)| k == "PATH" && *v == path));
        }
        // No folder given: this process's.
        assert_eq!(
            inherit.to_request("t").cwd.map(|c| c.to_os()),
            std::env::current_dir().ok().map(|d| d.into_os_string())
        );
    }

    #[test]
    fn spec_debug_hides_environment_values() {
        let mut spec = SpawnSpec::new("prog");
        spec.env("OPENAI_API_KEY", "sk-very-secret")
            .env_remove("OLD");
        let shown = format!("{spec:?}");
        assert!(!shown.contains("sk-very-secret"), "{shown}");
        assert!(shown.contains("OPENAI_API_KEY=<redacted>"), "{shown}");
        assert!(shown.contains("-OLD"), "{shown}");
    }

    #[test]
    fn restarts_back_off_exponentially_to_five_minutes() {
        let base = Duration::from_secs(10);
        assert_eq!(respawn_backoff(base, 0), base);
        assert_eq!(respawn_backoff(base, 1), base);
        assert_eq!(respawn_backoff(base, 2), Duration::from_secs(20));
        assert_eq!(respawn_backoff(base, 3), Duration::from_secs(40));
        assert_eq!(respawn_backoff(base, 6), Duration::from_secs(300));
        assert_eq!(respawn_backoff(base, 60), MAX_RESPAWN_BACKOFF);
        let small = Duration::from_millis(100);
        assert_eq!(respawn_backoff(small, 6), Duration::from_millis(3200));
        assert_eq!(respawn_backoff(small, 99), Duration::from_millis(3200));
    }

    #[test]
    fn the_open_file_limit_is_read_from_this_process() {
        let mut limit = libc::rlimit {
            rlim_cur: 0,
            rlim_max: 0,
        };
        // SAFETY: an out-parameter for the call.
        assert_eq!(
            unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) },
            0
        );
        let soft: u64 = limit.rlim_cur;
        if soft == libc::RLIM_INFINITY {
            assert_eq!(current_nofile(), None);
        } else {
            assert_eq!(current_nofile(), Some(soft));
        }
    }

    #[test]
    fn errors_say_whether_to_fall_back() {
        assert!(PoolError::Disabled.should_fall_back());
        assert!(PoolError::Unavailable("x".into()).should_fall_back());
        assert!(PoolError::Io(io::Error::other("x")).should_fall_back());
        assert!(!PoolError::Spawn(io::Error::from_raw_os_error(libc::ENOENT)).should_fall_back());
        assert!(!PoolError::Uncertain(io::Error::other("x")).should_fall_back());
    }

    #[test]
    fn spawn_errors_keep_the_os_error() {
        let os = io::Error::from_raw_os_error(libc::ENOENT);
        let back = spawn_error(libc::ENOENT, os.to_string());
        assert_eq!(back.raw_os_error(), Some(libc::ENOENT));
        let custom = spawn_error(libc::EINVAL, "a spawn carries 4 descriptors, not 2".into());
        assert_eq!(custom.kind(), io::ErrorKind::InvalidInput);
        assert!(custom.to_string().contains("4 descriptors"));
    }

    #[test]
    fn a_pool_of_none_is_disabled() {
        let mut config = PoolConfig::new(scratch("none"), "/nonexistent/worker");
        config.size = 0;
        let err = CoalitionPool::start_with_backend(config, Arc::new(crate::DirectBackend::new()))
            .unwrap_err();
        assert!(matches!(err, PoolError::Disabled));
    }

    #[test]
    fn a_pool_whose_workers_never_start_is_unavailable() {
        let data = scratch("dead");
        let mut config = PoolConfig::new(&data, "/nonexistent/worker");
        config.size = 2;
        config.startup_timeout = Duration::from_millis(200);
        let err = CoalitionPool::start_with_backend(config, Arc::new(crate::DirectBackend::new()))
            .unwrap_err();
        assert!(matches!(err, PoolError::Unavailable(_)), "{err:?}");
        assert!(err.should_fall_back());
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn only_errors_refuse_outright_and_cross_version_successes_are_uncertain() {
        let err = |v: u8, errno: i32, message: &str| Response::Err {
            v,
            errno,
            message: message.into(),
        };
        // R4: a request the worker could not read started nothing.
        assert!(refused_outright(&err(PROTOCOL_VERSION, libc::EPROTO, "short")).is_some());
        assert!(refused_outright(&err(PROTOCOL_VERSION, libc::EPROTONOSUPPORT, "v")).is_some());
        assert!(refused_outright(&err(PROTOCOL_VERSION, libc::EACCES, UNAUTHORIZED)).is_some());
        // A program that cannot be run is the spawn's own answer.
        assert!(refused_outright(&err(PROTOCOL_VERSION, libc::EACCES, "denied")).is_none());
        assert!(refused_outright(&err(PROTOCOL_VERSION, libc::ENOENT, "gone")).is_none());
        // R3: an error of another protocol is refused; its successes are not.
        assert!(refused_outright(&err(0, libc::ENOENT, "old")).is_some());
        assert!(cross_version(&err(0, libc::ENOENT, "old")).is_none());
        let old_ok = Response::Ok { v: 0, pid: 7 };
        let old_pong = Response::Pong {
            v: 2,
            pid: 7,
            active_children: 1,
        };
        for success in [&old_ok, &old_pong] {
            assert!(refused_outright(success).is_none(), "{success:?}");
            assert!(cross_version(success).is_some(), "{success:?}");
        }
        assert!(cross_version(&Response::ok(7)).is_none());
        assert!(cross_version(&Response::pong(7, 0)).is_none());
    }

    #[test]
    fn decoded_statuses_are_exit_codes_and_signals() {
        // A raw wait status: code in the second byte, signal in the low bits.
        assert_eq!(decode_status((42i32 << 8).to_ne_bytes()).code(), Some(42));
        assert_eq!(
            decode_status(libc::SIGKILL.to_ne_bytes()).signal(),
            Some(libc::SIGKILL)
        );
    }
}
