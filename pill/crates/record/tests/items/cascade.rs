//! Nothing outlives its owner: pausing a project holds its open asks and
//! its routines until it goes on again; archiving it, or removing a thread,
//! stops what it owns for good. Settling a thread withdraws the open asks
//! nobody acts on once it is settled, and stops nothing more. The
//! preflight read lists what would stop before it is done.
//!
//! Run with `cargo test -p pill-record --test items cascade::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::reads::{LifecycleAction, LifecyclePreflight, LifecycleTarget};
use pill_proto::*;

fn approval(title: &str) -> AskRaise {
    AskRaise {
        deliverables: Vec::new(),
        retention_sources: Default::default(),
        kept_media: Vec::new(),
        project: None,
        id: None,
        item: None,
        thread: None,
        to: None,
        title: title.into(),
        attachments: Vec::new(),
        blocking: false,
        gate: None,
        gates: Vec::new(),
        parts: vec![serde_json::from_value(PartKind::Approve.example()).expect("an example is a part")],
        together: false,
        brief: pill_proto::Brief { context: "A thread asks so its work can go on: this ask is a test fixture.".into(), ..Default::default() },
        blocks: Vec::new(),
    }
}

fn raised(applied: &Applied) -> Ask {
    match &applied.output {
        Output::Raised { ask } => (**ask).clone(),
        other => panic!("raising gave {other:?}"),
    }
}

fn ask(w: &World, id: &AskId) -> Ask {
    w.store.find::<Ask>(id.as_str()).unwrap().unwrap()
}

fn routine(w: &World, id: &RoutineId) -> Routine {
    w.store.find::<Routine>(id.as_str()).unwrap().unwrap()
}

fn turning_in(scope: Scope, name: &str, thread: &ThreadId) -> Command {
    Command::RoutineCreate(RoutineCreate {
        id: None,
        scope,
        name: name.into(),
        note: String::new(),
        reads: None,
        when: RoutineWhen::Every { interval: HOUR },
        does: RoutineDoes::Turn { text: "Look at the notes again".into(), thread: Some(thread.clone()), role: None, to: RoutineTarget::NewThread, model: None, harness: None, effort: None, speed: None },
        settings: RoutineSettings::default(),
        gate: None,
    })
}

fn preflight(w: &World, action: LifecycleAction, target: LifecycleTarget) -> pill_proto::reads::WhatStops {
    w.store.what_stops(&LifecyclePreflight { action, target }, &|_| true, &|_| true).unwrap()
}

fn ids(rows: &[pill_proto::reads::Stopping]) -> Vec<String> {
    rows.iter().map(|r| r.id.clone()).collect()
}

fn pause(project: &ProjectId) -> Command {
    Command::ProjectPause(ProjectPause { project: project.clone(), reason: "Waiting on the launch date".into(), keep: Keep::default() })
}

/// Paused, a project's open asks are held: still open, asked of nobody, so
/// the thread is not Needs you. Its routines hold too. Resumed, the asks
/// are asked again. The preflight says so before.
#[test]
fn a_pause_holds_asks_and_routines_until_it_resumes() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    // Hive's asks are the member's; a worker's go to Hive.
    let writer = w.hive(&launch);
    let open = raised(&w.ok(World::agent(&writer), Command::AskRaise(approval("Publish the notes"))));
    let tick: RoutineId = made(&w.ok(w.member(), turning_in(Scope::Project { project: launch.clone() }, "Nudge the notes", &writer)));
    let status = |w: &World| {
        let asks = w.store.all::<Ask>().unwrap();
        let row = w.store.find::<Thread>(writer.as_str()).unwrap().unwrap();
        thread_status(&row, asks.iter())
    };
    assert_eq!(status(&w), ThreadStatus::NeedsYou);

    let before = preflight(&w, LifecycleAction::Pause, LifecycleTarget::Project { project: launch.clone() });
    assert!(before.asks_held);
    assert_eq!(before.asks.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), [open.id.as_str()]);
    assert_eq!(before.routines.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(), ["Nudge the notes"]);

    w.ok(w.member(), pause(&launch));
    let held = ask(&w, &open.id);
    assert_eq!(held.state, AskState::Open);
    assert!(held.held.is_some());
    assert_ne!(status(&w), ThreadStatus::NeedsYou, "a held ask asks nobody");
    let refused = w.hub(Command::HubRunStarted(RunStart { id: None, routine: tick.clone(), asked: false, cause: None }));
    assert!(refused.is_err(), "a paused project's routine waits");
    assert_eq!(routine(&w, &tick).state, RoutineState::On, "held, not turned off");

    w.ok(w.member(), Command::ProjectResume(OnProject { project: launch.clone() }));
    assert!(ask(&w, &open.id).held.is_none());
    assert_eq!(status(&w), ThreadStatus::NeedsYou);
}

