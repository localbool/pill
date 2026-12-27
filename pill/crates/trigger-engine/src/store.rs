//! What triggers keep between polls: one SQLite file, owner-only.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use pill_proto::integrations_exec::TriggerHow;
use pill_proto::wire::IntegrationTriggerRun;
use pill_proto::{Millis, TRIGGER_KEY_MAX, TRIGGER_SEEN_MAX};
use rusqlite::{params, Connection, OptionalExtension};

use crate::take::WatchedFields;

/// The file the triggers' cursors and seen ids are kept in, under the data
/// folder of whoever runs them. The same name at a node and at the hub, so
/// the walls that keep it from agents (`pill_files`) hold at both.
pub const DB_FILE: &str = "integration_triggers.db";
/// A trigger's state unused this long (its routine removed while the node
/// was away, or never run again) is forgotten when it starts.
pub const STATE_UNUSED_MS: Millis = 90 * 24 * 60 * 60 * 1_000;
const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS triggers (
    routine TEXT NOT NULL,
    integration TEXT NOT NULL,
    profile TEXT NOT NULL,
    trigger TEXT NOT NULL,
    epoch TEXT NOT NULL DEFAULT '',
    cursor TEXT,
    primed INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (routine, integration, profile, trigger)
);
CREATE TABLE IF NOT EXISTS seen (
    routine TEXT NOT NULL,
    integration TEXT NOT NULL,
    profile TEXT NOT NULL,
    trigger TEXT NOT NULL,
    item TEXT NOT NULL,
    seq INTEGER NOT NULL,
    PRIMARY KEY (routine, integration, profile, trigger, item)
);
CREATE INDEX IF NOT EXISTS seen_order ON seen (routine, integration, profile, trigger, seq);
CREATE TABLE IF NOT EXISTS state_snapshots (
    routine TEXT NOT NULL,
    integration TEXT NOT NULL,
    profile TEXT NOT NULL,
    trigger TEXT NOT NULL,
    item TEXT NOT NULL,
    fields TEXT NOT NULL,
    PRIMARY KEY (routine, integration, profile, trigger, item)
);
";
/// Columns a store from before is given as it is opened, each with what a
/// row there already has in it. `read_at`: when what it keeps was last read
/// again; `keep_days`, `purge`: how long that stays, as its integration's
/// retention says ([`TriggerHow`]); `page`: how many items its page last
/// listed ([`TriggerStore::page_was`]); `at`: when a thing was last read.
const ADDED: [(&str, &str, &str); 6] =
    [("triggers", "page", "INTEGER"), ("triggers", "read_at", "INTEGER"), ("triggers", "keep_days", "INTEGER"), ("triggers", "purge", "INTEGER NOT NULL DEFAULT 0"), ("seen", "at", "INTEGER NOT NULL DEFAULT 0"), ("state_snapshots", "at", "INTEGER NOT NULL DEFAULT 0")];
const DAY_MS: Millis = 24 * 60 * 60 * 1_000;
/// Said by a poll that ends once what its trigger kept was forgotten: nothing
/// of it is kept again.
const FORGOTTEN: &str = "what the trigger kept was forgotten as it polled: nothing of this poll is kept";
/// The tables that hold what a trigger keeps beside its own row.
const KEPT_TABLES: [&str; 2] = ["seen", "state_snapshots"];
/// The most things one poll for a change of state tells apart, so the most a
/// trigger keeps the last state of.
pub const TRIGGER_SNAPSHOTS_MAX: usize = 1_000;

// ------------------------------------------------------------------ state

/// Whose state it is: one routine's trigger on one profile.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TriggerKey {
    pub routine: String,
    pub integration: String,
    pub profile: String,
    pub trigger: String,
}

impl TriggerKey {
    pub fn of(routine: &str, run: &IntegrationTriggerRun) -> TriggerKey {
        TriggerKey { routine: routine.to_owned(), integration: run.integration_id.clone(), profile: run.profile_id.clone(), trigger: run.trigger_id.clone() }
    }
}

/// A trigger's state as it starts.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TriggerState {
    /// Where it stopped reading, when it has.
    pub cursor: Option<String>,
    /// Whether it has taken note of what was there once: a poll that has
    /// not yet passes nothing on.
    pub primed: bool,
}

/// Triggers' cursors and seen ids, durably: one SQLite file,
/// `0600`, written ahead (WAL).
pub struct TriggerStore {
    conn: Mutex<Connection>,
}

