//! A notice gone stale is withdrawn (`notice.withdraw`), or superseded by
//! the notice that replaces it (`notice.post`'s `supersedes`): marked past,
//! with one `notice.withdrawn`, so only the latest stays in the Inbox.
//!
//! Withdrawn by the member, the hub, the thread that posted it (one that
//! only reads too), a thread that started that thread, the writing Hive of
//! that thread's project (or of the project a routine posted it in), or
//! the owner's assistant thread; never by a worker on another's notice,
//! another project's thread, a Hive that only reads, outside its own line,
//! nor any thread on the member's or the hub's. A notice across a sealed wall, either way, is no
//! notice at all. A post that supersedes is judged whole before anything is
//! written, and names the notice it may not withdraw.
//!
//! Run with `cargo test -p pill-record --test board notice_withdraw::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::RecordStore;
use serde_json::{json, Value};

fn command(name: &str, args: Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap()
}

fn post(text: &str, project: Option<&ProjectId>, supersedes: &[&NoticeId]) -> Command {
    Command::NoticePost(NoticePost {
        deliverables: Vec::new(),
        id: None,
        text: text.into(),
        key: None,
        project: project.cloned(),
        thread: None,
        supersedes: supersedes.iter().map(|id| (*id).clone()).collect(),
        links: Vec::new(),
    })
}

fn keyed(text: &str, key: &str, supersedes: &[&NoticeId]) -> Command {
    let Command::NoticePost(mut post) = post(text, None, supersedes) else { unreachable!() };
    post.key = Some(key.into());
    Command::NoticePost(post)
}

fn notice(w: &mut World, by: Actor, text: &str, project: Option<&ProjectId>) -> NoticeId {
    made(&w.ok(by, post(text, project, &[])))
}

fn withdraw(notice: &NoticeId, note: &str) -> Command {
    Command::NoticeWithdraw(NoticeWithdraw { notice: notice.clone(), note: note.into() })
}

fn past(w: &World, notice: &NoticeId) -> bool {
    w.store.find::<Notice>(notice.as_str()).unwrap().expect("the notice").past
}

fn notices_saying(w: &World, text: &str) -> usize {
    w.store.all::<Notice>().unwrap().into_iter().filter(|n| n.text == text).count()
}

fn all_withdrawn(w: &World) -> Vec<Event> {
    w.store.events_since(Revision::ZERO).unwrap().into_iter().filter(|e| e.kind == EventKind::NoticeWithdrawn).collect()
}

fn refused_as_not_allowed(refused: &Rejected) -> bool {
    matches!(refused, Rejected::NotAllowed { reason } if reason.contains("a notice is withdrawn by the thread that posted it"))
}

fn refused_as_missing(refused: &Rejected, notice: &NoticeId) -> bool {
    matches!(refused, Rejected::NotFound { row } if row.kind == RowKind::Notice && row.id == notice.as_str())
}

/// A helper `parent` starts in its project, in the project's workhorse role.
fn helper(w: &mut World, project: &ProjectId, parent: &ThreadId, title: &str) -> ThreadId {
    let workhorse = w.project_role(project, ProjectRole::Workhorse);
    made(&w.ok(World::agent(parent), command("thread.create", json!({ "project": project, "title": title, "role": workhorse, "parent": { "thread": parent, "as": "helper" } }))))
}

/// A routine of `project`, its run started.
fn running_routine(w: &mut World, project: &ProjectId, name: &str) -> RoutineId {
    let create = json!({ "scope": { "kind": "project", "project": project }, "name": name, "when": { "kind": "manual" }, "does": { "kind": "check", "name": "ci" } });
    let routine: RoutineId = made(&w.ok(w.member(), command("routine.create", create)));
    w.hub(Command::HubRunStarted(RunStart { id: None, routine: routine.clone(), asked: true, cause: None })).unwrap();
    routine
}

