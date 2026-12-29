//! Where a thread stands in its list ([`Thread::rank`], [`Thread::bumped_rev`]):
//! a member's new message puts an unpinned one on top, whichever command
//! carries it; a new, forked or moved one starts there; nothing an agent, a
//! routine or the hub does moves one, nor does any other change of the
//! member's but putting it somewhere himself. A channel's half is in
//! `channels::channels`, a steer's for every history in `invariants`.
//!
//! Run with `cargo test -p pill-record --test threads member_bumps::`.

use crate::common;

use std::cmp::Reverse;
use std::sync::{Arc, Mutex};

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::{RecordStore, Said, SqliteStore, Transcripts};
use serde_json::json;

/// The member's messages as a transcript would have them, for `thread.edit`.
#[derive(Clone, Default)]
struct Sent(Arc<Mutex<Vec<(ThreadId, u64, Said)>>>);

impl Transcripts for Sent {
    fn message(&self, thread: &ThreadId, seq: u64) -> Option<Said> {
        self.0.lock().unwrap().iter().find(|(t, s, _)| t == thread && *s == seq).map(|(_, _, said)| said.clone())
    }
}

fn row(w: &World, thread: &ThreadId) -> Thread {
    w.store.find::<Thread>(thread.as_str()).unwrap().expect("the thread is there")
}

fn stands(w: &World, thread: &ThreadId) -> (Option<Rank>, Option<Revision>) {
    let row = row(w, thread);
    (row.rank, row.bumped_rev)
}

fn words(thread: &ThreadId, text: &str) -> ThreadText {
    ThreadText { thread: thread.clone(), text: text.into(), mentions: Vec::new(), execution_target: None, draft: None }
}

fn send(thread: &ThreadId, text: &str) -> Command {
    Command::ThreadSend(words(thread, text))
}

fn steer(thread: &ThreadId, text: &str) -> Command {
    Command::ThreadSteer(words(thread, text))
}

fn attached(thread: &ThreadId, text: &str, steer: bool) -> Command {
    serde_json::from_value(json!({ "name": "thread.send_attached", "args": { "thread": thread, "text": text, "steer": steer } })).unwrap()
}

fn reorder(order: &[&ThreadId]) -> Command {
    Command::ThreadReorder(ThreadReorder { project: None, order: order.iter().map(|t| (*t).clone()).collect() })
}

fn pin(thread: &ThreadId, on: bool) -> Command {
    Command::ThreadPin(ThreadPin { thread: thread.clone(), on })
}

fn on(thread: &ThreadId) -> OnThread {
    OnThread { thread: thread.clone() }
}

