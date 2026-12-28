//! Two items about one thing name each other as overlapping (`overlaps`).
//! Once a sealed wall stands between them (an item moved across it, a
//! project put in a sealed compartment or one sealed, a thread that owes
//! one moved behind it), the overlap is dropped on both sides, whatever
//! was decided about it and closed items too, so a reopened one brings
//! none back. Readers never rest on that alone: an overlap a record from
//! before keeps with an item the project's work does not see (across a
//! sealed wall, or owed by one of the assistant's conversations), or with
//! a claimed item it does not see, is never named in a ready item's row,
//! never makes it Hive's to decide, never refuses a batch dispatch and
//! never keeps the hub from starting it. Overlaps on one wall (open to
//! open, one sealed compartment) are kept and still hold work back.
//!
//! `itm_01M9TWSGR17K914D86B3A3HBYT` (`waves/active #13454`, `#12835 M6`).
//!
//! Sight need not run both ways: the owner's assistant's conversation sees
//! open work, while work never sees what his conversation owes. So an
//! overlap is written on an item only where its own place sees the other
//! (`item.file`): his item names the work item, never the other way, nor
//! is an `item.overlap` event put on the work item's row. A record whose
//! things were walled before keeps what it kept until a one-shot upgrade
//! pass (`overlaps_walled`) weighs every overlap as a rewall does. A ready
//! item the project's work does not see (a straddler's) is never listed
//! as ready either, nor told to the project's Hive by title and id when
//! its wait resolves, its claim is let go of or its wake comes due, nor
//! tried by the hub (so never refused by name). `itm_01M9VKJ97H2J5ZFVS9MBJNRXYY` (`#13819
//! P2-2, M3, M4`; Review 1 `#21700` P2-1). Nor is a straddler counted as
//! ready when a worker's slot frees or a role's limit is raised, nor named
//! when its lease lapses or its worker's turn fails (Review 2 `#22104` P1,
//! P2, m1).
//!
//! Run with `cargo test -p pill-record --test walls overlap_wall_isolation::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::{Said, SqliteStore, Transcripts, CHECK_IN, EVENT_COALESCE_MS};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

const LEASE: Millis = 6 * HOUR;
const KEY: &str = "tracker.example/issue/7";
const SENDBLUE: &str = "dev.pill.sendblue";
const OWNER_PHONE: &str = "+1 555 0100";

// ----------------------------------------------------------------- setup

fn command(name: &str, args: Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|e| panic!("{name}: {e}"))
}

/// The folder a store kept in a file lives in, removed once dropped: keep
/// it past the world that reads the store.
struct TempDb {
    dir: PathBuf,
    path: PathBuf,
}

impl TempDb {
    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempDb {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// A store kept in a file, so a test may write a row as an older record
/// keeps it, with the guard that removes its folder.
fn file_store(tag: &str) -> (SqliteStore, TempDb) {
    let dir = std::env::temp_dir().join(format!("pill-overlap-walls-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    (SqliteStore::open(&path).unwrap(), TempDb { dir, path })
}

/// Every overlap queues the new item behind the one it overlaps: a decided
/// overlap.
struct Queues;

impl pill_record::FileDecider for Queues {
    fn decide(&self, _new: &pill_record::Candidate<'_>, _existing: &Item, _thing: &Thing, _rules: &[Rule]) -> pill_record::Verdict {
        pill_record::Verdict { decision: Decision::Queue, rule: None, note: Some("one at a time".into()) }
    }
}

fn queues() -> World {
    World::with(SqliteStore::in_memory().unwrap().with_decider(Box::new(Queues)))
}

/// A project: its outcome, its workhorse and its Hive discussion.
#[derive(Clone)]
struct Side {
    project: ProjectId,
    outcome: OutcomeId,
    role: RoleId,
    hive: ThreadId,
}

fn side(w: &mut World, name: &str) -> Side {
    let project = w.project(name);
    let outcome = w.outcome(&project, "The work");
    let role = w.project_role(&project, ProjectRole::Workhorse);
    let hive = w.hive(&project);
    Side { project, outcome, role, hive }
}

fn compartment(w: &mut World, name: &str, sealed: bool) -> CompartmentId {
    made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: name.into(), sealed })))
}

fn put_in(w: &mut World, project: &ProjectId, compartment: &CompartmentId) {
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: project.clone(), compartment: Some(compartment.clone()) }));
}

/// `project` put behind a sealed compartment's wall of its own.
fn seal(w: &mut World, project: &ProjectId, name: &str) -> CompartmentId {
    let vault = compartment(w, name, true);
    put_in(w, project, &vault);
    vault
}

/// The ready item whose surfaces are read: held for `side`'s workhorse,
/// about [`KEY`]. For the hub (`hub`) it is the hub's to start and waits on
/// a blocker until [`hub_starts`] closes it; else it is Hive's to place.
struct Probe {
    item: ItemId,
    blocker: Option<ItemId>,
}

fn probe(w: &mut World, side: &Side, hub: bool) -> Probe {
    let blocker = hub.then(|| other(w, &side.outcome, "Clear the way first", None));
    let mut file = item_under(&side.outcome, "Fix the sign-in check");
    file.holder = Some(Holder::Agent { role: Some(side.role.clone()) });
    file.auto_dispatch = Some(hub);
    file.things = vec![about(KEY)];
    if let Some(blocker) = &blocker {
        file.waits_on = vec![waits_on_item(blocker)];
    }
    let (item, _) = w.file(w.member(), file);
    assert!(w.item(&item).claim.is_none(), "the premise: not started yet");
    Probe { item, blocker }
}

/// An item under `outcome` for any agent, never started by the hub, about
/// `key` when one is given.
fn other(w: &mut World, outcome: &OutcomeId, title: &str, key: Option<&str>) -> ItemId {
    let mut file = item_under(outcome, title);
    file.holder = Some(Holder::Agent { role: None });
    file.auto_dispatch = Some(false);
    file.things = key.map(|key| vec![about(key)]).unwrap_or_default();
    w.file(w.member(), file).0
}

/// An item `thread` owes, in its project if it has one, under no outcome,
/// about [`KEY`], filed by the member.
fn owed_by(w: &mut World, thread: &ThreadId, title: &str) -> ItemId {
    let mut file = item_under(&"out_01JD0000000000000000000000".parse().unwrap(), title);
    file.outcome = None;
    file.thread = Some(thread.clone());
    file.holder = Some(Holder::Agent { role: None });
    file.auto_dispatch = Some(false);
    file.things = vec![about(KEY)];
    let (item, _) = w.file(w.member(), file);
    assert_eq!(w.item(&item).thread.as_ref(), Some(thread), "the premise: owed by {thread}");
    item
}

fn move_to(w: &mut World, item: &ItemId, outcome: &OutcomeId) {
    w.ok(w.member(), command("item.move", json!({ "item": item, "outcome": outcome })));
    assert_eq!(w.item(item).outcome.as_ref(), Some(outcome), "moved");
}

fn move_thread(w: &mut World, thread: &ThreadId, project: &ProjectId) {
    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: thread.clone(), project: Some(project.clone()) }));
}

/// Whether `a` names `b` as overlapping.
fn names(w: &World, a: &ItemId, b: &ItemId) -> bool {
    w.item(a).overlaps.iter().any(|o| o.other == *b)
}

/// `a` and `b` name each other, as `decision` says.
fn named_both_ways(w: &World, a: &ItemId, b: &ItemId, decision: Decision, what: &str) {
    for (x, y) in [(a, b), (b, a)] {
        assert!(w.item(x).overlaps.iter().any(|o| o.other == *y && o.decision == decision), "{what}: {x} names {y} {decision:?}: {:?}", w.item(x).overlaps);
    }
}

/// Neither of `a` and `b` names the other.
fn apart(w: &World, a: &ItemId, b: &ItemId, what: &str) {
    assert!(!names(w, a, b), "{what}: {a} still names {b}: {:?}", w.item(a).overlaps);
    assert!(!names(w, b, a), "{what}: {b} still names {a}: {:?}", w.item(b).overlaps);
}

/// `item`'s overlaps written as a record from before keeps them, naming
/// each of `others` as `decision` says.
fn keep_overlaps(w: &World, path: &Path, item: &ItemId, others: &[(&ItemId, Decision)]) {
    let thing = w.store.all::<Thing>().unwrap().into_iter().next().expect("a thing").id;
    let overlaps: Vec<Overlap> = others
        .iter()
        .map(|(other, decision)| Overlap { other: (*other).clone(), thing: thing.clone(), decision: *decision, rule: None, note: Some("from before".into()), at: START })
        .collect();
    let raw = rusqlite::Connection::open(path).unwrap();
    let written = raw
        .execute("UPDATE r_item SET body = json_set(body, '$.overlaps', json(?1)) WHERE id = ?2", [serde_json::to_string(&overlaps).unwrap().as_str(), item.as_str()])
        .unwrap();
    assert_eq!(written, 1);
    drop(raw);
    assert_eq!(w.item(item).overlaps, overlaps, "the premise: kept as a record from before keeps them");
}

// --------------------------------------------------------------- surfaces

/// What the project's check-in says of a ready item.
struct Row {
    overlaps: Option<ItemId>,
    tag: &'static str,
    conflict: Option<String>,
}

/// What the project's check-in says of `probe`: its row, the words of its
/// line (then the whole digest), and every ready row as written. Read past
/// the startup grace of the items' own Hive workers (filing one opened or
/// told one, `hub::Placers::being_placed`), so what is ready is Hive's to place.
fn digest_of(w: &mut World, side: &Side, probe: &ItemId) -> (Row, String, String) {
    w.pass(EVENT_COALESCE_MS);
    let (digest, text) = w.store.check_in_digest(&side.project, w.now, None, Some(&pill_record::ReadGate::open())).unwrap();
    let row = digest
        .ready
        .iter()
        .find(|r| r.item == *probe)
        .map(|r| Row { overlaps: r.overlaps.clone(), tag: r.tag, conflict: r.conflict.clone() })
        .unwrap_or_else(|| panic!("{probe} not ready in {text}"));
    let line = text.lines().filter(|l| l.contains(probe.as_str())).collect::<Vec<_>>().join("\n");
    assert!(!line.is_empty(), "{probe} not in {text}");
    let ready = serde_json::to_string(&digest.ready).unwrap();
    (row, format!("{line}\n----\n{text}"), ready)
}

