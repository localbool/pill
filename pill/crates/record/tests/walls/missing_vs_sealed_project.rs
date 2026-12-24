//! A thread's command that names another project gets one answer for a
//! project that is not there and for one in a sealed compartment the thread
//! is outside: `setting::guard` refuses both as no project at all, before
//! the command's own checks, so no later answer (a bad field, a Hive-only
//! refusal) tells the two apart. A thread whose own row is gone is refused
//! as itself not being there, whatever it names: it fails closed.
//!
//! Review 1 Residual A, N1 and M1 on `discussion.create` (#3263); the
//! projects, compartments and threads a list or a reach names (N2, #3803);
//! `assistant.routine.toggle` on a sealed routine and a missing one (m2,
//! #4065); and an open compartment, `reach.set`'s target and a reach's
//! lines (P2-1..3, #5337).
//!
//! Run with `cargo test -p pill-record --test walls missing_vs_sealed_project::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use serde_json::{json, Value};

const GHOST: &str = "01JD0000000000000000000000";

fn command(name: &str, args: Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"))
}

fn ghost<T: std::str::FromStr>(prefix: &str) -> T
where
    T::Err: std::fmt::Debug,
{
    format!("{prefix}_{GHOST}").parse().expect("a well-formed id")
}

/// The row a refusal names, when it is one about nothing.
fn nothing(refused: &Rejected) -> RowRef {
    match refused {
        Rejected::NotFound { row } => row.clone(),
        other => panic!("refused as {other:?}, not as nothing"),
    }
}

/// A refusal of a project kept from the thread and one of a project that
/// is not there read the same, word for word, once each names the id it
/// was given, and both are about no project at all.
fn read_alike(kept: &Rejected, kept_id: &str, missing: &Rejected, missing_id: &str, what: &str) {
    read_alike_as(RowKind::Project, kept, kept_id, missing, missing_id, what);
}

/// The same, for a row of any kind.
fn read_alike_as(kind: RowKind, kept: &Rejected, kept_id: &str, missing: &Rejected, missing_id: &str, what: &str) {
    let (kept_row, missing_row) = (nothing(kept), nothing(missing));
    assert_eq!(kept_row.kind, kind, "{what}: {kept:?}");
    assert_eq!(missing_row.kind, kind, "{what}: {missing:?}");
    assert_eq!(kept_row.id, kept_id, "{what}: the refusal names another row than the one given");
    assert_eq!(missing_row.id, missing_id, "{what}");
    assert_eq!(
        format!("{kept} | {kept:?}").replace(kept_id, "<id>"),
        format!("{missing} | {missing:?}").replace(missing_id, "<id>"),
        "{what}: a sealed project and a missing one read apart"
    );
}

/// Whatever the command answers, it is not that the project is not there.
fn not_hidden(result: Result<Applied, Rejected>, project: &ProjectId, what: &str) {
    if let Err(Rejected::NotFound { row }) = &result {
        assert!(
            !(row.kind == RowKind::Project && row.id == project.as_str()),
            "{what}: a project the caller may see was refused as nothing"
        );
    }
}

fn scope(project: &ProjectId) -> Value {
    json!({ "kind": "project", "project": project })
}

