//! The stop's own deadline (DUR-1).
//!
//! A node that stops (told by the hub, by a signal, or to restart on the
//! binary an update just swapped in) ends what it runs stage by stage, each
//! within a bound ([`bounded`]). Bounds kept by the async runtime are only
//! as good as the runtime: a worker thread stuck in the kernel, or every
//! worker held by blocking work, and none of them fires. So a plain OS
//! thread, started with the node ([`enable`]) and waiting from the moment
//! the node is told to stop ([`arm`], from [`crate::node::Node::close`]),
//! ends the process at [`DEADLINE`] however far the stop got.
//!
//! **Who ends the process.** Exactly one of `main` and the watchdog does
//! ([`ExitOwner`]). `main` claims it once its stop is over, before it takes
//! the restart asked for ([`claim_exit_for_main`]); the watchdog claims it
//! at its deadline. Whoever comes second never ends the process its own
//! way: `main`, coming second, parks for good (it never returns `Ok` and
//! exits `0` under a restart the watchdog is carrying out); the watchdog,
//! coming second, only keeps a last resort, in case `main`'s own way out
//! hangs.
//!
//! **How the watchdog ends it.** First a last resort is set: a thread that
//! does nothing but sleep [`LAST_RESORT`] and `_exit` (no I/O, no lock, no
//! log). Then a restart asked for ([`update::request_restart`]) is taken
//! and the update's guard started, before anything is said (what it says
//! reads no lock of the update's, which a stuck update may hold). Then what
//! the stop was doing is said, and the process ends as a stop that finished
//! would: the restart is carried out as `main` carries it out (an exit for
//! launchd to start the new binary, or the new binary run in this same
//! process); otherwise it `_exit`s with [`HARD_EXIT`], a
//! failure's code, which launchd and systemd take for a start. The update
//! under way ([`update::active_order`]) lives in this process and goes with
//! it: no retry is left refused behind an update that committed and never
//! restarted. Nothing it does to end the process waits on an `atexit`
//! handler or a static's destructor.
//!
//! The watchdog runs only in a node `main` started ([`enable`]): a test's
//! node that closes never has its process ended under it.

use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::update;

/// How long a stop may take, from the moment it is asked to the process
/// ending, before the watchdog ends it.
pub const DEADLINE: Duration = Duration::from_secs(30);

/// How long a way out (the watchdog's restart, or `main`'s own once it
/// owns the exit) is given past the deadline before the process is ended
/// outright.
pub const LAST_RESORT: Duration = Duration::from_secs(5);

/// The code a node the watchdog ends exits with, when no restart was asked
/// or it could not be carried out: a failure's, as an update's rollback
/// exits ([`update::SUPERVISOR_ROLLBACK_EXIT`]), which a supervisor takes
/// for a start.
pub const HARD_EXIT: i32 = update::SUPERVISOR_ROLLBACK_EXIT;

/// Who ends the process: nobody yet, `main` (its stop is over), or the
/// watchdog (its deadline came first). Claimed once, by one of them.
pub struct ExitOwner {
    owner: AtomicU8,
    /// `main` took the restart asked for, and is carrying it out.
    restart_taken: AtomicBool,
}

/// Which of them claimed the exit ([`ExitOwner`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Owner {
    Unclaimed,
    Main,
    Watchdog,
}

const UNCLAIMED: u8 = 0;
const MAIN: u8 = 1;
const WATCHDOG: u8 = 2;

impl Default for ExitOwner {
    fn default() -> Self {
        Self::new()
    }
}

impl ExitOwner {
    pub const fn new() -> Self {
        ExitOwner { owner: AtomicU8::new(UNCLAIMED), restart_taken: AtomicBool::new(false) }
    }

    /// `main` claims the exit: false when the watchdog has it already.
    pub fn claim_for_main(&self) -> bool {
        self.claim(MAIN)
    }

    /// The watchdog claims the exit: false when `main` has it already.
    pub fn claim_for_watchdog(&self) -> bool {
        self.claim(WATCHDOG)
    }

