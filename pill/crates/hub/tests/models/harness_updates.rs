//! An installed harness's CLI on the member's machines, asked from the app
//! (`Wanted::HarnessUpdates`): a look asks every paired machine at once and
//! says one row for each, by name: one that is away says `offline`, one
//! from before in-app updates `unsupported` (and is never sent the order),
//! and one that takes it says what its node said. An update and its cancel
//! go to the machine named alone, and are the owner's alone: another
//! member may look and check. And `harness.versions` says each
//! machine's own version of every added harness, from what the machine
//! said it carries, the record's rows keeping none of it.
//!
//! The test speaks for the nodes over the network.
//!
//! Run with `cargo test -p pill-hub --test models harness_updates::`.

use crate::common;

use std::sync::Arc;
use std::time::Duration;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::client::{FeedFrame, HarnessUpdatesGot, Wanted};
use pill_proto::wire::{Carries, HarnessState, HarnessUpdatesAction, HarnessUpdatesOrder, HarnessUpdatesState, HubFrame, NodeFrame, HARNESS_UPDATES_FEATURE};
use pill_proto::{IdGen, Member, MemberId, MemberRole, NodeId, Revision};
use serde_json::json;

const LAPTOP: &str = "nod_01JD0000000000000000000001";
const OLD: &str = "nod_01JD0000000000000000000002";
const AWAY: &str = "nod_01JD0000000000000000000003";
const SANDBOX: &str = "nod_01JD0000000000000000000004";

fn carrying(harnesses: &[(&str, bool, Option<&str>)]) -> Carries {
    Carries { harnesses: harnesses.iter().map(|(name, installed, version)| HarnessState { name: (*name).into(), installed: *installed, version: version.map(str::to_owned) }).collect(), ..Carries::default() }
}

async fn welcomed(address: &str, node: &str, key: &str, features: &[&str], carries: Carries) -> StandIn {
    match StandIn::hello_carrying(address, node, key, None, false, features, None, carries).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    }
}

fn order_of(frame: &HubFrame) -> Option<HarnessUpdatesOrder> {
    if let HubFrame::HarnessUpdates(order) = frame {
        Some(order.clone())
    } else {
        None
    }
}

