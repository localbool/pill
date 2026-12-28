//! P1 harness hardening, through the hub's runner with a stand-in node (and
//! a stand-in pill-router where Antigravity runs on a lease):
//!
//! - a limit that names a long wait (past `LONG_WAIT_HANDOFF`, five
//!   minutes) is not held: its turn ends at once, freeing its room, with its
//!   message back at the head of its queue, and is not run again by the
//!   retry; a short one, or an overload, is still held;
//! - a `Retry-After` given as an ISO-8601 time is waited as that time, never
//!   read as 2026 seconds;
//! - a turn its node began on its own on Antigravity that fails at a limit
//!   is reported against the node's lease, and tried again on another
//!   account;
//! - a report pill-router did not take (503) is sent again until it is,
//!   without holding up the turn's next try;
//! - Google refusing an Antigravity turn's request with a passing `400
//!   INVALID_ARGUMENT`, mid-turn (after it wrote, as every hit of the
//!   2026-12-18 burst) or on its first chunk, is reported as
//!   `invalid_argument` with its model and the thread's own session, the
//!   lease kept; a router from before it answering 400 is passed over (B96
//!   follow-up 9).
//!
//! Run with `cargo test -p pill-hub --test resumes p1_retry_and_ag_feedback::`.

use crate::common;

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use common::*;
use pill_proto::wire::{GrantWrite, HubFrame, NodeFrame, StartTurn, TurnAuth, TurnEnd, TurnMark, TurnOutcome};
use pill_proto::ThreadId;
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const QUICK: Duration = Duration::from_secs(20);

fn failed(error: &str) -> TurnMark {
    TurnMark::Ended { outcome: TurnOutcome::Failed, error: Some(error.into()), how: Some(TurnEnd::Failed), grant: None, prompt_persisted: false, turn_id: None }
}

async fn a_turn(node: &mut StandIn, within: Duration) -> StartTurn {
    tokio::time::timeout(
        within,
        node.until("a turn", |frame| match frame {
            HubFrame::StartTurn(turn) => Some(turn.clone()),
            _ => None,
        }),
    )
    .await
    .expect("a turn in time")
}

/// No turn of any thread within `within`.
async fn no_turn(node: &mut StandIn, within: Duration) -> bool {
    tokio::time::timeout(
        within,
        node.until("no turn", |frame| match frame {
            HubFrame::StartTurn(turn) => Some(turn.clone()),
            _ => None,
        }),
    )
    .await
    .is_err()
}

/// Runs one turn on the stand-in to its end: started at `seq`, ended at
/// `seq + 1` with `end`.
async fn run(node: &mut StandIn, thread: &ThreadId, turn: &StartTurn, seq: u64, end: TurnMark) {
    node.applied(&turn.id).await;
    node.send(&NodeFrame::Entry(mark_piece(thread, seq, started()))).await;
    node.send(&NodeFrame::Entry(mark_piece(thread, seq + 1, end))).await;
    node.until("the end, acknowledged", |frame| acked(frame, thread, seq + 1)).await;
}

/// A turn the node begins on its own (no turn of the hub's), started at
/// `seq` and ended at `seq + 1` with `end`.
async fn run_on_its_own(node: &mut StandIn, thread: &ThreadId, seq: u64, end: TurnMark) {
    node.send(&NodeFrame::Entry(mark_piece(thread, seq, started()))).await;
    node.send(&NodeFrame::Entry(mark_piece(thread, seq + 1, end))).await;
    node.until("the end, acknowledged", |frame| acked(frame, thread, seq + 1)).await;
}

fn not_running(client: &mut Client, thread: &str, within: Duration) -> Value {
    wait("the thread no longer running", within, || {
        let (row, _) = client.thread(thread);
        (row["state"] != "running").then_some(row)
    })
}

struct World {
    _scratch: Scratch,
    _hub: HubProcess,
    client: Client,
    node: StandIn,
}

