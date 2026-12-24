//! This machine's node.
//!
//! One install: the hub starts a node for the machine it runs on and keeps
//! it running, so a thread can run here with nothing else started. The node
//! dials the hub's local socket, where only a process of the hub's own user
//! is heard, and then shows its key like any node. Its id and key are made
//! once and kept in the hub's folder; its key is read from a file only it
//! and the hub can read, never from its environment.
//!
//! A node that exits is started again, after a wait that grows while it
//! keeps failing. One that exits with 3 found another node already holding
//! its folder: that one is left to run, and the hub looks again later. When
//! the hub stops it tells its node to stop, which ends what it runs, sends
//! the end of every turn it cut, and exits.
//!
//! A hub that is ended without a word (a SIGKILL, a crash of the app around
//! it) tells its node nothing. The node is started with `--exit-with-parent`
//! and a pipe as its standard input, whose write end the hub keeps and
//! never writes to: when the hub is gone, however it went, the pipe ends
//! and the node stops as it does on a SIGTERM, instead of running on with
//! no hub.
//!
//! A hub that restarts (a SIGHUP, or a swap to its new release) leaves its
//! node running instead ([`LocalNode::detach`]): it closes the node's
//! connection saying the hub is restarting, and only then lets go of the
//! node, keeping the lifeline's write end until this process is gone. The
//! node, told first, takes the end of the pipe as a restart's and dials the
//! hub that comes back, every turn it runs going on. That hub finds the
//! node's folder held (exit 3), leaves it running, and takes it on through
//! its connection; its own stop tells the node to stop as ever.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use pill_proto::wire::{HubFrame, StopNode};
use pill_proto::command::{HubLocalNode, NodePair};
use pill_proto::{Actor, Command, Envelope, IdGen, Millis, NodeId};
use serde::Serialize;
use tokio::sync::watch;
use tokio::task::JoinHandle;

use crate::config::Config;
use crate::keys::{self, Keys};
use crate::outbox::Outbox;
use crate::record::Record;

/// The exit of a node that found another already holding its folder.
const HELD_ELSEWHERE: i32 = 3;
/// How long the hub waits before it looks again at a folder another node holds.
const LOOK_AGAIN: Duration = Duration::from_secs(30);
/// The longest wait before a failing node is started again.
const AGAIN_MOST: Duration = Duration::from_secs(30);
/// A node that ran this long before it exited ran well: the wait starts over.
const RAN_WELL: Duration = Duration::from_secs(60);
/// How long a stopping node has to end what it runs and exit.
const STOP_WAIT: Duration = Duration::from_secs(8);
/// The node's argument for a standard input that is its lifeline to the hub
/// (`pill-node`'s `lifeline::FLAG`).
const EXIT_WITH_PARENT: &str = "--exit-with-parent";

/// How this machine's node is, now.
#[derive(Clone, Debug, Default, Serialize)]
pub struct LocalNow {
    pub id: String,
    pub name: String,
    pub program: String,
    pub pid: Option<u32>,
    pub starts: u64,
    pub last_exit: Option<String>,
    /// Another node holds its folder, and runs instead.
    pub held_elsewhere: bool,
    /// The node that runs may be one this hub did not start (a hub before
    /// a restart left it running): set when a start found the folder held,
    /// and kept through each look again (whose start clears
    /// `held_elsewhere` for a moment) until a node of this hub's exits
    /// otherwise. A stop then reaches it over its connection alone.
    pub elsewhere: bool,
}

pub struct LocalNode {
    pub id: NodeId,
    now: Arc<Mutex<LocalNow>>,
    stopping: watch::Sender<bool>,
    /// Let go of the node, running ([`LocalNode::detach`]).
    letting_go: watch::Sender<bool>,
    /// Let go of: never stopped or signalled by this hub again.
    detached: AtomicBool,
    /// Stopped already ([`LocalNode::stop`]): a drain's stop and the hub's
    /// stop after it are one stop, never a second wait for a node gone.
    stopped: AtomicBool,
    /// The lifeline's write end of a node let go of, kept until this hub
    /// (its last handle to it) is gone: the node hears the hub restarting
    /// first, and the pipe's end only after.
    let_go: Arc<Mutex<Option<tokio::process::ChildStdin>>>,
    outbox: Outbox,
    task: Mutex<Option<JoinHandle<()>>>,
}

/// How soon after the connection of a node held elsewhere ends the folder
/// is looked at again: one that crashed is replaced in moments.
const ELSEWHERE_GONE: Duration = Duration::from_millis(1_500);
/// How many quick looks follow, while the node that went may still hold
/// its folder (its last words are a few seconds).
const QUICK_LOOKS: u32 = 10;
/// A node still running this long after its start holds its folder: it
/// is this hub's own ([`LocalNow::elsewhere`]).
const OWN_AFTER: Duration = Duration::from_secs(3);
/// How long a node that another process started, and this hub tells to
/// stop, has to end its connection; and how often that is looked at.
const ELSEWHERE_STOP_WAIT: Duration = STOP_WAIT;
const ELSEWHERE_LOOK: Duration = Duration::from_millis(50);

