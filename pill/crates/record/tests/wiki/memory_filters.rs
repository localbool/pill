//! A project's memory filters: soft defaults for where its sessions are
//! found and where its threads look, never a boundary. Filtered out by
//! default, other work finds a project only by naming it; its interests
//! are what its own threads look in unless they name a project. Sealed
//! compartments and memory switched off stay what keeps work apart.
//!
//! Run with `cargo test -p pill-record --test wiki memory_filters::`.

use crate::common;

use std::collections::BTreeSet;

use common::*;
use pill_proto::command::*;
use pill_proto::reads::*;
use pill_proto::*;

fn register(thread: &ThreadId, title: &str, desc: &str) -> Command {
    Command::ThreadRegister(ThreadRegister {
        thread: Some(thread.clone()),
        title: title.into(),
        short_desc: desc.into(),
        focus_paths: Some(Vec::new()),
        lineage_note: None,
        reason: None,
        expect_revision: None,
    })
}

fn filters(project: &ProjectId, default_excluded: Option<bool>, interests: Option<MemoryInterests>) -> Command {
    Command::ProjectSetMemoryFilters(ProjectSetMemoryFilters { project: project.clone(), default_excluded, interests })
}

fn interests(mode: InterestMode, projects: &[&ProjectId], projectless: bool) -> MemoryInterests {
    MemoryInterests { mode, projects: projects.iter().map(|p| (*p).clone()).collect(), projectless }
}

fn memory(w: &World, project: &ProjectId) -> Memory {
    w.store.find::<Project>(project.as_str()).unwrap().unwrap().settings.memory
}

fn sealed_project(w: &mut World, name: &str) -> ProjectId {
    let project = w.project(name);
    let compartment = made::<CompartmentId>(&w.ok(
        w.member(),
        Command::CompartmentCreate(CompartmentCreate { id: None, name: format!("{name}'s"), sealed: true }),
    ));
    w.ok(
        w.member(),
        Command::ProjectSetCompartment(ProjectSetCompartment { project: project.clone(), compartment: Some(compartment) }),
    );
    project
}

fn memory_off(w: &mut World, project: &ProjectId) {
    let asked = w.ok(w.member(), Command::ProjectSetMemory(ProjectSetMemory { project: project.clone(), on: false, from_start: false }));
    let Output::Raised { ask } = &asked.output else { panic!("{:?}", asked.output) };
    w.ok(
        w.member(),
        Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), ask: ask.id.clone(), part: "p1".into(), value: AnswerValue::Yes, through: "the app".into(), note: String::new(), expect_rev: None }),
    );
    assert!(!memory(w, project).on);
}

fn named(words: &[&str]) -> RecallFilter {
    RecallFilter { project: Some(OneOrMany::Many(words.iter().map(|w| (*w).to_owned()).collect())), ..Default::default() }
}

fn except(words: &[&str]) -> RecallFilter {
    RecallFilter { exclude_projects: words.iter().map(|w| (*w).to_owned()).collect(), ..Default::default() }
}

/// The workspace: six projects and a thread outside any, each with a thread
/// whose registration says "pdfminer".
struct Setup {
    w: World,
    books: ProjectId,
    launch: ProjectId,
    design: ProjectId,
    taxes: ProjectId,
    secret: ProjectId,
    off: ProjectId,
    /// Each project's thread, and the projectless one, by name.
    t: std::collections::BTreeMap<&'static str, ThreadId>,
}

