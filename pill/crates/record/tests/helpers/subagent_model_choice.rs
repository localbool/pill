//! A thread starts a helper on the model, harness and effort it chooses,
//! with no member's tag (B24). The choice is checked as a member's is:
//! an added harness that runs the model, an effort the model offers. It
//! opens no way round a role, a project or a sealed compartment, and a
//! routine's run still starts threads only on what the member chose for
//! the routine. Left out, the helper runs on its role's or the default.
//!
//! Run with `cargo test -p pill-record --test helpers subagent_model_choice::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

fn row(w: &World, thread: &ThreadId) -> Thread {
    w.store.find::<Thread>(thread.as_str()).unwrap().expect("the thread is there")
}

/// Two harnesses, a model both run with two efforts (Opus) and one only
/// the second runs, offering none (Sol).
fn models(w: &mut World) {
    w.harness("claude");
    w.harness("codex");
    for (name, harnesses, efforts) in [("Opus", vec!["claude", "codex"], vec!["high", "max"]), ("Sol", vec!["codex"], vec![])] {
        w.ok(
            w.member(),
            Command::ModelAdd(ModelAdd {
                name: name.into(),
                names: ModelNames {
                    harnesses: harnesses.into_iter().map(|h| HarnessName { harness: h.into(), name: name.to_lowercase() }).collect(),
                    providers: Vec::new(),
                },
                efforts: efforts.into_iter().map(Into::into).collect(),
                accounts: Vec::new(),
            }),
        );
    }
}

fn helper_on(project: Option<&ProjectId>, model: Option<&str>, harness: Option<&str>, effort: Option<&str>) -> ThreadCreate {
    let mut new = new_thread(project, "A helper");
    new.model = model.map(Into::into);
    new.harness = harness.map(Into::into);
    new.effort = effort.map(Into::into);
    new
}

fn on(model: Option<&str>, harness: Option<&str>, effort: Option<&str>) -> Command {
    Command::ThreadCreate(helper_on(None, model, harness, effort))
}

fn runs_on(w: &World, thread: &ThreadId) -> (Option<String>, Option<String>, Option<String>, bool) {
    let t = row(w, thread);
    (t.model, t.harness, t.effort, t.chosen)
}

fn some(model: &str, harness: &str, effort: Option<&str>, chosen: bool) -> (Option<String>, Option<String>, Option<String>, bool) {
    (Some(model.into()), Some(harness.into()), effort.map(Into::into), chosen)
}

/// A project's Hive, one of its workers and a thread outside any project
/// each start a helper on the model, harness and effort they choose. No
/// member tagged anything, and none of them is even running a turn.
#[test]
fn hive_and_worker_threads_choose_a_helpers_model_untagged() {
    let mut w = World::new();
    models(&mut w);
    let launch = w.project("Spring launch");
    let hive = w.hive(&launch);
    let worker = w.thread(Some(&launch), "Draft the release");
    let home = w.thread(None, "Errands");
    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);
    for starter in [&hive, &worker, &home] {
        assert!(row(&w, starter).granted_models.is_empty(), "no member tagged anything");
    }

    let by_hive: ThreadId = made(&w.ok(World::agent(&hive), Command::ThreadCreate(helper_on(Some(&launch), Some("Opus"), Some("claude"), Some("max")))));
    assert_eq!(runs_on(&w, &by_hive), some("Opus", "claude", Some("max"), true));
    assert_eq!(row(&w, &by_hive).role.as_ref(), Some(&workhorse), "Hive's helper is a workhorse");
    assert_eq!(row(&w, &by_hive).project.as_ref(), Some(&launch));

    // A worker, leaving `project` out: in its own project, its own role.
    let by_worker: ThreadId = made(&w.ok(World::agent(&worker), on(Some("Sol"), Some("codex"), None)));
    assert_eq!(runs_on(&w, &by_worker), some("Sol", "codex", None, true));
    assert_eq!(row(&w, &by_worker).project.as_ref(), Some(&launch));
    let other_harness: ThreadId = made(&w.ok(World::agent(&worker), on(Some("Opus"), Some("codex"), Some("high"))));
    assert_eq!(runs_on(&w, &other_harness), some("Opus", "codex", Some("high"), true));

    // Outside any project; a model one harness runs needs none named.
    let by_home: ThreadId = made(&w.ok(World::agent(&home), on(Some("Sol"), None, None)));
    assert_eq!(runs_on(&w, &by_home), some("Sol", "codex", None, true));
    assert_eq!(row(&w, &by_home).project, None);
}

