//! The owner's assistant thread never waits for a full place, and is told
//! of its helpers that do: end to end through the hub and a stand-in node,
//! a place that runs one thread at once is full, yet the assistant's turn
//! starts; a helper of it waits; a member's steer into the running turn
//! and the assistant's next turn carry a `[Queued subagents/helpers]` note
//! in the message's context (never its opening), naming the helper, where
//! it stands and why; and a helper that queues never wakes the assistant
//! at rest.
//!
//! Run with `cargo test -p pill-hub --test consults queued_helpers_context::`.

use crate::common;

use std::sync::Arc;
use std::time::Duration;

use common::*;
use pill_hub::{Config, Hub, SystemClock};
use pill_proto::wire::{HubFrame, StartTurn, Steer, TurnOutcome};
use pill_proto::ThreadId;
use serde_json::json;

const KEY: &str = "the-key-this-node-was-given";
const QUICK: Duration = Duration::from_secs(30);
const NOTE: &str = "[Queued subagents/helpers";

async fn turn_for(node: &mut StandIn, thread: &ThreadId, what: &str) -> StartTurn {
    tokio::time::timeout(
        QUICK,
        node.until(what, |frame| match frame {
            HubFrame::StartTurn(turn) if &turn.thread == thread => Some(turn.clone()),
            _ => None,
        }),
    )
    .await
    .unwrap_or_else(|_| panic!("{what}, in time"))
}

