//! An Antigravity turn whose reply Google's content safety filters blocked
//! (`The response was blocked by content safety filters.`, streamed as the
//! whole reply) is no finished turn: it runs again once, at once, on a fresh
//! process; blocked again it fails with why and how to get past it. On any
//! other harness it is not run again.
//!
//! Run with `cargo test -p pill-hub --test resumes content_blocked_resume::`.

use crate::common;

use std::time::{Duration, Instant};

use common::*;
use pill_proto::wire::{HubFrame, NodeFrame, StartTurn, TurnEnd, TurnMark, TurnOutcome};
use pill_proto::ThreadId;
use serde_json::json;

const QUICK: Duration = Duration::from_secs(10);
/// Antigravity's end as its harness words it, and agy's words as streamed.
const BLOCKED: &str = "content_blocked: Antigravity ended the turn on a provider error: The response was blocked by content safety filters.";
const STREAMED: &str = "The response was blocked by content safety filters.";
/// The hub's least wait, long here: a run again that waits it is late.
const LEAST: &[(&str, &str)] = &[("PILL_HUB_RETRY_LEAST_MS", "5000")];
/// Under the hub's least wait: a run again sooner went at once.
const AT_ONCE: Duration = Duration::from_millis(4_000);

fn failed(error: &str) -> TurnMark {
    TurnMark::Ended { outcome: TurnOutcome::Failed, error: Some(error.into()), how: Some(TurnEnd::Failed), grant: None, prompt_persisted: false }
}

async fn a_turn(node: &mut StandIn) -> StartTurn {
    tokio::time::timeout(
        QUICK,
        node.until("a turn", |frame| match frame {
            HubFrame::StartTurn(turn) => Some(turn.clone()),
            _ => None,
        }),
    )
    .await
    .expect("a turn in time")
}

async fn no_turn(node: &mut StandIn) {
    while let Ok(frame) = node.next(Duration::from_millis(1_000)).await {
        assert!(!matches!(frame, HubFrame::StartTurn(_)), "run again: {frame:?}");
    }
}

/// The node shows a turn from `seq` to `seq + 2` in which its harness
/// streamed `words` before it ended with `end`.
async fn shown_saying(node: &mut StandIn, thread: &ThreadId, seq: u64, words: &str, end: TurnMark) {
    node.send(&NodeFrame::Entry(mark_piece(thread, seq, started()))).await;
    node.send(&NodeFrame::Entry(text_piece(thread, seq + 1, 1, false, words))).await;
    node.send(&NodeFrame::Entry(mark_piece(thread, seq + 2, end))).await;
    node.until("the end, acknowledged", |frame| acked(frame, thread, seq + 2)).await;
}

/// Starts a hub, a stand-in node and a thread on `harness`.
async fn a_thread(scratch: &Scratch, harness: &str) -> (HubProcess, Client, StandIn, String, ThreadId, String, String) {
    let hub = HubProcess::start(&scratch.dir, LEAST);
    let mut client = hub.client();
    client.harness(harness);
    let (node_id, key) = hub.pair("the laptop");
    let (node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let thread = client.created("thread.create", json!({ "title": "Pick a concept", "harness": harness }));
    let tid = thread_id(&thread);
    (hub, client, node, thread, tid, node_id, key)
}

fn at_rest(client: &mut Client, thread: &str) -> serde_json::Value {
    wait("the turn's end", QUICK, || {
        let (row, _) = client.thread(thread);
        (row["state"] != "running").then_some(row)
    })
}

/// Blocked with nothing else written, it runs again at once with its own
/// message, and ends well.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_blocked_reply_runs_again_at_once_with_its_own_message_and_ends_well() {
    let scratch = Scratch::new("content-blocked-again");
    let (_hub, mut client, mut node, thread, tid, _, _) = a_thread(&scratch, "antigravity").await;
    client.done("thread.send", json!({ "thread": thread, "text": "Merge the hotkey fix" }));
    let first = a_turn(&mut node).await;
    node.applied(&first.id).await;
    let blocked = Instant::now();
    shown_saying(&mut node, &tid, 1, STREAMED, failed(BLOCKED)).await;
    let again = a_turn(&mut node).await;
    assert!(blocked.elapsed() < AT_ONCE, "at once: {:?}", blocked.elapsed());
    assert_eq!(again.message.text, "Merge the hotkey fix");
    assert_eq!(client.thread(&thread).0["state"], "running");
    node.applied(&again.id).await;
    shown_saying(&mut node, &tid, 4, "Merged.", ended(TurnOutcome::Completed)).await;
    let row = at_rest(&mut client, &thread);
    assert_eq!(row["last_turn"]["how"], "completed", "{row}");
    no_turn(&mut node).await;
}

