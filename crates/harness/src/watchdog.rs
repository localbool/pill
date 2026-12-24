//! The mid-turn watchdog every harness runs while one of its turns is open.
//!
//! An agent can start a turn and then wedge: it stops writing to the wire,
//! or it keeps writing only keepalives (usage, rate-limit, status and other
//! bookkeeping frames) while the model makes no progress. Either way it held
//! its turn — and the place's slot — until someone stopped it. The watchdog
//! bounds that in four tiers:
//!
//! 1. **First progress** (`first_progress`): from the turn's start, the
//!    agent's first real progress ([`TurnWatchdog::note_progress`]). Fires
//!    as "didn't respond".
//! 2. **Idle** (`idle`): after first progress, the silence between any two
//!    frames ([`TurnWatchdog::note_activity`]). Fires as "stopped
//!    responding".
//! 3. **Stalled** (`stalled`): the keepalive-only ceiling, counted from the
//!    last real progress alone — keepalives never move it. Fires as
//!    "stalled without progress".
//! 4. **Holds**: a long command, an MCP call or an unknown one (subagents,
//!    peer waits) holds tiers 1-3 off within a cap ([`SilenceHolds`]); a
//!    question or approval waiting on the person holds them off for as long
//!    as it waits; each harness adds its own (background tasks, native
//!    compaction, dialogs).
//!
//! The watchdog is armed only while a turn is open: never between turns,
//! never once a stop or interrupt owns the turn's end. On firing the turn
//! ends Errored with [`zeron_proto::turn_silence_error`] (the engine reads it
//! back with [`zeron_proto::is_turn_silence_error`]) and the wedged process
//! is retired: the next message picks the session up in a fresh one. Plain
//! silence is never a turn boundary (#296): it never ends a turn Completed.

use std::time::Duration;

use tokio::time::Instant;
use zeron_proto::AgentEvent;

/// The idle bound every harness runs with unless told otherwise.
pub(crate) const DEFAULT_TURN_SILENCE: Duration = Duration::from_secs(10 * 60);

/// The longest bound an override can set: far enough that it never fires,
/// near enough that deadlines built on it stay representable.
pub(crate) const TURN_SILENCE_MAX: Duration = Duration::from_secs(24 * 60 * 60);

/// How long one open command, MCP or unknown call may hold the watchdog
/// off, in multiples of the idle bound: past it the call is presumed
/// abandoned (agents leave backgrounded commands unresolved for good).
pub(crate) const TURN_SILENCE_HOLD_FACTOR: u32 = 3;

/// The stalled bound, in multiples of the idle bound, when none is set.
pub(crate) const DEFAULT_STALLED_FACTOR: u32 = 3;

/// Overrides every harness's idle bound (and its first-progress bound,
/// unless [`FIRST_PROGRESS_ENV`] sets that), in milliseconds; `0` disables
/// the watchdog.
pub(crate) const TURN_SILENCE_ENV: &str = "ZERON_HARNESS_TURN_SILENCE_MS";

/// Overrides every harness's first-progress bound, in milliseconds; `0`
/// disables that tier.
pub(crate) const FIRST_PROGRESS_ENV: &str = "ZERON_HARNESS_FIRST_PROGRESS_MS";

/// Overrides every harness's stalled (keepalive-only) bound, in
/// milliseconds; `0` disables that tier.
pub(crate) const STALLED_ENV: &str = "ZERON_HARNESS_STALLED_MS";

/// The bounds of a run's turn watchdog. `None` turns a tier off.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WatchdogConfig {
    /// Tier 1: turn start to the first real progress.
    pub first_progress: Option<Duration>,
    /// Tier 2: silence between frames once the turn has progressed.
    pub idle: Option<Duration>,
    /// Tier 3: the last real progress to the next, keepalives aside.
    pub stalled: Option<Duration>,
}

impl Default for WatchdogConfig {
    fn default() -> Self {
        Self::from_idle(Some(DEFAULT_TURN_SILENCE))
    }
}

impl WatchdogConfig {
    /// Every tier off.
    pub const fn disabled() -> Self {
        Self {
            first_progress: None,
            idle: None,
            stalled: None,
        }
    }

    /// The tiers one idle bound implies: first progress as long as idle,
    /// stalled [`DEFAULT_STALLED_FACTOR`] x idle. `None`: every tier off.
    pub fn from_idle(idle: Option<Duration>) -> Self {
        let idle = idle.map(|d| d.min(TURN_SILENCE_MAX));
        Self {
            first_progress: idle,
            idle,
            stalled: derived_stalled(idle, idle),
        }
    }

    /// This config with its stalled bound set to `stalled`.
    pub fn with_stalled(mut self, stalled: Option<Duration>) -> Self {
        self.stalled = stalled.map(|d| d.min(TURN_SILENCE_MAX));
        self
    }

    /// This config with its first-progress bound set to `first_progress`.
    pub fn with_first_progress(mut self, first_progress: Option<Duration>) -> Self {
        self.first_progress = first_progress.map(|d| d.min(TURN_SILENCE_MAX));
        self
    }

    /// Whether any tier is on.
    pub fn enabled(&self) -> bool {
        self.first_progress.is_some() || self.idle.is_some() || self.stalled.is_some()
    }

    /// The config a run uses: `base` (the harness's own, or what its builder
    /// set) under the process environment's overrides.
    pub(crate) fn resolve(base: Self) -> Self {
        Self::resolve_with(base, None, |key| std::env::var(key).ok())
    }

    /// [`Self::resolve`], with `idle_env_first` read ahead of
    /// [`TURN_SILENCE_ENV`] (ACP's `ZERON_ACP_TURN_SILENCE_MS`).
    pub(crate) fn resolve_preferring(base: Self, idle_env_first: &str) -> Self {
        Self::resolve_with(base, Some(idle_env_first), |key| std::env::var(key).ok())
    }

