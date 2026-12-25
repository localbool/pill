//! A yes to a setting a thread asked for that the record took as the hub
//! stopped, before the hub did its half beside the record: at the next
//! start it is told again under the same id (`setting-approved:{ask}:{part}`),
//! the record answers with its first result, and what the hub does beside
//! it that is the same done twice is done then, before the yes is used.
//! Nothing is lost while the record says it changed: a usage change is
//! made, a revoked node's threads' tokens go, the standalone mark goes.
//!
//! Run with `cargo test -p pill-hub --test asks replay_ask_side_effects::`.

use crate::common;

use std::sync::Arc;
use std::time::Duration;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::{NodeId, ThreadId};
use serde_json::{json, Value};

const QUICK: Duration = Duration::from_secs(30);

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

fn member_actor(owner: &str) -> pill_proto::Actor {
    serde_json::from_value(json!({ "kind": "member", "member": owner })).unwrap()
}

/// A thread asks for `name`: the ask it raised, and its one part.
fn asked(worker: &mut Client, name: &str, args: Value) -> (String, String) {
    let sent = worker.done(name, args);
    let ask = &sent["output"]["ask"];
    let id = ask["id"].as_str().unwrap_or_else(|| panic!("`{name}` raised no ask: {sent}")).to_owned();
    let part = ask["parts"][0]["id"].as_str().unwrap().to_owned();
    (id, part)
}

/// What a yes left when the hub stopped looks like in the record when the
/// record took the change too: the member's yes, and the change itself,
/// applied as him under the id the hub finishes it under, with nothing of
/// the hub's half done and the yes not used.
async fn taken_by_the_record_alone(hub: &Hub, member: &mut Client, owner: &str, ask: &str, part: &str) {
    let answer: pill_proto::Command = serde_json::from_value(json!({ "name": "ask.answer", "args": { "ask": ask, "part": part, "value": { "kind": "yes" } } })).unwrap();
    hub.record.apply(pill_proto::Envelope::new(format!("left:{ask}"), member_actor(owner), answer)).await.unwrap();
    // The change as the ask holds it: what the hub sends again as him.
    let spec = member.ask_row(ask)["parts"][0]["spec"]["of"]["command"].clone();
    let inner: pill_proto::Command = serde_json::from_value(spec.clone()).unwrap_or_else(|err| panic!("{spec}: {err}"));
    let applied = hub.record.apply(pill_proto::Envelope::new(format!("setting-approved:{ask}:{part}"), member_actor(owner), inner)).await.unwrap();
    assert!(!applied.replayed, "{applied:?}");
    assert!(member.ask_row(ask)["parts"][0]["answer"]["used"].is_null(), "the yes was used before the hub finished it");
}

/// Stops the hub and starts it again on the same folder, settled: the
/// yeses it was stopped in the middle of are finished once it returns.
async fn restarted(hub: Hub, member: Client, owner: &str, t0: i64) -> (Hub, Client) {
    let config = (*hub.config).clone();
    drop(member);
    hub.stop().await;
    let hub = Hub::start(config, Arc::new(ManualClock::at(t0))).await.unwrap();
    tokio::time::timeout(QUICK, hub.settle()).await.expect("the start's sweeps settled");
    let member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    (hub, member)
}

/// The yes is used as changed, once, and nothing says it was not done.
fn used_as_changed(member: &mut Client, ask: &str) {
    let answer = member.ask_row(ask)["parts"][0]["answer"].clone();
    assert!(!answer["used"].is_null(), "the yes was not used: {answer}");
    assert!(answer["unapplied"].is_null(), "the yes was used as not done: {answer}");
    let events = member.events();
    let changed = events.iter().filter(|e| e["kind"] == "setting.changed" && e["detail"]["ask"] == ask).count();
    assert_eq!(changed, 1, "{ask} was written as changed {changed} times");
}

fn usage_tz(member: &mut Client) -> Value {
    member.get("read", json!({ "name": "usage.settings", "args": {} }))["settings"]["tz"].clone()
}

/// A usage change the record took before the hub stopped is made in the
/// usage store at the next start, then used: never used as changed while
/// the store never changed. Finished again, nothing more happens.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_usage_change_the_record_took_as_the_hub_stopped_is_made_at_the_next_start() {
    let (_scratch, hub, mut member, owner, t0) = started("replay-usage").await;
    member.harness("a-harness");
    let thread = member.created("thread.create", json!({ "title": "Setting up", "harness": "a-harness" }));
    let mut worker = as_thread(&hub, &thread, t0);
    let (ask, part) = asked(&mut worker, "usage.set_settings", json!({ "change": { "op": "tz", "tz": "Etc/GMT+3" } }));
    drop(worker);
    taken_by_the_record_alone(&hub, &mut member, &owner, &ask, &part).await;
    assert_ne!(usage_tz(&mut member), "Etc/GMT+3", "the usage store changed with the record alone");

    let (hub, mut member) = restarted(hub, member, &owner, t0).await;
    assert_eq!(usage_tz(&mut member), "Etc/GMT+3", "the yes was used, and the usage store never changed");
    used_as_changed(&mut member, &ask);

    // Swept again: nothing is left, nothing changes.
    hub.way.finish_interrupted().await;
    assert_eq!(usage_tz(&mut member), "Etc/GMT+3");
    used_as_changed(&mut member, &ask);
    drop(member);
    hub.stop().await;
}

