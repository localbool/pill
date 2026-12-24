//! While a project is paused or stopped, a worker starts no thread linked
//! to an outcome (`thread.create` with `outcomes`): a thread linked to a
//! kept outcome runs through the pause or stop (`derive::kept_thread`), so
//! a worker's running turn could otherwise start a helper that does. It is
//! the sibling of `thread.link`'s guard (`worker_thread_tools_guarded`).
//!
//! Refused as not allowed, word for word as `thread.link` is, and nothing
//! is made: whether the outcome is kept, under a kept one or not kept at
//! all, and whether the worker names its project or leaves it out. A Hive
//! whose role only reads is held as a worker. A helper with no outcomes is
//! still started (it is held by the pause like any other); its project's
//! writing Hive and the member still link; an active project is as before;
//! and a sealed outcome reads as a ghost one, the pause telling nothing.
//!
//! `itm_01M9NYDPA35B8515KJNYZHWQGA` (Review 1 `#9156` P2-2, Step 3 `#9290`
//! on `itm_01M9J10QD35VJF4EHBX9MZXRN1`).
//!
//! Run with `cargo test -p pill-record --test threads thread_create_paused_outcomes::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use serde_json::json;

const REFUSED: &str = "a worker links no thread to an outcome while its project is paused or stopped";
const GHOST_OUTCOME: &str = "out_01JD0000000000000000000000";

fn command(name: &str, args: serde_json::Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"))
}

fn row(w: &World, thread: &ThreadId) -> Thread {
    w.store.find::<Thread>(thread.as_str()).unwrap().expect("the thread is there")
}

fn threads(w: &World) -> usize {
    w.store.all::<Thread>().unwrap().len()
}

/// A thread to start in `project` (or, with `None`, the caller's own),
/// linked to `outcomes`.
fn linked(project: Option<&ProjectId>, title: &str, outcomes: &[&OutcomeId]) -> Command {
    let mut new = new_thread(project, title);
    new.outcomes = outcomes.iter().map(|o| (*o).clone()).collect();
    Command::ThreadCreate(new)
}

/// The world each test starts from: a project (`launch`) with its Hive, a
/// worker, an outcome kept through a pause, one under it, and one not kept.
struct Scene {
    launch: ProjectId,
    hive: ThreadId,
    worker: ThreadId,
    kept: OutcomeId,
    under_kept: OutcomeId,
    unkept: OutcomeId,
}

fn scene(w: &mut World) -> Scene {
    let launch = w.project("Spring launch");
    let hive = w.hive(&launch);
    let worker = w.thread(Some(&launch), "Print quotes");
    let kept = w.outcome(&launch, "Keep the press going");
    let under_kept = w.part(&launch, Some(&kept), "Answer the press");
    let unkept = w.outcome(&launch, "The launch");
    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);
    assert_eq!(row(w, &worker).role.as_ref(), Some(&workhorse), "the worker is its project's workhorse");
    Scene { launch, hive, worker, kept, under_kept, unkept }
}

fn keep(s: &Scene) -> Keep {
    Keep { outcomes: vec![s.kept.clone()], ..Keep::default() }
}

fn pause(w: &mut World, s: &Scene) {
    w.ok(w.member(), Command::ProjectPause(ProjectPause { project: s.launch.clone(), reason: "On hold".into(), keep: keep(s) }));
    assert_eq!(w.store.find::<Project>(s.launch.as_str()).unwrap().unwrap().state, ProjectState::Paused);
}

fn stop(w: &mut World, s: &Scene) {
    w.ok(w.member(), Command::ProjectStop(ProjectPause { project: s.launch.clone(), reason: "Stop".into(), keep: keep(s) }));
    assert_eq!(w.store.find::<Project>(s.launch.as_str()).unwrap().unwrap().state, ProjectState::Stopped);
}

/// Refused as not allowed, word for word, and no thread made.
fn refused_and_nothing_made(w: &mut World, by: Actor, make: Command, what: &str) {
    let before = threads(w);
    let refused = w.refused(by, make);
    assert!(matches!(&refused, Rejected::NotAllowed { reason } if reason == REFUSED), "{what}: {refused:?}");
    assert_eq!(threads(w), before, "{what}: a refused thread was made");
}

