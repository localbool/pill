//! A held sender's files, released, are fetched to whose they are: what
//! you sent from a handle before it was yours (made yours with
//! `assistant.contact.add_owner_line`) to your limits, as a live message
//! of yours is (no most of the hub's, a picture past the most pixels kept
//! as a plain file); an approved contact's to a contact's (the hub's most,
//! such a picture refused), wherever their assistant runs.
//!
//! The first hub runs in this process with this machine's node named as
//! its own. The others are remote hubs (no local node): a contact, and an
//! approved group, run in an Isolated VM on a paired node have their files
//! fetched (released and live) and kept on the hub, owned by them and
//! marked with their VM, and that node copies them for their conversation
//! alone (`ReadAttachment`). The line's plugin is the spec-2 fixture
//! (crates/plugin/tests/fixtures/spec2) with no `media_bytes` of its own,
//! so the hub's most is the one asked for; each `fetch_media` is logged to
//! its folder's `fetched.jsonl`. It needs `node`, as the plugin crate's
//! tests do.
//!
//! Run with `cargo test -p pill-hub --test channels released_files::`.

use crate::common;

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use common::*;
use pill_hub::attachments::{keep_bytes, owner_of, read_piece, recall, Sender, Stores, MEDIA_MOST, NOT_STAGED, UPLOAD_MOST};
use pill_hub::channels::OWNER_MEDIA_MOST;
use pill_hub::{Config, Hub, SystemClock};
use pill_plugin::manifest::Package;
use pill_proto::command::HubLocalNode;
use pill_proto::vm::{VmDriverKind, VmReport, VmSettings};
use pill_proto::wire::{AttachmentPiece, HubFrame, NodeFrame, ReadAttachment};
use pill_proto::{Actor, AttachmentId, AttachmentMeta, Command, Envelope, NodeId, PluginSource, RunsAt, ThreadId};
use serde_json::{json, Value};

const PROOF: &str = "the-proof";
const LINE: &str = "Line";
const MEMBER: &str = "+15550000001";
/// Another phone of the owner's, not yet his on the line.
const ALSO: &str = "+15550000002";
const EVE: &str = "+15550000003";
const KEY: &str = "the-key-this-node-was-given";

/// The spec-2 fixture, copied, naming no `media_bytes`.
fn package(dir: &Path) -> PathBuf {
    let from = Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugin/tests/fixtures/spec2");
    let to = dir.join("spec2");
    std::fs::create_dir_all(&to).unwrap();
    for file in ["icon.svg", "main.mjs"] {
        std::fs::copy(from.join(file), to.join(file)).unwrap();
    }
    let mut manifest: Value = serde_json::from_str(&std::fs::read_to_string(from.join("pill-plugin.json")).unwrap()).unwrap();
    let limits = manifest["capabilities"]["limits"].as_object_mut().unwrap();
    assert!(limits.remove("media_bytes").is_some(), "the fixture names a most of its own");
    limits.remove("media_mimes");
    std::fs::write(to.join("pill-plugin.json"), manifest.to_string()).unwrap();
    to
}

