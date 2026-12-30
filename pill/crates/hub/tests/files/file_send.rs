//! A file sent to one of the owner's machines (`files_send_to_node`): the
//! thread's own, or one the hub keeps (an attachment, a wiki's picture, a
//! deliverable), read a piece at a time as the read that shows it reads it,
//! staged on the machine named at most 1 MiB a chunk and committed as a
//! `files_write_on_node` is, the thread answered with where it is, its size
//! and SHA-256, never its bytes. One that may not be sent, or not there, is
//! refused before anything is staged; one given up part way is dropped.
//!
//! A cloud sandbox's thread sending its own file is in
//! `sandboxes::sandbox_threads`.
//!
//! Run with `cargo test -p pill-hub --test files file_send::`.

use crate::common;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::file_save::{binary, noise_png, place_of, serve_machine, sha, world as suite_world, Machine, World as Suite, FOLDER, SOURCE, SVG, T0};
use common::{Greeted, StandIn};
use pill_hub::attachments::{keep_upload, Stores};
use pill_proto::node_files::STAGE_CHUNK_MOST;
use pill_proto::wire::{WriteAuthority, FILES_AGENT_WRITES_FEATURE, FILE_WRITE_FEATURE};
use pill_proto::{Actor, Ask, AskState, Command, Envelope, IdGen, NodeId, ThreadId};
use serde_json::{json, Value};

const STUDIO_KEY: &str = "the-key-of-the-studio";
const TOOL: &str = "files_send_to_node";
const THERE: &str = "/srv/inbox/take.bin";

/// The suite, where the thread runs, and the studio, sent to.
struct World {
    w: Suite,
    studio: NodeId,
    far: Arc<Mutex<Machine>>,
}

type Answer = Result<Value, String>;

async fn world(name: &str) -> World {
    let mut w = suite_world(name).await;
    let studio: NodeId = IdGen::new().id(T0 + 1);
    w.member.done("node.pair", json!({ "id": studio, "name": "studio", "public_key": pill_hub::keys::digest(STUDIO_KEY) }));
    let stand_in = match StandIn::hello_full(&format!("ws://{}", w.hub.node_address()), studio.as_str(), STUDIO_KEY, None, false, &["durable_steer", FILE_WRITE_FEATURE, FILES_AGENT_WRITES_FEATURE]).await {
        Greeted::Welcomed(stand_in, _) => stand_in,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    };
    common::said_connected(&w.hub, &studio).await;
    let far = Arc::new(Mutex::new(Machine::default()));
    serve_machine(stand_in, far.clone());
    World { w, studio, far }
}

/// What the studio was asked: stats, folders made, stages, commits, stages
/// dropped.
type Asked = (usize, usize, usize, usize, usize);

impl World {
    fn asked(&self) -> Asked {
        let held = self.far.lock().unwrap();
        (held.stats.len(), held.mkdirs.len(), held.stages.len(), held.commits.len(), held.aborts)
    }

    fn there(&self, path: &str) -> Option<Vec<u8>> {
        self.far.lock().unwrap().saved.get(path).cloned()
    }

    /// A send by `thread`, to [`THERE`] on the studio unless `args` say
    /// otherwise.
    fn start(&mut self, thread: &ThreadId, args: Value) -> tokio::task::JoinHandle<Answer> {
        let mut all = json!({ "node": "studio", "path": THERE });
        all.as_object_mut().unwrap().extend(args.as_object().unwrap().clone());
        self.w.calls += 1;
        let (tools, thread, call) = (self.w.hub.tools.clone(), thread.clone(), format!("send-{}", self.w.calls));
        tokio::spawn(async move {
            let (content, error) = Box::pin(tools.call_as_thread(&thread, &call, TOOL, all)).await;
            match error {
                None => Ok(serde_json::from_str(&content).expect("an answer in JSON")),
                Some(why) => Err(why),
            }
        })
    }

    async fn send(&mut self, args: Value) -> Answer {
        let agent = self.w.agent.clone();
        self.start(&agent, args).await.unwrap()
    }