async fn world(name: &str, env: &[(&str, &str)]) -> World {
    let scratch = Scratch::new(name);
    let hub = HubProcess::start(&scratch.dir, env);
    let mut client = hub.client();
    client.harness("a-harness");
    client.harness("antigravity");
    let (node_id, key) = hub.pair("the laptop");
    let (node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    World { _scratch: scratch, _hub: hub, client, node }
}

/// A limit that names a wait past five minutes frees its room at once:
/// its turn ends failed with its message back at the head of its queue,
/// and no retry runs it again. Four minutes, or an overload naming ten,
/// are still held.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_long_limit_frees_its_room_and_a_short_one_or_an_overload_is_held() {
    let World { _scratch, _hub, mut client, mut node } = world("p1-long-wait", &[("PILL_HUB_RETRY_MS", "300"), ("PILL_HUB_RETRY_LEAST_MS", "100")]).await;
    let long = client.created("thread.create", json!({ "title": "Long", "harness": "a-harness" }));
    let short = client.created("thread.create", json!({ "title": "Short", "harness": "a-harness" }));
    let busy = client.created("thread.create", json!({ "title": "Busy", "harness": "a-harness" }));
    let (long_id, short_id, busy_id) = (thread_id(&long), thread_id(&short), thread_id(&busy));

    client.done("thread.send", json!({ "thread": long, "text": "Count the files" }));
    let turn = a_turn(&mut node, QUICK).await;
    let at = Instant::now();
    run(&mut node, &long_id, &turn, 1, failed("429 Too Many Requests: rate limit reached. Retry-After: 600")).await;
    let row = not_running(&mut client, &long, Duration::from_secs(5));
    assert!(at.elapsed() < Duration::from_secs(5), "held {:?}", at.elapsed());
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
    let queued = row["queued"].as_array().cloned().unwrap_or_default();
    assert!(queued.first().is_some_and(|m| m["text"] == "Count the files"), "its message is kept: {queued:?}");
    assert!(no_turn(&mut node, Duration::from_millis(1_500)).await, "run again by the retry");

    // Four minutes: held, still running.
    client.done("thread.send", json!({ "thread": short, "text": "Count the folders" }));
    let turn = a_turn(&mut node, QUICK).await;
    run(&mut node, &short_id, &turn, 1, failed("429 Too Many Requests: rate limit reached. Retry-After: 240")).await;
    // An overload naming ten minutes: no account's limit, held too.
    client.done("thread.send", json!({ "thread": busy, "text": "Count the lines" }));
    let turn = a_turn(&mut node, QUICK).await;
    run(&mut node, &busy_id, &turn, 1, failed("529 overloaded, retry after 600s")).await;
    tokio::time::sleep(Duration::from_millis(1_500)).await;
    for thread in [&short, &busy] {
        let (row, _) = client.thread(thread);
        assert_eq!(row["state"], "running", "held: {row}");
    }
    client.done("thread.interrupt", json!({ "thread": short }));
    client.done("thread.interrupt", json!({ "thread": busy }));
}

