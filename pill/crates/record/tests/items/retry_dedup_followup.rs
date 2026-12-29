//! A thread's blind retry of a message or a question is the call it
//! repeats, not a second one.
//!
//! A thread whose `thread.send` (or `thread.send_attached`) timed out while
//! the record kept the message, and that sends the very same message again
//! within two minutes while the first still waits, gets nothing more: no
//! second message queued, no second `ThreadMessageQueued`, nothing woken.
//! Anything else is a new message: other words, tags, target or structure,
//! another sender, the member's, a retry after the window, or one after the
//! first was delivered or cancelled. So are the same words once it has said
//! something else in between ("hold", "go ahead", "hold"), or on another
//! routine's run or word of the member. A peer question's copy, a message
//! the hub folded or put back and a channel's are never what a send repeats.
//!
//! A `thread.ask_peer` not blocking, asked again by the same thread in the
//! same words (spaces around them aside) within two minutes while the
//! first is still open, is that question again: the same id, no second
//! question, copy, steer or `ThreadPeerAsked`, even on the asker's next
//! turn, and even once the asked thread is held by an ask of its own.
//! Stopping a blocking wait is as before, and a blocking question is never
//! what a question not blocking repeats.
//!
//! Run with `cargo test -p pill-record --test items retry_dedup_followup::`.

use crate::common;

use common::*;
use pill_proto::attach::{RefKind, Reference, SendAttached};
use pill_proto::command::*;
use pill_proto::*;
use pill_record::SqliteStore;

const WINDOW: Millis = 120_000;
const CONTEXT: &str = "A thread asks so its work can go on: this ask is a test fixture.";

fn row(w: &World, thread: &ThreadId) -> Thread {
    w.store.find::<Thread>(thread.as_str()).unwrap().unwrap()
}

fn queued(w: &World, thread: &ThreadId) -> Vec<QueuedMessage> {
    row(w, thread).queued
}

fn says(to: &ThreadId, text: &str) -> Command {
    Command::ThreadSend(ThreadText { thread: to.clone(), text: text.into(), mentions: Vec::new(), execution_target: None, draft: None })
}

fn says_with(to: &ThreadId, text: &str, mentions: Vec<TurnMention>, execution_target: Option<ExecutionTarget>) -> Command {
    Command::ThreadSend(ThreadText { thread: to.clone(), text: text.into(), mentions, execution_target, draft: None })
}

