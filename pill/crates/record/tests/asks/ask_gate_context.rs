//! Which project's gates an ask (`ask.raise`) or an item (`item.file`) may
//! name, and what it is told when it may not.
//!
//! An ask is judged by the gates of the project it is placed in: its item's,
//! else its thread's. One in no project (a Home thread's, or one of a thread
//! that straddles a sealed wall, which speaks for no project) knows only the
//! built-in gates, and its refusal says it has no project and how to give it
//! one, never that the gate is not "the project's". An item in no project is
//! told the same.
//!
//! Run with `cargo test -p pill-record --test asks ask_gate_context::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

/// A gate only the project that sets it has.
const CUSTOM: &str = "money_secret";
/// A gate no project here has.
const UNKNOWN: &str = "moon_landing";

/// A project whose gates are the built-in ones and [`CUSTOM`], decided by
/// `decides`.
fn gated_project(w: &mut World, name: &str, decides: Decides) -> ProjectId {
    let project = w.project(name);
    let mut gates = default_gates();
    gates.push(Gate { name: CUSTOM.into(), decides });
    w.ok(w.member(), Command::ProjectSetGates(ProjectSetGates { project: project.clone(), gates }));
    project
}

/// An approval on `gate`, naming `item`, raised by a thread for itself.
fn ask(item: Option<&ItemId>, gate: &str) -> Command {
    ask_for(None, item, gate)
}

/// [`ask`], raised for `thread` when one is named.
fn ask_for(thread: Option<&ThreadId>, item: Option<&ItemId>, gate: &str) -> Command {
    Command::AskRaise(AskRaise {
        deliverables: Vec::new(),
        retention_sources: Default::default(),
        kept_media: Vec::new(),
        project: None,
        id: None,
        item: item.cloned(),
        thread: thread.cloned(),
        to: None,
        title: "Use the payment key?".into(),
        attachments: Vec::new(),
        blocking: false,
        gate: Some(gate.into()),
        gates: Vec::new(),
        parts: vec![serde_json::from_value(PartKind::Approve.example()).expect("an example is a part")],
        together: false,
        brief: Brief { context: "A thread asks so its work can go on: this ask is a test fixture.".into(), ..Default::default() },
        blocks: Vec::new(),
    })
}

fn raised(w: &mut World, by: &ThreadId, item: Option<&ItemId>, gate: &str) -> Ask {
    let id: AskId = made(&w.ok(World::agent(by), ask(item, gate)));
    w.ask(&id)
}

/// Why a command is refused, which must be as `Rejected::Invalid`.
fn invalid(w: &mut World, by: &ThreadId, command: Command) -> String {
    match w.refused(World::agent(by), command) {
        Rejected::Invalid { reason } => reason,
        other => panic!("refused as {other:?}, not as invalid"),
    }
}

/// The refusal for a gate the project does not have.
fn not_the_projects(why: &str, gate: &str) {
    assert_eq!(why, format!("`{gate}` is not one of the project's gates"));
}

/// The refusal for a gate named with no project: it names the gate and every
/// built-in one, and says nothing of "the project's gates".
fn no_project(why: &str, gate: &str, says: &[&str]) {
    assert!(!why.contains("is not one of the project's gates"), "there is no project to speak of: {why}");
    for word in says.iter().copied().chain([gate]).chain(BUILT_IN_GATES) {
        assert!(why.contains(word), "it says `{word}`: {why}");
    }
}

const ASK_SAYS: &[&str] = &["no project context", "pass an `item` of that project", "from a thread in it"];

#[test]
fn a_home_threads_ask_with_no_item_is_told_it_has_no_project() {
    let mut w = World::new();
    gated_project(&mut w, "Exchange", Decides::Ask { member: None });
    let home = w.thread(None, "Pay the invoice");

    let why = invalid(&mut w, &home, ask(None, CUSTOM));
    no_project(&why, CUSTOM, ASK_SAYS);
    assert!(w.store.all::<Ask>().unwrap().is_empty(), "nothing is raised");
}

#[test]
fn a_home_threads_ask_about_a_projects_item_is_judged_by_that_projects_gates() {
    let mut w = World::new();
    let exchange = gated_project(&mut w, "Exchange", Decides::Ask { member: None });
    let outcome = w.outcome(&exchange, "Payouts");
    let (item, _) = w.file(w.member(), item_under(&outcome, "Rotate the payout key"));
    let home = w.thread(None, "Pay the invoice");

    let kept = raised(&mut w, &home, Some(&item), CUSTOM);
    assert_eq!((kept.project.as_ref(), kept.gate.as_deref()), (Some(&exchange), Some(CUSTOM)));

    not_the_projects(&invalid(&mut w, &home, ask(Some(&item), UNKNOWN)), UNKNOWN);
}

