//! A thread's effort (`Thread::effort`): a member chooses it with the model
//! (`thread.create`, `thread.handoff`), one the model offers; left out, the
//! thread has none of its own and the hub works out its role's, the
//! Assistant's or the default model's at each turn. Handed to another
//! model, it is kept only where that model offers it.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

fn model(w: &mut World, name: &str, efforts: &[&str]) {
    w.ok(
        w.member(),
        Command::ModelAdd(ModelAdd { name: name.into(), names: ModelNames::default(), efforts: efforts.iter().map(|e| (*e).to_owned()).collect(), accounts: vec!["the main account".into()] }),
    );
}

fn world() -> World {
    let mut w = World::new();
    add_models(&mut w);
    w
}

fn add_models(w: &mut World) {
    w.account("the main account");
    w.runs_on("the main account");
    model(w, "strong", &["low", "medium", "high", "xhigh"]);
    model(w, "pro", &["low", "high"]);
    model(w, "plain", &[]);
}

fn row(w: &World, thread: &ThreadId) -> Thread {
    w.store.find::<Thread>(thread.as_str()).unwrap().unwrap()
}

fn on(model: &str, effort: Option<&str>) -> ThreadCreate {
    let mut create = new_thread(None, "A thread");
    create.model = Some(model.into());
    create.effort = effort.map(str::to_owned);
    create
}

fn handoff(thread: &ThreadId, model: Option<&str>, effort: Option<&str>) -> Command {
    Command::ThreadHandoff(ThreadHandoff { thread: thread.clone(), model: model.map(str::to_owned), harness: None, place: None, effort: effort.map(str::to_owned), source: None, speed: None })
}

#[test]
fn a_member_chooses_an_effort_its_model_offers() {
    let mut w = world();
    let applied = w.ok(w.member(), Command::ThreadCreate(on("strong", Some("xhigh"))));
    let thread: ThreadId = made(&applied);
    assert_eq!(row(&w, &thread).effort.as_deref(), Some("xhigh"));
    let created = events_of(&applied.events, EventKind::ThreadCreated);
    assert_eq!(created[0].detail["effort"], "xhigh", "said with the thread made");
    // In the model's own spelling.
    let thread: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(on("strong", Some(" HIGH ")))));
    assert_eq!(row(&w, &thread).effort.as_deref(), Some("high"));
    // One it does not offer is refused.
    assert!(matches!(w.refused(w.member(), Command::ThreadCreate(on("pro", Some("medium")))), Rejected::Invalid { .. }));
    // A model that says nothing of its efforts takes it as given.
    let thread: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(on("plain", Some("high")))));
    assert_eq!(row(&w, &thread).effort.as_deref(), Some("high"));
    // Empty is none.
    let thread: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(on("strong", Some("")))));
    assert_eq!(row(&w, &thread).effort, None);
    let created = w.ok(w.member(), Command::ThreadCreate(on("strong", None)));
    assert!(events_of(&created.events, EventKind::ThreadCreated)[0].detail.get("effort").is_none());
}

/// M3: a thread made with no effort of its own keeps none: the default
/// model's or its role's is not written down on it, so the hub works it out
/// for each turn and a later change of theirs reaches the thread.
#[test]
fn a_thread_made_with_no_effort_has_none_of_its_own() {
    let mut w = world();
    w.ok(w.member(), Command::WorkspaceSetDefaultModel(SetDefaultModel { model: "strong".into(), harness: None, effort: Some("low".into()), speed: None }));
    let thread: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(new_thread(None, "On the default"))));
    let made_row = row(&w, &thread);
    assert_eq!((made_row.model.as_deref(), made_row.effort.as_deref()), (Some("strong"), None));
    // Its own effort is kept.
    let mut own = new_thread(None, "Its own");
    own.effort = Some("xhigh".into());
    let thread: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(own)));
    assert_eq!(row(&w, &thread).effort.as_deref(), Some("xhigh"));
    // A role's, likewise, is not written down.
    let launch = w.project("Launch");
    let role = w.role("Writer", |r| {
        r.scope = Scope::Project { project: launch.clone() };
        r.model = Some("strong".into());
        r.effort = Some("medium".into());
    });
    let thread = w.thread_in(&launch, &role, "Write it");
    let made_row = row(&w, &thread);
    assert_eq!((made_row.model.as_deref(), made_row.effort.as_deref()), (Some("strong"), None));
}

/// Minor 4: an effort for a model that says nothing of its efforts is still
/// one of the known ones, in their spelling: an unknown one is refused, not
/// kept and then dropped at every turn.
#[test]
fn an_unknown_effort_is_refused_on_a_model_with_no_list() {
    let mut w = world();
    assert!(matches!(w.refused(w.member(), Command::ThreadCreate(on("plain", Some("turbo")))), Rejected::Invalid { .. }));
    let thread: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(on("plain", Some(" XHigh ")))));
    assert_eq!(row(&w, &thread).effort.as_deref(), Some("xhigh"));
    assert!(matches!(w.refused(w.member(), handoff(&thread, None, Some("turbo"))), Rejected::Invalid { .. }));
    assert_eq!(row(&w, &thread).effort.as_deref(), Some("xhigh"));
}

