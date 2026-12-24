//! `thread.pin_place` is a worker's tool, so the record checks who pins
//! what: the member, the thread itself, or its project's Hive, as with
//! `thread.handoff`. No other thread pins a thread; one across a sealed
//! compartment reads as no thread at all. A place kept for a sealed
//! compartment the calling thread is outside (by its compartment or by a
//! sealed project) reads, to `thread.pin_place` and `thread.handoff` alike,
//! as one that is not there: its name is never told. A thread held from the
//! caller by the assistant reads as no thread too, to every command those
//! guards cover: `thread.pin_place`, `thread.handoff`, `thread.compact` and
//! `thread.restore`.
//!
//! Run with `cargo test -p pill-record --test places pin_place_auth::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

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

fn nothing(refused: &Rejected) -> RowRef {
    match refused {
        Rejected::NotFound { row } => row.clone(),
        other => panic!("refused as {other:?}, not as nothing"),
    }
}

/// A refusal of a row kept from the thread and one of a row that is not
/// there read the same, word for word, once each names the id it was given.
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

fn pin(thread: &ThreadId, place: Option<&PlaceId>) -> Command {
    Command::ThreadPinPlace(ThreadPinPlace { thread: thread.clone(), place: place.cloned() })
}

fn hand_off(thread: &ThreadId, place: &PlaceId) -> Command {
    Command::ThreadHandoff(ThreadHandoff { thread: thread.clone(), model: None, harness: None, effort: None, place: Some(place.clone()), source: None, speed: None })
}

