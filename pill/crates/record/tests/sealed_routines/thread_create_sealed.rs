//! A thread that starts a thread names rows by their ids: a role, outcomes,
//! a place, a parent. One kept for a sealed compartment the thread is
//! outside is refused exactly as one that is not there, so `thread.create`
//! never tells a thread a sealed row exists. Rows of an open project, the
//! workspace's and the thread's own keep their usual answers. The same
//! holds for the project `discussion.create` names.
//!
//! Both ways (`#5942 R2`): sealed work and a thread that straddles a wall
//! start no thread in a project outside their compartment (a straddler in
//! none, its own included), name no row of one, and a sealed helper outside
//! projects starts one outside projects only under itself.
//!
//! Run with `cargo test -p pill-record --test sealed_routines thread_create_sealed::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::CHOSEN_ID_REFUSED;

const GHOST: &str = "01JD0000000000000000000000";

fn command(name: &str, args: serde_json::Value) -> Command {
    serde_json::from_value(serde_json::json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"))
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

/// A refusal of a row kept from the thread and one of a row that is not
/// there read the same, word for word, once each names the id it was
/// given.
fn read_alike(kept: &Rejected, kept_id: &str, missing: &Rejected, missing_id: &str, what: &str) {
    let (kept_row, missing_row) = (nothing(kept), nothing(missing));
    assert_eq!(kept_row.kind, missing_row.kind, "{what}: refused as different kinds of row");
    assert_eq!(kept_row.id, kept_id, "{what}: the refusal names another row than the one given");
    assert_eq!(missing_row.id, missing_id, "{what}");
    assert_eq!(
        format!("{kept} | {kept:?}").replace(kept_id, "<id>"),
        format!("{missing} | {missing:?}").replace(missing_id, "<id>"),
        "{what}: a sealed row and a missing one read apart"
    );
}

struct Walls {
    client_a: ProjectId,
    launch: ProjectId,
    office: ProjectId,
    sealed: CompartmentId,
}

fn walls(w: &mut World) -> Walls {
    let client_a = w.project("Client A");
    let sealed: CompartmentId = made(&w.ok(w.member(), command("compartment.create", serde_json::json!({ "name": "A", "sealed": true }))));
    w.ok(w.member(), command("project.set_compartment", serde_json::json!({ "project": client_a, "compartment": sealed })));
    let launch = w.project("Spring launch");
    let office = w.project("The office move");
    Walls { client_a, launch, office, sealed }
}

fn starting(project: Option<&ProjectId>, set: impl FnOnce(&mut ThreadCreate)) -> Command {
    let mut create = new_thread(project, "Peek");
    set(&mut create);
    Command::ThreadCreate(create)
}

/// The finding behind this file (#2430 N2): a sealed project's role named
/// in `thread.create` was refused as "another project's", a missing one as
/// nothing.
#[test]
fn a_sealed_role_reads_as_no_role_at_all() {
    let mut w = World::new();
    let Walls { client_a, launch, office, .. } = walls(&mut w);
    let sealed_role = w.role("Client reviewer", |r| r.scope = Scope::Project { project: client_a.clone() });
    let open_role = w.role("Movers", |r| r.scope = Scope::Project { project: office.clone() });
    let missing: RoleId = ghost("rol");

    let hive = w.hive(&launch);
    let worker = w.thread(Some(&launch), "Print quotes");
    let home = w.thread(None, "Setting up");
    for (who, by, project) in [("hive", &hive, Some(&launch)), ("worker", &worker, None), ("home", &home, None)] {
        let kept = w.refused(World::agent(by), starting(project, |c| c.role = Some(sealed_role.clone())));
        let gone = w.refused(World::agent(by), starting(project, |c| c.role = Some(missing.clone())));
        read_alike(&kept, sealed_role.as_str(), &gone, missing.as_str(), &format!("{who}: role"));
        assert_eq!(nothing(&kept).kind, RowKind::Role, "{who}");
    }

    // An open project's role is still refused as another project's.
    let refused = w.refused(World::agent(&hive), starting(Some(&launch), |c| c.role = Some(open_role.clone())));
    assert!(refused.to_string().contains("belongs to another project"), "{refused}");
    // A project's own role and the workspace's still start threads.
    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);
    w.ok(World::agent(&hive), starting(Some(&launch), |c| c.role = Some(workhorse)));
    let everyones = w.role("Generalist", |_| {});
    w.ok(World::agent(&hive), starting(Some(&launch), |c| c.role = Some(everyones)));
    // Inside the compartment its own roles are its own.
    let client_hive = w.hive(&client_a);
    w.ok(World::agent(&client_hive), starting(Some(&client_a), |c| c.role = Some(sealed_role.clone())));
    // The member's refusals are as they were.
    let refused = w.refused(w.member(), starting(Some(&launch), |c| c.role = Some(missing.clone())));
    assert!(refused.to_string().contains("a member names no role"), "{refused}");
}

#[test]
fn a_sealed_outcome_reads_as_no_outcome_at_all() {
    let mut w = World::new();
    let Walls { client_a, launch, office, .. } = walls(&mut w);
    let sealed_outcome = w.outcome(&client_a, "Client A audit");
    let open_outcome = w.outcome(&office, "Move the desks");
    let missing: OutcomeId = ghost("out");

    let hive = w.hive(&launch);
    let worker = w.thread(Some(&launch), "Print quotes");
    for (who, by) in [("hive", &hive), ("worker", &worker)] {
        let kept = w.refused(World::agent(by), starting(Some(&launch), |c| c.outcomes = vec![sealed_outcome.clone()]));
        let gone = w.refused(World::agent(by), starting(Some(&launch), |c| c.outcomes = vec![missing.clone()]));
        read_alike(&kept, sealed_outcome.as_str(), &gone, missing.as_str(), &format!("{who}: outcome"));
        assert_eq!(nothing(&kept).kind, RowKind::Outcome, "{who}");
    }

    // An open project's outcome is still refused as another project's.
    let refused = w.refused(World::agent(&worker), starting(Some(&launch), |c| c.outcomes = vec![open_outcome.clone()]));
    assert!(refused.to_string().contains("is in another project"), "{refused}");
    // Its own project's outcome still takes the thread.
    let own = w.outcome(&launch, "Print run");
    w.ok(World::agent(&worker), starting(Some(&launch), |c| c.outcomes = vec![own]));
    // Inside the compartment its own outcomes are its own.
    let client_hive = w.hive(&client_a);
    w.ok(World::agent(&client_hive), starting(Some(&client_a), |c| c.outcomes = vec![sealed_outcome.clone()]));
}

#[test]
fn a_thread_names_no_parent_but_itself_whether_or_not_it_is_there() {
    let mut w = World::new();
    let Walls { client_a, launch, .. } = walls(&mut w);
    let sealed_thread = w.thread(Some(&client_a), "Client work");
    let missing: ThreadId = ghost("thr");
    let worker = w.thread(Some(&launch), "Print quotes");
    let under = |thread: &ThreadId| ThreadParent { thread: thread.clone(), parent_as: ParentAs::Helper };

    let kept = w.refused(World::agent(&worker), starting(None, |c| c.parent = Some(under(&sealed_thread))));
    let gone = w.refused(World::agent(&worker), starting(None, |c| c.parent = Some(under(&missing))));
    assert_eq!(format!("{kept:?}"), format!("{gone:?}"), "a sealed parent and a missing one read apart");
    assert!(kept.to_string().contains("starts threads under itself"), "{kept}");

    // Under itself, it still starts a helper.
    w.ok(World::agent(&worker), starting(None, |c| c.parent = Some(under(&worker))));
    // The member naming a thread that is not there is told so, as before.
    let refused = w.refused(w.member(), starting(None, |c| c.parent = Some(under(&missing))));
    assert_eq!(nothing(&refused).kind, RowKind::Thread);
}

#[test]
fn a_sealed_place_reads_as_no_place_at_all() {
    let mut w = World::new();
    let Walls { client_a, launch, office, sealed } = walls(&mut w);
    let reach = |w: &mut World, place: &PlaceId, projects: ProjectReach| {
        w.ok(
            w.member(),
            Command::ReachSet(ReachSet {
                inherit: false,
                target: ReachTarget::Place { place: place.clone() },
                reach: Some(Reach { projects, ..Reach::nowhere() }),
                force: true,
            }),
        );
    };
    let vault = w.place("Client A box", 2);
    reach(&mut w, &vault, ProjectReach::Compartments { compartments: vec![sealed.clone()] });
    let movers = w.place("Office box", 2);
    reach(&mut w, &movers, ProjectReach::Only { projects: vec![office.clone()] });
    let missing: PlaceId = ghost("plc");

    let worker = w.thread(Some(&launch), "Print quotes");
    let kept = w.refused(World::agent(&worker), starting(None, |c| c.place = Some(vault.clone())));
    let gone = w.refused(World::agent(&worker), starting(None, |c| c.place = Some(missing.clone())));
    read_alike(&kept, vault.as_str(), &gone, missing.as_str(), "place");
    assert_eq!(nothing(&kept).kind, RowKind::Place);
    assert!(!kept.to_string().contains("Client A box"), "the sealed place's name was told: {kept}");

    // A place of an open project that does not reach this one is still
    // refused as not reaching it.
    let refused = w.refused(World::agent(&worker), starting(None, |c| c.place = Some(movers.clone())));
    assert!(refused.to_string().contains("does not reach"), "{refused}");
    // Inside the compartment its place is its own.
    let client_hive = w.hive(&client_a);
    w.ok(World::agent(&client_hive), starting(Some(&client_a), |c| c.place = Some(vault.clone())));
}

fn raise(w: &mut World, by: &ThreadId, title: &str) -> AskId {
    let part: NewPart = serde_json::from_value(PartKind::Text.example()).expect("an example is a part");
    made(&w.ok(
        World::agent(by),
        Command::AskRaise(AskRaise {
            deliverables: Vec::new(),
            retention_sources: Default::default(),
            kept_media: Vec::new(),
            project: None,
            id: None,
            item: None,
            thread: None,
            to: None,
            title: title.into(),
            attachments: Vec::new(),
            blocking: false,
            gate: None,
            gates: Vec::new(),
            parts: vec![part],
            together: false,
            brief: pill_proto::Brief { context: "A thread asks so its work can go on: this ask is a test fixture.".into(), ..Default::default() },
            blocks: Vec::new(),
        }),
    ))
}

/// Review 1 P2-1: an ask of a sealed project, and one of no project raised
/// by a thread under a sealed root, read as no ask at all.
#[test]
fn a_sealed_ask_reads_as_no_ask_at_all() {
    let mut w = World::new();
    let Walls { client_a, launch, office, .. } = walls(&mut w);
    let sealed_root = w.thread(Some(&client_a), "Client work");
    let sealed_ask = raise(&mut w, &sealed_root, "Which court?");
    assert_eq!(w.store.find::<Ask>(sealed_ask.as_str()).unwrap().unwrap().project.as_ref(), Some(&client_a));
    // A helper outside projects under the sealed root: its ask has no
    // project, and is the compartment's through the thread that raised it.
    let mut helper = new_thread(None, "A sealed helper");
    helper.parent = Some(ThreadParent { thread: sealed_root.clone(), parent_as: ParentAs::Helper });
    let sealed_helper: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(helper)));
    let helpers_ask = raise(&mut w, &sealed_helper, "Which filing?");
    assert_eq!(w.store.find::<Ask>(helpers_ask.as_str()).unwrap().unwrap().project, None);
    let missing: AskId = ghost("ask");

    let worker = w.thread(Some(&launch), "Print quotes");
    let home = w.thread(None, "Setting up");
    for (who, by) in [("worker", &worker), ("home", &home)] {
        let gone = w.refused(World::agent(by), starting(None, |c| c.ask = Some(missing.clone())));
        for kept_ask in [&sealed_ask, &helpers_ask] {
            let kept = w.refused(World::agent(by), starting(None, |c| c.ask = Some(kept_ask.clone())));
            read_alike(&kept, kept_ask.as_str(), &gone, missing.as_str(), &format!("{who}: ask"));
            assert_eq!(nothing(&kept).kind, RowKind::Ask, "{who}");
        }
    }

    // An open project's ask, its own project's and its own still link.
    let mover = w.thread(Some(&office), "Desks");
    let open_ask = raise(&mut w, &mover, "Which van?");
    w.ok(World::agent(&worker), starting(None, |c| c.ask = Some(open_ask.clone())));
    let neighbour = w.thread(Some(&launch), "Neighbour");
    let own_project = raise(&mut w, &neighbour, "Which paper?");
    w.ok(World::agent(&worker), starting(None, |c| c.ask = Some(own_project.clone())));
    let own = raise(&mut w, &home, "Which machine?");
    w.ok(World::agent(&home), starting(None, |c| c.ask = Some(own.clone())));
    // Inside the compartment both are its own.
    w.ok(World::agent(&sealed_root), starting(None, |c| c.ask = Some(helpers_ask.clone())));
    let client_hive = w.hive(&client_a);
    w.ok(World::agent(&client_hive), starting(Some(&client_a), |c| c.ask = Some(sealed_ask.clone())));
    // The member sees every ask.
    w.ok(w.member(), starting(Some(&client_a), |c| c.ask = Some(sealed_ask.clone())));
}