/// Archived, a project's routines turn off and its open asks are withdrawn.
#[test]
fn archiving_a_project_stops_what_it_owns() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let writer = w.thread(Some(&launch), "Write the notes");
    let open = raised(&w.ok(World::agent(&writer), Command::AskRaise(approval("Publish the notes"))));
    let tick: RoutineId = made(&w.ok(w.member(), turning_in(Scope::Project { project: launch.clone() }, "Nudge the notes", &writer)));
    let before = preflight(&w, LifecycleAction::Archive, LifecycleTarget::Project { project: launch.clone() });
    assert!(!before.asks_held);
    assert!(before.asks.iter().any(|a| a.id == open.id.to_string()));
    assert!(before.threads.iter().any(|t| t.id == writer.to_string()));
    w.ok(w.member(), Command::ProjectArchive(OnProject { project: launch.clone() }));
    assert_eq!(ask(&w, &open.id).state, AskState::Withdrawn);
    assert_eq!(routine(&w, &tick).state, RoutineState::Off);
}

/// A caller that may not see a thread of the project (a contact's
/// conversation routed into it, read by a thread of work) is told nothing
/// of it: not the thread, not its asks, not its wakes, not a routine that
/// turns in it. A caller that sees everything is told it all, as before.
#[test]
fn a_thread_the_caller_may_not_see_is_never_named_in_what_stops() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let writer = w.thread(Some(&launch), "Write the notes");
    let maya = w.thread(Some(&launch), "Maya");
    let ours = raised(&w.ok(World::agent(&writer), Command::AskRaise(approval("Publish the notes"))));
    let hers = raised(&w.ok(World::agent(&maya), Command::AskRaise(approval("Open the pelican gate"))));
    for thread in [&writer, &maya] {
        w.ok(w.member(), Command::WakeSet(WakeSet { id: None, target: WakeTarget::Thread { thread: thread.clone() }, due_at: Some(w.now + DAY), event: None }));
    }
    let asked = LifecyclePreflight { action: LifecycleAction::Archive, target: LifecycleTarget::Project { project: launch.clone() } };

    let all = w.store.what_stops(&asked, &|_| true, &|_| true).unwrap();
    let ids = |rows: &[pill_proto::reads::Stopping]| rows.iter().map(|r| r.id.clone()).collect::<Vec<_>>();
    assert!(ids(&all.threads).contains(&maya.to_string()), "{all:?}");
    assert!(ids(&all.asks).contains(&hers.id.to_string()), "{all:?}");
    assert_eq!(all.wakes, 2);

    let held = maya.clone();
    let sees_routine = |r: &Routine| r.does.named_thread().as_ref() != Some(&held);
    let sees_thread = |t: &ThreadId| t != &held;
    let seen = w.store.what_stops(&asked, &sees_routine, &sees_thread).unwrap();
    let threads = ids(&seen.threads);
    assert!(threads.contains(&writer.to_string()) && !threads.contains(&maya.to_string()), "{seen:?}");
    assert_eq!(threads.len(), all.threads.len() - 1, "only the held thread is left out: {seen:?}");
    assert_eq!(ids(&seen.asks), [ours.id.to_string()], "{seen:?}");
    assert_eq!(seen.wakes, 1, "a held thread's wake is not counted");
    let said = format!("{seen:?}");
    assert!(!said.contains("Maya") && !said.contains("pelican"), "{said}");

    // Paused, the same: a held thread's open ask is not named as held.
    let paused = w.store.what_stops(&LifecyclePreflight { action: LifecycleAction::Pause, ..asked }, &sees_routine, &sees_thread).unwrap();
    assert_eq!(ids(&paused.asks), [ours.id.to_string()], "{paused:?}");
}