fn carrying(to: &ThreadId, text: &str, refs: Vec<Reference>) -> Command {
    Command::ThreadSendAttached(SendAttached {
        thread: to.clone(),
        text: text.into(),
        notes: Vec::new(),
        refs,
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

fn ask(to: &ThreadId, text: &str) -> Command {
    Command::ThreadAskPeer(ThreadAskPeer { thread: to.clone(), text: text.into(), blocking: false, wait: None })
}

fn ask_and_wait(to: &ThreadId, text: &str) -> Command {
    Command::ThreadAskPeer(ThreadAskPeer { thread: to.clone(), text: text.into(), blocking: true, wait: None })
}

fn answer(question: &str, text: &str) -> Command {
    Command::ThreadAnswerPeer(ThreadAnswerPeer { question: question.into(), text: text.into() })
}

fn wants(thread: &ThreadId) -> Command {
    Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: false, move_up_only_if_queued: false })
}

fn ends(thread: &ThreadId, turn: &TurnId) -> Command {
    Command::HubTurnEnd(TurnEnd { thread: thread.clone(), turn: Some(turn.clone()), how: HowEnded::Completed, reason: None })
}

fn asked(applied: &Applied) -> String {
    match &applied.output {
        Output::PeerAsked { question } => question.clone(),
        other => panic!("asking gave {other:?}"),
    }
}

/// The message heading `thread`'s queue, taken by its running turn.
fn taken(w: &mut World, thread: &ThreadId) {
    let head = queued(w, thread)[0].id.clone();
    w.hub(Command::HubQueuedSent(QueuedOne { thread: thread.clone(), message: head })).unwrap();
}

/// Ends the turn `thread` runs, if one does, and starts its next on what
/// `by` says to it.
fn next_turn(w: &mut World, thread: &ThreadId, by: Actor) {
    if let Some(turn) = row(w, thread).turn {
        w.hub(ends(thread, &turn)).unwrap();
    }
    assert!(queued(w, thread).is_empty(), "the premise: nothing else waits for it");
    match by {
        Actor::Routine { .. } => w.hub(Command::HubSteerFolded(SteerFolded::plain(thread.clone(), "Post the summary.".into(), by, Vec::new(), None))).unwrap(),
        by => w.ok(by, says(thread, "Go on.")),
    };
    w.hub(wants(thread)).unwrap();
    assert_eq!(row(w, thread).state, ThreadState::Running, "the premise: its turn runs");
    taken(w, thread);
}

fn routine(w: &mut World, project: &ProjectId) -> RoutineId {
    let create = serde_json::json!({ "name": "routine.create", "args": {
        "scope": { "kind": "project", "project": project },
        "name": "Morning post",
        "when": { "kind": "manual" },
        "does": { "kind": "turn", "text": "Post the summary." },
    } });
    made(&w.ok(w.member(), serde_json::from_value(create).unwrap()))
}

/// A send the record takes as a retry of one it kept: done, and not one
/// message or event more.
fn sent_again(w: &mut World, by: &ThreadId, command: Command, to: &ThreadId) {
    let before = queued(w, to);
    let again = w.ok(World::agent(by), command);
    assert!(matches!(again.output, Output::MessageQueued { .. }), "{:?}", again.output);
    assert!(again.events.is_empty(), "nothing queued, told or woken again: {:?}", again.events);
    assert_eq!(queued(w, to), before, "no message more");
}

/// A send that is a new message: one more queued, and told.
fn sent_anew(w: &mut World, by: Actor, command: Command, to: &ThreadId) {
    let before = queued(w, to).len();
    let applied = w.ok(by, command);
    assert_eq!(events_of(&applied.events, EventKind::ThreadMessageQueued).len(), 1, "{:?}", applied.events);
    assert_eq!(queued(w, to).len(), before + 1, "a new message");
}

/// A question the record takes as a retry of one still open: the same id,
/// and not one question, copy or event more.
fn asked_again(w: &mut World, by: &ThreadId, command: Command, to: &ThreadId, first: &str) {
    let (questions, copies) = (row(w, to).peer_questions, queued(w, to));
    let again = w.ok(World::agent(by), command);
    assert_eq!(asked(&again), first, "the retry is the question asked");
    assert!(again.events.is_empty(), "nothing asked, steered or woken again: {:?}", again.events);
    assert_eq!(row(w, to).peer_questions, questions, "no question more");
    assert_eq!(queued(w, to), copies, "no copy more");
}

/// A question asked anew: a new id, one more open, and told.
fn asked_anew(w: &mut World, by: &ThreadId, command: Command, to: &ThreadId, first: &str) -> String {
    let before = row(w, to).peer_questions.len();
    let applied = w.ok(World::agent(by), command);
    let question = asked(&applied);
    assert_ne!(question, first, "a new question");
    assert_eq!(events_of(&applied.events, EventKind::ThreadPeerAsked).len(), 1, "{:?}", applied.events);
    assert_eq!(row(w, to).peer_questions.len(), before + 1);
    question
}

/// Case 1: The same thread's exact retry within the window, up to its very
/// edge, is the message it sent.
#[test]
fn a_threads_exact_send_retry_within_the_window_is_the_message_it_sent() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let kit = w.thread(Some(&launch), "Write the kit");
    let quotes = w.thread(Some(&launch), "Check the quotes");
    sent_anew(&mut w, World::agent(&kit), says(&quotes, "The kit is ready for quotes."), &quotes);
    sent_again(&mut w, &kit, says(&quotes, "The kit is ready for quotes."), &quotes);
    w.pass(WINDOW);
    sent_again(&mut w, &kit, says(&quotes, "The kit is ready for quotes."), &quotes);
    assert_eq!(queued(&w, &quotes).len(), 1);
}

