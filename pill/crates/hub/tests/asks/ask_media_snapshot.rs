//! What an ask shows by a path where its thread runs (a picture, a gallery,
//! a clip, an SVG, a small page, a file it brings, in a comparison too) is
//! read from there as the ask is raised or updated and kept with it, the
//! ask naming each as the `pill-att://` attachment it is kept as: so it
//! still shows once its machine is away or the file is gone. A path named
//! twice is read once. A file not there refuses the ask in words naming it,
//! and nothing is left kept; neither is anything when the record refuses
//! the command. A file too large to keep, or one on a machine away, is
//! left where it is, read from there as before.
//!
//! What it names of what the hub keeps already is checked as it is raised or
//! updated, whoever sends it: a `sha256:` picture or a `pill-att://` file
//! the hub does not keep refuses it, and a wiki's picture
//! (`pill-wiki-asset://`) is kept with it as a file is.
//!
//! Run with `cargo test -p pill-hub --test asks ask_media_snapshot::`.

use crate::common;

use std::sync::Arc;

use common::*;
use pill_hub::pictures::{base64_decode, base64_encode};
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::wire::{FilePiece, HubFrame, NodeFrame, ReadFile};
use pill_proto::{Ask, IdGen, NodeId, ReviewBlock, ReviewMediaKind, ThreadId};
use serde_json::{json, Value};

/// The smallest PNG there is: one transparent pixel.
const PIXEL: &[u8] = &[
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
];
const SVG: &[u8] = b"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 1 1\"><rect width=\"1\" height=\"1\"/></svg>";
const MP4: &[u8] = b"\0\0\0\x18ftypmp42\0\0\0\0mp42isom a short clip";
const PAGE: &[u8] = b"<!doctype html><h1>Direction A</h1><p>Two columns of cards.</p>";
const PDF: &[u8] = b"%PDF-1.4 the report";

/// What the stand-in machine holds, by the end of each path.
const FILES: &[(&str, &[u8])] = &[("/shots/hero.png", PIXEL), ("/shots/logo.svg", SVG), ("/clips/walk.mp4", MP4), ("/mock/page.html", PAGE), ("/out/report.pdf", PDF)];

fn read_of(frame: &HubFrame) -> Option<ReadFile> {
    match frame {
        HubFrame::ReadFile(order) => Some(order.clone()),
        _ => None,
    }
}

/// A command sent off the runtime, as [`send_as`] sends one.
type Sent = tokio::task::JoinHandle<Result<Value, Value>>;

/// The next read `command` has the machine asked for. A command that ends
/// first (refused, say) fails the test at once with its answer, rather
/// than after the whole wait for a read that never comes.
async fn next_read(node: &mut StandIn, command: &mut Sent, what: &str) -> ReadFile {
    tokio::select! {
        biased;
        order = node.until(what, read_of) => order,
        ended = command => panic!("the command ended before {what}: {ended:?}"),
    }
}

/// Answers the `reads` reads of `command` on the stand-in machine from
/// `FILES`: a path it holds none at is not there, as a machine says it;
/// `huge` is said to be 30 MiB. Gives back the paths read, in order.
async fn serve(node: &mut StandIn, command: &mut Sent, reads: usize) -> Vec<String> {
    let mut paths = Vec::new();
    for n in 1..=reads {
        let order = next_read(node, command, &format!("read {n} of {reads} on the machine")).await;
        let piece = if order.path.ends_with("/huge.mp4") {
            FilePiece { id: order.id.clone(), path: order.path.clone(), size: 30 << 20, base64: Some(base64_encode(MP4)), length: MP4.len() as u64, ..FilePiece::default() }
        } else {
            match FILES.iter().find(|(end, _)| order.path.ends_with(end)) {
                Some((_, bytes)) => {
                    let start = (order.offset as usize).min(bytes.len());
                    let end = start.saturating_add(order.length.unwrap_or(u64::MAX).min(usize::MAX as u64) as usize).min(bytes.len());
                    let chunk = &bytes[start..end];
                    FilePiece { id: order.id.clone(), path: order.path.clone(), offset: start as u64, size: bytes.len() as u64, base64: Some(base64_encode(chunk)), length: chunk.len() as u64, ..FilePiece::default() }
                }
                None => FilePiece { id: order.id.clone(), path: order.path.clone(), error: Some(format!("{}: No such file or directory (os error 2)", order.path)), ..FilePiece::default() },
            }
        };
        paths.push(order.path.clone());
        node.send(&NodeFrame::FilePiece(piece)).await;
    }
    paths
}

/// A command sent as the thread, off the runtime (the socket blocks).
fn send_as(hub: &Hub, thread: &ThreadId, t0: i64, name: &'static str, args: Value) -> Sent {
    let socket = hub.config.socket.clone();
    let token = hub.tokens.for_thread(thread, t0).unwrap();
    tokio::task::spawn_blocking(move || Client::connect(&socket, json!({ "kind": "thread", "token": token })).cmd(name, args))
}

/// A command sent as the thread under the id given (as a retry sends it
/// again), off the runtime.
fn send_with_id(hub: &Hub, thread: &ThreadId, t0: i64, id: &'static str, name: &'static str, args: Value) -> Sent {
    let socket = hub.config.socket.clone();
    let token = hub.tokens.for_thread(thread, t0).unwrap();
    tokio::task::spawn_blocking(move || {
        let answer = Client::connect(&socket, json!({ "kind": "thread", "token": token })).ask(json!({ "do": "command", "id": id, "name": name, "args": args }));
        if answer["ok"] == true {
            Ok(answer["result"].clone())
        } else {
            Err(answer)
        }
    })
}

/// Nothing is read on the machine a while.
async fn nothing_read(node: &mut StandIn) {
    assert!(tokio::time::timeout(std::time::Duration::from_millis(500), node.until("no read", read_of)).await.is_err(), "the machine was asked to read");
}

fn read(client: &mut Client, name: &str, args: Value) -> Result<Value, Value> {
    let answer = client.ask(json!({ "do": "read", "name": name, "args": args }));
    if answer["ok"] == true {
        Ok(answer["result"].clone())
    } else {
        Err(answer)
    }
}

fn said(refused: &Value) -> String {
    refused["error"].as_str().map(str::to_owned).unwrap_or_else(|| refused.to_string())
}

async fn ask_titled(hub: &Hub, title: &str) -> Ask {
    let title = title.to_owned();
    hub.record.read(move |store| Ok(store.all::<Ask>()?.into_iter().find(|a| a.title == title))).await.unwrap().expect("the ask")
}

/// The ids the hub keeps files under.
fn kept_ids(data: &std::path::Path) -> Vec<String> {
    let mut ids: Vec<String> = std::fs::read_dir(data.join("uploads").join(".index")).map(|dir| dir.flatten().filter_map(|e| e.file_name().to_string_lossy().strip_suffix(".json").map(str::to_owned)).collect()).unwrap_or_default();
    ids.sort();
    ids
}

fn att_id(src: &str) -> String {
    src.strip_prefix("pill-att://").unwrap_or_else(|| panic!("kept as an attachment: {src}")).to_owned()
}

/// Why an agent asks, as every agent's ask says it.
const CONTEXT: &str = "The landing page needs its hero picked before Friday's launch; each answer ships that one.";

