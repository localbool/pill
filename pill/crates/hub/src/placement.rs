//! Where and when a sandbox job runs: the hub's placement-aware scheduler.
//!
//! A sandbox job asks for a provider once it is checked, and waits queued
//! until one has room. Admission is placement: whenever a job asks, a job
//! lets its provider go, a cooldown ends or the limits change, the waiting
//! jobs are walked in a fair order and each is started on the first of its
//! providers that may take it now. Nothing waits behind a job it does not
//! compete with: a job pinned to a provider looks at that provider alone.
//!
//! - **Caps.** Each provider runs at most its own `max_jobs`, and the
//!   workspace at most `at_once` across every provider (its own setting,
//!   else the hub's `PILL_HUB_SANDBOX_JOBS`, else the heavy-job providers'
//!   `max_jobs` together, at least 16; unlimited while one of them is).
//!   Either may be set unlimited: no cap of Pill's, so only the provider
//!   saying it is out of capacity (its cooldown), its breaker, its budgets
//!   and its overflow policy hold it back. A number is held to 1 to
//!   [`pill_proto::places::SANDBOX_JOBS_MOST`]. Both are read from the
//!   record as it is now, so a change applies without a restart.
//! - **Follow-ups.** A job run in a sandbox kept already
//!   ([`Ask::existing_sandbox`]) makes none: it takes no slot of its
//!   provider's nor of the workspace's, and waits for no cooldown (what is
//!   out of capacity is making sandboxes). Its sandbox alone holds it back,
//!   running at most [`Pace::followup_at_once`] of them at once. It counts
//!   as running, and its minutes are counted, as any other job's.
//! - **Primary before overflow.** Whenever jobs compete for the same slots
//!   at once (the workspace's cap is tight, or a provider has fewer free
//!   slots than jobs that may take them), a job that would run on its first
//!   provider (or one pinned, or failing over) is started before one that
//!   would overflow onto a provider behind it.
//! - **Fairness.** Jobs are taken round-robin by project (a thread's own
//!   when it has none): each project's oldest waiting job first, oldest
//!   project first, then each one's second, and so on. Within its project,
//!   a job's place only improves as it waits; a project served less
//!   recently still goes ahead of another's later jobs, and overflow work
//!   waits behind primary, pinned and failover work until a slot is free
//!   for it or its own first provider opens up. A follow-up takes no slot,
//!   so it never costs its project a turn at one: follow-ups take turns
//!   among those of their own sandbox alone.
//! - **Overflow.** A provider behind a full one takes the job by its own
//!   policy: `when_full` at once, `after_wait` once the job has waited its
//!   `overflow_wait_s`, `never` not at all. A provider out of capacity (it
//!   said so) cools down for a short while, and jobs go past it at once. A
//!   job it turned away waits for one after it that may take the job, even
//!   past the cooldown, and asks it again only while none after it may: a
//!   job in line for one ahead of it still goes past to it.
//!   A provider whose minute budget is spent takes no more overflow.
//! - **Failover.** A provider that fails is passed over for the next with no
//!   policy to wait on. After [`Pace::breaker_after`] failures in a row it is
//!   skipped for [`Pace::breaker_open`] and the member is told: a broken
//!   plugin is said aloud, never hidden behind a paid fallback. A sandbox
//!   made for a job that dies before its command's start is asked counts
//!   against its provider; a job whose command ran there (it exited, or was
//!   stopped or out of time after it started while its looks answered)
//!   clears its count and closes its breaker, unless the provider failed a
//!   job since this one was given it. A start never confirmed, a halt while
//!   its looks were failing (or before any answered), or a command lost
//!   once it ran, does neither.
//!
//! Counts, times and provider names alone are said (and to a follow-up, the
//! sandbox it named); never whose a job is.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use pill_proto::places::{JobCap, OverflowPolicy, ProviderJobLimits, SandboxJobLimits};
use pill_proto::sandbox_jobs::PlacementReason;
use pill_proto::{Millis, SandboxProviderId, Workspace};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot, watch, Notify};
use tokio::time::Instant;

/// How many follow-up jobs one kept sandbox runs at once: enough for one
/// that serves in the foreground and a few that look at it.
pub const DEFAULT_FOLLOWUP_AT_ONCE: usize = 4;

/// How the scheduler is paced.
#[derive(Clone, Debug)]
pub struct Pace {
    /// How long a provider that said it is out of capacity is passed over.
    pub cooldown: Duration,
    /// How many failures in a row open a provider's breaker.
    pub breaker_after: u32,
    /// How long a provider whose breaker opened is passed over.
    pub breaker_open: Duration,
    /// The longest a job whose every provider is out of capacity keeps
    /// asking again before it fails.
    pub requeue_most: Duration,
    /// How often limits are read again and budgets counted while any job
    /// waits or runs.
    pub tick: Duration,
    /// How often the minutes used are written to disk while jobs run.
    pub save_every: Duration,
    /// How many jobs run at once in one sandbox kept already
    /// ([`Ask::existing_sandbox`]), at least 1.
    pub followup_at_once: usize,
}

impl Default for Pace {
    fn default() -> Pace {
        Pace {
            cooldown: Duration::from_secs(20),
            breaker_after: 3,
            breaker_open: Duration::from_secs(5 * 60),
            requeue_most: Duration::from_secs(30 * 60),
            tick: Duration::from_secs(1),
            save_every: Duration::from_secs(60),
            followup_at_once: DEFAULT_FOLLOWUP_AT_ONCE,
        }
    }
}

/// The hub's own sandbox jobs at once (`PILL_HUB_SANDBOX_JOBS`), when it
/// says one: a number, held to 1 to 64; anything else (or nothing) is None,
/// and the workspace's providers set it ([`Scheduler::new_with_override`]).
pub fn hub_jobs_at_once_env(said: Option<&str>) -> Option<usize> {
    let most = pill_proto::places::HUB_ENV_JOBS_MOST as usize;
    said.and_then(|n| n.trim().parse::<usize>().ok()).map(|n| n.clamp(1, most))
}

/// How the workspace's sandbox jobs at once is set when the record sets
/// none (`PILL_HUB_SANDBOX_JOBS`): a number, held to 1 to 64; anything else
/// (or nothing) is the default.
pub fn hub_jobs_at_once(said: Option<&str>) -> usize {
    hub_jobs_at_once_env(said).unwrap_or(pill_proto::places::WORKSPACE_JOBS_DEFAULT as usize)
}

/// A cap held as a count ([`usize::MAX`]: unlimited) as Settings, a
/// digest and a waiting job's line say it.
fn cap_of(n: usize) -> JobCap {
    if n == usize::MAX {
        JobCap::Unlimited
    } else {
        JobCap::Count(u32::try_from(n).unwrap_or(u32::MAX))
    }
}

fn cap_out<S: serde::Serializer>(n: &usize, s: S) -> Result<S::Ok, S::Error> {
    cap_of(*n).serialize(s)
}

/// Why a job passed a provider over.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Out {
    /// It said it is out of capacity: overflow goes past it until then (its
    /// cooldown's end), and it may be tried again after, once none behind
    /// it may take the job.
    Full(Instant),
    /// It failed, or could not be run: failover goes past it for good.
    Failed,
    /// It was lately seen paused by its operator: failover goes past it
    /// until then (when that sighting is let go), and it may be tried
    /// again after, or sooner once every other could not take the job.
    Paused(Instant),
}

impl Out {
    pub fn is_failed(&self) -> bool {
        matches!(self, Out::Failed)
    }

    pub fn is_paused(&self) -> bool {
        matches!(self, Out::Paused(_))
    }
}

/// Whether a job passes a provider over now, by why it passed it over
/// before: for good once it failed, while it cools down once it was full,
/// while it is taken as paused once it was seen paused.
pub fn is_excluded(out: Option<&Out>, now: Instant) -> bool {
    match out {
        Some(Out::Failed) => true,
        Some(Out::Full(until) | Out::Paused(until)) => *until > now,
        None => false,
    }
}

/// A job picked from the line: its provider, why there and its permit's
/// number; or why it never gets one.
type Picked = Result<(SandboxProviderId, PlacementReason, u64), String>;

/// What a job pinned to its provider (it named it, or a sandbox of it) is
/// told while it waits: it never overflows elsewhere.
pub const PINNED_WAITS: &str = "pinned there, so it never moves to another provider";

/// What a waiting job is given now.
enum Pick {
    /// That provider, for that reason.
    Now(SandboxProviderId, PlacementReason),
    /// Nothing yet.
    Wait,
    /// Nothing ever, and why.
    Never(String),
}

/// What a dry run of a job's ask says now ([`Scheduler::probe`]): the
/// provider it may go to has room for it (that one), it would wait, or it
/// never gets one, and why. The workspace's own cap (`at_once`) is left
/// out: it holds every job alike, so it never decides which job's folder is
/// packed first. A wait for overflow (`after_wait`) is taken as not yet
/// over: the job's wait for a provider starts again once its folder is
/// read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Probe {
    Now(SandboxProviderId),
    Wait,
    Never(String),
}

/// Why a waiting job gets no provider.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum NoGrant {
    /// The scheduler is gone (the hub runs no sandbox jobs any more).
    Gone,
    /// It can never be given one, and why.
    Refused(String),
}

/// What a job asks for.
#[derive(Clone, Debug)]
pub struct Ask {
    /// Who it is fair among: its project, else its thread.
    pub group: String,
    /// The providers it may run on, in order.
    pub candidates: Vec<SandboxProviderId>,
    /// It named its provider or its sandbox: it waits for that one alone.
    pub pinned: bool,
    /// False: it never overflows past a full provider.
    pub overflow: bool,
    /// The providers it already passed over, and why.
    pub out: HashMap<SandboxProviderId, Out>,
    /// When it first asked: its wait for `after_wait` and its place in line.
    pub since: Instant,
    /// Not before then (it asks again after every provider was full).
    pub not_before: Option<Instant>,
    /// The shape of sandbox it asks for (`image`, `size`, `vcpu`, `ram_gb`,
    /// `gpu`), canonical, when it is not the provider's default: a provider
    /// out of capacity for that shape cools down for it alone
    /// ([`Scheduler::capacity_exhausted_for`]). None: the default shape.
    pub capacity_key: Option<String>,
    /// Its folder was packed and read already, under one of the hub's
    /// upload turns (`crate::jobs`' spool gate): pinned too, it never makes
    /// others take a turn ([`Scheduler::queued_providers`]).
    pub spooled: bool,
    /// The sandbox kept already that it runs in, by its provider's id for
    /// it: none is made for it, so only that sandbox's own follow-ups at
    /// once hold it back ([`Pace::followup_at_once`]). None: a fresh one.
    pub existing_sandbox: Option<String>,
}

impl Ask {
    /// The kept sandbox it waits for alone, and at which provider (a job
    /// naming a sandbox has one); None for one a sandbox is made for.
    fn kept(&self) -> Option<(Option<&SandboxProviderId>, &str)> {
        self.existing_sandbox.as_deref().map(|sandbox| (self.candidates.first(), sandbox))
    }
}

/// How many jobs are on their way into each kept sandbox
/// ([`Ask::existing_sandbox`]), by its provider and its id there.
pub type FollowupsOnTheirWay = HashMap<(SandboxProviderId, String), usize>;

/// A provider given to a job, and its room there until it is let go.
pub struct Grant {
    pub provider: SandboxProviderId,
    pub reason: PlacementReason,
    pub permit: Permit,
    /// When it was given: a failure of the provider since then is newer
    /// than this job's own success there ([`Scheduler::succeeded_since`]).
    pub at: Instant,
}

/// A job's room on a provider: let go, and its minutes counted, however the
/// job ends (it is dropped with it).
pub struct Permit {
    scheduler: Weak<Scheduler>,
    number: u64,
}

impl Grant {
    /// Lets the provider go for a job nothing ran for there (it was turned
    /// away, or ended first): none of its minutes are kept, and its group's
    /// place in the fair order is as if it had never been given it.
    pub fn discard_unstarted(mut self) {
        // Taken, so the permit's own drop lets nothing go again.
        if let Some(scheduler) = std::mem::take(&mut self.permit.scheduler).upgrade() {
            scheduler.let_go(self.permit.number, false);
        }
    }
}

impl Drop for Permit {
    fn drop(&mut self) {
        if let Some(scheduler) = self.scheduler.upgrade() {
            scheduler.let_go(self.number, true);
        }
    }
}

/// What a waiting job is sent: a provider, or why it never gets one.
type Answer = Result<Grant, String>;

/// A job waiting for a provider. Dropped, it leaves the line, and lets go
/// one it was given and never took ([`Grant::discard_unstarted`]).
pub struct Waiting {
    scheduler: Arc<Scheduler>,
    ticket: u64,
    rx: oneshot::Receiver<Answer>,
    /// An answer read and not yet taken.
    said: Option<Answer>,
}

impl Waiting {
    pub fn ticket(&self) -> u64 {
        self.ticket
    }

    fn peek(&mut self) {
        if self.said.is_none() {
            self.said = self.rx.try_recv().ok();
        }
    }

    /// The provider given, if one was already.
    pub fn try_take(&mut self) -> Option<Grant> {
        self.peek();
        match self.said.take() {
            Some(Ok(grant)) => Some(grant),
            other => {
                self.said = other;
                None
            }
        }
    }

    /// Why it was refused, if it was already.
    pub fn refused(&mut self) -> Option<String> {
        self.peek();
        match &self.said {
            Some(Err(why)) => Some(why.clone()),
            _ => None,
        }
    }

    /// Waits until a provider is given, left here to take
    /// ([`Waiting::try_take`]); or why none ever will be.
    pub async fn ready(&mut self) -> Result<(), NoGrant> {
        if self.said.is_none() {
            self.said = Some((&mut self.rx).await.map_err(|_| NoGrant::Gone)?);
        }
        match &self.said {
            Some(Err(why)) => Err(NoGrant::Refused(why.clone())),
            _ => Ok(()),
        }
    }

    /// The provider given, once one is; or why none ever will be.
    pub async fn granted(&mut self) -> Result<Grant, NoGrant> {
        self.ready().await?;
        self.try_take().ok_or(NoGrant::Gone)
    }
}

impl Drop for Waiting {
    fn drop(&mut self) {
        // One given and never taken: nothing ran for it. Closed first, so
        // one given from here on goes back the same way ([`Scheduler::pump`]).
        self.rx.close();
        if let Some(grant) = self.try_take() {
            grant.discard_unstarted();
        }
        self.scheduler.leave(self.ticket);
    }
}

/// What the hub tells the member: a key (posted once) and words.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Notice {
    pub key: String,
    pub text: String,
}

/// One provider's sandbox job queue, as a check-in's digest says it.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ProviderQueue {
    pub id: SandboxProviderId,
    pub name: String,
    pub running: usize,
    /// [`usize::MAX`]: unlimited (said as `"unlimited"`).
    #[serde(serialize_with = "cap_out")]
    pub max: usize,
    pub queued: usize,
    pub longest_wait_s: u64,
    pub cooling_s: Option<u64>,
    pub skipped_after_failures: bool,
    pub over_budget: bool,
    /// Of `queued`, those pinned to it (named its provider or sandbox):
    /// they wait for it alone, never overflowing elsewhere.
    #[serde(default)]
    pub pinned_queued: usize,
    /// Jobs pinned to it waiting for it to have room before their folder
    /// is packed (the hub's upload spool turns): never in `queued`.
    #[serde(default)]
    pub spool_waiting: usize,
    /// Threads' own sandboxes live there (being made, running or waking),
    /// never in `running`: a provider that takes no heavy jobs may still
    /// be full of them. Seen alone, never a gate on a wake.
    #[serde(default)]
    pub thread_vms: usize,
    /// Threads' own sandboxes asleep there.
    #[serde(default)]
    pub threads_sleeping: usize,
}

/// The sandbox job queue in all and on each provider: live, never
/// written to the record ([`Scheduler::digest_summary`]).
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct QueueDigest {
    pub running: usize,
    /// [`usize::MAX`]: unlimited (said as `"unlimited"`).
    #[serde(serialize_with = "cap_out")]
    pub max: usize,
    pub queued: usize,
    /// Of those queued, how many a provider has room for now and only the
    /// workspace's cap (`at_once`) holds back.
    pub cap_blocked: usize,
    pub longest_wait_s: u64,
    pub providers: Vec<ProviderQueue>,
    /// Jobs waiting for one of the hub's upload spool turns, before their
    /// folder is packed (`crate::jobs`' spool gate): never in `queued`.
    #[serde(default)]
    pub spool_waiting: usize,
    /// Jobs holding an upload spool turn while their folder is packed and
    /// read onto the hub.
    #[serde(default)]
    pub spool_packing: usize,
    /// How long the longest of `spool_waiting` has waited.
    #[serde(default)]
    pub spool_longest_wait_s: u64,
    /// Threads' own sandboxes live at every provider
    /// ([`ProviderQueue::thread_vms`]): never in `running`.
    #[serde(default)]
    pub thread_vms: usize,
    /// Threads' own sandboxes asleep at every provider.
    #[serde(default)]
    pub threads_sleeping: usize,
}

impl QueueDigest {
    /// One line: `Sandbox queue: total R/M (Q queued, longest wait Ws) —
    /// Provider R/M (Q queued), ...`, each provider's trouble said after it;
    /// `, C held by workspace cap` after the queued only when some are;
    /// a provider's `, P pinned` right after its queued only when some are;
    /// a provider's `, S spool-queued` last in its parentheses (after its
    /// queued and their longest wait) only when some are;
    /// ` · spool P packing, S queued, longest Ls` before the providers only
    /// while jobs pack or wait for an upload spool turn;
    /// ` · thread VMs L live, A asleep` after it (and the same last in a
    /// provider's segment, after its trouble) only while threads have
    /// sandboxes.
    pub fn line(&self) -> String {
        let held = if self.cap_blocked > 0 { format!(", {} held by workspace cap", self.cap_blocked) } else { String::new() };
        let mut line = format!("Sandbox queue: total {}/{} ({} queued{held}, longest wait {}s)", self.running, cap_of(self.max).words(), self.queued, self.longest_wait_s);
        if self.spool_waiting > 0 || self.spool_packing > 0 {
            line.push_str(&format!(" · spool {} packing, {} queued", self.spool_packing, self.spool_waiting));
            if self.spool_waiting > 0 {
                line.push_str(&format!(", longest {}s", self.spool_longest_wait_s));
            }
        }
        line.push_str(&thread_vms_said(self.thread_vms, self.threads_sleeping));
        let providers: Vec<String> = self
            .providers
            .iter()
            .map(|p| {
                let mut said = format!("{} {}/{} ({} queued", p.name, p.running, cap_of(p.max).words(), p.queued);
                if p.pinned_queued > 0 {
                    said.push_str(&format!(", {} pinned", p.pinned_queued));
                }
                if p.queued > 0 {
                    said.push_str(&format!(", longest wait {}s", p.longest_wait_s));
                }
                if p.spool_waiting > 0 {
                    said.push_str(&format!(", {} spool-queued", p.spool_waiting));
                }
                said.push(')');
                if let Some(cooling) = p.cooling_s {
                    said.push_str(&format!(" out of capacity for {cooling}s"));
                }
                if p.skipped_after_failures {
                    said.push_str(" skipped after failures");
                }
                if p.over_budget {
                    said.push_str(" over its minute budget");
                }
                // Its trouble said with its jobs; its threads' sandboxes after.
                said.push_str(&thread_vms_said(p.thread_vms, p.threads_sleeping));
                said
            })
            .collect();
        if !providers.is_empty() {
            line.push_str(" — ");
            line.push_str(&providers.join(", "));
        }
        line
    }
}

/// ` · thread VMs L live, A asleep`, or nothing while there are none.
fn thread_vms_said(live: usize, sleeping: usize) -> String {
    if live == 0 && sleeping == 0 {
        return String::new();
    }
    format!(" · thread VMs {live} live, {sleeping} asleep")
}

impl QueueDigest {
    /// Puts threads' own sandboxes beside the jobs: on each provider it
    /// names, and in all (those at a provider it does not name too).
    pub fn with_thread_vms<'a>(mut self, counts: impl IntoIterator<Item = (&'a SandboxProviderId, usize, usize)>) -> QueueDigest {
        for (id, live, sleeping) in counts {
            if let Some(p) = self.providers.iter_mut().find(|p| &p.id == id) {
                p.thread_vms = live;
                p.threads_sleeping = sleeping;
            }
            self.thread_vms = self.thread_vms.saturating_add(live);
            self.threads_sleeping = self.threads_sleeping.saturating_add(sleeping);
        }
        self
    }
}

/// Puts threads' own sandboxes beside the sandbox jobs `places.list` says
/// (`sandbox_jobs`, [`Scheduler::status`]), as [`QueueDigest::with_thread_vms`]
/// does for its line: on each provider it names, `thread_vms` (live: being
/// made, running or waking), `threads_sleeping`, and `in_use` (jobs placed
/// there now, `running`, plus its threads' live sandboxes; never its jobs'
/// `max`). `in_use` is an approximation: a job's kept sandbox between runs
/// is not counted. In all, the same counts (those at a provider it does not
/// name too). A provider full of threads' sandboxes so reads full, never
/// `0/60` as if it were idle or down. Nothing else is changed; a status
/// that is not an object is left as it is.
pub fn with_thread_vms_status<'a>(status: &mut Value, counts: impl IntoIterator<Item = (&'a SandboxProviderId, usize, usize)>) {
    let Some(all) = status.as_object_mut() else { return };
    let counts: Vec<_> = counts.into_iter().collect();
    if let Some(providers) = all.get_mut("providers").and_then(Value::as_array_mut) {
        for provider in providers.iter_mut().filter_map(Value::as_object_mut) {
            let id = provider.get("id").and_then(Value::as_str);
            let (live, sleeping) = counts.iter().find(|(p, _, _)| Some(p.as_str()) == id).map(|&(_, l, s)| (l, s)).unwrap_or_default();
            let running = provider.get("running").and_then(Value::as_u64).unwrap_or(0);
            provider.insert("thread_vms".into(), Value::from(live));
            provider.insert("threads_sleeping".into(), Value::from(sleeping));
            provider.insert("in_use".into(), Value::from(running.saturating_add(live as u64)));
        }
    }
    let (live, sleeping) = counts.iter().fold((0usize, 0usize), |(l, s), &(_, cl, cs)| (l.saturating_add(cl), s.saturating_add(cs)));
    all.insert("thread_vms".into(), Value::from(live));
    all.insert("threads_sleeping".into(), Value::from(sleeping));
}

/// A provider as the scheduler knows it.
#[derive(Clone, Debug)]
struct Known {
    name: String,
    limits: ProviderJobLimits,
    /// It takes heavy jobs (`use_for_heavy_jobs`): its `max_jobs` counts
    /// toward the workspace's default cap.
    heavy: bool,
}

struct Entry {
    ticket: u64,
    ask: Ask,
    tx: oneshot::Sender<Answer>,
}

struct Held {
    provider: SandboxProviderId,
    group: String,
    since: Instant,
    counted_to: Instant,
    /// Of the minutes used today and this month, those it was counted for
    /// (in seconds): given back should nothing run for it.
    day_s: f64,
    month_s: f64,
    /// Its group's [`State::served`] before it was given the provider, and
    /// as that set it (0: it never did, a job reattached or a follow-up).
    prev_served: Option<u64>,
    served_stamp: u64,
    /// The kept sandbox it runs in ([`Ask::existing_sandbox`]): it holds
    /// that one's room, never a slot of the provider's or the workspace's.
    existing_sandbox: Option<String>,
}

impl Held {
    fn new(provider: SandboxProviderId, group: String, now: Instant, prev_served: Option<u64>, served_stamp: u64, existing_sandbox: Option<String>) -> Held {
        Held { provider, group, since: now, counted_to: now, day_s: 0.0, month_s: 0.0, prev_served, served_stamp, existing_sandbox }
    }
}

/// Minutes used, by provider id, in the period they were used in.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
struct Used {
    day: String,
    month: String,
    #[serde(default)]
    day_s: HashMap<String, f64>,
    #[serde(default)]
    month_s: HashMap<String, f64>,
    /// The budget notices posted this period: `<provider>:<d|m>:<percent>`.
    #[serde(default)]
    warned: HashSet<String>,
}

#[derive(Default)]
struct State {
    /// The workspace was read at least once: its time zone is known, so the
    /// day and month minutes are counted in may roll over.
    configured: bool,
    /// The workspace's revision last taken up: an older one is not.
    workspace_rev: u64,
    at_once: usize,
    /// The workspace set its own `at_once`.
    at_once_set: bool,
    /// Its `at_once` when it sets none: the hub's own, else the heavy-job
    /// providers' `max_jobs` together (at least 16; [`usize::MAX`],
    /// unlimited, while one of them is).
    default_at_once: usize,
    /// The heavy-job providers' `max_jobs` together ([`usize::MAX`] with
    /// one unlimited).
    heavy_cap: usize,
    /// Every provider, in the workspace's order.
    order: Vec<SandboxProviderId>,
    providers: HashMap<SandboxProviderId, Known>,
    timezone: String,
    queue: Vec<Entry>,
    /// The waiting jobs said to run next (`queue.run_next`), by ticket,
    /// each with when it was said (a count): served ahead of every other
    /// waiting job, the latest said first, as the record's queue serves
    /// an entry run next. Let go with its ticket.
    first: HashMap<u64, u64>,
    /// The count `first` is stamped with.
    firsts: u64,
    held: HashMap<u64, Held>,
    next: u64,
    /// Provider-wide cooldowns: out of capacity for a default-shape job.
    cooling: HashMap<SandboxProviderId, Instant>,
    /// Cooldowns for one shape alone (an [`Ask::capacity_key`]), by
    /// provider: never the provider's own, nor said as its.
    shape_cooling: HashMap<SandboxProviderId, HashMap<String, Instant>>,
    failures: HashMap<SandboxProviderId, u32>,
    /// When each provider last failed a job.
    last_failed: HashMap<SandboxProviderId, Instant>,
    open_until: HashMap<SandboxProviderId, Instant>,
    /// When each group was last given a slot, by a count of those given
    /// (never by its follow-ups, which take none).
    served: HashMap<String, u64>,
    grants: u64,
    used: Used,
    dirty: bool,
}

pub struct Scheduler {
    state: Mutex<State>,
    wake: Notify,
    /// Counted up whenever what [`Scheduler::probe`] says may have changed
    /// (a provider let go or given, its cooldown or breaker, the limits):
    /// what jobs waiting before their folder is packed wake on.
    changes: watch::Sender<u64>,
    pace: Pace,
    /// The workspace's sandbox jobs at once when it sets none, as the hub
    /// says it (`PILL_HUB_SANDBOX_JOBS`); None: its providers set it.
    hub_at_once_override: Option<usize>,
    notices: mpsc::UnboundedSender<Notice>,
    /// Where the minutes used are kept across restarts.
    used_file: Option<PathBuf>,
    /// One write of the minutes at a time, the newest last.
    saving: Mutex<u64>,
    me: Weak<Scheduler>,
}

