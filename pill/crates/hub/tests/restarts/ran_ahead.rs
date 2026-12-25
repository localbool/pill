//! A turn a node begins by itself while its place is full is never stopped
//! for want of room (B46). The record lets it in over room
//! (`hub.turn_begun`) and counts it, so it is a turn like any other. These
//! tests use a stand-in node at a place that runs one turn at a time:
//!
//! - the thread runs at once, and no `interrupt:<thread>:unadmitted:<seq>`
//!   is sent and no other turn started; what comes after waits until the
//!   place runs fewer than its one at once, not merely one again;
//! - one already waiting in the queue for room is let in from its wait, and
//!   the message it waited with runs once, after, when there is room;
//! - its end is the record's turn's end, and leaves nothing waiting;
//! - its progress is kept, a member steers it, a stop stops it,
//!   and what it asks is put to a person;
//! - asked again for the same start (its node comes back), nothing is
//!   stopped;
//! - its node away past its grace, it ends with the node's other running
//!   turns, and the member's message runs once a node is back;
//! - only room is gone over: a paused node, hub or project, a model that is
//!   not up, an ask of its own that blocks it, or a refusal stops it as
//!   before.
//!
//! Run with `cargo test -p pill-hub --test restarts ran_ahead::`.

use crate::common;

use std::time::Duration;

use common::*;
use pill_proto::transcript::{EntryBody, MessageFrom};
use pill_proto::wire::{AskDetail, AskKind, AskQuestion, AskState, EntryFrame, HubFrame, NodeFrame, StartTurn, TurnOutcome};
use pill_proto::{AskId, IdGen, ThreadId};
use serde_json::{json, Value};

const WITHIN: Duration = Duration::from_secs(20);
/// How long the hub is watched for a frame it must not send.
const QUIET: Duration = Duration::from_millis(1_500);

struct World {
    _scratch: Scratch,
    hub: HubProcess,
    client: Client,
    node: StandIn,
    node_id: String,
    key: String,
}

/// A hub with one place, the node's, that runs one turn at a time and
/// queues the rest.
async fn world(name: &str) -> World {
    world_with(name, &[]).await
}

