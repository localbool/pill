//! The six thread tools a project's worker is offered again once the record
//! guards them (`#5942`): `thread.rename`, `thread.link`,
//! `thread.queued_move`, `thread.queued_cancel`, `wake.set` and
//! `wake.cancel`. A non-Hive worker uses each only on its own line (itself
//! and the threads it started, at any depth: `registry::answers_for`), and
//! a wake on an item only of its own project (`item::own_project`): parking
//! is the Hive's, so a worker never brings another project's parked work
//! back early, nor cancels the wake that brings it back.
//!
//! Refused, each leaves the thread, the item and every wake as it was: its
//! project's Hive and a sibling worker as not allowed (it sees them), the
//! owner's assistant thread and a sealed thread as not there, word for
//! word as an id that names no thread; another open project's item as
//! another project's, and a sealed project's item as not there.
//!
//! Parking and timed holds stay the Hive's inside the worker's own
//! project too: a worker sets no wake on a parked item, and cancels none on
//! a parked or time-held one (only a wake firing ends either, so a
//! cancelled one would leave the work put for good). Nor does it link a
//! thread to an outcome while its project is paused or stopped (a kept
//! outcome would carry the thread through the pause); it still unlinks.
//!
//! `itm_01M9J10QD35VJF4EHBX9MZXRN1` (follow-up to `#6799` P1-2; Review 1
//! `#9156` P2-1, P2-2, M4).
//!
//! Run with `cargo test -p pill-record --test helpers worker_thread_tools_guarded::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use serde_json::{json, Value};

const GHOST_THREAD: &str = "thr_01JD0000000000000000000000";
const GHOST_WAKE: &str = "wak_01JD0000000000000000000000";
const GHOST_ITEM: &str = "itm_01JD0000000000000000000000";
const OWNER_PHONE: &str = "+15550100";
const SENDBLUE: &str = "dev.pill.sendblue";
const SOON: Millis = 3_000_000_000_000;
const SOMEDAY: Millis = 4_102_444_800_000;

fn command(name: &str, args: Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"))
}

fn id<T: std::str::FromStr>(s: &str) -> T
where
    T::Err: std::fmt::Debug,
{
    s.parse().expect("a well-formed id")
}

fn row(w: &World, thread: &ThreadId) -> Thread {
    w.store.find::<Thread>(thread.as_str()).unwrap().expect("the thread is there")
}

fn snapshot(w: &World, thread: &ThreadId) -> Value {
    serde_json::to_value(row(w, thread)).unwrap()
}

fn item_snapshot(w: &World, item: &ItemId) -> Value {
    serde_json::to_value(w.item(item)).unwrap()
}

/// Every wake in the record, as it is.
fn all_wakes(w: &World) -> Value {
    serde_json::to_value(w.store.all::<Wake>().unwrap()).unwrap()
}

fn wake_on(thread: &ThreadId, due_at: Millis) -> Command {
    Command::WakeSet(WakeSet { id: None, target: WakeTarget::Thread { thread: thread.clone() }, due_at: Some(due_at), event: None })
}

fn wake_for(item: &ItemId, due_at: Millis) -> Command {
    Command::WakeSet(WakeSet { id: None, target: WakeTarget::Item { item: item.clone() }, due_at: Some(due_at), event: None })
}

fn cancel(wake: &WakeId) -> Command {
    Command::WakeCancel(OnWake { wake: wake.clone() })
}

fn says(thread: &ThreadId, text: &str) -> Command {
    Command::ThreadSend(ThreadText { thread: thread.clone(), text: text.into(), mentions: Vec::new(), execution_target: None, draft: None })
}

/// The id of the message waiting in `thread`'s queue with this text.
fn queued(w: &World, thread: &ThreadId, text: &str) -> String {
    row(w, thread).queued.iter().find(|m| m.text == text).unwrap_or_else(|| panic!("{text:?} is queued")).id.clone()
}

/// A command naming a thread, that may close over what else it names.
type MakeWith = Box<dyn Fn(&ThreadId) -> Command>;

