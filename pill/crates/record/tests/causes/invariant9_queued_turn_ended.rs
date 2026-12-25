//! Invariant 9 for a turn's end: a `thread.turn_ended` is judged by the
//! turn that ended, never by the turn the thread ran before it.
//!
//! A routine's turn queued on a thread people share, interrupted or edited
//! away before it started, ends as that run's: its `thread.turn_ended`
//! says the routine (`routine`), and sets no routine off, whoever stopped
//! it. One written before it said so is judged by its `thread.queued`,
//! which did. A member's turn queued after a routine's ended is his: what
//! stops it before it started sets routines off, also when the hub writes
//! it. A turn that started goes by its `thread.turn_started` and what came
//! into it since.
//!
//! Run with `cargo test -p pill-record --test causes invariant9_queued_turn_ended::`.

use crate::common;

use std::sync::{Arc, Mutex};

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::{Said, SqliteStore, Transcripts};

// ------------------------------------------------------------- the world

/// The messages members sent, as a transcript would have them.
#[derive(Clone, Default)]
struct Sent(Arc<Mutex<Vec<(ThreadId, u64, Said)>>>);

impl Sent {
    fn say(&self, thread: &ThreadId, seq: u64, member: &MemberId, text: &str) {
        self.0.lock().unwrap().push((thread.clone(), seq, Said { member: member.clone(), text: text.into(), at: None }));
    }
}

impl Transcripts for Sent {
    fn message(&self, thread: &ThreadId, seq: u64) -> Option<Said> {
        self.0.lock().unwrap().iter().find(|(t, s, _)| t == thread && *s == seq).map(|(_, _, said)| said.clone())
    }
}

/// A folder of its own for a test's record, removed when it ends.
struct TempDir(std::path::PathBuf);

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

struct Ops {
    /// Kept for as long as the test runs: the record lives in it.
    _dir: TempDir,
    path: std::path::PathBuf,
    sent: Sent,
    ops: ProjectId,
    hive: ThreadId,
    /// A thread of the project whose turn takes the office's one slot, so
    /// whoever wants a turn after it waits in the queue.
    holder: ThreadId,
}

/// A project whose threads run only at a place with room for one, its
/// record on disk (so a test may rewrite an event as an older record kept
/// it) and its members' messages in a transcript.
fn world(name: &str) -> (World, Ops) {
    let dir = std::env::temp_dir().join(format!("pill-inv9-turn-ended-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let sent = Sent::default();
    let mut w = World::with(SqliteStore::open(&path).unwrap().with_transcripts(Box::new(sent.clone())));
    let ops = w.project("Ops");
    let hive = w.hive(&ops);
    let office = w.place("The office machine", 1);
    w.ok(
        w.member(),
        Command::ProjectSetPlaces(ProjectSetPlaces { project: ops.clone(), threads: Some(vec![PlaceSwitch { place: office, on: true }]), jobs: None, job_box: None }),
    );
    let holder = w.thread(Some(&ops), "Holds the office");
    (w, Ops { _dir: TempDir(dir), path, sent, ops, hive, holder })
}

fn thread_row(w: &World, thread: &ThreadId) -> Thread {
    w.store.find::<Thread>(thread.as_str()).unwrap().unwrap()
}

/// A routine of the project that posts into `shared`, a thread people
/// work in.
fn poster_into(w: &mut World, project: &ProjectId, shared: &ThreadId) -> RoutineId {
    let create = RoutineCreate {
        id: None,
        scope: Scope::Project { project: project.clone() },
        name: "Morning post".into(),
        note: String::new(),
        reads: None,
        when: RoutineWhen::Manual,
        does: RoutineDoes::Turn { text: "Post the summary.".into(), thread: None, role: None, to: RoutineTarget::Thread { thread: shared.clone() }, model: None, harness: None, effort: None, speed: None },
        settings: RoutineSettings::default(),
        gate: None,
    };
    made(&w.ok(w.member(), Command::RoutineCreate(create)))
}

/// A routine of the project that turns in a thread of its own, run once:
/// its thread.
fn routine_thread(w: &mut World, project: &ProjectId) -> ThreadId {
    let create = RoutineCreate {
        id: None,
        scope: Scope::Project { project: project.clone() },
        name: "Maker".into(),
        note: String::new(),
        reads: None,
        when: RoutineWhen::Manual,
        does: RoutineDoes::Turn { text: "Post the summary.".into(), thread: None, role: None, to: RoutineTarget::SameThread, model: None, harness: None, effort: None, speed: None },
        settings: RoutineSettings::default(),
        gate: None,
    };
    let maker: RoutineId = made(&w.ok(w.member(), Command::RoutineCreate(create)));
    w.ok(w.member(), Command::RoutineRunNow(OnRoutine { routine: maker.clone() }));
    w.store
        .all::<Thread>()
        .unwrap()
        .into_iter()
        .find(|t| matches!(&t.origin, ThreadOrigin::Routine { routine, .. } if routine == &maker))
        .expect("its thread")
        .id
}

fn wants(thread: &ThreadId) -> Command {
    Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: false, move_up_only_if_queued: false })
}