fn post(address: &str, body: &Value) -> u16 {
    let body = body.to_string();
    let mut stream = std::net::TcpStream::connect(address).unwrap();
    let request = format!(
        "POST /hooks/{LINE} HTTP/1.1\r\nHost: {address}\r\nContent-Type: application/json\r\nx-proof: {PROOF}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(request.as_bytes()).unwrap();
    let mut answer = String::new();
    let _ = stream.read_to_string(&mut answer);
    answer.split_whitespace().nth(1).and_then(|code| code.parse().ok()).unwrap_or(0)
}

fn message(from: &str, id: &str, parts: Value) -> Value {
    json!({ "method": "received", "params": { "from": { "kind": "phone", "address": from }, "at": now_ms(), "id": id, "parts": parts, "transport": "rich" } })
}

/// The most bytes the plugin was asked for, by media ref.
fn asked_most(data: &Path, media_ref: &str) -> Option<u64> {
    let dirs = std::fs::read_dir(data.join("channels")).ok()?;
    dirs.flatten()
        .filter_map(|dir| std::fs::read_to_string(dir.path().join("fetched.jsonl")).ok())
        .flat_map(|text| text.lines().filter_map(|line| serde_json::from_str::<Value>(line).ok()).collect::<Vec<_>>())
        .find(|one| one["media_ref"] == media_ref)
        .and_then(|one| one["max_bytes"].as_u64())
}

/// Every file stored under a folder, by name; the hub's own markers
/// (`.backfilled-v1`, a file's metadata) left out.
fn stored(root: &Path) -> Vec<String> {
    let mut found = Vec::new();
    let mut folders = vec![root.to_path_buf()];
    while let Some(folder) = folders.pop() {
        for entry in std::fs::read_dir(&folder).into_iter().flatten().flatten() {
            if entry.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            match entry.file_type() {
                Ok(kind) if kind.is_dir() => folders.push(entry.path()),
                Ok(_) => found.push(entry.file_name().to_string_lossy().into_owned()),
                Err(_) => {}
            }
        }
    }
    found
}

/// The thread a kept file of `name` is noted as made in (Q5), once
/// noted: none while it is kept under the placeholder or not kept yet.
fn noted_in(uploads: &Path, name: &str) -> Option<String> {
    let index = std::fs::read_dir(uploads.join(".index")).ok()?;
    let id = index
        .flatten()
        .filter_map(|entry| entry.file_name().to_string_lossy().strip_suffix(".json").and_then(|id| pill_proto::AttachmentId::parse(id).ok()))
        .find(|id| pill_hub::attachments::recall(uploads, id).is_some_and(|meta| meta.name == name))?;
    pill_hub::attachments::made_in(uploads, &id).filter(|thread| !thread.is_empty())
}

/// The waiting request a held message of `id` is on.
fn held(client: &mut Client, id: &str) -> Option<String> {
    let listed = client.get("read", json!({ "name": "assistant.requests.list", "args": {} }));
    listed["requests"].as_array()?.iter().find_map(|r| r["held"].as_array()?.iter().any(|m| m["id"] == id).then(|| r["id"].as_str().map(str::to_owned))?)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn released_files_are_fetched_to_whose_they_are() {
    let scratch = Scratch::new("released-files");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(SystemClock);
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    config.hooks = Some("127.0.0.1:0".into());
    config.hooks_url = Some("https://hub.example".into());
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let who = |hub: &Hub| json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() });

    // This machine's node, named the hub's own: what it runs keeps its
    // files here from the hub's next start.
    let hub = Hub::start(config.clone(), clock.clone()).await.unwrap();
    let mut client = Client::connect(&hub.config.socket, who(&hub));
    let node = pill_proto::IdGen::new().id::<NodeId>(1);
    client.done("node.pair", json!({ "id": node, "name": "this machine", "public_key": pill_hub::keys::digest(KEY) }));
    hub.record.apply(Envelope::new("local-node", Actor::Hub, Command::HubLocalNode(HubLocalNode { node: node.clone() }))).await.unwrap();
    drop(client);
    hub.stop().await;
    let hub = Hub::start(config.clone(), clock).await.unwrap();
    let mut client = Client::connect(&hub.config.socket, who(&hub));

    client.get("secret", json!({ "name": "spec2/webhook", "value": PROOF }));
    let dir = package(&scratch.dir);
    let install = pill_hub::channels::install_of(&Package::open(&dir).unwrap(), PluginSource::File { path: dir.display().to_string() }).unwrap();
    client.done("plugin.install", serde_json::to_value(&install).unwrap());
    client.done(
        "channel.add",
        json!({
            "name": LINE,
            "plugin": "dev.test.spec2",
            "assistant": true,
            "member_address": { "kind": "phone", "address": MEMBER },
            "secrets": [{ "name": "webhook", "secret_ref": "spec2/webhook" }]
        }),
    );
    let address = wait("the webhook listener", SOON, || std::fs::read_to_string(data.join(pill_hub::HOOKS_ADDRESS_FILE)).ok());
    wait("the channel, running", SOON, || (post(&address, &json!({ "emit": [] })) == 200).then_some(()));

    // The owner from his other phone, and Eve: each with a picture past
    // the most pixels and a file. Both held, nothing fetched.
    let files = |tag: &str, size: usize| {
        json!([
            { "kind": "text", "text": "the plans" },
            { "kind": "image", "media_ref": format!("huge:{tag}"), "mime": "image/png", "name": format!("{tag}-huge.png") },
            { "kind": "file", "media_ref": format!("bytes:{size}"), "mime": "text/plain", "name": format!("{tag}-notes.txt") }
        ])
    };
    assert_eq!(post(&address, &json!({ "emit": [message(ALSO, "a-1", files("you", 2048)), message(EVE, "e-1", files("eve", 4096))] })), 200);
    let eve = wait("Eve's message, held", SOON, || held(&mut client, "e-1"));
    wait("his own message, held", SOON, || held(&mut client, "a-1"));
    let uploads = data.join("uploads");
    assert!(stored(&uploads).is_empty(), "nothing held is fetched: {:?}", stored(&uploads));

    // (a) The other phone made his: what he sent from it is his, held to
    // his limits, as a live message of his would be.
    client.done("assistant.contact.add_owner_line", json!({ "line": LINE, "handle": ALSO }));
    wait("his released files, stored", SOON, || {
        let names = stored(&uploads);
        (names.iter().any(|n| n == "you-notes.txt") && names.iter().any(|n| n == "you-huge.png")).then_some(())
    });
    assert_eq!(asked_most(&data, "huge:you"), Some(OWNER_MEDIA_MOST), "his picture, asked for to no most of the hub's");
    assert_eq!(asked_most(&data, "bytes:2048"), Some(OWNER_MEDIA_MOST), "his file, asked for to no most of the hub's");
    // Q5: noted as made in the conversation it was put on, his
    // assistant's.
    let assistant = hub.record.read(|store| Ok(store.find::<pill_proto::Workspace>(pill_proto::WORKSPACE_KEY)?.and_then(|w| w.assistant_thread))).await.unwrap().expect("his assistant thread");
    let noted = wait("his released file, noted where it landed", SOON, || noted_in(&uploads, "you-notes.txt"));
    assert_eq!(noted, assistant.as_str(), "a released file of his, noted as made in his assistant's conversation");

    // (b) Eve, approved and run on this machine: a contact's limits.
    client.done("assistant.contact.approve", json!({ "request": eve, "access": { "tier": "trusted" }, "runs_at": format!("node:{node}"), "name": "Eve" }));
    // Her parts are fetched in order: her file stored, her picture was
    // tried first.
    wait("her released file, stored", SOON, || stored(&uploads).iter().any(|n| n == "eve-notes.txt").then_some(()));
    assert_eq!(asked_most(&data, "huge:eve"), Some(MEDIA_MOST), "her picture, asked for to a contact's most");
    assert_eq!(asked_most(&data, "bytes:4096"), Some(MEDIA_MOST), "her file, asked for to a contact's most");
    std::thread::sleep(Duration::from_millis(500));
    assert!(!stored(&uploads).iter().any(|n| n == "eve-huge.png"), "a contact's picture past the most pixels is refused: {:?}", stored(&uploads));
    // Q5: noted as made in her conversation, not his assistant's.
    let hers = wait("her released file, noted where it landed", SOON, || noted_in(&uploads, "eve-notes.txt"));
    assert!(pill_proto::ThreadId::parse(&hers).is_ok() && hers != assistant.as_str(), "her file, noted as made in her own conversation: {hers}");

    // Q5: a live message of his with a file: kept under the placeholder,
    // then noted as made in the conversation the record put it in.
    let live = json!([{ "kind": "text", "text": "and this" }, { "kind": "file", "media_ref": "bytes:512", "mime": "text/plain", "name": "live-notes.txt" }]);
    assert_eq!(post(&address, &json!({ "emit": [message(MEMBER, "m-live", live)] })), 200);
    let noted = wait("his live file, noted where it landed", SOON, || noted_in(&uploads, "live-notes.txt"));
    assert_eq!(noted, assistant.as_str(), "a live file of his, noted as made in his assistant's conversation");
    drop(client);
    hub.stop().await;
}

