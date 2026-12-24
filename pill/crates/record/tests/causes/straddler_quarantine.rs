//! A straddler (a thread with sides on both sides of a sealed wall: an open
//! project's thread under a sealed root, or a sealed project's thread under
//! an open one) sees no project's work, its own project's included, as the
//! hub's sight (`sight_from`), `page_notes` and `Viewer::sees_project`
//! already have it. So no own-project shortcut in `setting::guard` (or the
//! checks beside it) applies to it: naming its own project, a row of it, an
//! ask or a notice of it, or listing it, reads word for word as naming one
//! that is not there, and nothing is made or changed.
//!
//! Every other thread sees its own project's work, so nothing changes for
//! it: an ordinary project thread, and one wholly inside a sealed
//! compartment, still act on their own project. A straddler still acts on
//! what is its own outside projects: an item it alone owes in none.
//!
//! `itm_01M9J2145VC5MMRV3GYD904ZVB` (PR-D of `#6815`, `#6557` P2-1).
//!
//! Run with `cargo test -p pill-record --test causes straddler_quarantine::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use serde_json::{json, Value};

const GHOST: &str = "01JD0000000000000000000000";
/// A page's content, kept by the hub: the record holds its hash.
const BLOB: &str = "sha256:0000000000000000000000000000000000000000000000000000000000000000";

fn one_step() -> Value {
    json!([{ "title": "Look", "closes_on": { "kind": "manual" } }])
}

fn command(name: &str, args: Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"))
}

fn ghost<T: std::str::FromStr>(prefix: &str) -> T
where
    T::Err: std::fmt::Debug,
{
    format!("{prefix}_{GHOST}").parse().expect("a well-formed id")
}

fn scope(project: &ProjectId) -> Value {
    json!({ "kind": "project", "project": project })
}

/// The refusal reads as no row of `kind`, naming the id it was given, and
/// word for word as the one for a ghost id.
fn read_alike(kind: RowKind, kept: &Rejected, kept_id: &str, missing: &Rejected, missing_id: &str, what: &str) {
    for (refused, id) in [(kept, kept_id), (missing, missing_id)] {
        match refused {
            Rejected::NotFound { row } => {
                assert_eq!(row.kind, kind, "{what}: {refused:?}");
                assert_eq!(row.id, id, "{what}: the refusal names another row than the one given");
            }
            other => panic!("{what}: refused as {other:?}, not as no {kind:?}"),
        }
    }
    assert_eq!(
        format!("{kept} | {kept:?}").replace(kept_id, "<id>"),
        format!("{missing} | {missing:?}").replace(missing_id, "<id>"),
        "{what}: its own project's row and a missing one read apart"
    );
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
    Walls { client_a, launch }
}

/// Each own-project command a thread may send, as it is sent naming one
/// project: the board, a page, a rule, a role, an outcome, a routine's
/// proposal, a notice, a playbook, a project's settings, a new thread, and a
/// list naming it.
type Make = Box<dyn Fn(&ProjectId) -> Command>;
fn sweep() -> Vec<(&'static str, Make)> {
    vec![
        ("board.post", Box::new(|p: &ProjectId| command("board.post", json!({ "project": p, "channel": "dev/hub", "body": "Status: green." })))),
        ("board.create_channel", Box::new(|p: &ProjectId| command("board.create_channel", json!({ "project": p, "path": "dev/notes", "topic": "Notes." })))),
        ("page.create", Box::new(|p: &ProjectId| command("page.create", json!({ "project": p, "title": "plan.md", "kind": "markdown", "blob": BLOB })))),
        ("rule.add", Box::new(|p: &ProjectId| command("rule.add", json!({ "scope": scope(p), "text": "Keep the desk tidy" })))),
        ("role.create", Box::new(|p: &ProjectId| command("role.create", json!({ "scope": scope(p), "name": "Proofreader", "text": "Reads proofs." })))),
        ("outcome.create", Box::new(|p: &ProjectId| command("outcome.create", json!({ "project": p, "title": "Ship it" })))),
        (
            "routine.propose",
            Box::new(|p: &ProjectId| {
                command(
                    "routine.propose",
                    json!({
                        "scope": scope(p),
                        "name": "Nightly check",
                        "when": { "kind": "every", "interval": 900_000 },
                        "does": { "kind": "check", "name": "nightly" },
                    }),
                )
            }),
        ),
        ("notice.post", Box::new(|p: &ProjectId| command("notice.post", json!({ "project": p, "text": "The print run is booked." })))),
        ("playbook.create", Box::new(|p: &ProjectId| command("playbook.create", json!({ "scope": scope(p), "name": "Steps", "steps": one_step() })))),
        ("project.rename", Box::new(|p: &ProjectId| command("project.rename", json!({ "project": p, "name": "Renamed" })))),
        ("project.set_stuck_if_silent", Box::new(|p: &ProjectId| command("project.set_stuck_if_silent", json!({ "project": p, "minutes": 30 })))),
        ("thread.create", Box::new(|p: &ProjectId| Command::ThreadCreate(new_thread(Some(p), "A helper")))),
        ("contact.add, tied to it", Box::new(|p: &ProjectId| command("contact.add", json!({ "name": "Ana", "projects": [p] })))),
    ]
}

