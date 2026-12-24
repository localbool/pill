//! Whether the runner's one loop ([`super::Runner::run`]) is moving.
//!
//! The record writes, routines tick and the phase beats on their own, so a
//! runner stuck inside one message (a handler that never returns, a worker
//! pegged in a loop) left `/healthz` saying `ok` while nothing was
//! dispatched (bugs/triage #44976). This watches the loop itself:
//!
//! - every message (and every step of the runner's start, and the steps
//!   inside the heaviest messages) is entered as a stage ([`StageGuard`]):
//!   one held too long is a stall, and says which stage it is;
//! - a canary ([`super::Msg::Canary`]) is sent down the runner's own queue
//!   now and then, from an OS thread of its own ([`RunnerWatch`]) that no
//!   busy Tokio worker can starve: one not taken up in time is a stall,
//!   whatever the runner is doing;
//! - every batch of events the record hands the runner is noted with when
//!   it was handed ([`RunnerHealth::note_events_enqueued`]) and let go once
//!   the runner took it in ([`RunnerHealth::events_seen`]): the oldest
//!   still waiting says how far behind the runner is.
//!
//! The lag is the longest of the three. Past `runner_warn_ms` a warning is
//! said in the log; past `runner_stall_ms` the runner is stalled: said in
//! the log with the stage, the revisions, and (on Linux) the hottest
//! threads of the process with where they wait, again every
//! `runner_diag_every_ms` while it lasts, and once more when it clears.
//! `/healthz` says the state in a word and the lag in numbers alone
//! ([`RunnerPublic`]): never a stage, a thread, a path or an error.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use pill_proto::Revision;
use tokio::sync::{mpsc, watch};

use super::Msg;

/// Where the runner is, as `/healthz` says it in one word.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RunnerState {
    /// Spawned, its start (seats, reconcile, ...) not yet done.
    Starting,
    /// Its loop runs and keeps up.
    Healthy,
    /// A stage, the canary or a batch of events has waited
    /// `runner_stall_ms` or more.
    Stalled,
    /// Not watched: a shadow hub, which dispatches nothing, or a front with
    /// no runner beside it.
    Disabled,
}

impl RunnerState {
    /// The one word `/healthz` says.
    pub fn name(self) -> &'static str {
        match self {
            RunnerState::Starting => "starting",
            RunnerState::Healthy => "healthy",
            RunnerState::Stalled => "stalled",
            RunnerState::Disabled => "disabled",
        }
    }
}

/// How the runner is watched (`Config::runner_*_ms`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Thresholds {
    /// How often a canary is sent. Zero: never.
    pub canary_ms: u64,
    /// A lag this long is warned of. Zero: never.
    pub warn_ms: u64,
    /// A lag this long is a stall. Zero: never (an operator's bypass).
    pub stall_ms: u64,
    /// While warned or stalled, how often it is said again.
    pub diag_every_ms: u64,
}

impl Thresholds {
    pub const DEFAULT: Thresholds = Thresholds { canary_ms: 5_000, warn_ms: 15_000, stall_ms: 60_000, diag_every_ms: 30_000 };

    pub fn of(config: &crate::config::Config) -> Thresholds {
        Thresholds { canary_ms: config.runner_canary_ms, warn_ms: config.runner_warn_ms, stall_ms: config.runner_stall_ms, diag_every_ms: config.runner_diag_every_ms }
    }

    /// How often the watch looks: often enough for the shortest of its
    /// bounds, never more than a second apart nor less than 10 ms.
    pub fn poll(&self) -> Duration {
        let mut every = 1_000u64;
        if self.canary_ms > 0 {
            every = every.min(self.canary_ms);
        }
        if self.warn_ms > 0 {
            every = every.min(self.warn_ms / 2);
        }
        if self.stall_ms > 0 {
            every = every.min(self.stall_ms / 2);
        }
        Duration::from_millis(every.clamp(10, 1_000))
    }
}

/// What `/healthz` may say of the runner: a word and two numbers, nothing
/// else ever (it is read from any origin).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RunnerPublic {
    pub state: RunnerState,
    /// The longest of the stage held, the canary in flight and the oldest
    /// batch of events waiting, in milliseconds; 0 when idle and caught up.
    pub lag_ms: u64,
    /// How many revisions the record is past what the runner took in,
    /// while a batch of events waits for it; 0 when none does.
    pub rev_lag: u64,
}

impl RunnerPublic {
    pub const DISABLED: RunnerPublic = RunnerPublic { state: RunnerState::Disabled, lag_ms: 0, rev_lag: 0 };
}

/// Everything the watch knows, for tests and the log. Never on `/healthz`.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RunnerSnapshot {
    pub state: Option<RunnerState>,
    pub lag_ms: u64,
    pub rev_lag: u64,
    /// The innermost stage held now, if any.
    pub stage: Option<&'static str>,
    pub detail: Option<String>,
    /// How long the outermost stage (the message, or the start's step) has
    /// been held.
    pub stage_elapsed_ms: u64,
    /// How long the innermost stage has been held.
    pub sub_elapsed_ms: u64,
    pub canary_sent: u64,
    pub canary_acked: u64,
    pub canary_lag_ms: u64,
    pub seen_rev: u64,
    pub record_rev: u64,
    pub pending_batches: usize,
    pub oldest_event_age_ms: u64,
    /// Warnings said, one per episode.
    pub warn_count: u64,
    /// Stalls said, one per episode.
    pub stall_count: u64,
    /// Episodes (warned or stalled) that cleared.
    pub cleared_count: u64,
    /// Whether a warning or a stall is under way, not yet cleared.
    pub in_episode: bool,
    pub last_warn_stage: Option<&'static str>,
    pub last_stall_stage: Option<&'static str>,
    /// The last line the watch said in the log.
    pub last_diagnostic: Option<String>,
}

/// The most batches of events kept waiting: past it the newest entry takes
/// the newer revision, so the oldest's time is kept and memory stays
/// bounded under any backlog.
pub const PENDING_MOST: usize = 4_096;

/// The longest a stage's detail is kept, in characters.
pub const DETAIL_MOST: usize = 120;

/// The stage said of a runner whose queue closed while the hub runs.
pub const GONE_STAGE: &str = "runner:gone";

struct Frame {
    stage: &'static str,
    detail: Option<String>,
    since: Instant,
}

