//! Processes the node runs under `pill-shim`, so they outlive the node's own
//! process: its restart onto a new binary during a self-update, or a crash.
//!
//! A shim is found by an id the node chooses (`install-<order id>` for a
//! harness's installer), at `<data>/shims/<id>.sock` (the folder 0700, the
//! socket 0600, and the shim answers this user only). Running something
//! under an id whose shim still lives re-attaches to it instead of starting
//! a second copy, and replays every event the shim kept from the first, so
//! whatever reads it sees the whole run as if the node had never stopped.
//!
//! A shim is spawned without the node's mark ([`crate::process::MARK`]):
//! the next node's sweep of processes a crash left behind must not take it.
//! One whose child has ended and that nobody reads goes by itself after its
//! linger ([`LINGER`]).
//!
//! Which processes run under a shim and which do not is in
//! `pill/docs/shim.md`: the engine starts the harness agents itself, in
//! process, so those are drained at a turn boundary instead.

use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use pill_shim::{Client, Closer, Message, SpawnOptions};
use tokio::sync::mpsc;

/// Where to find `pill-shim` when it is not beside the node's executable.
pub const BIN_VAR: &str = "PILL_SHIM_BIN";
/// How long an ended shim nobody reads waits for its reader.
pub const LINGER: Duration = Duration::from_secs(30 * 60);
/// The longest socket path every Unix takes (macOS: 104 bytes with NUL).
/// Windows has no such limit: a shim's pipe is named by a hash of its
/// socket's path, of fixed length however deep the node's folder is.
#[cfg(unix)]
const SOCKET_PATH_MAX: usize = 100;
/// How long a shim found at a socket has to answer `status`, and then
/// `attach`, before [`run`] gives up on it ([`RunError::LiveUnattachable`]).
/// Only the probe is bounded: once attached, the stream waits for as long
/// as the process runs.
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(5);

/// The `pill-shim` this node uses: `PILL_SHIM_BIN`, else the one beside
/// the node's own executable. None when there is no runnable one.
pub fn shim_bin() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os(BIN_VAR).filter(|p| !p.is_empty()).map(PathBuf::from) {
        return crate::setup::runnable(&path).then_some(path);
    }
    let exe = std::env::current_exe().ok()?;
    let path = exe.parent()?.join(format!("pill-shim{}", std::env::consts::EXE_SUFFIX));
    crate::setup::runnable(&path).then_some(path)
}

/// The node's folder of shims.
pub fn dir(data: &Path) -> PathBuf {
    data.join("shims")
}

/// The socket for `id`, or None when its path is too long for a socket
/// (on Unix; never on Windows, where it only names a pipe).
pub fn socket(data: &Path, id: &str) -> Option<PathBuf> {
    let name: String = id.chars().map(|c| if c.is_ascii_alphanumeric() || "._-".contains(c) { c } else { '_' }).take(64).collect();
    let path = dir(data).join(format!("{name}.sock"));
    #[cfg(unix)]
    {
        (path.as_os_str().len() <= SOCKET_PATH_MAX).then_some(path)
    }
    #[cfg(not(unix))]
    {
        Some(path)
    }
}

/// A shim an earlier run of the node left.
#[derive(Clone, Debug)]
pub struct Found {
    pub id: String,
    pub socket: PathBuf,
    pub status: pill_shim::Status,
}

/// Every shim in the node's folder whose status reads. A socket nobody
/// answers at (no connection taken) is taken away with its metadata. One
/// that takes the connection but whose status does not read in time (a
/// shim of a later release, or one wedged) is left where it is, unlisted:
/// a shim is there, and its socket gone would let the next run under its
/// id start a second copy beside it. Called at start, before anything is
/// run under a shim; each one is then re-attached by whatever runs under
/// its id again.
pub fn reattach_all(data: &Path) -> Vec<Found> {
    let mut found = Vec::new();
    let Ok(entries) = std::fs::read_dir(dir(data)) else {
        return found;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().is_none_or(|e| e != "sock") {
            continue;
        }
        let id = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let client = match Client::connect(&path) {
            Ok(client) => client,
            Err(_) => {
                let _ = std::fs::remove_file(&path);
                let _ = std::fs::remove_file(pill_shim::proto::metadata_path(&path));
                continue;
            }
        };
        let answer = client.set_timeout(Some(Duration::from_secs(2))).and_then(|()| {
            let mut client = client;
            client.status()
        });
        match answer {
            Ok(status) => found.push(Found { id, socket: path, status }),
            Err(err) => tracing::warn!(shim = %id, error = %err, "a shim answers there but its status does not read: left running, its socket kept"),
        }
    }
    found.sort_by(|a, b| a.id.cmp(&b.id));
    found
}