fn choice() -> Value {
    json!([{ "kind": "choice", "question": "Which hero?", "options": [{ "id": "bold", "label": "Bold", "consequence": "Ships Friday." }, { "id": "calm", "label": "Calm", "consequence": "Ships Monday." }] }])
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn what_an_ask_shows_by_its_paths_is_kept_with_it() {
    let scratch = Scratch::new("ask-media-snapshot");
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
    member.done("node.pair", json!({ "id": node_id, "name": "the studio", "public_key": pill_hub::keys::digest(key) }));
    let project = member.created("project.create", json!({ "name": "Brand" }));
    let designer: ThreadId = member.created("thread.create", json!({ "project": project, "title": "Landing page", "folder": "/work/brand" })).parse().unwrap();
    let (mut node, _) = StandIn::welcomed(&format!("ws://{}", hub.node_address()), node_id.as_str(), key).await;
    wait("the node, connected", SOON, || (member.get("nodes", json!({}))["nodes"][0]["connected"] == true).then_some(()));

    // The thread's token is taken once the hub has seated it: with the
    // new project's setup discussion's first turn to place as well, that
    // can come a moment after the thread is made.
    drop(connect_thread(&hub, &designer, t0));
    // Raised with paths everywhere an ask may name one: each file read
    // once, in the thread's folder, and kept.
    let before = kept_ids(&data);
    let mut raising = send_as(
        &hub,
        &designer,
        t0,
        "ask.raise",
        json!({
            "title": "Pick the hero",
            "context": CONTEXT,
            "blocks": [
                { "kind": "media", "src": "shots/hero.png", "caption": "The bold one" },
                { "kind": "gallery", "items": [{ "src": "shots/hero.png", "title": "First take" }, { "src": "/work/brand/shots/logo.svg" }, { "src": "clips/walk.mp4" }] },
                { "kind": "compare", "items": [
                    { "label": "Logo", "block": { "kind": "media", "src": "/work/brand/shots/logo.svg" } },
                    { "label": "Page", "block": { "kind": "html_view", "path": "mock/page.html" } },
                ] },
            ],
            "attachments": [{ "kind": "picture", "at": "shots/hero.png" }, { "kind": "file", "at": "out/report.pdf" }],
            "parts": choice(),
        }),
    );
    let read_paths = serve(&mut node, &mut raising, 5).await;
    raising.await.unwrap().expect("raised");
    assert!(read_paths.iter().all(|p| p.starts_with("/work/brand/")), "in its folder: {read_paths:?}");
    let mut once = read_paths.clone();
    once.sort();
    once.dedup();
    assert_eq!(once.len(), 5, "each file read once: {read_paths:?}");
    let ask = ask_titled(&hub, "Pick the hero").await;
    let ReviewBlock::Media(hero) = &ask.blocks[0] else { panic!("{:?}", ask.blocks[0]) };
    assert_eq!((hero.media_kind, hero.mime.as_str(), hero.caption.as_str(), hero.title.as_str()), (Some(ReviewMediaKind::Image), "image/png", "The bold one", ""));
    let hero_id = att_id(&hero.src);
    let ReviewBlock::Gallery(gallery) = &ask.blocks[1] else { panic!() };
    assert_eq!((att_id(&gallery.items[0].src), gallery.items[0].title.as_str()), (hero_id.clone(), "First take"), "the same path, the same file kept");
    let logo_id = att_id(&gallery.items[1].src);
    assert_eq!((gallery.items[1].media_kind, gallery.items[1].mime.as_str()), (Some(ReviewMediaKind::Image), "image/svg+xml"));
    // Untitled, and no caption: called by their files' names, never all "Picture".
    assert_eq!((gallery.items[1].title.as_str(), gallery.items[2].title.as_str()), ("logo.svg", "walk.mp4"));
    let clip_id = att_id(&gallery.items[2].src);
    assert_eq!(gallery.items[2].media_kind, Some(ReviewMediaKind::Video));
    assert!(gallery.items[2].mime.starts_with("video/"), "{}", gallery.items[2].mime);
    let ReviewBlock::Compare(compare) = &ask.blocks[2] else { panic!() };
    let ReviewBlock::Media(logo) = &*compare.items[0].block else { panic!() };
    assert_eq!(att_id(&logo.src), logo_id);
    let ReviewBlock::HtmlView(page) = &*compare.items[1].block else { panic!() };
    assert!(page.html.is_empty(), "a page kept as a file, so it still sizes itself");
    let page_id = att_id(&page.path);
    // A picture it brings: the file it is kept as, by its name and type.
    let pill_proto::ask::Attachment::File { at, title, media_type, .. } = &ask.attachments[0] else { panic!("{:?}", ask.attachments[0]) };
    assert_eq!((att_id(at), title.as_str(), media_type.as_deref()), (hero_id.clone(), "hero.png", Some("image/png")));
    let pill_proto::ask::Attachment::File { at, title, media_type, .. } = &ask.attachments[1] else { panic!() };
    let report_id = att_id(at);
    assert_eq!((title.as_str(), media_type.as_deref()), ("report.pdf", Some("application/pdf")));
    let mut new: Vec<String> = kept_ids(&data).into_iter().filter(|id| !before.contains(id)).collect();
    new.sort();
    let mut named = vec![hero_id.clone(), logo_id.clone(), clip_id.clone(), page_id.clone(), report_id.clone()];
    named.sort();
    assert_eq!(new, named, "five files kept, no more");
    for id in &named {
        assert!(!data.join("uploads").join(".index").join(format!("{id}.made")).exists(), "never pruned as a made file");
        assert!(!data.join("uploads").join(".index").join(format!("{id}.upload")).exists(), "never forgotten as an unsent upload");
        // Q5: noted as made in the asking thread, as it was kept.
        let noted = pill_hub::attachments::made_in(&data.join("uploads"), &pill_proto::AttachmentId::parse(id).unwrap());
        assert_eq!(noted.as_deref(), Some(designer.as_str()), "{id}: noted as made in the thread that asked");
    }

    // A file not there refuses the ask, naming its path; one kept before it
    // in the same ask is let go, and the earlier ask's own is untouched.
    let before = kept_ids(&data);
    let mut refusing = send_as(&hub, &designer, t0, "ask.raise", json!({ "title": "Missing", "context": CONTEXT, "blocks": [{ "kind": "gallery", "items": [{ "src": "shots/hero.png" }, { "src": "shots/gone.png" }] }], "parts": choice() }));
    serve(&mut node, &mut refusing, 2).await;
    let refused = refusing.await.unwrap().expect_err("refused");
    let words = said(&refused);
    assert!(words.contains("shots/gone.png could not be read to keep with the ask") && words.contains("name a file that is there"), "{refused}");
    assert_eq!(kept_ids(&data), before, "nothing left kept");
    assert!(std::path::Path::new(&pill_hub::attachments::recall(&data.join("uploads"), &hero_id.parse().unwrap()).expect("still kept").path).exists());

    // No such ask to update: no ask of this thread's, so nothing is read,
    // and the record refuses it.
    let updating = send_as(&hub, &designer, t0, "ask.update", json!({ "ask": "ask_01ARZ3NDEKTSV4RRFFQ69G5FAV", "reason": "New shot", "blocks": [{ "kind": "media", "src": "shots/hero.png" }] }));
    nothing_read(&mut node).await;
    assert!(updating.await.unwrap().is_err(), "no such ask");
    assert_eq!(kept_ids(&data), before, "nothing left kept for a refused command");

    // Told again under its id, once its file is gone: answered as the first
    // time, from what was kept then, nothing read again. The same id with
    // other words is refused as reused, nothing read either.
    let args = json!({ "title": "Told again", "context": CONTEXT, "blocks": [{ "kind": "media", "src": "shots/again.png" }], "parts": choice() });
    let mut first = send_with_id(&hub, &designer, t0, "cmd-ask-told-again", "ask.raise", args.clone());
    let order = next_read(&mut node, &mut first, "the first try's read").await;
    node.send(&NodeFrame::FilePiece(FilePiece { id: order.id.clone(), path: order.path.clone(), size: PIXEL.len() as u64, base64: Some(base64_encode(PIXEL)), length: PIXEL.len() as u64, ..FilePiece::default() })).await;
    let first = first.await.unwrap().expect("raised");
    let kept_once = kept_ids(&data);
    let again = send_with_id(&hub, &designer, t0, "cmd-ask-told-again", "ask.raise", args.clone());
    nothing_read(&mut node).await;
    let again = again.await.unwrap().expect("answered as the first time");
    assert_eq!(again["output"], first["output"], "the same ask: {again}");
    assert_eq!(kept_ids(&data), kept_once, "nothing kept again");
    let ReviewBlock::Media(told) = &ask_titled(&hub, "Told again").await.blocks[0] else { panic!() };
    assert!(told.src.starts_with("pill-att://"));
    let mut other = args.clone();
    other["title"] = json!("Told again, other words");
    let reused = send_with_id(&hub, &designer, t0, "cmd-ask-told-again", "ask.raise", other);
    nothing_read(&mut node).await;
    let reused = reused.await.unwrap().expect_err("reused");
    assert!(reused.to_string().contains("already used for a different command"), "{reused}");
    assert_eq!(kept_ids(&data), kept_once);

    // Checked before anything is read: a gallery past its most, or more
    // files than one ask keeps at once, is refused with nothing read.
    let many: Vec<Value> = (0..13).map(|n| json!({ "src": format!("shots/{n}.png") })).collect();
    let refusing = send_as(&hub, &designer, t0, "ask.raise", json!({ "title": "Too many", "context": CONTEXT, "blocks": [{ "kind": "gallery", "items": many }], "parts": choice() }));
    nothing_read(&mut node).await;
    assert!(said(&refusing.await.unwrap().expect_err("refused")).contains("a gallery holds 1 to 12 items"));
    let pictures: Vec<Value> = (0..65).map(|n| json!({ "kind": "picture", "at": format!("shots/{n}.png") })).collect();
    let refusing = send_as(&hub, &designer, t0, "ask.raise", json!({ "title": "Too many files", "context": CONTEXT, "attachments": pictures, "parts": choice() }));
    nothing_read(&mut node).await;
    assert!(said(&refusing.await.unwrap().expect_err("refused")).contains("at most 64 files"));
    assert_eq!(kept_ids(&data), kept_once);

    // Raised for another thread (one this thread started): its paths name
    // that thread's files, never read on this one's behalf; left as they are.
    member.harness("a-harness");
    let helper: ThreadId = connect_thread(&hub, &designer, t0).created("thread.create", json!({ "title": "Crop the shots", "project": project, "harness": "a-harness", "parent": { "thread": designer, "as": "helper" } })).parse().unwrap();
    let raising = send_as(&hub, &designer, t0, "ask.raise", json!({ "thread": helper, "title": "For the helper", "context": CONTEXT, "blocks": [{ "kind": "media", "src": "shots/hero.png" }], "parts": choice() }));
    nothing_read(&mut node).await;
    raising.await.unwrap().expect("raised for the helper");
    let for_helper = ask_titled(&hub, "For the helper").await;
    let ReviewBlock::Media(theirs) = &for_helper.blocks[0] else { panic!() };
    assert_eq!(theirs.src, "shots/hero.png");
    // Nor when this thread updates that ask.
    let updating = send_as(&hub, &designer, t0, "ask.update", json!({ "ask": for_helper.id, "reason": "Another shot", "blocks": [{ "kind": "media", "src": "shots/logo.svg" }] }));
    nothing_read(&mut node).await;
    if updating.await.unwrap().is_ok() {
        let ReviewBlock::Media(theirs) = &ask_titled(&hub, "For the helper").await.blocks[0] else { panic!() };
        assert_eq!(theirs.src, "shots/logo.svg", "left as it is");
    }
    assert_eq!(kept_ids(&data), kept_once);

    // Updated: its new blocks kept as well.
    let mut updating = send_as(&hub, &designer, t0, "ask.update", json!({ "ask": ask.id, "reason": "A clip too", "blocks": [{ "kind": "media", "src": "clips/walk.mp4", "title": "The walk" }] }));
    serve(&mut node, &mut updating, 1).await;
    updating.await.unwrap().expect("updated");
    let updated = ask_titled(&hub, "Pick the hero").await;
    let ReviewBlock::Media(walk) = &updated.blocks[0] else { panic!() };
    assert_eq!((walk.title.as_str(), walk.media_kind), ("The walk", Some(ReviewMediaKind::Video)));
    let walk_id = att_id(&walk.src);

    // Too large to keep: left where it is, read from its machine as before.
    let mut raising = send_as(&hub, &designer, t0, "ask.raise", json!({ "title": "A long clip", "context": CONTEXT, "blocks": [{ "kind": "media", "src": "clips/huge.mp4" }], "parts": choice() }));
    serve(&mut node, &mut raising, 1).await;
    raising.await.unwrap().expect("raised");
    let ReviewBlock::Media(huge) = &ask_titled(&hub, "A long clip").await.blocks[0] else { panic!() };
    assert_eq!((huge.src.as_str(), huge.media_kind), ("clips/huge.mp4", None));

    // The machine goes away mid-read: the rest of what the ask names there
    // is left as it is, none of it waited for; what was read is kept.
    let mut raising = send_as(&hub, &designer, t0, "ask.raise", json!({ "title": "Away mid-read", "context": CONTEXT, "blocks": [{ "kind": "gallery", "items": [{ "src": "shots/hero.png" }, { "src": "shots/logo.svg" }, { "src": "clips/walk.mp4" }] }], "parts": choice() }));
    serve(&mut node, &mut raising, 1).await;
    let second = next_read(&mut node, &mut raising, "the second read").await;
    assert!(second.path.ends_with("/shots/logo.svg"));
    drop(node);
    // At most one wait for the read under way (the machine's answer due
    // within 20 s), never one more for each file after it.
    let raised = tokio::time::timeout(std::time::Duration::from_secs(32), raising).await.expect("not waited on, file by file").unwrap();
    raised.expect("raised");
    let ReviewBlock::Gallery(away) = &ask_titled(&hub, "Away mid-read").await.blocks[0] else { panic!() };
    let srcs: Vec<&str> = away.items.iter().map(|m| m.src.as_str()).collect();
    assert!(srcs[0].starts_with("pill-att://") && srcs[1..] == ["shots/logo.svg", "clips/walk.mp4"], "{srcs:?}");

    // The machine away: everything kept still shows in the ask's thread,
    // as the member's app reads it there, byte for byte.
    wait("the node, away", SOON, || (member.get("nodes", json!({}))["nodes"][0]["connected"] == false).then_some(()));
    let picture = read(&mut member, "attachment.picture", json!({ "attachment": hero_id, "thread": designer })).expect("the picture still shows");
    assert_eq!(base64_decode(picture["bytes_b64"].as_str().unwrap()).unwrap(), PIXEL);
    for (id, bytes) in [(&logo_id, SVG), (&clip_id, MP4), (&page_id, PAGE), (&report_id, PDF), (&walk_id, MP4)] {
        let file = read(&mut member, "attachment.file", json!({ "attachment": id, "thread": designer })).unwrap_or_else(|why| panic!("{id}: {why}"));
        assert_eq!(base64_decode(file["bytes_b64"].as_str().unwrap()).unwrap(), bytes, "{id}");
    }
    let mut thread = connect_thread(&hub, &designer, t0);
    // And with no machine to read on, an ask is raised with its path as it
    // was, as before.
    thread.cmd("ask.raise", json!({ "title": "Offline", "context": CONTEXT, "blocks": [{ "kind": "media", "src": "shots/hero.png" }], "parts": choice() })).expect("raised");
    let ReviewBlock::Media(offline) = &ask_titled(&hub, "Offline").await.blocks[0] else { panic!() };
    assert_eq!(offline.src, "shots/hero.png");
    drop(thread);
    drop(member);
    hub.stop().await;
}

// ------------------------------------------- a thread in a cloud sandbox
//
// `itm_01MABPF4T0JZFGR7NNQPE1287X`: an ask raised in a cloud sandbox keeps
// what it brings by its paths there, read over the sandbox's link alone;
// never read on the owner's machine in its stead, nor left naming a path
// that goes with the sandbox.

#[cfg(unix)]
use std::collections::HashMap;
#[cfg(unix)]
use std::sync::Mutex;
#[cfg(unix)]
use std::time::Duration;

#[cfg(unix)]
use pill_hub::sandbox_links::{Binding, BindingState, SandboxLinks};
#[cfg(unix)]
use pill_proto::{Actor, Command, Envelope, Rejected, SandboxProviderId};

/// Where the stand-in sandbox's thread works.
#[cfg(unix)]
const WORKSPACE: &str = "/workspace";

/// What a stand-in node (a sandbox's server, or a machine) holds, by path,
/// and what it was asked.
#[cfg(unix)]
#[derive(Default)]
struct Disk {
    files: HashMap<String, Vec<u8>>,
    reads: Vec<ReadFile>,
    /// Run once as the first read comes, before it is answered.
    on_read: Option<Box<dyn FnOnce() + Send>>,
    /// Set: the node hangs up.
    hang_up: bool,
}

/// The node: each file it holds read as a node reads it, one it does not
/// hold refused as missing; gone once told to hang up.
#[cfg(unix)]
fn serve_disk(mut node: StandIn, disk: Arc<Mutex<Disk>>) {
    tokio::spawn(async move {
        loop {
            let frame = match node.next(Duration::from_millis(100)).await {
                Ok(frame) => frame,
                Err(why) if why == "no frame in time" && !disk.lock().unwrap().hang_up => continue,
                Err(_) => break,
            };
            match frame {
                HubFrame::CreateThread(create) => node.applied(&create.id).await,
                HubFrame::Settings(settings) => node.applied(&settings.id).await,
                HubFrame::Tools(tools) => node.applied(&tools.id).await,
                HubFrame::ReadFile(order) => {
                    let (held, hook) = {
                        let mut disk = disk.lock().unwrap();
                        disk.reads.push(order.clone());
                        (disk.files.get(&order.path).cloned(), disk.on_read.take())
                    };
                    if let Some(hook) = hook {
                        hook();
                    }
                    let answer = match held {
                        Some(bytes) => {
                            let from = (order.offset as usize).min(bytes.len());
                            let to = (order.offset + order.length.unwrap_or(1 << 20)).min(bytes.len() as u64) as usize;
                            FilePiece { id: order.id.clone(), path: order.path.clone(), offset: order.offset, size: bytes.len() as u64, length: (to - from) as u64, base64: Some(base64_encode(&bytes[from..to])), ..FilePiece::default() }
                        }
                        None => FilePiece { id: order.id.clone(), path: order.path.clone(), error: Some(format!("{}: no such file", order.path)), ..FilePiece::default() },
                    };
                    node.send(&NodeFrame::FilePiece(answer)).await;
                }
                _ => {}
            }
        }
        node.close().await;
    });
}

/// A Pill Sandbox provider that runs nothing (`describe` alone): enough
/// for a binding to name one.
#[cfg(unix)]
async fn lab(scratch: &Scratch, hub: &Hub, member: &mut Client) -> SandboxProviderId {
    let program = scratch.dir.join("pill-sandbox-lab");
    std::fs::write(&program, "#!/bin/sh\necho '{\"api\":1,\"name\":\"Lab\",\"fields\":{}}'\n").unwrap();
    std::fs::set_permissions(&program, <std::fs::Permissions as std::os::unix::fs::PermissionsExt>::from_mode(0o755)).unwrap();
    member.done("sandbox_provider.add", json!({ "kind": "custom", "plugin": program.display().to_string(), "name": "Lab" }));
    let providers = hub.record.read(|store| Ok(store.find::<pill_proto::Workspace>(pill_proto::WORKSPACE_KEY)?.expect("the workspace").sandbox_providers)).await.unwrap();
    providers.into_iter().find(|p| p.name == "Lab").expect("the provider").id
}

#[cfg(unix)]
fn bind(links: &SandboxLinks, thread: &ThreadId, provider: &SandboxProviderId, link: &NodeId, state: BindingState) {
    let binding = Binding {
        thread: thread.clone(),
        provider: provider.clone(),
        sandbox_id: format!("sb-{thread}"),
        link: link.clone(),
        state,
        isolated: true,
        closed: false,
        fresh: false,
        workspace: WORKSPACE.to_owned(),
        inbound: String::new(),
        last_active_at: SB_T0,
        created_at: SB_T0,
        secret_key: format!("sandbox_thread:{thread}"),
    };
    links.put_binding_for_tests(&binding).unwrap();
}

#[cfg(unix)]
const SB_T0: i64 = 1_900_000_000_000;

/// A node paired with the hub and connected, serving its own disk.
#[cfg(unix)]
async fn connected(hub: &Hub, member: &mut Client, name: &str, key: &str) -> (NodeId, Arc<Mutex<Disk>>) {
    let node: NodeId = IdGen::new().id(SB_T0);
    member.done("node.pair", json!({ "id": node, "name": name, "public_key": pill_hub::keys::digest(key) }));
    let stand_in = match StandIn::hello_full(&format!("ws://{}", hub.node_address()), node.as_str(), key, None, false, &["durable_steer"]).await {
        Greeted::Welcomed(stand_in, _) => stand_in,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    };
    said_connected(hub, &node).await;
    let disk = Arc::new(Mutex::new(Disk::default()));
    serve_disk(stand_in, disk.clone());
    (node, disk)
}

/// A hub with a cloud sandbox's server and the owner's Mac, both
/// connected and each holding the same paths (the Mac its own bytes):
/// `boxed` runs in the sandbox, `local` at the Mac's place.
#[cfg(unix)]
struct Boxed {
    _scratch: Scratch,
    hub: Hub,
    member: Client,
    project: String,
    provider: SandboxProviderId,
    boxed: ThreadId,
    link: NodeId,
    sandbox: Arc<Mutex<Disk>>,
    mac: NodeId,
    machine: Arc<Mutex<Disk>>,
    mac_place: String,
    local: ThreadId,
}

#[cfg(unix)]
async fn boxed(name: &str) -> Boxed {
    let scratch = Scratch::new(name);
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(SB_T0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    // The reaper looks once as the hub starts, before any binding is made,
    // and not again while a test runs: a binding going stays going.
    config.sandbox_check_ms = 3_600_000;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner.to_string(), "key": hub.keys.local_key() }));
    let provider = lab(&scratch, &hub, &mut member).await;
    let (link, sandbox) = connected(&hub, &mut member, "sb-server", "the-key-of-the-box").await;
    let (mac, machine) = connected(&hub, &mut member, "the Mac", "the-mac's-key").await;
    let places = member.get("rows", json!({ "kind": "place" }));
    let mac_place = places.as_array().unwrap().iter().find(|place| place["row"]["node"].as_str() == Some(mac.as_str())).expect("the Mac's place")["row"]["id"].as_str().unwrap().to_owned();
    let project = member.created("project.create", json!({ "name": "Mock-ups" }));
    let boxed = ThreadId::parse(&member.created("thread.create", json!({ "project": project, "title": "Pick the mock-up" }))).unwrap();
    let local = ThreadId::parse(&member.created("thread.create", json!({ "project": project, "title": "On the Mac", "place": mac_place }))).unwrap();
    bind(&hub.sandbox_links, &boxed, &provider, &link, BindingState::Running);
    let b = Boxed { _scratch: scratch, hub, member, project, provider, boxed, link, sandbox, mac, machine, mac_place, local };
    for (path, bytes) in [("/workspace/mock-am/out/desktop-light-picked.png", PIXEL), ("/workspace/mock-am/out/phone-dark-picked.png", PIXEL), ("/workspace/shot.png", PIXEL), ("/workspace/report.pdf", PDF)] {
        b.sandbox.lock().unwrap().files.insert(path.to_owned(), bytes.to_vec());
        // The same paths on the owner's Mac: never what is read instead.
        b.machine.lock().unwrap().files.insert(path.to_owned(), b"the owner's own".to_vec());
    }
    b.machine.lock().unwrap().files.insert("/etc/hosts".into(), b"127.0.0.1 localhost\n".to_vec());
    b
}

