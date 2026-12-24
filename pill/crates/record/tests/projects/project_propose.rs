//! A new project proposed in one ask (`project.propose`): one friendly,
//! domain-agnostic `change` ask of kind `project_setup` that shows the
//! project and its team, and nothing else; the member's yes makes it in one
//! step, as him, and opens its "Project setup" discussion, or makes nothing
//! at all.
//!
//! - It shows its name, its icon, its Hive and its workhorse. What it hands
//!   its setup discussion (`metadata`) is said to be there, never shown.
//! - Yes makes the project, its Hive and workhorse (three at once unless
//!   said), its pinned rules page and its setup discussion, handed the
//!   metadata; the ask names both by their ids, and so is its asker told.
//! - It is raised only by its own command (`ask.raise` refuses one), only
//!   by an agent, and always asks the member.
//! - A sealed thread's proposal says the project is made open, and hands it
//!   nothing: its metadata is refused, when proposed and at the yes.
//! - A yes the record can no longer make as proposed makes nothing at all
//!   and leaves the ask open, to be edited and answered again.
//!
//! Run with `cargo test -p pill-record --test projects project_propose::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use serde_json::{json, Value};

const CONTEXT: &str = "The member keeps the books for a small studio and asked for help closing each month on time.";
const OPEN_WORDS: &str = "An open project, outside any sealed compartment: every open thread can read its name.";

fn command(name: &str, args: Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"))
}

fn propose(args: Value) -> Command {
    let mut args = args;
    if args.get("context").is_none() {
        args["context"] = json!(CONTEXT);
    }
    command("project.propose", args)
}

fn raised(applied: &Applied) -> Ask {
    match &applied.output {
        Output::Raised { ask } => (**ask).clone(),
        other => panic!("not raised: {other:?}"),
    }
}

fn answer(w: &mut World, ask: &Ask, value: AnswerValue) -> Result<Applied, Rejected> {
    let member = w.member();
    w.send(
        member,
        Command::AskAnswer(AskAnswer {
            retention_sources: Default::default(),
            note_files: Vec::new(),
            note_stored: Vec::new(),
            note_refs: Vec::new(),
            kept_files: Vec::new(),
            ask: ask.id.clone(),
            part: ask.parts[0].id.clone(),
            value,
            through: "the app".into(),
            note: String::new(),
            expect_rev: None,
        }),
    )
}

fn titles(blocks: &[ReviewBlock]) -> Vec<String> {
    blocks
        .iter()
        .map(|b| match b {
            ReviewBlock::Meta(m) => m.title.clone(),
            ReviewBlock::Quote(q) => q.title.clone(),
            other => panic!("{other:?}"),
        })
        .collect()
}

fn project_named(w: &World, name: &str) -> Option<Project> {
    w.store.all::<Project>().unwrap().into_iter().find(|p| p.name == name)
}

fn roles_of(w: &World, project: &ProjectId) -> Vec<Role> {
    let scope = Scope::Project { project: project.clone() };
    w.store.all::<Role>().unwrap().into_iter().filter(|r| r.scope == scope).collect()
}

fn setup_of(ask: &Ask) -> (ProjectSetup, bool) {
    match &ask.parts[0].spec {
        PartSpec::Change { of: Some(ChangeOf::ProjectSetup { setup, sealed_origin, .. }), .. } => ((**setup).clone(), *sealed_origin),
        other => panic!("not a project's setup: {other:?}"),
    }
}

/// The project and the setup discussion the ask's yes made, as its part
/// names them.
fn made_by(ask: &Ask) -> (Option<ProjectId>, Option<ThreadId>) {
    match &ask.parts[0].spec {
        PartSpec::Change { of: Some(ChangeOf::ProjectSetup { made, setup_thread, .. }), .. } => (made.clone(), setup_thread.clone()),
        other => panic!("not a project's setup: {other:?}"),
    }
}

fn after(ask: &Ask) -> &str {
    let PartSpec::Change { after, .. } = &ask.parts[0].spec else { panic!() };
    after
}