/// What a thread chooses is checked exactly as the member's choice is,
/// and refused with the same words: a harness never added, a model the
/// named harness does not run, a model two harnesses run with none named,
/// an effort that is none, and one the model does not offer.
#[test]
fn a_threads_choice_is_checked_as_a_members_is() {
    let mut w = World::new();
    models(&mut w);
    let home = w.thread(None, "Errands");
    let wrong = [
        on(Some("Opus"), Some("nowhere"), None),
        on(None, Some("nowhere"), None),
        on(Some("Sol"), Some("claude"), None),
        on(Some("Opus"), None, None),
        on(Some("Opus"), Some("claude"), Some("ultra")),
        on(Some("Opus"), Some("claude"), Some("low")),
    ];
    for command in wrong {
        let by_thread = w.refused(World::agent(&home), command.clone());
        let by_member = w.refused(w.member(), command.clone());
        assert!(!matches!(by_thread, Rejected::MembersOnly { .. }), "{by_thread:?}");
        assert_eq!(by_thread, by_member, "{command:?}");
    }
    let refused = w.refused(World::agent(&home), on(Some("Opus"), Some("nowhere"), None));
    assert!(refused.to_string().contains("not a harness that has been added"), "{refused}");
    let refused = w.refused(World::agent(&home), on(Some("Sol"), Some("claude"), None));
    assert!(matches!(refused, Rejected::HarnessNeeded { .. }), "{refused:?}");
    let refused = w.refused(World::agent(&home), on(Some("Opus"), Some("claude"), Some("low")));
    assert!(refused.to_string().contains("offers no effort `low`"), "{refused}");
    let refused = w.refused(World::agent(&home), on(Some("Opus"), Some("claude"), Some("ultra")));
    assert!(refused.to_string().contains("offers no effort `ultra`"), "{refused}");
}

/// A caller from outside with its own grant is neither the member nor a
/// thread: the model or harness of a thread it starts is never its to
/// choose, whatever it names.
#[test]
fn an_outside_caller_never_chooses_a_model() {
    let mut w = World::new();
    models(&mut w);
    let outside = Actor::Outside { name: "A script".into() };
    for command in [on(Some("Opus"), Some("claude"), None), on(Some("Sol"), None, None), on(None, Some("codex"), None)] {
        let refused = w.refused(outside.clone(), command);
        assert!(matches!(&refused, Rejected::MembersOnly { command } if command == "thread.create"), "{refused:?}");
    }
}

/// Choosing a model opens no way round a role, a project or a sealed
/// compartment: a research thread still starts no press thread, a
/// project's thread none in another project, and none learns of a sealed
/// project by starting a thread there.
#[test]
fn choosing_a_model_opens_no_way_round_a_role_or_a_project() {
    let mut w = World::new();
    models(&mut w);
    let launch = w.project("Spring launch");
    let fair = w.project("Autumn fair");
    let legal = w.project("Lease renewal");
    let vault: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Vault".into(), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: legal.clone(), compartment: Some(vault) }));
    let research = w.role("research", |_| {});
    let press = w.role("press", |role| role.drafts_outward = true);
    let researcher = w.thread_in(&launch, &research, "The figures");
    let hive = w.hive(&launch);

    let mut outward = helper_on(Some(&launch), Some("Opus"), Some("claude"), Some("max"));
    outward.role = Some(press.clone());
    let refused = w.refused(World::agent(&researcher), Command::ThreadCreate(outward.clone()));
    assert!(refused.to_string().contains("drafts outward"), "{refused}");
    // Its own role, on the model it chooses, is fine.
    outward.role = Some(research.clone());
    w.ok(World::agent(&researcher), Command::ThreadCreate(outward));

    // Another project, by a worker or by Hive.
    for starter in [&researcher, &hive] {
        let refused = w.refused(World::agent(starter), Command::ThreadCreate(helper_on(Some(&fair), Some("Opus"), Some("claude"), None)));
        assert!(matches!(refused, Rejected::Invalid { .. }), "{refused:?}");
    }
    // A sealed compartment's project: refused, its name never told.
    let refused = w.refused(World::agent(&researcher), Command::ThreadCreate(helper_on(Some(&legal), Some("Opus"), Some("claude"), None)));
    assert!(!refused.to_string().contains("Lease renewal"), "{refused}");
    let home = w.thread(None, "Errands");
    let refused = w.refused(World::agent(&home), Command::ThreadCreate(helper_on(Some(&legal), Some("Opus"), Some("claude"), None)));
    assert!(!refused.to_string().contains("Lease renewal"), "{refused}");
}

