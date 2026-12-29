//! The record of every model request, and the usage made of them.
//!
//! The gateway records each request once, refused ones too: its thread,
//! account and model, the sizes its provider reported, its times and how it
//! ended. Never the text of a request or of an answer, and never a
//! credential: the type it sends has no place for either. The records come
//! here in batches, from a thread of the link's own, and are kept in a store
//! beside the record (`usage.db`).
//!
//! In the same transaction as a batch, each record's tokens become one usage
//! event, kept once by its key, and on being kept are added to the hour,
//! day and week rollups, the model's all-time total and the day's activity
//! ([`ingest`]). Nodes send what they read from harnesses' own transcripts
//! through the same path ([`Requests::import`]). The dashboard reads the
//! rollups alone, valued at the price book when read ([`read`], [`price`]).
//!
//! The store has a stated size and age at which it is cut: the oldest
//! records go once there are more than `keep_rows`, and any older than
//! `keep_ms` go too. Events go at the same age; hour rollups after 400
//! days; day, week and total rollups are kept, and so is the key of every
//! event counted, so history older than the events kept is counted once,
//! when it first comes, and never again.

pub mod demo;
pub mod ingest;
pub mod price;
pub mod read;
pub mod schema;
pub mod scope;
pub mod wakes;
pub mod zone;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, RwLock};

use pill_gateway::hub::RequestRecord;
use pill_proto::usage::{check_price, ContextTier, ImportProgress, PeakWindow, UsageChange, UsageTick};
use pill_proto::wire::UsageFrame;
use pill_proto::{Millis, ThreadId};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use ingest::{Event, Ingest, RouteSwitchReason, RouterDiagnostics, RouterTransport, PrevPrefixMatch, WakeCause};
use price::{Book, PriceRow};
use read::{Ask, Context, DiagnosticsAsk, Reader, ThreadAsk};
use zone::{date_day, machine_zone, Zone, HOUR_MS};

/// Where a thread's usage is put: its role and its project's key
/// ([`ingest::project_key`]), as the gateway's records of it have them.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Placed {
    pub role: String,
    pub project: String,
}

/// What one request on a node's leased Antigravity account
/// (`pill-router:<id>`) newly counted, as pill-router's grant broker is
/// told it, once matched to the lease that served it
/// ([`crate::grants::Grants::report_leased_usage`]).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LeasedEvent {
    /// The router's id of the account, its `pill-router:` taken off.
    pub account_id: String,
    /// The model the transcript names (the harness's, not the router's).
    pub model_raw: Option<String>,
    /// When it ended, Unix ms: never after the hub's now (a node's clock
    /// ahead is told as of now).
    pub at: Millis,
    /// What was newly counted of it: one request and its tokens the first
    /// time, what it grew by (and no request) after. Reasoning is inside
    /// `output` (`reasoning` the part of it that was); `cache_write` is
    /// every cache write, short and long.
    pub usage: crate::grant_broker::LeaseUsage,
}

/// What a node's batch newly counted of its leased Antigravity accounts,
/// request by request, with the batch it came in ([`Requests::import_leased`]).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LeasedBatch {
    /// The node's queue's epoch, and the batch's number in it: each batch
    /// once per epoch.
    pub epoch: String,
    pub upto: u64,
    pub events: Vec<LeasedEvent>,
}

/// How far back an interval may begin for pill-router to keep it as it is:
/// one older is dropped by the router and counted as of now, which would
/// put old history in its windows of the last hours and week.
pub const LEASED_USAGE_OLDEST_MS: Millis = 7 * 24 * 3_600_000;
/// How far ahead of now pill-router takes an interval to end; also how far
/// a node's clock and the hub's may be apart when a request is matched to
/// the lease that served it.
pub const LEASED_USAGE_AHEAD_MS: Millis = 5 * 60_000;
/// Kept clear of [`LEASED_USAGE_OLDEST_MS`] as a batch is counted: a request
/// that ended more than seven days less this ago is not told, so a report
/// sent again later, or clocks a little apart, never lands past the
/// router's edge.
pub const LEASED_USAGE_MARGIN_MS: Millis = 3_600_000;

/// Whether an interval from `start` to `end` is one pill-router keeps as
/// it is at `now`: in order, ended no more than [`LEASED_USAGE_AHEAD_MS`]
/// ahead, begun no more than [`LEASED_USAGE_OLDEST_MS`] ago.
pub fn leased_interval_in_window(start: Millis, end: Millis, now: Millis) -> bool {
    start <= end && end <= now.saturating_add(LEASED_USAGE_AHEAD_MS) && start >= now.saturating_sub(LEASED_USAGE_OLDEST_MS)
}

/// The leased Antigravity event of what `event` newly counted (`counted`),
/// as of `now`: none for another harness's or account's, one that counted
/// nothing, or one that ended more than seven days less
/// [`LEASED_USAGE_MARGIN_MS`] ago (older history, read late, is counted in
/// the hub's usage alone). One ending after now (a node's clock ahead) is
/// told as of now.
fn leased_event(event: &Event, counted: Option<ingest::Counted>, now: Millis) -> Option<LeasedEvent> {
    let counted = counted?;
    if pill_proto::api::harness_id(&event.harness) != "antigravity" {
        return None;
    }
    let account_id = event.account.as_deref()?.strip_prefix(pill_proto::wire::LEASED_ACCOUNT_PREFIX)?.trim();
    if account_id.is_empty() {
        return None;
    }
    let at = event.at_ms.min(now);
    if at < now.saturating_sub(LEASED_USAGE_OLDEST_MS - LEASED_USAGE_MARGIN_MS) {
        return None;
    }
    let t = &counted.tokens;
    let usage = crate::grant_broker::LeaseUsage {
        input: t.input,
        output: t.output,
        cache_read: t.cache_read,
        cache_write: t.cache_write_short.saturating_add(t.cache_write_long),
        reasoning: t.reasoning,
        requests: counted.requests,
    };
    (!usage.is_idle()).then(|| LeasedEvent { account_id: account_id.to_owned(), model_raw: event.model_raw.clone(), at, usage })
}

/// How much is kept.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Keep {
    pub rows: u64,
    pub ms: i64,
}

impl Default for Keep {
    fn default() -> Self {
        // A million requests, or ninety days.
        Keep { rows: 1_000_000, ms: 90 * 24 * 3600 * 1000 }
    }
}

/// Why a member who is not the owner may not change the usage settings.
pub const OWNER_ONLY: &str = "only the workspace's owner changes the usage settings";

/// How often the old records are looked for.
const CUT_EVERY_MS: i64 = 60_000;

/// The `usage_meta` key of the [`Book::rules`] the events held were given
/// their tiers under.
const TIER_RULES: &str = "tier_rules";

/// The `usage_meta` key set when events were given new tiers and their
/// rollups are not yet made again from them. Cleared, with [`TIER_RULES`]
/// written, in the transaction that puts the new rollups in place: a
/// rebuild that fails or is cut short leaves it set, and the next open or
/// price change finishes it.
const ROLLUPS_STALE: &str = "rollups_stale";

/// How many times a re-tier scans again when the book changed under it.
const RETIER_TRIES: usize = 3;

#[cfg(test)]
thread_local! {
    /// Tests: makes every rebuild of the rollups on this thread fail.
    static FAIL_REBUILD: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

struct Store {
    conn: Connection,
    cut_at: Millis,
    ingest: Ingest,
}

/// The records [`Requests::for_health`] reads. The window is read once by
/// `request_at` and kept apart (`MATERIALIZED`): asked as one query,
/// SQLite walks every record ever kept by `request_thread` for the newest
/// of each thread, which on a large store is most of a second a read.
const FOR_HEALTH: &str = "WITH recent AS MATERIALIZED (\
        SELECT id, at, thread, body FROM request WHERE at >= ?1\
    ), \
    latest AS (SELECT max(id) AS id FROM recent GROUP BY thread) \
    SELECT body FROM recent \
    WHERE id IN (SELECT id FROM latest) \
       OR (json_extract(body, '$.status') >= 400 AND json_extract(body, '$.origin') = 'provider') \
    ORDER BY at DESC, id DESC";

/// Tokens under which a project's day says nothing of its token use.
pub const TOKEN_SIGNAL_MOST_QUIET: i64 = 500_000;
/// A cache hit rate under this share of cacheable input, in percent, is
/// said.
pub const TOKEN_CACHE_HIT_LOW_PCT: i64 = 50;
/// A day's tokens this much over the day before's, in percent, are said.
pub const TOKEN_BURN_SPIKE_PCT: i64 = 50;

/// A project's tokens over one day, as [`Requests::project_token_signal`]
/// reads them.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TokenDay {
    pub input: i64,
    /// Generated, its reasoning included (`Tokens::output`): never counted
    /// apart, or a day reasoning more within the same output reads as more.
    pub output: i64,
    pub cache_read: i64,
    /// Written to the cache, short and long alike.
    pub cache_write: i64,
}

