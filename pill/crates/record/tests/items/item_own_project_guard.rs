//! A thread of a project claims and changes its own project's items only,
//! whatever its role's scope: `item.claim` on another project's item (sent
//! by the thread, or by a member naming it) is refused by its role, as one
//! scoped to a project always was, and so is a thread with no role;
//! `item.hold`, `item.wait`, `item.rank`, `item.park`, `item.resume`, `item.reopen`,
//! `item.drop` and `item.move`, and `wait.add`, `wait.remove`, `hold.set`,
//! `hold.release`, `wake.set` and `wake.cancel` on an item, are refused as
//! not allowed, and closing by hand as not its holder's. The item, and every
//! hold and wake, is left as it was. This is the rule `thread.create` with
//! `claim_item` already held a new thread to. A thread still acts on an item
//! it owes itself or holds the claim on (and a helper of the claim's holder
//! too), even once the two are in different projects; a thread outside
//! projects (Home) is held only to what it may see. `item.close` is held the
//! same way whatever the item closes on: another project's thread closes
//! none of its items with a check, an event or an answered ask as proof,
//! and a proof of the wrong kind is refused as another project's before it
//! learns how the item closes (`itm_01M9H2V29TJQWVS6R823CYES86`). (A
//! thing's report closes items, re-pins versioned checks, and fires event
//! wakes and waits under the reporter-ownership rules, in `sealed_thing_walls`:
//! `itm_01M9N3DSBBERDH58M34RZKF6H9`, `itm_01M9P2HPGC5ATWV60FP23B3X3N`.) An
//! event only the hub fires (`ask.answered`, `ask.answered:<ask>`) is never
//! proof on `item.close`, as on `thing.report`, and `item.file` refuses an
//! item that would close on one.
//!
//! A claim also puts only a thread that sees the item on it: Home claiming
//! or closing a sealed compartment's item reads as no item at all, and a
//! member naming a thread that may not see an item to claim it is refused.
//!
//! `itm_01M9JG0EP70BD5JV848HNE651S` (`waves/active #7187` P2-2).
//!
//! Run with `cargo test -p pill-record --test items item_own_project_guard::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use serde_json::json;

const GHOST_ITEM: &str = "itm_01JD0000000000000000000000";

fn command(name: &str, args: serde_json::Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|e| panic!("{name}: {e}"))
}

fn claim(item: &ItemId, thread: Option<&ThreadId>) -> Command {
    Command::ItemClaim(ItemClaim { item: item.clone(), thread: thread.cloned(), lease: HOUR })
}

fn close_by_hand(item: &ItemId) -> Command {
    Command::ItemClose(ItemClose { retention_sources: Default::default(), item: item.clone(), proof: ProofOf::Manual { note: "Done".into() }, version: None, epoch: None, result: None, tags: Vec::new() })
}

fn snapshot(w: &World, item: &ItemId) -> serde_json::Value {
    let mut row = serde_json::to_value(w.item(item)).unwrap();
    row["rev"] = json!(null);
    row
}

fn not_allowed(refused: &Rejected, what: &str) {
    assert!(matches!(refused, Rejected::NotAllowed { .. }), "{what}: refused as {refused:?}, not as not allowed");
    assert!(refused.to_string().contains("own project only"), "{what}: {refused} does not say it is another project's");
}

const FAR: Millis = 9_999_999_999_999;

/// Every command the rule holds a thread to that changes an open item.
const SIBLINGS: [&str; 12] = [
    "item.hold", "item.wait", "item.rank", "item.park", "item.drop", "item.move", "wait.add", "wait.remove", "hold.set", "hold.release", "wake.set", "wake.cancel",
];

/// The ones that change an item from outside `item.*`.
const P2_SIBLINGS: [&str; 6] = ["wait.add", "wait.remove", "hold.set", "hold.release", "wake.set", "wake.cancel"];

/// Every hold and wake in the record, as it is.
fn holds_and_wakes(w: &World) -> serde_json::Value {
    let strip = |mut row: serde_json::Value| {
        row["rev"] = json!(null);
        row
    };
    let holds: Vec<_> = w.store.all::<Hold>().unwrap().into_iter().map(|h| strip(serde_json::to_value(h).unwrap())).collect();
    let wakes: Vec<_> = w.store.all::<Wake>().unwrap().into_iter().map(|k| strip(serde_json::to_value(k).unwrap())).collect();
    json!({ "holds": holds, "wakes": wakes })
}

/// A hold the member sets on an item, released at a time.
fn member_hold(w: &mut World, item: &ItemId) -> HoldId {
    made(&w.ok(w.member(), command("hold.set", json!({ "reason": "Wait for the printer", "releases": { "kind": "time", "at": FAR }, "items": [item] }))))
}

/// A wake the member sets on an item.
fn member_wake(w: &mut World, item: &ItemId) -> WakeId {
    made(&w.ok(w.member(), command("wake.set", json!({ "target": { "kind": "item", "item": item }, "due_at": FAR }))))
}

/// The command `what` on `item`; what it needs there first (a hold to clear
/// or release, a wake to cancel) the member sets. `to` is where
/// `item.move` moves it.
fn sibling(w: &mut World, what: &str, item: &ItemId, to: &OutcomeId) -> Command {
    let waiter = json!({ "kind": "item", "item": item });
    let args = match what {
        "item.hold" => json!({ "item": item, "holder": { "kind": "agent", "role": null } }),
        "item.wait" => json!({ "item": item, "on": [{ "on": { "kind": "time", "at": FAR } }] }),
        "item.rank" => json!({ "item": item, "rank": "000100" }),
        "item.park" => json!({ "item": item, "until": FAR }),
        "item.drop" => json!({ "item": item, "note": "Not needed." }),
        "item.move" => json!({ "item": item, "outcome": to }),
        "wait.add" => json!({ "waiter": waiter, "on": { "kind": "time", "at": FAR } }),
        "wait.remove" => json!({ "waiter": waiter, "on": { "kind": "hold", "hold": member_hold(w, item) } }),
        "hold.set" => json!({ "reason": "Wait for the van", "releases": { "kind": "time", "at": FAR }, "items": [item] }),
        "hold.release" => json!({ "hold": member_hold(w, item) }),
        "wake.set" => json!({ "target": { "kind": "item", "item": item }, "due_at": FAR }),
        "wake.cancel" => json!({ "wake": member_wake(w, item) }),
        other => panic!("no such command here: {other}"),
    };
    command(what, args)
}

