//! Verification receipts read end to end through the hub (P0-B):
//! `job_find_verified` by job and by tree, held to the caller's project.
//!
//! A receipt is left by a sandbox job that sent its folder (packed on a
//! node: `jobs.rs`' own tests run that path); here one is kept for a job
//! the hub ran, straight in the hub's `job-output.db` as the hub keeps it,
//! and read back as threads of two projects and the member, with where in
//! Git its folder was packed from (P0-B.1).
//!
//! Run with `cargo test -p pill-hub --test nodes job_receipts::`.
//!
//! Unix only: its stand-in sandbox provider is a `/bin/sh` script.
#![cfg(unix)]

use crate::common;

use std::sync::Arc;
use std::time::Duration;

use common::*;
use pill_hub::job_output::JobOutputStore;
use pill_hub::job_receipts::{Receipt, ReceiptKey};
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::sandbox_jobs::PackGit;
use pill_proto::ThreadId;
use serde_json::{json, Value};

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

const TREE: &str = "t1-0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const HEAD_A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const HEAD_B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const GIT_TREE: &str = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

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

fn read(client: &mut Client, args: Value) -> Result<Value, Value> {
    let answer = client.ask(json!({ "do": "read", "name": "job.find_verified", "args": args }));
    if answer["ok"] == true {
        Ok(answer["result"].clone())
    } else {
        Err(answer)
    }
}