/// The node's folder in the hub's data ([`folder`]).
pub(crate) const LOCAL_NODE_DIR: &str = "local-node";
/// The node's own data in its folder ([`folder`]): its record, its
/// harnesses' homes, and its threads' own folders (`threads`,
/// `sandbox-packs`), which alone of the hub's data a thread may reach
/// (`crate::files`).
pub(crate) const LOCAL_NODE_DATA_DIR: &str = "data";

/// The node's folder in the hub's: its id, its key, its own data and log.
fn folder(config: &Config) -> PathBuf {
    config.data.join(LOCAL_NODE_DIR)
}

#[cfg(windows)]
fn private(path: &Path, text: &str) -> Result<(), String> {
    crate::win_os::write_private(path, text).map_err(|err| format!("{}: {err}", path.display()))
}

#[cfg(unix)]
fn private(path: &Path, text: &str) -> Result<(), String> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .mode(0o600)
        .open(path)
        .map_err(|err| format!("{}: {err}", path.display()))?;
    file.write_all(text.as_bytes()).map_err(|err| format!("{}: {err}", path.display()))
}

/// The node's id and the file of its key, made the first time (its id from
/// `ids`, the hub's one generator), and its row in the record, paired as
/// the workspace's member when there is none. None: the node was revoked,
/// and this machine runs none.
pub async fn paired(config: &Config, record: &Record, keys: &Keys, ids: &Mutex<IdGen>, now: Millis) -> Result<Option<(NodeId, PathBuf)>, String> {
    let dir = folder(config);
    std::fs::create_dir_all(&dir).map_err(|err| format!("{}: {err}", dir.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).map_err(|err| format!("{}: {err}", dir.display()))?;
    }
    #[cfg(windows)]
    pill_platform::storage::PrivateStorage::ensure_dir_private(&pill_platform::storage::OsStorage, &dir).map_err(|err| format!("{}: {err}", dir.display()))?;
    let (id_file, key_file) = (dir.join("id"), dir.join("key"));
    let known = std::fs::read_to_string(&id_file).ok().and_then(|text| NodeId::parse(text.trim()).ok());
    let kept = std::fs::read_to_string(&key_file).ok().map(|key| key.trim().to_owned()).filter(|key| !key.is_empty());
    let (id, key) = match (known, kept) {
        (Some(id), Some(key)) => (id, key),
        _ => {
            // Its guard held for this statement only, never across an await.
            let id: NodeId = ids.lock().unwrap_or_else(std::sync::PoisonError::into_inner).id(now);
            let key = keys::random_hex(32)?;
            private(&key_file, &key)?;
            private(&id_file, id.as_str())?;
            (id, key)
        }
    };
    match keys.node(&id) {
        Some(paired) if paired.revoked => return Ok(None),
        Some(_) => {}
        // Not in the record: paired now (the record was made again, or this
        // is the first start).
        None => {
            let member = crate::first_member(record).await.ok_or("no member to pair this machine's node as")?;
            let pair = Command::NodePair(NodePair { id: Some(id.clone()), name: config.local_node_name.clone(), public_key: keys::digest(&key) });
            record.apply(Envelope::new(format!("local-node:{id}"), Actor::Member { member }, pair)).await.map_err(|err| err.to_string())?;
            let _ = crate::mirror(record, keys).await;
        }
    }
    // The place that is this machine runs its threads on this node, by its
    // id and not by its name.
    let named = Command::HubLocalNode(HubLocalNode { node: id.clone() });
    record.apply(Envelope::new(format!("local-node:{id}:named:{now}"), Actor::Hub, named)).await.map_err(|err| err.to_string())?;
    Ok(Some((id, key_file)))
}

/// The id of the order that stops this machine's node: the node, and this
/// process's nonce ([`crate::files::process_nonce`]). The node keeps the
/// ids of the orders it ran and answers one sent again as done, so an id
/// by process id (a hub started again under the same PID) would be
/// "stopped" at once and the node left running.
fn stop_id(node: &NodeId, nonce: &str) -> String {
    format!("stop:{node}:{nonce}")
}

impl LocalNode {
    /// Pairs this machine's node the first time, starts it, and keeps it
    /// running. None when this machine's node was revoked.
    pub async fn start(config: &Config, program: &Path, record: &Record, keys: &Keys, ids: &Mutex<IdGen>, now: Millis, outbox: Outbox) -> Result<Option<LocalNode>, String> {
        let Some((id, key_file)) = paired(config, record, keys, ids, now).await? else {
            eprintln!("pill-hub: this machine's node was revoked; none is started");
            return Ok(None);
        };
        let state = Arc::new(Mutex::new(LocalNow {
            id: id.to_string(),
            name: config.local_node_name.clone(),
            program: program.display().to_string(),
            ..LocalNow::default()
        }));
        let (stopping, stopped) = watch::channel(false);
        let (letting_go, let_go_asked) = watch::channel(false);
        let let_go = Arc::new(Mutex::new(None));
        let run = Run {
            program: program.to_path_buf(),
            hub: format!("unix:{}", config.local_socket().display()),
            id: id.clone(),
            key_file,
            data: folder(config).join(LOCAL_NODE_DATA_DIR),
            log: folder(config).join("node.log"),
            now: state.clone(),
            let_go: let_go.clone(),
            outbox: outbox.clone(),
        };
        let task = tokio::spawn(keep(run, stopped, let_go_asked));
        Ok(Some(LocalNode { id, now: state, stopping, letting_go, detached: AtomicBool::new(false), stopped: AtomicBool::new(false), let_go, outbox, task: Mutex::new(Some(task)) }))
    }

