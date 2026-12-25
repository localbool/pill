//! What a turn tells the line its message came in on, and what a thread
//! does to a message there beyond words: a read receipt and typing as its
//! turn starts, the message's id above its words, a reaction to it
//! (`channel_react`) and a reply threaded onto it (`channel_send` with
//! `reply_to`), each only where the line's plugin does it and never over
//! SMS. A reaction that did not go is the call's error, and a call told
//! again after a restart is answered by what became of it.
//!
//! The plugin is the legacy webhook fixture
//! (`crates/plugin/tests/fixtures/webhook-channel`), copied,
//! declaring reactions and read receipts 1:1, with its `send` writing down
//! all it was asked to send (with `reply_to`) in its own data folder, and
//! its webhook passing on how a message travelled. It needs `node` on the
//! machine, as the plugin crate's tests do.
//!
//! Run with `cargo test -p pill-hub --test channels channel_react::`.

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

/// The legacy webhook fixture, copied: reactions and read receipts declared 1:1, each
/// send written down as a line of `sent.jsonl` (a reaction with the emoji
/// `💥` refused instead), and a message's `transport` passed on.
fn package(dir: &Path) -> PathBuf {
    let from = Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugin/tests/fixtures/webhook-channel");
    let to = dir.join("example-channel");
    std::fs::create_dir_all(&to).unwrap();
    std::fs::copy(from.join("icon.svg"), to.join("icon.svg")).unwrap();
    let main = std::fs::read_to_string(from.join("main.mjs")).unwrap();
    let patched = main
        .replacen("import { createWriteStream,", "import { appendFileSync, createWriteStream,", 1)
        .replacen(
            "    const target = conversation?.kind === \"group\" ? conversation.key : to.address;",
            "    if (parts.some((part) => part.emoji === \"💥\")) throw new Failure(1004, \"the provider refused the reaction\");\n    appendFileSync(`${config.data_dir}/sent.jsonl`, JSON.stringify({ to, parts, reply_to: reply_to ?? null }) + \"\\n\");\n    const target = conversation?.kind === \"group\" ? conversation.key : to.address;",
            1,
        )
        .replacen(
            "      } else {\n        throw new Failure(-32601, `this channel does not send ${part.kind}`);",
            "      } else if (part.kind === \"reaction\" || part.kind === \"read_receipt\") {\n        // Written down above.\n      } else {\n        throw new Failure(-32601, `this channel does not send ${part.kind}`);",
            1,
        )
        .replacen("        transport: \"rich\",", "        transport: posted.transport ?? \"rich\",", 1);
    for patch in ["appendFileSync, createWriteStream", "sent.jsonl", "part.kind === \"reaction\"", "posted.transport ??"] {
        assert!(patched.contains(patch), "the fixture was patched: {patch}");
    }
    std::fs::write(to.join("main.mjs"), patched).unwrap();
    let mut manifest: Value = serde_json::from_str(&std::fs::read_to_string(from.join("pill-plugin.json")).unwrap()).unwrap();
    for field in manifest["auth"].as_array_mut().unwrap() {
        if field["kind"] == "webhook_secret" {
            field["verify"] = json!({ "header": "x-secret", "scheme": "equals" });
        }
    }
    let caps = &mut manifest["capabilities"];
    for part in ["reaction", "read_receipt"] {
        caps["send"].as_array_mut().unwrap().push(json!(part));
        caps["features"]["direct"].as_array_mut().unwrap().push(json!(part));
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

/// Every send the plugin was asked for, in order: to whom, each part, and
/// the message it threads onto.
fn sends(data: &Path) -> Vec<Value> {
    let Ok(folders) = std::fs::read_dir(data.join("channels")) else { return Vec::new() };
    let mut out = Vec::new();
    for folder in folders.flatten() {
        let Ok(lines) = std::fs::read_to_string(folder.path().join("sent.jsonl")) else { continue };
        out.extend(lines.lines().map(|line| serde_json::from_str::<Value>(line).unwrap()));
    }
    out
}

/// The parts of a kind the plugin was asked to send, each with whom it
/// went to.
fn parts_of(data: &Path, kind: &str) -> Vec<(String, Value, Value)> {
    sends(data)
        .into_iter()
        .flat_map(|send| {
            let to = send["to"]["address"].as_str().unwrap_or_default().to_owned();
            let reply_to = send["reply_to"].clone();
            send["parts"].as_array().cloned().unwrap_or_default().into_iter().filter(|part| part["kind"] == kind).map(move |part| (to.clone(), part, reply_to.clone()))
        })
        .collect()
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

fn output_kind(result: &ToolResult) -> String {
    let content: Value = serde_json::from_str(&result.content).unwrap_or(Value::Null);
    content["output"]["kind"].as_str().unwrap_or_default().to_owned()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_turn_says_its_message_was_read_and_the_thread_reacts_and_threads_onto_it() {
    let scratch = Scratch::new("channel-react");
    let mut hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_HOOKS", "127.0.0.1:0"), ("PILL_HUB_HOOKS_URL", "https://hub.example"), ("PILL_HUB_HARNESS", "a-harness")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, node_key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &node_key).await;
    client.get("secret", json!({ "name": "example/token", "value": "a-token" }));
    client.get("secret", json!({ "name": "example/webhook", "value": SECRET }));
    let dir = package(&scratch.dir);
    let install = pill_hub::channels::install_of(&Package::open(&dir).unwrap(), PluginSource::File { path: dir.display().to_string() }).unwrap();
    assert!(install.offers.does(false, "reaction") && install.offers.does(false, "read_receipt") && !install.offers.does(true, "reaction"), "{:?}", install.offers);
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

    // He writes: his turn starts with the message's id above his words,
    // and the line is told it was read and that an answer is coming.
    assert_eq!(post(&hooks, &json!({ "type": "message", "from": "@owner", "text": "On for 6?", "id": "m1" })), 200);
    let mut offered = Vec::new();
    let turn = node
        .until("his message as a turn", |frame| {
            if let HubFrame::Tools(order) = frame {
                offered = order.tools.iter().map(|tool| tool.name.clone()).collect();
            }
            turn_of(frame)
        })
        .await;
    assert!(offered.iter().any(|tool| tool == "channel_react"), "a line that reacts: the tool is offered: {offered:?}");
    let context = turn.message.context.clone().expect("the channel it came in on, said");
    assert!(context.contains("[id: m1]"), "{context}");
    let id = turn.thread.clone();
    let read = wait("the read receipt", SOON, || Some(parts_of(&hub.data, "read_receipt")).filter(|read| !read.is_empty()));
    assert_eq!((read[0].0.as_str(), &read[0].1["to"]), ("@owner", &json!("m1")), "{read:?}");
    wait("typing", SOON, || parts_of(&hub.data, "typing").iter().any(|(to, ..)| to == "@owner").then_some(()));
    node.applied(&turn.id).await;
    node.send(&NodeFrame::Entry(mark_piece(&id, 1, started()))).await;

    // A reaction, to his message by default.
    let reacted = answer(&mut node, call("c1", &id, "channel_react", json!({ "emoji": "like" }))).await;
    assert_eq!((reacted.error.as_deref(), output_kind(&reacted).as_str()), (None, "channel_reacted"), "{reacted:?}");
    let reactions = parts_of(&hub.data, "reaction");
    assert_eq!(reactions.len(), 1, "{reactions:?}");
    assert_eq!((reactions[0].0.as_str(), &reactions[0].1["to"], &reactions[0].1["emoji"]), ("@owner", &json!("m1"), &json!("like")));
    // A reply threaded onto it; never onto a message it did not hear.
    let threaded = answer(&mut node, call("c2", &id, "channel_send", json!({ "messages": ["Yes, at 6"], "reply_to": "m1" }))).await;
    assert_eq!(threaded.error, None, "{threaded:?}");
    let texts = parts_of(&hub.data, "text");
    assert_eq!((texts.last().unwrap().1["text"].as_str(), &texts.last().unwrap().2), (Some("Yes, at 6"), &json!("m1")), "{texts:?}");
    let unheard = answer(&mut node, call("c3", &id, "channel_send", json!({ "messages": ["Hm"], "reply_to": "nope" }))).await;
    assert!(unheard.error.as_deref().is_some_and(|why| why.contains("names no message this thread heard")), "{unheard:?}");
    // The plugin refuses one: the call's error, and recorded as not sent.
    let refused = answer(&mut node, call("c4", &id, "channel_react", json!({ "emoji": "💥" }))).await;
    assert!(refused.error.as_deref().is_some_and(|why| why.contains("the reaction did not go on Example line") && why.contains("refused the reaction")), "{refused:?}");
    let failed: Vec<Value> = client.events().into_iter().filter(|event| event["kind"] == "channel.send_failed").collect();
    assert_eq!(failed.len(), 1, "{failed:?}");
    let delivered = client.events().into_iter().filter(|event| event["kind"] == "channel.delivered").count();
    assert_eq!(delivered, 2, "the reaction and the reply");

    // Dana, written to by name (he says `always`), answers over SMS: the
    // thread heard her message, and a reaction to it is refused there.
    let asked = answer(&mut node, call("c5", &id, "channel_send", json!({ "to": "Dana", "messages": ["Are you coming?"] }))).await;
    assert_eq!(output_kind(&asked), "raised", "{asked:?}");
    let content: Value = serde_json::from_str(&asked.content).unwrap();
    let ask = content["output"]["ask"]["id"].as_str().unwrap().to_owned();
    client.done("ask.answer", json!({ "ask": ask, "part": "send", "value": { "kind": "always", "limits": {} }, "through": "the app" }));
    let went = answer(&mut node, call("c6", &id, "channel_send", json!({ "to": "Dana", "messages": ["Are you coming?"] }))).await;
    assert_eq!(went.error, None, "{went:?}");
    assert_eq!(post(&hooks, &json!({ "type": "message", "from": "@dana", "text": "running late", "id": "d1", "transport": "basic" })), 200);
    wait("her message, heard", SOON, || {
        let row = client.thread(id.as_str()).0;
        row["heard"].as_array()?.iter().any(|heard| heard["id"] == "d1").then_some(())
    });
    let sms = answer(&mut node, call("c7", &id, "channel_react", json!({ "to": "Dana", "emoji": "like", "message_id": "d1" }))).await;
    assert!(sms.error.as_deref().is_some_and(|why| why.contains("SMS")), "{sms:?}");
    assert_eq!(parts_of(&hub.data, "reaction").len(), 1, "nothing more went");
    assert!(parts_of(&hub.data, "read_receipt").iter().chain(parts_of(&hub.data, "typing").iter()).all(|(to, ..)| to != "@dana"), "{:?}", sends(&hub.data));

    // The hub restarts and the node tells its calls again: each is
    // answered by what became of it, and nothing goes out twice.
    node.close().await;
    hub.stop();
    hub.start_again();
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &node_key).await;
    let again = answer(&mut node, call("c1", &id, "channel_react", json!({ "emoji": "like" }))).await;
    assert_eq!((again.error.as_deref(), output_kind(&again).as_str()), (None, "channel_reacted"), "it went: {again:?}");
    let again = answer(&mut node, call("c4", &id, "channel_react", json!({ "emoji": "💥" }))).await;
    assert!(again.error.as_deref().is_some_and(|why| why.contains("nothing went out on Example line")), "it did not go, and is not said to have: {again:?}");
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(parts_of(&hub.data, "reaction").len(), 1, "nothing went out again");
}
