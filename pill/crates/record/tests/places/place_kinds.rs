//! Places have a kind: the hub (the workspace's own server, one at most)
//! and nodes (computers and sandboxes that run threads and their jobs).
//! There is no job server: jobs run on the node running the work or on an
//! enabled cloud sandbox. An older record's `job_server` reads as a node.
//! Nothing places a thread on the hub, and the queue passes over it.
//!
//! Run with `cargo test -p pill-record --test places place_kinds::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use proptest::prelude::*;

fn add(name: &str, kind: PlaceKind, at_once: u32) -> Command {
    Command::PlaceAdd(PlaceAdd {
        id: None,
        provider: String::new(),
        name: name.into(),
        kind,
        location: Where::Away,
        at_once,
        when_full: WhenFull::Next,
        keeps_idle: None,
        updates: None, region: None, reach: None,
    })
}

fn set_kind(place: &PlaceId, kind: PlaceKind) -> Command {
    Command::PlaceUpdate(PlaceUpdate { region: None, 
        place: place.clone(),
        name: None,
        kind: Some(kind),
        at_once: None,
        when_full: None,
        state: None,
        keeps_idle: None,
        updates: None,
        clear_keeps_idle: false,
    })
}

fn places(project: &ProjectId, threads: &[&PlaceId], jobs: &[&PlaceId]) -> Command {
    let switches = |list: &[&PlaceId]| {
        list.iter()
            .map(|place| PlaceSwitch {
                place: (*place).clone(),
                on: true,
            })
            .collect()
    };
    Command::ProjectSetPlaces(ProjectSetPlaces {
        project: project.clone(),
        threads: Some(switches(threads)),
        jobs: Some(switches(jobs)),
        job_box: None,
    })
}

fn wants(thread: &ThreadId) -> Command {
    Command::HubTurnWanted(TurnWanted {
        thread: thread.clone(),
        person_waiting: true,
        move_up_only_if_queued: false,
    })
}

fn thread(w: &World, id: &ThreadId) -> Thread {
    w.store.find::<Thread>(id.as_str()).unwrap().unwrap()
}

/// The hub takes no thread: a thread is not made, pinned or listed there,
/// and the queue passes over it to the node behind it. A place is a node
/// unless it says otherwise.
#[test]
fn the_hub_never_takes_a_thread_and_a_place_is_a_node() {
    let mut w = World::new();
    let hub: PlaceId = made(&w.ok(w.member(), add("The workspace server", PlaceKind::Hub, 4)));
    let studio = w.place("The studio machine", 2);
    assert_eq!(
        w.store
            .find::<Place>(studio.as_str())
            .unwrap()
            .unwrap()
            .kind,
        PlaceKind::Node
    );
    let launch = w.project("Spring launch");

    let refused = w.refused(w.member(), places(&launch, &[&hub, &studio], &[]));
    assert!(matches!(refused, Rejected::Invalid { .. }), "{refused}");
    assert!(refused.to_string().contains("is the hub"), "{refused}");
    assert!(!refused.to_string().contains("job server"), "{refused}");
    w.ok(w.member(), places(&launch, &[&studio], &[&studio]));

    let mut on_hub = new_thread(None, "Build it");
    on_hub.place = Some(hub.clone());
    assert!(matches!(
        w.refused(w.member(), Command::ThreadCreate(on_hub)),
        Rejected::Invalid { .. }
    ));
    let worker = w.thread(Some(&launch), "The figures");
    assert!(matches!(
        w.refused(
            w.member(),
            Command::ThreadPinPlace(ThreadPinPlace {
                thread: worker.clone(),
                place: Some(hub.clone()),
            })
        ),
        Rejected::Invalid { .. }
    ));
    w.hub(wants(&worker)).unwrap();
    assert_eq!(thread(&w, &worker).place, Some(studio.clone()));
}

