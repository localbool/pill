//! Sealed compartments' walls on files, held as they change
//! (TEAR-W9-FU1, `itm_01MA7HFVY7VXDMXFNEE9HN3G3B`):
//!
//! - What a listing of a `threads` folder may reach is worked out again as
//!   soon as the record moves: a compartment sealed a moment after a
//!   listing is never named to the machine on the next one (no scope kept
//!   from before it is served).
//! - A read in pieces is held to the walls before every piece: sight of a
//!   thread's own folder lost between two pieces (its compartment sealed,
//!   the thread moved behind a wall) refuses the next piece before the
//!   machine is asked for it, in the words of one never there. For a read
//!   by lines of a node from before agent reads (a range, a tail), and for
//!   a whole file a thread names to send (`thread_file`).
//! - What a warm find (`files.find`) and a look at recent files
//!   (`files.recent`) give back is held to what the caller sees once the
//!   machine has answered: a compartment sealed while it searched leaves
//!   its thread's hits and files out.
//!
//! Run with `cargo test -p pill-hub --test files files_walls_revocation::`.

use crate::common;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::wire::{FileKind, FilePiece, FilesFound, FolderEntry, FolderPage, HubFrame, NodeFrame, RecentFilesPage};
use pill_proto::*;
use serde_json::json;

const T0: i64 = 1_900_000_000_000;
const MACHINE: &str = "the edit suite";

struct World {
    _scratch: Scratch,
    _data: PathBuf,
    hub: Hub,
    member: Client,
    client_b: String,
    /// The compartment `client_b` is in, open until a test seals it.
    wall: String,
    worker: ThreadId,
    /// A thread of work in `client_b`, the worker sees until it is sealed.
    other: ThreadId,
    /// A second thread of work beside the worker's, in the open project.
    beside: ThreadId,
    node: StandIn,
}

/// An open project with two threads of work, a project in a compartment
/// not yet sealed with one, and a machine that answers as a node from
/// before agent reads (a read by lines is cut at the hub from its pieces).
async fn world(name: &str) -> World {
    world_saying(name, &["durable_steer"]).await
}

/// [`world`], its machine saying `features` in its hello.
async fn world_saying(name: &str, features: &[&str]) -> World {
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
    let key = "the-key-this-node-was-given";
    member.done("node.pair", json!({ "id": node_id, "name": MACHINE, "public_key": pill_hub::keys::digest(key) }));
    let open = member.created("project.create", json!({ "name": "Open" }));
    let client_b = member.created("project.create", json!({ "name": "Client B" }));
    let wall = member.created("compartment.create", json!({ "name": "B", "sealed": false }));
    member.done("project.set_compartment", json!({ "project": client_b, "compartment": wall }));
    let worker = ThreadId::parse(&member.created("thread.create", json!({ "project": open, "title": "Open work" }))).unwrap();
    let beside = ThreadId::parse(&member.created("thread.create", json!({ "project": open, "title": "More open work" }))).unwrap();
    let other = ThreadId::parse(&member.created("thread.create", json!({ "project": client_b, "title": "Client B work" }))).unwrap();
    let node = match StandIn::hello_full(&format!("ws://{}", hub.node_address()), node_id.as_str(), key, None, false, features).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    };
    // Its line is in before its welcome is done (`Nodes::welcome` puts it
    // in the outbox, then reads the record, then notes what it says): a
    // read sent in between is refused as one from a machine that never
    // said `files_v2`, the machine never asked. So waited for until the hub
    // says it connected, every feature it said noted under the same lock.
    said_connected(&hub, &node_id).await;
    assert!(features.iter().all(|feature| hub.nodes.says(&node_id, feature)), "{MACHINE} was welcomed without all of {features:?}");
    World { _scratch: scratch, _data: data, hub, member, client_b, wall, worker, other, beside, node }
}

/// A read raced against the machine's side of it: a read that ends in a
/// refusal before the machine's side is done (refused before the machine
/// was ever asked) fails here with what it said, never 30 seconds later
/// as the machine's side waiting for an order that will not come. For a
/// read whose refusal is never expected.
async fn machine_answers<T>(read: impl std::future::Future<Output = Result<serde_json::Value, String>>, machine: impl std::future::Future<Output = T>) -> (serde_json::Value, T) {
    tokio::pin!(read, machine);
    tokio::select! {
        biased;
        side = &mut machine => (read.await.unwrap_or_else(|why| panic!("the read was refused: {why}")), side),
        answer = &mut read => {
            let answer = answer.unwrap_or_else(|why| panic!("the read was refused before the machine answered it: {why}"));
            (answer, machine.await)
        }
    }
}

