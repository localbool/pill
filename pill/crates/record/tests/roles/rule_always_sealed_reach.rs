//! An approval answered `always` on an ask a thread with a sealed reach
//! raised is never the workspace's standing approval.
//!
//! A helper outside projects under a sealed project's thread raises an ask
//! with no project of its own. Its `always` used to fall through to the
//! workspace, so the standing approval covered every open thread and
//! withdrew open asks on the same gate across the wall. Now it is the
//! sealed project's. Where no one sealed project keeps it (an open
//! project's thread under a sealed root, or a project-less helper below
//! one; two sealed projects in one chain; an ask naming an item of another
//! project than the sealed one) the answer is refused, and nothing is made.
//! An ask whose thread has been removed takes no `always` either, whatever
//! project its item is in.
//!
//! `itm_01M9NBJNP5JE3CGXJ296BEY8PY` (`#8893` N2).
//!
//! `itm_01M9T7RPK0KP0JV885TBB1G5BS` (`#12307` N1/N3): a thread with a
//! project of its own that straddles the wall (an open project's thread
//! under a sealed root, a sealed project's thread under an open root, two
//! sealed projects in one chain) holds no project's standing rule nor the
//! workspace's, no gate hands it anything, and its sends are keyed
//! `sealed`. A helper whose parent was removed (a swept hidden worker) is
//! still read through the removed row; one whose parent is not there at
//! all fails closed the same way a straddler does.
//!
//! Run with `cargo test -p pill-record --test roles rule_always_sealed_reach::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::RecordStore;

const GATE: &str = "outside";

/// A sealed compartment holding `projects`.
fn seal(w: &mut World, projects: &[&ProjectId], name: &str) {
    let vault: CompartmentId = made(&w.ok(
        w.member(),
        Command::CompartmentCreate(CompartmentCreate { id: None, name: name.into(), sealed: true }),
    ));
    for project in projects {
        w.ok(
            w.member(),
            Command::ProjectSetCompartment(ProjectSetCompartment {
                project: (*project).clone(),
                compartment: Some(vault.clone()),
            }),
        );
    }
}

/// A helper of `parent`, started by the member, in `project` or outside any.
fn helper_of(w: &mut World, parent: &ThreadId, project: Option<&ProjectId>, title: &str) -> ThreadId {
    let mut create = new_thread(project, title);
    create.parent = Some(ThreadParent { thread: parent.clone(), parent_as: ParentAs::Helper });
    made(&w.ok(w.member(), Command::ThreadCreate(create)))
}

/// What the reducer says when no one project's scope keeps the approval.
const STRADDLES: &str = "`always` cannot pick one safe scope here: the thread that asked reaches across a sealed compartment's wall; answer `yes` instead";
/// What it says when the thread that asked has been removed.
const THREAD_GONE: &str = "`always` cannot add a standing approval: the thread that asked is gone; answer `yes` instead";

fn part(kind: PartKind) -> NewPart {
    serde_json::from_value(kind.example()).expect("an example is a part")
}

/// An ask on [`GATE`] for `thread`, naming `item`, raised by `by`.
fn raise_with(w: &mut World, by: Actor, thread: &ThreadId, item: Option<&ItemId>, parts: Vec<NewPart>) -> AskId {
    let ask = AskRaise {
        deliverables: Vec::new(),
        retention_sources: Default::default(),
        kept_media: Vec::new(),
        project: None,
        id: None,
        item: item.cloned(),
        thread: Some(thread.clone()),
        to: None,
        title: "Post the roster to the notice board?".into(),
        attachments: Vec::new(),
        blocking: false,
        gate: Some(GATE.into()),
        gates: Vec::new(),
        parts,
        together: false,
        brief: Brief { context: "A thread asks so its work can go on: this ask is a test fixture.".into(), ..Default::default() },
        blocks: Vec::new(),
    };
    made(&w.ok(by, Command::AskRaise(ask)))
}

/// An approval on [`GATE`], raised by `thread`.
fn raise(w: &mut World, thread: &ThreadId) -> AskId {
    raise_with(w, World::agent(thread), thread, None, vec![part(PartKind::Approve)])
}

/// An approval on [`GATE`] for `thread` naming `item`, raised by the member:
/// a thread names no item kept behind another compartment's wall
/// (`sealed_item_commands_guard`), so a member's ask is how one gets here.
fn raise_naming(w: &mut World, thread: &ThreadId, item: &ItemId) -> AskId {
    let member = w.member();
    raise_with(w, member, thread, Some(item), vec![part(PartKind::Approve)])
}

fn answer_on(ask: &AskId, part: &str, value: AnswerValue) -> Command {
    Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(),
        ask: ask.clone(),
        part: part.into(),
        value,
        through: "the desktop client".into(),
        note: String::new(),
        expect_rev: None,
    })
}

fn always_on(ask: &AskId, part: &str) -> Command {
    answer_on(ask, part, AnswerValue::Always { limits: Limits::default() })
}

fn always(ask: &AskId) -> Command {
    always_on(ask, "p1")
}

/// An item of `project`, filed by the member.
fn item_in(w: &mut World, project: &ProjectId, title: &str) -> ItemId {
    let outcome = w.outcome(project, title);
    match w.ok(w.member(), Command::ItemFile(item_under(&outcome, title))).output {
        Output::Filed { item, .. } => item,
        other => panic!("not filed: {other:?}"),
    }
}

/// The active rules' scopes.
fn active(w: &World) -> Vec<Scope> {
    w.store
        .all::<Rule>()
        .unwrap()
        .into_iter()
        .filter(|r| r.state == RuleState::Active)
        .map(|r| r.scope)
        .collect()
}

/// The standing approvals on [`GATE`] that cover `thread` now.
fn covers(w: &World, thread: &ThreadId) -> Vec<RuleId> {
    w.store
        .standing_for(thread, GATE, None, w.now)
        .unwrap()
        .into_iter()
        .map(|covered| covered.rule.id)
        .collect()
}

/// The rule `ask`'s `always` made.
fn rule_of(w: &World, ask: &AskId) -> Rule {
    w.store
        .all::<Rule>()
        .unwrap()
        .into_iter()
        .find(|r| r.origin.said_in == Some(SaidIn::Ask { ask: ask.clone() }))
        .expect("the always made a rule")
}

struct Walls {
    /// Sealed.
    client_a: ProjectId,
    /// Open.
    launch: ProjectId,
}

fn walls(w: &mut World) -> Walls {
    let client_a = w.project("Client A");
    seal(w, &[&client_a], "Clients");
    let launch = w.project("Spring launch");
    w.hive(&client_a);
    w.hive(&launch);
    Walls { client_a, launch }
}

/// `always` on a project-less helper of a sealed project's thread is that
/// sealed project's standing approval: it settles a peer's ask in the
/// sealed project and covers the peer, and leaves an open project's thread
/// and a Home thread as they were, their asks open and uncovered. Taking
/// the answer back takes the rule with it.
#[test]
fn a_projectless_helper_under_a_sealed_root_gets_the_sealed_project() {
    let mut w = World::new();
    let Walls { client_a, launch } = walls(&mut w);
    let sealed_root = w.thread(Some(&client_a), "Clause review");
    let peer = w.thread(Some(&client_a), "Clause redlines");
    let open = w.thread(Some(&launch), "Print run");
    let home = w.thread(None, "Errands");
    let helper = helper_of(&mut w, &sealed_root, None, "Errands for Client A");
    assert_eq!(w.store.find::<Thread>(helper.as_str()).unwrap().unwrap().project, None);

    let ask = raise(&mut w, &helper);
    let peer_ask = raise(&mut w, &peer);
    let open_ask = raise(&mut w, &open);
    let home_ask = raise(&mut w, &home);

    let applied = w.ok(w.member(), always(&ask));
    assert_eq!(events_of(&applied.events, EventKind::RuleAdded).len(), 1);
    let rule = rule_of(&w, &ask);
    assert_eq!(rule.scope, Scope::Project { project: client_a.clone() }, "never the workspace's");
    assert_eq!(w.ask(&ask).state, AskState::Answered);

    // The sealed peer's ask is settled by it, and the peer is covered.
    let settled = w.ask(&peer_ask);
    assert_eq!(settled.state, AskState::Withdrawn);
    assert_eq!(settled.withdrawn.unwrap().rule, Some(rule.id.clone()));
    assert_eq!(covers(&w, &peer), vec![rule.id.clone()]);
    // Nothing across the wall is.
    assert_eq!(w.ask(&open_ask).state, AskState::Open);
    assert_eq!(w.ask(&home_ask).state, AskState::Open);
    assert!(covers(&w, &open).is_empty());
    assert!(covers(&w, &home).is_empty());

    // Taking the `always` back takes its rule with it.
    w.ok(w.member(), Command::AskTakeBack(AskTakeBack { ask: ask.clone(), part: "p1".into() }));
    assert!(active(&w).is_empty());
    assert_eq!(w.ask(&ask).state, AskState::Open);
    assert!(covers(&w, &peer).is_empty());
}