impl TokenDay {
    /// As `Tokens::total` counts them: reasoning is in the output already.
    pub fn total(&self) -> i64 {
        self.input + self.output + self.cache_read + self.cache_write
    }

    /// The input it could have read from a cache.
    pub fn cacheable(&self) -> i64 {
        self.input + self.cache_read + self.cache_write
    }
}

/// What a check-in is told of a project's token day against the day
/// before ([`Requests::project_token_signal`]): none while healthy.
pub fn token_signal(current: &TokenDay, before: &TokenDay) -> Option<String> {
    if current.total() < TOKEN_SIGNAL_MOST_QUIET {
        return None;
    }
    let mut said = Vec::new();
    let cacheable = current.cacheable();
    if cacheable >= TOKEN_SIGNAL_MOST_QUIET {
        let hit = current.cache_read * 100 / cacheable;
        if hit < TOKEN_CACHE_HIT_LOW_PCT {
            said.push(format!("24h token cache hit {hit}% ({} tokens)", tokens_short(current.total())));
        }
    }
    let was = before.total();
    if was >= TOKEN_SIGNAL_MOST_QUIET && current.total() * 100 >= was * (100 + TOKEN_BURN_SPIKE_PCT) {
        let up = (current.total() - was) * 100 / was;
        said.push(format!("24h token burn +{up}% ({} vs {})", tokens_short(current.total()), tokens_short(was)));
    }
    (!said.is_empty()).then(|| format!("Usage friction: {}", said.join("; ")))
}

/// A count of tokens in a few characters: `830k`, `1.2M`.
fn tokens_short(n: i64) -> String {
    if n >= 1_000_000 {
        format!("{:.1}M", n as f64 / 1_000_000.0)
    } else if n >= 1_000 {
        format!("{}k", n / 1_000)
    } else {
        n.to_string()
    }
}

pub struct Requests {
    path: PathBuf,
    store: Mutex<Store>,
    /// See [`Requests::landed`].
    landed: Arc<tokio::sync::Notify>,
    /// The rollups' reader: the dashboards read from them alone.
    reader: Mutex<Option<Reader>>,
    /// The events' reader: a dashboard filtered or split by thread or
    /// outcome, what threads spent and the diagnostics. Slow scans of the
    /// events never hold up the rollups' reader nor push its kept replies
    /// out.
    scoped_reader: Mutex<Option<Reader>>,
    book: RwLock<Arc<Book>>,
    zone: RwLock<Zone>,
    importing: Mutex<std::collections::BTreeMap<String, Vec<ImportProgress>>>,
    /// One rebuild of the rollups at a time.
    rebuilding: Mutex<()>,
    /// One re-tier at a time.
    retiering: Mutex<()>,
    keep: Keep,
    history: Arc<ingest::History>,
    written: AtomicU64,
    lost: AtomicU64,
    failed: AtomicU64,
    /// Why each recent turn woke, as the hub said when it started it
    /// ([`Requests::note_turn_wake`], [`Requests::note_wake`]): a request of
    /// that turn written later is kept with it ([`wakes::TurnWakes`]).
    turn_wakes: Mutex<wakes::TurnWakes>,
}

/// How long before a turn's start, by the hub's clock, its requests are
/// still looked for when it is said why it woke: an event is kept at when
/// its request ended (`at_ms`), by the gateway's clock, which may run a
/// little behind the hub's.
const TURN_WAKE_SLACK_MS: Millis = 60_000;

/// What the store says about itself.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct RequestsView {
    /// Records written since the hub started.
    pub written: u64,
    /// Records the gateway could not queue, and that are not coming.
    pub lost: u64,
    /// Batches that could not be written.
    pub failed: u64,
    /// Records held now.
    pub held: u64,
}

fn meta(conn: &Connection, key: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row("SELECT value FROM usage_meta WHERE key = ?1", [key], |row| row.get(0)).optional()
}

fn set_meta(conn: &Connection, key: &str, value: &str) -> rusqlite::Result<()> {
    conn.execute("INSERT INTO usage_meta (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value", params![key, value])?;
    Ok(())
}

/// The usage time zone: the member's, else the machine's.
fn zone_of(conn: &Connection) -> rusqlite::Result<Zone> {
    let chosen = meta(conn, "tz")?.unwrap_or_default();
    Ok(Zone::parse(&chosen).or_else(|| Zone::parse(&machine_zone())).unwrap_or_else(Zone::utc))
}

/// A price's rules as `usage_price` keeps them: JSON, NULL when there are
/// none.
fn rules_json(tiers: &[ContextTier], windows: &[PeakWindow]) -> (Option<String>, Option<String>) {
    let json = |empty: bool, text: Result<String, serde_json::Error>| (!empty).then(|| text.ok()).flatten();
    (json(tiers.is_empty(), serde_json::to_string(tiers)), json(windows.is_empty(), serde_json::to_string(windows)))
}

/// Rules read back: none from NULL, or from JSON this build cannot read.
fn from_json<T: serde::de::DeserializeOwned>(text: Option<String>) -> Vec<T> {
    text.and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
}

/// Loads the bundled book into `usage_price` when it changed, and makes the
/// book in memory from every row.
fn load_book(conn: &mut Connection) -> rusqlite::Result<Book> {
    let bundled = price::bundled();
    let hash = format!("{:x}", Sha256::digest(price::BUNDLED.as_bytes()));
    if meta(conn, "book_hash")?.as_deref() != Some(hash.as_str()) {
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM usage_price WHERE origin = 1", [])?;
        {
            let mut put = tx.prepare(
                "INSERT OR REPLACE INTO usage_price (model, tier, effective_from, tier_over, usd_in, usd_out, usd_cache_read, usd_write_short, usd_write_long, source, fetched, origin, context_tiers, peak_windows) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 1, ?12, ?13)",
            )?;
            for row in &bundled.rows {
                let (tiers, windows) = rules_json(&row.context_tiers, &row.peak_windows);
                put.execute(params![row.model, row.tier, row.from, row.tier_over.map(|n| n as i64), row.usd_in, row.usd_out, row.usd_cache_read, row.usd_write_short, row.usd_write_long, row.source, row.fetched, tiers, windows])?;
            }
        }
        set_meta(&tx, "book_hash", &hash)?;
        tx.commit()?;
    }
    let rows: Vec<PriceRow> = {
        let mut stmt = conn.prepare("SELECT model, tier, effective_from, tier_over, usd_in, usd_out, usd_cache_read, usd_write_short, usd_write_long, source, fetched, origin, context_tiers, peak_windows FROM usage_price")?;
        let rows = stmt.query_map([], |row| {
            Ok(PriceRow {
                model: row.get(0)?,
                tier: row.get(1)?,
                from: row.get(2)?,
                tier_over: row.get::<_, Option<i64>>(3)?.map(|n| n.max(0) as u64),
                usd_in: row.get(4)?,
                usd_out: row.get(5)?,
                usd_cache_read: row.get(6)?,
                usd_write_short: row.get(7)?,
                usd_write_long: row.get(8)?,
                context_tiers: from_json(row.get(12)?),
                peak_windows: from_json(row.get(13)?),
                source: row.get(9)?,
                fetched: row.get(10)?,
                origin: row.get(11)?,
            })
        })?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let mut aliases: Vec<(String, String, bool)> = bundled.aliases.into_iter().map(|(raw, model)| (raw, model, false)).collect();
    {
        let mut stmt = conn.prepare("SELECT raw, model, estimated FROM usage_model_alias")?;
        let own = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, i64>(2)? != 0)))?;
        for alias in own {
            aliases.push(alias?);
        }
    }
    let own = rows.iter().filter(|row| row.origin == 2).count();
    let revision = meta(conn, "own_rev")?.unwrap_or_else(|| "0".into());
    let version = if own > 0 || revision != "0" { format!("{}+u{revision}", bundled.version) } else { bundled.version.clone() };
    Ok(Book::new(version, bundled.fetched, rows, &bundled.models, aliases))
}

