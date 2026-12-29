//! A claim's thread at work is never taken for idle, a claim is never
//! handed on out from under it, a thread whose claim is taken while it
//! works hears of it at once, and a burst of closes wakes one Hive thread.
//!
//! 1. Liveness (`check_in_ops::thread_active_work`): beside a turn running
//!    or waiting for room and background work, a queued or running job of
//!    the thread's own (or one whose end wakes it), a helper at work under
//!    it or a wait on its helpers, and a wait on a peer keep a claim from
//!    the idle sweep, `item.batch`'s reclaim (`thread_busy`) and the
//!    digest's stalled claims. A job's end is activity on its claims. A
//!    helper idle with none of these keeps nothing at work, nor does a
//!    message queued alone.
//! 2. `item.hold`: the project's Hive never hands on another thread's
//!    claim while that thread is at work, nor one its check-in does not
//!    govern; an idle one it may. The member's word stands over any claim.
//!    Another thread's claim handed on fences that thread; a thread's own
//!    (or its helper's) hand-on fences nothing.
//! 3. Revocation (`hub::notify_claim_revoked`): a thread at work whose
//!    claim is taken (handed on, reclaimed, its lease lapsed, or taken over)
//!    is told at once to stop; an idle one is never woken for it, and one
//!    across a sealed wall from the item hears nothing of it.
//! 4. A close that opens (or folds into) a close-burst micro check-in wakes
//!    that one Hive thread alone, never an item worker beside it, and the
//!    close it fires for is always named.
//!
//! `itm_01MABMAX4KHPVWGZD73P0SDV31` (`waves/active #51274`).
//!
//! Run with `cargo test -p pill-record --test claims claim_liveness_and_revocation::`.

use crate::common;

use std::path::{Path, PathBuf};

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::{SqliteStore, MICRO_DIGEST_HEAD, MICRO_DIGEST_MOST_BYTES, TOLD};
use serde_json::{json, Value};

const REVOKED: &str = "Claim revoked: ";
const LAPSED: &str = "Lease lapsed: ";
const UNGOVERNED: &str = "held from another project or across a wall";

// ----------------------------------------------------------------- setup

fn command(name: &str, args: Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|e| panic!("{name}: {e}"))
}

