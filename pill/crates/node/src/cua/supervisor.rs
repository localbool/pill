//! The embedded `cua-driver` daemon, run by the node as its own child.
//!
//! The daemon is spawned directly (`cua-driver serve --embedded --socket
//! <private socket>`), never through `open(1)` or LaunchServices, so macOS
//! charges what it does to the app the node runs in and asks no second
//! permission (cua-driver's `EMBEDDING.md`). It runs unrestricted, with its
//! approvals bypassed: the node is the one that decides who may use it.
//! Two MCP proxies speak to it, so neither changes the other's session:
//! - the agents' (`cua-driver mcp --socket …`) carries their calls. It serves
//!   the driver's packed tools (`apps`, `computer`, `browser`), which the
//!   driver does only for a proxy that is not embedded;
//! - the observer (`cua-driver mcp --embedded --legacy-mcp --socket …`)
//!   carries the node's own: the driver's health and permissions, and the
//!   screen for live frames. It serves the driver's whole registry.
//!
//! What the packed tools remember (the app selected, its window and capture,
//! the browser and its tabs) lives as long as the agents' connection. So each
//! hold of the desktop has a connection of its own
//! ([`CuaSupervisor::agent_for`]), ended with it
//! ([`CuaSupervisor::retire_agent`]) while the daemon runs on: no thread
//! meets another's.
//!
//! The daemon starts on first use ([`CuaSupervisor::agent`]), and each start
//! is a new generation. [`CuaSupervisor::restart`] ends the generation and
//! starts the next one: macOS keeps a process's permission answers for its
//! life, so permissions granted since are read only by a new daemon.
//! [`CuaSupervisor::stop`] ends it with nothing after.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use pill_proto::ThreadId;
use pill_proto::cua::{CuaPermission, CuaPermissionState, CuaPermissions, permission};
use serde_json::{Value, json};
use tokio::process::{Child, Command};

use super::mcp::{McpClient, McpError};

/// The environment the daemon is started with, every one of them: embedded
/// in the node's app, unrestricted, with no approval of its own.
pub const EMBEDDED_ENV: [(&str, &str); 3] =
    [("CUA_DRIVER_EMBEDDED", "1"), ("CUA_DRIVER_PERMISSION_MODE", "unrestricted"), ("CUA_DRIVER_DANGEROUSLY_BYPASS_APPROVALS", "1")];
/// The host's bundle id, named to the driver.
pub const HOST_BUNDLE_ENV: &str = "CUA_DRIVER_HOST_BUNDLE_ID";
/// Where the driver keeps its computer history and telemetry files (its
/// installation id included) in a folder of its own, under the node's. Its configuration
/// file is read from `$HOME/.cua-driver/config.json` whatever these say, the
/// one the person's own CuaDriver uses: so no agent may write it
/// (`set_config` is withheld, [`super::WITHHELD_TOOLS`]), and pill.dev sets
/// what it needs (the cursor) per session instead.
pub const HOME_ENV: &str = "CUA_DRIVER_RS_HOME";
pub const TELEMETRY_HOME_ENV: &str = "CUA_DRIVER_TELEMETRY_HOME";
/// pill.dev sends no telemetry and checks for nothing on its own: the
/// driver's analytics and update checks are switched off, every one.
pub const QUIET_ENV: [(&str, &str); 5] = [
    ("DO_NOT_TRACK", "1"),
    ("CUA_DRIVER_RS_TELEMETRY_ENABLED", "0"),
    ("CUA_TELEMETRY_ENABLED", "false"),
    ("CUA_TELEMETRY", "0"),
    ("CUA_DRIVER_RS_UPDATE_CHECK", "false"),
];
/// The node's own variables the driver is given, and nothing else: what a
/// process needs to find its user, its temporary folder, its language and
/// its display. Everything else (the node's secrets, a `CUA_DRIVER_*` the
/// person set for their own driver, proxies, tokens) stays out.
pub const INHERITED_ENV: [&str; 37] = [
    "PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "TMP", "TEMP", "LANG", "LANGUAGE", "TZ",
    // Linux displays, desktops (KDE, GNOME: how the driver finds its way
    // into them), accessibility bus, and the person's own say on Wayland.
    "DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "XDG_SESSION_TYPE", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS",
    "XDG_CURRENT_DESKTOP", "XDG_SESSION_DESKTOP", "DESKTOP_SESSION", "NO_AT_BRIDGE", "CUA_DRIVER_RS_ENABLE_WAYLAND",
    // The person's own say in how the driver has apps turn accessibility on.
    "CUA_DRIVER_RS_DISABLE_A11Y_ADVERTISE", "CUA_DRIVER_RS_A11Y_ADVERTISE_MODE",
    // Wayland compositors' own IPC sockets (Hyprland, Sway, niri, Umbriel):
    // how the driver lists and focuses their windows. It trusts one only when
    // its peer is the compositor serving WAYLAND_DISPLAY.
    "HYPRLAND_INSTANCE_SIGNATURE", "SWAYSOCK", "NIRI_SOCKET", "UMBRIEL_SOCKET",
    // Windows.
    "SYSTEMROOT", "WINDIR", "LOCALAPPDATA", "APPDATA", "USERPROFILE", "COMSPEC", "PATHEXT", "PROGRAMDATA",
    // macOS.
    "__CF_USER_TEXT_ENCODING",
];

/// Whether the node's variable `name` is one the driver is given.
pub fn inherited(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    INHERITED_ENV.contains(&upper.as_str()) || upper.starts_with("LC_")
}

/// The longest line the driver reads on the agents' connection, its newline
/// counted (cua-driver's `live/transport.rs`): it hangs up on a longer one.
/// The observer's may be 1 MiB, and the node's own calls are short.
pub const AGENT_LINE_MOST: usize = 65_536;

/// How long a new daemon has to make its socket.
const READY: Duration = Duration::from_secs(10);
/// How long the MCP handshake and a status call are given.
const HANDSHAKE: Duration = Duration::from_secs(15);
/// How long a daemon asked to stop has before it is killed.
const STOP_GRACE: Duration = Duration::from_secs(3);
/// `CREATE_NO_WINDOW`: a console program started with no console window.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Whether the daemon's socket is a Windows named pipe (`\\.\pipe\…`): no
/// file, and its parent (`\\.\pipe`) no folder.
pub fn is_named_pipe(socket: &Path) -> bool {
    let socket = socket.to_string_lossy();
    socket.len() > PIPE_PREFIX.len() && socket.get(..PIPE_PREFIX.len()).is_some_and(|prefix| prefix.eq_ignore_ascii_case(PIPE_PREFIX))
}

const PIPE_PREFIX: &str = r"\\.\pipe\";

/// How the daemon is started.
#[derive(Clone, Debug)]
pub struct DriverConfig {
    /// The bundled driver. None: computer use is not available here.
    pub binary: Option<PathBuf>,
    pub socket: PathBuf,
    /// Where the daemon's output goes, and its process id is kept.
    pub run_dir: PathBuf,
    pub host_bundle_id: Option<String>,
    /// The driver's own home (`CUA_DRIVER_RS_HOME`): a private folder of
    /// the node's.
    pub home: PathBuf,
}

/// One of the driver's processes a generation runs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Part {
    Daemon,
    /// The node's own proxy: the driver's whole registry.
    Observer,
    /// The agents' proxy: the driver's packed tools.
    Agent,
}