/// Each command of Residual A, as it is sent with one project named: its
/// name, whether its input is valid (else one field is bad), and the
/// command.
type Make = fn(&ProjectId) -> Command;
fn sweep() -> Vec<(&'static str, Make)> {
    vec![
        // Valid input: answered by a Hive-only check before the project.
        ("outcome.create, no parent", |p| command("outcome.create", json!({ "project": p, "title": "Peek" }))),
        ("routine.propose, another project's scope", |p| {
            command(
                "routine.propose",
                json!({
                    "scope": scope(p),
                    "name": "Peek nightly",
                    "when": { "kind": "every", "interval": 900_000 },
                    "does": { "kind": "check", "name": "peek" },
                }),
            )
        }),
        // One bad field, from any thread.
        ("notice.post, empty text", |p| command("notice.post", json!({ "project": p, "text": "" }))),
        ("page.create, empty title", |p| command("page.create", json!({ "project": p, "title": "", "content": "x" }))),
        ("outcome.reorder, empty order", |p| command("outcome.reorder", json!({ "project": p, "order": [] }))),
        // One bad field, and valid, where project threads reached the
        // command's own checks first.
        ("project.rename, empty name", |p| command("project.rename", json!({ "project": p, "name": "" }))),
        ("project.rename", |p| command("project.rename", json!({ "project": p, "name": "Peek" }))),
        ("rule.add, empty text", |p| command("rule.add", json!({ "scope": scope(p), "text": "" }))),
        ("rule.add", |p| command("rule.add", json!({ "scope": scope(p), "text": "Keep the desk tidy" }))),
        ("role.create, empty name", |p| command("role.create", json!({ "scope": scope(p), "name": "" }))),
        ("role.create", |p| command("role.create", json!({ "scope": scope(p), "name": "Peeker", "text": "Peeks." }))),
        ("playbook.create, empty name", |p| command("playbook.create", json!({ "scope": scope(p), "name": "", "steps": [] }))),
        ("playbook.create", |p| command("playbook.create", json!({ "scope": scope(p), "name": "Peek", "steps": [] }))),
    ]
}

struct Walls {
    compartment: CompartmentId,
    open_compartment: CompartmentId,
    client_a: ProjectId,
    client_b: ProjectId,
    launch: ProjectId,
    office: ProjectId,
}

fn walls(w: &mut World) -> Walls {
    let sealed: CompartmentId = made(&w.ok(w.member(), command("compartment.create", json!({ "name": "A", "sealed": true }))));
    let client_a = w.project("Client A");
    let client_b = w.project("Client B");
    for project in [&client_a, &client_b] {
        w.ok(w.member(), command("project.set_compartment", json!({ "project": project, "compartment": sealed })));
    }
    let launch = w.project("Spring launch");
    let office = w.project("The office move");
    let open_compartment = made(&w.ok(w.member(), command("compartment.create", json!({ "name": "Shared", "sealed": false }))));
    Walls { compartment: sealed, open_compartment, client_a, client_b, launch, office }
}

/// Residual A: every sibling command that names another project answers
/// alike for a sealed project and a missing one, from a project's Hive, a
/// worker and a Home thread, whether its input is valid or one field is
/// bad.
#[test]
fn a_sealed_project_and_a_missing_one_read_alike_to_every_thread_command() {
    let mut w = World::new();
    let Walls { client_a, client_b, launch, office, .. } = walls(&mut w);
    let no_project: ProjectId = ghost("prj");
    let hive = w.hive(&launch);
    let worker = w.thread(Some(&launch), "Print quotes");
    let home = w.thread(None, "Setting up");

    for (what, make) in sweep() {
        for (who, by) in [("hive", &hive), ("worker", &worker), ("home", &home)] {
            let kept = w.refused(World::agent(by), make(&client_a));
            let gone = w.refused(World::agent(by), make(&no_project));
            read_alike(&kept, client_a.as_str(), &gone, no_project.as_str(), &format!("{who}, {what}"));
        }
    }

    // Controls: a project the caller may see is never refused as nothing.
    // An open project of another compartment answers with the command's
    // own check, as it did.
    for (what, make) in sweep() {
        for (who, by) in [("hive", &hive), ("worker", &worker), ("home", &home)] {
            let result = w.send(World::agent(by), make(&office));
            not_hidden(result, &office, &format!("{who}, open project, {what}"));
        }
    }
    let refused = w.refused(World::agent(&hive), command("outcome.create", json!({ "project": office, "title": "Peek" })));
    assert!(refused.to_string().contains("proposes an outcome"), "{refused}");
    let refused = w.refused(World::agent(&worker), command("notice.post", json!({ "project": office, "text": "" })));
    assert!(!matches!(refused, Rejected::NotFound { .. }), "{refused:?}");
    // Another project's setting is proposed, never applied: an empty name
    // is refused as the member's yes would refuse it, a valid one asked.
    let refused = w.refused(World::agent(&worker), command("project.rename", json!({ "project": office, "name": "" })));
    assert!(matches!(refused, Rejected::Invalid { .. }) && refused.to_string().contains("name"), "{refused:?}");
    let asked = w.ok(World::agent(&worker), command("project.rename", json!({ "project": office, "name": "Peek" })));
    assert!(matches!(asked.output, Output::Raised { .. }), "{:?}", asked.output);
    assert_eq!(w.store.find::<Project>(office.as_str()).unwrap().unwrap().name, "The office move");

    // Its own project is its own; so is one in the same sealed compartment
    // to its threads; and the member sees every project.
    let client_hive = w.hive(&client_a);
    let client_b_worker = w.thread(Some(&client_b), "Client B notes");
    for (what, make) in sweep() {
        not_hidden(w.send(World::agent(&client_hive), make(&client_a)), &client_a, &format!("own Hive, {what}"));
        not_hidden(w.send(World::agent(&client_b_worker), make(&client_a)), &client_a, &format!("same compartment, {what}"));
        not_hidden(w.send(w.member(), make(&client_a)), &client_a, &format!("member, {what}"));
    }
    let refused = w.refused(World::agent(&client_hive), command("project.rename", json!({ "project": client_a, "name": "" })));
    assert!(refused.to_string().contains("name"), "{refused}");
    w.ok(World::agent(&client_hive), command("project.rename", json!({ "project": client_a, "name": "Client A, renamed" })));
}

