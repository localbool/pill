//! What the record tells of an outcome's keeper and of the playbook it
//! started from never crosses a sealed wall.
//!
//! - A worker the hub starts on an item is told the playbook its outcome
//!   (or the nearest one above it) started from only where the worker's
//!   work sees that playbook (`hub::playbook_of`): one across a wall, or a
//!   legacy workspace one from sealed work, is told as none, and the walk
//!   stops there rather than reading on to a playbook further up
//!   (`#12882` N1).
//! - A routine set off by a playbook's event (`playbook.created`,
//!   `playbook.updated`, `playbook.copied`), or by an outcome's filing from
//!   one (`playbook.filed`), reads it as no event at all unless its work
//!   sees every playbook the event names: the row, `playbook.filed`'s
//!   `playbook` and `playbook.copied`'s `from` (`routine::
//!   playbook_reaches_routine`).
//! - A keeper a thread does not see (a straddler, across a wall from the
//!   outcome's own project) is never named to it: `outcome.hand_over`
//!   refuses it word for word as for an outcome with no keeper, filing
//!   under the outcome neither links it nor emits `thread.linked` naming
//!   the keeper (`hub::works_on`), and a routine reads an
//!   `outcome.handed_over` naming one, from or to, as no event at all
//!   (`routine::keeper_reaches_routine`) (`#9129` N1). The one exception
//!   is the project's own hidden Hive check-in: it hands over an outcome
//!   with no keeper, so a refusal past a keeper it does not see tells it
//!   that one bit, as "only the member hands this outcome over", never
//!   naming the keeper (`keepers.rs`).
//!
//! Every refusal has a control on the caller's own side that is told.
//!
//! `itm_01M9TYR3DP13R03TQ8V0ZNA3AF`, `itm_01M9NNK5R289DMMZ0RGVQRGK2K`.
//!
//! Run with `cargo test -p pill-record --test sealed_things sealed_outcome_playbook_handoff_and_events::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use serde_json::{json, Value};

const DISPATCHED: &str = "dispatch:";

fn command(name: &str, args: Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"))
}

fn scope(project: &ProjectId) -> Value {
    json!({ "kind": "project", "project": project })
}

/// A world kept in a file, so a test can write a row as an older record
/// kept it, and the path to reach it with.
fn world_on_disk(name: &str) -> (World, std::path::PathBuf) {
    let dir = std::env::temp_dir().join(format!("pill-outcome-playbook-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    (World::with(pill_record::SqliteStore::open(&path).unwrap()), path)
}

/// Writes a JSON value into a row's body behind the record's back.
fn behind_its_back(path: &std::path::Path, table: &str, id: &str, field: &str, value: Value) {
    let raw = rusqlite::Connection::open(path).unwrap();
    let changed = raw
        .execute(&format!("UPDATE {table} SET body = json_set(body, '{field}', json(?1)) WHERE id = ?2"), rusqlite::params![value.to_string(), id])
        .unwrap();
    assert_eq!(changed, 1, "the row is there to change");
}

/// A sealed compartment holding `projects`.
fn seal(w: &mut World, projects: &[&ProjectId], name: &str) {
    let vault: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: name.into(), sealed: true })));
    for project in projects {
        w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: (*project).clone(), compartment: Some(vault.clone()) }));
    }
}

/// A helper of `root`, started by the member, in `project`: with no role
/// named, in that project's Hive role.
fn helper_of(w: &mut World, root: &ThreadId, project: &ProjectId, title: &str) -> ThreadId {
    let mut create = new_thread(Some(project), title);
    create.parent = Some(ThreadParent { thread: root.clone(), parent_as: ParentAs::Helper });
    made(&w.ok(w.member(), Command::ThreadCreate(create)))
}

fn playbook(w: &mut World, project: &ProjectId, name: &str, guidance: &str) -> PlaybookId {
    let steps = json!([{ "title": "Look", "closes_on": { "kind": "manual" } }]);
    made(&w.ok(w.member(), command("playbook.create", json!({ "scope": scope(project), "name": name, "guidance": guidance, "steps": steps }))))
}