/// The member writes to `thread`.
fn says(w: &mut World, thread: &ThreadId, text: &str) {
    w.ok(w.member(), Command::ThreadSend(ThreadText { thread: thread.clone(), text: text.into(), mentions: Vec::new(), execution_target: None, draft: None }));
}

/// A thread on a turn that took the member's own message.
fn on_his_turn(w: &mut World, thread: &ThreadId) {
    says(w, thread, "Keep going");
    assert_eq!(w.hub(wants(thread)).unwrap().output, Output::Started, "{thread} starts at once");
    let row = thread_row(w, thread);
    assert!(matches!((&row.state, &row.turn_by), (ThreadState::Running, Some(Actor::Member { .. }))), "{row:?}");
}

/// Ends the turn a thread runs, its message taken: what the hub wrote.
fn turn_over(w: &mut World, thread: &ThreadId) -> Applied {
    if let Some(took) = thread_row(w, thread).may_take().map(str::to_owned) {
        w.hub(Command::HubQueuedSent(QueuedOne { thread: thread.clone(), message: took })).unwrap();
    }
    w.hub(Command::HubTurnEnded(OnThread { thread: thread.clone() })).unwrap()
}

/// The one `thread.turn_ended` a command wrote of `thread`: the event.
fn turn_ended(applied: &Applied, thread: &ThreadId, what: &str) -> Event {
    let row = RowRef::new(RowKind::Thread, thread.as_str());
    let found: Vec<&Event> = applied.events.iter().filter(|e| e.kind == EventKind::TurnEnded && e.row == row).collect();
    assert_eq!(found.len(), 1, "{what}: one thread.turn_ended: {:?}", applied.events);
    found[0].clone()
}

/// The one `thread.queued` a command wrote of `thread`: its seq.
fn queued_event(applied: &Applied, thread: &ThreadId, what: &str) -> u64 {
    let row = RowRef::new(RowKind::Thread, thread.as_str());
    let found: Vec<&Event> = applied.events.iter().filter(|e| e.kind == EventKind::ThreadQueued && e.row == row).collect();
    assert_eq!(found.len(), 1, "{what}: one thread.queued: {:?}", applied.events);
    found[0].seq
}

/// `thread` wants a turn while the office is full: its `thread.queued`.
fn waits_for_a_turn(w: &mut World, thread: &ThreadId, what: &str) -> u64 {
    let wanted = w.hub(wants(thread)).unwrap();
    assert!(matches!(wanted.output, Output::Queued { .. }), "{what}: it waits: {:?}", wanted.output);
    queued_event(&wanted, thread, what)
}

/// A shared discussion whose member's turn (turn 1) ran and ended, the
/// office held, and the routine's turn (turn 2) queued on it: the thread,
/// the routine, and turn 2's `thread.queued`.
fn routines_turn_waits(w: &mut World, o: &Ops) -> (ThreadId, RoutineId, u64) {
    let shared = w.discussion(&o.ops, "Shared");
    let poster = poster_into(w, &o.ops, &shared);
    o.sent.say(&shared, 2, &w.owner, "Draft the notes");
    on_his_turn(w, &shared);
    turn_over(w, &shared);
    on_his_turn(w, &o.holder);
    w.ok(w.member(), Command::RoutineRunNow(OnRoutine { routine: poster.clone() }));
    let queued = waits_for_a_turn(w, &shared, "the routine's queued turn");
    let row = thread_row(w, &shared);
    assert_eq!(row.turn_routine.as_ref(), Some(&poster), "the turn that waits is the routine's");
    assert_eq!(row.state, ThreadState::Queued, "it waits");
    (shared, poster, queued)
}

