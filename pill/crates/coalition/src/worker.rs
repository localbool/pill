//! The worker: one thread, no runtime. It listens on its socket, spawns
//! the children it is asked for with the descriptors it is handed, reports
//! each one's wait status on its exit pipe, and when its parent (the node)
//! goes, it is told to stop, or it gets `SIGTERM` or `SIGINT`, it ends its
//! children and exits.
//!
//! A child that ends is reported without being reaped (`waitid` with
//! `WNOWAIT`): it stays a zombie, its pid still its own, until the node
//! closes its end of the exit pipe (it does once it has read the status, or
//! drops the child), and only then is it reaped. So, as with a child of the
//! node's own under Tokio, a pid the node has not yet seen exit is never
//! anyone else's.
//!
//! - macOS: one `kqueue` for the socket, the parent's exit
//!   (`EVFILT_PROC`/`NOTE_EXIT`), `SIGCHLD`, `SIGTERM` and `SIGINT`
//!   (`EVFILT_SIGNAL`, the signals blocked so they only queue there), and
//!   each reported child's exit pipe closing (`EVFILT_WRITE`, `EV_EOF`).
//! - Elsewhere: `poll` on the socket, a self-pipe the signal handlers
//!   write to, and the reported children's exit pipes (`POLLERR` once the
//!   reader is gone), waking at least every 250 ms to check on the parent.
//!
//! `SIGPIPE` is ignored, so a node that dropped a child's exit pipe never
//! takes the worker down with it. The worker sets its own signal mask
//! exactly (those three on macOS, none elsewhere) and `SIGCHLD` back to its
//! default, whatever it inherited. Children get a clean signal state: std's
//! spawn keeps the parent's mask (since Rust 1.66), so each child resets
//! `SIGPIPE` and `SIGCHLD` to their defaults and empties its mask itself,
//! between fork and exec, with the worker's own signals held off around
//! the fork.
//!
//! With `--nofile N` the worker sets its open-file limit to N (within its
//! hard limit) before it starts any child, so children get the node's
//! limit rather than launchd's default of 256.

use std::collections::HashMap;
use std::ffi::OsString;
use std::fs;
use std::io;
use std::os::fd::{AsRawFd, OwnedFd, RawFd};
use std::os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::proto::{
    self, Request, Response, SpawnRequest, PROTOCOL_VERSION, SPAWN_FDS, UNAUTHORIZED,
};

/// How long one connection may take in all: reading its request, the spawn,
/// and its answer. Longer than the pool's own bound on a request, so the
/// pool always gives up first.
pub const CONNECTION_DEADLINE: Duration = Duration::from_secs(12);
/// The most connections served per wakeup, so a flood of them cannot hold
/// off reaping and the parent's and signals' checks.
const MAX_ACCEPTS_PER_TICK: usize = 32;
/// macOS's `OPEN_MAX`: the most `setrlimit` takes for open files there when
/// a larger number is refused.
const OPEN_MAX_FALLBACK: u64 = 10240;
/// How long children get between `SIGTERM` and `SIGKILL` when the worker
/// stops.
const STOP_GRACE: Duration = Duration::from_millis(1000);
/// How long the worker waits for children it has sent `SIGKILL` to.
const KILL_GRACE: Duration = Duration::from_millis(1000);

/// A worker's command line: `--socket PATH --token-file PATH
/// [--parent-pid PID] [--nofile N]`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WorkerArgs {
    pub socket: PathBuf,
    /// A file holding the token, which the worker reads and removes, so the
    /// token is never on a command line.
    pub token_file: PathBuf,
    /// The node: when it exits, the worker stops.
    pub parent_pid: Option<i32>,
    /// The open-file limit (soft) for the worker and so its children.
    pub nofile: Option<u64>,
}

impl WorkerArgs {
    pub fn parse<I: IntoIterator<Item = OsString>>(args: I) -> Result<Self, String> {
        let mut socket = None;
        let mut token_file = None;
        let mut parent_pid = None;
        let mut nofile = None;
        let mut args = args.into_iter();
        while let Some(flag) = args.next() {
            let flag = flag.to_string_lossy().into_owned();
            let mut value = || args.next().ok_or_else(|| format!("{flag} needs a value"));
            match flag.as_str() {
                "--socket" => socket = Some(PathBuf::from(value()?)),
                "--token-file" => token_file = Some(PathBuf::from(value()?)),
                "--parent-pid" => {
                    let raw = value()?;
                    let pid = raw
                        .to_str()
                        .and_then(|s| s.parse::<i32>().ok())
                        .filter(|pid| *pid > 0)
                        .ok_or_else(|| {
                            format!("--parent-pid: not a pid: {}", raw.to_string_lossy())
                        })?;
                    parent_pid = Some(pid);
                }
                "--nofile" => {
                    let raw = value()?;
                    let n = raw
                        .to_str()
                        .and_then(|s| s.parse::<u64>().ok())
                        .filter(|n| *n > 0)
                        .ok_or_else(|| {
                            format!("--nofile: not a limit: {}", raw.to_string_lossy())
                        })?;
                    nofile = Some(n);
                }
                other => return Err(format!("unknown argument {other:?}")),
            }
        }
        Ok(WorkerArgs {
            socket: socket.ok_or("--socket is required")?,
            token_file: token_file.ok_or("--token-file is required")?,
            parent_pid,
            nofile,
        })
    }

    pub fn to_args(&self) -> Vec<OsString> {
        let mut out = vec![
            OsString::from("--socket"),
            self.socket.clone().into_os_string(),
            OsString::from("--token-file"),
            self.token_file.clone().into_os_string(),
        ];
        if let Some(pid) = self.parent_pid {
            out.push(OsString::from("--parent-pid"));
            out.push(OsString::from(pid.to_string()));
        }
        if let Some(n) = self.nofile {
            out.push(OsString::from("--nofile"));
            out.push(OsString::from(n.to_string()));
        }
        out
    }
}

/// Run a worker from its arguments (the program's name left out) and
/// return its exit code: 0 when it stopped as asked, 1 on an error, 2 on
/// bad arguments.
pub fn run_worker_from_args<I: IntoIterator<Item = OsString>>(args: I) -> i32 {
    match WorkerArgs::parse(args) {
        Err(err) => {
            eprintln!("pill-coalition-worker: {err}");
            2
        }
        Ok(args) => match run_worker(&args) {
            Ok(()) => 0,
            Err(err) => {
                eprintln!("pill-coalition-worker: {err}");
                1
            }
        },
    }
}

/// Run a worker until it is stopped. Call it before any other thread
/// starts (before a Tokio runtime, in a binary that is also the node): it
/// sets the process's signal mask and dispositions.
pub fn run_worker(args: &WorkerArgs) -> io::Result<()> {
    set_worker_signals()?;
    if let Some(n) = args.nofile {
        set_nofile(n);
    }
    // Signals first, so no child's exit can come before the worker listens
    // for it.
    let mut events = Events::new(args.parent_pid)?;
    let token = proto::take_token_file(&args.token_file)?;
    let (listener, identity) = bind_listener(&args.socket)?;
    events.watch_listener(listener.as_raw_fd())?;
    let mut worker = Worker {
        listener,
        token,
        events,
        children: HashMap::new(),
        reported: HashMap::new(),
        accept_errors: AcceptErrors::default(),
    };
    let result = worker.serve();
    worker.stop_children();
    remove_own_socket(&args.socket, identity);
    result
}

/// The signals the worker handles itself: blocked on macOS (they queue on
/// the kqueue), caught elsewhere.
const WORKER_SIGNALS: [libc::c_int; 3] = [libc::SIGCHLD, libc::SIGTERM, libc::SIGINT];

fn sigset(signals: &[libc::c_int]) -> libc::sigset_t {
    // SAFETY: a sigset built with the libc calls for it.
    unsafe {
        let mut set: libc::sigset_t = std::mem::zeroed();
        libc::sigemptyset(&mut set);
        for &sig in signals {
            libc::sigaddset(&mut set, sig);
        }
        set
    }
}

