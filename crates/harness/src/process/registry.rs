//! No agent outlives its engine, whatever way the engine dies.
//!
//! A clean shutdown already tears every agent down (`owned::Child`,
//! `shutdown_child`). An engine that is SIGKILLed or crashes runs none of
//! that, and its agents are adopted by init and keep running: a bench that
//! killed its engine found five `claude --print` still running eight
//! minutes later. Per OS:
//!
//! - **Windows:** each agent is created inside its own Job Object with
//!   `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, whose only handle the engine holds
//!   (`process::windows`), so the kernel ends the job, descendants included,
//!   when the engine dies. Nothing to add here.
//! - **Linux:** `PR_SET_PDEATHSIG(SIGTERM)` on each agent ([`spawn`]): the
//!   kernel signals it the moment the engine dies. SIGTERM, not SIGKILL:
//!   Claude Code saves an in-flight login refresh on SIGTERM, and a SIGKILL
//!   mid-refresh loses the rotated refresh token, which logs the user out.
//!   The death signal follows the *thread* that forked, not the process, so
//!   agents are forked from one thread that lives as long as the process: a
//!   runtime's blocking-pool thread that retires would take its agents with it.
//! - **macOS, and the backstop everywhere on Unix:** there is no kernel
//!   equivalent. The engine records each agent it starts in its data dir
//!   (`agent-processes/<engine pid>-<engine start>.json`) and the next engine
//!   on that data dir ends what is left ([`sweep`]): only a process that is
//!   provably the one recorded (same pid and start time, still running what
//!   was launched), that
//!   init has adopted, and whose engine is gone, and only once no Claude
//!   login refresh is in flight for it.
//!
//! The ledger is per process, not per engine: every data dir this process
//! serves gets the whole list. A dir's engine lock means no other live
//! engine writes there, and a ledger whose engine still runs is never swept.
//! On Linux it also names the boot it was written in: a ledger from an
//! earlier boot names no process alive now, and is dropped unread.
//! An `execve` in place (`pill-node`'s self-update) keeps the process's pid
//! and start time, so the engine it becomes skips its own predecessor's
//! ledger as its own: `pill-node`'s `PILL_NODE_RUN` mark sweep (below) is
//! what ends agents left over a self-update, reading every ledger (its own
//! predecessor's too) through [`recorded_orphans`] before its engine opens.
//!
//! Pill (see `pill/docs/fork-patches.md`):
//! - An installed spawn hook (`unix_pool`; `pill-node` installs its launchd
//!   coalition pool on macOS) is never bypassed: a `pre_exec` forces a
//!   direct spawn, so the death signal is armed only for a command the hook
//!   would not carry, and never on macOS. A hooked agent is recorded in the
//!   ledger like any other: the sweep is its backstop.
//! - A detached `pill-shim` supervisor (and what it runs) is never ended by
//!   the sweep, even should one turn up as a recorded agent or under one.
//! - `pill-node` also stops, before its engine starts, the processes that
//!   carry its run mark (`PILL_NODE_RUN`), sparing what a thread started and
//!   left running on its own ([`recorded_orphans`] tells it the agents and
//!   their groups); this ledger adds the start-time, image and login-refresh
//!   checks, and covers engines run without a node.
use std::path::{Path, PathBuf};
#[cfg(unix)]
use std::sync::Mutex;
#[cfg(unix)]
use std::time::Duration;

use serde::{Deserialize, Serialize};

use super::{Child, Command};

/// The folder inside a data dir where each engine process keeps its ledger.
pub const LEDGER_DIR: &str = "agent-processes";

/// One agent as recorded at its start.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Record {
    pub pid: i32,
    /// When it started, as the process table reports it: tells it apart
    /// from an unrelated process that later gets the same pid.
    pub start: u64,
    /// The image it ran at launch.
    pub exe: PathBuf,
    /// The program it was launched as: for a `#!` script (or `/bin/sh`,
    /// which macOS runs as bash) the image is the interpreter, and the
    /// script shows in its arguments instead.
    #[serde(default)]
    pub program: String,
    /// Its process group (its own pid when it leads one).
    pub pgid: i32,
    /// Its working directory (the chat's worktree, for a chat's run).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<PathBuf>,
    /// Claude Code's config dir as the agent sees it: where a refresh of
    /// its login (or of a Claude it runs) takes its lock.
    pub claude_config: PathBuf,
}

#[cfg(unix)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Engine {
    pid: i32,
    start: u64,
}

#[cfg(unix)]
#[derive(Debug, Serialize, Deserialize)]
struct Ledger {
    engine: Engine,
    /// The boot it was written in (Linux): a ledger from an earlier boot
    /// names no process running now, whatever its pids and start times
    /// (start times count from boot) happen to match.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    boot_id: Option<String>,
    agents: Vec<Record>,
}

/// This boot, as Linux names it; `None` elsewhere, or unreadable.
#[cfg(unix)]
fn this_boot() -> Option<&'static str> {
    static BOOT: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    BOOT.get_or_init(|| {
        #[cfg(target_os = "linux")]
        {
            std::fs::read_to_string("/proc/sys/kernel/random/boot_id")
                .ok()
                .map(|id| id.trim().to_owned())
                .filter(|id| !id.is_empty())
        }
        #[cfg(not(target_os = "linux"))]
        None
    })
    .as_deref()
}

/// The data dirs this process serves, and the agents it started.
#[cfg(unix)]
struct State {
    dirs: Vec<PathBuf>,
    agents: Vec<Record>,
}

#[cfg(unix)]
static STATE: Mutex<State> = Mutex::new(State {
    dirs: Vec::new(),
    agents: Vec::new(),
});

#[cfg(unix)]
fn state() -> std::sync::MutexGuard<'static, State> {
    STATE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Start an agent CLI (or a process that runs one), so that it dies with
/// this engine: see the module docs.
///
/// Never re-spawn `command` afterwards with a plain `.spawn()`: on Linux it
/// still carries the spawner's `PR_SET_PDEATHSIG` `pre_exec` (and so is
/// forced direct), which would tie the new child to whichever thread spawns
/// it. Build a fresh `Command` and pass it here instead.
pub fn spawn(command: &mut Command) -> std::io::Result<Child> {
    spawn_with_claude_config(command, None)
}