/// What the asker was last told, in its own thread.
fn told(w: &World, thread: &ThreadId) -> String {
    w.store.find::<Thread>(thread.as_str()).unwrap().unwrap().queued.iter().rev().find(|m| m.id.starts_with(pill_record::TOLD)).map(|m| m.text.clone()).unwrap_or_default()
}

/// A thread in a sealed compartment's project, `Client books`.
fn sealed_hive(w: &mut World) -> ThreadId {
    let vault = w.project("Client books");
    let compartment: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Client".into(), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: vault.clone(), compartment: Some(compartment) }));
    w.hive(&vault)
}

/// Proposed with no icon, a project is given a capsule, the same one for
/// the same name: the ask keeps it and never puts it in words (a hub that
/// does not offer capsules has an app that draws none), the yes makes the
/// project with it, and one the agent chose is kept.
#[test]
fn a_project_proposed_with_no_icon_is_given_a_capsule() {
    let mut w = World::new();
    let home = w.thread(None, "Plan the week");
    let mut icon = |args: Value| setup_of(&raised(&w.ok(World::agent(&home), propose(args)))).0.icon;
    let given = icon(json!({ "name": "Books" }));
    assert!(matches!(&given, Some(Icon::Glyph { glyph }) if CAPSULES.contains(&glyph.as_str())), "{given:?}");
    assert_eq!(icon(json!({ "name": " Books " })), given, "it follows from the name");
    let chosen = json!({ "kind": "glyph", "glyph": "anchor" });
    assert_eq!(serde_json::to_value(icon(json!({ "name": "Harbour", "icon": chosen.clone() }))).unwrap(), chosen);

    let ask = raised(&w.ok(World::agent(&home), propose(json!({ "name": "Studio" }))));
    let said = format!("{} {}", after(&ask), serde_json::to_string(&ask.parts[0].blocks).unwrap()).to_lowercase();
    assert!(!said.contains("capsule") && !said.contains("icon"), "{said}");
    answer(&mut w, &ask, AnswerValue::Yes).expect("the member's yes makes it");
    assert_eq!(project_named(&w, "Studio").expect("made").icon, setup_of(&ask).0.icon);
}

/// An accounting project, its name alone: one ask showing it and its team;
/// yes makes it with its Hive, its workhorse (three at once), its pinned
/// rules page and its setup discussion, and nothing else.
#[test]
fn a_setup_shows_the_project_and_its_team_and_yes_makes_it() {
    let mut w = World::new();
    let home = w.thread(None, "Plan the week");
    let ask = raised(&w.ok(World::agent(&home), propose(json!({ "name": "Books" }))));
    assert_eq!(ask.title, "Create project Books");
    assert_eq!(ask.parts.len(), 1);
    assert!(ask.for_hive.is_none(), "the member is asked");
    assert_eq!(ask.brief.context, CONTEXT);
    let (setup, sealed) = setup_of(&ask);
    assert_eq!(setup, ProjectSetup { name: "Books".into(), icon: setup.icon.clone(), ..Default::default() }, "nothing else but the capsule it is given");
    assert!(!sealed);
    assert_eq!(titles(&ask.parts[0].blocks), vec!["Project", "Team"]);
    assert_eq!(after(&ask), "Project: Books\nHive: The workspace's default model\nWorkhorse: The workspace's default model");
    let said = serde_json::to_string(&ask.parts[0]).unwrap();
    for never in ["Code repositories", "Where work runs", "Shared folders", "Ask me before", "Starter", "What it is for", "Setup context", "Node", "\u{00B7}"] {
        assert!(!said.contains(never), "{never} in {said}");
    }
    assert!(project_named(&w, "Books").is_none(), "nothing is made before the yes");
    assert_eq!(made_by(&ask), (None, None));

    answer(&mut w, &ask, AnswerValue::Yes).expect("the member's yes makes it");
    let project = project_named(&w, "Books").expect("the project is made");
    let roles = roles_of(&w, &project.id);
    assert_eq!(roles.len(), 2, "its Hive and its workhorse, and no other");
    let role = |kind| roles.iter().find(|r| r.project_role == Some(kind)).expect("the role").clone();
    assert_eq!(role(ProjectRole::Hive).at_once, None, "Hive: no limit");
    assert_eq!(role(ProjectRole::Workhorse).at_once, Some(3), "the workhorse: three at once");
    assert!(w.store.all::<WikiPage>().unwrap().iter().any(|p| p.project.as_ref() == Some(&project.id) && p.slug == "rules"), "its pinned rules page");
    assert!(project.settings.memory.on);
    assert!(w.store.all::<Outcome>().unwrap().iter().all(|o| o.project != project.id));
    let done = w.ask(&ask.id);
    assert_eq!(done.state, AskState::Answered);
    assert!(done.parts[0].answer.as_ref().unwrap().used.is_some(), "the yes is used");
}

