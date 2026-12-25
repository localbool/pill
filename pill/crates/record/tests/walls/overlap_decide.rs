//! An overlap nobody decided (`Decision::Undecided`, two items filed about
//! one thing) holds both items from dispatch (`overlap_undecided`) until it
//! is decided (`itm_01MAC5SD6TDGZH4MNACA5M0MGP`, `waves/active #43608`):
//!
//! - `item.decide_overlap` (the member or the item's project's own Hive):
//!   `parallel` lets both run side by side, `queue` makes the item wait on
//!   the other, `yield` drops it as `item.drop` does; `thing` narrows it to
//!   one shared thing. What it held may start at once.
//! - `thing.unlink` takes the overlaps about that thing with the link, on
//!   both sides.
//! - `item.wait` and `wait.add` on the item it overlaps settle the pair as
//!   a queue.
//! - An item whose last wait a Hive thread resolves mid-turn wakes Hive
//!   while its overlap is undecided: the hub never starts it as that turn
//!   ends.
//!
//! Run with `cargo nextest run -p pill-record --test walls overlap_decide::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use serde_json::{json, Value};

const KEY: &str = "tracker.example/issue/42";
const OTHER_KEY: &str = "tracker.example/issue/43";

fn command(name: &str, args: Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|e| panic!("{name}: {e}"))
}

/// A project with an outcome, its Hive and its workhorse, room for many.
struct Lab {
    w: World,
    project: ProjectId,
    outcome: OutcomeId,
    workhorse: RoleId,
    hive: ThreadId,
}

fn lab() -> Lab {
    lab_in(World::new())
}

/// The folder a store kept in a file lives in, removed once dropped.
struct TempDb {
    dir: std::path::PathBuf,
    path: std::path::PathBuf,
}