/// A routine's run starts its threads on what the member chose for the
/// routine and nothing else: another model, or its model in another
/// harness, is the member's alone.
#[test]
fn a_routine_still_starts_threads_only_on_what_the_member_chose() {
    let mut w = World::new();
    models(&mut w);
    let does = RoutineDoes::Turn {
        text: "What moved?".into(),
        thread: None,
        role: None,
        to: RoutineTarget::NewThread,
        model: Some("Opus".into()),
        harness: Some("claude".into()),
        effort: None,
        speed: None,
    };
    let routine: RoutineId = made(&w.ok(
        w.member(),
        Command::RoutineCreate(RoutineCreate {
            id: None,
            scope: Scope::Workspace,
            name: "Daily".into(),
            note: String::new(),
            reads: None,
            when: RoutineWhen::Every { interval: 3_600_000 },
            gate: None,
            does,
            settings: RoutineSettings::default(),
        }),
    ));
    w.hub(Command::HubRunStarted(RunStart { id: None, routine: routine.clone(), asked: false, cause: None })).unwrap();
    let run = Actor::Routine { routine };

    for command in [on(Some("Sol"), Some("codex"), None), on(Some("Opus"), Some("codex"), None), on(None, Some("codex"), None)] {
        let refused = w.refused(run.clone(), command);
        assert!(matches!(&refused, Rejected::MembersOnly { command } if command == "thread.create"), "{refused:?}");
    }
    let chose: ThreadId = made(&w.ok(run, on(Some("Opus"), Some("claude"), None)));
    assert_eq!(runs_on(&w, &chose), some("Opus", "claude", None, true));
}

/// Left out, a helper's model and harness are as before: its role's, else
/// the workspace default where it runs in the harness named.
#[test]
fn left_out_a_helper_runs_on_its_roles_model_or_the_default() {
    let mut w = World::new();
    models(&mut w);
    let launch = w.project("Spring launch");
    let drafting = w.role("drafting", |role| {
        role.model = Some("Sol".into());
        role.harness = Some("codex".into());
    });
    let drafter = w.thread_in(&launch, &drafting, "The draft");
    let helper: ThreadId = made(&w.ok(World::agent(&drafter), on(None, None, None)));
    assert_eq!(row(&w, &helper).role.as_ref(), Some(&drafting));
    assert_eq!(runs_on(&w, &helper), some("Sol", "codex", None, false));

    w.ok(w.member(), Command::WorkspaceSetDefaultModel(SetDefaultModel { model: "Opus".into(), harness: Some("claude".into()), effort: None, speed: None }));
    let home = w.thread(None, "Errands");
    let helper: ThreadId = made(&w.ok(World::agent(&home), on(None, None, None)));
    assert_eq!(runs_on(&w, &helper), some("Opus", "claude", None, false));
    // An effort alone keeps the default model, at that effort.
    let helper: ThreadId = made(&w.ok(World::agent(&home), on(None, None, Some("high"))));
    assert_eq!(runs_on(&w, &helper), some("Opus", "claude", Some("high"), false));
}
