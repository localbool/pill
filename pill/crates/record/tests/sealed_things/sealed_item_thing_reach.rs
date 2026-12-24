//! A thing (an issue, a pull request, a page) has a row per key on each
//! side of a sealed compartment's wall (`sealed_thing_walls.rs`): an item
//! names its own wall's row. What a thing joins stops at that wall. Filing
//! an item about a thing never matches it with an item across that wall,
//! either way: no merge, no overlap written on either item, no event
//! naming the other item, and no id of it handed back. Linking a thing to
//! an item, or taking a link away, answers for an item the caller may not
//! see as for one that is not there. A report on a thing (an event, a
//! passed check, a new version) closes and reopens only the items the
//! reporter may see on that thing's wall; a member still reaches every
//! one through each wall's own row.
//!
//! `#5657 L1`, spec `#5822`.
//!
//! Run with `cargo test -p pill-record --test sealed_things sealed_item_thing_reach::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use serde_json::{json, Value};

const GHOST: &str = "01JD0000000000000000000000";

fn command(name: &str, args: Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"))
}

fn ghost<T: std::str::FromStr>(prefix: &str) -> T
where
    T::Err: std::fmt::Debug,
{
    format!("{prefix}_{GHOST}").parse().expect("a well-formed id")
}

/// Every overlap is decided one way.
struct Always(Decision);

impl pill_record::FileDecider for Always {
    fn decide(&self, _new: &pill_record::Candidate<'_>, _existing: &Item, _thing: &Thing, _rules: &[Rule]) -> pill_record::Verdict {
        pill_record::Verdict { decision: self.0, rule: None, note: Some("decided so".into()) }
    }
}

struct Walls {
    /// Two projects in one sealed compartment, and one in another.
    client_a: ProjectId,
    client_b: ProjectId,
    client_c: ProjectId,
    /// Two open projects.
    launch: ProjectId,
    office: ProjectId,
}

fn walls(w: &mut World) -> Walls {
    let first: CompartmentId = made(&w.ok(w.member(), command("compartment.create", json!({ "name": "A", "sealed": true }))));
    let second: CompartmentId = made(&w.ok(w.member(), command("compartment.create", json!({ "name": "C", "sealed": true }))));
    let client_a = w.project("Client A");
    let client_b = w.project("Client B");
    let client_c = w.project("Client C");
    for (project, compartment) in [(&client_a, &first), (&client_b, &first), (&client_c, &second)] {
        w.ok(w.member(), command("project.set_compartment", json!({ "project": project, "compartment": compartment })));
    }
    let launch = w.project("Spring launch");
    let office = w.project("The office move");
    Walls { client_a, client_b, client_c, launch, office }
}

fn world(decider: Option<Decision>) -> (World, Walls) {
    let mut w = match decider {
        None => World::new(),
        Some(decision) => World::with(pill_record::SqliteStore::in_memory().unwrap().with_decider(Box::new(Always(decision)))),
    };
    let walls = walls(&mut w);
    (w, walls)
}

/// A thing, by its key: the open wall's row.
fn thing(w: &mut World, key: &str) -> ThingId {
    made(&w.ok(w.member(), command("thing.upsert", json!({ "key": key }))))
}

/// The row of a key on a project's wall.
fn thing_in(w: &mut World, key: &str, project: &ProjectId) -> ThingId {
    made(&w.ok(w.member(), command("thing.upsert", json!({ "key": key, "project": project }))))
}

/// An item under a new outcome of the project, about the thing `key`.
fn in_project(w: &mut World, project: &ProjectId, title: &str, key: &str) -> ItemFile {
    let outcome = w.outcome(project, "The work");
    let mut file = item_under(&outcome, title);
    file.things = vec![about(key)];
    file
}

/// An item owed by a thread, under no outcome, about the thing `key`.
fn owed_by(thread: &ThreadId, title: &str, key: &str) -> ItemFile {
    ItemFile {
        retention_sources: Default::default(),
        target: None,
        id: None,
        project: None,
        outcome: None,
        thread: Some(thread.clone()),
        title: title.into(),
        body: String::new(),
        rank: None,
        holder: None,
        closes_on: ClosesOn::Manual,
        waits_on: Vec::new(),
        gate: Vec::new(),
        things: vec![about(key)],
        source: None,
        claim: None,
        max_runs: None,
        place: None,
        paths: Vec::new(),
        repo: None,
        auto_dispatch: None,
        lanes: Vec::new(),
        touches: Vec::new(),
    }
}

fn filed(applied: &Applied) -> (ItemId, FiledAs, Option<ItemId>, Vec<ItemId>) {
    match &applied.output {
        Output::Filed { item, how, existing, undecided } => (item.clone(), *how, existing.clone(), undecided.clone()),
        other => panic!("filing gave {other:?}"),
    }
}

/// A helper outside projects under a sealed project's thread: its items
/// have no project, and are its compartment's through it.
fn sealed_helper(w: &mut World, root: &ThreadId) -> ThreadId {
    let mut helper = new_thread(None, "A sealed helper");
    helper.parent = Some(ThreadParent { thread: root.clone(), parent_as: ParentAs::Helper });
    made(&w.ok(w.member(), Command::ThreadCreate(helper)))
}

