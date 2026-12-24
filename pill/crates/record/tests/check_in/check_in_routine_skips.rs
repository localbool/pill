//! A routine whose gate keeps finding nothing to do is no activity: its
//! clean skips, and a gate still checking, wake neither a Hive check-in nor
//! a Wiki review while "Disable when inactive" is on. What it really does
//! (a gate that lets a run through or fails, a run that ends, fails, is
//! missed or abandoned) still wakes them, even when clean skips came after
//! it (`Routine::last_active_at`). A run that failed only for its node's
//! or the hub's sake (`Run::infra`) is no activity either, unless it came
//! past its stage's cut. A run abandoned, a run's turn that fails or
//! recovers, and a gated run in test are activity. The tick fires due
//! routines before it checks in, so a digest reads what is due now, never
//! a stale overdue.
//!
//! Run with `cargo test -p pill-record --test check_in check_in_routine_skips::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::{CHECK_IN, CHECK_IN_LINE, DIGEST_HEAD, TOLD};

// ------------------------------------------------------------- reading

fn project_row(w: &World, id: &ProjectId) -> Project {
    w.store.find::<Project>(id.as_str()).unwrap().unwrap()
}

fn thread_row(w: &World, id: &ThreadId) -> Thread {
    w.store.find::<Thread>(id.as_str()).unwrap().unwrap()
}

fn routine(w: &World, id: &RoutineId) -> Routine {
    w.store.find::<Routine>(id.as_str()).unwrap().unwrap()
}

fn runs(w: &World, id: &RoutineId) -> Vec<Run> {
    let mut all: Vec<Run> = w.store.all::<Run>().unwrap().into_iter().filter(|r| &r.routine == id).collect();
    all.sort_by_key(|r| (r.started, r.id.to_string()));
    all
}

fn last_run(w: &World, id: &RoutineId) -> Run {
    runs(w, id).pop().expect("a run")
}

fn run_threads(w: &World, id: &RoutineId) -> Vec<Thread> {
    w.store
        .all::<Thread>()
        .unwrap()
        .into_iter()
        .filter(|t| matches!(&t.origin, ThreadOrigin::Routine { routine, .. } if routine == id))
        .collect()
}

fn checked_in(events: &[Event]) -> Vec<&Event> {
    events_of(events, EventKind::ProjectHiveCheckedIn)
}

fn is_check_in(t: &Thread) -> bool {
    matches!(&t.origin, ThreadOrigin::Hub { why, .. } if why == CHECK_IN)
}

fn check_ins(w: &World, project: &ProjectId) -> Vec<Thread> {
    w.store.all::<Thread>().unwrap().into_iter().filter(|t| t.project.as_ref() == Some(project) && is_check_in(t)).collect()
}

/// The lines the hub told a thread that no turn has taken yet.
fn told_lines(thread: &Thread) -> Vec<String> {
    thread
        .queued
        .iter()
        .filter(|m| m.id.starts_with(TOLD) && matches!(m.by, Actor::Hub))
        .flat_map(|m| m.text.lines().filter_map(|l| l.strip_prefix("- ")).map(str::to_owned).collect::<Vec<_>>())
        .collect()
}

// ------------------------------------------------------------- shapes

fn gate() -> RoutineGate {
    RoutineGate {
        script: RoutineScript::Argv { program: "/usr/local/bin/has-news".into(), args: vec!["--since".into(), "1h".into()], cwd: None },
        runs_on: RoutineRunsOn::ProjectDefault,
        timeout_ms: None,
        mode: GateMode::Output,
        env_keys: Vec::new(),
        env_secrets: Default::default(),
        integration_poll: None,
    }
}

fn turn(text: &str) -> RoutineDoes {
    RoutineDoes::Turn { text: text.into(), thread: None, role: None, to: RoutineTarget::NewThread, model: None, harness: None, effort: None, speed: None }
}

/// A script the hub runs: what it does wakes no thread.
fn script(content: &str) -> RoutineDoes {
    RoutineDoes::Script {
        script: RoutineScript::Inline { interpreter: "bash".into(), content: content.into() },
        runs_on: RoutineRunsOn::ProjectDefault,
        timeout_ms: None,
        env_keys: Vec::new(),
        env_secrets: Default::default(),
        on_error: None,
    }
}

/// A project routine the member made, with a gate or none.
fn routine_in(w: &mut World, project: &ProjectId, name: &str, when: RoutineWhen, does: RoutineDoes, gate: Option<RoutineGate>) -> RoutineId {
    let id: RoutineId = made(&w.ok(
        w.member(),
        Command::RoutineCreate(RoutineCreate {
            id: None,
            scope: Scope::Project { project: project.clone() },
            name: name.into(),
            note: String::new(),
            reads: None,
            when,
            does,
            settings: RoutineSettings::default(),
            gate,
        }),
    ));
    let row = routine(w, &id);
    assert_eq!((row.state, row.last_active_at), (RoutineState::On, None), "on, and nothing done yet");
    id
}

/// An hourly gated routine that wakes an agent when its gate says go.
fn gated_hourly(w: &mut World, project: &ProjectId, name: &str) -> RoutineId {
    routine_in(w, project, name, RoutineWhen::Every { interval: HOUR }, turn("Read the news."), Some(gate()))
}

