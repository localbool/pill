//! A turn that fails because Pill's own relay to the hub's gateway was away
//! for a moment (the node's loopback proxy or a sandbox's tunnel with no
//! hub, `pill-gateway` with the hub away or stopping: a hub disconnect or
//! restart) runs again at once on a fresh process and carries on. It is
//! never held as a limit, never starts a usage-limit watch, and never
//! limits an account or a model: whether its status is the `502` it now
//! carries or the `503` a node or gateway from before sent.
//!
//! A provider's real overload, as Claude Code reports a run of them
//! ("Repeated 529 Overloaded errors … check your inference gateway
//! (127.0.0.1:…)"), is still held and tried again, but never starts a
//! usage-limit watch either: only a usage, rate or quota limit does.
//!
//! Run with `cargo test -p pill-hub --test resumes relay_disconnect_recovery::`.

use crate::common;

use std::time::Duration;

use common::*;
use pill_proto::wire::{HubFrame, NodeFrame, StartTurn, TurnEnd, TurnMark, TurnOutcome};
use pill_proto::ThreadId;
use serde_json::json;

const QUICK: Duration = Duration::from_secs(10);

/// What Claude Code says of the node's loopback proxy with no hub, now.
const PROXY_502: &str = r#"API Error: 502 {"type":"error","error":{"type":"gateway_proxy","origin":"gateway","message":"no hub gateway is set for this node: try again shortly"}}"#;
/// ...and of a sandbox's tunnel whose hub dropped, from a node from before.
const TUNNEL_503: &str = r#"API Error: 503 {"type":"error","error":{"type":"gateway_tunnel","message":"the sandbox's connection to its hub dropped: try again"}}"#;
/// ...and of `pill-gateway` with the hub away, now.
const HUB_AWAY_502: &str = r#"API Error: 502 {"type":"error","error":{"type":"api_error","message":"pill.dev gateway: the token is not one the gateway has seen, and the hub cannot be asked now; try again","code":"hub_away","origin":"gateway"}}"#;
/// ...and of `pill-gateway` stopping, from a gateway from before.
const STOPPING_503: &str = r#"API Error: 503 {"type":"error","error":{"type":"overloaded_error","message":"pill.dev gateway: the gateway is stopping","code":"stopping","origin":"gateway"}}"#;
/// A provider's real overload, as Claude Code reports a run of them on a
/// loopback gateway.
const REPEATED_529: &str = "API Error: Repeated 529 Overloaded errors. The API is at capacity \u{2014} this is usually temporary. Try again in a moment. If it persists, check your inference gateway (127.0.0.1:54321).";
/// A real usage limit.
const LIMIT_429: &str = "429 Too Many Requests: rate limit reached";

/// A held turn waits a minute here: a relay fault that was held would
/// never run again within [`QUICK`].
const HELD_LONG: &[(&str, &str)] = &[("PILL_HUB_RETRY_MS", "60000"), ("PILL_HUB_RETRY_LEAST_MS", "60000"), ("PILL_HUB_LIMIT_WATCH_MS", "60000")];

