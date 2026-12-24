//! A routine the member made may keep rows from across a sealed wall: a
//! workspace routine whose turns run as a sealed project's role, its
//! threads at that project's place. A thread outside the wall that changes
//! its programs is refused (`#9874` L3: a change from a thread is weighed
//! with every field the routine keeps), in words naming none of them, and
//! nothing is asked. A change that is asked shows the routine's other
//! fields beside its programs (`routine::routine_fields`, through
//! `now_text` and `changed_fields`), and the ask is the thread's to read
//! back: those fields name the kept rows only as the asking thread may read
//! them, one it does not see by its kind alone ("a role", "a place"), never
//! by its name or its id. A thread inside the compartment, and an open
//! thread naming open rows, read every name, and the member's yes to the
//! ask applies, as it is checked against what the asking thread read. (Every
//! row the renderer names, the connection a routine reads and the outcome
//! it files under too, is pinned straight on the renderer by the unit test
//! `routine::tests::a_routines_kept_rows_are_named_only_as_the_caller_sees_them`.)
//!
//! Whatever the thread is told (an ask, or a refusal of the change), no
//! sealed row's name or id is in it. The wall holds both ways (`#12197`):
//! sealed work reads an open row it is not told of by its kind alone too.
//!
//! Whether a field changes is told by the row itself, never by how it
//! reads: a kept row the thread does not see, swapped for one it sees
//! that is named like a kind ("a role"), is still shown as a change, in
//! the ask's words and its diff. And a change the member makes while the
//! ask is open, to a row the thread does not see, lapses the ask, though
//! it reads the same.
//!
//! `itm_01M9Q3TYENMG3A8MSTKG9TS83Z` (`#9874` L1).
//!
//! Run with `cargo test -p pill-record --test sealed_routines sealed_routine_kept_names::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

fn seal(w: &mut World, project: &ProjectId) {
    let vault: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Vault compartment".into(), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: project.clone(), compartment: Some(vault) }));
}

fn only(project: &ProjectId) -> Reach {
    Reach { projects: ProjectReach::Only { projects: vec![project.clone()] }, threads: ThreadReach::None, lines: Vec::new(), except: Vec::new() }
}

/// A place kept for one project alone (`None`: the member's default reach).
fn place(w: &mut World, project: Option<&ProjectId>, name: &str) -> PlaceId {
    made(&w.ok(
        w.member(),
        Command::PlaceAdd(PlaceAdd {
            region: None,
            reach: project.map(only),
            kind: PlaceKind::Node,
            id: None,
            keeps_idle: None,
            updates: None,
            provider: String::new(),
            name: name.into(),
            location: Where::Here,
            at_once: 1,
            when_full: WhenFull::Queue,
        }),
    ))
}

/// A reader connection that reads `inbox`, kept for one project alone
/// (`None`: everywhere).
fn reader(w: &mut World, project: Option<&ProjectId>, name: &str) -> ConnectionId {
    made(&w.ok(
        w.member(),
        Command::ConnectionMake(ConnectionMake {
            id: None,
            name: name.into(),
            reader: "blob:reader-1".into(),
            reader_text: None,
            runs_on: RunsOn::Kind { kind: "any".into() },
            declares: Declares { reads: vec![Readable { what: "inbox".into(), options: Vec::new() }], ..Declares::default() },
            credential: None,
            kind: None,
            backend: ConnectionBackend::Reader,
            summary: None,
            use_when: None,
            reach: project.map(only),
        }),
    ))
}

fn gate(program: &str) -> RoutineGate {
    RoutineGate {
        script: RoutineScript::Argv { program: program.into(), args: Vec::new(), cwd: None },
        runs_on: RoutineRunsOn::ProjectDefault,
        timeout_ms: None,
        mode: GateMode::Output,
        env_keys: Vec::new(),
        env_secrets: Default::default(),
        integration_poll: None,
    }
}

