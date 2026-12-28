//! A turn whose harness was refused a sign-in runs once more on a fresh
//! process, told to carry on; refused again, it fails with why (B47). The
//! case it was seen in: a Claude Code thread's turn ended, its background
//! work finished later and woke it, and that wake's first call was refused
//! (its long-lived process still held a sign-in that had lapsed). The wake
//! turn failed at once and the thread was left at rest with its work
//! undone, the reason never said.
//!
//! B110: a run once more that was let in and made progress, then refused
//! again (a leased token that lapsed again in a turn longer than its life),
//! runs once more again, up to the hub's most in all; refused again before
//! it wrote anything, it fails as before.
//!
//! Run with `cargo test -p pill-hub --test sessions signin_again::`.

use crate::common;

use std::time::Duration;

use common::*;
use pill_proto::wire::{HubFrame, NodeFrame, StartTurn, TurnEnd, TurnMark, TurnOutcome};
use pill_proto::ThreadId;
use serde_json::json;

const QUICK: Duration = Duration::from_secs(10);
const REFUSED: &str = "Authentication failed — sign in to Claude again.";
/// A passing fault of the provider's: run again on a fresh process (B69).
const FAULT: &str = "502 Bad Gateway";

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

async fn no_turn(node: &mut StandIn) {
    while let Ok(frame) = node.next(Duration::from_millis(1_000)).await {
        assert!(!matches!(frame, HubFrame::StartTurn(_)), "run again: {frame:?}");
    }
}

