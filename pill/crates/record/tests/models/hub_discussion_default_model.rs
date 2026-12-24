//! A thread the hub opens with a project's Hive (a check-in, a wiki review,
//! a memory switch's discussion) runs on what `thread.create` would have
//! given it: its role's model and harness where the role names them, else
//! the workspace's default model in its harness. A Hive role that names
//! neither, in a workspace with a default, never opens a thread with no
//! harness to start in.
//!
//! Run with `cargo test -p pill-record --test models hub_discussion_default_model::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::CHECK_IN;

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

/// Two harnesses; `everyday` runs in both, `deep` only in `codex`, `quick`
/// only in `claude`.
fn workspace() -> World {
    let mut w = World::new();
    w.harness("claude");
    w.harness("codex");
    model(&mut w, "everyday", &["claude", "codex"]);
    model(&mut w, "deep", &["codex"]);
    model(&mut w, "quick", &["claude"]);
    w.ok(w.member(), account("mine", &["everyday", "deep", "quick"]));
    w
}

fn set_default(w: &mut World, model: &str, harness: &str) {
    w.ok(w.member(), Command::WorkspaceSetDefaultModel(SetDefaultModel { model: model.into(), harness: Some(harness.into()), effort: None, speed: None }));
}

/// The project's Hive role is set to name this model and harness (each
/// left as it is when not given).
fn set_hive(w: &mut World, project: &ProjectId, model: Option<&str>, harness: Option<&str>) {
    let hive = w.project_role(project, ProjectRole::Hive);
    let mut args = serde_json::json!({ "role": hive });
    if let Some(model) = model {
        args["model"] = model.into();
    }
    if let Some(harness) = harness {
        args["harness"] = harness.into();
    }
    let update: Command = serde_json::from_value(serde_json::json!({ "name": "role.update", "args": args })).unwrap();
    w.ok(w.member(), update);
}

fn hive_role(w: &World, project: &ProjectId) -> Role {
    let id = w.project_role(project, ProjectRole::Hive);
    w.store.find::<Role>(id.as_str()).unwrap().unwrap()
}

fn thread_row(w: &World, id: &ThreadId) -> Thread {
    w.store.find::<Thread>(id.as_str()).unwrap().unwrap()
}

fn runs_on(t: &Thread) -> (Option<&str>, Option<&str>) {
    (t.model.as_deref(), t.harness.as_deref())
}

/// A wiki review the member starts opens a discussion with Hive.
fn wiki_review(w: &mut World, project: &ProjectId) -> Thread {
    let started = w.ok(w.member(), Command::WikiReviewStart(WikiReviewStart { project: Some(project.clone()), note: None }));
    match started.output {
        Output::WikiReview { thread, started: true } => thread_row(w, &thread),
        other => panic!("no review opened: {other:?}"),
    }
}

/// Switching memory off with no discussion open opens one to ask in.
fn memory_discussion(w: &mut World, project: &ProjectId) -> Thread {
    let set = Command::ProjectSetMemory(ProjectSetMemory { project: project.clone(), on: false, from_start: false });
    let applied = w.ok(w.member(), set);
    let ask = match &applied.output {
        Output::Raised { ask } => (**ask).clone(),
        other => panic!("no ask raised: {other:?}"),
    };
    let thread = thread_row(w, ask.thread.as_ref().expect("the ask is in a thread"));
    assert!(matches!(&thread.origin, ThreadOrigin::Hub { .. }), "{:?}", thread.origin);
    thread
}

/// A project with open work is checked in with after ten minutes: the
/// hidden check-in thread the hub opened.
fn check_in(w: &mut World, project: &ProjectId) -> Thread {
    let outcome = w.outcome(project, "The press kit");
    let workhorse = w.project_role(project, ProjectRole::Workhorse);
    let hive = w.hive(project);
    let mut file = item_under(&outcome, "Draft the release notes");
    file.holder = Some(Holder::Agent { role: Some(workhorse) });
    w.file(World::agent(&hive), file);
    w.pass(10 * MINUTE);
    w.tick();
    let mut opened: Vec<Thread> = w
        .store
        .all::<Thread>()
        .unwrap()
        .into_iter()
        .filter(|t| t.project.as_ref() == Some(project) && matches!(&t.origin, ThreadOrigin::Hub { why, hidden: true, .. } if why == CHECK_IN))
        .collect();
    assert_eq!(opened.len(), 1, "one check-in is opened");
    opened.pop().unwrap()
}

