//! Atomic dispatch: `thread.create` with `claim_item` makes the thread and
//! claims the item in one revision, or writes nothing at all. Two
//! coordinators racing for one item never leave an orphan thread, a stray
//! event or a moved claim behind.
//!
//! Run with `cargo test -p pill-record --test hive dispatch_lock::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::RecordStore;

/// The default lease of a dispatched claim: 30 minutes.
const DEFAULT_LEASE: Millis = 30 * MINUTE;

/// A project, its Hive, its workhorse role and an outcome to file under.
#[derive(Clone)]
struct Setup {
    project: ProjectId,
    hive: ThreadId,
    workhorse: RoleId,
    outcome: OutcomeId,
}

fn setup() -> (World, Setup) {
    let mut w = World::new();
    let project = w.project("Spring launch");
    let hive = w.hive(&project);
    let workhorse = w.project_role(&project, ProjectRole::Workhorse);
    let outcome = w.outcome(&project, "Press kit");
    (w, Setup { project, hive, workhorse, outcome })
}

impl Setup {
    /// A workhorse thread, dispatched with its item.
    fn dispatch(&self, title: &str, item: Option<&ItemId>) -> ThreadCreate {
        let mut create = new_thread(Some(&self.project), title);
        create.role = Some(self.workhorse.clone());
        create.claim_item = item.cloned();
        create
    }

    fn held_for_workhorse(&self) -> Holder {
        Holder::Agent { role: Some(self.workhorse.clone()) }
    }
}

/// An item under the outcome, held as given, filed by the project's Hive
/// mid-turn, as it files what it places itself: the hub leaves it to Hive's
/// `thread.create` with `claim_item` (hub-direct dispatch skips a Hive
/// thread's own filings).
fn item(w: &mut World, s: &Setup, title: &str, holder: Holder) -> ItemId {
    let mut file = item_under(&s.outcome, title);
    file.holder = Some(holder);
    w.file(World::agent(&s.hive), file).0
}

fn thread_row(w: &World, id: &ThreadId) -> Thread {
    w.store.find::<Thread>(id.as_str()).unwrap().unwrap()
}

/// What a refused dispatch must leave exactly as it was.
#[derive(Debug, PartialEq)]
struct Snapshot {
    threads: Vec<ThreadId>,
    events: usize,
    rev: Revision,
    item: Option<Item>,
}

fn snapshot(w: &World, item: Option<&ItemId>) -> Snapshot {
    let mut threads: Vec<ThreadId> = w.store.all::<Thread>().unwrap().into_iter().map(|t| t.id).collect();
    threads.sort();
    Snapshot {
        threads,
        events: w.store.events_since(Revision::ZERO).unwrap().len(),
        rev: w.store.revision(),
        item: item.and_then(|id| w.store.find::<Item>(id.as_str()).unwrap()),
    }
}

/// Sends a dispatch that must be refused, and checks nothing of it stayed:
/// no thread, no event, the same revision, the item as it was.
fn refused_atomically(w: &mut World, by: &ThreadId, create: ThreadCreate) -> Rejected {
    refused_atomically_as(w, World::agent(by), create)
}

/// The same, sent by any actor.
fn refused_atomically_as(w: &mut World, actor: Actor, create: ThreadCreate) -> Rejected {
    let item = create.claim_item.clone();
    refused_unchanged(w, actor, Command::ThreadCreate(create), item.as_ref())
}

/// Any command that must be refused and leave the record as it was.
fn refused_unchanged(w: &mut World, actor: Actor, command: Command, item: Option<&ItemId>) -> Rejected {
    let was = snapshot(w, item);
    let refused = w.refused(actor, command);
    assert_eq!(snapshot(w, item), was, "a refused command left something behind: {refused}");
    refused
}

fn created_id(applied: &Applied) -> ThreadId {
    made(applied)
}