    fn claim(&self, who: u8) -> bool {
        match self.owner.compare_exchange(UNCLAIMED, who, Ordering::AcqRel, Ordering::Acquire) {
            Ok(_) => true,
            Err(held) => held == who,
        }
    }

    pub fn owner(&self) -> Owner {
        match self.owner.load(Ordering::Acquire) {
            MAIN => Owner::Main,
            WATCHDOG => Owner::Watchdog,
            _ => Owner::Unclaimed,
        }
    }

    /// `main`, owning the exit, took the restart asked for.
    pub fn mark_restart_taken(&self) {
        self.restart_taken.store(true, Ordering::Release);
    }

    pub fn restart_taken(&self) -> bool {
        self.restart_taken.load(Ordering::Acquire)
    }

    /// The code the last resort ends the process with: `0` only when
    /// `main` owns the exit of a stop with no restart (a clean stop whose
    /// own end hung); a failure's code otherwise, so the supervisor starts
    /// the node again.
    pub fn last_resort_code(&self) -> i32 {
        if self.owner() == Owner::Main && !self.restart_taken() { 0 } else { HARD_EXIT }
    }
}

/// What the watchdog of this process was set up with ([`enable`]).
struct Setup {
    data: PathBuf,
    deadline: Duration,
    /// Set by [`arm`], waited on by the watchdog's thread.
    armed: Mutex<bool>,
    told: Condvar,
}

static SETUP: OnceLock<Setup> = OnceLock::new();
static ARMED: AtomicBool = AtomicBool::new(false);
static STAGES: Stages = Stages::new();
static EXIT: ExitOwner = ExitOwner::new();

/// Turn the watchdog on for this process, for a node whose folder is
/// `data`, with `deadline` for its stop: its thread starts now, while
/// starting one is sure to work, and waits to be [`arm`]ed. Only the first
/// call counts.
pub fn enable(data: PathBuf, deadline: Duration) {
    if SETUP.set(Setup { data, deadline, armed: Mutex::new(false), told: Condvar::new() }).is_err() {
        return;
    }
    let started = std::thread::Builder::new().name("stop-watchdog".into()).spawn(|| {
        let Some(setup) = SETUP.get() else { return };
        let mut armed = setup.armed.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        while !*armed {
            armed = setup.told.wait(armed).unwrap_or_else(std::sync::PoisonError::into_inner);
        }
        drop(armed);
        std::thread::sleep(setup.deadline);
        fire(&EXIT, &STAGES, &setup.data);
    });
    if let Err(err) = started {
        tracing::error!(error = %err, "node stop: its watchdog did not start; a stop runs unwatched");
    }
}

/// The node is stopping, for `why`: the watchdog starts counting, once.
/// Nothing when it was never [`enable`]d. Never blocks but for the moment
/// it takes to tell the watchdog's thread.
pub fn arm(why: &str) {
    let Some(setup) = SETUP.get() else { return };
    if ARMED.swap(true, Ordering::AcqRel) {
        return;
    }
    STAGES.begin(why);
    *setup.armed.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = true;
    setup.told.notify_all();
}

/// Whether the watchdog of this process is counting.
pub fn armed() -> bool {
    ARMED.load(Ordering::Acquire)
}

/// `main`'s stop is over and it ends the process now: true when it owns
/// the exit. False when the watchdog has it already: `main` must then never
/// end the process itself (park, for good).
pub fn claim_exit_for_main() -> bool {
    EXIT.claim_for_main()
}

/// Who has claimed the exit of this process so far ([`ExitOwner`]).
pub fn exit_owner() -> Owner {
    EXIT.owner()
}

/// `main`, owning the exit, took the restart asked for: a last resort
/// that ends it exits with a failure's code, for its supervisor to start it.
pub fn mark_restart_taken() {
    EXIT.mark_restart_taken();
}

/// The stop is at `stage` now, for the watchdog's summary.
pub fn stage(stage: &'static str) {
    STAGES.at(stage);
}