/// The rows one side of the wall keeps, and their names.
struct Rows {
    connection: ConnectionId,
    outcome: OutcomeId,
    place: PlaceId,
    role: RoleId,
    names: [&'static str; 4],
}

impl Rows {
    /// Rows of `project`: its outcome and role, and a connection and a
    /// place kept for it alone (`kept`) or for everywhere.
    fn make(w: &mut World, project: &ProjectId, kept: bool, names: [&'static str; 4]) -> Rows {
        let [connection, outcome, place_name, role] = names;
        let scope = Scope::Project { project: project.clone() };
        Rows {
            connection: reader(w, kept.then_some(project), connection),
            outcome: w.outcome(project, outcome),
            place: place(w, kept.then_some(project), place_name),
            role: w.role(role, |r| r.scope = scope),
            names,
        }
    }

    /// Every name and id of these rows: none may reach a thread that does
    /// not see them.
    fn said(&self) -> Vec<String> {
        let mut out: Vec<String> = self.names.iter().map(|n| n.to_string()).collect();
        out.extend([self.connection.to_string(), self.outcome.to_string(), self.place.to_string(), self.role.to_string()]);
        out
    }
}

/// A gated routine the member makes in `scope` over `rows`: each run
/// starts a turn as the role (in a project, `to` names where it goes), its
/// threads at the place. Only a routine that starts turns or runs a script
/// has programs, so only such a routine's other fields are shown beside
/// them.
fn routine(w: &mut World, scope: &Scope, rows: &Rows, role: &RoleId, to: RoutineTarget, tag: &str) -> RoutineId {
    let mut turns = RoutineCreate {
        id: None,
        scope: scope.clone(),
        name: format!("Morning turn {tag}"),
        note: String::new(),
        reads: None,
        when: RoutineWhen::Every { interval: HOUR },
        does: RoutineDoes::Turn { text: "Sum up.".into(), thread: None, role: Some(role.clone()), to, model: None, harness: None, effort: None, speed: None },
        settings: RoutineSettings::default(),
        gate: Some(gate("/usr/local/bin/has-news")),
    };
    turns.settings.place = Some(rows.place.clone());
    made(&w.ok(w.member(), Command::RoutineCreate(turns)))
}

/// A thread's change to a routine's gate: a change to its programs, asked
/// of the member.
fn new_gate(routine: &RoutineId) -> Command {
    Command::RoutineUpdate(RoutineUpdate {
        routine: routine.clone(),
        name: None,
        note: None,
        reads: None,
        when: None,
        does: None,
        settings: None,
        gate: Some(Some(gate("/usr/local/bin/has-anything"))),
    })
}

fn yes(ask: &Ask) -> Command {
    Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), ask: ask.id.clone(), part: ask.parts[0].id.clone(), value: AnswerValue::Yes, through: "the app".into(), note: String::new(), expect_rev: None })
}

/// Everything an ask says: its title, each part's before and after, and
/// its blocks, as the thread reads it back.
fn ask_text(ask: &Ask) -> String {
    serde_json::to_string(ask).expect("an ask serialises")
}

fn before_after(ask: &Ask) -> (String, String) {
    match &ask.parts[0].spec {
        PartSpec::Change { before, after, .. } => (before.clone(), after.clone()),
        other => panic!("a change: {other:?}"),
    }
}

struct Fixture {
    w: World,
    vault: ProjectId,
    sealed: Rows,
    open: Rows,
    home: ThreadId,
}

fn fixture() -> Fixture {
    let mut w = World::new();
    let vault = w.project("Vault");
    let launch = w.project("Launch");
    seal(&mut w, &vault);
    let sealed = Rows::make(&mut w, &vault, true, ["Vault reader", "Vault audit", "Vault box", "Vault auditor"]);
    let open = Rows::make(&mut w, &launch, false, ["Launch reader", "Launch plan", "Launch box", "Launch writer"]);
    let home = w.thread(None, "Morning things");
    Fixture { w, vault, sealed, open, home }
}

/// An open thread outside projects changes the programs of a workspace
/// routine that keeps a sealed project's role and place. A change from a
/// thread is weighed with every field the routine keeps (`#9874` L3), so
/// it is refused as invalid, in words that name neither (nor give their
/// ids), and nothing is asked or changed. (Were it ever asked again, the
/// ask's words are pinned to name them by their kind alone by
/// `routine::tests::a_routines_kept_rows_are_named_only_as_the_caller_sees_them`.)
#[test]
fn a_routines_kept_sealed_rows_are_never_named_to_a_thread_outside_the_wall() {
    let Fixture { mut w, sealed, home, .. } = fixture();
    let id = routine(&mut w, &Scope::Workspace, &sealed, &sealed.role, RoutineTarget::NewThread, "kept");
    let said = sealed.said();
    let asks_before = w.store.all::<Ask>().unwrap().len();
    let rejected = match w.send(World::agent(&home), new_gate(&id)) {
        Ok(applied) => panic!("a change keeping rows behind the wall is refused (`#9874` L3), not {:?}", applied.output),
        Err(rejected) => rejected,
    };
    assert!(matches!(rejected, Rejected::Invalid { .. }), "refused as invalid: {rejected:?}");
    let text = format!("{rejected} {rejected:?}");
    let leaks: Vec<&String> = said.iter().filter(|s| text.contains(s.as_str())).collect();
    assert!(leaks.is_empty(), "sealed rows named in a refusal: {leaks:?}\n{text}");
    assert_eq!(w.store.all::<Ask>().unwrap().len(), asks_before, "nothing is asked");
    assert_eq!(w.store.find::<Routine>(id.as_str()).unwrap().unwrap().gate, Some(gate("/usr/local/bin/has-news")), "nothing changes");
}

