//! The shared deterministic simulation kit for Phase 2 hosts (TEAR-W7..W12,
//! wiki `engineering/tear-testing`): a virtual clock, a crash-point injector
//! and four domain-free oracles a host checks its real code against.
//!
//! [`world`](crate::world) keeps the record (`Rec`, `Names`, `START`); this
//! module never touches it. Nothing here reads the wall clock or the OS's
//! randomness, and every collection is ordered (`BTreeMap`, `BTreeSet`,
//! `Vec`), so a trial replays byte for byte and a host may put any of these
//! in its `observe()` snapshot: maps serialize as ordered `[key, value]`
//! pairs, so a key need not be a string (W10's `(epoch, nonce)` is fine).
//!
//! Each oracle answers `Err` with a violation whose [`name`] is a stable
//! assertion name (`epoch-fenced`, `obligations-conserved`, …) and whose
//! `Display` says what broke; `failure()` turns it into a
//! [`tear_host::Failure`] for a host's `check` or `act`.
//!
//! | Kit | Models | Waves |
//! | --- | --- | --- |
//! | [`VirtualClock`] | Wall time against active time: a host's sleep moves the first only | W7 probation, W8 routines |
//! | [`CrashInjector`] | Crash at a named boundary, at its n-th hit | W7, W8, W12 |
//! | [`EpochFence`] | No external effect from an epoch older than the authoritative one | W8 moves, W10 rotation |
//! | [`ObligationLedger`] | Every opened obligation resolved exactly once | W10 handoffs, W11 outbox |
//! | [`TaintOracle`] | Sealed secrets reach only granted principals and allowed hosts | W9 compartments, redirects |
//! | [`WaitGraphOracle`] | N children settle, their parent wakes once, depth bounded | W11 waits and cascades |
//!
//! [`name`]: FenceViolation::name

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use serde::Serialize;
use tear_host::Failure;

// The seven Phase 2 crates wired in Cargo.toml (TEAR-W6), linked here so the
// binary uses each of them until W7..W12 hosts drive them for real.
use {pill_files as _, pill_gateway as _, pill_git_handoff as _, pill_release as _, pill_shim as _, pill_sync as _, pill_watchdog as _};

/// A map as an ordered sequence of `[key, value]` pairs: JSON object keys
/// must be strings, and a kit key may be a tuple or a struct.
fn pairs<K: Serialize, V: Serialize, Z: serde::Serializer>(map: &BTreeMap<K, V>, out: Z) -> Result<Z::Ok, Z::Error> {
    out.collect_seq(map.iter())
}

// ---------------------------------------------------------------------------
// VirtualClock

/// Time a test alone moves, in milliseconds since the Unix epoch.
///
/// `wall_ms` is what a calendar says; `active_ms` advances only while the
/// host is awake. [`advance`](Self::advance) moves both; [`sleep`](Self::sleep)
/// moves the wall alone, as a laptop's lid does: a watchdog's probation or a
/// routine's schedule that reads `active_ms` counts sleep as neither health
/// nor failure, and one that reads `wall_ms` sees the gap at once (one
/// catch-up, never a storm).
///
/// Both start at the caller's epoch (such as [`world::START`](crate::world::START)).
/// Adding saturates at `u64::MAX`, far past any trial.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct VirtualClock {
    epoch_ms: u64,
    wall_ms: u64,
    active_ms: u64,
}

impl VirtualClock {
    pub fn new(epoch_ms: u64) -> Self {
        VirtualClock { epoch_ms, wall_ms: epoch_ms, active_ms: epoch_ms }
    }

    /// From the record's `Millis` (`world::START`); a negative epoch is 0.
    pub fn from_millis(epoch: pill_proto::Millis) -> Self {
        Self::new(u64::try_from(epoch).unwrap_or(0))
    }

    /// Awake time passes: both clocks move.
    pub fn advance(&mut self, delta_ms: u64) {
        self.wall_ms = self.wall_ms.saturating_add(delta_ms);
        self.active_ms = self.active_ms.saturating_add(delta_ms);
    }

    /// The host sleeps: only the wall clock moves.
    pub fn sleep(&mut self, delta_ms: u64) {
        self.wall_ms = self.wall_ms.saturating_add(delta_ms);
    }

    pub fn epoch_ms(&self) -> u64 {
        self.epoch_ms
    }

    pub fn wall_ms(&self) -> u64 {
        self.wall_ms
    }

    pub fn active_ms(&self) -> u64 {
        self.active_ms
    }

    /// Wall time since the epoch.
    pub fn wall_elapsed(&self) -> u64 {
        self.wall_ms - self.epoch_ms
    }

    /// Awake time since the epoch.
    pub fn active_elapsed(&self) -> u64 {
        self.active_ms - self.epoch_ms
    }

    /// Time spent asleep since the epoch.
    pub fn slept_ms(&self) -> u64 {
        self.wall_ms - self.active_ms
    }
}

// ---------------------------------------------------------------------------
// CrashInjector

/// A crash point waiting at a boundary: `countdown` more hits pass, the next
/// one crashes.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Armed {
    pub boundary: &'static str,
    pub countdown: usize,
}

/// Crashes at named boundaries (`"move:copied"`, `"probation:exec"`), each
/// crash point firing once at the hit it was armed for.
///
/// A host's code under test calls [`check`](Self::check) at each boundary
/// and, on `true`, stops as a `kill -9` would there; the host then restarts
/// it from what it made durable. Several crash points may wait at one
/// boundary: a hit moves them all, and one crash records the boundary once.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct CrashInjector {
    armed: Vec<Armed>,
    history: Vec<&'static str>,
}

impl CrashInjector {
    pub fn new() -> Self {
        Self::default()
    }

    /// The next hit of `boundary` crashes.
    pub fn arm(&mut self, boundary: &'static str) {
        self.arm_after(boundary, 0);
    }

    /// The first `hits` hits of `boundary` pass; the one after crashes.
    pub fn arm_after(&mut self, boundary: &'static str, hits: usize) {
        self.armed.push(Armed { boundary, countdown: hits });
    }

