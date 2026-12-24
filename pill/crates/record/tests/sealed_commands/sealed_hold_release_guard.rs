//! `hold.release` never lets a thread release, or tell apart, a hold kept
//! from it (`#7648 L2`, `itm_01M9JXZ0TRDE6KVHN0CPKHFY3Y`).
//!
//! A thread releases a hold only when it sees every item the hold parks,
//! parked or released (its open and its resolved waits alike), and the
//! item that releases it. A hold parking nothing and released by no item is
//! the workspace's, open work's alone; one released by an item that is
//! gone is no thread's. Any other hold reads, word for word, as a hold that
//! is not there: whether it is active, already released, released by a
//! member's go or by another project's thread, and nothing changes. The
//! thread that set a hold has no shortcut: once what it parks is moved
//! behind a wall, or the thread straddles one, the hold is kept from it.
//!
//! Waiting on a hold (`wait.add`, `item.wait`, `item.file`'s `waits_on`)
//! is held to the same rule (`itm_01M9ND0CDZBMA4PXAF1CQCMB89`): a hold
//! parking work on both sides of a wall is kept from both, active or
//! released, so no `Done` or "the hold has been released" tells it is
//! there, and no side attaches work to a hold the other cannot release.
//!
//! What a thread sees, it still releases as before: its own project's
//! holds, its own compartment's, the workspace's, its own; another open
//! project's is still not allowed, a member's go still a member's, and one
//! released still skipped. The member releases every hold.
//!
//! `hold.set` already reads an item it names kept from the caller as no
//! item (`items_and_placement_seen`): held here too.
//!
//! Run with `cargo test -p pill-record --test sealed_commands sealed_hold_release_guard::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use serde_json::{json, Value};

const GHOST_HOLD: &str = "hld_01JD0000000000000000000000";
const GHOST_ITEM: &str = "itm_01JD0000000000000000000000";

const SENDBLUE: &str = "dev.pill.sendblue";
const OWNER_PHONE: &str = "+15550100";

fn command(name: &str, args: Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"))
}

/// Two refusals read the same, word for word (`Display`, `Debug` and JSON),
/// once each names the id it was given.
fn alike(kept: &Rejected, kept_id: &str, missing: &Rejected, missing_id: &str, what: &str) {
    assert_eq!(
        format!("{kept} | {kept:?} | {}", serde_json::to_string(kept).unwrap()).replace(kept_id, "<id>"),
        format!("{missing} | {missing:?} | {}", serde_json::to_string(missing).unwrap()).replace(missing_id, "<id>"),
        "{what}: what the caller may not see and what is not there read apart"
    );
}

/// Refused as a row of `kind` that is not there, word for word as `missing`.
fn hidden_as(kind: RowKind, kept: &Rejected, kept_id: &str, missing: &Rejected, missing_id: &str, what: &str) {
    let (Rejected::NotFound { row: kept_row }, Rejected::NotFound { row: missing_row }) = (kept, missing) else {
        panic!("{what}: refused as {kept:?} and {missing:?}, not both as nothing");
    };
    assert_eq!((kept_row.kind, kept_row.id.as_str()), (kind, kept_id), "{what}: {kept:?}");
    assert_eq!((missing_row.kind, missing_row.id.as_str()), (kind, missing_id), "{what}: {missing:?}");
    alike(kept, kept_id, missing, missing_id, what);
}

fn release(hold: &HoldId) -> Command {
    Command::HoldRelease(OnHold { hold: hold.clone() })
}

fn ghost_hold() -> HoldId {
    GHOST_HOLD.parse().expect("a well-formed id")
}

fn time() -> Value {
    json!({ "kind": "time", "at": START + DAY })
}

fn go() -> Value {
    json!({ "kind": "go" })
}

fn go_by(member: &MemberId) -> Value {
    json!({ "kind": "go", "member": member })
}

fn by_item(item: &ItemId) -> Value {
    json!({ "kind": "item", "item": item })
}

/// A hold `by` sets, released by `releases`, parking `items`.
fn hold(w: &mut World, by: Actor, releases: Value, items: &[&ItemId]) -> HoldId {
    made(&w.ok(by, command("hold.set", json!({ "reason": "Waiting on the auditor", "releases": releases, "items": items }))))
}

fn hold_row(w: &World, hold: &HoldId) -> Hold {
    w.store.find::<Hold>(hold.as_str()).unwrap().expect("the hold is there")
}

fn state(w: &World, hold: &HoldId) -> HoldState {
    hold_row(w, hold).state
}

/// What a refused release must leave as it was: the hold and every item
/// that waits or waited on it (their waits open or resolved as they were).
fn snapshot(w: &World, hold: &HoldId) -> (Hold, Vec<Item>) {
    let row = hold_row(w, hold);
    let mut items: Vec<Item> = w
        .store
        .all::<Item>()
        .unwrap()
        .into_iter()
        .filter(|item| item.waits_on.iter().any(|wait| matches!(&wait.on, WaitOn::Hold { hold: h } if h == hold)))
        .collect();
    // The item that releases it, unless it is gone.
    if let Releases::Item { item } = &row.releases {
        items.extend(w.store.find::<Item>(item.as_str()).unwrap());
    }
    (row, items)
}

