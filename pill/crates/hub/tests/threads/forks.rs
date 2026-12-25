//! A member forks a thread, through the hub, with a stand-in node: the new
//! thread reads whole the moment it is made (its source's conversation
//! copied in, numbered from 1), its node makes it numbered after that
//! copy, its first turn is given the conversation it was forked with (once:
//! a later turn is no carryover), and a fork the copy cannot be made for
//! leaves nothing behind.
//!
//! Run with `cargo test -p pill-hub --test threads forks::`.

use crate::common;

use std::time::Duration;

use common::*;
use pill_proto::transcript::EntryBody;
use pill_proto::wire::{Applied, EntryFrame, HubFrame, NodeFrame, StartTurn, TurnMark, TurnOutcome, CREATE_BASE_FEATURE};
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

async fn piece(node: &mut StandIn, piece: EntryFrame) {
    node.send(&pill_proto::wire::NodeFrame::Entry(piece)).await;
}

fn row(client: &mut Client, thread: &str) -> Value {
    client.get("row", json!({ "kind": "thread", "id": thread }))["row"].clone()
}

/// A node of this build: it numbers a thread it makes after the base it is
/// given (`create_base`).
async fn welcomed(address: &str, id: &str, key: &str) -> StandIn {
    match StandIn::hello_full(address, id, key, None, false, &["durable_steer", CREATE_BASE_FEATURE]).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    }
}

/// The fork's frames on `node`: its making and its turns.
fn fork_turn(fid: &ThreadId) -> impl FnMut(&HubFrame) -> Option<StartTurn> + '_ {
    move |f| match f {
        HubFrame::StartTurn(turn) if &turn.thread == fid => Some(turn.clone()),
        _ => None,
    }
}

