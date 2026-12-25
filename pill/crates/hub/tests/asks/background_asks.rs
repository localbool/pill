//! What a harness asks when its own background work wakes it (B50
//! follow-up), on the wire as a real node sends it: the thread is `Warm`
//! and its node says it holds work; the node begins a turn of itself
//! (`TurnMark::Started`, then `State(Running)`) and asks inside that turn
//! (`EntryBody::Ask`), as `Merge::asked` does. A stand-in node, at a place
//! that runs one turn at a time:
//!
//! - room free, the turn is admitted: leave it asks for is put to a person
//!   and the answer reaches its node; a second ask beside it is put too;
//! - place full, the turn is let in over room: what it asks is put to a
//!   person, and leave the decision model judges the owner is not needed
//!   for is given at once, with a notice;
//! - an ask outside any turn (a bare ask, background work or not), or from
//!   an idle thread, is closed unanswered and never put to anybody;
//! - held (its project paused and not kept, or the hub paused), the turn
//!   is refused and stopped, and what it asks is closed unanswered even
//!   with a decision model that would give leave; resumed, it is put again;
//! - a turn let in over room, archived, parked with its stopped project, or
//!   ended by its node: what it asked is withdrawn by the hub and its node
//!   told no; what it asks after is closed unanswered;
//! - its node away a while: the ask stays open, an answer given meanwhile
//!   reaches the node when it is back, and is recorded as acted on.
//!
//! Run with `cargo test -p pill-hub --test asks background_asks::`.

use crate::common;

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener};
use std::time::Duration;

use common::*;
use pill_proto::transcript::EntryBody;
use pill_proto::wire::{AnswerOrder, AskAnswer, AskDetail, AskKind, AskQuestion, AskState, EntryFrame, HubFrame, LiveState, NodeFrame, StartTurn, StateFrame, TurnOutcome};
use pill_proto::{AskId, IdGen, ThreadId};
use serde_json::{json, Value};

const WITHIN: Duration = Duration::from_secs(20);
/// How long the hub is watched for something it must not do.
const QUIET: Duration = Duration::from_millis(1_500);
/// The decision model's "needs the owner" for an action, by what it does.
const DEPLOY_NEEDS_OWNER: f64 = 0.9;
const OTHERS_NEED_OWNER: f64 = 0.02;
const RULES: &str = "## Ask before\n- Running `make deploy`: always ask me first.\n\n## How to work\n- `make test` before every commit, no need to ask.";

struct World {
    _scratch: Scratch,
    hub: HubProcess,
    client: Client,
    node: StandIn,
    node_id: String,
    key: String,
    ids: IdGen,
}

/// A hub with one place, the node's, that runs one turn at a time and
/// queues the rest; with a decision model when `decides`.
async fn world(name: &str, decides: bool) -> World {
    let scratch = Scratch::new(name);
    let fallback = decides.then(|| json!({ "base_url": format!("http://{}/v1", decision_model()), "model": "a-small-chat-model", "key_ref": "" }).to_string());
    let mut env = vec![("PILL_HUB_GATHER_MS", "50"), ("PILL_HUB_NO_NODE_MS", "600000"), ("PILL_HUB_TICK_MS", "100")];
    if let Some(fallback) = &fallback {
        env.push(("PILL_HUB_DECIDE_CHAT", fallback.as_str()));
    }
    let hub = HubProcess::start(&scratch.dir, &env);
    let mut client = hub.client();
    client.harness("a-harness");
    client.done("place.add", json!({ "name": "the laptop", "where": "away", "at_once": 1, "when_full": { "then": "queue" } }));
    let (node_id, key) = hub.pair("the laptop");
    let (node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    World { _scratch: scratch, hub, client, node, node_id, key, ids: IdGen::new() }
}

/// A plain HTTP stand-in for the decision model: a deploy needs the owner,
/// nothing else does.
fn decision_model() -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(stream) = stream else { return };
            std::thread::spawn(move || {
                let mut reader = BufReader::new(stream);
                let mut line = String::new();
                if reader.read_line(&mut line).is_err() {
                    return;
                }
                let mut length = 0usize;
                loop {
                    let mut header = String::new();
                    if reader.read_line(&mut header).is_err() || header.trim().is_empty() {
                        break;
                    }
                    if let Some((name, value)) = header.split_once(':') {
                        if name.trim().eq_ignore_ascii_case("content-length") {
                            length = value.trim().parse().unwrap_or(0);
                        }
                    }
                }
                let mut body = vec![0; length];
                if reader.read_exact(&mut body).is_err() {
                    return;
                }
                let body: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
                let p = if does_of(&body).contains("deploy") { DEPLOY_NEEDS_OWNER } else { OTHERS_NEED_OWNER };
                let said = json!({ "choices": [{ "message": { "role": "assistant", "content": format!("{{\"needs_owner\": {p}}}") } }] }).to_string();
                let reply = format!("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{said}", said.len());
                let stream = reader.get_mut();
                let _ = stream.write_all(reply.as_bytes());
                let _ = stream.flush();
            });
        }
    });
    addr
}