impl Drop for TempDb {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// A lab on a store kept in a file, so a test may write a row as a record
/// from before keeps it ([`TempDb::overlaps`]). The folder comes first, so
/// `let (db, mut l) = disk_lab(..)` keeps it past the world that reads the
/// store (bindings drop last-declared first).
fn disk_lab(tag: &str) -> (TempDb, Lab) {
    let dir = std::env::temp_dir().join(format!("pill-overlap-decide-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let w = World::with(pill_record::SqliteStore::open(&path).unwrap());
    (TempDb { dir, path }, lab_in(w))
}

impl TempDb {
    /// `item`'s overlaps written as given, as a record from before keeps
    /// them.
    fn overlaps(&self, w: &World, item: &ItemId, overlaps: &[Overlap]) {
        let raw = rusqlite::Connection::open(&self.path).unwrap();
        let written = raw
            .execute("UPDATE r_item SET body = json_set(body, '$.overlaps', json(?1)) WHERE id = ?2", [serde_json::to_string(overlaps).unwrap().as_str(), item.as_str()])
            .unwrap();
        assert_eq!(written, 1);
        drop(raw);
        assert_eq!(w.item(item).overlaps, overlaps, "the premise: kept as a record from before keeps them");
    }
}

/// `overlaps` with every decision set back to `undecided`.
fn undecided(mut overlaps: Vec<Overlap>) -> Vec<Overlap> {
    for overlap in &mut overlaps {
        overlap.decision = Decision::Undecided;
        overlap.note = None;
    }
    overlaps
}

fn lab_in(mut w: World) -> Lab {
    let project = w.project("Spring launch");
    let outcome = w.outcome(&project, "The press kit");
    let workhorse = w.project_role(&project, ProjectRole::Workhorse);
    let hive = w.hive(&project);
    w.ok(w.member(), command("role.update", json!({ "role": workhorse, "at_once": 8 })));
    Lab { w, project, outcome, workhorse, hive }
}

impl Lab {
    /// An item held for the workhorse about `keys`, the hub starting it
    /// itself only when `auto`.
    fn file(&mut self, title: &str, keys: &[&str], auto: bool) -> ItemId {
        let mut file = item_under(&self.outcome, title);
        file.holder = Some(Holder::Agent { role: Some(self.workhorse.clone()) });
        file.auto_dispatch = Some(auto);
        file.things = keys.iter().map(|k| about(k)).collect();
        let member = self.w.member();
        self.w.file(member, file).0
    }

    /// Two items about [`KEY`], filed by the member and left to Hive, whose
    /// overlap nobody decided: both name the other `undecided`.
    fn pair(&mut self) -> (ItemId, ItemId) {
        let a = self.file("Fix the sign-in check", &[KEY], false);
        let b = self.file("Look at the sign-in failure", &[KEY], false);
        undecided_both_ways(&self.w, &a, &b, "the premise");
        (a, b)
    }

    fn hive(&self) -> Actor {
        World::agent(&self.hive)
    }

    /// Each item's result of one `item.batch` `dispatch` by the Hive: its
    /// thread, or the refusal's code.
    fn dispatch(&mut self, items: &[&ItemId]) -> Vec<Result<ThreadId, String>> {
        let args = json!({ "project": self.project, "action": "dispatch", "items": items, "prompt": "Step 1 Implement." });
        let results = match self.w.ok(self.hive(), command("item.batch", args)).output {
            Output::Batched { results, .. } => results,
            other => panic!("a batch answered {other:?}"),
        };
        items
            .iter()
            .map(|item| {
                let found = results.iter().find(|r| r.item == **item).expect("the item's result");
                if found.ok {
                    Ok(found.thread.clone().expect("a started item names its thread"))
                } else {
                    Err(found.code.clone().unwrap_or_default())
                }
            })
            .collect()
    }

    fn decide(&mut self, by: Actor, item: &ItemId, other: &ItemId, decision: &str, thing: Option<&ThingId>, note: Option<&str>) -> Result<Applied, Rejected> {
        let mut args = json!({ "item": item, "other": other, "decision": decision });
        if let Some(thing) = thing {
            args["thing"] = json!(thing);
        }
        if let Some(note) = note {
            args["note"] = json!(note);
        }
        self.w.send(by, command("item.decide_overlap", args))
    }

    /// Every hidden Hive worker of the project waiting or running takes a
    /// turn that does nothing and ends, past the time a worker is placing
    /// what it was told of.
    fn quiet_hive_workers(&mut self) {
        let busy: Vec<Thread> = self
            .w
            .store
            .all::<Thread>()
            .unwrap()
            .into_iter()
            .filter(|t| t.project.as_ref() == Some(&self.project) && t.origin.is_hidden_hub() && matches!(t.state, ThreadState::Queued | ThreadState::Running))
            .collect();
        for thread in busy {
            if thread.state == ThreadState::Queued {
                let started = self.w.hub(Command::HubTurnWanted(TurnWanted { thread: thread.id.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap();
                assert_eq!(started.output, Output::Started, "{:?}", started.output);
            }
            let row = self.w.store.find::<Thread>(thread.id.as_str()).unwrap().unwrap();
            for message in row.queued {
                self.w.hub(Command::HubQueuedSent(QueuedOne { thread: thread.id.clone(), message: message.id })).unwrap();
            }
            let turn = self.w.store.find::<Thread>(thread.id.as_str()).unwrap().unwrap().turn;
            self.w.hub(Command::HubTurnEnd(TurnEnd { thread: thread.id.clone(), turn, how: HowEnded::Completed, reason: None })).unwrap();
        }
        self.w.pass(pill_record::EVENT_COALESCE_MS + 1);
    }

    /// The thing `a` and `b` are recorded as overlapping about, and the
    /// other of [`KEY`] and [`OTHER_KEY`] they share.
    fn shared_things(&self, a: &ItemId, b: &ItemId) -> (ThingId, ThingId) {
        let overlaps = self.w.item(b).overlaps;
        assert_eq!(overlaps.iter().filter(|o| o.other == *a).count(), 1, "the premise: one overlap a pair: {overlaps:?}");
        let about = overlaps.into_iter().find(|o| o.other == *a).unwrap().thing;
        let (k1, k2) = (self.thing(KEY), self.thing(OTHER_KEY));
        let other = if about == k1 { k2 } else { k1 };
        (about, other)
    }

    fn thing(&self, key: &str) -> ThingId {
        self.w.store.all::<Thing>().unwrap().into_iter().find(|t| t.key.contains(key.rsplit('/').next().unwrap())).unwrap_or_else(|| panic!("no thing {key}")).id
    }
}

fn undecided_both_ways(w: &World, a: &ItemId, b: &ItemId, what: &str) {
    decided_both_ways(w, a, b, Decision::Undecided, what);
}

fn decided_both_ways(w: &World, a: &ItemId, b: &ItemId, decision: Decision, what: &str) {
    for (x, y) in [(a, b), (b, a)] {
        let overlaps = w.item(x).overlaps;
        assert!(!overlaps.is_empty() && overlaps.iter().filter(|o| o.other == *y).all(|o| o.decision == decision), "{what}: {x} names {y} {decision:?}: {overlaps:?}");
    }
}

fn names(w: &World, a: &ItemId, b: &ItemId) -> bool {
    w.item(a).overlaps.iter().any(|o| o.other == *b)
}

fn waits_on(w: &World, item: &ItemId, on: &ItemId) -> bool {
    w.item(item).open_waits().any(|wait| wait.on == WaitOn::Item { item: on.clone() })
}

/// The threads of `project` told `line` that have not taken it yet.
fn told_in(w: &World, project: &ProjectId, line: &str) -> Vec<ThreadId> {
    w.store.all::<Thread>().unwrap().into_iter().filter(|t| t.project.as_ref() == Some(project) && t.queued.iter().any(|m| m.text.contains(line))).map(|t| t.id).collect()
}

/// Whether a thread of `project` was told `line` and has not taken it yet.
fn told(w: &World, project: &ProjectId, line: &str) -> bool {
    !told_in(w, project, line).is_empty()
}

/// What Hive is told of an item a settled overlap readied.
fn settled_line(title: &str, item: &ItemId) -> String {
    format!("Overlap settled, ready and nobody has it: {title} (`{item}`)")
}

const A: &str = "Fix the sign-in check";
const B: &str = "Look at the sign-in failure";

/// The things `item` is linked to.
fn linked(w: &World, item: &ItemId) -> Vec<ThingId> {
    w.store.all::<ItemThing>().unwrap().into_iter().filter(|link| link.item == *item).map(|link| link.thing).collect()
}

fn settled(applied: &Applied) -> Vec<&Event> {
    events_of(&applied.events, EventKind::ItemOverlap).into_iter().filter(|e| e.detail["settled"] == true).collect()
}

// ------------------------------------------------------- the deadlock

/// Crpko's report, whole: two items about one thing are both refused by a
/// dispatch (`overlap_undecided`), the refusal says how to decide it, and
/// unlinking the thing from one clears the overlap on both sides, so both
/// dispatch.
#[test]
fn unlinking_the_shared_thing_clears_an_undecided_overlap_on_both_sides() {
    let mut l = lab();
    let (a, b) = l.pair();
    assert_eq!(l.dispatch(&[&a, &b]), vec![Err("overlap_undecided".to_owned()), Err("overlap_undecided".to_owned())]);
    let args = json!({ "project": l.project, "action": "dispatch", "items": [&a] });
    let Output::Batched { results, .. } = l.w.ok(l.hive(), command("item.batch", args)).output else { panic!() };
    assert!(results[0].error.as_deref().unwrap_or_default().contains("item_decide_overlap"), "the refusal names the way out: {:?}", results[0]);

    let thing = l.thing(KEY);
    let unlinked = l.w.ok(l.hive(), Command::ThingUnlink(ThingUnlink { item: b.clone(), thing }));
    assert!(!names(&l.w, &a, &b) && !names(&l.w, &b, &a), "pruned on both sides: {:?} / {:?}", l.w.item(&a).overlaps, l.w.item(&b).overlaps);
    assert_eq!(settled(&unlinked).len(), 2, "told on each row: {:?}", unlinked.events);
    let started = l.dispatch(&[&a, &b]);
    assert!(started.iter().all(Result::is_ok), "{started:?}");
}

/// Two items sharing two things are recorded as overlapping about the
/// first they met on. Unlinking the other thing keeps that overlap;
/// unlinking the thing it is about prunes it.
#[test]
fn unlinking_another_shared_thing_keeps_the_overlap() {
    let mut l = lab();
    let a = l.file("Fix the sign-in check", &[KEY, OTHER_KEY], false);
    let b = l.file("Look at the sign-in failure", &[KEY, OTHER_KEY], false);
    let (about, other) = l.shared_things(&a, &b);
    l.w.ok(l.hive(), Command::ThingUnlink(ThingUnlink { item: a.clone(), thing: other }));
    undecided_both_ways(&l.w, &a, &b, "kept");
    assert_eq!(l.dispatch(&[&b]), vec![Err("overlap_undecided".to_owned())]);
    l.w.ok(l.hive(), Command::ThingUnlink(ThingUnlink { item: a.clone(), thing: about }));
    assert!(!names(&l.w, &a, &b) && !names(&l.w, &b, &a), "pruned on both sides");
    assert!(l.dispatch(&[&a, &b]).iter().all(Result::is_ok));
}

/// Unlinking the thing an overlap is about, while the pair still share
/// another, moves the overlap onto that one, as it was decided: it still
/// holds both back. Only once they share nothing is it gone.
#[test]
fn unlinking_the_overlaps_thing_moves_it_onto_another_shared_one() {
    let mut l = lab();
    let a = l.file("Fix the sign-in check", &[KEY, OTHER_KEY], false);
    let b = l.file("Look at the sign-in failure", &[KEY, OTHER_KEY], false);
    let (about, other) = l.shared_things(&a, &b);
    let moved = l.w.ok(l.hive(), Command::ThingUnlink(ThingUnlink { item: a.clone(), thing: about.clone() }));
    undecided_both_ways(&l.w, &a, &b, "kept");
    for (x, y) in [(&a, &b), (&b, &a)] {
        let overlaps = l.w.item(x).overlaps;
        assert_eq!(overlaps.iter().filter(|o| o.other == *y).map(|o| o.thing.clone()).collect::<Vec<_>>(), vec![other.clone()], "{x}: moved onto the thing still shared");
    }
    assert!(settled(&moved).is_empty(), "nothing told as removed: {:?}", moved.events);
    assert_eq!(l.dispatch(&[&b]), vec![Err("overlap_undecided".to_owned())]);
    let gone = l.w.ok(l.hive(), Command::ThingUnlink(ThingUnlink { item: a.clone(), thing: other }));
    assert!(!names(&l.w, &a, &b) && !names(&l.w, &b, &a), "pruned on both sides");
    assert_eq!(settled(&gone).len(), 2, "{:?}", gone.events);
    assert!(l.dispatch(&[&a, &b]).iter().all(Result::is_ok));
}

/// A rewall that moves the pair's links onto a new row of the thing (their
/// project sealed, the row still linked on the open wall) moves their
/// overlap with them, as decided: unlinking that new row later still finds
/// it and prunes it on both sides.
#[test]
fn a_rewall_moves_the_overlap_with_the_links() {
    let mut l = lab();
    let (a, b) = l.pair();
    let old = l.thing(KEY);
    let elsewhere = l.w.project("Autumn launch");
    let their_outcome = l.w.outcome(&elsewhere, "Their work");
    let mut file = item_under(&their_outcome, "Their sign-in check");
    file.things = vec![about(KEY)];
    file.auto_dispatch = Some(false);
    let member = l.w.member();
    l.w.file(member, file);
    let vault: CompartmentId = made(&l.w.ok(l.w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Vault".into(), sealed: true })));
    l.w.ok(l.w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: l.project.clone(), compartment: Some(vault) }));
    let new = linked(&l.w, &b);
    assert_eq!(new.len(), 1, "{new:?}");
    let new = new[0].clone();
    assert_ne!(new, old, "the premise: split onto a new row behind the wall");
    assert_eq!(linked(&l.w, &a), vec![new.clone()]);
    for (x, y) in [(&a, &b), (&b, &a)] {
        let about: Vec<ThingId> = l.w.item(x).overlaps.into_iter().filter(|o| o.other == *y).map(|o| o.thing).collect();
        assert_eq!(about, vec![new.clone()], "{x}: moved with its link");
    }
    undecided_both_ways(&l.w, &a, &b, "kept as decided");
    let member = l.w.member();
    let gone = l.w.ok(member, Command::ThingUnlink(ThingUnlink { item: b.clone(), thing: new }));
    assert!(!names(&l.w, &a, &b) && !names(&l.w, &b, &a), "pruned on both sides: {:?} / {:?}", l.w.item(&a).overlaps, l.w.item(&b).overlaps);
    assert_eq!(settled(&gone).len(), 2, "{:?}", gone.events);
}

// ------------------------------------------------------- item.decide_overlap

/// `parallel`: both run side by side, the overlap kept as decided.
#[test]
fn parallel_lets_both_run_side_by_side() {
    let mut l = lab();
    let (a, b) = l.pair();
    let applied = l.decide(l.hive(), &b, &a, "parallel", None, Some("different files")).unwrap();
    decided_both_ways(&l.w, &a, &b, Decision::Parallel, "decided");
    let entry = l.w.item(&b).overlaps.into_iter().find(|o| o.other == a).unwrap();
    assert_eq!((entry.note.as_deref(), entry.rule.as_ref()), (Some("different files"), None));
    assert_eq!(settled(&applied).len(), 2, "{:?}", applied.events);
    let started = l.dispatch(&[&a, &b]);
    assert!(started.iter().all(Result::is_ok), "neither holds the other back: {started:?}");
}

/// Decided by the member (not mid-turn in Hive), the hub starts what the
/// overlap held at once.
#[test]
fn a_decision_starts_what_the_overlap_held_at_once() {
    let mut l = lab();
    let a = l.file("Fix the sign-in check", &[KEY], true);
    assert!(l.w.item(&a).claim.is_some(), "A started");
    let b = l.file("Look at the sign-in failure", &[KEY], true);
    assert!(l.w.item(&b).claim.is_none(), "B is Hive's to decide");
    // The Hive worker told of B takes its turn and leaves it undecided.
    l.quiet_hive_workers();
    assert!(l.w.item(&b).claim.is_none(), "B is still Hive's to decide");
    let member = l.w.member();
    let applied = l.decide(member, &b, &a, "parallel", None, None).unwrap();
    assert!(l.w.item(&b).claim.is_some(), "B started at once: {:?}", applied.events);
    assert!(events_of(&applied.events, EventKind::ItemDispatched).iter().any(|e| e.row.id == b.as_str()));
    assert!(!told(&l.w, &l.project, &settled_line(B, &b)), "started by the hub: Hive is not woken for it");
}

/// What a settled overlap readies wakes Hive as a resolved wait does:
/// decided by the member, each item Hive places (the hub never starts it)
/// is told of at once, both in one Hive thread, not left to the next
/// check-in, and the decision reserves neither for anyone; decided by the
/// project's Hive mid-turn, each is that thread's to place and nobody else
/// is told.
#[test]
fn a_settled_overlap_wakes_hive_for_what_it_places() {
    let mut l = lab();
    let (a, b) = l.pair();
    l.quiet_hive_workers();
    let before = (l.w.item(&a).placing, l.w.item(&b).placing);
    let member = l.w.member();
    l.decide(member, &b, &a, "parallel", None, None).unwrap();
    let (ta, tb) = (told_in(&l.w, &l.project, &settled_line(A, &a)), told_in(&l.w, &l.project, &settled_line(B, &b)));
    assert_eq!(ta.len(), 1, "one Hive thread told of A: {ta:?}");
    assert_eq!(ta, tb, "both told in one wake");
    assert_eq!((l.w.item(&a).placing, l.w.item(&b).placing), before, "a member's decision reserves nothing");

    let c = l.file("Fix the sign-in copy", &[OTHER_KEY], false);
    let d = l.file("Reword the sign-in copy", &[OTHER_KEY], false);
    undecided_both_ways(&l.w, &c, &d, "the premise");
    l.decide(l.hive(), &d, &c, "parallel", None, None).unwrap();
    for (item, title) in [(&c, "Fix the sign-in copy"), (&d, "Reword the sign-in copy")] {
        assert_eq!(l.w.item(item).placing.as_ref(), Some(&l.hive), "{item}: the deciding Hive's to place");
        assert!(!told(&l.w, &l.project, &settled_line(title, item)), "never told back to a second Hive thread: {item}");
    }
}

/// Nobody is woken for an item the settle did not ready: one the hub
/// starts itself, one already claimed, or one still undecided with a third
/// item (a dispatch still refuses it, `overlap_undecided`).
#[test]
fn a_settled_overlap_wakes_nobody_for_what_it_did_not_ready() {
    // Claimed: the other side is told, the claimed one is not.
    let mut l = lab();
    let (a, b) = l.pair();
    let worker = l.w.thread_in(&l.project, &l.workhorse, "At hand");
    l.w.claim(&worker, &b, HOUR).unwrap();
    l.quiet_hive_workers();
    let member = l.w.member();
    l.decide(member, &b, &a, "parallel", None, None).unwrap();
    assert!(told(&l.w, &l.project, &settled_line(A, &a)));
    assert!(!told(&l.w, &l.project, &settled_line(B, &b)), "claimed: nothing to place");

    // Still undecided with a third item about the same thing.
    let mut l = lab();
    let (a, b) = l.pair();
    let c = l.file("Rewrite the sign-in check", &[KEY], false);
    undecided_both_ways(&l.w, &a, &c, "the premise");
    l.quiet_hive_workers();
    let member = l.w.member();
    l.decide(member, &b, &a, "parallel", None, None).unwrap();
    assert_eq!(l.dispatch(&[&a, &b]), vec![Err("overlap_undecided".to_owned()), Err("overlap_undecided".to_owned())], "still held by C");
    for (item, title) in [(&a, A), (&b, B)] {
        assert!(!told(&l.w, &l.project, &settled_line(title, item)), "{item}: still undecided with C, not ready");
    }
}

/// Unlinking the thing an undecided overlap is about readies both sides
/// and wakes Hive for them, in one thread; unlinking the thing a
/// `parallel` overlap is about held nothing back, so it settles nothing
/// and wakes nobody.
#[test]
fn unlinking_wakes_hive_for_an_overlap_that_held_work_back_alone() {
    let mut l = lab();
    let (a, b) = l.pair();
    l.quiet_hive_workers();
    let member = l.w.member();
    let unlinked = l.w.ok(member, Command::ThingUnlink(ThingUnlink { item: b.clone(), thing: l.thing(KEY) }));
    assert_eq!(settled(&unlinked).len(), 2, "{:?}", unlinked.events);
    let (ta, tb) = (told_in(&l.w, &l.project, &settled_line(A, &a)), told_in(&l.w, &l.project, &settled_line(B, &b)));
    assert_eq!(ta.len(), 1, "{ta:?}");
    assert_eq!(ta, tb, "both told in one wake");

    // Decided `parallel` by the Hive mid-turn: nobody told of it, so a
    // line told now is the unlink's alone.
    let c = l.file("Fix the sign-in copy", &[OTHER_KEY], false);
    let d = l.file("Reword the sign-in copy", &[OTHER_KEY], false);
    l.decide(l.hive(), &d, &c, "parallel", None, None).unwrap();
    for (item, title) in [(&c, "Fix the sign-in copy"), (&d, "Reword the sign-in copy")] {
        assert!(!told(&l.w, &l.project, &settled_line(title, item)), "the premise: nobody told of {item}");
    }
    let member = l.w.member();
    let gone = l.w.ok(member, Command::ThingUnlink(ThingUnlink { item: d.clone(), thing: l.thing(OTHER_KEY) }));
    assert!(!names(&l.w, &c, &d) && !names(&l.w, &d, &c), "pruned on both sides");
    let removed = events_of(&gone.events, EventKind::ItemOverlap);
    assert_eq!(removed.iter().filter(|e| e.detail["removed"] == true).count(), 2, "told as removed: {:?}", gone.events);
    assert!(settled(&gone).is_empty(), "a `parallel` overlap held nothing: {:?}", gone.events);
    for (item, title) in [(&c, "Fix the sign-in copy"), (&d, "Reword the sign-in copy")] {
        assert!(!told(&l.w, &l.project, &settled_line(title, item)), "{item}: nobody woken");
    }
}

/// A wait settling an undecided overlap as a queue (`item.wait`, `wait.add`)
/// readies the item waited on, and Hive is woken for it; the waiter waits,
/// so nobody is woken for it.
#[test]
fn a_wait_that_settles_an_overlap_wakes_hive_for_the_item_waited_on() {
    let mut l = lab();
    let (a, b) = l.pair();
    l.quiet_hive_workers();
    let member = l.w.member();
    l.w.ok(member, Command::ItemWait(ItemWait { item: b.clone(), on: vec![waits_on_item(&a)], replace: false }));
    assert!(told(&l.w, &l.project, &settled_line(A, &a)), "item.wait: A woken for");
    assert!(!told(&l.w, &l.project, &settled_line(B, &b)), "item.wait: B waits");

    let c = l.file("Fix the sign-in copy", &[OTHER_KEY], false);
    let d = l.file("Reword the sign-in copy", &[OTHER_KEY], false);
    l.quiet_hive_workers();
    let wait = json!({ "waiter": { "kind": "item", "item": d }, "on": { "kind": "item", "item": c }, "why": "after C" });
    let member = l.w.member();
    l.w.ok(member, command("wait.add", wait));
    decided_both_ways(&l.w, &c, &d, Decision::Queue, "settled");
    assert!(told(&l.w, &l.project, &settled_line("Fix the sign-in copy", &c)), "wait.add: C woken for");
    assert!(!told(&l.w, &l.project, &settled_line("Reword the sign-in copy", &d)), "wait.add: D waits");
}

/// `queue`: the item waits on the other, which starts; a ring of waits is
/// refused.
#[test]
fn queue_makes_the_item_wait_on_the_other() {
    let mut l = lab();
    let (a, b) = l.pair();
    l.decide(l.hive(), &b, &a, "queue", None, None).unwrap();
    decided_both_ways(&l.w, &a, &b, Decision::Queue, "queued");
    assert!(waits_on(&l.w, &b, &a), "B waits on A: {:?}", l.w.item(&b).waits_on);
    let again = l.decide(l.hive(), &b, &a, "queue", None, None).unwrap();
    assert_eq!(l.w.item(&b).waits_on.len(), 1, "never a second wait: {:?}", again.events);
    let ring = l.decide(l.hive(), &a, &b, "queue", None, None).unwrap_err();
    assert!(matches!(ring, Rejected::Conflict { .. }), "{ring:?}");
    assert!(!waits_on(&l.w, &a, &b));
    let started = l.dispatch(&[&a, &b]);
    assert!(started[0].is_ok(), "A starts: {started:?}");
    assert!(started[1].is_err(), "B waits: {started:?}");
}

/// `queue` behind an item no longer owed is refused, nothing changed.
#[test]
fn queue_behind_closed_work_is_refused() {
    let mut l = lab();
    let (a, b) = l.pair();
    l.w.close(&a, "Done.");
    let refused = l.decide(l.hive(), &b, &a, "queue", None, None).unwrap_err();
    assert!(matches!(refused, Rejected::Conflict { .. }), "{refused:?}");
    assert!(l.w.item(&b).overlaps.iter().all(|o| o.decision == Decision::Undecided));
}

/// `yield`: the item is dropped as `item.drop` drops it (its claim handed
/// back, its note why), and the other starts.
#[test]
fn yield_drops_the_item_and_frees_the_other() {
    let mut l = lab();
    let (a, b) = l.pair();
    let worker = l.w.thread_in(&l.project, &l.workhorse, "At hand");
    l.w.claim(&worker, &b, HOUR).unwrap();
    let applied = l.decide(l.hive(), &b, &a, "yield", None, None).unwrap();
    let row = l.w.item(&b);
    assert_eq!(row.state, ItemState::Dropped);
    assert_eq!(row.drop_note.as_deref(), Some(format!("yielded to {a}").as_str()));
    assert!(row.claim.is_none(), "its claim handed back");
    assert!(!events_of(&applied.events, EventKind::ItemDropped).is_empty());
    decided_both_ways(&l.w, &a, &b, Decision::Yield, "yielded");
    assert!(l.dispatch(&[&a])[0].is_ok());
    // Its note, when given, is the drop note.
    let c = l.file("Look at it again", &[KEY], false);
    l.decide(l.hive(), &c, &a, "yield", None, Some("a duplicate of A")).unwrap();
    assert_eq!(l.w.item(&c).drop_note.as_deref(), Some("a duplicate of A"));
}

/// Another project's Hive deciding `parallel` for its own item settles its
/// own side alone: this project's item is still undecided, so never
/// started beside it on that say. The member decides both sides.
#[test]
fn another_projects_hive_decides_parallel_for_its_own_side_alone() {
    let mut l = lab();
    let a = l.file("Fix the sign-in check", &[KEY], false);
    let elsewhere = l.w.project("Autumn launch");
    let their_outcome = l.w.outcome(&elsewhere, "Their work");
    let their_hive = l.w.hive(&elsewhere);
    let mut file = item_under(&their_outcome, "Look at the sign-in failure");
    file.things = vec![about(KEY)];
    file.auto_dispatch = Some(false);
    let member = l.w.member();
    let (b, _) = l.w.file(member, file);
    undecided_both_ways(&l.w, &a, &b, "the premise: met across projects");
    l.quiet_hive_workers();
    l.decide(World::agent(&their_hive), &b, &a, "parallel", None, None).unwrap();
    assert!(l.w.item(&b).overlaps.iter().all(|o| o.decision == Decision::Parallel), "{:?}", l.w.item(&b).overlaps);
    assert!(l.w.item(&a).overlaps.iter().all(|o| o.decision == Decision::Undecided), "{:?}", l.w.item(&a).overlaps);
    assert!(!told(&l.w, &l.project, &settled_line(A, &a)), "the untouched side is never told as settled");
    assert_eq!(l.w.item(&b).placing.as_ref(), Some(&their_hive), "their Hive's to place");
    assert_eq!(l.dispatch(&[&a]), vec![Err("overlap_undecided".to_owned())]);
    let member = l.w.member();
    l.decide(member, &b, &a, "parallel", None, None).unwrap();
    decided_both_ways(&l.w, &a, &b, Decision::Parallel, "the member decides both");
    assert!(l.dispatch(&[&a])[0].is_ok());
}

/// An item that names no overlap itself (only the other names it, as a
/// record from before may keep it) yields with a drop note that names no
/// item; a `parallel` that would change nothing on its side is refused.
#[test]
fn yielding_an_item_that_names_none_says_no_id() {
    let (db, mut l) = disk_lab("yield-unnamed");
    let (a, b) = l.pair();
    db.overlaps(&l.w, &a, &[]);
    let member = l.w.member();
    l.decide(member, &a, &b, "yield", None, None).unwrap();
    let row = l.w.item(&a);
    assert_eq!((row.state, row.drop_note.as_deref()), (ItemState::Dropped, Some("yielded to overlapping work")));
    assert!(l.w.item(&b).overlaps.iter().all(|o| o.decision == Decision::Yield));
    // A closed item's side is never written again.
    let c = l.file("Look at it again", &[KEY], false);
    l.w.close(&b, "Done.");
    let before = l.w.item(&b).overlaps;
    l.decide(l.hive(), &c, &b, "parallel", None, None).unwrap();
    assert_eq!(l.w.item(&b).overlaps, before, "the closed item's record stays");
}

/// `thing` narrows a decision to the overlap about that thing: naming
/// another thing the two share (no overlap is recorded about it) is
/// refused and changes nothing.
#[test]
fn thing_narrows_a_decision_to_the_overlap_about_it() {
    let mut l = lab();
    let a = l.file("Fix the sign-in check", &[KEY, OTHER_KEY], false);
    let b = l.file("Look at the sign-in failure", &[KEY, OTHER_KEY], false);
    let (about, other) = l.shared_things(&a, &b);
    let refused = l.decide(l.hive(), &b, &a, "parallel", Some(&other), None).unwrap_err();
    assert!(matches!(refused, Rejected::Conflict { .. }), "{refused:?}");
    undecided_both_ways(&l.w, &a, &b, "nothing changed");
    assert_eq!(l.dispatch(&[&b]), vec![Err("overlap_undecided".to_owned())]);
    l.decide(l.hive(), &b, &a, "parallel", Some(&about), None).unwrap();
    decided_both_ways(&l.w, &a, &b, Decision::Parallel, "the thing named");
    assert!(l.dispatch(&[&a, &b]).iter().all(Result::is_ok));
}

/// What is refused: an item with itself, a pair not recorded as
/// overlapping (or not about the thing named), an item not owed, and a
/// note past its bound.
#[test]
fn what_is_not_an_overlap_to_decide_is_refused() {
    let mut l = lab();
    let (a, b) = l.pair();
    let lone = l.file("Something else", &[], false);
    let hive = l.hive();
    assert!(matches!(l.decide(hive.clone(), &a, &a, "parallel", None, None), Err(Rejected::Invalid { .. })));
    assert!(matches!(l.decide(hive.clone(), &a, &lone, "parallel", None, None), Err(Rejected::Conflict { .. })));
    let unrelated = l.w.ok(l.w.member(), command("thing.upsert", json!({ "key": "tracker.example/issue/99" })));
    let unrelated: ThingId = made(&unrelated);
    assert!(matches!(l.decide(hive.clone(), &a, &b, "parallel", Some(&unrelated), None), Err(Rejected::Conflict { .. })));
    let long = "x".repeat(OVERLAP_NOTE_CHARS_MOST + 1);
    assert!(matches!(l.decide(hive.clone(), &a, &b, "parallel", None, Some(&long)), Err(Rejected::Invalid { .. })));
    l.w.close(&a, "Done.");
    assert!(matches!(l.decide(hive, &a, &b, "parallel", None, None), Err(Rejected::Conflict { .. })));
    undecided_both_ways(&l.w, &a, &b, "nothing changed");
}

/// Who decides: the member and the item's project's own Hive; a worker of
/// the project, or another project's Hive, is refused.
#[test]
fn only_the_member_or_the_items_own_hive_decides() {
    let mut l = lab();
    let (a, b) = l.pair();
    let worker = l.w.thread_in(&l.project, &l.workhorse, "A worker");
    let refused = l.decide(World::agent(&worker), &b, &a, "parallel", None, None).unwrap_err();
    assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
    let elsewhere = l.w.project("Autumn launch");
    let their_hive = l.w.hive(&elsewhere);
    let refused = l.decide(World::agent(&their_hive), &b, &a, "parallel", None, None).unwrap_err();
    assert!(matches!(refused, Rejected::NotAllowed { .. } | Rejected::NotFound { .. }), "{refused:?}");
    undecided_both_ways(&l.w, &a, &b, "nothing changed");
    let member = l.w.member();
    l.decide(member, &b, &a, "parallel", None, None).unwrap();
    decided_both_ways(&l.w, &a, &b, Decision::Parallel, "the member decides");
    l.decide(l.hive(), &b, &a, "queue", None, None).unwrap();
    decided_both_ways(&l.w, &a, &b, Decision::Queue, "the Hive decides again");
}

/// Across a sealed wall, the other item reads as one not there, exactly as
/// a ghost: nothing tells the two apart.
#[test]
fn an_item_across_a_sealed_wall_reads_as_not_there() {
    let mut l = lab();
    let (a, _) = l.pair();
    let vault = l.w.project("Client A");
    let sealed: CompartmentId = made(&l.w.ok(l.w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "A".into(), sealed: true })));
    l.w.ok(l.w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: vault.clone(), compartment: Some(sealed) }));
    let theirs_outcome = l.w.outcome(&vault, "Their work");
    let mut file = item_under(&theirs_outcome, "Their sign-in check");
    file.things = vec![about(KEY)];
    file.auto_dispatch = Some(false);
    let member = l.w.member();
    let (theirs, _) = l.w.file(member, file);
    let ghost: ItemId = "itm_01JD0000000000000000000000".parse().unwrap();
    for (other, what) in [(&theirs, "sealed"), (&ghost, "ghost")] {
        for (item, other) in [(&a, other), (other, &a)] {
            match l.decide(l.hive(), item, other, "parallel", None, None) {
                Err(Rejected::NotFound { row }) => assert_eq!(row.kind, RowKind::Item, "{what}"),
                got => panic!("{what}: {got:?}"),
            }
        }
    }
    assert!(!names(&l.w, &a, &theirs) && !names(&l.w, &theirs, &a), "never written across the wall");
}

// ------------------------------------------------------- waits settle

/// `item.wait` on the item it overlaps settles the pair as a queue on both
/// sides: the one waited on starts, the waiter waits.
#[test]
fn item_wait_settles_an_undecided_overlap_as_a_queue() {
    let mut l = lab();
    let (a, b) = l.pair();
    let applied = l.w.ok(l.hive(), Command::ItemWait(ItemWait { item: b.clone(), on: vec![waits_on_item(&a)], replace: false }));
    decided_both_ways(&l.w, &a, &b, Decision::Queue, "settled");
    assert_eq!(settled(&applied).len(), 2, "{:?}", applied.events);
    let started = l.dispatch(&[&a, &b]);
    assert!(started[0].is_ok() && started[1].is_err(), "{started:?}");
}

/// `wait.add` alike, and a wait kept from before settles it too.
#[test]
fn wait_add_settles_an_undecided_overlap_as_a_queue() {
    let mut l = lab();
    let (a, b) = l.pair();
    let wait = json!({ "waiter": { "kind": "item", "item": b }, "on": { "kind": "item", "item": a }, "why": "after A" });
    l.w.ok(l.hive(), command("wait.add", wait.clone()));
    decided_both_ways(&l.w, &a, &b, Decision::Queue, "settled");
    assert!(waits_on(&l.w, &b, &a));
    let started = l.dispatch(&[&a, &b]);
    assert!(started[0].is_ok() && started[1].is_err(), "{started:?}");

    // Filed waiting on the item it overlaps: settled as a queue at once,
    // never left to Hive, and no second wait.
    let c = l.file("Translate the sign-in error", &[OTHER_KEY], false);
    let mut file = item_under(&l.outcome, "Retitle the sign-in error");
    file.holder = Some(Holder::Agent { role: Some(l.workhorse.clone()) });
    file.auto_dispatch = Some(false);
    file.things = vec![about(OTHER_KEY)];
    file.waits_on = vec![waits_on_item(&c)];
    let member = l.w.member();
    let filed = l.w.ok(member, Command::ItemFile(file));
    let Output::Filed { item: e, undecided, .. } = filed.output else { panic!("{:?}", filed.output) };
    assert!(undecided.is_empty(), "nothing left to Hive: {undecided:?}");
    decided_both_ways(&l.w, &c, &e, Decision::Queue, "settled on filing");
    assert_eq!(l.w.item(&e).waits_on.len(), 1, "one wait: {:?}", l.w.item(&e).waits_on);
    // And `item.wait` naming a wait it keeps, once nothing is left to
    // settle, tells nothing.
    let again = l.w.ok(l.hive(), Command::ItemWait(ItemWait { item: b.clone(), on: vec![waits_on_item(&a)], replace: false }));
    assert!(settled(&again).is_empty(), "nothing left to settle: {:?}", again.events);
}

/// A wait already there with the overlap still undecided (a record from
/// before) is settled by `wait.add` naming it again, though the wait
/// itself is skipped as kept.
#[test]
fn a_kept_wait_settles_an_overlap_left_undecided() {
    let (db, mut l) = disk_lab("kept-wait");
    let (a, b) = l.pair();
    let wait = json!({ "waiter": { "kind": "item", "item": b }, "on": { "kind": "item", "item": a }, "why": "after A" });
    l.w.ok(l.hive(), command("wait.add", wait.clone()));
    decided_both_ways(&l.w, &a, &b, Decision::Queue, "settled");
    for x in [&a, &b] {
        let back = undecided(l.w.item(x).overlaps);
        db.overlaps(&l.w, x, &back);
    }
    undecided_both_ways(&l.w, &a, &b, "the premise: kept waiting, yet undecided");
    let kept = l.w.ok(l.hive(), command("wait.add", wait));
    assert!(matches!(kept.output, Output::Skipped { .. }), "{:?}", kept.output);
    decided_both_ways(&l.w, &a, &b, Decision::Queue, "settled by a wait kept");
    assert_eq!(settled(&kept).len(), 2, "{:?}", kept.events);
}

// ------------------------------------------------------- resolved mid-turn

/// What Hive is told of an item whose last wait resolved.
fn ready_line(title: &str, item: &ItemId) -> String {
    format!("Ready, and nobody has it: {title} (`{item}`)")
}

/// Whether a change told a Hive thread `line`, taken since or not.
fn told_now(applied: &Applied, line: &str) -> bool {
    events_of(&applied.events, EventKind::HiveTold).iter().any(|e| e.detail["why"] == line)
}

fn started(applied: &Applied, item: &ItemId) -> bool {
    events_of(&applied.events, EventKind::ItemDispatched).iter().any(|e| e.row.id == item.as_str())
}

impl Lab {
    /// B, which the hub starts itself (`auto_dispatch`), about `keys` and
    /// waiting on a dependency, beside A, open and about [`KEY`]: A, B and
    /// the dependency. Every Hive worker told of them has had its turn.
    fn waiting_beside(&mut self, keys: &[&str]) -> (ItemId, ItemId, ItemId) {
        let a = self.file(A, &[KEY], false);
        let dep = self.file("Review the sign-in log", &[], false);
        let mut file = item_under(&self.outcome, B);
        file.holder = Some(Holder::Agent { role: Some(self.workhorse.clone()) });
        file.auto_dispatch = Some(true);
        file.things = keys.iter().map(|k| about(k)).collect();
        file.waits_on = vec![waits_on_item(&dep)];
        let member = self.w.member();
        let b = self.w.file(member, file).0;
        assert!(waits_on(&self.w, &b, &dep), "the premise: B waits");
        self.quiet_hive_workers();
        (a, b, dep)
    }

    /// A thread's turn starts, taking all that waits for it.
    fn run(&mut self, thread: &ThreadId) {
        let wanted = Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: false, move_up_only_if_queued: false });
        assert_eq!(self.w.hub(wanted).unwrap().output, Output::Started);
        for message in self.thread(thread).queued {
            self.w.hub(Command::HubQueuedSent(QueuedOne { thread: thread.clone(), message: message.id })).unwrap();
        }
    }

