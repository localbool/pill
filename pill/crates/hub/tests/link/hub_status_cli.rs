//! `hub.status` tells the member how to reach this hub from a shell on its
//! machine (`cli`: the CLI it runs as and its folder, what `pill-hub --data`
//! names), so the setup guide's agent prompt runs as written; a thread is
//! never told.
//!
//! Run with `cargo test -p pill-hub --test link hub_status_cli::`.

use crate::common;

use std::sync::Arc;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::ThreadId;
use serde_json::json;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn hub_status_tells_the_member_its_cli_and_never_a_thread() {
    let scratch = Scratch::new("hub-status-cli");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let t0 = 1_900_000_000_000;
    let clock = Arc::new(ManualClock::at(t0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));

    let mine = member.ask(json!({ "do": "read", "name": "hub.status", "args": {} }));
    assert_eq!(mine["ok"], true, "{mine}");
    let cli = &mine["result"]["cli"];
    assert_eq!(cli["data"], hub.config.data.display().to_string(), "the hub's own folder: {mine}");
    assert!(cli["bin"].as_str().is_some_and(|b| !b.is_empty()), "the CLI it runs as: {mine}");

    let project = member.created("project.create", json!({ "name": "Engineering" }));
    let thread = member.created("thread.create", json!({ "project": project, "title": "Work" }));
    let mut worker = connect_thread(&hub, &ThreadId::parse(&thread).unwrap(), t0);
    let theirs = worker.ask(json!({ "do": "read", "name": "hub.status", "args": {} }));
    assert_eq!(theirs["ok"], true, "{theirs}");
    assert!(theirs["result"].get("cli").is_none(), "a thread is never told the hub's folder: {theirs}");
}