/// A shared discussion whose routine's turn (turn 1) ran and ended, the
/// office held, and the member's turn (turn 2) queued on it: the thread.
fn members_turn_waits_after_a_routines(w: &mut World, o: &Ops) -> ThreadId {
    let shared = w.discussion(&o.ops, "Shared");
    let poster = poster_into(w, &o.ops, &shared);
    o.sent.say(&shared, 2, &w.owner, "Draft the notes");
    w.ok(w.member(), Command::RoutineRunNow(OnRoutine { routine: poster.clone() }));
    assert_eq!(w.hub(wants(&shared)).unwrap().output, Output::Started, "the routine's turn starts at once");
    assert_eq!(thread_row(w, &shared).turn_routine.as_ref(), Some(&poster), "turn 1 is the routine's");
    turn_over(w, &shared);
    on_his_turn(w, &o.holder);
    says(w, &shared, "Your own next step");
    waits_for_a_turn(w, &shared, "the member's queued turn");
    let row = thread_row(w, &shared);
    assert!(row.turn_routine.is_none() && row.state == ThreadState::Queued, "the turn that waits is the member's: {row:?}");
    shared
}

fn interrupt(thread: &ThreadId) -> Command {
    Command::ThreadInterrupt(OnThread { thread: thread.clone() })
}

fn edit(thread: &ThreadId, message: u64) -> Command {
    Command::ThreadEdit(ThreadEdit { thread: thread.clone(), message, text: "Draft the notes for 4.2".into(), version: None })
}

/// `by` stops `thread`'s turn before it started: its `thread.turn_ended`.
fn stopped_before_it_started(w: &mut World, by: Actor, command: Command, thread: &ThreadId, what: &str) -> Event {
    let turn = thread_row(w, thread).turn.clone().expect("a turn waits");
    let applied = w.send(by, command).unwrap_or_else(|e| panic!("{what}: {e:?}"));
    let ended = turn_ended(&applied, thread, what);
    assert_eq!(ended.detail["turn"], serde_json::json!(turn), "{what}: the turn that waited ended");
    assert_eq!(ended.detail["how"], serde_json::json!(HowEnded::Interrupted), "{what}");
    assert_ne!(thread_row(w, thread).state, ThreadState::Running, "{what}: it never started");
    ended
}

// ------------------------------------------------------------ the check

/// A new routine of the workspace on `thread.turn_ended`, set off by event
/// `seq`.
fn trigger(w: &mut World, seq: u64) -> Result<Applied, Rejected> {
    let name = EventKind::TurnEnded.as_str();
    let n = w.store.all::<Routine>().unwrap().len();
    let when = RoutineWhen::On { event: name.into(), filter: None, debounce_ms: Some(1_000), coalesce: true };
    let create = RoutineCreate { id: None, scope: Scope::Workspace, name: format!("Watch {name} {n}"), note: String::new(), reads: None, when, does: RoutineDoes::turn("Look."), settings: RoutineSettings::default(), gate: None };
    let routine: RoutineId = made(&w.ok(w.member(), Command::RoutineCreate(create)));
    w.hub(Command::HubRoutineTriggerEvent(RoutineTriggerEvent {
        routine,
        event: name.into(),
        payload: None,
        cause: Some(seq),
        origin_is_routine: false,
        channel: None,
        labels: Vec::new(),
        state: None,
        actor_kind: None,
    }))
}