fn ended(member: &mut Client, job: &str) -> Value {
    wait("the sandbox job's end", Duration::from_secs(60), || {
        let rows = member.get("rows", json!({ "kind": "job" }));
        rows.as_array()?.iter().map(|row| row["row"].clone()).find(|row| row["id"] == job && row["state"] != "queued" && row["state"] != "running")
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn receipts_are_found_by_job_and_by_tree_only_within_the_callers_project() {
    let (scratch, hub, mut member, t0) = started("job-receipts-read").await;
    let plugin_dir = scratch.dir.join("plugin");
    std::fs::create_dir_all(&plugin_dir).unwrap();
    let plugin = plugin_dir.join("pill-sandbox-mock");
    std::fs::write(&plugin, MOCK).unwrap();
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&plugin, std::fs::Permissions::from_mode(0o755)).unwrap();
    member.done("sandbox_provider.add", json!({ "kind": "custom", "plugin": plugin, "name": "Mock", "fields": {}, "use_for_heavy_jobs": true }));
    member.harness("a-harness");
    let web = member.created("project.create", json!({ "name": "Web" }));
    let api = member.created("project.create", json!({ "name": "Api" }));
    let builder = member.created("thread.create", json!({ "project": web, "title": "Builder", "harness": "a-harness" }));
    let reviewer = member.created("thread.create", json!({ "project": web, "title": "Reviewer", "harness": "a-harness" }));
    let outsider = member.created("thread.create", json!({ "project": api, "title": "Outsider", "harness": "a-harness" }));
    // Two jobs the hub ran for the builder (the member's: never asked).
    let green = member.created("job.start", json!({ "thread": builder, "command": "echo ok", "sandbox": { "upload": false } }));
    let plain = member.created("job.start", json!({ "thread": builder, "command": "echo plain", "sandbox": { "upload": false } }));
    assert_eq!(ended(&mut member, &green)["state"], "done");
    assert_eq!(ended(&mut member, &plain)["state"], "done");
    // The green one's receipt, as the hub keeps it once a job that sent its
    // folder ends.
    let store = JobOutputStore::open(&hub.config.job_output_path()).unwrap();
    let now = pill_hub::job_output::now_ms();
    let git_a = PackGit { head: Some(HEAD_A.into()), tree: Some(GIT_TREE.into()), dirty: false, dirty_paths: Vec::new() };
    let key = ReceiptKey { scope: web.clone(), tree: TREE.into(), command: "cargo test --locked".into(), env: "auto|default".into() };
    store.put_receipt(&Receipt { job: green.clone(), key, exit_code: 0, finished_at_ms: now, output_bytes: 42, summary_tail: "test result: ok. 3 passed".into(), reused_of: None, git: Some(git_a.clone()) }).unwrap();
    // Commit B of the very tree reusing it, with its own provenance.
    let reuse = member.created("job.start", json!({ "thread": builder, "command": "echo reuse", "sandbox": { "upload": false } }));
    assert_eq!(ended(&mut member, &reuse)["state"], "done");
    let key = ReceiptKey { scope: web.clone(), tree: TREE.into(), command: "cargo test --locked".into(), env: "auto|default".into() };
    let git_b = PackGit { head: Some(HEAD_B.into()), tree: Some(GIT_TREE.into()), dirty: false, dirty_paths: Vec::new() };
    store.put_receipt(&Receipt { job: reuse.clone(), key, exit_code: 0, finished_at_ms: now + 1, output_bytes: 42, summary_tail: "test result: ok. 3 passed".into(), reused_of: Some(green.clone()), git: Some(git_b) }).unwrap();

    let mut builder_client = connect_thread(&hub, &ThreadId::parse(&builder).unwrap(), t0);
    let mut reviewer_client = connect_thread(&hub, &ThreadId::parse(&reviewer).unwrap(), t0);
    let mut outsider_client = connect_thread(&hub, &ThreadId::parse(&outsider).unwrap(), t0);

    // By job: its own thread and a peer of its project read it.
    for client in [&mut builder_client, &mut reviewer_client] {
        let found = read(client, json!({ "job": green })).unwrap_or_else(|refused| panic!("{refused}"));
        let receipt = &found["receipt"];
        assert_eq!((receipt["status"].as_str(), receipt["exit_code"].as_i64(), receipt["fresh"].as_bool()), (Some("verified"), Some(0), Some(true)), "{found}");
        assert_eq!(receipt["tree"], TREE);
        assert_eq!(receipt["summary_tail"], "test result: ok. 3 passed");
        assert_eq!((receipt["git_head"].as_str(), receipt["git_tree"].as_str(), receipt["git_dirty"].as_bool()), (Some(HEAD_A), Some(GIT_TREE), Some(false)), "{found}");
    }
    // The reuse: its own commit, naming the run it reused.
    let found = read(&mut reviewer_client, json!({ "job": reuse })).unwrap();
    let receipt = &found["receipt"];
    assert_eq!((receipt["status"].as_str(), receipt["reused_job_id"].as_str(), receipt["git_head"].as_str()), (Some("reused_verified"), Some(green.as_str()), Some(HEAD_B)), "{found}");
    // `id` reads as `job`, as `job_output` takes it.
    assert_eq!(read(&mut reviewer_client, json!({ "id": green })).unwrap()["receipt"]["job"], green.as_str());
    // A job that left none says so.
    let none = read(&mut reviewer_client, json!({ "job": plain })).unwrap();
    assert!(none["receipt"].is_null() && none["why"].as_str().is_some_and(|w| !w.is_empty()), "{none}");

    // By tree: the project's own, with its command or every command.
    let found = read(&mut reviewer_client, json!({ "tree": TREE, "command": "  cargo test --locked\n" })).unwrap();
    assert_eq!(found["receipts"].as_array().map(|r| r.len()), Some(2), "{found}");
    assert_eq!((found["receipts"][0]["job"].as_str(), found["receipts"][0]["git_head"].as_str()), (Some(reuse.as_str()), Some(HEAD_B)), "{found}");
    assert_eq!((found["receipts"][1]["job"].as_str(), found["receipts"][1]["git_head"].as_str()), (Some(green.as_str()), Some(HEAD_A)), "{found}");
    assert!(read(&mut reviewer_client, json!({ "tree": TREE, "command": "cargo test" })).unwrap()["receipts"].as_array().unwrap().is_empty());
    assert_eq!(read(&mut builder_client, json!({ "tree": TREE })).unwrap()["receipts"].as_array().unwrap().len(), 2);

    // A NUL parts a kept command from its digest: never a caller's to write.
    let refused = read(&mut reviewer_client, json!({ "tree": TREE, "command": "cargo test --locked\0sha256:00" })).expect_err("a command with a NUL");
    assert!(refused.to_string().contains("NUL"), "{refused}");

    // Never another project's: not by tree, not by naming it, not by job.
    assert!(read(&mut outsider_client, json!({ "tree": TREE })).unwrap()["receipts"].as_array().unwrap().is_empty(), "never across projects");
    assert!(read(&mut outsider_client, json!({ "tree": TREE, "project": web })).is_err(), "a thread finds only its own project's");
    let refused = read(&mut outsider_client, json!({ "job": green })).expect_err("another project's job");
    assert!(!refused.to_string().contains("test result"), "a refusal says nothing of the receipt: {refused}");

    // The member names the project.
    assert!(read(&mut member, json!({ "tree": TREE })).is_err(), "the member names a project");
    assert_eq!(read(&mut member, json!({ "tree": TREE, "project": web })).unwrap()["receipts"].as_array().unwrap().len(), 2);
    assert!(read(&mut member, json!({ "tree": TREE, "project": api })).unwrap()["receipts"].as_array().unwrap().is_empty());
    // Nothing named: said how to ask.
    assert!(read(&mut reviewer_client, json!({})).is_err());
}
