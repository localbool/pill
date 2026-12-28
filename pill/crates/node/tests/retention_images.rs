//! The pictures the engine stored for a thread's chats go from the disk with
//! a retention purge and with the thread's removal, through a real engine
//! and its own uploads folder: under the names they are stored under now and
//! the ones tool pictures had before. Another thread's stay, the very same
//! bytes included, and so does a member's upload. What a slot still at work
//! holds back goes by itself as the slot's drain ends.

mod common;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use common::free_port;
use pill_node::engine::{self, Engine, Options};
use pill_node::handoff::{DrainEnd, end_drain};
use pill_node::node::{Config, Ephemeral, Node, Shared};
use pill_node::retention::{NodeHost, Purge, keep_threads_pictures, purge_sessions, purge_thread_sessions, remove_thread};
use pill_node::sessions::Sessions;
use pill_node::store::{HarnessSlotState, Store, ThreadRow};
use pill_proto::integrations_exec::IntegrationResult;
use pill_proto::wire::{AskBefore, Settings};
use pill_proto::{IdGen, ThreadId};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use zeron_engine::Uploads;
use zeron_engine::uploads::{chat_image_tag, shown_image_id, tool_image_id};

/// A PNG of one pixel.
const PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

fn decoded(data: &str) -> Vec<u8> {
    base64::engine::general_purpose::STANDARD.decode(data).unwrap()
}

fn thread(node: &Node, ids: &mut IdGen, data: &Path) -> ThreadRow {
    let thread: ThreadId = ids.id(1);
    let row = ThreadRow {
        folder: data.join("threads").join(thread.as_str()).to_string_lossy().into_owned(),
        thread,
        chat: uuid::Uuid::new_v4().to_string(),
        title: "A thread".into(),
        harness: "mock".into(),
        model: None,
        parent: None,
        token: None,
        merge: "{}".into(),
        quiet_after_ms: None,
        created_at: 1,
        ask_before: AskBefore::Nothing,
        effort: None,
        run_auth: None,
    };
    node.store().add_thread(&row).unwrap();
    row
}

/// The same picture stored for `chat` each way one is: a tool result's, one
/// shown, one generated, and a tool result's as it was named before.
fn pictures(uploads: &Uploads, chat: &str, made: &Path) -> Vec<PathBuf> {
    let png = decoded(PNG);
    let source = made.join("made.png");
    std::fs::write(&source, &png).unwrap();
    let before = format!("tool-{}-{:x}", chat_image_tag(chat), Sha256::digest(&png));
    let mut paths: Vec<PathBuf> = [tool_image_id(chat, &png), shown_image_id(chat, &format!("img:{}", uuid::Uuid::new_v4())), before]
        .iter()
        .map(|id| uploads.store_shown_image(id, "1.png", &png).unwrap().path.into())
        .collect();
    paths.push(uploads.import_chat_generated_image(chat, &source, made, "a key").unwrap().path.into());
    let old = paths[2].file_name().unwrap().to_str().unwrap();
    assert!(old.starts_with(&chat_image_tag(chat)[1..]), "cut as it was stored: {old}");
    paths
}

fn readable(uploads: &Uploads, paths: &[PathBuf]) {
    for path in paths {
        let chunk = uploads.read_chunk(path.to_str().unwrap(), 0, &[]).unwrap();
        assert_eq!(decoded(&chunk.data), decoded(PNG), "{}", path.display());
    }
}

fn gone(paths: &[PathBuf]) {
    for path in paths {
        assert!(path.symlink_metadata().is_err(), "{} is still on disk", path.display());
    }
}

/// A thread that ran in a first chat, then in one its slot still names and
/// drains, holding work, then in a third: its row as it is now, the second
/// chat and the first.
async fn left_draining(node: &Arc<Node>, ids: &mut IdGen, data: &Path, made: &Path) -> (ThreadRow, String, String) {
    let row = thread(node, ids, data);
    let (c1, before) = (row.chat.clone(), uuid::Uuid::new_v4().to_string());
    let store = node.store();
    store.note_slot_turn(&row.thread, "fg:mock", "mock", &before, &row.folder, "f", "i", 1).unwrap();
    store.note_slot_turn(&row.thread, "fg:mock", "mock", &c1, &row.folder, "f", "i", 2).unwrap();
    works(node, &c1, made).await;
    let mut slot = store.harness_session(&row.thread, "fg:mock").unwrap().unwrap();
    slot.state = HarnessSlotState::Draining;
    store.set_harness_session(&row.thread, &slot).unwrap();
    assert!(store.set_thread_chat_at(&row.thread, &uuid::Uuid::new_v4().to_string(), 0).unwrap());
    (store.thread(&row.thread).unwrap().unwrap(), c1, before)
}

