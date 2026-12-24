//! A `notice.post` key is the poster's own.
//!
//! A repeat by the same poster is dropped, but no thread can learn from
//! `Skipped` whether the hub or another poster used a key. A thread also
//! can't take a key first and stop the hub's notice. The hub's
//! `stuck:{thread}:{turn}` notice about a thread in a sealed project stays
//! unseen by threads outside it, and it is posted even if one of them
//! posted that key first.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::SqliteStore;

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

fn post(text: &str, key: &str, thread: Option<&ThreadId>) -> Command {
    Command::NoticePost(NoticePost {
        deliverables: Vec::new(),
        id: None,
        text: text.into(),
        key: Some(key.to_owned()),
        project: None,
        thread: thread.cloned(),
        supersedes: Vec::new(),
        links: Vec::new(),
    })
}

fn is_created(applied: &Applied) -> bool {
    matches!(applied.output, Output::Created { .. })
}

fn is_skipped(applied: &Applied) -> bool {
    matches!(applied.output, Output::Skipped { .. })
}

fn notice(w: &World, applied: &Applied) -> Notice {
    let id: NoticeId = made(applied);
    w.store.find(id.as_str()).unwrap().expect("the notice is in the record")
}

/// The hub posts `stuck:{sealed}:1` about a thread in a sealed project.
/// A thread outside it posts the same key, and then a turn's key the hub
/// hasn't used yet. Both are created, so `Skipped` reveals nothing. When
/// the hub posts the second key, its notice is created anyway, and a hub
/// repeat is still dropped.
#[test]
fn an_outside_thread_neither_learns_of_nor_blocks_the_hubs_notice_about_a_sealed_thread() {
    let mut w = World::new();
    let vault = sealed_project(&mut w, "Client vault");
    let sealed = w.thread(Some(&vault), "Client's books");
    let public = w.project("Spring launch");
    let outsider = w.thread(Some(&public), "The print run");

    // The hub's own notice about the sealed thread, and its repeat.
    let first = format!("stuck:{sealed}:1");
    let hubs = w.hub(post("Client's books has been stuck for a while.", &first, Some(&sealed))).unwrap();
    assert!(is_created(&hubs), "{:?}", hubs.output);
    assert_eq!(notice(&w, &hubs).key.as_deref(), Some(first.as_str()), "the hub's key is kept as given");
    let again = w.hub(post("Client's books has been stuck for a while.", &first, Some(&sealed))).unwrap();
    assert!(is_skipped(&again), "a hub repeat is dropped: {:?}", again.output);

    // Probing the hub's key from outside: created, not skipped.
    let probe = w.ok(World::agent(&outsider), post("probe", &first, None));
    assert!(is_created(&probe), "the probe can't tell the hub's key is used: {:?}", probe.output);
    let kept = notice(&w, &probe);
    assert_ne!(kept.key.as_deref(), Some(first.as_str()), "a thread's key is kept under its own name");
    assert_eq!(kept.from, World::agent(&outsider));

    // Taking a key the hub has yet to use doesn't stop the hub.
    let next = format!("stuck:{sealed}:2");
    let squat = w.ok(World::agent(&outsider), post("squat", &next, None));
    assert!(is_created(&squat), "{:?}", squat.output);
    let real = w.hub(post("Client's books is stuck again.", &next, Some(&sealed))).unwrap();
    assert!(is_created(&real), "the hub's notice is posted despite the squat: {:?}", real.output);
    let real = notice(&w, &real);
    assert_eq!(real.key.as_deref(), Some(next.as_str()));
    assert_eq!(real.from, Actor::Hub);
    let hub_again = w.hub(post("Client's books is stuck again.", &next, Some(&sealed))).unwrap();
    assert!(is_skipped(&hub_again), "{:?}", hub_again.output);

    // The same goes for the hub's quiet-turn notices.
    let quiet = format!("quiet-undecided:{sealed}:3");
    let probe = w.ok(World::agent(&outsider), post("probe", &quiet, None));
    assert!(is_created(&probe), "{:?}", probe.output);
    let quiet_notice = w.hub(post("Client's books ended a turn without deciding.", &quiet, Some(&sealed))).unwrap();
    assert!(is_created(&quiet_notice), "{:?}", quiet_notice.output);
}

