//! A sandbox's folder upload starts with a job on the node (the pack) and
//! then reads of what it wrote, piece by piece. Neither may wait on the
//! node's store: here another writer holds the node's file the whole time,
//! so an acknowledgement from the hub stalls inside the store, holding it,
//! and a job and a read sent right behind it still answer at once.
//!
//! The same holds for the sessions' own file: an acknowledgement of usage
//! that waits on it, as one does while an import of transcripts holds it,
//! never holds up the job behind it.
//!
//! Run with `cargo test -p pill-node --test sandbox_upload_contention`.

mod common;

use std::time::{Duration, Instant};

use common::*;
use pill_proto::wire::{Ack, HarnessSettings, HubFrame, JobOutKind, JobStream, ReadFile, RunJob, SessionShape, Settings, SourceFormat, SourceOrder, UsageAck};
use pill_proto::{IdGen, JobId, ThreadId};
use serde_json::json;

const SOON: Duration = Duration::from_secs(60);
const STAND_IN: &str = "mock";
/// How long the other writer holds the file: past what a job and a read
/// may take, and short of the store's own wait for the file (5 s), so the
/// acknowledgement held up behind it is written once it lets go.
const HELD: Duration = Duration::from_secs(4);
/// How soon a job and a read must answer while the file is held.
const PROMPT: Duration = Duration::from_millis(2_500);

