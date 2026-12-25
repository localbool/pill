//! A harness's own account on the member's machines, asked from the app
//! (`Wanted::HarnessSignIn`): Muse Code alone. A look asks every paired
//! machine at once and says one row for each, by name: one that is away
//! says `offline`, one from before in-app sign-in `unsupported` (and is
//! never sent the order), and one that takes it says what its node said. A
//! sign-in, its cancel and a sign-out go to the machine named alone.
//!
//! The test speaks for the nodes over the network.
//!
//! Run with `cargo test -p pill-hub --test models harness_sign_in::`.

use crate::common;

use std::sync::Arc;
use std::time::Duration;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::client::{FeedFrame, HarnessSignInGot, Wanted};
use pill_proto::wire::{
    HarnessSignInAction, HarnessSignInOrder, HarnessSignInStateFrame, HarnessSignInUsage, HarnessSignInUsageWindow, HubFrame, NodeFrame, HARNESS_SIGN_IN_FEATURE,
};
use pill_proto::{MemberId, NodeId};
use serde_json::json;

const LAPTOP: &str = "nod_01JD0000000000000000000001";
const OLD: &str = "nod_01JD0000000000000000000002";
const AWAY: &str = "nod_01JD0000000000000000000003";

async fn welcomed(address: &str, node: &str, key: &str, features: &[&str]) -> StandIn {
    match StandIn::hello_full(address, node, key, None, false, features).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    }
}

fn order_of(frame: &HubFrame) -> Option<HarnessSignInOrder> {
    if let HubFrame::HarnessSignIn(order) = frame {
        Some(order.clone())
    } else {
        None
    }
}