/// A run of a new routine of the workspace started with event `seq` as its
/// cause.
fn run_started(w: &mut World, seq: u64) -> Result<Applied, Rejected> {
    let n = w.store.all::<Routine>().unwrap().len();
    let create = RoutineCreate { id: None, scope: Scope::Workspace, name: format!("By hand {n}"), note: String::new(), reads: None, when: RoutineWhen::Manual, does: RoutineDoes::turn("Look."), settings: RoutineSettings::default(), gate: None };
    let routine: RoutineId = made(&w.ok(w.member(), Command::RoutineCreate(create)));
    w.hub(Command::HubRunStarted(RunStart { id: None, routine, asked: false, cause: Some(seq) }))
}

/// Event `seq` is a routine's run's doing: it sets off no routine, refused
/// as such, nor starts a run as its cause.
fn never_sets_off(w: &mut World, seq: u64, what: &str) {
    w.pass(5_000);
    let refused = trigger(w, seq);
    assert!(matches!(refused, Err(Rejected::NotAllowed { .. })), "{what}: thread.turn_ended {seq} sets a routine off: {refused:?}");
    let refused = run_started(w, seq);
    assert!(matches!(refused, Err(Rejected::NotAllowed { .. })), "{what}: thread.turn_ended {seq} starts a run as its cause: {refused:?}");
}

/// Event `seq` is a person's doing: it sets a routine off, and starts a
/// run as its cause.
fn sets_off(w: &mut World, seq: u64, what: &str) {
    w.pass(5_000);
    match trigger(w, seq) {
        Ok(ran) => assert!(matches!(ran.output, Output::Created { .. }), "{what}: thread.turn_ended {seq}: {:?}", ran.output),
        Err(refused) => panic!("{what}: thread.turn_ended {seq} sets off no routine: {refused:?}"),
    }
    match run_started(w, seq) {
        Ok(ran) => assert!(matches!(ran.output, Output::Created { .. }), "{what}: thread.turn_ended {seq}: {:?}", ran.output),
        Err(refused) => panic!("{what}: thread.turn_ended {seq} starts no run as its cause: {refused:?}"),
    }
}

fn says_routine(ended: &Event, routine: &RoutineId, what: &str) {
    assert_eq!(ended.detail["routine"], serde_json::json!(routine), "{what}: its end says the routine: {:?}", ended.detail);
}

fn says_no_routine(ended: &Event, what: &str) {
    assert!(ended.detail.get("routine").is_none_or(|r| r.is_null()), "{what}: its end says no routine: {:?}", ended.detail);
}

/// Rewrites event `seq` as a record written before a turn's end said the
/// routine kept it.
fn as_an_older_record_kept_it(o: &Ops, seq: u64) {
    let raw = rusqlite::Connection::open(&o.path).unwrap();
    let changed = raw.execute("UPDATE events SET detail = json_remove(detail, '$.routine') WHERE seq = ?", [seq as i64]).unwrap();
    assert_eq!(changed, 1, "event {seq} is in the record");
}

// ------------------------- 1. a routine's queued turn, interrupted

#[test]
fn a_routines_queued_turn_interrupted_before_it_starts_never_sets_one_off() {
    for who in ["hub", "member", "hive"] {
        let (mut w, o) = world(&format!("interrupted-{who}"));
        let (shared, poster, _) = routines_turn_waits(&mut w, &o);
        let by = match who {
            "hub" => Actor::Hub,
            "member" => w.member(),
            _ => World::agent(&o.hive),
        };
        let what = format!("the routine's queued turn, interrupted by the {who}");
        let ended = stopped_before_it_started(&mut w, by, interrupt(&shared), &shared, &what);
        says_routine(&ended, &poster, &what);
        never_sets_off(&mut w, ended.seq, &what);
    }
}

// ------------------------------ 2. a routine's queued turn, edited away

#[test]
fn a_routines_queued_turn_edited_away_before_it_starts_never_sets_one_off() {
    let (mut w, o) = world("edited");
    let (shared, poster, _) = routines_turn_waits(&mut w, &o);
    let what = "the routine's queued turn, edited away by the member";
    let member = w.member();
    let ended = stopped_before_it_started(&mut w, member, edit(&shared, 2), &shared, what);
    assert!(thread_row(&w, &shared).turn_routine.is_none(), "{what}: the edit cleared the row's routine");
    says_routine(&ended, &poster, what);
    never_sets_off(&mut w, ended.seq, what);
}