impl std::fmt::Debug for TriggerStore {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TriggerStore").finish_non_exhaustive()
    }
}

fn sql(err: rusqlite::Error) -> String {
    format!("the trigger's state could not be kept: {err}")
}

/// A file of the store, owner-only (`0600`; the owner-only access list on
/// Windows), never through a link.
fn private_file(path: &Path, create: bool) -> Result<(), String> {
    use pill_platform::storage::{OsStorage, PrivateStorage};
    let plain = |meta: &std::fs::Metadata| !meta.file_type().is_symlink() && meta.is_file();
    match std::fs::symlink_metadata(path) {
        Ok(meta) if !plain(&meta) => return Err("the trigger's state is not a plain file".into()),
        Ok(_) => {}
        Err(_) if create => match OsStorage.create_file_private(path) {
            Ok(_) => {}
            // Made meanwhile: a plain file is kept as found, as above.
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                if !std::fs::symlink_metadata(path).is_ok_and(|meta| plain(&meta)) {
                    return Err("the trigger's state is not a plain file".into());
                }
            }
            Err(err) => return Err(format!("the trigger's state could not be made: {err}")),
        },
        Err(_) => return Ok(()),
    }
    OsStorage.make_file_private(path).map_err(|err| format!("the trigger's state could not be kept private: {err}"))
}

/// Adds a column a store from before has not got. Another that opens the same
/// store may have just added it.
fn add_column(conn: &Connection, table: &str, column: &str, kind: &str) -> rusqlite::Result<()> {
    let there = || conn.query_row("SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2", params![table, column], |_| Ok(())).optional().map(|found| found.is_some());
    if there()? {
        return Ok(());
    }
    match conn.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {column} {kind}")) {
        Err(err) if !there()? => Err(err),
        _ => Ok(()),
    }
}

/// The files SQLite keeps beside the store at `path`, those there are: each
/// held to what the store is ([`private_file`]).
fn private_journals(path: &Path) -> Result<(), String> {
    for suffix in ["-journal", "-wal", "-shm"] {
        let mut journal = path.to_path_buf().into_os_string();
        journal.push(suffix);
        private_file(Path::new(&journal), false)?;
    }
    Ok(())
}

impl TriggerStore {
    /// `<data>/integration_triggers.db`.
    pub fn path(data: &Path) -> PathBuf {
        data.join(DB_FILE)
    }

    /// Opens (or makes) the store in a data folder: the file and its
    /// journals `0600`, never through a link.
    pub fn open(data: &Path) -> Result<TriggerStore, String> {
        std::fs::create_dir_all(data).map_err(|err| format!("the data folder could not be made: {err}"))?;
        let path = Self::path(data);
        private_file(&path, true)?;
        // Before SQLite opens them as well as after: a link planted where one
        // goes is refused, never followed.
        private_journals(&path)?;
        let conn = Connection::open(&path).map_err(sql)?;
        conn.busy_timeout(Duration::from_secs(5)).map_err(sql)?;
        let _: String = conn.query_row("PRAGMA journal_mode = WAL", [], |row| row.get(0)).map_err(sql)?;
        // Durable at each checkpoint, not each line: WAL keeps it whole
        // across a crash, and a stream's lines never wait on an
        // fsync each.
        conn.pragma_update(None, "synchronous", "NORMAL").map_err(sql)?;
        // What is forgotten is zeroed in the file's pages, never left readable
        // in its free space.
        conn.pragma_update(None, "secure_delete", "ON").map_err(sql)?;
        conn.execute_batch(SCHEMA).map_err(sql)?;
        for (table, column, kind) in ADDED {
            add_column(&conn, table, column, kind).map_err(sql)?;
        }
        private_journals(&path)?;
        Ok(TriggerStore { conn: Mutex::new(conn) })
    }