#[cfg(unix)]
impl Boxed {
    /// `ask.raise` as `from`, under `id`, titled `title`, bringing
    /// `attachments`.
    async fn raise_as(&self, from: &ThreadId, id: &str, title: &str, attachments: Value) -> Result<pill_proto::Applied, Rejected> {
        let raise = serde_json::from_value(json!({ "title": title, "context": CONTEXT, "attachments": attachments, "parts": choice() })).expect("an ask");
        self.hub.way.apply(Envelope::new(id, Actor::Thread { thread: from.clone() }, Command::AskRaise(raise))).await
    }

    /// A thread at the Mac's place with a sandbox binding of its own in
    /// `state` (going or gone), its row naming no provider yet: with no
    /// sandbox in mind, what it names would be read on the Mac.
    fn going(&mut self, title: &str, state: BindingState) -> ThreadId {
        let thread = ThreadId::parse(&self.member.created("thread.create", json!({ "project": self.project, "title": title, "place": self.mac_place }))).unwrap();
        bind(&self.hub.sandbox_links, &thread, &self.provider, &self.link, state);
        thread
    }

    fn reads(&self) -> (usize, usize) {
        (self.sandbox.lock().unwrap().reads.len(), self.machine.lock().unwrap().reads.len())
    }

    fn kept(&self) -> Vec<String> {
        kept_ids(&self.hub.config.data)
    }

