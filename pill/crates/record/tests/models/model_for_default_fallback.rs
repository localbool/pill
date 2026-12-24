//! A thread that names no model, made before the workspace had a default
//! model (or under a role that names none), starts its next turn on the
//! workspace's default model in its harness, rather than with no harness
//! to start in and every turn of its failing. A harness its role or row
//! names is kept: the default applies there only when it runs in that same
//! harness. A thread whose model and harness a member chose is never moved
//! onto the default.
//!
//! Run with `cargo test -p pill-record --test models model_for_default_fallback::`.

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

/// Two harnesses; `everyday` runs in both, `quick` only in `claude`.
fn workspace() -> World {
    let mut w = before_any_model();
    models_come(&mut w);
    w
}

/// [`workspace`] before it has a model: a thread that names nothing is left
/// with none now, and with none alone (with one that runs, it takes the
/// hub's pick as it is made).
fn before_any_model() -> World {
    let mut w = World::new();
    w.harness("claude");
    w.harness("codex");
    w
}

fn models_come(w: &mut World) {
    model(w, "everyday", &["claude", "codex"]);
    model(w, "quick", &["claude"]);
    w.ok(w.member(), account("mine", &["everyday", "quick"]));
}

fn set_default(w: &mut World, model: &str, harness: &str) {
    w.ok(w.member(), Command::WorkspaceSetDefaultModel(SetDefaultModel { model: model.into(), harness: Some(harness.into()), effort: None, speed: None }));
}

fn row(w: &World, id: &ThreadId) -> Thread {
    w.store.find::<Thread>(id.as_str()).unwrap().unwrap()
}

fn runs_on(t: &Thread) -> (Option<&str>, Option<&str>) {
    (t.model.as_deref(), t.harness.as_deref())
}

fn wants(thread: &ThreadId) -> Command {
    Command::HubTurnWanted(TurnWanted {
        thread: thread.clone(),
        person_waiting: false,
        move_up_only_if_queued: false,
    })
}

/// The hub asks for the thread's turn: it starts, and its `turn.started`
/// says what it runs on.
fn starts(w: &mut World, thread: &ThreadId) -> (Option<String>, Option<String>) {
    let applied = w.hub(wants(thread)).unwrap_or_else(|refused| panic!("the turn was refused: {refused:?}"));
    assert_eq!(row(w, thread).state, ThreadState::Running, "{:?}", applied.output);
    let started = events_of(&applied.events, EventKind::TurnStarted);
    let started = started.first().unwrap_or_else(|| panic!("no turn started: {:?}", applied.output));
    (
        started.detail["model"].as_str().map(str::to_owned),
        started.detail["harness"].as_str().map(str::to_owned),
    )
}

/// The bug: a thread made with no model and no harness (before a default
/// was set, or whose role named none) stayed so, and each of its turns
/// failed with no harness named. Once the workspace has a default, its
/// next turn runs on it, and its row says so; the default is not taken
/// for a member's choice.
#[test]
fn a_thread_naming_nothing_starts_on_the_workspaces_default_once_one_is_set() {
    let mut w = before_any_model();
    let home = w.thread(None, "Made before a default");
    let p = w.project("Spring launch");
    let worker = w.role("worker", |_| {});
    let in_role = w.thread_in(&p, &worker, "Under a role naming nothing");
    assert_eq!(runs_on(&row(&w, &home)), (None, None));
    assert_eq!(runs_on(&row(&w, &in_role)), (None, None));

    models_come(&mut w);
    set_default(&mut w, "everyday", "codex");
    for thread in [&home, &in_role] {
        let (model, harness) = starts(&mut w, thread);
        assert_eq!((model.as_deref(), harness.as_deref()), (Some("everyday"), Some("codex")), "{thread}");
        let now = row(&w, thread);
        assert_eq!(runs_on(&now), (Some("everyday"), Some("codex")), "{now:?}");
        assert!(!now.chosen, "the default is not a member's choice: {now:?}");
    }
}

/// With no default its turn starts on the hub's own pick of what runs, its
/// row saying so. While nothing runs there is nothing to fall back on: the
/// turn names neither, and the runner says why it cannot start.
#[test]
fn with_no_default_a_thread_naming_nothing_starts_on_the_hubs_pick_or_names_nothing() {
    let mut w = before_any_model();
    let home = w.thread(None, "No default");
    let other = w.thread(None, "Nothing runs");
    assert_eq!(starts(&mut w, &other), (None, None));
    assert_eq!(runs_on(&row(&w, &other)), (None, None));
    models_come(&mut w);
    assert_eq!(starts(&mut w, &home), (Some("everyday".into()), Some("claude".into())));
    let now = row(&w, &home);
    assert_eq!(runs_on(&now), (Some("everyday"), Some("claude")));
    assert!(!now.chosen, "the hub's pick is not a member's choice: {now:?}");
}