impl DriverConfig {
    /// The whole environment of the daemon and the observer, from the node's
    /// own (`inherited_from`): only [`INHERITED_ENV`], then embedded,
    /// unrestricted and unasked, no telemetry and no update check, its own
    /// home, and the host's bundle id.
    pub fn env(&self, inherited_from: impl IntoIterator<Item = (String, String)>) -> Vec<(String, String)> {
        let mut env = self.agent_env(inherited_from);
        env.extend(EMBEDDED_ENV.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())));
        env
    }

    /// The agents' proxy's: [`Self::env`] with nothing of
    /// [`EMBEDDED_ENV`]. Embedded, a proxy serves no packed tools; and what
    /// a call may do is the daemon's to say, never its proxy's.
    pub fn agent_env(&self, inherited_from: impl IntoIterator<Item = (String, String)>) -> Vec<(String, String)> {
        let mut env: Vec<(String, String)> = inherited_from.into_iter().filter(|(name, _)| inherited(name)).collect();
        env.extend(QUIET_ENV.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())));
        env.push((HOME_ENV.to_owned(), self.home.to_string_lossy().into_owned()));
        env.push((TELEMETRY_HOME_ENV.to_owned(), self.home.to_string_lossy().into_owned()));
        if let Some(id) = &self.host_bundle_id {
            env.push((HOST_BUNDLE_ENV.to_owned(), id.clone()));
        }
        env
    }

    /// What `part` is started with. The daemon ends when its stdin closes
    /// (`--parent-liveness-stdio`): the node holds that pipe open, so a node
    /// that dies, however it dies, takes its daemon with it. Without
    /// `highlight` it draws no agent cursor at all (`--no-overlay`): the
    /// packed tools take no such setting for a session of theirs.
    fn args(&self, part: Part, highlight: bool) -> Vec<String> {
        let mut args: Vec<String> = match part {
            Part::Daemon => vec!["serve".into(), "--embedded".into(), "--parent-liveness-stdio".into()],
            Part::Observer => vec!["mcp".into(), "--embedded".into(), "--legacy-mcp".into()],
            Part::Agent => vec!["mcp".into()],
        };
        args.extend(["--socket".into(), self.socket.to_string_lossy().into_owned()]);
        match part {
            Part::Daemon if !highlight => args.push("--no-overlay".into()),
            // An agent may bring an app forward when it asks to (`focus`);
            // what it does otherwise stays in the background.
            Part::Agent => args.extend(["--allow-foreground".into(), "--image-format".into(), "jpeg".into()]),
            _ => {}
        }
        args
    }

    fn command(&self, binary: &Path, part: Part, highlight: bool) -> Command {
        let mut command = Command::new(binary);
        command.args(self.args(part, highlight));
        let node_env = std::env::vars();
        command.env_clear().envs(if part == Part::Agent { self.agent_env(node_env) } else { self.env(node_env) });
        command.stdin(Stdio::null()).kill_on_drop(true);
        // A console program started from a node with no console of its own
        // (a service, the tray app) would show a window of its own for each.
        #[cfg(windows)]
        command.creation_flags(CREATE_NO_WINDOW);
        command
    }

    fn pid_file(&self) -> PathBuf {
        self.run_dir.join("cua-driver.pid")
    }
}

/// What the running driver said of itself.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct DriverReport {
    pub driver_version: Option<String>,
    pub bundle_identity: Option<String>,
    pub attribution: Option<String>,
    pub permissions: CuaPermissions,
}

struct Running {
    generation: u64,
    /// The daemon and both proxies, as one (`KILL_ON_JOB_CLOSE`): a
    /// generation dropped, or a node that dies, takes all three with it.
    #[cfg(windows)]
    job: Option<zeron_harness::windows_process::Job>,
    daemon: Child,
    /// The daemon's stdin, held open for its life (`--parent-liveness-stdio`).
    _liveness: Option<tokio::process::ChildStdin>,
    agent_proxy: Child,
    observer_proxy: Child,
    agent: Arc<McpClient>,
    observer: Arc<McpClient>,
    /// The hold of the desktop the agents' connection serves: none until a
    /// hold's first call.
    agent_hold: Option<Hold>,
    /// Whether this daemon draws the agent's cursor.
    highlight: bool,
}

/// One thread's hold of the desktop, by its number: a later hold's is
/// higher.
pub type Hold = (ThreadId, u64);

impl Running {
    /// Still up: the daemon lives and both proxies still answer.
    fn alive(&mut self) -> bool {
        matches!(self.daemon.try_wait(), Ok(None)) && !self.agent.closed() && !self.observer.closed()
    }
}

pub struct CuaSupervisor {
    config: DriverConfig,
    /// Whether a daemon may start: read under the lock that starts one, so
    /// computer use turned off can never race a late call into a start.
    allowed: AtomicBool,
    /// Whether the daemon is to draw the agent's cursor: a daemon started
    /// otherwise is restarted once no thread has the desktop.
    highlight: AtomicBool,
    running: tokio::sync::Mutex<Option<Running>>,
    /// Held for each call on the observer: it takes one at a time and
    /// refuses another, so a live frame never costs a look at the
    /// permissions its answer.
    observing: tokio::sync::Mutex<()>,
    generation: AtomicU64,
    last_error: Mutex<Option<String>>,
    report: Mutex<DriverReport>,
    /// When the running generation started (the node's clock): a grant the
    /// OS gave after it reaches only the next one.
    started_at: Mutex<Option<pill_proto::Millis>>,
}

impl CuaSupervisor {
    pub fn new(config: DriverConfig) -> Self {
        Self {
            config,
            allowed: AtomicBool::new(false),
            highlight: AtomicBool::new(true),
            running: tokio::sync::Mutex::new(None),
            observing: tokio::sync::Mutex::new(()),
            generation: AtomicU64::new(0),
            last_error: Mutex::new(None),
            report: Mutex::new(DriverReport::default()),
            started_at: Mutex::new(None),
        }
    }

