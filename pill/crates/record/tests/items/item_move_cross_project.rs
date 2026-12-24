//! An item moved into another project with its claim kept
//! (`item_own_project_guard`, `sealed_thing_walls`): the claim runs to its
//! lease and no further, and the project it moved into never governs it.
//! Its idle sweep never nudges, counts stalled or takes back a claim held
//! by a thread of another project, nor one held by a thread that no longer
//! sees the item across a sealed wall (a Home thread too); a turn on one
//! side of a sealed wall is no activity on the other. An item held for a
//! role of the project it left is held for any agent while its claim runs
//! and for no one once unclaimed, so the new project's agents pick it up;
//! every other holder, and a move within one project, is left as it was.
//!
//! `itm_01M9SF2DTTCQX8Z82WRVFTC604` (`waves/active #11736`, `#11719 N2`).
//!
//! Run with `cargo test -p pill-record --test items item_move_cross_project::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::{CHECK_IN, NUDGE_HEAD, TOLD};
use serde_json::json;

const FAR: Millis = 9_999_999_999_999;
const LEASE: Millis = 6 * HOUR;

fn command(name: &str, args: serde_json::Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|e| panic!("{name}: {e}"))
}

fn thread_row(w: &World, id: &ThreadId) -> Thread {
    w.store.find::<Thread>(id.as_str()).unwrap().unwrap()
}

/// A project with its Hive discussion, an outcome and its workhorse.
fn project(w: &mut World, name: &str) -> (ProjectId, OutcomeId, RoleId) {
    let project = w.project(name);
    let outcome = w.outcome(&project, "The work");
    let workhorse = w.project_role(&project, ProjectRole::Workhorse);
    w.hive(&project);
    (project, outcome, workhorse)
}

fn seal(w: &mut World, project: &ProjectId) {
    let vault: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Vault".into(), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: project.clone(), compartment: Some(vault) }));
}

/// Short timers: nudged after 30 minutes idle, taken back after two hours
/// or five stalled check-ins (more than a test opens, so a claim the
/// project governs is still there to show it was counted).
fn short_timers(w: &mut World, project: &ProjectId) {
    w.ok(
        w.member(),
        command("project.set_check_in_policy", json!({ "project": project, "nudge_idle_mins": 30, "reclaim_idle_mins": 120, "reclaim_after_check_ins": 5 })),
    );
}

/// An item under `outcome` held by `holder`, never started by the hub.
fn filed(w: &mut World, outcome: &OutcomeId, title: &str, holder: Holder) -> ItemId {
    let mut file = item_under(outcome, title);
    file.holder = Some(holder);
    file.auto_dispatch = Some(false);
    w.file(w.member(), file).0
}

fn held_for(role: &RoleId) -> Holder {
    Holder::Agent { role: Some(role.clone()) }
}

fn claim(w: &mut World, by: &ThreadId, item: &ItemId) {
    w.ok(World::agent(by), Command::ItemClaim(ItemClaim { item: item.clone(), thread: None, lease: LEASE }));
}

/// The member moves `item` under `outcome`: what `ItemMoved` said.
fn move_to(w: &mut World, item: &ItemId, outcome: &OutcomeId) -> serde_json::Value {
    let applied = w.ok(w.member(), command("item.move", json!({ "item": item, "outcome": outcome })));
    let moved = events_of(&applied.events, EventKind::ItemMoved);
    assert_eq!(moved.len(), 1, "{:?}", applied.events);
    moved[0].detail.clone()
}

/// `ItemMoved` says the holder changed, from what to what.
fn says_holder(detail: &serde_json::Value, from: &Holder, to: &Holder) {
    assert_eq!(detail["holder"], json!({ "from": from, "to": to }), "{detail}");
}

/// `ItemMoved` says nothing of a holder it left as it was.
fn says_no_holder(detail: &serde_json::Value) {
    assert!(detail.get("holder").is_none(), "an unchanged holder was said: {detail}");
}

/// What the hub told a thread, all of it, waiting in its queue.
fn told(w: &World, thread: &ThreadId) -> String {
    thread_row(w, thread).queued.iter().filter(|m| m.id.starts_with(TOLD) && matches!(m.by, Actor::Hub)).map(|m| m.text.clone()).collect::<Vec<_>>().join("\n")
}