fn setup() -> Setup {
    let mut w = World::new();
    let books = w.project("Books");
    let launch = w.project("Launch");
    let design = w.project("Design");
    let taxes = w.project("Taxes");
    let secret = sealed_project(&mut w, "Secret");
    let off = w.project("Off");
    let mut t = std::collections::BTreeMap::new();
    for (name, project) in [
        ("books", Some(&books)),
        ("launch", Some(&launch)),
        ("design", Some(&design)),
        ("taxes", Some(&taxes)),
        ("secret", Some(&secret)),
        ("off", Some(&off)),
        ("loose", None),
    ] {
        let thread = w.thread(project, name);
        w.ok(w.member(), register(&thread, &format!("{name} work"), &format!("Parsing {name} invoices with pdfminer.")));
        t.insert(name, thread);
    }
    memory_off(&mut w, &off);
    // Books is filtered out by default; Launch is interested only in Design
    // and Books (naming Books opts in); Taxes in all but Launch and the
    // threads outside any project.
    w.ok(w.member(), filters(&books, Some(true), None));
    w.ok(w.member(), filters(&launch, None, Some(interests(InterestMode::Only, &[&design, &books], false))));
    w.ok(w.member(), filters(&taxes, None, Some(interests(InterestMode::Except, &[&launch], true))));
    Setup { w, books, launch, design, taxes, secret, off, t }
}

impl Setup {
    fn agent(&self, name: &str) -> Actor {
        World::agent(&self.t[name])
    }
    fn name_of(&self, thread: &ThreadId) -> &'static str {
        self.t.iter().find(|(_, t)| *t == thread).map(|(n, _)| *n).unwrap_or("?")
    }
    fn found(&self, by: &Actor, filter: &RecallFilter) -> BTreeSet<&'static str> {
        self.w.store.registry_search(by, "pdfminer", filter, 50).unwrap().iter().map(|h| self.name_of(&h.thread)).collect()
    }
    fn index(&self, by: &Actor, args: serde_json::Value) -> BTreeSet<&'static str> {
        let args: ThreadsIndexArgs = serde_json::from_value(args).unwrap();
        // Off's thread is the index's to list or not: memory is Memory's.
        self.w.store.threads_index(by, &args, self.w.now).unwrap().threads.iter().map(|e| self.name_of(&e.thread)).filter(|n| *n != "off").collect()
    }
}

/// A model in one added harness, with an account.
fn a_model(w: &mut World, name: &str) {
    w.account("the main account");
    w.harness("a-harness");
    w.ok(
        w.member(),
        Command::ModelAdd(ModelAdd {
            name: name.into(),
            names: ModelNames { harnesses: vec![HarnessName { harness: "a-harness".into(), name: name.into() }], ..ModelNames::default() },
            efforts: Vec::new(),
            accounts: vec!["the main account".into()],
        }),
    );
}