fn got(frame: Result<FeedFrame, String>) -> HarnessSignInGot {
    match frame {
        Ok(FeedFrame::HarnessSignIn(got)) => got,
        other => panic!("not a harness sign-in: {other:?}"),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn muses_own_account_is_asked_of_each_machine_and_one_away_or_from_before_says_so() {
    let scratch = Scratch::new("harness-sign-in");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(1_900_000_000_000));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner: MemberId = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let needs = hub.needs();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner.to_string(), "key": hub.keys.local_key() }));
    for (id, name) in [(LAPTOP, "Laptop"), (OLD, "Old desk"), (AWAY, "Away box")] {
        member.done("node.pair", json!({ "id": id, "name": name, "public_key": pill_hub::keys::digest(&format!("key-of-{id}")) }));
    }
    let address = format!("ws://{}", hub.node_address());
    let mut laptop = welcomed(&address, LAPTOP, &format!("key-of-{LAPTOP}"), &["durable_steer", HARNESS_SIGN_IN_FEATURE]).await;
    said_connected(&hub, &NodeId::parse(LAPTOP).unwrap()).await;
    let mut old = welcomed(&address, OLD, &format!("key-of-{OLD}"), &["durable_steer"]).await;
    said_connected(&hub, &NodeId::parse(OLD).unwrap()).await;
    let ask = |req: u64, node: Option<&str>, harness: &str, action: HarnessSignInAction| {
        needs.rows.ask(owner.clone(), req, Wanted::HarnessSignIn { node: node.map(|id| NodeId::parse(id).unwrap()), harness: harness.into(), action })
    };

    // A look: every machine at once, by name; the laptop's node answers.
    let (answer, ()) = tokio::join!(ask(1, None, "Muse Code", HarnessSignInAction::Status), async {
        let order = laptop.until("the look", order_of).await;
        assert_eq!((order.harness.as_str(), order.action), ("muse", HarnessSignInAction::Status));
        let usage = HarnessSignInUsage { tier: "pro".into(), windows: vec![HarnessSignInUsageWindow { label: "Session".into(), used_percent: 42.5, resets_at_ms: Some(1000) }] };
        laptop
            .send(&NodeFrame::HarnessSignInState(HarnessSignInStateFrame {
                id: order.id,
                harness: "muse".into(),
                state: "signed_in".into(),
                label: Some("a@example.com".into()),
                usage: Some(usage),
                ..HarnessSignInStateFrame::default()
            }))
            .await;
    });
    let look = got(answer);
    assert_eq!((look.req, look.harness.as_str()), (1, "muse"));
    let rows: Vec<(&str, &str, bool, bool, &str)> = look.nodes.iter().map(|row| (row.node.as_str(), row.name.as_str(), row.online, row.supported, row.state.as_str())).collect();
    assert_eq!(
        rows,
        vec![(AWAY, "Away box", false, false, "offline"), (LAPTOP, "Laptop", true, true, "signed_in"), (OLD, "Old desk", true, false, "unsupported")]
    );
    assert!(look.nodes[0].error.as_deref().is_some_and(|why| why.contains("pill-node sign-in muse")), "{:?}", look.nodes[0]);
    assert!(look.nodes[2].error.as_deref().is_some_and(|why| why.contains("runs a Pill version from before in-app sign-in: update it")), "{:?}", look.nodes[2]);
    assert_eq!(look.nodes[1].label.as_deref(), Some("a@example.com"));
    assert_eq!(look.nodes[1].usage.as_ref().map(|usage| usage.windows[0].used_percent), Some(42.5));

    // A sign-in, on the machine named alone: its address and code.
    let (answer, ()) = tokio::join!(ask(2, Some(LAPTOP), "muse", HarnessSignInAction::Start), async {
        let order = laptop.until("the sign-in", order_of).await;
        assert_eq!(order.action, HarnessSignInAction::Start);
        laptop
            .send(&NodeFrame::HarnessSignInState(HarnessSignInStateFrame {
                id: order.id,
                harness: "muse".into(),
                state: "waiting".into(),
                verification_url: Some("https://muse.invalid/device".into()),
                user_code: Some("ABCD-1234".into()),
                ..HarnessSignInStateFrame::default()
            }))
            .await;
    });
    let started = got(answer);
    assert_eq!(started.nodes.len(), 1);
    let row = &started.nodes[0];
    assert_eq!((row.node.as_str(), row.state.as_str(), row.user_code.as_deref(), row.verification_url.as_deref()), (LAPTOP, "waiting", Some("ABCD-1234"), Some("https://muse.invalid/device")));

    // A thread's `harness_sign_in` `status` (TP-2 A1) is never given a
    // waiting sign-in's address or code, though the machine says them:
    // whoever holds them may sign the machine in to their own account.
    let mut create: pill_proto::command::ThreadCreate = serde_json::from_value(json!({ "title": "Errands" })).unwrap();
    create.origin = Some(pill_proto::ThreadOrigin::Hub { why: "a Home thread's errands".into(), hidden: false, scope: None });
    let home: pill_proto::ThreadId = match hub.record.apply(pill_proto::Envelope::new("a1-home", pill_proto::Actor::Hub, pill_proto::Command::ThreadCreate(create))).await.unwrap().output {
        pill_proto::Output::Created { row } => row.id.parse().unwrap(),
        other => panic!("{other:?}"),
    };
    let status_args = json!({ "action": "status", "harness": "muse", "node": LAPTOP });
    let ((said, error), ()) = tokio::join!(pill_hub::sign_in_tools::call(&hub.way, &home, "a1-status", pill_hub::sign_in_tools::HARNESS_SIGN_IN, &status_args), async {
        let order = laptop.until("the thread's look", order_of).await;
        assert_eq!(order.action, HarnessSignInAction::Status);
        laptop
            .send(&NodeFrame::HarnessSignInState(HarnessSignInStateFrame {
                id: order.id,
                harness: "muse".into(),
                state: "waiting".into(),
                verification_url: Some("https://muse.invalid/device".into()),
                user_code: Some("ABCD-1234".into()),
                ..HarnessSignInStateFrame::default()
            }))
            .await;
    });
    assert_eq!(error, None, "{said}");
    let status: serde_json::Value = serde_json::from_str(&said).unwrap();
    assert_eq!(status["nodes"][0]["state"], "waiting", "{status}");
    assert!(!said.contains("ABCD-1234") && !said.contains("muse.invalid") && !said.contains("verification_url") && !said.contains("user_code"), "{said}");

    // An answer under an id nobody waits for, or from another machine, is dropped.
    old.send(&NodeFrame::HarnessSignInState(HarnessSignInStateFrame { id: "harness-sign-in-999".into(), harness: "muse".into(), state: "signed_in".into(), ..HarnessSignInStateFrame::default() })).await;

    // A cancel on a machine from before: never sent, said so.
    let cancelled = got(ask(3, Some(OLD), "muse", HarnessSignInAction::Cancel).await);
    assert_eq!(cancelled.nodes.iter().map(|row| row.state.as_str()).collect::<Vec<_>>(), ["unsupported"]);
    let away = got(ask(4, Some(AWAY), "muse", HarnessSignInAction::Logout).await);
    assert_eq!(away.nodes.iter().map(|row| row.state.as_str()).collect::<Vec<_>>(), ["offline"]);

    // What is refused: another harness, a change with no machine named, a
    // machine not paired.
    let refused = ask(5, None, "codex", HarnessSignInAction::Status).await.unwrap_err();
    assert!(refused.contains("codex"), "{refused}");
    let refused = ask(6, None, "muse", HarnessSignInAction::Start).await.unwrap_err();
    assert!(refused.contains("name the machine"), "{refused}");
    let refused = ask(7, Some("nod_01JD0000000000000000000009"), "muse", HarnessSignInAction::Status).await.unwrap_err();
    assert!(refused.contains("no machine is paired"), "{refused}");

    // The machine from before was never sent an order.
    let asked = tokio::time::timeout(Duration::from_millis(500), old.until("no order", order_of)).await;
    assert!(asked.is_err(), "a machine from before is never asked");

    // The hub holds Muse Code's account: a sign-in, a cancel or a sign-out
    // on a machine is refused before any machine is asked.
    member.done("account.add", json!({ "name": "Muse", "provider": "muse", "kind": "sign_in", "format": "responses", "address": "https://api.meta.ai", "credential": "account:Muse", "models": {} }));
    for (req, action) in [(8, HarnessSignInAction::Start), (9, HarnessSignInAction::Cancel), (10, HarnessSignInAction::Logout)] {
        let refused = ask(req, Some(LAPTOP), "muse", action).await.unwrap_err();
        assert!(refused.contains("signed in at the hub"), "{action:?}: {refused}");
    }
    let asked = tokio::time::timeout(Duration::from_millis(500), laptop.until("no order", order_of)).await;
    assert!(asked.is_err(), "no machine is asked while the hub holds the account");
    laptop.close().await;
    old.close().await;
}