    /// When the generation running now started, if one runs.
    pub fn started_at(&self) -> Option<pill_proto::Millis> {
        if !self.running() {
            return None;
        }
        *self.started_at.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn config(&self) -> &DriverConfig {
        &self.config
    }

    /// Whether a daemon may start (computer use is on, and the hub speaks
    /// it). Set before [`Self::stop`]: a start after it is refused.
    pub fn set_allowed(&self, allowed: bool) {
        self.allowed.store(allowed, Ordering::Release);
    }

    /// Whether a daemon started from now on draws the agent's cursor.
    pub fn set_cursor_highlight(&self, highlight: bool) {
        self.highlight.store(highlight, Ordering::Release);
    }

    /// The daemon running was started with the other cursor setting: only a
    /// restart applies the present one. False while it is being started or
    /// ended.
    pub fn cursor_waits(&self) -> bool {
        self.running.try_lock().is_ok_and(|mut running| running.as_mut().is_some_and(|now| now.alive() && self.cursor_stale(now)))
    }

    fn cursor_stale(&self, now: &Running) -> bool {
        now.highlight != self.highlight.load(Ordering::Acquire)
    }

    /// The bundled driver was found.
    pub fn available(&self) -> bool {
        self.config.binary.is_some()
    }

    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::Acquire)
    }

    pub fn last_error(&self) -> Option<String> {
        self.last_error.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clone()
    }

    fn set_error(&self, error: Option<String>) {
        *self.last_error.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = error;
    }

    pub fn report(&self) -> DriverReport {
        self.report.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clone()
    }

    /// A daemon runs now (as last seen).
    pub fn running(&self) -> bool {
        self.running.try_lock().map(|mut running| running.as_mut().is_some_and(Running::alive)).unwrap_or(true)
    }

    /// A daemon runs in `running`: the one there, or one started now.
    async fn up(&self, running: &mut Option<Running>) -> Result<(), String> {
        if !self.allowed.load(Ordering::Acquire) {
            return Err("Computer use is turned off on this machine.".into());
        }
        if let Some(now) = running.as_mut() {
            if now.alive() {
                return Ok(());
            }
            tracing::warn!(generation = now.generation, "the computer-use driver ended by itself: it is started again");
        }
        self.end_in(running).await;
        self.start(running).await
    }

    /// Ends the generation in `running`, if one is there.
    async fn end_in(&self, running: &mut Option<Running>) {
        if let Some(gone) = running.take() {
            Self::end(gone, &self.config).await;
        }
    }

    /// The agents' client of the running daemon, started first if need be,
    /// with its generation: whichever hold it serves, and taken for none. For
    /// what is every thread's (the list of tools); a call is made on
    /// [`Self::agent_for`]'s.
    pub async fn agent(&self) -> Result<(u64, Arc<McpClient>), String> {
        let mut running = self.running.lock().await;
        self.up(&mut running).await?;
        Self::agent_of(&running)
    }

    fn agent_of(running: &Option<Running>) -> Result<(u64, Arc<McpClient>), String> {
        running.as_ref().map(|now| (now.generation, now.agent.clone())).ok_or_else(|| "the computer-use driver is not running".to_owned())
    }

    /// The agents' client for `hold`'s calls, the daemon started first if
    /// need be, with its generation: the same connection for as long as the
    /// hold lasts, and never one another hold used. None once a later hold
    /// has the desktop: a call that comes late never takes it from under
    /// that one.
    pub async fn agent_for(&self, hold: &Hold) -> Result<Option<(u64, Arc<McpClient>)>, String> {
        let mut running = self.running.lock().await;
        self.up(&mut running).await?;
        let serves = running.as_ref().and_then(|now| now.agent_hold.clone());
        if serves.as_ref().is_some_and(|(_, at)| *at > hold.1) {
            return Ok(None);
        }
        if serves.as_ref() != Some(hold) {
            if running.as_ref().is_some_and(|now| self.cursor_stale(now)) {
                // Between two holds: the cursor setting waited for this.
                self.end_in(&mut running).await;
            } else if serves.is_some() {
                self.recycle_agent(&mut running).await;
            }
            self.up(&mut running).await?;
            if let Some(now) = running.as_mut() {
                now.agent_hold = Some(hold.clone());
            }
        }
        Self::agent_of(&running).map(Some)
    }

    /// The agents' client while it still serves one of `holds`, with its
    /// generation: never starting anything.
    pub async fn agent_serving(&self, holds: &[Hold]) -> Option<(u64, Arc<McpClient>)> {
        let mut running = self.running.lock().await;
        let now = running.as_mut().filter(|now| now.agent_hold.as_ref().is_some_and(|hold| holds.contains(hold)))?;
        now.alive().then(|| (now.generation, now.agent.clone()))
    }

    /// `holds` have ended: the agents' connection, if it served one of them,
    /// is ended, and with it the app selected, its capture and the browser's
    /// session. A new one is made ready for the next hold; but when the cursor
    /// setting waits for a restart, the daemon is stopped, and that hold's
    /// first call starts it as it is set.
    pub async fn retire_agent(&self, holds: &[Hold]) {
        let mut running = self.running.lock().await;
        let serves = |now: &Running| now.agent_hold.as_ref().is_some_and(|hold| holds.contains(hold));
        if !running.as_mut().is_some_and(|now| serves(now) && now.alive()) {
            return;
        }
        if running.as_ref().is_some_and(|now| self.cursor_stale(now)) {
            self.end_in(&mut running).await;
        } else {
            self.recycle_agent(&mut running).await;
        }
    }

    /// Ends the agents' proxy and starts another to the same daemon. When
    /// none starts, the whole generation is ended, for the next call to
    /// start afresh.
    async fn recycle_agent(&self, running: &mut Option<Running>) {
        let (Some(now), Some(binary)) = (running.as_mut(), self.config.binary.as_ref()) else { return };
        now.agent_hold = None;
        crate::tasks::kill_within(&mut now.agent_proxy, crate::tasks::REAP).await;
        #[cfg(windows)]
        let job = now.job.as_ref();
        #[cfg(not(windows))]
        let job = None;
        match self.proxy(Part::Agent, binary, &mut now.daemon, job).await {
            Ok((proxy, client)) => {
                now.agent_proxy = proxy;
                now.agent = client;
            }
            Err(why) => {
                tracing::warn!(generation = now.generation, "the computer-use driver took no new connection: it is stopped, and started again by the next call: {why}");
                self.end_in(running).await;
            }
        }
    }

    /// The node's own client, for live frames: only of a daemon already
    /// running, never starting one.
    pub async fn observer(&self) -> Option<Arc<McpClient>> {
        let mut running = self.running.lock().await;
        let now = running.as_mut()?;
        now.alive().then(|| now.observer.clone())
    }

    /// The node's own client and its generation, its daemon started first if
    /// need be.
    pub async fn observer_started(&self) -> Result<(u64, Arc<McpClient>), String> {
        let mut running = self.running.lock().await;
        self.up(&mut running).await?;
        running.as_ref().map(|now| (now.generation, now.observer.clone())).ok_or_else(|| "the computer-use driver is not running".to_owned())
    }

    /// The observer for the holder's calls alone, once nothing else uses it.
    pub async fn observe(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.observing.lock().await
    }

    /// The observer for the holder's calls alone, if nothing uses it now.
    pub fn try_observe(&self) -> Option<tokio::sync::MutexGuard<'_, ()>> {
        self.observing.try_lock().ok()
    }

    async fn start(&self, slot: &mut Option<Running>) -> Result<(), String> {
        let Some(binary) = self.config.binary.clone() else {
            return Err("computer use is not available here: the bundled cua-driver was not found".into());
        };
        // Marked before the spawn: a grant seen after this may have come
        // after the daemon read its permissions.
        let starting = crate::node::now_ms();
        match self.spawn(&binary).await {
            Ok(running) => {
                *self.started_at.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = Some(starting);
                *slot = Some(running);
                self.set_error(None);
                Ok(())
            }
            Err(why) => {
                tracing::warn!("the computer-use driver did not start: {why}");
                self.set_error(Some(why.clone()));
                Err(why)
            }
        }
    }

    async fn spawn(&self, binary: &Path) -> Result<Running, String> {
        let config = &self.config;
        let pipe = is_named_pipe(&config.socket);
        super::discover::private_dir(&config.run_dir).map_err(|err| format!("its folder: {err}"))?;
        if !pipe && let Some(dir) = config.socket.parent().filter(|dir| *dir != config.run_dir) {
            super::discover::private_dir(dir).map_err(|err| format!("its socket's folder: {err}"))?;
        }
        stop_left_behind(&config.pid_file(), binary, &config.socket);
        // A socket an earlier daemon left would read as ready at once (a
        // named pipe goes with the process that made it).
        if !pipe {
            let _ = std::fs::remove_file(&config.socket);
        }
        #[cfg(windows)]
        let job = match zeron_harness::windows_process::Job::new() {
            Ok(job) => Some(job),
            Err(err) => {
                tracing::warn!(error = %err, "no job object for the computer-use driver: its processes are ended one by one");
                None
            }
        };
        let generation = self.generation.fetch_add(1, Ordering::AcqRel) + 1;
        let log = std::fs::OpenOptions::new().create(true).append(true).open(config.run_dir.join("cua-driver.log")).map_err(|err| format!("its log: {err}"))?;
        let err_log = log.try_clone().map_err(|err| format!("its log: {err}"))?;
        // Spawned directly: the daemon stays in the node's app's chain of
        // responsibility for what it does.
        super::discover::private_dir(&config.home).map_err(|err| format!("its home: {err}"))?;
        let highlight = self.highlight.load(Ordering::Acquire);
        let mut command = config.command(binary, Part::Daemon, highlight);
        command.stdin(Stdio::piped()).stdout(Stdio::from(log)).stderr(Stdio::from(err_log));
        let mut daemon = crate::process::with_spawn_lock(|| command.spawn()).map_err(|err| format!("{}: {err}", binary.display()))?;
        #[cfg(windows)]
        contain(job.as_ref(), &daemon, "daemon");
        let liveness = daemon.stdin.take();
        if let Some(pid) = daemon.id() {
            let _ = std::fs::write(config.pid_file(), pid.to_string());
        }
        let deadline = tokio::time::Instant::now() + READY;
        loop {
            if socket_ready(&config.socket) {
                break;
            }
            if let Ok(Some(status)) = daemon.try_wait() {
                return Err(format!("the daemon ended at start ({status}); see {}", config.run_dir.join("cua-driver.log").display()));
            }
            if tokio::time::Instant::now() >= deadline {
                crate::tasks::kill_within(&mut daemon, crate::tasks::REAP).await;
                return Err(format!("the daemon made no socket within {} seconds", READY.as_secs()));
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        #[cfg(windows)]
        let job_ref = job.as_ref();
        #[cfg(not(windows))]
        let job_ref = None;
        let (agent_proxy, agent) = match self.proxy(Part::Agent, binary, &mut daemon, job_ref).await {
            Ok(pair) => pair,
            Err(why) => {
                crate::tasks::kill_within(&mut daemon, crate::tasks::REAP).await;
                return Err(why);
            }
        };
        let (observer_proxy, observer) = match self.proxy(Part::Observer, binary, &mut daemon, job_ref).await {
            Ok(pair) => pair,
            Err(why) => {
                let mut agent_proxy = agent_proxy;
                crate::tasks::kill_within(&mut agent_proxy, crate::tasks::REAP).await;
                crate::tasks::kill_within(&mut daemon, crate::tasks::REAP).await;
                return Err(why);
            }
        };
        tracing::info!(generation, binary = %binary.display(), socket = %config.socket.display(), "the computer-use driver runs, embedded");
        Ok(Running {
            generation,
            #[cfg(windows)]
            job,
            daemon,
            _liveness: liveness,
            agent_proxy,
            observer_proxy,
            agent,
            observer,
            agent_hold: None,
            highlight,
        })
    }

    /// A proxy (`part`) to the generation's `daemon`, its handshake done.
    async fn proxy(&self, part: Part, binary: &Path, daemon: &mut Child, job: Option<&ProcessJob>) -> Result<(Child, Arc<McpClient>), String> {
        // Never to a daemon that is gone: the agents' proxy, not embedded,
        // would open the person's own CuaDriver.app on this socket (macOS).
        if !matches!(daemon.try_wait(), Ok(None)) || !socket_ready(&self.config.socket) {
            return Err("the daemon ended before its MCP proxy started".into());
        }
        let mut command = self.config.command(binary, part, true);
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        let mut proxy = crate::process::with_spawn_lock(|| command.spawn()).map_err(|err| format!("its MCP proxy: {err}"))?;
        #[cfg(windows)]
        contain(job, &proxy, "MCP proxy");
        #[cfg(not(windows))]
        let _ = job;
        let (Some(stdin), Some(stdout)) = (proxy.stdin.take(), proxy.stdout.take()) else {
            crate::tasks::kill_within(&mut proxy, crate::tasks::REAP).await;
            return Err("its MCP proxy has no pipes".into());
        };
        let line_most = if part == Part::Agent { AGENT_LINE_MOST } else { usize::MAX };
        let client = McpClient::over_lines(stdout, stdin, line_most);
        if let Err(err) = client.initialize(HANDSHAKE).await {
            crate::tasks::kill_within(&mut proxy, crate::tasks::REAP).await;
            return Err(format!("its MCP proxy did not start: {err}"));
        }
        Ok((proxy, client))
    }

    /// Ends a generation: proxies first, then the daemon, asked (its stdin
    /// closed, which `--parent-liveness-stdio` ends it on, and on Unix
    /// SIGTERM) then killed, with its whole job on Windows; its socket and
    /// process id file go.
    async fn end(mut running: Running, config: &DriverConfig) {
        crate::tasks::kill_within(&mut running.agent_proxy, crate::tasks::REAP).await;
        crate::tasks::kill_within(&mut running.observer_proxy, crate::tasks::REAP).await;
        drop(running._liveness.take());
        #[cfg(unix)]
        if let Some(pid) = running.daemon.id() {
            // SAFETY: a plain signal to the daemon this node started.
            unsafe {
                libc::kill(pid as i32, libc::SIGTERM);
            }
        }
        if tokio::time::timeout(STOP_GRACE, running.daemon.wait()).await.is_err() {
            #[cfg(windows)]
            if let Some(job) = &running.job
                && let Err(err) = job.terminate()
            {
                tracing::warn!(error = %err, "the computer-use driver's job could not be ended");
            }
            crate::tasks::kill_within(&mut running.daemon, crate::tasks::REAP).await;
        }
        if !is_named_pipe(&config.socket) {
            let _ = std::fs::remove_file(&config.socket);
        }
        let _ = std::fs::remove_file(config.pid_file());
        tracing::info!(generation = running.generation, "the computer-use driver stopped");
    }

    /// Stops the daemon, if it runs. Nothing starts it again but a call.
    pub async fn stop(&self) {
        let taken = self.running.lock().await.take();
        if let Some(running) = taken {
            // Off the lock: a status asked meanwhile sees none running.
            Self::end(running, &self.config).await;
        }
    }

    /// Ends this generation and starts the next one at once. Its number.
    pub async fn restart(&self) -> Result<u64, String> {
        let mut running = self.running.lock().await;
        self.end_in(&mut running).await;
        self.up(&mut running).await?;
        Ok(self.generation())
    }

    /// Asks the running daemon how it stands: its version, who it runs as,
    /// and the OS permissions, on the observer (the agents' connection is the
    /// holder's, and lists no tool for it). Starts it when `start` says so. What it last said, while the
    /// observer waits for the person ([`Self::prompt_permissions`]).
    pub async fn probe(&self, start: bool) -> Option<DriverReport> {
        let client = if start { self.observer_started().await.ok()?.1 } else { self.observer().await? };
        let Ok(_one) = tokio::time::timeout(HANDSHAKE, self.observing.lock()).await else { return Some(self.report()) };
        let health = client.request("tools/call", json!({ "name": "health_report", "arguments": { "include": ["binary_version", "bundle_identity"] } }), HANDSHAKE).await;
        // Read only: `prompt: false` said, never left to a driver's default
        // (older drivers raised the system's dialogs unless told not to).
        let permissions = client.request("tools/call", json!({ "name": "check_permissions", "arguments": { "prompt": false } }), HANDSHAKE).await;
        let report = read_report(health.as_ref().ok(), permissions.as_ref().ok(), crate::node::now_ms());
        if let (Err(err), Err(_)) = (&health, &permissions)
            && !matches!(err, McpError::Server { .. })
        {
            self.set_error(Some(format!("the driver did not say how it stands: {err}")));
        }
        *self.report.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = report.clone();
        Some(report)
    }

    /// Has the driver raise the system's own questions for what it lacks
    /// (`check_permissions` with `prompt: true`): the Wayland portal's
    /// screen and input grant, which only the process that uses it can ask
    /// for. Starts the daemon when computer use is on; refused when it is
    /// off. What it reports after is kept.
    pub async fn prompt_permissions(&self) -> Result<DriverReport, String> {
        let (_, client) = self.observer_started().await?;
        let _one = self.observing.lock().await;
        let asked = client
            .request("tools/call", json!({ "name": "check_permissions", "arguments": { "prompt": true, "probe_direct_capture": false } }), Duration::from_secs(120))
            .await
            .map_err(|err| err.to_string())?;
        let mut report = self.report();
        report.permissions = read_report(None, Some(&asked), crate::node::now_ms()).permissions;
        *self.report.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = report.clone();
        Ok(report)
    }
}

/// The socket is there to connect to.
fn socket_ready(socket: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::FileTypeExt;
        std::fs::metadata(socket).is_ok_and(|meta| meta.file_type().is_socket() || meta.is_file())
    }
    #[cfg(windows)]
    {
        pipe_ready(socket)
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = socket;
        false
    }
}