#[test]
fn hive_dispatches_a_workhorse_with_its_item_in_one_revision() {
    let (mut w, s) = setup();
    let task = item(&mut w, &s, "Write the release text", s.held_for_workhorse());
    let hive = s.hive.clone();

    // The default lease: 30 minutes.
    let applied = w.ok(World::agent(&hive), Command::ThreadCreate(s.dispatch("Release text", Some(&task))));
    let worker = created_id(&applied);
    let row = thread_row(&w, &worker);
    assert_eq!(row.role.as_ref(), Some(&s.workhorse));
    let claim = w.item(&task).claim.expect("the item is claimed");
    assert_eq!(claim.thread, worker);
    assert_eq!(claim.lease_until, w.now + DEFAULT_LEASE);
    assert_eq!(claim.epoch, applied.revision.0, "the claim's epoch is the create's revision");
    assert_eq!(w.item(&task).holder, s.held_for_workhorse());

    // Its events, all in the one revision: the thread is made, then claims.
    let kinds: Vec<EventKind> = applied.events.iter().map(|e| e.kind).collect();
    let made_at = kinds.iter().position(|k| *k == EventKind::ThreadCreated).expect("thread.created");
    let claimed_at = kinds.iter().position(|k| *k == EventKind::ItemClaimed).expect("item.claimed");
    assert!(made_at < claimed_at, "{kinds:?}");
    assert!(applied.events.iter().all(|e| e.rev == applied.revision));
    let claimed = &applied.events[claimed_at];
    assert_eq!(claimed.row.id, task.as_str());
    assert_eq!(claimed.detail["thread"], serde_json::json!(worker));
    assert_eq!(claimed.detail["lease_until"], serde_json::json!(w.now + DEFAULT_LEASE));
    assert!(claimed.detail["took_over_from"].is_null());

    // A lease of its own.
    let other = item(&mut w, &s, "Write the FAQ", Holder::Agent { role: None });
    let mut create = s.dispatch("FAQ", Some(&other));
    create.claim_lease_ms = Some(2 * HOUR);
    let applied = w.ok(World::agent(&hive), Command::ThreadCreate(create));
    let faq = created_id(&applied);
    let claim = w.item(&other).claim.expect("the item is claimed");
    assert_eq!((claim.thread, claim.lease_until, claim.epoch), (faq, w.now + 2 * HOUR, applied.revision.0));
    // An item for any agent is then held for agents of any role.
    assert_eq!(w.item(&other).holder, Holder::Agent { role: None });

    // A lease past the longest (`MAX_ITEM_LEASE_MS`): cut to it.
    let notes = item(&mut w, &s, "Write the notes", Holder::Agent { role: None });
    let mut create = s.dispatch("Notes", Some(&notes));
    create.claim_lease_ms = Some(30 * 24 * HOUR);
    let applied = w.ok(World::agent(&hive), Command::ThreadCreate(create));
    let claim = w.item(&notes).claim.expect("the item is claimed");
    assert_eq!((claim.thread, claim.lease_until), (created_id(&applied), w.now + MAX_ITEM_LEASE_MS));
}

#[test]
fn a_dispatch_that_registers_and_claims_is_all_one_revision() {
    let (mut w, s) = setup();
    let task = item(&mut w, &s, "Write the release text", Holder::Agent { role: None });
    let mut create = s.dispatch("Release text", Some(&task));
    create.short_desc = Some("Writes the release text".into());
    let hive = s.hive.clone();
    let applied = w.ok(World::agent(&hive), Command::ThreadCreate(create));
    let kinds: Vec<EventKind> = applied.events.iter().map(|e| e.kind).collect();
    for kind in [EventKind::ThreadCreated, EventKind::ThreadRegistered, EventKind::ItemClaimed] {
        assert!(kinds.contains(&kind), "{kind:?} in {kinds:?}");
    }

    // Refused, the registration goes with it.
    let mut again = s.dispatch("Release text again", Some(&task));
    again.short_desc = Some("Writes it again".into());
    refused_atomically(&mut w, &hive, again);
}

#[test]
fn two_coordinators_racing_for_one_item_leave_one_thread_and_one_claim() {
    let (mut w, s) = setup();
    let task = item(&mut w, &s, "Write the release text", s.held_for_workhorse());
    let first_hive = s.hive.clone();
    let second_hive = w.discussion(&s.project, "Another Hive discussion");

    let won = created_id(&w.ok(World::agent(&first_hive), Command::ThreadCreate(s.dispatch("Winner", Some(&task)))));
    let refused = refused_atomically(&mut w, &second_hive, s.dispatch("Loser", Some(&task)));
    assert!(matches!(&refused, Rejected::ClaimConflict { holder, retry: false, .. } if *holder == won), "{refused:?}");
    assert!(refused.to_string().contains(won.as_str()), "it names the winner: {refused}");
    assert_eq!(w.item(&task).claim.map(|c| c.thread), Some(won.clone()));
    // Nor may the same coordinator dispatch it twice.
    let refused = refused_atomically(&mut w, &first_hive, s.dispatch("Twice", Some(&task)));
    assert!(matches!(refused, Rejected::ClaimConflict { .. }), "{refused:?}");
}