/// A gated routine run only when asked, that runs a script.
fn gated_script(w: &mut World, project: &ProjectId, name: &str) -> RoutineId {
    routine_in(w, project, name, RoutineWhen::Manual, script("sync.sh"), Some(gate()))
}

/// A project with open work and nothing going on, "Disable when inactive"
/// on (the default).
fn quiet_world() -> (World, ProjectId) {
    let mut w = World::new();
    let quiet = w.project("Quiet");
    w.outcome(&quiet, "Someday");
    assert!(project_row(&w, &quiet).settings.hive_check_in_skip_when_inactive);
    (w, quiet)
}

// ------------------------------------------------------------- the hub

fn gate_says(w: &mut World, id: &RoutineId, evaluation: GateEvaluation) -> Applied {
    let run = routine(w, id).running.expect("a run waits on its gate").run;
    w.hub(Command::HubRoutineGateFinished(RoutineGateFinished { run, evaluation, gate_ms: 40, node: None, infra: false })).expect("the gate's end is taken")
}

/// Its gate ends in an error its node or the hub caused (asleep, offline,
/// a restart), as the hub says it: `infra`.
fn gate_failed_for_its_node(w: &mut World, id: &RoutineId) -> Applied {
    let run = routine(w, id).running.expect("a run waits on its gate").run;
    let evaluation = GateEvaluation::Error { message: "its gate could not run: its node is asleep".into() };
    w.hub(Command::HubRoutineGateFinished(RoutineGateFinished { run, evaluation, gate_ms: 0, node: None, infra: true })).expect("the gate's end is taken")
}

fn skip() -> GateEvaluation {
    GateEvaluation::Skipped { reason: Some("nothing new".into()) }
}

fn gate_error() -> GateEvaluation {
    evaluate_gate_result(GateMode::Output, Some(1), false, "", "Traceback: KeyError 'feed'")
}

fn go() -> GateEvaluation {
    GateEvaluation::Triggered { payload: "3 new posts".into(), truncated: false }
}

/// The member runs a routine now; it waits on its gate.
fn run_now(w: &mut World, id: &RoutineId) {
    w.ok(w.member(), Command::RoutineRunNow(OnRoutine { routine: id.clone() }));
    assert_eq!(routine(w, id).running.and_then(|r| r.stage), Some(RunStage::Gate), "it waits on its gate");
}

/// Run now, and its gate skips it at once.
fn skipped_now(w: &mut World, id: &RoutineId) {
    run_now(w, id);
    gate_says(w, id, skip());
    assert_eq!(last_run(w, id).result, Some(RunResult::Skipped));
}

fn script_ok(w: &mut World, id: &RoutineId) {
    let run = routine(w, id).running.expect("a run waits on its script").run;
    w.hub(Command::HubRoutineScriptFinished(RoutineScriptFinished {
        run,
        exit_code: Some(0),
        timed_out: false,
        duration_ms: 1_200,
        summary: Some("Synced.".into()),
        error: None,
        node: None,
        infra: false,
    }))
    .expect("the script's end is taken");
}

fn wants(thread: &ThreadId) -> Command {
    Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: false, move_up_only_if_queued: false })
}

/// A thread's turn runs what waits in it and ends cleanly.
fn turn_runs_and_ends(w: &mut World, thread: &ThreadId) {
    let started = w.hub(wants(thread)).unwrap();
    assert_eq!(started.output, Output::Started, "{:?}", started.output);
    for message in thread_row(w, thread).queued {
        w.hub(Command::HubQueuedSent(QueuedOne { thread: thread.clone(), message: message.id })).unwrap();
    }
    let turn = thread_row(w, thread).turn;
    w.hub(Command::HubTurnEnd(TurnEnd { thread: thread.clone(), turn, how: HowEnded::Completed, reason: None })).unwrap();
}

/// After `by`, a tick opens no check-in, makes no thread and writes nothing
/// for the project.
fn quiet_after(w: &mut World, project: &ProjectId, by: Millis) -> Vec<Event> {
    let before = project_row(w, project);
    let opened = check_ins(w, project).len();
    w.pass(by);
    let events = w.tick();
    assert!(checked_in(&events).is_empty(), "{events:?}");
    assert!(events_of(&events, EventKind::ThreadCreated).is_empty(), "{events:?}");
    assert_eq!(check_ins(w, project).len(), opened, "no check-in opened");
    assert_eq!(project_row(w, project).rev, before.rev, "nothing written for it");
    events
}

fn stays_quiet(w: &mut World, project: &ProjectId, times: usize) {
    for _ in 0..times {
        quiet_after(w, project, 10 * MINUTE);
    }
}

/// Ten-minute ticks, each quiet, until the routine's schedule fires its
/// gate: quiet on that tick too.
fn gates_quietly(w: &mut World, project: &ProjectId, id: &RoutineId) {
    for _ in 0..7 {
        let events = quiet_after(w, project, 10 * MINUTE);
        if let Some(open) = routine(w, id).running {
            assert_eq!(open.stage, Some(RunStage::Gate), "it waits on its gate");
            assert_eq!(events_of(&events, EventKind::RoutineGateDue).len(), 1, "{events:?}");
            return;
        }
    }
    panic!("its gate never ran");
}