    /// The turn a thread runs completes.
    fn end(&mut self, thread: &ThreadId) -> Applied {
        let turn = self.thread(thread).turn;
        self.w.hub(Command::HubTurnEnd(TurnEnd { thread: thread.clone(), turn, how: HowEnded::Completed, reason: None })).unwrap()
    }

    fn thread(&self, thread: &ThreadId) -> Thread {
        self.w.store.find::<Thread>(thread.as_str()).unwrap().unwrap()
    }

    /// The project's Hive discussion takes a turn and, in it, closes `dep`.
    fn hive_closes_mid_turn(&mut self, dep: &ItemId) -> Applied {
        let hive = self.hive.clone();
        let member = self.w.member();
        self.w.ok(member, Command::ThreadSend(ThreadText { thread: hive.clone(), text: "Close the review".into(), mentions: Vec::new(), execution_target: None, draft: None }));
        self.run(&hive);
        let close = ItemClose { retention_sources: Default::default(), item: dep.clone(), proof: ProofOf::Manual { note: "reviewed".into() }, version: None, epoch: None, result: None, tags: Vec::new() };
        let closed = self.w.ok(self.hive(), Command::ItemClose(close));
        assert_eq!(self.thread(&hive).state, ThreadState::Running, "the premise: still mid-turn");
        closed
    }
}

