//! An install order has its place in its harness's line by the time the node
//! is done taking it (`drive::apply`), not when the task that carries it out
//! first runs: tasks begin in any order, and the older of two versions
//! ordered would be installed last.
//!
//! In-process, on one thread, so the order's task runs only once the test
//! waits: a place taken in the task is behind the test's every time. A
//! process of its own: it sets `HOME`.

mod common;

use std::sync::Arc;
use std::time::Duration;

use common::free_port;
use pill_node::engine::{Engine, Options};
use pill_node::node::{Config, Node, Shared};
use pill_node::sessions::Sessions;
use pill_node::store::Store;
use pill_proto::wire::{HarnessOrder, HubFrame, Settings};

#[tokio::test(flavor = "current_thread")]
async fn an_install_order_is_in_line_once_it_is_taken() {
    let root = std::env::temp_dir().join(format!("pill-node-install-order-{}", uuid::Uuid::new_v4()));
    let (data, home) = (root.join("data"), root.join("home"));
    for dir in [&data, &home] {
        std::fs::create_dir_all(dir).unwrap();
    }
    // SAFETY: this test binary runs this one test, before anything reads them.
    unsafe {
        std::env::set_var("HOME", &home);
        std::env::set_var(pill_node::harness_tools::REAL_HOME, &home);
    }

    let port = free_port();
    let config = Config {
        data: data.clone(),
        hub: "ws://127.0.0.1:9".into(),
        key: "a-key".into(),
        node: None,
        engine_port: Some(port),
        engine_feed: "http://127.0.0.1:9".into(),
        heartbeat_ms: 15_000,
        key_file: None,
        stop_grace: Duration::from_secs(1),
        run_taken: Duration::from_secs(5),
        join: None,
    };
    let store = Store::open(&data.join("node.sqlite3")).unwrap();
    let shared = Arc::new(Shared::open(config, store, Settings::default()).unwrap());
    let options = Options { data_dir: data.join("engine"), port: Some(port), feed: "http://127.0.0.1:9".into(), forget: Vec::new() };
    let engine = Engine::start(options, shared.clone(), shared.clone()).await.unwrap();
    let node = Arc::new(Node::new(shared, engine, Sessions::open(&data).unwrap()));

    let installs = &node.shared.harness_installs;
    let under_way = installs.line_up("codex").turn.await;
    // From a source of its own, which the node refuses as its turn comes: no
    // installer runs.
    let order = HarnessOrder { id: "harness:codex:1".into(), harness: "codex".into(), version: Some("1".into()), source: Some("https://harnesses.example/codex".into()) };
    let frame = HubFrame::Harness(order);
    let raw = serde_json::to_string(&frame).unwrap();
    pill_node::drive::apply(&node, frame, raw).await;
    let behind = installs.line_up("codex");
    assert!(behind.waited);
    let answered = || node.store().done("harness:codex:1").unwrap();
    assert_eq!(answered(), None, "it waits for the install under way");
    drop(under_way);
    let _one = tokio::time::timeout(Duration::from_secs(60), behind.turn).await.expect("the one behind has its turn");
    let (ok, error) = answered().expect("the order had its turn first");
    assert!(!ok && error.as_deref().is_some_and(|error| error.contains("source")), "{error:?}");

    node.engine.shutdown().await;
    let _ = std::fs::remove_dir_all(&root);
}