    /// Whether the hub let go of its node ([`LocalNode::detach`]).
    pub fn detached(&self) -> bool {
        self.detached.load(Ordering::Acquire)
    }

    /// Lets go of the node for a restart, leaving it running: no stop is
    /// sent to it and no signal, and it is not started again. Called once
    /// the node's connection was closed saying the hub is restarting, so it
    /// takes the end of its lifeline, when this hub is gone, as a restart's
    /// and dials the hub that comes back. The lifeline's write end is kept
    /// until then. Every stop after this ([`LocalNode::stop`],
    /// [`LocalNode::end_now`]) leaves the node alone.
    pub async fn detach(&self) {
        if self.detached.swap(true, Ordering::AcqRel) {
            return;
        }
        self.letting_go.send_replace(true);
        self.stopping.send_replace(true);
        let task = self.task.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take();
        if let Some(task) = task {
            let _ = tokio::time::timeout(Duration::from_secs(2), task).await;
        }
        let now = self.now();
        let kept = self.let_go.lock().unwrap_or_else(std::sync::PoisonError::into_inner).is_some();
        match (now.elsewhere, kept, now.pid) {
            (true, _, _) => eprintln!("pill-hub: this machine's node, started before by another hub, is left running for the hub that comes back"),
            (false, true, Some(pid)) => eprintln!("pill-hub: this machine's node (process {pid}) is left running for the hub that comes back; its lifeline ends with this process"),
            _ => eprintln!("pill-hub: no node of this machine's runs now (it exited, waiting to start again); the hub that comes back starts it"),
        }
    }

    pub fn now(&self) -> LocalNow {
        self.now.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clone()
    }

    /// Ends the node's process for a drain whose time ran out while it
    /// stopped: a SIGTERM, up to `grace` for it to exit cleanly, then a
    /// SIGKILL if it is still running.
    pub async fn end_now(&self, grace: Duration) {
        if self.detached() {
            return;
        }
        self.stopping.send_replace(true);
        let Some(pid) = self.now().pid else { return };
        // The node is gone once `keep` has seen it exit; stopping, it is not
        // started again.
        if term_then_kill(pid, grace, || self.now().pid != Some(pid)).await == Ended::Killed {
            eprintln!("pill-hub: this machine's node did not exit within {} ms of a SIGTERM; killed", grace.as_millis());
        }
    }

    /// Tells the node to stop and waits for it to exit: it ends what it
    /// runs and sends the end of every turn it cut first. A node that does
    /// not exit in time is ended. A node let go of ([`LocalNode::detach`])
    /// is left running. One another process may have started (a hub before
    /// a restart left it: [`LocalNow::elsewhere`]) is not this hub's to
    /// signal: it is told over its connection, again on each new one (it
    /// may be dialling again just now), until a connection it was told on
    /// has ended, within [`ELSEWHERE_STOP_WAIT`].
    pub async fn stop(&self, reason: &str) {
        if self.detached() || self.stopped.swap(true, Ordering::AcqRel) {
            return;
        }
        self.stopping.send_replace(true);
        let id = stop_id(&self.id, crate::files::process_nonce());
        let frame = HubFrame::StopNode(StopNode { id, reason: reason.to_owned() });
        if self.now().elsewhere {
            stop_over_its_line(&self.outbox, &self.id, &frame, ELSEWHERE_STOP_WAIT).await;
        } else {
            self.outbox.send(&self.id, &frame);
        }
        let task = self.task.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take();
        if let Some(mut task) = task {
            if tokio::time::timeout(STOP_WAIT, &mut task).await.is_err() {
                if let Some(pid) = self.now().pid {
                    ask_to_stop(pid);
                }
                if tokio::time::timeout(Duration::from_secs(3), &mut task).await.is_err() {
                    if let Some(pid) = self.now().pid {
                        make_stop(pid);
                    }
                    let _ = tokio::time::timeout(Duration::from_secs(2), task).await;
                }
            }
        }
    }
}

/// What [`stop_over_its_line`] saw.
#[derive(Debug, PartialEq, Eq)]
enum LineStop {
    /// Told on a connection, which then ended.
    Ended,
    /// Told, still connected when the time ran out.
    StillConnected,
    /// Never connected within the time: never told.
    NeverConnected,
}

/// Sends `frame` (a stop) to `node` over each connection it has, a new
/// one included (a node dialling again as it is stopped), until one it was
/// sent on has ended, for at most `within`.
async fn stop_over_its_line(outbox: &Outbox, node: &NodeId, frame: &HubFrame, within: Duration) -> LineStop {
    let until = Instant::now() + within;
    let mut told_on: Option<u64> = None;
    loop {
        match outbox.connection(node) {
            Some(conn) if told_on != Some(conn) => {
                if outbox.send(node, frame) {
                    told_on = Some(conn);
                }
            }
            Some(_) => {}
            None if told_on.is_some() => return LineStop::Ended,
            None => {}
        }
        if Instant::now() >= until {
            let seen = if told_on.is_some() { LineStop::StillConnected } else { LineStop::NeverConnected };
            eprintln!("pill-hub: this machine's node, started before a restart, {} within {} s of the stop", if told_on.is_some() { "did not end its connection" } else { "did not connect to hear it" }, within.as_secs());
            return seen;
        }
        tokio::time::sleep(ELSEWHERE_LOOK).await;
    }
}

