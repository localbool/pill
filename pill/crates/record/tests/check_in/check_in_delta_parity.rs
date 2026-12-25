//! A check-in's delta (items closed or dropped, asks answered since the
//! last check-in) is read from the rows written since, each one's events
//! looked up by the row (`events_row`), never by reading the whole history:
//! and it names exactly what reading the history whole named, in the same
//! order, however far back `since` is.
//!
//! Run with `cargo test -p pill-record --test check_in check_in_delta_parity::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::{RecordStore, SqliteStore};

/// What the delta named when it read every event after `since`: each row
/// once, in the order of its first such event, as it is now in `project`.
fn read_whole(w: &World, project: &ProjectId, since: Revision) -> (Vec<String>, Vec<String>) {
    let events = w.store.events_since(since).unwrap();
    let firsts = |kinds: &[EventKind]| {
        let mut ids: Vec<String> = Vec::new();
        for event in events.iter().filter(|e| kinds.contains(&e.kind)) {
            if !ids.contains(&event.row.id) {
                ids.push(event.row.id.clone());
            }
        }
        ids
    };
    let closed = firsts(&[EventKind::ItemClosed, EventKind::ItemDropped])
        .into_iter()
        .filter_map(|id| w.store.find::<Item>(&id).unwrap())
        .filter(|i| i.project.as_ref() == Some(project) && matches!(i.state, ItemState::Closed | ItemState::Dropped))
        .map(|i| format!("{} `{}`", i.title, i.id))
        .collect();
    let answered = firsts(&[EventKind::AskAnswered])
        .into_iter()
        .filter_map(|id| w.store.find::<Ask>(&id).unwrap())
        .filter(|a| a.project.as_ref() == Some(project) && a.state == AskState::Answered)
        .map(|a| format!("{} `{}`", a.title, a.id))
        .collect();
    (closed, answered)
}

fn delta(w: &World, project: &ProjectId, since: Revision) -> (Vec<String>, usize, Vec<String>, usize) {
    let digest = w.store.check_in_digest_since(project, Some(since), w.now).unwrap();
    let delta = digest.delta.expect("a delta since a revision");
    (delta.closed, delta.closed_count, delta.asks_answered, delta.asks_answered_count)
}

fn raise(w: &mut World, by: &ThreadId, title: &str) -> AskId {
    let mut part = PartKind::Approve.example();
    part["id"] = "p1".into();
    made(&w.ok(
        World::agent(by),
        Command::AskRaise(AskRaise {
            deliverables: Vec::new(),
            retention_sources: Default::default(),
            kept_media: Vec::new(),
            project: None,
            id: None,
            item: None,
            thread: Some(by.clone()),
            to: None,
            title: title.into(),
            attachments: Vec::new(),
            blocking: false,
            gate: None,
            gates: Vec::new(),
            parts: vec![serde_json::from_value(part).unwrap()],
            together: false,
            brief: pill_proto::Brief { context: "A thread asks so its work can go on: this ask is a test fixture.".into(), ..Default::default() },
            blocks: Vec::new(),
        }),
    ))
}

fn answer(w: &mut World, ask: &AskId) {
    let member = w.member();
    w.ok(member, Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), ask: ask.clone(), part: "p1".into(), value: AnswerValue::Yes, through: "the app".into(), note: String::new(), expect_rev: None, kept_files: Default::default() }));
}

fn rank_again(w: &mut World, item: &ItemId) {
    let rank = Rank::after(&w.item(item).rank);
    let member = w.member();
    w.ok(member, Command::ItemRank(ItemRank { item: item.clone(), rank }));
}

