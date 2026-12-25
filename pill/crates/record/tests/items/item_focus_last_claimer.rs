//! An open, unclaimed item's focus, as the hub tells it to the fresh Hive
//! worker it opens for that item, names the thread that last held it this
//! round, so Hive verifies before starting a second worker on an
//! irreversible task. Warned of ("verify before re-dispatching") only when
//! it may still be at it: let go of by itself, only while it holds
//! background work (a routine hand-back is named, no alarm); its lease
//! lapsed while it runs, is queued, holds work or is warm in a fresh
//! hand-off window. A closed item names nobody, and a last claimer behind
//! a sealed wall or in the owner's assistant's conversation is never named
//! (nothing crosses a wall). The why lines and `unclaimed` stay as they
//! were.
//!
//! `itm_01MAA0D7B0XBQ2HH5282TDSPRS` (`waves/active #37122`).
//!
//! Run with `cargo nextest run -p pill-record --test items item_focus_last_claimer::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::{CHECK_IN, TOLD};

const LEASE: Millis = 6 * HOUR;
/// A claim let lapse within the test.
const SHORT: Millis = 30 * MINUTE;
const VERIFY: &str = "\u{2014} verify before re-dispatching";
const SENDBLUE: &str = "dev.pill.sendblue";
const OWNER_PHONE: &str = "+1 555 0100";

