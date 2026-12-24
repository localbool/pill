//! One usage-limit recovery watcher per harness.
//!
//! When a thread's turn stops at a usage, rate or quota limit, the runner
//! either holds the turn (`Runner::retrying`, `Runner::lease_held`: it keeps
//! running in the record and is tried again on its own wait) or, past what a
//! turn may be held, fails it. Either way the thread waits for capacity on
//! its harness, and so does every other thread stopped on the same harness.
//!
//! This module is the bookkeeping of those waits, kept per harness (by its
//! normalized id: `claude-code`, `codex`, `antigravity`, `opencode`, `pi`,
//! `muse`, or any custom ACP harness), so the runner checks ONE thing per
//! harness on each tick rather than one per thread:
//!
//! - **Held turns** join their harness's watch, so recovery seen for the
//!   harness wakes them at once instead of at the end of a long wait.
//! - **Limit-stopped threads** (a turn that failed for good at a limit) are
//!   kept for a bounded time and a bounded number of resumes, and resumed
//!   once the harness has capacity again.
//!
//! A watch starts with the first thread that waits on its harness, takes in
//! every other one (never a second watch for the same harness), and ends as
//! soon as nothing waits on it. Where recovery cannot be verified (a harness
//! signed in on its node, whose limits the hub cannot read), one thread goes
//! first as a canary: only once it gets through do the others follow, each
//! after its own share of a moment.
//!
//! A thread whose turn failed for good on a provider-wide outage (a `529`,
//! a `503` that is no gateway's `no_room`, a `5xx`, a stream cut by the
//! provider) waits on the same watch as an [`StopKind::Outage`] stop. What
//! says a limit is over (a model up, a lease granted, pill-router saying a
//! model is available) says nothing of an outage, so such a thread is never
//! woken by it: only a canary that got through wakes it. Its canary probes
//! count no automatic resume, and a probe that failed keeps the window its
//! thread was first stopped in, and the backoff, so an outage of a day is
//! waited out with one probe at a time, at most every five minutes, in
//! turn across the threads that wait.
//!
//! Nothing here touches the record; the runner reads and acts.

use std::collections::{BTreeSet, HashMap};

use pill_proto::{ItemId, Millis, NodeId, ThreadId, ThreadOrigin};

/// How long a limit-stopped thread is watched, at least.
pub const STOPPED_WATCH_MS: Millis = 24 * 60 * 60_000;
/// How long a thread stopped by a provider-wide outage is watched, at
/// least: an outage may well last most of a day.
pub const OUTAGE_WATCH_MS: Millis = 48 * 60 * 60_000;
/// How long past a known reset a limit-stopped thread is still watched.
pub const RESET_GRACE_MS: Millis = 60 * 60_000;
/// The longest any limit-stopped thread is watched, whatever its reset says.
pub const STOPPED_WATCH_MOST_MS: Millis = 8 * 24 * 60 * 60_000;
/// How many times a limit-stopped thread is resumed by the watcher before it
/// is left for a person.
pub const MOST_AUTO_RESUMES: u32 = 3;
/// The longest a canary that hit the limit again waits before the next.
pub const CANARY_BACKOFF_MOST_MS: u64 = 5 * 60_000;
/// The shortest watcher interval, whatever the configuration says.
pub const LEAST_WATCH_MS: u64 = 1_000;
/// At most one look of a harness's watch every this long is asked by
/// changes in the record: a burst of account reads is one look.
pub const EVENT_LOOK_EVERY_MS: Millis = 5_000;

/// The key a harness's watch is kept under: its normalized, lowercase id.
pub fn harness_key(harness: &str) -> String {
    pill_proto::api::harness_id(harness.trim()).to_ascii_lowercase()
}

/// What stopped a watched thread: an account's usage, rate or quota limit,
/// or an outage of the provider's for everyone.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum StopKind {
    /// A usage, rate or quota limit: a model up, a lease granted or
    /// pill-router serving again says it is over.
    #[default]
    Limit,
    /// A provider-wide overload or fault (`529`, `503`, `5xx`): only a
    /// canary that got through says it is over.
    Outage,
}

/// A thread whose turn failed for good at a limit, waiting to be resumed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LimitStopped {
    /// When it stopped (for an outage, when the outage first stopped it,
    /// however many probes of it failed since).
    pub since: Millis,
    /// When its limit said it resets, where it said.
    pub reset_at: Option<Millis>,
    /// Past this it is no longer watched.
    pub expires_at: Millis,
    /// The piece its failed turn ended at.
    pub seq: u64,
    /// The model it ran on.
    pub model: Option<String>,
    /// The node it ran on.
    pub node: Option<NodeId>,
    /// A limit, or an outage.
    pub kind: StopKind,
    /// When it last went first as a canary (0: never): the canary of an
    /// outage is the thread probed least recently, so one thread failing on
    /// its own never holds the others' turn back.
    pub last_probed_at: Millis,
    /// The open items it held claims on when it stopped, each with the
    /// claim's epoch: once none of them is its own any longer (closed,
    /// dropped, released, handed on, or claimed again at a newer epoch) and
    /// it holds no other, it has no reason of its own to be resumed.
    pub claims: Vec<(ItemId, u64)>,
    /// The record's last turn of its thread when it stopped (the turn that
    /// stopped, or for a turn refused before it began, the one before it):
    /// a resume finding a newer last turn is stale ([`ResumeEpoch::turn`]).
    pub turn: Option<String>,
    /// Its harness's session holds what the turn was asked, or work of it:
    /// resumed with nothing queued, it is told to carry on, a hidden hub
    /// thread too ([`ResumeEpoch::carry_on`]).
    pub carry_on: bool,
}

impl LimitStopped {
    /// Stopped at a limit at `now`, its limit resetting at `reset_at` where
    /// known.
    pub fn new(now: Millis, reset_at: Option<Millis>, seq: u64, model: Option<String>, node: Option<NodeId>) -> LimitStopped {
        LimitStopped::of_kind(StopKind::Limit, now, reset_at, seq, model, node)
    }

    /// Stopped by a provider-wide outage at `now`: watched for
    /// [`OUTAGE_WATCH_MS`] at least.
    pub fn new_outage(now: Millis, reset_at: Option<Millis>, seq: u64, model: Option<String>, node: Option<NodeId>) -> LimitStopped {
        LimitStopped::of_kind(StopKind::Outage, now, reset_at, seq, model, node)
    }

    /// Stopped at `now` by `kind`.
    pub fn of_kind(kind: StopKind, now: Millis, reset_at: Option<Millis>, seq: u64, model: Option<String>, node: Option<NodeId>) -> LimitStopped {
        let window = match kind {
            StopKind::Limit => STOPPED_WATCH_MS,
            StopKind::Outage => OUTAGE_WATCH_MS,
        };
        let least = now.saturating_add(window);
        let most = now.saturating_add(STOPPED_WATCH_MOST_MS);
        let expires_at = reset_at.map_or(least, |reset| reset.saturating_add(RESET_GRACE_MS).max(least)).min(most);
        LimitStopped { since: now, reset_at, expires_at, seq, model, node, kind, last_probed_at: 0, claims: Vec::new(), turn: None, carry_on: false }
    }

    /// The same stop, with the item claims its thread held then.
    pub fn with_claims(mut self, claims: Vec<(ItemId, u64)>) -> LimitStopped {
        self.claims = claims;
        self
    }

    /// The same stop, with the record's last turn of its thread then.
    pub fn with_turn(mut self, turn: Option<String>) -> LimitStopped {
        self.turn = turn;
        self
    }

    /// The same stop, its harness's session holding the turn's prompt or
    /// work of it (`carry_on`), or not.
    pub fn with_carry_on(mut self, carry_on: bool) -> LimitStopped {
        self.carry_on = carry_on;
        self
    }
}

/// What a recovery resume was scheduled against, checked again when it is
/// due: the thread's last turn end (`seq`, the transcript's `ended_seq`, and
/// `turn`, the record's last turn) and the item claims it held (`claims`,
/// each with its epoch). A newer turn ended since, or every claim settled
/// or handed on with no person waiting, and the resume is stale: it is let
/// go, never run on work that is no longer the thread's.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ResumeEpoch {
    pub seq: u64,
    pub turn: Option<String>,
    pub claims: Vec<(ItemId, u64)>,
    /// Whether the stopped turn's session has something to carry on with
    /// ([`LimitStopped::carry_on`]). Without it, a hidden hub thread whose
    /// queue is empty had its message taken off it unread, and is never
    /// told to carry on blind.
    pub carry_on: bool,
}

/// Which threads a recovery drain wakes first: what a person waits on,
/// then claimed and coordinated work, then background routines and hidden
/// check-ins.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum RecoveryPriority {
    /// Started by a member, on a channel or from a page, or with a
    /// member's or someone outside's message waiting.
    Member,
    /// Holding an open item's claim, or a shown hub, thread or import
    /// thread.
    Claimed,
    /// A routine's run, or a hidden hub check-in, holding no claim.
    Background,
}

/// A thread's place in a recovery drain: by its origin, whether a person's
/// message waits in its queue (`person_queued`), and whether it holds an
/// open item's claim (`holds_claim`).
pub fn recovery_priority(origin: &ThreadOrigin, person_queued: bool, holds_claim: bool) -> RecoveryPriority {
    match origin {
        _ if person_queued => RecoveryPriority::Member,
        ThreadOrigin::Member { .. } | ThreadOrigin::Channel { .. } | ThreadOrigin::Page { .. } => RecoveryPriority::Member,
        _ if holds_claim => RecoveryPriority::Claimed,
        ThreadOrigin::Hub { hidden: false, .. } | ThreadOrigin::Thread { .. } | ThreadOrigin::Import { .. } => RecoveryPriority::Claimed,
        ThreadOrigin::Hub { hidden: true, .. } | ThreadOrigin::Routine { .. } => RecoveryPriority::Background,
    }
}

/// One thread a recovery drain wakes: held (its turn still keeps its room)
/// or stopped, waiting since `since`, at its `attempts`th try.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DrainSlot {
    pub thread: ThreadId,
    pub priority: RecoveryPriority,
    pub held: bool,
    pub since: Millis,
    pub attempts: u32,
}

/// The order a recovery drain wakes `slots` in: by priority, held turns
/// before stopped threads (they keep their room already), the longest
/// waiting first, then by thread, so the same drain always runs the same.
pub fn drain_order(slots: &mut [DrainSlot]) {
    slots.sort_by(|a, b| a.priority.cmp(&b.priority).then_with(|| b.held.cmp(&a.held)).then_with(|| a.since.cmp(&b.since)).then_with(|| a.thread.as_str().cmp(b.thread.as_str())));
}

/// When the thread in `slot` of a recovery drain wakes: `step_ms` after the
/// one before it, never past `max_delay_ms`, plus its own fixed share of
/// `jitter_ms` (for its try, `attempts`). While steps are not yet capped, a
/// share is kept under a step, so a slot never wakes before an earlier one;
/// past the cap the rest wake within their jitter. Nothing paced (both 0):
/// at once.
pub fn drain_delay(slot: usize, thread: &ThreadId, attempts: u32, step_ms: u64, jitter_ms: u64, max_delay_ms: u64) -> std::time::Duration {
    let jitter = if step_ms > 0 { jitter_ms.min(step_ms - 1) } else { jitter_ms };
    let base = u64::try_from(slot).unwrap_or(u64::MAX).saturating_mul(step_ms).min(max_delay_ms);
    let share = if jitter == 0 { 0 } else { crate::runner::spread(thread.as_str(), attempts, jitter).as_millis() as u64 };
    std::time::Duration::from_millis(base.saturating_add(share))
}

/// A recovery drain of `slots`, in order ([`drain_order`]), each with
/// when it wakes ([`drain_delay`]): one alone wakes at once, with no jitter.
pub fn drain_schedule(mut slots: Vec<DrainSlot>, step_ms: u64, jitter_ms: u64, max_delay_ms: u64) -> Vec<(DrainSlot, std::time::Duration)> {
    drain_order(&mut slots);
    let jitter = if slots.len() > 1 { jitter_ms } else { 0 };
    slots
        .into_iter()
        .enumerate()
        .map(|(n, slot)| {
            let after = drain_delay(n, &slot.thread, slot.attempts, step_ms, jitter, max_delay_ms);
            (slot, after)
        })
        .collect()
}

/// The open item claims of `thread` among `items`, each with its epoch.
pub fn open_claims(items: &[pill_proto::Item], thread: &ThreadId) -> Vec<(ItemId, u64)> {
    items
        .iter()
        .filter(|item| item.state == pill_proto::ItemState::Open)
        .filter_map(|item| item.claim.as_ref().filter(|claim| &claim.thread == thread).map(|claim| (item.id.clone(), claim.epoch)))
        .collect()
}

/// When each thread's latest claim on one of `items` ended (its item
/// closed, dropped, released, handed on, reclaimed, or its lease lapsed):
/// a worker whose last claim ended at or after its turn stopped had its
/// work settled while it waited. A thread that never held a claim has none.
pub fn claims_ended_at(items: &[pill_proto::Item]) -> HashMap<ThreadId, Millis> {
    let mut ended: HashMap<ThreadId, Millis> = HashMap::new();
    for past in items.iter().flat_map(|item| item.past_claims.iter()) {
        let at = ended.entry(past.thread.clone()).or_insert(past.ended_at);
        *at = (*at).max(past.ended_at);
    }
    ended
}