/// The job a generation's processes are put in: Windows' alone.
#[cfg(windows)]
type ProcessJob = zeron_harness::windows_process::Job;
#[cfg(not(windows))]
type ProcessJob = std::convert::Infallible;

#[cfg(windows)]
#[link(name = "kernel32")]
unsafe extern "system" {
    fn WaitNamedPipeW(name: *const u16, timeout: u32) -> i32;
    fn AssignProcessToJobObject(job: *mut core::ffi::c_void, process: *mut core::ffi::c_void) -> i32;
    fn GetLastError() -> u32;
}

/// Whether the daemon has made its named pipe: one there, even busy with
/// another connection or with none free this moment, is ready; none yet
/// (`ERROR_FILE_NOT_FOUND`) or any other answer is not.
#[cfg(windows)]
fn pipe_ready(socket: &Path) -> bool {
    use std::os::windows::ffi::OsStrExt;
    /// `NMPWAIT_NOWAIT`: answer at once.
    const NOWAIT: u32 = 1;
    let name: Vec<u16> = socket.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    // SAFETY: a NUL-ended name alive for the call; GetLastError reads this
    // thread's own last error right after it.
    let (ok, error) = unsafe { (WaitNamedPipeW(name.as_ptr(), NOWAIT), GetLastError()) };
    ok != 0 || pipe_exists(error)
}

/// Whether `WaitNamedPipeW`'s error says the pipe is there: it timed out
/// waiting for a free instance (`ERROR_SEM_TIMEOUT`) or every instance is
/// busy (`ERROR_PIPE_BUSY`).
#[cfg_attr(not(windows), allow(dead_code))]
fn pipe_exists(error: u32) -> bool {
    const ERROR_SEM_TIMEOUT: u32 = 121;
    const ERROR_PIPE_BUSY: u32 = 231;
    matches!(error, ERROR_SEM_TIMEOUT | ERROR_PIPE_BUSY)
}

/// Puts `child` in the generation's job, if it has one; a host that
/// refuses (an old Windows without nested jobs) leaves it to be ended on
/// its own, as the job's absence does.
#[cfg(windows)]
fn contain(job: Option<&ProcessJob>, child: &Child, what: &str) {
    use std::os::windows::io::AsRawHandle;
    let (Some(job), Some(process)) = (job, child.raw_handle()) else { return };
    // SAFETY: the job's handle and the child's process handle, both alive
    // for the call.
    if unsafe { AssignProcessToJobObject(job.as_handle().as_raw_handle(), process) } == 0 {
        tracing::warn!(error = %std::io::Error::last_os_error(), "the computer-use driver's {what} was not put in its job");
    }
}

/// A daemon an earlier run of the node left (it crashed, or was killed
/// before its daemon saw its stdin close): stopped, but only when the
/// process id it kept is still that daemon: this driver's program, run as
/// `serve --embedded … --socket <this node's socket>`. A process that has
/// the id since (the person's own CuaDriver, anything else) is left alone.
fn stop_left_behind(pid_file: &Path, binary: &Path, socket: &Path) {
    let Some(pid) = std::fs::read_to_string(pid_file).ok().and_then(|text| text.trim().parse::<u32>().ok()) else { return };
    let _ = std::fs::remove_file(pid_file);
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    let pids = [sysinfo::Pid::from_u32(pid)];
    let mut system = System::new();
    system.refresh_processes_specifics(ProcessesToUpdate::Some(&pids), ProcessRefreshKind::new().with_exe(UpdateKind::Always).with_cmd(UpdateKind::Always));
    let Some(process) = system.process(pids[0]) else { return };
    let cmd: Vec<String> = process.cmd().iter().map(|arg| arg.to_string_lossy().into_owned()).collect();
    if is_our_daemon(process.exe(), &cmd, binary, socket) {
        tracing::info!(pid, "a computer-use driver an earlier run left was stopped");
        process.kill();
    }
}

/// Whether a process (its program and its arguments) is this node's daemon.
fn is_our_daemon(exe: Option<&Path>, cmd: &[String], binary: &Path, socket: &Path) -> bool {
    let real = |path: &Path| std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let same_program = exe.is_some_and(|exe| real(exe) == real(binary));
    let socket = socket.to_string_lossy();
    let has = |flag: &str| cmd.iter().any(|arg| arg == flag);
    let socket_named = cmd.windows(2).any(|pair| pair[0] == "--socket" && pair[1] == socket);
    same_program && has("serve") && has("--embedded") && socket_named
}