/// Settling a thread is not pausing: a routine that starts turns in it
/// stays on. Its open asks nobody acts on once it is settled are withdrawn
/// with it, as its preflight says first; a proposal the record applies by
/// itself, and a hidden hub thread's asks, stay. Removing it stops the
/// routine for good.
#[test]
fn settling_stops_nothing_and_removing_stops_what_it_owned() {
    let mut w = World::new();
    let desk = w.thread(None, "The desk");
    let open = raised(&w.ok(World::agent(&desk), Command::AskRaise(approval("Send the summary"))));
    let tick: RoutineId = made(&w.ok(w.member(), turning_in(Scope::Workspace, "Morning summary", &desk)));

    let settling = preflight(&w, LifecycleAction::Archive, LifecycleTarget::Thread { thread: desk.clone() });
    assert_eq!(ids(&settling.asks), [open.id.to_string()], "settling says it withdraws the ask: {settling:?}");
    assert!(settling.routines.is_empty(), "and stops no routine");
    w.ok(w.member(), Command::ThreadArchive(OnThread { thread: desk.clone() }));
    assert_eq!(routine(&w, &tick).state, RoutineState::On, "settling is not pausing");
    assert_eq!(ask(&w, &open.id).state, AskState::Withdrawn);
    let refused = w.store.what_stops(&LifecyclePreflight { action: LifecycleAction::Pause, target: LifecycleTarget::Thread { thread: desk.clone() } }, &|_| true, &|_| true);
    assert!(refused.is_err(), "a thread is not paused");
    w.ok(w.member(), Command::ThreadUnarchive(OnThread { thread: desk.clone() }));
    assert_eq!(ask(&w, &open.id).state, AskState::Withdrawn, "restoring brings no ask back");

    let again = raised(&w.ok(World::agent(&desk), Command::AskRaise(approval("Send the summary again"))));
    let before = preflight(&w, LifecycleAction::Remove, LifecycleTarget::Thread { thread: desk.clone() });
    assert_eq!(before.routines.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(), ["Morning summary"]);
    assert_eq!(before.asks.len(), 1);
    w.ok(w.member(), Command::ThreadRemove(OnThread { thread: desk.clone() }.into()));
    assert_eq!(routine(&w, &tick).state, RoutineState::Off, "a routine with no thread to run in stops");
    assert_eq!(ask(&w, &again.id).state, AskState::Withdrawn);
}

/// Settling's preflight names exactly the asks settling withdraws: not a
/// hidden hub thread's, nor a proposal the record applies by itself.
#[test]
fn settlings_preflight_leaves_out_the_asks_that_stay() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let talk = w.discussion(&launch, "The press kit");
    let question = raised(&w.ok(World::agent(&talk), Command::AskRaise(approval("Send the press kit"))));
    let proposal: AskId = made(&w.ok(
        World::agent(&talk),
        Command::OutcomePropose(OutcomePropose { id: None, title: "Press kit ready".into(), statement: String::new() }),
    ));
    let settling = preflight(&w, LifecycleAction::Archive, LifecycleTarget::Thread { thread: talk.clone() });
    assert_eq!(ids(&settling.asks), [question.id.to_string()], "the proposal stays: {settling:?}");
    w.ok(w.member(), Command::ThreadArchive(OnThread { thread: talk.clone() }));
    assert_eq!(ask(&w, &question.id).state, AskState::Withdrawn);
    assert_eq!(ask(&w, &proposal).state, AskState::Open);

    let mut create = new_thread(Some(&launch), "Check-in");
    create.origin = Some(ThreadOrigin::Hub { why: "Check-in".into(), hidden: true, scope: None });
    let hidden: ThreadId = made(&w.hub(Command::ThreadCreate(create)).unwrap());
    let kept = raised(&w.ok(World::agent(&hidden), Command::AskRaise(approval("Place the ready work"))));
    let settling = preflight(&w, LifecycleAction::Archive, LifecycleTarget::Thread { thread: hidden.clone() });
    assert!(settling.asks.is_empty(), "a hidden hub thread keeps its asks: {settling:?}");
    w.ok(w.member(), Command::ThreadArchive(OnThread { thread: hidden.clone() }));
    assert_eq!(ask(&w, &kept.id).state, AskState::Open);
}

fn chat() -> Command {
    Command::ConnectionMake(ConnectionMake {
        id: None,
        name: "The team chat".into(),
        reader: "blob:reader-1".into(),
        runs_on: RunsOn::Kind { kind: "any".into() },
        declares: Declares { reads: vec![Readable { what: "#launch".into(), options: Vec::new() }], ..Declares::default() },
        credential: Some("team-chat".into()),
        kind: None,
        backend: ConnectionBackend::Reader,
        summary: None,
        use_when: None,
        reach: None,
        reader_text: None,
    })
}

fn sweep(name: &str, connection: &ConnectionId) -> Command {
    Command::RoutineCreate(RoutineCreate {
        id: None,
        scope: Scope::Workspace,
        name: name.into(),
        note: String::new(),
        reads: Some(Reads { connection: connection.clone(), what: "#launch".into() }),
        when: RoutineWhen::Every { interval: HOUR },
        does: RoutineDoes::File { outcome: None },
        settings: RoutineSettings::default(),
        gate: None,
    })
}

fn remove(connection: &ConnectionId, then: Option<RemoveThen>) -> Command {
    Command::ConnectionRemove(ConnectionRemove { connection: connection.clone(), then })
}