    fn conn(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// A trigger about to run: its state, started afresh when the reset
    /// mark (`epoch`) differs from the one kept or none is kept. What the
    /// routine kept for another trigger or profile is forgotten.
    pub fn start(&self, key: &TriggerKey, epoch: &str, now: Millis) -> Result<TriggerState, String> {
        let mut conn = self.conn();
        let tx = conn.transaction().map_err(sql)?;
        for table in ["triggers"].into_iter().chain(KEPT_TABLES) {
            tx.execute(
                &format!("DELETE FROM {table} WHERE routine = ?1 AND NOT (integration = ?2 AND profile = ?3 AND trigger = ?4)"),
                params![key.routine, key.integration, key.profile, key.trigger],
            )
            .map_err(sql)?;
        }
        let kept: Option<(String, Option<String>, bool)> = tx
            .query_row(
                "SELECT epoch, cursor, primed FROM triggers WHERE routine = ?1 AND integration = ?2 AND profile = ?3 AND trigger = ?4",
                params![key.routine, key.integration, key.profile, key.trigger],
                |row| Ok((row.get(0)?, row.get(1)?, row.get::<_, i64>(2)? != 0)),
            )
            .optional()
            .map_err(sql)?;
        let state = match kept {
            Some((kept_epoch, cursor, primed)) if kept_epoch == epoch => {
                tx.execute(
                    "UPDATE triggers SET updated_at = ?5 WHERE routine = ?1 AND integration = ?2 AND profile = ?3 AND trigger = ?4",
                    params![key.routine, key.integration, key.profile, key.trigger, now],
                )
                .map_err(sql)?;
                TriggerState { cursor, primed }
            }
            _ => {
                for table in KEPT_TABLES {
                    tx.execute(
                        &format!("DELETE FROM {table} WHERE routine = ?1 AND integration = ?2 AND profile = ?3 AND trigger = ?4"),
                        params![key.routine, key.integration, key.profile, key.trigger],
                    )
                    .map_err(sql)?;
                }
                tx.execute(
                    "INSERT OR REPLACE INTO triggers (routine, integration, profile, trigger, epoch, cursor, primed, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, NULL, 0, ?6)",
                    params![key.routine, key.integration, key.profile, key.trigger, epoch, now],
                )
                .map_err(sql)?;
                TriggerState::default()
            }
        };
        tx.commit().map_err(sql)?;
        Ok(state)
    }

    /// The mark what is kept for a trigger is under, if anything is.
    pub fn kept_epoch(&self, key: &TriggerKey) -> Result<Option<String>, String> {
        self.conn()
            .query_row(
                "SELECT epoch FROM triggers WHERE routine = ?1 AND integration = ?2 AND profile = ?3 AND trigger = ?4",
                params![key.routine, key.integration, key.profile, key.trigger],
                |row| row.get(0),
            )
            .optional()
            .map_err(sql)
    }

    /// All that is kept under `from` with the mark `from_epoch` becomes
    /// `to`'s, in place of whatever `to` had, under the mark `epoch`: whether
    /// there was any. Under another mark it reads something else, and stays.
    pub fn move_state(&self, from: &TriggerKey, from_epoch: &str, to: &TriggerKey, epoch: &str, now: Millis) -> Result<bool, String> {
        if from == to {
            return Ok(false);
        }
        let mut conn = self.conn();
        let tx = conn.transaction().map_err(sql)?;
        let kept: Option<String> = tx
            .query_row(
                "SELECT epoch FROM triggers WHERE routine = ?1 AND integration = ?2 AND profile = ?3 AND trigger = ?4",
                params![from.routine, from.integration, from.profile, from.trigger],
                |row| row.get(0),
            )
            .optional()
            .map_err(sql)?;
        if kept.as_deref() != Some(from_epoch) {
            return Ok(false);
        }
        for table in ["triggers"].into_iter().chain(KEPT_TABLES) {
            tx.execute(
                &format!("DELETE FROM {table} WHERE routine = ?1 AND integration = ?2 AND profile = ?3 AND trigger = ?4"),
                params![to.routine, to.integration, to.profile, to.trigger],
            )
            .map_err(sql)?;
            tx.execute(
                &format!("UPDATE {table} SET routine = ?5, integration = ?6, profile = ?7, trigger = ?8 WHERE routine = ?1 AND integration = ?2 AND profile = ?3 AND trigger = ?4"),
                params![from.routine, from.integration, from.profile, from.trigger, to.routine, to.integration, to.profile, to.trigger],
            )
            .map_err(sql)?;
        }
        tx.execute(
            "UPDATE triggers SET epoch = ?5, updated_at = ?6 WHERE routine = ?1 AND integration = ?2 AND profile = ?3 AND trigger = ?4",
            params![to.routine, to.integration, to.profile, to.trigger, epoch, now],
        )
        .map_err(sql)?;
        tx.commit().map_err(sql)?;
        Ok(true)
    }

    /// Whether an item was passed on (or noted) already.
    pub fn is_seen(&self, key: &TriggerKey, item: &str) -> Result<bool, String> {
        self.conn()
            .query_row(
                "SELECT 1 FROM seen WHERE routine = ?1 AND integration = ?2 AND profile = ?3 AND trigger = ?4 AND item = ?5",
                params![key.routine, key.integration, key.profile, key.trigger, item],
                |_| Ok(()),
            )
            .optional()
            .map(|found| found.is_some())
            .map_err(sql)
    }

    /// Whether an item with this id was passed on (or noted) already, under
    /// any of the other fields its `dedupe_key` joins to it.
    pub(crate) fn knows_id(&self, key: &TriggerKey, id: &str) -> Result<bool, String> {
        // The fields are joined with U+001F: every key of the id's is past
        // it, and before U+0020.
        let (from, to) = (format!("id:{id}\u{1f}"), format!("id:{id}\u{20}"));
        self.conn()
            .query_row(
                "SELECT 1 FROM seen WHERE routine = ?1 AND integration = ?2 AND profile = ?3 AND trigger = ?4 AND item >= ?5 AND item < ?6 LIMIT 1",
                params![key.routine, key.integration, key.profile, key.trigger, from, to],
                |_| Ok(()),
            )
            .optional()
            .map(|found| found.is_some())
            .map_err(sql)
    }

    /// How many items its page listed as it was last read, where that is kept
    /// ([`TriggerStore::note_page`]).
    pub(crate) fn page_was(&self, key: &TriggerKey) -> Result<Option<usize>, String> {
        self.conn()
            .query_row(
                "SELECT page FROM triggers WHERE routine = ?1 AND integration = ?2 AND profile = ?3 AND trigger = ?4",
                params![key.routine, key.integration, key.profile, key.trigger],
                |row| row.get::<_, Option<i64>>(0),
            )
            .optional()
            .map(|page| page.flatten().and_then(|items| usize::try_from(items).ok()))
            .map_err(sql)
    }

    /// How many items its page lists now, once what it read is kept.
    pub(crate) fn note_page(&self, key: &TriggerKey, items: usize) -> Result<(), String> {
        self.conn()
            .execute(
                "UPDATE triggers SET page = ?5 WHERE routine = ?1 AND integration = ?2 AND profile = ?3 AND trigger = ?4",
                params![key.routine, key.integration, key.profile, key.trigger, i64::try_from(items).unwrap_or(i64::MAX)],
            )
            .map(|_| ())
            .map_err(sql)
    }

    /// What a run read, kept in one transaction before any of it is passed
    /// on: the cursor it moved to (none: where it was), the items it saw
    /// (each at most [`TRIGGER_KEY_MAX`] bytes), and whether it has caught
    /// up (`primed`; once it has, it stays so until a reset). Past
    /// [`TRIGGER_SEEN_MAX`] items the oldest are forgotten. A trigger whose
    /// state was forgotten since it started ([`TriggerStore::start`]) keeps
    /// nothing: a poll that ends late leaves nothing behind.
    pub fn record(&self, key: &TriggerKey, cursor: Option<&str>, items: &[String], primed: bool, now: Millis) -> Result<(), String> {
        let mut conn = self.conn();
        let tx = conn.transaction().map_err(sql)?;
        let changed = tx
            .execute(
                "UPDATE triggers SET cursor = COALESCE(?5, cursor), primed = MAX(primed, ?7), updated_at = ?6 WHERE routine = ?1 AND integration = ?2 AND profile = ?3 AND trigger = ?4",
                params![key.routine, key.integration, key.profile, key.trigger, cursor, now, i64::from(primed)],
            )
            .map_err(sql)?;
        if changed == 0 {
            return Err(FORGOTTEN.into());
        }
        let mut seq: i64 = tx
            .query_row(
                "SELECT COALESCE(MAX(seq), 0) FROM seen WHERE routine = ?1 AND integration = ?2 AND profile = ?3 AND trigger = ?4",
                params![key.routine, key.integration, key.profile, key.trigger],
                |row| row.get(0),
            )
            .map_err(sql)?;
        for item in items.iter().filter(|item| !item.is_empty() && item.len() <= TRIGGER_KEY_MAX) {
            seq += 1;
            tx.execute(
                "INSERT OR IGNORE INTO seen (routine, integration, profile, trigger, item, seq, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![key.routine, key.integration, key.profile, key.trigger, item, seq, now],
            )
            .map_err(sql)?;
        }
        tx.execute(
            "DELETE FROM seen WHERE routine = ?1 AND integration = ?2 AND profile = ?3 AND trigger = ?4 AND seq <= (
                SELECT seq FROM seen WHERE routine = ?1 AND integration = ?2 AND profile = ?3 AND trigger = ?4 ORDER BY seq DESC LIMIT 1 OFFSET ?5)",
            params![key.routine, key.integration, key.profile, key.trigger, TRIGGER_SEEN_MAX as i64],
        )
        .map_err(sql)?;
        tx.commit().map_err(sql)
    }

