//! While a project is paused or stopped, a worker makes no new kept work
//! through items: it files no item under a kept outcome (or one under it),
//! and moves none there (`item.file`, `item.move`). An item under a kept
//! outcome keeps the thread that claims it running through the pause or
//! stop (`derive::kept_thread`), so a worker's running turn could otherwise
//! file (or re-home) one, claim it, and start a helper on it that runs
//! through the pause. It is the sibling of `thread.link`'s and
//! `thread.create`'s guards (`thread_create_paused_outcomes`).
//!
//! Refused as not allowed, and nothing is filed or moved. A Hive whose
//! role only reads is held as a worker; so is a thread of another project.
//! Its project's writing Hive and the member still file and move there. An
//! item already kept is still claimed by a worker, and moved between kept
//! outcomes; an item under an outcome not kept is still filed (the pause
//! holds it); and an active project is as before.
//!
//! `itm_01M9RHEQV2WPBFJGBF0RF63B2K` (Review 1 `#10985` F1, Step 3 on
//! `itm_01M9NYDPA35B8515KJNYZHWQGA`).
//!
//! Run with `cargo test -p pill-record --test items item_paused_kept_outcomes::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use serde_json::json;

const FILE_REFUSED: &str = "a worker files no item under a kept outcome while its project is paused or stopped";
const MOVE_REFUSED: &str = "a worker moves no item under a kept outcome while its project is paused or stopped";

fn command(name: &str, args: serde_json::Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"))
}

fn items(w: &World) -> usize {
    w.store.all::<Item>().unwrap().len()
}

/// An item under `outcome`, claimed by the caller as it is filed if
/// `claimed`.
fn under(outcome: &OutcomeId, title: &str, claimed: bool) -> Command {
    let mut file = item_under(outcome, title);
    if claimed {
        file.claim = Some(NewClaim { thread: None, lease: HOUR });
    }
    Command::ItemFile(file)
}

fn move_to(item: &ItemId, outcome: &OutcomeId) -> Command {
    Command::ItemMove(ItemMove { item: item.clone(), outcome: Some(outcome.clone()), project: None, rank: None })
}

/// The world each test starts from: a project (`launch`) with its Hive, a
/// worker, an outcome kept through a pause, one under it, and one not kept;
/// an item under the kept outcome and one under the one not kept, both
/// filed by the member before any pause.
struct Scene {
    launch: ProjectId,
    hive: ThreadId,
    worker: ThreadId,
    kept: OutcomeId,
    under_kept: OutcomeId,
    unkept: OutcomeId,
    kept_item: ItemId,
    loose: ItemId,
}

fn scene(w: &mut World) -> Scene {
    let launch = w.project("Spring launch");
    let hive = w.hive(&launch);
    let worker = w.thread(Some(&launch), "Print quotes");
    let kept = w.outcome(&launch, "Keep the press going");
    let under_kept = w.part(&launch, Some(&kept), "Answer the press");
    let unkept = w.outcome(&launch, "The launch");
    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);
    let worker_row = w.store.find::<Thread>(worker.as_str()).unwrap().unwrap();
    assert_eq!(worker_row.role.as_ref(), Some(&workhorse), "the worker is its project's workhorse");
    let kept_item = w.file(w.member(), item_under(&kept, "Press kit")).0;
    let loose = w.file(w.member(), item_under(&unkept, "Posters")).0;
    Scene { launch, hive, worker, kept, under_kept, unkept, kept_item, loose }
}

fn keep(s: &Scene) -> Keep {
    Keep { outcomes: vec![s.kept.clone()], ..Keep::default() }
}

fn pause(w: &mut World, s: &Scene) {
    w.ok(w.member(), Command::ProjectPause(ProjectPause { project: s.launch.clone(), reason: "On hold".into(), keep: keep(s) }));
    assert_eq!(w.store.find::<Project>(s.launch.as_str()).unwrap().unwrap().state, ProjectState::Paused);
}

fn stop(w: &mut World, s: &Scene) {
    w.ok(w.member(), Command::ProjectStop(ProjectPause { project: s.launch.clone(), reason: "Stop".into(), keep: keep(s) }));
    assert_eq!(w.store.find::<Project>(s.launch.as_str()).unwrap().unwrap().state, ProjectState::Stopped);
}

/// A filing refused as not allowed, word for word, and nothing filed.
fn file_refused(w: &mut World, by: Actor, file: Command, what: &str) {
    let before = items(w);
    let refused = w.refused(by, file);
    assert!(matches!(&refused, Rejected::NotAllowed { reason } if reason == FILE_REFUSED), "{what}: {refused:?}");
    assert_eq!(items(w), before, "{what}: a refused item was filed");
}

