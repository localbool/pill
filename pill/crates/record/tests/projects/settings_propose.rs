//! Several settings proposed to the member as one ask (`settings.propose`):
//! a part each, with why, every one checked as a thread's own setting is
//! checked before it is asked, all in one project. Together (the default),
//! nothing is made until every part is answered, and then every yes is made
//! at once, or none when what one was asked about changed since. Apart,
//! each yes is made as it is given.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use serde_json::json;

const WHY: &str = "The member asked to set up research for the spring launch, so these changes add a research role, a rule for it and a slower check-in.";

fn command(name: &str, args: serde_json::Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"))
}

fn propose(changes: Vec<serde_json::Value>, together: bool) -> Command {
    command(
        "settings.propose",
        json!({
            "title": "Set up research",
            "context": WHY,
            "together": together,
            "changes": changes,
        }),
    )
}

fn role_create(project: &ProjectId) -> serde_json::Value {
    json!({ "change": { "name": "role.create", "args": { "scope": { "kind": "project", "project": project }, "name": "Research", "text": "Long reading and careful summaries" } }, "why": "Reading needs its own role" })
}

fn rule_add(project: &ProjectId) -> serde_json::Value {
    json!({ "change": { "name": "rule.add", "args": { "scope": { "kind": "project", "project": project }, "text": "Cite every source you summarise" } }, "why": "" })
}

fn heartbeat(project: &ProjectId) -> serde_json::Value {
    json!({ "change": { "name": "project.set_hive_heartbeat", "args": { "project": project, "minutes": 30 } }, "why": "Research moves slowly" })
}

fn raised(applied: &Applied) -> Ask {
    match &applied.output {
        Output::Raised { ask } => (**ask).clone(),
        other => panic!("asked of the member: {other:?}"),
    }
}

fn answer(ask: &Ask, part: &str, value: AnswerValue) -> Command {
    Command::AskAnswer(AskAnswer {
        retention_sources: Default::default(),
        note_files: Vec::new(),
        note_stored: Vec::new(),
        note_refs: Vec::new(),
        kept_files: Vec::new(),
        ask: ask.id.clone(),
        part: part.into(),
        value,
        through: "the app".into(),
        note: String::new(),
        expect_rev: None,
    })
}

fn research(w: &World, project: &ProjectId) -> Option<Role> {
    w.store.all::<Role>().unwrap().into_iter().find(|r| r.name == "Research" && r.scope == Scope::Project { project: project.clone() })
}

fn cited(w: &World) -> bool {
    w.store.all::<Rule>().unwrap().into_iter().any(|r| r.text == "Cite every source you summarise" && r.state == RuleState::Active)
}

fn heartbeat_of(w: &World, project: &ProjectId) -> Option<u32> {
    w.store.find::<Project>(project.as_str()).unwrap().unwrap().settings.hive_heartbeat_mins
}

/// One ask, a part each, together, the member's: each part a setting's
/// change that names what it is and why, and nothing made before his yes.
#[test]
fn a_bundle_is_one_ask_of_the_member_with_a_part_each() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let hive = w.hive(&launch);
    let sent = w.ok(World::agent(&hive), propose(vec![role_create(&launch), rule_add(&launch), heartbeat(&launch)], true));
    let ask = raised(&sent);
    assert_eq!(ask.title, "Set up research");
    assert_eq!(ask.brief.context, WHY);
    assert!(ask.together);
    assert!(ask.for_hive.is_none(), "a setting is the member's to answer");
    assert_eq!(ask.parts.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), ["c1", "c2", "c3"]);
    for part in &ask.parts {
        assert!(matches!(&part.spec, PartSpec::Change { of: Some(ChangeOf::Setting { .. }), .. }), "{:?}", part.spec);
        let Some(ReviewBlock::Meta(header)) = part.blocks.first() else { panic!("a header first: {:?}", part.blocks) };
        assert_eq!(header.items[0].label, "What");
    }
    let PartSpec::Change { of: Some(ChangeOf::Setting { command }), .. } = &ask.parts[0].spec else { unreachable!() };
    assert_eq!(command.name(), "role.create");
    assert_eq!(events_of(&sent.events, EventKind::SettingAsked).len(), 3);
    assert!(events_of(&sent.events, EventKind::SettingChanged).is_empty());
    assert!(research(&w, &launch).is_none() && !cited(&w) && heartbeat_of(&w, &launch).is_none(), "made before his yes");
}

