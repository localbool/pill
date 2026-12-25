//! P2-6 (`itm_01M9S6K6814NF6F8RGW6D67CNC`): the hub tells a node, as it
//! makes a thread there, which threads' own folders in the node's state
//! (`<data>/threads/<id>`) the thread may work in: its own and its line's
//! (`CreateThread::folder_threads`, and again with every turn,
//! `StartTurn::folder_threads`), never an unrelated thread's. The node
//! holds the thread's folder to that list wherever it keeps its data.
//!
//! Run with `cargo test -p pill-hub --test hive starter_folder_lineage::`.

use crate::common;

use common::*;
use pill_proto::wire::{CreateThread, HubFrame, StartTurn};
use pill_proto::ThreadId;
use serde_json::json;

/// A turn of `thread`, when a frame is that.
fn turn_of(thread: ThreadId) -> impl FnMut(&HubFrame) -> Option<StartTurn> {
    move |frame| match frame {
        HubFrame::StartTurn(turn) if turn.thread == thread => Some(turn.clone()),
        _ => None,
    }
}

/// The node's making of `thread`, when a frame is that.
fn made(thread: ThreadId) -> impl FnMut(&HubFrame) -> Option<CreateThread> {
    move |frame| match frame {
        HubFrame::CreateThread(create) if create.thread == thread => Some(create.clone()),
        _ => None,
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_thread_is_made_on_its_node_with_its_own_and_its_lines_folders_alone() {
    let scratch = Scratch::new("starter-folder-lineage");
    let hub = HubProcess::start(&scratch.dir, &[FULL_SURFACE, ("PILL_HUB_TICK_MS", "100")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (id, key) = hub.pair("the machine");
    let starter = client.created("thread.create", json!({ "title": "Fix the forecast", "harness": "a-harness" }));
    let tree = format!("~/.pill/node/threads/{starter}/tree");
    let helper = client.created("thread.create", json!({ "title": "Check the totals", "harness": "a-harness", "origin": { "kind": "thread", "thread": starter }, "folder": tree }));
    let stranger = client.created("thread.create", json!({ "title": "Unrelated", "harness": "a-harness" }));
    let (mut node, _) = StandIn::welcomed(&hub.address(), &id, &key).await;

    client.done("thread.send", json!({ "thread": helper, "text": "Add up Q3" }));
    let create: CreateThread = node.until("the helper's making", made(thread_id(&helper))).await;
    assert_eq!(create.folder.as_deref(), Some(tree.as_str()), "the premise: it works in its starter's tree");
    assert_eq!(create.folder_threads, vec![thread_id(&helper), thread_id(&starter)], "its own, then its starter's");
    node.applied(&create.id).await;
    // And its turn says the same line, so a node that made it before it
    // kept one is held to it as the record says now.
    let turn = node.until("the helper's turn", turn_of(thread_id(&helper))).await;
    assert_eq!(turn.folder_threads, Some(vec![thread_id(&helper), thread_id(&starter)]), "every turn says its line");

    client.done("thread.send", json!({ "thread": stranger, "text": "Something else" }));
    let create: CreateThread = node.until("the stranger's making", made(thread_id(&stranger))).await;
    assert_eq!(create.folder_threads, vec![thread_id(&stranger)], "a thread from no other: its own alone");
    assert!(!create.folder_threads.contains(&thread_id(&starter)) && !create.folder_threads.contains(&thread_id(&helper)));
    node.applied(&create.id).await;
    let turn = node.until("the stranger's turn", turn_of(thread_id(&stranger))).await;
    assert_eq!(turn.folder_threads, Some(vec![thread_id(&stranger)]), "a thread from no other: its own alone, said every turn");
}
