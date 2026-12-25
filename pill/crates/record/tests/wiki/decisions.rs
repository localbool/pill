//! Wave HM-5: the decision ledger. A decision is recorded in a project,
//! supersedes an active one of the same project atomically, or is
//! retracted; who may is held as outward actions are (a project's thread
//! its own project, never across a sealed compartment, never a contact's);
//! an owner's decision is changed by a thread only in a turn of the
//! member's own message. Memory's curated tier keeps active and superseded
//! ones (soft supersession, owner or agent provenance) and drops a
//! retracted one; and the hub captures only where a listed Discussion's
//! project remembers. (A Discussion's pulse delta telling them is shown in
//! `project_pulse_delta.rs`.)
//!
//! Every name here is synthetic. Run with
//! `cargo test -p pill-record --test wiki decisions::`.

use crate::common;

use std::collections::HashMap;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::{CuratedReach, SqliteStore};

fn record(args: serde_json::Value) -> Command {
    serde_json::from_value(serde_json::json!({ "name": "decision.record", "args": args })).unwrap()
}

fn retract(id: &DecisionId) -> Command {
    Command::DecisionRetract(DecisionRetract { id: id.clone() })
}

fn decided(applied: &Applied) -> (DecisionId, Option<DecisionId>) {
    match &applied.output {
        Output::Decision { id, superseded, .. } => (id.clone(), superseded.clone()),
        other => panic!("no decision: {other:?}"),
    }
}

fn row(w: &World, id: &DecisionId) -> DecisionRow {
    w.store.find::<DecisionRow>(id.as_str()).unwrap().expect("the decision is kept")
}

fn everything(store: &SqliteStore) -> CuratedReach {
    let projects = store.all::<Project>().unwrap().into_iter().map(|p| (p.id, 0)).collect::<Vec<_>>();
    CuratedReach { workspace: true, member: true, owner: true, projects, boards: Vec::new(), thread_role: None, viewer_thread: None, circle: None, walled_contacts: Vec::new() }
}

/// The curated documents of decisions, by row id: `(answered_by,
/// superseded_by)`.
fn docs(path: &std::path::Path) -> HashMap<String, (Option<String>, Option<String>)> {
    let conn = rusqlite::Connection::open(path).unwrap();
    let mut stmt = conn.prepare("SELECT row_id, answered_by, superseded_by FROM curated_doc WHERE kind = 'decision'").unwrap();
    stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, (r.get(1)?, r.get(2)?)))).unwrap().map(Result::unwrap).collect()
}

fn memory_off(w: &mut World, project: &ProjectId) {
    w.ok(w.member(), Command::ProjectSetMemory(ProjectSetMemory { project: project.clone(), on: false, from_start: false }));
    let ask = w.store.open_asks().unwrap().into_iter().find(|ask| ask.parts.iter().any(|part| part.answer.is_none())).expect("switching memory off is asked");
    w.ok(w.member(), Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), ask: ask.id, part: "p1".into(), value: AnswerValue::Yes, through: "the app".into(), note: String::new(), expect_rev: None }));
}

fn sealed_project(w: &mut World, name: &str) -> ProjectId {
    let project = w.project(name);
    let sealed: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: format!("{name} wall"), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: project.clone(), compartment: Some(sealed) }));
    project
}