impl Requests {
    pub fn open(path: &Path, keep: Keep) -> Result<Requests, String> {
        let fail = |err: rusqlite::Error| format!("{}: {err}", path.display());
        let mut conn = Connection::open(path).map_err(fail)?;
        schema::migrate(&mut conn).map_err(fail)?;
        let book = Arc::new(load_book(&mut conn).map_err(fail)?);
        let zone = zone_of(&conn).map_err(fail)?;
        // A store whose hours were cut before that was noted: days older
        // than its oldest hour are past what the hours hold.
        if meta(&conn, ingest::HOURS_CUT).map_err(fail)?.is_none() {
            let (first_hour, first_day): (Option<i64>, Option<i64>) = conn
                .query_row("SELECT (SELECT MIN(bucket) FROM usage_rollup_hour), (SELECT MIN(bucket) FROM usage_rollup_day)", [], |row| Ok((row.get(0)?, row.get(1)?)))
                .map_err(fail)?;
            if let (Some(hour), Some(day)) = (first_hour, first_day) {
                if day < (hour * HOUR_MS).div_euclid(zone::DAY_MS) - 1 {
                    set_meta(&conn, ingest::HOURS_CUT, &hour.to_string()).map_err(fail)?;
                }
            }
        }
        // The days were kept in another zone: kept again in this one. Nobody
        // writes yet, so it is done here, at once.
        let kept_in = meta(&conn, "rollup_tz").map_err(fail)?;
        if kept_in.as_deref() != Some(zone.name()) {
            let kept_in = kept_in.as_deref().and_then(Zone::parse).unwrap_or_else(|| zone.clone());
            let tx = conn.transaction().map_err(fail)?;
            ingest::rebuild_now(&tx, &kept_in, &zone, false).map_err(fail)?;
            set_meta(&tx, "rollup_tz", zone.name()).map_err(fail)?;
            tx.commit().map_err(fail)?;
        }
        let newest_week: Option<i64> = conn.query_row("SELECT MAX(bucket) FROM usage_rollup_week", [], |row| row.get(0)).map_err(fail)?;
        let mut ingest = Ingest::new(zone.clone(), book.clone());
        ingest.tick = ingest::Tick::starting(event_seq(&conn).map_err(fail)?);
        ingest.frontier = ingest::frontier(&conn).map_err(fail)?;
        let cut_at = |key: &str| -> Result<i64, String> { Ok(meta(&conn, key).map_err(fail)?.and_then(|v| v.parse().ok()).unwrap_or(i64::MIN)) };
        ingest.events_cut = cut_at(ingest::EVENTS_CUT)?;
        ingest.hours_cut = cut_at(ingest::HOURS_CUT)?;
        let history = Arc::new(ingest::History::new(newest_week));
        ingest.history = history.clone();
        let requests = Requests {
            path: path.to_owned(),
            landed: ingest.tick.landed(),
            store: Mutex::new(Store { conn, cut_at: 0, ingest }),
            reader: Mutex::new(None),
            scoped_reader: Mutex::new(None),
            book: RwLock::new(book),
            zone: RwLock::new(zone),
            importing: Mutex::default(),
            rebuilding: Mutex::new(()),
            retiering: Mutex::new(()),
            keep,
            history,
            written: AtomicU64::new(0),
            lost: AtomicU64::new(0),
            failed: AtomicU64::new(0),
            turn_wakes: Mutex::default(),
        };
        // A book whose rules changed since the events were kept (a new
        // bundled book), or a re-tier left unfinished: they are given their
        // tiers again. A failure does not keep the hub from starting: the
        // rules are left unsaid, so the next open or price change tries
        // again.
        if let Err(err) = requests.retier() {
            eprintln!("pill-hub: {}: the usage events could not be given their tiers again, tried again later: {err}", path.display());
        }
        Ok(requests)
    }

    fn lock(&self) -> MutexGuard<'_, Store> {
        self.store.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// The usage time zone in force.
    pub fn zone(&self) -> Zone {
        self.zone.read().unwrap_or_else(std::sync::PoisonError::into_inner).clone()
    }

    pub fn book(&self) -> Arc<Book> {
        self.book.read().unwrap_or_else(std::sync::PoisonError::into_inner).clone()
    }

    /// Writes a batch under one commit, its usage with it, and cuts what is
    /// too old or too much. `now` is the hub's time.
    pub fn write(&self, batch: &[RequestRecord], now: Millis) {
        if batch.is_empty() {
            return;
        }
        let mut store = self.lock();
        let Store { conn, ingest, .. } = &mut *store;
        let wrote = (|| -> rusqlite::Result<()> {
            let tx = conn.transaction()?;
            {
                // A record may be given twice, when the hub or the gateway
                // died between its being taken and that being said: the
                // first is kept.
                let mut put = tx.prepare_cached("INSERT OR IGNORE INTO request (rid, at, thread, account, body) VALUES (?, ?, ?, ?, ?)")?;
                for record in batch {
                    let body = serde_json::to_string(record).map_err(|err| rusqlite::Error::ToSqlConversionFailure(Box::new(err)))?;
                    let rid = Some(record.id.as_str()).filter(|id| !id.is_empty());
                    put.execute(params![rid, record.at, record.thread.as_ref().map(|thread| thread.to_string()), record.account, body])?;
                }
            }
            // Read under the store's lock, so a turn's wake noted while
            // this batch is written either is read here or finds its rows
            // once this commits ([`Requests::note_turn_wake`]).
            let wakes = self.turn_wakes.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            for record in batch {
                if let Some(mut event) = Event::from_record(record) {
                    with_wake_cause(&mut event, &wakes);
                    ingest::put(&tx, ingest, &event)?;
                }
            }
            drop(wakes);
            // What pill-router said of a request whose event was kept
            // before its record came (read first from its harness's own
            // transcript): put on that event where it says nothing of it.
            let said: Vec<(String, RouterDiagnostics)> = batch
                .iter()
                .filter_map(|record| Some((record.provider_msg_id.clone()?, RouterDiagnostics::from_said(record.router.as_ref()?))))
                .collect();
            if !said.is_empty() {
                attach_in(&tx, &said)?;
            }
            tx.commit()
        })();
        match wrote {
            Ok(()) => {
                ingest.committed();
                self.written.fetch_add(batch.len() as u64, Ordering::Relaxed);
            }
            Err(err) => {
                ingest.forget();
                self.failed.fetch_add(1, Ordering::Relaxed);
                eprintln!("pill-hub: {} request records could not be written: {err}", batch.len());
            }
        }
        if now - store.cut_at >= CUT_EVERY_MS {
            Self::cut_in(&mut store, self.keep, now);
        }
    }

    /// The demo workspace's usage (`demo.rs`): its history when `days` is
    /// given, else `live` turns ending now. Refused unless the hub was
    /// started for the demo.
    pub fn demo(&self, days: Option<i64>, live: u64, now: Millis) -> Result<Value, String> {
        if !demo::allowed() {
            return Err(format!("demo usage is only for a hub started with {}=1", demo::SWITCH));
        }
        let events = match days {
            Some(days) => demo::history(now, days.clamp(1, 800)),
            None => demo::live(now, live.clamp(1, 50)),
        };
        let mut store = self.lock();
        let Store { conn, ingest, .. } = &mut *store;
        let wrote = (|| -> rusqlite::Result<()> {
            let tx = conn.transaction()?;
            for event in &events {
                ingest::put(&tx, ingest, event)?;
            }
            tx.commit()
        })();
        match wrote {
            Ok(()) => {
                ingest.committed();
                Ok(json!({ "events": events.len() }))
            }
            Err(err) => {
                ingest.forget();
                Err(err.to_string())
            }
        }
    }

    /// Keeps a node's batch of imported usage, once: a batch the hub holds
    /// already changes nothing. Batches are numbered in the node's queue,
    /// each queue with an epoch of its own: a batch of another epoch than
    /// the one held (the node's store made again) counts from nothing.
    /// Events of any age are taken, each once for ever ([`ingest::put`]):
    /// history from before the hub is in the days, weeks and totals.
    /// Returns the last batch held of the node's, in the batch's epoch.
    /// `now` is the hub's time.
    pub fn import(&self, node: &str, frame: &UsageFrame, now: Millis) -> Result<u64, String> {
        self.import_placed(node, frame, now, &HashMap::new())
    }

    /// The same, with where each thread the events name is ([`Placed`]):
    /// an event of a thread there goes under the thread's project and role,
    /// as the gateway's records of it do. A thread not there (not the
    /// node's, or gone) is taken off its events, which count as the rest.
    pub fn import_placed(&self, node: &str, frame: &UsageFrame, now: Millis, places: &HashMap<String, Placed>) -> Result<u64, String> {
        self.import_leased(node, frame, now, places).map(|(upto, _)| upto)
    }