fn listing_of(frame: &HubFrame) -> Option<pill_proto::wire::ListFolder> {
    if let HubFrame::ListFolder(order) = frame { Some(order.clone()) } else { None }
}

fn read_of(frame: &HubFrame) -> Option<pill_proto::wire::ReadFile> {
    if let HubFrame::ReadFile(order) = frame { Some(order.clone()) } else { None }
}

/// That no order to list or read reached the machine since.
async fn nothing_asked(node: &mut StandIn, what: &str) {
    let asked = tokio::time::timeout(Duration::from_millis(600), node.until("no order", |frame| (listing_of(frame).is_some() || read_of(frame).is_some()).then_some(()))).await;
    assert!(asked.is_err(), "{what}: the machine is never asked");
}

/// A piece of a file the machine answers an order with: `text` at the
/// order's offset, of a file `size` long.
fn piece(order: &pill_proto::wire::ReadFile, size: u64, text: String) -> NodeFrame {
    NodeFrame::FilePiece(FilePiece { id: order.id.clone(), path: order.path.clone(), offset: order.offset, size, length: text.len() as u64, text: Some(text), ..FilePiece::default() })
}

/// A listing of the `threads` folder names to the machine every thread
/// the caller sees; once a compartment is sealed (well within the ten
/// seconds a scope was once kept for, whatever the record took), the very
/// next listing leaves its thread out, as does what it answers.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_listing_of_threads_forgets_a_thread_sealed_a_moment_ago() {
    let mut w = world("files-walls-revocation-scope").await;
    let files = w.hub.way.files().expect("the hub reads files on nodes").clone();
    let (worker, beside, other) = (w.worker.to_string(), w.beside.to_string(), w.other.to_string());
    let actor = Actor::Thread { thread: w.worker.clone() };
    let entry = |name: &str| FolderEntry { name: name.into(), kind: FileKind::Folder, size: 0, modified: Some(1), hidden: false };
    let mut entries = vec![entry(&worker), entry(&beside), entry(&other)];
    entries.sort_by(|a, b| a.name.cmp(&b.name));

    macro_rules! list {
        () => {{
            let node = &mut w.node;
            let entries = entries.clone();
            tokio::join!(files.agent_read(&w.hub.record, Some(&w.hub.way), &actor, "files.list_on_node", json!({ "node": MACHINE, "path": "~/.pill/node/threads/" })), async {
                let order = node.until("the listing", listing_of).await;
                node.send(&NodeFrame::FolderPage(FolderPage { id: order.id.clone(), path: "/Users/ana/.pill/node/threads".into(), entries, ..FolderPage::default() })).await;
                order
            })
        }};
    }
    let names = |answer: &serde_json::Value| -> Vec<String> { answer["page"]["entries"].as_array().unwrap().iter().map(|e| e["name"].as_str().unwrap().to_owned()).collect() };

    let (answer, order) = list!();
    let allowed = order.allowed_threads.expect("threads named to the machine");
    assert!(allowed.contains(&worker) && allowed.contains(&beside) && allowed.contains(&other), "an open compartment's thread is seen: {allowed:?}");
    assert!(names(&answer.unwrap()).contains(&other));

    w.member.done("compartment.update", json!({ "compartment": w.wall, "sealed": true }));
    let (answer, order) = list!();
    let allowed = order.allowed_threads.expect("threads named to the machine");
    assert!(allowed.contains(&worker) && allowed.contains(&beside), "{allowed:?}");
    assert!(!allowed.contains(&other), "sealed a moment ago: never named to the machine again: {allowed:?}");
    let names = names(&answer.unwrap());
    assert!(!names.contains(&other), "nor in what it answered: {names:?}");
    assert!(names.contains(&beside), "{names:?}");
}