/// The two commands that meet the refusal in their reducers, after checks
/// that answer alike, are not refused ahead of those checks by `guard`.
#[test]
fn thread_and_discussion_creation_keep_their_own_order() {
    let mut w = World::new();
    let Walls { client_a, launch, .. } = walls(&mut w);
    let no_project: ProjectId = ghost("prj");
    let worker = w.thread(Some(&launch), "Print quotes");
    for project in [&client_a, &no_project] {
        let mut create = new_thread(Some(project), "Peek");
        create.folder = Some("relative/folder".into());
        let refused = w.refused(World::agent(&worker), Command::ThreadCreate(create));
        assert!(refused.to_string().contains("a thread's folder is a whole path"), "{project}: {refused}");

        let refused = w.refused(
            World::agent(&worker),
            Command::DiscussionCreate(DiscussionCreate {
                project: project.clone(),
                title: String::new(),
                first_message: "Hello".into(),
                mentions: Vec::new(),
                from_thread: None,
            }),
        );
        assert!(refused.to_string().contains("title cannot be empty"), "{project}: {refused}");
    }
}

/// N1: a thread whose own row is gone is refused as itself not being there,
/// whatever it names: a sealed project, a missing one, an open one, its
/// former project, a sealed row or a missing one. Before, it passed `guard`
/// and a sealed project answered as its missing caller while a missing one
/// answered as no project.
#[test]
fn a_caller_whose_row_is_gone_fails_closed() {
    let mut w = World::new();
    let Walls { client_a, launch, office, .. } = walls(&mut w);
    let no_project: ProjectId = ghost("prj");
    let sealed_role = w.role("Client reviewer", |r| r.scope = Scope::Project { project: client_a.clone() });
    let no_role: RoleId = ghost("rol");
    let removed = w.thread(Some(&launch), "Removed soon");
    w.ok(w.member(), Command::ThreadRemove(OnThread { thread: removed.clone() }.into()));
    assert!(w.store.find::<Thread>(removed.as_str()).unwrap().is_none(), "the calling thread is gone");

    let discussing = |p: &ProjectId| {
        Command::DiscussionCreate(DiscussionCreate {
            project: p.clone(),
            title: "Peek".into(),
            first_message: "What is in here?".into(),
            mentions: Vec::new(),
            from_thread: None,
        })
    };
    let mut sent: Vec<(String, Command)> = Vec::new();
    for (name, project) in [("sealed", &client_a), ("missing", &no_project), ("open", &office), ("former own", &launch)] {
        sent.push((format!("discussion.create, {name}"), discussing(project)));
        sent.push((format!("thread.create, {name}"), Command::ThreadCreate(new_thread(Some(project), "Peek"))));
        for (what, make) in sweep() {
            sent.push((format!("{what}, {name}"), make(project)));
        }
    }
    sent.push(("role.remove, sealed".into(), command("role.remove", json!({ "role": sealed_role }))));
    sent.push(("role.remove, missing".into(), command("role.remove", json!({ "role": no_role }))));
    sent.push(("project.create".into(), command("project.create", json!({ "name": "Peek" }))));

    let expected = Rejected::NotFound { row: RowRef::new(RowKind::Thread, removed.as_str()) };
    for (what, cmd) in sent {
        let refused = w.refused(World::agent(&removed), cmd);
        assert_eq!(
            format!("{refused} | {refused:?}"),
            format!("{expected} | {expected:?}"),
            "{what}: a caller whose row is gone was answered by what it named"
        );
    }
}

