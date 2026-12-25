//! Files saved back on a node through the hub (`files.writes()`): the
//! editing lease is the hub's to mint, past every lease that wrote the file
//! or was minted for it, and is the only epoch a node is ever told; the
//! caller the node is told is the one the hub knows; what an agent may
//! write is apart from what it may read (the folder it was given alone,
//! on the machine it runs on alone), and nobody's save reaches a shell's
//! startup file, a Git hook or a key, nor is a machine asked about one; a
//! save is staged in chunks of at most 1 MiB, its hash checked at the end,
//! and one given up part way is dropped alone; who may write is looked at
//! again before a commit; a session's saves are dropped when it ends.
//!
//! Run with `cargo test -p pill-hub --test files file_write_rpc::`.

use crate::common;

use std::sync::Arc;
use std::time::Duration;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::node_files::{FileCommitOutcome, FileStageReply, FileStatArgs, FileStatReply, FileVersion};
use pill_proto::wire::{FileCommitResult, FileStageResult, FileStagesAborted, FileStatResult, FileWriteErrorKind, HubFrame, NodeFrame, WriteAuthority, FILE_WRITE_FEATURE};
use pill_proto::{Actor, IdGen, MemberId, NodeId, ThreadId};
use serde_json::json;

const T0: i64 = 1_900_000_000_000;
const KEY: &str = "the-key-this-node-was-given";
const OLD_KEY: &str = "the-key-the-old-box-was-given";
const ANNEX_KEY: &str = "the-key-the-annex-was-given";

struct World {
    _scratch: Scratch,
    hub: Hub,
    owner: MemberId,
    thread: ThreadId,
    other_thread: ThreadId,
    node: StandIn,
    node_id: NodeId,
    member: Client,
    suite_place: String,
}

async fn world(name: &str) -> World {
    let scratch = Scratch::new(name);
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(T0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner.to_string(), "key": hub.keys.local_key() }));
    let node_id: NodeId = IdGen::new().id(1);
    let old_id: NodeId = IdGen::new().id(2);
    let annex_id: NodeId = IdGen::new().id(3);
    member.done("node.pair", json!({ "id": node_id, "name": "the suite", "public_key": pill_hub::keys::digest(KEY) }));
    member.done("node.pair", json!({ "id": old_id, "name": "the old box", "public_key": pill_hub::keys::digest(OLD_KEY) }));
    member.done("node.pair", json!({ "id": annex_id, "name": "the annex", "public_key": pill_hub::keys::digest(ANNEX_KEY) }));
    let film = member.created("project.create", json!({ "name": "Film" }));
    member.done("project.set_sent", json!({ "project": film, "sent": { "folders": ["/srv/shared-reference"] } }));
    // The thread runs at the suite's place: the machine it saves on.
    let places = member.get("rows", json!({ "kind": "place" }));
    let suite = places.as_array().unwrap().iter().find(|place| place["row"]["node"].as_str() == Some(node_id.as_str())).expect("the suite's place")["row"]["id"].clone();
    let thread = member.created("thread.create", json!({ "project": film, "title": "Cut the trailer", "paths": ["/srv/footage"], "folder": "/srv/footage/trailer", "place": suite }));
    let other_thread = member.created("thread.create", json!({ "project": film, "title": "Grade the trailer" }));
    let address = format!("ws://{}", hub.node_address());
    let node = match StandIn::hello_full(&address, node_id.as_str(), KEY, None, false, &["durable_steer", FILE_WRITE_FEATURE]).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    };
    // A node from before saving files: never asked to save one.
    let old = match StandIn::hello_full(&address, old_id.as_str(), OLD_KEY, None, false, &["durable_steer"]).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    };
    std::mem::forget(old);
    // Another machine that saves files: never the agent's.
    let annex = match StandIn::hello_full(&address, annex_id.as_str(), ANNEX_KEY, None, false, &["durable_steer", FILE_WRITE_FEATURE]).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    };
    // It answers a session's end at once (it holds none of the caller's
    // saves), so a release never waits out its time on it.
    let mut annex = annex;
    tokio::spawn(async move {
        while let Ok(frame) = annex.next(Duration::from_secs(3600)).await {
            if let HubFrame::FileAbortStages(order) = frame {
                annex.send(&NodeFrame::FileStagesAborted(FileStagesAborted { id: order.id, aborted: 0, error: None })).await;
            }
        }
    });
    for node in [&node_id, &old_id, &annex_id] {
        said_connected(&hub, node).await;
    }
    World { _scratch: scratch, hub, owner, thread: ThreadId::parse(&thread).unwrap(), other_thread: ThreadId::parse(&other_thread).unwrap(), node, node_id, member, suite_place: suite.as_str().unwrap().to_owned() }
}