/// Every ready row of the project's check-in as written, past the item
/// workers' startup grace as [`digest_of`] reads it.
fn ready_rows(w: &mut World, side: &Side) -> String {
    w.pass(EVENT_COALESCE_MS);
    let (digest, _) = w.store.check_in_digest(&side.project, w.now, None, Some(&pill_record::ReadGate::open())).unwrap();
    serde_json::to_string(&digest.ready).unwrap()
}

/// Hive places `probe` by hand: what the batch answered for it.
fn dispatch(w: &mut World, side: &Side, probe: &ItemId) -> BatchResult {
    let results = match w.ok(World::agent(&side.hive), command("item.batch", json!({ "project": side.project, "action": "dispatch", "items": [probe], "role": side.role }))).output {
        Output::Batched { results, .. } => results,
        other => panic!("a batch answered {other:?}"),
    };
    results.into_iter().find(|r| r.item == *probe).unwrap_or_else(|| panic!("{probe} not answered"))
}

/// The blocker closed: whether the hub started `probe` itself.
fn hub_starts(w: &mut World, probe: &Probe) -> bool {
    let blocker = probe.blocker.as_ref().expect("a probe for the hub");
    w.close(blocker, "done");
    w.item(&probe.item).claim.is_some()
}

/// A world a builder made, its project, its probe and the items its
/// project does not see; its store's folder, if kept in a file, goes once
/// the world is dropped (fields drop in this order).
struct Built {
    w: World,
    side: Side,
    probe: Probe,
    hidden: Vec<ItemId>,
    _dir: Option<TempDb>,
}

fn built(w: World, side: Side, probe: Probe, hidden: Vec<ItemId>, dir: Option<TempDb>) -> Built {
    Built { w, side, probe, hidden, _dir: dir }
}

/// A world `build` made (Hive's probe when `false`, the hub's when
/// `true`): nothing says the probe overlaps any of the items its project
/// does not see, Hive's dispatch places it, and the hub starts it.
fn never_overlaps(build: impl Fn(bool) -> Built, what: &str) {
    let mut made = build(false);
    let (w, side, probe, hidden) = (&mut made.w, &made.side, &made.probe, &made.hidden);
    let (row, text, _) = digest_of(w, side, &probe.item);
    let ready = ready_rows(w, side);
    assert_eq!(row.overlaps, None, "{what}: the digest names an overlap: {text}");
    assert_ne!(row.tag, "overlap_undecided", "{what}: {text}");
    assert_eq!(row.conflict, None, "{what}: held back on what the project does not see: {text}");
    for id in hidden {
        let (with, claimed) = (format!("with `{id}`"), format!("claimed `{id}`"));
        assert!(!text.contains(&with) && !text.contains(&claimed), "{what}: the digest names {id}: {text}");
        assert!(!text.split("\n----\n").next().unwrap_or_default().contains(id.as_str()), "{what}: the probe's line names {id}: {text}");
        // Not named by any ready row, nor listed as ready itself, though
        // it is the project's, unclaimed and waits on nothing (a
        // straddler's).
        assert!(!ready.contains(id.as_str()), "{what}: a ready row names {id}: {ready}");
    }
    let found = dispatch(w, side, &probe.item);
    let said = serde_json::to_string(&found).unwrap();
    assert!(found.ok, "{what}: dispatch refused: {said}");
    for id in hidden {
        assert!(!said.contains(id.as_str()), "{what}: dispatch names {id}: {said}");
    }

    let mut made = build(true);
    assert!(hub_starts(&mut made.w, &made.probe), "{what}: the hub held the probe back on what the project does not see");
}

// ---------------------------- (1) an item moved open to sealed, undecided

fn moved_behind_a_wall(hub: bool) -> Built {
    let mut w = World::new();
    let open = side(&mut w, "Spring launch");
    let sealed = side(&mut w, "Client A");
    seal(&mut w, &sealed.project, "Vault");
    let probe = probe(&mut w, &open, hub);
    let theirs = other(&mut w, &open.outcome, "Look at the sign-in failure", Some(KEY));
    named_both_ways(&w, &probe.item, &theirs, Decision::Undecided, "the premise");
    move_to(&mut w, &theirs, &sealed.outcome);
    apart(&w, &probe.item, &theirs, "moved behind a sealed wall");
    built(w, open, probe, vec![theirs], None)
}

#[test]
fn an_item_moved_behind_a_sealed_wall_leaves_no_overlap() {
    never_overlaps(moved_behind_a_wall, "open to sealed");
}

// ------------------------------- (2) decided, every way across, and closed

#[test]
fn a_decided_overlap_is_dropped_across_a_wall_every_way() {
    // Open to sealed.
    let mut w = queues();
    let open = side(&mut w, "Spring launch");
    let sealed = side(&mut w, "Client A");
    seal(&mut w, &sealed.project, "Vault");
    let first = other(&mut w, &open.outcome, "Pack the kit", Some(KEY));
    let second = other(&mut w, &open.outcome, "Ship the kit", Some(KEY));
    named_both_ways(&w, &first, &second, Decision::Queue, "the premise");
    move_to(&mut w, &second, &sealed.outcome);
    apart(&w, &first, &second, "queued, open to sealed");

    // Sealed to open.
    let mut w = queues();
    let open = side(&mut w, "Spring launch");
    let sealed = side(&mut w, "Client A");
    seal(&mut w, &sealed.project, "Vault");
    let first = other(&mut w, &sealed.outcome, "Pack the kit", Some(KEY));
    let second = other(&mut w, &sealed.outcome, "Ship the kit", Some(KEY));
    named_both_ways(&w, &first, &second, Decision::Queue, "the premise");
    move_to(&mut w, &second, &open.outcome);
    apart(&w, &first, &second, "queued, sealed to open");

    // One sealed compartment to another.
    let mut w = queues();
    let one = side(&mut w, "Client A");
    let two = side(&mut w, "Client B");
    seal(&mut w, &one.project, "Vault A");
    seal(&mut w, &two.project, "Vault B");
    let first = other(&mut w, &one.outcome, "Pack the kit", Some(KEY));
    let second = other(&mut w, &one.outcome, "Ship the kit", Some(KEY));
    named_both_ways(&w, &first, &second, Decision::Queue, "the premise");
    move_to(&mut w, &second, &two.outcome);
    apart(&w, &first, &second, "queued, sealed to another sealed");

    // A closed item's overlap goes too, and a reopened one brings none
    // back.
    let mut w = queues();
    let open = side(&mut w, "Spring launch");
    let sealed = side(&mut w, "Client A");
    seal(&mut w, &sealed.project, "Vault");
    let first = other(&mut w, &open.outcome, "Pack the kit", Some(KEY));
    let second = other(&mut w, &open.outcome, "Ship the kit", Some(KEY));
    named_both_ways(&w, &first, &second, Decision::Queue, "the premise");
    w.close(&first, "packed");
    assert_eq!(w.item(&first).state, ItemState::Closed, "the premise: closed");
    move_to(&mut w, &second, &sealed.outcome);
    apart(&w, &first, &second, "queued, one closed");
    w.ok(w.member(), Command::ItemReopen(ItemNote { retention_sources: Default::default(), item: first.clone(), note: "again".into() }));
    assert!(w.item(&first).state.owed(), "the premise: reopened");
    apart(&w, &first, &second, "queued, the closed one reopened");
}

// --------------------------------------- (3) other ways a wall comes between

/// Two open projects' items overlap; then `wall` puts the first project
/// behind a sealed wall. The probe is the second project's.
fn walled_off(hub: bool, wall: &str) -> Built {
    let mut w = World::new();
    let first = side(&mut w, "Client A");
    let second = side(&mut w, "Spring launch");
    let vault = (wall == "update").then(|| {
        let vault = compartment(&mut w, "Vault", false);
        put_in(&mut w, &first.project, &vault);
        vault
    });
    let probe = probe(&mut w, &second, hub);
    let theirs = other(&mut w, &first.outcome, "Look at the sign-in failure", Some(KEY));
    named_both_ways(&w, &probe.item, &theirs, Decision::Undecided, "the premise: open to open");
    match vault {
        Some(vault) => {
            w.ok(w.member(), Command::CompartmentUpdate(CompartmentUpdate { compartment: vault, name: None, sealed: Some(true) }));
        }
        None => {
            seal(&mut w, &first.project, "Vault");
        }
    }
    apart(&w, &probe.item, &theirs, wall);
    built(w, second, probe, vec![theirs], None)
}

#[test]
fn a_project_put_behind_a_sealed_wall_leaves_no_overlap() {
    never_overlaps(|hub| walled_off(hub, "set_compartment"), "project.set_compartment");
}

#[test]
fn a_compartment_sealed_leaves_no_overlap() {
    never_overlaps(|hub| walled_off(hub, "update"), "compartment.update");
}

/// A Home thread owes an item overlapping the probe; then the member moves
/// the thread behind a sealed wall.
fn owing_thread_moved(hub: bool) -> Built {
    let mut w = World::new();
    let open = side(&mut w, "Spring launch");
    let sealed = side(&mut w, "Client A");
    seal(&mut w, &sealed.project, "Vault");
    let probe = probe(&mut w, &open, hub);
    let home = w.thread(None, "Home notes");
    let theirs = owed_by(&mut w, &home, "Look at the sign-in failure");
    assert_eq!(w.item(&theirs).project, None, "the premise: in no project");
    named_both_ways(&w, &probe.item, &theirs, Decision::Undecided, "the premise");
    move_thread(&mut w, &home, &sealed.project);
    apart(&w, &probe.item, &theirs, "its owing thread moved behind a sealed wall");
    built(w, open, probe, vec![theirs], None)
}

#[test]
fn a_thread_owing_an_item_moved_behind_a_sealed_wall_leaves_no_overlap() {
    never_overlaps(owing_thread_moved, "thread.move");
}

