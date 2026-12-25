//! A new project's "Project setup" discussion, live (waves/active #44907):
//! a project made opens on it and its Hive's first turn reaches the node
//! at once; sealing or archiving the project during that first turn is
//! never held up by it (the turn is stopped); and an agent's
//! `project_create` is answered with the `setup_thread` to hand the member
//! to.
//!
//! Every other suite's client removes a new project's setup discussion
//! (`Client::created`); these keep it. The last ones hold what the shared
//! helpers do about a removed one: `StandIn::next` against a scripted hub,
//! as a real one sends its frames only when it is quicker than the removal,
//! and what `Client::created` refuses against a real one.
//!
//! Run with `cargo test -p pill-hub --test hive project_setup::`.

use crate::common;

use common::*;
use futures_util::{SinkExt, StreamExt};
use pill_proto::wire::{AskBefore, CreateThread, HubFrame, NodeFrame, StartTurn, ThreadOrder, ToolCallFrame, ToolResult, ToolsOrder, ToolsRef, Welcome};
use pill_proto::{IdGen, NodeId, ThreadId, TypedId};
use serde_json::{json, Value};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::tungstenite::protocol::{frame::coding::CloseCode, CloseFrame};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

/// A hub with a harness, a model and its account, and a node welcomed.
async fn world(name: &str) -> (Scratch, HubProcess, Client, StandIn) {
    let scratch = Scratch::new(name);
    let hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    client.harness("a-harness");
    client.done(
        "model.add",
        json!({ "name": "everyday", "names": { "harnesses": [{ "harness": "a-harness", "name": "everyday" }], "providers": [] }, "efforts": [], "accounts": [] }),
    );
    client.done(
        "account.add",
        json!({ "name": "mine", "provider": "a-provider", "kind": "key", "format": "messages", "address": "https://models.invalid", "credential": "a-key", "models": { "everyday": "everyday" } }),
    );
    let (laptop, key) = hub.pair("My laptop");
    let (node, _) = StandIn::welcomed(&hub.address(), &laptop, &key).await;
    (scratch, hub, client, node)
}

fn turn_of(frame: &HubFrame) -> Option<StartTurn> {
    match frame {
        HubFrame::StartTurn(turn) => Some(turn.clone()),
        _ => None,
    }
}

/// A project the member makes, its setup discussion kept: its id and its
/// setup discussion's.
fn project_kept(client: &mut Client, name: &str) -> (String, String) {
    let made = client.done("project.create", json!({ "name": name, "hive": { "model": "everyday", "harness": "a-harness" } }));
    let project = made["output"]["row"]["id"].as_str().expect("a project").to_owned();
    let setup = setup_of(client, &project);
    (project, setup)
}

fn setup_of(client: &mut Client, project: &str) -> String {
    let projects = client.get("rows", json!({ "kind": "project" }));
    projects
        .as_array()
        .and_then(|rows| rows.iter().find(|row| row["row"]["id"] == project))
        .and_then(|row| row["row"]["setup_thread"].as_str())
        .expect("the project names its setup discussion")
        .to_owned()
}

/// Its setup discussion's first turn, on the node: the hub's opening.
async fn first_turn(node: &mut StandIn, setup: &str) -> StartTurn {
    let turn = node.until("the setup discussion's first turn", |frame| turn_of(frame).filter(|turn| turn.thread.as_str() == setup)).await;
    node.applied(&turn.id).await;
    turn
}