fn failed(error: &str) -> TurnMark {
    TurnMark::Ended { outcome: TurnOutcome::Failed, error: Some(error.into()), how: Some(TurnEnd::Failed), grant: None, prompt_persisted: false, turn_id: None }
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

async fn no_turn(node: &mut StandIn, within: Duration) -> bool {
    tokio::time::timeout(
        within,
        node.until("no turn", |frame| match frame {
            HubFrame::StartTurn(turn) => Some(turn.clone()),
            _ => None,
        }),
    )
    .await
    .is_err()
}

/// The node shows a turn from `seq` to `seq + 2` in which its harness wrote
/// words before it ended with `end`.
async fn shown_writing(node: &mut StandIn, thread: &ThreadId, seq: u64, end: TurnMark) {
    node.send(&NodeFrame::Entry(mark_piece(thread, seq, started()))).await;
    node.send(&NodeFrame::Entry(text_piece(thread, seq + 1, 1, false, "Working on it"))).await;
    node.send(&NodeFrame::Entry(mark_piece(thread, seq + 2, end))).await;
    node.until("the end, acknowledged", |frame| acked(frame, thread, seq + 2)).await;
}

/// The node shows a turn from `seq` to `seq + 1`, ending with `end`.
async fn shown(node: &mut StandIn, thread: &ThreadId, seq: u64, end: TurnMark) {
    node.send(&NodeFrame::Entry(mark_piece(thread, seq, started()))).await;
    node.send(&NodeFrame::Entry(mark_piece(thread, seq + 1, end))).await;
    node.until("the end, acknowledged", |frame| acked(frame, thread, seq + 1)).await;
}

/// Told to carry on after Pill's own relay was away, blaming no provider.
fn carries_on(turn: &StartTurn) -> bool {
    turn.message.text.contains("Pill's gateway relay was briefly unavailable") && turn.message.text.contains("Carry on") && !turn.message.text.contains("provider")
}

fn at_rest(client: &mut Client, thread: &str) -> serde_json::Value {
    wait("the turn's end", QUICK, || {
        let (row, _) = client.thread(thread);
        (row["state"] != "running").then_some(row)
    })
}

/// The hub's whole log so far.
fn hub_log(scratch: &Scratch) -> String {
    std::fs::read_to_string(scratch.dir.join("hub.log")).unwrap_or_default()
}

/// Nothing in the hub's log says the thread was held at a limit, held on an
/// overload, or watched for a limit.
fn never_held_nor_watched(scratch: &Scratch, why: &str) {
    let log = hub_log(scratch);
    for said in ["usage-limit watch", "stopped at a limit", "hit a transient provider error"] {
        assert!(!log.contains(said), "{why}: the log says {said:?}:\n{log}");
    }
}

async fn a_hub(scratch: &Scratch, env: &[(&str, &str)]) -> (HubProcess, Client, StandIn, String, String) {
    let hub = HubProcess::start(&scratch.dir, env);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    (hub, client, node, node_id, key)
}

/// Each way the relay is away, `502` now and `503` from before: the turn
/// runs again at once on a fresh process, told to carry on, and ends well;
/// never held (a hold waits a minute here), never watched for a limit.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_relay_away_runs_again_at_once_and_is_never_held_nor_watched() {
    let scratch = Scratch::new("relay-away-runs-again");
    let (_hub, mut client, mut node, _, _) = a_hub(&scratch, HELD_LONG).await;
    for (n, fault) in [PROXY_502, TUNNEL_503, HUB_AWAY_502, STOPPING_503].into_iter().enumerate() {
        let thread = client.created("thread.create", json!({ "title": format!("Relay away {n}"), "harness": "a-harness" }));
        let tid = thread_id(&thread);
        client.done("thread.send", json!({ "thread": thread, "text": "Build the release" }));
        let first = a_turn(&mut node).await;
        assert_eq!(first.thread, tid);
        node.applied(&first.id).await;
        shown_writing(&mut node, &tid, 1, failed(fault)).await;

        let again = a_turn(&mut node).await;
        assert_eq!(again.thread, tid, "{fault}");
        assert!(carries_on(&again), "{fault}: {:?}", again.message.text);
        assert_eq!(client.thread(&thread).0["state"], "running", "{fault}");
        node.applied(&again.id).await;
        shown(&mut node, &tid, 4, ended(TurnOutcome::Completed)).await;
        let row = at_rest(&mut client, &thread);
        assert_eq!(row["last_turn"]["how"], "completed", "{fault}: {row}");
        never_held_nor_watched(&scratch, fault);
    }
}

