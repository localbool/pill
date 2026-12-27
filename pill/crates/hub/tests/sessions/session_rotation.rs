//! A thread's harness session rotated in place (`thread.rotate`), through the
//! runner: on a node that rotates sessions (`session_rotation`), the turn
//! after the rotation is handed `fresh_session`, opened whole, with a
//! continuity brief (the handoff note, the last messages, where history is)
//! apart from its message's context. The record starts the next session only
//! once the node says it rotated (`Applied::rotated`): refused, failed or run
//! on the old session, the rotation stays pending and the next turn is fresh
//! again. Asked mid-turn, the turn running goes on untouched and the next one
//! is the fresh one. A node without the feature is never sent either.
//!
//! Run with `cargo test -p pill-hub --test sessions session_rotation::`.

use crate::common;

use std::time::Duration;

use common::*;
use pill_proto::transcript::EntryBody;
use pill_proto::wire::{Applied, ContextFrame, EntryFrame, HubFrame, NodeFrame, StartTurn, TurnOutcome, CROSS_HARNESS_HANDOFF_FEATURE, DRAINING_SLOTS_FEATURE, SESSION_ROTATION_FEATURE, THREAD_ENTRY_FEATURE};
use pill_proto::ThreadId;
use serde_json::{json, Value};

const QUICK: Duration = Duration::from_secs(30);

async fn turn_of(node: &mut StandIn, thread: &ThreadId) -> StartTurn {
    tokio::time::timeout(
        QUICK,
        node.until("a turn", |frame| match frame {
            HubFrame::StartTurn(turn) if &turn.thread == thread => Some(turn.clone()),
            _ => None,
        }),
    )
    .await
    .expect("a turn in time")
}

/// The next turn the hub sends for `thread` within `within`, or none: other
/// frames are read past (and those that ask are answered as done). A steer
/// into `thread` meanwhile comes to no turn: the stand-in runs none in it
/// while it waits for the next, so it is handed back, and the hub puts it in
/// a turn of its own. A node does so with the hub's own steers and those
/// marked `only_running` that missed their turn, and with any other it has
/// no token to begin a turn with, unless others wait there already (it is
/// then kept behind them); it drops an ephemeral one. The stand-in hands
/// back every steer.
async fn turn_within(node: &mut StandIn, thread: &ThreadId, within: Duration) -> Option<StartTurn> {
    let deadline = tokio::time::Instant::now() + within;
    loop {
        let left = deadline.saturating_duration_since(tokio::time::Instant::now());
        let frame = node.next(left).await.ok()?;
        let id = match &frame {
            HubFrame::StartTurn(turn) if &turn.thread == thread => return Some(turn.clone()),
            HubFrame::Steer(steer) if &steer.thread == thread => {
                let missed = Applied { id: steer.id.clone(), ok: false, error: Some("no turn runs in it".into()), stopped: false, rotated: false };
                node.send(&NodeFrame::Applied(missed)).await;
                None
            }
            HubFrame::CreateThread(create) => Some(create.id.clone()),
            HubFrame::Settings(settings) => Some(settings.id.clone()),
            HubFrame::Tools(tools) => Some(tools.id.clone()),
            _ => None,
        };
        if let Some(id) = id {
            node.applied(&id).await;
        }
    }
}

/// The node's answer to a frame: done or not, and whether it rotated.
async fn answer(node: &mut StandIn, id: &str, ok: bool, rotated: bool) {
    let error = (!ok).then(|| "the harness is not on this node".to_owned());
    node.send(&NodeFrame::Applied(Applied { id: id.to_owned(), ok, error, stopped: false, rotated })).await;
}

/// Runs a turn's start on the stand-in, saying whether it rotated, and waits
/// for the hub to have it.
async fn begun(node: &mut StandIn, thread: &ThreadId, turn: &StartTurn, seq: u64, rotated: bool) {
    answer(node, &turn.id, true, rotated).await;
    node.send(&NodeFrame::Entry(mark_piece(thread, seq, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, thread, seq)).await;
}

/// The agent's reply, as the node says it.
fn reply(thread: &ThreadId, seq: u64, text: &str) -> EntryFrame {
    EntryFrame { thread: thread.clone(), seq, at: now_ms(), block: seq, open: false, entry: Some(EntryBody::Text { text: text.into() }), detail: None, turn: None, ask: None, retract: false }
}

async fn ended_at(node: &mut StandIn, thread: &ThreadId, seq: u64) {
    node.send(&NodeFrame::Entry(mark_piece(thread, seq, ended(TurnOutcome::Completed)))).await;
    node.until("the end, acknowledged", |frame| acked(frame, thread, seq)).await;
}

fn context(turn: &StartTurn) -> String {
    turn.message.context.clone().unwrap_or_default()
}

fn brief(turn: &StartTurn) -> String {
    turn.rotation_brief.clone().unwrap_or_default()
}

fn generation(row: &Value) -> u64 {
    row["session_generation"].as_u64().unwrap_or(0)
}

/// A hub, a client, and a stand-in node that says `features`.
async fn world(name: &str, features: &[&str]) -> (Scratch, HubProcess, Client, StandIn) {
    let scratch = Scratch::new(name);
    let hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, node_key) = hub.pair("the laptop");
    let node = match StandIn::hello_full(&hub.address(), &node_id, &node_key, None, false, features).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    };
    (scratch, hub, client, node)
}

/// A thread with one turn run and its reply, then rotated by the member
/// with a handoff.
async fn rotated_thread(client: &mut Client, node: &mut StandIn) -> (String, ThreadId) {
    let thread = client.created("thread.create", json!({ "title": "The assistant", "harness": "a-harness" }));
    let id: ThreadId = thread.parse().unwrap();
    client.done("thread.send", json!({ "thread": thread, "text": "Start the invoice export" }));
    let first = turn_of(node, &id).await;
    assert!(!first.fresh_session && first.rotation_brief.is_none());
    begun(node, &id, &first, 1, false).await;
    node.send(&NodeFrame::Entry(reply(&id, 2, "The invoice export is half done."))).await;
    ended_at(node, &id, 3).await;
    client.at_rest(&thread, 1, SOON);
    let (row, _) = client.thread(&thread);
    assert!(row["session_started_at"].as_i64().is_some(), "its session's clock started: {row}");
    client.done("thread.rotate", json!({ "thread": thread, "handoff": "Export half done; reply to Sam by 5pm." }));
    let (row, _) = client.thread(&thread);
    assert_eq!(row["rotation_pending"]["by"], "member", "{row}");
    (thread, id)
}

const FEATURES: &[&str] = &["durable_steer", SESSION_ROTATION_FEATURE];

/// (c) The node says it rotated: only then is the fresh session noted as
/// started (pending cleared, the next generation); the turn after is no
/// longer fresh; one asked mid-turn waits for the next turn.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_rotated_thread_starts_its_next_turn_fresh_with_a_brief_and_a_mid_turn_ask_waits() {
    let (_scratch, hub, mut client, mut node) = world("session-rotation", FEATURES).await;
    let (thread, id) = rotated_thread(&mut client, &mut node).await;

    // Its next turn asks for a fresh session, opened whole, told the brief
    // apart from the message's context.
    client.done("thread.send", json!({ "thread": thread, "text": "Where were we?" }));
    let second = turn_of(&mut node, &id).await;
    assert!(second.fresh_session, "the rotated turn starts a fresh session");
    assert!(second.opening.is_some(), "a fresh session is opened whole");
    let told = brief(&second);
    for said in [
        "[Continuity brief from pill.dev]",
        "session #1 -> #2",
        "Handoff from your previous session:\nExport half done; reply to Sam by 5pm.",
        "You: The invoice export is half done.",
        "`recall_search`",
    ] {
        assert!(told.contains(said), "{said}: {told}");
    }
    assert!(told.len() <= 5 * 1024);
    assert!(!context(&second).contains("Continuity brief"), "the brief is never in the context: the node adds it once it rotated");
    assert_eq!(second.message.text, "Where were we?", "the message's own words are untouched");
    // Sent, not yet answered: nothing noted as started.
    let (row, _) = client.thread(&thread);
    assert_eq!(generation(&row), 0, "{row}");
    assert!(row.get("rotation_pending").is_some(), "{row}");

    begun(&mut node, &id, &second, 4, true).await;
    let row = wait("the fresh session, noted", QUICK, || {
        let (row, _) = client.thread(&thread);
        (generation(&row) == 1).then_some(row)
    });
    assert!(row.get("rotation_pending").is_none(), "{row}");
    ended_at(&mut node, &id, 5).await;
    client.at_rest(&thread, 4, SOON);

    // The turn after is no longer fresh, and told no brief.
    client.done("thread.send", json!({ "thread": thread, "text": "Carry on" }));
    let third = turn_of(&mut node, &id).await;
    assert!(!third.fresh_session && third.rotation_brief.is_none());
    assert!(!context(&third).contains("Continuity brief"));
    begun(&mut node, &id, &third, 6, false).await;

    // Asked mid-turn, by the thread itself: the turn runs on.
    let mut agent = Client::connect(&hub.socket(), json!({ "kind": "thread", "token": third.token }));
    agent.done("thread.rotate", json!({ "handoff": "Sam answered; send the PDF next." }));
    let (row, hub_side) = client.thread(&thread);
    assert_eq!(row["state"], "running", "never cut short: {row}");
    assert_eq!(hub_side["turn_open"], true);
    assert_eq!(row["rotation_pending"]["by"], "agent", "{row}");
    ended_at(&mut node, &id, 7).await;
    client.at_rest(&thread, 6, SOON);

    // The turn after it is the fresh one.
    client.done("thread.send", json!({ "thread": thread, "text": "Next" }));
    let fourth = turn_of(&mut node, &id).await;
    assert!(fourth.fresh_session);
    let told = brief(&fourth);
    assert!(told.contains("session #2 -> #3") && told.contains("Sam answered; send the PDF next."), "{told}");
    begun(&mut node, &id, &fourth, 8, true).await;
    wait("the third session, noted", QUICK, || (generation(&client.thread(&thread).0) == 2).then_some(()));
}