    /// A send refused, and nothing asked of the studio.
    async fn refused(&mut self, args: Value) -> String {
        let before = self.asked();
        let why = self.send(args.clone()).await.expect_err(&args.to_string());
        assert_eq!(self.asked(), before, "{args}: the studio was asked: {why}");
        why
    }

    async fn asks(&self) -> Vec<Ask> {
        self.w.hub.record.read(|store| store.all::<Ask>()).await.unwrap()
    }

    /// Waits until `many` asks are open.
    async fn open_asks(&self, many: usize) -> Vec<Ask> {
        let until = tokio::time::Instant::now() + Duration::from_secs(15);
        loop {
            let open: Vec<Ask> = self.asks().await.into_iter().filter(|ask| ask.state == AskState::Open).collect();
            if open.len() >= many {
                return open;
            }
            assert!(tokio::time::Instant::now() < until, "{} of {many} asked", open.len());
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    fn answer(&mut self, ask: &Ask, value: &str) {
        self.w.member.done("ask.answer", json!({ "ask": ask.id, "part": ask.parts[0].id, "value": { "kind": value }, "through": "the app" }));
    }

    /// A deliverable of a file kept, `bytes` its first revision: its id and
    /// the revision's, and the kept file.
    fn revised(&mut self, bytes: &[u8], name: &str) -> (String, String, pill_proto::AttachmentMeta) {
        let kept = keep_upload(&Stores::under(&self.w.hub.config.data), bytes, Some(name), Some("application/octet-stream"), T0).unwrap();
        let deliverable = self.w.artifact(&kept.id, name);
        let revision = self.revise(&deliverable, &kept, None);
        (deliverable, revision, kept)
    }

    /// `kept` committed as its next revision, over `head`.
    fn revise(&mut self, deliverable: &str, kept: &pill_proto::AttachmentMeta, head: Option<&str>) -> String {
        let made = self.w.member.done("deliverable.commit_revision", json!({ "deliverable": deliverable, "content_ref": { "kind": "attachment", "attachment": kept.id }, "sha256": kept.sha256, "byte_size": kept.size, "summary": "As it is", "expect_head": head }));
        made["output"]["deliverable"]["revision"].as_str().unwrap().to_owned()
    }

    fn on_node(&mut self, node: &NodeId, path: &str) -> String {
        let made = self.w.member.done("deliverable.register", json!({ "project": self.w.docs, "name": "take.bin", "media_type": "application/octet-stream", "source": { "kind": "node", "node": node, "path": path } }));
        made["output"]["deliverable"]["deliverable"].as_str().unwrap().to_owned()
    }
}

/// The thread's own file, named in its folder, of over 2 MiB: read where it
/// runs, staged in three chunks, committed under what an agent may write
/// there, its hash said and none of its bytes; its folder made first when
/// asked. Sent again, what it replaces is kept; an empty one is one empty
/// chunk; and only over what the call says is there.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_threads_own_file_is_sent_in_chunks_and_never_shown() {
    let mut t = world("send-own").await;
    let (agent, studio) = (t.w.agent.clone(), t.studio.clone());
    let bytes = binary((2 << 20) + 12_345);
    t.w.machine.lock().unwrap().source = bytes.clone();
    let sent = t.send(json!({ "from": "out/take.bin", "create_parents": true, "note": "the first take" })).await.unwrap();
    assert_eq!(
        sent,
        json!({
            "node": studio, "path": THERE, "bytes": bytes.len(), "sha256": sha(&bytes), "size": bytes.len(), "mtime_ns": 1, "snapshot_id": null, "created": true,
            "source": { "kind": "workspace", "path": format!("{FOLDER}/out/take.bin") },
        }),
        "where it is, and none of its bytes"
    );
    assert_eq!(t.there(THERE).as_deref(), Some(bytes.as_slice()));
    {
        let near = t.w.machine.lock().unwrap();
        assert!(near.reads.iter().all(|read| read.path == format!("{FOLDER}/out/take.bin") && read.thread.as_ref() == Some(&agent) && read.allowed_threads == Some(vec![agent.to_string()]) && read.length.unwrap() <= STAGE_CHUNK_MOST), "{:?}", near.reads);
        assert_eq!((near.stats.len(), near.stages.len(), near.commits.len()), (0, 0, 0), "nothing written where it runs");
        let far = t.far.lock().unwrap();
        let walled = WriteAuthority::agent(vec![agent.to_string()]);
        assert_eq!(far.mkdirs.iter().map(|made| (made.args.path.as_str(), made.args.parents)).collect::<Vec<_>>(), [("/srv/inbox", true)]);
        assert_eq!(far.stages.len(), 3, "at most 1 MiB a chunk");
        assert!(far.stages.iter().all(|stage| pill_hub::pictures::base64_decode(&stage.args.base64).unwrap().len() as u64 <= STAGE_CHUNK_MOST && stage.authority == walled));
        let commit = far.commits.last().unwrap();
        assert_eq!((&commit.authority, commit.actor.as_str(), commit.args.note.as_deref(), commit.args.without_snapshot, commit.lease_epoch), (&walled, format!("thread:{agent}").as_str(), Some("the first take"), false, 3), "the hub's lease, past what wrote it");
        assert!(far.reads.is_empty() && far.aborts == 0);
    }

    // Only if not there: it is. Nothing staged.
    let staged = t.asked().2;
    let why = t.send(json!({ "from": "out/take.bin", "create_only": true })).await.unwrap_err();
    assert!(why.contains("there already"), "{why}");
    // Only over other content than what is there: nothing staged.
    let why = t.send(json!({ "from": "out/take.bin", "expected_sha256": "b".repeat(64) })).await.unwrap_err();
    assert!(why.contains("no longer that content"), "{why}");
    assert_eq!(t.asked().2, staged);
    // Over that content: what it replaces kept.
    let next = binary(4_000);
    t.w.machine.lock().unwrap().source = next.clone();
    let sent = t.send(json!({ "from": format!("{FOLDER}/next.bin"), "expected_sha256": sha(&bytes) })).await.unwrap();
    assert_eq!((&sent["created"], &sent["snapshot_id"], &sent["sha256"]), (&json!(false), &json!("1-0123456789ab"), &json!(sha(&next))), "{sent}");
    {
        let far = t.far.lock().unwrap();
        let commit = far.commits.last().unwrap();
        assert_eq!((commit.args.expected_version.as_ref().map(|version| version.sha256.clone()), commit.args.note.as_deref()), (Some(sha(&bytes)), Some(TOOL)));
    }

    // Empty: one empty last chunk.
    t.w.machine.lock().unwrap().source = Vec::new();
    let sent = t.send(json!({ "from": "empty", "path": "/srv/inbox/empty" })).await.unwrap();
    assert_eq!((&sent["bytes"], &sent["created"]), (&json!(0), &json!(true)), "{sent}");
    assert_eq!(t.far.lock().unwrap().stages.last().map(|stage| (stage.args.base64.is_empty(), stage.args.last, stage.args.sha256.clone())), Some((true, true, Some(sha(b"")))));
    t.w.hub.stop().await;
}

/// What the hub keeps, sent: a file carried into the project, a picture of
/// its wiki, a deliverable at its head, at a revision named, with no
/// revision yet, and a machine's file live. Nothing is written where the
/// thread runs.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn what_the_hub_keeps_is_sent() {
    let mut t = world("send-kept").await;
    let take = binary((1 << 20) + 5);
    let kept = t.w.keep(&take, "take.bin", "application/octet-stream");
    let sent = t.send(json!({ "attachment": kept, "path": "/srv/a.bin" })).await.unwrap();
    assert_eq!((&sent["source"], &sent["sha256"]), (&json!({ "kind": "attachment", "attachment": kept, "name": "take.bin" }), &json!(sha(&take))), "{sent}");
    assert_eq!(t.there("/srv/a.bin").as_deref(), Some(take.as_slice()));
    assert_eq!(t.asked().2, 2, "two chunks");