#[test]
fn the_delta_reads_the_rows_written_since_and_names_what_the_whole_history_named() {
    let mut w = World::new();
    let project = w.project("Spring launch");
    let outcome = w.outcome(&project, "The press kit");
    let hive = w.hive(&project);
    let other = w.project("Autumn fair");
    let elsewhere = w.outcome(&other, "The stand");
    let other_hive = w.hive(&other);
    let member = w.member();
    let file = |w: &mut World, outcome: &OutcomeId, title: &str| w.file(member.clone(), item_under(outcome, title)).0;
    let early = file(&mut w, &outcome, "Book the photographer");
    let copy = file(&mut w, &outcome, "Write the press release copy");
    let pages = file(&mut w, &outcome, "Lay out the brochure pages");
    let print = file(&mut w, &outcome, "Print fifty copies of the kit");
    let reopened = file(&mut w, &outcome, "Order the banner stand");
    let theirs = file(&mut w, &elsewhere, "Rent a table for the fair");

    // Before the last check-in: closed, and an ask answered.
    w.close(&early, "booked");
    let before = raise(&mut w, &hive, "May we hire Sam?");
    answer(&mut w, &before);
    let since = w.store.revision();

    // After it: the one closed before is only written again, never closed.
    rank_again(&mut w, &early);
    w.pass(1_000);
    w.close(&pages, "laid out");
    w.ok(member.clone(), Command::ItemDrop(ItemNote { retention_sources: Default::default(), item: copy.clone(), note: "the agency writes it".into() }));
    w.close(&theirs, "rented");
    w.close(&print, "printed");
    // Written again after its close: named once, where it was first closed.
    rank_again(&mut w, &pages);
    // Closed, then reopened: open now, so not named.
    w.close(&reopened, "ordered");
    w.ok(member.clone(), Command::ItemReopen(ItemNote { retention_sources: Default::default(), item: reopened.clone(), note: "the wrong size".into() }));
    let after = raise(&mut w, &hive, "May we print in colour?");
    let theirs_ask = raise(&mut w, &other_hive, "May we take two tables?");
    answer(&mut w, &theirs_ask);
    answer(&mut w, &after);

    let name = |w: &World, item: &ItemId| format!("{} `{item}`", w.item(item).title);
    let ask_name = |w: &World, ask: &AskId| format!("{} `{ask}`", w.ask(ask).title);
    let (closed, closed_count, answered, answered_count) = delta(&w, &project, since);
    assert_eq!(closed, [name(&w, &pages), name(&w, &copy), name(&w, &print)], "in the order they were first closed");
    assert_eq!((closed_count, answered_count), (3, 1));
    assert_eq!(answered, [ask_name(&w, &after)]);
    assert_eq!((closed, answered), read_whole(&w, &project, since), "what reading the whole history named");

    // From the record's start: every one ever closed and answered.
    let (closed, _, answered, _) = delta(&w, &project, Revision(0));
    assert_eq!(closed, [name(&w, &early), name(&w, &pages), name(&w, &copy), name(&w, &print)]);
    assert_eq!(answered, [ask_name(&w, &before), ask_name(&w, &after)]);
    assert_eq!((closed, answered), read_whole(&w, &project, Revision(0)));

    // The other project's are its own.
    let (closed, _, answered, _) = delta(&w, &other, Revision(0));
    assert_eq!((closed, answered), (vec![name(&w, &theirs)], vec![ask_name(&w, &theirs_ask)]));

    // Since now: nothing.
    let now = w.store.revision();
    let (closed, closed_count, answered, answered_count) = delta(&w, &project, now);
    assert!(closed.is_empty() && answered.is_empty() && closed_count == 0 && answered_count == 0);
}

/// `sql` with its placeholders (`?1`, `?2`, ...) given these values, for
/// [`SqliteStore::explain`], which binds none.
fn with_values(sql: &str, values: &[&str]) -> String {
    let mut out = sql.to_owned();
    for (n, value) in values.iter().enumerate().rev() {
        out = out.replace(&format!("?{}", n + 1), value);
    }
    assert!(!out.contains('?'), "{out} has a placeholder left");
    out
}

#[test]
fn the_delta_never_reads_the_whole_history() {
    let store = SqliteStore::in_memory().unwrap();
    let [closed, answered, first] = SqliteStore::check_in_delta_sql();
    let plan = store.explain(&with_values(&first, &["'item'", "'itm_01M9N98YRPXRHGZC5YDZWQ6HQH'", "5"])).expect("a plan");
    assert!(plan.contains("SEARCH events USING INDEX events_row") || plan.contains("SEARCH events USING COVERING INDEX events_row"), "{plan}");
    assert!(!plan.contains("SCAN events"), "{plan}");
    let project = "'prj_01M9N98YRPXRHGZC5YDZWQ6HQH'";
    let plan = store.explain(&with_values(&closed, &[project, "5"])).expect("a plan");
    assert!(plan.contains("SEARCH r_item") && !plan.contains("SCAN r_item"), "{plan}");
    let plan = store.explain(&with_values(&answered, &[project, "5"])).expect("a plan");
    assert!(plan.contains("SEARCH r_ask") && !plan.contains("SCAN r_ask"), "{plan}");
}

/// The claims lapsed or reclaimed and the items stuck since the last
/// check-in are read down an index on each side of the join: never every
/// event of the history, nor every item.
#[test]
fn the_lost_claims_and_stuck_items_are_read_by_index() {
    let store = SqliteStore::in_memory().unwrap();
    let sql = SqliteStore::check_in_item_events_sql();
    let plan = store.explain(&with_values(&sql, &["5", "'item'", "'prj_01M9N98YRPXRHGZC5YDZWQ6HQH'"])).expect("a plan");
    assert!(plan.contains("SEARCH e USING") || plan.contains("SEARCH events USING"), "the events are searched: {plan}");
    assert!(plan.contains("SEARCH i USING") || plan.contains("SEARCH r_item USING"), "the items are searched: {plan}");
    assert!(!plan.contains("SCAN e") && !plan.contains("SCAN events") && !plan.contains("SCAN i") && !plan.contains("SCAN r_item"), "nothing read whole: {plan}");
}
