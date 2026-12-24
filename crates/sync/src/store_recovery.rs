//! A damaged `docs.sqlite3`: found at open, moved aside, rebuilt.
//!
//! The store holds warm copies of docs (the rooms are authoritative), the
//! command ledger, and outboxes. A Cloud machine's disk is snapshotted and
//! restored by its provider, and on staging one came back with pages from two
//! moments ("2nd reference to page"): every read of the chat failed, and the
//! message sent to it waited for good while the machine read "ready".
//!
//! So every open checks the file first (`PRAGMA quick_check`, cheap at the sizes
//! a store has). A file that fails is renamed aside, kept for diagnosis, a fresh
//! store is made, and every row that can still be read is copied over. What
//! isn't readable comes back from the rooms. A store that errored as corrupt
//! while running leaves a marker, so the next open looks harder
//! (`integrity_check`) even if the quick check passes.
//!
//! A store past [`CHECK_MAX_BYTES`] is not checked at open: boot would wait
//! on reading all of it. It is checked later instead, off the boot path
//! ([`deferred_check`], from [`crate::DocsStore::reclaim_free_space`]), at
//! most once a [`DEFERRED_CHECK_EVERY`], on a read-only connection of its
//! own that holds up no write. A failure there asks the next open for the
//! full check and a rebuild, as one found while running does; and what the
//! store holds is said table by table, so a store that keeps growing says
//! why.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use rusqlite::types::Value;
use rusqlite::{Connection, OpenFlags};

/// Corrupt copies kept beside the store, newest first; older ones go.
const KEEP_CORRUPT: usize = 3;
/// Past this size the open check is skipped unless a marker asks for it: a
/// quick check reads the whole file, and boot waits on it.
const CHECK_MAX_BYTES: u64 = 1024 * 1024 * 1024;

/// How often a store too large to check at open is checked later.
const DEFERRED_CHECK_EVERY: std::time::Duration = std::time::Duration::from_secs(24 * 3600);

/// A store error said the database is corrupt, in this process.
static CORRUPTION_SEEN: AtomicBool = AtomicBool::new(false);

/// Whether a store operation has reported corruption since this process
/// started. The engine restarts (Cloud) or recovers on its next start.
pub fn corruption_seen() -> bool {
    CORRUPTION_SEEN.load(Ordering::SeqCst)
}

/// Note an error, flagging it when it says the file is damaged.
pub(crate) fn note_error(err: &rusqlite::Error) {
    if is_corruption(err) && !CORRUPTION_SEEN.swap(true, Ordering::SeqCst) {
        tracing::error!(%err, "docs store: the database reports corruption");
    }
}

pub(crate) fn is_corruption(err: &rusqlite::Error) -> bool {
    matches!(
        err.sqlite_error_code(),
        Some(rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase)
    )
}

/// The file beside the store that asks the next open for a full check.
pub fn marker_path(store: &Path) -> PathBuf {
    let mut name = store.as_os_str().to_owned();
    name.push(".check");
    name.into()
}

/// Ask the next open of the store at `store` for a full integrity check.
pub fn request_check(store: &Path) {
    let _ = std::fs::write(marker_path(store), b"corruption reported while running\n");
}

/// What an open found and did about a damaged store.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Recovery {
    /// What the check said.
    pub reason: String,
    /// Where the damaged file was kept.
    pub kept_at: PathBuf,
    /// Rows copied into the fresh store.
    pub salvaged_rows: usize,
    /// Tables some of whose rows couldn't be read.
    pub damaged_tables: Vec<String>,
}

/// `Some(reason)` when the store at `path` must not be used.
pub(crate) fn damage(path: &Path) -> Option<String> {
    let marker = marker_path(path);
    let asked = marker.exists();
    let size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    if !asked && size > CHECK_MAX_BYTES {
        tracing::info!(size, "docs store: too large to check at open; skipped");
        return None;
    }
    let verdict = (|| -> Result<Option<String>, rusqlite::Error> {
        let conn = Connection::open(path)?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        let pragma = if asked { "PRAGMA integrity_check(20)" } else { "PRAGMA quick_check(20)" };
        let mut stmt = conn.prepare(pragma)?;
        let lines: Vec<String> = stmt
            .query_map([], |row| row.get::<_, String>(0))?
            .collect::<Result<_, _>>()?;
        Ok((lines != ["ok"]).then(|| lines.join("; ")))
    })();
    let found = match verdict {
        Ok(found) => found,
        Err(err) if is_corruption(&err) => Some(err.to_string()),
        // Busy, or a lock someone holds: not damage, and not ours to judge.
        Err(err) => {
            tracing::warn!(%err, "docs store: couldn't check the database at open");
            None
        }
    };
    if found.is_none() && asked {
        let _ = std::fs::remove_file(&marker);
    }
    found
}

