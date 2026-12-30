//! Why a thread's last turn failed may name the machine, the place or the
//! sandbox provider it ran at. The record repeats it to a parent and to a
//! project's Hive only as each may be told it, and never on what threads of
//! any project read: an item taken back, its events.
//!
//! Run with `cargo test -p pill-record --test walls turn_reason_sight::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use serde_json::json;

const MAC: &str = "SECRET Office Mac";
const FULL: &str = "its disk is full";
const UNTOLD: &str = "it ran, or was to run, where this thread is not told of";

fn command(name: &str, args: serde_json::Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"))
}

fn row(w: &World, thread: &ThreadId) -> Thread {
    w.store.find::<Thread>(thread.as_str()).unwrap().unwrap()
}

/// Two open projects, and a machine kept for the second alone.
struct Two {
    w: World,
    launch: ProjectId,
    office: ProjectId,
    mac: NodeId,
    /// The record's file.
    path: std::path::PathBuf,
}

fn two(name: &str) -> Two {
    let dir = std::env::temp_dir().join(format!("pill-turn-reason-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let mut w = World::with(pill_record::SqliteStore::open(&path).unwrap());
    let mac: NodeId = made(&w.ok(w.member(), Command::NodePair(NodePair { id: None, name: MAC.into(), public_key: format!("sha256:{}", "01".repeat(32)) })));
    let place = w.store.all::<Place>().unwrap().into_iter().find(|place| place.node.as_ref() == Some(&mac)).expect("its place").id;
    let [launch, office] = ["Launch", "Office"].map(|name| w.project(name));
    w.ok(w.member(), command("reach.set", json!({ "target": { "kind": "place", "place": place }, "reach": { "projects": { "kind": "only", "projects": [office] }, "threads": { "kind": "none" } }, "force": true })));
    // Where the work of either runs.
    w.place("Anywhere", 8);
    w.ok(w.member(), command("place.update", json!({ "place": place, "name": "SECRET Office Place" })));
    Two { w, launch, office, mac, path }
}

/// The thread's turn, run and failed for `why`.
fn fails(w: &mut World, thread: &ThreadId, why: &str) -> Applied {
    let started = w.hub(Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap();
    assert_eq!(started.output, Output::Started, "{:?}", started.output);
    let turn = row(w, thread).turn;
    let failed = w.hub(Command::HubTurnEnd(TurnEnd { thread: thread.clone(), turn, how: HowEnded::Failed, reason: Some(why.into()) })).unwrap();
    assert_eq!(row(w, thread).last_turn.unwrap().reason.as_deref(), Some(why), "kept whole on its thread");
    failed
}

/// A worker of `project` holding a claim on an item of it.
fn worker(w: &mut World, project: &ProjectId) -> (ThreadId, ItemId) {
    let outcome = w.outcome(project, "The work");
    let role = w.project_role(project, ProjectRole::Workhorse);
    let mut file = item_under(&outcome, "Draft it");
    file.holder = Some(Holder::Agent { role: Some(role.clone()) });
    file.auto_dispatch = Some(false);
    let (item, _) = w.file(w.member(), file);
    let worker = w.thread_in(project, &role, "Worker");
    w.ok(World::agent(&worker), Command::ItemClaim(ItemClaim { item: item.clone(), thread: None, lease: 50 * HOUR }));
    (worker, item)
}

/// What Hive was told by these events, starting with `head`.
fn hive_told(events: &[Event], head: &str) -> String {
    let told: Vec<&str> = events_of(events, EventKind::HiveTold).into_iter().filter_map(|event| event.detail["why"].as_str()).filter(|why| why.starts_with(head)).collect();
    assert_eq!(told.len(), 1, "{told:?}");
    told[0].to_owned()
}

/// Every message waiting in any thread of `project`.
fn waiting(w: &World, project: &ProjectId) -> String {
    let threads = w.store.all::<Thread>().unwrap().into_iter().filter(|thread| thread.project.as_ref() == Some(project));
    threads.flat_map(|thread| thread.queued).map(|message| message.text).collect::<Vec<_>>().join("\n")
}

/// A worker that failed holding a claim, and the claim taken back from it
/// after: its project's Hive is told why where it is told of the machine the
/// words name, else that it is not told; the item and every event of the
/// claim say that it failed and never why, whoever may read them.
#[test]
fn a_dead_claims_reason_is_told_to_hive_as_it_may_be_told_and_never_on_the_item() {
    let Two { mut w, launch, office, .. } = two("dead-claim");
    let named = format!("{MAC} went away");
    for (project, told) in [(&office, true), (&launch, false)] {
        let (worker, item) = worker(&mut w, project);
        let failed = fails(&mut w, &worker, &named);
        let expected = if told { named.as_str() } else { UNTOLD };
        let at_once = hive_told(&failed.events, "A worker failed holding its claim");
        assert!(at_once.ends_with(&format!(": {expected}")), "{at_once}");

        w.pass(31 * MINUTE);
        let ticked = w.tick();
        let taken: Vec<&Event> = events_of(&ticked, EventKind::ItemClaimReclaimed).into_iter().filter(|event| event.row.id == item.as_str()).collect();
        assert_eq!(taken.len(), 1, "taken back");
        assert!(taken[0].detail["failed_ms"].is_i64() && taken[0].detail["failed_turn"].is_string(), "{}", taken[0].detail);
        let off = events_of(&ticked, EventKind::ItemAutoDispatchOff);
        for event in taken.iter().chain(&off) {
            assert!(!event.detail.to_string().contains("SECRET"), "{}", event.detail);
        }
        let fenced = w.item(&item).fenced.expect("fenced");
        assert_eq!((fenced.thread, fenced.why.as_str()), (worker, "reclaimed by the hub: its thread failed 31m00s ago"));
        let back = hive_told(&ticked, "A dead claim was taken back");
        assert!(back.ends_with(&format!("its thread failed 31m00s ago: {expected}")), "{back}");
        assert_eq!(waiting(&w, project).contains("SECRET"), told, "{}", waiting(&w, project));
    }
}

/// The schedule's check-in opens with the project's digest: why a claim's
/// thread failed is said there as the project's Hive may be told it.
#[test]
fn a_periodic_digest_says_why_a_claim_failed_as_hive_may_be_told_it() {
    let Two { mut w, launch, office, .. } = two("digest");
    let named = format!("{MAC} went away");
    for (project, told) in [(&office, true), (&launch, false)] {
        let (worker, _) = worker(&mut w, project);
        // Nothing but the digest says it from here.
        fails(&mut w, &worker, &named);
        let threads: Vec<Thread> = w.store.all::<Thread>().unwrap().into_iter().filter(|thread| thread.project.as_ref() == Some(project)).collect();
        for message in threads.iter().flat_map(|thread| thread.queued.iter().map(|message| (thread.id.clone(), message.id.clone()))) {
            w.ok(w.member(), Command::ThreadQueuedCancel(QueuedOne { thread: message.0, message: message.1 }));
        }
        assert!(!waiting(&w, project).contains("SECRET"), "the premise");
        w.pass(12 * MINUTE);
        w.tick();
        let digest = waiting(&w, project);
        assert!(digest.contains("Failed claims") && digest.contains(if told { &named } else { UNTOLD }), "{digest}");
        assert_eq!(digest.contains("SECRET"), told, "{digest}");
    }
}

/// A parent is told why its helper failed only where it is told of the
/// machine: not where the words name one it is not told of, nor, itself in an
/// Isolated VM and so told of no bare machine, where the helper runs on one,
/// whatever the words. A parent told of it hears why.
#[test]
fn a_parent_is_told_why_its_helper_failed_only_as_it_may_be_told() {
    let Two { mut w, launch, office, mac, path } = two("parent");
    let named = format!("{MAC} went away");
    for (parents, in_vm, on, why, told) in [
        (&launch, false, None, named.as_str(), false),
        (&office, true, Some(&mac), FULL, false),
        (&launch, false, None, FULL, true),
        (&office, false, Some(&mac), named.as_str(), true),
    ] {
        let parent = w.thread(Some(parents), "Parent");
        let mut create = new_thread(Some(&office), "Helper");
        create.parent = Some(ThreadParent { thread: parent.clone(), parent_as: ParentAs::Helper });
        create.target = on.map(|node| format!("node:{node}").parse().unwrap());
        let helper: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(create)));
        w.ok(w.member(), command("thread.wait_helpers", json!({ "thread": parent, "indefinite": true })));
        if in_vm {
            let raw = rusqlite::Connection::open(&path).unwrap();
            assert_eq!(raw.execute("UPDATE r_thread SET body = json_set(body, '$.target', ?1) WHERE id = ?2", [format!("vm:{mac}").as_str(), parent.as_str()]).unwrap(), 1);
        }
        fails(&mut w, &helper, why);
        let said: String = row(&w, &parent).queued.iter().map(|message| message.text.as_str()).collect();
        let expected = if told { why } else { UNTOLD };
        assert!(said.contains(&format!("({helper}) failed: {expected}. Check its thread")), "{why}, on {on:?}, its parent in a VM {in_vm}: {said}");
        assert_eq!(said.contains("SECRET"), told && why.contains("SECRET"), "{said}");
    }
}
