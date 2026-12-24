//! Usage read from a harness's own transcript on the node, end to end
//! against a stand-in hub: the importer reads it, the link sends it as a
//! numbered batch under the queue's epoch, the hub acknowledges it, and the
//! node lets go of it.
//!
//! The batch the node sends is held to `fixtures/usage_frame.json`, the
//! contract the hub's own test reads (`pill-hub` `usage` tests), so the
//! frame the importer makes is the frame the hub is tested with.

mod common;

use std::path::Path;
use std::time::Duration;

use common::*;
use pill_proto::wire::{HarnessSettings, HubFrame, SessionShape, Settings, SourceFormat, SourceOrder, UsageFrame};
use serde_json::{Value, json};

const SOON: Duration = Duration::from_secs(60);

/// The fixture's epoch: each node makes its own.
pub const FIXTURE_EPOCH: &str = "fixture-epoch";

fn claude_line(id: &str, output: u64, at: &str) -> Value {
    json!({
        "type": "assistant", "timestamp": at, "sessionId": "s1", "cwd": "/w/pill",
        "message": { "id": id, "model": "claude-opus-5-5", "usage": {
            "input_tokens": 10, "output_tokens": output, "cache_read_input_tokens": 100, "cache_creation_input_tokens": 20,
            "cache_creation": { "ephemeral_5m_input_tokens": 5, "ephemeral_1h_input_tokens": 15 } } }
    })
}

/// Claude Code's way of keeping sessions, as far as the index needs it: a
/// folder for each place it worked in, one file a session.
fn shape(folder: &Path) -> SessionShape {
    serde_json::from_value(json!({
        "folder": folder,
        "files": "*/{id}.jsonl",
        "at": "/timestamp",
        "folder_at": [{ "at": "/cwd" }],
        "lines": [
            { "when": { "/type": "user" }, "entry": { "from": "person", "text": "/message/content" } }
        ]
    }))
    .unwrap()
}

/// The frame as the fixture holds it: the node's own epoch, and how far its
/// import had come, left out.
fn as_fixture(frame: &UsageFrame) -> Value {
    let mut frame = frame.clone();
    frame.epoch = FIXTURE_EPOCH.into();
    frame.progress.clear();
    serde_json::to_value(frame).unwrap()
}

fn queued(node: &NodeProcess) -> i64 {
    let db = rusqlite::Connection::open_with_flags(node.data.join("sessions.sqlite3"), rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    db.query_row("SELECT COUNT(*) FROM usage_out", [], |row| row.get(0)).unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn usage_in_a_transcript_reaches_the_hub_and_the_node_lets_go_of_it() {
    let scratch = Scratch::new("usage");
    let kept = scratch.dir.join("home/.claude/projects");
    let place = kept.join("-w-pill");
    std::fs::create_dir_all(&place).unwrap();
    // One answer in two blocks, and another: two requests.
    let lines = [
        json!({ "type": "user", "timestamp": "2026-11-20T09:59:59.000Z", "sessionId": "s1", "cwd": "/w/pill", "message": { "content": "hi" } }),
        claude_line("msg_01", 2, "2026-11-20T10:00:00.000Z"),
        claude_line("msg_01", 5, "2026-11-20T10:00:00.400Z"),
        claude_line("msg_02", 7, "2026-11-20T10:01:00.000Z"),
    ];
    let body: String = lines.iter().map(|line| format!("{line}\n")).collect();
    std::fs::write(place.join("s1.jsonl"), body).unwrap();

    let hub = Hub::start().await;
    hub.takes_usage(true);
    let mut node = NodeProcess::start(&scratch.dir, &hub.address(), free_port(), &[]);
    hub.hellos(1, SOON).await;
    let settings = Settings {
        id: "settings-1".into(),
        harnesses: vec![HarnessSettings { harness: "claude-code".into(), sessions: Some(shape(&kept)), ..HarnessSettings::default() }],
        ..Settings::default()
    };
    assert!(hub.order("settings-1", &HubFrame::Settings(settings)).await.ok);
    let source = kept.to_string_lossy().into_owned();
    let order = HubFrame::Source(SourceOrder { id: "source-1".into(), folder: source.clone(), format: SourceFormat::Harness { harness: "claude-code".into() }, remove: false, again: None });
    assert!(hub.order("source-1", &order).await.ok);

    // The batch the importer made, sent under the queue's epoch.
    let frame = hub.wait("a batch of usage", SOON, |seen| seen.usage.iter().find(|frame| !frame.events.is_empty()).cloned()).await;
    assert!(!frame.epoch.is_empty(), "a batch says its queue's epoch");
    let fixture: Value = serde_json::from_str(include_str!("fixtures/usage_frame.json")).unwrap();
    assert_eq!(as_fixture(&frame), fixture, "the batch is the one the hub's test reads");

    // Acknowledged in that epoch: the node lets go of it.
    let start = std::time::Instant::now();
    while queued(&node) != 0 {
        assert!(start.elapsed() < SOON, "the node still holds what the hub acknowledged:\n{}", node.log_tail());
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert_eq!(hub.seen(|seen| seen.usage_held.clone()), (frame.epoch.clone(), frame.upto));

    // Started again: the hub's welcome says what it holds, and nothing is
    // sent twice.
    node.stop();
    let sent = hub.seen(|seen| seen.usage.iter().filter(|frame| !frame.events.is_empty()).count());
    node.start_again(&[]);
    hub.hellos(2, SOON).await;
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(hub.seen(|seen| seen.usage.iter().filter(|frame| !frame.events.is_empty()).count()), sent);
    node.stop();
}