/// A helper `parent` starts itself, in its own project.
fn started_by(w: &mut World, parent: &ThreadId, project: &ProjectId, title: &str) -> ThreadId {
    made(&w.ok(World::agent(parent), Command::ThreadCreate(new_thread(Some(project), title))))
}

/// The owner's conversation with the assistant, on an iMessage line.
fn owners_assistant(w: &mut World) -> ThreadId {
    let plugin = PluginInstall {
        id: SENDBLUE.into(),
        name: "iMessage".into(),
        version: "1.0.0".into(),
        kind: "channel".into(),
        manifest_hash: "sha256:1".into(),
        source: PluginSource::BuiltIn,
        package: format!("/hub/plugins/{SENDBLUE}"),
        permissions: PluginPermissions::default(),
        offers: PluginOffers {
            audience: Audience::Groups,
            addresses: vec!["phone".into(), "email".into(), "group_id".into()],
            voices: false,
            ..PluginOffers::default()
        },
    };
    w.hub(Command::HubPluginBuiltIn(plugin)).unwrap();
    let owner = ChannelAddress { kind: "phone".into(), address: OWNER_PHONE.into() };
    w.ok(
        w.member(),
        Command::ChannelAdd(ChannelAdd { name: "imessage".into(), plugin: Some(SENDBLUE.into()), assistant: true, member_address: Some(owner.clone()), ..ChannelAdd::default() }),
    );
    w.ok(Actor::Hub, Command::HubChannelReceived(ChannelReceived::text("imessage", owner, "what's on today?", 1)));
    w.store
        .all::<Thread>()
        .unwrap()
        .into_iter()
        .find(|t| t.assistant.as_ref().is_some_and(|tag| tag.contact_tier == Tier::Owner))
        .expect("the owner's conversation")
        .id
}

/// A sealed compartment holding one project.
fn sealed_project(w: &mut World, name: &str) -> ProjectId {
    let compartment: CompartmentId = made(&w.ok(w.member(), command("compartment.create", json!({ "name": format!("{name}'s wall"), "sealed": true }))));
    let project = w.project(name);
    w.ok(w.member(), command("project.set_compartment", json!({ "project": project, "compartment": compartment })));
    project
}

/// The world each test starts from: an open project (`launch`) with its
/// Hive, a worker, the worker's sibling and an outcome; another open
/// project (`shop`) and a sealed one (`client`).
struct Scene {
    launch: ProjectId,
    outcome: OutcomeId,
    hive: ThreadId,
    worker: ThreadId,
    sibling: ThreadId,
    shop: ProjectId,
    client: ProjectId,
}

fn scene(w: &mut World) -> Scene {
    let launch = w.project("Spring launch");
    let outcome = w.outcome(&launch, "The launch");
    let hive = w.hive(&launch);
    let worker = w.thread(Some(&launch), "Print quotes");
    let sibling = w.thread(Some(&launch), "Book the venue");
    let shop = w.project("The shop");
    let client = sealed_project(w, "Client A");
    Scene { launch, outcome, hive, worker, sibling, shop, client }
}

/// The worker is not its Hive: a non-Hive role, and no Hive answers for
/// threads through it.
fn is_a_plain_worker(w: &World, s: &Scene) {
    let workhorse = w.project_role(&s.launch, ProjectRole::Workhorse);
    assert_eq!(row(w, &s.worker).role.as_ref(), Some(&workhorse), "the worker is its project's workhorse");
    assert_ne!(s.worker, s.hive);
}