/// An item of the open project owed by its discussion stays in the
/// project while the discussion moves behind a sealed wall: it straddles
/// the wall, and its overlap with the project's own item goes on both
/// sides. Though the project's, unclaimed and ready, it is never listed as
/// ready: the project's work does not see it.
fn owed_in_project_thread_moved(hub: bool) -> Built {
    let mut w = World::new();
    let open = side(&mut w, "Spring launch");
    let sealed = side(&mut w, "Client A");
    seal(&mut w, &sealed.project, "Vault");
    let probe = probe(&mut w, &open, hub);
    let notes = w.discussion(&open.project, "Client brief");
    let theirs = owed_by(&mut w, &notes, "Look at the sign-in failure");
    assert_eq!(w.item(&theirs).project.as_ref(), Some(&open.project), "the premise: the open project's");
    named_both_ways(&w, &probe.item, &theirs, Decision::Undecided, "the premise");
    move_thread(&mut w, &notes, &sealed.project);
    assert_eq!(w.item(&theirs).project.as_ref(), Some(&open.project), "the item stays in the open project");
    apart(&w, &probe.item, &theirs, "its owing thread moved behind a sealed wall, the item left straddling");
    let row = w.item(&theirs);
    assert!(row.state == ItemState::Open && row.claim.is_none() && row.open_waits().next().is_none(), "the premise: ready but for sight");
    built(w, open, probe, vec![theirs], None)
}

#[test]
fn an_item_left_straddling_by_its_owing_thread_leaves_no_overlap() {
    never_overlaps(owed_in_project_thread_moved, "thread.move, straddler");
}

// ------------------------------- one side kept the overlap, the other not

/// A world kept in a file, with an open project and a sealed one.
fn one_sided(tag: &str) -> (World, TempDb, Side, Side) {
    let (store, dir) = file_store(tag);
    let mut w = World::with(store);
    let open = side(&mut w, "Spring launch");
    let sealed = side(&mut w, "Client A");
    seal(&mut w, &sealed.project, "Vault");
    (w, dir, open, sealed)
}

/// The item that moves names nothing; the one left names it: the move
/// still finds and drops the stale entry on the item left, every way an
/// item crosses a sealed wall.
#[test]
fn an_overlap_kept_on_the_other_side_alone_is_dropped_on_a_move() {
    // item.move: the moved item names nothing.
    let (mut w, dir, open, sealed) = one_sided("one-sided-item");
    let stays = other(&mut w, &open.outcome, "Fix the sign-in check", Some(KEY));
    let moves = other(&mut w, &open.outcome, "Look at the sign-in failure", Some(KEY));
    named_both_ways(&w, &stays, &moves, Decision::Undecided, "the premise");
    keep_overlaps(&w, dir.path(), &moves, &[]);
    move_to(&mut w, &moves, &sealed.outcome);
    apart(&w, &stays, &moves, "item.move, kept on the item left alone");
    drop(w);

    // thread.move: the item its thread owes names nothing.
    let (mut w, dir, open, sealed) = one_sided("one-sided-thread");
    let stays = other(&mut w, &open.outcome, "Fix the sign-in check", Some(KEY));
    let home = w.thread(None, "Home notes");
    let moves = owed_by(&mut w, &home, "Look at the sign-in failure");
    named_both_ways(&w, &stays, &moves, Decision::Undecided, "the premise");
    keep_overlaps(&w, dir.path(), &moves, &[]);
    move_thread(&mut w, &home, &sealed.project);
    apart(&w, &stays, &moves, "thread.move, kept on the item left alone");
    drop(w);

    // A project put behind a sealed wall: either side alone kept it.
    for keeper in ["left", "walled"] {
        let (store, dir) = file_store(&format!("one-sided-all-{keeper}"));
        let mut w = World::with(store);
        let walled = side(&mut w, "Client A");
        let left = side(&mut w, "Spring launch");
        let theirs = other(&mut w, &walled.outcome, "Fix the sign-in check", Some(KEY));
        let mine = other(&mut w, &left.outcome, "Look at the sign-in failure", Some(KEY));
        named_both_ways(&w, &theirs, &mine, Decision::Undecided, "the premise");
        let silent = if keeper == "left" { &theirs } else { &mine };
        keep_overlaps(&w, dir.path(), silent, &[]);
        seal(&mut w, &walled.project, "Vault");
        apart(&w, &theirs, &mine, &format!("project.set_compartment, kept on the {keeper} side alone"));
    }
}

// ------------------------------------ (4) an overlap a record from before kept

/// The probe and an item of a sealed project, each overlap kept as an older
/// record keeps it: `mine` on the probe, `theirs` on the sealed item.
fn kept_across(hub: bool, tag: &str, mine: bool, theirs: bool) -> Built {
    let (store, dir) = file_store(&format!("{tag}-{hub}"));
    let mut w = World::with(store);
    let open = side(&mut w, "Spring launch");
    let sealed = side(&mut w, "Client A");
    seal(&mut w, &sealed.project, "Vault");
    let probe = probe(&mut w, &open, hub);
    let far = other(&mut w, &sealed.outcome, "Look at the sign-in failure", Some(KEY));
    apart(&w, &probe.item, &far, "the premise: never met across the wall");
    if mine {
        keep_overlaps(&w, dir.path(), &probe.item, &[(&far, Decision::Undecided)]);
    }
    if theirs {
        keep_overlaps(&w, dir.path(), &far, &[(&probe.item, Decision::Undecided)]);
    }
    built(w, open, probe, vec![far], Some(dir))
}

#[test]
fn an_overlap_kept_from_before_across_a_wall_is_never_read() {
    never_overlaps(|hub| kept_across(hub, "both", true, true), "kept both ways");
    never_overlaps(|hub| kept_across(hub, "mine", true, false), "kept on the open side alone");
    never_overlaps(|hub| kept_across(hub, "theirs", false, true), "kept on the sealed side alone");
}

/// A hidden overlap kept first never hides a seen one after it.
#[test]
fn a_hidden_overlap_never_masks_a_seen_one() {
    for hub in [false, true] {
        let (store, dir) = file_store(&format!("mixed-{hub}"));
        let mut w = World::with(store);
        let open = side(&mut w, "Spring launch");
        let sealed = side(&mut w, "Client A");
        seal(&mut w, &sealed.project, "Vault");
        let probe = probe(&mut w, &open, hub);
        let far = other(&mut w, &sealed.outcome, "Look at the sign-in failure", Some(KEY));
        let near = other(&mut w, &open.outcome, "Reword the sign-in error", Some(KEY));
        named_both_ways(&w, &probe.item, &near, Decision::Undecided, "the premise");
        keep_overlaps(&w, dir.path(), &probe.item, &[(&far, Decision::Undecided), (&near, Decision::Undecided)]);
        if hub {
            assert!(!hub_starts(&mut w, &probe), "the hub started an item whose overlap Hive decides");
            continue;
        }
        let (row, text, ready) = digest_of(&mut w, &open, &probe.item);
        assert_eq!(row.overlaps.as_ref(), Some(&near), "{text}");
        assert_eq!(row.tag, "overlap_undecided", "{text}");
        assert!(!ready.contains(far.as_str()), "{ready}");
        let found = dispatch(&mut w, &open, &probe.item);
        assert!(!found.ok, "{found:?}");
        assert_eq!(found.code.as_deref(), Some("overlap_undecided"), "{found:?}");
        assert!(!serde_json::to_string(&found).unwrap().contains(far.as_str()), "{found:?}");
    }
}

// ------------------------- (5) a claimed item the project's work does not see

/// A claimed item of the project, owed by a discussion the member then
/// moved behind a sealed wall, kept naming the probe (and named by it) as
/// `decision` says, as a record from before keeps it.
fn claimed_unseen(hub: bool, decision: Decision) -> Built {
    let (store, dir) = file_store(&format!("claimed-{decision:?}-{hub}"));
    let mut w = World::with(store);
    let open = side(&mut w, "Spring launch");
    let sealed = side(&mut w, "Client A");
    seal(&mut w, &sealed.project, "Vault");
    let probe = probe(&mut w, &open, hub);
    let notes = w.discussion(&open.project, "Ledger notes");
    let mut file = item_under(&open.outcome, "Balance the ledger");
    file.outcome = None;
    file.thread = Some(notes.clone());
    file.holder = Some(Holder::Agent { role: None });
    file.auto_dispatch = Some(false);
    let (claimed, _) = w.file(w.member(), file);
    assert_eq!((w.item(&claimed).project.as_ref(), w.item(&claimed).thread.as_ref()), (Some(&open.project), Some(&notes)), "the premise: the project's, owed by the discussion");
    let worker = w.thread_in(&open.project, &open.role, "Ledger");
    w.ok(World::agent(&worker), Command::ItemClaim(ItemClaim { item: claimed.clone(), thread: None, lease: LEASE }));
    move_thread(&mut w, &notes, &sealed.project);
    assert_eq!(w.item(&claimed).claim.map(|c| c.thread), Some(worker), "the premise: still claimed");
    keep_overlaps(&w, dir.path(), &claimed, &[(&probe.item, decision)]);
    keep_overlaps(&w, dir.path(), &probe.item, &[(&claimed, decision)]);
    built(w, open, probe, vec![claimed], Some(dir))
}

#[test]
fn a_claimed_item_the_project_does_not_see_holds_nothing_back() {
    never_overlaps(|hub| claimed_unseen(hub, Decision::Queue), "claimed, queued");
    never_overlaps(|hub| claimed_unseen(hub, Decision::Undecided), "claimed, undecided");
}

// ------------------------------------------- (6) the assistant's own item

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

/// An item his assistant's conversation owes about [`KEY`], filed by the
/// member: its id and the events filing it put out.
fn his_item(w: &mut World, owner: &ThreadId) -> (ItemId, Vec<Event>) {
    let mut file = item_under(&"out_01JD0000000000000000000000".parse().unwrap(), "Look at the sign-in failure");
    file.outcome = None;
    file.thread = Some(owner.clone());
    file.holder = Some(Holder::Agent { role: None });
    file.auto_dispatch = Some(false);
    file.things = vec![about(KEY)];
    let applied = w.ok(w.member(), Command::ItemFile(file));
    let Output::Filed { item, .. } = applied.output else { panic!("filing gave {:?}", applied.output) };
    assert_eq!(w.item(&item).project, None, "the premise: in no project");
    (item, applied.events)
}

