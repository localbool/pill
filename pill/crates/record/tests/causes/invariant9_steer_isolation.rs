//! Invariant 9 at a running turn's edge: what comes to a thread by itself (a
//! peer's question or answer, a board wake, what the hub tells it) goes into
//! the turn it runs only when both are the same routine's run's doing, or
//! both nobody's. Else it waits, marked as its own, for a turn of its own:
//! a clean turn stays clean, and the turn that takes a routine's word is
//! that run's.
//!
//! Two deliver into the turn all the same, and mark it: an answer the turn
//! is held on, and one a wait of the turn read off the queue: marked before
//! the wait answers with it (`hub.peer_reading`), let go once the answer is
//! had (`hub.peer_observed`). So does a steer sent as one (`thread.steer`), kept
//! by `routine_scripts` and `invariant9_approved_job_cause`.
//!
//! Run with `cargo test -p pill-record --test causes invariant9_steer_isolation::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

fn in_project(project: &ProjectId) -> Scope {
    Scope::Project { project: project.clone() }
}

fn thread_row(w: &World, thread: &ThreadId) -> Thread {
    w.store.find::<Thread>(thread.as_str()).unwrap().unwrap()
}

/// A routine of the project that turns in a thread of its own, run once:
/// its thread.
fn routine_thread(w: &mut World, project: &ProjectId) -> (RoutineId, ThreadId) {
    let create = RoutineCreate {
        id: None,
        scope: in_project(project),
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
    let thread = w
        .store
        .all::<Thread>()
        .unwrap()
        .into_iter()
        .find(|t| matches!(&t.origin, ThreadOrigin::Routine { routine, .. } if routine == &maker))
        .expect("its thread")
        .id;
    (maker, thread)
}

fn wants(thread: &ThreadId, person_waiting: bool) -> Command {
    Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting, move_up_only_if_queued: false })
}

/// The member writes to `thread`.
fn says(w: &mut World, thread: &ThreadId, text: &str) {
    w.ok(w.member(), Command::ThreadSend(ThreadText { thread: thread.clone(), text: text.into(), mentions: Vec::new(), execution_target: None, draft: None }));
}

/// A thread on a turn that took the member's own message.
fn on_his_turn(w: &mut World, thread: &ThreadId) {
    says(w, thread, "Keep going");
    assert_eq!(w.hub(wants(thread, true)).unwrap().output, Output::Started, "{thread} starts at once");
    let row = thread_row(w, thread);
    assert!(matches!((&row.state, &row.turn_by), (ThreadState::Running, Some(Actor::Member { .. }))), "{row:?}");
    assert!(row.turn_routine.is_none(), "his turn: {row:?}");
}

/// A thread's turn takes what waits for it: started at once.
fn its_turn(w: &mut World, thread: &ThreadId) -> Thread {
    assert_eq!(w.hub(wants(thread, false)).unwrap().output, Output::Started, "{thread} starts at once");
    thread_row(w, thread)
}

/// Ends the turn a thread runs, its message taken.
fn turn_over(w: &mut World, thread: &ThreadId) {
    if let Some(took) = thread_row(w, thread).may_take().map(str::to_owned) {
        w.hub(Command::HubQueuedSent(QueuedOne { thread: thread.clone(), message: took })).unwrap();
    }
    w.hub(Command::HubTurnEnded(OnThread { thread: thread.clone() })).unwrap();
}