/// Its icon, its team and what it hands over: the card says there is setup
/// context, never what it holds; the yes makes the team as said, opens the
/// setup discussion handed all of it, and names the project and that
/// discussion on the ask, in the event and to its asker.
#[test]
fn a_yes_makes_the_team_and_names_the_setup_discussion() {
    let mut w = World::new();
    let home = w.thread(None, "Plan the site");
    let ask = raised(&w.ok(
        World::agent(&home),
        propose(json!({
            "name": "Website",
            "icon": { "kind": "glyph", "glyph": GLYPHS[0] },
            "hive": { "model": { "model": "big-model" }, "why": "Plans well", "at_once": 2 },
            "workhorse": { "model": { "model": "fast-model" }, "at_once": 5 },
            "metadata": { "covers": "The studio's website", "goals": ["Launch by March"] }
        })),
    ));
    assert_eq!(titles(&ask.parts[0].blocks), vec!["Project", "Team"]);
    let shown = serde_json::to_string(&ask.parts[0].blocks).unwrap();
    for wanted in ["Setup context", "Included", "big-model", "2 at once. Plans well", "5 at once"] {
        assert!(shown.contains(wanted), "{wanted} in {shown}");
    }
    assert!(after(&ask).contains("Setup context: Included"), "{}", after(&ask));
    for never in ["Launch by March", "covers"] {
        assert!(!shown.contains(never) && !after(&ask).contains(never), "{never}: what it holds is never shown");
    }

    let applied = answer(&mut w, &ask, AnswerValue::Yes).expect("the member's yes makes it");
    let project = project_named(&w, "Website").expect("the project is made");
    assert!(project.icon.is_some());
    let roles = roles_of(&w, &project.id);
    let hive = roles.iter().find(|r| r.project_role == Some(ProjectRole::Hive)).unwrap();
    assert_eq!((hive.model.as_deref(), hive.at_once), (Some("big-model"), Some(2)));
    let workhorse = roles.iter().find(|r| r.project_role == Some(ProjectRole::Workhorse)).unwrap();
    assert_eq!((workhorse.model.as_deref(), workhorse.at_once), (Some("fast-model"), Some(5)));

    let setup = project.setup_thread.clone().expect("its setup discussion");
    assert_eq!(made_by(&w.ask(&ask.id)), (Some(project.id.clone()), Some(setup.clone())), "the ask names both");
    let set = events_of(&applied.events, EventKind::SettingChanged).into_iter().find(|e| e.detail["command"] == "project.propose").expect("said in an event").clone();
    assert_eq!((&set.detail["project"], &set.detail["setup_thread"]), (&json!(project.id), &json!(setup)));
    let text = told(&w, &home);
    for wanted in ["Website", project.id.as_str(), setup.as_str(), "\"Project setup\"", "handed your `metadata`", "open no other discussion"] {
        assert!(text.contains(wanted), "{wanted}: {text}");
    }
}

