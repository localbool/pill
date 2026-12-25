//! The hub's socket never answers with the whole record: `events`, `rows`,
//! `changes` and `follow` give a page of at most `limit`, and say where the
//! next one starts. One `events` from revision 0, on a record of gigabytes,
//! took the hub's machine out of memory.
//!
//! Run with `cargo test -p pill-hub --test link socket_paging::`.
#![cfg(unix)]

use crate::common;

use std::collections::BTreeSet;
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::sync::Arc;
use std::time::Duration;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::{Change, Event, Revision, RowKind, SyncCollection};
use pill_record::RecordStore as _;
use serde_json::{json, Value};

/// How many events one change of the history is seeded with: more than an
/// answer holds when it is asked for no `limit`.
const SEEDED: usize = 1_200;

/// A hub on a record with one change of [`SEEDED`] events in its history,
/// and a few projects and outcomes made after.
async fn started(name: &str) -> (Scratch, Hub, Client, Value) {
    let scratch = Scratch::new(name);
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(1_900_000_000_000));
    let config = Config::at(&data);
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    rusqlite::Connection::open(config.record_path())
        .unwrap()
        .execute_batch(&format!(
            "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < {SEEDED}) \
             INSERT INTO events (seq, rev, at, actor, cause, kind, row_kind, row_id, detail) \
             SELECT at.seq + i, at.rev + 1, 1, '{{\"kind\":\"hub\"}}', NULL, 'item.renewed', 'item', 'itm_gone', '{{}}' \
             FROM n, (SELECT MAX(seq) AS seq, MAX(rev) AS rev FROM events) AS at"
        ))
        .unwrap();
    let hub = Hub::start(config, clock).await.unwrap();
    let who = json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() });
    let mut member = Client::connect(&hub.config.socket, who.clone());
    let project = member.created("project.create", json!({ "name": "Launch" }));
    for n in 0..7 {
        member.created("outcome.create", json!({ "project": project, "title": format!("Outcome {n}") }));
    }
    (scratch, hub, member, who)
}

fn events_in(value: &Value) -> Vec<Event> {
    serde_json::from_value(value.clone()).unwrap()
}

/// What a change is of, and as of when: enough to tell each from the others.
fn named(changes: &[Change]) -> Vec<(Revision, String)> {
    changes.iter().map(|change| (change.rev(), change.row_ref().to_string())).collect()
}

/// The connection of a follower, from its first line on.
struct Follower(BufReader<UnixStream>);