    let docs = t.w.docs.clone();
    let png = noise_png(700, 700);
    let shot = t.w.asset(&docs, &png, "shot.png");
    for (args, path) in [(json!({ "wiki_asset": shot }), "/srv/shot.png"), (json!({ "wiki_asset": format!("pill-wiki-asset://{shot}"), "project": docs }), "/srv/shot-2.png")] {
        let mut args = args;
        args["path"] = json!(path);
        let sent = t.send(args).await.unwrap();
        assert_eq!((&sent["source"], &sent["sha256"]), (&json!({ "kind": "wiki_asset", "asset": shot, "filename": "shot.png" }), &json!(sha(&png))), "{sent}");
        assert_eq!(t.there(path).as_deref(), Some(png.as_slice()));
    }

    let (first, second) = (binary(70_000), binary(80_000));
    let (plan, rev1, _) = t.revised(&first, "plan.bin");
    let later = keep_upload(&Stores::under(&t.w.hub.config.data), &second, Some("plan-2.bin"), Some("application/octet-stream"), T0).unwrap();
    let rev2 = t.revise(&plan, &later, Some(&rev1));
    for (args, revision, bytes) in [(json!({ "deliverable": plan }), &rev2, &second), (json!({ "deliverable": plan, "revision": rev1 }), &rev1, &first)] {
        let sent = t.send(args).await.unwrap();
        assert_eq!((&sent["source"], &sent["sha256"]), (&json!({ "kind": "deliverable", "deliverable": plan, "revision": revision }), &json!(sha(bytes))), "{sent}");
        assert_eq!(t.there(THERE).as_ref(), Some(bytes));
    }
    let draft = t.w.artifact(&kept, "draft.bin");
    let sent = t.send(json!({ "deliverable": draft })).await.unwrap();
    assert_eq!((&sent["source"], &sent["sha256"]), (&json!({ "kind": "deliverable", "deliverable": draft }), &json!(sha(&take))), "{sent}");