/// A legacy workspace playbook: made in `project`, then scoped to the
/// workspace as a record from before project scopes keeps it.
fn workspace_playbook(w: &mut World, path: &std::path::Path, project: &ProjectId, name: &str, guidance: &str) -> PlaybookId {
    let book = playbook(w, project, name, guidance);
    behind_its_back(path, "r_playbook", book.as_str(), "$.scope", json!({ "kind": "workspace" }));
    assert_eq!(w.store.find::<Playbook>(book.as_str()).unwrap().unwrap().scope, Scope::Workspace, "the premise: the workspace's");
    book
}

/// An outcome said to have started from `book`, as the record keeps one.
fn started_from(path: &std::path::Path, outcome: &OutcomeId, book: &PlaybookId) {
    behind_its_back(path, "r_outcome", outcome.as_str(), "$.playbook", json!(book));
}

// ---------------------------------------------------------------- hand-offs

/// What the hub tells the worker it starts on a task filed under `outcome`
/// for `project`'s workhorse: its first message.
fn hand_off(w: &mut World, project: &ProjectId, outcome: &OutcomeId, title: &str) -> String {
    let workhorse = w.project_role(project, ProjectRole::Workhorse);
    let mut file = item_under(outcome, title);
    file.holder = Some(Holder::Agent { role: Some(workhorse) });
    let filed = w.ok(w.member(), Command::ItemFile(file));
    let item = match &filed.output {
        Output::Filed { item, .. } => item.clone(),
        other => panic!("filing gave {other:?}"),
    };
    let found: Vec<&Event> = events_of(&filed.events, EventKind::ItemDispatched).into_iter().filter(|e| e.row.id == item.as_str()).collect();
    assert_eq!(found.len(), 1, "{title}: a worker is started at once");
    let worker: ThreadId = found[0].detail["thread"].as_str().unwrap().parse().unwrap();
    let row = w.store.find::<Thread>(worker.as_str()).unwrap().unwrap();
    row.queued.iter().find(|m| m.id.starts_with(DISPATCHED)).map(|m| m.text.clone()).unwrap_or_else(|| panic!("{title}: no hand-off queued: {:?}", row.queued))
}

fn tells(told: &str, book: &PlaybookId, name: &str, guidance: &str, what: &str) {
    assert!(told.contains(&format!("Playbook: {name} (`{book}`).")) && told.contains(guidance), "{what}: the playbook is told: {told}");
}

fn tells_none(told: &str, books: &[(&PlaybookId, &str, &str)], what: &str) {
    assert!(!told.contains("Playbook:") && !told.contains("Its guidance"), "{what}: a playbook is told: {told}");
    for (book, name, guidance) in books {
        for word in [book.as_str(), name, guidance] {
            assert!(!told.contains(word), "{what}: names `{word}`: {told}");
        }
    }
}