    /// [`Self::resolve`] over `env`. An override holding a number wins over
    /// `base` (`0` turns its tier off; past [`TURN_SILENCE_MAX`] it is
    /// clamped); one that doesn't parse is ignored. An idle override also
    /// sets the tiers derived from it, unless they are set themselves.
    pub(crate) fn resolve_with(
        base: Self,
        idle_env_first: Option<&str>,
        env: impl Fn(&str) -> Option<String>,
    ) -> Self {
        let read = |key: &str| env(key).and_then(|v| parse_bound(&v));
        let idle_env = idle_env_first
            .and_then(&read)
            .or_else(|| read(TURN_SILENCE_ENV));
        let first_env = read(FIRST_PROGRESS_ENV);
        let stalled_env = read(STALLED_ENV);
        let idle = idle_env.unwrap_or(base.idle);
        // A tier `base` derived from its idle bound follows the override; one
        // set on its own (a builder's) stands.
        let first_progress = match (first_env, idle_env) {
            (Some(first), _) => first,
            (None, Some(idle)) if base.first_progress == base.idle => idle,
            (None, _) => base.first_progress,
        };
        let base_derived = base.stalled == derived_stalled(base.idle, base.first_progress);
        let stalled = match stalled_env {
            Some(stalled) => stalled,
            None if base_derived && (idle_env.is_some() || first_env.is_some()) => {
                derived_stalled(idle, first_progress)
            }
            None => base.stalled,
        };
        Self {
            first_progress,
            idle,
            stalled,
        }
    }

    /// How long one holding call may keep the watchdog off.
    pub(crate) fn hold_cap(&self) -> Duration {
        self.idle
            .or(self.first_progress)
            .unwrap_or_default()
            .saturating_mul(TURN_SILENCE_HOLD_FACTOR)
            .min(TURN_SILENCE_MAX.saturating_mul(TURN_SILENCE_HOLD_FACTOR))
    }
}

/// `max(idle x 3, first_progress)`, or nothing with no idle bound.
fn derived_stalled(idle: Option<Duration>, first_progress: Option<Duration>) -> Option<Duration> {
    let idle = idle?;
    let stalled = idle.saturating_mul(DEFAULT_STALLED_FACTOR);
    Some(first_progress.map_or(stalled, |first| stalled.max(first)))
}

/// One override's value: `Some(None)` turns its tier off, `Some(Some(d))`
/// sets it (clamped), `None` leaves it be.
fn parse_bound(value: &str) -> Option<Option<Duration>> {
    match value.trim().parse::<u64>().ok()? {
        0 => Some(None),
        ms => Some(Some(Duration::from_millis(ms).min(TURN_SILENCE_MAX))),
    }
}

/// A silence bound as people read it: `10 min`, `1 min 30 s`, `45 s`, `0.8 s`.
pub(crate) fn silence_span(bound: Duration) -> String {
    if bound.subsec_millis() != 0 {
        return format!("{:.1} s", bound.as_secs_f64());
    }
    let secs = bound.as_secs();
    match (secs / 60, secs % 60) {
        (0, s) => format!("{s} s"),
        (m, 0) => format!("{m} min"),
        (m, s) => format!("{m} min {s} s"),
    }
}

/// How long the watchdog's copy says the turn went without what it waited
/// for. When the bound is what ran out, on time, the bound, as set (a timer
/// waking late by a tenth of the bound, at least 250 ms and at most a
/// second, still reads as the bound). When a hold kept the watchdog off
/// past it (up to that hold's cap), or the check came materially late (a
/// hold pruned or released just before it, so it no longer shows; a timer
/// that woke well past its deadline), the silence as it really ran, from
/// `since`, to the second: the bound alone would undersay it.
pub(crate) fn silence_ended_span(
    since: Instant,
    now: Instant,
    bound: Duration,
    held_until: Option<Instant>,
) -> String {
    let jitter = (bound / 10).clamp(Duration::from_millis(250), Duration::from_secs(1));
    let on_time = now.saturating_duration_since(since) <= bound + jitter;
    if on_time && held_until.is_none_or(|held| held <= since + bound) {
        return silence_span(bound);
    }
    let silent = now.saturating_duration_since(since).as_secs_f64();
    if silent < 1.0 {
        return format!("{silent:.1} s");
    }
    silence_span(Duration::from_secs(silent.round() as u64))
}

/// The later of two holds.
pub(crate) fn later_hold(a: Option<Instant>, b: Option<Instant>) -> Option<Instant> {
    match (a, b) {
        (Some(a), Some(b)) => Some(a.max(b)),
        (a, b) => a.or(b),
    }
}

/// Whether a call may legitimately run long and silent on the wire.
pub(crate) fn holds_silence(call: &zeron_proto::ToolCall) -> bool {
    matches!(
        call,
        zeron_proto::ToolCall::Exec { .. }
            | zeron_proto::ToolCall::Mcp { .. }
            | zeron_proto::ToolCall::Unknown { .. }
    )
}

/// Whether an event is the agent's real progress on the turn, as opposed to
/// bookkeeping a wedged agent may keep writing (usage, limits, commands,
/// empty deltas).
pub(crate) fn is_progress(event: &AgentEvent) -> bool {
    match event {
        AgentEvent::TextDelta { text } | AgentEvent::ReasoningDelta { text } => !text.is_empty(),
        // A subagent's own output is progress; its bookkeeping (usage,
        // limits) is no more progress than the parent's.
        AgentEvent::Subagent { event, .. } => is_progress(event),
        AgentEvent::ToolCall { .. }
        | AgentEvent::ToolResult { .. }
        | AgentEvent::InputRequested { .. }
        | AgentEvent::GeneratedImage { .. }
        | AgentEvent::Visual { .. }
        // A compaction is a whole model call that streamed nothing.
        | AgentEvent::Compacted { .. } => true,
        _ => false,
    }
}

/// The tool calls that keep the watchdog off. Kept apart from a harness's
/// own open-tool bookkeeping, with rules of its own, because agents can't be
/// trusted to close calls (agy journal evidence, B45 reviews): some leave
/// calls unresolved and re-open resolved ones with a shape-only refresh, and
/// either used to switch the watchdog off for the rest of the turn.
/// - Only calls that may run long and quietly hold: a command, an MCP call,
///   or an unknown one (subagents, peer waits). Reads, edits, searches,
///   fetches and the plan never do.
/// - A call resolved this turn never holds again; a refresh may only say a
///   holding call is a quick one after all.
/// - Each hold lasts at most [`TURN_SILENCE_HOLD_FACTOR`] x the bound.
///
/// Later calls and the model's own text say nothing about an open command:
/// agents run calls in parallel while a build goes on and narrate the wait
/// ("Waiting for the clone…"). Releasing on either dropped hundreds of
/// still-running commands in a replay of real journals (B45 Review 2), so an
/// abandoned command is left to the cap.
#[derive(Default, Debug)]
pub(crate) struct SilenceHolds {
    /// Holding calls still open, and when each opened.
    pub(crate) open: std::collections::HashMap<String, Instant>,
    /// Every call seen this turn, and whether it has resolved.
    seen: std::collections::HashMap<String, bool>,
}

