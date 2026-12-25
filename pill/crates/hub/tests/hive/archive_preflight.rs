//! What `lifecycle.preflight` tells a thread that would settle another
//! (`thread.archive`): only the open asks it may withdraw (`ask.withdraw`'s
//! rule), the ones settling would take with it. A thread outside projects
//! that did not start a project's worker withdraws none of its asks, so it
//! is told of none; the worker's own Hive, and the member, are told of its
//! open ask.
//!
//! Run with `cargo test -p pill-hub --test hive archive_preflight::`.

use crate::common;

use std::sync::Arc;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::ThreadId;
use serde_json::{json, Value};

const T0: i64 = 1_900_000_000_000;

async fn start(name: &str) -> (Scratch, Hub, Client) {
    let scratch = Scratch::new(name);
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(T0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    member.harness("a-harness");
    (scratch, hub, member)
}

fn as_thread(hub: &Hub, thread: &str) -> Client {
    connect_thread(hub, &ThreadId::parse(thread).unwrap(), T0)
}

/// A role of a project, by what it is there (`hive`, `workhorse`).
fn role_of(member: &mut Client, project: &str, what: &str) -> String {
    let roles = member.get("rows", json!({ "kind": "role" }));
    roles
        .as_array()
        .and_then(|rows| rows.iter().find(|row| row["row"]["scope"]["project"] == project && row["row"]["project_role"] == what))
        .and_then(|row| row["row"]["id"].as_str())
        .unwrap_or_else(|| panic!("no {what} role: {roles}"))
        .to_owned()
}

/// The asks archiving `thread` would withdraw, as `client` is told them.
fn asks_told(client: &mut Client, thread: &str) -> Vec<String> {
    let answer = client.ask(json!({ "do": "read", "name": "lifecycle.preflight", "args": { "action": "archive", "target": { "kind": "thread", "thread": thread } } }));
    assert_eq!(answer["ok"], true, "{answer}");
    answer["result"]["asks"]
        .as_array()
        .unwrap_or_else(|| panic!("no asks: {answer}"))
        .iter()
        .map(|a: &Value| a["id"].as_str().unwrap_or_default().to_owned())
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_thread_is_told_only_the_asks_its_settling_withdraws() {
    let (_scratch, hub, mut member) = start("archive-preflight-settler").await;
    let project = member.created("project.create", json!({ "name": "Release" }));
    let workhorse = role_of(&mut member, &project, "workhorse");
    let hive = member.created("thread.create", json!({ "project": project, "title": "Plan the next wave" }));
    let worker = as_thread(&hub, &hive).created("thread.create", json!({ "project": project, "title": "Write the notes", "role": workhorse }));
    let stranger = member.created("thread.create", json!({ "title": "Tidy the inbox", "harness": "a-harness" }));

    let raised = as_thread(&hub, &worker).done(
        "ask.raise",
        json!({ "thread": worker, "title": "Ship the release notes?", "context": "The release notes for version 4 are written; picking a day puts them on the site before the launch.", "blocking": false, "parts": [{ "id": "day", "kind": "choice", "question": "Which day?", "required": true, "options": [{ "id": "a", "label": "Thursday", "consequence": "." }, { "id": "b", "label": "Friday", "consequence": "." }] }] }),
    );
    let ask = raised["output"]["ask"]["id"].as_str().unwrap_or_else(|| panic!("no ask: {raised}")).to_owned();

    // A thread outside projects that did not start the worker may archive
    // it, yet withdraws none of its asks: it is told of none.
    assert_eq!(asks_told(&mut as_thread(&hub, &stranger), &worker), Vec::<String>::new(), "the stranger is told of no ask");
    // The worker's Hive withdraws its ask when it settles it, and so does
    // the member: each is told of it.
    assert_eq!(asks_told(&mut as_thread(&hub, &hive), &worker), vec![ask.clone()], "the Hive is told of the worker's ask");
    assert_eq!(asks_told(&mut member, &worker), vec![ask.clone()], "the member is told of it");

    // And settling does as it told: the stranger leaves the ask open.
    as_thread(&hub, &stranger).done("thread.archive", json!({ "thread": worker }));
    let row = member.ask_row(&ask);
    assert_eq!(row["state"], "open", "{row}");
}
