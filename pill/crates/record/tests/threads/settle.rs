//! Settling a thread and bringing it back.
//!
//! The member archives a discussion or a thread to settle it, and may bring
//! it back: asleep, taking messages again. A thread of an archived project
//! stays where it is.
//!
//! Run with `cargo test -p pill-record --test threads settle::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

fn state(w: &World, thread: &ThreadId) -> ThreadState {
    w.store.find::<Thread>(thread.as_str()).unwrap().unwrap().state
}

#[test]
fn a_settled_thread_comes_back_asleep() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let talk = w.thread(Some(&launch), "Launch plans");
    let alone = w.thread(None, "Weekend plans");
    let on = |thread: &ThreadId| OnThread { thread: thread.clone() };
    for thread in [&talk, &alone] {
        w.ok(w.member(), Command::ThreadArchive(on(thread)));
        assert_eq!(state(&w, thread), ThreadState::Archived);
        // Only the member brings one back: a thread's call asks him.
        assert!(matches!(
            w.ok(World::agent(thread), Command::ThreadUnarchive(on(thread))).output,
            Output::Raised { .. }
        ));
        assert_eq!(state(&w, thread), ThreadState::Archived);
        let back = w.ok(w.member(), Command::ThreadUnarchive(on(thread)));
        assert_eq!(events_of(&back.events, EventKind::ThreadUnarchived).len(), 1);
        assert_eq!(state(&w, thread), ThreadState::Asleep);
        // Again: nothing to do.
        assert!(matches!(
            w.ok(w.member(), Command::ThreadUnarchive(on(thread))).output,
            Output::Skipped { .. }
        ));
    }
    // A snooze is kept and ended on the thread itself, a project's discussion as any thread.
    for thread in [&talk, &alone] {
        let snoozed = |w: &World| w.store.find::<Thread>(thread.as_str()).unwrap().unwrap().snoozed_until;
        let out = w.ok(w.member(), Command::ThreadSnooze(ThreadSnooze { thread: thread.clone(), until: Some(9_000_000) }));
        assert_eq!(events_of(&out.events, EventKind::ThreadSnoozed).len(), 1);
        assert_eq!(snoozed(&w), Some(9_000_000));
        w.ok(w.member(), Command::ThreadSnooze(ThreadSnooze { thread: thread.clone(), until: None }));
        assert_eq!(snoozed(&w), None);
    }

    // A thread of an archived project stays settled.
    w.ok(w.member(), Command::ThreadArchive(on(&talk)));
    w.ok(w.member(), Command::ProjectArchive(OnProject { project: launch.clone() }));
    assert!(matches!(
        w.refused(w.member(), Command::ThreadUnarchive(on(&talk))),
        Rejected::Conflict { .. }
    ));
}

// ------------------------------------------------- a member writes in a settled thread

fn row(w: &World, thread: &ThreadId) -> Thread {
    w.store.find::<Thread>(thread.as_str()).unwrap().unwrap()
}

fn say(thread: &ThreadId, text: &str) -> Command {
    Command::ThreadSend(ThreadText { thread: thread.clone(), text: text.into(), mentions: Vec::new(), execution_target: None, draft: None })
}

fn say_attached(thread: &ThreadId, text: &str) -> Command {
    Command::ThreadSendAttached(pill_proto::attach::SendAttached {
        thread: thread.clone(),
        text: text.into(),
        notes: Vec::new(),
        refs: Vec::new(),
        events: Vec::new(),
        steer: false,
        mentions: Vec::new(),
        attachments: Vec::new(),
        files: Vec::new(),
        stored: Vec::new(),
        promoted_files: Vec::new(),
        execution_target: None,
        draft: None,
    })
}

fn settle(w: &mut World, thread: &ThreadId) {
    w.ok(w.member(), Command::ThreadArchive(OnThread { thread: thread.clone() }));
    assert_eq!(state(w, thread), ThreadState::Archived);
}

/// The kinds of the events a restore and a message tell about the thread
/// itself, in the order told: helpers brought back with it tell their own.
fn told(applied: &Applied, thread: &ThreadId) -> Vec<EventKind> {
    applied
        .events
        .iter()
        .filter(|e| e.row.id == thread.as_str())
        .map(|e| e.kind)
        .filter(|k| matches!(k, EventKind::ThreadUnarchived | EventKind::ThreadRenamed | EventKind::ThreadMessageQueued))
        .collect()
}

/// A member's message in a settled thread, at Home or a project's
/// discussion, brings it back as Restore does and queues the message, in one
/// command: `thread.unarchived` first.
#[test]
fn a_members_message_brings_a_settled_thread_back_and_is_queued() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let alone = w.thread(None, "Weekend plans");
    let talk = w.discussion(&launch, "Launch plans");
    for (i, thread) in [&alone, &talk].into_iter().enumerate() {
        settle(&mut w, thread);
        w.pass(60_000);
        let queued = row(&w, thread).queued.len();
        let sent = if i == 0 { w.ok(w.member(), say(thread, "Back to it")) } else { w.ok(w.member(), say_attached(thread, "Back to it")) };
        assert_eq!(told(&sent, thread), vec![EventKind::ThreadUnarchived, EventKind::ThreadMessageQueued]);
        let back = row(&w, thread);
        assert_eq!(back.state, ThreadState::Asleep);
        assert_eq!(back.settle_after_at, Some(w.now), "a fresh auto-settle window from the message");
        assert!(!back.holds_work);
        assert_eq!(back.queued.len(), queued + 1);
        assert!(back.queued.last().unwrap().text.contains("Back to it"));
        // Brought back, a message after it is a message as any.
        let again = w.ok(w.member(), say(thread, "And another thing"));
        assert_eq!(told(&again, thread), vec![EventKind::ThreadMessageQueued]);
    }
}

