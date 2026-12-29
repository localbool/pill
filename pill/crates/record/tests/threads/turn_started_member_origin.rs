//! Whose turn a `thread.turn_started` says it is: `member_origin`, from the
//! thread's `turn_by`, whoever's command let the turn in. A member's turn is
//! nearly always let in by the hub, and a member's command may let in a turn
//! that is nobody's of his.
//!
//! Run with `cargo test -p pill-record --test threads turn_started_member_origin::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use serde_json::json;

fn row(w: &World, id: &ThreadId) -> Thread {
    w.store.find::<Thread>(id.as_str()).unwrap().unwrap()
}

fn sends(w: &mut World, by: Actor, thread: &ThreadId, text: &str) {
    w.ok(by, Command::ThreadSend(ThreadText { thread: thread.clone(), text: text.into(), mentions: Vec::new(), execution_target: None, draft: None }));
}

/// The turn the hub asks for: `person_waiting` as the runner says it.
fn wants(thread: &ThreadId, person_waiting: bool) -> Command {
    Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting, move_up_only_if_queued: false })
}

fn ends(thread: &ThreadId) -> Command {
    Command::HubTurnEnded(OnThread { thread: thread.clone() })
}

/// A project whose threads run at one place, one at a time: its Hive, and
/// two workers Hive started.
fn one_at_a_time() -> (World, ThreadId, ThreadId, ThreadId) {
    let mut w = World::new();
    let office = w.place("The office machine", 1);
    let launch = w.project("Spring launch");
    let only = ProjectSetPlaces { project: launch.clone(), threads: Some(vec![PlaceSwitch { place: office, on: true }]), jobs: None, job_box: None };
    w.ok(w.member(), Command::ProjectSetPlaces(only));
    let hive = w.hive(&launch);
    let first = w.thread(Some(&launch), "The figures");
    let second = w.thread(Some(&launch), "The posters");
    (w, hive, first, second)
}

/// The one turn that started in `applied`: `thread`'s, let in by `actor`'s
/// command, saying `member_origin`. Nothing else in it says so.
fn started(applied: &Applied, thread: &ThreadId, actor: &Actor, member_origin: bool) {
    let turns = events_of(&applied.events, EventKind::TurnStarted);
    assert_eq!(turns.len(), 1, "{:?}", applied.events);
    assert_eq!(turns[0].row, RowRef::new(RowKind::Thread, thread.as_str()));
    assert_eq!(&turns[0].actor, actor);
    assert_eq!(turns[0].detail.get("member_origin"), Some(&json!(member_origin)), "{}", turns[0].detail);
    only_turn_starts_say(&applied.events);
}

fn only_turn_starts_say(events: &[Event]) {
    for event in events.iter().filter(|e| e.kind != EventKind::TurnStarted) {
        assert!(event.detail.get("member_origin").is_none(), "{:?}: {}", event.kind, event.detail);
    }
}

/// `thread` waits for the place's room, and saying so says nothing of
/// whose turn it is.
fn waits(w: &mut World, thread: &ThreadId, person_waiting: bool) {
    let queued = w.hub(wants(thread, person_waiting)).unwrap();
    assert!(matches!(queued.output, Output::Queued { .. }), "{:?}", queued.output);
    assert_eq!(events_of(&queued.events, EventKind::ThreadQueued).len(), 1, "{:?}", queued.events);
    only_turn_starts_say(&queued.events);
}

/// A member's message to an idle thread: the hub asks for its turn, and the
/// start says it is his.
#[test]
fn a_members_turn_the_hub_asks_for_is_his() {
    let (mut w, _, first, _) = one_at_a_time();
    let member = w.member();
    sends(&mut w, member.clone(), &first, "What is left?");
    let applied = w.hub(wants(&first, true)).unwrap();
    assert_eq!(applied.output, Output::Started);
    assert_eq!(row(&w, &first).turn_by, Some(member));
    started(&applied, &first, &Actor::Hub, true);
}

/// A member's turn that waited for room, let in as the hub ends another's.
#[test]
fn a_members_queued_turn_let_in_as_another_ends_is_his() {
    let (mut w, hive, first, second) = one_at_a_time();
    sends(&mut w, World::agent(&hive), &first, "Collect the figures.");
    let busy = w.hub(wants(&first, false)).unwrap();
    started(&busy, &first, &Actor::Hub, false);
    let member = w.member();
    sends(&mut w, member, &second, "Show me the posters.");
    waits(&mut w, &second, true);

    let ended = w.hub(ends(&first)).unwrap();
    assert_eq!(events_of(&ended.events, EventKind::QueueAdmitted).len(), 1, "{:?}", ended.events);
    assert_eq!(events_of(&ended.events, EventKind::TurnEnded).len(), 1, "{:?}", ended.events);
    started(&ended, &second, &Actor::Hub, true);
}

/// A member's turn cut short goes on as his; an agent's as the agent's.
#[test]
fn a_cut_turns_carry_on_is_whose_the_cut_one_was() {
    for members in [true, false] {
        let (mut w, hive, first, _) = one_at_a_time();
        let by = if members { w.member() } else { World::agent(&hive) };
        sends(&mut w, by, &first, "Collect the figures.");
        w.hub(wants(&first, members)).unwrap();
        let turn = row(&w, &first).turn.expect("it runs");
        let cut = w.hub(Command::HubTurnCut(TurnCut { thread: first.clone(), turn, reason: "its node went down".into() })).unwrap();
        assert_eq!(cut.output, Output::Started);
        started(&cut, &first, &Actor::Hub, members);
    }
}

/// An agent's turn let in by a member's own command (he archived the thread
/// that held the room) is not his: said `false`, never left out, or the
/// event's actor would be taken for it.
#[test]
fn an_agents_queued_turn_a_members_command_lets_in_is_not_his() {
    let (mut w, hive, first, second) = one_at_a_time();
    let member = w.member();
    sends(&mut w, member.clone(), &first, "What is left?");
    w.hub(wants(&first, true)).unwrap();
    sends(&mut w, World::agent(&hive), &second, "Draw the posters.");
    waits(&mut w, &second, false);

    let archived = w.ok(member.clone(), Command::ThreadArchive(OnThread { thread: first }));
    assert_eq!(events_of(&archived.events, EventKind::QueueAdmitted).len(), 1, "{:?}", archived.events);
    assert_eq!(row(&w, &second).turn_by, Some(World::agent(&hive)));
    started(&archived, &second, &member, false);
}

/// A helper a harness starts, in a member's turn too, and a turn the hub
/// asks for with no member's message: no member's.
#[test]
fn a_helpers_turn_and_an_agents_are_no_members() {
    let mut w = World::new();
    w.place("The office machine", 3);
    let launch = w.project("Spring launch");
    let hive = w.hive(&launch);
    let parent = w.thread(Some(&launch), "The figures");
    let member = w.member();
    sends(&mut w, member, &parent, "What is left?");
    started(&w.hub(wants(&parent, true)).unwrap(), &parent, &Actor::Hub, true);

    let wanted = HelperWanted { id: None, parent: parent.clone(), title: "A helper".into(), role: None, role_name: None, harness: None, model: None, item: None, no_queue: false, wait_mode: None, caller_in_vm: None, caller_node: None };
    let helped = w.hub(Command::HubHelperWanted(wanted)).unwrap();
    let helper: ThreadId = made(&helped);
    started(&helped, &helper, &Actor::Hub, false);

    let other = w.thread(Some(&launch), "The posters");
    sends(&mut w, World::agent(&hive), &other, "Draw the posters.");
    started(&w.hub(wants(&other, false)).unwrap(), &other, &Actor::Hub, false);
}