/// The rows a part's blocks draw, its header's among them: a label, its
/// value and its note each.
fn drawn(part: &Part) -> Vec<(String, String, String)> {
    part.blocks
        .iter()
        .filter_map(|block| match block {
            ReviewBlock::Meta(meta) => Some(meta.items.iter().map(|i| (i.label.clone(), i.value.clone(), i.note.clone()))),
            _ => None,
        })
        .flatten()
        .collect()
}

/// A bundled role and rule draw what they set and nothing else: the header
/// (what it is and why), then their own fields, never a row for each field
/// left alone. Edited, they are drawn anew the same way with the header
/// kept, and the asker is told of each by what it is.
#[test]
fn a_bundled_role_and_rule_draw_only_what_they_set_and_keep_their_header_when_edited() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let hive = w.hive(&launch);
    let mut role = role_create(&launch);
    role["change"]["args"]["at_once"] = json!(2);
    role["change"]["args"]["reads_only"] = json!(true);
    let ask = raised(&w.ok(World::agent(&hive), propose(vec![role, rule_add(&launch)], true)));
    let row = |label: &str, value: &str| (label.to_owned(), value.to_owned(), String::new());
    assert_eq!(
        drawn(&ask.parts[0]),
        vec![
            row("What", "Create the role Research"),
            row("Why", "Reading needs its own role"),
            row("When to use", "Long reading and careful summaries"),
            row("Threads at once", "2"),
            row("Read only", "On"),
            row("Scope", "Spring launch"),
        ]
    );
    assert_eq!(drawn(&ask.parts[1]), vec![row("What", "Add a rule"), row("Text", "Cite every source you summarise"), row("Scope", "Spring launch")]);

    let member = w.member();
    let edit = command("ask.edit", json!({ "ask": ask.id, "part": "c1", "patch": { "kind": "change", "proposal": { "kind": "role", "name": "Reading", "clear_at_once": true } } }));
    w.ok(member, edit);
    let ask = w.store.find::<Ask>(ask.id.as_str()).unwrap().unwrap();
    assert_eq!(
        drawn(&ask.parts[0]),
        vec![
            row("What", "Create the role Reading"),
            row("Why", "Reading needs its own role"),
            row("When to use", "Long reading and careful summaries"),
            row("Read only", "On"),
            row("Scope", "Spring launch"),
        ]
    );
}

/// A new role given a place called "None" says so: a grant is read off what
/// is given, never off its name. The half that gives nothing is not said.
#[test]
fn a_new_roles_place_called_none_is_said() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let hive = w.hive(&launch);
    let place = w.place("None", 1);
    let mut role = role_create(&launch);
    role["change"]["args"]["may_use"] = json!({ "places": [place], "connections": [] });
    let ask = raised(&w.ok(World::agent(&hive), propose(vec![role], true)));
    let rows = drawn(&ask.parts[0]);
    assert!(rows.contains(&("Places".to_owned(), "None".to_owned(), String::new())), "{rows:?}");
    assert!(!rows.iter().any(|(label, _, _)| label == "Integrations"), "{rows:?}");
}

/// Another project's rule or role changed in a bundle names that project in
/// its header, the one place the ask says whose it is.
#[test]
fn a_bundle_about_another_project_names_it_in_every_header() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let office = w.project("The office move");
    let hive = w.hive(&launch);
    let movers = w.role("Movers", |r| r.scope = Scope::Project { project: office.clone() });
    let member = w.member();
    let rule: RuleId = made(&w.ok(member, command("rule.add", json!({ "scope": { "kind": "project", "project": office }, "text": "Book the lift first" }))));
    let ask = raised(&w.ok(
        World::agent(&hive),
        propose(
            vec![
                json!({ "change": { "name": "role.update", "args": { "role": movers, "may_decide": ["spends"] } }, "why": "Vans are paid on the day" }),
                json!({ "change": { "name": "rule.edit", "args": { "rule": rule, "text": "Book the lift and the van first" } }, "why": "The van was missed" }),
            ],
            true,
        ),
    ));
    let what = |part: &Part| drawn(part).into_iter().find(|(label, _, _)| label == "What").map(|(_, value, _)| value).unwrap();
    assert_eq!(what(&ask.parts[0]), "Change the role Movers in The office move: can approve");
    assert_eq!(what(&ask.parts[1]), "Change a rule in The office move");
}