    /// [`Requests::import_placed`], with what the node's leased Antigravity
    /// accounts used of what this batch newly counted, request by request
    /// ([`LeasedBatch`]): only once the batch is committed, and only what it
    /// counted for the first time (an answer that grew, by what it grew). A batch held already, an event counted before (kept,
    /// or cut since) and one read again no larger add nothing; nor does any
    /// other harness's or account's, nor one that ended more than seven days
    /// less an hour before `now`; one after `now` is told as of `now`.
    pub fn import_leased(&self, node: &str, frame: &UsageFrame, now: Millis, places: &HashMap<String, Placed>) -> Result<(u64, LeasedBatch), String> {
        let progress = if !frame.progress.is_empty() { {
                let mut all = self.importing.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
                let changed = all.get(node) != Some(&frame.progress);
                all.insert(node.to_owned(), frame.progress.clone());
                changed
            } } else { false }
            .then(|| self.importing());
        let mut store = self.lock();
        if let Some(progress) = progress {
            store.ingest.tick.importing(progress);
        }
        let Store { conn, ingest, .. } = &mut *store;
        let done = (|| -> rusqlite::Result<(u64, LeasedBatch)> {
            let tx = conn.transaction()?;
            let held: Option<(i64, String)> = tx.query_row("SELECT upto, epoch FROM usage_import WHERE node = ?1", [node], |row| Ok((row.get(0)?, row.get(1)?))).optional()?;
            let held = match held {
                Some((upto, epoch)) if epoch == frame.epoch => upto.max(0) as u64,
                _ => 0,
            };
            let mut leased = LeasedBatch { epoch: frame.epoch.clone(), upto: frame.upto, events: Vec::new() };
            if frame.upto <= held {
                return Ok((held, leased));
            }
            for imported in &frame.events {
                if let Some(mut event) = Event::from_import(imported) {
                    match event.thread.as_ref().and_then(|thread| places.get(thread)) {
                        Some(place) => {
                            event.role = place.role.clone();
                            event.project = place.project.clone();
                        }
                        None => event.thread = None,
                    }
                    // Under the store's lock, as a batch of the gateway's
                    // reads it: a transcript names no turn, so the newest of
                    // its thread begun before it ended says.
                    with_wake_cause(&mut event, &self.turn_wakes.lock().unwrap_or_else(std::sync::PoisonError::into_inner));
                    let counted = ingest::put_delta(&tx, ingest, &event)?;
                    leased.events.extend(leased_event(&event, counted, now));
                }
            }
            tx.execute(
                "INSERT INTO usage_import (node, upto, epoch) VALUES (?1, ?2, ?3) ON CONFLICT (node) DO UPDATE SET upto = excluded.upto, epoch = excluded.epoch",
                params![node, frame.upto as i64, frame.epoch],
            )?;
            tx.commit()?;
            Ok((frame.upto, leased))
        })();
        let done = match done {
            Ok(done) => {
                ingest.committed();
                Ok(done)
            }
            Err(err) => {
                ingest.forget();
                Err(err.to_string())
            }
        };
        // A hub with no gateway is cut from here.
        if now - store.cut_at >= CUT_EVERY_MS {
            Self::cut_in(&mut store, self.keep, now);
        }
        done
    }

    /// The last batch of a node's imported usage the hub holds, and the
    /// epoch of the queue it counts in.
    pub fn import_held(&self, node: &str) -> (u64, String) {
        self.lock()
            .conn
            .query_row("SELECT upto, epoch FROM usage_import WHERE node = ?1", [node], |row| Ok((row.get::<_, i64>(0)?.max(0) as u64, row.get::<_, String>(1)?)))
            .optional()
            .ok()
            .flatten()
            .unwrap_or_default()
    }

    /// What landed since the last tick, merged by rollup key: the ticks to
    /// send, oldest first.
    pub fn take_tick(&self, now: Millis) -> Vec<UsageTick> {
        self.lock().ingest.tick.take(now)
    }

    /// The same, unless a write holds the store now (`None`): then at the
    /// next try. Never waits, so an async thread may ask.
    pub fn try_take_tick(&self, now: Millis) -> Option<Vec<UsageTick>> {
        match self.store.try_lock() {
            Ok(mut store) => Some(store.ingest.tick.take(now)),
            Err(std::sync::TryLockError::Poisoned(poisoned)) => Some(poisoned.into_inner().ingest.tick.take(now)),
            Err(std::sync::TryLockError::WouldBlock) => None,
        }
    }

    /// Told each time something lands for a tick to say ([`ingest::Tick::landed`]).
    pub fn landed(&self) -> Arc<tokio::sync::Notify> {
        self.landed.clone()
    }

    fn cut_in(store: &mut Store, keep: Keep, now: Millis) {
        store.cut_at = now;
        let _ = store.conn.execute("DELETE FROM request WHERE at < ?", [now - keep.ms]);
        let _ = store.conn.execute(
            "DELETE FROM request WHERE id <= (SELECT MAX(id) FROM request) - ?",
            [keep.rows.min(i64::MAX as u64) as i64],
        );
        // The events before this are gone from now on, said with them: an
        // older one coming later is not kept as an event ([`ingest::put`]).
        let events_cut = store.ingest.events_cut.max(now - keep.ms);
        let cut = (|| -> rusqlite::Result<()> {
            let tx = store.conn.transaction()?;
            tx.execute("DELETE FROM usage_event WHERE at_ms < ?", [events_cut])?;
            set_meta(&tx, ingest::EVENTS_CUT, &events_cut.to_string())?;
            tx.commit()
        })();
        if cut.is_ok() {
            store.ingest.events_cut = events_cut;
        }
        // The hours before this are gone from now on: a rebuild leaves the
        // days they were in as kept.
        let oldest_hour = now.div_euclid(HOUR_MS) - read::HOUR_KEEP_DAYS * 24;
        if store.conn.execute("DELETE FROM usage_rollup_hour WHERE bucket < ?", [oldest_hour]).unwrap_or(0) > 0 {
            let was = meta(&store.conn, ingest::HOURS_CUT).ok().flatten().and_then(|v| v.parse::<i64>().ok()).unwrap_or(i64::MIN);
            if set_meta(&store.conn, ingest::HOURS_CUT, &was.max(oldest_hour).to_string()).is_ok() {
                store.ingest.hours_cut = was.max(oldest_hour);
            }
        }
    }

    /// Cuts what is too old or too much now. A write does this by itself
    /// about once a minute.
    pub fn cut(&self, now: Millis) {
        Self::cut_in(&mut self.lock(), self.keep, now);
    }

    /// The gateway could not queue this many records: they are lost, and a
    /// count made from the records is short by them.
    pub fn lost(&self, count: u64) {
        self.lost.fetch_add(count, Ordering::Relaxed);
    }

