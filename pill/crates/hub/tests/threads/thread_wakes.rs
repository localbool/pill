//! A thread's own wake (`wake.set` on a thread), end to end through a
//! running hub: when it comes due the hub's tick fires it, and the thread
//! at rest gets a turn told which wake fired; a thread whose turn runs is
//! steered it instead. Before, the wake was only marked fired and the
//! thread never woke (6/6 wakes on live merge threads).
//!
//! Run with `cargo test -p pill-hub --test threads thread_wakes::`.

use crate::common;

use std::time::Duration;

use common::*;
use pill_proto::wire::{HubFrame, NodeFrame, StartTurn, Steer, TurnOutcome};
use pill_proto::ThreadId;
use serde_json::{json, Value};

const QUICK: Duration = Duration::from_secs(30);

async fn turn_of(node: &mut StandIn, thread: &ThreadId) -> StartTurn {
    tokio::time::timeout(
        QUICK,
        node.until("a turn of the woken thread", |frame| match frame {
            HubFrame::StartTurn(turn) if &turn.thread == thread => Some(turn.clone()),
            _ => None,
        }),
    )
    .await
    .expect("a turn in time")
}

/// Runs a turn's start on the stand-in and waits for the hub to have it.
async fn begun(node: &mut StandIn, thread: &ThreadId, turn: &StartTurn, seq: u64) {
    node.applied(&turn.id).await;
    node.send(&NodeFrame::Entry(mark_piece(thread, seq, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, thread, seq)).await;
}

fn wake_state(client: &mut Client, wake: &str) -> String {
    let rows = client.get("rows", json!({ "kind": "wake" }));
    let row = rows.as_array().unwrap().iter().map(|r| &r["row"]).find(|r| r["id"] == wake).unwrap_or_else(|| panic!("no wake {wake}: {rows}"));
    row["state"].as_str().unwrap_or_default().to_owned()
}

fn set_wake(client: &mut Client, thread: &str, in_ms: i64) -> String {
    let set: Value = client.done("wake.set", json!({ "target": { "kind": "thread", "thread": thread }, "due_at": now_ms() + in_ms }));
    set["output"]["row"]["id"].as_str().unwrap_or_else(|| panic!("no wake id: {set}")).to_owned()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_due_wake_starts_a_turn_of_the_thread_at_rest() {
    let scratch = Scratch::new("thread-wakes-rest");
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_TICK_MS", "100")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, node_key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &node_key).await;

    let thread = client.created("thread.create", json!({ "title": "Merge #633", "harness": "a-harness" }));
    let id: ThreadId = thread.parse().unwrap();
    client.done("thread.send", json!({ "thread": thread, "text": "Merge it when CI is green" }));
    let first = turn_of(&mut node, &id).await;
    begun(&mut node, &id, &first, 1).await;
    node.send(&NodeFrame::Entry(mark_piece(&id, 2, ended(TurnOutcome::Completed)))).await;
    client.at_rest(&thread, 1, SOON);

    // Not asserted `pending` here: on a slow runner the 100 ms tick may fire
    // it before the read. What matters is that it fires and wakes the thread.
    let wake = set_wake(&mut client, &thread, 1_500);

    // Due: the hub's tick fires it, and the thread wakes with a turn.
    let woke = turn_of(&mut node, &id).await;
    let said = serde_json::to_string(&woke.message).unwrap();
    assert!(said.contains(&format!("Your wake {wake} fired")), "told which wake: {said}");
    assert_eq!(wake_state(&mut client, &wake), "fired");
    let (row, _) = client.thread(&thread);
    assert_eq!(row["state"], "running", "{row}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_due_wake_is_steered_into_a_running_turn() {
    let scratch = Scratch::new("thread-wakes-running");
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_TICK_MS", "100")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, node_key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &node_key).await;

    let thread = client.created("thread.create", json!({ "title": "Merge #635", "harness": "a-harness" }));
    let id: ThreadId = thread.parse().unwrap();
    client.done("thread.send", json!({ "thread": thread, "text": "Watch CI" }));
    let first = turn_of(&mut node, &id).await;
    begun(&mut node, &id, &first, 1).await;

    let wake = set_wake(&mut client, &thread, 1_500);
    let steer: Steer = tokio::time::timeout(
        QUICK,
        node.until("the wake, steered", |frame| match frame {
            HubFrame::Steer(steer) if steer.thread == id => Some(steer.clone()),
            HubFrame::StartTurn(turn) if turn.thread == id => panic!("a turn was started instead: {}", turn.message.text),
            _ => None,
        }),
    )
    .await
    .expect("a steer in time");
    assert!(steer.message.text.contains(&format!("Your wake {wake} fired")), "{}", steer.message.text);
    assert_eq!(steer.ephemeral, Some(false), "a wake outlives its turn");
    assert_eq!(wake_state(&mut client, &wake), "fired");
}