/// What the action judged does, as a chat request names it.
fn does_of(body: &Value) -> String {
    body["messages"][1]["content"]
        .as_str()
        .and_then(|text| serde_json::from_str::<Value>(text).ok())
        .and_then(|said| said["state"]["untrusted"]["does"].as_str().map(str::to_owned))
        .unwrap_or_default()
}

fn created(client: &mut Client, args: Value) -> (String, ThreadId) {
    let thread = client.created("thread.create", args);
    let id = thread_id(&thread);
    (thread, id)
}

/// A project whose Rules page says what needs the owner.
fn project_with_rules(client: &mut Client, name: &str) -> String {
    let project = client.created("project.create", json!({ "name": name }));
    client.done("wiki.write", json!({ "project": project, "slug": "rules", "summary": "Deploys need me", "body": RULES, "expected_version": 1, "change_summary": "Deploys" }));
    project
}

fn said(thread: &ThreadId, state: LiveState, holds_work: bool) -> NodeFrame {
    NodeFrame::State(StateFrame { thread: thread.clone(), state, at: now_ms(), last_seq: 0, holds_work, holds_background: false })
}

fn good(client: &mut Client, thread: &str) -> bool {
    client.get("thread", json!({ "thread": thread }))["token_good"] == true
}

fn token_is(client: &mut Client, thread: &str, wanted: bool, what: &str) {
    wait(what, WITHIN, || (good(client, thread) == wanted).then_some(()));
}

fn state_is(client: &mut Client, thread: &str, state: &str) {
    wait(&format!("thread {thread} {state}"), WITHIN, || (client.thread(thread).0["state"] == state).then_some(()));
}

async fn turn_for(node: &mut StandIn, thread: &ThreadId) -> StartTurn {
    tokio::time::timeout(
        WITHIN,
        node.until("a turn", |frame| match frame {
            HubFrame::StartTurn(turn) if &turn.thread == thread => Some(turn.clone()),
            _ => None,
        }),
    )
    .await
    .expect("a turn in time")
}

/// The thread runs one turn of the record's on the node, from `seq`, and
/// ends it: the node holds it from then on, warm and idle.
async fn one_turn(w: &mut World, thread: &str, id: &ThreadId, seq: u64) {
    w.client.done("thread.send", json!({ "thread": thread, "text": "Go" }));
    let turn = turn_for(&mut w.node, id).await;
    w.node.applied(&turn.id).await;
    w.node.send(&NodeFrame::Entry(mark_piece(id, seq, started()))).await;
    ends(w, id, seq + 1, TurnOutcome::Completed).await;
    w.node.send(&said(id, LiveState::Warm, false)).await;
    token_is(&mut w.client, thread, false, "idle between turns, the token is closed");
}