/// The filing met nothing behind the wall: a new item, standing alone,
/// that names nothing of `kept` anywhere in what it answered or wrote,
/// and `kept` is as it was.
fn alone(w: &World, applied: &Applied, kept: &ItemId, before: &Item, what: &str) {
    let (item, how, existing, undecided) = filed(applied);
    assert_ne!(&item, kept, "{what}: merged into an item behind the wall");
    assert_eq!(how, FiledAs::New, "{what}");
    assert_eq!(existing, None, "{what}");
    assert!(undecided.is_empty(), "{what}: {undecided:?}");
    let new = w.item(&item);
    assert_eq!(new.state, ItemState::Open, "{what}");
    assert!(new.overlaps.is_empty(), "{what}: {:?}", new.overlaps);
    assert!(new.waits_on.is_empty(), "{what}: {:?}", new.waits_on);
    assert_eq!(new.drop_note, None, "{what}");
    let said = serde_json::to_string(&(&applied.events, &applied.output)).unwrap();
    assert!(!said.contains(kept.as_str()), "{what}: the answer or its events name the item behind the wall: {said}");
    assert_eq!(&w.item(kept), before, "{what}: the item behind the wall was written");
}

/// The filing met `other`, as the decider says.
fn met(applied: &Applied, other: &ItemId, decision: Option<Decision>, what: &str) {
    let (item, how, existing, undecided) = filed(applied);
    match decision {
        None => {
            assert_eq!(&item, other, "{what}");
            assert_eq!(how, FiledAs::Merged, "{what}");
        }
        Some(Decision::Merge) => assert_eq!((&item, how), (other, FiledAs::Merged), "{what}"),
        Some(Decision::Yield) => assert_eq!((how, existing.as_ref()), (FiledAs::Yielded, Some(other)), "{what}"),
        Some(Decision::Queue) => assert_eq!((how, existing.as_ref()), (FiledAs::Queued, Some(other)), "{what}"),
        Some(Decision::Undecided) => assert_eq!((how, undecided), (FiledAs::New, vec![other.clone()]), "{what}"),
        Some(Decision::Parallel) => assert_eq!((how, undecided), (FiledAs::New, Vec::new()), "{what}"),
    }
}

/// One title for the item there already and one for the report: the
/// default decider merges the same ask, and leaves another undecided.
fn titles(same: bool) -> (&'static str, &'static str) {
    if same {
        ("Fix the failing sign-in check", "Fix the failing sign-in check")
    } else {
        ("Fix the failing sign-in check", "Tell customers sign-in was down")
    }
}

/// Every decision a filing can come to, by the default decider (same ask:
/// merge; another: undecided) and by deciders that always yield, queue,
/// merge or leave it undecided.
fn deciders() -> Vec<(Option<Decision>, bool)> {
    vec![
        (None, true),
        (None, false),
        (Some(Decision::Merge), false),
        (Some(Decision::Yield), false),
        (Some(Decision::Queue), false),
        (Some(Decision::Undecided), false),
        (Some(Decision::Parallel), false),
    ]
}

/// Who files the report, and where: a thread, or the member, into a
/// project; or a thread for itself, under no outcome.
#[derive(Clone, Copy, Debug)]
enum Filer {
    /// A thread of the project, into it.
    Thread,
    /// A Home thread, owing it itself.
    Home,
    /// The member, into the project.
    Member,
}

/// Files `title` about `key` as `filer`, into `project`.
fn report(w: &mut World, filer: Filer, project: &ProjectId, title: &str, key: &str) -> Applied {
    match filer {
        Filer::Thread => {
            let by = w.thread(Some(project), "Reporter");
            let file = in_project(w, project, title, key);
            w.ok(World::agent(&by), Command::ItemFile(file))
        }
        Filer::Home => {
            let by = w.thread(None, "Setting up");
            w.ok(World::agent(&by), Command::ItemFile(owed_by(&by, title, key)))
        }
        Filer::Member => {
            let file = in_project(w, project, title, key);
            w.ok(w.member(), Command::ItemFile(file))
        }
    }
}

const KEY: &str = "tracker.example/issue/42";

/// An open project's thread, a Home thread, and the member filing into an
/// open project never meet a sealed compartment's item on a shared thing,
/// whatever the decider would have said.
#[test]
fn a_filing_from_open_work_never_meets_a_sealed_item() {
    for (decision, same) in deciders() {
        for filer in [Filer::Thread, Filer::Home, Filer::Member] {
            let what = format!("{decision:?}/{same}/{filer:?}");
            let (mut w, Walls { client_a, launch, .. }) = world(decision);
            let (first, second) = titles(same);
            thing(&mut w, KEY);
            let file = in_project(&mut w, &client_a, first, KEY);
            let (sealed, _) = w.file(w.member(), file);
            let before = w.item(&sealed);
            let applied = report(&mut w, filer, &launch, second, KEY);
            alone(&w, &applied, &sealed, &before, &what);
        }
    }
}

/// The other way: a sealed compartment's thread, and the member filing into
/// a sealed project, never meet an open project's item, nor one of another
/// sealed compartment.
#[test]
fn a_filing_from_sealed_work_never_meets_an_item_outside_its_compartment() {
    for (decision, same) in deciders() {
        for filer in [Filer::Thread, Filer::Member] {
            for kept_in in ["open", "other compartment"] {
                let what = format!("{decision:?}/{same}/{filer:?} vs {kept_in}");
                let (mut w, Walls { client_a, client_c, launch, .. }) = world(decision);
                let (first, second) = titles(same);
                thing(&mut w, KEY);
                let at = if kept_in == "open" { &launch } else { &client_c };
                let file = in_project(&mut w, at, first, KEY);
                let (kept, _) = w.file(w.member(), file);
                let before = w.item(&kept);
                let applied = report(&mut w, filer, &client_a, second, KEY);
                alone(&w, &applied, &kept, &before, &what);
            }
        }
    }
}

