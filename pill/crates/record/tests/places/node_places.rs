//! A paired machine is a place of its own: pairing a node makes its place,
//! away from the hub and linked by the node's id, so a project's places list
//! it. A place a member named for the machine is linked instead of a second
//! place; the hub's own machine keeps its one place; a renamed machine's
//! place follows its name; a machine that joins by a token gets its place
//! once it says it is no provider's sandbox; a revoked machine's place goes
//! or is switched off; a place a member made is never dropped; and a record
//! from before is given the places once.
//!
//! Run with `cargo test -p pill-record --test places node_places::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::SqliteStore;

fn pair(w: &mut World, name: &str, key: &str) -> NodeId {
    made(&w.ok(
        w.member(),
        Command::NodePair(NodePair { id: None, name: name.into(), public_key: format!("sha256:{}", key.repeat(32)) }),
    ))
}

fn thread_row(w: &World, id: &ThreadId) -> Thread {
    w.store.find::<Thread>(id.as_str()).unwrap().unwrap()
}

fn place_row(w: &World, id: &PlaceId) -> Option<Place> {
    w.store.find::<Place>(id.as_str()).unwrap()
}

fn cpus(w: &mut World, node: &NodeId, total_cpus: u32) {
    w.hub(Command::HubNodeReported(NodeReported { node: node.clone(), os: "Ubuntu 24.04".into(), sandbox: None, capacity: Some(pill_proto::vm::HostCapacity { total_ram_mb: 32_768, total_cpus }) })).unwrap();
}

fn offer(w: &mut World, project: &ProjectId, tasks: &[&PlaceId], jobs: &[&PlaceId]) {
    let switches = |places: &[&PlaceId]| places.iter().map(|p| PlaceSwitch { place: (*p).clone(), on: true }).collect::<Vec<_>>();
    w.ok(w.member(), Command::ProjectSetPlaces(ProjectSetPlaces { project: project.clone(), threads: Some(switches(tasks)), jobs: Some(switches(jobs)), job_box: None }));
}

fn places_of(w: &World, node: &NodeId) -> Vec<Place> {
    w.store.all::<Place>().unwrap().into_iter().filter(|p| p.node.as_ref() == Some(node)).collect()
}

#[test]
fn a_paired_machine_is_a_place_linked_by_its_id() {
    let mut w = World::new();
    let studio = pair(&mut w, "Studio server", "1a");
    let own = places_of(&w, &studio);
    assert_eq!(own.len(), 1, "{own:?}");
    let place = &own[0];
    // Room for a thread, its helpers and the threads it starts side by
    // side; full, work goes to the next machine rather than waiting.
    assert_eq!((place.name.as_str(), place.kind, place.location, place.at_once), ("Studio server", PlaceKind::Node, Where::Away, 8));
    assert_eq!(place.when_full, WhenFull::Next);
    assert!(place.reach.is_everywhere());
    assert!(place.auto_node, "made by the hub");
    assert!(w.store.find::<Node>(studio.as_str()).unwrap().unwrap().placed);

    // Renamed, its place follows.
    w.ok(w.member(), Command::NodeRename(NodeRename { node: studio.clone(), name: "Studio".into() }));
    assert_eq!(places_of(&w, &studio)[0].name, "Studio");

    // A place named for a machine is that machine's place: linked, not a second one.
    let box_place: PlaceId = made(&w.ok(
        w.member(),
        Command::PlaceAdd(PlaceAdd {
            region: None,
            reach: None,
            kind: PlaceKind::Node,
            id: None,
            keeps_idle: None,
            updates: None,
            provider: "ssh".into(),
            name: "Linux build box".into(),
            location: Where::Away,
            at_once: 4,
            when_full: WhenFull::Queue,
        }),
    ));
    let build = pair(&mut w, "Linux build box", "2b");
    let linked = places_of(&w, &build);
    assert_eq!(linked.iter().map(|p| &p.id).collect::<Vec<_>>(), [&box_place]);
    assert_eq!(linked[0].kind, PlaceKind::Node);
    assert!(!linked[0].auto_node, "the member's place, linked by its name");
}

