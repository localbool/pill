//! A legacy workspace playbook is the workspace's: seen from open work
//! only, as a workspace role is. A sealed thread or a straddler naming one
//! in `playbook.remove` or `playbook.copy` is refused word for word as for
//! one that is not there, ahead of the project `playbook.copy` names, and
//! nothing is asked. Before, `playbook.remove` asked the member about it,
//! and `playbook.copy` either asked or answered for `to_project` instead,
//! so whether a workspace playbook was there read apart from a ghost.
//!
//! `playbook.file` never says back the id of the playbook an outcome
//! started from when the caller does not see that playbook (a workspace
//! one from sealed work, one across a wall, one since removed): it reads
//! as having started from a playbook, naming none.
//!
//! Each probe is collected rather than panicking at the first one, so a run
//! says how many of them leak.
//!
//! `itm_01M9NNK8DS88F60RP1AYFE7SNB` (`waves/active #12783`).
//!
//! Run with `cargo test -p pill-record --test sealed_routines sealed_workspace_playbook_guard::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use serde_json::{json, Value};

const GHOST_BOOK: &str = "pbk_01JD0000000000000000000000";
const GHOST_PROJECT: &str = "prj_01JD0000000000000000000000";
const CHOSEN: &str = "pbk_01JD0000000000000000000009";
const REDACTED: &str = "the outcome started from a playbook already";

fn command(name: &str, args: Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"))
}

fn scope(project: &ProjectId) -> Value {
    json!({ "kind": "project", "project": project })
}

fn one_step() -> Value {
    json!([{ "title": "Look", "closes_on": { "kind": "manual" } }])
}

fn remove(book: &str) -> Command {
    command("playbook.remove", json!({ "playbook": book }))
}

fn copy(book: &str, to: &str) -> Command {
    command("playbook.copy", json!({ "playbook": book, "to_project": to }))
}

fn update(book: &str) -> Command {
    command("playbook.update", json!({ "playbook": book, "name": "Renamed" }))
}

fn file(book: &str, outcome: &str) -> Command {
    command("playbook.file", json!({ "playbook": book, "outcome": outcome, "title": "Login fails" }))
}