/// Case 2: Past the window it is a new message.
#[test]
fn a_send_retry_after_the_window_is_a_new_message() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let kit = w.thread(Some(&launch), "Write the kit");
    let quotes = w.thread(Some(&launch), "Check the quotes");
    sent_anew(&mut w, World::agent(&kit), says(&quotes, "The kit is ready for quotes."), &quotes);
    w.pass(WINDOW + 1);
    sent_anew(&mut w, World::agent(&kit), says(&quotes, "The kit is ready for quotes."), &quotes);
    assert_eq!(queued(&w, &quotes).len(), 2);
}

/// Case 3: Other words, tags or target within the window are a new message.
#[test]
fn a_different_send_within_the_window_is_a_new_message() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let kit = w.thread(Some(&launch), "Write the kit");
    let quotes = w.thread(Some(&launch), "Check the quotes");
    sent_anew(&mut w, World::agent(&kit), says(&quotes, "The kit is ready for quotes."), &quotes);
    sent_anew(&mut w, World::agent(&kit), says(&quotes, "The kit is ready for photos."), &quotes);

    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);
    let tagged = vec![TurnMention::Role { role: workhorse, name: String::new() }];
    sent_anew(&mut w, World::agent(&kit), says_with(&quotes, "The kit is ready for quotes.", tagged.clone(), None), &quotes);
    // Its own retry, tags and all, is the tagged one again.
    sent_again(&mut w, &kit, says_with(&quotes, "The kit is ready for quotes.", tagged, None), &quotes);
    assert_eq!(queued(&w, &quotes).len(), 3);

    // Where the turn that takes it runs: a thread names one for itself.
    let standard = ExecutionTarget { speed: Some("standard".into()), ..ExecutionTarget::default() };
    sent_anew(&mut w, World::agent(&kit), says(&kit, "Go on with the kit."), &kit);
    sent_anew(&mut w, World::agent(&kit), says_with(&kit, "Go on with the kit.", Vec::new(), Some(standard.clone())), &kit);
    sent_again(&mut w, &kit, says_with(&kit, "Go on with the kit.", Vec::new(), Some(standard)), &kit);
    // Plain again, after the targeted one: no longer its newest, so new.
    sent_anew(&mut w, World::agent(&kit), says(&kit, "Go on with the kit."), &kit);
    assert_eq!(queued(&w, &kit).len(), 3);
}

/// Case 4: Another thread's same message, or the member's, is its own.
#[test]
fn another_senders_same_message_is_its_own() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let kit = w.thread(Some(&launch), "Write the kit");
    let captions = w.thread(Some(&launch), "Write the captions");
    let quotes = w.thread(Some(&launch), "Check the quotes");
    sent_anew(&mut w, World::agent(&kit), says(&quotes, "Ready when you are."), &quotes);
    sent_anew(&mut w, World::agent(&captions), says(&quotes, "Ready when you are."), &quotes);
    let member = w.member();
    sent_anew(&mut w, member.clone(), says(&quotes, "Ready when you are."), &quotes);
    // The member's own, sent again, is never taken for a retry.
    sent_anew(&mut w, member, says(&quotes, "Ready when you are."), &quotes);
    assert_eq!(queued(&w, &quotes).len(), 4);
}

/// Case 5: Once the first was delivered or cancelled, the same words are a
/// new message.
#[test]
fn a_send_after_the_first_left_the_queue_is_a_new_message() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let kit = w.thread(Some(&launch), "Write the kit");
    let quotes = w.thread(Some(&launch), "Check the quotes");
    sent_anew(&mut w, World::agent(&kit), says(&quotes, "Ready when you are."), &quotes);
    let first = queued(&w, &quotes)[0].id.clone();
    w.hub(Command::HubQueuedSent(QueuedOne { thread: quotes.clone(), message: first })).unwrap();
    assert!(queued(&w, &quotes).is_empty());
    sent_anew(&mut w, World::agent(&kit), says(&quotes, "Ready when you are."), &quotes);

    let second = queued(&w, &quotes)[0].id.clone();
    w.ok(World::agent(&kit), Command::ThreadQueuedCancel(QueuedOne { thread: quotes.clone(), message: second }));
    assert!(queued(&w, &quotes).is_empty());
    sent_anew(&mut w, World::agent(&kit), says(&quotes, "Ready when you are."), &quotes);
    assert_eq!(queued(&w, &quotes).len(), 1);
}

