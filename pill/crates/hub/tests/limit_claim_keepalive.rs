//! A worker waiting out a usage limit or a passing overload keeps its live
//! item claims: the hub renews each one as its lease nears its end, through
//! the hub's own wiring, for the default lease, on the same claim (epoch
//! kept), never as activity on it (its idle marks stay).
//!
//! - A turn held at a limit (429, its limit watch holds it): renewed by the
//!   watch's periodic look.
//! - A turn held after an overload (529: no limit watch holds it): renewed
//!   by the orphaned-claim sweep's keepalive.
//! - A thread stopped for good at a limit and watched: renewed by the
//!   watch's periodic look.
//! - A claim taken back (and taken again by another thread) or lapsed is
//!   never revived nor renewed for the parked thread.
//! - A held turn run again (`Runner::on_retry`), or woken as its model
//!   changes (`Runner::wake_gated`), has its live claim topped up to the
//!   default lease, as a limit watch's wake or resume does.
//! - A turn held again keeps alive the claims it took as it ran again.
//!
//! Run with `cargo test -p pill-hub --test limit_claim_keepalive`.

mod common;

use std::time::Duration;

use common::*;
use pill_proto::wire::{HubFrame, NodeFrame, StartTurn, TurnEnd, TurnMark, TurnOutcome};
use pill_proto::ThreadId;
use serde_json::{json, Value};

const QUICK: Duration = Duration::from_secs(20);
/// The default lease a keepalive renews for (`DEFAULT_ITEM_LEASE_MS`).
const DEFAULT_LEASE: i64 = 30 * 60 * 1_000;
/// A short lease: inside the keepalive's margin from the start.
const SHORT_LEASE: i64 = 5 * 60 * 1_000;
/// A lease just past the keepalive's margin (`LIMIT_LEASE_RENEW_MARGIN_MS`,
/// 10 minutes, at least twice each period here): due for renewal 6 s after
/// it is claimed, so no keepalive renews it before its thread is seen
/// parked, and the renewal that follows is the parked path's own.
const DUE_SOON_LEASE: i64 = 10 * 60 * 1_000 + 6_000;
const LIMITED: &str = "429 Too Many Requests";
/// The limit watch's period where a thread is stopped at a limit: its
/// first look (and so the held path's keepalive) comes well after the
/// stop, so the stopped path is the one that renews.
const WATCH_LOOK_MS: &str = "3000";
const OVERLOADED: &str = r#"API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}"#;

fn failed(error: &str) -> TurnMark {
    TurnMark::Ended { outcome: TurnOutcome::Failed, error: Some(error.into()), how: Some(TurnEnd::Failed), grant: None, prompt_persisted: false }
}

/// Runs one turn on the stand-in to its end: started at `seq`, ended at
/// `seq + 1` with `end`.
async fn run(node: &mut StandIn, thread: &ThreadId, turn: &StartTurn, seq: u64, end: TurnMark) {
    node.applied(&turn.id).await;
    node.send(&NodeFrame::Entry(mark_piece(thread, seq, started()))).await;
    node.send(&NodeFrame::Entry(mark_piece(thread, seq + 1, end))).await;
    node.until("the end, acknowledged", |frame| acked(frame, thread, seq + 1)).await;
}

/// The next turn of `thread`, any other thread's passed over.
async fn turn_of(node: &mut StandIn, thread: &ThreadId) -> StartTurn {
    tokio::time::timeout(
        QUICK,
        node.until("a turn of the thread", |frame| match frame {
            HubFrame::StartTurn(turn) if &turn.thread == thread => Some(turn.clone()),
            _ => None,
        }),
    )
    .await
    .expect("a turn of the thread in time")
}

fn item_row(client: &mut Client, item: &str) -> Value {
    let rows = client.get("rows", json!({ "kind": "item" }));
    rows.as_array()
        .and_then(|rows| rows.iter().find(|row| row["row"]["id"] == item))
        .map(|row| row["row"].clone())
        .unwrap_or_else(|| panic!("no item {item}: {rows}"))
}