async fn world_with(name: &str, more: &[(&str, &str)]) -> World {
    let scratch = Scratch::new(name);
    let mut env = vec![("PILL_HUB_GATHER_MS", "50"), ("PILL_HUB_NO_NODE_MS", "600000")];
    env.extend_from_slice(more);
    let hub = HubProcess::start(&scratch.dir, &env);
    let mut client = hub.client();
    client.harness("a-harness");
    client.done("place.add", json!({ "name": "the laptop", "where": "away", "at_once": 1, "when_full": { "then": "queue" } }));
    let (node_id, key) = hub.pair("the laptop");
    let (node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    World { _scratch: scratch, hub, client, node, node_id, key }
}

fn new_thread(client: &mut Client, title: &str) -> (String, ThreadId) {
    let thread = client.created("thread.create", json!({ "title": title, "harness": "a-harness" }));
    let id = thread_id(&thread);
    (thread, id)
}

/// The next turn the hub hands `thread`.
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

/// Reads what the hub sends for a while: it must neither stop `thread`'s
/// turn nor start another in it.
async fn leaves_alone(node: &mut StandIn, thread: &ThreadId) {
    let until = tokio::time::Instant::now() + QUIET;
    loop {
        let left = until.saturating_duration_since(tokio::time::Instant::now());
        if left.is_zero() {
            return;
        }
        let Ok(frame) = node.next(left).await else { return };
        match &frame {
            HubFrame::Interrupt(order) if &order.thread == thread => panic!("the turn was stopped: {}", order.id),
            HubFrame::StartTurn(turn) if &turn.thread == thread => panic!("another turn was started: {}", turn.id),
            HubFrame::CreateThread(create) => node.applied(&create.id).await,
            HubFrame::Settings(settings) => node.applied(&settings.id).await,
            HubFrame::Tools(tools) => node.applied(&tools.id).await,
            _ => {}
        }
    }
}

fn state_is(client: &mut Client, thread: &str, state: &str) -> Value {
    wait(&format!("thread {thread} {state}"), WITHIN, || {
        let (row, _) = client.thread(thread);
        (row["state"] == state).then_some(row)
    })
}

fn not_running(client: &mut Client, thread: &str) -> Value {
    wait(&format!("thread {thread} no longer running"), WITHIN, || {
        let (row, _) = client.thread(thread);
        (row["state"] != "running" && row["state"] != "queued").then_some(row)
    })
}

/// The thread's place in the queue, if it has one.
fn queued(client: &mut Client, thread: &str) -> Option<Value> {
    client.get("queue", json!({})).as_array().and_then(|entries| entries.iter().find(|entry| entry.to_string().contains(thread)).cloned())
}

fn said(thread: &ThreadId, seq: u64, from: MessageFrom, text: &str) -> EntryFrame {
    EntryFrame {
        thread: thread.clone(),
        seq,
        at: now_ms(),
        block: seq,
        open: false,
        entry: Some(EntryBody::Message { from, text: text.into(), mentions: Vec::new(), files: Vec::new(), via: None, in_app: false, via_from: None, sender_name: None, attached: None }),
        detail: None,
        turn: None,
        ask: None,
        retract: false,
    }
}

/// `busy` takes the place's one slot: its turn has begun and runs on.
async fn fill_the_place(w: &mut World, busy: &str, busy_id: &ThreadId) {
    w.client.done("thread.send", json!({ "thread": busy, "text": "Take a while" }));
    let turn = turn_for(&mut w.node, busy_id).await;
    w.node.applied(&turn.id).await;
    w.node.send(&NodeFrame::Entry(mark_piece(busy_id, 1, started()))).await;
    w.node.until("the start, acknowledged", |frame| acked(frame, busy_id, 1)).await;
    state_is(&mut w.client, busy, "running");
}

/// `busy`'s turn ends, and its slot is free.
async fn free_the_place(w: &mut World, busy_id: &ThreadId) {
    w.node.send(&NodeFrame::Entry(mark_piece(busy_id, 2, ended(TurnOutcome::Completed)))).await;
    w.node.until("the end, acknowledged", |frame| acked(frame, busy_id, 2)).await;
}

/// Reads what the hub sends until it stops `thread`'s turn: the stop's id.
async fn stopped(node: &mut StandIn, thread: &ThreadId) -> String {
    tokio::time::timeout(
        WITHIN,
        node.until("the turn, stopped", |frame| match frame {
            HubFrame::Interrupt(order) if &order.thread == thread => Some(order.id.clone()),
            _ => None,
        }),
    )
    .await
    .expect("a stop in time")
}

/// `thread`'s node begins a turn of itself, at `seq`.
async fn begins(w: &mut World, thread: &ThreadId, seq: u64) {
    w.node.send(&NodeFrame::Entry(mark_piece(thread, seq, started()))).await;
    w.node.until("the start, acknowledged", |frame| acked(frame, thread, seq)).await;
}

/// The place's queue, threads only, in order.
fn queue(client: &mut Client) -> Vec<Value> {
    client.get("queue", json!({})).as_array().cloned().unwrap_or_default()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_turn_a_node_began_with_no_room_runs_over_room_and_holds_back_what_comes_after() {
    let mut w = world("ran-ahead-over-room").await;
    let (busy, busy_id) = new_thread(&mut w.client, "Busy");
    let (woken, woken_id) = new_thread(&mut w.client, "Woken");
    let (later, later_id) = new_thread(&mut w.client, "Later");
    fill_the_place(&mut w, &busy, &busy_id).await;

    // The woken thread's harness begins a turn of itself (its own background
    // work is done): the place is full, and the record lets it in over room.
    // It runs, never waits in the queue, and is neither stopped nor sent
    // another turn.
    begins(&mut w, &woken_id, 1).await;
    state_is(&mut w.client, &woken, "running");
    assert!(queued(&mut w.client, &woken).is_none(), "it never waits in the queue");
    leaves_alone(&mut w.node, &woken_id).await;
    state_is(&mut w.client, &woken, "running");

    // Counted: a member's message for another thread waits.
    w.client.done("thread.send", json!({ "thread": later, "text": "When there is room" }));
    wait("Later in the queue", WITHIN, || queued(&mut w.client, &later));
    // Busy ends: the place runs one, its limit still, so Later waits on.
    free_the_place(&mut w, &busy_id).await;
    not_running(&mut w.client, &busy);
    leaves_alone(&mut w.node, &later_id).await;
    state_is(&mut w.client, &later, "queued");

    // Its progress is kept as any running turn's.
    w.node.send(&NodeFrame::Entry(text_piece(&woken_id, 2, 2, false, "Done with the build"))).await;
    w.node.until("the piece, acknowledged", |frame| acked(frame, &woken_id, 2)).await;
    wait("its progress kept", WITHIN, || {
        let (row, _) = w.client.thread(&woken);
        row["last_line"].as_str().is_some_and(|line| line.contains("Done with the build")).then_some(())
    });

    // Its end is the record's turn's end, and frees the place: Later goes.
    w.node.send(&NodeFrame::Entry(mark_piece(&woken_id, 3, ended(TurnOutcome::Completed)))).await;
    w.node.until("the end, acknowledged", |frame| acked(frame, &woken_id, 3)).await;
    let row = not_running(&mut w.client, &woken);
    assert_eq!(row["last_turn"]["how"], "completed", "{row}");
    let turn = turn_for(&mut w.node, &later_id).await;
    assert_eq!(turn.message.text, "When there is room");
    assert!(queued(&mut w.client, &woken).is_none(), "nothing of it waits");
    w.node.close().await;
}

/// The B46 case itself: the thread already waits in the queue for room (a
/// member's message for it) when its node begins a turn of itself. It is
/// let in from its wait and runs, neither stopped nor handed the message;
/// once it ends, the message waits while the place is at its limit, and
/// runs once, when Busy's end frees the room.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_thread_waiting_for_room_whose_node_begins_a_turn_runs_it_and_its_message_after() {
    let mut w = world("ran-ahead-queued").await;
    let (busy, busy_id) = new_thread(&mut w.client, "Busy");
    let (woken, woken_id) = new_thread(&mut w.client, "Woken");
    fill_the_place(&mut w, &busy, &busy_id).await;
    w.client.done("thread.send", json!({ "thread": woken, "text": "Once you have room" }));
    wait("Woken in the queue", WITHIN, || queued(&mut w.client, &woken));
    state_is(&mut w.client, &woken, "queued");

    begins(&mut w, &woken_id, 1).await;
    state_is(&mut w.client, &woken, "running");
    assert!(queued(&mut w.client, &woken).is_none(), "let in from its wait");
    leaves_alone(&mut w.node, &woken_id).await;
    state_is(&mut w.client, &woken, "running");

    // Its own turn ends: the member's message is still to run, and waits,
    // the place at its limit with Busy.
    w.node.send(&NodeFrame::Entry(mark_piece(&woken_id, 2, ended(TurnOutcome::Completed)))).await;
    w.node.until("the end, acknowledged", |frame| acked(frame, &woken_id, 2)).await;
    leaves_alone(&mut w.node, &woken_id).await;
    wait("Woken waits again for room", WITHIN, || queued(&mut w.client, &woken));
    let (row, _) = w.client.thread(&woken);
    assert_eq!(row["last_turn"]["how"], "completed", "{row}");

    // Busy ends: the message is handed exactly once.
    free_the_place(&mut w, &busy_id).await;
    let turn = turn_for(&mut w.node, &woken_id).await;
    assert_eq!(turn.message.text, "Once you have room");
    w.node.applied(&turn.id).await;
    w.node.send(&NodeFrame::Entry(mark_piece(&woken_id, 3, started()))).await;
    w.node.until("the start, acknowledged", |frame| acked(frame, &woken_id, 3)).await;
    state_is(&mut w.client, &woken, "running");
    leaves_alone(&mut w.node, &woken_id).await;
    w.node.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_members_message_begins_a_turn_over_room_and_a_member_steers_one() {
    let mut w = world("ran-ahead-member").await;
    let (busy, busy_id) = new_thread(&mut w.client, "Busy");
    let (talk, talk_id) = new_thread(&mut w.client, "Talk");
    let (woken, woken_id) = new_thread(&mut w.client, "Woken");

    // A first turn in Talk, while there is room, says who the member is.
    w.client.done("thread.send", json!({ "thread": talk, "text": "Hello" }));
    let first = turn_for(&mut w.node, &talk_id).await;
    let member = first.message.from.clone();
    assert!(matches!(member, MessageFrom::Member { .. }), "{member:?}");
    w.node.applied(&first.id).await;
    w.node.send(&NodeFrame::Entry(said(&talk_id, 1, member.clone(), "Hello"))).await;
    w.node.send(&NodeFrame::Entry(mark_piece(&talk_id, 2, started()))).await;
    w.node.send(&NodeFrame::Entry(mark_piece(&talk_id, 3, ended(TurnOutcome::Completed)))).await;
    w.node.until("the end, acknowledged", |frame| acked(frame, &talk_id, 3)).await;
    not_running(&mut w.client, &talk);

    fill_the_place(&mut w, &busy, &busy_id).await;

    // The member's message reached Talk's node as its turn ended, and began
    // the next one there (the owner's message right after a turn): let in
    // over room, it runs on.
    w.node.send(&NodeFrame::Entry(said(&talk_id, 4, member.clone(), "One more thing"))).await;
    begins(&mut w, &talk_id, 5).await;
    state_is(&mut w.client, &talk, "running");
    leaves_alone(&mut w.node, &talk_id).await;

    // Woken's harness begins a turn of itself, let in over room too; the
    // member steers that turn, as any running one.
    begins(&mut w, &woken_id, 1).await;
    state_is(&mut w.client, &woken, "running");
    w.client.done("thread.steer", json!({ "thread": woken, "text": "Check the deploy too" }));
    let steer = tokio::time::timeout(
        WITHIN,
        w.node.until("the steer", |frame| match frame {
            HubFrame::Steer(steer) if steer.thread == woken_id => Some(steer.message.text.clone()),
            HubFrame::Interrupt(order) if order.thread == woken_id => panic!("the turn was stopped: {}", order.id),
            _ => None,
        }),
    )
    .await
    .expect("a steer in time");
    assert_eq!(steer, "Check the deploy too");
    assert!(queue(&mut w.client).is_empty(), "nothing waits: {:?}", queue(&mut w.client));
    w.node.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn asked_again_when_its_node_comes_back_a_turn_let_in_over_room_is_not_stopped() {
    let mut w = world("ran-ahead-again").await;
    let (busy, busy_id) = new_thread(&mut w.client, "Busy");
    let (woken, woken_id) = new_thread(&mut w.client, "Woken");
    fill_the_place(&mut w, &busy, &busy_id).await;
    begins(&mut w, &woken_id, 1).await;
    state_is(&mut w.client, &woken, "running");

    // Its node goes and comes back, both turns still live there: nothing is
    // stopped, and both still run.
    let World { node, hub, node_id, key, .. } = &mut w;
    let old = std::mem::replace(node, StandIn::welcomed_live(&hub.address(), node_id, key, &[busy_id.clone(), woken_id.clone()]).await.0);
    old.close().await;
    leaves_alone(&mut w.node, &woken_id).await;
    state_is(&mut w.client, &woken, "running");
    state_is(&mut w.client, &busy, "running");
    w.node.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_stop_stops_a_turn_let_in_over_room_and_room_later_starts_nothing_in_it() {
    let mut w = world("ran-ahead-stop").await;
    let (busy, busy_id) = new_thread(&mut w.client, "Busy");
    let (woken, woken_id) = new_thread(&mut w.client, "Woken");
    fill_the_place(&mut w, &busy, &busy_id).await;
    begins(&mut w, &woken_id, 1).await;
    state_is(&mut w.client, &woken, "running");

    w.client.done("thread.interrupt", json!({ "thread": woken }));
    let id = stopped(&mut w.node, &woken_id).await;
    assert!(!id.contains(":unadmitted:"), "a stop, as of any running turn: {id}");
    w.node.send(&NodeFrame::Entry(mark_piece(&woken_id, 2, ended(TurnOutcome::Interrupted)))).await;
    w.node.until("the end, acknowledged", |frame| acked(frame, &woken_id, 2)).await;
    not_running(&mut w.client, &woken);
    free_the_place(&mut w, &busy_id).await;
    not_running(&mut w.client, &busy);
    leaves_alone(&mut w.node, &woken_id).await;
    not_running(&mut w.client, &woken);
    w.node.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_node_away_for_good_ends_a_turn_let_in_over_room_and_its_message_runs_once_a_node_is_back() {
    let mut w = world_with("ran-ahead-away", &[("PILL_HUB_NODE_AWAY_MS", "2000")]).await;
    let (busy, busy_id) = new_thread(&mut w.client, "Busy");
    let (woken, woken_id) = new_thread(&mut w.client, "Woken");
    fill_the_place(&mut w, &busy, &busy_id).await;
    begins(&mut w, &woken_id, 1).await;
    state_is(&mut w.client, &woken, "running");

    // Its laptop sleeps past the hub's grace: both turns are ended, as any
    // running turn of an away node is. A member's message waits meanwhile.
    let World { _scratch, hub, mut client, node, node_id, key } = w;
    node.close().await;
    wait("the node, away", WITHIN, || (client.get("nodes", json!({}))["nodes"][0]["connected"] == false).then_some(()));
    not_running(&mut client, &busy);
    not_running(&mut client, &woken);
    let (_, hub_side) = client.thread(&woken);
    assert_eq!(hub_side["turn_open"], false, "closed with its node's other turns: {hub_side}");
    client.done("thread.send", json!({ "thread": woken, "text": "Check the logs" }));

    // The node comes back without either turn: the member's message is sent
    // as Woken's turn, and that turn runs to its end.
    let (mut node, _) = StandIn::welcomed_live(&hub.address(), &node_id, &key, &[]).await;
    let turn = turn_for(&mut node, &woken_id).await;
    assert_eq!(turn.message.text, "Check the logs");
    node.applied(&turn.id).await;
    node.send(&NodeFrame::Entry(mark_piece(&woken_id, 2, started()))).await;
    node.send(&NodeFrame::Entry(mark_piece(&woken_id, 3, ended(TurnOutcome::Completed)))).await;
    node.until("the end, acknowledged", |frame| acked(frame, &woken_id, 3)).await;
    let row = not_running(&mut client, &woken);
    assert_eq!(row["last_turn"]["how"], "completed", "{row}");
    node.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_node_paused_or_a_model_not_up_is_no_lack_of_room_and_the_turn_is_stopped() {
    let mut w = world("ran-ahead-not-room").await;
    // A model no account serves is off: a thread that chose it waits for it.
    w.client.done("model.add", json!({ "name": "an-off-model" }));
    let off = w.client.created("thread.create", json!({ "title": "Off model", "harness": "a-harness", "model": "an-off-model" }));
    let off_id = thread_id(&off);
    begins(&mut w, &off_id, 1).await;
    let id = stopped(&mut w.node, &off_id).await;
    assert!(id.contains(":unadmitted:"), "{id}");

    // A paused node takes no work: that is no lack of room.
    let (woken, woken_id) = new_thread(&mut w.client, "Woken");
    let node_id = w.node_id.clone();
    w.client.done("node.pause", json!({ "node": node_id }));
    begins(&mut w, &woken_id, 1).await;
    let id = stopped(&mut w.node, &woken_id).await;
    assert!(id.contains(":unadmitted:"), "{id}");
    let _ = woken;
    w.node.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_paused_hub_or_project_stops_a_turn_its_node_begins() {
    let mut w = world("ran-ahead-paused").await;
    let project = w.client.created("project.create", json!({ "name": "Paused work" }));
    let held = w.client.created("thread.create", json!({ "title": "In a paused project", "project": project, "harness": "a-harness" }));
    let held_id = thread_id(&held);
    w.client.done("project.pause", json!({ "project": project, "reason": "Holiday" }));
    begins(&mut w, &held_id, 1).await;
    let id = stopped(&mut w.node, &held_id).await;
    assert!(id.contains(":unadmitted:"), "{id}");

    let (_, loose_id) = new_thread(&mut w.client, "Outside any project");
    w.client.done("workspace.pause_hub", json!({}));
    begins(&mut w, &loose_id, 1).await;
    let id = stopped(&mut w.node, &loose_id).await;
    assert!(id.contains(":unadmitted:"), "{id}");
    w.node.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_ask_that_blocks_it_or_a_refusal_stops_a_turn_its_node_begins() {
    let mut w = world("ran-ahead-blocked").await;
    // Its own ask blocks it: it takes no turn until the ask is answered.
    let (blocked, blocked_id) = new_thread(&mut w.client, "Blocked");
    w.client.done(
        "ask.raise",
        json!({
            "thread": blocked,
            "title": "Which one?",
            "blocking": true,
            "parts": [{ "id": "which", "kind": "choice", "question": "Which one?", "required": true,
                "options": [{ "id": "a", "label": "This", "consequence": "This." }, { "id": "b", "label": "That", "consequence": "That." }] }]
        }),
    );
    begins(&mut w, &blocked_id, 1).await;
    let id = stopped(&mut w.node, &blocked_id).await;
    assert!(id.contains(":unadmitted:"), "{id}");

    // One that waits in the queue for a resource is refused a turn.
    let (_, holder_id) = new_thread(&mut w.client, "Holds the lab");
    let (waiter, waiter_id) = new_thread(&mut w.client, "Waits for the lab");
    let lab = w.client.created("resource.add", json!({ "name": "The lab", "at_once": 1 }));
    w.client.done("resource.take", json!({ "resource": lab, "by": { "kind": "thread", "thread": holder_id } }));
    w.client.done("resource.take", json!({ "resource": lab, "by": { "kind": "thread", "thread": waiter } }));
    begins(&mut w, &waiter_id, 1).await;
    let id = stopped(&mut w.node, &waiter_id).await;
    assert!(id.contains(":unadmitted:"), "{id}");
    w.node.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn what_a_turn_let_in_over_room_asks_is_put_to_a_person() {
    let mut w = world("ran-ahead-asks").await;
    let (busy, busy_id) = new_thread(&mut w.client, "Busy");
    let (woken, woken_id) = new_thread(&mut w.client, "Woken");
    fill_the_place(&mut w, &busy, &busy_id).await;
    begins(&mut w, &woken_id, 1).await;
    state_is(&mut w.client, &woken, "running");

    let ask: AskId = IdGen::new().id(now_ms());
    let question = AskQuestion { id: "q".into(), header: "Approve command".into(), text: "It wants to run `make`. Allow it?".into(), options: vec!["Yes".into(), "No".into()], ..AskQuestion::default() };
    let detail = AskDetail { kind: AskKind::Approve, state: AskState::Open, questions: vec![question], answers: Vec::new() };
    let piece = EntryFrame { open: true, entry: Some(EntryBody::Ask { ask: ask.clone() }), ask: Some(detail), ..text_piece(&woken_id, 2, 2, false, "") };
    w.node.send(&NodeFrame::Entry(piece)).await;
    w.node.until("the ask, acknowledged", |frame| acked(frame, &woken_id, 2)).await;
    let held = w.client.open_ask(&woken, &[]);
    assert_eq!(held["id"], ask.as_str(), "{held}");
    // Nobody refused it unseen.
    let until = tokio::time::Instant::now() + QUIET;
    while let Ok(frame) = w.node.next(until.saturating_duration_since(tokio::time::Instant::now())).await {
        assert!(!matches!(&frame, HubFrame::Answer(order) if order.ask == ask), "{frame:?}");
    }
    w.node.close().await;
}