    // A machine's file: live, as `files_read_from_node` reads it.
    let live = binary((1 << 20) + 300_000);
    t.w.machine.lock().unwrap().source = live.clone();
    let suite = t.w.node.clone();
    let on_suite = t.on_node(&suite, SOURCE);
    let sent = t.send(json!({ "deliverable": on_suite })).await.unwrap();
    assert_eq!((&sent["source"], &sent["sha256"]), (&json!({ "kind": "deliverable", "deliverable": on_suite }), &json!(sha(&live))), "{sent}");
    assert_eq!(t.there(THERE).as_deref(), Some(live.as_slice()));
    assert!(t.w.machine.lock().unwrap().reads.iter().all(|read| read.path == SOURCE));
    let (_, stats, stages, commits) = t.w.orders();
    assert_eq!((stats, stages, commits), (0, 0, 0), "nothing written where it runs");
    t.w.hub.stop().await;
}

/// A call that says its source, or where it lands, wrongly is refused
/// before anything is read or asked of any machine; and where it lands is
/// looked at before what is sent.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_send_said_wrongly_or_to_where_none_may_write_reads_nothing() {
    let mut t = world("send-refused").await;
    t.w.machine.lock().unwrap().source = binary(1_000);
    let kept = t.w.keep(&binary(3_000), "take.bin", "application/octet-stream");
    let docs = t.w.docs.clone();
    let ghost: pill_proto::NodeId = IdGen::new().id(T0 + 77);
    let revision = format!("rev_{}", "0".repeat(26));
    let from = json!({ "from": "a.bin" });
    let with = |more: Value| {
        let mut args = from.clone();
        args.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        args
    };
    for (args, said) in [
        (json!({}), "exactly one of"),
        (json!({ "from": "a.bin", "attachment": kept }), "exactly one of"),
        (with(json!({ "project": docs })), "`wiki_asset`"),
        (json!({ "attachment": kept, "contact": format!("ctc_{}", "0".repeat(26)) }), "`wiki_asset`"),
        (with(json!({ "revision": revision })), "`deliverable`"),
        (with(json!({ "content": "x" })), "content"),
        (json!({ "from": "../a.bin" }), "climb out"),
        (json!({ "from": "" }), "name the file to send"),
        (json!({ "from": "out/" }), "never a folder"),
        (with(json!({ "expected_sha256": "nope" })), "64 hex"),
        (with(json!({ "expected_sha256": "a".repeat(64), "create_only": true })), "leave out `expected_sha256`"),
        (with(json!({ "note": "two\nlines" })), "a note is one line"),
        (with(json!({ "node": "hub" })), "hub's own machine"),
        (with(json!({ "node": ghost })), "no machine is paired as that"),
        (with(json!({ "path": "notes/a.bin" })), "full path"),
        (with(json!({ "path": "~/.zshrc" })), "never written"),
        (with(json!({ "path": "~/.ssh/id_ed25519" })), "never"),
        // By its name, before the folder it would be in is made, or its
        // source (none here is one) is looked at.
        (json!({ "path": "/srv/new/.env", "from": "a.bin", "create_parents": true }), "keys or logins"),
        (json!({ "path": "/srv/new/server.pem", "attachment": IdGen::new().id::<pill_proto::AttachmentId>(T0 + 9) }), "never"),
        (with(json!({ "node": "suite of another name" })), "suite of another name"),
    ] {
        let near = t.w.orders();
        let why = t.refused(args.clone()).await;
        assert!(why.contains(said), "{args}: {why}");
        assert_eq!(t.w.orders(), near, "{args}: nothing read");
    }
    // The suite takes no agent's writes: told to update, nothing read.
    let why = t.refused(json!({ "node": t.w.node, "from": "a.bin" })).await;
    assert!(why.contains("update pill.dev") && t.w.orders().0 == 0, "{why}");
    t.w.hub.stop().await;
}