/// Only a thread proposes; one to twelve changes; all in one project.
#[test]
fn a_bundle_is_a_threads_of_one_to_twelve_changes_in_one_project() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let books = w.project("Books");
    let hive = w.hive(&launch);
    let member = w.member();
    let refused = w.refused(member, propose(vec![rule_add(&launch)], true));
    assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
    let refused = w.refused(World::agent(&hive), propose(Vec::new(), true));
    assert!(refused.to_string().contains("1 to 12"), "{refused}");
    let refused = w.refused(World::agent(&hive), propose((0..13).map(|_| rule_add(&launch)).collect(), true));
    assert!(refused.to_string().contains("1 to 12"), "{refused}");
    let refused = w.refused(World::agent(&hive), propose(vec![rule_add(&launch), heartbeat(&books)], true));
    assert!(refused.to_string().contains("same project"), "{refused}");
    let mut long = rule_add(&launch);
    long["why"] = json!("why\nnot");
    let refused = w.refused(World::agent(&hive), propose(vec![long], true));
    assert!(refused.to_string().contains("why"), "{refused}");
    let thin = command("settings.propose", json!({ "title": "Set up", "context": "ok", "changes": [rule_add(&launch)] }));
    w.refused(World::agent(&hive), thin);
}

/// A change naming a row across a sealed wall is refused exactly as one
/// naming a row that is not there.
#[test]
fn a_sealed_row_reads_as_one_not_there() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let vault = w.project("Vault");
    let sealed: CompartmentId = made(&w.ok(w.member(), command("compartment.create", json!({ "name": "Vault", "sealed": true }))));
    w.ok(w.member(), command("project.set_compartment", json!({ "project": vault, "compartment": sealed })));
    let hidden = w.role("Keeper", |r| r.scope = Scope::Project { project: vault.clone() });
    let missing = "rol_01ARZ3NDEKTSV4RRFFQ69G5FAV";
    let hive = w.hive(&launch);
    let rename = |role: &str| json!({ "change": { "name": "role.update", "args": { "role": role, "name": "Renamed" } }, "why": "" });
    let sealed_refusal = w.refused(World::agent(&hive), propose(vec![rule_add(&launch), rename(hidden.as_str())], true));
    let missing_refusal = w.refused(World::agent(&hive), propose(vec![rule_add(&launch), rename(missing)], true));
    let (Rejected::NotFound { row: a }, Rejected::NotFound { row: b }) = (&sealed_refusal, &missing_refusal) else {
        panic!("{sealed_refusal:?} / {missing_refusal:?}");
    };
    assert_eq!(a.kind, b.kind);
    assert_eq!(sealed_refusal.to_string().replace(hidden.as_str(), "X"), missing_refusal.to_string().replace(missing, "X"));
}

/// Together: one yes makes nothing; the last answer makes every yes, in
/// order, and a no is left out.
#[test]
fn together_every_yes_is_made_once_all_are_answered() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let hive = w.hive(&launch);
    let ask = raised(&w.ok(World::agent(&hive), propose(vec![role_create(&launch), rule_add(&launch), heartbeat(&launch)], true)));
    w.ok(w.member(), answer(&ask, "c1", AnswerValue::Yes));
    assert!(research(&w, &launch).is_none(), "made before every part was answered");
    w.ok(w.member(), answer(&ask, "c2", AnswerValue::No));
    assert!(research(&w, &launch).is_none() && !cited(&w));
    let last = w.ok(w.member(), answer(&ask, "c3", AnswerValue::Yes));
    assert!(research(&w, &launch).is_some());
    assert!(!cited(&w), "a no is never made");
    assert_eq!(heartbeat_of(&w, &launch), Some(30));
    assert_eq!(events_of(&last.events, EventKind::SettingChanged).len(), 2);
    let ask = w.ask(&ask.id);
    assert_eq!(ask.state, AskState::Answered);
    for id in ["c1", "c3"] {
        assert!(ask.part(id).and_then(|p| p.answer.as_ref()).is_some_and(|a| a.used.is_some()), "{id} used");
    }
}