/// A `Retry-After` given as an ISO-8601 time a few seconds ahead is waited
/// until then: the turn runs again in seconds, never after 2026 of them.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_iso_retry_after_is_waited_as_a_time() {
    let World { _scratch, _hub, mut client, mut node } = world("p1-iso-retry-after", &[("PILL_HUB_RETRY_MS", "60000"), ("PILL_HUB_RETRY_LEAST_MS", "100")]).await;
    let thread = client.created("thread.create", json!({ "title": "At a time", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = a_turn(&mut node, QUICK).await;
    let when = (chrono::Utc::now() + chrono::Duration::seconds(3)).to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let at = Instant::now();
    run(&mut node, &tid, &first, 1, failed(&format!("429 Too Many Requests. Retry-After: {when}"))).await;
    let (row, _) = client.thread(&thread);
    assert_eq!(row["state"], "running", "held: {row}");
    let again = a_turn(&mut node, QUICK).await;
    assert!(at.elapsed() >= Duration::from_millis(1_500), "run again before its time: {:?}", at.elapsed());
    assert_eq!(again.message.text, "Count the files");
    run(&mut node, &tid, &again, 3, ended(TurnOutcome::Completed)).await;
    let row = not_running(&mut client, &thread, QUICK);
    assert_eq!(row["last_turn"]["how"], "completed", "{row}");
}

/// One run of a turn on the stand-in, from `seq`: it starts, writes
/// something of its own where `writes`, and stops at `error`. The next free
/// seq.
async fn run_to_limit(node: &mut StandIn, thread: &ThreadId, turn: &StartTurn, seq: u64, writes: bool, error: &str) -> u64 {
    node.applied(&turn.id).await;
    node.send(&NodeFrame::Entry(mark_piece(thread, seq, started()))).await;
    let mut seq = seq + 1;
    if writes {
        node.send(&NodeFrame::Entry(text_piece(thread, seq, 1, false, "Working through the next part."))).await;
        seq += 1;
    }
    node.send(&NodeFrame::Entry(mark_piece(thread, seq, failed(error)))).await;
    node.until("the end, acknowledged", |frame| acked(frame, thread, seq)).await;
    seq + 1
}

/// Review 1 P2-3: a thread stopped at a limit again and again by its
/// harness's watch, whose runs make progress each time (write something of
/// their own before the limit), is resumed every time: each such run counts
/// its automatic resumes again from none. Runs that write nothing are still
/// resumed three times at most, then wait for a person. (Each stop here
/// names a wait past what a turn may be held, so it fails into the watch at
/// once, the same path a long limit's handoff takes.)
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_thread_that_makes_progress_between_limits_keeps_being_resumed() {
    const LIMIT: &str = "429 Too Many Requests: rate limit reached. Retry-After: 2";
    let env = [("PILL_HUB_RETRY_MS", "100"), ("PILL_HUB_RETRY_LEAST_MS", "50"), ("PILL_HUB_RETRY_FOR_MS", "1000"), ("PILL_HUB_LIMIT_WATCH_MS", "1000")];
    let World { _scratch, _hub, mut client, mut node } = world("p1-watch-progress", &env).await;
    let busy = client.created("thread.create", json!({ "title": "Busy", "harness": "a-harness" }));
    let tid = thread_id(&busy);
    client.done("thread.send", json!({ "thread": busy, "text": "Work through the list" }));
    let mut turn = a_turn(&mut node, QUICK).await;
    let mut seq = 1;
    // Four stops in a row, each after a run that wrote: resumed after each,
    // the fourth too.
    for stop in 1..=4 {
        seq = run_to_limit(&mut node, &tid, &turn, seq, true, LIMIT).await;
        let row = not_running(&mut client, &busy, QUICK);
        assert_eq!(row["last_turn"]["how"], "failed", "stop {stop}: {row}");
        turn = a_turn(&mut node, Duration::from_secs(30)).await;
        assert_eq!(turn.thread, tid, "stop {stop}");
        assert!(turn.message.text.contains("Carry on from where it stopped"), "stop {stop}: {:?}", turn.message.text);
    }
    run(&mut node, &tid, &turn, seq, ended(TurnOutcome::Completed)).await;
    let row = not_running(&mut client, &busy, QUICK);
    assert_eq!(row["last_turn"]["how"], "completed", "{row}");

    // Runs that write nothing: three resumes, then it waits for a person.
    let World { _scratch, _hub, mut client, mut node } = world("p1-watch-no-progress", &env).await;
    let stuck = client.created("thread.create", json!({ "title": "Stuck", "harness": "a-harness" }));
    let tid = thread_id(&stuck);
    client.done("thread.send", json!({ "thread": stuck, "text": "Work through the list" }));
    let mut turn = a_turn(&mut node, QUICK).await;
    // Its first run writes (its harness read the message); none after.
    let mut seq = run_to_limit(&mut node, &tid, &turn, 1, true, LIMIT).await;
    for resume in 1..=3 {
        turn = a_turn(&mut node, Duration::from_secs(30)).await;
        assert_eq!(turn.thread, tid, "resume {resume}");
        seq = run_to_limit(&mut node, &tid, &turn, seq, false, LIMIT).await;
        not_running(&mut client, &stuck, QUICK);
    }
    assert!(no_turn(&mut node, Duration::from_secs(20)).await, "resumed past three automatic resumes with no progress");
}

// ------------------------------------------------------- leased from pill-router

/// A request the stand-in router took: its path and body.
#[derive(Clone, Debug)]
struct Took {
    path: String,
    body: Value,
}

/// A stand-in for pill-router: answers each lease with the next of its
/// lease answers, and each report with the next of its report answers (the
/// last of each again once they run out).
struct Router {
    url: String,
    took: Arc<Mutex<Vec<Took>>>,
}

impl Router {
    async fn start(leases: Vec<(u16, Value)>, reports: Vec<(u16, Value)>) -> Router {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let took = Arc::new(Mutex::new(Vec::new()));
        let leases = Arc::new(Mutex::new(VecDeque::from(leases)));
        let reports = Arc::new(Mutex::new(VecDeque::from(reports)));
        let took2 = took.clone();
        tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else { return };
                let (took, leases, reports) = (took2.clone(), leases.clone(), reports.clone());
                tokio::spawn(async move {
                    let mut read = Vec::new();
                    let mut chunk = [0u8; 4096];
                    let head_end = loop {
                        let Ok(n) = stream.read(&mut chunk).await else { return };
                        if n == 0 {
                            return;
                        }
                        read.extend_from_slice(&chunk[..n]);
                        if let Some(at) = read.windows(4).position(|w| w == b"\r\n\r\n") {
                            break at + 4;
                        }
                    };
                    let head = String::from_utf8_lossy(&read[..head_end]).to_string();
                    let length: usize = head.lines().find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse().unwrap_or(0))).unwrap_or(0);
                    while read.len() < head_end + length {
                        let Ok(n) = stream.read(&mut chunk).await else { return };
                        if n == 0 {
                            break;
                        }
                        read.extend_from_slice(&chunk[..n]);
                    }
                    let path = head.split_whitespace().nth(1).unwrap_or_default().to_owned();
                    let body = serde_json::from_slice(&read[head_end..]).unwrap_or(Value::Null);
                    took.lock().unwrap().push(Took { path: path.clone(), body });
                    let answers = if path.ends_with("/feedback") { reports } else { leases };
                    // A look at what it can do (`GET /v1/capabilities`, the
                    // hub's at start): not found, never a lease's answer.
                    let (status, answer) = if head.starts_with("GET ") {
                        (404, json!({}))
                    } else {
                        let mut answers = answers.lock().unwrap();
                        if answers.len() > 1 { answers.pop_front().unwrap() } else { answers.front().cloned().unwrap_or((500, json!({}))) }
                    };
                    let answer = answer.to_string();
                    let reply = format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{answer}", answer.len());
                    let _ = stream.write_all(reply.as_bytes()).await;
                    let _ = stream.shutdown().await;
                });
            }
        });
        Router { url, took }
    }

    fn leases(&self) -> Vec<Took> {
        self.took.lock().unwrap().iter().filter(|t| t.path == "/v1/grants/antigravity").cloned().collect()
    }

    fn feedback(&self) -> Vec<Took> {
        self.took.lock().unwrap().iter().filter(|t| t.path.ends_with("/feedback")).cloned().collect()
    }
}

