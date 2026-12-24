//! The hub's MCP servers through a live hub and stand-in nodes
//! (`architecture/centralized-skills-and-mcp`, Slice 3): a server's host
//! alone is sent its catalog, its secrets with it; a turn is given the
//! servers its thread may use there, by id and name alone; a call from the
//! place that runs the thread reaches the host under the hub's own id and
//! its answer comes back, while a call from anywhere else, of a server
//! switched off, or after the turn ended is refused fail-closed; a host
//! that goes away fails what it was asked; `mcp_server.test` asks the
//! host and keeps what it found.
//!
//! Run with `cargo test -p pill-hub --test mcp_proxy`.

mod common;

use std::time::Duration;

use common::mcp::*;
use common::*;
use pill_hub::mcp_proxy::{SESSIONS_PER_HOST_MOST, SESSIONS_PER_THREAD_MOST};
use pill_proto::wire::{HubFrame, NodeFrame, TurnOutcome};
use pill_proto::{McpProxyReply, McpProxyServerNotice, McpServerStatus, McpTestResult, MCP_ACCESS_DENIED, MCP_HOST_OFFLINE};
use serde_json::json;

/// What the hub tells a caller of a thread whose turn has ended.
const TURN_ENDED: &str = "this thread's turn has ended: it can call nothing until its next turn";
const SECRET: &str = "synthetic-mcp-secret-value";
/// How many of the rack's servers a full host's sessions are spread over.
const FILLING: usize = 8;

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_hub_mcp_server_runs_on_its_host_alone_and_is_reached_through_the_hub_as_its_access_allows() {
    let scratch = Scratch::new("mcp-proxy");
    let hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    client.harness("a-harness");
    let docs = client.created("project.create", json!({ "name": "Docs" }));
    let other = client.created("project.create", json!({ "name": "Other" }));

    let (host_id, mut host) = machine(&hub, "Studio", MCP_FEATURES).await;
    let (caller_id, mut caller) = machine(&hub, "Laptop", MCP_FEATURES).await;
    let (bystander_id, mut bystander) = machine(&hub, "Mini", MCP_FEATURES).await;
    // Hosting nothing yet: each is told so, and nothing more.
    for node in [&mut host, &mut caller, &mut bystander] {
        catalog(node, "an empty catalog", |c| c.servers.is_empty()).await;
    }

    let added = client.done("mcp_server.add", json!({
        "name": "docs", "host_node": host_id,
        "transport": { "kind": "stdio", "command": "docs-mcp", "args": ["--stdio"] },
        "secrets": [{ "name": "DOCS_TOKEN", "value": SECRET }],
        "access": { "audience": { "kind": "scoped", "projects": [docs] }, "runtime": { "kind": "all" } },
    }));
    let server = added["output"]["row"]["id"].as_str().unwrap().to_owned();

    // Its host alone is sent it, its secret's value with it, in memory.
    let sent = catalog(&mut host, "the server's catalog", |c| c.servers.len() == 1).await;
    assert_eq!(sent.servers[0].id.as_str(), server);
    assert_eq!(sent.servers[0].secrets.get("DOCS_TOKEN").map(String::as_str), Some(SECRET));
    for node in [&mut caller, &mut bystander] {
        let none = tokio::time::timeout(Duration::from_secs(3), node.until("no catalog", |f| matches!(f, HubFrame::McpHostCatalog(_)).then_some(()))).await;
        assert!(none.is_err(), "a node that hosts nothing is never sent the server");
    }

    // A Docs thread on the laptop is given it by id and name alone, hosted
    // elsewhere; another project's thread is not.
    let (thread, turn) = running(&mut client, &mut caller, &caller_id, &docs).await;
    assert_eq!(turn.mcp_servers.len(), 1);
    assert_eq!((turn.mcp_servers[0].id.as_str(), turn.mcp_servers[0].name.as_str(), turn.mcp_servers[0].local), (server.as_str(), "docs", false));
    let text = serde_json::to_string(&turn).unwrap();
    assert!(!text.contains(SECRET) && !text.contains("docs-mcp"), "no secret or command goes with a turn");
    let (_, other_turn) = running(&mut client, &mut bystander, &bystander_id, &other).await;
    assert!(other_turn.mcp_servers.is_empty(), "another project's thread is given none");

    // The laptop's call reaches the host under the hub's own id, and the
    // answer comes back under the laptop's.
    caller.send(&request("c-1", &thread, &server, 1)).await;
    let req = asked(&mut host).await;
    assert_ne!(req.call_id, "c-1");
    assert_eq!((req.thread.clone(), req.server.as_str(), req.session_id.as_deref()), (thread.clone(), server.as_str(), Some("session-1")));
    host.send(&NodeFrame::McpProxyServerNotice(McpProxyServerNotice { thread: thread.clone(), server: req.server.clone(), session_id: req.session_id.clone(), message: json!({ "jsonrpc": "2.0", "method": "notifications/tools/list_changed" }) })).await;
    host.send(&NodeFrame::McpProxyReply(McpProxyReply { call_id: req.call_id.clone(), session_id: req.session_id.clone(), message: Some(json!({ "jsonrpc": "2.0", "id": 1, "result": { "tools": [] } })), error: None })).await;
    let notice = caller.until("the server's own message", |f| if let HubFrame::McpProxyServerNotice(n) = f { Some(n.clone()) } else { None }).await;
    assert_eq!(notice.message["method"], "notifications/tools/list_changed");
    let back = reply(&mut caller, "c-1").await;
    assert_eq!(back.message.unwrap()["result"]["tools"], json!([]));

    // A node that does not run the thread is refused, and nothing reaches
    // the host.
    bystander.send(&request("b-1", &thread, &server, 2)).await;
    let refused = reply(&mut bystander, "b-1").await;
    assert_eq!(code(&refused), MCP_ACCESS_DENIED, "{refused:?}");
    assert!(!format!("{refused:?}").contains(SECRET));

    // Switched off: the host stops it, the thread's place is told it is
    // the thread's no longer, and its calls are refused, for the rest of
    // this turn even once it is on again: its next turn is given it anew.
    client.done("mcp_server.update", json!({ "id": server, "on": false }));
    catalog(&mut host, "the catalog without it", |c| c.servers.is_empty()).await;
    caller.send(&request("c-2", &thread, &server, 3)).await;
    assert_eq!(code(&reply(&mut caller, "c-2").await), MCP_ACCESS_DENIED);
    client.done("mcp_server.update", json!({ "id": server, "on": true }));
    catalog(&mut host, "the catalog with it again", |c| c.servers.len() == 1).await;
    caller.send(&request("c-2b", &thread, &server, 3)).await;
    assert_eq!(code(&reply(&mut caller, "c-2b").await), MCP_ACCESS_DENIED, "taken away for the rest of the turn");

    // Tried on its host: what the host found is kept.
    let mut member = hub.client();
    let tested = std::thread::spawn(move || member.done("mcp_server.test", json!({ "id": server })));
    let test = host.until("a test", |f| if let HubFrame::McpTest(t) = f { Some(t.clone()) } else { None }).await;
    host.send(&NodeFrame::McpTestResult(McpTestResult { id: test.id.clone(), server: test.server.clone(), status: McpServerStatus::Ok, tool_count: Some(4), error: None })).await;
    tested.join().unwrap();
    let rows = client.get("rows", json!({ "kind": "mcp_server" }));
    let row = rows.as_array().and_then(|rows| rows.first()).cloned().unwrap_or(rows.clone());
    assert!(row.to_string().contains("\"tool_count\":4"), "{row}");

    // The host goes away mid-call: the caller is told at once. A new turn
    // (of another thread) is given the server again.
    let (fresh, again) = running(&mut client, &mut caller, &caller_id, &docs).await;
    assert_eq!(again.mcp_servers.len(), 1, "given anew");
    caller.send(&request("c-3", &fresh, &test.server.to_string(), 4)).await;
    asked(&mut host).await;
    host.close().await;
    let gone = reply(&mut caller, "c-3").await;
    assert_eq!(code(&gone), MCP_HOST_OFFLINE, "{gone:?}");

    // Its turn ended: no call is passed on. `fresh` was given the server
    // anew (never revoked), so only its turn's end refuses it, in so many
    // words; between turns a list still goes on, here told its host is
    // away rather than refused (M1, M3).
    caller.send(&NodeFrame::Entry(mark_piece(&fresh, 2, ended(TurnOutcome::Completed)))).await;
    let t = fresh.clone();
    caller.until("the end, acknowledged", move |frame| acked(frame, &t, 2)).await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    caller.send(&request_in("c-4", &fresh, &test.server.to_string(), "session-1", json!({ "jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": { "name": "search" } }), true)).await;
    let over = reply(&mut caller, "c-4").await;
    assert_eq!((code(&over), over.error.as_deref()), (MCP_ACCESS_DENIED, Some(TURN_ENDED)), "{over:?}");
    caller.send(&request_in("c-5", &fresh, &test.server.to_string(), "session-1", json!({ "jsonrpc": "2.0", "id": 6, "method": "tools/list" }), true)).await;
    assert_eq!(code(&reply(&mut caller, "c-5").await), MCP_HOST_OFFLINE, "a list between turns is checked and passed on, its host away");
}