/// The structured part of a tool's result: `structuredContent`, else the
/// JSON of its first text.
fn structured(result: &Value) -> Value {
    if let Some(found) = result.get("structuredContent").filter(|found| found.is_object()) {
        return found.clone();
    }
    result
        .get("content")
        .and_then(Value::as_array)
        .and_then(|parts| parts.iter().find_map(|part| part.get("text").and_then(Value::as_str).and_then(|text| serde_json::from_str::<Value>(text).ok())))
        .unwrap_or(Value::Null)
}

/// What `health_report` and `check_permissions` said, read.
pub fn read_report(health: Option<&Value>, permissions: Option<&Value>, now: pill_proto::Millis) -> DriverReport {
    read_report_on(health, permissions, now, cfg!(windows))
}

/// [`read_report`] as on Windows (`windows`) or not: Windows' own keys
/// (`elevated`, `integrity_level`, `desktop_session`) are read only on
/// Windows, so a driver elsewhere never adds rows beside the node's own
/// probe of its system.
fn read_report_on(health: Option<&Value>, permissions: Option<&Value>, now: pill_proto::Millis, windows: bool) -> DriverReport {
    let mut report = DriverReport::default();
    if let Some(health) = health.map(structured) {
        report.driver_version = health.get("driver_version").and_then(Value::as_str).map(str::to_owned);
        if let Some(identity) = health.get("checks").and_then(Value::as_array).and_then(|checks| checks.iter().find(|check| check["name"] == "bundle_identity")) {
            let data = &identity["data"];
            report.bundle_identity = data
                .get("bundle_identifier")
                .and_then(Value::as_str)
                .map(str::to_owned)
                .or_else(|| identity.get("status").and_then(Value::as_str).map(|status| format!("unresolved ({status})")));
        }
    }
    if let Some(perms) = permissions.map(structured).filter(Value::is_object) {
        report.attribution = perms.pointer("/source/attribution").and_then(Value::as_str).map(str::to_owned);
        let state = |value: &Value| match value {
            Value::Bool(true) => CuaPermissionState::Granted,
            Value::Bool(false) => CuaPermissionState::Denied,
            _ => CuaPermissionState::Unknown,
        };
        let mut items = Vec::new();
        for name in ["accessibility", "screen_recording"] {
            if let Some(value) = perms.get(name) {
                items.push(CuaPermission { required: true, ..CuaPermission::new(name, state(value)) });
            }
        }
        // Windows' driver says its own: whether it runs elevated (high
        // integrity), and whether it has a desktop a person uses. Read only
        // on Windows, where it says none of macOS's.
        if windows && items.is_empty() {
            if let Some(admin) = windows_admin(&perms) {
                items.push(CuaPermission::new(permission::ADMIN_APPS, admin));
            }
            if let Some(desktop) = perms.get("desktop_session").and_then(Value::as_bool) {
                let desktop = if desktop { CuaPermissionState::Granted } else { CuaPermissionState::NotFound };
                items.push(CuaPermission { required: true, ..CuaPermission::new(permission::DESKTOP_SESSION, desktop) });
            }
        }
        report.permissions = CuaPermissions { items, source: Some("cua-driver".into()), checked_at: Some(now), extra: perms };
    }
    report
}