/// How many rows each command of the sweep would make.
fn rows(w: &World) -> [usize; 8] {
    [
        w.store.all::<Page>().unwrap().len(),
        w.store.all::<Rule>().unwrap().len(),
        w.store.all::<Role>().unwrap().len(),
        w.store.all::<Outcome>().unwrap().len(),
        w.store.all::<Notice>().unwrap().len(),
        w.store.all::<Playbook>().unwrap().len(),
        w.store.all::<Thread>().unwrap().len(),
        w.store.all::<Contact>().unwrap().len(),
    ]
}

/// The two kinds of straddler, each named with its own project: an open
/// project's helper under a sealed root, and a sealed project's helper
/// under an open root.
fn straddlers(w: &mut World, Walls { client_a, launch }: &Walls) -> Vec<(&'static str, ThreadId, ProjectId)> {
    let sealed_root = w.thread(Some(client_a), "Clause review");
    let open_root = w.thread(Some(launch), "Print run");
    let open_under_sealed = helper_of(w, &sealed_root, Some(launch), "Spring launch, from Client A");
    let sealed_under_open = helper_of(w, &open_root, Some(client_a), "Client A, from the print run");
    vec![
        ("open project's thread under a sealed root", open_under_sealed, launch.clone()),
        ("sealed project's thread under an open root", sealed_under_open, client_a.clone()),
    ]
}

/// Naming its own project, by `project`, a scope, `thread.create` or a
/// list, reads word for word as naming a missing one, whichever side of
/// the wall its own project is on, and nothing is made. Before, its own
/// project passed `guard` as its own (`own == Some(&project)`), so the
/// command answered on: what a straddler is not to see, told apart from
/// nothing.
#[test]
fn a_straddler_names_its_own_project_as_a_missing_one() {
    let mut w = World::new();
    let walls = walls(&mut w);
    w.hive(&walls.launch);
    w.hive(&walls.client_a);
    let no_project: ProjectId = ghost("prj");
    for (who, straddler, own) in straddlers(&mut w, &walls) {
        let before = rows(&w);
        for (what, make) in sweep() {
            let kept = w.refused(World::agent(&straddler), make(&own));
            let gone = w.refused(World::agent(&straddler), make(&no_project));
            read_alike(RowKind::Project, &kept, own.as_str(), &gone, no_project.as_str(), &format!("{who}, {what}"));
        }
        assert_eq!(rows(&w), before, "{who}: nothing was made");
        assert_eq!(w.store.find::<Project>(own.as_str()).unwrap().unwrap().name, if own == walls.launch { "Spring launch" } else { "Client A" }, "{who}: its project is as it was");
    }
}

/// An ask raised by `thread`, filed under its project (`derive::ask_place`).
fn raise(w: &mut World, thread: &ThreadId) -> AskId {
    made(&w.ok(
        World::agent(thread),
        command(
            "ask.raise",
            json!({
                "thread": thread,
                "title": "Ship the release notes?",
                "context": "The release notes for version 4 are written; publishing them puts them on the site before Friday's launch.",
                "parts": [{ "kind": "approve", "action": "Publish the notes", "does": "Puts them live.", "where": "The site", "undo": "Take them down." }],
            }),
        ),
    ))
}

