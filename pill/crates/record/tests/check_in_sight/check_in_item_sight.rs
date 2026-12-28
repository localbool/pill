//! The check-in digest's item lists (stalled claims, stuck, needs
//! recovery, On you with no ask, stale and ready), each role's ready count,
//! what changed since the last check-in (closed, unblocked, lapsed and
//! stuck) and what is due name and count only the items the project's work
//! sees, and, read for a caller (`project.check_in_state`), whose owing
//! thread the caller sees too. An item owed by one of the assistant's
//! conversations (a helper of the owner's assistant moved out of the
//! project) or by a thread moved behind a sealed wall is named nowhere: not
//! its id, its title, nor a stuck item's reason, in the digest's row, its
//! words or what a scheduled check-in is told. What the hub tells a
//! check-in of items outside the digest (the ready summary, an outcome's
//! focus, a micro digest's closed, newly unblocked and waiting work) is
//! held the same, and a close the work does not see never counts toward a
//! close burst.
//!
//! `itm_01M9VSBNCAFJPY22M92MC5JJVB` (`#14094` N4) and
//! `itm_01M9XCX141Q7JVS624AB9KVQAP` (`#15990` OS1-OS5), `waves/active #18148`.
//!
//! Run with `cargo test -p pill-record --test check_in_sight check_in_item_sight::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::{CheckInDigest, CHECK_IN, CHECK_IN_LINE, DIGEST_HEAD, EVENT_COALESCE_MS, MICRO_DIGEST_HEAD, TOLD};

const SENDBLUE: &str = "dev.pill.sendblue";
const OWNER_PHONE: &str = "+1 555 0100";

// ----------------------------------------------------------------- setup

fn at(kind: &str, address: &str) -> ChannelAddress {
    ChannelAddress { kind: kind.into(), address: address.into() }
}

/// The iMessage line, with the owner's own conversation on it opened: his
/// assistant thread, outside every project.
fn imessage(w: &mut World) -> ThreadId {
    w.hub(Command::HubPluginBuiltIn(PluginInstall {
        id: SENDBLUE.into(),
        name: "iMessage".into(),
        version: "1.0.0".into(),
        kind: "channel".into(),
        manifest_hash: format!("sha256:{}", SENDBLUE.len()),
        source: PluginSource::BuiltIn,
        package: format!("/hub/plugins/{SENDBLUE}"),
        permissions: PluginPermissions { network: vec!["api.imessage.example".into()], public_webhook: true, files: Vec::new() },
        offers: PluginOffers { audience: Audience::Contacts, addresses: vec!["phone".into(), "email".into()], voices: false, ..PluginOffers::default() },
    }))
    .unwrap();
    w.ok(
        w.member(),
        Command::ChannelAdd(ChannelAdd {
            name: "iMessage".into(),
            plugin: Some(SENDBLUE.into()),
            assistant: true,
            member_address: Some(at("phone", OWNER_PHONE)),
            secrets: vec![
                SecretName { name: "api_key_id".into(), secret_ref: "sendblue/key-id".into(), value: None },
                SecretName { name: "api_secret".into(), secret_ref: "sendblue/secret".into(), value: None },
            ],
            ..ChannelAdd::default()
        }),
    );
    w.hub(Command::HubChannelReceived(ChannelReceived::text("iMessage", at("phone", OWNER_PHONE), "hi", 1))).unwrap();
    w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().assistant_thread.expect("his assistant")
}

fn move_to(w: &mut World, thread: &ThreadId, project: Option<&ProjectId>) {
    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: thread.clone(), project: project.cloned() }));
    assert_eq!(w.store.find::<Thread>(thread.as_str()).unwrap().unwrap().project.as_ref(), project, "moved");
}

/// A sealed project, with its own Hive.
fn sealed_project(w: &mut World, name: &str) -> ProjectId {
    let project = w.project(name);
    let vault: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: format!("{name}'s"), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: project.clone(), compartment: Some(vault) }));
    w.hive(&project);
    project
}

/// A helper of the owner's assistant started in `project`: the project's
/// work until it moves out to Home, where it is the owner's own.
fn owners_helper_in(w: &mut World, assistant: &ThreadId, project: &ProjectId, title: &str) -> ThreadId {
    let mut create = new_thread(Some(project), title);
    create.parent = Some(ThreadParent { thread: assistant.clone(), parent_as: ParentAs::Helper });
    made(&w.ok(w.member(), Command::ThreadCreate(create)))
}

/// An open, unclaimed item in `thread`'s project that `thread` owes, filed
/// by the member: ready to place (held for any role, never started by the
/// hub on its own), unless it waits on `waits`.
fn owed_by(w: &mut World, thread: &ThreadId, title: &str, waits: Option<&ItemId>) -> ItemId {
    let mut file = item_under(&"out_01JD0000000000000000000000".parse().unwrap(), title);
    file.outcome = None;
    file.thread = Some(thread.clone());
    file.holder = Some(Holder::Agent { role: None });
    file.auto_dispatch = Some(false);
    file.waits_on = waits.map(waits_on_item).into_iter().collect();
    let (item, _) = w.file(w.member(), file);
    assert_eq!(w.item(&item).thread.as_ref(), Some(thread), "the premise: {title} is owed by its thread");
    item
}

/// A ready item of the project's own work: held for its workhorse, which
/// the hub never starts on its own.
fn ready_work(w: &mut World, project: &ProjectId, outcome: &OutcomeId, title: &str, waits: Option<&ItemId>) -> ItemId {
    let workhorse = w.project_role(project, ProjectRole::Workhorse);
    let mut file = item_under(outcome, title);
    file.holder = Some(Holder::Agent { role: Some(workhorse) });
    file.auto_dispatch = Some(false);
    file.waits_on = waits.map(waits_on_item).into_iter().collect();
    w.file(w.member(), file).0
}

// ------------------------------------------------------------ check-ins

fn drain(w: &mut World, project: &ProjectId) {
    let threads: Vec<Thread> = w.store.all::<Thread>().unwrap().into_iter().filter(|t| t.project.as_ref() == Some(project)).collect();
    for thread in threads {
        for message in &thread.queued {
            w.ok(w.member(), Command::ThreadQueuedCancel(QueuedOne { thread: thread.id.clone(), message: message.id.clone() }));
        }
    }
}

fn is_check_in(t: &Thread) -> bool {
    matches!(&t.origin, ThreadOrigin::Hub { why, .. } if why == CHECK_IN)
}

fn check_ins(w: &World, project: &ProjectId) -> Vec<Thread> {
    let mut all: Vec<Thread> = w.store.all::<Thread>().unwrap().into_iter().filter(|t| t.project.as_ref() == Some(project) && is_check_in(t)).collect();
    all.sort_by_key(|t| t.created_rev);
    all
}

fn check_in_thread(w: &World, project: &ProjectId) -> Thread {
    check_ins(w, project).into_iter().rev().find(|t| t.state != ThreadState::Archived).expect("a check-in is opened")
}

/// What the hub told a thread, all of it, waiting in its queue.
fn told(w: &World, thread: &ThreadId) -> String {
    let row = w.store.find::<Thread>(thread.as_str()).unwrap().unwrap();
    row.queued.iter().filter(|m| m.id.starts_with(TOLD) && matches!(m.by, Actor::Hub)).map(|m| m.text.clone()).collect::<Vec<_>>().join("\n")
}