/// A read by lines, cut at the hub from a node's pieces: its first piece
/// held to the walls as they were, the compartment of the thread whose
/// folder it reads sealed before the next, which is then refused, the
/// machine never asked for it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_read_by_lines_is_refused_its_next_piece_once_sealed_mid_read() {
    let mut w = world("files-walls-revocation-lines").await;
    let files = w.hub.way.files().expect("the hub reads files on nodes").clone();
    let (worker, other) = (w.worker.to_string(), w.other.to_string());
    let actor = Actor::Thread { thread: w.worker.clone() };
    let path = format!("~/.pill/node/threads/{other}/log.txt");
    let (member, wall, node) = (&mut w.member, w.wall.clone(), &mut w.node);
    // Lines 1 to 100,000 of a 1 MiB file whose first piece holds none of
    // them whole: read on, a piece at a time.
    let (answer, ()) = tokio::join!(
        files.agent_read(&w.hub.record, Some(&w.hub.way), &actor, "files.read_from_node", json!({ "node": MACHINE, "path": path, "start_line": 1, "end_line": 100_000 })),
        async {
            let first = node.until("the first piece", read_of).await;
            assert_eq!(first.offset, 0);
            let allowed = first.allowed_threads.clone().expect("threads named to the machine");
            assert!(allowed.contains(&other) && allowed.contains(&worker), "{allowed:?}");
            member.done("compartment.update", json!({ "compartment": wall, "sealed": true }));
            node.send(&piece(&first, 1 << 20, "x".repeat(1000))).await;
            nothing_asked(node, "the next piece, once sealed").await;
        }
    );
    let refused = answer.expect_err("the next piece is refused");
    assert!(refused.ends_with(": No such file or directory"), "in the words of one never there: {refused}");
}

/// A tail by lines, cut at the hub from a node's pieces: its second
/// piece (the file's last bytes) refused once the thread whose folder it
/// reads moved behind a sealed wall after the first, the machine never
/// asked for it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_tail_by_lines_is_refused_its_last_piece_once_moved_behind_a_wall() {
    let mut w = world("files-walls-revocation-tail").await;
    let files = w.hub.way.files().expect("the hub reads files on nodes").clone();
    let beside = w.beside.to_string();
    let actor = Actor::Thread { thread: w.worker.clone() };
    w.member.done("compartment.update", json!({ "compartment": w.wall, "sealed": true }));
    let path = format!("~/.pill/node/threads/{beside}/log.txt");
    let (member, client_b, moved, node) = (&mut w.member, w.client_b.clone(), w.beside.clone(), &mut w.node);
    let (answer, ()) = tokio::join!(
        files.agent_read(&w.hub.record, Some(&w.hub.way), &actor, "files.read_from_node", json!({ "node": MACHINE, "path": path, "tail_lines": 5 })),
        async {
            let first = node.until("the first piece", read_of).await;
            assert!(first.allowed_threads.clone().expect("threads named to the machine").contains(&beside));
            member.done("thread.move", json!({ "thread": moved, "project": client_b }));
            node.send(&piece(&first, 1 << 20, "a line\n".repeat(100))).await;
            nothing_asked(node, "the tail's piece, once moved behind the wall").await;
        }
    );
    let refused = answer.expect_err("the tail's piece is refused");
    assert!(refused.ends_with(": No such file or directory"), "in the words of one never there: {refused}");
}

/// A whole file a thread names to send (`thread_file`), read a piece at a
/// time past its small first one: the compartment of the thread whose
/// folder it reads sealed after the first piece, the next is refused, the
/// machine never asked for it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_whole_file_read_to_send_is_refused_its_next_piece_once_sealed_mid_read() {
    let mut w = world("files-walls-revocation-thread-file").await;
    let files = w.hub.way.files().expect("the hub reads files on nodes").clone();
    let other = w.other.to_string();
    let path = format!("/Users/ana/.pill/node/threads/{other}/cut.mov");
    let (member, wall, node) = (&mut w.member, w.wall.clone(), &mut w.node);
    let (answer, ()) = tokio::join!(files.thread_file(&w.hub.record, &w.worker, &path, false, 8 << 20), async {
        let first = node.until("the first piece", read_of).await;
        assert_eq!((first.offset, first.length), (0, Some(64 << 10)));
        assert!(first.allowed_threads.clone().expect("threads named to the machine").contains(&other));
        member.done("compartment.update", json!({ "compartment": wall, "sealed": true }));
        node.send(&piece(&first, 1 << 20, "y".repeat(64 << 10))).await;
        nothing_asked(node, "the next piece, once sealed").await;
    });
    let refused = answer.expect_err("the next piece is refused");
    assert!(matches!(refused, pill_hub::files::FileError::Machine(_)), "{refused:?}");
    assert!(refused.to_string().ends_with(": No such file or directory"), "in the words of one never there: {refused}");
}