fn set(names: &[&'static str]) -> BTreeSet<&'static str> {
    names.iter().copied().collect()
}

#[test]
fn filtered_out_by_default_is_found_only_by_name_and_always_by_itself() {
    let s = setup();
    let none = RecallFilter::default();
    // The member, a thread outside any project, a project with no filters:
    // everything they reach but Books.
    assert_eq!(s.found(&s.w.member(), &none), set(&["launch", "design", "taxes", "loose", "secret"]));
    assert_eq!(s.found(&s.agent("loose"), &none), set(&["launch", "design", "taxes", "loose"]));
    assert_eq!(s.found(&s.agent("design"), &none), set(&["launch", "design", "taxes", "loose"]));
    // Named, by id or by name in any case, or with `all`: found.
    for filter in [named(&[s.books.as_str()]), named(&["books"]), named(&["BOOKS"])] {
        assert_eq!(s.found(&s.agent("design"), &filter), set(&["books"]), "{filter:?}");
        assert_eq!(s.found(&s.w.member(), &filter), set(&["books"]), "{filter:?}");
    }
    assert_eq!(s.found(&s.agent("loose"), &named(&["all"])), set(&["books", "launch", "design", "taxes", "loose"]));
    // `exclude_projects` alone does not name it: still left out.
    assert_eq!(s.found(&s.agent("design"), &except(&["Taxes"])), set(&["launch", "design", "loose"]));
    // Its own threads recall it, and everything else they reach.
    assert_eq!(s.found(&s.agent("books"), &none), set(&["books", "launch", "design", "taxes", "loose"]));
    // Still indexed: its registration is there for whoever names it.
    assert!(s.w.store.registration(&s.t["books"]).unwrap().is_some());
}

#[test]
fn interests_are_the_default_and_never_a_limit() {
    let s = setup();
    let none = RecallFilter::default();
    // Only: itself, Design, and Books, which naming opts in to.
    assert_eq!(s.found(&s.agent("launch"), &none), set(&["launch", "design", "books"]));
    // Except: everything but Launch and the projectless, never itself; Books
    // is still filtered out.
    assert_eq!(s.found(&s.agent("taxes"), &none), set(&["taxes", "design"]));
    // A project named reaches it all the same.
    assert_eq!(s.found(&s.agent("launch"), &named(&["projectless"])), set(&["loose"]));
    assert_eq!(s.found(&s.agent("launch"), &named(&["Taxes", "projectless"])), set(&["taxes", "loose"]));
    assert_eq!(s.found(&s.agent("taxes"), &named(&["launch"])), set(&["launch"]));
    assert_eq!(s.found(&s.agent("taxes"), &named(&["all"])), set(&["books", "launch", "design", "taxes", "loose"]));
    // `exclude_projects` drops the interests: everything but what it names
    // and what is filtered out by default.
    assert_eq!(s.found(&s.agent("taxes"), &except(&["Design"])), set(&["taxes", "launch", "loose"]));
    assert_eq!(s.found(&s.agent("launch"), &except(&["projectless"])), set(&["launch", "design", "taxes"]));
    // `all` with a list left out.
    let mut all_but = named(&["all"]);
    all_but.exclude_projects = vec!["books".into(), s.design.to_string()];
    assert_eq!(s.found(&s.agent("launch"), &all_but), set(&["launch", "taxes", "loose"]));
    // A name no project has finds nothing.
    assert!(s.found(&s.agent("launch"), &named(&["Nowhere"])).is_empty());
}

#[test]
fn sealed_compartments_and_memory_off_are_never_crossed_by_a_filter() {
    let s = setup();
    for filter in [RecallFilter::default(), named(&["all"]), named(&["Secret"]), named(&[s.secret.as_str()])] {
        assert!(!s.found(&s.agent("design"), &filter).contains("secret"), "{filter:?}");
        assert!(!s.found(&s.agent("loose"), &filter).contains("secret"), "{filter:?}");
        assert!(!s.found(&s.w.member(), &filter).contains("off"), "{filter:?}");
        assert!(!s.found(&s.agent("books"), &filter).contains("off"), "{filter:?}");
    }
    assert!(s.found(&s.w.member(), &named(&["Off"])).is_empty());
    // The sealed thread sees only its own compartment, whatever it names.
    assert_eq!(s.found(&s.agent("secret"), &RecallFilter::default()), set(&["secret"]));
    assert_eq!(s.found(&s.agent("secret"), &named(&["all"])), set(&["secret"]));
    assert!(s.found(&s.agent("secret"), &named(&["Books"])).is_empty());
    // Read by name: refused across the compartment and for memory off.
    assert!(s.w.store.recall_gate(&s.agent("design"), &s.t["secret"]).is_err());
    assert!(s.w.store.recall_gate(&s.w.member(), &s.t["off"]).is_err());
}

#[test]
fn a_thread_named_is_read_whatever_the_soft_defaults_and_held_to_a_filter_given() {
    let s = setup();
    // Launch is not interested in Taxes, and Books is filtered out: both read.
    for target in ["taxes", "books", "loose"] {
        assert!(s.w.store.recall_gate(&s.agent("launch"), &s.t[target]).is_ok(), "{target}");
        assert!(s.w.store.recall_passes(&s.agent("launch"), &s.t[target], &RecallFilter::default()).unwrap(), "{target}");
    }
    // A filter given holds it.
    assert!(!s.w.store.recall_passes(&s.agent("launch"), &s.t["books"], &named(&["Design"])).unwrap());
    assert!(s.w.store.recall_passes(&s.agent("launch"), &s.t["loose"], &named(&["projectless"])).unwrap());
    assert!(!s.w.store.recall_passes(&s.agent("launch"), &s.t["loose"], &except(&["projectless"])).unwrap());
    // Tagged with its project, or none.
    assert_eq!(s.w.store.project_tag(&s.t["books"]).unwrap(), (Some(s.books.clone()), Some("Books".into())));
    assert_eq!(s.w.store.project_tag(&s.t["loose"]).unwrap(), (None, None));
}

#[test]
fn every_hit_and_index_entry_says_its_project() {
    let s = setup();
    let hits = s.w.store.registry_search(&s.w.member(), "pdfminer", &named(&["all"]), 50).unwrap();
    for hit in &hits {
        let (project, name) = s.w.store.project_tag(&hit.thread).unwrap();
        assert_eq!((hit.project.clone(), hit.project_name.clone()), (project, name));
    }
    assert!(hits.iter().any(|h| h.project.is_none() && h.project_name.is_none()));
    assert!(hits.iter().any(|h| h.project_name.as_deref() == Some("Books")));
    let args: ThreadsIndexArgs = serde_json::from_value(serde_json::json!({ "all_projects": true })).unwrap();
    let index = s.w.store.threads_index(&s.w.member(), &args, s.w.now).unwrap();
    let launch = index.threads.iter().find(|e| e.thread == s.t["launch"]).unwrap();
    assert_eq!((launch.project.clone(), launch.project_name.as_deref()), (Some(s.launch.clone()), Some("Launch")));
}

#[test]
fn the_index_takes_project_filters_and_none_of_the_soft_defaults() {
    let s = setup();
    let launch = s.agent("launch");
    // Every project: Books too, and nothing Launch's interests leave out
    // goes missing; the sealed and the projectless as the index gives them.
    assert_eq!(s.index(&launch, serde_json::json!({ "all_projects": true })), set(&["books", "design", "taxes", "loose"]));
    // Its own project by default, as before.
    assert!(s.index(&launch, serde_json::json!({})).is_empty());
    assert_eq!(s.index(&launch, serde_json::json!({ "include_self": true })), set(&["launch"]));
    // One by id (as the field always took), by name, several, projectless.
    assert_eq!(s.index(&launch, serde_json::json!({ "project": s.books })), set(&["books"]));
    assert_eq!(s.index(&launch, serde_json::json!({ "project": "books" })), set(&["books"]));
    assert_eq!(s.index(&launch, serde_json::json!({ "project": ["Books", s.design] })), set(&["books", "design"]));
    assert_eq!(s.index(&launch, serde_json::json!({ "project": "projectless" })), set(&["loose"]));
    assert_eq!(s.index(&launch, serde_json::json!({ "project": "all", "exclude_projects": ["books", "projectless"] })), set(&["design", "taxes"]));
    assert_eq!(s.index(&launch, serde_json::json!({ "all_projects": true, "exclude_projects": ["Taxes"] })), set(&["books", "design", "loose"]));
    assert!(s.index(&launch, serde_json::json!({ "project": "Nowhere" })).is_empty());
    // With a context filter as well.
    assert!(s.index(&launch, serde_json::json!({ "project": "all", "context": "message_assistant" })).is_empty());
    let _ = (&s.taxes, &s.off);
}

#[test]
fn the_filters_are_set_at_once_validated_and_kept_when_memory_switches() {
    let mut s = setup();
    let (launch, design, books) = (s.launch.clone(), s.design.clone(), s.books.clone());
    // The project itself and repeats are dropped from its interests.
    s.w.ok(s.w.member(), filters(&launch, None, Some(interests(InterestMode::Only, &[&launch, &design, &design], true))));
    assert_eq!(memory(&s.w, &launch).interests, interests(InterestMode::Only, &[&design], true));
    // A project there is not is refused, and nothing changes.
    let missing: ProjectId = "prj_01ARZ3NDEKTSV4RRFFQ69G5FAV".parse().unwrap();
    s.w.refused(s.w.member(), filters(&launch, None, Some(interests(InterestMode::Except, &[&missing], false))));
    assert_eq!(memory(&s.w, &launch).interests.mode, InterestMode::Only);
    // `all` names nothing; the same again is skipped; nothing given is refused.
    s.w.ok(s.w.member(), filters(&launch, None, Some(interests(InterestMode::All, &[&design], true))));
    assert_eq!(memory(&s.w, &launch).interests, MemoryInterests::default());
    assert!(matches!(s.w.ok(s.w.member(), filters(&launch, None, Some(MemoryInterests::default()))).output, Output::Skipped { .. }));
    s.w.refused(s.w.member(), filters(&launch, None, None));
    // Set at once, with its event; no memory ask is raised.
    let applied = s.w.ok(s.w.member(), filters(&design, Some(true), None));
    assert_eq!(events_of(&applied.events, EventKind::ProjectMemoryFiltersSet).len(), 1);
    assert!(events_of(&applied.events, EventKind::ProjectMemoryAsked).is_empty());
    assert!(memory(&s.w, &design).on && memory(&s.w, &design).default_excluded);
    // Memory off and on again keeps the filters.
    memory_off(&mut s.w, &books);
    assert!(memory(&s.w, &books).default_excluded);
    s.w.ok(s.w.member(), Command::ProjectSetMemory(ProjectSetMemory { project: books.clone(), on: true, from_start: true }));
    assert!(memory(&s.w, &books).on && memory(&s.w, &books).default_excluded);
    // A thread outside every project asking is asked of him as a setting:
    // never as a memory switch, and nothing changes until he says. (Its
    // own project's threads set them at once: `settings.rs`.)
    let by_thread = s.w.ok(s.agent("loose"), filters(&s.taxes.clone(), Some(true), None));
    match &by_thread.output {
        Output::Raised { ask } => {
            assert!(ask.parts.iter().all(|p| matches!(&p.spec, PartSpec::Change { of: Some(ChangeOf::Setting { .. }), .. })));
            assert_eq!(ask.title, "Change the memory filters of Taxes");
            let PartSpec::Change { before, after, .. } = &ask.parts[0].spec else { unreachable!() };
            assert_eq!(after, "Left out of other projects' memory: on");
            assert_eq!(before, "Left out of other projects' memory: off; Looks in: everything but Launch and threads outside projects");
        }
        other => panic!("{other:?}"),
    }
    // Its interests, asked: projects by their names, never a mode or an id.
    let asked = s.w.ok(s.agent("loose"), filters(&s.taxes.clone(), None, Some(interests(InterestMode::Only, &[&design], true))));
    let Output::Raised { ask } = &asked.output else { panic!("{:?}", asked.output) };
    let PartSpec::Change { after, .. } = &ask.parts[0].spec else { unreachable!() };
    assert_eq!(after, "Looks in: only Design and threads outside projects, and its own threads");
    // The Assistant's model and the default model say which model.
    a_model(&mut s.w, "big-model");
    let loose = s.agent("loose");
    for (command, title) in [
        (Command::WorkspaceSetAssistantModel(SetDefaultModel { model: "big-model".into(), harness: None, effort: None, speed: None }), "Run the assistant on big-model"),
        (Command::WorkspaceSetDefaultModel(SetDefaultModel { model: "big-model".into(), harness: None, effort: None, speed: None }), "Make big-model the default model"),
    ] {
        let asked = s.w.ok(loose.clone(), command);
        let Output::Raised { ask } = &asked.output else { panic!("{:?}", asked.output) };
        assert_eq!(ask.title, title);
    }
    assert!(!memory(&s.w, &s.taxes).default_excluded);
    // Old rows, with none of the new fields, read as no filters.
    let old: Memory = serde_json::from_value(serde_json::json!({ "on": true, "since": null })).unwrap();
    assert_eq!(old, Memory::default());
    assert_eq!(serde_json::to_value(Memory::default()).unwrap(), serde_json::json!({ "on": true, "since": null }));
}

#[test]
fn a_turn_in_a_project_with_filters_is_told_of_them() {
    let s = setup();
    let launch = s.w.store.memory_note(&s.t["launch"]).unwrap().expect("Launch has interests");
    assert!(launch.contains("Launch is interested only in itself, Design and Books"), "{launch}");
    assert!(launch.contains("`project`") && launch.contains("`all`") && launch.contains("`exclude_projects`"), "{launch}");
    let taxes = s.w.store.memory_note(&s.t["taxes"]).unwrap().expect("Taxes has interests");
    assert!(taxes.contains("not interested in Launch and threads outside projects") && taxes.contains("always include Taxes itself"), "{taxes}");
    let books = s.w.store.memory_note(&s.t["books"]).unwrap().expect("Books is filtered out by default");
    assert!(books.contains("filtered out of other projects' memory by default"), "{books}");
    assert!(!books.contains('·') && !taxes.contains('·') && !launch.contains('·'));
    for none in ["design", "loose", "off"] {
        assert!(s.w.store.memory_note(&s.t[none]).unwrap().is_none(), "{none}");
    }
}

/// A thread on a turn on the member's own message: what it sends that is
/// the member's applies at once when it is about its own project.
fn on_his_turn(w: &mut World, thread: &ThreadId) {
    w.ok(w.member(), Command::ThreadSend(ThreadText { thread: thread.clone(), text: "Set my memory filters".into(), mentions: Vec::new(), execution_target: None, draft: None }));
    w.ok(Actor::Hub, Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: true, move_up_only_if_queued: false }));
    let row = w.store.find::<Thread>(thread.as_str()).unwrap().unwrap();
    assert!(matches!((&row.state, &row.turn_by), (ThreadState::Running, Some(Actor::Member { .. }))), "{row:?}");
}

