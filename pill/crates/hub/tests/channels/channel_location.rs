//! Live location on a channel: the latest location someone shares with a
//! line (`channel_location`, a read) and a request that they share it
//! (`channel_location_request`), each 1:1 only, offered only where the
//! line's plugin does it, and lazy: found with `tool_find` and run with
//! `tool_run`, never in a core list. The owner's own assistant reads and
//! asks for the member's location without asking them first; a request that went is
//! recorded as delivered, and one told again after a restart is answered
//! by what became of it.
//!
//! The plugin is the legacy webhook fixture
//! (`crates/plugin/tests/fixtures/webhook-channel`), copied,
//! declaring `location_read` and `location_request` 1:1, with `location`
//! answering a fix (none for `@nobody`) and `request_location` taking the
//! request, each writing down what it was asked in its own data folder. It
//! needs `node` on the machine, as the plugin crate's tests do.
//!
//! Run with `cargo test -p pill-hub --test channels channel_location::`.

use crate::common;

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use common::*;
use pill_plugin::manifest::Package;
use pill_proto::wire::{HubFrame, NodeFrame, StartTurn, ToolCallFrame, ToolResult};
use pill_proto::{PluginSource, ThreadId};
use serde_json::{json, Value};

const SECRET: &str = "a-webhook-secret";
const LINE: &str = "Example line";
const PATH: &str = "/hooks/Example%20line";

/// The legacy webhook fixture, copied: `location` and `request_location` added, each
/// call written down as a line of `location.jsonl`; with `locates` the
/// manifest declares both 1:1.
fn package(dir: &Path, locates: bool) -> PathBuf {
    let from = Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugin/tests/fixtures/webhook-channel");
    let to = dir.join("example-channel");
    std::fs::create_dir_all(&to).unwrap();
    std::fs::copy(from.join("icon.svg"), to.join("icon.svg")).unwrap();
    let main = std::fs::read_to_string(from.join("main.mjs")).unwrap();
    let patched = main.replacen("import { createWriteStream,", "import { appendFileSync, createWriteStream,", 1).replacen(
        "  async resolve({ address }) {",
        concat!(
            "  async location({ to }) {\n",
            "    appendFileSync(`${config.data_dir}/location.jsonl`, JSON.stringify({ method: \"location\", to }) + \"\\n\");\n",
            "    if (to.address === \"@nobody\") return { state: \"not_shared\" };\n",
            "    return { state: \"shared_with_fix\", location: { latitude: 25.2048, longitude: 55.2708, accuracy: 12, at: 1797132600000 } };\n",
            "  },\n",
            "  async request_location({ to }) {\n",
            "    appendFileSync(`${config.data_dir}/location.jsonl`, JSON.stringify({ method: \"request_location\", to }) + \"\\n\");\n",
            "    return { requested: true, id: \"loc-1\" };\n",
            "  },\n",
            "  async resolve({ address }) {",
        ),
        1,
    );
    for patch in ["appendFileSync, createWriteStream", "async location({ to })", "async request_location({ to })"] {
        assert!(patched.contains(patch), "the fixture was patched: {patch}");
    }
    std::fs::write(to.join("main.mjs"), patched).unwrap();
    let mut manifest: Value = serde_json::from_str(&std::fs::read_to_string(from.join("pill-plugin.json")).unwrap()).unwrap();
    for field in manifest["auth"].as_array_mut().unwrap() {
        if field["kind"] == "webhook_secret" {
            field["verify"] = json!({ "header": "x-secret", "scheme": "equals" });
        }
    }
    if locates {
        for feature in ["location_read", "location_request"] {
            manifest["capabilities"]["features"]["direct"].as_array_mut().unwrap().push(json!(feature));
        }
    }
    std::fs::write(to.join("pill-plugin.json"), manifest.to_string()).unwrap();
    to
}