/// Its project's Hive and a sibling worker: the worker sees them, and is
/// refused each of the six as not allowed. Nothing of them changes, and no
/// wake is set or cancelled.
#[test]
fn a_worker_renames_links_requeues_and_wakes_neither_its_hive_nor_a_sibling() {
    let mut w = World::new();
    let s = scene(&mut w);
    is_a_plain_worker(&w, &s);

    for (who, kept) in [("its Hive", s.hive.clone()), ("a sibling", s.sibling.clone())] {
        w.ok(w.member(), says(&kept, &format!("For {who}")));
        let message = queued(&w, &kept, &format!("For {who}"));
        let wake: WakeId = made(&w.ok(w.member(), wake_on(&kept, SOMEDAY)));
        let tries = [
            ("thread.rename", command("thread.rename", json!({ "thread": kept, "title": "Mine now" }))),
            ("thread.link", command("thread.link", json!({ "thread": kept, "outcome": s.outcome, "on": true }))),
            ("thread.link off", command("thread.link", json!({ "thread": kept, "outcome": s.outcome, "on": false }))),
            ("thread.queued_move", command("thread.queued_move", json!({ "thread": kept, "message": message, "to": 0 }))),
            ("thread.queued_cancel", command("thread.queued_cancel", json!({ "thread": kept, "message": message }))),
            ("wake.set", wake_on(&kept, SOON)),
            ("wake.cancel", cancel(&wake)),
        ];
        for (what, make) in tries {
            let what = format!("worker -> {who}, {what}");
            let (before, wakes_before) = (snapshot(&w, &kept), all_wakes(&w));
            let refused = w.refused(World::agent(&s.worker), make);
            assert!(matches!(refused, Rejected::NotAllowed { .. }), "{what}: {refused:?}");
            assert_eq!(snapshot(&w, &kept), before, "{what}: the thread changed");
            assert_eq!(all_wakes(&w), wakes_before, "{what}: a wake changed");
        }
        assert_eq!(w.store.find::<Wake>(wake.as_str()).unwrap().unwrap().state, WakeState::Pending, "{who}");
    }
}

/// The owner's assistant thread and a sealed project's thread: refused as no
/// thread at all, word for word as an id that names none; a wake on either
/// as no wake at all. Nothing of them changes.
#[test]
fn the_owners_assistant_and_a_sealed_thread_read_as_missing_to_a_worker() {
    let mut w = World::new();
    let s = scene(&mut w);
    let owner = owners_assistant(&mut w);
    let sealed = w.thread(Some(&s.client), "Client A plans");
    let ghost: ThreadId = id(GHOST_THREAD);

    let outcome = s.outcome.clone();
    let tries: Vec<(&str, MakeWith)> = vec![
        ("thread.rename", Box::new(|t| command("thread.rename", json!({ "thread": t, "title": "Peek inside" })))),
        ("thread.link", Box::new(move |t| command("thread.link", json!({ "thread": t, "outcome": outcome, "on": true })))),
        ("thread.queued_move", Box::new(|t| command("thread.queued_move", json!({ "thread": t, "message": "msg_peek", "to": 0 })))),
        ("thread.queued_cancel", Box::new(|t| command("thread.queued_cancel", json!({ "thread": t, "message": "msg_peek" })))),
        ("wake.set", Box::new(|t| wake_on(t, SOMEDAY))),
    ];
    for (who, kept) in [("the owner's assistant", &owner), ("a sealed thread", &sealed)] {
        for (what, make) in &tries {
            let what = format!("worker -> {who}, {what}");
            let (before, wakes_before) = (snapshot(&w, kept), all_wakes(&w));
            let refused = w.refused(World::agent(&s.worker), make(kept));
            let gone = w.refused(World::agent(&s.worker), make(&ghost));
            let (Rejected::NotFound { row: kept_row }, Rejected::NotFound { .. }) = (&refused, &gone) else {
                panic!("{what}: refused as {refused:?} and {gone:?}, not both as nothing");
            };
            assert_eq!((kept_row.kind, kept_row.id.as_str()), (RowKind::Thread, kept.as_str()), "{what}");
            assert_eq!(format!("{refused:?}").replace(kept.as_str(), "<id>"), format!("{gone:?}").replace(GHOST_THREAD, "<id>"), "{what}");
            assert_eq!(snapshot(&w, kept), before, "{what}: the thread changed");
            assert_eq!(all_wakes(&w), wakes_before, "{what}: a wake changed");
        }
        let wake: WakeId = made(&w.ok(w.member(), wake_on(kept, SOMEDAY)));
        let refused = w.refused(World::agent(&s.worker), cancel(&wake));
        let gone = w.refused(World::agent(&s.worker), cancel(&id(GHOST_WAKE)));
        assert!(matches!(&refused, Rejected::NotFound { row } if row.kind == RowKind::Wake), "worker -> {who}, wake.cancel: {refused:?}");
        assert_eq!(format!("{refused:?}").replace(wake.as_str(), "<id>"), format!("{gone:?}").replace(GHOST_WAKE, "<id>"), "{who}");
        assert_eq!(w.store.find::<Wake>(wake.as_str()).unwrap().unwrap().state, WakeState::Pending, "{who}");
    }
}