/// A new routine of the workspace on `event`, set off by event `seq`.
fn trigger(w: &mut World, event: EventKind, seq: u64) -> Result<Applied, Rejected> {
    let name = event.as_str();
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

/// Event `seq` is a routine's run's doing: it sets off no routine, refused
/// as such, nor starts a run as its cause.
fn never_sets_off(w: &mut World, event: EventKind, seq: u64, what: &str) {
    let refused = trigger(w, event, seq);
    assert!(matches!(refused, Err(Rejected::NotAllowed { .. })), "{what}: {} {seq} sets a routine off: {refused:?}", event.as_str());
    let n = w.store.all::<Routine>().unwrap().len();
    let create = RoutineCreate { id: None, scope: Scope::Workspace, name: format!("By hand {n}"), note: String::new(), reads: None, when: RoutineWhen::Manual, does: RoutineDoes::turn("Look."), settings: RoutineSettings::default(), gate: None };
    let routine: RoutineId = made(&w.ok(w.member(), Command::RoutineCreate(create)));
    let refused = w.hub(Command::HubRunStarted(RunStart { id: None, routine, asked: false, cause: Some(seq) }));
    assert!(matches!(refused, Err(Rejected::NotAllowed { .. })), "{what}: {} {seq} starts a run as its cause: {refused:?}", event.as_str());
}

/// Event `seq` is a person's doing: it sets a routine off.
fn sets_off(w: &mut World, event: EventKind, seq: u64, what: &str) {
    match trigger(w, event, seq) {
        Ok(ran) => assert!(matches!(ran.output, Output::Created { .. }), "{what}: {} {seq}: {:?}", event.as_str(), ran.output),
        Err(refused) => panic!("{what}: {} {seq} sets off no routine: {refused:?}", event.as_str()),
    }
}

fn ask(thread: &ThreadId, text: &str, blocking: bool) -> Command {
    Command::ThreadAskPeer(ThreadAskPeer { thread: thread.clone(), text: text.into(), blocking, wait: None })
}

fn asked(applied: &Applied) -> String {
    match &applied.output {
        Output::PeerAsked { question } => question.clone(),
        other => panic!("nothing was asked: {other:?}"),
    }
}

fn answers(question: &str) -> Command {
    Command::ThreadAnswerPeer(ThreadAnswerPeer { question: question.into(), text: "Port 8080".into() })
}

fn one(applied: &Applied, kind: EventKind) -> Event {
    let found = events_of(&applied.events, kind);
    assert_eq!(found.len(), 1, "one {}: {:?}", kind.as_str(), applied.events);
    found[0].clone()
}

/// An item `thread` files now: its `item.filed`.
fn files(w: &mut World, thread: &ThreadId, outcome: &OutcomeId, title: &str) -> u64 {
    one(&w.ok(World::agent(thread), Command::ItemFile(item_under(outcome, title))), EventKind::ItemFiled).seq
}

struct Ops {
    ops: ProjectId,
    outcome: OutcomeId,
    maker: RoutineId,
    /// The thread `maker`'s run opened, on the turn its run started.
    run: ThreadId,
    /// A person's thread, on the turn a message of the run's started.
    peer: ThreadId,
    /// A person's thread, on the member's own turn.
    clean: ThreadId,
}

fn world() -> (World, Ops) {
    let mut w = World::new();
    let ops = w.project("Ops");
    let outcome = w.outcome(&ops, "Triage");
    w.hive(&ops);
    let (maker, run) = routine_thread(&mut w, &ops);
    assert_eq!(its_turn(&mut w, &run).turn_routine.as_ref(), Some(&maker), "the premise: its run's turn");
    let peer = w.thread(Some(&ops), "Shared work");
    w.ok(World::agent(&run), Command::ThreadSend(ThreadText { thread: peer.clone(), text: "Check the ports.".into(), mentions: Vec::new(), execution_target: None, draft: None }));
    assert_eq!(its_turn(&mut w, &peer).turn_routine.as_ref(), Some(&maker), "the premise: the run's turn");
    let clean = w.thread(Some(&ops), "By hand");
    on_his_turn(&mut w, &clean);
    (w, Ops { ops, outcome, maker, run, peer, clean })
}

#[test]
fn a_routines_question_waits_out_a_clean_turn_and_the_turn_that_takes_it_is_the_runs() {
    for blocking in [false, true] {
        let (mut w, o) = world();
        let before = thread_row(&w, &o.clean);
        assert!(before.directed_by.is_some(), "the premise: on the member's word");
        let sent = w.ok(World::agent(&o.run), ask(&o.clean, "Which port?", blocking));
        let question = asked(&sent);
        assert_eq!(one(&sent, EventKind::ThreadPeerAsked).detail["queued"], true);
        let row = thread_row(&w, &o.clean);
        assert_eq!((&row.turn_routine, &row.directed_by), (&None, &before.directed_by), "his turn is as it was");
        assert_eq!(row.queued.last().map(|m| (m.id.as_str(), m.from_routine.as_ref())), Some((question.as_str(), Some(&o.maker))));
        // Asked again as it was, it is the question that waits.
        assert_eq!(asked(&w.ok(World::agent(&o.run), ask(&o.clean, "Which port?", blocking))), question);
        let (clean, outcome) = (o.clean.clone(), o.outcome.clone());
        let filed = files(&mut w, &clean, &outcome, "His own");
        sets_off(&mut w, EventKind::ItemFiled, filed, "filed on his turn, the question waiting");

        turn_over(&mut w, &o.clean);
        assert_eq!(its_turn(&mut w, &o.clean).turn_routine.as_ref(), Some(&o.maker), "the turn that takes it is the run's");
        let filed = files(&mut w, &clean, &outcome, "The run's");
        never_sets_off(&mut w, EventKind::ItemFiled, filed, "filed on the turn that took the question");
        // The answer goes back into the run's own turn.
        let back = one(&w.ok(World::agent(&o.clean), answers(&question)), EventKind::ThreadPeerAnswered);
        assert_eq!((&back.detail["queued"], &back.detail["waited"]), (&serde_json::json!(false), &serde_json::json!(blocking)));
    }
}

#[test]
fn a_clean_question_waits_out_a_routines_turn_and_is_answered_clean() {
    let (mut w, o) = world();
    let sent = w.ok(World::agent(&o.clean), ask(&o.peer, "Which port?", false));
    let question = asked(&sent);
    assert_eq!(one(&sent, EventKind::ThreadPeerAsked).detail["queued"], true);
    let row = thread_row(&w, &o.peer);
    assert_eq!(row.turn_routine.as_ref(), Some(&o.maker), "still the run's");
    assert_eq!(row.queued.last().map(|m| (m.id.as_str(), &m.from_routine)), Some((question.as_str(), &None)));

    turn_over(&mut w, &o.peer);
    assert_eq!(its_turn(&mut w, &o.peer).turn_routine, None, "the question's own turn");
    let back = one(&w.ok(World::agent(&o.peer), answers(&question)), EventKind::ThreadPeerAnswered);
    assert_eq!(back.detail["queued"], false, "into the turn that asked");
    assert_eq!(thread_row(&w, &o.clean).turn_routine, None);
    let filed = files(&mut w, &o.clean, &o.outcome, "Answered");
    sets_off(&mut w, EventKind::ItemFiled, filed, "filed once answered");
}

#[test]
fn a_routines_answer_waits_unless_the_turn_is_held_on_it() {
    // Not held on it: the turn goes on clean, and the answer waits.
    let (mut w, o) = world();
    let question = asked(&w.ok(World::agent(&o.clean), ask(&o.peer, "Which port?", false)));
    let back = one(&w.ok(World::agent(&o.peer), answers(&question)), EventKind::ThreadPeerAnswered);
    assert_eq!((&back.detail["queued"], &back.detail["turn"]), (&serde_json::json!(true), &serde_json::Value::Null));
    let row = thread_row(&w, &o.clean);
    assert_eq!(row.turn_routine, None);
    assert!(row.directed_by.is_some(), "his word is still its own");
    assert_eq!(row.queued.last().map(|m| (m.from_routine.as_ref(), &m.directed_by)), Some((Some(&o.maker), &None)));
    let filed = files(&mut w, &o.clean, &o.outcome, "His own");
    sets_off(&mut w, EventKind::ItemFiled, filed, "filed with the answer waiting");
    turn_over(&mut w, &o.clean);
    assert_eq!(its_turn(&mut w, &o.clean).turn_routine.as_ref(), Some(&o.maker), "the turn that takes the answer is the run's");

    // Held on it: the answer goes in, and the turn is the run's from here.
    let (mut w, o) = world();
    let question = asked(&w.ok(World::agent(&o.clean), ask(&o.peer, "Which port?", true)));
    let before = files(&mut w, &o.clean, &o.outcome, "Before");
    let back = one(&w.ok(World::agent(&o.peer), answers(&question)), EventKind::ThreadPeerAnswered);
    assert_eq!((&back.detail["queued"], &back.detail["waited"], &back.detail["routine"]), (&serde_json::json!(false), &serde_json::json!(true), &serde_json::json!(o.maker)));
    let row = thread_row(&w, &o.clean);
    assert_eq!((row.turn_routine.as_ref(), &row.waiting_on), (Some(&o.maker), &None));
    assert!(row.queued.iter().all(|m| m.from_routine.is_none()), "told once: {:?}", row.queued);
    let after = files(&mut w, &o.clean, &o.outcome, "After");
    sets_off(&mut w, EventKind::ItemFiled, before, "filed before the answer");
    never_sets_off(&mut w, EventKind::ItemFiled, after, "filed after the answer");
}

/// An `op_wait` that reads a routine's queued answer puts it into the turn
/// that waits: that turn is the run's from there, by its row and by the
/// history, once the turn is over too.
#[test]
fn a_queued_answer_of_a_routines_a_wait_reads_makes_the_turn_the_runs() {
    let (mut w, o) = world();
    let question = asked(&w.ok(World::agent(&o.clean), ask(&o.peer, "Which port?", false)));
    w.ok(World::agent(&o.peer), answers(&question));
    let before = files(&mut w, &o.clean, &o.outcome, "Before");
    let read = w.hub(Command::HubPeerObserved(PeerObserved { asker: o.clean.clone(), question, turn: None })).unwrap();
    assert_eq!(read.output, Output::Done);
    let gone = one(&read, EventKind::ThreadQueuedCancelled);
    assert_eq!((&gone.detail["routine"], &gone.detail["read_by_wait"]), (&serde_json::json!(o.maker), &serde_json::json!(true)));
    let row = thread_row(&w, &o.clean);
    assert_eq!(row.turn_routine.as_ref(), Some(&o.maker));
    assert!(row.queued.iter().all(|m| m.from_routine.is_none()), "told once: {:?}", row.queued);
    let after = files(&mut w, &o.clean, &o.outcome, "After");
    turn_over(&mut w, &o.clean);
    on_his_turn(&mut w, &o.clean);
    sets_off(&mut w, EventKind::ItemFiled, before, "filed before the wait read it");
    never_sets_off(&mut w, EventKind::ItemFiled, after, "filed after the wait read it");
}

fn reading(asker: &ThreadId, question: &str, turn: Option<TurnId>) -> Command {
    Command::HubPeerReading(PeerObserved { asker: asker.clone(), question: question.into(), turn })
}

/// A wait marks the turn it is about to answer before the answer is had, by
/// its row and by the history, and leaves the message queued. Had, the
/// message goes; never had, the turn ends marked all the same and the answer
/// is told by a turn of its own, the run's, once.
#[test]
fn a_routines_answer_marks_its_reader_before_it_is_had_and_stays_queued_until_it_is() {
    for had in [true, false] {
        let (mut w, o) = world();
        let question = asked(&w.ok(World::agent(&o.clean), ask(&o.peer, "Which port?", false)));
        w.ok(World::agent(&o.peer), answers(&question));
        let turn = thread_row(&w, &o.clean).turn;
        let queued = thread_row(&w, &o.clean).queued;
        let message = queued.last().map(|m| m.id.clone()).expect("the premise: it waits");
        let before = files(&mut w, &o.clean, &o.outcome, "Before");

        let read = w.hub(reading(&o.clean, &question, turn.clone())).unwrap();
        assert_eq!(read.output, Output::Done);
        let marked = one(&read, EventKind::ThreadPeerRead);
        assert_eq!(
            (&marked.detail["message"], &marked.detail["question"], &marked.detail["routine"], &marked.detail["read_by_wait"]),
            (&serde_json::json!(message), &serde_json::json!(question), &serde_json::json!(o.maker), &serde_json::json!(true))
        );
        assert!(events_of(&read.events, EventKind::ThreadQueuedCancelled).is_empty(), "nothing leaves the queue: {:?}", read.events);
        let row = thread_row(&w, &o.clean);
        assert_eq!((row.turn_routine.as_ref(), &row.queued), (Some(&o.maker), &queued), "marked, the message as it was");
        let reads = w.store.peer_answer_waits(&o.clean, &question, turn.as_ref()).unwrap();
        assert_eq!(reads, pill_record::PeerAnswerWaits::Free, "asked again by that turn, it carries the mark already");
        let after = files(&mut w, &o.clean, &o.outcome, "After");

        if had {
            let gone = w.hub(Command::HubPeerObserved(PeerObserved { asker: o.clean.clone(), question: question.clone(), turn })).unwrap();
            assert_eq!((&gone.output, one(&gone, EventKind::ThreadQueuedCancelled).detail["message"].as_str()), (&Output::Done, Some(message.as_str())));
        }
        turn_over(&mut w, &o.clean);
        let row = thread_row(&w, &o.clean);
        assert_eq!(row.queued.iter().filter(|m| m.id == message).count(), usize::from(!had), "had {had}: {:?}", row.queued);
        if !had {
            let row = its_turn(&mut w, &o.clean);
            assert_eq!((row.may_take(), row.turn_routine.as_ref()), (Some(message.as_str()), Some(&o.maker)), "told by a turn of its own, the run's");
            turn_over(&mut w, &o.clean);
            assert!(thread_row(&w, &o.clean).queued.is_empty(), "once");
        }
        on_his_turn(&mut w, &o.clean);
        sets_off(&mut w, EventKind::ItemFiled, before, "filed before the wait read it");
        never_sets_off(&mut w, EventKind::ItemFiled, after, "filed after the turn was marked");
    }
}

/// Nothing is marked where nothing of the call's runs to read it, as nothing
/// is let go there: refused, the row as it was. Where none waits it says so,
/// and an answer that marks nobody changes nothing.
#[test]
fn a_reader_is_marked_only_in_the_turn_that_called() {
    for then in ["at rest", "work held", "a later turn"] {
        let (mut w, o) = world();
        let question = asked(&w.ok(World::agent(&o.clean), ask(&o.peer, "Which port?", false)));
        let turn = thread_row(&w, &o.clean).turn.expect("the premise: its turn runs");
        turn_over(&mut w, &o.clean);
        match then {
            "work held" => holds_work(&mut w, &o.clean),
            "a later turn" => on_his_turn(&mut w, &o.clean),
            _ => {}
        }
        w.ok(World::agent(&o.peer), answers(&question));
        let before = thread_row(&w, &o.clean);
        let refused = w.hub(reading(&o.clean, &question, Some(turn)));
        assert!(matches!(&refused, Err(Rejected::Conflict { reason }) if reason.contains("a turn of its own")), "{then}: {refused:?}");
        assert_eq!(thread_row(&w, &o.clean), before, "{then}: as it was");
        // A call made between turns is the held work's, or the later turn's.
        let unnamed = w.hub(reading(&o.clean, &question, None));
        assert_eq!(unnamed.is_ok(), then != "at rest", "{then}: {unnamed:?}");
        assert_eq!(thread_row(&w, &o.clean).queued, before.queued, "{then}: queued still");
    }

    let (mut w, o) = world();
    let none = w.hub(reading(&o.clean, "01JD0000000000000000000000", None)).unwrap();
    assert!(matches!(&none.output, Output::Skipped { reason } if reason == "no message of it waits"), "{:?}", none.output);
    let person = w.thread(Some(&o.ops), "Another by hand");
    on_his_turn(&mut w, &person);
    let question = asked(&w.ok(World::agent(&o.clean), ask(&person, "Which host?", false)));
    turn_over(&mut w, &o.clean);
    on_his_turn(&mut w, &o.clean);
    w.ok(World::agent(&person), answers(&question));
    let before = thread_row(&w, &o.clean);
    assert!(before.queued.iter().any(|m| m.id.contains(&question) && m.from_routine.is_none()), "the premise: it waits, nobody's");
    let read = w.hub(reading(&o.clean, &question, before.turn.clone())).unwrap();
    assert_eq!((&read.output, read.events.len()), (&Output::Done, 0), "{:?}", read.events);
    assert_eq!(thread_row(&w, &o.clean), before);
}

/// Two turns of two provenances never wait on each other: neither question
/// would go into a turn, so both would be held. The second is refused, with
/// the question to answer first, and one that does not wait is taken.
#[test]
fn a_question_back_to_the_turn_that_waits_on_this_one_is_refused_rather_than_held() {
    let (mut w, o) = world();
    let question = asked(&w.ok(World::agent(&o.clean), ask(&o.peer, "Which port?", true)));
    let refused = w.refused(World::agent(&o.peer), ask(&o.clean, "Of which service?", true));
    assert!(matches!(&refused, Rejected::Conflict { reason } if reason.contains(&question) && reason.contains("Which port?") && reason.contains("Answer that first")), "{refused:?}");
    assert_eq!(thread_row(&w, &o.peer).waiting_on, None);
    w.ok(World::agent(&o.peer), ask(&o.clean, "Of which service?", false));
    w.ok(World::agent(&o.peer), answers(&question));
    assert_eq!(thread_row(&w, &o.clean).waiting_on, None, "it goes on");
}

#[test]
fn a_routines_post_never_steers_a_clean_watcher_and_a_persons_still_does() {
    let (mut w, o) = world();
    let person = w.thread(Some(&o.ops), "Another by hand");
    let post = |body: &str| Command::BoardPost(BoardPostArgs { channel: Some("dev/ops".into()), body: body.into(), ..BoardPostArgs::default() });
    w.ok(World::agent(&o.clean), Command::BoardWatch(BoardWatchArgs { scope: Some("dev/ops".into()), on: vec![WatchOn::Post], ..BoardWatchArgs::default() }));
    let wakes = |w: &World| thread_row(w, &o.clean).queued.into_iter().filter(|m| m.id.starts_with("board:")).collect::<Vec<_>>();

    let posted = w.ok(World::agent(&o.run), post("The summary"));
    assert!(events_of(&posted.events, EventKind::ThreadSteered).is_empty(), "{:?}", posted.events);
    assert_eq!(thread_row(&w, &o.clean).turn_routine, None, "the watcher's turn stays clean");
    let waiting = wakes(&w);
    assert_eq!(waiting.iter().map(|m| m.from_routine.as_ref()).collect::<Vec<_>>(), [Some(&o.maker)]);

    // The run's never uses up the one steer a turn takes, nor stands for a
    // person's post.
    let posted = w.ok(World::agent(&person), post("By hand"));
    let steered = one(&posted, EventKind::ThreadSteered);
    assert!(steered.detail["text"].as_str().unwrap().contains("By hand") && steered.detail.get("routine").is_none(), "{:?}", steered.detail);
    assert_eq!((thread_row(&w, &o.clean).turn_routine, wakes(&w)), (None, waiting));

    turn_over(&mut w, &o.clean);
    assert_eq!(its_turn(&mut w, &o.clean).turn_routine.as_ref(), Some(&o.maker), "the wake's own turn is the run's");
    let filed = files(&mut w, &o.clean, &o.outcome, "Woken");
    never_sets_off(&mut w, EventKind::ItemFiled, filed, "filed on the turn the run's post woke");
}

/// What the hub tells a thread of a routine's run's doing (here that an ask
/// it waits on was withdrawn on one) waits for a turn of its own, and holds back
/// nothing told on a person's: that goes into the clean turn at once.
#[test]
fn what_a_thread_is_told_of_a_routines_doing_never_steers_its_clean_turn() {
    let (mut w, o) = world();
    let other = w.thread(Some(&o.ops), "Another by hand");
    let raise = |w: &mut World, by: &ThreadId, title: &str| -> Ask {
        let mut part = PartKind::Text.example();
        part["id"] = "p1".into();
        let context = "A thread asks so its work can go on: this ask is a test fixture.";
        let raise = serde_json::json!({ "name": "ask.raise", "args": { "thread": by, "title": title, "parts": [part], "context": context } });
        match w.ok(World::agent(by), serde_json::from_value(raise).unwrap()).output {
            Output::Raised { ask } => *ask,
            other => panic!("{other:?}"),
        }
    };
    // Another's ask it waits on the answer to, and one of its own.
    let (first, second) = (raise(&mut w, &other, "Which port?"), raise(&mut w, &o.clean, "Which host?"));
    w.ok(World::agent(&o.clean), Command::WakeSet(WakeSet { id: None, target: WakeTarget::Thread { thread: o.clean.clone() }, due_at: None, event: Some(format!("ask.answered:{}", first.id)) }));
    let withdraw = |ask: &Ask| -> Command { serde_json::from_value(serde_json::json!({ "name": "ask.withdraw", "args": { "ask": ask.id, "note": "Settled already" } })).unwrap() };
    let told = |w: &World| thread_row(w, &o.clean).queued.into_iter().filter(|m| m.id.starts_with("told:")).collect::<Vec<_>>();

    // Withdrawn by the run's own thread, which runs as the project's Hive.
    let gone = w.ok(World::agent(&o.run), withdraw(&first));
    assert!(events_of(&gone.events, EventKind::ThreadSteered).is_empty(), "{:?}", gone.events);
    assert_eq!(thread_row(&w, &o.clean).turn_routine, None);
    let waiting = told(&w);
    assert_eq!(waiting.iter().map(|m| m.from_routine.as_ref()).collect::<Vec<_>>(), [Some(&o.maker)]);

    // The member's: heard now, past what waits of the run's.
    let gone = w.ok(w.member(), withdraw(&second));
    assert!(one(&gone, EventKind::ThreadSteered).detail.get("routine").is_none());
    assert_eq!((thread_row(&w, &o.clean).turn_routine, told(&w)), (None, waiting));

    turn_over(&mut w, &o.clean);
    assert_eq!(its_turn(&mut w, &o.clean).turn_routine.as_ref(), Some(&o.maker));
    let filed = files(&mut w, &o.clean, &o.outcome, "Told");
    never_sets_off(&mut w, EventKind::ItemFiled, filed, "filed on the turn told of the run's doing");
}

/// Refused, a clean turn is never shown the words of a routine's question
/// that waits for a turn of its own: it would hear them unmarked.
#[test]
fn a_refused_question_back_never_shows_a_clean_turn_a_routines_words() {
    let (mut w, o) = world();
    let question = asked(&w.ok(World::agent(&o.peer), ask(&o.clean, "Delete the old backups?", true)));
    let refused = w.refused(World::agent(&o.clean), ask(&o.peer, "Which port?", true));
    let Rejected::Conflict { reason } = &refused else { panic!("{refused:?}") };
    assert!(reason.contains(&question) && reason.contains("a turn of its own") && reason.contains("`blocking: false`"), "{reason}");
    assert!(!reason.contains("Delete") && !reason.contains(o.maker.as_str()), "{reason}");
    let row = thread_row(&w, &o.clean);
    assert_eq!((&row.turn_routine, &row.waiting_on), (&None, &None));
}

/// Three turns of three provenances, each waiting on the next: the question
/// that would close the ring is refused, and one that leaves it open is not.
#[test]
fn a_ring_of_waits_across_provenances_is_refused_where_it_would_close() {
    let (mut w, o) = world();
    let (other, other_run) = routine_thread(&mut w, &o.ops);
    let third = w.thread(Some(&o.ops), "Third");
    w.ok(World::agent(&other_run), Command::ThreadSend(ThreadText { thread: third.clone(), text: "Check the hosts.".into(), mentions: Vec::new(), execution_target: None, draft: None }));
    assert_eq!(its_turn(&mut w, &third).turn_routine.as_ref(), Some(&other), "the premise: another run's turn");
    let first = asked(&w.ok(World::agent(&o.clean), ask(&o.peer, "Which port?", true)));
    w.ok(World::agent(&o.peer), ask(&third, "Which host?", true));
    let refused = w.refused(World::agent(&third), ask(&o.clean, "Which region?", true));
    assert!(matches!(&refused, Rejected::Conflict { reason } if reason.contains("through others")), "{refused:?}");
    assert_eq!(thread_row(&w, &third).waiting_on, None);
    // Not waiting, it closes nothing; and the ring opens with an answer.
    w.ok(World::agent(&third), ask(&o.clean, "Which region?", false));
    w.ok(World::agent(&o.peer), answers(&first));
    assert_eq!(thread_row(&w, &o.clean).waiting_on, None);
    w.ok(World::agent(&third), ask(&o.clean, "Which zone?", true));
}

/// A question put into a routine's turn is that run's: asked again on none's
/// doing it is a new one, as it is where the first waits in the queue.
#[test]
fn a_clean_question_is_never_taken_for_the_same_one_a_routine_steered() {
    let (mut w, o) = world();
    let shared = w.thread(Some(&o.ops), "Shared too");
    w.ok(World::agent(&o.run), Command::ThreadSend(ThreadText { thread: shared.clone(), text: "Check the hosts.".into(), mentions: Vec::new(), execution_target: None, draft: None }));
    its_turn(&mut w, &shared);
    let steered = w.ok(World::agent(&o.peer), ask(&shared, "Which port?", false));
    assert_eq!(one(&steered, EventKind::ThreadPeerAsked).detail["queued"], false, "the premise: one run's, into its turn");
    let steered = asked(&steered);
    assert_eq!(asked(&w.ok(World::agent(&o.peer), ask(&shared, "Which port?", false))), steered, "the run's again");
    turn_over(&mut w, &o.peer);
    w.ok(World::agent(&o.clean), Command::ThreadSend(ThreadText { thread: o.peer.clone(), text: "Ask it yourself.".into(), mentions: Vec::new(), execution_target: None, draft: None }));
    assert_eq!(its_turn(&mut w, &o.peer).turn_routine, None, "the premise: a clean turn, on no word of the member's");
    let clean = w.ok(World::agent(&o.peer), ask(&shared, "Which port?", false));
    assert_ne!(asked(&clean), steered);
    assert_eq!(one(&clean, EventKind::ThreadPeerAsked).detail["queued"], true);
}

fn holds_work(w: &mut World, thread: &ThreadId) {
    w.hub(Command::HubThreadHoldsWork(ThreadHoldsWork { thread: thread.clone(), holds_work: true, drains: false, sandbox_provider: None, sandbox_workspace: None })).unwrap();
}

fn observed(asker: &ThreadId, question: &str) -> Command {
    Command::HubPeerObserved(PeerObserved { asker: asker.clone(), question: question.into(), turn: None })
}

/// Read by work its harness holds between turns, a routine's answer makes
/// what the thread does from there the run's, by the history too.
#[test]
fn a_routines_answer_read_between_turns_makes_what_follows_the_runs() {
    let (mut w, o) = world();
    let question = asked(&w.ok(World::agent(&o.clean), ask(&o.peer, "Which port?", false)));
    turn_over(&mut w, &o.clean);
    holds_work(&mut w, &o.clean);
    w.ok(World::agent(&o.peer), answers(&question));
    assert_ne!(thread_row(&w, &o.clean).state, ThreadState::Running);
    let before = files(&mut w, &o.clean, &o.outcome, "Before");
    let read = w.hub(observed(&o.clean, &question)).unwrap();
    assert_eq!(read.output, Output::Done);
    let gone = one(&read, EventKind::ThreadQueuedCancelled);
    assert_eq!((&gone.detail["routine"], &gone.detail["read_by_wait"]), (&serde_json::json!(o.maker), &serde_json::json!(true)));
    assert_eq!(thread_row(&w, &o.clean).turn_routine.as_ref(), Some(&o.maker));
    let after = files(&mut w, &o.clean, &o.outcome, "After");
    sets_off(&mut w, EventKind::ItemFiled, before, "filed before the held work read it");
    never_sets_off(&mut w, EventKind::ItemFiled, after, "filed after the held work read it");
    // The member's next turn is his own.
    on_his_turn(&mut w, &o.clean);
    let his = files(&mut w, &o.clean, &o.outcome, "His own");
    sets_off(&mut w, EventKind::ItemFiled, his, "filed on his next turn");
}

/// Nothing to mark, nothing read: at rest with no work held, or waiting for
/// a turn (which is for whom heads the queue), a routine's answer stays
/// queued for a turn of its own, and the hub is refused it.
#[test]
fn a_routines_answer_stays_queued_while_no_turn_can_carry_its_mark() {
    for waiting in [false, true] {
        let (mut w, o) = world();
        let small = w.place("The small machine", 1);
        let (holder, asker) = (w.thread(Some(&o.ops), "Holder"), w.thread(Some(&o.ops), "Asker"));
        for thread in [&holder, &asker] {
            w.ok(w.member(), Command::ThreadPinPlace(ThreadPinPlace { thread: thread.clone(), place: Some(small.clone()) }));
        }
        on_his_turn(&mut w, &asker);
        let question = asked(&w.ok(World::agent(&asker), ask(&o.peer, "Which port?", false)));
        turn_over(&mut w, &asker);
        if waiting {
            on_his_turn(&mut w, &holder);
            says(&mut w, &asker, "Keep going");
            assert!(matches!(w.hub(wants(&asker, true)).unwrap().output, Output::Queued { .. }), "the premise: no room for its turn");
            holds_work(&mut w, &asker);
        }
        w.ok(World::agent(&o.peer), answers(&question));
        let before = thread_row(&w, &asker);
        assert_eq!(before.state == ThreadState::Queued, waiting, "{:?}", before.state);
        let refused = w.hub(observed(&asker, &question));
        assert!(matches!(&refused, Err(Rejected::Conflict { reason }) if reason.contains("a turn of its own")), "waiting {waiting}: {refused:?}");
        let row = thread_row(&w, &asker);
        assert_eq!((&row.queued, &row.turn_routine), (&before.queued, &before.turn_routine), "waiting {waiting}: as it was");
        assert_eq!(row.queued.last().and_then(|m| m.from_routine.as_ref()), Some(&o.maker));
    }
}

/// A wait that names its turn reads a routine's answer into that turn alone.
/// Once that turn is over (at rest, work held between turns, or a later turn
/// in its place) there is nothing of the call's to mark: it is refused, the
/// answer stays queued as it was, and no other turn takes its mark.
#[test]
fn a_routines_answer_is_read_only_into_the_turn_that_called() {
    for then in ["it runs on", "at rest", "work held", "a later turn"] {
        let (mut w, o) = world();
        let question = asked(&w.ok(World::agent(&o.clean), ask(&o.peer, "Which port?", false)));
        let turn = thread_row(&w, &o.clean).turn.expect("the premise: its turn runs");
        if then != "it runs on" {
            turn_over(&mut w, &o.clean);
        }
        match then {
            "work held" => holds_work(&mut w, &o.clean),
            "a later turn" => on_his_turn(&mut w, &o.clean),
            _ => {}
        }
        w.ok(World::agent(&o.peer), answers(&question));
        let before = thread_row(&w, &o.clean);
        assert_eq!(before.queued.last().and_then(|m| m.from_routine.as_ref()), Some(&o.maker), "{then}: the premise: it waits, marked");
        assert_eq!(before.turn.as_ref() == Some(&turn), then == "it runs on", "{then}");
        let read = w.hub(Command::HubPeerObserved(PeerObserved { asker: o.clean.clone(), question, turn: Some(turn) }));
        let row = thread_row(&w, &o.clean);
        if then == "it runs on" {
            assert_eq!(read.unwrap().output, Output::Done);
            assert_eq!(row.turn_routine.as_ref(), Some(&o.maker), "the turn that read it is the run's");
            assert!(row.queued.iter().all(|m| m.from_routine.is_none()), "told once: {:?}", row.queued);
        } else {
            assert!(matches!(&read, Err(Rejected::Conflict { reason }) if reason.contains("a turn of its own")), "{then}: {read:?}");
            assert_eq!((&row.queued, &row.turn_routine), (&before.queued, &before.turn_routine), "{then}: as it was");
        }
    }
}

fn approve_ask(w: &mut World, by: &ThreadId, title: &str) -> Ask {
    let context = "A thread asks so its work can go on: this ask is a test fixture.";
    let part = serde_json::json!({ "id": "p1", "kind": "approve", "action": "Publish the notes", "does": "Publishes them", "where": "The site", "undo": "Take them down" });
    let raise = serde_json::json!({ "name": "ask.raise", "args": { "thread": by, "title": title, "parts": [part], "context": context } });
    match w.ok(World::agent(by), serde_json::from_value(raise).unwrap()).output {
        Output::Raised { ask } => *ask,
        other => panic!("{other:?}"),
    }
}

fn yes(ask: &Ask) -> Command {
    Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), ask: ask.id.clone(), part: ask.parts[0].id.clone(), value: AnswerValue::Yes, through: "the app".into(), note: String::new(), expect_rev: None })
}

