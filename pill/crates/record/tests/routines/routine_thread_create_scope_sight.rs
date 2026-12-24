//! A routine's run starts a thread (`thread.create`) only with what its
//! scope sees: the project, the outcomes and the place it names
//! (`routine::may_act`, kept closed again in `run::create_thread`), and
//! only as coming from itself (`origin`):
//!
//! - A project, an outcome or a place the routine may not see (a sealed
//!   compartment's from open work; open work's, another compartment's from
//!   a sealed project) reads, word for word, as one that is not there, in a
//!   run and a test run alike (never a test run's skip, never "elsewhere"
//!   or "in another project"): no answer tells one from the other, and no
//!   thread is made. `setting::caller_sees_project` passes every caller but
//!   a thread, so before this a workspace routine could start a thread
//!   inside a sealed project, and probe sealed ids.
//! - An origin other than the routine itself (a sealed thread, a ghost, an
//!   open thread, the member, another routine) is refused alike, before
//!   anything it names is read.
//! - Still allowed: a workspace routine's thread in an open project, linked
//!   to its outcome; a project's routine's in its own project; a thread
//!   that names its own routine as its origin, or none.
//!
//! `itm_01M9TW9KJ16NX2NY00D2V8NB7T` (`#12815` Lead 1).
//!
//! Run with `cargo test -p pill-record --test routines routine_thread_create_scope_sight::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

const GHOST_PROJECT: &str = "prj_01JD0000000000000000000000";
const GHOST_OUTCOME: &str = "out_01JD0000000000000000000000";
const GHOST_PLACE: &str = "plc_01JD0000000000000000000000";
const GHOST_THREAD: &str = "thr_01JD0000000000000000000000";
const ELSEWHERE: &str = "a routine acts inside its own project";
const ROUTINE_ORIGIN: &str = "a routine's threads come from it: `origin` names the routine or none";

fn id<T: std::str::FromStr>(s: &str) -> T
where
    T::Err: std::fmt::Debug,
{
    s.parse().expect("a well-formed id")
}

fn thread_count(w: &World) -> usize {
    w.store.all::<Thread>().unwrap().len()
}

fn row(w: &World, thread: &ThreadId) -> Thread {
    w.store.find::<Thread>(thread.as_str()).unwrap().expect("the thread is there")
}

/// Two refusals read the same, word for word, once each names the id it
/// was given.
fn alike(kept: &Rejected, kept_id: &str, missing: &Rejected, missing_id: &str, what: &str) {
    assert_eq!(
        format!("{kept} | {kept:?}").replace(kept_id, "<id>"),
        format!("{missing} | {missing:?}").replace(missing_id, "<id>"),
        "{what}: what the routine may not see and what is not there read apart"
    );
}

/// Refused as a row of `kind` that is not there, word for word as `missing`.
fn hidden_as(kind: RowKind, kept: &Rejected, kept_id: &str, missing: &Rejected, missing_id: &str, what: &str) {
    let (Rejected::NotFound { row: kept_row }, Rejected::NotFound { row: missing_row }) = (kept, missing) else {
        panic!("{what}: refused as {kept:?} and {missing:?}, not both as nothing");
    };
    assert_eq!((kept_row.kind, kept_row.id.as_str()), (kind, kept_id), "{what}: {kept:?}");
    assert_eq!((missing_row.kind, missing_row.id.as_str()), (kind, missing_id), "{what}: {missing:?}");
    alike(kept, kept_id, missing, missing_id, what);
}

/// `by` sending `kept` and `ghost` (the same thread, naming a row it may
/// not see and one that is not there) is told the same, as no row of
/// `kind`; no thread is made either way.
fn ghost_alike(w: &mut World, by: &Actor, kind: RowKind, kept: (ThreadCreate, &str), ghost: (ThreadCreate, &str), what: &str) {
    let before = thread_count(w);
    let refused = w.refused(by.clone(), Command::ThreadCreate(kept.0));
    let gone = w.refused(by.clone(), Command::ThreadCreate(ghost.0));
    hidden_as(kind, &refused, kept.1, &gone, ghost.1, what);
    for name in ["Client A", "Client C", "The vault machine", "Vault"] {
        assert!(!format!("{refused} {refused:?}").contains(name), "{what}: the refusal names {name}: {refused:?}");
    }
    assert_eq!(thread_count(w), before, "{what}: a thread was made");
}