/// A wall-clock time's day and month in a time zone (UTC when it is not
/// one): `2026-12-10` and `2026-12`.
fn periods(at: Millis, timezone: &str) -> (String, String) {
    let tz: chrono_tz::Tz = timezone.parse().unwrap_or(chrono_tz::UTC);
    let when = chrono::DateTime::from_timestamp_millis(at).unwrap_or_default().with_timezone(&tz);
    (when.format("%Y-%m-%d").to_string(), when.format("%Y-%m").to_string())
}

impl Scheduler {
    /// A scheduler whose workspace runs `hub_at_once` sandbox jobs at once
    /// when it sets none, the notices it posts, and where it keeps minutes
    /// used.
    pub fn new(hub_at_once: usize, pace: Pace, used_file: Option<PathBuf>) -> (Arc<Scheduler>, mpsc::UnboundedReceiver<Notice>) {
        Self::new_with_override(Some(hub_at_once), pace, used_file)
    }

    /// A scheduler as [`Scheduler::new`]; with no `hub_at_once_override`, a
    /// workspace that sets no `at_once` runs as many at once as its
    /// heavy-job providers' `max_jobs` together (at least 16; unlimited
    /// while one of them is).
    pub fn new_with_override(hub_at_once_override: Option<usize>, pace: Pace, used_file: Option<PathBuf>) -> (Arc<Scheduler>, mpsc::UnboundedReceiver<Notice>) {
        let (tx, rx) = mpsc::unbounded_channel();
        let used: Used = used_file.as_ref().and_then(|f| std::fs::read(f).ok()).and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        let most = pill_proto::places::SANDBOX_JOBS_MOST as usize;
        let hub_at_once_override = hub_at_once_override.map(|n| n.clamp(1, most));
        let default_at_once = hub_at_once_override.unwrap_or(pill_proto::places::WORKSPACE_JOBS_DEFAULT as usize).clamp(1, most);
        let state = State { at_once: default_at_once, default_at_once, timezone: "UTC".into(), used, ..State::default() };
        let scheduler = Arc::new_cyclic(|me| Scheduler { state: Mutex::new(state), wake: Notify::new(), changes: watch::Sender::new(0), pace, hub_at_once_override, notices: tx, used_file, saving: Mutex::new(0), me: me.clone() });
        (scheduler, rx)
    }

    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn pace(&self) -> &Pace {
        &self.pace
    }

    /// Wakes whoever watches [`Scheduler::changes`].
    fn changed(&self) {
        self.changes.send_modify(|n| *n = n.wrapping_add(1));
    }

    /// Told whenever what [`Scheduler::probe`] says may have changed: a
    /// provider let go or given, out of capacity, failing or cleared, or
    /// the limits taken up again; and when a job joins the line to wait for
    /// a provider none there waits for yet ([`Scheduler::queued_providers`]).
    /// Times alone ([`Scheduler::next_wake_for`]) are never told.
    pub fn changes(&self) -> watch::Receiver<u64> {
        self.changes.subscribe()
    }

    /// A dry run of `ask` now, as [`Scheduler::pump`] would place it with
    /// the workspace's cap left out ([`Probe`]): nothing is queued or
    /// changed.
    pub fn probe(&self, ask: &Ask) -> Probe {
        self.probe_with_extra(ask, &HashMap::new())
    }

    /// [`Scheduler::probe`] as if each provider in `extra` ran that many
    /// more jobs (those already on their way to it, not yet given it).
    pub fn probe_with_extra(&self, ask: &Ask, extra: &HashMap<SandboxProviderId, usize>) -> Probe {
        self.probe_with_bound(ask, extra, &FollowupsOnTheirWay::new())
    }

    /// [`Scheduler::probe_with_extra`], and as if each kept sandbox in
    /// `followups` ran that many more. `extra` counts toward a provider's
    /// slots alone, `followups` toward each sandbox's own room alone.
    pub fn probe_with_bound(&self, ask: &Ask, extra: &HashMap<SandboxProviderId, usize>, followups: &FollowupsOnTheirWay) -> Probe {
        let st = self.state();
        match self.choose_in(&st, ask, Instant::now(), extra, followups, false) {
            Pick::Now(provider, _) => Probe::Now(provider),
            Pick::Wait => Probe::Wait,
            Pick::Never(why) => Probe::Never(why),
        }
    }

    /// [`Scheduler::probe_with_bound`], and, for an unpinned job that would
    /// wait, the providers it may take once they have room
    /// ([`Self::reach`]); none for any other. Both as of one moment.
    pub fn probe_and_may_take(&self, ask: &Ask, extra: &HashMap<SandboxProviderId, usize>, followups: &FollowupsOnTheirWay) -> (Probe, Vec<SandboxProviderId>) {
        let now = Instant::now();
        let st = self.state();
        match self.choose_in(&st, ask, now, extra, followups, false) {
            Pick::Now(provider, _) => (Probe::Now(provider), Vec::new()),
            Pick::Wait if ask.pinned => (Probe::Wait, Vec::new()),
            Pick::Wait => (Probe::Wait, Self::reach(&st, ask, now)),
            Pick::Never(why) => (Probe::Never(why), Vec::new()),
        }
    }

    /// The providers some job waiting in line may take a slot of before a
    /// job still to pack its folder ([`Self::waits_for`]): one freed goes
    /// to the line ([`Scheduler::let_go`]) before anyone is told of it.
    ///
    /// Said rather too often than too seldom: also of a job that may not
    /// take the next slot yet, as it asks again only later (`not_before`),
    /// passed the provider over as full for now, or waits for its breaker
    /// to close. Nobody is told as such a time passes
    /// ([`Scheduler::changes`]), so leaving those out could miss it.
    pub fn queued_providers(&self) -> HashSet<SandboxProviderId> {
        let now = Instant::now();
        let st = self.state();
        st.queue.iter().flat_map(|e| self.waits_for(&st, &e.ask, now)).collect()
    }

    /// The providers `ask`, waiting in line, counts for in
    /// [`Scheduler::queued_providers`]: those it may take ([`Self::reach`]),
    /// but one with room for it already (only the workspace's cap holds it,
    /// or it is being given its slot right now). None for a pinned job that
    /// had its upload turn: were it counted, each would bring the next one
    /// pinned there a turn, and they alone could hold every turn. None for
    /// one run in a kept sandbox: it takes none of its provider's slots.
    fn waits_for(&self, st: &State, ask: &Ask, now: Instant) -> Vec<SandboxProviderId> {
        if ask.existing_sandbox.is_some() || (ask.pinned && ask.spooled) {
            return Vec::new();
        }
        let mut on = Self::reach(st, ask, now);
        if let Pick::Now(provider, _) = self.choose(st, ask, now) {
            on.retain(|id| *id != provider);
        }
        on
    }

    /// Whether the job waiting as `ticket` counts for a provider that none
    /// waiting before it does ([`Scheduler::queued_providers`]). Only those
    /// before it are looked at: of two joining at once the first always
    /// says so, never each leaving it to the other.
    fn waits_for_more(&self, ticket: u64) -> bool {
        let now = Instant::now();
        let st = self.state();
        let Some(entry) = st.queue.iter().find(|e| e.ticket == ticket) else { return false };
        let mut more = self.waits_for(&st, &entry.ask, now);
        for e in st.queue.iter().filter(|e| e.ticket < ticket) {
            if more.is_empty() {
                break;
            }
            let on = self.waits_for(&st, &e.ask, now);
            more.retain(|id| !on.contains(id));
        }
        !more.is_empty()
    }

    /// How many heavy-job providers the scheduler knows now.
    pub fn provider_count(&self) -> usize {
        self.state().providers.values().filter(|k| k.heavy).count()
    }

    /// The next time what [`Scheduler::probe`] says of `ask` may change on
    /// its own, with nothing told ([`Scheduler::changes`]): a cooldown of
    /// one of its providers ending (or a breaker, unless it is pinned: a
    /// pinned job looks past breakers; neither for a job run in a kept
    /// sandbox), one it passed over as full cooling down, or when it may
    /// ask again. A wait for overflow never is (a dry run takes it as not
    /// yet over). None when nothing is due.
    pub fn next_wake_for(&self, ask: &Ask) -> Option<Instant> {
        let now = Instant::now();
        let st = self.state();
        let mut at: Option<Instant> = None;
        let mut sooner = |when: Instant| {
            if when > now && at.is_none_or(|at| when < at) {
                at = Some(when);
            }
        };
        ask.not_before.into_iter().for_each(&mut sooner);
        for id in &ask.candidates {
            if ask.existing_sandbox.is_none() {
                st.cooling.get(id).into_iter().chain(shape_cooling_until(&st, id, ask.capacity_key.as_deref())).chain(st.open_until.get(id).filter(|_| !ask.pinned)).for_each(|w| sooner(*w));
            }
            if let Some(Out::Full(until) | Out::Paused(until)) = ask.out.get(id) {
                sooner(*until);
            }
        }
        at
    }

    /// Takes up the workspace's providers and limits as the record has them
    /// now, and starts what may start under them. None (it could not be
    /// read) keeps what was taken up last; a workspace older than that (a
    /// job's own earlier read) is not taken up either.
    pub fn configure(&self, workspace: Option<&Workspace>) {
        if let Some(w) = workspace {
            if self.take_up(&w.sandbox_providers.iter().map(|p| (p.id.clone(), p.name.clone(), p.use_for_heavy_jobs)).collect::<Vec<_>>(), &w.sandbox_jobs, &w.timezone, w.rev.0) {
                self.changed();
            }
        }
        self.pump(Instant::now());
    }

    /// Whether a workspace newer than the one taken up last (or the first)
    /// was taken up.
    fn take_up(&self, providers: &[(SandboxProviderId, String, bool)], limits: &SandboxJobLimits, timezone: &str, rev: u64) -> bool {
        {
            let mut st = self.state();
            if st.configured && rev < st.workspace_rev {
                return false;
            }
            let newer = !st.configured || rev > st.workspace_rev;
            let most = pill_proto::places::SANDBOX_JOBS_MOST as usize;
            st.configured = true;
            st.workspace_rev = rev;
            st.order = providers.iter().map(|(id, ..)| id.clone()).collect();
            st.providers = providers.iter().map(|(id, name, heavy)| (id.clone(), Known { name: name.clone(), limits: limits.of(id), heavy: *heavy })).collect();
            st.heavy_cap = st.providers.values().filter(|k| k.heavy).fold(0usize, |sum, k| sum.saturating_add(k.limits.max_jobs().as_usize()));
            st.default_at_once = match self.hub_at_once_override {
                // Held to its bounds when the scheduler was made.
                Some(n) => n,
                // A heavy-job provider set unlimited is never held back by
                // a default: the workspace follows it, unlimited too.
                None if st.heavy_cap == usize::MAX => usize::MAX,
                None => st.heavy_cap.max(pill_proto::places::WORKSPACE_JOBS_DEFAULT as usize).clamp(1, most),
            };
            st.at_once_set = limits.at_once.is_some();
            st.at_once = match limits.at_once {
                Some(JobCap::Unlimited) => usize::MAX,
                Some(JobCap::Count(n)) => (n as usize).clamp(1, most),
                None => st.default_at_once,
            };
            st.timezone = timezone.to_owned();
            newer
        }
    }

    /// A job asks for a provider: given one at once when one has room, else
    /// it waits in line.
    pub fn ask(&self, ask: Ask) -> Waiting {
        let (tx, rx) = oneshot::channel();
        let ticket = {
            let mut st = self.state();
            let ticket = st.next;
            st.next += 1;
            st.queue.push(Entry { ticket, ask, tx });
            ticket
        };
        self.pump(Instant::now());
        // It waits, for a provider none waited for: jobs pinned there that
        // are still to pack their folders look again. Another after the same
        // one changes nothing for them, so a burst wakes them once.
        if self.waits_for_more(ticket) {
            self.changed();
        }
        // The run loop keeps time for it from now on: its wait for overflow,
        // a cooldown's end, the limits read again.
        self.wake.notify_one();
        let scheduler = self.me.upgrade().expect("the scheduler is held while it is asked");
        Waiting { scheduler, ticket, rx, said: None }
    }

    /// A waiting job is said to run next: from now on it goes ahead of
    /// every other waiting job (the latest said first) for the next room
    /// it may take. It still waits for room as any other job does: on its
    /// providers' caps and the workspace's, never past them. False: the
    /// ticket waits no more (it was given a provider, refused, or left).
    pub fn run_next(&self, ticket: u64) -> bool {
        {
            let mut st = self.state();
            if !st.queue.iter().any(|e| e.ticket == ticket) {
                return false;
            }
            st.firsts += 1;
            let said = st.firsts;
            st.first.insert(ticket, said);
        }
        self.pump(Instant::now());
        self.wake.notify_one();
        true
    }

    fn leave(&self, ticket: u64) {
        let gone = {
            let mut st = self.state();
            st.first.remove(&ticket);
            let before = st.queue.len();
            st.queue.retain(|e| e.ticket != ticket);
            st.queue.len() != before
        };
        if gone {
            // A job that left may have held others back from a fair turn.
            self.wake.notify_one();
        }
    }

    /// A job already running on `provider` when the hub started again
    /// (reattached to its sandbox): counted as holding its room there at
    /// once, never queued behind a job waiting, nor held to a cap (it runs
    /// whatever the caps say now), so what runs and how many minutes it
    /// uses stay true. Its room is let go as any other's, with its grant.
    /// `existing_sandbox`: the kept sandbox it was run in, whose room it
    /// holds rather than a slot ([`Ask::existing_sandbox`]).
    pub fn attach(&self, provider: SandboxProviderId, group: String, existing_sandbox: Option<String>) -> Grant {
        let now = Instant::now();
        let number = {
            let mut st = self.state();
            let number = st.next;
            st.next += 1;
            st.held.insert(number, Held::new(provider.clone(), group, now, None, 0, existing_sandbox));
            number
        };
        self.changed();
        Grant { provider, reason: PlacementReason::Pinned, permit: Permit { scheduler: self.me.clone(), number }, at: now }
    }

    /// A job lets its provider go: one that `ran` with its minutes counted,
    /// one nothing ran for as if it was never given it
    /// ([`Grant::discard_unstarted`]).
    fn let_go(&self, number: u64, ran: bool) {
        let now = Instant::now();
        let notices = {
            let mut st = self.state();
            if !ran {
                Self::forget_unstarted(&mut st, number);
            }
            let notices = self.count(&mut st, now, crate::now_ms());
            if ran {
                st.held.remove(&number);
            }
            notices
        };
        self.post(notices);
        self.save();
        self.pump(now);
        // Its provider has room again (unless a waiting job took it).
        self.changed();
    }

    /// Takes back what giving a job its provider counted: its minutes so
    /// far (each tick counts them), and its group's turn, unless that was
    /// served again since (then the later one goes back to before this).
    fn forget_unstarted(st: &mut State, number: u64) {
        let Some(gone) = st.held.remove(&number) else { return };
        let State { held, used, served, dirty, .. } = &mut *st;
        for (used, counted) in [(&mut used.day_s, gone.day_s), (&mut used.month_s, gone.month_s)] {
            if let Some(secs) = used.get_mut(gone.provider.as_str()).filter(|_| counted > 0.0) {
                *secs = (*secs - counted).max(0.0);
                *dirty = true;
            }
        }
        for later in held.values_mut().filter(|h| h.group == gone.group && h.prev_served == Some(gone.served_stamp)) {
            later.prev_served = gone.prev_served;
        }
        if served.get(&gone.group) == Some(&gone.served_stamp) {
            match gone.prev_served {
                Some(prev) => served.insert(gone.group, prev),
                None => served.remove(&gone.group),
            };
        }
    }

