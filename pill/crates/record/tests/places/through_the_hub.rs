//! Every account goes through the hub: no account is held by a node. A
//! command that still asks for one held by a node (`serves: own_turns`) is
//! refused in words, and an account an older record kept as held by a node
//! reads as one the hub routes, like any other.

use crate::common;

use std::collections::BTreeMap;

use common::*;
use pill_record::SqliteStore;
use pill_proto::command::*;
use pill_proto::*;

fn subscription(name: &str, serves: Serves) -> AccountAdd {
    AccountAdd {
        name: name.into(),
        provider: "google".into(),
        kind: AccountKind::SignIn,
        plan: "Pro".into(),
        format: "openai".into(),
        address: "https://cloudcode-pa.googleapis.com".into(),
        credential: String::new(),
        key_in: None,
        models: BTreeMap::new(),
        billed_by_use: false,
        serves,
        key: None,
    }
}

#[test]
fn an_account_is_never_held_by_a_node_and_always_goes_through_the_hub() {
    let mut w = World::new();
    let laptop: NodeId = made(&w.ok(
        w.member(),
        Command::NodePair(NodePair { id: None, name: "My laptop".into(), public_key: format!("sha256:{}", "7a".repeat(32)) }),
    ));
    // Held by a node: refused, and nothing is added.
    let refused = w.refused(w.member(), Command::AccountAdd(subscription("On the laptop", Serves::OwnTurns { node: laptop, harness: "antigravity".into() })));
    assert!(refused.to_string().contains("every account goes through the hub"), "{refused}");
    assert!(w.store.find::<Account>("On the laptop").unwrap().is_none());
    // Left out: through the hub.
    w.ok(w.member(), Command::AccountAdd(subscription("Through the hub", Serves::default())));
    let row = w.store.find::<Account>("Through the hub").unwrap().unwrap();
    assert_eq!(row.serves, Serves::Any);
    assert!(!row.serves.own_turns());
}

#[test]
fn an_account_an_older_record_kept_on_a_node_is_taken_over_and_asks_to_be_signed_in_again() {
    let mut w = World::new();
    w.ok(w.member(), Command::AccountAdd(subscription("my Google AI Pro", Serves::Any)));
    // The row as an older record wrote it: held by a node, with no
    // credential at the hub.
    let mut kept = serde_json::to_value(w.store.find::<Account>("my Google AI Pro").unwrap().unwrap()).unwrap();
    kept["serves"] = serde_json::json!({ "kind": "own_turns", "node": "nod_01JD0000000000000000000000", "harness": "antigravity" });
    let mut read: Account = serde_json::from_value(kept).expect("an older row reads");
    // It reads as it was: never silently as an account the hub can use.
    assert!(read.serves.own_turns());
    assert!(read.retire_node_held());
    assert_eq!(read.serves, Serves::Any);
    assert_eq!(read.state, AccountState::SignIn);
    assert_eq!(read.cause.as_deref(), Some(SIGN_IN_AGAIN_FOR_THE_HUB));
    assert!(!read.retire_node_held(), "once");
    // One with a credential the hub holds is simply the hub's.
    let mut held = read.clone();
    held.serves = Serves::OwnTurns { node: "nod_01JD0000000000000000000000".parse().unwrap(), harness: "antigravity".into() };
    held.credential = "kept-here".into();
    held.state = AccountState::Ok;
    held.cause = None;
    assert!(held.retire_node_held());
    assert_eq!((held.serves, held.state), (Serves::Any, AccountState::Ok));
}

