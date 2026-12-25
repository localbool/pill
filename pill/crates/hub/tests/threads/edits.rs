//! A member edits a message he sent, through the hub, with a stand-in node:
//! the running turn is stopped on its node, the new version's first turn
//! starts the harness afresh with only what came before the edit, the
//! record says where each version begins and ends, and a hub that stops
//! between recording that turn's start and the node having it sends the
//! turn again, still with its fork.
//!
//! Run with `cargo test -p pill-hub --test threads edits::`.

use crate::common;

use std::time::Duration;

use common::*;
use pill_proto::transcript::EntryBody;
use pill_proto::wire::{EntryFrame, HubFrame, StartTurn, TurnOutcome};
use pill_proto::ThreadId;
use serde_json::{json, Value};

const QUICK: Duration = Duration::from_secs(15);

fn turn_of(frame: &HubFrame) -> Option<StartTurn> {
    match frame {
        HubFrame::StartTurn(turn) => Some(turn.clone()),
        _ => None,
    }
}

/// The member's message as the harness was given it, written at `seq`.
fn said(thread: &ThreadId, seq: u64, turn: &StartTurn) -> EntryFrame {
    EntryFrame { entry: Some(EntryBody::Message { from: turn.message.from.clone(), text: turn.message.text.clone(), mentions: turn.message.mentions.clone(), files: Vec::new(), via: None, in_app: false, via_from: None, sender_name: None, attached: None }), ..text_piece(thread, seq, seq, false, "") }
}

/// A turn whose harness starts afresh: opened whole, Memory's standing
/// instruction last among its rules, and no rule said with every turn.
fn opened_whole(turn: &StartTurn) {
    let opening = turn.opening.as_ref().unwrap_or_else(|| panic!("a fresh session is opened: {turn:?}"));
    assert_eq!(opening.rules.last().map(String::as_str), Some(pill_hub::runner::RECALL_INSTRUCTION), "{:?}", opening.rules);
    assert!(turn.turn_rules.is_empty(), "{:?}", turn.turn_rules);
}

async fn piece(node: &mut StandIn, piece: EntryFrame) {
    node.send(&pill_proto::wire::NodeFrame::Entry(piece)).await;
}