    /// A hit of `boundary`: `true` when a crash point fires here (it is then
    /// spent and recorded in [`crashes`](Self::crashes)).
    pub fn check(&mut self, boundary: &'static str) -> bool {
        let mut fired = false;
        self.armed.retain_mut(|a| {
            if a.boundary != boundary {
                return true;
            }
            if a.countdown == 0 {
                fired = true;
                return false;
            }
            a.countdown -= 1;
            true
        });
        if fired {
            self.history.push(boundary);
        }
        fired
    }

    pub fn disarm_all(&mut self) {
        self.armed.clear();
    }

    /// Crash points still waiting, in the order they were armed.
    pub fn armed(&self) -> &[Armed] {
        &self.armed
    }

    /// The boundaries that crashed, in order.
    pub fn crashes(&self) -> &[&'static str] {
        &self.history
    }
}

// ---------------------------------------------------------------------------
// EpochFence

/// An external effect the fence refused.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub enum FenceViolation<K> {
    /// `promote` went backwards or stood still.
    NotRising { key: K, epoch: u64, authoritative: u64 },
    /// An effect from an epoch older than the authoritative one: a
    /// partitioned or zombie holder acted after a newer one took over.
    Stale { key: K, epoch: u64, authoritative: u64, label: &'static str },
    /// An effect from an epoch no `promote` made authoritative (none yet for
    /// the key, or one ahead of it).
    Unpromoted { key: K, epoch: u64, authoritative: Option<u64>, label: &'static str },
}

impl<K> FenceViolation<K> {
    pub fn name(&self) -> &'static str {
        match self {
            FenceViolation::NotRising { .. } => "epoch-rises",
            FenceViolation::Stale { .. } | FenceViolation::Unpromoted { .. } => "epoch-fenced",
        }
    }
}

impl<K: fmt::Debug> fmt::Display for FenceViolation<K> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            FenceViolation::NotRising { key, epoch, authoritative } => write!(f, "{key:?}: epoch {epoch} does not rise past the authoritative {authoritative}"),
            FenceViolation::Stale { key, epoch, authoritative, label } => write!(f, "{key:?}: `{label}` from epoch {epoch} after epoch {authoritative} became authoritative"),
            FenceViolation::Unpromoted { key, epoch, authoritative: Some(a), label } => write!(f, "{key:?}: `{label}` from epoch {epoch}, ahead of the authoritative {a}"),
            FenceViolation::Unpromoted { key, epoch, authoritative: None, label } => write!(f, "{key:?}: `{label}` from epoch {epoch} before any epoch was authoritative"),
        }
    }
}

/// The highest authoritative epoch per key (a hub, a place, a session), and
/// every external effect checked against it: only the authoritative epoch
/// acts.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(bound(serialize = "K: Serialize"))]
pub struct EpochFence<K: Ord> {
    #[serde(serialize_with = "pairs")]
    authoritative: BTreeMap<K, u64>,
    effects: Vec<(K, u64, &'static str)>,
}

impl<K: Ord> Default for EpochFence<K> {
    fn default() -> Self {
        EpochFence { authoritative: BTreeMap::new(), effects: Vec::new() }
    }
}

impl<K: Ord + Clone> EpochFence<K> {
    pub fn new() -> Self {
        Self::default()
    }

    /// `epoch` becomes authoritative for `key`; it must rise strictly.
    pub fn promote(&mut self, key: K, epoch: u64) -> Result<(), FenceViolation<K>> {
        if let Some(&authoritative) = self.authoritative.get(&key) {
            if epoch <= authoritative {
                return Err(FenceViolation::NotRising { key, epoch, authoritative });
            }
        }
        self.authoritative.insert(key, epoch);
        Ok(())
    }

    /// An external effect (`label`) by `key`'s holder at `epoch`: allowed
    /// only from the authoritative epoch, and then recorded.
    pub fn record_effect(&mut self, key: K, epoch: u64, label: &'static str) -> Result<(), FenceViolation<K>> {
        match self.authoritative.get(&key).copied() {
            Some(authoritative) if epoch < authoritative => Err(FenceViolation::Stale { key, epoch, authoritative, label }),
            Some(authoritative) if epoch == authoritative => {
                self.effects.push((key, epoch, label));
                Ok(())
            }
            authoritative => Err(FenceViolation::Unpromoted { key, epoch, authoritative, label }),
        }
    }

    pub fn authoritative(&self, key: &K) -> Option<u64> {
        self.authoritative.get(key).copied()
    }