// ------------------- 3. an end written before it said the routine

#[test]
fn a_routines_queued_turn_whose_end_an_older_record_kept_unmarked_never_sets_one_off() {
    for who in ["hub", "member"] {
        let (mut w, o) = world(&format!("older-{who}"));
        let (shared, poster, queued) = routines_turn_waits(&mut w, &o);
        let by = if who == "hub" { Actor::Hub } else { w.member() };
        let what = format!("the routine's queued turn, interrupted by the {who}, its end unmarked");
        let ended = stopped_before_it_started(&mut w, by, interrupt(&shared), &shared, &what);
        says_routine(&ended, &poster, &what);
        as_an_older_record_kept_it(&o, ended.seq);
        let queued_detail: String = rusqlite::Connection::open(&o.path).unwrap().query_row("SELECT detail FROM events WHERE seq = ?", [queued as i64], |r| r.get(0)).unwrap();
        assert!(queued_detail.contains("\"routine\""), "{what}: its thread.queued still says the routine: {queued_detail}");
        never_sets_off(&mut w, ended.seq, &what);
    }
}

// ------------- 4. the member takes a routine's queued turn over

/// The member writes into the Hive discussion while the routine's turn
/// waits there: the waiting turn becomes his (`run::thread_send`), same
/// id, still waiting for the office.
fn taken_over(w: &mut World, shared: &ThreadId) -> TurnId {
    let turn = thread_row(w, shared).turn.clone().expect("a turn waits");
    says(w, shared, "Me first");
    let row = thread_row(w, shared);
    assert_eq!(row.turn.as_ref(), Some(&turn), "the same turn, taken over");
    assert!(row.turn_routine.is_none(), "now the member's: {row:?}");
    assert_eq!(row.state, ThreadState::Queued, "still waiting for the office: {row:?}");
    turn
}

#[test]
fn a_routines_queued_turn_taken_over_and_interrupted_before_it_starts_never_sets_one_off() {
    for who in ["hub", "member"] {
        let (mut w, o) = world(&format!("taken-over-{who}"));
        let (shared, _, _) = routines_turn_waits(&mut w, &o);
        taken_over(&mut w, &shared);
        let by = if who == "hub" { Actor::Hub } else { w.member() };
        let what = format!("the routine's queued turn, taken over by the member and interrupted by the {who}");
        let ended = stopped_before_it_started(&mut w, by, interrupt(&shared), &shared, &what);
        says_no_routine(&ended, &what);
        never_sets_off(&mut w, ended.seq, &what);
    }
}

#[test]
fn a_routines_queued_turn_taken_over_that_ran_as_the_members_sets_routines_off() {
    let (mut w, o) = world("taken-over-ran");
    let (shared, _, _) = routines_turn_waits(&mut w, &o);
    let turn = taken_over(&mut w, &shared);
    let freed = turn_over(&mut w, &o.holder);
    let started: Vec<&Event> = freed.events.iter().filter(|e| e.kind == EventKind::TurnStarted && e.row == RowRef::new(RowKind::Thread, shared.as_str())).collect();
    assert_eq!(started.len(), 1, "the member's turn is let in: {:?}", freed.events);
    assert_eq!(started[0].detail["turn"], serde_json::json!(turn), "the same turn");
    assert!(started[0].detail.get("routine").is_none_or(|r| r.is_null()), "it started as the member's: {:?}", started[0].detail);
    let what = "the member's turn it became, run and ended";
    let ended = turn_ended(&turn_over(&mut w, &shared), &shared, what);
    assert_eq!(ended.detail["turn"], serde_json::json!(turn), "{what}");
    sets_off(&mut w, ended.seq, what);
}

// ----------- 5. a member's queued turn after a routine's prior turn

