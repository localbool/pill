//! The shim itself: it owns one child, records what the child writes into
//! the ring, and answers clients on its socket until it is released (or,
//! with the child gone and nobody attached, its linger runs out).
//!
//! Threads, all plain `std`: one reader per output stream (or the PTY's
//! master), one that waits for the child, the accept loop, and for each
//! connection one that reads its requests and, once it attaches, one that
//! streams the ring to it. A slow client only slows its own stream: the
//! ring is read by each client at its own pace, and one that falls behind
//! what the ring still holds is told exactly what it lost.
//!
//! What differs by system is in [`sys`]: on Unix a socket in an owner-only
//! folder, `openpty` and process groups (`server/unix.rs`); on Windows a
//! named pipe per user and socket path, ConPTY and a kill-on-close Job
//! (`server/windows.rs`). The protocol, the ring and every request's answer
//! are the same code on both.

use std::ffi::OsString;
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use crate::proto::{metadata_path, now_ms, EventKind, Message, Request, Status};
use crate::ring::Ring;

#[cfg(unix)]
#[path = "server/unix.rs"]
mod sys;
#[cfg(windows)]
#[path = "server/windows.rs"]
mod sys;

#[cfg(unix)]
pub use sys::{ensure_private_dir, peer_uid};

/// The ring's size unless said: 1 MiB.
pub const DEFAULT_RING_BYTES: usize = 1 << 20;
/// How long a shim whose child has ended waits, with nobody attached, for
/// someone to read the end before it goes by itself: 10 minutes.
pub const DEFAULT_LINGER: Duration = Duration::from_secs(600);
/// How long a shim that is going waits for its answers still under way. A
/// client that asks nothing, or does not read, never holds it longer.
const ANSWER_WAIT: Duration = Duration::from_secs(5);

#[derive(Clone, Debug)]
pub struct Options {
    pub socket: PathBuf,
    pub ring_bytes: usize,
    /// A terminal of `(cols, rows)` instead of pipes.
    pub pty: Option<(u16, u16)>,
    pub cmd: Vec<OsString>,
    pub tag: String,
    pub linger: Duration,
}

/// A shim with its socket bound and its child started, not yet serving.
pub struct Prepared {
    listener: sys::Listener,
    shared: Arc<Shared>,
    linger: Duration,
}

impl Prepared {
    pub fn child_pid(&self) -> i32 {
        self.shared.pid
    }
}

struct Shared {
    state: Mutex<State>,
    changed: Condvar,
    /// The child's standard input, or the PTY's master (ConPTY's input).
    input: Mutex<Option<File>>,
    /// What only one system has: a PTY's master; a pseudo-console and a Job.
    sys: sys::Sys,
    pid: i32,
    shim_pid: i32,
    cmd: Vec<String>,
    tag: String,
    pty: bool,
    started_at_ms: u64,
    /// The socket's path (on Windows the marker file that stands for it).
    socket: PathBuf,
}

struct State {
    ring: Ring,
    exit: Option<(Option<i32>, Option<i32>)>,
    readers_open: usize,
    attached: usize,
    /// Connections taken whose first request is not answered yet, and later
    /// requests being answered ([`Answering`]): the process does not end
    /// under one.
    answering: usize,
    /// Since when nobody has been attached (or the child ended).
    quiet_since: Instant,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn status(&self) -> Status {
        let st = self.lock();
        Status {
            pid: self.pid,
            shim_pid: self.shim_pid,
            running: st.exit.is_none(),
            exit_code: st.exit.and_then(|e| e.0),
            exit_signal: st.exit.and_then(|e| e.1),
            last_seq: st.ring.last_seq(),
            oldest_seq: st.ring.oldest_seq(),
            cmd: self.cmd.clone(),
            tag: self.tag.clone(),
            pty: self.pty,
            started_at_ms: self.started_at_ms,
            attached: st.attached,
        }
    }

    fn cleanup(&self) {
        let _ = std::fs::remove_file(&self.socket);
        let _ = std::fs::remove_file(metadata_path(&self.socket));
    }
}

