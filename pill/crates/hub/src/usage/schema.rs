//! `usage.db`'s tables, made by numbered steps (`PRAGMA user_version`), as
//! `record.db`'s are.
//!
//! Step 1 is the request records the store always kept. Step 2 adds the
//! usage events, their dictionaries, the rollups the dashboard reads, the
//! price book and the member's plans. Step 3 keeps the epoch of each
//! node's queue beside the last batch held of it. Step 4 keeps the key of
//! every event ever counted, for ever, so none is counted twice once its
//! event is cut. Step 5 gives a price its context tiers and peak windows.
//! Step 6 gives an event its wake and cache diagnostics: why its turn woke,
//! how long after the thread's last request it came, the provider's id for
//! it, and what the router says of its cache and route, each a closed name
//! or a fixed-shape hash, never text ([`super::ingest::RouterDiagnostics`]).
//! Step 7 indexes the events by project and instant, and by project, thread
//! and instant, so a read kept to some projects reads their events alone,
//! and finds the threads that have some there without reading any.

use rusqlite::{params, Connection, Transaction};

use super::ingest::{seen_hash, EVENTS_CUT};
use super::zone::{DAY_MS, HOUR_MS};

const STEPS: &[&str] = &[
    // 1: the request records.
    "CREATE TABLE IF NOT EXISTS request (
        id INTEGER PRIMARY KEY,
        rid TEXT UNIQUE,
        at INTEGER NOT NULL,
        thread TEXT,
        account TEXT,
        body TEXT NOT NULL);
     CREATE INDEX IF NOT EXISTS request_thread ON request (thread, id);
     CREATE INDEX IF NOT EXISTS request_at ON request (at);",
    // 2: usage events and their rollups.
    "CREATE TABLE usage_dim (
        id INTEGER PRIMARY KEY,
        kind INTEGER NOT NULL,
        name TEXT NOT NULL,
        UNIQUE (kind, name));
     CREATE TABLE usage_event (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        dedupe_key TEXT NOT NULL UNIQUE,
        at_ms INTEGER NOT NULL,
        source INTEGER NOT NULL,
        provider INTEGER NOT NULL, model INTEGER NOT NULL, model_raw TEXT,
        harness INTEGER NOT NULL, role INTEGER NOT NULL, project INTEGER NOT NULL, account INTEGER,
        thread TEXT, turn TEXT, session TEXT,
        tier INTEGER NOT NULL DEFAULT 0,
        input INTEGER NOT NULL, output INTEGER NOT NULL, reasoning INTEGER NOT NULL,
        cache_read INTEGER NOT NULL, cache_write_short INTEGER NOT NULL, cache_write_long INTEGER NOT NULL,
        gen_ms INTEGER NOT NULL DEFAULT 0,
        reported_usd REAL);
     CREATE INDEX usage_event_at ON usage_event (at_ms);
     CREATE TABLE usage_rollup_hour (
        bucket INTEGER NOT NULL,
        model INTEGER NOT NULL, harness INTEGER NOT NULL, role INTEGER NOT NULL, project INTEGER NOT NULL, tier INTEGER NOT NULL,
        provider INTEGER NOT NULL,
        events INTEGER NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL, reasoning INTEGER NOT NULL,
        cache_read INTEGER NOT NULL, cache_write_short INTEGER NOT NULL, cache_write_long INTEGER NOT NULL, gen_ms INTEGER NOT NULL,
        PRIMARY KEY (bucket, model, harness, role, project, tier)) WITHOUT ROWID;
     CREATE TABLE usage_rollup_day (
        bucket INTEGER NOT NULL,
        model INTEGER NOT NULL, harness INTEGER NOT NULL, role INTEGER NOT NULL, project INTEGER NOT NULL, tier INTEGER NOT NULL,
        provider INTEGER NOT NULL,
        events INTEGER NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL, reasoning INTEGER NOT NULL,
        cache_read INTEGER NOT NULL, cache_write_short INTEGER NOT NULL, cache_write_long INTEGER NOT NULL, gen_ms INTEGER NOT NULL,
        PRIMARY KEY (bucket, model, harness, role, project, tier)) WITHOUT ROWID;
     CREATE TABLE usage_rollup_week (
        bucket INTEGER NOT NULL,
        model INTEGER NOT NULL, harness INTEGER NOT NULL, role INTEGER NOT NULL, project INTEGER NOT NULL, tier INTEGER NOT NULL,
        provider INTEGER NOT NULL,
        events INTEGER NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL, reasoning INTEGER NOT NULL,
        cache_read INTEGER NOT NULL, cache_write_short INTEGER NOT NULL, cache_write_long INTEGER NOT NULL, gen_ms INTEGER NOT NULL,
        PRIMARY KEY (bucket, model, harness, role, project, tier)) WITHOUT ROWID;
     CREATE TABLE usage_rollup_model_total (
        model INTEGER NOT NULL, tier INTEGER NOT NULL, provider INTEGER NOT NULL,
        first_at_ms INTEGER NOT NULL, last_at_ms INTEGER NOT NULL,
        events INTEGER NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL, reasoning INTEGER NOT NULL,
        cache_read INTEGER NOT NULL, cache_write_short INTEGER NOT NULL, cache_write_long INTEGER NOT NULL, gen_ms INTEGER NOT NULL,
        PRIMARY KEY (model, tier)) WITHOUT ROWID;
     CREATE TABLE usage_day_activity (day INTEGER PRIMARY KEY, events INTEGER NOT NULL) WITHOUT ROWID;
     CREATE TABLE usage_price (
        model TEXT NOT NULL, tier INTEGER NOT NULL, effective_from TEXT NOT NULL,
        tier_over INTEGER,
        usd_in REAL NOT NULL, usd_out REAL NOT NULL, usd_cache_read REAL,
        usd_write_short REAL, usd_write_long REAL,
        source TEXT NOT NULL, fetched TEXT NOT NULL, origin INTEGER NOT NULL,
        PRIMARY KEY (model, tier, effective_from, origin));
     CREATE TABLE usage_model_alias (raw TEXT PRIMARY KEY, model TEXT NOT NULL, estimated INTEGER NOT NULL DEFAULT 0);
     CREATE TABLE usage_plan (id INTEGER PRIMARY KEY, name TEXT NOT NULL, provider TEXT, usd_month REAL NOT NULL);
     CREATE TABLE usage_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
     CREATE TABLE usage_import (node TEXT PRIMARY KEY, upto INTEGER NOT NULL);",
    // 3: the epoch of the node's queue a node's mark counts in.
    "ALTER TABLE usage_import ADD COLUMN epoch TEXT NOT NULL DEFAULT '';",
    // 4: the keys of every event counted, by a 16-byte hash: never cut.
    "CREATE TABLE IF NOT EXISTS usage_seen (h BLOB PRIMARY KEY) WITHOUT ROWID;",
    // 5: a price's context tiers and peak windows, as JSON (none when NULL):
    // added by `rule_columns`, each only where it is missing.
    "",
    // 6: an event's wake and cache diagnostics, all nullable: added by
    // `diagnostic_columns`, each only where it is missing, with the indexes
    // that find a thread's last event and an event by its provider's id.
    "",
    // 7: the events of a project over a range, each found by its instant;
    // and the threads of a project, with the events of one over a range.
    "CREATE INDEX IF NOT EXISTS usage_event_project_at ON usage_event (project, at_ms);
     CREATE INDEX IF NOT EXISTS usage_event_project_thread_at ON usage_event (project, thread, at_ms) WHERE thread IS NOT NULL;",
];