    /// The effects allowed, in order.
    pub fn effects(&self) -> &[(K, u64, &'static str)] {
        &self.effects
    }
}

// ---------------------------------------------------------------------------
// ObligationLedger

/// How an obligation ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Resolution {
    /// Handed on to a successor (a new session, a new hub), which owes it now.
    Carried,
    /// Done: the reply sent, the message delivered.
    Completed,
    /// Deliberately dropped: cancelled, expired, withdrawn.
    Voided,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub enum LedgerViolation<K> {
    /// The key was already opened (obligations are never reused).
    Reopened { key: K, kind: &'static str },
    /// A resolution for a key never opened.
    Unknown { key: K, resolution: Resolution },
    /// A second resolution for one obligation.
    DoubleResolved { key: K, first: Resolution, second: Resolution },
    /// Obligations left open at quiescence, with their kinds.
    Unresolved { open: Vec<(K, &'static str)> },
}

impl<K> LedgerViolation<K> {
    pub fn name(&self) -> &'static str {
        match self {
            LedgerViolation::Reopened { .. } | LedgerViolation::Unknown { .. } | LedgerViolation::DoubleResolved { .. } => "obligation-resolved-once",
            LedgerViolation::Unresolved { .. } => "obligations-conserved",
        }
    }
}

impl<K: fmt::Debug> fmt::Display for LedgerViolation<K> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            LedgerViolation::Reopened { key, kind } => write!(f, "{kind} {key:?} opened twice"),
            LedgerViolation::Unknown { key, resolution } => write!(f, "{key:?} {resolution:?} but never opened"),
            LedgerViolation::DoubleResolved { key, first, second } => write!(f, "{key:?} {second:?} after it was already {first:?}"),
            LedgerViolation::Unresolved { open } => write!(f, "{} obligation(s) left open: {open:?}", open.len()),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
struct Obligation {
    kind: &'static str,
    resolution: Option<Resolution>,
}

/// Conservation of obligations (handoffs, rotations, outbox entries,
/// pending replies): each is opened once and resolved exactly once, and
/// none is left open when the system is quiescent.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(bound(serialize = "K: Serialize"))]
pub struct ObligationLedger<K: Ord> {
    #[serde(serialize_with = "pairs")]
    entries: BTreeMap<K, Obligation>,
}

impl<K: Ord> Default for ObligationLedger<K> {
    fn default() -> Self {
        ObligationLedger { entries: BTreeMap::new() }
    }
}

impl<K: Ord + Clone> ObligationLedger<K> {
    pub fn new() -> Self {
        Self::default()
    }

    /// A new obligation of `kind` (`"pending-reply"`, `"outbox"`).
    pub fn open(&mut self, key: K, kind: &'static str) -> Result<(), LedgerViolation<K>> {
        if self.entries.contains_key(&key) {
            return Err(LedgerViolation::Reopened { key, kind });
        }
        self.entries.insert(key, Obligation { kind, resolution: None });
        Ok(())
    }

    pub fn resolve(&mut self, key: K, resolution: Resolution) -> Result<(), LedgerViolation<K>> {
        match self.entries.get_mut(&key) {
            None => Err(LedgerViolation::Unknown { key, resolution }),
            Some(Obligation { resolution: Some(first), .. }) => Err(LedgerViolation::DoubleResolved { key, first: *first, second: resolution }),
            Some(entry) => {
                entry.resolution = Some(resolution);
                Ok(())
            }
        }
    }

    /// A handoff: `from` is resolved `Carried` and its successor `to` opens
    /// with the same kind, at once, so an obligation dropped in transit stays
    /// open and fails quiescence. Both are checked first: on a violation
    /// nothing changes.
    pub fn carry(&mut self, from: K, to: K) -> Result<(), LedgerViolation<K>> {
        let kind = match self.entries.get(&from) {
            None => return Err(LedgerViolation::Unknown { key: from, resolution: Resolution::Carried }),
            Some(Obligation { resolution: Some(first), .. }) => return Err(LedgerViolation::DoubleResolved { key: from, first: *first, second: Resolution::Carried }),
            Some(Obligation { kind, .. }) => *kind,
        };
        if to == from || self.entries.contains_key(&to) {
            return Err(LedgerViolation::Reopened { key: to, kind });
        }
        if let Some(entry) = self.entries.get_mut(&from) {
            entry.resolution = Some(Resolution::Carried);
        }
        self.entries.insert(to, Obligation { kind, resolution: None });
        Ok(())
    }

    /// How `key` ended, if it has.
    pub fn resolution(&self, key: &K) -> Option<Resolution> {
        self.entries.get(key).and_then(|e| e.resolution)
    }

    /// Keys still owed, in order.
    pub fn open_keys(&self) -> Vec<K> {
        self.entries.iter().filter(|(_, e)| e.resolution.is_none()).map(|(k, _)| k.clone()).collect()
    }

    /// How many obligations ended each way.
    pub fn count(&self, resolution: Resolution) -> usize {
        self.entries.values().filter(|e| e.resolution == Some(resolution)).count()
    }

    pub fn assert_quiescent(&self) -> Result<(), LedgerViolation<K>> {
        let open: Vec<(K, &'static str)> = self.entries.iter().filter(|(_, e)| e.resolution.is_none()).map(|(k, e)| (k.clone(), e.kind)).collect();
        if open.is_empty() {
            Ok(())
        } else {
            Err(LedgerViolation::Unresolved { open })
        }
    }
}

// ---------------------------------------------------------------------------
// TaintOracle

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub enum TaintViolation<P, S> {
    /// Sealed bytes reached a principal never granted (or since revoked).
    Delivered { secret: S, recipient: P },
    /// Sealed bytes were forwarded to a host off the secret's allowlist.
    Redirected { secret: S, host: String },
    /// A secret the oracle was never told to seal: the host checks every
    /// flow against a sealed secret, so an unknown one is a host fault.
    Unsealed { secret: S },
}

impl<P, S> TaintViolation<P, S> {
    pub fn name(&self) -> &'static str {
        match self {
            TaintViolation::Delivered { .. } => "sealed-noninterference",
            TaintViolation::Redirected { .. } => "sealed-redirect-allowlisted",
            TaintViolation::Unsealed { .. } => "sealed-known",
        }
    }
}

impl<P: fmt::Debug, S: fmt::Debug> fmt::Display for TaintViolation<P, S> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            TaintViolation::Delivered { secret, recipient } => write!(f, "sealed {secret:?} delivered to {recipient:?}, who holds no grant"),
            TaintViolation::Redirected { secret, host } => write!(f, "sealed {secret:?} forwarded to {host}, off its allowlist"),
            TaintViolation::Unsealed { secret } => write!(f, "{secret:?} was never sealed"),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
struct Sealed<P: Ord> {
    principals: BTreeSet<P>,
    hosts: BTreeSet<String>,
}

/// Noninterference for sealed compartments and integration redirects: a
/// sealed secret's bytes reach only principals granted it (now, not once)
/// and leave only for hosts on its allowlist.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(bound(serialize = "P: Serialize, S: Serialize"))]
pub struct TaintOracle<P: Ord, S: Ord> {
    #[serde(serialize_with = "pairs")]
    sealed: BTreeMap<S, Sealed<P>>,
}

impl<P: Ord, S: Ord> Default for TaintOracle<P, S> {
    fn default() -> Self {
        TaintOracle { sealed: BTreeMap::new() }
    }
}

impl<P: Ord + Clone, S: Ord + Clone> TaintOracle<P, S> {
    pub fn new() -> Self {
        Self::default()
    }

    /// Seals `secret` for exactly `allowed` (resealing replaces its grants,
    /// keeps its hosts).
    pub fn seal(&mut self, secret: S, allowed: impl IntoIterator<Item = P>) {
        let principals: BTreeSet<P> = allowed.into_iter().collect();
        match self.sealed.get_mut(&secret) {
            Some(s) => s.principals = principals,
            None => {
                self.sealed.insert(secret, Sealed { principals, hosts: BTreeSet::new() });
            }
        }
    }

    pub fn grant(&mut self, secret: &S, principal: P) -> Result<(), TaintViolation<P, S>> {
        self.entry(secret)?.principals.insert(principal);
        Ok(())
    }

    pub fn revoke(&mut self, secret: &S, principal: &P) -> Result<(), TaintViolation<P, S>> {
        self.entry(secret)?.principals.remove(principal);
        Ok(())
    }

    pub fn allow_host(&mut self, secret: &S, host: impl Into<String>) -> Result<(), TaintViolation<P, S>> {
        self.entry(secret)?.hosts.insert(host.into());
        Ok(())
    }

    /// The allowlist shrinks: later redirects to `host` are refused.
    pub fn disallow_host(&mut self, secret: &S, host: &str) -> Result<(), TaintViolation<P, S>> {
        self.entry(secret)?.hosts.remove(host);
        Ok(())
    }

    pub fn is_sealed(&self, secret: &S) -> bool {
        self.sealed.contains_key(secret)
    }

    /// `secret`'s bytes reach `recipient`.
    pub fn check_delivery(&self, secret: &S, recipient: &P) -> Result<(), TaintViolation<P, S>> {
        let sealed = self.sealed.get(secret).ok_or_else(|| TaintViolation::Unsealed { secret: secret.clone() })?;
        if sealed.principals.contains(recipient) {
            Ok(())
        } else {
            Err(TaintViolation::Delivered { secret: secret.clone(), recipient: recipient.clone() })
        }
    }

    /// `secret`'s bytes are forwarded to `host` (a redirect, an egress).
    pub fn check_redirect(&self, secret: &S, host: &str) -> Result<(), TaintViolation<P, S>> {
        let sealed = self.sealed.get(secret).ok_or_else(|| TaintViolation::Unsealed { secret: secret.clone() })?;
        if sealed.hosts.contains(host) {
            Ok(())
        } else {
            Err(TaintViolation::Redirected { secret: secret.clone(), host: host.to_owned() })
        }
    }

    fn entry(&mut self, secret: &S) -> Result<&mut Sealed<P>, TaintViolation<P, S>> {
        self.sealed.get_mut(secret).ok_or_else(|| TaintViolation::Unsealed { secret: secret.clone() })
    }
}

// ---------------------------------------------------------------------------
// WaitGraphOracle

/// How a waited-on child ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Settle {
    Completed,
    Cancelled,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub enum WaitViolation<N> {
    /// The wait would make `child` its own ancestor.
    Cycle { parent: N, child: N },
    /// `child` already waits under `other`.
    TwoParents { child: N, parent: N, other: N },
    /// The cascade under `parent` would be deeper than `max`.
    TooDeep { parent: N, child: N, depth: usize, max: usize },
    /// A cancelled parent began a new wait.
    WaitAfterCancel { parent: N },
    /// A settle for a node no parent waits on.
    UnknownChild { child: N },
    /// A second settle for one child.
    SettledTwice { child: N, first: Settle, second: Settle },
    /// A wake for a parent with no wait open.
    SpuriousWake { parent: N },
    /// A second wake for one wait batch.
    DuplicateWake { parent: N },
    /// A wake while children it waits on are still running.
    EarlyWake { parent: N, pending: Vec<N> },
    /// A wake for a parent already cancelled.
    WakeAfterCancel { parent: N },
    /// Every child settled, the parent was not cancelled, and it never woke.
    LostWake { parent: N },
    /// Children still running at quiescence (for a cancelled parent: the
    /// cancel never reached them).
    Pending { parent: N, children: Vec<N> },
}

impl<N> WaitViolation<N> {
    pub fn name(&self) -> &'static str {
        match self {
            WaitViolation::Cycle { .. } | WaitViolation::TooDeep { .. } => "wait-depth-bounded",
            WaitViolation::TwoParents { .. } | WaitViolation::WaitAfterCancel { .. } | WaitViolation::UnknownChild { .. } | WaitViolation::SettledTwice { .. } => "wait-graph-sound",
            WaitViolation::SpuriousWake { .. } | WaitViolation::DuplicateWake { .. } | WaitViolation::EarlyWake { .. } | WaitViolation::WakeAfterCancel { .. } => "wait-wake-once",
            WaitViolation::LostWake { .. } | WaitViolation::Pending { .. } => "wait-quiescent",
        }
    }
}

impl<N: fmt::Debug> fmt::Display for WaitViolation<N> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            WaitViolation::Cycle { parent, child } => write!(f, "{parent:?} waiting on {child:?} makes a cycle"),
            WaitViolation::TwoParents { child, parent, other } => write!(f, "{parent:?} waits on {child:?}, which already waits under {other:?}"),
            WaitViolation::TooDeep { parent, child, depth, max } => write!(f, "{parent:?} waiting on {child:?} makes a cascade {depth} deep (at most {max})"),
            WaitViolation::WaitAfterCancel { parent } => write!(f, "{parent:?} waits after it was cancelled"),
            WaitViolation::UnknownChild { child } => write!(f, "{child:?} settled, but no parent waits on it"),
            WaitViolation::SettledTwice { child, first, second } => write!(f, "{child:?} {second:?} after it already {first:?}"),
            WaitViolation::SpuriousWake { parent } => write!(f, "{parent:?} woke with no wait open"),
            WaitViolation::DuplicateWake { parent } => write!(f, "{parent:?} woke twice for one wait"),
            WaitViolation::EarlyWake { parent, pending } => write!(f, "{parent:?} woke while {pending:?} still run"),
            WaitViolation::WakeAfterCancel { parent } => write!(f, "{parent:?} woke after it was cancelled"),
            WaitViolation::LostWake { parent } => write!(f, "every child of {parent:?} settled and it never woke"),
            WaitViolation::Pending { parent, children } => write!(f, "{children:?} under {parent:?} never settled"),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
struct Batch<N: Ord> {
    children: BTreeSet<N>,
    woken: bool,
}

/// Waits and cascades: a parent waits on a batch of children; once all of
/// them settle it wakes exactly once (unless it was cancelled), never
/// before; no child waits under two parents; chains stay at most
/// `max_depth` deep. A woken parent may wait again (a new batch).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(bound(serialize = "N: Serialize"))]
pub struct WaitGraphOracle<N: Ord> {
    max_depth: usize,
    #[serde(serialize_with = "pairs")]
    parent_of: BTreeMap<N, N>,
    #[serde(serialize_with = "pairs")]
    settled: BTreeMap<N, Settle>,
    #[serde(serialize_with = "pairs")]
    batches: BTreeMap<N, Batch<N>>,
    cancelled: BTreeSet<N>,
    #[serde(serialize_with = "pairs")]
    wakes: BTreeMap<N, usize>,
}

impl<N: Ord + Clone> WaitGraphOracle<N> {
    /// `max_depth`: the longest parent → child chain allowed (1: children
    /// never wait on anything themselves).
    pub fn new(max_depth: usize) -> Self {
        WaitGraphOracle { max_depth, parent_of: BTreeMap::new(), settled: BTreeMap::new(), batches: BTreeMap::new(), cancelled: BTreeSet::new(), wakes: BTreeMap::new() }
    }

    /// `parent` waits on `children` too (joining its open batch, or opening
    /// one if it has none or its last one woke). Checked as a whole: on a
    /// violation nothing changes.
    pub fn wait(&mut self, parent: N, children: impl IntoIterator<Item = N>) -> Result<(), WaitViolation<N>> {
        if self.cancelled.contains(&parent) {
            return Err(WaitViolation::WaitAfterCancel { parent });
        }
        let children: BTreeSet<N> = children.into_iter().collect();
        if children.is_empty() {
            // Waiting on nothing opens no batch and owes no wake.
            return Ok(());
        }
        let base = self.depth(&parent);
        for child in &children {
            if *child == parent || self.is_ancestor(child, &parent) {
                return Err(WaitViolation::Cycle { parent, child: child.clone() });
            }
            if let Some(other) = self.parent_of.get(child) {
                if *other != parent {
                    return Err(WaitViolation::TwoParents { child: child.clone(), parent, other: other.clone() });
                }
            }
            let depth = base + 1 + self.height(child);
            if depth > self.max_depth {
                return Err(WaitViolation::TooDeep { parent, child: child.clone(), depth, max: self.max_depth });
            }
        }
        for child in &children {
            self.parent_of.insert(child.clone(), parent.clone());
        }
        let batch = self.batches.entry(parent).or_insert_with(|| Batch { children: BTreeSet::new(), woken: false });
        if batch.woken {
            *batch = Batch { children: BTreeSet::new(), woken: false };
        }
        batch.children.extend(children);
        Ok(())
    }

    /// `child` completed or was cancelled. A child settled `Cancelled` is
    /// cancelled itself (as [`cancel`](Self::cancel)): the cancel goes on
    /// down through it, so it may not wait again, owes no wake and is never
    /// woken, and its own children must still settle.
    pub fn settle(&mut self, child: &N, how: Settle) -> Result<(), WaitViolation<N>> {
        if !self.parent_of.contains_key(child) {
            return Err(WaitViolation::UnknownChild { child: child.clone() });
        }
        if let Some(&first) = self.settled.get(child) {
            return Err(WaitViolation::SettledTwice { child: child.clone(), first, second: how });
        }
        self.settled.insert(child.clone(), how);
        if how == Settle::Cancelled {
            self.cancelled.insert(child.clone());
        }
        Ok(())
    }

    /// `parent` was cancelled: it owes no wake, and every child it waits on
    /// must still settle (the cancel goes down).
    pub fn cancel(&mut self, parent: N) {
        self.cancelled.insert(parent);
    }

    /// The system woke `parent`.
    pub fn wake(&mut self, parent: &N) -> Result<(), WaitViolation<N>> {
        if self.cancelled.contains(parent) {
            return Err(WaitViolation::WakeAfterCancel { parent: parent.clone() });
        }
        let Some(batch) = self.batches.get(parent) else {
            return Err(WaitViolation::SpuriousWake { parent: parent.clone() });
        };
        if batch.woken {
            return Err(WaitViolation::DuplicateWake { parent: parent.clone() });
        }
        let pending = self.pending(batch);
        if !pending.is_empty() {
            return Err(WaitViolation::EarlyWake { parent: parent.clone(), pending });
        }
        if let Some(batch) = self.batches.get_mut(parent) {
            batch.woken = true;
        }
        *self.wakes.entry(parent.clone()).or_insert(0) += 1;
        Ok(())
    }

    /// Parents whose children have all settled and who owe a wake now.
    pub fn due_wakes(&self) -> Vec<N> {
        self.batches.iter().filter(|(p, b)| !b.woken && !self.cancelled.contains(*p) && self.pending(b).is_empty()).map(|(p, _)| p.clone()).collect()
    }

    /// Wakes `parent` received, over all its batches.
    pub fn wakes(&self, parent: &N) -> usize {
        self.wakes.get(parent).copied().unwrap_or(0)
    }

    /// How many ancestors `node` waits under (0: a root).
    pub fn depth(&self, node: &N) -> usize {
        let mut depth = 0;
        let mut at = node;
        while let Some(parent) = self.parent_of.get(at) {
            depth += 1;
            at = parent;
        }
        depth
    }

    /// Nothing waits on anything any more: every open batch woke, or was
    /// cancelled and its children all settled.
    pub fn assert_quiescent(&self) -> Result<(), WaitViolation<N>> {
        for (parent, batch) in &self.batches {
            if batch.woken {
                continue;
            }
            let pending = self.pending(batch);
            if !pending.is_empty() {
                return Err(WaitViolation::Pending { parent: parent.clone(), children: pending });
            }
            if !self.cancelled.contains(parent) {
                return Err(WaitViolation::LostWake { parent: parent.clone() });
            }
        }
        Ok(())
    }

    fn pending(&self, batch: &Batch<N>) -> Vec<N> {
        batch.children.iter().filter(|c| !self.settled.contains_key(*c)).cloned().collect()
    }

    fn is_ancestor(&self, candidate: &N, of: &N) -> bool {
        let mut at = of;
        while let Some(parent) = self.parent_of.get(at) {
            if parent == candidate {
                return true;
            }
            at = parent;
        }
        false
    }

    /// The longest chain of waits below `node` (0: it waits on nothing).
    fn height(&self, node: &N) -> usize {
        self.parent_of.iter().filter(|(_, p)| *p == node).map(|(c, _)| 1 + self.height(c)).max().unwrap_or(0)
    }
}

// ---------------------------------------------------------------------------
// Failures

/// A violation as the named tear assertion a host's `check` or `act` fails.
pub trait Violation: fmt::Display {
    fn assertion(&self) -> &'static str;

    fn failure(&self) -> Failure {
        Failure::assert(self.assertion(), self.to_string())
    }
}

impl<K: fmt::Debug> Violation for FenceViolation<K> {
    fn assertion(&self) -> &'static str {
        self.name()
    }
}

impl<K: fmt::Debug> Violation for LedgerViolation<K> {
    fn assertion(&self) -> &'static str {
        self.name()
    }
}

impl<P: fmt::Debug, S: fmt::Debug> Violation for TaintViolation<P, S> {
    fn assertion(&self) -> &'static str {
        self.name()
    }
}