/// (a) A fresh turn the node refused (it never began): the rotation stays
/// pending, and the turn that runs the message after is fresh again, with
/// the brief and the whole opening.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_refused_fresh_turn_keeps_the_rotation_pending_and_the_retry_is_fresh_and_whole() {
    let (_scratch, _hub, mut client, mut node) = world("session-rotation-refused", FEATURES).await;
    let (thread, id) = rotated_thread(&mut client, &mut node).await;

    client.done("thread.send", json!({ "thread": thread, "text": "Where were we?" }));
    let refused = turn_of(&mut node, &id).await;
    assert!(refused.fresh_session && refused.rotation_brief.is_some() && refused.opening.is_some());
    answer(&mut node, &refused.id, false, false).await;
    let row = wait("the refused turn, ended", QUICK, || {
        let (row, _) = client.thread(&thread);
        (row["last_turn"]["how"] == "failed" && row["state"] != "running").then_some(row)
    });
    assert!(row.get("rotation_pending").is_some(), "still pending: {row}");
    assert_eq!(generation(&row), 0, "{row}");

    // Something new for it: the refused message runs again, fresh, told the
    // brief, opened whole.
    client.done("thread.send", json!({ "thread": thread, "text": "Still there?" }));
    let again = turn_of(&mut node, &id).await;
    assert_eq!(again.message.text, "Where were we?", "the refused message runs first");
    assert!(again.fresh_session, "still fresh");
    assert!(again.opening.is_some(), "opened whole again: the refused turn's opening was never taken");
    assert!(brief(&again).contains("Handoff from your previous session:\nExport half done; reply to Sam by 5pm."), "{}", brief(&again));
    begun(&mut node, &id, &again, 4, true).await;
    wait("the fresh session, noted", QUICK, || (generation(&client.thread(&thread).0) == 1).then_some(()));
}

/// (b) The node ran the turn on the old session (its harness held live
/// work): the rotation stays pending, no generation is spent, and the next
/// turn asks for it again.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_turn_run_on_the_old_session_keeps_the_rotation_pending() {
    let (_scratch, _hub, mut client, mut node) = world("session-rotation-busy", FEATURES).await;
    let (thread, id) = rotated_thread(&mut client, &mut node).await;

    client.done("thread.send", json!({ "thread": thread, "text": "Where were we?" }));
    let second = turn_of(&mut node, &id).await;
    assert!(second.fresh_session);
    begun(&mut node, &id, &second, 4, false).await;
    // Taken: its message left the queue. Nothing noted as started.
    let row = wait("the message, taken", QUICK, || {
        let (row, _) = client.thread(&thread);
        row["queued"].as_array().is_none_or(Vec::is_empty).then_some(row)
    });
    assert!(row.get("rotation_pending").is_some(), "still pending: {row}");
    assert_eq!(generation(&row), 0, "{row}");
    ended_at(&mut node, &id, 5).await;
    client.at_rest(&thread, 4, SOON);
    let (row, _) = client.thread(&thread);
    assert!(row.get("rotation_pending").is_some() && generation(&row) == 0, "{row}");

    // The next turn asks again, and this time the node rotates.
    client.done("thread.send", json!({ "thread": thread, "text": "Carry on" }));
    let third = turn_of(&mut node, &id).await;
    assert!(third.fresh_session && brief(&third).contains("session #1 -> #2"), "{}", brief(&third));
    begun(&mut node, &id, &third, 6, true).await;
    wait("the fresh session, noted", QUICK, || (generation(&client.thread(&thread).0) == 1).then_some(()));
}

/// P2-2: a node that does not say `session_rotation` is never sent a fresh
/// session or a brief, and the rotation stays pending for a node that does.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_node_without_session_rotation_is_never_sent_a_fresh_session() {
    let (_scratch, _hub, mut client, mut node) = world("session-rotation-old-node", &["durable_steer"]).await;
    let (thread, id) = rotated_thread(&mut client, &mut node).await;

    client.done("thread.send", json!({ "thread": thread, "text": "Where were we?" }));
    let second = turn_of(&mut node, &id).await;
    assert!(!second.fresh_session, "never asked of an older node");
    assert!(second.rotation_brief.is_none());
    assert!(!context(&second).contains("Continuity brief"));
    // Even were it to say so, an older node's answer reads as not rotated.
    begun(&mut node, &id, &second, 4, false).await;
    ended_at(&mut node, &id, 5).await;
    client.at_rest(&thread, 4, SOON);
    let (row, _) = client.thread(&thread);
    assert!(row.get("rotation_pending").is_some(), "still pending: {row}");
    assert_eq!(generation(&row), 0, "{row}");
}

const HANDOFF_FEATURES: &[&str] = &["durable_steer", THREAD_ENTRY_FEATURE, CROSS_HARNESS_HANDOFF_FEATURE, SESSION_ROTATION_FEATURE];

/// A thread in a-harness with one turn run and its reply, on a node that
/// takes handoffs and rotates sessions; rotated by the member when asked.
async fn handed_thread(client: &mut Client, node: &mut StandIn, rotate: bool) -> (String, ThreadId) {
    handed_thread_in(client, node, "a-harness", rotate).await
}

/// [`handed_thread`], in `harness`.
async fn handed_thread_in(client: &mut Client, node: &mut StandIn, harness: &str, rotate: bool) -> (String, ThreadId) {
    client.harness("b-harness");
    let thread = client.created("thread.create", json!({ "title": "The assistant", "harness": harness, "model": "m-1" }));
    let id: ThreadId = thread.parse().unwrap();
    client.done("thread.send", json!({ "thread": thread, "text": "Start the invoice export" }));
    let first = turn_of(node, &id).await;
    begun(node, &id, &first, 1, false).await;
    node.send(&NodeFrame::Entry(reply(&id, 2, "The invoice export is half done."))).await;
    ended_at(node, &id, 3).await;
    client.at_rest(&thread, 1, SOON);
    if rotate {
        client.done("thread.rotate", json!({ "thread": thread, "handoff": "Export half done." }));
        let (row, _) = client.thread(&thread);
        assert!(row.get("rotation_pending").is_some(), "{row}");
    }
    (thread, id)
}

/// Track D x NH-1: a thread with a rotation pending, moved to another
/// harness. Its handoff turn is never also asked to rotate (no fresh
/// session, no brief: the hub's history stands in for both). Refused, the
/// rotation stays pending; taken, it is done (the next generation), and the
/// turn after in the new harness is neither fresh nor handed over.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_pending_rotation_is_done_by_the_handoff_that_moves_its_thread() {
    let (_scratch, _hub, mut client, mut node) = world("session-rotation-handoff", HANDOFF_FEATURES).await;
    let (thread, id) = handed_thread(&mut client, &mut node, true).await;

    client.done("thread.handoff", json!({ "thread": thread, "model": "m-1", "harness": "b-harness" }));
    client.done("thread.send", json!({ "thread": thread, "text": "Go on in b" }));
    let moved = turn_of(&mut node, &id).await;
    assert_eq!(moved.harness.as_deref(), Some("b-harness"));
    assert!(moved.handoff.is_some(), "handed over with the hub's history");
    assert!(!moved.fresh_session && moved.rotation_brief.is_none(), "a handoff is never asked to rotate as well");
    // Refused: its handoff settles failed (the message waits at the head),
    // and the rotation stays as it was.
    answer(&mut node, &moved.id, false, false).await;
    let key = format!("handoff:{}", moved.handoff.as_ref().unwrap().generation);
    tokio::time::timeout(
        QUICK,
        node.until("the handoff, settled failed", |frame| match frame {
            HubFrame::ThreadEntry(order) if order.thread == id && order.key == key && !order.open => Some(()),
            _ => None,
        }),
    )
    .await
    .expect("settled in time");
    let (row, _) = client.thread(&thread);
    assert!(row.get("rotation_pending").is_some(), "still pending: {row}");
    assert_eq!(generation(&row), 0, "{row}");

    // Tried again and taken: the rotation is done by it.
    client.done("thread.send", json!({ "thread": thread, "text": "Still there?" }));
    let again = turn_of(&mut node, &id).await;
    assert_eq!(again.message.text, "Go on in b", "the refused message runs first");
    assert!(again.handoff.is_some() && !again.fresh_session && again.rotation_brief.is_none());
    begun(&mut node, &id, &again, 4, false).await;
    let row = wait("the session, started by the handoff", QUICK, || {
        let (row, _) = client.thread(&thread);
        (generation(&row) == 1).then_some(row)
    });
    assert!(row.get("rotation_pending").is_none(), "{row}");
    ended_at(&mut node, &id, 5).await;
    // Its handoff settles done once the turn ended: answered, the turn closes.
    let key = format!("handoff:{}", again.handoff.as_ref().unwrap().generation);
    tokio::time::timeout(
        QUICK,
        node.until("the handoff, settled", |frame| match frame {
            HubFrame::ThreadEntry(order) if order.thread == id && order.key == key && !order.open => Some(()),
            _ => None,
        }),
    )
    .await
    .expect("settled in time");

    // The message that woke the retry runs next: an ordinary turn in the
    // new harness, neither handed over nor fresh.
    let next = turn_of(&mut node, &id).await;
    assert_eq!(next.message.text, "Still there?");
    assert_eq!(next.harness.as_deref(), Some("b-harness"));
    assert!(next.handoff.is_none() && !next.fresh_session && next.rotation_brief.is_none(), "an ordinary turn in the new harness");
}