/// A role that names its harness and no model keeps its harness: the
/// default applies only where it runs in that harness.
#[test]
fn a_pinned_harness_takes_the_default_only_in_that_harness() {
    let mut w = workspace();
    let p = w.project("Spring launch");
    let in_claude = w.role("claude worker", |role| role.harness = Some("claude".into()));
    let in_codex = w.role("codex worker", |role| role.harness = Some("codex".into()));
    let elsewhere = w.thread_in(&p, &in_claude, "In claude");
    let same = w.thread_in(&p, &in_codex, "In codex");
    assert_eq!(runs_on(&row(&w, &elsewhere)), (None, Some("claude")));
    assert_eq!(runs_on(&row(&w, &same)), (None, Some("codex")));

    set_default(&mut w, "everyday", "codex");
    assert_eq!(starts(&mut w, &elsewhere), (None, Some("claude".into())), "the role's harness, never the default's");
    assert_eq!(runs_on(&row(&w, &elsewhere)), (None, Some("claude")));
    assert_eq!(starts(&mut w, &same), (Some("everyday".into()), Some("codex".into())));
    assert_eq!(runs_on(&row(&w, &same)), (Some("everyday"), Some("codex")));
}

/// A thread whose harness a member chose, with no model, is left as chosen:
/// the default never overrides a member's choice, even in that harness.
#[test]
fn a_members_choice_is_never_moved_onto_the_default() {
    let mut w = workspace();
    let mut create = new_thread(None, "Chosen");
    create.harness = Some("codex".into());
    let chosen: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(create)));
    let before = row(&w, &chosen);
    assert!(before.chosen, "{before:?}");
    assert_eq!(runs_on(&before), (None, Some("codex")));

    set_default(&mut w, "everyday", "codex");
    assert_eq!(starts(&mut w, &chosen), (None, Some("codex".into())));
    let after = row(&w, &chosen);
    assert_eq!(runs_on(&after), (None, Some("codex")), "{after:?}");
    assert!(after.chosen);
}

/// A role's own model still wins over the default.
#[test]
fn a_roles_own_model_wins_over_the_default() {
    let mut w = workspace();
    let p = w.project("Spring launch");
    let quick = w.role("quick worker", |role| role.model = Some("quick".into()));
    let t = w.thread_in(&p, &quick, "Quick work");
    set_default(&mut w, "everyday", "codex");
    assert_eq!(starts(&mut w, &t), (Some("quick".into()), Some("claude".into())));
}

/// The role is updated to name this model and harness (each left as it is
/// when not given): `role.update` never copies either onto the threads
/// already in it.
fn set_role(w: &mut World, role: &RoleId, model: Option<&str>, harness: Option<&str>) {
    let mut args = serde_json::json!({ "role": role });
    if let Some(model) = model {
        args["model"] = model.into();
    }
    if let Some(harness) = harness {
        args["harness"] = harness.into();
    }
    let update: Command = serde_json::from_value(serde_json::json!({ "name": "role.update", "args": args })).unwrap();
    w.ok(w.member(), update);
}

/// A thread that named nothing, under a role that named nothing, whose
/// role is then given a harness alone; the workspace's models, and its
/// default if given, after the thread was made (`w`: [`before_any_model`]).
fn in_a_role_given_a_harness_later(w: &mut World, harness: &str, default: Option<(&str, &str)>) -> ThreadId {
    let p = w.project("Spring launch");
    let worker = w.role("worker", |_| {});
    let t = w.thread_in(&p, &worker, "Made before its role named a harness");
    assert_eq!(runs_on(&row(w, &t)), (None, None));
    models_come(w);
    if let Some((model, harness)) = default {
        set_default(w, model, harness);
    }
    set_role(w, &worker, None, Some(harness));
    assert_eq!(runs_on(&row(w, &t)), (None, None), "role.update copies nothing onto its threads");
    t
}

/// Review 1 P1-1: a role given a harness alone after its thread was made
/// names that harness for the thread. With no default model, its turn
/// starts in that harness, rather than with none named (and refused, for
/// a role said to name none). Its row says so (Review 2 R2-P1), so a turn
/// the runner sends again, reading the row, finds that harness.
#[test]
fn a_harness_its_role_names_later_is_where_it_starts_with_no_default() {
    let mut w = before_any_model();
    let t = in_a_role_given_a_harness_later(&mut w, "claude", None);
    assert_eq!(starts(&mut w, &t), (None, Some("claude".into())));
    assert_eq!(runs_on(&row(&w, &t)), (None, Some("claude")), "the row keeps the role's harness");
}