/// Every message waiting in the project's threads taken, as a turn would.
fn drain(w: &mut World, project: &ProjectId) {
    let threads: Vec<Thread> = w.store.all::<Thread>().unwrap().into_iter().filter(|t| t.project.as_ref() == Some(project)).collect();
    for thread in threads {
        for message in &thread.queued {
            w.ok(w.member(), Command::ThreadQueuedCancel(QueuedOne { thread: thread.id.clone(), message: message.id.clone() }));
        }
    }
}

/// How many of the project's check-ins have opened.
fn check_ins(w: &World, project: &ProjectId) -> usize {
    w.store
        .all::<Thread>()
        .unwrap()
        .into_iter()
        .filter(|t| t.project.as_ref() == Some(project) && matches!(&t.origin, ThreadOrigin::Hub { why, .. } if why == CHECK_IN))
        .count()
}

/// One whole turn of `thread`, taken and ended, saying nothing of any item.
fn take_a_turn(w: &mut World, thread: &ThreadId) {
    let started = w.hub(Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap();
    assert_eq!(started.output, Output::Started);
    let turn = thread_row(w, thread).turn;
    w.hub(Command::HubTurnEnd(TurnEnd { thread: thread.clone(), turn, how: HowEnded::Completed, reason: None })).unwrap();
}

/// The events of `kind` about `item`.
fn about(events: &[Event], kind: EventKind, item: &ItemId) -> usize {
    events_of(events, kind).iter().filter(|e| e.row.id == item.as_str()).count()
}

/// No event in `events` names `item` as a Hive is told.
fn no_hive_told_of(events: &[Event], item: &ItemId, what: &str) {
    for told in events_of(events, EventKind::HiveTold) {
        let said = serde_json::to_string(told).unwrap();
        assert!(!said.contains(item.as_str()), "{what}: Hive was told of the moved item: {said}");
    }
}

/// Two periodic check-ins of `project`, each after its last is taken: the
/// claims of `items` are counted stalled through neither, while `own`, a
/// claim the project governs, idle as long, is counted (the count ran and
/// passed the others by).
fn two_check_ins_count_none(w: &mut World, project: &ProjectId, items: &[&ItemId], own: &ItemId, what: &str) {
    let opened = check_ins(w, project);
    for _ in 0..2 {
        drain(w, project);
        w.pass(10 * MINUTE);
        let ticked = w.tick();
        for item in items {
            assert_eq!(about(&ticked, EventKind::ItemClaimNudged, item), 0, "{what}: nudged");
            assert_eq!(about(&ticked, EventKind::ItemClaimReclaimed, item), 0, "{what}: taken back");
            no_hive_told_of(&ticked, item, what);
        }
    }
    assert!(check_ins(w, project) > opened, "{what}: the premise: a periodic check-in opened");
    let counted = w.item(own).claim.unwrap_or_else(|| panic!("{what}: the project's own claim is kept"));
    assert!(counted.idle_check_ins > 0, "{what}: the premise: the project's own claim is counted stalled: {counted:?}");
    for item in items {
        let kept = w.item(item).claim.unwrap_or_else(|| panic!("{what}: the claim is kept"));
        assert_eq!(kept.idle_check_ins, 0, "{what}: counted stalled across projects: {kept:?}");
    }
}

/// Past the lease, the claim lapses and a worker of the project the item
/// is in now claims it.
fn lapses_then_claimed_here(w: &mut World, item: &ItemId, project: &ProjectId, role: &RoleId, what: &str) {
    let until = w.item(item).claim.unwrap().lease_until;
    w.pass(until - w.now + MINUTE);
    let ticked = w.tick();
    assert_eq!(about(&ticked, EventKind::ItemLeaseLapsed, item), 1, "{what}: the lease lapses");
    assert!(w.item(item).claim.is_none(), "{what}: unclaimed");
    let worker = w.thread_in(project, role, "Picks it up");
    claim(w, &worker, item);
    assert_eq!(w.item(item).claim.map(|c| c.thread), Some(worker), "{what}: a worker of its project claims it");
}

// ------------------------------------------------------------ idle sweep

/// A claim of an open project's thread, its item moved behind a sealed
/// wall: never nudged (its thread told nothing of the sealed item), never
/// counted stalled, never taken back; a turn of the thread leaves its
/// activity as it was; its lease lapses and the sealed project's worker
/// claims the item. A claim of the sealed project's own, beside it, is
/// nudged as ever.
#[test]
fn a_claim_moved_behind_a_sealed_wall_is_never_nudged_counted_or_taken_back() {
    let mut w = World::new();
    let (open, open_work, r1) = project(&mut w, "Spring launch");
    let (sealed, sealed_work, r2) = project(&mut w, "Client A");
    seal(&mut w, &sealed);
    short_timers(&mut w, &sealed);
    let item = filed(&mut w, &open_work, "Draft the brief", held_for(&r1));
    let worker = w.thread_in(&open, &r1, "Brief");
    claim(&mut w, &worker, &item);
    let own = filed(&mut w, &sealed_work, "Their own task", held_for(&r2));
    let theirs = w.thread_in(&sealed, &r2, "Their own");
    claim(&mut w, &theirs, &own);

    let detail = move_to(&mut w, &item, &sealed_work);
    let moved = w.item(&item);
    assert_eq!(moved.project.as_ref(), Some(&sealed));
    assert_eq!(moved.claim.as_ref().map(|c| &c.thread), Some(&worker), "the claim is kept");
    assert_eq!(moved.holder, Holder::Agent { role: None }, "held for any agent while claimed");
    says_holder(&detail, &held_for(&r1), &Holder::Agent { role: None });
    let active = moved.claim.unwrap().active_at;

    // Past the nudge: the sealed project's own claim is nudged; the moved
    // one is not, and its thread hears nothing of the sealed item.
    w.pass(31 * MINUTE);
    let ticked = w.tick();
    assert_eq!(about(&ticked, EventKind::ItemClaimNudged, &own), 1, "the premise: the sealed project's own claim is nudged");
    assert_eq!(about(&ticked, EventKind::ItemClaimNudged, &item), 0, "nudged across the wall");
    assert!(w.item(&item).claim.unwrap().nudged_at.is_none());
    let heard = told(&w, &worker);
    assert!(!heard.contains(NUDGE_HEAD) && !heard.contains(item.as_str()) && !heard.contains("Draft the brief"), "the sealed item leaked: {heard}");
    no_hive_told_of(&ticked, &item, "past the nudge");

    two_check_ins_count_none(&mut w, &sealed, &[&item], &own, "behind a sealed wall");

    // A turn of the open thread is no activity on the sealed item.
    take_a_turn(&mut w, &worker);
    let after = w.item(&item).claim.unwrap();
    assert_eq!((after.active_at, after.idle_check_ins), (active, 0), "a turn across the wall touched the claim: {after:?}");

    // Past the reclaim, the lease still live: never taken back.
    w.pass(2 * HOUR);
    let ticked = w.tick();
    assert_eq!(about(&ticked, EventKind::ItemClaimReclaimed, &item), 0);
    assert_eq!(w.item(&item).claim.map(|c| c.thread), Some(worker.clone()), "the claim runs to its lease");
    no_hive_told_of(&ticked, &item, "past the reclaim");
    assert!(!told(&w, &worker).contains(item.as_str()));

    lapses_then_claimed_here(&mut w, &item, &sealed, &r2, "behind a sealed wall");
}

/// A Home thread's claim on an open project's item is that project's to
/// nudge; one whose item moved behind a sealed wall is not nudged, nor
/// counted stalled there.
#[test]
fn a_home_claim_is_governed_on_open_work_only() {
    let mut w = World::new();
    let (open, open_work, _) = project(&mut w, "Spring launch");
    let (sealed, sealed_work, r2) = project(&mut w, "Client A");
    seal(&mut w, &sealed);
    short_timers(&mut w, &open);
    short_timers(&mut w, &sealed);
    let own = filed(&mut w, &sealed_work, "Their own task", held_for(&r2));
    let theirs = w.thread_in(&sealed, &r2, "Their own");
    claim(&mut w, &theirs, &own);
    let here = filed(&mut w, &open_work, "Stays open", Holder::Agent { role: None });
    let home_here = w.thread(None, "Home, open work");
    claim(&mut w, &home_here, &here);
    let away = filed(&mut w, &open_work, "Goes sealed", Holder::Agent { role: None });
    let home_away = w.thread(None, "Home, sealed work");
    claim(&mut w, &home_away, &away);
    says_no_holder(&move_to(&mut w, &away, &sealed_work));
    assert_eq!(w.item(&away).claim.map(|c| c.thread), Some(home_away.clone()), "the claim is kept");

    w.pass(31 * MINUTE);
    let ticked = w.tick();
    assert_eq!(about(&ticked, EventKind::ItemClaimNudged, &here), 1, "a Home claim on open work is nudged");
    assert!(told(&w, &home_here).contains(NUDGE_HEAD), "{}", told(&w, &home_here));
    assert_eq!(about(&ticked, EventKind::ItemClaimNudged, &away), 0, "nudged across the wall");
    assert!(w.item(&away).claim.unwrap().nudged_at.is_none());
    let heard = told(&w, &home_away);
    assert!(!heard.contains(NUDGE_HEAD) && !heard.contains(away.as_str()), "the sealed item leaked: {heard}");

    two_check_ins_count_none(&mut w, &sealed, &[&away], &own, "a Home claim behind a sealed wall");
}

/// Open to open: the project an item moved into never nudges, counts or
/// takes back the claim of another project's thread (one that may not
/// renew it there); its turns are still activity on it; past its lease
/// the new project's worker claims it.
#[test]
fn a_claim_moved_between_open_projects_answers_to_neither_sweep() {
    let mut w = World::new();
    let (p1, p1_work, r1) = project(&mut w, "Spring launch");
    let (p2, p2_work, r2) = project(&mut w, "Autumn fair");
    short_timers(&mut w, &p2);
    let item = filed(&mut w, &p1_work, "Print the posters", held_for(&r1));
    let worker = w.thread_in(&p1, &r1, "Posters");
    claim(&mut w, &worker, &item);
    let own = filed(&mut w, &p2_work, "Their own task", held_for(&r2));
    let theirs = w.thread_in(&p2, &r2, "Their own");
    claim(&mut w, &theirs, &own);
    says_holder(&move_to(&mut w, &item, &p2_work), &held_for(&r1), &Holder::Agent { role: None });
    let moved = w.item(&item);
    assert_eq!((moved.claim.map(|c| c.thread), moved.holder), (Some(worker.clone()), Holder::Agent { role: None }));

    w.pass(31 * MINUTE);
    let ticked = w.tick();
    assert_eq!(about(&ticked, EventKind::ItemClaimNudged, &own), 1, "the premise: its own claim is nudged");
    assert_eq!(about(&ticked, EventKind::ItemClaimNudged, &item), 0, "another project's thread nudged");
    assert!(!told(&w, &worker).contains(NUDGE_HEAD), "{}", told(&w, &worker));

    two_check_ins_count_none(&mut w, &p2, &[&item], &own, "open to open");

    // A turn on open work is activity on its open claim.
    take_a_turn(&mut w, &worker);
    assert_eq!(w.item(&item).claim.unwrap().active_at, Some(w.now), "a turn on one side of no wall is activity");

    w.pass(2 * HOUR);
    let ticked = w.tick();
    assert_eq!(about(&ticked, EventKind::ItemClaimReclaimed, &item), 0, "taken back under another project's policy");
    assert_eq!(w.item(&item).claim.map(|c| c.thread), Some(worker.clone()));
    match w.refused(World::agent(&worker), Command::ItemRenew(ItemClaim { item: item.clone(), thread: None, lease: LEASE })) {
        Rejected::RoleMayNot { reason, .. } => assert!(reason.contains("works in its own project only"), "{reason}"),
        other => panic!("renewed across projects, or refused as {other:?}"),
    }

    lapses_then_claimed_here(&mut w, &item, &p2, &r2, "open to open");
}

/// A helper a project's thread started, moved out to Home by the member,
/// is still that project's work (`reaching`'s own project, its parent's):
/// its claim on an item moved into another open project is not that
/// project's to nudge or count, as its parent's would not be. The
/// project's own claim beside it is.
#[test]
fn a_helper_outside_projects_under_another_project_s_thread_is_not_governed() {
    let mut w = World::new();
    let (p1, p1_work, _) = project(&mut w, "Spring launch");
    let (p2, p2_work, r2) = project(&mut w, "Autumn fair");
    short_timers(&mut w, &p2);
    // A workspace role, so the helper may be moved out of its project.
    let helper_role = w.role("Helper", |_| {});
    let lead = w.thread_in(&p1, &helper_role, "Lead");
    let mut create = new_thread(None, "Look it up");
    create.parent = Some(ThreadParent { thread: lead.clone(), parent_as: ParentAs::Helper });
    let aide: ThreadId = made(&w.ok(World::agent(&lead), Command::ThreadCreate(create)));
    let item = filed(&mut w, &p1_work, "Count the chairs", Holder::Agent { role: None });
    claim(&mut w, &aide, &item);
    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: aide.clone(), project: None }));
    assert_eq!(thread_row(&w, &aide).project, None, "the premise: the helper is outside projects");
    says_no_holder(&move_to(&mut w, &item, &p2_work));
    assert_eq!(w.item(&item).claim.map(|c| c.thread), Some(aide.clone()), "the premise: its claim, in another project");
    let own = filed(&mut w, &p2_work, "Their own task", held_for(&r2));
    let theirs = w.thread_in(&p2, &r2, "Their own");
    claim(&mut w, &theirs, &own);

    w.pass(31 * MINUTE);
    let ticked = w.tick();
    assert_eq!(about(&ticked, EventKind::ItemClaimNudged, &own), 1, "the premise: its own claim is nudged");
    assert_eq!(about(&ticked, EventKind::ItemClaimNudged, &item), 0, "another project's helper nudged");
    assert!(w.item(&item).claim.unwrap().nudged_at.is_none());
    assert!(!told(&w, &aide).contains(NUDGE_HEAD), "{}", told(&w, &aide));

    two_check_ins_count_none(&mut w, &p2, &[&item], &own, "a helper outside projects");
}

