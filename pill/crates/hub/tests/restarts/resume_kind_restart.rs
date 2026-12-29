//! A hub restarted after a turn's run again was sent, before its node began
//! it, has lost the carry-on it held in memory. It is told again under the
//! same id, as what it was run again for (kept on disk with the end it was
//! run again from): a lease moved off or lapsed on its node, or an MCP server
//! that failed to start, never its model's provider's fault.
//!
//! Run with `cargo test -p pill-hub --test restarts resume_kind_restart::`.

use crate::common;

use std::time::Duration;

use common::*;
use pill_proto::wire::{HubFrame, NodeFrame, StartTurn, TurnEnd, TurnMark, TurnOutcome};
use pill_proto::ThreadId;
use serde_json::{json, Value};

const QUICK: Duration = Duration::from_secs(10);

/// The node's own Cloud Code proxy refusing a rotated-out lease, as agy
/// streams it.
const ROTATED: &str = "Antigravity ended the turn on a provider error: \u{26a0} request failed (code 502): Antigravity leased grant rotated on node.";
/// The same proxy refusing a lease that lapsed before the hub's renewal.
const LAPSED: &str = "Antigravity ended the turn on a provider error: \u{26a0} request failed (code 502): Antigravity leased token expired before renewal.";
/// An MCP server whose transport was cut as its harness started.
const MCP: &str = "Antigravity ended the turn on a provider error: The MCP server 'acme-logs' failed to initialize: calling \"initialize\": EOF. Fix the MCP server, or remove it from your configuration and start a new session, to continue.";

async fn a_turn(node: &mut StandIn) -> StartTurn {
    tokio::time::timeout(
        QUICK,
        node.until("a turn", |frame| match frame {
            HubFrame::StartTurn(turn) => Some(turn.clone()),
            _ => None,
        }),
    )
    .await
    .expect("a turn in time")
}

/// Told to carry on after `fault`, blaming no provider.
fn carries_on(turn: &StartTurn, fault: &str) -> bool {
    let text = &turn.message.text;
    text.contains(fault) && text.contains("Carry on") && !text.to_lowercase().contains("provider")
}

/// A thread whose turn runs again, its node paired and connected.
struct RunAgain {
    hub: HubProcess,
    client: Client,
    node: StandIn,
    node_id: String,
    key: String,
    thread: String,
    tid: ThreadId,
    again: StartTurn,
}

/// A turn that wrote and then failed with `error`, and its run again, sent
/// to its node, which never takes it.
async fn run_again_after(scratch: &Scratch, error: &str) -> RunAgain {
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_RETRY_LEAST_MS", "100")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let thread = client.created("thread.create", json!({ "title": "Build the release", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Build the release" }));
    let first = a_turn(&mut node).await;
    node.applied(&first.id).await;
    let failed = TurnMark::Ended { outcome: TurnOutcome::Failed, error: Some(error.into()), how: Some(TurnEnd::Failed), grant: None, prompt_persisted: false, turn_id: None };
    node.send(&NodeFrame::Entry(mark_piece(&tid, 1, started()))).await;
    node.send(&NodeFrame::Entry(text_piece(&tid, 2, 1, false, "Working on it"))).await;
    node.send(&NodeFrame::Entry(mark_piece(&tid, 3, failed))).await;
    node.until("the end, acknowledged", |frame| acked(frame, &tid, 3)).await;
    let again = a_turn(&mut node).await;
    RunAgain { hub, client, node, node_id, key, thread, tid, again }
}

/// The carry-on begins on its node, and ends well.
async fn ends_well(client: &mut Client, node: &mut StandIn, thread: &str, tid: &ThreadId, carried: &StartTurn) {
    node.applied(&carried.id).await;
    node.send(&NodeFrame::Entry(mark_piece(tid, 4, started()))).await;
    node.send(&NodeFrame::Entry(mark_piece(tid, 5, ended(TurnOutcome::Completed)))).await;
    node.until("the end, acknowledged", |frame| acked(frame, tid, 5)).await;
    let row = wait("the turn's end", QUICK, || {
        let (row, _) = client.thread(thread);
        (row["state"] != "running").then_some(row)
    });
    assert_eq!(row["last_turn"]["how"], "completed", "{row}");
}