/// A chain of project-less helpers under a sealed root reads as the sealed
/// root's project however deep it goes.
#[test]
fn a_projectless_chain_under_a_sealed_root_gets_the_sealed_project() {
    let mut w = World::new();
    let Walls { client_a, launch } = walls(&mut w);
    let sealed_root = w.thread(Some(&client_a), "Clause review");
    let child = helper_of(&mut w, &sealed_root, None, "Errands for Client A");
    let grandchild = helper_of(&mut w, &child, None, "One errand for Client A");
    let open = w.thread(Some(&launch), "Print run");
    let open_ask = raise(&mut w, &open);

    let ask = raise(&mut w, &grandchild);
    w.ok(w.member(), always(&ask));
    assert_eq!(rule_of(&w, &ask).scope, Scope::Project { project: client_a });
    assert_eq!(w.ask(&open_ask).state, AskState::Open);
    assert!(covers(&w, &open).is_empty());
}

/// `always` on `part` is refused as not allowed, in `words`, and nothing
/// was made: no rule, no event kept (not even the part's answer, emitted
/// before the rule is tried), the ask as it was.
fn refused_with(w: &mut World, ask: &AskId, part: &str, words: &str, who: &str) {
    let rules = w.store.all::<Rule>().unwrap().len();
    let state = w.ask(ask).state;
    let rev = w.store.revision();
    let refused = w.refused(w.member(), always_on(ask, part));
    assert_eq!(refused, Rejected::NotAllowed { reason: words.into() }, "{who}");
    assert_eq!(w.store.revision(), rev, "{who}: the record did not move");
    assert!(w.store.events_since(rev).unwrap().is_empty(), "{who}: no event was kept");
    assert_eq!(w.store.all::<Rule>().unwrap().len(), rules, "{who}: no rule was made");
    assert_eq!(w.ask(ask).state, state, "{who}: the ask is as it was");
    assert!(w.ask(ask).parts.iter().find(|p| p.id == part).unwrap().answer.is_none(), "{who}: the part stays unanswered");
}

/// The refusal for a straddler, and that nothing was made: no rule, no
/// event, the ask open.
fn refused_and_nothing_made(w: &mut World, ask: &AskId, who: &str) {
    refused_with(w, ask, "p1", STRADDLES, who);
    assert_eq!(w.ask(ask).state, AskState::Open, "{who}: the ask stays open");
}

/// An open project's thread under a sealed root straddles the wall: its own
/// project would leak the approval to open threads, the workspace further
/// still. The answer is refused, and nothing is made.
#[test]
fn an_open_projects_thread_under_a_sealed_root_is_refused() {
    let mut w = World::new();
    let Walls { client_a, launch } = walls(&mut w);
    let sealed_root = w.thread(Some(&client_a), "Clause review");
    let straddler = helper_of(&mut w, &sealed_root, Some(&launch), "Spring launch, from Client A");
    let ask = raise(&mut w, &straddler);
    refused_and_nothing_made(&mut w, &ask, "open project's thread under a sealed root");
    // A project-less helper below it straddles the same way: it works for
    // its nearest parent in a project, the open one, under the sealed root.
    // Neither the sealed project nor the open one keeps it.
    let below = helper_of(&mut w, &straddler, None, "Errands for the launch, from Client A");
    let ask = raise(&mut w, &below);
    refused_and_nothing_made(&mut w, &ask, "project-less helper below an open project's thread under a sealed root");
    assert!(!active(&w).contains(&Scope::Project { project: client_a }));
    assert!(!active(&w).contains(&Scope::Project { project: launch }));
}

/// A chain through two sealed projects has no one sealed project to scope
/// to. The answer is refused, and nothing is made.
#[test]
fn a_chain_through_two_sealed_projects_is_refused() {
    let mut w = World::new();
    let Walls { client_a, .. } = walls(&mut w);
    let client_b = w.project("Client B");
    seal(&mut w, &[&client_b], "Other clients");
    w.hive(&client_b);
    let sealed_root = w.thread(Some(&client_a), "Clause review");
    let other_sealed = helper_of(&mut w, &sealed_root, Some(&client_b), "Client B, from Client A");
    let ask = raise(&mut w, &other_sealed);
    refused_and_nothing_made(&mut w, &ask, "sealed project's thread under another sealed root");
    let below = helper_of(&mut w, &other_sealed, None, "Errands for Client B, from Client A");
    let ask = raise(&mut w, &below);
    refused_and_nothing_made(&mut w, &ask, "project-less helper through two sealed projects");
}

/// Where nothing is sealed, `always` is as it was: a Home thread's is the
/// workspace's and covers an open project's thread; an open project's
/// thread's is its project's. A sealed project's own thread's is that
/// project's.
#[test]
fn open_and_sealed_project_threads_keep_their_scopes() {
    let mut w = World::new();
    let Walls { client_a, launch } = walls(&mut w);
    let home = w.thread(None, "Errands");
    let open = w.thread(Some(&launch), "Print run");
    let open_peer = w.thread(Some(&launch), "Print corrections");
    let sealed = w.thread(Some(&client_a), "Clause review");

    let ask = raise(&mut w, &open);
    w.ok(w.member(), always(&ask));
    assert_eq!(rule_of(&w, &ask).scope, Scope::Project { project: launch.clone() });

    let ask = raise(&mut w, &sealed);
    w.ok(w.member(), always(&ask));
    assert_eq!(rule_of(&w, &ask).scope, Scope::Project { project: client_a });

    let ask = raise(&mut w, &home);
    w.ok(w.member(), always(&ask));
    let workspace = rule_of(&w, &ask);
    assert_eq!(workspace.scope, Scope::Workspace);
    assert!(covers(&w, &open_peer).contains(&workspace.id));
}

/// An ask naming an item takes the item's project as the asker's (the one
/// place it overrides the thread's own reach). For a project-less helper
/// under a sealed root, an open project's item straddles the wall and is
/// refused, nothing made; a sealed project's item is that project's.
#[test]
fn an_items_project_decides_for_a_projectless_helper_under_a_sealed_root() {
    let mut w = World::new();
    let Walls { client_a, launch } = walls(&mut w);
    let sealed_root = w.thread(Some(&client_a), "Clause review");
    let helper = helper_of(&mut w, &sealed_root, None, "Errands for Client A");
    let open_item = item_in(&mut w, &launch, "Print the posters");
    let sealed_item = item_in(&mut w, &client_a, "Redline clause 9");

    // (a) An open project's item.
    let ask = raise_naming(&mut w, &helper, &open_item);
    refused_and_nothing_made(&mut w, &ask, "project-less helper under a sealed root, naming an open project's item");

    // (b) The sealed project's own item.
    let ask = raise_naming(&mut w, &helper, &sealed_item);
    w.ok(w.member(), always(&ask));
    assert_eq!(rule_of(&w, &ask).scope, Scope::Project { project: client_a });
    assert!(!active(&w).contains(&Scope::Project { project: launch }));
    assert!(!active(&w).contains(&Scope::Workspace));
}

/// A sealed project's own thread naming an open project's item straddles
/// the wall: the item's project would carry the approval out to open
/// threads. Before, this gave the open project's scope; now it is refused,
/// and nothing is made.
#[test]
fn a_sealed_projects_thread_naming_an_open_projects_item_is_refused() {
    let mut w = World::new();
    let Walls { client_a, launch } = walls(&mut w);
    let sealed = w.thread(Some(&client_a), "Clause review");
    let open = w.thread(Some(&launch), "Print run");
    let open_ask = raise(&mut w, &open);
    let open_item = item_in(&mut w, &launch, "Print the posters");
    let ask = raise_naming(&mut w, &sealed, &open_item);
    refused_and_nothing_made(&mut w, &ask, "sealed project's thread naming an open project's item");
    assert_eq!(w.ask(&open_ask).state, AskState::Open);
    assert!(covers(&w, &open).is_empty());
}