/// [`spawn`], for a caller that knows which folder the agent's Claude renews
/// its sign-in in: `claude_config`, recorded as it is. Its launch settings
/// and its home's say so too, and `command` shows neither. `None`: worked
/// out from `command`'s environment.
pub fn spawn_with_claude_config(
    command: &mut Command,
    claude_config: Option<PathBuf>,
) -> std::io::Result<Child> {
    #[cfg(unix)]
    {
        let cwd = command.as_std().get_current_dir().map(Path::to_path_buf);
        let program = command
            .as_std()
            .get_program()
            .to_string_lossy()
            .into_owned();
        let claude_config = claude_config.unwrap_or_else(|| claude_config_of(command));
        // A command the spawn hook carries is the hook's to start: a
        // `pre_exec` would force it direct (out of its coalition).
        #[cfg(target_os = "linux")]
        let child = if command.would_hook() {
            command.spawn()?
        } else {
            linux::spawn(command)?
        };
        // Never a `pre_exec` here: on macOS `pill-node`'s coalition pool
        // starts agents through the spawn hook, which a `pre_exec` disables.
        #[cfg(not(target_os = "linux"))]
        let child = command.spawn()?;
        if let Some(pid) = child.id() {
            record(pid as i32, program, cwd, claude_config);
        }
        Ok(child)
    }
    #[cfg(not(unix))]
    {
        // No ledger to record it in.
        let _ = claude_config;
        command.spawn()
    }
}

/// The Claude config dir `command` will lock: an administrator's, else by
/// its own environment over this process's.
#[cfg(unix)]
fn claude_config_of(command: &Command) -> PathBuf {
    claude_config_over(&crate::claude::refresh_lock::administrators_env(), command)
}

/// [`claude_config_of`], where an administrator's settings say `managed`:
/// nothing to a command of an Isolated VM, whose guest has none of their
/// files.
#[cfg(unix)]
fn claude_config_over(
    managed: &std::collections::BTreeMap<String, String>,
    command: &Command,
) -> PathBuf {
    let in_vm = command
        .as_std()
        .get_envs()
        .any(|(key, value)| key == crate::ISOLATED_VM_ENV && value.is_some());
    let nothing = Default::default();
    let managed = if in_vm { &nothing } else { managed };
    let var = |name: &str| match command
        .as_std()
        .get_envs()
        .find(|(key, _)| *key == std::ffi::OsStr::new(name))
    {
        Some((_, value)) => value.map(std::ffi::OsString::from),
        None => std::env::var_os(name),
    };
    crate::claude::refresh_lock::config_dir_over(managed, var)
}

/// This process, as its ledger names it.
#[cfg(unix)]
fn this_engine() -> Option<Engine> {
    static ENGINE: std::sync::OnceLock<Option<Engine>> = std::sync::OnceLock::new();
    *ENGINE.get_or_init(|| {
        let pid = std::process::id() as i32;
        super::proc_table::start_time(pid).map(|start| Engine { pid, start })
    })
}

#[cfg(unix)]
fn ledger_name(engine: Engine) -> String {
    format!("{}-{}.json", engine.pid, engine.start)
}

#[cfg(unix)]
fn record(pid: i32, program: String, cwd: Option<PathBuf>, claude_config: PathBuf) {
    let mut state = state();
    if state.dirs.is_empty() {
        // No engine in this process keeps a ledger (a CLI, a test).
        return;
    }
    let (Some(start), Some(exe)) = (
        super::proc_table::start_time(pid),
        super::proc_table::exe(pid),
    ) else {
        tracing::warn!(
            pid,
            "agent started, but the process table can't identify it"
        );
        return;
    };
    // SAFETY: getpgid is a read-only syscall, safe for any pid (a direct
    // child or a pooled one started by the spawn hook): a pid gone since
    // just gives -1.
    let pgid = unsafe { libc::getpgid(pid) };
    state.agents.retain(|agent| agent.pid != pid);
    state.agents.push(Record {
        pid,
        start,
        exe,
        program,
        pgid,
        cwd,
        claude_config,
    });
    write_ledgers(&mut state);
}

/// The record of the running agent launched as `program`.
#[cfg(all(test, unix))]
pub(crate) fn recorded_as(program: &Path) -> Option<Record> {
    let state = state();
    let mut agents = state.agents.iter();
    agents
        .find(|agent| Path::new(&agent.program) == program)
        .cloned()
}

/// When `pid` started, as the process table reports it: with its pid, what
/// tells an agent apart for [`forget`]. Read it while the agent still runs.
pub(crate) fn start_of(pid: u32) -> Option<u64> {
    #[cfg(unix)]
    {
        super::proc_table::start_time(pid as i32)
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
        None
    }
}

/// Drop the record of an agent that has exited: the one that started at
/// `start` ([`start_of`], read while it ran). Without a start time, a
/// record is dropped only once its process is gone, so a later agent that
/// got the same pid keeps its own.
pub(crate) fn forget(pid: u32, start: Option<u64>) {
    #[cfg(unix)]
    {
        let mut state = state();
        let before = state.agents.len();
        state
            .agents
            .retain(|agent| agent.pid != pid as i32 || !is_gone(agent, start));
        if state.agents.len() != before {
            write_ledgers(&mut state);
        }
    }
    #[cfg(not(unix))]
    let _ = (pid, start);
}

/// Whether `agent` is the exited one [`forget`] was told of.
#[cfg(unix)]
fn is_gone(agent: &Record, start: Option<u64>) -> bool {
    match start {
        Some(start) => agent.start == start,
        None => !super::still_same(agent.pid, Some(agent.start)),
    }
}

/// Rewrite this process's ledger in every data dir it serves, without the
/// agents that have exited since.
#[cfg(unix)]
fn write_ledgers(state: &mut State) {
    let Some(engine) = this_engine() else {
        return;
    };
    state
        .agents
        .retain(|agent| super::still_same(agent.pid, Some(agent.start)));
    let ledger = Ledger {
        engine,
        boot_id: this_boot().map(str::to_owned),
        agents: state.agents.clone(),
    };
    let mut dirs = state.dirs.clone();
    dirs.sort();
    dirs.dedup();
    for dir in dirs {
        let path = dir.join(LEDGER_DIR).join(ledger_name(engine));
        if let Err(error) = write_ledger(&path, &ledger) {
            tracing::warn!(path = %path.display(), %error, "could not record the engine's agents");
        }
    }
}

/// Write (or, empty, remove) a ledger in one step: never a torn file. Not
/// synced to disk: it is on an agent's launch path, and a power loss ends
/// every agent anyway.
#[cfg(unix)]
fn write_ledger(path: &Path, ledger: &Ledger) -> std::io::Result<()> {
    if ledger.agents.is_empty() {
        return match std::fs::remove_file(path) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        };
    }
    let parent = path.parent().expect("ledger path has a parent");
    std::fs::create_dir_all(parent)?;
    let mut temp = path.as_os_str().to_owned();
    temp.push(".tmp");
    let temp = PathBuf::from(temp);
    let written = (|| {
        let file = std::fs::File::create(&temp)?;
        serde_json::to_writer(&file, ledger)?;
        std::fs::rename(&temp, path)
    })();
    if written.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    written
}