/// A world kept in a file, so a test may write a row as the hub would.
fn file_world(tag: &str) -> (World, PathBuf) {
    let dir = std::env::temp_dir().join(format!("pill-claim-liveness-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    (World::with(SqliteStore::open(&path).unwrap()), path)
}

fn heavy_provider(w: &mut World) {
    w.ok(
        w.member(),
        Command::SandboxProviderAdd(SandboxProviderAdd {
            kind: SandboxKind::Integrated,
            plugin: "boat.dev".into(),
            name: None,
            credential: Some("boat-api-key".into()),
            fields: None,
            key: None,
            setup_url: None,
            tier: None,
            use_for_heavy_jobs: true,
            capabilities: None,
        }),
    );
}

/// A launch project: its Hive discussion, an outcome and its workhorse,
/// with the heavy-jobs sandbox.
fn launch(w: &mut World, name: &str) -> (ProjectId, ThreadId, OutcomeId, RoleId) {
    if w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().is_none_or(|ws| ws.sandbox_providers.is_empty()) {
        heavy_provider(w);
    }
    let project = w.project(name);
    let outcome = w.outcome(&project, "The work");
    let workhorse = w.project_role(&project, ProjectRole::Workhorse);
    let hive = w.hive(&project);
    (project, hive, outcome, workhorse)
}

/// An item under `outcome` held for `role`, never started by the hub.
fn task(w: &mut World, outcome: &OutcomeId, role: &RoleId, title: &str) -> ItemId {
    let mut file = item_under(outcome, title);
    file.holder = Some(Holder::Agent { role: Some(role.clone()) });
    file.auto_dispatch = Some(false);
    w.file(w.member(), file).0
}

fn claim_for(w: &mut World, by: &ThreadId, item: &ItemId, lease: Millis) {
    w.ok(World::agent(by), Command::ItemClaim(ItemClaim { item: item.clone(), thread: None, lease }));
}

/// A worker of `role` that claims `item` for fifty hours.
fn worker_claims(w: &mut World, project: &ProjectId, role: &RoleId, item: &ItemId) -> ThreadId {
    let worker = w.thread_in(project, role, "Worker");
    claim_for(w, &worker, item, 50 * HOUR);
    worker
}

fn thread_row(w: &World, id: &ThreadId) -> Thread {
    w.store.find::<Thread>(id.as_str()).unwrap().unwrap()
}

/// A job `thread`'s agent starts itself in a new sandbox: queued, live.
fn own_job(w: &mut World, thread: &ThreadId) -> JobId {
    let start = Command::JobStart(JobStart {
        secret_ask: None,
        secrets: Default::default(),
        id: None,
        thread: thread.clone(),
        command: "cargo test --locked".into(),
        place: None,
        sandbox: Some(JobSandbox::default()),
        notify_on_end: None,
        node: None,
        folder: None,
    });
    let job: JobId = made(&w.ok(World::agent(thread), start));
    assert!(!w.store.find::<Job>(job.as_str()).unwrap().unwrap().state.ended(), "the premise: the job is live");
    assert!(!thread_row(w, thread).holds_work, "the premise: a live job alone, no background work");
    job
}

fn end_job(w: &mut World, job: &JobId) -> Applied {
    w.hub(Command::HubJobState(JobStateSet {
        job: job.clone(),
        state: JobState::Done,
        exit_code: Some(0),
        reason: None,
        placement: None,
        output_bytes: 1,
        output_tail: None,
        sandbox_id: None,
        sandbox_destroyed: false,
    }))
    .unwrap()
}

fn holds_work(w: &mut World, thread: &ThreadId, on: bool) {
    w.hub(Command::HubThreadHoldsWork(ThreadHoldsWork { thread: thread.clone(), holds_work: on, drains: false, sandbox_provider: None, sandbox_workspace: None })).unwrap();
    assert_eq!(thread_row(w, thread).holds_work, on, "the premise");
}

/// A helper under `parent`, started by `parent` itself, idle.
fn helper_of(w: &mut World, parent: &ThreadId, project: &ProjectId) -> ThreadId {
    let mut create = new_thread(Some(project), "Look it up");
    create.parent = Some(ThreadParent { thread: parent.clone(), parent_as: ParentAs::Helper });
    made(&w.ok(World::agent(parent), Command::ThreadCreate(create)))
}

/// What the hub told `thread`, waiting in its queue.
fn told(w: &World, thread: &ThreadId) -> String {
    thread_row(w, thread).queued.iter().filter(|m| m.id.starts_with(TOLD) && matches!(m.by, Actor::Hub)).map(|m| m.text.clone()).collect::<Vec<_>>().join("\n")
}

fn revoked_told(w: &World, thread: &ThreadId) -> bool {
    told(w, thread).contains(REVOKED)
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

fn hold(item: &ItemId, holder: Holder, note: Option<&str>) -> Command {
    Command::ItemHold(ItemHold {
        retention_sources: Default::default(),
        clear_target: false,
        target: None,
        item: item.clone(),
        holder,
        note: note.map(str::to_owned),
        epoch: None,
        auto_dispatch: None,
        handoff: None,
        handoff_post: None,
    })
}

fn close_by(item: &ItemId) -> Command {
    Command::ItemClose(ItemClose {
        retention_sources: Default::default(),
        item: item.clone(),
        proof: ProofOf::Manual { note: "done".into() },
        version: None,
        epoch: None,
        result: None,
        tags: Vec::new(),
    })
}

fn reclaim(w: &mut World, by: Actor, project: &ProjectId, items: &[&ItemId]) -> Vec<BatchResult> {
    match w.ok(by, command("item.batch", json!({ "project": project, "action": "reclaim", "items": items }))).output {
        Output::Batched { results, .. } => results,
        other => panic!("a batch answered {other:?}"),
    }
}

fn result_of<'a>(results: &'a [BatchResult], item: &ItemId) -> &'a BatchResult {
    results.iter().find(|r| r.item == *item).unwrap_or_else(|| panic!("{item} not in {results:?}"))
}

fn stalled_named(w: &World, project: &ProjectId, item: &ItemId) -> bool {
    let (digest, _) = w.store.check_in_digest(project, w.now, None, Some(&pill_record::ReadGate::open())).unwrap();
    digest.stalled.iter().any(|s| s.item == *item)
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

/// A thread row's field written as the hub would keep it.
fn write_thread(path: &Path, thread: &ThreadId, field: &str, value: Value) {
    let raw = rusqlite::Connection::open(path).unwrap();
    let written = raw
        .execute(&format!("UPDATE r_thread SET body = json_set(body, '$.{field}', json(?1)) WHERE id = ?2"), [value.to_string(), thread.as_str().to_owned()])
        .unwrap();
    assert_eq!(written, 1);
}

fn clear_thread(path: &Path, thread: &ThreadId, field: &str) {
    let raw = rusqlite::Connection::open(path).unwrap();
    let written = raw.execute(&format!("UPDATE r_thread SET body = json_remove(body, '$.{field}') WHERE id = ?1"), [thread.as_str()]).unwrap();
    assert_eq!(written, 1);
}

// ------------------------------------------------------------ 1. liveness

/// A worker whose job runs is at work: never nudged or taken back by the
/// sweep, never reclaimed by a batch (`thread_busy`, saying the job), never
/// named a stalled claim. The job's end is activity on its claim.
#[test]
fn a_live_job_keeps_its_threads_claim_alive() {
    let mut w = World::new();
    let (project, hive, outcome, workhorse) = launch(&mut w, "Spring launch");
    let item = task(&mut w, &outcome, &workhorse, "Run the suite");
    let worker = worker_claims(&mut w, &project, &workhorse, &item);
    assert!(stalled_named(&w, &project, &item), "the premise: an idle claim is named");
    let job = own_job(&mut w, &worker);
    assert!(!stalled_named(&w, &project, &item), "a live job is moving");

    let results = reclaim(&mut w, World::agent(&hive), &project, &[&item]);
    let found = result_of(&results, &item);
    assert_eq!(found.code.as_deref(), Some("thread_busy"), "{found:?}");
    let said = found.error.clone().unwrap_or_default();
    assert!(said.contains(worker.as_str()) && said.contains("job"), "{said}");
    assert!(w.item(&item).claim.is_some_and(|c| c.thread == worker));

    // A day and more on: neither nudged nor taken back.
    w.pass(30 * HOUR);
    let ticked = w.tick();
    assert!(events_of(&ticked, EventKind::ItemClaimNudged).is_empty() && events_of(&ticked, EventKind::ItemClaimReclaimed).is_empty());
    assert!(w.item(&item).claim.is_some_and(|c| c.thread == worker && c.nudged_at.is_none()));

    // The job's end starts the idle clock afresh.
    end_job(&mut w, &job);
    let claim = w.item(&item).claim.unwrap();
    assert_eq!(claim.active_at, Some(w.now), "a job's end is activity on its claim: {claim:?}");
    assert!(stalled_named(&w, &project, &item), "idle again once the job ended");
    w.pass(MINUTE);
    assert!(events_of(&w.tick(), EventKind::ItemClaimReclaimed).is_empty(), "idle from the job's end, not from its claim");
}

/// A helper at work under a worker keeps the worker's claim alive; an
/// idle helper keeps nothing, so the claim is reclaimed as before.
#[test]
fn a_helper_at_work_keeps_its_parents_claim_and_an_idle_one_does_not() {
    let mut w = World::new();
    let (project, hive, outcome, workhorse) = launch(&mut w, "Spring launch");
    let item = task(&mut w, &outcome, &workhorse, "Gather the quotes");
    let worker = worker_claims(&mut w, &project, &workhorse, &item);
    let helper = helper_of(&mut w, &worker, &project);
    assert!(stalled_named(&w, &project, &item), "an idle helper keeps nothing at work");

    // A helper of the helper holding background work: two deep.
    let deeper = helper_of(&mut w, &helper, &project);
    holds_work(&mut w, &deeper, true);
    assert!(!stalled_named(&w, &project, &item), "a helper at work, however deep, is moving");
    let results = reclaim(&mut w, World::agent(&hive), &project, &[&item]);
    let found = result_of(&results, &item);
    assert_eq!(found.code.as_deref(), Some("thread_busy"), "{found:?}");
    assert!(found.error.as_deref().unwrap_or_default().contains("helper"), "{found:?}");

    // Its work done, the claim is idle and taken back.
    holds_work(&mut w, &deeper, false);
    let results = reclaim(&mut w, World::agent(&hive), &project, &[&item]);
    assert!(result_of(&results, &item).ok, "{results:?}");
    assert!(w.item(&item).fenced.as_ref().is_some_and(|f| f.thread == worker));
}

/// A wait on helpers or on a peer's answer is work under way; a queued
/// message alone is not (a nudge waits in an idle thread's queue).
#[test]
fn waiting_on_helpers_or_a_peer_is_at_work_and_a_queued_message_is_not() {
    let (mut w, path) = file_world("waits");
    let (project, hive, outcome, workhorse) = launch(&mut w, "Spring launch");
    let item = task(&mut w, &outcome, &workhorse, "Wait on others");
    let worker = worker_claims(&mut w, &project, &workhorse, &item);
    let helper = helper_of(&mut w, &worker, &project);

    write_thread(&path, &worker, "waits_on_helpers", json!([helper]));
    let results = reclaim(&mut w, World::agent(&hive), &project, &[&item]);
    assert_eq!(result_of(&results, &item).code.as_deref(), Some("thread_busy"), "{results:?}");
    assert!(!stalled_named(&w, &project, &item));
    clear_thread(&path, &worker, "waits_on_helpers");

    let peer = w.thread_in(&project, &workhorse, "Peer");
    write_thread(&path, &worker, "waiting_on", json!({ "question": "q1", "thread": peer, "until": w.now + 100 * DAY }));
    let results = reclaim(&mut w, World::agent(&hive), &project, &[&item]);
    let found = result_of(&results, &item);
    assert_eq!(found.code.as_deref(), Some("thread_busy"), "{found:?}");
    assert!(found.error.as_deref().unwrap_or_default().contains("peer"), "{found:?}");
    w.pass(30 * HOUR);
    assert!(events_of(&w.tick(), EventKind::ItemClaimReclaimed).is_empty(), "a peer wait is never idle");
    clear_thread(&path, &worker, "waiting_on");
    // The sweep runs at most once a minute.
    w.pass(MINUTE);
    let ticked = w.tick();
    assert_eq!(events_of(&ticked, EventKind::ItemClaimReclaimed).len(), 1, "idle again once it waits on nothing");

    // Nudged, the nudge waits in its queue untaken: still idle, taken back.
    w.ok(w.member(), command("project.set_check_in_policy", json!({ "project": project, "nudge_idle_mins": 30, "reclaim_idle_mins": 120 })));
    let item2 = task(&mut w, &outcome, &workhorse, "Nudged");
    let sleeper = worker_claims(&mut w, &project, &workhorse, &item2);
    w.pass(31 * MINUTE);
    assert_eq!(events_of(&w.tick(), EventKind::ItemClaimNudged).len(), 1);
    assert!(!thread_row(&w, &sleeper).queued.is_empty(), "the premise: the nudge waits in its queue");
    w.pass(2 * HOUR);
    assert_eq!(events_of(&w.tick(), EventKind::ItemClaimReclaimed).len(), 1, "a queued nudge alone is no work");
    assert!(w.item(&item2).claim.is_none());
}

// ------------------------------------------------------------ 2. item.hold

/// Hive's hand-on of a claim whose thread runs a job is refused, naming
/// that thread; the claim is kept.
#[test]
fn hive_never_hands_on_a_claim_whose_thread_is_at_work() {
    let mut w = World::new();
    let (project, hive, outcome, workhorse) = launch(&mut w, "Spring launch");
    let item = task(&mut w, &outcome, &workhorse, "Build it");
    let worker = worker_claims(&mut w, &project, &workhorse, &item);
    own_job(&mut w, &worker);
    let refused = w.refused(World::agent(&hive), hold(&item, Holder::Agent { role: Some(workhorse.clone()) }, Some("re-dispatch")));
    assert!(matches!(refused, Rejected::Conflict { .. }), "{refused:?}");
    let said = refused.to_string();
    assert!(said.contains(worker.as_str()) && said.contains("live claim"), "{said}");
    let kept = w.item(&item);
    assert!(kept.claim.as_ref().is_some_and(|c| c.thread == worker) && kept.fenced.is_none(), "{kept:?}");
    assert!(!revoked_told(&w, &worker));

    // Running a turn, too.
    let item2 = task(&mut w, &outcome, &workhorse, "Build that");
    let runner = worker_claims(&mut w, &project, &workhorse, &item2);
    let started = w.hub(Command::HubTurnWanted(TurnWanted { thread: runner.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap();
    assert_eq!(started.output, Output::Started);
    let refused = w.refused(World::agent(&hive), hold(&item2, Holder::Agent { role: None }, None));
    assert!(matches!(refused, Rejected::Conflict { .. }) && refused.to_string().contains(runner.as_str()), "{refused:?}");
}

/// Hive may hand on an idle thread's claim: cleared, the thread fenced off
/// (its late close refused), and never woken to be told.
#[test]
fn hive_hands_on_an_idle_claim_and_fences_its_thread() {
    let mut w = World::new();
    let (project, hive, outcome, workhorse) = launch(&mut w, "Spring launch");
    let item = task(&mut w, &outcome, &workhorse, "Idle task");
    let worker = worker_claims(&mut w, &project, &workhorse, &item);
    let epoch = w.item(&item).claim.unwrap().epoch;
    w.ok(World::agent(&hive), hold(&item, Holder::Agent { role: None }, Some("taking it back")));
    let held = w.item(&item);
    assert!(held.claim.is_none(), "{held:?}");
    let fenced = held.fenced.expect("fenced");
    assert_eq!((fenced.thread, fenced.epoch), (worker.clone(), epoch));
    assert!(fenced.why.contains("item_hold") && fenced.why.contains("taking it back"), "{}", fenced.why);
    assert!(!revoked_told(&w, &worker), "an idle thread is never woken for it");
    let late = w.refused(World::agent(&worker), close_by(&item));
    assert!(matches!(late, Rejected::Conflict { .. }), "{late:?}");
}

/// The member's hand-on stands over a thread at work: cleared, fenced, and
/// the thread told at once to stop.
#[test]
fn the_members_hand_on_stands_and_tells_the_thread_at_work() {
    let mut w = World::new();
    let (project, _, outcome, workhorse) = launch(&mut w, "Spring launch");
    let item = task(&mut w, &outcome, &workhorse, "Ship the build");
    let worker = worker_claims(&mut w, &project, &workhorse, &item);
    own_job(&mut w, &worker);
    w.ok(w.member(), hold(&item, Holder::Outside { who: "Reviewer".into() }, Some("I'll take it from here")));
    let held = w.item(&item);
    assert!(held.claim.is_none() && held.fenced.as_ref().is_some_and(|f| f.thread == worker), "{held:?}");
    let said = told(&w, &worker);
    assert!(said.contains(REVOKED) && said.contains(item.as_str()) && said.contains("Ship the build"), "{said}");
    assert!(said.contains("Stop your work on it") && said.contains("I'll take it from here"), "{said}");
}

/// A thread handing on its own claim (or its helper doing so) is never
/// fenced nor told.
#[test]
fn a_threads_own_hand_on_fences_nothing() {
    let mut w = World::new();
    let (project, _, outcome, workhorse) = launch(&mut w, "Spring launch");
    let item = task(&mut w, &outcome, &workhorse, "Mine");
    let worker = worker_claims(&mut w, &project, &workhorse, &item);
    own_job(&mut w, &worker);
    w.ok(World::agent(&worker), hold(&item, Holder::Outside { who: "Reviewer".into() }, None));
    let held = w.item(&item);
    assert!(held.claim.is_none() && held.fenced.is_none(), "{held:?}");
    assert!(!revoked_told(&w, &worker));

    let item2 = task(&mut w, &outcome, &workhorse, "Mine too");
    let lead = worker_claims(&mut w, &project, &workhorse, &item2);
    let helper = helper_of(&mut w, &lead, &project);
    own_job(&mut w, &lead);
    w.ok(World::agent(&helper), hold(&item2, Holder::Outside { who: "Reviewer".into() }, None));
    let held = w.item(&item2);
    assert!(held.claim.is_none() && held.fenced.is_none(), "{held:?}");
    assert!(!revoked_told(&w, &lead));
}

/// A claim the project's check-in does not govern (its thread another
/// project's) is never Hive's to hand on, whatever its thread does; the
/// member's hand-on goes.
#[test]
fn hive_never_hands_on_an_ungoverned_claim() {
    let mut w = World::new();
    let (a, _, a_work, a_role) = launch(&mut w, "Spring launch");
    let (_, hive_b, b_work, _) = launch(&mut w, "Autumn fair");
    let item = task(&mut w, &a_work, &a_role, "Far task");
    let worker = worker_claims(&mut w, &a, &a_role, &item);
    move_to(&mut w, &item, &b_work);
    let refused = w.refused(World::agent(&hive_b), hold(&item, Holder::Agent { role: None }, None));
    assert!(matches!(refused, Rejected::Conflict { .. }), "{refused:?}");
    let said = refused.to_string();
    assert!(said.contains(UNGOVERNED) && !said.contains(worker.as_str()), "{said}");
    assert!(w.item(&item).claim.is_some_and(|c| c.thread == worker));
    w.ok(w.member(), hold(&item, Holder::Agent { role: None }, None));
    assert!(w.item(&item).fenced.is_some_and(|f| f.thread == worker));
}

// ---------------------------------------------------------- 3. revocation

/// A lapsed lease is no claim taken: only a turn running now is steered,
/// told to claim it again if it is still at work on it or else stop (never
/// to cancel its work). A warm thread waiting on its own job, or an idle
/// one, is never woken for it, and a lapse fences neither.
#[test]
fn a_lapsed_lease_steers_only_a_running_turn() {
    let mut w = World::new();
    let (project, _, outcome, workhorse) = launch(&mut w, "Spring launch");
    let running = task(&mut w, &outcome, &workhorse, "Running");
    let busy = task(&mut w, &outcome, &workhorse, "Busy");
    let idle = task(&mut w, &outcome, &workhorse, "Idle");
    let runner = w.thread_in(&project, &workhorse, "Running worker");
    claim_for(&mut w, &runner, &running, 30 * MINUTE);
    let worker = w.thread_in(&project, &workhorse, "Busy worker");
    claim_for(&mut w, &worker, &busy, 30 * MINUTE);
    own_job(&mut w, &worker);
    let sleeper = w.thread_in(&project, &workhorse, "Idle worker");
    claim_for(&mut w, &sleeper, &idle, 30 * MINUTE);
    let started = w.hub(Command::HubTurnWanted(TurnWanted { thread: runner.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap();
    assert_eq!(started.output, Output::Started);
    w.pass(31 * MINUTE);
    let ticked = w.tick();
    assert_eq!(events_of(&ticked, EventKind::ItemLeaseLapsed).len(), 3);

    // The running turn: steered (or told, behind a told message) the lapse.
    let steered: Vec<String> = events_of(&ticked, EventKind::ThreadSteered)
        .into_iter()
        .filter(|e| e.row.id == runner.as_str())
        .map(|e| e.detail["text"].as_str().unwrap_or_default().to_owned())
        .collect();
    let said = format!("{}\n{}", steered.join("\n"), told(&w, &runner));
    assert!(said.contains(LAPSED) && said.contains(running.as_str()) && said.contains("claim it again"), "{said}");
    assert!(!said.contains(REVOKED) && !said.contains("was taken") && !said.contains("cancel"), "{said}");

    // Neither the warm thread waiting on its job nor the idle one is woken.
    assert!(thread_row(&w, &worker).queued.is_empty(), "{:?}", thread_row(&w, &worker).queued);
    assert!(thread_row(&w, &sleeper).queued.is_empty(), "{:?}", thread_row(&w, &sleeper).queued);
    assert!(events_of(&ticked, EventKind::ThreadSteered).iter().all(|e| e.row.id != worker.as_str() && e.row.id != sleeper.as_str()));
    for item in [&running, &busy, &idle] {
        assert!(w.item(item).fenced.is_none(), "a lapse fences nothing: {item}");
    }
}

/// Another thread taking over a lapsed lease tells the thread still at
/// work on it, which is fenced off.
#[test]
fn a_lapsed_claim_taken_over_tells_the_thread_at_work() {
    let mut w = World::new();
    let (project, _, outcome, workhorse) = launch(&mut w, "Spring launch");
    let item = task(&mut w, &outcome, &workhorse, "Contested");
    let first = w.thread_in(&project, &workhorse, "First");
    claim_for(&mut w, &first, &item, 30 * MINUTE);
    own_job(&mut w, &first);
    w.pass(31 * MINUTE);
    let second = w.thread_in(&project, &workhorse, "Second");
    claim_for(&mut w, &second, &item, HOUR);
    let it = w.item(&item);
    assert!(it.claim.is_some_and(|c| c.thread == second) && it.fenced.is_some_and(|f| f.thread == first));
    let said = told(&w, &first);
    assert!(said.contains(REVOKED) && said.contains(item.as_str()) && said.contains("another thread took the item"), "{said}");
}

/// A reclaim of a thread with a blocking ask open tells it, since the
/// ask's answer resumes it; an idle thread with nothing in flight is never
/// woken for it.
#[test]
fn a_reclaim_tells_a_thread_an_open_blocking_ask_resumes() {
    let mut w = World::new();
    let (project, hive, outcome, workhorse) = launch(&mut w, "Spring launch");
    let item = task(&mut w, &outcome, &workhorse, "Asked");
    let worker = worker_claims(&mut w, &project, &workhorse, &item);
    let ask = json!({
        "thread": worker,
        "title": "Ship the release notes?",
        "context": "The release notes for version 4 are written; publishing them puts them on the site before Friday's launch.",
        "parts": [{ "kind": "approve", "action": "Publish the notes", "does": "Puts them live.", "where": "The site", "undo": "Take them down." }],
        "blocking": true,
    });
    w.ok(World::agent(&worker), Command::AskRaise(serde_json::from_value(ask).expect("an ask")));
    let member = w.member();
    let results = reclaim(&mut w, member, &project, &[&item]);
    assert!(result_of(&results, &item).ok, "{results:?}");
    let said = told(&w, &worker);
    assert!(said.contains(REVOKED) && said.contains(item.as_str()), "{said}");

    // An idle thread with nothing in flight is never woken for it.
    let item2 = task(&mut w, &outcome, &workhorse, "Quiet");
    let sleeper = worker_claims(&mut w, &project, &workhorse, &item2);
    let results = reclaim(&mut w, World::agent(&hive), &project, &[&item2]);
    assert!(result_of(&results, &item2).ok, "{results:?}");
    assert!(!revoked_told(&w, &sleeper), "{}", told(&w, &sleeper));
}

/// A thread across a sealed wall from the item hears nothing of its
/// claim taken, however busy.
#[test]
fn a_thread_across_a_sealed_wall_is_never_told() {
    let mut w = World::new();
    let (a, _, a_work, a_role) = launch(&mut w, "Spring launch");
    let (s, _, s_work, _) = launch(&mut w, "Client A");
    seal(&mut w, &s);
    let item = task(&mut w, &a_work, &a_role, "Walled task");
    let worker = worker_claims(&mut w, &a, &a_role, &item);
    own_job(&mut w, &worker);
    move_to(&mut w, &item, &s_work);
    w.ok(w.member(), hold(&item, Holder::Agent { role: None }, None));
    assert!(w.item(&item).claim.is_none());
    let said = told(&w, &worker);
    assert!(!said.contains(REVOKED) && !said.contains(item.as_str()) && !said.contains("Walled task"), "{said}");
}

// ---------------------------------------------------------- 4. close burst

/// The project's hidden workers of `item`'s own scope.
fn item_workers(w: &World, item: &ItemId) -> Vec<ThreadId> {
    w.store
        .all::<Thread>()
        .unwrap()
        .into_iter()
        .filter(|t| matches!(t.origin.hub_scope(), Some(ReactionScope::Item { item: scoped }) if scoped == item))
        .map(|t| t.id)
        .collect()
}

/// Each worker of `item`'s own scope with what the hub told it: a close
/// that wakes one opens one or tells it a line.
fn item_wakes(w: &World, item: &ItemId) -> Vec<(ThreadId, String)> {
    item_workers(w, item).into_iter().map(|t| (t.clone(), told(w, &t))).collect()
}

/// The newest micro digest a thread was told, whole.
fn newest_micro_digest(w: &World, thread: &ThreadId) -> String {
    let text = told(w, thread);
    let at = text.rfind(MICRO_DIGEST_HEAD).unwrap_or_else(|| panic!("no micro digest in {text}"));
    let digest = &text[at..];
    let end = digest.find("\n- ").unwrap_or(digest.len());
    digest[..end].to_owned()
}

/// The third close in a burst wakes the one check-in its micro digest
/// opens: no worker of the closed item's own beside it.
#[test]
fn a_close_burst_wakes_one_hive_thread() {
    let mut w = World::new();
    let (project, _, outcome, workhorse) = launch(&mut w, "Spring launch");
    let closing: Vec<ItemId> = (0..3).map(|n| task(&mut w, &outcome, &workhorse, &format!("Step {n}"))).collect();
    drain(&mut w, &project);
    w.pass(HOUR);
    for (n, item) in closing.iter().enumerate() {
        let before = item_wakes(&w, item);
        let closed = w.close(item, "done");
        let micro = events_of(&closed.events, EventKind::ProjectMicroCheckIn);
        assert_eq!(micro.len(), usize::from(n == 2), "close {n}");
        if n == 2 {
            assert_eq!(micro[0].detail["trigger"], "close_burst");
            let thread: ThreadId = micro[0].detail["thread"].as_str().unwrap().parse().unwrap();
            assert!(newest_micro_digest(&w, &thread).contains(item.as_str()));
            assert_eq!(item_wakes(&w, item), before, "no item worker woken beside the micro check-in");
        }
        w.pass(MINUTE);
    }
}

/// When more closes wait than a line names, the newest are named, the one
/// the burst fires for among them.
#[test]
fn a_close_burst_always_names_the_close_it_fires_for() {
    let mut w = World::new();
    let (project, _, outcome, workhorse) = launch(&mut w, "Spring launch");
    let items: Vec<ItemId> = (0..11).map(|n| task(&mut w, &outcome, &workhorse, &format!("Step {n}"))).collect();
    drain(&mut w, &project);
    w.pass(HOUR);
    // The first burst fires on the third close; seven more within the
    // cool-down are counted, not fired.
    for item in &items[..10] {
        w.close(item, "done");
    }
    w.pass(pill_record::EVENT_COALESCE_MS);
    let last = &items[10];
    let before = item_wakes(&w, last);
    let closed = w.close(last, "done");
    let micro = events_of(&closed.events, EventKind::ProjectMicroCheckIn);
    assert_eq!(micro.len(), 1, "{:?}", closed.events.iter().map(|e| e.kind).collect::<Vec<_>>());
    let thread: ThreadId = micro[0].detail["thread"].as_str().unwrap().parse().unwrap();
    let digest = newest_micro_digest(&w, &thread);
    assert!(digest.contains(last.as_str()), "the close it fires for is named: {digest}");
    // The newest six of the eight counted (items 3..=10), newest first:
    // 10 down to 5, the close it fires for leading.
    let at: Vec<usize> = items[5..].iter().rev().map(|item| digest.find(item.as_str()).unwrap_or_else(|| panic!("{item} named: {digest}"))).collect();
    assert!(at.windows(2).all(|pair| pair[0] < pair[1]), "newest first: {digest}");
    for item in &items[3..5] {
        assert!(!digest.contains(item.as_str()), "{item} older, not named: {digest}");
    }
    assert!(digest.contains("+2 more"), "{digest}");
    assert_eq!(item_wakes(&w, last), before, "no item worker woken beside the micro check-in");
}

/// A burst whose digest is over its bytes gives up its oldest closes
/// first: the close it fires for, named first, is never cut.
#[test]
fn a_close_burst_over_its_bytes_keeps_the_close_it_fires_for() {
    let mut w = World::new();
    let (project, _, outcome, workhorse) = launch(&mut w, "Spring launch");
    let long = |n: usize| format!("{} {n}", "\u{1F680}".repeat(70));
    let items: Vec<ItemId> = (0..11).map(|n| task(&mut w, &outcome, &workhorse, &long(n))).collect();
    for n in 0..2 {
        let mut file = item_under(&outcome, &long(20 + n));
        file.holder = Some(Holder::Agent { role: Some(workhorse.clone()) });
        file.auto_dispatch = Some(false);
        file.waits_on = vec![waits_on_item(&items[10])];
        w.file(w.member(), file);
    }
    drain(&mut w, &project);
    w.pass(HOUR);
    // The first burst fires on the third close; seven more within the
    // cool-down are counted, not fired.
    for item in &items[..10] {
        w.close(item, "done");
    }
    w.pass(pill_record::EVENT_COALESCE_MS);
    let closed = w.close(&items[10], "done");
    let micro = events_of(&closed.events, EventKind::ProjectMicroCheckIn);
    assert_eq!(micro.len(), 1);
    let thread: ThreadId = micro[0].detail["thread"].as_str().unwrap().parse().unwrap();
    let digest = newest_micro_digest(&w, &thread);
    assert!(digest.len() <= MICRO_DIGEST_MOST_BYTES, "{}", digest.len());
    let line = digest.lines().find(|l| l.trim_start().starts_with("Closed:")).unwrap_or_else(|| panic!("a Closed line: {digest}"));
    // Eight counted, six at most named: cut further to fit.
    let named = items.iter().filter(|item| line.contains(item.as_str())).count();
    assert!(named < 6, "the premise: cut to fit its bytes: {line}");
    assert!(line.contains(items[10].as_str()), "the close it fires for is kept: {line}");
}

/// A wait on helpers with no end keeps a claim at work only while a helper
/// under it is: with none at work it blocks neither a reclaim, the idle
/// sweep, nor the fast reclaim of a dead claim.
#[test]
fn an_endless_helper_wait_is_work_only_while_a_helper_is() {
    let (mut w, path) = file_world("endless");
    let (project, hive, outcome, workhorse) = launch(&mut w, "Spring launch");
    let quiet = task(&mut w, &outcome, &workhorse, "Quiet helpers");
    let quiet_by = worker_claims(&mut w, &project, &workhorse, &quiet);
    helper_of(&mut w, &quiet_by, &project);
    write_thread(&path, &quiet_by, "helper_wait_indefinite", json!(true));
    let busy = task(&mut w, &outcome, &workhorse, "Busy helper");
    let busy_by = worker_claims(&mut w, &project, &workhorse, &busy);
    let helper = helper_of(&mut w, &busy_by, &project);
    write_thread(&path, &busy_by, "helper_wait_indefinite", json!(true));
    holds_work(&mut w, &helper, true);

    assert!(stalled_named(&w, &project, &quiet), "no helper at work: idle");
    assert!(!stalled_named(&w, &project, &busy), "a helper at work: moving");
    let results = reclaim(&mut w, World::agent(&hive), &project, &[&quiet, &busy]);
    assert!(result_of(&results, &quiet).ok, "{results:?}");
    assert_eq!(result_of(&results, &busy).code.as_deref(), Some("thread_busy"), "{results:?}");

    // A dead claim: its thread's last turn failed, waiting on helpers with
    // no end and none at work. Taken back on time.
    let dead = task(&mut w, &outcome, &workhorse, "Dead claim");
    let dead_by = worker_claims(&mut w, &project, &workhorse, &dead);
    helper_of(&mut w, &dead_by, &project);
    let started = w.hub(Command::HubTurnWanted(TurnWanted { thread: dead_by.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap();
    assert_eq!(started.output, Output::Started);
    let turn = thread_row(&w, &dead_by).turn;
    w.hub(Command::HubTurnEnd(TurnEnd { thread: dead_by.clone(), turn, how: HowEnded::Failed, reason: Some("provider down".into()) })).unwrap();
    assert!(!matches!(thread_row(&w, &dead_by).state, ThreadState::Running | ThreadState::Queued), "the premise: the turn ended");
    write_thread(&path, &dead_by, "helper_wait_indefinite", json!(true));
    w.pass(31 * MINUTE);
    let ticked = w.tick();
    let reclaimed: Vec<&Event> = events_of(&ticked, EventKind::ItemClaimReclaimed).into_iter().filter(|e| e.row.id == dead.as_str()).collect();
    assert_eq!(reclaimed.len(), 1, "{:?}", ticked.iter().map(|e| e.kind).collect::<Vec<_>>());
    assert!(w.item(&busy).claim.is_some_and(|c| c.thread == busy_by), "a helper at work keeps it");
}

/// A close that opens no micro check-in wakes Hive for the item as before.
#[test]
fn a_lone_close_still_tells_hive_of_its_item() {
    let mut w = World::new();
    let (project, _, outcome, workhorse) = launch(&mut w, "Spring launch");
    let item = task(&mut w, &outcome, &workhorse, "Alone");
    drain(&mut w, &project);
    w.pass(HOUR);
    let closed = w.close(&item, "done");
    assert!(events_of(&closed.events, EventKind::ProjectMicroCheckIn).is_empty());
    let woken = w.store.all::<Thread>().unwrap().into_iter().filter(|t| told(&w, &t.id).contains("Closed: Alone")).count();
    assert_eq!(woken, 1, "Hive hears of the close, once");
}
