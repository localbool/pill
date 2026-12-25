//! What reaches a channel is what a thread sends there with its
//! `channel_send` tool, and nothing else: a turn's last words are not sent
//! when it ends. The tool answers whoever wrote, in the style they are
//! written to in on that channel; it writes to a contact, or to another
//! person's agent, the same way, and is refused where the record refuses.
//! A call sent again by the node is one message.
//!
//! The plugin is the legacy webhook fixture
//! (`crates/plugin/tests/fixtures/webhook-channel`), copied,
//! with its `send` writing down what it was asked to send in its own data
//! folder, so the test reads exactly what went out. It needs `node` on the
//! machine, as the plugin crate's tests do.
//!
//! Run with `cargo test -p pill-hub --test channels channel_send::`.

use crate::common;

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use common::*;
use pill_plugin::manifest::Package;
use pill_proto::wire::{HubFrame, NodeFrame, StartTurn, ToolCallFrame, ToolResult, TurnOutcome};
use pill_proto::{PluginSource, ThreadId};
use serde_json::{json, Value};

const SECRET: &str = "a-webhook-secret";
const LINE: &str = "Example line";

/// The legacy webhook fixture, copied: its webhook proved by an `x-secret` header, and
/// each send written down as a line of `sent.jsonl` in its data folder.
fn package(dir: &Path) -> PathBuf {
    let from = Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugin/tests/fixtures/webhook-channel");
    let to = dir.join("example-channel");
    std::fs::create_dir_all(&to).unwrap();
    std::fs::copy(from.join("icon.svg"), to.join("icon.svg")).unwrap();
    let main = std::fs::read_to_string(from.join("main.mjs")).unwrap();
    let writes_down = main
        .replacen("async send({ to, parts, conversation, reply_to, idempotency_key }) {", "async send({ to, parts, voice, conversation, reply_to, idempotency_key }) {", 1)
        .replacen(
            "    const id = `example-${Date.now()}`;",
            "    if (parts.some((part) => (part.text ?? \"\").includes(\"FAIL\"))) throw new Failure(-32000, \"the provider refused it\");\n    appendFileSync(`${config.data_dir}/sent.jsonl`, JSON.stringify({ to, parts, voice }) + \"\\n\");\n    const id = `example-${Date.now()}`;",
            1,
        );
    let writes_down = writes_down.replacen("import { createWriteStream,", "import { appendFileSync, createWriteStream,", 1);
    assert_ne!(writes_down, main, "the fixture's send was found");
    assert_eq!(writes_down.matches("sent.jsonl`, JSON.stringify({ to, parts, voice })").count(), 1, "the fixture's send was patched");
    std::fs::write(to.join("main.mjs"), writes_down).unwrap();
    let mut manifest: Value = serde_json::from_str(&std::fs::read_to_string(from.join("pill-plugin.json")).unwrap()).unwrap();
    for field in manifest["auth"].as_array_mut().unwrap() {
        if field["kind"] == "webhook_secret" {
            field["verify"] = json!({ "header": "x-secret", "scheme": "equals" });
        }
    }
    std::fs::write(to.join("pill-plugin.json"), manifest.to_string()).unwrap();
    to
}