/// Step 6's columns on `usage_event`, with their types.
pub const DIAGNOSTIC_COLUMNS: [(&str, &str); 9] = [
    ("wake_cause", "TEXT"),
    ("prev_gap_ms", "INTEGER"),
    ("message_id", "TEXT"),
    ("cache_cohort", "TEXT"),
    ("route_switch_reason", "TEXT"),
    ("transport", "TEXT"),
    ("prefix_hash", "TEXT"),
    ("breakpoint_hashes", "TEXT"),
    ("prev_prefix_match", "TEXT"),
];

/// The step a store made by this build is at.
pub const VERSION: i64 = STEPS.len() as i64;

/// Takes the store to the newest step, each step in a transaction of its
/// own. A store from a newer build is refused, not changed.
pub fn migrate(conn: &mut Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA busy_timeout = 5000;
         PRAGMA temp_store = MEMORY;
         PRAGMA mmap_size = 268435456;",
    )?;
    let at: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if at > VERSION {
        return Err(rusqlite::Error::InvalidParameterName(format!("usage.db is at step {at}, newer than this hub's {VERSION}")));
    }
    for (step, sql) in STEPS.iter().enumerate().skip(at as usize) {
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        if step + 1 == 4 {
            seen_from_events(&tx)?;
        }
        if step + 1 == 5 {
            rule_columns(&tx)?;
        }
        if step + 1 == 6 {
            diagnostic_columns(&tx)?;
        }
        tx.pragma_update(None, "user_version", step as i64 + 1)?;
        tx.commit()?;
    }
    Ok(())
}