/// #23287 P2: a thread moved to another harness with no rotation pending
/// (at 3h59m, say) starts its session's clock again from the handoff once
/// it is taken, so it is not rotated soon after (the sweep's side:
/// `session_rotation::tests::a_session_started_again_by_a_handoff_is_not_due_soon_after`).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_handoff_with_nothing_pending_starts_the_sessions_clock_again() {
    let (_scratch, _hub, mut client, mut node) = world("session-rotation-handoff-clock", HANDOFF_FEATURES).await;
    let (thread, id) = handed_thread(&mut client, &mut node, false).await;
    let (row, _) = client.thread(&thread);
    let before = row["session_started_at"].as_i64().expect("its clock started");
    assert_eq!(generation(&row), 0);
    tokio::time::sleep(Duration::from_millis(50)).await;

    client.done("thread.handoff", json!({ "thread": thread, "model": "m-1", "harness": "b-harness" }));
    client.done("thread.send", json!({ "thread": thread, "text": "Go on in b" }));
    let moved = turn_of(&mut node, &id).await;
    assert!(moved.handoff.is_some() && !moved.fresh_session && moved.rotation_brief.is_none());
    begun(&mut node, &id, &moved, 4, false).await;
    let row = wait("the session's clock, started again", QUICK, || {
        let (row, _) = client.thread(&thread);
        (generation(&row) == 1).then_some(row)
    });
    assert!(row["session_started_at"].as_i64().unwrap() > before, "started again from the handoff: {row}");
    assert!(row.get("rotation_pending").is_none(), "{row}");
}

/// A context cleared in place (`include_recent: false`): the next turn is
/// fresh and says it clears (`rotation_kind: cleared`), its brief the clear's
/// own (one line, the handoff, where history stays), replaying none of the
/// conversation before it. A rotation as before says `rotated`.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_cleared_thread_starts_fresh_with_no_message_replayed() {
    let (_scratch, _hub, mut client, mut node) = world("session-clear", FEATURES).await;
    let (thread, id) = rotated_thread(&mut client, &mut node).await;
    client.done("thread.rotate", json!({ "thread": thread, "handoff": "Cursor: uid 4182.", "include_recent": false }));
    let (row, _) = client.thread(&thread);
    assert_eq!(row["rotation_pending"]["include_recent"], false, "{row}");

    client.done("thread.send", json!({ "thread": thread, "text": "Look for new mail." }));
    let second = turn_of(&mut node, &id).await;
    assert!(second.fresh_session);
    assert_eq!(second.rotation_kind, Some(pill_proto::RotationKind::Cleared));
    let told = brief(&second);
    assert!(told.starts_with("[Context cleared by pill.dev]") && told.contains("session #1 -> #2"), "{told}");
    assert!(told.contains("Handoff from the member:\nCursor: uid 4182."), "{told}");
    assert!(told.contains("`recall_search`"), "{told}");
    for never in ["The invoice export is half done.", "Start the invoice export", "Recent conversation", "Continuity brief"] {
        assert!(!told.contains(never), "nothing replayed ({never}): {told}");
    }
    assert_eq!(second.message.text, "Look for new mail.");
    begun(&mut node, &id, &second, 4, true).await;
    wait("the fresh session, noted", QUICK, || (generation(&client.thread(&thread).0) == 1).then_some(()));
    ended_at(&mut node, &id, 5).await;
    client.at_rest(&thread, 4, SOON);

    // A rotation as before: said as one.
    client.done("thread.rotate", json!({ "thread": thread }));
    client.done("thread.send", json!({ "thread": thread, "text": "Next" }));
    let third = turn_of(&mut node, &id).await;
    assert!(third.fresh_session);
    assert_eq!(third.rotation_kind, Some(pill_proto::RotationKind::Rotated));
    assert!(brief(&third).starts_with("[Continuity brief from pill.dev]"));
}

/// A routine's clear (a named thread past the routine's `max_context_tokens`)
/// asked while a helper the thread waits on is out: the routine's turn runs
/// on the old session; so does the turn the helper's answer wakes (the record
/// empties `waits_on_helpers` before it queues that wake, from the hub), and
/// the clear stays pending; a routine's next message opens the cleared
/// session.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_routines_clear_is_never_taken_on_a_helpers_answer_and_opens_its_next_run() {
    let (_scratch, hub, mut client, mut node) = world("session-clear-helper", FEATURES).await;
    let thread = client.created("thread.create", json!({ "title": "Journal", "harness": "a-harness" }));
    let id: ThreadId = thread.parse().unwrap();
    client.done("thread.send", json!({ "thread": thread, "text": "Start the journal" }));
    let first = turn_of(&mut node, &id).await;
    begun(&mut node, &id, &first, 1, false).await;
    // Its context, as its harness says it, past the routines' ceiling.
    node.send(&NodeFrame::Context(pill_proto::wire::ContextFrame { thread: id.clone(), used: Some(5_000), limit: Some(200_000), at: now_ms() })).await;
    // It starts a helper and waits on it.
    let mut agent = Client::connect(&hub.socket(), json!({ "kind": "thread", "token": first.token }));
    let helper = agent.created("thread.create", json!({ "title": "Scan the inbox", "harness": "a-harness", "parent": { "thread": thread, "as": "helper" }, "first_message": "Scan it." }));
    let helper_id: ThreadId = helper.parse().unwrap();
    let helper_turn = turn_of(&mut node, &helper_id).await;
    // Begun now, out until its end below: waiting for its start to be
    // acknowledged reads past every other frame, which once the routine has
    // asked would be the thread's own turn.
    begun(&mut node, &helper_id, &helper_turn, 1, false).await;
    agent.done("thread.wait_helpers", json!({ "helpers": [helper] }));
    node.send(&NodeFrame::Entry(reply(&id, 2, "Waiting on the helper."))).await;
    // The record takes a running turn's context with its progress (every
    // second): the turn runs on past one before it ends.
    tokio::time::sleep(Duration::from_millis(2_500)).await;
    ended_at(&mut node, &id, 3).await;
    client.at_rest(&thread, 1, SOON);
    wait("its wait, noted", QUICK, || {
        let (row, _) = client.thread(&thread);
        row["waits_on_helpers"].as_array().is_some_and(|w| !w.is_empty()).then_some(())
    });
    let routine = |client: &mut Client, name: &str| {
        client.created(
            "routine.create",
            json!({
                "scope": { "kind": "workspace" },
                "name": name,
                "when": { "kind": "manual" },
                "does": { "kind": "turn", "text": "Write today's entry.", "to": { "kind": "thread", "thread": thread } },
                "settings": { "ends": { "kind": "never" }, "max_context_tokens": 1_000 },
            }),
        )
    };
    let (morning, evening) = (routine(&mut client, "Journal morning"), routine(&mut client, "Journal evening"));

    // The first routine asks the clear, its helper still out: its message
    // waits with the thread (on its helper).
    client.done("routine.run_now", json!({ "routine": morning }));
    let (row, _) = client.thread(&thread);
    assert_eq!(row["rotation_pending"]["by"], "routine", "{row}");
    assert_eq!(row["rotation_pending"]["include_recent"], false, "{row}");

    // The helper ends: every turn that takes its answer (and the routine's
    // message beside it) runs on the old session, and the clear stays pending.
    // Its end is not waited on: the turn its answer wakes may come first.
    node.send(&NodeFrame::Entry(reply(&helper_id, 2, "Two need an answer."))).await;
    node.send(&NodeFrame::Entry(mark_piece(&helper_id, 3, ended(TurnOutcome::Completed)))).await;
    let mut seq = 4;
    let mut answered = false;
    let mut woken = turn_within(&mut node, &id, QUICK).await.expect("the helper's answer wakes the thread");
    loop {
        answered |= woken.message.text.contains("What happened") || woken.message.text.contains("Scan the inbox");
        assert!(!woken.fresh_session && woken.rotation_kind.is_none(), "never on a turn beside a helper's answer: {}", woken.message.text);
        answer(&mut node, &woken.id, true, false).await;
        node.send(&NodeFrame::Entry(mark_piece(&id, seq, started()))).await;
        node.send(&NodeFrame::Entry(mark_piece(&id, seq + 1, ended(TurnOutcome::Completed)))).await;
        seq += 2;
        match turn_within(&mut node, &id, Duration::from_secs(8)).await {
            Some(next) => woken = next,
            None => break,
        }
        assert!(seq < 20, "a turn for each message at most");
    }
    client.at_rest(&thread, seq - 2, SOON);
    let (row, _) = client.thread(&thread);
    assert!(row["queued"].as_array().is_none_or(|q| q.is_empty()), "{row}");
    assert!(row["waits_on_helpers"].as_array().is_none_or(|w| w.is_empty()), "{row}");
    assert_eq!(row["rotation_pending"]["by"], "routine", "still pending: {row}");
    assert!(answered, "the helper's answer was taken");

    // The next routine's message opens the cleared session.
    client.done("routine.run_now", json!({ "routine": evening }));
    let third = turn_of(&mut node, &id).await;
    assert!(third.fresh_session, "the routine's message opens the cleared session");
    assert_eq!(third.rotation_kind, Some(pill_proto::RotationKind::Cleared));
    assert!(brief(&third).starts_with("[Context cleared by pill.dev]") && brief(&third).contains("Handoff from this thread's routine:"), "{}", brief(&third));
    assert_eq!(third.message.text, "Write today's entry.");
}