/// `metadata` is held to what `project.create` holds it to, and none said
/// (`{}`, blank) is kept as none, so the card never says there is some.
#[test]
fn proposed_metadata_is_checked_as_a_new_projects_is() {
    let mut w = World::new();
    let home = w.thread(None, "Plan the week");
    let deep = (0..9).fold(json!("bottom"), |inner, _| json!({ "in": inner }));
    for wrong in [json!([1, 2]), json!(7), json!("x".repeat(32 * 1024 + 1)), deep] {
        assert!(matches!(w.refused(World::agent(&home), propose(json!({ "name": "Books", "metadata": wrong }))), Rejected::Invalid { .. }));
    }
    assert!(w.store.all::<Ask>().unwrap().is_empty(), "nothing was asked");
    for none in [Value::Null, json!({}), json!("   ")] {
        let ask = raised(&w.ok(World::agent(&home), propose(json!({ "name": format!("Books {none}"), "metadata": none }))));
        assert!(setup_of(&ask).0.metadata.is_none(), "{none}");
        assert!(!after(&ask).contains("Setup context"), "{none}");
    }
}

/// The member's edit renames it and picks its team's models; what the agent
/// hands over stays as it was, and the yes makes it as edited.
#[test]
fn a_member_edits_the_name_and_team_and_the_metadata_stays() {
    let mut w = World::new();
    let home = w.thread(None, "Plan the week");
    let ask = raised(&w.ok(World::agent(&home), propose(json!({ "name": "Books", "hive": { "model": { "model": "a" } }, "metadata": "Close by the 5th" }))));
    let patch = json!({ "kind": "change", "proposal": { "kind": "project_setup", "name": "Bookkeeping", "hive": { "model": { "model": "b" }, "at_once": 4 }, "metadata": "never the member's to set" } });
    w.ok(w.member(), command("ask.edit", json!({ "ask": ask.id, "part": ask.parts[0].id, "patch": patch })));
    let edited = w.ask(&ask.id);
    let (setup, _) = setup_of(&edited);
    assert_eq!((setup.name.as_str(), setup.metadata), ("Bookkeeping", Some(json!("Close by the 5th"))));
    assert!(after(&edited).contains("Setup context: Included"));
    answer(&mut w, &edited, AnswerValue::Yes).expect("made as edited");
    let project = project_named(&w, "Bookkeeping").expect("made as edited");
    let hive = roles_of(&w, &project.id).into_iter().find(|r| r.project_role == Some(ProjectRole::Hive)).unwrap();
    assert_eq!((hive.model.as_deref(), hive.at_once), (Some("b"), Some(4)));
}

/// An ask raised before setups were a name and a team, its other sections
/// still in the command: they are left out, never refused.
#[test]
fn a_section_no_longer_proposed_is_left_out() {
    let mut w = World::new();
    let home = w.thread(None, "Plan the week");
    let ask = raised(&w.ok(
        World::agent(&home),
        propose(json!({ "name": "Books", "summary": "Monthly close", "roles": [{ "name": "Research" }], "rules": ["Keep receipts"], "outcomes": [{ "title": "Close March" }], "first_discussion": { "title": "Kickoff", "opening": "Hello" } })),
    ));
    let said = serde_json::to_string(&ask.parts[0]).unwrap();
    for never in ["Monthly close", "Research", "Keep receipts", "Close March", "Kickoff"] {
        assert!(!said.contains(never), "{never} in {said}");
    }
    answer(&mut w, &ask, AnswerValue::Yes).expect("the member's yes makes it");
    let project = project_named(&w, "Books").expect("made");
    assert_eq!(roles_of(&w, &project.id).len(), 2);
    assert!(w.store.all::<Rule>().unwrap().is_empty() && w.store.all::<Outcome>().unwrap().is_empty());
    let threads: Vec<String> = w.store.all::<Thread>().unwrap().into_iter().filter(|t| t.project.as_ref() == Some(&project.id)).map(|t| t.title).collect();
    assert_eq!(threads, ["Project setup"]);
}