/// After a start found the folder held by another node: waits while that
/// node is connected to this hub, and [`ELSEWHERE_GONE`] after its
/// connection ends; with no connection seen, [`LOOK_AGAIN`], or
/// [`ELSEWHERE_GONE`] while `quick` looks are left (a node whose connection
/// just ended may still be ending, its folder held a few seconds more).
/// False once the hub stops or lets go.
async fn await_held_elsewhere(outbox: &Outbox, id: &NodeId, stopping: &mut watch::Receiver<bool>, quick: &mut u32) -> bool {
    let began = Instant::now();
    let mut seen = false;
    let limit = if *quick > 0 {
        *quick -= 1;
        ELSEWHERE_GONE
    } else {
        LOOK_AGAIN
    };
    loop {
        if *stopping.borrow() {
            return false;
        }
        if outbox.connected(id) {
            seen = true;
        } else if seen {
            *quick = QUICK_LOOKS;
            tokio::select! {
                _ = tokio::time::sleep(ELSEWHERE_GONE) => return true,
                _ = stopping.changed() => return false,
            }
        } else if began.elapsed() >= limit {
            return true;
        }
        tokio::select! {
            _ = tokio::time::sleep(ELSEWHERE_LOOK) => {}
            _ = stopping.changed() => return false,
        }
    }
}

/// How a process sent [`term_then_kill`] ended.
#[derive(Debug, PartialEq, Eq)]
enum Ended {
    /// It exited within the grace after the SIGTERM.
    Termed,
    /// It was still running when the grace ran out, and was sent a SIGKILL.
    Killed,
}

/// Asks the node this hub started to stop: a SIGTERM; on Windows a
/// `CTRL_BREAK_EVENT` to its own process group (it leads it: the hub's own
/// child, whose handle the hub holds), which reaches it where it shares the
/// hub's console; with none, its stop frame on the line asks it first.
fn ask_to_stop(pid: u32) {
    #[cfg(unix)]
    // SAFETY: a signal to the process this hub started.
    unsafe {
        libc::kill(pid as i32, libc::SIGTERM);
    }
    #[cfg(windows)]
    crate::win_os::send_ctrl_break(pid);
}

/// Ends the node this hub started: a SIGKILL; on Windows it is terminated.
fn make_stop(pid: u32) {
    #[cfg(unix)]
    // SAFETY: a signal to the process this hub started.
    unsafe {
        libc::kill(pid as i32, libc::SIGKILL);
    }
    #[cfg(windows)]
    crate::win_os::terminate_process(pid);
}

/// Sends `pid` a SIGTERM, waits up to `grace` for `gone`, then sends a
/// SIGKILL if it is still running (on Windows: [`ask_to_stop`], then
/// [`make_stop`]).
async fn term_then_kill(pid: u32, grace: Duration, mut gone: impl FnMut() -> bool) -> Ended {
    ask_to_stop(pid);
    let until = Instant::now() + grace;
    loop {
        if gone() {
            return Ended::Termed;
        }
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            break;
        }
        tokio::time::sleep(left.min(Duration::from_millis(20))).await;
    }
    make_stop(pid);
    Ended::Killed
}

struct Run {
    program: PathBuf,
    hub: String,
    id: NodeId,
    key_file: PathBuf,
    data: PathBuf,
    log: PathBuf,
    now: Arc<Mutex<LocalNow>>,
    /// Where the lifeline goes when the hub lets go of the node.
    let_go: Arc<Mutex<Option<tokio::process::ChildStdin>>>,
    /// Whether a node held elsewhere is connected ([`await_held_elsewhere`]).
    outbox: Outbox,
}

impl Run {
    fn set(&self, change: impl FnOnce(&mut LocalNow)) {
        change(&mut self.now.lock().unwrap_or_else(std::sync::PoisonError::into_inner));
    }