fn claim_of(client: &mut Client, item: &str) -> Value {
    item_row(client, item)["claim"].clone()
}

/// Files an item claimed by `thread` for `lease` ms; its id.
fn claimed_by(client: &mut Client, thread: &str, title: &str, lease: i64) -> String {
    let filed = client.done("item.file", json!({ "thread": thread, "title": title, "claim": { "thread": thread, "lease": lease } }));
    filed["output"]["item"].as_str().expect("the item's id").to_owned()
}

/// Waits for `item`'s claim to be renewed past its first lease end
/// (`first`, as claimed), and checks it is the same claim, renewed for the
/// default lease, its idle marks as they were once its thread was parked
/// (`parked`: its turn's own start and end are no keepalive's). `parked`
/// must be taken before any renewal (its lease still the first one), or
/// the idle marks it holds would be the keepalive's own and prove nothing.
fn renewed(client: &mut Client, item: &str, first: &Value, parked: &Value, asked: i64, by: &str) -> Value {
    let first_until = first["lease_until"].as_i64().expect("its lease");
    assert_eq!(parked["lease_until"], first["lease_until"], "{by}: the premise: parked before any renewal: {parked}");
    assert_eq!(parked["epoch"], first["epoch"], "{by}: the premise: parked on the first claim: {parked}");
    let claim = wait(&format!("the claim renewed by {by}"), QUICK, || {
        let claim = claim_of(client, item);
        (claim["lease_until"].as_i64().unwrap_or_default() > first_until).then_some(claim)
    });
    assert_eq!(claim["thread"], first["thread"], "{by}: {claim}");
    assert_eq!(claim["epoch"], first["epoch"], "{by}: the same claim: {claim}");
    let until = claim["lease_until"].as_i64().unwrap_or_default();
    assert!(until >= asked + DEFAULT_LEASE - 1_000 && until <= now_ms() + DEFAULT_LEASE, "{by}: renewed for the default lease: {claim}");
    for mark in ["active_at", "nudged_at", "idle_check_ins"] {
        assert_eq!(claim[mark], parked[mark], "{by}: the hub's renewal is no activity ({mark}): {claim}");
    }
    claim
}

/// (a) A turn held at a usage limit (its limit watch holds it) keeps its
/// claim: the watch's periodic look renews it for the default lease.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_limit_held_workers_claim_is_kept_alive_by_the_limit_watch() {
    let scratch = Scratch::new("keepalive-limit-held");
    // Held a minute before it tries again; the orphan sweep out of the
    // way; the watch's first look seconds after the hold, so its claim is
    // seen parked before any renewal.
    let hub = HubProcess::start(
        &scratch.dir,
        &[("PILL_HUB_RETRY_MS", "60000"), ("PILL_HUB_RETRY_LEAST_MS", "50"), ("PILL_HUB_LIMIT_WATCH_MS", "3000"), ("PILL_ORPHAN_CLAIM_SWEEP_MS", "3600000")],
    );
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let worker = client.created("thread.create", json!({ "title": "Worker", "harness": "a-harness" }));
    let wid = thread_id(&worker);
    let item = claimed_by(&mut client, &worker, "Count the files", DUE_SOON_LEASE);
    let first = claim_of(&mut client, &item);
    client.done("thread.send", json!({ "thread": worker, "text": "Count the files" }));
    let turn = turn_of(&mut node, &wid).await;
    let asked = now_ms();
    run(&mut node, &wid, &turn, 1, failed(LIMITED)).await;
    assert_eq!(client.thread(&worker).0["state"], "running", "the premise: held at the limit");
    let parked = claim_of(&mut client, &item);
    renewed(&mut client, &item, &first, &parked, asked, "the limit watch");
    node.close().await;
}