#[test]
fn the_opening_note_never_names_a_project_across_a_sealed_wall_or_archived() {
    let mut s = setup();
    let (launch, design, secret, books) = (s.launch.clone(), s.design.clone(), s.secret.clone(), s.books.clone());
    // Outside, interested in a sealed project: never named to its threads.
    s.w.ok(s.w.member(), filters(&launch, None, Some(interests(InterestMode::Only, &[&secret, &design], true))));
    let note = s.w.store.memory_note(&s.t["launch"]).unwrap().unwrap();
    assert!(note.contains("itself, Design and threads outside projects") && !note.contains("Secret"), "{note}");
    s.w.ok(s.w.member(), filters(&launch, None, Some(interests(InterestMode::Except, &[&secret], false))));
    assert!(s.w.store.memory_note(&s.t["launch"]).unwrap().is_none(), "only a sealed project left out: nothing to say");
    // Sealed, interested in projects outside it and in threads outside
    // projects: none of them is named to its threads.
    s.w.ok(s.w.member(), filters(&secret, None, Some(interests(InterestMode::Only, &[&design, &books], true))));
    let note = s.w.store.memory_note(&s.t["secret"]).unwrap().unwrap();
    assert!(note.contains("Secret is interested only in itself:"), "{note}");
    for outside in ["Design", "Books", "outside projects"] {
        assert!(!note.contains(outside), "{outside}: {note}");
    }
    s.w.ok(s.w.member(), filters(&secret, None, Some(interests(InterestMode::Except, &[&design], true))));
    assert!(s.w.store.memory_note(&s.t["secret"]).unwrap().is_none());
    // Archived: no longer named.
    s.w.ok(s.w.member(), filters(&launch, None, Some(interests(InterestMode::Only, &[&design, &books], false))));
    s.w.ok(s.w.member(), Command::ProjectArchive(OnProject { project: design.clone() }));
    let note = s.w.store.memory_note(&s.t["launch"]).unwrap().unwrap();
    assert!(note.contains("itself and Books") && !note.contains("Design"), "{note}");
}