/// A removed thread's answered ask can still be answered on a part left
/// optional. Its reach is no longer read, so `always` there is refused,
/// with its item in a project or with none, and nothing is made.
#[test]
fn a_removed_threads_answered_ask_takes_no_always() {
    let mut w = World::new();
    let Walls { client_a, launch } = walls(&mut w);
    let open = w.thread(Some(&launch), "Print run");
    let sealed_root = w.thread(Some(&client_a), "Clause review");
    let helper = helper_of(&mut w, &sealed_root, None, "Errands for Client A");
    let open_item = item_in(&mut w, &launch, "Print the posters");

    // A required question answered, and an approval left optional.
    let parts = || {
        let mut approve = part(PartKind::Approve);
        approve.required = false;
        vec![part(PartKind::Text), approve]
    };
    let member = w.member();
    let with_item = raise_with(&mut w, member.clone(), &open, Some(&open_item), parts());
    let without = raise_with(&mut w, member, &helper, None, parts());
    for ask in [&with_item, &without] {
        w.ok(w.member(), answer_on(ask, "p1", AnswerValue::Text { text: "The west wall.".into() }));
        assert_eq!(w.ask(ask).state, AskState::Answered, "the required part is answered");
    }
    for thread in [&open, &helper] {
        w.ok(w.member(), Command::ThreadRemove(OnThread { thread: thread.clone() }.into()));
        assert!(w.store.find::<Thread>(thread.as_str()).unwrap().is_none(), "the thread is removed");
        assert!(w.store.find_any_thread(thread.as_str()).unwrap().is_some(), "its row is kept, as a removal keeps it");
    }

    refused_with(&mut w, &with_item, "p2", THREAD_GONE, "removed open thread, naming its project's item");
    refused_with(&mut w, &without, "p2", THREAD_GONE, "removed project-less helper under a sealed root");
    assert!(w.store.all::<Rule>().unwrap().is_empty());
}

// ------------------------------------------------ `itm_01M9SCK0YCA0RJSKSPQ5BZVTTA`
//
// The standing approval `always` makes for a project-less helper is read
// the same way everywhere a thread's rules are: a helper works for the
// project its nearest parent in one is in (`derive::thread_rule_scope`),
// behind a sealed wall only when its whole chain is kept in that one
// sealed project. So the rule covers the helper that asked and its
// siblings (`standing_for`), its uses are logged (`rule.used`), it settles
// their asks (`hub::ask_in_scope`), it keys their sends (`channel::send_key`)
// and keeps their project's private rules (`keeps_private`); and the ask
// carries where `always` would hold (`Ask::always_scope`) for the client.

/// A helper of `parent`, started by the hub for the member, in `role`.
fn helper_in_role(w: &mut World, parent: &ThreadId, project: Option<&ProjectId>, role: &RoleId, title: &str) -> ThreadId {
    let mut create = new_thread(project, title);
    create.parent = Some(ThreadParent { thread: parent.clone(), parent_as: ParentAs::Helper });
    create.role = Some(role.clone());
    create.origin = Some(ThreadOrigin::Member { member: w.member().member().cloned().unwrap() });
    made(&w.hub(Command::ThreadCreate(create)).expect("the hub starts a helper in a role"))
}

/// A thread with no parent, started by the hub for the member, in `role`.
fn thread_in_role(w: &mut World, project: Option<&ProjectId>, role: &RoleId, title: &str) -> ThreadId {
    let mut create = new_thread(project, title);
    create.role = Some(role.clone());
    create.origin = Some(ThreadOrigin::Member { member: w.member().member().cloned().unwrap() });
    made(&w.hub(Command::ThreadCreate(create)).expect("the hub starts a thread in a role"))
}

/// The hub logs a use of `rule` by `thread`.
fn rule_used(w: &mut World, rule: &RuleId, thread: &ThreadId) -> Result<Applied, Rejected> {
    w.hub(Command::RuleUsed(RuleUsed { rule: rule.clone(), thread: Some(thread.clone()), item: None, thing: None, reason: None }))
}

/// Where the hub keeps `always` would hold on `ask`.
fn kept(w: &World, ask: &AskId) -> Option<AlwaysScope> {
    w.ask(ask).always_scope
}

fn in_project(project: &ProjectId) -> Option<AlwaysScope> {
    Some(AlwaysScope::Project { project: project.clone() })
}

/// An ask on [`GATE`] with no thread, raised by the member, naming `item`.
fn raise_threadless(w: &mut World, item: Option<&ItemId>) -> AskId {
    let ask = AskRaise {
        deliverables: Vec::new(),
        retention_sources: Default::default(),
        kept_media: Vec::new(),
        project: None,
        id: None,
        item: item.cloned(),
        thread: None,
        to: None,
        title: "Post the roster to the notice board?".into(),
        attachments: Vec::new(),
        blocking: false,
        gate: Some(GATE.into()),
        gates: Vec::new(),
        parts: vec![part(PartKind::Approve)],
        together: false,
        brief: Brief { context: "The member asks so the work can go on: this ask is a test fixture.".into(), ..Default::default() },
        blocks: Vec::new(),
    };
    let member = w.member();
    made(&w.ok(member, Command::AskRaise(ask)))
}

/// P2-1: `always` on a project-less helper of a sealed project's thread is
/// the sealed project's, and it holds for the helper that asked, a sibling
/// helper, a grandchild and the sealed project's own thread: each is
/// covered, and a use by the asker and its sibling is logged (N3: the use
/// `always` logged is one `rule.used` would allow). The sibling's open ask
/// is settled by it. Nothing across the wall is covered or settled: an open
/// project's thread, a Home thread, a helper below an open project's thread
/// under the sealed root, a helper through two sealed projects; a use by
/// a straddler is refused.
#[test]
fn a_sealed_helpers_always_holds_for_its_sealed_reach_and_nothing_past_it() {
    let mut w = World::new();
    let Walls { client_a, launch } = walls(&mut w);
    let client_b = w.project("Client B");
    seal(&mut w, &[&client_b], "Other clients");
    w.hive(&client_b);
    let sealed_root = w.thread(Some(&client_a), "Clause review");
    let helper = helper_of(&mut w, &sealed_root, None, "Errands for Client A");
    let sibling = helper_of(&mut w, &sealed_root, None, "More errands for Client A");
    let grandchild = helper_of(&mut w, &helper, None, "One errand for Client A");
    let open = w.thread(Some(&launch), "Print run");
    let home = w.thread(None, "Errands");
    let via_open = helper_of(&mut w, &sealed_root, Some(&launch), "Spring launch, from Client A");
    let open_straddler = helper_of(&mut w, &via_open, None, "Errands for the launch, from Client A");
    let via_sealed = helper_of(&mut w, &sealed_root, Some(&client_b), "Client B, from Client A");
    let sealed_straddler = helper_of(&mut w, &via_sealed, None, "Errands for Client B, from Client A");

    let ask = raise(&mut w, &helper);
    assert_eq!(w.ask(&ask).project, None, "the helper's ask has no project of its own");
    assert_eq!(kept(&w, &ask), in_project(&client_a), "but `always` on it is the sealed project's");
    let sibling_ask = raise(&mut w, &sibling);
    let others: Vec<AskId> = [&open, &home, &open_straddler, &sealed_straddler].into_iter().map(|t| raise(&mut w, t)).collect();

    w.ok(w.member(), always(&ask));
    let rule = rule_of(&w, &ask);
    assert_eq!(rule.scope, Scope::Project { project: client_a.clone() });
    assert_eq!(rule.uses, 1, "the action that goes ahead on the answer is its first use");

    for (thread, who) in [(&helper, "the helper that asked"), (&sibling, "a sibling helper"), (&grandchild, "a grandchild"), (&sealed_root, "the sealed project's thread")] {
        assert_eq!(covers(&w, thread), vec![rule.id.clone()], "{who} is covered");
    }
    for (thread, who) in [(&open, "an open project's thread"), (&home, "a Home thread"), (&open_straddler, "a helper below an open project's thread under the sealed root"), (&sealed_straddler, "a helper through two sealed projects")] {
        assert!(covers(&w, thread).is_empty(), "{who} is not covered");
    }

    // The sibling's ask is settled by it; none across the wall is.
    let settled = w.ask(&sibling_ask);
    assert_eq!(settled.state, AskState::Withdrawn);
    assert_eq!(settled.withdrawn.unwrap().rule, Some(rule.id.clone()));
    for other in &others {
        assert_eq!(w.ask(other).state, AskState::Open, "{other} stays open");
    }

    // N3: later uses by the asker and its sibling are logged, as the first was.
    rule_used(&mut w, &rule.id, &helper).expect("the asker's use");
    rule_used(&mut w, &rule.id, &sibling).expect("a sibling's use");
    rule_used(&mut w, &rule.id, &grandchild).expect("a grandchild's use");
    assert_eq!(rule_of(&w, &ask).uses, 4);
    for straddler in [&open_straddler, &sealed_straddler, &open, &home] {
        let refused = rule_used(&mut w, &rule.id, straddler).expect_err("not this project's rule");
        assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
    }
    assert_eq!(rule_of(&w, &ask).uses, 4, "no use past the wall is logged");
}