/// The node on the hub's machine turned on in the record before the hub
/// stopped: the standalone mark goes at the next start, so the start after
/// runs the node, as the record says it does.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_node_on_the_hub_the_record_turned_on_as_the_hub_stopped_loses_its_standalone_mark() {
    let (_scratch, hub, mut member, owner, t0) = started("replay-enable-on-hub").await;
    member.harness("a-harness");
    let thread = member.created("thread.create", json!({ "title": "Setting up", "harness": "a-harness" }));
    let mut worker = as_thread(&hub, &thread, t0);
    let (ask, part) = asked(&mut worker, "node.enable_on_hub", json!({}));
    drop(worker);
    // Left by a standalone move-in.
    let mark = hub.config.data.join("standalone");
    std::fs::write(&mark, "").unwrap();
    taken_by_the_record_alone(&hub, &mut member, &owner, &ask, &part).await;
    assert!(mark.exists(), "the mark went with the record alone");

    let (hub, mut member) = restarted(hub, member, &owner, t0).await;
    assert!(!mark.exists(), "the yes was used, and the standalone mark stayed: no start would run the node");
    used_as_changed(&mut member, &ask);
    drop(member);
    hub.stop().await;
}

/// A node the record revoked before the hub stopped: the tokens of the
/// threads it ran are taken away at the next start, so none of them is
/// good any more, as when the hub did it at once.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_node_the_record_revoked_as_the_hub_stopped_loses_its_threads_tokens() {
    let (_scratch, hub, mut member, owner, t0) = started("replay-node-revoke").await;
    member.harness("a-harness");
    let node = member.created("node.pair", json!({ "name": "Office", "public_key": format!("sha256:{}", "7c".repeat(32)) }));
    let node_id = NodeId::parse(&node).unwrap();
    // A thread the node ran, with its token.
    let ran = member.created("thread.create", json!({ "title": "Ran on the office", "harness": "a-harness" }));
    let ran_id = ThreadId::parse(&ran).unwrap();
    hub.transcripts.set_durable(&ran_id, pill_hub::transcripts::Meta::Node(node_id.clone())).await;
    let token = hub.tokens.for_thread(&ran_id, t0).unwrap();
    // Another thread asks for the node to go.
    let thread = member.created("thread.create", json!({ "title": "Tidying", "harness": "a-harness" }));
    let mut worker = as_thread(&hub, &thread, t0);
    let (ask, part) = asked(&mut worker, "node.revoke", json!({ "node": node }));
    drop(worker);
    taken_by_the_record_alone(&hub, &mut member, &owner, &ask, &part).await;
    assert_eq!(hub.tokens.thread_of(&token), Some(ran_id.clone()), "the token went with the record alone");

    let (hub, mut member) = restarted(hub, member, &owner, t0).await;
    let on_node: Vec<ThreadId> = hub.transcripts.threads_on(&node_id).into_iter().map(|(thread, _)| thread).collect();
    assert!(on_node.contains(&ran_id), "the hub forgot the thread ran on the node: {on_node:?}");
    assert!(!hub.tokens.has(&ran_id), "the yes was used, and the revoked node's thread keeps its token");
    assert_eq!(hub.tokens.thread_of(&token), None, "the revoked node's thread's token is still good");
    let row = member.get("row", json!({ "kind": "node", "id": node }));
    assert_eq!(row["row"]["revoked"], true, "{row}");
    used_as_changed(&mut member, &ask);
    drop(member);
    hub.stop().await;
}