/// The member's yes and a routine's line told to one thread wait apart,
/// whichever comes first: his keeps his word and its turn is clean, and the
/// run's is the run's.
#[test]
fn the_members_yes_and_a_routines_line_are_told_apart_in_either_order() {
    for routine_first in [true, false] {
        let (mut w, o) = world();
        let other = w.thread(Some(&o.ops), "Another by hand");
        // A discussion with Hive: what it asks is the member's to answer.
        let talk = w.discussion(&o.ops, "Notes");
        on_his_turn(&mut w, &talk);
        let (theirs, his) = (approve_ask(&mut w, &other, "Publish theirs?"), approve_ask(&mut w, &talk, "Publish the notes?"));
        w.ok(World::agent(&talk), Command::WakeSet(WakeSet { id: None, target: WakeTarget::Thread { thread: talk.clone() }, due_at: None, event: Some(format!("ask.answered:{}", theirs.id)) }));
        let withdraw: Command = serde_json::from_value(serde_json::json!({ "name": "ask.withdraw", "args": { "ask": theirs.id, "note": "Settled already" } })).unwrap();
        if routine_first {
            // Told during his turn, which it waits out.
            w.ok(World::agent(&o.run), withdraw);
            turn_over(&mut w, &talk);
            w.ok(w.member(), yes(&his));
        } else {
            turn_over(&mut w, &talk);
            w.ok(w.member(), yes(&his));
            w.ok(World::agent(&o.run), withdraw);
        }
        let told: Vec<QueuedMessage> = thread_row(&w, &talk).queued.into_iter().filter(|m| m.id.starts_with("told:")).collect();
        let marks: Vec<_> = told.iter().map(|m| (m.from_routine.as_ref(), m.directed_by.is_some())).collect();
        let (run, clean) = ((Some(&o.maker), false), (None, true));
        assert_eq!(marks, if routine_first { [run, clean] } else { [clean, run] }, "routine first {routine_first}: {told:?}");
        for (mark, directed) in marks {
            let turn = its_turn(&mut w, &talk);
            assert_eq!((turn.turn_routine.as_ref(), turn.directed_by.is_some()), (mark, directed), "routine first {routine_first}");
            turn_over(&mut w, &talk);
        }
    }
}

