//! The hub's skills and MCP servers end to end, through a live hub and
//! stand-in nodes (`architecture/centralized-skills-and-mcp`, Slice 4):
//!
//! - a skill of several files reaches a node and an Isolated VM its access
//!   lets it into, each file read whole by its hash, and never one its
//!   audience (another project) or its runtime scope
//!   (`vms: false`, `vms` only) keeps it from;
//! - a node's own legacy `skills` and `mcp_servers` lists load cleanly
//!   across a restart and are never moved into the hub's;
//! - an MCP server is reached from another node and from a VM through the
//!   hub, stdio and HTTP alike, its command, address, plain values and
//!   secrets going to its host alone, never into a turn, an answer, a
//!   refusal or a test's words;
//! - fail closed: another project's thread, a VM for a server with
//!   `vms: false` (after a hub restart too, the VM by its project's target
//!   alone);
//! - its host away is a structured error, and the next call once it is back
//!   goes through; a caller or a host that goes mid-call ends that call
//!   cleanly on the other side.
//!
//! What this suite does not drive live, and where it is held instead: a
//! thread in a cloud sandbox (its link is dialled by the hub to a stand-in
//! sandbox server, `tests/sandbox_threads.rs`; the runtime a sandbox's link
//! is given and rebuilt with is held by `mcp_proxy::tests::resolution`), a
//! thread in a sealed compartment (no machine's place reaches one unless it
//! names it: `access_policy::tests`, `mcp_proxy::tests::resolution`, and
//! `tests/skills_mcp.rs`, where its tools are refused and its sight held),
//! a contact's conversation (never given any: `access_policy::tests`), and a
//! call's own time running out (120 s and its grace:
//! `mcp_proxy::tests::a_call_past_its_time_is_failed_as_too_slow_and_cancelled`).
//!
//! Run with `cargo test -p pill-hub --test plugins centralized_skills_mcp_e2e::`.

use crate::common;

use std::time::Duration;

use common::mcp::*;
use common::*;
use pill_hub::hub_skills::NOT_GIVEN as SKILL_NOT_GIVEN;
use pill_hub::mcp_proxy::NOT_GIVEN;
use pill_proto::vm::{VmDriverKind, VmReport, VmSettings};
use pill_proto::wire::{HubFrame, NodeFrame, StartTurn, HUB_MCP_PROXY_FEATURE, HUB_SKILLS_FEATURE};
use pill_proto::{McpProxyReply, McpServerStatus, McpTestResult, ThreadId, MCP_ACCESS_DENIED, MCP_HOST_OFFLINE};
use serde_json::{json, Value};

/// What a node that takes the hub's skills and MCP servers says it takes.
const BOTH: &[&str] = &["durable_steer", HUB_SKILLS_FEATURE, HUB_MCP_PROXY_FEATURE];
/// The same, for a machine that runs Isolated VMs.
const WITH_VMS: &[&str] = &["durable_steer", "microvm", HUB_SKILLS_FEATURE, HUB_MCP_PROXY_FEATURE];

const SKILL_MD: &str = "---\nname: bundle\ndescription: Many files, laid out whole.\n---\n# Bundle\nSee references/style.md.\n";
const STYLE: &str = "Write short sentences.\n";
const TIDY: &str = "#!/bin/sh\necho tidy\n";

/// What only a server's host may ever be told.
const STDIO_COMMAND: &str = "docs-mcp-e2e";
const STDIO_ARG: &str = "--from=/srv/e2e-docs";
const STDIO_ENV: &str = "e2e-plain-env-value";
const STDIO_SECRET: &str = "e2e-stdio-secret-0001";
const HTTP_URL: &str = "https://mcp.e2e-internal.example/v1?key=e2e-url-key";
const HTTP_HEADER: &str = "e2e-plain-header-value";
const HTTP_SECRET: &str = "Bearer e2e-http-secret-0002";
const NEVER_TOLD: [&str; 9] = [STDIO_COMMAND, STDIO_ARG, STDIO_ENV, STDIO_SECRET, HTTP_URL, "mcp.e2e-internal.example", "e2e-url-key", HTTP_HEADER, HTTP_SECRET];