/// Review 1 P2-2 and M3: a sealed project or role is refused where a
/// missing one is, after the checks that come before it, so a check that
/// fails first answers both alike.
#[test]
fn a_sealed_row_is_refused_no_earlier_than_a_missing_one() {
    let mut w = World::new();
    let Walls { client_a, launch, .. } = walls(&mut w);
    let sealed_role = w.role("Client reviewer", |r| r.scope = Scope::Project { project: client_a.clone() });
    let (no_project, no_role): (ProjectId, RoleId) = (ghost("prj"), ghost("rol"));
    let worker = w.thread(Some(&launch), "Print quotes");
    let home = w.thread(None, "Setting up");
    let elsewhere = |c: &mut ThreadCreate| c.folder = Some("relative/path".into());

    for (who, by) in [("worker", &worker), ("home", &home)] {
        // A bad folder answers first, whichever project or role it names.
        let kept = w.refused(World::agent(by), starting(Some(&client_a), elsewhere));
        let gone = w.refused(World::agent(by), starting(Some(&no_project), elsewhere));
        assert_eq!(format!("{kept} | {kept:?}"), format!("{gone} | {gone:?}"), "{who}: a sealed project answered ahead of the folder");
        assert!(kept.to_string().contains("whole path"), "{who}: {kept}");
        let kept = w.refused(World::agent(by), starting(None, |c| {
            elsewhere(c);
            c.role = Some(sealed_role.clone());
        }));
        let gone = w.refused(World::agent(by), starting(None, |c| {
            elsewhere(c);
            c.role = Some(no_role.clone());
        }));
        assert_eq!(format!("{kept} | {kept:?}"), format!("{gone} | {gone:?}"), "{who}: a sealed role answered ahead of the folder");

        // With nothing failing first, both projects read as nothing.
        let kept = w.refused(World::agent(by), starting(Some(&client_a), |_| {}));
        let gone = w.refused(World::agent(by), starting(Some(&no_project), |_| {}));
        read_alike(&kept, client_a.as_str(), &gone, no_project.as_str(), &format!("{who}: project"));
        assert_eq!(nothing(&kept).kind, RowKind::Project, "{who}");
    }

    // Its own project is its own; the member starts threads in any.
    let client_hive = w.hive(&client_a);
    w.ok(World::agent(&client_hive), starting(Some(&client_a), |_| {}));
    w.ok(w.member(), starting(Some(&client_a), |_| {}));
}