/// Blocked again, it fails with its code and how to get past it, and is not
/// run a third time. A later turn has its one run again afresh.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn blocked_again_it_fails_with_why_and_the_next_turn_starts_afresh() {
    let scratch = Scratch::new("content-blocked-twice");
    let (_hub, mut client, mut node, thread, tid, _, _) = a_thread(&scratch, "antigravity").await;
    let mut seq = 1;
    for (n, guidance) in ["This context was rejected upstream", "Repeated rejection on the same context (attempt 2)"].into_iter().enumerate() {
        client.done("thread.send", json!({ "thread": thread, "text": format!("Merge fix {n}") }));
        let first = a_turn(&mut node).await;
        node.applied(&first.id).await;
        shown_saying(&mut node, &tid, seq, "Checking the queue.", failed(BLOCKED)).await;
        let again = a_turn(&mut node).await;
        assert!(again.message.text.starts_with("Your last turn failed before it finished:"), "told to carry on: {:?}", again.message.text);
        node.applied(&again.id).await;
        shown_saying(&mut node, &tid, seq + 3, "Checking the queue.", failed(BLOCKED)).await;
        seq += 6;
        let row = at_rest(&mut client, &thread);
        assert_eq!(row["last_turn"]["how"], "failed", "{row}");
        let reason = row["last_turn"]["reason"].as_str().unwrap_or_default();
        assert!(reason.starts_with(BLOCKED) && reason.contains(guidance), "{reason}");
        no_turn(&mut node).await;
    }
}

/// A hub restarted before the one run again began sends that same one, and
/// blocked again it fails: the restart gives it no second.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_restart_gives_a_blocked_turn_no_second_run_again() {
    let scratch = Scratch::new("content-blocked-restart");
    let (mut hub, mut client, mut node, thread, tid, node_id, key) = a_thread(&scratch, "antigravity").await;
    client.done("thread.send", json!({ "thread": thread, "text": "Merge the hotkey fix" }));
    let first = a_turn(&mut node).await;
    node.applied(&first.id).await;
    shown_saying(&mut node, &tid, 1, "Checking the queue.", failed(BLOCKED)).await;
    // The run again is sent; the node never takes it, and the hub restarts.
    let again = a_turn(&mut node).await;
    drop(node);
    hub.stop();
    hub.start_again();
    let mut client = hub.client();
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let carried = a_turn(&mut node).await;
    assert_eq!(carried.id, again.id, "the same run again, never another");
    node.applied(&carried.id).await;
    shown_saying(&mut node, &tid, 4, "Checking the queue.", failed(BLOCKED)).await;
    let row = at_rest(&mut client, &thread);
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
    no_turn(&mut node).await;
}

/// On any other harness it fails at once.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn on_another_harness_a_blocked_reply_is_not_run_again() {
    let scratch = Scratch::new("content-blocked-other");
    let (_hub, mut client, mut node, thread, tid, _, _) = a_thread(&scratch, "a-harness").await;
    client.done("thread.send", json!({ "thread": thread, "text": "Merge the hotkey fix" }));
    let first = a_turn(&mut node).await;
    node.applied(&first.id).await;
    shown_saying(&mut node, &tid, 1, "Checking the queue.", failed(BLOCKED)).await;
    let row = at_rest(&mut client, &thread);
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
    no_turn(&mut node).await;
}
