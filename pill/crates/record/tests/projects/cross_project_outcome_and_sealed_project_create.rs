//! Two writes the sealed-wall guards left open
//! (`itm_01M9JNXAF4TQ2TZW4BM723VQF9`, `waves/active #7370` follow-up B):
//!
//! - A thread in a project changed another project's outcomes: renamed,
//!   restated, ranked, reordered, moved, parked, resumed and closed them,
//!   since `outcome.*` had no project check of its own (an item of another
//!   project was already refused, `item::own_project`). Now it is refused
//!   (`NotAllowed`) in one answer whatever state the outcome is in, so the
//!   refusal says nothing of it; a thread outside projects, the member and
//!   the outcome's own project's threads go on as before.
//! - A thread with a side in a sealed compartment made a new open project
//!   with `project.create`, carrying whatever it put in the name out to
//!   every open thread. Now it is asked of the member, whose yes makes it;
//!   open work still makes one itself.
//! - A helper outside projects started under a project's thread claimed
//!   another project's item (`may::pick_up` read the thread's own
//!   `project`, not its work's), and could then change it through its
//!   claim. Now claiming reads both sides by their work, as changing does
//!   (`itm_01M9SCTVS9AQG0B4CYQ46MJJ9J`, P2-R1), and so does being told to
//!   claim first before closing by hand.
//!
//! Run with `cargo test -p pill-record --test projects cross_project_outcome_and_sealed_project_create::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use serde_json::{json, Value};

/// What the member is told a new project asked from sealed work will be
/// (`setting::NEW_PROJECT_IS_OPEN`).
const OPEN_WORDS: &str = "An open project, outside any sealed compartment: every open thread can read its name.";

fn command(name: &str, args: Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"))
}

/// A sealed compartment holding `projects`.
fn seal(w: &mut World, projects: &[&ProjectId], name: &str) {
    let vault: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: name.into(), sealed: true })));
    for project in projects {
        w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: (*project).clone(), compartment: Some(vault.clone()) }));
    }
}

/// A helper of `root`, started by the member, in `project` or outside any.
fn helper_of(w: &mut World, root: &ThreadId, project: Option<&ProjectId>, title: &str) -> ThreadId {
    let mut create = new_thread(project, title);
    create.parent = Some(ThreadParent { thread: root.clone(), parent_as: ParentAs::Helper });
    made(&w.ok(w.member(), Command::ThreadCreate(create)))
}

/// Every outcome as it stands, revisions aside.
fn outcomes(w: &World) -> Vec<Value> {
    let mut all: Vec<Value> = w
        .store
        .all::<Outcome>()
        .unwrap()
        .into_iter()
        .map(|o| {
            let mut v = serde_json::to_value(o).unwrap();
            v["rev"] = Value::Null;
            v
        })
        .collect();
    all.sort_by_key(|v| v["id"].as_str().unwrap().to_owned());
    all
}

/// Each command that changes one outcome, naming `t`; `sibling` is a top
/// outcome of the same project, `parent` one to move it under.
fn on_outcome(project: &ProjectId, t: &OutcomeId, sibling: &OutcomeId, parent: &OutcomeId) -> Vec<(&'static str, Command)> {
    vec![
        ("outcome.rename", command("outcome.rename", json!({ "outcome": t, "title": "Renamed from elsewhere" }))),
        ("outcome.state", command("outcome.state", json!({ "outcome": t, "text": "Said from elsewhere" }))),
        ("outcome.rank", command("outcome.rank", json!({ "outcome": t, "rank": "000100" }))),
        ("outcome.reorder", command("outcome.reorder", json!({ "project": project, "order": [sibling, t] }))),
        ("outcome.move, under another", command("outcome.move", json!({ "outcome": t, "parent": parent }))),
        ("outcome.move, to the top", command("outcome.move", json!({ "outcome": t }))),
        ("outcome.park", command("outcome.park", json!({ "outcome": t }))),
        ("outcome.resume", command("outcome.resume", json!({ "outcome": t }))),
        ("outcome.close", command("outcome.close", json!({ "outcome": t }))),
    ]
}

/// The refusal a thread of another project meets, ids masked.
fn masked(r: &Rejected, ids: &[&str]) -> String {
    let mut text = format!("{r} | {r:?}");
    for id in ids {
        text = text.replace(id, "<id>");
    }
    text
}

/// A thread in one open project changes no outcome of another open
/// project, whatever it is (open, parked, done, or with something still
/// owed under it), and whoever it is there (its Hive or a worker): each
/// command is refused as `NotAllowed` in the same words for every state,
/// and no outcome changes.
#[test]
fn a_thread_changes_no_other_projects_outcome() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let office = w.project("Office move");
    let launch_hive = w.hive(&launch);
    let launch_worker = w.thread(Some(&launch), "Print run");

    let plain = w.outcome(&office, "Boxes");
    let parked = w.outcome(&office, "Desks");
    w.ok(w.member(), command("outcome.park", json!({ "outcome": parked })));
    let done = w.outcome(&office, "Keys");
    w.ok(w.member(), command("outcome.close", json!({ "outcome": done })));
    let owed = w.outcome(&office, "Movers");
    w.file(w.member(), item_under(&owed, "Book the van"));
    let parent = w.outcome(&office, "Floor plan");
    let sibling = w.outcome(&office, "Signage");

    let before = outcomes(&w);
    for (who, by) in [("open Hive", &launch_hive), ("open worker", &launch_worker)] {
        for probe in 0..on_outcome(&office, &plain, &sibling, &parent).len() {
            let mut answers: Vec<(String, String)> = Vec::new();
            for (state, t) in [("open", &plain), ("parked", &parked), ("done", &done), ("owed", &owed)] {
                let (name, cmd) = on_outcome(&office, t, &sibling, &parent).swap_remove(probe);
                let refused = w.refused(World::agent(by), cmd);
                assert!(
                    matches!(&refused, Rejected::NotAllowed { reason } if reason.contains("its own project only")),
                    "{who} → {state} office outcome: {name}: {refused:?}"
                );
                answers.push((state.to_owned(), masked(&refused, &[t.as_str(), sibling.as_str(), parent.as_str()])));
            }
            let first = &answers[0].1;
            for (state, answer) in &answers[1..] {
                assert_eq!(answer, first, "{who}: an outcome's state ({state}) read apart in its refusal");
            }
        }
    }
    assert_eq!(outcomes(&w), before, "no other project's outcome changed");
}

