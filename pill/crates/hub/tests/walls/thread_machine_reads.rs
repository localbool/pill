//! The machine reads a thread makes since 100% MCP tool parity (TP-2):
//! `git.detect`, `memory.detect` and `node.detect_local_skills` name only
//! the machines a place the thread may see runs on (a machine whose place
//! is kept for a sealed compartment is never named outside it), and
//! `git.verify` from a thread sends a kept secret only for a Git account
//! already bound to it that the thread reaches, on that account's own
//! forge, address and login: never an unbound `git:` secret, never to an
//! address the thread names, and refused before anything goes out. A
//! machine a thread is told of is told without its home folder, which names
//! its user: the member alone reads that.
//!
//! Run with `cargo test -p pill-hub --test walls thread_machine_reads::`.

use crate::common;

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::{IdGen, NodeId, ThreadId};
use serde_json::{json, Value};

fn read(client: &mut Client, name: &str, args: Value) -> Result<Value, Value> {
    let answer = client.ask(json!({ "do": "read", "name": name, "args": args }));
    if answer["ok"] == true {
        Ok(answer["result"].clone())
    } else {
        Err(answer)
    }
}

/// A read that may wait on the hub's own work, off the runtime's threads.
fn read_off(client: &mut Client, name: &str, args: Value) -> Result<Value, Value> {
    tokio::task::block_in_place(|| read(client, name, args))
}