/// `by` starts `create`: made in a run (its row returned), skipped in a
/// test run with nothing made.
fn starts(w: &mut World, by: &Actor, test: bool, create: ThreadCreate, what: &str) -> Option<Thread> {
    let before = thread_count(w);
    let project = create.project.clone();
    let applied = w.ok(by.clone(), Command::ThreadCreate(create));
    if test {
        assert!(matches!(applied.output, Output::Skipped { .. }), "{what}: {:?}", applied.output);
        assert_eq!(thread_count(w), before, "{what}: a test run made a thread");
        return None;
    }
    let made_id: ThreadId = made(&applied);
    let made_row = row(w, &made_id);
    assert_eq!(made_row.project, project, "{what}: its project");
    assert_eq!(thread_count(w), before + 1, "{what}: no thread was made");
    Some(made_row)
}

fn in_project(project: Option<&ProjectId>) -> ThreadCreate {
    new_thread(project, "Follow up")
}

fn with_outcome(project: Option<&ProjectId>, outcome: &OutcomeId) -> ThreadCreate {
    ThreadCreate { outcomes: vec![outcome.clone()], ..in_project(project) }
}

fn with_place(project: Option<&ProjectId>, place: &PlaceId) -> ThreadCreate {
    ThreadCreate { place: Some(place.clone()), ..in_project(project) }
}

fn with_origin(project: Option<&ProjectId>, origin: ThreadOrigin) -> ThreadCreate {
    ThreadCreate { origin: Some(origin), ..in_project(project) }
}

/// Two sealed compartments (A: Client A and Client B; C: Client C), two
/// open projects, an outcome in each project but Client B, a place kept
/// for compartment A and one for open work.
struct Story {
    w: World,
    client_a: ProjectId,
    client_b: ProjectId,
    client_c: ProjectId,
    launch: ProjectId,
    office: ProjectId,
    client_a_outcome: OutcomeId,
    client_c_outcome: OutcomeId,
    launch_outcome: OutcomeId,
    vault_place: PlaceId,
    office_place: PlaceId,
    /// Client A's thread, and an open project's.
    sealed_thread: ThreadId,
    launch_thread: ThreadId,
}

fn story() -> Story {
    let mut w = World::new();
    let a: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Vault".into(), sealed: true })));
    let c: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Annex".into(), sealed: true })));
    let client_a = w.project("Client A");
    let client_b = w.project("Client B");
    let client_c = w.project("Client C");
    for (project, compartment) in [(&client_a, &a), (&client_b, &a), (&client_c, &c)] {
        w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: project.clone(), compartment: Some(compartment.clone()) }));
    }
    let launch = w.project("Spring launch");
    let office = w.project("The office move");
    let client_a_outcome = w.outcome(&client_a, "Client A rollout");
    let client_c_outcome = w.outcome(&client_c, "Client C audit");
    let launch_outcome = w.outcome(&launch, "Launch day");
    let vault_place = w.place("The vault machine", 16);
    w.ok(
        w.member(),
        Command::ReachSet(ReachSet {
            inherit: false,
            target: ReachTarget::Place { place: vault_place.clone() },
            reach: Some(Reach { projects: ProjectReach::Compartments { compartments: vec![a] }, ..Reach::nowhere() }),
            force: true,
        }),
    );
    let office_place = w.place("The office machine", 16);
    let sealed_thread = w.thread(Some(&client_a), "Client A plans");
    let launch_thread = w.thread(Some(&launch), "Print quotes");
    Story {
        w,
        client_a,
        client_b,
        client_c,
        launch,
        office,
        client_a_outcome,
        client_c_outcome,
        launch_outcome,
        vault_place,
        office_place,
        sealed_thread,
        launch_thread,
    }
}

/// A routine of `scope` that starts a new thread each run, running now: in
/// a test run when `test`.
fn routine(w: &mut World, scope: Scope, name: &str, test: bool) -> Actor {
    let create = RoutineCreate {
        id: None,
        scope,
        name: name.into(),
        note: String::new(),
        reads: None,
        when: RoutineWhen::Manual,
        does: RoutineDoes::turn("Follow up on the night."),
        settings: RoutineSettings::default(),
        gate: None,
    };
    let routine: RoutineId = made(&w.ok(w.member(), Command::RoutineCreate(create)));
    if test {
        w.ok(w.member(), Command::RoutineTest(OnRoutine { routine: routine.clone() }));
    }
    w.hub(Command::HubRunStarted(RunStart { id: None, routine: routine.clone(), asked: true, cause: None })).unwrap();
    let open = w.store.find::<Routine>(routine.as_str()).unwrap().unwrap().running.expect("a run goes");
    assert_eq!(open.test, test, "{name}: the run's kind");
    Actor::Routine { routine }
}

fn project_routine(w: &mut World, project: &ProjectId, name: &str, test: bool) -> Actor {
    routine(w, Scope::Project { project: project.clone() }, name, test)
}