/// A yes whose thread was removed before it was used is never used by the
/// record ("nothing acts for a thread that is gone"): the hub neither
/// finishes it at a start nor does its half again, so a later change of
/// the member's is never put back, start after start.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_yes_whose_thread_was_removed_is_never_done_again_over_a_later_change() {
    let (_scratch, hub, mut member, owner, t0) = started("replay-thread-gone").await;
    member.harness("a-harness");
    let thread = member.created("thread.create", json!({ "title": "Setting up", "harness": "a-harness" }));
    let mut worker = as_thread(&hub, &thread, t0);
    let (ask, part) = asked(&mut worker, "usage.set_settings", json!({ "change": { "op": "tz", "tz": "Etc/GMT+3" } }));
    drop(worker);
    taken_by_the_record_alone(&hub, &mut member, &owner, &ask, &part).await;
    member.done("thread.remove", json!({ "thread": thread }));

    let (hub, mut member) = restarted(hub, member, &owner, t0).await;
    let at_first_start = usage_tz(&mut member);
    // The member's own change since holds across the start after.
    member.done("usage.set_settings", json!({ "change": { "op": "tz", "tz": "Etc/GMT-5" } }));
    assert_eq!(usage_tz(&mut member), "Etc/GMT-5");
    let (hub, mut member) = restarted(hub, member, &owner, t0).await;
    assert_eq!(usage_tz(&mut member), "Etc/GMT-5", "a start put back the yes of a removed thread over the member's later change");
    // Nothing acted for it at the first start either, and it is not left
    // to finish at any start.
    assert_ne!(at_first_start, "Etc/GMT+3", "the hub did its half for a thread that is gone");
    let left: Vec<String> = hub.way.left_unfinished().await.into_iter().map(|(ask, _, _)| ask.to_string()).collect();
    assert!(!left.contains(&ask), "a yes whose thread is gone is left to finish: {left:?}");
    // The record still keeps it unused, and nothing says it changed.
    assert!(member.ask_row(&ask)["parts"][0]["answer"]["used"].is_null());
    let changed = member.events().iter().filter(|e| e["kind"] == "setting.changed" && e["detail"]["ask"] == ask.as_str()).count();
    assert_eq!(changed, 0, "{ask} was written as changed");
    drop(member);
    hub.stop().await;
}

/// The same yes told again while the hub runs (the member's answer sent
/// again under its id, its first finish cut after the record took the
/// change): the hub does its half then, for him, and uses the yes.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_yes_told_again_live_does_the_hubs_half_the_record_took_alone() {
    let (_scratch, hub, mut member, owner, t0) = started("replay-live").await;
    member.harness("a-harness");
    let thread = member.created("thread.create", json!({ "title": "Setting up", "harness": "a-harness" }));
    let mut worker = as_thread(&hub, &thread, t0);
    let (ask, part) = asked(&mut worker, "usage.set_settings", json!({ "change": { "op": "tz", "tz": "Etc/GMT+7" } }));
    drop(worker);
    taken_by_the_record_alone(&hub, &mut member, &owner, &ask, &part).await;
    assert_ne!(usage_tz(&mut member), "Etc/GMT+7");

    // The member's answer told again under its own id (its reply was
    // lost): the record replays it, and the hub finishes the yes for him.
    let answer: pill_proto::Command = serde_json::from_value(json!({ "name": "ask.answer", "args": { "ask": ask, "part": part, "value": { "kind": "yes" } } })).unwrap();
    let again = hub.way.apply(pill_proto::Envelope::new(format!("left:{ask}"), member_actor(&owner), answer)).await;
    assert!(again.as_ref().is_ok_and(|done| done.replayed), "the yes told again: {again:?}");
    assert_eq!(usage_tz(&mut member), "Etc/GMT+7", "the yes told again was used, and the usage store never changed");
    used_as_changed(&mut member, &ask);
    drop(member);
    hub.stop().await;
}

/// The same yes told again while the hub runs, after the thread that asked
/// was removed: the record replays the answer, but the hub does nothing of
/// its half for a thread that is gone, so the usage store never changes and
/// nothing says it changed.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_yes_told_again_live_for_a_removed_thread_does_nothing_of_the_hubs_half() {
    let (_scratch, hub, mut member, owner, t0) = started("replay-live-thread-gone").await;
    member.harness("a-harness");
    let thread = member.created("thread.create", json!({ "title": "Setting up", "harness": "a-harness" }));
    let mut worker = as_thread(&hub, &thread, t0);
    let (ask, part) = asked(&mut worker, "usage.set_settings", json!({ "change": { "op": "tz", "tz": "Etc/GMT+9" } }));
    drop(worker);
    taken_by_the_record_alone(&hub, &mut member, &owner, &ask, &part).await;
    member.done("thread.remove", json!({ "thread": thread }));
    let before = usage_tz(&mut member);
    assert_ne!(before, "Etc/GMT+9");

    let answer: pill_proto::Command = serde_json::from_value(json!({ "name": "ask.answer", "args": { "ask": ask, "part": part, "value": { "kind": "yes" } } })).unwrap();
    let again = hub.way.apply(pill_proto::Envelope::new(format!("left:{ask}"), member_actor(&owner), answer)).await;
    assert!(again.as_ref().is_ok_and(|done| done.replayed), "the yes told again: {again:?}");
    assert_eq!(usage_tz(&mut member), before, "the hub did its half for a thread that is gone");
    assert!(member.ask_row(&ask)["parts"][0]["answer"]["used"].is_null());
    let changed = member.events().iter().filter(|e| e["kind"] == "setting.changed" && e["detail"]["ask"] == ask.as_str()).count();
    assert_eq!(changed, 0, "{ask} was written as changed");
    drop(member);
    hub.stop().await;
}