    async fn asked(&self, title: &str) -> Option<Ask> {
        let title = title.to_owned();
        self.hub.record.read(move |store| Ok(store.all::<Ask>()?.into_iter().find(|a| a.title == title))).await.unwrap()
    }
}

#[cfg(unix)]
fn refusal(applied: Result<pill_proto::Applied, Rejected>) -> String {
    match applied {
        Ok(done) => panic!("taken: {:?}", done.output),
        Err(why) => format!("{why:?} {why}"),
    }
}

/// The report's case: a sandbox thread's ask brings pictures by absolute
/// paths in its workspace. Each is read once over the sandbox's link, never
/// on the owner's Mac, and kept with the ask as the file it is (named,
/// typed); the owner still reads them, byte for byte, once the sandbox's
/// link is gone.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_sandbox_threads_ask_keeps_its_workspace_pictures_over_its_link_alone() {
    let mut b = boxed("ask-media-sandbox-pictures").await;
    let shots = ["/workspace/mock-am/out/desktop-light-picked.png", "/workspace/mock-am/out/phone-dark-picked.png"];
    let attachments: Vec<Value> = shots.iter().map(|at| json!({ "kind": "picture", "at": at })).collect();
    b.raise_as(&b.boxed, "pictures", "Pick the mock-up", json!(attachments)).await.expect("raised");
    assert_eq!(b.reads(), (2, 0), "each read once, over the sandbox's link; never on the Mac");
    let paths: Vec<String> = b.sandbox.lock().unwrap().reads.iter().map(|r| r.path.clone()).collect();
    assert_eq!(paths, shots);
    let ask = b.asked("Pick the mock-up").await.expect("the ask");
    let mut ids = Vec::new();
    for (attachment, shot) in ask.attachments.iter().zip(shots) {
        let pill_proto::ask::Attachment::File { at, title, media_type, .. } = attachment else { panic!("kept as a file: {attachment:?}") };
        assert_eq!((title.as_str(), media_type.as_deref()), (shot.rsplit('/').next().unwrap(), Some("image/png")));
        assert!(!at.contains("/workspace"), "no path that goes with the sandbox: {at}");
        ids.push(att_id(at));
    }
    let mut kept = b.kept();
    kept.sort();
    let mut named = ids.clone();
    named.sort();
    assert_eq!(kept, named, "kept with the ask, no more");

    // The sandbox's link gone: still shown, from the hub.
    b.sandbox.lock().unwrap().hang_up = true;
    wait("the sandbox's link, away", SOON, || (!b.hub.nodes.outbox().connected(&b.link)).then_some(()));
    for id in &ids {
        let file = read(&mut b.member, "attachment.file", json!({ "attachment": id, "thread": b.boxed })).unwrap_or_else(|why| panic!("{id}: {why}"));
        assert_eq!(base64_decode(file["bytes_b64"].as_str().unwrap()).unwrap(), PIXEL, "{id}");
    }
    assert_eq!(b.reads().1, 0, "never read on the Mac");
    b.hub.stop().await;
}

/// A thread whose sandbox binding is going (`Destroying`) or gone
/// (`Expired`) before its row names the provider it ran at: still a
/// sandbox's thread, so its ask is refused as its sandbox being away, with
/// nothing read on the Mac its place names (connected or away) and no ask
/// left naming a path that went with the sandbox. A file read for it
/// directly is refused alike, never read on the Mac.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_thread_whose_sandbox_is_going_or_gone_never_reads_on_the_mac() {
    let mut b = boxed("ask-media-sandbox-going").await;
    let files = b.hub.way.files().expect("the hub reads files").clone();
    for (n, state) in [BindingState::Destroying, BindingState::Expired].into_iter().enumerate() {
        let thread = b.going(&format!("Going {n}"), state);
        let title = format!("From a sandbox {state:?}");
        let why = refusal(b.raise_as(&thread, &format!("going-{n}"), &title, json!([{ "kind": "picture", "at": "/workspace/shot.png" }])).await);
        assert!(why.contains("/workspace/shot.png") && why.contains(pill_hub::files::SANDBOX_AWAY) && why.contains("cloud sandbox"), "{state:?}: {why}");
        assert_eq!(b.reads(), (0, 0), "{state:?}: nothing read, never on the Mac");
        assert!(b.asked(&title).await.is_none(), "{state:?}: no ask naming its sandbox's path");
        assert!(b.kept().is_empty(), "{state:?}");
        let direct = files.thread_file(&b.hub.record, &thread, "/workspace/shot.png", false, 1 << 20).await;
        assert!(direct.as_ref().is_err_and(|why| why.sandbox_away()), "{state:?}: {direct:?}");
        assert_eq!(b.reads(), (0, 0), "{state:?}: a read for it is never sent to the Mac");
    }

    // The Mac away: still refused, never raised with its path left as it was.
    b.machine.lock().unwrap().hang_up = true;
    wait("the Mac, away", SOON, || (!b.hub.nodes.outbox().connected(&b.mac)).then_some(()));
    for (n, state) in [BindingState::Destroying, BindingState::Expired].into_iter().enumerate() {
        let thread = b.going(&format!("Going, the Mac away {n}"), state);
        let title = format!("The Mac away {state:?}");
        let why = refusal(b.raise_as(&thread, &format!("away-{n}"), &title, json!([{ "kind": "picture", "at": "/workspace/shot.png" }])).await);
        assert!(why.contains(pill_hub::files::SANDBOX_AWAY), "{state:?}: {why}");
        assert!(b.asked(&title).await.is_none(), "{state:?}: no ask left naming /workspace/shot.png");
        assert!(files.thread_file(&b.hub.record, &thread, "/workspace/shot.png", false, 1 << 20).await.is_err_and(|why| why.sandbox_away()), "{state:?}");
    }
    assert_eq!(b.reads(), (0, 0));
    assert!(b.kept().is_empty());
    b.hub.stop().await;
}

/// The sandbox goes between the ask's first file and its second: refused
/// as its sandbox being away before the second is read, on any machine;
/// the first, kept already, is let go.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_sandbox_going_between_two_reads_refuses_the_ask_and_keeps_nothing() {
    let b = boxed("ask-media-sandbox-mid-read").await;
    let (links, thread, provider, link) = (b.hub.sandbox_links.clone(), b.boxed.clone(), b.provider.clone(), b.link.clone());
    b.sandbox.lock().unwrap().on_read = Some(Box::new(move || bind(&links, &thread, &provider, &link, BindingState::Destroying)));
    let why = refusal(b.raise_as(&b.boxed, "mid-read", "Going mid-read", json!([{ "kind": "picture", "at": "/workspace/mock-am/out/desktop-light-picked.png" }, { "kind": "picture", "at": "/workspace/mock-am/out/phone-dark-picked.png" }])).await);
    assert!(why.contains("/workspace/mock-am/out/phone-dark-picked.png") && why.contains(pill_hub::files::SANDBOX_AWAY), "{why}");
    assert_eq!(b.reads(), (1, 0), "the first read over its link, the second nowhere");
    assert!(b.kept().is_empty(), "the first, kept, let go");
    assert!(b.asked("Going mid-read").await.is_none());
    b.hub.stop().await;
}

/// A sandbox thread's ask bringing a `file://` address as a picture or a
/// file, or a local path or `file://` address as a link, is refused in
/// words saying how to bring it, nothing read; a web address as a link
/// goes. On the Mac, all as before: a `file://` file and a local link are
/// raised as they are.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_sandbox_threads_ask_never_brings_a_local_address_the_hub_does_not_keep() {
    let b = boxed("ask-media-sandbox-local").await;
    for (n, (attachment, says)) in [
        (json!({ "kind": "picture", "at": "file:///workspace/shot.png" }), "without `file://`"),
        (json!({ "kind": "file", "at": "FILE:///workspace/report.pdf" }), "without `file://`"),
        (json!({ "kind": "link", "at": "/workspace/shot.png", "title": "Shot" }), "kind: \"file\""),
        (json!({ "kind": "link", "at": "file:///workspace/shot.png", "title": "Shot" }), "kind: \"picture\""),
        // A path in its folder, as the app reads one.
        (json!({ "kind": "link", "at": "shots/a.png", "title": "Shot" }), "kind: \"file\""),
        (json!({ "kind": "link", "at": "out/report.md", "title": "Report" }), "kind: \"file\""),
    ]
    .into_iter()
    .enumerate()
    {
        let title = format!("Local {n}");
        let at = attachment["at"].as_str().unwrap().to_owned();
        let why = refusal(b.raise_as(&b.boxed, &format!("local-{n}"), &title, json!([{ "kind": "picture", "at": "/workspace/shot.png" }, attachment])).await);
        assert!(why.contains(&at) && why.contains(says) && why.contains("keeps a copy with the ask"), "{at}: {why}");
        assert!(b.asked(&title).await.is_none(), "{at}");
        assert_eq!(b.reads(), (0, 0), "{at}: refused before anything is read");
    }
    assert!(b.kept().is_empty());

    // A web address as a link goes, as it is; so does a name that is no
    // file's path (an address, a version).
    let links = ["https://example.com/pr/1", "pill.dev", "v1.2.3"];
    let brought: Vec<Value> = links.iter().map(|at| json!({ "kind": "link", "at": at, "title": "Ref" })).collect();
    b.raise_as(&b.boxed, "web", "A pull request", json!(brought)).await.expect("raised");
    let ask = b.asked("A pull request").await.expect("the ask");
    for (attachment, want) in ask.attachments.iter().zip(links) {
        assert!(matches!(attachment, pill_proto::ask::Attachment::Link { at, .. } if at == want), "{:?}", ask.attachments);
    }
    assert_eq!(ask.attachments.len(), links.len());

    // On the Mac: as before, raised as they are, nothing read.
    b.raise_as(&b.local, "mac", "From the Mac", json!([{ "kind": "file", "at": "file:///etc/hosts" }, { "kind": "link", "at": "/Users/me/shot.png", "title": "Shot" }, { "kind": "link", "at": "shots/a.png", "title": "Shot" }])).await.expect("raised on the Mac");
    let ask = b.asked("From the Mac").await.expect("the ask");
    assert!(matches!(&ask.attachments[0], pill_proto::ask::Attachment::File { at, .. } if at == "file:///etc/hosts"), "{:?}", ask.attachments);
    assert!(matches!(&ask.attachments[1], pill_proto::ask::Attachment::Link { at, .. } if at == "/Users/me/shot.png"), "{:?}", ask.attachments);
    assert!(matches!(&ask.attachments[2], pill_proto::ask::Attachment::Link { at, .. } if at == "shots/a.png"), "{:?}", ask.attachments);
    assert_eq!(b.reads(), (0, 0));
    assert!(b.kept().is_empty());
    b.hub.stop().await;
}