#[test]
fn a_batch_race_rolls_back_only_the_loser() {
    let (mut w, s) = setup();
    let task = item(&mut w, &s, "Write the release text", Holder::Agent { role: None });
    let first_hive = s.hive.clone();
    let second_hive = w.discussion(&s.project, "Another Hive discussion");
    let threads = w.store.all::<Thread>().unwrap().len();
    let events = w.store.events_since(Revision::ZERO).unwrap().len();

    let one = w.envelope(World::agent(&first_hive), Command::ThreadCreate(s.dispatch("Winner", Some(&task))));
    let two = w.envelope(World::agent(&second_hive), Command::ThreadCreate(s.dispatch("Loser", Some(&task))));
    let now = w.now;
    let results = w.store.apply_all(&[one, two], now);
    let won = created_id(results[0].as_ref().expect("the first dispatch is made"));
    let refused = results[1].as_ref().expect_err("the second is refused");
    assert!(matches!(refused, Rejected::ClaimConflict { .. }), "{refused:?}");
    assert!(refused.to_string().contains(won.as_str()), "{refused}");

    // One thread more, and only the winner's events.
    assert_eq!(w.store.all::<Thread>().unwrap().len(), threads + 1);
    let applied = results[0].as_ref().unwrap();
    assert_eq!(w.store.events_since(Revision::ZERO).unwrap().len(), events + applied.events.len());
    assert_eq!(w.store.revision(), applied.revision);
    assert!(!w.store.all::<Thread>().unwrap().iter().any(|t| t.title == "Loser"));
    assert_eq!(w.item(&task).claim.map(|c| c.thread), Some(won));
}

#[test]
fn a_lapsed_lease_is_taken_over_and_its_run_fenced() {
    let (mut w, s) = setup();
    let task = item(&mut w, &s, "Write the release text", s.held_for_workhorse());
    let hive = s.hive.clone();
    let mut create = s.dispatch("First", Some(&task));
    create.claim_lease_ms = Some(HOUR);
    let first = created_id(&w.ok(World::agent(&hive), Command::ThreadCreate(create)));
    let old = w.item(&task).claim.unwrap();

    // Still held: refused.
    w.pass(HOUR - 1);
    refused_atomically(&mut w, &hive, s.dispatch("Too early", Some(&task)));
    // At `lease_until` the lease has lapsed.
    w.pass(1);
    let applied = w.ok(World::agent(&hive), Command::ThreadCreate(s.dispatch("Second", Some(&task))));
    let second = created_id(&applied);
    let item = w.item(&task);
    let claim = item.claim.clone().unwrap();
    assert_eq!(claim.thread, second);
    assert!(claim.epoch > old.epoch);
    let fenced = item.fenced.expect("the lapsed run is fenced");
    assert_eq!((fenced.thread, fenced.epoch), (first, old.epoch));
    let claimed = applied.events.iter().find(|e| e.kind == EventKind::ItemClaimed).unwrap();
    assert_eq!(claimed.detail["took_over_from"], serde_json::json!(old.thread));
}

#[test]
fn the_expected_holder_role_must_be_the_items() {
    let (mut w, s) = setup();
    let project = s.project.clone();
    let reviewer = w.role("Reviewer", |r| r.scope = Scope::Project { project: project.clone() });
    let hive = s.hive.clone();
    let workhorse = s.workhorse.clone();
    let workhorse_name = w.store.find::<Role>(workhorse.as_str()).unwrap().unwrap().name;

    // Held for the workhorse role: dispatched.
    let task = item(&mut w, &s, "Write it", Holder::Agent { role: Some(workhorse.clone()) });
    let mut create = s.dispatch("Writer", Some(&task));
    create.expected_holder_role = Some(workhorse.clone());
    let writer = created_id(&w.ok(World::agent(&hive), Command::ThreadCreate(create)));
    assert_eq!(w.item(&task).claim.map(|c| c.thread), Some(writer));

    // Held for anyone else, or for no role in particular: refused whole.
    let owner = w.owner.clone();
    for (title, holder, says) in [
        ("For the reviewer", Holder::Agent { role: Some(reviewer.clone()) }, "Reviewer"),
        ("For any agent", Holder::Agent { role: None }, "any role"),
        ("For no one", Holder::None, "no one"),
        ("For the member", Holder::Member { member: owner }, "member"),
    ] {
        let task = item(&mut w, &s, title, holder);
        let mut create = s.dispatch(title, Some(&task));
        create.expected_holder_role = Some(workhorse.clone());
        let refused = refused_atomically(&mut w, &hive, create);
        assert!(matches!(refused, Rejected::Conflict { .. }), "{title}: {refused:?}");
        let words = refused.to_string();
        assert!(words.contains(says) && words.contains(&workhorse_name), "{title}: {words}");
        assert!(w.item(&task).claim.is_none(), "{title}");
    }
}