/// Every thread still changes its own project's outcomes (its Hive and its
/// workers); a thread outside projects and the member still change any
/// open one, as before.
#[test]
fn own_project_outside_projects_and_the_member_still_change_outcomes() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let office = w.project("Office move");
    let launch_hive = w.hive(&launch);
    let launch_worker = w.thread(Some(&launch), "Print run");
    let home = w.thread(None, "Setting up");

    for (who, by, project) in [
        ("its Hive", World::agent(&launch_hive), &launch),
        ("its worker", World::agent(&launch_worker), &launch),
        ("a thread outside projects", World::agent(&home), &office),
        ("the member", w.member(), &office),
    ] {
        let t = w.outcome(project, "First");
        let sibling = w.outcome(project, "Second");
        let parent = w.outcome(project, "Parent");
        for (name, cmd) in on_outcome(project, &t, &sibling, &parent) {
            // Resume only a parked one, close it last: each goes through.
            if name == "outcome.resume" {
                w.ok(w.member(), command("outcome.park", json!({ "outcome": t })));
            }
            let sent = w.send(by.clone(), cmd);
            assert!(sent.is_ok(), "{who}: {name}: {sent:?}");
        }
        let row = w.store.find::<Outcome>(t.as_str()).unwrap().unwrap();
        assert_eq!(row.title, "Renamed from elsewhere", "{who}: renamed");
        assert_eq!(row.state, OutcomeState::Done, "{who}: closed");
    }
}

/// A thread across a sealed wall still reads another project's outcome as
/// no outcome at all, ahead of the project check: the sealed-wall answer
/// is unchanged, word for word a missing outcome's.
#[test]
fn across_a_wall_an_outcome_still_reads_as_missing_first() {
    let mut w = World::new();
    let client_a = w.project("Client A");
    seal(&mut w, &[&client_a], "Vault A");
    let launch = w.project("Spring launch");
    let sealed_worker = w.thread(Some(&client_a), "Clause review");
    let open_worker = w.thread(Some(&launch), "Print run");
    let sealed_outcome = w.outcome(&client_a, "Contracts");
    let open_outcome = w.outcome(&launch, "Print");
    let ghost: OutcomeId = "out_01JD0000000000000000000000".parse().unwrap();
    for (who, by, kept) in [("open → sealed", &open_worker, &sealed_outcome), ("sealed → open", &sealed_worker, &open_outcome)] {
        let rename = |t: &OutcomeId| command("outcome.rename", json!({ "outcome": t, "title": "Leaked" }));
        let refused = w.refused(World::agent(by), rename(kept));
        let missing = w.refused(World::agent(by), rename(&ghost));
        assert!(matches!(&refused, Rejected::NotFound { row } if row.kind == RowKind::Outcome), "{who}: {refused:?}");
        assert_eq!(masked(&refused, &[kept.as_str()]), masked(&missing, &[ghost.as_str()]), "{who}: a kept outcome and a missing one read apart");
    }
}

fn create(name: &str) -> Command {
    command("project.create", json!({ "name": name }))
}

fn named_project(w: &World, name: &str) -> Option<Project> {
    w.store.all::<Project>().unwrap().into_iter().find(|p| p.name == name)
}