/// A sealed helper outside projects owes an item: open work never meets
/// it; its own compartment still does.
#[test]
fn a_sealed_helpers_item_is_its_compartments_alone() {
    let helpers_item = |w: &mut World, client_a: &ProjectId, title: &str| -> ItemId {
        thing(w, KEY);
        let root = w.thread(Some(client_a), "Client work");
        let helper = sealed_helper(w, &root);
        let (kept, _) = w.file(World::agent(&helper), owed_by(&helper, title, KEY));
        let row = w.item(&kept);
        assert_eq!((row.project, row.thread), (None, Some(helper)), "the helper's item is its own, in no project");
        kept
    };
    for (decision, same) in deciders() {
        let (first, second) = titles(same);
        for filer in [Filer::Thread, Filer::Home, Filer::Member] {
            let (mut w, Walls { client_a, launch, .. }) = world(decision);
            let kept = helpers_item(&mut w, &client_a, first);
            let before = w.item(&kept);
            let applied = report(&mut w, filer, &launch, second, KEY);
            alone(&w, &applied, &kept, &before, &format!("{decision:?}/{same}/{filer:?} vs a sealed helper's item"));
        }
        // A thread of another sealed compartment never meets it either.
        let (mut w, Walls { client_a, client_c, .. }) = world(decision);
        let kept = helpers_item(&mut w, &client_a, first);
        let before = w.item(&kept);
        let applied = report(&mut w, Filer::Thread, &client_c, second, KEY);
        alone(&w, &applied, &kept, &before, &format!("{decision:?}/{same}: S2 thread vs a sealed helper's item"));

        // Control: a thread of the same compartment meets it.
        let (mut w, Walls { client_a, client_b, .. }) = world(decision);
        let kept = helpers_item(&mut w, &client_a, first);
        let applied = report(&mut w, Filer::Thread, &client_b, second, KEY);
        met(&applied, &kept, decision.or(if same { None } else { Some(Decision::Undecided) }), &format!("{decision:?}/{same}: same compartment vs a sealed helper's item"));
    }
}

/// Controls: two open projects still meet on a shared thing, and so do two
/// projects of one sealed compartment.
#[test]
fn work_on_one_side_of_a_wall_still_meets() {
    for (decision, same) in deciders() {
        let expect = decision.or(if same { None } else { Some(Decision::Undecided) });
        let (mut w, Walls { client_a, client_b, launch, office, .. }) = world(decision);
        let (first, second) = titles(same);
        thing(&mut w, "tracker.example/issue/1");
        thing(&mut w, "tracker.example/issue/2");

        let file = in_project(&mut w, &launch, first, "tracker.example/issue/1");
        let (open, _) = w.file(w.member(), file);
        let worker = w.thread(Some(&office), "Movers");
        let file = in_project(&mut w, &office, second, "tracker.example/issue/1");
        let applied = w.ok(World::agent(&worker), Command::ItemFile(file));
        met(&applied, &open, expect, &format!("{decision:?}/{same}: open vs open"));

        let file = in_project(&mut w, &client_a, first, "tracker.example/issue/2");
        let (sealed, _) = w.file(w.member(), file);
        let neighbour = w.thread(Some(&client_b), "Client B notes");
        let file = in_project(&mut w, &client_b, second, "tracker.example/issue/2");
        let applied = w.ok(World::agent(&neighbour), Command::ItemFile(file));
        met(&applied, &sealed, expect, &format!("{decision:?}/{same}: one sealed compartment"));
        if expect != Some(Decision::Merge) && expect.is_some() {
            assert!(w.item(&sealed).overlaps.iter().any(|o| o.decision == expect.unwrap()), "{decision:?}: the overlap is written on the item there already");
        }
    }
}

/// The row a refusal names, when it is one about nothing.
fn nothing(refused: &Rejected) -> RowRef {
    match refused {
        Rejected::NotFound { row } => row.clone(),
        other => panic!("refused as {other:?}, not as nothing"),
    }
}

/// Two refusals read the same, word for word, once each item's id is set
/// aside, and both are about no row of `kind`.
fn read_alike(kind: RowKind, kept: &Rejected, kept_id: &str, missing: &Rejected, missing_id: &str, what: &str) {
    let (kept_row, missing_row) = (nothing(kept), nothing(missing));
    assert_eq!(kept_row.kind, kind, "{what}: {kept:?}");
    assert_eq!(missing_row.kind, kind, "{what}: {missing:?}");
    assert!(kept_row.id.contains(kept_id), "{what}: {kept_row:?}");
    assert!(missing_row.id.contains(missing_id), "{what}: {missing_row:?}");
    assert_eq!(
        format!("{kept} | {kept:?}").replace(kept_id, "<id>"),
        format!("{missing} | {missing:?}").replace(missing_id, "<id>"),
        "{what}: a sealed item and a missing one read apart"
    );
}

fn links(w: &World, item: &ItemId) -> Vec<ThingId> {
    let mut things: Vec<ThingId> = w.store.all::<ItemThing>().unwrap().into_iter().filter(|l| &l.item == item).map(|l| l.thing).collect();
    things.sort();
    things
}