/// The schedule's next check-in comes due: the digest it is told.
fn scheduled(w: &mut World, project: &ProjectId) -> String {
    drain(w, project);
    w.pass(10 * MINUTE);
    w.tick();
    let thread = check_in_thread(w, project);
    let message = thread.queued.iter().find(|m| m.id.starts_with(TOLD) && matches!(m.by, Actor::Hub)).expect("the check-in is told");
    let text = message.text.strip_prefix("What happened:\n- ").expect("a told message");
    let (digest, standing) = text.rsplit_once("\n- ").expect("the digest, then the standing line");
    assert_eq!(standing, CHECK_IN_LINE, "{text}");
    assert!(digest.starts_with(DIGEST_HEAD), "{digest}");
    digest.to_owned()
}

/// The digest as `project.check_in_state` reads it now, for `caller`: the
/// row, its words, and the row as JSON.
fn read(w: &World, project: &ProjectId, caller: Option<&dyn Fn(&ThreadId) -> bool>) -> (CheckInDigest, String, String) {
    let (digest, text) = w.store.check_in_digest(project, w.now, caller, Some(&pill_record::ReadGate::open())).unwrap();
    let json = serde_json::to_string(&digest).unwrap();
    (digest, text, json)
}

// ------------------------------------------------------------- the lists

/// One item in each of the digest's item lists, all owed by one thread
/// (`who` names them apart): ready, stuck (with its reason), lapsed with
/// nobody on it (needs recovery), put back on the owner by an agent with
/// no ask (On you), and claimed by an idle worker (stalled). Once old
/// enough, the unclaimed ones are stale too.
struct Five {
    who: &'static str,
    ready: ItemId,
    stuck: ItemId,
    lapsed: ItemId,
    on_owner: ItemId,
    claimed: ItemId,
}

impl Five {
    fn all(&self) -> [&ItemId; 5] {
        [&self.ready, &self.stuck, &self.lapsed, &self.on_owner, &self.claimed]
    }

    fn title(&self, what: &str) -> String {
        format!("{} {what} task", self.who)
    }

    fn titles(&self) -> Vec<String> {
        ["ready", "stuck", "lapsed", "on-owner", "claimed"].iter().map(|what| self.title(what)).collect()
    }

    fn reason(&self) -> String {
        format!("{} is waiting on the venue", self.who)
    }
}

/// Files `Five` owed by `owner`, in `project`, and puts each in its state:
/// `lapser` claims one for five minutes (lapsed by the caller later),
/// `handler` claims one and hands it back to the owner, `idler` claims one
/// for days.
fn five(w: &mut World, owner: &ThreadId, who: &'static str, workers: &Workers) -> Five {
    let title = |what: &str| format!("{who} {what} task");
    let ready = owed_by(w, owner, &title("ready"), None);
    let stuck = owed_by(w, owner, &title("stuck"), None);
    w.ok(w.member(), Command::ItemStuck(ItemStuck { retention_sources: Default::default(), item: stuck.clone(), reason: format!("{who} is waiting on the venue"), epoch: None }));
    let lapsed = owed_by(w, owner, &title("lapsed"), None);
    w.ok(World::agent(&workers.lapser), Command::ItemClaim(ItemClaim { item: lapsed.clone(), thread: None, lease: 5 * MINUTE }));
    let on_owner = owed_by(w, owner, &title("on-owner"), None);
    w.ok(World::agent(&workers.handler), Command::ItemClaim(ItemClaim { item: on_owner.clone(), thread: None, lease: HOUR }));
    w.ok(
        World::agent(&workers.handler),
        Command::ItemHold(ItemHold { retention_sources: Default::default(), clear_target: false, target: None, item: on_owner.clone(), holder: Holder::Member { member: w.owner.clone() }, note: Some("needs the owner's eye".into()), epoch: None, auto_dispatch: None, handoff: None, handoff_post: None }),
    );
    let claimed = owed_by(w, owner, &title("claimed"), None);
    w.ok(World::agent(&workers.idler), Command::ItemClaim(ItemClaim { item: claimed.clone(), thread: None, lease: 50 * HOUR }));
    Five { who, ready, stuck, lapsed, on_owner, claimed }
}

struct Workers {
    lapser: ThreadId,
    handler: ThreadId,
    idler: ThreadId,
}

/// Each list's item ids, in the digest's row.
fn ids(digest: &CheckInDigest) -> [(&'static str, Vec<ItemId>, usize); 6] {
    [
        ("ready", digest.ready.iter().map(|r| r.item.clone()).collect(), digest.ready_count),
        ("stuck", digest.stuck.iter().map(|r| r.item.clone()).collect(), digest.stuck_count),
        ("needs_recovery", digest.needs_recovery.iter().map(|r| r.item.clone()).collect(), digest.needs_recovery_count),
        ("unasked_on_member", digest.unasked_on_member.iter().map(|r| r.item.clone()).collect(), digest.unasked_on_member_count),
        ("stale", digest.stale.iter().map(|r| r.item.clone()).collect(), digest.stale_count),
        ("stalled", digest.stalled.iter().map(|r| r.item.clone()).collect(), digest.stalled_count),
    ]
}

/// Every list names and counts the same: none is past its cap here, so a
/// count above what is named would be an item counted and not seen.
fn counts_are_what_is_named(digest: &CheckInDigest, who: &str, text: &str) {
    for (list, named, count) in ids(digest) {
        assert_eq!(named.len(), count, "{who}: {list} counts {count} but names {named:?}: {text}");
    }
}

/// `five` is in each list it should be: the premise the hidden checks
/// read on, and the positive control.
fn shown(digest: &CheckInDigest, text: &str, five: &Five, stale_too: bool, who: &str) {
    let lists = ids(digest);
    let has = |list: &str, item: &ItemId| lists.iter().any(|(name, named, _)| *name == list && named.contains(item));
    assert!(has("ready", &five.ready), "{who}: {}'s ready item is not ready: {text}", five.who);
    assert!(has("stuck", &five.stuck), "{who}: {}'s stuck item is not stuck: {text}", five.who);
    assert!(has("needs_recovery", &five.lapsed), "{who}: {}'s lapsed item needs no recovery: {text}", five.who);
    assert!(has("unasked_on_member", &five.on_owner), "{who}: {}'s item on the owner is not named: {text}", five.who);
    assert!(has("stalled", &five.claimed), "{who}: {}'s claimed item is not stalled: {text}", five.who);
    if stale_too {
        for item in [&five.ready, &five.stuck, &five.lapsed, &five.on_owner] {
            assert!(has("stale", item), "{who}: {}'s {item} is not stale: {text}", five.who);
        }
    }
    assert!(text.contains(&five.reason()), "{who}: {}'s stuck reason is not told: {text}", five.who);
}

/// Nothing of `five` is told: not in any list, nor its ids, titles or the
/// stuck reason anywhere in the digest's row or its words.
fn hidden(digest: &CheckInDigest, text: &str, json: &str, five: &Five, who: &str) {
    for (list, named, _) in ids(digest) {
        for item in five.all() {
            assert!(!named.contains(item), "{who}: {}'s {item} is in {list}: {text}", five.who);
        }
    }
    for item in five.all() {
        assert!(!text.contains(item.as_str()) && !json.contains(item.as_str()), "{who}: {}'s {item} is named: {text}", five.who);
    }
    for title in five.titles() {
        assert!(!text.contains(&title) && !json.contains(&title), "{who}: {title} is told: {text}");
    }
    assert!(!text.contains(&five.reason()) && !json.contains(&five.reason()), "{who}: {}'s stuck reason is told: {text}", five.who);
}

/// Each role's ready count: the workhorse's, which only the work's own
/// ready items are held for.
fn workhorse_ready(digest: &CheckInDigest, w: &World, launch: &ProjectId) -> u32 {
    let workhorse = w.project_role(launch, ProjectRole::Workhorse);
    digest.roles.iter().find(|r| r.role == workhorse).map(|r| r.ready).expect("the workhorse's room")
}

struct Desk {
    w: World,
    launch: ProjectId,
    /// A thread that stays the launch's: its items the work sees.
    ours: ThreadId,
    seen: Five,
    /// Owed by a helper of the owner's assistant moved out of the project.
    his: Five,
    /// Owed by a thread of the launch moved behind a sealed wall.
    walled: Five,
}

fn desk() -> Desk {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let outcome = w.outcome(&launch, "The press kit");
    w.hive(&launch);
    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);
    let assistant = imessage(&mut w);
    let vault = sealed_project(&mut w, "Client A");
    ready_work(&mut w, &launch, &outcome, "Keep the lights on", None);

    let workers = Workers {
        lapser: w.thread_in(&launch, &workhorse, "Lapser"),
        handler: w.thread_in(&launch, &workhorse, "Handler"),
        idler: w.thread_in(&launch, &workhorse, "Idler"),
    };
    let ours = w.discussion(&launch, "Print run");
    let helper = owners_helper_in(&mut w, &assistant, &launch, "Dinner notes");
    let brief = w.discussion(&launch, "Client brief");
    let seen = five(&mut w, &ours, "Ours", &workers);
    let his = five(&mut w, &helper, "His", &workers);
    let walled = five(&mut w, &brief, "Walled", &workers);
    // The five-minute claims lapse.
    w.pass(31 * MINUTE);
    w.tick();
    for five in [&seen, &his, &walled] {
        let lapsed = w.item(&five.lapsed);
        assert!(lapsed.claim.is_none() && !lapsed.past_claims.is_empty(), "the premise: {} lapsed: {lapsed:?}", five.who);
        assert!(w.item(&five.claimed).claim.is_some(), "the premise: {} still claimed", five.who);
    }

    // Before they move, the work sees every one of them, in every list.
    let (digest, text, _) = read(&w, &launch, None);
    for five in [&seen, &his, &walled] {
        shown(&digest, &text, five, false, "before the moves");
    }

    move_to(&mut w, &helper, None);
    move_to(&mut w, &brief, Some(&vault));
    for five in [&seen, &his, &walled] {
        for item in five.all() {
            let row = w.item(item);
            assert_eq!(row.project.as_ref(), Some(&launch), "the premise: {item} stays the launch's");
            assert_eq!(row.state, ItemState::Open, "the premise: {item} stays open");
        }
    }
    // Old enough to be stale, every one untouched since.
    w.pass(31 * DAY);
    Desk { w, launch, ours, seen, his, walled }
}