/// The project's check-in this tick opened: its whole text, then its turn
/// ran and ended cleanly, so it is archived.
fn opens_and_settles(w: &mut World, project: &ProjectId) -> String {
    let events = w.tick();
    let beat = checked_in(&events);
    assert_eq!(beat.len(), 1, "{events:?}");
    assert_eq!(beat[0].detail["opened"], true, "{:?}", beat[0].detail);
    let id: ThreadId = serde_json::from_value(beat[0].detail["thread"].clone()).unwrap();
    let thread = thread_row(w, &id);
    assert_eq!(thread.project.as_ref(), Some(project));
    let lines = told_lines(&thread);
    assert!(lines.first().is_some_and(|l| l.starts_with(DIGEST_HEAD)), "the digest first: {lines:?}");
    assert_eq!(lines[1..], [CHECK_IN_LINE]);
    let text = thread.queued.iter().map(|m| m.text.clone()).collect::<Vec<_>>().join("\n");
    turn_runs_and_ends(w, &id);
    assert_eq!(thread_row(w, &id).state, ThreadState::Archived);
    text
}

// ------------------------------------------------------------- 1. skips

/// Hours of clean gate skips keep the check-in asleep: they are counted
/// (`skips_today`, `last_skip_at`) but are no activity (`last_active_at`).
#[test]
fn clean_gate_skips_keep_the_check_in_asleep() {
    let (mut w, quiet) = quiet_world();
    let news = gated_hourly(&mut w, &quiet, "News");
    for n in 1..=3u32 {
        gates_quietly(&mut w, &quiet, &news);
        let out = gate_says(&mut w, &news, skip());
        assert_eq!(events_of(&out.events, EventKind::RunSkipped).len(), 1);
        let row = routine(&w, &news);
        assert_eq!((row.runs, row.skips_today, row.last_skip_at, row.last_active_at), (0, n, Some(w.now), None), "skip {n}");
        assert!(row.last_started.is_some_and(|at| at > START), "it did start: its gate ran");
    }
    assert!(w.now - START > 2 * HOUR, "skips well past half an hour");
    stays_quiet(&mut w, &quiet, 3);
    assert!(check_ins(&w, &quiet).is_empty(), "never woken");
}

// ------------------------------------------------------------- 2. in flight

/// A gate still checking is no run yet: the check-in sleeps on while it
/// checks, and after it skips.
#[test]
fn a_gate_still_checking_does_not_wake_the_check_in() {
    let (mut w, quiet) = quiet_world();
    let news = gated_hourly(&mut w, &quiet, "News");
    gates_quietly(&mut w, &quiet, &news);
    // Ten more minutes, its gate still checking (cut only past its stage's
    // bound): still quiet.
    stays_quiet(&mut w, &quiet, 1);
    let row = routine(&w, &news);
    assert_eq!(row.running.as_ref().and_then(|r| r.stage), Some(RunStage::Gate), "still checking");
    assert_eq!(row.last_active_at, None);
    assert_eq!(last_run(&w, &news).result, None, "its run has not ended");
    gate_says(&mut w, &news, skip());
    stays_quiet(&mut w, &quiet, 2);
    assert!(check_ins(&w, &quiet).is_empty(), "never woken");
}

// ------------------------------------------------------------- 3. go, error

/// A gate that lets a run through, and one that fails, each wake the
/// check-in once (a failure named in its digest); clean skips after them
/// wake nothing more.
#[test]
fn a_gate_that_triggers_or_fails_wakes_the_check_in_and_later_skips_do_not() {
    let (mut w, quiet) = quiet_world();
    let news = routine_in(&mut w, &quiet, "News", RoutineWhen::Manual, turn("Read the news."), Some(gate()));
    stays_quiet(&mut w, &quiet, 1);

    // Triggered: activity at once, before its run ends.
    w.pass(MINUTE);
    run_now(&mut w, &news);
    assert_eq!(routine(&w, &news).last_active_at, None, "not while its gate checks");
    gate_says(&mut w, &news, go());
    assert_eq!(routine(&w, &news).last_active_at, Some(w.now), "let through by its gate");
    let thread = run_threads(&w, &news).pop().expect("it woke an agent");
    turn_runs_and_ends(&mut w, &thread.id);
    w.pass(9 * MINUTE);
    let text = opens_and_settles(&mut w, &quiet);
    assert!(!text.contains("Failed routines"), "{text}");
    for _ in 0..2 {
        w.pass(MINUTE);
        skipped_now(&mut w, &news);
    }
    stays_quiet(&mut w, &quiet, 2);

    // Its gate fails: activity, and a failing routine in the digest.
    w.pass(MINUTE);
    run_now(&mut w, &news);
    gate_says(&mut w, &news, gate_error());
    let run = last_run(&w, &news);
    assert_eq!(run.result, Some(RunResult::Failed));
    assert!(matches!(run.outcome, Some(RoutineRunOutcome::Error { stage: RoutineErrorStage::Gate, .. })));
    assert_eq!((routine(&w, &news).last_active_at, routine(&w, &news).failures), (Some(w.now), 1));
    w.pass(9 * MINUTE);
    let text = opens_and_settles(&mut w, &quiet);
    assert!(text.contains(&format!("Failed routines: News `{news}`")), "{text}");
    for _ in 0..2 {
        w.pass(MINUTE);
        skipped_now(&mut w, &news);
    }
    stays_quiet(&mut w, &quiet, 2);
    assert_eq!(check_ins(&w, &quiet).len(), 2, "once for each");
}