/// Review 2 R3: a project-less ask whose asking thread is gone reads as no
/// ask at all to another thread: there is no thread left to see it by.
#[test]
fn an_ask_whose_asker_is_gone_reads_as_no_ask_at_all() {
    let mut w = World::new();
    let Walls { launch, .. } = walls(&mut w);
    let gone_by = w.thread(None, "Gone soon");
    let orphan = raise(&mut w, &gone_by, "Which shelf?");
    w.ok(w.member(), Command::ThreadRemove(OnThread { thread: gone_by.clone() }.into()));
    let left = w.store.find::<Ask>(orphan.as_str()).unwrap().expect("a removed thread's ask stays, withdrawn");
    assert_eq!(left.project, None);
    assert_eq!(left.thread.as_ref(), Some(&gone_by));
    assert!(w.store.find::<Thread>(gone_by.as_str()).unwrap().is_none(), "the asking thread is gone");
    let missing: AskId = ghost("ask");

    let worker = w.thread(Some(&launch), "Print quotes");
    let home = w.thread(None, "Setting up");
    for (who, by) in [("worker", &worker), ("home", &home)] {
        let kept = w.refused(World::agent(by), starting(None, |c| c.ask = Some(orphan.clone())));
        let gone = w.refused(World::agent(by), starting(None, |c| c.ask = Some(missing.clone())));
        read_alike(&kept, orphan.as_str(), &gone, missing.as_str(), &format!("{who}: orphaned ask"));
        assert_eq!(nothing(&kept).kind, RowKind::Ask, "{who}");
    }
    // The member still sees every ask.
    w.ok(w.member(), starting(None, |c| c.ask = Some(orphan.clone())));
}

fn discussing(project: &ProjectId, set: impl FnOnce(&mut DiscussionCreate)) -> Command {
    let mut create = DiscussionCreate {
        project: project.clone(),
        title: "Peek".into(),
        first_message: "What is in here?".into(),
        mentions: Vec::new(),
        from_thread: None,
    };
    set(&mut create);
    Command::DiscussionCreate(create)
}

/// Review 2 R1 (#2657): `discussion.create` checks its title and first
/// message before its project, so a sealed project refused ahead of them
/// (by `setting::guard`) told a thread it exists. Every input that fails
/// first now fails alike for a sealed project and a missing one, and with
/// nothing failing first both read as no project at all.
#[test]
fn a_sealed_project_reads_as_no_project_to_discussion_create() {
    let mut w = World::new();
    let Walls { client_a, launch, office, .. } = walls(&mut w);
    let no_project: ProjectId = ghost("prj");
    let worker = w.thread(Some(&launch), "Print quotes");
    let home = w.thread(None, "Setting up");
    let someone_else = w.thread(Some(&launch), "Neighbour");

    type Set = fn(&mut DiscussionCreate);
    let fails_first: [(&str, Set, &str); 5] = [
        ("empty title", |c| c.title = String::new(), "title cannot be empty"),
        ("blank title", |c| c.title = "  \n\t ".into(), "title cannot be empty"),
        ("empty first message", |c| c.first_message = String::new(), "opens with cannot be empty"),
        ("blank first message", |c| c.first_message = " \n ".into(), "opens with cannot be empty"),
        (
            "both empty",
            |c| {
                c.title = String::new();
                c.first_message = String::new();
            },
            "title cannot be empty",
        ),
    ];
    for (who, by) in [("worker", &worker), ("home", &home)] {
        for (what, set, says) in fails_first {
            let kept = w.refused(World::agent(by), discussing(&client_a, set));
            let gone = w.refused(World::agent(by), discussing(&no_project, set));
            assert_eq!(
                format!("{kept} | {kept:?}"),
                format!("{gone} | {gone:?}"),
                "{who}, {what}: a sealed project answered ahead of the discussion's own check"
            );
            assert!(matches!(kept, Rejected::Invalid { .. }), "{who}, {what}: {kept:?}");
            assert!(kept.to_string().contains(says), "{who}, {what}: {kept}");
        }

        // With nothing failing first, both read as no project at all.
        let kept = w.refused(World::agent(by), discussing(&client_a, |_| {}));
        let gone = w.refused(World::agent(by), discussing(&no_project, |_| {}));
        read_alike(&kept, client_a.as_str(), &gone, no_project.as_str(), &format!("{who}: project"));
        assert_eq!(nothing(&kept).kind, RowKind::Project, "{who}");
        // So does one started from another thread: the project answers
        // before `from_thread` is looked at, for both.
        let other = |c: &mut DiscussionCreate| c.from_thread = Some(someone_else.clone());
        let kept = w.refused(World::agent(by), discussing(&client_a, other));
        let gone = w.refused(World::agent(by), discussing(&no_project, other));
        read_alike(&kept, client_a.as_str(), &gone, no_project.as_str(), &format!("{who}: project, from another thread"));
    }

    // An open project's discussion still starts from another project's
    // thread, and from a Home thread; a bad title there is still refused.
    w.ok(World::agent(&worker), discussing(&office, |_| {}));
    w.ok(World::agent(&home), discussing(&office, |_| {}));
    let refused = w.refused(World::agent(&worker), discussing(&office, |c| c.title = String::new()));
    assert!(refused.to_string().contains("title cannot be empty"), "{refused}");
    // Inside the compartment its project is its own; the member starts
    // discussions in any.
    let client_hive = w.hive(&client_a);
    w.ok(World::agent(&client_hive), discussing(&client_a, |_| {}));
    w.ok(w.member(), discussing(&client_a, |_| {}));
}

/// A thread the member starts with a parent: a helper of it, in a project
/// or outside any.
fn helper_of(w: &mut World, parent: &ThreadId, project: Option<&ProjectId>, title: &str) -> ThreadId {
    let mut create = new_thread(project, title);
    create.parent = Some(ThreadParent { thread: parent.clone(), parent_as: ParentAs::Helper });
    made(&w.ok(w.member(), Command::ThreadCreate(create)))
}

/// Every thread of a project, with what is queued for it and its turn: a
/// refused discussion leaves all of it as it was.
fn project_threads(w: &World, project: &ProjectId) -> Vec<String> {
    let mut threads: Vec<String> = w
        .store
        .all::<Thread>()
        .unwrap()
        .into_iter()
        .filter(|t| t.project.as_ref() == Some(project))
        .map(|t| format!("{} queued {} {:?} {:?}", t.id, t.queued.len(), t.state, t.turn))
        .collect();
    threads.sort();
    threads
}

