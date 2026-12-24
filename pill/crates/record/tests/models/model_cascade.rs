//! A model goes when nothing that supplied it is left: removing the last
//! harness that runs it, or the last account that serves it, takes it out
//! of the record, and nothing is left naming it (a role, a fallback, the
//! workspace's default). A model another harness or account still
//! supports stays.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

fn model(w: &mut World, name: &str, harnesses: &[&str]) {
    w.ok(
        w.member(),
        Command::ModelAdd(ModelAdd {
            name: name.into(),
            names: ModelNames {
                harnesses: harnesses.iter().map(|h| HarnessName { harness: (*h).into(), name: format!("{name}-in-{h}") }).collect(),
                providers: Vec::new(),
            },
            efforts: Vec::new(),
            accounts: Vec::new(),
        }),
    );
}

fn account(name: &str, models: &[&str]) -> Command {
    Command::AccountAdd(AccountAdd {
        name: name.into(),
        provider: "a provider".into(),
        kind: AccountKind::Key,
        plan: String::new(),
        format: "messages".into(),
        address: "https://models.example".into(),
        credential: format!("key:{name}"),
        key_in: None,
        models: models.iter().map(|m| ((*m).to_owned(), String::new())).collect(),
        billed_by_use: false,
        serves: Serves::Any,
        key: None,
    })
}

fn has(w: &World, model: &str) -> bool {
    w.store.find::<Model>(model).unwrap().is_some()
}

#[test]
fn removing_a_harness_or_an_account_takes_the_models_only_it_supplied() {
    let mut w = World::new();
    w.harness("harness-a");
    w.harness("harness-b");
    model(&mut w, "both", &["harness-a", "harness-b"]);
    model(&mut w, "only-a", &["harness-a"]);
    w.ok(w.member(), account("first", &["both", "only-a"]));
    w.ok(w.member(), account("second", &["both"]));
    // Added: each is there, up.
    assert!(has(&w, "both") && has(&w, "only-a"));
    assert_eq!(w.store.find::<Model>("only-a").unwrap().unwrap().state, ModelState::Up);
    w.ok(w.member(), Command::WorkspaceSetDefaultModel(SetDefaultModel { model: "only-a".into(), harness: Some("harness-a".into()), effort: None, speed: None }));
    let fallback = w.role("checks", |role| {
        role.model = Some("both".into());
        role.harness = Some("harness-b".into());
        role.fallbacks = vec![Fallback { model: "only-a".into(), harness: Some("harness-a".into()), effort: None, speed: None }];
    });

    // Harness A goes: the model only it ran goes, the one B runs too stays
    // with B's name alone, and nothing names the gone one.
    w.ok(w.member(), Command::HarnessRemove(OnHarness { harness: "harness-a".into() }));
    assert!(!has(&w, "only-a"), "a model no harness left runs is removed");
    let both = w.store.find::<Model>("both").unwrap().unwrap();
    assert_eq!(both.harnesses(), vec!["harness-b".to_owned()]);
    let role = w.store.find::<Role>(fallback.as_str()).unwrap().unwrap();
    assert!(role.fallbacks.is_empty(), "{:?}", role.fallbacks);
    assert_eq!(role.model.as_deref(), Some("both"));
    let workspace = w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap();
    assert_eq!(workspace.default_model, None, "the default no longer names a gone model");
    assert!(!w.store.find::<Account>("first").unwrap().unwrap().models.contains_key("only-a"));

    // One account goes: the model the other serves too stays.
    w.ok(w.member(), Command::AccountRemove(OnAccount { account: "second".into() }));
    assert!(has(&w, "both"));
    assert_eq!(w.store.find::<Model>("both").unwrap().unwrap().accounts, vec!["first".to_owned()]);
    // The last account goes: no provider is left for it, and it goes, and
    // the role that ran on it names no model.
    w.ok(w.member(), Command::AccountRemove(OnAccount { account: "first".into() }));
    assert!(!has(&w, "both"));
    assert_eq!(w.store.find::<Role>(fallback.as_str()).unwrap().unwrap().model, None);

    // A model added with no account is not taken by anything removed.
    model(&mut w, "added-alone", &["harness-b"]);
    w.ok(w.member(), account("third", &[]));
    w.ok(w.member(), Command::AccountRemove(OnAccount { account: "third".into() }));
    assert!(has(&w, "added-alone"));
}