/// The same routine over an open project's rows: the open thread reads
/// each by its name.
#[test]
fn a_routines_kept_open_rows_are_named_to_an_open_thread() {
    let Fixture { mut w, open, home, .. } = fixture();
    let id = routine(&mut w, &Scope::Workspace, &open, &open.role, RoutineTarget::NewThread, "open");
    let applied = w.ok(World::agent(&home), new_gate(&id));
    let Output::Raised { ask } = &applied.output else { panic!("asked: {:?}", applied.output) };
    let (before, _) = before_after(ask);
    for want in ["As the role: Launch writer", "Place: Launch box"] {
        assert!(before.contains(want), "`{want}`: {before}");
    }
    w.ok(w.member(), yes(ask));
    assert_eq!(w.store.find::<Routine>(id.as_str()).unwrap().unwrap().gate, Some(gate("/usr/local/bin/has-anything")));
}

/// Inside the compartment, the project's Hive reads its own project's rows
/// by their names, on its own project's routine: it runs as the Hive (the
/// one role a project's routine runs as), files a task under the outcome
/// each run, its threads at the place.
#[test]
fn a_sealed_projects_hive_reads_its_own_rows_by_name() {
    let Fixture { mut w, vault, sealed, .. } = fixture();
    let hive = w.hive(&vault);
    let hive_role = w.project_role(&vault, ProjectRole::Hive);
    let hive_name = w.store.find::<Role>(hive_role.as_str()).unwrap().unwrap().name;
    let id = routine(&mut w, &Scope::Project { project: vault.clone() }, &sealed, &hive_role, RoutineTarget::NewTask { outcome: Some(sealed.outcome.clone()) }, "inside");
    let applied = w.ok(World::agent(&hive), new_gate(&id));
    let Output::Raised { ask } = &applied.output else { panic!("asked: {:?}", applied.output) };
    let (before, _) = before_after(ask);
    for want in [format!("As the role: {hive_name}"), "It goes to: a task under Vault audit".to_owned(), "Place: Vault box".to_owned()] {
        assert!(before.contains(&want), "`{want}`: {before}");
    }
    w.ok(w.member(), yes(ask));
    assert_eq!(w.store.find::<Routine>(id.as_str()).unwrap().unwrap().gate, Some(gate("/usr/local/bin/has-anything")));
}

/// The routine's turn as a thread would set it: as `role`, to a new thread.
fn turns_as(role: &RoleId) -> RoutineDoes {
    RoutineDoes::Turn { text: "Sum up.".into(), thread: None, role: Some(role.clone()), to: RoutineTarget::NewThread, model: None, harness: None, effort: None, speed: None }
}

/// The blocks of the ask's part titled `title`, as diffs.
fn diff<'a>(ask: &'a Ask, title: &str) -> Option<&'a ReviewDiff> {
    ask.parts[0].blocks.iter().find_map(|b| match b {
        ReviewBlock::Diff(d) if d.title == title => Some(d),
        _ => None,
    })
}