/// Another project's items: an open project's (owed, or parked by its
/// Hive) is refused as another project's, a sealed project's as no item at
/// all. The worker neither sets a wake that would bring parked work back
/// early nor cancels the wake that brings it back: the item stays parked
/// and its wake pending.
#[test]
fn a_worker_wakes_no_other_projects_item_and_unparks_none() {
    let mut w = World::new();
    let s = scene(&mut w);
    let shop_outcome = w.outcome(&s.shop, "Open the shop");
    let (owed, _) = w.file(w.member(), item_under(&shop_outcome, "Stock the shelves"));
    let (parked, _) = w.file(w.member(), item_under(&shop_outcome, "Hire a cashier"));
    let shop_hive = w.hive(&s.shop);
    w.ok(World::agent(&shop_hive), command("item.park", json!({ "item": parked, "until": SOMEDAY })));
    assert_eq!(w.item(&parked).state, ItemState::Later, "parked by its Hive");
    let park_wake = w
        .store
        .all::<Wake>()
        .unwrap()
        .into_iter()
        .find(|k| k.target == WakeTarget::Item { item: parked.clone() } && k.state == WakeState::Pending)
        .expect("the park's wake")
        .id;
    let owed_wake: WakeId = made(&w.ok(w.member(), wake_for(&owed, SOMEDAY)));

    for (what, item, make) in [
        ("wake.set, owed", &owed, wake_for(&owed, SOON)),
        ("wake.set, parked", &parked, wake_for(&parked, SOON)),
        ("wake.cancel, owed", &owed, cancel(&owed_wake)),
        ("wake.cancel, the park's", &parked, cancel(&park_wake)),
    ] {
        let what = format!("worker -> another project's item, {what}");
        let (before, wakes_before) = (item_snapshot(&w, item), all_wakes(&w));
        let refused = w.refused(World::agent(&s.worker), make);
        assert!(
            matches!(&refused, Rejected::NotAllowed { reason } if reason.contains("items of its own project only")),
            "{what}: {refused:?}"
        );
        assert_eq!(item_snapshot(&w, item), before, "{what}: the item changed");
        assert_eq!(all_wakes(&w), wakes_before, "{what}: a wake changed");
    }
    assert_eq!(w.item(&parked).state, ItemState::Later, "still parked");

    // A sealed project's item is not there, word for word as a missing id.
    let client_outcome = w.outcome(&s.client, "Client A's audit");
    let (sealed_item, _) = w.file(w.member(), item_under(&client_outcome, "Reconcile the ledger"));
    let before = all_wakes(&w);
    let refused = w.refused(World::agent(&s.worker), wake_for(&sealed_item, SOON));
    let gone = w.refused(World::agent(&s.worker), wake_for(&id(GHOST_ITEM), SOON));
    assert!(matches!(&refused, Rejected::NotFound { row } if row.kind == RowKind::Item), "{refused:?}");
    assert_eq!(format!("{refused:?}").replace(sealed_item.as_str(), "<id>"), format!("{gone:?}").replace(GHOST_ITEM, "<id>"));
    let sealed_wake: WakeId = made(&w.ok(w.member(), wake_for(&sealed_item, SOMEDAY)));
    let refused = w.refused(World::agent(&s.worker), cancel(&sealed_wake));
    let gone = w.refused(World::agent(&s.worker), cancel(&id(GHOST_WAKE)));
    assert!(matches!(&refused, Rejected::NotFound { row } if row.kind == RowKind::Wake), "{refused:?}");
    assert_eq!(
        format!("{refused} | {refused:?}").replace(sealed_wake.as_str(), "<id>"),
        format!("{gone} | {gone:?}").replace(GHOST_WAKE, "<id>"),
        "a sealed item's wake and no wake read alike"
    );
    assert_eq!(w.store.find::<Wake>(sealed_wake.as_str()).unwrap().unwrap().state, WakeState::Pending);
    let mut after = all_wakes(&w);
    after.as_array_mut().unwrap().retain(|k| k["id"] != json!(sealed_wake));
    assert_eq!(after, before, "no wake of the worker's was set");
}