/// A thread with any side in a sealed compartment (wholly inside one, its
/// Hive too, a helper of sealed work outside projects, or a straddler
/// either way) makes no project itself: its `project.create` is asked of
/// the member, nothing is made until he says yes, and his yes makes it.
/// A no makes nothing.
#[test]
fn a_sealed_thread_asks_before_a_project_is_made() {
    let mut w = World::new();
    let client_a = w.project("Client A");
    seal(&mut w, &[&client_a], "Vault A");
    let launch = w.project("Spring launch");
    let sealed_hive = w.hive(&client_a);
    let sealed_worker = w.thread(Some(&client_a), "Clause review");
    let open_worker = w.thread(Some(&launch), "Print run");
    let sealed_helper = helper_of(&mut w, &sealed_worker, None, "Client A, the numbers");
    let open_straddler = helper_of(&mut w, &sealed_worker, Some(&launch), "Spring launch, from Client A");
    let sealed_straddler = helper_of(&mut w, &open_worker, Some(&client_a), "Client A, from the print run");

    for (who, by) in [
        ("sealed Hive", &sealed_hive),
        ("sealed worker", &sealed_worker),
        ("sealed helper outside projects", &sealed_helper),
        ("open straddler", &open_straddler),
        ("sealed straddler", &sealed_straddler),
    ] {
        let projects = w.store.all::<Project>().unwrap().len();
        let name = format!("Acme merger terms, from the {who}");
        let applied = w.ok(World::agent(by), create(&name));
        let Output::Raised { ask } = applied.output else {
            panic!("{who}: a sealed thread's new project is asked of the member: {:?}", applied.output)
        };
        assert_eq!(ask.thread.as_ref(), Some(by), "{who}: asked in its own thread");
        assert_eq!(w.store.all::<Project>().unwrap().len(), projects, "{who}: no project made before the member's yes");
        assert!(named_project(&w, &name).is_none(), "{who}: nothing made yet");

        // The member is told his yes makes it open, outside the compartment
        // it was asked from, in the title, the words and the fields shown.
        assert!(ask.title.contains("as an open project"), "{who}: the title says it will be open: {}", ask.title);
        let PartSpec::Change { after, .. } = &ask.parts[0].spec else {
            panic!("{who}: a change: {:?}", ask.parts[0].spec)
        };
        assert!(after.contains(OPEN_WORDS), "{who}: the words say it will be open: {after}");
        let shown = serde_json::to_string(&ask.parts[0].blocks).unwrap();
        assert!(shown.contains(OPEN_WORDS), "{who}: the fields shown say it will be open: {shown}");

        // The ask, whose title carries the name, stays behind the wall:
        // open work naming it reads exactly as naming no ask at all.
        let ghost: AskId = "ask_01JD0000000000000000000000".parse().unwrap();
        let answering = |id: &AskId| {
            Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), ask: id.clone(), part: ask.parts[0].id.clone(), value: AnswerValue::Yes, through: "the app".into(), note: String::new(), expect_rev: None })
        };
        let taking_back = |id: &AskId| Command::AskTakeBack(AskTakeBack { ask: id.clone(), part: ask.parts[0].id.clone() });
        for (how, kept, missing) in [("ask.answer", answering(&ask.id), answering(&ghost)), ("ask.take_back", taking_back(&ask.id), taking_back(&ghost))] {
            let kept = w.refused(World::agent(&open_worker), kept);
            let missing = w.refused(World::agent(&open_worker), missing);
            assert_eq!(
                masked(&kept, &[ask.id.as_str()]),
                masked(&missing, &[ghost.as_str()]),
                "{who}: open work told a sealed thread's ask apart from a missing one ({how})"
            );
            if how == "ask.answer" {
                assert!(matches!(&kept, Rejected::NotFound { row } if row.kind == RowKind::Ask), "{who}: {how}: {kept:?}");
            }
        }
        assert!(named_project(&w, &name).is_none(), "{who}: open work made nothing");

        let answer = |value| {
            Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), ask: ask.id.clone(), part: ask.parts[0].id.clone(), value, through: "the app".into(), note: String::new(), expect_rev: None })
        };
        if who == "sealed worker" {
            w.ok(w.member(), answer(AnswerValue::No));
            assert_eq!(w.store.all::<Project>().unwrap().len(), projects, "{who}: a no makes nothing");
            continue;
        }
        w.ok(w.member(), answer(AnswerValue::Yes));
        let made = named_project(&w, &name).unwrap_or_else(|| panic!("{who}: the member's yes makes it"));
        assert!(made.compartment.is_none(), "{who}: the member chose to make it open");
    }
}

/// Open work asks for a project too, never making one itself: a project's
/// thread and a thread outside projects. Its ask says nothing of a wall.
#[test]
fn open_work_asks_for_a_project_too() {
    let mut w = World::new();
    let client_a = w.project("Client A");
    seal(&mut w, &[&client_a], "Vault A");
    let launch = w.project("Spring launch");
    let open_worker = w.thread(Some(&launch), "Print run");
    let home = w.thread(None, "Setting up");
    for (who, by) in [("open worker", &open_worker), ("a thread outside projects", &home)] {
        let name = format!("Autumn launch, from {who}");
        let applied = w.ok(World::agent(by), create(&name));
        let Output::Raised { ask } = &applied.output else { panic!("{who}: not asked: {:?}", applied.output) };
        assert!(!ask.title.contains("as an open project"), "{who}: {}", ask.title);
        assert!(named_project(&w, &name).is_none(), "{who}: nothing made before the member's yes");
    }
}

/// Review 1 P2-1: what the member's yes would refuse is refused now, never
/// asked. A sealed caller's `project.create` with an empty name, a glyph
/// that is no glyph, or a Hive or workhorse model chosen (the member's
/// alone) is refused word for word as an open worker's is, and nothing is
/// asked or made.
#[test]
fn a_sealed_threads_project_the_member_would_refuse_is_never_asked() {
    let mut w = World::new();
    let client_a = w.project("Client A");
    seal(&mut w, &[&client_a], "Vault A");
    let launch = w.project("Spring launch");
    let sealed_hive = w.hive(&client_a);
    let sealed_worker = w.thread(Some(&client_a), "Clause review");
    let open_worker = w.thread(Some(&launch), "Print run");
    let sealed_helper = helper_of(&mut w, &sealed_worker, None, "Client A, the numbers");
    let open_straddler = helper_of(&mut w, &sealed_worker, Some(&launch), "Spring launch, from Client A");
    let sealed_straddler = helper_of(&mut w, &open_worker, Some(&client_a), "Client A, from the print run");

    let bad: [(&str, Value); 4] = [
        ("an empty name", json!({ "name": "   " })),
        ("a glyph that is no glyph", json!({ "name": "Acme merger", "icon": { "kind": "glyph", "glyph": "no-such-glyph" } })),
        ("its Hive's model", json!({ "name": "Acme merger", "hive": { "model": "some-model" } })),
        ("its workhorse's model", json!({ "name": "Acme merger", "workhorse": { "model": "some-model" } })),
    ];
    for (what, args) in &bad {
        let open = w.refused(World::agent(&open_worker), command("project.create", args.clone()));
        let expected_kind = match *what {
            "its Hive's model" | "its workhorse's model" => matches!(open, Rejected::MembersOnly { .. }),
            _ => matches!(open, Rejected::Invalid { .. }),
        };
        assert!(expected_kind, "open worker, {what}: {open:?}");
        for (who, by) in [
            ("sealed Hive", &sealed_hive),
            ("sealed worker", &sealed_worker),
            ("sealed helper outside projects", &sealed_helper),
            ("open straddler", &open_straddler),
            ("sealed straddler", &sealed_straddler),
        ] {
            let (asks, projects) = (w.store.all::<Ask>().unwrap().len(), w.store.all::<Project>().unwrap().len());
            let refused = w.refused(World::agent(by), command("project.create", args.clone()));
            assert_eq!(format!("{refused} | {refused:?}"), format!("{open} | {open:?}"), "{who}, {what}: refused apart from open work");
            assert_eq!(w.store.all::<Ask>().unwrap().len(), asks, "{who}, {what}: asked of the member");
            assert_eq!(w.store.all::<Project>().unwrap().len(), projects, "{who}, {what}: a project was made");
        }
    }
}