/// `by` releasing `hold` is refused word for word as releasing a hold that
/// is not there, and nothing changes: the hold, and every item it parks.
fn kept(w: &mut World, by: &ThreadId, hold: &HoldId, what: &str) {
    let before = snapshot(w, hold);
    let refused = w.refused(World::agent(by), release(hold));
    let ghost = w.refused(World::agent(by), release(&ghost_hold()));
    hidden_as(RowKind::Hold, &refused, hold.as_str(), &ghost, GHOST_HOLD, what);
    assert_eq!(snapshot(w, hold), before, "{what}: a refused release changed the hold or what it parks");
}

/// `by` releases `hold`: it is released, and every item it parked goes on.
fn released_by(w: &mut World, by: Actor, hold: &HoldId, what: &str) {
    let applied = match w.send(by, release(hold)) {
        Ok(applied) => applied,
        Err(refused) => panic!("{what}: refused: {refused} ({refused:?})"),
    };
    assert_eq!(applied.output, Output::Done, "{what}");
    assert_eq!(state(w, hold), HoldState::Released, "{what}");
    assert_eq!(events_of(&applied.events, EventKind::HoldReleased).len(), 1, "{what}");
    let on = WaitOn::Hold { hold: hold.clone() };
    for item in w.store.all::<Item>().unwrap() {
        assert!(!item.open_waits().any(|wait| wait.on == on), "{what}: {} still waits on the released hold", item.id);
    }
}

fn wait_on_hold(item: &ItemId, hold: &HoldId) -> Command {
    command("wait.add", json!({ "waiter": { "kind": "item", "item": item }, "on": { "kind": "hold", "hold": hold } }))
}

fn item_wait_on_hold(item: &ItemId, hold: &HoldId) -> Command {
    command("item.wait", json!({ "item": item, "on": [{ "on": { "kind": "hold", "hold": hold } }] }))
}

/// `by` waiting `item` on `hold`, by `wait.add` and by `item.wait`, is
/// refused word for word as waiting it on a hold that is not there, and
/// nothing changes: the hold, every item it holds, and `item`.
fn wait_kept(w: &mut World, by: &ThreadId, hold: &HoldId, item: &ItemId, what: &str) {
    let before = (snapshot(w, hold), w.item(item));
    for (how, kept_cmd, ghost_cmd) in [
        ("wait.add", wait_on_hold(item, hold), wait_on_hold(item, &ghost_hold())),
        ("item.wait", item_wait_on_hold(item, hold), item_wait_on_hold(item, &ghost_hold())),
    ] {
        let refused = w.refused(World::agent(by), kept_cmd);
        let ghost = w.refused(World::agent(by), ghost_cmd);
        hidden_as(RowKind::Hold, &refused, hold.as_str(), &ghost, GHOST_HOLD, &format!("{what} ({how})"));
        assert_eq!((snapshot(w, hold), w.item(item)), before, "{what} ({how}): a refused wait changed the hold or an item");
    }
}

/// `by` waits `item` on `hold` (`wait.add`): it does, and the hold holds it.
fn waits_on(w: &mut World, by: &ThreadId, hold: &HoldId, item: &ItemId, what: &str) {
    let applied = match w.send(World::agent(by), wait_on_hold(item, hold)) {
        Ok(applied) => applied,
        Err(refused) => panic!("{what}: refused: {refused} ({refused:?})"),
    };
    assert_eq!(applied.output, Output::Done, "{what}");
    let on = WaitOn::Hold { hold: hold.clone() };
    assert!(w.item(item).open_waits().any(|wait| wait.on == on), "{what}: the item does not wait on the hold");
}

/// A sealed compartment holding `projects`.
fn seal(w: &mut World, projects: &[&ProjectId], name: &str) {
    let compartment: CompartmentId =
        made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: name.into(), sealed: true })));
    for project in projects {
        w.ok(
            w.member(),
            Command::ProjectSetCompartment(ProjectSetCompartment { project: (*project).clone(), compartment: Some(compartment.clone()) }),
        );
    }
}

/// A helper of `root`, started by the member, in `project` or outside any.
fn helper_of(w: &mut World, root: &ThreadId, project: Option<&ProjectId>, title: &str) -> ThreadId {
    let mut create = new_thread(project, title);
    create.parent = Some(ThreadParent { thread: root.clone(), parent_as: ParentAs::Helper });
    made(&w.ok(w.member(), Command::ThreadCreate(create)))
}

/// An item the member files in `project`.
fn filed(w: &mut World, project: &ProjectId, title: &str) -> ItemId {
    let file: ItemFile = serde_json::from_value(json!({ "project": project, "title": title })).unwrap();
    w.file(w.member(), file).0
}

/// An item the member files outside projects, owed by `thread`.
fn owed_by(w: &mut World, thread: &ThreadId, title: &str) -> ItemId {
    let file: ItemFile = serde_json::from_value(json!({ "title": title, "thread": thread })).unwrap();
    let item = w.file(w.member(), file).0;
    assert_eq!(w.item(&item).project, None, "the premise: {title} is outside projects");
    item
}

/// Two open projects, two sealed ones in compartments of their own, and a
/// thread of each kind the tests name.
struct Walls {
    launch: ProjectId,
    marketing: ProjectId,
    client_a: ProjectId,
    /// Open, outside any project.
    home: ThreadId,
    /// `launch`'s.
    worker: ThreadId,
    /// `client_a`'s, and its helper outside projects.
    a_worker: ThreadId,
    a_helper: ThreadId,
    /// Vault B's, and its helper outside projects.
    b_worker: ThreadId,
    b_helper: ThreadId,
}