#[test]
fn an_item_not_open_is_never_dispatched() {
    let (mut w, s) = setup();
    let hive = s.hive.clone();
    let member = w.member();

    let closed = item(&mut w, &s, "Closed", Holder::Agent { role: None });
    w.close(&closed, "Done by hand");
    let dropped = item(&mut w, &s, "Dropped", Holder::Agent { role: None });
    w.ok(member.clone(), Command::ItemDrop(ItemNote { retention_sources: Default::default(), item: dropped.clone(), note: "Not needed".into() }));
    let parked = item(&mut w, &s, "Parked", Holder::Agent { role: None });
    let until = w.now + DAY;
    w.ok(member, Command::ItemPark(ItemPark { item: parked.clone(), until: Some(until), event: None, epoch: None }));

    for (task, state) in [(closed, "closed"), (dropped, "dropped"), (parked, "later")] {
        let refused = refused_atomically(&mut w, &hive, s.dispatch(state, Some(&task)));
        assert!(matches!(refused, Rejected::Conflict { .. }), "{state}: {refused:?}");
        assert!(refused.to_string().contains(state), "{state}: {refused}");
    }
}

#[test]
fn a_missing_item_refuses_the_whole_create() {
    let (mut w, s) = setup();
    let hive = s.hive.clone();
    let missing: ItemId = "itm_01ARZ3NDEKTSV4RRFFQ69G5FAV".parse().unwrap();
    let refused = refused_atomically(&mut w, &hive, s.dispatch("Nothing to claim", Some(&missing)));
    assert!(matches!(refused, Rejected::NotFound { .. }), "{refused:?}");
}

#[test]
fn a_bad_lease_or_claim_field_without_an_item_is_invalid() {
    let (mut w, s) = setup();
    let task = item(&mut w, &s, "Write it", Holder::Agent { role: None });
    let hive = s.hive.clone();
    for lease in [0, -1, Millis::MAX] {
        let mut create = s.dispatch("Bad lease", Some(&task));
        create.claim_lease_ms = Some(lease);
        let refused = refused_atomically(&mut w, &hive, create);
        assert!(matches!(refused, Rejected::Invalid { .. }), "{lease}: {refused:?}");
    }
    let mut create = s.dispatch("Lease alone", None);
    create.claim_lease_ms = Some(HOUR);
    let refused = refused_atomically(&mut w, &hive, create);
    assert!(matches!(refused, Rejected::Invalid { .. }) && refused.to_string().contains("require `claim_item`"), "{refused:?}");
    let mut create = s.dispatch("Role alone", None);
    create.expected_holder_role = Some(s.workhorse.clone());
    let refused = refused_atomically(&mut w, &hive, create);
    assert!(matches!(refused, Rejected::Invalid { .. }) && refused.to_string().contains("require `claim_item`"), "{refused:?}");
    assert!(w.item(&task).claim.is_none());
}

#[test]
fn a_role_that_does_not_pick_it_up_is_refused_whole() {
    let (mut w, s) = setup();
    let project = s.project.clone();
    let reviewer = w.role("Reviewer", |r| r.scope = Scope::Project { project: project.clone() });
    let task = item(&mut w, &s, "Review it", Holder::Agent { role: Some(reviewer) });
    let hive = s.hive.clone();
    // A workhorse for a reviewer's item, with no expectation named.
    let refused = refused_atomically(&mut w, &hive, s.dispatch("Wrong role", Some(&task)));
    assert!(matches!(refused, Rejected::RoleMayNot { .. }), "{refused:?}");
    // Nor an item a member holds.
    let owner = w.owner.clone();
    let held = item(&mut w, &s, "The member's", Holder::Member { member: owner });
    let refused = refused_atomically(&mut w, &hive, s.dispatch("Member's item", Some(&held)));
    assert!(matches!(refused, Rejected::Conflict { .. }) && refused.to_string().contains("member"), "{refused:?}");
}

