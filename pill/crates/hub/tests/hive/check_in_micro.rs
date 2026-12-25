//! Hive Check-In v2, Slice 3, through the hub: the project's Hive alone is
//! offered its batch, scope and policy verbs (flat schemas, never on Home
//! or the owner's assistant, never a worker's), and the record holds each
//! to the project's own Hive or the member, refusing by kind; a sandbox
//! job failure is the hub's alone to tell.
//!
//! Run with `cargo nextest run -p pill-hub --test hive check_in_micro::`.

use crate::common;

use std::sync::Arc;

use common::*;
use pill_hub::tools::{allowed, held_to, offered, read_tools, AssistantCaller, HIVE_ONLY_TOOLS};
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::command::Command;
use pill_proto::wire::ToolSpec;
use pill_proto::*;
use serde_json::json;

const NEW_TOOLS: &[&str] = &["item_batch", "item_set_scope", "item_decide_overlap", "project_set_check_in_policy"];

#[test]
fn only_a_project_s_hive_is_offered_its_batch_scope_and_policy_verbs() {
    let all: Vec<ToolSpec> = offered(None).into_iter().map(|(t, _)| t).chain(read_tools(None).into_iter().map(|(t, _)| t)).collect();
    let names = |caller: &AssistantCaller| held_to(all.clone(), caller).into_iter().map(|t| t.name).collect::<Vec<_>>();
    let (hive, home, owner) = (names(&AssistantCaller::Hive), names(&AssistantCaller::Work), names(&AssistantCaller::Owner));
    let worker = names(&AssistantCaller::Worker { drafts_outward: true });
    for tool in NEW_TOOLS {
        assert!(HIVE_ONLY_TOOLS.contains(tool), "{tool}");
        assert!(allowed(tool, &AssistantCaller::Hive) && hive.iter().any(|n| n == tool), "the Hive is offered {tool}");
        for (kind, list) in [("home", &home), ("owner", &owner), ("worker", &worker)] {
            assert!(!list.iter().any(|n| n == tool), "{kind} is offered {tool}, which the record refuses it");
        }
        // One flat schema: no union a model's schema limits refuse.
        let spec = all.iter().find(|t| t.name == *tool).unwrap_or_else(|| panic!("no tool {tool}"));
        let text = spec.input.to_string();
        assert!(!text.contains("\"oneOf\"") && !text.contains("\"allOf\""), "{tool}: {text}");
        assert!(spec.description.chars().count() <= pill_hub::tools::TOOL_DESCRIPTION_CHARS, "{tool}: {}", spec.description);
    }
    // The policy tool takes the per-project stale-work switch, shaped as
    // the micro check-ins switch beside it: one boolean, never required.
    let set_policy = all.iter().find(|t| t.name == "project_set_check_in_policy").unwrap();
    let field = &set_policy.input["properties"]["reactive_stale_work"];
    assert!(field.to_string().contains("\"boolean\""), "{}", set_policy.input);
    let shape = |v: &serde_json::Value| v.get("type").cloned();
    assert_eq!(shape(field), shape(&set_policy.input["properties"]["micro_check_ins"]), "{}", set_policy.input);
    assert!(!set_policy.input["required"].as_array().is_some_and(|r| r.iter().any(|f| f == "reactive_stale_work")), "{}", set_policy.input);
    let batch = all.iter().find(|t| t.name == "item_batch").unwrap();
    assert_eq!(batch.input["properties"]["action"]["enum"], json!(["dispatch", "reclaim", "close_stale", "hold"]), "{}", batch.input);
    let decide = all.iter().find(|t| t.name == "item_decide_overlap").unwrap();
    assert_eq!(decide.input["properties"]["decision"]["enum"], json!(["parallel", "queue", "yield"]), "{}", decide.input);
    assert!(decide.description.contains("overlap"), "found by what it does: {}", decide.description);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_record_holds_each_verb_to_its_own_hive_or_the_member() {
    let scratch = Scratch::new("check-in-micro");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let t0 = 1_900_000_000_000;
    let clock = Arc::new(ManualClock::at(t0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner.to_string(), "key": hub.keys.local_key() }));

    let launch = member.created("project.create", json!({ "name": "Spring launch" }));
    let other = member.created("project.create", json!({ "name": "Autumn launch" }));
    let sealed_project = member.created("project.create", json!({ "name": "Client A" }));
    let sealed = member.created("compartment.create", json!({ "name": "A", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": sealed_project, "compartment": sealed }));
    let talk = ThreadId::parse(&member.created("thread.create", json!({ "project": launch, "title": "Hive" }))).unwrap();
    let theirs = ThreadId::parse(&member.created("thread.create", json!({ "project": other, "title": "Hive" }))).unwrap();
    let workhorse = {
        let launch = ProjectId::parse(&launch).unwrap();
        hub.record
            .read(move |store| Ok(store.all::<Role>()?.into_iter().find(|r| r.project_role == Some(ProjectRole::Workhorse) && r.scope == Scope::Project { project: launch.clone() }).unwrap().id))
            .await
            .unwrap()
    };
    let filed = member.done("item.file", json!({ "project": launch, "title": "Print the kit", "closes_on": { "kind": "manual" }, "auto_dispatch": false, "lanes": ["print"] }));
    let item = filed["output"]["item"].as_str().unwrap_or_else(|| panic!("filed: {filed}")).to_owned();
    let mut hive = connect_thread(&hub, &talk, t0);
    let worker_id = ThreadId::parse(&hive.created("thread.create", json!({ "project": launch, "title": "Worker", "role": workhorse }))).unwrap();
    let mut worker = connect_thread(&hub, &worker_id, t0);
    let mut their_hive = connect_thread(&hub, &theirs, t0);

    let why = |answer: Result<serde_json::Value, serde_json::Value>| answer.expect_err("refused")["rejected"]["why"].as_str().unwrap_or_default().to_owned();

    // The project's own Hive: each verb goes through.
    hive.cmd("project.set_check_in_policy", json!({ "lane_limits": { "print": 1 }, "nudge_idle_mins": 120 })).expect("its own policy");
    hive.cmd("item.set_scope", json!({ "item": item, "touches": ["assets/press-kit/print/kit.pdf"] })).expect("its own item's scope");
    let held = hive.cmd("item.batch", json!({ "action": "hold", "items": [item], "reason": "waiting on proofs", "recheck_condition": "the proofs are back" })).expect("its own batch");
    assert_eq!(held["output"]["kind"], "batched", "{held}");
    assert_eq!(held["output"]["succeeded"], 1, "{held}");
    assert_eq!(held["output"]["results"][0]["ok"], true, "{held}");

    // A worker is offered none of them (its call is refused before the
    // record), and the record refuses each to it all the same.
    for (name, args) in [
        ("item.batch", json!({ "action": "hold", "items": [item] })),
        ("project.set_check_in_policy", json!({ "micro_check_ins": false })),
        ("item.set_scope", json!({ "item": item, "lanes": ["x"] })),
    ] {
        let refused = worker.cmd(name, args.clone()).expect_err("a worker is not offered it");
        assert!(refused["error"].as_str().is_some_and(|e| !e.is_empty()), "{name}: {refused}");
        let command: Command = serde_json::from_value(json!({ "name": name, "args": args })).unwrap();
        let by_record = hub.record.apply(Envelope::new(format!("worker-{name}"), Actor::Thread { thread: worker_id.clone() }, command)).await;
        assert!(matches!(by_record, Err(Rejected::NotAllowed { .. })), "{name}: {by_record:?}");
    }
    // Another project's Hive, a sealed project: refused by kind.
    assert_eq!(why(their_hive.cmd("item.batch", json!({ "project": launch, "action": "hold", "items": [item] }))), "not_allowed");
    assert_eq!(why(their_hive.cmd("project.set_check_in_policy", json!({ "project": launch, "micro_check_ins": false }))), "not_allowed");
    assert_eq!(why(hive.cmd("project.set_check_in_policy", json!({ "project": sealed_project, "micro_check_ins": false }))), "not_found");
    assert_eq!(why(hive.cmd("item.batch", json!({ "project": sealed_project, "action": "hold", "items": [item] }))), "not_found");
    assert_eq!(why(hive.cmd("project.set_check_in_policy", json!({ "lane_limits": { "print": 0 } }))), "invalid");

    // The per-project stale-work switch: its own Hive turns it off and on
    // through the policy verb; another project's Hive, a sealed project and
    // a worker are refused it.
    let policy_of = |hub: &Hub, project: &str| {
        let project = ProjectId::parse(project).unwrap();
        let record = hub.record.clone();
        async move { record.read(move |store| Ok(store.find::<Project>(project.as_str())?.unwrap().check_in_policy)).await.unwrap() }
    };
    assert!(policy_of(&hub, &launch).await.reactive_stale_work, "on by default");
    hive.cmd("project.set_check_in_policy", json!({ "reactive_stale_work": false })).expect("its own Hive turns it off");
    let off = policy_of(&hub, &launch).await;
    assert!(!off.reactive_stale_work && off.lane_limits.get("print") == Some(&1) && off.nudge_idle_mins == Some(120), "only the switch changed: {off:?}");
    assert_eq!(why(their_hive.cmd("project.set_check_in_policy", json!({ "project": launch, "reactive_stale_work": true }))), "not_allowed");
    assert_eq!(why(hive.cmd("project.set_check_in_policy", json!({ "project": sealed_project, "reactive_stale_work": false }))), "not_found");
    assert!(worker.cmd("project.set_check_in_policy", json!({ "reactive_stale_work": true })).is_err(), "a worker is not offered it");
    assert!(!policy_of(&hub, &launch).await.reactive_stale_work, "nothing refused was kept");
    assert!(policy_of(&hub, &sealed_project).await.reactive_stale_work && policy_of(&hub, &other).await.reactive_stale_work);
    hive.cmd("project.set_check_in_policy", json!({ "reactive_stale_work": true })).expect("and back on");
    assert!(policy_of(&hub, &launch).await.reactive_stale_work);

    // A sandbox job's failure is the hub's to tell.
    let failed = json!({ "project": launch, "job": "job_01JD0000000000000000000001" });
    assert!(member.cmd("hub.sandbox_job_failed", failed.clone()).is_err());
    assert!(hive.cmd("hub.sandbox_job_failed", failed).is_err());

    let project = ProjectId::parse(&launch).unwrap();
    let row = hub.record.read(move |store| Ok(store.find::<Project>(project.as_str())?.unwrap())).await.unwrap();
    assert_eq!(row.check_in_policy.lane_limits.get("print"), Some(&1));
    assert_eq!(row.check_in_ledger.holds.len(), 1);
}