/// A worker's hand-off tells the playbook its outcome started from only
/// where the worker's work sees it, and stops at the nearest outcome that
/// started from one.
#[test]
fn a_hand_off_tells_only_a_playbook_its_worker_sees() {
    let (mut w, path) = world_on_disk("hand-off");
    let launch = w.project("Spring launch");
    let vault = w.project("Client A");
    seal(&mut w, &[&vault], "Vault");
    let launch_book = playbook(&mut w, &launch, "Launch steps", "Print in colour.");
    let vault_book = playbook(&mut w, &vault, "Vault steps", "Shred the ledger copies.");
    let old_book = workspace_playbook(&mut w, &path, &launch, "Old steps", "Ask the old way.");
    let vault_told = (&vault_book, "Vault steps", "Shred the ledger copies.");
    let old_told = (&old_book, "Old steps", "Ask the old way.");
    let launch_told = (&launch_book, "Launch steps", "Print in colour.");

    // Open work: its own playbook and the workspace's are told, a sealed
    // project's is not.
    let shown = w.outcome(&launch, "Posters");
    started_from(&path, &shown, &launch_book);
    let told = hand_off(&mut w, &launch, &shown, "Print the posters");
    tells(&told, &launch_book, "Launch steps", "Print in colour.", "its own project's");
    let crossed = w.outcome(&launch, "Flyers");
    started_from(&path, &crossed, &vault_book);
    let told = hand_off(&mut w, &launch, &crossed, "Print the flyers");
    tells_none(&told, &[vault_told], "a sealed project's, to open work");
    let old = w.outcome(&launch, "Banners");
    started_from(&path, &old, &old_book);
    let told = hand_off(&mut w, &launch, &old, "Print the banners");
    tells(&told, &old_book, "Old steps", "Ask the old way.", "the workspace's, to open work");

    // The walk stops at the nearest outcome that started from one: a part
    // started from a playbook the worker does not see tells none, never
    // its parent's; a part that started from none tells its parent's.
    let kit = w.outcome(&launch, "Press kit");
    started_from(&path, &kit, &launch_book);
    let hidden_part = w.part(&launch, Some(&kit), "Photos");
    started_from(&path, &hidden_part, &vault_book);
    let told = hand_off(&mut w, &launch, &hidden_part, "Shoot the photos");
    tells_none(&told, &[vault_told, launch_told], "a part started from a sealed project's");
    let plain_part = w.part(&launch, Some(&kit), "Captions");
    let told = hand_off(&mut w, &launch, &plain_part, "Write the captions");
    tells(&told, &launch_book, "Launch steps", "Print in colour.", "a part that started from none");

    // Sealed work: its own playbook is told; the workspace's and an open
    // project's are not.
    let own = w.outcome(&vault, "Contract");
    started_from(&path, &own, &vault_book);
    let told = hand_off(&mut w, &vault, &own, "Review the contract");
    tells(&told, &vault_book, "Vault steps", "Shred the ledger copies.", "its own compartment's");
    let sealed_old = w.outcome(&vault, "Invoice");
    started_from(&path, &sealed_old, &old_book);
    let told = hand_off(&mut w, &vault, &sealed_old, "Send the invoice");
    tells_none(&told, &[old_told], "the workspace's, to sealed work");
    let sealed_crossed = w.outcome(&vault, "Audit");
    started_from(&path, &sealed_crossed, &launch_book);
    let told = hand_off(&mut w, &vault, &sealed_crossed, "Run the audit");
    tells_none(&told, &[launch_told], "an open project's, to sealed work");
}

// ----------------------------------------------------------------- routines

/// Where a routine is: the workspace's, or a project's.
#[derive(Clone, Copy)]
enum At<'a> {
    Workspace,
    Project(&'a ProjectId, &'static str),
}

impl At<'_> {
    fn scope(&self) -> Scope {
        match self {
            At::Workspace => Scope::Workspace,
            At::Project(project, _) => Scope::Project { project: (*project).clone() },
        }
    }

    fn name(&self) -> &'static str {
        match self {
            At::Workspace => "the workspace",
            At::Project(_, name) => name,
        }
    }
}

/// Sets routines off, each made fresh for the event it is set off by.
#[derive(Default)]
struct Routines {
    made: u32,
}

impl Routines {
    fn on_event(&mut self, w: &mut World, at: At, event: &str, label: &str) -> RoutineId {
        self.made += 1;
        let when = RoutineWhen::On { event: event.into(), filter: None, debounce_ms: Some(1_000), coalesce: true };
        let name = format!("{} on {event}: {label} ({})", at.name(), self.made);
        let create = RoutineCreate { id: None, scope: at.scope(), name, note: String::new(), reads: None, when, does: RoutineDoes::turn("Look."), settings: RoutineSettings::default(), gate: None };
        made(&w.ok(w.member(), Command::RoutineCreate(create)))
    }

    /// Every routine at `runs` is set off by event `seq`; every one at
    /// `refused` reads it as no event at all and is given nothing of it.
    fn check(&mut self, w: &mut World, what: &str, event: &str, seq: u64, runs: &[At], refused: &[At]) {
        for at in runs {
            let routine = self.on_event(w, *at, event, what);
            let ran = set_off(w, &routine, event, seq).unwrap_or_else(|e| panic!("{what}: {}'s routine is set off: {e:?}", at.name()));
            assert!(matches!(ran.output, Output::Created { .. }), "{what}: {}'s routine runs: {:?}", at.name(), ran.output);
        }
        for at in refused {
            let routine = self.on_event(w, *at, event, what);
            let result = set_off(w, &routine, event, seq);
            let expected = format!("no event {seq} is in the record");
            assert!(matches!(&result, Err(Rejected::Invalid { reason }) if *reason == expected), "{what}: {}'s routine must read event {seq} as none, got {result:?}", at.name());
            let row = w.store.find::<Routine>(routine.as_str()).unwrap().expect("the routine is there");
            assert!(row.running.is_none() && row.pending.is_none() && row.last_started.is_none(), "{what}: {}'s routine was given nothing", at.name());
        }
    }
}

