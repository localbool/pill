//! A harness's own sign-in: `harness.set_auth` with `account` puts one
//! back on it. Muse Code reaches the gateway over OpenAI's Responses API, so
//! an OpenAI-compatible API provider or pill-router can be chosen for it as
//! for Codex, and it is left on one as any harness is; with nothing chosen
//! it runs on its account at the hub, or the sign-in its node keeps.

use crate::common;

use std::collections::BTreeMap;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::SqliteStore;

fn set_auth(harness: &str, mode: AuthMode, provider: Option<&str>) -> Command {
    Command::HarnessSetAuth(HarnessSetAuth { harness: harness.into(), mode, provider: provider.map(str::to_owned) })
}

fn invalid(rejected: Rejected) -> String {
    match rejected {
        Rejected::Invalid { reason } => reason,
        other => panic!("not refused as invalid: {other:?}"),
    }
}

fn workspace(w: &World) -> Workspace {
    w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap()
}

fn accounts(w: &World) -> Vec<Account> {
    w.store.all::<Account>().unwrap()
}

fn effective(w: &World, harness: &str) -> EffectiveAuth {
    pill_proto::api::harness_auth(harness, &workspace(w).routing, &accounts(w))
}

fn ready(w: &World, harness: &str) -> bool {
    pill_proto::api::auth_ready(harness, &workspace(w).routing, &accounts(w))
}

fn own(w: &World, harness: &str) -> bool {
    pill_proto::api::keeps_own_sign_in(harness, &workspace(w).routing, &accounts(w))
}

fn provider(name: &str, wire: pill_proto::api::ApiWire, harnesses: &[&str]) -> Command {
    Command::ApiProviderAdd(ApiProviderAdd {
        name: name.into(),
        preset: pill_proto::api::ApiPreset::Custom,
        label: None,
        base_url: Some("https://router.example".into()),
        wire: Some(wire),
        models: BTreeMap::from([("glm-5.3".to_owned(), String::new())]),
        caps: BTreeMap::new(),
        harnesses: Some(harnesses.iter().map(|h| (*h).to_owned()).collect()),
        verify: false,
        credential: format!("keys/{name}"),
        key: None,
        secret_ref: None,
    })
}

fn harness_with(name: &str, settings: &[(&str, &str)]) -> Command {
    Command::HarnessAdd(HarnessAdd {
        name: name.into(),
        icon: None,
        version: "1".into(),
        from: String::new(),
        settings: settings.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect(),
        available: false,
    })
}

fn thread_with(w: &mut World, model: &str, harness: &str) -> Result<Applied, Rejected> {
    let mut create = new_thread(None, "A thread");
    create.model = Some(model.into());
    create.harness = Some(harness.into());
    w.send(w.member(), Command::ThreadCreate(create))
}

/// A model added by hand, named for no harness and served by no account.
fn hand_model(w: &mut World, name: &str) {
    w.ok(w.member(), Command::ModelAdd(ModelAdd { name: name.into(), names: ModelNames::default(), efforts: Vec::new(), accounts: Vec::new() }));
}