/// While held, the agents this process starts are recorded in `data_dir`.
/// Held by the engine that owns that data dir.
#[must_use]
pub struct Attachment {
    #[cfg_attr(not(unix), allow(dead_code))]
    dir: PathBuf,
}

/// Record this process's agents in `data_dir` from now on (see the module
/// docs). Call it with the data dir's engine lock held.
pub fn attach(data_dir: &Path) -> Attachment {
    let dir = data_dir.to_path_buf();
    #[cfg(unix)]
    {
        let mut state = state();
        state.dirs.push(dir.clone());
        if !state.agents.is_empty() {
            write_ledgers(&mut state);
        }
    }
    Attachment { dir }
}

impl Drop for Attachment {
    fn drop(&mut self) {
        #[cfg(unix)]
        {
            let mut state = state();
            if let Some(index) = state.dirs.iter().position(|dir| *dir == self.dir) {
                state.dirs.remove(index);
            }
            // Its agents may outlive it (torn down after its engine); a
            // ledger still listing them stays for the next engine to check.
            state
                .agents
                .retain(|agent| super::still_same(agent.pid, Some(agent.start)));
            if state.agents.is_empty()
                && !state.dirs.contains(&self.dir)
                && let Some(engine) = this_engine()
            {
                let _ = std::fs::remove_file(self.dir.join(LEDGER_DIR).join(ledger_name(engine)));
            }
        }
    }
}

/// What the sweep made of one recorded agent.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    /// Provably the recorded agent, orphaned: ended.
    End,
    /// No longer running.
    Gone,
    /// Its pid now belongs to a process that started at another time.
    Reused,
    /// Its pid runs another image.
    OtherExecutable,
    /// Its engine still runs (or is still its parent): the engine's to end.
    NotOrphaned,
    /// A Claude login refresh is in flight: wait, never signal it now.
    LoginRefreshing,
    /// A detached `pill-shim` supervisor: it outlives engines by design.
    Shim,
}

/// A recorded pid as the process table describes it now.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Observed {
    pub start: Option<u64>,
    pub exe: Option<PathBuf>,
    /// Its arguments (empty when they can't be read).
    pub argv: Vec<String>,
    pub ppid: Option<i32>,
}

/// The engine that recorded an agent, as things stand now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Recorder {
    pub pid: i32,
    /// Still running (same pid and start time).
    pub alive: bool,
}

/// Whether the sweep may end `record`, given the process now at its pid
/// (`None`: no live process), the engine that recorded it, and whether a
/// Claude login refresh is in flight in its config dir.
///
/// Orphaned means its engine is gone and it was adopted: by init (ppid 1)
/// or, on Linux, by a subreaper (`systemd --user`, a container's init),
/// whose pid can be anything. While its engine runs, the agent is that
/// engine's, whoever its parent.
pub fn judge(
    record: &Record,
    now: Option<&Observed>,
    engine: Recorder,
    login_refreshing: bool,
) -> Verdict {
    let Some(now) = now else {
        return Verdict::Gone;
    };
    if is_shim(&record.exe)
        || is_shim(Path::new(&record.program))
        || now.exe.as_deref().is_some_and(is_shim)
    {
        return Verdict::Shim;
    }
    if now.start != Some(record.start) {
        return Verdict::Reused;
    }
    if now.exe.as_deref() != Some(record.exe.as_path()) && !launched_as(&now.argv, &record.program)
    {
        return Verdict::OtherExecutable;
    }
    let orphaned = !engine.alive && now.ppid.is_some_and(|ppid| ppid == 1 || ppid != engine.pid);
    if !orphaned {
        return Verdict::NotOrphaned;
    }
    if login_refreshing {
        return Verdict::LoginRefreshing;
    }
    Verdict::End
}

/// The file name `pill-shim` runs as.
const SHIM_NAME: &str = "pill-shim";

/// Whether `path` is a `pill-shim` binary.
fn is_shim(path: &Path) -> bool {
    path.file_name().is_some_and(|name| name == SHIM_NAME)
}

/// Whether the live process `pid` runs `pill-shim`.
#[cfg(unix)]
fn runs_shim(pid: i32) -> bool {
    super::proc_table::exe(pid).is_some_and(|exe| is_shim(&exe))
        || super::proc_table::argv(pid)
            .and_then(|argv| argv.into_iter().next())
            .is_some_and(|first| is_shim(Path::new(&first)))
}

/// What the sweep may end of an orphan's tree: never a `pill-shim` nor
/// anything under one.
#[cfg(unix)]
async fn without_shims(tree: Vec<super::Tracked>) -> Vec<super::Tracked> {
    let mut spared: Vec<i32> = Vec::new();
    for process in &tree {
        if !spared.contains(&process.pid) && runs_shim(process.pid) {
            spared.push(process.pid);
            spared.extend(
                super::descendants(process.pid as u32)
                    .await
                    .into_iter()
                    .map(|found| found.pid),
            );
        }
    }
    tree.into_iter()
        .filter(|process| !spared.contains(&process.pid))
        .collect()
}

/// Whether `argv` runs `program`: as itself, or as the script an
/// interpreter (`sh`, `env node`) runs.
fn launched_as(argv: &[String], program: &str) -> bool {
    if program.is_empty() {
        return false;
    }
    let name = |path: &str| {
        Path::new(path)
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
    };
    argv.iter().take(3).any(|arg| {
        arg == program || (!program.contains('/') && name(arg).as_deref() == Some(program))
    })
}

#[cfg(unix)]
fn observe(pid: i32) -> Option<Observed> {
    let start = super::proc_table::start_time(pid)?;
    if super::proc_table::zombie(pid) {
        return None;
    }
    Some(Observed {
        start: Some(start),
        exe: super::proc_table::exe(pid),
        argv: super::proc_table::argv(pid).unwrap_or_default(),
        ppid: super::proc_table::ppid(pid),
    })
}

/// SIGTERM, then SIGKILL after this long.
#[cfg(unix)]
const GRACE: Duration = Duration::from_secs(5);
/// The longest the sweep waits out a login refresh before leaving the
/// agent for the next engine start.
#[cfg(unix)]
const LOGIN_WAIT: Duration = Duration::from_secs(300);