    /// The newest records, newest first: every thread's, or one thread's.
    pub fn read(&self, thread: Option<&ThreadId>, limit: usize) -> Result<Vec<serde_json::Value>, String> {
        let store = self.lock();
        let limit = limit.clamp(1, 10_000) as i64;
        let read = |sql: &str, thread: Option<String>| -> rusqlite::Result<Vec<String>> {
            let mut stmt = store.conn.prepare_cached(sql)?;
            let rows = match thread {
                Some(thread) => stmt.query_map(params![thread, limit], |row| row.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>(),
                None => stmt.query_map(params![limit], |row| row.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>(),
            };
            rows
        };
        let bodies = match thread {
            Some(thread) => read("SELECT body FROM request WHERE thread = ? ORDER BY id DESC LIMIT ?", Some(thread.to_string())),
            None => read("SELECT body FROM request ORDER BY id DESC LIMIT ?", None),
        }
        .map_err(|err| err.to_string())?;
        Ok(bodies.iter().filter_map(|body| serde_json::from_str(body).ok()).collect())
    }

    /// What the health mark reads of the records made at `since` or later,
    /// newest first: each thread's newest, and every one a provider
    /// answered with an error.
    pub fn for_health(&self, since: Millis) -> Result<Vec<serde_json::Value>, String> {
        let store = self.lock();
        let mut stmt = store
            .conn
            .prepare_cached(FOR_HEALTH)
            .map_err(|err| err.to_string())?;
        let bodies = stmt.query_map(params![since], |row| row.get::<_, String>(0)).map_err(|err| err.to_string())?;
        Ok(bodies.filter_map(Result::ok).filter_map(|body| serde_json::from_str(&body).ok()).collect())
    }

    /// What a project's periodic check-in hears of its token use over the
    /// last 24 hours (the hourly rollups, read whole hours, the hour under
    /// way included), against the 24 before: its cache hit rate when under
    /// [`TOKEN_CACHE_HIT_LOW_PCT`] of the input it could cache, and its burn
    /// when [`TOKEN_BURN_SPIKE_PCT`] or more over the day before. Nothing
    /// (none, not a byte) while healthy, under [`TOKEN_SIGNAL_MOST_QUIET`]
    /// tokens, or when the store cannot say.
    pub fn project_token_signal(&self, project: &pill_proto::ProjectId, now: Millis) -> Option<String> {
        let store = self.lock();
        let dim: u32 = store
            .conn
            .prepare_cached("SELECT id FROM usage_dim WHERE kind = ?1 AND name = ?2")
            .and_then(|mut stmt| stmt.query_row(params![pill_proto::usage::dim::PROJECT, project.as_str()], |row| row.get(0)).optional())
            .ok()??;
        let hour = now.div_euclid(HOUR_MS);
        let read = || -> rusqlite::Result<(TokenDay, TokenDay)> {
            let mut stmt = store.conn.prepare_cached(
                "SELECT bucket > ?2 - 24, \
                        COALESCE(SUM(input), 0), COALESCE(SUM(output), 0), \
                        COALESCE(SUM(cache_read), 0), COALESCE(SUM(cache_write_short), 0), COALESCE(SUM(cache_write_long), 0) \
                 FROM usage_rollup_hour WHERE bucket > ?2 - 48 AND bucket <= ?2 AND project = ?1 GROUP BY bucket > ?2 - 24",
            )?;
            let mut days = (TokenDay::default(), TokenDay::default());
            let rows = stmt.query_map(params![dim, hour], |row| {
                let day = TokenDay { input: row.get(1)?, output: row.get(2)?, cache_read: row.get(3)?, cache_write: row.get::<_, i64>(4)? + row.get::<_, i64>(5)? };
                Ok((row.get::<_, bool>(0)?, day))
            })?;
            for row in rows {
                let (current, day) = row?;
                if current {
                    days.0 = day;
                } else {
                    days.1 = day;
                }
            }
            Ok(days)
        };
        let (current, before) = read().ok()?;
        token_signal(&current, &before)
    }

    /// Records written since the hub started.
    pub fn written(&self) -> u64 {
        self.written.load(Ordering::Relaxed)
    }

    pub fn view(&self) -> RequestsView {
        let held = self.lock().conn.query_row("SELECT COUNT(*) FROM request", [], |row| row.get::<_, i64>(0)).unwrap_or(0);
        RequestsView {
            written: self.written.load(Ordering::Relaxed),
            lost: self.lost.load(Ordering::Relaxed),
            failed: self.failed.load(Ordering::Relaxed),
            held: held.max(0) as u64,
        }
    }

    // ------------------------------------------------------------- reading

    fn importing(&self) -> Vec<ImportProgress> {
        let all = self.importing.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut by: std::collections::BTreeMap<String, ImportProgress> = std::collections::BTreeMap::new();
        for progress in all.values().flatten() {
            let held = by.entry(progress.harness.clone()).or_insert_with(|| ImportProgress { harness: progress.harness.clone(), done: 0, total: 0 });
            held.done += progress.done;
            held.total += progress.total;
        }
        by.into_values().collect()
    }

    /// The usage dashboard. Blocking: run it off the async threads.
    pub fn dashboard(&self, ask: &Ask) -> Result<Arc<Value>, String> {
        self.dashboard_with(ask, false)
    }

    /// The same, never from a kept reply: what the latency bench reads.
    pub fn dashboard_cold(&self, ask: &Ask) -> Result<Arc<Value>, String> {
        self.dashboard_with(ask, true)
    }

    fn dashboard_with(&self, ask: &Ask, cold: bool) -> Result<Arc<Value>, String> {
        let (book, zone, importing) = (self.book(), self.zone(), self.importing());
        let mut reader = self.open_reader(if ask.reads_events() { &self.scoped_reader } else { &self.reader })?;
        // Read before the reader's snapshot: a change that lands after it
        // only makes the next fold of past weeks a fresh one.
        let history = &self.history;
        let ctx = Context { book: &book, zone: &zone, importing, cold, history_rev: history.rev.load(std::sync::atomic::Ordering::Acquire), newest_week: history.newest_week.load(std::sync::atomic::Ordering::Acquire) };
        // The snapshot is taken with no write under way, and the tick is cut
        // at it: the ticks before hold what it holds, the next starts at its
        // watermark. The lock is let go as soon as the snapshot is taken.
        let mut writes = Some(self.lock());
        let now = ask.now;
        let mut pin = move |_watermark: u64| {
            if let Some(mut store) = writes.take() {
                store.ingest.tick.cut(now);
            }
        };
        reader.as_mut().expect("opened").dashboard(ask, &ctx, &mut pin).map_err(|err| err.to_string())
    }

    // --------------------------------------------------------- diagnostics

    /// Puts what the router said of a request on its event, found by the
    /// provider's id for it or an imported event's `msg:` key
    /// ([`ingest::join_message_id`]): each thing it says (checked again,
    /// [`RouterDiagnostics::sanitized`]) where the event says nothing of it
    /// yet. An empty id takes the one the diagnostics carry (a router
    /// `cache-recent` row, [`RouterDiagnostics::from_fields`]). Returns how
    /// many events took something new: an event that already says all of
    /// it is left untouched and not counted; none when the id is not one.
    pub fn attach_router_diagnostics(&self, message_id: &str, diagnostics: &RouterDiagnostics) -> Result<u64, String> {
        self.attach_router_diagnostics_batch(&[(message_id.to_owned(), diagnostics.clone())])
    }

    /// The same for many requests, in one transaction.
    pub fn attach_router_diagnostics_batch(&self, items: &[(String, RouterDiagnostics)]) -> Result<u64, String> {
        let mut store = self.lock();
        let conn = &mut store.conn;
        let attached = (|| -> rusqlite::Result<u64> {
            let tx = conn.transaction()?;
            let changed = attach_in(&tx, items)?;
            tx.commit()?;
            Ok(changed)
        })();
        attached.map_err(|err| err.to_string())
    }

    /// Says why the turn of the request with this provider's id (or `msg:`
    /// key) woke.
    /// Returns how many events took it.
    pub fn set_wake_cause_for_event(&self, message_id: &str, cause: WakeCause) -> Result<u64, String> {
        let Some(message_id) = ingest::join_message_id(message_id) else { return Ok(0) };
        let store = self.lock();
        store.conn.execute("UPDATE usage_event SET wake_cause = ?2 WHERE message_id = ?1", params![message_id, cause.as_str()]).map(|n| n as u64).map_err(|err| err.to_string())
    }

    /// Says why a thread's turn woke, as the hub starts it (`started_at`,
    /// its clock): its requests written already take it
    /// ([`Requests::set_wake_cause_for_turn`], from a little before it
    /// started), and those written later take it as they are kept, while it
    /// is among the [`wakes::TURN_WAKES_KEPT`] newest. Returns how many
    /// events took it now.
    pub fn note_turn_wake(&self, thread: &ThreadId, turn: &str, started_at: Millis, cause: WakeCause) -> Result<u64, String> {
        self.note_wake(thread, Some(turn), started_at, cause)
    }

    /// The same, for a turn whose id is known or not (a turn its node began
    /// by itself, before the record made it a turn). Each event of the
    /// thread that names no turn takes the cause of the newest turn begun
    /// before it ended ([`wakes::TurnWakes::of`]). With no id, the events
    /// written already from `started_at` on that name no turn take it.
    pub fn note_wake(&self, thread: &ThreadId, turn: Option<&str>, started_at: Millis, cause: WakeCause) -> Result<u64, String> {
        let turn = turn.filter(|turn| !turn.is_empty());
        // Noted before the store is locked, never while it is held: a
        // batch holds the store's lock, then this one's.
        self.turn_wakes.lock().unwrap_or_else(std::sync::PoisonError::into_inner).note(thread.to_string(), turn.map(str::to_owned), started_at, cause);
        match turn {
            Some(turn) => self.set_wake_cause_for_turn(thread, turn, started_at.saturating_sub(TURN_WAKE_SLACK_MS), cause),
            None => {
                let store = self.lock();
                store
                    .conn
                    .execute(
                        "UPDATE usage_event SET wake_cause = ?2 WHERE thread = ?1 AND at_ms >= ?3 AND turn IS NULL AND wake_cause IS NULL",
                        params![thread.to_string(), cause.as_str(), started_at],
                    )
                    .map(|n| n as u64)
                    .map_err(|err| err.to_string())
            }
        }
    }

    /// Says why a thread's turn woke, on each of its events from `since` on
    /// that says nothing of it yet: a range of the thread's events by time
    /// (`usage_event_thread_at`), never all it ever kept, while the store
    /// is locked. Returns how many events took it.
    pub fn set_wake_cause_for_turn(&self, thread: &ThreadId, turn: &str, since: Millis, cause: WakeCause) -> Result<u64, String> {
        let store = self.lock();
        store
            .conn
            .execute(
                "UPDATE usage_event SET wake_cause = ?3 WHERE thread = ?1 AND at_ms >= ?4 AND turn = ?2 AND wake_cause IS NULL",
                params![thread.to_string(), turn, cause.as_str(), since],
            )
            .map(|n| n as u64)
            .map_err(|err| err.to_string())
    }

    /// The provider's ids of events read from harnesses' own transcripts
    /// that ended at or after `since_ms` and say nothing yet of their route
    /// or cache, newest first, `most` at most: what pill-router's
    /// `cache-recent` readout is asked about ([`crate::router_cache_recent`]).
    /// Blocking.
    pub fn unattributed_message_ids(&self, since_ms: Millis, most: usize) -> Result<Vec<String>, String> {
        let store = self.lock();
        let read = || -> rusqlite::Result<Vec<String>> {
            let mut stmt = store.conn.prepare_cached(
                "SELECT message_id FROM usage_event WHERE at_ms >= ?1 AND source = ?2 AND message_id IS NOT NULL \
                 AND cache_cohort IS NULL AND route_switch_reason IS NULL AND transport IS NULL AND prefix_hash IS NULL \
                 AND breakpoint_hashes IS NULL AND prev_prefix_match IS NULL ORDER BY at_ms DESC, id DESC LIMIT ?3",
            )?;
            let rows = stmt.query_map(params![since_ms, ingest::FROM_IMPORT, most.min(i64::MAX as usize) as i64], |row| row.get::<_, String>(0))?;
            rows.collect()
        };
        read().map_err(|err| err.to_string())
    }

    /// The wake and cache diagnostics of a frozen window of events
    /// ([`Reader::diagnostics`]). Blocking: run it off the async threads.
    pub fn diagnostics(&self, ask: &DiagnosticsAsk) -> Result<Value, String> {
        let book = self.book();
        let mut reader = self.open_reader(&self.scoped_reader)?;
        reader.as_mut().expect("opened").diagnostics(ask, &book).map_err(|err| err.to_string())
    }

    /// What threads spent ([`Reader::thread_usage`]). Blocking: run it off
    /// the async threads.
    pub fn thread_usage(&self, ask: &ThreadAsk) -> Result<Value, String> {
        let (book, zone) = (self.book(), self.zone());
        let mut reader = self.open_reader(&self.scoped_reader)?;
        reader.as_mut().expect("opened").thread_usage(ask, &book, &zone).map_err(|err| err.to_string())
    }

    /// One of the two readers, locked and opened.
    fn open_reader<'a>(&self, slot: &'a Mutex<Option<Reader>>) -> Result<std::sync::MutexGuard<'a, Option<Reader>>, String> {
        let mut reader = slot.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if reader.is_none() {
            *reader = Some(Reader::open(&self.path).map_err(|err| err.to_string())?);
        }
        Ok(reader)
    }