/// Two threads in different compartments use the same key, and each gets
/// its own notice. A repeat by either is dropped, and a repeat by one
/// doesn't show the other's notice. The member's key is separate too.
#[test]
fn two_posters_with_one_key_never_meet_but_each_ones_repeat_is_dropped() {
    let mut w = World::new();
    let vault = sealed_project(&mut w, "Client vault");
    let inside = w.thread(Some(&vault), "Client's books");
    let public = w.project("Spring launch");
    let outside = w.thread(Some(&public), "The print run");

    let one = w.ok(World::agent(&inside), post("Books closed.", "done", None));
    assert!(is_created(&one), "{:?}", one.output);
    let two = w.ok(World::agent(&outside), post("Print run shipped.", "done", None));
    assert!(is_created(&two), "the other compartment's key is no bar: {:?}", two.output);
    let one_key = notice(&w, &one).key;
    let two_key = notice(&w, &two).key;
    assert_ne!(one_key, two_key, "each kept under its poster's name");

    // Each one's repeat is dropped.
    let one_again = w.ok(World::agent(&inside), post("Books closed.", "done", None));
    assert!(is_skipped(&one_again), "{:?}", one_again.output);
    let two_again = w.ok(World::agent(&outside), post("Print run shipped.", "done", None));
    assert!(is_skipped(&two_again), "{:?}", two_again.output);
    assert!(events_of(&two_again.events, EventKind::NoticePosted).is_empty());

    // A member's key is separate from both threads' keys, and the hub's.
    let mine = w.ok(w.member(), post("A note of my own.", "done", None));
    assert!(is_created(&mine), "{:?}", mine.output);
    let mine_again = w.ok(w.member(), post("A note of my own.", "done", None));
    assert!(is_skipped(&mine_again), "{:?}", mine_again.output);
    let hubs = w.hub(post("The hub's own.", "done", None)).unwrap();
    assert!(is_created(&hubs), "the hub's key is no thread's: {:?}", hubs.output);
    assert_eq!(notice(&w, &hubs).key.as_deref(), Some("done"));
}

/// A thread can't use a key the record writes itself: its key is kept
/// under its own name, never as given, so no key the record writes is
/// ever taken.
#[test]
fn a_threads_key_never_takes_one_the_record_writes() {
    let mut w = World::new();
    let public = w.project("Spring launch");
    let thread = w.thread(Some(&public), "The print run");
    for key in ["rule-use:rul_x:1", "resource-low:res_x", "cannot-place:thr_x:1", "routine-failing:rtn_x:1", "setting-lost:ask_x:p1", "routine-infra:rtn_x:1"] {
        let applied = w.ok(World::agent(&thread), post("squat", key, None));
        let posted = notice(&w, &applied);
        let kept = posted.key.expect("a key");
        assert_ne!(kept, key);
        assert!(kept.starts_with('@'), "{kept}");
        // Nor is it ever the hub's own for the member.
        assert!(!posted.for_member, "{kept}");
    }
}