/// RB-1: a handoff note taken after the hub made a fresh session's brief
/// (the member asks again while that turn is in flight) is never wiped
/// when the fresh session is noted started: the session advances, and the
/// newer note stays pending for the next fresh session, which is told it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_note_taken_after_the_brief_stays_pending_for_the_next_session() {
    let (_scratch, _hub, mut client, mut node) = world("session-rotation-rb1", FEATURES).await;
    let (thread, id) = rotated_thread(&mut client, &mut node).await;

    client.done("thread.send", json!({ "thread": thread, "text": "Where were we?" }));
    let second = turn_of(&mut node, &id).await;
    assert!(second.fresh_session && brief(&second).contains("Export half done; reply to Sam by 5pm."));
    // A newer note, taken while the fresh frame is unanswered.
    client.done("thread.rotate", json!({ "thread": thread, "handoff": "Sam replied: send the PDF first." }));
    begun(&mut node, &id, &second, 4, true).await;
    let row = wait("the fresh session, noted", QUICK, || {
        let (row, _) = client.thread(&thread);
        (generation(&row) == 1).then_some(row)
    });
    assert_eq!(row["rotation_pending"]["handoff_note"], "Sam replied: send the PDF first.", "the newer note is kept: {row}");
    ended_at(&mut node, &id, 5).await;
    client.at_rest(&thread, 4, SOON);

    client.done("thread.send", json!({ "thread": thread, "text": "Next" }));
    let third = turn_of(&mut node, &id).await;
    assert!(third.fresh_session, "the newer note's own fresh session");
    let told = brief(&third);
    assert!(told.contains("session #2 -> #3") && told.contains("Sam replied: send the PDF first."), "{told}");
    begun(&mut node, &id, &third, 6, true).await;
    let row = wait("the third session, noted", QUICK, || {
        let (row, _) = client.thread(&thread);
        (generation(&row) == 2).then_some(row)
    });
    assert!(row.get("rotation_pending").is_none(), "{row}");
}

/// RB-3 (case A): the node's `Applied { rotated }` said again (a link's
/// retransmit, an inbox replay) after the hub let go of what it sent, and
/// after a newer rotation was asked: it made no session, so none is noted;
/// the newer rotation stays pending for the next turn.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_rotated_answer_said_again_never_starts_a_newer_rotation() {
    let (_scratch, _hub, mut client, mut node) = world("session-rotation-rb3", FEATURES).await;
    let (thread, id) = rotated_thread(&mut client, &mut node).await;

    client.done("thread.send", json!({ "thread": thread, "text": "Where were we?" }));
    let second = turn_of(&mut node, &id).await;
    assert!(second.fresh_session);
    begun(&mut node, &id, &second, 4, true).await;
    wait("the fresh session, noted", QUICK, || (generation(&client.thread(&thread).0) == 1).then_some(()));
    // A newer rotation, asked mid-turn.
    client.done("thread.rotate", json!({ "thread": thread, "handoff": "Newer: the PDF is sent." }));
    // The same answer, said again.
    answer(&mut node, &second.id, true, true).await;
    ended_at(&mut node, &id, 5).await;
    client.at_rest(&thread, 4, SOON);
    let (row, _) = client.thread(&thread);
    assert_eq!(generation(&row), 1, "an answer said again made no session: {row}");
    assert_eq!(row["rotation_pending"]["handoff_note"], "Newer: the PDF is sent.", "{row}");

    // The next turn is the newer rotation's fresh session.
    client.done("thread.send", json!({ "thread": thread, "text": "Next" }));
    let third = turn_of(&mut node, &id).await;
    assert!(third.fresh_session && brief(&third).contains("Newer: the PDF is sent."), "{}", brief(&third));
    begun(&mut node, &id, &third, 6, true).await;
    wait("the third session, noted", QUICK, || (generation(&client.thread(&thread).0) == 2).then_some(()));
}

/// RB-3 (case B): the hub restarted while its fresh frame was unanswered
/// (what it sent is gone with its memory), and the node then says it
/// rotated: the fresh session is still noted, ending the rotation pending.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_rotated_answer_after_a_hub_restart_still_notes_the_fresh_session() {
    let scratch = Scratch::new("session-rotation-rb3-restart");
    let mut hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, node_key) = hub.pair("the laptop");
    let mut node = match StandIn::hello_full(&hub.address(), &node_id, &node_key, None, false, FEATURES).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    };
    let (thread, id) = rotated_thread(&mut client, &mut node).await;

    client.done("thread.send", json!({ "thread": thread, "text": "Where were we?" }));
    let second = turn_of(&mut node, &id).await;
    assert!(second.fresh_session);
    node.close().await;
    hub.stop();
    hub.start_again();
    let mut client = hub.client();
    let mut node = match StandIn::hello_full(&hub.address(), &node_id, &node_key, Some(std::slice::from_ref(&id)), false, FEATURES).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed again: {why}"),
    };
    answer(&mut node, &second.id, true, true).await;
    let row = wait("the fresh session, noted after the restart", QUICK, || {
        let (row, _) = client.thread(&thread);
        (generation(&row) == 1).then_some(row)
    });
    assert!(row.get("rotation_pending").is_none(), "{row}");
}

/// RB-4: a fresh start in another harness in place of a pending rotation
/// is told the rotation's handoff note in its turn's context (never
/// dropped), and a newer note taken while it is in flight stays pending.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_handoff_in_place_of_a_rotation_is_told_its_note_and_keeps_a_newer_one() {
    let (_scratch, _hub, mut client, mut node) = world("session-rotation-rb4", HANDOFF_FEATURES).await;
    let (thread, id) = handed_thread(&mut client, &mut node, true).await;

    client.done("thread.handoff", json!({ "thread": thread, "model": "m-1", "harness": "b-harness" }));
    client.done("thread.send", json!({ "thread": thread, "text": "Go on in b" }));
    let moved = turn_of(&mut node, &id).await;
    assert!(moved.handoff.is_some() && !moved.fresh_session && moved.rotation_brief.is_none());
    let told = context(&moved);
    assert!(told.contains("[Handoff note from pill.dev]") && told.contains("Handoff from the member:\nExport half done."), "the pending note is told: {told}");
    // A newer note, taken while the handoff turn is in flight.
    client.done("thread.rotate", json!({ "thread": thread, "handoff": "Newer: ship it." }));
    begun(&mut node, &id, &moved, 4, false).await;
    let row = wait("the session, started by the handoff", QUICK, || {
        let (row, _) = client.thread(&thread);
        (generation(&row) == 1).then_some(row)
    });
    assert_eq!(row["rotation_pending"]["handoff_note"], "Newer: ship it.", "the newer note is kept: {row}");
}

const DRAINING_FEATURES: &[&str] = &["durable_steer", THREAD_ENTRY_FEATURE, CROSS_HARNESS_HANDOFF_FEATURE, SESSION_ROTATION_FEATURE, DRAINING_SLOTS_FEATURE];

/// The node says whether `thread`'s harness works in the background: at rest
/// with none (a node that says no `holds_background` holds some while warm).
async fn holds_work(node: &mut StandIn, client: &mut Client, thread: &ThreadId, last_seq: u64, holds: bool) {
    use pill_proto::wire::{LiveState, StateFrame};
    node.send(&NodeFrame::State(StateFrame { thread: thread.clone(), state: if holds { LiveState::Warm } else { LiveState::Asleep }, at: now_ms(), last_seq, holds_work: holds, holds_background: holds })).await;
    node.flush().await;
    wait("word of its work", QUICK, || (client.thread(thread.as_str()).0["holds_work"].as_bool().unwrap_or(false) == holds).then_some(()));
}

