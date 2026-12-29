//! An end the hub has accounted for is never acted on again by a
//! reconcile, a hub restarted meanwhile included (#4166 P2-1), with a
//! stand-in node. The last end accounted for is kept on the thread's row
//! in the transcript store (`told_seq`), so the start-up reconcile, with
//! every in-memory map empty, neither ends nor holds the turn running now
//! with an earlier turn's end:
//!
//! - a turn that waits for its node (here it is to run in its node's
//!   Isolated VM, and its node, a version from before them, runs none)
//!   after a turn the hub cut while its node was away, whose late end
//!   came and was told nobody;
//! - the same after a turn that failed for good at a limit, told already;
//! - a carry-on handed to its node and not begun there yet when the hub
//!   restarts, after a turn its node began by itself and its engine cut.
//!
//! Each turn keeps running, and runs to its own end afterwards. And only
//! the end being told is accounted for (#5588 P2-1): a turn its node began
//! by itself and that stopped at a limit while an earlier end was being
//! told is held again after a restart. A reconcile that finds the end its
//! node shows told already leaves the running turn as it was (#4294 N1):
//! the tags its message carried go on with it.
//!
//! Run with `cargo test -p pill-hub --test restarts reconcile_told::`.

use crate::common;

use std::time::Duration;

use common::*;
use pill_proto::vm::{VmDriverKind, VmReport, VmSettings};
use pill_proto::wire::{HubFrame, NodeFrame, StartTurn, TurnEnd, TurnMark, TurnOutcome};
use pill_proto::{ThreadId, TurnMention};
use serde_json::{json, Value};

const WITHIN: Duration = Duration::from_secs(20);
const LIMIT: &str = "429 Too Many Requests: rate limit reached";
const RETRY_TEXT: &str = "Carry on after the limit.";
/// Long enough that no restart or reconnect here counts as the node away,
/// and that nothing ends a turn for want of a node or for never beginning.
const ENV: [(&str, &str); 3] = [("PILL_HUB_NODE_AWAY_MS", "3000"), ("PILL_HUB_NO_NODE_MS", "600000"), ("PILL_HUB_GHOST_TURN_MS", "600000")];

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

/// The turn the record runs now, once it is another than `after`.
fn running_turn(client: &mut Client, thread: &str, after: Option<&Value>) -> Value {
    let row = wait("the turn, running", WITHIN, || {
        let (row, _) = client.thread(thread);
        (row["state"] == "running" && row["turn"].is_string() && after != Some(&row["turn"])).then_some(row)
    });
    row["turn"].clone()
}