fn set_mask(how: libc::c_int, set: &libc::sigset_t) -> io::Result<libc::sigset_t> {
    let mut old = sigset(&[]);
    // SAFETY: valid sets for the call; the worker is single-threaded.
    if unsafe { libc::sigprocmask(how, set, &mut old) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(old)
}

/// `SIGPIPE` ignored, `SIGCHLD` at its default (an inherited `SIG_IGN`
/// would reap children before their status could be read), and the mask
/// exactly what this worker needs, dropping whatever it inherited.
fn set_worker_signals() -> io::Result<()> {
    // SAFETY: plain disposition changes at startup, before any thread.
    unsafe {
        libc::signal(libc::SIGPIPE, libc::SIG_IGN);
        libc::signal(libc::SIGCHLD, libc::SIG_DFL);
        // Blocked (macOS) or caught (elsewhere) from here on; never ignored.
        libc::signal(libc::SIGTERM, libc::SIG_DFL);
        libc::signal(libc::SIGINT, libc::SIG_DFL);
    }
    #[cfg(target_os = "macos")]
    let mask = sigset(&WORKER_SIGNALS);
    #[cfg(not(target_os = "macos"))]
    let mask = sigset(&[]);
    set_mask(libc::SIG_SETMASK, &mask).map(|_| ())
}

/// Set the soft open-file limit to `want`, within the hard limit. Best
/// effort: a refusal is logged and the limit left as it was.
fn set_nofile(want: u64) {
    let mut limit = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    // SAFETY: an out-parameter for the call.
    if unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) } != 0 {
        eprintln!(
            "pill-coalition-worker: getrlimit(RLIMIT_NOFILE): {}",
            io::Error::last_os_error()
        );
        return;
    }
    // rlim_t is u64 on every target this builds for (macOS, 64-bit Linux).
    let target: libc::rlim_t = want.min(limit.rlim_max);
    if target == limit.rlim_cur {
        return;
    }
    let try_set = |cur: libc::rlim_t| {
        let wanted = libc::rlimit {
            rlim_cur: cur,
            rlim_max: limit.rlim_max,
        };
        // SAFETY: a valid limit for the call.
        if unsafe { libc::setrlimit(libc::RLIMIT_NOFILE, &wanted) } == 0 {
            Ok(())
        } else {
            Err(io::Error::last_os_error())
        }
    };
    match try_set(target) {
        Ok(()) => {}
        // macOS refuses more than OPEN_MAX unless the kernel allows it.
        Err(err) if err.raw_os_error() == Some(libc::EINVAL) && target > OPEN_MAX_FALLBACK => {
            if let Err(err) = try_set(OPEN_MAX_FALLBACK) {
                eprintln!(
                    "pill-coalition-worker: setrlimit(RLIMIT_NOFILE, {OPEN_MAX_FALLBACK}): {err}"
                );
            }
        }
        Err(err) => eprintln!("pill-coalition-worker: setrlimit(RLIMIT_NOFILE, {target}): {err}"),
    }
}

/// Bind the socket in its private folder (an old socket there is replaced),
/// `0600`, non-blocking; with the socket file's device and inode, so the
/// worker only ever removes its own.
fn bind_listener(socket: &Path) -> io::Result<(UnixListener, (u64, u64))> {
    let dir = socket
        .parent()
        .ok_or_else(|| io::Error::other("the socket has no folder"))?;
    proto::check_private_dir(dir)?;
    match fs::symlink_metadata(socket) {
        Ok(meta) if meta.file_type().is_socket() => fs::remove_file(socket)?,
        Ok(_) => {
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                format!(
                    "{}: something other than a socket is there",
                    socket.display()
                ),
            ))
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => {}
        Err(err) => return Err(err),
    }
    // A tight mask for the bind, so the socket is never open to anyone else,
    // not even for a moment.
    // SAFETY: umask only swaps the process's mask.
    let old = unsafe { libc::umask(0o077) };
    let bound = UnixListener::bind(socket);
    // SAFETY: as above.
    unsafe { libc::umask(old) };
    let listener = bound?;
    fs::set_permissions(socket, fs::Permissions::from_mode(0o600))?;
    listener.set_nonblocking(true)?;
    proto::set_cloexec(listener.as_raw_fd())?;
    let meta = fs::symlink_metadata(socket)?;
    Ok((listener, (meta.dev(), meta.ino())))
}

/// Remove the socket if it is still the one this worker bound: a worker
/// started in its place since has its own there.
fn remove_own_socket(socket: &Path, identity: (u64, u64)) {
    if fs::symlink_metadata(socket)
        .map(|meta| (meta.dev(), meta.ino()) == identity)
        .unwrap_or(false)
    {
        let _ = fs::remove_file(socket);
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Event {
    Accept,
    Child,
    ParentGone,
    Stop,
    /// The node closed its end of this exit pipe: its child may be reaped.
    Released(RawFd),
}

enum Flow {
    Go,
    Stop,
}

struct Live {
    /// The group to signal: the child's own, when it was started as a
    /// group leader.
    pgid: Option<i32>,
    exit_w: OwnedFd,
    /// `waitid` last said it is no child of this worker's ([`OnEchild::Away`]):
    /// said once in the log as it went, cleared once it is seen again.
    away: bool,
}

/// What an `ECHILD` from `waitid` means for a child this worker still
/// tracks (one it started and has not reaped).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum OnEchild {
    /// Lost: nothing else reaps here (`SIGCHLD` is at its default, never
    /// `SIG_IGN`), so its status is gone with whoever took it. Its exit pipe
    /// closes, and the node reads EOF.
    Lost,
    /// Away for now: on macOS a debugger attaching (`PT_ATTACH`,
    /// `PT_ATTACHEXC`: `lldb -p`) reparents the child to itself, and
    /// `waitid` here says `ECHILD` until XNU hands it back, which it always
    /// does, on detach or at its exit (a traced child's zombie goes back to
    /// its original parent rather than being reaped by the tracer). Its pid
    /// stays reserved meanwhile, so it stays tracked (exit pipe open, the
    /// node none the wiser) and is looked at again on the next wakeup.
    Away,
}

/// macOS's debuggers reparent; elsewhere (Linux's `ptrace` leaves the
/// child to its parent's `waitid`) an `ECHILD` is a real loss. Chosen with
/// `cfg!`, so both paths build, and are tested, on every target.
const ON_ECHILD: OnEchild = if cfg!(target_os = "macos") {
    OnEchild::Away
} else {
    OnEchild::Lost
};

/// Whether a child's status, once reported, waits for the node to close
/// its exit pipe before the child is reaped.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Reap {
    /// Serving: hold the pid until the node is done with it.
    Held,
    /// Stopping: reap at once; the worker is going, and its zombies with it.
    Now,
}

struct Worker {
    listener: UnixListener,
    token: String,
    events: Events,
    /// Running children.
    children: HashMap<i32, Live>,
    /// Children that have ended and been reported, not yet reaped: each
    /// one's exit pipe, until the node closes its end.
    reported: HashMap<i32, OwnedFd>,
    accept_errors: AcceptErrors,
}

/// At most how often a run of failing accepts is said, after its first.
const ACCEPT_ERROR_EVERY: Duration = Duration::from_secs(30);

/// A run of failing accepts (out of descriptors, and the like), said once
/// at its start, then at most once an [`ACCEPT_ERROR_EVERY`] with how many
/// were not said in between: a listener that stays readable fails about a
/// hundred times a second, into a log file nothing else bounds while the
/// worker runs. An accept that works ends the run.
#[derive(Debug, Default)]
struct AcceptErrors {
    /// When the run was last said; none: no run.
    said_at: Option<Instant>,
    /// Failures since then, not said.
    unsaid: u64,
}

