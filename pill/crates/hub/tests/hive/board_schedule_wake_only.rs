//! A `wake_only` board schedule set through a thread's tools with no
//! channel or thread, read back through the hub's `board.schedules`: the
//! member and the project's threads see it; an outside caller sees it only
//! with a board-wide (`*`) `read` grant, as only those cover a wake that
//! posts nowhere.
//!
//! The CLI sets one too: `pill board schedule --wake-only <body> --in ...`
//! as a thread, with no channel or thread named.
//!
//! Run with `cargo test -p pill-hub --test hive board_schedule_wake_only::`.

use crate::common;

use std::sync::Arc;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::wire::{HubFrame, NodeFrame, StartTurn, ToolCallFrame, ToolResult};
use pill_proto::{IdGen, NodeId, ThreadId};
use serde_json::{json, Value};

const NODE_KEY: &str = "the-key-this-node-was-given";

fn result_of(frame: &HubFrame) -> Option<ToolResult> {
    match frame {
        HubFrame::ToolResult(result) => Some(result.clone()),
        _ => None,
    }
}

/// Calls a tool as a thread; the answer must be no refusal.
async fn tool(node: &mut StandIn, call: &str, thread: &ThreadId, name: &str, arguments: Value) -> Value {
    node.send(&NodeFrame::ToolCall(ToolCallFrame { call: call.into(), thread: thread.clone(), tool: name.into(), arguments, at: now_ms() })).await;
    let result = node.until("the tool's result", result_of).await;
    assert_eq!(result.error, None, "{name}: {result:?}");
    serde_json::from_str(&result.content).expect("a tool answers JSON")
}

/// A thread of the project, started on the node and ready to call tools,
/// with its turn's token.
async fn worker(client: &mut Client, node: &mut StandIn, project: &str, title: &str) -> (ThreadId, String) {
    let thread = client.created("thread.create", json!({ "title": title, "project": project, "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Check CI in a while" }));
    let turn: StartTurn = node
        .until("a turn", |frame| match frame {
            HubFrame::StartTurn(turn) if turn.thread == tid => Some(turn.clone()),
            _ => None,
        })
        .await;
    node.applied(&turn.id).await;
    node.send(&NodeFrame::Entry(mark_piece(&tid, 1, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, &tid, 1)).await;
    (tid, turn.token)
}

fn ids(listed: &Value) -> Vec<String> {
    listed["schedules"].as_array().unwrap_or_else(|| panic!("no schedules: {listed}")).iter().map(|s| s["id"].as_str().unwrap().to_owned()).collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_wake_that_posts_nowhere_lists_for_the_member_and_threads_and_board_wide_readers_only() {
    let scratch = Scratch::new("board-wake-only");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(now_ms()));
    let config = Config::at(&data);
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let node_id: NodeId = IdGen::new().id(1);
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    member.done("node.pair", json!({ "id": node_id, "name": "the machine", "public_key": pill_hub::keys::digest(NODE_KEY) }));
    member.harness("a-harness");
    let (project, _) = member.project_with("Spring launch", json!({ "harness": "a-harness" }));
    let (mut node, _) = StandIn::welcomed(&format!("ws://{}", hub.node_address()), node_id.as_str(), NODE_KEY).await;
    let (me, _) = worker(&mut member, &mut node, &project, "Follower").await;
    let (peer, _) = worker(&mut member, &mut node, &project, "Peer").await;

    let set = tool(&mut node, "c1", &me, "board_schedule", json!({ "body": "check CI", "wake_only": true, "in": 300 })).await;
    let id = set["output"]["board"]["row"].as_str().unwrap_or_else(|| panic!("no schedule id: {set}")).to_owned();
    assert!(id.starts_with("bsc_"), "{set}");

    // The member and every thread of the project see it.
    let listed = member.get("read", json!({ "name": "board.schedules", "args": { "project": project } }));
    assert_eq!(ids(&listed), [id.as_str()], "{listed}");
    assert_eq!(listed["schedules"][0]["path"], "", "{listed}");
    let mine = tool(&mut node, "c2", &me, "board_schedules", json!({ "mine": true })).await;
    assert_eq!(ids(&mine), [id.as_str()], "{mine}");
    let seen = tool(&mut node, "c3", &peer, "board_schedules", json!({})).await;
    assert_eq!(ids(&seen), [id.as_str()], "{seen}");

    // An outside caller reading only `ci/` does not; with `*` read it does.
    member.done("board.grant_set", json!({ "project": project, "principal": { "kind": "outside", "name": "ci" }, "pattern": "ci/", "perms": ["read", "post"] }));
    let mut ci = Client::connect(&hub.config.socket, json!({ "kind": "outside", "name": "ci", "key": hub.keys.local_key() }));
    let hidden = ci.get("read", json!({ "name": "board.schedules", "args": { "project": project } }));
    assert!(ids(&hidden).is_empty(), "{hidden}");
    member.done("board.grant_set", json!({ "project": project, "principal": { "kind": "outside", "name": "ci" }, "pattern": "*", "perms": ["read"] }));
    let shown = ci.get("read", json!({ "name": "board.schedules", "args": { "project": project } }));
    assert_eq!(ids(&shown), [id.as_str()], "{shown}");
}

/// Wave 21A: many schedules on one board. A thread reads its own first,
/// under the cap, told how many were left off and of `mine: true`; the
/// member reads every one, as the record orders them, and nothing more.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_thread_reads_its_own_schedules_first_under_the_cap_and_the_member_reads_all() {
    let scratch = Scratch::new("board-schedules-capped");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(now_ms()));
    let config = Config::at(&data);
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let node_id: NodeId = IdGen::new().id(1);
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    member.done("node.pair", json!({ "id": node_id, "name": "the machine", "public_key": pill_hub::keys::digest(NODE_KEY) }));
    member.harness("a-harness");
    let (project, _) = member.project_with("Spring launch", json!({ "harness": "a-harness" }));
    let (mut node, _) = StandIn::welcomed(&format!("ws://{}", hub.node_address()), node_id.as_str(), NODE_KEY).await;
    let (me, _) = worker(&mut member, &mut node, &project, "Follower").await;
    let (peer, _) = worker(&mut member, &mut node, &project, "Peer").await;

    // The caller's is the oldest, and the last to go off.
    let set = tool(&mut node, "s0", &me, "board_schedule", json!({ "body": "mine", "wake_only": true, "in": 9000 })).await;
    let own = set["output"]["board"]["row"].as_str().unwrap_or_else(|| panic!("no schedule id: {set}")).to_owned();
    for n in 1..=12 {
        tool(&mut node, &format!("s{n}"), &peer, "board_schedule", json!({ "body": "w".repeat(600), "wake_only": true, "in": 300 + n })).await;
    }

    let seen = tool(&mut node, "r1", &me, "board_schedules", json!({})).await;
    let kept = ids(&seen);
    assert_eq!(kept[0], own, "{seen}");
    assert!(seen.to_string().len() <= pill_hub::projection::AGENT_READ_BYTE_CAP, "{} B", seen.to_string().len());
    assert_eq!((seen["total"].as_u64(), seen["remaining"].as_u64()), (Some(13), Some(13 - kept.len() as u64)), "{seen}");
    assert!(seen["note"].as_str().is_some_and(|note| note.contains("`mine: true`")), "{seen}");
    let mine = tool(&mut node, "r2", &me, "board_schedules", json!({ "mine": true })).await;
    assert_eq!(ids(&mine), [own.as_str()], "{mine}");
    assert!(["total", "remaining", "note"].iter().all(|key| mine.get(*key).is_none()), "{mine}");

    let all = member.get("read", json!({ "name": "board.schedules", "args": { "project": project } }));
    let listed = ids(&all);
    assert_eq!((listed.len(), listed.last()), (13, Some(&own)), "{all}");
    assert!(["total", "remaining", "note"].iter().all(|key| all.get(*key).is_none()), "{all}");
}