/// A source thread with one finished turn on `node`, and its fork, whole.
async fn source_and_fork(client: &mut Client, node: &mut StandIn) -> (String, ThreadId, String, ThreadId) {
    let thread = client.created("thread.create", json!({ "title": "Release notes", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Write the intro" }));
    let create = node.until("the thread's making", |f| match f {
        HubFrame::CreateThread(c) if c.thread == tid => Some(c.clone()),
        _ => None,
    })
    .await;
    node.applied(&create.id).await;
    let first = node.until("the first turn", turn_of).await;
    node.applied(&first.id).await;
    piece(node, said(&tid, 1, &first)).await;
    piece(node, mark_piece(&tid, 2, started())).await;
    piece(node, text_piece(&tid, 3, 3, false, "Pill ships forks.")).await;
    piece(node, mark_piece(&tid, 4, ended(TurnOutcome::Completed))).await;
    node.until("the first turn, acknowledged", |f| acked(f, &tid, 4)).await;
    wait("the source at rest", QUICK, || (row(client, &thread)["state"] != "running").then_some(()));
    let fork = client.created("thread.fork", json!({ "thread": thread }));
    let fid = thread_id(&fork);
    (thread, tid, fork, fid)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_fork_reads_whole_at_once_and_its_first_turn_carries_its_conversation_over_once() {
    let scratch = Scratch::new("forks");
    let hub = HubProcess::start(&scratch.dir, &[FULL_SURFACE, ("PILL_HUB_TICK_MS", "100")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (id, key) = hub.pair("the machine");
    let thread = client.created("thread.create", json!({ "title": "Release notes", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Write the intro" }));
    let mut node = welcomed(&hub.address(), &id, &key).await;
    let create = node.until("the thread's making", |f| match f {
        HubFrame::CreateThread(c) if c.thread == tid => Some(c.clone()),
        _ => None,
    })
    .await;
    assert_eq!(create.base, 0, "a thread made fresh starts at the start");
    node.applied(&create.id).await;

    // The source's one turn: the member's words, a reply streamed in two
    // pieces, the end.
    let first = node.until("the first turn", turn_of).await;
    node.applied(&first.id).await;
    piece(&mut node, said(&tid, 1, &first)).await;
    piece(&mut node, mark_piece(&tid, 2, started())).await;
    piece(&mut node, text_piece(&tid, 3, 3, true, "Here is the intro:\n")).await;
    piece(&mut node, text_piece(&tid, 4, 3, false, "Pill ships forks.")).await;
    piece(&mut node, mark_piece(&tid, 5, ended(TurnOutcome::Completed))).await;
    node.until("the first turn, acknowledged", |f| acked(f, &tid, 5)).await;
    wait("the source at rest", QUICK, || (row(&mut client, &thread)["state"] != "running").then_some(()));

    // A piece past the source's end: refused, nothing made.
    let threads_before = client.get("rows", json!({ "kind": "thread" })).as_array().map(Vec::len);
    let refused = client.cmd("thread.fork", json!({ "thread": thread, "upto": 99 })).expect_err("a piece past the end");
    assert!(refused.to_string().contains("past the end"), "{refused}");
    assert_eq!(client.get("rows", json!({ "kind": "thread" })).as_array().map(Vec::len), threads_before, "no thread was made");

    // Forked whole: the new thread holds the conversation the moment it is
    // made, numbered from 1, the source untouched.
    let fork = client.created("thread.fork", json!({ "thread": thread }));
    let fid = thread_id(&fork);
    let copied = client.list(&fork);
    assert_eq!(copied.iter().map(|p| p.seq).collect::<Vec<_>>(), (1..=5).collect::<Vec<_>>());
    assert!(copied.iter().all(|p| p.thread == fid));
    assert_eq!(messages(&copied), ["Write the intro"]);
    assert!(joined(&copied).iter().any(|words| words.contains("Pill ships forks.")), "{:?}", joined(&copied));
    assert!(matches!(copied.last().and_then(|p| p.turn.as_ref()), Some(TurnMark::Ended { .. })));
    assert_eq!(client.list(&thread).len(), 5, "the source is as it was");
    let r = row(&mut client, &fork);
    assert_eq!(r["parent"]["as"], "fork");
    assert_eq!(r["parent"]["thread"], thread.as_str());
    assert_eq!(r["title"], "Release notes (fork)");
    // Its row says its last line and time before its first turn.
    assert_eq!(r["last_seq"], 5, "{r}");
    assert_eq!(r["last_line"], "Pill ships forks.", "{r}");
    assert!(r["last_at"].is_number(), "{r}");

    // Its first message makes it on the node numbered after the copy, and
    // its first turn is given the conversation it was forked with.
    client.done("thread.send", json!({ "thread": fork, "text": "Now the outro" }));
    let made = node.until("the fork's making", |f| match f {
        HubFrame::CreateThread(c) if c.thread == fid => Some(c.clone()),
        _ => None,
    })
    .await;
    assert_eq!(made.base, 5, "numbered after the copy");
    assert_eq!(made.title, "Release notes (fork)", "the fork keeps its name");
    node.applied(&made.id).await;
    let opening = node.until("the fork's first turn", |f| match f {
        HubFrame::StartTurn(turn) if turn.thread == fid => Some(turn.clone()),
        _ => None,
    })
    .await;
    assert_eq!(opening.message.text, "Now the outro");
    let carried = opening.fork.clone().expect("the fork's first turn is given its conversation");
    assert!(carried.carryover, "given as the conversation so far, never as an edit");
    assert!(carried.earlier.contains("Write the intro") && carried.earlier.contains("Pill ships forks."), "{}", carried.earlier);
    assert!(opening.opening.is_some(), "a fresh session is opened whole");
    node.applied(&opening.id).await;
    piece(&mut node, said(&fid, 6, &opening)).await;
    piece(&mut node, mark_piece(&fid, 7, started())).await;
    piece(&mut node, text_piece(&fid, 8, 8, false, "Here is the outro")).await;
    piece(&mut node, mark_piece(&fid, 9, ended(TurnOutcome::Completed))).await;
    node.until("the fork's turn, acknowledged after the copy", |f| acked(f, &fid, 9)).await;
    let list = client.list(&fork);
    assert_eq!(list.iter().map(|p| p.seq).collect::<Vec<_>>(), (1..=9).collect::<Vec<_>>(), "no gap and nothing dropped");
    assert_eq!(messages(&list), ["Write the intro", "Now the outro"]);

    // A later turn of the fork is no carryover: its session has it.
    client.done("thread.send", json!({ "thread": fork, "text": "And the summary" }));
    let later = node.until("the fork's later turn", |f| match f {
        HubFrame::StartTurn(turn) if turn.thread == fid => Some(turn.clone()),
        _ => None,
    })
    .await;
    assert!(later.fork.is_none(), "the carryover was given once: {later:?}");

    // Forked from the member's message alone: one piece, the turn after it
    // left out.
    let short = client.created("thread.fork", json!({ "thread": thread, "upto": 1 }));
    let list = client.list(&short);
    assert_eq!(list.len(), 1, "{list:?}");
    assert_eq!(messages(&list), ["Write the intro"]);
    assert_eq!(row(&mut client, &short)["forked_from_seq"], 1);
    node.close().await;
}

/// A node from before `create_base` would number a fork from 1, and what its
/// first turn says would land on the copy and be lost: the fork is never
/// made there, and its turn says why, plainly, naming the machine.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_fork_waits_for_its_machine_to_be_updated() {
    let scratch = Scratch::new("forks-old-node");
    let hub = HubProcess::start(&scratch.dir, &[FULL_SURFACE, ("PILL_HUB_TICK_MS", "100"), ("PILL_HUB_NO_NODE_MS", "1500")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (id, key) = hub.pair("the machine");
    // A node of before: it knows nothing of `create_base`.
    let (mut node, _) = StandIn::welcomed(&hub.address(), &id, &key).await;
    let (_, _, fork, fid) = source_and_fork(&mut client, &mut node).await;

    client.done("thread.send", json!({ "thread": fork, "text": "Now the outro" }));
    let reason = wait("the fork's turn, refused with why", QUICK, || {
        let r = row(&mut client, &fork);
        r["last_turn"]["reason"].as_str().filter(|why| why.contains("update Pill on")).map(str::to_owned)
    });
    assert!(reason.ends_with("to run a forked thread") && !reason.contains("its machine"), "names the machine: {reason}");
    // Nothing of it reached the node: never made there, no turn.
    while let Ok(frame) = node.next(Duration::from_millis(300)).await {
        match frame {
            HubFrame::CreateThread(c) => assert_ne!(c.thread, fid, "a fork is never made on a node from before"),
            HubFrame::StartTurn(t) => assert_ne!(t.thread, fid, "nor given a turn there"),
            _ => {}
        }
    }
    node.close().await;
}

/// A fork's first turn refused (its node said no) leaves the conversation
/// owed: the next turn is given it, once, and the turn after that not.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_forks_first_turn_refused_is_given_the_conversation_again_once() {
    let scratch = Scratch::new("forks-refused");
    let hub = HubProcess::start(&scratch.dir, &[FULL_SURFACE, ("PILL_HUB_TICK_MS", "100")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (id, key) = hub.pair("the machine");
    let mut node = welcomed(&hub.address(), &id, &key).await;
    let (_, _, fork, fid) = source_and_fork(&mut client, &mut node).await;

    client.done("thread.send", json!({ "thread": fork, "text": "Now the outro" }));
    let made = node.until("the fork's making", |f| match f {
        HubFrame::CreateThread(c) if c.thread == fid => Some(c.clone()),
        _ => None,
    })
    .await;
    assert_eq!(made.base, 4);
    node.applied(&made.id).await;
    let refused = node.until("the fork's first turn", fork_turn(&fid)).await;
    assert!(refused.fork.as_ref().is_some_and(|f| f.carryover), "{refused:?}");
    node.send(&NodeFrame::Applied(Applied { id: refused.id.clone(), ok: false, error: Some("the harness could not start".into()), stopped: false, rotated: false })).await;
    // Refused, its message waits at the head of the queue until something
    // changes: the next message is sent once the hub has heard the refusal,
    // so it is that change.
    wait("the refused turn, over", QUICK, || {
        let r = row(&mut client, &fork);
        (r["state"] != "running" && r["last_turn"]["how"] == "failed").then_some(())
    });

    // Its message stays queued: run again, the turn is given the
    // conversation.
    client.done("thread.send", json!({ "thread": fork, "text": "Try the outro again" }));
    let again = node.until("the fork's turn, again", fork_turn(&fid)).await;
    let carried = again.fork.clone().expect("a refused first turn leaves the conversation owed");
    assert!(carried.carryover && carried.earlier.contains("Write the intro") && carried.earlier.contains("Pill ships forks."), "{}", carried.earlier);
    node.applied(&again.id).await;
    piece(&mut node, said(&fid, 5, &again)).await;
    piece(&mut node, mark_piece(&fid, 6, started())).await;
    piece(&mut node, mark_piece(&fid, 7, ended(TurnOutcome::Completed))).await;
    node.until("the fork's turn, acknowledged", |f| acked(f, &fid, 7)).await;

    // Taken once: never again. (What is still queued behind it runs next.)
    client.done("thread.send", json!({ "thread": fork, "text": "And the summary" }));
    let later = node.until("a later turn", fork_turn(&fid)).await;
    assert!(later.fork.is_none(), "given once: {later:?}");
    node.close().await;
}