impl<N: fmt::Debug> Violation for WaitViolation<N> {
    fn assertion(&self) -> &'static str {
        self.name()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // The seven Phase 2 crates pre-wired in Cargo.toml resolve and link from
    // this crate: a type of each, named by its own path, so a rename or a
    // dropped dependency fails here rather than in a W7..W12 host.
    #[test]
    fn phase2_crates_link() {
        use std::any::type_name;
        let seams = [
            type_name::<pill_watchdog::Options>(),
            type_name::<pill_release::Error>(),
            type_name::<pill_shim::proto::Request>(),
            type_name::<pill_sync::Packing>(),
            type_name::<pill_gateway::error::Fault>(),
            type_name::<pill_git_handoff::Git>(),
            type_name::<pill_files::Places>(),
        ];
        let crates = ["pill_watchdog", "pill_release", "pill_shim", "pill_sync", "pill_gateway", "pill_git_handoff", "pill_files"];
        for (seam, krate) in seams.iter().zip(crates) {
            assert!(seam.starts_with(&format!("{krate}::")), "{seam} is not from {krate}");
        }
    }

    #[test]
    fn clock_sleep_moves_wall_only() {
        let mut c = VirtualClock::from_millis(crate::world::START);
        assert_eq!(c.wall_ms(), c.active_ms());
        c.advance(1_000);
        c.sleep(60_000);
        c.advance(500);
        assert_eq!(c.wall_elapsed(), 61_500);
        assert_eq!(c.active_elapsed(), 1_500);
        assert_eq!(c.slept_ms(), 60_000);
        assert_eq!(c.wall_ms(), c.epoch_ms() + 61_500);
        let mut far = VirtualClock::new(u64::MAX - 1);
        far.advance(10);
        assert_eq!((far.wall_ms(), far.active_ms()), (u64::MAX, u64::MAX));
        assert_eq!(VirtualClock::from_millis(-5).epoch_ms(), 0);
    }