/// Whether `thread`, which held `captured` claims when it was parked, still
/// has a claim to run for: one of them open and its own at that epoch, or
/// another open claim of its own. Nothing captured: it was never a claimed
/// worker, and nothing fences it.
pub fn claims_still_held(captured: &[(ItemId, u64)], thread: &ThreadId, items: &[pill_proto::Item]) -> bool {
    if captured.is_empty() {
        return true;
    }
    let held = open_claims(items, thread);
    captured.iter().any(|pair| held.contains(pair)) || held.iter().any(|pair| !captured.contains(pair))
}

/// The one thread run first while recovery is not verified.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Canary {
    pub thread: ThreadId,
    pub since: Millis,
    /// The last piece of the thread when it was sent off: output past it
    /// is the harness answering.
    pub from_seq: u64,
    /// What stopped it, where it was a stopped thread (a held turn: none).
    pub kind: Option<StopKind>,
    /// When it was first stopped, where it was a stopped thread.
    pub first_since: Option<Millis>,
    /// The model it runs on, where known: an outage it got through says
    /// nothing of another model's.
    pub model: Option<String>,
}

/// What an outage canary that did not get through keeps until it is
/// stopped again (at once, or after its turn was held a while): the window
/// it was first stopped in, and its harness's backoff, so a failed probe
/// never slides its watch on nor starts the backoff again.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OutageAnchor {
    pub harness: String,
    pub since: Millis,
    pub expires_at: Millis,
    pub backoff_ms: u64,
    pub next_canary_at: Millis,
    /// Whether the session of the turn the outage first stopped has
    /// something to carry on with ([`LimitStopped::carry_on`]): a probe that
    /// never ran changes nothing of it.
    pub carry_on: bool,
}

/// What the changes a look carries said serves again on a harness (B133):
/// nothing, all of it, or the models named alone (by the names its
/// threads give them).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum BackScope {
    #[default]
    None,
    All,
    Models(BTreeSet<String>),
}

impl BackScope {
    /// `back` as a scope: the whole harness, or nothing.
    pub fn of(back: bool) -> BackScope {
        if back {
            BackScope::All
        } else {
            BackScope::None
        }
    }

    /// Whether anything is said to serve again.
    pub fn is_back(&self) -> bool {
        *self != BackScope::None
    }

    /// This and `other` both said: the whole harness where either says so,
    /// else the models either names.
    pub fn merge(&mut self, other: BackScope) {
        *self = match (std::mem::take(self), other) {
            (BackScope::All, _) | (_, BackScope::All) => BackScope::All,
            (BackScope::None, other) | (other, BackScope::None) => other,
            (BackScope::Models(mut mine), BackScope::Models(theirs)) => {
                mine.extend(theirs);
                BackScope::Models(mine)
            }
        };
    }
}

/// Whether a stopped thread may go first now: any stopped at a limit, and
/// one stopped by an outage unless its node is known and not `reachable`.
fn placeable(stopped: &LimitStopped, reachable: &dyn Fn(&NodeId) -> bool) -> bool {
    stopped.kind == StopKind::Limit || stopped.node.as_ref().is_none_or(reachable)
}

/// A harness's watch.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HarnessLimitWatch {
    /// Raised each time the harness's watch starts: a tick of an earlier
    /// one is let go.
    pub generation: u64,
    pub started_at: Millis,
    /// Held turns waiting on the harness.
    pub held: BTreeSet<ThreadId>,
    /// The model each held turn runs on, where it names one.
    pub held_models: HashMap<ThreadId, String>,
    /// Threads stopped at a limit on the harness.
    pub stopped: HashMap<ThreadId, LimitStopped>,
    pub canary: Option<Canary>,
    /// No canary before this.
    pub next_canary_at: Millis,
    /// The wait after the next canary that hits the limit again.
    pub backoff_ms: u64,
    /// A look asked by a change in the record is on its way: more changes
    /// meanwhile join it rather than ask again.
    pub look_pending: bool,
    /// What the changes it carries said serves again: nothing, the whole
    /// harness, or some of its models alone (B133).
    pub back_pending: BackScope,
    /// When the last look asked by a change ran.
    pub last_event_look: Millis,
    /// The model the broker was last asked a lease for: each look asks for
    /// the next of its threads' models, so every one of them is asked in turn.
    pub probed: Option<String>,
}

impl HarnessLimitWatch {
    fn waiting(&self) -> usize {
        self.held.len() + self.stopped.len()
    }

    /// The earliest known reset of the threads stopped on it.
    pub fn earliest_reset(&self) -> Option<Millis> {
        self.stopped.values().filter_map(|s| s.reset_at).min()
    }

    /// Whether every stopped thread named its reset (an untimed one is
    /// probed on the watcher's cadence).
    pub fn all_timed(&self) -> bool {
        !self.stopped.is_empty() && self.stopped.values().all(|s| s.reset_at.is_some())
    }

    /// The models its waiting threads run on.
    pub fn models(&self) -> BTreeSet<String> {
        self.stopped.values().filter_map(|s| s.model.clone()).chain(self.held_models.values().cloned()).collect()
    }

    /// The model to ask the broker a lease for next: the one after the last
    /// asked, in order, round again past the last; none where no waiting
    /// thread names one.
    pub fn next_probe_model(&mut self) -> Option<String> {
        let models: Vec<String> = self.models().into_iter().collect();
        let next = match &self.probed {
            Some(last) => models.iter().find(|model| *model > last).or(models.first()),
            None => models.first(),
        }
        .cloned();
        self.probed = next.clone();
        next
    }

    /// The model a waiting thread runs on, where known.
    pub fn model_of(&self, thread: &ThreadId) -> Option<&str> {
        self.stopped.get(thread).and_then(|s| s.model.as_deref()).or_else(|| self.held_models.get(thread).map(String::as_str))
    }

    /// The stopped thread that has waited longest, else the held one.
    pub fn oldest(&self) -> Option<ThreadId> {
        self.oldest_on(None)
    }

    /// Whether any thread stopped on it waits out an outage.
    pub fn has_outage(&self) -> bool {
        self.stopped.values().any(|s| s.kind == StopKind::Outage)
    }

    /// [`Self::oldest`] among the threads on `allowed` models alone, where a
    /// set is given (a thread whose model is not known is on any). Among
    /// the stopped, the one probed least recently goes first, then the one
    /// that waited longest: an outage canary that failed goes behind the
    /// others that wait, so one thread failing on its own never starves
    /// them.
    pub fn oldest_on(&self, allowed: Option<&BTreeSet<String>>) -> Option<ThreadId> {
        self.oldest_on_where(allowed, &|_| true)
    }

    /// [`Self::oldest_on`], passing over a thread stopped by an outage
    /// whose node is known and not `reachable`: sent off now, it could only
    /// fail for want of its node, never say whether the outage is over.
    pub fn oldest_on_where(&self, allowed: Option<&BTreeSet<String>>, reachable: &dyn Fn(&NodeId) -> bool) -> Option<ThreadId> {
        let on =
            |model: Option<&str>| allowed.is_none_or(|set| model.is_none_or(|m| set.contains(m)));
        self.stopped
            .iter()
            .filter(|(_, s)| on(s.model.as_deref()) && placeable(s, reachable))
            .min_by(|a, b| {
                a.1.last_probed_at
                    .cmp(&b.1.last_probed_at)
                    .then_with(|| a.1.since.cmp(&b.1.since))
                    .then_with(|| a.0.as_str().cmp(b.0.as_str()))
            })
            .map(|(thread, _)| thread.clone())
            .or_else(|| {
                self.held
                    .iter()
                    .find(|thread| on(self.held_models.get(*thread).map(String::as_str)))
                    .cloned()
            })
    }

    /// Whether any waiting thread runs on a model that is not known.
    pub fn any_model_unknown(&self) -> bool {
        self.stopped.values().any(|s| s.model.is_none())
            || self
                .held
                .iter()
                .any(|thread| !self.held_models.contains_key(thread))
    }
}

/// Whether the watch of a harness began or ended with a change.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Lifecycle {
    /// A watch began: its first tick is to be armed, at this generation.
    Started(u64),
    /// The thread joined a running watch.
    Joined,
    /// The harness's watch ended: nothing waits on it.
    Stopped,
    Unchanged,
}

/// What recovery found: the threads to wake, held and stopped.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct FanOut {
    pub held: Vec<ThreadId>,
    pub stopped: Vec<(ThreadId, LimitStopped)>,
}

/// Why the watch let a stopped thread go without resuming it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LetGoWhy {
    /// Stopped again after [`MOST_AUTO_RESUMES`] automatic resumes with no
    /// run getting through.
    Spent,
    /// Past the window it is watched for ([`LimitStopped::expires_at`]).
    Expired,
    /// Its harness's broker refused its model, or the harness, for good.
    Refused,
}

/// A stopped thread the watch let go without resuming it, with the item
/// claims it held when it stopped ([`LimitWatch::take_let_go`]): nothing
/// runs it again of itself now, so the runner says each item it still
/// holds is stuck, for its project's Hive (and a parent waiting on it) to
/// see at once rather than find a worker gone quiet on a live claim.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LetGo {
    pub thread: ThreadId,
    pub harness: String,
    pub why: LetGoWhy,
    pub kind: StopKind,
    pub model: Option<String>,
    pub claims: Vec<(ItemId, u64)>,
    /// The turn that stopped ([`LimitStopped::turn`]), where known.
    pub turn: Option<String>,
    /// The piece its failed turn ended at ([`LimitStopped::seq`]).
    pub seq: u64,
}

impl LetGo {
    /// Which stop this let go of: the turn that stopped, else the piece it
    /// ended at. The same stop let go twice (its probe parked again, a hub
    /// restarted since) has one key; a worker run again and stopped again
    /// has another, on the same claim epoch too.
    pub fn stop_key(&self) -> String {
        self.turn.clone().unwrap_or_else(|| format!("seq-{}", self.seq))
    }
}

/// Every harness's watch.
#[derive(Debug, Default)]
pub struct LimitWatch {
    pub harnesses: HashMap<String, HarnessLimitWatch>,
    generation: u64,
    /// How often each thread was resumed by the watcher since a person last
    /// acted on it: bounded by [`MOST_AUTO_RESUMES`].
    resumes: HashMap<ThreadId, u32>,
    /// The harnesses whose lease probe is out (one at a time each).
    pub probing: std::collections::HashSet<String>,
    /// Outage canaries sent off, until each is stopped again, gets through
    /// or a person acts ([`OutageAnchor`]).
    anchors: HashMap<ThreadId, OutageAnchor>,
    /// The resume of each stopped thread a drain scheduled, by the end
    /// (`ended_seq`) it resumes from: a second recovery of the same stop
    /// joins it rather than schedule another.
    pending_resumes: HashMap<ThreadId, u64>,
    /// Stopped threads holding item claims let go since the runner last
    /// took them ([`LimitWatch::take_let_go`]).
    let_go: Vec<LetGo>,
}

impl LimitWatch {
    /// Notes `stopped`, of `thread` on `harness`, let go for `why`, where it
    /// held item claims: a thread that held none is nobody's worker.
    fn note_let_go(&mut self, harness: &str, thread: &ThreadId, why: LetGoWhy, stopped: &LimitStopped) {
        if stopped.claims.is_empty() {
            return;
        }
        self.let_go.push(LetGo { thread: thread.clone(), harness: harness_key(harness), why, kind: stopped.kind, model: stopped.model.clone(), claims: stopped.claims.clone(), turn: stopped.turn.clone(), seq: stopped.seq });
    }

    /// Notes `stopped`, of `thread` on `harness`, found past its window
    /// already as the watch is rebuilt after a restart: never watched again,
    /// and let go as one that ran out while it was watched.
    pub fn expired_unwatched(&mut self, harness: &str, thread: &ThreadId, stopped: &LimitStopped) {
        self.note_let_go(harness, thread, LetGoWhy::Expired, stopped);
    }

    /// The stopped threads holding item claims the watch let go without
    /// resuming them since this was last asked, in the order let go.
    pub fn take_let_go(&mut self) -> Vec<LetGo> {
        std::mem::take(&mut self.let_go)
    }

    fn watch_of(&mut self, harness: &str, now: Millis) -> (&mut HarnessLimitWatch, bool) {
        let key = harness_key(harness);
        let fresh = !self.harnesses.contains_key(&key);
        if fresh {
            self.generation += 1;
        }
        let generation = self.generation;
        let watch = self.harnesses.entry(key).or_insert_with(|| HarnessLimitWatch {
            generation,
            started_at: now,
            held: BTreeSet::new(),
            stopped: HashMap::new(),
            canary: None,
            next_canary_at: 0,
            backoff_ms: 0,
            held_models: HashMap::new(),
            look_pending: false,
            back_pending: BackScope::None,
            last_event_look: 0,
            probed: None,
        });
        (watch, fresh)
    }

    /// The harness a thread waits on, where it waits.
    pub fn harness_of(&self, thread: &ThreadId) -> Option<&str> {
        self.harnesses.iter().find(|(_, w)| w.held.contains(thread) || w.stopped.contains_key(thread)).map(|(h, _)| h.as_str())
    }

