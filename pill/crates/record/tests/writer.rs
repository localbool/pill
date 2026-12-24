//! Stories about the record's writer, which commits in groups.

mod common;

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::{GroupCommit, LogKeeper, LogKeeping, LogPass, Pending, RecordStore, SqliteStore, Writer};

/// Many callers hand commands to one writer. It commits them in groups,
/// and each caller is answered when its own command is on disk.
///
/// Eight callers file twenty-five items each at the same moment. Each gets
/// the answer to its own command, and by then a reader on another
/// connection sees the item. There are fewer commits than commands. A
/// command that is refused undoes only itself, with what it had written
/// before it was refused, and a command sent twice is answered from the
/// first.
#[test]
fn many_callers_are_answered_once_their_group_is_committed() {
    let dir = std::env::temp_dir().join(format!("pill-writer-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let mut w = World::with(SqliteStore::open(&path).unwrap());
    let project = w.project("Spring launch");
    let outcome = w.outcome(&project, "Figures collected");
    let member = w.member();
    let now = w.now;
    let before = w.store.revision();
    let World { store, .. } = w;
    let how = GroupCommit {
        gather: Duration::from_millis(20),
        at_most: 1_000,
        forced: true,
        // The log beside the store is always past its size.
        empty_log_over: 1,
    };
    let writer = Writer::start(store, how).unwrap();
    let file = |id: String, title: &str| {
        Envelope::new(
            id,
            member.clone(),
            Command::ItemFile(item_under(&outcome, title)),
        )
    };

    let filed: usize = std::thread::scope(|scope| {
        let callers: Vec<_> = (0..8)
            .map(|caller| {
                let (writer, file, path) = (&writer, &file, &path);
                scope.spawn(move || {
                    let reader = SqliteStore::open_reader(path).unwrap();
                    for n in 0..25 {
                        let title = format!("Task {n} of caller {caller}");
                        let applied = writer
                            .apply(file(format!("caller{caller}-{n}"), &title), now)
                            .expect("filing is accepted");
                        let Output::Filed { item, .. } = &applied.output else {
                            panic!("filing gave {:?}", applied.output);
                        };
                        // The caller has its own answer, and the item is
                        // committed: another connection sees it.
                        let row = reader
                            .find::<Item>(item.as_str())
                            .unwrap()
                            .expect("committed before its caller was answered");
                        assert_eq!(row.title, title);
                    }
                    25
                })
            })
            .collect();
        callers.into_iter().map(|c| c.join().unwrap()).sum()
    });
    assert_eq!(filed, 200);
    let groups = writer.groups();
    assert_eq!(groups.commands, 200);
    assert!(
        groups.groups < 200 && groups.largest > 1,
        "the commands were committed in groups: {groups:?}"
    );

    // Three handed in together are one commit. The one that is refused
    // undoes only itself and takes no revision. It is about a new thing
    // and waits on an item that does not exist: the thing is written
    // first, and then the command is refused.
    let mut waits_on_nothing = item_under(&outcome, "A task that cannot be filed");
    waits_on_nothing.things = vec![about("the supplier's quote")];
    waits_on_nothing.waits_on = vec![waits_on_item(
        &"itm_01ARZ3NDEKTSV4RRFFQ69G5FAV".parse().unwrap(),
    )];
    let nothing = Command::ItemFile(waits_on_nothing);
    let pending = [
        writer.submit(file("after-1".into(), "A later task"), now),
        writer.submit(Envelope::new("refused", member.clone(), nothing), now),
        writer.submit(file("after-2".into(), "Another later task"), now),
    ];
    let results: Vec<_> = pending.into_iter().map(Pending::wait).collect();
    let (first, last) = (results[0].as_ref().unwrap(), results[2].as_ref().unwrap());
    assert!(matches!(results[1], Err(Rejected::NotFound { .. })));
    assert_eq!(last.revision.0, first.revision.0 + 1);
    assert_eq!(writer.groups().groups, groups.groups + 1);

    // The same command again is answered from the first and files nothing.
    let again = writer
        .apply(file("after-1".into(), "A later task"), now)
        .unwrap();
    assert!(again.replayed);
    assert_eq!(again.revision, first.revision);
    // The hub's tick takes its turn between groups.
    assert!(writer.tick(now).unwrap().is_empty());

    // Stopping gives the store back, with every command in it.
    let store = writer.stop().expect("the writer stops");
    assert!(store.writes_forced().unwrap());
    assert_eq!(store.revision().0, before.0 + 202);
    assert_eq!(store.all::<Item>().unwrap().len(), 202);
    // What the refused command wrote before it was refused is undone.
    assert!(store.all::<Thing>().unwrap().is_empty());
    // The log beside the store did not grow: it was emptied as it went.
    assert!(store.log_size() < 64 * 1024, "{}", store.log_size());
    // A reader applies nothing.
    let mut reader = SqliteStore::open_reader(&path).unwrap();
    assert_eq!(reader.revision(), store.revision());
    assert!(matches!(
        reader.apply(&file("from-a-reader".into(), "Not filed"), now),
        Err(Rejected::Failed { .. })
    ));
    drop((store, reader));
    let _ = std::fs::remove_dir_all(&dir);
}

// ------------------------------------------------------------ the log kept

/// The longest anything may take that must not wait for a reader. The old
/// writer waited 250 ms for one after every group.
const AT_ONCE: Duration = Duration::from_millis(200);

/// Holds commits timed one by one to waiting for no reader. A busy machine
/// may hold up one or two of them, so nineteen in twenty are held to
/// `AT_ONCE`, all of them to `in_all`, and the slowest to well under the
/// 5 s a connection waits for a lock.
fn waited_for_nobody(mut times: Vec<Duration>, in_all: Duration) {
    times.sort_unstable();
    let (p95, slowest) = (times[times.len() * 95 / 100 - 1], times[times.len() - 1]);
    let (all, slow) = (times.iter().sum::<Duration>(), times.iter().filter(|took| **took >= AT_ONCE).count());
    let told = format!("{} commits took {all:?}: p95 {p95:?}, slowest {slowest:?}, {slow} not at once", times.len());
    assert!(p95 < AT_ONCE, "commits waited for the reader: {told}");
    assert!(slowest < Duration::from_secs(3), "a commit waited for a lock: {told}");
    assert!(all < in_all, "more than {in_all:?} in all: {told}");
}

/// A record on disk with an outcome to file under, its log past
/// `KEEPING.over`.
struct Logged {
    dir: std::path::PathBuf,
    path: std::path::PathBuf,
    w: World,
    outcome: OutcomeId,
    filed: u32,
}

const KEEPING: LogKeeping = LogKeeping {
    over: 32 * 1024,
    high_water: 64 * 1024 * 1024,
    pinned_for: Duration::from_secs(60),
    rest: Duration::from_millis(10),
    retry_first: Duration::from_millis(40),
    retry_most: Duration::from_millis(320),
};

impl Logged {
    fn new(name: &str) -> Logged {
        let dir = std::env::temp_dir().join(format!("pill-log-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("record.db");
        let mut w = World::with(SqliteStore::open(&path).unwrap());
        let project = w.project("Spring launch");
        let outcome = w.outcome(&project, "Figures collected");
        let mut logged = Logged { dir, path, w, outcome, filed: 0 };
        logged.file(20);
        assert!(logged.w.store.log_size() > KEEPING.over, "the premise: the log is past its size");
        logged
    }

    /// Files `n` items, and says how long each took.
    fn file(&mut self, n: u32) -> Vec<Duration> {
        let mut times = Vec::new();
        for _ in 0..n {
            self.filed += 1;
            let item = item_under(&self.outcome, &format!("Task {}", self.filed));
            let at = Instant::now();
            self.w.ok(self.w.member(), Command::ItemFile(item));
            times.push(at.elapsed());
        }
        times
    }

    fn done(self) {
        let dir = self.dir.clone();
        drop(self);
        let _ = std::fs::remove_dir_all(dir);
    }
}

/// Waits for `so`, ten seconds at most.
fn until(what: &str, so: impl Fn() -> bool) {
    let began = Instant::now();
    while !so() {
        assert!(began.elapsed() < Duration::from_secs(10), "never: {what}");
        std::thread::sleep(Duration::from_millis(2));
    }
}

/// A reader in the middle of a read keeps the log from being emptied, and
/// holds up nobody: the writer's word that the log is large returns at
/// once, commits go on beside the passes, and a pass says it was held back,
/// never that it failed.
#[test]
fn checkpoint_nonblocking_with_pinned_snapshot() {
    let mut log = Logged::new("pinned");
    let reader = SqliteStore::open_reader(&log.path).unwrap();
    let passes: Arc<Mutex<Vec<u64>>> = Arc::default();
    let heard = passes.clone();
    let keeper = LogKeeper::start(&log.path, KEEPING, move |pass| heard.lock().unwrap().push(pass.passive_ms)).unwrap();
    reader
        .snapshot(|pinned| {
            let seen = pinned.revision();
            log.file(5);
            let at = Instant::now();
            for _ in 0..10 {
                keeper.look(&log.w.store);
            }
            let asked = at.elapsed();
            assert!(asked < Duration::from_secs(1), "asking waits for nothing: ten took {asked:?}, 2.5 s at 250 ms each");
            until("three passes over the pinned log", || passes.lock().unwrap().len() >= 3);
            waited_for_nobody(log.file(40), Duration::from_secs(5));
            let kept = keeper.kept();
            assert_eq!((kept.emptied, kept.failed), (0, 0), "held back, not failed: {kept:?}");
            let last = kept.last.expect("a pass");
            assert_eq!(last.error, None);
            let passive = last.passive.expect("folded back passively");
            assert!(passive.checkpointed_frames < passive.log_frames && !passive.complete(), "short of the end: {passive:?}");
            assert_eq!(last.truncate, None, "never cut while a reader needs it");
            let mut took = passes.lock().unwrap().clone();
            took.sort_unstable();
            let (median, slowest) = (took[took.len() / 2], took[took.len() - 1]);
            assert!(median < 200 && slowest.max(last.passive_ms) < 2_000, "a pass waits for no reader: {took:?} ms, {last:?}");
            assert!(last.retry_in_ms.is_some(), "and is owed again");
            assert_eq!(pinned.revision(), seen, "the reader sees what it saw");
        })
        .unwrap();
    drop((keeper, reader));
    log.done();
}

/// Once the reader is done the log is folded back whole and emptied, with
/// nobody asking again.
#[test]
fn checkpoint_progress_resumes_after_reader_release() {
    let mut log = Logged::new("released");
    let reader = SqliteStore::open_reader(&log.path).unwrap();
    let keeper = LogKeeper::start(&log.path, KEEPING, |_| {}).unwrap();
    reader
        .snapshot(|pinned| {
            pinned.revision();
            log.file(5);
            keeper.look(&log.w.store);
            until("a pass held back", || keeper.kept().held_back >= 1);
            assert!(log.w.store.log_size() > KEEPING.over);
        })
        .unwrap();
    until("the log emptied", || keeper.kept().emptied == 1);
    assert_eq!(log.w.store.log_size(), 0, "every frame is in the store's file");
    let last = keeper.kept().last.unwrap();
    assert!(last.emptied() && last.retry_in_ms.is_none() && last.pinned_ms == 0, "{last:?}");
    // Nothing is lost, and the next one is kept as the first was.
    assert_eq!(reader.all::<Item>().unwrap().len(), 25);
    log.file(20);
    keeper.look(&log.w.store);
    until("the log emptied again", || keeper.kept().emptied == 2);
    drop((keeper, reader));
    log.done();
}

/// However often the writer says the log is large, one pass is owed at a
/// time, and a log that stays pinned is tried less and less often.
#[test]
fn checkpoint_retries_are_coalesced() {
    let mut log = Logged::new("coalesced");
    let reader = SqliteStore::open_reader(&log.path).unwrap();
    let passes: Arc<Mutex<Vec<LogPass>>> = Arc::default();
    let heard = passes.clone();
    let keeper = LogKeeper::start(&log.path, LogKeeping { high_water: 1, ..KEEPING }, move |pass| heard.lock().unwrap().push(pass.clone())).unwrap();
    let mut asked = 0u32;
    reader
        .snapshot(|pinned| {
            pinned.revision();
            log.file(5);
            let until = Instant::now() + Duration::from_millis(1_000);
            while Instant::now() < until {
                keeper.look(&log.w.store);
                asked += 1;
                std::thread::sleep(Duration::from_micros(200));
            }
        })
        .unwrap();
    let passes = passes.lock().unwrap().clone();
    // 40 + 80 + 160 + 320 + 320 ms: six in a second, one more for a slow
    // start and one as the reader let go.
    assert!(asked > 200 && (2..=8).contains(&passes.len()), "{asked} asked, {} made", passes.len());
    let waits: Vec<u64> = passes.iter().filter_map(|pass| pass.retry_in_ms).collect();
    assert_eq!(waits[0], 40, "{waits:?}");
    assert!(waits.windows(2).all(|w| w[1] == (w[0] * 2).min(320)), "doubled up to the most: {waits:?}");
    // Past the high-water mark it is warned of, once.
    assert_eq!(passes.iter().filter(|pass| pass.warn).count(), 1, "{passes:?}");
    drop((keeper, reader));
    log.done();
}

/// The writer answers its callers at the pace of its commits while the log
/// is past its size and a reader pins it.
#[test]
fn writer_applies_continue_while_wal_exceeds_threshold() {
    let log = Logged::new("applies");
    let Logged { dir, path, w, outcome, .. } = log;
    let (member, now) = (w.member(), w.now);
    let writer = Writer::start(w.store, GroupCommit { gather: Duration::ZERO, at_most: 1, forced: false, empty_log_over: 1 }).unwrap();
    let reader = SqliteStore::open_reader(&path).unwrap();
    let times = reader
        .snapshot(|pinned| {
            pinned.revision();
            let mut times = Vec::new();
            for n in 0..100 {
                let at = Instant::now();
                writer.apply(Envelope::new(format!("pinned-{n}"), member.clone(), Command::ItemFile(item_under(&outcome, &format!("Pinned {n}")))), now).unwrap();
                times.push(at.elapsed());
            }
            times
        })
        .unwrap();
    // 25 s at 250 ms each.
    waited_for_nobody(times, Duration::from_secs(10));
    // The reader gone, stopping leaves the log folded back.
    let store = writer.stop().expect("the writer stops");
    assert_eq!(store.log_size(), 0);
    assert_eq!(reader.all::<Item>().unwrap().len(), 120);
    drop((store, reader));
    let _ = std::fs::remove_dir_all(dir);
}