    /// When each of `ids`' cooldowns for a job of `shape` (its
    /// [`Ask::capacity_key`]) ends or ended, as told so far: none for one
    /// that never cooled down.
    pub fn cooling_until<'a>(&self, ids: impl IntoIterator<Item = &'a SandboxProviderId>, shape: Option<&str>) -> HashMap<SandboxProviderId, Instant> {
        let st = self.state();
        ids.into_iter().filter_map(|id| st.cooling.get(id).into_iter().chain(shape_cooling_until(&st, id, shape)).max().map(|until| (id.clone(), *until))).collect()
    }

    /// The provider said it is out of capacity: passed over for a while,
    /// until the time it returns.
    pub fn capacity_exhausted(&self, provider: &SandboxProviderId) -> Instant {
        self.capacity_exhausted_for(provider, None)
    }

    /// The provider said it is out of capacity for a job of `shape` (its
    /// [`Ask::capacity_key`]): None, the default shape, cools the provider
    /// down for every job; a shape, for jobs of that shape alone (it may
    /// still have room for smaller ones), never said as the provider's own
    /// cooldown. Returns when it ends.
    pub fn capacity_exhausted_for(&self, provider: &SandboxProviderId, shape: Option<&str>) -> Instant {
        let now = Instant::now();
        let until = now + self.pace.cooldown;
        {
            let mut st = self.state();
            match shape {
                None => {
                    st.cooling.insert(provider.clone(), until);
                }
                Some(key) => {
                    // Those over are let go: it never grows past the shapes
                    // cooling now.
                    st.shape_cooling.retain(|_, shapes| {
                        shapes.retain(|_, u| *u > now);
                        !shapes.is_empty()
                    });
                    st.shape_cooling.entry(provider.clone()).or_default().insert(key.to_owned(), until);
                }
            }
        }
        self.wake.notify_one();
        self.changed();
        until
    }

    /// The provider failed a job: after enough in a row it is passed over,
    /// and the member told.
    pub fn failed(&self, provider: &SandboxProviderId) {
        let notice = self.failed_at(provider, Instant::now());
        self.post(notice.into_iter().collect());
        self.wake.notify_one();
        self.changed();
    }

    fn failed_at(&self, provider: &SandboxProviderId, now: Instant) -> Option<Notice> {
        let mut st = self.state();
        st.last_failed.insert(provider.clone(), now);
        let n = {
            let n = st.failures.entry(provider.clone()).or_default();
            *n += 1;
            *n
        };
        if n < self.pace.breaker_after.max(1) {
            return None;
        }
        let was_open = st.open_until.get(provider).is_some_and(|until| *until > now);
        st.open_until.insert(provider.clone(), now + self.pace.breaker_open);
        if was_open {
            return None;
        }
        let name = st.providers.get(provider).map(|k| k.name.clone()).unwrap_or_else(|| "A sandbox provider".into());
        let minutes = self.pace.breaker_open.as_secs().div_ceil(60).max(1);
        Some(Notice {
            key: format!("sandbox-breaker:{provider}:{}", crate::now_ms() / 60_000),
            text: format!("{name} failed {n} sandbox jobs in a row. Heavy jobs skip it for {minutes} min and fail over to the next provider. Check its plugin and key in Settings, Places, Cloud sandboxes."),
        })
    }

    /// A job given the provider at `since` had its command run there (it
    /// exited, or was stopped or out of time after it started while its
    /// looks answered): the provider did its part, so its failures in a row
    /// start again and its breaker closes. Not when it failed a job since
    /// then: a long job ending hours later never clears failures newer than
    /// its own start, nor closes the breaker they opened.
    ///
    /// Said at the job's end, never once its start is confirmed: the folder
    /// is unpacked after the start answers, and a sandbox lost after that is
    /// only seen by later looks, so a confirmed start alone proves nothing.
    pub fn succeeded_since(&self, provider: &SandboxProviderId, since: Instant) {
        let closed = {
            let mut st = self.state();
            if st.last_failed.get(provider).is_some_and(|at| *at >= since) {
                return;
            }
            st.failures.remove(provider);
            st.open_until.remove(provider).is_some_and(|until| until > Instant::now())
        };
        if closed {
            // Jobs held back by its breaker may start on it now.
            self.wake.notify_one();
            self.changed();
        }
    }

    /// Counts minutes used on a provider today and this month, as jobs
    /// running on it would have (tests elsewhere in the hub).
    #[cfg(test)]
    pub(crate) fn count_minutes(&self, provider: &SandboxProviderId, minutes: f64) {
        let mut st = self.state();
        let (day, month) = periods(crate::now_ms(), &st.timezone);
        st.used.day = day;
        st.used.month = month;
        *st.used.day_s.entry(provider.to_string()).or_default() += minutes * 60.0;
        *st.used.month_s.entry(provider.to_string()).or_default() += minutes * 60.0;
    }

    /// Whether a provider's breaker is open now (tests elsewhere in the hub).
    #[cfg(test)]
    pub(crate) fn breaker_open(&self, provider: &SandboxProviderId) -> bool {
        self.state().open_until.get(provider).is_some_and(|until| *until > Instant::now())
    }

    /// How many follow-up jobs run in a provider's kept `sandbox` now
    /// (tests elsewhere in the hub).
    #[cfg(test)]
    pub(crate) fn followups_in(&self, provider: &SandboxProviderId, sandbox: &str) -> usize {
        Self::followup_running_on(&self.state(), provider, sandbox)
    }

    fn post(&self, notices: Vec<Notice>) {
        for notice in notices {
            let _ = self.notices.send(notice);
        }
    }

    /// The minutes used, written to disk when they changed: one write at a
    /// time, each to a file of its own renamed into place, so two jobs ending
    /// together never tear it.
    fn save(&self) {
        let Some(file) = &self.used_file else { return };
        let mut writes = self.saving.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let body = {
            let mut st = self.state();
            if !st.dirty {
                return;
            }
            st.dirty = false;
            serde_json::to_vec(&st.used).unwrap_or_default()
        };
        if let Some(dir) = file.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        *writes += 1;
        let tmp = file.with_extension(format!("json.{}-{}.tmp", std::process::id(), *writes));
        let kept = std::fs::write(&tmp, body).and_then(|()| std::fs::rename(&tmp, file));
        if kept.is_err() {
            let _ = std::fs::remove_file(&tmp);
            // Written again next time.
            self.state().dirty = true;
        }
    }

    /// Counts the time each job held its provider since last counted into
    /// the day's and the month's minutes, and the budget notices now due.
    fn count(&self, st: &mut State, now: Instant, wall: Millis) -> Vec<Notice> {
        // Before the workspace's time zone is known, its day is not: the
        // minutes kept are left as they are.
        if !st.configured {
            return Vec::new();
        }
        let (day, month) = periods(wall, &st.timezone);
        if st.used.day != day {
            st.used.day = day.clone();
            st.used.day_s.clear();
            st.held.values_mut().for_each(|h| h.day_s = 0.0);
            st.used.warned.retain(|w| !w.contains(":d:"));
            st.dirty = true;
        }
        if st.used.month != month {
            st.used.month = month.clone();
            st.used.month_s.clear();
            st.held.values_mut().for_each(|h| h.month_s = 0.0);
            st.used.warned.retain(|w| !w.contains(":m:"));
            st.dirty = true;
        }
        let State { held, used, dirty, .. } = &mut *st;
        for h in held.values_mut() {
            let secs = now.saturating_duration_since(h.counted_to).as_secs_f64();
            if secs > 0.0 {
                *used.day_s.entry(h.provider.to_string()).or_default() += secs;
                *used.month_s.entry(h.provider.to_string()).or_default() += secs;
                h.day_s += secs;
                h.month_s += secs;
                h.counted_to = now;
                *dirty = true;
            }
        }
        let mut notices = Vec::new();
        let order = st.order.clone();
        for id in order {
            let Some(known) = st.providers.get(&id).cloned() else { continue };
            for (kind, budget, used_s, period, word) in [
                ("d", known.limits.daily_minutes, st.used.day_s.get(id.as_str()).copied().unwrap_or(0.0), &day, "daily"),
                ("m", known.limits.monthly_minutes, st.used.month_s.get(id.as_str()).copied().unwrap_or(0.0), &month, "monthly"),
            ] {
                let Some(budget) = budget.filter(|b| *b > 0) else { continue };
                let used_min = used_s / 60.0;
                let share = used_min / f64::from(budget);
                // The highest step crossed and not yet said: a jump past two
                // says the higher alone.
                let Some(step) = [100u32, 80, 50].into_iter().find(|s| share * 100.0 >= f64::from(*s)) else { continue };
                let mark = format!("{id}:{kind}:{step}");
                if st.used.warned.contains(&mark) {
                    continue;
                }
                for lower in [50u32, 80, 100].into_iter().filter(|s| *s <= step) {
                    st.used.warned.insert(format!("{id}:{kind}:{lower}"));
                }
                st.dirty = true;
                let used_min = used_min.floor() as u64;
                let text = if step >= 100 {
                    format!("{} used its {word} sandbox job minutes ({used_min} of {budget} min). It takes no more overflow or failover jobs this period: they wait for the providers ahead of it. Jobs pinned to it still run.", known.name)
                } else {
                    format!("{} has used {step}% of its {word} sandbox job minutes ({used_min} of {budget} min). At 100% it stops taking overflow or failover jobs.", known.name)
                };
                notices.push(Notice { key: format!("sandbox-budget:{id}:{kind}:{period}:{step}"), text });
            }
        }
        notices
    }

    /// Whether a provider's minute budget is spent this period.
    fn spent(st: &State, id: &SandboxProviderId, known: &Known) -> bool {
        let over = |budget: Option<u32>, used_s: Option<f64>| budget.filter(|b| *b > 0).is_some_and(|b| used_s.unwrap_or(0.0) / 60.0 >= f64::from(b));
        over(known.limits.daily_minutes, st.used.day_s.get(id.as_str()).copied()) || over(known.limits.monthly_minutes, st.used.month_s.get(id.as_str()).copied())
    }

    /// Which of a provider's budgets is spent, in words.
    fn spent_words(st: &State, id: &SandboxProviderId, known: &Known) -> String {
        let over = |budget: Option<u32>, used_s: Option<f64>| budget.filter(|b| *b > 0).is_some_and(|b| used_s.unwrap_or(0.0) / 60.0 >= f64::from(b));
        let which = if over(known.limits.daily_minutes, st.used.day_s.get(id.as_str()).copied()) { "daily" } else { "monthly" };
        format!("{} used its {which} sandbox job minutes", known.name)
    }

    /// Every job running on a provider, as it is said: its slots taken
    /// ([`Self::cap_running_on`]) and those in kept sandboxes.
    fn running_on(st: &State, id: &SandboxProviderId) -> usize {
        st.held.values().filter(|h| &h.provider == id).count()
    }

    /// The jobs that take one of a provider's `max_jobs`: those a sandbox
    /// was made for.
    fn cap_running_on(st: &State, id: &SandboxProviderId) -> usize {
        st.held.values().filter(|h| &h.provider == id && h.existing_sandbox.is_none()).count()
    }

    /// The jobs that take one of the workspace's `at_once`.
    fn cap_held_all(st: &State) -> usize {
        st.held.values().filter(|h| h.existing_sandbox.is_none()).count()
    }

    /// The follow-up jobs running in a provider's kept `sandbox`.
    fn followup_running_on(st: &State, id: &SandboxProviderId, sandbox: &str) -> usize {
        st.held.values().filter(|h| &h.provider == id && h.existing_sandbox.as_deref() == Some(sandbox)).count()
    }

    /// The waiting jobs, as indices into the queue, in the order they are
    /// served: those said to run next first, the latest said first
    /// ([`Scheduler::run_next`]); then round-robin by group. A job's rank is
    /// how many of its group's run or wait ahead of it; within a rank, the
    /// group served longest ago (or never) goes first, then the job that
    /// waited longest. Jobs a sandbox is made for are ranked by those alone,
    /// and each kept sandbox's follow-ups by that sandbox's (then the one
    /// that waited longest): neither ever pushes the other's back.
    fn fair(st: &State, now: Instant) -> Vec<usize> {
        Self::fair_without(st, now, &HashSet::new())
    }

    /// [`Self::fair`], leaving out the jobs whose tickets are in `skip`
    /// (already given a provider, or told they never get one, earlier in
    /// the same pass): they neither rank nor push another of their
    /// project's back, as each runs already (and is counted so) or is gone.
    fn fair_without(st: &State, now: Instant, skip: &HashSet<u64>) -> Vec<usize> {
        let queue = &st.queue;
        let mut by_age: Vec<usize> = (0..queue.len()).filter(|&i| !skip.contains(&queue[i].ticket)).collect();
        by_age.sort_by_key(|&i| (queue[i].ask.since, queue[i].ticket));
        let mut seen: HashMap<_, usize> = HashMap::new();
        for h in st.held.values() {
            let kept = h.existing_sandbox.as_deref().map(|sandbox| (Some(&h.provider), sandbox));
            *seen.entry((kept, h.group.as_str())).or_default() += 1;
        }
        let mut keyed: Vec<((bool, u64, usize, u64), usize)> = by_age
            .into_iter()
            .map(|i| {
                let group = queue[i].ask.group.as_str();
                let kept = queue[i].ask.kept();
                let ready = queue[i].ask.not_before.is_none_or(|at| at <= now);
                let rank = if ready {
                    let n = seen.entry((kept, group)).or_default();
                    *n += 1;
                    *n - 1
                } else {
                    usize::MAX
                };
                // Said to run next: ahead of every rank, the latest said
                // first; any other job after all of them.
                let first = st.first.get(&queue[i].ticket).map_or(u64::MAX, |said| u64::MAX - 1 - said);
                // When its group was last given a slot: nothing to a
                // follow-up, which takes none.
                let served = if kept.is_none() { st.served.get(group).copied().unwrap_or(0) } else { 0 };
                ((!ready, first, rank, served), i)
            })
            .collect();
        // Stable: within a key, the oldest first.
        keyed.sort_by_key(|(key, _)| *key);
        keyed.into_iter().map(|(_, i)| i).collect()
    }

    /// Where a waiting job may start now, and why there; or that it waits;
    /// or that it never can.
    fn choose(&self, st: &State, ask: &Ask, now: Instant) -> Pick {
        self.choose_with_extra(st, ask, now, &HashMap::new())
    }

    /// [`Self::choose`] as if each provider in `extra` ran that many more
    /// jobs: what a dry run of [`Self::pump`] places on it counts toward
    /// its `max_jobs`.
    fn choose_with_extra(&self, st: &State, ask: &Ask, now: Instant, extra: &HashMap<SandboxProviderId, usize>) -> Pick {
        self.choose_in(st, ask, now, extra, &FollowupsOnTheirWay::new(), true)
    }

    /// [`Self::choose_with_extra`], and as if each kept sandbox in
    /// `followups` ran that many more; a wait for overflow past a busy
    /// provider (`after_wait`) counted as over once it is when `waited`,
    /// never otherwise (a dry run: [`Scheduler::probe_with_extra`]).
    fn choose_in(&self, st: &State, ask: &Ask, now: Instant, extra: &HashMap<SandboxProviderId, usize>, followups: &FollowupsOnTheirWay, waited_counts: bool) -> Pick {
        // Every provider it may still run on was removed (or failed it): it
        // can never start, so it is told now rather than left waiting.
        if ask.candidates.iter().filter(|id| !ask.out.get(*id).is_some_and(Out::is_failed)).all(|id| !st.providers.contains_key(id)) {
            let why = if ask.candidates.iter().all(|id| ask.out.get(id).is_some_and(Out::is_failed)) {
                "every sandbox provider it may run on failed it"
            } else {
                "the sandbox provider it may run on was removed"
            };
            return Pick::Never(why.into());
        }
        if ask.not_before.is_some_and(|at| at > now) {
            return Pick::Wait;
        }
        // Run in a sandbox kept already: none is made, so neither the
        // provider's cap, those on their way to it (`extra`) nor its
        // cooldown hold it back; its sandbox's own room alone does, those on
        // their way into it counted (`followups`).
        if let Some(sandbox) = ask.existing_sandbox.as_deref() {
            let Some(id) = ask.candidates.iter().find(|id| !is_excluded(ask.out.get(*id), now) && st.providers.contains_key(*id)) else { return Pick::Wait };
            let on_their_way = followups.get(&(id.clone(), sandbox.to_owned())).copied().unwrap_or(0);
            let room = Self::followup_running_on(st, id, sandbox).saturating_add(on_their_way) < self.pace.followup_at_once.max(1);
            return if room { Pick::Now(id.clone(), PlacementReason::Pinned) } else { Pick::Wait };
        }
        // Turned away by one for capacity, it waits for one after it that
        // may take it but for its cap, though the first one's cooldown is
        // over: that one may have room by its own cap alone (its host is
        // full), and would turn it away again, for ever. One with none such
        // after it is asked again: a job never waits behind a busy provider
        // ahead of it while newer jobs overflow past that one.
        let mut ask_again_from = 0;
        let full_over = |id: &SandboxProviderId| matches!(ask.out.get(id), Some(Out::Full(until)) if *until <= now);
        if !ask.pinned && ask.candidates.iter().any(full_over) {
            let (pick, at_cap) = Self::scan(st, ask, now, extra, waited_counts, usize::MAX);
            if !matches!(pick, Pick::Wait) {
                return pick;
            }
            ask_again_from = at_cap.map_or(0, |(_, last)| last + 1);
        }
        Self::scan(st, ask, now, extra, waited_counts, ask_again_from).0
    }

    /// One look at a job's providers in order, for [`Self::choose_in`]: what
    /// it is given, and the first and the last (their places in its order)
    /// that may take it but for their caps. One that turned it away for
    /// capacity is passed over while it cools down, and after too when it is
    /// before `ask_again_from` in its order.
    fn scan(st: &State, ask: &Ask, now: Instant, extra: &HashMap<SandboxProviderId, usize>, waited_counts: bool, ask_again_from: usize) -> (Pick, Option<(usize, usize)>) {
        // Why each provider ahead was passed over: full by its cap, out of
        // capacity (or cooling down), or failed. `held` notes one that may
        // take the job again later (its breaker closes); `spent` the
        // providers failover would go to but whose minutes are spent.
        let (mut full, mut failed, mut held) = (false, false, false);
        let mut at_cap: Option<(usize, usize)> = None;
        let mut spent: Vec<String> = Vec::new();
        for (n, id) in ask.candidates.iter().enumerate() {
            let Some(known) = st.providers.get(id) else {
                failed = true;
                continue;
            };
            match ask.out.get(id) {
                Some(Out::Failed) => {
                    failed = true;
                    continue;
                }
                out @ Some(Out::Full(_)) if n < ask_again_from || is_excluded(out, now) => {
                    full = true;
                    continue;
                }
                // Paused by its operator for now: passed over as failed (a
                // provider after it takes the job as failover), and held,
                // as one whose breaker is open: it may take the job later.
                out @ Some(Out::Paused(_)) if is_excluded(out, now) => {
                    failed = true;
                    held = true;
                    continue;
                }
                _ => {}
            }
            let cooling = is_cooling(st, id, ask.capacity_key.as_deref(), now);
            let room = Self::cap_running_on(st, id).saturating_add(extra.get(id).copied().unwrap_or(0)) < known.limits.max_jobs().as_usize();
            if ask.pinned {
                let pick = if room && !cooling { Pick::Now(id.clone(), PlacementReason::Pinned) } else { Pick::Wait };
                return (pick, None);
            }
            if st.open_until.get(id).is_some_and(|until| *until > now) {
                failed = true;
                held = true;
                continue;
            }
            if cooling {
                full = true;
                continue;
            }
            // Overflow whenever one ahead is healthy but busy or full, even
            // if another ahead failed: its policy and the job's own say.
            // Failover only past providers that failed alone.
            let reason = if at_cap.is_some() || full {
                PlacementReason::Overflow
            } else if failed {
                PlacementReason::Failover
            } else {
                PlacementReason::Primary
            };
            match reason {
                PlacementReason::Overflow => {
                    if !ask.overflow {
                        return (Pick::Wait, at_cap);
                    }
                    let waited = now.saturating_duration_since(ask.since);
                    let allowed = match known.limits.overflow() {
                        OverflowPolicy::Never => false,
                        OverflowPolicy::WhenFull => true,
                        // Past a provider out of capacity at once; past one
                        // merely busy, once the job waited.
                        OverflowPolicy::AfterWait => at_cap.is_none() || (waited_counts && waited >= Duration::from_secs(u64::from(known.limits.overflow_wait_s()))),
                    };
                    if !allowed || Self::spent(st, id, known) {
                        continue;
                    }
                }
                // A spent budget holds failover back too: a broken first
                // provider never runs up a paid one past its minutes.
                PlacementReason::Failover if Self::spent(st, id, known) => {
                    spent.push(Self::spent_words(st, id, known));
                    continue;
                }
                _ => {}
            }
            if !room {
                at_cap = Some((at_cap.map_or(n, |(first, _)| first), n));
                continue;
            }
            return (Pick::Now(id.clone(), reason), at_cap);
        }
        // Every provider ahead failed for good and every one left has spent
        // its minutes: it would wait for a new day or month, so it is told.
        if !spent.is_empty() && !(at_cap.is_some() || full || held) {
            return (Pick::Never(format!("the providers ahead failed and {}", spent.join(" and "))), at_cap);
        }
        (Pick::Wait, at_cap)
    }

    /// The providers `ask` may take once they have room, in its order: the
    /// one it is pinned to, else its first and those behind it that its
    /// overflow or failover may reach, as [`Self::choose_in`] passes
    /// providers over. Never one that failed it, nor one closed to it (its
    /// overflow policy or the job's own, spent minutes). One whose breaker
    /// is open, or taken as paused, may take the job later: it is reached,
    /// and so are those behind it, by failover.
    fn reach(st: &State, ask: &Ask, now: Instant) -> Vec<SandboxProviderId> {
        let (mut busy, mut failed) = (false, false);
        let mut reached = Vec::new();
        for id in &ask.candidates {
            let out = ask.out.get(id);
            let Some(known) = st.providers.get(id).filter(|_| !out.is_some_and(Out::is_failed)) else {
                failed = true;
                continue;
            };
            if ask.pinned {
                return vec![id.clone()];
            }
            let closed = busy && (!ask.overflow || known.limits.overflow() == OverflowPolicy::Never);
            if closed || ((busy || failed) && Self::spent(st, id, known)) {
                continue;
            }
            reached.push(id.clone());
            if st.open_until.get(id).is_some_and(|until| *until > now) || out.is_some_and(|o| o.is_paused() && is_excluded(Some(o), now)) {
                failed = true;
            } else {
                busy = true;
            }
        }
        reached
    }

    /// Whether a job turned away by a provider has another it may go to as
    /// it asks now, room or not: the first such, skipping any it passed
    /// over (one out of capacity too, though its cooldown is over: it is
    /// asked again only by the job's own backoff), failing, cooling down,
    /// spent, or closed to its overflow. Err: none, and why each one it did
    /// not pass over before was skipped (it waits for those that turned it
    /// away, or fails saying so).
    pub fn elsewhere(&self, ask: &Ask) -> Result<SandboxProviderId, Vec<String>> {
        if ask.pinned {
            return Err(Vec::new());
        }
        let now = Instant::now();
        let st = self.state();
        let (mut busy, mut failed) = (false, false);
        let mut skipped: Vec<String> = Vec::new();
        for id in &ask.candidates {
            let Some(known) = st.providers.get(id) else {
                failed = true;
                if !ask.out.contains_key(id) {
                    skipped.push("a sandbox provider it may run on was removed".into());
                }
                continue;
            };
            match ask.out.get(id) {
                Some(Out::Full(_)) => {
                    busy = true;
                    continue;
                }
                out if is_excluded(out, now) => {
                    failed = true;
                    continue;
                }
                _ => {}
            }
            if st.open_until.get(id).is_some_and(|until| *until > now) {
                failed = true;
                skipped.push(format!("{} is skipped for now after failing jobs in a row", known.name));
                continue;
            }
            if is_cooling(&st, id, ask.capacity_key.as_deref(), now) {
                busy = true;
                skipped.push(format!("{} is out of capacity for now", known.name));
                continue;
            }
            if busy {
                if !ask.overflow {
                    skipped.push(format!("{} takes no overflow for this job (`overflow: false`)", known.name));
                    continue;
                }
                if known.limits.overflow() == OverflowPolicy::Never {
                    skipped.push(format!("{} takes no overflow", known.name));
                    continue;
                }
                if Self::spent(&st, id, known) {
                    skipped.push(Self::spent_words(&st, id, known));
                    continue;
                }
            } else if failed && Self::spent(&st, id, known) {
                skipped.push(Self::spent_words(&st, id, known));
                continue;
            }
            return Ok(id.clone());
        }
        Err(skipped)
    }

    /// Whether `ask` may wait in line for a provider it did not pass over,
    /// though none can take it now: one cooling down, skipped after
    /// failures or at its cap takes it once that is over, as
    /// [`Scheduler::choose`] has it. Never one removed, nor one behind
    /// another whose minutes are spent; never for a pinned job. For an ask
    /// that passed none over as full: those are asked again by its own
    /// backoff.
    pub fn in_line(&self, ask: &Ask) -> bool {
        if ask.pinned {
            return false;
        }
        let now = Instant::now();
        let st = self.state();
        let mut passed = false;
        ask.candidates.iter().any(|id| {
            let waits = st.providers.get(id).is_some_and(|known| !is_excluded(ask.out.get(id), now) && !(passed && Self::spent(&st, id, known)));
            passed = true;
            waits
        })
    }

    /// Starts every waiting job that may start now, in the fair order, and
    /// tells those that never can. Two passes: the first starts only jobs
    /// on their first provider, pinned or failing over (and tells every job
    /// that never can); the second, in the fair order again (leaving out
    /// the jobs the first pass answered), the overflow. So whenever jobs
    /// compete in one pump, under a tight workspace cap or for a provider's
    /// own free slots, a job that would overflow onto a provider behind
    /// never takes a slot a job on its first provider can use now. A job
    /// run in a kept sandbox takes none of the workspace's slots, so its
    /// cap never holds it back.
    fn pump(&self, now: Instant) {
        let answers: Vec<(oneshot::Sender<Answer>, Answer)> = {
            let mut st = self.state();
            let mut picks: Vec<(u64, Picked)> = Vec::new();
            let mut done: HashSet<u64> = HashSet::new();
            let mut deferred = false;
            for overflow_pass in [false, true] {
                if overflow_pass && (!deferred || Self::cap_held_all(&st) >= st.at_once) {
                    break;
                }
                for i in Self::fair_without(&st, now, &done) {
                    let ticket = st.queue[i].ticket;
                    if done.contains(&ticket) {
                        continue;
                    }
                    let pick = self.choose(&st, &st.queue[i].ask, now);
                    let (provider, reason) = match pick {
                        Pick::Never(why) => {
                            done.insert(ticket);
                            picks.push((ticket, Err(why)));
                            continue;
                        }
                        Pick::Wait => continue,
                        Pick::Now(..) if st.queue[i].ask.existing_sandbox.is_none() && Self::cap_held_all(&st) >= st.at_once => continue,
                        Pick::Now(_, PlacementReason::Overflow) if !overflow_pass => {
                            deferred = true;
                            continue;
                        }
                        Pick::Now(provider, reason) => (provider, reason),
                    };
                    let number = st.next;
                    st.next += 1;
                    let (group, existing_sandbox) = (st.queue[i].ask.group.clone(), st.queue[i].ask.existing_sandbox.clone());
                    // A follow-up takes no slot, so no turn at one either:
                    // it has none to give back ([`Self::forget_unstarted`]).
                    let (prev, stamp) = if existing_sandbox.is_none() {
                        st.grants += 1;
                        let stamp = st.grants;
                        (st.served.insert(group.clone(), stamp), stamp)
                    } else {
                        (None, 0)
                    };
                    st.held.insert(number, Held::new(provider.clone(), group, now, prev, stamp, existing_sandbox));
                    done.insert(ticket);
                    picks.push((ticket, Ok((provider, reason, number))));
                }
            }
            // Only the groups still waiting or running are remembered.
            if st.served.len() > st.queue.len() + st.held.len() + 64 {
                let live: HashSet<String> = st.queue.iter().map(|e| e.ask.group.clone()).chain(st.held.values().map(|h| h.group.clone())).collect();
                st.served.retain(|g, _| live.contains(g));
            }
            let mut out = Vec::with_capacity(picks.len());
            for (ticket, pick) in picks {
                let at = st.queue.iter().position(|e| e.ticket == ticket).expect("picked from the queue");
                let entry = st.queue.remove(at);
                st.first.remove(&ticket);
                let answer = pick.map(|(provider, reason, number)| Grant { provider, reason, permit: Permit { scheduler: self.me.clone(), number }, at: now });
                out.push((entry.tx, answer));
            }
            out
        };
        // Sent once the lock is let go: a job gone meanwhile never took its
        // grant, so its provider is let go again as for one nothing ran for.
        let granted = answers.iter().any(|(_, answer)| answer.is_ok());
        for (tx, answer) in answers {
            if let Err(Ok(grant)) = tx.send(answer) {
                grant.discard_unstarted();
            }
        }
        // A provider given has less room now.
        if granted {
            self.changed();
        }
    }

    /// The provider a waiting job waits on: past any that turned it away for
    /// capacity, cools down or is skipped after failures, the one that may
    /// take it but for its cap; else the first it may still run on.
    fn first_waiting(st: &State, ask: &Ask, now: Instant) -> Option<SandboxProviderId> {
        if !ask.pinned {
            let on = match Self::scan(st, ask, now, &HashMap::new(), true, usize::MAX) {
                (Pick::Now(id, _), _) => Some(id),
                (_, at_cap) => at_cap.map(|(first, _)| ask.candidates[first].clone()),
            };
            if on.is_some() {
                return on;
            }
        }
        ask.candidates.iter().find(|id| !is_excluded(ask.out.get(*id), now) && st.providers.contains_key(*id)).cloned()
    }

    /// Which provider each waiting job waits on (in the queue's order), and
    /// whether only the workspace's cap holds it back. While the cap is
    /// reached, a dry run of [`Self::pump`] with the cap lifted says which
    /// jobs would start and where, each placed counting toward its
    /// provider's `max_jobs` for the jobs after it: those are held by the
    /// cap, on that provider. Every other job waits on the one
    /// [`Self::first_waiting`] says (one run in a kept sandbox always: the
    /// cap never holds it back, nor does it take a slot from another).
    /// Reads only.
    fn waiting_snapshot(&self, st: &State, now: Instant) -> Vec<(Option<SandboxProviderId>, bool)> {
        let mut placed: HashMap<u64, SandboxProviderId> = HashMap::new();
        if Self::cap_held_all(st) >= st.at_once {
            let mut extra: HashMap<SandboxProviderId, usize> = HashMap::new();
            let mut done: HashSet<u64> = HashSet::new();
            let mut deferred = false;
            for overflow_pass in [false, true] {
                if overflow_pass && !deferred {
                    break;
                }
                for i in Self::fair_without(st, now, &done) {
                    let ticket = st.queue[i].ticket;
                    if done.contains(&ticket) || st.queue[i].ask.existing_sandbox.is_some() {
                        continue;
                    }
                    match self.choose_with_extra(st, &st.queue[i].ask, now, &extra) {
                        Pick::Never(_) => {
                            done.insert(ticket);
                        }
                        Pick::Wait => {}
                        Pick::Now(_, PlacementReason::Overflow) if !overflow_pass => deferred = true,
                        Pick::Now(provider, _) => {
                            *extra.entry(provider.clone()).or_insert(0) += 1;
                            done.insert(ticket);
                            placed.insert(ticket, provider);
                        }
                    }
                }
            }
        }
        st.queue
            .iter()
            .map(|e| match placed.get(&e.ticket) {
                Some(p) => (Some(p.clone()), true),
                None => (Self::first_waiting(st, &e.ask, now), false),
            })
            .collect()
    }

    /// How many wait ahead of a job, in the order they are served, for the
    /// room it waits for: a job run in a kept sandbox is behind that
    /// sandbox's others alone, and any other job behind none of those.
    pub fn ahead(&self, ticket: u64) -> usize {
        let st = self.state();
        let Some(entry) = st.queue.iter().find(|e| e.ticket == ticket) else { return 0 };
        Self::fair(&st, Instant::now()).into_iter().filter(|&i| st.queue[i].ask.kept() == entry.ask.kept()).position(|i| st.queue[i].ticket == ticket).unwrap_or(0)
    }

    /// How many run now in all, and the longest for how long.
    pub fn running(&self) -> (usize, Duration) {
        let st = self.state();
        let now = Instant::now();
        (st.held.len(), st.held.values().map(|h| now.saturating_duration_since(h.since)).max().unwrap_or_default())
    }

    /// What a waiting job waits on, in a few words: the workspace's cap, or
    /// its provider's ([`Self::first_waiting`]); for a job pinned to its
    /// provider, that and `; ` [`PINNED_WAITS`]; for one run in a kept
    /// sandbox, that sandbox's own jobs at once, never a cap it does not
    /// wait for.
    pub fn waiting_on(&self, ticket: u64) -> String {
        let st = self.state();
        let all = || match cap_of(st.at_once) {
            JobCap::Count(n) => format!("{n} sandbox jobs run at once"),
            JobCap::Unlimited => "its providers take it in turn".to_owned(),
        };
        let now = Instant::now();
        let entry = st.queue.iter().find(|e| e.ticket == ticket);
        if let Some((entry, sandbox)) = entry.and_then(|e| Some((e, e.ask.existing_sandbox.as_deref()?))) {
            let most = self.pace.followup_at_once.max(1);
            let full = Self::first_waiting(&st, &entry.ask, now).is_some_and(|id| Self::followup_running_on(&st, &id, sandbox) >= most);
            return if full { format!("sandbox `{sandbox}` runs {most} follow-up job{} at once", if most == 1 { "" } else { "s" }) } else { format!("sandbox `{sandbox}` takes it in turn") };
        }
        if Self::cap_held_all(&st) >= st.at_once {
            return all();
        }
        let Some(entry) = entry else { return all() };
        let first = Self::first_waiting(&st, &entry.ask, now);
        let said = match first.as_ref().and_then(|id| st.providers.get(id).map(|k| (id, k))) {
            Some((id, known)) if is_cooling(&st, id, entry.ask.capacity_key.as_deref(), now) => format!("{} is out of capacity", known.name),
            Some((_, known)) => match known.limits.max_jobs() {
                JobCap::Count(n) => format!("{} runs {n} jobs at once", known.name),
                JobCap::Unlimited => format!("{} takes it in turn", known.name),
            },
            None => return all(),
        };
        // Pinned (it named its provider or sandbox): it waits for that one
        // alone, whatever another's room or overflow policy, so it is said
        // rather than left to look like an overflow that never came.
        if entry.ask.pinned {
            format!("{said}; {PINNED_WAITS}")
        } else {
            said
        }
    }

    /// The jobs running and waiting, in all and on each provider, with each
    /// provider's limits and minutes used: what Settings and `places_list`
    /// show (`sandbox_jobs`).
    pub fn status(&self) -> Value {
        let now = Instant::now();
        let notices = {
            let mut st = self.state();
            self.count(&mut st, now, crate::now_ms())
        };
        self.post(notices);
        let st = self.state();
        let waiting = self.waiting_snapshot(&st, now);
        let cap_blocked = waiting.iter().filter(|(_, held)| *held).count();
        let waited = |e: &Entry| now.saturating_duration_since(e.ask.since).as_secs();
        let providers: Vec<Value> = st
            .order
            .iter()
            .filter_map(|id| st.providers.get(id).map(|k| (id, k)))
            .map(|(id, known)| {
                let minutes = |s: Option<&f64>| (s.copied().unwrap_or(0.0) / 60.0 * 10.0).round() / 10.0;
                json!({
                    "id": id,
                    "running": Self::running_on(&st, id),
                    "max": known.limits.max_jobs(),
                    "unlimited": known.limits.max_jobs().is_unlimited(),
                    "queued": waiting.iter().filter(|(on, _)| on.as_ref() == Some(id)).count(),
                    "pinned_queued": waiting.iter().zip(&st.queue).filter(|((on, _), e)| e.ask.pinned && on.as_ref() == Some(id)).count(),
                    // How long its longest has waited, and the longest of
                    // those pinned to it (they never overflow, whatever its
                    // `overflow_wait_s`: that is overflow onto it).
                    "longest_wait_s": waiting.iter().zip(&st.queue).filter(|((on, _), _)| on.as_ref() == Some(id)).map(|(_, e)| waited(e)).max().unwrap_or(0),
                    "pinned_longest_wait_s": waiting.iter().zip(&st.queue).filter(|((on, _), e)| e.ask.pinned && on.as_ref() == Some(id)).map(|(_, e)| waited(e)).max().unwrap_or(0),
                    "cap_blocked": waiting.iter().filter(|(on, held)| *held && on.as_ref() == Some(id)).count(),
                    "overflow": known.limits.overflow().as_str(),
                    "overflow_wait_s": known.limits.overflow_wait_s(),
                    "daily_minutes": known.limits.daily_minutes,
                    "monthly_minutes": known.limits.monthly_minutes,
                    "minutes_today": minutes(st.used.day_s.get(id.as_str())),
                    "minutes_month": minutes(st.used.month_s.get(id.as_str())),
                    "over_budget": Self::spent(&st, id, known),
                    "cooling_s": st.cooling.get(id).map(|until| until.saturating_duration_since(now).as_secs()).filter(|s| *s > 0),
                    "skipped_after_failures": st.open_until.get(id).is_some_and(|until| *until > now),
                })
            })
            .collect();
        json!({
            "running": st.held.len(),
            "max": cap_of(st.at_once),
            "unlimited": st.at_once == usize::MAX,
            "max_set": st.at_once_set,
            "hub_max": cap_of(st.default_at_once),
            "providers_max": cap_of(st.heavy_cap),
            "queued": st.queue.len(),
            "pinned_queued": st.queue.iter().filter(|e| e.ask.pinned).count(),
            "longest_wait_s": st.queue.iter().map(waited).max().unwrap_or(0),
            "cap_blocked": cap_blocked,
            "providers": providers,
        })
    }

    /// The jobs running and waiting, in all and on each provider, with how
    /// long the longest has waited: what a check-in's digest says of the
    /// sandbox queue ([`QueueDigest::line`]). Reads only.
    pub fn digest_summary(&self) -> QueueDigest {
        let now = Instant::now();
        let st = self.state();
        let waiting = self.waiting_snapshot(&st, now);
        let waited = |e: &Entry| now.saturating_duration_since(e.ask.since).as_secs();
        let providers = st
            .order
            .iter()
            .filter_map(|id| st.providers.get(id).map(|k| (id, k)))
            .map(|(id, known)| {
                let waiting: Vec<&Entry> = st.queue.iter().zip(&waiting).filter(|(_, (on, _))| on.as_ref() == Some(id)).map(|(e, _)| e).collect();
                ProviderQueue {
                    id: id.clone(),
                    name: known.name.clone(),
                    running: Self::running_on(&st, id),
                    max: known.limits.max_jobs().as_usize(),
                    queued: waiting.len(),
                    longest_wait_s: waiting.iter().map(|e| waited(e)).max().unwrap_or(0),
                    cooling_s: st.cooling.get(id).map(|until| until.saturating_duration_since(now).as_secs()).filter(|s| *s > 0),
                    skipped_after_failures: st.open_until.get(id).is_some_and(|until| *until > now),
                    over_budget: Self::spent(&st, id, known),
                    pinned_queued: waiting.iter().filter(|e| e.ask.pinned).count(),
                    // The hub's spool gate fills it in (`Jobs::sandbox_queue_digest`).
                    spool_waiting: 0,
                    // The hub's thread sandboxes fill these in (`Jobs::sandbox_queue_digest`).
                    thread_vms: 0,
                    threads_sleeping: 0,
                }
            })
            .collect();
        QueueDigest {
            running: st.held.len(),
            max: st.at_once,
            queued: st.queue.len(),
            cap_blocked: waiting.iter().filter(|(_, held)| *held).count(),
            longest_wait_s: st.queue.iter().map(waited).max().unwrap_or(0),
            providers,
            // The hub's spool gate fills these in (`Jobs::sandbox_queue_digest`).
            spool_waiting: 0,
            spool_packing: 0,
            spool_longest_wait_s: 0,
            // The hub's thread sandboxes fill these in (`Jobs::sandbox_queue_digest`).
            thread_vms: 0,
            threads_sleeping: 0,
        }
    }

    /// When the run loop should look again: None while nothing waits or
    /// runs; else at the next tick, or sooner when something waiting may
    /// start sooner (a job's wait for overflow ends, a cooldown or a breaker
    /// ends, a job may ask again).
    fn next_look(&self, now: Instant) -> Option<Instant> {
        let st = self.state();
        if st.queue.is_empty() && st.held.is_empty() {
            return None;
        }
        let mut at = now + self.pace.tick;
        let mut sooner = |when: Instant| {
            if when > now && when < at {
                at = when;
            }
        };
        if !st.queue.is_empty() {
            st.cooling.values().chain(st.shape_cooling.values().flat_map(HashMap::values)).chain(st.open_until.values()).for_each(|w| sooner(*w));
        }
        for e in &st.queue {
            e.ask.not_before.into_iter().for_each(&mut sooner);
            for out in e.ask.out.values() {
                if let Out::Full(until) | Out::Paused(until) = out {
                    sooner(*until);
                }
            }
            for id in &e.ask.candidates {
                if let Some(known) = st.providers.get(id).filter(|k| k.limits.overflow() == OverflowPolicy::AfterWait) {
                    sooner(e.ask.since + Duration::from_secs(u64::from(known.limits.overflow_wait_s())));
                }
            }
        }
        Some(at)
    }

    /// Keeps the scheduler going: reads the workspace first (its limits and
    /// time zone before any minute is counted), then while anything waits or
    /// runs reads it again every tick (so a change applies without a
    /// restart), counts minutes and starts what may start, waking sooner for
    /// what is due sooner; idle, it waits to be woken (a job asks).
    pub async fn run<F, Fut>(self: Arc<Self>, read: F)
    where
        F: Fn() -> Fut,
        Fut: std::future::Future<Output = Option<Workspace>>,
    {
        let mut saved = Instant::now();
        loop {
            let workspace = read().await;
            self.configure(workspace.as_ref());
            let now = Instant::now();
            let notices = {
                let mut st = self.state();
                self.count(&mut st, now, crate::now_ms())
            };
            self.post(notices);
            if saved.elapsed() >= self.pace.save_every {
                self.save();
                saved = Instant::now();
            }
            match self.next_look(Instant::now()) {
                Some(at) => {
                    tokio::select! {
                        _ = self.wake.notified() => {}
                        _ = tokio::time::sleep_until(at) => {}
                    }
                }
                None => self.wake.notified().await,
            }
        }
    }
}

