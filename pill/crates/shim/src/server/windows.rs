//! The shim on Windows (W1e): a named pipe private to this user, named by
//! the socket's path (`pill_platform::transport::windows`), with a marker
//! file at that path (owner-only) that stands for the socket the node
//! looks for, cleans up and may take away; the child in a pseudo-console
//! (ConPTY) or on pipes, always in a kill-on-close Job of the shim's own
//! (`pill_platform::terminal::windows`), so a signal ends the child and all
//! it started, and the shim's end ends them too.

use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use pill_platform::storage::{OsStorage, PrivateStorage};
use pill_platform::terminal::windows::{self as term, Job, PseudoConsole};
use pill_platform::transport::windows::{self as pipes, PipeListener, PipeStream};

use super::{other, read_into, record_exit, Conn, Options, Prepared, Shared, State};
use crate::proto::{metadata_path, now_ms, EventKind, Message, Metadata};
use crate::ring::Ring;

pub(super) type Listener = PipeListener;

/// The exit codes a child is given when a signal ends its Job:
/// `0x5049_4C00 | signal` ("PIL" and the signal), never one a program
/// ends with by itself (an exit of 1 is never taken for a signal).
const SIGNALLED_BASE: u32 = 0x5049_4C00;

fn signalled_code(sig: i32) -> u32 {
    SIGNALLED_BASE | (sig as u32 & 0xFF)
}
/// `SIGINT`, which a terminal takes as ^C.
const SIGINT: i32 = 2;

/// What only Windows has: the pseudo-console and the Job.
pub(super) struct Sys {
    console: Option<Arc<PseudoConsole>>,
    job: Arc<Job>,
    /// The signal that ended the Job, said as the child's end.
    signalled: Mutex<Option<i32>>,
}

impl Conn for PipeStream {
    fn try_clone(&self) -> io::Result<Self> {
        PipeStream::try_clone(self)
    }

    fn shutdown(&self) {
        PipeStream::shutdown(self);
    }

    /// Every client the listener hands out is this user's already
    /// (checked as it connected).
    fn admit(&self) -> Result<(), String> {
        Ok(())
    }
}