/// The node says how much context `thread`'s session has in use, and its window.
async fn in_use(node: &mut StandIn, client: &mut Client, thread: &ThreadId, used: u64, limit: u64) {
    node.send(&NodeFrame::Context(ContextFrame { thread: thread.clone(), used: Some(used), limit: Some(limit), at: now_ms() })).await;
    wait("its context, held", QUICK, || (client.thread(thread.as_str()).1["context_used"].as_u64() == Some(used)).then_some(()));
}

/// Sends `text` to the thread, to run in `harness`, and gives the turn.
async fn go_on_in(client: &mut Client, node: &mut StandIn, id: &ThreadId, harness: &str, text: &str) -> StartTurn {
    client.done("thread.send", json!({ "thread": id, "text": text, "execution_target": { "harness": harness, "model": "m-1" } }));
    let turn = turn_of(node, id).await;
    assert_eq!((turn.message.text.as_str(), turn.harness.as_deref()), (text, Some(harness)));
    turn
}

/// A thread that left the stand-in (a harness that may be left draining,
/// [`pill_proto::wire::drain_caps`]) working in the background, its slot
/// draining, for a turn in b-harness now over (its last piece the sixth);
/// then a rotation asked of it.
async fn rotated_beside_a_draining_slot(client: &mut Client, node: &mut StandIn) -> (String, ThreadId) {
    client.harness(STAND_IN);
    let (thread, id) = handed_thread_in(client, node, STAND_IN, false).await;
    in_use(node, client, &id, 5_000, 200_000).await;
    holds_work(node, client, &id, 3, true).await;
    let away = go_on_in(client, node, &id, "b-harness", "Go on in b").await;
    let left = away.handoff.as_ref().expect("handed over");
    assert!(left.drains && left.from_slot.as_deref() == Some("fg:mock"), "the premise: it drains");
    begun(node, &id, &away, 4, false).await;
    wait("the session, started by the handoff", QUICK, || (generation(&client.thread(&thread).0) == 1).then_some(()));
    node.send(&NodeFrame::Entry(reply(&id, 5, "Done in b."))).await;
    ended_at(node, &id, 6).await;
    client.at_rest(&thread, 4, SOON);
    holds_work(node, client, &id, 6, false).await;
    in_use(node, client, &id, 40_000, 50_000).await;
    client.done("thread.rotate", json!({ "thread": thread, "handoff": "Export half done." }));
    (thread, id)
}

/// A rotation asked while the harness a thread left still drains its
/// background work: going back takes up that live session, its work never
/// cut off, so no session started and the rotation is owed still, its note
/// told to nobody yet. It waits for that work, and the first turn after it
/// is the fresh one, told the note.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_draining_slot_taken_up_again_leaves_the_rotation_pending() {
    let (_scratch, _hub, mut client, mut node) = world("session-rotation-draining", DRAINING_FEATURES).await;
    let (thread, id) = rotated_beside_a_draining_slot(&mut client, &mut node).await;
    let owed = |client: &mut Client, when: &str| {
        let (row, _) = client.thread(&thread);
        assert_eq!((generation(&row), &row["rotation_pending"]["handoff_note"]), (1, &json!("Export half done.")), "{when}: {row}");
    };

    let back = go_on_in(&mut client, &mut node, &id, STAND_IN, "Back to it").await;
    let home = back.handoff.as_ref().expect("a handoff back");
    assert!(home.delta.is_some(), "its live session is taken up again");
    assert!(!back.fresh_session && back.rotation_brief.is_none(), "no fresh session is asked for");
    assert!(!context(&back).contains("Handoff note from pill.dev") && !context(&back).contains("Export half done."), "nor told it is one: {}", context(&back));
    begun(&mut node, &id, &back, 7, false).await;
    // What that session had in use as it was left, of its own model's window
    // (one not known has the least assumed), nothing of b-harness's.
    let (_, hub_side) = client.thread(&thread);
    assert_eq!((hub_side["context_used"].as_u64(), hub_side["context_limit"].as_u64()), (Some(5_000), Some(128_000)), "{hub_side}");
    node.send(&NodeFrame::Entry(reply(&id, 8, "Back in it."))).await;
    ended_at(&mut node, &id, 9).await;
    client.at_rest(&thread, 7, SOON);
    owed(&mut client, "taken up again");

    // Its work goes on: so does its session.
    holds_work(&mut node, &mut client, &id, 9, true).await;
    client.done("thread.send", json!({ "thread": thread, "text": "Still at it?" }));
    let busy = turn_of(&mut node, &id).await;
    assert!(busy.handoff.is_none() && !busy.fresh_session, "never over the work it holds");
    begun(&mut node, &id, &busy, 10, false).await;
    ended_at(&mut node, &id, 11).await;
    client.at_rest(&thread, 10, SOON);
    owed(&mut client, "its work running");

    // Done: the rotation is taken.
    holds_work(&mut node, &mut client, &id, 11, false).await;
    client.done("thread.send", json!({ "thread": thread, "text": "And now?" }));
    let fresh = turn_of(&mut node, &id).await;
    assert!(fresh.fresh_session && brief(&fresh).contains("Export half done."), "{}", brief(&fresh));
    begun(&mut node, &id, &fresh, 12, true).await;
    let row = wait("the fresh session, noted", QUICK, || {
        let (row, _) = client.thread(&thread);
        (generation(&row) == 2).then_some(row)
    });
    assert!(row.get("rotation_pending").is_none(), "{row}");
}

/// The hub started again before the node answered the turn that took up the
/// draining slot hands that very turn again, knowing of no slot to take up
/// by then: the node had it already, so its answer starts no session, and
/// the rotation is owed still.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_draining_slot_taken_up_again_leaves_the_rotation_pending_when_sent_again() {
    let scratch = Scratch::new("session-rotation-draining-again");
    let mut hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    let (node_id, node_key) = hub.pair("the laptop");
    let mut node = match StandIn::hello_full(&hub.address(), &node_id, &node_key, None, false, DRAINING_FEATURES).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    };
    let (thread, id) = rotated_beside_a_draining_slot(&mut client, &mut node).await;
    let back = go_on_in(&mut client, &mut node, &id, STAND_IN, "Back to it").await;
    assert!(back.handoff.as_ref().is_some_and(|home| home.delta.is_some()), "the premise: taken up again");
    node.close().await;
    hub.stop();
    hub.start_again();
    let mut client = hub.client();
    let mut node = match StandIn::hello_full(&hub.address(), &node_id, &node_key, Some(std::slice::from_ref(&id)), false, DRAINING_FEATURES).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed again: {why}"),
    };
    let again = turn_of(&mut node, &id).await;
    assert_eq!(again.id, back.id, "the same turn, handed again");
    assert!(!context(&again).contains("Export half done."), "told no note: {}", context(&again));
    begun(&mut node, &id, &again, 7, false).await;
    ended_at(&mut node, &id, 8).await;
    client.at_rest(&thread, 7, SOON);
    let (row, _) = client.thread(&thread);
    assert_eq!((generation(&row), &row["rotation_pending"]["handoff_note"]), (1, &json!("Export half done.")), "{row}");
}

/// The same, its work done before it went back: the session it left there is
/// from before the rotation, so it is never resumed, however short the
/// detour. The harness starts afresh, told the note, and the rotation is done.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_drained_slot_is_not_resumed_with_a_rotation_pending() {
    let (_scratch, _hub, mut client, mut node) = world("session-rotation-drained", DRAINING_FEATURES).await;
    let (thread, id) = rotated_beside_a_draining_slot(&mut client, &mut node).await;
    let drained = pill_proto::wire::SlotDrained { thread: id.clone(), slot_id: "fg:mock".into(), harness: STAND_IN.into(), tasks: Vec::new(), lost: false, kept: false, generation: 0 };
    node.send(&NodeFrame::SlotDrained(drained)).await;
    node.flush().await;
    // Read behind it, on the same connection.
    node.send(&NodeFrame::Entry(reply(&id, 7, "Nothing more."))).await;
    node.until("the piece behind it, acknowledged", |frame| acked(frame, &id, 7)).await;

    let back = go_on_in(&mut client, &mut node, &id, STAND_IN, "Back to it").await;
    let home = back.handoff.as_ref().expect("a handoff back");
    assert!(home.delta.is_none(), "never resumed: it was left before the rotation was asked");
    assert!(home.earlier.contains("Done in b."), "the whole conversation instead: {}", home.earlier);
    assert!(context(&back).contains("[Handoff note from pill.dev]") && context(&back).contains("Export half done."), "{}", context(&back));
    begun(&mut node, &id, &back, 8, false).await;
    let row = wait("the session, started by the handoff", QUICK, || {
        let (row, _) = client.thread(&thread);
        (generation(&row) == 2).then_some(row)
    });
    assert!(row.get("rotation_pending").is_none(), "{row}");
}