/// When `id`'s cooldown for jobs of `shape` alone ends, if one was set
/// (over or not). None for the default shape.
fn shape_cooling_until<'a>(st: &'a State, id: &SandboxProviderId, shape: Option<&str>) -> Option<&'a Instant> {
    st.shape_cooling.get(id).and_then(|shapes| shapes.get(shape?))
}

/// Whether `id` cools down for a job of `shape` now: its own (provider-wide)
/// cooldown, or one for that shape alone.
fn is_cooling(st: &State, id: &SandboxProviderId, shape: Option<&str>, now: Instant) -> bool {
    st.cooling.get(id).is_some_and(|until| *until > now) || shape_cooling_until(st, id, shape).is_some_and(|until| *until > now)
}

#[cfg(test)]
mod tests {
    use super::*;
    use pill_proto::places::{OverflowPolicy, ProviderJobLimits};

    fn id(n: u8) -> SandboxProviderId {
        SandboxProviderId::parse(&format!("sbx_01JD00000000000000000000{n:02}")).unwrap()
    }

    /// A workspace with providers `A`, `B` (and `C`), each with its limits.
    fn workspace(at_once: Option<u32>, limits: &[ProviderJobLimits]) -> Workspace {
        let mut w: Workspace = serde_json::from_value(json!({ "name": "W", "rev": 1, "created_rev": 1 })).unwrap();
        for (n, l) in limits.iter().enumerate() {
            let name = ["A", "B", "C"][n];
            let p: pill_proto::SandboxProvider = serde_json::from_value(json!({ "id": id(n as u8 + 1), "name": name, "kind": "custom", "plugin": format!("/opt/p{n}"), "added_at": 1, "use_for_heavy_jobs": true })).unwrap();
            w.sandbox_providers.push(p);
            if !l.is_empty() {
                w.sandbox_jobs.providers.insert(id(n as u8 + 1), l.clone());
            }
        }
        w.sandbox_jobs.at_once = at_once.map(JobCap::Count);
        w
    }

    fn limits(max: u32, overflow: OverflowPolicy) -> ProviderJobLimits {
        ProviderJobLimits { max_jobs: Some(JobCap::Count(max)), overflow: Some(overflow), ..Default::default() }
    }

    fn fast() -> Pace {
        Pace { cooldown: Duration::from_millis(60), breaker_after: 3, breaker_open: Duration::from_millis(200), requeue_most: Duration::from_secs(1), tick: Duration::from_millis(10), save_every: Duration::from_millis(10), followup_at_once: DEFAULT_FOLLOWUP_AT_ONCE }
    }

    fn scheduler(w: &Workspace) -> (Arc<Scheduler>, mpsc::UnboundedReceiver<Notice>) {
        scheduler_paced(w, fast())
    }

    fn scheduler_paced(w: &Workspace, pace: Pace) -> (Arc<Scheduler>, mpsc::UnboundedReceiver<Notice>) {
        let (s, rx) = Scheduler::new(16, pace, None);
        s.configure(Some(w));
        (s, rx)
    }

    /// As [`fast`], with cooldowns and breakers that outlast a test on a
    /// slow machine: one that asserts them open never sees them close.
    fn steady() -> Pace {
        Pace { cooldown: Duration::from_secs(60), breaker_open: Duration::from_secs(60), ..fast() }
    }

    fn ask(group: &str, candidates: &[u8]) -> Ask {
        Ask { group: group.into(), candidates: candidates.iter().map(|n| id(*n)).collect(), pinned: false, overflow: true, out: HashMap::new(), since: Instant::now(), not_before: None, capacity_key: None, spooled: false, existing_sandbox: None }
    }

    fn pinned(group: &str, n: u8) -> Ask {
        Ask { pinned: true, ..ask(group, &[n]) }
    }

    /// A job run in provider `n`'s kept `sandbox`.
    fn followup(group: &str, n: u8, sandbox: &str) -> Ask {
        Ask { existing_sandbox: Some(sandbox.into()), ..pinned(group, n) }
    }

    fn waited(a: Ask, secs: u64) -> Ask {
        Ask { since: Instant::now().checked_sub(Duration::from_secs(secs)).unwrap(), ..a }
    }

    /// Where a grant went and why, by provider letter.
    fn on(g: &Grant) -> (char, PlacementReason) {
        let n = ["sbx_01JD0000000000000000000001", "sbx_01JD0000000000000000000002", "sbx_01JD0000000000000000000003"].iter().position(|x| *x == g.provider.as_str()).unwrap();
        (['A', 'B', 'C'][n], g.reason)
    }

    #[test]
    fn the_hubs_own_jobs_at_once_is_held_to_1_to_64_and_16_by_default() {
        assert_eq!(hub_jobs_at_once(None), 16);
        assert_eq!(hub_jobs_at_once(Some("12")), 12);
        assert_eq!(hub_jobs_at_once(Some(" 3 ")), 3);
        assert_eq!(hub_jobs_at_once(Some("0")), 1);
        assert_eq!(hub_jobs_at_once(Some("500")), 64);
        assert_eq!(hub_jobs_at_once(Some("many")), 16);
        assert_eq!(hub_jobs_at_once(Some("-2")), 16);
    }

    /// Each provider runs its own cap; past it a job overflows when the next
    /// provider's policy lets it, and waits otherwise; a freed slot goes to
    /// the waiting job on the first provider again.
    #[tokio::test]
    async fn each_provider_runs_its_own_cap_and_overflow_follows_its_policy() {
        let w = workspace(None, &[limits(2, OverflowPolicy::AfterWait), limits(2, OverflowPolicy::WhenFull)]);
        let (s, _) = scheduler(&w);
        let mut got = Vec::new();
        for n in 0..4 {
            let mut w = s.ask(ask(&format!("p{n}"), &[1, 2]));
            got.push(w.try_take().expect("room"));
        }
        assert_eq!(got.iter().map(on).collect::<Vec<_>>(), [('A', PlacementReason::Primary), ('A', PlacementReason::Primary), ('B', PlacementReason::Overflow), ('B', PlacementReason::Overflow)]);
        let mut fifth = s.ask(ask("p5", &[1, 2]));
        assert!(fifth.try_take().is_none(), "both full: it waits");
        assert_eq!(s.status()["queued"], 1);
        assert_eq!(s.status()["providers"][0]["running"], 2);
        assert_eq!(s.status()["providers"][0]["queued"], 1, "it waits on A first");
        drop(got.remove(0));
        assert_eq!(on(&fifth.try_take().expect("A's slot is free")), ('A', PlacementReason::Primary));
        assert_eq!(s.status()["queued"], 0);
    }

    /// A job reattached after a restart holds its room at once, past every
    /// cap and ahead of every job waiting, and lets it go with its grant.
    #[tokio::test]
    async fn a_reattached_job_holds_its_room_at_once_and_lets_it_go_with_its_grant() {
        let w = workspace(None, &[limits(1, OverflowPolicy::Never)]);
        let (s, _) = scheduler(&w);
        let mut waiting = s.ask(ask("p0", &[1]));
        let first = waiting.try_take().expect("room");
        // Over A's cap of one: it ran before the hub restarted.
        let attached = s.attach(id(1), "p1".into(), None);
        assert_eq!(on(&attached), ('A', PlacementReason::Pinned));
        assert_eq!(s.status()["providers"][0]["running"], 2);
        assert_eq!(s.running().0, 2);
        drop(first);
        let mut next = s.ask(ask("p2", &[1]));
        assert!(next.try_take().is_none(), "the reattached job still holds A's room");
        drop(attached);
        assert_eq!(on(&next.try_take().expect("its room is let go with its grant")), ('A', PlacementReason::Primary));
    }

    /// A job run in a kept sandbox starts at once whatever holds a fresh
    /// one back: the provider's cap (at it, or past it by jobs reattached),
    /// the workspace's, and the provider out of capacity for every shape or
    /// for its own.
    #[tokio::test]
    async fn a_followup_starts_at_once_past_every_cap_and_cooldown() {
        // At the provider's cap, then past it.
        let (s, _) = scheduler(&workspace(None, &[limits(1, OverflowPolicy::Never)]));
        let _full = s.ask(ask("a", &[1])).try_take().expect("room");
        assert!(s.ask(pinned("b", 1)).try_take().is_none(), "a fresh one waits");
        let first = s.ask(followup("b", 1, "bx_1")).try_take().expect("no slot is needed");
        assert_eq!(on(&first), ('A', PlacementReason::Pinned));
        let _over = [s.attach(id(1), "c".into(), None), s.attach(id(1), "c".into(), None)];
        assert!(s.ask(followup("b", 1, "bx_1")).try_take().is_some(), "over the cap");

        // At the workspace's cap.
        let (s, _) = scheduler(&workspace(Some(1), &[limits(8, OverflowPolicy::Never)]));
        let _full = s.ask(ask("a", &[1])).try_take().expect("room");
        assert!(s.ask(pinned("b", 1)).try_take().is_none(), "a fresh one waits");
        assert!(s.ask(followup("b", 1, "bx_1")).try_take().is_some());

        // Out of capacity: for every job, then for its shape alone.
        let (s, _) = scheduler_paced(&workspace(None, &[limits(8, OverflowPolicy::Never)]), steady());
        s.capacity_exhausted(&id(1));
        assert!(s.ask(pinned("b", 1)).try_take().is_none(), "a fresh one waits");
        assert!(s.ask(followup("b", 1, "bx_1")).try_take().is_some());
        assert_eq!((s.next_wake_for(&pinned("b", 1)).is_some(), s.next_wake_for(&followup("b", 1, "bx_1"))), (true, None), "no cooldown's end is waited for");
        let (s, _) = scheduler_paced(&workspace(None, &[limits(8, OverflowPolicy::Never)]), steady());
        s.capacity_exhausted_for(&id(1), Some("large"));
        assert!(s.ask(shaped(pinned("b", 1), "large")).try_take().is_none(), "a fresh one waits");
        assert!(s.ask(shaped(followup("b", 1, "bx_1"), "large")).try_take().is_some());
        assert_eq!(s.next_wake_for(&shaped(followup("b", 1, "bx_1"), "large")), None);
    }

    /// A job run in a kept sandbox takes no slot from a fresh one, on its
    /// provider or in the workspace, though it is said running; one
    /// reattached after a restart neither.
    #[tokio::test]
    async fn a_followup_takes_no_slot_from_a_fresh_job() {
        for (at_once, max) in [(None, 1), (Some(1), 8)] {
            let (s, _) = scheduler(&workspace(at_once, &[limits(max, OverflowPolicy::Never)]));
            let _asked = s.ask(followup("a", 1, "bx_1")).try_take().expect("room");
            let _attached = s.attach(id(1), "a".into(), Some("bx_1".into()));
            {
                let st = s.state();
                assert_eq!((Scheduler::followup_running_on(&st, &id(1), "bx_1"), Scheduler::cap_running_on(&st, &id(1)), Scheduler::cap_held_all(&st)), (2, 0, 0));
            }
            let _fresh = s.ask(ask("b", &[1])).try_take().expect("the slot is free still");
            let mut next = s.ask(ask("c", &[1]));
            assert!(next.try_take().is_none(), "and one alone");
            // Every one that runs is said running.
            let (status, digest) = (s.status(), s.digest_summary());
            assert_eq!((s.running().0, status["running"].as_u64(), status["providers"][0]["running"].as_u64()), (3, Some(3), Some(3)));
            assert_eq!((digest.running, digest.providers[0].running), (3, 3));
            // The fresh one that waits is held by the cap that holds it.
            assert_eq!(digest.cap_blocked, usize::from(at_once.is_some()));
            let said = s.waiting_on(next.ticket());
            assert_eq!(said, if at_once.is_some() { "1 sandbox jobs run at once" } else { "A runs 1 jobs at once" });
        }
    }

    /// One kept sandbox runs so many follow-ups at once: the next waits for
    /// that sandbox alone, and is told so, while another's start at once
    /// (the same id at another provider is another); it starts as one ends.
    #[tokio::test]
    async fn a_kept_sandbox_runs_so_many_followups_at_once() {
        let pace = Pace { followup_at_once: 2, ..fast() };
        let (s, _) = scheduler_paced(&workspace(Some(1), &[limits(2, OverflowPolicy::Never), limits(1, OverflowPolicy::Never)]), pace);
        // The workspace's one slot is taken; A has room for one more, so of
        // the fresh ones that wait, the cap alone holds one back.
        let _slot = s.ask(ask("z", &[1])).try_take().expect("room");
        let _fresh_waits: Vec<Waiting> = (0..3).map(|n| s.ask(ask(&format!("q{n}"), &[1]))).collect();
        let one = s.ask(followup("a", 1, "bx_1")).try_take().expect("first");
        let _two = s.ask(followup("b", 1, "bx_1")).try_take().expect("second");
        let mut third = s.ask(followup("c", 1, "bx_1"));
        let mut fourth = s.ask(followup("d", 1, "bx_1"));
        assert!(third.try_take().is_none() && fourth.try_take().is_none(), "its two are taken");
        assert_eq!(s.probe(&followup("c", 1, "bx_1")), Probe::Wait);
        assert_eq!(s.waiting_on(third.ticket()), "sandbox `bx_1` runs 2 follow-up jobs at once");
        assert_eq!((s.ahead(third.ticket()), s.ahead(fourth.ticket())), (0, 1), "never behind those waiting for a slot");
        assert_eq!(s.digest_summary().cap_blocked, 1, "no cap holds a follow-up, nor takes one a fresh job's place");
        assert!(s.ask(followup("c", 1, "bx_2")).try_take().is_some(), "another sandbox");
        assert!(s.ask(followup("c", 2, "bx_1")).try_take().is_some(), "another provider's");
        drop(one);
        assert_eq!(on(&third.try_take().expect("one ended")), ('A', PlacementReason::Pinned));
        assert!(fourth.try_take().is_some(), "the third, not kept, ended too");

        // Never none at once.
        let (s, _) = scheduler_paced(&workspace(None, &[limits(1, OverflowPolicy::Never)]), Pace { followup_at_once: 0, ..fast() });
        let _one = s.ask(followup("a", 1, "bx_1")).try_take().expect("one at least");
        let waits = s.ask(followup("a", 1, "bx_1"));
        assert_eq!(s.waiting_on(waits.ticket()), "sandbox `bx_1` runs 1 follow-up job at once");
    }

    /// What else holds a job back holds one run in a kept sandbox too: its
    /// provider removed or failed (told so), when it may ask again, and the
    /// provider passed over as full or paused until then.
    #[tokio::test]
    async fn a_followup_still_waits_for_its_time_and_is_refused_without_its_provider() {
        let (s, _) = scheduler(&workspace(None, &[limits(8, OverflowPolicy::Never)]));
        let soon = Instant::now() + Duration::from_secs(60);
        assert!(s.ask(followup("a", 2, "bx_1")).refused().expect("no such provider").contains("was removed"));
        let out = |out: Out| Ask { out: HashMap::from([(id(1), out)]), ..followup("a", 1, "bx_1") };
        assert!(s.ask(out(Out::Failed)).refused().expect("it failed it").contains("failed it"));
        for held in [out(Out::Full(soon)), out(Out::Paused(soon)), Ask { not_before: Some(soon), ..followup("a", 1, "bx_1") }] {
            assert_eq!(s.probe(&held), Probe::Wait, "{held:?}");
            assert_eq!(s.next_wake_for(&held), Some(soon), "{held:?}");
            let mut waiting = s.ask(held);
            assert!(waiting.try_take().is_none() && waiting.refused().is_none());
            assert_eq!(s.waiting_on(waiting.ticket()), "sandbox `bx_1` takes it in turn");
        }
        let past = Instant::now();
        assert!(s.ask(out(Out::Full(past))).try_take().is_some(), "over: it may again");
    }

    /// A dry run counts jobs on their way by the room each takes: to a
    /// provider's slots never against a job run in a kept sandbox there, to
    /// a kept sandbox only against that one's.
    #[tokio::test]
    async fn a_dry_run_counts_jobs_on_their_way_by_the_room_they_take() {
        let (s, _) = scheduler(&workspace(None, &[limits(2, OverflowPolicy::Never)]));
        let _one = s.ask(ask("a", &[1])).try_take().expect("room");
        let (fresh, on_1, on_2) = (pinned("b", 1), followup("b", 1, "bx_1"), followup("b", 1, "bx_2"));
        for n in [1, 9] {
            let extra = HashMap::from([(id(1), n)]);
            assert_eq!(s.probe_with_extra(&fresh, &extra), Probe::Wait);
            assert_eq!(s.probe_with_extra(&on_1, &extra), Probe::Now(id(1)));
        }
        let probe = |ask: &Ask, on_their_way: usize| s.probe_with_bound(ask, &HashMap::new(), &HashMap::from([((id(1), "bx_1".to_owned()), on_their_way)]));
        assert_eq!(probe(&on_1, DEFAULT_FOLLOWUP_AT_ONCE - 1), Probe::Now(id(1)));
        assert_eq!(probe(&on_1, DEFAULT_FOLLOWUP_AT_ONCE), Probe::Wait, "those on their way fill it");
        assert_eq!(probe(&on_2, DEFAULT_FOLLOWUP_AT_ONCE), Probe::Now(id(1)), "another sandbox");
        assert_eq!(probe(&fresh, DEFAULT_FOLLOWUP_AT_ONCE), Probe::Now(id(1)), "they take no slot");
        // One running there and those on their way are counted together.
        let _runs = s.ask(followup("c", 1, "bx_1")).try_take().expect("room");
        assert_eq!(probe(&on_1, DEFAULT_FOLLOWUP_AT_ONCE - 1), Probe::Wait);
    }

    /// Two projects after one provider's slots: neither the follow-ups one
    /// runs, nor one it has waiting, nor having just been given one, costs
    /// it its turn at a slot.
    #[tokio::test]
    async fn a_projects_followups_never_cost_it_its_turn_at_a_slot() {
        let pace = Pace { followup_at_once: 2, ..fast() };
        let (s, _) = scheduler_paced(&workspace(None, &[limits(2, OverflowPolicy::Never)]), pace);
        let mut b_runs: Vec<Grant> = (0..2).map(|_| s.ask(ask("b", &[1])).try_take().expect("room")).collect();
        // One of A's was reattached after a restart.
        let _a_followups = [s.ask(followup("a", 1, "bx_1")).try_take().expect("its sandbox has room"), s.attach(id(1), "a".into(), Some("bx_1".into()))];
        let mut a_waits_on_its_sandbox = s.ask(waited(followup("a", 1, "bx_1"), 30));
        assert!(a_waits_on_its_sandbox.try_take().is_none());
        // B's backlog came first, and A has one job for a slot.
        let mut backlog: Vec<Waiting> = (0..3).map(|_| s.ask(waited(ask("b", &[1]), 20))).collect();
        let mut a_fresh = s.ask(ask("a", &[1]));
        assert_eq!(s.ahead(a_fresh.ticket()), 0, "A holds no slot, B one or more");
        drop(b_runs.pop());
        let a_runs = a_fresh.try_take().expect("the first slot freed is A's");
        assert!(backlog.iter_mut().all(|w| w.try_take().is_none()));
        drop(a_runs);
        assert!(backlog[0].try_take().is_some(), "then B's");

        // Neither runs any: the one that waited longest goes first, though
        // it was given a follow-up since the other was given anything.
        let (s, _) = scheduler(&workspace(None, &[limits(1, OverflowPolicy::Never)]));
        let holds = s.ask(ask("z", &[1])).try_take().expect("room");
        let mut a_fresh = s.ask(waited(ask("a", &[1]), 20));
        let mut b_fresh = s.ask(waited(ask("b", &[1]), 10));
        drop(s.ask(followup("a", 1, "bx_1")).try_take().expect("room"));
        drop(holds);
        assert!(b_fresh.try_take().is_none());
        assert!(a_fresh.try_take().is_some(), "it waited longest");
    }

    /// A check-in's digest says the queue as `status` counts it, in all and
    /// on each provider, with how long the longest has waited, in one line.
    #[tokio::test]
    async fn the_digest_summary_counts_running_and_queued_per_provider_and_in_all() {
        let w = workspace(Some(3), &[limits(1, OverflowPolicy::Never), limits(2, OverflowPolicy::Never)]);
        let (s, _) = scheduler(&w);
        let empty = s.digest_summary();
        assert_eq!((empty.running, empty.max, empty.queued, empty.longest_wait_s), (0, 3, 0, 0));
        assert_eq!(empty.line(), "Sandbox queue: total 0/3 (0 queued, longest wait 0s) — A 0/1 (0 queued), B 0/2 (0 queued)");
        let mut on_a = s.ask(ask("p1", &[1]));
        let held = on_a.try_take().expect("room on A");
        let mut waiting = s.ask(waited(ask("p2", &[1]), 40));
        assert!(waiting.try_take().is_none(), "A is full");
        let digest = s.digest_summary();
        assert_eq!((digest.running, digest.queued), (1, 1));
        assert!(digest.longest_wait_s >= 40, "{digest:?}");
        let a = &digest.providers[0];
        assert_eq!((a.name.as_str(), a.running, a.max, a.queued), ("A", 1, 1, 1));
        assert_eq!((digest.providers[1].running, digest.providers[1].queued), (0, 0));
        assert_eq!(s.status()["queued"], digest.queued);
        assert!(digest.line().starts_with("Sandbox queue: total 1/3 (1 queued, longest wait 4"), "{}", digest.line());
        assert!(digest.line().contains("A 1/1 (1 queued, longest wait 4"), "{}", digest.line());
        drop(held);
    }

    /// `after_wait`: a job overflows past a busy provider once it waited its
    /// time; `never` takes no overflow; a job with `overflow: false` waits.
    #[tokio::test]
    async fn after_wait_never_and_a_jobs_own_no_overflow() {
        let w = workspace(None, &[limits(1, OverflowPolicy::AfterWait), ProviderJobLimits { overflow_wait_s: Some(90), ..limits(4, OverflowPolicy::AfterWait) }, limits(4, OverflowPolicy::Never)]);
        let (s, _) = scheduler(&w);
        let _busy = s.ask(ask("a", &[1, 2, 3])).try_take().unwrap();
        assert!(s.ask(ask("b", &[1, 2, 3])).try_take().is_none(), "fresh: it waits for A");
        let mut old = s.ask(waited(ask("c", &[1, 2, 3]), 91));
        assert_eq!(on(&old.try_take().expect("waited past 90s")), ('B', PlacementReason::Overflow));
        assert!(s.ask(waited(ask("d", &[1, 3]), 3_600)).try_take().is_none(), "C never takes overflow");
        assert!(s.ask(waited(Ask { overflow: false, ..ask("e", &[1, 2]) }, 3_600)).try_take().is_none(), "the job never overflows");
    }