fn thread_row(w: &World, id: &ThreadId) -> Thread {
    w.store.find::<Thread>(id.as_str()).unwrap().unwrap()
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

/// The task line told to the live hidden worker the hub opened for `item`.
fn task_line(w: &World, project: &ProjectId, item: &ItemId) -> String {
    let worker = w
        .store
        .all::<Thread>()
        .unwrap()
        .into_iter()
        .find(|t| {
            t.project.as_ref() == Some(project)
                && t.state != ThreadState::Archived
                && matches!(&t.origin, ThreadOrigin::Hub { why, .. } if why == CHECK_IN)
                && t.origin.hub_scope() == Some(&ReactionScope::Item { item: item.clone() })
        })
        .unwrap_or_else(|| panic!("no worker opened for {item}"));
    let lines: Vec<String> = worker
        .queued
        .iter()
        .filter(|m| m.id.starts_with(TOLD) && matches!(m.by, Actor::Hub))
        .flat_map(|m| m.text.lines().filter_map(|l| l.strip_prefix("- ")).map(str::to_owned).collect::<Vec<_>>())
        .collect();
    lines.iter().find(|l| l.starts_with("Task: ")).cloned().unwrap_or_else(|| panic!("no task line: {lines:?}"))
}

/// A launch project with its Hive and an item for its workhorse that the
/// hub never starts by itself, filed by Hive (so nothing is woken for it).
fn launch(w: &mut World) -> (ProjectId, ItemId) {
    let project = w.project("Spring launch");
    let workhorse = w.project_role(&project, ProjectRole::Workhorse);
    launch_for(w, project, Some(workhorse))
}

/// [`launch`], its item held for `role` (None: any role).
fn launch_for(w: &mut World, project: ProjectId, role: Option<RoleId>) -> (ProjectId, ItemId) {
    let outcome = w.outcome(&project, "The release");
    let hive = w.hive(&project);
    let mut file = item_under(&outcome, "Deploy the router");
    file.holder = Some(Holder::Agent { role });
    file.auto_dispatch = Some(false);
    let (item, _) = w.file(World::agent(&hive), file);
    (project, item)
}

fn want_turn(w: &mut World, thread: &ThreadId) -> Output {
    w.hub(Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap().output
}

fn start(w: &mut World, thread: &ThreadId) {
    assert_eq!(want_turn(w, thread), Output::Started);
    assert_eq!(thread_row(w, thread).state, ThreadState::Running, "the premise: running");
}

/// One whole turn of `thread`, taken and ended cleanly: it is warm after.
fn take_a_turn(w: &mut World, thread: &ThreadId) {
    start(w, thread);
    let turn = thread_row(w, thread).turn;
    w.hub(Command::HubTurnEnd(TurnEnd { thread: thread.clone(), turn, how: HowEnded::Completed, reason: None })).unwrap();
}

fn holds_work(w: &mut World, thread: &ThreadId, holds_work: bool) {
    w.hub(Command::HubThreadHoldsWork(ThreadHoldsWork { thread: thread.clone(), holds_work, drains: false, sandbox_provider: None, sandbox_workspace: None })).unwrap();
    assert_eq!(thread_row(w, thread).holds_work, holds_work, "the premise");
}

/// The item's lease lapses on the hub's tick, with its last claimer as it
/// is: it ended this round, by the hub.
fn lapse(w: &mut World, item: &ItemId, by: &ThreadId) {
    w.pass(SHORT);
    let ticked = w.tick();
    assert!(!events_of(&ticked, EventKind::ItemLeaseLapsed).is_empty(), "{:?}", ticked.iter().map(|e| e.kind).collect::<Vec<_>>());
    let lapsed = w.item(item);
    assert!(
        lapsed.claim.is_none() && lapsed.past_claims.last().is_some_and(|p| &p.thread == by && p.round == lapsed.round && p.ended_how == ClaimEndReason::TimedOut),
        "the premise: lapsed this round: {lapsed:?}"
    );
}

// ------------------------------------------------- let go of by itself

/// A worker letting go of its item itself, mid-turn, holding no background
/// work, is a routine hand-back: named with its state, no alarm. The why
/// line is as it was.
#[test]
fn let_go_of_by_a_running_worker_itself_is_named_without_alarm() {
    let mut w = World::new();
    let (project, item) = launch(&mut w);
    let worker = w.thread(Some(&project), "Deployer");
    w.claim(&worker, &item, LEASE).unwrap();
    start(&mut w, &worker);
    drain(&mut w, &project);

    let released = w.ok(World::agent(&worker), Command::ItemRelease(ItemRelease { item: item.clone(), note: Some("handing over".into()) }));
    let told = events_of(&released.events, EventKind::HiveTold);
    assert!(told.iter().any(|e| e.detail["why"] == format!("Let go of, and nobody has it: Deploy the router (`{item}`)")), "{told:?}");
    let line = task_line(&w, &project, &item);
    assert!(line.starts_with(&format!("Task: Deploy the router (`{item}`): open; ")), "{line}");
    assert!(line.contains(&format!("; unclaimed; last claimer `{worker}` (handed_back, running)")), "{line}");
    assert!(!line.contains(VERIFY) && !line.contains("still active"), "{line}");
}

/// Letting go of it itself while its harness holds background work: that
/// work may still be at the item, so Hive is warned.
#[test]
fn let_go_of_by_a_worker_holding_background_work_warns_before_re_dispatching() {
    let mut w = World::new();
    let (project, item) = launch(&mut w);
    let worker = w.thread(Some(&project), "Deployer");
    w.claim(&worker, &item, LEASE).unwrap();
    start(&mut w, &worker);
    holds_work(&mut w, &worker, true);
    drain(&mut w, &project);

    w.ok(World::agent(&worker), Command::ItemRelease(ItemRelease { item: item.clone(), note: None }));
    let line = task_line(&w, &project, &item);
    assert!(line.contains(&format!("; unclaimed; last claimer `{worker}` (handed_back) is still active (holding background work) {VERIFY}")), "{line}");
}

/// Let go of by a worker between turns: named with its state, no alarm.
#[test]
fn let_go_of_by_an_idle_worker_names_it_with_its_state() {
    let mut w = World::new();
    let (project, item) = launch(&mut w);
    let worker = w.thread(Some(&project), "Deployer");
    w.claim(&worker, &item, LEASE).unwrap();
    drain(&mut w, &project);
    let row = thread_row(&w, &worker);
    assert!(matches!(row.state, ThreadState::Warm | ThreadState::Asleep) && !row.holds_work, "the premise: idle: {row:?}");

    w.ok(World::agent(&worker), Command::ItemRelease(ItemRelease { item: item.clone(), note: None }));
    let line = task_line(&w, &project, &item);
    assert!(line.contains(&format!("; unclaimed; last claimer `{worker}` (handed_back, {})", row.state.as_str())), "{line}");
    assert!(!line.contains(VERIFY), "{line}");
}

/// A worker closing its own item mid-turn: Hive's worker told it closed
/// hears of no last claimer (`finished`, still running) at all.
#[test]
fn a_closed_item_names_no_last_claimer() {
    let mut w = World::new();
    let (project, item) = launch(&mut w);
    let worker = w.thread(Some(&project), "Deployer");
    w.claim(&worker, &item, LEASE).unwrap();
    start(&mut w, &worker);
    drain(&mut w, &project);

    let closed = w.ok(
        World::agent(&worker),
        Command::ItemClose(ItemClose { retention_sources: Default::default(), item: item.clone(), proof: ProofOf::Manual { note: "deployed".into() }, version: None, epoch: None, result: None, tags: Vec::new() }),
    );
    let row = w.item(&item);
    assert!(row.state == ItemState::Closed && row.past_claims.last().is_some_and(|p| p.thread == worker && p.ended_how == ClaimEndReason::Finished), "the premise: {row:?}");
    let told = events_of(&closed.events, EventKind::HiveTold);
    assert!(told.iter().any(|e| e.detail["why"] == "Closed: Deploy the router"), "{told:?}");
    let line = task_line(&w, &project, &item);
    assert!(line.starts_with(&format!("Task: Deploy the router (`{item}`): closed; ")), "{line}");
    for word in ["last claimer", worker.as_str(), "finished", VERIFY] {
        assert!(!line.contains(word), "`{word}` for a closed item: {line}");
    }
}

// ----------------------------------------------- its lease lapsed (hub)

/// Its lease lapses while it waits for room to run: warned of.
#[test]
fn a_lapse_while_the_last_claimer_is_queued_warns() {
    let mut w = World::new();
    let project = w.project("Spring launch");
    let desk = w.role("Router desk", |role| role.scope = Scope::Project { project: project.clone() });
    let (project, item) = launch_for(&mut w, project, None);
    w.ok(w.member(), Command::RoleUpdate(serde_json::from_value(serde_json::json!({ "role": desk, "at_once": 1 })).unwrap()));
    let worker = w.thread_in(&project, &desk, "Deployer");
    w.claim(&worker, &item, SHORT).unwrap();
    let occupier = w.thread_in(&project, &desk, "Occupier");
    start(&mut w, &occupier);
    assert!(matches!(want_turn(&mut w, &worker), Output::Queued { .. }));
    assert_eq!(thread_row(&w, &worker).state, ThreadState::Queued, "the premise: waiting for room");
    drain(&mut w, &project);

    lapse(&mut w, &item, &worker);
    let line = task_line(&w, &project, &item);
    assert!(line.contains(&format!("; unclaimed; last claimer `{worker}` (timed_out) is still active (queued) {VERIFY}")), "{line}");
}

/// Its lease lapses while its harness holds background work: warned of.
#[test]
fn a_lapse_while_the_last_claimer_holds_background_work_warns() {
    let mut w = World::new();
    let (project, item) = launch(&mut w);
    let worker = w.thread(Some(&project), "Deployer");
    w.claim(&worker, &item, SHORT).unwrap();
    take_a_turn(&mut w, &worker);
    holds_work(&mut w, &worker, true);
    drain(&mut w, &project);

    lapse(&mut w, &item, &worker);
    let line = task_line(&w, &project, &item);
    assert!(line.contains(&format!("; unclaimed; last claimer `{worker}` (timed_out) is still active (holding background work) {VERIFY}")), "{line}");
}

/// Its lease lapses a minute after its background work ended (the #37121
/// class: the turn that work ends in has not started yet): warm, in a
/// fresh hand-off window, warned of. Past that window, only named.
#[test]
fn a_lapse_in_a_fresh_hand_off_window_warns_and_after_it_names_only() {
    for (ended_before_lapse, alarm) in [(MINUTE, true), (3 * MINUTE, false)] {
        let mut w = World::new();
        let (project, item) = launch(&mut w);
        let worker = w.thread(Some(&project), "Deployer");
        w.claim(&worker, &item, SHORT).unwrap();
        take_a_turn(&mut w, &worker);
        holds_work(&mut w, &worker, true);
        w.pass(SHORT - ended_before_lapse);
        holds_work(&mut w, &worker, false);
        let row = thread_row(&w, &worker);
        assert!(row.state == ThreadState::Warm && row.settle_after_at == Some(w.now), "the premise: warm, a fresh window: {row:?}");
        drain(&mut w, &project);

        w.pass(ended_before_lapse);
        let ticked = w.tick();
        assert!(!events_of(&ticked, EventKind::ItemLeaseLapsed).is_empty(), "{:?}", ticked.iter().map(|e| e.kind).collect::<Vec<_>>());
        let line = task_line(&w, &project, &item);
        if alarm {
            assert!(line.contains(&format!("; unclaimed; last claimer `{worker}` (timed_out) is in a fresh handoff window (warm) {VERIFY}")), "{line}");
        } else {
            assert!(line.contains(&format!("; unclaimed; last claimer `{worker}` (timed_out, warm)")) && !line.contains(VERIFY), "{line}");
        }
    }
}

/// `project` put behind a sealed wall, with a place of its own to run on
/// (and one for open work beside it).
fn seal(w: &mut World, project: &ProjectId) {
    let vault: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Vault".into(), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: project.clone(), compartment: Some(vault.clone()) }));
    let place = w.place("The vault machine", 16);
    w.ok(
        w.member(),
        Command::ReachSet(ReachSet {
            inherit: false,
            target: ReachTarget::Place { place },
            reach: Some(Reach { projects: ProjectReach::Compartments { compartments: vec![vault] }, ..Reach::nowhere() }),
            force: true,
        }),
    );
    w.place("The office machine", 16);
}

/// A last claimer moved behind a sealed wall since, running there when its
/// lease lapses: Hive's worker for the item hears it is unclaimed, and
/// nothing of that thread (its id, that it runs).
#[test]
fn a_last_claimer_behind_a_sealed_wall_is_never_named() {
    let mut w = World::new();
    // Held for any role, so a thread of a workspace role (one that may be
    // moved anywhere) may claim it.
    let role = w.role("Nightjar desk", |_| {});
    let project = w.project("Spring launch");
    let (project, item) = launch_for(&mut w, project, None);
    let client = w.project("Client A");
    w.hive(&client);
    seal(&mut w, &client);
    let far = w.thread_in(&project, &role, "Nightjar ledger");
    w.claim(&far, &item, LEASE).unwrap();
    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: far.clone(), project: Some(client.clone()) }));
    assert_eq!(thread_row(&w, &far).project.as_ref(), Some(&client), "the premise: moved behind the wall");
    start(&mut w, &far);
    drain(&mut w, &project);

    w.pass(LEASE);
    let ticked = w.tick();
    let lapsed = w.item(&item);
    assert!(lapsed.claim.is_none() && lapsed.past_claims.last().is_some_and(|p| p.thread == far && p.round == lapsed.round), "the premise: lapsed this round: {lapsed:?}");
    assert!(!events_of(&ticked, EventKind::ItemLeaseLapsed).is_empty(), "{:?}", ticked.iter().map(|e| e.kind).collect::<Vec<_>>());
    let line = task_line(&w, &project, &item);
    assert!(line.contains("; unclaimed"), "{line}");
    for word in [far.as_str(), "last claimer", "still active", "running", "Nightjar"] {
        assert!(!line.contains(word), "`{word}` across the wall: {line}");
    }
}

/// The iMessage line, with the owner's own conversation on it opened: his
/// assistant thread, outside every project.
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

/// The owner's assistant's conversation, held from work, last held the
/// item and its lease lapsed: never named to the project's Hive.
#[test]
fn the_owners_assistant_as_last_claimer_is_never_named() {
    let mut w = World::new();
    let project = w.project("Spring launch");
    let (project, item) = launch_for(&mut w, project, None);
    let owners = assistant(&mut w);
    w.claim(&owners, &item, SHORT).unwrap();
    drain(&mut w, &project);

    lapse(&mut w, &item, &owners);
    let line = task_line(&w, &project, &item);
    assert!(line.contains("; unclaimed"), "{line}");
    for word in [owners.as_str(), "last claimer"] {
        assert!(!line.contains(word), "`{word}` from the assistant's conversation: {line}");
    }
}