/// `bytes` at `path`: an owner-only file made beside it, then put in its
/// place in one step.
fn write_private(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let tmp = path.with_extension(format!("tmp.{}", std::process::id()));
    let _ = std::fs::remove_file(&tmp);
    let written = OsStorage.create_file_private(&tmp).and_then(|mut file| {
        file.write_all(bytes)?;
        file.sync_all()
    });
    if let Err(err) = written {
        let _ = std::fs::remove_file(&tmp);
        return Err(err);
    }
    OsStorage.replace_atomic(&tmp, path).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

/// Bind the pipe the socket's path names, mark the socket, start the
/// child, write the metadata.
pub(super) fn prepare(opts: Options, socket: PathBuf) -> io::Result<Prepared> {
    let dir = socket.parent().ok_or_else(|| other("the socket has no folder"))?;
    OsStorage.ensure_dir_private(dir)?;
    let endpoint = pipes::endpoint_for_path("shim", &socket)?;
    let listener = pipes::bind(&endpoint).map_err(|err| match err.kind() {
        io::ErrorKind::AddrInUse => io::Error::new(io::ErrorKind::AddrInUse, format!("a shim already listens at {}", socket.display())),
        _ => err,
    })?;
    // The pipe is this shim's now: a marker left by one that died goes.
    if std::fs::symlink_metadata(&socket).is_ok() {
        std::fs::remove_file(&socket)?;
    }
    let marker = format!("{}\n", endpoint.as_os_str().to_string_lossy());
    write_private(&socket, marker.as_bytes())?;

    let mut child = match term::spawn(&opts.cmd, None, opts.pty) {
        Ok(child) => child,
        Err(err) => {
            let _ = std::fs::remove_file(&socket);
            return Err(err);
        }
    };
    let pid = child.pid as i32;
    let cmd: Vec<String> = opts.cmd.iter().map(|w| w.to_string_lossy().into_owned()).collect();
    let started_at_ms = now_ms();
    let shim_pid = std::process::id() as i32;
    let meta = Metadata { cmd: cmd.clone(), started_at_ms, pid, shim_pid, tag: opts.tag.clone(), pty: opts.pty.is_some() };
    let meta = serde_json::to_vec_pretty(&meta).map_err(|e| other(e.to_string()))?;
    if let Err(err) = write_private(&metadata_path(&socket), &meta) {
        let _ = child.job.terminate(SIGNALLED_BASE);
        let _ = std::fs::remove_file(&socket);
        return Err(err);
    }

    let mut outputs = Vec::new();
    if let Some(out) = child.stdout.take() {
        outputs.push((EventKind::Out, out));
    }
    if let Some(err) = child.stderr.take() {
        outputs.push((EventKind::Err, err));
    }
    let input = child.stdin.take().ok_or_else(|| other("no input"))?;
    let console = child.console.take();
    let job = child.job.clone();
    let shared = Arc::new(Shared {
        state: Mutex::new(State { ring: Ring::new(opts.ring_bytes), exit: None, readers_open: outputs.len(), attached: 0, answering: 0, quiet_since: Instant::now() }),
        changed: Condvar::new(),
        input: Mutex::new(Some(input)),
        sys: Sys { console, job, signalled: Mutex::new(None) },
        pid,
        shim_pid,
        cmd,
        tag: opts.tag.clone(),
        pty: opts.pty.is_some(),
        started_at_ms,
        socket,
    });
    for (kind, file) in outputs {
        let shared = shared.clone();
        std::thread::spawn(move || read_into(shared, file, kind));
    }
    // Its output is read from here on: it may run.
    if let Err(err) = child.resume() {
        let _ = shared.sys.job.terminate(SIGNALLED_BASE);
        shared.cleanup();
        return Err(err);
    }
    {
        let shared = shared.clone();
        std::thread::spawn(move || wait_child(shared, child));
    }
    Ok(Prepared { listener, shared, linger: opts.linger })
}

fn wait_child(shared: Arc<Shared>, child: term::Child) {
    let code = child.wait().ok();
    // The terminal goes while its output is still read: ConPTY flushes what
    // it holds, and the reader then sees the end (closed with nobody
    // reading, it could wait for ever).
    if let Some(console) = &shared.sys.console {
        console.close();
    }
    let signalled = *shared.sys.signalled.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let (code, signal) = match (code, signalled) {
        (Some(code), Some(sig)) if code == signalled_code(sig) => (None, Some(sig)),
        (Some(code), _) => (Some(code as i32), None),
        (None, _) => (None, None),
    };
    record_exit(&shared, code, signal);
}

/// The client waiting now, after up to `wait` for one.
pub(super) fn accept(listener: &PipeListener, wait: Duration) -> Vec<PipeStream> {
    match listener.accept_timeout(Some(wait)) {
        Ok(Some(stream)) => vec![stream],
        // None came, or one of another user's (dropped by the listener).
        _ => Vec::new(),
    }
}

pub(super) fn resize(shared: &Shared, cols: u16, rows: u16) -> Message {
    match &shared.sys.console {
        Some(console) => match console.resize(cols, rows) {
            Ok(()) => Message::Ok,
            Err(err) => Message::Error { error: format!("resize: {err}") },
        },
        None => Message::Error { error: "not a terminal: started without --pty".into() },
    }
}

/// `SIGINT` to a terminal is ^C on its input, as a terminal's own; any
/// other signal ends the Job: the child and every process it started.
pub(super) fn signal(shared: &Shared, sig: i32) -> Message {
    if sig == SIGINT && shared.sys.console.is_some() {
        let mut input = shared.input.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        return match input.as_mut() {
            Some(file) => match file.write_all(&[0x03]).and_then(|()| file.flush()) {
                Ok(()) => Message::Ok,
                Err(err) => Message::Error { error: format!("signal {sig}: {err}") },
            },
            None => Message::Error { error: format!("signal {sig}: the terminal's input is closed") },
        };
    }
    // Held across the termination, and set only once it took: the waiter
    // reads it after the child's end, and a failed signal records nothing.
    let mut signalled = shared.sys.signalled.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    match shared.sys.job.terminate(signalled_code(sig)) {
        Ok(()) => {
            *signalled = Some(sig);
            Message::Ok
        }
        Err(err) => Message::Error { error: format!("signal {sig}: {err}") },
    }
}