#[test]
fn a_paused_project_dispatches_nothing() {
    let (mut w, s) = setup();
    let task = item(&mut w, &s, "Write it", Holder::Agent { role: None });
    let hive = s.hive.clone();
    let member = w.member();
    w.ok(
        member,
        Command::ProjectPause(ProjectPause { project: s.project.clone(), reason: "On hold".into(), keep: Keep::default() }),
    );
    let refused = refused_atomically(&mut w, &hive, s.dispatch("While paused", Some(&task)));
    assert!(matches!(refused, Rejected::ProjectHeld { .. }), "{refused:?}");
}

#[test]
fn an_item_of_another_project_is_never_claimed() {
    let (mut w, s) = setup();
    let other = w.project("Autumn launch");
    let theirs_outcome = w.outcome(&other, "Their kit");
    let mut file = item_under(&theirs_outcome, "Their text");
    file.holder = Some(Holder::Agent { role: None });
    let member = w.member();
    let theirs = w.file(member.clone(), file).0;
    let hive = s.hive.clone();

    // A project's Hive for another project's item.
    let refused = refused_atomically(&mut w, &hive, s.dispatch("Across", Some(&theirs)));
    assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");

    // A thread outside any project for a project's item.
    let mut home = new_thread(None, "At home");
    home.claim_item = Some(theirs.clone());
    let was = snapshot(&w, Some(&theirs));
    let refused = w.refused(member.clone(), Command::ThreadCreate(home));
    assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
    assert_eq!(snapshot(&w, Some(&theirs)), was);

    // A project's thread for an item outside any project.
    let owner_thread = w.thread(None, "Owes it");
    let mut owed = item_under(&theirs_outcome, "Owed at home");
    owed.outcome = None;
    owed.thread = Some(owner_thread);
    owed.holder = Some(Holder::Agent { role: None });
    let owed = w.file(member, owed).0;
    assert_eq!(w.item(&owed).project, None);
    let refused = refused_atomically(&mut w, &hive, s.dispatch("Into home", Some(&owed)));
    assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
}

#[test]
fn the_items_place_and_paths_reach_the_new_thread_in_the_same_revision() {
    let (mut w, s) = setup();
    let studio = w.place("The studio", 2);
    let mut file = item_under(&s.outcome, "Grade the footage");
    file.holder = Some(Holder::Agent { role: None });
    file.place = Some(studio.clone());
    file.paths = vec!["/srv/footage".into()];
    let member = w.member();
    let task = w.file(member, file).0;
    let hive = s.hive.clone();

    let applied = w.ok(World::agent(&hive), Command::ThreadCreate(s.dispatch("Grader", Some(&task))));
    let grader = created_id(&applied);
    let row = thread_row(&w, &grader);
    assert_eq!(row.pinned_place.as_ref(), Some(&studio));
    assert!(row.paths.iter().any(|p| p == "/srv/footage"), "{:?}", row.paths);
    // The stored thread is the one the create answered for: its last write
    // is in the create's revision.
    assert_eq!(row.rev, applied.revision);
    let kinds: Vec<EventKind> = applied.events.iter().map(|e| e.kind).collect();
    for kind in [EventKind::ThreadCreated, EventKind::ThreadPlacePinned, EventKind::ThreadPathsSet, EventKind::ItemClaimed] {
        assert!(kinds.contains(&kind), "{kind:?} in {kinds:?}");
    }
    assert_eq!(w.item(&task).claim.map(|c| c.thread), Some(grader));
}

#[test]
fn a_create_without_claim_item_is_as_before() {
    let (mut w, s) = setup();
    let task = item(&mut w, &s, "Write it", Holder::Agent { role: None });
    let hive = s.hive.clone();
    let applied = w.ok(World::agent(&hive), Command::ThreadCreate(s.dispatch("Plain", None)));
    let plain = created_id(&applied);
    assert!(applied.events.iter().all(|e| e.kind != EventKind::ItemClaimed));
    assert!(w.item(&task).claim.is_none());
    // And it may claim for itself as ever.
    w.claim(&plain, &task, HOUR).unwrap();
    assert_eq!(w.item(&task).claim.map(|c| c.thread), Some(plain));

    // The new fields are left out of what is sent when unused, and an older
    // sender's create reads as one with none.
    let create = s.dispatch("Plain", None);
    let sent = serde_json::to_value(&create).unwrap();
    for field in ["claim_item", "claim_lease_ms", "expected_holder_role"] {
        assert!(sent.get(field).is_none(), "{field} in {sent}");
    }
    let old: ThreadCreate = serde_json::from_value(serde_json::json!({ "title": "Old" })).unwrap();
    assert_eq!((old.claim_item, old.claim_lease_ms, old.expected_holder_role), (None, None, None));
}