    /// What stopped `thread`, where it is stopped on a watch (not held, not
    /// a canary out).
    pub fn stop_kind(&self, thread: &ThreadId) -> Option<StopKind> {
        self.harnesses.values().find_map(|w| w.stopped.get(thread).map(|s| s.kind))
    }

    /// Whether `thread` is stopped on a watch, waiting to be resumed by it:
    /// nothing else is to run it meanwhile.
    pub fn is_watching(&self, thread: &ThreadId) -> bool {
        self.stop_kind(thread).is_some()
    }

    /// Whether `thread` waits out an outage on a watch, stopped or sent
    /// off as its canary.
    pub fn is_outage_parked(&self, thread: &ThreadId) -> bool {
        self.stop_kind(thread) == Some(StopKind::Outage)
            || self.harnesses.values().any(|w| w.canary.as_ref().is_some_and(|c| &c.thread == thread && c.kind == Some(StopKind::Outage)))
    }

    /// Whether any thread stopped on `harness` waits out an outage.
    pub fn has_outage(&self, harness: &str) -> bool {
        self.harnesses.get(&harness_key(harness)).is_some_and(HarnessLimitWatch::has_outage)
    }

    /// What an outage canary of `thread` that did not get through keeps,
    /// where it was sent off.
    pub fn anchor_of(&self, thread: &ThreadId) -> Option<&OutageAnchor> {
        self.anchors.get(thread)
    }

    /// A held turn of `thread`, on `model`, waits on `harness`.
    pub fn join_held(&mut self, harness: &str, thread: &ThreadId, model: Option<&str>, now: Millis) -> Lifecycle {
        self.leave_others(harness, thread);
        let (watch, fresh) = self.watch_of(harness, now);
        watch.stopped.remove(thread);
        match model {
            Some(model) => {
                watch.held_models.insert(thread.clone(), model.to_owned());
            }
            None => {
                watch.held_models.remove(thread);
            }
        }
        let added = watch.held.insert(thread.clone());
        match (fresh, added) {
            (true, _) => Lifecycle::Started(watch.generation),
            (false, true) => Lifecycle::Joined,
            (false, false) => Lifecycle::Unchanged,
        }
    }

    /// `thread`'s turn failed for good at a limit on `harness`. Not taken
    /// in (Unchanged) once the watcher resumed it [`MOST_AUTO_RESUMES`]
    /// times since a person last acted on it.
    ///
    /// An outage canary that did not get through, stopped again, keeps the
    /// window it was first stopped in (never slid on by a failed probe) and
    /// is probed last of those that wait; its harness's backoff is kept too,
    /// where its watch ended meanwhile. Past that window it is let go.
    pub fn stop_limited(&mut self, harness: &str, thread: &ThreadId, mut stopped: LimitStopped) -> Lifecycle {
        if self.resumes.get(thread).copied().unwrap_or(0) >= MOST_AUTO_RESUMES {
            // Left for a person: its count stays, so a later stop that no
            // person caused is not taken in again either.
            self.anchors.remove(thread);
            self.note_let_go(harness, thread, LetGoWhy::Spent, &stopped);
            return self.drop_thread(thread);
        }
        let anchor = self.anchors.remove(thread).filter(|_| stopped.kind == StopKind::Outage);
        let now = stopped.since;
        let mut backoff = None;
        if let Some(anchor) = anchor {
            if anchor.expires_at <= now {
                self.note_let_go(harness, thread, LetGoWhy::Expired, &stopped);
                return self.drop_thread(thread);
            }
            stopped.last_probed_at = now;
            stopped.since = anchor.since.min(now);
            stopped.expires_at = anchor.expires_at;
            if anchor.harness == harness_key(harness) {
                backoff = Some((anchor.backoff_ms, anchor.next_canary_at));
            }
        }
        // A newer stop: a resume scheduled for an older end of the thread's
        // is stale, and its timer may never pass [`LimitWatch::resume_due`]
        // to resume (or let go) this live stop. One of this same end stays.
        if self.pending_resumes.get(thread).is_some_and(|seq| *seq != stopped.seq) {
            self.pending_resumes.remove(thread);
        }
        self.leave_others(harness, thread);
        let (watch, fresh) = self.watch_of(harness, now);
        if let Some((backoff_ms, next_canary_at)) = backoff.filter(|_| fresh) {
            watch.backoff_ms = backoff_ms;
            watch.next_canary_at = next_canary_at;
        }
        watch.held.remove(thread);
        watch.held_models.remove(thread);
        let added = watch.stopped.insert(thread.clone(), stopped).is_none();
        match (fresh, added) {
            (true, _) => Lifecycle::Started(watch.generation),
            (false, true) => Lifecycle::Joined,
            (false, false) => Lifecycle::Unchanged,
        }
    }

    fn leave_others(&mut self, harness: &str, thread: &ThreadId) {
        let key = harness_key(harness);
        for (_, watch) in self.harnesses.iter_mut().filter(|(h, _)| **h != key) {
            watch.held.remove(thread);
            watch.held_models.remove(thread);
            watch.stopped.remove(thread);
            if watch.canary.as_ref().is_some_and(|c| &c.thread == thread) {
                watch.canary = None;
            }
        }
    }

    /// A held turn of `thread` is held no longer (run again, failed, or
    /// over). Its watch is left as it is otherwise.
    pub fn release_held(&mut self, thread: &ThreadId) {
        for watch in self.harnesses.values_mut() {
            watch.held.remove(thread);
            watch.held_models.remove(thread);
        }
    }

    /// A person acted on `thread` (a stop, a new message, archived or
    /// removed): it is no longer watched nor resumed, and its count of
    /// resumes starts again. The watch it was in ends where it was the last.
    pub fn forget(&mut self, thread: &ThreadId) -> Lifecycle {
        self.resumes.remove(thread);
        self.anchors.remove(thread);
        self.drop_thread(thread)
    }

    /// A drain resumes `thread` from its end at `seq`: false where a resume
    /// of that same end is scheduled already (nothing more to schedule).
    pub fn resume_pending(&mut self, thread: &ThreadId, seq: u64) -> bool {
        if self.pending_resumes.get(thread) == Some(&seq) {
            return false;
        }
        self.pending_resumes.insert(thread.clone(), seq);
        true
    }

    /// Whether a resume of `thread` from its end at `seq` is scheduled
    /// already: a drain gives it no slot.
    pub fn is_resume_pending_at(&self, thread: &ThreadId, seq: u64) -> bool {
        self.pending_resumes.get(thread) == Some(&seq)
    }

    /// The resume of `thread` from its end at `seq` is due: true where it
    /// is the one scheduled (taken off), false for a duplicate or one let
    /// go since.
    pub fn resume_due(&mut self, thread: &ThreadId, seq: u64) -> bool {
        if self.pending_resumes.get(thread) != Some(&seq) {
            return false;
        }
        self.pending_resumes.remove(thread);
        true
    }

    /// The threads stopped on a watch that held a claim on `item` when
    /// they stopped.
    pub fn stopped_on_item(&self, item: &str) -> Vec<ThreadId> {
        let mut out: Vec<ThreadId> = self
            .harnesses
            .values()
            .flat_map(|watch| watch.stopped.iter())
            .filter(|(_, stopped)| stopped.claims.iter().any(|(id, _)| id.as_str() == item))
            .map(|(thread, _)| thread.clone())
            .collect();
        out.sort_by(|a, b| a.as_str().cmp(b.as_str()));
        out.dedup();
        out
    }

    /// `thread` leaves every watch (it runs again, or is gone), its count of
    /// automatic resumes kept: only a person acting, or a turn that got
    /// through, starts that again. The watch it was in ends where it was the
    /// last.
    pub fn drop_thread(&mut self, thread: &ThreadId) -> Lifecycle {
        // A resume scheduled for it is let go too: it runs, or is gone.
        self.pending_resumes.remove(thread);
        let mut changed = false;
        for watch in self.harnesses.values_mut() {
            changed |= watch.held.remove(thread);
            watch.held_models.remove(thread);
            changed |= watch.stopped.remove(thread).is_some();
            if watch.canary.as_ref().is_some_and(|c| &c.thread == thread) {
                watch.canary = None;
                changed = true;
            }
        }
        if !changed {
            return Lifecycle::Unchanged;
        }
        if self.drop_empty().is_empty() { Lifecycle::Unchanged } else { Lifecycle::Stopped }
    }

    /// A turn of `thread` got through (completed, or ended on anything but
    /// a limit): its count of resumes starts again.
    pub fn got_through(&mut self, thread: &ThreadId) {
        self.resumes.remove(thread);
        self.anchors.remove(thread);
    }

    /// Stopped threads past their watch go; watches with nothing left end.
    /// The harnesses whose watch ended.
    pub fn expire(&mut self, now: Millis) -> Vec<String> {
        // An anchor of a canary out stays: stopped again, it is let go then
        // if past its window ([`Self::stop_limited`]).
        let out: BTreeSet<ThreadId> = self.harnesses.values().filter_map(|w| w.canary.as_ref().map(|c| c.thread.clone())).collect();
        let mut gone = Vec::new();
        let mut let_go = Vec::new();
        for (harness, watch) in self.harnesses.iter_mut() {
            watch.stopped.retain(|thread, stopped| {
                let keep = stopped.expires_at > now;
                if !keep {
                    gone.push(thread.clone());
                    // A canary out runs: its own end says what becomes of it.
                    if !out.contains(thread) {
                        let_go.push((harness.clone(), thread.clone(), stopped.clone()));
                    }
                }
                keep
            });
            if let Some(canary) = &watch.canary {
                if !watch.stopped.contains_key(&canary.thread) && !watch.held.contains(&canary.thread) && now.saturating_sub(canary.since) > STOPPED_WATCH_MS {
                    watch.canary = None;
                }
            }
        }
        for thread in gone {
            self.resumes.remove(&thread);
        }
        for (harness, thread, stopped) in let_go {
            self.note_let_go(&harness, &thread, LetGoWhy::Expired, &stopped);
        }
        self.anchors.retain(|thread, anchor| anchor.expires_at > now || out.contains(thread));
        self.drop_empty()
    }

    /// Watches with nothing waiting end. The harnesses whose watch ended.
    pub fn drop_empty(&mut self) -> Vec<String> {
        let gone: Vec<String> = self.harnesses.iter().filter(|(_, w)| w.waiting() == 0 && w.canary.is_none()).map(|(h, _)| h.clone()).collect();
        for harness in &gone {
            self.harnesses.remove(harness);
        }
        gone
    }

    /// The thread to send first, unverified, on `harness` at `now`: none
    /// while one is out, before the backoff is over, or before the
    /// earliest known reset where every stopped thread named one.
    pub fn canary_due(&self, harness: &str, now: Millis) -> Option<ThreadId> {
        self.canary_due_for(harness, None, now)
    }

    /// [`Self::canary_due`] among the threads on `allowed_models` alone,
    /// where a set is given (and those whose model is not known): a thread
    /// on a model known not to serve is never sent first.
    pub fn canary_due_for(
        &self,
        harness: &str,
        allowed_models: Option<&BTreeSet<String>>,
        now: Millis,
    ) -> Option<ThreadId> {
        self.canary_due_where(harness, allowed_models, now, &|_| true)
    }

    /// [`Self::canary_due_for`], passing over threads stopped by an outage
    /// whose node is known and not `reachable` ([`HarnessLimitWatch::oldest_on_where`]).
    pub fn canary_due_where(
        &self,
        harness: &str,
        allowed_models: Option<&BTreeSet<String>>,
        now: Millis,
        reachable: &dyn Fn(&NodeId) -> bool,
    ) -> Option<ThreadId> {
        let watch = self.harnesses.get(&harness_key(harness))?;
        if watch.canary.is_some() || now < watch.next_canary_at {
            return None;
        }
        if watch.all_timed() && watch.earliest_reset().is_some_and(|reset| now < reset) {
            return None;
        }
        watch.oldest_on_where(allowed_models, reachable)
    }

    /// The thread stopped by an outage to send first on `harness` at `now`,
    /// on `allowed_models` alone where a set is given (and those whose model
    /// is not known): none while a canary is out, before the backoff is
    /// over, or but one past its own known reset. The one probed least
    /// recently goes, then the one that waited longest.
    /// A thread whose node is known and not `reachable` is passed over: none
    /// goes while every one waits on a node that is away.
    pub fn outage_canary_due(&self, harness: &str, allowed_models: Option<&BTreeSet<String>>, now: Millis, reachable: &dyn Fn(&NodeId) -> bool) -> Option<ThreadId> {
        let watch = self.harnesses.get(&harness_key(harness))?;
        if watch.canary.is_some() || now < watch.next_canary_at {
            return None;
        }
        let on = |model: Option<&str>| allowed_models.is_none_or(|set| model.is_none_or(|m| set.contains(m)));
        watch
            .stopped
            .iter()
            .filter(|(_, s)| s.kind == StopKind::Outage && on(s.model.as_deref()) && s.reset_at.is_none_or(|reset| reset <= now) && placeable(s, reachable))
            .min_by(|a, b| a.1.last_probed_at.cmp(&b.1.last_probed_at).then_with(|| a.1.since.cmp(&b.1.since)).then_with(|| a.0.as_str().cmp(b.0.as_str())))
            .map(|(thread, _)| thread.clone())
    }