/// The two kinds of straddler, each made with both its sides open so the
/// ask it raises is filed under its own project, then made to straddle by
/// sealing the project of one side (its root's, or its own). A straddler's
/// new ask stays outside projects (`derive::ask_place`); one raised before
/// stays its project's.
fn straddlers_with_asks(w: &mut World, Walls { launch, .. }: &Walls) -> Vec<(&'static str, ThreadId, ProjectId, AskId)> {
    let legal = w.project("Legal");
    let client_b = w.project("Client B");
    let legal_root = w.thread(Some(&legal), "Contract review");
    let launch_root = w.thread(Some(launch), "Print run");
    let open_under_sealed = helper_of(w, &legal_root, Some(launch), "Spring launch, from Legal");
    let sealed_under_open = helper_of(w, &launch_root, Some(&client_b), "Client B, from the print run");
    let mut out = Vec::new();
    for (who, straddler, own) in [
        ("open project's thread under a sealed root", open_under_sealed, launch.clone()),
        ("sealed project's thread under an open root", sealed_under_open, client_b.clone()),
    ] {
        let its_own = raise(w, &straddler);
        out.push((who, straddler, own, its_own));
    }
    seal(w, &[&legal, &client_b], "Counsel");
    out
}

/// A row of its own project named by its id (a rule, a role, a playbook, a
/// routine), an ask a worker raised in it, and an ask it raised itself
/// (filed under its own project) read word for word as one that is not
/// there, whichever side of the wall its own project is on, and each is
/// left as it was. Before, each passed `guard` as its own project's, and
/// the command answered on (`ask.withdraw`: not the raising thread's Hive),
/// telling it apart from nothing. Its own ask is kept from it too, as the
/// hub's sight (`sight_from`) keeps it: it sees no project's work, its own
/// project's included (`setting::ask_sealed_from`).
#[test]
fn a_straddler_names_no_row_of_its_own_project() {
    let mut w = World::new();
    let walls = walls(&mut w);
    for (who, straddler, own, its_own) in straddlers_with_asks(&mut w, &walls) {
        let worker = w.thread(Some(&own), "Proofs");
        let rule: RuleId = made(&w.ok(w.member(), command("rule.add", json!({ "scope": scope(&own), "text": "Proof twice" }))));
        let role: RoleId = made(&w.ok(w.member(), command("role.create", json!({ "scope": scope(&own), "name": "Proofreader", "text": "Reads proofs." }))));
        let playbook: PlaybookId = made(&w.ok(w.member(), command("playbook.create", json!({ "scope": scope(&own), "name": "Steps", "steps": one_step() }))));
        let routine: RoutineId = made(&w.ok(
            w.member(),
            command(
                "routine.create",
                json!({
                    "scope": scope(&own),
                    "name": "Nightly check",
                    "when": { "kind": "every", "interval": 900_000 },
                    "does": { "kind": "check", "name": "nightly" },
                }),
            ),
        ));
        let ask = raise(&mut w, &worker);
        assert_eq!(w.ask(&its_own).project.as_ref(), Some(&own), "{who}: its own ask is filed under its own project");

        let named: Vec<Named> = vec![
            ("rule.remove", RowKind::Rule, rule.to_string(), format!("rul_{GHOST}"), Box::new(|id| command("rule.remove", json!({ "rule": id })))),
            ("role.remove", RowKind::Role, role.to_string(), format!("rol_{GHOST}"), Box::new(|id| command("role.remove", json!({ "role": id })))),
            ("playbook.remove", RowKind::Playbook, playbook.to_string(), format!("pbk_{GHOST}"), Box::new(|id| command("playbook.remove", json!({ "playbook": id })))),
            ("routine.update", RowKind::Routine, routine.to_string(), format!("rtn_{GHOST}"), Box::new(|id| command("routine.update", json!({ "routine": id, "note": "Peek." })))),
            ("ask.withdraw, a worker's", RowKind::Ask, ask.to_string(), format!("ask_{GHOST}"), Box::new(|id| command("ask.withdraw", json!({ "ask": id, "note": "No longer needed." })))),
            ("ask.withdraw, its own", RowKind::Ask, its_own.to_string(), format!("ask_{GHOST}"), Box::new(|id| command("ask.withdraw", json!({ "ask": id, "note": "No longer needed." })))),
            (
                "ask.update, its own",
                RowKind::Ask,
                its_own.to_string(),
                format!("ask_{GHOST}"),
                Box::new(|id| command("ask.update", json!({ "ask": id, "reason": "The date moved.", "title": "Ship the notes on Monday?" }))),
            ),
        ];
        let snapshot = |w: &World| {
            (
                w.store.find::<Rule>(rule.as_str()).unwrap(),
                w.store.find::<Role>(role.as_str()).unwrap(),
                w.store.find::<Playbook>(playbook.as_str()).unwrap(),
                w.store.find::<Routine>(routine.as_str()).unwrap().map(|r| r.note),
                w.ask(&ask).state,
                (w.ask(&its_own).state, w.ask(&its_own).title),
            )
        };
        let before = snapshot(&w);
        for (what, kind, kept_id, gone_id, make) in &named {
            let kept = w.refused(World::agent(&straddler), make(kept_id));
            let gone = w.refused(World::agent(&straddler), make(gone_id));
            read_alike(*kind, &kept, kept_id, &gone, gone_id, &format!("{who}, {what}"));
        }
        assert_eq!(snapshot(&w), before, "{who}: each row is as it was");

        // Control: the project's own worker still withdraws its ask.
        w.ok(World::agent(&worker), command("ask.withdraw", json!({ "ask": ask, "note": "No longer needed." })));
    }
}