/// A move refused as not allowed, word for word, and the item where it was.
fn move_refused(w: &mut World, by: Actor, item: &ItemId, to: &OutcomeId, what: &str) {
    let before = w.item(item);
    let refused = w.refused(by, move_to(item, to));
    assert!(matches!(&refused, Rejected::NotAllowed { reason } if reason == MOVE_REFUSED), "{what}: {refused:?}");
    let after = w.item(item);
    assert_eq!((after.project, after.outcome, after.rev), (before.project, before.outcome, before.rev), "{what}: a refused move moved it");
}

/// Filed, open, under the outcome named.
fn filed_under(w: &mut World, by: Actor, file: Command, outcome: &OutcomeId, what: &str) -> ItemId {
    let before = items(w);
    let applied = w.ok(by, file);
    let Output::Filed { item, how, .. } = applied.output else { panic!("{what}: not filed") };
    assert_eq!(how, FiledAs::New, "{what}");
    assert_eq!(items(w), before + 1, "{what}: one item is filed");
    let row = w.item(&item);
    assert_eq!(row.outcome.as_ref(), Some(outcome), "{what}: under the outcome named");
    assert_eq!(row.state, ItemState::Open, "{what}");
    item
}

fn moved_under(w: &mut World, by: Actor, item: &ItemId, to: &OutcomeId, what: &str) {
    w.ok(by, move_to(item, to));
    assert_eq!(w.item(item).outcome.as_ref(), Some(to), "{what}: moved");
}

/// Paused: the worker files no item under the kept outcome or one under it,
/// claimed as filed or not; nothing is filed. Under the outcome not kept,
/// and under none, it still files, and the pause holds what it filed there.
#[test]
fn a_worker_files_no_item_under_a_kept_outcome_while_paused() {
    let mut w = World::new();
    let s = scene(&mut w);
    pause(&mut w, &s);
    for (which, outcome) in [("kept", &s.kept), ("under a kept one", &s.under_kept)] {
        for claimed in [false, true] {
            let what = format!("paused, outcome {which}, claimed {claimed}");
            file_refused(&mut w, World::agent(&s.worker), under(outcome, "A follow-up", claimed), &what);
        }
    }
    let unkept = filed_under(&mut w, World::agent(&s.worker), under(&s.unkept, "A follow-up", false), &s.unkept, "paused, not kept");
    let held = w.claim(&s.worker, &unkept, 10 * MINUTE).unwrap_err();
    assert!(matches!(held, Rejected::ProjectHeld { .. }), "an item not kept is held by the pause: {held:?}");
    w.ok(World::agent(&s.worker), command("item.file", json!({ "project": s.launch, "title": "Unfiled" })));
}

/// Paused: the worker moves no item under the kept outcome or one under it,
/// and the item stays where it was. It still moves one to an outcome not
/// kept, and the item already kept between kept outcomes.
#[test]
fn a_worker_moves_no_item_under_a_kept_outcome_while_paused() {
    let mut w = World::new();
    let s = scene(&mut w);
    let other = w.outcome(&s.launch, "Signage");
    pause(&mut w, &s);
    for (which, outcome) in [("kept", &s.kept), ("under a kept one", &s.under_kept)] {
        move_refused(&mut w, World::agent(&s.worker), &s.loose, outcome, &format!("paused, to {which}"));
    }
    moved_under(&mut w, World::agent(&s.worker), &s.loose, &other, "paused, to one not kept");
    moved_under(&mut w, World::agent(&s.worker), &s.kept_item, &s.under_kept, "paused, kept item between kept outcomes");
}

/// Paused: an item already kept is still the worker's to claim, filed or
/// moved there before the pause.
#[test]
fn a_worker_still_claims_an_item_already_kept() {
    let mut w = World::new();
    let s = scene(&mut w);
    pause(&mut w, &s);
    w.claim(&s.worker, &s.kept_item, 10 * MINUTE).expect("an item already kept is claimed through the pause");
    assert_eq!(w.item(&s.kept_item).claim.map(|c| c.thread), Some(s.worker.clone()));
}

/// Paused or stopped: its project's writing Hive and the member file under
/// the kept outcome and move an item there.
#[test]
fn its_hive_and_the_member_still_file_and_move_under_a_kept_outcome() {
    for stopped in [false, true] {
        let mut w = World::new();
        let s = scene(&mut w);
        if stopped { stop(&mut w, &s) } else { pause(&mut w, &s) }
        let how = if stopped { "stopped" } else { "paused" };
        let member = w.member();
        filed_under(&mut w, World::agent(&s.hive), under(&s.kept, "Hive's", false), &s.kept, &format!("{how}, its Hive"));
        filed_under(&mut w, member.clone(), under(&s.under_kept, "Member's", false), &s.under_kept, &format!("{how}, the member"));
        moved_under(&mut w, World::agent(&s.hive), &s.loose, &s.kept, &format!("{how}, its Hive moves"));
        moved_under(&mut w, member, &s.loose, &s.under_kept, &format!("{how}, the member moves"));
    }
}