/// The thread's node says it holds work in the background (subagents,
/// commands that wake it), and the hub has taken it up.
async fn in_the_background(w: &mut World, thread: &str, id: &ThreadId) {
    w.node.send(&said(id, LiveState::Warm, true)).await;
    token_is(&mut w.client, thread, true, "background work is served");
}

/// That work wakes the harness: its node begins a turn of itself at `seq`
/// and says it runs one, as a real node does before it asks anything.
async fn wakes(w: &mut World, id: &ThreadId, seq: u64) {
    w.node.send(&NodeFrame::Entry(mark_piece(id, seq, started()))).await;
    w.node.until("the start, acknowledged", |frame| acked(frame, id, seq)).await;
    w.node.send(&said(id, LiveState::Running, true)).await;
}

/// The node ends the turn it runs, at `seq`.
async fn ends(w: &mut World, id: &ThreadId, seq: u64, outcome: TurnOutcome) {
    w.node.send(&NodeFrame::Entry(mark_piece(id, seq, ended(outcome)))).await;
    w.node.until("the end, acknowledged", |frame| acked(frame, id, seq)).await;
}

/// The thread `busy` takes the place's one slot: its turn has begun and runs on.
async fn fill_the_place(w: &mut World, busy: &str, busy_id: &ThreadId) {
    w.client.done("thread.send", json!({ "thread": busy, "text": "Take a while" }));
    let turn = turn_for(&mut w.node, busy_id).await;
    w.node.applied(&turn.id).await;
    w.node.send(&NodeFrame::Entry(mark_piece(busy_id, 1, started()))).await;
    w.node.until("the start, acknowledged", |frame| acked(frame, busy_id, 1)).await;
    state_is(&mut w.client, busy, "running");
}

async fn stopped(node: &mut StandIn, thread: &ThreadId) -> String {
    tokio::time::timeout(
        WITHIN,
        node.until("the turn, stopped", |frame| match frame {
            HubFrame::Interrupt(order) if &order.thread == thread => Some(order.id.clone()),
            _ => None,
        }),
    )
    .await
    .expect("a stop in time")
}

fn leave(id: &str, command: &str) -> AskDetail {
    let question = AskQuestion {
        id: id.into(),
        header: "Approve command".into(),
        text: format!("It wants to run `{command}`. Allow it?"),
        options: vec!["Yes".into(), "No".into()],
        ..AskQuestion::default()
    };
    AskDetail { kind: AskKind::Approve, state: AskState::Open, questions: vec![question], answers: Vec::new() }
}

/// A piece that opens an ask, or closes it.
fn ask_piece(thread: &ThreadId, seq: u64, ask: &AskId, detail: &AskDetail) -> EntryFrame {
    EntryFrame {
        open: detail.state == AskState::Open,
        entry: Some(EntryBody::Ask { ask: ask.clone() }),
        ask: Some(detail.clone()),
        ..text_piece(thread, seq, seq, false, "")
    }
}

/// The harness asks leave to run `command`, at `seq`: the hub has the piece.
async fn asks(w: &mut World, thread: &ThreadId, seq: u64, command: &str) -> (AskId, AskDetail) {
    let ask: AskId = w.ids.id(now_ms());
    let detail = leave(&format!("engine-{seq}"), command);
    w.node.send(&NodeFrame::Entry(ask_piece(thread, seq, &ask, &detail))).await;
    w.node.until("the ask, acknowledged", |frame| acked(frame, thread, seq)).await;
    (ask, detail)
}

/// The node closes the ask with the answers it was given, at `seq`.
async fn closes(w: &mut World, thread: &ThreadId, seq: u64, ask: &AskId, detail: AskDetail, answers: Vec<AskAnswer>) {
    let closed = AskDetail { state: AskState::Answered, answers, ..detail };
    w.node.send(&NodeFrame::Entry(ask_piece(thread, seq, ask, &closed))).await;
    w.node.until("the close, acknowledged", |frame| acked(frame, thread, seq)).await;
}