/// Sealed to open (`#12197`): a sealed project's routine keeps, as the
/// member set it, an open place kept for everywhere, which does not cover
/// the sealed compartment. Its Hive changes its gate and where its threads
/// start (so what it would be keeps nothing outside the wall, and the
/// scope's own checks let it through): the ask reads the open place it is
/// not told of by its kind alone, never its name or id, and the member's
/// yes applies.
#[test]
fn a_sealed_projects_hive_reads_a_kept_open_place_by_its_kind_alone() {
    let Fixture { mut w, vault, sealed, open, .. } = fixture();
    let hive = w.hive(&vault);
    let hive_role = w.project_role(&vault, ProjectRole::Hive);
    let mut kept = Rows { place: open.place.clone(), ..sealed };
    kept.names = ["Vault reader", "Vault audit", "Launch box", "Vault auditor"];
    let id = routine(&mut w, &Scope::Project { project: vault.clone() }, &kept, &hive_role, RoutineTarget::NewTask { outcome: Some(kept.outcome.clone()) }, "open place");
    let mut change = new_gate(&id);
    if let Command::RoutineUpdate(update) = &mut change {
        update.settings = Some(RoutineSettings::default());
    }
    let applied = w.ok(World::agent(&hive), change);
    let Output::Raised { ask } = &applied.output else { panic!("asked: {:?}", applied.output) };
    let text = ask_text(ask);
    for open_row in ["Launch box", open.place.as_str()] {
        assert!(!text.contains(open_row), "`{open_row}` named to sealed work:\n{text}");
    }
    let (before, after) = before_after(ask);
    assert!(before.contains("Place: a place"), "the open place by its kind alone: {before}");
    assert!(after.contains("Place: a place → where new threads start"), "what changes: {after}");
    w.ok(w.member(), yes(ask));
    let row = w.store.find::<Routine>(id.as_str()).unwrap().unwrap();
    assert_eq!(row.gate, Some(gate("/usr/local/bin/has-anything")), "applied on his yes");
    assert_eq!(row.settings.place, None);
    assert!(w.ask(&ask.id).withdrawn.is_none(), "not closed as lapsed");
}

/// P2-1(a): a workspace routine keeps a sealed project's role, which an
/// open thread reads as "a role". The thread swaps it for a role it sees
/// that is named "a role", and changes the gate. The swap is a change all
/// the same: in the ask's words (never "No other field changes.") and in
/// its diff, marked as another without naming the sealed role or its id.
#[test]
fn a_kept_row_swapped_for_one_that_reads_the_same_is_still_a_change() {
    let Fixture { mut w, sealed, home, .. } = fixture();
    let id = routine(&mut w, &Scope::Workspace, &sealed, &sealed.role, RoutineTarget::NewThread, "swap");
    // The routine keeps only the sealed role: where its threads start is
    // left as it is by default.
    w.ok(
        w.member(),
        Command::RoutineUpdate(RoutineUpdate { routine: id.clone(), name: None, note: None, reads: None, when: None, does: None, settings: Some(RoutineSettings::default()), gate: None }),
    );
    let lookalike = w.role("a role", |_| {});
    let mut change = new_gate(&id);
    if let Command::RoutineUpdate(update) = &mut change {
        update.does = Some(turns_as(&lookalike));
    }
    let applied = w.ok(World::agent(&home), change);
    let Output::Raised { ask } = &applied.output else { panic!("asked: {:?}", applied.output) };
    let text = ask_text(ask);
    for sealed_row in ["Vault auditor", sealed.role.as_str()] {
        assert!(!text.contains(sealed_row), "`{sealed_row}` named across the wall:\n{text}");
    }
    let (before, after) = before_after(ask);
    assert!(before.contains("As the role: a role"), "{before}");
    assert!(!after.contains("No other field changes."), "the swap is a change: {after}");
    assert!(after.contains("As the role: a role → a role (a different one)"), "{after}");
    let block = diff(ask, "Other fields it changes").unwrap_or_else(|| panic!("the swap's diff: {:?}", ask.parts[0].blocks));
    assert!(block.before.contains("As the role: a role"), "{block:?}");
    assert!(block.after.contains("As the role: a role (a different one)"), "{block:?}");
    assert_ne!(block.before, block.after);
    w.ok(w.member(), yes(ask));
    let row = w.store.find::<Routine>(id.as_str()).unwrap().unwrap();
    assert_eq!(row.gate, Some(gate("/usr/local/bin/has-anything")), "applied on his yes");
    assert_eq!(row.does, turns_as(&lookalike));
}