/// Stopped: the worker is refused alike, filing and moving.
#[test]
fn a_worker_files_and_moves_nothing_under_a_kept_outcome_while_stopped() {
    let mut w = World::new();
    let s = scene(&mut w);
    stop(&mut w, &s);
    for (which, outcome) in [("kept", &s.kept), ("under a kept one", &s.under_kept)] {
        for claimed in [false, true] {
            file_refused(&mut w, World::agent(&s.worker), under(outcome, "A follow-up", claimed), &format!("stopped, {which}, claimed {claimed}"));
        }
        move_refused(&mut w, World::agent(&s.worker), &s.loose, outcome, &format!("stopped, to {which}"));
    }
    filed_under(&mut w, World::agent(&s.worker), under(&s.unkept, "A follow-up", false), &s.unkept, "stopped, not kept");
}

/// A Hive whose role only reads is held as a worker: while its project is
/// paused it files and moves nothing under a kept outcome.
#[test]
fn a_hive_that_only_reads_files_and_moves_nothing_under_a_kept_outcome() {
    let mut w = World::new();
    let s = scene(&mut w);
    let hive_role = w.project_role(&s.launch, ProjectRole::Hive);
    w.ok(w.member(), Command::RoleUpdate(serde_json::from_value(json!({ "role": hive_role, "reads_only": true })).unwrap()));
    pause(&mut w, &s);
    file_refused(&mut w, World::agent(&s.hive), under(&s.kept, "Hive's", false), "paused, read-only Hive files");
    move_refused(&mut w, World::agent(&s.hive), &s.loose, &s.kept, "paused, read-only Hive moves");
}

/// A thread of another project, even its Hive, files nothing under the
/// held project's kept outcome, and moves none of its own items there,
/// though it does both while the project is active.
#[test]
fn another_projects_threads_file_and_move_nothing_under_a_kept_outcome() {
    let mut w = World::new();
    let s = scene(&mut w);
    let print = w.project("Print shop");
    let print_hive = w.hive(&print);
    let printer = w.thread(Some(&print), "Run the press");
    let shelf = w.outcome(&print, "Orders");
    let theirs = |w: &mut World| w.file(w.member(), item_under(&shelf, "An order")).0;

    // Active: as before.
    for (who, by) in [("worker", &printer), ("Hive", &print_hive)] {
        let what = format!("active, another project's {who}");
        filed_under(&mut w, World::agent(by), under(&s.kept, "From across", false), &s.kept, &what);
        let order = theirs(&mut w);
        moved_under(&mut w, World::agent(by), &order, &s.kept, &what);
    }

    pause(&mut w, &s);
    for (who, by) in [("worker", &printer), ("Hive", &print_hive)] {
        let what = format!("paused, another project's {who}");
        file_refused(&mut w, World::agent(by), under(&s.kept, "From across", false), &what);
        let order = theirs(&mut w);
        move_refused(&mut w, World::agent(by), &order, &s.under_kept, &what);
    }
}

/// Active: the worker files and moves under the kept outcome as before; and
/// again once the pause is lifted.
#[test]
fn a_worker_files_and_moves_under_any_outcome_while_active() {
    let mut w = World::new();
    let s = scene(&mut w);
    filed_under(&mut w, World::agent(&s.worker), under(&s.kept, "Before", true), &s.kept, "active");
    pause(&mut w, &s);
    file_refused(&mut w, World::agent(&s.worker), under(&s.kept, "During", false), "paused");
    move_refused(&mut w, World::agent(&s.worker), &s.loose, &s.kept, "paused");
    w.ok(w.member(), command("project.resume", json!({ "project": s.launch })));
    filed_under(&mut w, World::agent(&s.worker), under(&s.kept, "After", true), &s.kept, "resumed");
    moved_under(&mut w, World::agent(&s.worker), &s.loose, &s.kept, "resumed");
}

/// A playbook of one step, for `launch`.
fn one_step_playbook(w: &mut World, launch: &ProjectId) -> PlaybookId {
    made(&w.ok(
        w.member(),
        Command::PlaybookCreate(PlaybookCreate {
            id: None,
            scope: Scope::Project { project: launch.clone() },
            name: "A press reply".into(),
            guidance: String::new(),
            steps: vec![PlaybookStep {
                title: "Draft the reply".into(),
                role: None,
                closes_on: ClosesOn::Manual,
                gate: Vec::new(),
                loops: false,
                waits_on: None,
                max_runs: None,
                side_by_side: Vec::new(),
                auto_dispatch: true,
                wait_rules: Vec::new(),
            }],
        }),
    ))
}