/// The bug: a Hive role that names neither model nor harness, in a
/// workspace with a default model, opened hub threads with no harness, and
/// every turn of theirs failed. Each kind the hub opens now runs on the
/// default, as a thread the member makes does.
#[test]
fn hub_threads_of_a_hive_role_naming_nothing_run_on_the_workspaces_default() {
    let mut w = workspace();
    set_default(&mut w, "everyday", "codex");
    let p = w.project("Spring launch");
    let role = hive_role(&w, &p);
    assert_eq!((role.model.as_deref(), role.harness.as_deref()), (None, None), "a new project's Hive names neither");

    let review = wiki_review(&mut w, &p);
    assert_eq!(runs_on(&review), (Some("everyday"), Some("codex")), "{review:?}");
    assert_eq!(review.role, Some(role.id.clone()));
    assert!(!review.chosen, "the default is not a member's choice");

    let check_in = check_in(&mut w, &p);
    assert_eq!(runs_on(&check_in), (Some("everyday"), Some("codex")), "{check_in:?}");

    let quiet = w.project("A quiet one");
    let memory = memory_discussion(&mut w, &quiet);
    assert_eq!(runs_on(&memory), (Some("everyday"), Some("codex")), "{memory:?}");

    // The same as what `thread.create` gives a Hive discussion the member
    // starts in that project.
    let made = w.discussion(&p, "Plan the launch");
    let made = thread_row(&w, &made);
    assert_eq!(made.role, Some(role.id.clone()), "{made:?}");
    assert_eq!(runs_on(&made), runs_on(&review));
}

/// With no default model it runs on the hub's own pick of what runs; while
/// nothing runs there is nothing to fall back on, and it names neither.
#[test]
fn with_no_default_model_a_hub_thread_runs_on_the_hubs_pick_or_names_nothing() {
    let mut w = workspace();
    let p = w.project("Spring launch");
    let review = wiki_review(&mut w, &p);
    assert_eq!(runs_on(&review), (Some("everyday"), Some("claude")), "{review:?}");
    assert!(!review.chosen, "the hub's pick is not a member's choice");
    let checked = check_in(&mut w, &p);
    assert_eq!(runs_on(&checked), (Some("everyday"), Some("claude")), "{checked:?}");

    let mut w = World::new();
    w.harness("claude");
    let p = w.project("Spring launch");
    let review = wiki_review(&mut w, &p);
    assert_eq!(runs_on(&review), (None, None), "{review:?}");
    let checked = check_in(&mut w, &p);
    assert_eq!(runs_on(&checked), (None, None), "{checked:?}");
}

/// A Hive role that names its own model keeps it over the default: with a
/// harness named, in that harness; with none, in the only one that runs it.
#[test]
fn a_hive_roles_own_model_wins_over_the_default() {
    let mut w = workspace();
    set_default(&mut w, "everyday", "codex");

    let alone = w.project("Model alone");
    set_hive(&mut w, &alone, Some("quick"), None);
    let review = wiki_review(&mut w, &alone);
    assert_eq!(runs_on(&review), (Some("quick"), Some("claude")), "{review:?}");
    let check_in = check_in(&mut w, &alone);
    assert_eq!(runs_on(&check_in), (Some("quick"), Some("claude")), "{check_in:?}");

    let both = w.project("Model and harness");
    set_hive(&mut w, &both, Some("everyday"), Some("claude"));
    let review = wiki_review(&mut w, &both);
    assert_eq!(runs_on(&review), (Some("everyday"), Some("claude")), "the role's harness, not the default's: {review:?}");
    let memory = memory_discussion(&mut w, &both);
    assert_eq!(runs_on(&memory), (Some("everyday"), Some("claude")), "{memory:?}");
}

/// A Hive role that names a harness and no model keeps its harness: the
/// default applies only when it runs in that same harness.
#[test]
fn a_hive_roles_own_harness_takes_the_default_only_in_that_harness() {
    let mut w = workspace();
    set_default(&mut w, "everyday", "codex");

    let elsewhere = w.project("Claude's Hive");
    set_hive(&mut w, &elsewhere, None, Some("claude"));
    let review = wiki_review(&mut w, &elsewhere);
    assert_eq!(runs_on(&review), (None, Some("claude")), "{review:?}");
    let check_in = check_in(&mut w, &elsewhere);
    assert_eq!(runs_on(&check_in), (None, Some("claude")), "{check_in:?}");

    let same = w.project("Codex's Hive");
    set_hive(&mut w, &same, None, Some("codex"));
    let review = wiki_review(&mut w, &same);
    assert_eq!(runs_on(&review), (Some("everyday"), Some("codex")), "{review:?}");
}