/// The stand-in says the slot its harness left is done draining, nothing of
/// it lost, then writes piece `seq` behind it: both heard.
async fn slot_drained(node: &mut StandIn, id: &ThreadId, seq: u64) {
    let drained = pill_proto::wire::SlotDrained { thread: id.clone(), slot_id: "fg:mock".into(), harness: STAND_IN.into(), tasks: Vec::new(), lost: false, kept: false, generation: 0 };
    node.send(&NodeFrame::SlotDrained(drained)).await;
    node.flush().await;
    node.send(&NodeFrame::Entry(reply(id, seq, "Nothing more."))).await;
    node.until("the piece behind it, acknowledged", |frame| acked(frame, id, seq)).await;
}

/// A rotation done in the harness a thread went to: back in the one it left,
/// however short the detour, that one's session from before the rotation is
/// never resumed, drained since or draining still. It starts afresh on the
/// whole conversation.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_slot_left_before_a_rotation_done_elsewhere_is_never_resumed() {
    for drained in [true, false] {
        let (_scratch, _hub, mut client, mut node) = world(&format!("session-rotation-elsewhere-{drained}"), DRAINING_FEATURES).await;
        let (thread, id) = rotated_beside_a_draining_slot(&mut client, &mut node).await;
        let mut seq = 7;
        if drained {
            slot_drained(&mut node, &id, seq).await;
            seq += 1;
        }
        let fresh = go_on_in(&mut client, &mut node, &id, "b-harness", "Start again in b").await;
        assert!(fresh.fresh_session && fresh.handoff.is_none(), "the premise: rotated in place in b");
        begun(&mut node, &id, &fresh, seq, true).await;
        let row = wait("the fresh session, noted", QUICK, || {
            let (row, _) = client.thread(&thread);
            (generation(&row) == 2).then_some(row)
        });
        assert!(row.get("rotation_pending").is_none(), "the premise: it is done: {row}");
        node.send(&NodeFrame::Entry(reply(&id, seq + 1, "Afresh in b."))).await;
        ended_at(&mut node, &id, seq + 2).await;
        client.at_rest(&thread, seq, SOON);

        let back = go_on_in(&mut client, &mut node, &id, STAND_IN, "Back to it").await;
        let home = back.handoff.as_ref().expect("a handoff back");
        assert!(home.delta.is_none(), "drained {drained}: left before the rotation: {:?}", home.delta);
        assert!(home.earlier.contains("Afresh in b."), "the whole conversation instead: {}", home.earlier);
    }
}

/// A move to another harness starts a session there, counted as any, but is no
/// rotation: with none done since, each harness gone back to resumes its own
/// session natively, over and over, and across a restart of the hub.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_slot_left_with_no_rotation_since_is_resumed_natively() {
    let scratch = Scratch::new("session-rotation-none-since");
    let mut hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    let (node_id, node_key) = hub.pair("the laptop");
    let mut node = match StandIn::hello_full(&hub.address(), &node_id, &node_key, None, false, DRAINING_FEATURES).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    };
    client.harness(STAND_IN);
    let (thread, id) = handed_thread_in(&mut client, &mut node, STAND_IN, false).await;
    let mut seq = 4;
    for (n, harness) in ["b-harness", STAND_IN, "b-harness", STAND_IN].into_iter().enumerate() {
        let turn = go_on_in(&mut client, &mut node, &id, harness, &format!("Move {n}")).await;
        let moved = turn.handoff.as_ref().expect("a handoff");
        assert_eq!(moved.delta.is_some(), n > 0, "move {n}, to {harness}: {:?}", moved.delta);
        begun(&mut node, &id, &turn, seq, false).await;
        // A slot still draining taken up again starts no session.
        ended_at(&mut node, &id, seq + 1).await;
        client.at_rest(&thread, seq, SOON);
        seq += 2;
        if n == 0 {
            wait("the session, started by the move", QUICK, || (generation(&client.thread(&thread).0) == 1).then_some(()));
            slot_drained(&mut node, &id, seq).await;
            seq += 1;
        }
        if n == 2 {
            node.close().await;
            hub.stop();
            hub.start_again();
            client = hub.client();
            node = match StandIn::hello_full(&hub.address(), &node_id, &node_key, Some(std::slice::from_ref(&id)), false, DRAINING_FEATURES).await {
                Greeted::Welcomed(node, _) => node,
                Greeted::Refused(why) => panic!("not welcomed again: {why}"),
            };
        }
    }
}

/// A routine's clear waits for a routine's own message: a member's turn back
/// to the harness its thread left takes none of it, so it resumes that one's
/// session natively, and the clear is owed still. One the member asked is
/// taken by that very turn, which resumes nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_routines_clear_a_members_turn_leaves_keeps_no_drained_slot_from_its_resume() {
    for (by, resumes) in [("routine", true), ("member", false)] {
        let (_scratch, hub, mut client, mut node) = world(&format!("session-rotation-clear-{by}"), DRAINING_FEATURES).await;
        client.harness(STAND_IN);
        let (thread, id) = handed_thread_in(&mut client, &mut node, STAND_IN, false).await;
        let away = go_on_in(&mut client, &mut node, &id, "b-harness", "Go on in b").await;
        begun(&mut node, &id, &away, 4, false).await;
        ended_at(&mut node, &id, 5).await;
        client.at_rest(&thread, 4, SOON);
        wait("the session, started by the move", QUICK, || (generation(&client.thread(&thread).0) == 1).then_some(()));
        slot_drained(&mut node, &id, 6).await;
        // As a routine at its context ceiling asks it (`rotation::routine_clear`).
        let raw = rusqlite::Connection::open(hub.data.join("record.db")).unwrap();
        raw.busy_timeout(Duration::from_secs(5)).unwrap();
        let pending = json!({ "requested_at": now_ms(), "handoff_note": "Weekly report next.", "by": by, "include_recent": false, "rev": 1_000_000, "floor_rev": 1_000_000 });
        assert_eq!(raw.execute("UPDATE r_thread SET body = json_set(body, '$.rotation_pending', json(?2)) WHERE id = ?1", [thread.as_str(), &pending.to_string()]).unwrap(), 1);
        drop(raw);

        let back = go_on_in(&mut client, &mut node, &id, STAND_IN, "Back to it").await;
        let home = back.handoff.as_ref().expect("a handoff back");
        assert_eq!(home.delta.is_some(), resumes, "{by}: {:?}", home.delta);
        assert_eq!(context(&back).contains("Weekly report next."), !resumes, "{by}: {}", context(&back));
        begun(&mut node, &id, &back, 7, false).await;
        let row = wait("the session, started by the move back", QUICK, || {
            let (row, _) = client.thread(&thread);
            (generation(&row) == 2).then_some(row)
        });
        assert_eq!(row.get("rotation_pending").is_some(), resumes, "{by}: {row}");
    }
}

/// The member's message as the harness was given it, written at `seq`.
fn said(thread: &ThreadId, seq: u64, turn: &StartTurn) -> EntryFrame {
    EntryFrame {
        entry: Some(EntryBody::Message { from: turn.message.from.clone(), text: turn.message.text.clone(), mentions: turn.message.mentions.clone(), files: Vec::new(), via: None, in_app: false, via_from: None, sender_name: None, attached: None }),
        ..text_piece(thread, seq, seq, false, "")
    }
}

/// TEAR-W10-FU1 P2-2: a version's fork (`thread.edit`) goes back before a
/// handoff note left after the edited message: its first turn starts
/// afresh with the conversation before the edit, told no note of the
/// abandoned branch, and the rotation pending is done by it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_versions_fork_takes_a_pending_rotation_untold() {
    let (_scratch, hub, mut client, mut node) = world("session-rotation-fork", FEATURES).await;
    let thread = client.created("thread.create", json!({ "title": "Release notes", "harness": "a-harness" }));
    let id: ThreadId = thread.parse().unwrap();
    client.done("thread.send", json!({ "thread": thread, "text": "Write the intro" }));
    let first = turn_of(&mut node, &id).await;
    answer(&mut node, &first.id, true, false).await;
    node.send(&NodeFrame::Entry(said(&id, 1, &first))).await;
    node.send(&NodeFrame::Entry(mark_piece(&id, 2, started()))).await;
    node.send(&NodeFrame::Entry(reply(&id, 3, "Here is the intro"))).await;
    ended_at(&mut node, &id, 4).await;
    client.at_rest(&thread, 1, SOON);

    client.done("thread.send", json!({ "thread": thread, "text": "Draft the notes" }));
    let second = turn_of(&mut node, &id).await;
    answer(&mut node, &second.id, true, false).await;
    node.send(&NodeFrame::Entry(said(&id, 5, &second))).await;
    node.send(&NodeFrame::Entry(mark_piece(&id, 6, started()))).await;
    node.send(&NodeFrame::Entry(reply(&id, 7, "The old notes"))).await;
    node.until("the second turn's words, acknowledged", |frame| acked(frame, &id, 7)).await;
    // Its agent leaves a note for after this turn, on the branch the edit
    // will abandon.
    let mut agent = Client::connect(&hub.socket(), json!({ "kind": "thread", "token": second.token }));
    agent.done("thread.rotate", json!({ "handoff": "Continue the old notes as agreed." }));
    let (row, _) = client.thread(&thread);
    assert_eq!(row["rotation_pending"]["handoff_note"], "Continue the old notes as agreed.", "{row}");

    client.done("thread.edit", json!({ "thread": thread, "message": 5, "text": "Draft the notes for 4.2" }));
    let stop = tokio::time::timeout(
        QUICK,
        node.until("the stop", |frame| match frame {
            HubFrame::Interrupt(order) if order.thread == id => Some(order.clone()),
            _ => None,
        }),
    )
    .await
    .expect("the stop in time");
    node.applied(&stop.id).await;
    node.send(&NodeFrame::Entry(mark_piece(&id, 8, ended(TurnOutcome::Interrupted)))).await;

    let fork = turn_of(&mut node, &id).await;
    assert_eq!(fork.message.text, "Draft the notes for 4.2");
    assert!(fork.fork.is_some(), "the new version starts afresh");
    assert!(!fork.fresh_session && fork.rotation_brief.is_none());
    let told = context(&fork);
    assert!(!told.contains("[Handoff note from pill.dev]") && !told.contains("Continue the old notes"), "no note of the abandoned branch: {told}");
    begun(&mut node, &id, &fork, 9, false).await;
    let row = wait("the session, started by the fork", QUICK, || {
        let (row, _) = client.thread(&thread);
        (generation(&row) == 1).then_some(row)
    });
    assert!(row.get("rotation_pending").is_none(), "done by the fork, untold: {row}");
}

