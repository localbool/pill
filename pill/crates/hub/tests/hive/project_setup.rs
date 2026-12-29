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

/// The project's Hive role.
fn hive_of(client: &mut Client, project: &str) -> String {
    let roles = client.get("rows", json!({ "kind": "role" }));
    let hive = roles.as_array().and_then(|rows| rows.iter().find(|row| row["row"]["scope"]["project"] == project && row["row"]["project_role"] == "hive"));
    hive.and_then(|row| row["row"]["id"].as_str()).expect("the project's Hive role").to_owned()
}

/// `setup` waits on the hub's opening and nothing failed: its message queued,
/// no turn asked for, started or ended, nothing sent to the node, and no
/// notice.
async fn waits_unfailed(client: &mut Client, node: &mut StandIn, setup: &str) {
    let until = std::time::Instant::now() + std::time::Duration::from_secs(2);
    while let Some(left) = until.checked_duration_since(std::time::Instant::now()) {
        match node.next(left).await {
            Ok(HubFrame::StartTurn(turn)) => panic!("a turn was sent with nothing to run it on: {}", turn.message.text),
            Ok(HubFrame::Settings(settings)) => node.applied(&settings.id).await,
            Ok(_) => {}
            Err(why) if why.contains("no frame in time") => break,
            Err(why) => panic!("the line closed: {why}"),
        }
    }
    let (row, _) = client.thread(setup);
    assert!(row["queued"][0]["text"].as_str().is_some_and(|text| text.starts_with("Project setup started for ")), "{row}");
    assert!(row["last_turn"].is_null() && row["turn"].is_null() && row["state"] != "running" && row["state"] != "queued", "{row}");
    let notices = client.get("rows", json!({ "kind": "notice" }));
    assert_eq!(notices.as_array().map(Vec::len), Some(0), "{notices}");
}

/// A project made on a new workspace, with no harness connected and no model
/// picked: its setup discussion waits and never fails, through a harness
/// connected with no model of its own yet, and starts by itself once
/// something runs.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_setup_with_nothing_to_run_on_waits_unfailed_and_starts_once_a_model_is_connected() {
    let scratch = Scratch::new("project-setup-nothing");
    let hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    let (laptop, key) = hub.pair("My laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &laptop, &key).await;
    let made = client.done("project.create", json!({ "name": "First project" }));
    let project = made["output"]["row"]["id"].as_str().expect("a project").to_owned();
    let setup = setup_of(&mut client, &project);
    waits_unfailed(&mut client, &mut node, &setup).await;

    client.harness("a-harness");
    waits_unfailed(&mut client, &mut node, &setup).await;

    client.done(
        "model.add",
        json!({ "name": "everyday", "names": { "harnesses": [{ "harness": "a-harness", "name": "everyday" }], "providers": [] }, "efforts": [], "accounts": [] }),
    );
    client.done(
        "account.add",
        json!({ "name": "mine", "provider": "a-provider", "kind": "key", "format": "messages", "address": "https://models.invalid", "credential": "a-key", "models": { "everyday": "everyday" } }),
    );
    let turn = first_turn(&mut node, &setup).await;
    assert!(turn.message.text.starts_with("Project setup started for First project."), "{}", turn.message.text);
}

