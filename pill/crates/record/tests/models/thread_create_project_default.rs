//! `thread.create` with `project` left out: a thread of a project starts
//! its thread in that project; the member, the hub and a thread outside
//! any project start one outside any project. A project's role named with
//! no project, or with another project, is refused in words that say which.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

fn thread(w: &World, id: &ThreadId) -> Thread {
    w.store.find::<Thread>(id.as_str()).unwrap().unwrap()
}

fn invalid_reason(rejected: &Rejected) -> String {
    match rejected {
        Rejected::Invalid { reason } => reason.clone(),
        other => panic!("refused as invalid, not {other:?}"),
    }
}

/// (a) Hive names one of its own project's roles and leaves `project` out:
/// the thread is in Hive's project, in that role.
#[test]
fn a_project_thread_naming_its_own_role_starts_in_its_project() {
    let mut w = World::new();
    let project = w.project("Release");
    let hive = w.hive(&project);
    let workhorse = w.project_role(&project, ProjectRole::Workhorse);
    let mut create = new_thread(None, "Worker");
    create.role = Some(workhorse.clone());
    let made_id: ThreadId = made(&w.ok(World::agent(&hive), Command::ThreadCreate(create)));
    let row = thread(&w, &made_id);
    assert_eq!(row.project.as_ref(), Some(&project));
    assert_eq!(row.role.as_ref(), Some(&workhorse));

    // Its outcomes are its project's: they are checked against the project
    // it defaulted to.
    let outcome = w.outcome(&project, "Ship it");
    let mut create = new_thread(None, "On an outcome");
    create.role = Some(workhorse.clone());
    create.outcomes = vec![outcome.clone()];
    let on: ThreadId = made(&w.ok(World::agent(&hive), Command::ThreadCreate(create)));
    assert_eq!(thread(&w, &on).project.as_ref(), Some(&project));
    assert_eq!(thread(&w, &on).outcomes, vec![outcome.clone()]);

    // The live failure's shape: Hive files an item on an outcome and starts
    // its helper on it in the project's Workhorse role, with `parent`,
    // `outcomes` and `claim_item`, leaving `project` out. The thread is in
    // the project, under Hive, and holds the item.
    let mut file = item_under(&outcome, "Write the notes");
    file.holder = Some(Holder::Agent { role: Some(workhorse.clone()) });
    let (task, _) = w.file(World::agent(&hive), file);
    let mut create = new_thread(None, "Dispatched");
    create.role = Some(workhorse.clone());
    create.parent = Some(ThreadParent { thread: hive.clone(), parent_as: ParentAs::Helper });
    create.outcomes = vec![outcome.clone()];
    create.claim_item = Some(task.clone());
    let dispatched: ThreadId = made(&w.ok(World::agent(&hive), Command::ThreadCreate(create)));
    let row = thread(&w, &dispatched);
    assert_eq!(row.project.as_ref(), Some(&project));
    assert_eq!(row.role.as_ref(), Some(&workhorse));
    assert_eq!(row.parent.as_ref().map(|p| &p.thread), Some(&hive));
    assert_eq!(row.outcomes, vec![outcome.clone()]);
    assert_eq!(w.item(&task).claim.map(|c| c.thread), Some(dispatched));

    // A worker, too, in its own role.
    let worker = w.thread(Some(&project), "A worker");
    let mut create = new_thread(None, "Its helper");
    create.role = Some(workhorse.clone());
    let helper: ThreadId = made(&w.ok(World::agent(&worker), Command::ThreadCreate(create)));
    assert_eq!(thread(&w, &helper).project.as_ref(), Some(&project));
    assert_eq!(thread(&w, &helper).role.as_ref(), Some(&workhorse));
}

/// (b) A project's thread names neither `project` nor `role`: Hive's is in
/// the project's Workhorse role, a worker's in its own, both in the project.
#[test]
fn a_project_thread_naming_neither_starts_in_its_project() {
    let mut w = World::new();
    let project = w.project("Release");
    let hive = w.hive(&project);
    let workhorse = w.project_role(&project, ProjectRole::Workhorse);

    let by_hive: ThreadId = made(&w.ok(World::agent(&hive), Command::ThreadCreate(new_thread(None, "From Hive"))));
    assert_eq!(thread(&w, &by_hive).project.as_ref(), Some(&project));
    assert_eq!(thread(&w, &by_hive).role.as_ref(), Some(&workhorse), "Hive's thread does the work, never another discussion");

    let worker = w.thread(Some(&project), "A worker");
    let by_worker: ThreadId = made(&w.ok(World::agent(&worker), Command::ThreadCreate(new_thread(None, "From a worker"))));
    assert_eq!(thread(&w, &by_worker).project.as_ref(), Some(&project));
    assert_eq!(thread(&w, &by_worker).role.as_ref(), Some(&workhorse));
}