/// `thing.link` and `thing.unlink` answer for a sealed item as for a
/// missing one, ahead of anything else they check, and change nothing.
#[test]
fn a_sealed_item_links_and_unlinks_as_a_missing_one() {
    let (mut w, Walls { client_a, client_b, launch, .. }) = world(None);
    let shared = thing(&mut w, "tracker.example/issue/42");
    let other = thing(&mut w, "tracker.example/issue/43");
    let no_thing: ThingId = ghost("thg");
    let no_item: ItemId = ghost("itm");
    let file = in_project(&mut w, &client_a, "Fix the failing sign-in check", "tracker.example/issue/42");
    let (sealed, _) = w.file(w.member(), file);
    let root = w.thread(Some(&client_a), "Client work");
    let helper = sealed_helper(&mut w, &root);
    let (helpers, _) = w.file(World::agent(&helper), owed_by(&helper, "Draft the filing", "tracker.example/issue/42"));
    let worker = w.thread(Some(&launch), "Print quotes");
    let home = w.thread(None, "Setting up");

    for (who, by) in [("worker", &worker), ("home", &home)] {
        for kept in [&sealed, &helpers] {
            let before = links(&w, kept);
            for target in [&other, &no_thing] {
                let link = |item: &ItemId| command("thing.link", json!({ "item": item, "thing": target, "relation": "about" }));
                let refused = w.refused(World::agent(by), link(kept));
                let missing = w.refused(World::agent(by), link(&no_item));
                read_alike(RowKind::Item, &refused, kept.as_str(), &missing, no_item.as_str(), &format!("{who}: thing.link {kept} to {target}"));
            }
            let unlink = |item: &ItemId| command("thing.unlink", json!({ "item": item, "thing": shared }));
            let refused = w.refused(World::agent(by), unlink(kept));
            let missing = w.refused(World::agent(by), unlink(&no_item));
            read_alike(RowKind::ItemThing, &refused, kept.as_str(), &missing, no_item.as_str(), &format!("{who}: thing.unlink {kept}"));
            assert_eq!(links(&w, kept), before, "{who}: a sealed item's links changed");
        }
    }

    // Controls: an open item is linked and unlinked from open work, a
    // sealed one from its own compartment and by the member.
    let file = in_project(&mut w, &launch, "Print the posters", "tracker.example/issue/42");
    let (open, _) = w.file(w.member(), file);
    w.ok(World::agent(&worker), command("thing.link", json!({ "item": open, "thing": other })));
    w.ok(World::agent(&home), command("thing.unlink", json!({ "item": open, "thing": other })));
    let neighbour = w.thread(Some(&client_b), "Client B notes");
    let other_sealed = thing_in(&mut w, "tracker.example/issue/43", &client_a);
    for kept in [&sealed, &helpers] {
        w.ok(World::agent(&neighbour), command("thing.link", json!({ "item": kept, "thing": other_sealed })));
        assert!(links(&w, kept).contains(&other_sealed), "the compartment's own thread links its item");
        w.ok(w.member(), command("thing.unlink", json!({ "item": kept, "thing": other_sealed })));
        assert!(!links(&w, kept).contains(&other_sealed), "the member unlinks it");
    }
    // A sealed compartment's thread is kept from an open item the same way.
    let refused = w.refused(World::agent(&neighbour), command("thing.link", json!({ "item": open, "thing": other })));
    let missing = w.refused(World::agent(&neighbour), command("thing.link", json!({ "item": no_item, "thing": other })));
    read_alike(RowKind::Item, &refused, open.as_str(), &missing, no_item.as_str(), "sealed thread: thing.link an open item");
}

fn closing_on(w: &mut World, project: &ProjectId, title: &str, key: &str, closes_on: ClosesOn) -> ItemId {
    let mut file = in_project(w, project, title, key);
    file.closes_on = closes_on;
    w.file(w.member(), file).0
}

fn event(name: &str) -> ClosesOn {
    ClosesOn::Event { pattern: name.into() }
}

fn check(name: &str) -> ClosesOn {
    ClosesOn::Check { name: name.into(), version: None }
}

/// An event reported on a shared thing from outside a sealed compartment
/// closes the open items that wait on it, never the sealed ones; the
/// member and the item's own project's thread still close them.
#[test]
fn an_event_from_outside_never_closes_a_sealed_item() {
    let (mut w, Walls { client_a, client_b, launch, .. }) = world(None);
    let key = "tracker.example/pull/5";
    let shared = thing(&mut w, key);
    let walled = thing_in(&mut w, key, &client_a);
    let open = closing_on(&mut w, &launch, "Ship the posters", key, event("merged"));
    let sealed = closing_on(&mut w, &client_a, "Ship the filing", key, event("merged"));
    let sealed_too = closing_on(&mut w, &client_a, "Ship the brief", key, event("shipped"));
    let worker = w.thread(Some(&launch), "Print quotes");
    let home = w.thread(None, "Setting up");

    w.ok(World::agent(&worker), command("thing.report", json!({ "thing": shared, "event": "merged" })));
    assert_eq!(w.item(&open).state, ItemState::Closed, "open work closes an open item");
    assert_eq!(w.item(&sealed).state, ItemState::Open, "an open project's thread closed a sealed item");
    w.ok(World::agent(&home), command("thing.report", json!({ "thing": shared, "event": "shipped" })));
    assert_eq!(w.item(&sealed_too).state, ItemState::Open, "a Home thread closed a sealed item");

    w.ok(w.member(), command("thing.report", json!({ "thing": shared, "event": "merged" })));
    assert_eq!(w.item(&sealed).state, ItemState::Open, "the member's report on the open row closed a sealed item");
    w.ok(w.member(), command("thing.report", json!({ "thing": walled, "event": "merged" })));
    assert_eq!(w.item(&sealed).state, ItemState::Closed, "the member closes a sealed item on its wall's row");
    // Another project in the compartment sees the item but closes none of
    // it (`itm_01M9N3DSBBERDH58M34RZKF6H9`); the item's own project does.
    let neighbour = w.thread(Some(&client_b), "Client B notes");
    w.ok(World::agent(&neighbour), command("thing.report", json!({ "thing": walled, "event": "shipped" })));
    assert_eq!(w.item(&sealed_too).state, ItemState::Open, "another project in the compartment closed it");
    let inside = w.thread(Some(&client_a), "Client A work");
    w.ok(World::agent(&inside), command("thing.report", json!({ "thing": walled, "event": "shipped" })));
    assert_eq!(w.item(&sealed_too).state, ItemState::Closed, "the item's own project closes it");
}

