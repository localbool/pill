//! How far a routine goes on its own: the wakes a day, the checkpoint and
//! the cap its proposal sets and shows. Reaching one stops it quietly, with
//! a line in its run log and no ask; only failed runs, one after another,
//! turn it off and ask.
//!
//! Run with `cargo test -p pill-record --test routines routine_limits::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

fn tick(what: &str, scope: Scope, limits: RoutineLimits) -> RoutineCreate {
    RoutineCreate {
        id: None,
        scope,
        name: what.into(),
        note: String::new(),
        reads: None,
        when: RoutineWhen::Every { interval: 15 * MINUTE },
        does: RoutineDoes::Check { name: "release-notes".into() },
        settings: RoutineSettings { limits, ..RoutineSettings::default() },
        gate: None,
    }
}

fn raised(applied: &Applied) -> Ask {
    match &applied.output {
        Output::Raised { ask } => (**ask).clone(),
        other => panic!("raising gave {other:?}"),
    }
}

fn yes(ask: &AskId) -> Command {
    Command::AskAnswer(AskAnswer {
        retention_sources: Default::default(),
        note_files: Vec::new(),
        note_stored: Vec::new(),
        note_refs: Vec::new(),
        kept_files: Vec::new(),
        ask: ask.clone(),
        part: "p1".into(),
        value: AnswerValue::Yes,
        through: "the app".into(),
        note: String::new(),
        expect_rev: None,
    })
}

fn routine(w: &World, id: &RoutineId) -> Routine {
    w.store.find::<Routine>(id.as_str()).unwrap().unwrap()
}

fn only_routine(w: &World) -> Routine {
    let all = w.store.all::<Routine>().unwrap();
    assert_eq!(all.len(), 1);
    all.into_iter().next().unwrap()
}

fn runs(w: &World, id: &RoutineId) -> Vec<Run> {
    let mut all: Vec<Run> = w.store.all::<Run>().unwrap().into_iter().filter(|r| &r.routine == id).collect();
    all.sort_by_key(|r| (r.started, r.id.to_string()));
    all
}

/// One run, started and ended as the hub would, a little over a minute
/// apart. `None` when the routine did not start.
fn run_once(w: &mut World, id: &RoutineId, result: RunResult, asked: bool) -> Option<RunId> {
    w.pass(MINUTE + 1);
    let started = w
        .hub(Command::HubRunStarted(RunStart { id: None, routine: id.clone(), asked, cause: None }))
        .ok()?;
    let run: RunId = match &started.output {
        Output::Created { .. } => made(&started),
        _ => return None,
    };
    w.hub(Command::HubRunEnded(RunEnd {
        run: run.clone(),
        result,
        counts: RunCounts::default(),
        summary: String::new(),
        error: (result == RunResult::Failed).then(|| "The check could not reach the notes".into()),
        items: Vec::new(),
        position: None,
    }))
    .unwrap();
    Some(run)
}

fn open_asks(w: &World) -> Vec<Ask> {
    w.store.all::<Ask>().unwrap().into_iter().filter(|a| a.state == AskState::Open).collect()
}

/// The proposal says how far the routine goes, and one that sets nothing is
/// given a day's wakes. A limit of 0 is refused.
#[test]
fn a_proposal_shows_its_limits() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let hive = w.hive(&launch);
    let scope = Scope::Project { project: launch.clone() };
    let limits = RoutineLimits { per_day: Some(12), checkpoint: Some(50), cap: Some(500) };
    let ask = raised(&w.ok(World::agent(&hive), Command::RoutinePropose(tick("Check the notes", scope.clone(), limits))));
    let PartSpec::Change { after, of: Some(ChangeOf::Routine { routine }), .. } = &ask.parts[0].spec else {
        panic!("a routine's proposal is a change");
    };
    assert!(after.contains("Wakes 12 times a day at most, a checkpoint every 50 runs, 500 runs in all"), "{after}");
    assert!(!after.contains('\u{b7}'));
    assert_eq!(routine.settings.limits, limits);

    let ask = raised(&w.ok(World::agent(&hive), Command::RoutinePropose(tick("Check the blog", scope.clone(), RoutineLimits::default()))));
    let PartSpec::Change { after, of: Some(ChangeOf::Routine { routine }), .. } = &ask.parts[0].spec else {
        panic!("a routine's proposal is a change");
    };
    assert_eq!(routine.settings.limits.per_day, Some(ROUTINE_WAKES_A_DAY));
    assert!(after.contains(&format!("Wakes {ROUTINE_WAKES_A_DAY} times a day at most")), "{after}");
    w.ok(w.member(), yes(&ask.id));
    assert_eq!(only_routine(&w).settings.limits.per_day, Some(ROUTINE_WAKES_A_DAY));
    assert_eq!(only_routine(&w).proposed_in, Some(hive.clone()));

    let zero = RoutineLimits { cap: Some(0), ..RoutineLimits::default() };
    let refused = w.refused(World::agent(&hive), Command::RoutinePropose(tick("Check the wiki", scope, zero)));
    assert!(refused.to_string().contains("at least 1"), "{refused}");
}