/// A sealed Hive's `project.create` is asked of the member; his edit names
/// the new project's models (his alone to choose) and the yes makes it
/// with them, while the thread itself is still refused naming them (P2-1).
#[test]
fn a_member_picks_a_new_projects_models_in_its_ask() {
    let mut w = World::new();
    w.harness("a harness");
    let vault = w.project("Client books");
    let compartment: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Client".into(), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: vault.clone(), compartment: Some(compartment) }));
    let hive = w.hive(&vault);
    let refused = w.refused(World::agent(&hive), command("project.create", json!({ "name": "Side work", "hive": { "model": "m", "harness": "a harness" } })));
    assert!(matches!(refused, Rejected::MembersOnly { .. }), "{refused:?}");
    let ask = raised(&w.ok(World::agent(&hive), command("project.create", json!({ "name": "Side work" }))));
    let part = ask.parts[0].id.clone();
    let patch = json!({ "kind": "change", "proposal": { "kind": "project_create", "name": "Side project", "hive": { "model": "m", "harness": "a harness" } } });
    w.ok(w.member(), command("ask.edit", json!({ "ask": ask.id, "part": part, "patch": patch })));
    let PartSpec::Change { of: Some(ChangeOf::Setting { command: kept }), .. } = &w.ask(&ask.id).parts[0].spec else { panic!() };
    let Command::ProjectCreate(create) = &**kept else { panic!("{kept:?}") };
    assert_eq!((create.name.as_str(), create.hive.as_ref().map(|m| m.model.as_str())), ("Side project", Some("m")));
    answer(&mut w, &ask, AnswerValue::Yes).expect("the member's yes makes it");
    let project = project_named(&w, "Side project").expect("made as edited");
    let hive_role = roles_of(&w, &project.id).into_iter().find(|r| r.project_role == Some(ProjectRole::Hive)).unwrap();
    assert_eq!(hive_role.model.as_deref(), Some("m"));
}

/// Only `project.propose` raises one: `ask.raise` refuses a part about a
/// project's setup, and a member makes a project with `project.create`.
#[test]
fn only_an_agent_proposes_and_only_through_its_command() {
    let mut w = World::new();
    let home = w.thread(None, "Plan the week");
    let setup: ProjectSetup = serde_json::from_value(json!({ "name": "Books" })).unwrap();
    let raise = command(
        "ask.raise",
        json!({
            "title": "A project",
            "context": CONTEXT,
            "parts": [{ "kind": "change", "of": { "kind": "project_setup", "setup": setup }, "after": "Books" }]
        }),
    );
    let refused = w.refused(World::agent(&home), raise);
    assert!(refused.to_string().contains("project.propose"), "{refused}");
    let member = w.member();
    let refused = w.refused(member, propose(json!({ "name": "Books" })));
    assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
    // An agent's proposal says why, for someone not in the loop.
    let refused = w.refused(World::agent(&home), propose(json!({ "name": "Books", "context": "ok" })));
    assert!(matches!(refused, Rejected::Invalid { .. }), "{refused:?}");
    assert!(w.store.all::<Ask>().unwrap().is_empty());
}

/// What the record would refuse at the yes is refused now: no name, a team
/// with no model or none at once.
#[test]
fn what_the_yes_would_refuse_is_refused_now() {
    let mut w = World::new();
    let home = w.thread(None, "Plan the week");
    let cases = [
        json!({ "name": "  " }),
        json!({ "name": "Books\nand more" }),
        json!({ "name": "Books", "hive": { "model": { "model": "  " } } }),
        json!({ "name": "Books", "hive": { "model": { "model": "m", "harness": "not added" } } }),
        json!({ "name": "Books", "workhorse": { "model": { "model": "m" }, "at_once": 0 } }),
    ];
    for case in cases {
        w.refused(World::agent(&home), propose(case.clone()));
    }
    assert!(w.store.all::<Ask>().unwrap().is_empty(), "nothing was asked");
}