/// Apart: each yes is made as it is given.
#[test]
fn apart_each_yes_is_made_as_it_is_given() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let hive = w.hive(&launch);
    let ask = raised(&w.ok(World::agent(&hive), propose(vec![rule_add(&launch), heartbeat(&launch)], false)));
    assert!(!ask.together);
    w.ok(w.member(), answer(&ask, "c2", AnswerValue::Yes));
    assert_eq!(heartbeat_of(&w, &launch), Some(30));
    assert!(!cited(&w));
    w.ok(w.member(), answer(&ask, "c1", AnswerValue::Yes));
    assert!(cited(&w));
}

/// A role changed after the bundle was asked: nothing of it is made, the
/// ask is withdrawn saying why, and the thread is told.
#[test]
fn a_role_changed_since_stops_the_whole_bundle() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let reviewer = w.role("Reviewer", |r| r.scope = Scope::Project { project: launch.clone() });
    let hive = w.hive(&launch);
    let limit = json!({ "change": { "name": "role.update", "args": { "role": reviewer, "at_once": 2 } }, "why": "Two reviews at a time" });
    let ask = raised(&w.ok(World::agent(&hive), propose(vec![limit, rule_add(&launch)], true)));
    // The member changes the role meanwhile.
    w.ok(w.member(), command("role.update", json!({ "role": reviewer, "text": "Reviews drafts" })));
    w.ok(w.member(), answer(&ask, "c1", AnswerValue::Yes));
    w.ok(w.member(), answer(&ask, "c2", AnswerValue::Yes));
    let row = w.store.find::<Role>(reviewer.as_str()).unwrap().unwrap();
    assert_eq!(row.at_once, None, "made though the role changed");
    assert!(!cited(&w), "half a bundle made");
    let ask = w.ask(&ask.id);
    assert_eq!(ask.state, AskState::Withdrawn);
    let note = ask.withdrawn.map(|w| w.note).unwrap_or_default();
    assert!(note.contains("Reviewer") && note.contains("none of these changes"), "{note}");
}

/// A role changed by an earlier part of the same bundle does not stop a
/// later part about the same role: the bundle was weighed whole first.
#[test]
fn two_parts_about_one_role_are_both_made() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let reviewer = w.role("Reviewer", |r| r.scope = Scope::Project { project: launch.clone() });
    let hive = w.hive(&launch);
    let limit = json!({ "change": { "name": "role.update", "args": { "role": reviewer, "at_once": 2 } }, "why": "" });
    let words = json!({ "change": { "name": "role.update", "args": { "role": reviewer, "text": "Reviews every draft" } }, "why": "" });
    let ask = raised(&w.ok(World::agent(&hive), propose(vec![limit, words], true)));
    w.ok(w.member(), answer(&ask, "c1", AnswerValue::Yes));
    w.ok(w.member(), answer(&ask, "c2", AnswerValue::Yes));
    let row = w.store.find::<Role>(reviewer.as_str()).unwrap().unwrap();
    assert_eq!(row.at_once, Some(2));
    assert_eq!(row.text, "Reviews every draft");
}

/// A role's change that changes nothing is refused, naming it, never asked.
#[test]
fn a_change_that_changes_nothing_is_refused() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let reviewer = w.role("Reviewer", |r| r.scope = Scope::Project { project: launch.clone() });
    let hive = w.hive(&launch);
    let same = json!({ "change": { "name": "role.update", "args": { "role": reviewer, "name": "Reviewer" } }, "why": "" });
    let refused = w.refused(World::agent(&hive), propose(vec![rule_add(&launch), same], true));
    assert!(refused.to_string().contains("changes nothing"), "{refused}");
}

/// An outcome and a routine proposed in a bundle are asked as their own
/// commands ask them, and made with the rest once every part is answered.
#[test]
fn an_outcome_and_a_routine_ride_in_a_bundle() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let hive = w.hive(&launch);
    let routine = json!({ "change": { "name": "routine.propose", "args": { "scope": { "kind": "project", "project": launch }, "name": "Weekly digest", "when": { "kind": "manual" }, "does": { "kind": "turn", "text": "Sum up the week's reading" } } }, "why": "" });
    let outcome = json!({ "change": { "name": "outcome.propose", "args": { "project": launch, "title": "Reading list done", "statement": "Every source read" } }, "why": "" });
    let ask = raised(&w.ok(World::agent(&hive), propose(vec![routine, outcome, rule_add(&launch)], true)));
    assert!(matches!(&ask.parts[0].spec, PartSpec::Change { of: Some(ChangeOf::Routine { .. }), .. }));
    assert!(matches!(&ask.parts[1].spec, PartSpec::Change { of: Some(ChangeOf::Outcome { .. }), .. }));
    w.ok(w.member(), answer(&ask, "c1", AnswerValue::Yes));
    assert!(w.store.all::<Routine>().unwrap().iter().all(|r| r.name != "Weekly digest"), "made before every part was answered");
    w.ok(w.member(), answer(&ask, "c2", AnswerValue::Yes));
    w.ok(w.member(), answer(&ask, "c3", AnswerValue::Yes));
    assert!(w.store.all::<Routine>().unwrap().iter().any(|r| r.name == "Weekly digest"));
    assert!(cited(&w));
}