fn set_off(w: &mut World, routine: &RoutineId, event: &str, seq: u64) -> Result<Applied, Rejected> {
    w.hub(Command::HubRoutineTriggerEvent(RoutineTriggerEvent {
        routine: routine.clone(),
        event: event.into(),
        payload: Some(json!({ "event": event, "seq": seq }).to_string()),
        cause: Some(seq),
        origin_is_routine: false,
        channel: None,
        labels: Vec::new(),
        state: None,
        actor_kind: None,
    }))
}

/// The seq of the one event of `kind` about the row `id` in `applied`.
fn seq_of(applied: &Applied, kind: EventKind, id: &str) -> u64 {
    let found: Vec<&Event> = applied.events.iter().filter(|e| e.kind == kind && e.row.id == id).collect();
    assert_eq!(found.len(), 1, "one {kind:?} about {id}: {:?}", applied.events.iter().map(|e| (e.kind, e.row.id.to_string())).collect::<Vec<_>>());
    found[0].seq
}

/// A playbook's event, and an outcome's filing from one, sets off only a
/// routine whose work sees every playbook it names.
#[test]
fn a_playbooks_event_sets_off_only_a_routine_that_sees_each_playbook_it_names() {
    let (mut w, path) = world_on_disk("routines");
    let launch = w.project("Spring launch");
    let office = w.project("Office move");
    let vault = w.project("Client A");
    seal(&mut w, &[&vault], "Vault");
    let (launch_at, office_at, vault_at) = (At::Project(&launch, "the launch"), At::Project(&office, "the office move"), At::Project(&vault, "Client A"));
    let mut routines = Routines::default();
    let launch_book = playbook(&mut w, &launch, "Launch steps", "Print in colour.");
    let vault_book = playbook(&mut w, &vault, "Vault steps", "Shred the ledger copies.");

    // A legacy workspace playbook, made and changed: open work is told,
    // sealed work is not.
    let made_applied = w.ok(w.member(), command("playbook.create", json!({ "scope": scope(&launch), "name": "Old steps", "steps": [{ "title": "Look", "closes_on": { "kind": "manual" } }] })));
    let old_book: PlaybookId = made(&made_applied);
    let created = seq_of(&made_applied, EventKind::PlaybookCreated, old_book.as_str());
    behind_its_back(&path, "r_playbook", old_book.as_str(), "$.scope", json!({ "kind": "workspace" }));
    let updated = w.ok(w.member(), command("playbook.update", json!({ "playbook": old_book, "guidance": "Ask the old way." })));
    let updated = seq_of(&updated, EventKind::PlaybookUpdated, old_book.as_str());
    for (event, seq) in [("playbook.created", created), ("playbook.updated", updated)] {
        routines.check(&mut w, &format!("the workspace's playbook, {event}"), event, seq, &[At::Workspace, launch_at], &[vault_at]);
    }
    let updated = w.ok(w.member(), command("playbook.update", json!({ "playbook": vault_book, "guidance": "Shred them twice." })));
    let updated = seq_of(&updated, EventKind::PlaybookUpdated, vault_book.as_str());
    routines.check(&mut w, "a sealed playbook changed", "playbook.updated", updated, &[vault_at], &[At::Workspace, launch_at]);

    // Filed: by the playbook it names, beside the outcome's own project.
    let filed = |w: &mut World, book: &PlaybookId, outcome: &OutcomeId| -> u64 {
        let applied = w.ok(w.member(), command("playbook.file", json!({ "playbook": book, "outcome": outcome, "title": "Go" })));
        seq_of(&applied, EventKind::PlaybookFiled, outcome.as_str())
    };
    let sealed_old = w.outcome(&vault, "Invoice");
    let seq = filed(&mut w, &old_book, &sealed_old);
    routines.check(&mut w, "a sealed outcome filed from the workspace's playbook", "playbook.filed", seq, &[], &[vault_at, launch_at, At::Workspace]);
    let sealed_own = w.outcome(&vault, "Contract");
    let seq = filed(&mut w, &vault_book, &sealed_own);
    routines.check(&mut w, "a sealed outcome filed from its own playbook", "playbook.filed", seq, &[vault_at], &[launch_at, At::Workspace]);
    let open_old = w.outcome(&launch, "Banners");
    let seq = filed(&mut w, &old_book, &open_old);
    routines.check(&mut w, "an open outcome filed from the workspace's playbook", "playbook.filed", seq, &[launch_at, At::Workspace], &[vault_at]);
    let open_own = w.outcome(&launch, "Posters");
    let seq = filed(&mut w, &launch_book, &open_own);
    routines.check(&mut w, "an open outcome filed from its own playbook", "playbook.filed", seq, &[launch_at, At::Workspace], &[vault_at]);

    // Copied: by the copy and by the playbook it was copied from.
    let copied = |w: &mut World, book: &PlaybookId, to: &ProjectId| -> u64 {
        let applied = w.ok(w.member(), command("playbook.copy", json!({ "playbook": book, "to_project": to })));
        let copy: PlaybookId = made(&applied);
        seq_of(&applied, EventKind::PlaybookCopied, copy.as_str())
    };
    let seq = copied(&mut w, &vault_book, &launch);
    routines.check(&mut w, "a sealed playbook copied into the open project", "playbook.copied", seq, &[], &[launch_at, At::Workspace, vault_at]);
    let seq = copied(&mut w, &old_book, &vault);
    routines.check(&mut w, "the workspace's playbook copied into the sealed project", "playbook.copied", seq, &[], &[vault_at, launch_at, At::Workspace]);
    let seq = copied(&mut w, &launch_book, &office);
    routines.check(&mut w, "an open playbook copied into another open project", "playbook.copied", seq, &[office_at, At::Workspace], &[vault_at]);
}

