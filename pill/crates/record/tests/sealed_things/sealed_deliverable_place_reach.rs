//! A deliverable's node place is named across sealed walls both ways
//! (`itm_01M9TH7JST6HF33841PS8YHPXR`; `waves/active #12479` F2).
//!
//! `deliverable.register` with a node source naming a place asks whether
//! the caller may name that place (`deliverable::place_reached`), now by
//! the same rule as every other resource (`setting::reach_seen`): sealed
//! work and a straddler are told of no open place they do not cover. A
//! sealed thread naming an open project's place, another sealed
//! compartment's place, or a place that is not there is refused word for
//! word alike, and nothing is recorded. Open work is told of another open
//! project's place as before, and of no sealed one.
//!
//! Run with `cargo test -p pill-record --test sealed_things sealed_deliverable_place_reach::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::RecordStore;
use serde_json::{json, Value};

fn command(name: &str, args: Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"))
}

fn only(projects: &[&ProjectId]) -> Value {
    json!({ "projects": { "kind": "only", "projects": projects }, "threads": { "kind": "none" } })
}

fn seal(w: &mut World, project: &ProjectId, name: &str) {
    let compartment: CompartmentId = made(&w.ok(w.member(), command("compartment.create", json!({ "name": name, "sealed": true }))));
    w.ok(w.member(), command("project.set_compartment", json!({ "project": project, "compartment": compartment })));
}

/// A node paired by the member, and its own place kept for `reach`.
fn node_place(w: &mut World, name: &str, key: &str, reach: Value) -> (NodeId, PlaceId) {
    let node: NodeId = made(&w.ok(w.member(), Command::NodePair(NodePair { id: None, name: name.into(), public_key: format!("sha256:{}", key.repeat(32)) })));
    let place = w.store.all::<Place>().unwrap().into_iter().find(|p| p.node.as_ref() == Some(&node)).expect("a node's own place").id;
    w.ok(w.member(), command("reach.set", json!({ "target": { "kind": "place", "place": place }, "reach": reach, "force": true })));
    (node, place)
}

fn register(node: &NodeId, place: &str, name: &str) -> Command {
    command(
        "deliverable.register",
        json!({
            "name": name,
            "media_type": "text/markdown",
            "source": { "kind": "node", "node": node, "place": place, "path": "/work/plan.md" },
        }),
    )
}

fn snapshot(w: &World) -> (Revision, usize) {
    (w.store.revision(), w.store.all::<Deliverable>().unwrap().len())
}

/// Refused as no place, naming the id it was given; the refusal with the
/// id taken out.
fn refused_as_no_place(w: &mut World, by: &ThreadId, node: &NodeId, place: &str, what: &str) -> String {
    let before = snapshot(w);
    let refused = w.refused(World::agent(by), register(node, place, what));
    let Rejected::NotFound { row } = &refused else { panic!("{what}: refused as {refused:?}, not as no place") };
    assert_eq!((row.kind, row.id.as_str()), (RowKind::Place, place), "{what}: {refused:?}");
    assert_eq!(snapshot(w), before, "{what}: nothing was recorded");
    format!("{refused} | {refused:?} | {}", serde_json::to_string(&refused).unwrap()).replace(place, "<id>")
}

/// Refused as some row that is not there, whichever wall refuses it first;
/// nothing recorded. The refusal with the place's id taken out.
fn refused_as_nothing(w: &mut World, by: &ThreadId, node: &NodeId, place: &str, what: &str) -> String {
    let before = snapshot(w);
    let refused = w.refused(World::agent(by), register(node, place, what));
    assert!(matches!(&refused, Rejected::NotFound { .. }), "{what}: refused as {refused:?}, not as nothing");
    assert_eq!(snapshot(w), before, "{what}: nothing was recorded");
    format!("{refused} | {refused:?} | {}", serde_json::to_string(&refused).unwrap()).replace(place, "<id>")
}

fn told_of(w: &mut World, by: &ThreadId, node: &NodeId, place: &PlaceId, what: &str) {
    w.send(World::agent(by), register(node, place.as_str(), what)).unwrap_or_else(|err| panic!("{what}: {err:?}"));
}

/// A thread of `project` the member gave `/work` to read, on any machine
/// (a task's paths; the folder a thread works in is only its own machine's).
fn works_in_work(w: &mut World, project: &ProjectId, title: &str) -> ThreadId {
    let mut create = new_thread(Some(project), title);
    create.paths = vec!["/work".into()];
    made(&w.ok(w.member(), Command::ThreadCreate(create)))
}