/// N-b (TEAR-W10-FU1 Review 2): a purge's fresh session (a thread that owes
/// its harness session a purge for an integration's retention policy) is
/// kept as told none of any rotation. A rotation the member asks while
/// that turn is in flight is newer than what it was told: once the node
/// says it rotated, the purge's session is noted started (the next
/// generation) and the rotation stays pending, never ended untold by the
/// stampless fallback; the next turn is fresh again, told its note.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_rotation_asked_while_a_purges_fresh_session_is_in_flight_stays_pending() {
    use std::sync::Arc;
    let scratch = Scratch::new("session-rotation-purge");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(pill_hub::SystemClock);
    let mut config = pill_hub::Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = pill_hub::Hub::start(config, clock).await.unwrap();
    let mut client = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    client.harness("a-harness");
    let node_id = pill_proto::IdGen::new().id::<pill_proto::NodeId>(1).to_string();
    let key = "the-key-this-node-was-given";
    client.done("node.pair", json!({ "id": node_id, "name": "the laptop", "public_key": pill_hub::keys::digest(key) }));
    let mut node = match StandIn::hello_full(&format!("ws://{}", hub.node_address()), &node_id, key, None, false, FEATURES).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    };

    let thread = client.created("thread.create", json!({ "title": "The reader", "harness": "a-harness" }));
    let id: ThreadId = thread.parse().unwrap();
    client.done("thread.send", json!({ "thread": thread, "text": "Read the shared drive" }));
    let first = turn_of(&mut node, &id).await;
    begun(&mut node, &id, &first, 1, false).await;
    node.send(&NodeFrame::Entry(reply(&id, 2, "Read three files."))).await;
    ended_at(&mut node, &id, 3).await;
    client.at_rest(&thread, 1, SOON);
    let before = generation(&client.thread(&thread).0);

    // Its session owes a purge: its next turn starts fresh, told no brief.
    hub.transcripts.owe_session_purge(std::slice::from_ref(&id), now_ms());
    client.done("thread.send", json!({ "thread": thread, "text": "Summarise them" }));
    let purge = turn_of(&mut node, &id).await;
    assert!(purge.fresh_session, "the purge's fresh session");
    assert_eq!(purge.rotation_kind, Some(pill_proto::RotationKind::Cleared));
    assert!(purge.rotation_brief.is_none(), "told no brief: {}", brief(&purge));

    // The member asks a rotation while it is in flight; then the node says
    // it rotated.
    client.done("thread.rotate", json!({ "thread": thread, "handoff": "Summary due to Sam by noon." }));
    begun(&mut node, &id, &purge, 4, true).await;
    let row = wait("the purge's fresh session, noted", QUICK, || {
        let (row, _) = client.thread(&thread);
        (generation(&row) == before + 1).then_some(row)
    });
    assert_eq!(row["rotation_pending"]["by"], "member", "the rotation asked meanwhile stays pending: {row}");
    assert!(!hub.transcripts.session_purge_owed(&id), "the purge is paid");
    ended_at(&mut node, &id, 5).await;
    client.at_rest(&thread, 4, SOON);

    // The next turn is fresh again, told the rotation's note.
    client.done("thread.send", json!({ "thread": thread, "text": "Send it to Sam" }));
    let next = turn_of(&mut node, &id).await;
    assert!(next.fresh_session, "the rotation, still owed");
    assert!(brief(&next).contains("Summary due to Sam by noon."), "{}", brief(&next));
}

/// A fork of a thread that owes its harness session a purge (an
/// integration's retention policy) never owes it too: its first turn starts
/// a session of its own, given the copy as the conversation so far, and its
/// second goes on in that session, never cleared again (no amnesia).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_fork_of_a_thread_owing_a_purge_keeps_its_own_session_after_its_first_turn() {
    use std::sync::Arc;
    let scratch = Scratch::new("session-rotation-fork-purge");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(pill_hub::SystemClock);
    let mut config = pill_hub::Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = pill_hub::Hub::start(config, clock).await.unwrap();
    let mut client = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    client.harness("a-harness");
    let node_id = pill_proto::IdGen::new().id::<pill_proto::NodeId>(1).to_string();
    let key = "the-key-this-node-was-given";
    client.done("node.pair", json!({ "id": node_id, "name": "the laptop", "public_key": pill_hub::keys::digest(key) }));
    let features = ["durable_steer", SESSION_ROTATION_FEATURE, pill_proto::wire::CREATE_BASE_FEATURE];
    let mut node = match StandIn::hello_full(&format!("ws://{}", hub.node_address()), &node_id, key, None, false, &features).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    };

    let thread = client.created("thread.create", json!({ "title": "The reader", "harness": "a-harness" }));
    let id: ThreadId = thread.parse().unwrap();
    client.done("thread.send", json!({ "thread": thread, "text": "Read the shared drive" }));
    let first = turn_within(&mut node, &id, QUICK).await.expect("the source's turn");
    begun(&mut node, &id, &first, 1, false).await;
    node.send(&NodeFrame::Entry(reply(&id, 2, "Read three files."))).await;
    ended_at(&mut node, &id, 3).await;
    client.at_rest(&thread, 1, SOON);

    // It called a retention-bound integration, and a purge since owes its
    // session one.
    hub.transcripts.taint(&id, "google-workspace", None, Some("drive_search"), now_ms());
    hub.transcripts.owe_session_purge(std::slice::from_ref(&id), now_ms());
    assert!(hub.transcripts.session_purge_owed(&id));

    let fork = client.created("thread.fork", json!({ "thread": thread }));
    let fid: ThreadId = fork.parse().unwrap();
    assert!(hub.transcripts.tainted(&fid), "the fork holds its source's taint");
    assert!(!hub.transcripts.session_purge_owed(&fid), "never its source's purge");
    let base = client.thread(&fork).0["last_seq"].as_u64().expect("the copy's end");

    client.done("thread.send", json!({ "thread": fork, "text": "Summarise them" }));
    let opening = turn_within(&mut node, &fid, QUICK).await.expect("the fork's first turn");
    assert!(opening.fork.as_ref().is_some_and(|carried| carried.carryover), "given the copy as its conversation");
    assert_ne!(opening.rotation_kind, Some(pill_proto::RotationKind::Cleared));
    begun(&mut node, &fid, &opening, base + 1, false).await;
    node.send(&NodeFrame::Entry(reply(&fid, base + 2, "Three files, summarised."))).await;
    ended_at(&mut node, &fid, base + 3).await;
    client.at_rest(&fork, base + 1, SOON);

    client.done("thread.send", json!({ "thread": fork, "text": "Send it to Sam" }));
    let second = turn_within(&mut node, &fid, QUICK).await.expect("the fork's second turn");
    assert!(!second.fresh_session, "its second turn keeps its session");
    assert_ne!(second.rotation_kind, Some(pill_proto::RotationKind::Cleared), "never cleared for its source's purge");
    assert!(second.fork.is_none(), "the carryover was given once");
    assert!(!hub.transcripts.session_purge_owed(&fid));
}

// ------------------------------ a stale context after a fresh start (#52276)

/// The context the old session had in use when it was rotated, as its node
/// said it: past a routine's ceiling.
const OLD_USED: u64 = 123_795;
const WINDOW: u64 = 1_048_576;

/// The node says the old session's context in use, and the hub holds it.
async fn old_context_said(node: &mut StandIn, client: &mut Client, thread: &str, id: &ThreadId) {
    node.send(&NodeFrame::Context(ContextFrame { thread: id.clone(), used: Some(OLD_USED), limit: Some(WINDOW), at: now_ms() })).await;
    node.flush().await;
    wait("the old session's context, held", QUICK, || (client.thread(thread).1["context_used"].as_u64() == Some(OLD_USED)).then_some(()));
}