/// The member's new project wakes its Hive on its setup discussion at
/// once, on the hub's opening; sealing it, and archiving another, while
/// that first turn runs is never refused: the turn is stopped.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_new_projects_setup_turn_runs_at_once_and_never_holds_up_sealing_or_archiving() {
    let (_scratch, _hub, mut client, mut node) = world("project-setup-live").await;
    let (project, setup) = project_kept(&mut client, "Client work");
    let turn = first_turn(&mut node, &setup).await;
    assert!(turn.message.text.starts_with("Project setup started for Client work."), "{}", turn.message.text);
    let (row, _) = client.thread(&setup);
    assert_eq!(row["project_setup"], true, "{row}");
    assert_eq!(row["title"], "Project setup", "{row}");
    assert_eq!(row["origin"]["kind"], "member", "{row}");
    wait("its first turn, running", std::time::Duration::from_secs(20), || (client.thread(&setup).0["state"] == "running").then_some(()));

    // Sealed for a client at once: never "let it finish or move it first".
    let vault = client.created("compartment.create", json!({ "name": "Client A", "sealed": true }));
    let sealed = client.cmd("project.set_compartment", json!({ "project": project, "compartment": vault }));
    assert!(sealed.is_ok(), "sealing a project just made: {sealed:?}");
    node.until("the setup turn, stopped", |frame| match frame {
        HubFrame::Interrupt(order) if order.thread.as_str() == setup => Some(()),
        _ => None,
    })
    .await;

    // Made by mistake, archived at once: never "1 of its threads are running".
    let (typo, typo_setup) = project_kept(&mut client, "Typo");
    first_turn(&mut node, &typo_setup).await;
    wait("its first turn, running", std::time::Duration::from_secs(20), || (client.thread(&typo_setup).0["state"] == "running").then_some(()));
    let archived = client.cmd("project.archive", json!({ "project": typo }));
    assert!(archived.is_ok(), "archiving a project just made: {archived:?}");
}

/// A Home thread of the member's, its turn running on the node.
async fn home_thread(client: &mut Client, node: &mut StandIn, title: &str, asks: &str) -> ThreadId {
    let home = client.created("thread.create", json!({ "title": title, "harness": "a-harness" }));
    client.done("thread.send", json!({ "thread": home, "text": asks }));
    let turn = node.until("Home's turn", |frame| turn_of(frame).filter(|turn| turn.thread.as_str() == home)).await;
    node.applied(&turn.id).await;
    let home: ThreadId = home.parse().unwrap();
    node.send(&NodeFrame::Entry(mark_piece(&home, 1, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, &home, 1)).await;
    home
}

/// What the hub answers a thread's tool call, as JSON.
async fn called(node: &mut StandIn, thread: &ThreadId, call: &str, tool: &str, arguments: Value) -> Value {
    node.send(&NodeFrame::ToolCall(ToolCallFrame { call: call.into(), thread: thread.clone(), tool: tool.into(), arguments, at: now_ms() })).await;
    let result: ToolResult = node
        .until("the tool's answer", |frame| match frame {
            HubFrame::ToolResult(result) if result.call == call => Some(result.clone()),
            _ => None,
        })
        .await;
    assert!(result.error.is_none(), "{result:?}");
    serde_json::from_str(&result.content).unwrap_or_else(|_| panic!("JSON: {}", result.content))
}

/// A Home thread's `project_create` is asked of the member, its team on a
/// model that runs; his yes makes it, and the ask names its setup
/// discussion, the one its row names, to hand him to.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_yes_to_project_create_names_the_setup_thread_to_hand_the_member_to() {
    let (_scratch, _hub, mut client, mut node) = world("project-setup-tool").await;
    let home = home_thread(&mut client, &mut node, "Plan the shop", "Set up a project for the shop").await;
    let metadata = json!({ "covers": "The online shop", "goals": ["Open by spring"] });
    let answer = called(&mut node, &home, "c1", "project_create", json!({ "name": "Shop", "metadata": metadata })).await;
    let ask = &answer["output"]["ask"];
    let (id, part) = (ask["id"].as_str().unwrap_or_else(|| panic!("not asked: {answer}")).to_owned(), ask["parts"][0]["id"].as_str().expect("its part").to_owned());
    let kept = &ask["parts"][0]["spec"]["of"]["command"]["args"];
    assert!(kept["hive"]["model"].is_string() && kept["workhorse"]["model"].is_string(), "its team is asked on a model: {answer}");
    client.done("ask.answer", json!({ "ask": id, "part": part, "value": { "kind": "yes" }, "through": "the app" }));
    let asks = client.get("rows", json!({ "kind": "ask" }));
    let row = asks.as_array().and_then(|rows| rows.iter().find(|row| row["row"]["id"] == id.as_str())).expect("the ask").clone();
    let made = &row["row"]["parts"][0]["spec"]["of"]["command"]["args"];
    let (project, setup) = (made["id"].as_str().expect("its project").to_owned(), made["setup_thread"].as_str().expect("its setup discussion").to_owned());
    assert_eq!(setup, setup_of(&mut client, &project), "the one its row names");
    let (row, _) = client.thread(&setup);
    assert_eq!(row["project_setup"], true);
}

