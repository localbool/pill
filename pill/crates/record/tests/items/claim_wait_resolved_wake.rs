//! A claimed item whose last wait resolves wakes the thread that claimed it
//! (`itm_01MA7R9TVZA8Y2HYGCT7ZXXCS0`, `bugs/triage #32449`).
//!
//! A thread claims an item, then parks it on a wait (an item, a hold, a
//! time, an event). When the last of its waits resolves, the hub used to
//! say nothing to the claimer: Hive places only what nobody has, so the
//! claimer slept on, and at the next sweep its claim (no longer waiting on
//! purpose, last active before the wait) was nudged or taken back at once.
//!
//! Now the claimer is told, naming only the item (never what it waited
//! on), and the claim's idle clock starts again from then. Never told: a
//! stuck item, a lapsed lease, an archived thread or project, a claim the
//! project does not govern (another project's thread, a wall, the
//! assistant's conversations), nor the thread whose own act resolved it.
//! A check-in is told for its next turn, never steered; where a member's
//! direct instruction already waits in the claimer's queue, the line waits
//! behind it in a message of its own, and his word is never stripped.
//!
//! A time come or an event arrived fires the item's own wake, which tells
//! the claimer itself (`threads/thread_wakes.rs`): that message is the only
//! one, and the idle clock starts again with it all the same. Nor is one
//! told the answer that resolved its wait told again that it did, nor one
//! told that the item or the ask it waited on is dropped or withdrawn. A
//! wake a paused project held back tells it once the project goes on, and
//! no line beside it; the Hive thread that holds the claim hears the line
//! alone, never `A wait resolved: ` too.
//!
//! Run with `cargo test -p pill-record --test items claim_wait_resolved_wake::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::{CHECK_IN, TOLD};
use serde_json::{json, Value};

const LEASE: Millis = 6 * HOUR;
const WORK: &str = "Write the release text";
const BLOCKER: &str = "Nightjar venue contract";
const SENDBLUE: &str = "dev.pill.sendblue";
const OWNER_PHONE: &str = "+1 555 0100";

// ----------------------------------------------------------------- setup

fn command(name: &str, args: Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|e| panic!("{name}: {e}"))
}

fn thread_row(w: &World, id: &ThreadId) -> Thread {
    w.store.find::<Thread>(id.as_str()).unwrap().unwrap()
}

struct Launch {
    project: ProjectId,
    outcome: OutcomeId,
    hive: ThreadId,
    workhorse: RoleId,
}

fn launch(w: &mut World, name: &str) -> Launch {
    let project = w.project(name);
    let outcome = w.outcome(&project, "The press kit");
    let workhorse = w.project_role(&project, ProjectRole::Workhorse);
    let hive = w.hive(&project);
    Launch { project, outcome, hive, workhorse }
}

/// Work any agent may claim, never started by the hub.
fn work(w: &mut World, outcome: &OutcomeId, title: &str) -> ItemId {
    let mut file = item_under(outcome, title);
    file.holder = Some(Holder::Agent { role: None });
    file.auto_dispatch = Some(false);
    w.file(w.member(), file).0
}

/// What the work waits on: the member's, never Hive's to place.
fn blocker(w: &mut World, outcome: &OutcomeId, title: &str) -> ItemId {
    let mut file = item_under(outcome, title);
    file.holder = Some(Holder::Member { member: w.owner.clone() });
    w.file(w.member(), file).0
}

/// An item under no outcome: in `project`, or outside any project, owed
/// by `owed` (an item outside projects belongs to the thread that owes it).
fn loose(w: &mut World, project: Option<&ProjectId>, owed: Option<&ThreadId>, title: &str, holder: Holder) -> ItemId {
    let mut file = item_under(&"out_01JD0000000000000000000000".parse().unwrap(), title);
    file.outcome = None;
    file.project = project.cloned();
    file.thread = owed.cloned();
    file.holder = Some(holder);
    file.auto_dispatch = Some(false);
    let (item, _) = w.file(w.member(), file);
    assert_eq!(w.item(&item).project.as_ref(), project, "the premise: {title} is where it was filed");
    item
}

fn claim_for(w: &mut World, by: &ThreadId, item: &ItemId, lease: Millis) -> Claim {
    w.ok(World::agent(by), Command::ItemClaim(ItemClaim { item: item.clone(), thread: None, lease }));
    let claim = w.item(item).claim.expect("claimed");
    assert_eq!(&claim.thread, by, "the premise: claimed by {by}");
    claim
}

fn claim(w: &mut World, by: &ThreadId, item: &ItemId) -> Claim {
    claim_for(w, by, item, LEASE)
}

/// The member parks `item` on `on`, beside what it waits on already.
fn waits(w: &mut World, item: &ItemId, on: Vec<WaitOn>) {
    let on = on.into_iter().map(|on| NewWait { on, stuck_after: None, when: None, on_skip: Default::default() }).collect();
    w.ok(w.member(), Command::ItemWait(ItemWait { item: item.clone(), on, replace: false }));
    assert!(w.item(item).open_waits().next().is_some(), "the premise: {item} waits");
}

fn on(item: &ItemId) -> WaitOn {
    WaitOn::Item { item: item.clone() }
}

fn hold(w: &mut World, releases: Releases, items: &[ItemId]) -> HoldId {
    made(&w.ok(w.member(), Command::HoldSet(HoldSet { id: None, reason: "Waits on the venue".into(), releases, items: items.to_vec(), retention_sources: Vec::new() })))
}

/// The member moves `item` under `outcome`, its claim kept.
fn move_to(w: &mut World, item: &ItemId, outcome: &OutcomeId) {
    let claimed = w.item(item).claim.map(|c| c.thread);
    w.ok(w.member(), command("item.move", json!({ "item": item, "outcome": outcome })));
    let moved = w.item(item);
    assert_eq!(moved.outcome.as_ref(), Some(outcome), "moved");
    assert_eq!(moved.claim.map(|c| c.thread), claimed, "the claim is kept");
}

fn seal(w: &mut World, project: &ProjectId) {
    let vault: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Vault".into(), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: project.clone(), compartment: Some(vault) }));
}

/// The lines the hub told a thread that no turn has taken yet.
fn told_lines(w: &World, thread: &ThreadId) -> Vec<String> {
    thread_row(w, thread)
        .queued
        .iter()
        .filter(|m| m.id.starts_with(TOLD) && matches!(m.by, Actor::Hub))
        .flat_map(|m| m.text.lines().filter_map(|l| l.strip_prefix("- ")).map(str::to_owned).collect::<Vec<_>>())
        .collect()
}

/// The `Unblocked:` lines a thread was told and has not taken yet.
fn unblocked(w: &World, thread: &ThreadId) -> Vec<String> {
    told_lines(w, thread).into_iter().filter(|l| l.starts_with("Unblocked: ")).collect()
}

/// The wake messages waiting for a thread: what its item's own wakes told it.
fn wakes_told(w: &World, thread: &ThreadId) -> Vec<String> {
    thread_row(w, thread).queued.into_iter().filter(|m| m.id.starts_with("wake:") && matches!(m.by, Actor::Hub)).map(|m| m.text).collect()
}