/// Case 6: A peer question's copy in the queue, in the same words from the
/// same thread, is a question: a message is never taken for its retry.
#[test]
fn a_send_never_collides_with_a_peer_questions_copy() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let kit = w.thread(Some(&launch), "Write the kit");
    let quotes = w.thread(Some(&launch), "Check the quotes");
    let question = asked(&w.ok(World::agent(&kit), ask(&quotes, "Which photos?")));
    assert_eq!(queued(&w, &quotes).iter().map(|m| m.id.clone()).collect::<Vec<_>>(), vec![question.clone()]);
    sent_anew(&mut w, World::agent(&kit), says(&quotes, "Which photos?"), &quotes);
    // The message's own retry is the message.
    sent_again(&mut w, &kit, says(&quotes, "Which photos?"), &quotes);
    assert_eq!(queued(&w, &quotes).len(), 2);
    assert_eq!(row(&w, &quotes).peer_questions.len(), 1);
}

/// Case 7: `thread.send_attached` retried is the message it sent; a plain
/// send of its words is not that structured message.
#[test]
fn a_send_attached_retry_is_the_message_and_a_plain_send_is_not() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let kit = w.thread(Some(&launch), "Write the kit");
    let quotes = w.thread(Some(&launch), "Check the quotes");
    let refs = || vec![Reference { kind: RefKind::Project, id: launch.to_string() }];
    sent_anew(&mut w, World::agent(&kit), carrying(&quotes, "Have a look at this", refs()), &quotes);
    assert_eq!(queued(&w, &quotes)[0].attached, Some(true));
    sent_again(&mut w, &kit, carrying(&quotes, "Have a look at this", refs()), &quotes);
    w.pass(WINDOW);
    sent_again(&mut w, &kit, carrying(&quotes, "Have a look at this", refs()), &quotes);
    assert_eq!(queued(&w, &quotes).len(), 1);
    // The same words sent plain are another message.
    sent_anew(&mut w, World::agent(&kit), says(&quotes, "Have a look at this"), &quotes);
    assert_eq!(queued(&w, &quotes)[1].attached, Some(false));
    assert_eq!(queued(&w, &quotes).len(), 2);
}

/// Case 8: A question not blocking, asked again in the same words within
/// the window, is the question asked: to a thread at rest (its copy
/// queued) or one running (steered into its turn), padded or not, and on
/// the asker's next turn.
#[test]
fn a_threads_exact_question_retry_within_the_window_is_the_question_asked() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let kit = w.thread(Some(&launch), "Write the kit");
    let quotes = w.thread(Some(&launch), "Check the quotes");
    let captions = w.thread(Some(&launch), "Write the captions");

    // At rest: its copy waits in the queue.
    let first = asked(&w.ok(World::agent(&kit), ask(&quotes, "Which photos?")));
    assert_eq!(queued(&w, &quotes).len(), 1);
    asked_again(&mut w, &kit, ask(&quotes, "Which photos?"), &quotes, &first);
    asked_again(&mut w, &kit, ask(&quotes, "  Which photos?\n"), &quotes, &first);
    w.pass(WINDOW);
    asked_again(&mut w, &kit, ask(&quotes, "Which photos?"), &quotes, &first);
    assert_eq!((row(&w, &quotes).peer_questions.len(), queued(&w, &quotes).len()), (1, 1));

    // Running: steered into its turn, nothing queued.
    w.hub(wants(&captions)).unwrap();
    let font = asked(&w.ok(World::agent(&kit), ask(&captions, "Which font?")));
    assert!(queued(&w, &captions).is_empty());
    asked_again(&mut w, &kit, ask(&captions, "Which font?"), &captions, &font);

    // Across the asker's turns.
    w.hub(wants(&kit)).unwrap();
    let credits = asked(&w.ok(World::agent(&kit), ask(&captions, "And the credits?")));
    let turn = row(&w, &kit).turn.clone().expect("a turn runs");
    w.hub(ends(&kit, &turn)).unwrap();
    w.hub(wants(&kit)).unwrap();
    assert_ne!(row(&w, &kit).turn, Some(turn), "the next turn");
    asked_again(&mut w, &kit, ask(&captions, "And the credits?"), &captions, &credits);
    assert_eq!(row(&w, &captions).peer_questions.len(), 2);
}