impl SilenceHolds {
    pub(crate) fn new_turn(&mut self) {
        *self = Self::default();
    }

    pub(crate) fn observe(&mut self, event: &AgentEvent, now: Instant) {
        self.observe_in("", event, now);
    }

    /// [`Self::observe`] for an event of the call scope `scope`: `""` for
    /// the agent's own calls, `"{parent}\0"` for a subagent's (its calls
    /// arrive wrapped in [`AgentEvent::Subagent`], nested ones wrapped
    /// again), so a child's long command holds as the parent's would, by
    /// the same rules.
    fn observe_in(&mut self, scope: &str, event: &AgentEvent, now: Instant) {
        match event {
            AgentEvent::Subagent {
                parent_tool_use_id,
                event,
            } => self.observe_in(&format!("{scope}{parent_tool_use_id}\0"), event, now),
            AgentEvent::ToolCall { id, .. } | AgentEvent::ToolResult { id, .. }
                if id == zeron_proto::LIVE_PLAN_TOOL_ID => {}
            AgentEvent::ToolCall { id, call } => {
                let key = format!("{scope}{id}");
                match self.seen.get(&key) {
                    Some(&resolved) => {
                        if !resolved && !holds_silence(call) {
                            self.open.remove(&key);
                        }
                    }
                    None => {
                        self.seen.insert(key.clone(), false);
                        if holds_silence(call) {
                            self.open.insert(key, now);
                        }
                    }
                }
            }
            AgentEvent::ToolResult { id, .. } => {
                let key = format!("{scope}{id}");
                // The calls of a subagent this call ran end with it: one
                // left open must not outlive its parent.
                let children = format!("{key}\0");
                self.open.retain(|open, _| !open.starts_with(&children));
                self.open.remove(&key);
                self.seen.insert(key, true);
            }
            _ => {}
        }
    }

    /// Until when the open holds keep the watchdog off, each for at most
    /// `cap`: from when it opened, or from the person's last answer when
    /// that came later (a call that waited on an approval runs from then).
    pub(crate) fn held_until(&self, cap: Duration, answered_at: Option<Instant>) -> Option<Instant> {
        self.open
            .values()
            .map(|opened| answered_at.map_or(*opened, |answered| answered.max(*opened)) + cap)
            .max()
    }

    pub(crate) fn len(&self) -> usize {
        self.open.len()
    }
}

/// Which tier ran out.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Tier {
    FirstProgress,
    Idle,
    Stalled,
}

impl Tier {
    /// What the agent did, as the turn's error says it.
    pub(crate) fn what(self) -> &'static str {
        match self {
            Self::FirstProgress => "didn't respond",
            Self::Idle => "stopped responding",
            Self::Stalled => "stalled without progress",
        }
    }
}

/// The watchdog ran out: which tier, from when, and how long it held off.
#[derive(Clone, Copy, Debug)]
pub(crate) struct WatchdogTrigger {
    pub(crate) tier: Tier,
    /// When what the tier waited on was last seen.
    pub(crate) since: Instant,
    pub(crate) bound: Duration,
    pub(crate) held_until: Option<Instant>,
    pub(crate) now: Instant,
}

impl WatchdogTrigger {
    pub(crate) fn what(&self) -> &'static str {
        self.tier.what()
    }

    /// How long, as the copy says it.
    pub(crate) fn span(&self) -> String {
        silence_ended_span(self.since, self.now, self.bound, self.held_until)
    }

    /// The turn's `Done.error`: `"{agent} {what} for {span}, so the turn was
    /// ended."`.
    pub(crate) fn ended(&self, agent: &str) -> String {
        zeron_proto::turn_silence_error(agent, self.what(), &self.span())
    }

    /// The visible error beside it.
    pub(crate) fn said(&self, agent: &str) -> String {
        format!("{} Your next message picks up where it left off.", self.ended(agent))
    }

    /// How long it was silent, for the log.
    pub(crate) fn silent_ms(&self) -> u64 {
        self.now.saturating_duration_since(self.since).as_millis() as u64
    }
}

/// Holds a harness keeps outside the watchdog, read as it checks.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct ExternalHolds {
    /// A question or approval waits on the person: no tier runs out while
    /// it does.
    pub(crate) waiting: bool,
    /// When the person last answered one: every tier counts from then.
    pub(crate) answered_at: Option<Instant>,
    /// The harness's own holds (background tasks, compaction, dialogs), each
    /// already within its cap.
    pub(crate) held_until: Option<Instant>,
}

/// When a tier runs out, from when it counts, and its bound.
type Due = (Instant, Instant, Duration);

/// A run's input bridge, as [`crate::RunControls::request_input`] carries it.
pub(crate) type InputFn = dyn Fn(Vec<zeron_proto::UserInputQuestion>) -> tokio::sync::oneshot::Receiver<Vec<zeron_proto::UserInputAnswer>>
    + Send
    + Sync;

/// The questions and approvals of a run waiting on the person, answered off
/// its frame loop: while any waits, the turn's silence is theirs, not the
/// agent's, and the watchdog holds ([`ExternalHolds::waiting`]); it counts
/// afresh from the last answer.
#[derive(Clone, Default)]
pub(crate) struct HumanWaits(std::sync::Arc<std::sync::Mutex<HumanWaitState>>);

#[derive(Default)]
struct HumanWaitState {
    waiting: usize,
    answered_at: Option<Instant>,
}

impl HumanWaits {
    fn lock(&self) -> std::sync::MutexGuard<'_, HumanWaitState> {
        self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// One more waits, until the guard drops (answered, or its task gone).
    pub(crate) fn begin(&self) -> HumanWaitGuard {
        self.lock().waiting += 1;
        HumanWaitGuard(self.clone())
    }

    /// How many wait now.
    pub(crate) fn active(&self) -> usize {
        self.lock().waiting
    }

    /// What they hold of the watchdog.
    pub(crate) fn holds(&self) -> ExternalHolds {
        let state = self.lock();
        ExternalHolds {
            waiting: state.waiting > 0,
            answered_at: state.answered_at,
            held_until: None,
        }
    }