/// The node shows a turn from `seq` to `seq + 1`, ending with `end`.
async fn shown(node: &mut StandIn, thread: &ThreadId, seq: u64, end: TurnMark) {
    node.send(&NodeFrame::Entry(mark_piece(thread, seq, started()))).await;
    node.send(&NodeFrame::Entry(mark_piece(thread, seq + 1, end))).await;
    node.until("the end, acknowledged", |frame| acked(frame, thread, seq + 1)).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_wake_turn_refused_a_sign_in_runs_once_more_then_fails_with_why() {
    let scratch = Scratch::new("signin-again");
    let hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let thread = client.created("thread.create", json!({ "title": "Build and hand off", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Build it on the sandbox" }));

    // Its own turn ends well, its build still running in the background.
    let first = a_turn(&mut node).await;
    node.applied(&first.id).await;
    shown(&mut node, &tid, 1, ended(TurnOutcome::Completed)).await;
    wait("the thread, at rest", QUICK, || (client.thread(&thread).0["state"] != "running").then_some(()));

    // The build ends and wakes the harness on its own: no turn of the hub's.
    // Its first call is refused a sign-in, and the turn fails at once.
    shown(&mut node, &tid, 3, failed(REFUSED)).await;

    // Run once more, told why and to carry on, as a turn of its own.
    let again = a_turn(&mut node).await;
    assert!(again.message.text.contains("refused a sign-in") && again.message.text.contains("Carry on"), "{:?}", again.message.text);
    assert_ne!(again.message.id, first.message.id);
    let (row, _) = client.thread(&thread);
    assert_eq!(row["state"], "running", "{row}");
    let events = client.events();
    let ends = events_of(&events, "thread.turn_ended", &thread);
    assert!(ends.iter().any(|end| end.to_string().contains(REFUSED)), "the refusal is said: {ends:?}");
    assert!(ends.iter().all(|end| !end.to_string().contains("no reason was given")), "{ends:?}");

    // Refused again: the sign-in itself is wrong. The turn fails with why,
    // and is not run a third time.
    node.applied(&again.id).await;
    shown(&mut node, &tid, 5, failed(REFUSED)).await;
    let row = wait("the failed turn's end", QUICK, || {
        let (row, _) = client.thread(&thread);
        (row["state"] != "running").then_some(row)
    });
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
    assert!(row["last_turn"].to_string().contains(REFUSED), "{row}");
    no_turn(&mut node).await;

    // Refused once more on a later turn, it is run again once more: the
    // guard was for that one turn alone.
    client.done("thread.send", json!({ "thread": thread, "text": "Try once more" }));
    let later = a_turn(&mut node).await;
    node.applied(&later.id).await;
    shown(&mut node, &tid, 7, failed("The Claude API returned an error (401): invalid x-api-key")).await;
    // Its harness never read the message: it runs again with that message,
    // as it came, rather than told to carry on.
    let again = a_turn(&mut node).await;
    assert_eq!(again.message.text, "Try once more");
    assert!(again.message.id.starts_with("failed-"), "never joined by what waits: {}", again.message.id);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_turn_refused_a_sign_in_then_let_in_ends_well() {
    let scratch = Scratch::new("signin-again-ok");
    let hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let thread = client.created("thread.create", json!({ "title": "Count the files", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));

    let first = a_turn(&mut node).await;
    node.applied(&first.id).await;
    shown(&mut node, &tid, 1, failed(REFUSED)).await;
    let again = a_turn(&mut node).await;
    node.applied(&again.id).await;
    shown(&mut node, &tid, 3, ended(TurnOutcome::Completed)).await;
    let row = wait("the turn's end", QUICK, || {
        let (row, _) = client.thread(&thread);
        (row["state"] != "running").then_some(row)
    });
    assert_eq!(row["last_turn"]["how"], "completed", "{row}");
    no_turn(&mut node).await;

    // An error a fresh process does not change fails at once, as before.
    client.done("thread.send", json!({ "thread": thread, "text": "And the folders" }));
    let next = a_turn(&mut node).await;
    node.applied(&next.id).await;
    shown(&mut node, &tid, 5, failed("the model said no")).await;
    let row = wait("the failed turn's end", QUICK, || {
        let (row, _) = client.thread(&thread);
        (row["state"] != "running").then_some(row)
    });
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
    no_turn(&mut node).await;
}

/// Starts a hub, a stand-in node and a thread on it, with `env`.
async fn a_thread(scratch: &Scratch, env: &[(&str, &str)]) -> (HubProcess, Client, StandIn, String, ThreadId) {
    let hub = HubProcess::start(&scratch.dir, env);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let thread = client.created("thread.create", json!({ "title": "Count the files", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    (hub, client, node, thread, tid)
}

fn at_rest(client: &mut Client, thread: &str) -> serde_json::Value {
    wait("the turn's end", QUICK, || {
        let (row, _) = client.thread(thread);
        (row["state"] != "running").then_some(row)
    })
}

/// A refused sign-in that also says to wait is a limit's: held and run
/// again as one, never cut.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_401_that_says_to_wait_is_held_not_run_again_at_once() {
    let scratch = Scratch::new("signin-again-held");
    let (_hub, mut client, mut node, thread, tid) = a_thread(&scratch, &[("PILL_HUB_RETRY_MS", "300")]).await;
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = a_turn(&mut node).await;
    node.applied(&first.id).await;
    shown(&mut node, &tid, 1, failed("HTTP 401, try again later")).await;
    // Held as a limit, and run again with its own message: its harness
    // never read it.
    let again = a_turn(&mut node).await;
    assert_eq!(again.message.text, "Count the files", "held as a limit, its message run again");
    assert!(!again.message.text.contains("refused a sign-in"), "{:?}", again.message.text);
    let events = client.events();
    assert!(events_of(&events, "thread.turn_ended", &thread).is_empty(), "held, not cut: {:?}", events_of(&events, "thread.turn_ended", &thread));
}

/// The run once more is cut under it by its node and carries on; refused
/// again then, it fails: the cut does not give it another try.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_run_once_more_cut_by_its_node_and_refused_again_fails() {
    let scratch = Scratch::new("signin-again-cut");
    let (_hub, mut client, mut node, thread, tid) = a_thread(&scratch, &[]).await;
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = a_turn(&mut node).await;
    node.applied(&first.id).await;
    shown(&mut node, &tid, 1, failed(REFUSED)).await;
    let again = a_turn(&mut node).await;
    assert_eq!(again.message.text, "Count the files", "its own message, run again");
    node.applied(&again.id).await;
    let cut = TurnMark::Ended { outcome: TurnOutcome::Interrupted, error: Some("the engine exited".into()), how: Some(TurnEnd::Cut), grant: None, prompt_persisted: false, turn_id: None };
    shown(&mut node, &tid, 3, cut).await;
    let carry_on = a_turn(&mut node).await;
    assert!(carry_on.message.text.contains("Continue where you left off"), "{:?}", carry_on.message.text);
    node.applied(&carry_on.id).await;
    shown(&mut node, &tid, 5, failed(REFUSED)).await;
    let row = at_rest(&mut client, &thread);
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
    assert!(row["last_turn"].to_string().contains(REFUSED), "{row}");
    no_turn(&mut node).await;
}

/// A wake turn that stops at a limit is held and run again: its reason now
/// reaches the hub, where it was "no reason was given" before.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_wake_turn_at_a_limit_is_held_and_run_again() {
    let scratch = Scratch::new("signin-again-wake-limit");
    let (_hub, mut client, mut node, thread, tid) = a_thread(&scratch, &[("PILL_HUB_RETRY_MS", "300")]).await;
    client.done("thread.send", json!({ "thread": thread, "text": "Build it on the sandbox" }));
    let first = a_turn(&mut node).await;
    node.applied(&first.id).await;
    shown(&mut node, &tid, 1, ended(TurnOutcome::Completed)).await;
    at_rest(&mut client, &thread);

    shown(&mut node, &tid, 3, failed("429 Too Many Requests: rate limit reached. Retry-After: 1")).await;
    let again = a_turn(&mut node).await;
    assert!(again.message.text.contains("usage or rate limit"), "{:?}", again.message.text);
    node.applied(&again.id).await;
    shown(&mut node, &tid, 5, ended(TurnOutcome::Completed)).await;
    let row = at_rest(&mut client, &thread);
    assert_eq!(row["last_turn"]["how"], "completed", "{row}");
}

/// A turn someone stopped stays stopped, even when what its harness said
/// last was a refused sign-in.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_stopped_turn_whose_last_word_was_a_401_is_not_run_again() {
    let scratch = Scratch::new("signin-again-stopped");
    let (_hub, mut client, mut node, thread, tid) = a_thread(&scratch, &[]).await;
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = a_turn(&mut node).await;
    node.applied(&first.id).await;
    node.send(&NodeFrame::Entry(mark_piece(&tid, 1, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, &tid, 1)).await;
    client.done("thread.interrupt", json!({ "thread": thread }));
    tokio::time::timeout(QUICK, node.until("the stop", |frame| matches!(frame, HubFrame::Interrupt(_)).then_some(())))
        .await
        .expect("the stop in time");
    node.send(&NodeFrame::Entry(mark_piece(&tid, 2, failed("The Claude API returned an error (401) — still retrying (attempt 3 of 10).")))).await;
    node.until("the end, acknowledged", |frame| acked(frame, &tid, 2)).await;
    let row = at_rest(&mut client, &thread);
    // B47 Review 2 R3: it ends as its node said, failed, never run again.
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
    no_turn(&mut node).await;
}

/// No turn starts on the node within `within`.
async fn no_turn_within(node: &mut StandIn, within: Duration) {
    let started = tokio::time::timeout(
        within,
        node.until("no turn", |frame| match frame {
            HubFrame::StartTurn(turn) => Some(turn.clone()),
            _ => None,
        }),
    )
    .await;
    assert!(started.is_err(), "run again: {started:?}");
}

/// The member stops the running turn of `thread` (begun at `seq`), and the
/// node ends it failed with `error`, as a harness stopped mid-retry does.
async fn stopped_failing(client: &mut Client, node: &mut StandIn, thread: &str, tid: &ThreadId, seq: u64, error: &str) -> serde_json::Value {
    node.send(&NodeFrame::Entry(mark_piece(tid, seq, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, tid, seq)).await;
    client.done("thread.interrupt", json!({ "thread": thread }));
    tokio::time::timeout(QUICK, node.until("the stop", |frame| matches!(frame, HubFrame::Interrupt(_)).then_some(())))
        .await
        .expect("the stop in time");
    node.send(&NodeFrame::Entry(mark_piece(tid, seq + 1, failed(error)))).await;
    node.until("the end, acknowledged", |frame| acked(frame, tid, seq + 1)).await;
    at_rest(client, thread)
}

/// #5178 P2-2: a turn someone stopped whose harness's last word was a
/// limit is neither held and run again after the wait, nor watched and
/// resumed once its limit resets: it stays stopped.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_stopped_turn_whose_last_word_was_a_limit_is_neither_held_nor_resumed() {
    let scratch = Scratch::new("stopped-at-a-limit");
    let env = [("PILL_HUB_RETRY_MS", "300"), ("PILL_HUB_RETRY_LEAST_MS", "50"), ("PILL_HUB_LIMIT_WATCH_MS", "500")];
    let (_hub, mut client, mut node, thread, tid) = a_thread(&scratch, &env).await;

    // A 429 its harness was still retrying: a limit's to hold, never for
    // a turn someone stopped.
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = a_turn(&mut node).await;
    node.applied(&first.id).await;
    let row = stopped_failing(&mut client, &mut node, &thread, &tid, 1, "The Claude API returned an error (429) — still retrying (attempt 3 of 10).").await;
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
    no_turn_within(&mut node, Duration::from_secs(3)).await;

    // A usage limit that resets in a moment: never watched to resume it.
    client.done("thread.send", json!({ "thread": thread, "text": "And the folders" }));
    let next = a_turn(&mut node).await;
    node.applied(&next.id).await;
    let row = stopped_failing(&mut client, &mut node, &thread, &tid, 3, "Usage Limit Reached\n\nYou have reached your current quota for this period. Your limit will reset in 2 seconds.").await;
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
    no_turn_within(&mut node, Duration::from_secs(5)).await;
}

/// The node shows a turn from `seq` to `seq + 2` in which its harness wrote
/// words before it ended with `end`.
async fn shown_writing(node: &mut StandIn, thread: &ThreadId, seq: u64, end: TurnMark) {
    node.send(&NodeFrame::Entry(mark_piece(thread, seq, started()))).await;
    node.send(&NodeFrame::Entry(text_piece(thread, seq + 1, 1, false, "Counting the files now"))).await;
    node.send(&NodeFrame::Entry(mark_piece(thread, seq + 2, end))).await;
    node.until("the end, acknowledged", |frame| acked(frame, thread, seq + 2)).await;
}

/// A turn refused a sign-in before its harness wrote anything runs once
/// more with the message it was handed, as it came, never a bare carry-on:
/// the harness never read it. One that wrote something first is told to
/// carry on, as before.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_turn_refused_before_its_harness_wrote_runs_again_with_its_own_message() {
    let scratch = Scratch::new("signin-again-own-message");
    let (_hub, mut client, mut node, thread, tid) = a_thread(&scratch, &[]).await;
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = a_turn(&mut node).await;
    node.applied(&first.id).await;
    shown(&mut node, &tid, 1, failed(REFUSED)).await;
    let again = a_turn(&mut node).await;
    assert_eq!(again.message.text, "Count the files");
    assert!(!again.message.text.contains("Carry on"), "{:?}", again.message.text);
    node.applied(&again.id).await;
    shown(&mut node, &tid, 3, ended(TurnOutcome::Completed)).await;
    let row = at_rest(&mut client, &thread);
    assert_eq!(row["last_turn"]["how"], "completed", "{row}");
    assert_eq!(row["queued"].as_array().map(Vec::len).unwrap_or(0), 0, "taken once: {row}");
    no_turn(&mut node).await;

    // Its harness wrote before the refusal: told to carry on.
    client.done("thread.send", json!({ "thread": thread, "text": "And the folders" }));
    let next = a_turn(&mut node).await;
    node.applied(&next.id).await;
    shown_writing(&mut node, &tid, 5, failed(REFUSED)).await;
    let again = a_turn(&mut node).await;
    assert!(again.message.text.contains("refused a sign-in") && again.message.text.contains("Carry on"), "{:?}", again.message.text);
}

/// A turn that failed for good before its harness wrote anything leaves
/// its message at the head of the queue: not run round in a loop, and run
/// first once a new message comes. One whose harness wrote is not put back.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_message_whose_turn_failed_unread_waits_for_something_new() {
    let scratch = Scratch::new("failed-unread-waits");
    let (_hub, mut client, mut node, thread, tid) = a_thread(&scratch, &[]).await;
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = a_turn(&mut node).await;
    node.applied(&first.id).await;
    // Refused a sign-in, run once more with it, refused again: it fails.
    shown(&mut node, &tid, 1, failed(REFUSED)).await;
    let again = a_turn(&mut node).await;
    assert_eq!(again.message.text, "Count the files");
    node.applied(&again.id).await;
    shown(&mut node, &tid, 3, failed(REFUSED)).await;
    let row = at_rest(&mut client, &thread);
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
    let queued: Vec<String> = row["queued"].as_array().cloned().unwrap_or_default().iter().map(|m| m["text"].as_str().unwrap_or_default().to_owned()).collect();
    assert_eq!(queued, ["Count the files"], "kept, at the head of the queue: {row}");
    no_turn(&mut node).await;

    // Something new comes: the message kept runs first, then the new one.
    client.done("thread.send", json!({ "thread": thread, "text": "And the folders" }));
    let kept = a_turn(&mut node).await;
    assert_eq!(kept.message.text, "Count the files");
    node.applied(&kept.id).await;
    shown(&mut node, &tid, 5, ended(TurnOutcome::Completed)).await;
    let then = a_turn(&mut node).await;
    assert_eq!(then.message.text, "And the folders");
    node.applied(&then.id).await;

    // A turn whose harness wrote, then failed: nothing is put back.
    shown_writing(&mut node, &tid, 7, failed("the model said no")).await;
    let row = at_rest(&mut client, &thread);
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
    assert_eq!(row["queued"].as_array().map(Vec::len).unwrap_or(0), 0, "{row}");
    no_turn(&mut node).await;
}

fn queued_texts(row: &serde_json::Value) -> Vec<String> {
    row["queued"].as_array().cloned().unwrap_or_default().iter().map(|m| m["text"].as_str().unwrap_or_default().to_owned()).collect()
}

/// A message refused every time, with another waiting behind it: the run
/// once more takes it (never the one behind), it waits first under a
/// `failed-` id, and it is tried once more at most when something new
/// comes; then it is let go with a notice and those behind it run, in the
/// order they came. Never a loop.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_message_refused_every_time_is_let_go_after_one_more_try_and_the_rest_run_in_order() {
    let scratch = Scratch::new("failed-let-go");
    let (_hub, mut client, mut node, thread, tid) = a_thread(&scratch, &[]).await;
    client.done("thread.send", json!({ "thread": thread, "text": "m1" }));
    let t1 = a_turn(&mut node).await;
    assert_eq!(t1.message.text, "m1");
    client.done("thread.send", json!({ "thread": thread, "text": "m2" }));
    node.applied(&t1.id).await;
    shown(&mut node, &tid, 1, failed(REFUSED)).await;
    let t2 = a_turn(&mut node).await;
    assert_eq!(t2.message.text, "m1", "the run once more takes its own message, never the one behind");
    node.applied(&t2.id).await;
    shown(&mut node, &tid, 3, failed(REFUSED)).await;
    let row = at_rest(&mut client, &thread);
    assert_eq!(queued_texts(&row), ["m1", "m2"], "{row}");
    assert!(row["queued"][0]["id"].as_str().unwrap_or_default().starts_with("failed-"), "{row}");
    no_turn(&mut node).await;

    // Something new: it is tried once more, first, then let go.
    client.done("thread.send", json!({ "thread": thread, "text": "m3" }));
    let t3 = a_turn(&mut node).await;
    assert_eq!(t3.message.text, "m1");
    node.applied(&t3.id).await;
    shown(&mut node, &tid, 5, failed(REFUSED)).await;
    let t4 = a_turn(&mut node).await;
    assert_eq!(t4.message.text, "m1");
    node.applied(&t4.id).await;
    shown(&mut node, &tid, 7, failed(REFUSED)).await;
    // Let go: the ones behind run, in order.
    let t5 = a_turn(&mut node).await;
    assert_eq!(t5.message.text, "m2");
    node.applied(&t5.id).await;
    shown(&mut node, &tid, 9, ended(TurnOutcome::Completed)).await;
    let t6 = a_turn(&mut node).await;
    assert_eq!(t6.message.text, "m3");
    node.applied(&t6.id).await;
    shown(&mut node, &tid, 11, ended(TurnOutcome::Completed)).await;
    let row = at_rest(&mut client, &thread);
    assert_eq!(row["last_turn"]["how"], "completed", "{row}");
    assert!(queued_texts(&row).is_empty(), "{row}");
    let notices = client.get("rows", json!({ "kind": "notice" })).to_string();
    assert!(notices.contains("a message failed before the harness could answer it"), "{notices}");
    no_turn(&mut node).await;
}

/// The message refused at the head of the queue, cancelled: the one behind
/// it runs at once.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn cancelling_a_refused_message_lets_the_next_one_run() {
    let scratch = Scratch::new("failed-cancelled");
    let (_hub, mut client, mut node, thread, tid) = a_thread(&scratch, &[]).await;
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = a_turn(&mut node).await;
    client.done("thread.send", json!({ "thread": thread, "text": "And the folders" }));
    node.applied(&first.id).await;
    shown(&mut node, &tid, 1, failed("the model said no")).await;
    let row = at_rest(&mut client, &thread);
    assert_eq!(queued_texts(&row), ["Count the files", "And the folders"], "{row}");
    no_turn(&mut node).await;
    let head = row["queued"][0]["id"].as_str().unwrap().to_owned();
    client.done("thread.queued_cancel", json!({ "thread": thread, "message": head }));
    let next = a_turn(&mut node).await;
    assert_eq!(next.message.text, "And the folders");
}

/// Held at a limit until the hub's most tries, its harness never having
/// read the message: it waits at the head of the queue, never lost. One
/// whose harness wrote before the limit is run again told to carry on.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_hold_past_its_tries_keeps_the_message_and_one_that_wrote_carries_on() {
    let scratch = Scratch::new("held-past-tries");
    let (_hub, mut client, mut node, thread, tid) = a_thread(&scratch, &[("PILL_HUB_RETRY_MS", "300"), ("PILL_HUB_RETRY_LEAST_MS", "100"), ("PILL_HUB_RETRY_TRIES", "1")]).await;
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = a_turn(&mut node).await;
    node.applied(&first.id).await;
    shown(&mut node, &tid, 1, failed("429 Too Many Requests")).await;
    let again = a_turn(&mut node).await;
    assert_eq!(again.message.text, "Count the files");
    node.applied(&again.id).await;
    shown(&mut node, &tid, 3, failed("429 Too Many Requests")).await;
    let row = at_rest(&mut client, &thread);
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
    assert_eq!(queued_texts(&row), ["Count the files"], "kept: {row}");
    no_turn(&mut node).await;

    // Its harness wrote, then the limit: told to carry on.
    client.done("thread.send", json!({ "thread": thread, "text": "And the folders" }));
    let kept = a_turn(&mut node).await;
    assert_eq!(kept.message.text, "Count the files");
    node.applied(&kept.id).await;
    shown(&mut node, &tid, 5, ended(TurnOutcome::Completed)).await;
    let next = a_turn(&mut node).await;
    assert_eq!(next.message.text, "And the folders");
    node.applied(&next.id).await;
    shown_writing(&mut node, &tid, 7, failed("429 Too Many Requests")).await;
    let carry_on = a_turn(&mut node).await;
    assert!(carry_on.message.text.contains("usage or rate limit"), "{:?}", carry_on.message.text);
}

/// Starts a hub, a stand-in node and a thread on it, and gives the node's
/// id and key too, to come back with.
async fn a_thread_and_its_node(scratch: &Scratch) -> (HubProcess, Client, StandIn, String, ThreadId, String, String) {
    let hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let thread = client.created("thread.create", json!({ "title": "Count the files", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    (hub, client, node, thread, tid, node_id, key)
}

/// B47 follow-up (#256 M2): the hub restarts while the run once more runs
/// on its node. Refused again then, it fails with why, as it would have:
/// a restart gives it no third run. Here the reconcile on the node's return
/// ends the turn first (its end comes after), so the record's last end is
/// never read back for it; that fallback, `signed_in_again_runs` with
/// nothing in memory, is pinned by the unit test
/// `runner::tests::retry_and_limits::a_sign_in_s_run_once_more_is_known_by_its_turn`.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_run_once_more_refused_after_a_hub_restart_still_fails() {
    let scratch = Scratch::new("signin-again-restart");
    let (mut hub, mut client, mut node, thread, tid, node_id, key) = a_thread_and_its_node(&scratch).await;
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = a_turn(&mut node).await;
    node.applied(&first.id).await;
    shown(&mut node, &tid, 1, failed(REFUSED)).await;
    let again = a_turn(&mut node).await;
    node.applied(&again.id).await;
    node.send(&NodeFrame::Entry(mark_piece(&tid, 3, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, &tid, 3)).await;

    // The hub restarts; the node comes back with the run once more live.
    node.close().await;
    hub.stop();
    hub.start_again();
    let mut client = hub.client();
    let (mut node, _) = StandIn::welcomed_live(&hub.address(), &node_id, &key, std::slice::from_ref(&tid)).await;
    node.send(&NodeFrame::Entry(mark_piece(&tid, 4, failed(REFUSED)))).await;
    node.until("the end, acknowledged", |frame| acked(frame, &tid, 4)).await;
    let row = at_rest(&mut client, &thread);
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
    assert!(row["last_turn"].to_string().contains(REFUSED), "{row}");
    no_turn(&mut node).await;
}

/// B47 follow-up (#256 M2): the run once more is ended by the record (its
/// project stopped) before it began on its node, so no end of its node's
/// ever comes for it. The thread's next turn is a run of its own: refused
/// a sign-in, it runs once more, never failed as if it were the first's.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_run_once_more_dropped_by_a_project_stop_leaves_the_next_turn_its_own_run_once_more() {
    let scratch = Scratch::new("signin-again-project-stop");
    let hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    client.harness("a-harness");
    let project = client.created("project.create", json!({ "name": "Files" }));
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let thread = client.created("thread.create", json!({ "title": "Count the files", "harness": "a-harness", "project": project }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = a_turn(&mut node).await;
    node.applied(&first.id).await;
    shown(&mut node, &tid, 1, failed(REFUSED)).await;
    let again = a_turn(&mut node).await;
    node.applied(&again.id).await;

    // Its project is stopped before the run once more began on its node:
    // the record ends it, and its node never shows it.
    client.done("project.stop", json!({ "project": project, "reason": "for the night" }));
    let row = at_rest(&mut client, &thread);
    assert_eq!(row["last_turn"]["how"], "interrupted", "{row}");
    client.done("project.start", json!({ "project": project }));

    // A turn of its own, refused: run once more, not failed.
    client.done("thread.send", json!({ "thread": thread, "text": "And the folders" }));
    let later = a_turn(&mut node).await;
    assert_ne!(later.id, again.id);
    node.applied(&later.id).await;
    shown(&mut node, &tid, 3, failed(REFUSED)).await;
    let once_more = a_turn(&mut node).await;
    assert_ne!(once_more.id, later.id, "run once more: {:?}", once_more.message.text);
    let (row, _) = client.thread(&thread);
    assert_eq!(row["state"], "running", "{row}");
}

/// B47 follow-up (#256 M3): the node comes back (a reconnect) after the
/// turn was cut to run once more and before that run began there. The end
/// it was cut at is not the running turn's: the reconcile sends the run
/// once more again, under the same turn, rather than end that turn with
/// the old end (a false failure said in the record, and the guard on the
/// run once more lost with it). Refused again, it fails: no third run.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_reconcile_before_the_run_once_more_begins_sends_it_and_never_ends_it() {
    let scratch = Scratch::new("signin-again-reconcile");
    let (hub, mut client, mut node, thread, tid, node_id, key) = a_thread_and_its_node(&scratch).await;
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = a_turn(&mut node).await;
    node.applied(&first.id).await;
    shown_writing(&mut node, &tid, 1, failed(REFUSED)).await;
    let again = a_turn(&mut node).await;
    assert!(again.message.text.contains("refused a sign-in"), "{:?}", again.message.text);
    let (row, _) = client.thread(&thread);
    let turn = row["turn"].clone();
    assert!(turn.is_string(), "{row}");

    // The node drops and comes back before the run once more began there.
    node.close().await;
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let resent = a_turn(&mut node).await;
    assert_eq!(resent.message.id, again.message.id, "the same run once more, sent again");
    let (row, _) = client.thread(&thread);
    assert_eq!(row["state"], "running", "{row}");
    assert_eq!(row["turn"], turn, "the same turn, never ended with the end it was cut at: {row}");
    let events = client.events();
    let failed_ends: Vec<_> = events_of(&events, "thread.turn_ended", &thread).into_iter().filter(|end| end.to_string().contains("\"failed\"")).collect();
    assert!(failed_ends.is_empty(), "no failure said for it: {failed_ends:?}");

    // Refused again: the sign-in itself is wrong. It fails, never run a
    // third time.
    node.applied(&resent.id).await;
    shown(&mut node, &tid, 4, failed(REFUSED)).await;
    let row = at_rest(&mut client, &thread);
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
    no_turn(&mut node).await;
}

/// #3886 M2: the hub restarts while the run once more runs on its node,
/// and it fails then on a passing fault of its provider: run again (B69),
/// told to carry on. The turn run again is still the run once more: with
/// nothing in memory, the record's last end (the turn cut for a refused
/// sign-in) says so. Refused then, it fails, never runs once more again.
///
/// With the stand-in, the reconcile always takes that end first (its view
/// is written before the end reaches `on_mark`), so this pins the
/// reconcile's re-note after a restart (#3741 (b)), and passes without
/// `on_mark`'s own read of the row for a passing fault (#3886 M2), which
/// covers the other order and is not reached here.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_run_once_more_run_again_for_a_fault_after_a_hub_restart_and_refused_still_fails() {
    let scratch = Scratch::new("signin-again-restart-fault");
    let (mut hub, mut client, mut node, thread, tid, node_id, key) = a_thread_and_its_node(&scratch).await;
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = a_turn(&mut node).await;
    node.applied(&first.id).await;
    shown(&mut node, &tid, 1, failed(REFUSED)).await;
    let again = a_turn(&mut node).await;
    node.applied(&again.id).await;
    node.send(&NodeFrame::Entry(mark_piece(&tid, 3, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, &tid, 3)).await;

    // The hub restarts; the node comes back with the run once more live,
    // and it fails on a passing fault.
    node.close().await;
    hub.stop();
    hub.start_again();
    let mut client = hub.client();
    let (mut node, _) = StandIn::welcomed_live(&hub.address(), &node_id, &key, std::slice::from_ref(&tid)).await;
    node.send(&NodeFrame::Entry(mark_piece(&tid, 4, failed(FAULT)))).await;
    node.until("the end, acknowledged", |frame| acked(frame, &tid, 4)).await;
    let resumed = a_turn(&mut node).await;
    assert_ne!(resumed.message.id, again.message.id, "run again for the fault: {:?}", resumed.message.text);
    let (row, _) = client.thread(&thread);
    assert_eq!(row["state"], "running", "{row}");

    // Refused: it was the run once more, run again. It fails, never run a
    // third time.
    node.applied(&resumed.id).await;
    shown(&mut node, &tid, 5, failed(REFUSED)).await;
    let row = at_rest(&mut client, &thread);
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
    assert!(row["last_turn"].to_string().contains(REFUSED), "{row}");
    no_turn(&mut node).await;
}

/// B47 Review 2 R5: a member stops a turn while its node is away, the stop
/// kept for it; the node comes back without the turn (it crashed). The
/// stop is the turn's end: it ends stopped, never cut and run again.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_turn_stopped_while_its_node_was_away_is_not_run_again_when_it_comes_back_without_it() {
    let scratch = Scratch::new("stopped-away-settle");
    let (hub, mut client, mut node, thread, tid, node_id, key) = a_thread_and_its_node(&scratch).await;
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = a_turn(&mut node).await;
    node.applied(&first.id).await;
    node.send(&NodeFrame::Entry(mark_piece(&tid, 1, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, &tid, 1)).await;

    node.close().await;
    wait("the node, away", QUICK, || (client.get("nodes", json!({}))["nodes"][0]["connected"] == false).then_some(()));
    client.done("thread.interrupt", json!({ "thread": thread }));
    // Back, saying what is live: not this turn.
    let (mut node, _) = StandIn::welcomed_live(&hub.address(), &node_id, &key, &[]).await;
    let row = at_rest(&mut client, &thread);
    assert_eq!(row["last_turn"]["how"], "interrupted", "{row}");
    assert!(row["last_turn"].to_string().contains("stopped while its node was away"), "{row}");
    no_turn(&mut node).await;
}

/// B47 Review 2 R5: as above, but the node comes back with the turn live,
/// and its engine then cuts it (a crash under it): never run again either.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_turn_stopped_while_its_node_was_away_and_cut_under_it_is_not_run_again() {
    let scratch = Scratch::new("stopped-away-cut");
    let (hub, mut client, mut node, thread, tid, node_id, key) = a_thread_and_its_node(&scratch).await;
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = a_turn(&mut node).await;
    node.applied(&first.id).await;
    node.send(&NodeFrame::Entry(mark_piece(&tid, 1, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, &tid, 1)).await;

    node.close().await;
    wait("the node, away", QUICK, || (client.get("nodes", json!({}))["nodes"][0]["connected"] == false).then_some(()));
    client.done("thread.interrupt", json!({ "thread": thread }));
    let (mut node, _) = StandIn::welcomed_live(&hub.address(), &node_id, &key, std::slice::from_ref(&tid)).await;
    let cut = TurnMark::Ended { outcome: TurnOutcome::Interrupted, error: Some("the engine exited".into()), how: Some(TurnEnd::Cut), grant: None, prompt_persisted: false, turn_id: None };
    node.send(&NodeFrame::Entry(mark_piece(&tid, 2, cut))).await;
    node.until("the end, acknowledged", |frame| acked(frame, &tid, 2)).await;
    let row = at_rest(&mut client, &thread);
    assert_eq!(row["last_turn"]["how"], "interrupted", "{row}");
    no_turn(&mut node).await;
}

/// How Antigravity says its leased sign-in lapsed under a running turn.
const LAPSED: &str = "Antigravity isn't signed in. Open Settings → Providers → Antigravity and connect an account.";

/// The run once more `turn` is told to carry on, as a turn whose harness
/// wrote before it was refused.
fn told_to_carry_on(turn: &StartTurn) {
    assert!(turn.message.text.contains("refused a sign-in") && turn.message.text.contains("Carry on"), "{:?}", turn.message.text);
}

/// Whether a cut of `thread` said it runs once more for the `count`th time
/// (`"(2 of 8)"`).
fn cut_counted(client: &mut Client, thread: &str, count: &str) -> bool {
    let events = client.events();
    events_of(&events, "thread.turn_ended", thread).iter().any(|end| {
        let end = end.to_string();
        end.contains("refused a sign-in") && end.contains(count)
    })
}

/// B110 (thr_01M9FBXB6EZTK857XBW0J25QS8, thr_01M9FDSBBXV58MNKQ3WXV87YPG): a
/// turn longer than its leased token's life is refused a sign-in, runs once
/// more on a fresh process, works for half an hour on the fresh grant, and
/// is refused again as that grant lapses too. It made progress: it runs
/// once more again, each time, and ends well, never failed as if the
/// sign-in itself were wrong.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_long_turn_refused_again_after_progress_runs_once_more_each_time() {
    let scratch = Scratch::new("signin-again-lapses");
    let (_hub, mut client, mut node, thread, tid) = a_thread(&scratch, &[]).await;
    client.done("thread.send", json!({ "thread": thread, "text": "Build the release" }));
    let first = a_turn(&mut node).await;
    node.applied(&first.id).await;
    // Its first lease lapses after it worked a while.
    shown_writing(&mut node, &tid, 1, failed(LAPSED)).await;
    let second = a_turn(&mut node).await;
    told_to_carry_on(&second);

    // Let in on a fresh grant, it works; that grant lapses too.
    node.applied(&second.id).await;
    shown_writing(&mut node, &tid, 4, failed(REFUSED)).await;
    let third = a_turn(&mut node).await;
    told_to_carry_on(&third);
    let (row, _) = client.thread(&thread);
    assert_eq!(row["state"], "running", "never failed: {row}");
    assert!(cut_counted(&mut client, &thread, "(2 of 8)"), "the count is said: {:?}", events_of(&client.events(), "thread.turn_ended", &thread));

    // And once more, then it ends well.
    node.applied(&third.id).await;
    shown_writing(&mut node, &tid, 7, failed(LAPSED)).await;
    let fourth = a_turn(&mut node).await;
    told_to_carry_on(&fourth);
    assert!(cut_counted(&mut client, &thread, "(3 of 8)"));
    node.applied(&fourth.id).await;
    shown_writing(&mut node, &tid, 10, ended(TurnOutcome::Completed)).await;
    let row = at_rest(&mut client, &thread);
    assert_eq!(row["last_turn"]["how"], "completed", "{row}");
    no_turn(&mut node).await;
}

/// B110: a run once more refused again before its harness wrote anything
/// fails with why, even after an earlier run once more made progress: the
/// sign-in itself is wrong now, and it never runs round.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_run_once_more_refused_again_with_no_progress_fails_even_after_one_that_made_progress() {
    let scratch = Scratch::new("signin-again-unproductive");
    let (_hub, mut client, mut node, thread, tid) = a_thread(&scratch, &[]).await;
    client.done("thread.send", json!({ "thread": thread, "text": "Build the release" }));
    let first = a_turn(&mut node).await;
    node.applied(&first.id).await;
    shown_writing(&mut node, &tid, 1, failed(REFUSED)).await;
    let second = a_turn(&mut node).await;
    told_to_carry_on(&second);
    // Progress, then refused again: once more.
    node.applied(&second.id).await;
    shown_writing(&mut node, &tid, 4, failed(REFUSED)).await;
    let third = a_turn(&mut node).await;
    told_to_carry_on(&third);
    // Refused at once on the fresh process, nothing written: it fails.
    node.applied(&third.id).await;
    shown(&mut node, &tid, 7, failed(LAPSED)).await;
    let row = at_rest(&mut client, &thread);
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
    assert!(row["last_turn"].to_string().contains("isn't signed in"), "the refusal is said: {row}");
    no_turn(&mut node).await;
}

/// B110: a harness refused again after a little work each time runs once
/// more at most the hub's most in all (`PILL_HUB_MAX_SIGNIN_RUNS`), then
/// fails with why: never an endless loop of fresh processes.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn runs_once_more_after_progress_stop_at_the_hubs_most() {
    let scratch = Scratch::new("signin-again-most");
    let (_hub, mut client, mut node, thread, tid) = a_thread(&scratch, &[("PILL_HUB_MAX_SIGNIN_RUNS", "3")]).await;
    client.done("thread.send", json!({ "thread": thread, "text": "Build the release" }));
    let mut turn = a_turn(&mut node).await;
    // Refused after a little work each time: the first refusal and two
    // more after progress run once more (3 in all).
    for (seq, count) in [(1, None), (4, Some("(2 of 3)")), (7, Some("(3 of 3)"))] {
        node.applied(&turn.id).await;
        shown_writing(&mut node, &tid, seq, failed(REFUSED)).await;
        turn = a_turn(&mut node).await;
        told_to_carry_on(&turn);
        if let Some(count) = count {
            assert!(cut_counted(&mut client, &thread, count), "{count}");
        }
    }
    // The fourth refusal, after progress too: the most is spent, it fails.
    node.applied(&turn.id).await;
    shown_writing(&mut node, &tid, 10, failed(REFUSED)).await;
    let row = at_rest(&mut client, &thread);
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
    assert!(row["last_turn"].to_string().contains(REFUSED), "{row}");
    no_turn(&mut node).await;

    // A later turn of its own has the whole count again.
    client.done("thread.send", json!({ "thread": thread, "text": "Try once more" }));
    let later = a_turn(&mut node).await;
    node.applied(&later.id).await;
    shown_writing(&mut node, &tid, 13, failed(REFUSED)).await;
    told_to_carry_on(&a_turn(&mut node).await);
}

/// B110 Review 1 P2-1: a run once more whose only words were the refusal
/// its harness streamed as its reply (`<agent> ended the turn on a provider
/// error: <its words>`) wrote nothing of its own: refused again so, it fails
/// at once, never taken for progress and run once more again.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_run_once_more_whose_only_words_were_its_streamed_refusal_fails() {
    let scratch = Scratch::new("signin-again-streamed");
    let (_hub, mut client, mut node, thread, tid) = a_thread(&scratch, &[]).await;
    client.done("thread.send", json!({ "thread": thread, "text": "Build the release" }));
    let first = a_turn(&mut node).await;
    node.applied(&first.id).await;
    shown_writing(&mut node, &tid, 1, failed(REFUSED)).await;
    let again = a_turn(&mut node).await;
    told_to_carry_on(&again);
    // Its only words are the refusal it streamed, then said as its error.
    node.applied(&again.id).await;
    node.send(&NodeFrame::Entry(mark_piece(&tid, 4, started()))).await;
    node.send(&NodeFrame::Entry(text_piece(&tid, 5, 1, false, REFUSED))).await;
    node.send(&NodeFrame::Entry(mark_piece(&tid, 6, failed(&format!("Claude Code ended the turn on a provider error: {REFUSED}"))))).await;
    node.until("the end, acknowledged", |frame| acked(frame, &tid, 6)).await;
    let row = at_rest(&mut client, &thread);
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
    assert!(row["last_turn"].to_string().contains("sign in to Claude again"), "{row}");
    assert!(!cut_counted(&mut client, &thread, "(2 of 8)"), "never run once more again");
    no_turn(&mut node).await;
}