/// Review 1 P1-1: with the default in another harness, a thread whose role
/// names a harness stays in its role's, never put on the default's (and
/// kept there by its row).
#[test]
fn a_harness_its_role_names_later_wins_over_a_default_elsewhere() {
    let mut w = before_any_model();
    let t = in_a_role_given_a_harness_later(&mut w, "claude", Some(("everyday", "codex")));
    assert_eq!(starts(&mut w, &t), (None, Some("claude".into())), "the role's harness, not the default's");
    assert_eq!(runs_on(&row(&w, &t)), (None, Some("claude")), "the row keeps the role's harness");
}

/// Review 1 P1-1: with the default in the harness the role names, the
/// thread starts on the default model there.
#[test]
fn a_harness_its_role_names_later_takes_the_default_that_runs_there() {
    let mut w = before_any_model();
    let t = in_a_role_given_a_harness_later(&mut w, "codex", Some(("everyday", "codex")));
    assert_eq!(starts(&mut w, &t), (Some("everyday".into()), Some("codex".into())));
    assert_eq!(runs_on(&row(&w, &t)), (Some("everyday"), Some("codex")));
}

/// Review 1 P1-1: a row that names a model of its own and no harness (its
/// harness removed, as `prune_threads` leaves it) never picks up its
/// role's harness: only a row with no model falls back on the role's.
#[test]
fn a_row_with_a_model_of_its_own_never_picks_up_its_roles_harness() {
    let mut w = workspace();
    w.harness("gemini");
    model(&mut w, "wide", &["claude", "codex", "gemini"]);
    w.ok(w.member(), account("wide", &["wide"]));
    let p = w.project("Spring launch");
    let mut create = new_thread(Some(&p), "On wide, in gemini");
    create.model = Some("wide".into());
    create.harness = Some("gemini".into());
    let t: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(create)));
    w.ok(w.member(), Command::HarnessRemove(OnHarness { harness: "gemini".into() }));
    let before = row(&w, &t);
    assert_eq!(runs_on(&before), (Some("wide"), None), "{before:?}");
    assert!(!before.chosen, "pruned, it is no member's choice: only its own model keeps the role's harness off it: {before:?}");
    let role = before.role.clone().expect("a discussion is in its project's Hive role");
    set_role(&mut w, &role, None, Some("claude"));
    set_default(&mut w, "everyday", "codex");
    assert_eq!(starts(&mut w, &t), (Some("wide".into()), None), "its own model, in no harness of its role's");
    assert_eq!(runs_on(&row(&w, &t)), (Some("wide"), None));
}

fn model_state(w: &mut World, name: &str, state: ModelState) {
    w.hub(Command::HubModelState(ModelStateSet { model: name.into(), state })).expect("the hub records what it found");
}

/// Review 1 M2: a thread that falls back on a default model that is not up
/// waits for it, rather than starting with no harness; with a role
/// fallback that is up, it starts on that fallback.
#[test]
fn a_default_that_is_not_up_is_waited_for_or_a_roles_fallback_runs() {
    let mut w = before_any_model();
    // Both made before any model, so each names nothing of its own.
    let home = w.thread(None, "Waits for the default");
    let p = w.project("Spring launch");
    let with_fallback = w.role("with a fallback", |_| {});
    let t = w.thread_in(&p, &with_fallback, "Runs on its role's fallback");
    assert_eq!(runs_on(&row(&w, &home)), (None, None));
    assert_eq!(runs_on(&row(&w, &t)), (None, None));
    models_come(&mut w);
    let update: Command = serde_json::from_value(serde_json::json!({ "name": "role.update", "args": { "role": with_fallback, "fallbacks": [{ "model": "quick", "harness": "claude" }] } })).unwrap();
    w.ok(w.member(), update);
    set_default(&mut w, "everyday", "codex");
    model_state(&mut w, "everyday", ModelState::Limited { until: None });

    match w.hub(wants(&home)).unwrap().output {
        Output::Queued { waits_for: Capacity::Model { model }, .. } => assert_eq!(model, "everyday"),
        other => panic!("not waiting on the default: {other:?}"),
    }
    assert_ne!(row(&w, &home).state, ThreadState::Running);
    assert_eq!(starts(&mut w, &t), (Some("quick".into()), Some("claude".into())));
}
