//! The skills and MCP servers the hub keeps for the workspace, through the
//! hub as a member's app and a thread's tools reach it: a skill's files
//! checked and kept on the hub's disk by their hash (the record given
//! their paths and hashes, never the bytes), read back whole only by the
//! member or a thread the skill's audience reaches; an MCP server's secret
//! values pasted by the member alone, kept under its own `mcp/<id>/`,
//! never in a row, an event or a read, and let go with the server.
//!
//! Run with `cargo test -p pill-hub --test plugins skills_mcp::`.

use crate::common;

use std::sync::Arc;

use common::*;
use pill_hub::pictures::base64_encode;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::{IdGen, NodeId, ThreadId};
use serde_json::{json, Value};

fn as_thread(hub: &Hub, thread: &str, now: i64) -> Client {
    connect_thread(hub, &ThreadId::parse(thread).unwrap(), now)
}

fn read(client: &mut Client, name: &str, args: Value) -> Result<Value, Value> {
    let answer = client.ask(json!({ "do": "read", "name": name, "args": args }));
    if answer["ok"] == true {
        Ok(answer["result"].clone())
    } else {
        Err(answer)
    }
}

fn said(refused: &Value) -> String {
    refused["error"].as_str().map(str::to_owned).unwrap_or_else(|| refused.to_string())
}

/// A thread's `mcp_server.*` over its socket: no tool of its own (MCP
/// servers are the member's, through Integrations), refused before the
/// way in is reached, so nothing is asked.
fn no_tool(refused: &Value, command: &str) {
    let tool = pill_hub::tools::tool_name(command);
    assert_eq!(said(refused), format!("`{tool}` is not one of this thread's tools"), "{refused}");
}

fn ids(rows: &Value) -> Vec<String> {
    rows["rows"].as_array().unwrap().iter().filter_map(|row| row["id"].as_str().map(str::to_owned)).collect()
}

