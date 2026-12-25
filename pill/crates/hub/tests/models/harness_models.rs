//! The models a harness signed in on a paired node's own machine lists
//! (`NodeFrame::HarnessModels`: Muse Code, Codex or Claude Code, with Muse
//! Code standing for them here): the hub keeps them as the workspace's
//! models (`hub.harness_models_discovered`) as the union of every node's
//! latest list; a list for a harness that lists none from a node's machine,
//! an empty one, or one from a node a sandbox provider started is let be;
//! until every node has had time to dial again after the hub starts, nothing
//! a node leaves out is removed; and the node's connection stays whatever
//! the record says.
//!
//! The test speaks for the nodes over the network.
//!
//! Run with `cargo test -p pill-hub --test models harness_models::`.

use crate::common;

use std::sync::Arc;
use std::time::Duration;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::wire::{DiscoveredHarnessModel, HarnessModelsFrame, NodeFrame, HARNESS_MODELS_FEATURE, HARNESS_SIGN_IN_FEATURE};
use pill_proto::{Model, ModelState};
use serde_json::json;

const LAPTOP: &str = "nod_01JD0000000000000000000001";
const DESK: &str = "nod_01JD0000000000000000000002";
const SANDBOXED: &str = "nod_01JD0000000000000000000003";
const ALL: &[&str] = &["minimal", "low", "medium", "high", "xhigh", "max"];

fn listed(id: &str) -> DiscoveredHarnessModel {
    DiscoveredHarnessModel { id: id.into(), efforts: ALL.iter().map(|e| (*e).to_owned()).collect(), ..DiscoveredHarnessModel::default() }
}

fn frame(harness: &str, models: Vec<DiscoveredHarnessModel>) -> NodeFrame {
    NodeFrame::HarnessModels(HarnessModelsFrame { harness: harness.into(), models, at: 1 })
}

fn list(ids: &[&str]) -> NodeFrame {
    frame("muse", ids.iter().map(|id| listed(id)).collect())
}

async fn models(hub: &Hub) -> Vec<Model> {
    let mut rows = hub.record.read(|store| store.all::<Model>()).await.unwrap();
    rows.sort_by(|a, b| a.name.cmp(&b.name));
    rows
}

async fn names(hub: &Hub) -> Vec<String> {
    models(hub).await.into_iter().map(|m| m.name).collect()
}

/// Waits until the record's models are `want`, by name.
async fn until_models(hub: &Hub, want: &[&str]) {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    loop {
        let now = names(hub).await;
        if now == want {
            return;
        }
        assert!(tokio::time::Instant::now() < deadline, "the models stayed {now:?}, not {want:?}");
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

/// A moment for a frame the hub would act on to have been acted on.
async fn a_moment() {
    tokio::time::sleep(Duration::from_millis(400)).await;
}

struct Hubbed {
    hub: Hub,
    _member: Client,
    address: String,
    _scratch: Scratch,
}

async fn start(name: &str, nodes: &[&str]) -> Hubbed {
    let scratch = Scratch::new(name);
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(1_900_000_000_000));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    let hub = Hub::start(config, clock).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner.to_string(), "key": hub.keys.local_key() }));
    for id in nodes {
        member.done("node.pair", json!({ "id": id, "name": format!("Machine {id}"), "public_key": pill_hub::keys::digest(&format!("key-of-{id}")) }));
    }
    member.harness("muse");
    member.harness("opencode");
    let address = format!("ws://{}", hub.node_address());
    Hubbed { hub, _member: member, address, _scratch: scratch }
}

