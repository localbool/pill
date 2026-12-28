//! A lease that lapses just as its thread's turn ends never starts that
//! thread again, with a stand-in node.
//!
//! The record reads a turn as running until its end reaches it from the
//! node. A tick in between lapses the thread's lease and steers "Lease
//! lapsed: ..." into the turn; the node has no turn to give it to. The steer
//! is only for that turn, so it is dropped: never folded into the thread's
//! queue, where it would start a worker stopped at a usage limit straight
//! back into the limit and off its limit watch.
//!
//! - A live turn is still told, word for word.
//! - A turn stopped at a limit as its lease lapses, the steer handed back
//!   before its end reaches the hub or after: nothing queued, nothing run
//!   again before the limit's reset, then resumed once by its limit watch.
//! - A turn held at a limit (still running to the record) is run again with
//!   its own message alone.
//! - The lapse aimed at the turn's end, 120 times with a 5 ms tick: no
//!   thread runs again.
//!
//! `itm_01MAHFNB61B9JMZGFBWV3JJ7N3`. Run with
//! `cargo test -p pill-hub --test limits lease_lapse_no_wake::`.

use crate::common;

use std::collections::HashMap;
use std::time::{Duration, Instant};

use common::*;
use pill_proto::wire::{Applied, HubFrame, NodeFrame, StartTurn, Steer, TurnEnd, TurnMark, TurnOutcome};
use pill_proto::ThreadId;
use serde_json::{json, Value};

const QUICK: Duration = Duration::from_secs(20);
const LAPSED: &str = "Lease lapsed: ";
/// What the id of the command that folds a missed steer holds.
const STEER_FOLDED: &str = "steer-folded:";
const CARRY_ON: &str = "Carry on from where it stopped";
/// A lease that has lapsed by the hub's next tick.
const LAPSES_NOW: i64 = 1;
const AN_HOUR: i64 = 3_600_000;
const LIMITED: &str = "429 Too Many Requests";
/// A limit naming a wait past the hub's long-wait handoff (5 minutes): the
/// turn fails for good at once, never held, and waits on its limit watch.
const LIMITED_LONG: &str = "429 Too Many Requests: rate limit reached. Retry-After: 900";
/// How often the stress below aims a lapse at a turn's end.
const AIMED: usize = 120;

fn failed(error: &str) -> TurnMark {
    TurnMark::Ended { outcome: TurnOutcome::Failed, error: Some(error.into()), how: Some(TurnEnd::Failed), grant: None, prompt_persisted: false, turn_id: None }
}

/// The next turn of `thread`, any other frame passed over.
async fn turn_of(node: &mut StandIn, thread: &ThreadId, within: Duration) -> StartTurn {
    tokio::time::timeout(
        within,
        node.until("a turn of the thread", |frame| match frame {
            HubFrame::StartTurn(turn) if &turn.thread == thread => Some(turn.clone()),
            _ => None,
        }),
    )
    .await
    .expect("a turn of the thread in time")
}

/// The next steer into `thread`'s turn.
async fn steer_of(node: &mut StandIn, thread: &ThreadId) -> Steer {
    node.until("a steer into the thread's turn", |frame| match frame {
        HubFrame::Steer(steer) if &steer.thread == thread => Some(steer.clone()),
        _ => None,
    })
    .await
}

/// Neither a turn nor a steer of any thread within `within`.
async fn nothing_sent(node: &mut StandIn, within: Duration) {
    let sent = node.until("nothing", |frame| match frame {
        HubFrame::StartTurn(turn) => Some(format!("a turn: {}", turn.message.text)),
        HubFrame::Steer(steer) => Some(format!("a steer: {}", steer.message.text)),
        _ => None,
    });
    if let Ok(sent) = tokio::time::timeout(within, sent).await {
        panic!("sent {sent}");
    }
}