/// The file beside the store whose time says when a store too large to
/// check at open was last checked whole ([`deferred_check`]).
pub fn checked_path(store: &Path) -> PathBuf {
    let mut name = store.as_os_str().to_owned();
    name.push(".checked");
    name.into()
}

/// What [`deferred_check`] found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DeferredCheck {
    /// Small enough that its open checked it, or checked within
    /// [`DEFERRED_CHECK_EVERY`].
    NotDue,
    /// Checked now, and sound.
    Sound,
    /// Checked now, and damaged: the next open checks it in full and
    /// rebuilds it.
    Damaged(String),
    /// Could not be checked now (busy, unreadable): tried again next time.
    Unchecked(String),
}

/// Rows and bytes a table of the store holds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TableSize {
    pub table: &'static str,
    pub rows: u64,
    pub bytes: u64,
}

/// How a column of [`BULK`] is measured: a BLOB by its length, a TEXT by
/// its UTF-8 bytes (`length` of a TEXT counts characters).
#[derive(Clone, Copy)]
enum Kind {
    Blob,
    Text,
}

/// The tables whose rows carry a store's bulk, the column that does, and
/// how it is measured.
const BULK: [(&str, &str, Kind); 7] = [
    ("snapshots", "bytes", Kind::Blob),
    ("snapshot_deltas", "bytes", Kind::Blob),
    ("row_deltas", "bytes", Kind::Blob),
    ("chat_outbox", "bytes", Kind::Blob),
    ("chat_inbox", "bytes", Kind::Blob),
    ("held_sends", "payload", Kind::Text),
    ("processed_commands", "command_id", Kind::Text),
];

/// Rows and bytes of each table in [`BULK`] the store has. A BLOB
/// column's `length` is read from its record's header, its overflow pages
/// never read; a TEXT column is measured in UTF-8 bytes
/// (`length(CAST(.. AS BLOB))`), which reads each value. A table the store
/// does not have is left out.
pub fn table_sizes(conn: &Connection) -> Vec<TableSize> {
    BULK.iter()
        .filter_map(|&(table, column, kind)| {
            let measure = match kind {
                Kind::Blob => format!("length(\"{column}\")"),
                Kind::Text => format!("length(CAST(\"{column}\" AS BLOB))"),
            };
            conn.query_row(
                &format!("SELECT count(*), COALESCE(sum({measure}), 0) FROM \"{table}\""),
                [],
                |row| {
                    Ok(TableSize {
                        table,
                        rows: row.get::<_, i64>(0)?.max(0) as u64,
                        bytes: row.get::<_, i64>(1)?.max(0) as u64,
                    })
                },
            )
            .ok()
        })
        .collect()
}

/// The store's file by pages: how large each is, how many it has, and how
/// many of them are free (on its freelist, held but holding nothing).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PageStats {
    pub page_size: u64,
    pub page_count: u64,
    pub freelist_count: u64,
}

impl PageStats {
    /// Bytes of the main file its pages take.
    pub fn total_bytes(&self) -> u64 {
        self.page_size.saturating_mul(self.page_count)
    }

    /// Bytes of those pages that are free.
    pub fn freelist_bytes(&self) -> u64 {
        self.page_size.saturating_mul(self.freelist_count)
    }
}

/// [`PageStats`] of the store open on `conn`, from its header: none read
/// past it. None where it cannot be read.
pub fn page_stats(conn: &Connection) -> Option<PageStats> {
    let pragma = |name: &str| -> Option<u64> {
        conn.pragma_query_value(None, name, |row| row.get::<_, i64>(0))
            .ok()
            .map(|value| value.max(0) as u64)
    };
    Some(PageStats {
        page_size: pragma("page_size")?,
        page_count: pragma("page_count")?,
        freelist_count: pragma("freelist_count")?,
    })
}