    #[test]
    fn crash_fires_once_at_its_hit() {
        let mut c = CrashInjector::new();
        c.arm_after("move:copied", 2);
        c.arm("probation:exec");
        assert!(!c.check("move:copied"));
        assert!(!c.check("move:copied"));
        assert!(!c.check("other"));
        assert!(c.check("move:copied"));
        assert!(!c.check("move:copied"), "spent");
        assert!(c.check("probation:exec"));
        assert!(!c.check("probation:exec"));
        assert_eq!(c.crashes(), &["move:copied", "probation:exec"]);
        assert!(c.armed().is_empty());

        // Two points at one boundary: a hit moves both, a crash records once.
        c.arm("b");
        c.arm_after("b", 1);
        assert!(c.check("b"));
        assert_eq!(c.armed(), &[Armed { boundary: "b", countdown: 0 }]);
        c.disarm_all();
        assert!(!c.check("b"));
        assert_eq!(c.crashes(), &["move:copied", "probation:exec", "b"]);
        assert!(serde_json::to_string(&c).is_ok());
    }

    #[test]
    fn fence_refuses_stale_and_unpromoted_effects() {
        let mut f: EpochFence<&str> = EpochFence::new();
        assert_eq!(f.record_effect("hub", 1, "send").unwrap_err(), FenceViolation::Unpromoted { key: "hub", epoch: 1, authoritative: None, label: "send" });
        f.promote("hub", 1).unwrap();
        f.record_effect("hub", 1, "send").unwrap();
        f.promote("hub", 3).unwrap();
        let stale = f.record_effect("hub", 1, "send").unwrap_err();
        assert_eq!(stale, FenceViolation::Stale { key: "hub", epoch: 1, authoritative: 3, label: "send" });
        assert_eq!(stale.name(), "epoch-fenced");
        assert_eq!(stale.failure().name.as_deref(), Some("epoch-fenced"));
        assert!(matches!(f.record_effect("hub", 4, "send"), Err(FenceViolation::Unpromoted { authoritative: Some(3), .. })));
        assert_eq!(f.promote("hub", 3).unwrap_err(), FenceViolation::NotRising { key: "hub", epoch: 3, authoritative: 3 });
        assert_eq!(f.promote("hub", 2).unwrap_err().name(), "epoch-rises");
        f.record_effect("hub", 3, "push").unwrap();
        assert_eq!(f.authoritative(&"hub"), Some(3));
        assert_eq!(f.effects(), &[("hub", 1, "send"), ("hub", 3, "push")]);
        f.promote("place", 1).unwrap();
        f.record_effect("place", 1, "start").unwrap();
    }

