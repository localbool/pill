//! A Codex sign-in is a ChatGPT account: its plan decides which of OpenAI's
//! models Codex may run on it, and its backend refuses any other (`The 'x'
//! model is not supported when using Codex with a ChatGPT account`) though
//! an API key or a router serves it. So Codex on its own sign-in is never
//! given a model that sign-in does not serve, whatever names the model has
//! for Codex; and a model the backend refuses to the account a turn ran on
//! is turned off there with why, until a member turns it on or the account
//! is signed in again.

use crate::common;

use common::*;
use pill_proto::api::ApiWire;
use pill_proto::catalog::FoundModel;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::RecordStore as _;
use std::collections::BTreeMap;

const REFUSED: &str = "unexpected status 400 Bad Request: {\"detail\":\"The 'gpt-6.1-terra' model is not supported when using Codex with a ChatGPT account.\"}";

fn world() -> World {
    let mut w = World::new();
    w.place("The machine", 6);
    for harness in ["codex", "opencode"] {
        w.harness(harness);
    }
    w
}

fn codex_sign_in(w: &mut World, models: &[&str]) {
    w.ok(
        w.member(),
        Command::AccountAdd(AccountAdd {
            name: "Codex".into(),
            provider: "codex".into(),
            kind: AccountKind::SignIn,
            plan: "Plus".into(),
            format: "responses".into(),
            address: "https://chatgpt.com/backend-api/codex".into(),
            credential: String::new(),
            key_in: None,
            models: models.iter().map(|m| ((*m).to_owned(), String::new())).collect(),
            billed_by_use: false,
            serves: Serves::Any,
            key: None,
        }),
    );
}

/// The sign-in's subscription lists `models`, as the hub finds them.
fn discovered(w: &mut World, models: &[&str]) {
    discovered_hiding(w, models, &[]);
}

/// The sign-in's subscription lists `models`, and `hidden` as hidden from
/// its pickers.
fn discovered_hiding(w: &mut World, models: &[&str], hidden: &[&str]) {
    w.hub(Command::HubModelsDiscovered(ModelsDiscovered {
        account: "Codex".into(),
        models: models.iter().map(|m| FoundModel { name: (*m).to_owned(), ..FoundModel::default() }).collect(),
        error: None,
        hidden: hidden.iter().map(|h| (*h).to_owned()).collect(),
    }))
    .unwrap();
}

/// A router serving `gpt-6.1-terra` on an API key, linked to OpenCode.
fn router(w: &mut World) {
    w.ok(
        w.member(),
        Command::ApiProviderAdd(ApiProviderAdd {
            name: "pill-router-codex".into(),
            preset: pill_proto::api::ApiPreset::Custom,
            label: None,
            base_url: Some("https://router.example".into()),
            wire: Some(ApiWire::OpenaiCompatible),
            models: BTreeMap::from([("gpt-6.1-terra".to_owned(), String::new())]),
            caps: BTreeMap::new(),
            harnesses: Some(vec!["opencode".into()]),
            verify: false,
            credential: "keys/pill-router-codex".into(),
            key: None,
            secret_ref: None,
        }),
    );
}

/// `gpt-6.1-terra`, named for Codex by a member.
fn named_for_codex(w: &mut World) {
    w.ok(
        w.member(),
        Command::ModelAdd(ModelAdd {
            name: "gpt-6.1-terra".into(),
            names: ModelNames { harnesses: vec![HarnessName { harness: "codex".into(), name: "gpt-6.1-terra".into() }], providers: Vec::new() },
            efforts: Vec::new(),
            accounts: Vec::new(),
        }),
    );
}

fn thread_with(w: &mut World, model: &str, harness: Option<&str>) -> Result<Applied, Rejected> {
    let mut create = new_thread(None, "A thread");
    create.model = Some(model.into());
    create.harness = harness.map(str::to_owned);
    w.send(w.member(), Command::ThreadCreate(create))
}

fn account(w: &World, name: &str) -> Account {
    w.store.find::<Account>(name).unwrap().expect("the account is in the record")
}

fn thread(w: &World, id: &ThreadId) -> Thread {
    w.store.find::<Thread>(id.as_str()).unwrap().unwrap()
}