/// A thread withdraws its own notice once, saying why: marked past, with
/// one `notice.withdrawn` holding the note; again, done and nothing more.
/// A note of any length is taken and said whole.
#[test]
fn a_thread_withdraws_its_own_notice_once_saying_why() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Draft the release");
    let long_one = notice(&mut w, World::agent(&worker), "Draft 0 is ready.", Some(&launch));
    let long = (0..1_000).map(|n| format!("Reason {n}.")).collect::<Vec<_>>().join("\n\n");
    assert!(long.chars().count() > 10_000);
    let applied = w.ok(World::agent(&worker), withdraw(&long_one, &long));
    assert!(past(&w, &long_one));
    assert_eq!(events_of(&applied.events, EventKind::NoticeWithdrawn)[0].detail, json!({ "note": long }));

    let id = notice(&mut w, World::agent(&worker), "Draft 1 is ready.", Some(&launch));
    let applied = w.ok(World::agent(&worker), withdraw(&id, "Draft 2 replaced it."));
    assert!(matches!(applied.output, Output::Done), "{:?}", applied.output);
    assert!(past(&w, &id));
    let said = events_of(&applied.events, EventKind::NoticeWithdrawn);
    assert_eq!(said.len(), 1);
    assert_eq!(said[0].row.id, id.as_str());
    assert_eq!(said[0].detail, json!({ "note": "Draft 2 replaced it." }));

    let again = w.ok(World::agent(&worker), withdraw(&id, "Again."));
    assert!(matches!(again.output, Output::Done), "{:?}", again.output);
    assert!(events_of(&again.events, EventKind::NoticeWithdrawn).is_empty());
    assert_eq!(all_withdrawn(&w).len(), 2, "the long one and this one");

    // One already dismissed by the member is left as it is too.
    let other = notice(&mut w, World::agent(&worker), "Draft 1b is ready.", Some(&launch));
    w.ok(w.member(), Command::NoticeDismiss(NoticeDismiss { notice: other.clone() }));
    let applied = w.ok(World::agent(&worker), withdraw(&other, ""));
    assert!(events_of(&applied.events, EventKind::NoticeWithdrawn).is_empty());
}

/// Who may withdraw a notice: the poster (one that only reads too, as an
/// ask's raiser withdraws its ask), a thread that started it, its
/// project's writing Hive, the member and the hub; never a sibling worker,
/// the poster's own helper, a thread that only reads on another's notice,
/// a Hive that only reads, outside its own line, another project's thread
/// or Hive, nor a Home thread. The member's and the hub's notices are no thread's to withdraw.
#[test]
fn a_notice_is_withdrawn_by_its_poster_its_line_or_its_projects_hive() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let hive = w.hive(&launch);
    let worker = w.thread(Some(&launch), "Draft the release");
    let sibling = w.thread(Some(&launch), "Check the links");
    let under = helper(&mut w, &launch, &worker, "Proofread");
    let reader_role = w.role("Reviewer", |role| {
        role.scope = Scope::Project { project: launch.clone() };
        role.reads_only = true;
    });
    let reader = w.thread_in(&launch, &reader_role, "Review the release");
    let other = w.project("Office");
    let elsewhere = w.thread(Some(&other), "Office notes");
    let other_hive = w.hive(&other);
    let home = w.thread(None, "Errands");

    // The worker's notice: refused to every thread but its own and Hive's.
    let theirs = notice(&mut w, World::agent(&worker), "Draft 1 is ready.", Some(&launch));
    for thread in [&sibling, &under, &reader, &elsewhere, &other_hive, &home] {
        let refused = w.refused(World::agent(thread), withdraw(&theirs, ""));
        assert!(refused_as_not_allowed(&refused), "{thread}: {refused:?}");
    }
    assert!(!past(&w, &theirs));
    assert!(all_withdrawn(&w).is_empty());
    w.ok(World::agent(&hive), withdraw(&theirs, "Superseded."));
    assert!(past(&w, &theirs));

    // The helper's notice: the thread that started it withdraws it.
    let helpers = notice(&mut w, World::agent(&under), "Proofread page 1.", Some(&launch));
    let refused = w.refused(World::agent(&sibling), withdraw(&helpers, ""));
    assert!(refused_as_not_allowed(&refused), "{refused:?}");
    w.ok(World::agent(&worker), withdraw(&helpers, ""));
    assert!(past(&w, &helpers));

    // A thread that only reads withdraws its own notice, and supersedes it.
    let reviewed = notice(&mut w, World::agent(&reader), "Review 1 is posted.", Some(&launch));
    w.ok(World::agent(&reader), withdraw(&reviewed, "Review 2 replaces it."));
    assert!(past(&w, &reviewed));
    let review_2 = notice(&mut w, World::agent(&reader), "Review 2 is posted.", Some(&launch));
    w.ok(World::agent(&reader), post("Review 3 is posted.", Some(&launch), &[&review_2]));
    assert!(past(&w, &review_2));

    // A Hive that only reads withdraws a notice in its own line (it
    // started the worker, as `ask.withdraw` lets it), never one of a
    // worker another Hive discussion started.
    let planning = w.discussion(&launch, "Plan the launch");
    assert_ne!(planning, hive, "the premise: a second Hive discussion");
    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);
    let mut theirs = new_thread(Some(&launch), "Book the venue");
    theirs.role = Some(workhorse);
    let outside_line: ThreadId = made(&w.ok(World::agent(&planning), Command::ThreadCreate(theirs)));
    let hive_role = w.project_role(&launch, ProjectRole::Hive);
    let hive_reads_only = |on: bool| Command::RoleUpdate(serde_json::from_value(json!({ "role": hive_role, "reads_only": on })).unwrap());
    let draft = notice(&mut w, World::agent(&worker), "Draft 2 is ready.", Some(&launch));
    let venue = notice(&mut w, World::agent(&outside_line), "The venue is booked.", Some(&launch));
    w.ok(w.member(), hive_reads_only(true));
    let refused = w.refused(World::agent(&hive), withdraw(&venue, ""));
    assert!(refused_as_not_allowed(&refused), "{refused:?}");
    assert!(!past(&w, &venue));
    w.ok(World::agent(&hive), withdraw(&draft, "Draft 3 replaces it."));
    assert!(past(&w, &draft));
    w.ok(w.member(), hive_reads_only(false));
    w.ok(World::agent(&hive), withdraw(&venue, ""));
    assert!(past(&w, &venue));

    // The member's and the hub's: no thread's, not even the Hive's.
    let me = w.member();
    let members = notice(&mut w, me.clone(), "The launch moved.", Some(&launch));
    let hubs = notice(&mut w, Actor::Hub, "A machine went quiet.", Some(&launch));
    for id in [&members, &hubs] {
        for thread in [&hive, &worker, &home] {
            let refused = w.refused(World::agent(thread), withdraw(id, ""));
            assert!(refused_as_not_allowed(&refused), "{thread}: {refused:?}");
        }
        assert!(!past(&w, id));
    }
    w.ok(me, withdraw(&members, ""));
    w.ok(Actor::Hub, withdraw(&hubs, ""));
    assert!(past(&w, &members) && past(&w, &hubs));

    // A routine never posts a notice itself (`notice.post` is refused to
    // it): a routine's notice is one the record writes as it acts, for
    // which see `a_routines_notice_is_withdrawn_by_its_projects_writing_hive`.
    let routine = running_routine(&mut w, &launch, "Nightly");
    let refused = w.refused(Actor::Routine { routine }, post("The nightly check failed.", Some(&launch), &[]));
    assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");

    // A notice that is not there reads as one not there.
    let missing = NoticeId::parse("ntc_01JD0000000000000000000099").unwrap();
    let refused = w.refused(World::agent(&worker), withdraw(&missing, ""));
    assert!(refused_as_missing(&refused, &missing), "{refused:?}");
}