fn walls(w: &mut World) -> Walls {
    let launch = w.project("Spring launch");
    let marketing = w.project("Marketing");
    let client_a = w.project("Client A");
    seal(w, &[&client_a], "Vault A");
    let client_b = w.project("Client B");
    seal(w, &[&client_b], "Vault B");
    let home = w.thread(None, "Setting up");
    let worker = w.thread(Some(&launch), "Print the posters");
    let a_worker = w.thread(Some(&client_a), "Close the books");
    let a_helper = helper_of(w, &a_worker, None, "Errands for Client A");
    let b_worker = w.thread(Some(&client_b), "Audit the ledger");
    let b_helper = helper_of(w, &b_worker, None, "Errands for Client B");
    Walls { launch, marketing, client_a, home, worker, a_worker, a_helper, b_worker, b_helper }
}

/// A hold of every kind on `item` (with `other`, of the same side, to
/// release one), set by the member: active and released by a time, by an
/// item, by any member's go and by a named one's; already released; and
/// active with its wait cleared (`wait.remove`), so nothing waits on it
/// any more. `fresh` is a third item of the same side, for the cleared one.
fn every_hold(w: &mut World, item: &ItemId, other: &ItemId, fresh: &ItemId) -> Vec<(&'static str, HoldId)> {
    let member = w.member();
    let owner = w.owner.clone();
    let by_time = hold(w, member.clone(), time(), &[item]);
    let by_other = hold(w, member.clone(), by_item(other), &[item]);
    let by_go = hold(w, member.clone(), go(), &[item]);
    let by_named_go = hold(w, member.clone(), go_by(&owner), &[item]);
    let done = hold(w, member.clone(), time(), &[item]);
    w.ok(member.clone(), release(&done));
    let cleared = hold(w, member.clone(), time(), &[fresh]);
    w.ok(
        member,
        command("wait.remove", json!({ "waiter": { "kind": "item", "item": fresh }, "on": { "kind": "hold", "hold": cleared } })),
    );
    assert!(w.item(fresh).open_waits().next().is_none(), "the premise: nothing waits on the cleared hold");
    assert_eq!(state(w, &cleared), HoldState::Active, "the premise: the cleared hold is still active");
    vec![
        ("active, released by a time", by_time),
        ("active, released by an item", by_other),
        ("active, released by any member's go", by_go),
        ("active, released by the owner's go", by_named_go),
        ("already released", done),
        ("active, its wait cleared", cleared),
    ]
}

// ---------------------------------------------------- 1. across a sealed wall

/// Security (#7648 L2): an open Home thread, an open project's worker, and
/// another sealed compartment's worker and helper outside projects, never
/// release a sealed compartment's hold, nor tell it from a hold that is not
/// there, whatever its kind or state. Before, an open Home thread or a
/// project-less helper passed `own_project` on every item and released it
/// early, and every other answer (`Skipped`, `MembersOnly`, `NotAllowed`)
/// told the hold there.
#[test]
fn a_sealed_compartments_hold_reads_as_missing_from_outside() {
    let mut w = World::new();
    let Walls { client_a, home, worker, b_worker, b_helper, .. } = walls(&mut w);
    let parked = filed(&mut w, &client_a, "Close the quarter");
    let other = filed(&mut w, &client_a, "File the return");
    let fresh = filed(&mut w, &client_a, "Count the stock");
    for (kind, hold) in every_hold(&mut w, &parked, &other, &fresh) {
        for (who, by) in [
            ("an open Home thread", &home),
            ("an open project's worker", &worker),
            ("Vault B's worker", &b_worker),
            ("Vault B's helper outside projects", &b_helper),
        ] {
            kept(&mut w, by, &hold, &format!("{who}, Vault A's hold {kind}"));
        }
    }
}

/// The same the other way: a sealed compartment's worker, and its helper
/// outside projects, never release an open project's hold, nor an open
/// Home thread's, nor tell one from a hold that is not there.
#[test]
fn open_holds_read_as_missing_from_a_sealed_compartment() {
    let mut w = World::new();
    let Walls { launch, home, a_worker, a_helper, .. } = walls(&mut w);
    let parked = filed(&mut w, &launch, "Order the paper");
    let other = filed(&mut w, &launch, "Book the printer");
    let fresh = filed(&mut w, &launch, "Proof the posters");
    let mut holds = every_hold(&mut w, &parked, &other, &fresh).into_iter().map(|(k, h)| (format!("the open project's hold {k}"), h)).collect::<Vec<_>>();
    let home_parked = owed_by(&mut w, &home, "Tidy the desk");
    let home_other = owed_by(&mut w, &home, "Water the plants");
    let home_fresh = owed_by(&mut w, &home, "Sort the mail");
    holds.extend(every_hold(&mut w, &home_parked, &home_other, &home_fresh).into_iter().map(|(k, h)| (format!("the open Home thread's hold {k}"), h)));
    for (kind, hold) in &holds {
        for (who, by) in [("Vault A's worker", &a_worker), ("Vault A's helper outside projects", &a_helper)] {
            kept(&mut w, by, hold, &format!("{who}, {kind}"));
        }
    }
}

// -------------------------------------------------- 2. holds across the wall