/// `by` sends each command in `which` on a fresh item. Allowed, it changes
/// the item or a hold or wake on it; refused, it is refused as another
/// project's and the item and every hold and wake are left as they were.
fn changes_each(
    w: &mut World,
    by: &ThreadId,
    who: &str,
    fresh: &mut dyn FnMut(&mut World) -> ItemId,
    to: &OutcomeId,
    which: &[&str],
    allowed: bool,
) {
    for what in which {
        let item = fresh(w);
        let cmd = sibling(w, what, &item, to);
        let before = (snapshot(w, &item), holds_and_wakes(w));
        if allowed {
            let applied = w.ok(World::agent(by), cmd);
            assert!(!matches!(applied.output, Output::Skipped { .. }), "{who}: {what} was skipped: {:?}", applied.output);
            assert_ne!((snapshot(w, &item), holds_and_wakes(w)), before, "{who}: {what} changed nothing");
        } else {
            let refused = w.refused(World::agent(by), cmd);
            not_allowed(&refused, &format!("{who}: {what}"));
            assert_eq!((snapshot(w, &item), holds_and_wakes(w)), before, "{who}: {what}: the item, its holds and its wakes are as they were");
        }
    }
}

/// Two open projects; a thread of the second in a workspace role (whose
/// scope says nothing of projects, so `may::pick_up` alone never held it to
/// one); an item of the first held for agents, closing by hand, and one
/// closing on a check.
struct Two {
    w: World,
    launch: ProjectId,
    autumn: ProjectId,
    stranger: ThreadId,
    item: ItemId,
    checked: ItemId,
}

fn two() -> Two {
    two_with(World::new())
}

fn two_with(mut w: World) -> Two {
    let launch = w.project("Spring launch");
    let autumn = w.project("Autumn fair");
    let kit = w.outcome(&launch, "Press kit");
    let mut text = item_under(&kit, "Write the release text");
    text.holder = Some(Holder::Agent { role: None });
    let (item, _) = w.file(w.member(), text);
    let mut build = item_under(&kit, "Build the site");
    build.closes_on = ClosesOn::Check { name: "ci".into(), version: None };
    let (checked, _) = w.file(w.member(), build);
    let helper = w.role("Helper", |_| {});
    // Started by the project's Hive: a member names no role in a project.
    let stranger = w.thread_in(&autumn, &helper, "Stalls");
    assert_eq!(w.store.find::<Thread>(stranger.as_str()).unwrap().unwrap().project.as_ref(), Some(&autumn));
    Two { w, launch, autumn, stranger, item, checked }
}

#[test]
fn another_projects_thread_never_claims_an_item() {
    let Two { mut w, item, stranger, .. } = two();
    let before = snapshot(&w, &item);
    let helper = w.store.find::<Thread>(stranger.as_str()).unwrap().unwrap().role;
    let mut cases = vec![
        ("thread left out", World::agent(&stranger), claim(&item, None)),
        ("naming itself", World::agent(&stranger), claim(&item, Some(&stranger))),
    ];
    // Sent by the member naming it: the thread still may not hold it.
    cases.push(("the member naming it", w.member(), claim(&item, Some(&stranger))));
    for (what, by, cmd) in cases {
        // Its role's refusal, as for a role scoped to a project: what a
        // thread picks up is its role's, and no role reaches past its own
        // project.
        match w.refused(by, cmd) {
            Rejected::RoleMayNot { role, reason } => {
                assert_eq!(role, helper, "{what}: names its role");
                assert!(reason.contains("works in its own project only"), "{what}: {reason}");
            }
            other => panic!("{what}: refused as {other:?}, not by its role"),
        }
    }
    assert_eq!(snapshot(&w, &item), before, "the item is as it was");
    assert!(w.item(&item).claim.is_none());
}

/// Closing by hand is the holder's or its project's Hive's: another
/// project's thread is told it is not in its project, never to claim it
/// first. Nor does it close an item on its check: that is refused as
/// another project's, and the item is left open.
#[test]
fn another_projects_thread_never_closes_an_item_by_hand() {
    let Two { mut w, item, checked, stranger, .. } = two();
    let before = snapshot(&w, &item);
    let refused = w.refused(World::agent(&stranger), close_by_hand(&item));
    assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
    assert!(refused.to_string().contains("not in its project"), "{refused}");
    assert!(!refused.to_string().contains("claim it first"), "{refused}");
    assert_eq!(snapshot(&w, &item), before, "the item is as it was");

    let before = snapshot(&w, &checked);
    let refused = w.refused(World::agent(&stranger), close_with(&checked, ProofOf::Check { name: "ci".into(), thing: None }));
    not_allowed(&refused, "a check proof on another project's item");
    assert_eq!(snapshot(&w, &checked), before, "the item is as it was");
    assert_eq!(w.item(&checked).state, ItemState::Open);
}