/// Its own line: the worker renames, links, reorders and empties the queue
/// of, and wakes and stops waking itself, a helper it started and that
/// helper's helper; and wakes its own project's items.
#[test]
fn a_worker_uses_all_six_on_its_own_line_and_its_own_projects_items() {
    let mut w = World::new();
    let s = scene(&mut w);
    let helper = started_by(&mut w, &s.worker, &s.launch, "Write the tests");
    let grandchild = started_by(&mut w, &helper, &s.launch, "Check one case");
    let by = World::agent(&s.worker);

    for (who, to) in [("itself", &s.worker), ("its helper", &helper), ("its helper's helper", &grandchild)] {
        let renamed = w.ok(by.clone(), command("thread.rename", json!({ "thread": to, "title": format!("Renamed: {who}") })));
        assert_eq!(renamed.output, Output::Done, "{who}, thread.rename");
        assert_eq!(row(&w, to).title, format!("Renamed: {who}"));

        w.ok(by.clone(), command("thread.link", json!({ "thread": to, "outcome": s.outcome, "on": true })));
        assert_eq!(row(&w, to).outcomes, vec![s.outcome.clone()], "{who}, thread.link");
        w.ok(by.clone(), command("thread.link", json!({ "thread": to, "outcome": s.outcome, "on": false })));
        assert!(row(&w, to).outcomes.is_empty(), "{who}, thread.link off");

        // Messages the member queued: reordered and taken off by the worker.
        w.ok(w.member(), says(to, &format!("First, {who}")));
        w.ok(w.member(), says(to, &format!("Second, {who}")));
        let second = queued(&w, to, &format!("Second, {who}"));
        let first = queued(&w, to, &format!("First, {who}"));
        w.ok(by.clone(), command("thread.queued_move", json!({ "thread": to, "message": second, "to": 0 })));
        let order: Vec<String> = row(&w, to).queued.iter().map(|m| m.id.clone()).filter(|m| *m == first || *m == second).collect();
        assert_eq!(order, vec![second.clone(), first.clone()], "{who}, thread.queued_move");
        for message in [&first, &second] {
            w.ok(by.clone(), command("thread.queued_cancel", json!({ "thread": to, "message": message })));
            assert!(row(&w, to).queued.iter().all(|m| m.id != *message), "{who}, thread.queued_cancel");
        }

        let woken = w.ok(by.clone(), wake_on(to, SOMEDAY));
        assert!(matches!(woken.output, Output::Created { .. }), "{who}, wake.set: {:?}", woken.output);
        let wake: WakeId = made(&woken);
        assert_eq!(w.ok(by.clone(), cancel(&wake)).output, Output::Done, "{who}, wake.cancel");
        assert_eq!(w.store.find::<Wake>(wake.as_str()).unwrap().unwrap().state, WakeState::Cancelled);
        // A wake the member set on its line is the worker's to cancel too.
        let members: WakeId = made(&w.ok(w.member(), wake_on(to, SOMEDAY)));
        assert_eq!(w.ok(by.clone(), cancel(&members)).output, Output::Done, "{who}, the member's wake");
    }

    // Its own project's items: one it holds, and one of the project it
    // does not.
    let (mine, _) = w.file(w.member(), item_under(&s.outcome, "Get three quotes"));
    w.claim(&s.worker, &mine, 1_800_000).expect("the worker claims its project's item");
    let (ours, _) = w.file(w.member(), item_under(&s.outcome, "Pick the paper"));
    for (what, item) in [("the item it holds", &mine), ("its project's item", &ours)] {
        let woken = w.ok(by.clone(), wake_for(item, SOMEDAY));
        assert!(matches!(woken.output, Output::Created { .. }), "{what}, wake.set: {:?}", woken.output);
        let wake: WakeId = made(&woken);
        assert_eq!(w.item(item).wake_due, Some(SOMEDAY), "{what}");
        assert_eq!(w.ok(by.clone(), cancel(&wake)).output, Output::Done, "{what}, wake.cancel");
        assert_eq!(w.item(item).wake_due, None, "{what}");
    }
}