/// Read for the project's work, an item it does not see is in none of the
/// digest's lists, counted in none, and nothing of it is told; its own are
/// named in every list. A scheduled check-in is told the same.
#[test]
fn items_the_work_does_not_see_are_named_in_no_list_of_the_digest() {
    let Desk { mut w, launch, seen, his, walled, .. } = desk();

    let (digest, text, json) = read(&w, &launch, None);
    shown(&digest, &text, &seen, true, "the work");
    counts_are_what_is_named(&digest, "the work", &text);
    for five in [&his, &walled] {
        hidden(&digest, &text, &json, five, "the work");
    }
    assert_eq!((digest.stuck_count, digest.needs_recovery_count, digest.unasked_on_member_count, digest.stalled_count), (1, 1, 1, 1), "{text}");
    // Only "Keep the lights on" is held for the workhorse; the rest for any role.
    assert_eq!(workhorse_ready(&digest, &w, &launch), 1, "{text}");

    let told = scheduled(&mut w, &launch);
    assert!(told.contains(seen.stuck.as_str()) && told.contains(&seen.reason()), "the work's own are told: {told}");
    for five in [&his, &walled] {
        for item in five.all() {
            assert!(!told.contains(item.as_str()), "{}'s {item} is told: {told}", five.who);
        }
        for title in five.titles() {
            assert!(!told.contains(&title), "{title} is told: {told}");
        }
        assert!(!told.contains(&five.reason()), "{}'s stuck reason is told: {told}", five.who);
    }
}

/// Read for a caller (`project.check_in_state`), an item is named in a
/// list only when the caller sees the thread that owes it too; the
/// project's work seeing it is not enough.
#[test]
fn read_for_a_caller_an_item_is_named_only_where_the_caller_sees_its_owner() {
    let Desk { w, launch, ours, seen, his, walled } = desk();

    let everyone = |_: &ThreadId| true;
    let (digest, text, json) = read(&w, &launch, Some(&everyone));
    shown(&digest, &text, &seen, true, "a caller seeing every thread");
    counts_are_what_is_named(&digest, "a caller seeing every thread", &text);
    for five in [&his, &walled] {
        hidden(&digest, &text, &json, five, "a caller seeing every thread");
    }

    let not_ours = |thread: &ThreadId| thread != &ours;
    let (digest, text, json) = read(&w, &launch, Some(&not_ours));
    counts_are_what_is_named(&digest, "a caller not seeing the print run", &text);
    for five in [&seen, &his, &walled] {
        hidden(&digest, &text, &json, five, "a caller not seeing the print run");
    }
    assert_eq!((digest.stuck_count, digest.needs_recovery_count, digest.unasked_on_member_count, digest.stalled_count), (0, 0, 0, 0), "{text}");
}

/// Items held outside, or parked, with nothing to wake them are held to the
/// same sight: one owed by the owner's assistant's helper or behind a sealed
/// wall is neither named nor counted for the work, nor is one whose owner the
/// caller does not see, in the row, its words or a scheduled check-in.
#[test]
fn an_unscheduled_outside_item_the_work_does_not_see_is_named_nowhere() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let outcome = w.outcome(&launch, "The press kit");
    w.hive(&launch);
    let assistant = imessage(&mut w);
    let vault = sealed_project(&mut w, "Client A");
    ready_work(&mut w, &launch, &outcome, "Keep the lights on", None);
    let ours = w.discussion(&launch, "Print run");
    let helper = owners_helper_in(&mut w, &assistant, &launch, "Dinner notes");
    let brief = w.discussion(&launch, "Client brief");

    // Each owes one held outside and one parked, its park's wake cancelled.
    let mut left = |owner: &ThreadId, who: &str| -> Vec<ItemId> {
        let outside = owed_by(&mut w, owner, &format!("{who} outside task"), None);
        w.ok(
            w.member(),
            Command::ItemHold(ItemHold { retention_sources: Default::default(), clear_target: false, target: None, item: outside.clone(), holder: Holder::Outside { who: "The print shop".into() }, note: None, epoch: None, auto_dispatch: None, handoff: None, handoff_post: None }),
        );
        let parked = owed_by(&mut w, owner, &format!("{who} parked task"), None);
        let until = w.now + 90 * DAY;
        w.ok(w.member(), Command::ItemPark(ItemPark { item: parked.clone(), until: Some(until), event: None, epoch: None }));
        let wakes: Vec<WakeId> = w.store.all::<Wake>().unwrap().into_iter().filter(|wake| matches!(&wake.target, WakeTarget::Item { item } if *item == parked)).map(|wake| wake.id).collect();
        for wake in wakes {
            w.ok(w.member(), Command::WakeCancel(OnWake { wake }));
        }
        assert_eq!(w.item(&parked).state, ItemState::Later, "the premise: still parked");
        let mut both = vec![outside, parked];
        both.sort();
        both
    };
    let seen = left(&ours, "Ours");
    let his = left(&helper, "His");
    let walled = left(&brief, "Walled");
    let named = |digest: &CheckInDigest| digest.unscheduled_outside.iter().map(|u| u.item.clone()).collect::<Vec<_>>();

    let mut all = [seen.clone(), his.clone(), walled.clone()].concat();
    all.sort();
    let (digest, text, _) = read(&w, &launch, None);
    assert_eq!((named(&digest), digest.unscheduled_outside_count), (all, 6), "before the moves the work sees every one: {text}");

    move_to(&mut w, &helper, None);
    move_to(&mut w, &brief, Some(&vault));
    let everyone = |_: &ThreadId| true;
    for caller in [None, Some(&everyone as &dyn Fn(&ThreadId) -> bool)] {
        let (digest, text, json) = read(&w, &launch, caller);
        assert_eq!((named(&digest), digest.unscheduled_outside_count), (seen.clone(), 2), "{text}");
        for item in his.iter().chain(&walled) {
            assert!(!text.contains(item.as_str()) && !json.contains(item.as_str()), "{item} is told: {text}");
        }
        for title in ["His outside", "His parked", "Walled outside", "Walled parked"] {
            assert!(!text.contains(title) && !json.contains(title), "{title} is told: {text}");
        }
    }
    let told = scheduled(&mut w, &launch);
    assert!(seen.iter().all(|item| told.contains(item.as_str())), "the work's own are told: {told}");
    assert!(his.iter().chain(&walled).all(|item| !told.contains(item.as_str())), "{told}");

    // A caller that does not see their owner is told of none, not a byte.
    let not_ours = |thread: &ThreadId| thread != &ours;
    let (digest, text, json) = read(&w, &launch, Some(&not_ours));
    assert_eq!((named(&digest), digest.unscheduled_outside_count), (Vec::new(), 0), "{text}");
    assert!(!text.contains(pill_record::UNSCHEDULED_OUTSIDE_LABEL) && !json.contains("unscheduled_outside"), "{text}");
}