/// The node takes `turn` and says it started (`seq`).
async fn starts(node: &mut StandIn, turn: &StartTurn, seq: u64) {
    node.applied(&turn.id).await;
    node.send(&NodeFrame::Entry(mark_piece(&turn.thread, seq, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, &turn.thread, seq)).await;
}

/// The node's answer to a steer whose turn is not running there any more.
fn missed(steer: &Steer) -> NodeFrame {
    NodeFrame::Applied(Applied { id: steer.id.clone(), ok: false, error: Some("the turn it was sent into is not running".into()), stopped: false, rotated: false })
}

/// Files an item claimed by `thread` for `lease` ms; its id.
fn claimed_by(client: &mut Client, thread: &str, title: &str, lease: i64) -> String {
    let filed = client.done("item.file", json!({ "thread": thread, "title": title, "claim": { "thread": thread, "lease": lease } }));
    filed["output"]["item"].as_str().expect("the item's id").to_owned()
}

/// What a turn is told of its lease on `item` lapsing, whole.
fn lapse_text(item: &str, title: &str) -> String {
    format!(
        "What happened:\n- {LAPSED}your lease on `{item}` ({title}) lapsed and nobody holds it now. If you are still working on it, claim it again (`item_claim`) and keep renewing it; otherwise stop."
    )
}

/// How many turns of `thread` the record started, and how many steers that
/// missed their turn were folded into its queue. By the command that queued
/// each (`Runner::fold_as`): a failed turn's own message put back and a
/// limit watch's resume are said `folded` too, under commands of their own.
fn runs_and_folds(events: &[Value], thread: &str) -> (usize, usize) {
    let folds = events_of(events, "thread.message_queued", thread).iter().filter(|e| e["cause"]["id"].as_str().is_some_and(|id| id.contains(STEER_FOLDED))).count();
    (events_of(events, "thread.turn_started", thread).len(), folds)
}

/// A live turn is told its lease lapsed, word for word and for itself
/// alone, and goes on to its end; nothing runs after it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_live_turn_is_told_its_lease_lapsed() {
    let scratch = Scratch::new("lease-lapse-live");
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_TICK_MS", "50")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let worker = client.created("thread.create", json!({ "title": "Worker", "harness": "a-harness" }));
    let wid = thread_id(&worker);
    client.done("thread.send", json!({ "thread": worker, "text": "Count the files" }));
    let turn = turn_of(&mut node, &wid, QUICK).await;
    starts(&mut node, &turn, 1).await;

    let item = claimed_by(&mut client, &worker, "Count the files", LAPSES_NOW);
    let steer = steer_of(&mut node, &wid).await;
    assert_eq!(steer.message.text, lapse_text(&item, "Count the files"));
    assert_eq!(steer.ephemeral, Some(true), "only for the turn that runs");
    node.applied(&steer.id).await;

    node.send(&NodeFrame::Entry(mark_piece(&wid, 2, ended(TurnOutcome::Completed)))).await;
    node.until("the end, acknowledged", |frame| acked(frame, &wid, 2)).await;
    client.at_rest(&worker, 0, QUICK);
    nothing_sent(&mut node, Duration::from_millis(1_000)).await;
    assert_eq!(runs_and_folds(&client.events(), &worker), (1, 0));
    node.close().await;
}

/// A worker's turn stops for good at a limit as one of its leases lapses:
/// the record still has the turn running, so it steers the lapse, and the
/// node hands it back. Nothing is queued and nothing runs before the
/// limit's reset; the limit watch, which its other claim keeps it on, then
/// resumes it once, told nothing of the lapse.
///
/// `answered_first`: the node's answer to the steer reaches the hub before
/// the turn's end, else after it.
async fn stops_at_a_limit_as_its_lease_lapses(name: &str, answered_first: bool) {
    let scratch = Scratch::new(name);
    let hub = HubProcess::start(
        &scratch.dir,
        &[("PILL_HUB_TICK_MS", "50"), ("PILL_HUB_RETRY_MS", "100"), ("PILL_HUB_RETRY_LEAST_MS", "50"), ("PILL_HUB_RETRY_TRIES", "1"), ("PILL_HUB_LIMIT_WATCH_MS", "1000")],
    );
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let worker = client.created("thread.create", json!({ "title": "Worker", "harness": "a-harness" }));
    let wid = thread_id(&worker);
    claimed_by(&mut client, &worker, "Count the folders", AN_HOUR);
    client.done("thread.send", json!({ "thread": worker, "text": "Count the files" }));
    // Held once at the limit, then run again: the next stop is for good.
    let first = turn_of(&mut node, &wid, QUICK).await;
    starts(&mut node, &first, 1).await;
    node.send(&NodeFrame::Entry(mark_piece(&wid, 2, failed(LIMITED)))).await;
    let again = turn_of(&mut node, &wid, QUICK).await;
    starts(&mut node, &again, 3).await;
    // Its harness read its message: nothing of it is queued again.
    node.send(&NodeFrame::Entry(text_piece(&wid, 4, 1, false, "Counting the files now."))).await;
    node.until("the words, acknowledged", |frame| acked(frame, &wid, 4)).await;

    // The turn is over on the node; the hub has yet to hear so.
    claimed_by(&mut client, &worker, "Count the files", LAPSES_NOW);
    let steer = steer_of(&mut node, &wid).await;
    assert!(steer.message.text.contains(LAPSED), "{}", steer.message.text);
    let end = NodeFrame::Entry(mark_piece(&wid, 5, failed("Usage Limit Reached\n\nYou have reached your current quota for this period. Your limit will reset in 6 seconds.")));
    let frames = if answered_first { [missed(&steer), end] } else { [end, missed(&steer)] };
    for frame in &frames {
        node.send(frame).await;
    }
    node.until("the end, acknowledged", |frame| acked(frame, &wid, 5)).await;

    // Before the reset: it stays stopped, with nothing waiting to run it.
    nothing_sent(&mut node, Duration::from_millis(3_000)).await;
    let (row, _) = client.thread(&worker);
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
    assert_ne!(row["state"], "running", "{row}");
    assert!(row["queued"].as_array().is_none_or(Vec::is_empty), "nothing queued to start it: {row}");
    let events = client.events();
    assert_eq!(runs_and_folds(&events, &worker), (1, 0), "never folded, never run again");
    let steered = events_of(&events, "thread.steered", &worker);
    let ended = events_of(&events, "thread.turn_ended", &worker);
    assert!(steered.len() == 1 && ended.len() == 1, "{steered:?} {ended:?}");
    assert!(steered[0]["seq"].as_u64() < ended[0]["seq"].as_u64(), "the premise: steered while the record had the turn running: {steered:?} {ended:?}");

    // Its limit watch still has it: resumed once the reset is past.
    let resumed = turn_of(&mut node, &wid, Duration::from_secs(15)).await;
    assert!(resumed.message.text.contains(CARRY_ON), "resumed by its limit watch: {}", resumed.message.text);
    assert!(!resumed.message.text.contains(LAPSED), "{}", resumed.message.text);
    starts(&mut node, &resumed, 6).await;
    node.send(&NodeFrame::Entry(mark_piece(&wid, 7, ended_well()))).await;
    node.until("the end, acknowledged", |frame| acked(frame, &wid, 7)).await;
    nothing_sent(&mut node, Duration::from_millis(1_500)).await;
    assert_eq!(runs_and_folds(&client.events(), &worker), (2, 0), "resumed once");
    node.close().await;
}