// ------------------------------------------------------------------ keepers

struct Keepers {
    launch: ProjectId,
    vault: ProjectId,
    /// The launch's first Hive thread.
    launch_hive: ThreadId,
    /// Another Hive discussion of the launch.
    talk: ThreadId,
    /// The vault's Hive thread.
    vault_hive: ThreadId,
    /// The launch's Hive thread under a sealed root: it straddles.
    open_straddler: ThreadId,
    /// The vault's Hive thread under an open root: it straddles.
    sealed_straddler: ThreadId,
}

fn keepers(w: &mut World) -> Keepers {
    let launch = w.project("Spring launch");
    let vault = w.project("Client A");
    seal(w, &[&vault], "Vault");
    let launch_hive = w.hive(&launch);
    let vault_hive = w.hive(&vault);
    let talk = w.discussion(&launch, "The budget");
    let launch_worker = w.thread(Some(&launch), "Print run");
    let vault_worker = w.thread(Some(&vault), "Clause review");
    let open_straddler = helper_of(w, &vault_worker, &launch, "Spring launch, from Client A");
    let sealed_straddler = helper_of(w, &launch_worker, &vault, "Client A, from the print run");
    assert_eq!(w.hive(&launch), launch_hive, "the premise: the launch's Hive is still its first");
    assert_eq!(w.hive(&vault), vault_hive, "the premise: the vault's Hive is still its first");
    Keepers { launch, vault, launch_hive, talk, vault_hive, open_straddler, sealed_straddler }
}

fn hand_over(outcome: &OutcomeId, to: &ThreadId) -> Command {
    command("outcome.hand_over", json!({ "outcome": outcome, "to": to, "why": "It runs this." }))
}

fn words(refused: &Rejected) -> String {
    format!("{refused} | {refused:?} | {}", serde_json::to_string(refused).unwrap())
}