/// Its wakes for the day used, it waits for the day: the run log says so
/// once, nobody is asked, a run asked for still runs, and the next day it
/// wakes again.
#[test]
fn the_wakes_a_day_hold_it_quietly_until_the_day_moves_on() {
    let mut w = World::new();
    let scope = Scope::Workspace;
    let id: RoutineId = made(&w.ok(w.member(), Command::RoutineCreate(tick("Check the notes", scope, RoutineLimits { per_day: Some(3), ..Default::default() }))));
    for _ in 0..3 {
        assert!(run_once(&mut w, &id, RunResult::Ok, false).is_some());
    }
    let asks_before = open_asks(&w).len();
    for _ in 0..4 {
        assert!(run_once(&mut w, &id, RunResult::Ok, false).is_none(), "a fourth wake today does not run");
    }
    let log = runs(&w, &id);
    let limited: Vec<&Run> = log.iter().filter(|r| r.result == Some(RunResult::Missed)).collect();
    assert_eq!(limited.len(), 1, "the run log says so once");
    assert!(limited[0].summary.contains("3 wakes a day"), "{}", limited[0].summary);
    assert_eq!(open_asks(&w).len(), asks_before, "nobody is asked");
    assert_eq!(routine(&w, &id).state, RoutineState::On, "it is held, not turned off");
    // A run the member asks for is not a wake.
    assert!(run_once(&mut w, &id, RunResult::Ok, true).is_some());
    // The next day it wakes again.
    w.pass(24 * 60 * MINUTE);
    assert!(run_once(&mut w, &id, RunResult::Ok, false).is_some());
}

/// The checkpoint turns it off after so many runs since it was turned on;
/// turned on again, it counts afresh. The cap turns it off for good. Both
/// quietly, with a line in the run log.
#[test]
fn the_checkpoint_and_the_cap_turn_it_off_quietly() {
    let mut w = World::new();
    let limits = RoutineLimits { per_day: None, checkpoint: Some(2), cap: Some(3) };
    let id: RoutineId = made(&w.ok(w.member(), Command::RoutineCreate(tick("Check the notes", Scope::Workspace, limits))));
    let asks_before = open_asks(&w).len();
    run_once(&mut w, &id, RunResult::Ok, false).unwrap();
    assert_eq!(routine(&w, &id).state, RoutineState::On);
    run_once(&mut w, &id, RunResult::Failed, false).unwrap();
    assert_eq!(routine(&w, &id).state, RoutineState::Off, "its checkpoint, after 2 runs");
    let last = runs(&w, &id).pop().unwrap();
    assert_eq!(last.result, Some(RunResult::Missed));
    assert!(last.summary.contains("checkpoint after 2 runs"), "{}", last.summary);
    assert!(run_once(&mut w, &id, RunResult::Ok, false).is_none(), "off, it does not wake");

    w.ok(w.member(), Command::RoutineTurnOn(OnRoutine { routine: id.clone() }));
    assert_eq!(routine(&w, &id).since_on, 0);
    run_once(&mut w, &id, RunResult::Ok, false).unwrap();
    assert_eq!(routine(&w, &id).state, RoutineState::Off, "its cap, 3 runs in all");
    let last = runs(&w, &id).pop().unwrap();
    assert!(last.summary.contains("3 runs it was given in all"), "{}", last.summary);
    assert_eq!(open_asks(&w).len(), asks_before, "a limit asks nobody");
}