/// There is no job server. An older record or event that says
/// `job_server` reads as a node, which takes threads; a kind is only ever
/// written and advertised as `hub` or `node`.
#[test]
fn a_legacy_job_server_reads_as_a_node() {
    let kind: PlaceKind = serde_json::from_value(serde_json::json!("job_server")).unwrap();
    assert_eq!(kind, PlaceKind::Node);
    assert!(kind.takes_threads());
    assert_eq!(serde_json::to_value(kind).unwrap(), "node");
    assert_eq!(serde_json::from_value::<PlaceKind>(serde_json::json!("hub")).unwrap(), PlaceKind::Hub);
    assert!(serde_json::from_value::<PlaceKind>(serde_json::json!("ci")).is_err());

    // A whole place row from an older record.
    let mut w = World::new();
    let ci = w.place("The CI server", 4);
    let mut row = serde_json::to_value(w.store.find::<Place>(ci.as_str()).unwrap().unwrap()).unwrap();
    row["kind"] = serde_json::json!("job_server");
    let read: Place = serde_json::from_value(row).unwrap();
    assert_eq!(read.kind, PlaceKind::Node);

    // A command from an older client too.
    let add: PlaceAdd = serde_json::from_value(serde_json::json!({
        "name": "the builder", "kind": "job_server", "where": "away", "at_once": 2, "when_full": { "then": "next" }
    }))
    .unwrap();
    assert_eq!(add.kind, PlaceKind::Node);

    // Never advertised.
    for schema in [
        serde_json::to_string(&schemars::schema_for!(PlaceKind)).unwrap(),
        serde_json::to_string(&schemars::schema_for!(PlaceAdd)).unwrap(),
        serde_json::to_string(&schemars::schema_for!(PlaceUpdate)).unwrap(),
    ] {
        assert!(!schema.contains("job_server"), "{schema}");
    }
    assert!(!DEFAULT_JOB_RULE.to_lowercase().contains("job server"));
}

fn switch(place: &PlaceId, state: PlaceState) -> Command {
    Command::PlaceUpdate(PlaceUpdate { region: None, 
        place: place.clone(),
        name: None,
        kind: None,
        at_once: None,
        when_full: None,
        state: Some(state),
        keeps_idle: None,
        updates: None,
        clear_keeps_idle: false,
    })
}

/// The hub is not a place to try: with no place that takes threads, a
/// thread starts where the hub finds room. A project whose only place for
/// threads is off waits for it (a thread is never borrowed onto a place its
/// project does not list); on again, it starts there. A thread kept to a
/// place that is off waits for that place.
#[test]
fn a_thread_offered_only_the_hub_or_places_off_waits_for_its_place() {
    let mut w = World::new();
    let hub: PlaceId = made(&w.ok(w.member(), add("The workspace server", PlaceKind::Hub, 4)));
    let first = w.thread(None, "Fix the build");
    assert_eq!(w.hub(wants(&first)).unwrap().output, Output::Started);
    assert_eq!(thread(&w, &first).place, None);
    assert!(w.store.all::<QueueEntry>().unwrap().is_empty());

    // A project that offers only the hub for its jobs and a node that is
    // off for its threads: the same.
    let studio = w.place("The studio machine", 2);
    let launch = w.project("Spring launch");
    w.ok(w.member(), places(&launch, &[&studio], &[&hub]));
    w.ok(w.member(), switch(&studio, PlaceState::Off));
    let second = w.thread(Some(&launch), "The figures");
    match w.hub(wants(&second)).unwrap().output {
        Output::Queued { waits_for, .. } => assert_eq!(waits_for, Capacity::Place { place: studio.clone() }),
        other => panic!("a thread whose place is off gave {other:?}"),
    }
    assert_eq!(thread(&w, &second).place, None);

    // On again, the one waiting starts there, and the next is tried there first.
    w.ok(w.member(), switch(&studio, PlaceState::On));
    assert_eq!(thread(&w, &second).place, Some(studio.clone()));
    let third = w.thread(Some(&launch), "The copy");
    assert_eq!(w.hub(wants(&third)).unwrap().output, Output::Started);
    assert_eq!(thread(&w, &third).place, Some(studio.clone()));

    // Kept there, a thread waits for it while it is off.
    let kept = w.thread(Some(&launch), "The slides");
    w.ok(
        w.member(),
        Command::ThreadPinPlace(ThreadPinPlace {
            thread: kept.clone(),
            place: Some(studio.clone()),
        }),
    );
    w.ok(w.member(), switch(&studio, PlaceState::Off));
    match w.hub(wants(&kept)).unwrap().output {
        Output::Queued { waits_for, .. } => {
            assert_eq!(
                waits_for,
                Capacity::Place {
                    place: studio.clone()
                }
            )
        }
        other => panic!("a kept thread gave {other:?}"),
    }
}