/// A routine of an open project, running a check, and a thread outside the
/// compartment report a passed check: open items close, sealed ones do not.
/// The member and the item's own project's thread still close them.
#[test]
fn a_check_from_outside_never_closes_a_sealed_item() {
    let (mut w, Walls { client_a, client_b, launch, .. }) = world(None);
    let key = "tracker.example/pull/6";
    let shared = thing(&mut w, key);
    let walled = thing_in(&mut w, key, &client_a);
    let open = closing_on(&mut w, &launch, "Pass the poster check", key, check("ci"));
    let sealed = closing_on(&mut w, &client_a, "Pass the filing check", key, check("ci"));
    let sealed_too = closing_on(&mut w, &client_a, "Pass the brief check", key, check("lint"));

    let create = json!({
        "scope": { "kind": "project", "project": launch },
        "name": "Nightly ci",
        "when": { "kind": "manual" },
        "does": { "kind": "check", "name": "ci" },
    });
    let routine: RoutineId = made(&w.ok(w.member(), command("routine.create", create)));
    w.hub(Command::HubRunStarted(RunStart { id: None, routine: routine.clone(), asked: true, cause: None })).unwrap();
    let passed = |name: &str| command("thing.report", json!({ "thing": shared, "check": { "name": name, "passed": true } }));
    w.ok(Actor::Routine { routine }, passed("ci"));
    assert_eq!(w.item(&open).state, ItemState::Closed, "an open project's routine closes its item");
    assert_eq!(w.item(&sealed).state, ItemState::Open, "an open project's routine closed a sealed item");

    let worker = w.thread(Some(&launch), "Print quotes");
    w.ok(World::agent(&worker), passed("ci"));
    w.ok(World::agent(&worker), passed("lint"));
    assert_eq!(w.item(&sealed).state, ItemState::Open, "an open project's thread closed a sealed item");
    assert_eq!(w.item(&sealed_too).state, ItemState::Open, "an open project's thread closed a sealed item");

    w.ok(w.member(), passed("ci"));
    assert_eq!(w.item(&sealed).state, ItemState::Open, "the member's check on the open row closed a sealed item");
    let passed_in = |name: &str| command("thing.report", json!({ "thing": walled, "check": { "name": name, "passed": true } }));
    w.ok(w.member(), passed_in("ci"));
    assert_eq!(w.item(&sealed).state, ItemState::Closed, "the member closes a sealed item on its wall's row");
    let neighbour = w.thread(Some(&client_b), "Client B notes");
    w.ok(World::agent(&neighbour), passed_in("lint"));
    assert_eq!(w.item(&sealed_too).state, ItemState::Open, "another project in the compartment closed it");
    let inside = w.thread(Some(&client_a), "Client A work");
    w.ok(World::agent(&inside), passed_in("lint"));
    assert_eq!(w.item(&sealed_too).state, ItemState::Closed, "the item's own project closes it");
}

/// A new version of a shared thing, by `thing.upsert` or `thing.report`,
/// from outside a sealed compartment reopens the open items closed on an
/// older one, never the sealed ones; a thread of the compartment and the
/// member still reopen them.
#[test]
fn a_new_version_from_outside_never_reopens_a_sealed_item() {
    let (mut w, Walls { client_a, client_b, launch, .. }) = world(None);
    let key = "tracker.example/pull/7";
    let shared = thing(&mut w, key);
    let walled = thing_in(&mut w, key, &client_a);
    let open = closing_on(&mut w, &launch, "Pass the poster check", key, check("ci"));
    let sealed = closing_on(&mut w, &client_a, "Pass the filing check", key, check("ci"));
    let report = |version: &str| command("thing.report", json!({ "thing": shared, "version": version, "check": { "name": "ci", "passed": true } }));
    let report_in = |version: &str| command("thing.report", json!({ "thing": walled, "version": version, "check": { "name": "ci", "passed": true } }));
    w.ok(w.member(), report("1"));
    w.ok(w.member(), report_in("1"));
    assert_eq!(w.item(&open).state, ItemState::Closed);
    assert_eq!(w.item(&sealed).state, ItemState::Closed);

    let worker = w.thread(Some(&launch), "Print quotes");
    w.ok(World::agent(&worker), command("thing.upsert", json!({ "key": key, "version": "2" })));
    assert_eq!(w.item(&open).state, ItemState::Open, "open work reopens an open item");
    assert_eq!(w.item(&sealed).state, ItemState::Closed, "an open project's thread reopened a sealed item by upsert");
    let home = w.thread(None, "Setting up");
    w.ok(World::agent(&home), command("thing.report", json!({ "thing": shared, "version": "3" })));
    assert_eq!(w.item(&sealed).state, ItemState::Closed, "a Home thread reopened a sealed item by report");

    // Inside the compartment a new version reopens it, whichever project
    // reports it: a proof for an older version never stays standing.
    let neighbour = w.thread(Some(&client_b), "Client B notes");
    w.ok(World::agent(&neighbour), command("thing.upsert", json!({ "key": key, "version": "4" })));
    assert_eq!(w.item(&sealed).state, ItemState::Open, "the compartment's new version reopens it");

    w.ok(w.member(), report_in("5"));
    assert_eq!(w.item(&sealed).state, ItemState::Closed);
    w.ok(w.member(), command("thing.report", json!({ "thing": shared, "version": "6" })));
    assert_eq!(w.item(&sealed).state, ItemState::Closed, "the member's new version of the open row reopened a sealed item");
    w.ok(w.member(), command("thing.report", json!({ "thing": walled, "version": "6" })));
    assert_eq!(w.item(&sealed).state, ItemState::Open, "the member reopens a sealed item on its wall's row");
}