/// Removing a connection in use asks what becomes of its routines: purged,
/// they go; kept, they stay, off. Either way they stop.
#[test]
fn removing_a_connection_purges_or_keeps_its_routines() {
    let mut w = World::new();
    let one: ConnectionId = made(&w.ok(w.member(), chat()));
    let swept: RoutineId = made(&w.ok(w.member(), sweep("Sweep the chat", &one)));
    let before = preflight(&w, LifecycleAction::Remove, LifecycleTarget::Connection { connection: one.clone() });
    assert_eq!(before.routines.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(), ["Sweep the chat"]);
    let refused = w.refused(w.member(), remove(&one, None));
    assert!(refused.to_string().contains("Sweep the chat") && refused.to_string().contains("purge"), "{refused}");
    w.ok(w.member(), remove(&one, Some(RemoveThen::Keep)));
    assert_eq!(routine(&w, &swept).state, RoutineState::Off);
    assert!(w.store.find::<Connection>(one.as_str()).unwrap().is_none());

    let two: ConnectionId = made(&w.ok(w.member(), chat()));
    let gone: RoutineId = made(&w.ok(w.member(), sweep("Sweep it again", &two)));
    w.ok(w.member(), remove(&two, Some(RemoveThen::Purge)));
    assert!(w.store.find::<Routine>(gone.as_str()).unwrap().is_none());
}

/// An ask raised while its project is paused is held at once, like those
/// the pause held: it asks nobody, so its thread is not Needs you, and it
/// is asked again when the project resumes.
#[test]
fn an_ask_raised_in_a_paused_project_is_held_at_once() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let writer = w.hive(&launch);
    w.ok(w.member(), pause(&launch));
    let late = raised(&w.ok(World::agent(&writer), Command::AskRaise(approval("Publish the notes"))));
    let held = ask(&w, &late.id);
    assert_eq!(held.state, AskState::Open);
    assert!(held.held.is_some(), "held from the moment it is raised");
    let status = |w: &World| {
        let asks = w.store.all::<Ask>().unwrap();
        let row = w.store.find::<Thread>(writer.as_str()).unwrap().unwrap();
        thread_status(&row, asks.iter())
    };
    assert_ne!(status(&w), ThreadStatus::NeedsYou, "a held ask asks nobody");
    w.ok(w.member(), Command::ProjectResume(OnProject { project: launch.clone() }));
    assert!(ask(&w, &late.id).held.is_none());
    assert_eq!(status(&w), ThreadStatus::NeedsYou);

    // Not paused: an ask is raised as it always was.
    let open = raised(&w.ok(World::agent(&writer), Command::AskRaise(approval("Send the summary"))));
    assert!(ask(&w, &open.id).held.is_none());
}

/// Archived, a project also ends what its settled threads left behind:
/// their wakes. Their board watches are gone already: settling a thread
/// ends them at once (HM-1), and its preflight says so.
#[test]
fn archiving_a_project_ends_what_its_settled_threads_left() {
    use pill_proto::board::{BoardWatch, BoardWatchArgs};
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let done = w.thread(Some(&launch), "Settled work");
    w.ok(World::agent(&done), Command::BoardWatch(BoardWatchArgs { scope: Some("dev/".into()), ..BoardWatchArgs::default() }));
    w.ok(w.member(), Command::WakeSet(WakeSet { id: None, target: WakeTarget::Thread { thread: done.clone() }, due_at: Some(w.now + DAY), event: None }));
    let settling = preflight(&w, LifecycleAction::Archive, LifecycleTarget::Thread { thread: done.clone() });
    assert_eq!(settling.watches.len(), 1, "settling it ends its watch");
    assert_eq!(settling.wakes, 0, "and leaves its wakes");
    w.ok(w.member(), Command::ThreadArchive(OnThread { thread: done.clone() }));
    let watches = |w: &World| w.store.all::<BoardWatch>().unwrap();
    assert!(watches(&w).is_empty(), "settling ended its watch at once");
    let before = preflight(&w, LifecycleAction::Archive, LifecycleTarget::Project { project: launch.clone() });
    assert!(before.watches.is_empty());

    w.ok(w.member(), Command::ProjectArchive(OnProject { project: launch.clone() }));
    assert!(watches(&w).is_empty());
    let wakes: Vec<Wake> = w.store.all::<Wake>().unwrap().into_iter().filter(|k| matches!(&k.target, WakeTarget::Thread { thread } if thread == &done)).collect();
    assert!(!wakes.is_empty());
    assert!(wakes.iter().all(|k| k.state == WakeState::Cancelled), "{wakes:?}");
}

