//! A thread rewound to a member's message, through the hub, with a stand-in
//! node (Track 1A): the preview read as the thread's version shows it, a
//! steer told apart from a turn's opening message, files put back by the
//! node only for the member or the thread itself, a conflict refused with
//! its paths until confirmed, and every case the record would refuse
//! refused before the node is asked.
//!
//! Run with `cargo test -p pill-hub --test threads rewinds::`.

use crate::common;

use std::time::Duration;

use common::*;
use pill_proto::transcript::{EntryBody, MessageFile, MessageFrom};
use pill_proto::wire::{EntryFrame, HubFrame, NodeFrame, RewindFile, RewindFrame, RewindOrder, StartTurn, TurnOutcome};
use pill_proto::{Rejected, ThreadId};
use serde_json::{json, Value};

fn turn_of(frame: &HubFrame) -> Option<StartTurn> {
    match frame {
        HubFrame::StartTurn(turn) => Some(turn.clone()),
        _ => None,
    }
}

fn rewind_of(frame: &HubFrame) -> Option<RewindOrder> {
    match frame {
        HubFrame::Rewind(order) => Some(order.clone()),
        _ => None,
    }
}

/// A member's message as the transcript keeps it, carrying `files`.
fn said(thread: &ThreadId, seq: u64, from: &MessageFrom, text: &str, files: Vec<MessageFile>) -> EntryFrame {
    EntryFrame { entry: Some(EntryBody::Message { from: from.clone(), text: text.into(), mentions: Vec::new(), files, via: None, in_app: false, via_from: None, sender_name: None, attached: None }), ..text_piece(thread, seq, seq, false, "") }
}

async fn pieces(node: &mut StandIn, thread: &ThreadId, list: Vec<EntryFrame>) {
    let last = list.last().map(|piece| piece.seq).unwrap_or(0);
    for piece in list {
        node.send(&NodeFrame::Entry(piece)).await;
    }
    node.until("the pieces, acknowledged", |f| acked(f, thread, last)).await;
}

/// A whole turn: the opening message at `at`, its start, a reply, its end.
async fn whole_turn(node: &mut StandIn, thread: &ThreadId, turn: &StartTurn, at: u64, files: Vec<MessageFile>) {
    node.applied(&turn.id).await;
    pieces(
        node,
        thread,
        vec![
            said(thread, at, &turn.message.from, &turn.message.text, files),
            mark_piece(thread, at + 1, started()),
            text_piece(thread, at + 2, at + 2, false, "Done"),
            mark_piece(thread, at + 3, ended(TurnOutcome::Completed)),
        ],
    )
    .await;
}

/// A command sent off the test's own task, so the stand-in can answer what
/// the hub asks it meanwhile.
fn command_soon(mut client: Client, name: &'static str, args: Value) -> tokio::task::JoinHandle<(Client, Result<Value, Value>)> {
    tokio::task::spawn_blocking(move || {
        let answer = client.cmd(name, args);
        (client, answer)
    })
}

fn preview(client: &mut Client, thread: &str, message_seq: u64) -> Result<Value, Value> {
    client.try_get("read", json!({ "name": "thread.rewind_preview", "args": { "thread": thread, "message_seq": message_seq } }))
}

fn preview_soon(mut client: Client, thread: String, message_seq: u64) -> tokio::task::JoinHandle<(Client, Result<Value, Value>)> {
    tokio::task::spawn_blocking(move || {
        let answer = preview(&mut client, &thread, message_seq);
        (client, answer)
    })
}

const QUICK: Duration = Duration::from_millis(800);