/// Two open projects, Home, and the helpers the own-project checks are
/// about: one outside projects working for a project's thread, and one
/// working for Home.
struct Sides {
    launch: ProjectId,
    office: ProjectId,
    home: ThreadId,
    home_helper: ThreadId,
    launch_worker: ThreadId,
    launch_helper: ThreadId,
    office_worker: ThreadId,
}

fn sides(w: &mut World) -> Sides {
    let launch = w.project("Spring launch");
    let office = w.project("Office move");
    let home = w.thread(None, "Setting up");
    let home_helper = helper_of(w, &home, None, "Errands for home");
    let launch_worker = w.thread(Some(&launch), "Print run");
    let launch_helper = helper_of(w, &launch_worker, None, "Errands for the print run");
    let office_worker = w.thread(Some(&office), "Boxes");
    assert!(w.store.find::<Thread>(launch_helper.as_str()).unwrap().unwrap().project.is_none(), "the premise: the helper is outside projects");
    Sides { launch, office, home, home_helper, launch_worker, launch_helper, office_worker }
}

fn filed(w: &mut World, project: &ProjectId, title: &str) -> ItemId {
    let outcome = w.outcome(project, &format!("{title}, its outcome"));
    w.file(w.member(), item_under(&outcome, title)).0
}

/// A hold the member sets on `items`, released by `releases`.
fn hold(w: &mut World, releases: Value, items: &[&ItemId]) -> HoldId {
    made(&w.ok(w.member(), command("hold.set", json!({ "reason": "Waiting on the landlord", "releases": releases, "items": items }))))
}

fn hold_state(w: &World, hold: &HoldId) -> HoldState {
    w.store.find::<Hold>(hold.as_str()).unwrap().expect("the hold is there").state
}

fn release(hold: &HoldId) -> Command {
    Command::HoldRelease(OnHold { hold: hold.clone() })
}

fn time() -> Value {
    json!({ "kind": "time", "at": 9_999_999_999_999i64 })
}

fn not_allowed(refused: &Rejected, what: &str) {
    assert!(matches!(refused, Rejected::NotAllowed { reason } if reason.contains("its own project only")), "{what}: {refused:?}");
}

/// Step 3 S3-1: a helper outside projects started under a project's
/// thread is that project's work, so it changes no other project's
/// outcome, item or hold, and changes its own project's as before. Home
/// and Home's helper are outside projects and still change both.
#[test]
fn a_projects_helper_outside_projects_is_held_to_that_project() {
    let mut w = World::new();
    let s = sides(&mut w);

    // Outcomes.
    let t = w.outcome(&s.office, "Boxes");
    let sibling = w.outcome(&s.office, "Signage");
    let parent = w.outcome(&s.office, "Floor plan");
    let before = outcomes(&w);
    for (name, cmd) in on_outcome(&s.office, &t, &sibling, &parent) {
        let refused = w.refused(World::agent(&s.launch_helper), cmd);
        not_allowed(&refused, &format!("the print run's helper → office: {name}"));
    }
    assert_eq!(outcomes(&w), before, "no office outcome changed");
    for (who, by, project) in [
        ("the print run's helper, its own project", &s.launch_helper, &s.launch),
        ("Home", &s.home, &s.office),
        ("Home's helper", &s.home_helper, &s.office),
    ] {
        let t = w.outcome(project, "First");
        let sibling = w.outcome(project, "Second");
        let parent = w.outcome(project, "Parent");
        for (name, cmd) in on_outcome(project, &t, &sibling, &parent) {
            if name == "outcome.resume" {
                w.ok(w.member(), command("outcome.park", json!({ "outcome": t })));
            }
            let sent = w.send(World::agent(by), cmd);
            assert!(sent.is_ok(), "{who}: {name}: {sent:?}");
        }
    }

    // Items: handed on, and a hold on one let go.
    let hand_on = |item: &ItemId| command("item.hold", json!({ "item": item, "holder": { "kind": "agent", "role": null } }));
    let office_item = filed(&mut w, &s.office, "Book the van");
    let office_hold = hold(&mut w, time(), &[&office_item]);
    let item_before = w.item(&office_item);
    not_allowed(&w.refused(World::agent(&s.launch_helper), hand_on(&office_item)), "the print run's helper → office item.hold");
    not_allowed(&w.refused(World::agent(&s.launch_helper), release(&office_hold)), "the print run's helper → office hold.release");
    assert_eq!(w.item(&office_item), item_before, "the office item is as it was");
    assert_eq!(hold_state(&w, &office_hold), HoldState::Active, "the office hold still holds");

    let launch_item = filed(&mut w, &s.launch, "Proof the poster");
    let launch_hold = hold(&mut w, time(), &[&launch_item]);
    w.ok(World::agent(&s.launch_helper), hand_on(&launch_item));
    w.ok(World::agent(&s.launch_helper), release(&launch_hold));
    assert_eq!(hold_state(&w, &launch_hold), HoldState::Released, "its own project's hold let go");

    // An item in no project that the helper owes is its project's work: the
    // print run's own thread changes it, the office's thread does not.
    let placeholder = w.outcome(&s.launch, "Unused");
    let mut owed = item_under(&placeholder, "Fetch the proofs");
    owed.outcome = None;
    owed.thread = Some(s.launch_helper.clone());
    let helpers: ItemId = w.file(w.member(), owed).0;
    assert!(w.item(&helpers).project.is_none(), "the premise: the helper's item is in no project");
    not_allowed(&w.refused(World::agent(&s.office_worker), hand_on(&helpers)), "office → the print run's helper's item");
    w.ok(World::agent(&s.launch_worker), hand_on(&helpers));

    for (who, by) in [("Home", &s.home), ("Home's helper", &s.home_helper)] {
        let item = filed(&mut w, &s.office, &format!("Label the boxes, for {who}"));
        let held = hold(&mut w, time(), &[&item]);
        w.ok(World::agent(by), hand_on(&item));
        w.ok(World::agent(by), release(&held));
        assert_eq!(hold_state(&w, &held), HoldState::Released, "{who}: let go");
    }
}