/// What a thread may not read it may not send, in the words of the read it
/// stands for, nothing asked of the machine it would go to: a file no one
/// carried to its project or kept elsewhere, another project's picture and
/// deliverable, another deliverable's revision, a provider's document with
/// no copy here, and a key or a login of its own machine.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn what_a_thread_may_not_read_it_may_not_send() {
    let mut t = world("send-walls").await;
    t.w.machine.lock().unwrap().source = binary(1_000);
    let stores = Stores::under(&t.w.hub.config.data);
    let docs = t.w.docs.clone();
    let other = t.w.member.created("project.create", json!({ "name": "Client A" }));
    let sealed = t.w.member.created("compartment.create", json!({ "name": "A", "sealed": true }));
    t.w.member.done("project.set_compartment", json!({ "project": other, "compartment": sealed }));

    let unshown = keep_upload(&stores, &binary(3_000), Some("theirs.bin"), Some("application/octet-stream"), T0).unwrap().id;
    pill_hub::attachments::carry(&stores.uploads, &unshown, &other.parse().unwrap());
    let none: pill_proto::AttachmentId = IdGen::new().id(T0 + 9);
    let missing = t.refused(json!({ "attachment": none })).await;
    assert_eq!(t.refused(json!({ "attachment": unshown })).await, missing, "as one not kept");
    assert!(missing.contains("no file is kept under that id"), "{missing}");
    // Kept on another machine: a thread of work is told as much as of one
    // not kept.
    let away = t.w.keep(&binary(3_001), "away.bin", "application/octet-stream");
    let index = stores.uploads.join(".index").join(format!("{away}.json"));
    let mut meta: Value = serde_json::from_slice(&std::fs::read(&index).unwrap()).unwrap();
    meta["runs_at"] = json!(format!("node:{}", t.studio));
    std::fs::write(&index, meta.to_string()).unwrap();
    assert_eq!(t.refused(json!({ "attachment": away })).await, missing);

    let theirs = t.w.asset(&other, SVG, "theirs.svg");
    let nowhere = format!("was_{}", "0".repeat(26));
    let why = t.refused(json!({ "wiki_asset": theirs })).await;
    assert_eq!(why.replace(&theirs, "<asset>"), t.refused(json!({ "wiki_asset": nowhere })).await.replace(&nowhere, "<asset>"), "as one not there");
    t.refused(json!({ "wiki_asset": theirs, "project": other })).await;

    let made = t.w.member.done("deliverable.register", json!({ "project": other, "name": "x.bin", "media_type": "application/octet-stream", "source": { "kind": "artifact", "attachment": unshown } }));
    let hidden = made["output"]["deliverable"]["deliverable"].as_str().unwrap().to_owned();
    let why = t.refused(json!({ "deliverable": hidden })).await;
    assert!(why.contains("is not there"), "{why}");
    let (_, rev, _) = t.revised(&binary(500), "plan.bin");
    let kept = t.w.keep(&binary(600), "b.bin", "application/octet-stream");
    let another = t.w.artifact(&kept, "b.bin");
    let why = t.refused(json!({ "deliverable": another, "revision": rev })).await;
    assert!(why.contains("is not one of"), "{why}");
    let made = t.w.member.done("deliverable.register", json!({ "project": docs, "name": "NDA.pdf", "media_type": "application/pdf", "source": { "kind": "provider", "provider": "docusign", "external_id": "nda-1" } }));
    let provider = made["output"]["deliverable"]["deliverable"].as_str().unwrap().to_owned();
    t.refused(json!({ "deliverable": provider })).await;

    for key in ["~/.aws/credentials", "~/.ssh/id_ed25519", "/srv/finance/server.pem"] {
        let why = t.refused(json!({ "from": key, "path": "/srv/notes.txt" })).await;
        assert!(why.contains("is never read"), "{key}: {why}");
    }
    assert_eq!(t.w.orders(), (0, 0, 0, 0), "nothing read of the suite, or written there");
    t.w.hub.stop().await;
}

