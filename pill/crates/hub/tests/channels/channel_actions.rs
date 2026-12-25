//! What a thread does to its own messages on a line beyond sending them,
//! and how the member pairs a line: choices under a message
//! (`channel_send` with `choices`, sent as the plugin's buttons), the
//! provider's ids of what went out given back (`message_ids`), an edit
//! (`channel_edit`) and a message taken back (`channel_unsend`) of only
//! those, each offered only where the line's plugin does it; and pairing
//! (`channel.pair_start`, `channel.pair_finish`), whose result is kept on
//! the channel and the owner contact: the member's own, and a thread's
//! (`channel_pair_*`, TP-3) asked of him first, its poll answered by the hub.
//!
//! The plugin is the legacy webhook fixture
//! (`crates/plugin/tests/fixtures/webhook-channel`), copied,
//! declaring buttons, edits, deletes and pairing 1:1, with its `send`,
//! `edit` and `delete` writing down what they were asked in its own data
//! folder. It needs `node` on the machine, as the plugin crate's tests do.
//!
//! Run with `cargo test -p pill-hub --test channels channel_actions::`.

use crate::common;

use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use common::*;
use pill_plugin::manifest::Package;
use pill_proto::wire::{HubFrame, NodeFrame, StartTurn, ToolCallFrame, ToolResult};
use pill_proto::{PluginSource, ThreadId};
use serde_json::{json, Value};

const SECRET: &str = "a-webhook-secret";
const LINE: &str = "Example line";
const PATH: &str = "/hooks/Example%20line";