/// Runs a turn's start on the stand-in and waits for the hub to have it.
async fn begun(node: &mut StandIn, thread: &ThreadId, turn: &StartTurn, seq: u64) {
    node.applied(&turn.id).await;
    node.send(&pill_proto::wire::NodeFrame::Entry(mark_piece(thread, seq, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, thread, seq)).await;
}

/// No turn of `thread` reaches the node for a while.
async fn no_turn(node: &mut StandIn, thread: &ThreadId, within: Duration) {
    let seen = tokio::time::timeout(
        within,
        node.until("no turn", |frame| match frame {
            HubFrame::StartTurn(turn) if &turn.thread == thread => Some(turn.message.text.clone()),
            _ => None,
        }),
    )
    .await;
    assert!(seen.is_err(), "a turn was started: {seen:?}");
}

fn state_of(client: &mut Client, thread: &str) -> String {
    client.thread(thread).0["state"].as_str().unwrap_or_default().to_owned()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_assistant_starts_past_a_full_place_and_is_told_of_its_queued_helpers() {
    let scratch = Scratch::new("queued-helpers-context");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(SystemClock);
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    config.harness = Some("a-harness".into());
    config.node_away_ms = 600_000;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock).await.unwrap();
    let mut client = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    client.harness("a-harness");
    let node_id = pill_proto::IdGen::new().id::<pill_proto::NodeId>(1).to_string();
    client.done("node.pair", json!({ "id": node_id, "name": "the machine", "public_key": pill_hub::keys::digest(KEY) }));

    // An assistant line makes the owner's assistant thread.
    client.done("channel.add", json!({ "name": "Line", "kind": "example", "assistant": true }));
    let workspace = client.get("row", json!({ "kind": "workspace", "id": pill_proto::WORKSPACE_KEY }));
    let assistant = workspace["row"]["assistant_thread"].as_str().unwrap_or_else(|| panic!("no assistant thread: {workspace}")).to_owned();
    let mine: ThreadId = assistant.parse().unwrap();

    let mut node = match StandIn::hello_full(&format!("ws://{}", hub.node_address()), &node_id, KEY, None, false, &[]).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    };

    // The machine's place runs one thread at once.
    let places = client.get("rows", json!({ "kind": "place" }));
    let place = places
        .as_array()
        .unwrap()
        .iter()
        .map(|place| &place["row"])
        .find(|place| place["node"].as_str() == Some(node_id.as_str()))
        .unwrap_or_else(|| panic!("the machine's place: {places}"))["id"]
        .as_str()
        .unwrap()
        .to_owned();
    client.done("place.update", json!({ "place": place, "at_once": 1 }));

    // A thread of work takes that one room.
    let busy = client.created("thread.create", json!({ "title": "Busy", "harness": "a-harness" }));
    let bid: ThreadId = busy.parse().unwrap();
    client.done("thread.send", json!({ "thread": busy, "text": "Work on it" }));
    let turn = turn_for(&mut node, &bid, "the busy thread's turn").await;
    begun(&mut node, &bid, &turn, 1).await;

    // The owner's assistant still starts, and with no helper queued its
    // turn is told nothing of any.
    client.done("thread.send", json!({ "thread": assistant, "text": "hi" }));
    let first = turn_for(&mut node, &mine, "the assistant's turn past the full place").await;
    assert!(!first.message.context.as_deref().unwrap_or_default().contains(NOTE), "{:?}", first.message.context);
    begun(&mut node, &mine, &first, 1).await;
    assert_eq!(state_of(&mut client, &assistant), "running");

    // Its helper is not exempt: it waits for the place.
    let helper = client.created(
        "thread.create",
        json!({ "title": "Look up the bill", "harness": "a-harness", "parent": { "thread": assistant, "as": "helper" } }),
    );
    client.done("thread.send", json!({ "thread": helper, "text": "Find the bill" }));
    wait("the helper, queued", QUICK, || (state_of(&mut client, &helper) == "queued").then_some(()));

    // The member steers into the running turn: it is told the helper waits.
    client.done("thread.steer", json!({ "thread": assistant, "text": "is my helper done?" }));
    let steer: Steer = tokio::time::timeout(
        QUICK,
        node.until("the member's steer", |frame| match frame {
            HubFrame::Steer(steer) if steer.thread == mine => Some(steer.clone()),
            _ => None,
        }),
    )
    .await
    .expect("the steer in time");
    let said = steer.message.context.clone().unwrap_or_default();
    assert!(said.contains(NOTE), "{said}");
    assert!(said.contains(&helper) && said.contains("Look up the bill"), "{said}");
    assert!(said.contains("#1 of 1") && said.contains("runs 1 at once"), "{said}");
    node.applied(&steer.id).await;

    // Its turn ends: it is at rest. A helper that queues now never wakes it.
    node.send(&pill_proto::wire::NodeFrame::Entry(mark_piece(&mine, 2, ended(TurnOutcome::Completed)))).await;
    client.at_rest(&assistant, 1, QUICK);
    let second = client.created(
        "thread.create",
        json!({ "title": "Check the calendar", "harness": "a-harness", "parent": { "thread": assistant, "as": "helper" } }),
    );
    client.done("thread.send", json!({ "thread": second, "text": "Check it" }));
    wait("the second helper, queued", QUICK, || (state_of(&mut client, &second) == "queued").then_some(()));
    no_turn(&mut node, &mine, Duration::from_millis(1_500)).await;
    assert_ne!(state_of(&mut client, &assistant), "running", "the assistant stays at rest");

    // His next message: the turn's context names both, in line; its opening
    // says nothing of them.
    client.done("thread.send", json!({ "thread": assistant, "text": "and now?" }));
    let next = turn_for(&mut node, &mine, "the assistant's next turn").await;
    let context = next.message.context.clone().unwrap_or_default();
    assert!(context.contains(NOTE), "{context}");
    assert!(context.contains(&helper) && context.contains(&second), "{context}");
    assert!(context.contains("#1 of 2") && context.contains("#2 of 2"), "{context}");
    let opening = serde_json::to_string(&next.opening).unwrap();
    assert!(!opening.contains(NOTE) && !opening.contains(&helper), "the opening stays as cached: {opening}");
    node.applied(&next.id).await;

    drop(client);
    node.close().await;
    hub.stop().await;
}
