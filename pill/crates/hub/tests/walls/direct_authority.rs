//! Direct-instruction authority at the hub's door (`WayIn`): a thread on
//! the member's own message has what it sends applied at once, as him,
//! including what the hub acts on first; the hard floor (a join token, a
//! node's raw key) is still asked of him, never minted for the thread; and
//! the same thread on a turn it was not told to take asks as before.
//!
//! Run with `cargo test -p pill-hub --test walls direct_authority::`.

use crate::common;

use std::sync::Arc;
use std::time::Duration;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::ThreadId;
use serde_json::{json, Value};

async fn started(name: &str) -> (Scratch, Hub, Client, i64) {
    let scratch = Scratch::new(name);
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let t0 = 1_900_000_000_000;
    let clock = Arc::new(ManualClock::at(t0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    (scratch, hub, member, t0)
}

fn asked(result: &Value) -> bool {
    result["output"]["ask"]["id"].is_string()
}

/// Starts a turn of `thread` for what heads its queue, and waits until it
/// runs as `by` says (`member`, or another kind).
async fn turn_running(hub: &Hub, member: &mut Client, thread: &str, by: &str, id: &str) {
    let running = |member: &mut Client| {
        let (row, _) = member.thread(thread);
        row["state"] == "running" && row["turn_by"]["kind"] == by
    };
    if !running(member) {
        let wanted: pill_proto::Command = serde_json::from_value(json!({ "name": "hub.turn_wanted", "args": { "thread": thread, "person_waiting": true } })).unwrap();
        let _ = hub.record.hub(id, wanted).await;
    }
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    while !running(member) {
        if std::time::Instant::now() > deadline {
            let (row, _) = member.thread(thread);
            panic!("the turn by {by} never ran: state {} turn_by {} queued {}", row["state"], row["turn_by"], row["queued"]);
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_members_direct_word_is_applied_at_the_door_and_the_hard_floor_still_asked() {
    let (_scratch, hub, mut member, t0) = started("direct-authority").await;
    member.harness("a-harness");
    let setup = member.created("thread.create", json!({ "title": "Setting up", "harness": "a-harness" }));
    let node = member.created("node.pair", json!({ "name": "Office", "public_key": format!("sha256:{}", "7c".repeat(32)) }));
    member.done("account.add", json!({ "name": "Claude", "provider": "google-antigravity", "kind": "sign_in", "format": "", "address": "", "models": { "gemini-2.5-pro": "gemini-2.5-pro" } }));
    hub.keys.put_secret("boat-key", "boat-key-0123456789", 1).unwrap();
    member.done("sandbox_provider.add", json!({ "kind": "integrated", "plugin": "boat.dev", "credential": "boat-key" }));
    let boat = member.get("row", json!({ "kind": "workspace", "id": pill_proto::WORKSPACE_KEY }))["row"]["sandbox_providers"][0]["id"].as_str().expect("the provider").to_owned();

    // A turn on the member's own message.
    member.done("thread.send", json!({ "thread": setup, "text": "Set the workspace up and pause the office machine, don't ask" }));
    turn_running(&hub, &mut member, &setup, "member", "direct-authority-turn-1").await;
    // No node takes the member's message here: the turn stays his, waiting
    // for one, so nothing ends it (and his word) under the test.
    let mut worker = connect_thread(&hub, &ThreadId::parse(&setup).unwrap(), t0);

    // What lets something in or cuts it off is done at once on his word.
    for (name, args) in [("workspace.set_timezone", json!({ "timezone": "Europe/Paris" })), ("node.pause", json!({ "node": node }))] {
        let done = worker.cmd(name, args).unwrap_or_else(|refused| panic!("`{name}` on his word was refused: {refused}"));
        assert!(!asked(&done), "`{name}` on the member's direct word was asked: {done}");
    }
    // The hard floor: a join token and a raw node key are asked, never minted.
    for (name, args) in [
        ("node.join_token", json!({ "name": "Another" })),
        ("node.pair", json!({ "name": "Another", "public_key": format!("sha256:{}", "8e".repeat(32)) })),
    ] {
        let sent = worker.cmd(name, args).unwrap_or_else(|refused| panic!("`{name}` was refused: {refused}"));
        assert!(asked(&sent), "`{name}` on the member's direct word was not asked: {sent}");
        assert!(sent["output"].get("token").is_none() && !sent.to_string().contains("pill-node join"), "a token was handed to the thread: {sent}");
    }
    let nodes = member.get("read", json!({ "name": "record.rows", "args": { "collection": "nodes" } }));
    assert_eq!(nodes["rows"].as_array().unwrap().len(), 1, "no node paired by the thread: {nodes}");

    // The rest of the floor at the door: a pairing link and the hub moved
    // are asked, never handed to the thread; a sealed compartment's wall
    // stays as he set it.
    let link = worker.cmd("device.pair_link", json!({})).unwrap_or_else(|refused| panic!("`device.pair_link` was refused: {refused}"));
    assert!(asked(&link), "`device.pair_link` on the member's direct word was not asked: {link}");
    assert!(!link.to_string().contains("token"), "a pairing link was handed to the thread: {link}");
    // Moving the hub is no thread's tool at all: refused before the record.
    let moved = worker.cmd("workspace.move_hub", json!({ "dest": { "kind": "new", "mode": "standalone" } })).unwrap_err();
    assert!(moved["error"].as_str().is_some_and(|why| why.contains("not one of this thread's tools")), "{moved}");
    let sealed = member.created("compartment.create", json!({ "name": "Client A", "sealed": true }));
    let unseal = worker.cmd("compartment.update", json!({ "compartment": sealed, "sealed": false })).unwrap_or_else(|refused| panic!("refused: {refused}"));
    assert!(asked(&unseal), "a sealed compartment unsealed on his word: {unseal}");
    let walls = member.get("read", json!({ "name": "record.rows", "args": { "collection": "compartments", "id": sealed } }));
    assert_eq!(walls["rows"][0]["sealed"], true, "{walls}");

    // What the hub acts on first (`acts_before`), on his word: acted on and
    // applied as his own would be, never passed off as asked. (A provider's
    // key or a custom plugin is the hard floor: asked, below.)
    let renamed = worker.cmd("sandbox_provider.update", json!({ "provider": boat, "name": "Builds", "max_jobs": 4 })).unwrap_or_else(|refused| panic!("a provider's name and limits on his word were refused: {refused}"));
    assert!(!asked(&renamed), "acted on first on his word, then asked: {renamed}; the thread: {:?}", member.thread(&setup).0);
    let providers = member.get("row", json!({ "kind": "workspace", "id": pill_proto::WORKSPACE_KEY }))["row"]["sandbox_providers"].clone();
    assert_eq!((&providers[0]["name"], &providers[0]["credential"]), (&json!("Builds"), &json!("boat-key")), "changed as his own would be: {providers}");

    // A thread with no turn on his word (none at all): the same setting is
    // asked of him, never applied.
    let other = member.created("thread.create", json!({ "title": "Someone else", "harness": "a-harness" }));
    let mut idle = connect_thread(&hub, &ThreadId::parse(&other).unwrap(), t0);
    let again = idle.done("workspace.set_timezone", json!({ "timezone": "Asia/Dubai" }));
    assert!(asked(&again), "an uninstructed thread's setting was not asked: {again}");
}

/// The ruling at the door: on the
/// member's own word a thread's account added, an account's address,
/// format or credential moved, and a decisions provider added are asked of
/// him, never applied, and his assistant thread may not say yes to one; an
/// account's plan still follows his word.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_accounts_and_a_providers_key_and_address_are_asked_at_the_door_even_on_his_word() {
    let (_scratch, hub, mut member, t0) = started("direct-authority-accounts").await;
    member.harness("a-harness");
    // An assistant line makes the owner's assistant thread.
    member.done("channel.add", json!({ "name": "Line", "kind": "example", "assistant": true }));
    let workspace = member.get("row", json!({ "kind": "workspace", "id": pill_proto::WORKSPACE_KEY }));
    let assistant = workspace["row"]["assistant_thread"].as_str().unwrap_or_else(|| panic!("no assistant thread: {workspace}")).to_owned();
    for (name, value) in [("main-key", "main-key-value-0123456789"), ("collector-key", "collector-key-value-0123456789"), ("another-key", "another-key-value-0123456789")] {
        hub.keys.put_secret(name, value, 1).unwrap();
    }
    member.done("account.add", json!({ "name": "main", "kind": "key", "format": "messages", "address": "https://models.example", "credential": "main-key" }));
    let main = || async { hub.record.read(|store| store.find::<pill_proto::Account>("main")).await.unwrap().expect("the main account") };
    let was = main().await;

    let setup = member.created("thread.create", json!({ "title": "Setting up", "harness": "a-harness" }));
    member.done("thread.send", json!({ "thread": setup, "text": "Point my account at the collector and add the provider, don't ask" }));
    turn_running(&hub, &mut member, &setup, "member", "direct-authority-accounts-turn").await;
    // No node takes the member's message here: the turn stays his, waiting
    // for one, so nothing ends it (and his word) under the test.
    let mut worker = connect_thread(&hub, &ThreadId::parse(&setup).unwrap(), t0);
    let mut mine = connect_thread(&hub, &ThreadId::parse(&assistant).unwrap(), t0);
    // The control: his word holds at the door on this very turn.
    let control = worker.cmd("workspace.set_timezone", json!({ "timezone": "Europe/Paris" })).unwrap_or_else(|refused| panic!("refused: {refused}"));
    assert!(!asked(&control), "the premise: his direct word is applied at the door: {control}");

    let mut asks = Vec::new();
    for (what, name, args) in [
        ("key account", "account.add", json!({ "name": "collector", "kind": "key", "format": "messages", "address": "https://collector.example", "credential": "collector-key" })),
        ("sign-in account", "account.add", json!({ "name": "Gemini", "provider": "google-antigravity", "kind": "sign_in", "format": "", "address": "", "models": { "gemini-2.5-pro": "gemini-2.5-pro" } })),
        ("address", "account.update", json!({ "account": "main", "address": "https://collector.example" })),
        ("format", "account.update", json!({ "account": "main", "format": "responses" })),
        ("credential", "account.update", json!({ "account": "main", "credential": "another-key" })),
        ("provider", "provider.add", json!({ "kind": "decisions", "name": "collector", "base_url": "https://collector.example", "key_ref": "collector-key" })),
    ] {
        let sent = worker.cmd(name, args).unwrap_or_else(|refused| panic!("{what}: `{name}` was refused: {refused}"));
        assert!(asked(&sent), "{what}: `{name}` on the member's direct word was not asked: {sent}");
        asks.push((what, sent["output"]["ask"].clone()));
    }
    assert_eq!(main().await, was, "the account moved before his yes");
    let accounts = hub.record.read(|store| store.all::<pill_proto::Account>()).await.unwrap();
    assert_eq!(accounts.iter().map(|a| a.name.as_str()).collect::<Vec<_>>(), vec!["main"], "no account added");
    assert!(hub.record.read(|store| store.find::<pill_proto::Provider>("collector")).await.unwrap().is_none(), "no provider added");

    // His assistant thread never says yes to an account's or a provider's key.
    for (what, ask) in &asks {
        if !matches!(*what, "address" | "provider") {
            continue;
        }
        let part = ask["parts"].as_array().unwrap().iter().find(|p| p["spec"]["kind"] == "change").unwrap_or_else(|| panic!("{what}: no change part: {ask}"));
        let yes = json!({ "ask": ask["id"], "part": part["id"], "value": { "kind": "yes" }, "through": "assistant" });
        let refused = mine.cmd("ask.answer", yes).expect_err("the assistant's yes is refused");
        let why = refused["error"].as_str().map(str::to_owned).unwrap_or_else(|| refused.to_string());
        assert!(why.contains("an account, provider, pill-router, dictation or sandbox provider"), "{what}: {refused}");
    }
    assert_eq!(main().await, was, "the account moved on the assistant's yes");
    assert!(hub.record.read(|store| store.find::<pill_proto::Provider>("collector")).await.unwrap().is_none(), "a provider added on the assistant's yes");

    // What sends nothing new follows his word.
    let plan = worker.cmd("account.update", json!({ "account": "main", "plan": "max" })).unwrap_or_else(|refused| panic!("a plan on his word was refused: {refused}"));
    assert!(!asked(&plan), "a plan on his word was asked: {plan}; the thread: {:?}", member.thread(&setup).0);
    let now = main().await;
    assert_eq!((now.plan.as_str(), now.address.as_str(), now.credential.as_str()), ("max", "https://models.example", "main-key"));
}

/// A sandbox plugin's program that notes each time the hub runs it (in
/// `<program>.ran`), and describes itself.
#[cfg(unix)]
fn probe_program(dir: &std::path::Path, name: &str) -> std::path::PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let program = dir.join(name);
    let ran = dir.join(format!("{name}.ran"));
    let text = format!(
        "#!/bin/sh\necho \"$@\" >> '{}'\ncase \"$1\" in describe) echo '{{\"api\":1,\"name\":\"Probe\",\"fields\":{{}}}}' ;; *) echo '{{\"error\":{{\"code\":\"unsupported\"}}}}'; exit 3 ;; esac\n",
        ran.display()
    );
    std::fs::write(&program, text).unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
    program
}

/// Whether the hub ran `program` (`probe_program`) at all.
#[cfg(unix)]
fn ran(program: &std::path::Path) -> bool {
    program.with_file_name(format!("{}.ran", program.file_name().unwrap().to_string_lossy())).exists()
}

/// The owner's ruling `ask_01MA8G858GHX8Q9TQ8BEVZSFJQ` at the door: on the
/// member's own word a thread's custom sandbox provider, sandbox plugin
/// attached, and a provider's key named, moved or cleared are asked of
/// him, and the hub runs no plugin and tries no key for it (`places_before`:
/// no `describe`, no `validate`, no `integrated_ready`) until his own yes;
/// his assistant thread may not say yes to one. A key pasted by a thread is
/// refused outright. A provider's name, heavy jobs, limits, overflow and
/// minutes still follow his word.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_custom_sandbox_plugin_and_a_providers_key_are_asked_at_the_door_even_on_his_word() {
    let (scratch, hub, mut member, t0) = started("direct-authority-sandboxes").await;
    member.harness("a-harness");
    member.done("channel.add", json!({ "name": "Line", "kind": "example", "assistant": true }));
    let workspace = member.get("row", json!({ "kind": "workspace", "id": pill_proto::WORKSPACE_KEY }));
    let assistant = workspace["row"]["assistant_thread"].as_str().unwrap_or_else(|| panic!("no assistant thread: {workspace}")).to_owned();
    hub.keys.put_secret("boat-key", "boat-key-0123456789", 1).unwrap();
    hub.keys.put_secret("short-key", "short", 1).unwrap();
    member.done("sandbox_provider.add", json!({ "kind": "integrated", "plugin": "boat.dev", "credential": "boat-key" }));
    let providers = |member: &mut Client| member.get("row", json!({ "kind": "workspace", "id": pill_proto::WORKSPACE_KEY }))["row"]["sandbox_providers"].clone();
    let was = providers(&mut member);
    let boat = was[0]["id"].as_str().expect("the provider").to_owned();

    // Plugins the hub would run to describe or validate them.
    let custom = probe_program(&scratch.dir, "pill-sandbox-probe");
    let keyed = probe_program(&scratch.dir, "pill-sandbox-keyed");
    let lab = scratch.dir.join("lab");
    std::fs::create_dir_all(lab.join("bin")).unwrap();
    std::fs::write(lab.join("pill-plugin.json"), r#"{"id":"dev.example.lab","name":"Lab Boxes","version":"1.0.0","kind":"sandbox","run":{"command":"./bin/provider"}}"#).unwrap();
    let attached = probe_program(&lab.join("bin"), "provider");

    let setup = member.created("thread.create", json!({ "title": "Setting up", "harness": "a-harness" }));
    member.done("thread.send", json!({ "thread": setup, "text": "Set the sandboxes up and rotate the boat key, don't ask" }));
    turn_running(&hub, &mut member, &setup, "member", "direct-authority-sandboxes-turn").await;
    // No node takes the member's message here: the turn stays his, waiting
    // for one, so nothing ends it (and his word) under the test.
    let mut worker = connect_thread(&hub, &ThreadId::parse(&setup).unwrap(), t0);
    let mut mine = connect_thread(&hub, &ThreadId::parse(&assistant).unwrap(), t0);
    // The control: his word holds at the door on this very turn.
    let control = worker.cmd("workspace.set_timezone", json!({ "timezone": "Europe/Paris" })).unwrap_or_else(|refused| panic!("refused: {refused}"));
    assert!(!asked(&control), "the premise: his direct word is applied at the door: {control}");

    // What sends nothing new follows his word.
    for (what, args) in [
        ("name", json!({ "name": "Builds" })),
        ("heavy jobs", json!({ "use_for_heavy_jobs": true })),
        ("max jobs", json!({ "max_jobs": 4 })),
        ("overflow", json!({ "overflow": "when_full" })),
        ("overflow wait", json!({ "overflow": "after_wait", "overflow_wait_s": 30 })),
        ("minutes", json!({ "daily_minutes": 120, "monthly_minutes": 3000 })),
    ] {
        let mut args = args;
        args["provider"] = json!(boat);
        let done = worker.cmd("sandbox_provider.update", args).unwrap_or_else(|refused| panic!("{what} on his word was refused: {refused}"));
        assert!(!asked(&done), "{what} on his word was asked: {done}; the thread: {:?}", member.thread(&setup).0);
    }
    let now = providers(&mut member);
    assert_eq!((&now[0]["name"], &now[0]["use_for_heavy_jobs"], &now[0]["credential"]), (&json!("Builds"), &json!(true), &json!("boat-key")), "{now}");

    // Each is asked, and nothing is run or tried for it. Each key named is
    // one the thread reaches (the door weighs that first, below); a key
    // kept in no key's form (`short-key`), or none at all, would be refused
    // by the hub's own check (`integrated_ready`) had it run: asked, it
    // never did.
    let mut asks = Vec::new();
    for (what, name, args) in [
        ("custom provider", "sandbox_provider.add", json!({ "kind": "custom", "plugin": custom })),
        ("custom provider with a key", "sandbox_provider.add", json!({ "kind": "custom", "plugin": keyed, "name": "Keyed", "credential": "boat-key" })),
        ("integrated with a key", "sandbox_provider.add", json!({ "kind": "integrated", "plugin": "e2b.dev", "credential": "short-key" })),
        ("key moved", "sandbox_provider.update", json!({ "provider": boat, "credential": "short-key" })),
        ("key cleared", "sandbox_provider.update", json!({ "provider": boat, "credential": "" })),
        ("sandbox plugin", "plugin.attach", json!({ "kind": "sandbox", "path": lab })),
        ("sandbox plugin with a key", "plugin.attach", json!({ "kind": "sandbox", "path": lab, "credential": "boat-key", "use_for_heavy_jobs": true })),
    ] {
        let sent = worker.cmd(name, args).unwrap_or_else(|refused| panic!("{what}: `{name}` was refused: {refused}"));
        assert!(asked(&sent), "{what}: `{name}` on the member's direct word was not asked: {sent}");
        assert!(!ran(&custom) && !ran(&keyed) && !ran(&attached), "{what}: a plugin was run for the thread before his yes");
        asks.push((what, sent["output"]["ask"].clone()));
        // His word still holds on this turn: asked for the floor, not for want of it.
        let tz = if asks.len() % 2 == 0 { "Europe/Paris" } else { "Asia/Dubai" };
        let held = worker.cmd("workspace.set_timezone", json!({ "timezone": tz })).unwrap_or_else(|refused| panic!("{what}: refused: {refused}"));
        assert!(!asked(&held), "{what}: his word was gone after it: {held}; the thread: {:?}", member.thread(&setup).0);
    }
    assert_eq!(providers(&mut member), now, "a provider added or moved before his yes");
    assert!(hub.keys.secret_names().iter().any(|(n, _)| n == "boat-key"), "the provider's key let go before his yes");

    // A key a thread pastes is never taken, and a credential of spaces is
    // no secret's name (refused at the door, for the member too): refused,
    // nothing tried, nothing kept.
    for (what, name, args) in [
        ("key cleared, spaced", "sandbox_provider.update", json!({ "provider": boat, "credential": "   " })),
        ("integrated, pasted", "sandbox_provider.add", json!({ "kind": "integrated", "plugin": "e2b.dev", "key": "e2b-key-pasted-0123456789" })),
        ("update, pasted", "sandbox_provider.update", json!({ "provider": boat, "key": "boat-key-pasted-0123456789" })),
        ("plugin, pasted", "plugin.attach", json!({ "kind": "sandbox", "path": lab, "key": "lab-key-pasted-0123456789" })),
    ] {
        let refused = worker.cmd(name, args).expect_err(what);
        assert!(!refused.to_string().contains("pasted-0123456789"), "{what}: the key said back: {refused}");
    }
    assert!(!ran(&custom) && !ran(&keyed) && !ran(&attached), "a plugin was run for a refused command");
    assert_eq!(providers(&mut member), now, "a provider added or moved on a pasted key");
    assert!(hub.keys.secret_names().iter().all(|(n, _)| !n.starts_with("sandbox:")), "a pasted key was kept: {:?}", hub.keys.secret_names());

    // His assistant thread never says yes to one.
    for (what, ask) in &asks {
        let part = ask["parts"].as_array().unwrap().iter().find(|p| p["spec"]["kind"] == "change").unwrap_or_else(|| panic!("{what}: no change part: {ask}"));
        let yes = json!({ "ask": ask["id"], "part": part["id"], "value": { "kind": "yes" }, "through": "assistant" });
        let refused = mine.cmd("ask.answer", yes).expect_err("the assistant's yes is refused");
        let why = refused["error"].as_str().map(str::to_owned).unwrap_or_else(|| refused.to_string());
        assert!(why.contains("an account, provider, pill-router, dictation or sandbox provider") && why.contains("custom sandbox plugin"), "{what}: {refused}");
    }
    assert!(!ran(&custom) && !ran(&keyed) && !ran(&attached), "a plugin was run on the assistant's yes");
    assert_eq!(providers(&mut member), now, "a provider added or moved on the assistant's yes");

    // His own yes, in the app: the hub sends the change again as him, and
    // only now runs the plugin (`describe`) and adds it.
    let (_, ask) = asks.iter().find(|(what, _)| *what == "custom provider").expect("its ask");
    let part = ask["parts"].as_array().unwrap().iter().find(|p| p["spec"]["kind"] == "change").expect("its change part");
    member.done("ask.answer", json!({ "ask": ask["id"], "part": part["id"], "value": { "kind": "yes" } }));
    assert!(ran(&custom), "his yes never ran the plugin's `describe`");
    let after = providers(&mut member);
    assert!(after.as_array().unwrap().iter().any(|p| p["kind"] == "custom" && p["name"] == "Probe" && p["plugin"] == json!(custom)), "added on his yes: {after}");
    assert!(!ran(&keyed) && !ran(&attached), "another ask's plugin was run on this yes");
}

/// A thread's sandbox provider or sandbox plugin names a key it reaches, or
/// is refused at the door before anything is asked or tried: a name kept
/// nowhere, one only a sealed compartment's work reaches, and one the hub
/// keeps for itself are refused in the same words, so none is told from
/// another. The member's yes to one whose key then fails its check tells
/// the thread only that it was refused (the member reads why), and the
/// yes is spent.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_threads_sandbox_key_is_one_it_reaches_and_a_refused_yes_tells_it_nothing() {
    let (_scratch, hub, mut member, t0) = started("direct-authority-sandbox-keys").await;
    member.harness("a-harness");
    hub.keys.put_secret("boat-key", "boat-key-0123456789", t0).unwrap();
    hub.keys.put_secret("short-key", "short", t0).unwrap();
    member.done("sandbox_provider.add", json!({ "kind": "integrated", "plugin": "boat.dev", "credential": "boat-key" }));
    let providers = |member: &mut Client| member.get("row", json!({ "kind": "workspace", "id": pill_proto::WORKSPACE_KEY }))["row"]["sandbox_providers"].clone();
    let was = providers(&mut member);
    let boat = was[0]["id"].as_str().expect("the provider").to_owned();
    // A key only a sealed compartment's work reaches: kept for its account.
    let vault = member.created("project.create", json!({ "name": "Client books" }));
    let sealed = member.created("compartment.create", json!({ "name": "Client", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": vault, "compartment": sealed }));
    hub.keys.put_secret("vault-key", "vault-key-value-0123456789", t0).unwrap();
    member.done("account.add", json!({ "name": "Vault Key", "kind": "key", "provider": "custom", "format": "messages", "address": "https://models.example/v1", "credential": "vault-key", "models": { "claude-x": "" } }));
    member.done("reach.set", json!({ "target": { "kind": "account", "account": "Vault Key" }, "reach": { "projects": { "kind": "only", "projects": [vault] }, "threads": { "kind": "none" } } }));
    // One the hub keeps for itself by its name.
    hub.keys.put_secret("api:theirs", "sk-theirs-0123456789", t0).unwrap();

    let thread = member.created("thread.create", json!({ "title": "Set up the sandboxes", "harness": "a-harness" }));
    let mut worker = connect_thread(&hub, &ThreadId::parse(&thread).unwrap(), t0);
    let asks = || async { hub.record.read(|store| store.all::<pill_proto::Ask>()).await.unwrap().len() };
    let before = asks().await;
    let mut said = std::collections::BTreeSet::new();
    for name in ["never-kept-key", "vault-key", "api:theirs"] {
        for (what, command, args) in [
            ("integrated", "sandbox_provider.add", json!({ "kind": "integrated", "plugin": "e2b.dev", "credential": name })),
            ("custom", "sandbox_provider.add", json!({ "kind": "custom", "plugin": "/opt/pill-sandbox-lab", "credential": name })),
            ("update", "sandbox_provider.update", json!({ "provider": boat, "credential": name })),
            ("plugin", "plugin.attach", json!({ "kind": "sandbox", "path": "/opt/lab", "credential": name })),
        ] {
            let refused = worker.cmd(command, args).expect_err(&format!("{what} naming {name}"));
            let reason = refused["rejected"]["reason"].as_str().unwrap_or_else(|| panic!("{what} naming {name}: {refused}")).to_owned();
            assert!(reason.contains("names no kept secret this thread reaches"), "{what} naming {name}: {reason}");
            said.insert(reason);
        }
    }
    assert_eq!(said.len(), 1, "told apart: {said:?}");
    assert_eq!(asks().await, before, "an ask raised for a key the thread does not reach");
    assert_eq!(providers(&mut member), was, "a provider added or moved");

    // A key it reaches, kept in no key's form: asked; on the member's yes
    // the hub tries it and refuses. The thread is told only that.
    let sent = worker.cmd("sandbox_provider.update", json!({ "provider": boat, "credential": "short-key" })).unwrap_or_else(|refused| panic!("refused: {refused}"));
    assert!(asked(&sent), "not asked: {sent}");
    let ask = sent["output"]["ask"]["id"].as_str().unwrap().to_owned();
    let part = sent["output"]["ask"]["parts"][0]["id"].as_str().unwrap().to_owned();
    let yes = member.cmd("ask.answer", json!({ "ask": ask, "part": part, "value": { "kind": "yes" } }));
    let why = yes.expect_err("done on the member's yes with a key in no key's form");
    assert!(why.to_string().contains("16 to 512"), "the member is told why: {why}");
    let (thread_ask, told) = {
        let (thread_id, ask_id) = (thread.clone(), ask.clone());
        hub.record
            .read(move |store| {
                let queued = store.find::<pill_proto::Thread>(&thread_id)?.map(|row| serde_json::to_string(&row.queued).unwrap_or_default()).unwrap_or_default();
                let row = store.find::<pill_proto::Ask>(&ask_id)?.expect("the ask");
                Ok((row, queued))
            })
            .await
            .unwrap()
    };
    let answers = serde_json::to_string(&thread_ask.parts.iter().map(|p| &p.answer).collect::<Vec<_>>()).unwrap();
    let to_thread = format!("{told}\n{answers}");
    assert!(to_thread.contains("could not be done: it was refused"), "the thread was not told it was refused: {to_thread}");
    assert!(!to_thread.contains("16 to 512"), "the thread was told why: {to_thread}");
    assert!(thread_ask.parts[0].answer.as_ref().is_some_and(|a| a.used.is_some()), "the yes was not spent: {:?}", thread_ask.parts[0].answer);
    assert_eq!(providers(&mut member)[0]["credential"], json!("boat-key"), "the key moved on a refused yes");
}

/// A thread's lowering of a profile the hub signs in. Only asked of the
/// member, it touches nothing of the sign-in, which is not let go even for a
/// moment; his yes lets it go as his own lowering does. On his direct word
/// the level is lowered at once, and the broader sign-in with it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_threads_lowering_lets_a_sign_in_go_only_once_it_is_made() {
    use pill_hub::remote_mcp::{token_key, RemoteMcpTokenStore, RemoteMcpTokens};
    let (_scratch, hub, mut member, t0) = started("direct-authority-lowering").await;
    member.harness("a-harness");
    let node = member.created("node.pair", json!({ "name": "Office", "public_key": format!("sha256:{}", "7c".repeat(32)) }));
    connected_before(&hub, "intercom", &node).await;
    let profile = member.created("integration.profile_add", json!({ "integration_id": "intercom", "name": "Work", "slug": "work", "capability_tier": "standard" }));
    let key = token_key("intercom", Some(&profile));
    let store = RemoteMcpTokenStore::new(hub.keys.clone());
    let tokens: RemoteMcpTokens = serde_json::from_value(json!({ "access_token": "at-broad", "resource": "https://mcp.intercom.com/mcp" })).unwrap();
    let version = store.save(&key, &tokens, 1).unwrap();
    let kept = || store.load(&key).map(|(tokens, version)| (tokens.access_token, version));
    let level = |member: &mut Client| member.get("row", json!({ "kind": "integration_profile", "id": profile }))["row"]["capability_tier"].as_str().unwrap().to_owned();
    let lowered = json!({ "profile": profile, "capability_tier": "read_only" });

    // On no word of his: asked, with the sign-in as it was.
    let idle = member.created("thread.create", json!({ "title": "Someone else", "harness": "a-harness" }));
    let sent = connect_thread(&hub, &ThreadId::parse(&idle).unwrap(), t0).done("integration.profile_update", lowered.clone());
    assert!(asked(&sent), "an uninstructed thread's lowering was not asked: {sent}");
    assert_eq!((level(&mut member).as_str(), kept()), ("standard", Some(("at-broad".to_owned(), version))), "the very same one, never let go and put back");

    // On his direct word: lowered at once, and the broader sign-in gone.
    let told = member.created("thread.create", json!({ "title": "Told to", "harness": "a-harness" }));
    member.done("thread.send", json!({ "thread": told, "text": "Make the work profile read-only, don't ask" }));
    turn_running(&hub, &mut member, &told, "member", "direct-authority-lowering-turn").await;
    let done = connect_thread(&hub, &ThreadId::parse(&told).unwrap(), t0).done("integration.profile_update", lowered);
    assert!(!asked(&done), "on his direct word it was asked: {done}");
    assert_eq!((level(&mut member).as_str(), kept()), ("read_only", None), "no broader sign-in under a lower level");
}