/// A message the worker queued itself, on a sibling or its Hive, is its own
/// to take back, though it manages neither thread.
#[test]
fn a_worker_takes_back_its_own_queued_message_anywhere_it_wrote() {
    let mut w = World::new();
    let s = scene(&mut w);
    for (who, to) in [("a sibling", s.sibling.clone()), ("its Hive", s.hive.clone())] {
        w.ok(World::agent(&s.worker), says(&to, &format!("From the worker to {who}")));
        let mine = queued(&w, &to, &format!("From the worker to {who}"));
        w.ok(World::agent(&s.worker), command("thread.queued_cancel", json!({ "thread": to, "message": mine })));
        assert!(row(&w, &to).queued.iter().all(|m| m.id != mine), "{who}: taken back");
    }
}

/// The wake that ends a park or a hold until a time, in its own project.
fn wake_of(w: &World, item: &ItemId) -> WakeId {
    w.store
        .all::<Wake>()
        .unwrap()
        .into_iter()
        .find(|k| k.target == WakeTarget::Item { item: item.clone() } && k.state == WakeState::Pending)
        .expect("the item's pending wake")
        .id
}

/// In its own project, a worker sets no wake on a parked item (it would
/// bring it back early) and cancels none on a parked or time-held item (it
/// would leave it put for good): refused as not allowed, the item and every
/// wake as they were. Its project's Hive and the member still do both.
#[test]
fn parked_and_time_held_work_in_its_own_project_stays_the_hives() {
    let mut w = World::new();
    let s = scene(&mut w);
    let (parked, _) = w.file(w.member(), item_under(&s.outcome, "Book the printer"));
    w.ok(World::agent(&s.hive), command("item.park", json!({ "item": parked, "until": SOMEDAY })));
    assert_eq!(w.item(&parked).state, ItemState::Later, "parked by its Hive");
    let park_wake = wake_of(&w, &parked);
    let (held, _) = w.file(w.member(), item_under(&s.outcome, "Wait for the quotes"));
    w.ok(w.member(), command("item.hold", json!({ "item": held, "holder": { "kind": "time", "until": SOMEDAY } })));
    assert!(matches!(w.item(&held).holder, Holder::Time { .. }), "held until a time");
    let hold_wake = wake_of(&w, &held);

    for (what, item, make, says) in [
        ("wake.cancel, the park's", &parked, cancel(&park_wake), "a parked or time-held item's wake is cancelled by the project's Hive, not a worker"),
        ("wake.cancel, the hold's", &held, cancel(&hold_wake), "a parked or time-held item's wake is cancelled by the project's Hive, not a worker"),
        ("wake.set, parked", &parked, wake_for(&parked, SOON), "a parked item is woken by the project's Hive, not a worker"),
    ] {
        let what = format!("worker -> its own project's item, {what}");
        let (before, wakes_before) = (item_snapshot(&w, item), all_wakes(&w));
        let refused = w.refused(World::agent(&s.worker), make);
        assert!(matches!(&refused, Rejected::NotAllowed { reason } if reason == says), "{what}: {refused:?}");
        assert_eq!(item_snapshot(&w, item), before, "{what}: the item changed");
        assert_eq!(all_wakes(&w), wakes_before, "{what}: a wake changed");
    }
    for wake in [&park_wake, &hold_wake] {
        assert_eq!(w.store.find::<Wake>(wake.as_str()).unwrap().unwrap().state, WakeState::Pending);
    }
    assert_eq!(w.item(&parked).state, ItemState::Later, "still parked");
    assert!(matches!(w.item(&held).holder, Holder::Time { .. }), "still held");

    // Its project's Hive and the member set and cancel them, as before.
    for (who, by) in [("its Hive", World::agent(&s.hive)), ("the member", w.member())] {
        for item in [&parked, &held] {
            let woken = w.ok(by.clone(), wake_for(item, SOON));
            assert!(matches!(woken.output, Output::Created { .. }), "{who}, wake.set: {:?}", woken.output);
            let wake: WakeId = made(&woken);
            assert_eq!(w.ok(by.clone(), cancel(&wake)).output, Output::Done, "{who}, wake.cancel");
        }
    }
    assert_eq!(w.ok(World::agent(&s.hive), cancel(&park_wake)).output, Output::Done, "the Hive cancels the park's wake");
    assert_eq!(w.ok(w.member(), cancel(&hold_wake)).output, Output::Done, "the member cancels the hold's wake");
}