/// A notice a routine posted in its project: withdrawn by that project's
/// writing Hive; never by a worker of the project, the same Hive while it
/// only reads, nor another project's Hive.
#[test]
fn a_routines_notice_is_withdrawn_by_its_projects_writing_hive() {
    let dir = std::env::temp_dir().join(format!("pill-notice-withdraw-routine-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let mut w = World::with(pill_record::SqliteStore::open(&path).unwrap());
    let launch = w.project("Spring launch");
    let hive = w.hive(&launch);
    let worker = w.thread(Some(&launch), "Print the flyers");
    let office = w.project("Office");
    let other_hive = w.hive(&office);
    let routine = running_routine(&mut w, &launch, "Nightly print");
    // No command a routine's run may send writes a notice today, and those
    // the record writes as its run ends are the hub's: a routine's notice
    // is a row from before, seeded as written then, its poster the routine.
    let me = w.member();
    let low = notice(&mut w, me, "Paper is running low.", Some(&launch));
    let from = serde_json::to_string(&Actor::Routine { routine: routine.clone() }).unwrap();
    rusqlite::Connection::open(&path)
        .unwrap()
        .execute("UPDATE r_notice SET body = json_set(body, '$.from', json(?1)) WHERE id = ?2", rusqlite::params![from, low.as_str()])
        .unwrap();
    let row: Notice = w.store.find(low.as_str()).unwrap().expect("the notice");
    assert_eq!((&row.from, row.project.as_ref()), (&Actor::Routine { routine }, Some(&launch)), "the premise: the routine's, in the project");

    for thread in [&worker, &other_hive] {
        let refused = w.refused(World::agent(thread), withdraw(&low, ""));
        assert!(refused_as_not_allowed(&refused), "{thread}: {refused:?}");
    }
    let hive_role = w.project_role(&launch, ProjectRole::Hive);
    let hive_reads_only = |on: bool| Command::RoleUpdate(serde_json::from_value(json!({ "role": hive_role, "reads_only": on })).unwrap());
    w.ok(w.member(), hive_reads_only(true));
    let refused = w.refused(World::agent(&hive), withdraw(&low, ""));
    assert!(refused_as_not_allowed(&refused), "a Hive that only reads: {refused:?}");
    let refused = w.refused(World::agent(&hive), post("Paper is restocked.", Some(&launch), &[&low]));
    assert!(refused_as_not_allowed(&refused), "a Hive that only reads: {refused:?}");
    assert!(!past(&w, &low));
    assert!(all_withdrawn(&w).is_empty());

    w.ok(w.member(), hive_reads_only(false));
    let applied = w.ok(World::agent(&hive), withdraw(&low, "Paper is restocked."));
    assert_eq!(events_of(&applied.events, EventKind::NoticeWithdrawn).len(), 1);
    assert!(past(&w, &low));
    drop(w);
    let _ = std::fs::remove_dir_all(&dir);
}

/// A notice that supersedes others withdraws each with it, once, in one
/// step: past, one `notice.withdrawn` each naming the new notice; one
/// named twice is withdrawn once, one already past is left as it is.
#[test]
fn a_notice_withdraws_the_notices_it_supersedes_as_it_is_posted() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Draft the release");
    let by = World::agent(&worker);
    let first = notice(&mut w, by.clone(), "Stage 1 is done.", Some(&launch));
    let second = notice(&mut w, by.clone(), "Stage 2 is done.", Some(&launch));
    let gone = notice(&mut w, by.clone(), "Stage 0 is done.", Some(&launch));
    w.ok(by.clone(), withdraw(&gone, ""));
    let before = all_withdrawn(&w).len();

    let applied = w.ok(by.clone(), post("The release is delivered.", Some(&launch), &[&first, &second, &first, &gone]));
    let delivered: NoticeId = made(&applied);
    assert!(!past(&w, &delivered));
    assert!(past(&w, &first) && past(&w, &second));
    let said = events_of(&applied.events, EventKind::NoticeWithdrawn);
    let rows: Vec<&str> = said.iter().map(|e| e.row.id.as_str()).collect();
    assert_eq!(rows, vec![first.as_str(), second.as_str()]);
    for event in &said {
        assert_eq!(event.detail, json!({ "superseded_by": delivered }));
    }
    assert_eq!(events_of(&applied.events, EventKind::NoticePosted).len(), 1);
    assert_eq!(all_withdrawn(&w).len(), before + 2);

    // The Hive supersedes its worker's notice with its own.
    let hive = w.hive(&launch);
    let draft = notice(&mut w, by, "Draft 3 is ready.", Some(&launch));
    w.ok(World::agent(&hive), post("Final release notes are ready.", Some(&launch), &[&draft]));
    assert!(past(&w, &draft));
}

/// A post that names a notice it may not withdraw, or one not there, is
/// refused whole: no notice posted, none of the others withdrawn.
#[test]
fn a_post_that_supersedes_is_refused_whole_before_anything_is_written() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Draft the release");
    let sibling = w.thread(Some(&launch), "Check the links");
    let mine = notice(&mut w, World::agent(&worker), "Draft 1 is ready.", Some(&launch));
    let theirs = notice(&mut w, World::agent(&sibling), "Links are checked.", Some(&launch));
    let me = w.member();
    let members = notice(&mut w, me, "The launch moved.", Some(&launch));

    for other in [&theirs, &members] {
        let refused = w.refused(World::agent(&worker), post("Draft 2 is ready.", Some(&launch), &[&mine, other]));
        assert!(refused_as_not_allowed(&refused), "{refused:?}");
    }
    let missing = NoticeId::parse("ntc_01JD0000000000000000000099").unwrap();
    let refused = w.refused(World::agent(&worker), post("Draft 2 is ready.", Some(&launch), &[&mine, &missing]));
    assert!(refused_as_missing(&refused, &missing), "{refused:?}");

    assert_eq!(notices_saying(&w, "Draft 2 is ready."), 0, "a refused post posted a notice");
    assert!(!past(&w, &mine) && !past(&w, &theirs) && !past(&w, &members));
    assert!(all_withdrawn(&w).is_empty());
}