/// `pill-hub board schedule --wake-only <body>`: a thread sets a wake that
/// posts nowhere from its shell, and its answer names the CLI's cancel.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_cli_sets_a_wake_with_no_channel_or_thread() {
    let scratch = Scratch::new("board-wake-only-cli");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(now_ms()));
    let config = Config::at(&data);
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let node_id: NodeId = IdGen::new().id(1);
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    member.done("node.pair", json!({ "id": node_id, "name": "the machine", "public_key": pill_hub::keys::digest(NODE_KEY) }));
    member.harness("a-harness");
    let (project, _) = member.project_with("Spring launch", json!({ "harness": "a-harness" }));
    let (mut node, _) = StandIn::welcomed(&format!("ws://{}", hub.node_address()), node_id.as_str(), NODE_KEY).await;
    let (me, token) = worker(&mut member, &mut node, &project, "Follower").await;

    let run = |words: Vec<String>| {
        let socket = hub.config.socket.clone();
        let data = data.clone();
        tokio::task::spawn_blocking(move || {
            std::process::Command::new(env!("CARGO_BIN_EXE_pill-hub"))
                .args(words)
                .args(["--json", "--data"])
                .arg(&data)
                .arg("--socket")
                .arg(&socket)
                .env_remove("PILL_THREAD")
                .env_remove("PILL_THREAD_TOKEN")
                .env_remove("PILL_PROJECT")
                .env_remove("PILL_HUB_SOCKET")
                // A lowered stack is for this test's threads, not the CLI's.
                .env_remove("RUST_MIN_STACK")
                .output()
                .expect("pill-hub runs")
        })
    };
    let words = |line: &[&str]| line.iter().map(|w| w.to_string()).chain(["--as-thread".to_owned(), token.clone()]).collect::<Vec<_>>();
    let out = run(words(&["board", "schedule", "--wake-only", "check CI", "--in", "5m"])).await.unwrap();
    let said = String::from_utf8_lossy(&out.stdout).into_owned();
    assert!(out.status.success(), "{said}\n{}", String::from_utf8_lossy(&out.stderr));
    let answer: Value = serde_json::from_str(said.trim()).unwrap_or_else(|e| panic!("{e}: {said}"));
    let id = answer["result"]["output"]["board"]["row"].as_str().unwrap_or_else(|| panic!("no schedule id: {answer}")).to_owned();
    assert!(id.starts_with("bsc_"), "{answer}");
    assert_eq!(answer["result"]["output"]["board"]["next"], json!([format!("pill board cancel {id}")]), "{answer}");

    let listed = member.get("read", json!({ "name": "board.schedules", "args": { "project": project } }));
    assert_eq!(ids(&listed), [id.as_str()], "{listed}");
    let row = &listed["schedules"][0];
    assert_eq!((row["path"].clone(), row["wake_only"].clone(), row["body"].clone(), row["by"].clone()), (json!(""), json!(true), json!("check CI"), json!(me.as_str())), "{listed}");
    assert!(row.get("thread_seq").is_none_or(Value::is_null), "{listed}");

    // The hint runs: the CLI's cancel ends it.
    let out = run(words(&["board", "cancel", &id])).await.unwrap();
    assert!(out.status.success(), "{}\n{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    let listed = member.get("read", json!({ "name": "board.schedules", "args": { "project": project } }));
    assert!(ids(&listed).is_empty(), "{listed}");
}