impl Follower {
    fn start(hub: &Hub, who: &Value, mut request: Value) -> Follower {
        let mut stream = UnixStream::connect(&hub.config.socket).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(30))).unwrap();
        request["do"] = json!("follow");
        request["as"] = who.clone();
        writeln!(stream, "{request}").unwrap();
        Follower(BufReader::new(stream))
    }

    fn line(&mut self) -> Value {
        let mut line = String::new();
        self.0.read_line(&mut line).expect("a line of the feed");
        serde_json::from_str(&line).unwrap_or_else(|err| panic!("{err}: {line:?}"))
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn events_are_answered_a_page_at_a_time() {
    let (_scratch, hub, mut member, _) = started("socket-paging-events").await;
    let want = hub.record.read(|store| store.events_since(Revision::ZERO)).await.unwrap();
    assert!(want.len() > SEEDED);

    // As every caller before `limit` was asks: an array still, now bounded.
    let first = member.ask(json!({ "do": "events" }));
    assert_eq!(first["ok"], true);
    let events = events_in(&first["result"]);
    assert_eq!((events.as_slice(), &first["has_more"]), (&want[..1_000], &json!(true)));
    let last = events.last().unwrap();
    assert_eq!((&first["next_rev"], &first["next_seq"]), (&json!(last.rev), &json!(last.seq)));
    assert_eq!(want[1_000].rev, last.rev, "the page ends inside a change");

    for limit in [1_usize, 7, 1_000, 5_000] {
        // From just before the seeded change, so pages of one are not many.
        let from = if limit == 1 { want[want.len() - 40].rev } else { Revision::ZERO };
        let want: Vec<&Event> = want.iter().filter(|event| event.rev > from).collect();
        let (mut got, mut request) = (Vec::new(), json!({ "do": "events", "rev": from, "limit": limit }));
        loop {
            let page = member.ask(request.clone());
            assert_eq!(page["ok"], true, "{page}");
            let events = events_in(&page["result"]);
            assert!(events.len() <= limit);
            got.extend(events);
            if page["has_more"] == false {
                assert!(page.get("next_rev").is_none() && page.get("next_seq").is_none(), "{}", page["next_rev"]);
                break;
            }
            request["rev"] = page["next_rev"].clone();
            request["after_seq"] = page["next_seq"].clone();
        }
        // The hub's own ticks may have added to it since.
        assert!(got.len() >= want.len(), "pages of {limit}");
        assert!(got.iter().zip(&want).all(|(got, want)| got == *want), "pages of {limit}");
        assert!(got.windows(2).all(|two| two[1].seq == two[0].seq + 1), "pages of {limit}: one dropped or given twice");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn rows_and_changes_are_answered_a_page_at_a_time() {
    let (_scratch, hub, mut member, _) = started("socket-paging-rows").await;

    let want: Vec<String> = hub.record.read(|store| store.rows(RowKind::Outcome)).await.unwrap().iter().map(|row| row.key()).collect();
    assert!(want.len() >= 7);
    let (mut got, mut request) = (Vec::new(), json!({ "do": "rows", "kind": "outcome", "limit": 3 }));
    loop {
        let page = member.ask(request.clone());
        assert_eq!(page["ok"], true, "{page}");
        let ids: Vec<String> = page["result"].as_array().unwrap().iter().map(|row| row["row"]["id"].as_str().unwrap().to_owned()).collect();
        assert!(ids.len() <= 3);
        got.extend(ids);
        if page["has_more"] == false {
            assert!(page.get("next_after").is_none(), "{page}");
            break;
        }
        assert_eq!(page["next_after"], json!(got.last().unwrap()));
        request["after"] = page["next_after"].clone();
    }
    assert_eq!(got, want);
    // The one workspace row, as `review-link` reads it.
    let workspace = member.ask(json!({ "do": "rows", "kind": "workspace" }));
    assert!(workspace["result"][0]["row"]["connection"].is_object(), "{workspace}");

    let (head, want) = hub
        .record
        .read(|store| {
            let mut all = Vec::new();
            for collection in SyncCollection::ALL {
                all.extend(store.changes_since(collection, Revision::ZERO)?);
            }
            Ok((store.revision(), all))
        })
        .await
        .unwrap();
    let want: BTreeSet<(Revision, String)> = named(&want).into_iter().collect();
    let (mut got, mut at, mut pages) = (Vec::new(), 0, 0);
    loop {
        let page = member.ask(json!({ "do": "changes", "rev": at, "limit": 5 }));
        assert_eq!(page["ok"], true, "{page}");
        let changes: Vec<Change> = serde_json::from_value(page["result"]["changes"].clone()).unwrap();
        let upto = page["result"]["rev"].as_u64().unwrap();
        let revs: BTreeSet<Revision> = changes.iter().map(|change| change.rev()).collect();
        assert!(changes.len() <= 5 || revs.len() == 1, "{} changes of {} revisions", changes.len(), revs.len());
        assert!(revs.iter().all(|rev| rev.0 > at && rev.0 <= upto), "{revs:?} from {at} to {upto}");
        assert!(page["result"]["head_rev"].as_u64().unwrap() >= upto);
        got.extend(named(&changes));
        (at, pages) = (upto, pages + 1);
        if page["result"]["has_more"] == false {
            assert_eq!(page["result"]["rev"], page["result"]["head_rev"]);
            break;
        }
    }
    assert!(pages > 2 && at >= head.0, "{pages} pages, to {at} of {head:?}");
    let once: BTreeSet<(Revision, String)> = got.iter().cloned().collect();
    assert_eq!(once.len(), got.len(), "a change given twice");
    assert!(want.iter().all(|change| once.contains(change) || once.iter().any(|(rev, row)| *row == change.1 && *rev > change.0)), "a change dropped");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_page_past_the_most_is_refused() {
    let (_scratch, _hub, mut member, _) = started("socket-paging-refused").await;
    for verb in [json!({ "do": "events" }), json!({ "do": "rows", "kind": "outcome" }), json!({ "do": "changes" }), json!({ "do": "follow", "events": true })] {
        for limit in [json!(0), json!(5_001), json!(-1), json!(2.5), json!("10")] {
            let mut request = verb.clone();
            request["limit"] = limit.clone();
            // A refused `follow` leaves the connection as it was.
            let answer = member.ask(request);
            assert_eq!(answer["ok"], false, "{verb} with {limit}: {answer}");
            assert!(answer["error"].as_str().unwrap().contains("1..=5000"), "{answer}");
        }
        if verb["do"] != "follow" {
            let mut request = verb.clone();
            request["limit"] = json!(5_000);
            assert_eq!(member.ask(request)["ok"], true, "{verb}");
        }
    }
    // Nor is a place that is none read as the record's start: it would be
    // answered with the first page, over and over.
    for verb in [json!({ "do": "events" }), json!({ "do": "changes" }), json!({ "do": "follow", "events": true })] {
        for rev in [json!("7"), json!(-1), json!(2.5), json!(true)] {
            let mut request = verb.clone();
            request["rev"] = rev.clone();
            let answer = member.ask(request);
            assert_eq!(answer["ok"], false, "{verb} from {rev}: {answer}");
            assert!(answer["error"].as_str().unwrap().contains("`rev`"), "{answer}");
        }
    }
    for request in [json!({ "do": "events", "after_seq": 7 }), json!({ "do": "events", "after_seq": 7, "rev": null })] {
        let answer = member.ask(request);
        assert_eq!(answer["ok"], false, "{answer}");
        assert!(answer["error"].as_str().unwrap().contains("next_rev"), "{answer}");
    }
    assert_eq!(member.ask(json!({ "do": "events", "rev": 0, "after_seq": 7 }))["ok"], true);
    assert_eq!(member.ask(json!({ "do": "events", "rev": 0, "after_seq": "7" }))["ok"], false);
    assert_eq!(member.ask(json!({ "do": "rows", "kind": "outcome", "after": 7 }))["ok"], false);
}

/// A follower from the start is caught up a page a line, with no change made
/// to nudge it on, and then told what happens next; at every line, all up to
/// its `rev` has been sent.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_follower_is_caught_up_page_by_page() {
    const LIMIT: usize = 100;
    let (_scratch, hub, mut member, who) = started("socket-paging-follow").await;
    let want = hub.record.read(|store| store.events_since(Revision::ZERO)).await.unwrap();
    let mut follower = Follower::start(&hub, &who, json!({ "rev": 0, "events": true, "limit": LIMIT }));
    let (mut events, mut changes, mut lines, mut rev) = (Vec::<Event>::new(), Vec::<Change>::new(), 0, 0);
    let mut take = |line: &Value| {
        assert_eq!(line["ok"], true, "{line}");
        let page = events_in(&line["events"]);
        let changed: Vec<Change> = serde_json::from_value(line["changes"].clone()).unwrap();
        assert!(page.len() <= LIMIT, "{} events in a line", page.len());
        assert!(changed.len() <= LIMIT || changed.iter().all(|change| change.rev() == changed[0].rev()));
        events.extend(page);
        changes.extend(changed);
        let at = line["rev"].as_u64().unwrap();
        assert!(at >= rev, "a line's revision goes back: {at} after {rev}");
        rev = at;
        lines += 1;
        // A caller that follows again from here has missed nothing.
        assert!(want.iter().filter(|event| event.rev.0 <= at).all(|event| events.get(event.seq as usize - 1) == Some(event)), "at {at}, an event is missing");
        (events.clone(), changes.clone(), lines)
    };
    loop {
        let line = follower.line();
        take(&line);
        if line["has_more"] == false {
            break;
        }
    }
    // What happens next is told as it does.
    let project = member.get("rows", json!({ "kind": "project" }))[0]["row"]["id"].clone();
    let made = member.created("outcome.create", json!({ "project": project, "title": "Told live" }));
    let (events, changes, lines) = loop {
        let line = follower.line();
        let so_far = take(&line);
        if line["events"].to_string().contains(&made) {
            break so_far;
        }
    };
    assert!(lines > SEEDED / LIMIT, "{lines} lines");
    assert!(events.windows(2).all(|two| two[1].seq == two[0].seq + 1), "an event dropped or given twice");
    let named = named(&changes);
    assert_eq!(named.iter().collect::<BTreeSet<_>>().len(), named.len(), "a change given twice");
    assert!(named.iter().any(|(_, row)| row.contains(&made)));
}

/// A caller that asks from past the record's revision (its record was put
/// back to an earlier one) is told where the record is, and then of every
/// change and event from there.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_follower_from_past_the_record_is_told_what_happens_next() {
    let (_scratch, hub, mut member, who) = started("socket-paging-ahead").await;
    let mut follower = Follower::start(&hub, &who, json!({ "rev": 1_000_000, "events": true }));
    let first = follower.line();
    assert!(first["rev"].as_u64().unwrap() < 1_000_000, "{first}");
    assert_eq!((&first["events"], &first["has_more"]), (&json!([]), &json!(false)));
    let made = member.created("project.create", json!({ "name": "After" }));
    loop {
        let line = follower.line();
        if line["events"].to_string().contains(&made) {
            assert!(line["changes"].to_string().contains(&made), "{line}");
            break;
        }
    }
}

/// A caller that reads a line and goes (`| head`) ends its follow, and the
/// hub answers everyone else as before.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_follower_that_goes_away_part_way_is_let_go() {
    let (_scratch, hub, mut member, who) = started("socket-paging-gone").await;
    for _ in 0..8 {
        let mut follower = Follower::start(&hub, &who, json!({ "rev": 0, "events": true, "limit": 1 }));
        assert_eq!(follower.line()["has_more"], true);
    }
    assert_eq!(member.ask(json!({ "do": "events", "limit": 1 }))["ok"], true);
    member.created("project.create", json!({ "name": "After" }));
}