/// A row named by its id: the command, the row's kind, its id, a ghost id
/// of that kind, and the command naming an id.
type Named = (&'static str, RowKind, String, String, Box<dyn Fn(&str) -> Command>);

/// Positive control: a thread that does not straddle is unchanged. An open
/// project's Hive and a sealed project's Hive (wholly inside its
/// compartment) still act on their own project: each command of the sweep
/// is accepted (`outcome.create` still answers that an agent proposes an
/// outcome, as before), and none reads as no row.
#[test]
fn an_ordinary_project_thread_still_acts_on_its_own_project() {
    let mut w = World::new();
    let Walls { client_a, launch } = walls(&mut w);
    for (who, project) in [("open Hive", &launch), ("sealed Hive", &client_a)] {
        let hive = w.hive(project);
        let worker = w.thread(Some(project), "Proofs");
        for (what, make) in sweep() {
            match (what, w.send(World::agent(&hive), make(project))) {
                ("outcome.create", Err(refused)) => assert!(refused.to_string().contains("proposes an outcome"), "{who}, {what}: {refused:?}"),
                (_, Ok(applied)) => assert!(!matches!(applied.output, Output::Skipped { .. }), "{who}, {what}: {:?}", applied.output),
                (_, Err(refused)) => panic!("{who}, {what}: refused {refused:?}"),
            }
        }
        // A worker too reaches its own project's board, pages and notices.
        for (_, make) in sweep().into_iter().filter(|(what, _)| matches!(*what, "board.post" | "page.create" | "notice.post")) {
            w.ok(World::agent(&worker), make(project));
        }
        let renamed = w.store.find::<Project>(project.as_str()).unwrap().unwrap();
        assert_eq!(renamed.name, "Renamed", "{who}: its own project was renamed");
    }
}

/// Positive control: a straddler still acts on what is its own outside
/// projects. A sealed helper outside projects owing an item in none, that
/// the member then moves into an open project, straddles; the item it alone
/// owes stays outside projects, and it still ranks it and says it is stuck
/// on it, while its own project reads as missing.
#[test]
fn a_straddler_still_acts_on_its_own_rows_outside_projects() {
    let mut w = World::new();
    let Walls { client_a, launch } = walls(&mut w);
    let sealed_root = w.thread(Some(&client_a), "Clause review");
    let helper = helper_of(&mut w, &sealed_root, None, "Launch notes");
    let mut file = item_under(&ghost("out"), "Launch notes' own");
    file.outcome = None;
    file.thread = Some(helper.clone());
    let mine = w.file(w.member(), file).0;
    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: helper.clone(), project: Some(launch.clone()) }));
    assert_eq!(w.item(&mine).project, None, "its own item stays outside projects");

    for (what, cmd) in [
        ("ranks", command("item.rank", json!({ "item": mine, "rank": "000100" }))),
        ("says stuck on", command("item.stuck", json!({ "item": mine, "reason": "Waiting." }))),
    ] {
        let result = w.send(World::agent(&helper), cmd);
        assert!(result.is_ok(), "the straddler {what} its own item: {result:?}");
    }

    // Its own project is still kept from it.
    let no_project: ProjectId = ghost("prj");
    let kept = w.refused(World::agent(&helper), command("page.create", json!({ "project": launch, "title": "plan.md", "kind": "markdown", "blob": BLOB })));
    let gone = w.refused(World::agent(&helper), command("page.create", json!({ "project": no_project, "title": "plan.md", "kind": "markdown", "blob": BLOB })));
    read_alike(RowKind::Project, &kept, launch.as_str(), &gone, no_project.as_str(), "the moved helper names its new project");
}

// ------------------------------------------- beyond its own project (Step 4)

/// An open project besides the two of [`walls`].
fn office(w: &mut World) -> ProjectId {
    w.project("The office move")
}