/// An answer owed to a client: counted from here until it is dropped, once
/// the answer is written.
struct Answering(Arc<Shared>);

impl Answering {
    fn new(shared: &Arc<Shared>) -> Answering {
        shared.lock().answering += 1;
        Answering(shared.clone())
    }
}

impl Drop for Answering {
    fn drop(&mut self) {
        self.0.lock().answering -= 1;
        self.0.changed.notify_all();
    }
}

fn other(msg: impl Into<String>) -> io::Error {
    io::Error::other(msg.into())
}

/// A connection to a client: read from one thread, written from others.
pub(crate) trait Conn: Read + Write + Send + Sized + 'static {
    fn try_clone(&self) -> io::Result<Self>;
    /// Ends the connection both ways.
    fn shutdown(&self);
    /// Whether the client at the other end may use this shim: this user
    /// alone; else why not, said to it before it is dropped.
    fn admit(&self) -> Result<(), String>;
}

/// Bind the socket, start the child, write the metadata.
pub fn prepare(opts: Options) -> io::Result<Prepared> {
    if opts.cmd.is_empty() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "no command to run"));
    }
    let socket = if opts.socket.is_absolute() { opts.socket.clone() } else { std::env::current_dir()?.join(&opts.socket) };
    sys::prepare(opts, socket)
}

fn read_into(shared: Arc<Shared>, mut src: File, kind: EventKind) {
    let mut buf = vec![0u8; 16 * 1024];
    loop {
        match src.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                let mut st = shared.lock();
                // After the exit nothing more is recorded: the exit is the
                // last event (a process the child left may still write).
                if st.exit.is_none() {
                    st.ring.push(kind, buf[..n].to_vec(), now_ms(), None, None);
                    drop(st);
                    shared.changed.notify_all();
                }
            }
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            // A PTY's master says EIO once the child and its terminal are
            // gone; a pipe whose writers all closed says it is broken.
            Err(_) => break,
        }
    }
    let mut st = shared.lock();
    st.readers_open = st.readers_open.saturating_sub(1);
    drop(st);
    shared.changed.notify_all();
}

/// The child ended with `code` or by `signal`: what it wrote before that is
/// read first, for a moment at most (a process it left behind may hold its
/// output open for ever), then the exit is the ring's last event.
fn record_exit(shared: &Shared, code: Option<i32>, signal: Option<i32>) {
    let deadline = Instant::now() + Duration::from_secs(1);
    let mut st = shared.lock();
    while st.readers_open > 0 {
        let now = Instant::now();
        if now >= deadline {
            break;
        }
        st = shared.changed.wait_timeout(st, deadline - now).unwrap_or_else(std::sync::PoisonError::into_inner).0;
    }
    st.ring.push(EventKind::Exit, Vec::new(), now_ms(), code, signal);
    st.exit = Some((code, signal));
    st.quiet_since = Instant::now();
    drop(st);
    shared.changed.notify_all();
}

/// The listener, shared with the connections: a release closes it before it
/// answers, so once a client is told `ok` nothing new can connect, however
/// long the process then takes to end. Whoever takes it takes the socket's
/// files away too, and nobody after does: another shim may be bound at that
/// path by then. `releasing` is set before the lock is taken, and the accept
/// loop stops accepting once set, so a release waits at most for the accept
/// in flight (neither platform's mutex is fair).
struct Listening {
    listener: Mutex<Option<sys::Listener>>,
    releasing: AtomicBool,
}

impl Listening {
    fn held(&self) -> MutexGuard<'_, Option<sys::Listener>> {
        self.listener.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Closes the listener, so no client connects from here on, and takes
    /// the socket's files away. Only the first call does, and says so; one
    /// beside it returns once that is done, and touches nothing.
    fn close(&self, shared: &Shared) -> bool {
        self.releasing.store(true, Ordering::Release);
        // Held until the files are gone.
        let mut held = self.held();
        let Some(listener) = held.take() else { return false };
        drop(listener);
        shared.cleanup();
        true
    }
}