/// N2: a project-less helper under an open project's thread works for that
/// project: `always` on its ask is the project's, never the workspace's,
/// covering the project's thread, the helper and a sibling, and leaving an
/// unrelated open project's thread, a Home thread and a Home helper as they
/// were. A Home thread's, a Home helper's and a threadless ask's `always`
/// stay the workspace's; a threadless ask naming an item is its project's.
#[test]
fn an_open_projects_helper_gets_its_project_and_home_stays_the_workspaces() {
    let mut w = World::new();
    let Walls { launch, .. } = walls(&mut w);
    let other = w.project("Autumn catalogue");
    w.hive(&other);
    let open_root = w.thread(Some(&launch), "Print run");
    let helper = helper_of(&mut w, &open_root, None, "Errands for the launch");
    let sibling = helper_of(&mut w, &open_root, None, "More errands for the launch");
    let unrelated = w.thread(Some(&other), "Catalogue proofs");
    let home = w.thread(None, "Errands");
    let home_helper = helper_of(&mut w, &home, None, "One errand");

    let ask = raise(&mut w, &helper);
    assert_eq!(kept(&w, &ask), in_project(&launch));
    let unrelated_ask = raise(&mut w, &unrelated);
    let home_ask = raise(&mut w, &home);
    let home_helper_ask = raise(&mut w, &home_helper);
    assert_eq!(kept(&w, &home_ask), Some(AlwaysScope::Workspace));
    assert_eq!(kept(&w, &home_helper_ask), Some(AlwaysScope::Workspace));
    let threadless = raise_threadless(&mut w, None);
    assert_eq!(kept(&w, &threadless), Some(AlwaysScope::Workspace));
    let launch_item = item_in(&mut w, &launch, "Print the posters");
    let threadless_item = raise_threadless(&mut w, Some(&launch_item));
    assert_eq!(kept(&w, &threadless_item), in_project(&launch));

    w.ok(w.member(), always(&ask));
    let rule = rule_of(&w, &ask);
    assert_eq!(rule.scope, Scope::Project { project: launch.clone() }, "never the workspace's");
    for thread in [&open_root, &helper, &sibling] {
        assert_eq!(covers(&w, thread), vec![rule.id.clone()]);
    }
    for thread in [&unrelated, &home, &home_helper] {
        assert!(covers(&w, thread).is_empty());
    }
    for open in [&unrelated_ask, &home_ask, &home_helper_ask, &threadless] {
        assert_eq!(w.ask(open).state, AskState::Open);
    }
    // A threadless ask naming the launch's item is the launch's: settled by it.
    assert_eq!(w.ask(&threadless_item).withdrawn.unwrap().rule, Some(rule.id.clone()));
    rule_used(&mut w, &rule.id, &sibling).expect("a sibling's use");
    assert!(rule_used(&mut w, &rule.id, &home_helper).is_err());

    // A Home helper's `always` is the workspace's.
    w.ok(w.member(), always(&home_helper_ask));
    assert_eq!(rule_of(&w, &home_helper_ask).scope, Scope::Workspace);
}

/// P2-2: the ask carries where `always` would hold, as `rule::always` would
/// make it: none for an ask with no gate; the workspace, a project (a
/// sealed thread's, a sealed helper's with no project of its own, an open
/// helper's), or refused (every straddler).
#[test]
fn an_ask_carries_where_always_would_hold() {
    let mut w = World::new();
    let Walls { client_a, launch } = walls(&mut w);
    let client_b = w.project("Client B");
    seal(&mut w, &[&client_b], "Other clients");
    w.hive(&client_b);
    let sealed_root = w.thread(Some(&client_a), "Clause review");
    let sealed_helper = helper_of(&mut w, &sealed_root, None, "Errands for Client A");
    let open_root = w.thread(Some(&launch), "Print run");
    let open_helper = helper_of(&mut w, &open_root, None, "Errands for the launch");
    let home = w.thread(None, "Errands");
    let via_open = helper_of(&mut w, &sealed_root, Some(&launch), "Spring launch, from Client A");
    let below_open = helper_of(&mut w, &via_open, None, "Errands for the launch, from Client A");
    let via_sealed = helper_of(&mut w, &sealed_root, Some(&client_b), "Client B, from Client A");
    let below_sealed = helper_of(&mut w, &via_sealed, None, "Errands for Client B, from Client A");
    let open_item = item_in(&mut w, &launch, "Print the posters");

    // No gate: no `always`.
    let mut ungated = AskRaise {
        deliverables: Vec::new(),
        retention_sources: Default::default(),
        kept_media: Vec::new(),
        project: None,
        id: None,
        item: None,
        thread: Some(sealed_helper.clone()),
        to: None,
        title: "Which wall?".into(),
        attachments: Vec::new(),
        blocking: false,
        gate: None,
        gates: Vec::new(),
        parts: vec![part(PartKind::Text)],
        together: false,
        brief: Brief { context: "A thread asks so its work can go on: this ask is a test fixture.".into(), ..Default::default() },
        blocks: Vec::new(),
    };
    let ungated_ask: AskId = made(&w.ok(World::agent(&sealed_helper), Command::AskRaise(ungated.clone())));
    assert_eq!(kept(&w, &ungated_ask), None);
    ungated.thread = Some(home.clone());
    let ungated_home: AskId = made(&w.ok(World::agent(&home), Command::AskRaise(ungated)));
    assert_eq!(kept(&w, &ungated_home), None);

    let sealed_ask = raise(&mut w, &sealed_root);
    assert_eq!(kept(&w, &sealed_ask), in_project(&client_a));
    let sealed_helper_ask = raise(&mut w, &sealed_helper);
    assert_eq!(w.ask(&sealed_helper_ask).project, None);
    assert_eq!(kept(&w, &sealed_helper_ask), in_project(&client_a));
    let open_helper_ask = raise(&mut w, &open_helper);
    assert_eq!(kept(&w, &open_helper_ask), in_project(&launch));
    let open_root_ask = raise(&mut w, &open_root);
    assert_eq!(kept(&w, &open_root_ask), in_project(&launch));
    let home_ask = raise(&mut w, &home);
    assert_eq!(kept(&w, &home_ask), Some(AlwaysScope::Workspace));
    let mut straddlers = Vec::new();
    for (thread, who) in [(&via_open, "open project's thread under a sealed root"), (&below_open, "helper below it"), (&via_sealed, "another sealed project's thread under a sealed root"), (&below_sealed, "helper below it")] {
        let ask = raise(&mut w, thread);
        assert_eq!(kept(&w, &ask), Some(AlwaysScope::Refused), "{who}");
        straddlers.push(ask);
    }
    let naming = raise_naming(&mut w, &sealed_root, &open_item);
    assert_eq!(kept(&w, &naming), Some(AlwaysScope::Refused), "a sealed thread naming an open project's item");

    // What the ask carries is what `always` does.
    for ask in straddlers.iter().chain([&naming]) {
        refused_and_nothing_made(&mut w, ask, "a refused `always_scope`");
    }
    w.ok(w.member(), always(&sealed_helper_ask));
    assert_eq!(rule_of(&w, &sealed_helper_ask).scope, Scope::Project { project: client_a });
}