/// `work`, as stage `stage` of the stop ([`stage`]), waited for up to
/// `bound` ([`within`]).
pub async fn bounded<F: std::future::Future>(stage: &'static str, bound: Duration, work: F) -> bool {
    self::stage(stage);
    within(stage, bound, work).await
}

/// `work` waited for up to `bound`: false, with `name` in the log, when it
/// was let go unfinished. Says nothing to the watchdog's summary (a stage
/// of several at once is named by its caller).
pub async fn within<F: std::future::Future>(name: &'static str, bound: Duration, work: F) -> bool {
    let began = tokio::time::Instant::now();
    match tokio::time::timeout(bound, work).await {
        Ok(_) => {
            tracing::debug!(stage = name, ms = began.elapsed().as_millis() as u64, "node stop: a stage ended");
            true
        }
        Err(_) => {
            tracing::warn!(stage = name, bound_ms = bound.as_millis() as u64, "node stop: a stage did not end within its bound; the stop goes on without it");
            false
        }
    }
}

/// Where a stop is: why it began, when, and the stage it is at.
pub struct Stages {
    now: Mutex<Option<Now>>,
}

#[derive(Clone)]
struct Now {
    why: String,
    began: Instant,
    stage: &'static str,
    stage_began: Instant,
}

impl Default for Stages {
    fn default() -> Self {
        Self::new()
    }
}

