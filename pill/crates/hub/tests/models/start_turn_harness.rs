//! B134a: every turn says the harness it runs in. A thread made in one
//! harness that the record moves to another (its role's model changed, a
//! fallback in another harness) is sent its turns in the new harness, never
//! made again, and its first turn there is opened whole: the new harness's
//! session has nothing of the opening the old one was given.
//!
//! The stand-in node takes the hub's handoffs (`cross_harness_handoff`,
//! with `thread_entry`), as every node does since NH-1: a node from before
//! them is never sent a moved thread with history to carry
//! (`cross_harness_handoff.rs` keeps that).
//!
//! Run with `cargo test -p pill-hub --test models start_turn_harness::`.

use crate::common;

use std::time::Duration;

use common::*;
use pill_proto::wire::{HubFrame, NodeFrame, StartTurn, TurnMark, TurnOutcome, CROSS_HARNESS_HANDOFF_FEATURE, THREAD_ENTRY_FEATURE};
use pill_proto::ThreadId;
use serde_json::json;

const QUICK: Duration = Duration::from_secs(20);

/// A node paired and welcomed that takes the hub's handoffs: a turn that
/// moves a thread with history to another harness is sent to it, the
/// history compiled by the hub, never failed for want of a newer node.
async fn handoff_node(hub: &HubProcess) -> StandIn {
    let (id, key) = hub.pair("My laptop");
    match StandIn::hello_full(&hub.address(), &id, &key, None, false, &["durable_steer", THREAD_ENTRY_FEATURE, CROSS_HARNESS_HANDOFF_FEATURE]).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    }
}

/// The thread's next turn sent, and how many times it was made meanwhile.
/// Another thread's are passed over: a project's Project setup discussion
/// runs too.
async fn next_turn(node: &mut StandIn, thread: &ThreadId) -> (StartTurn, usize) {
    let mut made = 0;
    let turn = tokio::time::timeout(
        QUICK,
        node.until("a turn", |frame| match frame {
            HubFrame::StartTurn(turn) if &turn.thread == thread => Some(turn.clone()),
            HubFrame::CreateThread(create) if &create.thread == thread => {
                made += 1;
                None
            }
            _ => None,
        }),
    )
    .await
    .expect("a turn in time");
    (turn, made)
}

/// The node takes the turn, runs it and ends it: its pieces are `seq` and
/// `seq + 1`.
async fn run(node: &mut StandIn, client: &mut Client, thread: &str, turn: &StartTurn, seq: u64) {
    node.applied(&turn.id).await;
    node.send(&NodeFrame::Entry(mark_piece(&turn.thread, seq, started()))).await;
    node.send(&NodeFrame::Entry(mark_piece(&turn.thread, seq + 1, ended(TurnOutcome::Completed)))).await;
    client.at_rest(thread, seq, QUICK);
}