fn run(w: &mut World, thread: &ThreadId) {
    if row(w, thread).state != ThreadState::Running {
        w.hub(Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap();
    }
    assert_eq!(row(w, thread).state, ThreadState::Running, "the premise: it runs");
}

/// `among`, in the order a list draws them.
fn listed(w: &World, among: &[&ThreadId]) -> Vec<ThreadId> {
    let mut rows: Vec<Thread> = among.iter().map(|t| row(w, t)).collect();
    rows.sort_by_key(|t| (Reverse(t.pinned), t.rank.clone(), Reverse(t.bumped_rev), Reverse(t.created_rev), t.id.clone()));
    rows.into_iter().map(|t| t.id).collect()
}

fn ids(threads: &[&ThreadId]) -> Vec<ThreadId> {
    threads.iter().map(|t| (*t).clone()).collect()
}

/// Three Home threads the member put in order: `a`, `b`, `c`.
fn placed(w: &mut World) -> (ThreadId, ThreadId, ThreadId) {
    let (a, b, c) = (w.thread(None, "A"), w.thread(None, "B"), w.thread(None, "C"));
    assert_eq!(listed(w, &[&a, &b, &c]), ids(&[&c, &b, &a]), "made last, first");
    w.ok(w.member(), reorder(&[&a, &b, &c]));
    assert_eq!(listed(w, &[&a, &b, &c]), ids(&[&a, &b, &c]), "the premise: as the member put them");
    (a, b, c)
}

#[test]
fn a_members_message_puts_an_unpinned_thread_on_top_whichever_way_it_is_sent() {
    for (way, running, command) in [
        ("thread.send", false, send as fn(&ThreadId, &str) -> Command),
        ("thread.send, queued behind a turn", true, send),
        ("thread.send_attached", false, |t, text| attached(t, text, false)),
        ("thread.steer", true, steer),
        ("thread.send_attached, steered", true, |t, text| attached(t, text, true)),
    ] {
        let mut w = World::new();
        let (a, b, c) = placed(&mut w);
        if running {
            run(&mut w, &c);
        }
        let others = (stands(&w, &a), stands(&w, &b));
        w.pass(1_000);
        let applied = w.ok(w.member(), command(&c, "One more thing"));
        assert_eq!(stands(&w, &c), (None, Some(applied.revision)), "{way}");
        assert_eq!(listed(&w, &[&a, &b, &c]), ids(&[&c, &a, &b]), "{way}: on top, the rest as they were");
        assert_eq!((stands(&w, &a), stands(&w, &b)), others, "{way}: no other row is touched");

        // Said again within the same moment, steers included: moved on still.
        let again = w.ok(w.member(), command(&c, "And another"));
        assert_eq!(stands(&w, &c).1, Some(again.revision), "{way}, again");
    }
}

#[test]
fn the_last_one_written_in_is_first_and_the_member_can_still_place_it() {
    let mut w = World::new();
    let (a, b, c) = placed(&mut w);
    w.ok(w.member(), send(&b, "Hello"));
    w.ok(w.member(), send(&c, "Hello"));
    assert_eq!(listed(&w, &[&a, &b, &c]), ids(&[&c, &b, &a]));

    // Made after: above those bumped before it.
    let d = w.thread(None, "D");
    assert_eq!(stands(&w, &d), (None, Some(row(&w, &d).created_rev)));
    assert_eq!(listed(&w, &[&a, &b, &c, &d]), ids(&[&d, &c, &b, &a]));

    // Put in order again, that order holds, then a message bumps one more.
    w.ok(w.member(), reorder(&[&b, &d, &a, &c]));
    assert_eq!(listed(&w, &[&a, &b, &c, &d]), ids(&[&b, &d, &a, &c]));
    w.ok(w.member(), send(&a, "Hello"));
    assert_eq!(listed(&w, &[&a, &b, &c, &d]), ids(&[&a, &b, &d, &c]));
}

#[test]
fn a_pinned_thread_stays_where_it_is() {
    let mut w = World::new();
    let (a, b, c) = placed(&mut w);
    w.ok(w.member(), pin(&b, true));
    w.ok(w.member(), pin(&c, true));
    let before = stands(&w, &c);
    assert!(before.0.is_some(), "the premise: placed");
    w.ok(w.member(), send(&c, "Hello"));
    w.ok(w.member(), attached(&c, "Hello", false));
    run(&mut w, &c);
    w.ok(w.member(), steer(&c, "Hello"));
    w.ok(w.member(), attached(&c, "Hello", true));
    assert_eq!(stands(&w, &c), before);
    assert_eq!(listed(&w, &[&a, &b, &c]), ids(&[&b, &c, &a]));
}

#[test]
fn nothing_but_a_members_message_moves_it() {
    let sent = Sent::default();
    let mut w = World::with(SqliteStore::in_memory().unwrap().with_transcripts(Box::new(sent.clone())));
    let project = w.project("Launch");
    let hive = w.hive(&project);
    let thread = w.discussion(&project, "Pricing");
    w.ok(w.member(), Command::ThreadReorder(ThreadReorder { project: Some(project.clone()), order: vec![hive.clone(), thread.clone()] }));
    let before = stands(&w, &thread);
    assert!(before.0.is_some(), "the premise: placed");
    let still = |w: &World, what: &str| assert_eq!(stands(w, &thread), before, "{what} moved it");

    // An agent's message, and its blind retry.
    w.ok(World::agent(&hive), send(&thread, "Here is the draft"));
    w.ok(World::agent(&hive), send(&thread, "Here is the draft"));
    assert_eq!(row(&w, &thread).queued.len(), 1, "the premise: the retry queued nothing");
    w.ok(World::agent(&hive), attached(&thread, "With files", false));
    still(&w, "an agent's message");

    // A routine's run, and the hub.
    let create = json!({ "name": "routine.create", "args": {
        "scope": { "kind": "project", "project": project },
        "name": "CI watch", "when": { "kind": "manual" },
        "does": { "kind": "check", "name": "ci" },
    } });
    let routine: RoutineId = made(&w.ok(w.member(), serde_json::from_value(create).unwrap()));
    w.hub(Command::HubRunStarted(RunStart { id: None, routine: routine.clone(), asked: true, cause: None })).unwrap();
    w.ok(Actor::Routine { routine }, send(&thread, "CI is red"));
    w.hub(send(&thread, "From the hub")).unwrap();
    still(&w, "a routine's or the hub's message");

    // A turn, an agent's steers into it, and its end.
    run(&mut w, &thread);
    w.ok(World::agent(&hive), steer(&thread, "Look at this too"));
    w.ok(World::agent(&hive), attached(&thread, "And this", true));
    w.hub(Command::HubTurnEnded(on(&thread))).unwrap();
    still(&w, "a turn");

    // What the member does that is no message.
    sent.0.lock().unwrap().push((thread.clone(), 3, Said { member: w.owner.clone(), text: "Cheaper".into(), at: None }));
    if row(&w, &thread).state == ThreadState::Running {
        w.hub(Command::HubTurnEnded(on(&thread))).unwrap();
    }
    w.ok(w.member(), Command::ThreadEdit(ThreadEdit { thread: thread.clone(), message: 3, text: "Much cheaper".into(), version: None }));
    still(&w, "an edit");
    w.ok(w.member(), pin(&thread, true));
    w.ok(w.member(), pin(&thread, false));
    still(&w, "a pin");
    let until = w.now + HOUR;
    w.ok(w.member(), Command::ThreadSnooze(ThreadSnooze { thread: thread.clone(), until: Some(until) }));
    w.pass(2 * HOUR);
    w.tick();
    w.ok(w.member(), Command::ThreadSnooze(ThreadSnooze { thread: thread.clone(), until: None }));
    still(&w, "a snooze");
    w.ok(w.member(), Command::ThreadArchive(on(&thread)));
    w.ok(w.member(), Command::ThreadUnarchive(on(&thread)));
    still(&w, "a restore");
}

#[test]
fn a_members_own_turn_ending_moves_nothing_more() {
    let mut w = World::new();
    let (a, b, _) = placed(&mut w);
    w.ok(w.member(), send(&a, "Hello"));
    w.ok(w.member(), send(&b, "Hello"));
    let before = stands(&w, &a);
    run(&mut w, &a);
    w.hub(Command::HubTurnEnded(on(&a))).unwrap();
    assert_eq!(stands(&w, &a), before);
    assert_eq!(listed(&w, &[&a, &b]), ids(&[&b, &a]));
}

#[test]
fn writing_in_a_settled_thread_restores_it_on_top() {
    let mut w = World::new();
    let (a, b, c) = placed(&mut w);
    w.ok(w.member(), Command::ThreadArchive(on(&c)));
    let applied = w.ok(w.member(), send(&c, "Back to this"));
    assert_ne!(row(&w, &c).state, ThreadState::Archived);
    assert_eq!(stands(&w, &c), (None, Some(applied.revision)));
    assert_eq!(listed(&w, &[&a, &b, &c]), ids(&[&c, &a, &b]));
}

#[test]
fn a_refused_message_moves_nothing() {
    let mut w = World::new();
    let (a, _, _) = placed(&mut w);
    let before = stands(&w, &a);
    w.refused(w.member(), send(&a, "  "));
    w.refused(w.member(), steer(&a, "No turn runs"));
    assert_eq!(stands(&w, &a), before);
}

#[test]
fn a_forked_or_moved_thread_goes_on_top_of_its_list() {
    let mut w = World::new();
    let (a, b, c) = placed(&mut w);
    w.ok(w.member(), send(&b, "Hello"));
    let forked = w.ok(w.member(), Command::ThreadFork(ThreadFork { thread: a.clone(), upto: None, version: None, title: None, id: None, copied: None }));
    let fork: ThreadId = made(&forked);
    assert_eq!(stands(&w, &fork), (None, Some(forked.revision)));
    assert_eq!(listed(&w, &[&a, &b, &c, &fork]), ids(&[&fork, &b, &a, &c]));

    // Into a project where one was bumped since it was made.
    let project = w.project("Launch");
    let there = w.discussion(&project, "Pricing");
    w.ok(w.member(), send(&there, "Hello"));
    let to = |project: Option<&ProjectId>| Command::ThreadMove(ThreadMove { thread: c.clone(), project: project.cloned() });
    let moved = w.ok(w.member(), to(Some(&project)));
    assert_eq!(stands(&w, &c), (None, Some(moved.revision)));
    assert_eq!(listed(&w, &[&there, &c]), ids(&[&c, &there]));

    // Moved to where it is already: nothing moves.
    let _ = w.send(w.member(), to(Some(&project)));
    assert_eq!(stands(&w, &c), (None, Some(moved.revision)));
}