/// Started, and linked to exactly the outcomes it named.
fn started_linked(w: &mut World, by: Actor, make: Command, outcomes: &[&OutcomeId], what: &str) -> ThreadId {
    let before = threads(w);
    let made_id: ThreadId = made(&w.ok(by, make));
    assert_eq!(threads(w), before + 1, "{what}: one thread is made");
    let want: Vec<OutcomeId> = outcomes.iter().map(|o| (*o).clone()).collect();
    assert_eq!(row(w, &made_id).outcomes, want, "{what}: linked as named");
    made_id
}

/// A wake on `thread` due in an hour, an hour and a half passed and ticked:
/// whether it fired. While its project is held only a kept thread's does.
fn wake_fires(w: &mut World, thread: &ThreadId) -> bool {
    let wake: WakeId = made(&w.ok(
        w.member(),
        Command::WakeSet(WakeSet { id: None, target: WakeTarget::Thread { thread: thread.clone() }, due_at: Some(w.now + HOUR), event: None }),
    ));
    w.pass(HOUR + HOUR / 2);
    w.tick();
    w.store.find::<Wake>(wake.as_str()).unwrap().unwrap().state == WakeState::Fired
}

/// Paused: the worker starts no thread linked to a kept outcome, one under
/// it, or one not kept, naming its project or leaving it out. Nothing is
/// made.
#[test]
fn a_worker_starts_no_linked_thread_while_its_project_is_paused() {
    let mut w = World::new();
    let s = scene(&mut w);
    pause(&mut w, &s);
    for (which, outcome) in [("kept", &s.kept), ("under a kept one", &s.under_kept), ("not kept", &s.unkept)] {
        for (named, project) in [("named", Some(&s.launch)), ("left out", None)] {
            let what = format!("paused, outcome {which}, project {named}");
            refused_and_nothing_made(&mut w, World::agent(&s.worker), linked(project, "A helper", &[outcome]), &what);
        }
    }
    // Two at once, one of them kept: refused alike.
    refused_and_nothing_made(&mut w, World::agent(&s.worker), linked(None, "A helper", &[&s.unkept, &s.kept]), "paused, two outcomes");
}

/// Paused: with no outcomes the worker's helper is started, linked to
/// nothing and not kept, so it is held by the pause (a wake on it waits).
/// A helper the member starts on the kept outcome is kept, and its wake
/// fires.
#[test]
fn a_worker_still_starts_an_unlinked_helper_that_the_pause_holds() {
    let mut w = World::new();
    let s = scene(&mut w);
    pause(&mut w, &s);
    let helper = started_linked(&mut w, World::agent(&s.worker), linked(None, "A helper", &[]), &[], "paused, worker, no outcomes");
    assert_eq!(row(&w, &helper).project.as_ref(), Some(&s.launch), "in its starter's project");
    assert!(!wake_fires(&mut w, &helper), "the unlinked helper is held by the pause, not kept through it");

    let member = w.member();
    let kept_helper = started_linked(&mut w, member, linked(Some(&s.launch), "Kept", &[&s.kept]), &[&s.kept], "paused, member, kept");
    assert!(wake_fires(&mut w, &kept_helper), "a thread on the kept outcome runs through the pause");
}

/// Paused: its project's writing Hive and the member start threads linked
/// to a kept outcome, and to one not kept.
#[test]
fn its_hive_and_the_member_still_start_linked_threads_while_paused() {
    let mut w = World::new();
    let s = scene(&mut w);
    pause(&mut w, &s);
    for (who, by) in [("its Hive", World::agent(&s.hive)), ("the member", w.member())] {
        for outcome in [&s.kept, &s.unkept] {
            let what = format!("paused, {who}");
            started_linked(&mut w, by.clone(), linked(Some(&s.launch), "Linked", &[outcome]), &[outcome], &what);
        }
    }
}

/// Stopped: the worker is refused the same, and nothing is made; its
/// project's writing Hive and the member still start linked threads.
#[test]
fn a_worker_starts_no_linked_thread_while_its_project_is_stopped() {
    let mut w = World::new();
    let s = scene(&mut w);
    stop(&mut w, &s);
    for (which, outcome) in [("kept", &s.kept), ("not kept", &s.unkept)] {
        for (named, project) in [("named", Some(&s.launch)), ("left out", None)] {
            let what = format!("stopped, outcome {which}, project {named}");
            refused_and_nothing_made(&mut w, World::agent(&s.worker), linked(project, "A helper", &[outcome]), &what);
        }
    }
    started_linked(&mut w, World::agent(&s.worker), linked(None, "A helper", &[]), &[], "stopped, worker, no outcomes");
    for (who, by) in [("its Hive", World::agent(&s.hive)), ("the member", w.member())] {
        let what = format!("stopped, {who}");
        started_linked(&mut w, by, linked(Some(&s.launch), "Linked", &[&s.kept]), &[&s.kept], &what);
    }
}

