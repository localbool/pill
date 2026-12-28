//! A thread reads a hold (`record.rows`, `holds`) only when it sees every
//! item the hold holds: each that waits or waited on it, and the one that
//! releases it (`Seer::see`, `C::Holds`), as the record has it for waiting
//! on a hold and releasing it (`setting::Viewer::sees_hold`). A member's
//! hold holding work on both sides of a sealed wall is held from both
//! sides, active or released, so open work never reads its state, reason
//! or the id of the sealed item that releases it; the member reads them
//! all, and a hold a thread sees whole reads as before.
//!
//! `itm_01M9ND0CDZBMA4PXAF1CQCMB89` (`#8949` Minor 3).
//!
//! Run with `cargo test -p pill-hub --test walls sealed_mixed_hold_reads::`.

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

/// The holds `reader` reads, listed and each by its id; and the listing's
/// whole text, to look for an id it must not name.
fn holds_read(reader: &mut Client, holds: &[&String]) -> (Vec<String>, String) {
    let listed = read(reader, "record.rows", json!({ "collection": "holds" }));
    let mut seen = ids(&listed);
    let mut text = listed.to_string();
    for hold in holds {
        let one = reader.ask(json!({ "do": "read", "name": "record.rows", "args": { "collection": "holds", "id": hold } }));
        if one["ok"] == true {
            for id in ids(&one["result"]) {
                if !seen.contains(&id) {
                    seen.push(id);
                }
            }
        }
        text.push_str(&one.to_string());
    }
    (seen, text)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_hold_across_a_sealed_wall_is_read_by_neither_side() {
    let scratch = Scratch::new("sealed-mixed-holds");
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
    let open_thread = member.created("thread.create", json!({ "project": launch, "title": "Print run" }));
    let sealed_thread = member.created("thread.create", json!({ "project": client_a, "title": "Clause review" }));

    let open = filed(&mut member, json!({ "project": launch, "title": "Order the paper" }));
    let open_releasing = filed(&mut member, json!({ "project": launch, "title": "Book the printer" }));
    // The member holds this one, so no worker is opened to place it: the
    // thread's `wait.add`s below can only be refused for the hold they name.
    let open_late = filed(&mut member, json!({ "project": launch, "title": "Proof the posters", "holder": { "kind": "member", "member": owner } }));
    let late = read(&mut member, "record.rows", json!({ "collection": "items", "id": open_late, "view": "full" }));
    assert_eq!(ids(&late), [open_late.as_str()], "{late}");
    assert_eq!(late["rows"][0]["placing"], Value::Null, "no worker places what the member holds: {late}");
    let sealed_item = filed(&mut member, json!({ "project": client_a, "title": "Close the quarter" }));
    let sealed_releasing = filed(&mut member, json!({ "project": client_a, "title": "File the return" }));

    let set = |member: &mut Client, releases: Value, items: &[&String]| {
        member.created("hold.set", json!({ "reason": "Waiting on the auditor", "releases": releases, "items": items }))
    };
    let go = json!({ "kind": "go" });
    let by = |item: &String| json!({ "kind": "item", "item": item });

    // Holds across the wall: parking both sides; parking a sealed item until
    // an open one closes; parking an open item until a sealed one closes
    // (whose row names the sealed item); the same released; and an open
    // hold a sealed item once waited on (its wait since cleared).
    let both = set(&mut member, go.clone(), &[&open, &sealed_item]);
    let sealed_parked = set(&mut member, by(&open_releasing), &[&sealed_item]);
    let open_parked = set(&mut member, by(&sealed_releasing), &[&open]);
    let released = set(&mut member, by(&sealed_releasing), &[&open]);
    member.done("hold.release", json!({ "hold": released }));
    let cleared = set(&mut member, go.clone(), &[&open_late]);
    member.done("wait.add", json!({ "waiter": { "kind": "item", "item": sealed_item }, "on": { "kind": "hold", "hold": cleared } }));
    member.done("wait.remove", json!({ "waiter": { "kind": "item", "item": sealed_item }, "on": { "kind": "hold", "hold": cleared } }));

    // Each side's own hold, read whole by its side.
    let open_hold = set(&mut member, go.clone(), &[&open]);
    let open_by_open = set(&mut member, by(&open_releasing), &[&open_late]);
    let sealed_hold = set(&mut member, go.clone(), &[&sealed_item]);

    let mixed = [&both, &sealed_parked, &open_parked, &released, &cleared];
    let every: Vec<&String> = mixed.iter().copied().chain([&open_hold, &open_by_open, &sealed_hold]).collect();

    // The member reads every hold.
    let (all, _) = holds_read(&mut member, &every);
    for hold in &every {
        assert!(all.contains(hold), "the member reads {hold}: {all:?}");
    }

    // The open project's thread reads its own holds, none across the wall,
    // and nothing names the sealed items.
    let mut reader = connect_thread(&hub, &ThreadId::parse(&open_thread).unwrap(), t0);
    let (seen, text) = holds_read(&mut reader, &every);
    assert!(seen.contains(&open_hold), "the open thread reads its project's hold: {seen:?}");
    assert!(seen.contains(&open_by_open), "the open thread reads its project's hold released by its item: {seen:?}");
    for hold in mixed.iter().chain([&&sealed_hold]) {
        assert!(!seen.contains(hold), "the open thread read a hold across the wall ({hold}): {seen:?}");
        assert!(!text.contains(hold.as_str()), "the open thread was told of {hold}: {text}");
    }
    for item in [&sealed_item, &sealed_releasing] {
        assert!(!text.contains(item.as_str()), "a hold row told the open thread of sealed item {item}: {text}");
    }

    // The sealed compartment's thread reads its own hold, none across the
    // wall, and nothing names the open items.
    let mut vault = connect_thread(&hub, &ThreadId::parse(&sealed_thread).unwrap(), t0);
    let (seen, text) = holds_read(&mut vault, &every);
    assert!(seen.contains(&sealed_hold), "the sealed thread reads its compartment's hold: {seen:?}");
    for hold in mixed.iter().chain([&&open_hold, &&open_by_open]) {
        assert!(!seen.contains(hold), "the sealed thread read a hold across the wall ({hold}): {seen:?}");
        assert!(!text.contains(hold.as_str()), "the sealed thread was told of {hold}: {text}");
    }
    for item in [&open, &open_releasing, &open_late] {
        assert!(!text.contains(item.as_str()), "a hold row told the sealed thread of open item {item}: {text}");
    }

    // What it reads, it acts on alike: the open thread waiting on a hold
    // across the wall is told there is no such hold, as for one not there.
    let ghost = "hld_01JD0000000000000000000000";
    let wait = |hold: &str| json!({ "waiter": { "kind": "item", "item": open_late }, "on": { "kind": "hold", "hold": hold } });
    let refused_ghost = reader.cmd("wait.add", wait(ghost)).expect_err("waiting on a hold that is not there");
    assert_eq!(refused_ghost["rejected"]["why"], "not_found", "refused for the hold, not for the item: {refused_ghost}");
    for hold in mixed {
        let refused = reader.cmd("wait.add", wait(hold)).expect_err("waiting on a hold across the wall");
        assert_eq!(
            refused.to_string().replace(hold.as_str(), ghost),
            refused_ghost.to_string(),
            "waiting on {hold} reads unlike waiting on a hold that is not there"
        );
    }
}