/// An item unfiled in a project, owed by no thread, about the thing `key`.
fn into_project(project: &ProjectId, title: &str, key: &str) -> ItemFile {
    ItemFile { project: Some(project.clone()), thread: None, ..owed_by(&ghost("thr"), title, key) }
}

/// The caller's own sight keeps a filing from an item behind the wall even
/// when the new item itself would see it: an open project's thread filing
/// an item owed by a sealed thread, and a sealed helper filing into an
/// open project. Each is refused at the door (`setting::guard`), as for a
/// thread or project that is not there, before any overlap is looked for
/// on the shared thing: nothing is filed, and the item behind the wall is
/// as it was.
#[test]
fn the_callers_sight_keeps_a_filing_from_an_item_its_new_item_would_see() {
    let title = "Fix the failing sign-in check";
    let count = |w: &World| w.store.all::<Item>().unwrap().len();

    // Open caller, new item for a sealed thread: refused as a ghost thread.
    let (mut w, Walls { client_a, launch, .. }) = world(None);
    thing(&mut w, KEY);
    let file = in_project(&mut w, &client_a, title, KEY);
    let (sealed, _) = w.file(w.member(), file);
    let before = w.item(&sealed);
    let sealed_thread = w.thread(Some(&client_a), "Client work");
    let worker = w.thread(Some(&launch), "Print quotes");
    let no_thread: ThreadId = ghost("thr");
    let filed_before = count(&w);
    let refused = w.refused(World::agent(&worker), Command::ItemFile(owed_by(&sealed_thread, title, KEY)));
    let missing = w.refused(World::agent(&worker), Command::ItemFile(owed_by(&no_thread, title, KEY)));
    read_alike(RowKind::Thread, &refused, sealed_thread.as_str(), &missing, no_thread.as_str(), "an open thread filing for a sealed thread");
    assert_eq!(count(&w), filed_before, "an open thread filing for a sealed thread: nothing was filed");
    assert_eq!(w.item(&sealed), before, "an open thread filing for a sealed thread: the item behind the wall was written");

    // Sealed caller, new item in an open project: refused as a ghost project.
    let (mut w, Walls { client_a, launch, .. }) = world(None);
    thing(&mut w, KEY);
    let file = in_project(&mut w, &launch, title, KEY);
    let (open, _) = w.file(w.member(), file);
    let before = w.item(&open);
    let root = w.thread(Some(&client_a), "Client work");
    let helper = sealed_helper(&mut w, &root);
    let no_project: ProjectId = ghost("prj");
    let filed_before = count(&w);
    let refused = w.refused(World::agent(&helper), Command::ItemFile(into_project(&launch, title, KEY)));
    let missing = w.refused(World::agent(&helper), Command::ItemFile(into_project(&no_project, title, KEY)));
    read_alike(RowKind::Project, &refused, launch.as_str(), &missing, no_project.as_str(), "a sealed helper filing into an open project");
    assert_eq!(count(&w), filed_before, "a sealed helper filing into an open project: nothing was filed");
    assert_eq!(w.item(&open), before, "a sealed helper filing into an open project: the item behind the wall was written");
}

/// A sealed helper's item, left behind once the member removes the
/// helper's root (and the helper with it): it names a thread that is gone,
/// and no project.
fn gone_helpers_item(w: &mut World, client_a: &ProjectId, title: &str) -> ItemId {
    let root = w.thread(Some(client_a), "Client work");
    let helper = sealed_helper(w, &root);
    let (kept, _) = w.file(World::agent(&helper), owed_by(&helper, title, KEY));
    w.ok(w.member(), Command::ThreadRemove(OnThread { thread: root }.into()));
    assert!(w.store.find::<Thread>(helper.as_str()).unwrap().is_none(), "the helper went with its root");
    let row = w.item(&kept);
    assert_eq!((row.project.clone(), row.thread.clone()), (None, Some(helper)), "the item names a thread that is gone, and no project");
    assert!(row.state.owed(), "the item is still owed: {:?}", row.state);
    kept
}

/// A sealed helper's item outlives the helper once its root is removed.
/// With no project and no owner left to say where it is, it fails closed:
/// open work links, unlinks and files as though it were not there.
#[test]
fn a_removed_helpers_item_fails_closed() {
    let title = "Fix the failing sign-in check";
    let (mut w, Walls { client_a, launch, .. }) = world(None);
    let shared = thing(&mut w, KEY);
    let other = thing(&mut w, "tracker.example/issue/43");
    let no_item: ItemId = ghost("itm");
    let kept = gone_helpers_item(&mut w, &client_a, title);
    let worker = w.thread(Some(&launch), "Print quotes");
    let home = w.thread(None, "Setting up");
    for (who, by) in [("worker", &worker), ("home", &home)] {
        let before = links(&w, &kept);
        let link = |item: &ItemId| command("thing.link", json!({ "item": item, "thing": other, "relation": "about" }));
        let refused = w.refused(World::agent(by), link(&kept));
        let missing = w.refused(World::agent(by), link(&no_item));
        read_alike(RowKind::Item, &refused, kept.as_str(), &missing, no_item.as_str(), &format!("{who}: thing.link a gone helper's item"));
        let unlink = |item: &ItemId| command("thing.unlink", json!({ "item": item, "thing": shared }));
        let refused = w.refused(World::agent(by), unlink(&kept));
        let missing = w.refused(World::agent(by), unlink(&no_item));
        read_alike(RowKind::ItemThing, &refused, kept.as_str(), &missing, no_item.as_str(), &format!("{who}: thing.unlink a gone helper's item"));
        assert_eq!(links(&w, &kept), before, "{who}: a gone helper's item's links changed");
    }
    // One filing to a world: two open filings on one thing meet each other.
    for filer in [Filer::Thread, Filer::Home, Filer::Member] {
        let (mut w, Walls { client_a, launch, .. }) = world(None);
        thing(&mut w, KEY);
        let kept = gone_helpers_item(&mut w, &client_a, title);
        let before = w.item(&kept);
        let applied = report(&mut w, filer, &launch, title, KEY);
        alone(&w, &applied, &kept, &before, &format!("{filer:?} vs a gone helper's item"));
    }
}