#[test]
fn a_thread_cannot_probe_a_sealed_project_through_its_interests() {
    let mut s = setup();
    let (launch, design, secret) = (s.launch.clone(), s.design.clone(), s.secret.clone());
    let missing: ProjectId = "prj_01ARZ3NDEKTSV4RRFFQ69G5FAV".parse().unwrap();
    let not_found = |id: &ProjectId| Rejected::NotFound { row: RowRef::new(RowKind::Project, id.to_string()) };
    // Outside, on the member's own turn and not: a sealed project reads
    // exactly as one that is not there.
    for his_turn in [false, true] {
        if his_turn {
            on_his_turn(&mut s.w, &s.t["launch"]);
        }
        for mode in [InterestMode::Only, InterestMode::Except] {
            let sealed = s.w.refused(s.agent("launch"), filters(&launch, None, Some(interests(mode, &[&design, &secret], false))));
            let nothing = s.w.refused(s.agent("launch"), filters(&launch, None, Some(interests(mode, &[&design, &missing], false))));
            assert_eq!(sealed, not_found(&secret), "{his_turn} {mode:?}");
            assert_eq!(nothing, not_found(&missing), "{his_turn} {mode:?}");
        }
        assert!(memory(&s.w, &launch).interests.projects.iter().all(|p| *p != secret));
    }
    // Sealed, naming a project outside its compartment: the same. (Refused
    // before it is applied or asked, so whichever turn it is on.)
    let outside = s.w.refused(s.agent("secret"), filters(&secret, None, Some(interests(InterestMode::Only, &[&design], false))));
    let nothing = s.w.refused(s.agent("secret"), filters(&secret, None, Some(interests(InterestMode::Only, &[&missing], false))));
    assert_eq!((outside, nothing), (not_found(&design), not_found(&missing)));
    // What it may see is applied on his turn, as before.
    let ok = s.w.ok(s.agent("launch"), filters(&launch, None, Some(interests(InterestMode::Only, &[&design], true))));
    assert!(!matches!(ok.output, Output::Raised { .. }), "{:?}", ok.output);
    assert_eq!(memory(&s.w, &launch).interests, interests(InterestMode::Only, &[&design], true));
}