/// `#5942 P2-1`: `discussion.create` held only one way, a thread outside a
/// sealed compartment kept from opening one in it. Sealed work (a sealed
/// project's thread, its Hive, a helper outside projects held to a sealed
/// root) and a thread that straddles the wall opened a discussion in an
/// open project, so a first message left the compartment for that
/// project's Hive. Each is now refused word for word as a missing project
/// is, the straddler in its own open project too, and nothing is created
/// or queued. Open to open, sealed to its own compartment and the member
/// are let through as before.
#[test]
fn sealed_work_and_a_straddler_open_no_discussion_in_an_open_project() {
    let mut w = World::new();
    let Walls { client_a, launch, office, sealed } = walls(&mut w);
    let client_b = w.project("Client B");
    w.ok(w.member(), command("project.set_compartment", serde_json::json!({ "project": client_b, "compartment": sealed })));
    let no_project: ProjectId = ghost("prj");

    // Both open projects have a Hive a first message would be queued for,
    // made before the straddler so it is not taken for one.
    let launch_hive = w.hive(&launch);
    w.hive(&office);
    let sealed_worker = w.thread(Some(&client_a), "Client A plans");
    let sealed_hive = w.hive(&client_a);
    let sealed_helper = helper_of(&mut w, &sealed_worker, None, "Client A, the numbers");
    let straddler = helper_of(&mut w, &sealed_worker, Some(&launch), "Spring launch, from Client A");
    assert_ne!(launch_hive, straddler, "the open project's Hive is not the straddler");
    assert_eq!(w.hive(&launch), launch_hive, "the open project's Hive is still its first");

    let callers = [
        ("sealed worker", &sealed_worker, vec![&launch, &office]),
        ("sealed Hive", &sealed_hive, vec![&launch, &office]),
        ("sealed helper outside projects", &sealed_helper, vec![&launch, &office]),
        // Its own open project included.
        ("straddler", &straddler, vec![&launch, &office]),
    ];
    for (who, by, targets) in callers {
        for target in targets {
            let what = format!("{who} -> {}", target.as_str());
            let before = project_threads(&w, target);
            let kept = w.refused(World::agent(by), discussing(target, |_| {}));
            let gone = w.refused(World::agent(by), discussing(&no_project, |_| {}));
            read_alike(&kept, target.as_str(), &gone, no_project.as_str(), &what);
            assert_eq!(nothing(&kept).kind, RowKind::Project, "{what}");
            assert_eq!(project_threads(&w, target), before, "{what}: a discussion was made or a message queued");
        }
    }
    // A straddler opens none in the compartment either.
    let kept = w.refused(World::agent(&straddler), discussing(&client_a, |_| {}));
    let gone = w.refused(World::agent(&straddler), discussing(&no_project, |_| {}));
    read_alike(&kept, client_a.as_str(), &gone, no_project.as_str(), "straddler -> its sealed root's project");

    // Controls: open to open across two projects; sealed work to its own
    // compartment's projects; the member to open and sealed projects alike.
    let open_worker = w.thread(Some(&launch), "Print quotes");
    w.ok(World::agent(&open_worker), discussing(&office, |_| {}));
    w.ok(World::agent(&launch_hive), discussing(&office, |_| {}));
    // A worker's own project's Hive is asked with an ask, never opened
    // again by a discussion (HM-10): the sealed worker opens one only in
    // its compartment's other project.
    for (who, by, targets) in [("sealed worker", &sealed_worker, vec![&client_b]), ("sealed Hive", &sealed_hive, vec![&client_a, &client_b]), ("sealed helper outside projects", &sealed_helper, vec![&client_a, &client_b])] {
        for target in targets {
            w.send(World::agent(by), discussing(target, |_| {})).unwrap_or_else(|r| panic!("{who} -> {}: {r}", target.as_str()));
        }
    }
    let own = w.refused(World::agent(&sealed_worker), discussing(&client_a, |_| {}));
    assert!(matches!(own, Rejected::NotAllowed { .. }) && own.to_string().contains("use ask.raise"), "{own:?}");
    for target in [&launch, &office, &client_a, &client_b] {
        w.ok(w.member(), discussing(target, |_| {}));
    }
}

/// The record's rows, for `reaching_of`.
struct Rows<'a>(&'a World);

impl ReachLookup for Rows<'_> {
    type Error = std::convert::Infallible;
    fn thread(&self, id: &ThreadId) -> Result<Option<Thread>, Self::Error> {
        Ok(self.0.store.find(id.as_str()).unwrap())
    }
    fn project(&self, id: &ProjectId) -> Result<Option<Project>, Self::Error> {
        Ok(self.0.store.find(id.as_str()).unwrap())
    }
    fn compartment(&self, id: &CompartmentId) -> Result<Option<Compartment>, Self::Error> {
        Ok(self.0.store.find(id.as_str()).unwrap())
    }
}

/// Which side of a wall a thread's work is on, as the threads index reads
/// it.
fn wall(w: &World, thread: &ThreadId) -> Wall {
    let row = w.store.find::<Thread>(thread.as_str()).unwrap().expect("the thread is there");
    let Ok(reaching) = reaching_of(&row, &Rows(w));
    wall_of(&reaching)
}

/// Every thread there is, by id: a refused `thread.create` adds none.
fn every_thread(w: &World) -> Vec<String> {
    let mut threads: Vec<String> = w.store.all::<Thread>().unwrap().into_iter().map(|t| t.id.to_string()).collect();
    threads.sort();
    threads
}

/// Every thread outside any project (Home), with its parent.
fn home_threads(w: &World) -> Vec<String> {
    let mut threads: Vec<String> = w
        .store
        .all::<Thread>()
        .unwrap()
        .into_iter()
        .filter(|t| t.project.is_none())
        .map(|t| format!("{} under {:?}", t.id, t.parent.map(|p| p.thread)))
        .collect();
    threads.sort();
    threads
}

fn under(thread: &ThreadId) -> ThreadParent {
    ThreadParent { thread: thread.clone(), parent_as: ParentAs::Helper }
}

/// Every caller with a sealed side, on its wall; and the projects outside
/// its own compartment it must find no project in.
struct Sides {
    client_a: ProjectId,
    client_c: ProjectId,
    launch: ProjectId,
    office: ProjectId,
    archived: ProjectId,
    sealed: CompartmentId,
    sealed_worker: ThreadId,
    sealed_hive: ThreadId,
    sealed_helper: ThreadId,
    straddler: ThreadId,
    middle_straddler: ThreadId,
    two_sealed: ThreadId,
}