/// Whether the hub still keeps a file, by its id.
fn still_kept(data: &std::path::Path, id: &str) -> bool {
    pill_hub::attachments::recall(&data.join("uploads"), &id.parse().unwrap()).is_some_and(|meta| std::path::Path::new(&meta.path).exists())
}

/// What an ask stops showing of the files kept with it (replaced by an
/// update, or brought by a draft merged into another ask without them) is
/// let go, but only once its time has passed and nothing in the record
/// names it then: never a file another ask shows, open or answered, nor
/// one the ask shows now, nor anything the hub did not keep for an ask.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn what_an_ask_stops_showing_is_let_go_once_nothing_names_it() {
    let scratch = Scratch::new("ask-media-dropped");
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
    member.done("node.pair", json!({ "id": node_id, "name": "the studio", "public_key": pill_hub::keys::digest(key) }));
    let project = member.created("project.create", json!({ "name": "Brand" }));
    let designer: ThreadId = member.created("thread.create", json!({ "project": project, "title": "Landing page", "folder": "/work/brand" })).parse().unwrap();
    let (mut node, _) = StandIn::welcomed(&format!("ws://{}", hub.node_address()), node_id.as_str(), key).await;
    wait("the node, connected", SOON, || (member.get("nodes", json!({}))["nodes"][0]["connected"] == true).then_some(()));
    // Its token is good only once the hub has seated it.
    drop(connect_thread(&hub, &designer, t0));
    let media = |src: String| json!({ "kind": "media", "src": src });
    let src_of = |block: &ReviewBlock| match block {
        ReviewBlock::Media(m) => att_id(&m.src),
        other => panic!("{other:?}"),
    };

    // An ask showing a picture and an SVG, kept with it.
    let mut raising = send_as(&hub, &designer, t0, "ask.raise", json!({ "title": "Pick the hero", "context": CONTEXT, "blocks": [media("shots/hero.png".into()), media("shots/logo.svg".into())], "parts": choice() }));
    serve(&mut node, &mut raising, 2).await;
    raising.await.unwrap().expect("raised");
    let pick = ask_titled(&hub, "Pick the hero").await;
    let (hero, logo) = (src_of(&pick.blocks[0]), src_of(&pick.blocks[1]));

    // Another, answered: its clip is the answer's evidence for good.
    let mut raising = send_as(&hub, &designer, t0, "ask.raise", json!({ "title": "The walk", "context": CONTEXT, "blocks": [media("clips/walk.mp4".into())], "parts": choice() }));
    serve(&mut node, &mut raising, 1).await;
    raising.await.unwrap().expect("raised");
    let walk_ask = ask_titled(&hub, "The walk").await;
    let walk = src_of(&walk_ask.blocks[0]);
    member.done("ask.answer", json!({ "ask": walk_ask.id, "part": "p1", "value": { "kind": "chosen", "options": ["bold"] }, "through": "the app" }));

    // A third, open, showing the SVG and the clip the others keep.
    let raising = send_as(&hub, &designer, t0, "ask.raise", json!({ "title": "Shares", "context": CONTEXT, "blocks": [media(format!("pill-att://{logo}")), media(format!("pill-att://{walk}"))], "parts": choice() }));
    nothing_read(&mut node).await;
    raising.await.unwrap().expect("raised");

    // The first updated to show a report instead: the picture and the SVG
    // are no longer shown there; the report is kept.
    let mut updating = send_as(&hub, &designer, t0, "ask.update", json!({ "ask": pick.id, "reason": "The report instead", "blocks": [media("out/report.pdf".into())] }));
    serve(&mut node, &mut updating, 1).await;
    updating.await.unwrap().expect("updated");
    let report = src_of(&ask_titled(&hub, "Pick the hero").await.blocks[0]);
    // The third updated to show the SVG alone: the clip no longer there.
    let shares = ask_titled(&hub, "Shares").await;
    let updating = send_as(&hub, &designer, t0, "ask.update", json!({ "ask": shares.id, "reason": "The SVG alone", "blocks": [media(format!("pill-att://{logo}"))] }));
    nothing_read(&mut node).await;
    updating.await.unwrap().expect("updated");

    // Two drafts to one person, the second merged into the first's ask:
    // the file the second brought is shown nowhere; the first's still is.
    // Raised by a thread whose role writes outside, started by the lead.
    member.harness("a-harness");
    let outward = member.created("role.create", json!({ "scope": { "kind": "project", "project": project }, "name": "Writes outward", "harness": "a-harness", "drafts_outward": true }));
    let writer: ThreadId = connect_thread(&hub, &designer, t0)
        .created("thread.create", json!({ "title": "Invites", "project": project, "role": outward, "harness": "a-harness", "folder": "/work/brand" }))
        .parse()
        .unwrap();
    drop(connect_thread(&hub, &writer, t0));
    let drafting = |text: &str, at: &str| json!({ "title": "To send", "context": CONTEXT, "blocking": false, "parts": [{ "kind": "draft", "recipient": "Dana", "text": text, "required": true }], "attachments": [{ "kind": "file", "at": at }] });
    let mut raising = send_as(&hub, &writer, t0, "ask.raise", drafting("The date is the 14th.", "shots/hero.png"));
    serve(&mut node, &mut raising, 1).await;
    let first = raising.await.unwrap().expect("drafted");
    let mut raising = send_as(&hub, &writer, t0, "ask.raise", drafting("The venue is booked.", "out/report.pdf"));
    serve(&mut node, &mut raising, 1).await;
    let second = raising.await.unwrap().expect("drafted");
    let to_send = first["output"]["ask"]["id"].as_str().expect("an ask").to_owned();
    assert_eq!(second["output"]["ask"]["id"].as_str(), Some(to_send.as_str()), "the premise: merged into the first draft's ask: {second}");
    let merged = member.ask_row(&to_send);
    let draft_kept: Vec<String> = merged["attachments"].as_array().unwrap().iter().map(|a| att_id(a["at"].as_str().unwrap())).collect();
    assert_eq!(draft_kept.len(), 1, "the merged ask shows the first draft's file alone: {merged}");
    let all_kept = kept_ids(&data);
    let dropped_draft: Vec<&String> = all_kept.iter().filter(|id| ![&hero, &logo, &walk, &report, &draft_kept[0]].contains(id)).collect();
    assert_eq!(dropped_draft.len(), 1, "one file kept for the second draft: {all_kept:?}");
    let dropped_draft = dropped_draft[0].clone();

    // A file the member uploaded, shown by an ask then replaced, is never
    // let go so: only files kept for an ask are.
    let uploaded = member.done("attachment.upload", json!({ "data": base64_encode(PIXEL), "name": "brief.png" }))["output"]["id"].as_str().unwrap().to_owned();
    // Carried into the project, as the message that brought it there does:
    // its threads may show it.
    pill_hub::attachments::carry(&data.join("uploads"), &uploaded.parse().unwrap(), &project.parse().unwrap());
    let raising = send_as(&hub, &designer, t0, "ask.raise", json!({ "title": "The brief", "context": CONTEXT, "blocks": [media(format!("pill-att://{uploaded}"))], "parts": choice() }));
    nothing_read(&mut node).await;
    raising.await.unwrap().expect("raised");
    let brief = ask_titled(&hub, "The brief").await;
    let updating = send_as(&hub, &designer, t0, "ask.update", json!({ "ask": brief.id, "reason": "The SVG instead", "blocks": [media(format!("pill-att://{logo}"))] }));
    nothing_read(&mut node).await;
    updating.await.unwrap().expect("updated");

    // Whatever the hub still has to do of those commands, done.
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    // Before its time: nothing is let go, whatever names it.
    clock.advance(pill_hub::attachments::ASK_DROPPED_GRACE - 1);
    assert!(hub.way.sweep_dropped_ask_media().await.is_empty(), "nothing let go before its time");
    for id in [&hero, &logo, &walk, &report, &draft_kept[0], &dropped_draft] {
        assert!(still_kept(&data, id), "{id}: kept until its time");
    }

    // Its time come: let go are only what nothing names any more (the
    // picture the first ask stopped showing, the second draft's file).
    // The SVG another open ask shows, the clip an answered ask shows, the
    // report and the first draft's file shown now: all kept.
    clock.advance(1);
    let mut gone: Vec<String> = hub.way.sweep_dropped_ask_media().await.iter().map(ToString::to_string).collect();
    gone.sort();
    let mut want = vec![hero.clone(), dropped_draft.clone()];
    want.sort();
    assert_eq!(gone, want, "only what nothing names");
    for id in [&hero, &dropped_draft] {
        assert!(!still_kept(&data, id), "{id}: let go");
    }
    for id in [&logo, &walk, &report, &draft_kept[0]] {
        assert!(still_kept(&data, id), "{id}: still named, still kept");
    }
    // The answered ask's evidence reads byte for byte, as the member's app
    // reads it.
    let file = read(&mut member, "attachment.file", json!({ "attachment": walk, "thread": designer })).expect("the answered ask's clip");
    assert_eq!(base64_decode(file["bytes_b64"].as_str().unwrap()).unwrap(), MP4);
    // Swept once: nothing left to sweep, the kept ones' notes dropped.
    clock.advance(pill_hub::attachments::ASK_DROPPED_GRACE);
    assert!(hub.way.sweep_dropped_ask_media().await.is_empty(), "nothing left noted");

    assert!(still_kept(&data, &uploaded), "an upload is never swept as an ask's");
    drop(member);
    drop(node);
    hub.stop().await;
}

