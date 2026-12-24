//! The write path: one usage event per model request, kept once by its key,
//! and on being kept added to every rollup in the same transaction.
//!
//! The gateway's records and the node importer's events both come through
//! [`put`], so a request is counted the same way, and once, whichever path
//! sees it first, and once for ever: the key of every event counted is kept
//! (`usage_seen`), so an event read again after it was cut is not counted
//! again. A put is two inserts and five primary-key upserts, and for an
//! event of a thread two seeks of `usage_event_thread_at` (its gap since
//! the thread's last request, and the next one's to it when it came late):
//! its cost does not grow with the history.

use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicI64, AtomicU64, Ordering};
use std::sync::Arc;

use pill_gateway::hub::RequestRecord;
use pill_proto::usage::{dedupe_key, dim, family, DeltaKey, ImportProgress, ImportedUsage, Tokens, UsageDelta, UsageDim, UsageTick};
use pill_proto::Millis;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use sha2::{Digest, Sha256};

use super::price::Book;
use super::zone::{week_of, Zone, HOUR_MS};

/// Where an event came from.
pub const FROM_GATEWAY: u8 = 1;
pub const FROM_IMPORT: u8 = 2;

/// A closed set of names kept as text: each value its one name, and no
/// other text read as one of them.
macro_rules! closed_names {
    ($(#[$meta:meta])* $name:ident { $($variant:ident => $text:literal),+ $(,)? }) => {
        $(#[$meta])*
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
        pub enum $name {
            $($variant),+
        }

        impl $name {
            pub const ALL: &'static [$name] = &[$($name::$variant),+];

            pub fn as_str(self) -> &'static str {
                match self {
                    $($name::$variant => $text),+
                }
            }

            /// The value a name is, ASCII case aside; none for any other text.
            pub fn parse(text: &str) -> Option<$name> {
                let text = text.trim();
                $name::ALL.iter().copied().find(|value| value.as_str().eq_ignore_ascii_case(text))
            }
        }
    };
}

closed_names! {
    /// Why the turn a request belongs to woke.
    WakeCause {
        Member => "member",
        JobEnded => "job_ended",
        HelperDone => "helper_done",
        Routine => "routine",
        RetryResume => "retry_resume",
        ClaudeBgTask => "claude_bg_task",
        CheckIn => "check_in",
        AskAnswered => "ask_answered",
        ScheduledWake => "scheduled_wake",
        Other => "other",
    }
}

closed_names! {
    /// Why the router sent a request where it did (`pill-router` wave 1);
    /// `speed_downgraded`: asked for a speed (service tier) the route
    /// refused, it ran once more at `standard` (pill-router `2e4d0bf`).
    RouteSwitchReason {
        StickyHit => "sticky_hit",
        StickyWaitHit => "sticky_wait_hit",
        NewBinding => "new_binding",
        NoSession => "no_session",
        ColdRotation => "cold_rotation",
        FailoverHardLock => "failover_hard_lock",
        FailoverTransientLock => "failover_transient_lock",
        FailoverExhausted => "failover_exhausted",
        FailoverBusy => "failover_busy",
        FailoverAttemptError => "failover_attempt_error",
        FailoverTransportFallback => "failover_transport_fallback",
        FailoverRemoved => "failover_removed",
        SpeedDowngraded => "speed_downgraded",
    }
}

impl RouteSwitchReason {
    /// `sticky`: the account the session was bound to, so its cache;
    /// `initial`: the session's first binding, or none; `switched`: moved
    /// off the bound account, so a cold cache there.
    pub fn category(self) -> &'static str {
        match self {
            RouteSwitchReason::StickyHit | RouteSwitchReason::StickyWaitHit => "sticky",
            RouteSwitchReason::NewBinding | RouteSwitchReason::NoSession => "initial",
            _ => "switched",
        }
    }
}

closed_names! {
    /// How the router reached the provider.
    RouterTransport {
        HttpOauth => "http_oauth",
        Acp => "acp",
        Api => "api",
    }
}

closed_names! {
    /// How a request's prompt prefix stood to the session's last one.
    PrevPrefixMatch {
        Hit => "hit",
        Mutated => "mutated",
        Shrunk => "shrunk",
        NoMatch => "none",
    }
}

/// What the router says of a request's route and cache, each a closed name
/// or a hash of a fixed shape: never text of the request, a prompt or a
/// credential. Anything else it says is dropped: its response headers
/// ([`RouterDiagnostics::from_headers`]) and its `cache-recent` rows
/// ([`RouterDiagnostics::from_fields`]) go through the same checks.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RouterDiagnostics {
    /// The provider's id of the request, as the router's `cache-recent`
    /// row names it (its headers come with the request, so need none).
    pub message_id: Option<String>,
    /// `c1_` and 16 lowercase hex digits.
    pub cache_cohort: Option<String>,
    pub route_switch_reason: Option<RouteSwitchReason>,
    pub transport: Option<RouterTransport>,
    /// `p1_` and 16 lowercase hex digits.
    pub prefix_hash: Option<String>,
    /// `b1:<loc>:<ttl>:<12 hex>` or `auto:<ttl>:<12 hex>`, comma-separated,
    /// 16 at most.
    pub breakpoint_hashes: Option<String>,
    pub prev_prefix_match: Option<PrevPrefixMatch>,
    /// The speed (service tier) the answer ran at, a closed token
    /// ([`valid_speed`]): what the router applied, so a downgrade reads as
    /// `standard`. Not a column of its own: it sets the event's `fast`
    /// ([`Event::from_record`]).
    pub speed: Option<String>,
}

pub use pill_proto::usage::{valid_breakpoint_hashes, valid_cache_cohort, valid_prefix_hash, valid_speed, RouterSaid, ROUTER_HEADER_PREFIX};

/// A provider's id of a request: printable ASCII with no space, 1 to 128
/// characters; none for anything else.
pub fn valid_message_id(text: &str) -> Option<String> {
    let text = text.trim();
    ((1..=128).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_graphic())).then(|| text.to_owned())
}

/// The id an event is found by: a provider's id, or an imported event's
/// `msg:{family}:{id}` key (what a harness's own transcript names it by),
/// brought to the id in it.
pub fn join_message_id(text: &str) -> Option<String> {
    let text = text.trim();
    if text.starts_with("msg:") {
        return message_id_of_key(text);
    }
    valid_message_id(text)
}

/// A list of breakpoint hashes as a JSON row may give them: one
/// comma-separated string, or a list.
#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(untagged)]
pub enum Breakpoints {
    Joined(String),
    List(Vec<String>),
}

/// One row of the router's `cache-recent` readout, as its JSON gives it:
/// every field optional, any it adds read past, and a field of another
/// JSON type than its own read as absent, so one odd field never loses the
/// row (or the rows read with it). Taken in only through
/// [`RouterDiagnostics::from_fields`].
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Deserialize)]
#[serde(default)]
pub struct RouterFields {
    #[serde(deserialize_with = "lenient_text")]
    pub message_id: Option<String>,
    #[serde(deserialize_with = "lenient_text")]
    pub cache_cohort: Option<String>,
    #[serde(deserialize_with = "lenient_text")]
    pub route_switch_reason: Option<String>,
    #[serde(deserialize_with = "lenient_text")]
    pub transport: Option<String>,
    #[serde(deserialize_with = "lenient_text")]
    pub prefix_hash: Option<String>,
    #[serde(deserialize_with = "lenient_breakpoints")]
    pub breakpoint_hashes: Option<Breakpoints>,
    #[serde(deserialize_with = "lenient_text")]
    pub prev_prefix_match: Option<String>,
    #[serde(deserialize_with = "lenient_text")]
    pub speed: Option<String>,
    /// The cache written for 5 minutes and for an hour, as the router
    /// counted it: the event's own counts are the provider's (its cache
    /// write short and long), so these are read past and never kept.
    #[serde(deserialize_with = "lenient_count")]
    pub cache_write_5m_tokens: Option<u64>,
    #[serde(deserialize_with = "lenient_count")]
    pub cache_write_1h_tokens: Option<u64>,
}

/// A JSON string, else absent.
fn lenient_text<'de, D: serde::Deserializer<'de>>(de: D) -> Result<Option<String>, D::Error> {
    let value: Option<serde_json::Value> = serde::Deserialize::deserialize(de)?;
    Ok(value.and_then(|value| value.as_str().map(str::to_owned)))
}

