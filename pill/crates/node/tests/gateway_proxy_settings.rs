//! A paired node whose hub's gateway is named by plain `http://` at a
//! non-loopback address gives its runs its own loopback proxy instead, so a
//! harness that refuses plain `http://` off loopback (Antigravity) still
//! reaches the gateway. An `https://` or loopback address is passed as it
//! is, and a sandbox server's own tunnel always wins.

use std::path::{Path, PathBuf};
use std::time::Duration;

use pill_node::engine::RunHook;
use pill_node::gateway_proxy::GatewayLoopbackProxy;
use pill_node::node::{Config, Shared};
use pill_node::store::{Store, ThreadRow};
use pill_proto::wire::{AskBefore, HarnessSettings, Settings};
use pill_proto::{IdGen, ThreadId};

fn manifest() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn shipped(name: &str) -> HarnessSettings {
    let text = std::fs::read_to_string(manifest().join(format!("../../harnesses/{name}.json"))).unwrap();
    serde_json::from_str(&text).unwrap()
}

fn config(data: &Path) -> Config {
    Config {
        data: data.to_path_buf(),
        hub: "ws://127.0.0.1:9".into(),
        key: "a-key".into(),
        node: None,
        engine_port: Some(9),
        engine_feed: "http://127.0.0.1:9".into(),
        heartbeat_ms: 15_000,
        key_file: None,
        stop_grace: Duration::from_secs(1),
        run_taken: Duration::from_secs(5),
        join: None,
    }
}

#[tokio::test]
async fn a_plain_http_hub_off_loopback_is_given_to_runs_as_the_loopback_proxy() {
    let root = std::env::temp_dir().join(format!("pill-node-gateway-proxy-{}", uuid::Uuid::new_v4()));
    let (data, real, work) = (root.join("data"), root.join("real"), root.join("work"));
    for dir in [&data, &real, &work] {
        std::fs::create_dir_all(dir).unwrap();
    }
    // SAFETY: this test binary runs this one test.
    unsafe {
        std::env::set_var("HOME", &real);
        std::env::set_var(pill_node::harness_tools::REAL_HOME, &real);
    }
    let mut claude = shipped("claude-code");
    claude.models.insert("default".into(), "a-model".into());
    let order = |address: &str| Settings { id: "s".into(), address: Some(address.into()), harnesses: vec![claude.clone()], ..Settings::default() };

    let store = Store::open(&data.join("node.sqlite3")).unwrap();
    let shared = Shared::open(config(&data), store, order("http://100.64.0.7:7422")).unwrap();
    // No proxy yet (a test, or one that did not start): passed as it is.
    assert_eq!(shared.settings().address.as_deref(), Some("http://100.64.0.7:7422"));

    let proxy = GatewayLoopbackProxy::start().await.unwrap();
    shared.set_gateway_proxy(proxy.clone());
    assert_eq!(proxy.upstream().as_deref(), Some("http://100.64.0.7:7422"));
    assert_eq!(shared.settings().address.as_deref(), Some(proxy.base_url()));
    assert!(shared.gateway_proxy().is_some());

    // A run is given the proxy, never the plain-http hub.
    let thread: ThreadId = IdGen::new().id(1);
    let row = ThreadRow {
        thread,
        chat: "chat-claude".into(),
        title: "t".into(),
        harness: "claude-code".into(),
        model: None,
        folder: work.to_string_lossy().into_owned(),
        parent: None,
        token: Some("tok".into()),
        merge: String::new(),
        quiet_after_ms: None,
        created_at: 1,
        ask_before: AskBefore::default(),
        effort: None,
        run_auth: None,
    };
    shared.store.add_thread(&row).unwrap();
    let extras = shared.before_run("claude-code", Some(&row.chat)).unwrap();
    assert_eq!(extras.env.get("ANTHROPIC_BASE_URL").map(String::as_str), Some(proxy.base_url()), "{:?}", extras.env.keys().collect::<Vec<_>>());

    // New settings move the upstream; the path stays on the proxy's address.
    pill_node::drive::keep_settings_in(&shared, order("http://hub.example:7422/gw")).unwrap();
    assert_eq!(proxy.upstream().as_deref(), Some("http://hub.example:7422"));
    assert_eq!(shared.settings().address, Some(format!("{}/gw", proxy.base_url())));
    // What the store keeps is the hub's own address, not the proxy's.
    let kept: Settings = serde_json::from_str(&shared.store.meta("settings").unwrap().unwrap()).unwrap();
    assert_eq!(kept.address.as_deref(), Some("http://hub.example:7422/gw"));

    // https and loopback hubs are given to new runs as they are; the proxy
    // keeps forwarding to them, for runs already given it.
    pill_node::drive::keep_settings_in(&shared, order("https://hub.example")).unwrap();
    assert_eq!(shared.settings().address.as_deref(), Some("https://hub.example"));
    assert_eq!(proxy.upstream().as_deref(), Some("https://hub.example"));
    pill_node::drive::keep_settings_in(&shared, order("http://127.0.0.1:7422")).unwrap();
    assert_eq!(shared.settings().address.as_deref(), Some("http://127.0.0.1:7422"));
    assert_eq!(proxy.upstream().as_deref(), Some("http://127.0.0.1:7422"));
    // The raw settings are the hub's own, whatever runs are given.
    pill_node::drive::keep_settings_in(&shared, order("http://100.64.0.7:7422/gw")).unwrap();
    assert_eq!(shared.raw_settings().address.as_deref(), Some("http://100.64.0.7:7422/gw"));
    assert_eq!(shared.settings().address, Some(format!("{}/gw", proxy.base_url())));
    // Reading the settings never moves the upstream.
    for _ in 0..3 {
        let _ = shared.settings();
    }
    assert_eq!(proxy.upstream().as_deref(), Some("http://100.64.0.7:7422"));

    // A sandbox server's own tunnel always wins.
    pill_node::drive::keep_settings_in(&shared, order("http://100.64.0.7:7422")).unwrap();
    shared.set_gateway_override(Some("http://127.0.0.1:1234".into()));
    assert_eq!(shared.settings().address.as_deref(), Some("http://127.0.0.1:1234"));

    let _ = std::fs::remove_dir_all(root);
}
