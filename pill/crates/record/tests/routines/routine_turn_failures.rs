//! A routine that sends turns is judged by how its turns end, not by the
//! send alone (B134b): a run that queued its turn does not start failures
//! in a row over; the routine's own turn failing fails its run and counts
//! once per run, however often its message is put back; three in a row
//! turn an on routine off and ask; a retry that completes recovers the run.
//! A turn cut short says nothing yet, and nobody else's turn in the thread
//! counts against the routine.
//!
//! Run with `cargo test -p pill-record --test routines routine_turn_failures::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

/// A routine the member made that sends its turn to the same thread each
/// run, and runs only when asked.
fn same_thread_routine(w: &mut World, name: &str) -> RoutineId {
    let does = RoutineDoes::Turn { text: "Look over the night.".into(), thread: None, role: None, to: RoutineTarget::SameThread, model: None, harness: None, effort: None, speed: None };
    let create = RoutineCreate { id: None, scope: Scope::Workspace, name: name.into(), note: String::new(), reads: None, when: RoutineWhen::Manual, does, settings: RoutineSettings::default(), gate: None };
    made(&w.ok(w.member(), Command::RoutineCreate(create)))
}

fn routine(w: &World, id: &RoutineId) -> Routine {
    w.store.find::<Routine>(id.as_str()).unwrap().unwrap()
}

fn thread(w: &World, id: &ThreadId) -> Thread {
    w.store.find::<Thread>(id.as_str()).unwrap().unwrap()
}

fn run_row(w: &World, id: &RunId) -> Run {
    w.store.find::<Run>(id.as_str()).unwrap().unwrap()
}

fn last_run(w: &World, id: &RoutineId) -> Run {
    let mut all: Vec<Run> = w.store.all::<Run>().unwrap().into_iter().filter(|r| &r.routine == id).collect();
    all.sort_by_key(|r| (r.started, r.id.to_string()));
    all.pop().expect("a run")
}

/// A run asked for now (a minute after the last, as a routine may start no
/// sooner): the run, ended once its turn was sent, and its thread.
fn run_now(w: &mut World, id: &RoutineId) -> (RunId, ThreadId) {
    w.pass(2 * MINUTE);
    w.ok(w.member(), Command::RoutineRunNow(OnRoutine { routine: id.clone() }));
    let run = last_run(w, id);
    assert_eq!((run.result, run.outcome.clone()), (Some(RunResult::Ok), Some(RoutineRunOutcome::Triggered)), "the run sent its turn");
    let thread = routine(w, id).last_thread.expect("the thread it sent to");
    (run.id, thread)
}

/// The thread's turn takes what waits for it, started if it is not
/// running yet.
fn its_turn(w: &mut World, id: &ThreadId) -> Thread {
    if thread(w, id).state != ThreadState::Running {
        w.ok(Actor::Hub, Command::HubTurnWanted(TurnWanted { thread: id.clone(), person_waiting: false, move_up_only_if_queued: false }));
    }
    let row = thread(w, id);
    assert_eq!(row.state, ThreadState::Running, "{row:?}");
    row
}

/// Ends the thread's running turn `how`, its message handed to its node
/// first, as the hub does. The events the end made.
fn turn_over(w: &mut World, id: &ThreadId, how: HowEnded) -> Vec<Event> {
    let row = thread(w, id);
    if let Some(took) = row.may_take().map(str::to_owned) {
        w.hub(Command::HubQueuedSent(QueuedOne { thread: id.clone(), message: took })).unwrap();
    }
    let reason = (how != HowEnded::Completed).then(|| "the model's provider was unreachable".to_owned());
    w.hub(Command::HubTurnEnd(TurnEnd { thread: id.clone(), turn: row.turn.clone(), how, reason })).unwrap().events
}

