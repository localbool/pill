//! P0 (grant revocation from nothing): a turn whose sign-in cannot be read
//! from the record (the workspace's routing, its accounts, its models) is
//! not started at all. Read as empty, it would have taken back what the hub
//! granted the node (`HubFrame::Grant { revoked: true }`) and run the turn
//! without its account. Nothing is sent to the node while the record cannot
//! answer, and the turn starts once it can.
//!
//! Run with `cargo test -p pill-hub --test resumes turn_signin_unread::`.

use crate::common;

use std::time::{Duration, Instant};

use common::*;
use pill_proto::wire::HubFrame;
use serde_json::json;

const WITHIN: Duration = Duration::from_secs(20);
/// How long the node is watched for frames it must not be sent.
const QUIET: Duration = Duration::from_secs(3);

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_turn_whose_sign_in_cannot_be_read_waits_and_takes_nothing_back() {
    let scratch = Scratch::new("signin-unread");
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_GATHER_MS", "50"), ("PILL_HUB_NO_NODE_MS", "600000"), ("PILL_HUB_RETRY_LEAST_MS", "200")]);
    let mut client = hub.client();
    client.harness("a-harness");
    client.done("place.add", json!({ "name": "the laptop", "where": "away", "at_once": 1, "when_full": { "then": "queue" } }));
    // A model no turn here runs on: only a read of every model meets it.
    client.done("model.add", json!({ "name": "zz-unreadable" }));
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let thread = client.created("thread.create", json!({ "title": "Unread", "harness": "a-harness" }));
    let id = thread_id(&thread);

    // Its row can no longer be read: every read of all models fails.
    let db = rusqlite::Connection::open(hub.data.join("record.db")).unwrap();
    db.busy_timeout(Duration::from_secs(10)).unwrap();
    let (row, body): (String, String) = db.query_row("SELECT id, body FROM r_model WHERE body LIKE '%zz-unreadable%'", [], |row| Ok((row.get(0)?, row.get(1)?))).unwrap();
    db.execute("UPDATE r_model SET body = ?1 WHERE id = ?2", rusqlite::params!["{ not json", row]).unwrap();

    client.done("thread.send", json!({ "thread": thread, "text": "Go" }));
    // Neither a turn nor a grant (least of all one taking back) while the
    // record cannot say how the turn signs in; it is tried again meanwhile.
    let until = Instant::now() + QUIET;
    while let Some(left) = until.checked_duration_since(Instant::now()) {
        let Ok(frame) = node.next(left).await else { break };
        match &frame {
            HubFrame::StartTurn(turn) if turn.thread == id => panic!("a turn started on a sign-in read as nothing"),
            HubFrame::Grant(grant) => panic!("a grant sent while the sign-in could not be read: revoked {}", grant.revoked),
            HubFrame::CreateThread(create) => node.applied(&create.id.clone()).await,
            HubFrame::Settings(settings) => node.applied(&settings.id.clone()).await,
            HubFrame::Tools(tools) => node.applied(&tools.id.clone()).await,
            _ => {}
        }
    }
    let (row_now, _) = client.thread(&thread);
    assert_eq!(row_now["queued"].as_array().map(Vec::len), Some(1), "its message still waits: {row_now}");

    // Readable again: the turn starts, unprompted.
    db.execute("UPDATE r_model SET body = ?1 WHERE id = ?2", rusqlite::params![body, row]).unwrap();
    let turn = tokio::time::timeout(
        WITHIN,
        node.until("the turn, once the record answers", |frame| match frame {
            HubFrame::StartTurn(turn) if turn.thread == id => Some(turn.clone()),
            HubFrame::Grant(grant) => panic!("a grant sent for a harness with no account: revoked {}", grant.revoked),
            _ => None,
        }),
    )
    .await
    .expect("the turn starts once its sign-in can be read");
    assert_eq!(turn.message.text, "Go");
    node.close().await;
}

/// P1-1: a turn held while the record cannot say how it starts, stopped
/// meanwhile, ends Interrupted there and then, its message leaves the
/// queue, and nothing of it runs once the record answers again.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_turn_stopped_while_its_sign_in_cannot_be_read_ends_and_never_runs() {
    let scratch = Scratch::new("signin-unread-stop");
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_GATHER_MS", "50"), ("PILL_HUB_NO_NODE_MS", "600000"), ("PILL_HUB_RETRY_LEAST_MS", "200")]);
    let mut client = hub.client();
    client.harness("a-harness");
    client.done("place.add", json!({ "name": "the laptop", "where": "away", "at_once": 1, "when_full": { "then": "queue" } }));
    client.done("model.add", json!({ "name": "zz-unreadable" }));
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let thread = client.created("thread.create", json!({ "title": "Stopped", "harness": "a-harness" }));
    let id = thread_id(&thread);

    let db = rusqlite::Connection::open(hub.data.join("record.db")).unwrap();
    db.busy_timeout(Duration::from_secs(10)).unwrap();
    let (row, body): (String, String) = db.query_row("SELECT id, body FROM r_model WHERE body LIKE '%zz-unreadable%'", [], |row| Ok((row.get(0)?, row.get(1)?))).unwrap();
    db.execute("UPDATE r_model SET body = ?1 WHERE id = ?2", rusqlite::params!["{ not json", row]).unwrap();

    client.done("thread.send", json!({ "thread": thread, "text": "Never run" }));
    wait("the turn, running and held", WITHIN, || (client.thread(&thread).0["state"] == "running").then_some(()));
    std::thread::sleep(Duration::from_millis(800));
    client.done("thread.interrupt", json!({ "thread": thread }));
    let ended = wait("the held turn, ended as stopped", WITHIN, || {
        let (row, _) = client.thread(&thread);
        (row["state"] != "running" && row["last_turn"]["how"] == "interrupted").then_some(row)
    });
    assert_eq!(ended["queued"].as_array().map(Vec::len), Some(0), "its message left the queue: {ended}");

    // The record answers again: nothing of it runs.
    db.execute("UPDATE r_model SET body = ?1 WHERE id = ?2", rusqlite::params![body, row]).unwrap();
    let until = Instant::now() + QUIET;
    while let Some(left) = until.checked_duration_since(Instant::now()) {
        let Ok(frame) = node.next(left).await else { break };
        match &frame {
            HubFrame::StartTurn(turn) if turn.thread == id => panic!("a stopped turn ran once the record answered: {}", turn.message.text),
            HubFrame::Grant(grant) => panic!("a grant sent for a stopped turn: revoked {}", grant.revoked),
            HubFrame::CreateThread(create) => node.applied(&create.id.clone()).await,
            HubFrame::Settings(settings) => node.applied(&settings.id.clone()).await,
            HubFrame::Tools(tools) => node.applied(&tools.id.clone()).await,
            _ => {}
        }
    }
    let (row_now, _) = client.thread(&thread);
    assert_ne!(row_now["state"], "running", "{row_now}");
    node.close().await;
}