// ------------------------------------------------------------ fix round

#[test]
fn claim_and_renew_refuse_a_lease_past_the_end_of_time() {
    let (mut w, s) = setup();
    let task = item(&mut w, &s, "Write it", Holder::Agent { role: None });
    let worker = w.thread(Some(&s.project), "Writer");
    let claim = |lease: Millis| Command::ItemClaim(ItemClaim { item: task.clone(), thread: Some(worker.clone()), lease });
    let renew = |lease: Millis| Command::ItemRenew(ItemClaim { item: task.clone(), thread: Some(worker.clone()), lease });

    let refused = refused_unchanged(&mut w, World::agent(&worker), claim(Millis::MAX), Some(&task));
    assert!(matches!(refused, Rejected::Invalid { .. }), "{refused:?}");
    w.ok(World::agent(&worker), claim(HOUR));
    let refused = refused_unchanged(&mut w, World::agent(&worker), renew(Millis::MAX), Some(&task));
    assert!(matches!(refused, Rejected::Invalid { .. }), "{refused:?}");
    // A good renewal still goes through, with its lapse where it should be.
    w.ok(World::agent(&worker), renew(2 * HOUR));
    assert_eq!(w.item(&task).claim.map(|c| c.lease_until), Some(w.now + 2 * HOUR));

    // A dispatch with a bad lease is invalid even for an item held already.
    let hive = s.hive.clone();
    for lease in [0, Millis::MAX] {
        let mut create = s.dispatch("Bad lease", Some(&task));
        create.claim_lease_ms = Some(lease);
        let refused = refused_atomically(&mut w, &hive, create);
        assert!(matches!(refused, Rejected::Invalid { .. }), "{lease}: {refused:?}");
    }
}

#[test]
fn an_expected_role_other_than_the_new_threads_is_invalid_and_names_nothing() {
    let (mut w, s) = setup();
    let project = s.project.clone();
    let reviewer = w.role("Reviewer", |r| r.scope = Scope::Project { project: project.clone() });
    let elsewhere = w.project("Another client");
    let secret = w.role("Secret auditor", |r| r.scope = Scope::Project { project: elsewhere.clone() });
    let bogus: RoleId = "rol_01ARZ3NDEKTSV4RRFFQ69G5FAV".parse().unwrap();
    let task = item(&mut w, &s, "Write it", s.held_for_workhorse());
    let hive = s.hive.clone();
    for expected in [reviewer, secret, bogus] {
        let mut create = s.dispatch("Mismatched", Some(&task));
        create.expected_holder_role = Some(expected.clone());
        let refused = refused_atomically(&mut w, &hive, create);
        assert!(matches!(refused, Rejected::Invalid { .. }), "{expected}: {refused:?}");
        let words = refused.to_string();
        assert!(words.contains("must match the new thread's role"), "{words}");
        assert!(!words.contains("Secret auditor") && !words.contains("Reviewer"), "it names no role: {words}");
    }
    assert!(w.item(&task).claim.is_none());
}