/// What the hub puts back at the head of the queue when a turn failed
/// before its harness answered (`keep_unanswered`): the same words, from
/// the same sender, under a `failed-` id.
fn put_back(w: &mut World, id: &ThreadId, routine: &RoutineId) {
    let folded = SteerFolded { front: true, failed: true, ..SteerFolded::plain(id.clone(), "Look over the night.".into(), Actor::Routine { routine: routine.clone() }, Vec::new(), None) };
    w.hub(Command::HubSteerFolded(folded)).unwrap();
}

/// Ends the thread's running turn as failed with `reason`, its message
/// handed to its node first.
fn fails_with(w: &mut World, id: &ThreadId, reason: &str) {
    let row = thread(w, id);
    if let Some(took) = row.may_take().map(str::to_owned) {
        w.hub(Command::HubQueuedSent(QueuedOne { thread: id.clone(), message: took })).unwrap();
    }
    w.hub(Command::HubTurnEnd(TurnEnd { thread: id.clone(), turn: row.turn.clone(), how: HowEnded::Failed, reason: Some(reason.into()) })).unwrap();
}

/// What the hub's runner does when a turn fails before its harness
/// answered (`fail_turn` → `keep_unanswered`): the message is handed, put
/// back at the head while the turn still runs, and only then is the turn
/// ended.
fn fails_as_the_runner_does(w: &mut World, id: &ThreadId, routine: &RoutineId) {
    let row = thread(w, id);
    assert_eq!(row.state, ThreadState::Running);
    if let Some(took) = row.may_take().map(str::to_owned) {
        w.hub(Command::HubQueuedSent(QueuedOne { thread: id.clone(), message: took })).unwrap();
    }
    put_back(w, id, routine);
    assert_eq!(thread(w, id).state, ThreadState::Running, "put back while its turn still runs");
    w.hub(Command::HubTurnEnd(TurnEnd { thread: id.clone(), turn: row.turn.clone(), how: HowEnded::Failed, reason: Some("Not logged in".into()) })).unwrap();
}

fn failed_at_turn(run: &Run) -> bool {
    run.result == Some(RunResult::Failed) && matches!(run.outcome, Some(RoutineRunOutcome::Error { stage: RoutineErrorStage::Turn, .. }))
}

// ------------------------------------------------------------ in a row

#[test]
fn three_failed_turns_in_a_row_count_and_turn_the_routine_off_with_an_ask() {
    let mut w = World::new();
    let id = same_thread_routine(&mut w, "Night sweep");
    for n in 1..=ROUTINE_FAILURES_ASK {
        let (run, at) = run_now(&mut w, &id);
        // The send alone starts nothing over.
        assert_eq!(routine(&w, &id).failures, n - 1, "run {n}: the send left failures in a row as they were");
        let row = its_turn(&mut w, &at);
        assert_eq!(row.turn_by, Some(Actor::Routine { routine: id.clone() }));
        assert_eq!(row.turn_routine_run.as_ref(), Some(&run), "run {n}: the turn is its run's");
        let events = turn_over(&mut w, &at, HowEnded::Failed);
        let ran = run_row(&w, &run);
        assert!(failed_at_turn(&ran), "run {n}: {ran:?}");
        assert!(ran.error.as_deref().is_some_and(|e| e.contains("unreachable")), "{:?}", ran.error);
        let row = routine(&w, &id);
        assert_eq!(row.failures, n, "run {n}");
        assert_eq!(row.runs, n, "a run is counted once, when it was sent");
        assert!(events_of(&events, EventKind::RunEnded).iter().any(|e| e.row.id == run.as_str()), "the run's end is told again");
        if n < ROUTINE_FAILURES_ASK {
            assert_eq!(row.state, RoutineState::On, "run {n}");
            assert!(events_of(&events, EventKind::RoutineTurnedOff).is_empty());
        } else {
            assert_eq!(row.state, RoutineState::Off, "three in a row turn it off");
            assert_eq!((row.next_at, row.pending.is_none()), (None, true));
            assert_eq!(events_of(&events, EventKind::RoutineTurnedOff).len(), 1);
        }
    }
    let asks: Vec<Ask> = w.store.all::<Ask>().unwrap();
    let ask = asks.iter().find(|a| a.title.contains("failed 3 runs in a row")).expect("asked to turn it on again");
    assert!(ask.title.starts_with("Night sweep"), "{}", ask.title);
    // Turned on again, it starts over.
    w.ok(w.member(), Command::RoutineTurnOn(OnRoutine { routine: id.clone() }));
    assert_eq!(routine(&w, &id).failures, 0);
}