// ------------------------------------------------------------- 4. real, then skips

/// A real run (ok, failed or missed) after the last check-in still wakes
/// the next one though clean skips came after it and its gate is checking
/// again: its newest run is no longer the real one, `last_active_at` is.
#[test]
fn a_real_run_followed_by_clean_skips_still_wakes_the_check_in() {
    for real in [RunResult::Ok, RunResult::Failed, RunResult::Missed] {
        let (mut w, quiet) = quiet_world();
        let sync = gated_script(&mut w, &quiet, "Sync");
        stays_quiet(&mut w, &quiet, 1);

        w.pass(MINUTE);
        match real {
            RunResult::Ok => {
                run_now(&mut w, &sync);
                gate_says(&mut w, &sync, go());
                assert_eq!(routine(&w, &sync).running.and_then(|r| r.stage), Some(RunStage::Script));
                w.pass(MINUTE);
                script_ok(&mut w, &sync);
            }
            RunResult::Failed => {
                run_now(&mut w, &sync);
                gate_says(&mut w, &sync, gate_error());
            }
            _ => {
                w.hub(Command::HubRunMissed(RunMissed { routine: sync.clone(), why: "the hub was down".into() })).unwrap();
            }
        }
        assert_eq!(last_run(&w, &sync).result, Some(real), "{real:?}");
        let t1 = w.now;
        assert_eq!(routine(&w, &sync).last_active_at, Some(t1), "{real:?}");

        // Clean skips after it, then its gate checking again.
        for _ in 0..2 {
            w.pass(MINUTE);
            skipped_now(&mut w, &sync);
        }
        w.pass(MINUTE);
        run_now(&mut w, &sync);
        assert_eq!(routine(&w, &sync).last_active_at, Some(t1), "skips leave it be: {real:?}");
        assert_eq!(last_run(&w, &sync).result, None, "its newest run is the gate checking");

        w.pass(4 * MINUTE);
        opens_and_settles(&mut w, &quiet);
        // Its gate skips; nothing more.
        gate_says(&mut w, &sync, skip());
        stays_quiet(&mut w, &quiet, 2);
    }
}

// ------------------------------------------------------------- 5. wiki review

fn wiki_write(project: &ProjectId) -> WikiWrite {
    WikiWrite {
        project: Some(project.clone()),
        slug: "architecture".into(),
        title: Some("The architecture".into()),
        summary: Some("How the parts fit".into()),
        body: "Parts.".into(),
        ..Default::default()
    }
}

/// A Wiki review's (or a check-in's) turn runs and ends cleanly.
fn review_done(w: &mut World, thread: &ThreadId) {
    w.ok(Actor::Hub, wants(thread));
    let row = thread_row(w, thread);
    for message in &row.queued {
        w.ok(Actor::Hub, Command::HubQueuedSent(QueuedOne { thread: thread.clone(), message: message.id.clone() }));
    }
    w.ok(Actor::Hub, Command::HubTurnEnd(TurnEnd { thread: thread.clone(), turn: row.turn, how: HowEnded::Completed, reason: None }));
}

fn settle_check_in(w: &mut World, project: &ProjectId) {
    let Some(id) = project_row(w, project).check_in else { return };
    let thread = thread_row(w, &id);
    if thread.state != ThreadState::Archived && !thread.queued.is_empty() {
        review_done(w, &id);
    }
}

/// The review this tick started, if one did, run to its end.
fn review_slot(w: &mut World, project: &ProjectId) -> bool {
    let events = w.tick();
    let started = events_of(&events, EventKind::WikiReviewStarted);
    assert!(started.len() <= 1, "{events:?}");
    let Some(started) = started.first() else {
        settle_check_in(w, project);
        return false;
    };
    let thread: ThreadId = serde_json::from_value(started.detail["thread"].clone()).unwrap();
    review_done(w, &thread);
    settle_check_in(w, project);
    true
}