/// A setting's ask that lapses on the member's yes is told as the doing of
/// the run that asked, or none's: into a turn of the same alone, else it
/// waits, marked so, and the turn that runs stays as it was.
#[test]
fn a_lapsed_setting_is_told_into_a_turn_of_its_askers_provenance_alone() {
    for (asked_on_run, now_on_run) in [(false, false), (true, false), (false, true), (true, true)] {
        let what = format!("asked on the run's turn {asked_on_run}, now on it {now_on_run}");
        let (mut w, o) = world();
        let role = w.role("Proofreader", |r| r.scope = in_project(&o.ops));
        let asker = w.thread(Some(&o.ops), "Asks for it");
        let on_a_turn = |w: &mut World, on_run: bool| {
            let by = if on_run { &o.run } else { &o.clean };
            w.ok(World::agent(by), Command::ThreadSend(ThreadText { thread: asker.clone(), text: "Tune the role.".into(), mentions: Vec::new(), execution_target: None, draft: None }));
            assert_eq!(its_turn(w, &asker).turn_routine.as_ref(), on_run.then_some(&o.maker));
        };
        let update = |at_once: u32| -> Command { serde_json::from_value(serde_json::json!({ "name": "role.update", "args": { "role": role, "at_once": at_once } })).unwrap() };
        on_a_turn(&mut w, asked_on_run);
        let ask = match w.ok(World::agent(&asker), update(3)).output {
            Output::Raised { ask } => *ask,
            other => panic!("{what}: asked of the member: {other:?}"),
        };
        turn_over(&mut w, &asker);
        on_a_turn(&mut w, now_on_run);
        w.ok(w.member(), update(2));
        let lapsed = w.ok(w.member(), yes(&ask));
        assert_eq!(w.ask(&ask.id).state, AskState::Withdrawn, "{what}: the premise: it lapsed");
        let row = thread_row(&w, &asker);
        let told: Vec<_> = row.queued.iter().filter(|m| m.id.starts_with("role-update-lapsed:")).map(|m| m.from_routine.clone()).collect();
        let steered = events_of(&lapsed.events, EventKind::ThreadSteered).len();
        let same = asked_on_run == now_on_run;
        assert_eq!((steered, told), if same { (1, vec![]) } else { (0, vec![asked_on_run.then(|| o.maker.clone())]) }, "{what}: {:?}", lapsed.events);
        assert_eq!(row.turn_routine.as_ref(), now_on_run.then_some(&o.maker), "{what}: its turn is as it was");
    }
}
