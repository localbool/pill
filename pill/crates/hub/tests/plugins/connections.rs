//! Connections checked on their nodes: one made, updated or asked to be
//! tested is sent to its node as `check_connection`, and what the node
//! found is kept (`hub.connection_checked`), fitted to what the record
//! takes. A node from before checks is never asked, and its connections
//! wait in test without being marked broken. A test whose first check
//! fails is checked once more before it is kept. Only the node asked may
//! answer; an answer from before a newer test is dropped; nothing is
//! checked while the hub or the node is paused, nor for a reader.
//!
//! The test speaks for the node over the network; the tools it names are
//! synthetic.
//!
//! Run with `cargo test -p pill-hub --test plugins connections::`.

use crate::common;

use std::time::{Duration, Instant};

use common::*;
use pill_proto::wire::{ConnectionCheckFrame, ConnectionCheckOrder, ConnectionCheckOutcome, HubFrame, NodeFrame, CONNECTION_CHECK_FEATURE};
use pill_proto::ConnectionBackend;
use serde_json::{json, Value};

const QUICK: Duration = Duration::from_secs(20);

async fn checking_node(hub: &HubProcess, name: &str, features: &[&str]) -> (String, StandIn) {
    let (id, key) = hub.pair(name);
    match StandIn::hello_full(&hub.address(), &id, &key, None, false, features).await {
        Greeted::Welcomed(node, _) => (id, node),
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    }
}

/// The next check the hub asks of the node for `connection`.
async fn check_of(node: &mut StandIn, connection: &str) -> ConnectionCheckOrder {
    tokio::time::timeout(
        QUICK,
        node.until("a connection check", |frame| match frame {
            HubFrame::CheckConnection(order) if order.connection.as_str() == connection => Some(order.clone()),
            _ => None,
        }),
    )
    .await
    .expect("a check in time")
}

async fn answer(node: &mut StandIn, order: &ConnectionCheckOrder, outcome: ConnectionCheckOutcome, reason: Option<&str>) {
    node.send(&NodeFrame::ConnectionChecked(ConnectionCheckFrame { id: order.id.clone(), outcome, reason: reason.map(str::to_owned) })).await;
}

fn connection(client: &mut Client, id: &str) -> Value {
    client
        .get("rows", json!({ "kind": "connection" }))
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["row"]["id"] == id)
        .map(|row| row["row"].clone())
        .unwrap_or_else(|| panic!("connection {id} is a row"))
}