/// A Hive thread that resolves an item's last wait mid-turn is told of it
/// (its item's own worker is) while an overlap of the item is undecided,
/// though the hub starts the item itself: no pass starts one undecided, as
/// that turn ends or later. The item is reserved for the worker told, not
/// the turn that readied it, and once that worker decides the overlap the
/// hub starts the item.
#[test]
fn a_wait_hive_resolves_mid_turn_wakes_hive_for_an_undecided_overlap() {
    let mut l = lab();
    let (a, b, dep) = l.waiting_beside(&[KEY]);
    undecided_both_ways(&l.w, &a, &b, "the premise");
    let line = ready_line(B, &b);

    let closed = l.hive_closes_mid_turn(&dep);
    assert!(l.w.item(&b).open_waits().next().is_none(), "the last wait resolved");
    assert!(told_now(&closed, &line), "Hive is woken to decide it: {:?}", closed.events);
    let told = told_in(&l.w, &l.project, &line);
    assert_eq!(told.len(), 1, "one Hive thread told: {told:?}");
    let worker = told[0].clone();
    assert_ne!(worker, l.hive, "its item's worker, not the turn under way");
    assert_eq!(l.w.item(&b).placing.as_ref(), Some(&worker), "reserved for the worker told of it, not the turn that readied it");

    let hive = l.hive.clone();
    let ended = l.end(&hive);
    assert!(!started(&ended, &b) && l.w.item(&b).claim.is_none(), "undecided: never started as the turn ends: {:?}", ended.events);
    assert_eq!(l.w.item(&b).placing.as_ref(), Some(&worker), "still the worker's as that turn ends");
    assert_eq!(told_in(&l.w, &l.project, &line), vec![worker.clone()], "told once, still waiting for its turn");

    l.run(&worker);
    l.decide(World::agent(&worker), &b, &a, "parallel", None, None).unwrap();
    assert!(l.w.item(&b).claim.is_none(), "the deciding worker's to place while it runs");
    let ended = l.end(&worker);
    assert!(started(&ended, &b) && l.w.item(&b).claim.is_some(), "decided: the hub starts what the worker left: {:?}", ended.events);
}