/// S3 Step 4: a harness's first `initialize` comes before its turn's start
/// is written, and is taken from the place the turn was dispatched to; a
/// caller that reconnects mid-turn keeps what its turn was given; whether
/// a message waits for an answer is its own to say; sessions, and every
/// frame's size, are bounded; only the host answers; a server moved
/// changes both hosts' catalogs; access narrowed mid-turn closes it on both
/// sides; on its own host a server is `local`.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_hub_admits_a_cold_start_and_holds_every_bound() {
    let scratch = Scratch::new("mcp-proxy-bounds");
    let hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    client.harness("a-harness");
    let docs = client.created("project.create", json!({ "name": "Docs" }));
    let other = client.created("project.create", json!({ "name": "Other" }));
    let (host_id, _, mut host) = keyed(&hub, "Studio").await;
    let (caller_id, caller_key, mut caller) = keyed(&hub, "Laptop").await;
    let (moved_id, _, mut moved_to) = keyed(&hub, "Workstation").await;
    let (_, _, mut bystander) = keyed(&hub, "Mini").await;
    let added = client.done("mcp_server.add", json!({
        "name": "docs", "host_node": host_id,
        "transport": { "kind": "stdio", "command": "docs-mcp" },
        "access": { "audience": { "kind": "scoped", "projects": [docs] }, "runtime": { "kind": "all" } },
    }));
    let server = added["output"]["row"]["id"].as_str().unwrap().to_owned();
    catalog(&mut host, "the server's catalog", |c| c.servers.len() == 1).await;

    // Cold start: the turn is dispatched, its start not yet written.
    let t = client.created("thread.create", json!({ "title": "Cold", "harness": "a-harness", "project": docs, "target": format!("node:{caller_id}") }));
    let thread = thread_id(&t);
    client.done("thread.send", json!({ "thread": t, "text": "Start" }));
    let wanted = thread.clone();
    let turn = caller.until("a turn", |f| if let HubFrame::StartTurn(s) = f { (s.thread == wanted).then(|| s.clone()) } else { None }).await;
    caller.applied(&turn.id).await;
    assert_eq!((turn.mcp_servers.len(), turn.mcp_servers[0].local), (1, false));
    caller.send(&request_in("c-1", &thread, &server, "s-1", json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {} }), true)).await;
    let req = asked(&mut host).await;
    assert_eq!(req.message["method"], "initialize", "taken before the turn's start is written");
    host.send(&NodeFrame::McpProxyReply(McpProxyReply { call_id: req.call_id.clone(), session_id: req.session_id.clone(), message: Some(json!({ "jsonrpc": "2.0", "id": 1, "result": {} })), error: None })).await;
    assert!(reply(&mut caller, "c-1").await.message.is_some());

    // The caller reconnects mid-turn: what its turn was given is kept.
    caller.close().await;
    let mut caller = welcome(&hub, &caller_id, &caller_key).await;
    caller.send(&request_in("c-2", &thread, &server, "s-1", json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }), true)).await;
    let req = asked(&mut host).await;
    // A reply from any node but the host is never taken.
    bystander.send(&NodeFrame::McpProxyReply(McpProxyReply { call_id: req.call_id.clone(), session_id: req.session_id.clone(), message: Some(json!({ "jsonrpc": "2.0", "id": 2, "result": { "spoofed": true } })), error: None })).await;
    host.send(&NodeFrame::McpProxyReply(McpProxyReply { call_id: req.call_id.clone(), session_id: req.session_id.clone(), message: Some(json!({ "jsonrpc": "2.0", "id": 2, "result": { "tools": [] } })), error: None })).await;
    let back = reply(&mut caller, "c-2").await;
    assert_eq!(back.message.unwrap()["result"], json!({ "tools": [] }), "only the host it went to answers");

    // A request said to want no answer is one all the same: bounded, and
    // passed on as waiting for one.
    caller.send(&request_in("c-3", &thread, &server, "s-1", json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {} }), false)).await;
    let req = asked(&mut host).await;
    assert!(req.expects_reply, "the message says it, never its sender");
    host.send(&NodeFrame::McpProxyReply(McpProxyReply { call_id: req.call_id.clone(), session_id: req.session_id.clone(), message: Some(json!({ "jsonrpc": "2.0", "id": 3, "result": {} })), error: None })).await;
    reply(&mut caller, "c-3").await;

    // Larger than 8 MiB written whole: refused, never passed on.
    let big = "x".repeat(pill_proto::MCP_PROXY_REPLY_MOST);
    caller.send(&request_in("c-4", &thread, &server, "s-1", json!({ "jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": { "pad": big } }), true)).await;
    let refused = reply(&mut caller, "c-4").await;
    assert_eq!(code(&refused), pill_proto::MCP_BUSY, "{:?}", refused.error);

    // At most 8 sessions of one thread with one server.
    for n in 2..=8 {
        caller.send(&request_in(&format!("s-{n}"), &thread, &server, &format!("s-{n}"), json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }), false)).await;
        asked(&mut host).await;
    }
    caller.send(&request_in("c-9", &thread, &server, "s-9", json!({ "jsonrpc": "2.0", "id": 9, "method": "initialize", "params": {} }), true)).await;
    assert_eq!(code(&reply(&mut caller, "c-9").await), pill_proto::MCP_BUSY, "a ninth session is refused");

    // Access narrowed mid-turn: both the caller and the host are told to
    // close it, and the next call is refused.
    client.done("mcp_server.set_access", json!({ "id": server, "access": { "audience": { "kind": "scoped", "projects": [other] }, "runtime": { "kind": "all" } } }));
    closed_all(&mut caller, &server).await;
    closed_all(&mut host, &server).await;
    caller.send(&request_in("c-10", &thread, &server, "s-1", json!({ "jsonrpc": "2.0", "id": 10, "method": "tools/list" }), true)).await;
    assert_eq!(code(&reply(&mut caller, "c-10").await), MCP_ACCESS_DENIED);

    // Moved to another host: both are sent their catalogs.
    client.done("mcp_server.update", json!({ "id": server, "host_node": moved_id }));
    catalog(&mut host, "the old host's catalog without it", |c| c.servers.is_empty()).await;
    catalog(&mut moved_to, "the new host's catalog with it", |c| c.servers.len() == 1).await;

    // On its own host, a turn is given it as `local`.
    client.done("mcp_server.set_access", json!({ "id": server, "access": { "audience": { "kind": "all" }, "runtime": { "kind": "all" } } }));
    let (_, local_turn) = running(&mut client, &mut moved_to, &moved_id, &docs).await;
    assert_eq!(local_turn.mcp_servers.iter().map(|s| s.local).collect::<Vec<_>>(), [true]);
}

