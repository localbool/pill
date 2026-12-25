//! Antigravity on a sandbox server (`pill-node sandbox-server`), through the
//! node's own run hook, both ways it is signed in there:
//!
//! - **On a lease of pill-router's grant broker** (`TurnAuth::Account` with
//!   the hub's grant): `acp_token.json` in the thread's Antigravity home,
//!   this user's alone, with the leased access token and no refresh token;
//!   `settings.json` on Google's sign-in; and nothing of the gateway's in
//!   what the run is given.
//! - **Through the gateway** (`TurnAuth::Api`): the run is pointed at the
//!   sandbox's own gateway tunnel on loopback (never the hub's address),
//!   which Antigravity takes (`antigravity_gateway_refused` says nothing),
//!   and runs on google's CLI.
//!
//! Run with `cargo test -p pill-node --test sandbox_antigravity`.

// Unix only: its one test checks file modes.
#![cfg(unix)]

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use pill_node::engine::RunHook;
use pill_node::gateway_tunnel::GatewayTunnel;
use pill_node::node::{Config, Shared};
use pill_node::store::{Store, ThreadRow};
use pill_proto::wire::{AskBefore, GrantFile, GrantWrite, HarnessGrant, HarnessSettings, Settings, TurnAuth};
use pill_proto::{IdGen, ThreadId};
use serde_json::{json, Value};

/// Every variable that points Antigravity at a gateway or carries its key.
const GATEWAY_ENV: &[&str] = &[
    "AGY_ACP_ENABLE_GATEWAY_AUTH",
    "AGY_LLM_GATEWAY_URL",
    "AGY_LLM_GATEWAY_API_KEY",
    "AGY_LLM_GATEWAY_HEADERS",
    "AGY_LLM_GATEWAY_MODELS",
    "AGY_LLM_GATEWAY_WIRE_PROTOCOL",
    "AGY_LLM_GATEWAY_TIER_PRO",
    "AGY_LLM_GATEWAY_TIER_FLASH",
    "AGY_LLM_GATEWAY_TIER_FLASH_LITE",
    "GEMINI_API_KEY",
    "GOOGLE_GEMINI_BASE_URL",
];

fn shipped(name: &str) -> HarnessSettings {
    let text = std::fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(format!("../../harnesses/{name}.json"))).unwrap();
    let mut table: HarnessSettings = serde_json::from_str(&text).unwrap();
    table.models.insert("default".into(), "gemini-4-neon".into());
    table
}

