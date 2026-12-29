//! A sandbox job a worker under a project's Hive asks for, decided by Hive
//! end to end through the hub, with a stand-in sandbox provider that keeps
//! each sandbox as a folder: Hive's yes starts the job under the id kept in
//! the ask, it runs in a new sandbox, the yes is marked used and the worker
//! told the id; Hive's no (with a note) starts nothing and the worker reads
//! the note. A yes Hive gave just before the hub stopped is started as the
//! hub starts again, unless Hive may no longer decide it (made to only
//! read), when the yes is spent and the worker told, in its own words, to
//! ask again; and a yes whose job the record took before the hub stopped,
//! but whose yes was not yet marked used, is finished without a second job.
//!
//! The worker's own approvals ask before commands, so its sandbox jobs are
//! asked, of Hive, whose approvals ask nothing first.
//!
//! Run with `cargo test -p pill-hub --test hive hive_jobs::`.
//!
//! Unix only: its stand-in sandbox provider is a `/bin/sh` script.
#![cfg(unix)]

use crate::common;

use std::sync::Arc;
use std::time::Duration;

use common::*;
use pill_hub::way_in::Approver;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::ThreadId;
use serde_json::{json, Value};

/// A sandbox provider's plugin that keeps each sandbox as a folder of its
/// own beside itself, its `exec` run there.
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

fn as_thread(hub: &Hub, thread: &str, now: i64) -> Client {
    connect_thread(hub, &ThreadId::parse(thread).unwrap(), now)
}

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

/// The stand-in provider for heavy jobs, a project, its Hive (a
/// discussion the member started), and a worker Hive started in the
/// project's workhorse role, whose approvals ask before commands.
fn project(scratch: &Scratch, hub: &Hub, member: &mut Client, t0: i64) -> (String, String, String) {
    let plugin_dir = scratch.dir.join("plugin");
    std::fs::create_dir_all(&plugin_dir).unwrap();
    let plugin = plugin_dir.join("pill-sandbox-mock");
    std::fs::write(&plugin, MOCK).unwrap();
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&plugin, std::fs::Permissions::from_mode(0o755)).unwrap();
    member.done("sandbox_provider.add", json!({ "kind": "custom", "plugin": plugin, "name": "Mock", "fields": {}, "use_for_heavy_jobs": true }));
    member.harness("a-harness");
    let project = member.created("project.create", json!({ "name": "Web" }));
    let hive = member.created("thread.create", json!({ "project": project, "title": "Hive", "harness": "a-harness" }));
    let workhorse = role_of(member, &project, "workhorse");
    member.done("role.update", json!({ "role": workhorse, "asks_first": "commands" }));
    let worker = as_thread(hub, &hive, t0).created("thread.create", json!({ "project": project, "title": "Worker", "role": workhorse }));
    (project, hive, worker)
}

/// One of the two roles a project starts with.
fn role_of(member: &mut Client, project: &str, kind: &str) -> String {
    let rows = member.get("rows", json!({ "kind": "role" }));
    rows.as_array()
        .unwrap()
        .iter()
        .map(|r| &r["row"])
        .find(|r| r["project_role"] == kind && r["scope"]["project"] == project)
        .and_then(|r| r["id"].as_str())
        .unwrap_or_else(|| panic!("no {kind} role in {rows}"))
        .to_owned()
}

/// The worker's job in a new sandbox, sending no folder: asked of Hive.
fn asks_hive(worker: &mut Client, thread: &str, command: &str) -> (String, String) {
    raised(&worker.done("job.start", json!({ "thread": thread, "command": command, "sandbox": { "upload": false } })))
}

fn raised(result: &Value) -> (String, String) {
    let ask = &result["output"]["ask"];
    let id = ask["id"].as_str().unwrap_or_else(|| panic!("no ask was raised: {result}")).to_owned();
    (id, ask["parts"][0]["id"].as_str().unwrap().to_owned())
}

fn kept_job(member: &mut Client, ask: &str) -> String {
    let row = member.ask_row(ask);
    row["parts"][0]["spec"]["of"]["command"]["args"]["id"].as_str().unwrap_or_else(|| panic!("no job id in the ask: {row}")).to_owned()
}

/// Everything the thread has been told of its asks and not yet taken: not
/// the wake its job's end queues (`job-ended:`), which names the job too.
fn told(member: &mut Client, thread: &str) -> String {
    let (row, _) = member.thread(thread);
    row["queued"]
        .as_array()
        .map(|queued| queued.iter().filter(|m| !m["id"].as_str().unwrap_or_default().starts_with(pill_record::JOB_ENDED_MSG)).filter_map(|m| m["text"].as_str()).collect::<Vec<_>>().join("\n"))
        .unwrap_or_default()
}