#[test]
fn a_completed_turn_starts_failures_in_a_row_over_and_the_send_alone_never_does() {
    let mut w = World::new();
    let id = same_thread_routine(&mut w, "Inbox");
    for n in 1..=2 {
        let (_, at) = run_now(&mut w, &id);
        its_turn(&mut w, &at);
        turn_over(&mut w, &at, HowEnded::Failed);
        assert_eq!(routine(&w, &id).failures, n);
    }
    let (run, at) = run_now(&mut w, &id);
    assert_eq!(routine(&w, &id).failures, 2, "not reset when the turn is only sent");
    its_turn(&mut w, &at);
    turn_over(&mut w, &at, HowEnded::Completed);
    let row = routine(&w, &id);
    assert_eq!((row.failures, row.state), (0, RoutineState::On));
    let ran = run_row(&w, &run);
    assert_eq!((ran.result, ran.outcome), (Some(RunResult::Ok), Some(RoutineRunOutcome::Triggered)));
}

// ----------------------------------------------------- put back, again

#[test]
fn a_put_back_message_failing_again_counts_its_run_once() {
    let mut w = World::new();
    let id = same_thread_routine(&mut w, "Backups");
    let (run, at) = run_now(&mut w, &id);
    its_turn(&mut w, &at);
    turn_over(&mut w, &at, HowEnded::Failed);
    assert_eq!(routine(&w, &id).failures, 1);
    put_back(&mut w, &at, &id);
    let row = thread(&w, &at);
    assert!(row.queued[0].id.starts_with("failed-"), "{:?}", row.queued);
    assert_eq!(row.routine_runs.get(&row.queued[0].id), Some(&run), "the message put back is still its run's");
    for again in 1..=3 {
        let row = its_turn(&mut w, &at);
        assert_eq!(row.turn_routine_run.as_ref(), Some(&run), "try {again}");
        turn_over(&mut w, &at, HowEnded::Failed);
        assert_eq!(routine(&w, &id).failures, 1, "try {again}: one run failed, once");
        assert_eq!(routine(&w, &id).state, RoutineState::On, "never three in a row for one run");
        assert!(failed_at_turn(&run_row(&w, &run)));
        put_back(&mut w, &at, &id);
    }
}

#[test]
fn a_put_back_message_that_completes_recovers_its_run() {
    let mut w = World::new();
    let id = same_thread_routine(&mut w, "Digest");
    let (first, at) = run_now(&mut w, &id);
    its_turn(&mut w, &at);
    turn_over(&mut w, &at, HowEnded::Failed);
    let (second, _) = run_now(&mut w, &id);
    its_turn(&mut w, &at);
    turn_over(&mut w, &at, HowEnded::Failed);
    assert_eq!(routine(&w, &id).failures, 2);
    put_back(&mut w, &at, &id);
    let row = its_turn(&mut w, &at);
    assert_eq!(row.turn_routine_run.as_ref(), Some(&second));
    let events = turn_over(&mut w, &at, HowEnded::Completed);
    assert_eq!(routine(&w, &id).failures, 0, "it went well after all");
    let ran = run_row(&w, &second);
    assert_eq!((ran.result, ran.error.clone(), ran.outcome.clone()), (Some(RunResult::Ok), None, Some(RoutineRunOutcome::Triggered)), "{ran:?}");
    assert!(events_of(&events, EventKind::RunEnded).iter().any(|e| e.row.id == second.as_str()));
    assert!(failed_at_turn(&run_row(&w, &first)), "the earlier run's own turn still failed");
}

// ------------------------------------------- cut short, and others' turns