#[test]
fn a_workhorse_dispatches_helpers_only_as_far_as_its_role_goes() {
    let (mut w, s) = setup();
    let project = s.project.clone();
    let hive = s.hive.clone();
    let mine = item(&mut w, &s, "The worker's", s.held_for_workhorse());
    let worker = created_id(&w.ok(World::agent(&hive), Command::ThreadCreate(s.dispatch("Worker", Some(&mine)))));

    // (a) A helper in its own role, with an item of its own: made and claimed.
    let theirs = item(&mut w, &s, "The helper's", s.held_for_workhorse());
    let mut helper = new_thread(Some(&project), "Helper");
    helper.claim_item = Some(theirs.clone());
    let helper = created_id(&w.ok(World::agent(&worker), Command::ThreadCreate(helper)));
    assert_eq!(thread_row(&w, &helper).role.as_ref(), Some(&s.workhorse));
    assert_eq!(w.item(&theirs).claim.map(|c| c.thread), Some(helper));

    // (b) A role that decides more than its own: refused whole.
    let decider = w.role("Decider", |r| {
        r.scope = Scope::Project { project: project.clone() };
        r.may_decide = vec!["outside".into()];
    });
    let open = item(&mut w, &s, "Anyone's", Holder::Agent { role: None });
    let mut wider = new_thread(Some(&project), "Wider");
    wider.role = Some(decider);
    wider.claim_item = Some(open.clone());
    let refused = refused_atomically(&mut w, &worker, wider);
    assert!(matches!(refused, Rejected::RoleMayNot { .. }), "{refused:?}");

    // (c) Its own live claim, for a helper: refused whole, the claim kept,
    // and told to start the helper without `claim_item` instead.
    let mut again = new_thread(Some(&project), "Takes the worker's");
    again.claim_item = Some(mine.clone());
    let refused = refused_atomically(&mut w, &worker, again);
    assert!(matches!(refused, Rejected::Conflict { .. }), "{refused:?}");
    let said = refused.to_string();
    assert!(said.contains("already holds the live claim") && said.contains("without `claim_item`") && said.contains("`item_renew`"), "{said}");
    assert_eq!(w.item(&mine).claim.map(|c| c.thread), Some(worker.clone()));

    // (d) Its helper starting a helper of its own with the worker's item:
    // refused whole, told to work under its parent's claim.
    let mut under = new_thread(Some(&project), "Under the worker");
    under.parent = Some(ThreadParent { thread: worker.clone(), parent_as: ParentAs::Helper });
    let under = created_id(&w.ok(World::agent(&worker), Command::ThreadCreate(under)));
    let mut deeper = new_thread(Some(&project), "Takes it too");
    deeper.claim_item = Some(mine.clone());
    let refused = refused_atomically(&mut w, &under, deeper);
    assert!(matches!(refused, Rejected::Conflict { .. }), "{refused:?}");
    let said = refused.to_string();
    assert!(said.contains(&format!("parent {worker} already holds the live claim")) && said.contains(&format!("naming `thread: {worker}`")), "{said}");
    assert_eq!(w.item(&mine).claim.map(|c| c.thread), Some(worker));
}

#[test]
fn a_members_discussion_claims_only_what_its_hive_role_picks_up() {
    let (mut w, s) = setup();
    let member = w.member();
    for (title, holder) in [("Unassigned", Holder::Agent { role: None }), ("Nobody's", Holder::None)] {
        let task = item(&mut w, &s, title, holder);
        let mut talk = new_thread(Some(&s.project), title);
        talk.claim_item = Some(task.clone());
        let talk = created_id(&w.ok(member.clone(), Command::ThreadCreate(talk)));
        let hive_role = w.project_role(&s.project, ProjectRole::Hive);
        assert_eq!(thread_row(&w, &talk).role, Some(hive_role));
        assert_eq!(w.item(&task).claim.map(|c| c.thread), Some(talk), "{title}");
    }
    let workhorse_item = item(&mut w, &s, "The workhorse's", s.held_for_workhorse());
    let mut talk = new_thread(Some(&s.project), "Wrong role");
    talk.claim_item = Some(workhorse_item);
    let refused = refused_atomically_as(&mut w, member, talk);
    assert!(matches!(refused, Rejected::RoleMayNot { .. }), "{refused:?}");
}

#[test]
fn a_thread_outside_projects_claims_an_item_outside_projects() {
    let (mut w, s) = setup();
    let owes = w.thread(None, "Owes it");
    let mut file = item_under(&s.outcome, "Owed at home");
    file.outcome = None;
    file.thread = Some(owes);
    file.holder = Some(Holder::Agent { role: None });
    let member = w.member();
    let task = w.file(member.clone(), file).0;
    let mut home = new_thread(None, "At home");
    home.claim_item = Some(task.clone());
    let home = created_id(&w.ok(member, Command::ThreadCreate(home)));
    assert_eq!(thread_row(&w, &home).project, None);
    assert_eq!(w.item(&task).claim.map(|c| c.thread), Some(home));
}

#[test]
fn a_dispatch_names_no_thread_id_and_a_refused_one_leaves_nothing() {
    let (mut w, s) = setup();
    let hive = s.hive.clone();
    let closed = item(&mut w, &s, "Closed", Holder::Agent { role: None });
    w.close(&closed, "Done by hand");
    refused_atomically(&mut w, &hive, s.dispatch("Refused", Some(&closed)));
    // A thread's id is the record's to mint (#7197): one Hive names is
    // refused, alike whether the dispatch would be refused or made.
    let id: ThreadId = "thr_01ARZ3NDEKTSV4RRFFQ69G5FAV".parse().unwrap();
    for create in [s.dispatch("Refused", Some(&closed)), s.dispatch("Made", None)] {
        let create = ThreadCreate { id: Some(id.clone()), ..create };
        assert_eq!(refused_atomically(&mut w, &hive, create), Rejected::invalid(pill_record::CHOSEN_ID_REFUSED));
    }
    let made = created_id(&w.ok(World::agent(&hive), Command::ThreadCreate(s.dispatch("Made", None))));
    assert_ne!(made, id);
}