/// One too large is refused by its first look, nothing staged; one that
/// changes size part way, and a kept file that no longer holds what its
/// revision names, are dropped once staged and never committed; a picture
/// changed on the hub's disk is no longer kept.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn one_too_large_or_changed_on_the_way_is_never_committed() {
    let mut t = world("send-changed").await;
    let long = binary(3 << 20);
    t.w.machine.lock().unwrap().source = long.clone();
    t.w.machine.lock().unwrap().says_size = Some((64 << 20) + 1);
    let suite = t.w.node.clone();
    let live = t.on_node(&suite, SOURCE);
    for args in [json!({ "from": "huge.bin", "create_parents": true }), json!({ "deliverable": live })] {
        let why = t.refused(args.clone()).await;
        assert!(why.contains("at most 64 MiB"), "{args}: {why}");
    }
    t.w.machine.lock().unwrap().says_size = None;

    // Looked at twice, a byte each; its first chunk is staged once its
    // second is read, and its third says another size.
    let (reads, before) = (t.w.orders().0, t.asked());
    t.w.machine.lock().unwrap().resizes = Some((reads + 5, long.len() as u64 + 1));
    let why = t.send(json!({ "from": "grows.bin" })).await.unwrap_err();
    assert!(why.contains("the file changed while it was read"), "{why}");
    let after = t.asked();
    assert_eq!((after.2 - before.2, after.3 - before.3, after.4 - before.4), (1, 0, 1), "one chunk staged, dropped once, never committed");
    t.w.machine.lock().unwrap().resizes = None;

    let first = binary((2 << 20) + 99);
    let (plan, _, kept) = t.revised(&first, "plan.bin");
    let other: Vec<u8> = first.iter().map(|byte| byte.wrapping_add(1)).collect();
    std::fs::write(&kept.path, &other).unwrap();
    let before = t.asked();
    let why = t.send(json!({ "deliverable": plan })).await.unwrap_err();
    assert!(why.contains(&kept.sha256) && !why.contains(&sha(&other)), "the record's hash alone: {why}");
    let after = t.asked();
    assert_eq!((after.2 - before.2, after.3 - before.3, after.4 - before.4), (3, 0, 1), "staged, dropped once, never committed");

    let docs = t.w.docs.clone();
    let logo = t.w.asset(&docs, SVG, "logo.svg");
    std::fs::write(t.w.asset_file(SVG), b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>").unwrap();
    let why = t.refused(json!({ "wiki_asset": logo })).await;
    assert!(why.contains("no longer kept"), "{why}");
    assert_eq!(t.there(THERE), None);
    t.w.hub.stop().await;
}

