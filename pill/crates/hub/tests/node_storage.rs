//! A machine's disk (GC-2), with a stand-in node: what it says its folder
//! holds reaches its row, the member's retention settings reach it in its
//! settings at once, and a fresh look and a cleanup now reach it as orders,
//! refused first for a machine that is away or runs a pill.dev without them.
//!
//! Run with `cargo test -p pill-hub --test node_storage`.

mod common;

use std::time::Duration;

use common::*;
use pill_proto::storage::{HarnessStorageUsage, NodeRetentionSettings, NodeStorageReport, NODE_STORAGE_GC_FEATURE};
use pill_proto::wire::{HubFrame, NodeFrame};
use serde_json::json;

const QUICK: Duration = Duration::from_secs(20);

fn welcomed(greeted: Greeted) -> StandIn {
    match greeted {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_machines_disk_is_reported_set_and_cleaned_through_the_hub() {
    let scratch = Scratch::new("node-storage");
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_CLIENTS", "127.0.0.1:0")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (old_id, old_key) = hub.pair("Old Mac");
    let (mac_id, mac_key) = hub.pair("MacBook Pro");

    // Away: a fresh look and a cleanup are refused, nothing written.
    for name in ["node.storage_refresh", "node.gc_run"] {
        let refused = client.cmd(name, json!({ "node": mac_id })).unwrap_err();
        assert!(refused.to_string().contains("is away"), "{name}: {refused}");
    }
    // Here, on a pill.dev from before: told to update it.
    let _old = welcomed(StandIn::hello_full(&hub.address(), &old_id, &old_key, None, false, &[]).await);
    // The welcome is sent before the hub shows it connected: until then it is
    // refused as away.
    wait("the old Mac, connected", QUICK, || client.get("nodes", json!({}))["nodes"].as_array()?.iter().any(|n| n["id"] == old_id.as_str() && n["connected"] == true).then_some(()));
    let refused = client.cmd("node.gc_run", json!({ "node": old_id })).unwrap_err();
    assert!(refused.to_string().contains("update it"), "{refused}");

    let mut mac = welcomed(StandIn::hello_full(&hub.address(), &mac_id, &mac_key, None, false, &[NODE_STORAGE_GC_FEATURE]).await);

    // What it says of its folder reaches its row.
    let said = NodeStorageReport {
        measured_at: 5,
        automatic_enabled: true,
        total_bytes: 1000,
        reclaimable_bytes: 200,
        harnesses: vec![HarnessStorageUsage { harness: "codex".into(), bytes: 300, sessions: 4, cap_bytes: 0, over_cap_bytes: 0 }],
        ..Default::default()
    };
    mac.send(&NodeFrame::Storage(said)).await;
    let row = wait("its storage on its row", QUICK, || {
        let row = client.get("row", json!({ "kind": "node", "id": mac_id }))["row"].clone();
        (row["storage"]["total_bytes"] == 1000).then_some(row)
    });
    assert_eq!(row["storage"]["harnesses"][0]["harness"], "codex", "{row}");

    // The member's settings reach it at once; one out of bounds is refused.
    client.done("node.retention_configure", json!({ "node": mac_id, "enabled": false, "harness_max_mb": 2048 }));
    let sent = tokio::time::timeout(QUICK, mac.until("the new settings", |f| match f {
        HubFrame::Settings(s) if !s.retention.is_default() => Some(s.retention.clone()),
        _ => None,
    }))
    .await
    .expect("the new settings in time");
    assert_eq!(sent, NodeRetentionSettings { enabled: Some(false), harness_max_mb: Some(2048), ..Default::default() });
    let refused = client.cmd("node.retention_configure", json!({ "node": mac_id, "harness_max_mb": 5 })).unwrap_err();
    assert!(refused.to_string().contains("harness_max_mb"), "{refused}");

    // A fresh look and a cleanup reach it as orders, each under an id of
    // its own.
    client.done("node.storage_refresh", json!({ "node": mac_id }));
    let refresh = tokio::time::timeout(QUICK, mac.until("a fresh look", |f| match f {
        HubFrame::StorageRefresh(order) => Some(order.id.clone()),
        _ => None,
    }))
    .await
    .expect("the fresh look in time");
    assert!(refresh.starts_with(&format!("storage-refresh:{mac_id}:")), "{refresh}");
    client.done("node.gc_run", json!({ "node": mac_id, "dry_run": true }));
    let run_gc = |f: &HubFrame| match f {
        HubFrame::RunGc(order) => Some((order.id.clone(), order.dry_run)),
        _ => None,
    };
    let (dry_id, dry) = tokio::time::timeout(QUICK, mac.until("a dry run", run_gc)).await.expect("the dry run in time");
    assert!(dry && dry_id.starts_with(&format!("gc-run:{mac_id}:")), "{dry_id}");
    client.done("node.gc_run", json!({ "node": mac_id }));
    let (id, dry) = tokio::time::timeout(QUICK, mac.until("a cleanup", run_gc)).await.expect("the cleanup in time");
    assert!(!dry && id != dry_id, "{id}");
}