fn got(frame: Result<FeedFrame, String>) -> HarnessUpdatesGot {
    match frame {
        Ok(FeedFrame::HarnessUpdates(got)) => got,
        other => panic!("not harness updates: {other:?}"),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_harnesss_updates_are_asked_of_each_machine_and_its_versions_read_from_what_each_said() {
    let scratch = Scratch::new("harness-updates");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(1_900_000_000_000));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner: MemberId = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    // A second member, not the owner, written in before the hub opens the
    // record (no command makes one yet).
    let bea: MemberId = IdGen::new().id(2);
    {
        let row = Member { id: bea.clone(), name: "Bea".into(), role: MemberRole::Member, revoked: false, whats_new_seen: None, ui_prefs: None, notification_prefs: None, in_app_read_at: None, rev: Revision(1), created_rev: Revision(1) };
        let db = rusqlite::Connection::open(config.record_path()).unwrap();
        db.execute("INSERT INTO r_member (id, rev, created_rev, gone, body, revoked) VALUES (?1, 1, 1, 0, ?2, 0)", rusqlite::params![bea.as_str(), serde_json::to_string(&row).unwrap()]).unwrap();
    }
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let needs = hub.needs();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner.to_string(), "key": hub.keys.local_key() }));
    for (id, name) in [(LAPTOP, "Laptop"), (OLD, "Old desk"), (AWAY, "Away box")] {
        member.done("node.pair", json!({ "id": id, "name": name, "public_key": pill_hub::keys::digest(&format!("key-of-{id}")) }));
    }
    member.harness("codex");
    member.harness("claude-code");
    let address = format!("ws://{}", hub.node_address());
    let mut laptop = welcomed(
        &address,
        LAPTOP,
        &format!("key-of-{LAPTOP}"),
        &["durable_steer", HARNESS_UPDATES_FEATURE],
        carrying(&[("codex", true, Some("codex-cli 0.167.1")), ("claude-code", true, Some("2.1.319 (Claude Code)"))]),
    )
    .await;
    said_connected(&hub, &NodeId::parse(LAPTOP).unwrap()).await;
    let mut old = welcomed(&address, OLD, &format!("key-of-{OLD}"), &["durable_steer"], carrying(&[("codex", true, Some("1.5.2")), ("claude-code", false, None)])).await;
    said_connected(&hub, &NodeId::parse(OLD).unwrap()).await;
    let ask = |req: u64, node: Option<&str>, harness: &str, action: HarnessUpdatesAction| {
        needs.rows.ask(owner.clone(), req, Wanted::HarnessUpdates { node: node.map(|id| NodeId::parse(id).unwrap()), harness: harness.into(), action })
    };

    // Each machine's own version, from what it said at its hello: the
    // record's rows keep none of it. Codex's installer takes no version,
    // and its machines' versions are said all the same.
    let read = |member: &mut Client| member.get("read", json!({ "name": "harness.versions", "args": {} }));
    let versions = read(&mut member);
    let of = |versions: &serde_json::Value, harness: &str| versions["harnesses"].as_array().unwrap().iter().find(|h| h["harness"] == harness).cloned().unwrap_or_else(|| panic!("no {harness}: {versions}"));
    let rows = |harness: &serde_json::Value| -> Vec<(String, bool, bool, Option<String>)> {
        harness["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| (n["name"].as_str().unwrap().to_owned(), n["online"].as_bool().unwrap(), n["installed"].as_bool().unwrap(), n["version"].as_str().map(str::to_owned)))
            .collect()
    };
    let codex = of(&versions, "codex");
    assert_eq!(
        rows(&codex),
        [("Laptop".into(), true, true, Some("0.167.1".into())), ("Old desk".into(), true, true, Some("1.5.2".into())), ("Away box".into(), false, false, None)],
        "{codex}"
    );
    assert_eq!(codex["nodes"][0]["node"], LAPTOP);
    let claude = of(&versions, "claude-code");
    assert_eq!(rows(&claude)[0], ("Laptop".into(), true, true, Some("2.1.319".into())), "{claude}");
    assert_eq!(rows(&claude)[1], ("Old desk".into(), true, false, None), "said not installed");
    assert!(claude["versions"].as_array().unwrap().iter().any(|v| v["version"] == "2.1.319"), "a pinnable harness offers what its machines have: {claude}");

    // A version said since (an update done on the machine) is read at once.
    laptop.send(&NodeFrame::Carries(carrying(&[("codex", true, Some("codex-cli 0.168.0")), ("claude-code", true, Some("2.1.319 (Claude Code)"))]))).await;
    let began = std::time::Instant::now();
    loop {
        let codex = of(&read(&mut member), "codex");
        if codex["nodes"][0]["version"] == "0.168.0" {
            break;
        }
        assert!(began.elapsed() < Duration::from_secs(10), "the new version was never read: {codex}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    // A look: every machine at once, by name; the laptop's node answers.
    let (answer, ()) = tokio::join!(ask(1, None, "Codex", HarnessUpdatesAction::Check), async {
        let order = laptop.until("the check", order_of).await;
        assert_eq!((order.harness.as_str(), order.action), ("codex", HarnessUpdatesAction::Check));
        laptop
            .send(&NodeFrame::HarnessUpdatesState(HarnessUpdatesState {
                id: order.id,
                harness: "codex".into(),
                state: "available".into(),
                installed_version: Some("codex-cli 0.168.0".into()),
                latest_version: Some("0.169.0".into()),
                can_apply: true,
                checked_at: Some(1000),
                ..HarnessUpdatesState::default()
            }))
            .await;
    });
    let look = got(answer);
    assert_eq!((look.req, look.harness.as_str()), (1, "codex"));
    let states: Vec<(&str, &str, bool, bool, &str)> = look.nodes.iter().map(|row| (row.node.as_str(), row.name.as_str(), row.online, row.supported, row.state.as_str())).collect();
    assert_eq!(states, vec![(AWAY, "Away box", false, false, "offline"), (LAPTOP, "Laptop", true, true, "available"), (OLD, "Old desk", true, false, "unsupported")]);
    assert!(look.nodes[2].error.as_deref().is_some_and(|why| why.contains("from before in-app harness updates")), "{:?}", look.nodes[2]);
    let row = &look.nodes[1];
    assert_eq!((row.installed_version.as_deref(), row.latest_version.as_deref(), row.can_apply, row.checked_at), (Some("codex-cli 0.168.0"), Some("0.169.0"), true, Some(1000)));

    // An update, on the machine named alone.
    let (answer, ()) = tokio::join!(ask(2, Some(LAPTOP), "codex", HarnessUpdatesAction::Apply), async {
        let order = laptop.until("the update", order_of).await;
        assert_eq!(order.action, HarnessUpdatesAction::Apply);
        laptop
            .send(&NodeFrame::HarnessUpdatesState(HarnessUpdatesState {
                id: order.id,
                harness: "codex".into(),
                state: "current".into(),
                installed_version: Some("codex-cli 0.168.0".into()),
                latest_version: Some("0.169.0".into()),
                wait_reason: Some("waiting for 2 running chats to finish".into()),
                ..HarnessUpdatesState::default()
            }))
            .await;
    });
    let applied = got(answer);
    assert_eq!(applied.nodes.iter().map(|row| (row.node.as_str(), row.state.as_str())).collect::<Vec<_>>(), [(LAPTOP, "current")]);
    assert_eq!(applied.nodes[0].wait_reason.as_deref(), Some("waiting for 2 running chats to finish"), "passed on as the node said it");

    // An answer under an id nobody waits for, or from another machine, is dropped.
    old.send(&NodeFrame::HarnessUpdatesState(HarnessUpdatesState { id: "harness-updates-999".into(), harness: "codex".into(), state: "current".into(), ..HarnessUpdatesState::default() })).await;

    // On a machine from before, or one away: never sent, said so.
    let cancelled = got(ask(3, Some(OLD), "codex", HarnessUpdatesAction::Cancel).await);
    assert_eq!(cancelled.nodes.iter().map(|row| row.state.as_str()).collect::<Vec<_>>(), ["unsupported"]);
    let away = got(ask(4, Some(AWAY), "codex", HarnessUpdatesAction::Apply).await);
    assert_eq!(away.nodes.iter().map(|row| row.state.as_str()).collect::<Vec<_>>(), ["offline"]);

    // What is refused: an update or a cancel with no machine named, a
    // machine not paired, no harness.
    for action in [HarnessUpdatesAction::Apply, HarnessUpdatesAction::Cancel] {
        let refused = ask(5, None, "codex", action).await.unwrap_err();
        assert!(refused.contains("name the machine"), "{refused}");
    }
    let refused = ask(6, Some("nod_01JD0000000000000000000009"), "codex", HarnessUpdatesAction::Status).await.unwrap_err();
    assert!(refused.contains("no machine is paired"), "{refused}");
    let refused = ask(7, None, "  ", HarnessUpdatesAction::Status).await.unwrap_err();
    assert!(refused.contains("name the harness"), "{refused}");

    // Another member looks, but never updates or calls an update off.
    for action in [HarnessUpdatesAction::Apply, HarnessUpdatesAction::Cancel] {
        let refused = needs.rows.ask(bea.clone(), 8, Wanted::HarnessUpdates { node: Some(NodeId::parse(LAPTOP).unwrap()), harness: "codex".into(), action }).await.unwrap_err();
        assert_eq!(refused, pill_hub::clients::HARNESS_UPDATES_OWNER_ONLY, "{action:?}");
    }
    let looked = got(needs.rows.ask(bea.clone(), 9, Wanted::HarnessUpdates { node: Some(NodeId::parse(OLD).unwrap()), harness: "codex".into(), action: HarnessUpdatesAction::Status }).await);
    assert_eq!(looked.nodes.iter().map(|row| row.state.as_str()).collect::<Vec<_>>(), ["unsupported"]);

    // The same as a command (`harness.update`: what a thread's ask through
    // `harness_updates` is sent again as, on the member's yes): another
    // member's is refused as the owner's alone before the record takes it,
    // and the owner's on a machine away with why, as its row says it.
    let mut bea_line = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": bea.to_string(), "key": hub.keys.local_key() }));
    let refused = bea_line.cmd("harness.update", json!({ "harness": "codex", "node": LAPTOP, "action": "apply" })).unwrap_err();
    assert!(refused.to_string().contains("only the workspace's owner"), "{refused}");
    let refused = member.cmd("harness.update", json!({ "harness": "codex", "node": AWAY, "action": "apply" })).unwrap_err();
    assert!(refused.to_string().contains("is away"), "{refused}");
    let refused = member.cmd("harness.update", json!({ "harness": "codex", "node": "nod_01JD0000000000000000000009", "action": "cancel" })).unwrap_err();
    assert!(refused.to_string().contains("no machine is paired"), "{refused}");

    // A cloud sandbox, named: refused at once with why, and never asked.
    member.done("node.pair", json!({ "id": SANDBOX, "name": "A sandbox", "public_key": pill_hub::keys::digest(&format!("key-of-{SANDBOX}")) }));
    let mut sandbox = StandIn::welcomed_in_sandbox(&address, SANDBOX, &format!("key-of-{SANDBOX}"), &["durable_steer", HARNESS_UPDATES_FEATURE], "sbx_01JD0000000000000000000001").await;
    // Its hello's word that it is a sandbox is all the hub has of it (it was
    // paired as any machine): asked before that word is taken in, it would
    // be asked as one.
    said_connected(&hub, &NodeId::parse(SANDBOX).unwrap()).await;
    for action in [HarnessUpdatesAction::Status, HarnessUpdatesAction::Check, HarnessUpdatesAction::Apply] {
        let began = std::time::Instant::now();
        let refused = ask(10, Some(SANDBOX), "codex", action).await.unwrap_err();
        assert!(refused.contains("cloud sandbox"), "{action:?}: {refused}");
        assert!(began.elapsed() < Duration::from_secs(5), "told at once: {:?}", began.elapsed());
    }
    let asked = tokio::time::timeout(Duration::from_millis(500), sandbox.until("no order", order_of)).await;
    assert!(asked.is_err(), "a sandbox is never asked");
    sandbox.close().await;

    // The machine from before was never sent an order.
    let asked = tokio::time::timeout(Duration::from_millis(500), old.until("no order", order_of)).await;
    assert!(asked.is_err(), "a machine from before is never asked");
    laptop.close().await;
    old.close().await;
}

/// A thread's `harness_updates` `check` (and `status`) asks only the
/// machines it is told of: one whose place is kept for a sealed
/// compartment the thread is outside is never sent the order, nor made to
/// look for a release (TP-2 Review 2 R3).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_threads_check_asks_only_the_machines_it_is_told_of() {
    const CLIENTS: &str = "nod_01JD0000000000000000000005";
    let scratch = Scratch::new("harness-updates-told");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(1_900_000_000_000));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner: MemberId = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner.to_string(), "key": hub.keys.local_key() }));
    for (id, name) in [(LAPTOP, "Laptop"), (CLIENTS, "The client's box")] {
        member.done("node.pair", json!({ "id": id, "name": name, "public_key": pill_hub::keys::digest(&format!("key-of-{id}")) }));
    }
    member.harness("codex");
    let address = format!("ws://{}", hub.node_address());
    let carries = || carrying(&[("codex", true, Some("codex-cli 0.167.1"))]);
    let mut laptop = welcomed(&address, LAPTOP, &format!("key-of-{LAPTOP}"), &["durable_steer", HARNESS_UPDATES_FEATURE], carries()).await;
    said_connected(&hub, &NodeId::parse(LAPTOP).unwrap()).await;
    let mut clients = welcomed(&address, CLIENTS, &format!("key-of-{CLIENTS}"), &["durable_steer", HARNESS_UPDATES_FEATURE], carries()).await;
    said_connected(&hub, &NodeId::parse(CLIENTS).unwrap()).await;
    // The client's box is kept for a sealed compartment's project.
    let client_a = member.created("project.create", json!({ "name": "Client A" }));
    let sealed = member.created("compartment.create", json!({ "name": "Client", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": client_a, "compartment": sealed }));
    let place = tokio::task::block_in_place(|| {
        wait("the client's box's place", SOON, || {
            let places = member.get("rows", json!({ "kind": "place" }));
            places.as_array()?.iter().find(|place| place["row"]["node"].as_str() == Some(CLIENTS)).map(|place| place["row"]["id"].clone())
        })
    });
    member.done("reach.set", json!({ "target": { "kind": "place", "place": place }, "reach": { "projects": { "kind": "only", "projects": [client_a] }, "threads": { "kind": "none" } } }));
    // An open Home thread.
    let mut create: pill_proto::command::ThreadCreate = serde_json::from_value(json!({ "title": "Errands" })).unwrap();
    create.origin = Some(pill_proto::ThreadOrigin::Hub { why: "a Home thread's errands".into(), hidden: false, scope: None });
    let home: pill_proto::ThreadId = match hub.record.apply(pill_proto::Envelope::new("r3-home", pill_proto::Actor::Hub, pill_proto::Command::ThreadCreate(create))).await.unwrap().output {
        pill_proto::Output::Created { row } => row.id.parse().unwrap(),
        other => panic!("{other:?}"),
    };
    for (n, action) in ["check", "status"].into_iter().enumerate() {
        let args = json!({ "action": action, "harness": "codex" });
        let call = format!("r3-{n}");
        let ((said, error), ()) = tokio::join!(pill_hub::sign_in_tools::call(&hub.way, &home, &call, pill_hub::sign_in_tools::HARNESS_UPDATES, &args), async {
            let order = laptop.until("the laptop's order", order_of).await;
            laptop
                .send(&NodeFrame::HarnessUpdatesState(HarnessUpdatesState {
                    id: order.id,
                    harness: "codex".into(),
                    state: "up_to_date".into(),
                    installed_version: Some("codex-cli 0.167.1".into()),
                    latest_version: Some("0.167.1".into()),
                    checked_at: Some(1000),
                    ..HarnessUpdatesState::default()
                }))
                .await;
        });
        assert_eq!(error, None, "{action}: {said}");
        let rows: serde_json::Value = serde_json::from_str(&said).unwrap();
        let nodes: Vec<&str> = rows["nodes"].as_array().unwrap().iter().filter_map(|row| row["node"].as_str()).collect();
        assert_eq!(nodes, [LAPTOP], "{action}: {rows}");
        assert!(!said.contains("The client's box"), "{action}: {said}");
    }
    let asked = tokio::time::timeout(Duration::from_millis(500), clients.until("no order", order_of)).await;
    assert!(asked.is_err(), "a machine the thread is not told of was sent the order");
    laptop.close().await;
    clients.close().await;
}