/// A routine of `scope` that runs the check `name`, with a run open.
fn checking_routine(w: &mut World, scope: Value, name: &str) -> RoutineId {
    let create = json!({
        "scope": scope,
        "name": format!("Nightly {name}"),
        "when": { "kind": "manual" },
        "does": { "kind": "check", "name": name },
    });
    let routine: RoutineId = made(&w.ok(w.member(), command("routine.create", create)));
    w.hub(Command::HubRunStarted(RunStart { id: None, routine: routine.clone(), asked: true, cause: None })).unwrap();
    routine
}

fn state(w: &World, items: &[(&str, &ItemId)]) -> Vec<(String, ItemState)> {
    items.iter().map(|(name, id)| ((*name).to_owned(), w.item(id).state)).collect()
}

/// The other way: a sealed compartment's thread and routine report on a
/// shared thing, and close or reopen no open project's item, nor one of
/// another sealed compartment. Their own compartment's items still answer.
#[test]
fn a_report_from_sealed_work_never_closes_or_reopens_an_item_outside_it() {
    // Events and passed checks.
    let (mut w, Walls { client_a, client_c, launch, .. }) = world(None);
    let key = "tracker.example/pull/8";
    thing(&mut w, key);
    // The sealed side reports on its own wall's row: an open row's id is
    // not there for it (`sealed_thing_walls.rs`).
    let shared = thing_in(&mut w, key, &client_a);
    let open_ev = closing_on(&mut w, &launch, "Ship the posters", key, event("merged"));
    let other_ev = closing_on(&mut w, &client_c, "Ship the deck", key, event("merged"));
    let own_ev = closing_on(&mut w, &client_a, "Ship the filing", key, event("merged"));
    let open_ck = closing_on(&mut w, &launch, "Pass the poster check", key, check("ci"));
    let other_ck = closing_on(&mut w, &client_c, "Pass the deck check", key, check("ci"));
    let own_ck = closing_on(&mut w, &client_a, "Pass the filing check", key, check("ci"));
    let sealed_worker = w.thread(Some(&client_a), "Client work");
    let routine = checking_routine(&mut w, json!({ "kind": "project", "project": client_a }), "ci");
    let sealed_routine = Actor::Routine { routine };
    let outside = [("open event", &open_ev), ("S2 event", &other_ev), ("open check", &open_ck), ("S2 check", &other_ck)];
    let untouched: Vec<(String, ItemState)> = outside.iter().map(|(n, _)| ((*n).to_owned(), ItemState::Open)).collect();

    let merged = command("thing.report", json!({ "thing": shared, "event": "merged" }));
    let passed = command("thing.report", json!({ "thing": shared, "check": { "name": "ci", "passed": true } }));
    w.ok(World::agent(&sealed_worker), merged.clone());
    assert_eq!(state(&w, &outside), untouched, "a sealed thread's event closed an item outside its compartment");
    assert_eq!(w.item(&own_ev).state, ItemState::Closed, "a sealed thread's event closes its own compartment's item");
    w.ok(sealed_routine.clone(), merged);
    assert_eq!(state(&w, &outside), untouched, "a sealed routine's event closed an item outside its compartment");
    w.ok(sealed_routine, passed.clone());
    assert_eq!(state(&w, &outside), untouched, "a sealed routine's check closed an item outside its compartment");
    assert_eq!(w.item(&own_ck).state, ItemState::Closed, "a sealed routine's check closes its own compartment's item");
    w.ok(World::agent(&sealed_worker), passed);
    assert_eq!(state(&w, &outside), untouched, "a sealed thread's check closed an item outside its compartment");

    // New versions.
    let (mut w, Walls { client_a, client_c, launch, .. }) = world(None);
    let open_row = thing(&mut w, key);
    let other_row = thing_in(&mut w, key, &client_c);
    let shared = thing_in(&mut w, key, &client_a);
    let open = closing_on(&mut w, &launch, "Pass the poster check", key, check("ci"));
    let other = closing_on(&mut w, &client_c, "Pass the deck check", key, check("ci"));
    let own = closing_on(&mut w, &client_a, "Pass the filing check", key, check("ci"));
    let sealed_worker = w.thread(Some(&client_a), "Client work");
    let routine = checking_routine(&mut w, json!({ "kind": "project", "project": client_a }), "ci");
    let sealed_routine = Actor::Routine { routine };
    let report = |version: &str| command("thing.report", json!({ "thing": shared, "version": version, "check": { "name": "ci", "passed": true } }));
    for row in [&open_row, &other_row] {
        w.ok(w.member(), command("thing.report", json!({ "thing": row, "version": "1", "check": { "name": "ci", "passed": true } })));
    }
    w.ok(w.member(), report("1"));
    let outside = [("open", &open), ("S2", &other)];
    let closed: Vec<(String, ItemState)> = outside.iter().map(|(n, _)| ((*n).to_owned(), ItemState::Closed)).collect();
    assert_eq!(state(&w, &outside), closed);
    assert_eq!(w.item(&own).state, ItemState::Closed);

    w.ok(World::agent(&sealed_worker), command("thing.upsert", json!({ "key": key, "version": "2" })));
    assert_eq!(state(&w, &outside), closed, "a sealed thread's upsert reopened an item outside its compartment");
    assert_eq!(w.item(&own).state, ItemState::Open, "a sealed thread's upsert reopens its own compartment's item");
    w.ok(w.member(), report("2"));
    assert_eq!(w.item(&own).state, ItemState::Closed);
    w.ok(sealed_routine, command("thing.report", json!({ "thing": shared, "version": "3" })));
    assert_eq!(state(&w, &outside), closed, "a sealed routine's report reopened an item outside its compartment");
    assert_eq!(w.item(&own).state, ItemState::Open, "a sealed routine's report reopens its own compartment's item");
}