/// The member records, supersedes and retracts; each step is one command,
/// its events in order, and the curated tier follows it in the same
/// transaction: active and superseded indexed (the superseded one naming
/// its successor, out of plain searches), retracted gone.
#[test]
fn a_decision_is_recorded_superseded_atomically_and_retracted() {
    let dir = std::env::temp_dir().join(format!("pill-decisions-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let mut w = World::with(SqliteStore::open(&path).unwrap());
    let launch = w.project("Spring launch");
    let plan = w.discussion(&launch, "Database choice");

    let first = w.ok(w.member(), record(serde_json::json!({ "project": launch, "title": "Main database", "statement": "Use  Postgres\nfor the main database", "rationale": "The team knows it.", "thread": plan, "message_id": "msg-1" })));
    let (pg, none) = decided(&first);
    assert_eq!(none, None);
    let kept = row(&w, &pg);
    assert_eq!((kept.statement.as_str(), kept.decided_by, kept.status), ("Use Postgres for the main database", DecisionAuthor::Owner, DecisionStatus::Active));
    assert_eq!((kept.thread.as_ref(), kept.message_id.as_deref()), (Some(&plan), Some("msg-1")));
    assert_eq!(events_of(&first.events, EventKind::DecisionRecorded).len(), 1);

    let second = w.ok(w.member(), record(serde_json::json!({ "project": launch, "title": "Main database", "statement": "Use MySQL for the main database", "supersedes": pg })));
    let (my, replaced) = decided(&second);
    assert_eq!(replaced.as_ref(), Some(&pg));
    let kinds: Vec<EventKind> = second.events.iter().map(|e| e.kind).collect();
    assert_eq!(kinds, [EventKind::DecisionRecorded, EventKind::DecisionSuperseded], "one step, both told");
    let old = row(&w, &pg);
    assert_eq!((old.status, old.superseded_by.as_ref()), (DecisionStatus::Superseded, Some(&my)));
    assert_eq!(row(&w, &my).supersedes.as_ref(), Some(&pg));

    // The curated tier: both kept, the old one naming what took its place
    // as M5's edges do (`decision:<id>`); a search finds both (soft
    // supersession: the hub demotes the old one for a question about now),
    // the old one with its successor's title.
    let indexed = docs(&path);
    assert_eq!(indexed[pg.as_str()], (Some("owner".into()), Some(format!("decision:{my}"))));
    assert_eq!(indexed[my.as_str()], (Some("owner".into()), None));
    let hits = w.store.curated_search(&everything(&w.store), "main database", &["decision"], None, None, 10).unwrap();
    let mut found: Vec<&str> = hits.iter().map(|h| h.row_id.as_str()).collect();
    found.sort_unstable();
    let mut both = [my.as_str(), pg.as_str()];
    both.sort_unstable();
    assert_eq!(found, both);
    let new = hits.iter().find(|h| h.row_id == my.as_str()).unwrap();
    let old = hits.iter().find(|h| h.row_id == pg.as_str()).unwrap();
    assert_eq!((new.superseded_by.as_deref(), new.answered_by.as_deref()), (None, Some("owner")));
    assert!(new.body.contains("decided by the owner"), "{}", new.body);
    assert_eq!(old.superseded_by, Some(format!("decision:{my}")));
    assert_eq!(old.superseded_by_title.as_deref(), Some("Main database"));
    assert!(pill_record::CURATED_KINDS.contains(&"decision"));

    // Superseding it again is refused: it is not active.
    let again = w.refused(w.member(), record(serde_json::json!({ "project": launch, "title": "Main database", "statement": "Use SQLite", "supersedes": pg })));
    assert!(matches!(again, Rejected::Invalid { .. }), "{again:?}");

    // Retracted: out of the index; retracting twice is refused.
    let gone = w.ok(w.member(), retract(&my));
    assert!(matches!(gone.output, Output::Decision { status: DecisionStatus::Retracted, .. }));
    assert_eq!(events_of(&gone.events, EventKind::DecisionRetracted).len(), 1);
    assert!(!docs(&path).contains_key(my.as_str()));
    // The old one is not put back: superseded still, its curated edge to
    // what is gone cleared (M5), so nothing points at a missing document.
    assert_eq!(row(&w, &pg).status, DecisionStatus::Superseded);
    assert_eq!(docs(&path)[pg.as_str()], (Some("owner".into()), None));
    assert!(matches!(w.refused(w.member(), retract(&my)), Rejected::Invalid { .. }));
    drop(w);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Each field is held to a clean line within its limit; a member names the
/// project; the thread named is one of the project's.
#[test]
fn fields_are_checked_and_a_member_names_the_project() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let other = w.project("Other");
    let theirs = w.discussion(&other, "Theirs");
    for args in [
        serde_json::json!({ "project": launch, "title": "  ", "statement": "S" }),
        serde_json::json!({ "project": launch, "title": "T", "statement": "\u{200B}" }),
        serde_json::json!({ "project": launch, "title": "x".repeat(121), "statement": "S" }),
        serde_json::json!({ "project": launch, "title": "T", "statement": "y".repeat(601) }),
        serde_json::json!({ "project": launch, "title": "T", "statement": "S", "rationale": "z".repeat(1_201) }),
        serde_json::json!({ "project": launch, "title": "T", "statement": "S", "message_id": "two words" }),
        serde_json::json!({ "title": "T", "statement": "S" }),
    ] {
        assert!(matches!(w.refused(w.member(), record(args.clone())), Rejected::Invalid { .. }), "{args}");
    }
    let refused = w.refused(w.member(), record(serde_json::json!({ "project": launch, "title": "T", "statement": "S", "thread": theirs })));
    assert!(matches!(refused, Rejected::NotFound { .. }), "another project's thread: {refused:?}");
}

/// A project's thread records its own project's decisions as an agent's,
/// naming itself; another project named is refused before it is looked
/// up, alike for one open, sealed or not there; another project's
/// decision is not there for it. A thread outside projects names a project
/// it sees; one across a sealed wall reads as none.
#[test]
fn who_may_record_and_retract_is_held_to_what_it_sees() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let open = w.project("Open other");
    let vault = sealed_project(&mut w, "Vault");
    let hive = w.hive(&launch);
    let worker = w.thread(Some(&launch), "Gateway work");
    let home = w.thread(None, "Home");

    let mine = w.ok(World::agent(&worker), record(serde_json::json!({ "title": "Retries", "statement": "Retry the gateway three times", "decided_by": "owner", "thread": hive })));
    let (id, _) = decided(&mine);
    let kept = row(&w, &id);
    assert_eq!((kept.project.clone(), kept.decided_by, kept.thread.clone()), (launch.clone(), DecisionAuthor::Agent, Some(worker.clone())), "a thread's is an agent's, its own");

    let missing = ProjectId::parse("prj_01JD0000000000000000000077").unwrap();
    for other in [&open, &vault, &missing] {
        let refused = w.refused(World::agent(&worker), record(serde_json::json!({ "project": other, "title": "T", "statement": "S" })));
        assert!(matches!(refused, Rejected::NotAllowed { .. }), "{other}: {refused:?}");
    }
    let theirs = decided(&w.ok(w.member(), record(serde_json::json!({ "project": open, "title": "Theirs", "statement": "Their call" })))).0;
    assert!(matches!(w.refused(World::agent(&worker), retract(&theirs)), Rejected::NotFound { .. }));
    let refused = w.refused(World::agent(&worker), record(serde_json::json!({ "title": "T", "statement": "S", "supersedes": theirs })));
    assert!(matches!(refused, Rejected::NotFound { .. }), "{refused:?}");

    // Outside projects: a project it sees, named; a sealed one as none.
    assert!(matches!(w.refused(World::agent(&home), record(serde_json::json!({ "title": "T", "statement": "S" }))), Rejected::Invalid { .. }));
    w.ok(World::agent(&home), record(serde_json::json!({ "project": launch, "title": "From home", "statement": "Ship on Tuesdays" })));
    let sealed = w.refused(World::agent(&home), record(serde_json::json!({ "project": vault, "title": "T", "statement": "S" })));
    let gone = w.refused(World::agent(&home), record(serde_json::json!({ "project": missing, "title": "T", "statement": "S" })));
    assert_eq!(format!("{sealed:?}").replace(vault.as_str(), "X"), format!("{gone:?}").replace(missing.as_str(), "X"), "sealed reads as not there");
    let vaulted = decided(&w.ok(w.member(), record(serde_json::json!({ "project": vault, "title": "Vault", "statement": "Sealed call" })))).0;
    assert!(matches!(w.refused(World::agent(&home), retract(&vaulted)), Rejected::NotFound { .. }));
}

/// An owner's decision is superseded or retracted by a thread only in a
/// turn of the member's own message; an agent's, by any thread of the
/// project.
#[test]
fn an_owners_decision_is_changed_by_a_thread_only_on_his_word() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let plan = w.discussion(&launch, "Plan");
    let owners = decided(&w.ok(w.member(), record(serde_json::json!({ "project": launch, "title": "Launch day", "statement": "Launch on Tuesday" })))).0;
    let agents = decided(&w.ok(World::agent(&plan), record(serde_json::json!({ "title": "Press", "statement": "Brief the press Monday" })))).0;

    assert!(matches!(w.refused(World::agent(&plan), retract(&owners)), Rejected::NotAllowed { .. }));
    let refused = w.refused(World::agent(&plan), record(serde_json::json!({ "title": "Launch day", "statement": "Launch on Wednesday", "supersedes": owners })));
    assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
    w.ok(World::agent(&plan), retract(&agents));

    // The member's own message starts the thread's turn: now it may.
    w.ok(w.member(), Command::ThreadSend(ThreadText { thread: plan.clone(), text: "Move launch to Wednesday".into(), mentions: Vec::new(), execution_target: None, draft: None }));
    assert_eq!(w.hub(Command::HubTurnWanted(TurnWanted { thread: plan.clone(), person_waiting: true, move_up_only_if_queued: false })).unwrap().output, Output::Started);
    let (wed, replaced) = decided(&w.ok(World::agent(&plan), record(serde_json::json!({ "title": "Launch day", "statement": "Launch on Wednesday", "supersedes": owners }))));
    assert_eq!(replaced, Some(owners.clone()));
    assert_eq!(row(&w, &wed).decided_by, DecisionAuthor::Agent, "still the agent's words");
}