    /// How many items are kept as seen for a trigger.
    pub fn seen_count(&self, key: &TriggerKey) -> Result<usize, String> {
        self.conn()
            .query_row(
                "SELECT COUNT(*) FROM seen WHERE routine = ?1 AND integration = ?2 AND profile = ?3 AND trigger = ?4",
                params![key.routine, key.integration, key.profile, key.trigger],
                |row| row.get::<_, i64>(0),
            )
            .map(|n| usize::try_from(n).unwrap_or(0))
            .map_err(sql)
    }

    /// The watched fields of each thing a poll for a change of state read
    /// last, by its key.
    pub fn snapshots(&self, key: &TriggerKey) -> Result<BTreeMap<String, WatchedFields>, String> {
        let conn = self.conn();
        let mut read = conn.prepare("SELECT item, fields FROM state_snapshots WHERE routine = ?1 AND integration = ?2 AND profile = ?3 AND trigger = ?4").map_err(sql)?;
        let rows = read
            .query_map(params![key.routine, key.integration, key.profile, key.trigger], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
            .map_err(sql)?;
        rows.map(|row| {
            let (item, fields) = row.map_err(sql)?;
            let fields = serde_json::from_str(&fields).map_err(|err| format!("the state read last could not be read back: {err}"))?;
            Ok((item, fields))
        })
        .collect()
    }

    /// What a poll for a change of state read, kept in one transaction
    /// before any of it is passed on: the fields of each thing that is new
    /// or changed, those no longer there forgotten, and that the first poll
    /// is behind it.
    pub fn record_snapshots(&self, key: &TriggerKey, changed: &[(String, &WatchedFields)], gone: &[String], now: Millis) -> Result<(), String> {
        let mut conn = self.conn();
        let tx = conn.transaction().map_err(sql)?;
        let changed_row = tx.execute(
            "UPDATE triggers SET primed = 1, updated_at = ?5 WHERE routine = ?1 AND integration = ?2 AND profile = ?3 AND trigger = ?4",
            params![key.routine, key.integration, key.profile, key.trigger, now],
        )
        .map_err(sql)?;
        if changed_row == 0 {
            return Err(FORGOTTEN.into());
        }
        for item in gone {
            tx.execute(
                "DELETE FROM state_snapshots WHERE routine = ?1 AND integration = ?2 AND profile = ?3 AND trigger = ?4 AND item = ?5",
                params![key.routine, key.integration, key.profile, key.trigger, item],
            )
            .map_err(sql)?;
        }
        for (item, fields) in changed {
            let fields = serde_json::to_string(fields).map_err(|err| format!("the state could not be written: {err}"))?;
            tx.execute(
                "INSERT OR REPLACE INTO state_snapshots (routine, integration, profile, trigger, item, fields, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![key.routine, key.integration, key.profile, key.trigger, item, fields, now],
            )
            .map_err(sql)?;
        }
        tx.commit().map_err(sql)
    }

    /// The keys of the things whose state is kept, the one longest unchanged
    /// first.
    pub fn snapshots_by_age(&self, key: &TriggerKey) -> Result<Vec<String>, String> {
        let conn = self.conn();
        let mut read = conn.prepare("SELECT item FROM state_snapshots WHERE routine = ?1 AND integration = ?2 AND profile = ?3 AND trigger = ?4 ORDER BY rowid").map_err(sql)?;
        let rows = read.query_map(params![key.routine, key.integration, key.profile, key.trigger], |row| row.get(0)).map_err(sql)?;
        rows.map(|row| row.map_err(sql)).collect()
    }

    /// Holds what is kept for a trigger to its integration's retention
    /// (`how`), from its start and before each poll: what was not read again
    /// within [`TriggerHow::keep_days`] goes. Whether all of it did, and the
    /// trigger starts afresh ([`TriggerStore::start`], again).
    ///
    /// When what is kept was last read is known only while it is so held.
    /// Held from now on (an update gave its manifest a `retention`), what is
    /// there counts from now: dropped for having no such time, all of it
    /// would be passed on again as new. Held no more, nothing is left to have
    /// it forgotten later ([`TriggerStore::forget_stale`]).
    pub fn hold(&self, key: &TriggerKey, how: &TriggerHow, now: Millis) -> Result<bool, String> {
        let mut conn = self.conn();
        let tx = conn.transaction().map_err(sql)?;
        let own = params![key.routine, key.integration, key.profile, key.trigger];
        let was: Option<(Option<u32>, bool)> = tx
            .query_row("SELECT keep_days, purge FROM triggers WHERE routine = ?1 AND integration = ?2 AND profile = ?3 AND trigger = ?4", own, |row| Ok((row.get(0)?, row.get::<_, i64>(1)? != 0)))
            .optional()
            .map_err(sql)?;
        let Some((kept_for, purges)) = was else { return Ok(false) };
        if !how.is_bound() && kept_for.is_none() && !purges {
            return Ok(false);
        }
        let begins = how.keep_days.is_some() && kept_for.is_none();
        let from = how.is_bound().then_some(now);
        tx.execute(
            "UPDATE triggers SET keep_days = ?5, purge = ?6, read_at = CASE WHEN ?8 THEN COALESCE(read_at, ?7) ELSE ?7 END WHERE routine = ?1 AND integration = ?2 AND profile = ?3 AND trigger = ?4",
            params![key.routine, key.integration, key.profile, key.trigger, how.keep_days, i64::from(how.purge_on_disconnect), from, from.is_some() && !begins],
        )
        .map_err(sql)?;
        let mut stale = false;
        if let Some(days) = how.keep_days {
            let before = now - Millis::from(days) * DAY_MS;
            if begins {
                for table in KEPT_TABLES {
                    tx.execute(&format!("UPDATE {table} SET at = ?5 WHERE routine = ?1 AND integration = ?2 AND profile = ?3 AND trigger = ?4"), params![key.routine, key.integration, key.profile, key.trigger, now]).map_err(sql)?;
                }
            }
            stale = tx.execute("DELETE FROM triggers WHERE routine = ?1 AND integration = ?2 AND profile = ?3 AND trigger = ?4 AND read_at < ?5", params![key.routine, key.integration, key.profile, key.trigger, before]).map_err(sql)? > 0;
            for table in KEPT_TABLES {
                if stale {
                    tx.execute(&format!("DELETE FROM {table} WHERE routine = ?1 AND integration = ?2 AND profile = ?3 AND trigger = ?4"), own).map_err(sql)?;
                } else {
                    tx.execute(&format!("DELETE FROM {table} WHERE routine = ?1 AND integration = ?2 AND profile = ?3 AND trigger = ?4 AND at < ?5"), params![key.routine, key.integration, key.profile, key.trigger, before]).map_err(sql)?;
                }
            }
        }
        tx.commit().map_err(sql)?;
        Ok(stale)
    }

    /// A trigger held to a retention ([`TriggerStore::hold`]) read these again
    /// just now, in `table`'s own keys.
    pub(crate) fn read_again(&self, key: &TriggerKey, table: Kept, items: &[&str], now: Millis) -> Result<(), String> {
        let mut conn = self.conn();
        let tx = conn.transaction().map_err(sql)?;
        tx.execute("UPDATE triggers SET read_at = ?5 WHERE routine = ?1 AND integration = ?2 AND profile = ?3 AND trigger = ?4", params![key.routine, key.integration, key.profile, key.trigger, now]).map_err(sql)?;
        {
            let mut again = tx.prepare(&format!("UPDATE {} SET at = ?6 WHERE routine = ?1 AND integration = ?2 AND profile = ?3 AND trigger = ?4 AND item = ?5", table.name())).map_err(sql)?;
            for item in items {
                again.execute(params![key.routine, key.integration, key.profile, key.trigger, item, now]).map_err(sql)?;
            }
        }
        tx.commit().map_err(sql)
    }

    /// What an integration's triggers keep on a profile (by any of the names
    /// in `profiles`; none, every profile) that was let go, whosever they
    /// are: how many there were. Asked only for an integration whose retention
    /// says it goes then, so one kept from before a trigger was held to that
    /// ([`TriggerStore::hold`]), and stopped since, goes too.
    pub fn purge_profile(&self, integration: &str, profiles: &[String]) -> Result<u32, String> {
        let mut conn = self.conn();
        let tx = conn.transaction().map_err(sql)?;
        let mut removed = 0;
        if profiles.is_empty() {
            removed += tx.execute("DELETE FROM triggers WHERE integration = ?1 COLLATE NOCASE", params![integration]).map_err(sql)?;
        }
        for profile in profiles {
            removed += tx.execute("DELETE FROM triggers WHERE integration = ?1 COLLATE NOCASE AND profile = ?2 COLLATE NOCASE", params![integration, profile]).map_err(sql)?;
        }
        drop_orphans(&tx)?;
        tx.commit().map_err(sql)?;
        Ok(u32::try_from(removed).unwrap_or(u32::MAX))
    }

    /// Everything kept for a routine, gone (it was removed): how many of
    /// its triggers' states there were.
    pub fn clear_routine(&self, routine: &str) -> Result<u32, String> {
        let mut conn = self.conn();
        let tx = conn.transaction().map_err(sql)?;
        let removed = tx.execute("DELETE FROM triggers WHERE routine = ?1", params![routine]).map_err(sql)?;
        for table in KEPT_TABLES {
            tx.execute(&format!("DELETE FROM {table} WHERE routine = ?1"), params![routine]).map_err(sql)?;
        }
        tx.commit().map_err(sql)?;
        Ok(u32::try_from(removed).unwrap_or(u32::MAX))
    }

    /// States unused since before `now - STATE_UNUSED_MS`, gone: as the store
    /// is opened, when nothing runs yet. Those past their integration's
    /// retention go with them ([`TriggerStore::forget_stale`]).
    pub fn prune_unused(&self, now: Millis) -> Result<u32, String> {
        self.forget_stale(now)?;
        let mut conn = self.conn();
        let tx = conn.transaction().map_err(sql)?;
        let removed = tx.execute("DELETE FROM triggers WHERE updated_at < ?1", params![now - STATE_UNUSED_MS]).map_err(sql)?;
        drop_orphans(&tx)?;
        tx.commit().map_err(sql)?;
        Ok(u32::try_from(removed).unwrap_or(u32::MAX))
    }

    /// What was not read again within what its integration's retention gives it
    /// ([`TriggerHow::keep_days`]), forgotten: of how many triggers. Asked
    /// every so often, for one that was stopped is held to it by nothing else.
    /// The trigger's own row stays, with nothing of what it read, so one that
    /// runs all the while (a stream long quiet) goes on.
    pub fn forget_stale(&self, now: Millis) -> Result<u32, String> {
        let mut conn = self.conn();
        let tx = conn.transaction().map_err(sql)?;
        const STALE: &str = "t.keep_days IS NOT NULL AND t.read_at < ?1 - t.keep_days * ?2";
        for table in KEPT_TABLES {
            tx.execute(
                &format!("DELETE FROM {table} WHERE EXISTS (SELECT 1 FROM triggers t WHERE t.routine = {table}.routine AND t.integration = {table}.integration AND t.profile = {table}.profile AND t.trigger = {table}.trigger AND {STALE})"),
                params![now, DAY_MS],
            )
            .map_err(sql)?;
        }
        let stale = tx.execute(&format!("UPDATE triggers AS t SET cursor = NULL, primed = 0, read_at = NULL WHERE {STALE}"), params![now, DAY_MS]).map_err(sql)?;
        tx.commit().map_err(sql)?;
        Ok(u32::try_from(stale).unwrap_or(u32::MAX))
    }
}

/// A table of what a trigger keeps, by its key.
#[derive(Clone, Copy, Debug)]
pub(crate) enum Kept {
    Seen,
    States,
}

impl Kept {
    fn name(self) -> &'static str {
        match self {
            Kept::Seen => "seen",
            Kept::States => "state_snapshots",
        }
    }
}

/// What was kept for triggers no longer there, gone with them.
fn drop_orphans(tx: &rusqlite::Transaction<'_>) -> Result<(), String> {
    for table in KEPT_TABLES {
        tx.execute(
            &format!("DELETE FROM {table} WHERE NOT EXISTS (SELECT 1 FROM triggers t WHERE t.routine = {table}.routine AND t.integration = {table}.integration AND t.profile = {table}.profile AND t.trigger = {table}.trigger)"),
            [],
        )
        .map_err(sql)?;
    }
    Ok(())
}