/// A helper outside projects under a sealed project's helper of an open
/// project's root: its sides are the sealed project's and the open root's,
/// so it straddles with no project of its own.
fn projectless_straddler(w: &mut World, Walls { client_a, launch }: &Walls) -> ThreadId {
    let open_root = w.thread(Some(launch), "Print run, again");
    let sealed_helper = helper_of(w, &open_root, Some(client_a), "Client A, from the print run again");
    helper_of(w, &sealed_helper, None, "Errands for Client A")
}

/// Each command of the sweep naming `project` reads word for word as one
/// naming a missing project, and nothing is made.
fn sweep_reads_as_missing(w: &mut World, who: &str, straddler: &ThreadId, project: &ProjectId) {
    let no_project: ProjectId = ghost("prj");
    let before = rows(w);
    for (what, make) in sweep() {
        let kept = w.refused(World::agent(straddler), make(project));
        let gone = w.refused(World::agent(straddler), make(&no_project));
        read_alike(RowKind::Project, &kept, project.as_str(), &gone, no_project.as_str(), &format!("{who}, naming {project}, {what}"));
    }
    assert_eq!(rows(w), before, "{who}: nothing was made");
}

/// A straddler names no other project either, an open one included: a
/// sealed project's helper under an open root naming that root's project
/// (`board.post`, `page.create` and the rest of the sweep) reads word for
/// word as naming a missing one, and so does every other project, either
/// side of the wall. Before, an open project passed `project_seen` for it
/// (`!work.sealed()`): a sealed side's words into open work.
#[test]
fn a_straddler_names_no_other_project_either() {
    let mut w = World::new();
    let walls = walls(&mut w);
    let office = office(&mut w);
    w.hive(&walls.launch);
    w.hive(&walls.client_a);
    w.hive(&office);
    for (who, straddler, own) in straddlers(&mut w, &walls) {
        let others = [&walls.client_a, &walls.launch, &office].into_iter().filter(|p| **p != own).cloned().collect::<Vec<_>>();
        assert_eq!(others.len(), 2);
        for other in &others {
            sweep_reads_as_missing(&mut w, who, &straddler, other);
        }
    }
}

/// A straddler outside projects (a project-less helper whose sides are a
/// sealed project's and an open root's) names no project at all: each
/// reads word for word as a missing one.
#[test]
fn a_projectless_straddler_names_no_project() {
    let mut w = World::new();
    let walls = walls(&mut w);
    let office = office(&mut w);
    let straddler = projectless_straddler(&mut w, &walls);
    for project in [&walls.launch, &walls.client_a, &office] {
        sweep_reads_as_missing(&mut w, "a project-less straddler", &straddler, project);
    }
}

/// A routine's program is checked (`routine::precheck`) only after the
/// project it is scoped to is one the thread may name: a straddler's own
/// project and an open Hive's sealed one read word for word as a missing
/// one even with a schedule the precheck would refuse, never "a routine
/// runs at most once a minute". The project's own Hive still hears what is
/// wrong with its program.
#[test]
fn a_routine_scoped_to_an_unseen_project_is_refused_before_its_program_is_checked() {
    let mut w = World::new();
    let walls = walls(&mut w);
    let too_often = |p: &ProjectId| {
        command(
            "routine.create",
            json!({
                "scope": scope(p),
                "name": "Every second",
                "when": { "kind": "every", "interval": 1000 },
                "does": { "kind": "check", "name": "nightly" },
            }),
        )
    };
    let no_project: ProjectId = ghost("prj");
    let open_hive = w.hive(&walls.launch);
    let mut callers: Vec<(String, ThreadId, ProjectId)> =
        straddlers(&mut w, &walls).into_iter().map(|(who, straddler, own)| (format!("{who}, its own project"), straddler, own)).collect();
    callers.push(("an open Hive, a sealed project".into(), open_hive.clone(), walls.client_a.clone()));
    for (who, caller, project) in &callers {
        let kept = w.refused(World::agent(caller), too_often(project));
        let gone = w.refused(World::agent(caller), too_often(&no_project));
        read_alike(RowKind::Project, &kept, project.as_str(), &gone, no_project.as_str(), who);
    }
    assert!(w.store.all::<Routine>().unwrap().is_empty(), "no routine was made");
    assert!(w.store.all::<Ask>().unwrap().is_empty(), "nothing was asked");

    // Control: its own project's Hive is told what is wrong with the program.
    let refused = w.refused(World::agent(&open_hive), too_often(&walls.launch));
    assert!(matches!(&refused, Rejected::Invalid { .. }) && refused.to_string().contains("at most once a minute"), "{refused:?}");
}