/// A member's hold parking an open item and a sealed one (released by a
/// time, or by his go) is kept from every thread: from open work, which
/// sees one item of the two, and from the sealed compartment, which sees
/// the other. Seeing one item it parks is not enough to release them all.
#[test]
fn a_hold_parking_both_sides_of_a_wall_is_kept_from_both() {
    let mut w = World::new();
    let Walls { launch, client_a, home, worker, a_worker, .. } = walls(&mut w);
    let open = filed(&mut w, &launch, "Order the paper");
    let sealed = filed(&mut w, &client_a, "Close the quarter");
    let member = w.member();
    for (kind, releases) in [("released by a time", time()), ("released by his go", go())] {
        let mixed = hold(&mut w, member.clone(), releases, &[&open, &sealed]);
        for (who, by) in [("an open Home thread", &home), ("an open project's worker", &worker), ("Vault A's worker", &a_worker)] {
            kept(&mut w, by, &mixed, &format!("{who}, a hold on both sides {kind}"));
        }
        assert_eq!(state(&w, &mixed), HoldState::Active);
    }
}

/// A member's hold parking a sealed item, released by an open one, is kept
/// from open work; one parking an open item, released by a sealed one, too,
/// while it is active and once it is released (no `Skipped` telling the
/// sealed item closed).
#[test]
fn a_hold_released_across_a_wall_is_kept_from_open_work() {
    let mut w = World::new();
    let Walls { launch, client_a, home, worker, .. } = walls(&mut w);
    let open = filed(&mut w, &launch, "Order the paper");
    let sealed = filed(&mut w, &client_a, "Close the quarter");
    let open_releasing = filed(&mut w, &launch, "Book the printer");
    let sealed_releasing = filed(&mut w, &client_a, "File the return");
    let member = w.member();

    // Each on items of its own, so neither hold waits on the other.
    let sealed_parked = hold(&mut w, member.clone(), by_item(&open_releasing), &[&sealed]);
    let open_parked = hold(&mut w, member.clone(), by_item(&sealed_releasing), &[&open]);
    for (who, by) in [("an open Home thread", &home), ("an open project's worker", &worker)] {
        kept(&mut w, by, &sealed_parked, &format!("{who}, a sealed item parked until an open one closes"));
        kept(&mut w, by, &open_parked, &format!("{who}, an open item parked until a sealed one closes"));
    }
    assert_eq!(state(&w, &sealed_parked), HoldState::Active);
    assert_eq!(state(&w, &open_parked), HoldState::Active);

    w.ok(member, release(&open_parked));
    for (who, by) in [("an open Home thread", &home), ("an open project's worker", &worker)] {
        kept(&mut w, by, &open_parked, &format!("{who}, released, an open item parked until a sealed one closes"));
    }
}

// -------------------------------------- 3. its setter, and a straddler's own

/// The thread that set a hold has no shortcut: once the item it parked is
/// moved into a sealed compartment, or a sealed item is put to wait on it,
/// the hold reads as missing to it, and stays active.
#[test]
fn the_thread_that_set_a_hold_releases_it_only_while_it_sees_what_it_parks() {
    let mut w = World::new();
    let Walls { client_a, home, .. } = walls(&mut w);

    let moved = owed_by(&mut w, &home, "Tidy the desk");
    let set = hold(&mut w, World::agent(&home), time(), &[&moved]);
    w.ok(w.member(), Command::ItemMove(ItemMove { item: moved.clone(), outcome: None, project: Some(client_a.clone()), rank: None }));
    assert_eq!(w.item(&moved).project.as_ref(), Some(&client_a), "the premise: the item is in Vault A now");
    kept(&mut w, &home, &set, "an open Home thread, its own hold on an item moved into Vault A");
    assert_eq!(state(&w, &set), HoldState::Active);

    let own = owed_by(&mut w, &home, "Water the plants");
    let joined = hold(&mut w, World::agent(&home), time(), &[&own]);
    let sealed = filed(&mut w, &client_a, "Close the quarter");
    w.ok(w.member(), command("wait.add", json!({ "waiter": { "kind": "item", "item": sealed }, "on": { "kind": "hold", "hold": joined } })));
    kept(&mut w, &home, &joined, "an open Home thread, its own hold a sealed item was put to wait on");
    assert_eq!(state(&w, &joined), HoldState::Active);
}

/// Waiting on a hold and releasing it are seen alike (`Viewer::sees_hold`,
/// itm_01M9ND0CDZBMA4PXAF1CQCMB89): once what its setter parked is moved
/// behind a wall, the setter neither waits more of its own items on the
/// hold (`wait.add`, `item.wait`) nor releases it, and each reads word for
/// word as a hold that is not there. Before, the setter's shortcut let it
/// attach open work to a hold the sealed side then held, and `Done` told
/// it the hold was still there. The member still waits on it and
/// releases it.
#[test]
fn the_setter_neither_waits_on_nor_releases_its_hold_once_what_it_parked_is_behind_a_wall() {
    let mut w = World::new();
    let Walls { client_a, home, .. } = walls(&mut w);
    let moved = owed_by(&mut w, &home, "Tidy the desk");
    let set = hold(&mut w, World::agent(&home), time(), &[&moved]);
    w.ok(w.member(), Command::ItemMove(ItemMove { item: moved.clone(), outcome: None, project: Some(client_a.clone()), rank: None }));
    assert_eq!(w.item(&moved).project.as_ref(), Some(&client_a), "the premise: the item is in Vault A now");

    let more = owed_by(&mut w, &home, "Water the plants");
    wait_kept(&mut w, &home, &set, &more, "the setter, waiting another item of its own on its hold once what it parked is in Vault A");
    kept(&mut w, &home, &set, "the setter, releasing its own hold once what it parked is in Vault A");
    assert_eq!(state(&w, &set), HoldState::Active);

    // The member still waits on it and releases it.
    let sealed = filed(&mut w, &client_a, "Close the quarter");
    let member = w.member();
    assert_eq!(w.ok(member.clone(), wait_on_hold(&sealed, &set)).output, Output::Done, "the member waits a sealed item on it");
    released_by(&mut w, member, &set, "the member, a setter's hold whose work is in Vault A");
}