/// Two yeses of different kinds in one bundle are one bundle: a role
/// changed since stops the outcome that rode with it too, and nothing is
/// made.
#[test]
fn a_lapsed_setting_stops_an_outcome_in_its_bundle() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let reviewer = w.role("Reviewer", |r| r.scope = Scope::Project { project: launch.clone() });
    let hive = w.hive(&launch);
    let limit = json!({ "change": { "name": "role.update", "args": { "role": reviewer, "at_once": 2 } }, "why": "" });
    let outcome = json!({ "change": { "name": "outcome.propose", "args": { "project": launch, "title": "Reviews on time", "statement": "Every draft reviewed in a day" } }, "why": "" });
    let ask = raised(&w.ok(World::agent(&hive), propose(vec![limit, outcome], true)));
    w.ok(w.member(), command("role.update", json!({ "role": reviewer, "text": "Reviews drafts" })));
    w.ok(w.member(), answer(&ask, "c1", AnswerValue::Yes));
    w.ok(w.member(), answer(&ask, "c2", AnswerValue::Yes));
    assert!(w.store.all::<Outcome>().unwrap().iter().all(|o| o.title != "Reviews on time"), "an outcome outlived its bundle's lapse");
    assert_eq!(w.store.find::<Role>(reviewer.as_str()).unwrap().unwrap().at_once, None);
    let ask = w.ask(&ask.id);
    assert_eq!(ask.state, AskState::Withdrawn);
    let note = ask.withdrawn.map(|w| w.note).unwrap_or_default();
    assert!(note.contains("none of these changes"), "{note}");
}

/// Apart, a part that lapsed is spent alone: the rest stay open and are
/// made as each is answered, and the member reads why that one was not.
#[test]
fn apart_a_lapsed_part_leaves_the_rest_answerable() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let reviewer = w.role("Reviewer", |r| r.scope = Scope::Project { project: launch.clone() });
    let hive = w.hive(&launch);
    let limit = json!({ "change": { "name": "role.update", "args": { "role": reviewer, "at_once": 2 } }, "why": "" });
    let ask = raised(&w.ok(World::agent(&hive), propose(vec![limit, rule_add(&launch)], false)));
    w.ok(w.member(), command("role.update", json!({ "role": reviewer, "text": "Reviews drafts" })));
    w.ok(w.member(), answer(&ask, "c1", AnswerValue::Yes));
    assert_eq!(w.store.find::<Role>(reviewer.as_str()).unwrap().unwrap().at_once, None, "made though the role changed");
    let open = w.ask(&ask.id);
    assert_eq!(open.state, AskState::Open, "the other part was withdrawn with it");
    assert!(open.part("c1").and_then(|p| p.answer.as_ref()).is_some_and(|a| a.used.is_some()));
    assert!(open.updates.iter().any(|u| u.reason.contains("Reviewer")), "{:?}", open.updates);
    w.ok(w.member(), answer(&ask, "c2", AnswerValue::Yes));
    assert!(cited(&w));
    assert_eq!(w.ask(&ask.id).state, AskState::Answered);
    // Told whole at the end: the lapsed part as not made, never a plain yes.
    let said = told(&w, &hive);
    assert!(said.contains("yes, not made:"), "{said}");
    assert_eq!(said.matches(": yes").count(), said.matches(": yes, not made:").count() + 1, "only the rule's yes is a plain yes: {said}");
}