/// A file is never sent over itself: by the path the call names, before
/// anything is asked to be written, or by the one the machine resolves it
/// to, before anything is staged.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_file_is_never_sent_over_itself() {
    let mut t = world("send-itself").await;
    let place = place_of(&mut t.w.member, &t.studio.clone());
    let there = ThreadId::parse(&t.w.member.created("thread.create", json!({ "project": t.w.docs, "title": "On the studio", "folder": FOLDER, "place": place }))).unwrap();
    t.far.lock().unwrap().source = binary(2_000);
    let studio = t.studio.clone();
    let live = t.on_node(&studio, SOURCE);
    let own = format!("{FOLDER}/same.bin");
    for (args, asked) in [(json!({ "from": "same.bin", "path": own }), 0), (json!({ "from": own, "path": format!("file://{own}") }), 0), (json!({ "deliverable": live, "path": SOURCE }), 0), (json!({ "from": "same.bin", "path": "/link/same.bin" }), 1)] {
        t.far.lock().unwrap().resolves = (asked == 1).then(|| own.clone());
        let before = t.asked();
        let why = t.start(&there, args.clone()).await.unwrap().unwrap_err();
        assert!(why.contains("the file it would be sent from"), "{args}: {why}");
        let after = t.asked();
        assert_eq!((after.0 - before.0, after.2, after.3), (asked, before.2, before.3), "{args}: nothing staged");
    }
    // Beside itself: sent, on the one machine.
    t.far.lock().unwrap().resolves = None;
    let sent = t.start(&there, json!({ "from": "same.bin", "path": format!("{FOLDER}/copy.bin") })).await.unwrap().unwrap();
    assert_eq!(sent["bytes"], 2_000, "{sent}");
    t.w.hub.stop().await;
}

/// A thread made one that only reads, or archived, as its last chunk is
/// staged sends nothing: looked at again before the commit, the stage
/// dropped. A reader's next call is refused by the tool's own words.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_thread_made_a_reader_or_archived_on_the_way_sends_nothing() {
    let mut t = world("send-toctou").await;
    let kept = t.w.keep(&binary((1 << 20) + 777), "take.bin", "application/octet-stream");
    let (role, cutter) = t.w.in_role("Cutter", false).await;
    let agent = t.w.agent.clone();
    let update: pill_proto::command::RoleUpdate = serde_json::from_value(json!({ "role": role, "reads_only": true })).unwrap();
    let archive: pill_proto::command::OnThread = serde_json::from_value(json!({ "thread": agent })).unwrap();
    for (thread, command, said) in [(&cutter, Command::RoleUpdate(update), "only reads"), (&agent, Command::ThreadArchive(archive), "archived")] {
        let (record, owner) = (t.w.hub.record.clone(), t.w.owner.clone());
        t.far.lock().unwrap().before_last_staged = Some(Box::pin(async move {
            record.apply(Envelope::new(format!("mid-send-{said}"), Actor::Member { member: owner }, command)).await.expect("changed mid-send");
        }));
        let before = t.asked();
        let why = t.start(thread, json!({ "attachment": kept })).await.unwrap().unwrap_err();
        assert!(why.contains(said), "{why}");
        let after = t.asked();
        assert_eq!((after.2 - before.2, after.3 - before.3, after.4 - before.4), (2, 0, 1), "{said}: staged, dropped once, never committed");
    }
    assert_eq!(t.there(THERE), None);
    let before = t.asked();
    let why = t.start(&cutter, json!({ "attachment": kept })).await.unwrap().unwrap_err();
    assert_eq!((why.as_str(), t.asked()), (pill_hub::tools::FILES_WRITE_READS_ONLY_REFUSED, before));
    t.w.hub.stop().await;
}

