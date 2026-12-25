//! The owner's assistant thread answers asks for him, with his whole say:
//! a yes it gives to a setting a thread asked for that the hub finishes
//! beside the record (`pill_proto::hub_finishes`) is finished as the
//! member its answer names, and the yes is used, as his own yes would be.
//! No other thread answers as him, and a one-time secret (a pairing link,
//! a join token) is never made for, or handed to, his assistant thread.
//!
//! Run with `cargo test -p pill-hub --test assistant assistant_answers::`.

use crate::common;

use std::sync::Arc;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::ThreadId;
use serde_json::{json, Value};

async fn started(name: &str) -> (Scratch, Hub, Client, String, i64) {
    let scratch = Scratch::new(name);
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let t0 = 1_900_000_000_000;
    let clock = Arc::new(ManualClock::at(t0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock).await.unwrap();
    let member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    (scratch, hub, member, owner, t0)
}

/// A client speaking as a thread, with the token the hub gave it.
fn as_thread(hub: &Hub, thread: &str, now: i64) -> Client {
    connect_thread(hub, &ThreadId::parse(thread).unwrap(), now)
}

/// A thread asks for `name`: the ask it raised, and its one part.
fn asked(worker: &mut Client, name: &str, args: Value) -> (String, String) {
    let sent = worker.done(name, args);
    let ask = &sent["output"]["ask"];
    let id = ask["id"].as_str().unwrap_or_else(|| panic!("`{name}` raised no ask: {sent}")).to_owned();
    let part = ask["parts"][0]["id"].as_str().unwrap().to_owned();
    (id, part)
}

fn usage_tz(member: &mut Client) -> Value {
    member.get("read", json!({ "name": "usage.settings", "args": {} }))["settings"]["tz"].clone()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_assistants_yes_to_a_setting_the_hub_finishes_is_finished_as_the_member() {
    yes_finished_as_the_member("assistant-answers").await;
}

/// The worker stack the yes below must still finish on: three quarters of
/// the 2 MiB a test's tokio worker gets. A yes the hub finishes takes the
/// whole way in twice (`finish_held` awaits `apply` again), the deepest
/// path an unoptimised build runs; a change that eats the last quarter of
/// the stack fails here, by its name, before any test overflows at 2 MiB
/// (wiki `engineering/hub-debug-stack-headroom`). Keep the futures it
/// builds on the heap (`built_on_heap` in `way_in.rs`) rather than raise it.
/// The way in's own thread takes about 0.55 MiB of it now (`way_in.rs`
/// splits each phase onto the heap); the floor under this test is the
/// runner's worker (`Runner::on_events` and `Runner::run`), about 1.15 MiB.
const MARGIN_STACK: usize = 1536 * 1024;

#[test]
fn the_assistants_yes_still_finishes_with_a_quarter_of_the_stack_to_spare() {
    let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(4).thread_stack_size(MARGIN_STACK).enable_all().build().unwrap();
    runtime.block_on(yes_finished_as_the_member("assistant-answers-margin"));
}

/// An assistant line, a thread that asks for a setting the hub finishes,
/// refused as anyone else's yes and finished as the member's through his
/// assistant thread.
async fn yes_finished_as_the_member(name: &str) {
    let (_scratch, hub, mut member, owner, t0) = started(name).await;
    member.harness("a-harness");
    // An assistant line makes the owner's assistant thread.
    member.done("channel.add", json!({ "name": "Line", "kind": "example", "assistant": true }));
    let workspace = member.get("row", json!({ "kind": "workspace", "id": pill_proto::WORKSPACE_KEY }));
    let assistant = workspace["row"]["assistant_thread"].as_str().unwrap_or_else(|| panic!("no assistant thread: {workspace}")).to_owned();

    let thread = member.created("thread.create", json!({ "title": "Setting up", "harness": "a-harness" }));
    let mut worker = as_thread(&hub, &thread, t0);
    let (ask, part) = asked(&mut worker, "usage.set_settings", json!({ "change": { "op": "tz", "tz": "Etc/GMT+3" } }));
    let yes = json!({ "ask": ask, "part": part, "value": { "kind": "yes" } });

    // Another thread may not answer it as him.
    let refused = worker.cmd("ask.answer", yes.clone());
    assert!(refused.is_err(), "{refused:?}");
    assert_ne!(usage_tz(&mut member), "Etc/GMT+3");

    // His assistant thread does: the hub's half is done as him, and used.
    let mut mine = as_thread(&hub, &assistant, t0);
    mine.done("ask.answer", yes);
    assert_eq!(usage_tz(&mut member), "Etc/GMT+3", "the hub finished the yes");
    let answer = member.ask_row(&ask)["parts"][0]["answer"].clone();
    assert_eq!(answer["by"], json!(owner), "{answer}");
    assert_eq!(answer["through"], "assistant", "{answer}");
    assert!(!answer["used"].is_null(), "the yes was used: {answer}");
    assert!(answer["unapplied"].is_null(), "the yes was used as not done: {answer}");
    let changed = member.events().iter().filter(|e| e["kind"] == "setting.changed" && e["detail"]["ask"] == json!(ask)).count();
    assert_eq!(changed, 1);
    drop((worker, mine, member));
    hub.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_assistant_never_makes_a_pairing_link_or_sees_one() {
    let (_scratch, hub, mut member, owner, t0) = started("assistant-pair-link").await;
    member.harness("a-harness");
    member.done("channel.add", json!({ "name": "Line", "kind": "example", "assistant": true }));
    let workspace = member.get("row", json!({ "kind": "workspace", "id": pill_proto::WORKSPACE_KEY }));
    let assistant = workspace["row"]["assistant_thread"].as_str().unwrap_or_else(|| panic!("no assistant thread: {workspace}")).to_owned();

    let thread = member.created("thread.create", json!({ "title": "Set up the tablet", "harness": "a-harness" }));
    let mut worker = as_thread(&hub, &thread, t0);
    let (ask, part) = asked(&mut worker, "device.pair_link", json!({}));
    let yes = json!({ "ask": ask, "part": part, "value": { "kind": "yes" } });

    let mut mine = as_thread(&hub, &assistant, t0);
    let one = mine.cmd("ask.answer", yes.clone()).expect_err("the assistant may not answer it");
    assert!(one.to_string().contains("one-time"), "{one}");
    let many = mine.cmd("ask.answer_many", json!({ "answers": [{ "ask": ask, "part": part, "value": { "kind": "yes" } }] })).expect_err("nor in several");
    for refused in [&one, &many] {
        let said = refused.to_string();
        assert!(!said.contains("enr_") && !said.contains("\"url\"") && !said.contains("\"token\""), "no secret to the thread: {said}");
    }
    let row = member.ask_row(&ask);
    assert!(row["parts"][0]["answer"].is_null(), "still unanswered: {row}");
    assert!(!member.events().iter().any(|e| e["kind"] == "token.made"), "no link was made");

    // The member answers it himself: his yes is taken (the link itself
    // needs an address this test hub has none of).
    let _ = member.cmd("ask.answer", yes);
    let answer = member.ask_row(&ask)["parts"][0]["answer"].clone();
    assert_eq!(answer["by"], json!(owner), "{answer}");
    assert_ne!(answer["through"], "assistant", "{answer}");
    drop((worker, mine, member));
    hub.stop().await;
}