/// A default in a harness only available, not added, runs nothing: a Hive
/// role naming nothing gets neither model nor harness on the threads the
/// hub opens, as a discussion the member starts does, rather than a thread
/// put on a harness that cannot run it.
#[test]
fn a_default_in_a_harness_only_available_is_not_put_on_hub_threads() {
    let mut w = workspace();
    w.ok(
        w.member(),
        Command::HarnessAdd(HarnessAdd {
            name: "parked".into(),
            icon: None,
            version: "1".into(),
            from: String::new(),
            settings: Default::default(),
            available: true,
        }),
    );
    assert_eq!(w.store.find::<Harness>("parked").unwrap().unwrap().state, HarnessStatus::Available);
    model(&mut w, "idle", &["parked"]);
    w.ok(w.member(), account("second", &["idle"]));
    set_default(&mut w, "idle", "parked");
    let set = w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().default_model;
    assert_eq!(set.map(|d| (d.model, d.harness)), Some(("idle".to_owned(), Some("parked".to_owned()))), "the default is set");

    let p = w.project("Spring launch");
    let review = wiki_review(&mut w, &p);
    assert_eq!(runs_on(&review), (None, None), "{review:?}");
    let check_in = check_in(&mut w, &p);
    assert_eq!(runs_on(&check_in), (None, None), "{check_in:?}");
    // The same as a discussion the member starts.
    let made = w.discussion(&p, "Plan the launch");
    let made = thread_row(&w, &made);
    assert_eq!(runs_on(&made), runs_on(&review), "{made:?}");
}

/// A thread the member starts outside any project, naming no model, and
/// this harness when given.
fn member_thread(w: &mut World, harness: Option<&str>) -> Thread {
    let mut create = new_thread(None, "A thread");
    create.harness = harness.map(str::to_owned);
    let made = made(&w.ok(w.member(), Command::ThreadCreate(create)));
    thread_row(w, &made)
}

/// `thread.create` falls back on the one workspace default the hub does
/// (`hub::default_model`): with none, with one in a harness a member
/// added, and with one in a harness only available, a thread the member
/// starts runs on what a hub-opened Hive thread runs on.
#[test]
fn thread_create_falls_back_on_the_same_default_as_hub_threads() {
    // No default: the hub's pick, as on a hub thread; but a harness chosen
    // alone is given no model nobody chose.
    let mut w = workspace();
    let none = member_thread(&mut w, None);
    assert_eq!(runs_on(&none), (Some("everyday"), Some("claude")), "{none:?}");
    let in_claude = member_thread(&mut w, Some("claude"));
    assert_eq!(runs_on(&in_claude), (None, Some("claude")), "{in_claude:?}");
    let p = w.project("No default");
    let review = wiki_review(&mut w, &p);
    assert_eq!(runs_on(&none), runs_on(&review), "{review:?}");

    // A default in an added harness: that model in that harness, the same
    // as a hub thread's; chosen in that harness alone it applies, chosen
    // in another it does not.
    set_default(&mut w, "everyday", "codex");
    let plain = member_thread(&mut w, None);
    assert_eq!(runs_on(&plain), (Some("everyday"), Some("codex")), "{plain:?}");
    assert!(!plain.chosen, "the default is not a member's choice");
    let p = w.project("A default");
    let review = wiki_review(&mut w, &p);
    assert_eq!(runs_on(&plain), runs_on(&review), "{review:?}");
    let in_codex = member_thread(&mut w, Some("codex"));
    assert_eq!(runs_on(&in_codex), (Some("everyday"), Some("codex")), "{in_codex:?}");
    let in_claude = member_thread(&mut w, Some("claude"));
    assert_eq!(runs_on(&in_claude), (None, Some("claude")), "{in_claude:?}");

    // A default in a harness only available: neither, as on a hub thread,
    // never a thread put on a harness that cannot run it.
    w.ok(
        w.member(),
        Command::HarnessAdd(HarnessAdd {
            name: "parked".into(),
            icon: None,
            version: "1".into(),
            from: String::new(),
            settings: Default::default(),
            available: true,
        }),
    );
    model(&mut w, "idle", &["parked"]);
    w.ok(w.member(), account("second", &["idle"]));
    set_default(&mut w, "idle", "parked");
    let parked = member_thread(&mut w, None);
    assert_eq!(runs_on(&parked), (None, None), "{parked:?}");
    let p = w.project("A parked default");
    let review = wiki_review(&mut w, &p);
    assert_eq!(runs_on(&parked), runs_on(&review), "{review:?}");
}