async fn welcomed(h: &Hubbed, node: &str) -> StandIn {
    match StandIn::hello_full(&h.address, node, &format!("key-of-{node}"), None, false, &["durable_steer", HARNESS_SIGN_IN_FEATURE, HARNESS_MODELS_FEATURE]).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_nodes_muse_models_become_the_workspaces_and_what_is_not_muses_is_let_be() {
    let h = start("harness-models", &[LAPTOP]).await;
    h.hub.nodes.set_harness_models_settle(0);
    let mut laptop = welcomed(&h, LAPTOP).await;

    // A harness that lists none from a node's machine, and an empty list:
    // let be.
    laptop.send(&frame("opencode", vec![listed("glm-5.3")])).await;
    laptop.send(&frame("muse", Vec::new())).await;
    // Muse Code's list, by any of its names.
    let mut wonder = listed("muse-wonder-1.0");
    wonder.is_default = true;
    wonder.default_effort = Some("high".into());
    wonder.context_window = Some(1_007_997);
    wonder.max_output_tokens = Some(128_000);
    laptop.send(&frame("Muse Code", vec![wonder, listed("muse-ember-1.1"), listed("muse-spark-1.2")])).await;
    until_models(&h.hub, &["muse-ember-1.1", "muse-spark-1.2", "muse-wonder-1.0"]).await;
    let rows = models(&h.hub).await;
    assert!(rows.iter().all(|m| m.from_harness.as_deref() == Some("muse") && m.state == ModelState::Up && m.efforts.len() == ALL.len()), "{rows:?}");
    let wonder = rows.iter().find(|m| m.name == "muse-wonder-1.0").unwrap();
    assert_eq!((wonder.context_window, wonder.max_output_tokens), (Some(1_007_997), Some(128_000)));

    // Each list in place of the node's last: a model it no longer lists
    // goes, a new one comes.
    laptop.send(&list(&["muse-wonder-1.0", "muse-ember-1.1"])).await;
    laptop.send(&list(&["muse-wonder-1.0", "muse-ember-1.1", "muse-ember-1.0"])).await;
    until_models(&h.hub, &["muse-ember-1.0", "muse-ember-1.1", "muse-wonder-1.0"]).await;

    // The same list again moves no row; the connection stays.
    let before = models(&h.hub).await;
    laptop.send(&list(&["muse-wonder-1.0", "muse-ember-1.1", "muse-ember-1.0"])).await;
    a_moment().await;
    assert_eq!(models(&h.hub).await, before);
    assert!(h.hub.nodes.connected_now().iter().any(|(id, _)| id.as_str() == LAPTOP), "the node is still connected");
    laptop.close().await;
}

/// Two machines, each with its own Muse (another version, another plan):
/// the workspace has every model either lists, whichever reports last, and
/// one goes only once neither lists it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn every_nodes_list_counts_and_a_model_goes_only_once_none_lists_it() {
    let h = start("harness-models-union", &[LAPTOP, DESK]).await;
    h.hub.nodes.set_harness_models_settle(0);
    let mut laptop = welcomed(&h, LAPTOP).await;
    let mut desk = welcomed(&h, DESK).await;
    laptop.send(&list(&["muse-wonder-1.0", "muse-ember-1.1"])).await;
    until_models(&h.hub, &["muse-ember-1.1", "muse-wonder-1.0"]).await;
    desk.send(&list(&["muse-wonder-1.0", "muse-spark-1.3"])).await;
    until_models(&h.hub, &["muse-ember-1.1", "muse-spark-1.3", "muse-wonder-1.0"]).await;
    // Each reports again, in either order: nothing flips.
    let before = models(&h.hub).await;
    laptop.send(&list(&["muse-wonder-1.0", "muse-ember-1.1"])).await;
    desk.send(&list(&["muse-wonder-1.0", "muse-spark-1.3"])).await;
    a_moment().await;
    assert_eq!(models(&h.hub).await, before, "no row moves when the same lists come again");
    // The laptop drops Ember: the desk never listed it, so it goes; Spark,
    // which only the desk lists, stays.
    laptop.send(&list(&["muse-wonder-1.0"])).await;
    until_models(&h.hub, &["muse-spark-1.3", "muse-wonder-1.0"]).await;
    // A machine that drops off keeps its list: Spark stays.
    desk.close().await;
    laptop.send(&list(&["muse-wonder-1.0", "muse-ember-1.0"])).await;
    until_models(&h.hub, &["muse-ember-1.0", "muse-spark-1.3", "muse-wonder-1.0"]).await;
    laptop.close().await;
}

/// Right after the hub starts, its nodes dial again one by one: a list then
/// adds and updates, and removes nothing another node may still list. Once
/// settled, what no node lists goes.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn before_its_nodes_are_back_nothing_is_removed() {
    let h = start("harness-models-settle", &[LAPTOP]).await;
    let mut laptop = welcomed(&h, LAPTOP).await;
    laptop.send(&list(&["muse-wonder-1.0", "muse-ember-1.1"])).await;
    until_models(&h.hub, &["muse-ember-1.1", "muse-wonder-1.0"]).await;
    laptop.send(&list(&["muse-wonder-1.0", "muse-spark-1.3"])).await;
    until_models(&h.hub, &["muse-ember-1.1", "muse-spark-1.3", "muse-wonder-1.0"]).await;
    a_moment().await;
    assert_eq!(names(&h.hub).await, ["muse-ember-1.1", "muse-spark-1.3", "muse-wonder-1.0"], "Ember is kept while the hub settles");
    h.hub.nodes.set_harness_models_settle(0);
    laptop.send(&list(&["muse-wonder-1.0", "muse-spark-1.3"])).await;
    until_models(&h.hub, &["muse-spark-1.3", "muse-wonder-1.0"]).await;
    laptop.close().await;
}

/// A node a sandbox provider started never lists a harness's models, though
/// it is paired and says it can.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_node_in_a_sandbox_lists_nothing() {
    let h = start("harness-models-sandbox", &[SANDBOXED, LAPTOP]).await;
    h.hub.nodes.set_harness_models_settle(0);
    let features = ["durable_steer", HARNESS_MODELS_FEATURE];
    let mut sandboxed = StandIn::welcomed_in_sandbox(&h.address, SANDBOXED, &format!("key-of-{SANDBOXED}"), &features, "sbx_01JD0000000000000000000001").await;
    sandboxed.send(&list(&["muse-wonder-1.0", "muse-forged-9.9"])).await;
    a_moment().await;
    assert!(names(&h.hub).await.is_empty(), "nothing taken from a sandbox");
    // The same list from a machine of the member's is taken.
    let mut laptop = welcomed(&h, LAPTOP).await;
    laptop.send(&list(&["muse-wonder-1.0"])).await;
    until_models(&h.hub, &["muse-wonder-1.0"]).await;
    sandboxed.send(&list(&["muse-forged-9.9"])).await;
    a_moment().await;
    assert_eq!(names(&h.hub).await, ["muse-wonder-1.0"]);
    sandboxed.close().await;
    laptop.close().await;
}