    /// `input`, counted: a question waits from its ask until it is
    /// answered, or its asker stops waiting (a timeout, a cancel).
    pub(crate) fn wrap(&self, input: Box<InputFn>) -> std::sync::Arc<InputFn> {
        let waits = self.clone();
        std::sync::Arc::new(move |questions| {
            let answer = input(questions);
            let (mut tx, rx) = tokio::sync::oneshot::channel();
            let waiting = waits.begin();
            tokio::spawn(async move {
                let answers = tokio::select! {
                    answers = answer => answers.ok(),
                    _ = tx.closed() => None,
                };
                drop(waiting);
                if let Some(answers) = answers {
                    let _ = tx.send(answers);
                }
            });
            rx
        })
    }
}

/// One question or approval waiting on the person.
pub(crate) struct HumanWaitGuard(HumanWaits);

impl Drop for HumanWaitGuard {
    fn drop(&mut self) {
        let mut state = self.0.lock();
        state.waiting = state.waiting.saturating_sub(1);
        state.answered_at = Some(Instant::now());
    }
}

/// One run's watchdog. See the module docs.
#[derive(Debug)]
pub(crate) struct TurnWatchdog {
    config: WatchdogConfig,
    armed: bool,
    /// The turn's last frame of any kind (tier 2).
    alive_at: Instant,
    /// The turn's start or last real progress (tiers 1 and 3).
    progress_at: Instant,
    /// The turn has made real progress: tier 2 runs, not tier 1.
    progressed: bool,
    pub(crate) holds: SilenceHolds,
}

impl TurnWatchdog {
    pub(crate) fn new(config: WatchdogConfig) -> Self {
        let now = Instant::now();
        Self {
            config,
            armed: false,
            alive_at: now,
            progress_at: now,
            progressed: false,
            holds: SilenceHolds::default(),
        }
    }

    /// How long one holding call may keep the watchdog off.
    pub(crate) fn hold_cap(&self) -> Duration {
        self.config.hold_cap()
    }

    /// Armed: a turn is open and any tier is on.
    pub(crate) fn armed(&self) -> bool {
        self.armed && self.config.enabled()
    }

    /// Whether the open turn has made real progress yet. Holds a harness
    /// carries over from an earlier turn (background tasks, timers) gate on
    /// it: they never keep a new turn's first progress waiting.
    pub(crate) fn progressed(&self) -> bool {
        self.progressed
    }

    /// A turn began at `now`: every tier counts afresh, holds cleared.
    pub(crate) fn start_turn(&mut self, now: Instant) {
        self.armed = true;
        self.alive_at = now;
        self.progress_at = now;
        self.progressed = false;
        self.holds.new_turn();
    }

    /// The turn is open (a wake, a steer into it) without being new: armed
    /// if it wasn't, counting afresh from `now`, its progress kept.
    pub(crate) fn ensure_armed(&mut self, now: Instant) {
        if !self.armed {
            self.start_turn(now);
        }
    }

    /// The turn ended: nothing runs until the next.
    pub(crate) fn disarm(&mut self) {
        self.armed = false;
        self.holds.new_turn();
    }

    /// A frame of any kind came in: tier 2 counts afresh.
    pub(crate) fn note_activity(&mut self, now: Instant) {
        self.alive_at = self.alive_at.max(now);
    }

    /// Real progress: every tier counts afresh.
    pub(crate) fn note_progress(&mut self, now: Instant) {
        self.note_activity(now);
        self.progress_at = self.progress_at.max(now);
        self.progressed = true;
    }

    /// A hold the harness keeps (a steer or cancel in flight, a question)
    /// let go, or still holds, at `now`: every tier counts afresh from it,
    /// without the turn counting as progressed.
    pub(crate) fn note_resume(&mut self, now: Instant) {
        self.alive_at = self.alive_at.max(now);
        self.progress_at = self.progress_at.max(now);
    }

    /// An event the turn produced: activity always, progress when it is
    /// ([`is_progress`]), and its tool calls' holds.
    pub(crate) fn observe(&mut self, event: &AgentEvent, now: Instant) {
        self.holds.observe(event, now);
        if is_progress(event) {
            self.note_progress(now);
        } else {
            self.note_activity(now);
        }
    }

    /// Until when the holds keep the watchdog off.
    pub(crate) fn held_until(&self, ext: &ExternalHolds) -> Option<Instant> {
        later_hold(
            self.holds.held_until(self.hold_cap(), ext.answered_at),
            ext.held_until,
        )
    }

    /// The tiers running, each with when it runs out, its start and bound.
    fn tiers(&self, ext: &ExternalHolds) -> [(Tier, Option<Due>); 3] {
        let held = self.held_until(ext);
        let after = |at: Instant| ext.answered_at.map_or(at, |answered| answered.max(at));
        let due = |since: Instant, bound: Option<Duration>| {
            bound.map(|bound| {
                let quiet = since + bound;
                (held.map_or(quiet, |held| held.max(quiet)), since, bound)
            })
        };
        let progress = after(self.progress_at);
        let alive = after(self.alive_at);
        if self.progressed {
            [
                (Tier::Idle, due(alive, self.config.idle)),
                (Tier::Stalled, due(progress, self.config.stalled)),
                (Tier::FirstProgress, None),
            ]
        } else {
            [
                (Tier::FirstProgress, due(progress, self.config.first_progress)),
                (Tier::Stalled, due(progress, self.config.stalled)),
                (Tier::Idle, None),
            ]
        }
    }

    /// When the next tier runs out, if the watchdog is armed. The select
    /// sleeps until then and [`Self::check`]s.
    pub(crate) fn deadline(&self, ext: &ExternalHolds) -> Option<Instant> {
        if !self.armed() {
            return None;
        }
        self.tiers(ext)
            .into_iter()
            .filter_map(|(_, due)| due.map(|(at, _, _)| at))
            .min()
    }