/// A turn of `id` starts, and fails with `reason`.
fn fails(w: &mut World, id: &ThreadId, reason: &str) {
    let started = w.hub(Command::HubTurnWanted(TurnWanted { thread: id.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap();
    assert_eq!(started.output, Output::Started);
    let turn = thread(w, id).turn.expect("a turn runs");
    w.hub(Command::HubTurnEnd(TurnEnd { thread: id.clone(), turn: Some(turn), how: HowEnded::Failed, reason: Some(reason.into()) })).unwrap();
}

#[test]
fn codex_on_its_chatgpt_sign_in_never_runs_a_model_only_an_api_key_serves() {
    let mut w = world();
    named_for_codex(&mut w);
    router(&mut w);
    codex_sign_in(&mut w, &["gpt-6-sol"]);
    // Before the sign-in has listed what its plan serves, nothing is known
    // against it: the member's name for Codex stands.
    assert!(thread_with(&mut w, "gpt-6.1-terra", Some("codex")).is_ok());
    discovered(&mut w, &["gpt-6-sol"]);
    // Its plan lists `gpt-6-sol` alone: `gpt-6.1-terra`, which only the
    // router serves, is never put in Codex, named for it or not.
    let refused = thread_with(&mut w, "gpt-6.1-terra", Some("codex")).unwrap_err();
    assert!(matches!(refused, Rejected::HarnessNeeded { .. } | Rejected::Invalid { .. }), "{refused:?}");
    assert!(thread_with(&mut w, "gpt-6-sol", Some("codex")).is_ok());
    // A sign-in that serves it under Codex's own name for it serves it.
    discovered(&mut w, &["gpt-6-sol", "gpt-6.1-terra"]);
    assert!(thread_with(&mut w, "gpt-6.1-terra", Some("codex")).is_ok());
}

#[test]
fn a_model_the_chatgpt_backend_refuses_is_off_on_that_sign_in_until_it_signs_in_again() {
    let mut w = world();
    codex_sign_in(&mut w, &["gpt-6-sol", "gpt-6.1-terra"]);
    discovered(&mut w, &["gpt-6-sol", "gpt-6.1-terra"]);
    let terra: ThreadId = made(&thread_with(&mut w, "gpt-6.1-terra", Some("codex")).unwrap());
    let sol: ThreadId = made(&thread_with(&mut w, "gpt-6-sol", Some("codex")).unwrap());

    // Another fault, and a refusal naming another model: nothing changes.
    fails(&mut w, &terra, "503 Service Unavailable");
    fails(&mut w, &sol, &REFUSED.replace("gpt-6.1-terra", "gpt-x"));
    let row = account(&w, "Codex");
    assert!(row.models.contains_key("gpt-6.1-terra") && row.models.contains_key("gpt-6-sol"));
    assert!(row.catalog.models.values().all(|m| m.refused.is_none()));

    // The backend refuses it to this plan: off there, with its words.
    fails(&mut w, &terra, &format!("{REFUSED}\nI was halfway through the review."));
    let row = account(&w, "Codex");
    assert!(!row.models.contains_key("gpt-6.1-terra"), "{:?}", row.models);
    let entry = &row.catalog.models["gpt-6.1-terra"];
    assert!(!entry.enabled);
    assert_eq!(entry.refused.as_deref(), Some(pill_proto::catalog::REFUSED_BY_PLAN), "standard words, never the failure's text");
    assert!(row.models.contains_key("gpt-6-sol"), "the rest of the plan stays");
    // Codex is not given it again.
    assert!(thread_with(&mut w, "gpt-6.1-terra", Some("codex")).is_err());
    assert!(thread_with(&mut w, "gpt-6-sol", Some("codex")).is_ok());
    // Found again in the plan's list: still off, still why.
    discovered(&mut w, &["gpt-6-sol", "gpt-6.1-terra"]);
    assert_eq!(account(&w, "Codex").catalog.models["gpt-6.1-terra"].refused.as_deref(), Some(pill_proto::catalog::REFUSED_BY_PLAN));
    assert!(thread_with(&mut w, "gpt-6.1-terra", Some("codex")).is_err());

    // Signed in again (maybe another plan): it is tried again.
    w.ok(w.member(), Command::AccountSignIn(AccountSignIn { account: "Codex".into(), shape: Some(SignInShape::Paste), helper: None, redirect_port: None }));
    w.ok(w.member(), Command::AccountFinishSignIn(AccountFinishSignIn { account: "Codex".into(), pasted: Some("the code".into()), caught: None, ..Default::default() }));
    w.hub(Command::HubSignInResult(SignInResult { account: "Codex".into(), credential: Some("sign-ins/codex".into()), plan: Some("Pro".into()), failed: None })).unwrap();
    let row = account(&w, "Codex");
    assert!(row.models.contains_key("gpt-6.1-terra"));
    assert!(row.catalog.models["gpt-6.1-terra"].enabled && row.catalog.models["gpt-6.1-terra"].refused.is_none());
    assert!(thread_with(&mut w, "gpt-6.1-terra", Some("codex")).is_ok());
}

#[test]
fn a_member_turning_a_refused_model_on_again_clears_why() {
    let mut w = world();
    codex_sign_in(&mut w, &["gpt-6.1-terra"]);
    discovered(&mut w, &["gpt-6.1-terra"]);
    let terra: ThreadId = made(&thread_with(&mut w, "gpt-6.1-terra", Some("codex")).unwrap());
    fails(&mut w, &terra, REFUSED);
    assert!(account(&w, "Codex").catalog.models["gpt-6.1-terra"].refused.is_some());
    w.ok(
        w.member(),
        Command::AccountSetModel(AccountSetModel { account: "Codex".into(), model: "gpt-6.1-terra".into(), id: None, enabled: Some(true), caps: None, display_name: None }),
    );
    let entry = &account(&w, "Codex").catalog.models["gpt-6.1-terra"];
    assert!(entry.enabled && entry.refused.is_none());
}

#[test]
fn a_refusal_on_an_api_provider_turns_the_model_off_there() {
    // The router behind an API key hands Codex's request to a ChatGPT
    // account: the refusal is the router's to answer for, and the model is
    // off on it, so a harness on it is not given it again.
    let mut w = world();
    router(&mut w);
    w.ok(w.member(), Command::HarnessSetAuth(HarnessSetAuth { harness: "opencode".into(), mode: AuthMode::Api, provider: Some("pill-router-codex".into()) }));
    let terra: ThreadId = made(&thread_with(&mut w, "gpt-6.1-terra", Some("opencode")).unwrap());
    fails(&mut w, &terra, REFUSED);
    let row = account(&w, "pill-router-codex");
    assert!(!row.models.contains_key("gpt-6.1-terra"));
    // In words that fit a key: no plan, nothing to sign in to.
    assert_eq!(row.catalog.models["gpt-6.1-terra"].refused.as_deref(), Some(pill_proto::catalog::REFUSED_BY_PROVIDER));
    assert!(thread_with(&mut w, "gpt-6.1-terra", Some("opencode")).is_err());
}

#[test]
fn a_model_the_plan_hides_from_its_pickers_still_runs_in_codex_on_it() {
    let mut w = world();
    named_for_codex(&mut w);
    router(&mut w);
    codex_sign_in(&mut w, &["gpt-6-sol"]);
    // The plan lists `gpt-6.1-terra` as hidden: never offered, but served.
    discovered_hiding(&mut w, &["gpt-6-sol"], &["gpt-6.1-terra"]);
    let row = account(&w, "Codex");
    assert!(!row.models.contains_key("gpt-6.1-terra"), "never offered in the picker");
    assert_eq!(row.catalog.discovery.as_ref().unwrap().hidden, ["gpt-6.1-terra"]);
    assert!(thread_with(&mut w, "gpt-6.1-terra", Some("codex")).is_ok(), "a model the plan hides is one it serves");
    // A later listing that fails keeps what was hidden.
    w.hub(Command::HubModelsDiscovered(ModelsDiscovered { account: "Codex".into(), models: Vec::new(), error: Some("503".into()), hidden: Vec::new() })).unwrap();
    assert_eq!(account(&w, "Codex").catalog.discovery.as_ref().unwrap().hidden, ["gpt-6.1-terra"]);
    assert!(thread_with(&mut w, "gpt-6.1-terra", Some("codex")).is_ok());
    // Hidden by the plan does not survive the provider refusing it.
    let terra: ThreadId = made(&thread_with(&mut w, "gpt-6.1-terra", Some("codex")).unwrap());
    w.ok(w.member(), Command::AccountSetModel(AccountSetModel { account: "Codex".into(), model: "gpt-6.1-terra".into(), id: None, enabled: Some(true), caps: None, display_name: None }));
    fails(&mut w, &terra, REFUSED);
    assert!(thread_with(&mut w, "gpt-6.1-terra", Some("codex")).is_err(), "refused there: off");
}

#[test]
fn a_model_no_other_account_serves_runs_as_the_members_name_for_codex_says() {
    let mut w = world();
    named_for_codex(&mut w);
    codex_sign_in(&mut w, &["gpt-6-sol"]);
    discovered(&mut w, &["gpt-6-sol"]);
    // Listed without it, but no account serves it: nothing says the plan does not.
    assert!(thread_with(&mut w, "gpt-6.1-terra", Some("codex")).is_ok());
}

#[test]
fn what_an_agent_wrote_after_a_headline_never_turns_a_model_off() {
    let mut w = world();
    codex_sign_in(&mut w, &["gpt-6.1-terra"]);
    discovered(&mut w, &["gpt-6.1-terra"]);
    let terra: ThreadId = made(&thread_with(&mut w, "gpt-6.1-terra", Some("codex")).unwrap());
    for reason in [
        "Codex stopped: the model returned an error. The 'gpt-6.1-terra' model is not supported when using Codex with a ChatGPT account.",
        "Codex stopped: the model returned an error.\nThe 'gpt-6.1-terra' model is not supported when using Codex with a ChatGPT account.",
        "Codex stopped: the model returned an error. It said model_not_in_accessible_catalog, so I stopped",
    ] {
        fails(&mut w, &terra, reason);
        let entry = &account(&w, "Codex").catalog.models["gpt-6.1-terra"];
        assert!(entry.enabled && entry.refused.is_none(), "{reason}");
    }
}

#[test]
fn a_sign_in_of_another_provider_never_learns_a_codex_refusal() {
    let mut w = world();
    w.harness("claude-code");
    w.ok(
        w.member(),
        Command::AccountAdd(AccountAdd {
            name: "Claude".into(),
            provider: "claude".into(),
            kind: AccountKind::SignIn,
            plan: "Max".into(),
            format: "messages".into(),
            address: "https://models.example".into(),
            credential: String::new(),
            key_in: None,
            models: BTreeMap::from([("claude-opus-5-5".to_owned(), String::new())]),
            billed_by_use: false,
            serves: Serves::Any,
            key: None,
        }),
    );
    let opus: ThreadId = made(&thread_with(&mut w, "claude-opus-5-5", Some("claude-code")).unwrap());
    fails(&mut w, &opus, &REFUSED.replace("gpt-6.1-terra", "claude-opus-5-5"));
    let entry = &account(&w, "Claude").catalog;
    assert!(account(&w, "Claude").models.contains_key("claude-opus-5-5"));
    assert!(entry.models.values().all(|m| m.refused.is_none()));
}

/// The sign-in's models set to `models`, as Settings' list does.
fn models_set(w: &mut World, models: &[&str]) {
    w.ok(
        w.member(),
        Command::AccountUpdate(AccountUpdate {
            account: "Codex".into(),
            plan: None,
            format: None,
            address: None,
            credential: None,
            models: Some(models.iter().map(|m| ((*m).to_owned(), String::new())).collect()),
            billed_by_use: None,
        }),
    );
}

#[test]
fn a_refused_model_named_again_in_the_accounts_models_is_tried_again() {
    let mut w = world();
    codex_sign_in(&mut w, &["gpt-6-sol", "gpt-6.1-terra"]);
    discovered(&mut w, &["gpt-6-sol", "gpt-6.1-terra"]);
    let terra: ThreadId = made(&thread_with(&mut w, "gpt-6.1-terra", Some("codex")).unwrap());
    fails(&mut w, &terra, REFUSED);
    assert!(thread_with(&mut w, "gpt-6.1-terra", Some("codex")).is_err());
    // Its models set without it: still off, still why. (A model Codex does
    // not list is never named here by hand: its sign-in lists its own.)
    models_set(&mut w, &["gpt-6-sol"]);
    let entry = &account(&w, "Codex").catalog.models["gpt-6.1-terra"];
    assert!(!entry.enabled && entry.refused.as_deref() == Some(pill_proto::catalog::REFUSED_BY_PLAN), "{entry:?}");
    assert!(thread_with(&mut w, "gpt-6.1-terra", Some("codex")).is_err());
    // Named again: on, why gone, and Codex on the sign-in is given it again.
    models_set(&mut w, &["gpt-6-sol", "gpt-6.1-terra"]);
    let row = account(&w, "Codex");
    let entry = &row.catalog.models["gpt-6.1-terra"];
    assert!(entry.enabled && entry.refused.is_none(), "{entry:?}");
    assert!(row.models.contains_key("gpt-6.1-terra"));
    assert!(thread_with(&mut w, "gpt-6.1-terra", Some("codex")).is_ok(), "on in Settings is on for Codex");
}

#[test]
fn a_hidden_model_the_backend_refuses_is_learned_off_without_being_offered() {
    let mut w = world();
    named_for_codex(&mut w);
    router(&mut w);
    codex_sign_in(&mut w, &["gpt-6-sol"]);
    discovered_hiding(&mut w, &["gpt-6-sol"], &["gpt-6.1-terra"]);
    let terra: ThreadId = made(&thread_with(&mut w, "gpt-6.1-terra", Some("codex")).unwrap());
    // The backend refuses the hidden slug: learned off, with why, never offered.
    fails(&mut w, &terra, REFUSED);
    let row = account(&w, "Codex");
    assert!(!row.models.contains_key("gpt-6.1-terra"), "never offered in the picker");
    let entry = &row.catalog.models["gpt-6.1-terra"];
    assert_eq!((entry.enabled, entry.source, entry.refused.as_deref()), (false, pill_proto::catalog::ModelSource::Custom, Some(pill_proto::catalog::REFUSED_BY_PLAN)));
    assert!(thread_with(&mut w, "gpt-6.1-terra", Some("codex")).is_err(), "Codex is not given it again");
    // A later listing (hidden models left out of it) keeps the refusal.
    discovered_hiding(&mut w, &["gpt-6-sol"], &["gpt-6.1-terra"]);
    assert!(account(&w, "Codex").catalog.models["gpt-6.1-terra"].refused.is_some());
    assert!(thread_with(&mut w, "gpt-6.1-terra", Some("codex")).is_err());
    // Signed in again: hidden and served again, still never offered.
    w.ok(w.member(), Command::AccountSignIn(AccountSignIn { account: "Codex".into(), shape: Some(SignInShape::Paste), helper: None, redirect_port: None }));
    w.ok(w.member(), Command::AccountFinishSignIn(AccountFinishSignIn { account: "Codex".into(), pasted: Some("the code".into()), caught: None, ..Default::default() }));
    w.hub(Command::HubSignInResult(SignInResult { account: "Codex".into(), credential: Some("sign-ins/codex".into()), plan: Some("Pro".into()), failed: None })).unwrap();
    let row = account(&w, "Codex");
    assert!(!row.catalog.models.contains_key("gpt-6.1-terra") && !row.models.contains_key("gpt-6.1-terra"));
    assert!(thread_with(&mut w, "gpt-6.1-terra", Some("codex")).is_ok());
}

#[test]
fn a_refusal_of_a_slug_the_plan_never_hid_bloats_nothing() {
    let mut w = world();
    codex_sign_in(&mut w, &["gpt-6-sol", "gpt-6.1-terra"]);
    discovered_hiding(&mut w, &["gpt-6-sol", "gpt-6.1-terra"], &["gpt-6-hidden"]);
    let terra: ThreadId = made(&thread_with(&mut w, "gpt-6.1-terra", Some("codex")).unwrap());
    let started = w.hub(Command::HubTurnWanted(TurnWanted { thread: terra.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap();
    assert_eq!(started.output, Output::Started);
    let turn = thread(&w, &terra).turn.expect("a turn runs");
    // A member turns it off while the turn runs: the account no longer
    // serves it, and the plan never hid it.
    models_set(&mut w, &["gpt-6-sol"]);
    w.hub(Command::HubTurnEnd(TurnEnd { thread: terra, turn: Some(turn), how: HowEnded::Failed, reason: Some(REFUSED.into()) })).unwrap();
    let row = account(&w, "Codex");
    assert_eq!(row.catalog.models.len(), 2, "{:?}", row.catalog.models.keys().collect::<Vec<_>>());
    assert!(row.catalog.models.values().all(|m| m.refused.is_none()), "off for the member's choice, never the provider's");
}

/// Signed in to the Codex sign-in again.
fn sign_in_again(w: &mut World) {
    w.ok(w.member(), Command::AccountSignIn(AccountSignIn { account: "Codex".into(), shape: Some(SignInShape::Paste), helper: None, redirect_port: None }));
    w.ok(w.member(), Command::AccountFinishSignIn(AccountFinishSignIn { account: "Codex".into(), pasted: Some("the code".into()), caught: None, ..Default::default() }));
    w.hub(Command::HubSignInResult(SignInResult { account: "Codex".into(), credential: Some("sign-ins/codex".into()), plan: Some("Pro".into()), failed: None })).unwrap();
}

/// The workspace's pill-router, routing `gpt-6.1-terra`, with `on_it` on it.
fn pill_router_routing_terra(w: &mut World, on_it: &[&str]) {
    w.ok(w.member(), Command::PillRouterConnect(PillRouterConnect { url: "http://127.0.0.1:8317".into(), enabled: None, verify: true, has_key: false, key: None, secret_ref: None }));
    for harness in on_it {
        w.ok(w.member(), Command::HarnessSetAuth(HarnessSetAuth { harness: (*harness).into(), mode: AuthMode::PillRouter, provider: None }));
    }
    terra_looked(w, true, true);
}

/// A look at pill-router routing `gpt-6.1-terra`: answering as it should
/// (`ok`) or not, and able to serve it now (`available`) or not. One that
/// does not answer as it should keeps what it last routed.
fn terra_looked(w: &mut World, ok: bool, available: bool) {
    w.hub(Command::HubPillRouterSynced(HubPillRouterSynced {
        url: None,
        has_key: None,
        status: PillRouterStatus { ok, capabilities_endpoint: true, cause: (!ok).then(|| "connection refused".into()), ..Default::default() },
        models: vec![PillRouterModel {
            id: "gpt-6.1-terra".into(),
            aliases: Vec::new(),
            wires: vec![PillRouterWire::OpenaiResponses, PillRouterWire::OpenaiChat],
            harnesses: Vec::new(),
            available,
            http_tools_supported: true,
            enabled: true,
            efforts: Vec::new(),
            speeds: Vec::new(),
            default_speed: None,
            input: None,
            tier_kinds: Vec::new(),
        }],
    }))
    .unwrap();
}

fn terra(w: &World) -> Model {
    w.store.find::<Model>("gpt-6.1-terra").unwrap().expect("the model is in the record")
}

/// Whether any of the gateway's pill-router views lists `gpt-6.1-terra`.
fn terra_shown(w: &World) -> bool {
    w.store.accounts().unwrap().iter().any(|v| pill_proto::api::pill_router_view_name(&v.name) && v.models.contains_key("gpt-6.1-terra"))
}

/// A turn of `id` starts (never queued waiting on its model), and completes.
fn runs(w: &mut World, id: &ThreadId) {
    let started = w.hub(Command::HubTurnWanted(TurnWanted { thread: id.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap();
    assert_eq!(started.output, Output::Started, "{:?}", thread(w, id));
    let turn = thread(w, id).turn.expect("a turn runs");
    w.hub(Command::HubTurnEnd(TurnEnd { thread: id.clone(), turn: Some(turn), how: HowEnded::Completed, reason: None })).unwrap();
}

#[test]
fn a_hidden_model_refused_to_codex_still_runs_in_opencode_on_pill_router() {
    let mut w = world();
    codex_sign_in(&mut w, &["gpt-6-sol"]);
    discovered_hiding(&mut w, &["gpt-6-sol"], &["gpt-6.1-terra"]);
    pill_router_routing_terra(&mut w, &["opencode"]);
    assert!(thread_with(&mut w, "gpt-6.1-terra", Some("opencode")).is_ok());
    let terra: ThreadId = made(&thread_with(&mut w, "gpt-6.1-terra", Some("codex")).unwrap());
    fails(&mut w, &terra, REFUSED);
    assert!(account(&w, "Codex").catalog.models["gpt-6.1-terra"].refused.is_some(), "learned on the sign-in");
    // The refusal is the sign-in's alone: OpenCode on pill-router runs it as before.
    assert!(thread_with(&mut w, "gpt-6.1-terra", Some("opencode")).is_ok(), "never switched off for the workspace");
    assert!(thread_with(&mut w, "gpt-6.1-terra", None).is_ok(), "the one harness left runs it");
    // Codex on the sign-in is not given it again, and is never offered as the way to run it.
    match thread_with(&mut w, "gpt-6.1-terra", Some("codex")) {
        Err(Rejected::HarnessNeeded { harnesses, .. }) => assert!(!harnesses.iter().any(|h| h == "codex"), "{harnesses:?}"),
        other => panic!("Codex is refused it: {other:?}"),
    }
}

#[test]
fn a_listed_model_refused_to_codex_still_runs_in_opencode_on_pill_router() {
    let mut w = world();
    codex_sign_in(&mut w, &["gpt-6-sol", "gpt-6.1-terra"]);
    discovered(&mut w, &["gpt-6-sol", "gpt-6.1-terra"]);
    pill_router_routing_terra(&mut w, &["opencode"]);
    let row = terra(&w);
    assert!(row.state == ModelState::Up && !row.from_pill_router && row.accounts == ["Codex"], "{row:?}");
    let opencode_before: ThreadId = made(&thread_with(&mut w, "gpt-6.1-terra", Some("opencode")).unwrap());
    runs(&mut w, &opencode_before);
    let refused: ThreadId = made(&thread_with(&mut w, "gpt-6.1-terra", Some("codex")).unwrap());
    fails(&mut w, &refused, REFUSED);
    let codex = account(&w, "Codex");
    assert!(!codex.models.contains_key("gpt-6.1-terra") && codex.catalog.models["gpt-6.1-terra"].refused.is_some());
    // The refusal is the sign-in's alone: the row stays up for the workspace,
    // and OpenCode on pill-router runs it, on a thread it ran before and on a new one.
    let row = terra(&w);
    assert!(row.state == ModelState::Up && row.accounts.is_empty() && !row.from_pill_router && !row.member_off, "{row:?}");
    assert!(terra_shown(&w));
    runs(&mut w, &opencode_before);
    let opencode_after: ThreadId = made(&thread_with(&mut w, "gpt-6.1-terra", Some("opencode")).expect("never switched off for the workspace"));
    runs(&mut w, &opencode_after);
    assert!(thread_with(&mut w, "gpt-6.1-terra", Some("codex")).is_err());
    // A member's own switch off still switches it off everywhere an account knows it.
    w.ok(
        w.member(),
        Command::AccountSetModel(AccountSetModel { account: "Codex".into(), model: "gpt-6.1-terra".into(), id: None, enabled: Some(false), caps: None, display_name: None }),
    );
    assert!(thread_with(&mut w, "gpt-6.1-terra", Some("opencode")).is_err(), "off by a member");
}

/// B130 P2-A: Codex refuses a listed model while pill-router, which carries
/// it to OpenCode, says it cannot serve it this minute (`available: false`)
/// or is out for a while (`status.ok` false). The row stays up, in the
/// gateway's pill-router views, and OpenCode's turns on it start: those
/// only hold back a row that is off from coming up. One already off (no
/// harness was on pill-router when Codex refused it) stays off and hidden
/// until pill-router answers as it should and can serve it.
#[test]
fn a_listed_model_refused_to_codex_stays_up_when_pill_router_is_temporarily_unavailable() {
    for (ok, available) in [(true, false), (false, true)] {
        let case = format!("ok: {ok}, available: {available}");
        let mut w = world();
        codex_sign_in(&mut w, &["gpt-6-sol", "gpt-6.1-terra"]);
        discovered(&mut w, &["gpt-6-sol", "gpt-6.1-terra"]);
        pill_router_routing_terra(&mut w, &["opencode"]);
        let opencode_before: ThreadId = made(&thread_with(&mut w, "gpt-6.1-terra", Some("opencode")).unwrap());
        terra_looked(&mut w, ok, available);
        let pr = w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().pill_router.unwrap();
        assert_eq!((pr.status.as_ref().unwrap().ok, pr.models["gpt-6.1-terra"].available), (ok, available), "{case}");
        let refused: ThreadId = made(&thread_with(&mut w, "gpt-6.1-terra", Some("codex")).unwrap());
        fails(&mut w, &refused, REFUSED);
        assert!(account(&w, "Codex").catalog.models["gpt-6.1-terra"].refused.is_some(), "{case}");
        let row = terra(&w);
        assert!(row.state == ModelState::Up && row.accounts.is_empty() && !row.member_off, "{case}: {row:?}");
        assert!(terra_shown(&w), "{case}: an up row stays in pill-router's views");
        runs(&mut w, &opencode_before);
        let opencode_after: ThreadId = made(&thread_with(&mut w, "gpt-6.1-terra", Some("opencode")).unwrap());
        runs(&mut w, &opencode_after);
    }

    // Contrast: refused while no harness is on pill-router, so nothing carries it: off.
    let mut w = world();
    codex_sign_in(&mut w, &["gpt-6-sol", "gpt-6.1-terra"]);
    discovered(&mut w, &["gpt-6-sol", "gpt-6.1-terra"]);
    pill_router_routing_terra(&mut w, &[]);
    terra_looked(&mut w, true, false);
    let refused: ThreadId = made(&thread_with(&mut w, "gpt-6.1-terra", Some("codex")).unwrap());
    fails(&mut w, &refused, REFUSED);
    assert_eq!(terra(&w).state, ModelState::Off);
    // OpenCode put on pill-router while it cannot serve it, then while it is out: still off, hidden.
    w.ok(w.member(), Command::HarnessSetAuth(HarnessSetAuth { harness: "opencode".into(), mode: AuthMode::PillRouter, provider: None }));
    assert_eq!(terra(&w).state, ModelState::Off, "available: false never brings an off row up");
    assert!(!terra_shown(&w));
    // Able to serve it but not answering as it should: still off, hidden. (Off at pill-router while it says it can
    // serve it, so that look keeps `available` and lifts nothing; then out; then on again.)
    let set_terra = |w: &mut World, enabled: bool| w.ok(w.member(), Command::PillRouterSetModel(PillRouterSetModel { model: "gpt-6.1-terra".into(), enabled }));
    set_terra(&mut w, false);
    terra_looked(&mut w, true, true);
    assert_eq!(terra(&w).state, ModelState::Off, "the member's off at pill-router stands");
    terra_looked(&mut w, false, true);
    set_terra(&mut w, true);
    let pr = w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().pill_router.unwrap();
    assert!(!pr.status.as_ref().unwrap().ok && pr.models["gpt-6.1-terra"].available && pr.models["gpt-6.1-terra"].enabled, "{pr:?}");
    assert_eq!(terra(&w).state, ModelState::Off, "status not ok never brings an off row up");
    assert!(!terra_shown(&w));
    // Answering as it should and able to serve it: up, shown, and OpenCode runs it.
    terra_looked(&mut w, true, true);
    let row = terra(&w);
    assert!(row.state == ModelState::Up && row.accounts.is_empty(), "{row:?}");
    assert!(terra_shown(&w));
    let opencode: ThreadId = made(&thread_with(&mut w, "gpt-6.1-terra", Some("opencode")).unwrap());
    runs(&mut w, &opencode);
}

#[test]
fn a_model_refused_to_codex_alone_never_names_codex_as_the_harness_to_add() {
    let mut w = World::new();
    w.place("The machine", 6);
    w.harness("codex");
    codex_sign_in(&mut w, &["gpt-6-sol"]);
    discovered_hiding(&mut w, &["gpt-6-sol"], &["gpt-6.1-terra"]);
    pill_router_routing_terra(&mut w, &[]);
    let terra: ThreadId = made(&thread_with(&mut w, "gpt-6.1-terra", Some("codex")).unwrap());
    fails(&mut w, &terra, REFUSED);
    match thread_with(&mut w, "gpt-6.1-terra", Some("codex")) {
        Err(Rejected::HarnessNeeded { harnesses, .. }) => assert!(!harnesses.iter().any(|h| h == "codex"), "{harnesses:?}"),
        other => panic!("Codex is refused it: {other:?}"),
    }
}

#[test]
fn a_learned_hidden_refusal_is_dropped_on_sign_in_though_the_plan_no_longer_hides_it() {
    let mut w = world();
    named_for_codex(&mut w);
    router(&mut w);
    codex_sign_in(&mut w, &["gpt-6-sol"]);
    discovered_hiding(&mut w, &["gpt-6-sol"], &["gpt-6.1-terra"]);
    let terra: ThreadId = made(&thread_with(&mut w, "gpt-6.1-terra", Some("codex")).unwrap());
    fails(&mut w, &terra, REFUSED);
    assert!(account(&w, "Codex").catalog.models["gpt-6.1-terra"].learned_hidden);
    // A later listing neither lists nor hides it: still kept off, still only learned.
    discovered_hiding(&mut w, &["gpt-6-sol"], &[]);
    let entry = &account(&w, "Codex").catalog.models["gpt-6.1-terra"];
    assert!(!entry.enabled && entry.learned_hidden && entry.refused.is_some(), "{entry:?}");
    // Signed in again: dropped, never turned on in the pickers.
    sign_in_again(&mut w);
    let row = account(&w, "Codex");
    assert!(!row.catalog.models.contains_key("gpt-6.1-terra"), "{:?}", row.catalog.models.keys().collect::<Vec<_>>());
    assert!(!row.models.contains_key("gpt-6.1-terra"));
}

#[test]
fn a_hidden_model_a_member_added_and_the_backend_refused_is_theirs_on_sign_in() {
    let mut w = world();
    codex_sign_in(&mut w, &["gpt-6-sol"]);
    discovered_hiding(&mut w, &["gpt-6-sol"], &["gpt-6.1-terra"]);
    w.ok(
        w.member(),
        Command::AccountSetModel(AccountSetModel {
            account: "Codex".into(),
            model: "gpt-6.1-terra".into(),
            id: None,
            enabled: Some(true),
            caps: None,
            display_name: Some("Terra by hand".into()),
        }),
    );
    assert!(account(&w, "Codex").models.contains_key("gpt-6.1-terra"));
    let terra: ThreadId = made(&thread_with(&mut w, "gpt-6.1-terra", Some("codex")).unwrap());
    fails(&mut w, &terra, REFUSED);
    let entry = &account(&w, "Codex").catalog.models["gpt-6.1-terra"];
    assert!(!entry.enabled && entry.refused.is_some() && !entry.learned_hidden, "{entry:?}");
    // Signed in again: kept, on again, as the member named it.
    sign_in_again(&mut w);
    let row = account(&w, "Codex");
    let entry = &row.catalog.models["gpt-6.1-terra"];
    assert_eq!((entry.enabled, entry.refused.as_deref(), entry.display_name.as_deref()), (true, None, Some("Terra by hand")));
    assert!(row.models.contains_key("gpt-6.1-terra"));
}

#[test]
fn a_learned_hidden_refusal_a_member_turns_on_is_theirs_from_then() {
    let mut w = world();
    named_for_codex(&mut w);
    router(&mut w);
    codex_sign_in(&mut w, &["gpt-6-sol"]);
    discovered_hiding(&mut w, &["gpt-6-sol"], &["gpt-6.1-terra"]);
    let terra: ThreadId = made(&thread_with(&mut w, "gpt-6.1-terra", Some("codex")).unwrap());
    fails(&mut w, &terra, REFUSED);
    w.ok(
        w.member(),
        Command::AccountSetModel(AccountSetModel { account: "Codex".into(), model: "gpt-6.1-terra".into(), id: None, enabled: Some(true), caps: None, display_name: None }),
    );
    let entry = &account(&w, "Codex").catalog.models["gpt-6.1-terra"];
    assert!(entry.enabled && entry.refused.is_none() && !entry.learned_hidden, "{entry:?}");
    sign_in_again(&mut w);
    assert!(account(&w, "Codex").catalog.models["gpt-6.1-terra"].enabled, "kept on a sign-in again");
}

#[test]
fn a_refusal_quoting_codexs_own_hidden_name_for_a_model_is_learned_under_it() {
    let mut w = world();
    w.ok(
        w.member(),
        Command::ModelAdd(ModelAdd {
            name: "gpt-6.1-terra".into(),
            names: ModelNames { harnesses: vec![HarnessName { harness: "codex".into(), name: "codex-terra".into() }], providers: Vec::new() },
            efforts: Vec::new(),
            accounts: Vec::new(),
        }),
    );
    router(&mut w);
    codex_sign_in(&mut w, &["gpt-6-sol"]);
    // The plan hides both the model's own name and Codex's name for it.
    discovered_hiding(&mut w, &["gpt-6-sol"], &["gpt-6.1-terra", "codex-terra"]);
    let terra: ThreadId = made(&thread_with(&mut w, "gpt-6.1-terra", Some("codex")).unwrap());
    fails(&mut w, &terra, &REFUSED.replace("gpt-6.1-terra", "codex-terra"));
    let entry = &account(&w, "Codex").catalog.models["gpt-6.1-terra"];
    assert_eq!((entry.id.as_str(), entry.enabled, entry.learned_hidden), ("codex-terra", false, true), "{entry:?}");
    assert!(thread_with(&mut w, "gpt-6.1-terra", Some("codex")).is_err());
}

/// One kept only for its refusal is not a member's, and counts as none of
/// those named by hand: made theirs, it does, so not past as many as there
/// may be.
#[test]
fn a_learned_hidden_refusal_is_not_made_a_members_past_as_many_as_there_may_be() {
    let mut w = world();
    named_for_codex(&mut w);
    router(&mut w);
    codex_sign_in(&mut w, &["gpt-6-sol"]);
    discovered_hiding(&mut w, &["gpt-6-sol"], &["gpt-6.1-terra"]);
    let terra: ThreadId = made(&thread_with(&mut w, "gpt-6.1-terra", Some("codex")).unwrap());
    fails(&mut w, &terra, REFUSED);
    // Its models cannot be listed now, so they are named by hand: as many as there may be.
    w.hub(Command::HubModelsDiscovered(ModelsDiscovered { account: "Codex".into(), models: Vec::new(), error: Some("no answer".into()), hidden: Vec::new() })).unwrap();
    let by_hand: Vec<String> = (0..pill_proto::catalog::CATALOG_MOST).map(|n| format!("by-hand-{n:03}")).collect();
    models_set(&mut w, &by_hand.iter().map(String::as_str).chain(["gpt-6-sol"]).collect::<Vec<_>>());
    let was = account(&w, "Codex").catalog;
    assert_eq!((was.custom_count(), was.models["gpt-6.1-terra"].learned_hidden), (pill_proto::catalog::CATALOG_MOST, true));
    let turn_on = Command::AccountSetModel(AccountSetModel { account: "Codex".into(), model: "gpt-6.1-terra".into(), id: None, enabled: Some(true), caps: None, display_name: None });
    assert_eq!(w.refused(w.member(), turn_on.clone()), Rejected::Invalid { reason: "an account has at most 400 custom models".into() });
    assert_eq!(account(&w, "Codex").catalog, was);
    // One fewer: it is the member's from then.
    w.ok(w.member(), Command::AccountRemoveModel(AccountRemoveModel { account: "Codex".into(), model: "by-hand-000".into() }));
    w.ok(w.member(), turn_on);
    let entry = &account(&w, "Codex").catalog.models["gpt-6.1-terra"];
    assert!(entry.enabled && !entry.learned_hidden, "{entry:?}");
}

/// Codex signed in with `hidden` each kept only for its refusal, and
/// `by_hand` models named by hand beside them.
fn learned_beside(w: &mut World, hidden: &[&str], by_hand: usize) {
    for model in hidden {
        w.ok(
            w.member(),
            Command::ModelAdd(ModelAdd {
                name: (*model).into(),
                names: ModelNames { harnesses: vec![HarnessName { harness: "codex".into(), name: (*model).into() }], providers: Vec::new() },
                efforts: Vec::new(),
                accounts: Vec::new(),
            }),
        );
    }
    router(w);
    // Each served by the router too, so a turn on it starts.
    for model in hidden {
        w.send(w.member(), Command::ApiProviderSetModel(ApiProviderSetModel { name: "pill-router-codex".into(), model: (*model).into(), id: String::new(), caps: None })).unwrap();
    }
    codex_sign_in(w, &["gpt-6-sol"]);
    discovered_hiding(w, &["gpt-6-sol"], hidden);
    for model in hidden {
        let on_it: ThreadId = made(&thread_with(w, model, Some("codex")).unwrap());
        fails(w, &on_it, &REFUSED.replace("gpt-6.1-terra", model));
    }
    // Its models cannot be listed now, so they are named by hand.
    w.hub(Command::HubModelsDiscovered(ModelsDiscovered { account: "Codex".into(), models: Vec::new(), error: Some("no answer".into()), hidden: Vec::new() })).unwrap();
    let names: Vec<String> = (0..by_hand).map(|n| format!("by-hand-{n:03}")).collect();
    models_set(w, &names.iter().map(String::as_str).chain(["gpt-6-sol"]).collect::<Vec<_>>());
    let catalog = account(w, "Codex").catalog;
    assert_eq!(catalog.custom_count(), by_hand);
    assert!(hidden.iter().all(|model| catalog.models[*model].learned_hidden));
}

fn remove_by_hand(w: &mut World, n: usize) {
    w.ok(w.member(), Command::AccountRemoveModel(AccountRemoveModel { account: "Codex".into(), model: format!("by-hand-{n:03}") }));
}

/// [`a_learned_hidden_refusal_is_not_made_a_members_past_as_many_as_there_may_be`],
/// by the model's own row naming the account.
#[test]
fn a_model_given_the_account_never_makes_its_refusal_a_members_past_as_many_as_there_may_be() {
    use pill_proto::catalog::CATALOG_MOST;
    let mut w = world();
    learned_beside(&mut w, &["gpt-6.1-terra"], CATALOG_MOST);
    let served_by = |w: &mut World, accounts: &[&str]| {
        w.ok(w.member(), Command::ModelUpdate(ModelUpdate { model: "gpt-6.1-terra".into(), names: None, efforts: None, accounts: Some(accounts.iter().map(|a| (*a).to_owned()).collect()) }));
    };
    let was = account(&w, "Codex").catalog;
    served_by(&mut w, &["pill-router-codex", "Codex"]);
    let now = account(&w, "Codex").catalog;
    assert_eq!((now.custom_count(), now.models["gpt-6.1-terra"].learned_hidden), (CATALOG_MOST, true));
    assert_eq!(now, was);
    // One fewer: it is the member's from then.
    served_by(&mut w, &["pill-router-codex"]);
    remove_by_hand(&mut w, 0);
    served_by(&mut w, &["pill-router-codex", "Codex"]);
    let now = account(&w, "Codex").catalog;
    let entry = &now.models["gpt-6.1-terra"];
    assert!(entry.enabled && entry.refused.is_none() && !entry.learned_hidden, "{entry:?}");
    assert_eq!(now.custom_count(), CATALOG_MOST);
}

/// The same, by a harness turning it on for itself: refused, and nothing
/// of what was asked is kept, however many of them there was room for.
#[test]
fn a_harness_never_makes_refusals_a_members_past_as_many_as_there_may_be() {
    use pill_proto::catalog::CATALOG_MOST;
    let mut w = world();
    let both = ["gpt-6.1-luna", "gpt-6.1-terra"];
    learned_beside(&mut w, &both, CATALOG_MOST);
    let turn_on = |models: &[&str]| Command::HarnessSetModels(HarnessSetModels { harness: "codex".into(), source: None, models: models.iter().map(|m| ((*m).to_owned(), Some(true))).collect() });
    let kept = |w: &World| (w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().routing.harness_models, account(w, "Codex").catalog, account(w, "Codex").models);
    let too_many = Rejected::Invalid { reason: "an account has at most 400 custom models".into() };
    let was = kept(&w);
    assert!(was.0.is_empty());
    assert_eq!(w.refused(w.member(), turn_on(&["gpt-6.1-terra"])), too_many);
    assert_eq!(kept(&w), was);
    // Room for one of the two: neither.
    remove_by_hand(&mut w, 0);
    let was = kept(&w);
    assert_eq!(was.1.custom_count(), CATALOG_MOST - 1);
    assert_eq!(w.refused(w.member(), turn_on(&both)), too_many);
    assert_eq!(kept(&w), was);
    // Room for both.
    remove_by_hand(&mut w, 1);
    w.ok(w.member(), turn_on(&both));
    let (chosen, catalog, _) = kept(&w);
    assert!(both.iter().all(|m| chosen["codex"]["account"][*m] && !catalog.models[*m].learned_hidden && catalog.models[*m].refused.is_none()), "{chosen:?}");
    assert_eq!(catalog.custom_count(), CATALOG_MOST);
}

/// The same, by the account's own list of models: one more named by hand,
/// or a refusal made the member's, is refused, and nothing of it is kept.
#[test]
fn an_accounts_models_never_name_more_by_hand_than_there_may_be() {
    use pill_proto::catalog::CATALOG_MOST;
    let mut w = world();
    learned_beside(&mut w, &["gpt-6.1-terra"], CATALOG_MOST);
    let too_many = Rejected::Invalid { reason: "an account has at most 400 custom models".into() };
    let update = |models: BTreeMap<String, String>| {
        Command::AccountUpdate(AccountUpdate { account: "Codex".into(), plan: Some("Pro".into()), format: None, address: None, credential: None, models: Some(models), billed_by_use: None })
    };
    let was = account(&w, "Codex");
    assert!(was.catalog.models["gpt-6.1-terra"].refused.is_some());
    for one_more in ["gpt-6.1-terra", "one-more"] {
        let mut models = was.models.clone();
        models.insert(one_more.into(), String::new());
        assert_eq!(w.refused(w.member(), update(models)), too_many, "{one_more}");
        assert_eq!(account(&w, "Codex"), was, "{one_more}: the plan asked with it is not kept either");
        assert!(w.store.find::<Model>("one-more").unwrap().is_none());
    }
    // In place of one that was on: there is room.
    let mut models = was.models.clone();
    models.remove("by-hand-000");
    models.insert("gpt-6.1-terra".into(), String::new());
    w.ok(w.member(), update(models));
    let now = account(&w, "Codex");
    let entry = &now.catalog.models["gpt-6.1-terra"];
    assert!(entry.enabled && entry.refused.is_none() && !entry.learned_hidden, "{entry:?}");
    assert!(now.models.contains_key("gpt-6.1-terra") && !now.catalog.models.contains_key("by-hand-000"));
    assert_eq!((now.catalog.custom_count(), now.plan.as_str()), (CATALOG_MOST, "Pro"));
}

/// At the bound, a model's own row can still give the account one its
/// catalog has no room for. The account's list, read back and sent again,
/// is no more than it serves; one it does not serve is still refused.
#[test]
fn an_accounts_own_list_is_taken_back_at_the_bound() {
    use pill_proto::catalog::CATALOG_MOST;
    let mut w = world();
    learned_beside(&mut w, &["gpt-6.1-terra"], CATALOG_MOST);
    w.ok(w.member(), Command::ModelAdd(ModelAdd { name: "extra".into(), names: ModelNames::default(), efforts: Vec::new(), accounts: Vec::new() }));
    for (model, accounts) in [("extra", vec!["Codex".to_owned()]), ("gpt-6.1-terra", vec!["pill-router-codex".into(), "Codex".into()])] {
        w.ok(w.member(), Command::ModelUpdate(ModelUpdate { model: model.into(), names: None, efforts: None, accounts: Some(accounts) }));
    }
    let was = account(&w, "Codex");
    assert!(was.models.contains_key("extra") && !was.catalog.models.contains_key("extra"));
    assert!(was.models.contains_key("gpt-6.1-terra") && was.catalog.models["gpt-6.1-terra"].learned_hidden);
    assert_eq!(was.catalog.custom_count(), CATALOG_MOST);
    let update = |models: &BTreeMap<String, String>| {
        Command::AccountUpdate(AccountUpdate { account: "Codex".into(), plan: None, format: None, address: None, credential: None, models: Some(models.clone()), billed_by_use: None })
    };

    let same = w.send(w.member(), update(&was.models)).unwrap();
    assert!(matches!(same.output, Output::Skipped { .. }), "{:?}", same.output);
    assert_eq!(account(&w, "Codex"), was);

    let mut one_more = was.models.clone();
    one_more.insert("one-more".into(), String::new());
    assert_eq!(w.refused(w.member(), update(&one_more)), Rejected::Invalid { reason: "an account has at most 400 custom models".into() });
    assert_eq!(account(&w, "Codex"), was);

    // One its provider lists taken off, which leaves no more room by hand.
    let mut fewer = was.models.clone();
    assert!(fewer.remove("gpt-6-sol").is_some());
    let done = w.send(w.member(), update(&fewer)).unwrap();
    assert!(matches!(done.output, Output::Done), "{:?}", done.output);
    let now = account(&w, "Codex");
    // The one still refused is served no more, as after any change to an
    // account: it is off, and no harness wants it.
    fewer.remove("gpt-6.1-terra");
    assert_eq!(now.models, fewer);
    assert!(!now.catalog.models["gpt-6-sol"].enabled && !now.catalog.models.contains_key("extra"));
    assert!(now.catalog.models["gpt-6.1-terra"].learned_hidden);
    assert_eq!(now.catalog.custom_count(), CATALOG_MOST);
}