#[derive(Default)]
struct Live {
    /// The stages held, outermost first.
    stages: Vec<Frame>,
    started: bool,
    canary_sent: u64,
    canary_acked: u64,
    /// When the canary in flight was sent; None with none in flight.
    canary_in_flight: Option<Instant>,
    canary_last_sent: Option<Instant>,
    /// Batches of events handed to the runner and not yet taken in: their
    /// newest revision and when they were handed, oldest first.
    pending: VecDeque<(u64, Instant)>,
    /// When the runner's queue was found closed while the hub still runs
    /// (its loop ended or panicked): it never moves again.
    runner_gone_since: Option<Instant>,
}

/// A warning or a stall, from when it was first seen till it clears.
struct Episode {
    /// When the lag that made it began.
    began: Instant,
    stage: Option<&'static str>,
    warned: bool,
    stalled: bool,
    last_said: Instant,
}

#[derive(Default)]
struct Diag {
    episode: Option<Episode>,
    warn_count: u64,
    stall_count: u64,
    cleared_count: u64,
    last_warn_stage: Option<&'static str>,
    last_stall_stage: Option<&'static str>,
    last_diagnostic: Option<String>,
}

/// One look at the loop.
#[derive(Clone, Debug, Default)]
struct Measure {
    stage: Option<&'static str>,
    detail: Option<String>,
    stage_elapsed_ms: u64,
    sub_elapsed_ms: u64,
    canary_sent: u64,
    canary_acked: u64,
    canary_lag_ms: u64,
    seen_rev: u64,
    record_rev: u64,
    rev_lag: u64,
    pending_batches: usize,
    oldest_event_age_ms: u64,
    lag_ms: u64,
    started: bool,
    /// The runner's queue closed while the hub runs ([`RunnerHealth::mark_runner_gone`]).
    runner_gone: bool,
}

/// The runner's liveness: written by the runner (stages, canaries, revisions
/// taken in) and the record (batches handed), read by `/healthz` and the
/// watch thread.
pub struct RunnerHealth {
    enabled: bool,
    thresholds: Thresholds,
    live: Mutex<Live>,
    diag: Mutex<Diag>,
    seen_rev: AtomicU64,
    record_rev: OnceLock<watch::Receiver<Revision>>,
    /// Set to stop the watch thread; `wake` wakes it.
    stop: Mutex<bool>,
    wake: Condvar,
}

impl std::fmt::Debug for RunnerHealth {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let public = self.public();
        f.debug_struct("RunnerHealth").field("state", &public.state).field("lag_ms", &public.lag_ms).field("rev_lag", &public.rev_lag).finish()
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn ms(duration: Duration) -> u64 {
    u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
}

/// `detail` cut to [`DETAIL_MOST`] characters.
fn bounded(detail: String) -> String {
    match detail.char_indices().nth(DETAIL_MOST) {
        Some((at, _)) => detail[..at].to_owned(),
        None => detail,
    }
}

impl RunnerHealth {
    pub fn new(thresholds: Thresholds, enabled: bool) -> Arc<RunnerHealth> {
        Arc::new(RunnerHealth {
            enabled,
            thresholds,
            live: Mutex::default(),
            diag: Mutex::default(),
            seen_rev: AtomicU64::new(0),
            record_rev: OnceLock::new(),
            stop: Mutex::new(false),
            wake: Condvar::new(),
        })
    }

    /// Not watched: a shadow hub's.
    pub fn disabled() -> Arc<RunnerHealth> {
        RunnerHealth::new(Thresholds::DEFAULT, false)
    }

    pub fn enabled(&self) -> bool {
        self.enabled
    }

    pub fn thresholds(&self) -> Thresholds {
        self.thresholds
    }

    /// The record's revision, read from here on (`Record::follow`).
    pub fn follow_record(&self, revision: watch::Receiver<Revision>) {
        let _ = self.record_rev.set(revision);
    }

    /// The revision the runner has taken in at its start.
    pub fn set_seen(&self, rev: Revision) {
        self.seen_rev.fetch_max(rev.0, Ordering::Relaxed);
    }