/// What the hub last queued on a thread to tell it of answers.
fn told(w: &World, thread: &ThreadId) -> String {
    w.store
        .find::<Thread>(thread.as_str())
        .unwrap()
        .unwrap()
        .queued
        .iter()
        .rev()
        .find(|m| m.id.starts_with(pill_record::TOLD))
        .map(|m| m.text.clone())
        .unwrap_or_default()
}

/// Apart, the last part lapsing never withdraws the ask: it is answered,
/// and the asker is told both the yes that was made and the one that was
/// not.
#[test]
fn apart_last_lapsed_part_still_tells_earlier_yeses() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let reviewer = w.role("Reviewer", |r| r.scope = Scope::Project { project: launch.clone() });
    let hive = w.hive(&launch);
    let limit = json!({ "change": { "name": "role.update", "args": { "role": reviewer, "at_once": 2 } }, "why": "" });
    let ask = raised(&w.ok(World::agent(&hive), propose(vec![rule_add(&launch), limit], false)));
    w.ok(w.member(), answer(&ask, "c1", AnswerValue::Yes));
    assert!(cited(&w), "the rule is made as its yes is given");
    w.ok(w.member(), command("role.update", json!({ "role": reviewer, "text": "Reviews drafts" })));
    w.ok(w.member(), answer(&ask, "c2", AnswerValue::Yes));
    assert_eq!(w.store.find::<Role>(reviewer.as_str()).unwrap().unwrap().at_once, None, "made though the role changed");
    let done = w.ask(&ask.id);
    assert_eq!(done.state, AskState::Answered, "withdrawn though a part was made");
    assert!(done.part("c2").and_then(|p| p.answer.as_ref()).is_some_and(|a| a.lapsed.is_some()));
    let said = told(&w, &hive);
    assert!(said.contains("Cite every source") || said.contains("rule"), "{said}");
    assert!(said.contains("yes, not made:") && said.contains("Reviewer"), "{said}");
}

/// A setting the record refuses as it is made, though its row did not
/// change (its harness removed since), rolls back the outcome that rode in
/// its bundle: nothing is made, and the ask stays open.
#[test]
fn a_refused_setting_rolls_back_an_outcome_in_its_bundle() {
    let mut w = World::new();
    w.harness("a harness");
    let launch = w.project("Spring launch");
    let reviewer = w.role("Reviewer", |r| r.scope = Scope::Project { project: launch.clone() });
    let hive = w.hive(&launch);
    let model = json!({ "change": { "name": "role.update", "args": { "role": reviewer, "model": "m", "harness": "a harness" } }, "why": "" });
    let outcome = json!({ "change": { "name": "outcome.propose", "args": { "project": launch, "title": "Reviews on time" } }, "why": "" });
    let ask = raised(&w.ok(World::agent(&hive), propose(vec![model, outcome], true)));
    let rev = w.store.find::<Role>(reviewer.as_str()).unwrap().unwrap().rev;
    w.ok(w.member(), Command::HarnessRemove(OnHarness { harness: "a harness".into() }));
    assert_eq!(w.store.find::<Role>(reviewer.as_str()).unwrap().unwrap().rev, rev, "the role itself is as it was");
    w.ok(w.member(), answer(&ask, "c1", AnswerValue::Yes));
    let refused = w.refused(w.member(), answer(&ask, "c2", AnswerValue::Yes));
    assert!(matches!(refused, Rejected::Conflict { .. }), "{refused:?}");
    assert!(w.store.all::<Outcome>().unwrap().iter().all(|o| o.title != "Reviews on time"), "an outcome outlived its bundle's refusal");
    assert_eq!(w.ask(&ask.id).state, AskState::Open);
}

/// The asker is told each bundled change apart, by what it is, never the
/// same words for every line.
#[test]
fn each_bundled_change_is_told_by_what_it_is() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let hive = w.hive(&launch);
    let ask = raised(&w.ok(World::agent(&hive), propose(vec![role_create(&launch), heartbeat(&launch)], true)));
    w.ok(w.member(), answer(&ask, "c1", AnswerValue::Yes));
    w.ok(w.member(), answer(&ask, "c2", AnswerValue::Yes));
    let told = w.store.find::<Thread>(hive.as_str()).unwrap().unwrap().queued.iter().rev().find(|m| m.id.starts_with(pill_record::TOLD)).map(|m| m.text.clone()).unwrap_or_default();
    assert!(told.contains("Research") && !told.contains("The proposed change"), "{told}");
}