impl Stages {
    pub const fn new() -> Self {
        Stages { now: Mutex::new(None) }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Option<Now>> {
        self.now.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// The stop began, for `why`.
    pub fn begin(&self, why: &str) {
        let at = Instant::now();
        let mut now = self.lock();
        if now.is_none() {
            *now = Some(Now { why: why.to_owned(), began: at, stage: "asked", stage_began: at });
        }
    }

    /// The stop is at `stage`.
    pub fn at(&self, stage: &'static str) {
        let at = Instant::now();
        let mut now = self.lock();
        match now.as_mut() {
            Some(now) => {
                now.stage = stage;
                now.stage_began = at;
            }
            None => *now = Some(Now { why: String::new(), began: at, stage, stage_began: at }),
        }
    }

    /// What the watchdog says when it fires, a restart taken to carry out
    /// (`restart_planned`) or not. Never waits on a lock another thread may
    /// hold for ever (its own, read with `try_lock`; never the update's): a
    /// stage it cannot read now is said so.
    pub fn summary(&self, restart_planned: bool) -> String {
        let now = match self.now.try_lock() {
            Ok(now) => Some(now.clone()),
            Err(std::sync::TryLockError::Poisoned(now)) => Some(now.into_inner().clone()),
            Err(std::sync::TryLockError::WouldBlock) => None,
        };
        let mut said = match now {
            Some(Some(now)) => format!(
                "why: {}; stage: {} for {} ms; stopping for {} ms",
                if now.why.is_empty() { "not said" } else { now.why.as_str() },
                now.stage,
                now.stage_began.elapsed().as_millis(),
                now.began.elapsed().as_millis()
            ),
            Some(None) => "stage: not begun".to_owned(),
            None => "stage: not read (held)".to_owned(),
        };
        said.push_str(&format!("; restart planned: {restart_planned}"));
        said
    }
}

/// Start a watchdog's thread for tests and tools: once `deadline` has
/// passed, `fire` is called on it with `stages`' summary. A plain OS
/// thread, never the async runtime's: nothing the runtime is stuck on
/// holds it up. It takes no restart (none is planned). (The node's own is
/// [`enable`]d and [`arm`]ed.)
pub fn watch(stages: &'static Stages, deadline: Duration, fire: impl FnOnce(String) + Send + 'static) -> std::io::Result<std::thread::JoinHandle<()>> {
    std::thread::Builder::new().name("stop-watchdog".into()).spawn(move || {
        std::thread::sleep(deadline);
        fire(stages.summary(false));
    })
}

/// The watchdog's deadline came. The last resort first, before anything
/// that could hang (a summary, a log, an update's lock): it ends the
/// process [`LAST_RESORT`] from now whatever else happens. Then the
/// restart asked for is taken and its guard started, before the summary
/// and the log: what is said never holds up the update's way out, and the
/// summary reads no lock of the update's (one wedged under a stuck update
/// would stall it).
fn fire(exit: &'static ExitOwner, stages: &Stages, data: &std::path::Path) {
    let ours = exit.claim_for_watchdog();
    let resort = std::thread::Builder::new().name("stop-last-resort".into()).spawn(move || {
        std::thread::sleep(LAST_RESORT);
        hard_exit(exit.last_resort_code())
    });
    if !ours {
        // `main` ends the process itself; its end is only watched.
        say(&format!("pill-node: the stop's deadline passed while it was ending the process itself; ended in {} s if it has not\n", LAST_RESORT.as_secs()));
        if resort.is_err() {
            std::thread::sleep(LAST_RESORT);
            hard_exit(exit.last_resort_code());
        }
        return;
    }
    let plan = update::take_restart();
    let guard_started = plan.as_ref().is_some_and(start_guard);
    let summary = stages.summary(plan.is_some());
    say(&format!("pill-node: the stop did not end in time ({summary}); the process is ended\n"));
    tracing::error!(%summary, "node stop: the stop did not end in time; the process is ended");
    if let Some(plan) = &plan {
        restart_now(data, plan, guard_started);
    }
    hard_exit(HARD_EXIT)
}

/// Start `plan`'s update guard beside this process, as `main` does before
/// it restarts: true when one started.
#[cfg(unix)]
fn start_guard(plan: &update::Restart) -> bool {
    update::start_guard(plan, std::process::id())
}

#[cfg(not(unix))]
fn start_guard(_plan: &update::Restart) -> bool {
    false
}

/// Carry out `plan` from here, as `main` does once a stop has ended, its
/// guard started already (`guard_started`, [`fire`]): an exit for launchd
/// to start the new binary, or the new binary run in this process. Returns
/// only when neither was done (then the old binary was tried, as `main`
/// tries it).
#[cfg(unix)]
fn restart_now(data: &std::path::Path, plan: &update::Restart, guard_started: bool) {
    if let update::RestartStrategy::ExitForSupervisor { .. } = update::restart_strategy()
        && update::hand_to_supervisor(data, plan)
    {
        let code = update::supervisor_exit_code(plan, guard_started);
        say(&format!("pill-node: exiting ({code}) for launchd to start {}\n", plan.exe.display()));
        hard_exit(code);
    }
    say(&format!("pill-node: restarting on {} from the stop's watchdog\n", plan.exe.display()));
    let err = update::exec(plan);
    let _ = update::exec_failed(data, plan, &err);
}

#[cfg(not(unix))]
fn restart_now(_data: &std::path::Path, _plan: &update::Restart, _guard_started: bool) {}

/// Write to standard error, never panicking (a closed stderr, a broken
/// pipe) and flushed at once.
fn say(text: &str) {
    let mut err = std::io::stderr();
    let _ = err.write_all(text.as_bytes());
    let _ = err.flush();
}

/// End the process at once: no `atexit` handler, no destructor, no flush.
fn hard_exit(code: i32) -> ! {
    #[cfg(unix)]
    // SAFETY: `_exit` ends the process; it has no preconditions.
    unsafe {
        libc::_exit(code)
    }
    #[cfg(not(unix))]
    std::process::exit(code)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The watchdog fires on its own thread at its deadline, though the
    /// async runtime the stop runs on is held by blocking work the whole
    /// time (the 48-minute hang of `0.1.1-redpill.28`).
    #[test]
    fn it_fires_while_the_runtime_is_stuck() {
        static STUCK: Stages = Stages::new();
        STUCK.begin("the node is restarting on version 9.9.9");
        let (said, heard) = std::sync::mpsc::channel();
        let began = Instant::now();
        watch(&STUCK, Duration::from_millis(200), move |summary| {
            let _ = said.send((summary, began.elapsed()));
        })
        .unwrap();
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            STUCK.at("engine");
            // The one thread the runtime has, held: no timer of its fires.
            std::thread::sleep(Duration::from_millis(1_500));
        });
        let (summary, at) = heard.recv_timeout(Duration::from_secs(1)).expect("the watchdog fired");
        assert!(at < Duration::from_millis(1_000), "fired at {at:?}, while the runtime was still held");
        assert!(summary.contains("stage: engine"), "{summary}");
        assert!(summary.contains("version 9.9.9"), "{summary}");
    }