/// Bytes of the pages each table and index of the store takes, largest
/// first (`dbstat`): what the bulk columns of [`table_sizes`] leave out
/// (indexes, the rest of each row, pages part empty). Reads every page.
/// An error where SQLite was built without `dbstat`
/// ([`dbstat_unavailable`]), or reading the pages fails.
pub fn btree_sizes(conn: &Connection) -> rusqlite::Result<Vec<(String, u64)>> {
    let mut stmt =
        conn.prepare("SELECT name, SUM(pgsize) FROM dbstat GROUP BY name ORDER BY 2 DESC, 1")?;
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, i64>(1)?.max(0) as u64,
        ))
    })?;
    rows.collect()
}

/// Whether `err` from [`btree_sizes`] is only SQLite built without
/// `dbstat`, not a read that failed (I/O, temp space, a damaged page).
pub fn dbstat_unavailable(err: &rusqlite::Error) -> bool {
    matches!(err, rusqlite::Error::SqliteFailure(_, Some(msg)) if msg == "no such table: dbstat")
}

/// What the store open on `conn` holds, said: its pages (and those free),
/// its bulk by table ([`table_sizes`]), and, where SQLite has `dbstat`,
/// the bytes of every table and index ([`btree_sizes`]).
fn say_what_it_holds(conn: &Connection, size: u64, wal: u64) {
    let tables = table_sizes(conn);
    let said: Vec<String> = tables
        .iter()
        .map(|t| format!("{}={}rows/{}B", t.table, t.rows, t.bytes))
        .collect();
    let pages = page_stats(conn);
    tracing::info!(
        size,
        wal_bytes = wal,
        page_size = pages.map(|p| p.page_size),
        page_count = pages.map(|p| p.page_count),
        freelist_count = pages.map(|p| p.freelist_count),
        total_bytes = pages.map(|p| p.total_bytes()),
        freelist_bytes = pages.map(|p| p.freelist_bytes()),
        tables = %said.join(" "),
        "docs store: what the file holds"
    );
    match btree_sizes(conn) {
        Ok(btrees) => {
            let said: Vec<String> = btrees
                .iter()
                .map(|(name, bytes)| format!("{name}={bytes}B"))
                .collect();
            tracing::info!(size, btrees = %said.join(" "), "docs store: bytes by table and index");
        }
        Err(err) if dbstat_unavailable(&err) => {
            tracing::debug!("docs store: no dbstat; bytes by table and index not said")
        }
        Err(err) => tracing::warn!(
            size,
            error = %err,
            "docs store: bytes by table and index not read"
        ),
    }
}

/// For a store at `path` past [`CHECK_MAX_BYTES`], not checked within
/// [`DEFERRED_CHECK_EVERY`] of `now`: what it holds, said, then a quick
/// check on a read-only connection of its own. Sound: noted beside it
/// ([`checked_path`]). Damaged: the next open is asked for the full check
/// and a rebuild ([`request_check`]), and the process is told
/// ([`corruption_seen`]), as by an error while running. Blocking, and
/// reads the whole file: never on a boot path.
pub fn deferred_check(path: &Path, now: std::time::SystemTime) -> DeferredCheck {
    deferred_check_past(path, now, CHECK_MAX_BYTES)
}

/// [`deferred_check`] of a store past `past` bytes.
fn deferred_check_past(path: &Path, now: std::time::SystemTime, past: u64) -> DeferredCheck {
    let size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    if size <= past {
        return DeferredCheck::NotDue;
    }
    let stamp = checked_path(path);
    let lately = std::fs::metadata(&stamp)
        .and_then(|m| m.modified())
        .is_ok_and(|at| {
            now.duration_since(at)
                .is_ok_and(|ago| ago < DEFERRED_CHECK_EVERY)
        });
    if lately {
        return DeferredCheck::NotDue;
    }
    let wal = std::fs::metadata(with_suffix(path, "-wal"))
        .map(|m| m.len())
        .unwrap_or(0);
    let verdict = (|| -> Result<Option<String>, rusqlite::Error> {
        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        say_what_it_holds(&conn, size, wal);
        let started = std::time::Instant::now();
        let mut stmt = conn.prepare("PRAGMA quick_check(20)")?;
        let lines: Vec<String> = stmt
            .query_map([], |row| row.get::<_, String>(0))?
            .collect::<Result<_, _>>()?;
        tracing::info!(
            size,
            elapsed_ms = started.elapsed().as_millis() as u64,
            "docs store: checked after open"
        );
        Ok((lines != ["ok"]).then(|| lines.join("; ")))
    })();
    match verdict {
        Ok(None) => {
            let _ = std::fs::write(&stamp, b"quick_check ok\n");
            DeferredCheck::Sound
        }
        Ok(Some(reason)) => damaged_after_open(path, reason),
        Err(err) if is_corruption(&err) => damaged_after_open(path, err.to_string()),
        Err(err) => {
            tracing::warn!(%err, size, "docs store: couldn't check the database after open; tried again later");
            DeferredCheck::Unchecked(err.to_string())
        }
    }
}