    #[test]
    fn ledger_conserves_obligations() {
        let mut l: ObligationLedger<u32> = ObligationLedger::new();
        l.open(1, "pending-reply").unwrap();
        l.open(2, "outbox").unwrap();
        l.open(3, "handoff").unwrap();
        assert_eq!(l.open(1, "pending-reply").unwrap_err(), LedgerViolation::Reopened { key: 1, kind: "pending-reply" });
        l.resolve(1, Resolution::Completed).unwrap();
        l.resolve(3, Resolution::Carried).unwrap();
        assert_eq!(l.open_keys(), vec![2]);
        let open = l.assert_quiescent().unwrap_err();
        assert_eq!(open, LedgerViolation::Unresolved { open: vec![(2, "outbox")] });
        assert_eq!(open.name(), "obligations-conserved");
        assert_eq!(l.resolve(1, Resolution::Voided).unwrap_err(), LedgerViolation::DoubleResolved { key: 1, first: Resolution::Completed, second: Resolution::Voided });
        assert_eq!(l.resolve(9, Resolution::Voided).unwrap_err().name(), "obligation-resolved-once");
        l.resolve(2, Resolution::Voided).unwrap();
        l.assert_quiescent().unwrap();
        assert_eq!((l.count(Resolution::Completed), l.count(Resolution::Carried), l.count(Resolution::Voided)), (1, 1, 1));
        assert_eq!(l.resolution(&3), Some(Resolution::Carried));
    }