#[test]
fn another_projects_thread_changes_none_of_its_items() {
    let Two { mut w, launch, autumn, stranger, item, .. } = two();
    let stalls = w.outcome(&autumn, "Stalls");
    let old = w.outcome(&launch, "Old");
    let done = w.file(w.member(), item_under(&old, "Old print run")).0;
    w.close(&done, "Done");
    let parked = w.file(w.member(), item_under(&old, "Parked print run")).0;
    w.ok(w.member(), command("item.park", json!({ "item": parked, "until": 9_999_999_999_999i64 })));
    let t = &item;
    let cases: Vec<(&str, &ItemId, Command)> = vec![
        ("item.hold", t, command("item.hold", json!({ "item": t, "holder": { "kind": "none" } }))),
        ("item.wait", t, command("item.wait", json!({ "item": t, "on": [{ "on": { "kind": "time", "at": 9_999_999_999_999i64 } }] }))),
        ("item.rank", t, command("item.rank", json!({ "item": t, "rank": "000100" }))),
        ("item.park", t, command("item.park", json!({ "item": t, "until": 9_999_999_999_999i64 }))),
        ("item.drop", t, command("item.drop", json!({ "item": t, "note": "Not needed." }))),
        ("item.move, into its own outcome", t, command("item.move", json!({ "item": t, "outcome": stalls }))),
        ("item.move, into its own project", t, command("item.move", json!({ "item": t, "project": autumn }))),
        ("item.reopen", &done, command("item.reopen", json!({ "item": done, "note": "Again." }))),
        ("item.resume", &parked, command("item.resume", json!({ "item": parked }))),
    ];
    for (what, target, cmd) in cases {
        let before = snapshot(&w, target);
        let refused = w.refused(World::agent(&stranger), cmd);
        not_allowed(&refused, what);
        assert_eq!(snapshot(&w, target), before, "{what}: the item is as it was");
    }

    // The commands that change an item from outside `item.*`: no hold or
    // wake is made, and the member's active hold and pending wake stay.
    let signs = w.outcome(&launch, "Signage");
    let mut fresh = |w: &mut World| w.file(w.member(), item_under(&signs, "Print the signs")).0;
    changes_each(&mut w, &stranger, "another project's thread", &mut fresh, &stalls, &P2_SIBLINGS, false);
    // Spelled out for one: a hold the member set on the item and a wake on
    // it are left as they were.
    let held = fresh(&mut w);
    let hold = member_hold(&mut w, &held);
    let wake = member_wake(&mut w, &held);
    let (holds, wakes) = (w.store.all::<Hold>().unwrap().len(), w.store.all::<Wake>().unwrap().len());
    for cmd in [
        command("hold.set", json!({ "reason": "Wait for the printer", "releases": { "kind": "time", "at": FAR }, "items": [held] })),
        command("hold.release", json!({ "hold": hold })),
        command("wake.set", json!({ "target": { "kind": "item", "item": held }, "due_at": FAR })),
        command("wake.cancel", json!({ "wake": wake })),
        command("wait.remove", json!({ "waiter": { "kind": "item", "item": held }, "on": { "kind": "hold", "hold": hold } })),
    ] {
        let what = cmd.name().to_owned();
        not_allowed(&w.refused(World::agent(&stranger), cmd), &what);
    }
    assert_eq!(w.store.all::<Hold>().unwrap().len(), holds, "no hold was made");
    assert_eq!(w.store.all::<Wake>().unwrap().len(), wakes, "no wake was made");
    assert_eq!(w.store.find::<Hold>(hold.as_str()).unwrap().unwrap().state, HoldState::Active, "the hold still parks it");
    assert_eq!(w.store.find::<Wake>(wake.as_str()).unwrap().unwrap().state, WakeState::Pending, "the wake still waits");
    assert!(w.item(&held).open_waits().any(|wait| wait.on == WaitOn::Hold { hold: hold.clone() }), "it still waits on the hold");
}

/// A thread of a project changes its own project's items, each way: the
/// positive control for every command the rule holds.
#[test]
fn a_project_thread_changes_its_own_projects_items_every_way() {
    let Two { mut w, launch, stranger, .. } = two();
    let helper = w.store.find::<Thread>(stranger.as_str()).unwrap().unwrap().role.unwrap();
    let local = w.thread_in(&launch, &helper, "Press");
    let worker = w.thread(Some(&launch), "The press kit");
    let signs = w.outcome(&launch, "Signage");
    let print = w.outcome(&launch, "Print");
    let mut fresh = |w: &mut World| w.file(w.member(), item_under(&signs, "Print the signs")).0;
    changes_each(&mut w, &local, "a workspace-role thread of the project", &mut fresh, &print, &SIBLINGS, true);
    changes_each(&mut w, &worker, "the project's workhorse", &mut fresh, &print, &SIBLINGS, true);
}

/// Filing and claiming in one step is a claim too: another project's
/// thread files nothing that way.
#[test]
fn another_projects_thread_never_files_and_claims_in_one_step() {
    let Two { mut w, launch, stranger, .. } = two();
    let signs = w.outcome(&launch, "Signage");
    let items = w.store.all::<Item>().unwrap().len();
    let mut file = item_under(&signs, "Print the signs");
    file.claim = Some(NewClaim { thread: None, lease: HOUR });
    match w.refused(World::agent(&stranger), Command::ItemFile(file)) {
        Rejected::RoleMayNot { reason, .. } => assert!(reason.contains("works in its own project only"), "{reason}"),
        other => panic!("refused as {other:?}, not by its role"),
    }
    assert_eq!(w.store.all::<Item>().unwrap().len(), items, "nothing was filed");
}