/// Case 9: Past the window, in other words, from another thread, or once
/// answered, it is a new question.
#[test]
fn a_question_retry_after_the_window_or_otherwise_different_is_new() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let kit = w.thread(Some(&launch), "Write the kit");
    let quotes = w.thread(Some(&launch), "Check the quotes");
    let captions = w.thread(Some(&launch), "Write the captions");
    let first = asked(&w.ok(World::agent(&kit), ask(&quotes, "Which photos?")));
    asked_anew(&mut w, &kit, ask(&quotes, "Which photos for the cover?"), &quotes, &first);
    let theirs = asked_anew(&mut w, &captions, ask(&quotes, "Which photos?"), &quotes, &first);
    // Each asker's own retry is its own question.
    asked_again(&mut w, &captions, ask(&quotes, "Which photos?"), &quotes, &theirs);
    w.pass(WINDOW + 1);
    let later = asked_anew(&mut w, &kit, ask(&quotes, "Which photos?"), &quotes, &first);

    // Answered, the same words ask anew.
    w.ok(World::agent(&quotes), answer(&later, "The two from the shoot."));
    let after = asked_anew(&mut w, &kit, ask(&quotes, "Which photos?"), &quotes, &later);
    assert_ne!(after, first);
}

/// Case 10: Asked again not blocking by the turn waiting on it, a blocking
/// question stops being waited on, as before; it is never what a question
/// not blocking repeats.
#[test]
fn stopping_a_blocking_wait_is_kept_and_never_a_retry() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let kit = w.thread(Some(&launch), "Write the kit");
    let quotes = w.thread(Some(&launch), "Check the quotes");
    w.hub(wants(&kit)).unwrap();
    w.hub(wants(&quotes)).unwrap();

    let held = asked(&w.ok(World::agent(&kit), ask_and_wait(&quotes, "Is the build green?")));
    let stopped = w.ok(World::agent(&kit), ask(&quotes, "Is the build green?"));
    assert_eq!(asked(&stopped), held, "the same question");
    assert_eq!(events_of(&stopped.events, EventKind::ThreadPeerWaited).len(), 1, "it stops waiting");
    assert!(events_of(&stopped.events, EventKind::ThreadPeerAsked).is_empty());
    assert_eq!(row(&w, &kit).waiting_on, None);

    // Not waiting any more: the blocking one is not what this repeats.
    let loose = asked_anew(&mut w, &kit, ask(&quotes, "Is the build green?"), &quotes, &held);
    asked_again(&mut w, &kit, ask(&quotes, "Is the build green?"), &quotes, &loose);
    assert_eq!(row(&w, &quotes).peer_questions.len(), 2);
}

/// Case 11: Held since by a blocking ask of its own, the asked thread
/// still gives a retry back the question it was asked, not a refusal; a
/// new question is refused as before.
#[test]
fn a_question_retry_while_the_peer_is_held_by_its_own_ask_is_the_question() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let kit = w.thread(Some(&launch), "Write the kit");
    let quotes = w.thread(Some(&launch), "Check the quotes");
    w.hub(wants(&quotes)).unwrap();
    let first = asked(&w.ok(World::agent(&kit), ask(&quotes, "Which photos?")));

    w.ok(
        World::agent(&quotes),
        Command::AskRaise(AskRaise {
            deliverables: Vec::new(),
            retention_sources: Default::default(),
            kept_media: Vec::new(),
            project: None,
            id: None,
            item: None,
            thread: Some(quotes.clone()),
            to: None,
            title: "Which venue?".into(),
            attachments: Vec::new(),
            blocking: true,
            gate: None,
            gates: Vec::new(),
            parts: vec![serde_json::from_value(PartKind::Text.example()).unwrap()],
            together: false,
            brief: pill_proto::Brief { context: CONTEXT.into(), ..Default::default() },
            blocks: Vec::new(),
        }),
    );
    asked_again(&mut w, &kit, ask(&quotes, "Which photos?"), &quotes, &first);
    let refused = w.refused(World::agent(&kit), ask(&quotes, "And the captions?"));
    assert!(matches!(&refused, Rejected::Conflict { .. }) && refused.to_string().contains("waits for its own ask"), "{refused}");
}