// -------------------------------------------------------------- holders

/// Held for a role of the project it left, an unclaimed item is held for
/// no one, and the new project's worker claims it at once.
#[test]
fn an_unclaimed_item_held_for_the_old_project_s_role_is_held_for_no_one() {
    let mut w = World::new();
    let (_, p1_work, r1) = project(&mut w, "Spring launch");
    let (p2, p2_work, r2) = project(&mut w, "Autumn fair");
    let item = filed(&mut w, &p1_work, "Hang the signs", held_for(&r1));
    let detail = move_to(&mut w, &item, &p2_work);
    let moved = w.item(&item);
    assert_eq!((moved.project.as_ref(), &moved.holder, moved.claim.is_none()), (Some(&p2), &Holder::None, true));
    says_holder(&detail, &held_for(&r1), &Holder::None);
    let worker = w.thread_in(&p2, &r2, "Signs");
    claim(&mut w, &worker, &item);
    assert_eq!(w.item(&item).claim.map(|c| c.thread), Some(worker));
}

/// Held for a role of the project it left, a claimed item is held for any
/// agent while its claim runs; once the lease lapses the new project's
/// worker claims it.
#[test]
fn a_claimed_item_held_for_the_old_project_s_role_is_any_agent_s() {
    let mut w = World::new();
    let (p1, p1_work, r1) = project(&mut w, "Spring launch");
    let (p2, p2_work, r2) = project(&mut w, "Autumn fair");
    let item = filed(&mut w, &p1_work, "Hang the signs", held_for(&r1));
    let worker = w.thread_in(&p1, &r1, "Signs");
    claim(&mut w, &worker, &item);
    let detail = move_to(&mut w, &item, &p2_work);
    let moved = w.item(&item);
    assert_eq!(moved.holder, Holder::Agent { role: None }, "held for agents while claimed");
    says_holder(&detail, &held_for(&r1), &Holder::Agent { role: None });
    assert_eq!(moved.claim.map(|c| c.thread), Some(worker), "the claim is kept");
    lapses_then_claimed_here(&mut w, &item, &p2, &r2, "claimed, held for the old role");
}