/// The legacy webhook fixture, copied: buttons, edits and deletes declared 1:1 and
/// pairing offered; each send, edit and delete written down as a line of
/// `calls.jsonl`, a send answered with an id made from its key. Its
/// `pair_finish` waits (10 s at a time) for a claim the test writes as
/// `claim.json` in its data folder, as a bot waits for `/start`.
fn package(dir: &Path) -> PathBuf {
    let from = Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugin/tests/fixtures/webhook-channel");
    let to = dir.join("example-channel");
    std::fs::create_dir_all(&to).unwrap();
    std::fs::copy(from.join("icon.svg"), to.join("icon.svg")).unwrap();
    let main = std::fs::read_to_string(from.join("main.mjs")).unwrap();
    let handlers = concat!(
        "const handlers = {\n",
        "  async edit(params) { appendFileSync(`${config.data_dir}/calls.jsonl`, JSON.stringify({ method: \"edit\", ...params }) + \"\\n\"); return {}; },\n",
        "  async delete(params) { appendFileSync(`${config.data_dir}/calls.jsonl`, JSON.stringify({ method: \"delete\", ...params }) + \"\\n\"); return {}; },\n",
        "  async pair_start() { return { show: { kind: \"link\", value: \"https://pair.example/start?nonce=n-1\", code: \"/start n-1\" } }; },\n",
        "  async pair_finish() { const file = `${config.data_dir}/claim.json`; for (let i = 0; i < 100; i++) { try { const claim = readFileSync(file, \"utf8\"); unlinkSync(file); return JSON.parse(claim); } catch {} await new Promise((done) => setTimeout(done, 100)); } return { paired: false }; },\n",
    );
    let patched = main
        .replacen("import { createWriteStream,", "import { appendFileSync, unlinkSync, createWriteStream,", 1)
        .replacen("const handlers = {\n", handlers, 1)
        .replacen(
            "    const target = conversation?.kind === \"group\" ? conversation.key : to.address;",
            "    if (!parts.every((part) => part.kind === \"typing\")) appendFileSync(`${config.data_dir}/calls.jsonl`, JSON.stringify({ method: \"send\", to, parts, conversation: conversation ?? null, buttons: arguments[0].buttons ?? [], idempotency_key: idempotency_key ?? null }) + \"\\n\");\n    const target = conversation?.kind === \"group\" ? conversation.key : to.address;",
            1,
        )
        .replacen("    const id = `example-${Date.now()}`;", "    const id = idempotency_key ? `out-${idempotency_key}` : `example-${Date.now()}`;", 1);
    for patch in ["appendFileSync, unlinkSync, createWriteStream", "async pair_finish", "method: \"send\"", "`out-${idempotency_key}`"] {
        assert!(patched.contains(patch), "the fixture was patched: {patch}");
    }
    std::fs::write(to.join("main.mjs"), patched).unwrap();
    let mut manifest: Value = serde_json::from_str(&std::fs::read_to_string(from.join("pill-plugin.json")).unwrap()).unwrap();
    for field in manifest["auth"].as_array_mut().unwrap() {
        if field["kind"] == "webhook_secret" {
            field["verify"] = json!({ "header": "x-secret", "scheme": "equals" });
        }
    }
    manifest["features"] = json!(["pairing"]);
    for feature in ["buttons", "edit", "delete"] {
        manifest["capabilities"]["features"]["direct"].as_array_mut().unwrap().push(json!(feature));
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

/// Every call the plugin wrote down, in order.
fn calls(data: &Path) -> Vec<Value> {
    let Ok(folders) = std::fs::read_dir(data.join("channels")) else { return Vec::new() };
    let mut out = Vec::new();
    for folder in folders.flatten() {
        let Ok(lines) = std::fs::read_to_string(folder.path().join("calls.jsonl")) else { continue };
        out.extend(lines.lines().map(|line| serde_json::from_str::<Value>(line).unwrap()));
    }
    out
}

fn of(data: &Path, method: &str) -> Vec<Value> {
    calls(data).into_iter().filter(|call| call["method"] == method).collect()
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

async fn answer(node: &mut StandIn, frame: NodeFrame) -> ToolResult {
    node.send(&frame).await;
    node.until("the tool's result", result_of).await
}

fn output(result: &ToolResult) -> Value {
    let content: Value = serde_json::from_str(&result.content).unwrap_or(Value::Null);
    content["output"].clone()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_thread_sends_choices_and_edits_or_takes_back_only_its_own_and_the_member_pairs() {
    let scratch = Scratch::new("channel-actions");
    let hub = HubProcess::start(&scratch.dir, &[FULL_SURFACE, ("PILL_HUB_HOOKS", "127.0.0.1:0"), ("PILL_HUB_HOOKS_URL", "https://hub.example"), ("PILL_HUB_HARNESS", "a-harness"), ("PILL_HUB_PAIR_POLL_MS", "2000")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, node_key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &node_key).await;
    client.get("secret", json!({ "name": "example/token", "value": "a-token" }));
    client.get("secret", json!({ "name": "example/webhook", "value": SECRET }));
    let dir = package(&scratch.dir);
    let install = pill_hub::channels::install_of(&Package::open(&dir).unwrap(), PluginSource::File { path: dir.display().to_string() }).unwrap();
    assert!(install.offers.does(false, "buttons") && install.offers.does(false, "edit") && install.offers.does(false, "delete"), "{:?}", install.offers);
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
    // What a setup screen reads of it.
    let catalog = client.get("read", json!({ "name": "channels.catalog", "args": {} }));
    let entry = catalog["plugins"].as_array().and_then(|all| all.iter().find(|entry| entry["id"] == "dev.example.channel").cloned()).unwrap_or_else(|| panic!("{catalog}"));
    assert!(entry["audience"].is_string() && entry["features"] == json!(["pairing"]), "{entry}");
    assert!(entry["direct_features"].as_array().unwrap().contains(&json!("edit")), "{entry}");
    let hooks = wait("the webhook listener", SOON, || std::fs::read_to_string(hub.data.join(pill_hub::HOOKS_ADDRESS_FILE)).ok());
    wait("the channel, running", SOON, || {
        let mut stream = std::net::TcpStream::connect(&hooks).ok()?;
        let request = format!("POST {PATH} HTTP/1.1\r\nHost: {hooks}\r\nx-secret: not-it\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}");
        stream.write_all(request.as_bytes()).ok()?;
        let mut answer = String::new();
        let _ = stream.read_to_string(&mut answer);
        answer.contains(" 401 ").then_some(())
    });

    // He writes: the tools for what the line does are offered, choices too.
    assert_eq!(post(&hooks, &json!({ "type": "message", "from": "@owner", "text": "Which day?", "id": "m1" })), 200);
    let mut offered: Vec<pill_proto::wire::ToolSpec> = Vec::new();
    let turn = node
        .until("his message as a turn", |frame| {
            if let HubFrame::Tools(order) = frame {
                offered = order.tools.clone();
            }
            turn_of(frame)
        })
        .await;
    let names: Vec<&str> = offered.iter().map(|tool| tool.name.as_str()).collect();
    assert!(names.contains(&"channel_edit") && names.contains(&"channel_unsend"), "{names:?}");
    let send_spec = offered.iter().find(|tool| tool.name == "channel_send").expect("channel_send");
    assert!(send_spec.input["properties"].get("choices").is_some(), "{}", send_spec.input);
    let id = turn.thread.clone();
    node.applied(&turn.id).await;
    node.send(&NodeFrame::Entry(mark_piece(&id, 1, started()))).await;

    // A send with choices: its buttons on the message, its ids given back.
    let sent = answer(&mut node, call("c1", &id, "channel_send", json!({ "messages": ["Pick one"], "choices": ["Saturday", "Sunday"] }))).await;
    assert_eq!(sent.error, None, "{sent:?}");
    let out = output(&sent);
    assert_eq!(out["kind"], "channel_sent", "{out}");
    let ids: Vec<String> = serde_json::from_value(out["message_ids"].clone()).unwrap();
    assert_eq!(ids.len(), 1, "{out}");
    let sends = of(&hub.data, "send");
    let last = sends.last().unwrap();
    assert_eq!(last["buttons"], json!([{ "id": "c0", "label": "Saturday" }, { "id": "c1", "label": "Sunday" }]), "{last}");
    assert!(last["idempotency_key"].as_str().is_some_and(|key| !key.is_empty()), "keyed: {last}");
    let bad = answer(&mut node, call("c2", &id, "channel_send", json!({ "messages": ["Pick"], "choices": ["Yes", "yes"] }))).await;
    assert!(bad.error.is_some(), "{bad:?}");

    // An edit and a take-back of it, as the plugin is asked; never of one
    // the thread did not send.
    let edited = answer(&mut node, call("c3", &id, "channel_edit", json!({ "message_id": ids[0], "text": "Pick again", "choices": ["Monday"] }))).await;
    assert_eq!((edited.error.as_deref(), output(&edited)["kind"].as_str()), (None, Some("channel_edited")), "{edited:?}");
    let edits = of(&hub.data, "edit");
    assert_eq!((edits.len(), &edits[0]["id"], &edits[0]["text"], &edits[0]["to"]["address"]), (1, &json!(ids[0]), &json!("Pick again"), &json!("@owner")), "{edits:?}");
    assert_eq!(edits[0]["buttons"], json!([{ "id": "c0", "label": "Monday" }]));
    let foreign = answer(&mut node, call("c4", &id, "channel_edit", json!({ "message_id": "m1", "text": "not mine" }))).await;
    assert!(foreign.error.as_deref().is_some_and(|why| why.contains("names no message this thread sent")), "{foreign:?}");
    let unsent = answer(&mut node, call("c5", &id, "channel_unsend", json!({ "message_id": ids[0] }))).await;
    assert_eq!((unsent.error.as_deref(), output(&unsent)["kind"].as_str()), (None, Some("channel_unsent")), "{unsent:?}");
    let deletes = of(&hub.data, "delete");
    assert_eq!((deletes.len(), &deletes[0]["id"]), (1, &json!(ids[0])), "{deletes:?}");

    // Pairing is the member's: a fresh link, and the hub's own wait for the
    // claim. Asked while it waits: not yet, at once, never a long hold.
    let start = client.done("channel.pair_start", json!({ "channel": LINE }));
    assert_eq!(start["output"]["kind"], "channel_pairing", "{start}");
    assert_eq!((&start["output"]["show"]["kind"], &start["output"]["show"]["code"]), (&json!("link"), &json!("/start n-1")), "{start}");
    let asked_at = std::time::Instant::now();
    let pending = client.ask(json!({ "do": "command", "id": "pair-finish-1", "name": "channel.pair_finish", "args": { "channel": LINE } }));
    assert_eq!((&pending["ok"], &pending["result"]["output"]["paired"]), (&json!(true), &json!(false)), "{pending}");
    assert!(asked_at.elapsed() < std::time::Duration::from_secs(5), "answered within the poll");
    // The member taps the link while nobody asks (his phone dropped its
    // line): the claim is kept all the same, the record first.
    let channel_row = |client: &mut Client| client.get("rows", json!({ "kind": "channel" })).as_array().unwrap().iter().map(|row| row["row"].clone()).find(|row| row["name"] == LINE).unwrap();
    for folder in std::fs::read_dir(hub.data.join("channels")).unwrap().flatten() {
        std::fs::write(folder.path().join("claim.json"), json!({ "paired": true, "member_address": { "kind": "username", "address": "@owner2" }, "label": "Owner Two" }).to_string()).unwrap();
    }
    wait("the claim, kept in the record", SOON, || (channel_row(&mut client)["member_address"]["address"] == "@owner2").then_some(()));
    let owner = client.get("rows", json!({ "kind": "contact" })).as_array().unwrap().iter().map(|row| row["row"].clone()).find(|row| row["access"]["tier"] == "owner").expect("the owner contact");
    let there: Vec<&Value> = owner["addresses"].as_array().unwrap().iter().filter(|at| at["channel"] == LINE).collect();
    assert!(!there.is_empty() && there.iter().all(|at| at["address"] == "@owner2"), "{owner}");
    // Told again with the same id (a reconnect), and asked anew: paired.
    for id in ["pair-finish-1", "pair-finish-2"] {
        let finish = client.ask(json!({ "do": "command", "id": id, "name": "channel.pair_finish", "args": { "channel": LINE } }));
        let paired = &finish["result"]["output"];
        assert_eq!((&paired["kind"], &paired["paired"], &paired["member_address"]["address"], &paired["label"]), (&json!("channel_paired"), &json!(true), &json!("@owner2"), &json!("Owner Two")), "{id}: {finish}");
    }
    // A thread's (TP-3): offered. On his own message's turn (his direct
    // word, `minimal_floor`, `15a35edd89`) a start, which mints a link, is
    // still asked of him (`hard_floor_always_asked`); a stop is done at once
    // as him, the pairing already kept staying kept. Its poll answered by
    // the hub, asking nothing.
    for tool in ["channel_pair_start", "channel_pair_finish", "channel_pair_cancel"] {
        assert!(names.contains(&tool), "{tool}: {names:?}");
    }
    let asked = answer(&mut node, call("p0", &id, "channel_pair_start", json!({ "channel": LINE }))).await;
    assert_eq!((asked.error.as_deref(), output(&asked)["kind"].as_str()), (None, Some("raised")), "channel_pair_start: {asked:?}");
    let cancelled = answer(&mut node, call("p1", &id, "channel_pair_cancel", json!({ "channel": LINE }))).await;
    assert_eq!(cancelled.error, None, "{cancelled:?}");
    let kept = output(&cancelled);
    assert_eq!((&kept["kind"], &kept["paired"], &kept["member_address"]["address"]), (&json!("channel_paired"), &json!(true), &json!("@owner2")), "{cancelled:?}");
    let polled = answer(&mut node, call("p2", &id, "channel_pair_finish", json!({ "channel": LINE }))).await;
    assert_eq!(polled.error, None, "{polled:?}");
    let paired = output(&polled);
    assert_eq!((&paired["kind"], &paired["paired"], &paired["member_address"]["address"], &paired["label"]), (&json!("channel_paired"), &json!(true), &json!("@owner2"), &json!("Owner Two")), "{polled:?}");
    // His turn over, the thread carries no word of his: a stop is asked of
    // him again (`always_asked`), never done by the thread itself.
    node.send(&NodeFrame::Entry(mark_piece(&id, 2, ended(pill_proto::wire::TurnOutcome::Completed)))).await;
    let t = id.clone();
    node.until("his turn's end, acknowledged", move |frame| acked(frame, &t, 2)).await;
    wait("the thread, at rest", SOON, || (client.thread(id.as_str()).0["state"] != "running").then_some(()));
    let undirected = answer(&mut node, call("p3", &id, "channel_pair_cancel", json!({ "channel": LINE }))).await;
    assert_eq!((undirected.error.as_deref(), output(&undirected)["kind"].as_str()), (None, Some("raised")), "channel_pair_cancel, undirected: {undirected:?}");
    assert_eq!(channel_row(&mut client)["member_address"]["address"], "@owner2", "the pairing kept throughout");
}