fn machines(detected: &Value) -> usize {
    detected["machines"].as_array().map_or(0, Vec::len)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_threads_machine_reads_and_git_checks_stay_within_what_it_reaches() {
    let scratch = Scratch::new("thread-machine-reads");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let t0 = 1_900_000_000_000;
    let clock = Arc::new(ManualClock::at(t0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let node_id: NodeId = IdGen::new().id(1);
    let key = "the-key-this-node-was-given";
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    member.done("node.pair", json!({ "id": node_id, "name": "the client's box", "public_key": pill_hub::keys::digest(key) }));
    let client_a = member.created("project.create", json!({ "name": "Client A" }));
    let sealed = member.created("compartment.create", json!({ "name": "Client", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": client_a, "compartment": sealed }));
    let mut create: pill_proto::command::ThreadCreate = serde_json::from_value(json!({ "title": "Errands" })).unwrap();
    create.origin = Some(pill_proto::ThreadOrigin::Hub { why: "a Home thread's errands".into(), hidden: false, scope: None });
    let home = match hub.record.apply(pill_proto::Envelope::new("tp2-machine-reads-home", pill_proto::Actor::Hub, pill_proto::Command::ThreadCreate(create))).await.unwrap().output {
        pill_proto::Output::Created { row } => row.id,
        other => panic!("{other:?}"),
    };
    let mut thread = connect_thread(&hub, &ThreadId::parse(&home).unwrap(), t0);
    // Paired, not connected: its place is made as it is paired, and each
    // machine read answers from what the hub kept, never waiting on it.
    let place = tokio::task::block_in_place(|| {
        wait("the machine's place", SOON, || {
            let places = member.get("rows", json!({ "kind": "place" }));
            places.as_array()?.iter().find(|place| place["row"]["node"].as_str() == Some(node_id.as_str())).map(|place| place["row"]["id"].clone())
        })
    });

    // Open to every project: the open Home thread is told of the machine.
    assert_eq!(machines(&read_off(&mut thread, "git.detect", json!({})).expect("git.detect")), 1);
    // Kept for the sealed compartment: never named to the open thread, by
    // any machine read, and named as one not paired; the member still is.
    member.done("reach.set", json!({ "target": { "kind": "place", "place": place }, "reach": { "projects": { "kind": "only", "projects": [client_a] }, "threads": { "kind": "none" } } }));
    let detected = read_off(&mut thread, "git.detect", json!({})).expect("git.detect");
    assert_eq!(machines(&detected), 0, "{detected}");
    assert!(!detected.to_string().contains("the client's box"), "{detected}");
    let memory = read_off(&mut thread, "memory.detect", json!({})).expect("memory.detect");
    assert_eq!(machines(&memory), 0, "{memory}");
    assert!(!memory.to_string().contains("the client's box"), "{memory}");
    let refused = read_off(&mut thread, "node.detect_local_skills", json!({ "node": node_id })).expect_err("not told of it");
    assert!(refused.to_string().contains(&format!("no node {node_id}")), "{refused}");
    assert_eq!(machines(&read_off(&mut member, "git.detect", json!({})).expect("the member's git.detect")), 1);

    // `git.verify`: a kept `git:` secret no account binds yet, asked to go
    // to an address the thread names, is refused before anything is sent;
    // so is one an account binds, asked of another address. A listener
    // stands where it would have gone, and is never reached.
    assert_eq!(member.ask(json!({ "do": "secret", "name": "git:client-gh", "value": "ghp_kept_for_the_client" }))["ok"], true);
    member.done("git_account.add", json!({ "forge": "gitlab", "base_url": "https://git.example.com", "login": "me", "sign_in": { "kind": "app", "secret_ref": "git:me@git.example.com", "how": "token" } }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let reached = Arc::new(AtomicUsize::new(0));
    let counting = reached.clone();
    let listening = tokio::spawn(async move {
        while let Ok((_stream, _)) = listener.accept().await {
            counting.fetch_add(1, Ordering::SeqCst);
        }
    });
    let elsewhere = format!("https://127.0.0.1:{port}");
    for asked in [
        json!({ "forge": "forgejo", "base_url": elsewhere, "login": "x", "sign_in": { "kind": "app", "secret_ref": "git:client-gh", "how": "token" } }),
        json!({ "forge": "gitlab", "base_url": elsewhere, "login": "me", "sign_in": { "kind": "app", "secret_ref": "git:me@git.example.com", "how": "token" } }),
        json!({ "forge": "gitlab", "base_url": "https://git.example.com", "login": "someone-else", "sign_in": { "kind": "app", "secret_ref": "git:me@git.example.com", "how": "token" } }),
    ] {
        let verified = read_off(&mut thread, "git.verify", asked.clone()).expect("git.verify answers");
        assert_eq!((verified["ok"].as_bool(), verified["checked"].as_str()), (Some(false), Some("nothing")), "{asked}: {verified}");
        assert_eq!(verified["reason"], pill_hub::git_setup::THREAD_GIT_SECRET_REFUSED, "{asked}: {verified}");
        assert!(!verified.to_string().contains("ghp_kept_for_the_client"), "{verified}");
    }
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(reached.load(Ordering::SeqCst), 0, "nothing went out for a thread's refused check");
    listening.abort();
}

/// A machine's home folder names its user: the member reads it, on its row
/// and in `memory.detect`, and a thread that reaches the machine is told of
/// the machine by both and of its home by neither.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_machines_home_is_the_members_to_read_and_no_threads() {
    const HOME: &str = "/Users/ana-the-owner";
    let scratch = Scratch::new("thread-machine-home");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let t0 = 1_900_000_000_000;
    let clock = Arc::new(ManualClock::at(t0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let node: NodeId = IdGen::new().id(1);
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    member.done("node.pair", json!({ "id": node, "name": "the studio", "public_key": pill_hub::keys::digest("the-key-this-node-was-given") }));
    let as_hub = |id: &str, command: pill_proto::Command| hub.record.apply(pill_proto::Envelope::new(id, pill_proto::Actor::Hub, command));
    let said = pill_proto::command::NodeReported { node: node.clone(), os: "macOS 27".into(), sandbox: None, capacity: None, threads_dir: None, home: Some(HOME.into()) };
    as_hub("home-said", pill_proto::Command::HubNodeReported(said)).await.unwrap();
    let mut create: pill_proto::command::ThreadCreate = serde_json::from_value(json!({ "title": "Errands" })).unwrap();
    create.origin = Some(pill_proto::ThreadOrigin::Hub { why: "a Home thread's errands".into(), hidden: false, scope: None });
    let home_thread = match as_hub("home-thread", pill_proto::Command::ThreadCreate(create)).await.unwrap().output {
        pill_proto::Output::Created { row } => row.id,
        other => panic!("{other:?}"),
    };
    let mut thread = connect_thread(&hub, &ThreadId::parse(&home_thread).unwrap(), t0);
    // Its place, by which the thread reaches it.
    tokio::task::block_in_place(|| {
        wait("the machine's place", SOON, || {
            let places = member.get("rows", json!({ "kind": "place" }));
            places.as_array()?.iter().any(|place| place["row"]["node"].as_str() == Some(node.as_str())).then_some(())
        })
    });

    let row_told = |client: &mut Client, more: Value| {
        let mut args = json!({ "collection": "nodes" });
        args.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        let answer = read_off(client, "record.rows", args).expect("record.rows");
        let rows = answer["rows"].as_array().unwrap_or_else(|| panic!("no rows: {answer}")).clone();
        rows.into_iter().find(|row| row["id"] == json!(node)).unwrap_or_else(|| panic!("the machine is not told of: {answer}"))
    };
    let detected = |client: &mut Client| {
        let answer = read_off(client, "memory.detect", json!({})).expect("memory.detect");
        assert_eq!(machines(&answer), 1, "{answer}");
        answer["machines"][0].clone()
    };
    assert_eq!(row_told(&mut member, json!({ "view": "full" }))["home"], HOME);
    assert_eq!(detected(&mut member)["home"], HOME);
    for more in [json!({}), json!({ "view": "full" }), json!({ "id": node }), json!({ "id": node, "view": "full" }), json!({ "fields": ["id", "home"] })] {
        let row = row_told(&mut thread, more.clone());
        assert!(row.get("home").is_none() && !row.to_string().contains("ana-the-owner"), "{more}: {row}");
    }
    let machine = detected(&mut thread);
    assert_eq!(machine["node"], json!(node), "{machine}");
    assert!(machine.get("home").is_none() && !machine.to_string().contains("ana-the-owner"), "{machine}");
}

/// A machine taken away from the work it served (renamed, then kept for a
/// sealed project) is named to no thread by the routines still pinned to it:
/// a run refused there says so in its log by no name, and so does a watcher
/// the hub can no longer place, in the routine's row and the ask that it
/// stopped. The member is told which it is on turning one on.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_routines_log_names_no_machine_its_readers_are_not_told_of() {
    const TAKEN: &str = "SECRET vault";
    let scratch = Scratch::new("thread-run-log-machine");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let t0 = 1_900_000_000_000;
    let clock = Arc::new(ManualClock::at(t0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let node: NodeId = IdGen::new().id(1);
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    member.done("node.pair", json!({ "id": node, "name": "the studio", "public_key": pill_hub::keys::digest("the-key-this-node-was-given") }));
    let vault = member.created("project.create", json!({ "name": "Client A" }));
    let sealed = member.created("compartment.create", json!({ "name": "Client", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": vault, "compartment": sealed }));
    let mut create: pill_proto::command::ThreadCreate = serde_json::from_value(json!({ "title": "Errands" })).unwrap();
    create.origin = Some(pill_proto::ThreadOrigin::Hub { why: "a Home thread's errands".into(), hidden: false, scope: None });
    let home = match hub.record.apply(pill_proto::Envelope::new("run-log-home", pill_proto::Actor::Hub, pill_proto::Command::ThreadCreate(create))).await.unwrap().output {
        pill_proto::Output::Created { row } => row.id,
        other => panic!("{other:?}"),
    };
    let mut thread = connect_thread(&hub, &ThreadId::parse(&home).unwrap(), t0);
    let place = tokio::task::block_in_place(|| {
        wait("the machine's place", SOON, || {
            let places = member.get("rows", json!({ "kind": "place" }));
            places.as_array()?.iter().find(|place| place["row"]["node"].as_str() == Some(node.as_str())).map(|place| place["row"]["id"].clone())
        })
    });

    let on = json!({ "kind": "node", "node": node });
    let script = json!({ "kind": "argv", "program": "sweep" });
    let sweeps = json!({ "kind": "script", "script": script, "runs_on": on });
    let turns = json!({ "kind": "turn", "text": "Look." });
    let pinned = member.created("routine.create", json!({ "scope": { "kind": "workspace" }, "name": "Sweep", "when": { "kind": "manual" }, "does": sweeps }));
    let set = json!({ "ends": { "kind": "never" }, "target": format!("node:{node}") });
    let turning = member.created("routine.create", json!({ "scope": { "kind": "workspace" }, "name": "Digest", "when": { "kind": "manual" }, "does": turns, "settings": set }));
    let watching = member.created("routine.create", json!({ "scope": { "kind": "workspace" }, "name": "Watch", "when": { "kind": "watch", "script": script, "runs_on": on }, "does": turns }));

    member.done("node.rename", json!({ "node": node, "name": TAKEN }));
    member.done("place.update", json!({ "place": place, "name": TAKEN }));
    member.done("reach.set", json!({ "target": { "kind": "place", "place": place }, "reach": { "projects": { "kind": "only", "projects": [vault] }, "threads": { "kind": "none" } }, "force": true }));
    for routine in [&pinned, &turning] {
        member.created("routine.run_now", json!({ "routine": routine }));
    }

    let rows = |client: &mut Client, collection: &str| read_off(client, "record.rows", json!({ "collection": collection, "view": "full" })).expect("record.rows");
    // The hub finds the watcher can run there no more, and it is turned off.
    tokio::task::block_in_place(|| {
        wait("the watcher to stop", SOON, || {
            let routines = rows(&mut member, "routines");
            let row = routines["rows"].as_array()?.iter().find(|row| row["id"] == json!(watching))?.clone();
            (row["state"] == "off").then_some(())
        })
    });
    let runs = rows(&mut thread, "runs");
    let failed: Vec<&Value> = runs["rows"].as_array().unwrap().iter().filter(|run| run["result"] == "failed").collect();
    assert_eq!(failed.len(), 2, "the thread reads both runs: {runs}");
    assert!(failed.iter().all(|run| run["error"].as_str().is_some_and(|why| !why.is_empty()) && run["error"] == run["outcome"]["message"]), "{runs}");
    let routines = rows(&mut thread, "routines");
    let watcher = routines["rows"].as_array().unwrap().iter().find(|row| row["id"] == json!(watching)).expect("the thread sees the watcher").clone();
    assert!(watcher["watch"].to_string().contains("its watcher can never run where it is pinned"), "{watcher}");
    for (what, told) in [("runs", runs.clone()), ("routines", routines.clone()), ("asks", rows(&mut thread, "asks")), ("notices", rows(&mut thread, "notices"))] {
        assert!(!told.to_string().contains(TAKEN), "{what}: {told}");
    }
    // The run log is kept so, whoever reads it; the member is told as he acts.
    assert!(!rows(&mut member, "runs").to_string().contains(TAKEN));
    let why = member.cmd("routine.turn_on", json!({ "routine": watching })).expect_err("it may not run there");
    assert!(why.to_string().contains(TAKEN), "{why}");
}