/// As [`run`], the node saying in the turn's start the harness it ran it
/// in (`harness`), as a node does when its harness's session starts.
async fn run_in(node: &mut StandIn, client: &mut Client, thread: &str, turn: &StartTurn, seq: u64, harness: &str) {
    node.applied(&turn.id).await;
    let started = TurnMark::Started { harness: Some(harness.into()), model: None, member: false, grant: None, turn_id: None };
    node.send(&NodeFrame::Entry(mark_piece(&turn.thread, seq, started))).await;
    node.send(&NodeFrame::Entry(mark_piece(&turn.thread, seq + 1, ended(TurnOutcome::Completed)))).await;
    client.at_rest(thread, seq, QUICK);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_thread_its_role_moves_to_another_harness_runs_there_opened_whole_and_back() {
    let scratch = Scratch::new("start-turn-harness");
    let hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    client.harness("a-harness");
    client.harness("b-harness");
    for (model, harness) in [("everyday", "a-harness"), ("elsewhere", "b-harness")] {
        client.done("model.add", json!({ "name": model, "names": { "harnesses": [{ "harness": harness, "name": model }], "providers": [] }, "efforts": [], "accounts": [] }));
    }
    client.done(
        "account.add",
        json!({ "name": "mine", "provider": "a-provider", "kind": "key", "format": "messages", "address": "https://models.invalid", "credential": "a-key", "models": { "everyday": "everyday", "elsewhere": "elsewhere" } }),
    );
    let mut node = handoff_node(&hub).await;
    let (project, role) = client.project_with("Spring launch", json!({ "model": "everyday", "harness": "a-harness" }));
    let thread = client.created("thread.create", json!({ "title": "Plan the launch", "project": project }));
    let id = thread_id(&thread);

    // Its first turn: made in its role's harness, said in that harness, opened.
    client.done("thread.send", json!({ "thread": thread, "text": "First" }));
    let (first, made) = next_turn(&mut node, &id).await;
    assert_eq!((first.thread.clone(), first.message.text.as_str()), (id.clone(), "First"));
    assert_eq!(made, 1, "made once, before its first turn");
    assert_eq!(first.harness.as_deref(), Some("a-harness"), "every turn says its harness");
    assert!(first.opening.is_some(), "a thread's first turn opens it");
    run(&mut node, &mut client, &thread, &first, 1).await;

    // The same harness again: said again, and not opened twice.
    client.done("thread.send", json!({ "thread": thread, "text": "Second" }));
    let (second, made) = next_turn(&mut node, &id).await;
    assert_eq!(made, 0);
    assert_eq!(second.harness.as_deref(), Some("a-harness"));
    assert!(second.opening.is_none(), "the same harness has its opening: {:?}", second.opening);
    run(&mut node, &mut client, &thread, &second, 3).await;

    // Its role moves to a model in another harness: the thread already made
    // is not made again, its turn says the new harness with the new model,
    // and is opened whole there.
    client.done("role.update", json!({ "role": role, "model": "elsewhere", "harness": "b-harness" }));
    client.done("thread.send", json!({ "thread": thread, "text": "Third" }));
    let (third, made) = next_turn(&mut node, &id).await;
    assert_eq!(made, 0, "a thread already made is moved by its turn, never made again");
    assert_eq!(third.harness.as_deref(), Some("b-harness"), "the turn says the harness the record moved it to");
    assert_eq!(third.model.as_deref(), Some("elsewhere"), "with the model that runs there");
    assert!(third.opening.is_some(), "a new harness's session is opened whole");
    run(&mut node, &mut client, &thread, &third, 5).await;
    let (row, _) = client.thread(&thread);
    assert_eq!((row["model"].as_str(), row["harness"].as_str()), (Some("elsewhere"), Some("b-harness")), "{row}");

    // Settled there: not opened again.
    client.done("thread.send", json!({ "thread": thread, "text": "Fourth" }));
    let (fourth, _) = next_turn(&mut node, &id).await;
    assert_eq!(fourth.harness.as_deref(), Some("b-harness"));
    assert!(fourth.opening.is_none(), "{:?}", fourth.opening);
    run(&mut node, &mut client, &thread, &fourth, 7).await;

    // And back: the first harness again, opened whole again.
    client.done("role.update", json!({ "role": role, "model": "everyday", "harness": "a-harness" }));
    client.done("thread.send", json!({ "thread": thread, "text": "Fifth" }));
    let (fifth, made) = next_turn(&mut node, &id).await;
    assert_eq!(made, 0);
    assert_eq!((fifth.harness.as_deref(), fifth.model.as_deref()), (Some("a-harness"), Some("everyday")));
    assert!(fifth.opening.is_some(), "back in the first harness, opened whole");
    run(&mut node, &mut client, &thread, &fifth, 9).await;
}

/// A turn moved to another harness that its node refuses never reaches the
/// new harness: the next turn there is still opened whole, not taken as
/// already given the opening.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_moved_turn_the_node_refused_is_opened_whole_when_it_runs() {
    let scratch = Scratch::new("start-turn-harness-refused");
    let hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    client.harness("a-harness");
    client.harness("b-harness");
    for (model, harness) in [("everyday", "a-harness"), ("elsewhere", "b-harness")] {
        client.done("model.add", json!({ "name": model, "names": { "harnesses": [{ "harness": harness, "name": model }], "providers": [] }, "efforts": [], "accounts": [] }));
    }
    client.done(
        "account.add",
        json!({ "name": "mine", "provider": "a-provider", "kind": "key", "format": "messages", "address": "https://models.invalid", "credential": "a-key", "models": { "everyday": "everyday", "elsewhere": "elsewhere" } }),
    );
    let mut node = handoff_node(&hub).await;
    let (project, role) = client.project_with("Spring launch", json!({ "model": "everyday", "harness": "a-harness" }));
    let thread = client.created("thread.create", json!({ "title": "Plan the launch", "project": project }));
    let id = thread_id(&thread);

    client.done("thread.send", json!({ "thread": thread, "text": "First" }));
    let (first, _) = next_turn(&mut node, &id).await;
    assert!(first.opening.is_some());
    run(&mut node, &mut client, &thread, &first, 1).await;

    // Moved, and the node refuses the turn (the new harness is not on it).
    client.done("role.update", json!({ "role": role, "model": "elsewhere", "harness": "b-harness" }));
    client.done("thread.send", json!({ "thread": thread, "text": "Second" }));
    let (refused, _) = next_turn(&mut node, &id).await;
    assert_eq!(refused.harness.as_deref(), Some("b-harness"));
    assert!(refused.opening.is_some());
    node.send(&NodeFrame::Applied(pill_proto::wire::Applied { id: refused.id.clone(), ok: false, error: Some("the harness b-harness is not on this node".into()), stopped: false, rotated: false })).await;
    wait("the refused turn, ended", QUICK, || {
        let (row, _) = client.thread(&thread);
        (row["last_turn"]["how"] == "failed" && row["state"] != "running").then_some(())
    });

    // Asked again (its message still queued): opened whole, as the new
    // harness was never given the opening.
    client.done("thread.send", json!({ "thread": thread, "text": "Again" }));
    let (again, _) = next_turn(&mut node, &id).await;
    assert_eq!(again.harness.as_deref(), Some("b-harness"));
    assert!(again.opening.is_some(), "never taken as given to a harness that refused it");
}