#[test]
fn a_turn_cut_short_counts_nothing_and_its_carry_on_stays_the_runs() {
    let mut w = World::new();
    let id = same_thread_routine(&mut w, "Sweep");
    let (run, at) = run_now(&mut w, &id);
    let row = its_turn(&mut w, &at);
    w.hub(Command::HubTurnCut(TurnCut { thread: at.clone(), turn: row.turn.clone().unwrap(), reason: "its node went down".into() })).unwrap();
    assert_eq!(routine(&w, &id).failures, 0, "an interrupted turn says nothing yet");
    assert_eq!(run_row(&w, &run).result, Some(RunResult::Ok));
    // The carry-on goes on as the cut turn: the routine's, for its run.
    let row = its_turn(&mut w, &at);
    assert_eq!(row.turn_by, Some(Actor::Routine { routine: id.clone() }));
    assert_eq!(row.turn_routine_run.as_ref(), Some(&run));
    turn_over(&mut w, &at, HowEnded::Failed);
    assert_eq!(routine(&w, &id).failures, 1);
    assert!(failed_at_turn(&run_row(&w, &run)));
}

#[test]
fn the_members_turn_in_the_routines_thread_never_counts_against_it() {
    let mut w = World::new();
    let id = same_thread_routine(&mut w, "Standup");
    let (run, at) = run_now(&mut w, &id);
    its_turn(&mut w, &at);
    turn_over(&mut w, &at, HowEnded::Failed);
    assert_eq!(routine(&w, &id).failures, 1);
    // The member writes in it: his turn is no run's.
    w.ok(w.member(), Command::ThreadSend(ThreadText { thread: at.clone(), text: "What happened?".into(), mentions: Vec::new(), execution_target: None, draft: None }));
    let row = its_turn(&mut w, &at);
    assert!(matches!(row.turn_by, Some(Actor::Member { .. })), "{:?}", row.turn_by);
    assert_eq!(row.turn_routine_run, None, "a member's turn is no routine run's");
    turn_over(&mut w, &at, HowEnded::Failed);
    assert_eq!(routine(&w, &id).failures, 1, "his failed turn is not the routine's");
    let row = its_turn_if_waiting(&mut w, &at);
    assert!(row.is_none_or(|r| r.turn_routine_run.is_none()));
    // And his completed one recovers nothing of the routine's.
    w.ok(w.member(), Command::ThreadSend(ThreadText { thread: at.clone(), text: "Try again.".into(), mentions: Vec::new(), execution_target: None, draft: None }));
    its_turn(&mut w, &at);
    turn_over(&mut w, &at, HowEnded::Completed);
    assert_eq!(routine(&w, &id).failures, 1);
    assert!(failed_at_turn(&run_row(&w, &run)));
}

/// The thread's turn, when something still waits for one.
fn its_turn_if_waiting(w: &mut World, id: &ThreadId) -> Option<Thread> {
    if thread(w, id).queued.is_empty() {
        return None;
    }
    Some(its_turn(w, id))
}

#[test]
fn a_routine_that_files_tasks_still_starts_over_on_each_run() {
    let mut w = World::new();
    let ops = w.project("Ops");
    let _hive = w.hive(&ops);
    let does = RoutineDoes::Turn { text: "File the weekly review.".into(), thread: None, role: None, to: RoutineTarget::NewTask { outcome: None }, model: None, harness: None, effort: None, speed: None };
    let create = RoutineCreate { id: None, scope: Scope::Project { project: ops.clone() }, name: "Weekly review".into(), note: String::new(), reads: None, when: RoutineWhen::Manual, does, settings: RoutineSettings::default(), gate: None };
    let id: RoutineId = made(&w.ok(w.member(), Command::RoutineCreate(create)));
    // A failed run before it (as the hub ends one).
    w.pass(2 * MINUTE);
    w.hub(Command::HubRunStarted(RunStart { id: None, routine: id.clone(), asked: true, cause: None })).unwrap();
    let going = routine(&w, &id).running.expect("a run going").run;
    w.hub(Command::HubRunEnded(RunEnd { run: going, result: RunResult::Failed, counts: RunCounts::default(), summary: String::new(), error: Some("it broke".into()), items: Vec::new(), position: None })).unwrap();
    assert_eq!(routine(&w, &id).failures, 1);
    w.pass(2 * MINUTE);
    w.ok(w.member(), Command::RoutineRunNow(OnRoutine { routine: id.clone() }));
    let ran = last_run(&w, &id);
    assert_eq!(ran.result, Some(RunResult::Ok), "{ran:?}");
    assert_eq!(routine(&w, &id).failures, 0, "a task filed is the run gone well");
}