#[test]
fn the_hubs_own_machine_keeps_one_place() {
    let mut w = World::new();
    let here = w.place("This machine", 4);
    let own = pair(&mut w, "This machine's node", "3c");
    assert_eq!(places_of(&w, &own).len(), 1, "made when it paired");
    w.hub(Command::HubLocalNode(HubLocalNode { node: own.clone() })).unwrap();
    let left = places_of(&w, &own);
    assert_eq!(left.iter().map(|p| &p.id).collect::<Vec<_>>(), [&here], "{left:?}");
}

#[test]
fn a_record_from_before_gives_its_machines_their_places_once() {
    let dir = std::env::temp_dir().join(format!("pill-node-places-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let mut w = World::with(SqliteStore::open(&path).unwrap());
    let home = pair(&mut w, "Home server", "4d");
    // As a record from before had it: the node, with no place, and the
    // workspace not yet through the change.
    for place in places_of(&w, &home) {
        w.ok(w.member(), Command::PlaceRemove(OnPlace { place: place.id }));
    }
    assert!(w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().nodes_placed, "a new workspace is through it");
    let raw = rusqlite::Connection::open(&path).unwrap();
    let text: String = raw.query_row("SELECT body FROM r_workspace WHERE id = ?", [WORKSPACE_KEY], |row| row.get(0)).unwrap();
    let mut value: serde_json::Value = serde_json::from_str(&text).unwrap();
    value.as_object_mut().unwrap().remove("nodes_placed");
    raw.execute("UPDATE r_workspace SET body = ? WHERE id = ?", [value.to_string(), WORKSPACE_KEY.to_owned()]).unwrap();
    drop(raw);
    assert!(!w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().nodes_placed);
    assert!(places_of(&w, &home).is_empty());
    w.tick();
    assert_eq!(places_of(&w, &home).len(), 1);
    assert!(w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().nodes_placed);
    // Once: a place the member removes since stays removed.
    let place = places_of(&w, &home)[0].id.clone();
    w.ok(w.member(), Command::PlaceRemove(OnPlace { place }));
    w.tick();
    assert!(places_of(&w, &home).is_empty());
    drop(w);
    let _ = std::fs::remove_dir_all(&dir);
}

fn digest(n: u8) -> String {
    format!("sha256:{}", format!("{n:02x}").repeat(32))
}

fn join(w: &mut World, token: u8, key: u8, name: &str) -> NodeId {
    let m = w.member();
    w.send(m, Command::NodeJoinToken(NodeJoinToken { multi: true, expires: None, max_uses: None, digest: digest(token) })).unwrap();
    made(&w.hub(Command::HubNodeJoined(NodeJoined { digest: digest(token), id: None, name: name.into(), os: "Ubuntu 24.04".into(), public_key: digest(key) })).unwrap())
}

fn report(w: &mut World, node: &NodeId, sandbox: Option<SandboxProviderId>) {
    let _ = w.hub(Command::HubNodeReported(NodeReported { node: node.clone(), os: "Ubuntu 24.04".into(), sandbox, capacity: None }));
}

/// A fresh hub pairs its own machine's node, names it the hub's, then
/// turns the machine on as a place: one place, `This machine`, here.
#[test]
fn a_fresh_hubs_machine_is_one_place() {
    let mut w = World::new();
    let local = pair(&mut w, "studio", "5e");
    assert_eq!(places_of(&w, &local).len(), 1, "made when it paired");
    w.hub(Command::HubLocalNode(HubLocalNode { node: local.clone() })).unwrap();
    assert!(places_of(&w, &local).is_empty(), "the place made when it paired goes with no `This machine` yet");
    w.ok(w.member(), Command::WorkspaceSetHubNode(HubSetNode { on: true, name: None }));
    let all: Vec<Place> = w.store.all::<Place>().unwrap().into_iter().filter(|p| p.kind.takes_threads()).collect();
    assert_eq!(all.len(), 1, "{all:?}");
    assert_eq!((all[0].name.as_str(), all[0].location, all[0].node.as_ref()), ("This machine", Where::Here, Some(&local)));
}

/// A thread already pinned to the place made when the hub's machine paired
/// is pinned to `This machine` once that is made, and the other goes.
#[test]
fn a_used_place_of_the_hubs_machine_is_folded_into_this_machine() {
    let mut w = World::new();
    let local = pair(&mut w, "studio", "6f");
    let made_place = places_of(&w, &local)[0].id.clone();
    let thread = w.thread(None, "Pinned early");
    w.ok(w.member(), Command::ThreadPinPlace(ThreadPinPlace { thread: thread.clone(), place: Some(made_place.clone()) }));
    w.hub(Command::HubLocalNode(HubLocalNode { node: local.clone() })).unwrap();
    assert_eq!(places_of(&w, &local).len(), 1, "in use: kept until `This machine` is made");
    w.ok(w.member(), Command::WorkspaceSetHubNode(HubSetNode { on: true, name: None }));
    let left = places_of(&w, &local);
    assert_eq!(left.len(), 1, "{left:?}");
    assert_eq!((left[0].name.as_str(), left[0].location), ("This machine", Where::Here));
    assert!(w.store.find::<Place>(made_place.as_str()).unwrap().is_none());
    let row = w.store.find::<Thread>(thread.as_str()).unwrap().unwrap();
    assert_eq!(row.pinned_place.as_ref(), Some(&left[0].id));
}

/// Only the places the hub made are dropped: a place a member made and
/// that was linked to the machine by its name stays, when the machine is
/// the hub's own and when it is revoked.
#[test]
fn a_place_a_member_made_is_never_dropped() {
    let mut w = World::new();
    let theirs: PlaceId = made(&w.ok(
        w.member(),
        Command::PlaceAdd(PlaceAdd {
            region: None,
            reach: None,
            kind: PlaceKind::Node,
            id: None,
            keeps_idle: None,
            updates: None,
            provider: "ssh".into(),
            name: "Lab box".into(),
            location: Where::Away,
            at_once: 3,
            when_full: WhenFull::Queue,
        }),
    ));
    let lab = pair(&mut w, "Lab box", "7a");
    assert_eq!(places_of(&w, &lab).iter().map(|p| &p.id).collect::<Vec<_>>(), [&theirs], "linked, not a second place");
    w.hub(Command::HubLocalNode(HubLocalNode { node: lab.clone() })).unwrap();
    assert!(w.store.find::<Place>(theirs.as_str()).unwrap().is_some(), "not dropped for the hub's machine");
    w.ok(w.member(), Command::NodeRevoke(OnNode { node: lab.clone() }));
    let kept = w.store.find::<Place>(theirs.as_str()).unwrap().expect("not dropped when revoked");
    assert_eq!(kept.state, PlaceState::Off, "but no thread is sent to a revoked machine");
}

/// A revoked machine's own place goes when nothing uses it; one a thread
/// is pinned to stays, switched off, and the thread is no longer kept to
/// it.
#[test]
fn a_revoked_machines_place_goes_or_is_switched_off() {
    let mut w = World::new();
    let spare = pair(&mut w, "Spare", "8b");
    w.ok(w.member(), Command::NodeRevoke(OnNode { node: spare.clone() }));
    assert!(places_of(&w, &spare).is_empty(), "nothing used it: dropped");

    let busy = pair(&mut w, "Busy", "9c");
    let place = places_of(&w, &busy)[0].id.clone();
    let thread = w.thread(None, "Pinned there");
    w.ok(w.member(), Command::ThreadPinPlace(ThreadPinPlace { thread: thread.clone(), place: Some(place.clone()) }));
    // It runs there when the machine is revoked: the hub is told to end it.
    w.hub(Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap();
    let turn = thread_row(&w, &thread).turn.clone().expect("a turn, running at its pin");
    assert_eq!(thread_row(&w, &thread).place.as_ref(), Some(&place));
    w.hub(Command::HubTurnStarted(TurnStart { thread: thread.clone(), turn, node: Some(busy.clone()), harness: None, model: None, after: None, place: None, message: None, sandbox_provider: None, sandbox_workspace: None })).unwrap();
    let revoked = w.ok(w.member(), Command::NodeRevoke(OnNode { node: busy.clone() }));
    let said = events_of(&revoked.events, EventKind::NodeRevoked);
    assert_eq!(said[0].detail["running"], serde_json::json!([thread]));
    let left = w.store.find::<Place>(place.as_str()).unwrap().expect("in use: kept");
    assert_eq!(left.state, PlaceState::Off);
    assert!(left.auto_node && left.node.as_ref() == Some(&busy), "still the revoked machine's, so nothing is sent there");
    // The thread names a place that is still there: never one that is gone.
    let row = thread_row(&w, &thread);
    assert_eq!((row.pinned_place.as_ref(), row.place.as_ref()), (Some(&place), Some(&place)));
    // Its next turn is not kept to the revoked machine: it starts elsewhere.
    w.hub(Command::HubTurnEnded(OnThread { thread: thread.clone() })).unwrap();
    let desk = w.place("Desk", 2);
    w.hub(Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap();
    let row = thread_row(&w, &thread);
    assert_eq!((row.state, row.place.as_ref()), (ThreadState::Running, Some(&desk)), "{row:?}");
}

/// A machine that joins by a token has no place until it says what it is:
/// a provider's sandbox never gets one, a machine of its own does, once.
#[test]
fn a_joined_machine_is_placed_once_it_is_no_sandbox() {
    let mut w = World::new();
    w.ok(w.member(), Command::SandboxProviderAdd(SandboxProviderAdd { kind: SandboxKind::Integrated, plugin: "boat.dev".into(), name: None, credential: Some("boat-api-key".into()), fields: None, capabilities: None, key: None, setup_url: None, tier: None, use_for_heavy_jobs: false }));
    let boat = w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().sandbox_providers[0].id.clone();

    let sandbox = join(&mut w, 0xd1, 0xd2, "bt-1f2e");
    assert!(places_of(&w, &sandbox).is_empty(), "no place before it says what it is");
    report(&mut w, &sandbox, Some(boat.clone()));
    assert!(places_of(&w, &sandbox).is_empty(), "a sandbox never gets one");
    report(&mut w, &sandbox, Some(boat));
    assert!(places_of(&w, &sandbox).is_empty());

    let desk = join(&mut w, 0xd3, 0xd4, "Desk");
    assert!(places_of(&w, &desk).is_empty());
    report(&mut w, &desk, None);
    let own = places_of(&w, &desk);
    assert_eq!(own.len(), 1, "{own:?}");
    assert!(own[0].auto_node && own[0].state == PlaceState::On);
    // Removed by the member, it stays removed when the machine says so again.
    w.ok(w.member(), Command::PlaceRemove(OnPlace { place: own[0].id.clone() }));
    report(&mut w, &desk, None);
    w.hub(Command::HubNodeReported(NodeReported { node: desk.clone(), os: "Ubuntu 26.04".into(), sandbox: None, capacity: None })).unwrap();
    assert!(places_of(&w, &desk).is_empty());

    // The hub's own machine joins with no second place.
    let local = join(&mut w, 0xd5, 0xd6, "This Mac");
    w.hub(Command::HubLocalNode(HubLocalNode { node: local.clone() })).unwrap();
    report(&mut w, &local, None);
    assert!(places_of(&w, &local).is_empty());
}

/// A machine paired by hand that later says it is a provider's sandbox
/// loses the place made for it.
#[test]
fn a_paired_machine_that_turns_out_a_sandbox_loses_its_place() {
    let mut w = World::new();
    w.ok(w.member(), Command::SandboxProviderAdd(SandboxProviderAdd { kind: SandboxKind::Integrated, plugin: "boat.dev".into(), name: None, credential: Some("boat-api-key".into()), fields: None, capabilities: None, key: None, setup_url: None, tier: None, use_for_heavy_jobs: false }));
    let boat = w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().sandbox_providers[0].id.clone();
    let node = pair(&mut w, "bt-9a9a", "aa");
    assert_eq!(places_of(&w, &node).len(), 1);
    report(&mut w, &node, Some(boat));
    assert!(places_of(&w, &node).is_empty());
}

/// A sandbox's place that is still in use is switched off and let go of
/// the sandbox: it is no longer one the hub keeps for a machine.
#[test]
fn an_unlinked_sandbox_leftover_is_no_machines_place() {
    let mut w = World::new();
    w.ok(w.member(), Command::SandboxProviderAdd(SandboxProviderAdd { kind: SandboxKind::Integrated, plugin: "boat.dev".into(), name: None, credential: Some("boat-api-key".into()), fields: None, capabilities: None, key: None, setup_url: None, tier: None, use_for_heavy_jobs: false }));
    let boat = w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().sandbox_providers[0].id.clone();
    let node = pair(&mut w, "bt-7c7c", "7c");
    let place = places_of(&w, &node)[0].id.clone();
    let thread = w.thread(None, "Pinned there");
    w.ok(w.member(), Command::ThreadPinPlace(ThreadPinPlace { thread: thread.clone(), place: Some(place.clone()) }));
    report(&mut w, &node, Some(boat));
    let left = place_row(&w, &place).expect("in use: kept");
    assert_eq!((left.state, left.node.as_ref(), left.auto_node), (PlaceState::Off, None, false), "{left:?}");
    assert_eq!(thread_row(&w, &thread).pinned_place, Some(place));
}

/// A machine that says how many CPUs it has runs one thread for each at
/// its place, eight at least, as the number changes; a number the member
/// set is kept.
#[test]
fn a_machines_place_follows_its_cpus_unless_the_member_set_it() {
    let mut w = World::new();
    let big = pair(&mut w, "Big box", "4e");
    let place = places_of(&w, &big)[0].id.clone();
    assert_eq!(place_row(&w, &place).unwrap().at_once, 8);
    cpus(&mut w, &big, 16);
    assert_eq!(place_row(&w, &place).unwrap().at_once, 16);
    cpus(&mut w, &big, 12);
    assert_eq!(place_row(&w, &place).unwrap().at_once, 12);
    cpus(&mut w, &big, 4);
    assert_eq!(place_row(&w, &place).unwrap().at_once, 8, "never fewer than eight");
    w.ok(w.member(), Command::PlaceUpdate(PlaceUpdate { place: place.clone(), name: None, kind: None, at_once: Some(5), when_full: None, state: None, keeps_idle: None, updates: None, clear_keeps_idle: false, region: None }));
    cpus(&mut w, &big, 32);
    assert_eq!(place_row(&w, &place).unwrap().at_once, 5, "the member's number is kept");
}

/// Once another machine runs threads, the hub's own machine is a place
/// too: it keeps running threads beside the other, whichever paired first.
#[test]
fn the_hubs_machine_is_a_place_once_another_machine_pairs() {
    for local_first in [true, false] {
        let mut w = World::new();
        let (local, studio) = if local_first {
            let local = pair(&mut w, "Mac", "1d");
            w.hub(Command::HubLocalNode(HubLocalNode { node: local.clone() })).unwrap();
            assert!(w.store.all::<Place>().unwrap().iter().all(|p| !p.kind.takes_threads()), "alone, no place yet");
            (local, pair(&mut w, "Studio", "2d"))
        } else {
            let studio = pair(&mut w, "Studio", "2d");
            let local = pair(&mut w, "Mac", "1d");
            w.hub(Command::HubLocalNode(HubLocalNode { node: local.clone() })).unwrap();
            (local, studio)
        };
        let here = places_of(&w, &local);
        assert_eq!(here.len(), 1, "{local_first}: {here:?}");
        let here = &here[0];
        assert_eq!((here.name.as_str(), here.location, here.state), ("This machine", Where::Here, PlaceState::On), "{local_first}");
        assert_eq!((here.at_once, &here.when_full), (8, &WhenFull::Next), "{local_first}: as a paired machine of its size");
        assert_eq!(places_of(&w, &studio).len(), 1, "{local_first}");

        // Both take threads: the first fills one, the next goes to the other.
        let mut at = std::collections::BTreeSet::new();
        for n in 0..9 {
            let thread = w.thread(None, &format!("Thread {n}"));
            w.hub(Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap();
            let row = thread_row(&w, &thread);
            assert_eq!(row.state, ThreadState::Running, "{local_first}: {row:?}");
            at.insert(row.place.unwrap());
        }
        assert_eq!(at, [here.id.clone(), places_of(&w, &studio)[0].id.clone()].into_iter().collect(), "{local_first}");
    }
}

/// Folded into `This machine`, every row that named the place made when
/// the hub's machine paired names `This machine`: a project's places for
/// tasks and jobs, a role, a contact.
#[test]
fn what_named_the_hubs_machines_place_names_this_machine() {
    let mut w = World::new();
    let local = pair(&mut w, "studio", "3e");
    let early = places_of(&w, &local)[0].id.clone();
    let launch = w.project("Spring launch");
    offer(&mut w, &launch, &[&early], &[&early]);
    let builds = w.role("builds", |role| role.may_use.places = vec![early.clone()]);
    let ana: ContactId = made(&w.ok(w.member(), Command::ContactAdd(ContactAdd { id: None, name: "Ana".into(), addresses: Vec::new(), place: Some(early.clone()), projects: Vec::new() })));
    w.hub(Command::HubLocalNode(HubLocalNode { node: local.clone() })).unwrap();
    assert!(place_row(&w, &early).is_some(), "in use: kept until `This machine` is made");
    w.ok(w.member(), Command::WorkspaceSetHubNode(HubSetNode { on: true, name: None }));
    assert!(place_row(&w, &early).is_none());
    let here = places_of(&w, &local)[0].id.clone();
    let settings = w.store.find::<Project>(launch.as_str()).unwrap().unwrap().settings;
    assert_eq!(settings.task_places, vec![PlaceSwitch { place: here.clone(), on: true }]);
    assert_eq!(settings.job_places, vec![PlaceSwitch { place: here.clone(), on: true }]);
    assert_eq!(w.store.find::<Role>(builds.as_str()).unwrap().unwrap().may_use.places, vec![here.clone()]);
    assert_eq!(w.store.find::<Contact>(ana.as_str()).unwrap().unwrap().place, Some(here));
}

/// A place the member removes is named by nothing after: a pinned thread,
/// a project's places for tasks and jobs, a contact let go of it. A role
/// that may use it keeps it until the role lets go.
#[test]
fn a_removed_place_is_named_by_nothing() {
    let mut w = World::new();
    let spare = w.place("Spare box", 2);
    let launch = w.project("Spring launch");
    offer(&mut w, &launch, &[&spare], &[&spare]);
    let thread = w.thread(None, "Pinned there");
    w.ok(w.member(), Command::ThreadPinPlace(ThreadPinPlace { thread: thread.clone(), place: Some(spare.clone()) }));
    let ana: ContactId = made(&w.ok(w.member(), Command::ContactAdd(ContactAdd { id: None, name: "Ana".into(), addresses: Vec::new(), place: Some(spare.clone()), projects: Vec::new() })));
    let builds = w.role("builds", |role| role.may_use.places = vec![spare.clone()]);
    let refused = w.refused(w.member(), Command::PlaceRemove(OnPlace { place: spare.clone() }));
    assert!(refused.to_string().contains("`builds`"), "{refused}");
    assert!(place_row(&w, &spare).is_some());
    assert_eq!(thread_row(&w, &thread).pinned_place.as_ref(), Some(&spare), "a refusal changes nothing");
    let let_go: RoleUpdate = serde_json::from_value(serde_json::json!({ "role": builds, "clear": ["may_use"] })).unwrap();
    w.ok(w.member(), Command::RoleUpdate(let_go));

    w.ok(w.member(), Command::PlaceRemove(OnPlace { place: spare.clone() }));
    assert!(place_row(&w, &spare).is_none());
    let row = thread_row(&w, &thread);
    assert_eq!((row.pinned_place, row.place), (None, None));
    let settings = w.store.find::<Project>(launch.as_str()).unwrap().unwrap().settings;
    assert!(settings.task_places.is_empty() && settings.job_places.is_empty(), "{settings:?}");
    assert_eq!(w.store.find::<Contact>(ana.as_str()).unwrap().unwrap().place, None);
}

/// With its machine away, a thread at the place the hub made for it may
/// run only where it could have been put: at another machine's place its
/// project offers and its role may use, never at one either keeps it from.
#[test]
fn a_thread_falls_back_only_to_places_it_may_run_at() {
    let mut w = World::new();
    let a = pair(&mut w, "Laptop", "5a");
    let b = pair(&mut w, "Desktop", "5b");
    let (pa, pb) = (places_of(&w, &a)[0].id.clone(), places_of(&w, &b)[0].id.clone());
    let launch = w.project("Spring launch");
    offer(&mut w, &launch, &[&pa, &pb], &[]);
    let thread = w.thread(Some(&launch), "Tidy");
    w.hub(Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap();
    let row = thread_row(&w, &thread);
    assert_eq!(row.place.as_ref(), Some(&pa), "the project's first place: {row:?}");
    assert_eq!(w.store.fallback_places(&row).unwrap(), vec![(pb.clone(), b.clone())]);

    // The project offers only the laptop: nowhere else.
    offer(&mut w, &launch, &[&pa], &[]);
    assert!(w.store.fallback_places(&row).unwrap().is_empty());
    offer(&mut w, &launch, &[&pa, &pb], &[]);

    // A role kept to the laptop: nowhere else.
    let confined = w.role("laptop only", |role| role.may_use.places = vec![pa.clone()]);
    let mut in_role = row.clone();
    in_role.role = Some(confined);
    assert!(w.store.fallback_places(&in_role).unwrap().is_empty());
    let both = w.role("both", |role| role.may_use.places = vec![pa.clone(), pb.clone()]);
    in_role.role = Some(both);
    assert_eq!(w.store.fallback_places(&in_role).unwrap(), vec![(pb.clone(), b.clone())]);

    // Pinned, it stays.
    let mut pinned = row.clone();
    pinned.pinned_place = Some(pa.clone());
    assert!(w.store.fallback_places(&pinned).unwrap().is_empty());

    // The desktop's place switched off, or the desktop revoked: nowhere.
    w.ok(w.member(), Command::PlaceUpdate(PlaceUpdate { place: pb.clone(), name: None, kind: None, at_once: None, when_full: None, state: Some(PlaceState::Off), keeps_idle: None, updates: None, clear_keeps_idle: false, region: None }));
    assert!(w.store.fallback_places(&row).unwrap().is_empty());
    w.ok(w.member(), Command::PlaceUpdate(PlaceUpdate { place: pb.clone(), name: None, kind: None, at_once: None, when_full: None, state: Some(PlaceState::On), keeps_idle: None, updates: None, clear_keeps_idle: false, region: None }));
    assert_eq!(w.store.fallback_places(&row).unwrap().len(), 1);
    w.ok(w.member(), Command::NodeRevoke(OnNode { node: b.clone() }));
    assert!(w.store.fallback_places(&row).unwrap().is_empty());
}

/// Run at another place than the record put it at, the thread's row says
/// so, and the place it left has room again; never away from a pin.
#[test]
fn a_turn_run_at_a_fallback_place_moves_the_thread_there() {
    let mut w = World::new();
    let a = pair(&mut w, "Laptop", "6a");
    let b = pair(&mut w, "Desktop", "6b");
    let (pa, pb) = (places_of(&w, &a)[0].id.clone(), places_of(&w, &b)[0].id.clone());
    let launch = w.project("Spring launch");
    offer(&mut w, &launch, &[&pa, &pb], &[]);
    let thread = w.thread(Some(&launch), "Tidy");
    w.hub(Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap();
    let turn = thread_row(&w, &thread).turn.clone().unwrap();
    let started = w.hub(Command::HubTurnStarted(TurnStart { thread: thread.clone(), turn, node: Some(b.clone()), harness: None, model: None, after: None, place: Some(pb.clone()), message: None, sandbox_provider: None, sandbox_workspace: None })).unwrap();
    let row = thread_row(&w, &thread);
    assert_eq!((row.place.as_ref(), row.node.as_ref()), (Some(&pb), Some(&b)));
    let running = events_of(&started.events, EventKind::TurnRunning);
    assert_eq!(running[0].detail["place"], serde_json::json!(pb));

    // Pinned to the laptop, a start elsewhere never moves it.
    w.hub(Command::HubTurnEnded(OnThread { thread: thread.clone() })).unwrap();
    w.ok(w.member(), Command::ThreadPinPlace(ThreadPinPlace { thread: thread.clone(), place: Some(pa.clone()) }));
    w.hub(Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap();
    let turn = thread_row(&w, &thread).turn.clone().unwrap();
    w.hub(Command::HubTurnStarted(TurnStart { thread: thread.clone(), turn, node: Some(b.clone()), harness: None, model: None, after: None, place: Some(pb.clone()), message: None, sandbox_provider: None, sandbox_workspace: None })).unwrap();
    assert_eq!(thread_row(&w, &thread).place.as_ref(), Some(&pa));
}