/// `#12611` Review 1 P2-1 and M2, through a thread's own `routine.update`:
/// a workspace routine's failed script wakes `Ops` as `Night watch`. An
/// open thread swaps it for a thread it made, titled `Ops as Night watch`,
/// with no role (with the same prompt, or a new one), or for another
/// thread it made that is also titled `Ops` (with a new prompt). Every row
/// is one it sees, so it is asked; whom it wakes reads the same, and is
/// marked as another all the same, in the ask's words and in the diff of
/// whom it wakes, which is never dropped.
#[test]
fn a_wake_swapped_for_one_that_reads_the_same_is_still_a_change_in_the_ask() {
    let Fixture { mut w, home, .. } = fixture();
    let ops: ThreadId = made(&w.ok(World::agent(&home), Command::ThreadCreate(new_thread(None, "Ops"))));
    let crafted: ThreadId = made(&w.ok(World::agent(&home), Command::ThreadCreate(new_thread(None, "Ops as Night watch"))));
    let twin: ThreadId = made(&w.ok(World::agent(&home), Command::ThreadCreate(new_thread(None, "Ops"))));
    let night = w.role("Night watch", |_| {});
    let script = |thread: &ThreadId, role: Option<&RoleId>, prompt: &str| RoutineDoes::Script {
        script: RoutineScript::Argv { program: "sweep".into(), args: Vec::new(), cwd: None },
        runs_on: RoutineRunsOn::ProjectDefault,
        timeout_ms: None,
        env_keys: Vec::new(),
        env_secrets: Default::default(),
        on_error: Some(ScriptErrorWake { prompt: prompt.into(), thread: Some(thread.clone()), role: role.cloned() }),
    };
    let cases = [
        ("a crafted title, the same prompt", script(&crafted, None, "Look."), "wakes Ops as Night watch (a different one) with:\nLook."),
        ("a crafted title, a new prompt", script(&crafted, None, "Look again."), "wakes Ops as Night watch (a different one) with:\nLook again."),
        ("a thread of the same title, a new prompt", script(&twin, Some(&night), "Look again."), "wakes Ops (a different one) as Night watch with:\nLook again."),
    ];
    for (n, (what, does, want)) in cases.into_iter().enumerate() {
        let id: RoutineId = made(&w.ok(
            w.member(),
            Command::RoutineCreate(RoutineCreate {
                id: None,
                scope: Scope::Workspace,
                name: format!("Nightly sweep {n}"),
                note: String::new(),
                reads: None,
                when: RoutineWhen::Every { interval: HOUR },
                does: script(&ops, Some(&night), "Look."),
                settings: RoutineSettings::default(),
                gate: None,
            }),
        ));
        let applied = w.ok(
            World::agent(&home),
            Command::RoutineUpdate(RoutineUpdate { routine: id, name: None, note: None, reads: None, when: None, does: Some(does), settings: None, gate: None }),
        );
        let Output::Raised { ask } = &applied.output else { panic!("{what}: asked: {:?}", applied.output) };
        let (before, after) = before_after(ask);
        assert!(before.contains("it wakes Ops as Night watch with:"), "{what}: {before}");
        assert!(after.contains(&format!("it {}", want.split('\n').next().unwrap())), "{what}: {after}");
        let block = diff(ask, "If its script fails").unwrap_or_else(|| panic!("{what}: the wake's diff is never dropped: {:?}", ask.parts[0].blocks));
        assert!(block.before.starts_with("wakes Ops as Night watch with:\nLook."), "{what}: {block:?}");
        assert_eq!(block.after, want, "{what}");
    }
}

/// P2-1(b): while an open thread's change to a routine's programs is
/// asked, the member swaps the sealed role it keeps for another sealed
/// role. Both read "a role" to the thread, so the ask reads as it did; it
/// lapses all the same, and his yes changes nothing.
#[test]
fn a_change_since_to_a_row_the_asker_does_not_see_lapses_the_ask() {
    let Fixture { mut w, vault, sealed, open, home } = fixture();
    let id = routine(&mut w, &Scope::Workspace, &sealed, &sealed.role, RoutineTarget::NewThread, "lapse");
    w.ok(
        w.member(),
        Command::RoutineUpdate(RoutineUpdate { routine: id.clone(), name: None, note: None, reads: None, when: None, does: None, settings: Some(RoutineSettings::default()), gate: None }),
    );
    let mut change = new_gate(&id);
    if let Command::RoutineUpdate(update) = &mut change {
        update.does = Some(turns_as(&open.role));
    }
    let applied = w.ok(World::agent(&home), change);
    let Output::Raised { ask } = &applied.output else { panic!("asked: {:?}", applied.output) };
    let (before, _) = before_after(ask);
    assert!(before.contains("As the role: a role"), "{before}");

    let scope = Scope::Project { project: vault.clone() };
    let other = w.role("Vault keeper", |r| r.scope = scope);
    w.ok(
        w.member(),
        Command::RoutineUpdate(RoutineUpdate { routine: id.clone(), name: None, note: None, reads: None, when: None, does: Some(turns_as(&other)), settings: None, gate: None }),
    );
    let _ = w.send(w.member(), yes(ask));
    assert!(w.ask(&ask.id).withdrawn.is_some(), "lapsed: the routine changed since it was asked");
    let row = w.store.find::<Routine>(id.as_str()).unwrap().unwrap();
    assert_eq!(row.gate, Some(gate("/usr/local/bin/has-news")), "his yes changed nothing");
    assert_eq!(row.does, turns_as(&other), "the member's own change stands");
}