fn attached() -> &'static Mutex<HashMap<PathBuf, Closer>> {
    static ATTACHED: std::sync::OnceLock<Mutex<HashMap<PathBuf, Closer>>> = std::sync::OnceLock::new();
    ATTACHED.get_or_init(Default::default)
}

/// Let go of every shim this node reads, leaving each shim and its child
/// running: before the node replaces itself.
pub fn detach_all() {
    for (_, closer) in attached().lock().unwrap_or_else(std::sync::PoisonError::into_inner).drain() {
        closer.close();
    }
}

/// What to run under a shim.
#[derive(Clone, Debug, Default)]
pub struct Spec {
    pub id: String,
    pub cmd: Vec<OsString>,
    pub env: Vec<(OsString, OsString)>,
    pub cwd: Option<PathBuf>,
    /// What it is, for whoever reads the shim's metadata.
    pub tag: String,
    pub pty: Option<(u16, u16)>,
}

/// A process under a shim, as the node reads it.
pub struct Running {
    pub socket: PathBuf,
    /// The child's process id; 0 when the shim running it answered in a
    /// way this build could not read.
    pub pid: i32,
    /// It was already running under this id: the node re-attached to it.
    pub reattached: bool,
    /// Every event from the shim's first retained one, then live ones; a
    /// gap when the ring dropped some. Ends when the connection does.
    pub events: mpsc::UnboundedReceiver<Message>,
}

impl Running {
    pub fn signal(&self, sig: i32) -> std::io::Result<()> {
        Client::connect(&self.socket)?.signal(sig)
    }

    /// The child has ended and its end was read: the shim goes.
    pub fn release(&self) -> std::io::Result<()> {
        Client::connect(&self.socket)?.release()
    }

    pub fn write(&self, data: &[u8]) -> std::io::Result<()> {
        Client::connect(&self.socket)?.write(data)
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        if let Some(closer) = attached().lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(&self.socket) {
            closer.close();
        }
    }
}

/// Why [`run`] did not give a process under a shim.
#[derive(Debug)]
pub enum RunError {
    /// No shim runs `spec`, and none could be started (or its socket's path
    /// is too long): whoever asked may run it some other way.
    Unavailable(std::io::Error),
    /// A shim holds the socket (it took the connection: one of a later
    /// release, one wedged, or the one just started), but it could not be
    /// attached to: its `attach` answer did not read, or it said nothing
    /// within [`PROBE_TIMEOUT`]. What it runs may well still be running:
    /// never start the same thing again beside it.
    LiveUnattachable(std::io::Error),
}

impl std::fmt::Display for RunError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RunError::Unavailable(err) => write!(f, "no shim could run it: {err}"),
            RunError::LiveUnattachable(err) => write!(f, "a shim is already running it but could not be attached to: {err}"),
        }
    }
}

impl std::error::Error for RunError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            RunError::Unavailable(err) | RunError::LiveUnattachable(err) => Some(err),
        }
    }
}

/// Run `spec` under a shim, or re-attach to the shim already running it.
/// Blocking for the moment a shim takes to start, and at most
/// [`PROBE_TIMEOUT`] for each answer of one found there: call it off the
/// runtime.
pub fn run(bin: &Path, data: &Path, spec: &Spec) -> Result<Running, RunError> {
    run_probing(bin, data, spec, PROBE_TIMEOUT)
}

