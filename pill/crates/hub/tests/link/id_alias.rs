//! B95: a thread's tools take the `id` that `job_start` and `page_create`
//! answer with where they name a job or a page (`job_output`, `job_stop`,
//! `page_read`, `page_add_version`), through the hub's own tool calls:
//! `Tools::run`, its reads and its commands. Naming it twice (`job` and
//! `id` both) is refused, and so is a key `job_output` does not take
//! (`offset`, `tail_bytes`).
//!
//! Run with `cargo test -p pill-hub --test link id_alias::`.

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

/// Calls a tool as a thread: its answer, or why it was refused.
async fn call(node: &mut StandIn, call: &str, thread: &ThreadId, name: &str, arguments: Value) -> Result<Value, String> {
    node.send(&NodeFrame::ToolCall(ToolCallFrame { call: call.into(), thread: thread.clone(), tool: name.into(), arguments, at: now_ms() })).await;
    let result = node.until("the tool's result", |frame| result_of(frame).filter(|result| result.call == call)).await;
    match result.error {
        Some(why) => Err(why),
        None => Ok(serde_json::from_str(&result.content).expect("a tool answers JSON")),
    }
}

/// Calls a tool as a thread; the answer must be no refusal.
async fn tool(node: &mut StandIn, id: &str, thread: &ThreadId, name: &str, arguments: Value) -> Value {
    call(node, id, thread, name, arguments).await.unwrap_or_else(|why| panic!("{name}: {why}"))
}

/// A thread of the project, started on the node and ready to call tools.
async fn worker(client: &mut Client, node: &mut StandIn, project: &str, title: &str) -> ThreadId {
    let thread = client.created("thread.create", json!({ "title": title, "project": project, "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Build it" }));
    let turn: StartTurn = node
        .until("a turn", |frame| match frame {
            HubFrame::StartTurn(turn) if turn.thread == tid => Some(turn.clone()),
            _ => None,
        })
        .await;
    node.applied(&turn.id).await;
    node.send(&NodeFrame::Entry(mark_piece(&tid, 1, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, &tid, 1)).await;
    tid
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_threads_tools_take_the_id_job_start_and_page_create_answer_with() {
    let scratch = Scratch::new("id-alias");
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
    let me = worker(&mut member, &mut node, &project, "Builder").await;

    // A page made by the thread, read and added to by the `id` it was given.
    let made = tool(&mut node, "p1", &me, "page_create", json!({ "title": "plan.md", "kind": "markdown", "content": "# Plan" })).await;
    let page = made["output"]["row"]["id"].as_str().unwrap_or_else(|| panic!("no page id: {made}")).to_owned();
    let read = tool(&mut node, "p2", &me, "page_read", json!({ "id": page })).await;
    assert_eq!(read["page"]["id"], page.as_str(), "{read}");
    assert_eq!(read["content"], "# Plan", "{read}");
    tool(&mut node, "p3", &me, "page_add_version", json!({ "id": page, "content": "# Plan, v2" })).await;
    let read = tool(&mut node, "p4", &me, "page_read", json!({ "page": page })).await;
    assert_eq!((read["version"].as_u64(), read["content"].as_str()), (Some(2), Some("# Plan, v2")), "{read}");
    let first = tool(&mut node, "p5", &me, "page_read", json!({ "id": page, "version": 1 })).await;
    assert_eq!(first["content"], "# Plan", "{first}");
    let twice = call(&mut node, "p6", &me, "page_read", json!({ "page": page, "id": page })).await;
    assert!(twice.as_ref().is_err_and(|why| why.contains("duplicate field")), "both keys: {twice:?}");

    // A job of the thread, read and stopped by its `id`.
    let job = member.created("job.start", json!({ "thread": me, "command": "sleep 100" }));
    let out = tool(&mut node, "j1", &me, "job_output", json!({ "id": job })).await;
    assert_eq!(out["job"], job.as_str(), "{out}");
    assert_eq!(out["thread"], me.as_str(), "{out}");
    let twice = call(&mut node, "j2", &me, "job_output", json!({ "job": job, "id": job })).await;
    assert!(twice.as_ref().is_err_and(|why| why.contains("duplicate field")), "both keys: {twice:?}");
    // A guessed key is refused by name, not dropped to answer from byte 0.
    for (id, key, at) in [("j2a", "offset", 5000), ("j2b", "tail_bytes", 9000)] {
        let guessed = call(&mut node, id, &me, "job_output", json!({ "job": job, key: at })).await;
        assert!(
            guessed.as_ref().is_err_and(|why| why.contains(&format!("unknown field `{key}`")) && why.contains("`job`") && why.contains("`after`")),
            "{key}: {guessed:?}"
        );
    }
    let stopped = tool(&mut node, "j3", &me, "job_stop", json!({ "id": job })).await;
    assert!(stopped.get("output").is_some(), "{stopped}");
    let again = tool(&mut node, "j4", &me, "job_output", json!({ "job": job })).await;
    assert_eq!(again["job"], job.as_str(), "{again}");
}