/// Serve clients until released, or until the child has ended and nobody
/// was attached for the linger. Exits the process, and nothing else does:
/// it waits for the answers owed ([`Answering`]) to be written, a release's
/// `ok` among them, for [`ANSWER_WAIT`] at most. A client not answered by
/// then, or whose request was not read yet, reads an end of file.
pub fn serve(prepared: Prepared) -> ! {
    let Prepared { listener, shared, linger } = prepared;
    let listening = Arc::new(Listening { listener: Mutex::new(Some(listener)), releasing: AtomicBool::new(false) });
    // Since when it would go by itself but for an answer still owed.
    let mut going: Option<Instant> = None;
    loop {
        if listening.releasing.load(Ordering::Acquire) {
            // Released: the connection releasing it counts as answering from
            // before `releasing` is set until its `ok` is written. The
            // listener's lock is not taken again, so it can close it. The
            // socket's path is not touched from here: once `ok` is read,
            // another shim may be bound there.
            let st = shared.lock();
            drop(shared.changed.wait_timeout_while(st, ANSWER_WAIT, |st| st.answering > 0));
            std::process::exit(0);
        }
        let accepted = match listening.held().as_ref() {
            Some(open) => sys::accept(open, Duration::from_millis(200)),
            None => Vec::new(),
        };
        for stream in accepted {
            let (first, listening) = (Answering::new(&shared), listening.clone());
            std::thread::spawn(move || connection(stream, listening, first));
        }
        // The socket (on Windows its marker) was taken away (the node's
        // folder removed): nothing can reach this shim again.
        let unreachable = std::fs::symlink_metadata(&shared.socket).is_err();
        let st = shared.lock();
        if listening.releasing.load(Ordering::Acquire) {
            // The release took the socket away, and ends the shim above.
            continue;
        }
        let lingered = st.attached == 0 && st.quiet_since.elapsed() >= linger;
        if st.exit.is_none() || !(unreachable || lingered) {
            going = None;
            continue;
        }
        // Decided under the lock: no request starts being answered between
        // this and the exit. A release may be under way when the wait ran
        // out: if it closed the listener first, it is answered above.
        if (st.answering == 0 || going.get_or_insert_with(Instant::now).elapsed() >= ANSWER_WAIT) && listening.close(&shared) {
            std::process::exit(0);
        }
    }
}

fn send<C: Conn>(writer: &Mutex<C>, message: &Message) -> io::Result<()> {
    let mut line = serde_json::to_string(message).map_err(|e| other(e.to_string()))?;
    line.push('\n');
    writer.lock().unwrap_or_else(std::sync::PoisonError::into_inner).write_all(line.as_bytes())
}