    /// A job pinned to a provider waits on that provider alone: never behind
    /// jobs queued for another, and never taking another's freed slot.
    #[tokio::test]
    async fn a_pinned_job_never_waits_behind_another_providers_line() {
        let w = workspace(None, &[limits(1, OverflowPolicy::Never), limits(1, OverflowPolicy::Never)]);
        let (s, _) = scheduler(&w);
        let a = s.ask(ask("x", &[1])).try_take().unwrap();
        let mut line: Vec<Waiting> = (0..5).map(|n| s.ask(ask(&format!("q{n}"), &[1]))).collect();
        assert!(line.iter_mut().all(|w| w.try_take().is_none()), "A is full");
        let b = s.ask(pinned("y", 2)).try_take().expect("B has room: nothing ahead of it on B");
        assert_eq!(on(&b), ('B', PlacementReason::Pinned));
        let mut next_b = s.ask(pinned("z", 2));
        assert!(next_b.try_take().is_none());
        drop(a);
        assert!(next_b.try_take().is_none(), "A's freed slot is A's line's");
        assert!(line[0].try_take().is_some());
        drop(b);
        assert!(next_b.try_take().is_some());
    }

    /// The workspace's cap holds across providers and is changed in place:
    /// raised, a waiting job starts at once.
    #[tokio::test]
    async fn the_workspace_cap_holds_across_providers_and_changes_without_a_restart() {
        let mut w = workspace(Some(2), &[limits(8, OverflowPolicy::WhenFull), limits(8, OverflowPolicy::WhenFull)]);
        let (s, _) = scheduler(&w);
        let _one = s.ask(ask("a", &[1, 2])).try_take().unwrap();
        let _two = s.ask(pinned("b", 2)).try_take().unwrap();
        let mut third = s.ask(ask("c", &[1, 2]));
        assert!(third.try_take().is_none(), "2 at once across both");
        assert!(s.waiting_on(third.ticket()).contains("2 sandbox jobs run at once"), "{}", s.waiting_on(third.ticket()));
        w.sandbox_jobs.at_once = Some(JobCap::Count(3));
        s.configure(Some(&w));
        assert_eq!(on(&third.try_take().expect("the cap rose")), ('A', PlacementReason::Primary));
        assert_eq!(s.status()["max"], 3);
        assert_eq!(s.status()["max_set"], true);
        // Back to the hub's default.
        w.sandbox_jobs.at_once = None;
        s.configure(Some(&w));
        assert_eq!(s.status()["max"], 16);
    }

    /// Waiting jobs are served round-robin by project: a project with many
    /// queued never holds back another's first.
    #[tokio::test]
    async fn waiting_jobs_are_served_round_robin_by_project() {
        let w = workspace(Some(1), &[limits(8, OverflowPolicy::Never)]);
        let (s, _) = scheduler(&w);
        let mut running = s.ask(ask("z", &[1])).try_take().unwrap();
        let mut x: Vec<Waiting> = (0..3).map(|_| s.ask(ask("x", &[1]))).collect();
        let mut y = s.ask(ask("y", &[1]));
        assert_eq!(s.ahead(y.ticket()), 1, "y's first is second in line: after x's oldest");
        let mut order = Vec::new();
        for _ in 0..4 {
            drop(running);
            running = if let Some(g) = x[0].try_take() {
                order.push("x0");
                g
            } else if let Some(g) = y.try_take() {
                order.push("y0");
                g
            } else if let Some(g) = x[1].try_take() {
                order.push("x1");
                g
            } else if let Some(g) = x[2].try_take() {
                order.push("x2");
                g
            } else {
                panic!("none started: {order:?}");
            };
        }
        assert_eq!(order, ["x0", "y0", "x1", "x2"]);
        x.clear();
    }

    /// A provider out of capacity cools down: other jobs go past it at once
    /// (overflow, whatever its wait), one pinned to it waits for the cooldown
    /// to end and then starts.
    #[tokio::test]
    async fn a_provider_out_of_capacity_cools_down_and_jobs_go_past_it() {
        let w = workspace(None, &[limits(8, OverflowPolicy::AfterWait), limits(8, OverflowPolicy::AfterWait)]);
        let (s, _) = scheduler(&w);
        s.capacity_exhausted(&id(1));
        assert_eq!(on(&s.ask(ask("a", &[1, 2])).try_take().expect("past A at once")), ('B', PlacementReason::Overflow));
        let mut pinned_a = s.ask(pinned("b", 1));
        assert!(pinned_a.try_take().is_none(), "A cools down");
        assert!(s.waiting_on(pinned_a.ticket()).contains("A is out of capacity"));
        assert!(s.status()["providers"][0]["cooling_s"].is_u64() || s.status()["providers"][0]["cooling_s"].is_null());
        tokio::time::sleep(Duration::from_millis(80)).await;
        s.configure(Some(&w));
        assert_eq!(on(&pinned_a.try_take().expect("cooled down")), ('A', PlacementReason::Pinned));
    }

    /// Failures in a row open a provider's breaker: the member is told once,
    /// jobs fail over past it, and a success closes it.
    #[tokio::test]
    async fn failures_in_a_row_open_a_breaker_that_is_said_once() {
        let w = workspace(None, &[limits(8, OverflowPolicy::AfterWait), limits(8, OverflowPolicy::Never)]);
        // Open for a minute: never closed by time on a slow machine before
        // the asks below see it open.
        let (s, mut notices) = scheduler_paced(&w, steady());
        s.failed(&id(1));
        s.failed(&id(1));
        assert!(notices.try_recv().is_err(), "two is not yet a breaker");
        assert_eq!(on(&s.ask(ask("a", &[1, 2])).try_take().unwrap()), ('A', PlacementReason::Primary));
        s.failed(&id(1));
        let said = notices.try_recv().expect("said once it opened");
        assert!(said.text.starts_with("A failed 3 sandbox jobs in a row.") && said.text.contains("fail over to the next provider"), "{}", said.text);
        s.failed(&id(1));
        assert!(notices.try_recv().is_err(), "said once while open");
        // Failover is not overflow: `never` does not hold it back.
        assert_eq!(on(&s.ask(ask("b", &[1, 2])).try_take().unwrap()), ('B', PlacementReason::Failover));
        assert_eq!(s.status()["providers"][0]["skipped_after_failures"], true);
        // A job pinned to it still tries it, and its command having run there
        // closes the breaker.
        let pinned_c = s.ask(pinned("c", 1)).try_take().unwrap();
        assert_eq!(on(&pinned_c), ('A', PlacementReason::Pinned));
        s.succeeded_since(&id(1), pinned_c.at);
        assert_eq!(on(&s.ask(ask("d", &[1, 2])).try_take().unwrap()), ('A', PlacementReason::Primary));
        // A job's own failure on a provider: the next, as failover.
        let failed_here = Ask { out: HashMap::from([(id(1), Out::Failed)]), ..ask("e", &[1, 2]) };
        assert_eq!(on(&s.ask(failed_here).try_take().unwrap()), ('B', PlacementReason::Failover));
    }

    /// A job given a provider before newer failures there ends long after:
    /// its success is older than they are, so the breaker they opened stays
    /// open and their count stands; a job given it after them closes it.
    #[tokio::test]
    async fn a_long_job_ending_never_closes_a_breaker_opened_after_it_was_given_its_provider() {
        let w = workspace(None, &[limits(8, OverflowPolicy::WhenFull), limits(8, OverflowPolicy::WhenFull)]);
        let (s, _) = scheduler_paced(&w, steady());
        let long = s.ask(ask("a", &[1, 2])).try_take().unwrap();
        assert_eq!(on(&long), ('A', PlacementReason::Primary));
        tokio::time::sleep(Duration::from_millis(5)).await;
        for _ in 0..3 {
            s.failed(&id(1));
        }
        assert!(s.breaker_open(&id(1)));
        s.succeeded_since(&id(1), long.at);
        assert!(s.breaker_open(&id(1)), "the newer failures stand");
        assert_eq!(on(&s.ask(ask("b", &[1, 2])).try_take().unwrap()), ('B', PlacementReason::Failover));
        // A job given it after them: its command having run closes it.
        tokio::time::sleep(Duration::from_millis(5)).await;
        let later = s.ask(pinned("c", 1)).try_take().unwrap();
        s.succeeded_since(&id(1), later.at);
        assert!(!s.breaker_open(&id(1)), "a job given it after the failures closes it");
        s.failed(&id(1));
        s.failed(&id(1));
        assert!(!s.breaker_open(&id(1)), "its count started again");
        s.failed(&id(1));
        assert!(s.breaker_open(&id(1)));
    }

    /// Where a job turned away by a provider may go next: the first
    /// provider it did not pass over and that may take it as it asks now,
    /// room or not; else why each later one was skipped, in order, never
    /// naming those it passed over itself.
    #[tokio::test]
    async fn elsewhere_names_the_next_provider_or_why_each_later_one_was_skipped() {
        let budget = |l: ProviderJobLimits| ProviderJobLimits { daily_minutes: Some(1), ..l };
        let failed_on = |ids: &[u8], a: Ask| Ask { out: ids.iter().map(|n| (id(*n), Out::Failed)).collect(), ..a };
        let full_on = |n: u8, a: Ask| Ask { out: HashMap::from([(id(n), Out::Full(Instant::now() + Duration::from_secs(60)))]), ..a };
        let err = |r: Result<SandboxProviderId, Vec<String>>| r.expect_err("nowhere else");

        // Room or not: the next healthy one, at its cap.
        let w = workspace(None, &[limits(8, OverflowPolicy::WhenFull), limits(1, OverflowPolicy::WhenFull)]);
        let (s, _) = scheduler_paced(&w, steady());
        let _busy = s.ask(pinned("x", 2)).try_take().unwrap();
        assert_eq!(s.elsewhere(&failed_on(&[1], ask("a", &[1, 2]))), Ok(id(2)));
        // Pinned: never elsewhere, and nothing to say.
        assert_eq!(s.elsewhere(&failed_on(&[1], pinned("a", 1))), Err(Vec::new()));
        // Every one passed over by the job itself: none named.
        assert_eq!(s.elsewhere(&failed_on(&[1, 2], ask("a", &[1, 2]))), Err(Vec::new()));

        // Its breaker open.
        let (s, _) = scheduler_paced(&w, steady());
        for _ in 0..3 {
            s.failed(&id(2));
        }
        assert_eq!(err(s.elsewhere(&failed_on(&[1], ask("a", &[1, 2])))), vec!["B is skipped for now after failing jobs in a row".to_owned()]);

        // Out of capacity, cooling down.
        let (s, _) = scheduler_paced(&w, steady());
        s.capacity_exhausted(&id(2));
        assert_eq!(err(s.elsewhere(&failed_on(&[1], ask("a", &[1, 2])))), vec!["B is out of capacity for now".to_owned()]);

        // Removed while the job waited.
        assert_eq!(err(s.elsewhere(&failed_on(&[1], ask("a", &[1, 3])))), vec!["a sandbox provider it may run on was removed".to_owned()]);

        // Past a full one it would be overflow: the job's own flag, the
        // provider's policy, its spent minutes.
        let (s, _) = scheduler_paced(&w, steady());
        assert_eq!(err(s.elsewhere(&full_on(1, Ask { overflow: false, ..ask("a", &[1, 2]) }))), vec!["B takes no overflow for this job (`overflow: false`)".to_owned()]);
        let never = workspace(None, &[limits(8, OverflowPolicy::WhenFull), limits(8, OverflowPolicy::Never)]);
        let (s, _) = scheduler_paced(&never, steady());
        assert_eq!(err(s.elsewhere(&full_on(1, ask("a", &[1, 2])))), vec!["B takes no overflow".to_owned()]);
        // Past one that failed it is failover: `never` holds it not back.
        assert_eq!(s.elsewhere(&failed_on(&[1], ask("a", &[1, 2]))), Ok(id(2)));
        let spent = workspace(None, &[limits(8, OverflowPolicy::WhenFull), budget(limits(8, OverflowPolicy::WhenFull))]);
        let (s, _) = scheduler_paced(&spent, steady());
        s.count_minutes(&id(2), 5.0);
        assert_eq!(err(s.elsewhere(&full_on(1, ask("a", &[1, 2])))), vec!["B used its daily sandbox job minutes".to_owned()]);
        assert_eq!(err(s.elsewhere(&failed_on(&[1], ask("a", &[1, 2])))), vec!["B used its daily sandbox job minutes".to_owned()], "failover holds to a spent budget too");

        // Several later ones: each said, in order.
        let three = workspace(None, &[limits(8, OverflowPolicy::WhenFull), limits(8, OverflowPolicy::WhenFull), budget(limits(8, OverflowPolicy::WhenFull))]);
        let (s, _) = scheduler_paced(&three, steady());
        for _ in 0..3 {
            s.failed(&id(2));
        }
        s.count_minutes(&id(3), 5.0);
        assert_eq!(err(s.elsewhere(&failed_on(&[1], ask("a", &[1, 2, 3])))), vec!["B is skipped for now after failing jobs in a row".to_owned(), "C used its daily sandbox job minutes".to_owned()]);
    }

    /// A provider's minute budget: the member is told at 50%, 80% and 100%
    /// (each once), and at 100% it takes no more overflow.
    #[tokio::test]
    async fn a_minute_budget_warns_at_50_80_and_100_and_then_stops_overflow() {
        let budget = ProviderJobLimits { daily_minutes: Some(10), ..limits(8, OverflowPolicy::WhenFull) };
        let w = workspace(None, &[limits(1, OverflowPolicy::Never), budget]);
        let (s, mut notices) = scheduler(&w);
        let _a = s.ask(ask("a", &[1, 2])).try_take().unwrap();
        let wall = crate::now_ms();
        let used = |s: &Scheduler, min: f64| {
            let mut st = s.state();
            let (day, month) = periods(wall, "UTC");
            st.used.day = day;
            st.used.month = month;
            st.used.day_s.insert(id(2).to_string(), min * 60.0);
        };
        let said = |s: &Scheduler, notices: &mut mpsc::UnboundedReceiver<Notice>| {
            let got = {
                let mut st = s.state();
                s.count(&mut st, Instant::now(), wall)
            };
            s.post(got);
            let mut out = Vec::new();
            while let Ok(n) = notices.try_recv() {
                out.push(n.text);
            }
            out
        };
        used(&s, 4.0);
        assert!(said(&s, &mut notices).is_empty());
        used(&s, 5.0);
        assert_eq!(said(&s, &mut notices), ["B has used 50% of its daily sandbox job minutes (5 of 10 min). At 100% it stops taking overflow or failover jobs."]);
        assert!(said(&s, &mut notices).is_empty(), "said once");
        used(&s, 8.2);
        assert_eq!(said(&s, &mut notices), ["B has used 80% of its daily sandbox job minutes (8 of 10 min). At 100% it stops taking overflow or failover jobs."]);
        let mut before = s.ask(ask("b", &[1, 2]));
        assert_eq!(on(&before.try_take().unwrap()), ('B', PlacementReason::Overflow), "under budget: it overflows");
        used(&s, 10.0);
        assert_eq!(said(&s, &mut notices), ["B used its daily sandbox job minutes (10 of 10 min). It takes no more overflow or failover jobs this period: they wait for the providers ahead of it. Jobs pinned to it still run."]);
        assert_eq!(s.status()["providers"][1]["over_budget"], true);
        assert!(s.ask(ask("c", &[1, 2])).try_take().is_none(), "spent: no more overflow");
        assert_eq!(on(&s.ask(pinned("d", 2)).try_take().unwrap()), ('B', PlacementReason::Pinned), "a job pinned to it still runs");
        // A new day: counted from nothing again.
        let next_day = wall + 86_400_000;
        let fresh = {
            let mut st = s.state();
            s.count(&mut st, Instant::now(), next_day)
        };
        assert!(fresh.is_empty());
        assert!(s.state().used.day_s.get(id(2).as_str()).copied().unwrap_or(0.0) < 60.0);
    }