/// A world kept in a file, so a test can write a row as an older record
/// kept it, and the path to reach it with.
fn world_on_disk(name: &str) -> (World, std::path::PathBuf) {
    let dir = std::env::temp_dir().join(format!("pill-workspace-playbook-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    (World::with(pill_record::SqliteStore::open(&path).unwrap()), path)
}

/// Writes a JSON value into a row's body behind the record's back, as an
/// older record holds it.
fn behind_its_back(path: &std::path::Path, table: &str, id: &str, field: &str, value: Value) {
    let raw = rusqlite::Connection::open(path).unwrap();
    let changed = raw
        .execute(&format!("UPDATE {table} SET body = json_set(body, '{field}', json(?1)) WHERE id = ?2"), rusqlite::params![value.to_string(), id])
        .unwrap();
    assert_eq!(changed, 1, "the row is there to change");
}

fn playbook(w: &mut World, project: &ProjectId, name: &str) -> PlaybookId {
    made(&w.ok(w.member(), command("playbook.create", json!({ "scope": scope(project), "name": name, "steps": one_step() }))))
}

/// A legacy workspace playbook: made in `project`, then scoped to the
/// workspace as a record from before project scopes keeps it.
fn workspace_playbook(w: &mut World, path: &std::path::Path, project: &ProjectId, name: &str) -> PlaybookId {
    let book = playbook(w, project, name);
    behind_its_back(path, "r_playbook", book.as_str(), "$.scope", json!({ "kind": "workspace" }));
    let row = w.store.find::<Playbook>(book.as_str()).unwrap().expect("the playbook is there");
    assert_eq!(row.scope, Scope::Workspace, "the playbook is the workspace's");
    book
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

/// Every playbook, outcome and ask as it stands, revisions aside, and how
/// many items there are.
fn snapshot(w: &World) -> String {
    let strip = |mut v: Value| {
        if let Some(rows) = v.as_array_mut() {
            for row in rows {
                row["rev"] = Value::Null;
            }
        }
        v
    };
    let rows = (
        strip(serde_json::to_value(w.store.all::<Playbook>().unwrap()).unwrap()),
        strip(serde_json::to_value(w.store.all::<Outcome>().unwrap()).unwrap()),
        w.store.all::<Ask>().unwrap().len(),
        w.store.all::<Item>().unwrap().len(),
    );
    serde_json::to_string(&rows).unwrap()
}

/// What went wrong, collected: a probe that leaks is one line here.
#[derive(Default)]
struct Leaks {
    probes: usize,
    found: Vec<String>,
}

impl Leaks {
    /// `kept` and `missing` are each refused as no row of `kind` naming the
    /// id given, read word for word alike once the ids are masked, and
    /// nothing is changed or asked either way.
    #[allow(clippy::too_many_arguments)]
    fn alike(&mut self, w: &mut World, by: &ThreadId, kind: RowKind, kept: (Command, &str), missing: (Command, &str), what: &str) {
        self.probes += 1;
        let before = snapshot(w);
        let (kept_cmd, kept_id) = kept;
        let (missing_cmd, missing_id) = missing;
        let kept = w.send(World::agent(by), kept_cmd);
        let missing = w.send(World::agent(by), missing_cmd);
        if snapshot(w) != before {
            self.found.push(format!("{what}: a playbook, outcome, ask or item changed"));
        }
        let (kept, missing) = match (kept, missing) {
            (Err(kept), Err(missing)) => (kept, missing),
            (kept, missing) => {
                self.found.push(format!("{what}: accepted (kept {:?} | missing {:?})", kept.map(|a| a.output), missing.map(|a| a.output)));
                return;
            }
        };
        for (refused, id) in [(&kept, kept_id), (&missing, missing_id)] {
            match refused {
                Rejected::NotFound { row } if row.kind == kind && row.id == id => {}
                other => {
                    self.found.push(format!("{what}: refused as {other} ({other:?}), not as no {kind:?} {id}"));
                    return;
                }
            }
        }
        let masked = |r: &Rejected, id: &str| {
            let json = serde_json::to_string(r).unwrap();
            format!("{r} | {r:?} | {json}").replace(id, "<id>")
        };
        if masked(&kept, kept_id) != masked(&missing, missing_id) {
            self.found.push(format!("{what}: a kept row and a missing one read apart"));
        }
    }

    /// `playbook.file` by `by` is refused as a conflict reading exactly
    /// `reason`, naming no playbook id it was not given.
    fn conflict(&mut self, w: &mut World, by: Actor, cmd: Command, reason: &str, hidden: &[&str], what: &str) {
        self.probes += 1;
        let before = snapshot(w);
        let sent = w.send(by, cmd);
        if snapshot(w) != before {
            self.found.push(format!("{what}: a playbook, outcome, ask or item changed"));
        }
        match &sent {
            Err(Rejected::Conflict { reason: said }) if said == reason => {}
            other => self.found.push(format!("{what}: answered {other:?}, not the conflict {reason:?}")),
        }
        let said = format!("{sent:?}");
        for id in hidden {
            if said.contains(id) {
                self.found.push(format!("{what}: the hidden playbook {id} is said back: {said}"));
            }
        }
    }

    fn check(&mut self, ok: bool, what: impl Into<String>) {
        self.probes += 1;
        if !ok {
            self.found.push(what.into());
        }
    }

    fn none(self, test: &str) {
        assert!(
            self.found.is_empty(),
            "{test}: {} of {} probes leak across the wall:\n  {}",
            self.found.len(),
            self.probes,
            self.found.join("\n  ")
        );
    }
}

struct Walls {
    /// Sealed, in Vault A.
    client_a: ProjectId,
    /// Sealed, in Vault B.
    rival: ProjectId,
    /// Open.
    launch: ProjectId,
    /// Open.
    office: ProjectId,
}

fn walls(w: &mut World) -> Walls {
    let client_a = w.project("Client A");
    seal(w, &[&client_a], "Vault A");
    let rival = w.project("Rival");
    seal(w, &[&rival], "Vault B");
    let launch = w.project("Spring launch");
    let office = w.project("Office move");
    Walls { client_a, rival, launch, office }
}

struct Cast {
    home: ThreadId,
    launch_hive: ThreadId,
    launch_worker: ThreadId,
    sealed_hive: ThreadId,
    sealed_worker: ThreadId,
    /// A helper outside projects under a Vault A thread.
    sealed_helper: ThreadId,
    /// An open project's thread under a Vault A root.
    open_straddler: ThreadId,
    /// A Vault A thread under an open root.
    sealed_straddler: ThreadId,
    /// A Vault A thread under a Vault B root.
    vault_straddler: ThreadId,
}

fn cast(w: &mut World, walls: &Walls) -> Cast {
    let Walls { client_a, rival, launch, office } = walls;
    // Each project's Hive first, so a straddler in a Hive role is never
    // taken for it.
    let launch_hive = w.hive(launch);
    let sealed_hive = w.hive(client_a);
    w.hive(rival);
    w.hive(office);
    let home = w.thread(None, "Home");
    let launch_worker = w.thread(Some(launch), "Print run");
    let sealed_worker = w.thread(Some(client_a), "Clause review");
    let rival_worker = w.thread(Some(rival), "Bid review");
    let sealed_helper = helper_of(w, &sealed_worker, None, "Client A, the numbers");
    let open_straddler = helper_of(w, &sealed_worker, Some(launch), "Spring launch, from Client A");
    let sealed_straddler = helper_of(w, &launch_worker, Some(client_a), "Client A, from the print run");
    let vault_straddler = helper_of(w, &rival_worker, Some(client_a), "Client A, from the bid");
    Cast { home, launch_hive, launch_worker, sealed_hive, sealed_worker, sealed_helper, open_straddler, sealed_straddler, vault_straddler }
}

/// Group 1: `playbook.remove`, `playbook.copy` (to every kind of project),
/// `playbook.update` and `playbook.file` naming a legacy workspace
/// playbook, from a sealed Hive, worker or helper or any straddler, read
/// word for word as naming one that is not there. Nothing is asked.
#[test]
fn a_workspace_playbook_reads_as_none_to_sealed_work_and_straddlers() {
    let (mut w, path) = world_on_disk("group-1");
    let walls = walls(&mut w);
    let cast = cast(&mut w, &walls);
    let ws_book = workspace_playbook(&mut w, &path, &walls.launch, "Workspace steps");
    let vault_outcome = w.outcome(&walls.client_a, "Contract");
    let launch_outcome = w.outcome(&walls.launch, "Posters");
    let targets: Vec<(&str, String)> = vec![
        ("Client A (sealed)", walls.client_a.to_string()),
        ("Spring launch (open)", walls.launch.to_string()),
        ("Office move (open)", walls.office.to_string()),
        ("Rival (other vault)", walls.rival.to_string()),
        ("a ghost project", GHOST_PROJECT.to_string()),
    ];
    let callers = [
        ("sealed Hive", &cast.sealed_hive, &vault_outcome),
        ("sealed worker", &cast.sealed_worker, &vault_outcome),
        ("sealed helper outside projects", &cast.sealed_helper, &vault_outcome),
        ("open straddler", &cast.open_straddler, &launch_outcome),
        ("sealed straddler", &cast.sealed_straddler, &vault_outcome),
        ("Vault A straddler under Vault B", &cast.vault_straddler, &vault_outcome),
    ];
    let mut leaks = Leaks::default();
    let asks = w.store.all::<Ask>().unwrap().len();
    for (who, by, outcome) in callers {
        let ws = ws_book.as_str();
        leaks.alike(&mut w, by, RowKind::Playbook, (remove(ws), ws), (remove(GHOST_BOOK), GHOST_BOOK), &format!("{who}: playbook.remove"));
        for (to_name, to) in &targets {
            leaks.alike(&mut w, by, RowKind::Playbook, (copy(ws, to), ws), (copy(GHOST_BOOK, to), GHOST_BOOK), &format!("{who}: playbook.copy to {to_name}"));
        }
        leaks.alike(&mut w, by, RowKind::Playbook, (update(ws), ws), (update(GHOST_BOOK), GHOST_BOOK), &format!("{who}: playbook.update"));
        leaks.alike(&mut w, by, RowKind::Playbook, (file(ws, outcome.as_str()), ws), (file(GHOST_BOOK, outcome.as_str()), GHOST_BOOK), &format!("{who}: playbook.file"));
    }
    leaks.check(w.store.all::<Ask>().unwrap().len() == asks, "an ask was raised");
    let row = w.store.find::<Playbook>(ws_book.as_str()).unwrap();
    leaks.check(row.as_ref().is_some_and(|b| b.scope == Scope::Workspace && b.name == "Workspace steps"), format!("the workspace playbook is not intact: {row:?}"));
    leaks.none("a_workspace_playbook_reads_as_none_to_sealed_work_and_straddlers");
}

/// Group 2: a project's playbook across a wall (either way, or a
/// straddler's own project's) is neither copied nor removed, read as no
/// playbook whatever `to_project` is; an open thread copying a workspace
/// playbook into a sealed project reads as naming a ghost project; and a
/// chosen id is refused alike before any row is read.
#[test]
fn a_playbook_across_a_wall_is_neither_copied_nor_removed() {
    let (mut w, path) = world_on_disk("group-2");
    let walls = walls(&mut w);
    let cast = cast(&mut w, &walls);
    let ws_book = workspace_playbook(&mut w, &path, &walls.launch, "Workspace steps");
    let launch_book = playbook(&mut w, &walls.launch, "Launch steps");
    let sealed_book = playbook(&mut w, &walls.client_a, "Vault A steps");
    let rival_book = playbook(&mut w, &walls.rival, "Vault B steps");
    let targets: Vec<String> = vec![walls.client_a.to_string(), walls.launch.to_string(), walls.office.to_string(), walls.rival.to_string(), GHOST_PROJECT.to_string()];
    let mut leaks = Leaks::default();
    let probes = [
        ("sealed Hive → open playbook", &cast.sealed_hive, &launch_book),
        ("sealed worker → open playbook", &cast.sealed_worker, &launch_book),
        ("open Hive → sealed playbook", &cast.launch_hive, &sealed_book),
        ("open worker → sealed playbook", &cast.launch_worker, &sealed_book),
        ("Home → sealed playbook", &cast.home, &sealed_book),
        ("Vault A Hive → Vault B playbook", &cast.sealed_hive, &rival_book),
        ("open straddler → its own project's playbook", &cast.open_straddler, &launch_book),
        ("sealed straddler → its own project's playbook", &cast.sealed_straddler, &sealed_book),
        ("Vault A straddler under Vault B → its own project's playbook", &cast.vault_straddler, &sealed_book),
    ];
    for (who, by, book) in probes {
        let kept = book.as_str();
        leaks.alike(&mut w, by, RowKind::Playbook, (remove(kept), kept), (remove(GHOST_BOOK), GHOST_BOOK), &format!("{who}: playbook.remove"));
        for to in &targets {
            leaks.alike(&mut w, by, RowKind::Playbook, (copy(kept, to), kept), (copy(GHOST_BOOK, to), GHOST_BOOK), &format!("{who}: playbook.copy to {to}"));
        }
    }
    // Open work sees the workspace playbook, and no sealed project.
    for (who, by) in [("open Hive", &cast.launch_hive), ("open worker", &cast.launch_worker), ("Home", &cast.home)] {
        for far in [&walls.client_a, &walls.rival] {
            leaks.alike(
                &mut w,
                by,
                RowKind::Project,
                (copy(ws_book.as_str(), far.as_str()), far.as_str()),
                (copy(ws_book.as_str(), GHOST_PROJECT), GHOST_PROJECT),
                &format!("{who}: playbook.copy of the workspace playbook to sealed {far}"),
            );
        }
    }
    // A chosen id is refused before the playbook is looked up.
    for (who, by) in [("sealed Hive", &cast.sealed_hive), ("open Hive", &cast.launch_hive), ("open straddler", &cast.open_straddler)] {
        leaks.probes += 1;
        let chosen = |book: &str| command("playbook.copy", json!({ "id": CHOSEN, "playbook": book, "to_project": walls.client_a }));
        let before = snapshot(&w);
        let kept = w.send(World::agent(by), chosen(ws_book.as_str()));
        let missing = w.send(World::agent(by), chosen(GHOST_BOOK));
        match (&kept, &missing) {
            (Err(Rejected::Invalid { reason: a }), Err(Rejected::Invalid { reason: b })) if a == b && a.contains("choose an id") => {}
            _ => leaks.found.push(format!("{who}: playbook.copy with a chosen id: {kept:?} | {missing:?}")),
        }
        leaks.check(snapshot(&w) == before, format!("{who}: playbook.copy with a chosen id changed something"));
    }
    leaks.none("a_playbook_across_a_wall_is_neither_copied_nor_removed");
}

/// Group 3: `playbook.file` onto an outcome that started from a playbook
/// the caller does not see (the workspace's from sealed work, one since
/// removed, one across a wall) says it started from a playbook, naming
/// none.
#[test]
fn playbook_file_never_says_a_hidden_started_playbook() {
    let (mut w, path) = world_on_disk("group-3");
    let walls = walls(&mut w);
    let cast = cast(&mut w, &walls);
    let ws_book = workspace_playbook(&mut w, &path, &walls.launch, "Workspace steps");
    let launch_book = playbook(&mut w, &walls.launch, "Launch steps");
    let rival_book = playbook(&mut w, &walls.rival, "Vault B steps");
    let vault_book = playbook(&mut w, &walls.client_a, "Vault A steps");
    let vault_outcome = w.outcome(&walls.client_a, "Contract");
    w.ok(w.member(), file(ws_book.as_str(), vault_outcome.as_str()));
    let mut leaks = Leaks::default();
    let sealed = [("sealed Hive", &cast.sealed_hive), ("sealed worker", &cast.sealed_worker), ("sealed helper outside projects", &cast.sealed_helper)];
    for (who, by) in sealed {
        leaks.conflict(
            &mut w,
            World::agent(by),
            file(vault_book.as_str(), vault_outcome.as_str()),
            REDACTED,
            &[ws_book.as_str(), "pbk_"],
            &format!("{who}: playbook.file onto an outcome started from the workspace playbook"),
        );
    }
    // Outcomes that started, as an older record has it, from a playbook
    // across the wall.
    for (name, far) in [("an open project's", &launch_book), ("Vault B's", &rival_book)] {
        let seeded = w.outcome(&walls.client_a, &format!("Started from {name}"));
        behind_its_back(&path, "r_outcome", seeded.as_str(), "$.playbook", json!(far.as_str()));
        for (who, by) in sealed {
            leaks.conflict(
                &mut w,
                World::agent(by),
                file(vault_book.as_str(), seeded.as_str()),
                REDACTED,
                &[far.as_str(), "pbk_"],
                &format!("{who}: playbook.file onto an outcome started from {name} playbook"),
            );
        }
    }
    // Once the workspace playbook is removed, it is no more said back.
    w.ok(w.member(), remove(ws_book.as_str()));
    for (who, by) in sealed {
        leaks.conflict(
            &mut w,
            World::agent(by),
            file(vault_book.as_str(), vault_outcome.as_str()),
            REDACTED,
            &[ws_book.as_str(), "pbk_"],
            &format!("{who}: playbook.file onto an outcome started from a removed playbook"),
        );
    }
    leaks.none("playbook_file_never_says_a_hidden_started_playbook");
}

/// Group 4: open work still reaches the workspace playbook (asked about
/// or copied, never told it is not there); a caller that sees the playbook
/// an outcome started from is still told which; and the member acts on it
/// as before.
#[test]
fn open_work_and_the_member_still_reach_the_workspace_playbook() {
    let (mut w, path) = world_on_disk("group-4");
    let walls = walls(&mut w);
    let cast = cast(&mut w, &walls);
    let ws_book = workspace_playbook(&mut w, &path, &walls.launch, "Workspace steps");
    for (who, by) in [("Home", &cast.home), ("open Hive", &cast.launch_hive), ("open worker", &cast.launch_worker)] {
        let removed = w.send(World::agent(by), remove(ws_book.as_str())).map(|a| a.output);
        assert!(matches!(removed, Ok(Output::Raised { .. })), "{who}: playbook.remove of the workspace playbook is asked: {removed:?}");
        for to in [&walls.launch, &walls.office] {
            let copied = w.send(World::agent(by), copy(ws_book.as_str(), to.as_str())).map(|a| a.output);
            assert!(!matches!(copied, Err(Rejected::NotFound { .. })), "{who}: playbook.copy of the workspace playbook to {to}: {copied:?}");
            // A copy made at once is taken away again, so the next caller's
            // meets no playbook of the same name.
            if let Ok(Output::Created { row }) = &copied {
                w.ok(w.member(), remove(row.id.as_str()));
            }
        }
    }
    assert!(w.store.find::<Playbook>(ws_book.as_str()).unwrap().is_some(), "the workspace playbook is still there: removing it is asked");

    // The open Hive is told which playbook an open outcome started from.
    let launch_outcome = w.outcome(&walls.launch, "Posters");
    let launch_book = playbook(&mut w, &walls.launch, "Launch steps");
    w.ok(w.member(), file(ws_book.as_str(), launch_outcome.as_str()));
    let told = w.refused(World::agent(&cast.launch_hive), file(launch_book.as_str(), launch_outcome.as_str()));
    assert_eq!(told, Rejected::conflict(format!("the outcome started from {ws_book} already")), "open Hive");

    // The sealed Hive is told which of its own playbooks one started from.
    let vault_book = playbook(&mut w, &walls.client_a, "Vault A steps");
    let vault_own = w.outcome(&walls.client_a, "Invoice");
    w.ok(w.member(), file(vault_book.as_str(), vault_own.as_str()));
    let told = w.refused(World::agent(&cast.sealed_hive), file(vault_book.as_str(), vault_own.as_str()));
    assert_eq!(told, Rejected::conflict(format!("the outcome started from {vault_book} already")), "sealed Hive");

    // The member sees every playbook, and still copies and removes it.
    let vault_outcome = w.outcome(&walls.client_a, "Contract");
    w.ok(w.member(), file(ws_book.as_str(), vault_outcome.as_str()));
    let told = w.refused(w.member(), file(vault_book.as_str(), vault_outcome.as_str()));
    assert_eq!(told, Rejected::conflict(format!("the outcome started from {ws_book} already")), "the member");
    let copied = w.ok(w.member(), copy(ws_book.as_str(), walls.client_a.as_str()));
    assert!(matches!(copied.output, Output::Created { .. }), "{:?}", copied.output);
    let removed = w.ok(w.member(), remove(ws_book.as_str()));
    assert!(matches!(removed.output, Output::Done), "{:?}", removed.output);
    assert!(w.store.find::<Playbook>(ws_book.as_str()).unwrap().is_none(), "the member removed it");
}