#[test]
fn a_home_threads_ask_takes_a_built_in_gate() {
    let mut w = World::new();
    let home = w.thread(None, "Pay the invoice");
    for gate in BUILT_IN_GATES {
        let kept = raised(&mut w, &home, None, gate);
        assert_eq!((kept.project, kept.gate.as_deref()), (None, Some(gate)));
    }
}

/// With no item, its thread's project judges it; an item of another project
/// wins over the thread's, and that project's gates alone judge it.
#[test]
fn a_project_threads_ask_is_judged_by_its_own_projects_gates() {
    let mut w = World::new();
    let exchange = gated_project(&mut w, "Exchange", Decides::Ask { member: None });
    let thread = w.thread(Some(&exchange), "Rotate the payout key");

    let kept = raised(&mut w, &thread, None, CUSTOM);
    assert_eq!((kept.project.as_ref(), kept.gate.as_deref()), (Some(&exchange), Some(CUSTOM)));
    assert_eq!(kept.for_hive, None, "the member decides this gate");
    raised(&mut w, &thread, None, "outside");
    not_the_projects(&invalid(&mut w, &thread, ask(None, UNKNOWN)), UNKNOWN);

    let site = w.project("Site");
    let outcome = w.outcome(&site, "The site");
    let (item, _) = w.file(w.member(), item_under(&outcome, "Ship the page"));
    not_the_projects(&invalid(&mut w, &thread, ask(Some(&item), CUSTOM)), CUSTOM);
}

/// A gate the project hands to its Hive goes to that Hive when a thread of
/// the project names it with no item, as it does with one.
#[test]
fn a_projects_own_gate_named_with_no_item_goes_to_who_decides_it() {
    let mut w = World::new();
    let exchange = gated_project(&mut w, "Exchange", Decides::Hive);
    w.hive(&exchange);
    let thread = w.thread(Some(&exchange), "Rotate the payout key");

    let kept = raised(&mut w, &thread, None, CUSTOM);
    assert!(kept.for_hive.is_some(), "Hive decides this gate: {kept:?}");
}

/// A sealed project that hands every gate, [`CUSTOM`] too, to its Hive.
fn sealed_project(w: &mut World) -> ProjectId {
    let sealed = w.project("Client A");
    let mut gates = default_gates();
    gates.push(Gate { name: CUSTOM.into(), decides: Decides::Hive });
    for gate in &mut gates {
        gate.decides = Decides::Hive;
    }
    w.ok(w.member(), Command::ProjectSetGates(ProjectSetGates { project: sealed.clone(), gates }));
    w.hive(&sealed);
    let vault: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Clients".into(), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: sealed.clone(), compartment: Some(vault) }));
    sealed
}

/// A helper of `parent` in `project`, started by the member, and whether it
/// straddles a sealed wall.
fn helper_of(w: &mut World, parent: &ThreadId, project: &ProjectId) -> (ThreadId, bool) {
    let mut create = new_thread(Some(project), "Look up the key");
    create.parent = Some(ThreadParent { thread: parent.clone(), parent_as: ParentAs::Helper });
    let helper: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(create)));
    let row = w.store.find::<Thread>(helper.as_str()).unwrap().unwrap();
    assert_eq!(row.project.as_ref(), Some(project), "the premise: it is in the project");
    let straddles = w.store.straddles(&row).unwrap();
    (helper, straddles)
}

/// `by`, asking for `thread` (itself when none), is told of a gate the
/// sealed project has what it is told of one it has not, and what a thread
/// in no project is told.
fn tells_nothing(w: &mut World, by: &ThreadId, thread: Option<&ThreadId>) {
    let home = w.thread(None, "Water the plants");
    let had = invalid(w, by, ask_for(thread, None, CUSTOM));
    no_project(&had, CUSTOM, ASK_SAYS);
    let not_had = invalid(w, by, ask_for(thread, None, UNKNOWN));
    assert_eq!(had.replace(CUSTOM, "<gate>"), not_had.replace(UNKNOWN, "<gate>"), "a gate the sealed project has reads apart from one it has not");
    assert_eq!(had, invalid(w, &home, ask(None, CUSTOM)), "it reads apart from a thread in no project");
}