/// B110 Review 1 P2-2: the count of runs once more outlives a hub restart
/// and a passing fault between them. Refused after progress twice (`(2 of
/// 3)`), the hub restarts while that run works, the run fails on a passing
/// fault of its provider and is run again (overwriting the record's last
/// end the count was read back from), works, and is refused again: it runs
/// once more as `(3 of 3)`, never counted from one again; refused once more
/// after progress, its most is spent and it fails.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_count_of_runs_once_more_outlives_a_hub_restart_and_a_fault_between() {
    let scratch = Scratch::new("signin-again-restart-count");
    let mut hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_MAX_SIGNIN_RUNS", "3")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let thread = client.created("thread.create", json!({ "title": "Build the release", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Build the release" }));
    let first = a_turn(&mut node).await;
    node.applied(&first.id).await;
    shown_writing(&mut node, &tid, 1, failed(REFUSED)).await;
    let once = a_turn(&mut node).await;
    node.applied(&once.id).await;
    shown_writing(&mut node, &tid, 4, failed(REFUSED)).await;
    let twice = a_turn(&mut node).await;
    told_to_carry_on(&twice);
    assert!(cut_counted(&mut client, &thread, "(2 of 3)"));
    // The second run once more begins and works.
    node.applied(&twice.id).await;
    node.send(&NodeFrame::Entry(mark_piece(&tid, 7, started()))).await;
    node.send(&NodeFrame::Entry(text_piece(&tid, 8, 1, false, "Building it now"))).await;
    node.until("the words, acknowledged", |frame| acked(frame, &tid, 8)).await;

    // The hub restarts; the node comes back with it live, and it fails on
    // a passing fault: run again, told to carry on.
    node.close().await;
    hub.stop();
    hub.start_again();
    let mut client = hub.client();
    let (mut node, _) = StandIn::welcomed_live(&hub.address(), &node_id, &key, std::slice::from_ref(&tid)).await;
    node.send(&NodeFrame::Entry(mark_piece(&tid, 9, failed(FAULT)))).await;
    node.until("the end, acknowledged", |frame| acked(frame, &tid, 9)).await;
    let resumed = a_turn(&mut node).await;
    let (row, _) = client.thread(&thread);
    assert_eq!(row["state"], "running", "{row}");

    // It works, and its grant lapses again: the third run once more, its
    // count carried through the restart and the fault.
    node.applied(&resumed.id).await;
    shown_writing(&mut node, &tid, 10, failed(REFUSED)).await;
    let third = a_turn(&mut node).await;
    told_to_carry_on(&third);
    assert!(cut_counted(&mut client, &thread, "(3 of 3)"), "{:?}", events_of(&client.events(), "thread.turn_ended", &thread));

    // Its most spent: refused once more after progress, it fails.
    node.applied(&third.id).await;
    shown_writing(&mut node, &tid, 13, failed(REFUSED)).await;
    let row = at_rest(&mut client, &thread);
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
    assert!(row["last_turn"].to_string().contains(REFUSED), "{row}");
    no_turn(&mut node).await;
}