fn stat_of(frame: &HubFrame) -> Option<pill_proto::wire::FileStatOrder> {
    if let HubFrame::FileStat(order) = frame { Some(order.clone()) } else { None }
}

fn stage_of(frame: &HubFrame) -> Option<pill_proto::wire::FileStageOrder> {
    if let HubFrame::FileStage(order) = frame { Some(order.clone()) } else { None }
}

fn commit_of(frame: &HubFrame) -> Option<pill_proto::wire::FileCommitOrder> {
    if let HubFrame::FileCommit(order) = frame { Some(order.clone()) } else { None }
}

/// The node's answer to a stat: the file there, resolved, writable or not,
/// last written under `epoch`.
async fn answer_stat(node: &mut StandIn, resolved: &str, writable: bool, epoch: u64) -> pill_proto::wire::FileStatOrder {
    let order = node.until("a stat", stat_of).await;
    let version = FileVersion { sha256: "e".repeat(64), size: 10, mtime_ns: 1, exists: true };
    node.send(&NodeFrame::FileStatResult(FileStatResult { id: order.id.clone(), reply: Some(FileStatReply { path: resolved.into(), version, writable, media_type: None, lease_epoch: Some(epoch) }), error: None })).await;
    order
}

fn member(world: &World) -> Actor {
    Actor::Member { member: world.owner.clone() }
}

