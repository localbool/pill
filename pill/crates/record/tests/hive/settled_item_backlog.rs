//! An item closed, dropped or skipped by rule: its hidden worker lets go of
//! what other threads reported on it and no turn took yet, so a coordinator
//! that closes its item never takes turn after turn on its old backlog
//! (seen live: 67 messages, 403 KiB, all from before the close). What means
//! more than a report, and what comes after, stays.
//!
//! Run with `cargo test -p pill-record --test hive settled_item_backlog::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::TOLD;

const SETTLED: &str = "its item was closed or dropped";

struct Desk {
    w: World,
    project: ProjectId,
    outcome: OutcomeId,
    peer: ThreadId,
}

fn desk() -> Desk {
    let mut w = World::new();
    let project = w.project("Spring launch");
    let outcome = w.outcome(&project, "The press kit");
    let peer = w.thread(Some(&project), "Writer");
    Desk { w, project, outcome, peer }
}

fn row(w: &World, id: &ThreadId) -> Thread {
    w.store.find::<Thread>(id.as_str()).unwrap().unwrap()
}

fn wants(thread: &ThreadId) -> Command {
    Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: false, move_up_only_if_queued: false })
}

fn send(to: &ThreadId, text: &str) -> Command {
    Command::ThreadSend(ThreadText { thread: to.clone(), text: text.into(), mentions: Vec::new(), execution_target: None, draft: None })
}

fn close(item: &ItemId, result: Option<&str>) -> Command {
    Command::ItemClose(ItemClose { item: item.clone(), proof: ProofOf::Manual { note: "Shipped".into() }, version: None, epoch: None, result: result.map(Into::into), tags: Vec::new(), retention_sources: Default::default() })
}

/// Starts a thread's turn and hands it what waits in its queue.
fn run(w: &mut World, thread: &ThreadId) {
    let started = w.hub(wants(thread)).unwrap();
    assert_eq!(started.output, Output::Started, "{:?}", started.output);
    for message in row(w, thread).queued {
        w.hub(Command::HubQueuedSent(QueuedOne { thread: thread.clone(), message: message.id })).unwrap();
    }
}

fn end(w: &mut World, thread: &ThreadId) {
    let turn = row(w, thread).turn;
    w.hub(Command::HubTurnEnd(TurnEnd { thread: thread.clone(), turn, how: HowEnded::Completed, reason: None })).unwrap();
}

impl Desk {
    /// An item Hive places, and the hidden worker told of it.
    fn item(&mut self, title: &str) -> (ItemId, ThreadId) {
        let role = self.w.project_role(&self.project, ProjectRole::Workhorse);
        let mut file = item_under(&self.outcome, title);
        file.holder = Some(Holder::Agent { role: Some(role) });
        file.auto_dispatch = Some(false);
        let (item, _) = self.w.file(self.w.member(), file);
        let scope = ReactionScope::Item { item: item.clone() };
        let worker = self.w.store.all::<Thread>().unwrap().into_iter().find(|t| t.origin.is_hidden_hub() && t.origin.hub_scope() == Some(&scope)).expect("its hidden worker").id;
        (item, worker)
    }

    fn reports(&mut self, to: &ThreadId, texts: &[&str]) {
        for text in texts {
            self.w.ok(World::agent(&self.peer), send(to, text));
        }
    }

    /// An item whose worker is at rest, a report left waiting for it.
    fn at_rest(&mut self, title: &str) -> (ItemId, ThreadId) {
        let (item, worker) = self.item(title);
        run(&mut self.w, &worker);
        self.reports(&worker, &["A late report"]);
        end(&mut self.w, &worker);
        let at = row(&self.w, &worker);
        assert_eq!((at.state, texts(&self.w, &worker)), (ThreadState::Warm, vec!["A late report".to_owned()]), "the premise");
        (item, worker)
    }
}

fn texts(w: &World, thread: &ThreadId) -> Vec<String> {
    row(w, thread).queued.iter().map(|m| m.text.clone()).collect()
}

/// The messages of `thread` a change took off its queue as settled.
fn let_go(applied: &Applied, thread: &ThreadId) -> usize {
    events_of(&applied.events, EventKind::ThreadQueuedCancelled).iter().filter(|e| e.row.id == thread.as_str() && e.detail["why"] == SETTLED).count()
}

/// The incident: a coordinator closes its own item in a long turn, reports
/// waiting behind it. They go, and its turn's end archives it.
#[test]
fn a_worker_that_closes_its_item_takes_no_turn_on_its_backlog() {
    let mut d = desk();
    let (item, worker) = d.item("The photos");
    run(&mut d.w, &worker);
    d.reports(&worker, &["one", "two", "three"]);
    let closed = d.w.ok(World::agent(&worker), close(&item, None));
    assert_eq!(let_go(&closed, &worker), 3);
    assert_eq!(texts(&d.w, &worker), Vec::<String>::new());
    end(&mut d.w, &worker);
    assert_eq!(row(&d.w, &worker).state, ThreadState::Archived);
}