/// A place becomes the hub only when no thread runs there, none is pinned
/// there and no project lists it for threads. One hub at most.
#[test]
fn a_place_becomes_the_hub_only_when_no_thread_needs_it() {
    let mut w = World::new();
    let studio = w.place("The studio machine", 2);
    let launch = w.project("Spring launch");
    w.ok(w.member(), places(&launch, &[&studio], &[]));
    let worker = w.thread(Some(&launch), "The figures");
    w.hub(wants(&worker)).unwrap();
    assert_eq!(thread(&w, &worker).place, Some(studio.clone()));
    let running = w.refused(w.member(), set_kind(&studio, PlaceKind::Hub));
    assert!(running.to_string().contains("running there"), "{running}");

    w.ok(w.member(), places(&launch, &[], &[]));
    let spare = w.place("A spare box", 1);
    let other = w.thread(Some(&launch), "The sources");
    w.ok(
        w.member(),
        Command::ThreadPinPlace(ThreadPinPlace {
            thread: other.clone(),
            place: Some(spare.clone()),
        }),
    );
    let pinned = w.refused(w.member(), set_kind(&spare, PlaceKind::Hub));
    assert!(pinned.to_string().contains("pinned there"), "{pinned}");
    w.ok(
        w.member(),
        Command::ThreadPinPlace(ThreadPinPlace {
            thread: other.clone(),
            place: None,
        }),
    );
    let server = w.place("The workspace server", 4);
    w.ok(w.member(), places(&launch, &[&server], &[]));
    let listed = w.refused(w.member(), set_kind(&server, PlaceKind::Hub));
    assert!(listed.to_string().contains("Spring launch"), "{listed}");
    w.ok(w.member(), places(&launch, &[], &[&server]));
    let changed = w.ok(w.member(), set_kind(&server, PlaceKind::Hub));
    assert_eq!(
        events_of(&changed.events, EventKind::PlaceUpdated)[0].detail["kind"],
        "hub"
    );

    assert!(matches!(
        w.refused(w.member(), add("Another server", PlaceKind::Hub, 2)),
        Rejected::Conflict { .. }
    ));
    assert!(matches!(
        w.refused(w.member(), set_kind(&spare, PlaceKind::Hub)),
        Rejected::Conflict { .. }
    ));
    // A place made the hub by mistake goes back to a node.
    w.ok(w.member(), set_kind(&server, PlaceKind::Node));
    // The kind is the member's.
    let agent = w.thread(None, "Setting up");
    let asked = w.ok(World::agent(&agent), set_kind(&spare, PlaceKind::Hub));
    assert!(
        matches!(asked.output, Output::Raised { .. }),
        "{:?}",
        asked.output
    );
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 32, ..ProptestConfig::default() })]

    /// Whatever kinds the places are and in whatever order a project lists
    /// them, no thread ever runs on the hub.
    #[test]
    fn no_thread_runs_on_the_hub(
        kinds in prop::collection::vec(0u8..2, 3),
        order in prop::collection::vec(0usize..3, 1..4),
        threads in 1usize..6,
    ) {
        let mut w = World::new();
        let mut ids = Vec::new();
        for (n, kind) in kinds.iter().enumerate() {
            let kind = match kind {
                0 if !ids.iter().any(|(_, k)| *k == PlaceKind::Hub) => PlaceKind::Hub,
                _ => PlaceKind::Node,
            };
            let id: PlaceId = made(&w.ok(w.member(), add(&format!("Place {n}"), kind, 1)));
            ids.push((id, kind));
        }
        let launch = w.project("Spring launch");
        let listed: Vec<&PlaceId> = order.iter().map(|n| &ids[*n].0).collect();
        let takes = order.iter().all(|n| ids[*n].1.takes_threads());
        let set = w.send(w.member(), places(&launch, &listed, &[]));
        prop_assert_eq!(set.is_ok(), takes);
        for n in 0..threads {
            let t = w.thread(Some(&launch), &format!("Thread {n}"));
            let _ = w.hub(wants(&t));
        }
        for t in w.store.all::<Thread>().unwrap() {
            if let Some(place) = &t.place {
                let kind = ids.iter().find(|(id, _)| id == place).map(|(_, k)| *k);
                prop_assert_ne!(kind, Some(PlaceKind::Hub));
            }
        }
    }
}
