//! A reconcile leaves alone a running turn that is not on its node yet
//! (#1130 Review 1 P2-2 and M1), with a stand-in node: a turn waiting for
//! a node (here it is to run in its node's Isolated VM, and its node, a
//! version from before them, runs none) is neither ended nor held because
//! the end its node shows is an earlier turn's, whether that is
//!
//! - a turn the hub cut while its node was away, whose late end the node
//!   sends once it is back and nobody is told of, or
//! - a turn that failed for good at a limit, told already.
//!
//! The turn keeps running, and runs its own message once it may run on
//! the machine itself.
//!
//! Run with `cargo test -p pill-hub --test restarts reconcile_unhanded::`.

use crate::common;

use std::time::Duration;

use common::*;
use pill_proto::vm::{VmDriverKind, VmReport, VmSettings};
use pill_proto::wire::{HubFrame, NodeFrame, StartTurn, TurnEnd, TurnMark, TurnOutcome};
use pill_proto::ThreadId;
use serde_json::{json, Value};

const WITHIN: Duration = Duration::from_secs(20);
const LIMIT: &str = "429 Too Many Requests: rate limit reached";
const RETRY_TEXT: &str = "Carry on after the limit.";

async fn turn_for(node: &mut StandIn, thread: &ThreadId) -> StartTurn {
    node.until("a turn", |frame| match frame {
        HubFrame::StartTurn(turn) if &turn.thread == thread => Some(turn.clone()),
        _ => None,
    })
    .await
}

/// The node shows a turn from `seq` to `seq + 2` in which its harness wrote
/// words before it ended with `end`.
async fn shown_writing(node: &mut StandIn, thread: &ThreadId, seq: u64, end: TurnMark) {
    node.send(&NodeFrame::Entry(mark_piece(thread, seq, started()))).await;
    node.send(&NodeFrame::Entry(text_piece(thread, seq + 1, 1, false, "Working on it"))).await;
    node.send(&NodeFrame::Entry(mark_piece(thread, seq + 2, end))).await;
    node.until("the end, acknowledged", |frame| acked(frame, thread, seq + 2)).await;
}

fn not_running(client: &mut Client, thread: &str) -> Value {
    wait("the turn's end", WITHIN, || {
        let (row, _) = client.thread(thread);
        (row["state"] != "running").then_some(row)
    })
}

/// The node, on a version that runs Isolated VMs, with its VM in places.
async fn with_vm(hub: &HubProcess, client: &mut Client, node_id: &str, key: &str) -> StandIn {
    let (mut node, _) = StandIn::welcomed_with_vm(&hub.address(), node_id, key).await;
    node.send(&NodeFrame::Vm(VmReport { available: true, reason: None, driver: VmDriverKind::VirtualizationFramework, settings: VmSettings::default(), active: vec![] })).await;
    wait("the VM in places", WITHIN, || {
        let places = client.get("read", json!({ "name": "places.list" }));
        let machine = places["machines"].as_array()?.iter().find(|m| m["id"] == node_id)?.clone();
        (machine["microvm"]["available"] == true).then_some(())
    });
    node
}

/// The thread is to run in its node's Isolated VM, which its node, put
/// back to a version from before them, never runs: the member's next
/// message starts a turn the record runs and the hub sends nowhere. Its
/// turn, as the record has it.
fn running_unhanded(client: &mut Client, thread: &str, text: &str) -> Value {
    client.done("thread.send", json!({ "thread": thread, "text": text }));
    let row = wait("the next turn, running", WITHIN, || {
        let (row, _) = client.thread(thread);
        (row["state"] == "running" && row["turn"].is_string()).then_some(row)
    });
    row["turn"].clone()
}

/// The node, connected, comes back again before it counts as away: the
/// hub reconciles every thread on it. A reconcile has then run, and the
/// running turn is still the one it was, neither ended nor held; then the
/// thread may run on the machine itself, its node comes back once more
/// (the waiting turn is tried again there), and the turn runs its own
/// message to a good end.
#[allow(clippy::too_many_arguments)]
async fn kept_and_run(hub: &HubProcess, client: &mut Client, node: StandIn, node_id: &str, key: &str, thread: &str, tid: &ThreadId, turn: &Value, seq: u64) {
    node.close().await;
    let (node, _) = StandIn::welcomed(&hub.address(), node_id, key).await;
    tokio::time::sleep(Duration::from_millis(1_000)).await;
    let (row, _) = client.thread(thread);
    assert_eq!((&row["state"], &row["turn"]), (&json!("running"), turn), "the reconcile ended a turn not on its node: {row}");

    client.done("thread.set_target", json!({ "thread": thread, "target": format!("node:{node_id}") }));
    node.close().await;
    let (mut node, _) = StandIn::welcomed(&hub.address(), node_id, key).await;
    let next = turn_for(&mut node, tid).await;
    assert!(next.message.text.contains("And the folders"), "its own message: {:?}", next.message.text);
    assert!(!next.message.text.contains(RETRY_TEXT), "never held as if it stopped at a limit: {:?}", next.message.text);
    node.applied(&next.id).await;
    shown_writing(&mut node, tid, seq, ended(TurnOutcome::Completed)).await;
    let row = not_running(client, thread);
    assert_eq!(row["last_turn"]["how"], "completed", "{row}");
}