/// (b) A turn held after an overload (529: no limit watch holds it) keeps
/// its claim: the orphaned-claim sweep's keepalive renews it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_overload_held_workers_claim_is_kept_alive_by_the_sweep() {
    let scratch = Scratch::new("keepalive-overload-held");
    // Held a minute before it tries again; the limit watch's looks far
    // off; the sweep a second and a half apart, so its claim is seen
    // parked before the sweep's keepalive renews it.
    let hub = HubProcess::start(
        &scratch.dir,
        &[("PILL_HUB_RETRY_MS", "60000"), ("PILL_HUB_RETRY_LEAST_MS", "50"), ("PILL_HUB_LIMIT_WATCH_MS", "600000"), ("PILL_ORPHAN_CLAIM_SWEEP_MS", "1500")],
    );
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let worker = client.created("thread.create", json!({ "title": "Worker", "harness": "a-harness" }));
    let wid = thread_id(&worker);
    let item = claimed_by(&mut client, &worker, "Count the files", DUE_SOON_LEASE);
    let first = claim_of(&mut client, &item);
    client.done("thread.send", json!({ "thread": worker, "text": "Count the files" }));
    let turn = turn_of(&mut node, &wid).await;
    let asked = now_ms();
    run(&mut node, &wid, &turn, 1, failed(OVERLOADED)).await;
    assert_eq!(client.thread(&worker).0["state"], "running", "the premise: held after the overload");
    let parked = claim_of(&mut client, &item);
    renewed(&mut client, &item, &first, &parked, asked, "the sweep");
    node.close().await;
}

/// A limit naming a wait past the hub's long-wait handoff (5 minutes):
/// the turn is not held, its harness's watch resumes it once it passes.
const LIMITED_LONG: &str = "429 Too Many Requests: rate limit reached. Retry-After: 900";

/// A thread's turn that stops at a limit naming a long wait: handed to its
/// harness's watch at once, never run again (a run again tops its claims
/// up to the default lease, `Runner::on_retry`, which would leave them
/// outside the watch's margin): the thread waits on its watch. Never held,
/// its test needs none of the hub's retry knobs (`PILL_HUB_RETRY_*`).
async fn stopped_at_a_limit(client: &mut Client, node: &mut StandIn, thread: &str, text: &str) {
    let tid = thread_id(thread);
    client.done("thread.send", json!({ "thread": thread, "text": text }));
    let first = turn_of(node, &tid).await;
    run(node, &tid, &first, 1, failed(LIMITED_LONG)).await;
    let row = wait("the turn failed for good", QUICK, || {
        let (row, _) = client.thread(thread);
        (row["state"] != "running").then_some(row)
    });
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
}

/// (c) A thread stopped for good at a limit, watched, keeps its claim: the
/// watch's periodic look renews it for the default lease.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_watch_stopped_workers_claim_is_kept_alive_by_the_limit_watch() {
    let scratch = Scratch::new("keepalive-watch-stopped");
    let hub = HubProcess::start(
        &scratch.dir,
        &[("PILL_HUB_LIMIT_WATCH_MS", WATCH_LOOK_MS), ("PILL_ORPHAN_CLAIM_SWEEP_MS", "3600000")],
    );
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let worker = client.created("thread.create", json!({ "title": "Worker", "harness": "a-harness" }));
    let item = claimed_by(&mut client, &worker, "Count the files", DUE_SOON_LEASE);
    let first = claim_of(&mut client, &item);
    let asked = now_ms();
    stopped_at_a_limit(&mut client, &mut node, &worker, "Count the files").await;
    let parked = claim_of(&mut client, &item);
    renewed(&mut client, &item, &first, &parked, asked, "the limit watch");
    node.close().await;
}