/// S4 (M1, M3, P2-B): a call admitted before its turn's start was written
/// is failed, and cancelled on its host, once that turn ends, and a call
/// after it is refused as such while a list between turns goes on; a
/// server's own messages are throttled per session; a host holding the
/// most sessions it may ([`SESSIONS_PER_HOST_MOST`]) takes one more by
/// closing the one idle longest.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_early_call_ends_with_its_turn_notices_are_throttled_and_a_full_host_closes_its_idlest_session() {
    let scratch = Scratch::new("mcp-proxy-s4");
    let hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    client.harness("a-harness");
    let docs = client.created("project.create", json!({ "name": "Docs" }));
    let (host_id, _, mut host) = keyed(&hub, "Studio").await;
    let (rack_id, _, mut rack) = keyed(&hub, "Rack").await;
    let (caller_id, _, mut caller) = keyed(&hub, "Laptop").await;
    let open = json!({ "audience": { "kind": "all" }, "runtime": { "kind": "all" } });
    let add = |client: &mut Client, name: &str, at: &str| -> String {
        let added = client.done("mcp_server.add", json!({ "name": name, "host_node": at, "transport": { "kind": "stdio", "command": "docs-mcp" }, "access": open }));
        added["output"]["row"]["id"].as_str().unwrap().to_owned()
    };
    let server = add(&mut client, "docs", &host_id);
    catalog(&mut host, "the server's catalog", |c| c.servers.len() == 1).await;
    let racked: Vec<String> = (0..=FILLING).map(|n| add(&mut client, &format!("rack-{n}"), &rack_id)).collect();
    catalog(&mut rack, "the rack's catalog", |c| c.servers.len() == FILLING + 1).await;

    // Admitted before its turn's start is written, never answered.
    let t = client.created("thread.create", json!({ "title": "Early", "harness": "a-harness", "project": docs, "target": format!("node:{caller_id}") }));
    let thread = thread_id(&t);
    client.done("thread.send", json!({ "thread": t, "text": "Start" }));
    let wanted = thread.clone();
    let turn = caller.until("a turn", |f| if let HubFrame::StartTurn(s) = f { (s.thread == wanted).then(|| s.clone()) } else { None }).await;
    caller.applied(&turn.id).await;
    caller.send(&request_in("e-1", &thread, &server, "early", json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {} }), true)).await;
    let early = asked(&mut host).await;
    assert_eq!(early.message["method"], "initialize");
    // Its start is written (and seen), then its end.
    caller.send(&NodeFrame::Entry(mark_piece(&thread, 1, started()))).await;
    let th = thread.clone();
    caller.until("its start, acknowledged", move |frame| acked(frame, &th, 1)).await;
    tokio::time::sleep(Duration::from_millis(1500)).await;
    caller.send(&NodeFrame::Entry(mark_piece(&thread, 2, ended(TurnOutcome::Completed)))).await;
    let failed = reply(&mut caller, "e-1").await;
    assert_eq!((code(&failed), failed.error.as_deref()), (MCP_ACCESS_DENIED, Some(TURN_ENDED)), "{failed:?}");
    let cancelled = early.call_id.clone();
    host.until("its cancel on the host", move |f| matches!(f, HubFrame::McpProxyCancel(c) if c.call_id == cancelled).then_some(())).await;
    // A call after it is refused in so many words; a list goes on.
    caller.send(&request_in("e-2", &thread, &server, "early", json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {} }), true)).await;
    let over = reply(&mut caller, "e-2").await;
    assert_eq!((code(&over), over.error.as_deref()), (MCP_ACCESS_DENIED, Some(TURN_ENDED)), "{over:?}");
    // F3: nor a call shaped as a notification (`id: null`, or none).
    caller.send(&request_in("e-n1", &thread, &server, "early", json!({ "jsonrpc": "2.0", "id": null, "method": "tools/call", "params": {} }), false)).await;
    caller.send(&request_in("e-n2", &thread, &server, "early", json!({ "jsonrpc": "2.0", "method": "tools/call", "params": {} }), false)).await;
    // Neither reaches the host, as anything at all, in a while given them.
    let stray = tokio::time::timeout(Duration::from_millis(1500), host.until("a stray frame", |f| matches!(f, HubFrame::McpProxyReq(_) | HubFrame::McpProxyCancel(_)).then(|| format!("{f:?}")))).await;
    assert!(stray.is_err(), "an id-less call between turns reached its host: {stray:?}");
    caller.send(&request_in("e-3", &thread, &server, "early", json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/list" }), true)).await;
    let listed = asked(&mut host).await;
    assert_eq!(listed.message["method"], "tools/list", "a list between turns reaches its host");
    host.send(&answer(&listed)).await;
    assert!(reply(&mut caller, "e-3").await.message.unwrap().get("error").is_none());

    // A server's own messages: at most 64 of a session's in a second.
    for n in 0..100 {
        host.send(&NodeFrame::McpProxyServerNotice(McpProxyServerNotice { thread: thread.clone(), server: listed.server.clone(), session_id: Some("early".into()), message: json!({ "jsonrpc": "2.0", "method": "notifications/message", "params": { "n": n } }) })).await;
    }
    tokio::time::sleep(Duration::from_millis(1200)).await;
    host.send(&NodeFrame::McpProxyServerNotice(McpProxyServerNotice { thread: thread.clone(), server: listed.server.clone(), session_id: Some("early".into()), message: json!({ "jsonrpc": "2.0", "method": "sentinel" }) })).await;
    let mut passed = 0;
    caller
        .until("the sentinel", |f| match f {
            HubFrame::McpProxyServerNotice(n) if n.message["method"] == "sentinel" => Some(()),
            HubFrame::McpProxyServerNotice(_) => {
                passed += 1;
                None
            }
            _ => None,
        })
        .await;
    assert!((1..=64).contains(&passed), "{passed} of 100 passed in a second");

    // A host at its most sessions (#30691 §C: every one of 8 servers, 8 of
    // each per thread, across as many threads as it takes; none busy) takes
    // one more by closing the one idle longest; the opening goes through.
    let per_thread = FILLING * SESSIONS_PER_THREAD_MOST;
    let mut busy = Vec::new();
    for _ in 0..SESSIONS_PER_HOST_MOST.div_ceil(per_thread) {
        busy.push(running(&mut client, &mut caller, &caller_id, &docs).await.0);
    }
    for n in 0..SESSIONS_PER_HOST_MOST {
        let (t, s, k) = (n / per_thread, n / SESSIONS_PER_THREAD_MOST % FILLING, n % SESSIONS_PER_THREAD_MOST);
        caller.send(&request_in(&format!("r-{t}-{s}-{k}"), &busy[t], &racked[s], &format!("h-{t}-{s}-{k}"), json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }), false)).await;
        asked(&mut rack).await;
    }
    caller.send(&request_in("r-new", &busy[0], &racked[FILLING], "h-new", json!({ "jsonrpc": "2.0", "id": 65, "method": "initialize", "params": {} }), true)).await;
    let (first, idlest) = (racked[0].clone(), busy[0].clone());
    rack.until("the idlest session closed", move |f| matches!(f, HubFrame::McpProxyClose(c) if c.thread == idlest && c.server.as_str() == first && c.session_id.as_deref() == Some("h-0-0-0")).then_some(())).await;
    let opening = asked(&mut rack).await;
    assert_eq!((opening.message["method"].as_str(), opening.session_id.as_deref()), (Some("initialize"), Some("h-new")));
    rack.send(&answer(&opening)).await;
    let opened = reply(&mut caller, "r-new").await;
    assert!(opened.message.is_some_and(|m| m.get("error").is_none()), "the session past the most opens");
}