/// A turn cut while its node was away; the node, back with no Isolated VMs,
/// sends that turn's late end while the next turn waits to run in one;
/// a reconcile (the node coming back again) does not end it with that end.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_cut_turns_late_end_never_ends_the_next_turn_waiting_for_its_node() {
    let scratch = Scratch::new("reconcile-unhanded-cut");
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_NODE_AWAY_MS", "1500")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let mut node = with_vm(&hub, &mut client, &node_id, &key).await;
    let thread = client.created("thread.create", json!({ "title": "Count the files", "harness": "a-harness" }));
    let tid = thread_id(&thread);

    // The first turn begins on the machine itself; its next turns are to
    // run in the VM. Then the node goes away: the turn is cut.
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = turn_for(&mut node, &tid).await;
    node.applied(&first.id).await;
    node.send(&NodeFrame::Entry(mark_piece(&tid, 1, started()))).await;
    node.send(&NodeFrame::Entry(text_piece(&tid, 2, 1, false, "Counting"))).await;
    node.until("the pieces, acknowledged", |frame| acked(frame, &tid, 2)).await;
    client.done("thread.set_target", json!({ "thread": thread, "target": format!("vm:{node_id}") }));
    node.close().await;
    let cut = not_running(&mut client, &thread);
    assert_eq!(cut["last_turn"]["how"], "interrupted", "{cut}");

    // Back on a version with no Isolated VMs: the next turn, to run in
    // one, waits. Then the node sends the cut turn's own end, late.
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let turn = running_unhanded(&mut client, &thread, "And the folders");
    node.send(&NodeFrame::Entry(mark_piece(&tid, 3, ended(TurnOutcome::Completed)))).await;
    node.until("the late end, acknowledged", |frame| acked(frame, &tid, 3)).await;

    kept_and_run(&hub, &mut client, node, &node_id, &key, &thread, &tid, &turn, 4).await;
}

/// A turn that failed for good at a limit (told already); the next turn
/// waits for the node, and a reconcile does not hold it as if it had
/// stopped at that limit.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_earlier_turns_failure_at_a_limit_never_holds_the_next_turn_waiting_for_its_node() {
    let scratch = Scratch::new("reconcile-unhanded-failed");
    let env = [("PILL_HUB_RETRY_TRIES", "1"), ("PILL_HUB_RETRY_MS", "100"), ("PILL_HUB_RETRY_LEAST_MS", "100"), ("PILL_HUB_RETRY_TEXT", RETRY_TEXT)];
    let hub = HubProcess::start(&scratch.dir, &env);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let mut node = with_vm(&hub, &mut client, &node_id, &key).await;
    let thread = client.created("thread.create", json!({ "title": "Count the files", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    let limit = || TurnMark::Ended { outcome: TurnOutcome::Failed, error: Some(LIMIT.into()), how: Some(TurnEnd::Failed), grant: None, prompt_persisted: false, turn_id: None };

    // The first turn stops at a limit, is tried again once, and stops at
    // it again: it fails for good, and the record is told.
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = turn_for(&mut node, &tid).await;
    node.applied(&first.id).await;
    shown_writing(&mut node, &tid, 1, limit()).await;
    let again = turn_for(&mut node, &tid).await;
    assert!(again.message.text.contains(RETRY_TEXT), "{:?}", again.message.text);
    node.applied(&again.id).await;
    shown_writing(&mut node, &tid, 4, limit()).await;
    let failed = not_running(&mut client, &thread);
    assert_eq!(failed["last_turn"]["how"], "failed", "{failed}");

    // Its next turns are to run in the VM, and the node is put back to a
    // version with no Isolated VMs: the next turn waits.
    client.done("thread.set_target", json!({ "thread": thread, "target": format!("vm:{node_id}") }));
    node.close().await;
    let (node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let turn = running_unhanded(&mut client, &thread, "And the folders");

    kept_and_run(&hub, &mut client, node, &node_id, &key, &thread, &tid, &turn, 7).await;
}
