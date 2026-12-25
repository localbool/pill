//! A thread sends a file of its own by its path (`channel_send` with
//! `attachments`): the hub reads it whole from the machine the thread runs
//! on, through that node: a thread of the owner's any file there, a
//! contact's conversation its own folder alone, learning its size from a small
//! first piece so an empty one or one too large is refused before the
//! rest is read.
//!
//! Run with `cargo test -p pill-hub --test files thread_files::`.

use crate::common;

use std::sync::Arc;
use std::time::Duration;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::transcript::{EntryBody, MessageFile, MessageFrom};
use pill_proto::wire::{EntryFrame, FilePiece, HubFrame, NodeFrame, ReadFile, TurnOutcome};
use pill_proto::{ContactId, IdGen, NodeId, ThreadId};
use serde_json::{json, Value};

/// A read the hub asks of the node for a thread's own file.
fn read_of(frame: &HubFrame) -> Option<ReadFile> {
    match frame {
        HubFrame::ReadFile(order) => Some(order.clone()),
        _ => None,
    }
}

fn b64(bytes: &[u8]) -> String {
    pill_hub::pictures::base64_encode(bytes)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_threads_own_file_is_read_whole_from_its_machine_inside_what_it_may_read() {
    let scratch = Scratch::new("thread-files");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let t0 = 1_900_000_000_000;
    let clock = Arc::new(ManualClock::at(t0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let node_id: NodeId = IdGen::new().id(1);
    let key = "the-key-this-node-was-given";
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    member.done("node.pair", json!({ "id": node_id, "name": "the edit suite", "public_key": pill_hub::keys::digest(key) }));
    let project = member.created("project.create", json!({ "name": "Film" }));
    let thread = member.created("thread.create", json!({ "project": project, "title": "Cut the trailer", "paths": ["/srv/footage/trailer"], "folder": "/work/cut" }));
    let thread = ThreadId::parse(&thread).unwrap();
    let (mut node, _) = StandIn::welcomed(&format!("ws://{}", hub.node_address()), node_id.as_str(), key).await;
    wait("the node, connected", SOON, || (member.get("nodes", json!({}))["nodes"][0]["connected"] == true).then_some(()));
    let folder = member.thread(thread.as_str()).0["folder"].as_str().unwrap_or("/work/cut").to_owned();
    let files = hub.way.files().expect("the hub reads files on nodes").clone();
    let read = |path: &'static str, own_only: bool, most: u64| {
        let (files, record, thread) = (files.clone(), hub.record.clone(), thread.clone());
        tokio::spawn(async move { files.thread_file(&record, &thread, path, own_only, most).await.map_err(|why| why.to_string()) })
    };

    // A picture of 100 KiB under a name that says text: read in two
    // pieces, a small first one and the rest, for this thread, in the
    // folder it works in, inside its task's paths and that folder.
    let picture: Vec<u8> = b"\x89PNG\r\n\x1a\n".iter().copied().chain((0..100 * 1024).map(|n| (n % 251) as u8)).collect();
    let pending = read("clips/chart.txt", false, 3 << 20);
    let first = node.until("the first piece asked for", read_of).await;
    assert_eq!(first.thread.as_ref(), Some(&thread));
    assert!(first.unrestricted, "a thread of the owner's reads any file on its machine: {first:?}");
    assert_eq!(first.path, format!("{}/clips/chart.txt", folder.trim_end_matches('/')));
    assert!(first.within.contains(&"/srv/footage/trailer".to_owned()) && first.within.contains(&folder), "{:?}", first.within);
    assert_eq!((first.offset, first.length), (0, Some(64 << 10)));
    let cut = 64 << 10;
    node.send(&NodeFrame::FilePiece(FilePiece { id: first.id.clone(), path: first.path.clone(), offset: 0, size: picture.len() as u64, base64: Some(b64(&picture[..cut])), length: cut as u64, ..FilePiece::default() })).await;
    let rest = node.until("the rest asked for", read_of).await;
    assert_eq!((rest.offset, rest.length), (cut as u64, Some(1 << 20)));
    node.send(&NodeFrame::FilePiece(FilePiece { id: rest.id.clone(), path: rest.path.clone(), offset: cut as u64, size: picture.len() as u64, base64: Some(b64(&picture[cut..])), length: (picture.len() - cut) as u64, ..FilePiece::default() })).await;
    let (name, bytes) = pending.await.unwrap().expect("read whole");
    assert_eq!(name, "chart.txt");
    assert_eq!(bytes, picture);

    // Text comes back as text, the same bytes.
    let pending = read("/work/cut/notes.md", false, 3 << 20);
    let order = node.until("the read", read_of).await;
    assert_eq!(order.path, "/work/cut/notes.md", "an absolute path stays as it is");
    node.send(&NodeFrame::FilePiece(FilePiece { id: order.id.clone(), path: order.path.clone(), size: 13, text: Some("# Cut — v2\n".into()), length: 13, ..FilePiece::default() })).await;
    assert_eq!(pending.await.unwrap().unwrap().1, "# Cut — v2\n".as_bytes());

    // A contact's conversation: its own folder alone, never its task's
    // paths or its project's folders.
    let pending = read("a.png", true, 3 << 20);
    let order = node.until("the read", read_of).await;
    assert!(!order.unrestricted, "a contact's conversation is held to its folder: {order:?}");
    assert_eq!(order.within, vec![folder.clone()], "its own folder alone");
    node.send(&NodeFrame::FilePiece(FilePiece { id: order.id.clone(), path: order.path.clone(), error: Some("a.png is outside the folders this may read".into()), ..FilePiece::default() })).await;
    let why = pending.await.unwrap().unwrap_err();
    assert!(why.contains("outside the folders this may read"), "the node's refusal, said: {why}");

    // Too large: refused from the first piece; nothing more is asked.
    let pending = read("big.mov", false, 2 << 20);
    let order = node.until("the read", read_of).await;
    node.send(&NodeFrame::FilePiece(FilePiece { id: order.id.clone(), path: order.path.clone(), size: 30 << 20, base64: Some(b64(&[0u8; 1024])), length: 1024, ..FilePiece::default() })).await;
    let why = pending.await.unwrap().unwrap_err();
    assert!(why.contains("30 MiB") && why.contains("over the 2 MiB"), "{why}");
    assert!(tokio::time::timeout(Duration::from_millis(500), node.until("no more reads", read_of)).await.is_err(), "the rest is never read");

    // Empty: refused.
    let pending = read("empty.png", false, 2 << 20);
    let order = node.until("the read", read_of).await;
    node.send(&NodeFrame::FilePiece(FilePiece { id: order.id.clone(), path: order.path.clone(), size: 0, ..FilePiece::default() })).await;
    assert_eq!(pending.await.unwrap().unwrap_err(), "the file is empty");

    // A path that climbs out: refused, and the node is never asked.
    let why = read("../../etc/passwd", false, 2 << 20).await.unwrap().unwrap_err();
    assert!(why.contains("climb"), "{why}");
    assert!(tokio::time::timeout(Duration::from_millis(300), node.until("no read", read_of)).await.is_err());

    // The app shows a kept picture (`attachment.picture`) in a thread only
    // when that thread may send it: this thread of work the owner's, never
    // a contact's; the member, asking with no thread, either.
    let stores = pill_hub::attachments::Stores::under(&data);
    let png = pill_hub::visual_render::draw(&serde_json::from_value(json!({ "kind": "brief", "title": "Status", "sections": [{ "heading": "Done", "bullets": ["The cut"] }] })).unwrap()).unwrap().png;
    let owners = pill_hub::attachments::keep_bytes(&stores, &png, Some("status.png"), &pill_hub::attachments::Sender::Owner, t0, 25 << 20).unwrap();
    let danas = pill_hub::attachments::keep_bytes(&stores, &png, Some("status.png"), &pill_hub::attachments::Sender::Contact("ctc_dana".into()), t0, 25 << 20).unwrap();
    let shown = member.get("read", json!({ "name": "attachment.picture", "args": { "attachment": owners.id, "thread": thread } }));
    assert_eq!(shown["media_type"], "image/png", "{shown}");
    let hidden = member.try_get("read", json!({ "name": "attachment.picture", "args": { "attachment": danas.id, "thread": thread } }));
    assert!(hidden.as_ref().err().is_some_and(|no| no.to_string().contains("no picture is kept under that id")), "a contact's, never in a thread of work: {hidden:?}");
    assert_eq!(member.get("read", json!({ "name": "attachment.picture", "args": { "attachment": danas.id } }))["media_type"], "image/png", "the member sees any");
    // Asked small (`max_px`), a PNG larger than that comes as a thumbnail no
    // wider or taller; one asked larger than it is, as it is kept; and the
    // thread rule holds all the same.
    let small = member.get("read", json!({ "name": "attachment.picture", "args": { "attachment": owners.id, "thread": thread, "max_px": 96 } }));
    let thumb = pill_hub::pictures::base64_decode(small["bytes_b64"].as_str().unwrap()).unwrap();
    assert_eq!(small["media_type"], "image/png", "{small}");
    assert!(thumb.len() < png.len(), "smaller than the picture: {} of {}", thumb.len(), png.len());
    let (w, h) = (small["width"].as_u64().unwrap(), small["height"].as_u64().unwrap());
    assert!(w.max(h) == 96 && w.min(h) >= 1, "its own size: {w}x{h}");
    assert_eq!(&thumb[16..24], &[(w as u32).to_be_bytes(), (h as u32).to_be_bytes()].concat()[..], "the size it says is the size it is");
    let whole = member.get("read", json!({ "name": "attachment.picture", "args": { "attachment": owners.id, "max_px": 2048 } }));
    let as_kept = member.get("read", json!({ "name": "attachment.picture", "args": { "attachment": owners.id } }));
    assert_eq!(whole["bytes_b64"], as_kept["bytes_b64"], "no larger than asked: as it is kept");
    assert_eq!(pill_hub::pictures::base64_decode(as_kept["bytes_b64"].as_str().unwrap()).unwrap(), png);
    let hidden = member.try_get("read", json!({ "name": "attachment.picture", "args": { "attachment": danas.id, "thread": thread, "max_px": 96 } }));
    assert!(hidden.as_ref().err().is_some_and(|no| no.to_string().contains("no picture is kept under that id")), "{hidden:?}");
    // Asked to cover (`fit`), a square cut from its middle, its short side
    // made no larger than asked: what a chip that crops shows, sharp.
    let short = u32::from_be_bytes(png[16..20].try_into().unwrap()).min(u32::from_be_bytes(png[20..24].try_into().unwrap()));
    let side = u64::from(short.min(96));
    let cover = member.get("read", json!({ "name": "attachment.picture", "args": { "attachment": owners.id, "thread": thread, "max_px": 96, "fit": "cover" } }));
    let square = pill_hub::pictures::base64_decode(cover["bytes_b64"].as_str().unwrap()).unwrap();
    assert_eq!((cover["width"].as_u64(), cover["height"].as_u64()), (Some(side), Some(side)), "{cover}");
    assert_eq!(&square[16..24], &[(side as u32).to_be_bytes(), (side as u32).to_be_bytes()].concat()[..]);
    assert_ne!(square, thumb, "kept apart from the whole picture's thumbnail");
    let hidden = member.try_get("read", json!({ "name": "attachment.picture", "args": { "attachment": danas.id, "thread": thread, "max_px": 96, "fit": "cover" } }));
    assert!(hidden.as_ref().err().is_some_and(|no| no.to_string().contains("no picture is kept under that id")), "{hidden:?}");

    // A file the member put in a new discussion's draft (`attachment.upload`,
    // no thread yet) opens from the draft's chip with no thread named: the
    // picture and the file alike, his own upload, as he sent it.
    let up = member.cmd("attachment.upload", json!({ "data": pill_hub::pictures::base64_encode(&png), "name": "draft shot.png", "mime": "image/png" })).expect("uploaded");
    let draft = up["output"]["id"].as_str().expect("its id").to_owned();
    assert_eq!(pill_hub::attachments::owner_of(&stores.uploads, &draft.parse().unwrap()).as_deref(), Some(pill_hub::attachments::OWNER), "the member's own");
    let pic = member.get("read", json!({ "name": "attachment.picture", "args": { "attachment": draft } }));
    assert_eq!(pill_hub::pictures::base64_decode(pic["bytes_b64"].as_str().unwrap()).unwrap(), png, "{pic}");
    let whole = member.get("read", json!({ "name": "attachment.file", "args": { "attachment": draft } }));
    assert_eq!((whole["name"].as_str(), whole["media_type"].as_str(), whole["eof"].as_bool()), (Some("draft shot.png"), Some("image/png"), Some(true)), "{whole}");
    assert_eq!(pill_hub::pictures::base64_decode(whole["bytes_b64"].as_str().unwrap()).unwrap(), png);
    // Named with a thread of work, it opens there too: his own.
    assert_eq!(member.get("read", json!({ "name": "attachment.file", "args": { "attachment": draft, "thread": thread } }))["name"], "draft shot.png");

    // Any kept file opens whole (`attachment.file`): a document a message
    // carried, with its name and the type its bytes say, under the same
    // thread rule; a picture's read never gives it.
    let pdf = b"%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n".to_vec();
    let doc = pill_hub::attachments::keep_upload(&stores, &pdf, Some("q3 plan.pdf"), Some("text/html"), t0).unwrap();
    let opened = member.get("read", json!({ "name": "attachment.file", "args": { "attachment": doc.id, "thread": thread } }));
    assert_eq!((opened["name"].as_str(), opened["media_type"].as_str(), opened["size"].as_u64()), (Some("q3 plan.pdf"), Some("application/pdf"), Some(pdf.len() as u64)), "{opened}");
    assert_eq!(pill_hub::pictures::base64_decode(opened["bytes_b64"].as_str().unwrap()).unwrap(), pdf);
    let not_a_picture = member.try_get("read", json!({ "name": "attachment.picture", "args": { "attachment": doc.id, "thread": thread } }));
    assert!(not_a_picture.is_err(), "{not_a_picture:?}");
    let hidden = member.try_get("read", json!({ "name": "attachment.file", "args": { "attachment": danas.id, "thread": thread } }));
    assert!(hidden.as_ref().err().is_some_and(|no| no.to_string().contains("no file is kept under that id")), "a contact's, never in a thread of work: {hidden:?}");
    let unknown = member.try_get("read", json!({ "name": "attachment.file", "args": { "attachment": "att_01JD0000000000000000000099" } }));
    assert!(unknown.as_ref().err().is_some_and(|no| no.to_string().contains("no file is kept under that id")), "{unknown:?}");
    // A file the hub keeps on another machine (a contact's, where its
    // conversation runs) is not read here: said so.
    let mut away = pill_hub::attachments::keep_upload(&stores, b"elsewhere", Some("away.txt"), None, t0).unwrap();
    away.runs_at = Some(pill_proto::RunsAt::Node(node_id.clone()));
    pill_hub::attachments::remember(&stores.uploads, &away).unwrap();
    let elsewhere = member.try_get("read", json!({ "name": "attachment.file", "args": { "attachment": away.id } }));
    assert!(elsewhere.as_ref().err().is_some_and(|no| no.to_string().contains("kept on another machine")), "{elsewhere:?}");

    // The machine away: said so.
    node.close().await;
    wait("the node, away", SOON, || (member.get("nodes", json!({}))["nodes"][0]["connected"] == false).then_some(()));
    let why = read("a.png", false, 2 << 20).await.unwrap().unwrap_err();
    assert!(why.contains("no machine is connected") || why.contains("away"), "{why}");
}

/// A message written into `thread` at `seq` as its node would write one: a
/// contact's on a line, carrying `files`.
fn line_message(thread: &ThreadId, seq: u64, contact: &ContactId, files: Vec<MessageFile>) -> EntryFrame {
    let entry = EntryBody::Message { from: MessageFrom::Contact { contact: contact.clone() }, text: String::new(), mentions: Vec::new(), files, via: None, in_app: false, via_from: None, sender_name: None, attached: None };
    EntryFrame { entry: Some(entry), ..text_piece(thread, seq, seq, false, "") }
}

/// What a read of a kept file in `thread` came to, where it is not what it
/// should be: the member's own opens (`attachment.file`, `attachment.picture`),
/// a contact's never. None when each is as it should be.
fn wrongly_shown(member: &mut Client, thread: &str, mine: &str, theirs: &str) -> Option<String> {
    let file = member.try_get("read", json!({ "name": "attachment.file", "args": { "attachment": mine, "thread": thread } }));
    let picture = member.try_get("read", json!({ "name": "attachment.picture", "args": { "attachment": mine, "thread": thread } }));
    let hidden = member.try_get("read", json!({ "name": "attachment.file", "args": { "attachment": theirs, "thread": thread } }));
    let opened = |read: &Result<Value, Value>| read.as_ref().is_ok_and(|got| got["media_type"] == "image/png");
    let refused = hidden.as_ref().err().is_some_and(|no| no.to_string().contains("no file is kept under that id"));
    (!opened(&file) || !opened(&picture) || !refused).then(|| format!("file {file:?} picture {:?} theirs {hidden:?}", picture.map(|got| got["media_type"].clone())))
}

/// A kept file opens in its thread while a turn runs there and its node
/// writes more into it at once (a line's photo, as `/__demo/say` writes
/// one: a contact's message naming the member's own upload): whom the
/// thread sends as is read from its row and the workspace alone, in one
/// read of the record, so neither the running turn nor what is written
/// moves it, and the member's own file is never said not to be kept there.
/// A contact's file stays hidden there all the while.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_kept_file_opens_in_its_thread_while_a_turn_runs_and_its_node_writes_more() {
    const QUICK: Duration = Duration::from_secs(15);
    let scratch = Scratch::new("thread-files-running");
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_TICK_MS", "100")]);
    let mut member = hub.client();
    member.harness("a-harness");
    let (id, key) = hub.pair("the machine");
    let thread = member.created("thread.create", json!({ "title": "Home", "harness": "a-harness" }));
    let tid = thread_id(&thread);

    // The member's own picture, uploaded as the composer does, and a
    // contact's, kept for their conversation.
    let png = pill_hub::visual_render::draw(&serde_json::from_value(json!({ "kind": "brief", "title": "Shot", "sections": [{ "heading": "Line", "bullets": ["A photo"] }] })).unwrap()).unwrap().png;
    let up = member.cmd("attachment.upload", json!({ "data": b64(&png), "name": "shot.png", "mime": "image/png" })).expect("uploaded");
    let mine = up["output"]["id"].as_str().expect("its id").to_owned();
    let stores = pill_hub::attachments::Stores::under(&hub.data);
    assert_eq!(pill_hub::attachments::owner_of(&stores.uploads, &mine.parse().unwrap()).as_deref(), Some(pill_hub::attachments::OWNER), "the member's own");
    let theirs = pill_hub::attachments::keep_bytes(&stores, &png, Some("theirs.png"), &pill_hub::attachments::Sender::Contact("ctc_01ARZ3NDEKTSV4RRFFQ69G5FAW".into()), now_ms(), 25 << 20).unwrap().id.to_string();
    assert_eq!(wrongly_shown(&mut member, &thread, &mine, &theirs), None, "idle, before any turn");

    // A words-only turn, left running.
    member.done("thread.send", json!({ "thread": thread, "text": "Words alone" }));
    let (mut node, _) = StandIn::welcomed(&hub.address(), &id, &key).await;
    let create = node.until("the thread's making", |f| match f {
        HubFrame::CreateThread(c) => Some(c.clone()),
        _ => None,
    })
    .await;
    node.applied(&create.id).await;
    let turn = node.until("the turn", |f| match f {
        HubFrame::StartTurn(turn) => Some(turn.clone()),
        _ => None,
    })
    .await;
    node.applied(&turn.id).await;
    let said = EntryBody::Message { from: turn.message.from.clone(), text: turn.message.text.clone(), mentions: Vec::new(), files: Vec::new(), via: None, in_app: false, via_from: None, sender_name: None, attached: None };
    node.send(&NodeFrame::Entry(EntryFrame { entry: Some(said), ..text_piece(&tid, 1, 1, false, "") })).await;
    node.send(&NodeFrame::Entry(mark_piece(&tid, 2, started()))).await;
    node.until("the turn's start, acknowledged", |f| acked(f, &tid, 2)).await;
    let state = |member: &mut Client| member.get("row", json!({ "kind": "thread", "id": thread }))["row"].clone();
    wait("the turn, running", QUICK, || (state(&mut member)["state"] == "running").then_some(()));
    assert_eq!(wrongly_shown(&mut member, &thread, &mine, &theirs), None, "while the turn runs");

    // Read again and again from a second line while the node writes a
    // line's photos into the running turn: every read as it should be.
    let reads = {
        let (mut reader, thread, mine, theirs) = (hub.client(), thread.clone(), mine.clone(), theirs.clone());
        std::thread::spawn(move || (0..40).filter_map(|n| wrongly_shown(&mut reader, &thread, &mine, &theirs).map(|why| format!("read {n}: {why}"))).collect::<Vec<_>>())
    };
    let contact = ContactId::parse("ctc_01ARZ3NDEKTSV4RRFFQ69G5FAV").unwrap();
    let photo = MessageFile { id: mine.parse().unwrap(), name: "line-photo.png".into(), mime: "image/png".into() };
    let mut seq = 2;
    for n in 0..20u64 {
        seq += 1;
        node.send(&NodeFrame::Entry(line_message(&tid, seq, &contact, vec![photo.clone()]))).await;
        seq += 1;
        node.send(&NodeFrame::Entry(text_piece(&tid, seq, seq, false, &format!("Looking at photo {n}")))).await;
    }
    node.until("the line's photos, acknowledged", |f| acked(f, &tid, seq)).await;
    let wrong = tokio::task::spawn_blocking(move || reads.join().expect("the reads ran")).await.unwrap();
    assert!(wrong.is_empty(), "a kept file said not kept, or a contact's shown, while a turn ran: {wrong:#?}");
    let row = state(&mut member);
    assert_eq!(row["state"], "running", "still running: {row}");
    assert!(row["assistant"].is_null(), "what was written tags the thread no one's conversation: {row}");
    assert_eq!(wrongly_shown(&mut member, &thread, &mine, &theirs), None, "after the line's photos, the turn still running");

    // The turn ends: the same.
    node.send(&NodeFrame::Entry(mark_piece(&tid, seq + 1, ended(TurnOutcome::Completed)))).await;
    node.until("the turn's end, acknowledged", |f| acked(f, &tid, seq + 1)).await;
    wait("the turn, ended", QUICK, || (state(&mut member)["state"] != "running").then_some(()));
    assert_eq!(wrongly_shown(&mut member, &thread, &mine, &theirs), None, "once the turn ended");
    node.close().await;
}
