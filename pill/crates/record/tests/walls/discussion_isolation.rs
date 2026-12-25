//! Wave HM-1: a member's discussion is the member's window on the hive
//! mind, never a queue for the project's work. What happens to the work is
//! told to a hidden check-in; a discussion hears only the member, the
//! answers to its own asks and the replies to its own peer questions. What
//! a thread is told waits as one message however many others are queued
//! between; a settled thread's board watches and schedules end with it; a
//! watch may last only until an item or outcome closes; and a quiet thread
//! is not met with the hourly check-in.
//!
//! Run with `cargo test -p pill-record --test walls discussion_isolation::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::{REACT_LINE, TOLD};
use serde_json::json;

fn row(w: &World, thread: &ThreadId) -> Thread {
    w.store.find::<Thread>(thread.as_str()).unwrap().unwrap()
}

fn answer(ask: &AskId, value: AnswerValue) -> Command {
    // Through serde, so fields added to `AskAnswer` later take their
    // defaults here.
    Command::AskAnswer(serde_json::from_value(json!({ "ask": ask, "part": "p1", "value": value, "through": "the app", "note": "" })).expect("an answer"))
}

fn question(thread: &ThreadId, title: &str) -> Command {
    let mut part = PartKind::Text.example();
    part["id"] = "p1".into();
    Command::AskRaise(AskRaise {
        deliverables: Vec::new(),
        retention_sources: Default::default(),
        kept_media: Vec::new(),
        project: None,
        id: None,
        item: None,
        thread: Some(thread.clone()),
        to: None,
        title: title.into(),
        attachments: Vec::new(),
        blocking: false,
        gate: None,
        gates: Vec::new(),
        parts: vec![serde_json::from_value(part).unwrap()],
        together: false,
        brief: pill_proto::Brief { context: "A thread asks so its work can go on: this ask is a test fixture.".into(), ..Default::default() },
        blocks: Vec::new(),
    })
}

fn raised(applied: &Applied) -> Ask {
    match &applied.output {
        Output::Raised { ask } => (**ask).clone(),
        other => panic!("raising gave {other:?}"),
    }
}

fn text(words: &str) -> AnswerValue {
    AnswerValue::Text { text: words.into() }
}

fn send(thread: &ThreadId, text: &str) -> Command {
    Command::ThreadSend(ThreadText { thread: thread.clone(), text: text.into(), mentions: Vec::new(), execution_target: None, draft: None })
}

fn post_in(channel: &str, body: &str) -> Command {
    Command::BoardPost(BoardPostArgs { channel: Some(channel.into()), body: body.into(), ..BoardPostArgs::default() })
}

fn watch(scope: &str, until: Option<RowRef>) -> Command {
    Command::BoardWatch(BoardWatchArgs { scope: Some(scope.into()), until_closed: until, ..BoardWatchArgs::default() })
}

fn board_row<T: std::str::FromStr>(applied: &Applied) -> T
where
    T::Err: std::fmt::Debug,
{
    match &applied.output {
        Output::Board { board } => board.row.clone().expect("the row's id").parse().unwrap(),
        other => panic!("not a board result: {other:?}"),
    }
}

fn watch_id(applied: &Applied) -> BoardWatchId {
    board_row(applied)
}

fn watches_of(w: &World, thread: &ThreadId) -> Vec<BoardWatch> {
    w.store.all::<BoardWatch>().unwrap().into_iter().filter(|watch| watch.thread == *thread).collect()
}

/// The told messages waiting in a thread's queue.
fn told_messages(w: &World, thread: &ThreadId) -> Vec<QueuedMessage> {
    row(w, thread).queued.into_iter().filter(|m| m.id.starts_with(TOLD) && matches!(m.by, Actor::Hub)).collect()
}

/// Whatever the hub queued or steered into a thread, apart from what its
/// own asks' answers told it.
fn told_of_work(w: &World, thread: &ThreadId, events: &[Event]) -> Vec<String> {
    let mut said: Vec<String> =
        told_messages(w, thread).into_iter().filter(|m| !m.text.contains("answered your ask")).map(|m| m.text).collect();
    said.extend(events_of(events, EventKind::ThreadSteered).into_iter().filter(|e| e.row.id == thread.as_str()).map(|e| e.detail["text"].to_string()));
    said
}