fn sides(w: &mut World) -> Sides {
    let Walls { client_a, launch, office, sealed } = walls(w);
    let client_c = w.project("Client C");
    let other: CompartmentId = made(&w.ok(w.member(), command("compartment.create", serde_json::json!({ "name": "C", "sealed": true }))));
    w.ok(w.member(), command("project.set_compartment", serde_json::json!({ "project": client_c, "compartment": other })));
    let archived = w.project("The old shop");
    w.ok(w.member(), Command::ProjectArchive(OnProject { project: archived.clone() }));
    // Each open project has its Hive before any straddler is made.
    w.hive(&launch);
    w.hive(&office);
    let sealed_worker = w.thread(Some(&client_a), "Client A plans");
    let sealed_hive = w.hive(&client_a);
    let sealed_helper = helper_of(w, &sealed_worker, None, "Client A, the numbers");
    // An open project's thread under a sealed one.
    let straddler = helper_of(w, &sealed_worker, Some(&launch), "Spring launch, from Client A");
    // launch -> client_a -> launch: the sealed side is in the middle.
    let open_root = w.thread(Some(&launch), "Launch root");
    let middle = helper_of(w, &open_root, Some(&client_a), "Client A, from the launch");
    let middle_straddler = helper_of(w, &middle, Some(&launch), "Spring launch, back again");
    // client_a under client_c: two sealed compartments.
    let client_c_root = w.thread(Some(&client_c), "Client C plans");
    let two_sealed = helper_of(w, &client_c_root, Some(&client_a), "Client A, from Client C");

    for (who, thread) in [("sealed worker", &sealed_worker), ("sealed Hive", &sealed_hive), ("sealed helper", &sealed_helper)] {
        assert_eq!(wall(w, thread), Wall::Sealed(sealed.clone()), "{who}");
    }
    for (who, thread) in [("straddler", &straddler), ("middle straddler", &middle_straddler), ("two-sealed straddler", &two_sealed)] {
        assert_eq!(wall(w, thread), Wall::Straddle, "{who}");
    }
    Sides { client_a, client_c, launch, office, archived, sealed, sealed_worker, sealed_hive, sealed_helper, straddler, middle_straddler, two_sealed }
}

/// `#5942 R2`: `thread.create` held only one way. A sealed project's
/// thread, its Hive, a sealed helper outside projects and a thread that
/// straddles a wall started threads in open projects (an archived one
/// answered "archived"), so sealed work left its compartment. Each is now
/// refused word for word as a missing project is, the straddler in its own
/// project too (named or left out), after the checks that come before the
/// project, and nothing is created.
#[test]
fn sealed_work_and_straddlers_start_no_thread_outside_their_compartment() {
    let mut w = World::new();
    let s = sides(&mut w);
    let no_project: ProjectId = ghost("prj");
    let open = vec![&s.launch, &s.office, &s.archived];
    let open_and_a = vec![&s.launch, &s.office, &s.archived, &s.client_a];
    let callers: [(&str, &ThreadId, Vec<&ProjectId>); 6] = [
        ("sealed worker", &s.sealed_worker, open.clone()),
        ("sealed Hive", &s.sealed_hive, open.clone()),
        ("sealed helper outside projects", &s.sealed_helper, open.clone()),
        ("straddler", &s.straddler, open_and_a.clone()),
        ("middle straddler", &s.middle_straddler, open_and_a.clone()),
        ("two-sealed straddler", &s.two_sealed, vec![&s.launch, &s.office, &s.archived, &s.client_a, &s.client_c]),
    ];
    let bad_folder = |c: &mut ThreadCreate| c.folder = Some("relative/path".into());
    for (who, by, targets) in callers {
        for target in targets {
            let what = format!("{who} -> {}", target.as_str());
            let (before, before_there) = (every_thread(&w), project_threads(&w, target));
            // A check that fails before the project answers both alike.
            let kept = w.refused(World::agent(by), starting(Some(target), bad_folder));
            let gone = w.refused(World::agent(by), starting(Some(&no_project), bad_folder));
            assert_eq!(format!("{kept} | {kept:?}"), format!("{gone} | {gone:?}"), "{what}: the project answered ahead of the folder");
            assert!(kept.to_string().contains("whole path"), "{what}: {kept}");
            // With nothing failing first, both read as no project at all,
            // unparented or under itself.
            for parent in [None, Some(under(by))] {
                let kept = w.refused(World::agent(by), starting(Some(target), |c| c.parent = parent.clone()));
                let gone = w.refused(World::agent(by), starting(Some(&no_project), |c| c.parent = parent.clone()));
                read_alike(&kept, target.as_str(), &gone, no_project.as_str(), &format!("{what}, parent {:?}", parent.is_some()));
                assert_eq!(nothing(&kept).kind, RowKind::Project, "{what}");
            }
            assert_eq!(every_thread(&w), before, "{what}: a thread was made");
            assert_eq!(project_threads(&w, target), before_there, "{what}: the project's threads changed");
        }
    }

    // A straddler that leaves its project out starts nothing in its own
    // either: refused as that project, as a missing one is.
    for (who, by, own) in [("straddler", &s.straddler, &s.launch), ("middle straddler", &s.middle_straddler, &s.launch), ("two-sealed straddler", &s.two_sealed, &s.client_a)] {
        let before = every_thread(&w);
        for parent in [None, Some(under(by))] {
            let kept = w.refused(World::agent(by), starting(None, |c| c.parent = parent.clone()));
            let gone = w.refused(World::agent(by), starting(Some(&no_project), |c| c.parent = parent.clone()));
            read_alike(&kept, own.as_str(), &gone, no_project.as_str(), &format!("{who}, its own project left out"));
            assert_eq!(nothing(&kept).kind, RowKind::Project, "{who}");
        }
        assert_eq!(every_thread(&w), before, "{who}: a thread was made");
    }

    // An open thread is still told an archived project is archived; the
    // member too.
    let open_worker = w.thread(Some(&s.launch), "Print quotes");
    let refused = w.refused(World::agent(&open_worker), starting(Some(&s.archived), |_| {}));
    assert!(refused.to_string().contains("archived"), "{refused}");
    let refused = w.refused(w.member(), starting(Some(&s.archived), |_| {}));
    assert!(refused.to_string().contains("archived"), "{refused}");
}

/// `#5942 R2`: a thread's reach walks its parents, never its origin, so a
/// sealed helper outside projects that started a thread outside projects
/// with no parent made open work: a Home thread outside its compartment.
/// That is refused, and nothing is made; under itself it still starts one,
/// which stays sealed.
#[test]
fn a_sealed_helper_outside_projects_starts_threads_only_under_itself() {
    let mut w = World::new();
    let s = sides(&mut w);
    // A helper outside projects under a straddler: across the wall too.
    let straddlers_helper = helper_of(&mut w, &s.straddler, None, "Spring launch, the numbers");
    assert_eq!(wall(&w, &straddlers_helper), Wall::Straddle);

    for (who, by) in [("sealed helper", &s.sealed_helper), ("a straddler's helper", &straddlers_helper)] {
        let (before, home_before) = (every_thread(&w), home_threads(&w));
        let refused = w.refused(World::agent(by), starting(None, |_| {}));
        assert!(matches!(refused, Rejected::NotAllowed { .. }), "{who}: {refused:?}");
        assert!(refused.to_string().contains("pass `parent` pointing to itself"), "{who}: {refused}");
        assert_eq!(every_thread(&w), before, "{who}: a thread was made");
        assert_eq!(home_threads(&w), home_before, "{who}: an open Home thread was made");
    }

    // Under itself: it starts one, which is still sealed in the compartment.
    let sub: ThreadId = made(&w.ok(World::agent(&s.sealed_helper), starting(None, |c| c.parent = Some(under(&s.sealed_helper)))));
    let row = w.store.find::<Thread>(sub.as_str()).unwrap().unwrap();
    assert_eq!(row.project, None);
    assert_eq!(row.parent.map(|p| p.thread), Some(s.sealed_helper.clone()));
    assert_eq!(wall(&w, &sub), Wall::Sealed(s.sealed.clone()), "a sealed helper's helper left the compartment");
    // And that one, too, starts none unparented.
    let refused = w.refused(World::agent(&sub), starting(None, |_| {}));
    assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");

    // An open Home thread starts threads outside projects either way.
    let home = w.thread(None, "Setting up");
    let free: ThreadId = made(&w.ok(World::agent(&home), starting(None, |_| {})));
    assert_eq!(wall(&w, &free), Wall::Open);
    let helper: ThreadId = made(&w.ok(World::agent(&home), starting(None, |c| c.parent = Some(under(&home)))));
    assert_eq!(wall(&w, &helper), Wall::Open);
}