/// [`run`], with `probe` as how long a shim has for each of its answers
/// before it is given up on.
pub fn run_probing(bin: &Path, data: &Path, spec: &Spec, probe: Duration) -> Result<Running, RunError> {
    let socket = socket(data, &spec.id).ok_or_else(|| RunError::Unavailable(std::io::Error::other(format!("{}: the node's folder is too deep for a socket", data.display()))))?;
    // A connection that is taken means a shim is there, whether or not its
    // answer to `status` reads (a shim of a later release may answer in a
    // shape this build does not know): it is attached to, never started a
    // second time beside it (`spawn` would find the socket taken, and the
    // installer then run again as the node's own child). One that says
    // nothing at all in time is given up on, never waited for for ever.
    let (pid, reattached) = match Client::connect(&socket) {
        Ok(mut client) => {
            client.set_timeout(Some(probe)).map_err(RunError::LiveUnattachable)?;
            match client.status() {
                Ok(status) => (status.pid, true),
                Err(err) if timed_out(&err) => return Err(RunError::LiveUnattachable(err)),
                Err(err) => {
                    tracing::warn!(shim = %spec.id, error = %err, "a shim answers there but its status does not read: re-attaching to it all the same");
                    (0, true)
                }
            }
        }
        Err(_) => {
            let opts = SpawnOptions {
                socket: socket.clone(),
                cmd: spec.cmd.clone(),
                ring_bytes: None,
                pty: spec.pty,
                tag: spec.tag.clone(),
                linger: Some(LINGER),
                env_remove: vec![crate::process::MARK.into()],
                env: spec.env.clone(),
                cwd: spec.cwd.clone(),
            };
            (pill_shim::spawn(bin, &opts).map_err(RunError::Unavailable)?.pid, false)
        }
    };
    // From here a shim runs it: one found, or the one just started. One
    // that takes the connection but is not attached to is given up on,
    // never run again beside it; only a socket nobody takes any more (the
    // shim found gone between the two connections) leaves no shim running
    // it. A shim this call just started that cannot be reached is still
    // one it started: it may well be running the installer, so it is never
    // taken for none.
    let client = Client::connect(&socket).map_err(|err| if reattached { RunError::Unavailable(err) } else { RunError::LiveUnattachable(err) })?;
    let attach = || -> std::io::Result<pill_shim::Attached> {
        client.set_timeout(Some(probe))?;
        let stream = client.attach(0)?;
        // Attached: the stream waits for as long as the process runs.
        stream.set_timeout(None)?;
        Ok(stream)
    };
    let mut stream = attach().map_err(RunError::LiveUnattachable)?;
    let closer = stream.closer().map_err(RunError::LiveUnattachable)?;
    attached().lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert(socket.clone(), closer);
    let (tx, events) = mpsc::unbounded_channel();
    let id = spec.id.clone();
    std::thread::Builder::new()
        .name(format!("shim {}", spec.id))
        .spawn(move || read_into(&id, &mut stream, &tx))
        .map_err(RunError::LiveUnattachable)?;
    Ok(Running { socket, pid, reattached, events })
}

/// A read that waited out its timeout (`WouldBlock` on some systems).
fn timed_out(err: &std::io::Error) -> bool {
    matches!(err.kind(), std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock)
}

/// Reads an attached shim into `tx` until the connection ends (the shim
/// gone, or [`detach_all`]) or nobody reads `tx`. A message of a later
/// shim's this build does not know never ends it ([`pill_shim::Attached::next`]
/// passes it over): a node rolled back while a shim the newer release
/// started still runs reads that shim to its child's exit.
fn read_into(id: &str, stream: &mut pill_shim::Attached, tx: &mpsc::UnboundedSender<Message>) {
    let ended = loop {
        match stream.next() {
            Ok(message) => {
                if tx.send(message).is_err() {
                    break None;
                }
            }
            Err(err) => break Some(err),
        }
    };
    if stream.passed_over > 0 {
        tracing::info!(shim = %id, passed_over = stream.passed_over, "the shim said messages this build does not know: passed over");
    }
    match ended {
        Some(err) if err.kind() != std::io::ErrorKind::UnexpectedEof && !matches!(err.kind(), std::io::ErrorKind::NotConnected | std::io::ErrorKind::ConnectionReset | std::io::ErrorKind::BrokenPipe) => {
            tracing::warn!(shim = %id, error = %err, "stopped reading the shim");
        }
        _ => {}
    }
}

/// Lines from a stream of chunks: what came after the last line break is
/// held for the next chunk.
#[derive(Default)]
pub struct Lines {
    held: Vec<u8>,
}

impl Lines {
    pub fn push(&mut self, chunk: &[u8]) -> Vec<String> {
        self.held.extend_from_slice(chunk);
        let mut out = Vec::new();
        while let Some(at) = self.held.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = self.held.drain(..=at).collect();
            out.push(String::from_utf8_lossy(&line).into_owned());
        }
        out
    }

    /// What is left without a line break, at the end.
    pub fn rest(&mut self) -> Option<String> {
        (!self.held.is_empty()).then(|| String::from_utf8_lossy(&std::mem::take(&mut self.held)).into_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_are_cut_at_line_breaks_across_chunks() {
        let mut lines = Lines::default();
        assert_eq!(lines.push(b"ab"), Vec::<String>::new());
        assert_eq!(lines.push(b"c\nde\nf"), ["abc\n", "de\n"]);
        assert_eq!(lines.rest().as_deref(), Some("f"));
        assert_eq!(lines.rest(), None);
    }

    #[test]
    fn an_id_makes_a_safe_short_socket_name() {
        let data = Path::new("/d");
        assert_eq!(socket(data, "install-a/b c").unwrap(), Path::new("/d/shims/install-a_b_c.sock"));
        let deep = PathBuf::from(format!("/{}", "x".repeat(120)));
        // A socket's path is bounded on Unix; on Windows it only names a
        // pipe (a hash of it), so any depth is taken.
        #[cfg(unix)]
        assert!(socket(&deep, "a").is_none());
        #[cfg(windows)]
        assert!(socket(&deep, "a").is_some());
    }
}