    fn command(&self) -> Result<tokio::process::Command, String> {
        std::fs::create_dir_all(&self.data).map_err(|err| format!("{}: {err}", self.data.display()))?;
        let out = std::fs::OpenOptions::new().create(true).append(true).open(&self.log).map_err(|err| format!("{}: {err}", self.log.display()))?;
        let err = out.try_clone().map_err(|err| err.to_string())?;
        let mut command = std::process::Command::new(&self.program);
        command
            .arg("run")
            .arg(EXIT_WITH_PARENT)
            .env("PILL_HUB", &self.hub)
            .env("PILL_NODE_ID", self.id.as_str())
            .env("PILL_NODE_KEY_FILE", &self.key_file)
            .env("PILL_NODE_DATA", &self.data)
            .env_remove("PILL_NODE_KEY")
            // The lifeline: its write end, kept in `keep` while the node
            // runs, is closed on `exec`. On Linux the pipe is made
            // close-on-exec at once, so only this hub holds it; on macOS
            // that is set just after, and a child another thread starts in
            // between could inherit it, so the node there also watches its
            // parent's pid.
            .stdin(Stdio::piped())
            .stdout(out)
            .stderr(err);
        // The person's own home, which the node only ever reads (their past
        // sessions, a skill's folder): named apart from `HOME`, so a test can
        // point it at a fixture without moving the process's home.
        let home = std::env::var_os("PILL_NODE_REAL_HOME").filter(|home| !home.is_empty()).or_else(|| std::env::var_os("HOME"));
        // Windows names a person's home `USERPROFILE`.
        #[cfg(windows)]
        let home = home.or_else(|| std::env::var_os("USERPROFILE").filter(|home| !home.is_empty()));
        match home {
            Some(home) => command.env("PILL_NODE_REAL_HOME", home),
            None => command.env_remove("PILL_NODE_REAL_HOME"),
        };
        // Never the hub's master key: the node, and every harness it runs,
        // has no use for it.
        crate::keys::kek::scrub(&mut command);
        // Nor a provider's client secret the hub was run with.
        crate::providers::scrub_client_secrets(&mut command);
        // A group of its own: a stop typed at the hub's terminal is the
        // hub's to pass on, so the node's cut turns are said first. On
        // Windows the watchdog's CTRL_BREAK to the hub's group never
        // reaches it; it shares the hub's console where there is one (the
        // hub's CTRL_BREAK reaches it), else it has no window
        // (`win_os::child_creation_flags`).
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(crate::win_os::child_creation_flags());
        }
        Ok(tokio::process::Command::from(command))
    }
}

/// Runs the node, and runs it again when it exits, until the hub stops or
/// lets go of it (`letting_go`: the node left running, its lifeline kept
/// in [`Run::let_go`]).
async fn keep(run: Run, mut stopping: watch::Receiver<bool>, mut letting_go: watch::Receiver<bool>) {
    let mut wait = Duration::from_secs(1);
    // The folder found held was said once, not at each look again.
    let mut said_held = false;
    // Quick looks left after a node held elsewhere went away.
    let mut quick = 0u32;
    loop {
        if *stopping.borrow() {
            return;
        }
        let began = Instant::now();
        let exit = match run.command().and_then(|mut command| command.spawn().map_err(|err| err.to_string())) {
            Ok(mut child) => {
                // Held, never written to, until the node has exited. Taken
                // out of `child`: tokio's `Child::wait` drops the stdin it
                // still holds before it waits, which would end the lifeline
                // at once and stop every node it starts.
                let lifeline = child.stdin.take();
                let pid = child.id();
                // `held_elsewhere` stays as it was until this start says
                // otherwise: a look again does not blind a stop meanwhile.
                run.set(|now| {
                    now.pid = pid;
                    now.starts += 1;
                });
                let mut settled = false;
                let status = loop {
                    tokio::select! {
                        status = child.wait() => break status,
                        _ = letting_go.wait_for(|go| *go) => {
                            // Left running: neither waited for nor killed (a
                            // child dropped is not), its lifeline kept.
                            *run.let_go.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = lifeline;
                            return;
                        }
                        // Still running a moment after its start: it holds
                        // the folder (one held elsewhere exits 3 at once),
                        // so the node that runs is this hub's own.
                        _ = tokio::time::sleep(OWN_AFTER), if !settled => {
                            settled = true;
                            run.set(|now| {
                                now.elsewhere = false;
                                now.held_elsewhere = false;
                            });
                        }
                    }
                };
                drop(lifeline);
                run.set(|now| now.pid = None);
                match status {
                    Ok(status) => {
                        // Held elsewhere, or a node of this hub's that ran
                        // and exited: the folder is free now.
                        let held = status.code() == Some(HELD_ELSEWHERE);
                        run.set(|now| {
                            now.last_exit = Some(status.to_string());
                            now.elsewhere = held;
                            now.held_elsewhere = held;
                        });
                        status.code()
                    }
                    Err(err) => {
                        run.set(|now| now.last_exit = Some(format!("it could not be waited for: {err}")));
                        None
                    }
                }
            }
            Err(err) => {
                run.set(|now| now.last_exit = Some(format!("it could not be started: {err}")));
                None
            }
        };
        let said = run.now.lock().unwrap_or_else(std::sync::PoisonError::into_inner).last_exit.clone().unwrap_or_default();
        if *stopping.borrow() {
            eprintln!("pill-hub: this machine's node stopped ({said})");
            return;
        }
        if exit == Some(HELD_ELSEWHERE) {
            if !said_held {
                eprintln!("pill-hub: another node already holds this machine's node folder; it is left to run");
                said_held = true;
            }
            // While that node is connected to this hub (one a hub before a
            // restart left running), nothing is started: it is looked at
            // again soon after its connection ends, so one that crashed is
            // replaced in moments; one not connected, every LOOK_AGAIN.
            if !await_held_elsewhere(&run.outbox, &run.id, &mut stopping, &mut quick).await {
                return;
            }
            continue;
        }
        said_held = false;
        quick = 0;
        let pause = {
            if began.elapsed() >= RAN_WELL {
                wait = Duration::from_secs(1);
            }
            eprintln!("pill-hub: this machine's node exited ({said}); it is started again in {} s", wait.as_secs());
            let this = wait;
            wait = (wait * 2).min(AGAIN_MOST);
            this
        };
        tokio::select! {
            _ = tokio::time::sleep(pause) => {}
            _ = stopping.changed() => return,
        }
    }
}