/// A whole number of zero or more, else absent.
fn lenient_count<'de, D: serde::Deserializer<'de>>(de: D) -> Result<Option<u64>, D::Error> {
    let value: Option<serde_json::Value> = serde::Deserialize::deserialize(de)?;
    Ok(value.and_then(|value| value.as_u64()))
}

/// A string or a list of strings (the others in it left out), else absent.
fn lenient_breakpoints<'de, D: serde::Deserializer<'de>>(de: D) -> Result<Option<Breakpoints>, D::Error> {
    let value: Option<serde_json::Value> = serde::Deserialize::deserialize(de)?;
    Ok(match value {
        Some(serde_json::Value::String(text)) => Some(Breakpoints::Joined(text)),
        Some(serde_json::Value::Array(list)) => Some(Breakpoints::List(list.into_iter().filter_map(|item| item.as_str().map(str::to_owned)).collect())),
        _ => None,
    })
}

impl RouterDiagnostics {
    /// The router's six `x-pill-router-*` headers, names in any case: each
    /// value kept only when it is a closed name or of its fixed shape, the
    /// first such of each; every other header and value is dropped.
    pub fn from_headers<K: AsRef<str>, V: AsRef<str>>(headers: &[(K, V)]) -> RouterDiagnostics {
        let mut out = RouterDiagnostics::default();
        for (name, value) in headers {
            let name = name.as_ref().trim().to_ascii_lowercase().replace('_', "-");
            let Some(field) = name.strip_prefix(ROUTER_HEADER_PREFIX) else { continue };
            let value = value.as_ref();
            match field {
                "cache-cohort" if out.cache_cohort.is_none() => out.cache_cohort = valid_cache_cohort(value),
                "route-switch-reason" if out.route_switch_reason.is_none() => out.route_switch_reason = RouteSwitchReason::parse(value),
                "transport" if out.transport.is_none() => out.transport = RouterTransport::parse(value),
                "prefix-hash" if out.prefix_hash.is_none() => out.prefix_hash = valid_prefix_hash(value),
                "breakpoint-hashes" if out.breakpoint_hashes.is_none() => out.breakpoint_hashes = valid_breakpoint_hashes(value),
                "prev-prefix-match" if out.prev_prefix_match.is_none() => out.prev_prefix_match = PrevPrefixMatch::parse(value),
                "speed" if out.speed.is_none() => out.speed = valid_speed(value),
                _ => {}
            }
        }
        out
    }

    /// A row of the router's `cache-recent` readout, through the same checks
    /// as its headers: its message id a provider's id or an imported
    /// event's key ([`join_message_id`]).
    pub fn from_fields(fields: &RouterFields) -> RouterDiagnostics {
        let breakpoints = match &fields.breakpoint_hashes {
            Some(Breakpoints::Joined(text)) => valid_breakpoint_hashes(text),
            Some(Breakpoints::List(list)) => valid_breakpoint_hashes(&list.join(",")),
            None => None,
        };
        RouterDiagnostics {
            message_id: fields.message_id.as_deref().and_then(join_message_id),
            cache_cohort: fields.cache_cohort.as_deref().and_then(valid_cache_cohort),
            route_switch_reason: fields.route_switch_reason.as_deref().and_then(RouteSwitchReason::parse),
            transport: fields.transport.as_deref().and_then(RouterTransport::parse),
            prefix_hash: fields.prefix_hash.as_deref().and_then(valid_prefix_hash),
            breakpoint_hashes: breakpoints,
            prev_prefix_match: fields.prev_prefix_match.as_deref().and_then(PrevPrefixMatch::parse),
            speed: fields.speed.as_deref().and_then(valid_speed),
        }
    }

    /// What the gateway kept of an answer's `x-pill-router-*` headers on its
    /// record ([`RouterSaid`]), through the same checks again.
    pub fn from_said(said: &RouterSaid) -> RouterDiagnostics {
        RouterDiagnostics::from_fields(&RouterFields {
            cache_cohort: said.cache_cohort.clone(),
            route_switch_reason: said.route_switch_reason.clone(),
            transport: said.transport.clone(),
            prefix_hash: said.prefix_hash.clone(),
            breakpoint_hashes: said.breakpoint_hashes.clone().map(Breakpoints::Joined),
            prev_prefix_match: said.prev_prefix_match.clone(),
            speed: said.speed.clone(),
            ..RouterFields::default()
        })
    }

    /// The same, its text fields checked again: what is kept is only ever
    /// of the shapes [`RouterDiagnostics::from_headers`] takes, however the
    /// value was made.
    pub fn sanitized(&self) -> RouterDiagnostics {
        RouterDiagnostics {
            message_id: self.message_id.as_deref().and_then(join_message_id),
            cache_cohort: self.cache_cohort.as_deref().and_then(valid_cache_cohort),
            route_switch_reason: self.route_switch_reason,
            transport: self.transport,
            prefix_hash: self.prefix_hash.as_deref().and_then(valid_prefix_hash),
            breakpoint_hashes: self.breakpoint_hashes.as_deref().and_then(valid_breakpoint_hashes),
            prev_prefix_match: self.prev_prefix_match,
            speed: self.speed.as_deref().and_then(valid_speed),
        }
    }

    /// Whether it says anything of the route or cache (its message id
    /// aside).
    pub fn says_anything(&self) -> bool {
        self.cache_cohort.is_some() || self.route_switch_reason.is_some() || self.transport.is_some() || self.prefix_hash.is_some() || self.breakpoint_hashes.is_some() || self.prev_prefix_match.is_some()
    }
}

/// Whether a request ran at a premium speed, priced as fast: `fast` and
/// `ultrafast` (never cheaper than fast); `standard`, `flex` and none not.
pub fn premium_speed(speed: Option<&str>) -> bool {
    matches!(speed.and_then(pill_proto::catalog::normalize_speed), Some("fast" | "ultrafast"))
}

/// The provider's id in a `msg:{family}:{id}` key.
fn message_id_of_key(key: &str) -> Option<String> {
    key.strip_prefix("msg:").and_then(|rest| rest.split_once(':')).and_then(|(_, id)| valid_message_id(id))
}

/// One request's usage, as either path gives it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Event {
    pub key: String,
    /// When it ended, UTC.
    pub at_ms: i64,
    pub source: u8,
    pub provider: Option<String>,
    pub model_raw: Option<String>,
    pub harness: String,
    pub role: String,
    pub project: String,
    pub account: Option<String>,
    pub thread: Option<String>,
    pub turn: Option<String>,
    pub session: Option<String>,
    pub tokens: Tokens,
    pub gen_ms: u64,
    pub fast: bool,
    pub batch: bool,
    pub geo_us: bool,
    pub reported_usd: Option<f64>,
    /// Why its turn woke, where the hub knows.
    pub wake_cause: Option<WakeCause>,
    /// How long after the thread's last request it ended; none to have it
    /// worked out when it is kept ([`put`]), and none kept for a thread's
    /// first. Measured end to end, `at_ms` against the previous event's
    /// `at_ms` (the readout says so: `gapBasis: event_at_ms`), since an
    /// imported transcript gives a request one instant only.
    pub prev_gap_ms: Option<i64>,
    /// The provider's id of the request.
    pub message_id: Option<String>,
    /// What the router said of it.
    pub router: RouterDiagnostics,
}