// ------------------------------------------------------- a remote hub

/// What no stored file is ever named again as.
const UNOPENED: &str = "[Also sent, not opened here yet:";
const QUICK: Duration = Duration::from_secs(30);

/// A hub in this process with no node of its own (a cloud hub's), the
/// member's line on it, and a paired node that runs Isolated VMs.
struct Remote {
    _scratch: Scratch,
    hub: Hub,
    client: Client,
    node: StandIn,
    node_id: String,
    /// The line's webhook.
    address: String,
    data: PathBuf,
    uploads: PathBuf,
    /// Every frame the node was sent that no wait was for.
    frames: Vec<HubFrame>,
    /// How many of `frames` were looked at for what sets a thread up, each
    /// taken once ([`Remote::delivered`]).
    set_up: usize,
    reads: u32,
}

fn machine<'a>(places: &'a Value, id: &str) -> Option<&'a Value> {
    places["machines"].as_array()?.iter().find(|m| m["id"] == id)
}

impl Remote {
    async fn open(name: &str) -> Remote {
        let scratch = Scratch::new(name);
        let data = scratch.dir.join("hub");
        std::fs::create_dir_all(&data).unwrap();
        let clock = Arc::new(SystemClock);
        let mut config = Config::at(&data);
        config.tick_ms = 50;
        config.hooks = Some("127.0.0.1:0".into());
        config.hooks_url = Some("https://hub.example".into());
        config.harness = Some("a-harness".into());
        config.node_away_ms = 600_000;
        let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
        let hub = Hub::start(config, clock).await.unwrap();
        let mut client = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
        client.harness("a-harness");
        let node_id = pill_proto::IdGen::new().id::<NodeId>(1).to_string();
        client.done("node.pair", json!({ "id": node_id, "name": "the Mac", "public_key": pill_hub::keys::digest(KEY) }));
        let workspace = client.get("rows", json!({ "kind": "workspace" }));
        assert!(workspace[0]["row"]["local_node"].is_null(), "a remote hub: no node of its own: {workspace}");

        client.get("secret", json!({ "name": "spec2/webhook", "value": PROOF }));
        let dir = package(&scratch.dir);
        let install = pill_hub::channels::install_of(&Package::open(&dir).unwrap(), PluginSource::File { path: dir.display().to_string() }).unwrap();
        client.done("plugin.install", serde_json::to_value(&install).unwrap());
        client.done(
            "channel.add",
            json!({
                "name": LINE,
                "plugin": "dev.test.spec2",
                "assistant": true,
                "member_address": { "kind": "phone", "address": MEMBER },
                "secrets": [{ "name": "webhook", "secret_ref": "spec2/webhook" }]
            }),
        );
        let address = wait("the webhook listener", SOON, || std::fs::read_to_string(data.join(pill_hub::HOOKS_ADDRESS_FILE)).ok());
        wait("the channel, running", SOON, || (post(&address, &json!({ "emit": [] })) == 200).then_some(()));

        let mut node = match StandIn::hello_full(&format!("ws://{}", hub.node_address()), &node_id, KEY, None, false, &["durable_steer", "microvm"]).await {
            Greeted::Welcomed(node, _) => node,
            Greeted::Refused(why) => panic!("not welcomed: {why}"),
        };
        node.send(&NodeFrame::Vm(VmReport { available: true, reason: None, driver: VmDriverKind::VirtualizationFramework, settings: VmSettings::default(), active: Vec::new() })).await;
        wait("its VM in places", SOON, || {
            let places = client.get("read", json!({ "name": "places.list" }));
            (machine(&places, &node_id)?["microvm"]["available"] == true).then_some(())
        });
        let uploads = data.join("uploads");
        Remote { _scratch: scratch, hub, client, node, node_id, address, data, uploads, frames: Vec::new(), set_up: 0, reads: 0 }
    }