/// What names a dropped file outside the record keeps it too: a line of a
/// transcript, a message that carried it, the Markdown a deliverable keeps
/// as a file (a revision's, or one only registered). A file nothing names
/// goes, a text deliverable too large to read passed over; but not while
/// the record is frozen (nothing is let go on a look that could not be
/// whole, and the next sweep waits its backoff), and its note outlives the
/// hub's restart.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn what_names_a_dropped_file_outside_the_record_keeps_it() {
    use pill_proto::transcript::{EntryBody, MessageFrom};
    use pill_proto::wire::EntryFrame;
    let scratch = Scratch::new("ask-media-named-outside");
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
    member.done("node.pair", json!({ "id": node_id, "name": "the studio", "public_key": pill_hub::keys::digest(key) }));
    let project = member.created("project.create", json!({ "name": "Brand" }));
    let designer: ThreadId = member.created("thread.create", json!({ "project": project, "title": "Landing page", "folder": "/work/brand" })).parse().unwrap();
    let (mut node, _) = StandIn::welcomed(&format!("ws://{}", hub.node_address()), node_id.as_str(), key).await;
    wait("the node, connected", SOON, || (member.get("nodes", json!({}))["nodes"][0]["connected"] == true).then_some(()));
    // Its token is good only once the hub has seated it.
    drop(connect_thread(&hub, &designer, t0));
    let media = |src: String| json!({ "kind": "media", "src": src });
    let uploads = data.join("uploads");

    // One ask showing four files, kept with it; then updated to show only
    // the member's own upload (never let go as an ask's): all four dropped.
    let mut raising = send_as(
        &hub,
        &designer,
        t0,
        "ask.raise",
        json!({ "title": "Four", "context": CONTEXT, "blocks": [media("shots/hero.png".into()), media("shots/logo.svg".into()), media("clips/walk.mp4".into()), media("out/report.pdf".into()), { "kind": "html_view", "path": "mock/page.html" }], "parts": choice() }),
    );
    serve(&mut node, &mut raising, 5).await;
    raising.await.unwrap().expect("raised");
    let four = ask_titled(&hub, "Four").await;
    let ids: Vec<String> = four.blocks.iter().map(|b| match b {
        ReviewBlock::Media(m) => att_id(&m.src),
        ReviewBlock::HtmlView(page) => att_id(&page.path),
        other => panic!("{other:?}"),
    }).collect();
    let (in_transcript, carried, in_markdown, unnamed, in_registered) = (ids[0].clone(), ids[1].clone(), ids[2].clone(), ids[3].clone(), ids[4].clone());
    let uploaded = member.done("attachment.upload", json!({ "data": base64_encode(PIXEL), "name": "brief.png" }))["output"]["id"].as_str().unwrap().to_owned();
    // Carried into the project, as the message that brought it there does:
    // its threads may show it.
    pill_hub::attachments::carry(&data.join("uploads"), &uploaded.parse().unwrap(), &project.parse().unwrap());
    let updating = send_as(&hub, &designer, t0, "ask.update", json!({ "ask": four.id, "reason": "The brief instead", "blocks": [media(format!("pill-att://{uploaded}"))] }));
    nothing_read(&mut node).await;
    updating.await.unwrap().expect("updated");

    // A transcript's line names the first.
    let line = EntryFrame {
        thread: designer.clone(),
        seq: 1,
        at: t0,
        block: 1,
        open: false,
        entry: Some(EntryBody::Message { from: MessageFrom::Member { member: owner.parse().unwrap() }, text: format!("Use ![hero](pill-att://{in_transcript}) on the page"), mentions: Vec::new(), files: Vec::new(), via: None, in_app: false, via_from: None, sender_name: None, attached: None }),
        detail: None,
        turn: None,
        ask: None,
        retract: false,
    };
    let from: NodeId = node_id.clone();
    let _ = hub.transcripts.take(&from, &line);
    hub.transcripts.write(&from, line).await;
    hub.transcripts.flush().await;
    // A message carried the second into the project.
    pill_hub::attachments::carry(&uploads, &carried.parse().unwrap(), &project.parse().unwrap());
    // A deliverable's Markdown, kept as a file, shows the third.
    let stores = pill_hub::attachments::Stores::under(&data);
    let notes = format!("# Launch\n\n![the walk](pill-att://{in_markdown})\n");
    let kept = pill_hub::attachments::keep_upload(&stores, notes.as_bytes(), Some("launch.md"), Some("text/markdown"), t0).unwrap();
    let made = member.done("deliverable.register", json!({ "project": project, "name": "launch.md", "media_type": "text/markdown", "source": { "kind": "artifact", "attachment": kept.id } }));
    let deliverable = made["output"]["deliverable"]["deliverable"].as_str().unwrap().to_owned();
    member.done("deliverable.commit_revision", json!({ "deliverable": deliverable, "content_ref": { "kind": "attachment", "attachment": kept.id }, "sha256": kept.sha256, "byte_size": kept.size, "summary": "As written" }));
    // Another's, registered from a kept file with no revision yet, shows the fifth.
    let brief = format!("Mock: <iframe src=\"pill-att://{in_registered}\"></iframe>\n");
    let kept = pill_hub::attachments::keep_upload(&stores, brief.as_bytes(), Some("brief.md"), Some("text/markdown"), t0).unwrap();
    member.done("deliverable.register", json!({ "project": project, "name": "brief.md", "media_type": "text/markdown", "source": { "kind": "artifact", "attachment": kept.id } }));
    // One too large to read (a text deliverable past 64 MiB) names the
    // unnamed one: passed over, the sweep still whole.
    let huge = format!("pill-att://{unnamed}\n");
    let kept = pill_hub::attachments::keep_upload(&stores, huge.as_bytes(), Some("huge.md"), Some("text/markdown"), t0).unwrap();
    member.done("deliverable.register", json!({ "project": project, "name": "huge.md", "media_type": "text/markdown", "source": { "kind": "artifact", "attachment": kept.id } }));
    std::fs::OpenOptions::new().write(true).open(&kept.path).unwrap().set_len(pill_hub::attachments::KEPT_TEXT_MOST + 1).unwrap();
    // Whatever the hub still has to do of those commands, done.
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;

    // The record frozen (as for a move's copy): nothing is let go; and the
    // next sweep, the record open again, waits its backoff.
    clock.advance(pill_hub::attachments::ASK_DROPPED_GRACE);
    hub.record.freeze(true).await;
    assert!(hub.way.sweep_dropped_ask_media().await.is_empty(), "nothing let go while the record is frozen");
    hub.record.freeze(false).await;
    assert!(hub.way.sweep_dropped_ask_media().await.is_empty(), "a failed sweep's backoff: none at once after it");
    for id in [&in_transcript, &carried, &in_markdown, &in_registered, &unnamed] {
        assert!(still_kept(&data, id), "{id}: kept");
    }

    // Restarted: the notes are still there, and the sweep lets go only the
    // one nothing names.
    let config = (*hub.config).clone();
    drop(member);
    drop(node);
    hub.stop().await;
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let gone: Vec<String> = hub.way.sweep_dropped_ask_media().await.iter().map(ToString::to_string).collect();
    assert_eq!(gone, std::slice::from_ref(&unnamed), "only what nothing names, after a restart");
    assert!(!still_kept(&data, &unnamed));
    for id in [&in_transcript, &carried, &in_markdown, &in_registered] {
        assert!(still_kept(&data, id), "{id}: named outside the record, kept");
    }
    assert!(still_kept(&data, &uploaded), "an upload is never swept as an ask's");
    // Their notes dropped: nothing left to sweep.
    clock.advance(pill_hub::attachments::ASK_DROPPED_GRACE);
    assert!(hub.way.sweep_dropped_ask_media().await.is_empty(), "nothing left noted");
    hub.stop().await;
}

// ------------------------------------- what an ask names of the hub's own
//
// `itm_01MAM2AT8RFZFZZZHM20NTTYJ9`: an ask never goes out naming a picture
// or a file the hub cannot show with it.

/// A hub with one project's thread, and no machine: what an ask names here
/// is the hub's alone.
struct Kept {
    _scratch: Scratch,
    data: std::path::PathBuf,
    clock: Arc<ManualClock>,
    hub: Hub,
    member: Client,
    worker: Client,
    project: String,
    designer: ThreadId,
}

impl Kept {
    async fn hub(name: &str) -> Kept {
        let scratch = Scratch::new(name);
        let data = scratch.dir.join("hub");
        std::fs::create_dir_all(&data).unwrap();
        let t0 = 1_900_000_000_000;
        let clock = Arc::new(ManualClock::at(t0));
        let mut config = Config::at(&data);
        config.tick_ms = 50;
        let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
        let hub = Hub::start(config, clock.clone()).await.unwrap();
        let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
        let project = member.created("project.create", json!({ "name": "Brand" }));
        let designer: ThreadId = member.created("thread.create", json!({ "project": project, "title": "Landing page" })).parse().unwrap();
        let worker = connect_thread(&hub, &designer, t0);
        Kept { _scratch: scratch, data, clock, hub, member, worker, project, designer }
    }

    /// A command as the thread, or as the member.
    fn by(&mut self, member: bool, name: &str, args: Value) -> Result<Value, Value> {
        if member { self.member.cmd(name, args) } else { self.worker.cmd(name, args) }
    }

    /// The refusal of a command, nothing left kept for it.
    fn refused(&mut self, member: bool, name: &str, args: Value) -> String {
        let before = kept_ids(&self.data);
        let refused = self.by(member, name, args.clone()).expect_err(&format!("member {member}: {name} {args}"));
        assert_eq!(kept_ids(&self.data), before, "nothing left kept: {name} {args}");
        said(&refused)
    }

    /// A wiki picture of the project's: its link and its bytes' hash.
    fn wiki_picture(&mut self, bytes: &[u8], filename: &str) -> (String, String) {
        let made = self.worker.done("wiki.asset_upload", json!({ "data_base64": base64_encode(bytes), "filename": filename }));
        let asset = &made["output"];
        (asset["uri"].as_str().unwrap_or_else(|| panic!("{made}")).to_owned(), format!("sha256:{}", asset["sha256"].as_str().unwrap()))
    }

    async fn stop(self) {
        drop((self.member, self.worker));
        self.hub.stop().await;
    }
}