fn post(address: &str, body: &Value) -> u16 {
    let body = body.to_string();
    let mut stream = std::net::TcpStream::connect(address).unwrap();
    let request = format!(
        "POST {PATH} HTTP/1.1\r\nHost: {address}\r\nContent-Type: application/json\r\nx-secret: {SECRET}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(request.as_bytes()).unwrap();
    let mut answer = String::new();
    let _ = stream.read_to_string(&mut answer);
    answer.split_whitespace().nth(1).and_then(|code| code.parse().ok()).unwrap_or(0)
}

/// Every location call the plugin was asked, in order.
fn asked(data: &Path) -> Vec<Value> {
    let Ok(folders) = std::fs::read_dir(data.join("channels")) else { return Vec::new() };
    let mut out = Vec::new();
    for folder in folders.flatten() {
        let Ok(lines) = std::fs::read_to_string(folder.path().join("location.jsonl")) else { continue };
        out.extend(lines.lines().map(|line| serde_json::from_str::<Value>(line).unwrap()));
    }
    out
}

fn turn_of(frame: &HubFrame) -> Option<StartTurn> {
    match frame {
        HubFrame::StartTurn(turn) => Some(turn.clone()),
        _ => None,
    }
}

fn result_of(frame: &HubFrame) -> Option<ToolResult> {
    match frame {
        HubFrame::ToolResult(result) => Some(result.clone()),
        _ => None,
    }
}

fn call(call: &str, thread: &ThreadId, tool: &str, arguments: Value) -> NodeFrame {
    NodeFrame::ToolCall(ToolCallFrame { call: call.into(), thread: thread.clone(), tool: tool.into(), arguments, at: now_ms() })
}

/// A tool run through `tool_run`, as a thread on the tiered surface runs a
/// tool it is not listed.
fn run(id: &str, thread: &ThreadId, tool: &str, args: Value) -> NodeFrame {
    call(id, thread, pill_hub::tools::TOOL_RUN, json!({ "name": tool, "args": args }))
}

async fn answer(node: &mut StandIn, frame: NodeFrame) -> ToolResult {
    node.send(&frame).await;
    node.until("the tool's result", result_of).await
}

fn content(result: &ToolResult) -> Value {
    serde_json::from_str(&result.content).unwrap_or(Value::Null)
}

/// A hub with the line (the owner's assistant line) and Dana on it, its
/// node paired, and the owner's first message's turn.
struct Started {
    _scratch: Scratch,
    hub: HubProcess,
    client: Client,
    node: StandIn,
    node_id: String,
    node_key: String,
    hooks: String,
    thread: ThreadId,
    offered: Vec<String>,
}

async fn start_line(name: &str, locates: bool) -> Started {
    let scratch = Scratch::new(name);
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_HOOKS", "127.0.0.1:0"), ("PILL_HUB_HOOKS_URL", "https://hub.example"), ("PILL_HUB_HARNESS", "a-harness")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, node_key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &node_key).await;
    client.get("secret", json!({ "name": "example/token", "value": "a-token" }));
    client.get("secret", json!({ "name": "example/webhook", "value": SECRET }));
    let dir = package(&scratch.dir, locates);
    let install = pill_hub::channels::install_of(&Package::open(&dir).unwrap(), PluginSource::File { path: dir.display().to_string() }).unwrap();
    assert_eq!(install.offers.does(false, "location_read") && install.offers.does(false, "location_request"), locates, "{:?}", install.offers);
    assert!(!install.offers.does(true, "location_read") && !install.offers.does(true, "location_request"), "never in a group: {:?}", install.offers);
    client.done("plugin.install", serde_json::to_value(&install).unwrap());
    client.done(
        "channel.add",
        json!({
            "name": LINE,
            "plugin": "dev.example.channel",
            "assistant": true,
            "member_address": { "kind": "username", "address": "@owner" },
            "secrets": [{ "name": "token", "secret_ref": "example/token" }, { "name": "webhook", "secret_ref": "example/webhook" }]
        }),
    );
    client.created("contact.add", json!({ "name": "Dana", "addresses": [{ "channel": LINE, "address": "@dana", "kind": "username" }] }));
    let hooks = wait("the webhook listener", SOON, || std::fs::read_to_string(hub.data.join(pill_hub::HOOKS_ADDRESS_FILE)).ok());
    wait("the channel, running", SOON, || {
        let mut stream = std::net::TcpStream::connect(&hooks).ok()?;
        let request = format!("POST {PATH} HTTP/1.1\r\nHost: {hooks}\r\nx-secret: not-it\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}");
        stream.write_all(request.as_bytes()).ok()?;
        let mut answer = String::new();
        let _ = stream.read_to_string(&mut answer);
        answer.contains(" 401 ").then_some(())
    });
    assert_eq!(post(&hooks, &json!({ "type": "message", "from": "@owner", "text": "Where am I?", "id": "m1" })), 200);
    let mut offered = Vec::new();
    let turn = node
        .until("the member's message as a turn", |frame| {
            if let HubFrame::Tools(order) = frame {
                offered = order.tools.iter().map(|tool| tool.name.clone()).collect();
            }
            turn_of(frame)
        })
        .await;
    let thread = turn.thread.clone();
    node.applied(&turn.id).await;
    node.send(&NodeFrame::Entry(mark_piece(&thread, 1, started()))).await;
    Started { _scratch: scratch, hub, client, node, node_id, node_key, hooks, thread, offered }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_owners_assistant_reads_and_asks_for_his_location_where_the_line_does_it() {
    let Started { _scratch, mut hub, mut client, mut node, node_id, node_key, hooks, thread: id, offered } = start_line("channel-location", true).await;
    // Lazy: never listed up front, found with `tool_find` in the channel family.
    for tool in ["channel_location", "channel_location_request"] {
        assert!(!offered.iter().any(|name| name == tool), "{tool} is never in a core list: {offered:?}");
    }
    let found = answer(&mut node, call("f1", &id, pill_hub::tools::TOOL_FIND, json!({ "query": "location", "family": "channel" }))).await;
    assert_eq!(found.error, None, "{found:?}");
    for tool in ["channel_location", "channel_location_request"] {
        assert!(found.content.contains(tool), "{tool} is found: {}", found.content);
    }

    // The member's own location, read by default: no ask, the fix as the line gave it.
    let read = answer(&mut node, run("c1", &id, "channel_location", json!({}))).await;
    assert_eq!(read.error, None, "{read:?}");
    let said = content(&read);
    let result = if said.get("result").is_some() { said["result"].clone() } else { said.clone() };
    assert_eq!(result["channel"], json!(LINE), "{said}");
    assert_eq!(result["to"]["address"], json!("@owner"), "{said}");
    assert_eq!(result["state"], json!("shared_with_fix"), "{said}");
    assert_eq!(result["location"], json!({ "latitude": 25.2048, "longitude": 55.2708, "accuracy": 12.0, "at": 1797132600000_i64 }), "{said}");
    // A request that the member share it: it goes now, once, recorded as delivered.
    let requested = answer(&mut node, run("c2", &id, "channel_location_request", json!({ "to": "member" }))).await;
    assert_eq!(requested.error, None, "{requested:?}");
    assert_eq!(content(&requested)["output"]["kind"], json!("channel_location_requested"), "{requested:?}");
    let calls = asked(&hub.data);
    let methods: Vec<&str> = calls.iter().map(|one| one["method"].as_str().unwrap_or_default()).collect();
    assert_eq!(methods, ["location", "request_location"], "{calls:?}");
    assert!(calls.iter().all(|one| one["to"]["address"] == "@owner"), "{calls:?}");
    let delivered = client.events().into_iter().filter(|event| event["kind"] == "channel.delivered").count();
    assert_eq!(delivered, 1, "the request");
    assert_eq!(client.events().into_iter().filter(|event| event["kind"] == "channel.location_requested").count(), 1);

    // Dana, asked for by name from the assistant thread: asked of the member first, nothing sent.
    let outside = answer(&mut node, run("c3", &id, "channel_location_request", json!({ "to": "Dana" }))).await;
    assert_eq!(content(&outside)["output"]["kind"], json!("raised"), "{outside:?}");
    assert_eq!(asked(&hub.data).len(), 2, "nothing more went");
    let _ = hooks;

    // The hub restarts and the node tells its request again: answered by
    // what became of it, and it does not go twice.
    node.close().await;
    hub.stop();
    hub.start_again();
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &node_key).await;
    let again = answer(&mut node, run("c2", &id, "channel_location_request", json!({ "to": "member" }))).await;
    assert_eq!(again.error, None, "it went: {again:?}");
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(asked(&hub.data).len(), 2, "nothing went out again");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_line_that_does_no_location_offers_neither_tool() {
    let Started { _scratch, hub: _hub, client: _client, mut node, thread: id, offered, .. } = start_line("channel-location-none", false).await;
    assert!(!offered.iter().any(|name| name.starts_with("channel_location")), "{offered:?}");
    let found = answer(&mut node, call("f1", &id, pill_hub::tools::TOOL_FIND, json!({ "query": "location", "family": "channel" }))).await;
    assert!(!found.content.contains("channel_location"), "never found where no line does it: {}", found.content);
    for tool in ["channel_location", "channel_location_request"] {
        let refused = answer(&mut node, run(tool, &id, tool, json!({}))).await;
        assert!(refused.error.is_some(), "{tool}: {refused:?}");
    }
}