/// `#5942 R2`: sealed work named an open project's role, outcome and ask
/// in `thread.create` and was told "another project's" (the ask was even
/// linked). Each now reads as no row at all, word for word, and nothing is
/// made; its own compartment's are its own.
#[test]
fn sealed_work_names_no_role_outcome_or_ask_of_an_open_project() {
    let mut w = World::new();
    let s = sides(&mut w);
    let open_role = w.role("Launch reviewer", |r| r.scope = Scope::Project { project: s.launch.clone() });
    let open_outcome = w.outcome(&s.launch, "Launch day");
    let launch_worker = w.thread(Some(&s.launch), "Print quotes");
    let open_ask = raise(&mut w, &launch_worker, "Which paper?");
    assert_eq!(w.store.find::<Ask>(open_ask.as_str()).unwrap().unwrap().project.as_ref(), Some(&s.launch));
    let (no_role, no_outcome, no_ask): (RoleId, OutcomeId, AskId) = (ghost("rol"), ghost("out"), ghost("ask"));

    for (who, by) in [("sealed worker", &s.sealed_worker), ("sealed Hive", &s.sealed_hive)] {
        let before = every_thread(&w);
        let kept = w.refused(World::agent(by), starting(Some(&s.client_a), |c| c.role = Some(open_role.clone())));
        let gone = w.refused(World::agent(by), starting(Some(&s.client_a), |c| c.role = Some(no_role.clone())));
        read_alike(&kept, open_role.as_str(), &gone, no_role.as_str(), &format!("{who}: role"));
        assert_eq!(nothing(&kept).kind, RowKind::Role, "{who}");

        let kept = w.refused(World::agent(by), starting(Some(&s.client_a), |c| c.outcomes = vec![open_outcome.clone()]));
        let gone = w.refused(World::agent(by), starting(Some(&s.client_a), |c| c.outcomes = vec![no_outcome.clone()]));
        read_alike(&kept, open_outcome.as_str(), &gone, no_outcome.as_str(), &format!("{who}: outcome"));
        assert_eq!(nothing(&kept).kind, RowKind::Outcome, "{who}");

        let kept = w.refused(World::agent(by), starting(Some(&s.client_a), |c| c.ask = Some(open_ask.clone())));
        let gone = w.refused(World::agent(by), starting(Some(&s.client_a), |c| c.ask = Some(no_ask.clone())));
        read_alike(&kept, open_ask.as_str(), &gone, no_ask.as_str(), &format!("{who}: ask"));
        assert_eq!(nothing(&kept).kind, RowKind::Ask, "{who}");
        assert_eq!(every_thread(&w), before, "{who}: a thread was made");
    }

    // Its own compartment's role, outcome and ask are its own.
    let sealed_role = w.role("Client reviewer", |r| r.scope = Scope::Project { project: s.client_a.clone() });
    let sealed_outcome = w.outcome(&s.client_a, "Client A audit");
    let sealed_ask = raise(&mut w, &s.sealed_worker, "Which court?");
    w.ok(World::agent(&s.sealed_hive), starting(Some(&s.client_a), |c| c.role = Some(sealed_role.clone())));
    w.ok(World::agent(&s.sealed_hive), starting(Some(&s.client_a), |c| c.outcomes = vec![sealed_outcome.clone()]));
    w.ok(World::agent(&s.sealed_hive), starting(Some(&s.client_a), |c| c.ask = Some(sealed_ask.clone())));
    // An open thread is still told an open project's role and outcome are
    // another project's, and links its ask.
    let office_worker = w.thread(Some(&s.office), "Desks");
    let refused = w.refused(World::agent(&office_worker), starting(None, |c| c.role = Some(open_role.clone())));
    assert!(refused.to_string().contains("belongs to another project"), "{refused}");
    let refused = w.refused(World::agent(&office_worker), starting(None, |c| c.outcomes = vec![open_outcome.clone()]));
    assert!(refused.to_string().contains("is in another project"), "{refused}");
    w.ok(World::agent(&office_worker), starting(None, |c| c.ask = Some(open_ask.clone())));
}

/// Controls for `#5942 R2`: each side of a wall still starts threads on
/// its own side, unparented and under itself, its project named or left
/// out; the member starts them anywhere.
#[test]
fn each_side_of_a_wall_still_starts_threads_on_its_own_side() {
    let mut w = World::new();
    let s = sides(&mut w);
    let starts = |w: &mut World, by: &ThreadId, project: Option<&ProjectId>, parent: Option<ThreadParent>| -> ThreadId {
        let what = format!("{by} in {project:?}, parent {:?}", parent.is_some());
        let applied = w
            .send(World::agent(by), starting(project, |c| c.parent = parent))
            .unwrap_or_else(|r| panic!("{what}: {r} ({r:?})"));
        made(&applied)
    };

    let sealed = Wall::Sealed(s.sealed.clone());
    for by in [&s.sealed_worker, &s.sealed_hive] {
        for project in [Some(&s.client_a), None] {
            for parent in [None, Some(under(by))] {
                let made = starts(&mut w, by, project, parent);
                assert_eq!(wall(&w, &made), sealed);
                assert_eq!(w.store.find::<Thread>(made.as_str()).unwrap().unwrap().project.as_ref(), Some(&s.client_a));
            }
        }
    }
    let launch_hive = w.hive(&s.launch);
    let open_worker = w.thread(Some(&s.launch), "Print quotes");
    for by in [&open_worker, &launch_hive] {
        for project in [Some(&s.launch), None] {
            for parent in [None, Some(under(by))] {
                let made = starts(&mut w, by, project, parent);
                assert_eq!(wall(&w, &made), Wall::Open);
            }
        }
    }
    let home = w.thread(None, "Setting up");
    for parent in [None, Some(under(&home))] {
        let made = starts(&mut w, &home, None, parent);
        assert_eq!(wall(&w, &made), Wall::Open);
    }

    // The member, in an open project, a sealed one and outside any.
    for (project, parent) in [(Some(&s.launch), &open_worker), (Some(&s.client_a), &s.sealed_worker), (None, &home)] {
        w.ok(w.member(), starting(project, |_| {}));
        w.ok(w.member(), starting(project, |c| c.parent = Some(under(parent))));
    }
}