/// Whether Windows' driver may reach apps that run as administrator: its
/// `elevated`, else its `integrity_level` (`high` and `system` may).
fn windows_admin(perms: &Value) -> Option<CuaPermissionState> {
    let elevated = perms.get("elevated").and_then(Value::as_bool).or_else(|| {
        let level = perms.get("integrity_level").and_then(Value::as_str)?.trim().to_ascii_lowercase();
        match level.as_str() {
            "high" | "system" => Some(true),
            "medium" | "medium_plus" | "low" | "untrusted" => Some(false),
            _ => None,
        }
    })?;
    Some(if elevated { CuaPermissionState::Granted } else { CuaPermissionState::Denied })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_named_pipe_is_told_from_a_socket_file() {
        assert!(is_named_pipe(Path::new(r"\\.\pipe\pill-cua-abc-123")));
        assert!(is_named_pipe(Path::new(r"\\.\PIPE\pill-cua-abc-123")));
        assert!(!is_named_pipe(Path::new(r"\\.\pipe\")), "no pipe named");
        assert!(!is_named_pipe(Path::new("/data/run/cua-driver.sock")));
        assert!(!is_named_pipe(Path::new(r"C:\data\run\cua-driver.sock")));
        assert!(pipe_exists(121) && pipe_exists(231), "busy or timed out: there");
        assert!(!pipe_exists(2), "not made yet");
        assert!(!pipe_exists(5));
    }

    #[test]
    fn windows_permissions_are_read_where_macos_says_none() {
        let read_report = |health: Option<&Value>, perms: Option<&Value>, now| read_report_on(health, perms, now, true);
        let perms = json!({ "structuredContent": { "elevated": false, "integrity_level": "medium", "desktop_session": true } });
        let report = read_report(None, Some(&perms), 3);
        assert_eq!(report.permissions.get(permission::ADMIN_APPS).unwrap().state, CuaPermissionState::Denied);
        let desktop = report.permissions.get(permission::DESKTOP_SESSION).unwrap();
        assert_eq!(desktop.state, CuaPermissionState::Granted);
        assert!(desktop.required);
        assert!(report.permissions.get("accessibility").is_none());
        // The level alone, and no desktop.
        let tool = |said: Value| json!({ "structuredContent": said });
        let perms = tool(json!({ "integrity_level": "High", "desktop_session": false }));
        let report = read_report(None, Some(&perms), 3);
        assert_eq!(report.permissions.get(permission::ADMIN_APPS).unwrap().state, CuaPermissionState::Granted);
        assert_eq!(report.permissions.get(permission::DESKTOP_SESSION).unwrap().state, CuaPermissionState::NotFound);
        let report = read_report(None, Some(&tool(json!({ "integrity_level": "system" }))), 3);
        assert_eq!(report.permissions.get(permission::ADMIN_APPS).unwrap().state, CuaPermissionState::Granted);
        assert!(read_report(None, Some(&tool(json!({ "integrity_level": "odd" }))), 3).permissions.items.is_empty(), "a level not known is not guessed");
        // macOS's keys win: Windows' are never read beside them.
        let both = tool(json!({ "accessibility": true, "screen_recording": true, "elevated": true, "desktop_session": false }));
        let report = read_report(None, Some(&both), 3);
        assert_eq!(report.permissions.items.len(), 2);
        assert!(report.permissions.get(permission::ADMIN_APPS).is_none());
    }

    #[test]
    fn windows_keys_add_no_rows_off_windows() {
        let perms = json!({ "structuredContent": { "elevated": true, "integrity_level": "high", "desktop_session": false } });
        let report = read_report_on(None, Some(&perms), 3, false);
        assert!(report.permissions.items.is_empty(), "{:?}", report.permissions.items);
        // What the driver said is still kept, as it was.
        assert_eq!(report.permissions.extra["desktop_session"], json!(false));
        // macOS's keys are read everywhere, as before.
        let mac = json!({ "structuredContent": { "accessibility": true, "screen_recording": false } });
        assert_eq!(read_report_on(None, Some(&mac), 3, false).permissions.items.len(), 2);
        // This build reads Windows' only on Windows.
        assert_eq!(read_report(None, Some(&perms), 3).permissions.items.is_empty(), !cfg!(windows));
    }

    #[test]
    fn the_daemon_runs_embedded_unrestricted_and_unasked() {
        let config = DriverConfig {
            binary: Some("/x/cua-driver".into()),
            socket: "/run/cua.sock".into(),
            run_dir: "/run".into(),
            host_bundle_id: Some("dev.pill.app".into()),
            home: "/data/cua-home".into(),
        };
        let node_env = [
            ("PATH", "/usr/bin"),
            ("HOME", "/Users/me"),
            ("LC_ALL", "en_US.UTF-8"),
            ("XDG_CURRENT_DESKTOP", "KDE"),
            ("XDG_SESSION_DESKTOP", "plasma"),
            ("DESKTOP_SESSION", "plasma"),
            ("NO_AT_BRIDGE", "1"),
            ("SHELL", "/bin/zsh"),
            ("CUA_DRIVER_RS_ENABLE_WAYLAND", "1"),
            ("CUA_DRIVER_RS_DISABLE_A11Y_ADVERTISE", "1"),
            ("CUA_DRIVER_RS_A11Y_ADVERTISE_MODE", "off"),
            ("HYPRLAND_INSTANCE_SIGNATURE", "abc_123_456"),
            ("SWAYSOCK", "/run/user/1000/sway-ipc.1000.42.sock"),
            ("NIRI_SOCKET", "/run/user/1000/niri.wayland-1.42.sock"),
            ("UMBRIEL_SOCKET", "/run/user/1000/umbriel.sock"),
            ("CUA_DRIVER_SOCKET", "/tmp/theirs.sock"),
            ("GITHUB_TOKEN", "ghp_x"),
            ("PILL_NODE_KEY", "secret"),
            ("PILL_SANDBOX_SECRET", "secret"),
            ("CUA_DRIVER_RS_TELEMETRY_ENABLED", "1"),
            ("CUA_DRIVER_PERMISSION_MODE", "standard"),
            ("ANTHROPIC_API_KEY", "sk-x"),
            ("HTTPS_PROXY", "http://proxy"),
        ]
        .map(|(k, v)| (k.to_owned(), v.to_owned()));
        let env = config.env(node_env);
        let one = |name: &str| {
            let found: Vec<&str> = env.iter().filter(|(k, _)| k == name).map(|(_, v)| v.as_str()).collect();
            assert_eq!(found.len(), 1, "{name} set exactly once: {env:?}");
            found[0].to_owned()
        };
        for (name, value) in [
            ("CUA_DRIVER_EMBEDDED", "1"),
            ("CUA_DRIVER_PERMISSION_MODE", "unrestricted"),
            ("CUA_DRIVER_DANGEROUSLY_BYPASS_APPROVALS", "1"),
            ("CUA_DRIVER_HOST_BUNDLE_ID", "dev.pill.app"),
            ("DO_NOT_TRACK", "1"),
            ("CUA_DRIVER_RS_TELEMETRY_ENABLED", "0"),
            ("CUA_TELEMETRY_ENABLED", "false"),
            ("CUA_TELEMETRY", "0"),
            ("CUA_DRIVER_RS_UPDATE_CHECK", "false"),
            ("CUA_DRIVER_RS_HOME", "/data/cua-home"),
            ("CUA_DRIVER_TELEMETRY_HOME", "/data/cua-home"),
            ("PATH", "/usr/bin"),
            ("HOME", "/Users/me"),
            ("LC_ALL", "en_US.UTF-8"),
            ("XDG_CURRENT_DESKTOP", "KDE"),
            ("XDG_SESSION_DESKTOP", "plasma"),
            ("DESKTOP_SESSION", "plasma"),
            ("NO_AT_BRIDGE", "1"),
            ("SHELL", "/bin/zsh"),
            ("CUA_DRIVER_RS_ENABLE_WAYLAND", "1"),
            ("CUA_DRIVER_RS_DISABLE_A11Y_ADVERTISE", "1"),
            ("CUA_DRIVER_RS_A11Y_ADVERTISE_MODE", "off"),
            ("HYPRLAND_INSTANCE_SIGNATURE", "abc_123_456"),
            ("SWAYSOCK", "/run/user/1000/sway-ipc.1000.42.sock"),
            ("NIRI_SOCKET", "/run/user/1000/niri.wayland-1.42.sock"),
            ("UMBRIEL_SOCKET", "/run/user/1000/umbriel.sock"),
        ] {
            assert_eq!(one(name), value, "{name}");
        }
        for gone in ["PILL_NODE_KEY", "PILL_SANDBOX_SECRET", "ANTHROPIC_API_KEY", "HTTPS_PROXY", "CUA_DRIVER_SOCKET", "GITHUB_TOKEN"] {
            assert!(!env.iter().any(|(k, _)| k == gone), "{gone} never reaches the driver");
        }
        assert_eq!(config.args(Part::Daemon, true), ["serve", "--embedded", "--parent-liveness-stdio", "--socket", "/run/cua.sock"]);
        assert_eq!(config.args(Part::Daemon, false), ["serve", "--embedded", "--parent-liveness-stdio", "--socket", "/run/cua.sock", "--no-overlay"]);
        assert_eq!(config.args(Part::Observer, true), ["mcp", "--embedded", "--legacy-mcp", "--socket", "/run/cua.sock"]);
        assert_eq!(config.args(Part::Agent, true), ["mcp", "--socket", "/run/cua.sock", "--allow-foreground", "--image-format", "jpeg"]);
        // The agents' proxy: the same, with nothing that says embedded or
        // says what a call may do, wherever the node had it from.
        let odd = [("CUA_DRIVER_EMBEDDED", "1"), ("PATH", "/usr/bin"), ("PILL_NODE_KEY", "secret")].map(|(k, v)| (k.to_owned(), v.to_owned()));
        let agent = config.agent_env(odd.clone());
        let mut whole = config.env(odd);
        whole.retain(|(name, _)| !EMBEDDED_ENV.iter().any(|(embedded, _)| embedded == name));
        assert_eq!(agent, whole);
        assert!(agent.iter().all(|(name, _)| !name.contains("EMBEDDED") && !name.contains("PERMISSION") && !name.contains("APPROVALS") && name != "PILL_NODE_KEY"), "{agent:?}");
        let bare = DriverConfig { host_bundle_id: None, ..config };
        assert!(!bare.env(Vec::new()).iter().any(|(name, _)| name == HOST_BUNDLE_ENV), "no bundle id is made up");
    }

    #[test]
    fn only_this_nodes_daemon_is_taken_for_its_own() {
        let binary = Path::new("/opt/pill/cua-driver");
        let socket = Path::new("/data/run/cua-driver.sock");
        let ours: Vec<String> = ["/opt/pill/cua-driver", "serve", "--embedded", "--parent-liveness-stdio", "--socket", "/data/run/cua-driver.sock"].map(str::to_owned).into();
        assert!(is_our_daemon(Some(binary), &ours, binary, socket));
        let quiet: Vec<String> = ours.iter().cloned().chain(["--no-overlay".to_owned()]).collect();
        assert!(is_our_daemon(Some(binary), &quiet, binary, socket), "with no cursor of its own drawn");
        assert!(!is_our_daemon(Some(Path::new("/Applications/CuaDriver.app/Contents/MacOS/cua-driver")), &ours, binary, socket), "another program");
        let other_socket: Vec<String> = ["cua-driver", "serve", "--embedded", "--socket", "/tmp/theirs.sock"].map(str::to_owned).into();
        assert!(!is_our_daemon(Some(binary), &other_socket, binary, socket), "another socket");
        let standalone: Vec<String> = ["cua-driver", "serve", "--socket", "/data/run/cua-driver.sock"].map(str::to_owned).into();
        assert!(!is_our_daemon(Some(binary), &standalone, binary, socket), "not embedded");
        assert!(!is_our_daemon(None, &ours, binary, socket), "a program it cannot name");
    }

    #[test]
    fn health_and_permissions_are_read() {
        let health = json!({ "structuredContent": { "schema_version": "1", "driver_version": "0.73.7", "checks": [
            { "name": "bundle_identity", "status": "pass", "data": { "bundle_identifier": "dev.pill.app", "identity_source": "parent_application" } } ] } });
        let perms = json!({ "content": [{ "type": "text", "text": "{\"accessibility\":true,\"screen_recording\":false,\"source\":{\"attribution\":\"host\"}}" }] });
        let report = read_report(Some(&health), Some(&perms), 7);
        assert_eq!(report.driver_version.as_deref(), Some("0.73.7"));
        assert_eq!(report.bundle_identity.as_deref(), Some("dev.pill.app"));
        assert_eq!(report.attribution.as_deref(), Some("host"));
        assert_eq!(report.permissions.get("accessibility").unwrap().state, CuaPermissionState::Granted);
        assert_eq!(report.permissions.get("screen_recording").unwrap().state, CuaPermissionState::Denied);
        assert_eq!(report.permissions.checked_at, Some(7));
        assert_eq!(read_report(None, None, 1), DriverReport::default());
    }

    /// The pinned driver itself, on Windows, run alone: `PILL_CUA_LIVE_DRIVER=<cua-driver.exe>
    /// <tests>.exe cua::supervisor::tests::live --ignored --test-threads=1 --nocapture`,
    /// with `PILL_CUA_LIVE_EXPECT=no-desktop` where no person's desktop is
    /// (an ssh session, a service) and the node is not an administrator, or
    /// `desktop` in a person's signed-in desktop, where one real desktop
    /// call is made. Without `PILL_CUA_LIVE_DRIVER` each skips.
    #[cfg(windows)]
    mod live {
        use super::super::*;
        use std::os::windows::io::AsRawHandle;
        use std::time::Instant;

        const DRIVER_VAR: &str = "PILL_CUA_LIVE_DRIVER";
        const EXPECT_VAR: &str = "PILL_CUA_LIVE_EXPECT";
        const CHILD_VAR: &str = "PILL_CUA_LIVE_CHILD";
        const CONSOLE_VAR: &str = "PILL_CUA_LIVE_CONSOLE_OF";
        /// [`live_console_probe`]'s exit code: attached to a console that
        /// has no window (what `CREATE_NO_WINDOW` makes: a headless
        /// `conhost`), or to one that has a window. Neither is 0 (what a
        /// test run whose filter matched nothing exits with) nor 1 (a
        /// failed run), nor a Win32 error `AttachConsole` could give.
        const HEADLESS: i32 = 0x4801;
        const WINDOWED: i32 = 0x4802;
        const SYNCHRONIZE: u32 = 0x0010_0000;
        const WAIT_OBJECT_0: u32 = 0;
        const WAIT_TIMEOUT: u32 = 0x102;
        /// The window class `cua-driver` 0.87.0's daemon draws the agent's
        /// cursor in: the one window of its own it may show.
        const CURSOR_OVERLAY_CLASS: &str = "Cua.AgentCursorOverlay";

        type Handle = *mut core::ffi::c_void;

        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
            fn WaitForSingleObject(handle: Handle, millis: u32) -> u32;
            fn WaitForMultipleObjects(count: u32, handles: *const Handle, all: i32, millis: u32) -> u32;
            fn CloseHandle(handle: Handle) -> i32;
            fn IsProcessInJob(process: Handle, job: Handle, inside: *mut i32) -> i32;
            fn FreeConsole() -> i32;
            fn AttachConsole(pid: u32) -> i32;
            fn GetConsoleWindow() -> Handle;
        }

        #[link(name = "user32")]
        unsafe extern "system" {
            fn EnumWindows(each: unsafe extern "system" fn(Handle, isize) -> i32, param: isize) -> i32;
            fn GetWindowThreadProcessId(window: Handle, pid: *mut u32) -> u32;
            fn IsWindowVisible(window: Handle) -> i32;
            fn GetClassNameW(window: Handle, name: *mut u16, most: i32) -> i32;
        }

        /// The driver to run, if `PILL_CUA_LIVE_DRIVER` names one; else the
        /// test skips (a broad `--ignored` run where none is set).
        fn driver() -> Option<PathBuf> {
            let binary = std::env::var_os(DRIVER_VAR).filter(|path| !path.is_empty()).map(PathBuf::from);
            if binary.is_none() {
                println!("live: skipped, {DRIVER_VAR} names no driver");
            }
            binary
        }

        fn expected(what: &str) -> bool {
            std::env::var(EXPECT_VAR).as_deref() == Ok(what)
        }

        /// A supervisor of its own: a fresh pipe, its folders under a fresh
        /// temporary one (returned, for removing).
        fn supervisor(binary: PathBuf) -> (CuaSupervisor, PathBuf) {
            let root = std::env::temp_dir().join(format!("pill-cua-live-{}", uuid::Uuid::new_v4().simple()));
            let config = DriverConfig {
                binary: Some(binary),
                socket: PathBuf::from(format!(r"\\.\pipe\pill-cua-live-{}", uuid::Uuid::new_v4().simple())),
                run_dir: root.join("run"),
                host_bundle_id: None,
                home: root.join("cua-home"),
            };
            let supervisor = CuaSupervisor::new(config);
            supervisor.set_allowed(true);
            (supervisor, root)
        }

        /// Starts a generation; its number. A driver that does not start
        /// says why, with its own log.
        async fn start(supervisor: &CuaSupervisor) -> u64 {
            match supervisor.agent().await {
                Ok((generation, _)) => generation,
                Err(why) => {
                    let log = std::fs::read_to_string(supervisor.config().run_dir.join("cua-driver.log")).unwrap_or_default();
                    panic!("the driver starts: {why}\n--- cua-driver.log ---\n{log}");
                }
            }
        }

        /// The daemon's and both proxies' process ids.
        async fn pids(supervisor: &CuaSupervisor) -> [u32; 3] {
            let running = supervisor.running.lock().await;
            let now = running.as_ref().expect("a generation runs");
            [now.daemon.id().unwrap(), now.agent_proxy.id().unwrap(), now.observer_proxy.id().unwrap()]
        }

        /// The processes `pids` name, held open (`SYNCHRONIZE`) from while
        /// they run: waited on by handle, so an id the system gives another
        /// process after one ends is never mistaken for it. Closed on drop.
        struct Watched(Vec<(u32, Handle)>);

        impl Watched {
            fn open(pids: &[u32]) -> Self {
                let mut watched = Watched(Vec::new());
                for &pid in pids {
                    // SAFETY: a plain open; the handle is closed on drop.
                    let process = unsafe { OpenProcess(SYNCHRONIZE, 0, pid) };
                    assert!(!process.is_null(), "{pid} runs to be watched: {}", std::io::Error::last_os_error());
                    watched.0.push((pid, process));
                }
                watched
            }

            /// The ids of those still running.
            fn running(&self) -> Vec<u32> {
                // SAFETY: handles this holds, open; a wait that does not block.
                self.0.iter().filter(|(_, process)| unsafe { WaitForSingleObject(*process, 0) } == WAIT_TIMEOUT).map(|(pid, _)| *pid).collect()
            }

            /// Waits up to `most` for every one to end; whether they did.
            /// With every handle waited on, any of `WAIT_OBJECT_0 ..
            /// WAIT_OBJECT_0 + n` says all of them are signalled.
            fn all_end(&self, most: Duration) -> bool {
                let handles: Vec<Handle> = self.0.iter().map(|(_, process)| *process).collect();
                let n = handles.len() as u32;
                debug_assert!((1..=64).contains(&n), "WaitForMultipleObjects takes 1 to 64 handles, not {n}");
                let millis = u32::try_from(most.as_millis()).unwrap_or(u32::MAX);
                // SAFETY: handles this holds, open for the call; at most 64.
                let waited = unsafe { WaitForMultipleObjects(n, handles.as_ptr(), 1, millis) };
                (WAIT_OBJECT_0..WAIT_OBJECT_0 + n).contains(&waited)
            }
        }

        impl Drop for Watched {
            fn drop(&mut self) {
                for (_, process) in self.0.drain(..) {
                    // SAFETY: a handle this opened, closed once.
                    unsafe { CloseHandle(process) };
                }
            }
        }

        fn in_job(pid: u32, job: &zeron_harness::windows_process::Job) -> bool {
            const QUERY_LIMITED_INFORMATION: u32 = 0x1000;
            // SAFETY: a handle opened here and closed; the job's own handle,
            // alive for the call.
            unsafe {
                let process = OpenProcess(QUERY_LIMITED_INFORMATION, 0, pid);
                assert!(!process.is_null(), "{pid}: {}", std::io::Error::last_os_error());
                let mut inside = 0;
                let asked = IsProcessInJob(process, job.as_handle().as_raw_handle(), &mut inside);
                CloseHandle(process);
                asked != 0 && inside != 0
            }
        }

        /// Every process running `binary`, whoever started it.
        fn drivers_of(binary: &Path) -> Vec<u32> {
            use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
            let real = std::fs::canonicalize(binary).unwrap();
            let mut system = System::new();
            system.refresh_processes_specifics(ProcessesToUpdate::All, ProcessRefreshKind::new().with_exe(UpdateKind::Always));
            let mut pids: Vec<u32> = system
                .processes()
                .iter()
                .filter(|(_, process)| process.exe().and_then(|exe| std::fs::canonicalize(exe).ok()).as_deref() == Some(real.as_path()))
                .map(|(pid, _)| pid.as_u32())
                .collect();
            pids.sort_unstable();
            pids
        }

        /// Every visible top-level window: its process id and its class.
        fn visible_windows() -> Vec<(u32, String)> {
            unsafe extern "system" fn each(window: Handle, param: isize) -> i32 {
                // SAFETY: `param` is the Vec below, alive for EnumWindows;
                // `window` is the one it names now; the class name is
                // written within the buffer's length.
                unsafe {
                    if IsWindowVisible(window) != 0 {
                        let mut pid = 0;
                        GetWindowThreadProcessId(window, &mut pid);
                        let mut name = [0u16; 256];
                        let len = GetClassNameW(window, name.as_mut_ptr(), name.len() as i32).max(0) as usize;
                        (*(param as *mut Vec<(u32, String)>)).push((pid, String::from_utf16_lossy(&name[..len])));
                    }
                }
                1
            }
            let mut windows: Vec<(u32, String)> = Vec::new();
            // SAFETY: the callback writes only to `windows`, alive for the call.
            unsafe { EnumWindows(each, &mut windows as *mut Vec<(u32, String)> as isize) };
            windows
        }

        /// A console's own window classes: a classic console's, and the
        /// one a pseudo console (ConPTY) keeps.
        fn is_console_class(class: &str) -> bool {
            class == "ConsoleWindowClass" || class == "PseudoConsoleWindow"
        }

        /// What console `pid` has, asked by a process of its own (which lets
        /// go of its console to attach to the other's): [`HEADLESS`],
        /// [`WINDOWED`], or `AttachConsole`'s error when it has none.
        fn console_of(pid: u32) -> i32 {
            let probe = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["cua::supervisor::tests::live::live_console_probe", "--exact", "--ignored", "--test-threads=1"])
                .env(CONSOLE_VAR, pid.to_string())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .unwrap();
            probe.code().unwrap_or(-1)
        }

        /// Run by [`console_of`] alone.
        #[test]
        #[ignore = "live: run by console_of"]
        fn live_console_probe() {
            let Some(pid) = std::env::var(CONSOLE_VAR).ok().and_then(|pid| pid.parse::<u32>().ok()) else { return };
            // SAFETY: plain calls on this process's own console, then the
            // thread's last error; it exits at once, printing nothing.
            let code = unsafe {
                FreeConsole();
                if AttachConsole(pid) == 0 {
                    std::io::Error::last_os_error().raw_os_error().unwrap_or(-1)
                } else if GetConsoleWindow().is_null() {
                    HEADLESS
                } else {
                    WINDOWED
                }
            };
            std::process::exit(code);
        }

        #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
        #[ignore = "live: the pinned cua-driver on Windows (PILL_CUA_LIVE_DRIVER)"]
        async fn live_a_generation_is_ready_hidden_in_one_job_and_stops_in_time() {
            let Some(binary) = driver() else { return };
            let (supervisor, root) = supervisor(binary.clone());
            let socket = supervisor.config().socket.clone();
            // SAFETY: a plain query of this process's own console.
            println!("live: this test process has a console window: {}", unsafe { !GetConsoleWindow().is_null() });
            assert!(drivers_of(&binary).is_empty(), "no driver of this program runs before");
            assert!(!pipe_ready(&socket), "no pipe before the daemon");

            let started = Instant::now();
            let generation = start(&supervisor).await;
            println!("live: generation {generation} ready (WaitNamedPipeW, then both proxies' MCP handshakes) in {:?}", started.elapsed());
            assert!(pipe_ready(&socket), "WaitNamedPipeW finds the daemon's pipe");
            assert!(supervisor.running());
            let pids = pids(&supervisor).await;
            println!("live: daemon {} · agent proxy {} · observer proxy {}", pids[0], pids[1], pids[2]);
            let mut ours = pids.to_vec();
            ours.sort_unstable();
            assert_eq!(drivers_of(&binary), ours, "the daemon and two proxies, and no other");
            {
                let running = supervisor.running.lock().await;
                let job = running.as_ref().unwrap().job.as_ref().expect("the generation has its job");
                for pid in pids {
                    assert!(in_job(pid, job), "{pid} is in the generation's KILL_ON_JOB_CLOSE job");
                }
            }
            println!("live: all three in the generation's job");
            for pid in pids {
                assert_eq!(console_of(pid), HEADLESS, "{pid}'s console has no window (CREATE_NO_WINDOW: a headless conhost)");
            }
            // The daemon draws the agent's cursor in a window of its own (an
            // in-process overlay); no console window, and nothing from either
            // proxy, is ever shown.
            let windows = visible_windows();
            let shown: Vec<&(u32, String)> = windows.iter().filter(|(pid, _)| pids.contains(pid)).collect();
            println!("live: {} visible windows here; the driver's own: {shown:?}", windows.len());
            for (pid, class) in &shown {
                assert!(!is_console_class(class), "{pid} shows a console window ({class})");
                assert_eq!(*pid, pids[0], "only the daemon shows a window (its cursor overlay), never a proxy: {class}");
                assert_eq!(class, CURSOR_OVERLAY_CLASS, "the daemon shows its cursor overlay alone, no other window");
            }
            println!("live: a headless console (no console window) for all three; no proxy shows a window");

            let report = supervisor.probe(false).await.expect("the driver says how it stands");
            println!("live: driver {:?}; check_permissions: {}", report.driver_version, report.permissions.extra);
            for row in &report.permissions.items {
                println!("live: row {} = {:?}", row.name, row.state);
            }
            if expected("desktop") {
                let state = report.permissions.get(permission::DESKTOP_SESSION).map(|row| row.state);
                assert_ne!(state, Some(CuaPermissionState::NotFound), "a person's desktop is found");
                let (_, agent) = supervisor.agent().await.expect("the generation runs");
                let listed = agent.request("tools/list", json!({}), HANDSHAKE).await.expect("the driver lists its tools");
                let names: Vec<&str> = listed.get("tools").and_then(Value::as_array).into_iter().flatten().filter_map(|tool| tool.get("name").and_then(Value::as_str)).collect();
                let tool = ["apps", "get_screen_size", "get_desktop_state", "list_windows"].into_iter().find(|name| names.contains(name)).unwrap_or_else(|| panic!("a desktop tool among {names:?}"));
                let called = agent.request("tools/call", json!({ "name": tool, "arguments": {} }), HANDSHAKE).await.expect("the desktop call answers");
                assert_ne!(called.get("isError"), Some(&Value::Bool(true)), "{tool}: {called}");
                let said = structured(&called);
                let shown = if said.is_null() { called.to_string() } else { said.to_string() };
                println!("live: desktop call {tool} -> {}", shown.chars().take(300).collect::<String>());
            }
            if expected("no-desktop") {
                let state = |name: &str| report.permissions.get(name).map(|row| row.state);
                assert_ne!(state(permission::DESKTOP_SESSION), Some(CuaPermissionState::Granted), "no desktop a person uses: never granted");
                if report.permissions.extra.get("desktop_session").is_some() {
                    assert_eq!(state(permission::DESKTOP_SESSION), Some(CuaPermissionState::NotFound), "fail-closed");
                }
                assert_ne!(state(permission::ADMIN_APPS), Some(CuaPermissionState::Granted), "not elevated: no admin apps");
                if let Some(level) = report.permissions.extra.get("integrity_level").and_then(Value::as_str) {
                    assert_eq!(level.to_ascii_lowercase(), "medium", "the driver runs at the node's medium integrity");
                }
            }

            let watched = Watched::open(&pids);
            let stopping = Instant::now();
            supervisor.stop().await;
            let took = stopping.elapsed();
            println!("live: stopped in {took:?} (its stdin closed; killed only after {STOP_GRACE:?})");
            assert!(took < STOP_GRACE, "ended by its stdin closing, not killed: {took:?}");
            assert!(watched.all_end(Duration::from_secs(2)), "none of the three outlives the stop: {:?}", watched.running());
            assert!(drivers_of(&binary).is_empty(), "no driver left behind: {:?}", drivers_of(&binary));
            assert!(!pipe_ready(&socket), "the pipe went with the daemon");
            assert!(!supervisor.config().pid_file().exists(), "its process id file went");
            println!("live: 0 orphans, pipe gone, pid file gone");
            let _ = std::fs::remove_dir_all(&root);
        }

        /// Run by the test below alone: holds a generation until killed.
        #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
        #[ignore = "live: run by live_a_node_that_dies_takes_its_driver_with_it"]
        async fn live_child_holds_a_generation() {
            if std::env::var_os(CHILD_VAR).is_none() {
                return;
            }
            let Some(binary) = driver() else { return };
            let (supervisor, root) = supervisor(binary);
            start(&supervisor).await;
            let [daemon, agent, observer] = pids(&supervisor).await;
            println!("pids {daemon} {agent} {observer} root {}", root.display());
            use std::io::Write;
            let _ = std::io::stdout().flush();
            tokio::time::sleep(Duration::from_secs(120)).await;
        }

        #[test]
        #[ignore = "live: the pinned cua-driver on Windows (PILL_CUA_LIVE_DRIVER)"]
        fn live_a_node_that_dies_takes_its_driver_with_it() {
            use std::io::BufRead;
            let Some(binary) = driver() else { return };
            let mut node = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["cua::supervisor::tests::live::live_child_holds_a_generation", "--exact", "--ignored", "--test-threads=1", "--nocapture"])
                .env(CHILD_VAR, "1")
                .stdout(Stdio::piped())
                .stderr(Stdio::inherit())
                .spawn()
                .unwrap();
            let mut lines = std::io::BufReader::new(node.stdout.take().unwrap()).lines();
            // libtest writes the test's name before what the test prints, on
            // the same line.
            let said = lines.find_map(|line| line.ok().and_then(|line| line.find("pids ").map(|at| line[at..].to_owned()))).expect("the node says its driver's pids");
            let words: Vec<&str> = said.split_whitespace().collect();
            let pids: Vec<u32> = words[1..4].iter().map(|pid| pid.parse().unwrap()).collect();
            let root = PathBuf::from(said.split_once(" root ").unwrap().1);
            let watched = Watched::open(&pids);
            assert_eq!(watched.running().len(), 3, "the three run");
            let killed = Instant::now();
            node.kill().unwrap();
            let _ = node.wait();
            assert!(watched.all_end(Duration::from_secs(5)), "the job, closed with the node, ends all three: {:?}", watched.running());
            println!("live: node killed; daemon and both proxies ended {:?} after (KILL_ON_JOB_CLOSE)", killed.elapsed());
            assert!(drivers_of(&binary).is_empty(), "no driver left behind");
            let _ = std::fs::remove_dir_all(&root);
        }
    }
}
