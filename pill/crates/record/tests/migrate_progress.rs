//! Calibrates the watchdog's stall window against a migration that takes
//! a while: a step that rewrites a large table and builds an index over
//! it says it is advancing (a tick from SQLite's progress handler) far
//! more often than the watchdog's stall window (`DEFAULT_STALL_MS`, two
//! minutes) asks. A slow step is never taken for a hung one, however long
//! it runs; a hub is stopped only for saying nothing.

use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use pill_record::{migrate_with, report_progress, Migration, Progress};
use rusqlite::Connection;

const ROWS: i64 = 400_000;
/// The watchdog's stall window (`pill_watchdog::DEFAULT_STALL_MS`).
const STALL_WINDOW: Duration = Duration::from_secs(120);
/// The longest silence allowed between ticks: a twelfth of the stall
/// window. Alone the longest is a small fraction of a second; in a full
/// suite run (thousands of tests on one sandbox, this one taking 65 s
/// where it takes 1 s alone) the thread can be starved, and a spill of
/// SQLite's page cache waits on a contended disk with no instruction run
/// and so no tick.
const LONGEST_SILENCE: Duration = Duration::from_secs(10);
const _: () = assert!(LONGEST_SILENCE.as_secs() * 12 <= STALL_WINDOW.as_secs());

/// When the heavy step's own work ended: before the version pragma and the
/// commit, which tick little or nothing (the commit is a sync of every page
/// written, with no instruction run).
static STEP_END: OnceLock<Instant> = OnceLock::new();

/// A folder in the temp dir, removed when dropped: on a pass, a failed
/// assertion, or a failed attempt nextest retries, so a kept sandbox is not
/// left holding the record's tens of MB.
struct TempFolder(PathBuf);

impl TempFolder {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}

impl Drop for TempFolder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn first(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch("CREATE TABLE items (id INTEGER PRIMARY KEY, body TEXT NOT NULL);")?;
    let mut insert = conn.prepare("INSERT INTO items (id, body) VALUES (?1, ?2)")?;
    for i in 0..ROWS {
        insert.execute(rusqlite::params![i, format!("item {i} {}", "x".repeat(64))])?;
    }
    Ok(())
}

/// A heavy step: a column backfilled over every row, then indexed.
fn heavy(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "ALTER TABLE items ADD COLUMN digest TEXT;
         UPDATE items SET digest = hex(randomblob(16)) || substr(body, 1, 12);
         CREATE INDEX items_digest ON items (digest);",
    )?;
    STEP_END.set(Instant::now()).expect("the heavy step runs once");
    Ok(())
}

#[test]
fn a_long_migration_says_it_is_advancing_well_inside_the_stall_window() {
    let seen: Arc<Mutex<Vec<(Instant, Progress)>>> = Arc::default();
    let into = seen.clone();
    report_progress(move |p| into.lock().unwrap().push((Instant::now(), p)));

    // Declared before the connection, so dropped after it.
    let dir = TempFolder::new("pill-migrate-progress");
    let mut conn = Connection::open(dir.0.join("record.db")).unwrap();
    const STEPS: &[Migration] = &[Migration { to: 1, name: "items", up: first }, Migration { to: 2, name: "a digest of every item", up: heavy }];
    migrate_with(&mut conn, 1, None, STEPS).unwrap();
    seen.lock().unwrap().clear();

    let started = Instant::now();
    assert_eq!(migrate_with(&mut conn, 2, None, STEPS).unwrap(), 2);
    let took = started.elapsed();
    let step_end = *STEP_END.get().expect("the heavy step ran");
    let seen = seen.lock().unwrap();
    assert!(matches!(seen.first(), Some((_, Progress::Step { step: 1, total: 1, to: 2 }))), "the step is said first");
    // The step's ticks: any in the version pragma after it are not its own.
    let ticks: Vec<Instant> = seen
        .iter()
        .filter(|(at, p)| matches!(p, Progress::Tick { .. }) && *at <= step_end)
        .map(|(at, _)| *at)
        .collect();
    assert!(!ticks.is_empty(), "no tick over {took:?}");
    // Every silence from the start to the step's end, the last one included:
    // ticks that stop early leave a long trailing gap.
    let mut gaps: Vec<Duration> = std::iter::once(started)
        .chain(ticks.iter().copied())
        .chain(std::iter::once(step_end))
        .collect::<Vec<_>>()
        .windows(2)
        .map(|w| w[1] - w[0])
        .collect();
    gaps.sort();
    let most = *gaps.last().unwrap();
    // The rate is over the step (`started..step_end`), not `took`, which
    // would count the commit's sync on a slow disk against it.
    let stepping = step_end - started;
    eprintln!(
        "migration of {ROWS} rows: {took:?} ({stepping:?} in the step), {} ticks, longest silence {most:?}",
        ticks.len()
    );
    // A tick at most every 100 ms while SQLite works: a floor of one every
    // 400 ms over the step, and no silence near the stall window.
    assert!(ticks.len() as u128 >= stepping.as_millis() / 400, "{} ticks over {stepping:?} in the step ({took:?} in all)", ticks.len());
    assert!(most < LONGEST_SILENCE, "the longest silence was {most:?}");
}