/// An item the owner's assistant owes overlaps the probe: on one wall, but
/// held from the project's work.
fn the_assistants(hub: bool) -> Built {
    let mut w = World::new();
    let open = side(&mut w, "Spring launch");
    let probe = probe(&mut w, &open, hub);
    let owner = assistant(&mut w);
    let untouched = w.item(&probe.item).rev;
    let (his, events) = his_item(&mut w, &owner);
    // Met live on filing: his conversation sees open work, so his item
    // names the probe. The probe's place (the project's work) does not see
    // his item: the probe is not written, names nothing, and no event on
    // its row names his item.
    assert!(w.item(&his).overlaps.iter().any(|o| o.other == probe.item && o.decision == Decision::Undecided), "his item names the probe: {:?}", w.item(&his).overlaps);
    assert!(!names(&w, &probe.item, &his), "the probe names his item: {:?}", w.item(&probe.item).overlaps);
    assert_eq!(w.item(&probe.item).rev, untouched, "the probe is not written again");
    let on_probe: Vec<_> = events.iter().filter(|e| e.row.id == probe.item.as_str()).collect();
    assert!(on_probe.is_empty(), "an event on the probe's row: {on_probe:?}");
    let told: Vec<_> = events_of(&events, EventKind::ItemOverlap);
    assert_eq!(told.len(), 1, "{told:?}");
    assert_eq!(told[0].row.id, his.as_str(), "the event is on his item's row");
    built(w, open, probe, vec![his], None)
}

#[test]
fn the_assistants_own_item_is_never_named_as_an_overlap() {
    never_overlaps(the_assistants, "the owner's assistant's item");
}

/// His item filed first, the probe after: the project's work does not see
/// his item, so the two are never met, either way.
#[test]
fn the_assistants_item_filed_first_is_never_met() {
    let mut w = World::new();
    let open = side(&mut w, "Spring launch");
    let owner = assistant(&mut w);
    let (his, _) = his_item(&mut w, &owner);
    let probe = probe(&mut w, &open, false);
    apart(&w, &probe.item, &his, "the probe filed after his item");
}

/// His item moved into the project (`item.move` leaves it owed by no
/// thread, so the project's work sees it now): the overlap stays
/// one-sided, never paired again. The probe is not held as undecided on
/// its account, and the hub starts it; his item, which names the probe,
/// is then held back by the probe's claim, by name.
#[test]
fn the_assistants_item_moved_into_the_project_stays_one_sided() {
    let mut w = World::new();
    let open = side(&mut w, "Spring launch");
    let probe = probe(&mut w, &open, true);
    let owner = assistant(&mut w);
    let (his, _) = his_item(&mut w, &owner);
    move_to(&mut w, &his, &open.outcome);
    assert_eq!(w.item(&his).thread, None, "the premise: owed by no thread once moved");
    assert!(names(&w, &his, &probe.item), "his item still names the probe: {:?}", w.item(&his).overlaps);
    assert!(!names(&w, &probe.item, &his), "paired again: {:?}", w.item(&probe.item).overlaps);
    assert!(hub_starts(&mut w, &probe), "the probe held back on his item's account");
    let (row, text, _) = digest_of(&mut w, &open, &his);
    assert_eq!(row.overlaps.as_ref(), Some(&probe.item), "{text}");
    let found = dispatch(&mut w, &open, &his);
    assert!(!found.ok, "his item placed beside the probe's claim: {found:?}");
}

// ------------------------------------- (6b) the one-shot upgrade pass

/// The workspace as a record whose things were walled by a build from
/// before the overlap pass: `things_walled` kept, `overlaps_walled` not.
fn unmark_overlaps(path: &Path) {
    let raw = rusqlite::Connection::open(path).unwrap();
    let body: String = raw.query_row("SELECT body FROM r_workspace WHERE id = ?", [WORKSPACE_KEY], |row| row.get(0)).unwrap();
    let mut value: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(value["things_walled"], true, "the premise: its things were walled");
    assert_eq!(value["overlaps_walled"], true, "a new workspace is through the pass");
    value.as_object_mut().unwrap().remove("overlaps_walled");
    raw.execute("UPDATE r_workspace SET body = ? WHERE id = ?", [value.to_string(), WORKSPACE_KEY.to_owned()]).unwrap();
}

fn overlaps_walled(w: &World) -> bool {
    w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().overlaps_walled
}

/// A record whose things were walled before keeps overlaps across a sealed
/// wall and on a work item naming his assistant's item, as a build from
/// before wrote them; no compartment changes, so no rewall runs. The hub's
/// next tick prunes them once, keeps those on one wall its place sees and
/// his item's own side, and marks the workspace; the next changes nothing.
#[test]
fn the_upgrade_pass_prunes_overlaps_a_record_from_before_kept() {
    let (store, dir) = file_store("upgrade-pass");
    let mut w = World::with(store);
    let open = side(&mut w, "Spring launch");
    let sealed = side(&mut w, "Client A");
    seal(&mut w, &sealed.project, "Vault");
    let probe = probe(&mut w, &open, false);
    let near = other(&mut w, &open.outcome, "Reword the sign-in error", Some(KEY));
    let far = other(&mut w, &sealed.outcome, "Look at the vault sign-in", Some(KEY));
    let owner = assistant(&mut w);
    let (his, _) = his_item(&mut w, &owner);
    named_both_ways(&w, &probe.item, &near, Decision::Undecided, "the premise: on one wall");
    // As a build from before kept them.
    keep_overlaps(&w, dir.path(), &probe.item, &[(&far, Decision::Undecided), (&near, Decision::Undecided), (&his, Decision::Undecided)]);
    keep_overlaps(&w, dir.path(), &far, &[(&probe.item, Decision::Queue)]);
    unmark_overlaps(dir.path());
    assert!(!overlaps_walled(&w), "the premise: the pass not yet run");

    w.tick();
    assert!(overlaps_walled(&w), "the mark is set");
    let others = |w: &World, id: &ItemId| {
        let mut named = w.item(id).overlaps.iter().map(|o| o.other.clone()).collect::<Vec<_>>();
        named.sort();
        named
    };
    assert_eq!(others(&w, &probe.item), vec![near.clone()], "the probe keeps the one on its wall it sees");
    assert!(others(&w, &far).is_empty(), "across the sealed wall, gone on that side too");
    assert_eq!(others(&w, &near), vec![probe.item.clone()], "on one wall, kept");
    let mut his_side = vec![probe.item.clone(), near.clone()];
    his_side.sort();
    assert_eq!(others(&w, &his), his_side, "his item keeps its own side");
    assert!(!names(&w, &near, &his), "no work item names his");

    // Once: the next tick writes none of them again.
    let revs = |w: &World| [&probe.item, &near, &far, &his].map(|id| w.item(id).rev);
    let before = revs(&w);
    w.tick();
    assert_eq!(revs(&w), before, "the pass ran again");
}

/// A record from before the pass whose things were not walled either: the
/// things pass prunes overlaps too, and marks both.
#[test]
fn the_things_pass_marks_overlaps_walled_too() {
    let (store, dir) = file_store("upgrade-things");
    let mut w = World::with(store);
    let open = side(&mut w, "Spring launch");
    let sealed = side(&mut w, "Client A");
    seal(&mut w, &sealed.project, "Vault");
    let probe = probe(&mut w, &open, false);
    let far = other(&mut w, &sealed.outcome, "Look at the vault sign-in", Some(KEY));
    keep_overlaps(&w, dir.path(), &probe.item, &[(&far, Decision::Undecided)]);
    unmark_overlaps(dir.path());
    let raw = rusqlite::Connection::open(dir.path()).unwrap();
    raw.execute("UPDATE r_workspace SET body = json_remove(body, '$.things_walled') WHERE id = ?", [WORKSPACE_KEY]).unwrap();
    drop(raw);
    w.tick();
    let workspace = w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap();
    assert!(workspace.things_walled && workspace.overlaps_walled, "both marks set");
    apart(&w, &probe.item, &far, "pruned by the things pass");
}

// ------------------------------------------------- (7) what still holds

/// Open to open, and within one sealed compartment, the overlap is kept
/// and still Hive's to decide.
#[test]
fn an_overlap_on_one_wall_is_kept_and_still_holds() {
    for hub in [false, true] {
        let mut w = World::new();
        let first = side(&mut w, "Spring launch");
        let second = side(&mut w, "Autumn fair");
        let probe = probe(&mut w, &first, hub);
        let theirs = other(&mut w, &first.outcome, "Look at the sign-in failure", Some(KEY));
        let untouched = w.item(&probe.item).rev;
        move_to(&mut w, &theirs, &second.outcome);
        named_both_ways(&w, &probe.item, &theirs, Decision::Undecided, "open to open");
        assert_eq!(w.item(&probe.item).rev, untouched, "open to open: the item left on its wall is not written again");
        if hub {
            assert!(!hub_starts(&mut w, &probe), "the hub started an item whose overlap Hive decides");
            continue;
        }
        let (row, text, _) = digest_of(&mut w, &first, &probe.item);
        assert_eq!(row.overlaps.as_ref(), Some(&theirs), "{text}");
        assert_eq!(row.tag, "overlap_undecided", "{text}");
        assert!(text.contains(&format!("with `{theirs}`")), "{text}");
        let found = dispatch(&mut w, &first, &probe.item);
        assert!(!found.ok, "{found:?}");
        assert_eq!(found.code.as_deref(), Some("overlap_undecided"), "{found:?}");
    }

    // One sealed compartment.
    let mut w = World::new();
    let one = side(&mut w, "Client A");
    let two = side(&mut w, "Client A, phase two");
    let vault = compartment(&mut w, "Vault", true);
    put_in(&mut w, &one.project, &vault);
    put_in(&mut w, &two.project, &vault);
    let probe = probe(&mut w, &one, false);
    let theirs = other(&mut w, &one.outcome, "Look at the sign-in failure", Some(KEY));
    let untouched = w.item(&probe.item).rev;
    move_to(&mut w, &theirs, &two.outcome);
    named_both_ways(&w, &probe.item, &theirs, Decision::Undecided, "one sealed compartment");
    assert_eq!(w.item(&probe.item).rev, untouched, "one sealed compartment: the item left on its wall is not written again");
    let (row, text, _) = digest_of(&mut w, &one, &probe.item);
    assert_eq!(row.overlaps.as_ref(), Some(&theirs), "{text}");
    assert_eq!(row.tag, "overlap_undecided", "{text}");
}