// ------------------------------------- Step 4: the paths around the spec

#[test]
fn a_message_put_back_at_the_head_without_failing_stays_its_runs() {
    // The runner's `requeue-parked`: front, not failed.
    let mut w = World::new();
    let id = same_thread_routine(&mut w, "Parked");
    let (run, at) = run_now(&mut w, &id);
    let row = its_turn(&mut w, &at);
    if let Some(took) = row.may_take().map(str::to_owned) {
        w.hub(Command::HubQueuedSent(QueuedOne { thread: at.clone(), message: took })).unwrap();
    }
    let folded = SteerFolded { front: true, failed: false, ..SteerFolded::plain(at.clone(), "Look over the night.".into(), Actor::Routine { routine: id.clone() }, Vec::new(), None) };
    w.hub(Command::HubSteerFolded(folded)).unwrap();
    let row = thread(&w, &at);
    assert!(row.queued[0].id.starts_with("folded-"), "{:?}", row.queued);
    assert_eq!(row.routine_runs.get(&row.queued[0].id), Some(&run), "the message put back is still its run's");
    w.hub(Command::HubTurnEnd(TurnEnd { thread: at.clone(), turn: row.turn.clone(), how: HowEnded::Failed, reason: Some("parked".into()) })).unwrap();
    assert_eq!(routine(&w, &id).failures, 1);
    let row = its_turn(&mut w, &at);
    assert_eq!(row.turn_routine_run.as_ref(), Some(&run));
    turn_over(&mut w, &at, HowEnded::Failed);
    assert_eq!(routine(&w, &id).failures, 1, "the same run, failed again, counts once");
}

#[test]
fn put_back_before_the_turn_ends_as_the_runner_does_counts_its_run_once() {
    let mut w = World::new();
    let id = same_thread_routine(&mut w, "Ordered");
    let (run, at) = run_now(&mut w, &id);
    its_turn(&mut w, &at);
    fails_as_the_runner_does(&mut w, &at, &id);
    assert_eq!(routine(&w, &id).failures, 1);
    assert!(failed_at_turn(&run_row(&w, &run)));
    let row = thread(&w, &at);
    assert_eq!(row.routine_runs.get(&row.queued[0].id), Some(&run), "mapped while its turn still ran");
    for again in 1..=2 {
        let row = its_turn(&mut w, &at);
        assert_eq!(row.turn_routine_run.as_ref(), Some(&run), "try {again}");
        fails_as_the_runner_does(&mut w, &at, &id);
        assert_eq!(routine(&w, &id).failures, 1, "try {again}: one run, once");
        assert_eq!(routine(&w, &id).state, RoutineState::On);
    }
}

