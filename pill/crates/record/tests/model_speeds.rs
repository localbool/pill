//! A model's speeds (service tiers) and the speed a thread, a role or the
//! default model is picked at: Codex's `service_tiers` land on the rows its
//! sign-in serves and pill-router's `/v1/capabilities` speeds on its own
//! rows (its `default_speed` never anywhere a pick reads); a pick is one the
//! model offers, canonical, `standard` on a model whose speeds are not
//! known; and a speed faster than `standard` is the member's alone to pick.

mod common;

use common::*;
use pill_proto::catalog::FoundModel;
use pill_proto::command::*;
use pill_proto::*;

fn world() -> World {
    let mut w = World::new();
    w.place("The machine", 6);
    w.harness("codex");
    w.ok(
        w.member(),
        Command::AccountAdd(AccountAdd {
            name: "Codex".into(),
            provider: "codex".into(),
            kind: AccountKind::SignIn,
            plan: "Pro".into(),
            format: "responses".into(),
            address: "https://chatgpt.com/backend-api/codex".into(),
            credential: String::new(),
            key_in: None,
            models: Default::default(),
            billed_by_use: false,
            serves: Serves::Any,
            key: None,
        }),
    );
    discovered(&mut w, vec![found("gpt-6-sol", &["standard", "fast", "ultrafast"]), found("gpt-6-luna", &["standard"]), found("mystery-model", &[])]);
    w
}

fn found(name: &str, speeds: &[&str]) -> FoundModel {
    FoundModel { name: name.into(), speeds: speeds.iter().map(|s| (*s).to_owned()).collect(), ..FoundModel::default() }
}

fn discovered(w: &mut World, models: Vec<FoundModel>) {
    w.hub(Command::HubModelsDiscovered(ModelsDiscovered { account: "Codex".into(), models, error: None, hidden: Vec::new() })).unwrap();
}

fn model_row(w: &World, name: &str) -> Model {
    w.store.find::<Model>(name).unwrap().unwrap_or_else(|| panic!("no row for {name}"))
}

fn row(w: &World, thread: &ThreadId) -> Thread {
    w.store.find::<Thread>(thread.as_str()).unwrap().unwrap()
}

fn on(model: &str, speed: Option<&str>) -> ThreadCreate {
    let mut create = new_thread(None, "A thread");
    create.model = Some(model.into());
    create.harness = Some("codex".into());
    create.speed = speed.map(str::to_owned);
    create
}

fn handoff(thread: &ThreadId, model: Option<&str>, speed: Option<&str>) -> Command {
    Command::ThreadHandoff(ThreadHandoff { thread: thread.clone(), model: model.map(str::to_owned), harness: None, place: None, effort: None, speed: speed.map(str::to_owned), source: None })
}

/// Codex's service tiers go on the rows its sign-in serves, canonical and
/// in order; `standard` alone is kept as known; none listed is not known.
/// A later listing that narrows narrows the row.
#[test]
fn codexs_listed_speeds_go_on_the_model_rows_it_serves() {
    let mut w = world();
    assert_eq!(model_row(&w, "gpt-6-sol").speeds, ["standard", "fast", "ultrafast"]);
    assert_eq!(model_row(&w, "gpt-6-luna").speeds, ["standard"]);
    assert!(model_row(&w, "mystery-model").speeds.is_empty(), "none listed, no family: not known");
    discovered(&mut w, vec![found("gpt-6-sol", &["standard", "fast"]), found("gpt-6-luna", &["standard"]), found("mystery-model", &[])]);
    assert_eq!(model_row(&w, "gpt-6-sol").speeds, ["standard", "fast"], "a plan that no longer serves ultrafast");
}

