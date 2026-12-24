//! A thread's notice posted to a thread in a sealed compartment it is
//! outside is refused exactly as one posted to a thread that is not there:
//! `setting::guard` answers both as no thread, before the notice's own
//! checks, so naming a sealed thread's id never tells the poster it is
//! there, and nothing is posted that would set off the sealed project's
//! routines. A thread counts as sealed when any side of it (itself, a
//! parent or its root) is, so a helper outside projects under a sealed
//! root and a straddler (an open project's helper under a sealed root) are
//! kept too, and a straddler sees no thread at all, sealed or open. The
//! wall holds both ways (`sees_thread`): a thread with a side in a sealed
//! compartment, wholly inside it or straddling, is refused an open thread
//! (and a Home thread) as no thread too, so sealed work never posts into
//! open work. Its own thread and a thread of the same sealed compartment
//! it is wholly inside are still posted to, as is any thread outside every
//! sealed compartment from open work.
//!
//! Follow-up of Review 1 #5319 (`itm_01M9G33VBK4SEZKZW1NM54V6EA`);
//! two-way since `#7457` Lead 3 / `#7504` m4 (`itm_01M9JTAMVTMGESYW7CDBD6MRFY`).
//!
//! Run with `cargo test -p pill-record --test board sealed_notice_thread_target::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

const GHOST: &str = "thr_01JD0000000000000000000000";

fn seal(w: &mut World, projects: &[&ProjectId], name: &str) {
    let vault: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: name.into(), sealed: true })));
    for project in projects {
        w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: (*project).clone(), compartment: Some(vault.clone()) }));
    }
}

fn notice(text: &str, project: Option<&ProjectId>, thread: &ThreadId) -> Command {
    Command::NoticePost(NoticePost { deliverables: Vec::new(), links: Vec::new(), id: None, text: text.into(), key: None, project: project.cloned(), thread: Some(thread.clone()), supersedes: Vec::new() })
}

/// The refusal reads as no thread, naming the id it was given, and reads
/// word for word as the one for a thread that is not there.
fn read_alike(kept: &Rejected, kept_id: &ThreadId, missing: &Rejected, missing_id: &ThreadId, what: &str) {
    for (refused, id) in [(kept, kept_id), (missing, missing_id)] {
        match refused {
            Rejected::NotFound { row } => {
                assert_eq!(row.kind, RowKind::Thread, "{what}: {refused:?}");
                assert_eq!(row.id, id.as_str(), "{what}: the refusal names another row than the one given");
            }
            other => panic!("{what}: refused as {other:?}, not as no thread"),
        }
    }
    assert_eq!(
        format!("{kept} | {kept:?}").replace(kept_id.as_str(), "<id>"),
        format!("{missing} | {missing:?}").replace(missing_id.as_str(), "<id>"),
        "{what}: a sealed thread and a missing one read apart"
    );
}

/// A helper of `root`, started by the member, in `project` or outside any.
/// One in a project is a discussion with its Hive role, so a test makes
/// that project's Hive (`World::hive`) and threads before it, or the
/// straddler would be taken for the Hive.
fn helper_of(w: &mut World, root: &ThreadId, project: Option<&ProjectId>, title: &str) -> ThreadId {
    let mut create = new_thread(project, title);
    create.parent = Some(ThreadParent { thread: root.clone(), parent_as: ParentAs::Helper });
    made(&w.ok(w.member(), Command::ThreadCreate(create)))
}

/// Each poster's notice to `kept` is refused word for word as its notice
/// to a ghost `thr_` id, and nothing lands on `kept`.
fn all_read_alike(w: &mut World, posters: &[(&str, &ThreadId)], kept: &ThreadId, what: &str) {
    let ghost: ThreadId = GHOST.parse().unwrap();
    let before = notices_to(w, kept);
    for (who, by) in posters {
        let refused = w.refused(World::agent(by), notice("Peek.", None, kept));
        let gone = w.refused(World::agent(by), notice("Peek.", None, &ghost));
        read_alike(&refused, kept, &gone, &ghost, &format!("{what}, from {who}"));
    }
    assert_eq!(notices_to(w, kept), before, "{what}: nothing was posted to it");
}

fn notices_to(w: &World, thread: &ThreadId) -> usize {
    w.store.all::<Notice>().unwrap().into_iter().filter(|n| n.thread.as_ref() == Some(thread)).count()
}