struct Walls {
    worker: ThreadId,
    inside: ThreadId,
    straddler: ThreadId,
    launch: (NodeId, PlaceId),
    office: (NodeId, PlaceId),
    vault: (NodeId, PlaceId),
    safe: (NodeId, PlaceId),
}

fn walls(w: &mut World) -> Walls {
    let launch = w.project("Spring launch");
    let office = w.project("The office move");
    let vault = w.project("Client books");
    let safe = w.project("Board minutes");
    seal(w, &vault, "Client");
    seal(w, &safe, "Board");
    // Each may read `/work`, where the file registered is: a thread names
    // only a file it may read there (`deliverable::thread_reads_on`).
    let worker = works_in_work(w, &launch, "Print the posters");
    let inside = works_in_work(w, &vault, "Close the books");
    let mut create = new_thread(Some(&launch), "Straddles");
    create.paths = vec!["/work".into()];
    create.parent = Some(ThreadParent { thread: inside.clone(), parent_as: ParentAs::Helper });
    let straddler: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(create)));
    Walls {
        worker,
        inside,
        straddler,
        launch: node_place(w, "Launch box", "1a", only(&[&launch])),
        office: node_place(w, "Office box", "2b", only(&[&office])),
        vault: node_place(w, "Vault box", "3c", only(&[&vault])),
        safe: node_place(w, "Board box", "4d", only(&[&safe])),
    }
}

/// From sealed work, an uncovered open place, another sealed compartment's
/// place, and a place that is not there (on the same node) read the same.
#[test]
fn sealed_work_is_told_of_no_open_place_it_does_not_cover() {
    let mut w = World::new();
    let walls = walls(&mut w);
    let ghost = PlaceId::from_ulid(ulid::Ulid::new());
    let inside = walls.inside.clone();
    let (launch_node, launch_place) = walls.launch.clone();
    let (safe_node, safe_place) = walls.safe.clone();

    let open = refused_as_no_place(&mut w, &inside, &launch_node, launch_place.as_str(), "sealed work: an open project's place");
    let gone = refused_as_no_place(&mut w, &inside, &launch_node, ghost.as_str(), "sealed work: a place not there");
    let other = refused_as_no_place(&mut w, &inside, &safe_node, safe_place.as_str(), "sealed work: another sealed compartment's place");
    let gone_there = refused_as_no_place(&mut w, &inside, &safe_node, ghost.as_str(), "sealed work: a place not there, on that node");
    assert_eq!(open, gone, "an open place and one not there read apart to sealed work");
    assert_eq!(other, gone_there, "another sealed place and one not there read apart to sealed work");

    let (vault_node, vault_place) = walls.vault.clone();
    told_of(&mut w, &inside, &vault_node, &vault_place, "sealed work: its own place");
}

/// A straddler (open project, sealed root) registers nothing on an open
/// place, its own project's included: today the project wall refuses it
/// first (`outward::sees_project`), and the place wall would too
/// (`reach_seen`). Either way an open place reads as one not there.
#[test]
fn a_straddler_is_told_of_no_open_place() {
    let mut w = World::new();
    let walls = walls(&mut w);
    let ghost = PlaceId::from_ulid(ulid::Ulid::new());
    let by = walls.straddler.clone();
    for (node, place, what) in [(&walls.launch.0, &walls.launch.1, "its own project's place"), (&walls.office.0, &walls.office.1, "another open project's place")] {
        let seen = refused_as_nothing(&mut w, &by, node, place.as_str(), &format!("a straddler: {what}"));
        let gone = refused_as_nothing(&mut w, &by, node, ghost.as_str(), &format!("a straddler: a place not there ({what})"));
        assert_eq!(seen, gone, "a straddler: {what} and one not there read apart");
    }
}

/// Open work is told of another open project's place, as before, and of no
/// sealed compartment's place.
#[test]
fn open_work_keeps_its_sight_of_open_places() {
    let mut w = World::new();
    let walls = walls(&mut w);
    let ghost = PlaceId::from_ulid(ulid::Ulid::new());
    let by = walls.worker.clone();
    told_of(&mut w, &by, &walls.launch.0, &walls.launch.1, "open work: its own place");
    told_of(&mut w, &by, &walls.office.0, &walls.office.1, "open work: another open project's place");
    let (vault_node, vault_place) = walls.vault.clone();
    let sealed = refused_as_no_place(&mut w, &by, &vault_node, vault_place.as_str(), "open work: a sealed place");
    let gone = refused_as_no_place(&mut w, &by, &vault_node, ghost.as_str(), "open work: a place not there");
    assert_eq!(sealed, gone, "open work: a sealed place and one not there read apart");
}