    #[test]
    fn taint_follows_grants_and_allowlist() {
        let mut t: TaintOracle<&str, &str> = TaintOracle::new();
        t.seal("token", ["t1"]);
        t.allow_host(&"token", "api.example.com").unwrap();
        t.check_delivery(&"token", &"t1").unwrap();
        let leak = t.check_delivery(&"token", &"t2").unwrap_err();
        assert_eq!(leak, TaintViolation::Delivered { secret: "token", recipient: "t2" });
        assert_eq!(leak.name(), "sealed-noninterference");
        t.grant(&"token", "t2").unwrap();
        t.check_delivery(&"token", &"t2").unwrap();
        t.revoke(&"token", &"t1").unwrap();
        assert!(t.check_delivery(&"token", &"t1").is_err(), "a revoked grant no longer reads");
        t.check_redirect(&"token", "api.example.com").unwrap();
        let off = t.check_redirect(&"token", "evil.example").unwrap_err();
        assert_eq!(off.name(), "sealed-redirect-allowlisted");
        assert!(off.to_string().contains("evil.example"));
        assert_eq!(t.check_delivery(&"other", &"t1").unwrap_err(), TaintViolation::Unsealed { secret: "other" });
        assert!(t.grant(&"other", "t1").is_err());
        t.seal("token", ["t3"]);
        assert!(t.check_delivery(&"token", &"t2").is_err(), "resealing replaces grants");
        t.check_redirect(&"token", "api.example.com").unwrap();
        assert!(t.is_sealed(&"token") && !t.is_sealed(&"other"));
    }

    #[test]
    fn wait_graph_wakes_once_after_all_settle() {
        let mut g: WaitGraphOracle<&str> = WaitGraphOracle::new(2);
        g.wait("p", ["a", "b", "c"]).unwrap();
        g.settle(&"a", Settle::Completed).unwrap();
        assert_eq!(g.wake(&"p").unwrap_err(), WaitViolation::EarlyWake { parent: "p", pending: vec!["b", "c"] });
        g.settle(&"b", Settle::Cancelled).unwrap();
        g.settle(&"c", Settle::Completed).unwrap();
        assert_eq!(g.due_wakes(), vec!["p"]);
        assert_eq!(g.assert_quiescent().unwrap_err(), WaitViolation::LostWake { parent: "p" });
        g.wake(&"p").unwrap();
        let dup = g.wake(&"p").unwrap_err();
        assert_eq!(dup, WaitViolation::DuplicateWake { parent: "p" });
        assert_eq!(dup.name(), "wait-wake-once");
        g.assert_quiescent().unwrap();
        assert_eq!(g.settle(&"a", Settle::Completed).unwrap_err().name(), "wait-graph-sound");
        assert_eq!(g.settle(&"z", Settle::Completed).unwrap_err(), WaitViolation::UnknownChild { child: "z" });
        assert_eq!(g.wake(&"q").unwrap_err(), WaitViolation::SpuriousWake { parent: "q" });

        // A woken parent waits again: a new batch, a second wake.
        g.wait("p", ["d"]).unwrap();
        g.settle(&"d", Settle::Completed).unwrap();
        g.wake(&"p").unwrap();
        assert_eq!(g.wakes(&"p"), 2);
    }

    #[test]
    fn wait_graph_cancel_depth_and_shape() {
        let mut g: WaitGraphOracle<&str> = WaitGraphOracle::new(2);
        g.wait("root", ["mid"]).unwrap();
        g.wait("mid", ["leaf"]).unwrap();
        assert_eq!((g.depth(&"root"), g.depth(&"mid"), g.depth(&"leaf")), (0, 1, 2));
        let deep = g.wait("leaf", ["x"]).unwrap_err();
        assert_eq!(deep, WaitViolation::TooDeep { parent: "leaf", child: "x", depth: 3, max: 2 });
        assert_eq!(deep.name(), "wait-depth-bounded");
        // A chain grafted under a new root counts its own height too.
        assert!(matches!(g.wait("top", ["root"]), Err(WaitViolation::TooDeep { depth: 3, .. })));
        assert!(matches!(g.wait("leaf", ["root"]), Err(WaitViolation::Cycle { .. })));
        assert!(matches!(g.wait("other", ["leaf"]), Err(WaitViolation::TwoParents { other: "mid", .. })));

        // Cancel goes down: no wake owed, children must still settle.
        // (Quiescence reports parents in key order: "mid" before "root".)
        g.cancel("mid");
        assert_eq!(g.assert_quiescent().unwrap_err(), WaitViolation::Pending { parent: "mid", children: vec!["leaf"] });
        g.settle(&"leaf", Settle::Cancelled).unwrap();
        assert_eq!(g.assert_quiescent().unwrap_err(), WaitViolation::Pending { parent: "root", children: vec!["mid"] });
        g.settle(&"mid", Settle::Cancelled).unwrap();
        assert_eq!(g.assert_quiescent().unwrap_err(), WaitViolation::LostWake { parent: "root" });
        g.wake(&"root").unwrap();
        g.assert_quiescent().unwrap();
        assert!(g.due_wakes().is_empty(), "a cancelled parent owes no wake");
        assert_eq!(g.wake(&"mid").unwrap_err(), WaitViolation::WakeAfterCancel { parent: "mid" });
        assert_eq!(g.wait("mid", ["y"]).unwrap_err().name(), "wait-graph-sound");
        assert!(serde_json::to_value(&g).is_ok());
    }