/// Reads a client's requests and answers each. `first` is the answer owed
/// since the connection was taken.
fn connection<C: Conn>(stream: C, listening: Arc<Listening>, first: Answering) {
    let shared = first.0.clone();
    let mut first = Some(first);
    let admitted = stream.admit();
    let Ok(writer) = stream.try_clone() else { return };
    let writer = Arc::new(Mutex::new(writer));
    if let Err(why) = admitted {
        let _ = send(&writer, &Message::Error { error: why });
        stream.shutdown();
        return;
    }
    let stop = Arc::new(AtomicBool::new(false));
    let mut streaming: Option<std::thread::JoinHandle<()>> = None;
    let end_stream = |streaming: &mut Option<std::thread::JoinHandle<()>>| {
        if let Some(handle) = streaming.take() {
            stop.store(true, Ordering::Release);
            shared.changed.notify_all();
            let _ = handle.join();
            stop.store(false, Ordering::Release);
        }
    };
    let reader = BufReader::new(stream);
    for line in reader.lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        // Dropped at the end of this turn, the answer written (an attach's by
        // the thread that streams to it).
        let answering = first.take().unwrap_or_else(|| Answering::new(&shared));
        let request: Request = match serde_json::from_str(&line) {
            Ok(request) => request,
            Err(err) => {
                let _ = send(&writer, &Message::Error { error: format!("not a request: {err}") });
                continue;
            }
        };
        let answer = match request {
            Request::Attach { from_seq } => {
                if streaming.is_some() {
                    Some(Message::Error { error: "already attached on this connection".into() })
                } else {
                    let (shared, writer, stop) = (shared.clone(), writer.clone(), stop.clone());
                    streaming = Some(std::thread::spawn(move || stream_to(shared, writer, from_seq, stop, answering)));
                    None
                }
            }
            Request::Write { data_b64 } => Some(write_input(&shared, &data_b64)),
            Request::CloseStdin => Some(if shared.pty {
                Message::Error { error: "a terminal has no end of input: write ^D (0x04)".into() }
            } else {
                shared.input.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take();
                Message::Ok
            }),
            Request::Resize { cols, rows } => Some(sys::resize(&shared, cols, rows)),
            Request::Signal { sig } => Some(signal(&shared, sig)),
            Request::Status => Some(Message::Status(shared.status())),
            Request::Detach => {
                end_stream(&mut streaming);
                Some(Message::Ok)
            }
            Request::Release => {
                if shared.lock().exit.is_none() {
                    Some(Message::Error { error: "the child still runs: signal it first".into() })
                } else {
                    // No one connects from here on (on Windows the pipe's
                    // waiting instance goes with it; the process may still
                    // be ending when the client acts on `ok`). `serve` ends
                    // the process once this is answered.
                    listening.close(&shared);
                    Some(Message::Ok)
                }
            }
        };
        if let Some(answer) = answer {
            if send(&writer, &answer).is_err() {
                break;
            }
        }
    }
    end_stream(&mut streaming);
}

fn write_input(shared: &Shared, data_b64: &str) -> Message {
    use base64::Engine as _;
    let Ok(data) = base64::engine::general_purpose::STANDARD.decode(data_b64) else {
        return Message::Error { error: "data_b64 is not base64".into() };
    };
    let mut input = shared.input.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    match input.as_mut() {
        None => Message::Error { error: "the child's input is closed".into() },
        Some(file) => match file.write_all(&data).and_then(|()| file.flush()) {
            Ok(()) => Message::Ok,
            Err(err) => Message::Error { error: format!("write: {err}") },
        },
    }
}

fn signal(shared: &Shared, sig: i32) -> Message {
    if shared.lock().exit.is_some() {
        return Message::Error { error: "the child has exited".into() };
    }
    sys::signal(shared, sig)
}

fn stream_to<C: Conn>(shared: Arc<Shared>, writer: Arc<Mutex<C>>, from_seq: u64, stop: Arc<AtomicBool>, answering: Answering) {
    let mut st = shared.lock();
    st.attached += 1;
    let mut cursor = from_seq.min(st.ring.last_seq());
    let header = Message::Attached { from_seq: cursor, last_seq: st.ring.last_seq(), oldest_seq: st.ring.oldest_seq() };
    drop(st);
    let answered = send(&writer, &header).is_ok();
    // Counted as attached by now, so the linger does not run out here.
    drop(answering);
    if answered {
        loop {
            let mut st = shared.lock();
            while st.ring.last_seq() <= cursor && !stop.load(Ordering::Acquire) {
                st = shared.changed.wait_timeout(st, Duration::from_millis(500)).unwrap_or_else(std::sync::PoisonError::into_inner).0;
            }
            if stop.load(Ordering::Acquire) {
                break;
            }
            let (gap, events) = st.ring.after(cursor, 512);
            drop(st);
            let mut out = String::new();
            let mut line = |m: &Message| {
                out.push_str(&serde_json::to_string(m).unwrap_or_default());
                out.push('\n');
            };
            if let Some((lost_from, lost_to)) = gap {
                line(&Message::Gap { lost_from, lost_to });
                cursor = lost_to;
            }
            for event in events {
                cursor = event.seq;
                line(&Message::Event(event.event()));
            }
            if writer.lock().unwrap_or_else(std::sync::PoisonError::into_inner).write_all(out.as_bytes()).is_err() {
                break;
            }
        }
    }
    let mut st = shared.lock();
    st.attached = st.attached.saturating_sub(1);
    st.quiet_since = Instant::now();
}
