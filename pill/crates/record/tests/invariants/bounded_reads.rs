//! The reads that take a page of the record at a time, for a hub whose
//! history is gigabytes: each gives everything, once and in order, over its
//! pages, holds no more than its limit, and walks an index rather than read
//! or sort the whole.
//!
//! Run with `cargo test -p pill-record --test invariants bounded_reads::`.

use crate::common;

use common::*;
use pill_proto::command::ProjectRename;
use pill_proto::*;
use pill_record::{RecordStore, SqliteStore};

/// A history of its own file, and a second connection to write to it with.
struct Kept {
    dir: std::path::PathBuf,
    w: World,
    raw: rusqlite::Connection,
}

impl Drop for Kept {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn kept(name: &str) -> Kept {
    let dir = std::env::temp_dir().join(format!("pill-bounded-reads-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let w = World::with(SqliteStore::open(&path).unwrap());
    let raw = rusqlite::Connection::open(&path).unwrap();
    raw.busy_timeout(std::time::Duration::from_secs(10)).unwrap();
    Kept { dir, w, raw }
}

impl Kept {
    /// Writes events of these kinds under one revision, each with a detail.
    fn add(&self, rev: u64, events: &[(&str, &str)]) {
        self.add_by(rev, None, events);
    }

    /// [`Kept::add`], the events made by the command `cause`.
    fn add_by(&self, rev: u64, cause: Option<&str>, events: &[(&str, &str)]) {
        for (kind, detail) in events {
            self.raw
                .execute(
                    "INSERT INTO events (seq, rev, at, actor, cause, kind, row_kind, row_id, detail) \
                     VALUES ((SELECT MAX(seq) + 1 FROM events), ?1, 1, '{\"kind\":\"hub\"}', ?4, ?2, 'item', 'itm_1', ?3)",
                    rusqlite::params![rev as i64, kind, detail, cause],
                )
                .unwrap();
        }
    }

    fn all(&self) -> Vec<Event> {
        self.w.store.events_since(Revision::ZERO).unwrap()
    }

    fn head(&self) -> u64 {
        self.all().last().unwrap().rev.0
    }
}

fn history(w: &mut World) {
    for n in 0..3 {
        let project = w.project(&format!("Project {n}"));
        for m in 0..4 {
            w.outcome(&project, &format!("Outcome {n}.{m}"));
        }
        w.thread(Some(&project), &format!("Work {n}"));
    }
}

/// Every page of a read, from the start, following its last event.
fn drain(limit: usize, from: Revision, mut page: impl FnMut(Revision, Option<u64>) -> (Vec<Event>, bool)) -> Vec<Vec<Event>> {
    let (mut rev, mut seq, mut pages) = (from, None, Vec::new());
    loop {
        let (events, more) = page(rev, seq);
        assert!(events.len() <= limit, "{} events in a page of {limit}", events.len());
        assert!(!more || events.len() == limit, "a page with more after it is full");
        if let Some(last) = events.last() {
            (rev, seq) = (last.rev, Some(last.seq));
        }
        pages.push(events);
        if !more {
            return pages;
        }
    }
}

fn plan(conn: &rusqlite::Connection, sql: &str) -> String {
    let mut stmt = conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).unwrap();
    // Left unbound: a plan is made without the values.
    let mut rows = stmt.raw_query();
    let mut steps = Vec::new();
    while let Some(row) = rows.next().unwrap() {
        steps.push(row.get::<_, String>(3).unwrap());
    }
    steps.join("; ")
}

/// The history is walked down `events_rev`, before and after `ANALYZE`:
/// never scanned whole, never sorted.
#[test]
fn every_bounded_read_of_the_history_walks_the_revision_index() {
    let mut k = kept("plans");
    history(&mut k.w);
    let kinds = [EventKind::ItemFiled, EventKind::ItemClosed];
    let reads = [
        ("a page", SqliteStore::events_page_sql(false, None)),
        ("a page after an event", SqliteStore::events_page_sql(true, None)),
        ("a page of kinds", SqliteStore::events_page_sql(false, Some(&kinds))),
        ("a page of kinds after an event", SqliteStore::events_page_sql(true, Some(&kinds))),
        ("the newest of kinds", SqliteStore::events_recent_sql(&kinds)),
    ];
    for analyzed in [false, true] {
        if analyzed {
            k.raw.execute_batch("ANALYZE").unwrap();
        }
        for (what, sql) in &reads {
            let plan = plan(&k.raw, sql);
            assert!(plan.contains("SEARCH events USING INDEX events_rev (rev>"), "{what} (analyzed: {analyzed}): {plan}");
            assert!(!plan.contains("SCAN"), "{what} (analyzed: {analyzed}): {plan}");
            assert!(!plan.contains("TEMP B-TREE"), "{what} (analyzed: {analyzed}): {plan}");
        }
        // A send's outcome is looked up by its two commands: no walk of what
        // came after it, found or not. The sort is of those few alone.
        let plan = plan(&k.raw, SqliteStore::channel_delivery_sql());
        assert!(plan.starts_with("SEARCH events USING INDEX events_cause (cause=?)"), "(analyzed: {analyzed}): {plan}");
        assert!(!plan.contains("SCAN") && !plan.contains("events_rev"), "(analyzed: {analyzed}): {plan}");
    }
}

/// A page of any kind's rows walks its table in `id` order, and one of its
/// changes the index on `rev`, before and after `ANALYZE`: no page sorts a
/// kind's rows, nor reads those before it.
#[test]
fn every_page_of_rows_and_changes_walks_an_index_in_order() {
    let mut k = kept("row-plans");
    history(&mut k.w);
    for analyzed in [false, true] {
        if analyzed {
            k.raw.execute_batch("ANALYZE").unwrap();
        }
        for kind in RowKind::ALL {
            let at = format!("{} (analyzed: {analyzed})", kind.as_str());
            // From the first: the table itself, by its key. After an id: from there.
            let first = plan(&k.raw, &SqliteStore::rows_page_sql(*kind, false));
            assert!(first.starts_with("SCAN ") && !first.contains("USING") && !first.contains(';'), "{at}: {first}");
            let after = plan(&k.raw, &SqliteStore::rows_page_sql(*kind, true));
            assert!(after.starts_with("SEARCH ") && after.ends_with(" USING PRIMARY KEY (id>?)"), "{at}: {after}");

            let [revs, rows, past] = SqliteStore::changes_page_sql(*kind).map(|sql| plan(&k.raw, &sql));
            assert!(revs.starts_with("SEARCH ") && revs.ends_with("_rev (rev>?)") && revs.contains(" USING COVERING INDEX "), "{at}: {revs}");
            assert!(rows.starts_with("SEARCH ") && rows.ends_with("_rev (rev>? AND rev<?)") && rows.contains(" USING INDEX "), "{at}: {rows}");
            assert!(past.contains(" USING COVERING INDEX ") && past.ends_with("_rev (rev>?)"), "{at}: {past}");
            for plan in [&revs, &rows, &past] {
                assert!(!plan.contains("TEMP B-TREE"), "{at}: {plan}");
            }
        }
    }
}

/// Whatever the page's size, the pages together are the history: a
/// revision's events split between two are neither dropped nor repeated.
#[test]
fn pages_of_the_history_are_the_whole_of_it_across_a_revision() {
    let mut k = kept("pages");
    history(&mut k.w);
    let rev = k.head() + 1;
    k.add(rev, &[("item.filed", "{}"); 7]);
    k.add(rev + 1, &[("item.closed", "{}")]);
    let all = k.all();
    for limit in [1, 2, 3, 5, all.len() - 1, all.len(), all.len() + 1] {
        let pages = drain(limit, Revision::ZERO, |rev, seq| k.w.store.events_since_page(rev, seq, limit).unwrap());
        assert_eq!(pages.concat(), all, "in pages of {limit}");
        if limit < 5 {
            assert!(pages.windows(2).any(|two| two[0].last().unwrap().rev == two[1][0].rev), "no page of {limit} ended inside a revision");
        }
    }
    // From a revision, and from the last event of all.
    assert_eq!(drain(2, Revision(rev - 1), |rev, seq| k.w.store.events_since_page(rev, seq, 2).unwrap()).concat(), all[all.len() - 8..]);
    let last = all.last().unwrap();
    assert_eq!(k.w.store.events_since_page(last.rev, Some(last.seq), 10).unwrap(), (Vec::new(), false));
    assert_eq!(k.w.store.events_since_page(Revision(u64::MAX), Some(u64::MAX), 10).unwrap(), (Vec::new(), false));
}

/// Events a build does not know (a newer hub's, before a rollback) are
/// passed over, and never make a page look like the last.
#[test]
fn unknown_kinds_never_end_the_pages_early() {
    let mut k = kept("unknown");
    history(&mut k.w);
    let rev = k.head() + 1;
    k.add(rev, &[("a.newer.hubs", "{}"); 9]);
    k.add(rev + 1, &[("item.closed", "{}"), ("a.newer.hubs", "{}"), ("item.filed", "{}")]);
    let all = k.all();
    assert_eq!(all[all.len() - 2..].iter().map(|e| e.kind).collect::<Vec<_>>(), [EventKind::ItemClosed, EventKind::ItemFiled]);
    for limit in [1, 2, 3] {
        assert_eq!(drain(limit, Revision::ZERO, |rev, seq| k.w.store.events_since_page(rev, seq, limit).unwrap()).concat(), all, "in pages of {limit}");
    }
}

/// Of some kinds: the pages are what the whole history holds of them, and
/// the newest are its end, oldest first, saying when older ones were left.
#[test]
fn events_of_some_kinds_are_read_in_pages_and_newest_first() {
    let mut k = kept("kinds");
    history(&mut k.w);
    let from = k.head();
    let (filed, closed, noise) = (("item.filed", "{}"), ("item.closed", "{}"), ("item.renewed", "{}"));
    k.add(from + 1, &[noise, filed, noise, closed, filed, noise, filed]);
    k.add(from + 2, &[noise; 20]);
    k.add(from + 3, &[closed, noise, filed]);
    let kinds = [EventKind::ItemFiled, EventKind::ItemClosed];
    let want: Vec<Event> = k.all().into_iter().filter(|event| event.rev.0 > from && kinds.contains(&event.kind)).collect();
    assert_eq!(want.len(), 6);

    for limit in 1..=7 {
        let pages = drain(limit, Revision(from), |rev, seq| k.w.store.events_since_kinds_page(rev, seq, &kinds, limit).unwrap());
        assert_eq!(pages.concat(), want, "in pages of {limit}");
        let (recent, left_out) = k.w.store.events_since_kinds_recent(Revision(from), &kinds, limit).unwrap();
        assert_eq!(recent, want[want.len().saturating_sub(limit)..], "the newest {limit}");
        assert_eq!(left_out, want.len() > limit, "the newest {limit}");
    }
    assert_eq!(k.w.store.events_since_kinds_page(Revision(from), None, &[], 5).unwrap(), (Vec::new(), false));
}

/// A `limit` of 0 asks for nothing, and is given it: no page, no cursor, and
/// never a "more follow" that a caller would ask after for ever.
#[test]
fn a_page_of_nothing_is_empty() {
    let mut k = kept("nothing");
    history(&mut k.w);
    let (store, kinds) = (&k.w.store, [EventKind::OutcomeCreated]);
    let none = (Vec::new(), false);
    assert_eq!(store.events_since_page(Revision::ZERO, None, 0).unwrap(), none);
    assert_eq!(store.events_since_kinds_page(Revision::ZERO, None, &kinds, 0).unwrap(), none);
    assert_eq!(store.events_since_kinds_recent(Revision::ZERO, &kinds, 0).unwrap(), none);
    assert_eq!(store.rows_page(RowKind::Outcome, None, 0).unwrap(), (Vec::new(), false));
    assert_eq!(store.changes_since_page(&SyncCollection::ALL, Revision(2), 0).unwrap(), (Revision(2), Vec::new(), false));
}

/// A send's outcome is found by the send's own id past everything else, the
/// first of them, and only after the revision asked from.
#[test]
fn a_sends_outcome_is_found_among_everything_else() {
    let mut k = kept("delivery");
    history(&mut k.w);
    let from = k.head();
    let find = |since: u64, send: &str| k.w.store.find_channel_delivery_event(Revision(since), send).unwrap();
    assert_eq!(find(0, "s1"), None);
    k.add(from + 1, &[("channel.sent", r#"{"send":"s1"}"#), ("channel.delivered", r#"{"send":"s0"}"#)]);
    k.add(from + 2, &[("item.renewed", r#"{"send":"s1"}"#); 30]);
    let (went, failed) = (pill_record::channel_delivered_command, pill_record::channel_send_failed_command);
    // Other events of the same command are not its outcome.
    k.add_by(from + 3, Some(&failed("s2")), &[("item.renewed", r#"{"send":"s2"}"#), ("channel.send_failed", r#"{"send":"s2","sent":1}"#)]);
    k.add_by(from + 3, Some(&went("s1")), &[("channel.delivered", r#"{"send":"s1","n":1}"#)]);
    k.add_by(from + 4, Some(&went("s1")), &[("channel.delivered", r#"{"send":"s1","n":2}"#), ("channel.delivered", "{}")]);
    let found = find(from, "s1").expect("delivered");
    assert_eq!((found.kind, found.rev.0, &found.detail["n"]), (EventKind::ChannelDelivered, from + 3, &serde_json::json!(1)));
    assert_eq!(find(from, "s2").expect("failed").kind, EventKind::ChannelSendFailed);
    assert_eq!(find(from + 3, "s2"), None, "before the revision asked from");
    assert_eq!(find(from, "s"), None);
    assert_eq!(find(from, "' OR 1=1 --"), None);
}

/// A kind's rows, in pages: those `rows` gives, never one that is gone.
#[test]
fn pages_of_rows_are_the_rows_that_are_left() {
    let mut w = World::new();
    let project = w.project("Project");
    let outcomes: Vec<OutcomeId> = (0..7).map(|n| w.outcome(&project, &format!("Outcome {n}"))).collect();
    let threads: Vec<ThreadId> = (0..7).map(|n| w.thread(None, &format!("Thread {n}"))).collect();
    for thread in [&threads[0], &threads[3], &threads[6]] {
        w.ok(w.member(), Command::ThreadRemove(pill_proto::command::ThreadRemove { thread: thread.clone(), only_if_empty: false }));
    }
    for (kind, at_least) in [(RowKind::Outcome, outcomes.len()), (RowKind::Thread, 4), (RowKind::Workspace, 1), (RowKind::Job, 0)] {
        let all = w.store.rows(kind).unwrap();
        assert!(all.len() >= at_least, "{kind:?}: {}", all.len());
        for limit in [1, 2, 3, all.len().max(1), all.len() + 1] {
            let (mut got, mut after) = (Vec::new(), None::<String>);
            loop {
                let (rows, more) = w.store.rows_page(kind, after.as_deref(), limit).unwrap();
                assert!(rows.len() <= limit && (!more || rows.len() == limit), "{kind:?} in pages of {limit}");
                after = rows.last().map(AnyRow::key).or(after);
                got.extend(rows);
                if !more {
                    break;
                }
            }
            assert_eq!(got, all, "{kind:?} in pages of {limit}");
        }
    }
}

/// The feed in pages: a page never ends inside a revision, its cursor goes
/// to the last it holds whole, and the pages together are the feed.
#[test]
fn pages_of_changes_are_the_feed_and_never_split_a_revision() {
    let mut w = World::new();
    history(&mut w);
    let project = w.project("Renamed");
    for n in 0..5 {
        w.ok(w.member(), Command::ProjectRename(ProjectRename { project: project.clone(), name: format!("Renamed {n}") }));
    }
    let now = w.store.revision();
    let feed = |from: Revision| {
        let mut all: Vec<Change> = SyncCollection::ALL.iter().flat_map(|c| w.store.changes_since(*c, from).unwrap()).collect();
        all.sort_by_key(|change| change.rev());
        all
    };
    let all = feed(Revision::ZERO);
    let mut by_rev = std::collections::BTreeMap::<Revision, usize>::new();
    for change in &all {
        *by_rev.entry(change.rev()).or_default() += 1;
    }
    let widest = *by_rev.values().max().unwrap();
    assert!(widest > 2, "no revision changed many rows");

    for limit in [1, 2, 3, widest, widest + 1, all.len() - 1, all.len(), all.len() + 1] {
        let (mut got, mut at) = (Vec::new(), Revision::ZERO);
        loop {
            let (upto, changes, more) = w.store.changes_since_page(&SyncCollection::ALL, at, limit).unwrap();
            assert!(upto > at || !more, "a page of {limit} from {at:?} goes nowhere");
            assert!(changes.iter().all(|change| change.rev() > at && change.rev() <= upto), "a page of {limit} from {at:?} to {upto:?}");
            // Past the limit only for one revision that never fits.
            let revs: std::collections::BTreeSet<Revision> = changes.iter().map(|change| change.rev()).collect();
            assert!(changes.len() <= limit || revs.len() == 1, "{} changes of {} revisions in a page of {limit}", changes.len(), revs.len());
            got.extend(changes);
            at = upto;
            if !more {
                break;
            }
        }
        assert_eq!(at, now, "the last page is the record's revision");
        assert_eq!(got, all, "in pages of {limit}");
    }
    assert_eq!(w.store.changes_since_page(&SyncCollection::ALL, now, 10).unwrap(), (now, Vec::new(), false));
    // Of one collection, only its own rows.
    let (_, threads, more) = w.store.changes_since_page(&[SyncCollection::Threads], Revision::ZERO, 1_000).unwrap();
    assert_eq!((&threads, more), (&w.store.changes_since(SyncCollection::Threads, Revision::ZERO).unwrap(), false));
    // Named twice, its rows are given once, and a page still holds its limit.
    let twice = [SyncCollection::Threads, SyncCollection::Threads];
    assert_eq!(w.store.changes_since_page(&twice, Revision::ZERO, 1_000).unwrap().1, threads);
    assert_eq!(w.store.changes_since_page(&twice, Revision::ZERO, threads.len()).unwrap(), (now, threads, false));
}