    // ------------------------------------------------------------ settings

    /// The usage settings, after a change when one is given.
    pub fn settings(&self, change: Option<&UsageChange>) -> Result<Value, String> {
        if let Some(change) = change {
            self.change(change)?;
        }
        let store = self.lock();
        let conn = &store.conn;
        let read = || -> rusqlite::Result<Value> {
            let chosen = meta(conn, "tz")?.unwrap_or_default();
            let mut prices = Vec::new();
            let mut stmt = conn.prepare("SELECT model, tier, effective_from, tier_over, usd_in, usd_out, usd_cache_read, usd_write_short, usd_write_long, context_tiers, peak_windows FROM usage_price WHERE origin = 2 ORDER BY model, tier, effective_from")?;
            let rows = stmt.query_map([], |row| {
                let tiers: Vec<ContextTier> = from_json(row.get(9)?);
                let windows: Vec<PeakWindow> = from_json(row.get(10)?);
                Ok(json!({
                    "model": row.get::<_, String>(0)?, "tier": row.get::<_, u8>(1)?, "from": row.get::<_, String>(2)?,
                    "tierOver": row.get::<_, Option<i64>>(3)?, "usdIn": row.get::<_, f64>(4)?, "usdOut": row.get::<_, f64>(5)?,
                    "usdCacheRead": row.get::<_, Option<f64>>(6)?, "usdWriteShort": row.get::<_, Option<f64>>(7)?, "usdWriteLong": row.get::<_, Option<f64>>(8)?,
                    "contextTiers": tiers.iter().map(tier_view).collect::<Vec<_>>(),
                    "peakWindows": windows.iter().map(window_view).collect::<Vec<_>>(),
                }))
            })?;
            for row in rows {
                prices.push(row?);
            }
            let mut plans = Vec::new();
            let mut stmt = conn.prepare("SELECT id, name, provider, usd_month FROM usage_plan ORDER BY id")?;
            let rows = stmt.query_map([], |row| Ok(json!({ "id": row.get::<_, i64>(0)?, "name": row.get::<_, String>(1)?, "provider": row.get::<_, Option<String>>(2)?, "usdMonth": row.get::<_, f64>(3)? })))?;
            for row in rows {
                plans.push(row?);
            }
            // The models with usage and no price, so a price can be set.
            let mut stmt = conn.prepare("SELECT DISTINCT d.name FROM usage_rollup_model_total t JOIN usage_dim d ON d.id = t.model ORDER BY d.name")?;
            let used: Vec<String> = stmt.query_map([], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?;
            let book = self.book();
            let today = self.zone().day(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0));
            let unpriced: Vec<&String> = used.iter().filter(|name| !book.resolve(name).priced).collect();
            // [id, name, provider, [in, out, read, writeShort, writeLong] or
            // null, {contextTiers, peakWindows}]: today's standard rates and
            // the rules of the price that bills them.
            let models: Vec<Value> = book
                .models()
                .iter()
                .map(|m| {
                    let rate = book.rate(&m.id, 0, today);
                    let (tiers, windows) = book.rules(&m.id, today);
                    json!([
                        m.id,
                        m.name,
                        m.provider,
                        rate.map(|r| json!([r.usd_in, r.usd_out, r.usd_read, r.usd_write_short, r.usd_write_long])).unwrap_or(Value::Null),
                        { "contextTiers": tiers.iter().map(tier_view).collect::<Vec<_>>(), "peakWindows": windows.iter().map(window_view).collect::<Vec<_>>() },
                    ])
                })
                .collect();
            Ok(json!({
                "tz": chosen,
                "zone": self.zone().name(),
                "machineTz": machine_zone(),
                "priceBook": book.version,
                "priceHash": book.hash,
                "pricesAsOf": book.fetched,
                "prices": prices,
                "plans": plans,
                "planCatalog": price::plan_catalog(),
                "unpriced": unpriced,
                "models": models,
            }))
        };
        read().map_err(|err| err.to_string())
    }

    /// Whether the store would take this change, changing nothing: what
    /// `change` refuses, refused here first, so the record never takes a
    /// change the store then turns down.
    pub fn check(&self, change: &UsageChange) -> Result<(), String> {
        match change {
            UsageChange::Tz { tz } => {
                let tz = tz.trim();
                if !tz.is_empty() && Zone::parse(tz).is_none() {
                    return Err(format!("{tz:?} is not a time zone the database knows"));
                }
            }
            UsageChange::Price { model, tier, from, .. } => {
                let model = pill_proto::usage::normalise_model(model);
                if model.is_empty() || date_day(from).is_none() || *tier > 3 {
                    return Err("a price needs a model, a tier from 0 to 3 and a day written YYYY-MM-DD".into());
                }
                check_price(change, &|tz| Zone::parse(tz).is_some())?;
            }
            UsageChange::Plan { name, usd_month, .. } => {
                if name.trim().is_empty() || !usd_month.is_finite() || *usd_month < 0.0 {
                    return Err("a plan needs a name and what it costs a month".into());
                }
            }
            UsageChange::DropPrice { .. } | UsageChange::DropPlan { .. } => {}
        }
        Ok(())
    }