#[test]
fn a_routines_message_with_no_run_known_counts_once_when_on_and_never_in_test() {
    // A message queued before runs were kept with their messages: the
    // routine's, with no entry in `routine_runs`.
    let mut w = World::new();
    let id = same_thread_routine(&mut w, "Old sweep");
    let at = w.thread(None, "Older thread");
    let unmapped = |w: &mut World| {
        let folded = SteerFolded { front: true, failed: false, ..SteerFolded::plain(at.clone(), "Look over the night.".into(), Actor::Routine { routine: id.clone() }, Vec::new(), None) };
        w.hub(Command::HubSteerFolded(folded)).unwrap();
        assert!(thread(w, &at).routine_runs.is_empty(), "no run known for it");
    };
    unmapped(&mut w);
    let row = its_turn(&mut w, &at);
    assert_eq!((row.turn_by.clone(), row.turn_routine_run.clone()), (Some(Actor::Routine { routine: id.clone() }), None));
    turn_over(&mut w, &at, HowEnded::Failed);
    assert_eq!(routine(&w, &id).failures, 1, "on: it counts as a run of its own");
    // In test, nothing counts.
    w.ok(w.member(), Command::RoutineTest(OnRoutine { routine: id.clone() }));
    assert_eq!(routine(&w, &id).state, RoutineState::Test);
    unmapped(&mut w);
    its_turn(&mut w, &at);
    turn_over(&mut w, &at, HowEnded::Failed);
    assert_eq!(routine(&w, &id).failures, 1, "a routine in test counts nothing");
}

#[test]
fn a_long_turn_failure_is_cut_as_every_runs_error_is() {
    let mut w = World::new();
    let id = same_thread_routine(&mut w, "Verbose");
    let (run, at) = run_now(&mut w, &id);
    its_turn(&mut w, &at);
    let reason = format!("provider said: {}", "é".repeat(4_000));
    fails_with(&mut w, &at, &reason);
    let ran = run_row(&w, &run);
    let error = ran.error.clone().expect("its error");
    assert!(error.len() <= ROUTINE_ERROR_MAX, "{} bytes", error.len());
    assert!(error.starts_with("its turn failed: provider said: "), "{}", &error[..40]);
    let Some(RoutineRunOutcome::Error { stage: RoutineErrorStage::Turn, message }) = &ran.outcome else { panic!("{:?}", ran.outcome) };
    assert!(message.len() <= ROUTINE_ERROR_MAX, "{} bytes", message.len());
    assert_eq!(message, &error);
}