    /// A stage that never ends is let go at its bound, and the summary
    /// names the stage it was at.
    #[tokio::test]
    async fn a_hung_stage_is_let_go_at_its_bound() {
        let began = Instant::now();
        assert!(!bounded("vms", Duration::from_millis(100), std::future::pending::<()>()).await);
        assert!(began.elapsed() < Duration::from_secs(2));
        assert!(bounded("jobs", Duration::from_secs(1), async {}).await);
        assert!(!within("routines", Duration::from_millis(50), std::future::pending::<()>()).await);
    }

    #[test]
    fn its_summary_says_where_the_stop_is() {
        let stages = Stages::new();
        assert!(stages.summary(false).starts_with("stage: not begun"));
        stages.begin("told by the hub");
        stages.at("engine");
        let summary = stages.summary(false);
        assert!(summary.contains("why: told by the hub"), "{summary}");
        assert!(summary.contains("stage: engine"), "{summary}");
        assert!(summary.ends_with("; restart planned: false"), "{summary}");
        // DUR-1 (Review 2 Minor 4): the restart is said as the watchdog
        // took it, never read from the update's own lock.
        assert!(stages.summary(true).ends_with("; restart planned: true"));
        // A second begin never resets when the stop began, nor why.
        stages.begin("again");
        assert!(stages.summary(false).contains("why: told by the hub"));
        // Held by another thread: the summary never waits for it, and
        // still says the restart.
        let held = stages.now.lock().unwrap();
        let summary = stages.summary(true);
        assert!(summary.starts_with("stage: not read (held)"), "{summary}");
        assert!(summary.ends_with("; restart planned: true"), "{summary}");
        drop(held);
    }

    /// Never enabled (a test's node, any process `main` did not set up),
    /// a close arms nothing: no thread will ever end the process.
    #[test]
    fn a_node_never_enabled_is_never_ended() {
        if SETUP.get().is_some() {
            return;
        }
        arm("a test's node closes");
        assert!(!armed());
    }

    /// DUR-1 (Review 1 P2-1): the watchdog's claim first, and `main`
    /// cannot take the exit (it parks), and the last resort's code is a
    /// failure's.
    #[test]
    fn once_the_watchdog_owns_the_exit_main_cannot_claim_it() {
        let exit = ExitOwner::new();
        assert_eq!(exit.owner(), Owner::Unclaimed);
        assert!(exit.claim_for_watchdog());
        assert!(!exit.claim_for_main(), "main never ends the process under the watchdog");
        assert_eq!(exit.owner(), Owner::Watchdog);
        assert_eq!(exit.last_resort_code(), HARD_EXIT);
        assert!(exit.claim_for_watchdog(), "claimed again by its owner: still its own");
    }

    /// `main` first: the watchdog only keeps its last resort, whose code
    /// is a clean stop's `0`, or a failure's once `main` took a restart.
    #[test]
    fn once_main_owns_the_exit_the_last_resort_follows_what_it_took() {
        let exit = ExitOwner::new();
        assert!(exit.claim_for_main());
        assert!(!exit.claim_for_watchdog());
        assert_eq!(exit.owner(), Owner::Main);
        assert_eq!(exit.last_resort_code(), 0, "a clean stop whose end hung exits clean");
        exit.mark_restart_taken();
        assert!(exit.restart_taken());
        assert_eq!(exit.last_resort_code(), HARD_EXIT, "a restart under way: the supervisor starts it again");
    }

    /// Unclaimed at the last resort (neither got there): a failure's code.
    #[test]
    fn an_unclaimed_exit_ends_with_a_failures_code() {
        assert_eq!(ExitOwner::new().last_resort_code(), HARD_EXIT);
    }
}