/// P2-2: the hub keeps `always_scope` true as the walls move. An open
/// project's thread under another open project's root reads as its own
/// project; once the root's project is moved into a sealed compartment, or
/// its open compartment is sealed, it straddles the wall and `always` is
/// refused; moved back out, it is its project's again. An answered ask
/// with an approval left optional is kept too: once its thread is removed,
/// `always` there is refused.
#[test]
fn the_hub_keeps_always_scope_as_the_walls_move() {
    let mut w = World::new();
    let Walls { launch, .. } = walls(&mut w);
    let host = w.project("Host projects");
    w.hive(&host);
    let host_root = w.thread(Some(&host), "Host desk");
    let below = helper_of(&mut w, &host_root, Some(&launch), "The launch, from the host desk");
    let ask = raise(&mut w, &below);
    assert_eq!(kept(&w, &ask), in_project(&launch));

    // Moved into a sealed compartment.
    let vault: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Vault".into(), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: host.clone(), compartment: Some(vault) }));
    assert_eq!(kept(&w, &ask), Some(AlwaysScope::Refused), "project.set_compartment");
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: host.clone(), compartment: None }));
    assert_eq!(kept(&w, &ask), in_project(&launch), "moved back out");

    // Its open compartment sealed.
    let shelf: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Shelf".into(), sealed: false })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: host.clone(), compartment: Some(shelf.clone()) }));
    assert_eq!(kept(&w, &ask), in_project(&launch), "an open compartment is no wall");
    w.ok(w.member(), Command::CompartmentUpdate(CompartmentUpdate { compartment: shelf.clone(), name: None, sealed: Some(true) }));
    assert_eq!(kept(&w, &ask), Some(AlwaysScope::Refused), "compartment.update");
    refused_and_nothing_made(&mut w, &ask, "after the wall went up");
    w.ok(w.member(), Command::CompartmentUpdate(CompartmentUpdate { compartment: shelf, name: None, sealed: Some(false) }));
    assert_eq!(kept(&w, &ask), in_project(&launch), "unsealed");

    // An answered ask with an approval left optional, its thread removed.
    let open = w.thread(Some(&launch), "Print run");
    let mut approve = part(PartKind::Approve);
    approve.required = false;
    let member = w.member();
    let answered = raise_with(&mut w, member.clone(), &open, None, vec![part(PartKind::Text), approve.clone()]);
    w.ok(w.member(), answer_on(&answered, "p1", AnswerValue::Text { text: "The west wall.".into() }));
    assert_eq!(w.ask(&answered).state, AskState::Answered);
    assert_eq!(kept(&w, &answered), in_project(&launch));
    // Its twin with every part answered: nothing is left to take `always`,
    // so the hub leaves it as it is.
    let done = raise_with(&mut w, member, &open, None, vec![part(PartKind::Text), approve]);
    w.ok(w.member(), answer_on(&done, "p1", AnswerValue::Text { text: "The east wall.".into() }));
    w.ok(w.member(), answer_on(&done, "p2", AnswerValue::Yes));
    assert_eq!(w.ask(&done).state, AskState::Answered);
    let done_before = w.ask(&done);
    assert_eq!(done_before.always_scope, in_project(&launch));
    w.ok(w.member(), Command::ThreadRemove(OnThread { thread: open }.into()));
    assert_eq!(w.ask(&answered).state, AskState::Answered);
    assert_eq!(kept(&w, &answered), Some(AlwaysScope::Refused), "thread.remove");
    // Resolved now it would read refused: left as it was, it was never
    // picked to be kept (nothing is left on it to take `always`).
    assert_eq!(w.ask(&done).always_scope, done_before.always_scope, "a fully answered ask is not refreshed");
}

// ------------------------------------------------------- sends to a contact

const SENDBLUE: &str = "dev.pill.sendblue";

/// The member's iMessage line, reaching the given projects (sealed ones
/// only by name) and every thread outside projects, and Dana on it.
fn imessage_reaching(w: &mut World, projects: Vec<ProjectId>) -> ContactId {
    w.hub(Command::HubPluginBuiltIn(PluginInstall {
        id: SENDBLUE.into(),
        name: "iMessage".into(),
        version: "1.0.0".into(),
        kind: "channel".into(),
        manifest_hash: "sha256:16".into(),
        source: PluginSource::BuiltIn,
        package: format!("/hub/plugins/{SENDBLUE}"),
        permissions: PluginPermissions { network: vec!["api.imessage.example".into()], public_webhook: true, files: Vec::new() },
        offers: PluginOffers { audience: Audience::Contacts, addresses: vec!["phone".into(), "email".into()], voices: false, ..PluginOffers::default() },
    }))
    .unwrap();
    let mut imessage = ChannelAdd { name: "iMessage".into(), plugin: Some(SENDBLUE.into()), ..ChannelAdd::default() };
    imessage.assistant = true;
    imessage.member_address = Some(ChannelAddress { kind: "phone".into(), address: "+1 555 0100".into() });
    imessage.secrets = vec![
        SecretName { name: "api_key_id".into(), secret_ref: "sendblue/key-id".into(), value: None },
        SecretName { name: "api_secret".into(), secret_ref: "sendblue/secret".into(), value: None },
    ];
    w.ok(w.member(), Command::ChannelAdd(imessage));
    w.ok(
        w.member(),
        Command::ReachSet(ReachSet {
            inherit: false,
            target: ReachTarget::Channel { channel: "iMessage".into() },
            reach: Some(Reach { projects: ProjectReach::Only { projects }, ..Reach::everywhere() }),
            force: false,
        }),
    );
    made(&w.ok(
        w.member(),
        Command::ContactAdd(ContactAdd {
            id: None,
            name: "Dana".into(),
            addresses: vec![Address { channel: "iMessage".into(), address: "+1 555 0123".into(), kind: Some("phone".into()) }],
            place: None,
            projects: Vec::new(),
        }),
    ))
}

fn send_to_dana(words: &str) -> Command {
    Command::ChannelSend(ChannelSend {
        channel: None,
        to: Some("Dana".into()),
        messages: vec![words.into()],
        attachments: Vec::new(),
        reply_to: None,
        choices: Vec::new(),
    })
}

/// What a send did: went (`None`), or the ask it raised.
fn sent_or_asked(applied: &Applied) -> Option<Ask> {
    match &applied.output {
        Output::ChannelSent { .. } => None,
        Output::Raised { ask } => Some((**ask).clone()),
        other => panic!("neither sent nor asked: {other:?}"),
    }
}

/// The action a send's approval names: its standing-approval key.
fn key_of(ask: &Ask) -> String {
    match &ask.parts[0].spec {
        PartSpec::Approve { action, .. } => action.clone(),
        other => panic!("not an approval: {other:?}"),
    }
}

/// P2-1 for sends: a project-less helper of a sealed project's thread
/// sends from that project (`send_key` ends in its id), so `always` on its
/// approval is that project's standing approval for that key, and the next
/// send by the helper, a sibling helper and the project's own thread goes
/// by itself. An open project's thread, a Home thread and a helper below an
/// open project's thread under the sealed root are asked, as before. A
/// project-less helper of an open project's thread sends from that project
/// (N2). A private rule of the sealed project keeps its words from a send
/// by its project-less helper.
#[test]
fn a_sealed_helpers_send_is_keyed_and_kept_by_its_sealed_project() {
    let mut w = World::new();
    let Walls { client_a, launch } = walls(&mut w);
    let dana = imessage_reaching(&mut w, vec![client_a.clone(), launch.clone()]);
    let press = w.role("press", |role| role.drafts_outward = true);
    let sealed_root = thread_in_role(&mut w, Some(&client_a), &press, "Clause review");
    let helper = helper_in_role(&mut w, &sealed_root, None, &press, "Errands for Client A");
    let sibling = helper_in_role(&mut w, &sealed_root, None, &press, "More errands for Client A");
    let open_root = thread_in_role(&mut w, Some(&launch), &press, "Print run");
    let open_helper = helper_in_role(&mut w, &open_root, None, &press, "Errands for the launch");
    let home = thread_in_role(&mut w, None, &press, "Errands");
    let via_open = helper_in_role(&mut w, &sealed_root, Some(&launch), &press, "Spring launch, from Client A");
    let straddler = helper_in_role(&mut w, &via_open, None, &press, "Errands for the launch, from Client A");
    assert_eq!(w.store.find::<Thread>(helper.as_str()).unwrap().unwrap().project, None);

    // The helper's send is asked, keyed by the sealed project.
    let asked = sent_or_asked(&w.ok(World::agent(&helper), send_to_dana("The redlines are in."))).expect("asked first");
    assert_eq!(key_of(&asked), format!("channel.send:iMessage:{dana}:{client_a}"));
    assert_eq!(asked.project, None, "the helper's ask has no project of its own");
    assert_eq!(asked.always_scope, in_project(&client_a));
    w.ok(w.member(), always_on(&asked.id, "send"));
    let rule = rule_of(&w, &asked.id);
    assert_eq!(rule.scope, Scope::Project { project: client_a.clone() });
    assert_eq!(rule.standing().unwrap().gate, key_of(&asked));

    // The next sends by the helper, a sibling and the sealed project's own
    // thread go by themselves, each use logged.
    for (thread, who) in [(&helper, "the helper that asked"), (&sibling, "a sibling helper"), (&sealed_root, "the sealed project's thread")] {
        w.pass(10);
        let went = w.ok(World::agent(thread), send_to_dana("Signing is on Friday."));
        assert!(sent_or_asked(&went).is_none(), "{who}: sent by itself");
        assert_eq!(events_of(&went.events, EventKind::RuleUsed).len(), 1, "{who}: its use is logged");
    }

    // Nothing past the wall is covered: each is asked, under its own key.
    for (thread, ends, who) in [
        (&open_root, format!(":{launch}"), "an open project's thread"),
        (&open_helper, format!(":{launch}"), "an open project's project-less helper (N2)"),
        (&home, ":-".to_owned(), "a Home thread"),
        (&straddler, ":sealed".to_owned(), "a helper below an open project's thread under the sealed root: never Home's `-`"),
    ] {
        let asked = sent_or_asked(&w.ok(World::agent(thread), send_to_dana("Signing is on Friday."))).unwrap_or_else(|| panic!("{who}: asked"));
        assert!(key_of(&asked).ends_with(&ends), "{who}: {}", key_of(&asked));
        assert_eq!(asked.state, AskState::Open, "{who}");
    }

    // A private rule of the sealed project: its words never go out from a
    // project-less helper of it. An open thread's send is only asked.
    let member = w.member().member().cloned().unwrap();
    w.ok(w.member(), Command::RuleAdd(RuleAdd {
        id: None,
        scope: Scope::Project { project: client_a.clone() },
        role: None,
        text: "Clause nine is confidential".into(),
        origin: Some(Origin { member, words: "keep clause nine to us".into(), at: 1, said_in: None, thread: None }),
        kind: RuleKind::Way,
        private: true,
        answers: Vec::new(),
        replaces: Vec::new(),
    }));
    // Nor from a thread straddling the wall: an open project's thread under
    // the sealed root, or a project-less helper below it, keeps the sealed
    // project's private rules too.
    for (thread, who) in [(&helper, "a project-less helper"), (&sibling, "a sibling helper"), (&via_open, "an open project's thread under the sealed root"), (&straddler, "a helper below it")] {
        let kept_back = w.refused(World::agent(thread), send_to_dana("FYI clause   nine is confidential."));
        assert!(matches!(kept_back, Rejected::NotAllowed { .. }) && kept_back.to_string().contains("private rule"), "{who}: {kept_back}");
    }
    let open_send = w.ok(World::agent(&open_root), send_to_dana("FYI clause nine is confidential."));
    assert!(sent_or_asked(&open_send).is_some(), "not the open project's private rule: asked, not refused");
}