/// The workspace's ask: one the hub raised, in no project and on no
/// thread.
fn workspace_ask(w: &mut World) -> AskId {
    let raised = w
        .hub(command(
            "ask.raise",
            serde_json::json!({
                "title": "Renew the domain?",
                "context": "The workspace's domain lapses at the end of the month; renewing keeps every project's links working.",
                "parts": [{ "kind": "approve", "action": "Renew the domain", "does": "Pays for another year.", "where": "The registrar", "undo": "Let it lapse next year." }],
            }),
        ))
        .unwrap_or_else(|refused| panic!("the hub raises a workspace ask: {refused:?}"));
    let ask: AskId = made(&raised);
    let row = w.store.find::<Ask>(ask.as_str()).unwrap().unwrap();
    assert_eq!((row.project, row.thread), (None, None), "the premise: the workspace's");
    ask
}

fn running_routine(w: &mut World, scope: Scope, name: &str) -> RoutineId {
    let create = RoutineCreate { id: None, scope, name: name.into(), note: String::new(), reads: None, when: RoutineWhen::Manual, does: RoutineDoes::turn("Look."), settings: RoutineSettings::default(), gate: None };
    let routine: RoutineId = made(&w.ok(w.member(), Command::RoutineCreate(create)));
    w.hub(Command::HubRunStarted(RunStart { id: None, routine: routine.clone(), asked: true, cause: None })).unwrap_or_else(|r| panic!("{name}'s run starts: {r:?}"));
    routine
}

/// `#8435` N2: the workspace's ask (no project, no thread) is open work.
/// Named in `thread.create` by work wholly inside a sealed compartment (a
/// sealed project's thread, its Hive, a sealed helper outside projects),
/// by a thread that straddles a wall, or by a sealed project's routine, it
/// reads word for word as a ghost `ask_` id, and no thread is made, in the
/// project the caller would otherwise start one in, under itself or not.
#[test]
fn sealed_work_and_straddlers_name_no_workspace_ask() {
    let mut w = World::new();
    let s = sides(&mut w);
    let ask = workspace_ask(&mut w);
    let missing: AskId = ghost("ask");
    let sealed_routine = running_routine(&mut w, Scope::Project { project: s.client_a.clone() }, "Client A sweep");

    type Start<'a> = (Option<&'a ProjectId>, Option<ThreadParent>);
    let mut callers: Vec<(String, Actor, Vec<Start>)> = Vec::new();
    for (who, by) in [("sealed worker", &s.sealed_worker), ("sealed Hive", &s.sealed_hive)] {
        callers.push((who.into(), World::agent(by), vec![(Some(&s.client_a), None), (None, None), (Some(&s.client_a), Some(under(by)))]));
    }
    callers.push(("sealed helper outside projects".into(), World::agent(&s.sealed_helper), vec![(None, Some(under(&s.sealed_helper)))]));
    for (who, by) in [("straddler", &s.straddler), ("middle straddler", &s.middle_straddler), ("two-sealed straddler", &s.two_sealed)] {
        callers.push((who.into(), World::agent(by), vec![(None, None), (None, Some(under(by)))]));
    }
    callers.push(("sealed routine".into(), Actor::Routine { routine: sealed_routine.clone() }, vec![(Some(&s.client_a), None)]));

    for (who, by, starts) in callers {
        for (project, parent) in starts {
            let what = format!("{who}, project {project:?}, parent {:?}", parent.is_some());
            let before = every_thread(&w);
            let kept = w.refused(by.clone(), starting(project, |c| {
                c.parent = parent.clone();
                c.ask = Some(ask.clone());
            }));
            let gone = w.refused(by.clone(), starting(project, |c| {
                c.parent = parent.clone();
                c.ask = Some(missing.clone());
            }));
            read_alike(&kept, ask.as_str(), &gone, missing.as_str(), &what);
            assert_eq!(nothing(&kept).kind, RowKind::Ask, "{what}");
            assert_eq!(every_thread(&w), before, "{what}: a thread was made");
        }
    }
    let row = w.store.find::<Ask>(ask.as_str()).unwrap().unwrap();
    assert_eq!((row.state, row.project, row.thread), (AskState::Open, None, None), "the workspace's ask is as it was");
}

/// `#8435` N2: the workspace's ask is refused to sealed work where a ghost
/// one is, after the checks that come before it, and ahead of those after
/// it (`#18776` m1):
/// - no earlier: an `id` the caller chose for the new thread is refused by
///   `setting::guard` (`chosen_id_refused`) before any row is read, ahead
///   of the ask check (`items_and_placement_seen` in `guard` for a thread,
///   `routine::may_act` for a routine), so both read as that refusal and
///   neither as no ask;
/// - no later: the ask check runs in `guard` or `may_act`, ahead of the
///   reducer's own checks (`run::create_thread`: a folder not given whole,
///   a ghost role), so with one of those failing both still read as no ask
///   at all, word for word, as with nothing failing.
#[test]
fn a_workspace_ask_is_refused_no_earlier_than_a_missing_one() {
    let mut w = World::new();
    let s = sides(&mut w);
    let ask = workspace_ask(&mut w);
    let (missing, no_role): (AskId, RoleId) = (ghost("ask"), ghost("rol"));
    let sealed_routine = running_routine(&mut w, Scope::Project { project: s.client_a.clone() }, "Client A sweep");
    let callers = [
        ("sealed worker", World::agent(&s.sealed_worker), Some(&s.client_a)),
        ("sealed Hive", World::agent(&s.sealed_hive), Some(&s.client_a)),
        ("sealed helper outside projects", World::agent(&s.sealed_helper), None),
        ("straddler", World::agent(&s.straddler), None),
        ("sealed routine", Actor::Routine { routine: sealed_routine }, Some(&s.client_a)),
    ];
    type Other = fn(&mut ThreadCreate, &RoleId);
    let earlier: Other = |c, _| c.id = Some(ghost("thr"));
    let later: [(&str, Other); 3] = [
        ("nothing", |_, _| {}),
        ("a folder not given whole", |c, _| c.folder = Some("relative/path".into())),
        ("a ghost role", |c, role| c.role = Some(role.clone())),
    ];
    for (who, by, project) in callers {
        let before = every_thread(&w);
        let refused = |w: &mut World, set: Other, ask: &AskId| {
            w.refused(by.clone(), starting(project, |c| {
                set(c, &no_role);
                c.ask = Some(ask.clone());
            }))
        };

        // A chosen id answers first, both alike, and never as no ask.
        let kept = refused(&mut w, earlier, &ask);
        let gone = refused(&mut w, earlier, &missing);
        assert_eq!(format!("{kept} | {kept:?}"), format!("{gone} | {gone:?}"), "{who}, with a chosen id: the workspace's ask and a ghost answered apart");
        assert_eq!(kept, Rejected::Invalid { reason: CHOSEN_ID_REFUSED.into() }, "{who}, with a chosen id: the workspace's ask answered ahead of it");
        assert_eq!(gone, Rejected::Invalid { reason: CHOSEN_ID_REFUSED.into() }, "{who}, with a chosen id: the ghost ask answered ahead of it");

        // The ask answers ahead of the reducer's own checks: no ask at all.
        for (other, set) in later {
            let kept = refused(&mut w, set, &ask);
            let gone = refused(&mut w, set, &missing);
            read_alike(&kept, ask.as_str(), &gone, missing.as_str(), &format!("{who}, with {other} failing"));
            assert_eq!(nothing(&kept).kind, RowKind::Ask, "{who}, with {other} failing");
        }
        assert_eq!(every_thread(&w), before, "{who}: a thread was made");
    }
}