/// A decided overlap with a claimed item the project sees still holds the
/// probe back, by name.
#[test]
fn a_named_overlap_with_a_seen_claim_still_holds() {
    let mut w = queues();
    let open = side(&mut w, "Spring launch");
    let probe = probe(&mut w, &open, false);
    let theirs = other(&mut w, &open.outcome, "Look at the sign-in failure", Some(KEY));
    named_both_ways(&w, &probe.item, &theirs, Decision::Queue, "the premise");
    let worker = w.thread_in(&open.project, &open.role, "Sign-in");
    w.ok(World::agent(&worker), Command::ItemClaim(ItemClaim { item: theirs.clone(), thread: None, lease: LEASE }));
    let (row, text, _) = digest_of(&mut w, &open, &probe.item);
    assert_eq!(row.conflict.as_deref(), Some(format!("overlaps claimed `{theirs}`").as_str()), "{text}");
    let found = dispatch(&mut w, &open, &probe.item);
    assert!(!found.ok, "{found:?}");
    assert_eq!(found.code.as_deref(), Some("overlap_conflict"), "{found:?}");
}

// ------------------- (7) the hub never names a straddler to the project's Hive

const STRADDLER: &str = "Brief the client on the audit";

/// Whether any `hive.told` among `events` names `item`, by its id or its
/// title.
fn hive_told_of(events: &[Event], item: &ItemId) -> bool {
    events_of(events, EventKind::HiveTold).iter().any(|e| {
        let said = serde_json::to_string(e).unwrap();
        said.contains(item.as_str()) || said.contains(STRADDLER)
    })
}

/// The open project and an item of it its discussion owes (under no
/// outcome: one under an outcome is owed by no thread), held for any agent and never started by the hub unless `shape` says
/// otherwise (what `shape` makes is handed back); then, when `moved`, the
/// discussion moved behind a sealed wall, the item left straddling in the
/// open project. Unmoved, it is the control: the project's own work.
fn straddling<T>(moved: bool, shape: impl FnOnce(&mut World, &Side, &mut ItemFile) -> T) -> (World, Side, ItemId, T) {
    let mut w = World::new();
    let open = side(&mut w, "Spring launch");
    let sealed = side(&mut w, "Client A");
    seal(&mut w, &sealed.project, "Vault");
    let notes = w.discussion(&open.project, "Client brief");
    let mut file = item_under(&open.outcome, STRADDLER);
    file.outcome = None;
    file.thread = Some(notes.clone());
    file.holder = Some(Holder::Agent { role: None });
    file.auto_dispatch = Some(false);
    let made = shape(&mut w, &open, &mut file);
    let (item, _) = w.file(w.member(), file);
    assert_eq!(w.item(&item).project.as_ref(), Some(&open.project), "the premise: the open project's");
    assert_eq!(w.item(&item).thread.as_ref(), Some(&notes), "the premise: owed by its discussion");
    if moved {
        move_thread(&mut w, &notes, &sealed.project);
        assert_eq!(w.item(&item).project.as_ref(), Some(&open.project), "the premise: left in the open project");
    }
    (w, open, item, made)
}

/// A blocker under the open project's outcome the item waits on.
fn behind_a_blocker(w: &mut World, side: &Side, file: &mut ItemFile) -> ItemId {
    let blocker = other(w, &side.outcome, "Clear the way first", None);
    file.waits_on = vec![waits_on_item(&blocker)];
    blocker
}

/// Its last wait resolves after the move: Hive is never told it is ready
/// (`wait_resolved`). The control is.
#[test]
fn a_straddlers_wait_resolved_is_never_told_to_hive() {
    for moved in [false, true] {
        let (mut w, _, item, blocker) = straddling(moved, behind_a_blocker);
        let closed = w.close(&blocker, "done");
        assert!(w.item(&item).open_waits().next().is_none(), "the premise: its wait resolved");
        assert_eq!(hive_told_of(&closed.events, &item), !moved, "moved: {moved}: {:?}", events_of(&closed.events, EventKind::HiveTold));
    }
}

/// Held for the open project's workhorse, the hub's to start, its wait
/// resolving after the move: the hub never tries it (`auto_dispatch`), so
/// it is never refused, turned off nor named to Hive as one the hub could
/// not start, nor as ready. The control is started.
#[test]
fn a_straddler_held_for_a_role_is_never_tried_by_the_hub() {
    for moved in [false, true] {
        let (mut w, _, item, blocker) = straddling(moved, |w, side, file| {
            file.holder = Some(Holder::Agent { role: Some(side.role.clone()) });
            file.auto_dispatch = Some(true);
            behind_a_blocker(w, side, file)
        });
        let closed = w.close(&blocker, "done");
        let row = w.item(&item);
        if moved {
            assert!(row.claim.is_none(), "the hub started a straddler: {:?}", row.claim);
            assert!(row.auto_dispatch, "refused and turned off: the hub tried it");
            assert!(!hive_told_of(&closed.events, &item), "{:?}", events_of(&closed.events, EventKind::HiveTold));
        } else {
            assert!(row.claim.is_some(), "the control: the hub starts it");
        }
    }
}

/// Claimed by a worker of the open project before the move, let go of
/// after (by the member: the worker no longer sees it): Hive is never
/// woken to place it (`item_released`). The control is.
#[test]
fn a_straddler_let_go_of_is_never_told_to_hive() {
    for moved in [false, true] {
        let mut w = World::new();
        let open = side(&mut w, "Spring launch");
        let sealed = side(&mut w, "Client A");
        seal(&mut w, &sealed.project, "Vault");
        let notes = w.discussion(&open.project, "Client brief");
        let mut file = item_under(&open.outcome, STRADDLER);
        file.outcome = None;
        file.thread = Some(notes.clone());
        file.holder = Some(Holder::Agent { role: None });
        file.auto_dispatch = Some(false);
        let (item, _) = w.file(w.member(), file);
        assert_eq!(w.item(&item).thread.as_ref(), Some(&notes), "the premise: owed by its discussion");
        let worker = w.thread_in(&open.project, &open.role, "Audit");
        w.ok(World::agent(&worker), Command::ItemClaim(ItemClaim { item: item.clone(), thread: None, lease: LEASE }));
        if moved {
            move_thread(&mut w, &notes, &sealed.project);
            assert_eq!(w.item(&item).project.as_ref(), Some(&open.project), "the premise: left in the open project");
        }
        assert!(w.item(&item).claim.is_some(), "the premise: still claimed");
        let released = w.ok(w.member(), Command::ItemRelease(ItemRelease { item: item.clone(), note: Some("not mine".into()) }));
        assert!(w.item(&item).claim.is_none(), "the premise: let go of");
        assert_eq!(hive_told_of(&released.events, &item), !moved, "moved: {moved}: {:?}", events_of(&released.events, EventKind::HiveTold));
    }
}

/// Its wake comes due after the move: Hive is never told it woke
/// (`wake_fired`). The control is.
#[test]
fn a_straddlers_wake_is_never_told_to_hive() {
    for moved in [false, true] {
        let (mut w, _, item, ()) = straddling(moved, |_, _, _| ());
        let due = w.now + MINUTE;
        w.ok(w.member(), Command::WakeSet(WakeSet { id: None, target: WakeTarget::Item { item: item.clone() }, due_at: Some(due), event: None }));
        w.pass(2 * MINUTE);
        let events = w.tick();
        assert_eq!(hive_told_of(&events, &item), !moved, "moved: {moved}: {:?}", events_of(&events, EventKind::HiveTold));
    }
}

// --------------- (8) nor counted as ready, nor named, as work frees or fails

fn thread_row(w: &World, id: &ThreadId) -> Thread {
    w.store.find::<Thread>(id.as_str()).unwrap().unwrap()
}

/// The newest hidden check-in of a project that is not archived.
fn check_in_thread(w: &World, project: &ProjectId) -> Option<Thread> {
    let mut all: Vec<Thread> = w
        .store
        .all::<Thread>()
        .unwrap()
        .into_iter()
        .filter(|t| {
            t.project.as_ref() == Some(project)
                && matches!(&t.origin, ThreadOrigin::Hub { why, hidden: true, .. } if why == CHECK_IN)
                && t.state != ThreadState::Archived
        })
        .collect();
    all.sort_by_key(|t| t.created_rev);
    all.pop()
}

/// Every message waiting in the project's threads taken, as a turn would:
/// the check-in filing opened holds nothing back.
fn drain(w: &mut World, project: &ProjectId) {
    let threads: Vec<Thread> = w.store.all::<Thread>().unwrap().into_iter().filter(|t| t.project.as_ref() == Some(project)).collect();
    for thread in threads {
        for message in &thread.queued {
            w.ok(w.member(), Command::ThreadQueuedCancel(QueuedOne { thread: thread.id.clone(), message: message.id.clone() }));
        }
    }
}

fn set_at_once(role: &RoleId, at_once: Option<u32>) -> Command {
    Command::RoleUpdate(RoleUpdate {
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
        stuck_if_silent: None,
        clear: if at_once.is_none() { vec![RoleField::AtOnce] } else { Vec::new() },
        auto_dispatch: None,
        reads_only: None,
        target: None,
        context_window: None,
        auto_compact_cold_over: None,
        auto_rotate_over: None,
        prompt_cache_ttl: None,
        speed: None,
        source: None,
    })
}

/// A thread's turn runs: what waits in it is handed over, as the hub hands
/// it to the node.
fn run(w: &mut World, thread: &ThreadId) {
    let wanted = Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: false, move_up_only_if_queued: false });
    let started = w.hub(wanted).unwrap();
    assert_eq!(started.output, Output::Started, "{:?}", started.output);
    for message in thread_row(w, thread).queued {
        w.hub(Command::HubQueuedSent(QueuedOne { thread: thread.clone(), message: message.id })).unwrap();
    }
}