/// An open record on disk, to write into as an earlier hub left it.
fn on_disk(tag: &str) -> (World, std::path::PathBuf) {
    let dir = std::env::temp_dir().join(format!("pill-own-sign-in-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    (World::with(SqliteStore::open(&path).unwrap()), path)
}

fn edit(path: &std::path::Path, table: &str, id: &str, change: impl FnOnce(&mut serde_json::Value)) {
    let raw = rusqlite::Connection::open(path).unwrap();
    let body: String = raw.query_row(&format!("SELECT body FROM {table} WHERE id = ?"), [id], |row| row.get(0)).unwrap();
    let mut value: serde_json::Value = serde_json::from_str(&body).unwrap();
    change(&mut value);
    raw.execute(&format!("UPDATE {table} SET body = ? WHERE id = ?"), [value.to_string(), id.to_owned()]).unwrap();
}

fn hub_starts(w: &mut World) -> Applied {
    w.hub(Command::HubConnectionFound(ConnectionFound { local: "http://127.0.0.1:7420".into(), ..Default::default() })).unwrap()
}

/// Muse Code speaks OpenAI's Responses API to the gateway: an
/// OpenAI-compatible API provider fits it and can be chosen for it, one of
/// another wire never; its own sign-in can always be chosen again, and is
/// what it runs on with nothing chosen: its account at the hub once it
/// holds one, the one its node keeps until then (`keeps_own_sign_in` is
/// false: it is an account harness).
#[test]
fn muse_code_runs_on_an_openai_compatible_provider_or_its_own_sign_in() {
    let mut w = World::new();
    w.harness("muse");
    w.ok(w.member(), provider("Shared", pill_proto::api::ApiWire::OpenaiCompatible, &["opencode"]));
    w.ok(w.member(), provider("Claude-wire", pill_proto::api::ApiWire::Anthropic, &["claude-code"]));
    let fits = |w: &World, name: &str| accounts(w).iter().any(|a| a.name == name && pill_proto::api::provider_fits(a, "Muse Code"));
    assert!(fits(&w, "Shared") && !fits(&w, "Claude-wire"));
    // Nothing chosen, no provider names it: its own sign-in, never a
    // provider that does not name it.
    assert_eq!(effective(&w, "muse"), EffectiveAuth::NotSetUp);
    assert!(ready(&w, "muse") && !own(&w, "muse"));
    // A provider of another wire: refused, saying why.
    let why = invalid(w.refused(w.member(), set_auth("Muse Code", AuthMode::Api, Some("Claude-wire"))));
    assert!(why.contains("does not speak a wire"), "{why}");
    assert!(!workspace(&w).routing.harnesses.keys().any(|h| pill_proto::api::harness_id(h) == "muse"));
    // An OpenAI-compatible one: chosen.
    w.ok(w.member(), set_auth("Muse Code", AuthMode::Api, Some("Shared")));
    assert_eq!(workspace(&w).routing.harnesses["muse"], HarnessAuth { mode: AuthMode::Api, provider: Some("Shared".into()) });
    assert_eq!(effective(&w, "muse"), EffectiveAuth::Api { provider: Some("Shared".into()) });
    assert!(ready(&w, "muse"));
    // Its own sign-in again: kept as its choice, as Codex's is.
    w.ok(w.member(), set_auth("muse", AuthMode::Account, None));
    assert_eq!(workspace(&w).routing.harnesses["muse"], HarnessAuth { mode: AuthMode::Account, provider: None });
    assert_eq!(effective(&w, "muse"), EffectiveAuth::Account { account: None });
    assert!(ready(&w, "muse") && !own(&w, "muse"));
    assert!(matches!(w.ok(w.member(), set_auth("muse", AuthMode::Account, None)).output, Output::Skipped { .. }));
    // An account names no provider; harnesses on API providers alone have no
    // sign-in of their own to go back to.
    assert!(invalid(w.refused(w.member(), set_auth("muse", AuthMode::Account, Some("Shared")))).contains("names no API provider"));
    let why = invalid(w.refused(w.member(), set_auth("pi", AuthMode::Account, None)));
    assert!(why.contains("has no account of its own"), "{why}");
    // OpenCode signs in at the hub: an account harness, whose own sign-in
    // may be chosen as Codex's or Muse Code's is.
    w.ok(w.member(), set_auth("opencode", AuthMode::Account, None));
    assert_eq!(workspace(&w).routing.harnesses["opencode"], HarnessAuth { mode: AuthMode::Account, provider: None });
    assert_eq!(effective(&w, "opencode"), EffectiveAuth::Account { account: None });
    assert!(ready(&w, "opencode") && !own(&w, "opencode"));
    // Nor a harness pill no longer runs.
    for retired in ["gemini-cli", "acp.gemini"] {
        let why = invalid(w.refused(w.member(), set_auth(retired, AuthMode::Account, None)));
        assert!(why.contains("no longer supported"), "{why}");
    }
    // pill-router: refused while it is not connected, as for any harness.
    let why = invalid(w.refused(w.member(), set_auth("muse", AuthMode::PillRouter, None)));
    assert!(why.contains("not connected"), "{why}");
    // A model of its own runs in it.
    hand_model(&mut w, "muse-spark-1.3");
    thread_with(&mut w, "muse-spark-1.3", "muse").expect("Muse Code runs on its own sign-in");
}

/// A harness a member added keeps its own sign-in too: put on an API
/// provider, `account` puts it back on it, whether or not a provider names
/// it among its harnesses (the member's choice then wins over the provider
/// that would serve it). One whose settings never point it at the gateway
/// is never put on an API provider.
#[test]
fn a_harness_a_member_added_goes_back_to_its_own_sign_in() {
    let mut w = World::new();
    w.account("mine");
    w.runs_on("mine");
    assert_eq!(effective(&w, "a harness"), EffectiveAuth::Api { provider: Some("mine".into()) });
    assert!(!own(&w, "a harness"));
    let applied = w.ok(w.member(), set_auth("a harness", AuthMode::Account, None));
    assert_eq!(events_of(&applied.events, EventKind::WorkspaceRoutingSet).len(), 1);
    assert!(!workspace(&w).routing.harnesses.contains_key("a harness"), "nothing names it: no entry is kept");
    assert!(own(&w, "a harness") && ready(&w, "a harness"));
    assert!(matches!(w.ok(w.member(), set_auth("a harness", AuthMode::Account, None)).output, Output::Skipped { .. }));

    // A provider that names a harness would serve it with nothing chosen;
    // the member's choice of its own sign-in is kept over that.
    w.harness("my-harness");
    w.ok(w.member(), provider("Linked", pill_proto::api::ApiWire::Anthropic, &["my-harness"]));
    assert_eq!(effective(&w, "my-harness"), EffectiveAuth::Api { provider: Some("Linked".into()) });
    w.ok(w.member(), set_auth("my-harness", AuthMode::Account, None));
    assert_eq!(workspace(&w).routing.harnesses["my-harness"], HarnessAuth { mode: AuthMode::Account, provider: None });
    assert_eq!(effective(&w, "my-harness"), EffectiveAuth::NotSetUp);
    assert!(own(&w, "my-harness") && ready(&w, "my-harness"));
    // And back on the provider, as the member chooses.
    w.ok(w.member(), set_auth("my-harness", AuthMode::Api, Some("Linked")));
    assert_eq!(effective(&w, "my-harness"), EffectiveAuth::Api { provider: Some("Linked".into()) });

    // Settings that never point it at the gateway: no API provider.
    w.ok(w.member(), harness_with("a script", &[("env.MY_AGENT_MODE", "local")]));
    let why = invalid(w.refused(w.member(), set_auth("a script", AuthMode::Api, Some("mine"))));
    assert!(why.contains("never point it at the gateway"), "{why}");
    w.ok(w.member(), harness_with("a gateway script", &[("env.MODELS_AT", "{address}"), ("env.MODEL_KEY", "{token}")]));
    w.ok(w.member(), set_auth("a gateway script", AuthMode::Api, Some("mine")));
}

/// Removing an API provider, or disconnecting pill-router, leaves Muse
/// Code on API with none chosen, as any harness that reaches the gateway:
/// its turns are refused until the member chooses, never moved onto its own
/// sign-in (or another provider) behind their back.
#[test]
fn removing_a_provider_or_pill_router_leaves_muse_code_needing_a_choice() {
    let mut w = World::new();
    w.harness("muse");
    w.ok(w.member(), provider("Meta", pill_proto::api::ApiWire::OpenaiCompatible, &["muse"]));
    w.ok(w.member(), set_auth("muse", AuthMode::Api, Some("Meta")));
    assert!(ready(&w, "muse"));
    w.ok(w.member(), Command::AccountRemove(OnAccount { account: "Meta".into() }));
    assert_eq!(workspace(&w).routing.harnesses["muse"], HarnessAuth { mode: AuthMode::Api, provider: None }, "left needing a choice");
    assert!(!ready(&w, "muse"));
    w.ok(w.member(), set_auth("Muse Code", AuthMode::Account, None));
    assert!(ready(&w, "muse"));

    // pill-router.
    w.ok(w.member(), Command::PillRouterConnect(PillRouterConnect { url: "http://127.0.0.1:8317".into(), enabled: None, verify: true, has_key: true, key: None, secret_ref: None }));
    w.ok(w.member(), set_auth("muse", AuthMode::PillRouter, None));
    assert_eq!(effective(&w, "muse"), EffectiveAuth::PillRouter);
    let applied = w.ok(w.member(), Command::PillRouterDisconnect(PillRouterDisconnect {}));
    assert_eq!(events_of(&applied.events, EventKind::WorkspaceRoutingSet).len(), 1);
    assert_eq!(workspace(&w).routing.harnesses["muse"], HarnessAuth { mode: AuthMode::Api, provider: None });
    assert!(!ready(&w, "muse") && !own(&w, "muse"));
}

/// Muse Code on an API provider is the member's choice now, not an older
/// hub's leftover: the hub's start leaves it, and the provider naming it,
/// as they are. A second start changes nothing either.
#[test]
fn muse_code_on_an_api_provider_is_kept_when_the_hub_starts() {
    let (mut w, path) = on_disk("keep");
    w.harness("muse");
    w.ok(w.member(), provider("Router", pill_proto::api::ApiWire::OpenaiCompatible, &["opencode"]));
    w.ok(w.member(), set_auth("opencode", AuthMode::Api, Some("Router")));
    hand_model(&mut w, "muse-spark-1.3");
    edit(&path, "r_account", "Router", |account| account["api"]["harnesses"] = serde_json::json!(["opencode", "muse"]));
    w.ok(w.member(), set_auth("muse", AuthMode::Api, Some("Router")));
    let applied = hub_starts(&mut w);
    assert!(events_of(&applied.events, EventKind::WorkspaceRoutingSet).is_empty());
    assert!(!events_of(&applied.events, EventKind::AccountUpdated).iter().any(|e| e.row.id == "Router"));
    let ws = workspace(&w);
    assert_eq!(ws.routing.harnesses["muse"], HarnessAuth { mode: AuthMode::Api, provider: Some("Router".into()) });
    assert_eq!(ws.routing.harnesses["opencode"], HarnessAuth { mode: AuthMode::Api, provider: Some("Router".into()) }, "untouched");
    let router = w.store.find::<Account>("Router").unwrap().unwrap();
    assert_eq!(router.api.unwrap().harnesses, ["opencode", "muse"]);
    assert!(ready(&w, "muse"));
    let again = hub_starts(&mut w);
    assert!(events_of(&again.events, EventKind::WorkspaceRoutingSet).is_empty());
}