    fn change(&self, change: &UsageChange) -> Result<(), String> {
        self.check(change)?;
        if let UsageChange::Tz { tz } = change {
            let tz = tz.trim();
            if !tz.is_empty() && Zone::parse(tz).is_none() {
                return Err(format!("{tz:?} is not a time zone the database knows"));
            }
            let zone = Zone::parse(tz).or_else(|| Zone::parse(&machine_zone())).unwrap_or_else(Zone::utc);
            let kept_in = meta(&self.lock().conn, "rollup_tz").map_err(|err| err.to_string())?;
            if kept_in.as_deref() == Some(zone.name()) {
                let mut store = self.lock();
                set_meta(&store.conn, "tz", tz).map_err(|err| err.to_string())?;
                store.ingest.tick.changed();
                return Ok(());
            }
            self.rebuild_rollups(zone, false, Some(tz.to_owned()))?;
            return Ok(());
        }
        let mut store = self.lock();
        let Store { conn, ingest, .. } = &mut *store;
        let fail = |err: rusqlite::Error| err.to_string();
        match change {
            UsageChange::Tz { .. } => unreachable!("taken above"),
            UsageChange::Price { model, tier, from, usd_in, usd_out, usd_cache_read, usd_write_short, usd_write_long, tier_over, context_tiers, peak_windows } => {
                let model = pill_proto::usage::normalise_model(model);
                let (mut tiers, mut windows) = (context_tiers.clone(), peak_windows.clone());
                price::normalise_rules(&mut tiers, &mut windows);
                let (tiers, windows) = rules_json(&tiers, &windows);
                conn.execute(
                    "INSERT OR REPLACE INTO usage_price (model, tier, effective_from, tier_over, usd_in, usd_out, usd_cache_read, usd_write_short, usd_write_long, source, fetched, origin, context_tiers, peak_windows) \
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'own', date('now'), 2, ?10, ?11)",
                    params![model, tier, from.trim(), tier_over.map(|n| n as i64), usd_in, usd_out, usd_cache_read, usd_write_short, usd_write_long, tiers, windows],
                )
                .map_err(fail)?;
            }
            UsageChange::DropPrice { model, tier, from } => {
                conn.execute("DELETE FROM usage_price WHERE origin = 2 AND model = ?1 AND tier = ?2 AND effective_from = ?3", params![pill_proto::usage::normalise_model(model), tier, from.trim()]).map_err(fail)?;
            }
            UsageChange::Plan { id, name, provider, usd_month } => {
                if name.trim().is_empty() || !usd_month.is_finite() || *usd_month < 0.0 {
                    return Err("a plan needs a name and what it costs a month".into());
                }
                let provider = provider.as_deref().map(str::trim).filter(|p| !p.is_empty());
                // Without an id, a plan of the same name and provider is the
                // one changed: an ask made twice makes one plan.
                let id = match id {
                    Some(id) => Some(*id),
                    None => conn
                        .query_row("SELECT id FROM usage_plan WHERE name = ?1 AND provider IS ?2 ORDER BY id LIMIT 1", params![name.trim(), provider], |row| row.get::<_, i64>(0))
                        .optional()
                        .map_err(fail)?,
                };
                match id {
                    Some(id) => conn.execute("UPDATE usage_plan SET name = ?2, provider = ?3, usd_month = ?4 WHERE id = ?1", params![id, name.trim(), provider, usd_month]),
                    None => conn.execute("INSERT INTO usage_plan (name, provider, usd_month) VALUES (?1, ?2, ?3)", params![name.trim(), provider, usd_month]),
                }
                .map_err(fail)?;
                ingest.tick.changed();
                return Ok(());
            }
            UsageChange::DropPlan { id } => {
                conn.execute("DELETE FROM usage_plan WHERE id = ?1", [id]).map_err(fail)?;
                ingest.tick.changed();
                return Ok(());
            }
        }
        // A price changed: a new book, under a new version.
        let revision = meta(conn, "own_rev").map_err(fail)?.and_then(|r| r.parse::<u64>().ok()).unwrap_or(0) + 1;
        set_meta(conn, "own_rev", &revision.to_string()).map_err(fail)?;
        let book = Arc::new(load_book(conn).map_err(fail)?);
        ingest.book = book.clone();
        ingest.tick.changed();
        *self.book.write().unwrap_or_else(std::sync::PoisonError::into_inner) = book;
        drop(store);
        // What decides a request's tier may have changed: the events held
        // are given theirs again, and their rollups made again from them.
        // The price is kept already: a failure here is not the change's,
        // and is tried again at the next open or price change.
        if let Err(err) = self.retier() {
            eprintln!("pill-hub: the usage events could not be given their tiers again, tried again later: {err}");
        }
        Ok(())
    }

    /// When what decides a request's tier (the book's thresholds, windows
    /// and tiers, [`Book::rules`]) is not what the events held were given
    /// theirs under, or a re-tier was left unfinished ([`ROLLUPS_STALE`]):
    /// gives every one its tier again under the book in force (context tier
    /// and peak window, long context or not; fast, batch and US-only stay as
    /// kept), and makes the rollups of their window again when any changed.
    /// Usage older than the events kept keeps the tiers it was kept with.
    /// Returns how many events changed tier.
    ///
    /// The events are read off the write lock, from a snapshot; the lock is
    /// held only to put the changed tiers in place, and only when the book
    /// is still the one they were chosen under (else the scan is made again
    /// with the new one). [`TIER_RULES`] is said only once the rollups are
    /// made again from the new tiers.
    fn retier(&self) -> Result<u64, String> {
        let fail = |err: rusqlite::Error| err.to_string();
        let _one = self.retiering.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        for _ in 0..RETIER_TRIES {
            let (book, zone) = (self.book(), self.zone());
            let stale = {
                let store = self.lock();
                let stale = meta(&store.conn, ROLLUPS_STALE).map_err(fail)?.is_some();
                if !stale && meta(&store.conn, TIER_RULES).map_err(fail)?.as_deref() == Some(book.rules.as_str()) {
                    return Ok(0);
                }
                stale
            };
            // Not held: the tiers are chosen from a snapshot. An event kept
            // meanwhile was given its tier under the book in force then:
            // this one, or the scan is made again.
            let moved = retier_scan(&self.path, &book, &zone).map_err(fail)?;
            let mut store = self.lock();
            if self.book().rules != book.rules || self.zone().name() != zone.name() {
                continue;
            }
            let tx = store.conn.transaction().map_err(fail)?;
            if moved.is_empty() && !stale {
                set_meta(&tx, TIER_RULES, &book.rules).map_err(fail)?;
                tx.commit().map_err(fail)?;
                return Ok(0);
            }
            {
                // Only an event still at the tier it was read with: one
                // changed since is left as it is now.
                let mut put = tx.prepare("UPDATE usage_event SET tier = ?3 WHERE id = ?1 AND tier = ?2").map_err(fail)?;
                for (id, was, tier) in &moved {
                    put.execute(params![id, was, tier]).map_err(fail)?;
                }
            }
            set_meta(&tx, ROLLUPS_STALE, "1").map_err(fail)?;
            tx.commit().map_err(fail)?;
            drop(store);
            self.rebuild_with(zone, true, None, Some(book.rules.clone()), || {})?;
            return Ok(moved.len() as u64);
        }
        Err(format!("the price book changed {RETIER_TRIES} times while the events were given their tiers again"))
    }

    /// Builds every rollup of the events' window again from the events, and
    /// the days, weeks and totals from the rollups: `pill usage rebuild`.
    pub fn rebuild(&self) -> Result<Value, String> {
        let started = std::time::Instant::now();
        let zone = self.zone();
        let events = self.rebuild_rollups(zone, true, None)?;
        Ok(json!({ "events": events, "ms": started.elapsed().as_millis() as u64 }))
    }

    /// Makes the rollups again, the days in `zone` (and with `hours` the
    /// hours from the events), without holding writes up for it: the store
    /// is held only to take a snapshot and, at the end, to put the rows in
    /// place. What lands meanwhile goes to the rollups as ever and to the
    /// rebuild's shadow tables too, and is folded into its rows when they
    /// are put in place. `tz`: the chosen zone, kept with them. Returns how
    /// many events are kept.
    fn rebuild_rollups(&self, zone: Zone, hours: bool, tz: Option<String>) -> Result<i64, String> {
        self.rebuild_with(zone, hours, tz, None, || {})
    }