fn on_notice(w: &mut World, scope: Scope, name: &str) -> RoutineId {
    let when = RoutineWhen::On { event: "notice.posted".into(), filter: None, debounce_ms: Some(1_000), coalesce: true };
    let create = RoutineCreate { id: None, scope, name: name.into(), note: String::new(), reads: None, when, does: RoutineDoes::turn("Look."), settings: RoutineSettings::default(), gate: None };
    made(&w.ok(w.member(), Command::RoutineCreate(create)))
}

/// The seq of the `notice.posted` a thread's notice made.
fn post(w: &mut World, by: &ThreadId, thread: Option<&ThreadId>) -> u64 {
    let posted = w.ok(World::agent(by), Command::NoticePost(NoticePost { deliverables: Vec::new(), links: Vec::new(), id: None, text: "Something happened.".into(), key: None, project: None, thread: thread.cloned(), supersedes: Vec::new() }));
    posted.events.iter().find(|e| e.kind == EventKind::NoticePosted).expect("notice.posted").seq
}

fn set_off(w: &mut World, routine: &RoutineId, seq: u64) -> Result<Applied, Rejected> {
    w.hub(Command::HubRoutineTriggerEvent(RoutineTriggerEvent {
        routine: routine.clone(),
        event: "notice.posted".into(),
        payload: None,
        cause: Some(seq),
        origin_is_routine: false,
        channel: None,
        labels: Vec::new(),
        state: None,
        actor_kind: None,
    }))
}

/// A straddler's notice, unowned or to itself, sets off no routine: not
/// its own open project's, not the workspace's, not its sealed root's
/// project's. Its work is no project's to see (`routine::whose_thread`),
/// so its words never reach a routine's turn across the wall. Before, its
/// poster was placed as its own project's (`row.project`), so an open
/// project's routine and the workspace's ran on it. An ordinary open
/// worker's notice still sets both off.
#[test]
fn a_straddlers_notice_sets_off_no_routine() {
    let mut w = World::new();
    let walls = walls(&mut w);
    let Walls { client_a, launch } = &walls;
    // The worker first: its project's Hive is then the member's first
    // discussion there, never the straddler the member starts in it.
    let worker = w.thread(Some(launch), "The announcement");
    let sealed_root = w.thread(Some(client_a), "Clause review");
    let straddler = helper_of(&mut w, &sealed_root, Some(launch), "Spring launch, from Client A");

    let unowned = post(&mut w, &straddler, None);
    let to_itself = post(&mut w, &straddler, Some(&straddler));
    let by_worker = post(&mut w, &worker, None);

    let in_launch = on_notice(&mut w, Scope::Project { project: launch.clone() }, "Launch");
    let everywhere = on_notice(&mut w, Scope::Workspace, "Everywhere");
    let in_client = on_notice(&mut w, Scope::Project { project: client_a.clone() }, "Client");
    for (what, seq) in [("unowned", unowned), ("to itself", to_itself)] {
        for (routine, name) in [(&in_launch, "its open project's"), (&everywhere, "the workspace's"), (&in_client, "its sealed root's project's")] {
            let refused = set_off(&mut w, routine, seq);
            assert!(matches!(&refused, Err(Rejected::Invalid { .. })), "a straddler's notice, {what}, set off {name} routine: {refused:?}");
        }
    }
    assert!(w.store.all::<Run>().unwrap().is_empty(), "no routine ran");

    // Control: an ordinary open worker's notice sets off its project's
    // routine and the workspace's.
    for routine in [&in_launch, &everywhere] {
        let ran = set_off(&mut w, routine, by_worker).expect("the worker's notice sets it off");
        assert!(matches!(ran.output, Output::Created { .. }), "{:?}", ran.output);
    }
}

/// A connection a straddler makes for a reach naming its own project (or
/// any other) reads word for word as one naming a missing project
/// (`routine::reach_seen`), and nothing is made.
#[test]
fn a_straddlers_connection_reaches_no_project() {
    let mut w = World::new();
    let walls = walls(&mut w);
    let make = |p: &ProjectId| {
        Command::ConnectionMake(ConnectionMake {
            id: None,
            name: "Proof inbox".into(),
            reader: "blob:reader-1".into(),
            reader_text: None,
            runs_on: RunsOn::Kind { kind: "any".into() },
            declares: Declares { reads: vec![Readable { what: "inbox".into(), options: Vec::new() }], ..Declares::default() },
            credential: None,
            kind: None,
            backend: ConnectionBackend::Reader,
            summary: None,
            use_when: None,
            reach: Some(Reach { projects: ProjectReach::Only { projects: vec![p.clone()] }, ..Reach::nowhere() }),
        })
    };
    let no_project: ProjectId = ghost("prj");
    for (who, straddler, own) in straddlers(&mut w, &walls) {
        for (whose, project) in [("its own", &own), ("its open project", &walls.launch)] {
            let kept = w.refused(World::agent(&straddler), make(project));
            let gone = w.refused(World::agent(&straddler), make(&no_project));
            read_alike(RowKind::Project, &kept, project.as_str(), &gone, no_project.as_str(), &format!("{who}, a reach naming {whose}"));
        }
    }
    assert!(w.store.all::<Connection>().unwrap().is_empty(), "no connection was made");
    assert!(w.store.all::<Ask>().unwrap().is_empty(), "nothing was asked");
}