/// Step 4 on a store that has events: their keys are seen, and the events
/// are taken as cut before the oldest kept (or, none kept, after the newest
/// usage), since a store from before it never said where they were cut.
fn seen_from_events(tx: &Transaction) -> rusqlite::Result<()> {
    {
        let mut keys = tx.prepare("SELECT dedupe_key FROM usage_event")?;
        let mut seen = tx.prepare("INSERT OR IGNORE INTO usage_seen (h) VALUES (?1)")?;
        let mut rows = keys.query([])?;
        while let Some(row) = rows.next()? {
            seen.execute([&seen_hash(&row.get::<_, String>(0)?)[..]])?;
        }
    }
    let cut: Option<i64> = tx.query_row(
        "SELECT COALESCE((SELECT MIN(at_ms) FROM usage_event), (SELECT (MAX(bucket) + 1) * ?1 FROM usage_rollup_hour), (SELECT (MAX(bucket) + 2) * ?2 FROM usage_rollup_day))",
        params![HOUR_MS, DAY_MS],
        |row| row.get(0),
    )?;
    if let Some(cut) = cut {
        tx.execute("INSERT INTO usage_meta (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO NOTHING", params![EVENTS_CUT, cut.to_string()])?;
    }
    Ok(())
}

/// Step 5: `usage_price` gains `context_tiers` and `peak_windows`, each
/// only where it has not got it (a store a step was taken back on).
fn rule_columns(tx: &Transaction) -> rusqlite::Result<()> {
    let has: Vec<String> = tx.prepare("SELECT name FROM pragma_table_info('usage_price')")?.query_map([], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?;
    for column in ["context_tiers", "peak_windows"] {
        if !has.iter().any(|name| name == column) {
            tx.execute_batch(&format!("ALTER TABLE usage_price ADD COLUMN {column} TEXT;"))?;
        }
    }
    Ok(())
}

/// Step 6: `usage_event` gains its diagnostic columns, each only where it
/// has not got it (a store a step was taken back on), and the two partial
/// indexes, each only where it is missing.
fn diagnostic_columns(tx: &Transaction) -> rusqlite::Result<()> {
    let has: Vec<String> = tx.prepare("SELECT name FROM pragma_table_info('usage_event')")?.query_map([], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?;
    for (column, kind) in DIAGNOSTIC_COLUMNS {
        if !has.iter().any(|name| name == column) {
            tx.execute_batch(&format!("ALTER TABLE usage_event ADD COLUMN {column} {kind};"))?;
        }
    }
    tx.execute_batch(
        "CREATE INDEX IF NOT EXISTS usage_event_thread_at ON usage_event (thread, at_ms DESC, id DESC) WHERE thread IS NOT NULL;
         CREATE INDEX IF NOT EXISTS usage_event_message_id ON usage_event (message_id) WHERE message_id IS NOT NULL;",
    )
}

/// Reader connections: the same pragmas, never writing.
pub fn reader_pragmas(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "PRAGMA busy_timeout = 5000;
         PRAGMA temp_store = MEMORY;
         PRAGMA mmap_size = 268435456;
         PRAGMA query_only = ON;",
    )
}