    /// Enters `stage` (a fixed, low-cardinality name), with an operational
    /// `detail` (a thread's or node's id, a range of revisions; never what a
    /// message says), held until the guard is dropped.
    pub fn enter(&self, stage: &'static str, detail: Option<String>) -> StageGuard<'_> {
        let mut live = lock(&self.live);
        let depth = live.stages.len();
        live.stages.push(Frame { stage, detail: detail.map(bounded), since: Instant::now() });
        StageGuard { health: self, depth }
    }

    /// The runner's start is done: its loop takes messages from now on.
    /// What waited for it meanwhile is aged from now, not from before.
    pub fn started(&self) {
        let now = Instant::now();
        let mut live = lock(&self.live);
        live.started = true;
        for entry in live.pending.iter_mut() {
            entry.1 = entry.1.max(now);
        }
    }

    /// The record hands the runner a batch of events, the newest at `rev`.
    pub fn note_events_enqueued(&self, rev: Revision) {
        if !self.enabled {
            return;
        }
        let now = Instant::now();
        let mut live = lock(&self.live);
        if live.pending.len() >= PENDING_MOST {
            if let Some(last) = live.pending.back_mut() {
                last.0 = last.0.max(rev.0);
            }
        } else {
            live.pending.push_back((rev.0, now));
        }
    }

    /// The runner took in every event up to `rev`.
    pub fn events_seen(&self, rev: Revision) {
        self.seen_rev.fetch_max(rev.0, Ordering::Relaxed);
        let mut live = lock(&self.live);
        while live.pending.front().is_some_and(|(at, _)| *at <= rev.0) {
            live.pending.pop_front();
        }
    }

    /// A canary to send now, if one is due: none in flight, the last sent
    /// `runner_canary_ms` ago or more, and the runner's start done.
    pub fn canary_due(&self, now: Instant) -> Option<u64> {
        if !self.enabled || self.thresholds.canary_ms == 0 {
            return None;
        }
        let mut live = lock(&self.live);
        let due = live.started && live.canary_in_flight.is_none() && live.canary_last_sent.is_none_or(|at| ms(now.saturating_duration_since(at)) >= self.thresholds.canary_ms);
        if !due {
            return None;
        }
        live.canary_sent += 1;
        live.canary_in_flight = Some(now);
        live.canary_last_sent = Some(now);
        Some(live.canary_sent)
    }

    /// The runner's queue closed while the hub runs (its loop ended or
    /// panicked): it never moves again, so it is stalled from now on (with
    /// a stall bound at all), said once in the log. Returns what it said.
    fn mark_runner_gone(&self, now: Instant) -> String {
        lock(&self.live).runner_gone_since.get_or_insert(now);
        let measure = self.measure(now);
        let line = format!("pill-hub: runner gone: its queue closed while the hub runs: {}", describe(&measure));
        let mut diag = lock(&self.diag);
        diag.stall_count += 1;
        diag.last_stall_stage = Some(GONE_STAGE);
        diag.last_diagnostic = Some(line.clone());
        drop(diag);
        eprintln!("{line}");
        line
    }

    /// Whether the watch was told to stop (the hub stops or drains).
    fn is_stopped(&self) -> bool {
        *lock(&self.stop)
    }

    /// The runner took canary `seq` up.
    pub fn canary_acked(&self, seq: u64) {
        let mut live = lock(&self.live);
        live.canary_acked = live.canary_acked.max(seq);
        if live.canary_acked >= live.canary_sent {
            live.canary_in_flight = None;
        }
    }

    fn measure(&self, now: Instant) -> Measure {
        let record_rev = self.record_rev.get().map(|rev| rev.borrow().0).unwrap_or(0);
        let seen_rev = self.seen_rev.load(Ordering::Relaxed);
        let live = lock(&self.live);
        let since = |at: Instant| ms(now.saturating_duration_since(at));
        let outer = live.stages.first();
        let inner = live.stages.last();
        let stage_elapsed_ms = outer.map(|frame| since(frame.since)).unwrap_or(0);
        let sub_elapsed_ms = inner.map(|frame| since(frame.since)).unwrap_or(0);
        // Before its start is done, only the step it is in counts: what
        // waits meanwhile is aged once it is ([`RunnerHealth::started`]).
        let canary_lag_ms = live.canary_in_flight.filter(|_| live.started).map(since).unwrap_or(0);
        let oldest_event_age_ms = live.pending.front().filter(|_| live.started).map(|(_, at)| since(*at)).unwrap_or(0);
        let gone_ms = live.runner_gone_since.map(since).unwrap_or(0);
        // Commits that told the runner nothing are no lag: only while a
        // batch waits is the record ahead of it.
        let tail = live.pending.back().map(|(rev, _)| *rev).unwrap_or(0);
        let rev_lag = if live.pending.is_empty() { 0 } else { record_rev.max(tail).saturating_sub(seen_rev) };
        Measure {
            stage: inner.map(|frame| frame.stage).or(live.runner_gone_since.map(|_| GONE_STAGE)),
            detail: inner.and_then(|frame| frame.detail.clone()),
            stage_elapsed_ms,
            sub_elapsed_ms,
            canary_sent: live.canary_sent,
            canary_acked: live.canary_acked,
            canary_lag_ms,
            seen_rev,
            record_rev,
            rev_lag,
            pending_batches: live.pending.len(),
            oldest_event_age_ms,
            lag_ms: stage_elapsed_ms.max(canary_lag_ms).max(oldest_event_age_ms).max(gone_ms),
            started: live.started,
            runner_gone: live.runner_gone_since.is_some(),
        }
    }

    fn state_of(&self, measure: &Measure) -> RunnerState {
        if !self.enabled {
            RunnerState::Disabled
        } else if self.thresholds.stall_ms > 0 && (measure.runner_gone || measure.lag_ms >= self.thresholds.stall_ms) {
            RunnerState::Stalled
        } else if !measure.started {
            RunnerState::Starting
        } else {
            RunnerState::Healthy
        }
    }

    /// What `/healthz` says of the runner, as it is now.
    pub fn public(&self) -> RunnerPublic {
        self.public_at(Instant::now())
    }

    /// What `/healthz` says of the runner, as it is at `now`.
    fn public_at(&self, now: Instant) -> RunnerPublic {
        if !self.enabled {
            return RunnerPublic::DISABLED;
        }
        let measure = self.measure(now);
        RunnerPublic { state: self.state_of(&measure), lag_ms: measure.lag_ms, rev_lag: measure.rev_lag }
    }

    /// Everything known, for tests and the log.
    pub fn snapshot(&self) -> RunnerSnapshot {
        let measure = self.measure(Instant::now());
        let diag = lock(&self.diag);
        RunnerSnapshot {
            state: Some(self.state_of(&measure)),
            lag_ms: if self.enabled { measure.lag_ms } else { 0 },
            rev_lag: if self.enabled { measure.rev_lag } else { 0 },
            stage: measure.stage,
            detail: measure.detail,
            stage_elapsed_ms: measure.stage_elapsed_ms,
            sub_elapsed_ms: measure.sub_elapsed_ms,
            canary_sent: measure.canary_sent,
            canary_acked: measure.canary_acked,
            canary_lag_ms: measure.canary_lag_ms,
            seen_rev: measure.seen_rev,
            record_rev: measure.record_rev,
            pending_batches: measure.pending_batches,
            oldest_event_age_ms: measure.oldest_event_age_ms,
            warn_count: diag.warn_count,
            stall_count: diag.stall_count,
            cleared_count: diag.cleared_count,
            in_episode: diag.episode.is_some(),
            last_warn_stage: diag.last_warn_stage,
            last_stall_stage: diag.last_stall_stage,
            last_diagnostic: diag.last_diagnostic.clone(),
        }
    }

    /// One look by the watch at `now`: a warning, a stall or its clearing
    /// said in the log once (and a warning or stall again every
    /// `runner_diag_every_ms` while it lasts). Returns what it said.
    fn evaluate(&self, now: Instant, threads: &mut ThreadSampler) -> Option<String> {
        if !self.enabled {
            return None;
        }
        let measure = self.measure(now);
        let Thresholds { warn_ms, stall_ms, diag_every_ms, .. } = self.thresholds;
        let stalled = stall_ms > 0 && measure.lag_ms >= stall_ms;
        let warned = stalled || (warn_ms > 0 && measure.lag_ms >= warn_ms);
        let mut diag = lock(&self.diag);
        let Some(episode) = diag.episode.as_mut() else {
            if !warned {
                // Halfway to a warning: where each thread's time stands now,
                // so what a warning says is what was burnt since.
                let suspect = warn_ms.max(stall_ms) > 0 && measure.lag_ms >= (if warn_ms > 0 { warn_ms } else { stall_ms }) / 2;
                if suspect && !threads.has_baseline() {
                    threads.baseline();
                } else if !suspect && measure.lag_ms == 0 {
                    threads.forget();
                }
                return None;
            }
            diag.episode = Some(Episode { began: now.checked_sub(Duration::from_millis(measure.lag_ms)).unwrap_or(now), stage: measure.stage, warned: false, stalled: false, last_said: now });
            return self.say_episode(&mut diag, &measure, now, stalled, true, threads);
        };
        if !warned {
            let line = format!(
                "pill-hub: runner stall cleared: stage={} stalled_ms={} seen_rev={} record_rev={}",
                episode.stage.unwrap_or("none"),
                ms(now.saturating_duration_since(episode.began)),
                measure.seen_rev,
                measure.record_rev
            );
            diag.episode = None;
            diag.cleared_count += 1;
            diag.last_diagnostic = Some(line.clone());
            threads.forget();
            eprintln!("{line}");
            return Some(line);
        }
        let due = ms(now.saturating_duration_since(episode.last_said)) >= diag_every_ms;
        self.say_episode(&mut diag, &measure, now, stalled, due, threads)
    }

    /// Says the episode in hand: a stall the first time it is one, a
    /// warning the first time it is one, either again when `due`.
    fn say_episode(&self, diag: &mut Diag, measure: &Measure, now: Instant, stalled: bool, due: bool, threads: &mut ThreadSampler) -> Option<String> {
        let episode = diag.episode.as_mut()?;
        if measure.stage.is_some() {
            episode.stage = measure.stage;
        }
        let first_stall = stalled && !episode.stalled;
        let first_warn = !stalled && !episode.warned;
        if !(first_stall || first_warn || due) {
            return None;
        }
        episode.last_said = now;
        episode.warned = true;
        if first_stall {
            episode.stalled = true;
            diag.stall_count += 1;
            diag.last_stall_stage = measure.stage;
        } else if first_warn {
            diag.warn_count += 1;
            diag.last_warn_stage = measure.stage;
        }
        let what = if stalled { "runner stalled" } else { "runner stall warning" };
        let line = format!("pill-hub: {what}: {}{}", describe(measure), threads.top(3));
        diag.last_diagnostic = Some(line.clone());
        eprintln!("{line}");
        Some(line)
    }

    /// The watch's wait for its next look: true once it is to stop.
    fn wait(&self, every: Duration) -> bool {
        let stop = lock(&self.stop);
        let (stop, _) = self.wake.wait_timeout_while(stop, every, |stop| !*stop).unwrap_or_else(std::sync::PoisonError::into_inner);
        *stop
    }

    fn stop_watch(&self) {
        *lock(&self.stop) = true;
        self.wake.notify_all();
    }
}

/// The measure as the log says it, `key=value` with no spaces in a value
/// but the detail, which is quoted.
fn describe(m: &Measure) -> String {
    format!(
        "stage={} detail={} stage_elapsed_ms={} sub_elapsed_ms={} canary_lag_ms={} seen_rev={} record_rev={} rev_lag={} pending_batches={} oldest_event_age_ms={} canary_sent={} canary_acked={} lag_ms={}",
        m.stage.unwrap_or("none"),
        m.detail.as_ref().map(|detail| format!("{detail:?}")).unwrap_or_else(|| "none".into()),
        m.stage_elapsed_ms,
        m.sub_elapsed_ms,
        m.canary_lag_ms,
        m.seen_rev,
        m.record_rev,
        m.rev_lag,
        m.pending_batches,
        m.oldest_event_age_ms,
        m.canary_sent,
        m.canary_acked,
        m.lag_ms
    )
}

/// A stage held: dropped, the stage (and every stage entered inside it) is
/// left.
pub struct StageGuard<'a> {
    health: &'a RunnerHealth,
    depth: usize,
}

impl StageGuard<'_> {
    /// Moves on to the next step at this depth: `stage` from now, and every
    /// stage entered inside the last left.
    pub fn switch(&mut self, stage: &'static str) {
        let mut live = lock(&self.health.live);
        live.stages.truncate(self.depth + 1);
        if let Some(frame) = live.stages.get_mut(self.depth) {
            *frame = Frame { stage, detail: None, since: Instant::now() };
        }
    }
}