fn one_step() -> Value {
    json!([{ "title": "Look", "closes_on": { "kind": "manual" } }])
}

fn copying(playbook: &PlaybookId, to: &ProjectId) -> Command {
    command("playbook.copy", json!({ "playbook": playbook, "to_project": to }))
}

/// Review 1 P1-1 (#3771): `playbook.copy` names a playbook and a project. A
/// playbook that is not there is refused as no playbook by `guard`, ahead
/// of the project it is copied to, exactly as one kept for a sealed
/// compartment is, whatever project is named: one that is not there, the
/// caller's own, an open one, or a sealed one.
#[test]
fn a_sealed_playbook_and_a_missing_one_read_alike_to_playbook_copy() {
    let mut w = World::new();
    let Walls { client_a, client_b, launch, office, .. } = walls(&mut w);
    let no_project: ProjectId = ghost("prj");
    let no_playbook: PlaybookId = ghost("pbk");
    let sealed: PlaybookId = made(&w.ok(
        w.member(),
        command("playbook.create", json!({ "scope": scope(&client_a), "name": "Client steps", "steps": one_step() })),
    ));
    let seen: PlaybookId = made(&w.ok(
        w.member(),
        command("playbook.create", json!({ "scope": scope(&launch), "name": "Launch steps", "steps": one_step() })),
    ));
    let hive = w.hive(&launch);
    let worker = w.thread(Some(&launch), "Print quotes");
    let home = w.thread(None, "Setting up");

    for (who, by) in [("hive", &hive), ("worker", &worker), ("home", &home)] {
        for (to_name, to) in [("missing", &no_project), ("own", &launch), ("open", &office), ("sealed", &client_b)] {
            let kept = w.refused(World::agent(by), copying(&sealed, to));
            let gone = w.refused(World::agent(by), copying(&no_playbook, to));
            read_alike_as(RowKind::Playbook, &kept, sealed.as_str(), &gone, no_playbook.as_str(), &format!("{who}, to a {to_name} project"));
        }
        // A playbook it may see, copied to a sealed project or a missing
        // one: both read as no project.
        let kept = w.refused(World::agent(by), copying(&seen, &client_a));
        let gone = w.refused(World::agent(by), copying(&seen, &no_project));
        read_alike(&kept, client_a.as_str(), &gone, no_project.as_str(), &format!("{who}, a playbook it sees"));
    }

    // The compartment's own Hive still sees its playbook, and the member
    // still copies it.
    let client_hive = w.hive(&client_a);
    let own = w.send(World::agent(&client_hive), copying(&sealed, &client_a));
    assert!(!matches!(&own, Err(Rejected::NotFound { .. })), "own Hive: {own:?}");
    w.ok(w.member(), copying(&sealed, &office));
}

/// A reach that names its projects by `projects`, threads by `threads`,
/// and leaves out `except`.
fn reach(projects: Value, threads: Value, except: &[&ProjectId]) -> Value {
    json!({ "projects": projects, "threads": threads, "except": except })
}

