//! A thread reads an item only where the record lets it act on it: by the
//! item's project and by the thread that owes it (`Seer::item`,
//! `resolve_one`'s `owned_seen`, `items.closed`), strictly, as
//! `setting::guard`'s `Viewer` decides it. An open project's item owed by
//! a straddler (an open project's helper under a sealed root) is held from
//! the open project's threads in `record.rows`, `entities.resolve` and
//! `items.closed`, and so is every ask, wake and hold about it, while the
//! member sees them all; an open project's item, and one whose owing thread
//! was removed, stay seen. The straddler itself sees no item of its own
//! project either: it sees no project's work across its sealed side.
//!
//! `itm_01M9H24XZ6KTW1KTGK6EG45A3V` (`#6089` N1).
//!
//! A project's thread can still be one of the assistant's held
//! conversations: `Owners::step` sorts a tagged thread, one a channel
//! opened and the current assistant thread before it looks at the project,
//! and the member may move the assistant thread into a project. So
//! `items.closed` holds a project's items by their owing thread's sight
//! (`sight.threads`), not by the project alone; the tests here cover the
//! straddler's case.
//!
//! Run with `cargo test -p pill-hub --test walls sealed_item_reads_align::`.

use crate::common;

use std::sync::Arc;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::ThreadId;
use serde_json::{json, Value};

fn read(client: &mut Client, name: &str, args: Value) -> Value {
    let answer = client.ask(json!({ "do": "read", "name": name, "args": args }));
    assert_eq!(answer["ok"], true, "`{name}`: {answer}");
    answer["result"].clone()
}

fn ids(rows: &Value) -> Vec<String> {
    rows["rows"].as_array().unwrap().iter().filter_map(|row| row["id"].as_str().map(str::to_owned)).collect()
}