/// Controls for `#8435` N2: open work names the workspace's ask in
/// `thread.create` as before: an open project's thread and Hive, a Home
/// thread, an open project's routine, the workspace's routine and the
/// member each start a thread with it.
#[test]
fn open_work_still_names_the_workspace_ask() {
    let mut w = World::new();
    let s = sides(&mut w);
    let ask = workspace_ask(&mut w);
    let open_worker = w.thread(Some(&s.launch), "Print quotes");
    let launch_hive = w.hive(&s.launch);
    let home = w.thread(None, "Setting up");
    let open_routine = running_routine(&mut w, Scope::Project { project: s.launch.clone() }, "Launch sweep");
    let workspace_routine = running_routine(&mut w, Scope::Workspace, "Night sweep");
    for (who, by, project) in [
        ("open worker", World::agent(&open_worker), Some(&s.launch)),
        ("open Hive", World::agent(&launch_hive), Some(&s.launch)),
        ("Home thread", World::agent(&home), None),
        ("open routine", Actor::Routine { routine: open_routine }, Some(&s.launch)),
        ("workspace routine", Actor::Routine { routine: workspace_routine }, None),
        ("member", w.member(), Some(&s.launch)),
        ("member, in a sealed project", w.member(), Some(&s.client_a)),
    ] {
        let made_one: ThreadId = made(&w.send(by, starting(project, |c| c.ask = Some(ask.clone()))).unwrap_or_else(|r| panic!("{who}: {r} ({r:?})")));
        let created = w.store.find::<Thread>(made_one.as_str()).unwrap().unwrap_or_else(|| panic!("{who}: the thread is there"));
        assert_eq!(created.ask, Some(ask.clone()), "{who}: the thread is not bound to the workspace's ask");
    }
}

/// `#14908 N3`: a project-less thread handed off under a sealed root (by
/// the root's helper outside projects, its folder and the paths it holds
/// that helper's own in Pill's state) is that compartment's work only
/// through its parents: one it started with no project and no parent would
/// be open work, taking its folder and paths out of the compartment. That
/// is refused, and nothing is made; under itself it starts one, which stays
/// sealed.
#[test]
fn a_sealed_handoff_outside_projects_starts_no_unparented_thread() {
    let mut w = World::new();
    let s = sides(&mut w);
    let own = format!("~/.pill/node/threads/{}", s.sealed_helper);
    let mut create = new_thread(None, "Carry on");
    create.parent = Some(ThreadParent { thread: s.sealed_helper.clone(), parent_as: ParentAs::Handoff });
    create.folder = Some(own.clone());
    create.paths = vec![own.clone()];
    let carry: ThreadId = made(&w.ok(World::agent(&s.sealed_helper), Command::ThreadCreate(create)));
    let row = w.store.find::<Thread>(carry.as_str()).unwrap().unwrap();
    assert_eq!((row.project.as_ref(), row.folder.as_deref()), (None, Some(own.as_str())), "the premise: outside projects, in the sealed root's folder");
    assert_eq!(row.parent.as_ref().map(|p| p.parent_as), Some(ParentAs::Handoff));
    assert_eq!(wall(&w, &carry), Wall::Sealed(s.sealed.clone()));

    let (before, home_before) = (every_thread(&w), home_threads(&w));
    for (what, folder, paths) in [("left as its own", None, Vec::new()), ("its folder named", Some(own.clone()), Vec::new()), ("its paths named", None, vec![own.clone()])] {
        let refused = w.refused(
            World::agent(&carry),
            starting(None, |c| {
                c.folder = folder;
                c.paths = paths;
            }),
        );
        assert!(matches!(refused, Rejected::NotAllowed { .. }), "{what}: {refused:?}");
        assert!(refused.to_string().contains("pass `parent` pointing to itself"), "{what}: {refused}");
        assert_eq!(every_thread(&w), before, "{what}: a thread was made");
        assert_eq!(home_threads(&w), home_before, "{what}: an open Home thread was made");
    }

    // Under itself it starts one, still sealed, with the folder it holds.
    let sub: ThreadId = made(&w.ok(World::agent(&carry), starting(None, |c| c.parent = Some(under(&carry)))));
    let sub_row = w.store.find::<Thread>(sub.as_str()).unwrap().unwrap();
    assert_eq!(sub_row.parent.map(|p| p.thread), Some(carry.clone()));
    assert_eq!(wall(&w, &sub), Wall::Sealed(s.sealed.clone()), "a sealed handoff's helper left the compartment");
}

/// `#14908 N3` with `#14206 R1`: a thread outside projects whose parent is
/// not in the record at all is behind a wall no one can see
/// (`Reaching::unknown_wall`): it starts no thread outside projects with no
/// parent either, so nothing it holds becomes open work.
#[test]
fn a_thread_whose_parent_is_missing_starts_no_unparented_thread() {
    let dir = std::env::temp_dir().join(format!("pill-thread-create-sealed-missing-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    {
        let mut w = World::with(pill_record::SqliteStore::open(&path).unwrap());
        let doomed = w.thread(None, "Doomed");
        let lost = helper_of(&mut w, &doomed, None, "Lost");
        let raw = rusqlite::Connection::open(&path).unwrap();
        assert_eq!(raw.execute("DELETE FROM r_thread WHERE id = ?", [doomed.as_str()]).unwrap(), 1);
        drop(raw);
        let row = w.store.find::<Thread>(lost.as_str()).unwrap().unwrap();
        let Ok(reaching) = reaching_of(&row, &Rows(&w));
        assert!(reaching.unknown_wall() && sealed_in(&reaching).is_empty(), "the premise: {reaching:?}");
        assert_eq!(wall(&w, &lost), Wall::Straddle);

        let (before, home_before) = (every_thread(&w), home_threads(&w));
        let refused = w.refused(World::agent(&lost), starting(None, |_| {}));
        assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
        assert!(refused.to_string().contains("pass `parent` pointing to itself"), "{refused}");
        assert_eq!(every_thread(&w), before, "a thread was made");
        assert_eq!(home_threads(&w), home_before, "an open Home thread was made");
        // Nor under itself, while who runs it is not known: its parent's
        // harness might, in an Isolated VM (`containment::helps_in_vm`).
        let under_itself = || starting(None, |c| c.parent = Some(under(&lost)));
        let refused = w.refused(World::agent(&lost), under_itself());
        assert!(matches!(&refused, Rejected::NotAllowed { reason } if reason == pill_proto::targets::VM_CONFINED), "{refused:?}");
        assert_eq!(every_thread(&w), before, "a thread was made");
        // Placed on a machine by the hub, under itself it starts one, which is
        // behind the same wall.
        let mac: NodeId = made(&w.ok(w.member(), Command::NodePair(NodePair { id: None, name: "MacBook Pro".into(), public_key: format!("sha256:{}", "01".repeat(32)) })));
        let raw = rusqlite::Connection::open(&path).unwrap();
        let placed = serde_json::json!({ "node": mac, "turn_node": mac }).to_string();
        assert_eq!(raw.execute("UPDATE r_thread SET body = json_patch(body, ?1) WHERE id = ?2", [placed.as_str(), lost.as_str()]).unwrap(), 1);
        drop(raw);
        let sub: ThreadId = made(&w.ok(World::agent(&lost), under_itself()));
        assert_eq!(wall(&w, &sub), Wall::Straddle);
    }
    let _ = std::fs::remove_dir_all(&dir);
}