/// A thread with no role in a project (one its Hive has not named, or one
/// an older record kept) is held to its project as one in a role is: it
/// claims, files and claims, and changes only its own project's items.
#[test]
fn a_project_thread_with_no_role_is_held_to_its_project_too() {
    let dir = std::env::temp_dir().join(format!("pill-own-project-no-role-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let mut w = World::with(pill_record::SqliteStore::open(&path).unwrap());
    let launch = w.project("Spring launch");
    let autumn = w.project("Autumn fair");
    let signs = w.outcome(&launch, "Signage");
    let stalls = w.outcome(&autumn, "Stalls");
    let lone = w.discussion(&autumn, "Unnamed");
    rusqlite::Connection::open(&path)
        .unwrap()
        .execute("UPDATE r_thread SET role = NULL, body = json_remove(body, '$.role') WHERE id = ?1", [lone.as_str()])
        .unwrap();
    let row = w.store.find::<Thread>(lone.as_str()).unwrap().unwrap();
    assert_eq!((row.project.as_ref(), row.role.as_ref()), (Some(&autumn), None), "the premise: a project thread with no role");

    let theirs = w.file(w.member(), item_under(&signs, "Print the signs")).0;
    let before = snapshot(&w, &theirs);
    match w.refused(World::agent(&lone), claim(&theirs, None)) {
        Rejected::RoleMayNot { role: None, reason } => assert!(reason.contains("works in its own project only"), "{reason}"),
        other => panic!("refused as {other:?}, not as a thread with no role"),
    }
    assert_eq!(snapshot(&w, &theirs), before, "the item is as it was");
    let items = w.store.all::<Item>().unwrap().len();
    let mut file = item_under(&signs, "Hang the signs");
    file.claim = Some(NewClaim { thread: None, lease: HOUR });
    match w.refused(World::agent(&lone), Command::ItemFile(file)) {
        Rejected::RoleMayNot { role: None, reason } => assert!(reason.contains("works in its own project only"), "{reason}"),
        other => panic!("refused as {other:?}, not as a thread with no role"),
    }
    assert_eq!(w.store.all::<Item>().unwrap().len(), items, "nothing was filed");
    let mut fresh = |w: &mut World| w.file(w.member(), item_under(&signs, "Print the signs")).0;
    changes_each(&mut w, &lone, "a thread with no role, on another project's item", &mut fresh, &stalls, &SIBLINGS, false);

    // Its own project's items are its own.
    let mut fresh = |w: &mut World| w.file(w.member(), item_under(&stalls, "Plan the stalls")).0;
    changes_each(&mut w, &lone, "a thread with no role, on its own project's item", &mut fresh, &stalls, &SIBLINGS, true);
    let mine = fresh(&mut w);
    w.ok(World::agent(&lone), claim(&mine, None));
    let mut file = item_under(&stalls, "Book the stalls");
    file.claim = Some(NewClaim { thread: None, lease: HOUR });
    let (filed, _) = w.file(World::agent(&lone), file);
    assert_eq!(w.item(&filed).claim.map(|c| c.thread), Some(lone.clone()));
    let _ = std::fs::remove_dir_all(&dir);
}

/// A claim a thread took in its own project, and kept as it pushed the item
/// into another (`item.move` keeps the claim), is still its work: it and
/// its helper go on changing the item. The claim is never renewed there,
/// so it runs to its lease and no further; and a thread of its project that
/// neither holds the claim nor helps the one that does changes nothing.
#[test]
fn a_claim_pushed_into_another_project_is_worked_but_never_renewed() {
    let Two { mut w, launch, autumn, stranger, .. } = two();
    let stalls = w.outcome(&autumn, "Stalls");
    let mut create = new_thread(None, "Look it up");
    create.parent = Some(ThreadParent { thread: stranger.clone(), parent_as: ParentAs::Helper });
    let aide: ThreadId = made(&w.ok(World::agent(&stranger), Command::ThreadCreate(create)));
    assert_eq!(w.store.find::<Thread>(aide.as_str()).unwrap().unwrap().project.as_ref(), Some(&autumn), "the premise: a helper in its parent's project");
    let role = w.store.find::<Thread>(stranger.as_str()).unwrap().unwrap().role.unwrap();
    let neighbour = w.thread_in(&autumn, &role, "Tickets");
    let mut fresh = |w: &mut World| {
        let id = w.file(w.member(), item_under(&stalls, "Plan the stalls")).0;
        w.ok(World::agent(&stranger), claim(&id, None));
        w.ok(World::agent(&stranger), command("item.move", json!({ "item": id, "project": launch })));
        let row = w.item(&id);
        assert_eq!((row.project.as_ref(), row.claim.map(|c| c.thread)), (Some(&launch), Some(stranger.clone())), "the premise: its claim, in another project");
        id
    };
    let pushed = fresh(&mut w);
    match w.refused(World::agent(&stranger), Command::ItemRenew(ItemClaim { item: pushed.clone(), thread: None, lease: HOUR })) {
        Rejected::RoleMayNot { reason, .. } => assert!(reason.contains("works in its own project only"), "{reason}"),
        other => panic!("refused as {other:?}, not by its role"),
    }
    changes_each(&mut w, &stranger, "the claim's holder", &mut fresh, &stalls, &SIBLINGS, true);
    changes_each(&mut w, &aide, "a helper of the claim's holder", &mut fresh, &stalls, &SIBLINGS, true);
    changes_each(&mut w, &neighbour, "a thread of its project that holds no claim", &mut fresh, &stalls, &P2_SIBLINGS, false);
}

/// An item a thread owes is its own, wherever the thread is moved since.
#[test]
fn a_thread_moved_to_another_project_still_works_what_it_owes() {
    let Two { mut w, launch, autumn, stranger, .. } = two();
    let signs = w.outcome(&launch, "Signage");
    let own_outcome = w.outcome(&autumn, "Own");
    let mut owed: Vec<ItemId> = (0..SIBLINGS.len() + 1)
        .map(|n| {
            let mut own = item_under(&own_outcome, &format!("Stall plan {n}"));
            own.outcome = None;
            own.thread = Some(stranger.clone());
            w.file(w.member(), own).0
        })
        .collect();
    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: stranger.clone(), project: Some(launch.clone()) }));
    assert_eq!(w.store.find::<Thread>(stranger.as_str()).unwrap().unwrap().project.as_ref(), Some(&launch), "the premise: moved");
    for id in &owed {
        let row = w.item(id);
        assert_eq!((row.project.as_ref(), row.thread.as_ref()), (Some(&autumn), Some(&stranger)), "the premise: it owes an item of another project");
    }
    let first = owed.pop().unwrap();
    w.ok(World::agent(&stranger), claim(&first, None));
    let mut fresh = |_: &mut World| owed.pop().expect("an owed item for each");
    changes_each(&mut w, &stranger, "the thread that owes it", &mut fresh, &signs, &SIBLINGS, true);
}