/// The thread's row once `turn` is its last turn, over.
fn over(client: &mut Client, thread: &str, turn: &Value) -> Value {
    wait("the turn's end", WITHIN, || {
        let (row, _) = client.thread(thread);
        (&row["last_turn"]["turn"] == turn && row["turn"] != *turn).then_some(row)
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

/// The hub stops the way a service manager stops it and starts again on
/// the same folder: every in-memory map is empty, and its start-up
/// reconcile runs. The running turn is still the one it was, neither
/// ended nor held. A client of the hub started again.
fn restarted_and_kept(hub: &mut HubProcess, thread: &str, turn: &Value) -> Client {
    hub.stop();
    hub.start_again();
    let mut client = hub.client();
    // The start-up reconcile runs before the hub takes anything new; a
    // moment more for one that ended the turn to have its end in the row.
    std::thread::sleep(Duration::from_millis(1_500));
    let (row, _) = client.thread(thread);
    assert_eq!((&row["state"], &row["turn"]), (&json!("running"), turn), "the start-up reconcile acted on an end accounted for: {row}");
    client
}

/// The thread may run on the machine itself now: its node comes back and
/// the turn that waited runs its own message to a good end, as that very
/// turn.
#[allow(clippy::too_many_arguments)]
async fn runs_its_own(hub: &HubProcess, client: &mut Client, node_id: &str, key: &str, thread: &str, tid: &ThreadId, turn: &Value, seq: u64) {
    client.done("thread.set_target", json!({ "thread": thread, "target": format!("node:{node_id}") }));
    let (mut node, _) = StandIn::welcomed(&hub.address(), node_id, key).await;
    let next = turn_for(&mut node, tid).await;
    assert!(next.message.text.contains("And the folders"), "its own message: {:?}", next.message.text);
    assert!(!next.message.text.contains(RETRY_TEXT), "never held as if it stopped at a limit: {:?}", next.message.text);
    node.applied(&next.id).await;
    shown_writing(&mut node, tid, seq, ended(TurnOutcome::Completed)).await;
    let row = not_running(client, thread);
    assert_eq!((&row["last_turn"]["how"], &row["last_turn"]["turn"]), (&json!("completed"), turn), "{row}");
    node.close().await;
}

/// A turn cut while its node was away; the node, back with no Isolated
/// VMs, sends that turn's late end while the next turn waits to run in
/// one; the hub restarts, and its start-up reconcile does not end the
/// waiting turn with that end.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_cut_turns_late_end_never_ends_the_next_turn_after_a_restart() {
    let scratch = Scratch::new("reconcile-told-cut");
    let mut hub = HubProcess::start(&scratch.dir, &ENV);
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
    let cut_turn = running_turn(&mut client, &thread, None);
    node.send(&NodeFrame::Entry(mark_piece(&tid, 1, started()))).await;
    node.send(&NodeFrame::Entry(text_piece(&tid, 2, 1, false, "Counting"))).await;
    node.until("the pieces, acknowledged", |frame| acked(frame, &tid, 2)).await;
    client.done("thread.set_target", json!({ "thread": thread, "target": format!("vm:{node_id}") }));
    node.close().await;
    let cut = over(&mut client, &thread, &cut_turn);
    assert_eq!(cut["last_turn"]["how"], "interrupted", "{cut}");

    // Back on a version with no Isolated VMs: the next turn, to run in
    // one, waits. Then the node sends the cut turn's own end, late.
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    client.done("thread.send", json!({ "thread": thread, "text": "And the folders" }));
    let turn = running_turn(&mut client, &thread, Some(&cut_turn));
    node.send(&NodeFrame::Entry(mark_piece(&tid, 3, ended(TurnOutcome::Completed)))).await;
    node.until("the late end, acknowledged", |frame| acked(frame, &tid, 3)).await;
    node.close().await;

    let mut client = restarted_and_kept(&mut hub, &thread, &turn);
    runs_its_own(&hub, &mut client, &node_id, &key, &thread, &tid, &turn, 4).await;
}

/// A turn that failed for good at a limit (told already); the next turn
/// waits for the node; the hub restarts, and its start-up reconcile does
/// not hold the waiting turn as if it had stopped at that limit.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_earlier_turns_failure_at_a_limit_never_holds_the_next_turn_after_a_restart() {
    let scratch = Scratch::new("reconcile-told-failed");
    let mut env = ENV.to_vec();
    env.extend([("PILL_HUB_RETRY_TRIES", "1"), ("PILL_HUB_RETRY_MS", "100"), ("PILL_HUB_RETRY_LEAST_MS", "100"), ("PILL_HUB_RETRY_TEXT", RETRY_TEXT)]);
    let mut hub = HubProcess::start(&scratch.dir, &env);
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
    let failed_turn = running_turn(&mut client, &thread, None);
    shown_writing(&mut node, &tid, 1, limit()).await;
    let again = turn_for(&mut node, &tid).await;
    assert!(again.message.text.contains(RETRY_TEXT), "{:?}", again.message.text);
    node.applied(&again.id).await;
    shown_writing(&mut node, &tid, 4, limit()).await;
    let failed = over(&mut client, &thread, &failed_turn);
    assert_eq!(failed["last_turn"]["how"], "failed", "{failed}");

    // Its next turns are to run in the VM, and the node is put back to a
    // version with no Isolated VMs: the next turn waits.
    client.done("thread.set_target", json!({ "thread": thread, "target": format!("vm:{node_id}") }));
    node.close().await;
    let (node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    client.done("thread.send", json!({ "thread": thread, "text": "And the folders" }));
    let turn = running_turn(&mut client, &thread, Some(&failed_turn));
    node.close().await;

    let mut client = restarted_and_kept(&mut hub, &thread, &turn);
    runs_its_own(&hub, &mut client, &node_id, &key, &thread, &tid, &turn, 7).await;
}

/// A turn its node began by itself (the record takes it up, and holds no
/// message handed for it) is cut by its engine; its carry-on, a turn of
/// its own, is handed to the node, which has not begun it when the hub
/// restarts. The start-up reconcile does not end the carry-on with the
/// cut turn's end; the node then begins it, and it ends as itself.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_carry_on_handed_and_not_begun_is_never_ended_by_a_restart() {
    let scratch = Scratch::new("reconcile-told-handed");
    let mut hub = HubProcess::start(&scratch.dir, &ENV);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let thread = client.created("thread.create", json!({ "title": "Watch the build", "harness": "a-harness" }));
    let tid = thread_id(&thread);

    // Its harness begins a turn of itself; the record takes it up.
    node.send(&NodeFrame::Entry(mark_piece(&tid, 1, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, &tid, 1)).await;
    let began = running_turn(&mut client, &thread, None);

    // Its engine goes down under it: the turn is cut, and its carry-on is
    // handed to the node as a turn of its own, which the node takes and
    // has not begun.
    node.send(&NodeFrame::Entry(text_piece(&tid, 2, 1, false, "Watching"))).await;
    let cut = TurnMark::Ended { outcome: TurnOutcome::Interrupted, error: Some("the engine exited".into()), how: Some(TurnEnd::Cut), grant: None, prompt_persisted: false, turn_id: None };
    node.send(&NodeFrame::Entry(mark_piece(&tid, 3, cut))).await;
    let carry_on = turn_for(&mut node, &tid).await;
    assert!(carry_on.message.text.contains("Continue where you left off"), "{:?}", carry_on.message.text);
    node.applied(&carry_on.id).await;
    let turn = running_turn(&mut client, &thread, Some(&began));
    node.close().await;

    let mut client = restarted_and_kept(&mut hub, &thread, &turn);

    // The node comes back and begins the carry-on it was handed: it ends
    // as that turn, with its own outcome.
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    shown_writing(&mut node, &tid, 4, ended(TurnOutcome::Completed)).await;
    let row = not_running(&mut client, &thread);
    assert_eq!((&row["last_turn"]["how"], &row["last_turn"]["turn"]), (&json!("completed"), &turn), "{row}");
    node.close().await;
}

/// The carry-on the hub hands after its engine cut `thread`'s turn: told
/// it was cut short (the recovery prompt). Any other turn frame (one sent again as the node came
/// back) is passed over.
async fn carry_on_for(node: &mut StandIn, thread: &ThreadId) -> StartTurn {
    node.until("the carry-on", |frame| match frame {
        HubFrame::StartTurn(turn) if &turn.thread == thread && turn.message.text.contains("Continue where you left off") => Some(turn.clone()),
        _ => None,
    })
    .await
}

/// #5588 P2-1: the hub tells a turn's end while its node has written a
/// later one already: a turn it began by itself, which stopped at once at
/// a limit. Only the end being told is accounted for, so that turn, held
/// at its limit, is held again by a hub restarted meanwhile: it runs again,
/// as the same turn, told to carry on after the limit, and ends as itself.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_turn_held_at_a_limit_as_an_earlier_end_was_told_is_held_again_after_a_restart() {
    let scratch = Scratch::new("reconcile-told-held");
    let pause = scratch.dir.join("pause-turn-end");
    let pause_path = pause.to_string_lossy().into_owned();
    let mut env = ENV.to_vec();
    // Held long enough to restart within its wait, and no longer.
    env.extend([("PILL_HUB_RETRY_MS", "6000"), ("PILL_HUB_RETRY_LEAST_MS", "6000"), ("PILL_HUB_RETRY_TEXT", RETRY_TEXT), ("PILL_HUB_TEST_PAUSE_TURN_END", pause_path.as_str())]);
    let mut hub = HubProcess::start(&scratch.dir, &env);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let thread = client.created("thread.create", json!({ "title": "Count the files", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    let limit = || TurnMark::Ended { outcome: TurnOutcome::Failed, error: Some(LIMIT.into()), how: Some(TurnEnd::Failed), grant: None, prompt_persisted: false, turn_id: None };

    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = turn_for(&mut node, &tid).await;
    node.applied(&first.id).await;
    let first_turn = running_turn(&mut client, &thread, None);
    // The first turn ends; the hub stops right before it tells that end.
    // Meanwhile its node begins a turn by itself, which stops at once at a
    // limit: both are written before the first end is told.
    std::fs::write(&pause, b"").unwrap();
    shown_writing(&mut node, &tid, 1, ended(TurnOutcome::Completed)).await;
    shown_writing(&mut node, &tid, 4, limit()).await;
    std::fs::remove_file(&pause).unwrap();
    let over_first = over(&mut client, &thread, &first_turn);
    assert_eq!(over_first["last_turn"]["how"], "completed", "{over_first}");
    // The turn its node began is the record's, held at its limit.
    let held = running_turn(&mut client, &thread, Some(&first_turn));
    tokio::time::sleep(Duration::from_millis(500)).await;
    node.close().await;

    let mut client = restarted_and_kept(&mut hub, &thread, &held);
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let again = turn_for(&mut node, &tid).await;
    assert!(again.message.text.contains(RETRY_TEXT), "held again, and run again after its limit: {:?}", again.message.text);
    let (row, _) = client.thread(&thread);
    assert_eq!((&row["state"], &row["turn"]), (&json!("running"), &held), "the same turn runs again: {row}");
    node.applied(&again.id).await;
    shown_writing(&mut node, &tid, 7, ended(TurnOutcome::Completed)).await;
    let row = not_running(&mut client, &thread);
    assert_eq!((&row["last_turn"]["how"], &row["last_turn"]["turn"]), (&json!("completed"), &held), "{row}");
    node.close().await;
}

/// #4294 N1: a reconcile (its node coming back) finds a turn handed to its
/// node and not begun there, and the end its node shows, an earlier
/// turn's, told already. It tells that end no more, so nothing of the
/// running turn is cleared: when its engine cuts it, the tags its message
/// carried go into its carry-on.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_turn_handed_and_not_begun_keeps_its_tags_through_a_reconcile() {
    let scratch = Scratch::new("reconcile-told-tags");
    let hub = HubProcess::start(&scratch.dir, &ENV);
    let mut client = hub.client();
    client.harness("a-harness");
    client.done("model.add", json!({ "name": "Opus", "names": { "harnesses": [{ "harness": "a-harness", "name": "opus" }] } }));
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let thread = client.created("thread.create", json!({ "title": "Count things", "harness": "a-harness" }));
    let tid = thread_id(&thread);

    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = turn_for(&mut node, &tid).await;
    node.applied(&first.id).await;
    let first_turn = running_turn(&mut client, &thread, None);
    shown_writing(&mut node, &tid, 1, ended(TurnOutcome::Completed)).await;
    over(&mut client, &thread, &first_turn);

    // The next message tags a model; its turn is handed and not begun.
    client.done("thread.send", json!({ "thread": thread, "text": "Have @Opus count the folders", "mentions": [{ "kind": "model", "model": "Opus" }] }));
    let second = turn_for(&mut node, &tid).await;
    assert!(matches!(second.message.mentions.as_slice(), [TurnMention::Model { .. }]), "{:?}", second.message.mentions);
    node.applied(&second.id).await;
    let turn = running_turn(&mut client, &thread, Some(&first_turn));

    // Its node comes back before it counts as away: the hub reconciles
    // every thread on it. The turn runs on.
    node.close().await;
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    tokio::time::sleep(Duration::from_millis(1_000)).await;
    let (row, _) = client.thread(&thread);
    assert_eq!((&row["state"], &row["turn"]), (&json!("running"), &turn), "{row}");

    // Its node begins it and its engine cuts it: the carry-on carries the
    // tags its message did.
    let cut = TurnMark::Ended { outcome: TurnOutcome::Interrupted, error: Some("the engine exited".into()), how: Some(TurnEnd::Cut), grant: None, prompt_persisted: false, turn_id: None };
    shown_writing(&mut node, &tid, 4, cut).await;
    let carry_on = carry_on_for(&mut node, &tid).await;
    assert_eq!(carry_on.message.mentions, second.message.mentions, "the turn's tags, kept through the reconcile");
    node.close().await;
}