    /// `thread` goes first on `harness`, from piece `from_seq`: it leaves
    /// the stopped (it runs now) and counts one resume. An outage canary is
    /// a probe, never a resume: an outage of a day probed every five minutes
    /// never uses up its thread's resumes. It keeps the window it was first
    /// stopped in, and the backoff, for when it is stopped again
    /// ([`OutageAnchor`]).
    pub fn canary_sent(&mut self, harness: &str, thread: &ThreadId, now: Millis, from_seq: u64) -> Option<LimitStopped> {
        let key = harness_key(harness);
        let watch = self.harnesses.get_mut(&key)?;
        let stopped = watch.stopped.remove(thread);
        let model = stopped.as_ref().and_then(|s| s.model.clone()).or_else(|| watch.held_models.get(thread).cloned());
        watch.canary = Some(Canary {
            thread: thread.clone(),
            since: now,
            from_seq,
            kind: stopped.as_ref().map(|s| s.kind),
            first_since: stopped.as_ref().map(|s| s.since),
            model,
        });
        match &stopped {
            Some(s) if s.kind == StopKind::Outage => {
                let anchor = OutageAnchor { harness: key, since: s.since, expires_at: s.expires_at, backoff_ms: watch.backoff_ms, next_canary_at: watch.next_canary_at, carry_on: s.carry_on };
                self.anchors.insert(thread.clone(), anchor);
            }
            Some(_) => {
                *self.resumes.entry(thread.clone()).or_default() += 1;
            }
            None => {}
        }
        stopped
    }

    /// The canary of `harness`, where one is out.
    pub fn canary_of(&self, harness: &str) -> Option<&Canary> {
        self.harnesses.get(&harness_key(harness)).and_then(|w| w.canary.as_ref())
    }

    /// The harness `thread` is the canary of.
    pub fn canary_harness(&self, thread: &ThreadId) -> Option<String> {
        self.harnesses.iter().find(|(_, w)| w.canary.as_ref().is_some_and(|c| &c.thread == thread)).map(|(h, _)| h.clone())
    }

    /// The canary of `harness` stopped at the limit again: the next waits
    /// twice as long as this one did (from `every_ms`), never past
    /// [`CANARY_BACKOFF_MOST_MS`].
    pub fn canary_failed(&mut self, harness: &str, now: Millis, every_ms: u64) {
        let key = harness_key(harness);
        let Some(watch) = self.harnesses.get_mut(&key) else { return };
        let canary = watch.canary.take();
        let every = every_ms.max(LEAST_WATCH_MS);
        let wait = if watch.backoff_ms == 0 { every } else { watch.backoff_ms };
        watch.next_canary_at = now.saturating_add(Millis::try_from(wait).unwrap_or(Millis::MAX));
        watch.backoff_ms = wait.saturating_mul(2).min(CANARY_BACKOFF_MOST_MS.max(every));
        // An outage canary keeps this backoff until it is stopped again,
        // whether or not its watch lasts until then.
        if let Some(anchor) = canary.and_then(|c| self.anchors.get_mut(&c.thread)).filter(|anchor| anchor.harness == key) {
            anchor.backoff_ms = watch.backoff_ms;
            anchor.next_canary_at = watch.next_canary_at;
        }
    }

    /// Something changed that may have brought `harness` capacity back (an
    /// account of its models signed in or its limit over, the routing): its
    /// canary backoff starts again.
    pub fn changed(&mut self, harness: &str) {
        let key = harness_key(harness);
        if let Some(watch) = self.harnesses.get_mut(&key) {
            watch.next_canary_at = 0;
            watch.backoff_ms = 0;
        }
        for anchor in self.anchors.values_mut().filter(|anchor| anchor.harness == key) {
            anchor.next_canary_at = 0;
            anchor.backoff_ms = 0;
        }
    }

    /// `harness` has capacity again: every thread waiting on it is to be
    /// woken. The stopped leave the watch (they run now, each counting one
    /// resume); the held stay until their turn runs again. The canary and
    /// backoff start again.
    pub fn recovered(&mut self, harness: &str) -> FanOut {
        self.recovered_on(harness, None)
    }

    /// [`Self::recovered`] for the threads on `model` alone, where one is
    /// named (a lease granted for that model says nothing of the others):
    /// the threads on other models keep waiting, and the backoff is kept.
    ///
    /// Never a thread stopped by an outage: a model up, a lease granted or
    /// pill-router saying a model is available is just as true while the
    /// provider is down for everyone. Those wait for a canary that gets
    /// through ([`Self::canary_succeeded`]), with the canary and its backoff
    /// kept.
    pub fn recovered_on(&mut self, harness: &str, model: Option<&str>) -> FanOut {
        let Some(watch) = self.harnesses.get_mut(&harness_key(harness)) else { return FanOut::default() };
        // A thread whose model is not known is woken with any.
        let on = |m: Option<&str>| model.is_none() || m.is_none() || m == model;
        let wakes = |s: &LimitStopped| s.kind == StopKind::Limit && on(s.model.as_deref());
        let all = watch.stopped.values().all(wakes)
            && watch.held.iter().all(|t| on(watch.held_models.get(t).map(String::as_str)))
            && watch.canary.as_ref().is_none_or(|c| c.kind != Some(StopKind::Outage));
        if all {
            watch.canary = None;
            watch.next_canary_at = 0;
            watch.backoff_ms = 0;
        }
        let held: Vec<ThreadId> = watch.held.iter().filter(|t| on(watch.held_models.get(*t).map(String::as_str))).cloned().collect();
        let picked: Vec<ThreadId> = watch.stopped.iter().filter(|(_, s)| wakes(s)).map(|(t, _)| t.clone()).collect();
        let mut stopped: Vec<(ThreadId, LimitStopped)> = picked.into_iter().filter_map(|t| watch.stopped.remove(&t).map(|s| (t, s))).collect();
        stopped.sort_by(|a, b| a.1.since.cmp(&b.1.since).then_with(|| a.0.as_str().cmp(b.0.as_str())));
        for (thread, _) in &stopped {
            *self.resumes.entry(thread.clone()).or_default() += 1;
        }
        FanOut { held, stopped }
    }

    /// The canary of `harness` got through (B133): the canary and its
    /// backoff start again whatever else, so a thread left waiting never
    /// holds the next canary back. Woken: every thread where `allowed` is
    /// none, else those on a model in `allowed`, and those whose model is
    /// not known where `wake_unknown`; the others keep waiting. The stopped
    /// woken leave the watch, each counting one resume.
    ///
    /// Threads stopped by an outage are woken on the canary's own model
    /// alone (and those whose model is not known), where the canary's model
    /// is known: an overload is often of one model, and a canary that got
    /// through on another says nothing of it. The canary itself got
    /// through: its count of resumes, and what it kept of an outage
    /// ([`OutageAnchor`]), start again.
    pub fn canary_succeeded(
        &mut self,
        harness: &str,
        allowed: Option<&BTreeSet<String>>,
        wake_unknown: bool,
    ) -> FanOut {
        let Some(watch) = self.harnesses.get_mut(&harness_key(harness)) else {
            return FanOut::default();
        };
        let canary = watch.canary.take();
        watch.next_canary_at = 0;
        watch.backoff_ms = 0;
        if let Some(canary) = &canary {
            self.anchors.remove(&canary.thread);
            self.resumes.remove(&canary.thread);
        }
        let canary_model = canary.and_then(|c| c.model);
        let on = |model: Option<&str>| match (allowed, model) {
            (None, _) => true,
            (Some(_), None) => wake_unknown,
            (Some(set), Some(model)) => set.contains(model),
        };
        let outage_on = |model: Option<&str>| match (canary_model.as_deref(), model) {
            (Some(canary), Some(model)) => canary == model,
            _ => true,
        };
        let held: Vec<ThreadId> = watch
            .held
            .iter()
            .filter(|t| on(watch.held_models.get(*t).map(String::as_str)))
            .cloned()
            .collect();
        let picked: Vec<ThreadId> = watch
            .stopped
            .iter()
            .filter(|(_, s)| on(s.model.as_deref()) && (s.kind == StopKind::Limit || outage_on(s.model.as_deref())))
            .map(|(t, _)| t.clone())
            .collect();
        let mut stopped: Vec<(ThreadId, LimitStopped)> = picked
            .into_iter()
            .filter_map(|t| watch.stopped.remove(&t).map(|s| (t, s)))
            .collect();
        stopped.sort_by(|a, b| {
            a.1.since
                .cmp(&b.1.since)
                .then_with(|| a.0.as_str().cmp(b.0.as_str()))
        });
        for (thread, _) in &stopped {
            *self.resumes.entry(thread.clone()).or_default() += 1;
        }
        FanOut { held, stopped }
    }

    /// `harness` can no longer recover by waiting for `model`, or for any
    /// model where none is named (its broker refused for good): the threads
    /// stopped on it (on that model alone, where one is named) are let go;
    /// held turns keep their own waits and fail as they would. A refusal of
    /// one model says nothing of the others: their stopped threads, and the
    /// threads whose model is not known, keep waiting. The canary is called
    /// back where none is named; where one is, only when it is among the
    /// stopped threads let go, or a held turn on that model.
    pub fn give_up_stopped_on(&mut self, harness: &str, model: Option<&str>) -> Vec<ThreadId> {
        let Some(watch) = self.harnesses.get_mut(&harness_key(harness)) else { return Vec::new() };
        let mut gone: Vec<(ThreadId, LimitStopped)> = match model {
            None => {
                watch.canary = None;
                watch.stopped.drain().collect()
            }
            Some(model) => {
                let gone: Vec<ThreadId> = watch.stopped.iter().filter(|(_, s)| s.model.as_deref() == Some(model)).map(|(t, _)| t.clone()).collect();
                let gone: Vec<(ThreadId, LimitStopped)> = gone.into_iter().filter_map(|thread| watch.stopped.remove(&thread).map(|s| (thread, s))).collect();
                if watch.canary.as_ref().is_some_and(|c| gone.iter().any(|(t, _)| *t == c.thread) || watch.held_models.get(&c.thread).map(String::as_str) == Some(model)) {
                    watch.canary = None;
                }
                gone
            }
        };
        gone.sort_by(|a, b| a.0.as_str().cmp(b.0.as_str()));
        for (thread, stopped) in &gone {
            self.note_let_go(harness, thread, LetGoWhy::Refused, stopped);
        }
        gone.into_iter().map(|(thread, _)| thread).collect()
    }

    /// A look at `harness`'s watch is asked by a change in the record at
    /// `now` (`back`: the change says the harness may serve again): at most
    /// one every [`EVENT_LOOK_EVERY_MS`], the changes in between joined into
    /// it, so a burst of reads never turns into a burst of lease probes. The
    /// generation of the look to ask for and how long from now, where one
    /// is to be asked; none where one is on its way already (it carries
    /// `back` too) or the harness has no watch.
    pub fn look_soon(&mut self, harness: &str, back: bool, now: Millis) -> Option<(u64, u64)> {
        self.look_soon_for(harness, BackScope::of(back), now)
    }

    /// [`Self::look_soon`] with what the change says serves again (B133):
    /// the whole harness or some of its models, joined with what the
    /// changes before it said.
    pub fn look_soon_for(
        &mut self,
        harness: &str,
        back: BackScope,
        now: Millis,
    ) -> Option<(u64, u64)> {
        let watch = self.harnesses.get_mut(&harness_key(harness))?;
        watch.back_pending.merge(back);
        if watch.look_pending {
            return None;
        }
        watch.look_pending = true;
        let after = u64::try_from(watch.last_event_look.saturating_add(EVENT_LOOK_EVERY_MS).saturating_sub(now)).unwrap_or(0);
        Some((watch.generation, after))
    }

    /// The look asked by changes runs at `now`: whether any of them said
    /// the harness may serve again. The next such look is asked anew.
    pub fn look_ran(&mut self, harness: &str, now: Millis) -> bool {
        self.look_ran_for(harness, now).is_back()
    }

    /// [`Self::look_ran`]: what the changes it carries said serves again.
    pub fn look_ran_for(&mut self, harness: &str, now: Millis) -> BackScope {
        let Some(watch) = self.harnesses.get_mut(&harness_key(harness)) else {
            return BackScope::None;
        };
        watch.look_pending = false;
        watch.last_event_look = now;
        std::mem::take(&mut watch.back_pending)
    }

    /// How often the watcher has resumed `thread` since a person last
    /// acted on it, or a turn of it got through.
    pub fn resumes_of(&self, thread: &ThreadId) -> u32 {
        self.resumes.get(thread).copied().unwrap_or(0)
    }

    /// The generation `harness`'s watch is at, where it runs.
    pub fn generation(&self, harness: &str) -> Option<u64> {
        self.harnesses.get(&harness_key(harness)).map(|w| w.generation)
    }