#[test]
fn a_thread_still_claims_and_closes_its_own_projects_items() {
    let Two { mut w, launch, autumn, stranger, item, .. } = two();
    // The same workspace role, in the item's own project.
    let helper = w.store.find::<Thread>(stranger.as_str()).unwrap().unwrap().role.unwrap();
    let local = w.thread_in(&launch, &helper, "Press");
    w.ok(World::agent(&local), command("item.rank", json!({ "item": item, "rank": "000100" })));
    w.ok(World::agent(&local), claim(&item, None));
    w.ok(World::agent(&local), close_by_hand(&item));
    assert_eq!(w.item(&item).state, ItemState::Closed);

    // The project's own workhorse, and an item the stranger owes itself.
    let worker = w.thread(Some(&launch), "The press kit");
    let kit = w.outcome(&launch, "More");
    let next = w.file(w.member(), item_under(&kit, "Proofread")).0;
    w.claim(&worker, &next, HOUR).unwrap();
    w.ok(World::agent(&worker), close_by_hand(&next));
    assert_eq!(w.item(&next).state, ItemState::Closed);

    let own_outcome = w.outcome(&autumn, "Own");
    let mut own = item_under(&own_outcome, "Stall plan");
    own.outcome = None;
    own.thread = Some(stranger.clone());
    let mine = w.file(w.member(), own).0;
    w.ok(World::agent(&stranger), command("item.rank", json!({ "item": mine, "rank": "000200" })));
    w.ok(World::agent(&stranger), claim(&mine, None));
    w.ok(World::agent(&stranger), close_by_hand(&mine));
    assert_eq!(w.item(&mine).state, ItemState::Closed);
}

#[test]
fn home_still_claims_an_open_projects_item() {
    let Two { mut w, item, .. } = two();
    let home = w.thread(None, "Setting up");
    w.ok(World::agent(&home), claim(&item, None));
    assert_eq!(w.item(&item).claim.map(|c| c.thread), Some(home.clone()));
    w.ok(World::agent(&home), close_by_hand(&item));
    assert_eq!(w.item(&item).state, ItemState::Closed);
}

fn seal(w: &mut World, project: &ProjectId) {
    let vault: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Clients".into(), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: project.clone(), compartment: Some(vault) }));
}

/// The refusal reads as no item, naming the id given, word for word as for
/// a ghost id.
fn reads_as_missing(kept: &Rejected, kept_id: &str, missing: &Rejected, what: &str) {
    for (refused, id) in [(kept, kept_id), (missing, GHOST_ITEM)] {
        match refused {
            Rejected::NotFound { row } => {
                assert_eq!(row.kind, RowKind::Item, "{what}: {refused:?}");
                assert_eq!(row.id, id, "{what}");
            }
            other => panic!("{what}: refused as {other:?}, not as no item"),
        }
    }
    assert_eq!(
        format!("{kept} | {kept:?}").replace(kept_id, "<id>"),
        format!("{missing} | {missing:?}").replace(GHOST_ITEM, "<id>"),
        "{what}: a sealed item and a missing one read apart"
    );
}

#[test]
fn home_never_claims_or_closes_a_sealed_compartments_item() {
    let mut w = World::new();
    let client = w.project("Client A");
    seal(&mut w, &client);
    let vault = w.outcome(&client, "Contracts");
    let mut file = item_under(&vault, "Clause 9");
    file.holder = Some(Holder::Agent { role: None });
    let secret = w.file(w.member(), file).0;
    let home = w.thread(None, "Setting up");
    let gone: ItemId = GHOST_ITEM.parse().unwrap();
    let before = snapshot(&w, &secret);
    for (what, kept, missing) in [
        ("item.claim", claim(&secret, None), claim(&gone, None)),
        ("item.claim, naming itself", claim(&secret, Some(&home)), claim(&gone, Some(&home))),
        ("item.close", close_by_hand(&secret), close_by_hand(&gone)),
    ] {
        let refused = w.refused(World::agent(&home), kept);
        let ghost = w.refused(World::agent(&home), missing);
        reads_as_missing(&refused, secret.as_str(), &ghost, what);
    }
    assert_eq!(snapshot(&w, &secret), before, "the sealed item is as it was");
}

#[test]
fn a_member_never_puts_a_thread_on_an_item_it_may_not_see() {
    let mut w = World::new();
    let client = w.project("Client A");
    seal(&mut w, &client);
    let launch = w.project("Spring launch");
    let vault = w.outcome(&client, "Contracts");
    let secret = w.file(w.member(), item_under(&vault, "Clause 9")).0;
    let shelf = w.outcome(&launch, "Print");
    let open = w.file(w.member(), item_under(&shelf, "Print quotes")).0;
    let home = w.thread(None, "Setting up");
    let sealed = w.thread(Some(&client), "Clause 10");

    // Home on the sealed item, the sealed thread on the open one.
    for (what, item, thread) in [("home on a sealed item", &secret, &home), ("a sealed thread on an open item", &open, &sealed)] {
        let before = snapshot(&w, item);
        let refused = w.refused(w.member(), claim(item, Some(thread)));
        assert!(matches!(refused, Rejected::NotAllowed { .. }), "{what}: {refused:?}");
        assert_eq!(snapshot(&w, item), before, "{what}: the item is as it was");
    }
    // Each still takes an item it sees, named by the member.
    w.ok(w.member(), claim(&open, Some(&home)));
    w.ok(w.member(), claim(&secret, Some(&sealed)));
}

// ------------------------------------------------- item.close on its proof

fn close_with(item: &ItemId, proof: ProofOf) -> Command {
    Command::ItemClose(ItemClose { retention_sources: Default::default(), item: item.clone(), proof, version: None, epoch: None, result: None, tags: Vec::new() })
}

const CHECK: &str = "ci-launch-build";
const EVENT: &str = "deploy.launch-done";

fn check_proof() -> ProofOf {
    ProofOf::Check { name: CHECK.into(), thing: None }
}

fn event_proof(name: &str) -> ProofOf {
    ProofOf::Event { name: name.into(), thing: None }
}

fn done() -> ProofOf {
    ProofOf::Manual { note: "Done".into() }
}