/// While its project is paused or stopped, a worker links neither itself
/// nor its helper to an outcome (a kept one would carry them through it):
/// refused as not allowed, their outcomes as they were. It still unlinks;
/// its project's Hive and the member still link.
#[test]
fn a_worker_links_nothing_while_its_project_is_paused_or_stopped() {
    let mut w = World::new();
    let s = scene(&mut w);
    let helper = started_by(&mut w, &s.worker, &s.launch, "Write the tests");
    let kept = w.outcome(&s.launch, "Keep the press going");
    let link = |thread: &ThreadId, outcome: &OutcomeId, on: bool| command("thread.link", json!({ "thread": thread, "outcome": outcome, "on": on }));
    // Linked before: the worker may unlink once paused.
    for to in [&s.worker, &helper] {
        w.ok(World::agent(&s.worker), link(to, &s.outcome, true));
    }
    let keep = Keep { outcomes: vec![kept.clone()], ..Keep::default() };
    w.ok(w.member(), Command::ProjectPause(ProjectPause { project: s.launch.clone(), reason: "On hold".into(), keep: keep.clone() }));

    for (when, stopped) in [("paused", false), ("stopped", true)] {
        if stopped {
            w.ok(w.member(), command("project.resume", json!({ "project": s.launch })));
            for to in [&s.worker, &helper] {
                w.ok(World::agent(&s.worker), link(to, &s.outcome, true));
            }
            w.ok(w.member(), Command::ProjectStop(ProjectPause { project: s.launch.clone(), reason: "Stop".into(), keep: keep.clone() }));
        }
        for (who, to) in [("itself", &s.worker), ("its helper", &helper)] {
            for outcome in [&kept, &s.outcome] {
                let what = format!("{when}, worker links {who}");
                let before = snapshot(&w, to);
                let refused = w.refused(World::agent(&s.worker), link(to, outcome, true));
                assert!(
                    matches!(&refused, Rejected::NotAllowed { reason } if reason == "a worker links no thread to an outcome while its project is paused or stopped"),
                    "{what}: {refused:?}"
                );
                assert_eq!(snapshot(&w, to), before, "{what}: the thread changed");
            }
            // Unlinking still goes.
            w.ok(World::agent(&s.worker), link(to, &s.outcome, false));
            assert!(row(&w, to).outcomes.is_empty(), "{when}, worker unlinks {who}");
        }
        // Its project's Hive and the member link, and unlink again.
        for (who, by, to) in [("its Hive", World::agent(&s.hive), &s.worker), ("the member", w.member(), &helper)] {
            w.ok(by.clone(), link(to, &kept, true));
            assert_eq!(row(&w, to).outcomes, vec![kept.clone()], "{when}, {who} links");
            w.ok(by, link(to, &kept, false));
        }
    }
}