impl Event {
    /// A gateway record's usage. None when the provider reported no tokens:
    /// a refusal never counts as a turn.
    pub fn from_record(record: &RequestRecord) -> Option<Event> {
        // (Kept by `project_key`: work outside projects whose root is in a
        // compartment is that compartment's, never the workspace's.)
        let tokens = pill_gateway::usage::of_record(record);
        if tokens.is_empty() {
            return None;
        }
        let key = dedupe_key(record.provider.as_deref(), record.model.as_deref(), record.provider_msg_id.as_deref(), Some(record.id.as_str()), || {
            format!("gw:{}:{}", record.at, record.thread.as_ref().map(|t| t.to_string()).unwrap_or_default())
        });
        let gen_ms = record.first_byte_ms.map(|first| record.total_ms.saturating_sub(first)).unwrap_or(0);
        let router = record.router.as_ref().map(RouterDiagnostics::from_said).unwrap_or_default();
        // Premium where it ran faster than standard: the router's word on
        // what it applied first (a downgraded request ran at `standard`),
        // else the record's own.
        let fast = premium_speed(router.speed.as_deref().or(record.speed.as_deref()));
        Some(Event {
            key,
            at_ms: record.at + record.total_ms as i64,
            source: FROM_GATEWAY,
            provider: record.provider.clone(),
            model_raw: record.model.clone(),
            harness: record.harness.clone().unwrap_or_default(),
            role: record.role.as_ref().map(|role| role.to_string()).unwrap_or_default(),
            project: project_key(record.project.as_ref(), record.compartment.as_ref()),
            account: record.account.clone(),
            thread: record.thread.as_ref().map(|thread| thread.to_string()),
            turn: record.turn.clone(),
            session: None,
            tokens,
            gen_ms,
            fast,
            batch: false,
            geo_us: record.geo_us,
            reported_usd: record.reported_usd,
            wake_cause: None,
            prev_gap_ms: None,
            message_id: record.provider_msg_id.as_deref().and_then(valid_message_id),
            router,
        })
    }

    /// An event the importer read from a harness's own transcript, or a
    /// node counted of its own thread's run outside the gateway (then with
    /// its thread and account).
    pub fn from_import(imported: &ImportedUsage) -> Option<Event> {
        if imported.tokens.is_empty() || imported.key.is_empty() {
            return None;
        }
        Some(Event {
            key: imported.key.clone(),
            at_ms: imported.at,
            source: FROM_IMPORT,
            provider: imported.provider.clone(),
            model_raw: imported.model.clone(),
            harness: imported.harness.clone(),
            role: String::new(),
            project: imported.project.clone().unwrap_or_default(),
            account: imported.account.clone().filter(|account| !account.trim().is_empty()),
            thread: imported.thread.clone().filter(|thread| !thread.trim().is_empty()),
            turn: None,
            session: imported.session.clone(),
            tokens: imported.tokens,
            gen_ms: imported.gen_ms,
            fast: premium_speed(imported.speed.as_deref()),
            batch: false,
            geo_us: false,
            reported_usd: None,
            wake_cause: None,
            prev_gap_ms: None,
            message_id: message_id_of_key(&imported.key),
            router: RouterDiagnostics::default(),
        })
    }
}

/// What the reader's fold of past weeks rests on (`read.rs` `Closed`):
/// the newest week any event fell in, and a count of the commits that
/// changed a week before it, or rebuilt the rollups.
#[derive(Debug, Default)]
pub struct History {
    pub rev: AtomicU64,
    pub newest_week: AtomicI64,
}

impl History {
    pub fn new(newest_week: Option<i64>) -> History {
        History { rev: AtomicU64::new(0), newest_week: AtomicI64::new(newest_week.unwrap_or(i64::MIN)) }
    }

    pub fn changed(&self) {
        self.rev.fetch_add(1, Ordering::AcqRel);
    }
}

/// What the write path keeps between puts.
pub struct Ingest {
    dims: HashMap<(u8, String), u32>,
    pub zone: Zone,
    pub book: Arc<Book>,
    pub tick: Tick,
    pub history: Arc<History>,
    /// A rebuild of the rollups is being made off the write lock: what
    /// lands meanwhile is added to its shadow tables too ([`Shadow`]).
    pub shadow: Option<Shadow>,
    /// Where the last rebuild of the days began ([`Bounds::cut`]): the days
    /// before it hold the usage before it, in the zone they were kept in.
    pub frontier: (i64, i64),
    /// The events before this were cut ([`EVENTS_CUT`]): an event older is
    /// counted in the rollups but its row is not kept, so the events kept
    /// stay every event from the oldest of them on, as a rebuild reads them.
    pub events_cut: i64,
    /// The hours before this were cut ([`HOURS_CUT`]): an event in one is
    /// counted in the days, weeks and totals only.
    pub hours_cut: i64,
    /// This transaction wrote into a week before the newest: said once it
    /// has committed, so no fold is taken of a past it does not hold.
    past_written: bool,
}

/// A rebuild in the making: the zone its days are kept in, whether it
/// makes the hours again too, and where it begins.
#[derive(Clone, Debug)]
pub struct Shadow {
    pub zone: Zone,
    pub hours: bool,
    pub bounds: Bounds,
}

/// Deltas since the last tick, merged by rollup key. What a transaction
/// adds is staged, and joins the tick only once it has committed.
///
/// A tick's `from` is the watermark the tick before it ended on, so ticks
/// follow each other with no gap. A dashboard read cuts the tick at its
/// snapshot ([`Tick::cut`]): every event the snapshot holds is in a tick
/// ending at or before its watermark, and the next tick starts there.
#[derive(Default)]
pub struct Tick {
    /// The watermark the last tick cut ended on.
    sent: u64,
    from: Option<u64>,
    watermark: u64,
    deltas: BTreeMap<DeltaKey, UsageDelta>,
    dims: Vec<UsageDim>,
    staged: Vec<(u64, UsageDelta)>,
    staged_dims: Vec<UsageDim>,
    /// Ticks cut and not yet sent, oldest first.
    ready: Vec<UsageTick>,
    importing: Option<Vec<ImportProgress>>,
    changed: bool,
    /// Told when there is something to send ([`Tick::landed`]).
    landed: Arc<tokio::sync::Notify>,
}

/// More keys than this waiting means nobody takes the ticks: they are
/// dropped, and the gap they leave makes any client read again.
const TICK_MOST: usize = 20_000;
/// Ticks cut and waiting at most; past this the oldest go, and the gap
/// makes a client read again.
const READY_MOST: usize = 64;

impl Tick {
    /// Ticks that follow on from event `sent`.
    pub fn starting(sent: u64) -> Tick {
        Tick { sent, watermark: sent, ..Tick::default() }
    }

    /// Told each time something lands for a tick to say, so nobody looks
    /// while nothing does.
    pub fn landed(&self) -> Arc<tokio::sync::Notify> {
        self.landed.clone()
    }

    fn add(&mut self, id: u64, delta: UsageDelta) {
        self.staged.push((id, delta));
    }

    /// The transaction committed: what it staged joins the tick.
    pub fn commit(&mut self) {
        if !self.staged.is_empty() {
            self.landed.notify_one();
        }
        for (id, delta) in std::mem::take(&mut self.staged) {
            if self.deltas.len() >= TICK_MOST {
                // Dropped: the next tick starts after a gap.
                self.deltas.clear();
                self.dims.clear();
                self.from = Some(id.saturating_sub(1).max(self.sent + 1));
            }
            if self.from.is_none() {
                self.from = Some(self.sent);
            }
            self.watermark = self.watermark.max(id);
            pill_proto::usage::merge_deltas(&mut self.deltas, &delta);
        }
        self.dims.append(&mut self.staged_dims);
    }

    /// The transaction did not commit.
    pub fn discard(&mut self) {
        self.staged.clear();
        self.staged_dims.clear();
    }

    /// The import progress changed: the next tick says it.
    pub fn importing(&mut self, progress: Vec<ImportProgress>) {
        self.importing = Some(progress);
        self.landed.notify_one();
    }

    /// The settings changed: the next tick says to read again.
    pub fn changed(&mut self) {
        self.changed = true;
        self.landed.notify_one();
    }

    /// Ends the tick being gathered here: what landed so far goes in a
    /// tick of its own, and the next starts from it.
    pub fn cut(&mut self, at: Millis) {
        if self.from.is_none() && self.importing.is_none() && !self.changed {
            return;
        }
        let (from, watermark) = match self.from.take() {
            Some(from) => (from, self.watermark),
            None => (self.sent, self.sent),
        };
        self.sent = watermark;
        let deltas: Vec<UsageDelta> = std::mem::take(&mut self.deltas).into_values().collect();
        if self.ready.len() >= READY_MOST {
            self.ready.remove(0);
        }
        self.ready.push(UsageTick { from, watermark, at, deltas, dims: std::mem::take(&mut self.dims), importing: self.importing.take(), changed: std::mem::take(&mut self.changed) });
    }

    /// The ticks to send, oldest first: those cut, and what landed since.
    pub fn take(&mut self, at: Millis) -> Vec<UsageTick> {
        self.cut(at);
        std::mem::take(&mut self.ready)
    }
}

/// No rebuild ever cut the days: every day is in the one zone.
pub const NO_FRONTIER: (i64, i64) = (i64::MIN, i64::MIN);