/// A scheduled Wiki review that skips an inactive project skips one whose
/// only routine news is clean gate skips (and a gate still checking at its
/// slot); a gate that fails, or lets a run through, is news.
#[test]
fn a_wiki_review_sleeps_through_clean_skips_and_wakes_on_a_gate_that_triggers_or_fails() {
    let mut w = World::new();
    let p = w.project("Engineering");
    let me = w.member();
    w.ok(me.clone(), Command::WikiWrite(wiki_write(&p)));
    w.ok(me, Command::WikiReviewScheduleSet(WikiReviewScheduleSet { project: p.clone(), cadence: Some(WikiReviewCadence::Every1h), skip_when_inactive: None, incremental_debounce_mins: None, max_context_tokens: None, warm_compact: None, warm_compact_over: None }));
    let sched: WikiReviewSchedule = w.store.find(p.as_str()).unwrap().unwrap();
    assert!(sched.skip_when_inactive, "on by default");
    w.pass(HOUR);
    assert!(review_slot(&mut w, &p), "the first scheduled review always runs");
    let sync = gated_script(&mut w, &p, "Sync");

    // Clean skips, and its gate checking at the slot: skipped.
    w.pass(20 * MINUTE);
    skipped_now(&mut w, &sync);
    w.pass(20 * MINUTE);
    skipped_now(&mut w, &sync);
    w.pass(15 * MINUTE);
    run_now(&mut w, &sync);
    w.pass(5 * MINUTE);
    assert!(!review_slot(&mut w, &p), "clean skips are nothing new");
    assert_eq!(routine(&w, &sync).running.and_then(|r| r.stage), Some(RunStage::Gate), "still checking at the slot");
    gate_says(&mut w, &sync, skip());

    // Its gate fails: the next slot runs.
    w.pass(10 * MINUTE);
    run_now(&mut w, &sync);
    gate_says(&mut w, &sync, gate_error());
    w.pass(50 * MINUTE);
    assert!(review_slot(&mut w, &p), "a failed gate is news");

    // Clean skips alone again: skipped.
    w.pass(30 * MINUTE);
    skipped_now(&mut w, &sync);
    w.pass(30 * MINUTE);
    assert!(!review_slot(&mut w, &p), "clean skips are nothing new");

    // Its gate lets a run through: the next slot runs, skips after it or not.
    w.pass(10 * MINUTE);
    run_now(&mut w, &sync);
    gate_says(&mut w, &sync, go());
    script_ok(&mut w, &sync);
    w.pass(10 * MINUTE);
    skipped_now(&mut w, &sync);
    w.pass(40 * MINUTE);
    assert!(review_slot(&mut w, &p), "a run its gate let through is news");
    let sched: WikiReviewSchedule = w.store.find(p.as_str()).unwrap().unwrap();
    assert_eq!(sched.runs, 3);
}

// ------------------------------------------------------------- 6. tick order

/// The digest's `Due:` line.
fn due_line(text: &str) -> String {
    text.lines().find(|l| l.trim_start().starts_with("Due: ")).unwrap_or_else(|| panic!("no Due line: {text}")).to_owned()
}

/// The tick fires due routines before it checks in. After a restart, a
/// routine long overdue rolls on first, so the digest says when it is due
/// next, never how overdue it was; a gate left checking across the restart
/// is cut first, so the digest names it failing. An idle project whose
/// overdue gated routine only starts checking stays quiet on that tick.
#[test]
fn the_tick_rolls_due_routines_on_before_it_checks_in() {
    // Checking in every interval: the digest on the tick after a restart.
    let (mut w, busy) = quiet_world();
    let news = gated_hourly(&mut w, &busy, "News");
    w.ok(
        w.member(),
        Command::ProjectSetHiveHeartbeat(ProjectSetHiveHeartbeat { project: busy.clone(), minutes: None, skip_when_inactive: Some(false) }),
    );
    w.pass(3 * HOUR + 30 * MINUTE);
    let text = opens_and_settles(&mut w, &busy);
    let row = routine(&w, &news);
    assert_eq!(row.next_at, Some(w.now + 30 * MINUTE), "rolled on to its next slot");
    assert_eq!(row.running.and_then(|r| r.stage), Some(RunStage::Gate), "fired on this tick");
    assert!(text.contains(&format!("routine News `{news}` due in 30m00s")), "{text}");
    assert!(!due_line(&text).contains("overdue"), "{text}");

    // Idle, the same: its gate starts checking, and nothing wakes.
    let (mut w, quiet) = quiet_world();
    let news = gated_hourly(&mut w, &quiet, "News");
    stays_quiet(&mut w, &quiet, 1);
    let events = quiet_after(&mut w, &quiet, 3 * HOUR + 20 * MINUTE);
    assert_eq!(events_of(&events, EventKind::RoutineGateDue).len(), 1, "{events:?}");
    let row = routine(&w, &news);
    assert_eq!((row.next_at, row.last_active_at), (Some(w.now + 30 * MINUTE), None));
    stays_quiet(&mut w, &quiet, 1);

    // A gate left checking across a restart: cut, then the check-in.
    let (mut w, quiet) = quiet_world();
    let news = gated_hourly(&mut w, &quiet, "News");
    gates_quietly(&mut w, &quiet, &news);
    w.pass(3 * HOUR + 30 * MINUTE);
    let text = opens_and_settles(&mut w, &quiet);
    let row = routine(&w, &news);
    assert_eq!((row.failures, row.last_active_at), (1, Some(w.now)), "cut on this tick, before the check-in");
    let all = runs(&w, &news);
    assert_eq!(all[all.len() - 2].result, Some(RunResult::Failed), "the stalled gate was cut");
    assert!(text.contains(&format!("Failed routines: News `{news}`")), "{text}");
    assert!(text.contains(&format!("routine News `{news}` due in 30m00s")), "{text}");
    assert!(!due_line(&text).contains("overdue"), "{text}");
}

// ------------------------------------------------------------- 7. upgrade