/// A record from before keys were kept by poster holds a thread's notices
/// under the raw keys it gave. Reopened, that thread's repeat is still
/// dropped, another thread's same key is not, and the hub still posts its
/// own `stuck:` notice over the thread's old raw one, deduped by poster.
#[test]
fn a_notice_kept_under_its_raw_key_before_the_change_still_dedups_by_poster() {
    let dir = std::env::temp_dir().join(format!("pill-notice-raw-keys-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let mut w = World::with(SqliteStore::open(&path).unwrap());
    let vault = sealed_project(&mut w, "Client vault");
    let sealed = w.thread(Some(&vault), "Client's books");
    let public = w.project("Spring launch");
    let t = w.thread(Some(&public), "The print run");
    let u = w.thread(Some(&public), "The mailing");
    let stuck = format!("stuck:{sealed}:5");

    let done = w.ok(World::agent(&t), post("Print run shipped.", "done", None));
    let done = notice(&w, &done);
    let old_stuck = w.ok(World::agent(&t), post("probe", &stuck, None));
    let old_stuck = notice(&w, &old_stuck);

    // Put both back under the raw keys a thread's notice was kept under
    // before the change, column and body alike, and open the record again.
    w.store = SqliteStore::in_memory().unwrap();
    let conn = rusqlite::Connection::open(&path).unwrap();
    for (row, raw) in [(&done, "done"), (&old_stuck, stuck.as_str())] {
        let changed = conn
            .execute(
                "UPDATE r_notice SET key = ?1, body = json_set(body, '$.key', ?1) WHERE id = ?2",
                rusqlite::params![raw, row.id.as_str()],
            )
            .unwrap();
        assert_eq!(changed, 1);
    }
    drop(conn);
    w.store = SqliteStore::open(&path).unwrap();
    let reread: Notice = w.store.find(done.id.as_str()).unwrap().unwrap();
    assert_eq!(reread.key.as_deref(), Some("done"), "the old row is under its raw key");
    let reread: Notice = w.store.find(old_stuck.id.as_str()).unwrap().unwrap();
    assert_eq!(reread.key.as_deref(), Some(stuck.as_str()));
    assert_eq!(reread.from, World::agent(&t));

    // The same thread's repeat is found under the raw key and dropped.
    let again = w.ok(World::agent(&t), post("Print run shipped.", "done", None));
    assert!(is_skipped(&again), "{:?}", again.output);
    // Another thread's same key is no repeat.
    let other = w.ok(World::agent(&u), post("Mailing sent.", "done", None));
    assert!(is_created(&other), "{:?}", other.output);

    // The hub's notice is posted over the thread's old raw row, kept as given.
    let hubs = w.hub(post("Client's books has been stuck for a while.", &stuck, Some(&sealed))).unwrap();
    assert!(is_created(&hubs), "the thread's old raw row doesn't stop the hub: {:?}", hubs.output);
    let hubs = notice(&w, &hubs);
    assert_eq!(hubs.key.as_deref(), Some(stuck.as_str()));
    assert_eq!(hubs.from, Actor::Hub);
    let hub_again = w.hub(post("Client's books has been stuck for a while.", &stuck, Some(&sealed))).unwrap();
    assert!(is_skipped(&hub_again), "{:?}", hub_again.output);
    // And another thread's same key is no repeat of either.
    let probe = w.ok(World::agent(&u), post("probe", &stuck, None));
    assert!(is_created(&probe), "{:?}", probe.output);

    drop(w);
    let _ = std::fs::remove_dir_all(&dir);
}

/// A thread posts a notice keyed `resource-low:{resource}` first. When its
/// stock then falls to the low line, the record still posts its own notice
/// under the raw key.
#[test]
fn a_threads_resource_low_key_doesnt_stop_the_records_notice() {
    let mut w = World::new();
    let public = w.project("Spring launch");
    let thread = w.thread(Some(&public), "The print run");
    let paper: ResourceId = made(&w.ok(
        w.member(),
        Command::ResourceAdd(ResourceAdd {
            id: None,
            name: "Paper".into(),
            at_once: 1,
            stock: Some(Stock { amount: 10, unit: "reams".into(), low: Some(3) }),
            reach: None,
        }),
    ));
    let raw = format!("resource-low:{paper}");

    let squat = w.ok(World::agent(&thread), post("squat", &raw, None));
    assert!(is_created(&squat), "{:?}", squat.output);
    assert_ne!(notice(&w, &squat).key.as_deref(), Some(raw.as_str()));

    let take = w.ok(
        World::agent(&thread),
        Command::ResourceTake(ResourceTake { resource: paper.clone(), by: None, lease: None, amount: Some(8) }),
    );
    let posted = events_of(&take.events, EventKind::NoticePosted);
    assert_eq!(posted.len(), 1, "the record's low notice is posted: {:?}", take.events);
    let real: Notice = w.store.find(&posted[0].row.id).unwrap().expect("the notice is in the record");
    assert_eq!(real.key.as_deref(), Some(raw.as_str()), "kept under the record's raw key");
    assert_eq!(real.text, "Paper is running low");
}