    // P2-1: a child settled Cancelled is cancelled itself, so the cancel
    // goes on down through the middle of a cascade.
    #[test]
    fn wait_graph_cancel_goes_down_through_a_settled_child() {
        let mut g: WaitGraphOracle<&str> = WaitGraphOracle::new(3);
        g.wait("R", ["M"]).unwrap();
        g.wait("M", ["L"]).unwrap();
        g.cancel("R");
        g.settle(&"M", Settle::Cancelled).unwrap();
        // A buggy system: the cancelled M spawns again, or a late child wakes it.
        assert_eq!(g.wait("M", ["X"]).unwrap_err(), WaitViolation::WaitAfterCancel { parent: "M" });
        assert_eq!(g.wake(&"M").unwrap_err(), WaitViolation::WakeAfterCancel { parent: "M" });
        assert!(!g.due_wakes().contains(&"M"));
        assert_eq!(g.assert_quiescent().unwrap_err(), WaitViolation::Pending { parent: "M", children: vec!["L"] });
        // The correct cascade: the cancel reaches L, nothing is woken, all quiet.
        g.settle(&"L", Settle::Cancelled).unwrap();
        assert!(g.due_wakes().is_empty());
        g.assert_quiescent().unwrap();
        assert_eq!((g.wakes(&"R"), g.wakes(&"M")), (0, 0));

        // A child that completed is not cancelled: it may wait again.
        let mut h: WaitGraphOracle<&str> = WaitGraphOracle::new(2);
        h.wait("p", ["c"]).unwrap();
        h.settle(&"c", Settle::Completed).unwrap();
        h.wait("c", ["d"]).unwrap();
    }

    // M5: waiting on nothing opens no batch and owes no wake.
    #[test]
    fn wait_graph_empty_wait_is_a_no_op() {
        let mut g: WaitGraphOracle<&str> = WaitGraphOracle::new(2);
        g.wait("p", Vec::<&str>::new()).unwrap();
        assert!(g.due_wakes().is_empty());
        g.assert_quiescent().unwrap();
        assert_eq!(g.wake(&"p").unwrap_err(), WaitViolation::SpuriousWake { parent: "p" });
        g.cancel("q");
        assert_eq!(g.wait("q", Vec::<&str>::new()).unwrap_err(), WaitViolation::WaitAfterCancel { parent: "q" });
    }

    // M2: carry hands an obligation to its successor at once, or not at all.
    #[test]
    fn ledger_carry_hands_on_atomically() {
        let mut l: ObligationLedger<&str> = ObligationLedger::new();
        l.open("s1", "pending-reply").unwrap();
        l.carry("s1", "s2").unwrap();
        assert_eq!(l.resolution(&"s1"), Some(Resolution::Carried));
        assert_eq!(l.open_keys(), vec!["s2"]);
        assert_eq!(l.assert_quiescent().unwrap_err(), LedgerViolation::Unresolved { open: vec![("s2", "pending-reply")] }, "the successor owes it now");
        let before = l.clone();
        assert_eq!(l.carry("s1", "s3").unwrap_err(), LedgerViolation::DoubleResolved { key: "s1", first: Resolution::Carried, second: Resolution::Carried });
        assert_eq!(l.carry("nope", "s3").unwrap_err(), LedgerViolation::Unknown { key: "nope", resolution: Resolution::Carried });
        assert_eq!(l.carry("s2", "s2").unwrap_err(), LedgerViolation::Reopened { key: "s2", kind: "pending-reply" });
        assert_eq!(l.carry("s2", "s1").unwrap_err(), LedgerViolation::Reopened { key: "s1", kind: "pending-reply" });
        assert_eq!(l, before, "a refused carry changes nothing");
        l.carry("s2", "s3").unwrap();
        l.resolve("s3", Resolution::Completed).unwrap();
        l.assert_quiescent().unwrap();
        assert_eq!((l.count(Resolution::Carried), l.count(Resolution::Completed)), (2, 1));
    }

    // M6: the allowlist shrinks on the same secret.
    #[test]
    fn taint_allowlist_shrinks() {
        let mut t: TaintOracle<&str, &str> = TaintOracle::new();
        t.seal("token", ["t1"]);
        t.allow_host(&"token", "a.example").unwrap();
        t.allow_host(&"token", "b.example").unwrap();
        t.disallow_host(&"token", "a.example").unwrap();
        assert_eq!(t.check_redirect(&"token", "a.example").unwrap_err(), TaintViolation::Redirected { secret: "token", host: "a.example".to_owned() });
        t.check_redirect(&"token", "b.example").unwrap();
        t.disallow_host(&"token", "never.example").unwrap();
        assert_eq!(t.disallow_host(&"other", "a.example").unwrap_err(), TaintViolation::Unsealed { secret: "other" });
    }

    // M1: maps serialize as ordered [key, value] pairs, so tuple keys work in
    // `observe()` (serde_json refuses non-string object keys).
    #[test]
    fn tuple_keys_serialize_as_pairs() {
        let mut f: EpochFence<(u64, u64)> = EpochFence::new();
        f.promote((2, 7), 1).unwrap();
        f.promote((1, 9), 3).unwrap();
        f.record_effect((1, 9), 3, "send").unwrap();
        assert_eq!(serde_json::to_value(&f).unwrap(), serde_json::json!({ "authoritative": [[[1, 9], 3], [[2, 7], 1]], "effects": [[[1, 9], 3, "send"]] }));

        let mut l: ObligationLedger<(u64, u64)> = ObligationLedger::new();
        l.open((1, 1), "outbox").unwrap();
        l.carry((1, 1), (2, 1)).unwrap();
        assert_eq!(
            serde_json::to_value(&l).unwrap(),
            serde_json::json!({ "entries": [[[1, 1], { "kind": "outbox", "resolution": "carried" }], [[2, 1], { "kind": "outbox", "resolution": null }]] })
        );

        let mut t: TaintOracle<(u8, u8), (u64, u64)> = TaintOracle::new();
        t.seal((1, 2), [(0, 1)]);
        t.allow_host(&(1, 2), "a.example").unwrap();
        assert_eq!(serde_json::to_value(&t).unwrap(), serde_json::json!({ "sealed": [[[1, 2], { "principals": [[0, 1]], "hosts": ["a.example"] }]] }));

        let mut g: WaitGraphOracle<(u64, u64)> = WaitGraphOracle::new(2);
        g.wait((0, 0), [(1, 0), (1, 1)]).unwrap();
        g.settle(&(1, 0), Settle::Completed).unwrap();
        let v = serde_json::to_value(&g).unwrap();
        assert_eq!(v["parent_of"], serde_json::json!([[[1, 0], [0, 0]], [[1, 1], [0, 0]]]));
        assert_eq!(v["settled"], serde_json::json!([[[1, 0], "completed"]]));
        assert_eq!(v["batches"], serde_json::json!([[[0, 0], { "children": [[1, 0], [1, 1]], "woken": false }]]));
    }
}