/// The day usage at `at_ms` is kept on in `zone`, the days before
/// `frontier` being as they were kept: what is before its instant goes on a
/// day before its day, and what is after on its day or later. Only the one
/// day where two zones meet is moved, by hours at most.
pub fn day_in(zone: &Zone, frontier: (i64, i64), at_ms: i64) -> i32 {
    let (from_ms, first_day) = frontier;
    let day = zone.day(at_ms) as i64;
    let day = if at_ms < from_ms { day.min(first_day.saturating_sub(1)) } else { day.max(first_day) };
    day.clamp(i32::MIN as i64, i32::MAX as i64) as i32
}

impl Ingest {
    /// The day an event at `at_ms` is kept on.
    pub fn day_of(&self, at_ms: i64) -> i32 {
        day_in(&self.zone, self.frontier, at_ms)
    }

    pub fn new(zone: Zone, book: Arc<Book>) -> Ingest {
        Ingest { dims: HashMap::new(), zone, book, tick: Tick::default(), history: Arc::new(History::default()), shadow: None, frontier: NO_FRONTIER, events_cut: i64::MIN, hours_cut: i64::MIN, past_written: false }
    }

    /// After a write that did not commit: the dims it made are not there,
    /// and nothing it staged is told.
    pub fn forget(&mut self) {
        self.dims.clear();
        self.tick.discard();
        self.past_written = false;
    }

    /// After a write that committed: its deltas are told, and a change to
    /// a past week is said.
    pub fn committed(&mut self) {
        self.tick.commit();
        if std::mem::take(&mut self.past_written) {
            self.history.changed();
        }
    }

    fn dim(&mut self, tx: &Transaction, kind: u8, name: &str, display: Option<&str>, provider: Option<u32>) -> rusqlite::Result<u32> {
        if let Some(id) = self.dims.get(&(kind, name.to_owned())) {
            return Ok(*id);
        }
        let held: Option<u32> = tx.prepare_cached("SELECT id FROM usage_dim WHERE kind = ?1 AND name = ?2")?.query_row(params![kind, name], |row| row.get(0)).optional()?;
        let id = match held {
            Some(id) => id,
            None => {
                tx.prepare_cached("INSERT INTO usage_dim (kind, name) VALUES (?1, ?2)")?.execute(params![kind, name])?;
                let id = tx.last_insert_rowid() as u32;
                self.tick.staged_dims.push(UsageDim { id, kind, name: name.to_owned(), display: display.map(str::to_owned), provider });
                id
            }
        };
        self.dims.insert((kind, name.to_owned()), id);
        Ok(id)
    }
}

/// The rows an event adds to, with its dims.
#[derive(Clone, Copy, Debug)]
pub struct Keyed {
    pub hour: i64,
    pub day: i32,
    pub model: u32,
    pub harness: u32,
    pub role: u32,
    pub project: u32,
    pub provider: u32,
    pub tier: u8,
}

fn upsert_sql(table: &str) -> String {
    format!(
        "INSERT INTO {table} (bucket, model, harness, role, project, tier, provider, events, input, output, reasoning, cache_read, cache_write_short, cache_write_long, gen_ms) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15) \
         ON CONFLICT (bucket, model, harness, role, project, tier) DO UPDATE SET \
           events = events + excluded.events, input = input + excluded.input, output = output + excluded.output, \
           reasoning = reasoning + excluded.reasoning, cache_read = cache_read + excluded.cache_read, \
           cache_write_short = cache_write_short + excluded.cache_write_short, \
           cache_write_long = cache_write_long + excluded.cache_write_long, gen_ms = gen_ms + excluded.gen_ms"
    )
}

thread_local! {
    static SQL: [String; 5] = [
        upsert_sql("usage_rollup_hour"),
        upsert_sql("usage_rollup_day"),
        upsert_sql("usage_rollup_week"),
        upsert_sql("temp.usage_rollup_hour_next"),
        upsert_sql("temp.usage_rollup_day_next"),
    ];
}

/// Adds `events` events of these sums to one rollup table at `bucket`.
#[allow(clippy::too_many_arguments)]
pub fn add_to(tx: &Transaction, table: usize, bucket: i64, k: &Keyed, events: u64, t: &Tokens, gen_ms: u64) -> rusqlite::Result<()> {
    SQL.with(|sql| -> rusqlite::Result<()> {
        tx.prepare_cached(&sql[table])?.execute(params![
            bucket,
            k.model,
            k.harness,
            k.role,
            k.project,
            k.tier,
            k.provider,
            events as i64,
            t.input as i64,
            t.output as i64,
            t.reasoning as i64,
            t.cache_read as i64,
            t.cache_write_short as i64,
            t.cache_write_long as i64,
            gen_ms as i64
        ])?;
        Ok(())
    })
}

pub const HOUR: usize = 0;
pub const DAY: usize = 1;
pub const WEEK: usize = 2;
/// A rebuild's shadow hours and days ([`Shadow`]).
pub const HOUR_NEXT: usize = 3;
pub const DAY_NEXT: usize = 4;

/// Adds to the all-time total of a model.
#[allow(clippy::too_many_arguments)]
pub fn add_to_total(tx: &Transaction, model: u32, tier: u8, provider: u32, first: i64, last: i64, events: u64, t: &Tokens, gen_ms: u64) -> rusqlite::Result<()> {
    tx.prepare_cached(
        "INSERT INTO usage_rollup_model_total (model, tier, provider, first_at_ms, last_at_ms, events, input, output, reasoning, cache_read, cache_write_short, cache_write_long, gen_ms) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13) \
         ON CONFLICT (model, tier) DO UPDATE SET \
           first_at_ms = min(first_at_ms, excluded.first_at_ms), last_at_ms = max(last_at_ms, excluded.last_at_ms), \
           events = events + excluded.events, input = input + excluded.input, output = output + excluded.output, \
           reasoning = reasoning + excluded.reasoning, cache_read = cache_read + excluded.cache_read, \
           cache_write_short = cache_write_short + excluded.cache_write_short, \
           cache_write_long = cache_write_long + excluded.cache_write_long, gen_ms = gen_ms + excluded.gen_ms",
    )?
    .execute(params![
        model,
        tier,
        provider,
        first,
        last,
        events as i64,
        t.input as i64,
        t.output as i64,
        t.reasoning as i64,
        t.cache_read as i64,
        t.cache_write_short as i64,
        t.cache_write_long as i64,
        gen_ms as i64
    ])?;
    Ok(())
}

pub fn add_activity(tx: &Transaction, day: i32, events: u64) -> rusqlite::Result<()> {
    tx.prepare_cached("INSERT INTO usage_day_activity (day, events) VALUES (?1, ?2) ON CONFLICT (day) DO UPDATE SET events = events + excluded.events")?
        .execute(params![day, events as i64])?;
    Ok(())
}

/// Adds what an event brings (`events` of it, these tokens) to every rollup
/// of its keys (the hours with `hours`), to a rebuild's shadow when one is
/// being made, and to the next tick.
#[allow(clippy::too_many_arguments)]
fn add_keyed(tx: &Transaction, ingest: &mut Ingest, id: u64, at_ms: i64, keyed: &Keyed, events: u64, t: &Tokens, gen_ms: u64, hours: bool) -> rusqlite::Result<()> {
    if hours {
        add_to(tx, HOUR, keyed.hour, keyed, events, t, gen_ms)?;
    }
    add_to(tx, DAY, keyed.day as i64, keyed, events, t, gen_ms)?;
    let week = week_of(keyed.day) as i64;
    add_to(tx, WEEK, week, keyed, events, t, gen_ms)?;
    if week < ingest.history.newest_week.fetch_max(week, Ordering::AcqRel) {
        ingest.past_written = true;
    }
    add_to_total(tx, keyed.model, keyed.tier, keyed.provider, at_ms, at_ms, events, t, gen_ms)?;
    if events > 0 {
        add_activity(tx, keyed.day, events)?;
    }
    if let Some(shadow) = &ingest.shadow {
        // What the rebuild's snapshot read not: only what falls in the part
        // it makes again.
        if hours && shadow.hours && shadow.bounds.split.is_some_and(|split| keyed.hour > split) {
            add_to(tx, HOUR_NEXT, keyed.hour, keyed, events, t, gen_ms)?;
        }
        if let Some(cut) = shadow.bounds.cut.filter(|(from_ms, _)| at_ms >= *from_ms) {
            let day = day_in(&shadow.zone, cut, at_ms);
            add_to(tx, DAY_NEXT, day as i64, &Keyed { day, ..*keyed }, events, t, gen_ms)?;
        }
    }
    ingest.tick.add(
        id,
        UsageDelta {
            bucket_hour: keyed.hour,
            day: keyed.day,
            model: keyed.model,
            harness: keyed.harness,
            role: keyed.role,
            project: keyed.project,
            provider: keyed.provider,
            tier: keyed.tier,
            events: events as u32,
            input: t.input,
            output: t.output,
            reasoning: t.reasoning,
            cache_read: t.cache_read,
            cache_write_short: t.cache_write_short,
            cache_write_long: t.cache_write_long,
            gen_ms,
        },
    );
    Ok(())
}