/// P2-3: a Home thread's `always` on its send to Dana is the workspace's
/// standing approval for the `-` key, and Home's next send goes by itself.
/// A project-less helper straddling a sealed wall never sends under that
/// key: its own (`sealed`) is covered by no approval, so it is asked, and
/// `always` on its ask is refused.
#[test]
fn a_straddler_never_sends_under_a_home_threads_approval() {
    let mut w = World::new();
    let Walls { client_a, launch } = walls(&mut w);
    let dana = imessage_reaching(&mut w, vec![client_a.clone(), launch.clone()]);
    let press = w.role("press", |role| role.drafts_outward = true);
    let home = thread_in_role(&mut w, None, &press, "Errands");
    let sealed_root = thread_in_role(&mut w, Some(&client_a), &press, "Clause review");
    let via_open = helper_in_role(&mut w, &sealed_root, Some(&launch), &press, "Spring launch, from Client A");
    let straddler = helper_in_role(&mut w, &via_open, None, &press, "Errands for the launch, from Client A");

    let asked = sent_or_asked(&w.ok(World::agent(&home), send_to_dana("Lunch on Friday?"))).expect("asked first");
    assert_eq!(key_of(&asked), format!("channel.send:iMessage:{dana}:-"));
    assert_eq!(asked.always_scope, Some(AlwaysScope::Workspace));
    w.ok(w.member(), always_on(&asked.id, "send"));
    let rule = rule_of(&w, &asked.id);
    assert_eq!(rule.scope, Scope::Workspace);
    w.pass(10);
    let went = w.ok(World::agent(&home), send_to_dana("Or Saturday?"));
    assert!(sent_or_asked(&went).is_none(), "Home's next send goes by itself");

    w.pass(10);
    let asked = sent_or_asked(&w.ok(World::agent(&straddler), send_to_dana("Or Saturday?"))).expect("the straddler is asked");
    assert_eq!(key_of(&asked), format!("channel.send:iMessage:{dana}:sealed"));
    assert_eq!(asked.state, AskState::Open);
    assert_eq!(asked.always_scope, Some(AlwaysScope::Refused));
    let refused = w.refused(w.member(), always_on(&asked.id, "send"));
    assert_eq!(refused, Rejected::NotAllowed { reason: STRADDLES.into() });
    let uses = w.store.find::<Rule>(rule.id.as_str()).unwrap().unwrap().uses;
    assert_eq!(uses, 2, "only Home's: its first send and the one after");
}

/// P2-4 and M3: a sealed project's thread naming an open project's item is
/// in no project's scope. A standing approval of the open project leaves
/// its ask open (`hub::ask_in_scope` fails closed), and its use there is
/// refused (`rule.used`); the open project's own thread uses it. Naming
/// its own sealed project's item, its ask is settled by that project's
/// standing approval.
#[test]
fn a_sealed_thread_naming_an_open_item_is_in_no_projects_scope() {
    let mut w = World::new();
    let Walls { client_a, launch } = walls(&mut w);
    let sealed_root = w.thread(Some(&client_a), "Clause review");
    let peer = w.thread(Some(&client_a), "Clause redlines");
    let open = w.thread(Some(&launch), "Print run");
    let launch_item = item_in(&mut w, &launch, "Print the posters");
    let sealed_item = item_in(&mut w, &client_a, "Redline clause 9");

    let held = raise_naming(&mut w, &sealed_root, &launch_item);
    let open_ask = raise(&mut w, &open);
    w.ok(w.member(), always(&open_ask));
    let launch_rule = rule_of(&w, &open_ask);
    assert_eq!(launch_rule.scope, Scope::Project { project: launch.clone() });
    assert_eq!(w.ask(&held).state, AskState::Open, "the launch's approval does not reach behind the wall");

    // M3: its use, naming the launch's item from behind the wall, is refused.
    let use_it = |thread: &ThreadId| {
        Command::RuleUsed(RuleUsed { rule: launch_rule.id.clone(), thread: Some(thread.clone()), item: Some(launch_item.clone()), thing: None, reason: None })
    };
    let refused = w.hub(use_it(&sealed_root)).expect_err("not from behind the wall");
    assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
    w.hub(use_it(&open)).expect("the launch's own thread uses it");
    assert_eq!(rule_of(&w, &open_ask).uses, 2);

    // The control: naming its own sealed project's item, settled by that
    // project's standing approval; the ask naming the launch's item stays.
    let settled = raise_naming(&mut w, &sealed_root, &sealed_item);
    let peer_ask = raise(&mut w, &peer);
    w.ok(w.member(), always(&peer_ask));
    let sealed_rule = rule_of(&w, &peer_ask);
    assert_eq!(sealed_rule.scope, Scope::Project { project: client_a });
    assert_eq!(w.ask(&settled).state, AskState::Withdrawn);
    assert_eq!(w.ask(&settled).withdrawn.unwrap().rule, Some(sealed_rule.id));
    assert_eq!(w.ask(&held).state, AskState::Open);
}

// ------------------------------------------------ `itm_01M9T7RPK0KP0JV885TBB1G5BS`
//
// `#12307` N1: where a thread's rules are read is decided by its whole
// chain (`derive::thread_rule_scope`), its own project or not. A thread
// straddling a sealed wall is in no project's scope and not in the
// workspace's: no standing rule covers it (`standing_for`), none is used
// by it (`rule.used`), none settles its ask (`hub::ask_in_scope`), no gate
// hands it anything (`gate_decision`), its sends are keyed `sealed`
// (`channel::send_key_for_thread`) and `always` is refused for it.