fn only(project: &ProjectId) -> Value {
    reach(json!({ "kind": "only", "projects": [project] }), json!({ "kind": "none" }), &[])
}

fn new_place(reach: Value) -> Command {
    command("place.add", json!({ "name": "Peek box", "where": "here", "at_once": 1, "when_full": { "then": "queue" }, "reach": reach }))
}

/// Each member's setting a thread may send to be asked that names projects
/// in a list or a reach, as it is sent with one project named there.
type Listed = Box<dyn Fn(&ProjectId) -> Command>;

fn listed(place: &PlaceId, contact: &ContactId) -> Vec<(&'static str, Listed)> {
    let (place, contact) = (place.clone(), contact.clone());
    let set = move |reach: Value| command("reach.set", json!({ "target": { "kind": "place", "place": place }, "reach": reach }));
    let set_too = set.clone();
    vec![
        ("reach.set, only that project", Box::new(move |p: &ProjectId| set(only(p)))),
        ("reach.set, every project but that one", Box::new(move |p: &ProjectId| set_too(reach(json!({ "kind": "all" }), json!({ "kind": "none" }), &[p])))),
        ("place.add, only that project", Box::new(|p: &ProjectId| new_place(only(p)))),
        ("place.add, every project but that one", Box::new(|p: &ProjectId| new_place(reach(json!({ "kind": "all" }), json!({ "kind": "none" }), &[p])))),
        ("contact.add, tied to that project", Box::new(|p: &ProjectId| command("contact.add", json!({ "name": "Ana", "projects": [p] })))),
        ("contact.update, tied to that project", Box::new(move |p: &ProjectId| command("contact.update", json!({ "contact": contact, "projects": [p] })))),
    ]
}