/// Step 3 S3-2: releasing a hold lets everything it holds go on, so a
/// thread of another project releases none whose items are not its own,
/// even when no item waits on it any more: one released by another
/// project's item, and one whose wait was taken off (`wait.remove`). The
/// holding project's own thread and Home still release each.
#[test]
fn a_hold_another_project_holds_is_not_let_go_by_its_releasing_item_or_a_cleared_wait() {
    let mut w = World::new();
    let s = sides(&mut w);

    // Each kind, made afresh for each caller: released by an office item
    // with its parked office item's wait taken off; released by a time
    // with the wait taken off; and parking a print-run item but released
    // by an office item (the releasing item alone is the office's).
    let kinds = |w: &mut World| -> Vec<(&'static str, HoldId)> {
        let parked = filed(w, &s.office, "Book the van");
        let releasing = filed(w, &s.office, "Sign the lease");
        let by_item = hold(w, json!({ "kind": "item", "item": releasing }), &[&parked]);
        let parked_too = filed(w, &s.office, "Order boxes");
        let cleared = hold(w, time(), &[&parked_too]);
        for (item, held) in [(&parked, &by_item), (&parked_too, &cleared)] {
            w.ok(w.member(), command("wait.remove", json!({ "waiter": { "kind": "item", "item": item }, "on": { "kind": "hold", "hold": held } })));
            assert!(w.item(item).open_waits().next().is_none(), "the premise: nothing waits on it");
            assert_eq!(hold_state(w, held), HoldState::Active, "the premise: it is still active");
        }
        let launch_item = filed(w, &s.launch, "Proof the poster");
        let office_releases = filed(w, &s.office, "Get the keys");
        let cross = hold(w, json!({ "kind": "item", "item": office_releases }), &[&launch_item]);
        vec![
            ("released by an office item, its wait taken off", by_item),
            ("released by a time, its wait taken off", cleared),
            ("parking a print-run item, released by an office item", cross),
        ]
    };

    for (what, held) in kinds(&mut w) {
        not_allowed(&w.refused(World::agent(&s.launch_worker), release(&held)), &format!("print run → {what}"));
        not_allowed(&w.refused(World::agent(&s.launch_helper), release(&held)), &format!("the print run's helper → {what}"));
        assert_eq!(hold_state(&w, &held), HoldState::Active, "{what}: still holds");
    }
    for (who, by) in [("the office's own thread", &s.office_worker), ("Home", &s.home)] {
        for (what, held) in kinds(&mut w) {
            if who == "the office's own thread" && what.starts_with("parking a print-run item") {
                // It parks an item of another project: not the office's to let go either.
                not_allowed(&w.refused(World::agent(by), release(&held)), &format!("{who} → {what}"));
                assert_eq!(hold_state(&w, &held), HoldState::Active, "{who}: {what}: still holds");
                continue;
            }
            w.ok(World::agent(by), release(&held));
            assert_eq!(hold_state(&w, &held), HoldState::Released, "{who}: {what}: let go");
        }
    }
}

// ------------------------------------------------ claiming by work project

fn claim(item: &ItemId) -> Command {
    Command::ItemClaim(ItemClaim { item: item.clone(), thread: None, lease: HOUR })
}

fn close_by_hand(item: &ItemId) -> Command {
    Command::ItemClose(ItemClose { retention_sources: Default::default(), item: item.clone(), proof: ProofOf::Manual { note: "Done".into() }, version: None, epoch: None, result: None, tags: Vec::new() })
}

fn snapshot(w: &World, item: &ItemId) -> Value {
    let mut row = serde_json::to_value(w.item(item)).unwrap();
    row["rev"] = Value::Null;
    row
}

/// Refused by a role (none here) as working in its own project only.
fn not_its_project_to_claim(refused: &Rejected, what: &str) {
    match refused {
        Rejected::RoleMayNot { role: None, reason } => assert!(reason.contains("works in its own project only"), "{what}: {reason}"),
        other => panic!("{what}: refused as {other:?}, not as a thread with no role working in its own project only"),
    }
}