/// A Home thread's `project_propose`, said yes to: the project's setup
/// discussion runs at once on its Hive's model, handed what the thread
/// learned as that thread's words, and the ask names both, for the member's
/// screen to go there. Its own metadata is never echoed to the thread.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_yes_to_a_proposed_project_runs_its_setup_discussion_at_once() {
    let (_scratch, _hub, mut client, mut node) = world("project-setup-propose").await;
    let home = home_thread(&mut client, &mut node, "Plan the shop", "Propose a project for the shop").await;
    let answer = called(
        &mut node,
        &home,
        "c1",
        "project_propose",
        json!({ "name": "Shop", "context": "You asked for a project for the online shop.", "hive": { "model": { "model": "everyday", "harness": "a-harness" } }, "metadata": { "goals": ["Open by spring"] } }),
    )
    .await;
    assert!(!answer.to_string().contains("Open by spring"), "never echoed: {answer}");
    let ask = &answer["output"]["ask"];
    let (id, part) = (ask["id"].as_str().expect("asked").to_owned(), ask["parts"][0]["id"].as_str().expect("its part").to_owned());
    client.done("ask.answer", json!({ "ask": id, "part": part, "value": { "kind": "yes" }, "through": "the app" }));

    let asks = client.get("rows", json!({ "kind": "ask" }));
    let row = asks.as_array().and_then(|rows| rows.iter().find(|row| row["row"]["id"] == id.as_str())).expect("the ask").clone();
    let of = &row["row"]["parts"][0]["spec"]["of"];
    let (project, setup) = (of["made"].as_str().expect("its project").to_owned(), of["setup_thread"].as_str().expect("its setup discussion").to_owned());
    assert_eq!(setup, setup_of(&mut client, &project), "the one the project's row names");
    let turn = first_turn(&mut node, &setup).await;
    for wanted in ["Project setup started for Shop. Home proposed it, and the member said yes.", "Handed over with it by Home", "Open by spring"] {
        assert!(turn.message.text.contains(wanted), "{wanted}: {}", turn.message.text);
    }
    let (thread, _) = client.thread(&setup);
    assert_eq!((thread["origin"]["kind"].as_str(), thread["project_setup"].as_bool()), (Some("member"), Some(true)), "the member's own: {thread}");
}

/// The hub's end of a line whose frames a test picks, and the node on it.
async fn scripted() -> (WebSocketStream<TcpStream>, StandIn) {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("a port");
    let address = format!("ws://{}", listener.local_addr().expect("its address"));
    let hub = async {
        let (stream, _) = listener.accept().await.expect("the node dials");
        let mut line = tokio_tungstenite::accept_async(stream).await.expect("a WebSocket");
        line.next().await.expect("a hello").expect("a hello");
        say(&mut line, HubFrame::Welcome(Welcome::default())).await;
        line
    };
    let id = NodeId::from_ulid(IdGen::new().ulid(1));
    let (line, (node, _)) = tokio::join!(hub, StandIn::welcomed(&address, id.as_str(), "a-key"));
    (line, node)
}

async fn say(line: &mut WebSocketStream<TcpStream>, frame: HubFrame) {
    line.send(Message::Text(serde_json::to_string(&frame).unwrap())).await.expect("the hub's frame is sent");
}

fn making(id: &str, thread: &ThreadId) -> HubFrame {
    HubFrame::CreateThread(CreateThread {
        id: id.into(),
        thread: thread.clone(),
        title: "Project setup".into(),
        harness: "a-harness".into(),
        model: None,
        folder: None,
        worktree: false,
        ask_before: AskBefore::Nothing,
        reads_only: false,
        moved: false,
        base: 0,
        folder_threads: Vec::new(),
    })
}