    fn vm(&self) -> RunsAt {
        format!("vm:{}", self.node_id).parse().unwrap()
    }

    fn says(&self, messages: Vec<Value>) {
        assert_eq!(post(&self.address, &json!({ "emit": messages })), 200);
    }

    fn approve(&mut self, request: &str, name: &str) -> String {
        self.approve_as(request, name, json!({ "tier": "trusted" }))
    }

    /// Approved with this access, run in the node's VM.
    fn approve_as(&mut self, request: &str, name: &str, access: Value) -> String {
        let vm = format!("vm:{}", self.node_id);
        self.client.done("assistant.contact.approve", json!({ "request": request, "access": access, "runs_at": vm, "name": name }));
        let contacts = self.client.get("rows", json!({ "kind": "contact" }));
        contacts.as_array().unwrap().iter().map(|c| &c["row"]).find(|c| c["name"] == name).and_then(|c| c["id"].as_str()).unwrap().to_owned()
    }

    /// A contact's conversation.
    fn conversation(&mut self, contact: &str) -> ThreadId {
        wait("their conversation", SOON, || self.conversation_now(contact))
    }

    /// A contact's conversation, if one was made.
    fn conversation_now(&mut self, contact: &str) -> Option<ThreadId> {
        let threads = self.client.get("rows", json!({ "kind": "thread" }));
        threads.as_array()?.iter().map(|t| &t["row"]).find(|t| t["assistant"]["contact_id"] == contact).and_then(|t| t["id"].as_str()).map(|id| id.parse().unwrap())
    }

    /// The owner sends himself a file of `size` bytes, tagged: a control,
    /// fetched (as his) as soon as it comes, so once it is kept, anything
    /// sent before it that was to be fetched has been asked for.
    fn control(&self, id: &str, tag: &str, size: usize) {
        self.says(vec![message(MEMBER, id, json!([{ "kind": "file", "media_ref": format!("bytes:{size}"), "mime": "text/plain", "name": format!("{tag}-notes.txt") }]))]);
        let name = format!("{tag}-notes.txt");
        wait("the control, kept", SOON, || stored(&self.uploads).contains(&name).then_some(()));
    }