/// A Home thread that names no model runs on the workspace's default model
/// and its harness, once one is set; one that names a model keeps it.
#[test]
fn a_home_thread_that_names_no_model_runs_on_the_workspaces_default() {
    let mut w = World::new();
    w.harness("harness-a");
    w.harness("harness-b");
    model(&mut w, "everyday", &["harness-a", "harness-b"]);
    model(&mut w, "other", &["harness-a"]);
    w.ok(w.member(), account("mine", &["everyday", "other"]));
    // No default yet: the hub's own pick of what runs, as every new work
    // that names none gets, never a thread with nothing to run on.
    let before = w.thread(None, "Before a default");
    let row = w.store.find::<Thread>(before.as_str()).unwrap().unwrap();
    assert_eq!((row.model.as_deref(), row.harness.as_deref(), row.chosen), (Some("everyday"), Some("harness-a"), false), "{row:?}");
    w.ok(w.member(), Command::WorkspaceSetDefaultModel(SetDefaultModel { model: "everyday".into(), harness: Some("harness-b".into()), effort: None, speed: None }));
    let home = w.thread(None, "Plan my week");
    let row = w.store.find::<Thread>(home.as_str()).unwrap().unwrap();
    assert_eq!(row.model.as_deref(), Some("everyday"), "{row:?}");
    assert_eq!(row.harness.as_deref(), Some("harness-b"), "{row:?}");
    // Named, it keeps its own.
    let mut named = new_thread(None, "Named");
    named.model = Some("other".into());
    let named: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(named)));
    assert_eq!(w.store.find::<Thread>(named.as_str()).unwrap().unwrap().model.as_deref(), Some("other"));
    // With no harness left, nothing runs: a new thread has none.
    w.ok(w.member(), Command::HarnessRemove(OnHarness { harness: "harness-b".into() }));
    w.ok(w.member(), Command::HarnessRemove(OnHarness { harness: "harness-a".into() }));
    let after = w.thread(None, "After");
    assert_eq!(w.store.find::<Thread>(after.as_str()).unwrap().unwrap().model, None);
}

/// A project role that names its harness and no model keeps that harness:
/// the workspace's default model, run in another harness, is not put on
/// its threads.
#[test]
fn a_roles_own_harness_is_kept_when_the_default_model_runs_elsewhere() {
    let mut w = World::new();
    w.harness("claude");
    w.harness("codex");
    model(&mut w, "everyday", &["claude"]);
    w.ok(w.member(), account("mine", &["everyday"]));
    w.ok(w.member(), Command::WorkspaceSetDefaultModel(SetDefaultModel { model: "everyday".into(), harness: Some("claude".into()), effort: None, speed: None }));
    let p = w.project("Shop");
    let coder = w.role("coder", |role| {
        role.scope = Scope::Project { project: p.clone() };
        role.harness = Some("codex".into());
    });
    let mut create = new_thread(Some(&p), "Write the cart");
    create.role = Some(coder);
    create.origin = Some(ThreadOrigin::Member { member: w.member().member().cloned().unwrap() });
    let thread: ThreadId = made(&w.hub(Command::ThreadCreate(create)).unwrap());
    let row = w.store.find::<Thread>(thread.as_str()).unwrap().unwrap();
    assert_eq!(row.harness.as_deref(), Some("codex"), "{row:?}");
    assert_eq!(row.model, None, "{row:?}");
    // A role in the default's own harness does run on the default.
    let writer = w.role("writer", |role| {
        role.scope = Scope::Project { project: p.clone() };
        role.harness = Some("claude".into());
    });
    let mut create = new_thread(Some(&p), "Write the copy");
    create.role = Some(writer);
    create.origin = Some(ThreadOrigin::Member { member: w.member().member().cloned().unwrap() });
    let thread: ThreadId = made(&w.hub(Command::ThreadCreate(create)).unwrap());
    let row = w.store.find::<Thread>(thread.as_str()).unwrap().unwrap();
    assert_eq!((row.model.as_deref(), row.harness.as_deref()), (Some("everyday"), Some("claude")), "{row:?}");
}