/// Every place an ask raised names a picture `at`, each an ask of its own.
fn raised_naming(thread: &ThreadId, at: &str) -> Vec<Value> {
    let ask = |more: Value| {
        let mut args = json!({ "thread": thread, "title": "Pick the hero", "context": CONTEXT, "parts": choice() });
        args.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        args
    };
    let media = json!({ "kind": "media", "src": at });
    let mut in_part = choice();
    in_part[0]["blocks"] = json!([media]);
    let mut in_option = choice();
    in_option[0]["options"][1]["blocks"] = json!([media]);
    vec![
        ask(json!({ "blocks": [media] })),
        ask(json!({ "blocks": [{ "kind": "gallery", "items": [{ "src": at }] }] })),
        ask(json!({ "blocks": [{ "kind": "compare", "items": [{ "label": "A", "block": { "kind": "link", "url": "https://example.com" } }, { "label": "B", "block": { "kind": "gallery", "items": [{ "src": at }] } }] }] })),
        ask(json!({ "parts": in_part })),
        ask(json!({ "parts": in_option })),
        ask(json!({ "attachments": [{ "kind": "picture", "at": at }] })),
        ask(json!({ "attachments": [{ "kind": "file", "at": at }] })),
    ]
}

/// Every place an update to `ask` names a picture `at`.
fn updated_naming(ask: &str, at: &str) -> Vec<Value> {
    let media = json!({ "kind": "media", "src": at });
    let mut part = choice();
    part[0]["id"] = json!("p9");
    part[0]["options"][0]["blocks"] = json!([media]);
    vec![json!({ "ask": ask, "reason": "Another shot", "blocks": [media] }), json!({ "ask": ask, "reason": "One more thing", "add_parts": part })]
}

/// The `sha256:` picture an ask names is one `picture.upload` kept: a hash
/// of a wiki's picture, or of nothing here, refuses the ask wherever it
/// names it, raised or updated, by a thread or the member, saying what to
/// name instead.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_ask_names_a_picture_by_its_hash_only_when_the_hub_keeps_it() {
    let mut k = Kept::hub("ask-media-hashes").await;
    let (_, wiki_hash) = k.wiki_picture(SVG, "logo.svg");
    let open = k.worker.done("ask.raise", json!({ "title": "Open", "context": CONTEXT, "parts": choice() }))["output"]["ask"]["id"].as_str().unwrap().to_owned();
    for at in [wiki_hash, format!("sha256:{}", "cd".repeat(32))] {
        for member in [false, true] {
            for args in raised_naming(&k.designer, &at) {
                let why = k.refused(member, "ask.raise", args);
                for wanted in [at.as_str(), "is not a picture this hub keeps", "`picture_upload`", "never the hash of a wiki asset or a deliverable", "`pill-wiki-asset://was_", "`pill-att://att_", "its path in your folder", "`deliverables`"] {
                    assert!(why.contains(wanted), "{wanted}: {why}");
                }
            }
            for args in updated_naming(&open, &at) {
                assert!(k.refused(member, "ask.update", args).contains("is not a picture this hub keeps"));
            }
        }
    }
    // One the hub keeps shows as it always did.
    let at = k.member.done("picture.upload", json!({ "data": base64_encode(PIXEL) }))["output"]["at"].as_str().expect("where it is kept").to_owned();
    for member in [false, true] {
        for args in raised_naming(&k.designer, &at) {
            k.by(member, "ask.raise", args.clone()).unwrap_or_else(|why| panic!("{args}: {why}"));
        }
    }
    k.worker.done("ask.update", updated_naming(&open, &at).remove(0));
    let ReviewBlock::Media(shown) = &ask_titled(&k.hub, "Open").await.blocks[0] else { panic!() };
    assert_eq!(shown.src, at);
    // A page is never a picture, raised or updated.
    for path in [at.clone(), format!("pill-wiki-asset://was_{}", "0".repeat(26))] {
        let page = json!([{ "kind": "html_view", "path": path }]);
        assert!(k.refused(false, "ask.raise", json!({ "title": "Page", "context": CONTEXT, "blocks": page, "parts": choice() })).contains("in a `media` block"));
        assert!(k.refused(false, "ask.update", json!({ "ask": open, "reason": "A page", "blocks": page })).contains("in a `media` block"));
    }
    k.stop().await;
}

/// The `pill-att://` file an ask names is one the hub still has here: one
/// never kept, one kept on another machine, one whose file is gone and one
/// that is a link now are refused in the same words, to a thread and the
/// member alike.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_ask_names_a_kept_file_only_while_the_hub_has_it() {
    let mut k = Kept::hub("ask-media-attachments").await;
    let stores = pill_hub::attachments::Stores::under(&k.data);
    let project = k.project.parse().unwrap();
    let keep = |name: &str| {
        let body = format!("%PDF-1.4 {name}");
        let kept = pill_hub::attachments::keep_upload(&stores, body.as_bytes(), Some(name), Some("application/pdf"), 1).unwrap();
        pill_hub::attachments::carry(&stores.uploads, &kept.id, &project);
        kept
    };
    let here = keep("here.pdf");
    let mut away = keep("away.pdf");
    away.runs_at = Some(pill_proto::RunsAt::Node(IdGen::new().id(9)));
    pill_hub::attachments::remember(&stores.uploads, &away).unwrap();
    let gone = keep("gone.pdf");
    std::fs::remove_file(&gone.path).unwrap();
    #[cfg_attr(not(unix), allow(unused_mut))]
    let mut bad = vec![format!("att_{}", "0".repeat(26)), away.id.to_string(), gone.id.to_string()];
    #[cfg(unix)]
    {
        let linked = keep("linked.pdf");
        std::fs::remove_file(&linked.path).unwrap();
        std::os::unix::fs::symlink(&here.path, &linked.path).unwrap();
        bad.push(linked.id.to_string());
    }
    // One the project's Hive raises on another of its threads too, whose
    // paths the hub never reads.
    let copy: ThreadId = k.member.created("thread.create", json!({ "project": k.project, "title": "Homepage copy" })).parse().unwrap();
    let open = k.worker.done("ask.raise", json!({ "title": "Open", "context": CONTEXT, "parts": choice() }))["output"]["ask"]["id"].as_str().unwrap().to_owned();
    // Brought by its id alone, as the app shows it: a picture, and a file.
    let brought = |thread: &ThreadId, id: &str| -> Vec<Value> { raised_naming(thread, id).into_iter().filter(|args| args["attachments"].is_array()).collect() };
    let mut words: Vec<String> = Vec::new();
    for id in &bad {
        for (member, on) in [(false, &k.designer.clone()), (false, &copy), (true, &k.designer.clone())] {
            let named = brought(on, id);
            assert_eq!(named.len(), 2);
            for args in named {
                words.push(k.refused(member, "ask.raise", args).replace(id, "pill-att://<att>"));
            }
        }
        for args in raised_naming(&copy, &format!("pill-att://{id}")) {
            words.push(k.refused(false, "ask.raise", args).replace(id, "<att>"));
        }
        let at = format!("pill-att://{id}");
        for member in [false, true] {
            for args in raised_naming(&k.designer, &at) {
                words.push(k.refused(member, "ask.raise", args).replace(id, "<att>"));
            }
            for args in updated_naming(&open, &at) {
                words.push(k.refused(member, "ask.update", args).replace(id, "<att>"));
            }
        }
    }
    // The hub's own words: a thread's tool adds its input schema under them.
    let mut words: Vec<&str> = words.iter().map(|said| said.lines().next().unwrap_or_default()).collect();
    words.sort_unstable();
    words.dedup();
    assert_eq!(words.len(), 1, "one refusal for all: {words:?}");
    assert!(words[0].contains("pill-att://<att> is not a file this hub keeps that this ask may show"), "{}", words[0]);
    // A page of the hub's is held the same.
    let page = |id: &str| json!({ "title": "Page", "context": CONTEXT, "blocks": [{ "kind": "html_view", "path": format!("pill-att://{id}") }], "parts": choice() });
    assert!(k.refused(false, "ask.raise", page(&bad[0])).contains("is not a file this hub keeps"));
    // Kept here: shown.
    k.worker.done("ask.raise", page(here.id.as_str()));
    let at = format!("pill-att://{}", here.id);
    for member in [false, true] {
        for args in raised_naming(&k.designer, &at) {
            k.by(member, "ask.raise", args.clone()).unwrap_or_else(|why| panic!("{args}: {why}"));
        }
    }
    k.worker.done("ask.update", updated_naming(&open, &at).remove(0));
    for (member, on) in [(false, &k.designer.clone()), (false, &copy), (true, &k.designer.clone())] {
        for args in brought(on, here.id.as_str()) {
            let raised = k.by(member, "ask.raise", args.clone()).unwrap_or_else(|why| panic!("{args}: {why}"));
            assert_eq!(raised["output"]["ask"]["attachments"][0]["at"], here.id.as_str(), "left as it was named");
        }
    }
    // One with a slash after its id is no kept file, brought or shown.
    for args in raised_naming(&k.designer, &format!("{at}/")) {
        k.refused(false, "ask.raise", args);
    }

    // One never carried into the project: the thread may not bring it. The
    // member puts it on the thread's ask, and the thread's own update may
    // leave it there, but not take it to another ask, nor bring it back.
    let owners = pill_hub::attachments::keep_upload(&stores, b"%PDF-1.4 the owner's", Some("owners.pdf"), Some("application/pdf"), 1).unwrap();
    let theirs = format!("pill-att://{}", owners.id);
    let show = |on: &[&str]| json!({ "ask": open, "reason": "Another", "blocks": on.iter().map(|at| json!({ "kind": "media", "src": at })).collect::<Vec<_>>() });
    assert!(k.refused(false, "ask.update", show(&[&theirs])).contains("is not a file this hub keeps"));
    k.member.done("ask.update", show(&[&theirs]));
    k.worker.done("ask.update", show(&[&theirs, &at]));
    for args in raised_naming(&k.designer, &theirs) {
        assert!(k.refused(false, "ask.raise", args).contains("is not a file this hub keeps"));
    }
    k.worker.done("ask.update", show(&[&at]));
    assert!(k.refused(false, "ask.update", show(&[&theirs])).contains("is not a file this hub keeps"));
    // Shown on an option of a part of it: there to leave too.
    k.member.done("ask.update", updated_naming(&open, &theirs).remove(1));
    k.worker.done("ask.update", show(&[&theirs]));
    k.stop().await;
}

