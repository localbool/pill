//! The work registry's index through the hub's socket, as the member and as
//! threads read it (`pill-hub read threads.index`, the `threads_index`
//! tool): every filter, alone and together, words and paths a thread had
//! only before, lineage relative to the caller, keyset pages, and sealed
//! compartments kept apart in both directions, past every parent.
//!
//! Run with `cargo test -p pill-hub --test hive threads_index::`.

use crate::common;

use std::collections::BTreeSet;
use std::sync::Arc;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::ThreadId;
use serde_json::{json, Value};

const MINUTE: i64 = 60_000;

fn titles(index: &Value) -> BTreeSet<String> {
    index["threads"].as_array().unwrap().iter().map(|t| t["current"]["title"].as_str().unwrap().to_owned()).collect()
}

fn set(names: &[&str]) -> BTreeSet<String> {
    names.iter().map(|n| n.to_string()).collect()
}

fn read(client: &mut Client, args: Value) -> Value {
    client.get("read", json!({ "name": "threads.index", "args": args }))
}

/// A client speaking as a thread, with the token the hub gave it.
fn as_thread(hub: &Hub, thread: &str, now: i64) -> Client {
    connect_thread(hub, &ThreadId::parse(thread).unwrap(), now)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_index_filters_pages_and_keeps_sealed_compartments_apart() {
    let scratch = Scratch::new("threads-index");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let t0 = 1_900_000_000_000;
    let clock = Arc::new(ManualClock::at(t0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));

    let engineering = member.created("project.create", json!({ "name": "Engineering" }));
    let design = member.created("project.create", json!({ "name": "Design" }));
    let client_a = member.created("project.create", json!({ "name": "Client A" }));
    let client_b = member.created("project.create", json!({ "name": "Client B" }));
    let a = member.created("compartment.create", json!({ "name": "A", "sealed": true }));
    let b = member.created("compartment.create", json!({ "name": "B", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": client_a, "compartment": a }));
    member.done("project.set_compartment", json!({ "project": client_b, "compartment": b }));

    let make = |member: &mut Client, title: &str, desc: &str, paths: &[&str], more: Value| -> String {
        let mut args = json!({ "title": title, "short_desc": desc, "focus_paths": paths });
        for (k, v) in more.as_object().cloned().unwrap_or_default() {
            args[k] = v;
        }
        member.created("thread.create", args)
    };
    let helper = |of: &str| json!({ "thread": of, "as": "helper" });
    let root = make(&mut member, "Coordinate release", "Coordinating the 4.0 release work.", &["docs/release.md"], json!({ "project": engineering }));
    let pick = make(&mut member, "Gateway pick", "Restricting gateway pick to eligible accounts.", &["crates/gateway/src/pick.rs"], json!({ "project": engineering, "parent": helper(&root) }));
    let placement = make(&mut member, "Placement", "Placement reach filter.", &["crates/record/src/hub.rs"], json!({ "project": engineering, "parent": helper(&root) }));
    let tests = make(&mut member, "Pick tests", "Invariant tests for the gateway.", &["crates/gateway/tests/pick.rs"], json!({ "project": engineering, "parent": { "thread": pick, "as": "handoff" } }));
    let review = make(&mut member, "Design review", "Reviewing the settings screens.", &["client/app/src/settings.tsx"], json!({ "project": design }));
    let audit = make(&mut member, "Client A audit", "Auditing invoices for client A.", &["books/a/invoices.csv"], json!({ "project": client_a }));
    let audit_helper = make(&mut member, "Client A helper", "Reconciling client A's ledger.", &["books/a/ledger.csv"], json!({ "project": client_a, "parent": helper(&audit) }));
    // Outside projects, but the work of its sealed parent.
    let outside = make(&mut member, "Loose helper", "Exporting client A's rows.", &["export/rows.csv"], json!({ "parent": helper(&audit_helper) }));
    // In an open project, under a sealed root.
    let crossed = make(&mut member, "Crossed", "Open project, sealed root.", &["design/brief.md"], json!({ "project": design, "parent": helper(&audit) }));

    // Revisions: the gateway thread moves on from "pick".
    clock.set(t0 + 10 * MINUTE);
    member.done("thread.archive", json!({ "thread": review }));
    clock.set(t0 + 30 * MINUTE);
    member.done("thread.register", json!({ "thread": pick, "title": "Gateway failover", "short_desc": "Failover among eligible accounts only.", "focus_paths": ["crates/hub/src/gateway.rs"] }));
    clock.set(t0 + 40 * MINUTE);
    let late = make(&mut member, "Client B audit", "Auditing client B.", &["books/b/invoices.csv"], json!({ "project": client_b }));

    // The member sees every thread.
    let every = read(&mut member, json!({ "all_projects": true, "include_history": true }));
    assert_eq!(every["threads"].as_array().unwrap().len(), 10, "{every}");
    // Newest first: the last registered or changed.
    assert_eq!(every["threads"][0]["thread"], late);
    assert_eq!(every["threads"][1]["thread"], pick);
    let shown = every["threads"].as_array().unwrap().iter().find(|t| t["thread"] == pick).unwrap();
    assert_eq!(shown["current"]["seq"], 2);
    assert_eq!(shown["history"][0]["title"], "Gateway pick");
    assert_eq!(shown["history_total"], 2);
    assert_eq!(shown["lineage"]["root"], root);
    assert_eq!(shown["lineage"]["parent_as"], "helper");
    assert_eq!(shown["status"], "idle");
    let no_history = read(&mut member, json!({ "all_projects": true, "include_history": false, "query": "failover" }));
    assert!(no_history["threads"][0]["history"].as_array().unwrap().is_empty());
    // Left out, no history either: only how many revisions there are.
    let by_default = read(&mut member, json!({ "all_projects": true, "query": "failover" }));
    assert!(by_default["threads"][0]["history"].as_array().unwrap().is_empty(), "{by_default}");
    assert_eq!(by_default["threads"][0]["history_total"], 2);

    // Status and times.
    assert_eq!(titles(&read(&mut member, json!({ "all_projects": true, "status": "finished" }))), set(&["Design review"]));
    let between = json!({ "all_projects": true, "finished_after": t0 + 5 * MINUTE, "finished_before": "2030-03-17T18:30:00Z" });
    assert_eq!(titles(&read(&mut member, between)), set(&["Design review"]));
    assert!(titles(&read(&mut member, json!({ "all_projects": true, "finished_after": t0 + 20 * MINUTE }))).is_empty());
    assert_eq!(titles(&read(&mut member, json!({ "all_projects": true, "updated_after": t0 + 20 * MINUTE }))), set(&["Gateway failover", "Client B audit"]));
    assert_eq!(titles(&read(&mut member, json!({ "all_projects": true, "started_after": t0 + 35 * MINUTE }))), set(&["Client B audit"]));
    assert_eq!(read(&mut member, json!({ "all_projects": true, "status": "working" }))["threads"], json!([]));
    assert_eq!(read(&mut member, json!({ "all_projects": true, "status": "idle" }))["threads"].as_array().unwrap().len(), 9);
    let bad = member.ask(json!({ "do": "read", "name": "threads.index", "args": { "finished_after": "last tuesday" } }));
    assert_eq!(bad["ok"], false, "{bad}");

    // Lineage.
    let rel = |member: &mut Client, args: Value| titles(&read(member, args));
    assert_eq!(rel(&mut member, json!({ "root_thread": root })), set(&["Coordinate release", "Gateway failover", "Placement", "Pick tests"]));
    assert_eq!(rel(&mut member, json!({ "parent_thread": root })), set(&["Gateway failover", "Placement"]));
    assert_eq!(rel(&mut member, json!({ "descendant_of": root })), set(&["Gateway failover", "Placement", "Pick tests"]));
    assert_eq!(rel(&mut member, json!({ "ancestor_of": tests })), set(&["Coordinate release", "Gateway failover"]));
    assert_eq!(rel(&mut member, json!({ "descendant_of": root, "project": engineering, "query": "gateway" })), set(&["Gateway failover", "Pick tests"]));

    // Words and paths, now or before.
    assert_eq!(rel(&mut member, json!({ "all_projects": true, "query": "pick" })), set(&["Gateway failover", "Pick tests"]));
    assert_eq!(rel(&mut member, json!({ "all_projects": true, "query": "failover" })), set(&["Gateway failover"]));
    assert_eq!(rel(&mut member, json!({ "all_projects": true, "paths": ["crates/gateway/src"] })), set(&["Gateway failover"]), "a path it named only before");
    assert_eq!(rel(&mut member, json!({ "all_projects": true, "paths": ["crates/gateway"] })), set(&["Gateway failover", "Pick tests"]));
    assert_eq!(rel(&mut member, json!({ "all_projects": true, "paths": ["crates/hub"] })), set(&["Gateway failover"]));
    assert_eq!(rel(&mut member, json!({ "all_projects": true, "role": "workhorse" })), set(&[]));
    assert_eq!(read(&mut member, json!({ "all_projects": true, "role": "hive" }))["threads"].as_array().unwrap().len(), 9, "all but the one outside projects");

    // Pages: by `updated_at` then id, newest first; none twice, none left out.
    let mut seen: Vec<String> = Vec::new();
    let mut cursor: Option<String> = None;
    for _ in 0..10 {
        let mut args = json!({ "all_projects": true, "limit": 3 });
        if let Some(c) = &cursor {
            args["cursor"] = json!(c);
        }
        let page = read(&mut member, args);
        seen.extend(page["threads"].as_array().unwrap().iter().map(|t| t["thread"].as_str().unwrap().to_owned()));
        match page["next_cursor"].as_str() {
            Some(next) => cursor = Some(next.to_owned()),
            None => break,
        }
    }
    let unique: BTreeSet<&String> = seen.iter().collect();
    assert_eq!((seen.len(), unique.len()), (10, 10), "{seen:?}");
    let whole: Vec<String> = every["threads"].as_array().unwrap().iter().map(|t| t["thread"].as_str().unwrap().to_owned()).collect();
    assert_eq!(seen, whole, "pages read as one list");

    // As a thread in an open project: its own project by default, without
    // itself; relations to itself; never a sealed compartment's.
    let now = t0 + 40 * MINUTE;
    let mut gateway = as_thread(&hub, &pick, now);
    assert_eq!(titles(&read(&mut gateway, json!({}))), set(&["Coordinate release", "Placement", "Pick tests"]));
    assert_eq!(titles(&read(&mut gateway, json!({ "relation": "siblings" }))), set(&["Placement"]));
    assert_eq!(titles(&read(&mut gateway, json!({ "relation": "children" }))), set(&["Pick tests"]));
    assert_eq!(titles(&read(&mut gateway, json!({ "relation": "ancestors" }))), set(&["Coordinate release"]));
    assert_eq!(titles(&read(&mut gateway, json!({ "relation": "tree" }))), set(&["Coordinate release", "Placement", "Pick tests"]));
    assert_eq!(titles(&read(&mut gateway, json!({ "relation": "tree", "include_self": true }))).len(), 4);
    let peers = read(&mut gateway, json!({ "relation": "siblings" }));
    assert_eq!(peers["threads"][0]["can_ask_peer"], true);
    assert_eq!(
        titles(&read(&mut gateway, json!({ "all_projects": true }))),
        set(&["Coordinate release", "Placement", "Pick tests", "Design review"]),
        "an open thread sees no sealed thread, nor one under a sealed root or parent"
    );
    assert!(titles(&read(&mut gateway, json!({ "project": client_a }))).is_empty());
    // Only the sealed audits say "audit"; words find nothing across the wall.
    assert_eq!(titles(&read(&mut member, json!({ "all_projects": true, "query": "audit" }))), set(&["Client A audit", "Client B audit"]));
    assert!(titles(&read(&mut gateway, json!({ "all_projects": true, "query": "audit" }))).is_empty());
    let member_only = member.ask(json!({ "do": "read", "name": "threads.index", "args": { "relation": "siblings" } }));
    assert_eq!(member_only["ok"], false, "a relation is a thread's: {member_only}");

    // As a thread in sealed compartment A: only A's, even asking for every
    // project; the helper outside projects that works for A counts as A's.
    let mut sealed = as_thread(&hub, &audit_helper, now);
    assert_eq!(titles(&read(&mut sealed, json!({ "all_projects": true }))), set(&["Client A audit", "Loose helper"]));
    assert_eq!(titles(&read(&mut sealed, json!({}))), set(&["Client A audit"]), "its own project by default");
    assert!(titles(&read(&mut sealed, json!({ "project": engineering }))).is_empty());
    assert!(titles(&read(&mut sealed, json!({ "all_projects": true, "query": "client" }))).iter().all(|t| t.starts_with("Client A") || t == "Loose helper"));
    let mut other = as_thread(&hub, &late, now);
    assert!(titles(&read(&mut other, json!({ "all_projects": true }))).is_empty(), "B sees nothing of A or the open projects");
    // The thread in an open project under a sealed root is seen by neither side.
    for client in [&mut gateway, &mut sealed] {
        assert!(!titles(&read(client, json!({ "all_projects": true }))).contains("Crossed"));
    }
    let _ = (outside, placement);

    // As Crossed itself: an open project's thread under a sealed parent
    // sees no sealed thread and no open one, so it bridges nothing.
    let mut crossing = as_thread(&hub, &crossed, now);
    for args in [
        json!({ "all_projects": true }),
        json!({}),
        json!({ "all_projects": true, "query": "audit" }),
        json!({ "all_projects": true, "query": "client" }),
        json!({ "project": client_a }),
        json!({ "project": engineering }),
        json!({ "relation": "ancestors" }),
        json!({ "relation": "tree" }),
        json!({ "relation": "siblings" }),
        json!({ "root_thread": audit }),
        json!({ "descendant_of": audit }),
        json!({ "ancestor_of": crossed }),
    ] {
        let seen = read(&mut crossing, args.clone());
        assert_eq!(seen["threads"], json!([]), "{args}: {seen}");
    }

    // A thread an open thread may see whose lineage runs through sealed
    // threads: started from Crossed in its own project, with no parent.
    let followed = make(&mut member, "Followed on", "Following on in design.", &["design/next/plan.md"], json!({ "project": design, "origin": { "kind": "thread", "thread": crossed } }));
    let whole = read(&mut member, json!({ "all_projects": true, "query": "following" }));
    assert_eq!(whole["threads"][0]["lineage"]["ancestors"], json!([audit, crossed]), "the member reads it whole");
    let shown = read(&mut gateway, json!({ "all_projects": true, "query": "following", "view": "full" }));
    let entry = &shown["threads"][0];
    assert_eq!(entry["thread"], followed);
    assert_eq!(entry["lineage"]["root"], followed);
    assert_eq!(entry["lineage"]["depth"], 0);
    assert!(entry["lineage"].get("parent").is_none() && entry["lineage"].get("ancestors").is_none(), "{entry}");
    let text = shown.to_string();
    assert!(!text.contains(&audit) && !text.contains(&crossed), "{text}");
    // Naming a sealed thread in a lineage filter reads as naming none.
    let missing = format!("thr_01JD{}99", "0".repeat(20));
    for key in ["ancestor_of", "root_thread", "parent_thread", "descendant_of"] {
        for hidden in [&audit, &crossed] {
            let there = read(&mut gateway, json!({ key: hidden }));
            let not_there = read(&mut gateway, json!({ key: missing }));
            assert_eq!(there["threads"], json!([]), "{key}");
            assert_eq!((&there["threads"], &there["next_cursor"]), (&not_there["threads"], &not_there["next_cursor"]), "{key}");
        }
    }

    // Unsealing A lets open threads see it: isolation follows the live rows.
    member.done("compartment.update", json!({ "compartment": a, "sealed": false }));
    assert!(titles(&read(&mut gateway, json!({ "all_projects": true }))).contains("Client A audit"));

    // Stale: two hours on, every open thread is overdue; the finished one is not.
    clock.set(t0 + 160 * MINUTE);
    let stale = read(&mut member, json!({ "all_projects": true, "stale_only": true }));
    let stale_titles = titles(&stale);
    assert!(!stale_titles.contains("Design review") && stale_titles.contains("Coordinate release"), "{stale_titles:?}");
    assert!(!stale_titles.contains("Loose helper"), "outside projects: never reminded");
    assert!(stale["threads"].as_array().unwrap().iter().all(|t| t["stale"] == true));
    hub.stop().await;
}