/// Ends the turn a thread runs.
fn end(w: &mut World, thread: &ThreadId, how: HowEnded) -> Applied {
    let turn = thread_row(w, thread).turn;
    w.hub(Command::HubTurnEnd(TurnEnd { thread: thread.clone(), turn, how, reason: (how != HowEnded::Completed).then(|| "it went wrong".to_owned()) }))
        .unwrap()
}

/// What Hive was told in check-ins opened (or woken) by this change.
fn opened(events: &[Event]) -> Vec<&Event> {
    events_of(events, EventKind::HiveTold).into_iter().filter(|e| e.detail["check_in"] == true).collect()
}

/// Whether any `hive.told` among `events` says why with `prefix`.
fn told_why(events: &[Event], prefix: &str) -> bool {
    events_of(events, EventKind::HiveTold).iter().any(|e| e.detail["why"].as_str().is_some_and(|why| why.starts_with(prefix)))
}

/// The open project's workhorse ends a turn twice, past the cooldown each
/// time: a straddler held for any agent is never counted as ready, so no
/// check-in opens and Hive is told of no room (`slot_freed`). The control
/// opens one, and none once that check-in completes leaving it ready.
#[test]
fn a_freed_slot_never_wakes_hive_for_a_straddler() {
    for moved in [false, true] {
        let (mut w, open, item, ()) = straddling(moved, |_, _, _| ());
        w.ok(w.member(), set_at_once(&open.role, Some(4)));
        let worker = w.thread_in(&open.project, &open.role, "Worker");
        drain(&mut w, &open.project);

        w.pass(EVENT_COALESCE_MS);
        run(&mut w, &worker);
        let ended = end(&mut w, &worker, HowEnded::Completed);
        let room = told_why(&ended.events, "Room in");
        assert_eq!(room, !moved, "moved: {moved}: {:?}", events_of(&ended.events, EventKind::HiveTold));
        assert_eq!(opened(&ended.events).len(), usize::from(!moved), "moved: {moved}: {:?}", events_of(&ended.events, EventKind::HiveTold));
        if moved {
            assert!(!hive_told_of(&ended.events, &item), "{:?}", events_of(&ended.events, EventKind::HiveTold));
        } else {
            let check_in = check_in_thread(&w, &open.project).expect("the control: a check-in").id;
            run(&mut w, &check_in);
            end(&mut w, &check_in, HowEnded::Completed);
        }

        w.pass(EVENT_COALESCE_MS);
        run(&mut w, &worker);
        let again = end(&mut w, &worker, HowEnded::Completed);
        assert!(opened(&again.events).is_empty(), "moved: {moved}: {:?}", again.events);
        assert!(!told_why(&again.events, "Room in"), "moved: {moved}: {:?}", events_of(&again.events, EventKind::HiveTold));
    }
}

/// Held for the open project's workhorse, its limit raised: a straddler is
/// never counted as ready for the new room, so Hive is not told of it
/// (`room_in_role`). The control is.
#[test]
fn more_room_in_a_role_never_wakes_hive_for_a_straddler() {
    for moved in [false, true] {
        let (mut w, open, item, ()) = straddling(moved, |_, side, file| {
            file.holder = Some(Holder::Agent { role: Some(side.role.clone()) });
        });
        w.ok(w.member(), set_at_once(&open.role, Some(1)));
        drain(&mut w, &open.project);
        w.pass(EVENT_COALESCE_MS);
        let raised = w.ok(w.member(), set_at_once(&open.role, Some(3)));
        assert_eq!(told_why(&raised.events, "More room in"), !moved, "moved: {moved}: {:?}", events_of(&raised.events, EventKind::HiveTold));
        if moved {
            assert!(!hive_told_of(&raised.events, &item), "{:?}", events_of(&raised.events, EventKind::HiveTold));
            assert!(w.item(&item).claim.is_none(), "the hub never starts a straddler");
        }
    }
}

/// Started by the hub for the open project's workhorse before the move,
/// its lease lapsing after: the claim ends and the hub turns
/// `auto_dispatch` off, yet Hive is never told of it by name
/// (`lapse_leases`). The control is.
#[test]
fn a_straddlers_lapsed_lease_is_never_told_to_hive() {
    for moved in [false, true] {
        let (mut w, _, item, ()) = straddling(moved, |_, side, file| {
            file.holder = Some(Holder::Agent { role: Some(side.role.clone()) });
            file.auto_dispatch = Some(true);
        });
        let claim = w.item(&item).claim.expect("the premise: the hub started it before the move");
        assert!(w.item(&item).auto_dispatch, "the premise: the hub's to start");
        w.pass(claim.lease_until - w.now + MINUTE);
        let events = w.tick();
        let row = w.item(&item);
        assert!(row.claim.is_none(), "moved: {moved}: its claim lapsed");
        assert!(events.iter().any(|e| e.kind == EventKind::ItemLeaseLapsed && e.row.id == item.as_str()), "moved: {moved}");
        assert!(!row.auto_dispatch, "moved: {moved}: the hub never starts it again on its own");
        assert!(events.iter().any(|e| e.kind == EventKind::ItemAutoDispatchOff && e.row.id == item.as_str()), "moved: {moved}");
        assert_eq!(hive_told_of(&events, &item), !moved, "moved: {moved}: {:?}", events_of(&events, EventKind::HiveTold));
    }
}

/// Claimed by a worker of the open project before the move, the worker's
/// turn failing after: Hive is never told of it by name
/// (`tell_failed_worker`), and told nothing for a worker holding only it.
/// The control is.
#[test]
fn a_straddler_held_by_a_failed_worker_is_never_told_to_hive() {
    for moved in [false, true] {
        let mut w = World::new();
        let open = side(&mut w, "Spring launch");
        let sealed = side(&mut w, "Client A");
        seal(&mut w, &sealed.project, "Vault");
        let notes = w.discussion(&open.project, "Client brief");
        let mut file = item_under(&open.outcome, STRADDLER);
        file.outcome = None;
        file.thread = Some(notes.clone());
        file.holder = Some(Holder::Agent { role: None });
        file.auto_dispatch = Some(false);
        let (item, _) = w.file(w.member(), file);
        let worker = w.thread_in(&open.project, &open.role, "Audit");
        w.ok(World::agent(&worker), Command::ItemClaim(ItemClaim { item: item.clone(), thread: None, lease: LEASE }));
        if moved {
            move_thread(&mut w, &notes, &sealed.project);
            assert_eq!(w.item(&item).project.as_ref(), Some(&open.project), "the premise: left in the open project");
        }
        assert_eq!(w.item(&item).claim.map(|c| c.thread), Some(worker.clone()), "the premise: still the worker's");
        drain(&mut w, &open.project);
        run(&mut w, &worker);
        let failed = end(&mut w, &worker, HowEnded::Failed);
        assert_eq!(hive_told_of(&failed.events, &item), !moved, "moved: {moved}: {:?}", events_of(&failed.events, EventKind::HiveTold));
        assert_eq!(
            told_why(&failed.events, "A worker failed holding"),
            !moved,
            "moved: {moved}: {:?}",
            events_of(&failed.events, EventKind::HiveTold)
        );
    }
}

// ------------------- (9) a merge both sides see, and stuck work told only where seen

/// What `item.file`'s merge would write on `work`: its row (rev, sources,
/// overlaps and links) as it is now.
fn as_it_was(w: &World, work: &ItemId) -> (Item, Vec<ItemThing>) {
    let links = w.store.all::<ItemThing>().unwrap().into_iter().filter(|l| &l.item == work).collect();
    (w.item(work), links)
}

/// A filing the decider would merge into `work` (same title, same thing)
/// read as a yield: dropped against it, naming it on its own side alone,
/// while `work` is untouched, joined, overlapped and told of by nothing.
fn yielded_untouched(w: &World, applied: &Applied, work: &ItemId, before: &(Item, Vec<ItemThing>), what: &str) {
    let Output::Filed { item, how, existing, undecided } = &applied.output else { panic!("{what}: filing gave {:?}", applied.output) };
    assert_ne!(item, work, "{what}: merged into the work item");
    assert_eq!((*how, existing.as_ref(), undecided.is_empty()), (FiledAs::Yielded, Some(work), true), "{what}");
    let row = w.item(item);
    assert_eq!(row.state, ItemState::Dropped, "{what}: the filing stands open beside the work item");
    assert!(row.overlaps.iter().any(|o| &o.other == work && o.decision == Decision::Yield), "{what}: its own side names the work item: {:?}", row.overlaps);
    assert_eq!(&as_it_was(w, work), before, "{what}: the work item was written");
    let on_work: Vec<_> = applied.events.iter().filter(|e| e.row.id == work.as_str()).collect();
    assert!(on_work.is_empty(), "{what}: an event on the work item's row: {on_work:?}");
    assert!(events_of(&applied.events, EventKind::ItemJoined).is_empty(), "{what}: {:?}", applied.events);
    assert!(events_of(&applied.events, EventKind::HiveTold).is_empty(), "{what}: Hive told: {:?}", events_of(&applied.events, EventKind::HiveTold));
}

/// A report about [`KEY`] titled as the work item, under no outcome.
fn same_report(thread: Option<&ThreadId>, project: Option<&ProjectId>, source: Option<SourceOf>) -> ItemFile {
    let mut file = item_under(&"out_01JD0000000000000000000000".parse().unwrap(), "Fix the sign-in check");
    file.outcome = None;
    file.thread = thread.cloned();
    file.project = project.cloned();
    file.holder = Some(Holder::Agent { role: None });
    file.auto_dispatch = Some(false);
    file.things = vec![about(KEY)];
    file.source = source;
    file
}