    /// The node asks for a kept file's first piece for a thread.
    async fn read(&mut self, thread: &ThreadId, attachment: &AttachmentId) -> AttachmentPiece {
        self.reads += 1;
        let id = format!("r{}", self.reads);
        self.node.send(&NodeFrame::ReadAttachment(ReadAttachment { id: id.clone(), thread: thread.clone(), attachment: attachment.clone(), variant: None, sha256: None, offset: 0, length: None })).await;
        let deadline = tokio::time::Instant::now() + QUICK;
        loop {
            let left = deadline.saturating_duration_since(tokio::time::Instant::now());
            match self.node.next(left).await.unwrap_or_else(|why| panic!("no piece for {id}: {why}")) {
                HubFrame::AttachmentPiece(piece) if piece.id == id => return piece,
                other => self.frames.push(other),
            }
        }
    }

    /// Read for its conversation's node: served, whole, as kept. Asked
    /// again a while: the record puts it on their conversation a moment
    /// after it is kept.
    async fn served(&mut self, thread: &ThreadId, meta: &AttachmentMeta) {
        let mut last = None;
        for _ in 0..40 {
            let piece = self.read(thread, &meta.id).await;
            if piece.error.is_none() {
                assert_eq!((piece.size, piece.sha256.as_deref()), (meta.size, Some(meta.sha256.as_str())), "{piece:?}");
                return;
            }
            last = Some(piece);
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        panic!("{} was never served to its conversation's node: {last:?}", meta.name);
    }

    async fn refused(&mut self, thread: &ThreadId, attachment: &AttachmentId, what: &str) {
        let piece = self.read(thread, attachment).await;
        assert_eq!((piece.error.as_deref(), piece.base64.as_deref()), (Some(NOT_STAGED), None), "{what}: {piece:?}");
    }

    /// Everything a thread was told: its turns' and steers' words the node
    /// was sent, and what still waits on it.
    async fn told(&mut self, thread: &ThreadId) -> Vec<String> {
        while let Ok(frame) = self.node.next(Duration::from_millis(300)).await {
            self.frames.push(frame);
        }
        let mut words: Vec<String> = self
            .frames
            .iter()
            .filter_map(|frame| match frame {
                HubFrame::StartTurn(turn) if &turn.thread == thread => Some(turn.message.text.clone()),
                HubFrame::Steer(steer) if &steer.thread == thread => Some(steer.message.text.clone()),
                _ => None,
            })
            .collect();
        let (row, _) = self.client.thread(thread.as_str());
        words.extend(row["queued"].as_array().into_iter().flatten().filter_map(|m| m["text"].as_str().map(str::to_owned)));
        words
    }

    /// The node takes a thread's turn, as a real one does, and what waited
    /// behind its message is steered into it: everything the thread was
    /// told, nothing waiting on it any more and each of `files` sent. What
    /// sets the thread up is taken on the way, as [`StandIn::until`] does,
    /// also where it came before this was called.
    async fn delivered(&mut self, thread: &ThreadId, files: &[&str]) -> Vec<String> {
        let deadline = tokio::time::Instant::now() + QUICK;
        for id in self.frames[self.set_up..].iter().filter_map(sets_up).collect::<Vec<_>>() {
            self.node.applied(&id).await;
        }
        self.set_up = self.frames.len();
        let turn = loop {
            let turn = self.frames.iter().find_map(|frame| match frame {
                HubFrame::StartTurn(turn) if &turn.thread == thread => Some(turn.id.clone()),
                _ => None,
            });
            if let Some(turn) = turn {
                break turn;
            }
            let left = deadline.saturating_duration_since(tokio::time::Instant::now());
            let frame = self.node.next(left).await.unwrap_or_else(|why| panic!("no turn for {thread}: {why}"));
            if let Some(id) = sets_up(&frame) {
                self.node.applied(&id).await;
            }
            self.frames.push(frame);
            self.set_up = self.frames.len();
        };
        self.node.applied(&turn).await;
        loop {
            let told = self.told(thread).await;
            let (row, _) = self.client.thread(thread.as_str());
            let waiting = row["queued"].as_array().map_or(0, Vec::len);
            // Off the queue as the record steers it, on its way to the node
            // until its frame comes.
            if waiting == 0 && files.iter().all(|file| told.iter().any(|words| words.contains(&format!("\"{file}\"")))) {
                return told;
            }
            assert!(tokio::time::Instant::now() < deadline, "{waiting} still wait on {thread}, told {told:?}: {}", row["queued"]);
        }
    }

    async fn close(self) {
        drop(self.client);
        self.node.close().await;
        self.hub.stop().await;
    }
}

/// The id of a frame that sets a thread up, which its node says it took
/// before the thread's turn comes.
fn sets_up(frame: &HubFrame) -> Option<String> {
    match frame {
        HubFrame::CreateThread(create) => Some(create.id.clone()),
        HubFrame::Settings(settings) => Some(settings.id.clone()),
        HubFrame::Tools(tools) => Some(tools.id.clone()),
        _ => None,
    }
}

/// The files kept for someone, by whose they are.
fn owned(uploads: &Path, owner: &str) -> Vec<AttachmentMeta> {
    let mut found: Vec<AttachmentMeta> = std::fs::read_dir(uploads.join(".index"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| entry.file_name().to_str()?.strip_suffix(".owner").map(str::to_owned))
        .filter_map(|id| id.parse::<AttachmentId>().ok())
        .filter(|id| owner_of(uploads, id).as_deref() == Some(owner))
        .filter_map(|id| recall(uploads, &id))
        .collect();
    found.sort_by(|a, b| a.name.cmp(&b.name));
    found
}

fn named<'a>(kept: &'a [AttachmentMeta], name: &str) -> &'a AttachmentMeta {
    kept.iter().find(|meta| meta.name == name).unwrap_or_else(|| panic!("no {name} in {:?}", kept.iter().map(|m| &m.name).collect::<Vec<_>>()))
}