/// A keeper the caller does not see is never named to it: `outcome.
/// hand_over` refuses as for an outcome with no keeper, and filing under
/// the outcome neither links the caller nor tells it of the keeper.
#[test]
fn a_keeper_across_a_wall_is_never_named_to_a_thread() {
    let mut w = World::new();
    let k = keepers(&mut w);
    let straddled = w.outcome(&k.launch, "Flyers");
    let kept = w.outcome(&k.launch, "Posters");
    let unkept = w.outcome(&k.launch, "Banners");
    w.ok(w.member(), hand_over(&straddled, &k.open_straddler));
    w.ok(w.member(), hand_over(&kept, &k.launch_hive));

    // Refused alike, naming no keeper.
    let none = w.refused(World::agent(&k.talk), hand_over(&unkept, &k.talk));
    assert!(matches!(&none, Rejected::NotAllowed { .. }), "the premise: {none:?}");
    let refused = w.refused(World::agent(&k.talk), hand_over(&straddled, &k.talk));
    assert_eq!(words(&refused), words(&none), "a keeper across the wall reads as none");
    assert!(!words(&refused).contains(k.open_straddler.as_str()), "{refused}");
    // A keeper it sees is named.
    let named = w.refused(World::agent(&k.talk), hand_over(&kept, &k.talk));
    assert!(words(&named).contains(k.launch_hive.as_str()), "the keeper it sees is named: {named}");
    assert_eq!(w.store.find::<Outcome>(straddled.as_str()).unwrap().unwrap().keeper.as_ref(), Some(&k.open_straddler), "nothing changed");

    // Filing under it links nothing and tells nothing of the keeper.
    let filed = w.ok(World::agent(&k.talk), Command::ItemFile(item_under(&straddled, "Fold the flyers")));
    assert!(events_of(&filed.events, EventKind::ThreadLinked).is_empty(), "linked across the wall: {:?}", events_of(&filed.events, EventKind::ThreadLinked));
    let talk = w.store.find::<Thread>(k.talk.as_str()).unwrap().unwrap();
    assert!(!talk.outcomes.contains(&straddled), "the discussion was linked to an outcome its keeper is across a wall from");
    // One it sees links it, naming the keeper.
    let filed = w.ok(World::agent(&k.talk), Command::ItemFile(item_under(&kept, "Hang the posters")));
    let linked = events_of(&filed.events, EventKind::ThreadLinked);
    assert_eq!(linked.len(), 1, "{linked:?}");
    assert_eq!(linked[0].detail["keeper"], k.launch_hive.as_str());
    assert!(w.store.find::<Thread>(k.talk.as_str()).unwrap().unwrap().outcomes.contains(&kept));
}

/// An outcome handed over sets off only a routine whose work sees each
/// keeper it names, from and to.
#[test]
fn an_outcome_handed_over_sets_off_only_a_routine_that_sees_its_keepers() {
    let mut w = World::new();
    let k = keepers(&mut w);
    let (launch_at, vault_at) = (At::Project(&k.launch, "the launch"), At::Project(&k.vault, "Client A"));
    let mut routines = Routines::default();
    let handed = |w: &mut World, outcome: &OutcomeId, to: &ThreadId| -> u64 {
        let applied = w.ok(w.member(), hand_over(outcome, to));
        seq_of(&applied, EventKind::OutcomeHandedOver, outcome.as_str())
    };
    let event = "outcome.handed_over";

    let flyers = w.outcome(&k.launch, "Flyers");
    let seq = handed(&mut w, &flyers, &k.open_straddler);
    routines.check(&mut w, "an open outcome handed to a straddler", event, seq, &[], &[launch_at, At::Workspace, vault_at]);
    let seq = handed(&mut w, &flyers, &k.talk);
    routines.check(&mut w, "an open outcome handed from a straddler", event, seq, &[], &[launch_at, At::Workspace, vault_at]);
    let seq = handed(&mut w, &flyers, &k.launch_hive);
    routines.check(&mut w, "an open outcome handed on its own side", event, seq, &[launch_at, At::Workspace], &[vault_at]);

    let contract = w.outcome(&k.vault, "Contract");
    let seq = handed(&mut w, &contract, &k.sealed_straddler);
    routines.check(&mut w, "a sealed outcome handed to a straddler", event, seq, &[], &[vault_at, launch_at, At::Workspace]);
    let seq = handed(&mut w, &contract, &k.vault_hive);
    routines.check(&mut w, "a sealed outcome handed from a straddler", event, seq, &[], &[vault_at, launch_at, At::Workspace]);
    let invoice = w.outcome(&k.vault, "Invoice");
    let seq = handed(&mut w, &invoice, &k.vault_hive);
    routines.check(&mut w, "a sealed outcome handed on its own side", event, seq, &[vault_at], &[launch_at, At::Workspace]);
}