fn ended_well() -> TurnMark {
    ended(TurnOutcome::Completed)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_lapse_handed_back_before_the_turns_end_never_restarts_a_limited_worker() {
    stops_at_a_limit_as_its_lease_lapses("lease-lapse-answer-first", true).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_lapse_handed_back_after_the_turns_end_never_restarts_a_limited_worker() {
    stops_at_a_limit_as_its_lease_lapses("lease-lapse-end-first", false).await;
}

/// A turn held at a limit runs nowhere, though the record has it running: a
/// lease lapsing meanwhile is not kept for it, so it is run again when its
/// hold is over, with its own message alone.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_lapse_while_a_turn_is_held_at_a_limit_is_not_carried_into_it() {
    let scratch = Scratch::new("lease-lapse-held");
    let hub = HubProcess::start(
        &scratch.dir,
        &[("PILL_HUB_TICK_MS", "50"), ("PILL_HUB_RETRY_MS", "3000"), ("PILL_HUB_RETRY_LEAST_MS", "2500"), ("PILL_HUB_LIMIT_WATCH_MS", "600000")],
    );
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let worker = client.created("thread.create", json!({ "title": "Worker", "harness": "a-harness" }));
    let wid = thread_id(&worker);
    client.done("thread.send", json!({ "thread": worker, "text": "Count the files" }));
    let first = turn_of(&mut node, &wid, QUICK).await;
    starts(&mut node, &first, 1).await;
    node.send(&NodeFrame::Entry(mark_piece(&wid, 2, failed(LIMITED)))).await;
    wait("the turn held at its end", QUICK, || (client.thread(&worker).1["retry"]["seq"] == 2).then_some(()));

    claimed_by(&mut client, &worker, "Count the files", LAPSES_NOW);
    wait("the lapse steered", QUICK, || (!events_of(&client.events(), "thread.steered", &worker).is_empty()).then_some(()));
    assert_eq!(client.thread(&worker).0["state"], "running", "the premise: still held");
    let again = turn_of(&mut node, &wid, QUICK).await;
    assert_eq!(again.message.text, "Count the files", "its own message alone");
    starts(&mut node, &again, 3).await;
    node.send(&NodeFrame::Entry(mark_piece(&wid, 4, ended_well()))).await;
    node.until("the end, acknowledged", |frame| acked(frame, &wid, 4)).await;
    nothing_sent(&mut node, Duration::from_millis(1_000)).await;
    assert_eq!(runs_and_folds(&client.events(), &worker), (1, 0));
    node.close().await;
}

/// Answers what the hub sends for `within`, as a node whose turns are all
/// over: a steer missed its turn (one only for its turn is dropped and said
/// done, as `pill-node` does; any other is handed back). A thread run again
/// is let through to its end each time, so it holds no room from the ones
/// after it: the record counts it. `said`: how far each such thread's
/// transcript has come, past the two entries of its first turn.
async fn answer_all(node: &mut StandIn, said: &mut HashMap<ThreadId, u64>, within: Duration) {
    let until = Instant::now() + within;
    loop {
        let Some(left) = until.checked_duration_since(Instant::now()).filter(|left| !left.is_zero()) else { return };
        match node.next(left).await {
            Ok(HubFrame::Steer(steer)) if steer.ephemeral == Some(true) => node.applied(&steer.id).await,
            Ok(HubFrame::Steer(steer)) => node.send(&missed(&steer)).await,
            Ok(HubFrame::StartTurn(turn)) => {
                node.applied(&turn.id).await;
                let seq = said.entry(turn.thread.clone()).or_insert(2);
                node.send(&NodeFrame::Entry(mark_piece(&turn.thread, *seq + 1, started()))).await;
                node.send(&NodeFrame::Entry(mark_piece(&turn.thread, *seq + 2, ended_well()))).await;
                *seq += 2;
            }
            Ok(HubFrame::CreateThread(create)) => node.applied(&create.id).await,
            Ok(HubFrame::Settings(settings)) => node.applied(&settings.id).await,
            Ok(HubFrame::Tools(tools)) => node.applied(&tools.id).await,
            Ok(_) => {}
            Err(why) if why == "no frame in time" => return,
            Err(why) => panic!("the line to the hub: {why}"),
        }
    }
}

/// The lapse aimed at the turn's end, [`AIMED`] times with a 5 ms tick:
/// each turn fails at a limit from 3 ms before its lease is over to 9 ms
/// after. No thread runs again, and nothing is folded into any queue.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_lapse_aimed_at_a_turns_end_never_restarts_its_thread() {
    let scratch = Scratch::new("lease-lapse-aimed");
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_TICK_MS", "5"), ("PILL_HUB_LIMIT_WATCH_MS", "600000"), ("PILL_ORPHAN_CLAIM_SWEEP_MS", "3600000")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let mut workers = Vec::new();
    let mut said = HashMap::new();
    for n in 0..AIMED {
        let worker = client.created("thread.create", json!({ "title": format!("Worker {n}"), "harness": "a-harness" }));
        let wid = thread_id(&worker);
        client.done("thread.send", json!({ "thread": worker, "text": "Count the files" }));
        let turn = turn_of(&mut node, &wid, QUICK).await;
        starts(&mut node, &turn, 1).await;
        let item = claimed_by(&mut client, &worker, "Count the files", 60);
        let lease_until = client.get("row", json!({ "kind": "item", "id": item }))["row"]["claim"]["lease_until"].as_i64().unwrap_or_else(now_ms);
        let ends_at = lease_until + (n % 13) as i64 - 3;
        tokio::time::sleep(Duration::from_millis((ends_at - now_ms()).max(0) as u64)).await;
        node.send(&NodeFrame::Entry(mark_piece(&wid, 2, failed(LIMITED_LONG)))).await;
        answer_all(&mut node, &mut said, Duration::from_millis(60)).await;
        workers.push(worker);
    }
    // Whatever would still start has.
    answer_all(&mut node, &mut said, Duration::from_millis(3_000)).await;

    let events = client.events();
    let seq = |kind: &str, worker: &str| events_of(&events, kind, worker).first().and_then(|e| e["seq"].as_u64());
    let hit = workers.iter().filter(|worker| matches!((seq("thread.steered", worker), seq("thread.turn_ended", worker)), (Some(steered), Some(ended)) if steered < ended)).count();
    let ended = workers.iter().filter(|worker| seq("thread.turn_ended", worker).is_some()).count();
    let again: Vec<(&String, (usize, usize))> = workers.iter().map(|worker| (worker, runs_and_folds(&events, worker))).filter(|(_, counts)| *counts != (1, 0)).collect();
    println!("lapse aimed at a turn's end: {AIMED} turns, {hit} steered before their end was recorded, {} ran again or were folded into", again.len());
    assert_eq!(ended, AIMED, "the premise: every turn ended");
    assert!(hit >= AIMED / 10, "the premise: the lapse came before the turn's recorded end in only {hit} of {AIMED}");
    assert!(again.is_empty(), "{} of {AIMED} ran again or were folded into (turns started, steers folded): {again:?}", again.len());
    // Each waits on its limit with its own unread message put back, alone.
    for worker in &workers {
        let (row, _) = client.thread(worker);
        assert_eq!(row["last_turn"]["how"], "failed", "{row}");
        let queued: Vec<(bool, &str)> = row["queued"].as_array().map(|queued| queued.iter().map(|m| (m["id"].as_str().unwrap_or_default().starts_with("failed-"), m["text"].as_str().unwrap_or_default())).collect()).unwrap_or_default();
        assert_eq!(queued, [(true, "Count the files")], "{row}");
    }
    node.close().await;
}
