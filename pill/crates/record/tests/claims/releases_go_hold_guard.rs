//! A hold that waits for a member's go (`Releases::Go`) is released by a
//! member's `hold.release` alone, and by the member named when one is. The
//! wait it puts on an item is no way round that: `wait.remove` and
//! `item.wait { replace: true }` clear it only for the caller that could
//! release the hold. Anyone else is refused as not allowed, and the refusal
//! changes nothing: no wait is dropped and no wake cancelled. A caller that
//! is no member is told the same whether a member is named or not.
//!
//! What stays open to a thread: adding waits beside the hold, a replace that
//! keeps the hold's wait, and clearing a wait on a hold that releases on an
//! item or a time. And `wait.remove` never reads a hold the item does not
//! wait on, so its answer tells no hold from any other.
//!
//! Run with `cargo test -p pill-record --test claims releases_go_hold_guard::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

const NON_MEMBER: &str = "only a member clears a hold that waits for a member's go";
const OTHER_MEMBER: &str = "this hold waits for another member's go";

/// A project with an item parked on a hold that waits for a go, beside a
/// wait on a time (with its pending wake) and a wait on a hold that
/// releases when another item closes.
///
/// `w` is declared before `db`, so the store closes before its folder goes.
struct Fx {
    w: World,
    db: TempDb,
    project: ProjectId,
    worker: ThreadId,
    hive: ThreadId,
    home: ThreadId,
    item: ItemId,
    releaser: ItemId,
    go: HoldId,
    on_item: HoldId,
    at: Millis,
    alice: MemberId,
    bob: MemberId,
}

/// A test's own folder for its store, taken away when the test ends,
/// passed or failed, so no run leaves one behind.
struct TempDb {
    dir: std::path::PathBuf,
}

impl TempDb {
    fn path(&self) -> std::path::PathBuf {
        self.dir.join("record.db")
    }
}

