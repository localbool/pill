//! Auto-settle's word from the node: a stand-in node's state frames say
//! whether its thread's harness holds background work, and the hub tells
//! the record (`hub.thread_holds_work`) when that changes. Its end starts
//! the thread's auto-settle window again (`settle_after_at`). The node says
//! it as `holds_background` (any background work, shells included), apart
//! from `holds_work` (model work, which keeps the token served). A node from
//! before the `holds_background` feature never says it: a thread with a
//! process there is held until the node says it has none.
//!
//! Run with `cargo test -p pill-hub --test asks auto_settle::`.

use crate::common;

use std::time::Duration;

use common::*;
use pill_proto::wire::{HubFrame, LiveState, NodeFrame, StartTurn, StateFrame, TurnOutcome, HOLDS_BACKGROUND_FEATURE};
use pill_proto::ThreadId;
use serde_json::json;

const WITHIN: Duration = Duration::from_secs(20);

async fn turn_for(node: &mut StandIn, thread: &ThreadId) -> StartTurn {
    tokio::time::timeout(
        WITHIN,
        node.until("a turn", |frame| match frame {
            HubFrame::StartTurn(turn) if &turn.thread == thread => Some(turn.clone()),
            _ => None,
        }),
    )
    .await
    .expect("a turn in time")
}

fn state(thread: &ThreadId, state: LiveState, holds_work: bool) -> NodeFrame {
    NodeFrame::State(StateFrame { thread: thread.clone(), state, at: now_ms(), last_seq: 0, holds_work: false, holds_background: holds_work })
}

/// A stand-in node of this build, or of one from before `holds_background`.
async fn node(hub: &HubProcess, node_id: &str, key: &str, says_holds_work: bool) -> StandIn {
    let features: &[&str] = if says_holds_work { &["durable_steer", HOLDS_BACKGROUND_FEATURE] } else { &["durable_steer"] };
    match StandIn::hello_full(&hub.address(), node_id, key, None, false, features).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    }
}

/// A hub, a stand-in node, and a thread whose first turn that node took.
async fn taken(scratch: &Scratch, says_holds_work: bool) -> (HubProcess, Client, StandIn, String, ThreadId) {
    let hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let mut node = node(&hub, &node_id, &key, says_holds_work).await;
    let thread = client.created("thread.create", json!({ "title": "Run the long build", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Run the long build" }));
    let turn = turn_for(&mut node, &tid).await;
    node.applied(&turn.id).await;
    (hub, client, node, thread, tid)
}

#[tokio::test]
async fn a_nodes_word_of_background_work_reaches_the_record_and_its_end_starts_a_fresh_window() {
    let scratch = Scratch::new("auto-settle-holds-work");
    let (_hub, mut client, mut node, thread, tid) = taken(&scratch, true).await;
    assert!(client.thread(&thread).0.get("holds_work").is_none(), "none held before the node says so");

    // Running with nothing in the background: nothing held.
    node.send(&state(&tid, LiveState::Running, false)).await;
    node.send(&state(&tid, LiveState::Running, true)).await;
    wait("background work, recorded", WITHIN, || (client.thread(&thread).0["holds_work"] == true).then_some(()));
    assert!(client.thread(&thread).0.get("settle_after_at").is_none());

    let before = now_ms();
    node.send(&state(&tid, LiveState::Warm, false)).await;
    let row = wait("its end, recorded", WITHIN, || {
        let (row, _) = client.thread(&thread);
        row.get("holds_work").is_none().then_some(row)
    });
    let fresh = row["settle_after_at"].as_i64().expect("a fresh window once its work ended");
    assert!(fresh >= before - 1_000, "{fresh} from its end, not before ({before})");
}

/// A node from before `holds_background`: whatever its frame says, a thread with a
/// process there is held, and freed only once the node says it is asleep.
#[tokio::test]
async fn an_older_nodes_warm_thread_is_held_until_it_sleeps() {
    let scratch = Scratch::new("auto-settle-older-node");
    let (_hub, mut client, mut node, thread, tid) = taken(&scratch, false).await;
    node.send(&state(&tid, LiveState::Warm, false)).await;
    wait("held for an older node", WITHIN, || (client.thread(&thread).0["holds_work"] == true).then_some(()));
    node.send(&state(&tid, LiveState::Asleep, false)).await;
    wait("freed once asleep", WITHIN, || client.thread(&thread).0.get("holds_work").is_none().then_some(()));
}

/// A member's message in a settled thread brings it back and is taken by a
/// turn, in one command: the hub reads `thread.unarchived` then
/// `thread.message_queued`, holds no background work for it, and hands the
/// message to the thread's node.
#[tokio::test]
async fn a_members_message_in_a_settled_thread_brings_it_back_and_starts_a_turn() {
    let scratch = Scratch::new("auto-settle-restore-on-send");
    let (_hub, mut client, mut node, thread, tid) = taken(&scratch, true).await;
    // Its first turn ends, with background work held, and it is settled.
    node.send(&NodeFrame::Entry(mark_piece(&tid, 1, started()))).await;
    node.send(&state(&tid, LiveState::Running, true)).await;
    node.send(&NodeFrame::Entry(mark_piece(&tid, 2, ended(TurnOutcome::Completed)))).await;
    tokio::time::timeout(WITHIN, node.until("the end, acknowledged", |frame| acked(frame, &tid, 2))).await.expect("its end in time");
    wait("its turn over", WITHIN, || (client.thread(&thread).0["state"] != "running").then_some(()));
    client.done("thread.archive", json!({ "thread": thread }));
    let row = wait("settled", WITHIN, || {
        let (row, _) = client.thread(&thread);
        (row["state"] == "archived").then_some(row)
    });
    assert!(row.get("holds_work").is_none(), "settling clears background work: {row}");

    // No Restore first: the member writes, and it comes back and runs.
    let before = now_ms();
    client.done("thread.send", json!({ "thread": thread, "text": "One more thing" }));
    let turn = turn_for(&mut node, &tid).await;
    assert_eq!(turn.message.text, "One more thing", "the member's message is the turn's");
    let row = client.thread(&thread).0;
    assert_ne!(row["state"], "archived", "{row}");
    assert!(row.get("holds_work").is_none(), "{row}");
    let fresh = row["settle_after_at"].as_i64().expect("a fresh auto-settle window");
    assert!(fresh >= before - 1_000, "{fresh} from the message, not before ({before})");
}