/// What else names a gone model or harness is cleared, and says so:
/// dictation's cleanup, and threads, with an event each. The decision
/// model, asked through a decisions provider of its own, stays even when a
/// hub model has the same name.
#[test]
fn dictation_threads_and_the_decision_model_on_removal() {
    let mut w = World::new();
    w.harness("claude");
    w.harness("codex");
    model(&mut w, "tidy", &["claude"]);
    model(&mut w, "keeps", &["codex"]);
    w.ok(w.member(), account("mine", &["tidy", "keeps"]));
    let decisions: Command = serde_json::from_value(serde_json::json!({ "name": "provider.add", "args": { "kind": "decisions", "name": "deciders", "base_url": "https://decide.example", "key_ref": "decide-key" } })).unwrap();
    w.ok(w.member(), decisions);
    w.ok(w.member(), Command::WorkspaceSetDecisionModel(SetDecisionModel { model: "tidy".into(), provider: "deciders".into() }));
    w.ok(w.member(), Command::DictationSetCleanup(pill_proto::dictation::SetCleanup { enabled: Some(true), harness: Some("claude".into()), model: Some("tidy".into()), effort: Some("high".into()), prompt: None, reset_prompt: false, ..Default::default() }));
    assert_eq!(w.store.find::<Dictation>(DICTATION_KEY).unwrap().unwrap().cleanup.effort.as_deref(), Some("high"));
    let mut on_tidy = new_thread(None, "Tidy");
    on_tidy.model = Some("tidy".into());
    let on_tidy: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(on_tidy)));
    let mut in_claude = new_thread(None, "In Claude");
    in_claude.harness = Some("claude".into());
    let in_claude: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(in_claude)));

    let removed = w.ok(w.member(), Command::HarnessRemove(OnHarness { harness: "claude".into() }));
    assert!(!has(&w, "tidy") && has(&w, "keeps"));
    let dictation = w.store.find::<Dictation>(DICTATION_KEY).unwrap().unwrap();
    assert!(!dictation.cleanup.enabled && dictation.cleanup.model.is_empty() && dictation.cleanup.harness.is_empty(), "{:?}", dictation.cleanup);
    // Its effort was its model's: gone with it, and the event says so.
    assert_eq!(dictation.cleanup.effort, None, "{:?}", dictation.cleanup);
    let said = events_of(&removed.events, EventKind::DictationCleanupSet);
    assert!(!said.is_empty());
    assert!(said.iter().all(|event| event.detail.get("effort") == Some(&serde_json::Value::Null)), "{said:?}");
    let row = w.store.find::<Thread>(on_tidy.as_str()).unwrap().unwrap();
    assert_eq!(row.model, None);
    let row = w.store.find::<Thread>(in_claude.as_str()).unwrap().unwrap();
    assert_eq!(row.harness, None);
    let cleared: Vec<String> = events_of(&removed.events, EventKind::ThreadModelCleared).iter().map(|event| event.row.id.clone()).collect();
    assert!(cleared.contains(&on_tidy.to_string()) && cleared.contains(&in_claude.to_string()), "{cleared:?}");
    let workspace = w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap();
    assert_eq!(workspace.decision_model.map(|m| (m.model, m.provider)), Some(("tidy".to_owned(), "deciders".to_owned())), "the decision model is the decisions provider's");
}