/// A Hive that supersedes a notice the hub posted in its project (an alert
/// about one of its threads) is refused, the reason naming that notice so
/// the Hive may leave it out: nothing posted, nothing withdrawn. Left out,
/// the post goes through.
#[test]
fn a_post_naming_a_notice_it_may_not_withdraw_is_told_which() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let hive = w.hive(&launch);
    let draft = notice(&mut w, World::agent(&hive), "Draft 1 is ready.", Some(&launch));
    let alert = notice(&mut w, Actor::Hub, "A thread went quiet.", Some(&launch));

    let refused = w.refused(World::agent(&hive), post("The release is delivered.", Some(&launch), &[&draft, &alert]));
    match &refused {
        Rejected::NotAllowed { reason } => {
            assert!(reason.starts_with(&format!("{alert}: ")), "names the notice refused: {reason}");
            assert!(!reason.contains(draft.as_str()), "names only that one: {reason}");
            assert!(reason.contains("the Hive of that thread's project") && reason.contains("never by another thread when the member or the hub posted it"), "{reason}");
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(notices_saying(&w, "The release is delivered."), 0);
    assert!(!past(&w, &draft) && !past(&w, &alert));
    assert!(all_withdrawn(&w).is_empty());

    w.ok(World::agent(&hive), post("The release is delivered.", Some(&launch), &[&draft]));
    assert!(past(&w, &draft) && !past(&w, &alert));
}

/// A repeat by key is dropped before anything it supersedes is touched.
#[test]
fn a_repeat_by_key_supersedes_nothing() {
    let mut w = World::new();
    let worker = w.thread(None, "Errands");
    let by = World::agent(&worker);
    made::<NoticeId>(&w.ok(by.clone(), keyed("The parcel came.", "parcel", &[])));
    let other: NoticeId = made(&w.ok(by.clone(), keyed("The bill is due.", "bill", &[])));
    let applied = w.ok(by, keyed("The parcel came again.", "parcel", &[&other]));
    assert!(matches!(applied.output, Output::Skipped { .. }), "{:?}", applied.output);
    assert!(!past(&w, &other));
    assert!(all_withdrawn(&w).is_empty());
    assert_eq!(notices_saying(&w, "The parcel came again."), 0);
}

/// At most 32 notices are named in `supersedes`: more is refused, nothing
/// posted, before any is read.
#[test]
fn a_notice_supersedes_at_most_thirty_two() {
    let mut w = World::new();
    let worker = w.thread(None, "Errands");
    let by = World::agent(&worker);
    let old = notice(&mut w, by.clone(), "Stage 1.", None);
    assert_eq!(NOTICE_SUPERSEDES_MOST, 32);
    let over: Vec<&NoticeId> = std::iter::repeat_n(&old, NOTICE_SUPERSEDES_MOST + 1).collect();
    let refused = w.refused(by.clone(), post("Too many.", None, &over));
    assert!(matches!(&refused, Rejected::Invalid { reason } if reason.contains("32")), "{refused:?}");
    assert_eq!(notices_saying(&w, "Too many."), 0);
    assert!(!past(&w, &old));

    let most: Vec<&NoticeId> = std::iter::repeat_n(&old, NOTICE_SUPERSEDES_MOST).collect();
    let applied = w.ok(by, post("Just enough.", None, &most));
    assert_eq!(events_of(&applied.events, EventKind::NoticeWithdrawn).len(), 1, "named 32 times, withdrawn once");
    assert!(past(&w, &old));
}

/// Across a sealed wall, either way, a notice is no notice at all: to
/// `notice.withdraw` and to `notice.post`'s `supersedes` alike, word for
/// word as one not there, before who may withdraw it is asked, and with
/// no notice posted.
#[test]
fn a_notice_across_a_sealed_wall_is_withdrawn_or_superseded_by_no_one_on_the_other_side() {
    let mut w = World::new();
    let client = w.project("Client A");
    let vault: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Vault".into(), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: client.clone(), compartment: Some(vault) }));
    let office = w.project("Office");
    let inside_hive = w.hive(&client);
    let inside = w.thread(Some(&client), "Clause 9");
    let outside_hive = w.hive(&office);
    let outside = w.thread(Some(&office), "Office notes");

    let sealed = notice(&mut w, World::agent(&inside), "Clause 9 is drafted.", Some(&client));
    let open = notice(&mut w, World::agent(&outside), "The office is tidy.", Some(&office));
    let me = w.member();
    let members_sealed = notice(&mut w, me, "Client A called.", Some(&client));

    // Out of the vault, into it: as no notice, to the Hive and a worker.
    for thread in [&outside, &outside_hive] {
        for id in [&sealed, &members_sealed] {
            let refused = w.refused(World::agent(thread), withdraw(id, ""));
            assert!(refused_as_missing(&refused, id), "{thread}: {refused:?}");
            let refused = w.refused(World::agent(thread), post("Office wrap-up.", Some(&office), &[id]));
            assert!(refused_as_missing(&refused, id), "{thread}: {refused:?}");
        }
    }
    // Out of the vault, from inside it: the same.
    for thread in [&inside, &inside_hive] {
        let refused = w.refused(World::agent(thread), withdraw(&open, ""));
        assert!(refused_as_missing(&refused, &open), "{thread}: {refused:?}");
        let refused = w.refused(World::agent(thread), post("Client wrap-up.", Some(&client), &[&sealed, &open]));
        assert!(refused_as_missing(&refused, &open), "{thread}: {refused:?}");
    }
    assert_eq!(notices_saying(&w, "Office wrap-up.") + notices_saying(&w, "Client wrap-up."), 0);
    assert!(!past(&w, &sealed) && !past(&w, &open) && !past(&w, &members_sealed));
    assert!(all_withdrawn(&w).is_empty());

    // More than the cap, every one of them sealed: refused on its length
    // before any is read, so as too many and never as no notice.
    let over: Vec<&NoticeId> = std::iter::repeat_n(&sealed, NOTICE_SUPERSEDES_MOST + 1).collect();
    for thread in [&outside, &outside_hive] {
        let refused = w.refused(World::agent(thread), post("Office wrap-up.", Some(&office), &over));
        assert!(matches!(&refused, Rejected::Invalid { reason } if reason.contains("32")), "{thread}: {refused:?}");
    }
    assert_eq!(notices_saying(&w, "Office wrap-up."), 0);

    // On its own side, its Hive withdraws it as before.
    w.ok(World::agent(&inside_hive), post("Client wrap-up.", Some(&client), &[&sealed]));
    assert!(past(&w, &sealed));
}

/// A notice the record writes itself, though a thread's command set it off
/// (a project's paper running low as a worker takes it), is the hub's:
/// never the worker's nor its Hive's to withdraw or supersede, and aged
/// out after a week as the hub's own are.
#[test]
fn a_notice_the_record_writes_is_the_hubs_whoever_set_it_off() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "The print run");
    let paper: ResourceId = made(&w.ok(
        w.member(),
        Command::ResourceAdd(ResourceAdd {
            id: None,
            name: "Paper".into(),
            at_once: 1,
            stock: Some(Stock { amount: 10, unit: "reams".into(), low: Some(3) }),
            reach: Some(Reach { projects: ProjectReach::Only { projects: vec![launch.clone()] }, ..Reach::everywhere() }),
        }),
    ));
    let take = w.ok(World::agent(&worker), Command::ResourceTake(ResourceTake { resource: paper, by: None, lease: None, amount: Some(8) }));
    let posted = events_of(&take.events, EventKind::NoticePosted);
    assert_eq!(posted.len(), 1, "{:?}", take.events);
    let low = NoticeId::parse(&posted[0].row.id).unwrap();
    let notice: Notice = w.store.find(low.as_str()).unwrap().expect("the notice");
    assert_eq!(notice.text, "Paper is running low");
    assert_eq!(notice.from, Actor::Hub, "the hub's, not the taker's");

    let hive = w.hive(&launch);
    for by in [&worker, &hive] {
        let refused = w.refused(World::agent(by), withdraw(&low, ""));
        assert!(refused_as_not_allowed(&refused), "{refused:?}");
        let refused = w.refused(World::agent(by), post("Paper is restocked.", Some(&launch), &[&low]));
        assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
    }
    assert!(!past(&w, &low));

    w.pass(7 * DAY);
    let aged: Vec<String> = events_of(&w.tick(), EventKind::NoticeAged).iter().map(|e| e.row.id.clone()).collect();
    assert_eq!(aged, vec![low.to_string()]);
    assert!(past(&w, &low));
}

/// A notice that is not there is refused as missing before its note is
/// read, so an over-long note says nothing of whether a notice exists.
#[test]
fn a_missing_notice_is_refused_as_missing_whatever_its_note() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "The print run");
    let gone = NoticeId::parse("ntc_01JD0000000000000000000096").unwrap();
    let refused = w.refused(World::agent(&worker), withdraw(&gone, &"x".repeat(2_000)));
    assert!(refused_as_missing(&refused, &gone), "{refused:?}");
}