/// The thread's row as the record holds it, read from its file: never
/// what a reader is shown, which puts what the hub holds beside it over it
/// (its context in use, its last piece).
fn recorded(record: &std::path::Path, id: &ThreadId) -> Value {
    let db = rusqlite::Connection::open_with_flags(record, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    db.busy_timeout(Duration::from_secs(10)).unwrap();
    let body: String = db.query_row("SELECT body FROM r_thread WHERE id = ?1", [id.as_str()], |row| row.get(0)).unwrap();
    serde_json::from_str(&body).unwrap()
}

/// Its node says piece `seq` of the running turn (`text`), and the hub's
/// progress has written it to the record's row: that row, and what the hub
/// holds beside it.
async fn progressed(node: &mut StandIn, record: &std::path::Path, client: &mut Client, thread: &str, id: &ThreadId, seq: u64, text: &str) -> (Value, Value) {
    node.send(&NodeFrame::Entry(reply(id, seq, text))).await;
    let row = wait("the piece, progressed to the record's row", QUICK, || {
        let row = recorded(record, id);
        (row["last_seq"].as_u64() == Some(seq)).then_some(row)
    });
    (row, client.thread(thread).1)
}

/// Pin 2A (`rtn_01MAC5C9S5X98G373G5FZN3MQ9`, `seq 674`/`708`): a thread
/// whose old session used 123,795 tokens is rotated; its fresh session
/// starts and says pieces before it says any context of its own. The
/// progress of those pieces never writes the old session's context back
/// into the record (cleared as the session started), so a routine's next
/// run never reads it as past its ceiling and clears again.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_fresh_sessions_progress_never_writes_back_the_old_sessions_context() {
    let (_scratch, hub, mut client, mut node) = world("session-rotation-stale-context", FEATURES).await;
    let (thread, id) = rotated_thread(&mut client, &mut node).await;
    old_context_said(&mut node, &mut client, &thread, &id).await;

    client.done("thread.send", json!({ "thread": thread, "text": "Where were we?" }));
    let second = turn_of(&mut node, &id).await;
    assert!(second.fresh_session, "the rotated turn starts a fresh session");
    begun(&mut node, &id, &second, 4, true).await;
    let (row, hub_side) = progressed(&mut node, &hub.data.join("record.db"), &mut client, &thread, &id, 5, "Context cleared").await;
    assert!(row["context"].is_null(), "no old context written while the fresh session starts: {row}");
    assert!(hub_side["context_used"].is_null(), "the hub holds none of the old session's: {hub_side}");
    wait("the fresh session, noted", QUICK, || (generation(&client.thread(&thread).0) == 1).then_some(()));
    let (row, hub_side) = progressed(&mut node, &hub.data.join("record.db"), &mut client, &thread, &id, 6, "Where were we?").await;
    assert!(row["context"].is_null(), "the fresh session's row never takes the old session's context: {row}");
    assert!(hub_side["context_used"].is_null(), "{hub_side}");
    assert_eq!(hub_side["context_limit"].as_u64(), Some(WINDOW), "its window is kept");

    // Once the fresh session says its own, it is written.
    node.send(&NodeFrame::Context(ContextFrame { thread: id.clone(), used: Some(9_000), limit: Some(WINDOW), at: now_ms() })).await;
    node.flush().await;
    let (row, _) = progressed(&mut node, &hub.data.join("record.db"), &mut client, &thread, &id, 7, "Picking up the export.").await;
    assert_eq!(row["context"]["used"].as_u64(), Some(9_000), "{row}");
}

/// Pin 2B: the same after a hub restart. The fresh turn was sent before
/// the hub went down (nothing in memory of it once it is back); its node
/// comes back and says the old session's context again. Progress before
/// the node's answer (the record's rotation still pending), and after it,
/// never writes the old session's context into the record.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_restarted_hub_never_writes_back_the_old_sessions_context_said_again() {
    let scratch = Scratch::new("session-rotation-stale-context-restart");
    let mut hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, node_key) = hub.pair("the laptop");
    let mut node = match StandIn::hello_full(&hub.address(), &node_id, &node_key, None, false, FEATURES).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    };
    let (thread, id) = rotated_thread(&mut client, &mut node).await;

    client.done("thread.send", json!({ "thread": thread, "text": "Where were we?" }));
    let second = turn_of(&mut node, &id).await;
    assert!(second.fresh_session);
    node.close().await;
    hub.stop();
    hub.start_again();
    let mut client = hub.client();
    let mut node = match StandIn::hello_full(&hub.address(), &node_id, &node_key, Some(std::slice::from_ref(&id)), false, FEATURES).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed again: {why}"),
    };
    // Back, its node says the old session's context again, and the turn
    // goes on before it answers the fresh start.
    old_context_said(&mut node, &mut client, &thread, &id).await;
    node.send(&NodeFrame::Entry(mark_piece(&id, 4, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, &id, 4)).await;
    let (row, _) = progressed(&mut node, &hub.data.join("record.db"), &mut client, &thread, &id, 5, "Context cleared").await;
    assert!(row.get("rotation_pending").is_some(), "not yet answered: {row}");
    assert!(row["context"].is_null(), "no old context written while the rotation is pending: {row}");

    answer(&mut node, &second.id, true, true).await;
    wait("the fresh session, noted after the restart", QUICK, || (generation(&client.thread(&thread).0) == 1).then_some(()));
    let (row, hub_side) = progressed(&mut node, &hub.data.join("record.db"), &mut client, &thread, &id, 6, "Where were we?").await;
    assert!(row["context"].is_null(), "nor once the fresh session is noted: {row}");
    assert!(hub_side["context_used"].is_null(), "the hub let go of the old session's: {hub_side}");
}

/// Pin 2C (Review 1 P2-1): a purge's fresh session (a thread that owes its
/// harness session a purge, no rotation pending in the record) is guarded
/// as a rotation's is. The old session's context said after the fresh
/// start was sent (a late frame of the old session, or its node saying it
/// again), and pieces before the node answers, never write it into the
/// record; nor once the purge's session is noted started.
///
/// A purge's start is held both as a fresh start sent (`fresh_sent`) and as
/// a purge owed (`purge_fresh`), each let go on the same answer: the pin
/// holds the purge path whole, not either arm alone.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_purges_fresh_session_never_writes_back_the_old_sessions_context() {
    use std::sync::Arc;
    let scratch = Scratch::new("session-rotation-purge-stale-context");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(pill_hub::SystemClock);
    let mut config = pill_hub::Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = pill_hub::Hub::start(config, clock).await.unwrap();
    let record = hub.config.record_path();
    let mut client = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    client.harness("a-harness");
    let node_id = pill_proto::IdGen::new().id::<pill_proto::NodeId>(1).to_string();
    let key = "the-key-this-node-was-given";
    client.done("node.pair", json!({ "id": node_id, "name": "the laptop", "public_key": pill_hub::keys::digest(key) }));
    let mut node = match StandIn::hello_full(&format!("ws://{}", hub.node_address()), &node_id, key, None, false, FEATURES).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    };

    let thread = client.created("thread.create", json!({ "title": "The reader", "harness": "a-harness" }));
    let id: ThreadId = thread.parse().unwrap();
    client.done("thread.send", json!({ "thread": thread, "text": "Read the shared drive" }));
    let first = turn_of(&mut node, &id).await;
    begun(&mut node, &id, &first, 1, false).await;
    node.send(&NodeFrame::Entry(reply(&id, 2, "Read three files."))).await;
    ended_at(&mut node, &id, 3).await;
    client.at_rest(&thread, 1, SOON);
    let before = generation(&client.thread(&thread).0);

    // Its session owes a purge: its next turn starts fresh, no rotation
    // pending in the record.
    hub.transcripts.owe_session_purge(std::slice::from_ref(&id), now_ms());
    client.done("thread.send", json!({ "thread": thread, "text": "Summarise them" }));
    let purge = turn_of(&mut node, &id).await;
    assert!(purge.fresh_session && purge.rotation_kind == Some(pill_proto::RotationKind::Cleared), "the purge's fresh session");
    assert!(client.thread(&thread).0.get("rotation_pending").is_none(), "no rotation pending: only the purge guards it");

    // The old session's context is said after the fresh start went, and
    // the turn goes on before the node answers.
    old_context_said(&mut node, &mut client, &thread, &id).await;
    node.send(&NodeFrame::Entry(mark_piece(&id, 4, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, &id, 4)).await;
    let (row, _) = progressed(&mut node, &record, &mut client, &thread, &id, 5, "Summarising").await;
    assert!(row["context"].is_null(), "no old context written while the purge's start is unanswered: {row}");

    // The node says it rotated: the purge's session is noted started.
    answer(&mut node, &purge.id, true, true).await;
    wait("the purge's fresh session, noted", QUICK, || (generation(&client.thread(&thread).0) == before + 1).then_some(()));
    assert!(!hub.transcripts.session_purge_owed(&id), "the purge is paid");
    let (row, hub_side) = progressed(&mut node, &record, &mut client, &thread, &id, 6, "Three files, summed up.").await;
    assert!(row["context"].is_null(), "nor once its session is noted: {row}");
    assert!(hub_side["context_used"].is_null(), "the hub let go of the old session's: {hub_side}");
}