/// The hub restarts under a turn (the restart that made its relay go away),
/// and the relay's fault is shown as the hub goes: once the hub is back the
/// turn carries on, never held nor watched.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_relay_away_across_a_hub_restart_carries_on() {
    let scratch = Scratch::new("relay-away-restart");
    let (mut hub, mut client, mut node, node_id, key) = a_hub(&scratch, HELD_LONG).await;
    let thread = client.created("thread.create", json!({ "title": "Across a restart", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Build the release" }));
    let first = a_turn(&mut node).await;
    node.applied(&first.id).await;
    // The turn fails on the relay away, and the hub is gone at once after
    // it took the end: run again by a reconcile, or as the hub kept it.
    shown_writing(&mut node, &tid, 1, failed(HUB_AWAY_502)).await;
    drop(node);
    hub.kill();
    hub.start_again();
    let mut client = hub.client();
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let again = a_turn(&mut node).await;
    assert_eq!(again.thread, tid);
    assert!(carries_on(&again), "{:?}", again.message.text);
    assert_eq!(client.thread(&thread).0["state"], "running");
    node.applied(&again.id).await;
    shown(&mut node, &tid, 4, ended(TurnOutcome::Completed)).await;
    let row = at_rest(&mut client, &thread);
    assert_eq!(row["last_turn"]["how"], "completed", "{row}");

    // And one shown while the hub was down: its node says so once the hub
    // is back, and it carries on as well.
    let second = client.created("thread.create", json!({ "title": "While it was down", "harness": "a-harness" }));
    let sid = thread_id(&second);
    client.done("thread.send", json!({ "thread": second, "text": "Count the files" }));
    let turn = a_turn(&mut node).await;
    assert_eq!(turn.thread, sid);
    node.applied(&turn.id).await;
    node.send(&NodeFrame::Entry(mark_piece(&sid, 1, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, &sid, 1)).await;
    drop(node);
    hub.stop();
    hub.start_again();
    let mut client = hub.client();
    let (mut node, _) = StandIn::welcomed_live(&hub.address(), &node_id, &key, std::slice::from_ref(&sid)).await;
    node.send(&NodeFrame::Entry(text_piece(&sid, 2, 1, false, "Counting"))).await;
    node.send(&NodeFrame::Entry(mark_piece(&sid, 3, failed(TUNNEL_503)))).await;
    node.until("the end, acknowledged", |frame| acked(frame, &sid, 3)).await;
    let again = a_turn(&mut node).await;
    assert_eq!(again.thread, sid);
    assert!(carries_on(&again), "{:?}", again.message.text);
    node.applied(&again.id).await;
    shown(&mut node, &sid, 4, ended(TurnOutcome::Completed)).await;
    let row = at_rest(&mut client, &second);
    assert_eq!(row["last_turn"]["how"], "completed", "{row}");
    never_held_nor_watched(&scratch, "across a restart");
}

/// Claude Code's "Repeated 529 Overloaded errors … check your inference
/// gateway (127.0.0.1:…)": a provider's real overload, held and tried
/// again, but never a usage-limit watch, and never an account's limit.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_repeated_529_is_held_and_tried_again_but_never_watched() {
    let scratch = Scratch::new("relay-repeated-529");
    let (_hub, mut client, mut node, _, _) =
        a_hub(&scratch, &[("PILL_HUB_RETRY_MS", "300"), ("PILL_HUB_RETRY_LEAST_MS", "100"), ("PILL_HUB_LIMIT_WATCH_MS", "60000")]).await;
    let thread = client.created("thread.create", json!({ "title": "Overloaded", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = a_turn(&mut node).await;
    node.applied(&first.id).await;
    shown(&mut node, &tid, 1, failed(REPEATED_529)).await;
    assert_eq!(client.thread(&thread).0["state"], "running", "held");
    let again = a_turn(&mut node).await;
    assert_eq!(again.thread, tid);
    assert!(!carries_on(&again) && !again.message.text.contains("passing error"), "held and tried again, not run again as a passing fault: {:?}", again.message.text);
    node.applied(&again.id).await;
    shown(&mut node, &tid, 3, ended(TurnOutcome::Completed)).await;
    let row = at_rest(&mut client, &thread);
    assert_eq!(row["last_turn"]["how"], "completed", "{row}");

    let log = hub_log(&scratch);
    assert!(log.contains("hit a transient provider error"), "{log}");
    assert!(!log.contains("usage-limit watch"), "an overload never starts a usage-limit watch:\n{log}");
    assert!(!log.contains("stopped at a limit ("), "an overload is no limit:\n{log}");
}

/// A real usage limit, held: it still waits on its harness's usage-limit
/// watch.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_real_limit_held_still_starts_the_usage_limit_watch() {
    let scratch = Scratch::new("relay-real-limit");
    let (_hub, mut client, mut node, _, _) = a_hub(&scratch, HELD_LONG).await;
    let thread = client.created("thread.create", json!({ "title": "At a limit", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = a_turn(&mut node).await;
    node.applied(&first.id).await;
    shown(&mut node, &tid, 1, failed(LIMIT_429)).await;
    assert_eq!(client.thread(&thread).0["state"], "running", "held");
    wait("the usage-limit watch", QUICK, || hub_log(&scratch).contains("started the usage-limit watch of ").then_some(()));
    let log = hub_log(&scratch);
    assert!(log.contains("stopped at a limit ("), "{log}");
    assert!(!log.contains("hit a transient provider error"), "{log}");
    assert!(no_turn(&mut node, Duration::from_millis(1_500)).await, "held for its wait");
    client.done("thread.interrupt", json!({ "thread": thread }));
    at_rest(&mut client, &thread);
}