/// `#21700` P2-2: a merge is taken only where every side of the existing
/// item's place sees both where the filing is and what reports it. The
/// owner's assistant's own filing (owed by his conversation, which work
/// does not see), and a filing into the project reported by his
/// conversation, by a thread behind a sealed wall or by a thread that is
/// gone, each read as a yield: the work item is left as it was. A report
/// from the project's own worker (the control) still merges.
#[test]
fn a_merge_the_work_item_does_not_see_both_ways_reads_as_a_yield() {
    let mut w = World::new();
    let open = side(&mut w, "Spring launch");
    let sealed = side(&mut w, "Client A");
    seal(&mut w, &sealed.project, "Vault");
    let owner = assistant(&mut w);
    let behind = w.thread(Some(&sealed.project), "Client audit");
    let gone: ThreadId = "thr_01JD00000000000000000000ZZ".parse().unwrap();
    let work = probe(&mut w, &open, false).item;
    let before = as_it_was(&w, &work);

    let applied = w.ok(World::agent(&owner), Command::ItemFile(same_report(Some(&owner), None, None)));
    yielded_untouched(&w, &applied, &work, &before, "his conversation's own filing");
    for (what, from) in [
        ("reported by his conversation", owner.clone()),
        ("reported by a thread behind a sealed wall", behind.clone()),
        ("reported by a thread that is gone", gone.clone()),
    ] {
        let source = SourceOf::Thread { thread: from };
        let applied = w.ok(w.member(), Command::ItemFile(same_report(None, Some(&open.project), Some(source))));
        yielded_untouched(&w, &applied, &work, &before, what);
    }

    // The control: the project's own worker, on one wall, merges.
    let worker = w.thread(Some(&open.project), "Sign-in");
    let applied = w.ok(World::agent(&worker), Command::ItemFile(same_report(None, Some(&open.project), None)));
    let Output::Filed { item, how, .. } = &applied.output else { panic!("{:?}", applied.output) };
    assert_eq!((item, *how), (&work, FiledAs::Merged), "the control merges");
    assert!(w.item(&work).sources.iter().any(|s| s.from == SourceOf::Thread { thread: worker.clone() }), "the worker joined it");
    let joined = events_of(&applied.events, EventKind::ItemJoined);
    assert!(joined.iter().any(|e| e.row.id == work.as_str()), "{:?}", applied.events);
    assert!(w.item(&work).rev > before.0.rev, "the control writes the work item");
}

/// `item.stuck` said by the member of a straddler (its owing discussion
/// moved behind a sealed wall): stuck all the same, never named to Hive.
/// The control is.
#[test]
fn a_straddler_said_stuck_is_never_told_to_hive() {
    for moved in [false, true] {
        let (mut w, _, item, ()) = straddling(moved, |_, _, _| ());
        let stuck = w.ok(w.member(), Command::ItemStuck(ItemStuck { retention_sources: Default::default(), item: item.clone(), reason: "waiting on the client".into(), epoch: None }));
        assert!(w.item(&item).stuck.is_some(), "moved: {moved}: said stuck");
        assert!(stuck.events.iter().any(|e| e.kind == EventKind::ItemStuck && e.row.id == item.as_str()), "moved: {moved}");
        assert_eq!(hive_told_of(&stuck.events, &item), !moved, "moved: {moved}: {:?}", events_of(&stuck.events, EventKind::HiveTold));
    }
}

/// Started by the hub for the open project's workhorse, then handed back
/// to that same role by the worker holding it: the hub's `auto_dispatch`
/// turns off and Hive is told to place it (the control). Once its owing
/// discussion is moved behind a sealed wall the worker no longer sees it:
/// the hand-on is refused as no item, nothing is written and Hive hears
/// nothing of it (the reducer's own gate, `hub::seen_by_project_work`,
/// stands behind that).
#[test]
fn a_straddler_handed_on_is_never_told_to_hive() {
    for moved in [false, true] {
        let (mut w, open, item, ()) = straddling(moved, |_, side, file| {
            file.holder = Some(Holder::Agent { role: Some(side.role.clone()) });
            file.auto_dispatch = Some(true);
        });
        let worker = w.item(&item).claim.expect("the premise: the hub started it before the move").thread;
        let before = w.item(&item);
        let hold = command("item.hold", json!({ "item": item, "holder": { "kind": "agent", "role": open.role }, "note": "back to you" }));
        if moved {
            let refused = w.send(World::agent(&worker), hold);
            assert!(matches!(&refused, Err(Rejected::NotFound { row }) if row.kind == RowKind::Item), "moved: {refused:?}");
            assert_eq!(w.item(&item), before, "the refused hand-on wrote the straddler");
        } else {
            let held = w.ok(World::agent(&worker), hold);
            assert!(!w.item(&item).auto_dispatch, "the control: turned off");
            assert!(told_why(&held.events, "Handed on, for Hive to place"), "the control: Hive places it: {:?}", events_of(&held.events, EventKind::HiveTold));
        }
    }
}

/// Claimed by a worker of the open project before the move, the worker's
/// nudged turn judged stuck after (`turn_stuck`): its claim is released
/// and the item said stuck all the same, yet never named to Hive. The
/// control is.
#[test]
fn a_straddler_held_by_a_stuck_worker_is_never_told_to_hive() {
    for moved in [false, true] {
        let mut w = World::new();
        let open = side(&mut w, "Spring launch");
        let sealed = side(&mut w, "Client A");
        seal(&mut w, &sealed.project, "Vault");
        let notes = w.discussion(&open.project, "Client brief");
        let mut file = item_under(&open.outcome, STRADDLER);
        file.outcome = None;
        file.thread = Some(notes.clone());
        file.holder = Some(Holder::Agent { role: None });
        file.auto_dispatch = Some(false);
        let (item, _) = w.file(w.member(), file);
        let worker = w.thread_in(&open.project, &open.role, "Audit");
        w.ok(World::agent(&worker), Command::ItemClaim(ItemClaim { item: item.clone(), thread: None, lease: LEASE }));
        if moved {
            move_thread(&mut w, &notes, &sealed.project);
            assert_eq!(w.item(&item).project.as_ref(), Some(&open.project), "the premise: left in the open project");
        }
        drain(&mut w, &open.project);
        run(&mut w, &worker);
        let turn = thread_row(&w, &worker).turn.expect("a turn");
        let on = |reason: Option<&str>| OnTurn { thread: worker.clone(), turn: turn.clone(), reason: reason.map(str::to_owned) };
        w.hub(Command::HubNudged(on(None))).unwrap();
        w.pass(30 * MINUTE);
        let stuck = w.hub(Command::HubStuck(on(Some("judged stuck: it waits on nothing that will come")))).unwrap();
        let row = w.item(&item);
        assert!(row.claim.is_none(), "moved: {moved}: its claim released");
        assert!(stuck.events.iter().any(|e| e.kind == EventKind::ItemStuck && e.row.id == item.as_str()), "moved: {moved}");
        assert_eq!(hive_told_of(&stuck.events, &item), !moved, "moved: {moved}: {:?}", events_of(&stuck.events, EventKind::HiveTold));
    }
}

/// An item whose sources a record from before kept (one of the owner's
/// assistant's conversations, a thread since moved behind a sealed wall)
/// is handed to the worker the hub starts on it naming only the sources
/// its place sees: the project's own worker and the member, never the
/// others.
#[test]
fn a_handoff_names_only_the_sources_the_items_place_sees() {
    let mut w = World::new();
    let open = side(&mut w, "Spring launch");
    let sealed = side(&mut w, "Client A");
    seal(&mut w, &sealed.project, "Vault");
    let owner = assistant(&mut w);
    let moving = w.discussion(&open.project, "Client audit");
    let reporter = w.thread(Some(&open.project), "Sign-in");
    let blocker = other(&mut w, &open.outcome, "Clear the way first", None);
    let mut file = item_under(&open.outcome, "Fix the sign-in check");
    file.holder = Some(Holder::Agent { role: Some(open.role.clone()) });
    file.auto_dispatch = Some(true);
    file.waits_on = vec![waits_on_item(&blocker)];
    file.things = vec![about(KEY)];
    file.source = Some(SourceOf::Thread { thread: owner.clone() });
    let (item, _) = w.file(w.member(), file);
    for from in [&moving, &reporter] {
        let mut again = same_report(None, Some(&open.project), Some(SourceOf::Thread { thread: from.clone() }));
        again.title = "Fix the sign-in check".into();
        let applied = w.ok(w.member(), Command::ItemFile(again));
        assert!(matches!(applied.output, Output::Filed { how: FiledAs::Merged, .. }), "the premise: merged while seen: {:?}", applied.output);
    }
    move_thread(&mut w, &moving, &sealed.project);
    let sources: Vec<SourceOf> = w.item(&item).sources.into_iter().map(|s| s.from).collect();
    assert!(sources.contains(&SourceOf::Thread { thread: owner.clone() }) && sources.contains(&SourceOf::Thread { thread: moving.clone() }), "the premise: {sources:?}");

    w.close(&blocker, "done");
    let claimer = w.item(&item).claim.expect("the hub starts it").thread;
    let told = thread_row(&w, &claimer)
        .queued
        .iter()
        .find(|m| m.id.starts_with("dispatch:"))
        .map(|m| m.text.clone())
        .expect("a hand-off");
    assert!(told.contains("Reported by:"), "{told}");
    assert!(told.contains(reporter.as_str()), "the project's own worker is named: {told}");
    for kept in [&owner, &moving] {
        assert!(!told.contains(kept.as_str()), "the hand-off names {kept}: {told}");
    }
}

/// A helper outside projects started under `root`, then moved into
/// `project`: under a sealed root it straddles the wall (an open project's
/// thread under a sealed parent), which the project's work never sees;
/// under an open one it is the project's own.
fn helper_moved_in(w: &mut World, root: &ThreadId, project: &ProjectId, title: &str) -> ThreadId {
    let mut create = new_thread(None, title);
    create.parent = Some(ThreadParent { thread: root.clone(), parent_as: ParentAs::Helper });
    let helper: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(create)));
    move_thread(w, &helper, project);
    helper
}

