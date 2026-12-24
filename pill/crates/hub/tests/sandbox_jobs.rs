//! Sandbox jobs with a real node: the hub's program, a node's program
//! paired with it, and a sandbox provider's plugin (a stand-in that keeps
//! each sandbox as a folder) on the hub's machine.
//!
//! Each folder sent to a sandbox is packed on the thread's machine and read
//! back by the hub's file reads (`Files`) a piece at a time, each read
//! waiting on its answer by its id. Two sandbox jobs of one thread pull at
//! once, as an agent starting its tests and its lints together does: each
//! read is the job's own, so both folders arrive whole, each in its own
//! sandbox.
//!
//! The node is a workspace of its own and is not built here: these tests
//! are skipped unless they are asked for, with the node's program in
//! `PILL_NODE_BIN`:
//!
//! ```text
//! PILL_NODE_BIN=/path/to/pill-node cargo test -p pill-hub --test sandbox_jobs -- --ignored
//! ```
//!
//! Unix only: its stand-in sandbox provider is a `/bin/sh` script.
#![cfg(unix)]

mod common;

use std::time::Duration;

use common::*;
use serde_json::{json, Value};
use sha2::Digest;

/// How long both jobs have, packs, pulls and sandboxes included.
const BOTH_WITHIN: Duration = Duration::from_secs(180);

/// A sandbox provider's plugin that keeps each sandbox as a folder of its
/// own beside itself, its `exec` run there with its stdin.
const MOCK: &str = r#"#!/bin/sh
here=$(dirname "$0"); root="$here/boxes"; mkdir -p "$root"
c="$1"; shift
case "$c" in
describe) echo '{"api":1,"name":"Mock","fields":{}}' ;;
create) n="sb-$$"; mkdir "$root/$n"; echo "$n" >> "$here/made"; echo "{\"id\":\"$n\",\"state\":\"starting\"}" ;;
status) shift; if [ -d "$root/$1" ]; then echo "{\"id\":\"$1\",\"state\":\"running\"}"; else echo '{"error":{"code":"not_found"}}'; exit 1; fi ;;
exec) shift; id="$1"; shift; cd "$root/$id" || exit 1; exec "$@" ;;
destroy) shift; rm -rf "$root/$1"; echo "$1" >> "$here/destroyed"; echo "{\"id\":\"$1\",\"state\":\"destroyed\"}" ;;
*) echo '{"error":{"code":"unsupported"}}'; exit 3 ;;
esac
"#;

/// Bytes no compressor shrinks.
fn noise(len: usize, mut seed: u64) -> Vec<u8> {
    (0..len)
        .map(|_| {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (seed >> 33) as u8
        })
        .collect()
}

fn sha256_hex(bytes: &[u8]) -> String {
    sha2::Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

fn connected(client: &mut Client, node: &str) {
    wait("the node, welcomed", SOON, || {
        let nodes = client.get("nodes", json!({}));
        nodes["nodes"].as_array()?.iter().find(|row| row["id"] == node && row["connected"] == true).map(|_| ())
    });
}

fn job_row(client: &mut Client, job: &str) -> Option<Value> {
    let rows = client.get("rows", json!({ "kind": "job" }));
    rows.as_array()?.iter().find(|row| row["row"]["id"] == job).map(|row| row["row"].clone())
}

/// All a job printed, as the hub kept it.
fn printed(client: &mut Client, job: &str) -> String {
    let answer = client.ask(json!({ "do": "read", "name": "job.output", "args": { "job": job } }));
    assert_eq!(answer["ok"], true, "{answer}");
    answer["result"]["chunks"].as_array().map(|chunks| chunks.iter().filter_map(|c| c["text"].as_str()).collect()).unwrap_or_default()
}

#[test]
#[ignore = "needs the node's program: set PILL_NODE_BIN"]
fn two_sandbox_jobs_of_one_thread_pull_their_folders_at_once() {
    let scratch = Scratch::new("sandbox-two-pulls");
    let hub = HubProcess::start(&scratch.dir, &[]);
    let (id, key) = hub.pair("the machine");
    let mut node = NodeProcess::start(&scratch.dir, &hub.address(), &id, &key, &[]);
    let mut client = hub.client();
    client.harness(STAND_IN);
    node.ready(0);
    connected(&mut client, &id);

    // The provider for heavy jobs: the plugin, on the hub's machine.
    let plugin_dir = scratch.dir.join("plugin");
    std::fs::create_dir_all(&plugin_dir).unwrap();
    let plugin = plugin_dir.join("pill-sandbox-mock");
    std::fs::write(&plugin, MOCK).unwrap();
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&plugin, std::fs::Permissions::from_mode(0o755)).unwrap();
    client.done("sandbox_provider.add", json!({ "kind": "custom", "plugin": plugin, "name": "Mock", "fields": {}, "use_for_heavy_jobs": true }));

    // A thread that ran once on the node: its jobs have a machine.
    let project = client.project_with("Builds", json!({ "harness": STAND_IN, "asks_first": "nothing" })).0;
    let thread = client.created("thread.create", json!({ "project": project, "title": "Build", "harness": STAND_IN }));
    client.done("thread.send", json!({ "thread": thread, "text": "Say hi" }));
    let view = client.at_rest(&thread, 0, SOON);
    assert_eq!(view["outcome"], "completed", "{view}");

    // Two folders of several MiB each, so each is read in several pieces
    // and the two pulls overlap.
    let mut want = Vec::new();
    for (name, seed) in [("one", 1), ("two", 2)] {
        let folder = scratch.dir.join(name);
        std::fs::create_dir_all(&folder).unwrap();
        let big = noise(6 * 1024 * 1024 + seed as usize, seed);
        std::fs::write(folder.join("big.bin"), &big).unwrap();
        std::fs::write(folder.join("name.txt"), format!("{name}\n")).unwrap();
        want.push((folder, name, sha256_hex(&big)));
    }
    let command = "(sha256sum big.bin 2>/dev/null || shasum -a 256 big.bin) | cut -d' ' -f1; cat name.txt";
    let jobs: Vec<String> = want
        .iter()
        .map(|(folder, _, _)| client.created("job.start", json!({ "thread": thread, "command": command, "sandbox": { "folder": folder } })))
        .collect();

    let rows: Vec<Value> = jobs
        .iter()
        .map(|job| wait("the sandbox job's end", BOTH_WITHIN, || job_row(&mut client, job).filter(|row| row["state"] != "queued" && row["state"] != "running")))
        .collect();
    for ((job, row), (_, name, sha)) in jobs.iter().zip(&rows).zip(&want) {
        let text = printed(&mut client, job);
        assert_eq!((row["state"].as_str(), row["exit_code"].as_i64()), (Some("done"), Some(0)), "{row}\n{text}\n--- the hub's log ---\n{}", hub.log_tail());
        assert!(text.contains(&format!("{sha}\n{name}\n")), "{name}'s folder arrived whole in its own sandbox: {text}");
    }
    // Each in a sandbox of its own, both destroyed.
    let lines = |file: &str| std::fs::read_to_string(plugin_dir.join(file)).unwrap_or_default().lines().map(str::to_owned).collect::<Vec<_>>();
    let (mut made, mut destroyed) = (lines("made"), lines("destroyed"));
    made.sort();
    destroyed.sort();
    assert_eq!((made.len(), &destroyed), (2, &made));
    node.stop();
}