/// [`sweep`] on a thread of its own: the engine starts without waiting
/// for it.
pub fn sweep_in_background(data_dir: &Path) {
    #[cfg(unix)]
    {
        let dir = data_dir.to_path_buf();
        let started = std::thread::Builder::new()
            .name("zeron-agent-sweep".into())
            .spawn(move || {
                let runtime = match tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                {
                    Ok(runtime) => runtime,
                    Err(error) => {
                        tracing::warn!(%error, "no runtime to sweep leftover agents");
                        return;
                    }
                };
                runtime.block_on(sweep(&dir));
            });
        if let Err(error) = started {
            tracing::warn!(%error, "could not start the leftover-agent sweep");
        }
    }
    #[cfg(not(unix))]
    let _ = data_dir;
}

/// End the agents a dead engine left running on `data_dir` (see the
/// module docs) and return what was decided for each, by pid. Ledgers of a
/// live engine, this one included, are left alone.
pub async fn sweep(data_dir: &Path) -> Vec<(i32, Verdict)> {
    #[cfg(unix)]
    {
        let folder = data_dir.join(LEDGER_DIR);
        let Ok(entries) = std::fs::read_dir(&folder) else {
            return Vec::new();
        };
        let ours = this_engine().map(ledger_name);
        let mut outcomes = Vec::new();
        for entry in entries.flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            if ours
                .as_ref()
                .is_some_and(|ours| name.starts_with(ours.as_str()))
            {
                continue;
            }
            if name.ends_with(".json.tmp") {
                // A dead engine's half-written ledger: the one it replaced was swept.
                let _ = std::fs::remove_file(&path);
                continue;
            }
            if !name.ends_with(".json") {
                continue;
            }
            let ledger = match std::fs::read(&path)
                .map_err(|error| error.to_string())
                .and_then(|bytes| {
                    serde_json::from_slice::<Ledger>(&bytes).map_err(|error| error.to_string())
                }) {
                Ok(ledger) => ledger,
                Err(error) => {
                    tracing::warn!(path = %path.display(), %error, "unreadable agent ledger; removed");
                    let _ = std::fs::remove_file(&path);
                    continue;
                }
            };
            if let (Some(theirs), Some(ours)) = (ledger.boot_id.as_deref(), this_boot())
                && theirs != ours
            {
                // Written before a reboot: none of its agents runs now, and
                // its pids (and boot-relative start times) may name others.
                tracing::info!(path = %path.display(), "agent ledger from an earlier boot; removed");
                let _ = std::fs::remove_file(&path);
                continue;
            }
            if super::still_same(ledger.engine.pid, Some(ledger.engine.start)) {
                // Its engine still runs (somehow, on this data dir): its agents are its own.
                continue;
            }
            let engine = ledger.engine;
            let verdicts =
                futures::future::join_all(ledger.agents.iter().map(|agent| end(agent, engine)))
                    .await;
            let left: Vec<Record> = ledger
                .agents
                .iter()
                .zip(&verdicts)
                .filter(|(_, verdict)| **verdict == Verdict::LoginRefreshing)
                .map(|(agent, _)| agent.clone())
                .collect();
            for (agent, verdict) in ledger.agents.iter().zip(&verdicts) {
                if *verdict == Verdict::End {
                    tracing::info!(pid = agent.pid, exe = %agent.exe.display(),
                        cwd = ?agent.cwd, engine = ledger.engine.pid,
                        "ended an agent its engine left running");
                }
                outcomes.push((agent.pid, *verdict));
            }
            let rest = Ledger {
                engine: ledger.engine,
                boot_id: ledger.boot_id,
                agents: left,
            };
            if let Err(error) = write_ledger(&path, &rest) {
                tracing::warn!(path = %path.display(), %error, "could not update a swept agent ledger");
            }
        }
        outcomes
    }
    #[cfg(not(unix))]
    {
        let _ = data_dir;
        Vec::new()
    }
}

/// What the ledgers on a data dir say still runs, for `pill-node`'s mark
/// sweep before its engine opens ([`recorded_orphans`]).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RecordedOrphans {
    /// Recorded agents provably still running: same pid, start time and
    /// image (or program) as recorded, and not a `pill-shim`.
    pub pids: Vec<i32>,
    /// The process groups of recorded agents (more than 1, never this
    /// process's own): every agent's that runs, and a gone agent's only when
    /// no process holds the group's pid, so its members can only be what that
    /// group was (a pid is never given out again while a group holds it).
    pub pgids: Vec<i32>,
    /// The Claude config dirs of the agents in `pids` and of those whose
    /// group is in `pgids`, where a refresh of their login takes its lock.
    pub claude_configs: Vec<PathBuf>,
}

impl RecordedOrphans {
    /// Whether a Claude login refresh is in flight for any of the agents:
    /// they may be asked to end (Claude saves a refresh on SIGTERM), but not
    /// made to (a SIGKILL mid-refresh logs the user out).
    pub fn login_refreshing(&self) -> bool {
        self.claude_configs
            .iter()
            .any(|dir| crate::claude::refresh_lock::refresh_in_flight(dir))
    }
}

/// Every agent the ledgers in `data_dir` record that provably still runs,
/// with their process groups. Read only: no ledger is changed, nothing is
/// signalled.
///
/// For a caller that runs before the data dir's engine opens (`pill-node`'s
/// mark sweep): every ledger then belongs to an earlier run, this process's
/// own included, since an `execve` in place (a self-update) keeps the pid
/// and start time [`sweep`] skips as its own. A ledger from an earlier boot
/// names nothing; one whose engine runs and is not this process is left to
/// it.
pub fn recorded_orphans(data_dir: &Path) -> RecordedOrphans {
    #[cfg(unix)]
    {
        let mut found = RecordedOrphans::default();
        let Ok(entries) = std::fs::read_dir(data_dir.join(LEDGER_DIR)) else {
            return found;
        };
        // SAFETY: getpgid(0) only reads this process's own group.
        let ours = unsafe { libc::getpgid(0) };
        let me = std::process::id() as i32;
        let mut paths: Vec<PathBuf> = entries
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
            .collect();
        paths.sort();
        for path in paths {
            let Some(ledger) = std::fs::read(&path)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<Ledger>(&bytes).ok())
            else {
                continue;
            };
            if let (Some(theirs), Some(now)) = (ledger.boot_id.as_deref(), this_boot())
                && theirs != now
            {
                continue;
            }
            if ledger.engine.pid != me
                && super::still_same(ledger.engine.pid, Some(ledger.engine.start))
            {
                continue;
            }
            for agent in &ledger.agents {
                let now = observe(agent.pid);
                let live = now.as_ref().is_some_and(|now| is_recorded(agent, now));
                // A Claude it ran (or one left in its group) refreshes the
                // login in the agent's config dir: kept for what is stopped.
                let config = |found: &mut RecordedOrphans| {
                    if !found.claude_configs.contains(&agent.claude_config) {
                        found.claude_configs.push(agent.claude_config.clone());
                    }
                };
                if live && !found.pids.contains(&agent.pid) {
                    found.pids.push(agent.pid);
                    config(&mut found);
                }
                let group = agent.pgid;
                if group <= 1 || group == ours || found.pgids.contains(&group) {
                    continue;
                }
                let shim = is_shim(&agent.exe) || is_shim(Path::new(&agent.program));
                let leader_gone = if group == agent.pid {
                    now.is_none()
                } else {
                    super::proc_table::start_time(group).is_none()
                };
                if !shim && (live || leader_gone) {
                    found.pgids.push(group);
                    config(&mut found);
                }
            }
        }
        found.pids.sort_unstable();
        found.pgids.sort_unstable();
        found
    }
    #[cfg(not(unix))]
    {
        let _ = data_dir;
        RecordedOrphans::default()
    }
}