/// A thread is made at a speed its model offers, canonical; `standard` on
/// any model; one its model does not offer, or any faster than `standard`
/// on a model whose speeds are not known, is refused; none is none.
#[test]
fn a_member_picks_a_speed_the_model_offers() {
    let mut w = world();
    let thread: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(on("gpt-6-sol", Some(" Priority ")))));
    assert_eq!(row(&w, &thread).speed.as_deref(), Some("fast"), "canonical");
    let thread: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(on("gpt-6-sol", Some("ultrafast")))));
    assert_eq!(row(&w, &thread).speed.as_deref(), Some("ultrafast"));
    let thread: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(on("gpt-6-luna", Some("standard")))));
    assert_eq!(row(&w, &thread).speed.as_deref(), Some("standard"));
    assert!(matches!(w.refused(w.member(), Command::ThreadCreate(on("gpt-6-luna", Some("fast")))), Rejected::Invalid { .. }));
    assert!(matches!(w.refused(w.member(), Command::ThreadCreate(on("mystery-model", Some("fast")))), Rejected::Invalid { .. }), "not known: standard alone");
    assert!(matches!(w.refused(w.member(), Command::ThreadCreate(on("gpt-6-sol", Some("turbo")))), Rejected::Invalid { .. }));
    let thread: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(on("gpt-6-sol", None))));
    assert_eq!(row(&w, &thread).speed, None, "left out: none of its own (standard)");
    let thread: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(on("gpt-6-sol", Some("")))));
    assert_eq!(row(&w, &thread).speed, None, "empty is none");
}

/// Nothing but the member ever picks a speed faster than `standard`: a
/// thread making another, handing itself off or queueing a message to run
/// faster is refused; `standard` it may name.
#[test]
fn only_the_member_picks_a_faster_speed() {
    let mut w = world();
    let thread: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(on("gpt-6-sol", None))));
    let agent = World::agent(&thread);
    assert!(matches!(w.refused(agent.clone(), Command::ThreadCreate(on("gpt-6-sol", Some("fast")))), Rejected::MembersOnly { .. }));
    assert!(matches!(w.refused(agent.clone(), handoff(&thread, None, Some("ultrafast"))), Rejected::MembersOnly { .. }));
    assert_eq!(row(&w, &thread).speed, None);
    let faster = ExecutionTarget { speed: Some("fast".into()), ..ExecutionTarget::default() };
    let send = |target: ExecutionTarget| Command::ThreadSend(ThreadText { thread: thread.clone(), text: "Go on".into(), mentions: Vec::new(), execution_target: Some(target) });
    assert!(matches!(w.refused(agent.clone(), send(faster.clone())), Rejected::MembersOnly { .. }));
    // `standard` is anyone's.
    w.ok(agent.clone(), Command::ThreadCreate(on("gpt-6-sol", Some("standard"))));
    // The member may.
    w.ok(w.member(), handoff(&thread, None, Some("fast")));
    assert_eq!(row(&w, &thread).speed.as_deref(), Some("fast"));
    // And the thread may go back to standard by itself.
    w.ok(agent, handoff(&thread, None, Some("")));
    assert_eq!(row(&w, &thread).speed, None);
}

/// Handed to another model, a thread keeps its speed only where that model
/// offers it.
#[test]
fn a_speed_goes_with_its_model() {
    let mut w = world();
    let thread: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(on("gpt-6-sol", Some("fast")))));
    w.ok(w.member(), handoff(&thread, Some("gpt-6-luna"), None));
    assert_eq!(row(&w, &thread).speed, None, "gpt-6-luna runs at standard alone");
    w.ok(w.member(), handoff(&thread, Some("gpt-6-sol"), Some("ultrafast")));
    assert_eq!(row(&w, &thread).speed.as_deref(), Some("ultrafast"));
}