/// The hub captures only from a listed Discussion of a project that
/// remembers, seen by the thread: never a worker, never with memory off;
/// the active decisions come back to dedupe against.
#[test]
fn the_capture_scope_is_a_remembering_discussion() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let plan = w.discussion(&launch, "Plan");
    let worker = w.thread(Some(&launch), "Gateway work");
    let home = w.thread(None, "Home");
    let active = decided(&w.ok(w.member(), record(serde_json::json!({ "project": launch, "title": "Launch day", "statement": "Launch on Tuesday" })))).0;
    let gone = decided(&w.ok(w.member(), record(serde_json::json!({ "project": launch, "title": "Old", "statement": "Old call" })))).0;
    w.ok(w.member(), retract(&gone));

    let (project, found) = w.store.decision_capture_scope(&plan).unwrap().expect("a Discussion remembers");
    assert_eq!(project, launch);
    assert_eq!(found.iter().map(|d| d.id.clone()).collect::<Vec<_>>(), [active]);
    assert_eq!(w.store.decision_capture_scope(&worker).unwrap(), None, "a worker is no Discussion");
    assert_eq!(w.store.decision_capture_scope(&home).unwrap(), None, "outside projects");
    memory_off(&mut w, &launch);
    assert_eq!(w.store.decision_capture_scope(&plan).unwrap(), None, "memory off");
}