impl AcceptErrors {
    /// One more failure, at `now`: `Some(unsaid)` when it is to be said,
    /// with how many before it were not.
    fn failed(&mut self, now: Instant) -> Option<u64> {
        match self.said_at {
            Some(at) if now.saturating_duration_since(at) < ACCEPT_ERROR_EVERY => {
                self.unsaid += 1;
                None
            }
            _ => {
                self.said_at = Some(now);
                Some(std::mem::take(&mut self.unsaid))
            }
        }
    }

    /// An accept worked: the run is over. How many of it were not said.
    fn worked(&mut self) -> u64 {
        self.said_at = None;
        std::mem::take(&mut self.unsaid)
    }
}

impl Worker {
    fn serve(&mut self) -> io::Result<()> {
        loop {
            let ready = self.events.wait()?;
            // Report first: a status reported early never hurts, and a stop
            // below reaps anyway.
            if ready.contains(&Event::Child) {
                self.reap(Reap::Held);
            }
            for event in &ready {
                if let Event::Released(fd) = *event {
                    self.release(fd);
                }
            }
            if ready
                .iter()
                .any(|e| matches!(e, Event::ParentGone | Event::Stop))
            {
                return Ok(());
            }
            if ready.contains(&Event::Accept) {
                if let Flow::Stop = self.accept_all() {
                    return Ok(());
                }
            }
        }
    }

    fn accept_all(&mut self) -> Flow {
        for _ in 0..MAX_ACCEPTS_PER_TICK {
            match self.listener.accept() {
                Ok((stream, _)) => {
                    let unsaid = self.accept_errors.worked();
                    if unsaid > 0 {
                        eprintln!(
                            "pill-coalition-worker: accept works again ({unsaid} more failures not shown)"
                        );
                    }
                    if let Flow::Stop = self.handle(stream) {
                        return Flow::Stop;
                    }
                }
                Err(err) if err.kind() == io::ErrorKind::WouldBlock => return Flow::Go,
                Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
                Err(err) => {
                    // Out of descriptors and the like: back off a little
                    // rather than spin on a listener that stays readable.
                    match self.accept_errors.failed(Instant::now()) {
                        Some(0) => eprintln!("pill-coalition-worker: accept: {err}"),
                        Some(unsaid) => eprintln!(
                            "pill-coalition-worker: accept: {err} ({unsaid} more since last shown)"
                        ),
                        None => {}
                    }
                    std::thread::sleep(Duration::from_millis(10));
                    return Flow::Go;
                }
            }
        }
        // More are waiting: the listener stays readable, so the next wakeup
        // comes at once, after the other events have had their turn.
        Flow::Go
    }

    fn handle(&mut self, stream: UnixStream) -> Flow {
        let deadline = Instant::now() + CONNECTION_DEADLINE;
        if proto::prepare_stream(&stream).is_err() || proto::verify_peer_uid(&stream).is_err() {
            return Flow::Go;
        }
        let answer = |response: &Response| {
            let _ = proto::write_response(&stream, response, deadline);
        };
        let (request, fds) = match proto::read_request(&stream, deadline) {
            Ok(Some(got)) => got,
            // A peer that only checked the socket takes connections.
            Ok(None) => return Flow::Go,
            // Whatever went wrong reading it (a bad or oversized frame, a
            // timeout, descriptors over the limit), nothing was started:
            // `EPROTO` tells the node it may spawn elsewhere.
            Err(err) => {
                answer(&Response::err(libc::EPROTO, err.to_string()));
                return Flow::Go;
            }
        };
        if !proto::token_eq(request.token(), &self.token) {
            drop(fds);
            answer(&Response::err(libc::EACCES, UNAUTHORIZED));
            return Flow::Go;
        }
        if request.version() != PROTOCOL_VERSION {
            drop(fds);
            answer(&Response::err(
                libc::EPROTONOSUPPORT,
                format!(
                    "protocol {} is not this worker's ({PROTOCOL_VERSION})",
                    request.version()
                ),
            ));
            return Flow::Go;
        }
        // SAFETY: takes nothing and cannot fail.
        let own_pid = unsafe { libc::getpid() };
        match request {
            Request::Spawn(req) => {
                let response = match self.spawn(&req, fds) {
                    Ok(pid) => Response::ok(pid),
                    Err(err) => Response::from_error(&err),
                };
                answer(&response);
                Flow::Go
            }
            Request::Ping(_) => {
                drop(fds);
                self.reap(Reap::Held);
                answer(&Response::pong(own_pid, self.children.len()));
                Flow::Go
            }
            Request::Shutdown(_) => {
                drop(fds);
                answer(&Response::ok(own_pid));
                Flow::Stop
            }
        }
    }