/// Each open routine's run and test run: the workspace's, and Spring
/// launch's (with the project it starts threads in).
fn open_routines(w: &mut World, launch: &ProjectId) -> Vec<(&'static str, Actor, Option<ProjectId>, bool)> {
    vec![
        ("workspace routine's run", routine(w, Scope::Workspace, "Nightly", false), None, false),
        ("workspace routine's test run", routine(w, Scope::Workspace, "Nightly, in test", true), None, true),
        ("Launch routine's run", project_routine(w, launch, "Launch nightly", false), Some(launch.clone()), false),
        ("Launch routine's test run", project_routine(w, launch, "Launch nightly, in test", true), Some(launch.clone()), true),
    ]
}

fn sealed_routines(w: &mut World, client_a: &ProjectId) -> Vec<(&'static str, Actor, bool)> {
    vec![
        ("Client A routine's run", project_routine(w, client_a, "Client A nightly", false), false),
        ("Client A routine's test run", project_routine(w, client_a, "Client A nightly, in test", true), true),
    ]
}

/// Scenario 1: A project the routine may not see is not there, word for
/// word as a ghost, in a run and a test run: a sealed compartment's from
/// open work, open work's and another compartment's from a sealed
/// project. Never a thread made inside it, never "elsewhere".
#[test]
fn routines_read_an_unseen_project_as_a_ghost() {
    let Story { mut w, client_a, client_c, launch, .. } = story();
    let ghost: ProjectId = id(GHOST_PROJECT);
    for (who, by, _, _) in open_routines(&mut w, &launch) {
        for (target, kept) in [("Client A", &client_a), ("Client C", &client_c)] {
            let what = format!("{who} -> {target}");
            ghost_alike(&mut w, &by, RowKind::Project, (in_project(Some(kept)), kept.as_str()), (in_project(Some(&ghost)), GHOST_PROJECT), &what);
        }
    }
    for (who, by, _) in sealed_routines(&mut w, &client_a) {
        for (target, kept) in [("open project", &launch), ("another compartment's project", &client_c)] {
            let what = format!("{who} -> {target}");
            ghost_alike(&mut w, &by, RowKind::Project, (in_project(Some(kept)), kept.as_str()), (in_project(Some(&ghost)), GHOST_PROJECT), &what);
        }
    }
}

/// Scenario 2: A project it sees is still elsewhere for a project's
/// routine, and its own (or, for a workspace routine, any open project)
/// is where it starts threads.
#[test]
fn routines_start_threads_in_projects_they_see() {
    let Story { mut w, client_a, client_b, launch, office, .. } = story();
    for (who, by, project, test) in open_routines(&mut w, &launch) {
        match &project {
            Some(own) => {
                let refused = w.refused(by.clone(), Command::ThreadCreate(in_project(Some(&office))));
                assert!(matches!(&refused, Rejected::NotAllowed { reason } if reason == ELSEWHERE), "{who} -> office: {refused:?}");
                starts(&mut w, &by, test, in_project(Some(own)), &format!("{who} -> its own project"));
            }
            None => {
                starts(&mut w, &by, test, in_project(Some(&launch)), &format!("{who} -> Spring launch"));
                starts(&mut w, &by, test, in_project(Some(&office)), &format!("{who} -> the office move"));
            }
        }
    }
    for (who, by, test) in sealed_routines(&mut w, &client_a) {
        let refused = w.refused(by.clone(), Command::ThreadCreate(in_project(Some(&client_b))));
        assert!(matches!(&refused, Rejected::NotAllowed { reason } if reason == ELSEWHERE), "{who} -> sibling: {refused:?}");
        starts(&mut w, &by, test, in_project(Some(&client_a)), &format!("{who} -> its own project"));
    }
}

/// Scenario 3: An outcome the routine may not see is not there, word for
/// word as a ghost: never "in another project", which told a sealed
/// outcome from a missing one. A workspace routine still links a thread
/// to an open project's outcome.
#[test]
fn routines_read_an_unseen_outcome_as_a_ghost() {
    let Story { mut w, client_a, launch, client_a_outcome, client_c_outcome, launch_outcome, .. } = story();
    let ghost: OutcomeId = id(GHOST_OUTCOME);
    for (who, by, project, test) in open_routines(&mut w, &launch) {
        let project = project.unwrap_or_else(|| launch.clone());
        for (target, kept) in [("Client A's outcome", &client_a_outcome), ("Client C's outcome", &client_c_outcome)] {
            let what = format!("{who} -> {target}");
            ghost_alike(
                &mut w,
                &by,
                RowKind::Outcome,
                (with_outcome(Some(&project), kept), kept.as_str()),
                (with_outcome(Some(&project), &ghost), GHOST_OUTCOME),
                &what,
            );
        }
        if let Some(made_row) = starts(&mut w, &by, test, with_outcome(Some(&project), &launch_outcome), &format!("{who} -> Launch's outcome")) {
            assert_eq!(made_row.project.as_ref(), Some(&launch), "{who}: in Spring launch");
        }
    }
    for (who, by, _) in sealed_routines(&mut w, &client_a) {
        let what = format!("{who} -> Launch's outcome");
        ghost_alike(
            &mut w,
            &by,
            RowKind::Outcome,
            (with_outcome(Some(&client_a), &launch_outcome), launch_outcome.as_str()),
            (with_outcome(Some(&client_a), &ghost), GHOST_OUTCOME),
            &what,
        );
    }
}