    /// The same, with `between` run while the rebuild is made off the lock
    /// (what a test writes then). `rules`: the [`Book::rules`] the events
    /// were given their tiers under, said with the rollups made from them
    /// ([`TIER_RULES`], [`ROLLUPS_STALE`]).
    fn rebuild_with(&self, zone: Zone, hours: bool, tz: Option<String>, rules: Option<String>, between: impl FnOnce()) -> Result<i64, String> {
        let fail = |err: rusqlite::Error| err.to_string();
        #[cfg(test)]
        if FAIL_REBUILD.with(std::cell::Cell::get) {
            return Err("rebuild failed (test)".into());
        }
        let _one = self.rebuilding.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let snapshot = Connection::open_with_flags(&self.path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX).map_err(fail)?;
        schema::reader_pragmas(&snapshot).map_err(fail)?;
        // Held: where it begins, the shadow, and the snapshot, all at one
        // point between writes.
        let bounds = {
            let mut store = self.lock();
            let kept_in = meta(&store.conn, "rollup_tz").map_err(fail)?.as_deref().and_then(Zone::parse).unwrap_or_else(|| store.ingest.zone.clone());
            let bounds = ingest::bounds(&store.conn, &kept_in).map_err(fail)?;
            ingest::open_shadow(&store.conn).map_err(fail)?;
            store.ingest.shadow = Some(ingest::Shadow { zone: zone.clone(), hours, bounds });
            snapshot.execute_batch("BEGIN").map_err(fail)?;
            snapshot.query_row("SELECT COUNT(*) FROM usage_meta", [], |row| row.get::<_, i64>(0)).map_err(fail)?;
            bounds
        };
        let undo = |store: &mut Store| {
            store.ingest.shadow = None;
            let _ = ingest::close_shadow(&store.conn);
        };
        // Not held: the rows are made from the snapshot.
        let built = ingest::build(&snapshot, &zone, &bounds, hours);
        let _ = snapshot.execute_batch("COMMIT");
        drop(snapshot);
        between();
        let built = match built {
            Ok(built) => built,
            Err(err) => {
                undo(&mut self.lock());
                return Err(err.to_string());
            }
        };
        // Held: put in place.
        let mut store = self.lock();
        let applied = (|| -> rusqlite::Result<i64> {
            let tx = store.conn.transaction()?;
            ingest::apply(&tx, &built, &bounds, hours, true)?;
            if let Some(tz) = &tz {
                set_meta(&tx, "tz", tz)?;
            }
            set_meta(&tx, "rollup_tz", zone.name())?;
            if let Some(rules) = &rules {
                set_meta(&tx, TIER_RULES, rules)?;
                tx.execute("DELETE FROM usage_meta WHERE key = ?1", [ROLLUPS_STALE])?;
            }
            let events: i64 = tx.query_row("SELECT COUNT(*) FROM usage_event", [], |row| row.get(0))?;
            tx.commit()?;
            Ok(events)
        })();
        undo(&mut store);
        let events = applied.map_err(fail)?;
        if let Some(cut) = bounds.cut {
            store.ingest.frontier = cut;
        }
        store.ingest.zone = zone.clone();
        store.ingest.history.changed();
        store.ingest.tick.changed();
        *self.zone.write().unwrap_or_else(std::sync::PoisonError::into_inner) = zone;
        Ok(events)
    }
}

/// [`Requests::attach_router_diagnostics_batch`] within a transaction.
fn attach_in(tx: &rusqlite::Transaction, items: &[(String, RouterDiagnostics)]) -> rusqlite::Result<u64> {
    let mut changed = 0;
    let mut put = tx.prepare_cached(
        "UPDATE usage_event SET cache_cohort = COALESCE(cache_cohort, ?2), route_switch_reason = COALESCE(route_switch_reason, ?3), \
         transport = COALESCE(transport, ?4), prefix_hash = COALESCE(prefix_hash, ?5), breakpoint_hashes = COALESCE(breakpoint_hashes, ?6), \
         prev_prefix_match = COALESCE(prev_prefix_match, ?7) WHERE message_id = ?1 \
         AND ((?2 IS NOT NULL AND cache_cohort IS NULL) OR (?3 IS NOT NULL AND route_switch_reason IS NULL) OR (?4 IS NOT NULL AND transport IS NULL) \
           OR (?5 IS NOT NULL AND prefix_hash IS NULL) OR (?6 IS NOT NULL AND breakpoint_hashes IS NULL) OR (?7 IS NOT NULL AND prev_prefix_match IS NULL))",
    )?;
    for (message_id, diagnostics) in items {
        let d = diagnostics.sanitized();
        let id = if message_id.trim().is_empty() { d.message_id.clone() } else { ingest::join_message_id(message_id) };
        let Some(message_id) = id else { continue };
        if !d.says_anything() {
            continue;
        }
        changed += put.execute(params![
            message_id,
            d.cache_cohort,
            d.route_switch_reason.map(RouteSwitchReason::as_str),
            d.transport.map(RouterTransport::as_str),
            d.prefix_hash,
            d.breakpoint_hashes,
            d.prev_prefix_match.map(PrevPrefixMatch::as_str)
        ])? as u64;
    }
    Ok(changed)
}

/// An event's wake cause, where it says none and its turn's is known
/// ([`wakes::TurnWakes::of`]).
fn with_wake_cause(event: &mut Event, wakes: &wakes::TurnWakes) {
    if event.wake_cause.is_none() {
        event.wake_cause = wakes.of(event.thread.as_deref(), event.turn.as_deref(), event.at_ms);
    }
}

/// A context tier as the settings read shows it.
fn tier_view(tier: &ContextTier) -> Value {
    json!({
        "aboveTokens": tier.above_tokens, "usdIn": tier.usd_in, "usdOut": tier.usd_out,
        "usdCacheRead": tier.usd_cache_read, "usdWriteShort": tier.usd_write_short, "usdWriteLong": tier.usd_write_long,
    })
}

/// A peak window as the settings read shows it.
fn window_view(window: &PeakWindow) -> Value {
    json!({
        "label": window.label, "days": window.days, "startMinute": window.start_minute, "endMinute": window.end_minute, "tz": window.tz,
        "multiplier": window.multiplier, "usdIn": window.usd_in, "usdOut": window.usd_out,
        "usdCacheRead": window.usd_cache_read, "usdWriteShort": window.usd_write_short, "usdWriteLong": window.usd_write_long,
    })
}

/// Every event held whose tier is not the one `book` gives it now: its id,
/// the tier it was read with and the tier it is given. Read from a
/// snapshot of its own, so no write waits for it. A day is the local day
/// in `zone`, as [`Book::rate`] reads the rollups.
fn retier_scan(path: &Path, book: &Book, zone: &Zone) -> rusqlite::Result<Vec<(i64, u8, u8)>> {
    let snapshot = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    schema::reader_pragmas(&snapshot)?;
    let mut stmt = snapshot.prepare("SELECT e.id, d.name, e.at_ms, e.tier, e.input, e.cache_read, e.cache_write_short, e.cache_write_long FROM usage_event e JOIN usage_dim d ON d.id = e.model")?;
    let rows = stmt.query_map([], |row| {
        let n = |i: usize| -> rusqlite::Result<u64> { Ok(row.get::<_, i64>(i)?.max(0) as u64) };
        let prompt = n(4)?.saturating_add(n(5)?).saturating_add(n(6)?).saturating_add(n(7)?);
        Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?, row.get::<_, i64>(2)?, row.get::<_, u8>(3)?, prompt))
    })?;
    let mut moved = Vec::new();
    for row in rows {
        let (id, model, at_ms, tier, prompt) = row?;
        let base = tier & 3;
        let next = book.tier_on(&model, prompt, base == 2, base == 3, tier & price::GEO_US != 0, at_ms, zone.day(at_ms));
        if next != tier {
            moved.push((id, tier, next));
        }
    }
    Ok(moved)
}

/// The number of the last event ever kept.
fn event_seq(conn: &Connection) -> rusqlite::Result<u64> {
    Ok(conn.query_row("SELECT seq FROM sqlite_sequence WHERE name = 'usage_event'", [], |row| row.get::<_, i64>(0)).optional()?.unwrap_or(0).max(0) as u64)
}

#[cfg(test)]
pub(crate) mod tests;