/// (d) A claim taken back from a parked thread and taken again by another
/// thread is never renewed for it, nor one that lapsed revived; its live
/// claim is (the keepalive ran).
///
/// The hub's tick is out of the way. It ends a lapsed claim, and steers
/// word of it into its thread's turn where the record has one running. A
/// tick landing as the turn's end comes in, before the record has ended the
/// turn (a wider window on a loaded machine), has that word miss the turn
/// and queued as the thread's next message: the thread runs again, parked
/// no longer. With no tick, the lapsed claim stays on its item, one the
/// thread was parked with, and each look has it to pass over.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_taken_back_or_lapsed_claim_is_never_revived_by_the_keepalive() {
    let scratch = Scratch::new("keepalive-taken-back");
    let hub = HubProcess::start(
        &scratch.dir,
        &[("PILL_HUB_LIMIT_WATCH_MS", WATCH_LOOK_MS), ("PILL_ORPHAN_CLAIM_SWEEP_MS", "3600000"), ("PILL_HUB_TICK_MS", "3600000")],
    );
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let worker = client.created("thread.create", json!({ "title": "Worker", "harness": "a-harness" }));
    let other = client.created("thread.create", json!({ "title": "Other", "harness": "a-harness" }));
    // Three claims as it is parked: one kept, one taken back, one lapsing.
    let kept = claimed_by(&mut client, &worker, "Count the files", DUE_SOON_LEASE);
    let taken = claimed_by(&mut client, &worker, "Count the folders", SHORT_LEASE);
    let lapsing = claimed_by(&mut client, &worker, "Count the links", 1);
    let first_kept = claim_of(&mut client, &kept);
    let first_lapsing = claim_of(&mut client, &lapsing);
    let asked = now_ms();
    stopped_at_a_limit(&mut client, &mut node, &worker, "Count everything").await;
    let parked = claim_of(&mut client, &kept);
    assert_eq!(claim_of(&mut client, &lapsing), first_lapsing, "the premise: parked with the claim that lapses");
    assert!(first_lapsing["lease_until"].as_i64().expect("its lease") < now_ms(), "the premise: its lease is over: {first_lapsing}");

    // Taken back by the member, then claimed by another thread.
    client.done("item.release", json!({ "item": taken, "note": "over to someone else" }));
    client.done("item.claim", json!({ "item": taken, "thread": other, "lease": SHORT_LEASE }));
    let theirs = claim_of(&mut client, &taken);
    assert_eq!(theirs["thread"], other.as_str(), "the premise: the other thread holds it: {theirs}");

    // The keepalive ran: its live claim is renewed.
    renewed(&mut client, &kept, &first_kept, &parked, asked, "the limit watch");
    // A few more looks.
    std::thread::sleep(Duration::from_millis(7_000));
    assert_eq!(claim_of(&mut client, &taken), theirs, "another thread's claim is never renewed for the parked one");
    assert_eq!(claim_of(&mut client, &lapsing), first_lapsing, "a lapsed claim is never revived");
    node.close().await;
}

/// The gateway's no-room refusal for `model`, saying `said`.
fn no_room(model: &str, said: &str) -> TurnMark {
    failed(&format!(
        "API Error: 503 {{\"error\":{{\"type\":\"no_room\",\"origin\":\"gateway\",\"message\":\"pill.dev gateway: every account that serves `{model}` {said}\"}}}}"
    ))
}

/// Whether no turn at all reaches the stand-in `within`.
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

/// Checks `item`'s claim was topped up past its first lease end (`first`)
/// to the default lease from no sooner than `asked`, on the same claim.
fn topped_up(client: &mut Client, item: &str, first: &Value, asked: i64, by: &str) -> Value {
    let first_until = first["lease_until"].as_i64().expect("its lease");
    let claim = wait(&format!("the claim topped up by {by}"), QUICK, || {
        let claim = claim_of(client, item);
        (claim["lease_until"].as_i64().unwrap_or_default() > first_until).then_some(claim)
    });
    assert_eq!(claim["thread"], first["thread"], "{by}: {claim}");
    assert_eq!(claim["epoch"], first["epoch"], "{by}: the same claim: {claim}");
    let until = claim["lease_until"].as_i64().unwrap_or_default();
    assert!(until >= asked + DEFAULT_LEASE - 1_000 && until <= now_ms() + DEFAULT_LEASE, "{by}: topped up to the default lease: {claim}");
    claim
}