/// B110 Review 3 note 2: as above, with a streamed refusal longer than the
/// 300 characters a cut's reason keeps. Whether the run wrote anything of
/// its own is read from the whole error, never the cut's shortened words:
/// its only words, the whole refusal, are still nothing written, and it
/// fails at once.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_run_once_more_whose_only_words_were_a_long_streamed_refusal_fails() {
    let scratch = Scratch::new("signin-again-streamed-long");
    let (_hub, mut client, mut node, thread, tid) = a_thread(&scratch, &[]).await;
    let refusal = format!("{REFUSED} {}", "The provider rejected the session token this process holds. ".repeat(8));
    assert!(refusal.chars().count() > 300, "longer than a cut's reason keeps");
    client.done("thread.send", json!({ "thread": thread, "text": "Build the release" }));
    let first = a_turn(&mut node).await;
    node.applied(&first.id).await;
    shown_writing(&mut node, &tid, 1, failed(REFUSED)).await;
    let again = a_turn(&mut node).await;
    told_to_carry_on(&again);
    node.applied(&again.id).await;
    node.send(&NodeFrame::Entry(mark_piece(&tid, 4, started()))).await;
    node.send(&NodeFrame::Entry(text_piece(&tid, 5, 1, false, &refusal))).await;
    node.send(&NodeFrame::Entry(mark_piece(&tid, 6, failed(&format!("Claude Code ended the turn on a provider error: {refusal}"))))).await;
    node.until("the end, acknowledged", |frame| acked(frame, &tid, 6)).await;
    let row = at_rest(&mut client, &thread);
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
    assert!(row["last_turn"].to_string().contains("sign in to Claude again"), "{row}");
    assert!(!cut_counted(&mut client, &thread, "(2 of 8)"), "never run once more again");
    no_turn(&mut node).await;
}