/// A turn the hub could not place where it was to run (a machine or a sandbox
/// provider it inherits from the workspace, kept since for a sealed project,
/// or revoked) fails its run in the hub's words, which name it: kept on the
/// run, in the history of its end and in the ask that it keeps failing by no
/// name, for every thread that sees the routine reads those. One its work is
/// still told of is named, on the run.
#[test]
fn a_turn_refused_where_it_was_to_run_names_it_nowhere_its_run_is_read() {
    const TAKEN: &str = "SECRET vault";
    for at in ["a machine", "a sandbox provider"] {
        for since in [None, Some("sealed"), Some("revoked")] {
            if (at, since) == ("a sandbox provider", Some("revoked")) {
                continue;
            }
            let told = format!("{at}, {since:?}");
            let mut w = World::new();
            let member = w.member();
            let says = |w: &mut World, name: &str, args: serde_json::Value| w.ok(member.clone(), serde_json::from_value(serde_json::json!({ "name": name, "args": args })).unwrap());
            let vault = w.project("Vault");
            let sealed: CompartmentId = made(&says(&mut w, "compartment.create", serde_json::json!({ "name": "Client A", "sealed": true })));
            says(&mut w, "project.set_compartment", serde_json::json!({ "project": vault, "compartment": sealed }));
            let (kept, target) = if at == "a machine" {
                let node: NodeId = made(&says(&mut w, "node.pair", serde_json::json!({ "name": TAKEN, "public_key": format!("sha256:{:064x}", 7) })));
                let place = w.store.all::<Place>().unwrap().into_iter().find(|p| p.node.as_ref() == Some(&node)).expect("its place").id;
                says(&mut w, "place.update", serde_json::json!({ "place": place, "name": TAKEN }));
                (serde_json::json!({ "kind": "place", "place": place }), format!("node:{node}"))
            } else {
                says(&mut w, "sandbox_provider.add", serde_json::json!({ "kind": "custom", "plugin": "/opt/lab", "name": TAKEN, "fields": {} }));
                let lab = w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().sandbox_providers[0].id.clone();
                (serde_json::json!({ "kind": "sandbox_provider", "provider": lab }), format!("sandbox:{lab}"))
            };
            let starts_there = |w: &mut World| drop(says(w, "workspace.set_target", serde_json::json!({ "target": target })));
            if since == Some("sealed") {
                // Kept for the vault's work alone; the routine's runs at the
                // other machine, till new runs are set to start here.
                says(&mut w, "node.pair", serde_json::json!({ "name": "Desk", "public_key": format!("sha256:{:064x}", 8) }));
                let reach = Reach { projects: ProjectReach::Only { projects: vec![vault.clone()] }, ..Reach::nowhere() };
                says(&mut w, "reach.set", serde_json::json!({ "target": kept, "reach": reach, "force": true }));
            } else {
                starts_there(&mut w);
            }
            let id = same_thread_routine(&mut w, "Night sweep");
            for _ in 1..ROUTINE_FAILURES_ASK {
                let (_, thread) = run_now(&mut w, &id);
                its_turn(&mut w, &thread);
                turn_over(&mut w, &thread, HowEnded::Failed);
            }
            // The last before it is asked about: let in, then placed nowhere.
            let (run, thread) = run_now(&mut w, &id);
            let row = its_turn(&mut w, &thread);
            match since {
                Some("sealed") => starts_there(&mut w),
                Some(_) => drop(says(&mut w, "node.revoke", serde_json::json!({ "node": target.strip_prefix("node:").unwrap() }))),
                None => {}
            }
            // As `pill_hub::targets::place_classified` says it.
            let said = format!("{TAKEN} does not reach this work: set who may use it in Places first, or choose another (set as where new runs start: change it there)");
            if let Some(took) = row.may_take().map(str::to_owned) {
                w.hub(Command::HubQueuedSent(QueuedOne { thread: thread.clone(), message: took })).unwrap();
            }
            let over = w.hub(Command::HubTurnEnd(TurnEnd { thread: thread.clone(), turn: row.turn.clone(), how: HowEnded::Failed, reason: Some(said) })).unwrap();
            // The turn's own end is its thread's to read, not the run's.
            let events: Vec<Event> = over.events.into_iter().filter(|e| e.kind != EventKind::TurnEnded).collect();
            let ran = run_row(&w, &run);
            assert!(failed_at_turn(&ran), "{told}: {ran:?}");
            let error = ran.error.clone().expect("its error");
            assert_eq!(error.contains(TAKEN), since.is_none(), "{told}: {error}");
            assert!(error.starts_with("its turn failed: ") && !error.contains("sbx_") && !error.contains("nod_"), "{told}: {error}");
            let Some(RoutineRunOutcome::Error { message, .. }) = &ran.outcome else { panic!("{told}: {:?}", ran.outcome) };
            assert_eq!(message, &error, "{told}");
            assert_eq!(routine(&w, &id).state, RoutineState::Off, "{told}");
            let asks = serde_json::to_string(&w.store.all::<Ask>().unwrap()).unwrap();
            assert!(asks.contains("its turn failed"), "{told}: asked about: {asks}");
            if since.is_some() {
                assert!(!asks.contains(TAKEN) && !serde_json::to_string(&events).unwrap().contains(TAKEN), "{told}: {asks} {events:?}");
            }
        }
    }
}

// ------------------------------------------ parked for its sandbox, given up