/// Scenario 4: A place the routine may not see (one kept for a sealed
/// compartment from open work, open work's from a sealed project) is not
/// there, word for word as a ghost, before the role's or the reach's
/// checks name it.
#[test]
fn routines_read_an_unseen_place_as_a_ghost() {
    let Story { mut w, client_a, launch, vault_place, office_place, .. } = story();
    let ghost: PlaceId = id(GHOST_PLACE);
    for (who, by, project, _) in open_routines(&mut w, &launch) {
        let what = format!("{who} -> the vault machine");
        ghost_alike(
            &mut w,
            &by,
            RowKind::Place,
            (with_place(project.as_ref(), &vault_place), vault_place.as_str()),
            (with_place(project.as_ref(), &ghost), GHOST_PLACE),
            &what,
        );
    }
    for (who, by, _) in sealed_routines(&mut w, &client_a) {
        let what = format!("{who} -> the office machine");
        ghost_alike(
            &mut w,
            &by,
            RowKind::Place,
            (with_place(Some(&client_a), &office_place), office_place.as_str()),
            (with_place(Some(&client_a), &ghost), GHOST_PLACE),
            &what,
        );
    }
}

/// Scenario 5: A thread a routine starts comes from it: any other origin
/// (a sealed thread, a ghost, an open thread, the member, another routine)
/// is refused alike, in a run and a test run, and nothing is made. Its own
/// routine named, or none, it starts one from the routine.
#[test]
fn routines_name_no_origin_but_their_own() {
    let Story { mut w, launch, sealed_thread, launch_thread, .. } = story();
    let Actor::Member { member } = w.member() else { panic!("the member") };
    let other = match routine(&mut w, Scope::Workspace, "Another nightly", false) {
        Actor::Routine { routine } => routine,
        _ => unreachable!(),
    };
    for (who, by, project, test) in open_routines(&mut w, &launch) {
        let Actor::Routine { routine: mine } = &by else { unreachable!() };
        let project = project.as_ref();
        let gone = w.refused(by.clone(), Command::ThreadCreate(with_origin(project, ThreadOrigin::Thread { thread: id(GHOST_THREAD) })));
        assert!(matches!(&gone, Rejected::Invalid { reason } if reason == ROUTINE_ORIGIN), "{who} -> ghost origin: {gone:?}");
        for (target, origin, kept_id) in [
            ("a sealed thread", ThreadOrigin::Thread { thread: sealed_thread.clone() }, sealed_thread.to_string()),
            ("an open thread", ThreadOrigin::Thread { thread: launch_thread.clone() }, launch_thread.to_string()),
            ("the member", ThreadOrigin::Member { member: member.clone() }, member.to_string()),
            ("another routine", ThreadOrigin::Routine { routine: other.clone(), listed: false }, other.to_string()),
        ] {
            let what = format!("{who} -> origin {target}");
            let before = thread_count(&w);
            let refused = w.refused(by.clone(), Command::ThreadCreate(with_origin(project, origin)));
            assert!(matches!(&refused, Rejected::Invalid { reason } if reason == ROUTINE_ORIGIN), "{what}: {refused:?}");
            alike(&refused, &kept_id, &gone, GHOST_THREAD, &what);
            assert_eq!(thread_count(&w), before, "{what}: a thread was made");
        }
        let own = ThreadOrigin::Routine { routine: mine.clone(), listed: false };
        if let Some(made_row) = starts(&mut w, &by, test, with_origin(project, own.clone()), &format!("{who} -> its own origin")) {
            assert_eq!(made_row.origin, own, "{who}: from the routine");
        }
        if let Some(made_row) = starts(&mut w, &by, test, in_project(project), &format!("{who} -> no origin")) {
            assert!(matches!(&made_row.origin, ThreadOrigin::Routine { routine, .. } if routine == mine), "{who}: {:?}", made_row.origin);
        }
    }
}