#[test]
fn an_ask_a_thread_raises_never_says_its_project_looks_in_a_sealed_one() {
    let mut s = setup();
    let (launch, design, secret) = (s.launch.clone(), s.design.clone(), s.secret.clone());
    // The member makes Launch look in the sealed Secret, which its threads
    // may not see.
    for mode in [InterestMode::Only, InterestMode::Except] {
        s.w.ok(s.w.member(), filters(&launch, Some(false), Some(interests(mode, &[&secret, &design], false))));
        // A thread outside every project asks: what it is now names
        // Design, and nothing of Secret, not even that one is not found.
        let asked = s.w.ok(s.agent("loose"), filters(&launch, Some(true), None));
        let Output::Raised { ask } = &asked.output else { panic!("{:?}", asked.output) };
        let PartSpec::Change { before, after, .. } = &ask.parts[0].spec else { unreachable!() };
        let looks = match mode {
            InterestMode::Only => "only Design, and its own threads",
            _ => "everything but Design",
        };
        assert_eq!(before, &format!("Left out of other projects' memory: off; Looks in: {looks}"), "{mode:?}");
        assert_eq!(after, "Left out of other projects' memory: on");
        for leak in ["not found", "Secret", "prj_"] {
            assert!(!before.contains(leak) && !ask.title.contains(leak), "{leak}: {before}");
        }
    }
    // Only the sealed one: as if it named none.
    s.w.ok(s.w.member(), filters(&launch, None, Some(interests(InterestMode::Only, &[&secret], false))));
    let asked = s.w.ok(s.agent("loose"), filters(&launch, Some(true), None));
    let Output::Raised { ask } = &asked.output else { panic!("{:?}", asked.output) };
    let PartSpec::Change { before, .. } = &ask.parts[0].spec else { unreachable!() };
    assert_eq!(before, "Left out of other projects' memory: off; Looks in: only its own threads");
}