/// Waits until the connection is in `state`.
fn settled(client: &mut Client, id: &str, state: &str) -> Value {
    let deadline = Instant::now() + QUICK;
    loop {
        let row = connection(client, id);
        if row["state"]["state"] == state {
            return row;
        }
        assert!(Instant::now() < deadline, "connection {id} is not {state}: {row}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn cli(program: &str, health: &[&str]) -> Value {
    json!({ "type": "cli", "program": program, "health_cmd": health })
}

fn make(client: &mut Client, name: &str, runs_on: Value, backend: Value) -> String {
    client.created(
        "connection.make",
        json!({ "name": name, "runs_on": runs_on, "backend": backend, "declares": { "reads": [{ "what": "inbox" }] } }),
    )
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_connection_is_checked_on_its_node_when_made_updated_and_tested() {
    let scratch = Scratch::new("connection-checks");
    let hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    let (laptop, mut node) = checking_node(&hub, "Laptop", &[CONNECTION_CHECK_FEATURE]).await;

    // Made: in test, it is checked at once on its node, and is good.
    let good = make(&mut client, "Sample inbox", json!({ "on": "node", "node": laptop }), cli("sample-tool", &["sample-tool", "status"]));
    assert_eq!(connection(&mut client, &good)["state"]["state"], "test");
    let order = check_of(&mut node, &good).await;
    assert_eq!(order.version, 1);
    assert_eq!(order.backend, ConnectionBackend::Cli { program: "sample-tool".into(), health_cmd: vec!["sample-tool".into(), "status".into()], skill: None });
    assert_eq!(order.projects, None, "it serves everywhere: no project named");
    answer(&mut node, &order, ConnectionCheckOutcome::Ok, None).await;
    let row = settled(&mut client, &good, "ok");
    let first_checked = row["last_checked"].as_i64().unwrap_or_else(|| panic!("when it was checked: {row}"));
    assert!(row["last_reason"].is_null(), "{row}");

    // A missing program: broken, with the node's reason.
    let missing = make(&mut client, "Sample notes", json!({ "on": "kind", "kind": "any" }), cli("absent-tool", &[]));
    let order = check_of(&mut node, &missing).await;
    answer(&mut node, &order, ConnectionCheckOutcome::Broken, Some("absent-tool is not installed on this machine")).await;
    let row = settled(&mut client, &missing, "broken");
    assert_eq!(row["last_reason"], "absent-tool is not installed on this machine");

    // Updated to a program that is there: version 2, checked again, good,
    // its reason gone.
    client.done("connection.update", json!({ "connection": missing, "backend": cli("sample-tool", &[]) }));
    let order = check_of(&mut node, &missing).await;
    assert_eq!(order.version, 2);
    answer(&mut node, &order, ConnectionCheckOutcome::Ok, None).await;
    let row = settled(&mut client, &missing, "ok");
    assert!(row["last_reason"].is_null(), "{row}");

    // Tested: checked again, and when is kept.
    client.done("connection.test", json!({ "connection": good }));
    let order = check_of(&mut node, &good).await;
    assert_eq!(order.version, 1);
    answer(&mut node, &order, ConnectionCheckOutcome::Ok, None).await;
    let row = settled(&mut client, &good, "ok");
    assert!(row["last_checked"].as_i64().unwrap() >= first_checked, "{row}");

    // A test that fails ends broken (a test ends ok, sign_in or broken),
    // with why; its first failing check (a cold start that timed out) is
    // let go and checked once more first.
    client.done("connection.test", json!({ "connection": good }));
    let order = check_of(&mut node, &good).await;
    answer(&mut node, &order, ConnectionCheckOutcome::Failing, Some("sample-tool's health probe timed out after 15s")).await;
    let again = check_of(&mut node, &good).await;
    assert_ne!(again.id, order.id, "a check of its own");
    assert_eq!(connection(&mut client, &good)["state"]["state"], "test", "nothing kept from the first");
    answer(&mut node, &again, ConnectionCheckOutcome::Failing, Some("sample-tool's health probe timed out after 15s")).await;
    let row = settled(&mut client, &good, "broken");
    assert_eq!(row["last_reason"], "sample-tool's health probe timed out after 15s");

    // A test that asks to sign in.
    client.done("connection.test", json!({ "connection": good }));
    let order = check_of(&mut node, &good).await;
    answer(&mut node, &order, ConnectionCheckOutcome::SignIn, Some("not logged in")).await;
    settled(&mut client, &good, "sign_in");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_node_from_before_checks_is_never_asked_and_nothing_is_marked_broken() {
    let scratch = Scratch::new("connection-checks-old-node");
    let hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    let (old, mut node) = checking_node(&hub, "Old laptop", &[]).await;

    let waiting = make(&mut client, "Sample inbox", json!({ "on": "node", "node": old }), cli("sample-tool", &[]));
    let any = make(&mut client, "Sample notes", json!({ "on": "kind", "kind": "any" }), cli("sample-tool", &[]));
    let until = Instant::now() + Duration::from_secs(4);
    loop {
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            break;
        }
        match node.next(left).await {
            Ok(HubFrame::CheckConnection(order)) => panic!("a node from before checks was asked to check {}", order.connection),
            Ok(HubFrame::Settings(settings)) => node.applied(&settings.id).await,
            Ok(_) => {}
            Err(why) if why.contains("no frame in time") => break,
            Err(why) => panic!("the line closed: {why}"),
        }
    }
    for id in [&waiting, &any] {
        let row = connection(&mut client, id);
        assert_eq!(row["state"]["state"], "test", "{row}");
        assert!(row["last_checked"].is_null(), "{row}");
    }

    // A node that takes checks comes: the one of any kind is checked there;
    // the one on the old node still waits for it.
    let (_, mut new) = checking_node(&hub, "New laptop", &[CONNECTION_CHECK_FEATURE]).await;
    let order = check_of(&mut new, &any).await;
    answer(&mut new, &order, ConnectionCheckOutcome::Ok, None).await;
    settled(&mut client, &any, "ok");
    assert_eq!(connection(&mut client, &waiting)["state"]["state"], "test");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_connection_on_a_revoked_node_is_broken() {
    let scratch = Scratch::new("connection-checks-revoked");
    let hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    // Paired, never connected: its connection waits for it.
    let (laptop, _) = hub.pair("Laptop");
    let made = make(&mut client, "Sample inbox", json!({ "on": "node", "node": laptop }), cli("sample-tool", &[]));
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(connection(&mut client, &made)["state"]["state"], "test");
    // Revoked: nothing can check it.
    client.done("node.revoke", json!({ "node": laptop }));
    let row = settled(&mut client, &made, "broken");
    assert_eq!(row["last_reason"], "node is revoked");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_test_asked_while_a_check_is_under_way_gets_its_own_check() {
    let scratch = Scratch::new("connection-checks-stale");
    let hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    let (laptop, mut node) = checking_node(&hub, "Laptop", &[CONNECTION_CHECK_FEATURE]).await;
    let made = make(&mut client, "Sample inbox", json!({ "on": "node", "node": laptop }), cli("sample-tool", &[]));
    let first = check_of(&mut node, &made).await;
    // The member fixes the tool and asks for a test while the first check
    // is still out: its old answer is not the test's.
    client.done("connection.test", json!({ "connection": made }));
    answer(&mut node, &first, ConnectionCheckOutcome::Failing, Some("an old failure")).await;
    let second = check_of(&mut node, &made).await;
    assert_ne!(second.id, first.id);
    let row = connection(&mut client, &made);
    assert_eq!(row["state"]["state"], "test", "the old answer was dropped: {row}");
    answer(&mut node, &second, ConnectionCheckOutcome::Ok, None).await;
    let row = settled(&mut client, &made, "ok");
    assert!(row["last_reason"].is_null(), "{row}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn only_the_node_a_check_went_to_can_answer_it() {
    let scratch = Scratch::new("connection-checks-forged");
    let hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    let (laptop, mut node) = checking_node(&hub, "Laptop", &[CONNECTION_CHECK_FEATURE]).await;
    let (_, mut other) = checking_node(&hub, "Other machine", &[]).await;
    let made = make(&mut client, "Sample inbox", json!({ "on": "node", "node": laptop }), cli("sample-tool", &[]));
    let order = check_of(&mut node, &made).await;
    // Another node answers under the check's id: nothing is kept.
    answer(&mut other, &order, ConnectionCheckOutcome::Broken, Some("forged")).await;
    std::thread::sleep(Duration::from_millis(700));
    assert_eq!(connection(&mut client, &made)["state"]["state"], "test");
    answer(&mut node, &order, ConnectionCheckOutcome::Ok, None).await;
    let row = settled(&mut client, &made, "ok");
    assert!(row["last_reason"].is_null(), "{row}");
}

/// No check of `connection` reaches the node for `quiet`.
async fn no_check(node: &mut StandIn, connection: &str, quiet: Duration) {
    let until = Instant::now() + quiet;
    loop {
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return;
        }
        match node.next(left).await {
            Ok(HubFrame::CheckConnection(order)) if order.connection.as_str() == connection => panic!("{connection} was checked"),
            Ok(HubFrame::Settings(settings)) => node.applied(&settings.id).await,
            Ok(_) => {}
            Err(why) if why.contains("no frame in time") => return,
            Err(why) => panic!("the line closed: {why}"),
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn nothing_is_checked_while_the_hub_or_the_node_is_paused_or_for_a_reader() {
    let scratch = Scratch::new("connection-checks-paused");
    let hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    let (laptop, mut node) = checking_node(&hub, "Laptop", &[CONNECTION_CHECK_FEATURE]).await;

    // A reader is never checked here: it stays in test, unmarked.
    let reader = client.created(
        "connection.make",
        json!({ "name": "Sample reader", "reader": "blob:reader-1", "runs_on": { "on": "kind", "kind": "any" }, "declares": { "reads": [{ "what": "inbox" }] } }),
    );
    no_check(&mut node, &reader, Duration::from_secs(2)).await;

    // A paused node: its connection waits, and is checked once it resumes.
    client.done("node.pause", json!({ "node": laptop }));
    let pinned = make(&mut client, "Sample inbox", json!({ "on": "node", "node": laptop }), cli("sample-tool", &[]));
    no_check(&mut node, &pinned, Duration::from_secs(2)).await;
    client.done("node.resume", json!({ "node": laptop }));
    let order = check_of(&mut node, &pinned).await;
    answer(&mut node, &order, ConnectionCheckOutcome::Ok, None).await;
    settled(&mut client, &pinned, "ok");

    // A paused hub: nothing is checked until it resumes.
    client.done("workspace.pause_hub", json!({}));
    client.done("connection.test", json!({ "connection": pinned }));
    no_check(&mut node, &pinned, Duration::from_secs(2)).await;
    client.done("workspace.resume_hub", json!({}));
    let order = check_of(&mut node, &pinned).await;
    answer(&mut node, &order, ConnectionCheckOutcome::Ok, None).await;
    settled(&mut client, &pinned, "ok");

    let row = connection(&mut client, &reader);
    assert_eq!(row["state"]["state"], "test", "{row}");
    assert!(row["last_checked"].is_null() && row["last_reason"].is_null(), "{row}");
}