/// An ask `thread` raises for the `outside` gate, which the member answers,
/// answered: an item filed after on it stays open until a proof naming it
/// closes it.
fn answered_ask(w: &mut World, thread: &ThreadId) -> AskId {
    let raise: AskRaise = serde_json::from_value(json!({
        "thread": thread,
        "gate": "outside",
        "title": "Which venue for the launch?",
        "context": "The launch needs a venue booked this week; the answer decides where the stalls go.",
        "parts": [{ "id": "p1", "kind": "text", "question": "Which venue?" }],
    }))
    .expect("an ask");
    let ask: AskId = made(&w.ok(World::agent(thread), Command::AskRaise(raise)));
    w.ok(
        w.member(),
        Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), ask: ask.clone(), part: "p1".into(), value: AnswerValue::Text { text: "The east hall.".into() }, through: "the app".into(), note: String::new(), expect_rev: None }),
    );
    assert_eq!(w.ask(&ask).state, AskState::Answered, "the premise: the ask is answered");
    ask
}

/// One item closing on each proof the record checks, filed by the member
/// from `file` (under an outcome or owed by a thread): on a check, on an
/// event and on `ask`'s answer; with the proof that closes each.
fn closing_on_each(w: &mut World, file: &dyn Fn(&str) -> ItemFile, ask: &AskId) -> Vec<(&'static str, ItemId, ProofOf)> {
    let mut each = Vec::new();
    for (what, closes_on, proof) in [
        ("check", ClosesOn::Check { name: CHECK.into(), version: None }, check_proof()),
        ("event", ClosesOn::Event { pattern: EVENT.into() }, event_proof(EVENT)),
        ("answer", ClosesOn::Answer { ask: Some(ask.clone()) }, ProofOf::Answer { ask: ask.clone() }),
    ] {
        let mut f = file(&format!("Close on its {what}"));
        f.closes_on = closes_on;
        let id = w.file(w.member(), f).0;
        assert_eq!(w.item(&id).state, ItemState::Open, "the premise: {what} item open");
        each.push((what, id, proof));
    }
    each
}