fn filed(member: &mut Client, args: Value) -> String {
    let done = member.done("item.file", args);
    done["output"]["item"].as_str().unwrap_or_else(|| panic!("no item: {done}")).to_owned()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_open_projects_item_owed_by_a_straddler_is_held_from_its_threads() {
    let scratch = Scratch::new("sealed-item-reads");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let t0 = 1_900_000_000_000;
    let clock = Arc::new(ManualClock::at(t0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));

    let launch = member.created("project.create", json!({ "name": "Spring launch" }));
    let client_a = member.created("project.create", json!({ "name": "Client A" }));
    let sealed = member.created("compartment.create", json!({ "name": "Clients", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": client_a, "compartment": sealed }));
    let sealed_root = member.created("thread.create", json!({ "project": client_a, "title": "Clause review" }));
    // The open project's first thread, made before the straddler, so the
    // straddler is not taken for its Hive.
    let open = member.created("thread.create", json!({ "project": launch, "title": "Print run" }));
    let straddler = member.created(
        "thread.create",
        json!({ "project": launch, "title": "Autumn notes", "parent": { "thread": sealed_root, "as": "helper" } }),
    );
    let gone = member.created("thread.create", json!({ "project": launch, "title": "Scratch" }));

    let shelf = member.created("outcome.create", json!({ "project": launch, "title": "Print" }));
    let plain = filed(&mut member, json!({ "outcome": shelf, "title": "Print quotes" }));
    let straddled = filed(&mut member, json!({ "project": launch, "thread": straddler, "title": "The clause, again" }));
    let orphaned = filed(&mut member, json!({ "project": launch, "thread": gone, "title": "Scratch work" }));
    member.done("thread.remove", json!({ "thread": gone }));

    // The member sees all three.
    let all = ids(&member.get("read", json!({ "name": "record.rows", "args": { "collection": "items" } })));
    for item in [&plain, &straddled, &orphaned] {
        assert!(all.contains(item), "the member sees {item}: {all:?}");
    }
    let resolved = member.get("read", json!({ "name": "entities.resolve", "args": { "ids": [plain, straddled, orphaned] } }));
    assert_eq!(resolved["entities"].as_object().unwrap().len(), 3, "{resolved}");

    // The open project's thread sees its project's items, and the one whose
    // owing thread is gone, but not the one a straddler owes.
    let mut reader = connect_thread(&hub, &ThreadId::parse(&open).unwrap(), t0);
    let seen = ids(&read(&mut reader, "record.rows", json!({ "collection": "items" })));
    assert!(seen.contains(&plain), "{seen:?}");
    assert!(seen.contains(&orphaned), "{seen:?}");
    assert!(!seen.contains(&straddled), "a straddler's item was read: {seen:?}");
    let one = reader.ask(json!({ "do": "read", "name": "record.rows", "args": { "collection": "items", "id": straddled } }));
    assert!(one["ok"] != true || ids(&one["result"]).is_empty(), "a straddler's item was read by its id: {one}");

    let resolved = read(&mut reader, "entities.resolve", json!({ "ids": [plain, straddled, orphaned] }));
    let mut keys: Vec<&String> = resolved["entities"].as_object().unwrap().keys().collect();
    keys.sort();
    let mut want = vec![&plain, &orphaned];
    want.sort();
    assert_eq!(keys, want, "{resolved}");
}

fn closed_ids(result: &Value) -> Vec<String> {
    result["items"].as_array().unwrap().iter().filter_map(|row| row["id"].as_str().map(str::to_owned)).collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn closed_items_and_rows_about_a_straddlers_item_are_held_from_open_threads() {
    let scratch = Scratch::new("sealed-item-closed");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let t0 = 1_900_000_000_000;
    let clock = Arc::new(ManualClock::at(t0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));

    let launch = member.created("project.create", json!({ "name": "Spring launch" }));
    let client_a = member.created("project.create", json!({ "name": "Client A" }));
    let sealed = member.created("compartment.create", json!({ "name": "Clients", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": client_a, "compartment": sealed }));
    let sealed_root = member.created("thread.create", json!({ "project": client_a, "title": "Clause review" }));
    let open = member.created("thread.create", json!({ "project": launch, "title": "Print run" }));
    let straddler = member.created(
        "thread.create",
        json!({ "project": launch, "title": "Autumn notes", "parent": { "thread": sealed_root, "as": "helper" } }),
    );
    let gone = member.created("thread.create", json!({ "project": launch, "title": "Scratch" }));

    let shelf = member.created("outcome.create", json!({ "project": launch, "title": "Print" }));
    let plain = filed(&mut member, json!({ "outcome": shelf, "title": "Print quotes" }));
    let straddled = filed(&mut member, json!({ "project": launch, "thread": straddler, "title": "The clause, again" }));
    let plain_closed = filed(&mut member, json!({ "outcome": shelf, "title": "Proofs" }));
    let straddled_closed = filed(&mut member, json!({ "project": launch, "thread": straddler, "title": "Clause 9, signed" }));
    let straddled_dropped = filed(&mut member, json!({ "project": launch, "thread": straddler, "title": "Clause 10, not needed" }));
    let orphan_closed = filed(&mut member, json!({ "project": launch, "thread": gone, "title": "Scratch work" }));
    for item in [&plain_closed, &straddled_closed, &orphan_closed] {
        member.done("item.close", json!({ "item": item, "proof": { "kind": "manual", "note": "Done." } }));
    }
    member.done("item.drop", json!({ "item": straddled_dropped, "note": "Not needed." }));
    member.done("thread.remove", json!({ "thread": gone }));

    // An ask, a wake and a hold about the straddler's open item, and the
    // same about the plain one; the ask names the open thread itself.
    let raise = |item: &str| {
        json!({
            "thread": open,
            "item": item,
            "title": "Which clause?",
            "blocking": false,
            "parts": [{ "id": "p1", "kind": "text", "question": "Which clause should it say?", "multiline": false, "required": true }]
        })
    };
    let ask_of = |done: Value| done["output"]["ask"]["id"].as_str().unwrap_or_else(|| panic!("no ask: {done}")).to_owned();
    let straddled_ask = ask_of(member.done("ask.raise", raise(&straddled)));
    let plain_ask = ask_of(member.done("ask.raise", raise(&plain)));
    let wake = |item: &str| json!({ "target": { "kind": "item", "item": item }, "due_at": t0 + 86_400_000 });
    let straddled_wake = member.created("wake.set", wake(&straddled));
    let plain_wake = member.created("wake.set", wake(&plain));
    let hold = |item: &str| json!({ "reason": "Waits for the print run", "releases": { "kind": "go" }, "items": [item] });
    let straddled_hold = member.created("hold.set", hold(&straddled));
    let plain_hold = member.created("hold.set", hold(&plain));

    // The member reads them all.
    let closed = closed_ids(&member.get("read", json!({ "name": "items.closed", "args": { "project": launch } })));
    for item in [&plain_closed, &straddled_closed, &straddled_dropped, &orphan_closed] {
        assert!(closed.contains(item), "the member reads {item} closed: {closed:?}");
    }
    for (collection, kept, plain) in [("asks", &straddled_ask, &plain_ask), ("wakes", &straddled_wake, &plain_wake), ("holds", &straddled_hold, &plain_hold)] {
        let all = ids(&member.get("read", json!({ "name": "record.rows", "args": { "collection": collection } })));
        assert!(all.contains(kept) && all.contains(plain), "the member reads every {collection}: {all:?}");
    }

    // The open project's thread reads its project's closed items, and the
    // one whose owner is gone, but none a straddler owes, closed or dropped;
    // and no ask, wake or hold about the straddler's item.
    let mut reader = connect_thread(&hub, &ThreadId::parse(&open).unwrap(), t0);
    let closed = closed_ids(&read(&mut reader, "items.closed", json!({})));
    assert!(closed.contains(&plain_closed), "{closed:?}");
    assert!(closed.contains(&orphan_closed), "{closed:?}");
    for item in [&straddled_closed, &straddled_dropped] {
        assert!(!closed.contains(item), "a straddler's closed item was read: {closed:?}");
    }
    for (collection, kept, plain) in [("asks", &straddled_ask, &plain_ask), ("wakes", &straddled_wake, &plain_wake), ("holds", &straddled_hold, &plain_hold)] {
        let seen = ids(&read(&mut reader, "record.rows", json!({ "collection": collection })));
        assert!(seen.contains(plain), "the open thread reads its own {collection}: {seen:?}");
        assert!(!seen.contains(kept), "a {collection} row about a straddler's item was read: {seen:?}");
    }

    // The straddler sees no item of its own project: not the plain one,
    // and not even its own.
    let mut straddling = connect_thread(&hub, &ThreadId::parse(&straddler).unwrap(), t0);
    let seen = ids(&read(&mut straddling, "record.rows", json!({ "collection": "items" })));
    for item in [&plain, &straddled, &plain_closed, &straddled_closed] {
        assert!(!seen.contains(item), "the straddler read {item}: {seen:?}");
    }
}