/// A role's speed and the default model's: one the model offers, canonical;
/// empty clears it; nothing is set by default.
#[test]
fn a_roles_and_the_default_models_speed_are_the_members_picks() {
    let mut w = world();
    let role = w.role("Writer", |r| r.model = Some("gpt-6-sol".into()));
    let read = |w: &World| w.store.find::<Role>(role.as_str()).unwrap().unwrap();
    assert_eq!(read(&w).speed, None, "made with none: standard");
    let update = |speed: &str| Command::RoleUpdate(serde_json::from_value(serde_json::json!({ "role": role, "speed": speed })).unwrap());
    w.ok(w.member(), update("PRIORITY"));
    assert_eq!(read(&w).speed.as_deref(), Some("fast"));
    assert!(matches!(w.refused(w.member(), update("flex")), Rejected::Invalid { .. }), "gpt-6-sol offers no flex");
    w.ok(w.member(), update(""));
    assert_eq!(read(&w).speed, None);

    w.ok(w.member(), Command::WorkspaceSetDefaultModel(SetDefaultModel { model: "gpt-6-sol".into(), harness: Some("codex".into()), effort: None, speed: None }));
    let default = |w: &World| w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().default_model.unwrap();
    assert_eq!(default(&w).speed, None);
    w.ok(w.member(), Command::WorkspaceSetDefaultModel(SetDefaultModel { model: "gpt-6-sol".into(), harness: Some("codex".into()), effort: None, speed: Some("ultrafast".into()) }));
    assert_eq!(default(&w).speed.as_deref(), Some("ultrafast"));
    assert!(matches!(
        w.refused(w.member(), Command::WorkspaceSetDefaultModel(SetDefaultModel { model: "gpt-6-luna".into(), harness: Some("codex".into()), effort: None, speed: Some("fast".into()) })),
        Rejected::Invalid { .. }
    ));
}

/// `flex` is no thread's to pick either: every speed but `standard` is the
/// member's alone.
#[test]
fn a_thread_never_picks_flex() {
    let mut w = world();
    discovered(&mut w, vec![found("gpt-6-sol", &["flex", "standard", "fast", "ultrafast"]), found("gpt-6-luna", &["standard"]), found("mystery-model", &[])]);
    let thread: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(on("gpt-6-sol", None))));
    let agent = World::agent(&thread);
    assert!(matches!(w.refused(agent.clone(), handoff(&thread, None, Some("flex"))), Rejected::MembersOnly { .. }));
    assert!(matches!(w.refused(agent, Command::ThreadCreate(on("gpt-6-sol", Some("flex")))), Rejected::MembersOnly { .. }));
    w.ok(w.member(), handoff(&thread, None, Some("flex")));
    assert_eq!(row(&w, &thread).speed.as_deref(), Some("flex"));
}

/// A speed goes with the model it was picked for: a role's model emptied
/// or changed with no speed named takes it back to standard (never left to
/// reach every model), as a thread handed to another model does.
#[test]
fn a_roles_speed_goes_with_its_model() {
    let mut w = world();
    discovered(&mut w, vec![found("gpt-6-sol", &["standard", "fast", "ultrafast"]), found("gpt-6-luna", &["standard", "fast"]), found("mystery-model", &[])]);
    let role = w.role("Writer", |r| r.model = Some("gpt-6-sol".into()));
    let read = |w: &World| w.store.find::<Role>(role.as_str()).unwrap().unwrap();
    let update = |json: serde_json::Value| {
        let mut base = serde_json::json!({ "role": role });
        base.as_object_mut().unwrap().extend(json.as_object().unwrap().clone());
        Command::RoleUpdate(serde_json::from_value(base).unwrap())
    };
    w.ok(w.member(), update(serde_json::json!({ "speed": "fast" })));
    assert_eq!(read(&w).speed.as_deref(), Some("fast"));
    w.ok(w.member(), update(serde_json::json!({ "clear": ["model"] })));
    assert_eq!((read(&w).model, read(&w).speed), (None, None), "model emptied: standard again");
    w.ok(w.member(), update(serde_json::json!({ "model": "gpt-6-sol", "speed": "ultrafast" })));
    assert_eq!(read(&w).speed.as_deref(), Some("ultrafast"), "named with the model: kept");
    w.ok(w.member(), update(serde_json::json!({ "model": "gpt-6-luna" })));
    assert_eq!(read(&w).speed, None, "another model with no speed named: standard, even where it offers one");
    // A thread handed to another model the same way.
    let thread: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(on("gpt-6-sol", Some("fast")))));
    w.ok(w.member(), handoff(&thread, Some("gpt-6-luna"), None));
    assert_eq!(row(&w, &thread).speed, None, "gpt-6-luna offers fast, but the pick was gpt-6-sol's");
}