/// A member's discussion starts a worker and proposes the outcome the work
/// is under. Everything that happens to that work goes to a hidden
/// check-in: a question, an item stuck, a lease that lapses, a close, a
/// send-back, a wake. The discussion is told only the answer to its own
/// ask and the reply to its own peer question.
#[test]
fn a_members_discussion_hears_only_its_own_answers_and_replies() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let talk = w.discussion(&launch, "The press kit");
    let ask: AskId = made(&w.ok(World::agent(&talk), Command::OutcomePropose(OutcomePropose { id: None, title: "Press kit ready".into(), statement: String::new() })));
    let yes = w.ok(w.member(), answer(&ask, AnswerValue::Yes));
    let press: OutcomeId = events_of(&yes.events, EventKind::OutcomeAccepted)[0].detail["outcome"].as_str().unwrap().parse().unwrap();
    assert_eq!(w.store.find::<Outcome>(press.as_str()).unwrap().unwrap().keeper, None, "kept by no thread");
    // (b) The answer to its own ask is told to it.
    let own = told_messages(&w, &talk);
    assert!(own.len() == 1 && own[0].text.contains("answered your ask"), "{own:?}");

    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);
    let mut create = new_thread(Some(&launch), "Write the kit");
    create.role = Some(workhorse);
    let kit: ThreadId = made(&w.ok(World::agent(&talk), Command::ThreadCreate(create)));
    let mut seen: Vec<Event> = Vec::new();

    seen.extend(w.ok(World::agent(&kit), question(&kit, "Matte or gloss?")).events);
    let (photos, _) = w.file(World::agent(&talk), item_under(&press, "The photos"));
    w.claim(&kit, &photos, 60_000).unwrap();
    seen.extend(w.ok(World::agent(&kit), Command::ItemStuck(ItemStuck { retention_sources: Default::default(), item: photos.clone(), reason: "No photographer".into(), epoch: None })).events);
    w.claim(&kit, &photos, 60_000).unwrap();
    w.pass(61_000);
    seen.extend(w.tick());
    seen.extend(w.close(&photos, "Shot").events);
    seen.extend(w.ok(w.member(), Command::ItemReopen(ItemNote { retention_sources: Default::default(), item: photos.clone(), note: "The wrong crop".into() })).events);
    let (captions, _) = w.file(World::agent(&talk), item_under(&press, "The captions"));
    w.ok(World::agent(&talk), Command::WakeSet(WakeSet { id: None, target: WakeTarget::Item { item: captions }, due_at: Some(w.now + 1_000), event: None }));
    w.pass(2_000);
    seen.extend(w.tick());

    let told: Vec<&Event> = events_of(&seen, EventKind::HiveTold);
    let whys: Vec<&str> = told.iter().map(|e| e.detail["why"].as_str().unwrap()).collect();
    for expected in ["A question from Write the kit", "Stuck: The photos", "A lease lapsed: The photos", "Closed: The photos", "Sent back: The photos", "Woken: The captions"] {
        assert!(whys.contains(&expected), "{expected} not told: {whys:?}");
    }
    for event in &told {
        let to: ThreadId = event.detail["thread"].as_str().unwrap().parse().unwrap();
        assert_ne!(to, talk);
        assert!(row(&w, &to).origin.is_hidden_hub(), "{} told to {to}", event.detail["why"]);
    }
    assert!(told_of_work(&w, &talk, &seen).is_empty(), "{:?}", told_of_work(&w, &talk, &seen));
    assert!(!w.store.all::<Thread>().unwrap().iter().any(|t| matches!(&t.origin, ThreadOrigin::Hub { hidden: false, .. })), "no discussion opened");

    // (c) The reply to its own peer question is told to it.
    let asked = w.ok(World::agent(&talk), Command::ThreadAskPeer(ThreadAskPeer { thread: kit.clone(), text: "Which printer did you pick?".into(), blocking: false, wait: None }));
    let question = match &asked.output {
        Output::PeerAsked { question } => question.clone(),
        other => panic!("asking gave {other:?}"),
    };
    let replied = w.ok(World::agent(&kit), Command::ThreadAnswerPeer(ThreadAnswerPeer { question, text: "The local one".into() }));
    let lines: Vec<String> = row(&w, &talk).queued.iter().map(|m| m.text.clone()).collect();
    assert!(lines.iter().any(|l| l.contains("The local one")), "{lines:?} / {:?}", replied.events);
}

/// Whole-queue coalescing: what a thread is told joins the told message
/// already waiting in its queue, even with another agent's message and a
/// board watch's wake queued after it, so it comes in one message, never a
/// stack of them.
#[test]
fn told_lines_join_the_waiting_told_message_across_other_queued_messages() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let talk = w.discussion(&launch, "The press kit");
    let worker = w.thread(Some(&launch), "Print quotes");
    let chatty = w.thread(Some(&launch), "Chatty");
    let first = raised(&w.ok(World::agent(&worker), question(&worker, "Which paper?")));
    let second = raised(&w.ok(World::agent(&worker), question(&worker, "Which ink?")));
    w.ok(World::agent(&worker), watch("dev/", None));

    w.ok(World::agent(&talk), answer(&first.id, text("Matte")));
    assert_eq!(told_messages(&w, &worker).len(), 1);
    // Between the two: another agent's message and a board watch's wake.
    w.ok(World::agent(&chatty), send(&worker, "The printer called back"));
    w.ok(World::agent(&chatty), post_in("dev/hub", "Quotes are in"));
    assert_eq!(row(&w, &worker).queued.len(), 3, "{:?}", row(&w, &worker).queued);

    w.ok(World::agent(&talk), answer(&second.id, text("Black")));
    let queued = row(&w, &worker).queued;
    let told = told_messages(&w, &worker);
    assert_eq!(told.len(), 1, "one told message, not a stack: {queued:?}");
    assert!(told[0].text.contains("Which paper?") && told[0].text.contains("Which ink?"), "{}", told[0].text);
    assert!(told[0].text.find("Which paper?") < told[0].text.find("Which ink?"));
    assert_eq!(queued.len(), 3, "{queued:?}");
    assert_eq!(queued[0].id, told[0].id, "it stays where it waited");
}