fn leaks(what: &str, said: &impl serde::Serialize) {
    let text = serde_json::to_string(said).unwrap();
    for hidden in NEVER_TOLD {
        assert!(!text.contains(hidden), "{what} carries `{hidden}`: {text}");
    }
}

async fn welcomed(hub: &HubProcess, id: &str, key: &str, live: Option<&[ThreadId]>, features: &[&str]) -> StandIn {
    match StandIn::hello_full(&hub.address(), id, key, live, false, features).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("{id} not welcomed: {why}"),
    }
}

/// `node`'s Isolated VM said available, and seen so in places.
async fn vm_ready(client: &mut Client, node: &mut StandIn, id: &str) {
    node.send(&NodeFrame::Vm(VmReport { available: true, reason: None, driver: VmDriverKind::VirtualizationFramework, settings: VmSettings::default(), active: Vec::new() })).await;
    wait("the VM in places", SOON, || {
        let places = client.get("read", json!({ "name": "places.list" }));
        places["machines"].as_array().unwrap().iter().any(|m| m["id"] == id && m["microvm"]["available"] == true).then_some(())
    });
}

/// A thread of `project` (and `target`, if any) sent a message: its id, and
/// the turn `node` is sent for it.
async fn started_on(client: &mut Client, node: &mut StandIn, project: &str, target: Option<String>) -> (ThreadId, StartTurn) {
    let mut args = json!({ "title": "End to end", "harness": "a-harness", "project": project });
    if let Some(target) = target {
        args["target"] = json!(target);
    }
    let thread = client.created("thread.create", args);
    let id = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Go" }));
    let wanted = id.clone();
    let turn = node.until("a turn", move |f| if let HubFrame::StartTurn(t) = f { (t.thread == wanted).then(|| t.clone()) } else { None }).await;
    node.applied(&turn.id).await;
    (id, turn)
}

/// The turn's start written by its node and acknowledged.
async fn turn_started(node: &mut StandIn, thread: &ThreadId) {
    node.send(&NodeFrame::Entry(mark_piece(thread, 1, started()))).await;
    let t = thread.clone();
    node.until("its start, acknowledged", move |frame| acked(frame, &t, 1)).await;
}

fn slugs(turn: &StartTurn) -> Vec<&str> {
    turn.skills.iter().map(|skill| skill.slug.as_str()).collect()
}

fn names(turn: &StartTurn) -> Vec<&str> {
    turn.mcp_servers.iter().map(|server| server.name.as_str()).collect()
}