/// Claude's fast mode is seeded by family on Anthropic's own API alone:
/// the same model through OpenRouter (or any other proxy) is not known
/// to run fast, so it runs at standard.
#[test]
fn claudes_family_speeds_are_seeded_on_anthropics_own_api_alone() {
    use std::collections::BTreeMap;
    let mut w = World::new();
    let provider = |name: &str, preset: pill_proto::api::ApiPreset, models: &[(&str, &str)]| {
        Command::ApiProviderAdd(ApiProviderAdd {
            name: name.into(),
            preset,
            label: None,
            base_url: None,
            wire: None,
            models: models.iter().map(|(m, id)| ((*m).to_owned(), (*id).to_owned())).collect::<BTreeMap<_, _>>(),
            caps: BTreeMap::new(),
            harnesses: None,
            verify: false,
            credential: format!("keys/{name}"),
            key: None,
            secret_ref: None,
        })
    };
    w.ok(w.member(), provider("Anthropic", pill_proto::api::ApiPreset::Anthropic, &[("claude-opus-5-5", "")]));
    w.ok(w.member(), provider("OpenRouter", pill_proto::api::ApiPreset::Openrouter, &[("opus-via-router", "anthropic/claude-opus-5.5")]));
    assert_eq!(model_row(&w, "claude-opus-5-5").speeds, ["standard", "fast"], "Anthropic's own API: its family's");
    assert!(model_row(&w, "opus-via-router").speeds.is_empty(), "through OpenRouter: not known");
    assert!(!model_row(&w, "opus-via-router").efforts.is_empty(), "its efforts are still its family's");
}

fn new_project(name: &str, hive: Option<RoleModel>, workhorse: Option<RoleModel>) -> Command {
    Command::ProjectCreate(ProjectCreate { id: None, name: name.into(), icon: None, description: None, metadata: None, setup_thread: None, rank: None, hive, workhorse })
}

fn sol(speed: Option<&str>) -> RoleModel {
    RoleModel { model: "gpt-6-sol".into(), harness: Some("codex".into()), effort: None, speed: speed.map(str::to_owned) }
}

fn project_role(w: &World, name: &str, kind: ProjectRole) -> Role {
    let project = w.store.all::<Project>().unwrap().into_iter().find(|p| p.name == name).unwrap_or_else(|| panic!("no project {name}"));
    w.store
        .all::<Role>()
        .unwrap()
        .into_iter()
        .find(|r| r.project_role == Some(kind) && matches!(&r.scope, Scope::Project { project: of } if *of == project.id))
        .expect("the role")
}