fn row(client: &mut Client, thread: &str) -> Value {
    client.get("row", json!({ "kind": "thread", "id": thread }))["row"].clone()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_edit_stops_the_turn_and_the_new_version_starts_fresh_once_even_across_a_hub_restart() {
    let scratch = Scratch::new("edits");
    let mut hub = HubProcess::start(&scratch.dir, &[FULL_SURFACE, ("PILL_HUB_TICK_MS", "100")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (id, key) = hub.pair("the machine");
    let thread = client.created("thread.create", json!({ "title": "Release notes", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Write the intro" }));
    let (mut node, _) = StandIn::welcomed(&hub.address(), &id, &key).await;
    let create = node.until("the thread's making", |f| match f {
        HubFrame::CreateThread(c) => Some(c.clone()),
        _ => None,
    })
    .await;
    node.applied(&create.id).await;

    // The first turn: the member's words, a reply, the end.
    let first = node.until("the first turn", turn_of).await;
    node.applied(&first.id).await;
    assert!(first.fork.is_none(), "a turn that begins no version starts no fresh session");
    piece(&mut node, said(&tid, 1, &first)).await;
    piece(&mut node, mark_piece(&tid, 2, started())).await;
    piece(&mut node, text_piece(&tid, 3, 3, false, "Here is the intro")).await;
    piece(&mut node, mark_piece(&tid, 4, ended(TurnOutcome::Completed))).await;
    node.until("the first turn, acknowledged", |f| acked(f, &tid, 4)).await;

    // The second turn, running when its message is edited.
    client.done("thread.send", json!({ "thread": thread, "text": "Draft the notes" }));
    let second = node.until("the second turn", turn_of).await;
    node.applied(&second.id).await;
    piece(&mut node, said(&tid, 5, &second)).await;
    piece(&mut node, mark_piece(&tid, 6, started())).await;
    piece(&mut node, text_piece(&tid, 7, 7, false, "The old notes, superseded")).await;
    node.until("the second turn's words, acknowledged", |f| acked(f, &tid, 7)).await;
    wait("the second turn, running", QUICK, || (row(&mut client, &thread)["state"] == "running").then_some(()));

    client.done("thread.edit", json!({ "thread": thread, "message": 5, "text": "Draft the notes for 4.2" }));

    // The node is told to stop the turn that ran.
    let stop = node.until("the stop", |f| match f {
        HubFrame::Interrupt(order) if order.thread == tid => Some(order.clone()),
        _ => None,
    })
    .await;
    node.applied(&stop.id).await;
    piece(&mut node, mark_piece(&tid, 8, ended(TurnOutcome::Interrupted))).await;

    // The new version's first turn: a fresh session, given only what came
    // before the edited message.
    let opening = node.until("the new version's first turn", turn_of).await;
    assert_eq!(opening.message.text, "Draft the notes for 4.2");
    // Its fresh session is opened whole, Memory's instruction last, though
    // the thread's node had the same opening already; nothing rides every
    // turn.
    opened_whole(&opening);
    assert!(second.opening.is_none(), "an unchanged turn of the old version is not opened again");
    let fork = opening.fork.clone().expect("the new version starts its harness afresh");
    assert!(fork.earlier.contains("Write the intro") && fork.earlier.contains("Here is the intro"), "{}", fork.earlier);
    assert!(!fork.earlier.contains("Draft the notes"), "the edited message is not before the edit: {}", fork.earlier);
    assert!(!fork.earlier.contains("superseded"), "the old version's later turn leaked: {}", fork.earlier);
    let versions = wait("the version begun", QUICK, || {
        let r = row(&mut client, &thread);
        r["versions"].as_array().filter(|v| v.iter().any(|v| v["n"] == 2 && v["from"].is_number())).cloned()
    });
    let v1 = versions.iter().find(|v| v["n"] == 1).unwrap();
    let v2 = versions.iter().find(|v| v["n"] == 2).unwrap();
    assert_eq!(v2["edited"], 5);
    assert!(v1["until"].as_u64().unwrap() >= 7, "{versions:?}");
    assert_eq!(v2["from"].as_u64().unwrap(), v1["until"].as_u64().unwrap() + 1, "{versions:?}");

    // The hub stops before the node has the turn, and starts again: the turn
    // is sent again, and still starts the harness afresh with the same fork.
    node.close().await;
    hub.kill();
    hub.start_again();
    let mut client = hub.client();
    let (mut node, _) = StandIn::welcomed(&hub.address(), &id, &key).await;
    let again = node.until("the opening turn, sent again", |f| match f {
        HubFrame::StartTurn(turn) if turn.message.id == opening.message.id => Some(turn.clone()),
        _ => None,
    })
    .await;
    assert_eq!(again.fork.as_ref().map(|f| f.earlier.clone()), Some(fork.earlier.clone()), "the fork was lost across the restart");
    opened_whole(&again);
    node.applied(&again.id).await;
    piece(&mut node, said(&tid, 9, &again)).await;
    piece(&mut node, mark_piece(&tid, 10, started())).await;
    piece(&mut node, mark_piece(&tid, 11, ended(TurnOutcome::Completed))).await;
    node.until("the new version's turn, acknowledged", |f| acked(f, &tid, 11)).await;

    // A later turn of the new version is no fork.
    client.done("thread.send", json!({ "thread": thread, "text": "And the summary" }));
    let later = node.until("a later turn", turn_of).await;
    assert!(later.fork.is_none(), "a later turn of the version started afresh again");
    assert!(later.opening.is_none() && later.turn_rules.is_empty(), "the fresh session has its opening: {later:?}");
    let r = row(&mut client, &thread);
    assert_eq!(r["versions"].as_array().map(Vec::len), Some(2), "{r}");
    node.close().await;
}