/// Every file of the skill `slug` the turn was given, read whole at `node`
/// by its hash: its path and its bytes.
async fn laid_out(node: &mut StandIn, turn: &StartTurn, slug: &str, n: &mut u32) -> Vec<(String, Vec<u8>, bool)> {
    let skill = turn.skills.iter().find(|skill| skill.slug == slug).unwrap_or_else(|| panic!("{slug} was not given"));
    let mut files = Vec::new();
    for file in &skill.files {
        *n += 1;
        let got = piece(node, *n, &file.sha256, 0).await;
        assert!(got.error.is_none(), "{}: {:?}", file.path, got.error);
        let body = bytes(&got);
        assert_eq!((body.len() as u64, got.size), (file.size, file.size), "{} read whole", file.path);
        assert_eq!(pill_proto::sha256_hex(&body), file.sha256, "{}", file.path);
        files.push((file.path.clone(), body, file.executable));
    }
    files.sort();
    files
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_skill_bundle_reaches_only_where_its_access_lets_it_and_legacy_lists_load_cleanly() {
    let scratch = Scratch::new("skills-mcp-e2e-skills");
    let mut hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_HARNESS", "a-harness")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let docs = client.created("project.create", json!({ "name": "Docs" }));
    let other = client.created("project.create", json!({ "name": "Other" }));
    let (laptop_id, laptop_key) = hub.pair("Laptop");
    let (mac_id, mac_key) = hub.pair("Studio");
    let mut laptop = welcomed(&hub, &laptop_id, &laptop_key, None, BOTH).await;
    let mut mac = welcomed(&hub, &mac_id, &mac_key, None, WITH_VMS).await;
    vm_ready(&mut client, &mut mac, &mac_id).await;

    // A bundle of three files, one that runs, for Docs alone, everywhere;
    // one kept from VMs; one for VMs alone; one for every open project.
    client.created("skill.create", json!({
        "slug": "bundle", "name": "Bundle",
        "access": { "audience": { "kind": "scoped", "projects": [docs] }, "runtime": { "kind": "all" } },
        "files": [
            { "path": "SKILL.md", "utf8": SKILL_MD },
            { "path": "references/style.md", "utf8": STYLE },
            { "path": "scripts/tidy.sh", "utf8": TIDY, "executable": true },
        ],
    }));
    let one = |client: &mut Client, slug: &str, runtime: Value| {
        client.created("skill.create", json!({ "slug": slug, "name": slug, "access": { "runtime": runtime }, "files": [{ "path": "SKILL.md", "utf8": format!("# {slug}\n") }] }));
    };
    one(&mut client, "no-vms", json!({ "kind": "scoped", "nodes": { "kind": "all" } }));
    one(&mut client, "vms-only", json!({ "kind": "scoped", "vms": true }));
    one(&mut client, "everywhere", json!({ "kind": "all" }));

    // On a node: the bundle whole, by each file's hash.
    let mut n = 0;
    let (_, on_node) = started_on(&mut client, &mut laptop, &docs, Some(format!("node:{laptop_id}"))).await;
    assert!(on_node.isolated.is_none());
    assert_eq!(slugs(&on_node), ["bundle", "everywhere", "no-vms"]);
    let files = laid_out(&mut laptop, &on_node, "bundle", &mut n).await;
    assert_eq!(
        files,
        [
            ("SKILL.md".to_owned(), SKILL_MD.as_bytes().to_vec(), false),
            ("references/style.md".to_owned(), STYLE.as_bytes().to_vec(), false),
            ("scripts/tidy.sh".to_owned(), TIDY.as_bytes().to_vec(), true),
        ]
    );

    // In an Isolated VM: by `vms` alone, never by its host node's say.
    let (_, in_vm) = started_on(&mut client, &mut mac, &docs, Some(format!("vm:{mac_id}"))).await;
    assert!(in_vm.isolated.is_some(), "the turn runs in the machine's VM");
    assert_eq!(slugs(&in_vm), ["bundle", "everywhere", "vms-only"]);
    assert_eq!(laid_out(&mut mac, &in_vm, "bundle", &mut n).await, files, "the same bundle, byte for byte");
    // A file of a skill its turn was not given is never read there.
    let kept_from_vm = on_node.skills.iter().find(|skill| skill.slug == "no-vms").unwrap().files[0].sha256.clone();
    n += 1;
    let refused = piece(&mut mac, n, &kept_from_vm, 0).await;
    assert_eq!(refused.error.as_deref(), Some(SKILL_NOT_GIVEN), "no-vms is never read in a VM");

    // Another project's thread: never the bundle, only what every project
    // gets.
    let (_, elsewhere) = started_on(&mut client, &mut laptop, &other, Some(format!("node:{laptop_id}"))).await;
    assert_eq!(slugs(&elsewhere), ["everywhere", "no-vms"]);

    // A node's own legacy lists (deprecated by the hub's) are kept as they
    // are, load cleanly across a restart, and never become the hub's.
    client.done("node.set_skills", json!({ "node": laptop_id, "skills": [{ "name": "old-notes", "from": "~/skills/old-notes" }] }));
    client.done("node.set_mcp_servers", json!({ "node": laptop_id, "servers": [{ "name": "old-docs", "target": "old-docs-mcp --stdio" }] }));
    laptop.close().await;
    mac.close().await;
    drop(client);
    hub.stop();
    hub.start_again();
    let mut client = hub.client();
    // Kept on the machine's row, or its place's when a place runs its
    // threads (one machine, one list).
    let nodes = client.get("read", json!({ "name": "record.rows", "args": { "collection": "nodes" } }));
    let places = client.get("read", json!({ "name": "record.rows", "args": { "collection": "places" } }));
    let rows: Vec<Value> = nodes["rows"].as_array().unwrap().iter().chain(places["rows"].as_array().unwrap()).cloned().collect();
    let row = rows.iter().find(|row| row["skills"].as_array().is_some_and(|s| s.iter().any(|skill| skill["name"] == "old-notes"))).cloned().unwrap_or_else(|| panic!("no legacy list kept: {rows:?}"));
    assert!(row["id"] == laptop_id.as_str() || row.to_string().contains(&laptop_id), "kept for the laptop: {row}");
    assert_eq!((row["skills"][0]["name"].as_str(), row["skills"][0]["on"].as_bool()), (Some("old-notes"), Some(true)), "{row}");
    assert_eq!(row["mcp_servers"][0]["name"], "old-docs", "{row}");
    let hubs = client.get("read", json!({ "name": "record.rows", "args": { "collection": "skills" } }));
    assert!(!hubs.to_string().contains("old-notes"), "never moved into the hub's skills: {hubs}");
    let servers = client.get("read", json!({ "name": "record.rows", "args": { "collection": "mcp_servers" } }));
    assert!(servers["rows"].as_array().unwrap().is_empty(), "{servers}");
    // And the hub's skills still reach the laptop's next turn.
    let mut laptop = welcomed(&hub, &laptop_id, &laptop_key, None, BOTH).await;
    let (_, after) = started_on(&mut client, &mut laptop, &docs, Some(format!("node:{laptop_id}"))).await;
    assert_eq!(slugs(&after), ["bundle", "everywhere", "no-vms"]);
    laptop.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn mcp_servers_are_reached_from_nodes_and_vms_through_the_hub_and_fail_closed_with_nothing_leaked() {
    let scratch = Scratch::new("skills-mcp-e2e-mcp");
    let mut hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_HARNESS", "a-harness")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let docs = client.created("project.create", json!({ "name": "Docs" }));
    let other = client.created("project.create", json!({ "name": "Other" }));
    let isolated = client.created("project.create", json!({ "name": "Isolated" }));
    let (host_id, host_key) = hub.pair("Rack");
    let (laptop_id, laptop_key) = hub.pair("Laptop");
    let (mac_id, mac_key) = hub.pair("Studio");
    let mut host = welcomed(&hub, &host_id, &host_key, None, BOTH).await;
    let mut laptop = welcomed(&hub, &laptop_id, &laptop_key, None, BOTH).await;
    let mut mac = welcomed(&hub, &mac_id, &mac_key, None, WITH_VMS).await;
    vm_ready(&mut client, &mut mac, &mac_id).await;
    client.done("project.set_target", json!({ "project": isolated, "target": format!("vm:{mac_id}") }));

    // A stdio server and an HTTP one on the rack, each with plain values
    // and a secret; one of them kept from VMs.
    let everywhere = json!({ "audience": { "kind": "all" }, "runtime": { "kind": "all" } });
    let stdio = client.done("mcp_server.add", json!({
        "name": "docs", "host_node": host_id,
        "transport": { "kind": "stdio", "command": STDIO_COMMAND, "args": [STDIO_ARG], "env": { "DOCS_ENV": STDIO_ENV } },
        "secrets": [{ "name": "DOCS_TOKEN", "value": STDIO_SECRET }],
        "access": everywhere,
    }))["output"]["row"]["id"].as_str().unwrap().to_owned();
    let http = client.done("mcp_server.add", json!({
        "name": "tracker", "host_node": host_id,
        "transport": { "kind": "http", "url": HTTP_URL, "headers": { "X-Team": HTTP_HEADER } },
        "secrets": [{ "name": "Authorization", "value": HTTP_SECRET }],
        "access": { "audience": { "kind": "all" }, "runtime": { "kind": "scoped", "nodes": { "kind": "all" }, "sandboxes": false, "vms": false } },
    }))["output"]["row"]["id"].as_str().unwrap().to_owned();
    // Its host alone is sent what it runs, its secrets with it.
    let sent = catalog(&mut host, "the rack's catalog", |c| c.servers.len() == 2).await;
    let text = serde_json::to_string(&sent).unwrap();
    for held in [STDIO_COMMAND, STDIO_SECRET, HTTP_URL, HTTP_SECRET] {
        assert!(text.contains(held), "the host is sent `{held}`");
    }
    for node in [&mut laptop, &mut mac] {
        let none = tokio::time::timeout(Duration::from_secs(2), node.until("no catalog of servers", |f| matches!(f, HubFrame::McpHostCatalog(c) if !c.servers.is_empty()).then_some(()))).await;
        assert!(none.is_err(), "a machine that hosts none is never sent one");
    }

    // From another node: both, by id and name alone; stdio and HTTP each
    // reach the host and answer.
    let (on_laptop, laptop_turn) = started_on(&mut client, &mut laptop, &docs, Some(format!("node:{laptop_id}"))).await;
    turn_started(&mut laptop, &on_laptop).await;
    assert_eq!(names(&laptop_turn), ["docs", "tracker"]);
    assert!(laptop_turn.mcp_servers.iter().all(|s| !s.local));
    leaks("a node's turn", &laptop_turn);
    for (n, server) in [&stdio, &http].into_iter().enumerate() {
        let call = format!("l-{n}");
        laptop.send(&request_in(&call, &on_laptop, server, "s-laptop", json!({ "jsonrpc": "2.0", "id": n, "method": "tools/call", "params": { "name": "search" } }), true)).await;
        let req = asked(&mut host).await;
        assert_eq!((req.server.as_str(), req.thread.clone()), (server.as_str(), on_laptop.clone()));
        host.send(&answer(&req)).await;
        let back = reply(&mut laptop, &call).await;
        assert!(back.message.as_ref().is_some_and(|m| m.get("error").is_none()), "{back:?}");
        leaks("an answer", &back);
    }

    // From a VM by its project's target alone: only what `vms` lets in.
    let (in_vm, vm_turn) = started_on(&mut client, &mut mac, &isolated, None).await;
    assert!(vm_turn.isolated.is_some(), "its project's target puts it in the VM");
    turn_started(&mut mac, &in_vm).await;
    assert_eq!(names(&vm_turn), ["docs"]);
    leaks("a VM's turn", &vm_turn);
    mac.send(&request_in("v-1", &in_vm, &stdio, "s-vm", json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {} }), true)).await;
    let req = asked(&mut host).await;
    host.send(&answer(&req)).await;
    assert!(reply(&mut mac, "v-1").await.message.is_some_and(|m| m.get("error").is_none()));
    mac.send(&request_in("v-2", &in_vm, &http, "s-vm", json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }), true)).await;
    let refused = reply(&mut mac, "v-2").await;
    assert_eq!((code(&refused), refused.error.as_deref()), (MCP_ACCESS_DENIED, Some(NOT_GIVEN)), "vms: false is refused in a VM: {refused:?}");
    leaks("a refusal", &refused);

    // Another project's thread is given both while they are every
    // project's; scoped to Docs, it is refused the next call.
    let (elsewhere, other_turn) = started_on(&mut client, &mut laptop, &other, Some(format!("node:{laptop_id}"))).await;
    assert_eq!(names(&other_turn), ["docs", "tracker"], "both are every open project's");
    client.done("mcp_server.set_access", json!({ "id": stdio, "access": { "audience": { "kind": "scoped", "projects": [docs, isolated] }, "runtime": { "kind": "all" } } }));
    turn_started(&mut laptop, &elsewhere).await;
    laptop.send(&request_in("o-1", &elsewhere, &stdio, "s-other", json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {} }), true)).await;
    let wrong = reply(&mut laptop, "o-1").await;
    assert_eq!((code(&wrong), wrong.error.as_deref()), (MCP_ACCESS_DENIED, Some(NOT_GIVEN)), "wrong project: {wrong:?}");

    // Its host away: a structured error saying so, never a hang; back, the
    // next call goes through.
    host.close().await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    laptop.send(&request_in("h-1", &on_laptop, &stdio, "s-laptop", json!({ "jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": {} }), true)).await;
    let away = reply(&mut laptop, "h-1").await;
    assert_eq!((code(&away), away.message.as_ref().and_then(|m| m.pointer("/id")).cloned()), (MCP_HOST_OFFLINE, Some(json!(7))), "{away:?}");
    assert!(away.error.as_deref().is_some_and(|why| why.contains("offline")), "{away:?}");
    leaks("its host away", &away);
    let mut host = welcomed(&hub, &host_id, &host_key, None, BOTH).await;
    catalog(&mut host, "the catalog again", |c| c.servers.len() == 2).await;
    laptop.send(&request_in("h-2", &on_laptop, &stdio, "s-laptop", json!({ "jsonrpc": "2.0", "id": 8, "method": "tools/call", "params": {} }), true)).await;
    let req = asked(&mut host).await;
    host.send(&answer(&req)).await;
    assert!(reply(&mut laptop, "h-2").await.message.is_some_and(|m| m.get("error").is_none()), "recovered");

    // The caller goes mid-call: its host is told to stop it. The host goes
    // mid-call: the caller is told at once.
    laptop.send(&request_in("d-1", &on_laptop, &stdio, "s-laptop", json!({ "jsonrpc": "2.0", "id": 9, "method": "tools/call", "params": {} }), true)).await;
    let pending = asked(&mut host).await;
    laptop.close().await;
    let cancelled = pending.call_id.clone();
    host.until("the call stopped on its host", move |f| matches!(f, HubFrame::McpProxyCancel(c) if c.call_id == cancelled).then_some(())).await;
    mac.send(&request_in("d-2", &in_vm, &stdio, "s-vm", json!({ "jsonrpc": "2.0", "id": 10, "method": "tools/call", "params": {} }), true)).await;
    asked(&mut host).await;
    host.close().await;
    let left = reply(&mut mac, "d-2").await;
    assert_eq!(code(&left), MCP_HOST_OFFLINE, "{left:?}");

    // Tried on its host: what it says is kept with every secret, address
    // and command put out of sight.
    let mut host = welcomed(&hub, &host_id, &host_key, None, BOTH).await;
    catalog(&mut host, "the catalog once more", |c| c.servers.len() == 2).await;
    let mut member = hub.client();
    let tried = http.clone();
    let tested = std::thread::spawn(move || member.done("mcp_server.test", json!({ "id": tried })));
    let test = host.until("a test", |f| if let HubFrame::McpTest(t) = f { Some(t.clone()) } else { None }).await;
    let said = format!("could not reach {HTTP_URL} with {HTTP_SECRET} and X-Team {HTTP_HEADER}");
    host.send(&NodeFrame::McpTestResult(McpTestResult { id: test.id.clone(), server: test.server.clone(), status: McpServerStatus::Error, tool_count: None, error: Some(said) })).await;
    tested.join().unwrap();
    let rows = client.get("read", json!({ "name": "record.rows", "args": { "collection": "mcp_servers" } }));
    let row = rows["rows"].as_array().unwrap().iter().find(|row| row["id"] == http.as_str()).cloned().unwrap();
    assert_eq!(row["status"], "error", "{row}");
    leaks("a test's words", &row["error"]);

    // A hub restart: what the VM's turn was given is worked out again from
    // its link and its project's target, so `vms: false` is still refused
    // there (never read as the machine itself), and what VMs may use still
    // goes through.
    drop(client);
    host.close().await;
    mac.close().await;
    hub.stop();
    hub.start_again();
    let live = [in_vm.clone()];
    let mut mac = welcomed(&hub, &mac_id, &mac_key, Some(&live), WITH_VMS).await;
    let mut host = welcomed(&hub, &host_id, &host_key, None, BOTH).await;
    catalog(&mut host, "the catalog after the restart", |c| c.servers.len() == 2).await;
    mac.send(&request_in("r-1", &in_vm, &http, "s-vm", json!({ "jsonrpc": "2.0", "id": 11, "method": "tools/call", "params": {} }), true)).await;
    let refused: McpProxyReply = reply(&mut mac, "r-1").await;
    assert_eq!((code(&refused), refused.error.as_deref()), (MCP_ACCESS_DENIED, Some(NOT_GIVEN)), "after a restart, still a VM: {refused:?}");
    mac.send(&request_in("r-2", &in_vm, &stdio, "s-vm", json!({ "jsonrpc": "2.0", "id": 12, "method": "tools/call", "params": {} }), true)).await;
    let req = asked(&mut host).await;
    assert_eq!(req.server.as_str(), stdio.as_str());
    host.send(&answer(&req)).await;
    let back = reply(&mut mac, "r-2").await;
    assert!(back.message.is_some_and(|m| m.get("error").is_none()), "what VMs may use goes through after a restart");
    mac.close().await;
    host.close().await;
}