/// A warm find (`files.find`, an empty query) and a look at recent files
/// (`files.recent`): the compartment of a thread the caller saw when it
/// asked is sealed while the machine searches, and what the machine then
/// answers of that thread (its hits, its folder's files) is left out; the
/// rest stays.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_find_and_recent_files_forget_a_thread_sealed_while_the_machine_searched() {
    let mut w = world_saying("files-walls-revocation-find-recent", &["durable_steer", pill_proto::wire::FILES_V2_FEATURE]).await;
    let files = w.hub.way.files().expect("the hub reads files on nodes").clone();
    let (worker, other) = (w.worker.to_string(), w.other.to_string());
    let actor = Actor::Thread { thread: w.worker.clone() };
    let (member, wall, node) = (&mut w.member, w.wall.clone(), &mut w.node);

    let finding = |frame: &HubFrame| if let HubFrame::FindFiles(order) = frame { Some(order.clone()) } else { None };
    let hit = |name: &str, thread: &str| FindHit { path: format!("/w/{name}"), name: name.into(), parent: "/w".into(), kind: HitKind::File, thread_id: Some(thread.to_owned()), score: 9000, via: HitVia::Index, ..FindHit::default() };
    let (answer, ()) = machine_answers(files.agent_read(&w.hub.record, Some(&w.hub.way), &actor, "files.find", json!({ "node": MACHINE, "query": "" })), async {
        let order = node.until("the warm find", finding).await;
        member.done("compartment.update", json!({ "compartment": wall, "sealed": true }));
        let matches: std::collections::BTreeMap<String, u64> = [(worker.clone(), 1), (other.clone(), 1)].into_iter().collect();
        node.send(&NodeFrame::FilesFound(FilesFound { id: order.id.clone(), hits: vec![hit("mine.md", &worker), hit("theirs.md", &other)], total_matched: 2, thread_matches: matches, ..FilesFound::default() })).await;
    })
    .await;
    let names: Vec<&str> = answer["hits"].as_array().unwrap().iter().filter_map(|h| h["name"].as_str()).collect();
    assert_eq!(names, vec!["mine.md"], "sealed while it searched: its hits left out: {answer}");
    assert_eq!(answer["total_matched"], 1, "{answer}");
    assert!(!answer.to_string().contains(&other), "{answer}");

    // The worker's compartment is open again for the look at recent files.
    member.done("compartment.update", json!({ "compartment": wall, "sealed": false }));
    let recent_of = |frame: &HubFrame| if let HubFrame::RecentFiles(order) = frame { Some(order.clone()) } else { None };
    let file = |name: &str, thread: &str| RecentFile { path: format!("/t/{name}"), name: name.into(), parent: "/t".into(), kind: HitKind::File, thread_id: Some(thread.to_owned()), modified: Some(T0), ..RecentFile::default() };
    let group = |id: &str| RecentThread { thread_id: id.into(), folder: format!("/t/{id}"), newest_at: Some(T0), total_entries: 1, ..RecentThread::default() };
    let (answer, ()) = machine_answers(files.agent_read(&w.hub.record, Some(&w.hub.way), &actor, "files.recent", json!({ "node": MACHINE })), async {
        let order = node.until("the recent files", recent_of).await;
        assert!(order.threads.clone().expect("the threads it sees").contains(&other), "open when it asked");
        member.done("compartment.update", json!({ "compartment": wall, "sealed": true }));
        node.send(&NodeFrame::RecentFilesPage(RecentFilesPage { id: order.id.clone(), threads: vec![group(&worker), group(&other)], files: vec![file("mine.md", &worker), file("theirs.md", &other)], ms: 1, error: None })).await;
    })
    .await;
    let ids: Vec<&str> = answer["threads"].as_array().unwrap().iter().filter_map(|t| t["thread_id"].as_str()).collect();
    assert_eq!(ids, vec![worker.as_str()], "sealed while it looked: its folder left out: {answer}");
    let names: Vec<&str> = answer["files"].as_array().unwrap().iter().filter_map(|f| f["name"].as_str()).collect();
    assert_eq!(names, vec!["mine.md"], "{answer}");
    assert!(!answer.to_string().contains(&other), "{answer}");
}
