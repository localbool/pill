//! Opening a record that is there already, as a hub does each time it
//! starts: what it costs is said step by step, a look at whether a
//! workspace has been made changes nothing in the file, and Memory's
//! curated tier is brought in step with the rows where the record does not
//! say it is already (`curated_in_step.rs` holds when it does).
//!
//! `a_large_record_opens_step_by_step` is run by hand, in a release build,
//! to time an open of a record of a busy workspace's size:
//!
//!     PILL_OPEN_POSTS=92000 cargo test --release -p pill-record --test invariants open:: -- --ignored --nocapture

use crate::common;

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::{SqliteStore, CURRENT_SCHEMA_VERSION};
use rusqlite::config::DbConfig;
use rusqlite::{params, Connection};

/// A folder in the temp dir, removed when dropped.
struct Folder(PathBuf);

impl Folder {
    fn new(name: &str) -> Folder {
        let dir = std::env::temp_dir().join(format!("pill-record-open-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Folder(dir)
    }

    fn record(&self) -> PathBuf {
        self.0.join("record.db")
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Every file in `dir` but SQLite's shared-memory index (made again by
/// whoever opens the database first), by name, with its bytes.
fn files(dir: &Path) -> Vec<(String, Vec<u8>)> {
    let mut out: Vec<(String, Vec<u8>)> = std::fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap())
        .map(|entry| (entry.file_name().to_string_lossy().into_owned(), std::fs::read(entry.path()).unwrap()))
        .filter(|(name, _)| !name.ends_with("-shm"))
        .collect();
    out.sort();
    out
}

#[test]
fn a_look_finds_no_workspace_where_none_was_made_and_makes_nothing() {
    let folder = Folder::new("none");
    let path = folder.record();
    assert!(!SqliteStore::holds_workspace(&path).unwrap(), "no file");
    assert!(!path.exists(), "a look never makes the file");
    // Empty, as an init cut off before its first write leaves it.
    std::fs::write(&path, b"").unwrap();
    assert!(!SqliteStore::holds_workspace(&path).unwrap(), "an empty file");
    assert_eq!(files(&folder.0), [("record.db".to_owned(), Vec::new())], "left empty");
    // Its tables made, nothing in them yet.
    drop(SqliteStore::open(&path).unwrap());
    assert!(!SqliteStore::holds_workspace(&path).unwrap(), "tables, and no workspace");
    // Not a database at all: an error, never taken for an empty one.
    let other = folder.0.join("other.db");
    std::fs::write(&other, vec![b'x'; 8192]).unwrap();
    assert!(SqliteStore::holds_workspace(&other).is_err());
}

#[test]
fn a_look_finds_a_workspace_still_in_the_log_and_leaves_every_byte() {
    let folder = Folder::new("log");
    let path = folder.record();
    drop(SqliteStore::open(&path).unwrap());
    // Killed with its writes in the log alone, as a hub that exits for a
    // swap leaves them: copied while the store is open.
    let mut store = SqliteStore::open(&path).unwrap();
    store.init("A workspace", "The owner", START).unwrap();
    let left = Folder::new("log-left");
    for name in ["record.db", "record.db-wal"] {
        std::fs::copy(folder.0.join(name), left.0.join(name)).unwrap();
    }
    drop(store);
    let before = files(&left.0);
    assert!(before.iter().any(|(name, bytes)| name == "record.db-wal" && !bytes.is_empty()), "the writes are in the log");
    assert!(SqliteStore::holds_workspace(left.record()).unwrap());
    assert!(files(&left.0) == before, "neither the database nor its log is written, nor the log folded back");
    // And opened for good, it holds what the log did.
    assert_ne!(SqliteStore::open(left.record()).unwrap().schema_version().unwrap(), 0);
    assert!(SqliteStore::holds_workspace(left.record()).unwrap());
}

/// Out of the log's mode, where nothing puts it back but an open; and in
/// it, the version (as a newer build's last writes would be) in the log
/// alone.
#[test]
fn a_look_refuses_a_newer_record_untouched_and_runs_no_step_on_an_older_one() {
    for mode in ["delete", "wal"] {
        let folder = Folder::new(&format!("versions-{mode}"));
        let path = folder.record();
        drop(World::with(SqliteStore::open(&path).unwrap()));
        let set = |version: u32| {
            let conn = Connection::open(&path).unwrap();
            let now: String = conn.query_row(&format!("PRAGMA journal_mode = {mode}"), [], |row| row.get(0)).unwrap();
            assert_eq!(now, mode);
            conn.set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true).unwrap();
            conn.pragma_update(None, "user_version", version).unwrap();
            drop(conn);
            let files = files(&folder.0);
            assert_eq!(files.iter().any(|(name, bytes)| name == "record.db-wal" && !bytes.is_empty()), mode == "wal", "{mode}: the version is in the log");
            files
        };
        let before = set(CURRENT_SCHEMA_VERSION + 1);
        let refused = SqliteStore::holds_workspace(&path).unwrap_err().to_string();
        assert!(refused.contains("newer pill-hub"), "{mode}: {refused}");
        assert!(files(&folder.0) == before, "{mode}: not a byte of it or its log changed");
        assert_eq!(refused, SqliteStore::open(&path).err().unwrap().to_string(), "{mode}: as an open refuses it");
        let before = set(CURRENT_SCHEMA_VERSION - 1);
        assert!(SqliteStore::holds_workspace(&path).unwrap(), "{mode}");
        assert!(files(&folder.0) == before, "{mode}: no step run, no journal mode set, nothing folded back");
    }
}

/// A run cut off in the middle of a write, where the log cannot be used,
/// leaves a rollback journal: the look plays it back, as an open does.
#[test]
fn a_look_plays_back_a_rollback_journal_left_behind() {
    let folder = Folder::new("journal");
    let path = folder.record();
    drop(World::with(SqliteStore::open(&path).unwrap()));
    let left = Folder::new("journal-left");
    let mut conn = Connection::open(&path).unwrap();
    // A page cache of a few pages, so the write reaches the file before it
    // is committed.
    conn.execute_batch("PRAGMA journal_mode = DELETE; PRAGMA cache_size = 4; PRAGMA cache_spill = 1;").unwrap();
    let tx = conn.transaction().unwrap();
    tx.execute("DELETE FROM events", []).unwrap();
    tx.execute_batch("CREATE TABLE junk (x); WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000) INSERT INTO junk SELECT randomblob(900) FROM n;").unwrap();
    for name in ["record.db", "record.db-journal"] {
        std::fs::copy(folder.0.join(name), left.0.join(name)).unwrap();
    }
    drop(tx);
    assert!(SqliteStore::holds_workspace(left.record()).unwrap(), "the events the cut-off write took are back");
}

#[test]
fn an_open_says_each_of_its_steps() {
    let folder = Folder::new("steps");
    let path = folder.record();
    drop(World::with(SqliteStore::open(&path).unwrap()));
    let began = Instant::now();
    let store = SqliteStore::open(&path).unwrap();
    let whole = began.elapsed();
    let steps: Vec<&str> = store.open_steps().iter().map(|(step, _)| *step).collect();
    assert_eq!(steps, ["file", "pragmas", "migrate", "tables", "curated", "verify", "last"]);
    let told: Duration = store.open_steps().iter().map(|(_, took)| *took).sum();
    assert!(told <= whole, "{told:?} of {whole:?}");
    assert!(SqliteStore::open_reader(&path).unwrap().open_steps().is_empty());
}

/// What the check at an open is for, on a record a build before
/// `curated_state` left: where the index and the rows differ
/// (a project walled off since its posts were indexed, a document an older
/// build wrote unredacted, one whose row is gone, one never written), the
/// open puts the index right.
#[test]
fn an_open_brings_the_curated_tier_in_step_with_rows_changed_under_it() {
    let folder = Folder::new("drift");
    let path = folder.record();
    let mut w = World::with(SqliteStore::open(&path).unwrap());
    let (alpha, beta) = (w.project("Alpha"), w.project("Beta"));
    for project in [&alpha, &beta] {
        let worker = w.thread(Some(project), "Worker");
        for n in 0..5 {
            let body = format!("Plover tally {n}: password: hunter2{n}");
            w.ok(World::agent(&worker), Command::BoardPost(BoardPostArgs { channel: Some("surveys/plover".into()), body, ..BoardPostArgs::default() }));
        }
    }
    let wall: CompartmentId = made(&w.ok(w.member(), serde_json::from_value(serde_json::json!({ "name": "compartment.create", "args": { "name": "Clients", "sealed": true } })).unwrap()));
    drop(w);

    let conn = Connection::open(&path).unwrap();
    type Docs = Vec<(String, Option<String>, String)>;
    let docs = |project: &ProjectId| -> Docs {
        conn.prepare("SELECT d.doc_id, d.compartment_id, f.body FROM curated_doc d JOIN curated_fts f ON f.rowid = d.fts WHERE d.kind = 'board' AND d.project_id = ?1 ORDER BY d.doc_id")
            .unwrap()
            .query_map([project.as_str()], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    };
    let (alphas, betas) = (docs(&alpha), docs(&beta));
    assert_eq!((alphas.len(), betas.len()), (5, 5));
    assert!(alphas.iter().all(|(_, wall, body)| wall.is_none() && body.contains("password: [redacted]")), "{alphas:?}");
    // Alpha walled off with no write of its posts.
    conn.execute("UPDATE r_project SET body = json_set(body, '$.compartment', ?1) WHERE id = ?2", params![wall.as_str(), alpha.as_str()]).unwrap();
    // One of beta's documents as a build with fewer rules wrote it, one
    // never written, and one of a post there is not.
    conn.execute("UPDATE curated_fts SET body = 'Plover tally 0: password: hunter20' WHERE rowid = (SELECT fts FROM curated_doc WHERE doc_id = ?1)", [&betas[0].0]).unwrap();
    conn.execute("DELETE FROM curated_doc WHERE doc_id = ?1", [&betas[1].0]).unwrap();
    conn.execute(
        "INSERT INTO curated_doc (doc_id, kind, row_id, project_id, audience, at, title) VALUES ('board:bpo_none', 'board', 'bpo_none', ?1, 'project', 1, 'Of no post')",
        [beta.as_str()],
    )
    .unwrap();
    // As the build that left it so would: with no word of its index.
    conn.execute_batch("DROP TABLE curated_state").unwrap();

    drop(SqliteStore::open(&path).unwrap());
    let walled: Docs = alphas.into_iter().map(|(doc, _, body)| (doc, Some(wall.to_string()), body)).collect();
    assert_eq!(docs(&alpha), walled, "every one of its documents is behind its wall now");
    assert_eq!(docs(&beta), betas, "redacted, written and taken out again");
}

/// Timed by hand (see the module's notes): a workspace whose board holds
/// `PILL_OPEN_POSTS` posts of about 2.6 KB in one project, each open said
/// step by step. The first writes their documents; the next two find them
/// in step, as a hub's start does; the fourth checks every one, as every
/// open did before the record said so (and as the first of a new build that
/// reads the rows otherwise does); the last makes what a search finds them
/// by again too, as the one after a search failed on it does.
#[test]
#[ignore = "a measurement, run by hand in a release build"]
fn a_large_record_opens_step_by_step() {
    const WORDS: &[&str] = &[
        "the", "record", "opens", "`pill/crates/record/src/store.rs`", "token", "review", "base..head", "job_01MAGD0000000000000000000A", "5dd1be945e6f", "2026-12-23", "status:", "ready", "session",
        "**Verified**", "key", "a", "with", "tests", "green", "(P2)", "itm_01MAGD0000000000000000000B", "snapshot_ms=15319", "lane=C", "fix", "map", "of", "and", "\n-", "checked", "before", "merge", "10ms",
    ];
    let posts: usize = std::env::var("PILL_OPEN_POSTS").ok().and_then(|n| n.parse().ok()).unwrap_or(20_000);
    let folder = Folder::new("large");
    let path = folder.record();
    let mut w = World::with(SqliteStore::open(&path).unwrap());
    let project = w.project("Ops");
    let worker = w.thread(Some(&project), "Worker");
    w.ok(World::agent(&worker), Command::BoardPost(BoardPostArgs { channel: Some("waves/active".into()), body: "The first post".into(), ..BoardPostArgs::default() }));
    drop(w);
    let conn = Connection::open(&path).unwrap();
    // The project's row at the size a long-lived project's grows to.
    let shown: Vec<String> = (0..800).map(|n| format!("itm_01MA{n:022}")).collect();
    conn.execute("UPDATE r_project SET body = json_set(body, '$.check_in_shown', json(?1)) WHERE id = ?2", params![serde_json::to_string(&shown).unwrap(), project.as_str()]).unwrap();
    let first: String = conn.query_row("SELECT body FROM r_board_post", [], |row| row.get(0)).unwrap();
    let mut post: serde_json::Value = serde_json::from_str(&first).unwrap();
    let mut seed = 7u64;
    let mut next = |below: usize| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed % below as u64) as usize
    };
    conn.execute_batch("BEGIN").unwrap();
    for n in 0..posts {
        let most = 600 + next(4_000);
        let mut body = String::new();
        while body.len() < most {
            body.push_str(WORDS[next(WORDS.len())]);
            body.push(' ');
        }
        let id = format!("bpo_01MA{n:022}");
        post["id"] = id.clone().into();
        post["seq"] = (n + 2).into();
        post["body"] = body.into();
        conn.execute("INSERT INTO r_board_post (id, rev, created_rev, gone, body, project) VALUES (?1, 2, 2, 0, ?2, ?3)", params![id, post.to_string(), project.as_str()]).unwrap();
    }
    conn.execute_batch("DROP TABLE curated_state; COMMIT").unwrap();
    drop(conn);
    let began = Instant::now();
    assert!(SqliteStore::holds_workspace(&path).unwrap());
    eprintln!("{posts} posts: a look at whether a workspace is made: {:?}", began.elapsed());
    for (open, what) in [(1, "written"), (2, "in step"), (3, "in step"), (4, "checked whole"), (5, "put right")] {
        if open >= 4 {
            Connection::open(&path).unwrap().execute_batch(if open == 4 { "DROP TABLE curated_state" } else { "UPDATE curated_state SET dirty = 1" }).unwrap();
        }
        let began = Instant::now();
        let store = SqliteStore::open(&path).unwrap();
        eprintln!("open {open} ({what}): {:?} {:?}", began.elapsed(), store.open_steps());
    }
}