/// (e) A turn held after an overload runs again (`Runner::on_retry`) with a
/// whole default lease ahead of its live claim: nothing else renews it
/// here (the sweep and the limit watch's looks far off), so a short lease
/// left as it was would start the run again minutes from lapsing.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_held_turn_runs_again_with_its_claims_lease_topped_up() {
    let scratch = Scratch::new("keepalive-retry-resume");
    let hub = HubProcess::start(
        &scratch.dir,
        &[("PILL_HUB_RETRY_MS", "2000"), ("PILL_HUB_RETRY_LEAST_MS", "50"), ("PILL_HUB_LIMIT_WATCH_MS", "600000"), ("PILL_ORPHAN_CLAIM_SWEEP_MS", "3600000")],
    );
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let worker = client.created("thread.create", json!({ "title": "Worker", "harness": "a-harness" }));
    let wid = thread_id(&worker);
    let item = claimed_by(&mut client, &worker, "Count the files", SHORT_LEASE);
    let first = claim_of(&mut client, &item);
    client.done("thread.send", json!({ "thread": worker, "text": "Count the files" }));
    let turn = turn_of(&mut node, &wid).await;
    run(&mut node, &wid, &turn, 1, failed(OVERLOADED)).await;
    let asked = now_ms();
    assert_eq!(client.thread(&worker).0["state"], "running", "the premise: held after the overload");
    let parked = claim_of(&mut client, &item);
    assert_eq!(parked["lease_until"], first["lease_until"], "the premise: not renewed while it waits: {parked}");
    let again = turn_of(&mut node, &wid).await;
    assert!(again.message.id.starts_with("again-"), "the held turn run again: {}", again.message.id);
    topped_up(&mut client, &item, &first, asked, "the run again");
    node.close().await;
}

/// (f) A turn held on a model at a limit is topped up to the default lease
/// as the model's change wakes it (`Runner::wake_gated`), before its slot
/// comes: here its model stays at the limit, so it waits on, never run
/// again, and the renewal is the wake's own.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_gated_turn_woken_by_its_model_has_its_claims_lease_topped_up() {
    let scratch = Scratch::new("keepalive-gated-wake");
    let hub = HubProcess::start(
        &scratch.dir,
        &[("PILL_HUB_RETRY_MS", "300"), ("PILL_HUB_RETRY_LEAST_MS", "100"), ("PILL_HUB_LIMIT_WATCH_MS", "600000"), ("PILL_ORPHAN_CLAIM_SWEEP_MS", "3600000")],
    );
    let mut client = hub.client();
    client.harness("a-harness");
    client.done("model.add", json!({ "name": "a-model", "names": { "harnesses": [{ "harness": "a-harness", "name": "a-model" }] } }));
    client.done(
        "account.add",
        json!({
            "name": "a-pool", "provider": "a-provider", "kind": "key", "format": "messages",
            "address": "http://127.0.0.1:9", "credential": "the-pool-key", "models": { "a-model": "a-model" },
        }),
    );
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let first = client.created("thread.create", json!({ "title": "First", "harness": "a-harness", "model": "a-model" }));
    let worker = client.created("thread.create", json!({ "title": "Worker", "harness": "a-harness", "model": "a-model" }));
    let (first_id, wid) = (thread_id(&first), thread_id(&worker));
    let item = claimed_by(&mut client, &worker, "Count the folders", SHORT_LEASE);
    let claimed = claim_of(&mut client, &item);
    client.done("thread.send", json!({ "thread": first, "text": "Count the files" }));
    let a = turn_of(&mut node, &first_id).await;
    client.done("thread.send", json!({ "thread": worker, "text": "Count the folders" }));
    let b = turn_of(&mut node, &wid).await;

    // A provider's limit for four minutes limits the model.
    run(&mut node, &first_id, &a, 1, failed("429 Too Many Requests: rate limit reached. Retry-After: 240")).await;
    wait("the model limited in the record", QUICK, || {
        let events = client.events();
        events_of(&events, "model.state_set", "a-model").iter().any(|e| e["detail"]["to"]["state"] == "limited").then_some(())
    });
    // The worker stops on the gateway's no room; its own wait is short,
    // but its model is at a limit: it waits on it, its claim as it was.
    run(&mut node, &wid, &b, 1, no_room("a-model", "is at a limit, with no end known")).await;
    assert!(no_turn(&mut node, Duration::from_millis(2_000)).await, "the premise: run again while its model was at a limit");
    let parked = claim_of(&mut client, &item);
    assert_eq!(parked["lease_until"], claimed["lease_until"], "the premise: not renewed while it waits: {parked}");

    // The model changes, still at its limit: the worker is woken, its claim
    // topped up, and it waits on, never run again.
    let asked = now_ms();
    client.done("model.update", json!({ "model": "a-model", "efforts": ["high"] }));
    topped_up(&mut client, &item, &claimed, asked, "the gated wake");
    assert!(no_turn(&mut node, Duration::from_millis(1_500)).await, "run again while its model was at a limit");
    client.done("thread.interrupt", json!({ "thread": worker }));
    client.done("thread.interrupt", json!({ "thread": first }));
    node.close().await;
}