/// Sends a job for `thread` and waits for its end: what it printed on
/// stdout, and its exit code.
async fn run(hub: &Hub, thread: &ThreadId, command: &str, limit: Duration) -> (String, Option<i32>) {
    let job: JobId = IdGen::new().id(now_ms());
    assert!(hub.send(&HubFrame::RunJob(RunJob { job: job.clone(), thread: thread.clone(), command: command.into(), isolated: false, env: Default::default(), folder: None, remote: false })));
    let wanted = job.clone();
    hub.wait("the command's end", limit, move |seen| {
        let mine: Vec<_> = seen.job_out.iter().filter(|o| o.job == wanted).collect();
        let end = mine.iter().find_map(|o| match &o.out {
            JobOutKind::Ended { exit_code, .. } => Some(*exit_code),
            JobOutKind::Failed { reason } => panic!("the command failed: {reason}"),
            _ => None,
        })?;
        let out = mine
            .iter()
            .filter_map(|o| match &o.out {
                JobOutKind::Printed { stream: JobStream::Stdout, text } => Some(text.as_str()),
                _ => None,
            })
            .collect::<String>();
        Some((out, end))
    })
    .await
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_job_and_a_read_answer_while_an_ack_waits_on_the_busy_store() {
    let scratch = Scratch::new("sandbox-upload-contention");
    let hub = Hub::start().await;
    let mut node = NodeProcess::start(&scratch.dir, &hub.address(), free_port(), &[]);
    hub.hellos(1, SOON).await;
    let thread = hub.create("Build", STAND_IN).await;
    let (out, code) = run(&hub, &thread, "printf 'packed' > upload-note.txt && echo ok", SOON).await;
    assert_eq!((out.as_str(), code), ("ok\n", Some(0)));

    // Another writer takes the node's file and holds it.
    let path = node.data.join("node.sqlite3");
    let (held_tx, held_rx) = std::sync::mpsc::channel();
    let holder = std::thread::spawn(move || {
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute_batch("BEGIN IMMEDIATE").unwrap();
        held_tx.send(Instant::now()).unwrap();
        std::thread::sleep(HELD);
        db.execute_batch("COMMIT").unwrap();
    });
    let held_at = held_rx.recv().unwrap();

    // An acknowledgement the node writes to its store, which now waits on
    // the file while holding the store.
    let acked: ThreadId = IdGen::new().id(now_ms());
    assert!(hub.send(&HubFrame::Ack(Ack { thread: acked.clone(), seq: 7 })));
    tokio::time::sleep(Duration::from_millis(300)).await;

    // The pack's job and the read of what it wrote, right behind it.
    let asked = Instant::now();
    let (out, code) = run(&hub, &thread, "echo fast", PROMPT).await;
    assert_eq!((out.as_str(), code), ("fast\n", Some(0)));
    let read = ReadFile { id: "upload-1".into(), path: "upload-note.txt".into(), within: Vec::new(), offset: 0, length: Some(1024), thread: Some(thread.clone()), unrestricted: false, allowed_threads: None, ..ReadFile::default() };
    assert!(hub.send(&HubFrame::ReadFile(read)));
    let piece = hub.wait("the piece", PROMPT, |seen| seen.file_pieces.get("upload-1").cloned()).await;
    assert_eq!(piece.error, None);
    assert_eq!(piece.text.as_deref(), Some("packed"));
    assert!(asked.elapsed() < PROMPT, "the job and the read took {:?}", asked.elapsed());
    assert!(held_at.elapsed() < HELD, "they answered only once the file was let go ({:?})", held_at.elapsed());

    // Once the file is free the acknowledgement is written.
    holder.join().unwrap();
    let path = node.data.join("node.sqlite3");
    let began = Instant::now();
    loop {
        let db = rusqlite::Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let seq: Option<i64> = db.query_row("SELECT seq FROM thread_bases WHERE thread = ?1", [acked.as_str()], |row| row.get(0)).ok();
        if seq == Some(7) {
            break;
        }
        assert!(began.elapsed() < Duration::from_secs(10), "the acknowledgement was never written: {seq:?}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    node.stop();
}

/// Claude Code's way of keeping sessions, as far as the index needs it
/// (as in `tests/usage.rs`).
fn shape(folder: &std::path::Path) -> SessionShape {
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

fn queued(node: &NodeProcess) -> i64 {
    let db = rusqlite::Connection::open_with_flags(node.data.join("sessions.sqlite3"), rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    db.query_row("SELECT COUNT(*) FROM usage_out", [], |row| row.get(0)).unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_job_answers_while_a_usage_ack_waits_on_the_busy_sessions_file() {
    let scratch = Scratch::new("usage-ack-contention");
    let kept = scratch.dir.join("home/.claude/projects");
    let place = kept.join("-w-pill");
    std::fs::create_dir_all(&place).unwrap();
    let answer = json!({
        "type": "assistant", "timestamp": "2026-11-20T10:00:00.000Z", "sessionId": "s1", "cwd": "/w/pill",
        "message": { "id": "msg_01", "model": "claude-opus-5-5", "usage": {
            "input_tokens": 10, "output_tokens": 3, "cache_read_input_tokens": 100, "cache_creation_input_tokens": 20,
            "cache_creation": { "ephemeral_5m_input_tokens": 5, "ephemeral_1h_input_tokens": 15 } } }
    });
    let asked = json!({ "type": "user", "timestamp": "2026-11-20T09:59:59.000Z", "sessionId": "s1", "cwd": "/w/pill", "message": { "content": "hi" } });
    std::fs::write(place.join("s1.jsonl"), format!("{asked}\n{answer}\n")).unwrap();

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
    let order = HubFrame::Source(SourceOrder { id: "source-1".into(), folder: kept.to_string_lossy().into_owned(), format: SourceFormat::Harness { harness: "claude-code".into() }, remove: false, again: None });
    assert!(hub.order("source-1", &order).await.ok);
    // A batch of usage sent on this link and acknowledged: an
    // acknowledgement of it is one of this queue's, which the node takes.
    let frame = hub.wait("a batch of usage", SOON, |seen| seen.usage.iter().find(|frame| !frame.events.is_empty()).cloned()).await;
    let began = Instant::now();
    while queued(&node) != 0 {
        assert!(began.elapsed() < SOON, "the node still holds what the hub acknowledged");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let thread = hub.create("Build", STAND_IN).await;
    let (out, code) = run(&hub, &thread, "echo warm", SOON).await;
    assert_eq!((out.as_str(), code), ("warm\n", Some(0)));

    // Another writer takes the sessions' file and holds it, as an import does.
    let path = node.data.join("sessions.sqlite3");
    let (held_tx, held_rx) = std::sync::mpsc::channel();
    let holder = std::thread::spawn(move || {
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute_batch("BEGIN IMMEDIATE").unwrap();
        held_tx.send(Instant::now()).unwrap();
        std::thread::sleep(HELD);
        db.execute_batch("COMMIT").unwrap();
    });
    let held_at = held_rx.recv().unwrap();

    // The hub's acknowledgement again: taking it waits on the file.
    assert!(hub.send(&HubFrame::UsageAck(UsageAck { upto: frame.upto, epoch: frame.epoch.clone() })));
    tokio::time::sleep(Duration::from_millis(300)).await;

    // A job right behind it starts and ends at once.
    let asked = Instant::now();
    let (out, code) = run(&hub, &thread, "echo fast", PROMPT).await;
    assert_eq!((out.as_str(), code), ("fast\n", Some(0)));
    assert!(asked.elapsed() < PROMPT, "the job took {:?}", asked.elapsed());
    assert!(held_at.elapsed() < HELD, "it answered only once the sessions' file was let go ({:?})", held_at.elapsed());
    holder.join().unwrap();
    node.stop();
}