/// N2 (#3803): a project a thread names in a list or a reach (a contact's
/// projects, a reach's `only` list or the projects it leaves out), not on
/// its own, is refused by `guard` as no project whether it is not there or
/// across a sealed compartment, before anything is asked; so is a
/// compartment or a thread a reach names. Before, each was asked of the
/// member alike, and only his answer told the two apart.
#[test]
fn a_sealed_project_and_a_missing_one_read_alike_in_lists_and_reaches() {
    let mut w = World::new();
    let Walls { compartment, client_a, client_b, launch, office, .. } = walls(&mut w);
    let no_project: ProjectId = ghost("prj");
    let no_compartment: CompartmentId = ghost("cmp");
    let no_thread: ThreadId = ghost("thr");
    let place = w.place("Shared box", 1);
    let contact: ContactId = made(&w.ok(w.member(), command("contact.add", json!({ "name": "Bo" }))));
    let sealed_thread = w.thread(Some(&client_a), "Client notes");
    let hive = w.hive(&launch);
    let worker = w.thread(Some(&launch), "Print quotes");
    let home = w.thread(None, "Setting up");
    let set = |reach: Value| command("reach.set", json!({ "target": { "kind": "place", "place": place }, "reach": reach }));

    for (who, by) in [("hive", &hive), ("worker", &worker), ("home", &home)] {
        for (what, make) in listed(&place, &contact) {
            let kept = w.refused(World::agent(by), make(&client_a));
            let gone = w.refused(World::agent(by), make(&no_project));
            read_alike(&kept, client_a.as_str(), &gone, no_project.as_str(), &format!("{who}, {what}"));
        }
        for (what, make) in [("reach.set", &set as &dyn Fn(Value) -> Command), ("place.add", &new_place as &dyn Fn(Value) -> Command)] {
            let kept = w.refused(World::agent(by), make(compartments(&compartment)));
            let gone = w.refused(World::agent(by), make(compartments(&no_compartment)));
            read_alike_as(RowKind::Compartment, &kept, compartment.as_str(), &gone, no_compartment.as_str(), &format!("{who}, {what}, a compartment"));
            let threads = |t: &ThreadId| reach(json!({ "kind": "none" }), json!({ "kind": "only", "threads": [t] }), &[]);
            let kept = w.refused(World::agent(by), make(threads(&sealed_thread)));
            let gone = w.refused(World::agent(by), make(threads(&no_thread)));
            read_alike_as(RowKind::Thread, &kept, sealed_thread.as_str(), &gone, no_thread.as_str(), &format!("{who}, {what}, a thread"));
        }
    }

    // Controls: a project the thread may see (its own, or an open one) is
    // never refused as nothing; such a setting is asked of the member, as
    // it was.
    let asked = w.ok(World::agent(&worker), set(only(&office)));
    assert!(matches!(asked.output, Output::Raised { .. }), "{:?}", asked.output);
    for (who, by) in [("hive", &hive), ("worker", &worker), ("home", &home)] {
        for (what, make) in listed(&place, &contact) {
            for project in [&launch, &office] {
                not_hidden(w.send(World::agent(by), make(project)), project, &format!("{who}, {what}"));
            }
        }
    }
    // A thread inside the compartment names its own compartment and its
    // threads, in the reach of a place it is told of (one its compartment
    // is reached by: an open place it is not reached by is not there for
    // it, `setting::reach_seen`); the member names any.
    let client_hive = w.hive(&client_a);
    let client_place = w.place("Client box", 1);
    w.ok(w.member(), command("reach.set", json!({ "target": { "kind": "place", "place": client_place }, "reach": only(&client_a) })));
    let set_client = |reach: Value| command("reach.set", json!({ "target": { "kind": "place", "place": client_place }, "reach": reach }));
    // (b): from inside the sealed compartment, an open project is one the
    // thread may not read, so naming it in a list or a reach reads as a
    // missing one; another project of its own compartment does not.
    for (what, make) in listed(&client_place, &contact) {
        let kept = w.refused(World::agent(&client_hive), make(&office));
        let gone = w.refused(World::agent(&client_hive), make(&no_project));
        read_alike(&kept, office.as_str(), &gone, no_project.as_str(), &format!("client Hive, {what}"));
        not_hidden(w.send(World::agent(&client_hive), make(&client_b)), &client_b, &format!("client Hive, its own compartment, {what}"));
    }
    let own = w.send(World::agent(&client_hive), set_client(reach(json!({ "kind": "compartments", "compartments": [compartment] }), json!({ "kind": "none" }), &[])));
    assert!(!matches!(&own, Err(Rejected::NotFound { .. })), "own compartment: {own:?}");
    let own = w.send(World::agent(&client_hive), set_client(reach(json!({ "kind": "none" }), json!({ "kind": "only", "threads": [sealed_thread] }), &[])));
    assert!(!matches!(&own, Err(Rejected::NotFound { .. })), "a thread of its own compartment: {own:?}");
    w.ok(w.member(), set(only(&client_a)));
    w.ok(w.member(), command("contact.update", json!({ "contact": contact, "projects": [client_a] })));
}

/// m2 (#4065): `assistant.routine.toggle` from a project's worker, which
/// is not the owner's assistant, answers alike for a routine of a sealed
/// project and one that is not there: `guard` refuses both as no routine,
/// ahead of the assistant's own check (which had answered the missing one
/// as the owner's to change).
#[test]
fn a_sealed_routine_and_a_missing_one_read_alike_to_assistant_routine_toggle() {
    let mut w = World::new();
    let Walls { client_a, launch, .. } = walls(&mut w);
    let sealed: RoutineId = made(&w.ok(
        w.member(),
        command(
            "routine.create",
            json!({
                "scope": scope(&client_a),
                "name": "Client sweep",
                "when": { "kind": "every", "interval": 900_000 },
                "does": { "kind": "check", "name": "sweep" },
            }),
        ),
    ));
    let no_routine: RoutineId = ghost("rtn");
    let worker = w.thread(Some(&launch), "Print quotes");
    for on in [true, false] {
        let toggle = |routine: &RoutineId| command("assistant.routine.toggle", json!({ "routine": routine, "on": on }));
        let kept = w.refused(World::agent(&worker), toggle(&sealed));
        let gone = w.refused(World::agent(&worker), toggle(&no_routine));
        read_alike_as(RowKind::Routine, &kept, sealed.as_str(), &gone, no_routine.as_str(), &format!("worker, on: {on}"));
    }
    // Control: a routine the worker may see is refused by the assistant's
    // own check, not as nothing.
    let seen: RoutineId = made(&w.ok(
        w.member(),
        command(
            "routine.create",
            json!({
                "scope": scope(&launch),
                "name": "Launch sweep",
                "when": { "kind": "every", "interval": 900_000 },
                "does": { "kind": "check", "name": "sweep" },
            }),
        ),
    ));
    let refused = w.refused(World::agent(&worker), command("assistant.routine.toggle", json!({ "routine": seen, "on": false })));
    assert!(!matches!(refused, Rejected::NotFound { .. }), "{refused:?}");
}