/// (c) The member, and the hub, leaving `project` out start a thread
/// outside any project, with no role. The member names no role at all; the
/// hub naming a project's role with no project is told to pass it.
#[test]
fn the_member_and_the_hub_leaving_project_out_stay_outside_any() {
    let mut w = World::new();
    let project = w.project("Release");
    let workhorse = w.project_role(&project, ProjectRole::Workhorse);

    let home: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(new_thread(None, "At home"))));
    assert_eq!(thread(&w, &home).project, None);
    assert_eq!(thread(&w, &home).role, None);

    // The hub, with an origin and no role, leaving `project` out: outside
    // any project too.
    let mut by_hub = new_thread(None, "From the hub");
    by_hub.origin = Some(ThreadOrigin::Member { member: w.owner.clone() });
    let hub_made: ThreadId = made(&w.hub(Command::ThreadCreate(by_hub)).unwrap());
    assert_eq!(thread(&w, &hub_made).project, None);
    assert_eq!(thread(&w, &hub_made).role, None);

    // The member names no role, a project's or any.
    let mut create = new_thread(None, "In a role");
    create.role = Some(workhorse.clone());
    let reason = invalid_reason(&w.refused(w.member(), Command::ThreadCreate(create.clone())));
    assert!(reason.contains("a member names no role"), "{reason}");

    // The hub may name a role: a project's, with no project, is refused
    // saying to pass its project, never that it is another project's.
    let reason = invalid_reason(&w.hub(Command::ThreadCreate(create)).unwrap_err());
    assert!(reason.contains(&format!("role {workhorse} is scoped to a project; pass its project")), "{reason}");
    assert!(reason.contains(project.as_str()), "{reason}");
    assert!(!reason.contains("belongs to another project"), "{reason}");
}

/// (d) A project's thread naming another project's role is still refused:
/// left out, `project` is its own, and the role is not that project's.
#[test]
fn a_project_thread_naming_another_projects_role_is_refused() {
    let mut w = World::new();
    let ours = w.project("Ours");
    let theirs = w.project("Theirs");
    let hive = w.hive(&ours);
    let their_workhorse = w.project_role(&theirs, ProjectRole::Workhorse);

    let mut create = new_thread(None, "Across");
    create.role = Some(their_workhorse.clone());
    let reason = invalid_reason(&w.refused(World::agent(&hive), Command::ThreadCreate(create.clone())));
    assert!(reason.contains(&format!("role {their_workhorse} belongs to another project")), "{reason}");

    // Naming its own project changes nothing.
    create.project = Some(ours.clone());
    let reason = invalid_reason(&w.refused(World::agent(&hive), Command::ThreadCreate(create.clone())));
    assert!(reason.contains("belongs to another project"), "{reason}");

    // Naming the other project is still starting a thread outside its own.
    create.project = Some(theirs.clone());
    let reason = invalid_reason(&w.refused(World::agent(&hive), Command::ThreadCreate(create)));
    assert!(reason.contains("a thread starts threads in its own project"), "{reason}");
}

/// (e) A thread outside any project leaving `project` out starts one
/// outside any project too; naming a project's role there is refused,
/// pointing at `discussion_create` and naming no project.
#[test]
fn a_projectless_thread_leaving_project_out_stays_projectless() {
    let mut w = World::new();
    let project = w.project("Release");
    let workhorse = w.project_role(&project, ProjectRole::Workhorse);
    let home = w.thread(None, "At home");

    let child: ThreadId = made(&w.ok(World::agent(&home), Command::ThreadCreate(new_thread(None, "Its helper"))));
    assert_eq!(thread(&w, &child).project, None);
    assert_eq!(thread(&w, &child).role, None);

    let mut create = new_thread(None, "In a project's role");
    create.role = Some(workhorse.clone());
    let reason = invalid_reason(&w.refused(World::agent(&home), Command::ThreadCreate(create)));
    assert!(reason.contains(&format!("role {workhorse} belongs to a project")), "{reason}");
    assert!(reason.contains("`discussion_create`"), "{reason}");
    // No retry that cannot work, and no project's id handed to a thread
    // outside it.
    assert!(!reason.contains("pass its project"), "{reason}");
    assert!(!reason.contains("prj_") && !reason.contains(project.as_str()), "{reason}");
}