/// A sealed project's thread under an open project's straddles the wall: the
/// refusal tells it nothing of the sealed project's gates, nor does who is
/// asked, as a built-in gate that project hands to its Hive still asks the
/// member.
#[test]
fn a_straddlers_ask_tells_nothing_of_the_sealed_projects_gates() {
    let mut w = World::new();
    let sealed = sealed_project(&mut w);
    let launch = w.project("Spring launch");
    let open_root = w.thread(Some(&launch), "Book the print run");
    let (straddler, straddles) = helper_of(&mut w, &open_root, &sealed);
    assert!(straddles, "the premise: it straddles the wall");

    tells_nothing(&mut w, &straddler, None);
    let kept = raised(&mut w, &straddler, None, "outside");
    assert_eq!((kept.project, kept.for_hive), (None, None), "it is the member's, in no project");

    // Wholly inside the wall, the sealed project's own thread names its gate.
    let inside = w.thread(Some(&sealed), "Rotate the key");
    assert_eq!(raised(&mut w, &inside, None, CUSTOM).project, Some(sealed));
}

/// A Home thread may ask for a helper of its own in a sealed project, whose
/// work it does not see: it is told nothing of that project's gates either.
/// The helper, wholly inside the wall, names them for itself.
#[test]
fn an_open_threads_ask_for_its_sealed_helper_tells_nothing_of_the_gates() {
    let mut w = World::new();
    let sealed = sealed_project(&mut w);
    let home = w.thread(None, "Pay the invoice");
    let (helper, straddles) = helper_of(&mut w, &home, &sealed);
    assert!(!straddles, "the premise: it is wholly inside the wall");

    tells_nothing(&mut w, &home, Some(&helper));
    let kept: AskId = made(&w.ok(World::agent(&home), ask_for(Some(&helper), None, "outside")));
    assert_eq!(w.ask(&kept).for_hive, None, "who is asked tells nothing of who decides it there");

    assert_eq!(raised(&mut w, &helper, None, CUSTOM).project, Some(sealed));
}

/// A thread asking for a helper of its own project is judged by its gates.
#[test]
fn a_project_threads_ask_for_its_helper_is_judged_by_their_projects_gates() {
    let mut w = World::new();
    let exchange = gated_project(&mut w, "Exchange", Decides::Ask { member: None });
    let thread = w.thread(Some(&exchange), "Rotate the payout key");
    let (helper, _) = helper_of(&mut w, &thread, &exchange);

    let kept: AskId = made(&w.ok(World::agent(&thread), ask_for(Some(&helper), None, CUSTOM)));
    assert_eq!(w.ask(&kept).project, Some(exchange));
    not_the_projects(&invalid(&mut w, &thread, ask_for(Some(&helper), None, UNKNOWN)), UNKNOWN);
}

#[test]
fn an_item_in_no_project_is_told_it_has_none() {
    let mut w = World::new();
    let exchange = gated_project(&mut w, "Exchange", Decides::Ask { member: None });
    let outcome = w.outcome(&exchange, "Payouts");
    let home = w.thread(None, "Pay the invoice");
    let owed = |gate: &str| {
        let mut file = item_under(&outcome, "Pay the invoice");
        file.outcome = None;
        file.thread = Some(home.clone());
        file.gate = vec![gate.into()];
        Command::ItemFile(file)
    };

    let why = invalid(&mut w, &home, owed(CUSTOM));
    no_project(&why, CUSTOM, &["this item has no project", "leave out `thread` and pass that `project`, or pass an `outcome` of it"]);
    assert!(w.store.all::<Item>().unwrap().is_empty(), "nothing is filed");
    w.ok(World::agent(&home), owed("outside"));

    // Each way out it names works: the project with no `thread`, and an
    // outcome of the project with the `thread` still named.
    let mut by_project = item_under(&outcome, "Pay the invoice from the project");
    by_project.outcome = None;
    by_project.project = Some(exchange.clone());
    by_project.gate = vec![CUSTOM.into()];
    let mut by_outcome = item_under(&outcome, "Pay the invoice under its outcome");
    by_outcome.thread = Some(home.clone());
    by_outcome.gate = vec![CUSTOM.into()];
    for file in [by_project, by_outcome] {
        let (item, _) = w.file(World::agent(&home), file);
        let row = w.item(&item);
        assert_eq!((row.project.as_ref(), row.gate), (Some(&exchange), vec![CUSTOM.to_owned()]));
    }

    // In a project, the project's gates judge it, as before.
    let mut file = item_under(&outcome, "Rotate the payout key");
    file.gate = vec![CUSTOM.into()];
    w.file(w.member(), file.clone());
    file.gate = vec![UNKNOWN.into()];
    match w.refused(w.member(), Command::ItemFile(file)) {
        Rejected::Invalid { reason } => not_the_projects(&reason, UNKNOWN),
        other => panic!("refused as {other:?}, not as invalid"),
    }
}