    /// The tier that has run out at `now`, if any. A question waiting on
    /// the person holds every tier, counting afresh from `now`. Where two
    /// run out together, the first listed wins: first progress, else idle,
    /// else stalled.
    pub(crate) fn check(&mut self, now: Instant, ext: &ExternalHolds) -> Option<WatchdogTrigger> {
        if !self.armed() {
            return None;
        }
        if ext.waiting {
            self.note_resume(now);
            return None;
        }
        let held_until = self.held_until(ext);
        self.tiers(ext).into_iter().find_map(|(tier, due)| {
            let (at, since, bound) = due?;
            (now >= at).then_some(WatchdogTrigger {
                tier,
                since,
                bound,
                held_until,
                now,
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use zeron_proto::ToolCall;

    const S: Duration = Duration::from_secs(1);

    fn env(pairs: &'static [(&'static str, &'static str)]) -> impl Fn(&str) -> Option<String> {
        move |key| {
            pairs
                .iter()
                .find(|(k, _)| *k == key)
                .map(|(_, v)| (*v).to_owned())
        }
    }

    fn exec(id: &str) -> AgentEvent {
        AgentEvent::ToolCall {
            id: id.into(),
            call: ToolCall::Exec {
                command: "cargo build".into(),
                description: None,
            },
        }
    }

    fn read(id: &str) -> AgentEvent {
        AgentEvent::ToolCall {
            id: id.into(),
            call: ToolCall::ReadFile {
                path: "a.rs".into(),
            },
        }
    }

    fn result(id: &str) -> AgentEvent {
        AgentEvent::ToolResult {
            id: id.into(),
            is_error: false,
            output: None,
            diff: None,
            preview_paths: Vec::new(),
            image_payloads: Vec::new(),
            exit_code: None,
        }
    }

    fn text(t: &str) -> AgentEvent {
        AgentEvent::TextDelta { text: t.into() }
    }

    fn usage() -> AgentEvent {
        AgentEvent::Usage {
            input_tokens: 1,
            output_tokens: 1,
            cache_read_tokens: None,
            cache_write_tokens: None,
            reasoning_tokens: None,
        }
    }

    fn armed(config: WatchdogConfig) -> (TurnWatchdog, Instant) {
        let mut wd = TurnWatchdog::new(config);
        let t0 = Instant::now();
        wd.start_turn(t0);
        (wd, t0)
    }

    fn none() -> ExternalHolds {
        ExternalHolds::default()
    }

    #[test]
    fn defaults_bound_every_tier_from_ten_minutes() {
        let c = WatchdogConfig::default();
        assert_eq!(c.idle, Some(Duration::from_secs(600)));
        assert_eq!(c.first_progress, Some(Duration::from_secs(600)));
        assert_eq!(c.stalled, Some(Duration::from_secs(1800)));
        assert_eq!(c.hold_cap(), Duration::from_secs(1800));
        assert!(c.enabled());
        assert!(!WatchdogConfig::disabled().enabled());
        assert_eq!(WatchdogConfig::from_idle(None), WatchdogConfig::disabled());
    }

    #[test]
    fn stalled_is_never_below_first_progress() {
        let c = WatchdogConfig::resolve_with(
            WatchdogConfig::default(),
            None,
            env(&[("ZERON_HARNESS_TURN_SILENCE_MS", "1000"), ("ZERON_HARNESS_FIRST_PROGRESS_MS", "5000")]),
        );
        assert_eq!(c.idle, Some(S));
        assert_eq!(c.first_progress, Some(5 * S));
        assert_eq!(c.stalled, Some(5 * S));
    }

    #[test]
    fn env_overrides_win_zero_disables_and_huge_values_clamp() {
        let base = WatchdogConfig::default();
        // Unset or unparseable: the base stands.
        assert_eq!(WatchdogConfig::resolve_with(base, None, env(&[])), base);
        assert_eq!(
            WatchdogConfig::resolve_with(base, None, env(&[("ZERON_HARNESS_TURN_SILENCE_MS", "soon")])),
            base
        );
        // An idle override sets the tiers derived from it.
        let c = WatchdogConfig::resolve_with(base, None, env(&[("ZERON_HARNESS_TURN_SILENCE_MS", " 750 ")]));
        assert_eq!(c, WatchdogConfig::from_idle(Some(Duration::from_millis(750))));
        // `0` turns everything derived from it off.
        let c = WatchdogConfig::resolve_with(base, None, env(&[("ZERON_HARNESS_TURN_SILENCE_MS", "0")]));
        assert_eq!(c, WatchdogConfig::disabled());
        // Each tier on its own.
        let c = WatchdogConfig::resolve_with(base, None, env(&[("ZERON_HARNESS_STALLED_MS", "0")]));
        assert_eq!(c, base.with_stalled(None));
        let c = WatchdogConfig::resolve_with(base, None, env(&[("ZERON_HARNESS_FIRST_PROGRESS_MS", "0")]));
        assert_eq!(c.first_progress, None);
        assert_eq!(c.idle, base.idle);
        let c = WatchdogConfig::resolve_with(
            base,
            None,
            env(&[("ZERON_HARNESS_STALLED_MS", "18446744073709551615")]),
        );
        assert_eq!(c.stalled, Some(TURN_SILENCE_MAX));
        let c = WatchdogConfig::resolve_with(
            base,
            None,
            env(&[("ZERON_HARNESS_TURN_SILENCE_MS", "18446744073709551615")]),
        );
        assert_eq!(c.idle, Some(TURN_SILENCE_MAX));
        // A builder's own bound is clamped too.
        assert_eq!(
            WatchdogConfig::from_idle(Some(Duration::from_secs(u32::MAX as u64))).idle,
            Some(TURN_SILENCE_MAX)
        );
    }

    #[test]
    fn a_tier_a_builder_set_on_its_own_survives_an_idle_override() {
        let base = WatchdogConfig::from_idle(Some(600 * S)).with_stalled(Some(2 * S));
        let c = WatchdogConfig::resolve_with(base, None, env(&[("ZERON_HARNESS_TURN_SILENCE_MS", "1000")]));
        assert_eq!(c.idle, Some(S));
        assert_eq!(c.first_progress, Some(S));
        assert_eq!(c.stalled, Some(2 * S));
        let base = WatchdogConfig::from_idle(Some(600 * S)).with_first_progress(Some(5 * S));
        let c = WatchdogConfig::resolve_with(base, None, env(&[("ZERON_HARNESS_TURN_SILENCE_MS", "1000")]));
        assert_eq!(c.first_progress, Some(5 * S));
    }

    #[test]
    fn a_harness_specific_idle_override_goes_first() {
        let base = WatchdogConfig::default();
        let both = env(&[("ZERON_ACP_TURN_SILENCE_MS", "1000"), ("ZERON_HARNESS_TURN_SILENCE_MS", "5000")]);
        let c = WatchdogConfig::resolve_with(base, Some("ZERON_ACP_TURN_SILENCE_MS"), both);
        assert_eq!(c.idle, Some(S));
        let generic = env(&[("ZERON_HARNESS_TURN_SILENCE_MS", "5000")]);
        let c = WatchdogConfig::resolve_with(base, Some("ZERON_ACP_TURN_SILENCE_MS"), generic);
        assert_eq!(c.idle, Some(5 * S));
        let off = env(&[("ZERON_ACP_TURN_SILENCE_MS", "0"), ("ZERON_HARNESS_TURN_SILENCE_MS", "5000")]);
        let c = WatchdogConfig::resolve_with(base, Some("ZERON_ACP_TURN_SILENCE_MS"), off);
        assert_eq!(c, WatchdogConfig::disabled());
    }

    #[test]
    fn never_armed_between_turns() {
        let mut wd = TurnWatchdog::new(WatchdogConfig::from_idle(Some(S)));
        assert!(!wd.armed());
        assert_eq!(wd.deadline(&none()), None);
        assert!(wd.check(Instant::now() + 100 * S, &none()).is_none());
        wd.start_turn(Instant::now());
        assert!(wd.armed());
        wd.disarm();
        assert_eq!(wd.deadline(&none()), None);
        // A disabled watchdog never arms.
        let mut off = TurnWatchdog::new(WatchdogConfig::disabled());
        off.start_turn(Instant::now());
        assert!(!off.armed());
    }

    #[test]
    fn tier_one_says_the_agent_didnt_respond() {
        let (mut wd, t0) = armed(WatchdogConfig::from_idle(Some(S)));
        // Keepalives before any progress don't hold tier 1 off.
        wd.observe(&usage(), t0 + S / 2);
        assert_eq!(wd.deadline(&none()), Some(t0 + S));
        assert!(wd.check(t0 + S / 2, &none()).is_none());
        let fired = wd.check(t0 + S, &none()).expect("tier 1");
        assert_eq!(fired.tier, Tier::FirstProgress);
        assert_eq!(fired.ended("Grok"), "Grok didn't respond for 1 s, so the turn was ended.");
        assert!(zeron_proto::is_turn_silence_error(&fired.ended("Grok")));
        assert_eq!(
            fired.said("Grok"),
            "Grok didn't respond for 1 s, so the turn was ended. Your next message picks up where it left off."
        );
    }

    #[test]
    fn tier_two_counts_from_the_last_frame_once_progressed() {
        let (mut wd, t0) = armed(WatchdogConfig::from_idle(Some(S)));
        wd.observe(&text("hi"), t0 + S / 2);
        assert!(wd.progressed());
        assert_eq!(wd.deadline(&none()), Some(t0 + S / 2 + S));
        // A keepalive moves tier 2...
        wd.observe(&usage(), t0 + S);
        assert_eq!(wd.deadline(&none()), Some(t0 + 2 * S));
        assert!(wd.check(t0 + S + S / 2, &none()).is_none());
        let fired = wd.check(t0 + 2 * S, &none()).expect("tier 2");
        assert_eq!(fired.tier, Tier::Idle);
        assert_eq!(fired.ended("Claude"), "Claude stopped responding for 1 s, so the turn was ended.");
    }

    #[test]
    fn tier_three_ignores_keepalives() {
        let (mut wd, t0) = armed(WatchdogConfig::from_idle(Some(S)));
        wd.observe(&text("hi"), t0);
        // A wedged agent writing usage and empty deltas every half bound.
        let mut at = t0;
        for _ in 0..5 {
            at += S / 2;
            wd.observe(&usage(), at);
            wd.observe(&text(""), at);
            assert!(wd.check(at, &none()).is_none(), "{at:?}");
        }
        at += S / 2;
        wd.observe(&usage(), at);
        let fired = wd.check(at, &none()).expect("tier 3");
        assert_eq!(fired.tier, Tier::Stalled);
        assert_eq!(
            fired.ended("Codex"),
            "Codex stalled without progress for 3 s, so the turn was ended."
        );
        assert!(zeron_proto::is_turn_silence_error(&fired.ended("Codex")));
    }

    #[test]
    fn progress_moves_tier_three() {
        let (mut wd, t0) = armed(WatchdogConfig::from_idle(Some(S)));
        let mut at = t0;
        for _ in 0..10 {
            at += S / 2;
            wd.observe(&text("more"), at);
            assert!(wd.check(at, &none()).is_none());
        }
    }

    #[test]
    fn an_open_command_holds_every_tier_within_its_cap() {
        let (mut wd, t0) = armed(WatchdogConfig::from_idle(Some(S)));
        wd.observe(&exec("build"), t0);
        // Keepalives only while it runs: neither tier 2 nor tier 3 fires
        // before the cap.
        for half in 1..6 {
            let at = t0 + half * S / 2;
            wd.observe(&usage(), at);
            assert!(wd.check(at, &none()).is_none(), "{at:?}");
        }
        // The cap ran out with only keepalives since the call: no progress
        // for the stalled bound.
        let fired = wd.check(t0 + 3 * S, &none()).expect("the cap ran out");
        assert_eq!(fired.tier, Tier::Stalled);
        assert_eq!(fired.span(), "3 s");
        // Silent through the hold instead: the idle tier, saying the
        // silence as it ran, not the bound.
        let (mut wd, t0) = armed(WatchdogConfig::from_idle(Some(S)));
        wd.observe(&text("building"), t0 + S / 2);
        wd.observe(&exec("build"), t0 + S / 2);
        assert!(wd.check(t0 + 3 * S, &none()).is_none());
        let fired = wd.check(t0 + 3 * S + S / 2, &none()).expect("the cap ran out");
        assert_eq!(fired.tier, Tier::Idle);
        assert_eq!(fired.span(), "3 s");
    }

    #[test]
    fn a_resolved_call_restarts_the_count_and_never_holds_again() {
        let (mut wd, t0) = armed(WatchdogConfig::from_idle(Some(S)));
        wd.observe(&exec("x"), t0);
        wd.observe(&result("x"), t0 + 2 * S);
        assert_eq!(wd.deadline(&none()), Some(t0 + 3 * S));
        // A shape-only refresh of the resolved call never holds again.
        wd.observe(&exec("x"), t0 + 2 * S);
        assert_eq!(wd.holds.len(), 0);
    }

    #[test]
    fn reads_and_the_plan_never_hold() {
        let (mut wd, t0) = armed(WatchdogConfig::from_idle(Some(S)));
        wd.observe(&read("r"), t0);
        assert_eq!(wd.holds.len(), 0);
        wd.observe(&exec(zeron_proto::LIVE_PLAN_TOOL_ID), t0);
        assert_eq!(wd.holds.len(), 0);
        // A refresh may only downgrade a hold.
        wd.observe(&exec("c"), t0);
        assert_eq!(wd.holds.len(), 1);
        wd.observe(&read("c"), t0);
        assert_eq!(wd.holds.len(), 0);
        wd.observe(&exec("c"), t0);
        assert_eq!(wd.holds.len(), 0);
    }

    #[test]
    fn a_question_waiting_holds_for_as_long_as_it_waits() {
        let (mut wd, t0) = armed(WatchdogConfig::from_idle(Some(S)));
        wd.observe(&text("asking"), t0);
        let waiting = ExternalHolds {
            waiting: true,
            ..ExternalHolds::default()
        };
        // Far past every tier: never fires while the person is away.
        for secs in [2, 10, 100] {
            assert!(wd.check(t0 + secs * S, &waiting).is_none());
        }
        // Answered at 100 s: every tier counts from the answer.
        let answered = ExternalHolds {
            answered_at: Some(t0 + 100 * S),
            ..ExternalHolds::default()
        };
        assert!(wd.check(t0 + 100 * S + S / 2, &answered).is_none());
        assert_eq!(
            wd.check(t0 + 101 * S, &answered).map(|t| t.tier),
            Some(Tier::Idle)
        );
    }

    #[test]
    fn a_harness_hold_extends_tier_three() {
        let (mut wd, t0) = armed(WatchdogConfig::from_idle(Some(S)));
        wd.observe(&text("compacting"), t0);
        let compaction = ExternalHolds {
            held_until: Some(t0 + 10 * S),
            ..ExternalHolds::default()
        };
        for secs in 1..10 {
            wd.observe(&usage(), t0 + secs * S);
            assert!(wd.check(t0 + secs * S, &compaction).is_none());
        }
        assert!(wd.check(t0 + 10 * S, &compaction).is_some());
    }

    #[test]
    fn a_resume_counts_afresh_without_progress() {
        let (mut wd, t0) = armed(WatchdogConfig::from_idle(Some(S)));
        wd.note_resume(t0 + 5 * S);
        assert!(!wd.progressed());
        assert_eq!(wd.deadline(&none()), Some(t0 + 6 * S));
    }

    #[test]
    fn a_new_turn_forgets_the_last() {
        let (mut wd, t0) = armed(WatchdogConfig::from_idle(Some(S)));
        wd.observe(&exec("a"), t0);
        wd.observe(&text("x"), t0);
        wd.disarm();
        wd.start_turn(t0 + 10 * S);
        assert!(!wd.progressed());
        assert_eq!(wd.holds.len(), 0);
        assert_eq!(wd.deadline(&none()), Some(t0 + 11 * S));
    }

    #[test]
    fn a_tier_turned_off_never_fires() {
        let config = WatchdogConfig::from_idle(Some(S)).with_stalled(None);
        let (mut wd, t0) = armed(config);
        wd.observe(&text("hi"), t0);
        let mut at = t0;
        for _ in 0..20 {
            at += S / 2;
            wd.observe(&usage(), at);
            assert!(wd.check(at, &none()).is_none());
        }
        // Only the stalled tier.
        let config = WatchdogConfig::disabled().with_stalled(Some(2 * S));
        let (mut wd, t0) = armed(config);
        wd.observe(&text("hi"), t0);
        assert_eq!(wd.check(t0 + 2 * S, &none()).map(|t| t.tier), Some(Tier::Stalled));
    }

    #[tokio::test]
    async fn a_wrapped_question_holds_until_answered_or_abandoned() {
        let waits = HumanWaits::default();
        let (answer_tx, answer_rx) = tokio::sync::oneshot::channel();
        let slot = std::sync::Mutex::new(Some(answer_rx));
        let input = waits.wrap(Box::new(move |_| slot.lock().unwrap().take().unwrap()));
        let rx = input(Vec::new());
        assert_eq!(waits.active(), 1);
        assert!(waits.holds().waiting);
        assert_eq!(waits.holds().answered_at, None);
        answer_tx.send(Vec::new()).unwrap();
        assert_eq!(rx.await.unwrap(), Vec::new());
        assert_eq!(waits.active(), 0);
        let holds = waits.holds();
        assert!(!holds.waiting);
        assert!(holds.answered_at.is_some());
        // A guard alone, dropped without an answer, ends its wait too.
        let guard = waits.begin();
        assert_eq!(waits.active(), 1);
        drop(guard);
        assert_eq!(waits.active(), 0);
    }

    fn sub(parent: &str, event: AgentEvent) -> AgentEvent {
        AgentEvent::Subagent {
            parent_tool_use_id: parent.into(),
            event: Box::new(event),
        }
    }

    /// A call that waited on the person's approval runs from the answer:
    /// its hold's cap counts from then, not from when it opened.
    #[test]
    fn an_answer_restarts_an_open_calls_hold() {
        let (mut wd, t0) = armed(WatchdogConfig::from_idle(Some(S)));
        wd.observe(&exec("build"), t0);
        // Asked at once, answered 25 bounds later; the command then runs
        // silent well past its cap counted from when it opened.
        let answered = ExternalHolds {
            answered_at: Some(t0 + 25 * S),
            ..ExternalHolds::default()
        };
        assert_eq!(wd.held_until(&answered), Some(t0 + 28 * S));
        assert!(wd.check(t0 + 27 * S, &answered).is_none());
        assert!(wd.check(t0 + 28 * S, &answered).is_some());
        // An answer from before the call opened moves nothing.
        let earlier = ExternalHolds {
            answered_at: Some(t0),
            ..ExternalHolds::default()
        };
        assert_eq!(wd.held_until(&earlier), Some(t0 + 3 * S));
    }

    /// A subagent's own long command holds as the parent's would, and ends
    /// with its own result or its parent's.
    #[test]
    fn a_subagents_own_calls_hold() {
        let (mut wd, t0) = armed(WatchdogConfig::from_idle(Some(S)));
        wd.observe(&exec("task"), t0);
        wd.observe(&sub("task", exec("x")), t0 + 2 * S);
        assert_eq!(wd.holds.len(), 2);
        // The child's call holds past the spawn's own cap.
        assert_eq!(wd.held_until(&none()), Some(t0 + 5 * S));
        // Its result ends its hold; a refresh never re-holds it.
        wd.observe(&sub("task", result("x")), t0 + 3 * S);
        assert_eq!(wd.holds.len(), 1);
        wd.observe(&sub("task", exec("x")), t0 + 3 * S);
        assert_eq!(wd.holds.len(), 1);
        // A child call left open ends with its parent, nested ones too.
        wd.observe(&sub("task", exec("y")), t0 + 3 * S);
        wd.observe(&sub("task", sub("inner", exec("z"))), t0 + 3 * S);
        assert_eq!(wd.holds.len(), 3);
        wd.observe(&result("task"), t0 + 4 * S);
        assert_eq!(wd.holds.len(), 0);
        // The same ids under another parent are calls of their own.
        wd.observe(&exec("x"), t0 + 4 * S);
        wd.observe(&sub("other", exec("x")), t0 + 4 * S);
        assert_eq!(wd.holds.len(), 2);
        // A child's reads never hold, as the parent's never do.
        wd.observe(&sub("other", read("r")), t0 + 4 * S);
        assert_eq!(wd.holds.len(), 2);
    }

    /// A subagent's output is progress; its bookkeeping is not.
    #[test]
    fn a_subagents_bookkeeping_is_no_progress() {
        assert!(!is_progress(&sub("task", usage())));
        assert!(!is_progress(&sub("task", text(""))));
        assert!(is_progress(&sub("task", text("found it"))));
        assert!(is_progress(&sub("task", exec("x"))));
        let (mut wd, t0) = armed(WatchdogConfig::from_idle(Some(S)));
        wd.observe(&text("spawned"), t0);
        let mut at = t0;
        for _ in 0..5 {
            at += S / 2;
            wd.observe(&sub("task", usage()), at);
            assert!(wd.check(at, &none()).is_none());
        }
        at += S / 2;
        assert_eq!(wd.check(at, &none()).map(|t| t.tier), Some(Tier::Stalled));
    }

    /// A hold let go just before the check (its cap pruned first), or a
    /// timer that woke well past its deadline, leaves no hold past the bound
    /// to read: the copy still says the silence as it ran, not the bound. A
    /// wakeup late within its jitter still says the bound.
    #[test]
    fn a_pruned_hold_or_a_late_wakeup_says_the_silence_as_it_ran() {
        let bound = Duration::from_secs(600);
        let since = Instant::now();
        let at = |secs: f64| since + Duration::from_secs_f64(secs);
        // On time, or late within the jitter (a tenth of the bound, at
        // least 250 ms, at most a second): the bound.
        assert_eq!(silence_ended_span(since, at(600.004), bound, None), "10 min");
        assert_eq!(silence_ended_span(since, at(601.0), bound, None), "10 min");
        assert_eq!(silence_ended_span(since, at(600.5), bound, Some(at(420.0))), "10 min");
        // Materially late with nothing left to read: as it ran.
        assert_eq!(silence_ended_span(since, at(1300.2), bound, None), "21 min 40 s");
        assert_eq!(silence_ended_span(since, at(1800.002), bound, None), "30 min");
        assert_eq!(silence_ended_span(since, at(1300.0), bound, Some(at(420.0))), "21 min 40 s");
        // Short bounds: at least 250 ms of jitter (a loaded box's late
        // timer), a tenth of a second's precision.
        let short = Duration::from_millis(200);
        assert_eq!(silence_ended_span(since, at(0.205), short, None), "0.2 s");
        assert_eq!(silence_ended_span(since, at(0.215), short, None), "0.2 s");
        assert_eq!(silence_ended_span(since, at(0.6), short, None), "0.6 s");
        let half = Duration::from_millis(500);
        assert_eq!(silence_ended_span(since, at(0.74), half, None), "0.5 s");
        assert_eq!(silence_ended_span(since, at(0.8), half, None), "0.8 s");
        // 1.5 s: a 250 ms floor, so a 1.7 s wakeup still says the bound.
        let one_and_a_half = Duration::from_millis(1500);
        assert_eq!(silence_ended_span(since, at(1.7), one_and_a_half, None), "1.5 s");
        // Through the trigger, in the copy the runtime recognises.
        let (mut wd, t0) = armed(WatchdogConfig::from_idle(Some(bound)));
        wd.observe(&text("waiting on the task"), t0);
        // A hold to t0 + 21 min 40 s, pruned just before the check.
        let held = ExternalHolds {
            held_until: Some(t0 + Duration::from_secs(1300)),
            ..ExternalHolds::default()
        };
        assert!(wd.check(t0 + Duration::from_secs(1299), &held).is_none());
        let fired = wd
            .check(t0 + Duration::from_secs(1300), &none())
            .expect("the hold let go");
        assert_eq!(fired.tier, Tier::Idle);
        assert_eq!(fired.held_until, None);
        assert_eq!(fired.span(), "21 min 40 s");
        let ended = fired.ended("Antigravity");
        assert_eq!(
            ended,
            "Antigravity stopped responding for 21 min 40 s, so the turn was ended."
        );
        assert!(zeron_proto::is_turn_silence_error(&ended));
        for span in ["30 min", "0.6 s"] {
            let ended = zeron_proto::turn_silence_error("Antigravity", Tier::Idle.what(), span);
            assert!(zeron_proto::is_turn_silence_error(&ended), "{ended}");
        }
    }

    /// What a harness carries over from an earlier turn gates on
    /// [`TurnWatchdog::progressed`]: false from a new turn's start until its
    /// first real progress.
    #[test]
    fn progressed_reads_the_open_turns_progress() {
        let (mut wd, t0) = armed(WatchdogConfig::from_idle(Some(S)));
        assert!(!wd.progressed());
        wd.observe(&usage(), t0);
        wd.note_resume(t0);
        assert!(!wd.progressed(), "bookkeeping and resumes are no progress");
        wd.observe(&exec("bg"), t0);
        assert!(wd.progressed(), "a call is");
        wd.start_turn(t0 + S);
        assert!(!wd.progressed(), "a new turn starts over");
    }

    #[test]
    fn spans_read_as_people_say_them() {
        assert_eq!(silence_span(Duration::from_secs(600)), "10 min");
        assert_eq!(silence_span(Duration::from_secs(90)), "1 min 30 s");
        assert_eq!(silence_span(Duration::from_secs(45)), "45 s");
        assert_eq!(silence_span(Duration::from_millis(800)), "0.8 s");
    }
}