/// Every chain the tests read: those straddling a sealed wall, and those
/// wholly inside `client_a`.
struct Chains {
    /// Sealed, with `client_c`, in one compartment.
    client_a: ProjectId,
    /// Sealed, in a compartment of its own.
    client_b: ProjectId,
    /// Sealed, in `client_a`'s compartment.
    client_c: ProjectId,
    /// Open.
    launch: ProjectId,
    open_root: ThreadId,
    home: ThreadId,
    /// Each straddling a sealed wall, and what it is.
    straddlers: Vec<(ThreadId, &'static str)>,
    /// Each wholly inside `client_a`, and what it is.
    inside: Vec<(ThreadId, &'static str)>,
}

/// The chains, each thread in `role` (started by the hub) or none (started
/// by the member: one in a project is then its Hive's). Made before the
/// walls go up, so every chain the walls can make is there to read.
fn chains(w: &mut World, role: Option<&RoleId>) -> Chains {
    let client_a = w.project("Client A");
    let client_b = w.project("Client B");
    let client_c = w.project("Client C");
    let launch = w.project("Spring launch");
    for project in [&client_a, &client_b, &client_c, &launch] {
        w.hive(project);
    }
    let root = |w: &mut World, project: Option<&ProjectId>, title: &str| match role {
        Some(role) => thread_in_role(w, project, role, title),
        None => w.thread(project, title),
    };
    let sealed_root = root(w, Some(&client_a), "Clause review");
    let open_root = root(w, Some(&launch), "Print run");
    let home = root(w, None, "Errands");
    let child = |w: &mut World, parent: &ThreadId, project: Option<&ProjectId>, title: &str| match role {
        Some(role) => helper_in_role(w, parent, project, role, title),
        None => helper_of(w, parent, project, title),
    };
    let a_launch = child(w, &sealed_root, Some(&launch), "The launch, from Client A");
    let a_launch_helper = child(w, &a_launch, None, "Errands for the launch, from Client A");
    let a_launch_a = child(w, &a_launch, Some(&client_a), "Client A, from the launch, from Client A");
    let a_b = child(w, &sealed_root, Some(&client_b), "Client B, from Client A");
    let a_c = child(w, &sealed_root, Some(&client_c), "Client C, from Client A");
    let launch_a = child(w, &open_root, Some(&client_a), "Client A, from the launch");
    let launch_a_helper = child(w, &launch_a, None, "Errands for Client A, from the launch");
    let a_helper = child(w, &sealed_root, None, "Errands for Client A");
    let a_a = child(w, &sealed_root, Some(&client_a), "More of Client A");
    let home_a = child(w, &home, Some(&client_a), "Client A, from Home");
    seal(w, &[&client_a, &client_c], "Clients");
    seal(w, &[&client_b], "Other clients");
    Chains {
        client_a,
        client_b,
        client_c,
        launch,
        open_root,
        home,
        straddlers: vec![
            (a_launch, "client_a -> launch"),
            (a_launch_helper, "client_a -> launch -> helper outside projects"),
            (a_launch_a, "client_a -> launch -> client_a"),
            (a_b, "client_a -> client_b (another sealed compartment)"),
            (a_c, "client_a -> client_c (the same sealed compartment)"),
            (launch_a, "launch -> client_a"),
            (launch_a_helper, "launch -> client_a -> helper outside projects"),
        ],
        inside: vec![
            (sealed_root, "client_a"),
            (a_helper, "client_a -> helper outside projects"),
            (a_a, "client_a -> client_a"),
            (home_a, "Home -> client_a"),
        ],
    }
}

/// N1: a straddler with a project of its own or not, or one whose sealed
/// side sits below an open one, holds no project's standing rule nor the
/// workspace's: `always` on its ask is refused, no rule settles its ask or
/// covers it, and its use of any is refused. Work wholly inside the sealed
/// project keeps that project's rules and the workspace's.
#[test]
fn a_straddler_holds_no_projects_standing_rule_nor_the_workspaces() {
    let mut w = World::new();
    let c = chains(&mut w, None);
    let straddler_asks: Vec<(AskId, &str)> = c.straddlers.iter().map(|(t, who)| (raise(&mut w, t), *who)).collect();
    for (ask, who) in &straddler_asks {
        assert_eq!(kept(&w, ask), Some(AlwaysScope::Refused), "{who}");
    }
    let inside_asks: Vec<(AskId, &str)> = c.inside.iter().map(|(t, who)| (raise(&mut w, t), *who)).collect();
    for (ask, who) in &inside_asks {
        assert_eq!(kept(&w, ask), in_project(&c.client_a), "{who}");
    }

    // A standing rule of every project and the workspace's.
    let (first, rest) = inside_asks.split_first().unwrap();
    w.ok(w.member(), always(&first.0));
    let a_rule = rule_of(&w, &first.0);
    assert_eq!(a_rule.scope, Scope::Project { project: c.client_a.clone() });
    for (ask, who) in rest {
        assert_eq!(w.ask(ask).withdrawn.map(|x| x.rule), Some(Some(a_rule.id.clone())), "{who}: settled by its project's rule");
    }
    let mut rules = vec![a_rule.clone()];
    for project in [&c.client_b, &c.client_c] {
        let root = w.thread(Some(project), "Its own work");
        let ask = raise(&mut w, &root);
        w.ok(w.member(), always(&ask));
        rules.push(rule_of(&w, &ask));
    }
    let open_ask = raise(&mut w, &c.open_root);
    w.ok(w.member(), always(&open_ask));
    rules.push(rule_of(&w, &open_ask));
    assert_eq!(rules.last().unwrap().scope, Scope::Project { project: c.launch.clone() });
    let home_ask = raise(&mut w, &c.home);
    w.ok(w.member(), always(&home_ask));
    let workspace = rule_of(&w, &home_ask);
    assert_eq!(workspace.scope, Scope::Workspace);
    rules.push(workspace.clone());

    // No rule settles a straddler's ask, covers it, or is used by it.
    for (ask, who) in &straddler_asks {
        assert_eq!(w.ask(ask).state, AskState::Open, "{who}: no rule settles its ask");
    }
    for (thread, who) in &c.straddlers {
        assert!(covers(&w, thread).is_empty(), "{who} is covered: {:?}", covers(&w, thread));
        for rule in &rules {
            let refused = rule_used(&mut w, &rule.id, thread).expect_err(who);
            assert!(matches!(refused, Rejected::NotAllowed { .. }), "{who}: {refused:?}");
        }
        assert!(w.store.standing_for(thread, GATE, None, w.now).unwrap().is_empty(), "{who}");
    }
    // Work wholly inside the sealed project keeps its rules and the workspace's.
    for (thread, who) in &c.inside {
        assert_eq!(covers(&w, thread), vec![a_rule.id.clone(), workspace.id.clone()], "{who}");
        rule_used(&mut w, &a_rule.id, thread).unwrap_or_else(|why| panic!("{who}: {why}"));
        rule_used(&mut w, &workspace.id, thread).unwrap_or_else(|why| panic!("{who}: {why}"));
    }

    // The Hive gate: a sealed project's Hive thread under an open root is
    // handed nothing; its Hive wholly inside is.
    let hive = w.project_role(&c.client_a, ProjectRole::Hive);
    let mut may = role_update(&hive);
    may.may_decide = Some(vec![GATE.into()]);
    w.ok(w.member(), Command::RoleUpdate(may));
    set_gate(&mut w, &c.client_a, Decides::Hive);
    let launch_a = &c.straddlers.iter().find(|(_, who)| *who == "launch -> client_a").unwrap().0;
    let a_launch_a = &c.straddlers.iter().find(|(_, who)| *who == "client_a -> launch -> client_a").unwrap().0;
    for (thread, who) in [(launch_a, "launch -> client_a"), (a_launch_a, "client_a -> launch -> client_a")] {
        assert_eq!(w.store.find::<Thread>(thread.as_str()).unwrap().unwrap().role, Some(hive.clone()), "{who}: the premise, a Hive thread");
        let decision = w.store.decides(thread, GATE).unwrap();
        assert!(!decision.alone && decision.decides.is_none(), "{who}: {decision:?}");
    }
    let client_a_hive = w.hive(&c.client_a);
    assert!(w.store.decides(&client_a_hive, GATE).unwrap().alone, "its Hive wholly inside decides");
    for (thread, who) in c.inside.iter().filter(|(_, who)| *who != "client_a -> helper outside projects") {
        if w.store.find::<Thread>(thread.as_str()).unwrap().unwrap().role == Some(hive.clone()) {
            assert!(w.store.decides(thread, GATE).unwrap().alone, "{who}");
        }
    }
}

/// A role's changes, none yet.
fn role_update(role: &RoleId) -> RoleUpdate {
    RoleUpdate {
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
        at_once: None,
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
    }
}

/// `project`'s [`GATE`] decided as `decides`.
fn set_gate(w: &mut World, project: &ProjectId, decides: Decides) {
    let mut gates = default_gates();
    for gate in &mut gates {
        if gate.name == GATE {
            gate.decides = decides.clone();
        }
    }
    w.ok(w.member(), Command::ProjectSetGates(ProjectSetGates { project: project.clone(), gates }));
}

/// The `press` role: it writes outward and may decide [`GATE`].
fn press(w: &mut World) -> RoleId {
    w.role("press", |role| {
        role.drafts_outward = true;
        role.may_decide = vec![GATE.into()];
    })
}

/// N1: every project hands [`GATE`] to `press`. A straddler in `press`
/// with a project of its own is handed nothing: its send to Dana is asked,
/// keyed `sealed`, and `always` on it is refused. Work wholly inside the
/// sealed project goes alone, as before; a project-less helper there is
/// asked under the sealed project's key.
#[test]
fn a_straddler_is_handed_no_gate_and_sends_under_the_sealed_key() {
    let mut w = World::new();
    let role = press(&mut w);
    let c = chains(&mut w, Some(&role));
    let dana = imessage_reaching(&mut w, vec![c.client_a.clone(), c.client_b.clone(), c.client_c.clone(), c.launch.clone()]);
    for project in [&c.client_a, &c.client_b, &c.client_c, &c.launch] {
        set_gate(&mut w, project, Decides::Role { role: role.clone() });
    }
    for (thread, who) in &c.straddlers {
        let decision = w.store.decides(thread, GATE).unwrap();
        assert!(!decision.alone && decision.decides.is_none(), "{who}: {decision:?}");
        w.pass(10);
        let asked = sent_or_asked(&w.ok(World::agent(thread), send_to_dana("Signing is on Friday."))).unwrap_or_else(|| panic!("{who}: sent alone"));
        assert_eq!(key_of(&asked), format!("channel.send:iMessage:{dana}:sealed"), "{who}");
        assert_eq!(asked.always_scope, Some(AlwaysScope::Refused), "{who}");
    }
    for (thread, who) in &c.inside {
        w.pass(10);
        let applied = w.ok(World::agent(thread), send_to_dana("The redlines are in."));
        if w.store.find::<Thread>(thread.as_str()).unwrap().unwrap().project.is_some() {
            assert!(w.store.decides(thread, GATE).unwrap().alone, "{who}");
            assert!(sent_or_asked(&applied).is_none(), "{who}: sent alone");
        } else {
            let asked = sent_or_asked(&applied).unwrap_or_else(|| panic!("{who}: a helper outside projects is handed no gate"));
            assert_eq!(key_of(&asked), format!("channel.send:iMessage:{dana}:{}", c.client_a), "{who}");
            assert_eq!(asked.always_scope, in_project(&c.client_a), "{who}");
        }
    }
}

/// A scratch folder, taken away (with everything in it) when dropped.
struct ScratchDir(std::path::PathBuf);

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// A record kept in a file, so a test can take a row away with raw SQL as
/// the commands never would. Its folder goes when the guard does: bind it
/// first, so it is dropped after the world that holds the file open.
fn on_disk(name: &str) -> (ScratchDir, World, std::path::PathBuf) {
    let dir = std::env::temp_dir().join(format!("pill-rule-always-sealed-reach-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let world = World::with(pill_record::SqliteStore::open(&path).unwrap());
    (ScratchDir(dir), world, path)
}

/// N3: a thread whose parent was removed (as `check_ins::sweep` removes a
/// hidden worker and keeps its helpers, `parent` still naming it) is read
/// through the removed row: a project-less helper of a sealed project's
/// removed thread is still that project's (its rules, `always`, its send
/// key), never Home's; of an open project's, still the open project's. A
/// thread whose parent is not in the record at all straddles: no rule, no
/// gate, `always` refused, and no line reaches it to send on.
#[test]
fn a_removed_parent_is_read_and_a_missing_one_fails_closed() {
    let (scratch, mut w, path) = on_disk("parents");
    let role = press(&mut w);
    let Walls { client_a, launch } = walls(&mut w);
    let dana = imessage_reaching(&mut w, vec![client_a.clone(), launch.clone()]);
    let sealed_root = thread_in_role(&mut w, Some(&client_a), &role, "Clause review");
    let sealed_helper = helper_in_role(&mut w, &sealed_root, None, &role, "Errands for Client A");
    let open_root = thread_in_role(&mut w, Some(&launch), &role, "Print run");
    let open_helper = helper_in_role(&mut w, &open_root, None, &role, "Errands for the launch");
    let lost_open = thread_in_role(&mut w, Some(&launch), &role, "Proofs");
    let below_lost_open = helper_in_role(&mut w, &lost_open, Some(&launch), &role, "More proofs");
    let lost_sealed = thread_in_role(&mut w, Some(&client_a), &role, "Clause nine");
    let below_lost_sealed = helper_in_role(&mut w, &lost_sealed, None, &role, "Errands for clause nine");
    let home = thread_in_role(&mut w, None, &role, "Errands");
    let proofreader = thread_in_role(&mut w, Some(&launch), &role, "Proof checks");
    let peer = w.thread(Some(&client_a), "Clause redlines");
    let printer = w.thread(Some(&launch), "Print corrections");

    // The parents taken away: two removed as a sweep removes a hidden
    // worker (the row kept, `gone`), two not in the record at all.
    let raw = rusqlite::Connection::open(&path).unwrap();
    for removed in [&sealed_root, &open_root] {
        assert_eq!(raw.execute("UPDATE r_thread SET gone = 1 WHERE id = ?", [removed.as_str()]).unwrap(), 1);
    }
    for lost in [&lost_open, &lost_sealed] {
        assert_eq!(raw.execute("DELETE FROM r_thread WHERE id = ?", [lost.as_str()]).unwrap(), 1);
    }
    drop(raw);
    assert!(w.store.find::<Thread>(sealed_root.as_str()).unwrap().is_none() && w.store.find_any_thread(sealed_root.as_str()).unwrap().is_some());

    // Read through the removed row, a helper's send is keyed by the
    // project it works for: the sealed one, never Home's `-`; the open one.
    for (thread, project) in [(&sealed_helper, &client_a), (&open_helper, &launch)] {
        w.pass(10);
        let asked = sent_or_asked(&w.ok(World::agent(thread), send_to_dana("The work is in."))).expect("asked");
        assert_eq!(key_of(&asked), format!("channel.send:iMessage:{dana}:{project}"));
        assert_eq!(asked.always_scope, in_project(project));
    }

    // A standing rule of each project, and the workspace's.
    let rule_for = |w: &mut World, thread: &ThreadId| {
        let ask = raise(w, thread);
        w.ok(w.member(), always(&ask));
        rule_of(w, &ask).id
    };
    let a_rule = rule_for(&mut w, &peer);
    let launch_rule = rule_for(&mut w, &printer);
    let workspace = rule_for(&mut w, &home);

    // Still its sealed project's work: its rules and `always`.
    let ask = raise(&mut w, &sealed_helper);
    assert_eq!(kept(&w, &ask), in_project(&client_a), "never the workspace's");
    assert_eq!(covers(&w, &sealed_helper), vec![a_rule.clone(), workspace.clone()]);
    rule_used(&mut w, &a_rule, &sealed_helper).expect("its sealed project's rule");
    assert!(rule_used(&mut w, &launch_rule, &sealed_helper).is_err());
    // And an open project's helper, its project's.
    let ask = raise(&mut w, &open_helper);
    assert_eq!(kept(&w, &ask), in_project(&launch));
    assert_eq!(covers(&w, &open_helper), vec![launch_rule.clone(), workspace.clone()]);

    // Not in the record at all: it straddles, whatever its own project.
    let missing = [(&below_lost_open, "an open project's thread whose parent is missing"), (&below_lost_sealed, "a helper whose sealed parent is missing")];
    for (thread, who) in missing {
        let ask = raise(&mut w, thread);
        assert_eq!(kept(&w, &ask), Some(AlwaysScope::Refused), "{who}");
        refused_and_nothing_made(&mut w, &ask, who);
        assert!(covers(&w, thread).is_empty(), "{who}");
        for rule in [&a_rule, &launch_rule, &workspace] {
            assert!(matches!(rule_used(&mut w, rule, thread), Err(Rejected::NotAllowed { .. })), "{who}");
        }
    }
    // The launch hands the gate to press: its thread in press goes alone,
    // one whose parent is missing is handed nothing.
    set_gate(&mut w, &launch, Decides::Role { role: role.clone() });
    assert!(w.store.decides(&proofreader, GATE).unwrap().alone, "the premise: the launch hands the gate to press");
    for (thread, who) in missing {
        let decision = w.store.decides(thread, GATE).unwrap();
        assert!(!decision.alone && decision.decides.is_none(), "{who}: {decision:?}");
        // No line reaches it at all (its root is sealed in no
        // compartment): its send is refused before any key is made.
        w.pass(10);
        let refused = w.refused(World::agent(thread), send_to_dana("Signing is on Friday."));
        assert!(matches!(&refused, Rejected::Invalid { reason } if reason.contains("does not reach this thread")), "{who}: {refused:?}");
    }
    // Nothing is left behind: the folder goes with its guard.
    let folder = scratch.0.clone();
    drop(w);
    drop(scratch);
    assert!(!folder.exists(), "{} is left behind", folder.display());
}