/// Minor 5: an effort alone handed to a thread with no model of its own is
/// checked against the model its turns run on (here the default set since).
#[test]
fn an_effort_alone_is_checked_against_the_model_the_thread_runs_on() {
    // Made while nothing ran: with a model there, it would start on one.
    let mut w = World::new();
    let thread: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(new_thread(None, "No model yet"))));
    assert_eq!(row(&w, &thread).model, None);
    add_models(&mut w);
    w.ok(w.member(), Command::WorkspaceSetDefaultModel(SetDefaultModel { model: "pro".into(), harness: None, effort: None, speed: None }));
    assert!(matches!(w.refused(w.member(), handoff(&thread, None, Some("medium"))), Rejected::Invalid { .. }), "pro offers low and high");
    w.ok(w.member(), handoff(&thread, None, Some("HIGH")));
    assert_eq!(row(&w, &thread).effort.as_deref(), Some("high"));
}

/// Minor 1: a routine's effort reaches the thread its run starts where the
/// thread's model offers it, and one it does not is dropped: the run never
/// fails on it.
#[test]
fn a_routines_effort_reaches_its_thread_where_the_model_offers_it() {
    let mut w = world();
    let routine = |w: &mut World, effort: &str| -> RoutineId {
        made(&w.ok(
            w.member(),
            Command::RoutineCreate(RoutineCreate {
                id: None,
                scope: Scope::Workspace,
                name: format!("At {effort}"),
                note: String::new(),
                reads: None,
                when: RoutineWhen::Manual,
                does: RoutineDoes::Turn { text: "Go".into(), thread: None, role: None, to: Default::default(), model: Some("pro".into()), harness: None, effort: Some(effort.into()), speed: None },
                settings: RoutineSettings::default(),
                gate: None,
            }),
        ))
    };
    for (effort, kept) in [("high", Some("high")), ("medium", None)] {
        let id = routine(&mut w, effort);
        let started = w.ok(w.member(), Command::RoutineRunNow(OnRoutine { routine: id.clone() }));
        let made_thread = events_of(&started.events, EventKind::ThreadCreated);
        assert_eq!(made_thread.len(), 1, "{effort}: {:?}", started.output);
        let thread: ThreadId = made_thread[0].row.id.parse().unwrap();
        let r = row(&w, &thread);
        assert_eq!((r.model.as_deref(), r.effort.as_deref()), (Some("pro"), kept), "{effort}");
    }
}

#[test]
fn a_handoff_changes_the_effort_alone_or_with_the_model() {
    let mut w = world();
    let thread: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(on("strong", Some("xhigh")))));
    // The effort alone: not skipped as nothing changed.
    let applied = w.ok(w.member(), handoff(&thread, None, Some("low")));
    assert!(matches!(applied.output, Output::Done), "{:?}", applied.output);
    assert_eq!(row(&w, &thread).effort.as_deref(), Some("low"));
    let handed = events_of(&applied.events, EventKind::ThreadHandedOff);
    assert_eq!((handed[0].detail["from"]["effort"].as_str(), handed[0].detail["to"]["effort"].as_str()), (Some("xhigh"), Some("low")));
    // The same again: nothing changes.
    assert!(matches!(w.ok(w.member(), handoff(&thread, None, Some("low"))).output, Output::Skipped { .. }));
    // One its model does not offer is refused, and nothing changes.
    assert!(matches!(w.refused(w.member(), handoff(&thread, None, Some("max"))), Rejected::Invalid { .. }));
    assert_eq!(row(&w, &thread).effort.as_deref(), Some("low"));
    // A new model that offers it keeps it.
    w.ok(w.member(), handoff(&thread, Some("pro"), None));
    let r = row(&w, &thread);
    assert_eq!((r.model.as_deref(), r.effort.as_deref()), (Some("pro"), Some("low")));
    // Model and effort together, checked against the new model.
    assert!(matches!(w.refused(w.member(), handoff(&thread, Some("strong"), Some("max"))), Rejected::Invalid { .. }));
    w.ok(w.member(), handoff(&thread, Some("strong"), Some("medium")));
    let r = row(&w, &thread);
    assert_eq!((r.model.as_deref(), r.effort.as_deref()), (Some("strong"), Some("medium")));
    // A new model that does not offer it clears it.
    w.ok(w.member(), handoff(&thread, Some("pro"), None));
    let r = row(&w, &thread);
    assert_eq!((r.model.as_deref(), r.effort), (Some("pro"), None));
    // Empty goes back to the model's own default.
    w.ok(w.member(), handoff(&thread, None, Some("high")));
    assert_eq!(row(&w, &thread).effort.as_deref(), Some("high"));
    w.ok(w.member(), handoff(&thread, None, Some("")));
    assert_eq!(row(&w, &thread).effort, None);
    // The thread itself chooses it too, as with the model, checked alike.
    w.ok(World::agent(&thread), handoff(&thread, None, Some("high")));
    assert_eq!(row(&w, &thread).effort.as_deref(), Some("high"));
    let refused = w.refused(World::agent(&thread), handoff(&thread, None, Some("ultra")));
    assert!(matches!(refused, Rejected::Invalid { .. }), "{refused:?}");
}

/// A thread's effort is kept on its row through serde: absent in an older
/// record, and left out when there is none.
#[test]
fn a_threads_effort_reads_from_an_older_row() {
    let mut w = world();
    let thread: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(on("strong", None))));
    let r = row(&w, &thread);
    let json = serde_json::to_value(&r).unwrap();
    assert!(json.get("effort").is_none());
    let mut with = r.clone();
    with.effort = Some("high".into());
    let back: Thread = serde_json::from_value(serde_json::to_value(&with).unwrap()).unwrap();
    assert_eq!(back.effort.as_deref(), Some("high"));
}