impl Drop for TempDb {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// A store on disk, so members can be added to it. The folder comes first:
/// bound as `let (db, w) = on_disk()`, the world is dropped (its store
/// closed) before the folder is taken away.
fn on_disk() -> (TempDb, World) {
    let dir = std::env::temp_dir().join(format!(
        "pill-go-hold-{}-{}",
        std::process::id(),
        ulid::Ulid::new()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let db = TempDb { dir };
    let w = World::with(pill_record::SqliteStore::open(db.path()).expect("the store opens"));
    (db, w)
}

/// The pending wakes for an item, as the store keeps them.
fn pending_wakes(db: &TempDb, item: &ItemId) -> Vec<(String, i64, String)> {
    let raw = rusqlite::Connection::open(db.path()).unwrap();
    let mut stmt = raw
        .prepare("SELECT id, rev, body FROM r_wake WHERE target_id = ?1 AND state = 'pending' ORDER BY id")
        .unwrap();
    stmt.query_map([item.as_str()], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect()
}

fn hold_state(w: &World, hold: &HoldId) -> HoldState {
    w.store.find::<Hold>(hold.as_str()).unwrap().unwrap().state
}

fn open_waits(w: &World, item: &ItemId) -> Vec<WaitOn> {
    w.item(item).open_waits().map(|w| w.on.clone()).collect()
}

/// A member of the workspace who is not its owner.
fn add_member(w: &World, db: &TempDb, name: &str) -> MemberId {
    let id = MemberId::from_ulid(ulid::Ulid::new());
    let raw = rusqlite::Connection::open(db.path()).unwrap();
    raw.execute(
        "INSERT INTO r_member (id, rev, created_rev, gone, body, revoked) \
         SELECT ?1, rev, created_rev, 0, json_set(body, '$.id', ?1, '$.role', 'member', '$.name', ?3), revoked FROM r_member WHERE id = ?2",
        rusqlite::params![id.as_str(), w.owner.as_str(), name],
    )
    .unwrap();
    assert_eq!(
        w.store.find::<Member>(id.as_str()).unwrap().map(|m| m.role),
        Some(MemberRole::Member),
        "the premise: {name} is a member"
    );
    id
}

fn member(id: &MemberId) -> Actor {
    Actor::Member { member: id.clone() }
}

fn hold(w: &mut World, releases: Releases, items: &[ItemId]) -> HoldId {
    let by = w.member();
    made(&w.ok(
        by,
        Command::HoldSet(HoldSet {
            retention_sources: Default::default(),
            id: None,
            reason: "waits for a go".into(),
            releases,
            items: items.to_vec(),
        }),
    ))
}

fn wait_remove(item: &ItemId, on: WaitOn) -> Command {
    Command::WaitRemove(WaitRemove {
        waiter: Waiter::Item { item: item.clone() },
        on,
    })
}

fn wait_add(item: &ItemId, on: WaitOn) -> Command {
    Command::WaitAdd(WaitAdd {
        retention_sources: Default::default(),
        waiter: Waiter::Item { item: item.clone() },
        on,
        why: "also this".into(),
        stuck_after: None,
    })
}

fn item_wait(item: &ItemId, on: &[WaitOn], replace: bool) -> Command {
    Command::ItemWait(ItemWait {
        item: item.clone(),
        on: on
            .iter()
            .map(|on| NewWait {
                on: on.clone(),
                stuck_after: None,
                when: None,
                on_skip: Default::default(),
            })
            .collect(),
        replace,
    })
}

fn on_hold(hold: &HoldId) -> WaitOn {
    WaitOn::Hold { hold: hold.clone() }
}

fn not_allowed(reason: &str) -> Rejected {
    Rejected::NotAllowed {
        reason: reason.into(),
    }
}

fn skipped() -> Output {
    Output::Skipped {
        reason: "it does not wait on that".into(),
    }
}

impl Fx {
    fn new(go_for: Option<&str>) -> Fx {
        let (db, mut w) = on_disk();
        let alice = add_member(&w, &db, "Alice");
        let bob = add_member(&w, &db, "Bob");
        let project = w.project("Spring launch");
        let outcome = w.outcome(&project, "Press kit");
        let worker = w.thread(Some(&project), "Writer");
        let hive = w.hive(&project);
        let home = w.thread(None, "Home");
        let mut text = item_under(&outcome, "Write the release text");
        text.holder = Some(Holder::Agent { role: None });
        let (item, _) = w.file(w.member(), text);
        let (releaser, _) = w.file(w.member(), item_under(&outcome, "Sign off the budget"));
        // The worker holds the item's claim.
        w.claim(&worker, &item, HOUR).expect("the worker claims the item");
        let member = match go_for {
            Some("alice") => Some(alice.clone()),
            Some(other) => panic!("no member {other}"),
            None => None,
        };
        let go = hold(&mut w, Releases::Go { member }, std::slice::from_ref(&item));
        let on_item = hold(
            &mut w,
            Releases::Item {
                item: releaser.clone(),
            },
            std::slice::from_ref(&item),
        );
        let at = w.now + DAY;
        let by = w.member();
        w.ok(by, item_wait(&item, &[WaitOn::Time { at }], false));
        let fx = Fx {
            w,
            db,
            project,
            worker,
            hive,
            home,
            item,
            releaser,
            go,
            on_item,
            at,
            alice,
            bob,
        };
        assert_eq!(fx.open(&fx.item).len(), 3, "the premise: three open waits");
        assert_eq!(fx.pending_wakes(&fx.item).len(), 1, "the premise: the time's wake");
        fx
    }

    fn non_members(&self) -> Vec<(&'static str, Actor)> {
        vec![
            ("the claim holder", World::agent(&self.worker)),
            ("Hive", World::agent(&self.hive)),
            ("a Home thread", World::agent(&self.home)),
            ("the hub", Actor::Hub),
        ]
    }

    fn open(&self, item: &ItemId) -> Vec<WaitOn> {
        open_waits(&self.w, item)
    }

    fn waits_on_go(&self, item: &ItemId) -> bool {
        self.open(item).contains(&on_hold(&self.go))
    }

    fn pending_wakes(&self, item: &ItemId) -> Vec<(String, i64, String)> {
        pending_wakes(&self.db, item)
    }

    fn go_active(&self) -> bool {
        hold_state(&self.w, &self.go) == HoldState::Active
    }

    /// Refused as not allowed, with nothing changed.
    fn refused(&mut self, who: &str, actor: Actor, command: Command, reason: &str) {
        let item = self.w.item(&self.item);
        let wakes = self.pending_wakes(&self.item);
        let name = command.name();
        let refused = self.w.refused(actor, command);
        assert_eq!(refused, not_allowed(reason), "{who}: `{name}`");
        assert_eq!(self.w.item(&self.item), item, "{who}: `{name}` changed the item");
        assert_eq!(self.pending_wakes(&self.item), wakes, "{who}: `{name}` changed its wakes");
        assert!(self.go_active(), "{who}: `{name}` released the hold");
    }
}

// --------------------------------------------------- a go from any member

#[test]
fn no_one_but_a_member_removes_the_wait_on_a_go() {
    let mut fx = Fx::new(None);
    for (who, actor) in fx.non_members() {
        let cmd = wait_remove(&fx.item, on_hold(&fx.go));
        fx.refused(who, actor, cmd, NON_MEMBER);
    }
    assert!(fx.waits_on_go(&fx.item));
}

#[test]
fn no_one_but_a_member_replaces_away_the_wait_on_a_go() {
    let mut fx = Fx::new(None);
    let on_item = on_hold(&fx.on_item);
    let swaps = [
        vec![],
        vec![on_item.clone()],
        vec![WaitOn::Time { at: fx.at }, on_item],
    ];
    for (who, actor) in fx.non_members() {
        for on in &swaps {
            let cmd = item_wait(&fx.item, on, true);
            fx.refused(who, actor.clone(), cmd, NON_MEMBER);
        }
    }
    assert_eq!(fx.open(&fx.item).len(), 3);
}

#[test]
fn a_replace_that_keeps_the_go_goes_ahead() {
    let mut fx = Fx::new(None);
    let later = fx.at + DAY;
    let worker = World::agent(&fx.worker);
    // The time swapped for a later one, the item's hold dropped.
    let cmd = item_wait(&fx.item, &[on_hold(&fx.go), WaitOn::Time { at: later }], true);
    fx.w.ok(worker.clone(), cmd);
    assert_eq!(fx.open(&fx.item), vec![on_hold(&fx.go), WaitOn::Time { at: later }]);
    let wakes = fx.pending_wakes(&fx.item);
    assert_eq!(wakes.len(), 1, "{wakes:?}");
    assert!(wakes[0].2.contains(&later.to_string()), "the wake moved: {wakes:?}");
    // And everything but the go dropped.
    fx.w.ok(worker, item_wait(&fx.item, &[on_hold(&fx.go)], true));
    assert_eq!(fx.open(&fx.item), vec![on_hold(&fx.go)]);
    assert!(fx.pending_wakes(&fx.item).is_empty());
    assert!(fx.go_active());
}

#[test]
fn a_thread_still_adds_waits_beside_the_go() {
    let mut fx = Fx::new(None);
    let worker = World::agent(&fx.worker);
    let later = WaitOn::Time { at: fx.at + DAY };
    fx.w.ok(worker.clone(), item_wait(&fx.item, std::slice::from_ref(&later), false));
    let event = WaitOn::Event {
        pattern: "press.ready".into(),
    };
    fx.w.ok(worker, wait_add(&fx.item, event.clone()));
    let open = fx.open(&fx.item);
    assert!(open.contains(&later) && open.contains(&event), "{open:?}");
    assert!(fx.waits_on_go(&fx.item));
    assert!(fx.go_active());
}

#[test]
fn any_member_clears_the_wait_on_a_go() {
    let pick = |fx: &Fx, which: usize| match which {
        0 => fx.w.owner.clone(),
        1 => fx.alice.clone(),
        _ => fx.bob.clone(),
    };
    for which in 0..3 {
        let mut fx = Fx::new(None);
        let id = pick(&fx, which);
        let applied = fx.w.ok(member(&id), wait_remove(&fx.item, on_hold(&fx.go)));
        assert_eq!(applied.output, Output::Done);
        assert_eq!(events_of(&applied.events, EventKind::WaitRemoved).len(), 1);
        assert!(!fx.waits_on_go(&fx.item));
        assert_eq!(fx.open(&fx.item).len(), 2);

        let mut fx = Fx::new(None);
        let id = pick(&fx, which);
        fx.w.ok(member(&id), item_wait(&fx.item, &[], true));
        assert!(fx.open(&fx.item).is_empty());
        assert!(fx.pending_wakes(&fx.item).is_empty());
    }
}

// ----------------------------------------------------- a go from one member

#[test]
fn a_go_for_alice_is_hers_alone_to_clear() {
    let mut fx = Fx::new(Some("alice"));
    // No member: told the same as for a go from any member.
    for (who, actor) in fx.non_members() {
        let cmd = wait_remove(&fx.item, on_hold(&fx.go));
        fx.refused(who, actor.clone(), cmd, NON_MEMBER);
        let cmd = item_wait(&fx.item, &[], true);
        fx.refused(who, actor.clone(), cmd, NON_MEMBER);
        let cmd = item_wait(&fx.item, &[WaitOn::Time { at: fx.at }], true);
        fx.refused(who, actor, cmd, NON_MEMBER);
    }
    // Another member: told it is someone else's go.
    for (who, id) in [("Bob", fx.bob.clone()), ("the owner", fx.w.owner.clone())] {
        let cmd = wait_remove(&fx.item, on_hold(&fx.go));
        fx.refused(who, member(&id), cmd, OTHER_MEMBER);
        let cmd = item_wait(&fx.item, &[], true);
        fx.refused(who, member(&id), cmd, OTHER_MEMBER);
    }
    // Alice.
    let alice = member(&fx.alice);
    fx.w.ok(alice.clone(), wait_remove(&fx.item, on_hold(&fx.go)));
    assert!(!fx.waits_on_go(&fx.item));

    let mut fx = Fx::new(Some("alice"));
    let alice = member(&fx.alice);
    fx.w.ok(alice, item_wait(&fx.item, &[], true));
    assert!(fx.open(&fx.item).is_empty());
}

// ------------------------------------------------- holds on an item or time

#[test]
fn a_thread_clears_a_hold_on_an_item_or_a_time() {
    for remove in [true, false] {
        for on_time in [false, true] {
            let (_db, mut w) = on_disk();
            let project = w.project("Spring launch");
            let outcome = w.outcome(&project, "Press kit");
            let worker = w.thread(Some(&project), "Writer");
            let (item, _) = w.file(w.member(), item_under(&outcome, "Write the release text"));
            let (releaser, _) = w.file(w.member(), item_under(&outcome, "Sign off"));
            let releases = if on_time {
                Releases::Time { at: w.now + DAY }
            } else {
                Releases::Item { item: releaser }
            };
            let held = hold(&mut w, releases, std::slice::from_ref(&item));
            let cmd = if remove {
                wait_remove(&item, on_hold(&held))
            } else {
                item_wait(&item, &[], true)
            };
            w.ok(World::agent(&worker), cmd);
            assert_eq!(w.item(&item).open_waits().count(), 0, "remove {remove}, on time {on_time}");
        }
    }
}

// ------------------------------------------------------------ no hold oracle

#[test]
fn removing_a_wait_the_item_does_not_have_says_the_same_for_every_hold() {
    let mut fx = Fx::new(None);
    let outcome = fx.w.outcome(&fx.project, "Other work");
    let (other, _) = fx.w.file(fx.w.member(), item_under(&outcome, "Unparked"));
    let ghost = HoldId::from_ulid(ulid::Ulid::new());
    let named_go = {
        let alice = Some(fx.alice.clone());
        let parked = fx.releaser.clone();
        hold(&mut fx.w, Releases::Go { member: alice }, &[parked])
    };
    // Go holds behind a sealed compartment's wall, on an item there.
    let (sealed_go, sealed_named_go) = {
        let owner = fx.w.member();
        let vault: CompartmentId = made(&fx.w.ok(
            owner.clone(),
            Command::CompartmentCreate(CompartmentCreate {
                id: None,
                name: "Vault".into(),
                sealed: true,
            }),
        ));
        let client = fx.w.project("Client A");
        fx.w.ok(
            owner.clone(),
            Command::ProjectSetCompartment(ProjectSetCompartment {
                project: client.clone(),
                compartment: Some(vault),
            }),
        );
        let deal = fx.w.outcome(&client, "The deal");
        let (clause, _) = fx.w.file(owner, item_under(&deal, "Review the clause"));
        let alice = Some(fx.alice.clone());
        let unnamed = hold(&mut fx.w, Releases::Go { member: None }, std::slice::from_ref(&clause));
        let named = hold(&mut fx.w, Releases::Go { member: alice }, std::slice::from_ref(&clause));
        (unnamed, named)
    };
    let holds = [
        fx.go.clone(),
        named_go,
        sealed_go,
        sealed_named_go,
        fx.on_item.clone(),
        ghost,
    ];
    for (who, actor) in fx.non_members() {
        for held in &holds {
            let applied = fx.w.ok(actor.clone(), wait_remove(&other, on_hold(held)));
            assert_eq!(applied.output, skipped(), "{who} on {held}");
        }
    }
    // Released, the go is as any other hold the item no longer waits on.
    let owner = fx.w.member();
    fx.w.ok(owner, Command::HoldRelease(OnHold { hold: fx.go.clone() }));
    assert!(!fx.waits_on_go(&fx.item));
    for (who, actor) in fx.non_members() {
        let applied = fx.w.ok(actor, wait_remove(&fx.item, on_hold(&fx.go)));
        assert_eq!(applied.output, skipped(), "{who} after the release");
    }
}

// ---------------------------------------------- later, and several parked

#[test]
fn a_later_item_on_a_go_is_held_too() {
    let mut fx = Fx::new(None);
    let owner = fx.w.member();
    fx.w.ok(
        owner,
        Command::ItemPark(ItemPark {
            item: fx.item.clone(),
            until: Some(fx.at),
            event: None,
            epoch: None,
        }),
    );
    assert_eq!(fx.w.item(&fx.item).state, ItemState::Later, "the premise: put off");
    for (who, actor) in fx.non_members() {
        let cmd = item_wait(&fx.item, &[], true);
        fx.refused(who, actor.clone(), cmd, NON_MEMBER);
        let cmd = wait_remove(&fx.item, on_hold(&fx.go));
        fx.refused(who, actor, cmd, NON_MEMBER);
    }
    assert_eq!(fx.w.item(&fx.item).state, ItemState::Later);
}

#[test]
fn a_member_clearing_one_items_go_leaves_the_others_held() {
    let (_db, mut w) = on_disk();
    let project = w.project("Spring launch");
    let outcome = w.outcome(&project, "Press kit");
    let worker = w.thread(Some(&project), "Writer");
    let (first, _) = w.file(w.member(), item_under(&outcome, "First"));
    let (second, _) = w.file(w.member(), item_under(&outcome, "Second"));
    let go = hold(&mut w, Releases::Go { member: None }, &[first.clone(), second.clone()]);
    let owner = w.member();
    w.ok(owner, wait_remove(&first, on_hold(&go)));
    assert_eq!(w.item(&first).open_waits().count(), 0);
    assert_eq!(
        w.store.find::<Hold>(go.as_str()).unwrap().unwrap().state,
        HoldState::Active,
        "the hold still parks the other"
    );
    for actor in [World::agent(&worker), Actor::Hub] {
        let refused = w.refused(actor.clone(), wait_remove(&second, on_hold(&go)));
        assert_eq!(refused, not_allowed(NON_MEMBER));
        let refused = w.refused(actor, item_wait(&second, &[], true));
        assert_eq!(refused, not_allowed(NON_MEMBER));
    }
    let open: Vec<WaitOn> = w.item(&second).open_waits().map(|w| w.on.clone()).collect();
    assert_eq!(open, vec![on_hold(&go)]);
}

// --------------------------------------------- two members' gos on one item

/// An item parked on Alice's go and on Bob's, beside a time: a replace by
/// either that would drop the other's go is refused whole, its own go and
/// the time kept too; one that keeps the other's go clears its own.
#[test]
fn a_replace_dropping_another_members_go_changes_nothing() {
    let (db, mut w) = on_disk();
    let alice = add_member(&w, &db, "Alice");
    let bob = add_member(&w, &db, "Bob");
    let project = w.project("Spring launch");
    let outcome = w.outcome(&project, "Press kit");
    let (item, _) = w.file(w.member(), item_under(&outcome, "Write the release text"));
    let alice_go = hold(&mut w, Releases::Go { member: Some(alice.clone()) }, std::slice::from_ref(&item));
    let bob_go = hold(&mut w, Releases::Go { member: Some(bob.clone()) }, std::slice::from_ref(&item));
    let at = w.now + DAY;
    let owner = w.member();
    w.ok(owner, item_wait(&item, &[WaitOn::Time { at }], false));
    assert_eq!(
        open_waits(&w, &item),
        vec![on_hold(&alice_go), on_hold(&bob_go), WaitOn::Time { at }],
        "the premise"
    );
    assert_eq!(pending_wakes(&db, &item).len(), 1, "the premise: the time's wake");

    for (who, id) in [("Alice", &alice), ("Bob", &bob)] {
        let before = w.item(&item);
        let wakes = pending_wakes(&db, &item);
        let refused = w.refused(member(id), item_wait(&item, &[], true));
        assert_eq!(refused, not_allowed(OTHER_MEMBER), "{who}");
        assert_eq!(w.item(&item), before, "{who}: the item changed");
        assert_eq!(pending_wakes(&db, &item), wakes, "{who}: its wakes changed");
        assert_eq!(hold_state(&w, &alice_go), HoldState::Active, "{who}");
        assert_eq!(hold_state(&w, &bob_go), HoldState::Active, "{who}");
    }

    // Alice keeps Bob's go: hers and the time go.
    let applied = w.ok(member(&alice), item_wait(&item, &[on_hold(&bob_go)], true));
    assert_eq!(applied.output, Output::Done);
    assert_eq!(open_waits(&w, &item), vec![on_hold(&bob_go)]);
    assert!(pending_wakes(&db, &item).is_empty(), "the time's wake went with it");
    assert_eq!(hold_state(&w, &bob_go), HoldState::Active, "Bob's go still waits");
}
