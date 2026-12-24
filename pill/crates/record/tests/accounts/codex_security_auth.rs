//! Codex Security's auth in the record (the owner's anti-ban rule, Layer 1):
//! an API provider that may be Antigravity's, Google's or Gemini's is never
//! chosen for it, by any of the rule's tells, in plain words the app shows
//! as they are; Codex on the same provider is chosen as ever; and
//! pill-router, which the hub now ships it on, is chosen for it.

use crate::common;

use std::collections::BTreeMap;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::SqliteStore;

/// What the record says when a blocked provider is chosen for Codex
/// Security: plain words, no code spans and no error code.
const REFUSED: &str = "Codex Security cannot use Antigravity, Google or Gemini providers. Choose an OpenAI provider or pill-router for it.";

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

fn provider(name: &str, base_url: &str) -> Command {
    Command::ApiProviderAdd(ApiProviderAdd {
        name: name.into(),
        preset: pill_proto::api::ApiPreset::Custom,
        label: None,
        base_url: Some(base_url.into()),
        wire: Some(pill_proto::api::ApiWire::OpenaiCompatible),
        models: BTreeMap::from([("gpt-6-sol".to_owned(), String::new())]),
        caps: BTreeMap::new(),
        harnesses: Some(vec!["codex".to_owned(), "codex-security".to_owned()]),
        verify: false,
        credential: format!("keys/{name}"),
        key: None,
        secret_ref: None,
    })
}

/// An open record on disk, whose rows a test may write as a grant broker
/// or an earlier hub left them.
fn on_disk(tag: &str) -> (World, std::path::PathBuf) {
    let dir = std::env::temp_dir().join(format!("pill-codex-security-auth-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    (World::with(SqliteStore::open(&path).unwrap()), path)
}

fn edit(path: &std::path::Path, id: &str, change: impl FnOnce(&mut serde_json::Value)) {
    let raw = rusqlite::Connection::open(path).unwrap();
    let body: String = raw.query_row("SELECT body FROM r_account WHERE id = ?", [id], |row| row.get(0)).unwrap();
    let mut value: serde_json::Value = serde_json::from_str(&body).unwrap();
    change(&mut value);
    raw.execute("UPDATE r_account SET body = ? WHERE id = ?", [value.to_string(), id.to_owned()]).unwrap();
}

/// Each tell of the anti-ban rule (a Google host, a Gemini provider, an
/// Antigravity name, a lease from the grant broker) refuses the provider
/// for Codex Security, in the same plain words and with nothing chosen;
/// Codex on the very same provider is chosen as ever, and so is an
/// OpenAI-compatible provider with none of the tells.
#[test]
fn a_blocked_provider_is_never_chosen_for_codex_security_and_codex_keeps_it() {
    let (mut w, path) = on_disk("tells");
    w.harness("codex");
    w.harness("codex-security");
    w.ok(w.member(), provider("Plain", "https://router.example"));
    w.ok(w.member(), provider("Google host", "https://generativelanguage.googleapis.com/v1beta/openai"));
    w.ok(w.member(), provider("Gemini provider", "https://models.example"));
    edit(&path, "Gemini provider", |account| account["provider"] = serde_json::json!("gemini"));
    w.ok(w.member(), provider("My Antigravity", "https://agy.example"));
    w.ok(w.member(), provider("Leased", "https://leased.example"));
    edit(&path, "Leased", |account| account["leased"] = serde_json::json!(true));

    for blocked in ["Google host", "Gemini provider", "My Antigravity", "Leased"] {
        for harness in ["codex-security", "Codex Security", "codex_security"] {
            let why = invalid(w.refused(w.member(), set_auth(harness, AuthMode::Api, Some(blocked))));
            assert_eq!(why, REFUSED, "{harness} on {blocked}");
            assert!(!why.contains('`') && !why.starts_with("AntigravityModelBlocked"), "plain words: {why}");
        }
        assert!(!workspace(&w).routing.harnesses.keys().any(|h| pill_proto::api::is_codex_security(h)), "nothing chosen for it: {blocked}");
        // Codex is not held to the rule: the same provider is chosen.
        w.ok(w.member(), set_auth("codex", AuthMode::Api, Some(blocked)));
        assert_eq!(workspace(&w).routing.harnesses["codex"], HarnessAuth { mode: AuthMode::Api, provider: Some(blocked.into()) });
    }
    w.ok(w.member(), set_auth("codex-security", AuthMode::Api, Some("Plain")));
    assert_eq!(workspace(&w).routing.harnesses["codex-security"], HarnessAuth { mode: AuthMode::Api, provider: Some("Plain".into()) });
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

/// pill-router ships Codex Security now (the hub's `PILL_ROUTER_SHIPPED`,
/// the app's `PILL_ROUTER_HARNESSES`): once it is connected, it is chosen
/// for it; before, it is refused as for any harness.
#[test]
fn codex_security_is_chosen_on_a_connected_pill_router() {
    let mut w = World::new();
    w.harness("codex-security");
    let why = invalid(w.refused(w.member(), set_auth("codex-security", AuthMode::PillRouter, None)));
    assert!(why.contains("not connected"), "{why}");
    w.ok(w.member(), Command::PillRouterConnect(PillRouterConnect { url: "http://127.0.0.1:8317".into(), enabled: None, verify: true, has_key: false, key: None, secret_ref: None }));
    w.ok(w.member(), set_auth("codex-security", AuthMode::PillRouter, None));
    assert_eq!(workspace(&w).routing.harnesses["codex-security"], HarnessAuth { mode: AuthMode::PillRouter, provider: None });
    assert_eq!(pill_proto::api::harness_auth("codex-security", &workspace(&w).routing, &w.store.all::<Account>().unwrap()), EffectiveAuth::PillRouter);
}