/// A straddler (an open project's thread under a sealed root, a sealed
/// project's under an open one) sees no project's work, its own project's
/// included: a hold on its own project's items reads as missing to it,
/// whoever set it, and one it set itself before it came to straddle too.
#[test]
fn a_straddler_releases_no_hold_of_its_own_project() {
    let mut w = World::new();
    let Walls { launch, client_a, .. } = walls(&mut w);
    let sealed_root = w.thread(Some(&client_a), "Clause review");
    let open_root = w.thread(Some(&launch), "Print run");
    let open_under_sealed = helper_of(&mut w, &sealed_root, Some(&launch), "Spring launch, from Client A");
    let sealed_under_open = helper_of(&mut w, &open_root, Some(&client_a), "Client A, from the print run");
    let launch_item = filed(&mut w, &launch, "Order the paper");
    let client_item = filed(&mut w, &client_a, "Close the quarter");
    let member = w.member();
    for (who, straddler, item) in [
        ("an open project's thread under a sealed root", &open_under_sealed, &launch_item),
        ("a sealed project's thread under an open root", &sealed_under_open, &client_item),
    ] {
        for (kind, releases) in [("released by a time", time()), ("released by his go", go())] {
            let peer = hold(&mut w, member.clone(), releases, &[item]);
            kept(&mut w, straddler, &peer, &format!("{who}, a member's hold on its own project's item {kind}"));
            assert_eq!(state(&w, &peer), HoldState::Active);
        }
    }
    let by_peer = hold(&mut w, World::agent(&open_root), time(), &[&launch_item]);
    kept(&mut w, &open_under_sealed, &by_peer, "an open project's thread under a sealed root, a peer's hold on its own project's item");
    assert_eq!(state(&w, &by_peer), HoldState::Active);

    // Set before it came to straddle: a helper of the open root, in the
    // open project, sets a hold on its project's item, then is moved into
    // the sealed project.
    let mover = helper_of(&mut w, &open_root, Some(&launch), "Spring launch, for now");
    let before = hold(&mut w, World::agent(&mover), time(), &[&launch_item]);
    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: mover.clone(), project: Some(client_a.clone()) }));
    kept(&mut w, &mover, &before, "a thread moved to straddle, the hold it set before");
    assert_eq!(state(&w, &before), HoldState::Active);
}

/// A straddler with no project of its own still releases a hold on its
/// own item outside projects; that hold reads as missing to every other
/// thread, open or sealed.
#[test]
fn a_projectless_straddler_releases_its_own_hold_and_no_one_else_does() {
    let mut w = World::new();
    let Walls { launch, client_a, home, worker, a_worker, .. } = walls(&mut w);
    let open_root = w.thread(Some(&launch), "Print run, again");
    let sealed_helper = helper_of(&mut w, &open_root, Some(&client_a), "Client A, from the print run again");
    let straddler = helper_of(&mut w, &sealed_helper, None, "Errands for Client A");
    let own = owed_by(&mut w, &straddler, "Fetch the stamps");
    let set = hold(&mut w, World::agent(&straddler), time(), &[&own]);
    for (who, by) in [("an open Home thread", &home), ("an open project's worker", &worker), ("Vault A's worker", &a_worker)] {
        kept(&mut w, by, &set, &format!("{who}, a project-less straddler's own hold"));
    }
    released_by(&mut w, World::agent(&straddler), &set, "the project-less straddler, its own hold");
}

// ------------------------------------------- 4. a conversation held from work

/// A hold on an item the owner's assistant owes is kept from open work
/// (`assistant::holds_from`): an open Home thread and an open project's
/// worker read it as missing, and it stays active. The owner's assistant
/// releases it.
#[test]
fn the_owners_assistants_hold_reads_as_missing_to_open_work() {
    let mut w = World::new();
    let Walls { home, worker, .. } = walls(&mut w);
    let plugin = PluginInstall {
        id: SENDBLUE.into(),
        name: "iMessage".into(),
        version: "1.0.0".into(),
        kind: "channel".into(),
        manifest_hash: "sha256:17".into(),
        source: PluginSource::BuiltIn,
        package: format!("/hub/plugins/{SENDBLUE}"),
        permissions: PluginPermissions::default(),
        offers: PluginOffers { audience: Audience::Groups, addresses: vec!["phone".into()], voices: false, ..PluginOffers::default() },
    };
    w.hub(Command::HubPluginBuiltIn(plugin)).unwrap();
    w.ok(
        w.member(),
        Command::ChannelAdd(ChannelAdd {
            name: "imessage".into(),
            plugin: Some(SENDBLUE.into()),
            assistant: true,
            member_address: Some(ChannelAddress { kind: "phone".into(), address: OWNER_PHONE.into() }),
            ..ChannelAdd::default()
        }),
    );
    let owners = w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().assistant_thread.expect("the owner's assistant thread");
    let errand = owed_by(&mut w, &owners, "Book the dentist");
    let set = hold(&mut w, World::agent(&owners), time(), &[&errand]);
    for (who, by) in [("an open Home thread", &home), ("an open project's worker", &worker)] {
        kept(&mut w, by, &set, &format!("{who}, the owner's assistant's hold"));
    }
    released_by(&mut w, World::agent(&owners), &set, "the owner's assistant, its own hold");
}