fn posted(applied: &Applied) -> u64 {
    assert!(matches!(applied.output, Output::Created { .. }), "{:?}", applied.output);
    applied.events.iter().find(|e| e.kind == EventKind::NoticePosted).expect("notice.posted").seq
}

fn on_notice(w: &mut World, scope: Scope, name: &str) -> RoutineId {
    let when = RoutineWhen::On { event: "notice.posted".into(), filter: None, debounce_ms: Some(1_000), coalesce: true };
    let create = RoutineCreate { id: None, scope, name: name.into(), note: String::new(), reads: None, when, does: RoutineDoes::turn("Look."), settings: RoutineSettings::default(), gate: None };
    made(&w.ok(w.member(), Command::RoutineCreate(create)))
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

struct Walls {
    client_a: ProjectId,
    client_b: ProjectId,
    rival: ProjectId,
    launch: ProjectId,
}

/// Client A and Client B share one sealed compartment; Rival sits in
/// another sealed one; Spring launch is open.
fn walls(w: &mut World) -> Walls {
    let client_a = w.project("Client A");
    let client_b = w.project("Client B");
    seal(w, &[&client_a, &client_b], "Clients");
    let rival = w.project("Rival");
    seal(w, &[&rival], "Rival");
    let launch = w.project("Spring launch");
    Walls { client_a, client_b, rival, launch }
}

/// A Home thread, an open project's worker and Hive, and a thread of
/// another sealed compartment each get the same answer for a sealed
/// thread's id as for a ghost `thr_` id, with valid text or an empty one,
/// with or without a project named; nothing is posted to the sealed thread.
#[test]
fn a_sealed_thread_and_a_missing_one_read_alike_to_a_notice() {
    let mut w = World::new();
    let Walls { client_a, rival, launch, .. } = walls(&mut w);
    let secret = w.thread(Some(&client_a), "Clause 9");
    let ghost: ThreadId = GHOST.parse().unwrap();
    let home = w.thread(None, "Setting up");
    let worker = w.thread(Some(&launch), "Print quotes");
    let hive = w.hive(&launch);
    let other_vault = w.thread(Some(&rival), "Rival notes");

    for (who, by, own) in [("home", &home, None), ("worker", &worker, Some(&launch)), ("hive", &hive, Some(&launch)), ("another vault", &other_vault, Some(&rival))] {
        for text in ["Peek.", ""] {
            for project in std::iter::once(None).chain(own.map(Some)) {
                let what = format!("{who}, text {text:?}, project {project:?}");
                let kept = w.refused(World::agent(by), notice(text, project, &secret));
                let gone = w.refused(World::agent(by), notice(text, project, &ghost));
                read_alike(&kept, &secret, &gone, &ghost, &what);
            }
        }
    }
    assert_eq!(notices_to(&w, &secret), 0, "nothing was posted to the sealed thread");
}

/// What the refusal keeps from happening: a notice on a sealed thread sets
/// off that sealed project's routines. The member's notice does (the
/// control); a Home thread's and an open project's thread's are refused
/// before any event is written, so there is nothing to set it off.
#[test]
fn an_outside_posters_notice_never_sets_off_a_sealed_projects_routine() {
    let mut w = World::new();
    let Walls { client_a, launch, .. } = walls(&mut w);
    let secret = w.thread(Some(&client_a), "Clause 9");
    let home = w.thread(None, "Setting up");
    let worker = w.thread(Some(&launch), "Print quotes");
    let sealed_routine = on_notice(&mut w, Scope::Project { project: client_a.clone() }, "Client A watch");

    // Control: the member may post to the sealed thread, and that notice
    // sets off the sealed project's routine.
    let by_member = posted(&w.ok(w.member(), notice("Signed.", None, &secret)));
    let ran = set_off(&mut w, &sealed_routine, by_member).expect("the member's notice sets it off");
    assert!(matches!(ran.output, Output::Created { .. }), "{:?}", ran.output);
    assert_eq!(notices_to(&w, &secret), 1);

    for (who, by) in [("home", &home), ("worker", &worker)] {
        let before = w.store.all::<Notice>().unwrap().len();
        let refused = w.send(World::agent(by), notice("Peek.", None, &secret));
        assert!(matches!(&refused, Err(Rejected::NotFound { row }) if row.kind == RowKind::Thread && row.id == secret.as_str()), "{who}: {refused:?}");
        assert_eq!(w.store.all::<Notice>().unwrap().len(), before, "{who}: no notice was posted");
    }
    assert_eq!(notices_to(&w, &secret), 1, "only the member's notice is on the sealed thread");
}

/// Legitimate posters still post: a thread to itself, a thread of the
/// same sealed compartment to a sealed thread, open threads to each other
/// and from Home, and the member anywhere. A sealed thread to an open one
/// is not among them any more
/// (`sealed_and_straddling_posters_are_refused_an_open_thread`).
#[test]
fn posters_that_may_see_the_thread_still_post_to_it() {
    let mut w = World::new();
    let Walls { client_a, client_b, launch, .. } = walls(&mut w);
    let secret = w.thread(Some(&client_a), "Clause 9");
    let sibling = w.thread(Some(&client_b), "Client B notes");
    let client_hive = w.hive(&client_a);
    let home = w.thread(None, "Setting up");
    let worker = w.thread(Some(&launch), "Print quotes");
    let writer = w.thread(Some(&launch), "The announcement");

    let cases: [(&str, Actor, Option<&ProjectId>, &ThreadId); 8] = [
        ("sealed thread, to itself", World::agent(&secret), None, &secret),
        ("sealed thread, to itself in its project", World::agent(&secret), Some(&client_a), &secret),
        ("its own Hive", World::agent(&client_hive), Some(&client_a), &secret),
        ("same compartment, other project", World::agent(&sibling), None, &secret),
        ("open worker, to an open thread", World::agent(&worker), Some(&launch), &writer),
        ("home, to an open thread", World::agent(&home), None, &writer),
        ("open worker, to a Home thread", World::agent(&worker), None, &home),
        ("member, to a sealed thread", w.member(), Some(&client_a), &secret),
    ];
    for (what, by, project, target) in cases {
        let applied = w.send(by, notice(what, project, target)).unwrap_or_else(|refused| panic!("{what}: refused as {refused:?}"));
        posted(&applied);
    }
    assert_eq!(notices_to(&w, &secret), 5);
    assert_eq!(notices_to(&w, &writer), 2);
    assert_eq!(notices_to(&w, &home), 1);
}

/// The other way across the wall: a thread wholly inside a sealed
/// compartment, its Hive, a helper outside projects under it, and a
/// straddler (an open project's helper under a sealed root, naming a
/// thread of its own open project) are each refused an open thread and a
/// Home thread word for word as a ghost `thr_` id. Nothing is posted, so
/// neither the open project's routine nor the workspace's is set off.
/// Before, `notice_thread_seen` let any thread with no sealed side through
/// (`!theirs.sealed() || ...`): sealed words into open work.
#[test]
fn sealed_and_straddling_posters_are_refused_an_open_thread() {
    let mut w = World::new();
    let Walls { client_a, launch, .. } = walls(&mut w);
    let open_hive = w.hive(&launch);
    let writer = w.thread(Some(&launch), "The announcement");
    let home = w.thread(None, "Setting up");
    let secret = w.thread(Some(&client_a), "Clause 9");
    let client_hive = w.hive(&client_a);
    let helper = helper_of(&mut w, &secret, None, "Looks a thing up");
    let straddler = helper_of(&mut w, &secret, Some(&launch), "Straddles");
    let in_launch = on_notice(&mut w, Scope::Project { project: launch.clone() }, "Launch watch");
    let everywhere = on_notice(&mut w, Scope::Workspace, "Everywhere");
    let posters = [("sealed thread", &secret), ("its sealed Hive", &client_hive), ("a helper outside projects under it", &helper), ("a straddler", &straddler)];
    let all_before = w.store.all::<Notice>().unwrap().len();
    for (what, target) in [("an open thread", &writer), ("an open Hive", &open_hive), ("a Home thread", &home)] {
        all_read_alike(&mut w, &posters, target, what);
    }
    assert_eq!(w.store.all::<Notice>().unwrap().len(), all_before, "no notice was posted anywhere");
    assert!(w.store.all::<Run>().unwrap().is_empty(), "no routine ran");

    // Control: the open project's own thread posts to it, and that notice
    // sets off both routines.
    let by_open = posted(&w.ok(World::agent(&open_hive), notice("Ready.", None, &writer)));
    for routine in [&in_launch, &everywhere] {
        let ran = set_off(&mut w, routine, by_open).expect("an open thread's notice sets it off");
        assert!(matches!(ran.output, Output::Created { .. }), "{:?}", ran.output);
    }
}

/// A helper outside projects under a sealed root is sealed by its root:
/// Home, an open project's worker and Hive, and a thread of another sealed
/// compartment are told no more of it than of a ghost id. Its sealed root
/// and a thread of the same compartment still post to it.
#[test]
fn a_projectless_helper_under_a_sealed_root_reads_as_missing_from_outside() {
    let mut w = World::new();
    let Walls { client_a, client_b, rival, launch } = walls(&mut w);
    let root = w.thread(Some(&client_a), "Client A audit");
    let helper = helper_of(&mut w, &root, None, "Looks a thing up");
    let sibling = w.thread(Some(&client_b), "Client B notes");
    let home = w.thread(None, "Setting up");
    let worker = w.thread(Some(&launch), "Print quotes");
    let hive = w.hive(&launch);
    let other_vault = w.thread(Some(&rival), "Rival notes");

    all_read_alike(
        &mut w,
        &[("home", &home), ("open worker", &worker), ("open hive", &hive), ("another vault", &other_vault)],
        &helper,
        "a helper outside projects under a sealed root",
    );

    for (who, by) in [("its sealed root", &root), ("same compartment", &sibling)] {
        let applied = w.send(World::agent(by), notice(who, None, &helper)).unwrap_or_else(|refused| panic!("{who}: refused as {refused:?}"));
        posted(&applied);
    }
    assert_eq!(notices_to(&w, &helper), 2);
}

/// A straddler (an open project's helper under a sealed root) is sealed by
/// its root, so open threads, its own open project's among them, are told
/// no more of it than of a ghost id; and it is wholly inside no
/// compartment, so its sealed root and that compartment's other threads
/// are refused alike too.
#[test]
fn a_straddler_reads_as_missing_to_open_threads_and_to_its_sealed_root() {
    let mut w = World::new();
    let Walls { client_a, client_b, launch, .. } = walls(&mut w);
    let root = w.thread(Some(&client_a), "Client A audit");
    let sibling = w.thread(Some(&client_b), "Client B notes");
    let home = w.thread(None, "Setting up");
    let hive = w.hive(&launch);
    let worker = w.thread(Some(&launch), "Print quotes");
    let straddler = helper_of(&mut w, &root, Some(&launch), "Straddles");
    assert_eq!(w.hive(&launch), hive, "the open project's Hive is not the straddler");

    all_read_alike(
        &mut w,
        &[("home", &home), ("its open project's worker", &worker), ("its open project's hive", &hive), ("its sealed root", &root), ("same compartment", &sibling)],
        &straddler,
        "a straddler",
    );
}

/// A straddler posts to itself (its own thread is always its own) but is
/// refused its sealed root as no thread, alike with a ghost id: it sees no
/// sealed thread, so it bridges nothing. It sees no project's work either,
/// its own project's included (`setting::straddles`), so a note to itself
/// that names its own project reads as one naming a missing project.
#[test]
fn a_straddler_posts_to_itself_but_not_to_its_sealed_root() {
    let mut w = World::new();
    let Walls { client_a, launch, .. } = walls(&mut w);
    let root = w.thread(Some(&client_a), "Client A audit");
    let straddler = helper_of(&mut w, &root, Some(&launch), "Straddles");

    let applied = w.send(World::agent(&straddler), notice("Note to self.", None, &straddler)).unwrap_or_else(|refused| panic!("to itself: refused as {refused:?}"));
    posted(&applied);
    assert_eq!(notices_to(&w, &straddler), 1);

    let no_project: ProjectId = "prj_01JD0000000000000000000000".parse().unwrap();
    let kept = w.refused(World::agent(&straddler), notice("Note to self.", Some(&launch), &straddler));
    let gone = w.refused(World::agent(&straddler), notice("Note to self.", Some(&no_project), &straddler));
    for (refused, id) in [(&kept, &launch), (&gone, &no_project)] {
        assert!(matches!(refused, Rejected::NotFound { row } if row.kind == RowKind::Project && row.id == id.as_str()), "to itself, naming {id}: {refused:?}");
    }
    assert_eq!(
        format!("{kept} | {kept:?}").replace(launch.as_str(), "<id>"),
        format!("{gone} | {gone:?}").replace(no_project.as_str(), "<id>"),
        "its own project and a missing one read apart"
    );
    assert_eq!(notices_to(&w, &straddler), 1, "nothing more was posted");

    all_read_alike(&mut w, &[("the straddler", &straddler)], &root, "its sealed root");
}