/// Each live message's words: told with its file, never as one not
/// opened, its picture past the most pixels said once with why.
fn live_never_unopened(told: &[String], files: &[&str]) {
    for file in files {
        let with: Vec<&String> = told.iter().filter(|words| words.contains(&format!("\"{file}\""))).collect();
        assert!(!with.is_empty(), "{file} was told with its message: {told:?}");
        for words in with {
            assert!(!words.contains(UNOPENED), "{file}: {words}");
            assert!(words.contains("could not be stored"), "its picture, said with why: {words}");
        }
    }
}

fn group_message(from: &str, id: &str, key: &str, parts: Value) -> Value {
    let mut message = message(from, id, parts);
    message["params"]["conversation"] = json!({ "kind": "group", "key": key, "name": "Fam", "participants": [{ "kind": "phone", "address": MEMBER }, { "kind": "phone", "address": EVE }] });
    message
}

/// A picture past the most pixels and a file of `size` bytes, tagged.
fn files(tag: &str, size: usize) -> Value {
    json!([
        { "kind": "text", "text": "the plans" },
        { "kind": "image", "media_ref": format!("huge:{tag}"), "mime": "image/png", "name": format!("{tag}-huge.png") },
        { "kind": "file", "media_ref": format!("bytes:{size}"), "mime": "text/plain", "name": format!("{tag}-notes.txt") }
    ])
}

/// A contact run in an Isolated VM on a remote hub: what they sent before
/// they were approved, and what they send after, fetched and kept on the
/// hub, theirs, marked with their VM, to a contact's limits, never named
/// as not opened; their conversation's node copies it, and nothing else
/// reads it there.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_contact_run_in_a_vm_on_a_remote_hub_has_their_files_fetched_for_their_conversation() {
    let mut r = Remote::open("released-files-vm").await;
    r.says(vec![message(EVE, "e-1", files("eve", 4096))]);
    let request = wait("Eve's message, held", SOON, || held(&mut r.client, "e-1"));
    assert!(stored(&r.uploads).is_empty(), "nothing held is fetched: {:?}", stored(&r.uploads));

    // Approved, run in the node's VM: what she sent before is fetched.
    let eve = r.approve(&request, "Eve");
    wait("her released file, stored", SOON, || stored(&r.uploads).iter().any(|n| n == "eve-notes.txt").then_some(()));
    assert_eq!(asked_most(&r.data, "huge:eve"), Some(MEDIA_MOST), "her picture, asked for to a contact's most");
    assert_eq!(asked_most(&r.data, "bytes:4096"), Some(MEDIA_MOST), "her file, asked for to a contact's most");

    // What she sends now: fetched as it comes.
    r.says(vec![message(EVE, "e-2", files("now", 5120))]);
    wait("her live file, stored", SOON, || stored(&r.uploads).iter().any(|n| n == "now-notes.txt").then_some(()));
    assert_eq!(asked_most(&r.data, "huge:now"), Some(MEDIA_MOST));
    assert_eq!(asked_most(&r.data, "bytes:5120"), Some(MEDIA_MOST));
    std::thread::sleep(Duration::from_millis(500));
    let names = stored(&r.uploads);
    assert!(!names.iter().any(|n| n.ends_with("-huge.png")), "a contact's picture past the most pixels is refused: {names:?}");

    let kept = owned(&r.uploads, &eve);
    assert_eq!(kept.iter().map(|m| m.name.as_str()).collect::<Vec<_>>(), ["eve-notes.txt", "now-notes.txt"], "hers, both");
    for meta in &kept {
        assert_eq!(meta.runs_at, Some(r.vm()), "marked with her VM: {meta:?}");
    }
    assert!(owned(&r.uploads, pill_hub::attachments::OWNER).is_empty(), "none of hers is the owner's");

    // Her conversation's node copies each. The node's own reads for
    // anything else are refused by the staging grant: neither file is on a
    // message of that thread (`nodes::read_attachment`, `may_stage`).
    let talk = r.conversation(&eve);
    for meta in &kept {
        r.served(&talk, meta).await;
    }
    let stores = Stores::under(&r.data);
    let bob = keep_bytes(&stores, b"Bob's own notes", Some("bob.txt"), &Sender::Contact("ctc_01JD00000000000000000000B0".into()), now_ms(), UPLOAD_MOST).unwrap();
    r.refused(&talk, &bob.id, "another contact's file, for her conversation").await;
    let work = r.client.created("thread.create", json!({ "title": "Work", "harness": "a-harness", "target": format!("node:{}", r.node_id) }));
    let work: ThreadId = work.parse().unwrap();
    for meta in &kept {
        r.refused(&work, &meta.id, "her file, for a thread of work on the same node").await;
        // Ownership itself, past any grant (`read_piece`, `may_send`):
        // hers alone.
        let read = |sender: &Sender| read_piece(&stores, sender, &ReadAttachment { id: "x".into(), thread: talk.clone(), attachment: meta.id.clone(), variant: None, sha256: None, offset: 0, length: None });
        assert_eq!(read(&Sender::Contact(eve.clone())).error, None, "read as hers");
        assert_eq!(read(&Sender::Contact("ctc_01JD00000000000000000000B0".into())).error.as_deref(), Some(NOT_STAGED), "never as another contact's");
        assert_eq!(read(&Sender::Work(None)).error.as_deref(), Some(NOT_STAGED), "never as work's");
    }

    // What she sends now is never named to her conversation as not
    // opened: it is there. (A released held message still says its files
    // were not opened when it was released, before they are fetched: the
    // record's words, `reduce::assistant::release`.)
    let told = r.delivered(&talk, &["now-notes.txt"]).await;
    live_never_unopened(&told, &["now-notes.txt"]);
    r.close().await;
}