/// Case 12: Said again after something else ("hold", "go ahead", "hold"),
/// the same words are the sender's latest instruction, never a retry of
/// the first: all three wait, in order. Another sender's message, or a
/// question of its own, in between changes nothing.
#[test]
fn the_same_words_after_something_else_are_a_new_message() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let kit = w.thread(Some(&launch), "Write the kit");
    let captions = w.thread(Some(&launch), "Write the captions");
    let quotes = w.thread(Some(&launch), "Check the quotes");
    for text in ["Hold the merge.", "Go ahead and merge.", "Hold the merge."] {
        sent_anew(&mut w, World::agent(&kit), says(&quotes, text), &quotes);
    }
    let texts: Vec<String> = queued(&w, &quotes).into_iter().map(|m| m.text).collect();
    assert_eq!(texts, ["Hold the merge.", "Go ahead and merge.", "Hold the merge."]);

    // The last one's own retry is that one, whoever else wrote since.
    sent_again(&mut w, &kit, says(&quotes, "Hold the merge."), &quotes);
    sent_anew(&mut w, World::agent(&captions), says(&quotes, "The captions are in."), &quotes);
    w.ok(World::agent(&kit), ask(&quotes, "Which photos?"));
    sent_again(&mut w, &kit, says(&quotes, "Hold the merge."), &quotes);
    assert_eq!(queued(&w, &quotes).len(), 5);
}

/// Case 13: The same words on a routine's run's turn are that run's, never
/// a retry of what the thread sent on a clean turn, nor the other way.
#[test]
fn a_send_on_another_routines_mark_is_a_new_message() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let kit = w.thread(Some(&launch), "Write the kit");
    let captions = w.thread(Some(&launch), "Write the captions");
    let quotes = w.thread(Some(&launch), "Check the quotes");
    let post = routine(&mut w, &launch);

    next_turn(&mut w, &kit, World::agent(&captions));
    sent_anew(&mut w, World::agent(&kit), says(&quotes, "Ready."), &quotes);
    next_turn(&mut w, &kit, Actor::Routine { routine: post.clone() });
    sent_anew(&mut w, World::agent(&kit), says(&quotes, "Ready."), &quotes);
    sent_again(&mut w, &kit, says(&quotes, "Ready."), &quotes);
    next_turn(&mut w, &kit, World::agent(&captions));
    sent_anew(&mut w, World::agent(&kit), says(&quotes, "Ready."), &quotes);

    let waiting = queued(&w, &quotes);
    assert_eq!(waiting.iter().map(|m| m.from_routine.clone()).collect::<Vec<_>>(), [None, Some(post), None]);
    assert!(waiting.iter().all(|m| m.directed_by.is_none()), "only the mark differs");
}

/// Case 14: A question asked on a routine's run's turn is never a retry of
/// the one asked on a clean turn: with its copy still queued, told by the
/// copy's mark; steered into a running turn, by that turn's.
#[test]
fn a_question_on_another_routines_mark_is_a_new_question() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let kit = w.thread(Some(&launch), "Write the kit");
    let captions = w.thread(Some(&launch), "Write the captions");
    let resting = w.thread(Some(&launch), "Check the quotes");
    let running = w.thread(Some(&launch), "Pick the photos");
    let post = routine(&mut w, &launch);
    w.hub(wants(&running)).unwrap();

    next_turn(&mut w, &kit, World::agent(&captions));
    let clean = asked(&w.ok(World::agent(&kit), ask(&resting, "Ready?")));
    let steered = asked(&w.ok(World::agent(&kit), ask(&running, "Ready?")));
    assert!(queued(&w, &running).is_empty(), "the premise: put into its turn");
    assert_eq!(row(&w, &running).turn_routine, None);

    w.pass(1_000);
    next_turn(&mut w, &kit, Actor::Routine { routine: post.clone() });
    let marked = asked_anew(&mut w, &kit, ask(&resting, "Ready?"), &resting, &clean);
    asked_again(&mut w, &kit, ask(&resting, "Ready?"), &resting, &marked);
    let marks: Vec<_> = queued(&w, &resting).into_iter().map(|m| m.from_routine).collect();
    assert_eq!(marks, [None, Some(post.clone())]);

    let put_in = asked_anew(&mut w, &kit, ask(&running, "Ready?"), &running, &steered);
    assert_eq!(row(&w, &running).turn_routine, None, "its turn stays its own: the run's question waits");
    assert_eq!(queued(&w, &running).iter().map(|m| (m.id.clone(), m.from_routine.clone())).collect::<Vec<_>>(), [(put_in.clone(), Some(post))]);
    asked_again(&mut w, &kit, ask(&running, "Ready?"), &running, &put_in);

    // On a clean turn again, the question is the clean one still open.
    next_turn(&mut w, &kit, World::agent(&captions));
    asked_again(&mut w, &kit, ask(&resting, "Ready?"), &resting, &clean);
    asked_again(&mut w, &kit, ask(&running, "Ready?"), &running, &steered);
}