/// Each role's ready count is of ready items the digest sees: a ready
/// item held for the workhorse and owed behind a sealed wall is not
/// counted in its room, nor named among the ready items.
#[test]
fn a_roles_ready_count_counts_only_items_the_work_sees() {
    let (mut w, launch, outcome, workhorse, brief, vault) = walled_launch();
    let ours = ready_work(&mut w, &launch, &outcome, "Print the kit", None);
    let mut file = item_under(&outcome, "Walled workhorse task");
    // Owed by a thread, so under no outcome (as `owed_by` files it).
    file.outcome = None;
    file.thread = Some(brief.clone());
    file.holder = Some(Holder::Agent { role: Some(workhorse.clone()) });
    file.auto_dispatch = Some(false);
    let (theirs, _) = w.file(w.member(), file);
    assert_eq!(w.item(&theirs).thread.as_ref(), Some(&brief), "the premise: owed by the brief");
    // Past the startup grace of the items' own Hive workers (filing one
    // opened or told one, `hub::Placers::being_placed`): Hive's to place.
    w.pass(EVENT_COALESCE_MS);
    let (digest, text, _) = read(&w, &launch, None);
    assert_eq!(workhorse_ready(&digest, &w, &launch), 2, "the premise: both counted before the move: {text}");

    move_to(&mut w, &brief, Some(&vault));
    let (digest, text, json) = read(&w, &launch, None);
    assert_eq!(workhorse_ready(&digest, &w, &launch), 1, "{text}");
    assert_eq!(digest.ready_count, 1, "{text}");
    assert!(digest.ready.iter().any(|r| r.item == ours), "{text}");
    assert!(!text.contains(theirs.as_str()) && !json.contains(theirs.as_str()) && !json.contains("Walled workhorse task"), "{text}");
}

// ------------------------------------------- what is told outside the digest

/// A launch with a sealed vault beside it and a thread of the launch's
/// (`brief`) to move behind its wall, nothing waiting to be told.
fn walled_launch() -> (World, ProjectId, OutcomeId, RoleId, ThreadId, ProjectId) {
    walled_launch_in(World::new())
}

fn walled_launch_in(mut w: World) -> (World, ProjectId, OutcomeId, RoleId, ThreadId, ProjectId) {
    let launch = w.project("Spring launch");
    let outcome = w.outcome(&launch, "The press kit");
    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);
    w.hive(&launch);
    let vault = sealed_project(&mut w, "Client A");
    let brief = w.discussion(&launch, "Client brief");
    (w, launch, outcome, workhorse, brief, vault)
}

fn set_at_once(w: &mut World, role: &RoleId, at_once: Option<u32>) -> Applied {
    w.ok(
        w.member(),
        Command::RoleUpdate(RoleUpdate {
            stuck_if_silent: None,
            role: role.clone(),
            name: None,
            model: None,
            harness: None,
            effort: None,
            fallbacks: None,
            picks_up: None,
            may_decide: None,
            may_use: None,
            drafts_outward: None,
            asks_first: None,
            at_once,
            compact: None,
            text: None,
            clear: Vec::new(),
            auto_dispatch: None,
            reads_only: None,
            target: None,
            context_window: None,
            auto_compact_cold_over: None,
            auto_rotate_over: None,
            prompt_cache_ttl: None,
            speed: None,
            source: None,
        }),
    )
}

/// A check-in opened by an event (more room in a role) is told the ready
/// summary: it names the ready items the project's work sees, never one
/// owed behind a sealed wall.
#[test]
fn the_ready_summary_names_only_items_the_work_sees() {
    let (mut w, launch, outcome, workhorse, brief, vault) = walled_launch();
    set_at_once(&mut w, &workhorse, Some(1));
    let ours = ready_work(&mut w, &launch, &outcome, "Print the kit", None);
    let theirs = owed_by(&mut w, &brief, "Walled ready task", None);
    move_to(&mut w, &brief, Some(&vault));
    // Nothing earlier holds the next check-in back.
    for thread in check_ins(&w, &launch) {
        if thread.state != ThreadState::Archived {
            w.ok(w.member(), Command::ThreadArchive(OnThread { thread: thread.id.clone() }));
        }
    }
    drain(&mut w, &launch);
    w.pass(HOUR);

    let raised = set_at_once(&mut w, &workhorse, Some(3));
    assert!(!events_of(&raised.events, EventKind::HiveTold).is_empty(), "woken: {:?}", raised.events);
    let thread = check_in_thread(&w, &launch);
    let text = told(&w, &thread.id);
    let summary = text.lines().find_map(|l| l.strip_prefix("- ").filter(|l| l.starts_with("Ready, unclaimed, with room:"))).unwrap_or_else(|| panic!("no ready summary: {text}"));
    assert!(summary.contains(ours.as_str()) && summary.contains("Print the kit"), "{summary}");
    assert!(!text.contains(theirs.as_str()) && !text.contains("Walled ready task"), "{text}");
    assert!(!summary.contains("more"), "the unseen item is not counted: {summary}");
}