/// Whether the live process `now` is provably the recorded `agent` (as
/// [`judge`] tells it, whatever became of its engine): same start time, the
/// image or program it was launched as, and no `pill-shim`.
#[cfg(unix)]
fn is_recorded(agent: &Record, now: &Observed) -> bool {
    !matches!(
        judge(
            agent,
            Some(now),
            Recorder {
                pid: 0,
                alive: false
            },
            false
        ),
        Verdict::Gone | Verdict::Reused | Verdict::OtherExecutable | Verdict::Shim
    )
}

/// End one recorded agent and everything it started, if [`judge`] allows:
/// SIGTERM, then SIGKILL after [`GRACE`]. A login refresh in flight is
/// waited out first (up to [`LOGIN_WAIT`]; then it is left for later).
#[cfg(unix)]
async fn end(record: &Record, engine: Engine) -> Verdict {
    let deadline = tokio::time::Instant::now() + LOGIN_WAIT;
    loop {
        let refreshing = crate::claude::refresh_lock::refresh_in_flight(&record.claude_config);
        let recorder = Recorder {
            pid: engine.pid,
            alive: super::still_same(engine.pid, Some(engine.start)),
        };
        match judge(record, observe(record.pid).as_ref(), recorder, refreshing) {
            Verdict::LoginRefreshing => {
                let left = deadline.saturating_duration_since(tokio::time::Instant::now());
                if left.is_zero() {
                    return Verdict::LoginRefreshing;
                }
                crate::claude::refresh_lock::settle(&record.claude_config, left).await;
            }
            Verdict::End => {
                // What it started, while it is still there to trace them
                // from (shells in groups and sessions of their own).
                let mut tree = vec![super::Tracked {
                    pid: record.pid,
                    start: Some(record.start),
                }];
                tree.extend(super::descendants(record.pid as u32).await);
                let tree = without_shims(tree).await;
                // A refresh may have begun meanwhile.
                if crate::claude::refresh_lock::refresh_in_flight(&record.claude_config) {
                    continue;
                }
                super::terminate_tree(&tree, GRACE).await;
                return Verdict::End;
            }
            other => return other,
        }
    }
}

/// Linux: agents get `PR_SET_PDEATHSIG`, forked from a thread that lives as
/// long as the process.
#[cfg(target_os = "linux")]
mod linux {
    use super::{Child, Command};
    use std::sync::mpsc;

    struct Job {
        runtime: Option<tokio::runtime::Handle>,
        command: Command,
        reply: mpsc::SyncSender<(Command, std::io::Result<Child>)>,
        /// Panic in place of the spawn: the spawner must outlive it.
        #[cfg(test)]
        panic: bool,
    }