/// A sealed thread's proposal says the project is made open, and hands it
/// nothing: metadata is refused, never asked, and its opening names neither
/// the thread's role nor its project.
#[test]
fn a_sealed_proposal_is_made_open_and_hands_over_nothing() {
    let mut w = World::new();
    let hive = sealed_hive(&mut w);
    let leak = json!({ "name": "Side work", "metadata": { "client": "what the vault holds" } });
    match w.refused(World::agent(&hive), propose(leak)) {
        Rejected::Invalid { reason } => assert!(reason.contains("takes no metadata") && !reason.contains("vault holds"), "{reason}"),
        other => panic!("{other:?}"),
    }
    assert!(w.store.all::<Ask>().unwrap().is_empty(), "nothing was asked");

    let ask = raised(&w.ok(World::agent(&hive), propose(json!({ "name": "Side work" }))));
    assert!(setup_of(&ask).1, "proposed from a sealed side");
    assert!(after(&ask).contains(OPEN_WORDS), "{}", after(&ask));
    assert!(serde_json::to_string(&ask.parts[0].blocks).unwrap().contains(OPEN_WORDS));
    answer(&mut w, &ask, AnswerValue::Yes).expect("the member's yes makes it");
    let made = project_named(&w, "Side work").expect("made");
    assert!(made.compartment.is_none(), "made open, never in the compartment it was asked from");
    let setup = w.store.find::<Thread>(made.setup_thread.as_ref().unwrap().as_str()).unwrap().unwrap();
    let opening = &setup.queued[0].text;
    assert!(!opening.contains("Client books") && !opening.contains("Handed over"), "{opening}");
    assert_eq!(setup.origin, ThreadOrigin::Member { member: w.owner.clone() }, "the member's, naming no sealed thread");
}

/// A proposal raised in the open, its project sealed since: its metadata no
/// longer crosses. The yes makes nothing and the ask stays open.
#[test]
fn metadata_never_crosses_a_wall_raised_since() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let hive = w.hive(&launch);
    let ask = raised(&w.ok(World::agent(&hive), propose(json!({ "name": "Side work", "metadata": "What the launch learned" }))));
    assert!(!setup_of(&ask).1, "open when it was proposed");
    let compartment: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Client".into(), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: launch, compartment: Some(compartment) }));
    assert_eq!(w.ask(&ask.id).state, AskState::Open, "the premise: still to answer");
    match answer(&mut w, &ask, AnswerValue::Yes).expect_err("it hands over what is sealed now") {
        Rejected::Invalid { reason } => assert!(reason.contains("takes no metadata"), "{reason}"),
        other => panic!("{other:?}"),
    }
    assert!(project_named(&w, "Side work").is_none(), "no project");
    assert_eq!(w.ask(&ask.id).state, AskState::Open);
}

/// A yes the record can no longer make as proposed (its Hive's harness
/// removed since) makes nothing: no project, no role, and the ask stays
/// open and unanswered for the member to edit and answer again. A no
/// makes nothing either.
#[test]
fn a_yes_that_cannot_be_made_makes_nothing_and_keeps_the_ask_open() {
    let mut w = World::new();
    w.harness("a harness");
    let home = w.thread(None, "Plan the week");
    let ask = raised(&w.ok(World::agent(&home), propose(json!({ "name": "Books", "hive": { "model": { "model": "m", "harness": "a harness" } } }))));
    w.ok(w.member(), Command::HarnessRemove(OnHarness { harness: "a harness".into() }));
    let projects = w.store.all::<Project>().unwrap().len();
    let threads = w.store.all::<Thread>().unwrap().len();
    answer(&mut w, &ask, AnswerValue::Yes).expect_err("the yes cannot be made as proposed");
    assert!(project_named(&w, "Books").is_none(), "no project");
    assert_eq!(w.store.all::<Project>().unwrap().len(), projects);
    assert_eq!(w.store.all::<Thread>().unwrap().len(), threads, "no setup discussion");
    let open = w.ask(&ask.id);
    assert_eq!(open.state, AskState::Open);
    assert!(open.parts[0].answer.is_none(), "still to answer");

    let other = raised(&w.ok(World::agent(&home), propose(json!({ "name": "Garden" }))));
    answer(&mut w, &other, AnswerValue::No).expect("a no is taken");
    assert!(project_named(&w, "Garden").is_none(), "a no makes nothing");
}