/// A burst of closes opens a micro check-in naming the closed items and
/// the ready ones they unblocked: only those the project's work sees.
#[test]
fn a_close_burst_names_only_items_the_work_sees() {
    let (mut w, launch, outcome, _, brief, vault) = walled_launch();
    let first = ready_work(&mut w, &launch, &outcome, "Step one", None);
    let second = ready_work(&mut w, &launch, &outcome, "Step two", None);
    let third = ready_work(&mut w, &launch, &outcome, "Step three", None);
    let ours_after = ready_work(&mut w, &launch, &outcome, "Launch the site", Some(&second));
    let theirs_closed = owed_by(&mut w, &brief, "Walled closed task", None);
    let theirs_after = owed_by(&mut w, &brief, "Walled unblocked task", Some(&first));
    move_to(&mut w, &brief, Some(&vault));
    drain(&mut w, &launch);
    w.pass(HOUR);

    let mut micro = Vec::new();
    for item in [&first, &theirs_closed, &second, &third] {
        let closed = w.close(item, "done");
        micro.extend(events_of(&closed.events, EventKind::ProjectMicroCheckIn).into_iter().cloned());
        w.pass(MINUTE);
    }
    assert_eq!(micro.len(), 1, "one micro check-in: {micro:?}");
    assert_eq!(micro[0].detail["trigger"], "close_burst");
    let thread: ThreadId = micro[0].detail["thread"].as_str().unwrap().parse().unwrap();
    let text = told(&w, &thread);
    let at = text.find(MICRO_DIGEST_HEAD).unwrap_or_else(|| panic!("no micro digest in {text}"));
    let digest = &text[at..];
    for item in [&first, &second, &third, &ours_after] {
        assert!(digest.contains(item.as_str()), "{item}: {digest}");
    }
    assert!(digest.contains("3 items closed within"), "only seen closes are counted: {digest}");
    assert!(w.item(&theirs_after).open_waits().next().is_none(), "the premise: it was unblocked");
    for (item, title) in [(&theirs_closed, "Walled closed task"), (&theirs_after, "Walled unblocked task")] {
        assert!(!text.contains(item.as_str()) && !text.contains(title), "{title}: {text}");
    }
}