/// With the overlap decided `parallel`, or no overlap at all, the same
/// close wakes nobody for the item: the hub starts it as Hive's turn ends.
#[test]
fn a_wait_hive_resolves_mid_turn_is_silent_for_what_the_hub_starts() {
    for overlaps in [true, false] {
        let mut l = lab();
        let (a, b, dep) = l.waiting_beside(if overlaps { &[KEY] } else { &[] });
        if overlaps {
            let member = l.w.member();
            l.decide(member, &b, &a, "parallel", None, None).unwrap();
            decided_both_ways(&l.w, &a, &b, Decision::Parallel, "the premise");
            l.quiet_hive_workers();
        } else {
            assert!(l.w.item(&b).overlaps.is_empty(), "the premise");
        }
        let line = ready_line(B, &b);

        let closed = l.hive_closes_mid_turn(&dep);
        assert!(l.w.item(&b).open_waits().next().is_none(), "the last wait resolved");
        assert!(!told_now(&closed, &line) && !told(&l.w, &l.project, &line), "overlaps {overlaps}: nobody woken: {:?}", closed.events);
        assert!(l.w.item(&b).claim.is_none(), "overlaps {overlaps}: Hive's to place while its turn runs");

        let hive = l.hive.clone();
        let ended = l.end(&hive);
        assert!(started(&ended, &b) && l.w.item(&b).claim.is_some(), "overlaps {overlaps}: started as the turn ends: {:?}", ended.events);
        assert!(!told(&l.w, &l.project, &line), "overlaps {overlaps}: nor told since");
    }
}