/// A check-in whose turn runs keeps the message its turn took apart only
/// until its node has it (`hub.queued_sent`): what it is told meanwhile is
/// never steered into that turn and never joins that message, but waits in
/// one told message, with one standing line, for its next turn, however
/// many lines come before or after the node takes the turn's message.
/// (Told here of one task again and again: since HM-2 a task's worker is
/// that task's.)
#[test]
fn a_running_check_ins_turn_message_is_never_joined_and_the_rest_is_one_message() {
    let mut w = World::new();
    w.place("The office machine", 4);
    let launch = w.project("Spring launch");
    let talk = w.discussion(&launch, "The press kit");
    let worker = w.thread(Some(&launch), "Print quotes");
    let press = w.outcome(&launch, "Press kit ready");
    let (photos, _) = w.file(World::agent(&talk), item_under(&press, "The photos"));
    let again = |w: &mut World, why: &str| w.ok(World::agent(&worker), Command::ItemStuck(ItemStuck { retention_sources: Default::default(), item: photos.clone(), reason: why.into(), epoch: None }));
    w.claim(&worker, &photos, 60_000).unwrap();
    let stuck = w.ok(World::agent(&worker), Command::ItemStuck(ItemStuck { retention_sources: Default::default(), item: photos.clone(), reason: "No photographer".into(), epoch: None }));
    let hive: ThreadId = events_of(&stuck.events, EventKind::HiveTold)[0].detail["thread"].as_str().unwrap().parse().unwrap();
    let head = told_messages(&w, &hive);
    assert_eq!(head.len(), 1, "{head:?}");
    let started = w.hub(Command::HubTurnWanted(TurnWanted { thread: hive.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap();
    assert_eq!(started.output, Output::Started);
    assert_eq!(row(&w, &hive).may_take(), Some(head[0].id.as_str()), "the turn may be taking the head, until the hub says");

    // Before its node has it: the turn's message is left as it was.
    let closed = again(&mut w, "No studio");
    assert!(events_of(&closed.events, EventKind::ThreadSteered).is_empty(), "a check-in's turn is never steered");
    let told = told_messages(&w, &hive);
    assert_eq!(told.len(), 2, "{told:?}");
    assert_eq!(told[0], head[0], "the turn's message is left as it was");
    // Its node has it: what waits is one message, and the lines told now
    // join it.
    w.hub(Command::HubQueuedSent(QueuedOne { thread: hive.clone(), message: head[0].id.clone() })).unwrap();
    for why in ["No lights", "No model"] {
        again(&mut w, why);
    }
    let told = told_messages(&w, &hive);
    assert_eq!(told.len(), 1, "one told message waits: {told:?}");
    assert_eq!(told[0].text.matches("- Stuck: The photos").count(), 3, "{}", told[0].text);
    assert_eq!(told[0].text.matches(REACT_LINE).count(), 1, "one standing line: {}", told[0].text);
}

/// The same with the turn's message taken before anything is told: two
/// lines told while the turn runs wait as one message with one standing
/// line (Review 1, P1-1).
#[test]
fn two_lines_told_to_a_running_check_in_wait_as_one_message() {
    let mut w = World::new();
    w.place("The office machine", 4);
    let launch = w.project("Spring launch");
    let talk = w.discussion(&launch, "The press kit");
    let worker = w.thread(Some(&launch), "Print quotes");
    let press = w.outcome(&launch, "Press kit ready");
    let (photos, _) = w.file(World::agent(&talk), item_under(&press, "The photos"));
    let stuck_on = |w: &mut World, why: &str| w.ok(World::agent(&worker), Command::ItemStuck(ItemStuck { retention_sources: Default::default(), item: photos.clone(), reason: why.into(), epoch: None }));
    w.claim(&worker, &photos, 60_000).unwrap();
    let stuck = stuck_on(&mut w, "No photographer");
    let hive: ThreadId = events_of(&stuck.events, EventKind::HiveTold)[0].detail["thread"].as_str().unwrap().parse().unwrap();
    let head = told_messages(&w, &hive);
    w.hub(Command::HubTurnWanted(TurnWanted { thread: hive.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap();
    w.hub(Command::HubQueuedSent(QueuedOne { thread: hive.clone(), message: head[0].id.clone() })).unwrap();
    assert_eq!(row(&w, &hive).state, ThreadState::Running);
    assert!(row(&w, &hive).queued.is_empty());
    stuck_on(&mut w, "No studio");
    stuck_on(&mut w, "No lights");
    let told = told_messages(&w, &hive);
    assert_eq!(told.len(), 1, "{told:?}");
    assert_eq!(told[0].text.matches("- Stuck: The photos").count(), 2, "{}", told[0].text);
    assert_eq!(told[0].text.matches(REACT_LINE).count(), 1, "{}", told[0].text);
}

/// Settling a thread ends its board watches and cancels its live schedules
/// at once, as removing it does; another thread's stay.
#[test]
fn settling_a_thread_ends_its_watches_and_schedules_at_once() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let done = w.thread(Some(&launch), "Settled work");
    let other = w.thread(Some(&launch), "Still going");
    let schedule = |w: &mut World, by: &ThreadId| -> BoardScheduleId {
        let applied = w.ok(
            World::agent(by),
            Command::BoardSchedule(BoardScheduleArgs { channel: Some("dev/hub".into()), body: "Check CI".into(), in_secs: Some(600), ..BoardScheduleArgs::default() }),
        );
        board_row(&applied)
    };
    let mine = watch_id(&w.ok(World::agent(&done), watch("dev/", None)));
    let theirs = watch_id(&w.ok(World::agent(&other), watch("dev/", None)));
    let sent = schedule(&mut w, &done);
    let kept = schedule(&mut w, &other);

    let archived = w.ok(w.member(), Command::ThreadArchive(OnThread { thread: done.clone() }));
    let removed = events_of(&archived.events, EventKind::BoardWatchRemoved);
    assert_eq!(removed.len(), 1, "{removed:?}");
    assert_eq!(removed[0].row.id, mine.as_str());
    let ended = events_of(&archived.events, EventKind::BoardScheduleEnded);
    assert_eq!(ended.len(), 1, "{ended:?}");
    assert_eq!((ended[0].row.id.as_str(), &ended[0].detail["state"]), (sent.as_str(), &json!("canceled")));
    assert!(watches_of(&w, &done).is_empty());
    assert_eq!(watches_of(&w, &other).iter().map(|x| x.id.clone()).collect::<Vec<_>>(), [theirs]);
    assert_eq!(w.store.find::<BoardSchedule>(sent.as_str()).unwrap().unwrap().state, ScheduleState::Canceled);
    assert_eq!(w.store.find::<BoardSchedule>(kept.as_str()).unwrap().unwrap().state, ScheduleState::Live);
    // Nothing else is woken or opened for it.
    assert!(events_of(&archived.events, EventKind::ThreadCreated).is_empty());
    assert!(events_of(&archived.events, EventKind::HiveTold).is_empty());

    // Removing a thread does the same, through the same step.
    let gone_watch = watch_id(&w.ok(World::agent(&other), watch("qa/", None)));
    let gone = w.ok(w.member(), Command::ThreadRemove(OnThread { thread: other.clone() }.into()));
    let removed: Vec<&str> = events_of(&gone.events, EventKind::BoardWatchRemoved).iter().map(|e| e.row.id.as_str()).collect();
    assert!(removed.contains(&gone_watch.as_str()), "{removed:?}");
    assert_eq!(w.store.find::<BoardSchedule>(kept.as_str()).unwrap().unwrap().state, ScheduleState::Canceled);
}

/// A watch set to last until an item or outcome closes is removed when it
/// does: an item closed, an item dropped, an outcome closed. Others stay.
/// `until_closed` names an open item or outcome of the watch's project.
#[test]
fn a_watch_until_closed_ends_with_its_item_or_outcome() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let elsewhere = w.project("The office move");
    let lead = w.thread(Some(&launch), "Lead");
    let press = w.outcome(&launch, "Press kit ready");
    let venue = w.outcome(&launch, "Venue booked");
    let (photos, _) = w.file(w.member(), item_under(&press, "The photos"));
    let (copy, _) = w.file(w.member(), item_under(&press, "The copy"));
    let (quotes, _) = w.file(w.member(), item_under(&venue, "The quotes"));
    let boxes = w.outcome(&elsewhere, "Boxes packed");
    let (tape, _) = w.file(w.member(), item_under(&boxes, "Tape"));
    let item = |id: &ItemId| RowRef::new(RowKind::Item, id.as_str());
    let outcome = |id: &OutcomeId| RowRef::new(RowKind::Outcome, id.as_str());

    // Refused: not an item or outcome, of another project, gone or closed.
    for (until, says) in [
        (RowRef::new(RowKind::Thread, lead.as_str()), "an item or an outcome"),
        (item(&tape), "no item"),
        (outcome(&boxes), "no outcome"),
        (RowRef::new(RowKind::Item, "itm_01M7MBR2M0000000000000000Z"), "no item"),
    ] {
        let refused = w.refused(World::agent(&lead), watch("dev/", Some(until)));
        assert!(refused.to_string().contains(says), "{refused}");
    }
    // One of another project is refused as one that is not there: the
    // answer never says an id exists elsewhere.
    let missing = RowRef::new(RowKind::Item, "itm_01M7MBR2M0000000000000000Z");
    let words = |w: &mut World, until: RowRef| w.refused(World::agent(&lead), watch("dev/", Some(until.clone()))).to_string().replace(&until.id, "<id>");
    let (elsewhere_said, missing_said) = (words(&mut w, item(&tape)), words(&mut w, missing));
    assert_eq!(elsewhere_said, missing_said);
    assert!(elsewhere_said.contains("no item <id> in this project"), "{elsewhere_said}");
    let missing_outcome = RowRef::new(RowKind::Outcome, "out_01M7MBR2M0000000000000000Z");
    assert_eq!(words(&mut w, outcome(&boxes)), words(&mut w, missing_outcome));
    let (shut, _) = w.file(w.member(), item_under(&press, "Shut already"));
    w.close(&shut, "Done");
    let refused = w.refused(World::agent(&lead), watch("dev/", Some(item(&shut))));
    assert!(refused.to_string().contains("closed already"), "{refused}");

    let on_photos = watch_id(&w.ok(World::agent(&lead), watch("dev/", Some(item(&photos)))));
    let on_copy = watch_id(&w.ok(World::agent(&lead), watch("dev/", Some(item(&copy)))));
    let on_venue = watch_id(&w.ok(World::agent(&lead), watch("dev/", Some(outcome(&venue)))));
    let always = watch_id(&w.ok(World::agent(&lead), watch("dev/", None)));
    let stored = w.store.find::<BoardWatch>(on_photos.as_str()).unwrap().unwrap();
    assert_eq!(stored.until_closed, Some(item(&photos)));
    let left = |w: &World| watches_of(w, &lead).into_iter().map(|x| x.id).collect::<Vec<_>>();

    let closed = w.close(&photos, "Shot");
    let removed = events_of(&closed.events, EventKind::BoardWatchRemoved);
    assert_eq!(removed.len(), 1, "{removed:?}");
    assert_eq!(removed[0].row.id, on_photos.as_str());
    assert_eq!(removed[0].detail["until_closed"], json!(item(&photos)));
    assert!(!left(&w).contains(&on_photos));

    w.ok(w.member(), Command::ItemDrop(ItemNote { retention_sources: Default::default(), item: copy.clone(), note: "Not needed".into() }));
    assert!(!left(&w).contains(&on_copy));
    assert!(left(&w).contains(&on_venue), "its outcome is still open");

    w.close(&quotes, "Picked");
    let done = w.ok(w.member(), Command::OutcomeClose(OnOutcome { outcome: venue.clone() }));
    let removed = events_of(&done.events, EventKind::BoardWatchRemoved);
    assert_eq!(removed.iter().map(|e| e.row.id.as_str()).collect::<Vec<_>>(), [on_venue.as_str()]);
    assert_eq!(left(&w), [always], "a watch with no end stays");
}

/// The hourly check-in is never for a discussion (HM-1): neither before its
/// turn nor steered into one, quiet, holding a claim, or running past the
/// hour. For other threads it is for a thread at work: before a turn when
/// its last turn ended within the hour or it holds a claim, and in a turn
/// that started quiet only once that turn has itself run the hour.
#[test]
fn the_hourly_check_in_is_never_for_a_discussion_and_for_other_threads_only_at_work() {
    let mut w = World::new();
    let office = w.place("The office machine", 8);
    let launch = w.project("Spring launch");
    w.ok(w.member(), Command::ProjectSetPlaces(ProjectSetPlaces { project: launch.clone(), threads: Some(vec![PlaceSwitch { place: office, on: true }]), jobs: None, job_box: None }));
    let every = w.store.registry_nudge_ms();
    let quiet = w.discussion(&launch, "Quiet talk");
    let claiming = w.discussion(&launch, "Claiming talk");
    let running = w.discussion(&launch, "Running talk");
    let task_quiet = w.thread(Some(&launch), "Quiet task");
    let task_claiming = w.thread(Some(&launch), "Claiming task");
    let task_running = w.thread(Some(&launch), "Running task");
    let start = |w: &mut World, thread: &ThreadId| {
        w.ok(w.member(), send(thread, "Go on"));
        assert_eq!(w.hub(Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: true, move_up_only_if_queued: false })).unwrap().output, Output::Started);
    };
    for (thread, title) in [(&quiet, "Quiet talk"), (&claiming, "Claiming talk"), (&running, "Running talk"), (&task_quiet, "Quiet task"), (&task_claiming, "Claiming task"), (&task_running, "Running task")] {
        w.ok(
            World::agent(thread),
            Command::ThreadRegister(ThreadRegister { thread: Some(thread.clone()), title: title.into(), short_desc: format!("{title}, for a test."), focus_paths: Some(Vec::new()), lineage_note: None, reason: None, expect_revision: None }),
        );
        start(&mut w, thread);
        if thread != &running && thread != &task_running {
            w.hub(Command::HubTurnEnded(OnThread { thread: thread.clone() })).unwrap();
        }
    }
    let press = w.outcome(&launch, "Press kit ready");
    for thread in [&claiming, &task_claiming] {
        let (item, _) = w.file(w.member(), item_under(&press, "The photos"));
        w.claim(thread, &item, 3 * every).unwrap();
    }
    let mut seen: Vec<Event> = Vec::new();

    w.pass(every + MINUTE);
    let preamble = |w: &World, thread: &ThreadId| w.store.registry_preamble(thread, w.now).unwrap();
    for discussion in [&quiet, &claiming, &running] {
        assert_eq!(preamble(&w, discussion), None, "{discussion}: a discussion is never reminded");
    }
    assert_eq!(preamble(&w, &task_quiet), None, "a quiet task thread is not reminded");
    let note = preamble(&w, &task_claiming).expect("at work: reminded");
    assert!(note.stamp && note.text.contains("Hourly check-in") && note.text.contains("Claiming task"), "{note:?}");
    // Past the hour, the running task thread is steered; the running
    // discussion never is.
    seen.extend(w.tick());
    let steered = |events: &[Event], thread: &ThreadId| events_of(events, EventKind::ThreadSteered).into_iter().filter(|e| e.row.id == thread.as_str()).count();
    assert_eq!(steered(&seen, &task_running), 1, "{seen:?}");

    // The quiet ones come back: their turns run past the 30 s grace, and
    // neither is steered; the task thread only once its turn has run the
    // hour, the discussion never.
    start(&mut w, &quiet);
    start(&mut w, &task_quiet);
    w.pass(20 * MINUTE);
    seen.extend(w.tick());
    assert_eq!(steered(&seen, &task_quiet), 0, "a quiet thread back at work is not steered at once");
    w.pass(every);
    seen.extend(w.tick());
    assert_eq!(steered(&seen, &task_quiet), 1, "its turn has run the hour");
    for discussion in [&quiet, &claiming, &running] {
        assert_eq!(steered(&seen, discussion), 0, "{discussion} steered");
        assert!(events_of(&seen, EventKind::ThreadRegistryNudged).iter().all(|e| e.row.id != discussion.as_str()), "{discussion} nudged");
    }
}

/// A `BoardWatch` written before `until_closed` reads as one with no end,
/// and one with no end is written as before: an upgrade and a rollback
/// read each other's rows.
#[test]
fn a_watch_without_until_closed_reads_and_writes_as_before() {
    let old = json!({
        "id": "bwt_01M7MBR2M0000000000000000Z",
        "thread": "thr_01M7MBR2M0000000000000000Z",
        "project": "prj_01M7MBR2M0000000000000000Z",
        "scope": "dev/",
        "on": ["post"],
        "at": 1,
        "rev": 1,
        "created_rev": 1
    });
    let read: BoardWatch = serde_json::from_value(old).unwrap();
    assert_eq!(read.until_closed, None);
    let written = serde_json::to_value(&read).unwrap();
    assert!(written.get("until_closed").is_none(), "{written}");
    let args: BoardWatchArgs = serde_json::from_value(json!({ "scope": "dev/" })).unwrap();
    assert_eq!(args.until_closed, None);
    assert!(serde_json::to_value(&args).unwrap().get("until_closed").is_none());
    // An outcome written with a keeper still reads, and one without as well.
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let press = w.outcome(&launch, "Press kit ready");
    let mut written = serde_json::to_value(w.store.find::<Outcome>(press.as_str()).unwrap().unwrap()).unwrap();
    assert!(written.get("keeper").is_none(), "{written}");
    let none: Outcome = serde_json::from_value(written.clone()).unwrap();
    assert_eq!(none.keeper, None);
    written["keeper"] = json!("thr_01M7MBR2M0000000000000000Z");
    let kept: Outcome = serde_json::from_value(written).unwrap();
    assert!(kept.keeper.is_some());
}

/// The project's current hidden check-in.
fn check_in(w: &World, project: &ProjectId) -> ThreadId {
    let id = w.store.find::<Project>(project.as_str()).unwrap().unwrap().check_in.expect("a check-in");
    assert!(row(w, &id).origin.is_hidden_hub(), "{id} is hidden");
    id
}

/// The thread a change told Hive in, and whether it opened it.
fn told_in(applied: &Applied) -> (ThreadId, bool) {
    let told = events_of(&applied.events, EventKind::HiveTold);
    assert_eq!(told.len(), 1, "{:?}", applied.events);
    (told[0].detail["thread"].as_str().unwrap().parse().unwrap(), told[0].detail["opened"].as_bool().unwrap())
}

/// The lines waiting in a thread's told messages.
fn told_lines(w: &World, thread: &ThreadId) -> Vec<String> {
    told_messages(w, thread).iter().flat_map(|m| m.text.lines().filter_map(|l| l.strip_prefix("- ")).map(str::to_owned).collect::<Vec<_>>()).collect()
}

fn end_turn(w: &mut World, thread: &ThreadId) -> Applied {
    let turn = row(w, thread).turn;
    w.hub(Command::HubTurnEnd(TurnEnd { thread: thread.clone(), turn, how: HowEnded::Completed, reason: None })).unwrap()
}

/// A turn of a thread runs and takes all that waits in it.
fn take_turn(w: &mut World, thread: &ThreadId) {
    let started = w.hub(Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap();
    assert_eq!(started.output, Output::Started, "{:?}", started.output);
    for message in row(w, thread).queued {
        w.hub(Command::HubQueuedSent(QueuedOne { thread: thread.clone(), message: message.id })).unwrap();
    }
}

/// An agent's question never waits behind a check-in's running turn, which
/// may itself be waiting on the asker (a blocking peer question): a fresh
/// check-in takes it. What else Hive is told still joins the running one.
#[test]
fn a_question_while_the_check_in_runs_opens_a_fresh_one() {
    let mut w = World::new();
    w.place("The office machine", 4);
    let launch = w.project("Spring launch");
    let talk = w.discussion(&launch, "The press kit");
    let worker = w.thread(Some(&launch), "Print quotes");
    let press = w.outcome(&launch, "Press kit ready");
    let (photos, _) = w.file(World::agent(&talk), item_under(&press, "The photos"));
    let (copy, _) = w.file(World::agent(&talk), item_under(&press, "The copy"));
    w.claim(&worker, &photos, 60_000).unwrap();
    let (running, _) = told_in(&w.ok(World::agent(&worker), Command::ItemStuck(ItemStuck { retention_sources: Default::default(), item: photos.clone(), reason: "No photographer".into(), epoch: None })));
    take_turn(&mut w, &running);
    assert_eq!(row(&w, &running).state, ThreadState::Running);
    // Not a question: it waits for the running one's next turn (the same
    // task's, HM-2); the copy closing goes to the copy's own.
    let again = w.ok(World::agent(&worker), Command::ItemStuck(ItemStuck { retention_sources: Default::default(), item: photos.clone(), reason: "No studio".into(), epoch: None }));
    assert_eq!(told_in(&again), (running.clone(), false));
    let (copys, opened) = told_in(&w.close(&copy, "Signed off"));
    assert!(opened && copys != running);

    let asked = w.ok(World::agent(&worker), question(&worker, "Matte or gloss?"));
    let (fresh, opened) = told_in(&asked);
    assert!(opened && fresh != running, "a fresh check-in takes it");
    assert!(row(&w, &fresh).origin.is_hidden_hub());
    assert_eq!(raised(&asked).for_hive, Some(fresh.clone()));
    assert_eq!(check_in(&w, &launch), fresh);
    // Its line, the reaction's, then the ask's micro digest (Hive Check-In
    // v2 Slice 3): never a second check-in.
    let lines = told_lines(&w, &fresh);
    assert_eq!(lines[..2], ["A question from Print quotes", REACT_LINE]);
    assert_eq!(lines.len(), 3, "{lines:?}");
    assert!(lines[2].starts_with(pill_record::MICRO_DIGEST_HEAD), "{lines:?}");
    assert!(!told_lines(&w, &running).iter().any(|l| l.starts_with("A question from")));
}

/// A check-in that waits with as many lines as a turn should take is not
/// told more: a fresh one for the same scope takes what comes next.
#[test]
fn a_check_in_full_of_lines_hands_the_next_to_a_fresh_one() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let talk = w.discussion(&launch, "The press kit");
    let worker = w.thread(Some(&launch), "Print quotes");
    let press = w.outcome(&launch, "Press kit ready");
    let (photos, _) = w.file(World::agent(&talk), item_under(&press, "The photos"));
    w.claim(&worker, &photos, HOUR).unwrap();
    let stuck = |w: &mut World, n: usize| w.ok(World::agent(&worker), Command::ItemStuck(ItemStuck { retention_sources: Default::default(), item: photos.clone(), reason: format!("Reason {n}"), epoch: None }));
    let (first, opened) = told_in(&stuck(&mut w, 1));
    assert!(opened);
    // Its first message says the task where it stands: 22 more fill it.
    for n in 2..=22 {
        assert_eq!(told_in(&stuck(&mut w, n)), (first.clone(), false));
    }
    assert_eq!(told_lines(&w, &first).len(), 24, "22 lines, where the task stands and one standing line");
    let (next, opened) = told_in(&stuck(&mut w, 23));
    assert!(opened && next != first);
    assert_eq!(row(&w, &next).origin.hub_scope(), row(&w, &first).origin.hub_scope(), "the same task's");
    let lines = told_lines(&w, &next);
    assert_eq!((lines[0].as_str(), lines.last().unwrap().as_str()), ("Stuck: The photos", REACT_LINE));
    assert_eq!(told_lines(&w, &first).len(), 24, "the full one is told no more");
}

/// The current check-in is not told, and a fresh one opens, when it is
/// archived, blocked on an ask of its own, or taken over by the member.
#[test]
fn a_check_in_that_cannot_take_a_turn_soon_is_passed_for_a_fresh_one() {
    let mut w = World::new();
    w.place("The office machine", 4);
    let launch = w.project("Spring launch");
    // Four closes here come within a close burst's window: its micro
    // check-in would wake Hive in their place (`claim_liveness_and_revocation`).
    let policy = json!({ "name": "project.set_check_in_policy", "args": { "project": launch, "micro_check_ins": false } });
    w.ok(w.member(), serde_json::from_value(policy).expect("a policy"));
    let talk = w.discussion(&launch, "The press kit");
    let press = w.outcome(&launch, "Press kit ready");
    let items: Vec<ItemId> = (1..=4).map(|n| w.file(World::agent(&talk), item_under(&press, &format!("Proof {n}"))).0).collect();
    let (first, opened) = told_in(&w.close(&items[0], "Signed off"));
    assert!(opened);

    // Archived.
    w.ok(w.member(), Command::ThreadArchive(OnThread { thread: first.clone() }));
    let (second, opened) = told_in(&w.close(&items[1], "Signed off"));
    assert!(opened && second != first, "archived: a fresh one");

    // Blocked on an ask of its own.
    let mut ask = match question(&second, "Which printer?") {
        Command::AskRaise(ask) => ask,
        _ => unreachable!(),
    };
    ask.blocking = true;
    w.ok(World::agent(&second), Command::AskRaise(ask));
    let (third, opened) = told_in(&w.close(&items[2], "Signed off"));
    assert!(opened && third != second, "blocked: a fresh one");
    assert!(!told_lines(&w, &second).iter().any(|l| l == "Closed: Proof 3"));

    // The member talks in it.
    for message in row(&w, &third).queued {
        w.ok(w.member(), Command::ThreadQueuedCancel(QueuedOne { thread: third.clone(), message: message.id }));
    }
    w.ok(w.member(), send(&third, "What is left?"));
    let started = w.hub(Command::HubTurnWanted(TurnWanted { thread: third.clone(), person_waiting: true, move_up_only_if_queued: false })).unwrap();
    assert_eq!(started.output, Output::Started);
    let (fourth, opened) = told_in(&w.close(&items[3], "Signed off"));
    assert!(opened && fourth != third, "the member's turn: a fresh one");
    assert!(!told_lines(&w, &third).iter().any(|l| l == "Closed: Proof 4"));
}

/// An agent's question told into a dispatch check-in gets the standing line
/// to react, and the check-in is not archived while the question it was
/// told stays open, even after a turn that left it unanswered; once it is
/// answered, the next clean end archives it.
#[test]
fn a_dispatch_check_in_told_a_question_keeps_it_until_it_is_answered() {
    let mut w = World::new();
    w.place("The office machine", 4);
    let launch = w.project("Spring launch");
    let talk = w.discussion(&launch, "The press kit");
    let worker = w.thread(Some(&launch), "Print quotes");
    let press = w.outcome(&launch, "Press kit ready");
    // Filed by the member and nobody has it: the task's worker opens. A
    // question about no task goes to the project's check-in.
    let filed = w.ok(w.member(), Command::ItemFile(item_under(&press, "The photos")));
    let (task, _) = told_in(&filed);
    assert!(told_lines(&w, &task).iter().any(|l| l == pill_record::DISPATCH_LINE), "{:?}", told_lines(&w, &task));

    let asked = w.ok(World::agent(&worker), question(&worker, "Matte or gloss?"));
    let (dispatch, opened) = told_in(&asked);
    assert!(opened && dispatch != task);
    assert_eq!(check_in(&w, &launch), dispatch);
    let ask = raised(&asked);
    assert_eq!(ask.for_hive, Some(dispatch.clone()));
    let lines = told_lines(&w, &dispatch);
    assert!(lines.iter().any(|l| l == "A question from Print quotes") && lines.iter().any(|l| l == REACT_LINE), "{lines:?}");

    // A turn that ends cleanly without answering: kept.
    take_turn(&mut w, &dispatch);
    let ended = end_turn(&mut w, &dispatch);
    assert!(events_of(&ended.events, EventKind::ThreadArchived).is_empty(), "kept while its question is open");
    assert_eq!(row(&w, &dispatch).state, ThreadState::Warm);

    // Answered by another Hive thread (any may): archived at once, held by
    // nothing else (#3250), with no turn of its own needed.
    let answered = w.ok(World::agent(&talk), answer(&ask.id, text("Matte")));
    assert_eq!(events_of(&answered.events, EventKind::ThreadArchived).iter().filter(|e| e.row.id == dispatch.to_string()).count(), 1, "{:?}", answered.events);
    assert_eq!(row(&w, &dispatch).state, ThreadState::Archived);
}

/// A check-in kept only by a watch that lasts until an item closes is
/// archived once that item closes and the watch goes with it.
#[test]
fn a_check_in_kept_only_by_an_until_closed_watch_is_archived_when_it_ends() {
    let mut w = World::new();
    w.place("The office machine", 4);
    let launch = w.project("Spring launch");
    let talk = w.discussion(&launch, "The press kit");
    let worker = w.thread(Some(&launch), "Print quotes");
    let press = w.outcome(&launch, "Press kit ready");
    let (photos, _) = w.file(World::agent(&talk), item_under(&press, "The photos"));
    w.claim(&worker, &photos, 60_000).unwrap();
    let (hive, _) = told_in(&w.ok(World::agent(&worker), Command::ItemStuck(ItemStuck { retention_sources: Default::default(), item: photos.clone(), reason: "No photographer".into(), epoch: None })));
    take_turn(&mut w, &hive);
    w.ok(World::agent(&hive), watch("dev/", Some(RowRef::new(RowKind::Item, photos.as_str()))));
    let ended = end_turn(&mut w, &hive);
    assert!(events_of(&ended.events, EventKind::ThreadArchived).is_empty(), "its watch keeps it");
    assert_eq!(row(&w, &hive).state, ThreadState::Warm);

    let closed = w.close(&photos, "Shot");
    assert!(events_of(&closed.events, EventKind::ThreadArchived).iter().any(|e| e.row.id == hive.as_str()), "{:?}", closed.events);
    assert_eq!(row(&w, &hive).state, ThreadState::Archived);
}