/// (g) A turn held again keeps alive the claims it took as it ran again,
/// not only those it held when it was first held: held after an overload,
/// run again, it takes a claim, then stops at a limit and is held again;
/// the keepalive (the limit watch's look, or the sweep's) renews that
/// claim for the default lease while it waits.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_claim_taken_as_a_held_turn_ran_again_is_kept_alive_when_it_is_held_again() {
    let scratch = Scratch::new("keepalive-held-again");
    // Run again moments after the overload; held again on a limit naming
    // two minutes (short of the long-wait handoff), the watch and the
    // sweep a few seconds apart.
    let hub = HubProcess::start(
        &scratch.dir,
        &[("PILL_HUB_RETRY_MS", "500"), ("PILL_HUB_RETRY_LEAST_MS", "50"), ("PILL_HUB_LIMIT_WATCH_MS", WATCH_LOOK_MS), ("PILL_ORPHAN_CLAIM_SWEEP_MS", "1500")],
    );
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let worker = client.created("thread.create", json!({ "title": "Worker", "harness": "a-harness" }));
    let wid = thread_id(&worker);
    client.done("thread.send", json!({ "thread": worker, "text": "Count the files" }));
    let turn = turn_of(&mut node, &wid).await;
    run(&mut node, &wid, &turn, 1, failed(OVERLOADED)).await;
    let again = turn_of(&mut node, &wid).await;
    assert!(again.message.id.starts_with("again-"), "the premise: the held turn run again: {}", again.message.id);

    // As it runs again, it takes a claim; then it stops at a limit.
    let item = claimed_by(&mut client, &worker, "Count the folders", DUE_SOON_LEASE);
    let first = claim_of(&mut client, &item);
    let asked = now_ms();
    run(&mut node, &wid, &again, 3, failed("429 Too Many Requests: rate limit reached. Retry-After: 120")).await;
    assert_eq!(client.thread(&worker).0["state"], "running", "the premise: held again at the limit");
    let parked = claim_of(&mut client, &item);
    renewed(&mut client, &item, &first, &parked, asked, "the keepalive of a turn held again");
    client.done("thread.interrupt", json!({ "thread": worker }));
    node.close().await;
}