/// Case 15: What a thread sends its helper, or asks a peer, on the
/// member's word is never repeated by the same words sent without it.
#[test]
fn a_send_or_question_on_another_word_of_the_members_is_new() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let kit = w.thread(Some(&launch), "Write the kit");
    let captions = w.thread(Some(&launch), "Write the captions");
    let quotes = w.thread(Some(&launch), "Check the quotes");

    let member = w.member();
    next_turn(&mut w, &kit, member);
    let helper: ThreadId = made(&w.ok(
        Actor::Hub,
        Command::HubHelperWanted(HelperWanted { id: None, parent: kit.clone(), title: "Gather the photos".into(), role: None, role_name: None, harness: None, model: None, item: None, no_queue: false, wait_mode: None, caller_in_vm: None, caller_node: None }),
    ));
    assert!(queued(&w, &helper).is_empty(), "the premise: nothing waits for it yet");
    sent_anew(&mut w, World::agent(&kit), says(&helper, "Start now."), &helper);
    let his = asked(&w.ok(World::agent(&kit), ask(&quotes, "Ready?")));

    next_turn(&mut w, &kit, World::agent(&captions));
    sent_anew(&mut w, World::agent(&kit), says(&helper, "Start now."), &helper);
    sent_again(&mut w, &kit, says(&helper, "Start now."), &helper);
    let own = asked_anew(&mut w, &kit, ask(&quotes, "Ready?"), &quotes, &his);
    asked_again(&mut w, &kit, ask(&quotes, "Ready?"), &quotes, &own);

    let sent = queued(&w, &helper);
    assert_eq!(sent.iter().map(|m| m.directed_by.is_some()).collect::<Vec<_>>(), [true, false]);
    assert!(sent.iter().all(|m| m.from_routine.is_none()), "only the word differs");
    let open = row(&w, &quotes).peer_questions;
    assert_eq!(open.iter().map(|q| q.asker_directed_by.is_some()).collect::<Vec<_>>(), [true, false]);
}

/// Case 16: A worker's report to a coordinator archived since, sent again,
/// is the one the live worker of its scope was given: no second message
/// there, and no other worker opened.
#[test]
fn a_rerouted_reports_retry_is_the_report_the_live_worker_has() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let outcome = w.outcome(&launch, "The press kit");
    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);
    w.hive(&launch);
    let mut file = item_under(&outcome, "Draft the release notes");
    file.holder = Some(Holder::Agent { role: Some(workhorse.clone()) });
    file.auto_dispatch = Some(false);
    let filed = w.ok(w.member(), Command::ItemFile(file));
    let coord: ThreadId = events_of(&filed.events, EventKind::HiveTold)[0].detail["thread"].as_str().unwrap().parse().unwrap();
    assert!(row(&w, &coord).origin.is_hidden_hub(), "the premise: a hidden worker");
    if row(&w, &coord).state != ThreadState::Running {
        w.hub(wants(&coord)).unwrap();
    }
    while !queued(&w, &coord).is_empty() {
        taken(&mut w, &coord);
    }
    let mut start = new_thread(Some(&launch), "Notes");
    start.role = Some(workhorse);
    start.first_message = Some("Notes: go.".into());
    let worker: ThreadId = made(&w.ok(World::agent(&coord), Command::ThreadCreate(start)));
    let turn = row(&w, &coord).turn.expect("its turn runs");
    w.hub(ends(&coord, &turn)).unwrap();
    w.ok(w.member(), Command::ThreadArchive(OnThread { thread: coord.clone() }));

    let sent = w.ok(World::agent(&worker), says(&coord, "Notes drafted."));
    let told = events_of(&sent.events, EventKind::ThreadMessageQueued);
    assert_eq!(told[0].detail["rerouted_from"], serde_json::json!(coord.to_string()), "the premise: rerouted");
    let live: ThreadId = told[0].row.id.parse().unwrap();
    assert!(queued(&w, &live).last().unwrap().text.starts_with(&format!("Sent to an earlier check-in ({coord})")));

    let threads = w.store.all::<Thread>().unwrap().len();
    w.pass(1_000);
    sent_again(&mut w, &worker, says(&coord, "Notes drafted."), &live);
    assert_eq!(w.store.all::<Thread>().unwrap().len(), threads, "no other worker opened");
    assert!(queued(&w, &coord).is_empty());
}