/// The jobs a thread's waiting `job-ended:` messages tell, one per entry.
fn ended_jobs(member: &mut Client, thread: &str) -> Vec<String> {
    let (row, _) = member.thread(thread);
    row["queued"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .filter(|m| m["id"].as_str().unwrap_or_default().starts_with(pill_record::JOB_ENDED_MSG))
        .flat_map(|m| m["job_ended"].as_array().cloned().unwrap_or_default())
        .filter_map(|e| e["job"].as_str().map(str::to_owned))
        .collect()
}

fn job_ids(member: &mut Client) -> Vec<String> {
    let rows = member.get("rows", json!({ "kind": "job" }));
    rows.as_array().cloned().unwrap_or_default().iter().filter_map(|row| row["row"]["id"].as_str().map(str::to_owned)).collect()
}

/// The job, once it has run to its end in its sandbox.
fn ended(member: &mut Client, job: &str) -> Value {
    wait("the sandbox job's end", Duration::from_secs(60), || {
        let rows = member.get("rows", json!({ "kind": "job" }));
        rows.as_array()?.iter().map(|row| row["row"].clone()).find(|row| row["id"] == job && row["state"] != "queued" && row["state"] != "running")
    })
}

fn used(member: &mut Client, ask: &str) -> bool {
    !member.ask_row(ask)["parts"][0]["answer"]["used"].is_null()
}

/// Hive's yes applied straight to the record, as if said just before the
/// hub stopped: the hub has not finished it.
async fn said_before_a_stop(hub: &Hub, hive: &str, ask: &str, part: &str, n: usize) {
    let answer: pill_proto::Command = serde_json::from_value(json!({ "name": "ask.answer", "args": { "ask": ask, "part": part, "value": { "kind": "yes" } } })).unwrap();
    let actor: pill_proto::Actor = serde_json::from_value(json!({ "kind": "thread", "thread": hive })).unwrap();
    hub.record.apply(pill_proto::Envelope::new(format!("hive-before-stop-{n}"), actor, answer)).await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn hives_yes_starts_the_workers_sandbox_job_and_its_no_starts_nothing() {
    let (scratch, hub, mut member, t0) = started("hive-jobs-yes").await;
    let (_, hive, worker) = project(&scratch, &hub, &mut member, t0);
    let mut worker_client = as_thread(&hub, &worker, t0);
    let mut hive_client = as_thread(&hub, &hive, t0);

    // Asked of Hive, not the member.
    let (ask, part) = asks_hive(&mut worker_client, &worker, "echo built");
    assert!(member.ask_row(&ask)["for_hive"].is_string(), "{}", member.ask_row(&ask));
    let job = kept_job(&mut member, &ask);
    assert!(job_ids(&mut member).is_empty());

    // Hive's yes starts it under the kept id, in a sandbox of its own.
    let said = hive_client.cmd("ask.answer", json!({ "ask": ask, "part": part, "value": { "kind": "yes" } })).unwrap_or_else(|refused| panic!("{refused}"));
    assert_eq!(said["output"]["kind"], "created", "{said}");
    assert_eq!(said["output"]["row"]["id"], job.as_str(), "{said}");
    let row = ended(&mut member, &job);
    assert_eq!((row["state"].as_str(), row["exit_code"].as_i64()), (Some("done"), Some(0)), "{row}");
    // The yes is recorded as the Hive thread whose token said it, and the
    // job kept as that thread's.
    let asked = member.ask_row(&ask);
    let ids = format!("hive {hive}, worker {worker}, for_hive {}, answer.hive {}, job by {}", asked["for_hive"], asked["parts"][0]["answer"]["hive"], row["by"]);
    assert_eq!(asked["parts"][0]["answer"]["hive"], hive.as_str(), "{ids}");
    assert_eq!(row["by"]["thread"], hive.as_str(), "{ids}");
    assert_eq!(row["by"]["kind"], "thread", "{row}\n{}", member.ask_row(&ask));
    assert_eq!(row["by"]["thread"], member.ask_row(&ask)["parts"][0]["answer"]["hive"], "kept as the Hive thread that said yes: {row}\n{}", member.ask_row(&ask));
    assert!(used(&mut member, &ask), "Hive's yes was not marked used");
    let words = told(&mut member, &worker);
    assert!(words.contains("Hive answered your ask") && words.contains(&job), "{words}");
    assert_eq!(words.matches(job.as_str()).count(), 1, "told more than once: {words}");
    // Its end wakes the worker that asked, once; never Hive, which said yes.
    assert_eq!(ended_jobs(&mut member, &worker), vec![job.clone()], "the worker is woken once by its job's end");
    assert!(ended_jobs(&mut member, &hive).is_empty(), "Hive is not woken by the worker's job");

    // Hive's no, with a note: nothing starts, the worker reads the note.
    let (ask, part) = asks_hive(&mut worker_client, &worker, "cargo test --workspace");
    hive_client.cmd("ask.answer", json!({ "ask": ask, "part": part, "value": { "kind": "no" }, "note": "Run the one crate's tests first" })).unwrap_or_else(|refused| panic!("{refused}"));
    assert_eq!(job_ids(&mut member), vec![job]);
    let words = told(&mut member, &worker);
    assert!(words.contains(": no") && words.contains("Run the one crate's tests first"), "{words}");
}

/// The worker reading its job's output while it runs takes no wake back:
/// its end still wakes it once. Read again once it ended, the wake goes.
/// The job runs until the test lets it end (a file it waits for), so the
/// read while it runs needs no window of time to land in.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn reading_a_running_job_keeps_its_end_wake_and_reading_it_ended_takes_it_back() {
    let (scratch, hub, mut member, t0) = started("hive-jobs-read-running").await;
    let (_, hive, worker) = project(&scratch, &hub, &mut member, t0);
    let mut worker_client = as_thread(&hub, &worker, t0);
    let mut hive_client = as_thread(&hub, &hive, t0);
    // Waits for the file, never longer than a minute either way.
    let go = scratch.dir.join("let-the-job-end");
    let command = format!("i=0; while [ ! -e '{}' ] && [ $i -lt 1200 ]; do sleep 0.05; i=$((i+1)); done; echo built", go.display());
    let (ask, part) = asks_hive(&mut worker_client, &worker, &command);
    let job = kept_job(&mut member, &ask);
    hive_client.cmd("ask.answer", json!({ "ask": ask, "part": part, "value": { "kind": "yes" } })).unwrap_or_else(|refused| panic!("{refused}"));
    wait("the job to run", Duration::from_secs(60), || {
        let rows = member.get("rows", json!({ "kind": "job" }));
        rows.as_array()?.iter().map(|row| row["row"].clone()).find(|row| row["id"] == job.as_str() && row["state"] == "running")
    });
    let read = worker_client.ask(json!({ "do": "read", "name": "job.output", "args": { "job": job } }));
    assert_eq!(read["result"]["state"], "running", "{read}");
    std::fs::write(&go, b"").unwrap();
    let row = ended(&mut member, &job);
    assert_eq!(row["state"], "done", "{row}");
    assert!(row["notified_threads"].as_array().is_some_and(|told| told.iter().any(|t| t == worker.as_str())), "told by the wake, not by the read: {row}");
    assert_eq!(ended_jobs(&mut member, &worker), vec![job.clone()], "the read while it ran took nothing back");
    let read = worker_client.ask(json!({ "do": "read", "name": "job.output", "args": { "job": job } }));
    assert_eq!(read["result"]["state"], "done", "{read}");
    // The read notes it without waiting for the record's writer: taken
    // back once the note is made.
    wait("read once it ended, the wake taken back", Duration::from_secs(5), || ended_jobs(&mut member, &worker).is_empty().then_some(()));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn hives_yes_left_when_the_hub_stopped_is_started_once_or_refused() {
    let (scratch, hub, mut member, t0) = started("hive-jobs-restart").await;
    let (project, hive, worker) = project(&scratch, &hub, &mut member, t0);
    let mut worker_client = as_thread(&hub, &worker, t0);

    // (a) Said yes to, not finished: started as the hub starts again.
    let (kept_ask, kept_part) = asks_hive(&mut worker_client, &worker, "echo kept");
    let kept = kept_job(&mut member, &kept_ask);
    said_before_a_stop(&hub, &hive, &kept_ask, &kept_part, 0).await;
    let left = hub.way.left_unfinished().await;
    assert_eq!(left.len(), 1, "{left:?}");
    assert_eq!(left[0].0.to_string(), kept_ask);
    assert_eq!(left[0].2, Approver::Hive(ThreadId::parse(&hive).unwrap()));
    hub.way.finish_left(left).await;
    assert_eq!(job_ids(&mut member), vec![kept.clone()]);
    assert!(used(&mut member, &kept_ask));
    assert_eq!(told(&mut member, &worker).matches(kept.as_str()).count(), 1);

    // (b) The record took the job before the hub stopped, the yes not yet
    // used: finished without a second job, and the yes used.
    let (taken_ask, taken_part) = asks_hive(&mut worker_client, &worker, "echo taken");
    let taken = kept_job(&mut member, &taken_ask);
    said_before_a_stop(&hub, &hive, &taken_ask, &taken_part, 1).await;
    let inner: pill_proto::Command = serde_json::from_value(member.ask_row(&taken_ask)["parts"][0]["spec"]["of"]["command"].clone()).unwrap();
    let first = hub.record.hub(format!("setting-approved:{taken_ask}:{taken_part}"), inner).await.unwrap();
    assert!(matches!(first.output, pill_proto::Output::Created { .. }), "{:?}", first.output);
    assert!(!used(&mut member, &taken_ask));
    let left = hub.way.left_unfinished().await;
    assert_eq!(left.iter().map(|(ask, _, _)| ask.to_string()).collect::<Vec<_>>(), vec![taken_ask.clone()]);
    hub.way.finish_left(left).await;
    let mut jobs = job_ids(&mut member);
    jobs.sort();
    let mut want = vec![kept.clone(), taken.clone()];
    want.sort();
    assert_eq!(jobs, want, "the job was made twice");
    assert!(used(&mut member, &taken_ask));

    // (c) Said yes to, then Hive made to only read before the hub started
    // again: the yes is spent, nothing starts, the worker is told to ask
    // again in its own words.
    let (revoked_ask, revoked_part) = asks_hive(&mut worker_client, &worker, "echo revoked");
    said_before_a_stop(&hub, &hive, &revoked_ask, &revoked_part, 2).await;
    let hive_role = role_of(&mut member, &project, "hive");
    member.done("role.update", json!({ "role": hive_role, "reads_only": true }));
    let left = hub.way.left_unfinished().await;
    assert_eq!(left.len(), 1, "{left:?}");
    hub.way.finish_left(left).await;
    assert_eq!(job_ids(&mut member).len(), 2);
    assert!(used(&mut member, &revoked_ask), "the refused yes is tried again at every start");
    let words = told(&mut member, &worker);
    let line = words.lines().rfind(|l| l.contains("did not start")).unwrap_or_else(|| panic!("not told it did not start: {words}"));
    assert!(line.contains("you asked Hive for") && line.contains("Hive can no longer decide this job; call `job_start` again and the member will be asked"), "{line}");
    // Swept again, nothing more happens.
    hub.way.finish_interrupted().await;
    assert_eq!(job_ids(&mut member).len(), 2);
}

/// What a job printed so far, as `job_output` reads it.
fn printed(member: &mut Client, job: &str) -> String {
    let out = member.ask(json!({ "do": "read", "name": "job.output", "args": { "job": job } }));
    out["result"]["chunks"].as_array().map(|c| c.iter().filter_map(|c| c["text"].as_str()).collect::<String>()).unwrap_or_default()
}

/// B122, end to end through the way in: with a provider that runs one
/// sandbox job at once, `queue.run_next` of the newest job waiting for a
/// slot runs it before the oldest, and `queue.cancel` of another stops it
/// before it started: its sandbox is never made. Each is said in the job's
/// output (`job_output`).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn queue_run_next_and_cancel_reach_sandbox_jobs_waiting_for_a_slot() {
    let (scratch, _hub, mut member, _) = started("hive-jobs-queue-run-next").await;
    let plugin_dir = scratch.dir.join("plugin");
    std::fs::create_dir_all(&plugin_dir).unwrap();
    let plugin = plugin_dir.join("pill-sandbox-mock");
    std::fs::write(&plugin, MOCK).unwrap();
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&plugin, std::fs::Permissions::from_mode(0o755)).unwrap();
    member.done("sandbox_provider.add", json!({ "kind": "custom", "plugin": plugin, "name": "Mock", "fields": {}, "use_for_heavy_jobs": true }));
    let workspace = member.get("row", json!({ "kind": "workspace", "id": pill_proto::WORKSPACE_KEY }));
    let provider = workspace["row"]["sandbox_providers"][0]["id"].as_str().unwrap_or_else(|| panic!("no provider: {workspace}")).to_owned();
    member.done("sandbox_provider.update", json!({ "provider": provider, "max_jobs": 1 }));
    member.harness("a-harness");
    let project = member.created("project.create", json!({ "name": "Web" }));
    let thread = member.created("thread.create", json!({ "project": project, "title": "Builds", "harness": "a-harness" }));
    let start = |member: &mut Client, command: &str| member.created("job.start", json!({ "thread": thread, "command": command, "sandbox": { "upload": false } }));
    // The first holds the one slot until the file is there (never longer
    // than a minute).
    let go = scratch.dir.join("let-the-first-end");
    let first = start(&mut member, &format!("i=0; while [ ! -e '{}' ] && [ $i -lt 1200 ]; do sleep 0.05; i=$((i+1)); done; echo first", go.display()));
    wait("the first to run", Duration::from_secs(60), || {
        let rows = member.get("rows", json!({ "kind": "job" }));
        rows.as_array()?.iter().map(|row| row["row"].clone()).find(|row| row["id"] == first.as_str() && row["state"] == "running")
    });
    let mut waiting = Vec::new();
    for (n, name) in ["oldest", "cancelled", "newest"].into_iter().enumerate() {
        let job = start(&mut member, &format!("echo {name}"));
        wait("it to wait for a slot", Duration::from_secs(30), || printed(&mut member, &job).contains(&format!("{n} waiting ahead of it)")).then_some(()));
        waiting.push(job);
    }
    let (oldest, cancelled, newest) = (waiting[0].clone(), waiting[1].clone(), waiting[2].clone());
    // How many wait in the hub's live sandbox line (the scheduler's, not
    // the record's), as a check-in reads it.
    let in_line = |member: &mut Client| {
        let answer = member.ask(json!({ "do": "read", "name": "project.check_in_state", "args": { "project": project } }));
        assert_eq!(answer["ok"], true, "{answer}");
        answer["result"]["sandbox_queue"]["queued"].as_u64()
    };
    wait("three waiting in the live line", Duration::from_secs(10), || (in_line(&mut member) == Some(3)).then_some(()));
    let who = |job: &str| json!({ "who": { "kind": "job", "job": job } });
    let ran_next = member.done("queue.run_next", who(&newest));
    assert_eq!(ran_next["output"]["kind"], "done", "{ran_next}");
    wait("the run-next mark in its output", Duration::from_secs(10), || printed(&mut member, &newest).contains("sandbox: marked to run next").then_some(()));
    let stopped = member.done("queue.cancel", who(&cancelled));
    assert_eq!(stopped["output"]["kind"], "done", "{stopped}");
    // Noted beside the databases by the time it is answered: a rollback to a
    // copy that has it queued still never takes it for one it lost.
    let journal = scratch.dir.join("hub/sandbox-job-journal.json");
    let noted_stopped = |job: &str| {
        let noted: Value = serde_json::from_slice(&std::fs::read(&journal).unwrap()).unwrap();
        let end = noted["jobs"].as_array().unwrap().iter().find(|noted| noted["job"] == job).unwrap_or_else(|| panic!("{job}: {noted}"))["ended"].clone();
        assert_eq!((end["state"].as_str(), end["reason"].as_str()), (Some("stopped"), Some("stopped before it started by the member")), "{noted}");
    };
    noted_stopped(&cancelled);
    let dropped = start(&mut member, "echo dropped");
    member.done("job.stop", json!({ "job": dropped }));
    noted_stopped(&dropped);
    let row = ended(&mut member, &cancelled);
    assert_eq!(row["state"], "stopped", "{row}");
    // The cancel's `beside` took it out of the live line itself, while the
    // first still holds the one slot: never left for the guard after a
    // grant to catch.
    wait("the cancelled one out of the live line", Duration::from_secs(10), || (in_line(&mut member) == Some(2)).then_some(()));
    std::fs::write(&go, b"").unwrap();
    let sandbox_of = |member: &mut Client, job: &str| {
        let row = ended(member, job);
        assert_eq!(row["state"], "done", "{job}: {row}\n{}", printed(member, job));
        // Its output says the sandbox made for it: `sandbox: made <id> on …`.
        let out = printed(member, job);
        out.lines().find_map(|line| line.strip_prefix("sandbox: made ")).and_then(|rest| rest.split_whitespace().next()).unwrap_or_else(|| panic!("{job}: no sandbox made: {out}")).to_owned()
    };
    let order: Vec<String> = [&first, &newest, &oldest].into_iter().map(|job| sandbox_of(&mut member, job)).collect();
    let made: Vec<String> = std::fs::read_to_string(plugin_dir.join("made")).unwrap().lines().map(str::to_owned).collect();
    assert_eq!(made, order, "run next ahead of the oldest; the cancelled one's sandbox never made");
    assert!(!printed(&mut member, &cancelled).contains("sandbox: made"), "{}", printed(&mut member, &cancelled));
}