/// Posts a webhook; the status it was answered with.
fn post(address: &str, path: &str, secret: &str, body: &Value) -> u16 {
    let body = body.to_string();
    let mut stream = std::net::TcpStream::connect(address).unwrap();
    let request = format!(
        "POST {path} HTTP/1.1\r\nHost: {address}\r\nContent-Type: application/json\r\nx-secret: {secret}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(request.as_bytes()).unwrap();
    let mut answer = String::new();
    let _ = stream.read_to_string(&mut answer);
    answer.split_whitespace().nth(1).and_then(|code| code.parse().ok()).unwrap_or(0)
}

/// The texts the plugin was asked to send, in order, each with whom it
/// went to. Typing between them is left out.
/// What went out but any ask put to him on his line (none ever is).
fn sent_out(data: &Path) -> Vec<(String, String)> {
    texts(data).into_iter().filter(|(to, text)| !(to == "@owner" && text.starts_with("Send to ") && text.contains("\nReply Yes"))).collect()
}

/// Any ask put to him on his line, oldest first: the hub never puts one.
fn asked_on_line(data: &Path) -> Vec<String> {
    texts(data).into_iter().filter(|(to, text)| to == "@owner" && text.starts_with("Send to ") && text.contains("\nReply Yes")).map(|(_, text)| text).collect()
}

fn texts(data: &Path) -> Vec<(String, String)> {
    let Ok(folders) = std::fs::read_dir(data.join("channels")) else { return Vec::new() };
    let mut out = Vec::new();
    for folder in folders.flatten() {
        let Ok(lines) = std::fs::read_to_string(folder.path().join("sent.jsonl")) else { continue };
        for line in lines.lines() {
            let sent: Value = serde_json::from_str(line).unwrap();
            for part in sent["parts"].as_array().cloned().unwrap_or_default() {
                if part["kind"] == "text" {
                    out.push((sent["to"]["address"].as_str().unwrap_or_default().to_owned(), part["text"].as_str().unwrap_or_default().to_owned()));
                }
            }
        }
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

fn call(call: &str, thread: &ThreadId, arguments: Value) -> NodeFrame {
    NodeFrame::ToolCall(ToolCallFrame { call: call.into(), thread: thread.clone(), tool: "channel_send".into(), arguments, at: now_ms() })
}

async fn answer(node: &mut StandIn, frame: NodeFrame) -> ToolResult {
    node.send(&frame).await;
    node.until("the tool's result", result_of).await
}

fn sent_events(client: &mut Client) -> Vec<Value> {
    client.events().into_iter().filter(|event| event["kind"] == "channel.sent").collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn only_what_a_thread_sends_with_channel_send_reaches_a_channel() {
    let scratch = Scratch::new("channel-send");
    let mut hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_HOOKS", "127.0.0.1:0"), ("PILL_HUB_HOOKS_URL", "https://hub.example"), ("PILL_HUB_HARNESS", "a-harness")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, node_key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &node_key).await;
    client.get("secret", json!({ "name": "example/token", "value": "a-token" }));
    client.get("secret", json!({ "name": "example/webhook", "value": SECRET }));

    // His assistant line, written in `texting`; Dana, written to directly
    // there; and Maya's agent, another person's assistant on the same line.
    let dir = package(&scratch.dir);
    let install = pill_hub::channels::install_of(&Package::open(&dir).unwrap(), PluginSource::File { path: dir.display().to_string() }).unwrap();
    client.done("plugin.install", serde_json::to_value(&install).unwrap());
    client.done(
        "channel.add",
        json!({
            "name": LINE,
            "plugin": "dev.example.channel",
            "assistant": true,
            "member_address": { "kind": "username", "address": "@owner" },
            "style": { "preset": "texting" },
            "secrets": [{ "name": "token", "secret_ref": "example/token" }, { "name": "webhook", "secret_ref": "example/webhook" }]
        }),
    );
    let dana = client.created("contact.add", json!({ "name": "Dana", "addresses": [{ "channel": LINE, "address": "@dana", "kind": "username" }] }));
    client.done("contact_channel.style_set", json!({ "contact": dana, "channel": LINE, "style": { "preset": "direct" } }));
    client.created("contact.add", json!({ "name": "Maya's agent", "addresses": [{ "channel": LINE, "address": "@mayas_agent" }] }));

    // He writes on his line: a turn of his assistant thread, opened with
    // how it answers there.
    let hooks = wait("the webhook listener", SOON, || std::fs::read_to_string(hub.data.join(pill_hub::HOOKS_ADDRESS_FILE)).ok());
    let path = "/hooks/Example%20line";
    wait("the channel, running", SOON, || (post(&hooks, path, "not-it", &json!({})) == 401).then_some(()));
    let message = json!({ "type": "message", "from": "@owner", "text": "What is on today?", "id": "m1" });
    wait("his message, taken", SOON, || (post(&hooks, path, SECRET, &message) == 200).then_some(()));
    let mut offered = Vec::new();
    let turn = node
        .until("his message as a turn", |frame| {
            if let HubFrame::Tools(order) = frame {
                offered = order.tools.iter().map(|tool| tool.name.clone()).collect();
            }
            turn_of(frame)
        })
        .await;
    assert!(offered.contains(&"channel_send".to_owned()), "the thread is offered the tool");
    let told = turn.opening.as_ref().map(|opening| opening.rules.join("\n")).unwrap_or_default();
    assert!(told.contains("call `channel_send`") && told.contains("Nothing you write here reaches a channel by itself"), "{told}");
    assert!(told.contains(pill_plugin::style::preset_text(pill_plugin::style::Preset::Texting)), "his line's style: {told}");
    // Above his words: they came in on his line, and a send with no `to`
    // answers him there.
    let context = turn.message.context.as_deref().expect("the channel it came in on, said");
    assert!(context.contains(&format!("Incoming message on {LINE}")) && context.contains("leave `to` out"), "{context}");
    let id = turn.thread.clone();
    node.applied(&turn.id).await;

    // The turn ends with words and sends none: nothing goes out.
    node.send(&NodeFrame::Entry(mark_piece(&id, 1, started()))).await;
    node.send(&NodeFrame::Entry(text_piece(&id, 2, 1, false, "Two things: the call at 3, and the banners."))).await;
    node.send(&NodeFrame::Entry(mark_piece(&id, 3, ended(TurnOutcome::Completed)))).await;
    client.at_rest(id.as_str(), 2, SOON);
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert!(texts(&hub.data).is_empty(), "what a turn ends with is not sent: {:?}", texts(&hub.data));
    assert!(sent_events(&mut client).is_empty());

    // It sends: to him, on his line, as several messages in `texting`.
    let sent = answer(&mut node, call("c1", &id, json!({ "messages": ["Two things", "the call at 3, and the banners"] }))).await;
    assert_eq!(sent.error, None, "{sent:?}");
    let content: Value = serde_json::from_str(&sent.content).unwrap();
    assert_eq!(content["output"]["kind"], "channel_sent", "{content}");
    assert_eq!(texts(&hub.data), [("@owner".to_owned(), "Two things".to_owned()), ("@owner".to_owned(), "the call at 3, and the banners".to_owned())]);
    // The node sends the same call again: one message.
    let again = answer(&mut node, call("c1", &id, json!({ "messages": ["Two things", "the call at 3, and the banners"] }))).await;
    assert_eq!((again.error, again.content), (None, sent.content));
    assert_eq!(texts(&hub.data).len(), 2);

    // Dana, by name: that goes outside, so the member is asked first and
    // nothing is sent. He says `always`: sent again, it goes, in her own
    // style (one message), and the next to her goes by itself.
    let to_dana = json!({ "to": "Dana", "messages": ["The banners are late.", "Can you check?"] });
    let asked = answer(&mut node, call("c2", &id, to_dana.clone())).await;
    assert_eq!(asked.error, None, "{asked:?}");
    let content: Value = serde_json::from_str(&asked.content).unwrap();
    assert_eq!(content["output"]["kind"], "raised", "{content}");
    let ask = content["output"]["ask"]["id"].as_str().unwrap().to_owned();
    assert_eq!(sent_out(&hub.data).len(), 2, "nothing goes before he says yes");
    // The thread answers on his line, yet the ask is never put to him
    // there by the hub: it waits in Needs you, and his assistant tells him
    // itself if it should.
    assert!(content["output"]["ask"]["on_channel"].is_null(), "{content}");
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert!(asked_on_line(&hub.data).is_empty(), "never asked on his line: {:?}", texts(&hub.data));
    client.done("ask.answer", json!({ "ask": ask, "part": "send", "value": { "kind": "always", "limits": {} }, "through": "the app" }));
    let went = answer(&mut node, call("c3", &id, to_dana)).await;
    assert_eq!(went.error, None, "{went:?}");
    assert_eq!(sent_out(&hub.data)[2], ("@dana".to_owned(), "The banners are late.\n\nCan you check?".to_owned()));

    // Another person's agent, asked for what the thread needs. His
    // `always` was for Dana alone: he is asked again. Its answer comes
    // back to this thread, and his line stays his.
    let to_maya = json!({ "to": "Maya's agent", "messages": ["Is Maya free on Friday?"] });
    let asked = answer(&mut node, call("c4", &id, to_maya.clone())).await;
    assert_eq!(asked.error, None, "{asked:?}");
    let content: Value = serde_json::from_str(&asked.content).unwrap();
    assert_eq!(content["output"]["kind"], "raised", "Dana's `always` is not Maya's agent's: {content}");
    assert_eq!(sent_out(&hub.data).len(), 3);
    let ask = content["output"]["ask"]["id"].as_str().unwrap().to_owned();
    client.done("ask.answer", json!({ "ask": ask, "part": "send", "value": { "kind": "yes" }, "through": "the app" }));
    let went = answer(&mut node, call("c4b", &id, to_maya)).await;
    assert_eq!(went.error, None, "{went:?}");
    assert_eq!(sent_out(&hub.data)[3].0, "@mayas_agent");
    let reply = json!({ "type": "message", "from": "@mayas_agent", "text": "She is free after 7.", "id": "m2" });
    assert_eq!(post(&hooks, path, SECRET, &reply), 200);
    // The member's answers to its asks wake the thread too, told in his
    // words: each such turn is taken and ended until the agent's answer
    // comes, as a turn of its own or, once its node has a turn while the
    // answer waits behind it, steered into that turn
    // (`hub.steer_queued_channels`).
    let (mut seq, mut told) = (3, false);
    let (context, next) = loop {
        let turn = node.until("the agent's answer, as a turn", |frame| turn_of(frame).filter(|turn| turn.thread == id)).await;
        let said = serde_json::to_string(&turn.message).unwrap();
        told |= said.contains("answered your ask");
        if said.contains("She is free after 7.") {
            break (turn.message.context.clone(), turn.id.clone());
        }
        assert!(said.contains("answered your ask"), "{said}");
        node.applied(&turn.id).await;
        let steered = tokio::time::timeout(
            Duration::from_secs(3),
            node.until("the agent's answer, steered in", |frame| match frame {
                HubFrame::Steer(steer) if steer.thread == id && steer.message.text.contains("She is free after 7.") => Some(steer.clone()),
                _ => None,
            }),
        )
        .await
        .ok();
        node.send(&NodeFrame::Entry(mark_piece(&id, seq + 1, started()))).await;
        if let Some(steer) = steered {
            // Its turn goes on with it, as the answer's own turn would.
            break (steer.message.context.clone(), steer.id.clone());
        }
        node.send(&NodeFrame::Entry(mark_piece(&id, seq + 2, ended(TurnOutcome::Completed)))).await;
        seq += 2;
    };
    assert!(told, "the thread is told the member's answers to its asks");
    let row = client.thread(id.as_str()).0;
    assert_eq!(row["reply_on"]["to"]["address"], "@owner", "{row}");
    // His line stays his, so the agent's answer is told who wrote it and
    // that a reply to them names them: one with no `to` would go to him.
    let context = context.expect("who wrote, and on which channel, said");
    assert!(context.contains(&format!("Incoming message from Maya's agent on {LINE}")), "{context}");
    assert!(context.contains("name them in `to`") && !context.contains("leave `to` out"), "{context}");
    node.applied(&next).await;

    // A texting reply that fails part way: what went out is kept, and the
    // thread is told the ones to send again, never the ones that went.
    let partly = answer(&mut node, call("c5", &id, json!({ "messages": ["First", "FAIL here", "third"] }))).await;
    let why = partly.error.clone().expect("not in full");
    assert!(why.contains("1 of 3 went out on Example line") && why.contains(r#"["FAIL here","third"]"#), "{why}");
    assert_eq!(sent_out(&hub.data).last().unwrap().1, "First");
    let failed: Vec<Value> = client.events().into_iter().filter(|event| event["kind"] == "channel.send_failed").collect();
    assert_eq!((&failed[0]["detail"]["sent"], &failed[0]["detail"]["of"]), (&json!(1), &json!(3)), "{failed:?}");

    // Refused where the record refuses, and nothing goes out.
    let nobody = answer(&mut node, call("c6", &id, json!({ "to": "Nobody", "messages": ["Hi"] }))).await;
    assert!(nobody.error.as_deref().is_some_and(|why| why.contains("no contact is named Nobody")), "{nobody:?}");
    let nowhere = answer(&mut node, call("c7", &id, json!({ "channel": "Telegram", "to": "Dana", "messages": ["Hi"] }))).await;
    assert!(nowhere.error.as_deref().is_some_and(|why| why.contains("there is no channel named Telegram")), "{nowhere:?}");
    client.done("channel.rule_set", json!({ "channel": LINE, "matches": "Dana", "on": false, "reply": "" }));
    let off = answer(&mut node, call("c8", &id, json!({ "to": "Dana", "messages": ["Hi"] }))).await;
    assert!(off.error.as_deref().is_some_and(|why| why.contains("switched Example line off for Dana")), "{off:?}");
    let before = sent_out(&hub.data).len();
    assert_eq!(before, 5);

    // Each one taken is a line in the record's history, on the thread, and
    // so is what became of it.
    let lines = sent_events(&mut client);
    assert_eq!(lines.len(), 4, "{lines:?}");
    assert!(lines.iter().all(|line| line["row"]["id"] == json!(id.as_str())), "{lines:?}");
    // Besides the asks put to him on his line, each delivered too.
    let delivered = client.events().into_iter().filter(|event| event["kind"] == "channel.delivered").filter(|event| !event["detail"]["send"].as_str().unwrap_or_default().starts_with("channel-ask:")).count();
    assert_eq!(delivered, 3);
    assert!(asked_on_line(&hub.data).is_empty(), "no ask was ever put to him on his line");

    // Much else happens after them, other sends' outcomes among it.
    for n in 0..40 {
        client.created("project.create", json!({ "name": format!("Unrelated {n}") }));
    }

    // The hub restarts and the node sends its calls again: each is answered
    // by what became of it, and nothing goes out twice.
    node.close().await;
    hub.stop();
    hub.start_again();
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &node_key).await;
    let again = answer(&mut node, call("c1", &id, json!({ "messages": ["Two things", "the call at 3, and the banners"] }))).await;
    assert_eq!(again.error, None, "all of it went out: {again:?}");
    let again = answer(&mut node, call("c5", &id, json!({ "messages": ["First", "FAIL here", "third"] }))).await;
    assert!(again.error.as_deref().is_some_and(|why| why.contains("1 of 3 went out")), "{again:?}");
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(sent_out(&hub.data).len(), before, "nothing went out again");
}

/// A hub with the owner's assistant line on the example channel, Dana a
/// contact on it, and a node paired but not yet connected: its id and key,
/// and the address the channel's webhooks are posted to.
fn a_line(scratch: &Scratch, env: &[(&str, &str)]) -> (HubProcess, Client, (String, String), String) {
    let mut all = vec![("PILL_HUB_HOOKS", "127.0.0.1:0"), ("PILL_HUB_HOOKS_URL", "https://hub.example"), ("PILL_HUB_HARNESS", "a-harness")];
    all.extend_from_slice(env);
    let hub = HubProcess::start(&scratch.dir, &all);
    let mut client = hub.client();
    client.harness("a-harness");
    let node = hub.pair("the laptop");
    client.get("secret", json!({ "name": "example/token", "value": "a-token" }));
    client.get("secret", json!({ "name": "example/webhook", "value": SECRET }));
    let dir = package(&scratch.dir);
    let install = pill_hub::channels::install_of(&Package::open(&dir).unwrap(), PluginSource::File { path: dir.display().to_string() }).unwrap();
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
    wait("the channel, running", SOON, || (post(&hooks, "/hooks/Example%20line", "not-it", &json!({})) == 401).then_some(()));
    (hub, client, node, hooks)
}

/// A channel message's turn that is cut (its node goes away under it) is
/// taken up again still told the channel it answers, and the carry-on's own
/// words stay the hub's.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_cut_channel_turn_is_taken_up_again_still_told_its_channel() {
    let scratch = Scratch::new("channel-cut");
    let (hub, mut client, (node_id, node_key), hooks) = a_line(&scratch, &[("PILL_HUB_NODE_AWAY_MS", "60000")]);
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &node_key).await;
    let message = json!({ "type": "message", "from": "@owner", "text": "What is on today?", "id": "m1" });
    assert_eq!(post(&hooks, "/hooks/Example%20line", SECRET, &message), 200);
    let first = node.until("his message as a turn", turn_of).await;
    assert_eq!((first.message.via.as_deref(), first.message.in_app), (Some(LINE), false), "his words say his line");
    let id = first.thread.clone();
    assert!(first.message.context.as_deref().is_some_and(|context| context.contains(&format!("Incoming message on {LINE}"))), "{:?}", first.message.context);
    node.applied(&first.id).await;
    node.send(&NodeFrame::Entry(mark_piece(&id, 1, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, &id, 1)).await;

    // Its node goes away and comes back without the turn: cut, and taken
    // up again from the hub's carry-on, which says the channel it answers.
    node.close().await;
    wait("the node, away", SOON, || (client.get("nodes", json!({}))["nodes"][0]["connected"] == false).then_some(()));
    let (mut node, _) = StandIn::welcomed_live(&hub.address(), &node_id, &node_key, &[]).await;
    let again = node.until("the turn taken up again", |frame| turn_of(frame).filter(|turn| turn.thread == id)).await;
    node.applied(&again.id).await;
    assert_ne!(again.message.id, first.message.id, "a carry-on of the hub's");
    assert!(!again.message.text.contains("What is on today?"), "{:?}", again.message.text);
    // The carry-on is the hub's: its words say no line, so no chat shows them as his.
    assert_eq!((again.message.via.as_deref(), again.message.in_app), (None, false));
    let context = again.message.context.as_deref().expect("the channel it answers, said again");
    assert!(context.starts_with(&format!("[This turn answers a message that came in on {LINE}")) && context.contains("`channel_send`"), "{context}");
}

/// A call of any tool by a thread.
fn tool_call(call: &str, thread: &ThreadId, tool: &str, arguments: Value) -> NodeFrame {
    NodeFrame::ToolCall(ToolCallFrame { call: call.into(), thread: thread.clone(), tool: tool.into(), arguments, at: now_ms() })
}

/// `#15991`: an agent-to-agent message the owner's assistant (or the
/// member) decides is `escalated` never goes out on a channel: the
/// decision is a record only, its text an internal note, and the plugin is
/// never asked to send. The owner is told on `channel_send` alone, which
/// still goes out on his line.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_escalated_agent_to_agent_message_never_goes_out_on_a_channel() {
    let scratch = Scratch::new("a2a-escalated-no-send");
    let (hub, mut client, (node_id, node_key), hooks) = a_line(&scratch, &[]);
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &node_key).await;
    // He writes on his line: his assistant thread's turn.
    let message = json!({ "type": "message", "from": "@owner", "text": "Anything new?", "id": "m1" });
    assert_eq!(post(&hooks, "/hooks/Example%20line", SECRET, &message), 200);
    let first = node.until("his message as a turn", turn_of).await;
    let mine = first.thread.clone();
    node.applied(&first.id).await;
    node.send(&NodeFrame::Entry(mark_piece(&mine, 1, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, &mine, 1)).await;

    // A thread of work writes to the owner's assistant, twice.
    let ops = client.created("project.create", json!({ "name": "Ops" }));
    let worker = client.created("thread.create", json!({ "title": "Deploy", "project": ops, "harness": "a-harness" }));
    let worker: ThreadId = worker.parse().unwrap();
    client.done("thread.send", json!({ "thread": worker.as_str(), "text": "Deploy it" }));
    let turn = node.until("the worker's turn", |frame| turn_of(frame).filter(|turn| turn.thread == worker)).await;
    node.applied(&turn.id).await;
    node.send(&NodeFrame::Entry(mark_piece(&worker, 1, started()))).await;
    node.until("the worker's start, acknowledged", |frame| acked(frame, &worker, 1)).await;
    for (n, text) in ["We ran out of credits", "Still out of credits"].into_iter().enumerate() {
        let sent = answer(&mut node, tool_call(&format!("w{n}"), &worker, "assistant_a2a_send", json!({ "kind": "alert", "text": text }))).await;
        assert_eq!(sent.error, None, "{sent:?}");
    }
    let list = |client: &mut Client| client.get("read", json!({ "name": "assistant.a2a.list", "args": { "limit": 50 } }))["messages"].as_array().cloned().unwrap_or_default();
    let id_of = |messages: &[Value], text: &str| messages.iter().find(|m| m["text"] == text).and_then(|m| m["id"].as_str()).map(str::to_owned).unwrap_or_else(|| panic!("{text}: {messages:?}"));
    let messages = list(&mut client);
    let (by_assistant, by_member) = (id_of(&messages, "We ran out of credits"), id_of(&messages, "Still out of credits"));

    // His assistant decides it escalated, with an internal note: nothing goes out.
    let decided = answer(&mut node, tool_call("a1", &mine, "assistant_a2a_reply", json!({ "message": by_assistant, "decision": "escalated", "text": "Sent the owner the credits alert" }))).await;
    assert_eq!(decided.error, None, "{decided:?}");
    let content: Value = serde_json::from_str(&decided.content).unwrap();
    assert_eq!(content["output"]["kind"], "done", "a record only: {content}");
    // The member's own escalation: nothing either. Any send would have gone
    // out within the command, so nothing is waited for.
    client.done("assistant.a2a.reply", json!({ "message": by_member, "decision": "escalated", "text": "" }));
    assert!(texts(&hub.data).is_empty(), "an escalation sends nothing on a channel: {:?}", texts(&hub.data));
    assert!(sent_events(&mut client).is_empty());
    assert!(!client.events().iter().any(|event| event["kind"] == "channel.delivered"), "nothing delivered");
    let messages = list(&mut client);
    for (id, note) in [(&by_assistant, json!("Sent the owner the credits alert")), (&by_member, Value::Null)] {
        let row = messages.iter().find(|m| m["id"] == json!(id)).expect("still listed");
        assert_eq!(row["state"], "escalated", "{row}");
        assert_eq!(row.get("note").cloned().unwrap_or(Value::Null), note, "{row}");
    }

    // The owner is told on `channel_send`, which still goes out on his line.
    let told = answer(&mut node, tool_call("a2", &mine, "channel_send", json!({ "to": "member", "messages": ["We ran out of credits on the deploy."] }))).await;
    assert_eq!(told.error, None, "{told:?}");
    wait("the message, sent", SOON, || (!texts(&hub.data).is_empty()).then_some(()));
    assert_eq!(texts(&hub.data), [("@owner".to_owned(), "We ran out of credits on the deploy.".to_owned())]);
}

/// The owner writes on his line while nothing his assistant could run on
/// resolves: the hub answers there, once, that a model is to be picked, and
/// says it went out. Nobody else is answered. Once a model runs, his next
/// message starts a turn and the hub says nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_owner_with_no_model_picked_is_told_so_on_his_line_and_nobody_else_is() {
    let scratch = Scratch::new("channel-no-model");
    let (hub, mut client, (node_id, node_key), hooks) = a_line(&scratch, &[("PILL_HUB_HARNESS", "")]);
    let path = "/hooks/Example%20line";
    // A stranger is held without a word: the notice of one is not this test's.
    client.done("assistant.policy.set_unknown", json!({ "policy": { "mode": "hold_silent" } }));
    let says = |from: &str, id: &str| assert_eq!(post(&hooks, path, SECRET, &json!({ "type": "message", "from": from, "text": "Hello?", "id": id })), 200);
    says("@stranger", "s1");
    says("@dana", "d1");
    says("@owner", "m1");
    wait("the hub's answer", SOON, || (!texts(&hub.data).is_empty()).then_some(()));
    // Again, and the same one once more: a burst is one answer.
    says("@owner", "m2");
    says("@owner", "m1");
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert_eq!(texts(&hub.data), [("@owner".to_owned(), pill_hub::channels::PICK_A_MODEL.to_owned())]);

    // A model runs now, though he picked none.
    client.done("account.add", json!({ "name": "Main", "kind": "key", "format": "messages", "address": "https://models.example", "credential": "a-key", "models": { "everyday": "" } }));
    client.done("harness.set_auth", json!({ "harness": "a-harness", "mode": "api", "provider": "Main" }));
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &node_key).await;
    says("@owner", "m3");
    let turn = node.until("his messages as a turn", turn_of).await;
    assert!(turn.message.text.contains("Hello?"), "{}", turn.message.text);
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(texts(&hub.data).len(), 1, "nothing more from the hub: {:?}", texts(&hub.data));
}