/// A wiki's picture an ask names is kept with it as a file it names by its
/// path is: named as its attachment everywhere, once; still shown once the
/// wiki's own bytes are gone, the command told again answered as it was;
/// and let go of once the ask shows it no more.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_wikis_picture_is_kept_with_the_ask_that_names_it() {
    let mut k = Kept::hub("ask-media-wiki").await;
    let (logo, _) = k.wiki_picture(SVG, "logo.svg");
    let (pixel, pixel_hash) = k.wiki_picture(PIXEL, "pixel.png");
    let uploads = k.data.join("uploads");
    let before = kept_ids(&k.data);
    let bare = logo.strip_prefix("pill-wiki-asset://").unwrap().to_owned();
    let mut parts = choice();
    parts[0]["options"][0]["blocks"] = json!([{ "kind": "media", "src": logo }]);
    let args = json!({
        "title": "Pick the logo",
        "context": CONTEXT,
        "blocks": [
            { "kind": "media", "src": logo, "caption": "The mark" },
            { "kind": "gallery", "items": [{ "src": logo }, { "src": pixel }, { "src": bare }] },
            { "kind": "compare", "items": [{ "label": "A", "block": { "kind": "media", "src": logo } }, { "label": "B", "block": { "kind": "media", "src": pixel } }] },
        ],
        "attachments": [{ "kind": "picture", "at": logo }, { "kind": "file", "at": pixel, "title": "One pixel" }],
        "parts": parts,
    });
    let sent = |k: &mut Kept, args: &Value| k.worker.ask(json!({ "do": "command", "id": "cmd-ask-wiki", "name": "ask.raise", "args": args }));
    let first = sent(&mut k, &args);
    assert_eq!(first["ok"], true, "{first}");
    let ask = ask_titled(&k.hub, "Pick the logo").await;
    let row = serde_json::to_string(&ask).unwrap();
    assert!(!row.contains("was_"), "named by what it is kept as: {row}");
    let new: Vec<String> = kept_ids(&k.data).into_iter().filter(|id| !before.contains(id)).collect();
    assert_eq!(new.len(), 2, "each kept once: {new:?}");
    let ReviewBlock::Media(mark) = &ask.blocks[0] else { panic!() };
    let logo_id = att_id(&mark.src);
    assert_eq!((mark.media_kind, mark.mime.as_str(), mark.caption.as_str()), (Some(ReviewMediaKind::Image), "image/svg+xml", "The mark"));
    let ReviewBlock::Gallery(gallery) = &ask.blocks[1] else { panic!() };
    let pixel_id = att_id(&gallery.items[1].src);
    assert_eq!((att_id(&gallery.items[0].src), att_id(&gallery.items[2].src)), (logo_id.clone(), logo_id.clone()));
    assert_eq!((gallery.items[0].title.as_str(), gallery.items[1].title.as_str()), ("logo.svg", "pixel.png"));
    assert_eq!((row.matches(&logo_id).count(), row.matches(&pixel_id).count()), (6, 3), "{row}");
    let pill_proto::ask::Attachment::File { title, media_type, .. } = &ask.attachments[0] else { panic!("{:?}", ask.attachments[0]) };
    assert_eq!((title.as_str(), media_type.as_deref()), ("logo.svg", Some("image/svg+xml")));
    for id in [&logo_id, &pixel_id] {
        assert!(pill_hub::attachments::ask_kept(&uploads, &id.parse().unwrap()), "kept as an ask's own");
        assert_eq!(pill_hub::attachments::made_in(&uploads, &id.parse().unwrap()).as_deref(), Some(k.designer.as_str()));
    }

    // The wiki's bytes gone: the ask shows its own; told again, answered as
    // the first time; another ask naming it is refused, nothing kept.
    let on_disk = k.data.join("wiki_assets").join(&pixel_hash[7..]);
    std::fs::remove_file(&on_disk).unwrap();
    let kept = kept_ids(&k.data);
    let again = sent(&mut k, &args);
    assert_eq!((&again["ok"], &again["result"]["output"]), (&json!(true), &first["result"]["output"]), "{again}");
    assert_eq!(kept_ids(&k.data), kept, "nothing kept again");
    let designer = k.designer.clone();
    let file = read(&mut k.member, "attachment.file", json!({ "attachment": pixel_id, "thread": designer })).expect("still shown");
    assert_eq!(base64_decode(file["bytes_b64"].as_str().unwrap()).unwrap(), PIXEL);
    let svg = read(&mut k.member, "attachment.file", json!({ "attachment": logo_id, "thread": designer })).expect("the SVG");
    assert_eq!((svg["media_type"].as_str(), base64_decode(svg["bytes_b64"].as_str().unwrap()).unwrap()), (Some("image/svg+xml"), SVG.to_vec()));
    let never = format!("pill-wiki-asset://was_{}", "0".repeat(26));
    let both = |at: &str| json!({ "title": "Both", "context": CONTEXT, "blocks": [{ "kind": "gallery", "items": [{ "src": logo }, { "src": at }] }], "parts": choice() });
    let said_gone = k.refused(false, "ask.raise", both(&pixel)).replace(&pixel, "<was>");
    assert_eq!(said_gone, k.refused(false, "ask.raise", both(&never)).replace(&never, "<was>"), "gone or never there: the same words");
    assert!(said_gone.contains("<was> is not a wiki picture this ask may show"), "{said_gone}");
    // Changed on the disk since: said the same, and the one kept before it
    // in the same ask let go (`refused` holds that nothing is left).
    std::fs::write(&on_disk, [PIXEL, b"changed"].concat()).unwrap();
    assert_eq!(said_gone, k.refused(false, "ask.raise", both(&pixel)).replace(&pixel, "<was>"), "changed: the same words");
    std::fs::write(&on_disk, PIXEL).unwrap();

    // Refused by the record itself: nothing left kept.
    k.refused(false, "ask.raise", json!({ "title": " ", "context": CONTEXT, "blocks": [{ "kind": "media", "src": logo }], "parts": choice() }));

    // Everywhere an ask names one, raised or updated, by a thread or the
    // member: kept in its wiki's project, noted as made in the ask's thread.
    for member in [false, true] {
        for args in raised_naming(&k.designer, &pixel) {
            let raised = k.by(member, "ask.raise", args.clone()).unwrap_or_else(|why| panic!("{args}: {why}"));
            let row = raised["output"]["ask"].to_string();
            let ids = pill_hub::attachments::kept_refs_in(&row);
            assert_eq!((ids.len(), row.contains("was_")), (1, false), "{row}");
            assert_eq!(pill_hub::attachments::made_in(&uploads, &ids[0]).as_deref(), Some(designer.as_str()), "member {member}");
            assert_eq!(pill_hub::attachments::carried_projects(&uploads, &ids[0]), [k.project.clone()], "member {member}");
        }
        for args in updated_naming(ask.id.as_str(), &pixel).into_iter().take(if member { 1 } else { 2 }) {
            k.by(member, "ask.update", args.clone()).unwrap_or_else(|why| panic!("{args}: {why}"));
        }
        let row = serde_json::to_string(&ask_titled(&k.hub, "Pick the logo").await).unwrap();
        assert!(!row.contains("was_"), "{row}");
    }

    // On no thread: the member's still, held to the wiki that keeps it.
    let raised = k.member.done("ask.raise", json!({ "title": "On no thread", "blocks": [{ "kind": "media", "src": logo }], "parts": choice() }));
    let ids = pill_hub::attachments::kept_refs_in(&raised["output"]["ask"].to_string());
    assert_eq!(pill_hub::attachments::carried_projects(&uploads, &ids[0]), [k.project.clone()]);
    read(&mut k.member, "attachment.picture", json!({ "attachment": ids[0] })).or_else(|_| read(&mut k.member, "attachment.file", json!({ "attachment": ids[0] }))).expect("the member reads it");

    // Shown no more: let go once its time has passed. The logo is still in
    // the option of the first ask's choice, and stays.
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    k.worker.done("ask.update", json!({ "ask": ask.id, "reason": "Words alone", "blocks": [{ "kind": "quote", "text": "The mark alone." }] }));
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    let shown = serde_json::to_string(&ask_titled(&k.hub, "Pick the logo").await).unwrap();
    assert!(shown.contains(&logo_id), "{shown}");
    let dropped: Vec<String> = kept_ids(&k.data).into_iter().filter(|id| uploads.join(".ask-dropped").join(id).is_file()).collect();
    assert!(!dropped.is_empty() && !dropped.contains(&logo_id), "{dropped:?}");
    k.clock.advance(pill_hub::attachments::ASK_DROPPED_GRACE);
    let mut gone: Vec<String> = k.hub.way.sweep_dropped_ask_media().await.iter().map(ToString::to_string).collect();
    gone.sort();
    assert_eq!(gone, dropped, "what the ask stopped showing");
    assert!(gone.iter().all(|id| !still_kept(&k.data, id)) && still_kept(&k.data, &logo_id));
    k.stop().await;
}

/// The wikis' pictures an ask names count with the files it names by their
/// paths: at most 64 at once, and 128 MiB, refused before a byte is kept.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn wiki_pictures_count_with_the_files_an_ask_keeps() {
    use pill_proto::{Actor, Command, Envelope, Output};
    let mut k = Kept::hub("ask-media-wiki-most").await;
    let (logo, _) = k.wiki_picture(SVG, "logo.svg");
    let mut many: Vec<Value> = (0..64).map(|n| json!({ "kind": "picture", "at": format!("shots/{n}.png") })).collect();
    many.push(json!({ "kind": "picture", "at": logo }));
    let why = k.refused(false, "ask.raise", json!({ "title": "Too many", "context": CONTEXT, "attachments": many, "parts": choice() }));
    assert!(why.contains("at most 64 files") && why.contains("this one names 65"), "{why}");
    // 17 of 8 MiB, as the record knows them, past 128 MiB.
    let mut links = Vec::new();
    for n in 0..17u8 {
        let bytes = [PIXEL, &[n]].concat();
        let at = pill_hub::wiki_assets::WikiAssets::at_of(&bytes);
        std::fs::write(k.data.join("wiki_assets").join(&at[7..]), &bytes).unwrap();
        let upload: Command = serde_json::from_value(json!({ "name": "wiki.asset_upload", "args": { "filename": format!("{n}.png"), "at": at, "media_type": "image/png", "size": 8 << 20 } })).unwrap();
        let made = k.hub.record.apply(Envelope::new(format!("large-{n}"), Actor::Thread { thread: k.designer.clone() }, upload)).await.unwrap();
        let Output::WikiAsset { uri, .. } = made.output else { panic!("{:?}", made.output) };
        links.push(uri);
    }
    let brought = |links: &[String]| json!({ "title": "Too large", "context": CONTEXT, "attachments": links.iter().map(|at| json!({ "kind": "picture", "at": at })).collect::<Vec<_>>(), "parts": choice() });
    let why = k.refused(false, "ask.raise", brought(&links));
    assert!(why.contains("at most 128 MiB"), "{why}");
    k.worker.done("ask.raise", brought(&links[..16]));
    k.stop().await;
}