fn on_disk(data: &std::path::Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(data.join("skill_blobs")).map(|dir| dir.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default();
    names.sort();
    names
}

const SKILL_MD: &str = "---\nname: notes\ndescription: Writes tidy notes.\n---\n# Notes\nKeep them short.";

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn skills_and_mcp_servers_are_kept_by_the_hub_and_seen_only_where_their_access_reaches() {
    let scratch = Scratch::new("skills-mcp");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let t0 = 1_900_000_000_000;
    let clock = Arc::new(ManualClock::at(t0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    let studio: NodeId = IdGen::new().id(1);
    member.done("node.pair", json!({ "id": studio, "name": "the studio", "public_key": pill_hub::keys::digest("a-node-key") }));
    let docs = member.created("project.create", json!({ "name": "Docs" }));
    let other = member.created("project.create", json!({ "name": "Other" }));
    let client_a = member.created("project.create", json!({ "name": "Client A" }));
    let sealed = member.created("compartment.create", json!({ "name": "A", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": client_a, "compartment": sealed }));
    let writer = member.created("thread.create", json!({ "project": docs, "title": "Write the docs" }));
    let outsider = member.created("thread.create", json!({ "project": other, "title": "Other work" }));
    let sealed_thread = member.created("thread.create", json!({ "project": client_a, "title": "Client A work" }));

    // The member adds a skill with its files: kept on disk by their hash,
    // the record given paths, hashes and sizes, the description read from
    // `SKILL.md`.
    let script = b"#!/bin/sh\necho tidy\n";
    let made = member.done("skill.create", json!({
        "slug": "notes", "name": "Notes",
        "files": [
            { "path": "SKILL.md", "utf8": SKILL_MD },
            { "path": "scripts/tidy.sh", "base64": base64_encode(script), "executable": true },
        ],
    }));
    let skill = made["output"]["row"]["id"].as_str().unwrap().to_owned();
    assert!(skill.starts_with("skl_"), "{made}");
    let mut wanted = vec![pill_proto::sha256_hex(SKILL_MD.as_bytes()), pill_proto::sha256_hex(script)];
    wanted.sort();
    assert_eq!(on_disk(&data), wanted);
    let rows = member.get("rows", json!({ "kind": "skill" }));
    let text = rows.to_string();
    assert!(!text.contains("Keep them short") && !text.contains("echo tidy"), "no bytes in the record: {text}");
    let listed = read(&mut member, "record.rows", json!({ "collection": "skills" })).unwrap();
    let row = &listed["rows"][0];
    assert_eq!((&row["description"], &row["version"], &row["access"]["audience"]["kind"]), (&json!("Writes tidy notes."), &json!(1), &json!("all")), "{row}");
    assert_eq!(row["files"][1], json!({ "path": "scripts/tidy.sh", "sha256": pill_proto::sha256_hex(script), "size": script.len(), "executable": true }));

    // Read back whole.
    let file = read(&mut member, "skill.get_file", json!({ "id": skill, "path": "SKILL.md" })).unwrap();
    assert_eq!((&file["utf8"], &file["size"]), (&json!(SKILL_MD), &json!(SKILL_MD.len())));
    let file = read(&mut member, "skill.get_file", json!({ "id": skill, "path": "scripts/tidy.sh" })).unwrap();
    assert_eq!(file["utf8"], String::from_utf8_lossy(script).as_ref());
    assert!(read(&mut member, "skill.get_file", json!({ "id": skill, "path": "../SKILL.md" })).is_err());
    assert!(said(&read(&mut member, "skill.get_file", json!({ "id": skill, "path": "nope.md" })).unwrap_err()).contains("not in the skill"));

    // Refused before anything is kept.
    let before = on_disk(&data);
    for (files, why) in [
        (json!([{ "path": "README.md", "utf8": "x" }]), "SKILL.md"),
        (json!([{ "path": "SKILL.md", "utf8": SKILL_MD }, { "path": "../x", "utf8": "x" }]), ".."),
        (json!([{ "path": "SKILL.md", "utf8": SKILL_MD, "base64": "eA==" }]), "once"),
        (json!([{ "path": "SKILL.md", "base64": "%%%" }]), "base64"),
    ] {
        let refused = member.cmd("skill.create", json!({ "slug": "bad", "name": "Bad", "files": files })).unwrap_err();
        assert!(said(&refused).contains(why), "{why}: {refused}");
    }
    assert_eq!(on_disk(&data), before, "a refused skill whose files never passed leaves nothing");

    // Its audience: everyone open (not the sealed compartment).
    let mut writer_client = as_thread(&hub, &writer, t0);
    let mut outsider_client = as_thread(&hub, &outsider, t0);
    let mut sealed_client = as_thread(&hub, &sealed_thread, t0);
    for (client, sees, who) in [(&mut writer_client, true, "writer"), (&mut outsider_client, true, "outsider"), (&mut sealed_client, false, "sealed")] {
        let rows = read(client, "record.rows", json!({ "collection": "skills" })).unwrap();
        assert_eq!(ids(&rows).contains(&skill), sees, "{who}: {rows}");
        // A skill's files are a lazy read since TP-2, a project's Hive
        // discussion's since its caller-tier parity (TP-4): each of these
        // (none has run anywhere, so none has a runtime the skill reaches)
        // is told of none, as of a skill not there, never its bytes.
        let file = read(client, "skill.get_file", json!({ "id": skill, "path": "SKILL.md" })).expect_err(who);
        assert!(file.to_string().contains(&format!("no skill {skill}")) && !file.to_string().contains("Keep them short"), "{who}: {file}");
    }
    // A Home thread is offered it, and held to the skills that reach where
    // it runs (`access_policy::allows`: its audience and its runtime): one
    // that has run nowhere yet has no runtime, so is told of none, as of a
    // skill not there, and never its bytes.
    let mut create: pill_proto::command::ThreadCreate = serde_json::from_value(json!({ "title": "Errands" })).unwrap();
    create.origin = Some(pill_proto::ThreadOrigin::Hub { why: "a Home thread's errands".into(), hidden: false, scope: None });
    let errands = match hub.record.apply(pill_proto::Envelope::new("tp2-errands", pill_proto::Actor::Hub, pill_proto::Command::ThreadCreate(create))).await.unwrap().output {
        pill_proto::Output::Created { row } => row.id,
        other => panic!("{other:?}"),
    };
    let mut home_client = as_thread(&hub, &errands, t0);
    let file = read(&mut home_client, "skill.get_file", json!({ "id": skill, "path": "SKILL.md" })).expect_err("no runtime yet");
    assert!(file.to_string().contains(&format!("no skill {skill}")) && !file.to_string().contains("Keep them short"), "{file}");
    // Scoped to Docs and the sealed project: the outsider no longer sees
    // it, and a reader sees only the projects it sees named.
    member.done("skill.set_access", json!({ "id": skill, "access": { "audience": { "kind": "scoped", "projects": [docs, client_a] }, "runtime": { "kind": "all" } } }));
    for (client, sees, who) in [(&mut writer_client, true, "writer"), (&mut outsider_client, false, "outsider"), (&mut sealed_client, true, "sealed")] {
        let rows = read(client, "record.rows", json!({ "collection": "skills" })).unwrap();
        assert_eq!(ids(&rows).contains(&skill), sees, "{who}: {rows}");
        if sees {
            let named = rows["rows"][0]["access"]["audience"]["projects"].as_array().unwrap().clone();
            assert_eq!(named.len(), 1, "{who} sees only its own project named: {named:?}");
        }
    }

    // A Home thread's change of a skill is a setting (Slice 4): asked of
    // the member, never applied by the thread, and its say of `kept` (the
    // hub's to fill) never taken. A project's worker is offered none of
    // these tools, its Hive is asked as Home is (TP-4), and a thread with a
    // sealed side is refused them.
    let mut create: pill_proto::command::ThreadCreate = serde_json::from_value(json!({ "title": "Set up the workspace" })).unwrap();
    create.origin = Some(pill_proto::ThreadOrigin::Hub { why: "the workspace's setup".into(), hidden: false, scope: None });
    let home = match hub.record.apply(pill_proto::Envelope::new("s4-home", pill_proto::Actor::Hub, pill_proto::Command::ThreadCreate(create))).await.unwrap().output {
        pill_proto::Output::Created { row } => row.id,
        other => panic!("{other:?}"),
    };
    let mut home_client = as_thread(&hub, &home, t0);
    let forged = json!([{ "path": "SKILL.md", "sha256": "0".repeat(64), "size": 1, "executable": false }]);
    let asked = home_client.cmd("skill.create", json!({ "slug": "forged", "name": "Forged", "kept": forged, "files": [{ "path": "SKILL.md", "utf8": SKILL_MD }] })).unwrap();
    assert!(asked["output"]["ask"]["id"].is_string(), "asked of the member: {asked}");
    assert!(!asked.to_string().contains(&"0".repeat(64)), "its `kept` never taken: {asked}");
    let asked = home_client.cmd("skill.delete", json!({ "id": skill })).unwrap();
    assert!(asked["output"]["ask"]["id"].is_string(), "{asked}");
    // A project's Hive (this discussion) finds them since TP-4
    // (`hive_full_lazy`): asked of the member as a Home thread's are.
    let asked = writer_client.cmd("skill.delete", json!({ "id": skill })).unwrap();
    assert!(asked["output"]["ask"]["id"].is_string(), "a project's Hive is asked: {asked}");
    for (name, args) in [("skill.delete", json!({ "id": skill })), ("skill.set_access", json!({ "id": skill, "access": { "audience": { "kind": "all" }, "runtime": { "kind": "all" } } }))] {
        assert!(sealed_client.cmd(name, args).is_err(), "{name}: a sealed thread's is refused");
    }
    // A thread whose role only reads is refused one too, however it sends
    // it.
    member.harness("a-harness");
    let role = member.created("role.create", json!({ "scope": { "kind": "project", "project": docs }, "name": "Reader", "reads_only": true, "harness": "a-harness" }));
    let mut create: pill_proto::command::ThreadCreate = serde_json::from_value(json!({ "title": "Look it over", "project": docs, "role": role })).unwrap();
    create.origin = Some(pill_proto::ThreadOrigin::Hub { why: "a role's work".into(), hidden: false, scope: None });
    let reader = match hub.record.apply(pill_proto::Envelope::new("s4-reader", pill_proto::Actor::Hub, pill_proto::Command::ThreadCreate(create))).await.unwrap().output {
        pill_proto::Output::Created { row } => row.id,
        other => panic!("{other:?}"),
    };
    let mut reader_client = as_thread(&hub, &reader, t0);
    assert!(reader_client.cmd("skill.delete", json!({ "id": skill })).is_err(), "a reader's is refused");
    let rows = read(&mut member, "record.rows", json!({ "collection": "skills" })).unwrap();
    assert_eq!(ids(&rows), vec![skill.clone()], "nothing applied before the member says yes: {rows}");
    // A change whose files would leave no whole skill is refused before a
    // file is kept.
    let before = on_disk(&data);
    let refused = member.cmd("skill.put_files", json!({ "id": skill, "upserts": [{ "path": "new.md", "utf8": "brand new bytes" }], "replace_all": true })).unwrap_err();
    assert!(said(&refused).contains("SKILL.md"), "{refused}");
    assert_eq!(on_disk(&data), before);
    // More files sent at once than a skill may hold: refused before any
    // is read or kept.
    let many: Vec<Value> = (0..=pill_proto::SKILL_FILES_MOST).map(|n| json!({ "path": format!("many/f{n}.md"), "utf8": format!("file {n}") })).collect();
    let refused = member.cmd("skill.put_files", json!({ "id": skill, "upserts": many })).unwrap_err();
    assert!(said(&refused).contains(&format!("at most {} files", pill_proto::SKILL_FILES_MOST)), "{refused}");
    assert_eq!(on_disk(&data), before, "none of them kept");
    // A new skill of as many: refused the same way, before anything is
    // read or kept.
    let mut many: Vec<Value> = (0..pill_proto::SKILL_FILES_MOST).map(|n| json!({ "path": format!("many/f{n}.md"), "utf8": format!("file {n}") })).collect();
    many.push(json!({ "path": "SKILL.md", "utf8": SKILL_MD }));
    let refused = member.cmd("skill.create", json!({ "slug": "many-files", "name": "Many files", "files": many })).unwrap_err();
    assert!(said(&refused).contains(&format!("at most {} files", pill_proto::SKILL_FILES_MOST)), "{refused}");
    assert_eq!(on_disk(&data), before, "none of them kept");

    // Files changed in one step; the ones no skill names stay until their
    // grace is past.
    member.done("skill.put_files", json!({ "id": skill, "upserts": [{ "path": "references/style.md", "utf8": "Be brief." }], "deletes": ["scripts/tidy.sh"] }));
    let listed = read(&mut member, "record.rows", json!({ "collection": "skills" })).unwrap();
    assert_eq!(listed["rows"][0]["version"], 3, "{listed}");
    assert!(on_disk(&data).contains(&pill_proto::sha256_hex(script)), "kept through its grace");

    // An MCP server with a secret header: the value pasted by the member,
    // kept under its own `mcp/<id>/`, never in a row, an event or a read.
    let value = "synthetic-bearer-0000";
    let added = member.done("mcp_server.add", json!({
        "name": "tracker", "host_node": studio,
        "transport": { "kind": "http", "url": "https://tracker.example/mcp", "headers": { "X-Team": "docs" } },
        "secrets": [{ "name": "Authorization", "value": value }],
    }));
    let server = added["output"]["row"]["id"].as_str().unwrap().to_owned();
    let listed = read(&mut member, "record.rows", json!({ "collection": "mcp_servers" })).unwrap();
    let row = &listed["rows"][0];
    let kept_at = format!("mcp/{server}/authorization");
    assert_eq!(row["secrets"], json!([{ "name": "Authorization", "secret_ref": kept_at }]), "{row}");
    assert_eq!(row["access"]["runtime"], json!({ "kind": "scoped", "nodes": { "kind": "specific", "nodes": [studio] }, "sandboxes": false, "vms": false }));
    let secrets = read(&mut member, "secrets.list", json!({})).unwrap();
    assert!(secrets["secrets"].as_array().unwrap().iter().any(|s| s["name"] == kept_at), "{secrets}");
    for seen in [member.get("rows", json!({ "kind": "mcp_server" })), json!(member.events()), secrets.clone(), listed.clone()] {
        assert!(!seen.to_string().contains(value), "the secret's value was read: {seen}");
    }
    // A thread never pastes one, and never changes a server at all: MCP
    // servers are the member's, through Integrations (`unify_clean`), so
    // even Home's thread is refused outright, nothing asked of the member.
    let pasted = home_client.cmd("mcp_server.update", json!({ "id": server, "secrets": [{ "name": "Authorization", "value": "synthetic-other" }] })).unwrap_err();
    assert!(!pasted.to_string().contains("synthetic-other"), "{pasted}");
    no_tool(&pasted, "mcp_server.update");
    for client in [&mut home_client, &mut sealed_client, &mut writer_client] {
        let refused = client.cmd("mcp_server.remove", json!({ "id": server })).unwrap_err();
        assert!(!refused.to_string().contains("tracker.example") && !refused.to_string().contains(value), "the server's address and secret never echoed: {refused}");
        no_tool(&refused, "mcp_server.remove");
    }
    // Sent past its tools, straight through the way in as the thread: the
    // member's alone, refused before a row or the key store is read.
    let as_home = pill_proto::Actor::Thread { thread: ThreadId::parse(&home).unwrap() };
    for (n, (name, args)) in [
        ("mcp_server.update", json!({ "id": server, "secrets": [{ "name": "Authorization" }] })),
        ("mcp_server.remove", json!({ "id": server })),
        ("mcp_server.test", json!({ "id": server })),
    ]
    .into_iter()
    .enumerate()
    {
        let command: pill_proto::Command = serde_json::from_value(json!({ "name": name, "args": args })).unwrap();
        let refused = hub.way.apply(pill_proto::Envelope::new(format!("home-mcp-{n}"), as_home.clone(), command)).await.unwrap_err();
        assert_eq!(refused, pill_proto::Rejected::MembersOnly { command: name.into() });
    }
    let asks = read(&mut member, "record.rows", json!({ "collection": "asks" })).unwrap();
    assert!(!asks.to_string().contains("mcp_server"), "no MCP server's change asked of the member: {asks}");
    // A change that keeps the secret by its name alone keeps it.
    member.done("mcp_server.update", json!({ "id": server, "secrets": [{ "name": "Authorization" }], "on": false }));
    let listed = read(&mut member, "record.rows", json!({ "collection": "mcp_servers" })).unwrap();
    assert_eq!((&listed["rows"][0]["secrets"][0]["secret_ref"], &listed["rows"][0]["on"]), (&json!(kept_at), &json!(false)));
    // Naming a secret no value was pasted for is refused.
    let refused = member.cmd("mcp_server.update", json!({ "id": server, "secrets": [{ "name": "Authorization" }, { "name": "X-Key" }] })).unwrap_err();
    assert!(said(&refused).contains("paste its value"), "{refused}");

    // Tried on its host (Slice 3): its host is not connected, so it is
    // kept as offline, saying so; a thread's test is refused (nothing
    // tried), a caller never says what a test found, and an unknown one is
    // not found.
    let rev = member.get("rows", json!({ "kind": "mcp_server" })).to_string();
    for args in [json!({ "id": server }), json!({ "id": server, "result": { "status": "ok", "tool_count": 9 } })] {
        no_tool(&home_client.cmd("mcp_server.test", args).unwrap_err(), "mcp_server.test");
    }
    let made_up = member.cmd("mcp_server.test", json!({ "id": server, "result": { "status": "ok", "tool_count": 9 } })).unwrap_err();
    assert!(said(&made_up).contains("the hub's to say"), "{made_up}");
    let ghost: pill_proto::McpServerId = IdGen::new().id(7);
    assert!(said(&member.cmd("mcp_server.test", json!({ "id": ghost })).unwrap_err()).contains("does not exist"));
    assert_eq!(member.get("rows", json!({ "kind": "mcp_server" })).to_string(), rev, "nothing refused changes a row");
    // Off: kept as an error saying so, its host never asked.
    member.done("mcp_server.test", json!({ "id": server }));
    let listed = read(&mut member, "record.rows", json!({ "collection": "mcp_servers" })).unwrap();
    assert_eq!(listed["rows"][0]["status"], "error", "{listed}");
    assert!(listed["rows"][0]["error"].as_str().unwrap_or_default().contains("is off"), "{listed}");
    // On, its host not connected: kept as offline, saying so.
    member.done("mcp_server.update", json!({ "id": server, "on": true }));
    member.done("mcp_server.test", json!({ "id": server }));
    let listed = read(&mut member, "record.rows", json!({ "collection": "mcp_servers" })).unwrap();
    assert_eq!(listed["rows"][0]["status"], "offline", "{listed}");
    assert!(listed["rows"][0]["error"].as_str().unwrap_or_default().contains("offline"), "{listed}");
    assert!(listed["rows"][0]["tool_count"].is_null());
    member.done("mcp_server.update", json!({ "id": server, "on": false }));
    // A node's own skill folders: the member's to list, of a paired node
    // connected that takes the hub's skills (`tests/hub_skills.rs`); one
    // not connected is refused, saying so.
    let refused = read(&mut member, "node.detect_local_skills", json!({ "node": studio })).unwrap_err();
    assert!(said(&refused).contains("not connected"), "{refused}");
    let stranger: NodeId = IdGen::new().id(9);
    assert!(said(&read(&mut member, "node.detect_local_skills", json!({ "node": stranger })).unwrap_err()).contains("no node"));
    // A project's Hive (this discussion) reaches the read since TP-4, never
    // refused by its tier: told what the member is, the studio not
    // connected (TP-4 Step 4, P2-4).
    let hive_said = said(&read(&mut writer_client, "node.detect_local_skills", json!({ "node": studio })).unwrap_err());
    assert!(!hive_said.contains("not one of this thread's tools") && hive_said.contains("not connected"), "{hive_said}");
    assert!(said(&read(&mut writer_client, "node.detect_local_skills", json!({ "node": stranger })).unwrap_err()).contains("no node"));

    // Removed: its secret goes with it.
    member.done("mcp_server.remove", json!({ "id": server }));
    let secrets = read(&mut member, "secrets.list", json!({})).unwrap();
    assert!(!secrets["secrets"].as_array().unwrap().iter().any(|s| s["name"] == kept_at), "{secrets}");

    // A deleted skill is gone for every reader.
    member.done("skill.delete", json!({ "id": skill }));
    assert!(read(&mut member, "skill.get_file", json!({ "id": skill, "path": "SKILL.md" })).is_err());
    drop(hub);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn told_again_kept_whole_and_cut_to_what_a_thread_may_know() {
    let scratch = Scratch::new("skills-mcp-again");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let t0 = 1_900_000_000_000;
    let clock = Arc::new(ManualClock::at(t0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    let studio: NodeId = IdGen::new().id(1);
    member.done("node.pair", json!({ "id": studio, "name": "the studio", "public_key": pill_hub::keys::digest("a-node-key") }));
    let docs = member.created("project.create", json!({ "name": "Docs" }));
    let writer = member.created("thread.create", json!({ "project": docs, "title": "Write the docs" }));
    let version_of = |hub: &Hub, name: &str| hub.keys.secret_names().into_iter().find(|(n, _)| n == name).map(|(_, v)| v);

    // An add told again (its answer lost) is the same add: the same server,
    // its secret kept once, never `IdReused`.
    let add = json!({
        "name": "tracker", "host_node": studio,
        "transport": { "kind": "http", "url": "https://tracker.example/mcp", "headers": {} },
        "secrets": [{ "name": "Authorization", "value": "synthetic-first" }],
    });
    let first = member.ask(json!({ "do": "command", "id": "add-tracker", "name": "mcp_server.add", "args": add }));
    assert_eq!(first["ok"], true, "{first}");
    let server = first["result"]["output"]["row"]["id"].as_str().unwrap().to_owned();
    let kept_at = format!("mcp/{server}/authorization");
    let v1 = version_of(&hub, &kept_at).expect("kept");
    let again = member.ask(json!({ "do": "command", "id": "add-tracker", "name": "mcp_server.add", "args": add }));
    assert_eq!(again["ok"], true, "told again: {again}");
    assert_eq!(again["result"]["output"]["row"]["id"], json!(server), "{again}");
    assert_eq!(version_of(&hub, &kept_at), Some(v1), "nothing kept again");
    assert_eq!(hub.keys.secret_names().iter().filter(|(n, _)| n.starts_with(&format!("mcp/{server}/"))).count(), 1);

    // A rotation, then a late retry of it and of the add: neither writes
    // over the value kept by the rotation.
    let rotate = json!({ "id": server, "secrets": [{ "name": "Authorization", "value": "synthetic-second" }] });
    let rotated = member.ask(json!({ "do": "command", "id": "rotate-tracker", "name": "mcp_server.update", "args": rotate }));
    assert_eq!(rotated["ok"], true, "{rotated}");
    let v2 = version_of(&hub, &kept_at).unwrap();
    assert!(v2 > v1);
    let late = member.ask(json!({ "do": "command", "id": "rotate-tracker", "name": "mcp_server.update", "args": rotate }));
    assert_eq!(late["ok"], true, "{late}");
    let late_add = member.ask(json!({ "do": "command", "id": "add-tracker", "name": "mcp_server.add", "args": add }));
    assert_eq!(late_add["ok"], true, "{late_add}");
    assert_eq!(version_of(&hub, &kept_at), Some(v2), "a late retry never undoes the rotation");

    // An address carrying a user or password is refused: the token goes in
    // a secret header.
    let refused = member.cmd("mcp_server.add", json!({ "name": "leaky", "host_node": studio, "transport": { "kind": "http", "url": "https://user:token@tracker.example/mcp", "headers": {} } })).unwrap_err();
    assert!(said(&refused).contains("secret header"), "{refused}");

    // A thread its audience reaches sees the server, but only its kind:
    // not its address, headers, or where its secrets are kept.
    let mut writer_client = as_thread(&hub, &writer, t0);
    let rows = read(&mut writer_client, "record.rows", json!({ "collection": "mcp_servers" })).unwrap();
    let row = &rows["rows"][0];
    assert_eq!((&row["id"], &row["transport"]), (&json!(server), &json!({ "kind": "http" })), "{row}");
    assert!(row.get("secrets").is_none(), "{row}");
    assert!(!rows.to_string().contains("tracker.example") && !rows.to_string().contains("mcp/"), "{rows}");
    // The member sees it whole.
    let rows = read(&mut member, "record.rows", json!({ "collection": "mcp_servers" })).unwrap();
    assert_eq!(rows["rows"][0]["transport"]["url"], "https://tracker.example/mcp");

    // A skill whose slug is taken leaves no file behind, though its files
    // would pass.
    member.done("skill.create", json!({ "slug": "notes", "name": "Notes", "files": [{ "path": "SKILL.md", "utf8": SKILL_MD }, { "path": "run.sh", "utf8": "echo run", "executable": true }] }));
    let before = on_disk(&data);
    let refused = member.cmd("skill.create", json!({ "slug": "notes", "name": "Again", "files": [{ "path": "SKILL.md", "utf8": "# brand new" }] })).unwrap_err();
    assert!(said(&refused).contains("kept already"), "{refused}");
    let ghost: pill_proto::ProjectId = IdGen::new().id(5);
    let refused = member
        .cmd("skill.create", json!({ "slug": "ghost", "name": "Ghost", "access": { "audience": { "kind": "scoped", "projects": [ghost] } }, "files": [{ "path": "SKILL.md", "utf8": "# ghost bytes" }] }))
        .unwrap_err();
    assert!(said(&refused).contains("no project"), "{refused}");
    assert_eq!(on_disk(&data), before, "nothing kept for a skill the record refuses");

    // A script sent again with no word of whether it runs still runs.
    let skill = read(&mut member, "record.rows", json!({ "collection": "skills" })).unwrap()["rows"][0]["id"].as_str().unwrap().to_owned();
    member.done("skill.put_files", json!({ "id": skill, "upserts": [{ "path": "run.sh", "utf8": "echo run faster" }] }));
    let rows = read(&mut member, "record.rows", json!({ "collection": "skills" })).unwrap();
    let run = rows["rows"][0]["files"].as_array().unwrap().iter().find(|f| f["path"] == "run.sh").unwrap().clone();
    assert_eq!(run["executable"], true, "{run}");
    // Said plainly, it is turned off.
    member.done("skill.put_files", json!({ "id": skill, "upserts": [{ "path": "run.sh", "utf8": "echo run faster", "executable": false }] }));
    let rows = read(&mut member, "record.rows", json!({ "collection": "skills" })).unwrap();
    assert_eq!(rows["rows"][0]["files"].as_array().unwrap().iter().find(|f| f["path"] == "run.sh").unwrap()["executable"], false);
    drop(hub);
}

fn told(member: &mut Client, id: &str, name: &str, args: &Value) -> Result<Value, Value> {
    let answer = member.ask(json!({ "do": "command", "id": id, "name": name, "args": args }));
    if answer["ok"] == true {
        Ok(answer["result"].clone())
    } else {
        Err(answer)
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_skill_command_told_again_is_answered_as_the_first_time_and_writes_nothing() {
    let scratch = Scratch::new("skills-again");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let t0 = 1_900_000_000_000;
    let clock = Arc::new(ManualClock::at(t0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    let skills = |member: &mut Client| read(member, "record.rows", json!({ "collection": "skills" })).unwrap()["rows"].as_array().unwrap().clone();

    // A new skill told again (its answer lost): the same skill, its
    // description read from `SKILL.md` as the first time; its slug, taken
    // by itself now, is no reason to refuse it.
    let create = json!({ "slug": "notes", "name": "Notes", "files": [{ "path": "SKILL.md", "utf8": SKILL_MD }, { "path": "run.sh", "utf8": "echo run", "executable": true }, { "path": "notes.md", "utf8": "a note" }] });
    let first = told(&mut member, "make-notes", "skill.create", &create).unwrap();
    let skill = first["output"]["row"]["id"].as_str().unwrap().to_owned();
    let kept = on_disk(&data);
    let again = told(&mut member, "make-notes", "skill.create", &create).unwrap();
    assert_eq!(again["output"], first["output"], "{again}");
    assert_eq!(skills(&mut member).len(), 1);
    assert_eq!(skills(&mut member)[0]["description"], "Writes tidy notes.");
    // The same id with other bytes is another command: refused as one,
    // and nothing written for it.
    let mut other = create.clone();
    other["files"][2]["utf8"] = json!("another note, never kept");
    let refused = told(&mut member, "make-notes", "skill.create", &other).unwrap_err();
    assert!(said(&refused).contains("already used for a different command"), "{refused}");
    assert_eq!(on_disk(&data), kept, "no file kept for a reused id");

    // So with an id the member chose.
    let chosen: pill_proto::SkillId = IdGen::new().id(11);
    let create_chosen = json!({ "id": chosen, "slug": "chosen", "name": "Chosen", "files": [{ "path": "SKILL.md", "utf8": SKILL_MD }] });
    let first = told(&mut member, "make-chosen", "skill.create", &create_chosen).unwrap();
    assert_eq!(first["output"]["row"]["id"], json!(chosen), "{first}");
    let again = told(&mut member, "make-chosen", "skill.create", &create_chosen).unwrap();
    assert_eq!(again["output"], first["output"], "{again}");

    // A change told again, a script sent with no word of whether it runs
    // and a file deleted: answered as the first time, never refused for a
    // file the first one took out.
    let put = json!({ "id": skill, "upserts": [{ "path": "run.sh", "utf8": "echo run faster" }], "deletes": ["notes.md"] });
    let first = told(&mut member, "change-notes", "skill.put_files", &put).unwrap();
    assert_eq!(first["output"], json!({ "kind": "done" }), "{first}");
    let kept = on_disk(&data);
    let again = told(&mut member, "change-notes", "skill.put_files", &put).unwrap();
    assert_eq!(again["output"], first["output"], "{again}");
    let row = skills(&mut member).into_iter().find(|row| row["id"] == json!(skill)).unwrap();
    assert_eq!(row["version"], 2, "{row}");
    let run = row["files"].as_array().unwrap().iter().find(|f| f["path"] == "run.sh").unwrap().clone();
    assert_eq!(run["executable"], true, "{run}");
    let mut other = put.clone();
    other["upserts"][0]["utf8"] = json!("echo never kept");
    let refused = told(&mut member, "change-notes", "skill.put_files", &other).unwrap_err();
    assert!(said(&refused).contains("already used for a different command"), "{refused}");
    assert_eq!(on_disk(&data), kept, "no file kept for a reused id");

    // A removed skill's id is taken for good: a new skill naming it is
    // refused before any of its files is kept.
    member.done("skill.delete", json!({ "id": chosen }));
    let kept = on_disk(&data);
    let refused = member.cmd("skill.create", json!({ "id": chosen, "slug": "reborn", "name": "Reborn", "files": [{ "path": "SKILL.md", "utf8": "# reborn, never kept" }] })).unwrap_err();
    assert!(said(&refused).contains("already exists"), "{refused}");
    assert_eq!(on_disk(&data), kept, "nothing kept for a skill whose id is taken");

    // A change told again late, once the bit it filled in changed or the
    // skill is gone: refused as a reused id (a known limit), and nothing
    // written for it.
    let late = member.done("skill.create", json!({ "slug": "late", "name": "Late", "files": [{ "path": "SKILL.md", "utf8": SKILL_MD }, { "path": "go.sh", "utf8": "echo go", "executable": true }] }));
    let late = late["output"]["row"]["id"].as_str().unwrap().to_owned();
    let put_late = json!({ "id": late, "upserts": [{ "path": "go.sh", "utf8": "echo go faster" }] });
    told(&mut member, "late-change", "skill.put_files", &put_late).unwrap();
    member.done("skill.put_files", json!({ "id": late, "upserts": [{ "path": "go.sh", "utf8": "echo go faster", "executable": false }] }));
    let kept = on_disk(&data);
    let refused = told(&mut member, "late-change", "skill.put_files", &put_late).unwrap_err();
    assert!(said(&refused).contains("already used for a different command"), "its bit changed since: {refused}");
    member.done("skill.delete", json!({ "id": late }));
    let refused = told(&mut member, "late-change", "skill.put_files", &put_late).unwrap_err();
    assert!(said(&refused).contains("already used for a different command"), "the skill gone since: {refused}");
    assert_eq!(on_disk(&data), kept, "nothing written for a late retry");

    // Its `SKILL.md` sent again with a description: the skill's anew.
    member.done("skill.put_files", json!({ "id": skill, "upserts": [{ "path": "SKILL.md", "utf8": "---\ndescription: Writes tidier notes.\n---\n# Notes" }] }));
    let row = skills(&mut member).into_iter().find(|row| row["id"] == json!(skill)).unwrap();
    assert_eq!((&row["description"], &row["version"]), (&json!("Writes tidier notes."), &json!(3)), "{row}");
    // One with none leaves it as it was.
    member.done("skill.put_files", json!({ "id": skill, "upserts": [{ "path": "SKILL.md", "utf8": "# Notes, undescribed" }] }));
    let row = skills(&mut member).into_iter().find(|row| row["id"] == json!(skill)).unwrap();
    assert_eq!(row["description"], "Writes tidier notes.", "{row}");
    drop(hub);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_secret_kept_for_another_server_is_refused_as_one_never_kept() {
    let scratch = Scratch::new("skills-mcp-foreign");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let t0 = 1_900_000_000_000;
    let clock = Arc::new(ManualClock::at(t0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    let studio: NodeId = IdGen::new().id(1);
    member.done("node.pair", json!({ "id": studio, "name": "the studio", "public_key": pill_hub::keys::digest("a-node-key") }));
    let http = json!({ "kind": "http", "url": "https://tracker.example/mcp", "headers": {} });
    let first = member.done("mcp_server.add", json!({ "name": "tracker", "host_node": studio, "transport": http, "secrets": [{ "name": "Authorization", "value": "synthetic-first" }] }));
    let tracker = first["output"]["row"]["id"].as_str().unwrap().to_owned();
    let theirs = format!("mcp/{tracker}/authorization");
    assert!(hub.keys.secret_names().iter().any(|(name, _)| *name == theirs));
    let second = member.done("mcp_server.add", json!({ "name": "other", "host_node": studio, "transport": http }));
    let other = second["output"]["row"]["id"].as_str().unwrap().to_owned();

    // Another server's secret, kept, and one never kept: the same words.
    let named = |at: &str| json!({ "id": other, "secrets": [{ "name": "Authorization", "secret_ref": at }] });
    let foreign = said(&member.cmd("mcp_server.update", named(&theirs)).unwrap_err());
    let missing = said(&member.cmd("mcp_server.update", named(&format!("mcp/{other}/authorization"))).unwrap_err());
    let elsewhere = said(&member.cmd("mcp_server.update", named("channel:chat:token")).unwrap_err());
    assert_eq!(foreign, missing, "no secret's being there is told");
    assert_eq!(foreign, elsewhere);
    assert!(foreign.contains("`Authorization`: paste its value"), "{foreign}");
    // So for a new server, which has no secret of its own yet.
    let added = said(&member.cmd("mcp_server.add", json!({ "name": "third", "host_node": studio, "transport": http, "secrets": [{ "name": "Authorization", "secret_ref": theirs }] })).unwrap_err());
    assert_eq!(added, foreign, "{added}");
    drop(hub);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_thread_choosing_an_id_is_refused_before_anything_is_read() {
    let scratch = Scratch::new("skills-mcp-chosen");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let t0 = 1_900_000_000_000;
    let clock = Arc::new(ManualClock::at(t0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    let studio: NodeId = IdGen::new().id(1);
    member.done("node.pair", json!({ "id": studio, "name": "the studio", "public_key": pill_hub::keys::digest("a-node-key") }));
    let docs = member.created("project.create", json!({ "name": "Docs" }));
    let writer = member.created("thread.create", json!({ "project": docs, "title": "Write the docs" }));
    // Straight through the way in, as the thread (its tools, Slice 4,
    // never show `id`): what the hub does before the record.
    let as_writer = pill_proto::Actor::Thread { thread: ThreadId::parse(&writer).unwrap() };
    let sent = |n: usize, name: &str, args: Value| {
        let command: pill_proto::Command = serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"));
        pill_proto::Envelope::new(format!("thread-{n}"), as_writer.clone(), command)
    };
    let chosen_refused = |refused: &pill_proto::Rejected, what: &str| {
        assert!(matches!(refused, pill_proto::Rejected::Invalid { reason } if reason == pill_record::CHOSEN_ID_REFUSED), "{what}: {refused:?}");
    };

    // A live skill's id, a removed one's, and one never used: the same
    // words, and no file kept for any.
    let live = member.done("skill.create", json!({ "slug": "live", "name": "Live", "files": [{ "path": "SKILL.md", "utf8": SKILL_MD }] }))["output"]["row"]["id"].as_str().unwrap().to_owned();
    let removed = member.done("skill.create", json!({ "slug": "removed", "name": "Removed", "files": [{ "path": "SKILL.md", "utf8": "# removed" }] }))["output"]["row"]["id"].as_str().unwrap().to_owned();
    member.done("skill.delete", json!({ "id": removed }));
    let fresh: pill_proto::SkillId = IdGen::new().id(21);
    let kept = on_disk(&data);
    for (n, id) in [json!(live), json!(removed), json!(fresh)].into_iter().enumerate() {
        let refused = hub.way.apply(sent(n, "skill.create", json!({ "id": id, "slug": "mine", "name": "Mine", "files": [{ "path": "SKILL.md", "utf8": "# a thread's, never kept" }] }))).await.unwrap_err();
        chosen_refused(&refused, &id.to_string());
    }
    assert_eq!(on_disk(&data), kept, "no file kept for a chosen id");

    // An MCP server's id and the secret kept for it: the same words as a
    // fresh id and one never kept, refused as the member's alone before a
    // row or the key store is read (`unify_clean`).
    let http = json!({ "kind": "http", "url": "https://tracker.example/mcp", "headers": {} });
    let first = member.done("mcp_server.add", json!({ "name": "tracker", "host_node": studio, "transport": http, "secrets": [{ "name": "Authorization", "value": "synthetic-first" }] }));
    let tracker = first["output"]["row"]["id"].as_str().unwrap().to_owned();
    let theirs = format!("mcp/{tracker}/authorization");
    let unused: pill_proto::McpServerId = IdGen::new().id(22);
    let versions = hub.keys.secret_names();
    for (n, (id, at)) in [(json!(tracker), theirs.clone()), (json!(unused), format!("mcp/{unused}/authorization"))].into_iter().enumerate() {
        let refused = hub.way.apply(sent(10 + n, "mcp_server.add", json!({ "id": id, "name": "mine", "host_node": studio, "transport": http, "secrets": [{ "name": "Authorization", "secret_ref": at }] }))).await.unwrap_err();
        assert_eq!(refused, pill_proto::Rejected::MembersOnly { command: "mcp_server.add".into() }, "{id}");
    }
    assert_eq!(hub.keys.secret_names(), versions, "nothing kept or changed in the key store");
    let servers = read(&mut member, "record.rows", json!({ "collection": "mcp_servers" })).unwrap();
    assert_eq!(ids(&servers), vec![tracker.clone()], "no server added");
    drop(hub);
}

/// Slice 4 (F1, F5): a Home thread's change of a skill is asked of the
/// member. His assistant's yes is refused, saying it is his own to approve;
/// his yes is finished by the hub as him: a new skill's files are kept and
/// read back whole. An MCP server is no thread's to change or test at all
/// (Integrations manages them, `unify_clean`): a thread's test is refused,
/// nothing asked and its host never asked; the member's own test is tried
/// on its host and what it found kept.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_home_threads_skill_changes_are_finished_on_the_members_yes_alone_and_mcp_servers_are_the_members() {
    use pill_proto::wire::{HubFrame, NodeFrame, HUB_MCP_PROXY_FEATURE};
    const KEY: &str = "the studio machine's own key, long enough";
    let scratch = Scratch::new("skills-mcp-yes");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let t0 = 1_900_000_000_000;
    let clock = Arc::new(ManualClock::at(t0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let connect = || Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    let mut member = connect();
    member.harness("a-harness");
    // An assistant line makes the owner's assistant thread.
    member.done("channel.add", json!({ "name": "Line", "kind": "example", "assistant": true }));
    let workspace = member.get("row", json!({ "kind": "workspace", "id": pill_proto::WORKSPACE_KEY }));
    let assistant = workspace["row"]["assistant_thread"].as_str().unwrap_or_else(|| panic!("no assistant thread: {workspace}")).to_owned();
    let home = member.created("thread.create", json!({ "title": "Set up the workspace", "harness": "a-harness" }));
    let mut home_client = as_thread(&hub, &home, t0);
    let mut mine = as_thread(&hub, &assistant, t0);
    let raised = |sent: &Value| -> Value {
        let ask = &sent["output"]["ask"];
        let (id, part) = (ask["id"].as_str().unwrap_or_else(|| panic!("no ask raised: {sent}")), ask["parts"][0]["id"].as_str().unwrap());
        json!({ "ask": id, "part": part, "value": { "kind": "yes" } })
    };

    // A skill of two files: the assistant's yes refused, the member's
    // finished as him, its files kept and read back whole.
    let style = "Be brief.";
    let sent = home_client.cmd("skill.create", json!({ "slug": "notes", "name": "Notes", "files": [{ "path": "SKILL.md", "utf8": SKILL_MD }, { "path": "references/style.md", "utf8": style }] })).unwrap();
    let yes = raised(&sent);
    let refused = mine.cmd("ask.answer", yes.clone()).unwrap_err();
    assert!(said(&refused).contains("member's own to approve"), "{refused}");
    assert!(ids(&read(&mut member, "record.rows", json!({ "collection": "skills" })).unwrap()).is_empty(), "nothing made on the assistant's yes");
    member.done("ask.answer", yes);
    let skills = read(&mut member, "record.rows", json!({ "collection": "skills" })).unwrap();
    let made = ids(&skills);
    assert_eq!(made.len(), 1, "made on the member's yes: {skills}");
    for (path, body) in [("SKILL.md", SKILL_MD), ("references/style.md", style)] {
        let file = read(&mut member, "skill.get_file", json!({ "id": made[0], "path": path })).unwrap();
        assert_eq!(file["utf8"], json!(body), "{path}: {file}");
    }

    // A server's test: a thread's refused, nothing asked; the member's
    // tries it on its host, and what the host found is kept.
    let studio: NodeId = IdGen::new().id(1);
    member.done("node.pair", json!({ "id": studio, "name": "the studio", "public_key": pill_hub::keys::digest(KEY) }));
    let address = format!("ws://{}", hub.node_address());
    let mut host = match StandIn::hello_full(&address, studio.as_str(), KEY, None, false, &["durable_steer", HUB_MCP_PROXY_FEATURE]).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    };
    let added = member.done("mcp_server.add", json!({ "name": "tracker", "host_node": studio, "transport": { "kind": "http", "url": "https://tracker.example/mcp", "headers": {} } }));
    let server = added["output"]["row"]["id"].as_str().unwrap().to_owned();
    for client in [&mut home_client, &mut mine] {
        no_tool(&client.cmd("mcp_server.test", json!({ "id": server })).unwrap_err(), "mcp_server.test");
    }
    let asks = read(&mut member, "record.rows", json!({ "collection": "asks" })).unwrap();
    assert!(!asks.to_string().contains("mcp_server"), "no MCP server's test asked: {asks}");
    let mut answering = connect();
    let tried = server.clone();
    let answered = std::thread::spawn(move || answering.done("mcp_server.test", json!({ "id": tried })));
    let test = host.until("the test on its host", |f| if let HubFrame::McpTest(t) = f { Some(t.clone()) } else { None }).await;
    assert_eq!(test.server.as_str(), server);
    host.send(&NodeFrame::McpTestResult(pill_proto::McpTestResult { id: test.id.clone(), server: test.server.clone(), status: pill_proto::McpServerStatus::Ok, tool_count: Some(3), error: None })).await;
    answered.join().unwrap();
    let servers = read(&mut member, "record.rows", json!({ "collection": "mcp_servers" })).unwrap();
    assert_eq!((&servers["rows"][0]["status"], &servers["rows"][0]["tool_count"]), (&json!("ok"), &json!(3)), "{servers}");
    drop((home_client, mine, member));
    host.close().await;
    hub.stop().await;
}