fn playbook_file(playbook: &PlaybookId, outcome: &OutcomeId) -> Command {
    Command::PlaybookFile(PlaybookFile { playbook: playbook.clone(), outcome: outcome.clone(), title: String::new(), repeat: false })
}

/// Paused: starting a kept outcome from a playbook files its steps through
/// the same filing (`file_item`), so a Hive whose role only reads (which
/// `playbook.file` lets in as its project's Hive) is refused alike, and
/// nothing is filed nor the outcome marked started. The member still
/// starts it, its steps filed under the kept outcome.
#[test]
fn a_hive_that_only_reads_starts_no_kept_outcome_from_a_playbook_while_paused() {
    let mut w = World::new();
    let s = scene(&mut w);
    let book = one_step_playbook(&mut w, &s.launch);
    let hive_role = w.project_role(&s.launch, ProjectRole::Hive);
    w.ok(w.member(), Command::RoleUpdate(serde_json::from_value(json!({ "role": hive_role, "reads_only": true })).unwrap()));
    pause(&mut w, &s);
    file_refused(&mut w, World::agent(&s.hive), playbook_file(&book, &s.kept), "paused, read-only Hive, playbook.file");
    let outcome = w.store.find::<Outcome>(s.kept.as_str()).unwrap().unwrap();
    assert_eq!(outcome.playbook, None, "a refused start leaves the outcome unstarted");

    let before = items(&w);
    w.ok(w.member(), playbook_file(&book, &s.kept));
    assert_eq!(items(&w), before + 1, "the member starts it: its one step is filed");
}

/// Paused: an item the pause keeps by name (`keep.items`) under an outcome
/// not kept is moved within its project by the worker as before (it is
/// kept there already). Moved out to another project, it is no longer
/// kept; moved back into the held project by a thread there (with no
/// outcome, or one not kept), it would be kept again by name, newly: that
/// is refused, and it stays where it was.
#[test]
fn an_item_kept_by_name_moves_within_its_project_but_not_back_in() {
    let mut w = World::new();
    let s = scene(&mut w);
    let other = w.outcome(&s.launch, "Signage");
    let print = w.project("Print shop");
    let printer = w.thread(Some(&print), "Run the press");
    let keep = Keep { outcomes: vec![s.kept.clone()], items: vec![s.loose.clone()], ..Keep::default() };
    w.ok(w.member(), Command::ProjectPause(ProjectPause { project: s.launch.clone(), reason: "On hold".into(), keep }));

    // Within its project: kept there already, as before.
    moved_under(&mut w, World::agent(&s.worker), &s.loose, &other, "paused, kept by name, within its project");
    w.claim(&s.worker, &s.loose, 10 * MINUTE).expect("kept by name, it is claimed through the pause");
    w.ok(World::agent(&s.worker), Command::ItemRelease(ItemRelease { item: s.loose.clone(), note: None }));

    // Out to another project (not held): as before.
    w.ok(World::agent(&s.worker), command("item.move", json!({ "item": s.loose, "project": print })));
    assert_eq!(w.item(&s.loose).project.as_ref(), Some(&print), "moved out");

    // And back in, by a thread where it now is: refused, unfiled or under
    // an outcome not kept.
    for (what, args) in [
        ("unfiled", json!({ "item": s.loose, "project": s.launch })),
        ("under one not kept", json!({ "item": s.loose, "outcome": s.unkept })),
    ] {
        let before = w.item(&s.loose);
        let refused = w.refused(World::agent(&printer), command("item.move", args));
        assert!(matches!(&refused, Rejected::NotAllowed { reason } if reason == MOVE_REFUSED), "back in, {what}: {refused:?}");
        let after = w.item(&s.loose);
        assert_eq!((after.project, after.outcome, after.rev), (before.project, before.outcome, before.rev), "back in, {what}: it moved");
    }
    // The member still moves it back.
    w.ok(w.member(), command("item.move", json!({ "item": s.loose, "project": s.launch })));
    assert_eq!(w.item(&s.loose).project.as_ref(), Some(&s.launch), "the member moves it back");
}

/// Paused: a thread outside projects (Home) is not held, as the member is
/// not: it files under the kept outcome.
#[test]
fn a_thread_outside_projects_still_files_under_a_kept_outcome() {
    let mut w = World::new();
    let s = scene(&mut w);
    let home = w.thread(None, "Setting up");
    pause(&mut w, &s);
    filed_under(&mut w, World::agent(&home), under(&s.kept, "From Home", false), &s.kept, "paused, Home");
}