/// The live wedge (B134a, P2-1): a hub before this fix already started the
/// thread on its new harness (`runs_on` says it), while its node, which
/// never moved, ran every turn in the harness it was made in and said so in
/// each turn's start. The first turn that reaches the new harness starts a
/// session there with nothing of the opening: it is opened whole, though
/// the hub's own `runs_on` never changed. Settled there, it is not opened
/// again.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_thread_its_node_held_in_another_harness_heals_opened_whole() {
    let scratch = Scratch::new("start-turn-harness-wedged");
    let hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    client.harness("a-harness");
    client.harness("b-harness");
    client.done("model.add", json!({ "name": "everyday", "names": { "harnesses": [{ "harness": "a-harness", "name": "everyday" }], "providers": [] }, "efforts": [], "accounts": [] }));
    client.done(
        "account.add",
        json!({ "name": "mine", "provider": "a-provider", "kind": "key", "format": "messages", "address": "https://models.invalid", "credential": "a-key", "models": { "everyday": "everyday" } }),
    );
    let mut node = handoff_node(&hub).await;
    let (project, _role) = client.project_with("Spring launch", json!({ "model": "everyday", "harness": "a-harness" }));
    let thread = client.created("thread.create", json!({ "title": "Plan the launch", "project": project }));
    let id = thread_id(&thread);

    // Its first turn, on `a-harness` by the hub's word, opened: the node,
    // wedged, runs it in `b-harness` and says so.
    client.done("thread.send", json!({ "thread": thread, "text": "First" }));
    let (first, _) = next_turn(&mut node, &id).await;
    assert_eq!(first.harness.as_deref(), Some("a-harness"));
    assert!(first.opening.is_some());
    run_in(&mut node, &mut client, &thread, &first, 1, "b-harness").await;

    // The hub's `runs_on` says `a-harness` again; the node said `b-harness`:
    // the turn that reaches `a-harness` is opened whole.
    client.done("thread.send", json!({ "thread": thread, "text": "Second" }));
    let (second, _) = next_turn(&mut node, &id).await;
    assert_eq!(second.harness.as_deref(), Some("a-harness"));
    assert!(second.opening.is_some(), "a session the node starts in a harness it never ran the thread in is opened whole");
    run_in(&mut node, &mut client, &thread, &second, 3, "a-harness").await;

    // Healed: the node ran it where the hub said, so it is not opened again.
    client.done("thread.send", json!({ "thread": thread, "text": "Third" }));
    let (third, _) = next_turn(&mut node, &id).await;
    assert_eq!(third.harness.as_deref(), Some("a-harness"));
    assert!(third.opening.is_none(), "{:?}", third.opening);
    run(&mut node, &mut client, &thread, &third, 5).await;

    // A start the node said nothing of is stamped with the hub's harness:
    // still settled.
    client.done("thread.send", json!({ "thread": thread, "text": "Fourth" }));
    let (fourth, _) = next_turn(&mut node, &id).await;
    assert!(fourth.opening.is_none(), "{:?}", fourth.opening);
}