/// A straddler starts no discussion in its own project or in an open one
/// (`run::discussion_create`): each reads word for word as a missing
/// project, and no thread is made.
#[test]
fn a_straddler_starts_no_discussion() {
    let mut w = World::new();
    let walls = walls(&mut w);
    let office = office(&mut w);
    w.hive(&walls.launch);
    w.hive(&walls.client_a);
    w.hive(&office);
    let discuss = |p: &ProjectId| {
        Command::DiscussionCreate(DiscussionCreate { project: p.clone(), title: "Plan".into(), first_message: "Shall we?".into(), from_thread: None, mentions: Vec::new() })
    };
    let no_project: ProjectId = ghost("prj");
    let mut callers = straddlers(&mut w, &walls);
    let projectless = projectless_straddler(&mut w, &walls);
    callers.push(("a project-less straddler", projectless, walls.launch.clone()));
    let threads = w.store.all::<Thread>().unwrap().len();
    for (who, straddler, own) in callers {
        for (whose, project) in [("its own", &own), ("an open one", &office), ("the open root's", &walls.launch)] {
            let kept = w.refused(World::agent(&straddler), discuss(project));
            let gone = w.refused(World::agent(&straddler), discuss(&no_project));
            read_alike(RowKind::Project, &kept, project.as_str(), &gone, no_project.as_str(), &format!("{who}, a discussion in {whose} project"));
        }
    }
    assert_eq!(w.store.all::<Thread>().unwrap().len(), threads, "no thread was made");
}