/// A Hive whose role only reads is held as a worker: while its project is
/// paused it starts no thread linked to an outcome, even one in a role
/// that only reads (which it may start), and nothing is made. Without
/// outcomes it starts that thread, so the pause is what refuses it.
#[test]
fn a_hive_that_only_reads_starts_no_linked_thread_while_paused() {
    let mut w = World::new();
    let s = scene(&mut w);
    let hive_role = w.project_role(&s.launch, ProjectRole::Hive);
    let reader = w.role("Reviewer", |role| {
        role.scope = Scope::Project { project: s.launch.clone() };
        role.reads_only = true;
    });
    w.ok(w.member(), Command::RoleUpdate(serde_json::from_value(json!({ "role": hive_role, "reads_only": true })).unwrap()));
    pause(&mut w, &s);
    let in_reader = |outcomes: &[&OutcomeId]| {
        let mut new = new_thread(Some(&s.launch), "A reader");
        new.role = Some(reader.clone());
        new.outcomes = outcomes.iter().map(|o| (*o).clone()).collect();
        Command::ThreadCreate(new)
    };
    for (which, outcome) in [("kept", &s.kept), ("not kept", &s.unkept)] {
        let what = format!("paused, read-only Hive, outcome {which}");
        refused_and_nothing_made(&mut w, World::agent(&s.hive), in_reader(&[outcome]), &what);
    }
    let started = started_linked(&mut w, World::agent(&s.hive), in_reader(&[]), &[], "paused, read-only Hive, no outcomes");
    assert_eq!(row(&w, &started).role, Some(reader));
}

/// Active: the worker starts a thread linked to an outcome as before.
#[test]
fn a_worker_starts_linked_threads_while_its_project_is_active() {
    let mut w = World::new();
    let s = scene(&mut w);
    assert_eq!(w.store.find::<Project>(s.launch.as_str()).unwrap().unwrap().state, ProjectState::Active);
    for (named, project) in [("named", Some(&s.launch)), ("left out", None)] {
        let what = format!("active, project {named}");
        started_linked(&mut w, World::agent(&s.worker), linked(project, "A helper", &[&s.unkept]), &[&s.unkept], &what);
    }
    // And after the pause is lifted, again.
    pause(&mut w, &s);
    refused_and_nothing_made(&mut w, World::agent(&s.worker), linked(None, "A helper", &[&s.kept]), "paused");
    w.ok(w.member(), command("project.resume", json!({ "project": s.launch })));
    started_linked(&mut w, World::agent(&s.worker), linked(None, "A helper", &[&s.kept]), &[&s.kept], "resumed");
}

/// Paused: an outcome of a sealed compartment the worker is outside reads
/// as one that is not there, word for word as a ghost id, before the pause
/// is told; and nothing is made either way.
#[test]
fn a_sealed_outcome_reads_as_a_ghost_while_paused() {
    let mut w = World::new();
    let s = scene(&mut w);
    let compartment: CompartmentId = made(&w.ok(w.member(), command("compartment.create", json!({ "name": "Client A's wall", "sealed": true }))));
    let client = w.project("Client A");
    w.ok(w.member(), command("project.set_compartment", json!({ "project": client, "compartment": compartment })));
    let sealed = w.outcome(&client, "Client A's launch");
    pause(&mut w, &s);

    let ghost: OutcomeId = GHOST_OUTCOME.parse().expect("a well-formed id");
    let mut told = Vec::new();
    for (which, outcome) in [("sealed", &sealed), ("ghost", &ghost)] {
        for (named, project) in [("named", Some(&s.launch)), ("left out", None)] {
            let what = format!("paused, {which} outcome, project {named}");
            let before = threads(&w);
            let refused = w.refused(World::agent(&s.worker), linked(project, "A helper", &[outcome]));
            assert!(
                matches!(&refused, Rejected::NotFound { row } if row.kind == RowKind::Outcome && row.id == outcome.as_str()),
                "{what}: {refused:?}"
            );
            assert_eq!(threads(&w), before, "{what}: a refused thread was made");
            // The same words, the id aside.
            told.push(refused.to_string().replace(outcome.as_str(), "<outcome>"));
        }
    }
    assert!(told.windows(2).all(|pair| pair[0] == pair[1]), "sealed and ghost told apart: {told:?}");
}