/// A workspace routine is work outside projects: it closes and reopens an
/// open project's items on a shared thing, never a sealed one's.
#[test]
fn a_workspace_routine_never_closes_or_reopens_a_sealed_item() {
    let (mut w, Walls { client_a, launch, .. }) = world(None);
    let key = "tracker.example/pull/9";
    let shared = thing(&mut w, key);
    let walled = thing_in(&mut w, key, &client_a);
    let open_ev = closing_on(&mut w, &launch, "Ship the posters", key, event("merged"));
    let sealed_ev = closing_on(&mut w, &client_a, "Ship the filing", key, event("merged"));
    let open_ck = closing_on(&mut w, &launch, "Pass the poster check", key, check("ci"));
    let sealed_ck = closing_on(&mut w, &client_a, "Pass the filing check", key, check("ci"));
    let open_v = closing_on(&mut w, &launch, "Pass the poster build", key, check("build"));
    let sealed_v = closing_on(&mut w, &client_a, "Pass the filing build", key, check("build"));
    let routine = checking_routine(&mut w, json!({ "kind": "workspace" }), "ci");
    let by = Actor::Routine { routine };

    w.ok(by.clone(), command("thing.report", json!({ "thing": shared, "event": "merged" })));
    assert_eq!(w.item(&open_ev).state, ItemState::Closed, "a workspace routine closes an open item");
    assert_eq!(w.item(&sealed_ev).state, ItemState::Open, "a workspace routine closed a sealed item by event");
    w.ok(by.clone(), command("thing.report", json!({ "thing": shared, "check": { "name": "ci", "passed": true } })));
    assert_eq!(w.item(&open_ck).state, ItemState::Closed, "a workspace routine's check closes an open item");
    assert_eq!(w.item(&sealed_ck).state, ItemState::Open, "a workspace routine's check closed a sealed item");

    for row in [&shared, &walled] {
        w.ok(w.member(), command("thing.report", json!({ "thing": row, "version": "1", "check": { "name": "build", "passed": true } })));
    }
    assert_eq!((w.item(&open_v).state, w.item(&sealed_v).state), (ItemState::Closed, ItemState::Closed));
    w.ok(by, command("thing.report", json!({ "thing": shared, "version": "2" })));
    assert_eq!(w.item(&open_v).state, ItemState::Open, "a workspace routine's new version reopens an open item");
    assert_eq!(w.item(&sealed_v).state, ItemState::Closed, "a workspace routine's new version reopened a sealed item");
}

/// The member files an item owed by a sealed helper: the new item is the
/// helper's compartment's, so it never meets an open project's item.
#[test]
fn the_member_filing_for_a_sealed_helper_never_meets_open_work() {
    for (decision, same) in deciders() {
        let what = format!("{decision:?}/{same}");
        let (mut w, Walls { client_a, launch, .. }) = world(decision);
        let (first, second) = titles(same);
        thing(&mut w, KEY);
        let file = in_project(&mut w, &launch, first, KEY);
        let (open, _) = w.file(w.member(), file);
        let before = w.item(&open);
        let root = w.thread(Some(&client_a), "Client work");
        let helper = sealed_helper(&mut w, &root);
        let applied = w.ok(w.member(), Command::ItemFile(owed_by(&helper, second, KEY)));
        alone(&w, &applied, &open, &before, &what);
    }
}

/// Control: a sealed helper's filing still meets its own compartment's
/// items, its own earlier one and a project's.
#[test]
fn a_sealed_helpers_filing_still_meets_its_compartment() {
    for (decision, same) in deciders() {
        let expect = decision.or(if same { None } else { Some(Decision::Undecided) });
        let (first, second) = titles(same);

        let (mut w, Walls { client_a, .. }) = world(decision);
        thing(&mut w, KEY);
        let root = w.thread(Some(&client_a), "Client work");
        let helper = sealed_helper(&mut w, &root);
        let (mine, _) = w.file(World::agent(&helper), owed_by(&helper, first, KEY));
        let applied = w.ok(World::agent(&helper), Command::ItemFile(owed_by(&helper, second, KEY)));
        met(&applied, &mine, expect, &format!("{decision:?}/{same}: the helper's own item"));

        let (mut w, Walls { client_a, client_b, .. }) = world(decision);
        thing(&mut w, KEY);
        let file = in_project(&mut w, &client_b, first, KEY);
        let (theirs, _) = w.file(w.member(), file);
        let root = w.thread(Some(&client_a), "Client work");
        let helper = sealed_helper(&mut w, &root);
        let applied = w.ok(World::agent(&helper), Command::ItemFile(owed_by(&helper, second, KEY)));
        met(&applied, &theirs, expect, &format!("{decision:?}/{same}: the compartment's project item"));
    }
}