/// The same wait across a hub's restart, ended by a model picked on the
/// project's Hive, as the app's row over the composer picks one.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_setup_with_nothing_to_run_on_still_waits_after_a_restart_and_starts_once_its_hive_has_a_model() {
    let (_scratch, mut hub, mut client, node) = world("project-setup-nothing-restart").await;
    // The default names a harness only on offer, so nothing resolves for new
    // work, though a model that runs could be picked.
    client.done("harness.add", json!({ "name": "offered-harness", "version": "1", "available": true }));
    client.done("model.add", json!({ "name": "offered", "names": { "harnesses": [{ "harness": "offered-harness", "name": "offered" }], "providers": [] }, "efforts": [], "accounts": [] }));
    client.done("workspace.set_default_model", json!({ "model": "offered", "harness": "offered-harness" }));
    let made = client.done("project.create", json!({ "name": "First project" }));
    let project = made["output"]["row"]["id"].as_str().expect("a project").to_owned();
    let setup = setup_of(&mut client, &project);
    drop((node, client));
    hub.stop();
    hub.start_again();
    let mut client = hub.client();
    let (desk, key) = hub.pair("My desk");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &desk, &key).await;
    waits_unfailed(&mut client, &mut node, &setup).await;

    let hive = hive_of(&mut client, &project);
    client.done("role.update", json!({ "role": hive, "model": "everyday", "harness": "a-harness" }));
    let turn = first_turn(&mut node, &setup).await;
    assert!(turn.message.text.starts_with("Project setup started for First project."), "{}", turn.message.text);
}

/// A new workspace with a harness connected and no model, a node welcomed,
/// and a project made: its setup discussion, waiting. Past `env`, nothing
/// but what a test does starts it: the stale sweep's first look is half a
/// minute off ([`QUICK_START`]).
async fn waiting_setup(name: &str, env: &[(&str, &str)]) -> (Scratch, HubProcess, Client, StandIn, String) {
    let scratch = Scratch::new(name);
    let hub = HubProcess::start(&scratch.dir, env);
    let mut client = hub.client();
    client.harness("a-harness");
    let (laptop, key) = hub.pair("My laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &laptop, &key).await;
    let made = client.done("project.create", json!({ "name": "First project" }));
    let project = made["output"]["row"]["id"].as_str().expect("a project").to_owned();
    let setup = setup_of(&mut client, &project);
    waits_unfailed(&mut client, &mut node, &setup).await;
    (scratch, hub, client, node, setup)
}

/// How soon a change wakes a waiting setup: well before the stale sweep
/// (every 30 s) could have.
const QUICK_START: std::time::Duration = std::time::Duration::from_secs(10);

/// The setup discussion's first turn, on what just changed and not on the
/// stale sweep.
async fn woken_at_once(node: &mut StandIn, setup: &str) {
    let turn = tokio::time::timeout(QUICK_START, first_turn(node, setup)).await.expect("the change starts the setup, not a sweep");
    assert!(turn.message.text.starts_with("Project setup started for First project."), "{}", turn.message.text);
}

/// A harness given a default model names what the setup runs on, though the
/// record lists no model.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_waiting_setup_starts_once_a_harness_is_given_a_default_model() {
    let (_scratch, _hub, mut client, mut node, setup) = waiting_setup("project-setup-harness-default", &[]).await;
    client.done("harness.set", json!({ "harness": "a-harness", "settings": { "models.default": "its-own-model" } }));
    woken_at_once(&mut node, &setup).await;
}

/// The setup discussion itself handed to a model and its harness.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_waiting_setup_starts_once_it_is_handed_a_model() {
    let (_scratch, _hub, mut client, mut node, setup) = waiting_setup("project-setup-handed", &[]).await;
    client.done("thread.handoff", json!({ "thread": setup, "model": "its-own-model", "harness": "a-harness" }));
    woken_at_once(&mut node, &setup).await;
}