fn tools_by_hash(id: &str, thread: &ThreadId) -> HubFrame {
    HubFrame::ToolsRef(ToolsRef { id: id.into(), thread: thread.clone(), hash: "a-hash".into() })
}

/// A removed setup discussion's making and tools, whole and by hash, are
/// answered as done and never shown; an order that ends its turn is neither
/// shown nor answered. Another thread's tools are the test's to answer.
#[tokio::test]
async fn a_removed_setup_discussions_frames_are_answered_and_never_shown() {
    let (mut line, mut node) = scripted().await;
    let (setup, own) = (unseen_setup(), ThreadId::from_ulid(IdGen::new().ulid(1)));
    say(&mut line, making("made", &setup)).await;
    say(&mut line, HubFrame::Tools(ToolsOrder { id: "whole".into(), thread: setup.clone(), tools: Vec::new() })).await;
    say(&mut line, tools_by_hash("by-hash", &setup)).await;
    say(&mut line, HubFrame::Interrupt(ThreadOrder { id: "stop".into(), thread: setup })).await;
    say(&mut line, tools_by_hash("own", &own)).await;

    match node.next(SOON).await {
        Ok(HubFrame::ToolsRef(shown)) => assert_eq!((shown.id.as_str(), shown.thread), ("own", own)),
        other => panic!("not the test's own thread's tools: {other:?}"),
    }
    node.applied("own").await;
    for id in ["made", "whole", "by-hash", "own"] {
        let text = tokio::time::timeout(SOON, line.next()).await.expect("an answer in time").expect("an answer").expect("an answer").into_text().unwrap();
        match serde_json::from_str::<NodeFrame>(&text) {
            Ok(NodeFrame::Applied(applied)) => assert_eq!((applied.id.as_str(), applied.ok), (id, true), "{text}"),
            _ => panic!("not an answer: {text}"),
        }
    }
}

/// A setup frame that can't be answered hides nothing the hub sent after
/// it: neither a frame nor the reason it closed the line with.
#[tokio::test]
async fn a_setup_frame_that_cant_be_answered_keeps_the_hubs_close_reason() {
    let (mut line, mut node) = scripted().await;
    let own = ThreadId::from_ulid(IdGen::new().ulid(1));
    say(&mut line, making("made", &unseen_setup())).await;
    say(&mut line, tools_by_hash("own", &own)).await;
    say(&mut line, tools_by_hash("by-hash", &unseen_setup())).await;
    line.send(Message::Close(Some(CloseFrame { code: CloseCode::Policy, reason: "replaced by a newer line".into() }))).await.expect("the close is sent");

    node.stop_sending().await;
    match node.next(SOON).await {
        Ok(HubFrame::ToolsRef(shown)) => assert_eq!(shown.id, "own"),
        other => panic!("not the frame behind it: {other:?}"),
    }
    assert_eq!(node.next(SOON).await.expect_err("the line is closed"), "closed: replaced by a newer line");
}

/// With no close behind it, why the answer was not taken is what is said,
/// as a closed line: no panic, and not only that the line then ended.
#[tokio::test]
async fn a_setup_frame_that_cant_be_answered_says_why_when_the_line_just_ends() {
    let (mut line, mut node) = scripted().await;
    say(&mut line, making("made", &unseen_setup())).await;
    node.stop_sending().await;
    drop(line);
    let why = node.next(SOON).await.expect_err("the line is closed");
    assert!(why.starts_with("closed: IO error: "), "{why}");
}

/// `created` picks the setup discussion it removes: one a test names is
/// refused before the hub is asked, never quietly replaced. The panic is
/// caught, not left to end the test: [`Scratch`] keeps a panicking test's
/// folder.
#[test]
fn created_refuses_a_setup_thread_of_the_tests_own() {
    let scratch = Scratch::new("project-setup-named");
    let hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    let named = json!({ "name": "Client work", "setup_thread": unseen_setup() });
    let refused = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| client.created("project.create", named))).expect_err("a `setup_thread` of the test's own was taken");
    let said = refused.downcast_ref::<String>().cloned().unwrap_or_default();
    assert!(said.contains("`created` picks a project's `setup_thread` and removes it"), "refused, but not for its `setup_thread`: {said}");
}