/// A turn of the stand-in in `chat`, ended with its process still there and
/// holding background work.
async fn works(node: &Arc<Node>, chat: &str, folder: &Path) {
    node.shared.set_ephemeral(chat, Ephemeral { harness: "mock".into(), system: "Work in the background.".into(), ..Ephemeral::default() });
    let run = json!({
        "kind": "run",
        "messageId": "work",
        "request": {
            "prompt": "Work in the background",
            "harness": "mock",
            "model": Value::Null,
            "reasoning": Value::Null,
            "cwd": folder.to_string_lossy(),
            "sandbox": "workspace-write",
            "autoApprove": true,
            "access": "full-access",
            "resume": Value::Null,
        },
    });
    node.engine.call(engine::CALL_COMMAND, json!({ "chatId": chat, "command": run })).await.expect("the run is queued");
    for _ in 0..600 {
        if node.engine.holds_work(chat) && !node.engine.turn_running(chat) {
            assert!(node.engine.has_process(chat));
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("the stand-in never came to hold background work");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_threads_pictures_leave_the_disk_with_its_purge_and_its_removal() {
    let root = std::env::temp_dir().join(format!("pill-node-retention-images-{}", uuid::Uuid::new_v4()));
    let (data, home, made) = (root.join("data"), root.join("home"), root.join("made"));
    for dir in [&data, &home, &made] {
        std::fs::create_dir_all(dir).unwrap();
    }
    let made = made.canonicalize().unwrap();
    // SAFETY: this test binary runs this one test, before anything reads them.
    unsafe {
        std::env::set_var("HOME", &home);
        std::env::set_var(pill_node::harness_tools::REAL_HOME, &home);
        // The stand-in's process stays after its turn, holding work.
        std::env::set_var("ZERON_MOCK_BACKGROUND", "1");
    }
    let port = free_port();
    let config = Config {
        data: data.clone(),
        hub: "ws://127.0.0.1:9".into(),
        key: "a-key".into(),
        node: None,
        engine_port: Some(port),
        engine_feed: "http://127.0.0.1:9".into(),
        heartbeat_ms: 15_000,
        key_file: None,
        stop_grace: Duration::from_secs(1),
        run_taken: Duration::from_secs(5),
        join: None,
    };
    let store = Store::open(&data.join("node.sqlite3")).unwrap();
    let shared = Arc::new(Shared::open(config, store, Settings::default()).unwrap());
    let options = Options { data_dir: data.join("engine"), port: Some(port), feed: "http://127.0.0.1:9".into(), forget: Vec::new() };
    let engine = Engine::start(options, shared.clone(), shared.clone()).await.unwrap();
    let node = Arc::new(Node::new(shared, engine, Sessions::open(&data).unwrap()));
    let host = NodeHost(node.clone());
    keep_threads_pictures(&node);
    // The engine's own uploads folder, beside its journals. What the purges
    // below take from it, they take through the engine.
    let uploads = Uploads::from_root(&node.engine.journals_dir().parent().unwrap().join("uploads"));

    let mut ids = IdGen::new();
    let (purged, removed, other) = (thread(&node, &mut ids, &data), thread(&node, &mut ids, &data), thread(&node, &mut ids, &data));
    let of_purged = pictures(&uploads, &purged.chat, &made);
    let of_removed = pictures(&uploads, &removed.chat, &made);
    let of_other = pictures(&uploads, &other.chat, &made);
    let upload = uploads.dir().join("2fbd2b3b-image.png");
    std::fs::write(&upload, decoded(PNG)).unwrap();
    readable(&uploads, &of_purged);

    assert_eq!(purge_sessions(&host, &purged.thread, &purged), Purge::Done);
    gone(&of_purged);
    assert!(node.store().thread(&purged.thread).unwrap().is_some(), "the thread itself stays");
    readable(&uploads, &of_removed);
    readable(&uploads, &of_other);

    let swept = remove_thread(&host, &removed.thread, Some(&removed), true);
    assert_eq!((swept.images, swept.errors), (4, 0));
    assert_eq!(swept.bytes, 4 * decoded(PNG).len() as u64);
    gone(&of_removed);
    readable(&uploads, &of_other);
    readable(&uploads, std::slice::from_ref(&upload));

    let again = node.engine.purge_chats_images(&[&purged.chat, &removed.chat]);
    assert!(again.len() == 2 && again.values().all(|purged| *purged == Default::default()), "again: nothing left, nothing fails: {again:?}");

    // A thread goes on in another chat, the one before left draining with its
    // process at work, and one it had left before that.
    let (drains, c1, before) = left_draining(&node, &mut ids, &data, &made).await;
    let store = node.store();
    let (of_c1, of_c2, of_before) = (pictures(&uploads, &c1, &made), pictures(&uploads, &drains.chat, &made), pictures(&uploads, &before, &made));
    assert_eq!(purge_sessions(&host, &drains.thread, &drains), Purge::Done, "a draining slot never holds the thread's purge back");
    gone(&of_c2);
    gone(&of_before);
    readable(&uploads, &of_c1);
    assert_eq!(store.images_owed(None).unwrap(), [(drains.thread.clone(), c1.clone())]);
    end_drain(&node, &drains.thread, "fg:mock", &c1, "mock", &[], &[], DrainEnd::Finished).await;
    gone(&of_c1);
    assert!(store.images_owed(None).unwrap().is_empty());

    // The same purged as the hub asks for it, and the process gone with no
    // word of its drain's end: tried again by itself.
    let (drains, c1, _) = left_draining(&node, &mut ids, &data, &made).await;
    let (of_c1, of_c2) = (pictures(&uploads, &c1, &made), pictures(&uploads, &drains.chat, &made));
    let answer = purge_thread_sessions(&node, vec![drains.thread.clone()]).await;
    assert!(matches!(&answer, IntegrationResult::ThreadSessionsPurged { purged, deferred } if *purged == [drains.thread.clone()] && deferred.is_empty()), "{answer:?}");
    gone(&of_c2);
    readable(&uploads, &of_c1);
    node.engine.end_processes(&c1).await.unwrap();
    for _ in 0..900 {
        if store.images_owed(None).unwrap().is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    gone(&of_c1);
    readable(&uploads, &of_other);
    readable(&uploads, std::slice::from_ref(&upload));
    let _ = std::fs::remove_dir_all(&root);
}