impl Drop for StageGuard<'_> {
    fn drop(&mut self) {
        lock(&self.health.live).stages.truncate(self.depth);
    }
}

/// The watch thread of one runner: sends its canaries and looks at its lag,
/// on an OS thread of its own. Stopped and joined when dropped.
pub struct RunnerWatch {
    health: Option<Arc<RunnerHealth>>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl RunnerWatch {
    /// No watch (a shadow hub).
    pub fn none() -> RunnerWatch {
        RunnerWatch { health: None, thread: None }
    }

    /// Starts watching the runner `runner` reaches, unless `health` is
    /// disabled. The runner's queue is held weakly: the watch never keeps
    /// it open, and stops once it is closed.
    pub fn start(health: Arc<RunnerHealth>, runner: mpsc::WeakUnboundedSender<Msg>) -> Result<RunnerWatch, String> {
        if !health.enabled() {
            return Ok(RunnerWatch::none());
        }
        let watched = health.clone();
        let thread = std::thread::Builder::new()
            .name("pill-runner-watch".into())
            .spawn(move || watch_loop(&watched, &runner))
            .map_err(|err| format!("the runner's watch: {err}"))?;
        Ok(RunnerWatch { health: Some(health), thread: Some(thread) })
    }

    /// Stops the watch and waits for its thread. Again does nothing.
    pub fn stop(&mut self) {
        if let Some(health) = &self.health {
            health.stop_watch();
        }
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }

    /// Whether its thread still runs.
    pub fn running(&self) -> bool {
        self.thread.as_ref().is_some_and(|thread| !thread.is_finished())
    }
}

impl Drop for RunnerWatch {
    fn drop(&mut self) {
        self.stop();
    }
}

fn watch_loop(health: &RunnerHealth, runner: &mpsc::WeakUnboundedSender<Msg>) {
    let every = health.thresholds().poll();
    let mut threads = ThreadSampler::default();
    loop {
        if health.wait(every) {
            return;
        }
        let now = Instant::now();
        // Every sender gone (the hub is gone): nothing to watch.
        let Some(tx) = runner.upgrade() else { return };
        // The runner's end closed while the hub still holds the queue: it
        // died, whether or not its start was done or canaries are sent.
        if tx.is_closed() {
            if !health.is_stopped() {
                health.mark_runner_gone(now);
            }
            return;
        }
        if let Some(seq) = health.canary_due(now) {
            if tx.send(Msg::Canary(seq)).is_err() {
                // The hub still holds the queue but the runner's end of it
                // closed: a stop tearing down is no failure, anything else
                // is a runner that died, and never moves again.
                if !health.is_stopped() {
                    health.mark_runner_gone(now);
                }
                return;
            }
        }
        drop(tx);
        health.evaluate(now, &mut threads);
    }
}

/// One thread of this process as `/proc/self/task/<tid>/stat` says it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TaskStat {
    pub tid: u32,
    pub comm: String,
    pub state: char,
    /// User and system time, in clock ticks.
    pub ticks: u64,
}