/// S4 (F2): a server taken from a thread while its place was away (access
/// narrowed then) is closed there as that place is welcomed again: the
/// close owed to it is sent, so not even a server local to it is used on.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_close_owed_while_its_place_was_away_is_sent_as_it_comes_back() {
    let scratch = Scratch::new("mcp-proxy-owed");
    let hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    client.harness("a-harness");
    let docs = client.created("project.create", json!({ "name": "Docs" }));
    let other = client.created("project.create", json!({ "name": "Other" }));
    let (host_id, _, mut host) = keyed(&hub, "Studio").await;
    let (caller_id, caller_key, mut caller) = keyed(&hub, "Laptop").await;
    let added = client.done("mcp_server.add", json!({
        "name": "docs", "host_node": host_id,
        "transport": { "kind": "stdio", "command": "docs-mcp" },
        "access": { "audience": { "kind": "scoped", "projects": [docs] }, "runtime": { "kind": "all" } },
    }));
    let server = added["output"]["row"]["id"].as_str().unwrap().to_owned();
    catalog(&mut host, "the server's catalog", |c| c.servers.len() == 1).await;
    let (_, turn) = running(&mut client, &mut caller, &caller_id, &docs).await;
    assert_eq!(turn.mcp_servers.len(), 1);

    // Away while its access is narrowed: nothing reaches it then.
    caller.close().await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    client.done("mcp_server.set_access", json!({ "id": server, "access": { "audience": { "kind": "scoped", "projects": [other] }, "runtime": { "kind": "all" } } }));
    tokio::time::sleep(Duration::from_millis(1500)).await;

    // Back: the close it was owed comes first.
    let mut caller = welcome(&hub, &caller_id, &caller_key).await;
    closed_all(&mut caller, &server).await;
}