/// An event kept already, as it is kept.
struct Held {
    id: i64,
    source: u8,
    at_ms: i64,
    keyed: Keyed,
    tokens: Tokens,
    gen_ms: u64,
}

/// What `new` adds to `old`, when it holds every count of it and more: the
/// rest of an answer read in parts (Claude Code writes an answer a block at
/// a time, each with the usage so far).
fn grown(old: &Tokens, new: &Tokens) -> Option<Tokens> {
    let more = new.input >= old.input
        && new.output >= old.output
        && new.reasoning >= old.reasoning
        && new.cache_read >= old.cache_read
        && new.cache_write_short >= old.cache_write_short
        && new.cache_write_long >= old.cache_write_long
        && new.total() > old.total();
    more.then(|| Tokens {
        input: new.input - old.input,
        output: new.output - old.output,
        reasoning: new.reasoning - old.reasoning,
        cache_read: new.cache_read - old.cache_read,
        cache_write_short: new.cache_write_short - old.cache_write_short,
        cache_write_long: new.cache_write_long - old.cache_write_long,
    })
}

/// The hash an event's key is kept by in `usage_seen`.
pub fn seen_hash(key: &str) -> [u8; 16] {
    let mut h = [0; 16];
    h.copy_from_slice(&Sha256::digest(key.as_bytes())[..16]);
    h
}

/// Keeps an event once, however old. On its first time it is added to the
/// hour, day and week rollups, the model's total and the day's activity,
/// and to the next tick; a second time changes nothing, even after its
/// event was cut, but for an imported answer by its provider's id that has
/// grown since (the rest of it read later, its event still kept): then
/// only what it grew by is added, and it stays one event. A gateway's
/// record of a request is never changed by an import. An event older than
/// the events kept ([`Ingest::events_cut`]) takes a number, so ticks follow
/// on, but its row goes at once; one in an hour cut is not in the hours.
/// Returns whether anything was kept.
pub fn put(tx: &Transaction, ingest: &mut Ingest, event: &Event) -> rusqlite::Result<bool> {
    Ok(put_delta(tx, ingest, event)?.is_some())
}

/// What [`put`] counted of an event: the requests it adds (one for an event
/// kept the first time, none for an answer that grew) and the tokens.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Counted {
    pub requests: u64,
    pub tokens: Tokens,
}

/// [`put`], saying what it counted: none for an event counted before (kept,
/// or cut since: `usage_seen`), or read again no larger; for an answer
/// that grew, only what it grew by.
pub fn put_delta(tx: &Transaction, ingest: &mut Ingest, event: &Event) -> rusqlite::Result<Option<Counted>> {
    if event.tokens.is_empty() {
        return Ok(None);
    }
    let held: Option<Held> = tx
        .prepare_cached(
            "SELECT id, source, at_ms, model, harness, role, project, tier, provider, input, output, reasoning, cache_read, cache_write_short, cache_write_long, gen_ms \
             FROM usage_event WHERE dedupe_key = ?1",
        )?
        .query_row([&event.key], |row| {
            Ok(Held {
                id: row.get(0)?,
                source: row.get(1)?,
                at_ms: row.get(2)?,
                keyed: Keyed { hour: 0, day: 0, model: row.get(3)?, harness: row.get(4)?, role: row.get(5)?, project: row.get(6)?, tier: row.get(7)?, provider: row.get(8)? },
                tokens: tokens_at(row, 9)?,
                gen_ms: row.get::<_, i64>(15)?.max(0) as u64,
            })
        })
        .optional()?;
    if let Some(held) = held {
        return Ok(grow(tx, ingest, event, held)?.map(|tokens| Counted { requests: 0, tokens }));
    }
    if tx.prepare_cached("INSERT OR IGNORE INTO usage_seen (h) VALUES (?1)")?.execute([&seen_hash(&event.key)[..]])? == 0 {
        // Counted before, and its event cut since.
        return Ok(None);
    }
    let book = ingest.book.clone();
    let raw = event.model_raw.as_deref().unwrap_or("unknown");
    let resolved = book.resolve(raw);
    let (display, book_provider) = book.info(&resolved.id);
    let provider_name = if resolved.priced { book_provider } else { family(event.provider.as_deref(), event.model_raw.as_deref()) };
    let provider = ingest.dim(tx, dim::PROVIDER, &provider_name, None, None)?;
    let model = ingest.dim(tx, dim::MODEL, &resolved.id, Some(&display), Some(provider))?;
    let harness = ingest.dim(tx, dim::HARNESS, &event.harness, None, None)?;
    let role = ingest.dim(tx, dim::ROLE, &event.role, None, None)?;
    let project = ingest.dim(tx, dim::PROJECT, &event.project, None, None)?;
    let account = match &event.account {
        Some(account) => Some(ingest.dim(tx, dim::ACCOUNT, account, None, None)?),
        None => None,
    };
    // The tier, with the context tier and peak window it falls in, chosen at
    // its own instant: a rollup holds no instants to choose them later. The
    // price that decides them is the one in force on its local day, as
    // [`Book::rate`] reads the rollups.
    let tier = book.tier_on(&resolved.id, event.tokens.prompt(), event.fast, event.batch, event.geo_us, event.at_ms, ingest.zone.day(event.at_ms));
    let keyed = Keyed { hour: event.at_ms.div_euclid(HOUR_MS), day: ingest.day_of(event.at_ms), model, harness, role, project, provider, tier };
    let prev_gap_ms = match (event.prev_gap_ms, &event.thread) {
        (Some(gap), _) => Some(gap.max(0)),
        (None, Some(thread)) => prev_gap(tx, thread, event.at_ms)?,
        (None, None) => None,
    };
    let Some(id) = insert_event(tx, event, &keyed, account, &event.tokens, event.gen_ms, prev_gap_ms)? else { return Ok(None) };
    let kept = event.at_ms >= ingest.events_cut;
    if !kept {
        tx.prepare_cached("DELETE FROM usage_event WHERE id = ?1")?.execute([id as i64])?;
    } else if let Some(thread) = &event.thread {
        // Come later than a newer event of its thread: that one's gap is
        // now to this one.
        mend_next_gap(tx, thread, event.at_ms)?;
    }
    add_keyed(tx, ingest, id, event.at_ms, &keyed, 1, &event.tokens, event.gen_ms, kept || keyed.hour >= ingest.hours_cut)?;
    Ok(Some(Counted { requests: 1, tokens: event.tokens }))
}

/// How long after the newest event of `thread` kept at or before `at_ms`
/// an event at `at_ms` came: none when it is the thread's first. One seek
/// of `usage_event_thread_at`.
pub fn prev_gap(tx: &Transaction, thread: &str, at_ms: i64) -> rusqlite::Result<Option<i64>> {
    let prev: Option<i64> = tx.prepare_cached("SELECT MAX(at_ms) FROM usage_event WHERE thread = ?1 AND at_ms <= ?2")?.query_row(params![thread, at_ms], |row| row.get(0))?;
    Ok(prev.map(|prev| (at_ms - prev).max(0)))
}