#[cfg(test)]
mod tests {
    // Some helpers serve Unix-only tests alone (a `/bin/sh` stand-in, modes,
    // signals): unused on other systems.
    #![cfg_attr(not(unix), allow(dead_code, unused_imports))]
    use super::*;

    /// This machine's node, paired the first time, takes its id from the
    /// hub's one generator ([`paired`]): bracketed in one frozen millisecond
    /// between two ULIDs the hub made one after the other, so no throwaway
    /// generator's id could fall between them; kept in the node's `id` file
    /// and paired in the record by that id.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_new_local_nodes_id_comes_from_the_hubs_generator() {
        use crate::Clock;
        let dir = std::env::temp_dir().join(format!("pill-hub-local-ids-{}-{}", std::process::id(), crate::now_ms()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let clock = Arc::new(crate::ManualClock::at(1_900_000_000_000));
        let config = Config::at(&dir);
        crate::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
        let hub = crate::Hub::start(config, clock.clone()).await.unwrap();
        assert!(hub.local.is_none(), "a hub with no node program pairs none of its own");
        let before = clock.now();
        let a = hub.way.fresh_ulid();
        let (id, _) = paired(&hub.config, &hub.record, &hub.keys, &hub.way.ids, clock.now()).await.unwrap().expect("paired, not revoked");
        let b = hub.way.fresh_ulid();
        assert_eq!(clock.now(), before, "the same millisecond throughout");
        let made = &id.as_str()[4..];
        assert!(a.as_str() < made && made < b.as_str(), "the node's id between the hub's: {a}, {id}, {b}");
        assert_eq!(id.made_at(), before, "made at the hub's clock: {id}");
        assert_eq!(std::fs::read_to_string(folder(&hub.config).join("id")).unwrap().trim(), id.as_str(), "kept as the node's id");
        assert!(hub.keys.node(&id).is_some_and(|node| !node.revoked), "paired in the record by that id");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// What a command is told to set or remove, by name.
    fn envs(command: &std::process::Command) -> Vec<(String, Option<String>)> {
        command
            .get_envs()
            .map(|(name, value)| (name.to_string_lossy().into_owned(), value.map(|value| value.to_string_lossy().into_owned())))
            .collect()
    }

    #[test]
    fn the_local_node_never_inherits_the_master_key() {
        let dir = std::env::temp_dir().join(format!("pill-local-env-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let run = Run {
            program: PathBuf::from("/usr/bin/env"),
            hub: "ws://127.0.0.1:1".into(),
            id: pill_proto::IdGen::new().id(1),
            key_file: dir.join("node.key"),
            data: dir.join("node"),
            log: dir.join("node.log"),
            now: Arc::default(),
            let_go: Arc::default(),
            outbox: Outbox::default(),
        };
        let command = run.command().unwrap();
        let args: Vec<_> = command.as_std().get_args().map(|arg| arg.to_string_lossy().into_owned()).collect();
        assert_eq!(args, ["run", EXIT_WITH_PARENT], "the node is started tied to this hub");
        let envs = envs(command.as_std());
        for name in crate::keys::kek::SECRET_ENV {
            assert!(envs.contains(&(name.to_owned(), None)), "{name} is passed on to the node: {envs:?}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A child that has said it is ready, so its SIGTERM handling is set.
    async fn ready_child(script: &str) -> tokio::process::Child {
        use tokio::io::AsyncBufReadExt;
        let mut child = tokio::process::Command::new("/bin/sh")
            .arg("-c")
            .arg(script)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let mut line = String::new();
        tokio::io::BufReader::new(child.stdout.take().unwrap()).read_line(&mut line).await.unwrap();
        assert_eq!(line.trim(), "ready");
        child
    }

    #[cfg(unix)]
    /// A drain's overrun: a node that exits on the SIGTERM is not killed; one
    /// that ignores it gets the whole grace, then a SIGKILL.
    #[tokio::test]
    async fn an_overrun_drain_sends_sigterm_then_after_the_grace_sigkill() {
        use std::os::unix::process::ExitStatusExt;
        let grace = Duration::from_millis(400);

        let mut polite = ready_child("echo ready; exec sleep 30").await;
        let pid = polite.id().unwrap();
        let began = Instant::now();
        let ended = term_then_kill(pid, grace, || matches!(polite.try_wait(), Ok(Some(_)))).await;
        assert_eq!(ended, Ended::Termed);
        assert!(began.elapsed() < grace, "a node that exits on the SIGTERM waited out the grace: {:?}", began.elapsed());
        assert_eq!(polite.wait().await.unwrap().signal(), Some(libc::SIGTERM));

        let mut stubborn = ready_child("trap '' TERM; echo ready; exec sleep 30").await;
        let pid = stubborn.id().unwrap();
        let began = Instant::now();
        let ended = term_then_kill(pid, grace, || matches!(stubborn.try_wait(), Ok(Some(_)))).await;
        assert_eq!(ended, Ended::Killed);
        assert!(began.elapsed() >= grace, "the SIGKILL came before the grace ran out: {:?}", began.elapsed());
        let status = tokio::time::timeout(Duration::from_secs(5), stubborn.wait()).await.expect("killed").unwrap();
        assert_eq!(status.signal(), Some(libc::SIGKILL));
    }

    #[cfg(unix)]
    /// A stand-in node: says its pid, reads its standard input (the
    /// lifeline) to the end, says so, and sleeps.
    fn stand_in(dir: &Path) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        std::fs::create_dir_all(dir).unwrap();
        let script = dir.join("node.sh");
        std::fs::write(
            &script,
            format!("#!/bin/sh\necho $$ > '{pid}.tmp' && mv '{pid}.tmp' '{pid}'\ncat >/dev/null\ntouch '{ended}'\nexec sleep 3600\n", pid = dir.join("pid").display(), ended = dir.join("ended").display()),
        )
        .unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        script
    }

    /// A [`LocalNode`] running `program` under `keep`, as `start` makes one
    /// (without the record), with `outbox`.
    fn local_node(dir: &Path, program: PathBuf, outbox: Outbox) -> LocalNode {
        let id: NodeId = IdGen::new().id(1);
        let now = Arc::new(Mutex::new(LocalNow { id: id.to_string(), ..LocalNow::default() }));
        let (stopping, stopped) = watch::channel(false);
        let (letting_go, let_go_asked) = watch::channel(false);
        let let_go = Arc::new(Mutex::new(None));
        let run = Run {
            program,
            hub: "unix:/nowhere".into(),
            id: id.clone(),
            key_file: dir.join("key"),
            data: dir.join("data"),
            log: dir.join("node.log"),
            now: now.clone(),
            let_go: let_go.clone(),
            outbox: outbox.clone(),
        };
        let task = tokio::spawn(keep(run, stopped, let_go_asked));
        LocalNode { id, now, stopping, letting_go, detached: AtomicBool::new(false), stopped: AtomicBool::new(false), let_go, outbox, task: Mutex::new(Some(task)) }
    }

    /// Kills the stand-in when the test ends, however it ends: its
    /// `sleep 3600` never outlives a failed assert.
    #[cfg(unix)]
    struct Reap(u32);

    #[cfg(unix)]
    impl Drop for Reap {
        fn drop(&mut self) {
            // SAFETY: a signal to the stand-in this test started.
            unsafe { libc::kill(self.0 as i32, libc::SIGKILL) };
        }
    }

    #[cfg(unix)]
    fn alive(pid: u32) -> bool {
        // SAFETY: signal 0 only asks whether the process is there.
        unsafe { libc::kill(pid as i32, 0) == 0 }
    }

    async fn until(what: &str, mut look: impl FnMut() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !look() {
            assert!(Instant::now() < deadline, "{what}: not within 10 s");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    /// Frames waiting on a connection's queue, as text.
    fn queued(rx: &mut tokio::sync::mpsc::Receiver<crate::outbox::Out>) -> Vec<String> {
        let mut out = Vec::new();
        while let Ok(item) = rx.try_recv() {
            out.push(match item {
                crate::outbox::Out::Frame(text) => text,
                crate::outbox::Out::Close(why) => format!("close:{why}"),
                crate::outbox::Out::Flush => "flush".into(),
            });
        }
        out
    }

    #[cfg(unix)]
    /// A restart's let-go: the node is neither told to stop nor signalled,
    /// nor started again; every stop after leaves it alone; and its
    /// lifeline ends only once the hub's last handle to it is gone.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_node_let_go_of_for_a_restart_is_never_stopped_and_its_lifeline_outlives_the_let_go() {
        let dir = std::env::temp_dir().join(format!("pill-local-detach-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let outbox = Outbox::default();
        let local = local_node(&dir, stand_in(&dir), outbox.clone());
        let (line, mut rx) = outbox.line();
        outbox.put(&local.id, 1, line);
        until("the stand-in, started", || local.now().pid.is_some() && dir.join("pid").exists()).await;
        let pid = local.now().pid.unwrap();
        let _reap = Reap(pid);

        local.detach().await;
        assert!(local.detached());
        local.stop("the hub is stopping").await;
        local.end_now(Duration::from_millis(100)).await;
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(alive(pid), "the node let go of is still running");
        assert_eq!(queued(&mut rx), Vec::<String>::new(), "no stop was sent to it");
        assert!(!dir.join("ended").exists(), "its lifeline is kept while the hub is");
        assert_eq!(local.now().starts, 1, "never started again");

        drop(local);
        until("the lifeline, ended with the hub's last handle", || dir.join("ended").exists()).await;
        assert!(alive(pid), "the end of the lifeline is the node's to take, not a signal");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    /// A node another process started (a hub before a restart left it) is
    /// told to stop over its connection, even one it makes only after the
    /// stop began (it was dialling again), and the stop waits for that
    /// connection to end. The mark that it may not be this hub's stays
    /// through each look again.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_stop_tells_a_node_held_elsewhere_even_mid_redial_and_waits_for_its_connection_to_end() {
        let dir = std::env::temp_dir().join(format!("pill-local-elsewhere-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // A node that exits 3 at once: another holds its folder.
        let script = dir.join("held.sh");
        std::fs::write(&script, "#!/bin/sh\nexit 3\n").unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        let outbox = Outbox::default();
        let local = Arc::new(local_node(&dir, script, outbox.clone()));
        until("the folder, found held elsewhere", || local.now().held_elsewhere).await;
        assert!(local.now().elsewhere);
        // A look again clears `held_elsewhere` for a moment; `elsewhere` stays.
        local.now.lock().unwrap().held_elsewhere = false;

        // The stop begins while the node is dialling again: no connection.
        let stopping = tokio::spawn({
            let local = local.clone();
            async move { local.stop("the hub is stopping").await }
        });
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(!stopping.is_finished(), "a stop waits for a node it could not tell yet");
        let (line, mut rx) = outbox.line();
        outbox.put(&local.id, 7, line);
        let mut said = Vec::new();
        until("the stop, sent on the new connection", || {
            said.extend(queued(&mut rx));
            !said.is_empty()
        })
        .await;
        assert!(said[0].contains("stop_node") && said[0].contains("the hub is stopping"), "{said:?}");
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(!stopping.is_finished(), "the stop waits while the node is connected");
        assert_eq!(queued(&mut rx), Vec::<String>::new(), "told once per connection");
        outbox.take(&local.id, 7);
        drop(rx);
        tokio::time::timeout(Duration::from_secs(2), stopping).await.expect("the stop ends once the node's connection has").unwrap();
        // The hub's stop after a drain's: one stop, never a second wait for
        // a node gone.
        let began = Instant::now();
        local.stop("the hub is stopping").await;
        assert!(began.elapsed() < Duration::from_millis(500), "a second stop waited {:?}", began.elapsed());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    /// A node held elsewhere and connected to this hub (adopted after a
    /// restart) is not probed while it stays connected; once its connection
    /// ends, the folder is looked at again within moments, not LOOK_AGAIN.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_connected_node_held_elsewhere_is_not_probed_and_is_replaced_soon_after_it_goes() {
        let dir = std::env::temp_dir().join(format!("pill-local-adopted-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("held.sh");
        std::fs::write(&script, "#!/bin/sh\nexit 3\n").unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        let outbox = Outbox::default();
        let id: NodeId = IdGen::new().id(1);
        let (line, rx) = outbox.line();
        outbox.put(&id, 1, line);
        let now = Arc::new(Mutex::new(LocalNow::default()));
        let (stopping, stopped) = watch::channel(false);
        let (_letting_go, let_go_asked) = watch::channel(false);
        let run = Run {
            program: script,
            hub: "unix:/nowhere".into(),
            id: id.clone(),
            key_file: dir.join("key"),
            data: dir.join("data"),
            log: dir.join("node.log"),
            now: now.clone(),
            let_go: Arc::default(),
            outbox: outbox.clone(),
        };
        let task = tokio::spawn(keep(run, stopped, let_go_asked));
        let starts = || now.lock().unwrap().starts;
        until("the first start, held elsewhere", || now.lock().unwrap().held_elsewhere).await;
        tokio::time::sleep(Duration::from_secs(3)).await;
        assert_eq!(starts(), 1, "nothing is started while the node held elsewhere is connected");
        assert!(now.lock().unwrap().held_elsewhere && now.lock().unwrap().elsewhere);
        // Its connection ends (it crashed): looked at again within moments.
        outbox.take(&id, 1);
        drop(rx);
        let gone = Instant::now();
        until("a start soon after it went", || starts() >= 2).await;
        assert!(gone.elapsed() < Duration::from_secs(5), "looked at again {:?} after it went", gone.elapsed());
        stopping.send_replace(true);
        let _ = tokio::time::timeout(Duration::from_secs(5), task).await;
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A node that never connects to hear its stop is waited for no longer
    /// than the time given.
    #[tokio::test]
    async fn a_stop_over_the_line_of_a_node_that_never_connects_gives_up_in_time() {
        let outbox = Outbox::default();
        let node: NodeId = IdGen::new().id(1);
        let frame = HubFrame::StopNode(StopNode { id: "stop:x".into(), reason: "the hub is stopping".into() });
        let began = Instant::now();
        assert_eq!(stop_over_its_line(&outbox, &node, &frame, Duration::from_millis(300)).await, LineStop::NeverConnected);
        assert!(began.elapsed() < Duration::from_secs(2));
        let (line, _rx) = outbox.line();
        outbox.put(&node, 1, line);
        assert_eq!(stop_over_its_line(&outbox, &node, &frame, Duration::from_millis(300)).await, LineStop::StillConnected);
    }

    /// The stop order carries this process's nonce, never its process id.
    #[test]
    fn a_stop_order_carries_this_processs_nonce_never_its_pid() {
        let node: NodeId = IdGen::new().id(1);
        let nonce = crate::files::process_nonce();
        let id = stop_id(&node, nonce);
        assert_eq!(id, format!("stop:{node}:{nonce}"));
        assert!(!id.ends_with(&format!(":{}", std::process::id())), "{id}");
    }
}