/// Approvals that ask everything: the member is asked once, before the
/// machine is, of the write there; a no sends nothing, and a yes is to that
/// file alone. While he is asked nothing is held: more sends of pictures
/// wait on him than may be held whole at once, and a save of one goes on
/// beside them. What was read no more, or is another file, by his yes is
/// not sent.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_member_is_asked_first_and_nothing_is_held_while_he_is() {
    let mut t = world("send-asked").await;
    t.w.hub.way.files().unwrap().set_host_ask_wait(Duration::from_secs(20));
    t.w.member.done("workspace.set_asks_first", json!({ "asks_first": "everything" }));
    let (agent, docs) = (t.w.agent.clone(), t.w.docs.clone());
    t.w.machine.lock().unwrap().source = binary(5_000);

    for value in ["no", "yes"] {
        let (before, asks) = (t.asked(), t.asks().await.len());
        let pending = t.start(&agent, json!({ "from": "a.bin", "create_parents": true }));
        let ask = t.open_asks(1).await.remove(0);
        assert!(ask.title.contains(THERE) && ask.title.contains("studio"), "{}", ask.title);
        assert_eq!(t.asked(), before, "the studio is not asked before his answer");
        t.answer(&ask, value);
        let done = pending.await.unwrap();
        assert_eq!(done.is_ok(), value == "yes", "{done:?}");
        assert_eq!((t.asks().await.len(), t.there(THERE).is_some()), (asks + 1, value == "yes"), "asked once");
    }

    // Six at once wait on him, over the four held whole at most.
    let logo = t.w.asset(&docs, SVG, "logo.svg");
    let sends: Vec<_> = (0..6).map(|n| t.start(&agent, json!({ "wiki_asset": logo, "path": format!("/srv/logo-{n}.svg") }))).collect();
    let open = t.open_asks(6).await;
    let saved = tokio::time::timeout(Duration::from_secs(10), t.w.call(&agent, "wiki_asset_save", json!({ "asset": logo, "to": "logo.svg" }))).await.expect("no place among those held whole is taken while he is asked");
    assert_eq!(saved.unwrap()["sha256"], json!(sha(SVG)));
    for ask in &open {
        t.answer(ask, "yes");
    }
    for send in sends {
        send.await.unwrap().expect("sent once he said yes");
    }

    // Another head by his yes; a file let go of; the thread a reader.
    let (plan, head, _) = t.revised(&binary(900), "plan.bin");
    let later = keep_upload(&Stores::under(&t.w.hub.config.data), &binary(901), Some("plan-2.bin"), Some("application/octet-stream"), T0).unwrap();
    let kept = t.w.keep(&binary(902), "take.bin", "application/octet-stream");
    let (role, cutter) = t.w.in_role("Cutter", false).await;
    for (thread, args, said) in [(&agent, json!({ "deliverable": plan, "path": "/srv/1" }), "changed since it was looked at"), (&agent, json!({ "attachment": kept, "path": "/srv/2" }), "no file is kept"), (&cutter, json!({ "from": "a.bin", "path": "/srv/3" }), "only reads")] {
        let before = t.asked();
        let pending = t.start(thread, args.clone());
        let ask = t.open_asks(1).await.remove(0);
        match said {
            "no file is kept" => std::fs::remove_file(Stores::under(&t.w.hub.config.data).uploads.join(".index").join(format!("{kept}.json"))).unwrap(),
            "only reads" => {
                t.w.member.done("role.update", json!({ "role": role, "reads_only": true }));
            }
            _ => {
                t.revise(&plan, &later, Some(&head));
            }
        }
        t.answer(&ask, "yes");
        let why = pending.await.unwrap().unwrap_err();
        assert!(why.contains(said), "{args}: {why}");
        assert_eq!(t.asked(), before, "{args}: nothing asked of the studio");
    }
    t.w.hub.stop().await;
}