/// Each command `own_or_member` guards, on `thread`: `thread.pin_place`
/// with a place and without, `thread.handoff`, `thread.compact` and
/// `thread.restore`.
fn guarded(thread: &ThreadId, place: &PlaceId) -> [(&'static str, Command); 5] {
    [
        ("pin to a place", pin(thread, Some(place))),
        ("unpin", pin(thread, None)),
        ("handoff", hand_off(thread, place)),
        ("compact", Command::ThreadCompact(ThreadCompact { thread: thread.clone(), handoff: None })),
        ("restore", Command::ThreadRestore(ThreadRestore { thread: thread.clone(), point: "x".into() })),
    ]
}

/// Each command `own_or_member` guards refuses `by` the thread `kept`
/// exactly as it refuses an id that names no thread.
fn kept_as_missing(w: &mut World, who: &str, by: &ThreadId, kept: &ThreadId, place: &PlaceId) {
    let missing: ThreadId = ghost("thr");
    for ((what, on_kept), (_, on_missing)) in guarded(kept, place).into_iter().zip(guarded(&missing, place)) {
        let refused = w.refused(World::agent(by), on_kept);
        let gone = w.refused(World::agent(by), on_missing);
        read_alike(&refused, kept.as_str(), &gone, missing.as_str(), &format!("{who}: {what}"));
        assert_eq!(nothing(&refused).kind, RowKind::Thread, "{who}: {what}");
    }
}

fn pinned(w: &World, thread: &ThreadId) -> Option<PlaceId> {
    w.store.find::<Thread>(thread.as_str()).unwrap().expect("the thread").pinned_place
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

fn reach(w: &mut World, place: &PlaceId, projects: ProjectReach) {
    w.ok(
        w.member(),
        Command::ReachSet(ReachSet {
            inherit: false,
            target: ReachTarget::Place { place: place.clone() },
            reach: Some(Reach { projects, ..Reach::nowhere() }),
            force: true,
        }),
    );
}

/// Review 1 #5352 N1: any worker pinned any thread, of its project or
/// another's. Now a worker pins itself alone; its project's Hive pins any
/// thread of the project; another project's Hive pins none of them.
#[test]
fn a_worker_pins_only_itself() {
    let mut w = World::new();
    let Walls { launch, office, .. } = walls(&mut w);
    let place = w.place("The studio machine", 2);
    let worker = w.thread(Some(&launch), "Print quotes");
    let neighbour = w.thread(Some(&launch), "Neighbour");
    let mover = w.thread(Some(&office), "Desks");
    let home = w.thread(None, "Setting up");
    let office_hive = w.hive(&office);

    for (who, by) in [("a worker of its project", &worker), ("a worker of another", &mover), ("a Home thread", &home), ("another project's Hive", &office_hive)] {
        for place in [Some(&place), None] {
            let refused = w.refused(World::agent(by), pin(&neighbour, place));
            assert!(matches!(refused, Rejected::NotAllowed { .. }), "{who}: {refused:?}");
            assert!(refused.to_string().contains("thread.pin_place"), "{who}: {refused}");
        }
        assert_eq!(pinned(&w, &neighbour), None, "{who} pinned another's thread");
    }

    // Itself, it pins and unpins.
    w.ok(World::agent(&worker), pin(&worker, Some(&place)));
    assert_eq!(pinned(&w, &worker), Some(place.clone()));
    w.ok(World::agent(&worker), pin(&worker, None));
    assert_eq!(pinned(&w, &worker), None);
    // Its project's Hive pins any thread of the project.
    let hive = w.hive(&launch);
    w.ok(World::agent(&hive), pin(&neighbour, Some(&place)));
    assert_eq!(pinned(&w, &neighbour), Some(place.clone()));
    // A thread pinned by its Hive is not unpinned by a peer.
    let refused = w.refused(World::agent(&worker), pin(&neighbour, None));
    assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
    assert_eq!(pinned(&w, &neighbour), Some(place.clone()));
    // The member pins any thread.
    w.ok(w.member(), pin(&mover, Some(&place)));
    assert_eq!(pinned(&w, &mover), Some(place));
}

/// A thread across a sealed compartment reads, to `thread.pin_place`
/// (whether or not a place is named), `thread.handoff`, `thread.compact`
/// and `thread.restore`, as a thread that is not there.
#[test]
fn a_sealed_thread_reads_as_no_thread_to_pin_or_hand_off() {
    let mut w = World::new();
    let Walls { client_a, launch, .. } = walls(&mut w);
    let place = w.place("The studio machine", 2);
    let sealed_thread = w.thread(Some(&client_a), "Client work");
    let worker = w.thread(Some(&launch), "Print quotes");
    let home = w.thread(None, "Setting up");
    let hive = w.hive(&launch);

    for (who, by) in [("worker", &worker), ("home", &home), ("hive", &hive)] {
        kept_as_missing(&mut w, who, by, &sealed_thread, &place);
    }
    assert_eq!(pinned(&w, &sealed_thread), None);

    // Inside the compartment, its Hive pins it (here, to no place); so
    // does the member.
    let client_hive = w.hive(&client_a);
    w.ok(World::agent(&client_hive), pin(&sealed_thread, None));
    w.ok(w.member(), pin(&sealed_thread, None));
}

/// The owner's assistant thread, held from threads of work, reads to a
/// project's worker and its Hive, on every command `own_or_member` guards,
/// as a thread that is not there. The member still pins it.
#[test]
fn the_assistants_thread_reads_as_no_thread_to_a_project() {
    let mut w = World::new();
    let plugin = PluginInstall {
        id: "dev.pill.sendblue".into(),
        name: "iMessage".into(),
        version: "1.0.0".into(),
        kind: "channel".into(),
        manifest_hash: "sha256:17".into(),
        source: PluginSource::BuiltIn,
        package: "/hub/plugins/dev.pill.sendblue".into(),
        permissions: PluginPermissions::default(),
        offers: PluginOffers { audience: Audience::Groups, addresses: vec!["phone".into()], voices: false, ..PluginOffers::default() },
    };
    w.hub(Command::HubPluginBuiltIn(plugin)).unwrap();
    let owner_phone = ChannelAddress { kind: "phone".into(), address: "+15550100".into() };
    w.ok(
        w.member(),
        Command::ChannelAdd(ChannelAdd {
            name: "imessage".into(),
            plugin: Some("dev.pill.sendblue".into()),
            assistant: true,
            member_address: Some(owner_phone),
            ..ChannelAdd::default()
        }),
    );
    let owners = w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().assistant_thread.expect("the owner's assistant thread");
    let launch = w.project("Spring launch");
    let place = w.place("The studio machine", 2);
    let worker = w.thread(Some(&launch), "Print quotes");
    let hive = w.hive(&launch);
    for reader in [&worker, &hive] {
        assert!(w.store.assistant_held_from(reader).unwrap().contains(&owners), "the premise: held from {reader}");
    }

    for (who, by) in [("worker", &worker), ("hive", &hive)] {
        kept_as_missing(&mut w, who, by, &owners, &place);
    }
    assert_eq!(pinned(&w, &owners), None);

    w.ok(w.member(), pin(&owners, Some(&place)));
    assert_eq!(pinned(&w, &owners), Some(place));
}

/// Review 1 #5352 N1: a sealed place named in `thread.pin_place` or
/// `thread.handoff` was refused by `may::place` or `reach::used_by` with
/// its name, a missing one as nothing. Both now read as nothing.
#[test]
fn a_sealed_place_reads_as_no_place_to_pin_or_hand_off() {
    let mut w = World::new();
    let Walls { client_a, launch, office, sealed } = walls(&mut w);
    let vault = w.place("Client A box", 2);
    reach(&mut w, &vault, ProjectReach::Compartments { compartments: vec![sealed.clone()] });
    // Kept for the sealed project by name, not by its compartment.
    let desk = w.place("Client A desk", 2);
    reach(&mut w, &desk, ProjectReach::Only { projects: vec![client_a.clone()] });
    let movers = w.place("Office box", 2);
    reach(&mut w, &movers, ProjectReach::Only { projects: vec![office.clone()] });
    let missing: PlaceId = ghost("plc");

    let worker = w.thread(Some(&launch), "Print quotes");
    let neighbour = w.thread(Some(&launch), "Neighbour");
    let hive = w.hive(&launch);
    // A role that names its places refuses any other by name: a sealed
    // place is refused as nothing before that.
    let confined = w.role("Confined", |r| {
        r.scope = Scope::Project { project: launch.clone() };
        r.may_use.places = vec![movers.clone()];
    });
    let narrow = w.thread_in(&launch, &confined, "Narrow");

    let cases: [(&str, &ThreadId, &ThreadId); 4] = [
        ("worker, itself", &worker, &worker),
        ("confined worker, itself", &narrow, &narrow),
        ("hive, its project's thread", &hive, &neighbour),
        ("hive, itself", &hive, &hive),
    ];
    for (who, by, target) in cases {
        for (sealed_place, name) in [(&vault, "Client A box"), (&desk, "Client A desk")] {
            let kept = w.refused(World::agent(by), pin(target, Some(sealed_place)));
            let gone = w.refused(World::agent(by), pin(target, Some(&missing)));
            read_alike(&kept, sealed_place.as_str(), &gone, missing.as_str(), &format!("{who}: pin {name}"));
            assert_eq!(nothing(&kept).kind, RowKind::Place, "{who}: {name}");
            assert!(!kept.to_string().contains(name), "{who}: the sealed place's name was told: {kept}");

            let kept = w.refused(World::agent(by), hand_off(target, sealed_place));
            let gone = w.refused(World::agent(by), hand_off(target, &missing));
            read_alike(&kept, sealed_place.as_str(), &gone, missing.as_str(), &format!("{who}: handoff {name}"));
            assert_eq!(nothing(&kept).kind, RowKind::Place, "{who}: {name}");
            assert!(!kept.to_string().contains(name), "{who}: the sealed place's name was told: {kept}");
        }
        assert_eq!(pinned(&w, target), None, "{who}");
    }

    // A place of an open project that does not reach this one is still
    // refused as not reaching it, by name.
    let refused = w.refused(World::agent(&worker), pin(&worker, Some(&movers)));
    assert!(refused.to_string().contains("does not reach"), "{refused}");
    let refused = w.refused(World::agent(&worker), hand_off(&worker, &movers));
    assert!(refused.to_string().contains("does not reach"), "{refused}");

    // Inside the compartment its place is its own.
    let client_worker = w.thread(Some(&client_a), "Client work");
    w.ok(World::agent(&client_worker), pin(&client_worker, Some(&vault)));
    assert_eq!(pinned(&w, &client_worker), Some(vault.clone()));
    let client_hive = w.hive(&client_a);
    w.ok(World::agent(&client_hive), hand_off(&client_hive, &vault));
    // The member is told what the place is, as before.
    let refused = w.refused(w.member(), pin(&worker, Some(&vault)));
    assert!(refused.to_string().contains("Client A box"), "{refused}");
}