/// A member still names the id of a thread they start: one whose dispatch
/// is refused (a closed item, checked after its id is taken,
/// `run::create_thread`) is refused whole, so the id it named is still
/// free, and the same id is then made.
#[test]
fn a_refused_member_dispatch_leaves_its_chosen_thread_id_free() {
    let (mut w, s) = setup();
    let closed = item(&mut w, &s, "Closed", Holder::Agent { role: None });
    w.close(&closed, "Done by hand");
    let id: ThreadId = "thr_01ARZ3NDEKTSV4RRFFQ69G5FAW".parse().unwrap();
    // A member's thread in a project is a discussion with its Hive: no role.
    let mut create = new_thread(Some(&s.project), "Refused");
    create.claim_item = Some(closed);
    create.id = Some(id.clone());
    let member = w.member();
    let refused = refused_atomically_as(&mut w, member.clone(), create);
    assert_ne!(refused, Rejected::invalid(pill_record::CHOSEN_ID_REFUSED), "a member names an id");
    assert!(!matches!(refused, Rejected::Exists { .. }), "{refused:?}");
    assert!(w.store.find::<Thread>(id.as_str()).unwrap().is_none(), "no thread was left under {id}");
    // The id is still free: the same member's next thread takes it.
    let mut made = new_thread(Some(&s.project), "Made");
    made.id = Some(id.clone());
    assert_eq!(created_id(&w.ok(member, Command::ThreadCreate(made))), id);
}

#[test]
fn after_the_sweep_lapses_a_lease_a_dispatch_takes_the_item_and_clears_stuck() {
    let (mut w, s) = setup();
    let task = item(&mut w, &s, "Write it", s.held_for_workhorse());
    let hive = s.hive.clone();
    let mut create = s.dispatch("First", Some(&task));
    create.claim_lease_ms = Some(HOUR);
    w.ok(World::agent(&hive), Command::ThreadCreate(create));
    let member = w.member();
    w.ok(member, Command::ItemStuck(ItemStuck { retention_sources: Default::default(), item: task.clone(), reason: "Waiting on the printer".into(), epoch: None }));
    assert!(w.item(&task).stuck.is_some());

    w.pass(HOUR);
    w.tick();
    assert!(w.item(&task).claim.is_none(), "the sweep lapsed the lease");
    let applied = w.ok(World::agent(&hive), Command::ThreadCreate(s.dispatch("Second", Some(&task))));
    let second = created_id(&applied);
    let item = w.item(&task);
    assert_eq!(item.claim.map(|c| c.thread), Some(second));
    assert!(item.stuck.is_none(), "a fresh claim clears what was said stuck");
    let claimed = applied.events.iter().find(|e| e.kind == EventKind::ItemClaimed).unwrap();
    assert!(claimed.detail["took_over_from"].is_null(), "nothing was held to take over");
}

#[test]
fn an_item_in_a_sealed_compartment_is_refused_as_missing() {
    let (mut w, s) = setup();
    let member = w.member();
    let secret = w.project("Client X");
    let sealed: CompartmentId = made(&w.ok(
        member.clone(),
        Command::CompartmentCreate(CompartmentCreate { id: None, name: "Client X".into(), sealed: true }),
    ));
    w.ok(member.clone(), Command::ProjectSetCompartment(ProjectSetCompartment { project: secret.clone(), compartment: Some(sealed) }));
    let kit = w.outcome(&secret, "Their kit");
    let mut file = item_under(&kit, "Their text");
    file.holder = Some(Holder::Agent { role: None });
    let theirs = w.file(member, file).0;
    let hive = s.hive.clone();

    let refused = refused_atomically(&mut w, &hive, s.dispatch("Probe", Some(&theirs)));
    assert!(matches!(refused, Rejected::NotFound { .. }), "{refused:?}");
    // Word for word what a missing item gets, but for its id.
    let missing: ItemId = "itm_01ARZ3NDEKTSV4RRFFQ69G5FAV".parse().unwrap();
    let gone = refused_atomically(&mut w, &hive, s.dispatch("Probe", Some(&missing)));
    assert_eq!(refused.to_string().replace(theirs.as_str(), "ID"), gone.to_string().replace(missing.as_str(), "ID"));
}