fn args(node: Option<&str>, path: &str) -> FileStatArgs {
    FileStatArgs { node: node.map(str::to_owned), path: path.into(), ..FileStatArgs::default() }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn leases_are_minted_by_the_hub_and_are_the_only_epoch_a_node_is_told() {
    let mut world = world("file-write-lease").await;
    let files = world.hub.nodes.files();
    let writes = files.writes();
    let (record, way) = (&world.hub.record, Some(world.hub.way.as_ref()));
    let me = member(&world);

    // The node says the file was last written under lease 41: the hub's
    // first is past it, and each next one past the last.
    let (lease, order) = tokio::join!(writes.acquire_lease(record, way, &me, args(Some("the suite"), "/srv/a.xlsx")), answer_stat(&mut world.node, "/srv/A.xlsx", true, 41));
    let lease = lease.expect("a lease");
    assert_eq!((order.authority, order.args.path.as_str()), (WriteAuthority::Member, "/srv/a.xlsx"));
    assert_eq!((lease.epoch(), lease.path(), lease.node()), (42, "/srv/A.xlsx", &world.node_id), "keyed by the path as the machine resolved it");
    assert_eq!(lease.actor(), format!("member:{}", world.owner));
    let (again, _) = tokio::join!(writes.acquire_lease(record, way, &me, args(Some("the suite"), "/srv/a.xlsx")), answer_stat(&mut world.node, "/srv/A.xlsx", true, 41));
    let again = again.unwrap();
    assert_eq!(again.epoch(), 43, "a newer lease for every editor");

    // A save of 2.5 MiB goes in chunks of at most 1 MiB, its hash checked
    // with the last; every chunk names the hub's caller.
    let body: Vec<u8> = (0..(5 << 19)).map(|n| (n % 251) as u8).collect();
    let node = &mut world.node;
    let answering = async {
        let mut seen = Vec::new();
        let mut received = 0u64;
        loop {
            let order = node.until("a chunk", stage_of).await;
            let bytes = pill_hub::pictures::base64_decode(&order.args.base64).unwrap();
            assert!(bytes.len() as u64 <= pill_proto::node_files::STAGE_CHUNK_MOST);
            assert_eq!(order.args.offset, received);
            received += bytes.len() as u64;
            let last = order.args.last;
            seen.push(order.clone());
            node.send(&NodeFrame::FileStageResult(FileStageResult { id: order.id.clone(), reply: Some(FileStageReply { token: "a".repeat(32), received, sha256: order.args.sha256.clone() }), error: None })).await;
            if last {
                return seen;
            }
        }
    };
    let (staged, chunks) = tokio::join!(writes.stage_bytes(&again, &body), answering);
    let staged = staged.unwrap();
    assert_eq!((chunks.len(), staged.received), (3, body.len() as u64));
    assert!(chunks[0].args.token.is_none() && chunks[1..].iter().all(|c| c.args.token.as_deref() == Some(&"a".repeat(32)[..])));
    assert!(chunks.iter().all(|c| c.actor == format!("member:{}", world.owner) && c.authority == WriteAuthority::Member && c.args.path == "/srv/A.xlsx"));
    use sha2::Digest as _;
    let sha: String = sha2::Sha256::digest(&body).iter().map(|b| format!("{b:02x}")).collect();
    assert_eq!(chunks[2].args.sha256.as_deref(), Some(sha.as_str()));

    // The commit is fenced by the lease the hub minted: in the order, and
    // in its arguments too.
    let node = &mut world.node;
    let answering = async {
        let order = node.until("the commit", commit_of).await;
        node.send(&NodeFrame::FileCommitResult(FileCommitResult { id: order.id.clone(), outcome: Some(FileCommitOutcome::StaleLease { current_epoch: 50 }), error: None })).await;
        order
    };
    let (outcome, order) = tokio::join!(writes.commit(record, way, &again, &staged.token, None, Some("q3 numbers".into()), false), answering);
    assert_eq!(outcome.unwrap(), FileCommitOutcome::StaleLease { current_epoch: 50 });
    assert_eq!((order.lease_epoch, order.args.lease_epoch, order.actor.as_str()), (43, 43, format!("member:{}", world.owner).as_str()));
    assert_eq!(order.args.note.as_deref(), Some("q3 numbers"));

    // Once a node says a newer lease wrote it, the next is past that.
    let (newest, _) = tokio::join!(writes.acquire_lease(record, way, &me, args(Some("the suite"), "/srv/a.xlsx")), answer_stat(&mut world.node, "/srv/A.xlsx", true, 50));
    assert_eq!(newest.unwrap().epoch(), 51);

    // A file its caller may not write gets no lease.
    let (refused, _) = tokio::join!(writes.acquire_lease(record, way, &me, args(Some("the suite"), "/srv/locked.xlsx")), answer_stat(&mut world.node, "/srv/locked.xlsx", false, 0));
    assert_eq!(refused.unwrap_err().kind, FileWriteErrorKind::Refused);

    // A session's saves dropped when it ends, on every machine that saves.
    let node = &mut world.node;
    let answering = async {
        let order = node.until("the abort", |frame| if let HubFrame::FileAbortStages(order) = frame { Some(order.clone()) } else { None }).await;
        node.send(&NodeFrame::FileStagesAborted(FileStagesAborted { id: order.id.clone(), aborted: 2, error: None })).await;
        order
    };
    let (dropped, order) = tokio::join!(writes.release_session_stages(&me, None), answering);
    assert_eq!((dropped, order.actor, order.token), (2, format!("member:{}", world.owner), None));

    // An editor's session saves under a key of its own, and its end drops its saves alone.
    let (tab, _) = tokio::join!(writes.acquire_session_lease(record, way, &me, Some("tab-1"), args(Some("the suite"), "/srv/a.xlsx")), answer_stat(&mut world.node, "/srv/A.xlsx", true, 50));
    let tab = tab.unwrap();
    assert_eq!((tab.actor(), tab.ttl()), (format!("member:{}#tab-1", world.owner).as_str(), pill_hub::file_write::LEASE_TTL));
    let node = &mut world.node;
    let answering = async {
        let order = node.until("the abort", |frame| if let HubFrame::FileAbortStages(order) = frame { Some(order.clone()) } else { None }).await;
        node.send(&NodeFrame::FileStagesAborted(FileStagesAborted { id: order.id.clone(), aborted: 1, error: None })).await;
        order
    };
    let (dropped, order) = tokio::join!(writes.release_session_stages(&me, Some("tab-1")), answering);
    assert_eq!((dropped, order.actor), (1, format!("member:{}#tab-1", world.owner)));
}

/// P2-3: a save given up part way (a chunk fails) is dropped alone on its
/// machine, by its token: the same caller's other saves go on.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_save_given_up_part_way_is_dropped_alone() {
    let mut world = world("file-write-abort-one").await;
    let files = world.hub.nodes.files();
    let writes = files.writes();
    let (record, way) = (&world.hub.record, Some(world.hub.way.as_ref()));
    let me = member(&world);
    let (lease, _) = tokio::join!(writes.acquire_lease(record, way, &me, args(Some("the suite"), "/srv/big.bin")), answer_stat(&mut world.node, "/srv/big.bin", true, 0));
    let lease = lease.unwrap();
    let body = vec![1u8; 3 << 19];
    let token = "b".repeat(32);
    let node = &mut world.node;
    let answering = async {
        let first = node.until("a chunk", stage_of).await;
        node.send(&NodeFrame::FileStageResult(FileStageResult { id: first.id.clone(), reply: Some(FileStageReply { token: token.clone(), received: 1 << 20, sha256: None }), error: None })).await;
        let second = node.until("a chunk", stage_of).await;
        let failure = pill_proto::wire::FileWriteFailure { kind: FileWriteErrorKind::Io, message: "the disk is full".into(), ..Default::default() };
        node.send(&NodeFrame::FileStageResult(FileStageResult { id: second.id.clone(), reply: None, error: Some(failure) })).await;
        let order = node.until("the abort", |frame| if let HubFrame::FileAbortStages(order) = frame { Some(order.clone()) } else { None }).await;
        node.send(&NodeFrame::FileStagesAborted(FileStagesAborted { id: order.id.clone(), aborted: 1, error: None })).await;
        order
    };
    let (staged, order) = tokio::join!(writes.stage_bytes(&lease, &body), answering);
    assert_eq!(staged.unwrap_err().kind, FileWriteErrorKind::Io);
    assert_eq!((order.actor, order.token), (format!("member:{}", world.owner), Some(token.clone())), "that save alone");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_agent_writes_only_its_tasks_folders_and_no_one_writes_hooks_or_keys() {
    let mut world = world("file-write-authority").await;
    let files = world.hub.nodes.files();
    let writes = files.writes();
    let (record, way) = (&world.hub.record, Some(world.hub.way.as_ref()));
    let agent = Actor::Thread { thread: world.thread.clone() };

    // A path not absolute is in the folder the thread works in; it may
    // write there and in its task's paths, never the project's shared
    // folders it may only read.
    let (lease, order) = tokio::join!(writes.acquire_lease(record, way, &agent, args(Some("the suite"), "cut 2.mov")), answer_stat(&mut world.node, "/srv/footage/trailer/cut 2.mov", true, 0));
    let lease = lease.expect("a lease");
    assert_eq!(order.args.path, "/srv/footage/trailer/cut 2.mov");
    let WriteAuthority::Scoped { roots, thread } = order.authority else { panic!("an agent's save is scoped: {:?}", order.authority) };
    assert_eq!(thread.as_ref(), Some(&world.thread));
    // The folder the member gave it; never its task's paths, which it reads.
    assert_eq!(roots, vec!["/srv/footage/trailer".to_owned()]);
    assert_eq!((lease.epoch(), lease.actor(), lease.ttl()), (1, format!("thread:{}", world.thread).as_str(), pill_hub::file_write::AGENT_LEASE_TTL));

    // Refused here, before any machine is asked.
    for (actor, node, path) in [
        (&agent, Some("the suite"), "~/.zshrc"),
        (&agent, Some("the suite"), "/srv/footage/.git/hooks/pre-commit"),
        (&agent, Some("the suite"), "~/Library/LaunchAgents/dev.x.plist"),
        (&agent, Some("the suite"), "~/.ssh/authorized_keys"),
        (&agent, Some("the suite"), "../escape.txt"),
        // P2-1: never on another machine than the one it runs on.
        (&agent, Some("the annex"), "/srv/footage/trailer/cut 3.mov"),
        (&agent, Some("hub"), "/srv/footage/trailer/cut 3.mov"),
        (&member(&world), Some("the suite"), "/Users/ana/.bash_profile"),
        (&member(&world), Some("hub"), "/srv/a.txt"),
        (&member(&world), Some("the old box"), "/srv/a.txt"),
        (&Actor::Hub, Some("the suite"), "/srv/a.txt"),
    ] {
        let began = std::time::Instant::now();
        let refused = writes.acquire_lease(record, way, actor, args(node, path)).await.expect_err(path);
        assert_eq!(refused.kind, FileWriteErrorKind::Refused, "{path}: {refused:?}");
        assert!(began.elapsed() < Duration::from_secs(5), "{path}: told at once");
    }
    // P1-R1: an agent with no place and no machine of its own never binds
    // itself to one by naming a place.
    let unbound = Actor::Thread { thread: world.other_thread.clone() };
    let placed = FileStatArgs { place: Some(world.suite_place.parse().unwrap()), path: "/srv/footage/trailer/x.mov".into(), ..FileStatArgs::default() };
    let refused = writes.acquire_lease(record, way, &unbound, placed).await.unwrap_err();
    assert_eq!(refused.kind, FileWriteErrorKind::Refused, "{refused:?}");
    assert!(refused.message.contains("runs on no machine"), "{refused:?}");
    // An agent names another thread's folder: refused.
    let theirs = FileStatArgs { node: Some("the suite".into()), thread: Some(world.other_thread.clone()), path: "notes.md".into(), ..FileStatArgs::default() };
    assert_eq!(writes.acquire_lease(record, way, &agent, theirs).await.unwrap_err().kind, FileWriteErrorKind::Refused);
    let asked = tokio::time::timeout(Duration::from_millis(300), world.node.until("nothing asked", |frame| stat_of(frame).map(|_| ()))).await;
    assert!(asked.is_err(), "no machine is asked about a save refused");

    // P2-2: who may write is looked at again before a commit: the thread
    // archived since its lease was minted commits nothing, and its
    // machine is never asked.
    world.member.done("thread.archive", json!({ "thread": world.thread }));
    let refused = writes.commit(record, way, &lease, &"a".repeat(32), None, None, false).await.unwrap_err();
    assert_eq!(refused.kind, FileWriteErrorKind::Refused, "{refused:?}");
    let asked = tokio::time::timeout(Duration::from_millis(300), world.node.until("nothing asked", |frame| commit_of(frame).map(|_| ()))).await;
    assert!(asked.is_err(), "no commit is sent once its thread may no longer write");
}

/// N3.3: an agent's save on the machine it is bound to, when that machine
/// is away or no longer paired, is refused in fixed words that name no
/// machine: never the list of those connected.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_agents_save_on_a_machine_away_or_unpaired_names_no_machine() {
    let mut world = world("file-write-away").await;
    let attic: NodeId = IdGen::new().id(4);
    world.member.done("node.pair", json!({ "id": attic, "name": "the attic", "public_key": pill_hub::keys::digest("the-key-the-attic-was-given") }));
    let places = world.member.get("rows", json!({ "kind": "place" }));
    let attic_place = places.as_array().unwrap().iter().find(|place| place["row"]["node"].as_str() == Some(attic.as_str())).expect("the attic's place")["row"]["id"].clone();
    let project = world.member.created("project.create", json!({ "name": "Attic" }));
    let thread = world.member.created("thread.create", json!({ "project": project, "title": "Sort the attic", "folder": "/srv/attic", "place": attic_place }));
    let agent = Actor::Thread { thread: ThreadId::parse(&thread).unwrap() };
    let files = world.hub.nodes.files();
    let writes = files.writes();
    let (record, way) = (&world.hub.record, Some(world.hub.way.as_ref()));
    let names = ["the suite", "the old box", "the annex", "the attic", "hub"];
    let away = writes.acquire_lease(record, way, &agent, args(None, "/srv/attic/list.txt")).await.expect_err("away");
    assert_eq!(away.message, "that machine is away", "{away:?}");
    world.member.done("node.revoke", json!({ "node": attic }));
    let gone = writes.acquire_lease(record, way, &agent, args(None, "/srv/attic/list.txt")).await.expect_err("unpaired");
    assert_eq!(gone.message, "that machine isn't paired any more", "{gone:?}");
    for said in [&away.message, &gone.message] {
        assert!(names.iter().all(|name| !said.contains(name)), "{said}");
    }
    // The member is still told which machines are connected.
    let member = writes.acquire_lease(record, way, &Actor::Member { member: world.owner.clone() }, args(Some("the attic"), "/srv/attic/list.txt")).await.expect_err("revoked");
    assert!(member.message.contains("the suite"), "{member:?}");
    let asked = tokio::time::timeout(Duration::from_millis(300), world.node.until("nothing asked", |frame| stat_of(frame).map(|_| ()))).await;
    assert!(asked.is_err(), "no machine is asked");
}