/// Case 17: What the hub folded back or put back after a failed turn, in
/// the sender's name and words, is never what a send repeats.
#[test]
fn a_send_never_repeats_a_folded_or_put_back_message() {
    for (failed, prefix) in [(false, "folded-"), (true, "failed-")] {
        let mut w = World::new();
        let launch = w.project("Spring launch");
        let kit = w.thread(Some(&launch), "Write the kit");
        let quotes = w.thread(Some(&launch), "Check the quotes");
        let plain = SteerFolded::plain(quotes.clone(), "Ready.".into(), World::agent(&kit), Vec::new(), None);
        w.hub(Command::HubSteerFolded(SteerFolded { front: failed, failed, attached: Some(false), ..plain })).unwrap();
        let put_back = queued(&w, &quotes).remove(0);
        assert!(put_back.id.starts_with(prefix), "{put_back:?}");

        sent_anew(&mut w, World::agent(&kit), says(&quotes, "Ready."), &quotes);
        let sent = queued(&w, &quotes).pop().unwrap();
        assert_eq!(QueuedMessage { id: sent.id.clone(), ..put_back }, sent, "only its id tells it apart");
        sent_again(&mut w, &kit, says(&quotes, "Ready."), &quotes);
    }
}

/// Case 18: Nor is one that came in on a channel. No command queues one
/// under a thread's name and an id of its own, so the waiting message is
/// marked in the record by hand.
#[test]
fn a_send_never_repeats_a_channels_message() {
    let dir = std::env::temp_dir().join(format!("pill-retry-dedup-via-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let mut w = World::with(SqliteStore::open(&path).unwrap());
    let launch = w.project("Spring launch");
    let kit = w.thread(Some(&launch), "Write the kit");
    let quotes = w.thread(Some(&launch), "Check the quotes");
    sent_anew(&mut w, World::agent(&kit), says(&quotes, "Ready."), &quotes);
    rusqlite::Connection::open(&path)
        .unwrap()
        .execute("UPDATE r_thread SET body = json_set(body, '$.queued[0].via', 'Telegram') WHERE id = ?1", [quotes.as_str()])
        .unwrap();
    assert_eq!(queued(&w, &quotes)[0].via.as_deref(), Some("Telegram"), "the premise");

    sent_anew(&mut w, World::agent(&kit), says(&quotes, "Ready."), &quotes);
    sent_again(&mut w, &kit, says(&quotes, "Ready."), &quotes);
    drop(w);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Case 19: With the clock gone back, one queued or asked "later" than now
/// is not taken for the first of a retry: how long ago it was is not known.
#[test]
fn a_clock_gone_back_takes_nothing_for_a_retry() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let kit = w.thread(Some(&launch), "Write the kit");
    let quotes = w.thread(Some(&launch), "Check the quotes");
    let photos = w.thread(Some(&launch), "Pick the photos");
    sent_anew(&mut w, World::agent(&kit), says(&quotes, "Ready."), &quotes);
    let first = asked(&w.ok(World::agent(&kit), ask(&photos, "Ready?")));
    w.pass(-1);
    sent_anew(&mut w, World::agent(&kit), says(&quotes, "Ready."), &quotes);
    asked_anew(&mut w, &kit, ask(&photos, "Ready?"), &photos, &first);
}