/// A new project's Hive and workhorse run at the speed the member names
/// for them, one their model offers, canonical; named none, at
/// `standard`, never at the workspace default's speed. No thread names
/// one: not making it, nor proposing it for his yes.
#[test]
fn a_new_projects_roles_run_at_the_speed_the_member_names() {
    let mut w = world();
    // (a) Named by the member: kept, canonical, on the role it was named for.
    w.ok(w.member(), new_project("Launch", Some(sol(Some("PRIORITY"))), Some(sol(None))));
    assert_eq!(project_role(&w, "Launch", ProjectRole::Hive).speed.as_deref(), Some("fast"));
    assert_eq!(project_role(&w, "Launch", ProjectRole::Workhorse).speed, None);
    w.ok(w.member(), new_project("Empty", Some(sol(Some("  "))), None));
    assert_eq!(project_role(&w, "Empty", ProjectRole::Hive).speed, None, "empty is none");
    let luna = RoleModel { model: "gpt-6-luna".into(), harness: Some("codex".into()), effort: None, speed: Some("fast".into()) };
    assert!(matches!(w.refused(w.member(), new_project("Slow", Some(luna), None)), Rejected::Invalid { .. }), "gpt-6-luna offers no fast");

    // (b) Named none: standard, even with a fast workspace default, and
    // the default passed on as it is stored carries no speed.
    w.ok(w.member(), Command::WorkspaceSetDefaultModel(SetDefaultModel { model: "gpt-6-sol".into(), harness: Some("codex".into()), effort: None, speed: Some("fast".into()) }));
    let workspace = w.store.find::<Workspace>(WORKSPACE_KEY).unwrap();
    let passed_on = RoleModel::workspace_default(workspace.as_ref(), &[], &[]).expect("the default model");
    assert_eq!((passed_on.model.as_str(), passed_on.speed.as_deref()), ("gpt-6-sol", None));
    w.ok(w.member(), new_project("Default", Some(passed_on), Some(sol(None))));
    assert_eq!(project_role(&w, "Default", ProjectRole::Hive).speed, None, "the default's fast is not the role's pick");
    assert_eq!(project_role(&w, "Default", ProjectRole::Workhorse).speed, None);

    // (c) No thread names one.
    let thread: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(on("gpt-6-sol", None))));
    let agent = World::agent(&thread);
    for speed in ["fast", "ultrafast", "flex"] {
        assert!(matches!(w.refused(agent.clone(), new_project(&format!("By a thread {speed}"), Some(sol(Some(speed))), None)), Rejected::MembersOnly { .. }), "{speed}");
    }
    let proposal = |speed: Option<&str>| {
        let mut hive = serde_json::json!({ "model": { "model": "gpt-6-sol", "harness": "codex" } });
        if let Some(speed) = speed {
            hive["model"]["speed"] = serde_json::json!(speed);
        }
        Command::ProjectPropose(serde_json::from_value(serde_json::json!({ "name": "Proposed", "context": "The member asked for a project for the launch.", "hive": hive })).unwrap())
    };
    assert!(matches!(w.refused(agent.clone(), proposal(Some("fast"))), Rejected::MembersOnly { .. }), "never a speed his yes would apply unseen");
    assert!(w.store.all::<Ask>().unwrap().is_empty(), "nothing was asked");
    w.ok(agent, proposal(Some("standard")));
    assert!(w.store.all::<Project>().unwrap().iter().all(|p| !p.name.starts_with("By a thread") && p.name != "Proposed"), "nothing made");
}

/// A built-in role's system jobs run at `standard` alone: no other speed on
/// it, nor on any of its fallbacks; `standard` and empty are fine.
#[test]
fn a_built_in_role_runs_at_the_standard_speed_on_its_fallbacks_too() {
    let mut w = world();
    let job = w.store.all::<Role>().unwrap().into_iter().find(|r| r.built_in.is_some()).expect("the workspace has its system roles");
    let update = |json: serde_json::Value| {
        let mut base = serde_json::json!({ "role": job.id });
        base.as_object_mut().unwrap().extend(json.as_object().unwrap().clone());
        Command::RoleUpdate(serde_json::from_value(base).unwrap())
    };
    for speed in ["fast", "ultrafast", "flex"] {
        let refused = w.refused(w.member(), update(serde_json::json!({ "speed": speed })));
        assert!(refused.to_string().contains("standard speed"), "{speed}: {refused}");
        let refused = w.refused(w.member(), update(serde_json::json!({ "fallbacks": [{ "model": "gpt-6-sol", "harness": "codex", "speed": speed }] })));
        assert!(refused.to_string().contains("standard speed, on its fallbacks too"), "{speed} fallback: {refused}");
    }
    let read = |w: &World| w.store.find::<Role>(job.id.as_str()).unwrap().unwrap();
    assert_eq!(read(&w).speed, None);
    assert!(read(&w).fallbacks.iter().all(|f| f.speed.is_none()));
    w.ok(w.member(), update(serde_json::json!({ "speed": "" })));
    assert_eq!(read(&w).speed, None);
}