/// Reads a thread's `stat` line: `tid (comm) state ppid ... utime stime
/// ...`. The name may hold spaces and parentheses, so it runs to the last
/// `)`. None for anything else.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn parse_task_stat(line: &str) -> Option<TaskStat> {
    let open = line.find('(')?;
    let close = line.rfind(')')?;
    if close < open {
        return None;
    }
    let tid = line[..open].trim().parse().ok()?;
    let comm = line[open + 1..close].to_owned();
    let mut rest = line[close + 1..].split_whitespace();
    let state = rest.next()?.chars().next()?;
    // After the state: ppid pgrp session tty_nr tpgid flags minflt cminflt
    // majflt cmajflt, then utime and stime.
    let mut rest = rest.skip(10);
    let utime: u64 = rest.next()?.parse().ok()?;
    let stime: u64 = rest.next()?.parse().ok()?;
    Some(TaskStat { tid, comm, state, ticks: utime.saturating_add(stime) })
}

/// A thread's name as the log says it: no spaces, commas or brackets.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn plain_comm(comm: &str) -> String {
    comm.chars().map(|c| if c.is_whitespace() || matches!(c, ',' | '[' | ']' | '=') { '_' } else { c }).collect()
}

/// The hottest threads of `now` against `before` (tid to ticks): the `most`
/// that burnt the most ticks since, hottest first, with how many.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn hottest(now: &[TaskStat], before: &std::collections::HashMap<u32, u64>, most: usize) -> Vec<(TaskStat, u64)> {
    let mut burnt: Vec<(TaskStat, u64)> = now.iter().map(|task| (task.clone(), task.ticks.saturating_sub(before.get(&task.tid).copied().unwrap_or(0)))).collect();
    burnt.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.tid.cmp(&b.0.tid)));
    burnt.truncate(most);
    burnt
}

/// Where each thread's CPU time stood when an episode was suspected, to say
/// which burnt it since. Linux alone; elsewhere it says nothing.
#[derive(Default)]
struct ThreadSampler {
    before: Option<std::collections::HashMap<u32, u64>>,
}

impl ThreadSampler {
    fn has_baseline(&self) -> bool {
        self.before.is_some()
    }

    fn forget(&mut self) {
        self.before = None;
    }

    fn baseline(&mut self) {
        #[cfg(target_os = "linux")]
        {
            self.before = Some(read_tasks().into_iter().map(|task| (task.tid, task.ticks)).collect());
        }
    }

    /// ` top_threads=[...]`: the `most` hottest since the last look (or
    /// since they began, with none), each with where it waits; the look
    /// taken as the next one's baseline. Empty where `/proc` is not.
    fn top(&mut self, most: usize) -> String {
        #[cfg(target_os = "linux")]
        {
            let now = read_tasks();
            if now.is_empty() {
                return String::new();
            }
            let before = self.before.take().unwrap_or_default();
            let hot: Vec<String> = hottest(&now, &before, most)
                .into_iter()
                .map(|(task, burnt)| {
                    let wchan = std::fs::read(format!("/proc/self/task/{}/wchan", task.tid)).map(|w| String::from_utf8_lossy(&w).trim().to_owned()).ok().filter(|w| !w.is_empty()).unwrap_or_else(|| "?".into());
                    format!("tid={} comm={} state={} cpu_ticks=+{burnt} wchan={}", task.tid, plain_comm(&task.comm), task.state, plain_comm(&wchan))
                })
                .collect();
            self.before = Some(now.into_iter().map(|task| (task.tid, task.ticks)).collect());
            format!(" top_threads=[{}]", hot.join(", "))
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = most;
            String::new()
        }
    }
}