/// Refused as not allowed, saying `says` and none of `not`.
fn closing_refused(refused: &Rejected, says: &str, not: &[&str], what: &str) {
    let Rejected::NotAllowed { reason } = refused else { panic!("{what}: refused as {refused:?}, not as not allowed") };
    assert!(reason.contains(says), "{what}: {reason:?} does not say {says:?}");
    for word in not {
        assert!(!reason.contains(word), "{what}: {reason:?} says {word:?}");
    }
}

const CLAIM_FIRST: &str = "claim it first";
const NOT_IN_PROJECT: &str = "this thread is not in its project";
const BY_ITS_HOLDER: &str = "closed by its holder";

/// An item in no project, under no outcome, owed by `owner`.
fn owed_by(w: &mut World, scratch: &ProjectId, owner: &ThreadId, title: &str) -> ItemId {
    let placeholder = w.outcome(scratch, &format!("{title}, a placeholder"));
    let mut file = item_under(&placeholder, title);
    file.outcome = None;
    file.thread = Some(owner.clone());
    let item = w.file(w.member(), file).0;
    assert!(w.item(&item).project.is_none(), "the premise: {title} is in no project");
    item
}

/// P2-R1: a helper outside projects started under a project's thread is
/// that project's work when it claims too (`may::pick_up`, by
/// `Reaching::own`), not only when it changes an item: it claims no other
/// project's item, whether held for no one or for agents of any role, nor
/// files one into another project with a claim, so it never holds a claim
/// that would let it change the item past the own-project guard. Moving
/// another project's item into its own stays refused.
#[test]
fn a_projects_helper_outside_projects_claims_no_other_projects_item() {
    let mut w = World::new();
    let s = sides(&mut w);

    let for_no_one = filed(&mut w, &s.office, "Book the van");
    let outcome = w.outcome(&s.office, "Packing");
    let mut for_agents = item_under(&outcome, "Tape the boxes");
    for_agents.holder = Some(Holder::Agent { role: None });
    let for_agents = w.file(w.member(), for_agents).0;
    assert_eq!(w.item(&for_agents).holder, Holder::Agent { role: None }, "the premise: held for agents of any role");
    for (what, item) in [("held for no one", &for_no_one), ("held for agents", &for_agents)] {
        let before = snapshot(&w, item);
        not_its_project_to_claim(&w.refused(World::agent(&s.launch_helper), claim(item)), &format!("the print run's helper → office item {what}: item.claim"));
        assert_eq!(snapshot(&w, item), before, "{what}: the office item is as it was");
        assert!(w.item(item).claim.is_none(), "{what}: still unclaimed");
    }

    let items = w.store.all::<Item>().unwrap().len();
    let mut file = item_under(&outcome, "Label the boxes");
    file.claim = Some(NewClaim { thread: None, lease: HOUR });
    not_its_project_to_claim(&w.refused(World::agent(&s.launch_helper), Command::ItemFile(file)), "the print run's helper → office item.file with a claim");
    assert_eq!(w.store.all::<Item>().unwrap().len(), items, "nothing was filed");

    let into_launch = w.outcome(&s.launch, "Posters");
    let before = snapshot(&w, &for_no_one);
    not_allowed(
        &w.refused(World::agent(&s.launch_helper), command("item.move", json!({ "item": for_no_one, "outcome": into_launch }))),
        "the print run's helper → office item.move into the print run",
    );
    assert_eq!(snapshot(&w, &for_no_one), before, "the office item stayed where it was");
}

/// `may_close_by_hand` reads the closer's and the item's projects by their
/// work, as `may::pick_up` does: the print run's helper is never told to
/// claim an office item, or a Home thread's item in no project, first; it
/// is told the office's is not its project's, and Home's is its holder's.
#[test]
fn a_projects_helper_is_told_to_claim_first_only_what_it_may_claim() {
    let mut w = World::new();
    let s = sides(&mut w);

    let office_item = filed(&mut w, &s.office, "Book the van");
    let before = snapshot(&w, &office_item);
    closing_refused(
        &w.refused(World::agent(&s.launch_helper), close_by_hand(&office_item)),
        NOT_IN_PROJECT,
        &[CLAIM_FIRST],
        "the print run's helper closing an office item by hand",
    );
    assert_eq!(snapshot(&w, &office_item), before, "the office item is as it was");

    let homes = owed_by(&mut w, &s.office, &s.home, "Water the plants");
    let before = snapshot(&w, &homes);
    not_its_project_to_claim(&w.refused(World::agent(&s.launch_helper), claim(&homes)), "the print run's helper → Home's item: item.claim");
    closing_refused(
        &w.refused(World::agent(&s.launch_helper), close_by_hand(&homes)),
        BY_ITS_HOLDER,
        &[CLAIM_FIRST, NOT_IN_PROJECT],
        "the print run's helper closing Home's item by hand",
    );
    assert_eq!(snapshot(&w, &homes), before, "Home's item is as it was");
}