#[test]
fn a_members_queued_turn_after_a_routines_stopped_before_it_starts_sets_routines_off() {
    for who in ["hub interrupts", "member interrupts", "member edits"] {
        let (mut w, o) = world(&format!("members-{}", who.replace(' ', "-")));
        let shared = members_turn_waits_after_a_routines(&mut w, &o);
        let (by, command) = match who {
            "hub interrupts" => (Actor::Hub, interrupt(&shared)),
            "member interrupts" => (w.member(), interrupt(&shared)),
            _ => (w.member(), edit(&shared, 2)),
        };
        let what = format!("the member's queued turn after the routine's, the {who}");
        let ended = stopped_before_it_started(&mut w, by, command, &shared, &what);
        says_no_routine(&ended, &what);
        sets_off(&mut w, ended.seq, &what);
    }
}

// ------------------------ 6. turns that started, and lineage controls

#[test]
fn a_routines_running_turn_that_ends_never_sets_one_off() {
    let (mut w, o) = world("routine-ran");
    let shared = w.discussion(&o.ops, "Shared");
    let poster = poster_into(&mut w, &o.ops, &shared);
    w.ok(w.member(), Command::RoutineRunNow(OnRoutine { routine: poster.clone() }));
    assert_eq!(w.hub(wants(&shared)).unwrap().output, Output::Started);
    assert_eq!(thread_row(&w, &shared).turn_routine.as_ref(), Some(&poster), "the routine's turn");
    let what = "the routine's turn, run and ended";
    let ended = turn_ended(&turn_over(&mut w, &shared), &shared, what);
    never_sets_off(&mut w, ended.seq, what);
}

#[test]
fn a_members_running_turn_a_routine_asked_into_never_sets_one_off() {
    let (mut w, o) = world("asked-into");
    let its_thread = routine_thread(&mut w, &o.ops);
    // A thread that works, not a discussion with Hive: a question for Hive
    // is an ask, never a peer's question.
    let shared = w.thread(Some(&o.ops), "Shared work");
    on_his_turn(&mut w, &shared);
    let ask = ThreadAskPeer { thread: shared.clone(), text: "Can you file the follow-up?".into(), blocking: false, wait: None };
    w.ok(World::agent(&its_thread), Command::ThreadAskPeer(ask));
    assert!(thread_row(&w, &shared).turn_routine.is_some(), "the routine's question marks the rest of the running turn");
    let what = "the member's turn a routine asked into, ended";
    let ended = turn_ended(&turn_over(&mut w, &shared), &shared, what);
    never_sets_off(&mut w, ended.seq, what);
}

#[test]
fn a_members_running_turn_after_a_routines_sets_routines_off() {
    let (mut w, o) = world("member-ran");
    let shared = w.discussion(&o.ops, "Shared");
    let poster = poster_into(&mut w, &o.ops, &shared);
    w.ok(w.member(), Command::RoutineRunNow(OnRoutine { routine: poster.clone() }));
    assert_eq!(w.hub(wants(&shared)).unwrap().output, Output::Started);
    turn_over(&mut w, &shared);
    on_his_turn(&mut w, &shared);
    let what = "the member's turn after the routine's, ended";
    let ended = turn_ended(&turn_over(&mut w, &shared), &shared, what);
    sets_off(&mut w, ended.seq, what);
}

#[test]
fn a_helper_begun_on_a_routines_turn_interrupted_before_it_starts_never_sets_one_off() {
    let (mut w, o) = world("helper");
    let shared = w.discussion(&o.ops, "Shared");
    let poster = poster_into(&mut w, &o.ops, &shared);
    w.ok(w.member(), Command::RoutineRunNow(OnRoutine { routine: poster.clone() }));
    // The routine's turn takes the office's one slot.
    assert_eq!(w.hub(wants(&shared)).unwrap().output, Output::Started);
    let helper: ThreadId = made(&w.ok(World::agent(&shared), Command::ThreadCreate(new_thread(Some(&o.ops), "Its helper"))));
    assert_eq!(thread_row(&w, &helper).from_routine_turn.as_ref(), Some(&poster));
    // Its own turn takes a member's message, and waits for the office.
    says(&mut w, &helper, "Do the part");
    waits_for_a_turn(&mut w, &helper, "the helper's turn");
    let what = "the helper begun on a routine's turn, interrupted by the hub";
    let ended = stopped_before_it_started(&mut w, Actor::Hub, interrupt(&helper), &helper, what);
    says_no_routine(&ended, what);
    never_sets_off(&mut w, ended.seq, what);
}
