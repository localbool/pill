//! Notes on a page through the hub, as a thread runs the revision loop:
//! a page is written, noted, read back with its open notes, given a new
//! version that addresses them, and read back with each note addressed.
//! A thread of another project reads it but neither notes it nor
//! addresses its notes.
//!
//! Run with `cargo test -p pill-hub --test memory page_notes::`.

use crate::common;

use std::sync::Arc;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::ThreadId;
use pill_record::RecordStore;
use serde_json::{json, Value};

/// A client speaking as a thread, with the token the hub gave it.
fn as_thread(hub: &Hub, thread: &str, now: i64) -> Client {
    connect_thread(hub, &ThreadId::parse(thread).unwrap(), now)
}

fn read(client: &mut Client, name: &str, args: Value) -> Result<Value, Value> {
    let answer = client.ask(json!({ "do": "read", "name": name, "args": args }));
    if answer["ok"] == true {
        Ok(answer["result"].clone())
    } else {
        Err(answer)
    }
}

fn note_ids(read: &Value) -> Vec<String> {
    read["notes"].as_array().unwrap().iter().map(|n| n["id"].as_str().unwrap().to_owned()).collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_thread_reads_a_pages_notes_and_addresses_them_in_a_new_version() {
    let scratch = Scratch::new("page-notes");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let t0 = 1_900_000_000_000;
    let clock = Arc::new(ManualClock::at(t0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));

    let launch = member.created("project.create", json!({ "name": "Launch" }));
    let billing = member.created("project.create", json!({ "name": "Billing" }));
    let writer = member.created("thread.create", json!({ "project": launch, "title": "Write the plan" }));
    let outsider = member.created("thread.create", json!({ "project": billing, "title": "Fix invoices" }));
    let mut agent = as_thread(&hub, &writer, t0);
    let mut other = as_thread(&hub, &outsider, t0);

    // The thread writes version 1.
    let first = "# Launch plan\n\nShip in the spring.";
    let page = agent.created("page.create", json!({ "title": "launch-plan.md", "kind": "markdown", "content": first }));
    let fresh = read(&mut agent, "page.read", json!({ "page": page })).unwrap();
    assert_eq!(fresh["notes"], json!([]), "{fresh}");
    assert_eq!(fresh["open_notes"], 0);

    // The member asks for changes on version 1; the thread notes it too.
    let week = member.created("note.add", json!({ "page": page, "version": 1, "kind": "highlight", "anchor": "{\"line\":3}", "body": "Say which week." }));
    let owner_note = agent.created("note.add", json!({ "page": page, "kind": "text", "body": "Add who owns each step." }));
    assert!(member.cmd("note.add", json!({ "page": page, "version": 1, "kind": "text", "body": "   " })).is_err(), "an empty note was kept");
    assert!(member.cmd("note.add", json!({ "page": page, "version": 7, "kind": "text", "body": "On no version" })).is_err());
    assert!(other.cmd("note.add", json!({ "page": page, "kind": "text", "body": "From another project" })).is_err(), "a thread noted another project's page");
    // It reads an open project's page, notes and all (sight is wider than
    // writing), and writes no note on it.
    assert_eq!(note_ids(&read(&mut other, "page.read", json!({ "page": page })).unwrap()).len(), 2);

    let noted = read(&mut agent, "page.read", json!({ "page": page })).unwrap();
    assert_eq!(note_ids(&noted), vec![week.clone(), owner_note.clone()], "{noted}");
    assert_eq!(noted["open_notes"], 2);
    let first_note = &noted["notes"][0];
    assert_eq!(first_note["version"], 1);
    assert_eq!(first_note["kind"], "highlight");
    assert_eq!(first_note["anchor"], "{\"line\":3}");
    assert_eq!(first_note["body"], "Say which week.");
    assert_eq!(first_note["state"], "open");
    assert_eq!(first_note["by"]["kind"], "member", "{first_note}");
    assert!(first_note.get("addressed").is_none());
    assert_eq!(noted["notes"][1]["by"]["thread"], writer.as_str());

    // Version 2 addresses them.
    let second = "# Launch plan\n\nShip in week 3 of April. Ada owns the copy.";
    agent.done("page.add_version", json!({ "page": page, "content": second }));
    let done = agent.done("note.address", json!({ "note": week, "version": 2, "how": "Week 3 of April." }));
    assert_eq!(done["output"]["kind"], "done", "{done}");
    agent.done("note.address", json!({ "note": owner_note }));
    assert!(other.cmd("note.address", json!({ "note": week })).is_err());
    // Asked again, it is skipped.
    let again = agent.done("note.address", json!({ "note": week, "version": 2 }));
    assert_eq!(again["output"]["kind"], "skipped", "{again}");

    let revised = read(&mut agent, "page.read", json!({ "page": page })).unwrap();
    assert_eq!(revised["version"], 2);
    assert_eq!(revised["content"], second);
    assert_eq!(revised["open_notes"], 0, "{revised}");
    for note in revised["notes"].as_array().unwrap() {
        assert_eq!(note["state"], "addressed", "{note}");
        assert_eq!(note["version"], 1, "a note stays on the version it was added to");
        assert_eq!(note["addressed"]["version"], 2, "{note}");
        assert_eq!(note["addressed"]["by"]["thread"], writer.as_str());
    }
    assert_eq!(revised["notes"][0]["addressed"]["how"], "Week 3 of April.");
    // Reading version 1 still gives every note.
    let earlier = read(&mut agent, "page.read", json!({ "page": page, "version": 1 })).unwrap();
    assert_eq!((earlier["content"].as_str(), note_ids(&earlier).len()), (Some(first), 2));
    // The member reads them the same way.
    let seen = member.get("read", json!({ "name": "page.read", "args": { "page": page } }));
    assert_eq!(note_ids(&seen), vec![week, owner_note]);
}

/// A sealed helper's page and its notes are its compartment's: an open
/// thread outside projects neither reads nor notes it, the helper reads
/// its notes and dismisses one without a new version.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_sealed_pages_notes_stay_in_and_a_dismissed_note_is_not_open() {
    let scratch = Scratch::new("page-notes-sealed");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let t0 = 1_900_000_000_000;
    let clock = Arc::new(ManualClock::at(t0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));

    let client_a = member.created("project.create", json!({ "name": "Client A" }));
    let sealed = member.created("compartment.create", json!({ "name": "A", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": client_a, "compartment": sealed }));
    let root = member.created("thread.create", json!({ "project": client_a, "title": "Client A audit" }));
    let helper = member.created("thread.create", json!({ "title": "Looks a thing up", "parent": { "thread": root, "as": "helper" } }));
    member.harness("a-harness");
    let outside = member.created("thread.create", json!({ "title": "Open, outside projects", "harness": "a-harness" }));
    let page = member.created("page.create", json!({ "thread": helper, "title": "What the helper found", "kind": "notes", "content": "Client A's numbers" }));
    let kept = member.created("note.add", json!({ "page": page, "kind": "text", "body": "Check the totals." }));
    let wontfix = member.created("note.add", json!({ "page": page, "version": 0, "kind": "text", "body": "Use a chart." }));

    let mut open = as_thread(&hub, &outside, t0);
    let mut inside = as_thread(&hub, &helper, t0);

    let refused = read(&mut open, "page.read", json!({ "page": page })).unwrap_err();
    assert!(refused.to_string().contains("no such page"), "{refused}");
    assert!(!refused.to_string().contains("Check the totals"), "{refused}");
    let refused = open.cmd("note.add", json!({ "page": page, "kind": "text", "body": "Peek" })).unwrap_err();
    assert!(refused.to_string().contains("not_found") || refused.to_string().contains("no such") || refused.to_string().contains("does not exist"), "{refused}");
    assert!(open.cmd("note.address", json!({ "note": kept, "outcome": "dismissed" })).is_err());

    let seen = read(&mut inside, "page.read", json!({ "page": page })).unwrap();
    assert_eq!(note_ids(&seen), vec![kept.clone(), wontfix.clone()]);
    assert_eq!(seen["open_notes"], 2);
    // Dismissed on version 1, with no version 2.
    let done = inside.done("note.address", json!({ "note": wontfix, "outcome": "dismissed", "how": "A table reads better." }));
    assert_eq!(done["output"]["kind"], "done", "{done}");
    let again = inside.done("note.address", json!({ "note": wontfix }));
    assert_eq!(again["output"]["kind"], "skipped", "{again}");
    let after = read(&mut inside, "page.read", json!({ "page": page })).unwrap();
    assert_eq!(after["version"], 1);
    assert_eq!(after["open_notes"], 1, "{after}");
    let dismissed = &after["notes"][1];
    assert_eq!(dismissed["state"], "dismissed", "{dismissed}");
    assert_eq!(dismissed["addressed"]["version"], 1);
    assert_eq!(dismissed["addressed"]["how"], "A table reads better.");
    assert_eq!(dismissed["addressed"]["by"]["thread"], helper.as_str());
    assert_eq!(after["notes"][0]["state"], "open");
}

/// A long drawing is read by a thread as its outline and by the member
/// whole, and a client's page read over sync carries the notes, with a
/// revision as new as they are.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_thread_reads_a_long_drawing_short_and_a_client_reads_every_note() {
    let scratch = Scratch::new("page-notes-drawn");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let t0 = 1_900_000_000_000;
    let clock = Arc::new(ManualClock::at(t0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let needs = hub.needs();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    let launch = member.created("project.create", json!({ "name": "Launch" }));
    let writer = member.created("thread.create", json!({ "project": launch, "title": "Write the plan" }));
    let mut agent = as_thread(&hub, &writer, t0);
    let page = agent.created("page.create", json!({ "title": "plan.md", "kind": "markdown", "content": "# Plan" }));

    let points: Vec<[f64; 2]> = (0..300).map(|i| [0.2 + f64::from(i) / 1000.0, 0.4]).collect();
    let drawn = json!({ "on": "image", "name": "plan.md", "shape": { "shape": "path", "points": points } }).to_string();
    assert!(drawn.len() > 2048);
    let pin = json!({ "on": "image", "name": "plan.md", "shape": { "shape": "pin", "x": 0.5, "y": 0.5 } }).to_string();
    let long = member.created("note.add", json!({ "page": page, "kind": "draw", "anchor": drawn, "body": "Circle this" }));
    member.created("note.add", json!({ "page": page, "kind": "draw", "anchor": pin, "body": "" }));

    let as_thread_reads = read(&mut agent, "page.read", json!({ "page": page })).unwrap();
    let short: Value = serde_json::from_str(as_thread_reads["notes"][0]["anchor"].as_str().unwrap()).unwrap();
    assert_eq!(short["truncated"], true, "{short}");
    assert_eq!(short["points"], 300);
    assert_eq!(short["shape"], "path");
    assert_eq!(as_thread_reads["notes"][1]["anchor"], pin.as_str(), "a short drawing is read whole");
    let as_member_reads = member.get("read", json!({ "name": "page.read", "args": { "page": page } }));
    assert_eq!(as_member_reads["notes"][0]["anchor"], drawn.as_str(), "the member reads it whole");
    assert_eq!(as_member_reads["open_notes"], 2);

    // Over sync, as the app reads a page.
    let text = needs.rows.page(pill_proto::PageId::parse(&page).unwrap(), None).await.unwrap().expect("the page");
    assert_eq!(text.notes.len(), 2);
    assert_eq!(text.open_notes, 2);
    assert_eq!(text.notes[0].id.as_str(), long);
    assert_eq!(text.notes[0].anchor, drawn, "a client is the member's: whole");
    let at = hub.record.read(|store| Ok(store.revision())).await.unwrap();
    assert_eq!(text.rev, at, "as new as the notes");
    agent.done("note.address", json!({ "note": long, "outcome": "dismissed" }));
    let text = needs.rows.page(pill_proto::PageId::parse(&page).unwrap(), Some(1)).await.unwrap().unwrap();
    assert_eq!(text.open_notes, 1);
    assert_eq!(text.notes[0].state, pill_proto::NoteState::Dismissed);
    let frame: pill_proto::client::PageRead = serde_json::from_value(json!({ "req": 1, "rev": 3, "page": text.page, "version": 1, "content": "# Plan" })).unwrap();
    assert!(frame.notes.is_empty() && frame.open_notes == 0, "an older hub's frame reads with no notes");
}

/// Any long anchor, not a drawing's alone, is read by a thread short and by
/// the member whole: a highlight's element (its HTML and styles) and a text
/// note's own words.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_thread_reads_any_long_anchor_short_and_the_member_whole() {
    let scratch = Scratch::new("page-notes-long");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let t0 = 1_900_000_000_000;
    let clock = Arc::new(ManualClock::at(t0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    let launch = member.created("project.create", json!({ "name": "Launch" }));
    let writer = member.created("thread.create", json!({ "project": launch, "title": "Write the plan" }));
    let mut agent = as_thread(&hub, &writer, t0);
    let page = agent.created("page.create", json!({ "title": "plan.md", "kind": "markdown", "content": "# Plan\n\nWe ship in the spring." }));

    let styles: serde_json::Map<String, Value> = (0..40).map(|i| (format!("prop-{i}"), Value::from("v".repeat(20)))).collect();
    let element = json!({ "on": "element", "name": "plan.md", "page": page, "version": 1, "selector": "div > p", "html": format!("<p>{}</p>", "word ".repeat(600)), "styles": styles, "quote": "We ship in the spring." }).to_string();
    assert!(element.len() > 3000);
    let words = "the paragraph about the spring launch ".repeat(80);
    assert!(words.len() > 2048);
    member.created("note.add", json!({ "page": page, "kind": "highlight", "anchor": element, "body": "Which week?" }));
    member.created("note.add", json!({ "page": page, "kind": "text", "anchor": words, "body": "Shorter" }));

    let read_by_thread = read(&mut agent, "page.read", json!({ "page": page })).unwrap();
    let short: Value = serde_json::from_str(read_by_thread["notes"][0]["anchor"].as_str().unwrap()).unwrap();
    assert_eq!(short["on"], "element");
    assert_eq!(short["selector"], "div > p");
    assert_eq!(short["quote"], "We ship in the spring.");
    assert_eq!(short["version"], 1);
    assert!(short.get("styles").is_none(), "{short}");
    assert!(short["html"].as_str().unwrap().chars().count() <= 301, "{short}");
    assert_eq!(short["truncated"], true);
    assert_eq!(short["bytes"], element.len());
    let text: Value = serde_json::from_str(read_by_thread["notes"][1]["anchor"].as_str().unwrap()).unwrap();
    assert_eq!(text, json!({ "bytes": words.len(), "truncated": true }));
    for n in read_by_thread["notes"].as_array().unwrap() {
        assert!(n["anchor"].as_str().unwrap().len() <= 2048, "{n}");
    }

    let read_by_member = member.get("read", json!({ "name": "page.read", "args": { "page": page } }));
    assert_eq!(read_by_member["notes"][0]["anchor"], element.as_str(), "the member reads it whole");
    assert_eq!(read_by_member["notes"][1]["anchor"], words.as_str());
}