/// What the hub tells the node of `ask`.
async fn answer_to(node: &mut StandIn, ask: &AskId) -> AnswerOrder {
    tokio::time::timeout(
        WITHIN,
        node.until("the answer", |frame| match frame {
            HubFrame::Answer(order) if &order.ask == ask => Some(order.clone()),
            _ => None,
        }),
    )
    .await
    .expect("an answer in time")
}

fn never_raised(client: &mut Client, thread: &str, ask: &AskId) {
    assert!(client.asks_of(thread).iter().all(|held| held["id"] != ask.as_str()), "nobody was asked");
}

/// The ask is closed unanswered, and nobody is asked.
async fn refused_unseen(w: &mut World, thread: &str, ask: &AskId) {
    let order = answer_to(&mut w.node, ask).await;
    assert!(order.answers.is_empty(), "closed unanswered: {order:?}");
    w.node.applied(&order.id).await;
    never_raised(&mut w.client, thread, ask);
}

/// The ask is put to a person: open in the record, raised by the hub.
fn raised(client: &mut Client, thread: &str, ask: &AskId, seen: &[String]) {
    let held = client.open_ask(thread, seen);
    assert_eq!(held["id"], ask.as_str(), "{held}");
    assert_eq!((&held["parts"][0]["spec"]["kind"], &held["raised"]["by"]["kind"]), (&json!("approve"), &json!("hub")), "{held}");
    assert_ne!(held["blocking"], true, "a harness's ask never holds its own thread: {held}");
}

/// The hub says nothing of `ask` to the node for a while.
async fn nothing_told(node: &mut StandIn, ask: &AskId) {
    let until = tokio::time::Instant::now() + QUIET;
    while let Ok(frame) = node.next(until.saturating_duration_since(tokio::time::Instant::now())).await {
        assert!(!matches!(&frame, HubFrame::Answer(order) if &order.ask == ask), "{frame:?}");
        let id = match &frame {
            HubFrame::CreateThread(create) => Some(create.id.clone()),
            HubFrame::Settings(settings) => Some(settings.id.clone()),
            HubFrame::Tools(tools) => Some(tools.id.clone()),
            _ => None,
        };
        if let Some(id) = id {
            node.applied(&id).await;
        }
    }
}

/// The ask is withdrawn by `by_kind`, and its node is told no.
async fn withdrawn_and_told_no(w: &mut World, ask: &AskId, by_kind: &str) {
    let row = wait("the ask, withdrawn", WITHIN, || Some(w.client.ask_row(ask.as_str())).filter(|row| row["state"] == "withdrawn"));
    assert_eq!(row["withdrawn"]["by"]["kind"], by_kind, "{row}");
    let order = answer_to(&mut w.node, ask).await;
    assert!(order.answers.is_empty(), "its harness is told no: {order:?}");
    w.node.applied(&order.id).await;
}

fn yes(id: &str) -> Vec<AskAnswer> {
    vec![AskAnswer { question: id.into(), labels: vec!["#1".into()] }]
}

fn used(client: &mut Client, ask: &AskId) -> bool {
    client.ask_row(ask.as_str())["parts"][0]["answer"]["used"].is_i64()
}