/// The only model there is limited as the project is made, and up again once
/// its limit ends: nobody does anything more.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_waiting_setup_starts_once_its_only_model_is_up_again() {
    use pill_record::RecordStore as _;
    let (_scratch, mut hub, client, node) = world("project-setup-model-up").await;
    drop((node, client));
    hub.stop();
    let now = || std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
    let until = now() + 15_000;
    {
        let mut store = pill_record::SqliteStore::open(hub.data.join("record.db")).expect("the stopped hub's record");
        let state = pill_proto::ModelState::Limited { until: Some(until) };
        let limited = pill_proto::Command::HubModelState(pill_proto::command::ModelStateSet { model: "everyday".into(), state });
        store.apply(&pill_proto::Envelope::new("a-limit", pill_proto::Actor::Hub, limited), now()).expect("the model, limited");
    }
    hub.start_again();
    let mut client = hub.client();
    let (desk, key) = hub.pair("My desk");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &desk, &key).await;
    let made = client.done("project.create", json!({ "name": "First project" }));
    let project = made["output"]["row"]["id"].as_str().expect("a project").to_owned();
    let setup = setup_of(&mut client, &project);
    waits_unfailed(&mut client, &mut node, &setup).await;
    assert!(now() < until, "the project was made, and waited, within the limit");

    tokio::time::sleep(std::time::Duration::from_millis((until - now()).max(0) as u64)).await;
    woken_at_once(&mut node, &setup).await;
}

/// A model its Hive is given with no event the hub hears of (written behind
/// its back): the stale sweep finds it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_waiting_setup_is_looked_at_again_by_every_sweep() {
    // A sweep a quarter of the ghost-turn wait apart: every 2 s.
    let (_scratch, hub, mut client, mut node, setup) = waiting_setup("project-setup-swept", &[("PILL_HUB_GHOST_TURN_MS", "8000")]).await;
    // Swept more than once by now, and held still.
    waits_unfailed(&mut client, &mut node, &setup).await;
    waits_unfailed(&mut client, &mut node, &setup).await;
    let project = client.thread(&setup).0["project"].as_str().expect("its project").to_owned();
    let hive = hive_of(&mut client, &project);
    let db = rusqlite::Connection::open(hub.data.join("record.db")).unwrap();
    db.busy_timeout(std::time::Duration::from_secs(10)).unwrap();
    let changed = db.execute("UPDATE r_role SET body = json_set(body, '$.model', 'its-own-model', '$.harness', 'a-harness') WHERE id = ?1", [&hive]).unwrap();
    assert_eq!(changed, 1, "{hive}");
    let turn = first_turn(&mut node, &setup).await;
    assert!(turn.message.text.starts_with("Project setup started for First project."), "{}", turn.message.text);
}

/// A message queued behind the waiting opening is never held in silence with
/// it: its sender is told nothing can run it, once, and both go as soon as
/// something does.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_message_sent_to_a_waiting_setup_is_answered_not_held() {
    let (_scratch, _hub, mut client, mut node, setup) = waiting_setup("project-setup-message", &[]).await;
    client.done("thread.send", json!({ "thread": setup, "text": "It is a client's website" }));
    let row = wait("the refusal", QUICK_START, || {
        let (row, _) = client.thread(&setup);
        (row["last_turn"]["how"] == "failed" && row["state"] != "running").then_some(row)
    });
    assert_eq!(row["last_turn"]["reason"], "there is no model to run it on. Connect a harness or pick a model", "{row}");
    let queued = row["queued"].as_array().expect("its queue");
    assert!(queued.iter().any(|message| message["text"] == "It is a client's website"), "the message is kept: {row}");
    // Posted just after the turn is ended: not there yet, maybe, as the row
    // first says it failed.
    let refusals = wait("the refusal notice", QUICK_START, || {
        let notices = client.get("rows", json!({ "kind": "notice" }));
        let said = notices.as_array().expect("notices").iter().filter_map(|notice| notice["row"]["text"].as_str());
        let refusals: Vec<String> = said.filter(|text| text.contains("could not start: there is no model to run it on. Connect a harness or pick a model.")).map(str::to_owned).collect();
        (!refusals.is_empty()).then_some(refusals)
    });
    assert_eq!(refusals.len(), 1, "{refusals:?}");

    let project = client.thread(&setup).0["project"].as_str().expect("its project").to_owned();
    let hive = hive_of(&mut client, &project);
    client.done("role.update", json!({ "role": hive, "model": "its-own-model", "harness": "a-harness" }));
    first_turn(&mut node, &setup).await;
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