/// Every thread of this process that could be read: one gone meanwhile, or
/// unreadable, is left out.
#[cfg(target_os = "linux")]
fn read_tasks() -> Vec<TaskStat> {
    let Ok(dir) = std::fs::read_dir("/proc/self/task") else { return Vec::new() };
    // Read lossily: a name the kernel cut to 15 bytes may end inside a
    // character, and its thread must not be left out for it.
    dir.filter_map(Result::ok).filter_map(|entry| std::fs::read(entry.path().join("stat")).ok()).filter_map(|bytes| parse_task_stat(&String::from_utf8_lossy(&bytes))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn quick() -> Thresholds {
        Thresholds { canary_ms: 25, warn_ms: 50, stall_ms: 120, diag_every_ms: 50 }
    }

    fn at(base: Instant, ms: u64) -> Instant {
        base + Duration::from_millis(ms)
    }

    /// When the innermost stage was entered, by the health's own clock: a
    /// simulated time counted from it is exact however slow the test runs.
    fn entered_at(health: &RunnerHealth) -> Instant {
        lock(&health.live).stages.last().expect("a stage held").since
    }

    /// Stages nest, a step moves on in place, and each is left when its
    /// guard goes: the innermost is said, the outermost's time is the lag.
    #[test]
    fn stages_nest_move_on_and_are_left_with_their_guards() {
        let health = RunnerHealth::new(quick(), true);
        health.started();
        assert_eq!(health.snapshot().stage, None);
        {
            let _outer = health.enter("msg:events", Some("revs 4..9 n=3".into()));
            let snap = health.snapshot();
            assert_eq!((snap.stage, snap.detail.as_deref()), (Some("msg:events"), Some("revs 4..9 n=3")));
            std::thread::sleep(Duration::from_millis(20));
            let mut sub = health.enter("msg:events:delegation", None);
            assert_eq!(health.snapshot().stage, Some("msg:events:delegation"));
            {
                let _inner = health.enter("msg:events:on_events:reseat", None);
                assert_eq!(health.snapshot().stage, Some("msg:events:on_events:reseat"));
                // Moving the middle step on leaves what was inside it.
                sub.switch("msg:events:reconcile");
                assert_eq!(health.snapshot().stage, Some("msg:events:reconcile"));
            }
            assert_eq!(health.snapshot().stage, Some("msg:events:reconcile"), "an inner guard dropped after its parent moved on leaves the parent");
            let snap = health.snapshot();
            assert!(snap.stage_elapsed_ms >= 20 && snap.sub_elapsed_ms < snap.stage_elapsed_ms, "{snap:?}");
            assert!(snap.lag_ms >= 20, "{snap:?}");
            drop(sub);
            assert_eq!(health.snapshot().stage, Some("msg:events"));
        }
        let snap = health.snapshot();
        assert_eq!((snap.stage, snap.stage_elapsed_ms), (None, 0));
        // A detail is kept short.
        let _long = health.enter("msg:node_up", Some("n".repeat(500)));
        assert_eq!(health.snapshot().detail.unwrap().chars().count(), DETAIL_MOST);
    }

    /// Batches of events wait in order and go once taken in; past the cap
    /// the newest entry takes the newer revision and the oldest's time is
    /// kept; the revision lag counts only while one waits.
    #[test]
    fn pending_batches_go_in_order_and_stay_bounded() {
        let (rev_tx, rev_rx) = watch::channel(Revision(10));
        let health = RunnerHealth::new(quick(), true);
        health.follow_record(rev_rx);
        health.set_seen(Revision(10));
        health.started();
        assert_eq!(health.public(), RunnerPublic { state: RunnerState::Healthy, lag_ms: 0, rev_lag: 0 });
        // A commit that told the runner nothing is no lag.
        rev_tx.send(Revision(11)).unwrap();
        assert_eq!(health.public().rev_lag, 0);
        health.note_events_enqueued(Revision(12));
        health.note_events_enqueued(Revision(14));
        rev_tx.send(Revision(14)).unwrap();
        std::thread::sleep(Duration::from_millis(15));
        let snap = health.snapshot();
        assert_eq!((snap.pending_batches, snap.rev_lag, snap.seen_rev, snap.record_rev), (2, 4, 10, 14), "{snap:?}");
        assert!(snap.oldest_event_age_ms >= 15 && snap.lag_ms >= 15, "{snap:?}");
        health.events_seen(Revision(12));
        let snap = health.snapshot();
        assert_eq!((snap.pending_batches, snap.rev_lag, snap.seen_rev), (1, 2, 12), "{snap:?}");
        health.events_seen(Revision(14));
        assert_eq!(health.public(), RunnerPublic { state: RunnerState::Healthy, lag_ms: 0, rev_lag: 0 });
        // Bounded: the oldest time stays, the newest revision moves on.
        for rev in 0..(PENDING_MOST as u64 + 100) {
            health.note_events_enqueued(Revision(100 + rev));
        }
        let snap = health.snapshot();
        assert_eq!(snap.pending_batches, PENDING_MOST);
        health.events_seen(Revision(100 + PENDING_MOST as u64 + 98));
        assert_eq!(health.snapshot().pending_batches, 1, "the last entry holds the newest revision");
        health.events_seen(Revision(100 + PENDING_MOST as u64 + 99));
        assert_eq!(health.snapshot().pending_batches, 0);
    }

    /// Before the start is done only the step it is in counts, and what
    /// waited meanwhile is aged from the start's end.
    #[test]
    fn what_waits_through_the_start_is_aged_from_its_end() {
        let health = RunnerHealth::new(quick(), true);
        assert_eq!(health.public().state, RunnerState::Starting);
        health.note_events_enqueued(Revision(3));
        assert_eq!(health.canary_due(Instant::now()), None, "no canary before the loop takes messages");
        std::thread::sleep(Duration::from_millis(30));
        assert_eq!(health.public().lag_ms, 0, "{:?}", health.snapshot());
        let ending = Instant::now();
        health.started();
        let ended = Instant::now();
        assert_eq!(health.public_at(ending).lag_ms, 0, "none of the wait before the start's end counts: {:?}", health.snapshot());
        assert!(health.public_at(at(ended, 10)).lag_ms >= 10, "what came after it does: {:?}", health.snapshot());
        // A step of the start held past the stall is a stall all the same.
        let slow = RunnerHealth::new(quick(), true);
        let _step = slow.enter("startup:reconcile", None);
        std::thread::sleep(Duration::from_millis(130));
        assert_eq!(slow.public().state, RunnerState::Stalled);
    }

    /// A canary is sent once due, one at a time, and its lag counts until
    /// the runner takes it up.
    #[test]
    fn one_canary_flies_at_a_time_and_its_lag_counts_till_taken_up() {
        let health = RunnerHealth::new(quick(), true);
        health.started();
        let base = Instant::now();
        assert_eq!(health.canary_due(base), Some(1));
        assert_eq!(health.canary_due(at(base, 100)), None, "one in flight");
        std::thread::sleep(Duration::from_millis(20));
        let snap = health.snapshot();
        assert!(snap.canary_lag_ms >= 20 && snap.lag_ms >= 20, "{snap:?}");
        health.canary_acked(1);
        let snap = health.snapshot();
        assert_eq!((snap.canary_sent, snap.canary_acked, snap.canary_lag_ms), (1, 1, 0));
        assert_eq!(health.canary_due(at(base, 10)), None, "not due again yet");
        assert_eq!(health.canary_due(at(base, 25)), Some(2));
        health.canary_acked(2);
        assert_eq!(health.snapshot().canary_lag_ms, 0);
        // Never with canaries off, nor disabled.
        let off = RunnerHealth::new(Thresholds { canary_ms: 0, ..quick() }, true);
        off.started();
        assert_eq!(off.canary_due(Instant::now()), None);
        let disabled = RunnerHealth::disabled();
        assert_eq!(disabled.canary_due(Instant::now()), None);
        assert_eq!(disabled.public(), RunnerPublic::DISABLED);
    }

    /// Healthy, then a warning, then a stall said once with its stage and
    /// again only every `diag_every`, then cleared once; nothing said while
    /// healthy.
    #[test]
    fn a_stall_is_warned_of_said_with_its_stage_and_said_cleared() {
        let health = RunnerHealth::new(quick(), true);
        health.started();
        let mut threads = ThreadSampler::default();
        assert_eq!(health.evaluate(Instant::now(), &mut threads), None);
        let guard = health.enter("msg:pause", None);
        let entered = entered_at(&health);
        assert_eq!(health.evaluate(entered, &mut threads), None);
        assert_eq!(health.evaluate(at(entered, 30), &mut threads), None, "halfway: nothing said");
        let warned = health.evaluate(at(entered, 60), &mut threads).expect("a warning");
        assert!(warned.starts_with("pill-hub: runner stall warning: stage=msg:pause "), "{warned}");
        assert_eq!(health.evaluate(at(entered, 70), &mut threads), None, "said once");
        assert_eq!(health.public_at(at(entered, 70)).state, RunnerState::Healthy, "a warning is no stall");
        let stalled = health.evaluate(at(entered, 125), &mut threads).expect("a stall");
        assert!(stalled.starts_with("pill-hub: runner stalled: stage=msg:pause detail=none "), "{stalled}");
        for key in ["stage_elapsed_ms=", "canary_lag_ms=", "seen_rev=", "record_rev=", "rev_lag=", "pending_batches=", "oldest_event_age_ms=", "canary_sent=", "canary_acked="] {
            assert!(stalled.contains(key), "{key} in {stalled}");
        }
        #[cfg(target_os = "linux")]
        assert!(stalled.contains(" top_threads=[tid="), "{stalled}");
        assert_eq!(health.evaluate(at(entered, 140), &mut threads), None, "rate-limited");
        let again = health.evaluate(at(entered, 180), &mut threads).expect("said again");
        assert!(again.starts_with("pill-hub: runner stalled: "), "{again}");
        assert_eq!(health.public_at(at(entered, 180)).state, RunnerState::Stalled);
        let snap = health.snapshot();
        assert_eq!((snap.warn_count, snap.stall_count, snap.last_warn_stage, snap.last_stall_stage), (1, 1, Some("msg:pause"), Some("msg:pause")), "{snap:?}");
        drop(guard);
        let cleared = health.evaluate(at(entered, 200), &mut threads).expect("cleared");
        assert!(cleared.starts_with("pill-hub: runner stall cleared: stage=msg:pause stalled_ms="), "{cleared}");
        assert_eq!(health.public_at(at(entered, 200)).state, RunnerState::Healthy);
        assert_eq!(health.evaluate(at(entered, 210), &mut threads), None);
        let snap = health.snapshot();
        assert_eq!((snap.stall_count, snap.cleared_count), (1, 1));
        // A stall bound of zero never stalls.
        let bypassed = RunnerHealth::new(Thresholds { stall_ms: 0, warn_ms: 0, ..quick() }, true);
        bypassed.started();
        let _held = bypassed.enter("msg:events", None);
        let held = at(entered_at(&bypassed), 130);
        assert_eq!(bypassed.public_at(held).state, RunnerState::Healthy);
        assert_eq!(bypassed.evaluate(held, &mut ThreadSampler::default()), None);
    }

    /// The watch thread sends canaries the runner's queue takes, trips on a
    /// runner that takes nothing, and stops at once when asked, its thread
    /// joined.
    #[test]
    fn the_watch_sends_canaries_trips_on_a_held_queue_and_stops_at_once() {
        let health = RunnerHealth::new(quick(), true);
        health.started();
        let (tx, mut rx) = mpsc::unbounded_channel::<Msg>();
        let mut watch = RunnerWatch::start(health.clone(), tx.downgrade()).unwrap();
        assert!(watch.running());
        // Nothing takes the canary up: stalled within a few looks.
        let began = Instant::now();
        while health.snapshot().stall_count == 0 {
            assert!(began.elapsed() < Duration::from_secs(5), "{:?}", health.snapshot());
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(health.public().state, RunnerState::Stalled);
        assert_eq!(health.snapshot().last_stall_stage, None, "no stage held: the canary alone tripped it");
        // Taken up: healthy again. The watch goes on sending, so each canary
        // is taken up as it comes: one left waiting is a stall anew.
        match rx.try_recv() {
            Ok(Msg::Canary(seq)) => health.canary_acked(seq),
            _ => panic!("a canary in the queue"),
        }
        let began = Instant::now();
        while health.public().state != RunnerState::Healthy {
            assert!(began.elapsed() < Duration::from_secs(5), "{:?}", health.snapshot());
            if let Ok(Msg::Canary(seq)) = rx.try_recv() {
                health.canary_acked(seq);
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        let stopping = Instant::now();
        watch.stop();
        assert!(stopping.elapsed() < Duration::from_secs(5), "stopped at once");
        assert!(!watch.running());
        watch.stop();
        // Every sender gone (the hub is gone): the watch ends on its own,
        // and says nothing of a runner gone.
        let health = RunnerHealth::new(quick(), true);
        health.started();
        let (tx, _rx) = mpsc::unbounded_channel::<Msg>();
        let weak = tx.downgrade();
        drop(tx);
        let watch = RunnerWatch::start(health.clone(), weak).unwrap();
        let began = Instant::now();
        while watch.running() {
            assert!(began.elapsed() < Duration::from_secs(5));
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!((health.public().state, health.snapshot().stall_count), (RunnerState::Healthy, 0));
        // A disabled one starts no thread.
        let (tx, _rx) = mpsc::unbounded_channel::<Msg>();
        assert!(!RunnerWatch::start(RunnerHealth::disabled(), tx.downgrade()).unwrap().running());
    }

    /// A runner whose queue closed while the hub still holds it (its loop
    /// ended or panicked) is stalled at once, said once as gone, and the
    /// watch ends; told to stop first, a closed queue is a teardown and
    /// nothing is said.
    #[test]
    fn a_runner_that_died_is_stalled_at_once_and_said_gone() {
        let health = RunnerHealth::new(Thresholds { stall_ms: 60_000, warn_ms: 15_000, ..quick() }, true);
        health.started();
        let (tx, rx) = mpsc::unbounded_channel::<Msg>();
        drop(rx);
        let watch = RunnerWatch::start(health.clone(), tx.downgrade()).unwrap();
        let began = Instant::now();
        while watch.running() {
            assert!(began.elapsed() < Duration::from_secs(5));
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(health.public().state, RunnerState::Stalled, "never waits out the 60s bound: {:?}", health.snapshot());
        let snap = health.snapshot();
        assert!(snap.stall_count >= 1, "{snap:?}");
        assert_eq!((snap.last_stall_stage, snap.stage), (Some(GONE_STAGE), Some(GONE_STAGE)), "{snap:?}");
        assert!(snap.last_diagnostic.as_deref().is_some_and(|line| line.starts_with("pill-hub: runner gone: ")), "{snap:?}");
        std::thread::sleep(Duration::from_millis(20));
        assert!(health.snapshot().lag_ms >= 20, "its lag grows from when it went");
        drop(tx);
        // A stall bound of zero is a bypass, even for a runner gone.
        let bypassed = RunnerHealth::new(Thresholds { stall_ms: 0, ..quick() }, true);
        bypassed.started();
        bypassed.mark_runner_gone(Instant::now());
        assert_eq!(bypassed.public().state, RunnerState::Healthy);
        // Told to stop: no longer watching, nothing more to say.
        let stopped = RunnerHealth::new(quick(), true);
        assert!(!stopped.is_stopped());
        stopped.stop_watch();
        assert!(stopped.is_stopped());
        assert!(stopped.wait(Duration::from_secs(5)), "a stopped watch waits no more");
        assert_eq!(stopped.snapshot().stall_count, 0);
    }

    /// A runner that dies before its start is done, or with canaries off,
    /// is found gone all the same: its queue's end closed.
    #[test]
    fn a_runner_gone_before_its_start_or_with_canaries_off_is_found_gone() {
        for (canary_ms, started) in [(25, false), (0, true), (0, false)] {
            let health = RunnerHealth::new(Thresholds { canary_ms, stall_ms: 60_000, warn_ms: 15_000, ..quick() }, true);
            if started {
                health.started();
            }
            let (tx, rx) = mpsc::unbounded_channel::<Msg>();
            drop(rx);
            let watch = RunnerWatch::start(health.clone(), tx.downgrade()).unwrap();
            let began = Instant::now();
            while watch.running() {
                assert!(began.elapsed() < Duration::from_secs(5), "canary_ms={canary_ms} started={started}");
                std::thread::sleep(Duration::from_millis(5));
            }
            let snap = health.snapshot();
            assert_eq!(health.public().state, RunnerState::Stalled, "canary_ms={canary_ms} started={started}: {snap:?}");
            assert_eq!((snap.last_stall_stage, snap.stall_count, snap.canary_sent), (Some(GONE_STAGE), 1, 0), "found before any canary: {snap:?}");
            assert!(snap.last_diagnostic.as_deref().is_some_and(|line| line.starts_with("pill-hub: runner gone: ")), "{snap:?}");
            drop(tx);
        }
    }

    /// A warning bound with the stall bypassed (`stall_ms` 0): warned of
    /// in the log, never stalled, `/healthz` still serving.
    #[test]
    fn a_bypassed_stall_still_warns_and_stays_healthy() {
        let health = RunnerHealth::new(Thresholds { stall_ms: 0, warn_ms: 50, ..quick() }, true);
        health.started();
        let mut threads = ThreadSampler::default();
        let _held = health.enter("msg:events", None);
        let entered = Instant::now();
        let warned = health.evaluate(at(entered, 60), &mut threads).expect("a warning");
        assert!(warned.starts_with("pill-hub: runner stall warning: stage=msg:events "), "{warned}");
        assert_eq!(health.evaluate(at(entered, 80), &mut threads), None, "said once");
        let again = health.evaluate(at(entered, 10_000), &mut threads).expect("said again after diag_every");
        assert!(again.starts_with("pill-hub: runner stall warning: "), "never a stall: {again}");
        std::thread::sleep(Duration::from_millis(130));
        assert_eq!(health.public().state, RunnerState::Healthy);
        let snap = health.snapshot();
        assert_eq!((snap.warn_count, snap.stall_count, snap.last_warn_stage), (1, 0, Some("msg:events")), "{snap:?}");
    }

    /// A thread's `stat` line read whatever its name holds.
    #[test]
    fn a_threads_stat_line_is_read_whatever_its_name_holds() {
        let line = "1234 (tokio-runtime-w) R 1 1 1 0 -1 4194368 100 0 0 0 480 20 0 0 20 0 30 0 5 0 0";
        assert_eq!(parse_task_stat(line), Some(TaskStat { tid: 1234, comm: "tokio-runtime-w".into(), state: 'R', ticks: 500 }));
        let odd = "77 (a (b) c) d) S 1 1 1 0 -1 0 0 0 0 0 7 3 0 0";
        assert_eq!(parse_task_stat(odd), Some(TaskStat { tid: 77, comm: "a (b) c) d".into(), state: 'S', ticks: 10 }));
        assert_eq!(plain_comm("a (b) c, [d]=e"), "a_(b)_c___d__e");
        for bad in ["", "12 tokio R 1", "x (y) R 1 1 1 0 -1 0 0 0 0 0 1 1", "5 (y) R 1 1", ") 5 (", "5 (y) R 1 1 1 0 -1 0 0 0 0 0 x 1"] {
            assert_eq!(parse_task_stat(bad), None, "{bad}");
        }
        let before = std::collections::HashMap::from([(1, 100), (2, 10)]);
        let now = [
            TaskStat { tid: 1, comm: "a".into(), state: 'S', ticks: 110 },
            TaskStat { tid: 2, comm: "b".into(), state: 'R', ticks: 500 },
            TaskStat { tid: 3, comm: "new".into(), state: 'R', ticks: 40 },
            TaskStat { tid: 4, comm: "idle".into(), state: 'S', ticks: 0 },
        ];
        let hot: Vec<(u32, u64)> = hottest(&now, &before, 3).into_iter().map(|(task, burnt)| (task.tid, burnt)).collect();
        assert_eq!(hot, [(2, 490), (3, 40), (1, 10)]);
    }

    /// On Linux the process's own threads are read, this one among them.
    #[cfg(target_os = "linux")]
    #[test]
    fn this_processs_threads_are_read_and_the_hottest_said() {
        let tasks = read_tasks();
        assert!(!tasks.is_empty());
        let mut sampler = ThreadSampler::default();
        sampler.baseline();
        assert!(sampler.has_baseline());
        let said = sampler.top(3);
        assert!(said.starts_with(" top_threads=[tid=") && said.contains(" wchan="), "{said}");
        assert!(said.matches("tid=").count() <= 3, "{said}");
    }

    /// `/healthz`'s words, one per state.
    #[test]
    fn each_state_is_one_word() {
        for (state, word) in [(RunnerState::Starting, "starting"), (RunnerState::Healthy, "healthy"), (RunnerState::Stalled, "stalled"), (RunnerState::Disabled, "disabled")] {
            assert_eq!(state.name(), word);
            assert_eq!(serde_json::to_value(state).unwrap(), word);
        }
        assert_eq!(Thresholds::DEFAULT.poll(), Duration::from_secs(1));
        assert_eq!(quick().poll(), Duration::from_millis(25));
        assert_eq!(Thresholds { canary_ms: 1, warn_ms: 2, stall_ms: 4, diag_every_ms: 1 }.poll(), Duration::from_millis(10));
    }
}