/// The same project's work claims and closes alike, and the other way
/// round (`b5ea0ad56`): the print run's helper claims its project's item;
/// the print run's own thread, whose role is scoped to the project, claims
/// an item in no project the helper owes; the office's thread claims
/// neither and is told the helper's item is not in its project.
#[test]
fn a_projects_thread_and_its_helper_claim_and_close_each_others_work() {
    let mut w = World::new();
    let s = sides(&mut w);

    let launch_item = filed(&mut w, &s.launch, "Proof the poster");
    closing_refused(
        &w.refused(World::agent(&s.launch_helper), close_by_hand(&launch_item)),
        CLAIM_FIRST,
        &[],
        "the print run's helper closing its project's unclaimed item",
    );
    w.ok(World::agent(&s.launch_helper), claim(&launch_item));
    w.ok(World::agent(&s.launch_helper), close_by_hand(&launch_item));
    assert_eq!(w.item(&launch_item).state, ItemState::Closed, "the print run's helper closed its project's item");

    let helpers = owed_by(&mut w, &s.launch, &s.launch_helper, "Fetch the proofs");
    let before = snapshot(&w, &helpers);
    not_its_project_to_claim_by_role(&w.refused(World::agent(&s.office_worker), claim(&helpers)), "office → the print run's helper's item: item.claim");
    closing_refused(
        &w.refused(World::agent(&s.office_worker), close_by_hand(&helpers)),
        NOT_IN_PROJECT,
        &[CLAIM_FIRST],
        "office closing the print run's helper's item by hand",
    );
    assert_eq!(snapshot(&w, &helpers), before, "the helper's item is as it was");

    closing_refused(
        &w.refused(World::agent(&s.launch_worker), close_by_hand(&helpers)),
        CLAIM_FIRST,
        &[],
        "the print run closing its helper's unclaimed item",
    );
    w.ok(World::agent(&s.launch_worker), claim(&helpers));
    assert_eq!(w.item(&helpers).claim.as_ref().map(|c| &c.thread), Some(&s.launch_worker), "the print run holds the claim");
    w.ok(World::agent(&s.launch_worker), close_by_hand(&helpers));
    assert_eq!(w.item(&helpers).state, ItemState::Closed, "the print run closed its helper's item");
}

/// Refused by the thread's role as working in its own project only.
fn not_its_project_to_claim_by_role(refused: &Rejected, what: &str) {
    match refused {
        Rejected::RoleMayNot { reason, .. } => assert!(reason.contains("works in its own project only"), "{what}: {reason}"),
        other => panic!("{what}: refused as {other:?}, not by its role"),
    }
}

/// Home and Home's helper are outside projects: they are told to claim an
/// open project's item first, and claim and close it.
#[test]
fn home_and_homes_helper_still_claim_and_close_an_open_projects_item() {
    let mut w = World::new();
    let s = sides(&mut w);
    for (who, by) in [("Home", &s.home), ("Home's helper", &s.home_helper)] {
        let item = filed(&mut w, &s.office, &format!("Book the van, for {who}"));
        closing_refused(&w.refused(World::agent(by), close_by_hand(&item)), CLAIM_FIRST, &[], &format!("{who} closing an unclaimed office item"));
        w.ok(World::agent(by), claim(&item));
        w.ok(World::agent(by), close_by_hand(&item));
        assert_eq!(w.item(&item).state, ItemState::Closed, "{who}: closed the office item");
    }
}

/// Only a thread is held to a project on `hold.release`: the member and the
/// hub let go of any hold, whatever items wait on it or release it.
#[test]
fn the_member_and_the_hub_still_let_go_of_any_hold() {
    let mut w = World::new();
    let s = sides(&mut w);
    let parked = filed(&mut w, &s.launch, "Proof the poster");
    let releasing = filed(&mut w, &s.office, "Get the keys");
    let by_member = hold(&mut w, json!({ "kind": "item", "item": releasing }), &[&parked]);
    w.ok(w.member(), release(&by_member));
    assert_eq!(hold_state(&w, &by_member), HoldState::Released, "the member let go");

    let parked = filed(&mut w, &s.office, "Order boxes");
    let by_hub = hold(&mut w, time(), &[&parked]);
    let sent = w.hub(release(&by_hub));
    assert!(sent.is_ok(), "the hub: {sent:?}");
    assert_eq!(hold_state(&w, &by_hub), HoldState::Released, "the hub let go");
}

/// Review 1 P2-1: only a thread `may::pick_up` lets claim the item is told
/// to claim it first. One of the item's own work whose role keeps it from
/// the item is told the holder closes it, and not that it is outside the
/// item's project: (a) the print run's helper, with no role, on a print-run
/// item held for the project's workhorses; (b) the print run's own thread
/// on an item in no project its helper owes, held for a workspace role.
#[test]
fn a_thread_its_role_keeps_from_the_item_is_not_told_to_claim_it_first() {
    let mut w = World::new();
    let s = sides(&mut w);

    let workhorse = w.project_role(&s.launch, ProjectRole::Workhorse);
    let outcome = w.outcome(&s.launch, "Posters");
    let mut for_workhorses = item_under(&outcome, "Hang the posters");
    for_workhorses.holder = Some(Holder::Agent { role: Some(workhorse.clone()) });
    // Left for Hive to place, so the hub starts no workhorse on it.
    for_workhorses.auto_dispatch = Some(false);
    let for_workhorses = w.file(w.member(), for_workhorses).0;
    let row = w.item(&for_workhorses);
    assert!(row.holder == Holder::Agent { role: Some(workhorse) } && row.claim.is_none(), "the premise: held for the print run's workhorses, unclaimed: {row:?}");
    let before = snapshot(&w, &for_workhorses);
    closing_refused(
        &w.refused(World::agent(&s.launch_helper), close_by_hand(&for_workhorses)),
        BY_ITS_HOLDER,
        &[CLAIM_FIRST, NOT_IN_PROJECT],
        "(a) the print run's helper closing a print-run item held for workhorses",
    );
    assert!(w.refused(World::agent(&s.launch_helper), claim(&for_workhorses)).to_string().contains("may not claim it"), "(a) the premise: its role keeps it from the item");
    assert_eq!(snapshot(&w, &for_workhorses), before, "(a) the item is as it was");

    let writer = w.role("writer", |_| {});
    let placeholder = w.outcome(&s.launch, "Notes, a placeholder");
    let mut for_writers = item_under(&placeholder, "Write the caption");
    for_writers.outcome = None;
    for_writers.thread = Some(s.launch_helper.clone());
    for_writers.holder = Some(Holder::Agent { role: Some(writer.clone()) });
    for_writers.auto_dispatch = Some(false);
    let for_writers = w.file(w.member(), for_writers).0;
    let row = w.item(&for_writers);
    assert!(row.project.is_none() && row.holder == Holder::Agent { role: Some(writer) } && row.claim.is_none(), "the premise: in no project, held for writers, unclaimed: {row:?}");
    let before = snapshot(&w, &for_writers);
    closing_refused(
        &w.refused(World::agent(&s.launch_worker), close_by_hand(&for_writers)),
        BY_ITS_HOLDER,
        &[CLAIM_FIRST, NOT_IN_PROJECT],
        "(b) the print run closing its helper's item held for writers",
    );
    assert!(w.refused(World::agent(&s.launch_worker), claim(&for_writers)).to_string().contains("may not claim it"), "(b) the premise: its role keeps it from the item");
    assert_eq!(snapshot(&w, &for_writers), before, "(b) the item is as it was");
}