fn damaged_after_open(path: &Path, reason: String) -> DeferredCheck {
    tracing::error!(%reason, path = %path.display(), "docs store: damaged, found after open; it's checked in full and rebuilt on the next start");
    request_check(path);
    CORRUPTION_SEEN.store(true, Ordering::SeqCst);
    DeferredCheck::Damaged(reason)
}

/// Rename the store and its WAL and shared-memory files aside, as a pair SQLite
/// can still open: `docs-corrupt-<millis>.sqlite3` (`-wal`, `-shm`).
pub(crate) fn quarantine(path: &Path) -> std::io::Result<PathBuf> {
    let dir = path.parent().unwrap_or_else(|| Path::new("."));
    let stamp = crate::store::now_millis();
    let kept = dir.join(format!("docs-corrupt-{stamp}.sqlite3"));
    for suffix in ["-wal", "-shm", ""] {
        let from = with_suffix(path, suffix);
        if from.exists() {
            std::fs::rename(&from, with_suffix(&kept, suffix))?;
        }
    }
    let _ = std::fs::remove_file(marker_path(path));
    prune_corrupt(dir);
    Ok(kept)
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    name.into()
}

/// Keep the newest few corrupt copies: one is for diagnosis, a pile is a disk.
fn prune_corrupt(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut kept: Vec<(u64, String)> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            let stamp = name.strip_prefix("docs-corrupt-")?.strip_suffix(".sqlite3")?;
            Some((stamp.parse().ok()?, name))
        })
        .collect();
    kept.sort_by_key(|kept| std::cmp::Reverse(kept.0));
    for (_, name) in kept.into_iter().skip(KEEP_CORRUPT) {
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(dir.join(format!("{name}{suffix}")));
        }
    }
}

/// Copy every readable row of every table the fresh store also has. A table is
/// read forwards until a damaged page stops it, then backwards from the end, so
/// rows on both sides of the damage are kept. Rows already copied are skipped.
pub(crate) fn salvage(from: &Path, into: &Connection) -> (usize, Vec<String>) {
    let Ok(old) = Connection::open_with_flags(from, OpenFlags::SQLITE_OPEN_READ_ONLY) else {
        return (0, vec!["(unreadable)".into()]);
    };
    let tables: Vec<String> = match old
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        .and_then(|mut s| s.query_map([], |r| r.get::<_, String>(0))?.collect())
    {
        Ok(tables) => tables,
        Err(_) => return (0, vec!["(schema)".into()]),
    };
    let mut copied = 0;
    let mut damaged = Vec::new();
    for table in tables {
        // Bookkeeping the fresh store already has, freshly made.
        if table == "schema_migrations" {
            continue;
        }
        let columns = shared_columns(&old, into, &table);
        if columns.is_empty() {
            continue;
        }
        let list = columns.iter().map(|c| format!("\"{c}\"")).collect::<Vec<_>>().join(",");
        let marks = vec!["?"; columns.len()].join(",");
        let insert = format!("INSERT OR IGNORE INTO main.\"{table}\" ({list}) VALUES ({marks})");
        let mut whole = true;
        for order in ["ASC", "DESC"] {
            let select = format!("SELECT {list} FROM \"{table}\" ORDER BY rowid {order}");
            let (n, complete) = copy_rows(&old, into, &select, &insert, columns.len());
            copied += n;
            if complete {
                break;
            }
            whole = false;
        }
        if !whole {
            damaged.push(table);
        }
    }
    (copied, damaged)
}