    fn spawn(&mut self, req: &SpawnRequest, fds: Vec<OwnedFd>) -> io::Result<i32> {
        if fds.len() != SPAWN_FDS {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("a spawn carries {SPAWN_FDS} descriptors, not {}", fds.len()),
            ));
        }
        if req.exe.is_empty() {
            return Err(io::Error::from_raw_os_error(libc::EINVAL));
        }
        let mut fds = fds.into_iter();
        let (Some(stdin), Some(stdout), Some(stderr), Some(exit_w)) =
            (fds.next(), fds.next(), fds.next(), fds.next())
        else {
            return Err(io::Error::from_raw_os_error(libc::EINVAL));
        };
        let mut command = Command::new(req.exe.to_os());
        command.args(req.args.iter().map(|a| a.to_os()));
        if let Some(cwd) = &req.cwd {
            command.current_dir(cwd.to_os());
        }
        if req.env_clear {
            command.env_clear();
        }
        for key in &req.env_remove {
            command.env_remove(key.to_os());
        }
        for (key, value) in &req.env {
            command.env(key.to_os(), value.to_os());
        }
        if let Some(group) = req.process_group {
            command.process_group(group);
        }
        command
            .stdin(Stdio::from(stdin))
            .stdout(Stdio::from(stdout))
            .stderr(Stdio::from(stderr));
        // std keeps the parent's signal mask in the child, and SIG_IGN
        // survives exec: give the child the clean state a shell would.
        let empty = sigset(&[]);
        // SAFETY: only async-signal-safe calls (signal, sigprocmask) between
        // fork and exec, on a sigset made before the fork.
        unsafe {
            command.pre_exec(move || {
                libc::signal(libc::SIGPIPE, libc::SIG_DFL);
                libc::signal(libc::SIGCHLD, libc::SIG_DFL);
                libc::signal(libc::SIGTERM, libc::SIG_DFL);
                libc::signal(libc::SIGINT, libc::SIG_DFL);
                if libc::sigprocmask(libc::SIG_SETMASK, &empty, std::ptr::null_mut()) != 0 {
                    return Err(io::Error::last_os_error());
                }
                Ok(())
            });
        }
        // Hold the worker's own signals off across the fork, so the child
        // never runs the worker's handlers (which would write to the
        // worker's self-pipe) before it has reset them; whatever arrives
        // meanwhile is delivered once the mask is back.
        let held = set_mask(libc::SIG_BLOCK, &sigset(&WORKER_SIGNALS))?;
        let spawned = command.spawn();
        // Restoring a mask this process just read back cannot fail.
        let _ = set_mask(libc::SIG_SETMASK, &held);
        // The command holds the worker's copies of the child's stdio: close
        // them now, so the node sees EOF when the child closes its ends.
        drop(command);
        // On an error `exit_w` closes here, and the node's read of it ends.
        let child = spawned?;
        let pid = child.id() as i32;
        // Dropping a std Child neither waits for nor signals it; the worker
        // watches for and reaps its own children itself.
        drop(child);
        self.children.insert(
            pid,
            Live {
                pgid: (req.process_group == Some(0)).then_some(pid),
                exit_w,
                away: false,
            },
        );
        Ok(pid)
    }

    /// Report every child that has ended. Held, each stays unreaped (its
    /// pid reserved) until the node closes its exit pipe; one whose pipe
    /// the node already closed, or that cannot be watched, is reaped now.
    /// One that is away ([`OnEchild::Away`]) stays tracked as it is, with
    /// either: shutting down, it is signalled with the rest and waited for
    /// within the same bounded graces.
    fn reap(&mut self, reap: Reap) {
        let ended = take_ended(&mut self.children, child_state, ON_ECHILD, |line| {
            eprintln!("pill-coalition-worker: {line}");
        });
        for (pid, live, status) in ended {
            let events = &mut self.events;
            if let Some(exit_w) = settle(pid, live, status, reap, |fd| events.watch_release(fd)) {
                self.reported.insert(pid, exit_w);
            }
        }
    }

    /// The node closed this exit pipe: reap its child, freeing the pid.
    fn release(&mut self, fd: RawFd) {
        let found = self
            .reported
            .iter()
            .find(|(_, exit_w)| exit_w.as_raw_fd() == fd)
            .map(|(&pid, _)| pid);
        if let Some(pid) = found {
            reap_pid(pid);
            if let Some(exit_w) = self.reported.remove(&pid) {
                self.events.unwatch_release(exit_w.as_raw_fd());
            }
        }
    }

    /// Reap every reported child, whether or not the node is done with it.
    fn release_all(&mut self) {
        for (pid, exit_w) in std::mem::take(&mut self.reported) {
            reap_pid(pid);
            self.events.unwatch_release(exit_w.as_raw_fd());
        }
    }

    fn signal_children(&self, signal: libc::c_int) {
        for (pid, live) in &self.children {
            // SAFETY: plain signals to processes this worker started and has
            // not reaped, so their pids (and groups) are still theirs; one
            // away under a debugger too (its pid stays reserved until XNU
            // hands it back here to be reaped).
            unsafe {
                if let Some(pgid) = live.pgid {
                    libc::kill(-pgid, signal);
                }
                libc::kill(*pid, signal);
            }
        }
    }

    /// The process groups this worker's live children lead.
    fn groups(&self) -> Vec<i32> {
        self.children
            .values()
            .filter_map(|live| live.pgid)
            .collect()
    }

    fn reap_until(&mut self, deadline: Instant) {
        loop {
            self.reap(Reap::Now);
            if self.children.is_empty() || Instant::now() >= deadline {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    /// `SIGTERM` every child (its group too), wait a moment, `SIGKILL` the
    /// rest (and every group signalled, even one whose leader has since
    /// gone, so members that ignore `SIGTERM` do not outlive it), and reap
    /// them all.
    ///
    /// The moment lasts while any child is unreaped or any group signalled
    /// still has members: a group's other processes (an agent's shells,
    /// flushing their state) get the whole grace even when their leader
    /// leaves at once.
    fn stop_children(&mut self) {
        self.release_all();
        self.reap(Reap::Now);
        if self.children.is_empty() {
            return;
        }
        let groups = self.groups();
        self.signal_children(libc::SIGTERM);
        let deadline = Instant::now() + STOP_GRACE;
        loop {
            self.reap(Reap::Now);
            let settled =
                self.children.is_empty() && !groups.iter().any(|&pgid| process_exists(-pgid));
            if settled || Instant::now() >= deadline {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        for pgid in groups {
            // SAFETY: a plain signal. A group's id stays its own while any
            // member lives; with none left this finds nothing (ESRCH).
            unsafe { libc::kill(-pgid, libc::SIGKILL) };
        }
        if self.children.is_empty() {
            return;
        }
        self.signal_children(libc::SIGKILL);
        self.reap_until(Instant::now() + KILL_GRACE);
        // Any left could not be reaped (stuck in the kernel, or away under a
        // debugger that has not let go yet: XNU hands it to launchd once this
        // worker is gone); their exit pipes close as the worker exits, and
        // the node reads EOF.
    }
}

/// Report a raw wait status: four bytes in native order; whether they all
/// went. A node that has gone or dropped its end is no matter (`SIGPIPE`
/// is ignored, `EPIPE` dropped).
fn write_status(fd: RawFd, status: libc::c_int) -> bool {
    let bytes = status.to_ne_bytes();
    let mut sent = 0;
    while sent < bytes.len() {
        // SAFETY: the slice is valid for its length.
        let n = unsafe { libc::write(fd, bytes[sent..].as_ptr().cast(), bytes.len() - sent) };
        if n > 0 {
            sent += n as usize;
            continue;
        }
        if n < 0 && io::Error::last_os_error().kind() == io::ErrorKind::Interrupted {
            continue;
        }
        return false;
    }
    true
}

/// Take every tracked child that has ended (with its status) or is lost
/// (`None`: [`OnEchild::Lost`]) out of `children`, as `state_of` (in the
/// worker, [`child_state`]) sees each. One still running stays, and so does
/// one away ([`OnEchild::Away`]): kept with its exit pipe open, said in the
/// log once as it goes and once as it comes back, not on every wakeup
/// between (a debugger can stay attached for hours).
fn take_ended(
    children: &mut HashMap<i32, Live>,
    mut state_of: impl FnMut(i32) -> ChildState,
    on_echild: OnEchild,
    mut say: impl FnMut(String),
) -> Vec<(i32, Live, Option<libc::c_int>)> {
    let mut ended = Vec::new();
    for (&pid, live) in children.iter_mut() {
        let status = match state_of(pid) {
            ChildState::Gone if on_echild == OnEchild::Away => {
                if !live.away {
                    live.away = true;
                    say(format!(
                        "child {pid} is away (ECHILD: a debugger attached?); still tracked, its pid reserved, until it is handed back"
                    ));
                }
                continue;
            }
            ChildState::Gone => None,
            ChildState::Running => {
                if std::mem::take(&mut live.away) {
                    say(format!("child {pid} is back"));
                }
                continue;
            }
            ChildState::Ended(status) => {
                if std::mem::take(&mut live.away) {
                    say(format!("child {pid} is back, and has ended"));
                }
                Some(status)
            }
        };
        ended.push((pid, status));
    }
    ended
        .into_iter()
        .filter_map(|(pid, status)| children.remove(&pid).map(|live| (pid, live, status)))
        .collect()
}

/// Hand an ended child's status to the node on its exit pipe. Held
/// (`watch` takes the pipe, to say when the node closes its end), the
/// child stays unreaped and its pipe comes back to be kept; otherwise, or
/// should that fail, it is reaped now. A lost child (`None`) is neither:
/// its pipe closes here, and the node reads EOF.
fn settle(
    pid: i32,
    live: Live,
    status: Option<libc::c_int>,
    reap: Reap,
    watch: impl FnOnce(RawFd) -> io::Result<()>,
) -> Option<OwnedFd> {
    let status = status?;
    let fd = live.exit_w.as_raw_fd();
    let hold = reap == Reap::Held
        && write_status(fd, status)
        && match watch(fd) {
            Ok(()) => true,
            Err(err) => {
                // Its pid is freed at once: a caller of `id()` that has not
                // read the status may name another process.
                eprintln!(
                    "pill-coalition-worker: cannot watch the exit pipe of child {pid} ({err}); reaping it now"
                );
                false
            }
        };
    if hold {
        return Some(live.exit_w);
    }
    if reap == Reap::Now {
        write_status(fd, status);
    }
    reap_pid(pid);
    None
}

/// A child of this worker, as `waitid` sees it without reaping it.
#[derive(Debug, PartialEq, Eq)]
enum ChildState {
    Running,
    /// Ended, not yet reaped: its raw wait status.
    Ended(libc::c_int),
    /// No child of this worker by that pid (`ECHILD`): lost, or on macOS
    /// away under a debugger for now ([`OnEchild`]).
    Gone,
}

// `si_code` values for a child that ended, the same on Linux and macOS
// (the libc crate has them for Linux only).
const CLD_EXITED: libc::c_int = 1;
const CLD_KILLED: libc::c_int = 2;
const CLD_DUMPED: libc::c_int = 3;

/// Whether this worker's child `pid` has ended, and its status, leaving it
/// unreaped (`WNOWAIT`), so its pid stays its own.
///
/// Only an exit, a kill or a core dump is an end. Darwin's `waitid` also
/// reports a child that is merely stopped (`CLD_STOPPED`, and the like)
/// even though only `WEXITED` was asked for (golang/go#19314), every time
/// it is asked: such a child is still running, and is looked at again on
/// the next wakeup.
fn child_state(pid: i32) -> ChildState {
    loop {
        // SAFETY: plain data; zeroed so a child still running reads as
        // `si_pid == 0` wherever the kernel leaves it untouched.
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        // SAFETY: `info` is a valid out-parameter.
        let r = unsafe {
            libc::waitid(
                libc::P_PID,
                pid as libc::id_t,
                &mut info,
                libc::WEXITED | libc::WNOHANG | libc::WNOWAIT,
            )
        };
        if r == 0 {
            // SAFETY: filled in by waitid (or left zeroed).
            let (got, code, status) = unsafe { (info.si_pid(), info.si_code, info.si_status()) };
            if got == 0 {
                return ChildState::Running;
            }
            return match raw_status(code, status) {
                Some(raw) => ChildState::Ended(raw),
                None => ChildState::Running,
            };
        }
        match io::Error::last_os_error().raw_os_error() {
            Some(libc::EINTR) => continue,
            Some(libc::ECHILD) => return ChildState::Gone,
            // Anything else (it cannot be EINVAL with these flags): look
            // again on the next wakeup.
            _ => return ChildState::Running,
        }
    }
}

/// A raw wait status, as `waitpid` gives it, from `waitid`'s `si_code` and
/// `si_status`; none for a child that has not ended (stopped, trapped or
/// continued: `WEXITED` alone asks for none of them, yet Darwin reports a
/// stopped child all the same).
fn raw_status(code: libc::c_int, status: libc::c_int) -> Option<libc::c_int> {
    match code {
        CLD_EXITED => Some((status & 0xff) << 8),
        CLD_KILLED => Some(status & 0x7f),
        CLD_DUMPED => Some((status & 0x7f) | 0x80),
        _ => None,
    }
}

/// Reap an ended child, freeing its pid. It has ended, so this never
/// blocks; `WNOHANG` all the same. One that was not reaped after all (it
/// had not ended) is said in the worker's log: its pid stays taken.
fn reap_pid(pid: i32) {
    loop {
        let mut status: libc::c_int = 0;
        // SAFETY: `status` is a valid out-parameter.
        let r = unsafe { libc::waitpid(pid, &mut status, libc::WNOHANG) };
        if r < 0 && io::Error::last_os_error().kind() == io::ErrorKind::Interrupted {
            continue;
        }
        if r == 0 {
            eprintln!("pill-coalition-worker: child {pid} was to be reaped but has not ended; left unreaped");
        }
        return;
    }
}

// ---------------------------------------------------------------------------
// Events: kqueue on macOS
// ---------------------------------------------------------------------------

#[cfg(target_os = "macos")]
struct Events {
    kq: OwnedFd,
    parent_gone: bool,
}

#[cfg(target_os = "macos")]
impl Events {
    fn kevent(ident: usize, filter: i16, fflags: u32) -> libc::kevent {
        libc::kevent {
            ident,
            filter,
            flags: libc::EV_ADD | libc::EV_ENABLE,
            fflags,
            data: 0,
            udata: std::ptr::null_mut(),
        }
    }

    fn register(&self, change: &libc::kevent) -> io::Result<()> {
        loop {
            // SAFETY: one change, no events back.
            let r = unsafe {
                libc::kevent(
                    self.kq.as_raw_fd(),
                    change,
                    1,
                    std::ptr::null_mut(),
                    0,
                    std::ptr::null(),
                )
            };
            if r >= 0 {
                return Ok(());
            }
            let err = io::Error::last_os_error();
            if err.kind() != io::ErrorKind::Interrupted {
                return Err(err);
            }
        }
    }

    fn new(parent_pid: Option<i32>) -> io::Result<Self> {
        use std::os::fd::FromRawFd;
        // The signals only queue on the kqueue: blocked (exactly these, by
        // `set_worker_signals`, again here so `Events` stands alone), never
        // delivered. SIGCHLD keeps its default disposition.
        set_mask(libc::SIG_BLOCK, &sigset(&WORKER_SIGNALS))?;
        // SAFETY: kqueue makes a new descriptor or fails.
        let raw = unsafe { libc::kqueue() };
        if raw < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: the descriptor is new and ours alone.
        let kq = unsafe { OwnedFd::from_raw_fd(raw) };
        proto::set_cloexec(kq.as_raw_fd())?;
        let mut events = Events {
            kq,
            parent_gone: false,
        };
        for sig in WORKER_SIGNALS {
            events.register(&Self::kevent(sig as usize, libc::EVFILT_SIGNAL, 0))?;
        }
        if let Some(parent) = parent_pid {
            match events.register(&Self::kevent(
                parent as usize,
                libc::EVFILT_PROC,
                libc::NOTE_EXIT,
            )) {
                Ok(()) => {}
                Err(err) if err.raw_os_error() == Some(libc::ESRCH) => events.parent_gone = true,
                Err(err) => return Err(err),
            }
            // It may have gone between the start and the registration.
            if !events.parent_gone && !process_exists(parent) {
                events.parent_gone = true;
            }
        }
        Ok(events)
    }

    fn watch_listener(&mut self, fd: RawFd) -> io::Result<()> {
        self.register(&Self::kevent(fd as usize, libc::EVFILT_READ, 0))
    }

    /// Watch a reported child's exit pipe for the node closing its end
    /// (`EV_EOF`). Edge-triggered (`EV_CLEAR`): the pipe has room to write
    /// all along, and only its changes should wake the worker.
    fn watch_release(&mut self, fd: RawFd) -> io::Result<()> {
        let mut change = Self::kevent(fd as usize, libc::EVFILT_WRITE, 0);
        change.flags |= libc::EV_CLEAR;
        self.register(&change)
    }

    /// Nothing to undo: closing the descriptor drops its filter.
    fn unwatch_release(&mut self, _fd: RawFd) {}

    fn wait(&mut self) -> io::Result<Vec<Event>> {
        if self.parent_gone {
            return Ok(vec![Event::ParentGone]);
        }
        // SAFETY: kevent is plain data.
        let mut out: [libc::kevent; 16] = unsafe { std::mem::zeroed() };
        // SAFETY: no changes; `out` has room for its length.
        let n = unsafe {
            libc::kevent(
                self.kq.as_raw_fd(),
                std::ptr::null(),
                0,
                out.as_mut_ptr(),
                out.len() as libc::c_int,
                std::ptr::null(),
            )
        };
        if n < 0 {
            let err = io::Error::last_os_error();
            if err.kind() == io::ErrorKind::Interrupted {
                return Ok(Vec::new());
            }
            return Err(err);
        }
        let mut ready = Vec::new();
        for ev in &out[..n as usize] {
            let event = match ev.filter {
                libc::EVFILT_READ => Event::Accept,
                libc::EVFILT_WRITE if ev.flags & libc::EV_EOF != 0 => {
                    Event::Released(ev.ident as RawFd)
                }
                // Room to write, as ever: the reader is still there.
                libc::EVFILT_WRITE => continue,
                libc::EVFILT_PROC => Event::ParentGone,
                libc::EVFILT_SIGNAL if ev.ident == libc::SIGCHLD as usize => Event::Child,
                libc::EVFILT_SIGNAL => Event::Stop,
                _ => continue,
            };
            if !ready.contains(&event) {
                ready.push(event);
            }
        }
        Ok(ready)
    }
}

// ---------------------------------------------------------------------------
// Events: poll and a self-pipe elsewhere
// ---------------------------------------------------------------------------

#[cfg(not(target_os = "macos"))]
static SIGNAL_PIPE: std::sync::atomic::AtomicI32 = std::sync::atomic::AtomicI32::new(-1);

#[cfg(not(target_os = "macos"))]
extern "C" fn on_signal(signal: libc::c_int) {
    let saved = errno::get();
    let fd = SIGNAL_PIPE.load(std::sync::atomic::Ordering::Relaxed);
    if fd >= 0 {
        let byte = signal as u8;
        // SAFETY: write is async-signal-safe; the pipe is non-blocking, so a
        // full one (signals already pending) drops this byte harmlessly.
        unsafe { libc::write(fd, (&byte as *const u8).cast(), 1) };
    }
    // The interrupted code never sees this handler's errno.
    errno::set(saved);
}

/// The calling thread's errno, for the signal handler to put back.
#[cfg(any(target_os = "linux", target_os = "android"))]
mod errno {
    #[cfg(target_os = "linux")]
    fn location() -> *mut libc::c_int {
        // SAFETY: returns this thread's errno slot.
        unsafe { libc::__errno_location() }
    }

    #[cfg(target_os = "android")]
    fn location() -> *mut libc::c_int {
        // SAFETY: returns this thread's errno slot.
        unsafe { libc::__errno() }
    }

    pub(super) fn get() -> libc::c_int {
        // SAFETY: the slot is this thread's and always valid.
        unsafe { *location() }
    }

    pub(super) fn set(value: libc::c_int) {
        // SAFETY: as above.
        unsafe { *location() = value }
    }
}

#[cfg(not(any(target_os = "linux", target_os = "android", target_os = "macos")))]
mod errno {
    pub(super) fn get() -> libc::c_int {
        0
    }

    pub(super) fn set(_value: libc::c_int) {}
}

#[cfg(not(target_os = "macos"))]
struct Events {
    listener: RawFd,
    /// Reported children's exit pipes, watched for their reader going.
    released: Vec<RawFd>,
    signals: std::fs::File,
    _signals_w: std::fs::File,
    parent: Option<i32>,
    /// The parent is this process's own: its leaving shows as a new ppid,
    /// which (unlike a pid) is never reused.
    direct: bool,
}

#[cfg(not(target_os = "macos"))]
impl Events {
    const PARENT_CHECK: libc::c_int = 250;

    fn new(parent_pid: Option<i32>) -> io::Result<Self> {
        let (r, w) = proto::pipe_cloexec()?;
        for fd in [r.as_raw_fd(), w.as_raw_fd()] {
            // SAFETY: flags of descriptors this function holds.
            unsafe {
                let flags = libc::fcntl(fd, libc::F_GETFL);
                if flags < 0 || libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) < 0 {
                    return Err(io::Error::last_os_error());
                }
            }
        }
        SIGNAL_PIPE.store(w.as_raw_fd(), std::sync::atomic::Ordering::Relaxed);
        let handler = on_signal as extern "C" fn(libc::c_int);
        for (signal, extra) in [
            (libc::SIGCHLD, libc::SA_NOCLDSTOP),
            (libc::SIGTERM, 0),
            (libc::SIGINT, 0),
        ] {
            // SAFETY: a handler that only writes to a pipe, installed with a
            // zeroed (then emptied) mask.
            unsafe {
                let mut action: libc::sigaction = std::mem::zeroed();
                action.sa_sigaction = handler as *const () as libc::sighandler_t;
                action.sa_flags = libc::SA_RESTART | extra;
                libc::sigemptyset(&mut action.sa_mask);
                if libc::sigaction(signal, &action, std::ptr::null_mut()) != 0 {
                    return Err(io::Error::last_os_error());
                }
            }
        }
        // SAFETY: takes nothing and cannot fail.
        let direct = parent_pid.is_some_and(|parent| (unsafe { libc::getppid() }) == parent);
        Ok(Events {
            listener: -1,
            released: Vec::new(),
            signals: r,
            _signals_w: w,
            parent: parent_pid,
            direct,
        })
    }

    fn watch_listener(&mut self, fd: RawFd) -> io::Result<()> {
        self.listener = fd;
        Ok(())
    }

    /// Watch a reported child's exit pipe for the node closing its end:
    /// polled for no events, so only `POLLERR`/`POLLHUP` (the reader gone)
    /// come back, never the room to write it always has.
    fn watch_release(&mut self, fd: RawFd) -> io::Result<()> {
        if !self.released.contains(&fd) {
            self.released.push(fd);
        }
        Ok(())
    }

    fn unwatch_release(&mut self, fd: RawFd) {
        self.released.retain(|&watched| watched != fd);
    }

    fn parent_gone(&self) -> bool {
        match self.parent {
            None => false,
            // SAFETY: takes nothing and cannot fail.
            Some(parent) if self.direct => (unsafe { libc::getppid() }) != parent,
            Some(parent) => !process_exists(parent),
        }
    }

    fn wait(&mut self) -> io::Result<Vec<Event>> {
        use std::io::Read;
        if self.parent_gone() {
            return Ok(vec![Event::ParentGone]);
        }
        let mut fds = vec![
            libc::pollfd {
                fd: self.listener,
                events: libc::POLLIN,
                revents: 0,
            },
            libc::pollfd {
                fd: self.signals.as_raw_fd(),
                events: libc::POLLIN,
                revents: 0,
            },
        ];
        fds.extend(self.released.iter().map(|&fd| libc::pollfd {
            fd,
            events: 0,
            revents: 0,
        }));
        // SAFETY: `fds` holds as many pollfds as said.
        let n = unsafe {
            libc::poll(
                fds.as_mut_ptr(),
                fds.len() as libc::nfds_t,
                Self::PARENT_CHECK,
            )
        };
        if n < 0 {
            let err = io::Error::last_os_error();
            if err.kind() == io::ErrorKind::Interrupted {
                return Ok(Vec::new());
            }
            return Err(err);
        }
        let mut ready = Vec::new();
        if fds[1].revents != 0 {
            let mut buf = [0u8; 64];
            loop {
                match self.signals.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        for &sig in &buf[..n] {
                            let event = if libc::c_int::from(sig) == libc::SIGCHLD {
                                Event::Child
                            } else {
                                Event::Stop
                            };
                            if !ready.contains(&event) {
                                ready.push(event);
                            }
                        }
                    }
                    Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
        }
        if fds[0].revents != 0 {
            ready.push(Event::Accept);
        }
        for pfd in &fds[2..] {
            if pfd.revents & (libc::POLLERR | libc::POLLHUP | libc::POLLNVAL) != 0 {
                ready.push(Event::Released(pfd.fd));
            }
        }
        Ok(ready)
    }
}

#[cfg(not(target_os = "macos"))]
impl Drop for Events {
    fn drop(&mut self) {
        // The pipe closes with this: the handlers must not write to a
        // descriptor number that may be reused.
        SIGNAL_PIPE.store(-1, std::sync::atomic::Ordering::Relaxed);
    }
}

/// Whether a process of this pid exists (`kill(pid, 0)`; `EPERM` means it
/// does, as someone else's).
fn process_exists(pid: i32) -> bool {
    // SAFETY: signal 0 only checks.
    let r = unsafe { libc::kill(pid, 0) };
    r == 0 || io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_run_of_failing_accepts_is_said_at_its_start_then_at_most_every_interval() {
        let mut errors = AcceptErrors::default();
        let start = Instant::now();
        assert_eq!(errors.failed(start), Some(0), "the first is said at once");
        // A hundred a second for under the interval: none said.
        for i in 1..=100u64 {
            assert_eq!(errors.failed(start + Duration::from_millis(10 * i)), None);
        }
        assert_eq!(
            errors.failed(start + ACCEPT_ERROR_EVERY - Duration::from_millis(1)),
            None
        );
        // Past it: said, with how many were not.
        assert_eq!(errors.failed(start + ACCEPT_ERROR_EVERY), Some(101));
        assert_eq!(
            errors.failed(start + ACCEPT_ERROR_EVERY + Duration::from_secs(1)),
            None
        );
        // An accept that works ends the run, and says what went unsaid.
        assert_eq!(errors.worked(), 1);
        assert_eq!(errors.worked(), 0);
        // A new run is said at once.
        let later = start + ACCEPT_ERROR_EVERY + Duration::from_secs(2);
        assert_eq!(errors.failed(later), Some(0));
    }

    #[test]
    fn args_round_trip() {
        let args = WorkerArgs {
            socket: "/s/w0.sock".into(),
            token_file: "/s/w0.token".into(),
            parent_pid: Some(42),
            nofile: Some(4096),
        };
        assert_eq!(WorkerArgs::parse(args.to_args()).unwrap(), args);
        let none = WorkerArgs {
            parent_pid: None,
            nofile: None,
            ..args
        };
        assert_eq!(WorkerArgs::parse(none.to_args()).unwrap(), none);
    }

    #[test]
    fn args_refuse_what_is_wrong() {
        let parse = |a: &[&str]| WorkerArgs::parse(a.iter().map(OsString::from));
        assert!(parse(&["--socket", "/s"]).is_err());
        assert!(parse(&["--token-file", "/t"]).is_err());
        assert!(parse(&["--socket", "/s", "--token-file", "/t", "--parent-pid", "0"]).is_err());
        assert!(parse(&["--socket", "/s", "--token-file", "/t", "--parent-pid", "x"]).is_err());
        assert!(parse(&["--socket", "/s", "--token-file", "/t", "--bogus"]).is_err());
        assert!(parse(&["--socket"]).is_err());
        assert!(parse(&["--socket", "/s", "--token-file", "/t", "--nofile", "0"]).is_err());
        assert!(parse(&["--socket", "/s", "--token-file", "/t", "--nofile", "-1"]).is_err());
        assert_eq!(run_worker_from_args(["--nope"].map(OsString::from)), 2);
    }

    /// Wait for `pid` to end, unreaped: its raw status as `waitid` gives it.
    fn ended(pid: i32) -> libc::c_int {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            match child_state(pid) {
                ChildState::Ended(status) => return status,
                ChildState::Running => {
                    assert!(Instant::now() < deadline, "{pid} never ended");
                    std::thread::sleep(Duration::from_millis(10));
                }
                ChildState::Gone => panic!("{pid} is no child"),
            }
        }
    }

    /// The status read without reaping is the one `waitpid` then reaps, the
    /// child stays a zombie (its pid its own) until it is reaped, and a pid
    /// that is no child's is gone.
    #[test]
    fn a_child_is_reported_unreaped_with_the_status_waitpid_gives() {
        use std::os::unix::process::ExitStatusExt;
        for script in ["exit 3", "exit 255", "kill -9 $$", "kill -TERM $$", "true"] {
            let child = Command::new("/bin/sh")
                .args(["-c", script])
                .spawn()
                .unwrap();
            let pid = child.id() as i32;
            drop(child);
            let first = ended(pid);
            // Asked again: still there, still the same.
            assert_eq!(child_state(pid), ChildState::Ended(first), "{script}");
            assert!(process_exists(pid), "{script}: reaped by a look");
            let mut raw: libc::c_int = 0;
            // SAFETY: a valid out-parameter; the child has ended.
            assert_eq!(unsafe { libc::waitpid(pid, &mut raw, 0) }, pid);
            assert_eq!(first, raw, "{script}");
            assert_eq!(child_state(pid), ChildState::Gone, "{script}");
            let status = std::process::ExitStatus::from_raw(first);
            match script {
                "exit 3" => assert_eq!(status.code(), Some(3)),
                "exit 255" => assert_eq!(status.code(), Some(255)),
                "kill -9 $$" => assert_eq!(status.signal(), Some(libc::SIGKILL)),
                "kill -TERM $$" => assert_eq!(status.signal(), Some(libc::SIGTERM)),
                _ => assert!(status.success()),
            }
        }
        let mut running = Command::new("sleep").arg("30").spawn().unwrap();
        assert_eq!(child_state(running.id() as i32), ChildState::Running);
        running.kill().unwrap();
        running.wait().unwrap();
    }

    #[test]
    fn raw_statuses_are_waitpids() {
        use std::os::unix::process::ExitStatusExt;
        let status =
            |code, value| std::process::ExitStatus::from_raw(raw_status(code, value).unwrap());
        assert_eq!(status(CLD_EXITED, 0).code(), Some(0));
        assert_eq!(status(CLD_EXITED, 42).code(), Some(42));
        assert_eq!(
            status(CLD_KILLED, libc::SIGKILL).signal(),
            Some(libc::SIGKILL)
        );
        assert!(!status(CLD_KILLED, libc::SIGKILL).core_dumped());
        let dumped = status(CLD_DUMPED, libc::SIGABRT);
        assert_eq!(dumped.signal(), Some(libc::SIGABRT));
        assert!(dumped.core_dumped());
        // Not ends: stopped (5), trapped (4), continued (6), on both Linux
        // and macOS.
        for code in [4, 5, 6] {
            assert_eq!(raw_status(code, libc::SIGSTOP), None, "si_code {code}");
        }
    }

    /// P1-1: a stopped child is still running, however often it is looked
    /// at (Darwin's `waitid(WEXITED)` reports it as `CLD_STOPPED`); once
    /// killed, it has ended with that signal, and is reaped cleanly.
    #[test]
    fn a_stopped_child_is_still_running() {
        use std::os::unix::process::ExitStatusExt;
        /// Kills the stopped child should the test fail before it does, so
        /// no stopped orphan outlives the test holding its output open.
        struct KillOnDrop(i32);
        impl Drop for KillOnDrop {
            fn drop(&mut self) {
                // SAFETY: a plain signal to this test's own, unreaped child.
                unsafe { libc::kill(self.0, libc::SIGKILL) };
            }
        }
        let child = Command::new("sleep").arg("30").spawn().unwrap();
        let pid = child.id() as i32;
        // Dropped unwaited: this test waits for it itself.
        drop(child);
        let guard = KillOnDrop(pid);
        // SAFETY: a plain signal to this test's own child.
        assert_eq!(unsafe { libc::kill(pid, libc::SIGSTOP) }, 0);
        // Let the stop land before looking.
        std::thread::sleep(Duration::from_millis(100));
        assert_eq!(child_state(pid), ChildState::Running);
        assert_eq!(child_state(pid), ChildState::Running, "asked again");
        assert!(process_exists(pid));
        // SAFETY: as above.
        assert_eq!(unsafe { libc::kill(pid, libc::SIGKILL) }, 0);
        // Killed: the guard must not signal the pid once it is reaped.
        std::mem::forget(guard);
        let deadline = Instant::now() + Duration::from_secs(5);
        let raw = loop {
            match child_state(pid) {
                ChildState::Ended(raw) => break raw,
                ChildState::Running if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(10))
                }
                other => panic!("never ended after SIGKILL: {other:?}"),
            }
        };
        assert_eq!(
            std::process::ExitStatus::from_raw(raw).signal(),
            Some(libc::SIGKILL)
        );
        reap_pid(pid);
        assert_eq!(child_state(pid), ChildState::Gone);
    }

    /// A tracked child's state, with the node's end of its exit pipe
    /// (non-blocking, so an open pipe with nothing in it reads `WouldBlock`
    /// and a closed one EOF).
    fn tracked() -> (Live, std::fs::File) {
        let (r, w) = proto::pipe_cloexec().unwrap();
        // SAFETY: flags of a descriptor this function holds.
        unsafe {
            let flags = libc::fcntl(r.as_raw_fd(), libc::F_GETFL);
            assert!(flags >= 0);
            assert_eq!(
                libc::fcntl(r.as_raw_fd(), libc::F_SETFL, flags | libc::O_NONBLOCK),
                0
            );
        }
        let live = Live {
            pgid: None,
            exit_w: OwnedFd::from(w),
            away: false,
        };
        (live, r)
    }

    /// What the node's end of an exit pipe holds now: the bytes there, and
    /// whether the worker's end is closed (EOF after them).
    fn exit_pipe(r: &mut std::fs::File) -> (Vec<u8>, bool) {
        use std::io::Read;
        let mut got = Vec::new();
        let mut buf = [0u8; 16];
        loop {
            match r.read(&mut buf) {
                Ok(0) => return (got, true),
                Ok(n) => got.extend_from_slice(&buf[..n]),
                Err(err) if err.kind() == io::ErrorKind::WouldBlock => return (got, false),
                Err(err) if err.kind() == io::ErrorKind::Interrupted => {}
                Err(err) => panic!("reading the exit pipe: {err}"),
            }
        }
    }

    const AWAY_PID: i32 = 4242;

    /// P2-A (macOS: a debugger attached, so `waitid` says `ECHILD`): away,
    /// a child stays tracked with its exit pipe open (the node sees no EOF,
    /// so neither kills its group nor forgets its pid); it is said once per
    /// time it goes away, however many wakeups pass meanwhile; and seen
    /// again, it is cleared, and once ended handed over like any other.
    #[test]
    fn an_away_child_stays_tracked_with_its_pipe_open_and_is_said_once_per_absence() {
        let (live, mut exit_r) = tracked();
        let mut children = HashMap::from([(AWAY_PID, live)]);
        let mut said = Vec::new();
        let mut look = |children: &mut HashMap<i32, Live>, state: fn() -> ChildState| {
            take_ended(
                children,
                |_| state(),
                OnEchild::Away,
                |line| said.push(line),
            )
        };
        for _ in 0..50 {
            assert!(look(&mut children, || ChildState::Gone).is_empty());
            assert!(children[&AWAY_PID].away);
            assert_eq!(exit_pipe(&mut exit_r), (vec![], false), "pipe kept open");
        }
        // Handed back (the debugger detached): running again, said once.
        assert!(look(&mut children, || ChildState::Running).is_empty());
        assert!(look(&mut children, || ChildState::Running).is_empty());
        assert!(!children[&AWAY_PID].away);
        // Away a second time: a second absence, said again, once.
        for _ in 0..50 {
            assert!(look(&mut children, || ChildState::Gone).is_empty());
        }
        // Handed back at its exit: ended, out of `children` with its status.
        let ended = look(&mut children, || ChildState::Ended(7 << 8));
        assert!(children.is_empty());
        let Ok([(pid, live, status)]) = <[_; 1]>::try_from(ended) else {
            panic!("one child, ended");
        };
        assert_eq!((pid, status), (AWAY_PID, Some(7 << 8)));
        assert!(!live.away);
        assert_eq!(
            said,
            [
                format!(
                    "child {AWAY_PID} is away (ECHILD: a debugger attached?); still tracked, its pid reserved, until it is handed back"
                ),
                format!("child {AWAY_PID} is back"),
                format!(
                    "child {AWAY_PID} is away (ECHILD: a debugger attached?); still tracked, its pid reserved, until it is handed back"
                ),
                format!("child {AWAY_PID} is back, and has ended"),
            ]
        );
        // Still open: only `settle` writes to or closes it.
        assert_eq!(exit_pipe(&mut exit_r), (vec![], false));
    }

    /// Where `ECHILD` means lost (everywhere but macOS), the child is taken
    /// out with no status, silently, and its exit pipe closes: the node
    /// reads EOF, a lost status.
    #[test]
    fn a_lost_child_is_dropped_and_its_pipe_closed() {
        let (live, mut exit_r) = tracked();
        let mut children = HashMap::from([(AWAY_PID, live)]);
        let mut said = Vec::new();
        let ended = take_ended(
            &mut children,
            |_| ChildState::Gone,
            OnEchild::Lost,
            |line| said.push(line),
        );
        assert!(children.is_empty());
        assert!(said.is_empty());
        let Ok([(pid, live, status)]) = <[_; 1]>::try_from(ended) else {
            panic!("one child, ended");
        };
        assert_eq!((pid, status), (AWAY_PID, None));
        let watch = |_: RawFd| -> io::Result<()> { panic!("lost: nothing to watch") };
        assert!(settle(pid, live, status, Reap::Held, watch).is_none());
        assert_eq!(exit_pipe(&mut exit_r), (vec![], true));
    }

    #[test]
    fn echild_means_away_on_macos_only() {
        let want = if cfg!(target_os = "macos") {
            OnEchild::Away
        } else {
            OnEchild::Lost
        };
        assert_eq!(ON_ECHILD, want);
    }

    /// A real child, away for a few wakeups then handed back as it exits,
    /// is reported and reaped as any other: held (status on its pipe, pid
    /// reserved until the node is done, then reaped) or, shutting down,
    /// reported and reaped at once.
    #[test]
    fn an_away_child_handed_back_is_reported_and_reaped_normally() {
        use std::os::unix::process::ExitStatusExt;
        for reap in [Reap::Held, Reap::Now] {
            let child = Command::new("/bin/sh")
                .args(["-c", "exit 7"])
                .spawn()
                .unwrap();
            let pid = child.id() as i32;
            drop(child);
            let (live, mut exit_r) = tracked();
            let mut children = HashMap::from([(pid, live)]);
            let mut said = Vec::new();
            let mut looks = 0;
            let deadline = Instant::now() + Duration::from_secs(5);
            let ended = loop {
                looks += 1;
                let state = |pid| {
                    if looks <= 3 {
                        ChildState::Gone
                    } else {
                        child_state(pid)
                    }
                };
                let ended =
                    take_ended(&mut children, state, OnEchild::Away, |line| said.push(line));
                if !ended.is_empty() {
                    break ended;
                }
                assert!(Instant::now() < deadline, "{pid} never ended");
                assert!(children.contains_key(&pid), "kept while away or running");
                std::thread::sleep(Duration::from_millis(10));
            };
            assert!(
                said[0].starts_with(&format!("child {pid} is away")),
                "{said:?}"
            );
            assert_eq!(
                said.iter().filter(|line| line.contains("is away")).count(),
                1
            );
            assert!(said
                .last()
                .unwrap()
                .starts_with(&format!("child {pid} is back")));
            let Ok([(got, live, status)]) = <[_; 1]>::try_from(ended) else {
                panic!("one child, ended");
            };
            assert_eq!(got, pid);
            let mut watched = None;
            let kept = settle(pid, live, status, reap, |fd| {
                watched = Some(fd);
                Ok(())
            });
            let (bytes, closed) = exit_pipe(&mut exit_r);
            let raw = libc::c_int::from_ne_bytes(bytes.as_slice().try_into().unwrap());
            assert_eq!(std::process::ExitStatus::from_raw(raw).code(), Some(7));
            match reap {
                Reap::Held => {
                    let exit_w = kept.expect("held");
                    assert_eq!(watched, Some(exit_w.as_raw_fd()));
                    assert!(!closed);
                    // Still a zombie, its pid reserved, until released.
                    assert_eq!(child_state(pid), ChildState::Ended(raw));
                    reap_pid(pid);
                    drop(exit_w);
                    assert_eq!(exit_pipe(&mut exit_r), (vec![], true));
                }
                Reap::Now => {
                    assert!(kept.is_none());
                    assert_eq!(watched, None);
                    assert!(closed);
                }
            }
            assert_eq!(child_state(pid), ChildState::Gone);
        }
    }

    #[test]
    fn a_process_that_is_gone_does_not_exist() {
        assert!(process_exists(std::process::id() as i32));
        let mut child = Command::new("true").spawn().unwrap();
        let pid = child.id() as i32;
        child.wait().unwrap();
        assert!(!process_exists(pid));
    }
}