/// Review 1 M2 (i): a helper outside projects that `thread.create` makes
/// under the print run's thread with `claim_item` on Home's item in no
/// project shares "no project" with the item, so only `may::pick_up`, by
/// its work, stops it: the create is refused and nothing is made.
#[test]
fn a_new_helper_of_a_project_never_claims_homes_item_as_it_is_made() {
    let mut w = World::new();
    let s = sides(&mut w);
    let homes = owed_by(&mut w, &s.office, &s.home, "Water the plants");
    let before = snapshot(&w, &homes);
    let threads = w.store.all::<Thread>().unwrap().len();

    let mut create = new_thread(None, "More errands for the print run");
    create.parent = Some(ThreadParent { thread: s.launch_worker.clone(), parent_as: ParentAs::Helper });
    create.claim_item = Some(homes.clone());
    not_its_project_to_claim(&w.refused(w.member(), Command::ThreadCreate(create)), "a new helper of the print run claiming Home's item");
    assert_eq!(w.store.all::<Thread>().unwrap().len(), threads, "no thread was made");
    assert_eq!(snapshot(&w, &homes), before, "Home's item is as it was, unclaimed");
}

/// Review 1 M2 (ii): a claim is renewed only while the claimant's work is
/// the item's project. Once the print-run thread its helper works for moves
/// to the office (one in a workspace role: a project's own role stays with
/// its project), the helper's work is the office's, and its claim on a
/// print-run item is not renewed.
#[test]
fn a_helpers_claim_is_not_renewed_once_its_work_moves_to_another_project() {
    let mut w = World::new();
    let s = sides(&mut w);
    let roving = w.role("Roving hand", |_| {});
    let mover = w.thread_in(&s.launch, &roving, "Print run, roving");
    let helper = helper_of(&mut w, &mover, None, "Errands for the roving hand");
    let launch_item = filed(&mut w, &s.launch, "Proof the poster");
    w.ok(World::agent(&helper), claim(&launch_item));
    w.ok(World::agent(&helper), Command::ItemRenew(ItemClaim { item: launch_item.clone(), thread: None, lease: HOUR }));

    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: mover.clone(), project: Some(s.office.clone()) }));
    assert_eq!(w.store.find::<Thread>(mover.as_str()).unwrap().unwrap().project, Some(s.office.clone()), "the premise: the roving thread is the office's now");
    assert_eq!(w.item(&launch_item).claim.as_ref().map(|c| &c.thread), Some(&helper), "the premise: the helper still holds the claim");
    let before = snapshot(&w, &launch_item);
    not_its_project_to_claim(
        &w.refused(World::agent(&helper), Command::ItemRenew(ItemClaim { item: launch_item.clone(), thread: None, lease: HOUR })),
        "the moved helper renewing its print-run claim",
    );
    assert_eq!(snapshot(&w, &launch_item), before, "the claim is as it was, not renewed");
}

/// Review 1 M2 (iii): a helper outside projects with a workspace role,
/// started under the print run's thread, is the print run's work: its role
/// refuses it another project's item.
#[test]
fn a_projects_helper_with_a_workspace_role_claims_no_other_projects_item() {
    let mut w = World::new();
    let s = sides(&mut w);
    let errands = w.role("errand runner", |_| {});
    let mut create = new_thread(None, "Errands with a role");
    create.parent = Some(ThreadParent { thread: s.launch_worker.clone(), parent_as: ParentAs::Helper });
    create.role = Some(errands.clone());
    // The hub starts it for the print run's thread: a member names no role.
    create.origin = Some(ThreadOrigin::Thread { thread: s.launch_worker.clone() });
    let helper: ThreadId = made(&w.hub(Command::ThreadCreate(create)).expect("the hub starts the helper"));
    let row = w.store.find::<Thread>(helper.as_str()).unwrap().unwrap();
    assert!(row.project.is_none() && row.role.as_ref() == Some(&errands), "the premise: outside projects, in a workspace role: {row:?}");

    let office_item = filed(&mut w, &s.office, "Book the van");
    let before = snapshot(&w, &office_item);
    match w.refused(World::agent(&helper), claim(&office_item)) {
        Rejected::RoleMayNot { role: Some(role), reason } => {
            assert_eq!(role, errands, "refused by its own role");
            assert!(reason.contains("works in its own project only"), "{reason}");
        }
        other => panic!("refused as {other:?}, not by its workspace role"),
    }
    assert_eq!(snapshot(&w, &office_item), before, "the office item is as it was");
}