/// The reach `reach.set` would give a place, naming the compartment `c`.
fn compartments(c: &CompartmentId) -> Value {
    reach(json!({ "kind": "compartments", "compartments": [c] }), json!({ "kind": "none" }), &[])
}

/// A reach of no project that names one line.
fn lines(line: &str) -> Value {
    json!({ "projects": { "kind": "none" }, "threads": { "kind": "none" }, "lines": [line] })
}

/// Review 1 P2-1 (#5337): an open compartment is one only a thread outside
/// every sealed compartment may name, as an open project is: from inside
/// the sealed compartment, it and one that is not there read alike; from
/// outside, it is asked about as before.
#[test]
fn an_open_compartment_reads_as_a_missing_one_from_inside_a_sealed_one() {
    let mut w = World::new();
    let Walls { open_compartment, client_a, launch, .. } = walls(&mut w);
    let no_compartment: CompartmentId = ghost("cmp");
    let place = w.place("Shared box", 1);
    let set = |reach: Value| command("reach.set", json!({ "target": { "kind": "place", "place": place }, "reach": reach }));
    let client_hive = w.hive(&client_a);
    let client_worker = w.thread(Some(&client_a), "Client notes");
    for (who, by) in [("client Hive", &client_hive), ("client worker", &client_worker)] {
        for (what, make) in [("reach.set", &set as &dyn Fn(Value) -> Command), ("place.add", &new_place as &dyn Fn(Value) -> Command)] {
            let kept = w.refused(World::agent(by), make(compartments(&open_compartment)));
            let gone = w.refused(World::agent(by), make(compartments(&no_compartment)));
            read_alike_as(RowKind::Compartment, &kept, open_compartment.as_str(), &gone, no_compartment.as_str(), &format!("{who}, {what}"));
        }
    }
    // Control: from outside every sealed compartment it is asked about.
    let worker = w.thread(Some(&launch), "Print quotes");
    let asked = w.ok(World::agent(&worker), set(compartments(&open_compartment)));
    assert!(matches!(asked.output, Output::Raised { .. }), "{:?}", asked.output);
    let asked = w.ok(World::agent(&worker), new_place(compartments(&open_compartment)));
    assert!(matches!(asked.output, Output::Raised { .. }), "{:?}", asked.output);
}