/// The claimer was told once, by its item's own wake, and no line beside it.
fn told_by_the_wake_alone(w: &World, events: &[Event], thread: &ThreadId, item: &ItemId, says: &str) {
    let wakes = wakes_told(w, thread);
    assert_eq!(wakes.len(), 1, "{wakes:?}");
    assert!(wakes[0].contains(&format!("fired (for {item}): {says}")), "{wakes:?}");
    assert!(unblocked(w, thread).is_empty(), "said once: {:?}", told_lines(w, thread));
    assert_eq!(queued_for(events, thread).len(), 1, "wanted once: {events:?}");
}

fn line(title: &str, item: &ItemId, how: &str) -> String {
    format!("Unblocked: {title} (`{item}`) — its wait resolved ({how}). Continue work on your claim or release it (`item_release`).")
}

/// No `hive.told` a change brought carries the claimer's line.
fn hive_never_told_unblocked(events: &[Event]) {
    for told in events_of(events, EventKind::HiveTold) {
        assert!(!told.detail.to_string().contains("Unblocked"), "Hive is never told the claimer's line: {told:?}");
    }
}

fn queued_for<'a>(events: &'a [Event], thread: &ThreadId) -> Vec<&'a Event> {
    events_of(events, EventKind::ThreadMessageQueued).into_iter().filter(|e| e.row.id == thread.as_str()).collect()
}

fn active_at(w: &World, item: &ItemId) -> Option<Millis> {
    w.item(item).claim.expect("still claimed").active_at
}

/// A project thread claims work, which waits on a blocker it does not
/// hold: the BTSE case.
struct Parked {
    launch: Launch,
    claimer: ThreadId,
    item: ItemId,
    blocker: ItemId,
}

fn parked(w: &mut World) -> Parked {
    let launch = launch(w, "Spring launch");
    let claimer = w.thread(Some(&launch.project), "Writer");
    let item = work(w, &launch.outcome, WORK);
    let blocker = blocker(w, &launch.outcome, BLOCKER);
    claim(w, &claimer, &item);
    w.pass(2 * HOUR);
    waits(w, &item, vec![on(&blocker)]);
    w.pass(2 * HOUR);
    Parked { launch, claimer, item, blocker }
}

// --------------------------------------------- the claimer is woken, once

#[test]
fn a_claimed_items_last_item_wait_closing_wakes_its_claimer_and_names_only_the_item() {
    let mut w = World::new();
    let p = parked(&mut w);
    let closed = w.close(&p.blocker, "Signed");

    assert_eq!(unblocked(&w, &p.claimer), vec![line(WORK, &p.item, "closed")]);
    let told = told_lines(&w, &p.claimer).join("\n");
    assert!(!told.contains(BLOCKER) && !told.contains(p.blocker.as_str()), "the blocker is never named: {told}");
    assert_eq!(queued_for(&closed.events, &p.claimer).len(), 1, "the claimer is wanted on it: {:?}", closed.events);
    hive_never_told_unblocked(&closed.events);
    let held = w.item(&p.item).claim.expect("still claimed");
    assert_eq!((held.active_at, held.idle_check_ins), (Some(w.now), 0), "its idle clock starts again: {held:?}");
}

#[test]
fn a_join_wakes_the_claimer_only_once_its_last_wait_resolves() {
    let mut w = World::new();
    let p = parked(&mut w);
    let second = blocker(&mut w, &p.launch.outcome, "Second sign-off");
    waits(&mut w, &p.item, vec![on(&second)]);
    let before = active_at(&w, &p.item);

    let first = w.close(&p.blocker, "Signed");
    assert!(events_of(&first.events, EventKind::ItemWaitResolved).iter().any(|e| e.detail["ready"] == false), "the premise: not ready yet");
    assert!(unblocked(&w, &p.claimer).is_empty(), "one wait left: {:?}", told_lines(&w, &p.claimer));
    assert_eq!(active_at(&w, &p.item), before, "still waiting on purpose");

    w.pass(MINUTE);
    w.close(&second, "Signed");
    assert_eq!(unblocked(&w, &p.claimer), vec![line(WORK, &p.item, "closed")]);
}

#[test]
fn a_hold_released_by_an_items_close_wakes_the_claimer() {
    let mut w = World::new();
    let launch = launch(&mut w, "Spring launch");
    let claimer = w.thread(Some(&launch.project), "Writer");
    let item = work(&mut w, &launch.outcome, WORK);
    let releaser = blocker(&mut w, &launch.outcome, BLOCKER);
    claim(&mut w, &claimer, &item);
    hold(&mut w, Releases::Item { item: releaser.clone() }, std::slice::from_ref(&item));
    assert!(w.item(&item).open_waits().next().is_some(), "the premise: held");

    let closed = w.close(&releaser, "Signed");
    let lines = unblocked(&w, &claimer);
    assert_eq!(lines.len(), 1, "{lines:?}");
    assert!(lines[0].starts_with(&format!("Unblocked: {WORK} (`{item}`) — its wait resolved (")), "{lines:?}");
    hive_never_told_unblocked(&closed.events);
}

#[test]
fn a_hold_released_by_a_members_go_wakes_the_claimer_and_hive_still_hears_of_it() {
    let mut w = World::new();
    let launch = launch(&mut w, "Spring launch");
    let claimer = w.thread(Some(&launch.project), "Writer");
    let item = work(&mut w, &launch.outcome, WORK);
    claim(&mut w, &claimer, &item);
    let go = hold(&mut w, Releases::Go { member: None }, std::slice::from_ref(&item));
    w.pass(HOUR);

    let released = w.ok(w.member(), Command::HoldRelease(OnHold { hold: go }));
    let lines = unblocked(&w, &claimer);
    assert_eq!(lines.len(), 1, "{lines:?}");
    assert!(lines[0].starts_with(&format!("Unblocked: {WORK} (`{item}`)")), "{lines:?}");
    assert!(!events_of(&released.events, EventKind::HiveTold).is_empty(), "Hive hears of the wait as before: {:?}", released.events);
    hive_never_told_unblocked(&released.events);
    assert_eq!(active_at(&w, &item), Some(w.now));
}

#[test]
fn a_home_claim_is_woken_too() {
    let mut w = World::new();
    let home = w.thread(None, "Home");
    let item = loose(&mut w, None, Some(&home), WORK, Holder::Agent { role: None });
    let owner = Holder::Member { member: w.owner.clone() };
    let dep = loose(&mut w, None, Some(&home), BLOCKER, owner);
    claim(&mut w, &home, &item);
    waits(&mut w, &item, vec![on(&dep)]);
    w.pass(HOUR);

    w.close(&dep, "Signed");
    assert_eq!(unblocked(&w, &home), vec![line(WORK, &item, "closed")]);
    assert_eq!(active_at(&w, &item), Some(w.now));
}

// ------------------------------------------------------- the idle clock