/// B110 Review 3 note 1: the told end of the turn a reconcile already cut
/// and ran again from (`cut_from` that end's seq) comes after it. It is
/// that cut turn's end, not its run again's: it never holds the run again
/// (as a broker's rotation of a leased account would), reports it, ends it
/// nor hands it a second time. Here a sign-in's run once more fails on a
/// passing fault after a hub restart; with the stand-in the reconcile reads
/// that end first (as in the test above of a fault after a restart) and
/// runs it again, and the end then reaches `on_mark` late. The run again
/// is handed once, keeps its turn, and ends as its own end says.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_late_told_end_of_a_turn_a_reconcile_ran_again_neither_holds_nor_ends_the_run_again() {
    let scratch = Scratch::new("signin-again-late-told-end");
    let (mut hub, mut client, mut node, thread, tid, node_id, key) = a_thread_and_its_node(&scratch).await;
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = a_turn(&mut node).await;
    node.applied(&first.id).await;
    shown(&mut node, &tid, 1, failed(REFUSED)).await;
    let again = a_turn(&mut node).await;
    node.applied(&again.id).await;
    node.send(&NodeFrame::Entry(mark_piece(&tid, 3, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, &tid, 3)).await;

    // The hub restarts; the node comes back with the run once more live,
    // and it fails on a passing fault: run again from that end.
    node.close().await;
    hub.stop();
    hub.start_again();
    let mut client = hub.client();
    let (mut node, _) = StandIn::welcomed_live(&hub.address(), &node_id, &key, std::slice::from_ref(&tid)).await;
    node.send(&NodeFrame::Entry(mark_piece(&tid, 4, failed(FAULT)))).await;
    node.until("the end, acknowledged", |frame| acked(frame, &tid, 4)).await;
    let resumed = a_turn(&mut node).await;
    let (row, _) = client.thread(&thread);
    assert_eq!(row["state"], "running", "{row}");
    let turn = row["turn"].clone();
    assert!(turn.is_string(), "{row}");

    // The late end of the turn it was cut from acts on nothing: handed
    // once, never held nor ended by it, nor any failure said for it.
    no_turn(&mut node).await;
    let (row, _) = client.thread(&thread);
    assert_eq!(row["state"], "running", "{row}");
    assert_eq!(row["turn"], turn, "the same run again, never ended by the end it was cut from: {row}");
    let events = client.events();
    let failed_ends: Vec<_> = events_of(&events, "thread.turn_ended", &thread).into_iter().filter(|end| end.to_string().contains("\"failed\"")).collect();
    assert!(failed_ends.is_empty(), "no failure said for it: {failed_ends:?}");

    // Its own end ends it.
    node.applied(&resumed.id).await;
    shown(&mut node, &tid, 5, ended(TurnOutcome::Completed)).await;
    let row = at_rest(&mut client, &thread);
    assert_eq!(row["last_turn"]["how"], "completed", "{row}");
    no_turn(&mut node).await;
}