    /// Nothing watched, and nothing kept of an outage canary sent off: a
    /// person acting on a thread then has nothing to let go.
    pub fn is_empty(&self) -> bool {
        self.harnesses.is_empty() && self.anchors.is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn thread(n: u8) -> ThreadId {
        ThreadId::parse(&format!("thr_01M9DVWFQ715NE4AX6790NC1T{}", (b'0' + n) as char)).expect("a thread id")
    }

    const MIN: Millis = 60_000;

    /// A drain's resume of a stop is scheduled once: a second recovery of
    /// the same end joins it; only the resume scheduled is due (never a
    /// duplicate, twice); a newer end replaces it; a person acting or the
    /// thread running again lets it go.
    #[test]
    fn a_resume_of_the_same_stop_is_scheduled_once() {
        let mut watch = LimitWatch::default();
        assert!(watch.resume_pending(&thread(1), 7));
        assert!(!watch.resume_pending(&thread(1), 7), "the same end: joined");
        assert!(watch.resume_pending(&thread(2), 7), "another thread's own");
        assert!(!watch.resume_due(&thread(1), 6), "an older end's timer: let go");
        assert!(watch.resume_due(&thread(1), 7));
        assert!(!watch.resume_due(&thread(1), 7), "a duplicate timer: never twice");
        assert!(watch.resume_pending(&thread(1), 7), "due and run: a later recovery may resume it again");
        assert!(watch.resume_pending(&thread(1), 9), "a newer end replaces it");
        assert!(!watch.resume_due(&thread(1), 7), "the older end's timer is stale");
        watch.forget(&thread(1));
        assert!(!watch.resume_due(&thread(1), 9), "a person acted: let go");
        watch.drop_thread(&thread(2));
        assert!(!watch.resume_due(&thread(2), 7), "it runs again: let go");
    }

    /// A newer stop of a thread lets go a resume scheduled for an older end
    /// of its: that timer is never due, so it cannot resume or let go the
    /// live stop. A stop of the same end keeps the resume scheduled.
    #[test]
    fn a_newer_stop_lets_an_older_scheduled_resume_go() {
        let mut watch = LimitWatch::default();
        watch.stop_limited("codex", &thread(1), LimitStopped::new(1, None, 7, None, None));
        assert!(watch.resume_pending(&thread(1), 7));
        watch.stop_limited("codex", &thread(1), LimitStopped::new(2, None, 7, None, None));
        assert!(watch.is_resume_pending_at(&thread(1), 7), "the same end stopped again: still scheduled");
        watch.stop_limited("codex", &thread(1), LimitStopped::new(3, None, 9, None, None));
        assert!(!watch.is_resume_pending_at(&thread(1), 7), "a newer stop: the older resume is let go");
        assert!(!watch.resume_due(&thread(1), 7), "the older end's timer is stale");
        assert!(watch.resume_pending(&thread(1), 9), "the live stop may be resumed afresh");
        assert!(watch.resume_due(&thread(1), 9));
    }

    /// A stop keeps the claims its thread held, by item and epoch; the
    /// threads stopped holding one are found by the item.
    #[test]
    fn a_stop_keeps_its_claims() {
        let item: ItemId = "itm_01JD0000000000000000000001".parse().unwrap();
        let stopped = LimitStopped::new(1, None, 3, None, None);
        assert!(stopped.claims.is_empty());
        let stopped = stopped.with_claims(vec![(item.clone(), 4)]);
        let mut watch = LimitWatch::default();
        watch.stop_limited("codex", &thread(1), stopped);
        watch.stop_limited("claude-code", &thread(2), LimitStopped::new(1, None, 3, None, None).with_claims(vec![(item.clone(), 5)]));
        watch.stop_limited("codex", &thread(3), LimitStopped::new(1, None, 3, None, None));
        assert_eq!(watch.stopped_on_item(item.as_str()), vec![thread(1), thread(2)]);
        assert!(watch.stopped_on_item("itm_01JD0000000000000000000002").is_empty());
    }

    #[test]
    fn harness_keys_are_normalized() {
        assert_eq!(harness_key("Antigravity"), harness_key("antigravity"));
        assert_eq!(harness_key(" claude-code "), harness_key("claude-code"));
        assert_eq!(harness_key("my-custom-acp"), "my-custom-acp");
    }

    #[test]
    fn one_watch_per_harness_however_many_threads_join() {
        let mut watch = LimitWatch::default();
        let started = watch.join_held("antigravity", &thread(1), None, 0);
        assert!(matches!(started, Lifecycle::Started(_)));
        assert_eq!(watch.join_held("Antigravity", &thread(2), None, 1), Lifecycle::Joined);
        assert_eq!(watch.stop_limited("antigravity", &thread(3), LimitStopped::new(2, None, 9, None, None)), Lifecycle::Joined);
        assert_eq!(watch.join_held("antigravity", &thread(2), None, 3), Lifecycle::Unchanged);
        assert_eq!(watch.harnesses.len(), 1);
        // Another harness: its own watch.
        assert!(matches!(watch.join_held("codex", &thread(4), None, 4), Lifecycle::Started(_)));
        assert_eq!(watch.harnesses.len(), 2);
        assert_ne!(watch.generation("codex"), watch.generation("antigravity"));
    }

    #[test]
    fn a_watch_ends_once_nothing_waits_and_starts_again_at_a_new_generation() {
        let mut watch = LimitWatch::default();
        watch.join_held("pi", &thread(1), None, 0);
        let first = watch.generation("pi");
        watch.release_held(&thread(1));
        assert_eq!(watch.drop_empty(), vec!["pi".to_owned()]);
        assert!(watch.is_empty());
        watch.join_held("pi", &thread(1), None, 5);
        assert!(watch.generation("pi") > first);
    }

    #[test]
    fn a_thread_waits_on_one_harness_at_a_time() {
        let mut watch = LimitWatch::default();
        watch.join_held("codex", &thread(1), None, 0);
        watch.stop_limited("claude-code", &thread(1), LimitStopped::new(0, None, 1, None, None));
        assert_eq!(watch.harness_of(&thread(1)), Some("claude-code"));
        assert_eq!(watch.drop_empty(), vec!["codex".to_owned()]);
    }

    #[test]
    fn a_person_acting_clears_the_thread_and_ends_an_empty_watch() {
        let mut watch = LimitWatch::default();
        watch.stop_limited("muse", &thread(1), LimitStopped::new(0, None, 1, None, None));
        watch.stop_limited("muse", &thread(2), LimitStopped::new(0, None, 1, None, None));
        assert_eq!(watch.forget(&thread(1)), Lifecycle::Unchanged);
        assert_eq!(watch.forget(&thread(2)), Lifecycle::Stopped);
        assert!(watch.is_empty());
        assert_eq!(watch.forget(&thread(2)), Lifecycle::Unchanged);
    }

    #[test]
    fn stopped_threads_are_watched_for_a_bounded_time() {
        let stopped = LimitStopped::new(0, None, 1, None, None);
        assert_eq!(stopped.expires_at, STOPPED_WATCH_MS);
        let far = LimitStopped::new(0, Some(3 * 24 * 60 * MIN), 1, None, None);
        assert_eq!(far.expires_at, 3 * 24 * 60 * MIN + RESET_GRACE_MS);
        let absurd = LimitStopped::new(0, Some(Millis::MAX), 1, None, None);
        assert_eq!(absurd.expires_at, STOPPED_WATCH_MOST_MS);
        let mut watch = LimitWatch::default();
        watch.stop_limited("pi", &thread(1), stopped);
        assert!(watch.expire(STOPPED_WATCH_MS - 1).is_empty());
        assert_eq!(watch.expire(STOPPED_WATCH_MS), vec!["pi".to_owned()]);
    }

    #[test]
    fn resumes_are_bounded_until_a_person_acts_or_a_turn_gets_through() {
        let mut watch = LimitWatch::default();
        for _ in 0..MOST_AUTO_RESUMES {
            assert_ne!(watch.stop_limited("codex", &thread(1), LimitStopped::new(0, None, 1, None, None)), Lifecycle::Unchanged);
            assert_eq!(watch.recovered("codex").stopped.len(), 1);
        }
        // Resumed as often as it may be: left for a person.
        watch.stop_limited("codex", &thread(1), LimitStopped::new(0, None, 1, None, None));
        assert!(watch.harness_of(&thread(1)).is_none());
        watch.got_through(&thread(1));
        assert!(matches!(watch.stop_limited("codex", &thread(1), LimitStopped::new(0, None, 1, None, None)), Lifecycle::Started(_) | Lifecycle::Joined));
    }

    #[test]
    fn the_canary_is_the_oldest_and_waits_for_a_known_reset() {
        let mut watch = LimitWatch::default();
        watch.stop_limited("codex", &thread(2), LimitStopped::new(10, Some(100), 1, None, None));
        watch.stop_limited("codex", &thread(1), LimitStopped::new(5, Some(200), 1, None, None));
        assert_eq!(watch.canary_due("codex", 50), None, "before the earliest reset");
        assert_eq!(watch.canary_due("codex", 100), Some(thread(1)), "the oldest first");
        watch.canary_sent("codex", &thread(1), 100, 7);
        assert_eq!(watch.canary_due("codex", 101), None, "one canary at a time");
        assert_eq!(watch.canary_harness(&thread(1)).as_deref(), Some("codex"));
        assert_eq!(watch.canary_of("codex").map(|c| c.from_seq), Some(7));
    }

    /// B133: a canary picked among some models alone never goes on another
    /// model, however long a thread on it waited; a thread whose model is
    /// not known may go.
    #[test]
    fn a_canary_for_some_models_skips_threads_on_the_others() {
        let mut watch = LimitWatch::default();
        watch.stop_limited(
            "claude-code",
            &thread(1),
            LimitStopped::new(0, None, 1, Some("claude-fable-5-2".into()), None),
        );
        watch.stop_limited(
            "claude-code",
            &thread(2),
            LimitStopped::new(5, None, 1, Some("claude-opus-5-5".into()), None),
        );
        let opus: BTreeSet<String> = ["claude-opus-5-5".to_owned()].into();
        assert_eq!(
            watch.canary_due("claude-code", 10),
            Some(thread(1)),
            "any model: the oldest"
        );
        assert_eq!(
            watch.canary_due_for("claude-code", Some(&opus), 10),
            Some(thread(2)),
            "the older Fable thread is skipped"
        );
        // Only Fable threads wait: none.
        watch.forget(&thread(2));
        watch.join_held("claude-code", &thread(3), Some("claude-fable-5-2"), 6);
        assert_eq!(watch.canary_due_for("claude-code", Some(&opus), 10), None);
        // A held thread on an allowed model, and one whose model is not known.
        watch.join_held("claude-code", &thread(4), Some("claude-opus-5-5"), 7);
        assert_eq!(
            watch.canary_due_for("claude-code", Some(&opus), 10),
            Some(thread(4))
        );
        watch.release_held(&thread(4));
        assert!(!watch.harnesses["claude-code"].any_model_unknown());
        watch.stop_limited(
            "claude-code",
            &thread(5),
            LimitStopped::new(8, None, 1, None, None),
        );
        assert!(watch.harnesses["claude-code"].any_model_unknown());
        assert_eq!(
            watch.canary_due_for("claude-code", Some(&opus), 10),
            Some(thread(5))
        );
    }

    /// B133: a canary that got through wakes the threads on the models
    /// allowed alone (and those whose model is not known, where told), and
    /// always clears the canary and its backoff, so the threads left waiting
    /// never hold the next canary back; with no set given, every thread.
    #[test]
    fn a_canary_that_got_through_wakes_the_allowed_and_always_clears_itself() {
        let fable = || Some("claude-fable-5-2".to_owned());
        let opus = || Some("claude-opus-5-5".to_owned());
        let mixed = || {
            let mut watch = LimitWatch::default();
            watch.stop_limited(
                "claude-code",
                &thread(1),
                LimitStopped::new(0, None, 1, fable(), None),
            );
            watch.stop_limited(
                "claude-code",
                &thread(2),
                LimitStopped::new(1, None, 1, opus(), None),
            );
            watch.stop_limited(
                "claude-code",
                &thread(3),
                LimitStopped::new(2, None, 1, None, None),
            );
            watch.join_held("claude-code", &thread(4), Some("claude-fable-5-2"), 3);
            watch.join_held("claude-code", &thread(5), Some("claude-opus-5-5"), 4);
            watch.canary_failed("claude-code", 5, 1_000);
            watch.canary_sent("claude-code", &thread(2), 2_000, 1);
            watch
        };
        let allowed: BTreeSet<String> = ["claude-opus-5-5".to_owned()].into();
        // Opus alone: Opus's threads woken, Fable's and the unknown wait.
        let mut watch = mixed();
        let fan = watch.canary_succeeded("claude-code", Some(&allowed), false);
        assert_eq!(fan.held, vec![thread(5)]);
        assert!(
            fan.stopped.is_empty(),
            "the canary itself left the stopped when sent"
        );
        let w = &watch.harnesses["claude-code"];
        assert_eq!(
            (w.canary.as_ref(), w.next_canary_at, w.backoff_ms),
            (None, 0, 0)
        );
        assert!(w.stopped.contains_key(&thread(1)) && w.stopped.contains_key(&thread(3)));
        assert!(w.held.contains(&thread(4)));
        assert_eq!(watch.resumes_of(&thread(1)), 0);
        // The next canary is due at once, and never on Fable.
        assert_eq!(
            watch.canary_due_for("claude-code", Some(&allowed), 2_001),
            Some(thread(3))
        );
        // The unknown too, where told.
        let mut watch = mixed();
        let fan = watch.canary_succeeded("claude-code", Some(&allowed), true);
        assert_eq!(
            fan.stopped
                .iter()
                .map(|(t, _)| t.clone())
                .collect::<Vec<_>>(),
            vec![thread(3)]
        );
        assert_eq!(watch.resumes_of(&thread(3)), 1);
        // Served by none: nobody woken, the canary cleared all the same.
        let mut watch = mixed();
        let fan = watch.canary_succeeded("claude-code", Some(&BTreeSet::new()), false);
        assert_eq!(fan, FanOut::default());
        assert_eq!(watch.canary_of("claude-code"), None);
        assert_eq!(watch.harnesses["claude-code"].waiting(), 5 - 1);
        // No set: every thread, as `recovered`.
        let mut watch = mixed();
        let fan = watch.canary_succeeded("claude-code", None, false);
        assert_eq!((fan.held.len(), fan.stopped.len()), (2, 2));
        assert_eq!(watch.canary_of("claude-code"), None);
        assert_eq!(
            watch.canary_succeeded("codex", None, true),
            FanOut::default(),
            "no watch"
        );
    }

    /// B133: what serves again is joined across the changes a look carries:
    /// models named add up, and the whole harness takes in any.
    #[test]
    fn what_serves_again_is_joined_across_the_changes_a_look_carries() {
        let named =
            |names: &[&str]| BackScope::Models(names.iter().map(|n| (*n).to_owned()).collect());
        let mut watch = LimitWatch::default();
        watch.stop_limited(
            "claude-code",
            &thread(1),
            LimitStopped::new(0, None, 1, None, None),
        );
        assert!(watch
            .look_soon_for("claude-code", named(&["a"]), 0)
            .is_some());
        assert_eq!(watch.look_soon_for("claude-code", BackScope::None, 1), None);
        assert_eq!(watch.look_soon_for("claude-code", named(&["b"]), 2), None);
        assert_eq!(watch.look_ran_for("claude-code", 3), named(&["a", "b"]));
        assert_eq!(
            watch.look_ran_for("claude-code", 4),
            BackScope::None,
            "carried once"
        );
        watch.look_soon_for("claude-code", named(&["a"]), 10 * EVENT_LOOK_EVERY_MS);
        watch.look_soon("claude-code", true, 10 * EVENT_LOOK_EVERY_MS + 1);
        watch.look_soon_for("claude-code", named(&["b"]), 10 * EVENT_LOOK_EVERY_MS + 2);
        assert_eq!(
            watch.look_ran_for("claude-code", 10 * EVENT_LOOK_EVERY_MS + 3),
            BackScope::All
        );
        assert!(!BackScope::None.is_back() && BackScope::of(true) == BackScope::All);
    }

    #[test]
    fn an_untimed_stop_is_probed_on_the_cadence() {
        let mut watch = LimitWatch::default();
        watch.stop_limited("opencode", &thread(1), LimitStopped::new(0, Some(1_000_000), 1, None, None));
        watch.stop_limited("opencode", &thread(2), LimitStopped::new(1, None, 1, None, None));
        assert_eq!(watch.canary_due("opencode", 2), Some(thread(1)));
    }

    #[test]
    fn a_canary_that_hits_the_limit_again_backs_off_to_five_minutes() {
        let mut watch = LimitWatch::default();
        watch.stop_limited("pi", &thread(1), LimitStopped::new(0, None, 1, None, None));
        watch.stop_limited("pi", &thread(2), LimitStopped::new(0, None, 1, None, None));
        let mut now = 0;
        let mut waits = Vec::new();
        for _ in 0..6 {
            let canary = watch.canary_due("pi", now).expect("a canary");
            watch.canary_sent("pi", &canary, now, 0);
            watch.canary_failed("pi", now, 30_000);
            // It hit the limit again: back among the stopped (its resume
            // count is not what this test is about).
            watch.resumes.clear();
            watch.stop_limited("pi", &canary, LimitStopped::new(now, None, 1, None, None));
            let next = watch.harnesses["pi"].next_canary_at;
            assert_eq!(watch.canary_due("pi", next - 1), None);
            waits.push(next - now);
            now = next;
        }
        assert_eq!(waits, vec![30_000, 60_000, 120_000, 240_000, 300_000, 300_000]);
        // A change worth looking again for starts it over.
        watch.changed("pi");
        assert!(watch.canary_due("pi", now).is_some());
    }

    #[test]
    fn recovery_wakes_every_waiting_thread_once() {
        let mut watch = LimitWatch::default();
        watch.join_held("antigravity", &thread(1), None, 0);
        watch.stop_limited("antigravity", &thread(3), LimitStopped::new(9, None, 4, None, None));
        watch.stop_limited("antigravity", &thread(2), LimitStopped::new(3, None, 2, None, None));
        let fan = watch.recovered("antigravity");
        assert_eq!(fan.held, vec![thread(1)]);
        assert_eq!(fan.stopped.iter().map(|(t, _)| t.clone()).collect::<Vec<_>>(), vec![thread(2), thread(3)], "oldest first");
        // A second recovery wakes nothing stopped twice.
        assert!(watch.recovered("antigravity").stopped.is_empty());
    }

    #[test]
    fn the_resume_cap_holds_until_a_person_acts() {
        let mut watch = LimitWatch::default();
        for _ in 0..MOST_AUTO_RESUMES {
            watch.stop_limited("codex", &thread(1), LimitStopped::new(0, None, 1, None, None));
            watch.recovered("codex");
        }
        // Past the cap, and stopped again and again with nobody acting: out.
        for _ in 0..3 {
            assert_eq!(watch.stop_limited("codex", &thread(1), LimitStopped::new(0, None, 1, None, None)), Lifecycle::Unchanged);
            assert!(watch.harness_of(&thread(1)).is_none());
        }
        // Run again by something else and dropped: still counted.
        watch.drop_thread(&thread(1));
        assert!(watch.harness_of(&thread(1)).is_none());
        watch.stop_limited("codex", &thread(1), LimitStopped::new(0, None, 1, None, None));
        assert!(watch.harness_of(&thread(1)).is_none(), "the cap reset itself");
        // A person acting starts it over.
        watch.forget(&thread(1));
        assert!(matches!(watch.stop_limited("codex", &thread(1), LimitStopped::new(0, None, 1, None, None)), Lifecycle::Started(_) | Lifecycle::Joined));
    }

    #[test]
    fn a_lease_for_one_model_wakes_only_its_threads() {
        let mut watch = LimitWatch::default();
        watch.stop_limited("antigravity", &thread(1), LimitStopped::new(0, None, 1, Some("flash".into()), None));
        watch.stop_limited("antigravity", &thread(2), LimitStopped::new(0, None, 1, Some("pro".into()), None));
        watch.join_held("antigravity", &thread(3), Some("pro"), 0);
        watch.join_held("antigravity", &thread(4), Some("flash"), 0);
        assert_eq!(watch.harnesses["antigravity"].models().into_iter().collect::<Vec<_>>(), vec!["flash".to_owned(), "pro".to_owned()]);
        let fan = watch.recovered_on("antigravity", Some("pro"));
        assert_eq!(fan.held, vec![thread(3)]);
        assert_eq!(fan.stopped.iter().map(|(t, _)| t.clone()).collect::<Vec<_>>(), vec![thread(2)]);
        assert_eq!(watch.harness_of(&thread(1)), Some("antigravity"), "a thread on another model keeps waiting");
        // A thread with no model known is woken with any model.
        watch.stop_limited("antigravity", &thread(5), LimitStopped::new(0, None, 1, None, None));
        let fan = watch.recovered_on("antigravity", Some("flash"));
        assert_eq!(fan.stopped.iter().map(|(t, _)| t.clone()).collect::<Vec<_>>(), vec![thread(1), thread(5)]);
        assert_eq!(watch.harnesses["antigravity"].model_of(&thread(4)), Some("flash"));
    }

    #[test]
    fn every_model_is_probed_in_turn() {
        let mut watch = LimitWatch::default();
        watch.stop_limited("antigravity", &thread(1), LimitStopped::new(0, None, 1, Some("pro".into()), None));
        watch.stop_limited("antigravity", &thread(2), LimitStopped::new(0, None, 1, Some("flash".into()), None));
        watch.stop_limited("antigravity", &thread(3), LimitStopped::new(0, None, 1, None, None));
        let w = watch.harnesses.get_mut("antigravity").unwrap();
        let asked: Vec<Option<String>> = (0..5).map(|_| w.next_probe_model()).collect();
        assert_eq!(asked, ["flash", "pro", "flash", "pro", "flash"].map(|m| Some(m.to_owned())).to_vec());
    }

    #[test]
    fn a_broker_refusing_for_good_lets_the_stopped_go() {
        let mut watch = LimitWatch::default();
        watch.join_held("antigravity", &thread(1), None, 0);
        watch.stop_limited("antigravity", &thread(2), LimitStopped::new(0, None, 1, None, None));
        assert_eq!(watch.give_up_stopped_on("antigravity", None), vec![thread(2)]);
        assert!(watch.drop_empty().is_empty(), "the held turn still waits");
    }

    /// A refusal of the harness (its key, its subscriptions, Google turning
    /// its accounts away) lets every stopped thread on it go, whatever its
    /// model, and the canary with them.
    #[test]
    fn a_harness_wide_refusal_lets_every_stopped_thread_go() {
        let mut watch = LimitWatch::default();
        watch.stop_limited("antigravity", &thread(1), LimitStopped::new(0, None, 1, Some("pro".into()), None));
        watch.stop_limited("antigravity", &thread(2), LimitStopped::new(0, None, 1, Some("flash".into()), None));
        watch.stop_limited("antigravity", &thread(3), LimitStopped::new(0, None, 1, None, None));
        watch.join_held("antigravity", &thread(4), Some("pro"), 0);
        watch.canary_sent("antigravity", &thread(4), 0, 0);
        assert_eq!(watch.give_up_stopped_on("Antigravity", None), vec![thread(1), thread(2), thread(3)]);
        assert!(watch.canary_of("antigravity").is_none());
        assert_eq!(watch.harness_of(&thread(4)), Some("antigravity"), "a held turn keeps its own wait");
        assert!(watch.give_up_stopped_on("codex", None).is_empty(), "no watch, nothing let go");
    }

    /// A refusal of one model (`403 model_not_allowed`) lets go only the
    /// threads stopped on it: the others, and those whose model is not
    /// known, keep waiting, the watch runs on, and a canary on another
    /// model stays out.
    #[test]
    fn a_refusal_of_one_model_lets_only_its_stopped_threads_go() {
        let mut watch = LimitWatch::default();
        watch.stop_limited("antigravity", &thread(1), LimitStopped::new(0, None, 1, Some("pro".into()), None));
        watch.stop_limited("antigravity", &thread(2), LimitStopped::new(0, None, 1, Some("flash".into()), None));
        watch.stop_limited("antigravity", &thread(3), LimitStopped::new(0, None, 1, None, None));
        watch.stop_limited("antigravity", &thread(5), LimitStopped::new(0, None, 1, Some("pro".into()), None));
        watch.join_held("antigravity", &thread(4), Some("flash"), 0);
        watch.canary_sent("antigravity", &thread(4), 0, 0);
        assert_eq!(watch.give_up_stopped_on("antigravity", Some("pro")), vec![thread(1), thread(5)]);
        let w = &watch.harnesses["antigravity"];
        assert_eq!(w.stopped.keys().cloned().collect::<BTreeSet<_>>(), [thread(2), thread(3)].into_iter().collect());
        assert_eq!(w.canary.as_ref().map(|c| c.thread.clone()), Some(thread(4)), "the canary on another model stays out");
        assert!(watch.drop_empty().is_empty(), "the watch runs on for the others");
        // A canary on the refused model is called back with its threads.
        watch.join_held("antigravity", &thread(6), Some("pro"), 0);
        watch.harnesses.get_mut("antigravity").unwrap().canary = Some(Canary { thread: thread(6), since: 0, from_seq: 0, kind: None, first_since: None, model: None });
        assert!(watch.give_up_stopped_on("antigravity", Some("pro")).is_empty());
        assert!(watch.canary_of("antigravity").is_none());
        // A model nobody waits on lets nothing go.
        assert!(watch.give_up_stopped_on("antigravity", Some("opus")).is_empty());
        assert_eq!(watch.harnesses["antigravity"].stopped.len(), 2);
    }

    /// A canary whose turn was cut under it (nobody asking) leaves the
    /// watch with its count of automatic resumes kept; only a person acting
    /// starts that count again.
    #[test]
    fn a_canary_cut_under_it_keeps_its_resume_count() {
        let mut watch = LimitWatch::default();
        watch.stop_limited("pi", &thread(1), LimitStopped::new(0, None, 1, None, None));
        watch.stop_limited("pi", &thread(2), LimitStopped::new(0, None, 1, None, None));
        watch.canary_sent("pi", &thread(1), 0, 0);
        assert_eq!(watch.resumes_of(&thread(1)), 1);
        // Cut: dropped, its count kept.
        assert_eq!(watch.drop_thread(&thread(1)), Lifecycle::Unchanged);
        assert!(watch.canary_of("pi").is_none());
        assert_eq!(watch.resumes_of(&thread(1)), 1);
        // Stopped by a person: forgotten, its count gone.
        watch.stop_limited("pi", &thread(1), LimitStopped::new(1, None, 1, None, None));
        watch.canary_sent("pi", &thread(1), 1, 0);
        assert_eq!(watch.resumes_of(&thread(1)), 2);
        watch.forget(&thread(1));
        assert_eq!(watch.resumes_of(&thread(1)), 0);
    }

    /// Looks asked by changes are at most one every five seconds: a burst
    /// asks one look, any of its changes saying the harness serves again
    /// carries into it, and the next is asked only once it ran, no sooner
    /// than five seconds after it.
    #[test]
    fn looks_asked_by_changes_are_throttled_and_joined() {
        let mut watch = LimitWatch::default();
        assert_eq!(watch.look_soon("pi", true, 0), None, "no watch, no look");
        watch.stop_limited("pi", &thread(1), LimitStopped::new(0, None, 1, None, None));
        let generation = watch.generation("pi").unwrap();
        let now = 10 * EVENT_LOOK_EVERY_MS;
        // The first change asks a look at once.
        assert_eq!(watch.look_soon("pi", false, now), Some((generation, 0)));
        // More while it is on its way join it; one says it serves again.
        assert_eq!(watch.look_soon("pi", true, now + 1), None);
        assert_eq!(watch.look_soon("Pi", false, now + 2), None);
        assert!(watch.harnesses["pi"].back_pending.is_back());
        // It runs, carrying what they said; once only.
        assert!(watch.look_ran("pi", now + 3));
        assert!(!watch.harnesses["pi"].look_pending);
        // The next change within five seconds waits out the rest of them.
        let rest = u64::try_from(EVENT_LOOK_EVERY_MS - 1_000).unwrap();
        assert_eq!(watch.look_soon("pi", false, now + 1_003), Some((generation, rest)));
        assert!(!watch.look_ran("pi", now + EVENT_LOOK_EVERY_MS + 3), "nothing said it serves again");
        // Past five seconds: at once again.
        assert_eq!(watch.look_soon("pi", false, now + 3 * EVENT_LOOK_EVERY_MS), Some((generation, 0)));
        assert!(!watch.look_ran("codex", now), "no watch, nothing carried");
    }

    const HOUR: Millis = 60 * MIN;

    /// A thread stopped by an outage is watched two days at least (never
    /// less than one), a limit's watch as it was.
    #[test]
    fn an_outage_is_watched_for_two_days() {
        let outage = LimitStopped::new_outage(0, None, 1, None, None);
        assert_eq!((outage.kind, outage.expires_at, outage.last_probed_at), (StopKind::Outage, OUTAGE_WATCH_MS, 0));
        const { assert!(OUTAGE_WATCH_MS >= 24 * HOUR && OUTAGE_WATCH_MS <= STOPPED_WATCH_MOST_MS); }
        let limit = LimitStopped::new(0, None, 1, None, None);
        assert_eq!((limit.kind, limit.expires_at), (StopKind::Limit, STOPPED_WATCH_MS));
        assert_eq!(StopKind::default(), StopKind::Limit);
        let mut watch = LimitWatch::default();
        watch.stop_limited("codex", &thread(1), outage);
        assert!(watch.expire(30 * HOUR).is_empty(), "past a limit's day, an outage is still watched");
        assert_eq!(watch.expire(OUTAGE_WATCH_MS), vec!["codex".to_owned()]);
    }

    /// A model up, a lease granted, pill-router saying a model is available:
    /// limits are over, never an outage. Only a canary that got through
    /// wakes a thread stopped by one; the held and limit-stopped threads are
    /// woken as before, and an outage canary out is kept.
    #[test]
    fn recovery_wakes_limits_alone_and_a_canary_wakes_the_outage() {
        let mut watch = LimitWatch::default();
        watch.stop_limited("codex", &thread(1), LimitStopped::new_outage(0, None, 1, None, None));
        watch.stop_limited("codex", &thread(2), LimitStopped::new(1, None, 1, None, None));
        watch.join_held("codex", &thread(3), None, 2);
        watch.stop_limited("codex", &thread(4), LimitStopped::new_outage(3, None, 1, Some("gpt".into()), None));
        let fan = watch.recovered("codex");
        assert_eq!(fan.held, vec![thread(3)]);
        assert_eq!(fan.stopped.iter().map(|(t, _)| t.clone()).collect::<Vec<_>>(), vec![thread(2)]);
        assert_eq!(watch.stop_kind(&thread(1)), Some(StopKind::Outage));
        assert!(watch.is_outage_parked(&thread(4)) && watch.has_outage("Codex"));
        assert!(watch.recovered_on("codex", Some("gpt")).stopped.is_empty(), "a model's recovery wakes no outage");
        // One canary goes, as a probe: no resume counted. The outage's own
        // canary is never a held turn nor a limit's thread.
        watch.stop_limited("codex", &thread(5), LimitStopped::new(0, None, 1, Some("other".into()), None));
        assert_eq!(watch.outage_canary_due("codex", None, 10, &|_| true), Some(thread(1)));
        assert_eq!(watch.outage_canary_due("codex", Some(&["gpt".to_owned()].into()), 10, &|_| true), Some(thread(1)), "a model not known goes with any");
        watch.forget(&thread(5));
        assert_eq!(watch.canary_due("codex", 10), Some(thread(1)));
        assert_eq!(watch.canary_sent("codex", &thread(1), 10, 5).map(|s| s.kind), Some(StopKind::Outage));
        assert_eq!(watch.resumes_of(&thread(1)), 0);
        assert!(watch.is_outage_parked(&thread(1)) && !watch.is_watching(&thread(1)));
        assert_eq!(watch.canary_of("codex").and_then(|c| c.kind), Some(StopKind::Outage));
        assert_eq!(watch.canary_of("codex").and_then(|c| c.first_since), Some(0));
        // A limit's recovery meanwhile keeps the outage canary out.
        watch.stop_limited("codex", &thread(2), LimitStopped::new(11, None, 1, None, None));
        assert_eq!(watch.recovered("codex").stopped.len(), 1);
        assert!(watch.canary_of("codex").is_some(), "the outage canary was called back by a limit's recovery");
        // It got through: the outage's threads follow, each counting a resume.
        let fan = watch.canary_succeeded("codex", None, true);
        assert_eq!(fan.stopped.iter().map(|(t, _)| t.clone()).collect::<Vec<_>>(), vec![thread(4)]);
        assert_eq!(watch.resumes_of(&thread(4)), 1);
        assert!(watch.canary_of("codex").is_none());
    }

    /// Twenty hours of an outage: one canary at a time, never sooner than
    /// its backoff and never more than five minutes apart, in turn across
    /// the threads that wait (one failing on its own never starves the
    /// others), none of it counted as a resume, and each thread's window
    /// kept from when the outage first stopped it.
    #[test]
    fn a_long_outage_is_probed_in_turn_without_using_up_resumes() {
        let mut watch = LimitWatch::default();
        for n in 1..=3u8 {
            watch.stop_limited("claude-code", &thread(n), LimitStopped::new_outage(Millis::from(n), None, 1, None, None));
        }
        let mut now = 10;
        let (mut order, mut waits) = (Vec::new(), Vec::new());
        while now < 20 * HOUR {
            let canary = watch.canary_due("claude-code", now).expect("a canary");
            assert_eq!(watch.canary_due("claude-code", now + 1).as_ref(), Some(&canary), "the due canary moved");
            watch.canary_sent("claude-code", &canary, now, 0).expect("it was stopped");
            assert_eq!(watch.canary_due("claude-code", now), None, "one canary at a time");
            watch.canary_failed("claude-code", now, 30_000);
            assert!(watch.anchor_of(&canary).is_some());
            watch.stop_limited("claude-code", &canary, LimitStopped::new_outage(now, None, 1, None, None));
            assert_eq!(watch.resumes_of(&canary), 0, "a failed probe counted as a resume");
            let next = watch.harnesses["claude-code"].next_canary_at;
            assert_eq!(watch.canary_due("claude-code", next - 1), None);
            order.push(canary);
            waits.push(next - now);
            now = next;
        }
        assert!(order.len() > 200, "{} probes", order.len());
        assert_eq!(&order[..6], &[thread(1), thread(2), thread(3), thread(1), thread(2), thread(3)]);
        assert_eq!(&waits[..6], &[30_000, 60_000, 120_000, 240_000, 300_000, 300_000]);
        assert!(waits.iter().all(|wait| *wait <= CANARY_BACKOFF_MOST_MS as Millis));
        let w = &watch.harnesses["claude-code"];
        for n in 1..=3u8 {
            let s = &w.stopped[&thread(n)];
            assert_eq!((s.since, s.expires_at), (Millis::from(n), Millis::from(n) + OUTAGE_WATCH_MS), "its window slid on");
            assert!(s.last_probed_at > 19 * HOUR);
        }
        assert!(watch.expire(now).is_empty());
    }

    /// An outage canary whose turn is held a while after it failed (its
    /// watch ending meanwhile) is stopped again with its window and the
    /// backoff as they were; past its window it is let go.
    #[test]
    fn a_failed_outage_canary_keeps_its_window_and_backoff() {
        let mut watch = LimitWatch::default();
        watch.stop_limited("pi", &thread(1), LimitStopped::new_outage(0, None, 1, None, None));
        watch.canary_failed("pi", 0, 30_000);
        watch.canary_sent("pi", &thread(1), 30_000, 0);
        watch.canary_failed("pi", 30_000, 30_000);
        assert_eq!(watch.drop_empty(), vec!["pi".to_owned()], "nothing waits while its turn is held");
        watch.stop_limited("pi", &thread(1), LimitStopped::new_outage(60_000, None, 1, None, None));
        let w = &watch.harnesses["pi"];
        assert_eq!((w.next_canary_at, w.backoff_ms), (90_000, 120_000), "the backoff started again");
        let s = &w.stopped[&thread(1)];
        assert_eq!((s.since, s.expires_at, s.last_probed_at), (0, OUTAGE_WATCH_MS, 60_000));
        // A change worth looking again for starts the backoff over.
        watch.canary_sent("pi", &thread(1), 90_000, 0);
        watch.changed("pi");
        assert_eq!(watch.anchor_of(&thread(1)).map(|a| a.backoff_ms), Some(0));
        // Past its window: let go, however it failed.
        watch.canary_failed("pi", 90_000, 30_000);
        watch.stop_limited("pi", &thread(1), LimitStopped::new_outage(OUTAGE_WATCH_MS, None, 1, None, None));
        assert!(watch.harness_of(&thread(1)).is_none());
        // A limit stop after an outage probe takes nothing of it.
        watch.stop_limited("pi", &thread(2), LimitStopped::new_outage(0, None, 1, None, None));
        watch.canary_sent("pi", &thread(2), 10, 0);
        watch.canary_failed("pi", 10, 30_000);
        watch.stop_limited("pi", &thread(2), LimitStopped::new(20, None, 1, None, None));
        let s = &watch.harnesses["pi"].stopped[&thread(2)];
        assert_eq!((s.kind, s.since, s.expires_at), (StopKind::Limit, 20, 20 + STOPPED_WATCH_MS));
        assert!(watch.anchor_of(&thread(2)).is_none());
    }

    /// Once the outage is over, the resumes it wakes count as any: three at
    /// most in a row with nobody acting, the count starting again once a
    /// turn gets through.
    #[test]
    fn resumes_after_an_outage_are_still_bounded() {
        let mut watch = LimitWatch::default();
        for n in 0..MOST_AUTO_RESUMES {
            let at = Millis::from(n) * 100;
            assert_ne!(watch.stop_limited("codex", &thread(1), LimitStopped::new_outage(at, None, 1, None, None)), Lifecycle::Unchanged);
            watch.join_held("codex", &thread(9), None, at);
            watch.canary_sent("codex", &thread(9), at + 1, 0);
            let fan = watch.canary_succeeded("codex", None, true);
            assert_eq!(fan.stopped.len(), 1);
            watch.release_held(&thread(9));
        }
        assert_eq!(watch.resumes_of(&thread(1)), MOST_AUTO_RESUMES);
        watch.stop_limited("codex", &thread(1), LimitStopped::new_outage(1_000, None, 1, None, None));
        assert!(watch.harness_of(&thread(1)).is_none(), "resumed past the cap");
        watch.got_through(&thread(1));
        assert!(matches!(watch.stop_limited("codex", &thread(1), LimitStopped::new_outage(2_000, None, 1, None, None)), Lifecycle::Started(_) | Lifecycle::Joined));
    }

    fn node(n: u8) -> NodeId {
        NodeId::parse(&format!("nod_01M9DVWFQ715NE4AX6790NC1T{}", (b'0' + n) as char)).expect("a node id")
    }

    /// Review 1 P2-4 and G2: a canary that got through on one model wakes
    /// the outage's threads on that model and those whose model is not
    /// known, never another model's (a limit's threads as before); and what
    /// it kept of the outage, and its count of resumes, start again.
    #[test]
    fn a_canary_wakes_the_outage_on_its_own_model_alone_and_starts_itself_again() {
        let model = |m: &str| Some(m.to_owned());
        let mut watch = LimitWatch::default();
        watch.stop_limited("codex", &thread(1), LimitStopped::new_outage(0, None, 1, model("a"), None));
        watch.stop_limited("codex", &thread(2), LimitStopped::new_outage(1, None, 1, model("b"), None));
        watch.stop_limited("codex", &thread(3), LimitStopped::new_outage(2, None, 1, None, None));
        watch.stop_limited("codex", &thread(4), LimitStopped::new(3, None, 1, model("b"), None));
        watch.canary_sent("codex", &thread(1), 10, 0);
        assert_eq!(watch.canary_of("codex").and_then(|c| c.model.clone()), model("a"));
        assert!(watch.anchor_of(&thread(1)).is_some());
        let fan = watch.canary_succeeded("codex", None, true);
        assert_eq!(fan.stopped.iter().map(|(t, _)| t.clone()).collect::<Vec<_>>(), vec![thread(3), thread(4)]);
        assert_eq!(watch.stop_kind(&thread(2)), Some(StopKind::Outage), "another model's outage keeps waiting");
        assert!(watch.anchor_of(&thread(1)).is_none(), "the canary got through: nothing kept of the outage");
        // Answering (got through mid-turn): a canary held for a limit keeps
        // no count either.
        watch.stop_limited("codex", &thread(5), LimitStopped::new(20, None, 1, model("c"), None));
        watch.canary_sent("codex", &thread(5), 21, 0);
        assert_eq!(watch.resumes_of(&thread(5)), 1);
        watch.canary_succeeded("codex", None, true);
        assert_eq!(watch.resumes_of(&thread(5)), 0);
        // A canary whose model is not known wakes every outage thread.
        watch.join_held("codex", &thread(6), None, 30);
        watch.canary_sent("codex", &thread(6), 31, 0);
        let fan = watch.canary_succeeded("codex", None, true);
        assert_eq!(fan.stopped.iter().map(|(t, _)| t.clone()).collect::<Vec<_>>(), vec![thread(2)]);
    }

    /// Review 1 P1-2: a thread stopped by an outage whose node is away never
    /// goes first (it could only fail for want of its node); another on a
    /// node that is there, or on no node known, goes instead; none goes
    /// while every one waits on a node away. A limit's thread goes as before.
    #[test]
    fn an_outage_canary_never_goes_to_a_node_that_is_away() {
        let mut watch = LimitWatch::default();
        watch.stop_limited("pi", &thread(1), LimitStopped::new_outage(0, None, 1, None, Some(node(1))));
        watch.stop_limited("pi", &thread(2), LimitStopped::new_outage(1, None, 1, None, Some(node(2))));
        let away = |n: &NodeId| n != &node(1);
        assert_eq!(watch.outage_canary_due("pi", None, 5, &away), Some(thread(2)));
        assert_eq!(watch.canary_due_where("pi", None, 5, &away), Some(thread(2)));
        assert_eq!(watch.outage_canary_due("pi", None, 5, &|_| true), Some(thread(1)));
        let none = |_: &NodeId| false;
        assert_eq!(watch.outage_canary_due("pi", None, 5, &none), None, "every node away: it waits");
        assert_eq!(watch.canary_due_where("pi", None, 5, &none), None);
        watch.stop_limited("pi", &thread(3), LimitStopped::new_outage(2, None, 1, None, None));
        assert_eq!(watch.outage_canary_due("pi", None, 5, &none), Some(thread(3)), "no node known: any");
        watch.stop_limited("pi", &thread(4), LimitStopped::new(-1, None, 1, None, Some(node(1))));
        assert_eq!(watch.canary_due_where("pi", None, 5, &none), Some(thread(4)), "a limit's thread as before");
    }

    /// Review 1 M1 and M2: what an outage canary kept stays while its canary
    /// is out, however long, and is let go once it is stopped again past its
    /// window; it outlives its watch, so a person acting on its thread still
    /// lets it go.
    #[test]
    fn what_an_outage_canary_kept_counts_and_stays_while_it_is_out() {
        let mut watch = LimitWatch::default();
        watch.stop_limited("pi", &thread(1), LimitStopped::new_outage(0, None, 1, None, None));
        watch.canary_sent("pi", &thread(1), 10, 0);
        watch.expire(OUTAGE_WATCH_MS + 1);
        assert!(watch.anchor_of(&thread(1)).is_some(), "dropped while its canary was out");
        assert!(watch.harnesses.is_empty() && !watch.is_empty(), "an anchor left counts");
        watch.stop_limited("pi", &thread(1), LimitStopped::new_outage(OUTAGE_WATCH_MS + 2, None, 1, None, None));
        assert!(watch.harness_of(&thread(1)).is_none() && watch.anchor_of(&thread(1)).is_none(), "past its window: let go");
        assert!(watch.is_empty());
        // A person acting on a thread whose watch ended lets its anchor go.
        watch.stop_limited("pi", &thread(2), LimitStopped::new_outage(0, None, 1, None, None));
        watch.canary_sent("pi", &thread(2), 10, 0);
        watch.canary_failed("pi", 11, 1_000);
        assert_eq!(watch.drop_empty(), vec!["pi".to_owned()]);
        assert!(!watch.is_empty());
        watch.forget(&thread(2));
        assert!(watch.is_empty());
        // No canary out, past its window: let go.
        watch.stop_limited("pi", &thread(3), LimitStopped::new_outage(0, None, 1, None, None));
        watch.canary_sent("pi", &thread(3), 10, 0);
        watch.canary_failed("pi", 11, 1_000);
        watch.expire(OUTAGE_WATCH_MS + 1);
        assert!(watch.anchor_of(&thread(3)).is_none());
    }

    /// itm_01MABR4W11NXQRZ6VB44594RPA: a worker the watch lets go without
    /// resuming it (its automatic resumes spent, past its window, or its
    /// broker refusing for good) is taken once, with the claims it held
    /// when it stopped, so the runner says its items are stuck; a thread
    /// that held no claim is nobody's worker and is never taken.
    #[test]
    fn a_claimed_worker_let_go_by_its_watch_is_taken_once_with_its_claims() {
        let item: ItemId = "itm_01JD0000000000000000000001".parse().unwrap();
        let other: ItemId = "itm_01JD0000000000000000000002".parse().unwrap();
        let claimed = |since: Millis, claims: &[(ItemId, u64)]| LimitStopped::new(since, None, 1, Some("claude-opus-5-5".into()), None).with_claims(claims.to_vec());
        // Spent: resumed as often as it may be, stopped again.
        let mut watch = LimitWatch::default();
        for _ in 0..MOST_AUTO_RESUMES {
            watch.stop_limited("claude-code", &thread(1), claimed(0, &[(item.clone(), 4)]));
            watch.stop_limited("claude-code", &thread(2), LimitStopped::new(0, None, 1, None, None));
            assert_eq!(watch.recovered("claude-code").stopped.len(), 2);
            assert!(watch.take_let_go().is_empty(), "resumed, never let go");
        }
        watch.stop_limited("claude-code", &thread(1), claimed(0, &[(item.clone(), 4)]));
        watch.stop_limited("claude-code", &thread(2), LimitStopped::new(0, None, 1, None, None));
        assert!(watch.harness_of(&thread(1)).is_none() && watch.harness_of(&thread(2)).is_none(), "both left for a person");
        let gone = watch.take_let_go();
        assert_eq!(gone, vec![LetGo { thread: thread(1), harness: "claude-code".into(), why: LetGoWhy::Spent, kind: StopKind::Limit, model: Some("claude-opus-5-5".into()), claims: vec![(item.clone(), 4)], turn: None, seq: 1 }]);
        assert!(watch.take_let_go().is_empty(), "taken once");

        // Expired: past its window; a canary out is no let-go of the watch's.
        let mut watch = LimitWatch::default();
        watch.stop_limited("codex", &thread(1), claimed(0, &[(item.clone(), 4)]));
        watch.stop_limited("codex", &thread(3), LimitStopped::new_outage(0, None, 1, None, None).with_claims(vec![(other.clone(), 2)]));
        assert!(watch.expire(STOPPED_WATCH_MS - 1).is_empty());
        assert!(watch.take_let_go().is_empty(), "still in its window");
        watch.expire(STOPPED_WATCH_MS);
        let gone = watch.take_let_go();
        assert_eq!(gone.iter().map(|g| (g.thread.clone(), g.why)).collect::<Vec<_>>(), vec![(thread(1), LetGoWhy::Expired)]);
        watch.canary_sent("codex", &thread(3), OUTAGE_WATCH_MS - 1, 0);
        watch.expire(OUTAGE_WATCH_MS);
        assert!(watch.take_let_go().is_empty(), "its canary is out: its own end decides");
        // That canary stopped again past its window: let go then.
        watch.canary_failed("codex", OUTAGE_WATCH_MS, 30_000);
        watch.stop_limited("codex", &thread(3), LimitStopped::new_outage(OUTAGE_WATCH_MS, None, 1, None, None).with_claims(vec![(other.clone(), 2)]));
        let gone = watch.take_let_go();
        assert_eq!(gone.iter().map(|g| (g.thread.clone(), g.why, g.kind)).collect::<Vec<_>>(), vec![(thread(3), LetGoWhy::Expired, StopKind::Outage)]);

        // Refused: only the threads its broker's refusal lets go.
        let mut watch = LimitWatch::default();
        watch.stop_limited("codex", &thread(1), claimed(0, &[(item.clone(), 4)]));
        watch.stop_limited("codex", &thread(2), LimitStopped::new(0, None, 1, Some("gpt-6".into()), None).with_claims(vec![(other.clone(), 1)]));
        assert_eq!(watch.give_up_stopped_on("codex", Some("claude-opus-5-5")), vec![thread(1)]);
        let gone = watch.take_let_go();
        assert_eq!(gone.iter().map(|g| (g.thread.clone(), g.why)).collect::<Vec<_>>(), vec![(thread(1), LetGoWhy::Refused)]);
        assert_eq!(watch.give_up_stopped_on("codex", None), vec![thread(2)]);
        assert_eq!(watch.take_let_go().iter().map(|g| g.claims.clone()).collect::<Vec<_>>(), vec![vec![(other.clone(), 1)]]);
    }

    /// Review 1 P2: a let-go is told apart by its stop, never by its claim
    /// alone: the same turn let go again for another reason (its resumes
    /// spent, then past its window as a restarted hub finds it) has one key,
    /// a later turn on the same claim epoch another; with no turn known, the
    /// piece it ended at says which.
    #[test]
    fn a_let_go_is_keyed_by_the_stop_it_let_go_of() {
        let item: ItemId = "itm_01JD0000000000000000000001".parse().unwrap();
        let stopped = |seq: u64, turn: Option<&str>| LimitStopped::new(0, None, seq, None, None).with_claims(vec![(item.clone(), 4)]).with_turn(turn.map(str::to_owned));
        let mut watch = LimitWatch::default();
        for _ in 0..MOST_AUTO_RESUMES {
            watch.stop_limited("codex", &thread(1), stopped(1, Some("trn_0")));
            watch.recovered("codex");
        }
        watch.stop_limited("codex", &thread(1), stopped(7, Some("trn_1")));
        watch.expired_unwatched("codex", &thread(1), &stopped(0, Some("trn_1")));
        watch.stop_limited("codex", &thread(1), stopped(9, Some("trn_2")));
        watch.stop_limited("codex", &thread(1), stopped(11, None));
        let gone = watch.take_let_go();
        assert_eq!(gone.iter().map(|g| g.why).collect::<Vec<_>>(), vec![LetGoWhy::Spent, LetGoWhy::Expired, LetGoWhy::Spent, LetGoWhy::Spent]);
        assert_eq!(gone.iter().map(LetGo::stop_key).collect::<Vec<_>>(), vec!["trn_1", "trn_1", "trn_2", "seq-11"]);
        assert!(gone.iter().all(|g| g.claims == vec![(item.clone(), 4)]), "one claim epoch throughout");
        watch.expired_unwatched("codex", &thread(2), &LimitStopped::new(0, None, 1, None, None));
        assert!(watch.take_let_go().is_empty(), "held no claim: nobody's worker");
    }

    /// Whether a stopped turn's session has something to carry on with goes
    /// with it: to the canary sent first and the drain that follows, and,
    /// for an outage, onto what its canary keeps while it is out, through a
    /// failed probe and a change that starts the backoff over, so a probe
    /// that never ran is stopped again with it.
    #[test]
    fn what_a_stop_can_carry_on_with_goes_with_its_resume_and_its_probe() {
        for carry_on in [true, false] {
            let mut watch = LimitWatch::default();
            watch.stop_limited("codex", &thread(1), LimitStopped::new(0, None, 1, None, None).with_carry_on(carry_on));
            watch.stop_limited("codex", &thread(2), LimitStopped::new(1, None, 1, None, None).with_carry_on(!carry_on));
            assert_eq!(watch.canary_sent("codex", &thread(1), 10, 0).map(|s| s.carry_on), Some(carry_on));
            assert_eq!(watch.canary_succeeded("codex", None, true).stopped.iter().map(|(_, s)| s.carry_on).collect::<Vec<_>>(), vec![!carry_on]);

            watch.stop_limited("pi", &thread(3), LimitStopped::new_outage(0, None, 1, None, None).with_carry_on(carry_on));
            for probe in 1..=2 {
                assert_eq!(watch.canary_sent("pi", &thread(3), probe * 100, 0).map(|s| s.carry_on), Some(carry_on));
                watch.changed("pi");
                watch.canary_failed("pi", probe * 100 + 1, 30_000);
                let kept = watch.anchor_of(&thread(3)).expect("kept while its probe is out").carry_on;
                assert_eq!(kept, carry_on, "probe {probe}");
                // As `Runner::repark_outage_probe` stops it again.
                watch.stop_limited("pi", &thread(3), LimitStopped::new_outage(probe * 100 + 2, None, 0, None, None).with_carry_on(kept));
            }
        }
        assert!(!LimitStopped::new(0, None, 1, None, None).carry_on && !ResumeEpoch::default().carry_on, "nothing, unless said");
    }
}