    /// Minutes are counted while a job holds its provider and kept on disk.
    #[tokio::test]
    async fn minutes_used_are_counted_and_kept_across_a_restart() {
        let dir = std::env::temp_dir().join(format!("pill-placement-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let file = dir.join("sandbox-minutes.json");
        let w = workspace(None, &[limits(8, OverflowPolicy::WhenFull)]);
        let (s, _) = Scheduler::new(16, fast(), Some(file.clone()));
        s.configure(Some(&w));
        let grant = s.ask(ask("a", &[1])).try_take().unwrap();
        tokio::time::sleep(Duration::from_millis(120)).await;
        drop(grant);
        let kept: Used = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        let secs = kept.day_s.get(id(1).as_str()).copied().unwrap_or(0.0);
        assert!(secs >= 0.1, "{secs}");
        let (again, _) = Scheduler::new(16, fast(), Some(file));
        assert_eq!(again.state().used.day_s.get(id(1).as_str()).copied(), Some(secs));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A job that stops waiting leaves the line: the jobs behind it move up.
    #[tokio::test]
    async fn a_job_that_stops_waiting_leaves_the_line() {
        let w = workspace(Some(1), &[limits(8, OverflowPolicy::Never)]);
        let (s, _) = scheduler(&w);
        let running = s.ask(ask("a", &[1])).try_take().unwrap();
        let first = s.ask(ask("b", &[1]));
        let mut second = s.ask(ask("c", &[1]));
        assert_eq!(s.ahead(second.ticket()), 1);
        drop(first);
        assert_eq!(s.ahead(second.ticket()), 0);
        drop(running);
        let granted = second.try_take();
        assert!(granted.is_some());
        assert_eq!(s.running().0, 1);
        drop(granted);
        assert_eq!(s.running().0, 0, "let go with its grant");
    }

    /// B122: a waiting job said to run next (`queue.run_next`) goes ahead
    /// of every other waiting job, whatever its project's turn, the latest
    /// said first; it still waits for room (the cap holds), and a ticket
    /// that waits no more (given a provider, or gone) is not put anywhere.
    #[tokio::test]
    async fn a_job_said_to_run_next_goes_first_the_latest_said_first() {
        let w = workspace(Some(1), &[limits(8, OverflowPolicy::Never)]);
        let (s, _) = scheduler(&w);
        let running = s.ask(ask("z", &[1])).try_take().unwrap();
        let mut x = s.ask(ask("x", &[1]));
        let mut x2 = s.ask(ask("x", &[1]));
        let mut y = s.ask(ask("y", &[1]));
        assert_eq!((s.ahead(x.ticket()), s.ahead(y.ticket()), s.ahead(x2.ticket())), (0, 1, 2), "fair order before");
        assert!(s.run_next(x2.ticket()));
        assert_eq!((s.ahead(x2.ticket()), s.ahead(x.ticket()), s.ahead(y.ticket())), (0, 1, 2), "x2 first, the rest as they were");
        assert!(x2.try_take().is_none(), "said to run next, it still waits for room: the workspace runs 1");
        assert!(s.run_next(y.ticket()));
        assert_eq!((s.ahead(y.ticket()), s.ahead(x2.ticket()), s.ahead(x.ticket())), (0, 1, 2), "the latest said first");
        drop(running);
        let y_runs = y.try_take().expect("y takes the room freed");
        assert!(x.try_take().is_none() && x2.try_take().is_none());
        assert!(!s.run_next(y.ticket()), "given a provider, it waits no more");
        drop(y_runs);
        let x2_runs = x2.try_take().expect("x2 next, ahead of x");
        assert!(x.try_take().is_none());
        let gone = x.ticket();
        drop(x);
        assert!(!s.run_next(gone), "gone from the line, it is put nowhere");
        assert!(s.state().first.is_empty(), "every mark let go with its ticket");
        drop(x2_runs);
    }

    /// The run loop reads the workspace again and starts what a change lets
    /// start, with nothing else waking it.
    #[tokio::test]
    async fn the_run_loop_takes_up_a_change_without_a_restart() {
        let w = workspace(Some(1), &[limits(8, OverflowPolicy::Never)]);
        let (s, _) = scheduler(&w);
        let shared = Arc::new(Mutex::new(w.clone()));
        let read = {
            let shared = shared.clone();
            move || {
                let w = shared.lock().unwrap().clone();
                async move { Some(w) }
            }
        };
        tokio::spawn(s.clone().run(read));
        let _running = s.ask(ask("a", &[1])).try_take().unwrap();
        let mut waiting = s.ask(ask("b", &[1]));
        assert!(waiting.try_take().is_none());
        shared.lock().unwrap().sandbox_jobs.at_once = Some(JobCap::Count(2));
        let got = tokio::time::timeout(Duration::from_secs(2), waiting.granted()).await.expect("started once the cap rose");
        assert!(got.is_ok());
    }

    /// A reader of the workspace for the run loop, as `w` is now.
    fn reading(w: &Workspace) -> impl Fn() -> std::future::Ready<Option<Workspace>> {
        let w = w.clone();
        move || std::future::ready(Some(w.clone()))
    }

    /// The run loop, idle, is woken by a job asking: a job that waited out
    /// `after_wait` overflows on time with nothing else calling the
    /// scheduler (no release, no status read, no limit change).
    #[tokio::test]
    async fn an_idle_run_loop_overflows_a_waiting_job_on_time() {
        let w = workspace(None, &[limits(1, OverflowPolicy::Never), ProviderJobLimits { overflow_wait_s: Some(1), ..limits(1, OverflowPolicy::AfterWait) }]);
        let (s, _) = Scheduler::new(16, Pace { tick: Duration::from_secs(60), ..fast() }, None);
        tokio::spawn(s.clone().run(reading(&w)));
        // Parked idle in `wake.notified()`.
        tokio::time::sleep(Duration::from_millis(50)).await;
        let _first = s.ask(ask("a", &[1, 2])).try_take().expect("A has room");
        let mut second = s.ask(ask("b", &[1, 2]));
        assert!(second.try_take().is_none(), "fresh: it waits for A");
        let got = tokio::time::timeout(Duration::from_secs(3), second.granted()).await.expect("overflowed within 3s").expect("granted");
        assert_eq!(on(&got), ('B', PlacementReason::Overflow));
    }

    /// A job turned away by a provider out of capacity, with nowhere else
    /// it may go, is given that provider again once it cooled down: it
    /// never overflows when it says it must not, nor onto a `never`.
    #[tokio::test]
    async fn a_job_turned_away_for_capacity_gets_the_provider_back_after_its_cooldown() {
        for (second, job_overflows) in [(OverflowPolicy::WhenFull, false), (OverflowPolicy::Never, true)] {
            let w = workspace(None, &[limits(8, OverflowPolicy::AfterWait), limits(8, second)]);
            let (s, _) = scheduler(&w);
            let until = s.capacity_exhausted(&id(1));
            let turned = Ask { overflow: job_overflows, out: HashMap::from([(id(1), Out::Full(until))]), ..ask("a", &[1, 2]) };
            assert_eq!(s.elsewhere(&turned).ok(), None, "nowhere else: it asks again with backoff");
            let mut again = s.ask(turned);
            assert!(again.try_take().is_none() && again.refused().is_none(), "A cools down");
            tokio::time::sleep(Duration::from_millis(80)).await;
            s.configure(Some(&w));
            assert_eq!(on(&again.try_take().expect("A again once cooled")), ('A', PlacementReason::Primary), "{second:?}");
        }
    }

    /// One provider failed the job, the other turned it away for capacity:
    /// nowhere else now, and once the second cooled down it runs there as
    /// failover, never on the one that failed.
    #[tokio::test]
    async fn a_job_failed_on_one_and_turned_away_by_the_other_waits_for_the_other() {
        let w = workspace(None, &[limits(8, OverflowPolicy::AfterWait), limits(8, OverflowPolicy::AfterWait)]);
        let (s, _) = scheduler(&w);
        let until = s.capacity_exhausted(&id(2));
        let turned = Ask { out: HashMap::from([(id(1), Out::Failed), (id(2), Out::Full(until))]), ..ask("a", &[1, 2]) };
        assert_eq!(s.elsewhere(&turned).ok(), None);
        let mut again = s.ask(turned);
        assert!(again.try_take().is_none());
        tokio::time::sleep(Duration::from_millis(80)).await;
        s.configure(Some(&w));
        assert_eq!(on(&again.try_take().expect("B once cooled")), ('B', PlacementReason::Failover));
        // Somewhere else to go: the provider behind one out of capacity.
        let until = s.capacity_exhausted(&id(1));
        assert_eq!(s.elsewhere(&Ask { out: HashMap::from([(id(1), Out::Full(until))]), ..ask("b", &[1, 2]) }).ok(), Some(id(2)));
    }

    /// A, B (room by their caps) and C (one job, held): the scheduler, C's
    /// holder and a job A and B turned away for capacity, their cooldowns
    /// over, that waits.
    fn turned_away_by_a_and_b(w: &Workspace) -> (Arc<Scheduler>, Grant, Waiting) {
        let (s, _) = scheduler_paced(w, steady());
        let holder = s.ask(pinned("holder", 3)).try_take().expect("C has room");
        let over = Instant::now();
        let mut waiting = s.ask(Ask { out: HashMap::from([(id(1), Out::Full(over)), (id(2), Out::Full(over))]), ..ask("a", &[1, 2, 3]) });
        // The run loop's ticks past the cooldowns.
        for _ in 0..3 {
            s.configure(Some(w));
        }
        assert!(waiting.try_take().is_none() && waiting.refused().is_none(), "it waits");
        (s, holder, waiting)
    }

    /// A job two providers turned away for capacity waits for the third, at
    /// its cap, past their cooldowns: never given back to one with room by
    /// its cap alone, it is said to wait on the third, and runs there.
    #[tokio::test]
    async fn a_job_turned_away_for_capacity_waits_for_the_next_past_the_cooldown() {
        let w = workspace(None, &[limits(8, OverflowPolicy::AfterWait), limits(8, OverflowPolicy::WhenFull), limits(1, OverflowPolicy::AfterWait)]);
        let (s, holder, mut waiting) = turned_away_by_a_and_b(&w);
        assert_eq!(s.waiting_on(waiting.ticket()), "C runs 1 jobs at once");
        assert_eq!(s.digest_summary().providers.iter().map(|p| p.queued).collect::<Vec<_>>(), [0, 0, 1]);
        assert_eq!(s.status()["providers"].as_array().unwrap().iter().map(|p| p["queued"].as_u64().unwrap()).collect::<Vec<_>>(), [0, 0, 1]);
        // A job neither turned away still runs on A.
        assert_eq!(on(&s.ask(ask("b", &[1, 2, 3])).try_take().expect("A has room")), ('A', PlacementReason::Primary));
        drop(holder);
        assert_eq!(on(&waiting.try_take().expect("C's slot is free")), ('C', PlacementReason::Overflow));
    }

    /// Only one at its cap *behind* a provider that turned the job away
    /// holds it back from that one: past its cooldown the job overflows to
    /// it from the line of one ahead, as any newer job would.
    #[tokio::test]
    async fn a_job_turned_away_is_held_back_only_by_one_at_its_cap_behind() {
        let (over, later) = (Instant::now(), Instant::now() + Duration::from_secs(60));
        let overflow = |c: char| Some((c, PlacementReason::Overflow));
        // Those at their cap, those that turned it away and until when,
        // where it goes, and the one it is said to wait for.
        let cases = [
            (vec![1], vec![(2, over)], overflow('B'), ""),
            (vec![1], vec![(2, later)], None, "A runs 1 jobs at once"),
            (vec![1, 3], vec![(2, over)], None, "A runs 1 jobs at once"),
            (vec![2], vec![(1, over), (3, over)], overflow('C'), ""),
            (vec![2], vec![(1, over), (3, later)], None, "B runs 1 jobs at once"),
            (vec![3], vec![(1, over), (2, over)], None, "C runs 1 jobs at once"),
        ];
        for (at_cap, full, goes, waits_on) in cases {
            let w = workspace(None, &[1, 2, 3].map(|n| limits(if at_cap.contains(&n) { 1 } else { 8 }, OverflowPolicy::WhenFull)));
            let (s, _) = scheduler_paced(&w, steady());
            let _holders: Vec<Grant> = at_cap.iter().map(|n| s.ask(pinned("holder", *n)).try_take().expect("room")).collect();
            // The third is one of its providers only in the cases with it.
            let candidates: Vec<u8> = (1..=3).filter(|n| at_cap.contains(n) || full.iter().any(|(f, _)| f == n)).collect();
            let mut waiting = s.ask(Ask { out: full.iter().map(|(n, until)| (id(*n), Out::Full(*until))).collect(), ..ask("a", &candidates) });
            for _ in 0..3 {
                s.configure(Some(&w));
            }
            let case = format!("at their cap {at_cap:?}, turned away by {full:?}");
            if goes.is_none() {
                assert_eq!(s.waiting_on(waiting.ticket()), waits_on, "{case}");
            }
            assert_eq!(waiting.try_take().map(|g| on(&g)), goes, "{case}");
        }
    }

    /// A job past providers skipped after failures or cooling down is said to
    /// wait on the one after them at its cap, whether one turned it away or
    /// none did; with none after them, on the first of them.
    #[tokio::test]
    async fn a_job_past_failing_or_cooling_providers_is_said_to_wait_on_the_one_at_its_cap() {
        let w = workspace(None, &[limits(8, OverflowPolicy::AfterWait), limits(8, OverflowPolicy::WhenFull), limits(1, OverflowPolicy::AfterWait)]);
        for failing in [true, false] {
            for turned_away in [true, false] {
                let (s, _) = scheduler_paced(&w, steady());
                let _holder = s.ask(pinned("holder", 3)).try_take().expect("C has room");
                let skip = |n: u8| match failing {
                    true => (0..s.pace().breaker_after).for_each(|_| s.failed(&id(n))),
                    false => {
                        s.capacity_exhausted(&id(n));
                    }
                };
                skip(1);
                let mut out = HashMap::new();
                if turned_away {
                    out.insert(id(2), Out::Full(Instant::now()));
                } else {
                    skip(2);
                }
                let mut waiting = s.ask(Ask { out: out.clone(), ..ask("a", &[1, 2, 3]) });
                let case = format!("failing: {failing}, turned away: {turned_away}");
                assert!(waiting.try_take().is_none() && waiting.refused().is_none(), "{case}");
                assert_eq!(s.waiting_on(waiting.ticket()), "C runs 1 jobs at once", "{case}");
                assert_eq!(s.digest_summary().providers.iter().map(|p| p.queued).collect::<Vec<_>>(), [0, 0, 1], "{case}");
                let alone = s.ask(ask("b", &[1]));
                assert!(s.waiting_on(alone.ticket()).starts_with("A "), "{case}: {}", s.waiting_on(alone.ticket()));
            }
        }
    }

    /// The one it waits for may take it no more: it asks one that turned it
    /// away again, its cooldown over, rather than wait for ever.
    #[tokio::test]
    async fn a_job_turned_away_for_capacity_goes_back_once_no_other_may_take_it() {
        for gone in ["removed", "never", "spent", "failing", "cooling"] {
            let third = ProviderJobLimits { daily_minutes: Some(10), ..limits(1, OverflowPolicy::WhenFull) };
            let mut w = workspace(None, &[limits(8, OverflowPolicy::AfterWait), limits(8, OverflowPolicy::WhenFull), third]);
            let (s, _holder, mut waiting) = turned_away_by_a_and_b(&w);
            w.rev = pill_proto::Revision(2);
            match gone {
                "removed" => w.sandbox_providers.retain(|p| p.id != id(3)),
                "never" => {
                    w.sandbox_jobs.providers.insert(id(3), limits(1, OverflowPolicy::Never));
                }
                "spent" => s.count_minutes(&id(3), 10.0),
                "failing" => (0..s.pace().breaker_after).for_each(|_| s.failed(&id(3))),
                _ => {
                    s.capacity_exhausted(&id(3));
                }
            }
            s.configure(Some(&w));
            assert_eq!(on(&waiting.try_take().unwrap_or_else(|| panic!("C {gone}: A again"))), ('A', PlacementReason::Primary), "{gone}");
        }
        // Nor while C is taken as paused.
        let w = workspace(None, &[limits(8, OverflowPolicy::AfterWait), limits(8, OverflowPolicy::WhenFull), limits(1, OverflowPolicy::WhenFull)]);
        let (s, _) = scheduler(&w);
        let over = Instant::now();
        let paused = Ask { out: HashMap::from([(id(1), Out::Full(over)), (id(2), Out::Full(over)), (id(3), Out::Paused(over + Duration::from_secs(60)))]), ..ask("a", &[1, 2, 3]) };
        assert_eq!(on(&s.ask(paused).try_take().expect("A again")), ('A', PlacementReason::Primary));
        // Nor does one that takes no overflow wait for C.
        let w = workspace(None, &[limits(8, OverflowPolicy::AfterWait), limits(8, OverflowPolicy::WhenFull), limits(1, OverflowPolicy::WhenFull)]);
        let (s, _) = scheduler(&w);
        let own = Ask { overflow: false, out: HashMap::from([(id(1), Out::Full(Instant::now()))]), ..ask("a", &[1, 3]) };
        assert_eq!(on(&s.ask(own).try_take().expect("A again")), ('A', PlacementReason::Primary));
    }

    /// Every provider turned the job away for capacity: nowhere else, though
    /// an earlier one's cooldown ended while a later one took long to say
    /// so. One not yet asked is still somewhere to go.
    #[tokio::test]
    async fn elsewhere_never_names_one_that_turned_the_job_away_though_its_cooldown_is_over() {
        let w = workspace(None, &[limits(8, OverflowPolicy::WhenFull), limits(8, OverflowPolicy::WhenFull), limits(8, OverflowPolicy::WhenFull)]);
        let (s, _) = scheduler(&w);
        let (over, later) = (Instant::now(), Instant::now() + Duration::from_secs(60));
        let mut turned = Ask { out: HashMap::from([(id(1), Out::Full(over)), (id(2), Out::Full(over))]), ..ask("a", &[1, 2, 3]) };
        assert_eq!(s.elsewhere(&turned), Ok(id(3)));
        turned.out.insert(id(3), Out::Full(later));
        assert_eq!(s.elsewhere(&turned), Err(Vec::new()));
        turned.out.insert(id(3), Out::Failed);
        assert_eq!(s.elsewhere(&turned), Err(Vec::new()));
    }

    /// A group whose job was given a provider that then turned it away keeps
    /// its place: it goes ahead of one asking after it, where a job that ran
    /// would have put it behind.
    #[tokio::test]
    async fn a_grant_nothing_ran_for_never_costs_its_group_its_turn() {
        for (ran, first) in [(false, "a"), (true, "b")] {
            let w = workspace(None, &[limits(1, OverflowPolicy::Never)]);
            let (s, _) = scheduler(&w);
            let given = s.ask(ask("a", &[1])).try_take().expect("room");
            if ran {
                drop(given);
            } else {
                given.discard_unstarted();
            }
            assert_eq!(s.running().0, 0, "its room is let go");
            let holder = s.ask(ask("holder", &[1])).try_take().expect("room");
            let mut a = s.ask(waited(ask("a", &[1]), 20));
            let mut b = s.ask(waited(ask("b", &[1]), 10));
            drop(holder);
            let went = if a.try_take().is_some() { "a" } else { "b" };
            assert_eq!(went, first, "ran: {ran}");
            assert!(ran || b.try_take().is_some(), "a's room, let go, goes to b");
        }
    }

    /// A provider given to a job that leaves before it takes it, or left
    /// already, is let go as one nothing ran for: its group keeps its turn.
    #[tokio::test]
    async fn a_grant_never_taken_never_costs_its_group_its_turn() {
        let w = workspace(None, &[limits(1, OverflowPolicy::Never)]);
        let (s, _) = scheduler(&w);
        let served = || s.state().served.get("a").copied();
        let untaken = s.ask(ask("a", &[1]));
        assert_eq!((s.running().0, served()), (1, Some(1)), "given");
        drop(untaken);
        assert_eq!((s.running().0, served()), (0, None), "left before it took it");
        // Seen given, still not taken.
        let mut seen = s.ask(ask("a", &[1]));
        seen.ready().await.expect("given");
        drop(seen);
        assert_eq!((s.running().0, served()), (0, None));
        // Gone as it is given: nobody hears of it.
        let holder = s.ask(ask("holder", &[1])).try_take().expect("room");
        let mut gone = s.ask(ask("a", &[1]));
        gone.rx.close();
        drop(holder);
        assert_eq!((s.running().0, served()), (0, None), "nobody to take it");
        // Taken and let go, it ran.
        drop(s.ask(ask("a", &[1])).try_take().expect("room"));
        assert!(served().is_some());
    }

    /// Several of a group's grants given back, in either order, leave its
    /// turn as it was before them all; one that ran keeps its own.
    #[tokio::test]
    async fn grants_given_back_in_any_order_restore_the_turn_before_them() {
        let w = workspace(None, &[limits(8, OverflowPolicy::Never)]);
        let (s, _) = scheduler(&w);
        let give = || s.ask(ask("a", &[1])).try_take().expect("room");
        let served = || s.state().served.get("a").copied();
        for before in [None, Some(1)] {
            if before.is_some() {
                s.state().grants = 0;
                drop(give());
            }
            assert_eq!(served(), before);
            for earlier_first in [true, false] {
                let (one, two) = (give(), give());
                let (x, y) = if earlier_first { (one, two) } else { (two, one) };
                x.discard_unstarted();
                y.discard_unstarted();
                assert_eq!(served(), before, "{earlier_first}");
            }
        }
        let (one, two) = (give(), give());
        let latest = served();
        one.discard_unstarted();
        drop(two);
        assert_eq!(served(), latest, "the later one ran");
        // One reattached never took a turn, so has none to give back.
        s.attach(id(1), "a".into(), None).discard_unstarted();
        assert_eq!(served(), latest);
    }

    /// A follow-up given its sandbox's room and then let go with nothing run
    /// gives back that room and its minutes alone: its group's turn at a
    /// slot, which it never took, stays as the group's fresh jobs left it.
    #[tokio::test]
    async fn a_followup_nothing_ran_for_gives_back_its_room_and_no_turn() {
        let w = workspace(None, &[limits(8, OverflowPolicy::Never)]);
        let (s, _) = scheduler(&w);
        let served = || s.state().served.get("a").copied();
        let used = || (s.state().used.day_s.get(id(1).as_str()).copied().unwrap_or(0.0) / 60.0).round();
        for fresh_first in [false, true] {
            let _fresh = fresh_first.then(|| s.ask(ask("a", &[1])).try_take().expect("room"));
            let before = served();
            assert_eq!(before.is_some(), fresh_first);
            let given = s.ask(followup("a", 1, "bx_1")).try_take().expect("its sandbox has room");
            assert_eq!((served(), s.followups_in(&id(1), "bx_1")), (before, 1), "it takes no turn");
            let minutes = used();
            {
                let mut st = s.state();
                s.count(&mut st, Instant::now() + Duration::from_secs(600), crate::now_ms());
            }
            assert_eq!(used(), minutes + if fresh_first { 20.0 } else { 10.0 });
            given.discard_unstarted();
            assert_eq!((served(), s.followups_in(&id(1), "bx_1")), (before, 0), "nor gives one back");
            assert_eq!(used(), minutes + if fresh_first { 10.0 } else { 0.0 }, "its own minutes alone");
        }
    }

    /// A follow-up waits for its sandbox's room alone, though its provider
    /// turned jobs away for capacity and cools down, and is at its cap: it
    /// is never sent past to another, nor held by what holds a fresh job.
    #[tokio::test]
    async fn a_followup_never_waits_on_its_providers_capacity() {
        let w = workspace(None, &[limits(1, OverflowPolicy::WhenFull), limits(8, OverflowPolicy::WhenFull)]);
        let (s, _) = scheduler_paced(&w, Pace { followup_at_once: 1, ..steady() });
        let _holder = s.ask(pinned("holder", 1)).try_take().expect("room");
        s.capacity_exhausted(&id(1));
        let running = s.ask(followup("a", 1, "bx_1")).try_take().expect("its sandbox has room");
        assert_eq!(on(&running), ('A', PlacementReason::Pinned));
        let mut next = s.ask(followup("a", 1, "bx_1"));
        assert!(next.try_take().is_none(), "its sandbox is full");
        assert_eq!(s.waiting_on(next.ticket()), "sandbox `bx_1` runs 1 follow-up job at once");
        running.discard_unstarted();
        assert_eq!(on(&next.try_take().expect("its sandbox has room again")), ('A', PlacementReason::Pinned));
    }

    /// The minutes a job held a provider that then turned it away, counted
    /// on every tick meanwhile, are given back; those of a job that ran
    /// beside it are kept.
    #[tokio::test]
    async fn a_grant_nothing_ran_for_gives_its_minutes_back() {
        let w = workspace(None, &[limits(8, OverflowPolicy::Never)]);
        let (s, _) = scheduler(&w);
        let used = || {
            let st = s.state();
            [&st.used.day_s, &st.used.month_s].map(|u| (u.get(id(1).as_str()).copied().unwrap_or(0.0) / 60.0).round())
        };
        let (turned, ran) = (s.ask(ask("a", &[1])).try_take().unwrap(), s.ask(ask("b", &[1])).try_take().unwrap());
        let (now, wall) = (Instant::now(), crate::now_ms());
        for minutes in [5, 10] {
            let mut st = s.state();
            s.count(&mut st, now + Duration::from_secs(minutes * 60), wall);
        }
        assert_eq!(used(), [20.0, 20.0]);
        turned.discard_unstarted();
        assert_eq!(used(), [10.0, 10.0]);
        // A new day since: only what was counted in it is given back.
        let next = s.ask(ask("a", &[1])).try_take().unwrap();
        for (minutes, days) in [(20, 0), (25, 40)] {
            let mut st = s.state();
            s.count(&mut st, now + Duration::from_secs(minutes * 60), wall + days * 86_400_000);
        }
        assert_eq!(used(), [10.0, 10.0], "5 each, of the new day and month");
        {
            let mut st = s.state();
            Scheduler::forget_unstarted(&mut st, next.permit.number);
        }
        assert_eq!(used(), [5.0, 5.0]);
        drop((ran, next));
    }

    /// A job whose providers were all removed while it waited is told so,
    /// never left waiting.
    #[tokio::test]
    async fn a_job_whose_providers_were_removed_is_refused() {
        let mut w = workspace(Some(1), &[limits(8, OverflowPolicy::Never), limits(8, OverflowPolicy::Never)]);
        let (s, _) = scheduler(&w);
        let _running = s.ask(ask("a", &[1])).try_take().unwrap();
        let mut pinned_b = s.ask(pinned("b", 2));
        let mut on_a = s.ask(ask("c", &[1, 2]));
        assert!(pinned_b.try_take().is_none() && pinned_b.refused().is_none(), "the workspace is full");
        w.sandbox_providers.retain(|p| p.id != id(2));
        w.rev = pill_proto::Revision(2);
        s.configure(Some(&w));
        let why = tokio::time::timeout(Duration::from_secs(1), pinned_b.granted()).await.expect("told at once").err();
        assert_eq!(why, Some(NoGrant::Refused("the sandbox provider it may run on was removed".into())));
        assert!(on_a.refused().is_none(), "A is still there");
    }

    /// Failover respects a spent budget: past a broken first provider, a
    /// spent one takes no job; once the first failed the job for good and
    /// nothing else is left, the job is told why.
    #[tokio::test]
    async fn failover_never_runs_up_a_spent_budget() {
        let spent = ProviderJobLimits { daily_minutes: Some(10), ..limits(8, OverflowPolicy::WhenFull) };
        let w = workspace(None, &[limits(8, OverflowPolicy::AfterWait), spent]);
        let (s, _) = scheduler_paced(&w, steady());
        {
            let mut st = s.state();
            let (day, month) = periods(crate::now_ms(), "UTC");
            st.used.day = day;
            st.used.month = month;
            st.used.day_s.insert(id(2).to_string(), 600.0);
        }
        for _ in 0..3 {
            s.failed(&id(1));
        }
        let mut held = s.ask(ask("a", &[1, 2]));
        assert!(held.try_take().is_none() && held.refused().is_none(), "A's breaker closes in time: it waits");
        let mut gone = s.ask(Ask { out: HashMap::from([(id(1), Out::Failed)]), ..ask("b", &[1, 2]) });
        assert_eq!(gone.refused().as_deref(), Some("the providers ahead failed and B used its daily sandbox job minutes"));
        assert_eq!(on(&s.ask(pinned("c", 2)).try_take().unwrap()), ('B', PlacementReason::Pinned), "pinned still runs");
    }

    /// A provider a job passed over as lately paused by its operator: the
    /// next takes the job as failover while it is (`never` overflow does not
    /// hold it), `elsewhere` goes past it as failed, a spent next makes the
    /// job wait for it rather than fail, and once that sighting is let go
    /// the idle run loop gives it the job on time.
    #[tokio::test]
    async fn a_provider_passed_over_as_paused_takes_the_job_again_once_that_is_let_go() {
        let w = workspace(None, &[limits(8, OverflowPolicy::Never), ProviderJobLimits { daily_minutes: Some(10), ..limits(1, OverflowPolicy::Never) }]);
        let (s, _) = Scheduler::new(16, Pace { tick: Duration::from_secs(60), ..steady() }, None);
        tokio::spawn(s.clone().run(reading(&w)));
        tokio::time::sleep(Duration::from_millis(50)).await;
        let paused = |group: &str, until: Instant| Ask { out: HashMap::from([(id(1), Out::Paused(until))]), ..ask(group, &[1, 2]) };
        let later = Instant::now() + Duration::from_secs(60);
        assert!(is_excluded(Some(&Out::Paused(later)), Instant::now()) && !is_excluded(Some(&Out::Paused(Instant::now())), Instant::now() + Duration::from_millis(1)));
        assert_eq!(s.elsewhere(&paused("e", later)).ok(), Some(id(2)), "past it as failed, never as busy");
        let on_b = s.ask(paused("a", later)).try_take().expect("B has room");
        assert_eq!(on(&on_b), ('B', PlacementReason::Failover));
        // B at its cap: the job waits, for A once its pause is let go.
        let soon = Instant::now() + Duration::from_millis(300);
        let mut waiting = s.ask(paused("b", soon));
        assert!(waiting.try_take().is_none() && waiting.refused().is_none(), "it waits");
        assert_eq!(s.next_wake_for(&paused("b", soon)), Some(soon));
        let got = tokio::time::timeout(Duration::from_secs(3), waiting.granted()).await.expect("given A once its pause is let go").expect("granted");
        assert_eq!(on(&got), ('A', PlacementReason::Primary));
        // Past a paused A, a spent B: it waits for A, never told it failed.
        {
            let mut st = s.state();
            let (day, month) = periods(crate::now_ms(), "UTC");
            st.used.day = day;
            st.used.month = month;
            st.used.day_s.insert(id(2).to_string(), 600.0);
        }
        let mut held = s.ask(paused("c", later));
        assert!(held.try_take().is_none() && held.refused().is_none(), "held for A, not refused");
        drop((on_b, got));
    }

    /// A job that one provider failed waits in line for the other while that
    /// one cools down, is skipped after failures or has room; never for one
    /// it passed over too, whose minutes are spent, or that was removed;
    /// never pinned.
    #[tokio::test]
    async fn a_job_waits_in_line_for_a_provider_it_did_not_pass_over() {
        let w = workspace(None, &[limits(8, OverflowPolicy::Never), ProviderJobLimits { daily_minutes: Some(10), ..limits(8, OverflowPolicy::Never) }]);
        let past = |out: Out| Ask { out: HashMap::from([(id(1), out)]), ..ask("a", &[1, 2]) };
        let later = Instant::now() + Duration::from_secs(60);
        let (s, _) = scheduler_paced(&w, steady());
        assert!(s.in_line(&past(Out::Failed)), "it has room");
        s.capacity_exhausted(&id(2));
        assert!(s.elsewhere(&past(Out::Failed)).is_err(), "the premise: it cools down");
        assert!(s.in_line(&past(Out::Failed)) && s.in_line(&past(Out::Paused(later))), "it cools down");
        let (s, _) = scheduler_paced(&w, steady());
        (0..3).for_each(|_| s.failed(&id(2)));
        assert!(s.breaker_open(&id(2)) && s.elsewhere(&past(Out::Failed)).is_err(), "the premise: it is skipped");
        assert!(s.in_line(&past(Out::Failed)) && s.in_line(&past(Out::Paused(later))), "it is skipped for now");
        for out in [Out::Failed, Out::Paused(later)] {
            assert!(!s.in_line(&Ask { out: HashMap::from([(id(1), Out::Failed), (id(2), out)]), ..ask("a", &[1, 2]) }), "none left: {out:?}");
        }
        assert!(!s.in_line(&pinned("p", 2)), "pinned, it is asked again by its own backoff");
        assert!(!s.in_line(&Ask { candidates: vec![id(1), id(9)], ..past(Out::Failed) }), "one removed never comes");
        // Its minutes spent: never past another that failed it, though a job
        // first in line there still waits for it.
        s.count_minutes(&id(2), 11.0);
        assert!(!s.in_line(&past(Out::Failed)), "spent");
        assert!(s.in_line(&ask("a", &[2, 1])));
        assert!(s.in_line(&Ask { out: HashMap::from([(id(1), Out::Failed)]), ..ask("a", &[2, 1]) }), "its own first");
    }

    /// With three providers, the first busy and the second broken, the third
    /// is overflow (its policy and the job's own apply), never failover.
    #[tokio::test]
    async fn past_a_busy_and_a_broken_provider_the_third_is_overflow() {
        let mut w = workspace(None, &[limits(1, OverflowPolicy::AfterWait), limits(8, OverflowPolicy::WhenFull), limits(8, OverflowPolicy::Never)]);
        let (s, _) = scheduler_paced(&w, steady());
        let _busy = s.ask(ask("a", &[1])).try_take().unwrap();
        for _ in 0..3 {
            s.failed(&id(2));
        }
        assert!(s.ask(ask("b", &[1, 2, 3])).try_take().is_none(), "C takes no overflow");
        assert!(s.ask(Ask { out: HashMap::from([(id(2), Out::Failed)]), ..ask("c", &[1, 2, 3]) }).try_take().is_none(), "nor past a failed B");
        w.sandbox_jobs.providers.insert(id(3), limits(8, OverflowPolicy::WhenFull));
        s.configure(Some(&w));
        assert!(s.ask(Ask { overflow: false, ..ask("d", &[1, 2, 3]) }).try_take().is_none(), "the job's own `overflow: false` holds");
        assert_eq!(on(&s.ask(ask("e", &[1, 2, 3])).try_take().unwrap()), ('C', PlacementReason::Overflow));
    }

    /// A job's own older read of the workspace never undoes a newer one.
    #[tokio::test]
    async fn an_older_workspace_never_undoes_a_newer_one() {
        let mut w = workspace(Some(3), &[limits(8, OverflowPolicy::Never)]);
        w.rev = pill_proto::Revision(5);
        let (s, _) = scheduler(&w);
        let mut old = w.clone();
        old.rev = pill_proto::Revision(4);
        old.sandbox_jobs.at_once = Some(JobCap::Count(1));
        s.configure(Some(&old));
        assert_eq!(s.status()["max"], 3);
        s.configure(None);
        assert_eq!(s.status()["max"], 3, "a failed read keeps what was taken up");
        assert_eq!(s.status()["providers"].as_array().map(Vec::len), Some(1));
    }

    /// Started in a time zone whose day is not UTC's, the minutes kept for
    /// today there are kept: nothing is counted before the zone is read.
    #[tokio::test]
    async fn minutes_kept_survive_a_start_in_a_time_zone_not_utc() {
        let dir = std::env::temp_dir().join(format!("pill-placement-tz-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("sandbox-minutes.json");
        let wall = crate::now_ms();
        // One of the two is always on another day than UTC.
        let tz = ["Pacific/Kiritimati", "Pacific/Pago_Pago"].into_iter().find(|tz| periods(wall, tz).0 != periods(wall, "UTC").0).unwrap();
        let (day, month) = periods(wall, tz);
        let kept = Used { day, month, day_s: HashMap::from([(id(1).to_string(), 600.0)]), month_s: HashMap::from([(id(1).to_string(), 600.0)]), warned: HashSet::new() };
        std::fs::write(&file, serde_json::to_vec(&kept).unwrap()).unwrap();
        let mut w = workspace(None, &[ProviderJobLimits { daily_minutes: Some(60), ..limits(8, OverflowPolicy::WhenFull) }]);
        w.timezone = tz.into();
        let (s, _) = Scheduler::new(16, fast(), Some(file.clone()));
        let _ = s.status();
        tokio::spawn(s.clone().run(reading(&w)));
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(s.status()["providers"][0]["minutes_today"], 10.0, "{tz}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_hubs_own_override_is_none_unless_it_says_a_number() {
        assert_eq!(hub_jobs_at_once_env(None), None);
        assert_eq!(hub_jobs_at_once_env(Some("12")), Some(12));
        assert_eq!(hub_jobs_at_once_env(Some(" 3 ")), Some(3));
        assert_eq!(hub_jobs_at_once_env(Some("0")), Some(1));
        assert_eq!(hub_jobs_at_once_env(Some("500")), Some(64));
        assert_eq!(hub_jobs_at_once_env(Some("many")), None);
        assert_eq!(hub_jobs_at_once_env(Some("-2")), None);
    }

    /// With no cap of its own and none from the hub, the workspace runs as
    /// many at once as its heavy-job providers together: never fewer than
    /// 16, with no 64 ceiling, and a provider that takes no heavy jobs adds
    /// nothing. Its own cap wins while set; the hub's own wins over the sum.
    #[tokio::test]
    async fn an_unset_cap_is_the_heavy_job_providers_max_jobs_together() {
        let (s, _) = Scheduler::new_with_override(None, fast(), None);
        assert_eq!((s.status()["max"].clone(), s.status()["hub_max"].clone()), (json!(16), json!(16)), "before the workspace is read");
        let mut w = workspace(None, &[limits(8, OverflowPolicy::AfterWait), limits(20, OverflowPolicy::AfterWait)]);
        s.configure(Some(&w));
        let st = s.status();
        assert_eq!((&st["max"], &st["hub_max"], &st["max_set"], &st["providers_max"], &st["cap_blocked"]), (&json!(28), &json!(28), &json!(false), &json!(28), &json!(0)), "{st}");
        // A third provider that takes no heavy jobs adds nothing.
        w = workspace(None, &[limits(8, OverflowPolicy::AfterWait), limits(20, OverflowPolicy::AfterWait), limits(20, OverflowPolicy::WhenFull)]);
        w.sandbox_providers[2].use_for_heavy_jobs = false;
        w.rev = pill_proto::Revision(2);
        s.configure(Some(&w));
        assert_eq!((&s.status()["max"], &s.status()["providers_max"]), (&json!(28), &json!(28)));
        // Its own cap wins while set, and the default is still said.
        w.sandbox_jobs.at_once = Some(JobCap::Count(12));
        w.rev = pill_proto::Revision(3);
        s.configure(Some(&w));
        let st = s.status();
        assert_eq!((&st["max"], &st["max_set"], &st["hub_max"]), (&json!(12), &json!(true), &json!(28)), "{st}");
        w.sandbox_jobs.at_once = None;
        w.rev = pill_proto::Revision(4);
        s.configure(Some(&w));
        assert_eq!((&s.status()["max"], &s.status()["max_set"]), (&json!(28), &json!(false)));
        // Small providers: 16 at least.
        let small = workspace(None, &[limits(2, OverflowPolicy::AfterWait), limits(3, OverflowPolicy::AfterWait)]);
        let (s2, _) = Scheduler::new_with_override(None, fast(), None);
        s2.configure(Some(&small));
        assert_eq!((&s2.status()["max"], &s2.status()["providers_max"]), (&json!(16), &json!(5)));
        // Past 64: no 64 ceiling any more; the sanity bound past that.
        let big = workspace(None, &[limits(40, OverflowPolicy::AfterWait), limits(40, OverflowPolicy::AfterWait)]);
        let (s3, _) = Scheduler::new_with_override(None, fast(), None);
        s3.configure(Some(&big));
        assert_eq!((&s3.status()["max"], &s3.status()["hub_max"], &s3.status()["providers_max"]), (&json!(80), &json!(80), &json!(80)));
        let huge = workspace(None, &[limits(9_000, OverflowPolicy::AfterWait), limits(9_000, OverflowPolicy::AfterWait)]);
        let (s5, _) = Scheduler::new_with_override(None, fast(), None);
        s5.configure(Some(&huge));
        assert_eq!((&s5.status()["max"], &s5.status()["providers_max"]), (&json!(pill_proto::places::SANDBOX_JOBS_MOST), &json!(18_000)));
        // The hub's own (`PILL_HUB_SANDBOX_JOBS`) wins over the sum.
        let (s4, _) = Scheduler::new_with_override(Some(10), fast(), None);
        s4.configure(Some(&workspace(None, &[limits(8, OverflowPolicy::AfterWait), limits(20, OverflowPolicy::AfterWait)])));
        assert_eq!((&s4.status()["max"], &s4.status()["hub_max"], &s4.status()["providers_max"]), (&json!(10), &json!(10), &json!(28)));
    }

    /// A provider set unlimited takes every job at once, far past 64: with
    /// no workspace cap of its own (and none from the hub) the workspace
    /// follows it, unlimited too, while a finite workspace cap still holds.
    /// Settings and the digest say `unlimited`. Its cooldown and breaker
    /// still pass it over, and a number again holds again.
    #[tokio::test]
    async fn an_unlimited_provider_and_workspace_take_every_job_and_still_cool_down_and_break() {
        let unlimited = ProviderJobLimits { max_jobs: Some(JobCap::Unlimited), overflow: Some(OverflowPolicy::WhenFull), ..Default::default() };
        let mut w = workspace(Some(64), &[unlimited.clone(), limits(8, OverflowPolicy::WhenFull)]);
        let (s, mut notices) = Scheduler::new_with_override(None, steady(), None);
        s.configure(Some(&w));
        let st = s.status();
        assert_eq!((&st["max"], &st["unlimited"], &st["max_set"], &st["hub_max"], &st["providers_max"]), (&json!(64), &json!(false), &json!(true), &json!("unlimited"), &json!("unlimited")), "{st}");
        assert_eq!((&st["providers"][0]["max"], &st["providers"][0]["unlimited"]), (&json!("unlimited"), &json!(true)), "{st}");
        // A finite workspace cap still holds them.
        let mut held: Vec<Grant> = (0..64).map(|n| s.ask(ask(&format!("p{n}"), &[1, 2])).try_take().expect("room")).collect();
        assert!(held.iter().all(|g| on(g) == ('A', PlacementReason::Primary)));
        let mut sixty_fifth = s.ask(ask("p64", &[1, 2]));
        assert!(sixty_fifth.try_take().is_none(), "the workspace's own cap holds");
        assert_eq!(s.status()["cap_blocked"], 1);
        // Left unset, it follows the unlimited provider: never clamped to 16 or 64.
        w.sandbox_jobs.at_once = None;
        w.rev = pill_proto::Revision(2);
        s.configure(Some(&w));
        let st = s.status();
        assert_eq!((&st["max"], &st["unlimited"], &st["max_set"], &st["hub_max"]), (&json!("unlimited"), &json!(true), &json!(false), &json!("unlimited")), "{st}");
        held.push(sixty_fifth.try_take().expect("unlimited by default now"));
        // The hub's own override still wins over the providers' sum.
        let (hub_capped, _) = Scheduler::new_with_override(Some(10), steady(), None);
        hub_capped.configure(Some(&w));
        assert_eq!((&hub_capped.status()["max"], &hub_capped.status()["hub_max"]), (&json!(10), &json!(10)));
        // Set unlimited explicitly too: the same, and said as set.
        w.sandbox_jobs.at_once = Some(JobCap::Unlimited);
        w.rev = pill_proto::Revision(3);
        s.configure(Some(&w));
        assert_eq!(s.status()["max_set"], true);
        for n in 65..300 {
            held.push(s.ask(ask(&format!("p{n}"), &[1, 2])).try_take().expect("unlimited takes every job"));
        }
        assert!(held.iter().all(|g| on(g) == ('A', PlacementReason::Primary)), "A never fills");
        let st = s.status();
        assert_eq!((&st["running"], &st["max"], &st["unlimited"], &st["max_set"], &st["cap_blocked"]), (&json!(300), &json!("unlimited"), &json!(true), &json!(true), &json!(0)), "{st}");
        let digest = s.digest_summary();
        assert!(digest.line().starts_with("Sandbox queue: total 300/unlimited (0 queued"), "{}", digest.line());
        assert!(digest.line().contains("A 300/unlimited (0 queued)"), "{}", digest.line());
        assert_eq!(serde_json::to_value(&digest).unwrap()["providers"][0]["max"], "unlimited");
        // Out of capacity, it cools down: the next job overflows past it.
        s.capacity_exhausted(&id(1));
        assert_eq!(on(&s.ask(ask("cool", &[1, 2])).try_take().expect("past A")), ('B', PlacementReason::Overflow));
        let mut pinned_a = s.ask(pinned("pin", 1));
        assert!(pinned_a.try_take().is_none());
        assert!(s.waiting_on(pinned_a.ticket()).contains("A is out of capacity"), "{}", s.waiting_on(pinned_a.ticket()));
        drop(pinned_a);
        // Failures in a row still open its breaker: failover past it.
        for _ in 0..3 {
            s.failed(&id(1));
        }
        assert!(notices.try_recv().expect("breaker said").text.starts_with("A failed 3 sandbox jobs in a row."));
        assert_eq!(on(&s.ask(ask("broken", &[1, 2])).try_take().unwrap()).0, 'B');
        assert_eq!(s.status()["providers"][0]["skipped_after_failures"], true);
        held.clear();
        // A number again holds again.
        let mut w2 = workspace(Some(2), &[limits(1, OverflowPolicy::Never), limits(8, OverflowPolicy::Never)]);
        w2.rev = pill_proto::Revision(3);
        let (s2, _) = scheduler(&w2);
        let one = s2.ask(ask("n1", &[1])).try_take().expect("room");
        assert!(s2.ask(ask("n2", &[1])).try_take().is_none(), "A runs 1");
        assert_eq!(s2.status()["providers"][0]["unlimited"], false);
        drop(one);
    }

    /// A provider that takes no heavy jobs adds nothing to the workspace's
    /// default, unlimited or not: an unset cap stays finite (the heavy-job
    /// providers' sum, 16 at least) and says so, while jobs pinned to the
    /// unlimited provider are held by the workspace's cap alone, never by
    /// a cap of its own.
    #[tokio::test]
    async fn a_provider_that_takes_no_heavy_jobs_set_unlimited_leaves_an_unset_cap_finite() {
        let unlimited = ProviderJobLimits { max_jobs: Some(JobCap::Unlimited), ..Default::default() };
        let mut w = workspace(None, &[limits(8, OverflowPolicy::AfterWait), unlimited]);
        w.sandbox_providers[1].use_for_heavy_jobs = false;
        let (s, _) = Scheduler::new_with_override(None, fast(), None);
        s.configure(Some(&w));
        let st = s.status();
        assert_eq!((&st["max"], &st["unlimited"], &st["max_set"], &st["hub_max"], &st["providers_max"]), (&json!(16), &json!(false), &json!(false), &json!(16), &json!(8)), "{st}");
        assert_eq!((&st["providers"][1]["max"], &st["providers"][1]["unlimited"]), (&json!("unlimited"), &json!(true)), "{st}");
        // Past its own default of 8: only the workspace's 16 holds them.
        let held: Vec<Grant> = (0..16).map(|n| s.ask(pinned(&format!("p{n}"), 2)).try_take().expect("no cap of its own")).collect();
        assert!(held.iter().all(|g| on(g) == ('B', PlacementReason::Pinned)));
        let mut seventeenth = s.ask(pinned("p16", 2));
        assert!(seventeenth.try_take().is_none(), "the workspace's finite default holds");
        assert_eq!(s.status()["cap_blocked"], 1);
        assert!(s.waiting_on(seventeenth.ticket()).contains("16 sandbox jobs run at once"), "{}", s.waiting_on(seventeenth.ticket()));
        drop(held);
    }

    /// A workspace set unlimited holds no job on a cap of its own, while each
    /// provider's number still holds (boat.dev at 50): past A's 50 a job
    /// overflows onto B, past B's 8 it waits on A's cap (never the
    /// workspace's), and a slot freed on A takes it. Settings and the digest
    /// say the workspace is unlimited and each provider its own number.
    #[tokio::test]
    async fn an_unlimited_workspace_still_holds_each_providers_own_cap() {
        let mut w = workspace(None, &[limits(50, OverflowPolicy::Never), limits(8, OverflowPolicy::WhenFull)]);
        w.sandbox_jobs.at_once = Some(JobCap::Unlimited);
        let (s, _) = Scheduler::new_with_override(None, steady(), None);
        s.configure(Some(&w));
        let st = s.status();
        assert_eq!((&st["max"], &st["unlimited"], &st["max_set"]), (&json!("unlimited"), &json!(true), &json!(true)), "{st}");
        assert_eq!((&st["providers"][0]["max"], &st["providers"][0]["unlimited"], &st["providers"][1]["max"]), (&json!(50), &json!(false), &json!(8)), "{st}");
        let mut on_a: Vec<Grant> = (0..50).map(|n| s.ask(ask(&format!("a{n}"), &[1, 2])).try_take().expect("A runs 50")).collect();
        assert!(on_a.iter().all(|g| on(g) == ('A', PlacementReason::Primary)));
        let on_b: Vec<Grant> = (0..8).map(|n| s.ask(ask(&format!("b{n}"), &[1, 2])).try_take().expect("B takes the overflow")).collect();
        assert!(on_b.iter().all(|g| on(g) == ('B', PlacementReason::Overflow)));
        // Both full: it waits on A's own cap, and no job is said held by the workspace's.
        let mut next = s.ask(ask("next", &[1, 2]));
        assert!(next.try_take().is_none(), "A and B are full");
        assert!(s.waiting_on(next.ticket()).contains("A runs 50 jobs at once"), "{}", s.waiting_on(next.ticket()));
        let st = s.status();
        assert_eq!((&st["running"], &st["cap_blocked"]), (&json!(58), &json!(0)), "{st}");
        let line = s.digest_summary().line();
        assert!(line.starts_with("Sandbox queue: total 58/unlimited (1 queued, longest wait"), "{line}");
        assert!(!line.contains("held by workspace cap"), "{line}");
        assert!(line.contains("A 50/50") && line.contains("B 8/8"), "{line}");
        // A slot freed on A takes it.
        drop(on_a.pop());
        let freed = tokio::time::timeout(Duration::from_secs(5), next.granted()).await.expect("placed once A has room").expect("granted");
        assert_eq!(on(&freed), ('A', PlacementReason::Primary));
        drop((on_a, on_b, freed));
    }

    /// Under a tight workspace cap, a slot freed goes to a job on its first
    /// provider before an older job that would overflow onto the next; the
    /// overflow starts once a slot is free with no such job left.
    #[tokio::test]
    async fn under_a_tight_cap_a_primary_job_wins_a_slot_over_an_overflow() {
        let w = workspace(Some(2), &[limits(2, OverflowPolicy::AfterWait), limits(4, OverflowPolicy::WhenFull)]);
        let (s, _) = scheduler(&w);
        let on_a = s.ask(ask("r1", &[1])).try_take().expect("room on A");
        let on_b = s.ask(pinned("r2", 2)).try_take().expect("room on B");
        // Older, and A turned it away for capacity: it would overflow onto B.
        let turned = Ask { out: HashMap::from([(id(1), Out::Full(Instant::now() + Duration::from_secs(60)))]), ..waited(ask("p1", &[1, 2]), 5) };
        let mut overflow = s.ask(turned);
        let mut primary = s.ask(ask("p2", &[1, 2]));
        assert!(overflow.try_take().is_none() && primary.try_take().is_none(), "2 at once");
        assert_eq!(s.ahead(overflow.ticket()), 0, "the overflow is first in the fair order");
        assert_eq!(s.status()["cap_blocked"], 2, "{}", s.status());
        drop(on_b);
        let started = primary.try_take().expect("the freed slot goes to the job on its first provider");
        assert_eq!(on(&started), ('A', PlacementReason::Primary));
        assert!(overflow.try_take().is_none(), "no slot left for the overflow");
        drop(on_a);
        assert_eq!(on(&overflow.try_take().expect("a free slot and no primary job waiting")), ('B', PlacementReason::Overflow));
    }

    /// Pinned, failover and primary jobs still take turns in the fair order
    /// under a tight cap: none starves the others.
    #[tokio::test]
    async fn under_a_tight_cap_pinned_failover_and_primary_take_fair_turns() {
        let w = workspace(Some(1), &[limits(8, OverflowPolicy::AfterWait), limits(8, OverflowPolicy::Never)]);
        let (s, _) = scheduler(&w);
        let mut running = s.ask(ask("r", &[1])).try_take().unwrap();
        let mut failover = s.ask(waited(Ask { out: HashMap::from([(id(1), Out::Failed)]), ..ask("f", &[1, 2]) }, 30));
        let mut pin = s.ask(waited(pinned("p", 2), 20));
        let mut primary = s.ask(waited(ask("q", &[1, 2]), 10));
        let mut order = Vec::new();
        for _ in 0..3 {
            drop(running);
            running = if let Some(g) = failover.try_take() {
                order.push(on(&g));
                g
            } else if let Some(g) = pin.try_take() {
                order.push(on(&g));
                g
            } else if let Some(g) = primary.try_take() {
                order.push(on(&g));
                g
            } else {
                panic!("none started: {order:?}");
            };
        }
        assert_eq!(order, [('B', PlacementReason::Failover), ('B', PlacementReason::Pinned), ('A', PlacementReason::Primary)]);
    }

    /// A job a provider has room for now, held back only by the workspace's
    /// cap, is counted on that provider and as held by the cap; one still
    /// waiting for its first provider is counted there. Raised, the cap
    /// lets it start at once.
    #[tokio::test]
    async fn a_job_held_only_by_the_workspace_cap_is_counted_where_it_would_run() {
        let mut w = workspace(Some(2), &[limits(1, OverflowPolicy::AfterWait), ProviderJobLimits { overflow_wait_s: Some(90), ..limits(4, OverflowPolicy::AfterWait) }]);
        let (s, _) = scheduler(&w);
        let _a = s.ask(ask("a", &[1])).try_take().unwrap();
        let _b = s.ask(pinned("b", 2)).try_take().unwrap();
        let mut fresh = s.ask(ask("c", &[1, 2]));
        assert!(fresh.try_take().is_none());
        let st = s.status();
        assert_eq!((&st["cap_blocked"], &st["providers"][0]["queued"], &st["providers"][1]["queued"]), (&json!(0), &json!(1), &json!(0)), "fresh: it waits on A, {st}");
        assert_eq!(s.digest_summary().cap_blocked, 0);
        assert!(!s.digest_summary().line().contains("held by workspace cap"));
        let mut old = s.ask(waited(ask("d", &[1, 2]), 91));
        assert!(old.try_take().is_none(), "2 at once");
        let st = s.status();
        assert_eq!((&st["cap_blocked"], &st["providers"][0]["queued"], &st["providers"][1]["queued"]), (&json!(1), &json!(1), &json!(1)), "past its wait: B would take it, {st}");
        let digest = s.digest_summary();
        assert_eq!((digest.cap_blocked, digest.providers[1].queued), (1, 1));
        assert!(digest.line().starts_with("Sandbox queue: total 2/2 (2 queued, 1 held by workspace cap, longest wait 9"), "{}", digest.line());
        w.sandbox_jobs.at_once = Some(JobCap::Count(3));
        s.configure(Some(&w));
        assert_eq!(on(&old.try_take().expect("the cap rose")), ('B', PlacementReason::Overflow));
        assert!(fresh.try_take().is_none(), "fresh: still waits for A");
        assert_eq!(s.status()["cap_blocked"], 0);
        assert_eq!(s.digest_summary().cap_blocked, 0);
    }

    /// A, 1 of 2 running, and B (after 90s), 1 of 4, under 2 at once.
    fn tight_a_and_b() -> (Workspace, Arc<Scheduler>, Vec<Grant>) {
        let w = workspace(Some(2), &[limits(2, OverflowPolicy::AfterWait), ProviderJobLimits { overflow_wait_s: Some(90), ..limits(4, OverflowPolicy::AfterWait) }]);
        let (s, _) = scheduler(&w);
        let a = s.ask(pinned("ra", 1)).try_take().unwrap();
        let b = s.ask(pinned("rb", 2)).try_take().unwrap();
        (w, s, vec![a, b])
    }

    /// Held by the cap counts only the jobs that would start if it were
    /// lifted: three fresh jobs aiming at A's one free slot are one held by
    /// the cap and two waiting for A, not three held.
    #[tokio::test]
    async fn only_the_jobs_a_lifted_cap_would_start_are_held_by_it() {
        let (mut w, s, _running) = tight_a_and_b();
        let mut jobs: Vec<Waiting> = (0..3).map(|n| s.ask(ask(&format!("p{n}"), &[1, 2]))).collect();
        assert!(jobs.iter_mut().all(|j| j.try_take().is_none()), "2 at once");
        let st = s.status();
        assert_eq!(st["cap_blocked"], 1, "{st}");
        assert_eq!((&st["providers"][0]["queued"], &st["providers"][0]["cap_blocked"]), (&json!(3), &json!(1)), "{st}");
        assert_eq!((&st["providers"][1]["queued"], &st["providers"][1]["cap_blocked"]), (&json!(0), &json!(0)), "{st}");
        let digest = s.digest_summary();
        assert_eq!(digest.cap_blocked, 1);
        assert!(digest.line().contains("(3 queued, 1 held by workspace cap,"), "{}", digest.line());
        w.sandbox_jobs.at_once = Some(JobCap::Count(5));
        s.configure(Some(&w));
        let started: Vec<Grant> = jobs.iter_mut().filter_map(Waiting::try_take).collect();
        assert_eq!(started.iter().map(on).collect::<Vec<_>>(), [('A', PlacementReason::Primary)], "the cap rose: one starts, as said");
        let st = s.status();
        assert_eq!((&st["queued"], &st["cap_blocked"]), (&json!(2), &json!(0)), "{st}");
    }

    /// Past their wait, jobs held by the cap are counted on the provider
    /// each would start on, A's free slot first and then B's; one neither
    /// has room for waits on A, not held by the cap.
    #[tokio::test]
    async fn jobs_held_by_the_cap_fill_each_providers_free_slots_in_turn() {
        let (_w, s, _running) = tight_a_and_b();
        let mut jobs: Vec<Waiting> = (0..3).map(|n| s.ask(waited(ask(&format!("p{n}"), &[1, 2]), 100 - n))).collect();
        assert!(jobs.iter_mut().all(|j| j.try_take().is_none()), "2 at once");
        let st = s.status();
        assert_eq!(st["cap_blocked"], 3, "{st}");
        assert_eq!((&st["providers"][0]["queued"], &st["providers"][0]["cap_blocked"]), (&json!(1), &json!(1)), "{st}");
        assert_eq!((&st["providers"][1]["queued"], &st["providers"][1]["cap_blocked"]), (&json!(2), &json!(2)), "{st}");

        let (_w, s, _running) = tight_a_and_b();
        let mut jobs: Vec<Waiting> = (0..5).map(|n| s.ask(waited(ask(&format!("p{n}"), &[1, 2]), 100 - n))).collect();
        assert!(jobs.iter_mut().all(|j| j.try_take().is_none()), "2 at once");
        let st = s.status();
        assert_eq!(st["cap_blocked"], 4, "B has 3 free slots and A 1: {st}");
        assert_eq!((&st["providers"][0]["queued"], &st["providers"][0]["cap_blocked"]), (&json!(2), &json!(1)), "the fifth waits on A: {st}");
        assert_eq!((&st["providers"][1]["queued"], &st["providers"][1]["cap_blocked"]), (&json!(3), &json!(3)), "{st}");
        assert_eq!(s.digest_summary().cap_blocked, 4);
    }

    /// The overflow pass leaves out the jobs the first pass started: a
    /// project given a slot there is not counted twice, so the last slot
    /// goes to the project running fewer, not to one already running more.
    #[tokio::test]
    async fn the_overflow_pass_never_counts_a_job_the_first_pass_started_twice() {
        let mut w = workspace(Some(2), &[limits(1, OverflowPolicy::WhenFull), limits(8, OverflowPolicy::WhenFull)]);
        let (s, _) = scheduler(&w);
        let _h1 = s.ask(pinned("H", 2)).try_take().unwrap();
        let _h2 = s.ask(pinned("H", 2)).try_take().unwrap();
        let mut g1 = s.ask(waited(ask("G", &[1, 2]), 30));
        let mut k1 = s.ask(waited(ask("H", &[1, 2]), 20));
        let mut g2 = s.ask(waited(ask("G", &[1, 2]), 10));
        assert!(g1.try_take().is_none() && k1.try_take().is_none() && g2.try_take().is_none(), "2 at once");
        w.sandbox_jobs.at_once = Some(JobCap::Count(4));
        w.rev = pill_proto::Revision(2);
        s.configure(Some(&w));
        // Each grant is held: a grant dropped lets its slot go to the next job.
        let first = g1.try_take().expect("A's slot, first pass");
        assert_eq!(on(&first), ('A', PlacementReason::Primary));
        let last = g2.try_take().expect("the last slot: G runs 1, H runs 2");
        assert_eq!(on(&last), ('B', PlacementReason::Overflow));
        assert!(k1.try_take().is_none(), "H already runs 2");
    }

    /// With room under the workspace's cap, a job on its first provider
    /// still wins that provider's one free slot over an older job that
    /// would overflow onto it in the same pump.
    #[tokio::test]
    async fn a_primary_job_wins_a_providers_free_slot_over_an_overflow_under_a_loose_cap() {
        let w = workspace(Some(10), &[limits(1, OverflowPolicy::WhenFull), limits(2, OverflowPolicy::WhenFull)]);
        let (s, _) = scheduler(&w);
        let _a = s.ask(pinned("ra", 1)).try_take().unwrap();
        let b1 = s.ask(pinned("rb1", 2)).try_take().unwrap();
        let _b2 = s.ask(pinned("rb2", 2)).try_take().unwrap();
        let mut overflow = s.ask(waited(ask("o", &[1, 2]), 30));
        let mut primary = s.ask(ask("p", &[2, 1]));
        assert!(overflow.try_take().is_none() && primary.try_take().is_none(), "A and B are full");
        assert_eq!(s.ahead(overflow.ticket()), 0, "the overflow is first in the fair order");
        drop(b1);
        let started = primary.try_take().expect("B's slot goes to the job whose first provider it is");
        assert_eq!(on(&started), ('B', PlacementReason::Primary));
        assert!(overflow.try_take().is_none(), "no slot left on B");
    }

    /// Many saves at once never tear the minutes kept, nor leave a file
    /// of their own behind.
    #[tokio::test]
    async fn saves_at_once_never_tear_the_minutes_kept() {
        let dir = std::env::temp_dir().join(format!("pill-placement-save-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let file = dir.join("sandbox-minutes.json");
        let (s, _) = Scheduler::new(16, fast(), Some(file.clone()));
        std::thread::scope(|scope| {
            for t in 0..8 {
                let s = &s;
                scope.spawn(move || {
                    for n in 0..40 {
                        {
                            let mut st = s.state();
                            st.used.day_s.insert(format!("p{t}"), f64::from(n));
                            st.dirty = true;
                        }
                        s.save();
                    }
                });
            }
        });
        let kept: Used = serde_json::from_slice(&std::fs::read(&file).unwrap()).expect("whole");
        assert_eq!(kept.day_s.len(), 8);
        assert!(kept.day_s.values().all(|v| *v == 39.0), "{:?}", kept.day_s);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1, "no file left behind");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A dry run says where a job would go now, queueing nothing: room on
    /// its provider (the workspace's cap left out), a wait, or never, and
    /// why. Whoever watches is told when a provider is given, let go or
    /// out of capacity, and when a cooldown ends is said for the job.
    #[tokio::test]
    async fn a_dry_run_says_where_a_job_would_go_and_wakes_whoever_watches() {
        let spent_b = ProviderJobLimits { daily_minutes: Some(1), ..limits(2, OverflowPolicy::WhenFull) };
        let w = workspace(Some(1), &[limits(1, OverflowPolicy::Never), spent_b]);
        let (s, _notices) = scheduler_paced(&w, steady());
        assert_eq!(s.provider_count(), 2);
        let mut changes = s.changes();
        assert_eq!(s.probe(&pinned("g", 1)), Probe::Now(id(1)));
        assert_eq!(s.digest_summary().queued, 0, "a dry run queues nothing");
        let mut held = s.ask(pinned("g", 1));
        let grant = held.try_take().expect("A has room");
        assert!(changes.has_changed().unwrap(), "a provider given is told");
        changes.mark_unchanged();
        // A is full; B still has room, though the workspace's cap of one is
        // reached: that cap holds every job alike and is left out.
        assert_eq!(s.probe(&pinned("g", 1)), Probe::Wait);
        assert_eq!(s.probe(&pinned("g", 2)), Probe::Now(id(2)));
        assert_eq!(s.next_wake_for(&pinned("g", 1)), None, "nothing is due on its own");
        drop(grant);
        assert!(changes.has_changed().unwrap(), "a provider let go is told");
        changes.mark_unchanged();
        assert_eq!(s.probe(&pinned("g", 1)), Probe::Now(id(1)));
        // Out of capacity: told, and when it may take jobs again is due.
        let until = s.capacity_exhausted(&id(1));
        assert!(changes.has_changed().unwrap(), "a provider out of capacity is told");
        assert_eq!(s.probe(&pinned("g", 1)), Probe::Wait);
        assert_eq!(s.next_wake_for(&pinned("g", 1)), Some(until));
        assert_eq!(s.next_wake_for(&pinned("g", 2)), None);
        // The provider ahead failed it and the one left spent its minutes:
        // never, and why.
        s.count_minutes(&id(2), 5.0);
        let failed_a = Ask { out: HashMap::from([(id(1), Out::Failed)]), ..ask("g", &[1, 2]) };
        assert_eq!(s.probe(&failed_a), Probe::Never("the providers ahead failed and B used its daily sandbox job minutes".into()));
        assert_eq!(s.digest_summary().queued, 0);
    }

    /// A dry run counts the jobs already on their way to a provider as
    /// running there, takes a wait for overflow as not yet over, and only
    /// heavy-job providers are counted; a pinned job is never woken for a
    /// breaker it looks past.
    #[tokio::test]
    async fn a_dry_run_counts_jobs_on_their_way_and_never_a_wait_for_overflow() {
        let after = ProviderJobLimits { overflow_wait_s: Some(1), ..limits(4, OverflowPolicy::AfterWait) };
        let mut w = workspace(None, &[limits(2, OverflowPolicy::Never), after, limits(1, OverflowPolicy::Never)]);
        w.sandbox_providers[2].use_for_heavy_jobs = false;
        let (s, _notices) = scheduler_paced(&w, steady());
        assert_eq!(s.provider_count(), 2, "only heavy-job providers");
        let extra = |n: usize| HashMap::from([(id(1), n)]);
        assert_eq!(s.probe_with_extra(&pinned("g", 1), &extra(1)), Probe::Now(id(1)));
        assert_eq!(s.probe_with_extra(&pinned("g", 1), &extra(2)), Probe::Wait, "two on their way fill it");
        // A full (by jobs on their way), B overflows only after a wait:
        // never in a dry run, however long the job waited, and never due.
        let long = waited(ask("g", &[1, 2]), 60);
        assert_eq!(s.probe_with_extra(&long, &extra(2)), Probe::Wait);
        assert_eq!(s.next_wake_for(&long), None);
        // A pinned job looks past a breaker: never woken for it.
        for _ in 0..3 {
            s.failed(&id(1));
        }
        assert!(s.breaker_open(&id(1)));
        assert_eq!(s.next_wake_for(&pinned("g", 1)), None);
        assert!(s.next_wake_for(&ask("g", &[1])).is_some(), "an unpinned one is");
    }

    /// The providers a waiting job takes the next slot of: those its order,
    /// its overflow and what failed it let it reach, never one closed to
    /// it, nor one with room for it that only the workspace's cap keeps
    /// from it.
    #[tokio::test]
    async fn queued_providers_are_those_a_waiting_job_takes_the_next_slot_of() {
        let set = |ids: &[u8]| ids.iter().map(|n| id(*n)).collect::<HashSet<_>>();
        let (s, _notices) = scheduler(&workspace(Some(9), &[limits(1, OverflowPolicy::Never), limits(1, OverflowPolicy::Never), limits(1, OverflowPolicy::WhenFull)]));
        let may_take = |a: Ask| Scheduler::reach(&s.state(), &a, Instant::now());
        assert_eq!(may_take(pinned("g", 2)), vec![id(2)]);
        assert_eq!(may_take(ask("g", &[1, 2, 3])), vec![id(1), id(3)], "B takes no overflow");
        assert_eq!(may_take(Ask { overflow: false, ..ask("g", &[1, 2, 3]) }), vec![id(1)], "nor does the job go past A");
        assert_eq!(may_take(Ask { out: HashMap::from([(id(1), Out::Failed)]), ..ask("g", &[1, 2, 3]) }), vec![id(2), id(3)], "A failed it: B is its first now");
        assert_eq!(may_take(Ask { out: HashMap::from([(id(1), Out::Full(Instant::now() + Duration::from_secs(9)))]), ..ask("g", &[1, 2]) }), vec![id(1)], "A was only full: it waits for it");
        let _a = s.ask(pinned("g", 1)).try_take().expect("A has room");
        assert_eq!(s.queued_providers(), set(&[]), "one running waits for nothing");
        let waiting = s.ask(ask("g", &[1, 2]));
        assert_eq!(s.queued_providers(), set(&[1]));
        drop(waiting);
        assert_eq!(s.queued_providers(), set(&[]), "it left the line");
        // Held by the workspace's cap alone, B has room for it: B's slot is
        // not what it waits for.
        let (s, _notices) = scheduler(&workspace(Some(1), &[limits(1, OverflowPolicy::Never), limits(1, OverflowPolicy::WhenFull)]));
        let _a = s.ask(pinned("g", 1)).try_take().expect("A has room");
        let _capped = s.ask(ask("g", &[1, 2]));
        assert_eq!(s.queued_providers(), set(&[1]));
    }

    /// A job waiting for its kept sandbox waits for none of its provider's
    /// slots: it counts for no provider, nobody is told of it, and it never
    /// hides the first that does wait for one.
    #[tokio::test]
    async fn a_waiting_followup_counts_for_no_provider() {
        let pace = Pace { followup_at_once: 1, ..fast() };
        let (s, _notices) = scheduler_paced(&workspace(None, &[limits(1, OverflowPolicy::Never)]), pace);
        let _slot = s.ask(pinned("g", 1)).try_take().expect("A has room");
        let _runs = s.ask(followup("g", 1, "bx_1")).try_take().expect("its sandbox has room");
        let mut changes = s.changes();
        changes.mark_unchanged();
        let mut waits = s.ask(followup("g", 1, "bx_1"));
        assert!(waits.try_take().is_none(), "its sandbox is full");
        assert!(s.queued_providers().is_empty());
        assert!(!changes.has_changed().unwrap(), "nobody is told");
        let _fresh = s.ask(pinned("g", 1));
        assert_eq!(s.queued_providers(), HashSet::from([id(1)]));
        assert!(changes.has_changed().unwrap(), "the first after A's slot");
    }

    /// A job joining the line is told to whoever watches only when it waits
    /// for a provider none before it does: a burst after one full provider
    /// wakes them once. A pinned job that had its upload turn counts for
    /// none and is never told; one that sends no folder is.
    #[tokio::test]
    async fn a_job_joining_the_line_is_told_only_when_it_waits_for_a_provider_none_did() {
        let (s, _notices) = scheduler(&workspace(Some(9), &[limits(1, OverflowPolicy::Never), limits(1, OverflowPolicy::WhenFull)]));
        let _a = s.ask(pinned("g", 1)).try_take().expect("A has room");
        let _b = s.ask(pinned("g", 2)).try_take().expect("B has room");
        let mut changes = s.changes();
        let mut joins = |a: Ask| {
            changes.mark_unchanged();
            let waiting = s.ask(a);
            (changes.has_changed().unwrap(), waiting)
        };
        let spooled = |n: u8| Ask { spooled: true, ..pinned("g", n) };
        let (told, _packed) = joins(spooled(1));
        assert!(!told, "pinned, its folder packed already");
        assert!(s.queued_providers().is_empty());
        let (told, first) = joins(ask("g", &[1]));
        assert!(told, "the first after A");
        let (told, second) = joins(ask("h", &[1]));
        assert!(!told, "A is waited for already");
        let (told, _packed_too) = joins(spooled(1));
        assert!(!told);
        let (told, both) = joins(Ask { spooled: true, ..ask("g", &[1, 2]) });
        assert!(told, "the first after B, by overflow; an unpinned one counts, packed or not");
        assert_eq!(s.queued_providers(), HashSet::from([id(1), id(2)]));
        let (told, bare) = joins(pinned("g", 2));
        assert!(!told, "B is waited for already");
        drop((first, second, both, bare));
        assert!(s.queued_providers().is_empty(), "only those pinned that packed are left");
        let (told, _again) = joins(pinned("g", 1));
        assert!(told, "one sending no folder, the first after A again");
    }

    /// The digest's line says the hub's upload spool turns only while jobs
    /// pack or wait for one: otherwise it is as it always was.
    #[test]
    fn the_digest_line_says_spool_turns_only_while_some_are_used() {
        let quiet = QueueDigest { running: 1, max: 4, queued: 2, longest_wait_s: 7, ..QueueDigest::default() };
        assert_eq!(quiet.line(), "Sandbox queue: total 1/4 (2 queued, longest wait 7s)");
        let packing = QueueDigest { spool_packing: 3, ..quiet.clone() };
        assert_eq!(packing.line(), "Sandbox queue: total 1/4 (2 queued, longest wait 7s) · spool 3 packing, 0 queued");
        let waiting = QueueDigest { spool_packing: 2, spool_waiting: 5, spool_longest_wait_s: 12, ..quiet.clone() };
        assert_eq!(waiting.line(), "Sandbox queue: total 1/4 (2 queued, longest wait 7s) · spool 2 packing, 5 queued, longest 12s");
        // A provider's jobs pinned to it waiting for room are said in its
        // own segment, only while some are.
        let provider = |spool_waiting: usize| ProviderQueue { id: id(1), name: "A".into(), running: 1, max: 1, queued: 0, longest_wait_s: 0, cooling_s: None, skipped_after_failures: false, over_budget: false, pinned_queued: 0, spool_waiting, thread_vms: 0, threads_sleeping: 0 };
        let quiet_a = QueueDigest { providers: vec![provider(0)], ..quiet.clone() };
        assert_eq!(quiet_a.line(), "Sandbox queue: total 1/4 (2 queued, longest wait 7s) — A 1/1 (0 queued)");
        let held_a = QueueDigest { providers: vec![provider(3)], ..quiet.clone() };
        assert_eq!(held_a.line(), "Sandbox queue: total 1/4 (2 queued, longest wait 7s) — A 1/1 (0 queued, 3 spool-queued)");
        assert_eq!(serde_json::to_value(&held_a).unwrap()["providers"][0]["spool_waiting"], 3);
        // Its longest wait stays with its queued: the spool-queued come after.
        let queued_a = QueueDigest { providers: vec![ProviderQueue { queued: 2, longest_wait_s: 9, ..provider(3) }], ..quiet.clone() };
        assert_eq!(queued_a.line(), "Sandbox queue: total 1/4 (2 queued, longest wait 7s) — A 1/1 (2 queued, longest wait 9s, 3 spool-queued)");
        let json = serde_json::to_value(&waiting).unwrap();
        assert_eq!((json["spool_waiting"].as_u64(), json["spool_packing"].as_u64(), json["spool_longest_wait_s"].as_u64()), (Some(5), Some(2), Some(12)));
    }

    fn shaped(a: Ask, key: &str) -> Ask {
        Ask { capacity_key: Some(key.into()), ..a }
    }

    /// A provider out of capacity for one shape (`image: "medium"`) cools
    /// down for jobs of that shape alone: default-shape and other shapes
    /// still start there, pinned or not; an unpinned job of that shape goes
    /// past it, one pinned to it waits and is woken when it ends; and the
    /// provider itself is never said to be out of capacity.
    #[tokio::test]
    async fn a_shape_out_of_capacity_cools_down_that_shape_alone() {
        let w = workspace(None, &[limits(8, OverflowPolicy::AfterWait), limits(8, OverflowPolicy::AfterWait)]);
        let (s, _) = scheduler_paced(&w, steady());
        let changes = s.changes();
        let until = s.capacity_exhausted_for(&id(1), Some("img=medium"));
        assert!(changes.has_changed().unwrap(), "a shape out of capacity is told");
        let primary = s.ask(ask("a", &[1, 2])).try_take().expect("default shape");
        assert_eq!(on(&primary), ('A', PlacementReason::Primary), "a default-shape job is never held back by a shape's cooldown");
        assert_eq!(on(&s.ask(shaped(ask("b", &[1, 2]), "size=small")).try_take().unwrap()), ('A', PlacementReason::Primary), "nor one of another shape");
        assert_eq!(on(&s.ask(pinned("c", 1)).try_take().unwrap()), ('A', PlacementReason::Pinned));
        assert_eq!(on(&s.ask(shaped(ask("d", &[1, 2]), "img=medium")).try_take().unwrap()), ('B', PlacementReason::Overflow), "its own shape goes past A at once");
        let mut pinned_medium = s.ask(shaped(pinned("e", 1), "img=medium"));
        assert!(pinned_medium.try_take().is_none(), "pinned, its shape waits for A's cooldown");
        assert!(s.waiting_on(pinned_medium.ticket()).contains("A is out of capacity"), "{}", s.waiting_on(pinned_medium.ticket()));
        assert_eq!(s.elsewhere(&shaped(ask("f", &[1, 2]), "img=medium")), Ok(id(2)));
        assert_eq!(s.elsewhere(&ask("f", &[1, 2])), Ok(id(1)));
        assert_eq!(s.next_wake_for(&shaped(pinned("g", 1), "img=medium")), Some(until));
        assert_eq!(s.next_wake_for(&pinned("g", 1)), None, "a default-shape job waits on no shape's cooldown");
        assert_eq!(s.probe(&shaped(pinned("g", 1), "img=medium")), Probe::Wait);
        assert_eq!(s.probe(&pinned("g", 1)), Probe::Now(id(1)));
        // Never the provider's own cooldown: no false "out of capacity".
        assert!(s.status()["providers"][0]["cooling_s"].is_null(), "{}", s.status());
        let digest = s.digest_summary();
        assert_eq!(digest.providers[0].cooling_s, None);
        assert!(!digest.line().contains("out of capacity"), "{}", digest.line());
        // The run loop looks again when it ends.
        let paced = Pace { tick: Duration::from_secs(600), ..steady() };
        let (s2, _) = scheduler_paced(&w, paced);
        let until2 = s2.capacity_exhausted_for(&id(1), Some("img=medium"));
        let _waits = s2.ask(shaped(pinned("h", 1), "img=medium"));
        assert_eq!(s2.next_look(Instant::now()), Some(until2));
    }

    /// A shape's cooldown ends: a job of that shape pinned to it starts, and
    /// those over are let go once another is set (never kept on).
    #[tokio::test]
    async fn a_shape_cooldown_ends_and_is_let_go() {
        let w = workspace(None, &[limits(8, OverflowPolicy::AfterWait), limits(8, OverflowPolicy::AfterWait)]);
        let (s, _) = scheduler(&w);
        // Whether it still holds the job back is `steady()`'s to test (no
        // race on a slow machine): here only that it ends, past its time.
        s.capacity_exhausted_for(&id(1), Some("img=medium"));
        tokio::time::sleep(Duration::from_millis(80)).await;
        assert_eq!(s.next_wake_for(&shaped(pinned("a", 1), "img=medium")), None, "over: nothing due");
        assert_eq!(on(&s.ask(shaped(pinned("a", 1), "img=medium")).try_take().expect("cooled down")), ('A', PlacementReason::Pinned));
        assert!(s.state().shape_cooling.contains_key(&id(1)), "kept until another is set");
        s.capacity_exhausted_for(&id(2), Some("size=large"));
        let st = s.state();
        assert!(!st.shape_cooling.contains_key(&id(1)), "the one over is let go");
        assert_eq!(st.shape_cooling.get(&id(2)).map(HashMap::len), Some(1));
        assert!(st.cooling.is_empty(), "never a provider-wide cooldown");
    }

    /// Out of capacity for the default shape cools the provider down for
    /// every job, of any shape, and is said as its own.
    #[tokio::test]
    async fn a_default_shape_out_of_capacity_cools_down_every_shape() {
        let w = workspace(None, &[limits(8, OverflowPolicy::AfterWait), limits(8, OverflowPolicy::AfterWait)]);
        let (s, _) = scheduler_paced(&w, steady());
        let until = s.capacity_exhausted_for(&id(1), None);
        assert!(s.ask(shaped(pinned("a", 1), "img=medium")).try_take().is_none(), "a shape waits too");
        assert!(s.ask(pinned("b", 1)).try_take().is_none());
        assert_eq!(on(&s.ask(shaped(ask("c", &[1, 2]), "img=medium")).try_take().unwrap()), ('B', PlacementReason::Overflow));
        assert_eq!(s.next_wake_for(&shaped(pinned("d", 1), "img=medium")), Some(until));
        assert!(s.status()["providers"][0]["cooling_s"].is_u64(), "{}", s.status());
        assert!(s.digest_summary().providers[0].cooling_s.is_some());
    }

    /// The jobs queued for a provider that are pinned to it are counted, in
    /// the status and the digest, and said in its line only while some are.
    #[tokio::test]
    async fn pinned_jobs_waiting_are_counted_and_said() {
        let w = workspace(None, &[limits(1, OverflowPolicy::Never)]);
        let (s, _) = scheduler_paced(&w, steady());
        let _busy = s.ask(ask("x", &[1])).try_take().unwrap();
        assert_eq!(s.digest_summary().providers[0].pinned_queued, 0);
        assert!(!s.digest_summary().line().contains("pinned"));
        let _pinned = s.ask(pinned("p", 1));
        let _unpinned = s.ask(ask("u", &[1]));
        let digest = s.digest_summary();
        assert_eq!((digest.providers[0].queued, digest.providers[0].pinned_queued), (2, 1));
        assert!(digest.line().contains(" — A 1/1 (2 queued, 1 pinned, longest wait "), "{}", digest.line());
        let status = s.status();
        assert_eq!((status["pinned_queued"].as_u64(), status["providers"][0]["pinned_queued"].as_u64()), (Some(1), Some(1)), "{status}");
        // Said right after its queued, before its longest wait and spool.
        let quiet = QueueDigest { running: 1, max: 4, queued: 2, longest_wait_s: 7, ..Default::default() };
        let a = ProviderQueue { id: id(1), name: "A".into(), running: 1, max: 1, queued: 2, longest_wait_s: 9, cooling_s: Some(5), skipped_after_failures: false, over_budget: false, pinned_queued: 1, spool_waiting: 3, thread_vms: 0, threads_sleeping: 0 };
        let line = QueueDigest { providers: vec![a.clone()], ..quiet.clone() }.line();
        assert_eq!(line, "Sandbox queue: total 1/4 (2 queued, longest wait 7s) — A 1/1 (2 queued, 1 pinned, longest wait 9s, 3 spool-queued) out of capacity for 5s");
        let none = QueueDigest { providers: vec![ProviderQueue { pinned_queued: 0, ..a }], ..quiet }.line();
        assert_eq!(none, "Sandbox queue: total 1/4 (2 queued, longest wait 7s) — A 1/1 (2 queued, longest wait 9s, 3 spool-queued) out of capacity for 5s");
    }

    /// As reported (itm_01MA6JXKJ0R0BRE03EPT7KGHP2): Home Sandbox (60,
    /// `after_wait` 90s) ahead of boat.dev (unlimited, `after_wait` 90s),
    /// Home's host full of threads' sandboxes. The unpinned half tests the
    /// `after_wait` overflow rule for a heavy-eligible provider ahead of
    /// boat.dev (live Home has `use_for_heavy_jobs: false`, so takes no
    /// unpinned heavy jobs at all): a job it turned away out of capacity
    /// goes to boat.dev at once, never after 90s (a provider's
    /// `overflow_wait_s` is for overflow onto it, past a busy one ahead),
    /// and so does the next. A job pinned to Home waits for Home alone,
    /// however long: said as pinned, with its wait, in `status` and in what
    /// it waits on; and `places.list` says Home's threads' sandboxes beside
    /// its jobs, so a full Home never reads `0/60` as if idle.
    #[tokio::test]
    async fn home_out_of_capacity_overflows_at_once_and_pinned_jobs_are_said() {
        let home = ProviderJobLimits { overflow_wait_s: Some(90), ..limits(60, OverflowPolicy::AfterWait) };
        let boat = ProviderJobLimits { max_jobs: Some(JobCap::Unlimited), overflow: Some(OverflowPolicy::AfterWait), overflow_wait_s: Some(90), ..Default::default() };
        let mut w = workspace(None, &[home, boat]);
        w.sandbox_jobs.at_once = Some(JobCap::Unlimited);
        let (s, _) = scheduler_paced(&w, steady());
        // Home has job room by its cap: the job is given it first.
        let first = s.ask(ask("p", &[1, 2])).try_take().expect("room on Home by its cap");
        assert_eq!(on(&first), ('A', PlacementReason::Primary));
        drop(first);
        // Home says it is out of capacity: the job asks again, passing it.
        let until = s.capacity_exhausted(&id(1));
        let turned_away = Ask { out: HashMap::from([(id(1), Out::Full(until))]), ..ask("p", &[1, 2]) };
        assert_eq!(s.elsewhere(&turned_away), Ok(id(2)), "boat.dev may take it");
        let moved = s.ask(turned_away).try_take().expect("at once, never after 90s");
        assert_eq!(on(&moved), ('B', PlacementReason::Overflow));
        // A new job while Home cools down: past it at once too.
        let next = s.ask(ask("q", &[1, 2])).try_take().expect("past Home at once");
        assert_eq!(on(&next), ('B', PlacementReason::Overflow));
        // Pinned to Home, waiting well past 90s: it waits for Home alone.
        let mut stuck = s.ask(waited(pinned("r", 1), 420));
        assert!(stuck.try_take().is_none(), "pinned: never moved to boat.dev");
        let on_home = s.waiting_on(stuck.ticket());
        assert_eq!(on_home, format!("A is out of capacity; {PINNED_WAITS}"));
        let mut status = s.status();
        let a = &status["providers"][0];
        assert_eq!((a["running"].as_u64(), a["queued"].as_u64(), a["pinned_queued"].as_u64()), (Some(0), Some(1), Some(1)), "{status}");
        assert!(a["pinned_longest_wait_s"].as_u64().is_some_and(|w| w >= 420) && a["longest_wait_s"].as_u64().is_some_and(|w| w >= 420), "{status}");
        assert!(status["longest_wait_s"].as_u64().is_some_and(|w| w >= 420), "{status}");
        assert_eq!(status["providers"][1]["queued"].as_u64(), Some(0), "{status}");
        // Home's host full of threads' sandboxes, beside its jobs.
        let (home, boat, other) = (id(1), id(2), id(9));
        let counts = [(&home, 60, 4), (&boat, 1, 0), (&other, 2, 1)];
        with_thread_vms_status(&mut status, counts);
        let a = &status["providers"][0];
        assert_eq!((a["running"].as_u64(), a["max"].as_u64(), a["thread_vms"].as_u64(), a["threads_sleeping"].as_u64(), a["in_use"].as_u64()), (Some(0), Some(60), Some(60), Some(4), Some(60)), "{status}");
        let b = &status["providers"][1];
        assert_eq!((b["running"].as_u64(), b["thread_vms"].as_u64(), b["in_use"].as_u64()), (Some(2), Some(1), Some(3)), "{status}");
        // In all, a provider it does not name too.
        assert_eq!((status["thread_vms"].as_u64(), status["threads_sleeping"].as_u64()), (Some(63), Some(5)), "{status}");
        // None anywhere: zeros, said all the same.
        let mut quiet = s.status();
        with_thread_vms_status(&mut quiet, []);
        assert_eq!((quiet["thread_vms"].as_u64(), quiet["providers"][0]["thread_vms"].as_u64(), quiet["providers"][0]["in_use"].as_u64()), (Some(0), Some(0), Some(0)), "{quiet}");
        // Not an object: left as it is.
        let mut null = Value::Null;
        with_thread_vms_status(&mut null, counts);
        assert!(null.is_null());
    }

    /// An unpinned job waits on its first provider's own cap: what it waits
    /// on never says pinned.
    #[tokio::test]
    async fn only_pinned_jobs_are_said_pinned_while_they_wait() {
        let w = workspace(None, &[limits(1, OverflowPolicy::Never)]);
        let (s, _) = scheduler_paced(&w, steady());
        let _busy = s.ask(ask("x", &[1])).try_take().unwrap();
        let unpinned = s.ask(ask("u", &[1]));
        assert_eq!(s.waiting_on(unpinned.ticket()), "A runs 1 jobs at once");
        let pinned_a = s.ask(pinned("p", 1));
        assert_eq!(s.waiting_on(pinned_a.ticket()), format!("A runs 1 jobs at once; {PINNED_WAITS}"));
    }

    /// Threads' own sandboxes are said beside the jobs, at each provider
    /// and in all, in its line and its JSON, a provider that takes no heavy
    /// jobs (`running` 0) too; nothing is said while there are none.
    #[test]
    fn the_digest_says_threads_sandboxes_beside_the_jobs() {
        let provider = |n: u8, name: &str, running: usize, max: usize| ProviderQueue {
            id: id(n),
            name: name.into(),
            running,
            max,
            queued: 0,
            longest_wait_s: 0,
            cooling_s: None,
            skipped_after_failures: false,
            over_budget: false,
            pinned_queued: 0,
            spool_waiting: 0,
            thread_vms: 0,
            threads_sleeping: 0,
        };
        let quiet = QueueDigest { running: 3, max: 64, providers: vec![provider(1, "Home Sandbox", 0, 60), provider(2, "boat.dev", 3, 64)], ..QueueDigest::default() };
        assert_eq!(quiet.clone().with_thread_vms([]).line(), "Sandbox queue: total 3/64 (0 queued, longest wait 0s) — Home Sandbox 0/60 (0 queued), boat.dev 3/64 (0 queued)");
        // A provider the scheduler does not name is counted in all alone.
        let (home, boat, other) = (id(1), id(2), id(9));
        let full = quiet.with_thread_vms([(&home, 60, 80), (&boat, 0, 2), (&other, 1, 0)]);
        assert_eq!((full.thread_vms, full.threads_sleeping), (61, 82));
        assert_eq!((full.providers[0].running, full.providers[0].thread_vms, full.providers[0].threads_sleeping), (0, 60, 80), "jobs and threads apart");
        assert_eq!(
            full.line(),
            "Sandbox queue: total 3/64 (0 queued, longest wait 0s) · thread VMs 61 live, 82 asleep — Home Sandbox 0/60 (0 queued) · thread VMs 60 live, 80 asleep, boat.dev 3/64 (0 queued) · thread VMs 0 live, 2 asleep"
        );
        // Its trouble stays with its jobs, its threads' sandboxes after.
        let mut troubled = full.clone();
        troubled.providers[0].cooling_s = Some(30);
        troubled.providers[0].skipped_after_failures = true;
        assert!(troubled.line().contains("Home Sandbox 0/60 (0 queued) out of capacity for 30s skipped after failures · thread VMs 60 live, 80 asleep, boat.dev"), "{}", troubled.line());
        let json = serde_json::to_value(&full).unwrap();
        assert_eq!((json["thread_vms"].as_u64(), json["threads_sleeping"].as_u64()), (Some(61), Some(82)));
        assert_eq!((json["providers"][0]["running"].as_u64(), json["providers"][0]["max"].as_u64(), json["providers"][0]["thread_vms"].as_u64()), (Some(0), Some(60), Some(60)));
    }
}