/// A workspace role, any agent and every holder that is not an agent's
/// stay as they were across projects; a project's own role stays within
/// its project.
#[test]
fn every_other_holder_is_kept() {
    let mut w = World::new();
    let (p1, p1_work, r1) = project(&mut w, "Spring launch");
    let (_, p2_work, _) = project(&mut w, "Autumn fair");
    let helper = w.role("Helper", |_| {});
    let owner = w.owner.clone();
    for holder in [
        held_for(&helper),
        Holder::Agent { role: None },
        Holder::Member { member: owner },
        Holder::Outside { who: "The caterer".into() },
        Holder::System { name: "ci".into() },
        Holder::Time { until: FAR },
        Holder::None,
    ] {
        let item = filed(&mut w, &p1_work, "Book the van", holder.clone());
        says_no_holder(&move_to(&mut w, &item, &p2_work));
        assert_eq!(w.item(&item).holder, holder, "moved across projects");
    }
    let p1_other = w.outcome(&p1, "Another outcome");
    let item = filed(&mut w, &p1_work, "Book the hall", held_for(&r1));
    says_no_holder(&move_to(&mut w, &item, &p1_other));
    let moved = w.item(&item);
    assert_eq!((moved.outcome.as_ref(), moved.holder), (Some(&p1_other), held_for(&r1)), "moved within its project");
}