fn leased(account: &str, token: &str) -> (u16, Value) {
    let at = now_ms() + 3_600_000;
    (200, json!({ "account_id": account, "access_token": token, "token_type": "Bearer", "expires_at_ms": at, "project_id": "proj-1" }))
}

/// The leased account and token a turn carries.
fn token_of(turn: &StartTurn) -> (String, String) {
    let Some(TurnAuth::Account { grant: Some(grant) }) = &turn.auth else { panic!("a leased grant: {:?}", turn.auth) };
    let file = grant.files.iter().find(|f| f.path.ends_with("acp_token.json")).expect("acp_token.json");
    let GrantWrite::Whole { body } = &file.write else { panic!("the whole file") };
    let token: Value = serde_json::from_str(body).unwrap();
    (grant.account.clone(), token["token"].as_str().unwrap_or_default().to_owned())
}

async fn on_a_lease(name: &str, router: &Router) -> World {
    world(name, &[("PILL_HUB_ANTIGRAVITY_GRANT_BROKER_URL", router.url.as_str()), ("PILL_HUB_RETRY_LEAST_MS", "100")]).await
}

/// A turn its node began on its own (a background task woke it) on
/// Antigravity, failing at a limit, is reported against the lease the node
/// holds, and the thread is tried again at once on another account, the
/// one it failed on left out.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_antigravity_turn_its_node_began_is_reported_against_the_nodes_lease() {
    let router = Router::start(vec![leased("ag-1", "ya29.one"), leased("ag-2", "ya29.two")], vec![(200, json!({ "ok": true }))]).await;
    let World { _scratch, _hub, mut client, mut node } = on_a_lease("p1-ag-untagged", &router).await;
    let thread = client.created("thread.create", json!({ "title": "Woken", "harness": "antigravity" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Start the build" }));
    let first = a_turn(&mut node, QUICK).await;
    assert_eq!(token_of(&first).0, "pill-router:ag-1");
    run(&mut node, &tid, &first, 1, ended(TurnOutcome::Completed)).await;
    not_running(&mut client, &thread, QUICK);
    assert!(router.feedback().is_empty());

    // The build finishes; the node wakes the thread on its own, and that
    // turn stops at a limit on the node's lease.
    run_on_its_own(&mut node, &tid, 3, failed("429 Too Many Requests: RESOURCE_EXHAUSTED")).await;
    let again = a_turn(&mut node, QUICK).await;
    assert_eq!(again.thread, tid);
    assert_eq!(token_of(&again), ("pill-router:ag-2".to_owned(), "ya29.two".to_owned()));
    let told = router.feedback();
    assert_eq!(told.len(), 1, "{told:?}");
    assert_eq!((told[0].body["account_id"].as_str(), told[0].body["access_token"].as_str(), told[0].body["outcome"].as_str()), (Some("ag-1"), Some("ya29.one"), Some("rate_limited")));
    let asked = router.leases();
    assert_eq!(asked.last().unwrap().body["exclude_accounts"], json!(["ag-1"]));
    run(&mut node, &tid, &again, 5, ended(TurnOutcome::Completed)).await;
    let row = not_running(&mut client, &thread, QUICK);
    assert_eq!(row["last_turn"]["how"], "completed", "{row}");
    assert_eq!(router.feedback().len(), 1, "reported once");
}

/// A report pill-router did not take (503) is sent again in the background
/// until it is: the turn is tried again on another account at once, never
/// held up by it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_report_the_router_did_not_take_is_sent_again() {
    let router = Router::start(vec![leased("ag-1", "ya29.one"), leased("ag-2", "ya29.two")], vec![(503, json!({ "error": "busy" })), (200, json!({ "ok": true }))]).await;
    let World { _scratch, _hub, mut client, mut node } = on_a_lease("p1-ag-feedback-retry", &router).await;
    let thread = client.created("thread.create", json!({ "title": "Turned away", "harness": "antigravity" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Do the thing" }));
    let first = a_turn(&mut node, QUICK).await;
    run(&mut node, &tid, &first, 1, failed("403 PERMISSION_DENIED: TOS_VIOLATION")).await;
    let second = a_turn(&mut node, QUICK).await;
    assert_eq!(token_of(&second).0, "pill-router:ag-2");
    wait("the report sent again", QUICK, || (router.feedback().len() >= 2).then_some(()));
    let told = router.feedback();
    assert!(told.iter().all(|t| t.body["account_id"] == "ag-1" && t.body["outcome"] == "rate_limited" && t.body["retry_after_secs"] == 86_400), "{told:?}");
    run(&mut node, &tid, &second, 3, ended(TurnOutcome::Completed)).await;
    not_running(&mut client, &thread, QUICK);
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(router.feedback().len(), 2, "sent again once taken");
}

/// Antigravity gone mid-prompt as Google wants its leased account verified,
/// as the harness says it: the account's fault and no crash, though it says
/// the process exited. The account is set aside and the turn runs again at
/// once on another, never taken up again on the same one, wherever Google
/// sends its person (here to a page whose link no one is offered).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_leased_account_to_verify_is_rotated_off_though_its_process_exited() {
    let router = Router::start(vec![leased("ag-1", "ya29.one"), leased("ag-2", "ya29.two")], vec![(200, json!({ "ok": true, "locked": true }))]).await;
    let World { _scratch, _hub, mut client, mut node } = on_a_lease("p1-ag-verify", &router).await;
    let thread = client.created("thread.create", json!({ "title": "To verify", "harness": "antigravity" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Do the thing" }));
    let first = a_turn(&mut node, QUICK).await;
    let said = "Verify your account to continue.\n\nVerify your account: https://accounts.google.com/v3/signin/identifier\n\nReason: Your current account is not eligible for Antigravity.\n\nAntigravity exited unexpectedly (exit status: 1): google3.ccpa_connection.onboard.IneligibleUserError: no. Verification URL: https://accounts.google.com/v3/signin/identifier";
    run(&mut node, &tid, &first, 1, failed(said)).await;
    let second = a_turn(&mut node, QUICK).await;
    assert_eq!(token_of(&second), ("pill-router:ag-2".to_owned(), "ya29.two".to_owned()));
    let told = wait("the report", QUICK, || Some(router.feedback()).filter(|told| !told.is_empty()));
    assert_eq!((told[0].body["account_id"].as_str(), told[0].body["outcome"].as_str()), (Some("ag-1"), Some("validation_required")));
    assert_eq!(router.leases().last().unwrap().body["exclude_accounts"], json!(["ag-1"]));
    run(&mut node, &tid, &second, 3, ended(TurnOutcome::Completed)).await;
    let row = not_running(&mut client, &thread, QUICK);
    assert_eq!(row["last_turn"]["how"], "completed", "{row}");
    assert_eq!(router.feedback().len(), 1, "reported once");
}

/// The same refusal on an account of the person's own: the turn fails with
/// it at once, and its message waits for the account, never run again as
/// after a crash; once an account may serve, the hub runs it by itself.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_own_account_to_verify_fails_the_turn_though_its_process_exited() {
    let World { _scratch, _hub, mut client, mut node } = world("p1-ag-verify-own", &[("PILL_HUB_RETRY_LEAST_MS", "100")]).await;
    let thread = client.created("thread.create", json!({ "title": "To verify", "harness": "antigravity" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Do the thing" }));
    let first = a_turn(&mut node, QUICK).await;
    let said = "Antigravity isn't signed in.; Antigravity exited unexpectedly (exit status: 1): google3.ccpa_connection.onboard.IneligibleUserError: no. Verification URL: https://accounts.google.com/v3/signin/continue";
    run(&mut node, &tid, &first, 1, failed(said)).await;
    assert!(no_turn(&mut node, Duration::from_secs(4)).await, "taken up again");
    let row = not_running(&mut client, &thread, QUICK);
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
    let waits = row["queued"].as_array().expect("its message waits");
    assert_eq!(waits.len(), 1, "{row}");
    assert!(waits[0]["id"].as_str().is_some_and(|id| id.starts_with("failed-")), "{row}");

    // An account may serve now: read as one signed in again is
    // (`account_usable_again`). The message runs by itself, and once, so the
    // card over the composer offers no Retry while it waits (`heldFailed`).
    client.done("account.add", json!({ "name": "Antigravity", "kind": "sign_in", "provider": "google-antigravity", "format": "", "address": "", "models": { "gemini-x": "" } }));
    let again = a_turn(&mut node, QUICK).await;
    assert_eq!((again.thread.clone(), again.message.text.as_str()), (tid.clone(), "Do the thing"));
    run(&mut node, &tid, &again, 3, ended(TurnOutcome::Completed)).await;
    assert!(no_turn(&mut node, Duration::from_secs(4)).await, "run twice");
    let row = not_running(&mut client, &thread, QUICK);
    assert_eq!(row["last_turn"]["how"], "completed", "{row}");
    assert!(row["queued"].as_array().is_none_or(Vec::is_empty), "{row}");
}

/// What Antigravity's turn ends with when Google refuses its request with
/// `400 INVALID_ARGUMENT`, and the words it streamed as its reply.
const REFUSED: &str = "Antigravity ended the turn on a provider error: Request contains an invalid argument.";
const REFUSED_SAID: &str = "Request contains an invalid argument.";

/// One run of a turn on the stand-in, from `seq`, that Google refuses: it
/// starts, writes something of its own where `writes`, streams Google's
/// words as its reply, and fails on them. The next free seq.
async fn run_to_refusal(node: &mut StandIn, thread: &ThreadId, turn: &StartTurn, seq: u64, writes: bool) -> u64 {
    node.applied(&turn.id).await;
    node.send(&NodeFrame::Entry(mark_piece(thread, seq, started()))).await;
    let mut seq = seq + 1;
    if writes {
        node.send(&NodeFrame::Entry(text_piece(thread, seq, 1, false, "Working through the next part."))).await;
        seq += 1;
    }
    node.send(&NodeFrame::Entry(text_piece(thread, seq, 2, false, REFUSED_SAID))).await;
    seq += 1;
    node.send(&NodeFrame::Entry(mark_piece(thread, seq, failed(REFUSED)))).await;
    node.until("the end, acknowledged", |frame| acked(frame, thread, seq)).await;
    seq + 1
}

/// B96 follow-up 9: an Antigravity turn Google refuses with a passing `400
/// INVALID_ARGUMENT` is reported to pill-router as `invalid_argument` with
/// its model and the thread's own session wherever in the turn it came:
/// after it wrote something (mid-turn, as every hit of the 2026-12-18
/// burst) or on its first chunk (nothing but Google's words). Either way
/// the turn runs again on the same lease (nothing set aside, no new lease)
/// and completes.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_invalid_argument_is_reported_mid_turn_and_on_the_first_chunk() {
    let router = Router::start(vec![leased("ag-1", "ya29.one")], vec![(200, json!({ "ok": true }))]).await;
    let World { _scratch, _hub, mut client, mut node } = on_a_lease("p1-ag-invalid-argument", &router).await;
    let thread = client.created("thread.create", json!({ "title": "Refused", "harness": "antigravity", "model": "gemini-4-neon" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Do the thing" }));
    let first = a_turn(&mut node, QUICK).await;
    assert_eq!(token_of(&first).0, "pill-router:ag-1");

    // Mid-turn: it wrote, then Google refused. Reported, and run again on
    // the same lease.
    let seq = run_to_refusal(&mut node, &tid, &first, 1, true).await;
    let again = a_turn(&mut node, QUICK).await;
    assert_eq!(again.thread, tid);
    assert_eq!(token_of(&again), ("pill-router:ag-1".to_owned(), "ya29.one".to_owned()), "the lease kept");
    wait("the mid-turn refusal reported", QUICK, || (!router.feedback().is_empty()).then_some(()));

    // On its first chunk: reported too, and run again on the same lease.
    let seq = run_to_refusal(&mut node, &tid, &again, seq, false).await;
    let third = a_turn(&mut node, QUICK).await;
    assert_eq!(token_of(&third), ("pill-router:ag-1".to_owned(), "ya29.one".to_owned()), "the lease kept");
    wait("the first-chunk refusal reported", QUICK, || (router.feedback().len() >= 2).then_some(()));
    let told = router.feedback();
    assert_eq!(told.len(), 2, "{told:?}");
    // The model and session the lease was asked for (the thread's model as
    // the hub names it to the router, its effort with it).
    let asked = router.leases();
    assert_eq!(asked.len(), 1, "no new lease");
    // Its session is the thread's own on the node the lease was asked for:
    // the router counts sessions, and every thread on a node shares its
    // lease session.
    let node_session = asked[0].body["session"].as_str().expect("the lease's session");
    assert!(node_session.starts_with("node:nod_"), "{node_session}");
    for body in told.iter().map(|t| &t.body) {
        assert_eq!((body["account_id"].as_str(), body["access_token"].as_str(), body["outcome"].as_str()), (Some("ag-1"), Some("ya29.one"), Some("invalid_argument")), "{body}");
        assert!(body["model"].as_str().is_some_and(|m| m.starts_with("gemini-4-neon")), "{body}");
        assert_eq!(body["model"], asked[0].body["model"], "{body}");
        assert_eq!(body["session"].as_str(), Some(format!("{node_session}/{tid}").as_str()), "{body}");
    }
    run(&mut node, &tid, &third, seq, ended(TurnOutcome::Completed)).await;
    let row = not_running(&mut client, &thread, QUICK);
    assert_eq!(row["last_turn"]["how"], "completed", "{row}");
    assert_eq!(router.feedback().len(), 2, "each refusal reported once");
}

/// B96 follow-up 9: a pill-router from before `invalid_argument` answers
/// such a report 400. It is taken as done: never sent again, and the turn
/// runs again on its lease as it would.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_router_that_does_not_know_invalid_argument_yet_is_passed_over() {
    let unknown = json!({ "error": { "type": "invalid_request_error", "message": "`outcome` must be one of `rate_limited`, `quota_exhausted`, `unauthorized`, `validation_required`, `ok`" } });
    let router = Router::start(vec![leased("ag-1", "ya29.one")], vec![(400, unknown)]).await;
    let World { _scratch, _hub, mut client, mut node } = on_a_lease("p1-ag-invalid-argument-older", &router).await;
    let thread = client.created("thread.create", json!({ "title": "Refused", "harness": "antigravity", "model": "gemini-4-neon" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Do the thing" }));
    let first = a_turn(&mut node, QUICK).await;
    let seq = run_to_refusal(&mut node, &tid, &first, 1, false).await;
    let again = a_turn(&mut node, QUICK).await;
    assert_eq!(token_of(&again), ("pill-router:ag-1".to_owned(), "ya29.one".to_owned()));
    wait("the refusal reported", QUICK, || (!router.feedback().is_empty()).then_some(()));
    run(&mut node, &tid, &again, seq, ended(TurnOutcome::Completed)).await;
    let row = not_running(&mut client, &thread, QUICK);
    assert_eq!(row["last_turn"]["how"], "completed", "{row}");
    // Past the first wait a report sent again would take: still the one.
    tokio::time::sleep(Duration::from_secs(2)).await;
    let told = router.feedback();
    assert_eq!(told.len(), 1, "never sent again: {told:?}");
    assert_eq!(told[0].body["outcome"], "invalid_argument");
}