fn config(data: &Path) -> Config {
    Config {
        data: data.to_path_buf(),
        hub: "sandbox-server".into(),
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

/// The grant the hub sends with a turn on a lease of the broker: its
/// `acp_token.json` as the hub writes a leased token (no refresh token: the
/// broker keeps it) and `settings.json`'s `auth` on Google's sign-in.
fn leased(token: &str, version: u64) -> HarnessGrant {
    let body = json!({
        "token": token,
        "access_token": token,
        "token_type": "Bearer",
        "token_uri": "https://oauth2.googleapis.com/token",
        "refresh_token": "",
        "client_id": null,
        "client_secret": null,
        "expiry": null,
    });
    HarnessGrant {
        harness: "antigravity".into(),
        account: "pill-router:ag-1".into(),
        version,
        expires_at: None,
        files: vec![
            GrantFile { path: "{home}/.gemini/antigravity-acp/acp_token.json".into(), write: GrantWrite::Whole { body: format!("{body:#}\n") } },
            GrantFile { path: "{home}/.gemini/antigravity-acp/settings.json".into(), write: GrantWrite::Key { key: "auth".into(), value: json!({ "type": "oauth-personal" }) } },
        ],
        revoked: false,
    }
}

fn read_json(path: &Path) -> Value {
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

#[tokio::test]
async fn a_sandbox_servers_antigravity_runs_on_its_lease_or_through_its_own_tunnel() {
    use std::os::unix::fs::PermissionsExt;
    let root = std::env::temp_dir().join(format!("pill-node-sandbox-agy-{}", uuid::Uuid::new_v4()));
    let (data, real, work) = (root.join("data"), root.join("real"), root.join("work"));
    for dir in [&data, &real, &work] {
        std::fs::create_dir_all(dir).unwrap();
    }
    // SAFETY: this test binary runs this one test.
    unsafe {
        std::env::set_var("HOME", &real);
        std::env::set_var(pill_node::harness_tools::REAL_HOME, &real);
    }
    // The hub's settings name its own gateway, plain http off loopback.
    let order = Settings { id: "s".into(), address: Some("http://100.64.0.7:7422".into()), harnesses: vec![shipped("antigravity")], ..Settings::default() };
    let store = Store::open(&data.join("node.sqlite3")).unwrap();
    let shared = Shared::open(config(&data), store, order).unwrap();
    assert!(!shared.is_sandbox_server(), "a node is not a sandbox server until it is started as one");

    // As `pill-node sandbox-server` starts: its tunnel in place before any run.
    let tunnel = GatewayTunnel::start().await.unwrap();
    shared.set_gateway_override(Some(tunnel.base_url().to_owned()));
    shared.mark_sandbox_server();
    assert!(shared.is_sandbox_server() && shared.in_sandbox());
    let at: std::net::SocketAddr = tunnel.base_url().strip_prefix("http://").expect("plain http on loopback").trim_end_matches('/').parse().unwrap();
    assert!(at.ip().is_loopback(), "{at}");
    // It listens there.
    tokio::net::TcpStream::connect(at).await.unwrap();

    let thread: ThreadId = IdGen::new().id(1);
    let row = ThreadRow {
        thread,
        chat: "chat-agy".into(),
        title: "t".into(),
        harness: "antigravity".into(),
        model: Some("gemini-4-neon".into()),
        folder: work.to_string_lossy().into_owned(),
        parent: None,
        token: Some("thread-token".into()),
        merge: String::new(),
        quiet_after_ms: None,
        created_at: 1,
        ask_before: AskBefore::default(),
        effort: None,
        run_auth: None,
    };
    shared.store.add_thread(&row).unwrap();
    let paths = shared.config.paths();
    let home = paths.harness_home("antigravity").unwrap();
    let token_file = home.join(".gemini/antigravity-acp/acp_token.json");
    // Each mode's own settings, in its own home (B126).
    let mode_home = |mode: &str| home.join(".modes").join(mode).join(".gemini");
    let settings_file = |mode: &str| mode_home(mode).join("antigravity-acp/settings.json");
    // A turn as the node takes it: signed in, its mode kept on its thread.
    let turn = |auth: TurnAuth| {
        let mode = pill_node::grants::take_turn(&paths, &shared.settings(), "antigravity", Some(&auth)).unwrap();
        shared.store.set_run_auth(&row.thread, mode).unwrap();
    };
    let env_of = |extras: &pill_node::engine::RunExtras| -> BTreeMap<String, String> { extras.env.clone() };

    // Through the gateway: the sandbox's tunnel, which Antigravity takes, on google's CLI.
    turn(TurnAuth::Api);
    let env = env_of(&shared.before_run("antigravity", Some(&row.chat)).unwrap());
    assert_eq!(env.get("AGY_LLM_GATEWAY_URL").map(String::as_str), Some(tunnel.base_url()), "the tunnel, never the hub's own address: {env:?}");
    assert_eq!(env.get("AGY_LLM_GATEWAY_API_KEY").map(String::as_str), Some("thread-token"));
    assert_eq!(env.get("AGY_ACP_ENABLE_GATEWAY_AUTH").map(String::as_str), Some("1"));
    assert_eq!(zeron_harness::acp::antigravity_gateway_refused(&env), None, "a loopback tunnel over plain http is taken");
    assert!(zeron_harness::acp::antigravity_runs_on_cli(&env), "a gateway turn runs on google's CLI: {env:?}");
    assert_eq!(PathBuf::from(&env["GEMINI_HOME"]), mode_home("api"));
    assert_eq!(read_json(&settings_file("api"))["auth"]["type"], "gateway");
    assert!(!mode_home("api").join("antigravity-acp/acp_token.json").exists(), "no sign-in through the gateway");
    // The hub's own address would be refused: why the tunnel is given.
    let mut direct = env.clone();
    direct.insert("AGY_LLM_GATEWAY_URL".into(), "http://100.64.0.7:7422".into());
    assert!(zeron_harness::acp::antigravity_gateway_refused(&direct).is_some());

    // On a lease of the broker: its token, this user's alone, no refresh
    // token; Google's sign-in; nothing of the gateway's in the run.
    turn(TurnAuth::Account { grant: Some(leased("ya29.leased", 7)) });
    let token = read_json(&token_file);
    assert_eq!((token["token"].as_str(), token["access_token"].as_str()), (Some("ya29.leased"), Some("ya29.leased")));
    assert_eq!(token["refresh_token"], "", "the broker keeps the refresh token");
    assert_eq!(std::fs::metadata(&token_file).unwrap().permissions().mode() & 0o777, 0o600);
    let env = env_of(&shared.before_run("antigravity", Some(&row.chat)).unwrap());
    for name in GATEWAY_ENV {
        assert!(!env.contains_key(*name), "{name} on the lease: {env:?}");
    }
    assert!(!env.values().any(|value| value.contains(tunnel.base_url()) || value.contains("thread-token")), "nothing of the gateway's: {env:?}");
    assert!(!zeron_harness::acp::antigravity_runs_on_cli(&env), "a lease runs on Antigravity's own server");
    assert_eq!(PathBuf::from(&env["GEMINI_HOME"]), mode_home("account"), "its home is its mode's, inside the node's");
    // The grant written in the shared home is what its mode's home reads.
    assert_eq!(read_json(&mode_home("account").join("antigravity-acp/acp_token.json"))["token"], "ya29.leased");
    let saved = read_json(&settings_file("account"));
    assert_eq!(saved["auth"]["type"], "oauth-personal");
    assert_eq!(saved["artifactReviewPolicy"], "always-proceed", "the node's own settings are kept beside the grant's");
    assert_eq!(read_json(&settings_file("api"))["auth"]["type"], "gateway", "the gateway's own is left as it is");
    assert_eq!(pill_node::grants::account_name(&paths, "antigravity").as_deref(), Some("pill-router:ag-1"));
    // A renewed lease is written over it.
    turn(TurnAuth::Account { grant: Some(leased("ya29.renewed", 8)) });
    assert_eq!(read_json(&token_file)["token"], "ya29.renewed");
    assert_eq!(read_json(&mode_home("account").join("antigravity-acp/acp_token.json"))["token"], "ya29.renewed");

    // Back through the gateway: the tunnel again.
    turn(TurnAuth::Api);
    let env = env_of(&shared.before_run("antigravity", Some(&row.chat)).unwrap());
    assert_eq!(env.get("AGY_LLM_GATEWAY_URL").map(String::as_str), Some(tunnel.base_url()));
    assert_eq!(read_json(&settings_file("api"))["auth"]["type"], "gateway");
    assert_eq!(read_json(&settings_file("account"))["auth"]["type"], "oauth-personal");

    let _ = std::fs::remove_dir_all(root);
}