/// No `Rewind` reaches the node within a moment.
async fn no_rewind(node: &mut StandIn) {
    let until = tokio::time::Instant::now() + QUICK;
    while let Some(left) = until.checked_duration_since(tokio::time::Instant::now()) {
        match node.next(left).await {
            Ok(HubFrame::Rewind(order)) => panic!("the node was asked to rewind: {order:?}"),
            Ok(_) => {}
            Err(_) => return,
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_rewind_reads_the_version_refuses_what_the_record_would_and_puts_files_back_only_when_safe() {
    let scratch = Scratch::new("rewinds");
    let hub = HubProcess::start(&scratch.dir, &[FULL_SURFACE, ("PILL_HUB_TICK_MS", "100")]);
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
    let first = node.until("the first turn", turn_of).await;
    whole_turn(&mut node, &tid, &first, 1, Vec::new()).await;
    client.done("thread.send", json!({ "thread": thread, "text": "Draft the notes" }));
    let second = node.until("the second turn", turn_of).await;
    let carried = MessageFile { id: "att_01ARZ3NDEKTSV4RRFFQ69G5FAV".parse().unwrap(), name: "brief.pdf".into(), mime: "application/pdf".into() };
    whole_turn(&mut node, &tid, &second, 5, vec![carried.clone()]).await;

    // The preview: the node reads the files, the hub counts the turns.
    let asking = preview_soon(client, thread.clone(), 5);
    let read = node
        .until("the preview's read", |f| match f {
            HubFrame::ReadRewind(read) => Some(read.clone()),
            _ => None,
        })
        .await;
    assert_eq!((read.message_seq, read.version), (5, Some(1)), "{read:?}");
    let page = RewindFile { path: "page.ts".into(), status: "modified".into(), additions: 1, deletions: 1, external_conflict: true };
    node.send(&NodeFrame::Rewind(RewindFrame { has_git_checkpoints: true, checkpoint_turns: 1, affected_files: vec![page.clone()], ..RewindFrame::to(read.id.clone(), tid.clone()) })).await;
    let (back, said) = asking.await.unwrap();
    client = back;
    let said = said.unwrap_or_else(|refused| panic!("{refused}"));
    assert_eq!(said["turns_to_drop"], 1, "{said}");
    assert_eq!(said["checkpoint_turns"], 1, "{said}");
    assert_eq!(said["turns_without_checkpoints"], 0, "{said}");
    assert_eq!(said["affected_files"][0]["external_conflict"], true, "{said}");
    assert_eq!(said["harness_rewind_mode"], "fresh_session", "{said}");
    assert!(said["restore_unavailable"].is_null(), "{said}");

    // Refused before the node is asked: a version the thread lacks, a piece
    // no member's message.
    let refused = client.cmd("thread.rewind", json!({ "thread": thread, "message_seq": 5, "restore_files": true, "version": 7 })).unwrap_err();
    assert!(refused.to_string().contains("no version 7"), "{refused}");
    let refused = client.cmd("thread.rewind", json!({ "thread": thread, "message_seq": 6, "restore_files": true })).unwrap_err();
    assert!(refused.to_string().contains("no message a member sent"), "{refused}");
    no_rewind(&mut node).await;

    // Another thread may not put this one's files back.
    let someone = client.created("thread.create", json!({ "title": "Someone else", "harness": "a-harness" }));
    client.done("thread.send", json!({ "thread": someone, "text": "Hello" }));
    let other_turn = node.until("the other thread's turn", turn_of).await;
    node.applied(&other_turn.id).await;
    let mut other = Client::connect(&hub.socket(), json!({ "kind": "thread", "token": other_turn.token }));
    let refused = other.cmd("thread.rewind", json!({ "thread": thread, "message_seq": 5, "restore_files": true })).unwrap_err();
    assert!(!refused.to_string().is_empty(), "{refused}");
    no_rewind(&mut node).await;

    // A conflict: refused with its paths, the conversation as it was.
    let asking = command_soon(client, "thread.rewind", json!({ "thread": thread, "message_seq": 5, "restore_files": true }));
    let order = node.until("the rewind", rewind_of).await;
    assert!(order.restore_files && !order.confirm_conflicts && order.undo.is_none(), "{order:?}");
    assert_eq!(order.version, Some(1));
    node.send(&NodeFrame::Rewind(RewindFrame { has_git_checkpoints: true, conflicts: vec!["page.ts".into()], affected_files: vec![page.clone()], ..RewindFrame::to(order.id.clone(), tid.clone()) })).await;
    let (back, refused) = asking.await.unwrap();
    client = back;
    let refused = refused.unwrap_err().to_string();
    assert!(refused.contains("page.ts") && refused.contains("confirm_conflicts"), "{refused}");
    let row = client.get("row", json!({ "kind": "thread", "id": thread }))["row"].clone();
    assert!(row["versions"].as_array().is_none_or(|versions| versions.len() <= 1), "no version made: {row}");

    // Confirmed: put back, the words and their file given back.
    let asking = command_soon(client, "thread.rewind", json!({ "thread": thread, "message_seq": 5, "restore_files": true, "confirm_conflicts": true }));
    let order = node.until("the confirmed rewind", rewind_of).await;
    assert!(order.confirm_conflicts, "{order:?}");
    node.send(&NodeFrame::Rewind(RewindFrame { has_git_checkpoints: true, checkpoint_turns: 1, restored: vec!["page.ts".into()], safety_ref: Some("refs/pill/checkpoints/x/safety-1".into()), affected_files: vec![page], ..RewindFrame::to(order.id.clone(), tid.clone()) })).await;
    let (back, done) = asking.await.unwrap();
    client = back;
    let done = done.unwrap_or_else(|refused| panic!("{refused}"));
    let output = &done["output"];
    assert_eq!(output["text"], "Draft the notes", "{done}");
    assert_eq!(output["files"][0]["name"], "brief.pdf", "{done}");
    assert_eq!(output["restored"][0], "page.ts", "{done}");
    assert_eq!(output["checkpoint_turns"], 1, "{done}");

    // The rewound version waits for its first turn: a preview reads its
    // parent, which shows both turns from piece 1 on.
    let asking = preview_soon(client, thread.clone(), 1);
    let read = node
        .until("the second preview's read", |f| match f {
            HubFrame::ReadRewind(read) => Some(read.clone()),
            _ => None,
        })
        .await;
    assert_eq!(read.version, Some(1), "a waiting version is read as its parent: {read:?}");
    node.send(&NodeFrame::Rewind(RewindFrame::to(read.id.clone(), tid.clone()))).await;
    let (back, said) = asking.await.unwrap();
    client = back;
    let said = said.unwrap_or_else(|refused| panic!("{refused}"));
    assert_eq!(said["turns_to_drop"], 2, "{said}");
    assert_eq!(said["restore_unavailable"], "no_checkpoints", "{said}");

    // Archived: refused, the node never asked.
    client.done("thread.archive", json!({ "thread": thread }));
    let refused = client.cmd("thread.rewind", json!({ "thread": thread, "message_seq": 1, "restore_files": true })).unwrap_err();
    assert!(refused.to_string().contains("archived"), "{refused}");
    no_rewind(&mut node).await;
    let _ = client;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_steer_rewinds_the_conversation_alone() {
    let scratch = Scratch::new("rewinds-steer");
    let hub = HubProcess::start(&scratch.dir, &[FULL_SURFACE, ("PILL_HUB_TICK_MS", "100")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (id, key) = hub.pair("the machine");
    let thread = client.created("thread.create", json!({ "title": "Steered", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Start the long work" }));
    let (mut node, _) = StandIn::welcomed(&hub.address(), &id, &key).await;
    let create = node.until("the thread's making", |f| match f {
        HubFrame::CreateThread(c) => Some(c.clone()),
        _ => None,
    })
    .await;
    node.applied(&create.id).await;
    let turn = node.until("the turn", turn_of).await;
    node.applied(&turn.id).await;
    let from = turn.message.from.clone();
    pieces(
        &mut node,
        &tid,
        vec![
            said(&tid, 1, &from, "Start the long work", Vec::new()),
            mark_piece(&tid, 2, started()),
            text_piece(&tid, 3, 3, false, "Working"),
            said(&tid, 4, &from, "Now say this instead", Vec::new()),
            text_piece(&tid, 5, 5, false, "Said"),
            mark_piece(&tid, 6, ended(TurnOutcome::Completed)),
        ],
    )
    .await;

    // The steer's preview: no files of its own; the opening message's has.
    let seen = preview(&mut client, &thread, 4).unwrap_or_else(|refused| panic!("{refused}"));
    assert_eq!(seen["restore_unavailable"], "steer", "{seen}");
    assert_eq!(seen["has_git_checkpoints"], false, "{seen}");
    let refused = client.cmd("thread.rewind", json!({ "thread": thread, "message_seq": 4, "restore_files": true })).unwrap_err();
    assert!(refused.to_string().contains("steer"), "{refused}");
    no_rewind(&mut node).await;
    // The conversation alone: its node still stops the turn and keeps what
    // it holds, but is asked to put no file back.
    let asking = command_soon(client, "thread.rewind", json!({ "thread": thread, "message_seq": 4 }));
    let order = node.until("the chat-only rewind", rewind_of).await;
    assert!(!order.restore_files && order.undo.is_none(), "{order:?}");
    node.send(&NodeFrame::Rewind(RewindFrame::to(order.id.clone(), tid.clone()))).await;
    let (back, done) = asking.await.unwrap();
    client = back;
    let done = done.unwrap_or_else(|refused| panic!("{refused}"));
    assert_eq!(done["output"]["text"], "Now say this instead", "{done}");
    assert_eq!(done["output"]["has_git_checkpoints"], false, "{done}");
    assert_eq!((done["output"]["checkpoint_turns"].as_u64(), done["output"]["turns_without_checkpoints"].as_u64()), (Some(0), Some(0)), "nothing of the files is counted: {done}");

    // A steer into a turn another thread opened is a steer all the same.
    let opened = client.created("thread.create", json!({ "title": "Opened by a thread", "harness": "a-harness" }));
    let oid = thread_id(&opened);
    client.done("thread.send", json!({ "thread": opened, "text": "Hello" }));
    let turn = node.until("the other turn", turn_of).await;
    node.applied(&turn.id).await;
    let peer = MessageFrom::Thread { thread: tid.clone() };
    pieces(
        &mut node,
        &oid,
        vec![
            said(&oid, 1, &peer, "Look at this for me", Vec::new()),
            mark_piece(&oid, 2, started()),
            said(&oid, 3, &turn.message.from, "And this too", Vec::new()),
            mark_piece(&oid, 4, ended(TurnOutcome::Completed)),
        ],
    )
    .await;
    let seen = preview(&mut client, &opened, 3).unwrap_or_else(|refused| panic!("{refused}"));
    assert_eq!(seen["restore_unavailable"], "steer", "{seen}");
}

/// A thread with two whole turns on a stand-in node: the first message at
/// 1, the second at 5.
async fn two_turns(hub: &HubProcess, client: &mut Client, title: &str) -> (String, ThreadId, StandIn) {
    client.harness("a-harness");
    let (id, key) = hub.pair("the machine");
    let thread = client.created("thread.create", json!({ "title": title, "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Write the intro" }));
    let (mut node, _) = StandIn::welcomed(&hub.address(), &id, &key).await;
    let create = node.until("the thread's making", |f| match f {
        HubFrame::CreateThread(c) => Some(c.clone()),
        _ => None,
    })
    .await;
    node.applied(&create.id).await;
    let first = node.until("the first turn", turn_of).await;
    whole_turn(&mut node, &tid, &first, 1, Vec::new()).await;
    client.done("thread.send", json!({ "thread": thread, "text": "Draft the notes" }));
    let second = node.until("the second turn", turn_of).await;
    whole_turn(&mut node, &tid, &second, 5, Vec::new()).await;
    (thread, tid, node)
}

/// Review 3 R3-P1-1: a rewind of the conversation alone never needs the
/// thread's machine. Its node refusing, never answering, or away: the
/// conversation is rewound all the same, and nothing of the files counted.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_chat_only_rewind_never_waits_on_its_machine() {
    let scratch = Scratch::new("rewinds-chat-only");
    let hub = HubProcess::start(&scratch.dir, &[FULL_SURFACE, ("PILL_HUB_TICK_MS", "100")]);
    let mut client = hub.client();
    let (thread, tid, mut node) = two_turns(&hub, &mut client, "Chat only").await;
    let output_ok = |done: &Value| {
        assert_eq!(done["output"]["has_git_checkpoints"], false, "{done}");
        assert_eq!((done["output"]["checkpoint_turns"].as_u64(), done["output"]["turns_without_checkpoints"].as_u64()), (Some(0), Some(0)), "{done}");
    };

    // Its node refuses (an older one, a turn that would not stop, a busy one).
    let asking = command_soon(client, "thread.rewind", json!({ "thread": thread, "message_seq": 5 }));
    let order = node.until("the chat-only rewind", rewind_of).await;
    assert!(!order.restore_files, "{order:?}");
    node.send(&NodeFrame::Rewind(RewindFrame { error: Some("the thread's turn did not stop in time".into()), rolled_back: true, ..RewindFrame::to(order.id.clone(), tid.clone()) })).await;
    let (back, done) = asking.await.unwrap();
    client = back;
    let done = done.unwrap_or_else(|refused| panic!("a node's refusal never refuses the conversation's rewind: {refused}"));
    assert_eq!(done["output"]["text"], "Draft the notes", "{done}");
    output_ok(&done);

    // Its node never answers: rewound once the short wait is over.
    let asked = std::time::Instant::now();
    let asking = command_soon(client, "thread.rewind", json!({ "thread": thread, "message_seq": 1 }));
    let order = node.until("the unanswered chat-only rewind", rewind_of).await;
    assert!(!order.restore_files, "{order:?}");
    let (back, done) = asking.await.unwrap();
    client = back;
    let done = done.unwrap_or_else(|refused| panic!("a silent node never refuses the conversation's rewind: {refused}"));
    output_ok(&done);
    assert!(asked.elapsed() < Duration::from_secs(30), "never the files' long wait: {:?}", asked.elapsed());

    // Its node away: rewound without it, at once.
    drop(node);
    tokio::time::sleep(Duration::from_secs(1)).await;
    let asked = std::time::Instant::now();
    let done = client.cmd("thread.rewind", json!({ "thread": thread, "message_seq": 1 })).unwrap_or_else(|refused| panic!("an away node never refuses the conversation's rewind: {refused}"));
    output_ok(&done);
    assert!(asked.elapsed() < Duration::from_secs(10), "{:?}", asked.elapsed());
    // Its files, though, are its machine's to put back.
    let refused = client.cmd("thread.rewind", json!({ "thread": thread, "message_seq": 1, "restore_files": true })).unwrap_err();
    assert!(!refused.to_string().is_empty(), "{refused}");
}

/// Review 3 R3-P2-5 / R3-P2-6: once a restore put turns back, a restore
/// forward into the conversation of those turns is refused (the preview
/// says why), the conversation alone still rewound; one further back is
/// counted on the one lineage of the files.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_restore_resting_on_turns_put_back_is_refused_and_counts_follow_one_lineage() {
    let scratch = Scratch::new("rewinds-lineage");
    let hub = HubProcess::start(&scratch.dir, &[FULL_SURFACE, ("PILL_HUB_TICK_MS", "100")]);
    let mut client = hub.client();
    let (thread, tid, mut node) = two_turns(&hub, &mut client, "Lineage").await;

    // A restore to the second message: its turn put back.
    let asking = command_soon(client, "thread.rewind", json!({ "thread": thread, "message_seq": 5, "restore_files": true }));
    let order = node.until("the first restore", rewind_of).await;
    node.send(&NodeFrame::Rewind(RewindFrame {
        has_git_checkpoints: true,
        checkpoint_turns: 1,
        restored: vec!["page.ts".into()],
        safety_ref: Some("refs/pill/checkpoints/x/safety-1".into()),
        undone_turns: vec![4],
        ..RewindFrame::to(order.id.clone(), tid.clone())
    }))
    .await;
    let (back, done) = asking.await.unwrap();
    client = back;
    done.unwrap_or_else(|refused| panic!("{refused}"));

    // Before sending, forward again to the same message: its turn's files
    // are off the disk. The preview says so; a restore is refused.
    let asking = preview_soon(client, thread.clone(), 5);
    let read = node
        .until("the forward preview's read", |f| match f {
            HubFrame::ReadRewind(read) => Some(read.clone()),
            _ => None,
        })
        .await;
    node.send(&NodeFrame::Rewind(RewindFrame { has_git_checkpoints: true, rests_on_undone: true, undone_after: 1, ..RewindFrame::to(read.id.clone(), tid.clone()) })).await;
    let (back, said) = asking.await.unwrap();
    client = back;
    let said = said.unwrap_or_else(|refused| panic!("{refused}"));
    assert_eq!(said["restore_unavailable"], "undone_turns", "{said}");
    let asking = command_soon(client, "thread.rewind", json!({ "thread": thread, "message_seq": 5, "restore_files": true }));
    let order = node.until("the forward restore", rewind_of).await;
    node.send(&NodeFrame::Rewind(RewindFrame { has_git_checkpoints: true, rests_on_undone: true, rolled_back: true, error: Some("rests on undone turns".into()), ..RewindFrame::to(order.id.clone(), tid.clone()) })).await;
    let (back, refused) = asking.await.unwrap();
    client = back;
    let refused = refused.unwrap_err().to_string();
    assert!(refused.contains("earlier rewind") && refused.contains("`restore_files` false"), "{refused}");

    // Further back, to the first message: two turns began since, one with
    // checkpoints and one put back already, so none without.
    let asking = command_soon(client, "thread.rewind", json!({ "thread": thread, "message_seq": 1, "restore_files": true }));
    let order = node.until("the restore further back", rewind_of).await;
    node.send(&NodeFrame::Rewind(RewindFrame {
        has_git_checkpoints: true,
        checkpoint_turns: 1,
        undone_after: 1,
        restored: vec!["intro.md".into()],
        safety_ref: Some("refs/pill/checkpoints/x/safety-2".into()),
        undone_turns: vec![0],
        ..RewindFrame::to(order.id.clone(), tid.clone())
    }))
    .await;
    let (_, done) = asking.await.unwrap();
    let done = done.unwrap_or_else(|refused| panic!("{refused}"));
    assert_eq!(done["output"]["checkpoint_turns"], 1, "{done}");
    assert_eq!(done["output"]["turns_without_checkpoints"], 0, "never a turn put back counted as one with no checkpoint: {done}");
}

/// A hub in this process with a stand-in node, so a test sends a rewind as
/// any thread by the hub's way in ([`Near::rewind`]): past what tools its
/// harness is offered, which is not what holds a caller off a thread.
struct Near {
    _scratch: Scratch,
    hub: pill_hub::Hub,
    owner: pill_proto::Actor,
    sent: u32,
    member: Client,
    node: StandIn,
}

const T0: i64 = 1_900_000_000_000;
const NEAR_NODE: &str = "nod_01JD0000000000000000000052";

impl Near {
    async fn start(name: &str) -> Near {
        let scratch = Scratch::new(name);
        let data = scratch.dir.join("hub");
        std::fs::create_dir_all(&data).unwrap();
        let clock = std::sync::Arc::new(pill_hub::ManualClock::at(T0));
        let mut config = pill_hub::Config::at(&data);
        config.tick_ms = 50;
        let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
        let hub = pill_hub::Hub::start(config, clock).await.unwrap();
        let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner.to_string(), "key": hub.keys.local_key() }));
        member.harness("a-harness");
        let (id, key) = (NEAR_NODE, "the-key-of-the-near-node");
        member.done("node.pair", json!({ "id": id, "name": "the machine", "public_key": pill_hub::keys::digest(key) }));
        let (node, _) = StandIn::welcomed(&format!("ws://{}", hub.node_address()), id, key).await;
        Near { _scratch: scratch, hub, owner: pill_proto::Actor::Member { member: owner }, sent: 0, member, node }
    }

    /// The machine's own place let to work in a sealed compartment, and
    /// `project`, in it, run there.
    fn let_in(&mut self, compartment: &str, project: &str) {
        let places = self.member.get("rows", json!({ "kind": "place" }));
        let place = places.as_array().and_then(|rows| rows.iter().find(|row| row["row"]["node"] == NEAR_NODE)).and_then(|row| row["row"]["id"].as_str()).unwrap_or_else(|| panic!("the machine's place: {places}")).to_owned();
        self.member.done("reach.set", json!({ "target": { "kind": "place", "place": place }, "reach": { "projects": { "kind": "compartments", "compartments": [compartment] }, "threads": { "kind": "none" } } }));
        self.member.done("project.set_places", json!({ "project": project, "tasks": [{ "place": place, "on": true }] }));
    }

    /// A `thread.rewind` by the hub's way in, off the test's own task, so
    /// the stand-in can answer what the hub asks it meanwhile.
    fn rewind(&mut self, by: pill_proto::Actor, args: Value) -> tokio::task::JoinHandle<Result<pill_proto::Applied, Rejected>> {
        self.sent += 1;
        let (way, id) = (self.hub.way.clone(), format!("rewind-{}", self.sent));
        let rewind = serde_json::from_value(args).expect("a rewind");
        tokio::spawn(async move { way.apply(pill_proto::Envelope::new(id, by, pill_proto::Command::ThreadRewind(rewind))).await })
    }

    /// How a thread's rewind is refused, at once: never held up by a node.
    async fn refused(&mut self, by: &str, args: Value) -> Rejected {
        let asking = self.rewind(pill_proto::Actor::Thread { thread: thread_id(by) }, args.clone());
        let answer = tokio::time::timeout(Duration::from_secs(10), asking).await.unwrap_or_else(|_| panic!("no answer to {args}")).unwrap();
        answer.err().unwrap_or_else(|| panic!("{by} rewound with {args}"))
    }

    /// A thread of the project's workhorse role, made as the hub makes a
    /// role's: it answers for no other thread of the project.
    async fn worker(&mut self, project: &str, title: &str) -> String {
        let roles = self.member.get("rows", json!({ "kind": "role" }));
        let role = roles
            .as_array()
            .and_then(|rows| rows.iter().find(|row| row["row"]["scope"]["project"] == project && row["row"]["project_role"] == "workhorse"))
            .and_then(|row| row["row"]["id"].as_str())
            .expect("the project's workhorse role")
            .to_owned();
        self.member.done("role.update", json!({ "role": role, "harness": "a-harness" }));
        let mut create: pill_proto::command::ThreadCreate = serde_json::from_value(json!({ "title": title, "project": project, "role": role })).unwrap();
        create.origin = Some(pill_proto::ThreadOrigin::Hub { why: "a role's work".into(), hidden: false, scope: None });
        let made = self.hub.record.apply(pill_proto::Envelope::new(format!("make-{title}"), pill_proto::Actor::Hub, pill_proto::Command::ThreadCreate(create))).await.expect("the thread is made");
        match made.output {
            pill_proto::Output::Created { row } => row.id,
            other => panic!("{other:?}"),
        }
    }

    /// The thread's first turn whole (its message at 1), and a second one
    /// (its message at 5) under way on the node.
    async fn running(&mut self, thread: &str) {
        let tid = thread_id(thread);
        for (text, at, whole) in [("Write the intro", 1, true), ("Draft the notes", 5, false)] {
            self.member.done("thread.send", json!({ "thread": thread, "text": text }));
            let turn = self.node.until("the thread's turn", |f| turn_of(f).filter(|turn| turn.thread == tid)).await;
            if whole {
                whole_turn(&mut self.node, &tid, &turn, at, Vec::new()).await;
            } else {
                self.node.applied(&turn.id).await;
                pieces(&mut self.node, &tid, vec![said(&tid, at, &turn.message.from, text, Vec::new()), mark_piece(&tid, at + 1, started()), text_piece(&tid, at + 2, at + 2, false, "Working")]).await;
            }
        }
        assert_eq!(self.row(thread)["state"], "running");
    }

    fn row(&mut self, thread: &str) -> Value {
        self.member.get("row", json!({ "kind": "thread", "id": thread }))["row"].clone()
    }

    /// Nothing reaches the node that would rewind or stop a turn, and the
    /// thread is as it was.
    async fn untouched(&mut self, thread: &str, before: &Value) {
        let until = tokio::time::Instant::now() + QUICK;
        while let Some(left) = until.checked_duration_since(tokio::time::Instant::now()) {
            match self.node.next(left).await {
                Ok(HubFrame::Rewind(order)) => panic!("the node was asked to rewind: {order:?}"),
                Ok(HubFrame::Interrupt(order)) => panic!("the node was asked to stop a turn: {order:?}"),
                Ok(_) => {}
                Err(_) => break,
            }
        }
        let now = self.row(thread);
        for field in ["state", "turn", "versions", "queued"] {
            assert_eq!(now[field], before[field], "`{field}` changed: {now}");
        }
    }
}

/// GA-P1-1: a thread that may see another and not rewind it (a worker
/// beside it in its project, another open project's worker or Hive, a Home
/// thread) is refused before anything is done of the rewind: the running
/// turn is not stopped, its node is asked nothing, and the refusal is the
/// same whatever the thread's state (a piece or version it lacks, a rewind
/// under way).
#[test]
fn a_thread_that_may_not_rewind_another_never_stops_its_turn() {
    on_hub_stacks(|| async {
        let mut w = Near::start("rewinds-not-allowed").await;
        let project = w.member.created("project.create", json!({ "name": "Release" }));
        let elsewhere = w.member.created("project.create", json!({ "name": "Elsewhere" }));
        let victim = w.worker(&project, "Release notes").await;
        let beside = w.worker(&project, "Beside it").await;
        let stranger = w.worker(&elsewhere, "Elsewhere").await;
        let hive = w.member.created("thread.create", json!({ "project": elsewhere, "title": "Coordinates" }));
        let home = w.member.created("thread.create", json!({ "title": "At home", "harness": "a-harness" }));
        w.running(&victim).await;
        let before = w.row(&victim);

        let mut told = Vec::new();
        for caller in [&beside, &stranger, &hive, &home] {
            for args in [
                json!({ "thread": victim, "message_seq": 5, "restore_files": false }),
                json!({ "thread": victim, "message_seq": 5, "restore_files": true }),
                json!({ "thread": victim, "message_seq": 999, "restore_files": false }),
                json!({ "thread": victim, "message_seq": 5, "restore_files": false, "version": 7 }),
            ] {
                told.push(w.refused(caller, args).await);
            }
        }
        // As a harness sends it, for one that is offered the tool.
        for caller in [&hive, &home] {
            let mut client = connect_thread(&w.hub, &thread_id(caller), T0);
            let refused = client.cmd("thread.rewind", json!({ "thread": victim, "message_seq": 5 })).unwrap_err();
            assert_eq!(refused["rejected"]["why"], "not_allowed", "{refused}");
        }
        w.untouched(&victim, &before).await;

        // A rewind the member began is under way: they are told no more.
        let asking = w.rewind(w.owner.clone(), json!({ "thread": victim, "message_seq": 5, "restore_files": true }));
        let order = w.node.until("the member's rewind", rewind_of).await;
        for caller in [&beside, &stranger, &hive, &home] {
            told.push(w.refused(caller, json!({ "thread": victim, "message_seq": 5 })).await);
        }
        w.node.send(&NodeFrame::Rewind(RewindFrame { error: Some("nothing was put back".into()), rolled_back: true, ..RewindFrame::to(order.id.clone(), thread_id(&victim)) })).await;
        let refused = asking.await.unwrap().unwrap_err();
        assert!(refused.to_string().contains("nothing was put back"), "{refused}");

        assert!(matches!(told[0], Rejected::NotAllowed { .. }), "{:?}", told[0]);
        assert!(told.iter().all(|refused| *refused == told[0]), "one refusal, whatever the thread's state: {told:?}");
        w.untouched(&victim, &before).await;
        w.hub.stop().await;
    });
}

/// GA-P1-1: a thread outside a sealed compartment that names one in it is
/// answered word for word as for a thread that is not there, running or
/// archived, whatever else it asks; nothing reaches the node, and the turn
/// goes on.
#[test]
fn a_rewind_of_a_thread_the_caller_may_not_see_reads_as_no_thread() {
    on_hub_stacks(|| async {
        let mut w = Near::start("rewinds-sealed").await;
        let open = w.member.created("project.create", json!({ "name": "Open" }));
        let kept = w.member.created("project.create", json!({ "name": "Client A" }));
        let sealed = w.member.created("compartment.create", json!({ "name": "A", "sealed": true }));
        w.member.done("project.set_compartment", json!({ "project": kept, "compartment": sealed }));
        w.let_in(&sealed, &kept);
        let victim = w.worker(&kept, "Client A audit").await;
        let archived = w.worker(&kept, "Client A, done").await;
        w.member.done("thread.archive", json!({ "thread": archived }));
        let outsider = w.worker(&open, "Outside").await;
        let hive = w.member.created("thread.create", json!({ "project": open, "title": "Coordinates" }));
        let home = w.member.created("thread.create", json!({ "title": "At home", "harness": "a-harness" }));
        w.running(&victim).await;
        let before = w.row(&victim);

        let missing = "thr_01M9XHG3RHWWYJYD7ST07SN777";
        let no_thread = |thread: &str| Rejected::NotFound { row: pill_proto::RowRef::new(pill_proto::RowKind::Thread, thread) };
        for caller in [&outsider, &hive, &home] {
            for restore_files in [false, true] {
                for (message_seq, version) in [(5, None), (999, None), (5, Some(7))] {
                    for thread in [missing, &victim, &archived] {
                        let mut args = json!({ "thread": thread, "message_seq": message_seq, "restore_files": restore_files });
                        if let Some(version) = version {
                            args["version"] = json!(version);
                        }
                        assert_eq!(w.refused(caller, args.clone()).await, no_thread(thread), "{args}");
                    }
                }
            }
        }
        w.untouched(&victim, &before).await;
        w.hub.stop().await;
    });
}