/// When the hub starts, an account an older record kept as held by a node
/// is taken over: it serves any turn through the hub, needs signing in
/// again, and an event says so.
#[test]
fn the_hub_takes_over_node_held_accounts_when_it_starts() {
    let dir = std::env::temp_dir().join(format!("pill-node-held-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let mut w = World::with(SqliteStore::open(&path).unwrap());
    w.ok(w.member(), Command::AccountAdd(subscription("my Google AI Pro", Serves::Any)));
    // As an older record wrote it.
    let raw = rusqlite::Connection::open(&path).unwrap();
    let text: String = raw.query_row("SELECT body FROM r_account WHERE id = ?", ["my Google AI Pro"], |row| row.get(0)).unwrap();
    let mut value: serde_json::Value = serde_json::from_str(&text).unwrap();
    value["serves"] = serde_json::json!({ "kind": "own_turns", "node": "nod_01JD0000000000000000000000", "harness": "antigravity" });
    raw.execute("UPDATE r_account SET body = ? WHERE id = ?", [value.to_string(), "my Google AI Pro".to_owned()]).unwrap();
    drop(raw);
    assert!(w.store.find::<Account>("my Google AI Pro").unwrap().unwrap().serves.own_turns());
    let found = ConnectionFound { host: None, local: String::new(), tailscale: None, tailscale_setup: None, ..Default::default() };
    let started = w.hub(Command::HubConnectionFound(found)).unwrap();
    let row = w.store.find::<Account>("my Google AI Pro").unwrap().unwrap();
    assert_eq!((row.serves.clone(), row.state), (Serves::Any, AccountState::SignIn), "{row:?}");
    assert_eq!(row.cause.as_deref(), Some(SIGN_IN_AGAIN_FOR_THE_HUB));
    assert!(events_of(&started.events, EventKind::AccountUpdated).iter().any(|event| event.row.id == "my Google AI Pro"));
    drop(w);
    let _ = std::fs::remove_dir_all(&dir);
}

/// A legacy Antigravity sign-in (provider `Google` spoken in `acp`) is
/// taken onto the `google-antigravity` provider when the hub starts: its
/// format and address are that provider's, and it asks to be signed in.
#[test]
fn a_legacy_antigravity_sign_in_is_adopted_by_its_provider() {
    let mut w = World::new();
    let mut legacy = subscription("Antigravity", Serves::Any);
    legacy.provider = "Google".into();
    legacy.format = "acp".into();
    legacy.address = "https://antigravity.google".into();
    w.ok(w.member(), Command::AccountAdd(legacy));
    let found = ConnectionFound { host: None, local: String::new(), tailscale: None, tailscale_setup: None, ..Default::default() };
    let started = w.hub(Command::HubConnectionFound(found)).unwrap();
    let row = w.store.find::<Account>("Antigravity").unwrap().unwrap();
    assert_eq!((row.provider.as_str(), row.format.as_str(), row.address.as_str()), (ANTIGRAVITY_PROVIDER, "gemini", ANTIGRAVITY_ADDRESS));
    assert_eq!(row.state, AccountState::SignIn);
    assert!(events_of(&started.events, EventKind::AccountUpdated).iter().any(|event| event.row.id == "Antigravity"));
    // Once: a second start leaves it be.
    let mut again = row.clone();
    assert!(!again.adopt_legacy_antigravity());
    // Not every Google sign-in is Antigravity's.
    assert!(!legacy_antigravity("google", "openai", "https://cloudcode-pa.googleapis.com"));
}

/// Gemini CLI is no longer supported (Google's models run on
/// Antigravity). When the hub starts, what an earlier hub kept of it goes:
/// its `acp.gemini` harness (a role that ran in it picks its harness
/// again; a thread running in it, a fallback in it, the workspace's default
/// and Assistant models, its routing, an API provider's harnesses and
/// dictation's cleanup name it no more) and the sign-ins on its own
/// provider (a wait on one is taken off, saying why). Nothing else is
/// touched, the start goes on, and neither can be added again.
#[test]
fn what_an_earlier_hub_kept_of_gemini_cli_is_dropped_when_the_hub_starts() {
    let dir = std::env::temp_dir().join(format!("pill-gemini-cli-retired-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let mut w = World::with(SqliteStore::open(&path).unwrap());
    let harness = |name: &str| Command::HarnessAdd(HarnessAdd { name: name.into(), icon: None, version: "1.0.0".into(), from: String::new(), settings: BTreeMap::new(), available: false });
    w.ok(w.member(), harness("stand-in"));
    w.ok(w.member(), harness("antigravity"));
    let trip = w.project("Trip");
    let mut role = |name: &str, harness: &str| -> RoleId {
        made(&w.ok(
            w.member(),
            Command::RoleCreate(RoleCreate {
                stuck_if_silent: None,
                id: None,
                scope: Scope::Project { project: trip.clone() },
                name: name.into(),
                model: None,
                harness: Some(harness.into()),
                effort: None,
                fallbacks: Vec::new(),
                picks_up: PicksUp::default(),
                may_decide: Vec::new(),
                may_use: MayUse::default(),
                drafts_outward: false,
                asks_first: None,
                at_once: None,
                compact: Compact::default(),
                text: String::new(),
                auto_dispatch: None,
                reads_only: false,
                target: None,
                context_window: None,
                auto_compact_cold_over: None,
                auto_rotate_over: None,
                prompt_cache_ttl: None,
                speed: None,
                source: None,
            }),
        ))
    };
    let on_gemini = role("Researcher", "stand-in");
    let on_antigravity = role("Builder", "antigravity");
    // On another provider at first: one sign-in a provider; the earlier
    // hub's provider is written below.
    let mut stand_in = subscription("Gemini CLI", Serves::Any);
    stand_in.provider = "codex".into();
    w.ok(w.member(), Command::AccountAdd(stand_in));
    w.ok(w.member(), Command::AccountAdd(subscription("Antigravity", Serves::Any)));
    // A thread, an API provider, dictation's cleanup and an item waiting on
    // the sign-in, each made as today's hub makes them; what names Gemini CLI
    // in them is written below.
    let pinned = w.thread(Some(&trip), "Ask Gemini");
    w.ok(
        w.member(),
        Command::ApiProviderAdd(ApiProviderAdd {
            name: "Router".into(),
            preset: pill_proto::api::ApiPreset::Custom,
            label: None,
            base_url: Some("https://router.example".into()),
            wire: Some(pill_proto::api::ApiWire::Anthropic),
            models: BTreeMap::from([("gemini-2.5-pro".to_owned(), String::new())]),
            caps: BTreeMap::new(),
            harnesses: Some(vec!["opencode".into()]),
            verify: false,
            credential: "keys/Router".into(),
            key: None,
            secret_ref: None,
        }),
    );
    w.ok(
        w.member(),
        Command::DictationSetCleanup(pill_proto::dictation::SetCleanup {
            enabled: Some(false),
            harness: Some("stand-in".into()),
            model: Some("gemini-2.5-pro".into()),
            effort: None,
            prompt: None,
            reset_prompt: false,
            ..Default::default()
        }),
    );
    let notes = w.outcome(&trip, "Notes");
    let (waiting, _) = w.file(w.member(), item_under(&notes, "Summarise the notes"));
    let on_sign_in = WaitOn::Needs { of: Needs::Account { account: "Gemini CLI".into() } };
    w.ok(w.member(), Command::WaitAdd(WaitAdd { retention_sources: Default::default(), waiter: Waiter::Item { item: waiting.clone() }, on: on_sign_in.clone(), why: "needs its sign-in".into(), stuck_after: None }));
    assert!(w.item(&waiting).waits_on.iter().any(|wait| wait.on == on_sign_in));

    // As an earlier hub wrote them: the Gemini CLI harness, a role running
    // in it, and a sign-in on Gemini CLI's own provider.
    let raw = rusqlite::Connection::open(&path).unwrap();
    let body: String = raw.query_row("SELECT body FROM r_harness WHERE id = 'stand-in'", [], |row| row.get(0)).unwrap();
    let mut value: serde_json::Value = serde_json::from_str(&body).unwrap();
    value["name"] = serde_json::json!("acp.gemini");
    raw.execute("UPDATE r_harness SET id = 'acp.gemini', body = ? WHERE id = 'stand-in'", [value.to_string()]).unwrap();
    let body: String = raw.query_row("SELECT body FROM r_role WHERE id = ?", [on_gemini.to_string()], |row| row.get(0)).unwrap();
    let mut value: serde_json::Value = serde_json::from_str(&body).unwrap();
    value["harness"] = serde_json::json!("acp.gemini");
    raw.execute("UPDATE r_role SET body = ? WHERE id = ?", [value.to_string(), on_gemini.to_string()]).unwrap();
    let body: String = raw.query_row("SELECT body FROM r_account WHERE id = 'Gemini CLI'", [], |row| row.get(0)).unwrap();
    let mut value: serde_json::Value = serde_json::from_str(&body).unwrap();
    value["provider"] = serde_json::json!("google-gemini-cli");
    value["format"] = serde_json::json!("gemini");
    raw.execute("UPDATE r_account SET body = ? WHERE id = 'Gemini CLI'", [value.to_string()]).unwrap();
    let edit = |table: &str, id: &str, change: &dyn Fn(&mut serde_json::Value)| {
        let body: String = raw.query_row(&format!("SELECT body FROM {table} WHERE id = ?"), [id], |row| row.get(0)).unwrap();
        let mut value: serde_json::Value = serde_json::from_str(&body).unwrap();
        change(&mut value);
        raw.execute(&format!("UPDATE {table} SET body = ? WHERE id = ?"), [value.to_string(), id.to_owned()]).unwrap();
    };
    // A thread chosen to run in it, running now.
    edit("r_thread", pinned.as_str(), &|thread| {
        thread["harness"] = serde_json::json!("acp.gemini");
        thread["model"] = serde_json::json!("gemini-2.5-pro");
        thread["chosen"] = serde_json::json!(true);
        thread["state"] = serde_json::json!("running");
    });
    // The workspace's default and Assistant models in it, and its routing.
    edit("r_workspace", WORKSPACE_KEY, &|ws| {
        ws["default_model"] = serde_json::json!({ "model": "gemini-2.5-pro", "harness": "acp.gemini" });
        ws["assistant_model"] = serde_json::json!({ "model": "gemini-2.5-pro", "harness": "acp.gemini" });
        ws["routing"]["harnesses"]["acp.gemini"] = serde_json::json!({ "mode": "account" });
        ws["routing"]["harnesses"]["antigravity"] = serde_json::json!({ "mode": "account" });
    });
    // A role's fallback in it, an API provider serving it, dictation's cleanup in it.
    edit("r_role", on_antigravity.as_str(), &|role| role["fallbacks"] = serde_json::json!([{ "model": "gemini-2.5-pro", "harness": "acp.gemini" }]));
    edit("r_account", "Router", &|account| account["api"]["harnesses"] = serde_json::json!(["opencode", "acp.gemini"]));
    edit("r_dictation", pill_proto::dictation::DICTATION_KEY, &|dictation| dictation["cleanup"]["harness"] = serde_json::json!("acp.gemini"));
    drop(raw);
    assert!(w.store.find::<Harness>("acp.gemini").unwrap().is_some(), "the earlier row reads");
    assert_eq!(w.store.find::<Role>(on_gemini.as_str()).unwrap().unwrap().harness.as_deref(), Some("acp.gemini"));

    let found = ConnectionFound { host: None, local: String::new(), tailscale: None, tailscale_setup: None, ..Default::default() };
    let started = w.hub(Command::HubConnectionFound(found.clone())).unwrap();
    assert!(w.store.find::<Harness>("acp.gemini").unwrap().is_none(), "the Gemini CLI harness is gone");
    assert!(w.store.find::<Account>("Gemini CLI").unwrap().is_none(), "its sign-in is gone");
    assert_eq!(w.store.find::<Role>(on_gemini.as_str()).unwrap().unwrap().harness, None, "its role picks its harness again");
    // The rest stays as it was.
    assert!(w.store.find::<Harness>("antigravity").unwrap().is_some());
    assert!(w.store.find::<Account>("Antigravity").unwrap().is_some());
    assert_eq!(w.store.find::<Role>(on_antigravity.as_str()).unwrap().unwrap().harness.as_deref(), Some("antigravity"));
    assert!(events_of(&started.events, EventKind::HarnessRemoved).iter().any(|event| event.row.id == "acp.gemini"));
    assert!(events_of(&started.events, EventKind::AccountRemoved).iter().any(|event| event.row.id == "Gemini CLI"));
    // The thread running in it runs in it no more, and says so.
    let thread = w.store.find::<Thread>(pinned.as_str()).unwrap().unwrap();
    assert_ne!(thread.harness.as_deref(), Some("acp.gemini"));
    assert!(!thread.chosen);
    assert!(events_of(&started.events, EventKind::ThreadModelCleared).iter().any(|event| event.row.id == pinned.as_str() && event.detail["running"] == true));
    // The workspace's models run in whichever harness runs them; its routing names it no more.
    let ws = w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap();
    assert_eq!(ws.default_model.as_ref().map(|m| (m.model.as_str(), m.harness.clone())), Some(("gemini-2.5-pro", None)));
    assert_eq!(ws.assistant_model.as_ref().and_then(|m| m.harness.clone()), None);
    assert!(!ws.routing.harnesses.contains_key("acp.gemini") && ws.routing.harnesses.contains_key("antigravity"), "{:?}", ws.routing);
    // The fallback in it goes; the API provider serves it no more; dictation's cleanup is off.
    assert!(w.store.find::<Role>(on_antigravity.as_str()).unwrap().unwrap().fallbacks.is_empty());
    let router = w.store.find::<Account>("Router").unwrap().unwrap();
    assert_eq!(router.api.unwrap().harnesses, ["opencode"]);
    let dictation = w.store.find::<pill_proto::dictation::Dictation>(pill_proto::dictation::DICTATION_KEY).unwrap().unwrap();
    assert!(dictation.cleanup.harness.is_empty() && !dictation.cleanup.enabled);
    // The item that waited on the sign-in waits no more, and is told why.
    assert!(!w.item(&waiting).waits_on.iter().any(|wait| wait.on == on_sign_in));
    let removed = events_of(&started.events, EventKind::WaitRemoved);
    assert!(removed.iter().any(|event| event.row.id == waiting.as_str() && event.detail["why"].as_str().is_some_and(|why| why.contains("Gemini CLI") && why.contains("Antigravity"))), "{removed:?}");
    // Started again: nothing more to do, and the start goes on.
    let again = w.hub(Command::HubConnectionFound(found)).unwrap();
    assert!(events_of(&again.events, EventKind::HarnessRemoved).is_empty() && events_of(&again.events, EventKind::AccountRemoved).is_empty());

    // Neither is added again.
    let refused = w.refused(w.member(), harness("acp.gemini"));
    assert!(refused.to_string().contains("no longer supported"), "{refused}");
    let mut gemini = subscription("Gemini again", Serves::Any);
    gemini.provider = "google-gemini-cli".into();
    let refused = w.refused(w.member(), Command::AccountAdd(gemini));
    assert!(refused.to_string().contains("no longer supported"), "{refused}");
    drop(w);
    let _ = std::fs::remove_dir_all(&dir);
}

/// A Gemini CLI sign-in that cannot be taken out at the start (a row that
/// waits on it cannot be read) stays, says why on its row, and is tried again
/// at the next start; the start goes on.
#[test]
fn a_gemini_cli_sign_in_that_cannot_be_taken_out_says_why_on_its_row() {
    let dir = std::env::temp_dir().join(format!("pill-gemini-cli-retire-failed-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let mut w = World::with(SqliteStore::open(&path).unwrap());
    let mut stand_in = subscription("Gemini CLI", Serves::Any);
    stand_in.provider = "codex".into();
    w.ok(w.member(), Command::AccountAdd(stand_in));
    let trip = w.project("Trip");
    let notes = w.outcome(&trip, "Notes");
    let (waiting, _) = w.file(w.member(), item_under(&notes, "Summarise the notes"));
    let on_sign_in = WaitOn::Needs { of: Needs::Account { account: "Gemini CLI".into() } };
    w.ok(w.member(), Command::WaitAdd(WaitAdd { retention_sources: Default::default(), waiter: Waiter::Item { item: waiting.clone() }, on: on_sign_in, why: "needs its sign-in".into(), stuck_after: None }));
    let raw = rusqlite::Connection::open(&path).unwrap();
    let body: String = raw.query_row("SELECT body FROM r_account WHERE id = 'Gemini CLI'", [], |row| row.get(0)).unwrap();
    let mut value: serde_json::Value = serde_json::from_str(&body).unwrap();
    value["provider"] = serde_json::json!("google-gemini-cli");
    raw.execute("UPDATE r_account SET body = ? WHERE id = 'Gemini CLI'", [value.to_string()]).unwrap();
    // The item waiting on it no longer reads.
    raw.execute("UPDATE r_item SET body = '{\"broken\": true}' WHERE id = ?", [waiting.to_string()]).unwrap();
    drop(raw);

    let found = ConnectionFound { host: None, local: String::new(), tailscale: None, tailscale_setup: None, ..Default::default() };
    let started = w.hub(Command::HubConnectionFound(found.clone())).unwrap();
    let account = w.store.find::<Account>("Gemini CLI").unwrap().expect("it stays");
    let cause = account.cause.unwrap_or_default();
    assert!(cause.contains("could not be taken out") && cause.contains("next start"), "{cause}");
    let told = events_of(&started.events, EventKind::AccountUpdated);
    assert!(told.iter().any(|event| event.row.id == "Gemini CLI" && event.detail["retire_failed"].is_string()), "{told:?}");
    assert!(events_of(&started.events, EventKind::AccountRemoved).is_empty());
    // Tried again at the next start: the same reason is not said again.
    let again = w.hub(Command::HubConnectionFound(found)).unwrap();
    assert!(w.store.find::<Account>("Gemini CLI").unwrap().is_some());
    assert!(!events_of(&again.events, EventKind::AccountUpdated).iter().any(|event| event.row.id == "Gemini CLI"));
    drop(w);
    let _ = std::fs::remove_dir_all(&dir);
}