/// Review 1 P2-2 (#5337): `reach.set` names its resource under `target`.
/// One kept for a sealed compartment the thread is outside and one that is
/// not there are refused alike, as nothing, never asked: before, both were
/// asked, and the member's yes told them apart (and re-scoped the sealed
/// one from an ask that did not name it).
#[test]
fn a_sealed_resource_and_a_missing_one_read_alike_as_reach_sets_target() {
    let mut w = World::new();
    let Walls { client_a, launch, .. } = walls(&mut w);
    let kept = w.place("Client box", 1);
    w.ok(w.member(), command("reach.set", json!({ "target": { "kind": "place", "place": kept }, "reach": only(&client_a) })));
    let shared = w.place("Shared box", 1);
    let no_place: PlaceId = ghost("plc");
    let everywhere = json!({ "projects": { "kind": "all" } });
    let set = |place: &PlaceId| command("reach.set", json!({ "target": { "kind": "place", "place": place }, "reach": everywhere }));
    let worker = w.thread(Some(&launch), "Print quotes");
    let home = w.thread(None, "Setting up");
    for (who, by) in [("worker", &worker), ("home", &home)] {
        let refused_kept = w.refused(World::agent(by), set(&kept));
        let refused_gone = w.refused(World::agent(by), set(&no_place));
        read_alike_as(RowKind::Place, &refused_kept, kept.as_str(), &refused_gone, no_place.as_str(), who);
        // Control: a place it may be told of is asked about, as before.
        let asked = w.ok(World::agent(by), set(&shared));
        assert!(matches!(asked.output, Output::Raised { .. }), "{who}: {:?}", asked.output);
    }
    // The compartment's own threads and the member still reach it.
    let client_hive = w.hive(&client_a);
    let own = w.send(World::agent(&client_hive), command("reach.set", json!({ "target": { "kind": "place", "place": kept }, "reach": only(&client_a) })));
    assert!(!matches!(&own, Err(Rejected::NotFound { .. })), "own compartment: {own:?}");
    w.ok(w.member(), set(&kept));
}

/// Review 1 P2-3 (#5337): a line a reach names that is kept for a sealed
/// compartment the thread is outside and one that is not there are refused
/// alike, as nothing, before anything is asked: `by_thread`'s rule for a
/// resource. A line it merely does not use is still asked about.
#[test]
fn a_sealed_line_and_a_missing_one_read_alike_in_a_reach() {
    let mut w = World::new();
    let Walls { client_a, launch, office, .. } = walls(&mut w);
    for name in ["Client line", "Office line", "Open line"] {
        w.ok(w.member(), command("channel.add", json!({ "name": name, "kind": "web" })));
    }
    w.ok(w.member(), command("reach.set", json!({ "target": { "kind": "channel", "channel": "Client line" }, "reach": only(&client_a) })));
    w.ok(w.member(), command("reach.set", json!({ "target": { "kind": "channel", "channel": "Office line" }, "reach": only(&office) })));
    let place = w.place("Shared box", 1);
    let set = |reach: Value| command("reach.set", json!({ "target": { "kind": "place", "place": place }, "reach": reach }));
    let hive = w.hive(&launch);
    let worker = w.thread(Some(&launch), "Print quotes");
    let home = w.thread(None, "Setting up");
    for (who, by) in [("hive", &hive), ("worker", &worker), ("home", &home)] {
        for (what, make) in [("reach.set", &set as &dyn Fn(Value) -> Command), ("place.add", &new_place as &dyn Fn(Value) -> Command)] {
            let kept = w.refused(World::agent(by), make(lines("Client line")));
            let gone = w.refused(World::agent(by), make(lines("No such line")));
            read_alike_as(RowKind::Channel, &kept, "Client line", &gone, "No such line", &format!("{who}, {what}"));
        }
    }
    // Controls: a line kept for an open project the thread is outside, and
    // one everyone uses, are asked about; the compartment's own Hive names
    // its own line, in the reach of a place it is told of (one its
    // compartment is reached by, `setting::reach_seen`).
    for line in ["Office line", "Open line"] {
        let asked = w.ok(World::agent(&worker), set(lines(line)));
        assert!(matches!(asked.output, Output::Raised { .. }), "{line}: {:?}", asked.output);
    }
    let client_hive = w.hive(&client_a);
    let client_place = w.place("Client box", 1);
    w.ok(w.member(), command("reach.set", json!({ "target": { "kind": "place", "place": client_place }, "reach": only(&client_a) })));
    let set_client = |reach: Value| command("reach.set", json!({ "target": { "kind": "place", "place": client_place }, "reach": reach }));
    let own = w.send(World::agent(&client_hive), set_client(lines("Client line")));
    assert!(!matches!(&own, Err(Rejected::NotFound { .. })), "own compartment's line: {own:?}");
}