/// `by` may not close any of `items`, on its proof nor on a proof of
/// another kind: each refused as another project's, before anything of how
/// it closes is said, and each item left as it was.
fn never_closes(w: &mut World, by: &ThreadId, who: &str, items: &[(&'static str, ItemId, ProofOf)], ask: &AskId) {
    for (what, item, proof) in items {
        let before = snapshot(w, item);
        let mut probes = vec![("its proof", proof.clone()), ("a manual proof", done())];
        for other in [check_proof(), event_proof(EVENT), ProofOf::Answer { ask: ask.clone() }] {
            if std::mem::discriminant(&other) != std::mem::discriminant(proof) {
                probes.push(("a proof of another kind", other));
            }
        }
        for (how, sent) in probes {
            let refused = w.refused(World::agent(by), close_with(item, sent));
            not_allowed(&refused, &format!("{who}: {what} item, {how}"));
            let said = format!("{refused} | {refused:?}");
            for secret in [CHECK, EVENT, ask.as_str()] {
                assert!(!said.contains(secret), "{who}: {what} item, {how}: the refusal says how it closes: {said}");
            }
            assert_eq!(snapshot(w, item), before, "{who}: {what} item, {how}: the item is as it was");
        }
    }
    assert_eq!(w.ask(ask).proved, Vec::<ItemId>::new(), "{who}: the ask proved nothing");
}

/// Another project's thread (one in a workspace role, its workhorse, its
/// Hive) closes no item of an open project, nor one in no project, on a
/// check, an event or an answered ask, and learns nothing of how it
/// closes by sending a proof of the wrong kind.
#[test]
fn another_projects_thread_never_closes_an_item_on_its_proof() {
    let Two { mut w, launch, autumn, stranger, .. } = two();
    let asker = w.thread(Some(&launch), "Venue");
    let ask = answered_ask(&mut w, &asker);
    let kit = w.outcome(&launch, "Press kit");
    let theirs = closing_on_each(&mut w, &|title| item_under(&kit, title), &ask);

    // Items in no project: owed by a thread at Home, on its own ask.
    let home = w.thread(None, "Setting up");
    let home_ask = answered_ask(&mut w, &home);
    let owed_by_home = |title: &str| {
        let mut f = item_under(&kit, title);
        f.outcome = None;
        f.thread = Some(home.clone());
        f
    };
    let nobodys = closing_on_each(&mut w, &owed_by_home, &home_ask);
    for (_, item, _) in &nobodys {
        assert_eq!(w.item(item).project, None, "the premise: an item in no project");
    }

    let workhorse = w.thread(Some(&autumn), "Stalls work");
    let hive = w.hive(&autumn);
    for (who, by) in [("a workspace-role thread", &stranger), ("its workhorse", &workhorse), ("its Hive", &hive)] {
        never_closes(&mut w, by, &format!("{who}, on an open project's item"), &theirs, &ask);
        never_closes(&mut w, by, &format!("{who}, on an item in no project"), &nobodys, &home_ask);
    }

    // The control: another thread at Home, held to no project, closes each
    // item in no project on its proof.
    let errands = w.thread(None, "Errands");
    for (what, item, proof) in &nobodys {
        w.ok(World::agent(&errands), close_with(item, proof.clone()));
        assert_eq!(w.item(item).state, ItemState::Closed, "a thread at Home closes the {what} item in no project");
    }
}

/// A thread with no role in a project is held on `item.close` as one in a
/// role is.
#[test]
fn a_project_thread_with_no_role_never_closes_another_projects_item_on_its_proof() {
    let dir = std::env::temp_dir().join(format!("pill-own-project-close-no-role-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let mut w = World::with(pill_record::SqliteStore::open(&path).unwrap());
    let launch = w.project("Spring launch");
    let autumn = w.project("Autumn fair");
    let lone = w.discussion(&autumn, "Unnamed");
    rusqlite::Connection::open(&path)
        .unwrap()
        .execute("UPDATE r_thread SET role = NULL, body = json_remove(body, '$.role') WHERE id = ?1", [lone.as_str()])
        .unwrap();
    let row = w.store.find::<Thread>(lone.as_str()).unwrap().unwrap();
    assert_eq!((row.project.as_ref(), row.role.as_ref()), (Some(&autumn), None), "the premise: a project thread with no role");
    let asker = w.thread(Some(&launch), "Venue");
    let ask = answered_ask(&mut w, &asker);
    let kit = w.outcome(&launch, "Press kit");
    let theirs = closing_on_each(&mut w, &|title| item_under(&kit, title), &ask);
    never_closes(&mut w, &lone, "a thread with no role", &theirs, &ask);
    let _ = std::fs::remove_dir_all(&dir);
}

/// The positive controls: who still closes an item on its proof.
#[test]
fn an_item_still_closes_on_its_proof_for_whoever_may_close_it() {
    let Two { mut w, launch, autumn, stranger, .. } = two();
    let asker = w.thread(Some(&launch), "Venue");
    let kit = w.outcome(&launch, "Press kit");

    // Its own project's threads, on an unclaimed item: a workspace-role
    // thread, the workhorse and the Hive.
    let role = w.store.find::<Thread>(stranger.as_str()).unwrap().unwrap().role.unwrap();
    let local = w.thread_in(&launch, &role, "Press");
    let worker = w.thread(Some(&launch), "The press kit");
    let hive = w.hive(&launch);
    let home = w.thread(None, "Setting up");
    let outside = Actor::Outside { name: "ci".into() };
    let closers: Vec<(&str, Actor)> = vec![
        ("a workspace-role thread of the project", World::agent(&local)),
        ("the project's workhorse", World::agent(&worker)),
        ("the project's Hive", World::agent(&hive)),
        ("a thread at Home", World::agent(&home)),
        ("the member", w.member()),
        ("the hub", Actor::Hub),
        ("an outside caller", outside.clone()),
    ];
    for (who, by) in closers {
        let ask = answered_ask(&mut w, &asker);
        for (what, item, proof) in closing_on_each(&mut w, &|title| item_under(&kit, title), &ask) {
            w.ok(by.clone(), close_with(&item, proof));
            assert_eq!(w.item(&item).state, ItemState::Closed, "{who}: {what} item closed");
        }
        assert_eq!(w.ask(&ask).proved.len(), 1, "{who}: the ask proved its item");
    }

    // An outside caller still never closes by hand.
    let by_hand = w.file(w.member(), item_under(&kit, "Write the release text")).0;
    let refused = w.refused(outside, close_with(&by_hand, done()));
    assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
    assert_eq!(w.item(&by_hand).state, ItemState::Open);

    // A thread moved to another project still closes, on its proof, what
    // it owes.
    let own = w.outcome(&autumn, "Own");
    let owed: Vec<(ClosesOn, ProofOf)> = vec![
        (ClosesOn::Check { name: CHECK.into(), version: None }, check_proof()),
        (ClosesOn::Event { pattern: EVENT.into() }, event_proof(EVENT)),
    ];
    let owed: Vec<(ItemId, ProofOf)> = owed
        .into_iter()
        .map(|(closes_on, proof)| {
            let mut f = item_under(&own, "Stall plan");
            f.outcome = None;
            f.thread = Some(stranger.clone());
            f.closes_on = closes_on;
            (w.file(w.member(), f).0, proof)
        })
        .collect();
    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: stranger.clone(), project: Some(launch.clone()) }));
    for (item, proof) in owed {
        assert_eq!(w.item(&item).project.as_ref(), Some(&autumn), "the premise: owed, in another project");
        w.ok(World::agent(&stranger), close_with(&item, proof));
        assert_eq!(w.item(&item).state, ItemState::Closed, "the thread that owes it");
    }
}

/// A claim kept into another project: its holder and a helper of the
/// holder close the item on its proof; a thread of its old project that
/// neither holds the claim nor helps the one that does is refused.
#[test]
fn a_claim_pushed_into_another_project_still_closes_on_its_proof() {
    let Two { mut w, launch, autumn, stranger, .. } = two();
    let stalls = w.outcome(&autumn, "Stalls");
    let mut create = new_thread(None, "Look it up");
    create.parent = Some(ThreadParent { thread: stranger.clone(), parent_as: ParentAs::Helper });
    let aide: ThreadId = made(&w.ok(World::agent(&stranger), Command::ThreadCreate(create)));
    let role = w.store.find::<Thread>(stranger.as_str()).unwrap().unwrap().role.unwrap();
    let neighbour = w.thread_in(&autumn, &role, "Tickets");
    let pushed = |w: &mut World, closes_on: ClosesOn| {
        let mut f = item_under(&stalls, "Plan the stalls");
        f.closes_on = closes_on;
        let id = w.file(w.member(), f).0;
        w.ok(World::agent(&stranger), claim(&id, None));
        w.ok(World::agent(&stranger), command("item.move", json!({ "item": id, "project": launch })));
        let row = w.item(&id);
        assert_eq!((row.project.as_ref(), row.claim.map(|c| c.thread)), (Some(&launch), Some(stranger.clone())), "the premise: its claim, in another project");
        id
    };
    for (closes_on, proof) in [
        (ClosesOn::Check { name: CHECK.into(), version: None }, check_proof()),
        (ClosesOn::Event { pattern: EVENT.into() }, event_proof(EVENT)),
    ] {
        let id = pushed(&mut w, closes_on.clone());
        let before = snapshot(&w, &id);
        let refused = w.refused(World::agent(&neighbour), close_with(&id, proof.clone()));
        // `fence` answers first: another thread holds the claim.
        assert!(matches!(refused, Rejected::Conflict { .. }), "a thread holding no claim: {refused:?}");
        assert!(refused.to_string().contains("stale run"), "{refused}");
        assert_eq!(snapshot(&w, &id), before, "the item is as it was");
        for by in [&stranger, &aide] {
            let id = pushed(&mut w, closes_on.clone());
            w.ok(World::agent(by), close_with(&id, proof.clone()));
            assert_eq!(w.item(&id).state, ItemState::Closed);
        }
    }
}

/// A raise of a one-part ask by `thread`, left unanswered.
fn venue_ask(w: &mut World, thread: &ThreadId) -> AskId {
    let raise: AskRaise = serde_json::from_value(json!({
        "thread": thread,
        "title": "Which venue for the launch?",
        "context": "The launch needs a venue booked this week; the answer decides where the stalls go.",
        "parts": [{ "id": "p1", "kind": "text", "question": "Which venue?" }],
    }))
    .unwrap();
    made(&w.ok(World::agent(thread), Command::AskRaise(raise)))
}

/// `item.file` refuses an item that would close on an event only the hub
/// fires, from the member or a thread alike, and points to `answer`: such
/// an item could never close. No item and no wake is made.
#[test]
fn an_item_never_closes_on_an_event_only_the_hub_fires() {
    let Two { mut w, launch, .. } = two();
    let kit = w.outcome(&launch, "Press kit");
    let worker = w.thread(Some(&launch), "The press kit");
    let ask = venue_ask(&mut w, &worker);
    let named = format!("ask.answered:{ask}");
    let counts = |w: &World| (w.store.all::<Item>().unwrap().len(), w.store.all::<Wake>().unwrap().len());
    for (who, by) in [("the member", w.member()), ("the project's thread", World::agent(&worker))] {
        for pattern in ["ask.answered", named.as_str(), "ask.answered:"] {
            let before = counts(&w);
            let mut f = item_under(&kit, "Book the venue");
            f.closes_on = ClosesOn::Event { pattern: pattern.into() };
            let refused = w.refused(by.clone(), Command::ItemFile(f));
            assert!(matches!(refused, Rejected::Invalid { .. }), "{who}, `{pattern}`: {refused:?}");
            let said = refused.to_string();
            assert!(said.contains("only the hub fires"), "{who}, `{pattern}`: {said}");
            assert!(said.contains(r#"closes_on: {"kind": "answer"}"#), "{who}, `{pattern}`: points to `answer`: {said}");
            assert_eq!(counts(&w), before, "{who}, `{pattern}`: no item and no wake was made");
        }
    }
    // Control: the ask's answer, named, and an ordinary event are filed.
    let mut f = item_under(&kit, "Book the venue");
    f.closes_on = ClosesOn::Answer { ask: Some(ask.clone()) };
    w.file(w.member(), f);
    let mut f = item_under(&kit, "Ship it");
    f.closes_on = ClosesOn::Event { pattern: EVENT.into() };
    w.file(World::agent(&worker), f);
}

/// An item filed before `item.file` refused one closing on `pattern`: filed
/// on another event, then written as such a record kept it (its
/// `closes_on` and its own wake on `pattern`).
fn legacy_event_item(w: &mut World, path: &std::path::Path, outcome: &OutcomeId, pattern: &str) -> ItemId {
    let mut f = item_under(outcome, "Book the venue");
    f.closes_on = ClosesOn::Event { pattern: "venue.booked".into() };
    let item = w.file(w.member(), f).0;
    let raw = rusqlite::Connection::open(path).unwrap();
    raw.execute("UPDATE r_item SET body = json_set(body, '$.closes_on.pattern', ?1) WHERE id = ?2", [pattern, item.as_str()]).unwrap();
    let wakes = raw
        .execute(
            "UPDATE r_wake SET event = ?1, body = json_set(body, '$.event', ?1) WHERE target_id = ?2 AND event = 'venue.booked'",
            [pattern, item.as_str()],
        )
        .unwrap();
    assert_eq!(wakes, 1, "the item's own wake on its event");
    assert_eq!(w.item(&item).closes_on, ClosesOn::Event { pattern: pattern.into() }, "the premise: a row from before");
    item
}

/// An event only the hub fires is never proof on `item.close`, for any
/// caller that may close the item, the hub included: not on an item that
/// closes on an ordinary event, nor on one a record from before filed to
/// close on `ask.answered`, `ask.answered:<ask>` or an empty `ask.answered:`
/// (its ask unanswered). Each is left open, and nothing says the ask was
/// answered. The item's own event still closes it.
#[test]
fn an_event_only_the_hub_fires_never_closes_an_item() {
    let dir = std::env::temp_dir().join(format!("pill-own-project-reserved-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let Two { mut w, launch, .. } = two_with(World::with(pill_record::SqliteStore::open(&path).unwrap()));
    let kit = w.outcome(&launch, "Press kit");
    let worker = w.thread(Some(&launch), "The press kit");
    let ask = venue_ask(&mut w, &worker);
    let named = format!("ask.answered:{ask}");
    let home = w.thread(None, "Setting up");
    let callers: Vec<(&str, Actor)> = vec![
        ("the project's thread", World::agent(&worker)),
        ("a thread at Home", World::agent(&home)),
        ("the member", w.member()),
        ("the hub", Actor::Hub),
        ("an outside caller", Actor::Outside { name: "ci".into() }),
    ];
    let mut items = Vec::new();
    // (a) An ordinary event item.
    let mut f = item_under(&kit, "Ship it");
    f.closes_on = ClosesOn::Event { pattern: EVENT.into() };
    items.push((EVENT.to_owned(), w.file(w.member(), f).0));
    // (b) Rows from before, closing on the reserved names.
    for pattern in [named.as_str(), "ask.answered", "ask.answered:"] {
        items.push((pattern.to_owned(), legacy_event_item(&mut w, &path, &kit, pattern)));
    }
    for (pattern, item) in &items {
        for (who, by) in &callers {
            for name in [named.as_str(), "ask.answered", "ask.answered:"] {
                let before = snapshot(&w, item);
                let refused = w.refused(by.clone(), close_with(item, event_proof(name)));
                assert!(matches!(refused, Rejected::Invalid { .. }), "{who}, `{name}` on `{pattern}`: {refused:?}");
                assert!(refused.to_string().contains("only the hub fires"), "{who}: {refused}");
                assert_eq!(snapshot(&w, item), before, "{who}, `{name}` on `{pattern}`: the item is as it was");
            }
        }
    }
    assert_eq!(w.ask(&ask).state, AskState::Open, "the ask is still unanswered");
    // Control: the ordinary item's own event, sent by its project's thread.
    let (_, ordinary) = &items[0];
    w.ok(World::agent(&worker), close_with(ordinary, event_proof(EVENT)));
    assert_eq!(w.item(ordinary).state, ItemState::Closed);
    let _ = std::fs::remove_dir_all(&dir);
}