// ------------------------------------------------------- a store on disk

/// A store on disk, so a test can write a row no command writes; and the
/// folder to remove after.
fn on_disk(name: &str) -> (World, std::path::PathBuf, std::path::PathBuf) {
    let dir = std::env::temp_dir().join(format!("pill-hold-release-{name}-{}-{}", std::process::id(), ulid::Ulid::new()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    (World::with(pill_record::SqliteStore::open(&path).expect("the store opens")), path, dir)
}

/// A second member of the workspace, who is not its owner.
fn guest(w: &World, path: &std::path::Path) -> MemberId {
    let id = MemberId::from_ulid(ulid::Ulid::new());
    let raw = rusqlite::Connection::open(path).unwrap();
    raw.execute(
        "INSERT INTO r_member (id, rev, created_rev, gone, body, revoked) \
         SELECT ?1, rev, created_rev, 0, json_set(body, '$.id', ?1, '$.role', 'member', '$.name', 'Guest'), revoked FROM r_member WHERE id = ?2",
        rusqlite::params![id.as_str(), w.owner.as_str()],
    )
    .unwrap();
    id
}

/// A hold released by an item that is gone is no thread's, even one that
/// sees every item it parks: it reads as a hold that is not there, word
/// for word, to release as to wait on, and stays active. No command
/// removes an item, so the store marks it gone by hand. The member still
/// releases it.
#[test]
fn a_hold_released_by_an_item_that_is_gone_is_no_threads() {
    let (mut w, path, dir) = on_disk("gone");
    let Walls { launch, worker, home, .. } = walls(&mut w);
    let parked = filed(&mut w, &launch, "Order the paper");
    let releasing = filed(&mut w, &launch, "Book the printer");
    let member = w.member();
    let set = hold(&mut w, member.clone(), by_item(&releasing), &[&parked]);
    let raw = rusqlite::Connection::open(&path).unwrap();
    assert_eq!(raw.execute("UPDATE r_item SET gone = 1 WHERE id = ?1", rusqlite::params![releasing.as_str()]).unwrap(), 1);
    drop(raw);
    assert!(w.store.find::<Item>(releasing.as_str()).unwrap().is_none(), "the premise: the releasing item is gone");

    for (who, by) in [("an open project's worker", &worker), ("an open Home thread", &home)] {
        kept(&mut w, by, &set, &format!("{who}, a hold released by an item that is gone"));
        assert_eq!(state(&w, &set), HoldState::Active);
    }
    let waiter = filed(&mut w, &launch, "Proof the posters");
    wait_kept(&mut w, &worker, &set, &waiter, "an open project's worker, waiting on a hold released by an item that is gone");
    released_by(&mut w, member, &set, "the member, a hold released by an item that is gone");
    let _ = std::fs::remove_dir_all(&dir);
}

/// A hold released by a named member's go: the member it names releases
/// it; another member is still not allowed, and it stays active.
#[test]
fn a_go_named_for_another_member_is_theirs_alone() {
    let (mut w, path, dir) = on_disk("go");
    let Walls { launch, .. } = walls(&mut w);
    let parked = filed(&mut w, &launch, "Order the paper");
    let guest = guest(&w, &path);
    let member = w.member();
    let set = hold(&mut w, member.clone(), go_by(&guest), &[&parked]);
    let refused = w.refused(member, release(&set));
    assert!(
        matches!(&refused, Rejected::NotAllowed { reason } if reason.contains("this hold waits for another member's go")),
        "the owner, a hold on another member's go: {refused:?}"
    );
    assert_eq!(state(&w, &set), HoldState::Active);
    released_by(&mut w, Actor::Member { member: guest }, &set, "the member it names");
    let _ = std::fs::remove_dir_all(&dir);
}

// ------------------------------------------------------ 5. what is unchanged

/// A project's worker releases its project's holds, set by itself or the
/// member, released by a time or an item; so does a sealed compartment's
/// worker its own compartment's; and an open Home thread an open project's
/// and its own.
#[test]
fn what_a_thread_sees_it_still_releases() {
    let mut w = World::new();
    let Walls { launch, client_a, home, worker, a_worker, .. } = walls(&mut w);
    let member = w.member();
    for (who, by, project) in [("an open project's worker", &worker, &launch), ("Vault A's worker", &a_worker, &client_a)] {
        let parked = filed(&mut w, project, "Parked");
        let other = filed(&mut w, project, "Releases it");
        for (setter, actor) in [("its own", World::agent(by)), ("the member's", member.clone())] {
            let by_time = hold(&mut w, actor.clone(), time(), &[&parked]);
            released_by(&mut w, World::agent(by), &by_time, &format!("{who}, {setter} hold released by a time"));
            let by_other = hold(&mut w, actor, by_item(&other), &[&parked]);
            released_by(&mut w, World::agent(by), &by_other, &format!("{who}, {setter} hold released by an item"));
        }
    }
    let launch_item = filed(&mut w, &launch, "Order the paper");
    let on_launch = hold(&mut w, member.clone(), time(), &[&launch_item]);
    released_by(&mut w, World::agent(&home), &on_launch, "an open Home thread, an open project's hold");
    let own = owed_by(&mut w, &home, "Tidy the desk");
    let on_own = hold(&mut w, World::agent(&home), time(), &[&own]);
    released_by(&mut w, World::agent(&home), &on_own, "an open Home thread, its own hold");
}

/// What a thread sees but may not release still says why: another open
/// project's hold is not allowed, a member's go is a member's, and one
/// released already is skipped.
#[test]
fn a_hold_a_thread_sees_still_answers_as_before() {
    let mut w = World::new();
    let Walls { marketing, client_a, worker, a_worker, .. } = walls(&mut w);
    let member = w.member();
    let theirs = filed(&mut w, &marketing, "Book the billboard");
    let other_project = hold(&mut w, member.clone(), time(), &[&theirs]);
    let refused = w.refused(World::agent(&worker), release(&other_project));
    assert!(matches!(refused, Rejected::NotAllowed { .. }), "another open project's hold: {refused:?}");
    assert_eq!(state(&w, &other_project), HoldState::Active);

    let parked = filed(&mut w, &client_a, "Close the quarter");
    let by_go = hold(&mut w, member.clone(), go(), &[&parked]);
    let refused = w.refused(World::agent(&a_worker), release(&by_go));
    assert!(matches!(refused, Rejected::MembersOnly { .. }), "its own compartment's hold on a member's go: {refused:?}");
    assert_eq!(state(&w, &by_go), HoldState::Active);

    let done = hold(&mut w, member.clone(), time(), &[&parked]);
    w.ok(member, release(&done));
    let applied = w.ok(World::agent(&a_worker), release(&done));
    assert_eq!(applied.output, Output::Skipped { reason: "already released".into() });
    assert!(applied.events.is_empty(), "{:?}", applied.events);
}

/// The member releases every hold: a sealed compartment's, an open
/// project's and one across the wall, released by a time, an item or his
/// go (named or not).
#[test]
fn the_member_releases_every_hold() {
    let mut w = World::new();
    let Walls { launch, client_a, .. } = walls(&mut w);
    let open = filed(&mut w, &launch, "Order the paper");
    let open_other = filed(&mut w, &launch, "Book the printer");
    let sealed = filed(&mut w, &client_a, "Close the quarter");
    let sealed_other = filed(&mut w, &client_a, "File the return");
    let member = w.member();
    let owner = w.owner.clone();
    let cases: Vec<(&str, Value, Vec<&ItemId>)> = vec![
        ("sealed, by a time", time(), vec![&sealed]),
        ("sealed, by an item", by_item(&sealed_other), vec![&sealed]),
        ("sealed, by his go", go(), vec![&sealed]),
        ("sealed, by his own named go", go_by(&owner), vec![&sealed]),
        ("open, by a time", time(), vec![&open]),
        ("open, by an item", by_item(&open_other), vec![&open]),
        ("open, by his go", go(), vec![&open]),
        ("across the wall, by a time", time(), vec![&open, &sealed]),
        ("across the wall, by an item", by_item(&sealed_other), vec![&open]),
        ("across the wall, by his go", go(), vec![&open, &sealed]),
    ];
    for (what, releases, items) in cases {
        let set = hold(&mut w, member.clone(), releases, &items);
        released_by(&mut w, member.clone(), &set, &format!("the member, {what}"));
    }
}

// ------------------------------------------------------------ 6. hold.set

/// `hold.set` naming a sealed item, parked or releasing, reads as naming
/// an item that is not there to open work, word for word, even with no
/// reason or nothing parked (checked ahead of both).
#[test]
fn setting_a_hold_on_a_sealed_item_reads_as_a_missing_item() {
    let mut w = World::new();
    let Walls { launch, client_a, home, worker, .. } = walls(&mut w);
    let open = filed(&mut w, &launch, "Order the paper");
    let sealed = filed(&mut w, &client_a, "Close the quarter");
    let holds_before = w.store.all::<Hold>().unwrap().len();
    let set = |reason: &str, releases: Value, items: Vec<&str>| {
        command("hold.set", json!({ "reason": reason, "releases": releases, "items": items }))
    };
    for (who, by) in [("an open Home thread", &home), ("an open project's worker", &worker)] {
        let cases = [
            ("parking it", set("Waiting", time(), vec![sealed.as_str()]), set("Waiting", time(), vec![GHOST_ITEM])),
            ("parking it beside an open one", set("Waiting", time(), vec![open.as_str(), sealed.as_str()]), set("Waiting", time(), vec![open.as_str(), GHOST_ITEM])),
            (
                "released by it",
                set("Waiting", json!({ "kind": "item", "item": sealed }), vec![open.as_str()]),
                set("Waiting", json!({ "kind": "item", "item": GHOST_ITEM }), vec![open.as_str()]),
            ),
            (
                "released by it, with no reason and nothing parked",
                set("", json!({ "kind": "item", "item": sealed }), vec![]),
                set("", json!({ "kind": "item", "item": GHOST_ITEM }), vec![]),
            ),
        ];
        for (what, kept_cmd, ghost_cmd) in cases {
            let refused = w.refused(World::agent(by), kept_cmd);
            let ghost = w.refused(World::agent(by), ghost_cmd);
            hidden_as(RowKind::Item, &refused, sealed.as_str(), &ghost, GHOST_ITEM, &format!("{who}, a hold {what}"));
        }
    }
    assert_eq!(w.store.all::<Hold>().unwrap().len(), holds_before, "a refused hold.set made a hold");
}

// ------------------------------------------------------ 7. waiting on a hold

/// A member's hold holding work on both sides of a wall (parking both, or
/// parking one side's until the other's closes) is kept from both sides
/// for waiting on too, active and once released: `wait.add`, `item.wait`
/// and `item.file`'s `waits_on` read word for word as naming a hold that is
/// not there. Before, open work seeing one item of it waited on it (`Done`)
/// or was told "the hold has been released", each telling the hold there.
#[test]
fn a_hold_across_a_wall_is_kept_from_both_sides_for_waiting_too() {
    let mut w = World::new();
    let Walls { launch, client_a, home, worker, a_worker, .. } = walls(&mut w);
    let open = filed(&mut w, &launch, "Order the paper");
    let sealed = filed(&mut w, &client_a, "Close the quarter");
    let open_releasing = filed(&mut w, &launch, "Book the printer");
    let sealed_releasing = filed(&mut w, &client_a, "File the return");
    let open_waiter = filed(&mut w, &launch, "Proof the posters");
    let home_waiter = owed_by(&mut w, &home, "Tidy the desk");
    let sealed_waiter = filed(&mut w, &client_a, "Send the statements");
    let member = w.member();

    let both = hold(&mut w, member.clone(), go(), &[&open, &sealed]);
    let sealed_parked = hold(&mut w, member.clone(), by_item(&open_releasing), &[&sealed]);
    let open_parked = hold(&mut w, member.clone(), by_item(&sealed_releasing), &[&open]);
    let released = hold(&mut w, member.clone(), time(), &[&open, &sealed]);
    w.ok(member.clone(), release(&released));

    for (kind, mixed) in [
        ("parking both sides", &both),
        ("parking a sealed item until an open one closes", &sealed_parked),
        ("parking an open item until a sealed one closes", &open_parked),
        ("parking both sides, released", &released),
    ] {
        wait_kept(&mut w, &worker, mixed, &open_waiter, &format!("an open project's worker, a hold {kind}"));
        wait_kept(&mut w, &home, mixed, &home_waiter, &format!("an open Home thread, a hold {kind}"));
        wait_kept(&mut w, &a_worker, mixed, &sealed_waiter, &format!("Vault A's worker, a hold {kind}"));

        let file_on = |hold: &HoldId| command("item.file", json!({ "project": launch, "title": "Waits", "waits_on": [{ "on": { "kind": "hold", "hold": hold } }] }));
        let items_before = w.store.all::<Item>().unwrap().len();
        let refused = w.refused(World::agent(&worker), file_on(mixed));
        let ghost = w.refused(World::agent(&worker), file_on(&ghost_hold()));
        hidden_as(RowKind::Hold, &refused, mixed.as_str(), &ghost, GHOST_HOLD, &format!("an open project's worker, filing on a hold {kind}"));
        assert_eq!(w.store.all::<Item>().unwrap().len(), items_before, "a refused item.file filed an item");
    }
    for active in [&both, &sealed_parked, &open_parked] {
        assert_eq!(state(&w, active), HoldState::Active);
    }
}

/// What a thread sees whole, it still waits on as before: its own
/// project's hold, its compartment's, and one it set on its own work; and
/// one released still answers that it has been released.
#[test]
fn a_hold_a_thread_sees_whole_is_still_waited_on() {
    let mut w = World::new();
    let Walls { launch, client_a, home, worker, a_worker, .. } = walls(&mut w);
    let open = filed(&mut w, &launch, "Order the paper");
    let sealed = filed(&mut w, &client_a, "Close the quarter");
    let open_waiter = filed(&mut w, &launch, "Proof the posters");
    let sealed_waiter = filed(&mut w, &client_a, "Send the statements");
    let member = w.member();

    let launchs = hold(&mut w, member.clone(), time(), &[&open]);
    waits_on(&mut w, &worker, &launchs, &open_waiter, "an open project's worker, its project's hold");
    let vaults = hold(&mut w, member.clone(), go(), &[&sealed]);
    waits_on(&mut w, &a_worker, &vaults, &sealed_waiter, "Vault A's worker, its compartment's hold");
    let own = owed_by(&mut w, &home, "Tidy the desk");
    let more = owed_by(&mut w, &home, "Water the plants");
    let homes = hold(&mut w, World::agent(&home), time(), &[&own]);
    waits_on(&mut w, &home, &homes, &more, "an open Home thread, its own hold on its own work");

    let done = hold(&mut w, member.clone(), time(), &[&open]);
    w.ok(member, release(&done));
    let late = filed(&mut w, &launch, "Hang the posters");
    let refused = w.refused(World::agent(&worker), wait_on_hold(&late, &done));
    assert!(
        matches!(&refused, Rejected::Conflict { reason } if reason.contains("the hold has been released")),
        "an open project's worker, its project's released hold: {refused:?}"
    );
}