fn notices(client: &mut Client) -> Vec<String> {
    let rows = client.get("rows", json!({ "kind": "notice" }));
    rows.as_array().map(|rows| rows.iter().filter_map(|row| row["row"]["text"].as_str().map(str::to_owned)).collect()).unwrap_or_default()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_woken_turn_with_room_puts_what_it_asks_to_a_person_and_the_answers_reach_its_node() {
    let mut w = world("bg-asks-room", false).await;
    let project = w.client.created("project.create", json!({ "name": "Work" }));
    let (thread, id) = created(&mut w.client, json!({ "title": "Subagents", "project": project, "harness": "a-harness" }));
    one_turn(&mut w, &thread, &id, 1).await;
    in_the_background(&mut w, &thread, &id).await;

    // Its background work wakes it: the turn is admitted as the record's.
    wakes(&mut w, &id, 3).await;
    state_is(&mut w.client, &thread, "running");

    // It asks leave twice, one beside the other: both are put to a person,
    // and nobody refuses either unseen.
    let (first, first_detail) = asks(&mut w, &id, 4, "make test").await;
    raised(&mut w.client, &thread, &first, &[]);
    let (second, second_detail) = asks(&mut w, &id, 5, "make lint").await;
    raised(&mut w.client, &thread, &second, &[first.to_string()]);
    nothing_told(&mut w.node, &first).await;

    // Yes to the first: the node hears the first option, recorded as acted on.
    w.client.done("ask.answer", json!({ "ask": first, "part": "q1", "value": { "kind": "yes" } }));
    let order = answer_to(&mut w.node, &first).await;
    assert_eq!((&order.thread, &order.answers), (&id, &yes("engine-4")));
    w.node.applied(&order.id).await;
    closes(&mut w, &id, 6, &first, first_detail, order.answers).await;
    assert!(used(&mut w.client, &first), "the yes is recorded as acted on");

    // No to the second: the option after the first.
    w.client.done("ask.answer", json!({ "ask": second, "part": "q1", "value": { "kind": "no" } }));
    let order = answer_to(&mut w.node, &second).await;
    assert_eq!(order.answers[0].labels, vec!["#2".to_owned()]);
    w.node.applied(&order.id).await;
    closes(&mut w, &id, 7, &second, second_detail, order.answers).await;
    ends(&mut w, &id, 8, TurnOutcome::Completed).await;
    w.node.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_woken_turn_let_in_over_room_is_given_leave_the_owner_is_not_needed_for() {
    let mut w = world("bg-asks-ahead-judged", true).await;
    let project = project_with_rules(&mut w.client, "Shop");
    let (thread, id) = created(&mut w.client, json!({ "title": "Ship the cart", "project": project, "harness": "a-harness" }));
    let (busy, busy_id) = created(&mut w.client, json!({ "title": "Busy", "harness": "a-harness" }));
    one_turn(&mut w, &thread, &id, 1).await;
    fill_the_place(&mut w, &busy, &busy_id).await;
    in_the_background(&mut w, &thread, &id).await;

    // Woken with the place full: its turn is let in over room.
    wakes(&mut w, &id, 3).await;
    state_is(&mut w.client, &thread, "running");

    // A deploy needs the owner: a person is asked.
    let (deploy, _) = asks(&mut w, &id, 4, "make deploy").await;
    raised(&mut w.client, &thread, &deploy, &[]);

    // The tests do not: leave is given at once, and the member is told.
    let (tests, _) = asks(&mut w, &id, 5, "make test").await;
    let order = answer_to(&mut w.node, &tests).await;
    assert_eq!(order.answers, yes("engine-5"), "leave given at once");
    w.node.applied(&order.id).await;
    let told = wait("the notice", WITHIN, || notices(&mut w.client).into_iter().find(|text| text.contains("went ahead without asking you")));
    assert!(told.contains("Ship the cart") && told.contains("make test") && told.contains("Rules page"), "{told}");
    never_raised(&mut w.client, &thread, &tests);
    w.node.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_ask_outside_any_turn_or_from_an_idle_thread_is_closed_unanswered() {
    let mut w = world("bg-asks-outside", false).await;
    let (thread, id) = created(&mut w.client, json!({ "title": "Subagents", "harness": "a-harness" }));
    one_turn(&mut w, &thread, &id, 1).await;

    // Background work, but no turn begun: no answer could reach it.
    in_the_background(&mut w, &thread, &id).await;
    let (bare, _) = asks(&mut w, &id, 3, "make test").await;
    refused_unseen(&mut w, &thread, &bare).await;

    // Idle: the same.
    w.node.send(&said(&id, LiveState::Warm, false)).await;
    token_is(&mut w.client, &thread, false, "idle again");
    let (idle, _) = asks(&mut w, &id, 4, "make lint").await;
    refused_unseen(&mut w, &thread, &idle).await;
    w.node.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_held_thread_woken_by_its_background_work_is_stopped_and_what_it_asks_closed_unanswered() {
    let mut w = world("bg-asks-held", true).await;
    let project = project_with_rules(&mut w.client, "Shop");
    let (thread, id) = created(&mut w.client, json!({ "title": "Ship the cart", "project": project, "harness": "a-harness" }));
    one_turn(&mut w, &thread, &id, 1).await;
    in_the_background(&mut w, &thread, &id).await;

    // Its project paused, nothing kept through it: the turn it wakes to is
    // refused and stopped, and what it asks is put to nobody, not even the
    // decision model that would give leave.
    w.client.done("project.pause", json!({ "project": project, "reason": "Holiday" }));
    wakes(&mut w, &id, 3).await;
    let stop = stopped(&mut w.node, &id).await;
    assert!(stop.contains(":unadmitted:"), "{stop}");
    let (paused, _) = asks(&mut w, &id, 4, "make test").await;
    refused_unseen(&mut w, &thread, &paused).await;
    assert!(notices(&mut w.client).iter().all(|text| !text.contains("went ahead without asking you")), "no leave was given");
    ends(&mut w, &id, 5, TurnOutcome::Interrupted).await;
    w.node.send(&said(&id, LiveState::Warm, false)).await;

    // Resumed: woken again, its turn is admitted and what it asks is put.
    w.client.done("project.resume", json!({ "project": project }));
    in_the_background(&mut w, &thread, &id).await;
    wakes(&mut w, &id, 6).await;
    state_is(&mut w.client, &thread, "running");
    let (resumed, detail) = asks(&mut w, &id, 7, "make deploy").await;
    raised(&mut w.client, &thread, &resumed, &[]);
    w.client.done("ask.answer", json!({ "ask": resumed, "part": "q1", "value": { "kind": "yes" } }));
    let order = answer_to(&mut w.node, &resumed).await;
    assert_eq!(order.answers, yes("engine-7"));
    w.node.applied(&order.id).await;
    closes(&mut w, &id, 8, &resumed, detail, order.answers).await;
    ends(&mut w, &id, 9, TurnOutcome::Completed).await;
    state_is(&mut w.client, &thread, "warm");
    w.node.send(&said(&id, LiveState::Warm, false)).await;

    // The hub paused: held as well.
    w.client.done("workspace.pause_hub", json!({}));
    w.node.send(&said(&id, LiveState::Warm, true)).await;
    wakes(&mut w, &id, 10).await;
    let stop = stopped(&mut w.node, &id).await;
    assert!(stop.contains(":unadmitted:"), "{stop}");
    let (hub_paused, _) = asks(&mut w, &id, 11, "make lint").await;
    refused_unseen(&mut w, &thread, &hub_paused).await;
    w.client.done("workspace.resume_hub", json!({}));
    w.node.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn archiving_parking_or_ending_a_turn_let_in_over_room_withdraws_what_it_asked() {
    let mut w = world("bg-asks-ended", false).await;
    let stops = w.client.created("project.create", json!({ "name": "Stops tonight" }));
    let (archived, archived_id) = created(&mut w.client, json!({ "title": "Archived", "harness": "a-harness" }));
    let (parked, parked_id) = created(&mut w.client, json!({ "title": "Parked", "project": stops, "harness": "a-harness" }));
    let (ending, ending_id) = created(&mut w.client, json!({ "title": "Ends by itself", "harness": "a-harness" }));
    let (busy, busy_id) = created(&mut w.client, json!({ "title": "Busy", "harness": "a-harness" }));
    for (thread, id) in [(&archived, &archived_id), (&parked, &parked_id), (&ending, &ending_id)] {
        one_turn(&mut w, thread, id, 1).await;
    }
    fill_the_place(&mut w, &busy, &busy_id).await;

    // Each is woken by its background work with the place full, is let in
    // over room, and asks: a person is asked each time.
    let mut open = Vec::new();
    for (thread, id) in [(&archived, &archived_id), (&parked, &parked_id), (&ending, &ending_id)] {
        in_the_background(&mut w, thread, id).await;
        wakes(&mut w, id, 3).await;
        state_is(&mut w.client, thread, "running");
        let (ask, _) = asks(&mut w, id, 4, "make test").await;
        let seen: Vec<String> = open.iter().map(|ask: &AskId| ask.to_string()).collect();
        raised(&mut w.client, thread, &ask, &seen);
        open.push(ask);
    }

    // Archived: withdrawn with the archiving member (`#6976`), its node told no.
    w.client.done("thread.archive", json!({ "thread": archived }));
    withdrawn_and_told_no(&mut w, &open[0], "member").await;

    // Parked with its stopped project: withdrawn by the hub, and what it asks after,
    // whatever its node says it holds, is closed unanswered.
    w.client.done("project.stop", json!({ "project": stops, "reason": "for the night" }));
    state_is(&mut w.client, &parked, "parked");
    withdrawn_and_told_no(&mut w, &open[1], "hub").await;
    w.node.send(&said(&parked_id, LiveState::Warm, true)).await;
    let (after, _) = asks(&mut w, &parked_id, 5, "make lint").await;
    refused_unseen(&mut w, &parked, &after).await;

    // Its node ends the turn with the ask still open: the hub withdraws the
    // ask with the turn, as for any turn that ends.
    ends(&mut w, &ending_id, 5, TurnOutcome::Completed).await;
    let row = wait("the ask, withdrawn", WITHIN, || Some(w.client.ask_row(open[2].as_str())).filter(|row| row["state"] == "withdrawn"));
    assert_eq!(row["withdrawn"]["by"]["kind"], "hub", "{row}");
    let (later, _) = asks(&mut w, &ending_id, 6, "make lint").await;
    refused_unseen(&mut w, &ending, &later).await;
    w.node.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_answer_given_while_the_node_is_away_reaches_it_when_it_is_back() {
    let mut w = world("bg-asks-away", false).await;
    let (thread, id) = created(&mut w.client, json!({ "title": "Subagents", "harness": "a-harness" }));
    let (busy, busy_id) = created(&mut w.client, json!({ "title": "Busy", "harness": "a-harness" }));
    one_turn(&mut w, &thread, &id, 1).await;
    fill_the_place(&mut w, &busy, &busy_id).await;
    in_the_background(&mut w, &thread, &id).await;
    wakes(&mut w, &id, 3).await;
    state_is(&mut w.client, &thread, "running");
    let (ask, detail) = asks(&mut w, &id, 4, "make test").await;
    raised(&mut w.client, &thread, &ask, &[]);

    // The node goes away a while: the ask stays a person's.
    let World { _scratch, hub, mut client, node, node_id, key, ids } = w;
    node.close().await;
    wait("the node, away", WITHIN, || (client.get("nodes", json!({}))["nodes"][0]["connected"] == false).then_some(()));
    tokio::time::sleep(QUIET).await;
    assert_eq!(client.ask_row(ask.as_str())["state"], "open", "the ask stays open while its node is away");

    // Answered meanwhile: the node hears it when it is back, both turns
    // still live there, and the yes is recorded as acted on.
    client.done("ask.answer", json!({ "ask": ask, "part": "q1", "value": { "kind": "yes" } }));
    let (node, _) = StandIn::welcomed_live(&hub.address(), &node_id, &key, &[busy_id.clone(), id.clone()]).await;
    let mut w = World { _scratch, hub, client, node, node_id, key, ids };
    let order = answer_to(&mut w.node, &ask).await;
    assert_eq!((&order.thread, &order.answers), (&id, &yes("engine-4")));
    w.node.applied(&order.id).await;
    closes(&mut w, &id, 5, &ask, detail, order.answers).await;
    assert!(used(&mut w.client, &ask), "the yes is recorded as acted on");
    w.node.close().await;
}