/// What is sent once the item is closed is read as ever.
#[test]
fn a_report_after_the_close_is_still_read() {
    let mut d = desk();
    let (item, worker) = d.item("The photos");
    run(&mut d.w, &worker);
    d.reports(&worker, &["before"]);
    d.w.ok(World::agent(&worker), close(&item, None));
    d.reports(&worker, &["after"]);
    end(&mut d.w, &worker);
    assert_ne!(row(&d.w, &worker).state, ThreadState::Archived);
    assert_eq!(texts(&d.w, &worker), ["after"]);
}

/// A member's message and the one a turn is taking stay, in order; the
/// reports between them go. (Each kind that stays: `hub`'s own tests.)
#[test]
fn a_members_message_and_the_one_being_taken_stay() {
    let mut d = desk();
    let (item, worker) = d.at_rest("The photos");
    let started = d.w.hub(wants(&worker)).unwrap();
    assert_eq!(started.output, Output::Started, "the premise: it may be taking the head");
    d.reports(&worker, &["stale one"]);
    d.w.ok(d.w.member(), send(&worker, "From the member"));
    d.reports(&worker, &["stale two"]);
    let closed = d.w.ok(World::agent(&worker), close(&item, None));
    assert_eq!(let_go(&closed, &worker), 2);
    assert_eq!(texts(&d.w, &worker), ["A late report", "From the member"]);
}

/// Closed by the member, the worker at rest: one turn for the close at
/// most, never one for the backlog.
#[test]
fn a_member_closing_it_leaves_only_the_word_of_the_close() {
    let mut d = desk();
    let (item, worker) = d.at_rest("The photos");
    let closed = d.w.ok(d.w.member(), close(&item, None));
    assert_eq!(let_go(&closed, &worker), 1);
    let at = row(&d.w, &worker);
    assert!(at.queued.iter().all(|m| m.id.starts_with(TOLD) && m.text.contains("Closed: The photos")), "{:?}", at.queued);
}

/// A worker waiting for room to run for its reports alone waits no more once
/// its item is dropped, and is archived; a thread anyone sees keeps its own.
#[test]
fn a_dropped_items_worker_waits_for_no_turn_and_a_shown_thread_keeps_its_own() {
    let mut d = desk();
    let (item, worker) = d.at_rest("The photos");
    let shown = d.w.thread(Some(&d.project), "Coordinator");
    d.reports(&shown, &["Kept"]);
    // Hive runs one at a time, and another of its workers runs.
    let (_, busy) = d.item("The copy");
    let hive = d.w.project_role(&d.project, ProjectRole::Hive);
    let one: Command = serde_json::from_value(serde_json::json!({ "name": "role.update", "args": { "role": hive, "at_once": 1 } })).unwrap();
    d.w.ok(d.w.member(), one);
    run(&mut d.w, &busy);
    d.w.hub(wants(&worker)).unwrap();
    assert_eq!(row(&d.w, &worker).state, ThreadState::Queued, "the premise: no room");
    let dropped = d.w.ok(d.w.member(), Command::ItemDrop(ItemNote { item, note: "Not needed".into(), retention_sources: Default::default() }));
    assert_eq!(let_go(&dropped, &worker), 1);
    assert!(events_of(&dropped.events, EventKind::QueueCancelled).iter().any(|e| e.row.id == format!("thread:{worker}")), "{:?}", dropped.events);
    assert_eq!(row(&d.w, &worker).state, ThreadState::Archived);
    assert_eq!(texts(&d.w, &shown), ["Kept"]);
}

/// Skipped by rule, as what it waited on closed another way.
#[test]
fn a_skipped_items_worker_lets_go_too() {
    let mut d = desk();
    let (review, _) = d.w.file(d.w.member(), item_under(&d.outcome, "Review"));
    let (fix, worker) = d.at_rest("Fix");
    let wait = NewWait { on: WaitOn::Item { item: review.clone() }, stuck_after: None, when: Some(WaitCondition { result_in: vec!["changes_requested".into()], ..Default::default() }), on_skip: OnSkip::Satisfy };
    d.w.ok(d.w.member(), Command::ItemWait(ItemWait { item: fix.clone(), on: vec![wait], replace: false }));
    let closed = d.w.ok(d.w.member(), close(&review, Some("approve")));
    assert_eq!(d.w.item(&fix).state, ItemState::Dropped, "the premise: skipped by rule");
    assert_eq!(let_go(&closed, &worker), 1);
}