/// Failed runs one after another turn it off and ask, once: its project's
/// Hive hears of it and the ask is raised there; the member's yes turns it
/// on again. Outside a project the ask is in the thread that proposed it.
#[test]
fn only_failed_runs_one_after_another_ask() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let hive = w.hive(&launch);
    let scope = Scope::Project { project: launch.clone() };
    let proposal = raised(&w.ok(World::agent(&hive), Command::RoutinePropose(tick("Check the notes", scope, RoutineLimits::default()))));
    w.ok(w.member(), yes(&proposal.id));
    let id = only_routine(&w).id;
    let asks_before = open_asks(&w).len();

    for _ in 1..ROUTINE_FAILURES_ASK {
        run_once(&mut w, &id, RunResult::Failed, false).unwrap();
        assert_eq!(routine(&w, &id).state, RoutineState::On);
        assert_eq!(open_asks(&w).len(), asks_before, "a failed run or two asks nobody");
    }
    run_once(&mut w, &id, RunResult::Failed, false).unwrap();
    assert_eq!(routine(&w, &id).state, RoutineState::Off);
    let asks = open_asks(&w);
    assert_eq!(asks.len(), asks_before + 1);
    let ask = asks.iter().find(|a| a.title.contains("failed 3 runs in a row")).expect("the ask");
    assert_eq!(ask.from, AskFrom::Pill);
    assert!(ask.thread.is_some(), "raised where Hive hears of it");
    let PartSpec::Change { before, after, .. } = &ask.parts[0].spec else { panic!("a change") };
    assert!(before.contains("could not reach the notes"), "{before}");
    assert_eq!(after, "On");
    w.ok(w.member(), yes(&ask.id));
    let row = routine(&w, &id);
    assert_eq!(row.state, RoutineState::On);
    assert_eq!(row.failures, 0);

    // Outside a project: the thread that proposed it.
    let desk = w.thread(None, "The desk");
    let proposal = raised(&w.ok(World::agent(&desk), Command::RoutinePropose(tick("Check the inbox", Scope::Workspace, RoutineLimits::default()))));
    w.ok(w.member(), yes(&proposal.id));
    let inbox = w.store.all::<Routine>().unwrap().into_iter().find(|r| r.name == "Check the inbox").unwrap();
    for _ in 0..ROUTINE_FAILURES_ASK {
        run_once(&mut w, &inbox.id, RunResult::Failed, false).unwrap();
    }
    let ask = open_asks(&w).into_iter().find(|a| a.title.starts_with("Check the inbox")).expect("the ask");
    assert_eq!(ask.thread, Some(desk));
}

/// A routine whose count of failed runs is already past the limit (written
/// so by an earlier build, or over while it was not on) still turns off at
/// its next failed run, and asks.
#[test]
fn a_routine_already_past_its_failures_still_turns_off() {
    let dir = std::env::temp_dir().join(format!("pill-routine-failures-{}-{}", std::process::id(), ulid::Ulid::new()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let mut w = World::with(pill_record::SqliteStore::open(&path).expect("the store opens"));
    let id: RoutineId = made(&w.ok(w.member(), Command::RoutineCreate(tick("Check the notes", Scope::Workspace, RoutineLimits::default()))));
    assert_eq!(routine(&w, &id).state, RoutineState::On);
    let past = ROUTINE_FAILURES_ASK + 2;
    let raw = rusqlite::Connection::open(&path).unwrap();
    raw.execute("UPDATE r_routine SET body = json_set(body, '$.failures', ?1) WHERE id = ?2", rusqlite::params![past, id.as_str()]).unwrap();
    drop(raw);
    assert_eq!(routine(&w, &id).failures, past);
    let asks_before = open_asks(&w).len();
    run_once(&mut w, &id, RunResult::Failed, false).unwrap();
    let row = routine(&w, &id);
    assert_eq!(row.failures, past + 1);
    assert_eq!(row.state, RoutineState::Off, "more failures than the limit turn it off too");
    assert_eq!(open_asks(&w).len(), asks_before + 1);
    let _ = std::fs::remove_dir_all(&dir);
}