/// `A message on <line>` is told the project's Hive only for an item its
/// work sees that the filing made or joined: never for a filing dropped
/// against open work (a merge its place does not see both ways reads as a
/// yield), nor for one owed by a straddler. The control, a new item of the
/// project itself, is told.
#[test]
fn a_message_filed_is_told_to_hive_only_where_its_project_sees_the_item() {
    let mut w = World::new();
    let open = side(&mut w, "Spring launch");
    let sealed = side(&mut w, "Client A");
    seal(&mut w, &sealed.project, "Vault");
    let work = probe(&mut w, &open, false).item;
    let message = |channel: &str| Some(SourceOf::Message { channel: channel.into(), message: "m-1".into() });

    // The control: a new item of the project's own.
    let mut file = same_report(None, Some(&open.project), message("imessage"));
    file.title = "Reply to the printer".into();
    file.things = Vec::new();
    let applied = w.ok(w.member(), Command::ItemFile(file));
    assert!(matches!(applied.output, Output::Filed { how: FiledAs::New, .. }), "{:?}", applied.output);
    assert!(told_why(&applied.events, "A message on imessage"), "the control: {:?}", events_of(&applied.events, EventKind::HiveTold));

    // Dropped against open work: the merge reads as a yield, its line
    // being one the project's work does not reach.
    let applied = w.ok(w.member(), Command::ItemFile(same_report(None, Some(&open.project), message("nowhere"))));
    assert!(matches!(&applied.output, Output::Filed { how: FiledAs::Yielded, existing: Some(e), .. } if e == &work), "{:?}", applied.output);
    assert!(!told_why(&applied.events, "A message on"), "a yield: {:?}", events_of(&applied.events, EventKind::HiveTold));

    // Owed by a straddler: the project's work does not see the item.
    let root = w.thread(Some(&sealed.project), "Client audit");
    let straddler = helper_moved_in(&mut w, &root, &open.project, "Launch, from Client A");
    let mut file = same_report(Some(&straddler), Some(&open.project), message("imessage"));
    file.title = "Brief the client on the launch".into();
    file.things = Vec::new();
    let applied = w.ok(w.member(), Command::ItemFile(file));
    let Output::Filed { item, how: FiledAs::New, .. } = &applied.output else { panic!("{:?}", applied.output) };
    assert_eq!(w.item(item).thread.as_ref(), Some(&straddler), "the premise: owed by the straddler");
    assert!(!told_why(&applied.events, "A message on"), "a straddler's: {:?}", events_of(&applied.events, EventKind::HiveTold));
    assert!(!hive_told_of(&applied.events, item), "{:?}", events_of(&applied.events, EventKind::HiveTold));
}

/// The messages members sent, as a transcript would have them.
#[derive(Clone, Default)]
struct Sent(Arc<Mutex<Vec<(ThreadId, u64, Said)>>>);

impl Transcripts for Sent {
    fn message(&self, thread: &ThreadId, seq: u64) -> Option<Said> {
        self.0.lock().unwrap().iter().find(|(t, s, _)| t == thread && *s == seq).map(|(_, _, said)| said.clone())
    }
}

/// `#21700` sibling (Review 1 P2-2): a member editing a message in a
/// thread that holds a task tells the project's Hive, by the thread's
/// title, only where the project's work sees the thread: a straddler (its
/// parent behind a sealed wall) is edited all the same and runs again,
/// never named. The control, the same shape under an open parent, is told.
#[test]
fn an_edit_in_a_straddler_is_never_told_to_hive() {
    for sealed_root in [false, true] {
        let sent = Sent::default();
        let mut w = World::with(SqliteStore::in_memory().unwrap().with_transcripts(Box::new(sent.clone())));
        let open = side(&mut w, "Spring launch");
        let sealed = side(&mut w, "Client A");
        seal(&mut w, &sealed.project, "Vault");
        let root = if sealed_root { w.thread(Some(&sealed.project), "Client audit") } else { w.thread(Some(&open.project), "Launch audit") };
        let mut create = new_thread(None, "Launch notes");
        create.parent = Some(ThreadParent { thread: root.clone(), parent_as: ParentAs::Helper });
        let helper: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(create)));
        let mut file = item_under(&"out_01JD0000000000000000000000".parse().unwrap(), STRADDLER);
        file.outcome = None;
        file.thread = Some(helper.clone());
        file.holder = Some(Holder::Agent { role: None });
        file.auto_dispatch = Some(false);
        let (item, _) = w.file(w.member(), file);
        w.claim(&helper, &item, LEASE).expect("the helper claims its own task");
        move_thread(&mut w, &helper, &open.project);
        assert_eq!(thread_row(&w, &helper).project.as_ref(), Some(&open.project), "the premise: in the open project");
        assert_eq!(w.item(&item).claim.map(|c| c.thread), Some(helper.clone()), "the premise: it still holds its task");
        sent.0.lock().unwrap().push((helper.clone(), 2, Said { member: w.owner.clone(), text: "Draft the launch notes".into(), at: None }));

        let edited = w.ok(w.member(), Command::ThreadEdit(ThreadEdit { thread: helper.clone(), message: 2, text: "Draft the launch notes, short".into(), version: None }));
        assert!(events_of(&edited.events, EventKind::ThreadEdited).iter().any(|e| e.row.id == helper.as_str()), "sealed root: {sealed_root}: edited all the same");
        assert_eq!(told_why(&edited.events, "A message in \"Launch notes\" was edited"), !sealed_root, "sealed root: {sealed_root}: {:?}", events_of(&edited.events, EventKind::HiveTold));
        if sealed_root {
            let said = serde_json::to_string(&events_of(&edited.events, EventKind::HiveTold)).unwrap();
            assert!(!said.contains("Launch notes") && !said.contains(helper.as_str()), "the straddler is named to Hive: {said}");
        }
    }
}

/// `#82858` Minor 1, as it comes about: a helper the owner's assistant
/// started outside projects, moved into one by the member, is a Hive thread
/// there that the project's work does not see. Told of the item it holds
/// the claim of as a peer's report joins it, it reads that the claim is its
/// own.
#[test]
fn the_assistants_helper_moved_in_reads_its_own_claim_as_its_own() {
    let mut w = World::new();
    let open = side(&mut w, "Spring launch");
    let owner = assistant(&mut w);
    let mut create = new_thread(None, "Launch errands");
    create.parent = Some(ThreadParent { thread: owner.clone(), parent_as: ParentAs::Helper });
    let helper: ThreadId = made(&w.ok(World::agent(&owner), Command::ThreadCreate(create)));
    move_thread(&mut w, &helper, &open.project);
    let row = thread_row(&w, &helper);
    assert!(row.assistant.is_some() && row.role == Some(w.project_role(&open.project, ProjectRole::Hive)), "the premise: a Hive thread, his still: {row:?}");
    let item = other(&mut w, &open.outcome, "Fix the sign-in check", Some(KEY));
    w.ok(World::agent(&helper), Command::ItemClaim(ItemClaim { item: item.clone(), thread: None, lease: LEASE }));
    drain(&mut w, &open.project);
    // The hidden worker filing it opened is gone: its owner hears of it next.
    let hidden: Vec<ThreadId> = w.store.all::<Thread>().unwrap().into_iter().filter(|t| t.origin.is_hidden_hub() && t.state != ThreadState::Archived).map(|t| t.id).collect();
    for thread in hidden {
        w.ok(w.member(), command("thread.archive", json!({ "thread": thread })));
    }

    let peer = w.thread_in(&open.project, &open.role, "Audit");
    let joined = w.ok(World::agent(&peer), Command::ItemFile(same_report(None, Some(&open.project), None)));
    assert!(matches!(&joined.output, Output::Filed { how: FiledAs::Merged, item: into, .. } if *into == item), "the premise: joined: {:?}", joined.output);
    let told = thread_row(&w, &helper).queued.iter().map(|m| m.text.clone()).collect::<Vec<_>>().join("\n");
    assert!(told.contains(&format!("claimed by `{helper}`")) && !told.contains("another thread"), "{told}: {:?}", joined.events);
}

/// `#82858` Note, as it comes about: a worker's helper chain reaches behind
/// a sealed wall once its parent moves there, and a place that serves both
/// projects (and threads outside them) still runs its turn. That turn failing, Hive is told nothing of
/// the worker, though the item it holds is the project's own. The control,
/// its parent left where it was, is told.
#[test]
fn a_failed_worker_the_project_does_not_see_is_never_told_to_hive() {
    for moved in [false, true] {
        let mut w = World::new();
        let open = side(&mut w, "Spring launch");
        let sealed = side(&mut w, "Client A");
        seal(&mut w, &sealed.project, "Vault");
        let deployer = w.role("Deployer", |_| {});
        let root = w.thread(None, "Client brief");
        let mut create = new_thread(None, "Launch, from the brief");
        create.parent = Some(ThreadParent { thread: root.clone(), parent_as: ParentAs::Helper });
        create.role = Some(deployer.clone());
        let worker: ThreadId = made(&w.ok(World::agent(&root), Command::ThreadCreate(create)));
        move_thread(&mut w, &worker, &open.project);
        assert_eq!(thread_row(&w, &worker).role, Some(deployer), "the premise: a worker, not Hive");
        let item = other(&mut w, &open.outcome, STRADDLER, None);
        w.ok(World::agent(&worker), Command::ItemClaim(ItemClaim { item: item.clone(), thread: None, lease: LEASE }));
        if moved {
            move_thread(&mut w, &root, &sealed.project);
        }
        let place = w.place("Shared", 4);
        let reach = Reach { projects: ProjectReach::Only { projects: vec![open.project.clone(), sealed.project.clone()] }, threads: ThreadReach::AllOutside, ..Reach::nowhere() };
        w.ok(w.member(), Command::ReachSet(ReachSet { inherit: false, target: ReachTarget::Place { place }, reach: Some(reach), force: true }));
        drain(&mut w, &open.project);
        run(&mut w, &worker);
        assert_eq!(w.item(&item).claim.map(|c| c.thread), Some(worker.clone()), "the premise: still the worker's");
        let failed = end(&mut w, &worker, HowEnded::Failed);
        assert_eq!(told_why(&failed.events, "A worker failed holding"), !moved, "moved: {moved}: {:?}", events_of(&failed.events, EventKind::HiveTold));
        let said = serde_json::to_string(&events_of(&failed.events, EventKind::HiveTold)).unwrap();
        assert_eq!(said.contains(worker.as_str()), !moved, "moved: {moved}: {said}");
    }
}