/// #44807 P1-1: the routine's own turn ended for now (parked for its cloud
/// sandbox) says nothing yet; given up past its time to live
/// (`hub.turn_abandoned`), it fails its run and counts once.
#[test]
fn a_routine_turn_parked_then_given_up_fails_its_run_once() {
    let mut w = World::new();
    let id = same_thread_routine(&mut w, "Parked sweep");
    let (run, at) = run_now(&mut w, &id);
    let row = its_turn(&mut w, &at);
    let turn = row.turn.clone().expect("its turn");
    turn_over(&mut w, &at, HowEnded::Interrupted);
    assert_eq!(routine(&w, &id).failures, 0, "a turn ended for now says nothing yet");
    assert!(!failed_at_turn(&run_row(&w, &run)));

    let abandon = |w: &mut World| w.hub(Command::HubTurnAbandoned(TurnAbandoned { thread: at.clone(), turn: turn.clone(), reason: "its sandbox stayed away too long".into() })).unwrap();
    let given = abandon(&mut w);
    assert_eq!(given.output, Output::Done);
    let ran = run_row(&w, &run);
    assert!(failed_at_turn(&ran), "{ran:?}");
    assert!(ran.error.as_deref().is_some_and(|e| e.contains("stayed away too long")), "{:?}", ran.error);
    assert_eq!(routine(&w, &id).failures, 1);
    assert!(events_of(&given.events, EventKind::RunEnded).iter().any(|e| e.row.id == run.as_str()), "the run's end is told again");

    // Told again: skipped, counted once.
    assert!(matches!(abandon(&mut w).output, Output::Skipped { .. }));
    assert_eq!(routine(&w, &id).failures, 1);
}

/// #44807 Review 2 Minor 2, #52850 Minor 1: the routine's own turn cut
/// (`hub.turn_cut`), its carry-on's turn is still the routine's, for the
/// same run; that turn ended for now as its machine went away, its pickup
/// parked for that machine, says nothing yet either. Given up past its time
/// to live (`hub.turn_abandoned`), the carry-on's turn fails the run the cut
/// one was for, and counts once.
#[test]
fn a_routine_turn_whose_pickup_waited_for_its_machine_in_vain_fails_its_run_once() {
    let mut w = World::new();
    let id = same_thread_routine(&mut w, "Machine sweep");
    let (run, at) = run_now(&mut w, &id);
    let cut = its_turn(&mut w, &at).turn.expect("its turn");
    w.hub(Command::HubTurnCut(TurnCut { thread: at.clone(), turn: cut.clone(), reason: "its harness crashed".into() })).unwrap();
    // The carry-on's turn: another turn, the routine's, for the same run.
    let row = its_turn(&mut w, &at);
    let turn = row.turn.clone().expect("the carry-on's turn");
    assert_ne!(turn, cut, "a turn of its own");
    assert_eq!((row.turn_by.as_ref(), row.turn_routine_run.as_ref()), (Some(&Actor::Routine { routine: id.clone() }), Some(&run)), "carried from the cut turn");
    turn_over(&mut w, &at, HowEnded::Interrupted);
    assert_eq!(thread(&w, &at).last_turn.map(|last| (last.turn, last.how)), Some((turn.clone(), HowEnded::Interrupted)));
    assert_eq!(routine(&w, &id).failures, 0, "a turn cut to be picked up says nothing yet");
    assert!(!failed_at_turn(&run_row(&w, &run)));

    let abandon = |w: &mut World, turn: &TurnId| w.hub(Command::HubTurnAbandoned(TurnAbandoned { thread: at.clone(), turn: turn.clone(), reason: "its machine stayed away too long".into() })).unwrap();
    assert!(matches!(abandon(&mut w, &cut).output, Output::Skipped { .. }), "the cut turn is no longer the thread's last");
    assert_eq!(routine(&w, &id).failures, 0);
    let given = abandon(&mut w, &turn);
    assert_eq!(given.output, Output::Done);
    let ran = run_row(&w, &run);
    assert!(failed_at_turn(&ran), "{ran:?}");
    assert!(ran.error.as_deref().is_some_and(|e| e.contains("its machine stayed away too long")), "{:?}", ran.error);
    assert_eq!(routine(&w, &id).failures, 1);
    let ended = events_of(&given.events, EventKind::TurnEnded);
    assert!(ended.iter().any(|e| e.detail["how"] == "failed"), "its turn's end told again, failed: {ended:?}");
    assert!(events_of(&given.events, EventKind::RunEnded).iter().any(|e| e.row.id == run.as_str()), "the run's end is told again");

    assert!(matches!(abandon(&mut w, &turn).output, Output::Skipped { .. }), "told again: skipped");
    assert_eq!(routine(&w, &id).failures, 1, "counted once");
}