/// P2-4: an agent's decision that took the place of the owner's carries
/// his protection on: outside a member's turn no thread retracts or
/// supersedes it, at any link of the chain.
#[test]
fn an_agent_never_overrules_the_owner_at_a_later_link() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let plan = w.discussion(&launch, "Plan");
    let owners = decided(&w.ok(w.member(), record(serde_json::json!({ "project": launch, "title": "Launch day", "statement": "Launch on Tuesday" })))).0;
    // In the member's turn, an agent writes B in the owner's place.
    w.ok(w.member(), Command::ThreadSend(ThreadText { thread: plan.clone(), text: "Move launch to Wednesday".into(), mentions: Vec::new(), execution_target: None, draft: None }));
    assert_eq!(w.hub(Command::HubTurnWanted(TurnWanted { thread: plan.clone(), person_waiting: true, move_up_only_if_queued: false })).unwrap().output, Output::Started);
    let b = decided(&w.ok(World::agent(&plan), record(serde_json::json!({ "title": "Launch day", "statement": "Launch on Wednesday", "supersedes": owners })))).0;
    assert_eq!(row(&w, &b).decided_by, DecisionAuthor::Agent);
    // A turn that is not the member's: another thread of the project.
    let worker = w.thread(Some(&launch), "Launch work");
    for refused in [
        w.refused(World::agent(&worker), retract(&b)),
        w.refused(World::agent(&worker), record(serde_json::json!({ "title": "Launch day", "statement": "Launch on Thursday", "supersedes": b }))),
    ] {
        assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
    }
    // And the next link, made by the member, is protected as well.
    let c = decided(&w.ok(w.member(), record(serde_json::json!({ "project": launch, "title": "Launch day", "statement": "Launch on Friday", "supersedes": b })))).0;
    assert!(matches!(w.refused(World::agent(&worker), retract(&c)), Rejected::NotAllowed { .. }));
    // An agent's own chain, never the owner's, stays the agents' to change.
    let mine = decided(&w.ok(World::agent(&worker), record(serde_json::json!({ "title": "Press", "statement": "Brief on Monday" })))).0;
    let next = decided(&w.ok(World::agent(&worker), record(serde_json::json!({ "title": "Press", "statement": "Brief on Tuesday", "supersedes": mine })))).0;
    w.ok(World::agent(&worker), retract(&next));
}

/// P2-5: a decision a thread outside projects records into a project
/// names no thread of its own (so `record_rows` sees it by its project, as
/// a member's), and the project's threads read it in Memory's curated tier
/// and in a Discussion's pulse delta.
#[test]
fn a_decision_from_outside_projects_is_the_projects_to_read() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let home = w.thread(None, "Home");
    let since = w.now;
    w.pass(MINUTE);
    let id = decided(&w.ok(World::agent(&home), record(serde_json::json!({ "project": launch, "title": "Launch day", "statement": "Launch on Tuesday" })))).0;
    let kept = row(&w, &id);
    assert_eq!((kept.thread, kept.decided_by), (None, DecisionAuthor::Agent));
    let reach = CuratedReach { projects: vec![(launch.clone(), 0)], ..Default::default() };
    let hits = w.store.curated_search(&reach, "launch tuesday", &["decision"], None, None, 10).unwrap();
    assert_eq!(hits.iter().map(|h| h.row_id.as_str()).collect::<Vec<_>>(), [id.as_str()], "a project's reach finds it");
    assert_eq!(hits[0].audience, "project");
    let me = w.discussion(&launch, "Launch plan");
    let told = w.store.project_pulse_delta(&me, since, Revision(0), w.now, 1800, &|_: &mut Thread| {}).unwrap().expect("told");
    assert!(told.text.contains(id.as_str()) && told.text.contains("Launch on Tuesday"), "{}", told.text);
}