/// A group bound on a remote hub, run in an Isolated VM: nothing of a
/// group not approved is fetched; approved, what it sent before and what
/// anyone sends in it after (the owner too, from his own phone) is kept as
/// the group's, to a contact's limits, marked with its VM, and copied for
/// its conversation; blocked, nothing more is.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_bound_group_run_in_a_vm_on_a_remote_hub_has_its_files_fetched_once_approved() {
    let mut r = Remote::open("released-files-group").await;
    r.says(vec![group_message(EVE, "g-1", "group:fam", files("fam", 3072))]);
    let request = wait("the group's message, held", SOON, || held(&mut r.client, "g-1"));
    r.says(vec![group_message(EVE, "o-1", "group:other", files("other", 1536))]);
    wait("another group's message, held", SOON, || held(&mut r.client, "o-1"));
    std::thread::sleep(Duration::from_millis(500));
    assert!(stored(&r.uploads).is_empty(), "nothing of a group not approved is fetched: {:?}", stored(&r.uploads));
    assert_eq!(asked_most(&r.data, "bytes:1536"), None, "never even asked for");

    // Approved: what it sent before, fetched as the group's.
    let fam = r.approve(&request, "Fam");
    wait("its released file, stored", SOON, || stored(&r.uploads).iter().any(|n| n == "fam-notes.txt").then_some(()));
    assert_eq!(asked_most(&r.data, "huge:fam"), Some(MEDIA_MOST));
    assert_eq!(asked_most(&r.data, "bytes:3072"), Some(MEDIA_MOST));

    // The owner in it, from his own phone, and Eve: the group's, to a
    // contact's limits, never the owner's.
    r.says(vec![group_message(MEMBER, "g-2", "group:fam", files("mine", 2560))]);
    wait("his file in it, stored", SOON, || stored(&r.uploads).iter().any(|n| n == "mine-notes.txt").then_some(()));
    assert_eq!(asked_most(&r.data, "huge:mine"), Some(MEDIA_MOST), "his picture in the group, to a contact's most");
    assert_eq!(asked_most(&r.data, "bytes:2560"), Some(MEDIA_MOST), "his file in the group, to a contact's most");
    r.says(vec![group_message(EVE, "g-3", "group:fam", files("hers", 2304))]);
    wait("her file in it, stored", SOON, || stored(&r.uploads).iter().any(|n| n == "hers-notes.txt").then_some(()));
    std::thread::sleep(Duration::from_millis(500));
    assert!(!stored(&r.uploads).iter().any(|n| n.ends_with("-huge.png")), "pictures past the most pixels refused: {:?}", stored(&r.uploads));
    assert!(!stored(&r.uploads).iter().any(|n| n.starts_with("other-")), "the other group's never fetched");

    let kept = owned(&r.uploads, &fam);
    assert_eq!(kept.iter().map(|m| m.name.as_str()).collect::<Vec<_>>(), ["fam-notes.txt", "hers-notes.txt", "mine-notes.txt"], "the group's, all");
    for meta in &kept {
        assert_eq!(meta.runs_at, Some(r.vm()), "marked with its VM: {meta:?}");
    }
    assert!(owned(&r.uploads, pill_hub::attachments::OWNER).is_empty(), "none of it is the owner's");

    let talk = r.conversation(&fam);
    for meta in &kept {
        r.served(&talk, meta).await;
    }
    let work = r.client.created("thread.create", json!({ "title": "Work", "harness": "a-harness", "target": format!("node:{}", r.node_id) }));
    let work: ThreadId = work.parse().unwrap();
    // Refused by the staging grant: on no message of that thread.
    r.refused(&work, &named(&kept, "mine-notes.txt").id, "his file in the group, for a thread of work").await;
    let told = r.delivered(&talk, &["mine-notes.txt", "hers-notes.txt"]).await;
    live_never_unopened(&told, &["mine-notes.txt", "hers-notes.txt"]);

    // Blocked: nothing more of it is fetched, though the owner's own file
    // sent after it is.
    r.client.done("assistant.contact.block", json!({ "contact": fam }));
    r.says(vec![group_message(EVE, "g-4", "group:fam", files("late", 1792))]);
    r.control("c-1", "ctl", 1920);
    assert_eq!(asked_most(&r.data, "bytes:1920"), Some(OWNER_MEDIA_MOST), "the control, his");
    assert_eq!(asked_most(&r.data, "huge:late"), None, "a blocked group's picture is never asked for");
    assert_eq!(asked_most(&r.data, "bytes:1792"), None, "a blocked group's file is never asked for");
    assert!(!stored(&r.uploads).iter().any(|n| n.starts_with("late-")), "nor kept");
    r.close().await;
}