#[test]
fn the_idle_clock_starts_again_so_the_next_sweep_neither_nudges_nor_reclaims() {
    let mut w = World::new();
    let p = parked(&mut w);
    // Nudged after 30 minutes idle, taken back after two hours.
    w.ok(
        w.member(),
        command("project.set_check_in_policy", json!({ "project": p.launch.project, "nudge_idle_mins": 30, "reclaim_idle_mins": 120, "reclaim_after_check_ins": 5 })),
    );
    w.tick();
    let waiting = w.item(&p.item).claim.expect("still claimed");
    assert!(waiting.nudged_at.is_none(), "waiting on purpose is never idle: {waiting:?}");

    w.close(&p.blocker, "Signed");
    let swept = w.tick();
    assert!(events_of(&swept, EventKind::ItemClaimNudged).is_empty(), "{swept:?}");
    assert!(events_of(&swept, EventKind::ItemClaimReclaimed).is_empty(), "{swept:?}");
    let held = w.item(&p.item).claim.expect("still claimed");
    assert_eq!((held.thread, held.nudged_at, held.active_at), (p.claimer.clone(), None, Some(w.now)), "the time it waited never counts as idle");
}

#[test]
fn a_claimer_whose_last_turn_failed_is_told_but_its_clock_is_left() {
    let mut w = World::new();
    let p = parked(&mut w);
    w.ok(w.member(), Command::ThreadSend(ThreadText { thread: p.claimer.clone(), text: "Go on".into(), mentions: Vec::new(), execution_target: None, draft: None }));
    w.hub(Command::HubTurnWanted(TurnWanted { thread: p.claimer.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap();
    for message in thread_row(&w, &p.claimer).queued {
        w.hub(Command::HubQueuedSent(QueuedOne { thread: p.claimer.clone(), message: message.id })).unwrap();
    }
    let turn = thread_row(&w, &p.claimer).turn;
    w.hub(Command::HubTurnEnd(TurnEnd { thread: p.claimer.clone(), turn, how: HowEnded::Failed, reason: Some("overloaded".into()) })).unwrap();
    assert_eq!(thread_row(&w, &p.claimer).last_turn.map(|t| t.how), Some(HowEnded::Failed), "the premise: its turn failed");
    let before = active_at(&w, &p.item);
    w.pass(10 * MINUTE);

    w.close(&p.blocker, "Signed");
    assert_eq!(unblocked(&w, &p.claimer), vec![line(WORK, &p.item, "closed")]);
    assert_eq!(active_at(&w, &p.item), before, "a failed thread did nothing for its claim");
}

// ------------------------------------------------------ never told

#[test]
fn a_lapsed_lease_is_not_told() {
    let mut w = World::new();
    let launch = launch(&mut w, "Spring launch");
    let claimer = w.thread(Some(&launch.project), "Writer");
    let item = work(&mut w, &launch.outcome, WORK);
    let dep = blocker(&mut w, &launch.outcome, BLOCKER);
    claim_for(&mut w, &claimer, &item, HOUR);
    waits(&mut w, &item, vec![on(&dep)]);
    w.pass(2 * HOUR);

    w.close(&dep, "Signed");
    assert!(unblocked(&w, &claimer).is_empty(), "{:?}", told_lines(&w, &claimer));
}

#[test]
fn a_stuck_item_is_not_told() {
    let mut w = World::new();
    let p = parked(&mut w);
    w.ok(World::agent(&p.claimer), Command::ItemStuck(ItemStuck { item: p.item.clone(), reason: "The venue has not answered".into(), epoch: None, retention_sources: Vec::new() }));
    assert!(w.item(&p.item).stuck.is_some(), "the premise: stuck");
    let before = active_at(&w, &p.item);
    w.pass(MINUTE);

    w.close(&p.blocker, "Signed");
    assert!(unblocked(&w, &p.claimer).is_empty(), "{:?}", told_lines(&w, &p.claimer));
    assert_eq!(active_at(&w, &p.item), before);
}

#[test]
fn an_archived_claimer_is_not_told() {
    let mut w = World::new();
    let launch = launch(&mut w, "Spring launch");
    let home = w.thread(None, "Home");
    let item = work(&mut w, &launch.outcome, WORK);
    let dep = blocker(&mut w, &launch.outcome, BLOCKER);
    claim(&mut w, &home, &item);
    waits(&mut w, &item, vec![on(&dep)]);
    w.ok(w.member(), Command::ThreadArchive(OnThread { thread: home.clone() }));

    let closed = w.close(&dep, "Signed");
    assert!(unblocked(&w, &home).is_empty(), "{:?}", told_lines(&w, &home));
    assert!(queued_for(&closed.events, &home).is_empty(), "{:?}", closed.events);
}

#[test]
fn a_claim_in_an_archived_project_is_not_told() {
    let mut w = World::new();
    let gone = launch(&mut w, "Spring launch");
    let other = launch(&mut w, "Autumn fair");
    let home = w.thread(None, "Home");
    let item = work(&mut w, &gone.outcome, WORK);
    let dep = blocker(&mut w, &other.outcome, BLOCKER);
    claim(&mut w, &home, &item);
    waits(&mut w, &item, vec![on(&dep)]);
    w.ok(w.member(), Command::ProjectArchive(OnProject { project: gone.project.clone() }));
    assert!(w.item(&item).claim.is_some_and(|c| c.thread == home), "the premise: the Home claim is kept");
    let before = active_at(&w, &item);
    w.pass(MINUTE);

    w.close(&dep, "Signed");
    assert!(unblocked(&w, &home).is_empty(), "{:?}", told_lines(&w, &home));
    assert_eq!(active_at(&w, &item), before);
}

/// The owner's assistant, as the iMessage line opens it: outside every
/// project, held from work.
fn assistant(w: &mut World) -> ThreadId {
    let at = |kind: &str, address: &str| ChannelAddress { kind: kind.into(), address: address.into() };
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

#[test]
fn the_owners_assistant_is_never_told_of_a_home_claim() {
    let mut w = World::new();
    let owners = assistant(&mut w);
    let item = loose(&mut w, None, Some(&owners), WORK, Holder::Agent { role: None });
    let owner = Holder::Member { member: w.owner.clone() };
    let dep = loose(&mut w, None, Some(&owners), BLOCKER, owner);
    claim(&mut w, &owners, &item);
    waits(&mut w, &item, vec![on(&dep)]);
    let before = active_at(&w, &item);
    w.pass(MINUTE);

    w.close(&dep, "Signed");
    assert!(unblocked(&w, &owners).is_empty(), "{:?}", told_lines(&w, &owners));
    assert_eq!(active_at(&w, &item), before);
}

#[test]
fn a_claim_whose_item_moved_behind_a_sealed_wall_is_not_told() {
    let mut w = World::new();
    let open = launch(&mut w, "Spring launch");
    let sealed = launch(&mut w, "Client A");
    seal(&mut w, &sealed.project);
    let home = w.thread(None, "Home");
    let item = work(&mut w, &open.outcome, WORK);
    let dep = blocker(&mut w, &open.outcome, BLOCKER);
    claim(&mut w, &home, &item);
    waits(&mut w, &item, vec![on(&dep)]);
    move_to(&mut w, &item, &sealed.outcome);
    let before = active_at(&w, &item);
    w.pass(MINUTE);

    w.close(&dep, "Signed");
    assert!(unblocked(&w, &home).is_empty(), "{:?}", told_lines(&w, &home));
    assert_eq!(active_at(&w, &item), before);
}

/// M3: a thread of one project whose claimed item moved into another is
/// never told of it there, as the idle sweep never tells it
/// (`claim_governed_by_project`).
#[test]
fn a_claim_whose_item_moved_to_another_project_is_not_told() {
    let mut w = World::new();
    let a = launch(&mut w, "Spring launch");
    let b = launch(&mut w, "Autumn fair");
    let claimer = w.thread(Some(&a.project), "Writer");
    let item = work(&mut w, &a.outcome, WORK);
    let dep = blocker(&mut w, &a.outcome, BLOCKER);
    claim(&mut w, &claimer, &item);
    waits(&mut w, &item, vec![on(&dep)]);
    move_to(&mut w, &item, &b.outcome);
    let before = active_at(&w, &item);
    w.pass(MINUTE);

    w.close(&dep, "Signed");
    assert!(unblocked(&w, &claimer).is_empty(), "{:?}", told_lines(&w, &claimer));
    assert_eq!(active_at(&w, &item), before);
}

/// M2(b): the claimer's own close is no news to it, and no reset either:
/// its clock is its own word's.
#[test]
fn a_claimer_that_resolves_the_wait_itself_is_not_told_and_its_clock_is_left() {
    let mut w = World::new();
    let launch = launch(&mut w, "Spring launch");
    let claimer = w.thread(Some(&launch.project), "Writer");
    let item = work(&mut w, &launch.outcome, WORK);
    let dep = work(&mut w, &launch.outcome, BLOCKER);
    claim(&mut w, &claimer, &item);
    let dep_claim = claim(&mut w, &claimer, &dep);
    waits(&mut w, &item, vec![on(&dep)]);
    let before = active_at(&w, &item);
    w.pass(HOUR);

    w.ok(
        World::agent(&claimer),
        Command::ItemClose(ItemClose { item: dep.clone(), proof: ProofOf::Manual { note: "Signed".into() }, version: None, epoch: Some(dep_claim.epoch), result: None, tags: Vec::new(), retention_sources: Vec::new() }),
    );
    assert!(w.item(&item).open_waits().next().is_none(), "the premise: unblocked");
    assert!(unblocked(&w, &claimer).is_empty(), "{:?}", told_lines(&w, &claimer));
    assert_eq!(active_at(&w, &item), before, "its own act never resets its clock here");
}

// ---------------------------------------- the item's own wakes (P2-1)

#[test]
fn a_time_wait_coming_due_wakes_the_claimer() {
    let mut w = World::new();
    let launch = launch(&mut w, "Spring launch");
    let claimer = w.thread(Some(&launch.project), "Writer");
    let item = work(&mut w, &launch.outcome, WORK);
    claim(&mut w, &claimer, &item);
    let at = w.now + HOUR;
    waits(&mut w, &item, vec![WaitOn::Time { at }]);
    w.pass(HOUR);

    let ticked = w.tick();
    assert!(events_of(&ticked, EventKind::WakeFired).iter().any(|e| e.detail["item"] == item.as_str()), "{ticked:?}");
    told_by_the_wake_alone(&w, &ticked, &claimer, &item, "it was set for ");
    assert_eq!(active_at(&w, &item), Some(w.now));
    hive_never_told_unblocked(&ticked);
}

#[test]
fn an_event_wait_arriving_wakes_the_claimer() {
    let mut w = World::new();
    let launch = launch(&mut w, "Spring launch");
    let claimer = w.thread(Some(&launch.project), "Writer");
    let item = work(&mut w, &launch.outcome, WORK);
    claim(&mut w, &claimer, &item);
    waits(&mut w, &item, vec![WaitOn::Event { pattern: "deploy.done".into() }]);
    w.pass(HOUR);

    let thing: ThingId = made(&w.ok(
        World::agent(&launch.hive),
        Command::ThingUpsert(ThingUpsert { id: None, key: "deploys.example/launch".into(), kind: "deploy".into(), source: "ci".into(), title: None, url: None, state: None, version: None, project: None }),
    ));
    let reported = w.ok(World::agent(&launch.hive), Command::ThingReport(ThingReport { thing, state: None, version: None, event: Some("deploy.done".into()), check: None }));
    assert!(w.item(&item).open_waits().next().is_none(), "the premise: the deploy readied it");
    told_by_the_wake_alone(&w, &reported.events, &claimer, &item, "the event `deploy.done` arrived");
    assert_eq!(active_at(&w, &item), Some(w.now));
    hive_never_told_unblocked(&reported.events);
}

#[test]
fn an_item_and_time_join_wakes_the_claimer_when_the_time_comes_last() {
    let mut w = World::new();
    let p = parked(&mut w);
    let at = w.now + HOUR;
    waits(&mut w, &p.item, vec![WaitOn::Time { at }]);

    w.close(&p.blocker, "Signed");
    assert!(unblocked(&w, &p.claimer).is_empty(), "the time is still to come: {:?}", told_lines(&w, &p.claimer));
    let before = active_at(&w, &p.item);
    w.pass(HOUR);
    let ticked = w.tick();
    told_by_the_wake_alone(&w, &ticked, &p.claimer, &p.item, "it was set for ");
    assert_ne!(before, Some(w.now), "the premise: its clock had not started again");
    assert_eq!(active_at(&w, &p.item), Some(w.now));
}

/// The tick that fires a due wake, or releases a due hold, sweeps idle
/// claims before it reacts to either: the time waited on purpose is none of
/// it all the same.
#[test]
fn a_wait_that_comes_due_is_neither_nudged_nor_reclaimed_in_the_same_tick() {
    for held in [false, true] {
        let mut w = World::new();
        let launch = launch(&mut w, "Spring launch");
        let claimer = w.thread(Some(&launch.project), "Writer");
        let item = work(&mut w, &launch.outcome, WORK);
        w.ok(
            w.member(),
            command("project.set_check_in_policy", json!({ "project": launch.project, "nudge_idle_mins": 30, "reclaim_idle_mins": 120, "reclaim_after_check_ins": 5 })),
        );
        claim(&mut w, &claimer, &item);
        let at = w.now + 3 * HOUR;
        if held {
            hold(&mut w, Releases::Time { at }, std::slice::from_ref(&item));
        } else {
            waits(&mut w, &item, vec![WaitOn::Time { at }]);
        }
        assert!(w.item(&item).open_waits().next().is_some(), "the premise: it waits, held {held}");
        w.pass(3 * HOUR);

        let ticked = w.tick();
        assert!(w.item(&item).open_waits().next().is_none(), "the premise: its time came, held {held}");
        assert!(events_of(&ticked, EventKind::ItemClaimNudged).is_empty(), "held {held}: {ticked:?}");
        assert!(events_of(&ticked, EventKind::ItemClaimReclaimed).is_empty(), "held {held}: {ticked:?}");
        let claimed = w.item(&item).claim.expect("still claimed");
        assert_eq!((claimed.thread, claimed.nudged_at, claimed.active_at), (claimer.clone(), None, Some(w.now)), "held {held}");
        // Told once either way: by its own wake, or by the line.
        assert_eq!((wakes_told(&w, &claimer).len(), unblocked(&w, &claimer).len()), if held { (0, 1) } else { (1, 0) }, "held {held}");
    }
}

#[test]
fn a_wake_that_resolves_no_wait_never_says_unblocked() {
    let mut w = World::new();
    let launch = launch(&mut w, "Spring launch");
    let claimer = w.thread(Some(&launch.project), "Writer");
    let item = work(&mut w, &launch.outcome, WORK);
    claim(&mut w, &claimer, &item);
    let due = w.now + HOUR;
    w.ok(w.member(), Command::WakeSet(WakeSet { id: None, target: WakeTarget::Item { item: item.clone() }, due_at: Some(due), event: None }));
    let before = active_at(&w, &item);
    w.pass(HOUR);

    let ticked = w.tick();
    let fired = events_of(&ticked, EventKind::WakeFired);
    assert!(fired.iter().any(|e| e.detail["item"] == item.as_str()), "the premise: its own wake fired: {ticked:?}");
    assert_eq!(active_at(&w, &item), before, "no wait resolved: its clock is left");
    assert!(unblocked(&w, &claimer).is_empty(), "{:?}", told_lines(&w, &claimer));
}

/// The change that frees an item starts its worker before anything reacts to
/// the wait: that worker's claim never waited, so its brief is all it hears.
#[test]
fn a_worker_the_hub_starts_on_what_the_change_freed_is_not_told_unblocked() {
    let mut w = World::new();
    let launch = launch(&mut w, "Spring launch");
    let blocker = blocker(&mut w, &launch.outcome, BLOCKER);
    let mut file = item_under(&launch.outcome, WORK);
    file.waits_on = vec![waits_on_item(&blocker)];
    file.holder = Some(Holder::Agent { role: Some(launch.workhorse.clone()) });
    let (item, _) = w.file(w.member(), file);
    assert!(w.item(&item).claim.is_none(), "the premise: nobody has it while it waits");

    let closed = w.close(&blocker, "Signed").events;
    let worker = w.item(&item).claim.expect("the premise: started as the change settled").thread;
    assert!(unblocked(&w, &worker).is_empty(), "{:?}", told_lines(&w, &worker));
    let queued = thread_row(&w, &worker).queued;
    assert!(queued.iter().all(|m| !m.text.contains("Unblocked: ")), "{queued:?}");
    assert_eq!(queued.len(), 1, "its brief alone: {queued:?}");
    hive_never_told_unblocked(&closed);
}

// ------------------------------- a member's word is never stripped (P2-2)

fn text_part(id: &str) -> NewPart {
    let mut part = PartKind::Text.example();
    part["id"] = id.into();
    part["required"] = true.into();
    serde_json::from_value(part).expect("an example is a part")
}

/// An ask of the claimer's, the member's to answer, never Hive's: his
/// answer carries his word.
fn raise(w: &mut World, by: &ThreadId, item: Option<&ItemId>) -> AskId {
    raise_titled(w, by, item, "Which venue for the launch?")
}

fn raise_titled(w: &mut World, by: &ThreadId, item: Option<&ItemId>, title: &str) -> AskId {
    made(&w.ok(
        World::agent(by),
        Command::AskRaise(AskRaise {
            kept_media: Vec::new(),
            deliverables: Vec::new(),
            project: None,
            retention_sources: Vec::new(),
            id: None,
            item: item.cloned(),
            thread: Some(by.clone()),
            to: Some(w.owner.clone()),
            title: title.into(),
            attachments: Vec::new(),
            blocking: false,
            gate: None,
            gates: Vec::new(),
            parts: vec![text_part("p1")],
            together: false,
            brief: Brief { context: "The launch needs a venue: this ask is a test fixture.".into(), ..Default::default() },
            blocks: Vec::new(),
        }),
    ))
}

fn answer(w: &mut World, ask: &AskId) -> Applied {
    w.ok(
        w.member(),
        Command::AskAnswer(AskAnswer {
            note_files: Vec::new(),
            note_stored: Vec::new(),
            note_refs: Vec::new(),
            kept_files: Vec::new(),
            retention_sources: Vec::new(),
            ask: ask.clone(),
            part: "p1".into(),
            value: AnswerValue::Text { text: "The harbour hall".into() },
            through: "the app".into(),
            note: String::new(),
            expect_rev: None,
        }),
    )
}

/// Told the answer itself, it is not told again that the wait on it
/// resolved: not where the item's wake fires on it, nor where a paused
/// project holds that wake and the wait resolves without it.
#[test]
fn a_claimer_told_the_answer_it_waited_on_is_not_told_twice() {
    for paused in [false, true] {
        let mut w = World::new();
        let launch = launch(&mut w, "Spring launch");
        let claimer = w.thread(Some(&launch.project), "Writer");
        let item = work(&mut w, &launch.outcome, WORK);
        claim(&mut w, &claimer, &item);
        let ask = raise(&mut w, &claimer, None);
        waits(&mut w, &item, vec![WaitOn::Event { pattern: format!("ask.answered:{ask}") }]);
        w.pass(HOUR);
        if paused {
            w.ok(w.member(), Command::ProjectPause(ProjectPause { project: launch.project.clone(), reason: "On hold".into(), keep: Keep::default() }));
        }

        let answered = answer(&mut w, &ask);
        assert!(w.item(&item).open_waits().next().is_none(), "the premise: unblocked, paused {paused}");
        assert_eq!(events_of(&answered.events, EventKind::ItemWaitResolved).is_empty(), !paused, "the premise: what resolved it, paused {paused}");
        assert_eq!(told_lines(&w, &claimer).len(), 1, "the answer alone, paused {paused}: {:?}", told_lines(&w, &claimer));
        assert!(unblocked(&w, &claimer).is_empty(), "paused {paused}: {:?}", told_lines(&w, &claimer));
        assert!(wakes_told(&w, &claimer).is_empty(), "paused {paused}");
        assert_eq!(active_at(&w, &item), Some(w.now), "its clock starts again all the same, paused {paused}");
    }
}

#[test]
fn a_members_answer_waiting_for_the_claimer_keeps_his_word() {
    let mut w = World::new();
    let launch = launch(&mut w, "Spring launch");
    let claimer = w.thread(Some(&launch.project), "Writer");
    let item = work(&mut w, &launch.outcome, WORK);
    let mut approval = item_under(&launch.outcome, "Approve the venue");
    approval.closes_on = ClosesOn::Answer { ask: None };
    approval.holder = Some(Holder::Member { member: w.owner.clone() });
    approval.auto_dispatch = Some(false);
    let (approval, _) = w.file(w.member(), approval);
    claim(&mut w, &claimer, &item);
    waits(&mut w, &item, vec![on(&approval)]);
    let ask = raise(&mut w, &claimer, Some(&approval));
    w.pass(HOUR);

    answer(&mut w, &ask);
    assert_eq!(w.item(&approval).state, ItemState::Closed, "the premise: the answer closed the approval");
    assert!(w.item(&item).open_waits().next().is_none(), "the premise: unblocked");
    let row = thread_row(&w, &claimer);
    let told: Vec<&QueuedMessage> = row.queued.iter().filter(|m| m.id.starts_with(TOLD) && matches!(m.by, Actor::Hub)).collect();
    assert_eq!(told.iter().map(|m| m.directed_by.is_some()).collect::<Vec<_>>(), vec![true, false], "his answer keeps his word, the line behind it: {:?}", row.queued);
    assert!(!told[0].text.contains("Unblocked: "), "never joined into his word: {}", told[0].text);
    assert_eq!(unblocked(&w, &claimer), vec![line(WORK, &item, "closed")], "told that it goes on");
    assert_eq!(active_at(&w, &item), Some(w.now), "its clock starts again all the same");
}

// ---------------------------- a joined line still wants the thread (M1)

#[test]
fn a_line_joined_into_a_waiting_told_message_still_wants_the_claimer() {
    let mut w = World::new();
    let p = parked(&mut w);
    let second = work(&mut w, &p.launch.outcome, "Print the flyers");
    let second_dep = blocker(&mut w, &p.launch.outcome, "Flyer proofs");
    claim(&mut w, &p.claimer, &second);
    waits(&mut w, &second, vec![on(&second_dep)]);

    let first = w.close(&p.blocker, "Signed");
    let queued = queued_for(&first.events, &p.claimer);
    assert_eq!(queued.len(), 1, "{:?}", first.events);
    assert!(queued[0].detail.get("coalesced").is_none(), "a new message: {:?}", queued[0]);

    w.pass(MINUTE);
    let joined = w.close(&second_dep, "Proofed");
    let queued = queued_for(&joined.events, &p.claimer);
    assert_eq!(queued.len(), 1, "said once: {:?}", joined.events);
    assert_eq!((&queued[0].detail["coalesced"], &queued[0].detail["unblocked"]), (&json!(true), &json!(second)), "{:?}", queued[0]);
    let row = thread_row(&w, &p.claimer);
    assert_eq!(row.queued.iter().filter(|m| m.id.starts_with(TOLD)).count(), 1, "one told message: {:?}", row.queued);
    assert_eq!(unblocked(&w, &p.claimer), vec![line(WORK, &p.item, "closed"), line("Print the flyers", &second, "closed")]);
}

// ------------------------- a check-in is told for its next turn (M2(a))

#[test]
fn a_check_in_claimer_is_told_for_its_next_turn_never_steered() {
    let mut w = World::new();
    let launch = launch(&mut w, "Spring launch");
    // Work in the project, so the schedule checks in with it.
    let mut ready = item_under(&launch.outcome, "Shoot the photos");
    ready.holder = Some(Holder::Agent { role: Some(launch.workhorse.clone()) });
    ready.auto_dispatch = Some(false);
    w.file(w.member(), ready);
    // Under no outcome: nothing of it is told to Hive, so no told message
    // waits in the check-in's queue when the line comes.
    let item = loose(&mut w, Some(&launch.project), None, WORK, Holder::Agent { role: None });
    let owner = Holder::Member { member: w.owner.clone() };
    let dep = loose(&mut w, Some(&launch.project), None, BLOCKER, owner);
    // What waits in the project taken first, so no check-in is under way.
    let threads: Vec<Thread> = w.store.all::<Thread>().unwrap().into_iter().filter(|t| t.project.as_ref() == Some(&launch.project)).collect();
    for thread in threads {
        for message in &thread.queued {
            w.ok(w.member(), Command::ThreadQueuedCancel(QueuedOne { thread: thread.id.clone(), message: message.id.clone() }));
        }
    }
    w.pass(10 * MINUTE);
    w.tick();
    let check_in = w
        .store
        .all::<Thread>()
        .unwrap()
        .into_iter()
        .filter(|t| t.project.as_ref() == Some(&launch.project) && matches!(&t.origin, ThreadOrigin::Hub { why, .. } if why == CHECK_IN) && t.state != ThreadState::Archived)
        .max_by_key(|t| t.created_rev)
        .expect("a check-in is opened")
        .id;
    claim(&mut w, &check_in, &item);
    waits(&mut w, &item, vec![on(&dep)]);
    // Its turn runs and has taken what it was told.
    let started = w.hub(Command::HubTurnWanted(TurnWanted { thread: check_in.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap();
    assert_eq!(started.output, Output::Started, "{:?}", started.output);
    for message in thread_row(&w, &check_in).queued {
        w.hub(Command::HubQueuedSent(QueuedOne { thread: check_in.clone(), message: message.id })).unwrap();
    }
    let row = thread_row(&w, &check_in);
    assert_eq!(row.state, ThreadState::Running, "the premise: running");
    assert!(row.queued.iter().all(|m| !m.id.starts_with(TOLD)), "the premise: no told message waits: {:?}", row.queued);

    let closed = w.close(&dep, "Signed");
    let steered: Vec<&Event> = events_of(&closed.events, EventKind::ThreadSteered).into_iter().filter(|e| e.row.id == check_in.as_str()).collect();
    assert!(steered.is_empty(), "a check-in is never steered: {steered:?}");
    assert_eq!(unblocked(&w, &check_in), vec![line(WORK, &item, "closed")], "told for its next turn");
}

// ------------------------------- said once across a pause (#81689 Minor 1)

fn pause(w: &mut World, project: &ProjectId) {
    w.ok(w.member(), Command::ProjectPause(ProjectPause { project: project.clone(), reason: "On hold".into(), keep: Keep::default() }));
}

/// The project goes on, and the hub's next two ticks.
fn goes_on(w: &mut World, project: &ProjectId) -> Vec<Event> {
    w.ok(w.member(), Command::ProjectResume(OnProject { project: project.clone() }));
    let mut events = w.tick();
    w.pass(MINUTE);
    events.extend(w.tick());
    events
}

/// A whole turn of a thread, which takes what waits for it.
fn turn(w: &mut World, thread: &ThreadId) {
    w.hub(Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap();
    for message in thread_row(w, thread).queued {
        w.hub(Command::HubQueuedSent(QueuedOne { thread: thread.clone(), message: message.id })).unwrap();
    }
    w.hub(Command::HubTurnEnded(OnThread { thread: thread.clone() })).unwrap();
}

/// The hidden worker an item was opened as it was filed is done and gone:
/// what Hive hears of the item goes to the Hive thread that owns it.
fn without_a_worker(w: &mut World, item: &ItemId) {
    let scope = ReactionScope::Item { item: item.clone() };
    let workers = |w: &World| -> Vec<Thread> {
        w.store.all::<Thread>().unwrap().into_iter().filter(|t| t.state != ThreadState::Archived && t.origin.hub_scope() == Some(&scope)).collect()
    };
    for worker in workers(w) {
        if !worker.queued.is_empty() {
            turn(w, &worker.id);
        }
        if thread_row(w, &worker.id).state != ThreadState::Archived {
            w.ok(w.member(), Command::ThreadArchive(OnThread { thread: worker.id }));
        }
    }
    assert!(workers(w).is_empty(), "the premise: no worker of its own");
}

/// Every line and wake message waiting for a thread that says its item goes
/// on, or what it waited on came.
fn heard(w: &World, thread: &ThreadId) -> Vec<String> {
    thread_row(w, thread).queued.into_iter().filter(|m| matches!(m.by, Actor::Hub)).map(|m| m.text).collect()
}

/// The item it waited on closes while the project is paused: its wake,
/// held, tells it as the project goes on, and that is all it hears.
#[test]
fn an_item_closed_during_a_pause_is_said_once_as_the_project_goes_on() {
    let mut w = World::new();
    let launch = launch(&mut w, "Spring launch");
    let elsewhere = self::launch(&mut w, "Autumn fair");
    let claimer = w.thread(Some(&launch.project), "Writer");
    let item = work(&mut w, &launch.outcome, WORK);
    let dep = blocker(&mut w, &elsewhere.outcome, BLOCKER);
    claim(&mut w, &claimer, &item);
    waits(&mut w, &item, vec![WaitOn::Event { pattern: format!("item.closed:{dep}") }]);
    pause(&mut w, &launch.project);

    w.close(&dep, "Signed");
    assert!(w.item(&item).open_waits().next().is_none(), "the premise: unblocked");
    assert!(heard(&w, &claimer).is_empty(), "its held wake will say so: {:?}", heard(&w, &claimer));
    assert_eq!(active_at(&w, &item), Some(w.now), "its clock starts again all the same");

    goes_on(&mut w, &launch.project);
    let wakes = wakes_told(&w, &claimer);
    assert_eq!(wakes.len(), 1, "{wakes:?}");
    assert_eq!(wakes[0].matches("Your wake ").count(), 1, "{wakes:?}");
    assert!(wakes[0].contains(&format!("(for {item}): the event `item.closed:{dep}` arrived")), "{wakes:?}");
    assert_eq!(heard(&w, &claimer).len(), 1, "said once: {:?}", heard(&w, &claimer));
}

/// Another thread's ask answered during the pause: the same.
#[test]
fn an_ask_answered_during_a_pause_is_said_once_as_the_project_goes_on() {
    let mut w = World::new();
    let launch = launch(&mut w, "Spring launch");
    let claimer = w.thread(Some(&launch.project), "Writer");
    let asker = w.thread(Some(&launch.project), "Venues");
    let item = work(&mut w, &launch.outcome, WORK);
    claim(&mut w, &claimer, &item);
    let ask = raise(&mut w, &asker, None);
    waits(&mut w, &item, vec![WaitOn::Event { pattern: format!("ask.answered:{ask}") }]);
    pause(&mut w, &launch.project);

    answer(&mut w, &ask);
    assert!(w.item(&item).open_waits().next().is_none(), "the premise: unblocked");
    assert!(heard(&w, &claimer).is_empty(), "its held wake will say so: {:?}", heard(&w, &claimer));

    goes_on(&mut w, &launch.project);
    assert_eq!((wakes_told(&w, &claimer).len(), heard(&w, &claimer).len()), (1, 1), "said once: {:?}", heard(&w, &claimer));
}

/// The claimer told the answer to its own ask during the pause is not woken
/// by its item's held wake for the same answer once the project goes on.
#[test]
fn a_claimer_told_its_answer_during_a_pause_hears_nothing_more_as_the_project_goes_on() {
    let mut w = World::new();
    let launch = launch(&mut w, "Spring launch");
    let claimer = w.thread(Some(&launch.project), "Writer");
    let item = work(&mut w, &launch.outcome, WORK);
    let other = blocker(&mut w, &launch.outcome, BLOCKER);
    claim(&mut w, &claimer, &item);
    let ask = raise(&mut w, &claimer, None);
    // Another wait left open: told the answer all the same.
    waits(&mut w, &item, vec![WaitOn::Event { pattern: format!("ask.answered:{ask}") }, on(&other)]);
    pause(&mut w, &launch.project);
    answer(&mut w, &ask);
    let told = heard(&w, &claimer);
    assert_eq!(told.len(), 1, "the premise: told the answer: {told:?}");

    let events = goes_on(&mut w, &launch.project);
    assert_eq!(heard(&w, &claimer), told, "nothing more");
    assert!(events_of(&events, EventKind::WakeFired).is_empty(), "{events:?}");
    w.close(&other, "Signed");
    assert_eq!(unblocked(&w, &claimer), vec![line(WORK, &item, "closed")], "its last wait is news of its own");
}

/// A job that ends during the pause, another thread's: the same.
#[test]
fn a_job_that_ends_during_a_pause_is_said_once_as_the_project_goes_on() {
    let mut w = World::new();
    let launch = launch(&mut w, "Spring launch");
    let claimer = w.thread(Some(&launch.project), "Writer");
    let builder = w.thread(Some(&launch.project), "Site build");
    let item = work(&mut w, &launch.outcome, WORK);
    claim(&mut w, &claimer, &item);
    let job: JobId = made(&w.ok(w.member(), command("job.start", json!({ "thread": builder, "command": "cargo test", "notify_on_end": false }))));
    waits(&mut w, &item, vec![WaitOn::Event { pattern: format!("job.ended:{job}") }]);
    pause(&mut w, &launch.project);

    w.hub(Command::HubJobState(JobStateSet { job: job.clone(), state: JobState::Done, exit_code: Some(0), reason: None, placement: None, output_bytes: 3, output_tail: None, sandbox_id: None, sandbox_destroyed: false }))
        .unwrap();
    assert!(w.item(&item).open_waits().next().is_none(), "the premise: unblocked");
    assert!(heard(&w, &claimer).is_empty(), "its held wake will say so: {:?}", heard(&w, &claimer));
    assert_eq!(active_at(&w, &item), Some(w.now), "its clock starts again all the same");

    goes_on(&mut w, &launch.project);
    let queued = thread_row(&w, &claimer).queued;
    assert_eq!(queued.len(), 1, "said once: {queued:?}");
    assert_eq!(queued[0].job_ended.iter().map(|ended| &ended.job).collect::<Vec<_>>(), vec![&job], "with how it ended: {queued:?}");
}

/// An event no tick fires again: the line says it at once, or nothing would.
#[test]
fn a_thing_event_during_a_pause_is_said_by_the_line_alone() {
    let mut w = World::new();
    let launch = launch(&mut w, "Spring launch");
    let claimer = w.thread(Some(&launch.project), "Writer");
    let item = work(&mut w, &launch.outcome, WORK);
    claim(&mut w, &claimer, &item);
    waits(&mut w, &item, vec![WaitOn::Event { pattern: "deploy.done".into() }]);
    let thing: ThingId = made(&w.ok(
        World::agent(&launch.hive),
        Command::ThingUpsert(ThingUpsert { id: None, key: "deploys.example/launch".into(), kind: "deploy".into(), source: "ci".into(), title: None, url: None, state: None, version: None, project: None }),
    ));
    pause(&mut w, &launch.project);

    w.ok(World::agent(&launch.hive), Command::ThingReport(ThingReport { thing, state: None, version: None, event: Some("deploy.done".into()), check: None }));
    assert_eq!(unblocked(&w, &claimer), vec![line(WORK, &item, "arrived")]);
    goes_on(&mut w, &launch.project);
    assert_eq!(heard(&w, &claimer).len(), 1, "said once: {:?}", heard(&w, &claimer));
}

// ------------------- dropped or withdrawn is said once (#81689 Minor 2)

/// Told that the item it waited on was dropped, the claimer is not told that
/// the wait resolved too; its clock starts again all the same.
#[test]
fn a_claimer_told_what_it_waited_on_was_dropped_is_not_told_twice() {
    let mut w = World::new();
    let launch = launch(&mut w, "Spring launch");
    let claimer = w.thread(Some(&launch.project), "Writer");
    let item = work(&mut w, &launch.outcome, WORK);
    let dep = blocker(&mut w, &launch.outcome, BLOCKER);
    claim(&mut w, &claimer, &item);
    waits(&mut w, &item, vec![WaitOn::Event { pattern: format!("item.closed:{dep}") }]);
    w.pass(HOUR);

    let dropped = w.ok(w.member(), Command::ItemDrop(ItemNote { item: dep.clone(), note: "Not needed".into(), retention_sources: Vec::new() }));
    assert!(w.item(&item).open_waits().next().is_none(), "the premise: unblocked");
    let lines = told_lines(&w, &claimer);
    assert_eq!(lines.len(), 1, "{lines:?}");
    assert!(lines[0].contains(&format!("({dep}) was dropped and will never close.")), "{lines:?}");
    assert_eq!(queued_for(&dropped.events, &claimer).len(), 1, "wanted once: {:?}", dropped.events);
    assert_eq!(active_at(&w, &item), Some(w.now));
}

/// Waiting on the item itself, it has no wake to be told of: the line is all
/// that says the wait is over.
#[test]
fn a_claimer_not_told_of_the_drop_is_told_the_wait_resolved() {
    let mut w = World::new();
    let p = parked(&mut w);
    w.ok(w.member(), Command::ItemDrop(ItemNote { item: p.blocker.clone(), note: "Not needed".into(), retention_sources: Vec::new() }));
    assert_eq!(told_lines(&w, &p.claimer), vec![line(WORK, &p.item, "dropped")]);
}

fn withdraw(ask: &AskId, note: &str) -> Command {
    Command::AskWithdraw(AskWithdraw { note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), retention_sources: Vec::new(), ask: ask.clone(), note: note.into() })
}

/// An ask withdrawn: a claimer that did not ask hears its wake was
/// cancelled, one that did hears the member's note, each once and with no
/// line beside it. A quiet withdrawal tells no asker, so the line does.
#[test]
fn a_claimer_whose_awaited_ask_is_withdrawn_is_told_once() {
    for (own, note, says) in [
        (false, "", "was cancelled."),
        (false, "Use the town hall", "was cancelled."),
        (true, "Use the town hall", "Use the town hall"),
        (true, "", "Unblocked: "),
    ] {
        let case = format!("its own ask {own}, note {note:?}");
        let mut w = World::new();
        let launch = launch(&mut w, "Spring launch");
        let claimer = w.thread(Some(&launch.project), "Writer");
        let asker = if own { claimer.clone() } else { w.thread(Some(&launch.project), "Venues") };
        let item = work(&mut w, &launch.outcome, WORK);
        claim(&mut w, &claimer, &item);
        let ask = raise(&mut w, &asker, None);
        waits(&mut w, &item, vec![WaitOn::Event { pattern: format!("ask.answered:{ask}") }]);
        w.pass(HOUR);

        let withdrawn = w.ok(w.member(), withdraw(&ask, note));
        assert!(w.item(&item).open_waits().next().is_none(), "{case}: the premise: unblocked");
        let lines = told_lines(&w, &claimer);
        assert_eq!(lines.len(), 1, "{case}: {lines:?}");
        assert!(heard(&w, &claimer)[0].contains(says), "{case}: {:?}", heard(&w, &claimer));
        assert_eq!(queued_for(&withdrawn.events, &claimer).len(), 1, "{case}: wanted once: {:?}", withdrawn.events);
        assert_eq!(active_at(&w, &item), Some(w.now), "{case}");
    }
}

// ----------------------- the claimer is the Hive thread (#81689 Minor 3)

/// The Hive thread that holds the claim owns the item, so what Hive hears of
/// it goes there: it is told once, that its item goes on. Another's claim
/// leaves Hive hearing of the wait as before.
#[test]
fn a_hive_thread_that_holds_the_claim_is_told_once() {
    for hives in [false, true] {
        let mut w = World::new();
        let launch = launch(&mut w, "Spring launch");
        let hive_role = w.project_role(&launch.project, ProjectRole::Hive);
        let lead = w.thread_in(&launch.project, &hive_role, "Launch lead");
        assert!(!thread_row(&w, &lead).members_discussion(), "the premise: no member's discussion");
        let claimer = if hives { lead } else { w.thread(Some(&launch.project), "Writer") };
        let item = work(&mut w, &launch.outcome, WORK);
        without_a_worker(&mut w, &item);
        claim(&mut w, &claimer, &item);
        let go = hold(&mut w, Releases::Go { member: None }, std::slice::from_ref(&item));
        w.pass(HOUR);

        let released = w.ok(w.member(), Command::HoldRelease(OnHold { hold: go }));
        let lines = told_lines(&w, &claimer);
        assert_eq!(lines, vec![line(WORK, &item, "released")], "Hive's {hives}");
        assert_eq!(queued_for(&released.events, &claimer).len(), 1, "wanted once, Hive's {hives}: {:?}", released.events);
        let told_hive = events_of(&released.events, EventKind::HiveTold).iter().filter(|e| e.detail["why"].as_str().is_some_and(|why| why.starts_with("A wait resolved: "))).count();
        assert_eq!(told_hive, usize::from(!hives), "Hive's {hives}: {:?}", released.events);
    }
}

// ----------- a member's word and what else is told, either first (M8)

/// His answer that comes while a told message without his word waits is told
/// in a message of its own, carrying it; so is what is told after it. Neither
/// is lost, and what carries no word gains none.
#[test]
fn a_members_answer_is_never_joined_with_what_carries_no_word() {
    let mut w = World::new();
    let p = parked(&mut w);
    let second = work(&mut w, &p.launch.outcome, "Print the flyers");
    let dep = blocker(&mut w, &p.launch.outcome, "Flyer proofs");
    claim(&mut w, &p.claimer, &second);
    waits(&mut w, &second, vec![WaitOn::Event { pattern: format!("item.closed:{dep}") }]);
    let (first, again) = (raise(&mut w, &p.claimer, None), raise_titled(&mut w, &p.claimer, None, "Which caterer for the launch?"));

    // No word waits: the line. Then his answers, joined to each other alone.
    w.close(&p.blocker, "Signed");
    assert_eq!(unblocked(&w, &p.claimer).len(), 1, "the premise: the line waits");
    answer(&mut w, &first);
    answer(&mut w, &again);
    // Then word of no one's again.
    w.ok(w.member(), Command::ItemDrop(ItemNote { item: dep.clone(), note: "Not needed".into(), retention_sources: Vec::new() }));

    let told: Vec<(bool, String)> =
        thread_row(&w, &p.claimer).queued.into_iter().filter(|m| m.id.starts_with(TOLD) && matches!(m.by, Actor::Hub)).map(|m| (m.directed_by.is_some(), m.text)).collect();
    assert_eq!(told.iter().map(|(his, _)| *his).collect::<Vec<_>>(), vec![false, true, false], "{told:?}");
    assert!(told[0].1.contains("Unblocked: ") && !told[0].1.contains("harbour hall"), "{told:?}");
    assert_eq!(told[1].1.matches("harbour hall").count(), 2, "both answers, together: {told:?}");
    assert!(told[2].1.contains("was dropped and will never close"), "{told:?}");
}