/// A turn that wrote and then failed with `error` runs again, told `fault`
/// (its cut's reason says `reason`); the hub restarts before the node begins
/// it, and tells it the same again, under the same id. Then it ends well.
async fn told_again_after_a_restart(name: &str, error: &str, reason: &str, fault: &str) {
    let scratch = Scratch::new(name);
    let RunAgain { mut hub, mut client, node, node_id, key, thread, tid, again } = run_again_after(&scratch, error).await;
    assert!(carries_on(&again, fault), "{:?}", again.message.text);
    let events = client.events();
    let ends = events_of(&events, "thread.turn_ended", &thread);
    assert!(ends.iter().any(|end| end.to_string().contains(reason)), "why is said: {ends:?}");
    assert!(!ends.iter().any(|end| end.to_string().contains("its model's provider")), "no provider blamed: {ends:?}");
    drop(client);
    drop(node);
    hub.stop();
    hub.start_again();
    let mut client = hub.client();
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let carried = a_turn(&mut node).await;
    assert_eq!(carried.message.id, again.message.id, "the carry-on restored under its own id");
    assert_eq!(carried.message.text, again.message.text, "told the same");
    assert!(carries_on(&carried, fault), "{:?}", carried.message.text);
    ends_well(&mut client, &mut node, &thread, &tid, &carried).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_restart_before_a_rotated_leases_run_again_began_tells_it_the_same() {
    told_again_after_a_restart("resume-kind-rotated", ROTATED, "its node's Antigravity lease moved to another account (", "Antigravity lease moved to another account").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_restart_before_a_lapsed_leases_run_again_began_tells_it_the_same() {
    told_again_after_a_restart("resume-kind-lapsed", LAPSED, "its node's Antigravity lease lapsed before renewal (", "Antigravity lease lapsed before renewal").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_restart_before_a_failed_mcp_servers_run_again_began_tells_it_the_same() {
    told_again_after_a_restart("resume-kind-mcp", MCP, "an MCP server failed to start (", "an MCP server failed to start").await;
}

/// The kind kept on disk is what a restarted hub tells its turn by, never its
/// end's words read again: with the kind changed while the hub is down, on an
/// end whose words alone say its provider, it is told the kind kept.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_restart_tells_the_kind_kept_on_disk_never_its_errors_words_again() {
    let scratch = Scratch::new("resume-kind-kept");
    let RunAgain { mut hub, client, node, node_id, key, thread, tid, again } = run_again_after(&scratch, "502 Bad Gateway").await;
    assert!(again.message.text.contains("its model's provider hit a passing error"), "{:?}", again.message.text);
    drop(client);
    drop(node);
    hub.stop();

    let db = rusqlite::Connection::open(hub.data.join("transcripts.db")).unwrap();
    let kept: String = db.query_row("SELECT resumed FROM thread WHERE thread = ?1", [tid.as_str()], |row| row.get(0)).unwrap();
    let mut kept: Value = serde_json::from_str(&kept).unwrap();
    assert_eq!(kept["kind"], "provider", "{kept}");
    kept["kind"] = json!("mcp_init");
    let updated = db.execute("UPDATE thread SET resumed = ?1 WHERE thread = ?2", [kept.to_string().as_str(), tid.as_str()]).unwrap();
    assert_eq!(updated, 1, "the kind kept, changed");
    drop(db);

    hub.start_again();
    let mut client = hub.client();
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let carried = a_turn(&mut node).await;
    assert_eq!(carried.message.id, again.message.id, "the carry-on restored under its own id");
    assert!(carries_on(&carried, "an MCP server failed to start"), "{:?}", carried.message.text);
    ends_well(&mut client, &mut node, &thread, &tid, &carried).await;
}