/// The next event of `thread` after `at_ms`, given an event at `at_ms`
/// that came late: its gap is made the one to that event where that is
/// shorter than the one it holds, or it holds none. One seek of
/// `usage_event_thread_at`.
pub fn mend_next_gap(tx: &Transaction, thread: &str, at_ms: i64) -> rusqlite::Result<()> {
    let next: Option<(i64, i64, Option<i64>)> = tx
        .prepare_cached("SELECT id, at_ms, prev_gap_ms FROM usage_event WHERE thread = ?1 AND at_ms > ?2 ORDER BY at_ms ASC, id ASC LIMIT 1")?
        .query_row(params![thread, at_ms], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .optional()?;
    if let Some((id, next_at, held)) = next {
        let gap = next_at - at_ms;
        if held.is_none_or(|held| held > gap) {
            tx.prepare_cached("UPDATE usage_event SET prev_gap_ms = ?2 WHERE id = ?1")?.execute(params![id, gap])?;
        }
    }
    Ok(())
}

/// The diagnostics an event's row holds.
#[derive(Default)]
struct HeldDiagnostics {
    wake_cause: Option<String>,
    prev_gap_ms: Option<i64>,
    message_id: Option<String>,
    cache_cohort: Option<String>,
    route_switch_reason: Option<String>,
    transport: Option<String>,
    prefix_hash: Option<String>,
    breakpoint_hashes: Option<String>,
    prev_prefix_match: Option<String>,
}

/// An imported answer seen before, read again: grown, it takes its new
/// counts, under a new number so a tick says it, and only the growth is
/// added. Its time, keys and tier stay as first kept. Returns what it grew
/// by, where it did.
fn grow(tx: &Transaction, ingest: &mut Ingest, event: &Event, held: Held) -> rusqlite::Result<Option<Tokens>> {
    if event.source != FROM_IMPORT || held.source != FROM_IMPORT || !event.key.starts_with("msg:") {
        return Ok(None);
    }
    let Some(more) = grown(&held.tokens, &event.tokens) else { return Ok(None) };
    let gen_ms = held.gen_ms.max(event.gen_ms);
    let gen_more = gen_ms - held.gen_ms;
    #[allow(clippy::type_complexity)]
    let (account, thread, turn, session, reported, diag): (Option<u32>, Option<String>, Option<String>, Option<String>, Option<f64>, HeldDiagnostics) = tx
        .prepare_cached(
            "SELECT account, thread, turn, session, reported_usd, wake_cause, prev_gap_ms, message_id, cache_cohort, route_switch_reason, transport, prefix_hash, breakpoint_hashes, prev_prefix_match \
             FROM usage_event WHERE id = ?1",
        )?
        .query_row([held.id], |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
                HeldDiagnostics {
                    wake_cause: row.get(5)?,
                    prev_gap_ms: row.get(6)?,
                    message_id: row.get(7)?,
                    cache_cohort: row.get(8)?,
                    route_switch_reason: row.get(9)?,
                    transport: row.get(10)?,
                    prefix_hash: row.get(11)?,
                    breakpoint_hashes: row.get(12)?,
                    prev_prefix_match: row.get(13)?,
                },
            ))
        })?;
    tx.prepare_cached("DELETE FROM usage_event WHERE id = ?1")?.execute([held.id])?;
    // What the row said stays; what it left unsaid the new read may say.
    // Its gap is the one worked out when it was first kept.
    let router = RouterDiagnostics {
        message_id: None,
        cache_cohort: diag.cache_cohort.or_else(|| event.router.cache_cohort.clone()),
        route_switch_reason: diag.route_switch_reason.as_deref().and_then(RouteSwitchReason::parse).or(event.router.route_switch_reason),
        transport: diag.transport.as_deref().and_then(RouterTransport::parse).or(event.router.transport),
        prefix_hash: diag.prefix_hash.or_else(|| event.router.prefix_hash.clone()),
        breakpoint_hashes: diag.breakpoint_hashes.or_else(|| event.router.breakpoint_hashes.clone()),
        prev_prefix_match: diag.prev_prefix_match.as_deref().and_then(PrevPrefixMatch::parse).or(event.router.prev_prefix_match),
        speed: event.router.speed.clone(),
    };
    let prev_gap_ms = diag.prev_gap_ms.or(event.prev_gap_ms);
    let kept = Event {
        at_ms: held.at_ms,
        thread,
        turn,
        session: session.or_else(|| event.session.clone()),
        reported_usd: reported,
        wake_cause: diag.wake_cause.as_deref().and_then(WakeCause::parse).or(event.wake_cause),
        prev_gap_ms,
        message_id: diag.message_id.or_else(|| event.message_id.clone()),
        router,
        ..event.clone()
    };
    let keyed = Keyed { hour: held.at_ms.div_euclid(HOUR_MS), day: ingest.day_of(held.at_ms), ..held.keyed };
    let Some(id) = insert_event(tx, &kept, &keyed, account, &event.tokens, gen_ms, prev_gap_ms)? else { return Ok(None) };
    add_keyed(tx, ingest, id, held.at_ms, &keyed, 0, &more, gen_more, true)?;
    Ok(Some(more))
}

/// Inserts an event's row, with its diagnostics as checked again
/// ([`RouterDiagnostics::sanitized`]); its number, or none when its key is
/// kept.
#[allow(clippy::too_many_arguments)]
fn insert_event(tx: &Transaction, event: &Event, k: &Keyed, account: Option<u32>, t: &Tokens, gen_ms: u64, prev_gap_ms: Option<i64>) -> rusqlite::Result<Option<u64>> {
    let router = event.router.sanitized();
    let message_id = event.message_id.as_deref().and_then(valid_message_id).or(router.message_id.clone());
    let inserted = tx
        .prepare_cached(
            "INSERT OR IGNORE INTO usage_event (dedupe_key, at_ms, source, provider, model, model_raw, harness, role, project, account, thread, turn, session, tier, \
             input, output, reasoning, cache_read, cache_write_short, cache_write_long, gen_ms, reported_usd, \
             wake_cause, prev_gap_ms, message_id, cache_cohort, route_switch_reason, transport, prefix_hash, breakpoint_hashes, prev_prefix_match) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30, ?31)",
        )?
        .execute(params![
            event.key,
            event.at_ms,
            event.source,
            k.provider,
            k.model,
            event.model_raw,
            k.harness,
            k.role,
            k.project,
            account,
            event.thread,
            event.turn,
            event.session,
            k.tier,
            t.input as i64,
            t.output as i64,
            t.reasoning as i64,
            t.cache_read as i64,
            t.cache_write_short as i64,
            t.cache_write_long as i64,
            gen_ms as i64,
            event.reported_usd,
            event.wake_cause.map(WakeCause::as_str),
            prev_gap_ms.map(|gap| gap.max(0)),
            message_id,
            router.cache_cohort,
            router.route_switch_reason.map(RouteSwitchReason::as_str),
            router.transport.map(RouterTransport::as_str),
            router.prefix_hash,
            router.breakpoint_hashes,
            router.prev_prefix_match.map(PrevPrefixMatch::as_str)
        ])?;
    Ok((inserted > 0).then(|| tx.last_insert_rowid() as u64))
}

// ------------------------------------------------------------ rebuilding

/// Where a rebuild begins, read from one snapshot.
///
/// The usage of the past comes from two places: the hour rollups (400
/// days) up to and including the hour of the oldest event kept (`split`),
/// and the events (90 days) after it. Days are kept for ever. A rebuild
/// makes again the days from `cut` on: an instant where a day of the zone
/// they were kept in begins, from which the usage is all held (no hour cut
/// before it) and can be read exactly (on a whole hour of the hours kept,
/// or anywhere in the events), and not before the last rebuild's cut (the
/// frontier: the days before that are in older zones). Every day before it
/// stays as it was kept, so a day whose earlier hours are gone is never
/// thrown away; what is before `cut` stays on the days before its day and
/// what is after goes on its day or later ([`day_in`]), so nothing is
/// counted twice.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Bounds {
    /// The hour of the oldest event kept: the hour rollups after it are
    /// the events' own.
    pub split: Option<i64>,
    /// The instant the days are made again from, and the first day that is
    /// made again: [`NO_FRONTIER`] when no hour was ever cut, so every day
    /// is made again; past the newest usage when no instant before it can
    /// be read exactly (only hours, in a half-hour zone), so none is.
    pub cut: Option<(i64, i64)>,
}