/// Rows written before `last_active_at` was kept: a routine with no gate
/// whose `last_started` is since the last check-in still wakes it (its
/// runs let go of); a gated one whose newest run is a clean skip does not.
#[test]
fn routines_from_before_the_upgrade_read_as_they_should() {
    let dir = std::env::temp_dir().join(format!("pill-check-in-routine-skips-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let mut w = World::with(pill_record::SqliteStore::open(&path).unwrap());
    let old = w.project("Old sync");
    w.outcome(&old, "Someday");
    let gated = w.project("Old gate");
    w.outcome(&gated, "Someday");
    let sync = routine_in(&mut w, &old, "Nightly sync", RoutineWhen::Every { interval: 7 * DAY }, turn("Sync."), None);
    let news = gated_script(&mut w, &gated, "News");
    stays_quiet(&mut w, &old, 1);

    // As the old hub left them: the ungated run ended, its run let go of,
    // and neither routine keeping `last_active_at`.
    w.pass(MINUTE);
    let run: RunId = made(&w.hub(Command::HubRunStarted(RunStart { id: None, routine: sync.clone(), asked: false, cause: None })).unwrap());
    w.hub(Command::HubRunEnded(RunEnd { run, result: RunResult::Ok, counts: RunCounts::default(), summary: String::new(), error: None, items: Vec::new(), position: None }))
        .unwrap();
    skipped_now(&mut w, &news);
    let raw = rusqlite::Connection::open(&path).unwrap();
    for id in [sync.as_str(), news.as_str()] {
        raw.execute("UPDATE r_routine SET body = json_remove(body, '$.last_active_at') WHERE id = ?", [id]).unwrap();
    }
    raw.execute("UPDATE r_run SET gone = 1 WHERE json_extract(body, '$.routine') = ?", [sync.as_str()]).unwrap();
    drop(raw);
    let (s, n) = (routine(&w, &sync), routine(&w, &news));
    assert_eq!((s.last_active_at, n.last_active_at), (None, None));
    assert!(s.last_started.is_some_and(|at| at == w.now) && n.last_started.is_some_and(|at| at == w.now));
    assert_eq!(last_run(&w, &news).result, Some(RunResult::Skipped));

    w.pass(9 * MINUTE);
    let events = w.tick();
    let woke: Vec<ProjectId> = checked_in(&events).iter().map(|e| e.row.id.parse().unwrap()).collect();
    assert_eq!(woke, std::slice::from_ref(&old), "the ungated one wakes; the gated one sleeps: {events:?}");
    assert!(check_ins(&w, &gated).is_empty());
    let opened: ThreadId = serde_json::from_value(checked_in(&events)[0].detail["thread"].clone()).unwrap();
    turn_runs_and_ends(&mut w, &opened);
    stays_quiet(&mut w, &gated, 2);
    let _ = std::fs::remove_dir_all(&dir);
}

// ------------------------------------------------------------- 8. infra-only failures

/// A run its gate failed only for its node's or the hub's sake: kept
/// `failed` and marked `infra`, counted against nothing, and no activity.
fn failed_for_its_node(w: &World, id: &RoutineId, failures: u32, active: Option<Millis>) {
    let run = last_run(w, id);
    assert_eq!(run.result, Some(RunResult::Failed));
    assert!(run.infra, "{run:?}");
    let row = routine(w, id);
    assert_eq!((row.failures, row.last_active_at), (failures, active), "{row:?}");
    assert_eq!(row.running, None, "its run has ended");
}

/// A gate whose node sleeps, slot after slot, wakes neither the Hive's
/// check-in nor a scheduled Wiki review: its failures are its node's, not
/// its own.
#[test]
fn infra_only_gate_failures_keep_the_check_in_and_the_wiki_review_asleep() {
    // The Hive's check-in.
    let (mut w, quiet) = quiet_world();
    let news = gated_hourly(&mut w, &quiet, "News");
    for _ in 0..3 {
        gates_quietly(&mut w, &quiet, &news);
        let out = gate_failed_for_its_node(&mut w, &news);
        assert!(events_of(&out.events, EventKind::ThreadCreated).is_empty(), "nobody is woken for it: {:?}", out.events);
        failed_for_its_node(&w, &news, 0, None);
        assert_eq!(routine(&w, &news).state, RoutineState::On);
    }
    assert!(w.now - START > 2 * HOUR, "failures well past half an hour");
    stays_quiet(&mut w, &quiet, 3);
    assert!(check_ins(&w, &quiet).is_empty(), "never woken");

    // A scheduled Wiki review.
    let mut w = World::new();
    let p = w.project("Engineering");
    let me = w.member();
    w.ok(me.clone(), Command::WikiWrite(wiki_write(&p)));
    w.ok(me, Command::WikiReviewScheduleSet(WikiReviewScheduleSet { project: p.clone(), cadence: Some(WikiReviewCadence::Every1h), skip_when_inactive: None, incremental_debounce_mins: None, max_context_tokens: None, warm_compact: None, warm_compact_over: None }));
    w.pass(HOUR);
    assert!(review_slot(&mut w, &p), "the first scheduled review always runs");
    let sync = gated_script(&mut w, &p, "Sync");
    for _ in 0..3 {
        w.pass(20 * MINUTE);
        run_now(&mut w, &sync);
        gate_failed_for_its_node(&mut w, &sync);
        failed_for_its_node(&w, &sync, 0, None);
        w.pass(40 * MINUTE);
        assert!(!review_slot(&mut w, &p), "a sleeping node is nothing new");
    }
    let sched: WikiReviewSchedule = w.store.find(p.as_str()).unwrap().unwrap();
    assert_eq!(sched.runs, 1, "only the first review ran");
}

/// Real activity since the last check-in still wakes the next one though a
/// failure for its node's sake came after it: an infra-only failure never
/// masks what came before.
#[test]
fn real_activity_then_an_infra_only_failure_still_wakes_the_check_in() {
    for real_failure in [false, true] {
        let (mut w, quiet) = quiet_world();
        let sync = gated_script(&mut w, &quiet, "Sync");
        stays_quiet(&mut w, &quiet, 1);
        let beat = w.now;

        w.pass(MINUTE);
        run_now(&mut w, &sync);
        if real_failure {
            gate_says(&mut w, &sync, gate_error());
            assert!(!last_run(&w, &sync).infra, "its own failure");
        } else {
            gate_says(&mut w, &sync, go());
            w.pass(MINUTE);
            script_ok(&mut w, &sync);
        }
        let (t1, failures) = (w.now, u32::from(real_failure));
        assert_eq!(routine(&w, &sync).last_active_at, Some(t1));

        // Its node sleeps: its newest run is an infra-only failure.
        w.pass(MINUTE);
        run_now(&mut w, &sync);
        gate_failed_for_its_node(&mut w, &sync);
        failed_for_its_node(&w, &sync, failures, Some(t1));

        w.pass(beat + 10 * MINUTE - w.now);
        opens_and_settles(&mut w, &quiet);
        // More of them alone: quiet again.
        for _ in 0..2 {
            w.pass(MINUTE);
            run_now(&mut w, &sync);
            gate_failed_for_its_node(&mut w, &sync);
            failed_for_its_node(&w, &sync, failures, Some(t1));
        }
        stays_quiet(&mut w, &quiet, 2);
        assert_eq!(check_ins(&w, &quiet).len(), 1, "real_failure {real_failure}");
    }
}

/// A gate that fails for its own sake is no infra failure: it counts, is
/// activity, and wakes the check-in. One the hub says failed for its node's
/// sake but that came past its stage's cut counts as a stalled run does.
#[test]
fn a_gates_own_failure_and_a_late_infra_one_past_its_cut_still_wake_the_check_in() {
    // Its own failure.
    let (mut w, quiet) = quiet_world();
    let news = gated_script(&mut w, &quiet, "News");
    stays_quiet(&mut w, &quiet, 1);
    w.pass(MINUTE);
    run_now(&mut w, &news);
    gate_says(&mut w, &news, gate_error());
    let run = last_run(&w, &news);
    assert_eq!((run.result, run.infra), (Some(RunResult::Failed), false));
    assert_eq!(serde_json::to_value(&run).unwrap().get("infra"), None, "left out when false");
    assert_eq!((routine(&w, &news).failures, routine(&w, &news).last_active_at), (1, Some(w.now)));
    w.pass(9 * MINUTE);
    let text = opens_and_settles(&mut w, &quiet);
    assert!(text.contains(&format!("Failed routines: News `{news}`")), "{text}");

    // Infra, but past its gate's cut (no tick between to cut it first).
    let (mut w, quiet) = quiet_world();
    let news = gated_script(&mut w, &quiet, "News");
    stays_quiet(&mut w, &quiet, 1);
    w.pass(MINUTE);
    run_now(&mut w, &news);
    w.pass(SCRIPT_TIMEOUT_MAX_MS as Millis + 3 * MINUTE);
    gate_failed_for_its_node(&mut w, &news);
    let run = last_run(&w, &news);
    assert_eq!((run.result, run.infra), (Some(RunResult::Failed), false), "cut: it counts whatever ended it");
    let row = routine(&w, &news);
    assert_eq!((row.failures, row.last_active_at), (1, Some(w.now)));
    let text = opens_and_settles(&mut w, &quiet);
    assert!(text.contains(&format!("Failed routines: News `{news}`")), "{text}");
}

// ------------------------------------------------------------- 9. abandon, turns, test

/// A run abandoned (its routine turned off while its gate ran) is activity.
#[test]
fn an_abandoned_run_wakes_the_check_in() {
    let (mut w, quiet) = quiet_world();
    let sync = gated_script(&mut w, &quiet, "Sync");
    stays_quiet(&mut w, &quiet, 1);
    w.pass(MINUTE);
    run_now(&mut w, &sync);
    w.ok(w.member(), Command::RoutineTurnOff(OnRoutine { routine: sync.clone() }));
    assert_eq!(routine(&w, &sync).last_active_at, None, "turned off, its gate still checking");
    w.pass(MINUTE);
    gate_says(&mut w, &sync, go());
    let run = last_run(&w, &sync);
    assert_eq!((run.result, run.infra), (Some(RunResult::Missed), false), "{run:?}");
    assert!(run.summary.contains("nothing more was done"), "{}", run.summary);
    let row = routine(&w, &sync);
    assert_eq!((row.state, row.running.clone(), row.last_active_at), (RoutineState::Off, None, Some(w.now)));
    w.pass(8 * MINUTE);
    opens_and_settles(&mut w, &quiet);
}

/// The thread a run's turn went to takes it and ends `how`, its message
/// handed to its node first, as the hub does.
fn routine_turn_ends(w: &mut World, thread: &ThreadId, how: HowEnded) {
    if thread_row(w, thread).state != ThreadState::Running {
        w.hub(wants(thread)).unwrap();
    }
    let row = thread_row(w, thread);
    assert_eq!(row.state, ThreadState::Running, "{row:?}");
    if let Some(took) = row.may_take().map(str::to_owned) {
        w.hub(Command::HubQueuedSent(QueuedOne { thread: thread.clone(), message: took })).unwrap();
    }
    let reason = (how != HowEnded::Completed).then(|| "the model's provider was unreachable".to_owned());
    w.hub(Command::HubTurnEnd(TurnEnd { thread: thread.clone(), turn: row.turn.clone(), how, reason })).unwrap();
}

/// A run's turn that fails, and its retry that recovers the run, are each
/// activity (`on_turn_ended`).
#[test]
fn a_runs_turn_failing_and_recovering_each_wake_the_check_in() {
    let (mut w, quiet) = quiet_world();
    let does = RoutineDoes::Turn { text: "Look over the night.".into(), thread: None, role: None, to: RoutineTarget::SameThread, model: None, harness: None, effort: None, speed: None };
    let inbox = routine_in(&mut w, &quiet, "Inbox", RoutineWhen::Manual, does, None);
    stays_quiet(&mut w, &quiet, 1);

    // It sends its turn: activity.
    w.pass(MINUTE);
    w.ok(w.member(), Command::RoutineRunNow(OnRoutine { routine: inbox.clone() }));
    let run = last_run(&w, &inbox);
    assert_eq!((run.result, run.outcome.clone()), (Some(RunResult::Ok), Some(RoutineRunOutcome::Triggered)));
    let at = routine(&w, &inbox).last_thread.expect("the thread it sent to");
    w.pass(9 * MINUTE);
    opens_and_settles(&mut w, &quiet);

    // Its turn fails: its run fails, and that is activity.
    w.pass(MINUTE);
    routine_turn_ends(&mut w, &at, HowEnded::Failed);
    let failed = w.store.find::<Run>(run.id.as_str()).unwrap().unwrap();
    assert_eq!((failed.result, failed.infra), (Some(RunResult::Failed), false));
    let row = routine(&w, &inbox);
    assert_eq!((row.failures, row.last_active_at), (1, Some(w.now)), "the turn's failure is activity");
    w.pass(9 * MINUTE);
    opens_and_settles(&mut w, &quiet);

    // Put back and retried, it completes: its run recovers, and that is
    // activity too.
    w.pass(MINUTE);
    let folded = SteerFolded { front: true, failed: true, ..SteerFolded::plain(at.clone(), "Look over the night.".into(), Actor::Routine { routine: inbox.clone() }, Vec::new(), None) };
    w.hub(Command::HubSteerFolded(folded)).unwrap();
    w.pass(MINUTE);
    routine_turn_ends(&mut w, &at, HowEnded::Completed);
    let recovered = w.store.find::<Run>(run.id.as_str()).unwrap().unwrap();
    assert_eq!(recovered.result, Some(RunResult::Ok), "{recovered:?}");
    let row = routine(&w, &inbox);
    assert_eq!((row.failures, row.last_active_at), (0, Some(w.now)), "the recovery is activity");
    w.pass(8 * MINUTE);
    opens_and_settles(&mut w, &quiet);
}

/// A gated routine in test is active from its run's start
/// (`row.gate.is_none() || test`): its gate is never run, and its run ends
/// `test` at once, saying what it would have done.
#[test]
fn a_gated_run_in_test_is_activity_from_its_start() {
    let (mut w, quiet) = quiet_world();
    let sync = gated_script(&mut w, &quiet, "Sync");
    w.ok(w.member(), Command::RoutineTest(OnRoutine { routine: sync.clone() }));
    assert_eq!(routine(&w, &sync).state, RoutineState::Test);
    stays_quiet(&mut w, &quiet, 1);

    w.pass(MINUTE);
    let out = w.ok(w.member(), Command::RoutineRunNow(OnRoutine { routine: sync.clone() }));
    assert!(events_of(&out.events, EventKind::RoutineGateDue).is_empty(), "a test run never runs its gate: {:?}", out.events);
    let run = last_run(&w, &sync);
    assert_eq!((run.result, run.infra), (Some(RunResult::Test), false), "{run:?}");
    assert!(run.summary.starts_with("A test run: it would have run its gate first"), "{}", run.summary);
    let row = routine(&w, &sync);
    assert_eq!((row.running.clone(), row.last_started, row.last_active_at), (None, Some(w.now), Some(w.now)), "{row:?}");
    assert_eq!((row.runs, row.failures), (0, 0), "a test run counts for nothing");
    w.pass(9 * MINUTE);
    opens_and_settles(&mut w, &quiet);
}