fn shared_columns(old: &Connection, new: &Connection, table: &str) -> Vec<String> {
    let names = |conn: &Connection, schema: &str| -> Vec<String> {
        conn.prepare(&format!("PRAGMA {schema}.table_info(\"{table}\")"))
            .and_then(|mut s| s.query_map([], |r| r.get::<_, String>(1))?.collect())
            .unwrap_or_default()
    };
    let fresh = names(new, "main");
    names(old, "main").into_iter().filter(|c| fresh.contains(c)).collect()
}

/// Rows copied, and whether the read reached the end.
fn copy_rows(old: &Connection, new: &Connection, select: &str, insert: &str, width: usize) -> (usize, bool) {
    let Ok(mut read) = old.prepare(select) else {
        return (0, false);
    };
    let Ok(mut write) = new.prepare(insert) else {
        return (0, false);
    };
    let Ok(mut rows) = read.query([]) else {
        return (0, false);
    };
    let mut copied = 0;
    loop {
        match rows.next() {
            Ok(Some(row)) => {
                let values: Result<Vec<Value>, _> = (0..width).map(|i| row.get::<_, Value>(i)).collect();
                let Ok(values) = values else { return (copied, false) };
                if write.execute(rusqlite::params_from_iter(values)).is_ok_and(|n| n > 0) {
                    copied += 1;
                }
            }
            Ok(None) => return (copied, true),
            Err(_) => return (copied, false),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, SystemTime};

    /// A store's file of a few chats and outbox rows, everything in its
    /// main file.
    fn store(dir: &Path) -> PathBuf {
        let store = crate::DocsStore::open(dir).unwrap();
        for i in 0..5 {
            store.save_snapshot(&format!("chat-{i}"), &[i as u8; 3000]).unwrap();
            store.mark_processed(&format!("cmd-{i}")).unwrap();
        }
        for i in 0..400 {
            store.enqueue_chat_update("filler", &format!("batch-{i}"), &[7u8; 900]).unwrap();
        }
        store.flush_for_sleep();
        dir.join("docs.sqlite3")
    }

    #[test]
    fn what_a_store_holds_is_counted_by_table_without_reading_blobs() {
        let dir = tempfile::tempdir().unwrap();
        let path = store(dir.path());
        let conn = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let sizes = table_sizes(&conn);
        let of = |table: &str| sizes.iter().find(|size| size.table == table).cloned().unwrap();
        assert_eq!(of("snapshots"), TableSize { table: "snapshots", rows: 5, bytes: 15_000 });
        assert_eq!(of("chat_outbox"), TableSize { table: "chat_outbox", rows: 400, bytes: 360_000 });
        assert_eq!(of("processed_commands").rows, 5);
        assert_eq!(of("snapshot_deltas").rows, 0);
    }

    #[test]
    fn text_columns_are_measured_in_utf8_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let store = crate::DocsStore::open(dir.path()).unwrap();
        // Three characters, nine bytes; and five of one byte each.
        store.mark_processed("日本語").unwrap();
        store.mark_processed("cmd-1").unwrap();
        store.flush_for_sleep();
        let conn = Connection::open_with_flags(dir.path().join("docs.sqlite3"), OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let sizes = table_sizes(&conn);
        let of = |table: &str| sizes.iter().find(|size| size.table == table).cloned().unwrap();
        assert_eq!(of("processed_commands"), TableSize { table: "processed_commands", rows: 2, bytes: 14 });
    }

    #[test]
    fn a_store_says_its_pages_and_those_free() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("plain.sqlite3");
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "PRAGMA auto_vacuum = NONE; PRAGMA journal_mode = DELETE;
             CREATE TABLE bulk (id INTEGER PRIMARY KEY, bytes BLOB);
             CREATE INDEX bulk_by_bytes ON bulk (length(bytes));",
        )
        .unwrap();
        for i in 0..64 {
            conn.execute("INSERT INTO bulk (id, bytes) VALUES (?1, zeroblob(8000))", [i]).unwrap();
        }
        let full = page_stats(&conn).unwrap();
        assert_eq!(full.freelist_count, 0, "{full:?}");
        assert_eq!(full.total_bytes(), std::fs::metadata(&path).unwrap().len(), "the main file is all its pages");
        conn.execute("DELETE FROM bulk WHERE id >= 16", []).unwrap();
        let freed = page_stats(&conn).unwrap();
        assert_eq!(freed.page_count, full.page_count, "the file keeps its pages");
        assert!(freed.freelist_count * 2 > freed.page_count, "most of it is free: {freed:?}");
        assert_eq!(freed.freelist_bytes(), freed.freelist_count * freed.page_size);
        assert_eq!(freed.total_bytes(), std::fs::metadata(&path).unwrap().len());
        // Where SQLite has `dbstat`: every table and index, largest first,
        // their pages short of the file's by the free ones (and the header page
        // of the schema, counted under its own name).
        let btrees = btree_sizes(&conn);
        if let Err(err) = &btrees {
            assert!(dbstat_unavailable(err), "only a missing dbstat is passed over: {err}");
        }
        if let Ok(btrees) = btrees {
            assert_eq!(btrees.first().map(|(name, _)| name.as_str()), Some("bulk"), "{btrees:?}");
            assert!(btrees.iter().any(|(name, _)| name == "bulk_by_bytes"), "{btrees:?}");
            let used: u64 = btrees.iter().map(|(_, bytes)| bytes).sum();
            assert_eq!(used + freed.freelist_bytes(), freed.total_bytes(), "{btrees:?}");
        }
    }

    /// Only SQLite without `dbstat` is passed over quietly: any other
    /// failure (another table missing, a read that fails) is not it.
    #[test]
    fn only_a_missing_dbstat_is_dbstat_unavailable() {
        let missing = rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_ERROR),
            Some("no such table: dbstat".to_string()),
        );
        assert!(dbstat_unavailable(&missing));
        let conn = Connection::open_in_memory().unwrap();
        let other = conn.prepare("SELECT * FROM dbstat_elsewhere").unwrap_err();
        assert!(!dbstat_unavailable(&other), "{other}");
        let io = rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_IOERR),
            Some("disk I/O error".to_string()),
        );
        assert!(!dbstat_unavailable(&io));
    }

    #[test]
    fn a_large_store_is_checked_after_open_at_most_daily() {
        let dir = tempfile::tempdir().unwrap();
        let path = store(dir.path());
        let now = SystemTime::now();
        // Small enough to be checked at open: nothing to do.
        assert_eq!(deferred_check_past(&path, now, u64::MAX), DeferredCheck::NotDue);
        assert!(!checked_path(&path).exists());
        // Past the size: checked, sound, and noted.
        assert_eq!(deferred_check_past(&path, now, 0), DeferredCheck::Sound);
        assert!(checked_path(&path).exists());
        // Within a day of that: not again.
        assert_eq!(deferred_check_past(&path, now + Duration::from_secs(3600), 0), DeferredCheck::NotDue);
        // A day on: again.
        assert_eq!(deferred_check_past(&path, now + DEFERRED_CHECK_EVERY + Duration::from_secs(60), 0), DeferredCheck::Sound);
        assert!(!marker_path(&path).exists(), "a sound store asks nothing of the next open");
    }

    #[test]
    fn a_large_store_found_damaged_after_open_asks_the_next_open_to_rebuild_it() {
        use std::io::{Read, Seek, SeekFrom, Write};
        let dir = tempfile::tempdir().unwrap();
        let path = store(dir.path());
        // Garbage over a page inside the outbox, as a torn restore leaves.
        let page = 4096u64;
        let pages = std::fs::metadata(&path).unwrap().len() / page;
        assert!(pages > 20, "{pages}");
        let mut file = std::fs::OpenOptions::new().read(true).write(true).open(&path).unwrap();
        file.seek(SeekFrom::Start((pages - 5) * page)).unwrap();
        let mut buf = vec![0u8; page as usize];
        file.read_exact(&mut buf).unwrap();
        for (i, byte) in buf.iter_mut().enumerate() {
            *byte = byte.wrapping_mul(31).wrapping_add(i as u8) ^ 0x5a;
        }
        file.seek(SeekFrom::Start((pages - 5) * page)).unwrap();
        file.write_all(&buf).unwrap();
        file.sync_all().unwrap();
        drop(file);
        match deferred_check_past(&path, SystemTime::now(), 0) {
            DeferredCheck::Damaged(_) => {}
            other => panic!("{other:?}"),
        }
        assert!(marker_path(&path).exists(), "the next open checks it in full");
        assert!(!checked_path(&path).exists(), "never noted as checked");
        assert!(corruption_seen());
        // The next open finds it, keeps it aside and rebuilds the store.
        let reopened = crate::DocsStore::open(dir.path()).unwrap();
        assert!(reopened.recovery().is_some());
    }
}