/// Where a rebuild begins, for days kept in `kept_in`.
pub fn bounds(conn: &Connection, kept_in: &Zone) -> rusqlite::Result<Bounds> {
    let (first_event, last_event): (Option<i64>, Option<i64>) = conn.query_row("SELECT MIN(at_ms), MAX(at_ms) FROM usage_event", [], |row| Ok((row.get(0)?, row.get(1)?)))?;
    let (first_hour, last_hour): (Option<i64>, Option<i64>) = conn.query_row("SELECT MIN(bucket), MAX(bucket) FROM usage_rollup_hour", [], |row| Ok((row.get(0)?, row.get(1)?)))?;
    // The hours before this were cut ([`HOURS_CUT`]): none, and every hour
    // of usage is kept.
    let hours_cut: Option<i64> = conn.query_row("SELECT value FROM usage_meta WHERE key = ?1", [HOURS_CUT], |row| row.get::<_, String>(0)).optional()?.and_then(|v| v.parse().ok());
    let frontier = frontier(conn)?;
    let split = first_event.map(|at| at.div_euclid(HOUR_MS));
    if first_hour.is_none() && split.is_none() {
        return Ok(Bounds { split, cut: None });
    }
    let complete_from = hours_cut.map_or(i64::MIN, |hour| hour * HOUR_MS);
    // Exact from here: the hours in whole, the events to the millisecond.
    let events_from = split.map(|split| (split + 1) * HOUR_MS);
    let exact = |at: i64| at == i64::MIN || at.rem_euclid(HOUR_MS) == 0 || events_from.is_some_and(|e| at >= e);
    let (from_f, day_f) = frontier;
    if from_f >= complete_from && exact(from_f) {
        return Ok(Bounds { split, cut: Some(frontier) });
    }
    let last_ms = [last_hour.map(|h| (h + 1) * HOUR_MS), last_event.map(|at| at + 1)].into_iter().flatten().max().unwrap_or(0);
    let floor = complete_from.max(from_f);
    let mut day = (kept_in.day(floor) as i64).max(day_f.saturating_add(1));
    let cut = loop {
        let from = kept_in.day_start_ms(day as i32);
        // Past the newest usage: nothing is made again, and what lands from
        // here is in the new zone.
        if from >= floor && (from > last_ms || exact(from)) {
            break (from, day);
        }
        day += 1;
    };
    Ok(Bounds { split, cut: Some(cut) })
}

/// The `usage_meta` keys of the last rebuild's cut.
pub const FRONTIER_MS: &str = "frontier_ms";
pub const FRONTIER_DAY: &str = "frontier_day";

/// Where the last rebuild of the days began.
pub fn frontier(conn: &Connection) -> rusqlite::Result<(i64, i64)> {
    let read = |key: &str| -> rusqlite::Result<Option<i64>> {
        Ok(conn.query_row("SELECT value FROM usage_meta WHERE key = ?1", [key], |row| row.get::<_, String>(0)).optional()?.and_then(|v| v.parse().ok()))
    };
    Ok(match (read(FRONTIER_MS)?, read(FRONTIER_DAY)?) {
        (Some(at), Some(day)) => (at, day),
        _ => NO_FRONTIER,
    })
}

/// The `usage_meta` key of the newest hour before which hour rollups were
/// cut: the hours from it on are whole.
pub const HOURS_CUT: &str = "hours_cut";

/// The `usage_meta` key of the newest instant before which events were cut:
/// every event from it on that was counted is kept.
pub const EVENTS_CUT: &str = "events_cut";

type RollKey = (i64, u32, u32, u32, u32, u8);

/// Sums of one rollup row.
#[derive(Clone, Copy, Debug, Default)]
pub struct Sums {
    provider: u32,
    events: u64,
    tokens: Tokens,
    gen_ms: u64,
}

impl Sums {
    fn add(&mut self, provider: u32, events: u64, t: &Tokens, gen_ms: u64) {
        self.provider = if self.events == 0 && self.tokens.is_empty() { provider } else { self.provider.min(provider) };
        self.events += events;
        self.tokens.add(t);
        self.gen_ms += gen_ms;
    }
}

/// The rows a rebuild made, from its snapshot.
#[derive(Default)]
pub struct Built {
    /// The hours after `split`, from the events (`pill usage rebuild`).
    pub hours: Option<HashMap<RollKey, Sums>>,
    /// The days from the cut on, in the new zone.
    pub days: HashMap<RollKey, Sums>,
}

fn key_row(row: &rusqlite::Row<'_>, at: usize) -> rusqlite::Result<Keyed> {
    Ok(Keyed { hour: 0, day: 0, model: row.get(at)?, harness: row.get(at + 1)?, role: row.get(at + 2)?, project: row.get(at + 3)?, tier: row.get(at + 4)?, provider: row.get(at + 5)? })
}

fn roll_key(bucket: i64, k: &Keyed) -> RollKey {
    (bucket, k.model, k.harness, k.role, k.project, k.tier)
}

/// Makes the rows of a rebuild from what `conn` reads (one snapshot): the
/// days from `bounds.cut` on in `zone`, and with `hours` the hours after
/// the split from the events. Reads only; never holds the write lock.
pub fn build(conn: &Connection, zone: &Zone, bounds: &Bounds, hours: bool) -> rusqlite::Result<Built> {
    let mut built = Built::default();
    let events_from = bounds.split.map(|split| (split + 1) * HOUR_MS);
    if let (true, Some(events_from)) = (hours, events_from) {
        let mut made: HashMap<RollKey, Sums> = HashMap::new();
        let mut read = conn.prepare(
            "SELECT at_ms, model, harness, role, project, tier, provider, input, output, reasoning, cache_read, cache_write_short, cache_write_long, gen_ms \
             FROM usage_event WHERE at_ms >= ?1",
        )?;
        let mut rows = read.query([events_from])?;
        while let Some(row) = rows.next()? {
            let at: i64 = row.get(0)?;
            let k = key_row(row, 1)?;
            made.entry(roll_key(at.div_euclid(HOUR_MS), &k)).or_default().add(k.provider, 1, &tokens_at(row, 7)?, row.get::<_, i64>(13)?.max(0) as u64);
        }
        built.hours = Some(made);
    }
    let Some((cut_ms, first_day)) = bounds.cut else { return Ok(built) };
    // The hours from the cut to the split, whole: in the hour rollups.
    let last_hour = bounds.split.unwrap_or(i64::MAX);
    let first_hour = if cut_ms == i64::MIN { i64::MIN } else { cut_ms.div_euclid(HOUR_MS) + i64::from(cut_ms.rem_euclid(HOUR_MS) != 0) };
    if first_hour <= last_hour {
        let mut read = conn.prepare(
            "SELECT bucket, model, harness, role, project, tier, provider, events, input, output, reasoning, cache_read, cache_write_short, cache_write_long, gen_ms \
             FROM usage_rollup_hour WHERE bucket >= ?1 AND bucket <= ?2",
        )?;
        let mut rows = read.query(params![first_hour, last_hour])?;
        while let Some(row) = rows.next()? {
            let hour: i64 = row.get(0)?;
            let k = key_row(row, 1)?;
            let day = day_in(zone, (cut_ms, first_day), hour * HOUR_MS) as i64;
            built.days.entry(roll_key(day, &k)).or_default().add(k.provider, row.get::<_, i64>(7)?.max(0) as u64, &tokens_at(row, 8)?, row.get::<_, i64>(14)?.max(0) as u64);
        }
    }
    // The events after the split, or from the cut where it is later.
    if let Some(events_from) = events_from {
        let mut read = conn.prepare(
            "SELECT at_ms, model, harness, role, project, tier, provider, input, output, reasoning, cache_read, cache_write_short, cache_write_long, gen_ms \
             FROM usage_event WHERE at_ms >= ?1",
        )?;
        let mut rows = read.query([events_from.max(cut_ms)])?;
        while let Some(row) = rows.next()? {
            let at: i64 = row.get(0)?;
            let k = key_row(row, 1)?;
            built.days.entry(roll_key(day_in(zone, (cut_ms, first_day), at) as i64, &k)).or_default().add(k.provider, 1, &tokens_at(row, 7)?, row.get::<_, i64>(13)?.max(0) as u64);
        }
    }
    Ok(built)
}