/// Room freeing in a bounded role with work only Hive places opens a
/// micro digest of that work: only what the project's work sees. With only
/// work it does not see waiting, none.
#[test]
fn capacity_freed_names_only_items_the_work_sees() {
    let (mut w, launch, outcome, workhorse, brief, vault) = walled_launch();
    set_at_once(&mut w, &workhorse, Some(4));
    let theirs = owed_by(&mut w, &brief, "Walled waiting task", None);
    move_to(&mut w, &brief, Some(&vault));
    let worker = w.thread_in(&launch, &workhorse, "Worker");

    let turn_ends = |w: &mut World| -> Vec<Event> {
        drain(w, &launch);
        w.pass(HOUR);
        let started = w.hub(Command::HubTurnWanted(TurnWanted { thread: worker.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap();
        assert_eq!(started.output, Output::Started);
        let turn = w.store.find::<Thread>(worker.as_str()).unwrap().unwrap().turn;
        w.hub(Command::HubTurnEnd(TurnEnd { thread: worker.clone(), turn, how: HowEnded::Completed, reason: None })).unwrap().events
    };

    // Only work it does not see waits: no micro digest names it.
    let ended = turn_ends(&mut w);
    for event in events_of(&ended, EventKind::ProjectMicroCheckIn) {
        assert_ne!(event.detail["trigger"], "capacity_freed", "fired for work the work does not see: {ended:?}");
    }

    let ours = ready_work(&mut w, &launch, &outcome, "Hand-placed", None);
    let ended = turn_ends(&mut w);
    let micro = events_of(&ended, EventKind::ProjectMicroCheckIn);
    assert_eq!(micro.len(), 1, "{:?}", ended.iter().map(|e| e.kind).collect::<Vec<_>>());
    assert_eq!(micro[0].detail["trigger"], "capacity_freed");
    let thread: ThreadId = micro[0].detail["thread"].as_str().unwrap().parse().unwrap();
    let text = told(&w, &thread);
    let at = text.find(MICRO_DIGEST_HEAD).unwrap_or_else(|| panic!("no micro digest in {text}"));
    let digest = &text[at..];
    assert!(digest.contains(ours.as_str()), "{digest}");
    assert!(!digest.contains(theirs.as_str()) && !digest.contains("Walled waiting task"), "{digest}");
}

// ------------------------------------------ the delta, what is due (OS3, OS4)

/// What changed since the last check-in (the digest's delta) names and
/// counts only items the project's work sees: one closed and one unblocked
/// behind a sealed wall since are neither named nor counted, ours are
/// (Review 1 `#17365` PoC A).
#[test]
fn the_delta_names_only_closed_and_unblocked_items_the_work_sees() {
    use pill_record::RecordStore;
    let (mut w, launch, outcome, _, brief, vault) = walled_launch();
    let first = ready_work(&mut w, &launch, &outcome, "Step one", None);
    let ours_after = ready_work(&mut w, &launch, &outcome, "Launch the site", Some(&first));
    let theirs_closed = owed_by(&mut w, &brief, "Walled closed task", None);
    let theirs_after = owed_by(&mut w, &brief, "Walled unblocked task", Some(&first));
    move_to(&mut w, &brief, Some(&vault));
    w.pass(HOUR);
    let since = w.store.revision();
    w.pass(MINUTE);
    w.close(&theirs_closed, "done");
    w.close(&first, "done");
    assert!(w.item(&theirs_after).open_waits().next().is_none(), "the premise: unblocked");

    let digest = w.store.check_in_digest_since(&launch, Some(since), w.now).unwrap();
    let json = serde_json::to_string(&digest).unwrap();
    let text = pill_record::with_queue_line(&digest, "queue");
    let delta = digest.delta.clone().expect("a delta");
    assert_eq!((delta.closed_count, delta.unblocked_count), (1, 1), "{text}");
    assert!(delta.closed.iter().any(|c| c.contains(first.as_str())), "ours closed is named: {text}");
    assert!(delta.unblocked.iter().any(|c| c.contains(ours_after.as_str())), "ours unblocked is named: {text}");
    for (item, title) in [(&theirs_closed, "Walled closed task"), (&theirs_after, "Walled unblocked task")] {
        assert!(!text.contains(item.as_str()) && !json.contains(item.as_str()), "{title} is named: {text}");
        assert!(!text.contains(title) && !json.contains(title), "{title} is told: {text}");
    }
}

/// The same through `project.check_in_state`'s own read, since the last
/// periodic check-in, for the owner's helper's and the walled items; ours
/// still named (Review 1 `#17365` PoC B).
#[test]
fn the_check_in_state_delta_names_only_closed_items_the_work_sees() {
    let Desk { mut w, launch, seen, his, walled, .. } = desk();
    let _ = scheduled(&mut w, &launch);
    w.pass(MINUTE);
    w.close(&seen.ready, "done");
    w.close(&his.ready, "done");
    w.close(&walled.ready, "done");
    for caller in [None, Some(&(|_: &ThreadId| true) as &dyn Fn(&ThreadId) -> bool)] {
        let (digest, text, json) = read(&w, &launch, caller);
        let delta = digest.delta.clone().expect("a delta");
        assert_eq!(delta.closed_count, 1, "{text}");
        assert!(text.contains(seen.ready.as_str()), "ours closed is named: {text}");
        for (item, title) in [(&his.ready, his.title("ready")), (&walled.ready, walled.title("ready"))] {
            assert!(!text.contains(item.as_str()) && !json.contains(item.as_str()), "{title} is named: {text}");
            assert!(!text.contains(&title) && !json.contains(&title), "{title} is told: {text}");
        }
    }
}

/// The delta's lapsed and stuck counts are of items the work sees: a
/// walled item's lapse and its being said stuck count nowhere.
#[test]
fn the_delta_counts_lapses_and_stuck_only_of_items_the_work_sees() {
    use pill_record::RecordStore;
    let (mut w, launch, outcome, workhorse, brief, vault) = walled_launch();
    let worker = w.thread_in(&launch, &workhorse, "Worker");
    let ours = ready_work(&mut w, &launch, &outcome, "Our lapsing task", None);
    let theirs = owed_by(&mut w, &brief, "Walled lapsing task", None);
    for item in [&ours, &theirs] {
        w.ok(World::agent(&worker), Command::ItemClaim(ItemClaim { item: item.clone(), thread: None, lease: 5 * MINUTE }));
    }
    move_to(&mut w, &brief, Some(&vault));
    let since = w.store.revision();
    w.pass(31 * MINUTE);
    w.tick();
    for item in [&ours, &theirs] {
        let row = w.item(item);
        assert!(row.claim.is_none() && !row.past_claims.is_empty(), "the premise: {item} lapsed: {row:?}");
        w.ok(w.member(), Command::ItemStuck(ItemStuck { retention_sources: Default::default(), item: item.clone(), reason: "waits on the venue".into(), epoch: None }));
    }

    let digest = w.store.check_in_digest_since(&launch, Some(since), w.now).unwrap();
    let delta = digest.delta.clone().expect("a delta");
    assert_eq!((delta.claims_lapsed, delta.items_stuck), (1, 1), "{delta:?}");
}

/// An overdue wake on an item the work does not see is not due: not
/// named by its id (Review 1 `#17365` PoC C); one on ours is.
#[test]
fn an_overdue_wake_is_due_only_on_an_item_the_work_sees() {
    let (mut w, launch, outcome, _, brief, vault) = walled_launch();
    let ours = ready_work(&mut w, &launch, &outcome, "Our timed task", None);
    let theirs = owed_by(&mut w, &brief, "Walled timed task", None);
    move_to(&mut w, &brief, Some(&vault));
    let until = w.now + MINUTE;
    for item in [&ours, &theirs] {
        w.ok(w.member(), Command::ItemHold(ItemHold { retention_sources: Default::default(), clear_target: false, target: None, item: item.clone(), holder: Holder::Time { until }, note: None, epoch: None, auto_dispatch: None, handoff: None, handoff_post: None }));
    }
    w.pass(2 * MINUTE);
    let (digest, text, json) = read(&w, &launch, None);
    assert!(digest.due.iter().any(|d| d.contains(ours.as_str())), "ours is due: {:?}", digest.due);
    assert_eq!(digest.due_count, 1, "{:?}", digest.due);
    assert!(!text.contains(theirs.as_str()) && !json.contains(theirs.as_str()), "{text}");
}

/// Read for a caller, an overdue wake on a thread of the project is due
/// only when the caller sees that thread; read for the work, it is.
#[test]
fn an_overdue_thread_wake_is_due_only_to_a_caller_seeing_the_thread() {
    let (mut w, launch, _, _, _, _) = walled_launch();
    let ours = w.discussion(&launch, "Print run");
    w.ok(w.member(), Command::WakeSet(WakeSet { id: None, target: WakeTarget::Thread { thread: ours.clone() }, due_at: Some(w.now + MINUTE), event: None }));
    w.pass(2 * MINUTE);
    let everyone = |_: &ThreadId| true;
    for (caller, who) in [(None, "the work"), (Some(&everyone as &dyn Fn(&ThreadId) -> bool), "a caller seeing every thread")] {
        let (digest, ..) = read(&w, &launch, caller);
        assert!(digest.due.iter().any(|d| d.contains(ours.as_str())), "{who}: {:?}", digest.due);
    }
    let not_ours = |thread: &ThreadId| thread != &ours;
    let (digest, text, json) = read(&w, &launch, Some(&not_ours));
    assert_eq!(digest.due_count, 0, "{:?}", digest.due);
    assert!(!text.contains(ours.as_str()) && !json.contains(ours.as_str()), "{text}");
}

// ---------------------------------------------- close bursts, outcome focus

/// Closes the project's work does not see never count toward a close
/// burst: three walled closes open no micro check-in (no `Closed: none`),
/// and with two of ours beside them none opens until a third of ours
/// closes, its Why line counting ours alone (`#17365` M1).
#[test]
fn unseen_closes_never_count_toward_a_close_burst() {
    let (mut w, launch, outcome, _, brief, vault) = walled_launch();
    let theirs: Vec<ItemId> = (1..=3).map(|n| owed_by(&mut w, &brief, &format!("Walled closed task {n}"), None)).collect();
    let ours: Vec<ItemId> = (1..=3).map(|n| ready_work(&mut w, &launch, &outcome, &format!("Our step {n}"), None)).collect();
    move_to(&mut w, &brief, Some(&vault));
    drain(&mut w, &launch);
    w.pass(HOUR);

    let mut micro = Vec::new();
    for item in theirs.iter().chain(&ours[..2]) {
        let closed = w.close(item, "done");
        micro.extend(events_of(&closed.events, EventKind::ProjectMicroCheckIn).into_iter().cloned());
        w.pass(MINUTE);
    }
    assert!(micro.is_empty(), "unseen closes opened a micro check-in: {micro:?}");
    let marks = w.store.find::<Project>(launch.as_str()).unwrap().unwrap().micro_check_in_marks;
    let kept: Vec<&ItemId> = marks.recent_closes.iter().map(|c| &c.item).collect();
    assert_eq!(kept, vec![&ours[0], &ours[1]], "only seen closes are kept");

    let closed = w.close(&ours[2], "done");
    let micro = events_of(&closed.events, EventKind::ProjectMicroCheckIn);
    assert_eq!(micro.len(), 1, "{:?}", closed.events);
    assert_eq!(micro[0].detail["trigger"], "close_burst");
    let thread: ThreadId = micro[0].detail["thread"].as_str().unwrap().parse().unwrap();
    let text = told(&w, &thread);
    assert!(text.contains("3 items closed within"), "{text}");
    for item in &ours {
        assert!(text.contains(item.as_str()), "{item}: {text}");
    }
    for item in &theirs {
        assert!(!text.contains(item.as_str()), "{item}: {text}");
    }
    assert!(!text.contains("Walled closed task"), "{text}");
}

/// An outcome's worker is told where it stands: its open and stuck counts
/// and its ready items, only of items the project's work sees. No filing
/// puts an item under an outcome on a thread, so the walled ones are
/// written as an older record keeps them.
#[test]
fn an_outcomes_focus_counts_and_names_only_items_the_work_sees() {
    let (w, _scratch, db) = file_world("outcome-focus");
    let (mut w, launch, outcome, _, brief, vault) = walled_launch_in(w);
    let ours = ready_work(&mut w, &launch, &outcome, "Print the kit", None);
    let theirs = owed_by_under(&mut w, &db, &brief, &outcome, "Walled ready task");
    let theirs_stuck = owed_by_under(&mut w, &db, &brief, &outcome, "Walled stuck task");
    w.ok(w.member(), Command::ItemStuck(ItemStuck { retention_sources: Default::default(), item: theirs_stuck.clone(), reason: "Walled is waiting".into(), epoch: None }));
    move_to(&mut w, &brief, Some(&vault));
    for item in [&theirs, &theirs_stuck] {
        let row = w.item(item);
        assert_eq!((row.project.as_ref(), row.outcome.as_ref()), (Some(&launch), Some(&outcome)), "the premise: {item} stays under the outcome");
    }
    drain(&mut w, &launch);
    w.pass(HOUR);

    w.ok(w.member(), Command::OutcomePark(OutcomePark { outcome: outcome.clone(), wake: None }));
    let resumed = w.ok(w.member(), Command::OutcomeResume(OnOutcome { outcome: outcome.clone() }));
    let told_to = events_of(&resumed.events, EventKind::HiveTold);
    assert_eq!(told_to.len(), 1, "{:?}", resumed.events);
    let thread: ThreadId = told_to[0].detail["thread"].as_str().unwrap().parse().unwrap();
    let text = told(&w, &thread);
    let focus = text.lines().find_map(|l| l.strip_prefix("- ").filter(|l| l.starts_with("Outcome: "))).unwrap_or_else(|| panic!("no focus: {text}"));
    assert!(focus.contains("): open; 1 open, 0 stuck. Ready, unclaimed, with room: Print the kit ("), "{focus}");
    assert!(focus.contains(ours.as_str()), "{focus}");
    for (item, title) in [(&theirs, "Walled ready task"), (&theirs_stuck, "Walled stuck task")] {
        assert!(!text.contains(item.as_str()) && !text.contains(title), "{title}: {text}");
    }
}

/// An open item of `outcome`, held for any role, that `thread` owes, as an
/// older record keeps it (no filing puts an item under an outcome on a
/// thread).
fn owed_by_under(w: &mut World, db: &std::path::Path, thread: &ThreadId, outcome: &OutcomeId, title: &str) -> ItemId {
    let mut file = item_under(outcome, title);
    file.holder = Some(Holder::Agent { role: None });
    file.auto_dispatch = Some(false);
    let (item, _) = w.file(w.member(), file);
    let raw = rusqlite::Connection::open(db).unwrap();
    let written = raw.execute("UPDATE r_item SET thread = ?1, body = json_set(body, '$.thread', ?1) WHERE id = ?2", [thread.as_str(), item.as_str()]).unwrap();
    assert_eq!(written, 1);
    drop(raw);
    let row = w.item(&item);
    assert_eq!(row.thread.as_ref(), Some(thread), "the premise: {title} is owed by its thread");
    assert_eq!(row.outcome.as_ref(), Some(outcome), "the premise: {title} is under the outcome");
    item
}

/// A scratch folder, removed when dropped.
struct Scratch(std::path::PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// A world kept in a file, so a test may write a row as an older record
/// keeps it; its folder goes when the scratch is dropped.
fn file_world(tag: &str) -> (World, Scratch, std::path::PathBuf) {
    let dir = std::env::temp_dir().join(format!("pill-check-in-item-sight-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let db = dir.join("record.db");
    let store = pill_record::SqliteStore::open(&db).unwrap();
    (World::with(store), Scratch(dir), db)
}

// ------------------------------- Step 4 (#18396 M2): caller delta, straddler

/// Read for a caller (`project.check_in_state`), what changed since the
/// last check-in names and counts only items whose owing thread the caller
/// sees: closed, unblocked, reclaimed and said stuck alike. A caller seeing
/// every thread is told all of them.
#[test]
fn read_for_a_caller_the_delta_names_and_counts_only_items_whose_owner_it_sees() {
    let (mut w, launch, outcome, workhorse, _, _) = walled_launch();
    let worker = w.thread_in(&launch, &workhorse, "Worker");
    let ours = w.discussion(&launch, "Print run");
    let hidden = w.discussion(&launch, "Side desk");
    let first = ready_work(&mut w, &launch, &outcome, "Step one", None);
    struct Four {
        closed: ItemId,
        unblocked: ItemId,
        reclaimed: ItemId,
        stuck: ItemId,
    }
    let four = |w: &mut World, owner: &ThreadId, who: &str| -> Four {
        let closed = owed_by(w, owner, &format!("{who} closed task"), None);
        let unblocked = owed_by(w, owner, &format!("{who} unblocked task"), Some(&first));
        let reclaimed = owed_by(w, owner, &format!("{who} reclaimed task"), None);
        w.ok(World::agent(&worker), Command::ItemClaim(ItemClaim { item: reclaimed.clone(), thread: None, lease: 50 * HOUR }));
        let stuck = owed_by(w, owner, &format!("{who} stuck task"), None);
        Four { closed, unblocked, reclaimed, stuck }
    };
    let seen = four(&mut w, &ours, "Ours");
    let theirs = four(&mut w, &hidden, "Hidden");
    let _ = scheduled(&mut w, &launch);

    // Each change apart, past the close burst's window.
    for item in [&seen.closed, &theirs.closed, &first] {
        w.pass(6 * MINUTE);
        w.close(item, "done");
    }
    for four in [&seen, &theirs] {
        assert!(w.item(&four.unblocked).open_waits().next().is_none(), "the premise: unblocked");
        w.ok(
            w.member(),
            Command::ItemBatch(ItemBatch {
                retention_sources: Default::default(),
                target: None,
                project: Some(launch.clone()),
                action: BatchAction::Reclaim,
                items: vec![four.reclaimed.clone()],
                role: None,
                lease_ms: None,
                reason: None,
                recheck_condition: None,
                auto_dispatch: None,
                note: None,
                prompt: None,
            }),
        );
        assert!(w.item(&four.reclaimed).claim.is_none(), "the premise: reclaimed");
        w.ok(w.member(), Command::ItemStuck(ItemStuck { retention_sources: Default::default(), item: four.stuck.clone(), reason: "waits on the venue".into(), epoch: None }));
    }

    let everyone = |_: &ThreadId| true;
    let (digest, text, _) = read(&w, &launch, Some(&everyone));
    let delta = digest.delta.clone().expect("a delta");
    assert_eq!((delta.closed_count, delta.unblocked_count, delta.claims_reclaimed, delta.items_stuck), (3, 2, 2, 2), "a caller seeing every thread: {text}");

    let not_hidden = |thread: &ThreadId| thread != &hidden;
    let (digest, text, json) = read(&w, &launch, Some(&not_hidden));
    let delta = digest.delta.clone().expect("a delta");
    assert_eq!((delta.closed_count, delta.unblocked_count, delta.claims_reclaimed, delta.items_stuck), (2, 1, 1, 1), "{text}");
    for item in [&seen.closed, &first] {
        assert!(delta.closed.iter().any(|c| c.contains(item.as_str())), "{item} closed is named: {text}");
    }
    assert!(delta.unblocked.iter().any(|c| c.contains(seen.unblocked.as_str())), "ours unblocked is named: {text}");
    for (item, title) in [
        (&theirs.closed, "Hidden closed task"),
        (&theirs.unblocked, "Hidden unblocked task"),
        (&theirs.reclaimed, "Hidden reclaimed task"),
        (&theirs.stuck, "Hidden stuck task"),
    ] {
        assert!(!text.contains(item.as_str()) && !json.contains(item.as_str()), "{title} is named: {text}");
        assert!(!text.contains(title) && !json.contains(title), "{title} is told: {text}");
    }
}

/// An overdue wake on a thread of the project that the project's work does
/// not see (a helper straddling a sealed wall, its lead moved behind it) is
/// not due, read for the work or for a caller seeing every thread: the
/// project being the thread's is not enough. One on a thread it sees is.
#[test]
fn an_overdue_wake_on_a_straddling_helper_is_not_due() {
    let (mut w, launch, _, _, _, vault) = walled_launch();
    let ours = w.discussion(&launch, "Print run");
    let lead = w.discussion(&launch, "Lead");
    let mut create = new_thread(Some(&launch), "Side helper");
    create.parent = Some(ThreadParent { thread: lead.clone(), parent_as: ParentAs::Helper });
    let helper: ThreadId = made(&w.ok(World::agent(&lead), Command::ThreadCreate(create)));
    move_to(&mut w, &lead, Some(&vault));
    assert_eq!(w.store.find::<Thread>(helper.as_str()).unwrap().unwrap().project.as_ref(), Some(&launch), "the premise: the helper stays, straddling");
    for thread in [&ours, &helper] {
        w.ok(w.member(), Command::WakeSet(WakeSet { id: None, target: WakeTarget::Thread { thread: thread.clone() }, due_at: Some(w.now + MINUTE), event: None }));
    }
    w.pass(2 * MINUTE);

    let everyone = |_: &ThreadId| true;
    for (caller, who) in [(None, "the work"), (Some(&everyone as &dyn Fn(&ThreadId) -> bool), "a caller seeing every thread")] {
        let (digest, text, json) = read(&w, &launch, caller);
        assert!(digest.due.iter().any(|d| d.contains(ours.as_str())), "{who}: ours is due: {:?}", digest.due);
        assert_eq!(digest.due_count, 1, "{who}: {:?}", digest.due);
        assert!(!text.contains(helper.as_str()) && !json.contains(helper.as_str()), "{who}: the straddler's wake is told: {text}");
    }
}

// ------------------------------------- an active last claimer, in recovery

const RECOVERY: &str = "Needs recovery, lapsed or reclaimed (re-dispatch, or hold with a reason)";

/// An item of the project's own work, held for any role (so a discussion
/// or a helper may claim it too) and never started by the hub on its own,
/// that `lapser` claims and lets lapse while it holds background work,
/// read past the grace in which the worker Hive was opened with for it
/// places it: it needs recovery, and its last claimer may still be at it.
fn lapsed_while_at_work(w: &mut World, launch: &ProjectId, outcome: &OutcomeId, lapser: &ThreadId, title: &str) -> ItemId {
    let mut file = item_under(outcome, title);
    file.holder = Some(Holder::Agent { role: None });
    file.auto_dispatch = Some(false);
    let (item, _) = w.file(w.member(), file);
    assert_eq!(w.item(&item).project.as_ref(), Some(launch), "the premise: the project's own");
    w.ok(World::agent(lapser), Command::ItemClaim(ItemClaim { item: item.clone(), thread: None, lease: 5 * MINUTE }));
    w.hub(Command::HubThreadHoldsWork(ThreadHoldsWork { thread: lapser.clone(), holds_work: true, drains: false, sandbox_provider: None, sandbox_workspace: None })).unwrap();
    w.pass(6 * MINUTE);
    w.tick();
    let row = w.item(&item);
    assert!(row.claim.is_none() && row.past_claims.last().is_some_and(|p| &p.thread == lapser), "the premise: lapsed: {row:?}");
    w.pass(EVENT_COALESCE_MS);
    item
}

/// The digest's recovery row for `item`: what it warns of its last
/// claimer, its line, and the row as JSON.
fn recovery_of(w: &World, launch: &ProjectId, item: &ItemId, caller: Option<&dyn Fn(&ThreadId) -> bool>) -> (Option<String>, String, String) {
    let (digest, text, _) = read(w, launch, caller);
    let row = digest.needs_recovery.iter().find(|r| &r.item == item).unwrap_or_else(|| panic!("{item} needs recovery: {text}"));
    let line = text.lines().find_map(|l| l.strip_prefix(&format!("  {RECOVERY}: "))).unwrap_or_else(|| panic!("no recovery line: {text}")).to_owned();
    let json = serde_json::to_string(row).unwrap();
    (row.active_claimer.clone(), line, json)
}

/// Fix B: an item needing recovery whose last claimer may still be at it
/// says so on its line, so Hive verifies before re-dispatching it.
#[test]
fn needs_recovery_warns_of_a_last_claimer_still_at_it() {
    let (mut w, launch, outcome, workhorse, _, _) = walled_launch();
    let lapser = w.thread_in(&launch, &workhorse, "Lapser");
    let item = lapsed_while_at_work(&mut w, &launch, &outcome, &lapser, "Deploy the router");
    let (warned, line, json) = recovery_of(&w, &launch, &item, None);
    let warned = warned.unwrap_or_else(|| panic!("warned: {line}"));
    assert_eq!(warned, format!("last claimer `{lapser}` (timed_out) is still active (holding background work) \u{2014} verify before re-dispatching"));
    // Within the entry's own parentheses: entries are joined with "; ".
    assert!(line.contains(&format!("{item}` (")) && line.contains(&format!(" ago; {warned})")), "{line}");
    assert!(json.contains("\"active_claimer\""), "{json}");
    // Past the window, it is no warning: the row says nothing of it.
    w.pass(30 * MINUTE);
    let (active, line, json) = recovery_of(&w, &launch, &item, None);
    assert_eq!(active, None);
    assert!(!line.contains(lapser.as_str()) && !json.contains("active_claimer"), "{line}");
}

/// Fix B: the last claimer is named only where both the project's work and
/// the caller see it: never to a caller that does not, never once it moved
/// behind a sealed wall, never when it straddles one (a helper whose lead
/// moved behind it). The item itself, the project's own, is named still.
#[test]
fn needs_recovery_never_names_a_last_claimer_the_reader_does_not_see() {
    // A caller that does not see it.
    let (mut w, launch, outcome, workhorse, _, _) = walled_launch();
    let lapser = w.thread_in(&launch, &workhorse, "Lapser");
    let item = lapsed_while_at_work(&mut w, &launch, &outcome, &lapser, "Deploy the router");
    let blind = |t: &ThreadId| t != &lapser;
    let (active, line, json) = recovery_of(&w, &launch, &item, Some(&blind));
    assert_eq!(active, None, "a caller not seeing it");
    assert!(!line.contains(lapser.as_str()) && !json.contains(lapser.as_str()), "{line}");
    let everyone = |_: &ThreadId| true;
    assert!(recovery_of(&w, &launch, &item, Some(&everyone)).0.is_some(), "a caller seeing it is warned");

    // Moved behind a sealed wall (a discussion: a thread in a role of the
    // project's never leaves it).
    let (mut w, launch, outcome, _, _, vault) = walled_launch();
    let lapser = w.discussion(&launch, "Lapser");
    let item = lapsed_while_at_work(&mut w, &launch, &outcome, &lapser, "Deploy the router");
    move_to(&mut w, &lapser, Some(&vault));
    for (caller, who) in [(None, "the work"), (Some(&everyone as &dyn Fn(&ThreadId) -> bool), "a caller seeing every thread")] {
        let (active, line, json) = recovery_of(&w, &launch, &item, caller);
        assert_eq!(active, None, "{who}: behind a sealed wall");
        assert!(!line.contains(lapser.as_str()) && !json.contains(lapser.as_str()), "{who}: {line}");
    }

    // A helper straddling the wall, its lead moved behind it.
    let (mut w, launch, outcome, _, _, vault) = walled_launch();
    let lead = w.discussion(&launch, "Lead");
    let mut create = new_thread(Some(&launch), "Side helper");
    create.parent = Some(ThreadParent { thread: lead.clone(), parent_as: ParentAs::Helper });
    let helper: ThreadId = made(&w.ok(World::agent(&lead), Command::ThreadCreate(create)));
    let item = lapsed_while_at_work(&mut w, &launch, &outcome, &helper, "Deploy the router");
    assert!(recovery_of(&w, &launch, &item, None).0.is_some(), "the premise: warned while it is seen");
    move_to(&mut w, &lead, Some(&vault));
    assert_eq!(w.store.find::<Thread>(helper.as_str()).unwrap().unwrap().project.as_ref(), Some(&launch), "the premise: the helper stays, straddling");
    for (caller, who) in [(None, "the work"), (Some(&everyone as &dyn Fn(&ThreadId) -> bool), "a caller seeing every thread")] {
        let (active, line, json) = recovery_of(&w, &launch, &item, caller);
        assert_eq!(active, None, "{who}: a straddler");
        assert!(!line.contains(helper.as_str()) && !json.contains(helper.as_str()), "{who}: {line}");
    }
}