    fn spawner() -> Option<&'static mpsc::Sender<Job>> {
        static SPAWNER: std::sync::OnceLock<Option<mpsc::Sender<Job>>> = std::sync::OnceLock::new();
        SPAWNER
            .get_or_init(|| {
                let (sender, jobs) = mpsc::channel::<Job>();
                std::thread::Builder::new()
                    .name("zeron-agent-spawner".into())
                    .spawn(move || {
                        // Never returns: the sender lives in a static.
                        for mut job in jobs {
                            let spawned = run(&mut job);
                            let _ = job.reply.send((job.command, spawned));
                        }
                    })
                    .map_err(|error| {
                        tracing::warn!(%error, "no agent spawner thread; agents won't die with the engine")
                    })
                    .ok()
                    .map(|_| sender)
            })
            .as_ref()
    }

    /// Spawn `job`'s command on this (the spawner) thread with the death
    /// signal armed. Only here: a command spawned on any other thread
    /// (the fallback in [`spawn`]) must not get a death signal that follows
    /// that thread. A panic (a Tokio spawn with no runtime to enter) is an
    /// error for the caller, never the end of the spawner.
    fn run(job: &mut Job) -> std::io::Result<Child> {
        let engine = std::process::id() as libc::pid_t;
        // SAFETY: prctl and getppid are async-signal-safe, and nothing here
        // allocates.
        unsafe {
            job.command.pre_exec(move || {
                if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM) == -1 {
                    return Err(std::io::Error::last_os_error());
                }
                // The engine died before the death signal was armed.
                if libc::getppid() != engine {
                    return Err(std::io::Error::from_raw_os_error(libc::ESRCH));
                }
                Ok(())
            });
        }
        let entered = job.runtime.as_ref().map(|runtime| runtime.enter());
        #[cfg(test)]
        let panic = job.panic;
        let command = &mut job.command;
        let spawned = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            #[cfg(test)]
            if panic {
                panic!("a test's agent spawn panicked");
            }
            command.spawn()
        }));
        drop(entered);
        spawned.unwrap_or_else(|_| Err(std::io::Error::other("agent spawner panicked")))
    }

    pub(super) fn spawn(command: &mut Command) -> std::io::Result<Child> {
        send(command, false)
    }

    fn send(
        command: &mut Command,
        #[cfg_attr(not(test), allow(unused))] panic: bool,
    ) -> std::io::Result<Child> {
        let Some(spawner) = spawner() else {
            return command.spawn();
        };
        let (reply, answer) = mpsc::sync_channel(1);
        let job = Job {
            runtime: tokio::runtime::Handle::try_current().ok(),
            command: std::mem::replace(command, Command::new("")),
            reply,
            #[cfg(test)]
            panic,
        };
        if let Err(mpsc::SendError(job)) = spawner.send(job) {
            // Spawned here, on the caller's thread: no death signal.
            *command = job.command;
            return command.spawn();
        }
        // A fork can take a while: a runtime worker hands its tasks off first.
        let (returned, spawned) = super::super::unix_pool::off_runtime(|| answer.recv())
            .map_err(|_| std::io::Error::other("the agent spawner thread is gone"))?;
        *command = returned;
        spawned
    }

    /// [`spawn`], with the spawner thread panicking in place of the spawn.
    #[cfg(test)]
    pub(super) fn spawn_panicking(command: &mut Command) -> std::io::Result<Child> {
        send(command, true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record() -> Record {
        Record {
            pid: 4242,
            start: 1_700_000_000_000_000,
            exe: "/bin/bash".into(),
            program: "/home/me/.local/bin/claude".into(),
            pgid: 4242,
            cwd: Some("/tmp/worktree".into()),
            claude_config: "/tmp/home/.claude".into(),
        }
    }

    fn orphan() -> Observed {
        Observed {
            start: Some(record().start),
            exe: Some(record().exe),
            argv: vec!["/bin/sh".into(), record().program, "--print".into()],
            ppid: Some(1),
        }
    }

    /// The engine that recorded it, gone.
    const DEAD: Recorder = Recorder {
        pid: 900,
        alive: false,
    };

    #[test]
    fn only_the_recorded_orphan_is_ended() {
        assert_eq!(judge(&record(), Some(&orphan()), DEAD, false), Verdict::End);
    }

    #[test]
    fn an_exited_agent_is_left_alone() {
        assert_eq!(judge(&record(), None, DEAD, false), Verdict::Gone);
    }

    #[test]
    fn a_reused_pid_is_left_alone() {
        let now = Observed {
            start: Some(record().start + 1),
            ..orphan()
        };
        assert_eq!(judge(&record(), Some(&now), DEAD, false), Verdict::Reused);
        // A start time that can't be read proves nothing either.
        let unknown = Observed {
            start: None,
            ..orphan()
        };
        assert_eq!(
            judge(&record(), Some(&unknown), DEAD, false),
            Verdict::Reused
        );
    }

    #[test]
    fn another_executable_is_left_alone() {
        let now = Observed {
            exe: Some("/bin/zsh".into()),
            argv: vec!["zsh".into(), "-l".into()],
            ..orphan()
        };
        assert_eq!(
            judge(&record(), Some(&now), DEAD, false),
            Verdict::OtherExecutable
        );
        let unreadable = Observed {
            exe: None,
            argv: Vec::new(),
            ..orphan()
        };
        assert_eq!(
            judge(&record(), Some(&unreadable), DEAD, false),
            Verdict::OtherExecutable
        );
    }

    /// A script's interpreter changed image after launch (`env` became
    /// node, macOS `/bin/sh` became bash): the script it runs still names it.
    #[test]
    fn a_script_is_known_by_its_arguments() {
        let now = Observed {
            exe: Some("/opt/homebrew/bin/node".into()),
            argv: vec!["node".into(), record().program, "--print".into()],
            ..orphan()
        };
        assert_eq!(judge(&record(), Some(&now), DEAD, false), Verdict::End);
        // Not a mention further down its arguments.
        let mention = Observed {
            exe: Some("/usr/bin/grep".into()),
            argv: vec!["grep".into(), "-r".into(), "x".into(), record().program],
            ..orphan()
        };
        assert_eq!(
            judge(&record(), Some(&mention), DEAD, false),
            Verdict::OtherExecutable
        );
    }

    /// While its engine runs, an agent is that engine's: whoever its parent
    /// is, init included.
    #[test]
    fn an_agent_of_a_live_engine_is_left_alone() {
        let alive = Recorder {
            pid: 900,
            alive: true,
        };
        let child = Observed {
            ppid: Some(900),
            ..orphan()
        };
        assert_eq!(
            judge(&record(), Some(&child), alive, false),
            Verdict::NotOrphaned
        );
        assert_eq!(
            judge(&record(), Some(&orphan()), alive, false),
            Verdict::NotOrphaned
        );
        // Its parent unknown: not provably orphaned.
        let unknown = Observed {
            ppid: None,
            ..orphan()
        };
        assert_eq!(
            judge(&record(), Some(&unknown), DEAD, false),
            Verdict::NotOrphaned
        );
    }

    /// Adopted by a subreaper rather than init (Linux `systemd --user`): its
    /// ppid isn't 1, but its engine is gone.
    #[test]
    fn an_agent_adopted_by_a_subreaper_is_still_an_orphan() {
        let adopted = Observed {
            ppid: Some(1234),
            ..orphan()
        };
        assert_eq!(judge(&record(), Some(&adopted), DEAD, false), Verdict::End);
    }

    #[test]
    fn a_login_refresh_in_flight_holds_the_signal() {
        assert_eq!(
            judge(&record(), Some(&orphan()), DEAD, true),
            Verdict::LoginRefreshing
        );
        // Never a reason to end something that isn't ours.
        let reused = Observed {
            start: Some(1),
            ..orphan()
        };
        assert_eq!(judge(&record(), Some(&reused), DEAD, true), Verdict::Reused);
    }

    /// A detached `pill-shim` is never ended: recorded as the agent, or
    /// running at the recorded pid now.
    #[test]
    fn a_pill_shim_is_never_ended() {
        let shim = Record {
            exe: "/opt/pill/bin/pill-shim".into(),
            program: "/opt/pill/bin/pill-shim".into(),
            ..record()
        };
        let now = Observed {
            exe: Some(shim.exe.clone()),
            argv: vec![shim.program.clone(), "--socket".into()],
            ..orphan()
        };
        assert_eq!(judge(&shim, Some(&now), DEAD, false), Verdict::Shim);
        let became = Observed {
            exe: Some("/opt/pill/bin/pill-shim".into()),
            ..orphan()
        };
        assert_eq!(judge(&record(), Some(&became), DEAD, false), Verdict::Shim);
        // A name that merely contains it is not one.
        assert!(!is_shim(Path::new("/usr/bin/pill-shimmer")));
        assert!(is_shim(Path::new("pill-shim")));
    }

    #[cfg(unix)]
    #[test]
    fn the_claude_config_follows_the_commands_own_environment() {
        let mut command = Command::new("claude");
        command.env("CLAUDE_CONFIG_DIR", "/tmp/cfg");
        assert_eq!(claude_config_of(&command), PathBuf::from("/tmp/cfg"));
        command.env("CLAUDE_SECURESTORAGE_CONFIG_DIR", "/tmp/secure");
        assert_eq!(claude_config_of(&command), PathBuf::from("/tmp/secure"));
    }

    /// An orphan's refresh is waited out where its CLI saves it: in the
    /// folder an administrator names, but for a command of an Isolated VM.
    #[cfg(unix)]
    #[test]
    fn the_claude_config_is_an_administrators_but_in_a_vm() {
        const SIGN_IN: &str = "CLAUDE_SECURESTORAGE_CONFIG_DIR";
        let named = |name: &str, dir: &str| [(name.to_owned(), dir.to_owned())].into();
        let (sign_in, config) = (
            named(SIGN_IN, "/admins"),
            named("CLAUDE_CONFIG_DIR", "/theirs"),
        );
        let mut command = Command::new("claude");
        command
            .env("HOME", "/home/ada")
            .env_remove(SIGN_IN)
            .env_remove("CLAUDE_CONFIG_DIR");
        use claude_config_over as at;
        assert_eq!(
            at(&Default::default(), &command),
            PathBuf::from("/home/ada/.claude")
        );
        assert_eq!(at(&config, &command), PathBuf::from("/theirs"));
        command
            .env(SIGN_IN, "/own")
            .env("CLAUDE_CONFIG_DIR", "/cfg");
        assert_eq!(at(&sign_in, &command), PathBuf::from("/admins"));
        assert_eq!(at(&config, &command), PathBuf::from("/own"));
        assert_eq!(at(&named(SIGN_IN, " "), &command), PathBuf::from("/own"));
        command.env(crate::ISOLATED_VM_ENV, "vm_1");
        assert_eq!(at(&sign_in, &command), PathBuf::from("/own"));
        command.env_remove(crate::ISOLATED_VM_ENV);
        assert_eq!(at(&sign_in, &command), PathBuf::from("/admins"));
    }

    /// A caller's word on where its agent's Claude renews its sign-in is
    /// recorded as it is, whatever the command's environment says; with none,
    /// the environment's is.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_callers_claude_config_is_recorded_over_the_commands_own() {
        let data = tempfile::tempdir().unwrap();
        let attached = attach(data.path());
        let sleeper = || {
            let mut command = Command::new("sleep");
            command
                .arg("30")
                .env("CLAUDE_SECURESTORAGE_CONFIG_DIR", "/tmp/secure")
                .kill_on_drop(true);
            command
        };
        let by_environment = claude_config_of(&sleeper());
        for (said, want) in [
            (Some(PathBuf::from("/tmp/said")), PathBuf::from("/tmp/said")),
            (None, by_environment),
        ] {
            let mut child = match &said {
                Some(_) => spawn_with_claude_config(&mut sleeper(), said.clone()).unwrap(),
                None => spawn(&mut sleeper()).unwrap(),
            };
            let pid = child.id().unwrap() as i32;
            // As the next engine on this data dir reads it.
            let ledger = data
                .path()
                .join(LEDGER_DIR)
                .join(ledger_name(this_engine().unwrap()));
            let ledger: Ledger = serde_json::from_slice(&std::fs::read(ledger).unwrap()).unwrap();
            let agent = ledger.agents.iter().find(|agent| agent.pid == pid);
            assert_eq!(agent.unwrap().claude_config, want, "{said:?}");
            child.kill().await.unwrap();
        }
        drop(attached);
    }

    /// A pid reused by a later agent: the earlier agent's late `forget`
    /// (its start time) leaves the later one's record alone.
    #[cfg(unix)]
    #[test]
    fn forget_spares_a_later_agent_with_the_same_pid() {
        let mut later = std::process::Command::new("sleep")
            .arg("30")
            .spawn()
            .unwrap();
        let pid = later.id() as i32;
        let start = super::super::proc_table::start_time(pid).unwrap();
        state().agents.push(Record {
            pid,
            start,
            pgid: pid,
            ..record()
        });
        let recorded = || {
            state()
                .agents
                .iter()
                .any(|agent| agent.pid == pid && agent.start == start)
        };
        forget(pid as u32, Some(start - 1));
        assert!(recorded(), "an earlier agent's exit forgot the later one");
        // No start time to go by: kept while its process runs.
        forget(pid as u32, None);
        assert!(recorded(), "a running agent was forgotten");
        forget(pid as u32, Some(start));
        assert!(!recorded(), "the agent's own exit didn't forget it");
        later.kill().unwrap();
        later.wait().unwrap();
    }

    /// A ledger from an earlier boot is removed and nothing it names is
    /// signalled: its pids name other processes now. The same ledger from
    /// this boot has its orphan ended.
    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn a_ledger_from_an_earlier_boot_is_dropped_unswept() {
        let boot = this_boot().expect("Linux reports its boot id");
        let mut agent = std::process::Command::new("sleep")
            .arg("30")
            .spawn()
            .unwrap();
        let pid = agent.id() as i32;
        let config = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        // An engine that is gone.
        let engine = Engine {
            pid: i32::MAX,
            start: 1,
        };
        let path = data.path().join(LEDGER_DIR).join(ledger_name(engine));
        let earlier = Ledger {
            engine,
            boot_id: Some(format!("{boot}-earlier")),
            agents: vec![Record {
                pid,
                start: super::super::proc_table::start_time(pid).unwrap(),
                exe: super::super::proc_table::exe(pid).unwrap(),
                program: "sleep".into(),
                pgid: pid,
                cwd: None,
                claude_config: config.path().to_path_buf(),
            }],
        };
        write_ledger(&path, &earlier).unwrap();
        assert_eq!(sweep(data.path()).await, Vec::new());
        assert!(!path.exists(), "an earlier boot's ledger was kept");
        assert!(
            agent.try_wait().unwrap().is_none(),
            "an earlier boot's agent was ended"
        );
        let this = Ledger {
            boot_id: Some(boot.to_owned()),
            ..earlier
        };
        write_ledger(&path, &this).unwrap();
        assert_eq!(sweep(data.path()).await, vec![(pid, Verdict::End)]);
        agent.wait().unwrap();
    }

    /// Before its engine opens, `pill-node` reads every ledger: its own
    /// predecessor's over an `execve` in place (this pid and start time)
    /// included. Only a provably recorded agent is named, and a group only
    /// when it can be nothing else's: a stale record whose pid now runs
    /// another process (another start time, or another image) names
    /// neither it nor its group.
    #[cfg(target_os = "linux")]
    #[test]
    fn recorded_orphans_names_only_the_provable_agents_and_their_groups() {
        use std::os::unix::process::CommandExt;
        let spawn_leader = || {
            let mut command = std::process::Command::new("sleep");
            command.arg("30").process_group(0);
            command.spawn().unwrap()
        };
        let mut agent = spawn_leader();
        let mut reused = spawn_leader();
        let mut other_image = spawn_leader();
        let config = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        let entry = |child: &std::process::Child| {
            let pid = child.id() as i32;
            Record {
                pid,
                start: super::super::proc_table::start_time(pid).unwrap(),
                exe: super::super::proc_table::exe(pid).unwrap(),
                program: "sleep".into(),
                pgid: pid,
                cwd: None,
                claude_config: config.path().to_path_buf(),
            }
        };
        let stale = Record {
            start: entry(&reused).start + 1,
            ..entry(&reused)
        };
        let wrong_exe = Record {
            exe: "/opt/elsewhere/claude".into(),
            program: "/opt/elsewhere/claude".into(),
            ..entry(&other_image)
        };
        // Written by this very process, as before an `execve` in place.
        let me = this_engine().expect("this process's start time");
        let ledger = Ledger {
            engine: me,
            boot_id: this_boot().map(str::to_owned),
            agents: vec![entry(&agent), stale, wrong_exe],
        };
        let path = data.path().join(LEDGER_DIR).join(ledger_name(me));
        write_ledger(&path, &ledger).unwrap();
        let found = recorded_orphans(data.path());
        assert_eq!(found.pids, vec![agent.id() as i32], "{found:?}");
        assert_eq!(found.pgids, vec![agent.id() as i32], "{found:?}");
        assert_eq!(found.claude_configs, vec![config.path().to_path_buf()]);
        assert!(!found.login_refreshing());
        assert!(path.exists(), "the read changed the ledger");
        for child in [&mut agent, &mut reused, &mut other_image] {
            assert!(
                child.try_wait().unwrap().is_none(),
                "the read signalled a process"
            );
        }
        // The agent gone, its group's pid free: what is left of the group is
        // still named.
        agent.kill().unwrap();
        agent.wait().unwrap();
        let found = recorded_orphans(data.path());
        assert!(found.pids.is_empty(), "{found:?}");
        assert_eq!(found.pgids, vec![agent.id() as i32], "{found:?}");
        assert_eq!(
            found.claude_configs,
            vec![config.path().to_path_buf()],
            "a named group's login refresh is still waited out"
        );
        // An earlier boot's ledger names nothing.
        let earlier = Ledger {
            boot_id: Some("an-earlier-boot".into()),
            ..ledger
        };
        write_ledger(&path, &earlier).unwrap();
        assert_eq!(recorded_orphans(data.path()), RecordedOrphans::default());
        for mut child in [reused, other_image] {
            child.kill().unwrap();
            child.wait().unwrap();
        }
    }

    /// A spawn that panics on the spawner thread is the caller's error;
    /// the spawner lives on, and the next agent is still forked there with
    /// the death signal armed: it dies with its SIGKILLed engine. (Were the
    /// spawner gone, the fallback would spawn it with no death signal.)
    #[cfg(target_os = "linux")]
    #[test]
    fn linux_spawner_survives_a_panicking_spawn() {
        const ENGINE: &str = "ZERON_PANICKED_SPAWNER_ENGINE";
        if std::env::var_os(ENGINE).is_some() {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap();
            let _entered = runtime.enter();
            let mut command = Command::new("true");
            let error = linux::spawn_panicking(&mut command)
                .expect_err("a panicking spawn returned a child");
            assert_eq!(error.to_string(), "agent spawner panicked");
            assert_eq!(
                command.as_std().get_program(),
                "true",
                "the caller didn't get its command back"
            );
            let spawner_alive = std::fs::read_dir("/proc/self/task")
                .unwrap()
                .flatten()
                .filter_map(|task| std::fs::read_to_string(task.path().join("comm")).ok())
                // (Thread names are cut to 15 bytes.)
                .any(|name| name.trim() == "zeron-agent-spa");
            assert!(spawner_alive, "the spawner died with the panic");
            let mut command = Command::new("sleep");
            command.arg("300");
            let child = spawn(&mut command).unwrap();
            println!("agent {}", child.id().unwrap());
            std::mem::forget(child);
            std::thread::sleep(Duration::from_secs(600));
            return;
        }
        let mut engine = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "process::registry::tests::linux_spawner_survives_a_panicking_spawn",
                "--nocapture",
                "--test-threads=1",
            ])
            .env(ENGINE, "1")
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let mut out = std::io::BufReader::new(engine.stdout.take().unwrap());
        let agent = loop {
            let mut line = String::new();
            assert!(
                std::io::BufRead::read_line(&mut out, &mut line).unwrap() > 0,
                "engine exited"
            );
            // (After the harness's own "test … " on the same line.)
            if let Some((_, pid)) = line.trim().rsplit_once("agent ") {
                break pid.parse::<i32>().unwrap();
            }
        };
        engine.kill().unwrap();
        engine.wait().unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while observe(agent).is_some() {
            if std::time::Instant::now() > deadline {
                // SAFETY: the test's own sleep.
                unsafe { libc::kill(agent, libc::SIGKILL) };
                panic!("agent outlived its engine: forked without the death signal");
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// The death signal is armed on Linux: an agent of a process that is
    /// SIGKILLed gets SIGTERM from the kernel, even one forked while the
    /// caller ran on a thread that has since exited.
    #[cfg(target_os = "linux")]
    #[test]
    fn linux_agents_get_the_engines_death_signal() {
        if std::env::var_os("ZERON_PDEATHSIG_CHILD").is_some() {
            let runtime = tokio::runtime::Builder::new_multi_thread()
                .enable_all()
                .build()
                .unwrap();
            runtime.block_on(async {
                let child = tokio::task::spawn_blocking(|| {
                    let mut command = Command::new("sleep");
                    command.arg("300");
                    spawn(&mut command).unwrap()
                })
                .await
                .unwrap();
                println!("agent {}", child.id().unwrap());
                std::mem::forget(child);
                // Let the blocking thread retire: the agent must survive it.
                tokio::time::sleep(Duration::from_secs(600)).await;
            });
            return;
        }
        let mut engine = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "process::registry::tests::linux_agents_get_the_engines_death_signal",
                "--nocapture",
                "--test-threads=1",
            ])
            .env("ZERON_PDEATHSIG_CHILD", "1")
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let mut out = std::io::BufReader::new(engine.stdout.take().unwrap());
        let agent = loop {
            let mut line = String::new();
            assert!(
                std::io::BufRead::read_line(&mut out, &mut line).unwrap() > 0,
                "engine exited"
            );
            // (After the harness's own "test … " on the same line.)
            if let Some((_, pid)) = line.trim().rsplit_once("agent ") {
                break pid.parse::<i32>().unwrap();
            }
        };
        // Past tokio's 10 s blocking-thread keep-alive: the thread that
        // asked for the spawn is gone, the agent is not.
        std::thread::sleep(Duration::from_secs(12));
        assert!(
            observe(agent).is_some(),
            "agent died with its calling thread"
        );
        engine.kill().unwrap();
        engine.wait().unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while observe(agent).is_some() {
            if std::time::Instant::now() > deadline {
                // SAFETY: the test's own sleep.
                unsafe { libc::kill(agent, libc::SIGKILL) };
                panic!("agent outlived its engine");
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}
