//! The bridge between the record and what the hub keeps beside it.
//!
//! The record decides pairing, renaming and revoking, steering and
//! interrupting; what the hub checks a hello and a client's token against
//! mirrors the record's rows, and its orders to a node follow the record's
//! events. These try to make the two disagree: a command sent twice, a
//! command the record refuses or skips, a node the record has never heard
//! of, and a stop or a steer with no turn to reach.

use crate::common;

use std::sync::Arc;
use std::time::Duration;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::{Actor, Applied, Command, DeviceId, Envelope, IdGen, Node, NodeId, Output, Rejected};
use serde_json::{json, Value};

fn command(value: Value) -> Command {
    serde_json::from_value(value).expect("a command")
}

fn made(applied: &Applied) -> String {
    match &applied.output {
        Output::Created { row } => row.id.clone(),
        other => panic!("expected a row, got {other:?}"),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_hubs_stores_follow_the_record_once_and_only_when_it_agrees() {
    let scratch = Scratch::new("bridge");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(now_ms()));
    let config = Config::at(&data);
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let member = Actor::Member { member: owner.clone() };
    let apply = |id: &str, value: Value| {
        let way = hub.way.clone();
        let envelope = Envelope::new(id, member.clone(), command(value));
        async move { tokio::time::timeout(Duration::from_secs(10), way.apply(envelope)).await.expect("an answer in time") }
    };
    let record_node = |id: String| {
        let record = hub.record.clone();
        async move { record.read(move |store| store.find::<Node>(&id)).await.unwrap() }
    };
    let digest = |key: &str| pill_hub::keys::digest(key);

    // A pairing sent twice is one pairing, under the record's id.
    let pair = json!({ "name": "node.pair", "args": { "name": "Office", "public_key": digest("office") } });
    let before = hub.keys.nodes().len();
    let first = apply("pair-1", pair.clone()).await.unwrap();
    let again = apply("pair-1", pair.clone()).await.unwrap();
    assert!(again.replayed && again.output == first.output);
    let office: NodeId = made(&first).parse().unwrap();
    assert_eq!(hub.keys.node(&office).expect("the keys store holds it").name, "Office");
    assert_eq!(hub.keys.nodes().len(), before + 1);

    // What the record refuses never reaches the keys store: a key already
    // paired, a pairing by an agent.
    let refused = apply("pair-2", json!({ "name": "device.pair", "args": { "name": "Phone", "public_key": digest("office") } })).await;
    assert!(matches!(refused, Err(Rejected::Conflict { .. })), "{refused:?}");
    assert!(hub.keys.devices().is_empty());
    let agent = Actor::Thread { thread: IdGen::new().id(1) };
    let by_agent = hub
        .way
        .apply(Envelope::new(
            "pair-3",
            agent,
            command(json!({ "name": "device.pair", "args": { "name": "Phone", "public_key": digest("phone") } })),
        ))
        .await;
    assert!(matches!(by_agent, Err(Rejected::MembersOnly { .. })), "{by_agent:?}");
    assert!(hub.keys.devices().is_empty());

    // A node the record has never heard of is nobody the hub knows.
    let old: NodeId = IdGen::new().id(2);
    // A rename the record skips or refuses leaves the keys store alone;
    // one it makes, the keys store follows.
    let same = apply("rename-1", json!({ "name": "node.rename", "args": { "node": office, "name": "Office" } })).await.unwrap();
    assert!(matches!(same.output, Output::Skipped { .. }));
    let unknown = apply("rename-2", json!({ "name": "node.rename", "args": { "node": old, "name": "Renamed" } })).await;
    assert!(matches!(unknown, Err(Rejected::NotFound { .. })), "{unknown:?}");
    assert!(hub.keys.node(&old).is_none());
    apply("rename-3", json!({ "name": "node.rename", "args": { "node": office, "name": "The office machine" } })).await.unwrap();
    assert_eq!(hub.keys.node(&office).unwrap().name, "The office machine");
    assert_eq!(record_node(office.to_string()).await.unwrap().name, "The office machine");

    // A device revoked, then revoked again, by the same command and by a
    // new one: once.
    let phone: DeviceId = made(
        &apply("pair-5", json!({ "name": "device.pair", "args": { "name": "Phone", "public_key": digest("phone") } })).await.unwrap(),
    )
    .parse()
    .unwrap();
    assert!(!hub.keys.device(&phone).unwrap().revoked);
    let revoke = json!({ "name": "device.revoke", "args": { "device": phone } });
    let first = apply("revoke-1", revoke.clone()).await.unwrap();
    assert_eq!(first.output, Output::Done);
    assert!(apply("revoke-1", revoke.clone()).await.unwrap().replayed);
    assert!(matches!(apply("revoke-2", revoke).await.unwrap().output, Output::Skipped { .. }));
    assert!(hub.keys.device(&phone).unwrap().revoked);

    // With no turn there is nothing for a node to be told: a stop is
    // skipped and a steer refused, both at once, with no node to wait for.
    apply("harness-1", json!({ "name": "harness.add", "args": { "name": "a-harness", "version": "1" } })).await.unwrap();
    let thread = made(&apply("thread-1", json!({ "name": "thread.create", "args": { "title": "Nothing running", "harness": "a-harness" } })).await.unwrap());
    let stop = apply("stop-1", json!({ "name": "thread.interrupt", "args": { "thread": thread } })).await.unwrap();
    assert!(matches!(stop.output, Output::Skipped { .. }), "{stop:?}");
    let steer = apply("steer-1", json!({ "name": "thread.steer", "args": { "thread": thread, "text": "Use March" } })).await;
    assert!(matches!(steer, Err(Rejected::Conflict { .. })), "{steer:?}");
}