/// The shadow tables a rebuild adds to while it is made off the lock.
pub fn open_shadow(conn: &Connection) -> rusqlite::Result<()> {
    let table = |name: &str| {
        format!(
            "DROP TABLE IF EXISTS temp.{name};
             CREATE TEMP TABLE {name} (
                bucket INTEGER NOT NULL,
                model INTEGER NOT NULL, harness INTEGER NOT NULL, role INTEGER NOT NULL, project INTEGER NOT NULL, tier INTEGER NOT NULL,
                provider INTEGER NOT NULL,
                events INTEGER NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL, reasoning INTEGER NOT NULL,
                cache_read INTEGER NOT NULL, cache_write_short INTEGER NOT NULL, cache_write_long INTEGER NOT NULL, gen_ms INTEGER NOT NULL,
                PRIMARY KEY (bucket, model, harness, role, project, tier)) WITHOUT ROWID;"
        )
    };
    conn.execute_batch(&(table("usage_rollup_hour_next") + &table("usage_rollup_day_next")))
}

pub fn close_shadow(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch("DROP TABLE IF EXISTS temp.usage_rollup_hour_next; DROP TABLE IF EXISTS temp.usage_rollup_day_next;")
}

const ROLL_COLUMNS: &str = "bucket, model, harness, role, project, tier, provider, events, input, output, reasoning, cache_read, cache_write_short, cache_write_long, gen_ms";

/// Puts a rebuild's rows in place, in one transaction: the hours after the
/// split (with `hours`), the days from the cut, what landed in the shadow
/// tables while it was made (`shadow`), then the weeks and the activity
/// from the days, and with `hours` the totals.
pub fn apply(tx: &Transaction, built: &Built, bounds: &Bounds, hours: bool, shadow: bool) -> rusqlite::Result<()> {
    let put = |table: usize, rows: &HashMap<RollKey, Sums>| -> rusqlite::Result<()> {
        for (&(bucket, model, harness, role, project, tier), sums) in rows {
            let k = Keyed { hour: 0, day: 0, model, harness, role, project, tier, provider: sums.provider };
            add_to(tx, table, bucket, &k, sums.events, &sums.tokens, sums.gen_ms)?;
        }
        Ok(())
    };
    let fold_shadow = |from: &str, into: &str| -> rusqlite::Result<()> {
        tx.execute_batch(&format!(
            "INSERT INTO {into} ({ROLL_COLUMNS}) SELECT {ROLL_COLUMNS} FROM temp.{from} WHERE true \
             ON CONFLICT (bucket, model, harness, role, project, tier) DO UPDATE SET \
               events = events + excluded.events, input = input + excluded.input, output = output + excluded.output, \
               reasoning = reasoning + excluded.reasoning, cache_read = cache_read + excluded.cache_read, \
               cache_write_short = cache_write_short + excluded.cache_write_short, \
               cache_write_long = cache_write_long + excluded.cache_write_long, gen_ms = gen_ms + excluded.gen_ms;"
        ))
    };
    if let (true, Some(split), Some(made)) = (hours, bounds.split, built.hours.as_ref()) {
        tx.execute("DELETE FROM usage_rollup_hour WHERE bucket > ?1", [split])?;
        put(HOUR, made)?;
        if shadow {
            fold_shadow("usage_rollup_hour_next", "usage_rollup_hour")?;
        }
    }
    if let Some((from_ms, first_day)) = bounds.cut {
        for (key, value) in [(FRONTIER_MS, from_ms), (FRONTIER_DAY, first_day)] {
            tx.execute("INSERT INTO usage_meta (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value", params![key, value.to_string()])?;
        }
        tx.execute("DELETE FROM usage_rollup_day WHERE bucket >= ?1", [first_day])?;
        put(DAY, &built.days)?;
        if shadow {
            fold_shadow("usage_rollup_day_next", "usage_rollup_day")?;
        }
    }
    // Weeks and activity follow from the days.
    tx.execute_batch(
        "DELETE FROM usage_rollup_week;
         INSERT INTO usage_rollup_week (bucket, model, harness, role, project, tier, provider, events, input, output, reasoning, cache_read, cache_write_short, cache_write_long, gen_ms)
           SELECT (bucket + 3) / 7, model, harness, role, project, tier, MIN(provider), SUM(events), SUM(input), SUM(output), SUM(reasoning),
                  SUM(cache_read), SUM(cache_write_short), SUM(cache_write_long), SUM(gen_ms)
           FROM usage_rollup_day GROUP BY (bucket + 3) / 7, model, harness, role, project, tier;
         DELETE FROM usage_day_activity;
         INSERT INTO usage_day_activity (day, events) SELECT bucket, SUM(events) FROM usage_rollup_day GROUP BY bucket;",
    )?;
    if hours {
        // The totals from the days, their first and last times from the
        // events where those are kept.
        tx.execute_batch(
            "DELETE FROM usage_rollup_model_total;
             INSERT INTO usage_rollup_model_total (model, tier, provider, first_at_ms, last_at_ms, events, input, output, reasoning, cache_read, cache_write_short, cache_write_long, gen_ms)
               SELECT model, tier, MIN(provider), MIN(bucket) * 86400000, MAX(bucket) * 86400000, SUM(events), SUM(input), SUM(output), SUM(reasoning),
                      SUM(cache_read), SUM(cache_write_short), SUM(cache_write_long), SUM(gen_ms)
               FROM usage_rollup_day GROUP BY model, tier;
             UPDATE usage_rollup_model_total SET
               first_at_ms = min(first_at_ms, coalesce((SELECT MIN(at_ms) FROM usage_event e WHERE e.model = usage_rollup_model_total.model AND e.tier = usage_rollup_model_total.tier), first_at_ms)),
               last_at_ms = max(last_at_ms, coalesce((SELECT MAX(at_ms) FROM usage_event e WHERE e.model = usage_rollup_model_total.model AND e.tier = usage_rollup_model_total.tier), last_at_ms));",
        )?;
    }
    Ok(())
}

/// The whole rebuild in one transaction, for a store nobody else writes
/// (the hub opening it): days kept in `kept_in` made again in `zone`.
pub fn rebuild_now(tx: &Transaction, kept_in: &Zone, zone: &Zone, hours: bool) -> rusqlite::Result<()> {
    let bounds = bounds(tx, kept_in)?;
    let built = build(tx, zone, &bounds, hours)?;
    apply(tx, &built, &bounds, hours, false)
}

/// Six token columns from `at` on: input, output, reasoning, cache read,
/// short and long writes.
pub fn tokens_at(row: &rusqlite::Row<'_>, at: usize) -> rusqlite::Result<Tokens> {
    let n = |i: usize| -> rusqlite::Result<u64> { Ok(row.get::<_, i64>(at + i)?.max(0) as u64) };
    Ok(Tokens { input: n(0)?, output: n(1)?, reasoning: n(2)?, cache_read: n(3)?, cache_write_short: n(4)?, cache_write_long: n(5)? })
}

/// What usage outside projects is kept under when its work has a side in a
/// compartment: `compartment:` and its id.
pub const COMPARTMENT_KEY: &str = "compartment:";

/// The key usage is kept under in the project column: its project's id;
/// for work outside projects with a side in a compartment (a sealed
/// project's helper outside projects), that compartment's
/// ([`COMPARTMENT_KEY`]), so it is never added to the workspace's own
/// usage outside projects, which threads outside every sealed compartment
/// read; else empty, the workspace's.
pub fn project_key(project: Option<&pill_proto::ProjectId>, compartment: Option<&pill_proto::CompartmentId>) -> String {
    match (project, compartment) {
        (Some(project), _) => project.to_string(),
        (None, Some(compartment)) => format!("{COMPARTMENT_KEY}{compartment}"),
        (None, None) => String::new(),
    }
}

/// The key usage of work behind a wall that cannot be known is kept under
/// (`Reaching::unknown_wall`: a parent missing or past `ROOT_DEPTH`): a
/// compartment's key ([`COMPARTMENT_KEY`]) naming no compartment, so it is
/// never any project's, nor the workspace's, nor a real compartment's, and
/// no thread's usage read (`reads::usage_keys`) includes it.
pub const UNKNOWN_WALL_KEY: &str = "compartment:unknown";

/// The key a thread's usage is kept under, by its reach: [`UNKNOWN_WALL_KEY`]
/// when a side is behind a wall that cannot be known, whatever project it
/// names; else [`project_key`] of its project and `Reaching::compartment`.
pub fn placed_key(project: Option<&pill_proto::ProjectId>, reaching: &pill_proto::Reaching) -> String {
    if reaching.unknown_wall() {
        return UNKNOWN_WALL_KEY.to_owned();
    }
    project_key(project, reaching.compartment())
}