/// A thread a straddler starts names no role, outcome or ask of a project
/// (`run::create_thread`). A straddler with a project of its own starts
/// its thread there when it names none, so that project reads as missing
/// first, alike whatever role it names. A project-less straddler starts
/// one outside projects only under itself (`parent`, `#5942 R2`), and
/// there reaches the role, outcome and ask arms: an open or a sealed
/// project's role, an open project's outcome and an open worker's ask each
/// read word for word as one that is not there. No thread is made.
#[test]
fn a_straddlers_new_thread_names_no_role_outcome_or_ask_of_a_project() {
    let mut w = World::new();
    let walls = walls(&mut w);
    let worker = w.thread(Some(&walls.launch), "Proofs");
    let launch_outcome = w.outcome(&walls.launch, "Ship it");
    let worker_ask = raise(&mut w, &worker);
    fn starts(set: &dyn Fn(&mut ThreadCreate)) -> Command {
        let mut create = new_thread(None, "A helper");
        set(&mut create);
        Command::ThreadCreate(create)
    }
    /// A helper under `parent` (the caller itself), outside projects.
    fn under(parent: &ThreadId, set: &dyn Fn(&mut ThreadCreate)) -> Command {
        let parent = parent.clone();
        starts(&move |c: &mut ThreadCreate| {
            c.parent = Some(ThreadParent { thread: parent.clone(), parent_as: ParentAs::Helper });
            set(c);
        })
    }
    let with_role = |id: &str| starts(&|c: &mut ThreadCreate| c.role = Some(id.parse().unwrap()));
    let ghost_role = format!("rol_{GHOST}");
    let threads = w.store.all::<Thread>().unwrap().len();

    // With a project of its own: that project is what reads as missing,
    // word for word alike for its own project's role and a ghost one.
    for (who, straddler, own) in straddlers(&mut w, &walls) {
        let role: RoleId = made(&w.ok(w.member(), command("role.create", json!({ "scope": scope(&own), "name": "Proofreader", "text": "Reads proofs." }))));
        let threads = w.store.all::<Thread>().unwrap().len();
        let kept = w.refused(World::agent(&straddler), with_role(role.as_str()));
        let gone = w.refused(World::agent(&straddler), with_role(&ghost_role));
        assert!(matches!(&kept, Rejected::NotFound { row } if row.kind == RowKind::Project && row.id == own.as_str()), "{who}: {kept:?}");
        assert_eq!(format!("{kept} | {kept:?}"), format!("{gone} | {gone:?}"), "{who}: its own project's role and a ghost one read apart");
        assert_eq!(w.store.all::<Thread>().unwrap().len(), threads, "{who}: no thread was made");
    }

    let projectless = projectless_straddler(&mut w, &walls);
    let me = projectless.clone();
    let with_role = move |id: &str| under(&me, &|c: &mut ThreadCreate| c.role = Some(id.parse().unwrap()));
    let me = projectless.clone();
    let with_outcome = move |id: &str| under(&me, &|c: &mut ThreadCreate| c.outcomes = vec![id.parse().unwrap()]);
    let me = projectless.clone();
    let with_ask = move |id: &str| under(&me, &|c: &mut ThreadCreate| c.ask = Some(id.parse().unwrap()));
    let launch_role: RoleId = made(&w.ok(w.member(), command("role.create", json!({ "scope": scope(&walls.launch), "name": "Printer", "text": "Prints." }))));
    let client_role: RoleId = made(&w.ok(w.member(), command("role.create", json!({ "scope": scope(&walls.client_a), "name": "Counsel", "text": "Reads clauses." }))));
    let cases: Vec<Named> = vec![
        ("an open project's role", RowKind::Role, launch_role.to_string(), ghost_role.clone(), Box::new(with_role.clone())),
        ("a sealed project's role", RowKind::Role, client_role.to_string(), ghost_role.clone(), Box::new(with_role)),
        (
            "an open project's outcome",
            RowKind::Outcome,
            launch_outcome.to_string(),
            format!("out_{GHOST}"),
            Box::new(with_outcome),
        ),
        (
            "an open worker's ask",
            RowKind::Ask,
            worker_ask.to_string(),
            format!("ask_{GHOST}"),
            Box::new(with_ask),
        ),
    ];
    let threads_now = w.store.all::<Thread>().unwrap().len();
    for (what, kind, kept_id, gone_id, make) in &cases {
        let kept = w.refused(World::agent(&projectless), make(kept_id));
        let gone = w.refused(World::agent(&projectless), make(gone_id));
        read_alike(*kind, &kept, kept_id, &gone, gone_id, &format!("a project-less straddler, {what}"));
    }
    assert_eq!(w.store.all::<Thread>().unwrap().len(), threads_now, "no thread was made");
    assert!(threads_now > threads, "the straddlers and their roots were made");

    // An unparented one outside projects would be open work started from a
    // sealed side (`#5942 R2`): refused, and nothing is made.
    let unparented = w.refused(World::agent(&projectless), starts(&|_| {}));
    assert!(matches!(unparented, Rejected::NotAllowed { .. }), "{unparented:?}");
    assert_eq!(w.store.all::<Thread>().unwrap().len(), threads_now, "no unparented thread was made");
    // Control: the project-less straddler still starts a helper outside
    // projects under itself, naming none of them.
    w.ok(World::agent(&projectless), under(&projectless, &|_| {}));
}

/// A role's change a straddler proposes names no outcome of its own
/// project: it sees no role at all to change (a workspace role is open
/// work's alone, `#7648` L4), so the change reads as one of no role,
/// word for word whether the outcome is its own project's or a ghost, and
/// nothing is asked.
#[test]
fn a_straddlers_role_change_names_no_outcome_of_its_own_project() {
    let mut w = World::new();
    let walls = walls(&mut w);
    let judge = w.role("Judge", |_| {});
    for (who, straddler, own) in straddlers(&mut w, &walls) {
        let outcome = w.outcome(&own, "Ship it");
        let update = |o: &str| Command::RoleUpdate(serde_json::from_value(json!({ "role": judge, "picks_up": { "outcomes": [o] } })).expect("a role's change"));
        let gone_id = format!("out_{GHOST}");
        let kept = w.refused(World::agent(&straddler), update(outcome.as_str()));
        let gone = w.refused(World::agent(&straddler), update(&gone_id));
        // A workspace role is open work's alone (`#7648` L4): a straddler
        // is told of none, so the role reads as not there before any
        // outcome it names is read, its own project's and a ghost alike.
        read_alike(RowKind::Role, &kept, judge.as_str(), &gone, judge.as_str(), &format!("{who}, its own project's outcome"));
    }
    assert!(w.store.all::<Ask>().unwrap().is_empty(), "nothing was asked");
}