/// An untitled settled thread is named by the member's message as it comes
/// back: back first, then named, then the message, by either command; and
/// the name is written once.
#[test]
fn an_untitled_settled_thread_comes_back_then_is_named_then_takes_the_message() {
    let mut w = World::new();
    for attached in [false, true] {
        let thread: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(new_thread(None, ""))));
        assert!(row(&w, &thread).title.is_empty());
        settle(&mut w, &thread);
        let text = "Plan the spring launch party";
        let sent = if attached { w.ok(w.member(), say_attached(&thread, text)) } else { w.ok(w.member(), say(&thread, text)) };
        assert_eq!(
            told(&sent, &thread),
            vec![EventKind::ThreadUnarchived, EventKind::ThreadRenamed, EventKind::ThreadMessageQueued],
            "attached: {attached}"
        );
        let back = row(&w, &thread);
        assert_eq!(back.state, ThreadState::Asleep);
        assert!(!back.title.is_empty(), "named from the message");
        let renamed = events_of(&sent.events, EventKind::ThreadRenamed);
        assert_eq!(renamed[0].detail["title"], back.title.as_str());
    }
}

/// A message refused for what it says (no words, a tag the record cannot
/// stand behind) leaves the thread settled: nothing is told or written.
#[test]
fn a_refused_message_leaves_the_thread_settled() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let talk = w.discussion(&launch, "Launch plans");
    let untitled: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(new_thread(None, ""))));
    let gone: RoleId = "rol_01ARZ3NDEKTSV4RRFFQ69G5FAV".parse().unwrap();
    let ghost = TurnMention::Role { role: gone.clone(), name: "Ghost".into() };
    for thread in [&talk, &untitled] {
        settle(&mut w, thread);
        let before = row(&w, thread);
        let tagged = |attached: bool| match attached {
            false => Command::ThreadSend(ThreadText { thread: thread.clone(), text: "Ask @Ghost".into(), mentions: vec![ghost.clone()], execution_target: None, draft: None }),
            true => {
                let Command::ThreadSendAttached(mut a) = say_attached(thread, "Ask @Ghost") else { unreachable!() };
                a.mentions = vec![ghost.clone()];
                Command::ThreadSendAttached(a)
            }
        };
        for (what, command) in [
            ("empty thread.send", say(thread, "  ")),
            ("empty thread.send_attached", say_attached(thread, "  ")),
            ("tagged thread.send", tagged(false)),
            ("tagged thread.send_attached", tagged(true)),
        ] {
            let refused = w.refused(w.member(), command);
            assert!(!matches!(refused, Rejected::Conflict { .. }), "{what}: refused for what it says, {refused}");
            assert_eq!(row(&w, thread), before, "{what}: still settled, untouched (no title either)");
        }
    }
}

/// A settled thread of an archived project stays settled: the member's
/// message is refused as Restore is, and nothing is written.
#[test]
fn a_message_in_a_settled_thread_of_an_archived_project_is_refused() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let talk = w.discussion(&launch, "Launch plans");
    settle(&mut w, &talk);
    w.ok(w.member(), Command::ProjectArchive(OnProject { project: launch.clone() }));
    let before = row(&w, &talk);
    assert_eq!(before.state, ThreadState::Archived);
    for command in [say(&talk, "Back to it"), say_attached(&talk, "Back to it")] {
        let refused = w.refused(w.member(), command);
        assert!(matches!(refused, Rejected::Conflict { .. }) && refused.to_string().contains("its project is archived"), "{refused}");
        assert_eq!(row(&w, &talk), before);
    }
}

/// Only the member brings a settled thread back by writing in it: a thread,
/// a routine, someone outside and the hub are refused as before.
#[test]
fn anyone_but_the_member_is_refused_in_a_settled_thread() {
    let mut w = World::new();
    let alone = w.thread(None, "Weekend plans");
    let other = w.thread(None, "Errands");
    settle(&mut w, &alone);
    let before = row(&w, &alone);
    let routine: RoutineId = made(&w.ok(
        w.member(),
        Command::RoutineCreate(RoutineCreate {
            id: None,
            scope: Scope::Workspace,
            name: "Morning brief".into(),
            note: String::new(),
            reads: None,
            when: RoutineWhen::Manual,
            does: RoutineDoes::Turn { text: "Sum up the night.".into(), thread: None, role: None, to: RoutineTarget::SameThread, model: None, harness: None, effort: None, speed: None },
            settings: RoutineSettings::default(),
            gate: None,
        }),
    ));
    // It acts only during a run of its own.
    w.hub(Command::HubRunStarted(RunStart { id: None, routine: routine.clone(), asked: true, cause: None })).unwrap();
    let routine = Actor::Routine { routine };
    for (who, by) in [
        ("a thread", World::agent(&other)),
        ("itself", World::agent(&alone)),
        ("a routine", routine),
        ("outside", Actor::Outside { name: "ci".into() }),
        ("the hub", Actor::Hub),
    ] {
        for (what, command) in [("thread.send", say(&alone, "Wake up")), ("thread.send_attached", say_attached(&alone, "Wake up"))] {
            let refused = match w.send(by.clone(), command) {
                Ok(applied) => panic!("{who}, {what}: accepted, {:?}", applied.output),
                Err(rejected) => rejected,
            };
            if who == "a routine" && what == "thread.send_attached" {
                // A routine never sends with attachments, settled or not.
                assert!(matches!(refused, Rejected::NotAllowed { .. }), "{who}, {what}: {refused}");
            } else {
                assert!(matches!(refused, Rejected::Conflict { .. }) && refused.to_string().contains("the thread is archived"), "{who}, {what}: {refused}");
            }
            assert_eq!(row(&w, &alone), before, "{who}, {what}");
        }
    }
}