/// A quiet contact (Fine-tuned, auto-reply off) run in an Isolated VM:
/// their messages reach no conversation, so nothing they sent before
/// they were approved, nor after, is fetched or put on one, and no turn
/// starts for them; the owner's own file, sent after, is.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_quiet_contacts_files_are_never_fetched_nor_put_on_a_conversation() {
    let mut r = Remote::open("released-files-quiet").await;
    r.says(vec![message(EVE, "q-1", files("held", 1280))]);
    let request = wait("her message, held", SOON, || held(&mut r.client, "q-1"));
    let quiet = json!({ "tier": "custom", "caps": { "auto_reply": false, "public_lookups": true, "run_tools": false, "a2a_enabled": false } });
    let eve = r.approve_as(&request, "Quinn", quiet);
    let row = r.client.get("rows", json!({ "kind": "contact" }));
    let kept_as = row.as_array().unwrap().iter().map(|c| &c["row"]).find(|c| c["id"] == eve.as_str()).unwrap().clone();
    assert_eq!((kept_as["access"]["tier"].as_str(), kept_as["access"]["caps"]["auto_reply"].as_bool()), (Some("custom"), Some(false)), "{kept_as}");
    r.says(vec![message(EVE, "q-2", files("live", 1408))]);
    // The owner's own, after both: once it is kept, hers would have been
    // asked for.
    r.control("c-1", "ctl", 1664);
    for media_ref in ["huge:held", "bytes:1280", "huge:live", "bytes:1408"] {
        assert_eq!(asked_most(&r.data, media_ref), None, "{media_ref}: a quiet contact's file is never asked for");
    }
    let names = stored(&r.uploads);
    assert!(!names.iter().any(|n| n.starts_with("held-") || n.starts_with("live-")), "nor kept: {names:?}");
    assert!(owned(&r.uploads, &eve).is_empty(), "nothing of hers");

    // Nothing put on a conversation of hers, and no turn for one.
    if let Some(talk) = r.conversation_now(&eve) {
        let told = r.told(&talk).await;
        assert!(told.is_empty(), "a quiet contact's conversation was told: {told:?}");
    }
    while let Ok(frame) = r.node.next(Duration::from_millis(300)).await {
        r.frames.push(frame);
    }
    let theirs: Vec<String> = r
        .frames
        .iter()
        .filter_map(|frame| match frame {
            HubFrame::StartTurn(turn) => Some(turn.message.text.clone()),
            HubFrame::Steer(steer) => Some(steer.message.text.clone()),
            _ => None,
        })
        .filter(|words| words.contains("held-") || words.contains("live-") || words.contains("has been opened"))
        .collect();
    assert!(theirs.is_empty(), "no turn carries her files: {theirs:?}");
    r.close().await;
}
