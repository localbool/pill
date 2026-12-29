//! A message to a thread (`thread.send`, `thread.send_attached`, and the
//! sibling that reaches a turn, `thread.steer`) from a thread outside the
//! sealed compartment that thread's work is in reads, word for word, as a
//! message to an id that names no thread: live or archived, running or not,
//! nothing is queued or steered, and no answer tells it apart from a missing
//! one. The rule holds both ways: nothing leaves a sealed compartment
//! either. A thread of sealed work (or one that straddles the wall) writing
//! to an open thread, Home's or the owner's assistant's included, is told
//! the same. The member, the hub, a routine, the thread itself, threads of
//! the same compartment and any message between open threads are let
//! through as before. `thread.interrupt` is refused identically as missing
//! across a sealed wall too, but between threads that see one another it is
//! governed by `may_manage_thread` (who manages whom), not by this rule.
//!
//! `#5505 F2`, `itm_01M9G8Q8NA3RNJ56A0B7P7ZQKP`; both ways: `#5942 P2-2`,
//! `itm_01M9GTS0D76T68XN8459JHTDR0`.
//!
//! Run with `cargo test -p pill-record --test sealed_commands sealed_thread_send_visibility::`.

use crate::common;

use common::*;
use pill_proto::attach::SendAttached;
use pill_proto::command::*;
use pill_proto::*;
use serde_json::{json, Value};

const GHOST: &str = "thr_01JD0000000000000000000000";
const OWNER_PHONE: &str = "+15550100";
const SENDBLUE: &str = "dev.pill.sendblue";

fn command(name: &str, args: Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"))
}

fn ghost() -> ThreadId {
    GHOST.parse().expect("a well-formed thread id")
}

fn row(w: &World, thread: &ThreadId) -> Thread {
    w.store.find::<Thread>(thread.as_str()).unwrap().expect("the thread is there")
}

fn says(thread: &ThreadId) -> Command {
    Command::ThreadSend(ThreadText { thread: thread.clone(), text: "Peek inside".into(), mentions: Vec::new(), execution_target: None, draft: None })
}

fn attached(thread: &ThreadId, steer: bool) -> Command {
    Command::ThreadSendAttached(SendAttached {
        thread: thread.clone(),
        text: "Peek inside, attached".into(),
        notes: Vec::new(),
        refs: Vec::new(),
        events: Vec::new(),
        steer,
        mentions: Vec::new(),
        attachments: Vec::new(),
        files: Vec::new(),
        stored: Vec::new(),
        promoted_files: Vec::new(),
        execution_target: None,
        draft: None,
    })
}

fn steer(thread: &ThreadId) -> Command {
    Command::ThreadSteer(ThreadText { thread: thread.clone(), text: "Peek inside".into(), mentions: Vec::new(), execution_target: None, draft: None })
}

fn interrupt(thread: &ThreadId) -> Command {
    Command::ThreadInterrupt(OnThread { thread: thread.clone() })
}

fn wants(thread: &ThreadId) -> Command {
    Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: false, move_up_only_if_queued: false })
}

/// Every way a thread writes to another, or reaches its turn.
type Make = fn(&ThreadId) -> Command;
fn sweep() -> Vec<(&'static str, Make)> {
    vec![
        ("thread.send", says),
        ("thread.send_attached", |t| attached(t, false)),
        ("thread.send_attached, steer", |t| attached(t, true)),
        ("thread.steer", steer),
        ("thread.interrupt", interrupt),
    ]
}

/// A refusal of a thread kept from the caller reads as one of a thread that
/// is not there, word for word once each names the id it was given.
fn read_alike(kept: &Rejected, kept_id: &ThreadId, missing: &Rejected, what: &str) {
    let (Rejected::NotFound { row: kept_row }, Rejected::NotFound { row: missing_row }) = (kept, missing) else {
        panic!("{what}: refused as {kept:?} and {missing:?}, not both as nothing");
    };
    assert_eq!(kept_row.kind, RowKind::Thread, "{what}: {kept:?}");
    assert_eq!(missing_row.kind, RowKind::Thread, "{what}: {missing:?}");
    assert_eq!(kept_row.id, kept_id.as_str(), "{what}: the refusal names another row than the one given");
    assert_eq!(missing_row.id, GHOST, "{what}");
    assert_eq!(
        format!("{kept} | {kept:?}").replace(kept_id.as_str(), "<id>"),
        format!("{missing} | {missing:?}").replace(GHOST, "<id>"),
        "{what}: a sealed thread and a missing one read apart"
    );
}

/// Not refused as a missing thread: whatever else a command says of a
/// thread the caller may see, it never reads as nothing.
fn not_hidden(result: Result<Applied, Rejected>, thread: &ThreadId, what: &str) {
    if let Err(Rejected::NotFound { row }) = &result {
        assert!(!(row.kind == RowKind::Thread && row.id == thread.as_str()), "{what}: a thread the caller may see was refused as nothing");
    }
}

struct Walls {
    client_a: ProjectId,
    client_b: ProjectId,
    client_c: ProjectId,
    launch: ProjectId,
}

/// Two sealed compartments (A: Client A and Client B; C: Client C) and an
/// open project. Client A's threads may run on a place of their own.
fn walls(w: &mut World) -> Walls {
    let a: CompartmentId = made(&w.ok(w.member(), command("compartment.create", json!({ "name": "A", "sealed": true }))));
    let c: CompartmentId = made(&w.ok(w.member(), command("compartment.create", json!({ "name": "C", "sealed": true }))));
    let client_a = w.project("Client A");
    let client_b = w.project("Client B");
    let client_c = w.project("Client C");
    for (project, compartment) in [(&client_a, &a), (&client_b, &a), (&client_c, &c)] {
        w.ok(w.member(), command("project.set_compartment", json!({ "project": project, "compartment": compartment })));
    }
    let launch = w.project("Spring launch");
    // A sealed project uses only a place that names its compartment.
    let place = w.place("Client A's machine", 4);
    w.ok(
        w.member(),
        Command::ReachSet(ReachSet {
            inherit: false,
            target: ReachTarget::Place { place: place.clone() },
            reach: Some(Reach { projects: ProjectReach::Compartments { compartments: vec![a.clone()] }, ..Reach::nowhere() }),
            force: true,
        }),
    );
    w.ok(
        w.member(),
        Command::ProjectSetPlaces(ProjectSetPlaces {
            project: client_a.clone(),
            threads: Some(vec![PlaceSwitch { place, on: true }]),
            jobs: None,
            job_box: None,
        }),
    );
    Walls { client_a, client_b, client_c, launch }
}

/// The owner's own conversation with the assistant, on an iMessage line.
fn owners_assistant(w: &mut World) -> ThreadId {
    let plugin = PluginInstall {
        id: SENDBLUE.into(),
        name: "iMessage".into(),
        version: "1.0.0".into(),
        kind: "channel".into(),
        manifest_hash: "sha256:1".into(),
        source: PluginSource::BuiltIn,
        package: format!("/hub/plugins/{SENDBLUE}"),
        permissions: PluginPermissions::default(),
        offers: PluginOffers {
            audience: Audience::Groups,
            addresses: vec!["phone".into(), "email".into(), "group_id".into()],
            voices: false,
            ..PluginOffers::default()
        },
    };
    w.hub(Command::HubPluginBuiltIn(plugin)).unwrap();
    let owner = ChannelAddress { kind: "phone".into(), address: OWNER_PHONE.into() };
    w.ok(
        w.member(),
        Command::ChannelAdd(ChannelAdd {
            name: "imessage".into(),
            plugin: Some(SENDBLUE.into()),
            assistant: true,
            member_address: Some(owner.clone()),
            ..ChannelAdd::default()
        }),
    );
    w.ok(Actor::Hub, Command::HubChannelReceived(ChannelReceived::text("imessage", owner, "what's on today?", 1)));
    w.store
        .all::<Thread>()
        .unwrap()
        .into_iter()
        .find(|t| t.assistant.as_ref().is_some_and(|tag| tag.contact_tier == Tier::Owner))
        .expect("the owner's conversation")
        .id
}

/// A thread the member starts with a parent: a helper of it, in a project
/// or outside any.
fn helper_of(w: &mut World, parent: &ThreadId, project: Option<&ProjectId>, title: &str) -> ThreadId {
    let mut create = new_thread(project, title);
    create.parent = Some(ThreadParent { thread: parent.clone(), parent_as: ParentAs::Helper });
    made(&w.ok(w.member(), Command::ThreadCreate(create)))
}

/// An open project's thread with a turn in progress, on a place of the
/// project's own.
fn running_open(w: &mut World, project: &ProjectId, title: &str) -> ThreadId {
    let place = w.place(&format!("{title}'s machine"), 4);
    w.ok(
        w.member(),
        Command::ProjectSetPlaces(ProjectSetPlaces { project: project.clone(), threads: Some(vec![PlaceSwitch { place, on: true }]), jobs: None, job_box: None }),
    );
    let thread = w.thread(Some(project), title);
    w.hub(wants(&thread)).unwrap();
    assert_eq!(row(w, &thread).state, ThreadState::Running, "{title}: the place runs it");
    thread
}

/// What a refused message would have left behind: nothing queued, no turn
/// steered or stopped.
fn untouched(w: &World, thread: &ThreadId, before: &Thread, what: &str) {
    let now = row(w, thread);
    assert_eq!(now.queued.len(), before.queued.len(), "{what}: a message was queued in the sealed thread");
    assert_eq!((now.state, now.turn.clone()), (before.state, before.turn.clone()), "{what}: the sealed thread's turn was touched");
}

/// Threads outside the compartment (an open project's Hive and worker, a
/// thread outside projects, the owner's assistant, and a thread of another
/// sealed compartment) are told a sealed thread, live or archived, running
/// or not, is not there, exactly as an id that names no thread is, by
/// every command that writes to a thread or reaches its turn. Nothing of it
/// changes.
#[test]
fn a_sealed_thread_reads_as_missing_to_every_thread_outside_its_compartment() {
    let mut w = World::new();
    let Walls { client_a, client_c, launch, .. } = walls(&mut w);
    let open_hive = w.hive(&launch);
    let open_worker = w.thread(Some(&launch), "Print quotes");
    let home = w.thread(None, "Setting up");
    let assistant = owners_assistant(&mut w);
    let other_sealed = w.thread(Some(&client_c), "Client C notes");

    let live = w.thread(Some(&client_a), "Client A plans");
    let archived = w.thread(Some(&client_a), "Client A, last year");
    w.ok(w.member(), command("thread.archive", json!({ "thread": archived })));
    let running = w.thread(Some(&client_a), "Client A, running");
    w.hub(wants(&running)).unwrap();
    assert_eq!(row(&w, &running).state, ThreadState::Running, "the place runs it");

    let outsiders = [("open Hive", &open_hive), ("open worker", &open_worker), ("thread outside projects", &home), ("owner's assistant", &assistant), ("other sealed compartment", &other_sealed)];
    for (target, sealed) in [("live", &live), ("archived", &archived), ("running", &running)] {
        for (who, by) in outsiders {
            for (what, make) in sweep() {
                let what = format!("{who} -> {target}, {what}");
                let before = row(&w, sealed);
                let kept = w.refused(World::agent(by), make(sealed));
                let gone = w.refused(World::agent(by), make(&ghost()));
                read_alike(&kept, sealed, &gone, &what);
                untouched(&w, sealed, &before, &what);
            }
        }
    }
}

/// The member, the hub, the thread itself, its project's Hive and a thread
/// of another project in the same compartment reach a sealed thread as
/// before: queued and steered, and an archived one is refused as archived.
/// Steering or stopping it is the member's, the hub's, its own, its
/// starters' or its Hive's: a worker of another project, which sees it but
/// did not start it, is refused (`NotAllowed`, never as a thread that is
/// not there; itm_01M9FBT71B51DMVZ7Q2BDF7PQ3, `#5942 P2-3`).
#[test]
fn a_sealed_thread_is_reached_from_inside_its_compartment_and_by_the_member_and_hub() {
    let mut w = World::new();
    let Walls { client_a, client_b, .. } = walls(&mut w);
    let client_hive = w.hive(&client_a);
    let sealed = w.thread(Some(&client_a), "Client A plans");
    let neighbour = w.thread(Some(&client_b), "Client B notes");

    for (who, by) in [("member", w.member()), ("hub", Actor::Hub), ("itself", World::agent(&sealed)), ("own Hive", World::agent(&client_hive)), ("same compartment", World::agent(&neighbour))] {
        let queued = row(&w, &sealed).queued.len();
        let sent = w.send(by.clone(), says(&sealed)).unwrap_or_else(|r| panic!("{who}, thread.send: {r}"));
        assert!(matches!(sent.output, Output::MessageQueued { .. }), "{who}: {:?}", sent.output);
        let sent = w.send(by.clone(), attached(&sealed, false)).unwrap_or_else(|r| panic!("{who}, thread.send_attached: {r}"));
        assert!(matches!(sent.output, Output::MessageQueued { .. }), "{who}: {:?}", sent.output);
        assert_eq!(row(&w, &sealed).queued.len(), queued + 2, "{who}: both messages are queued");
        // A worker of another project steers and stops only its own line
        // (itm_01M9FBT71B51DMVZ7Q2BDF7PQ3, #6794 P2-1): refused as not its,
        // never as a thread that is not there.
        if who == "same compartment" {
            for command in [steer(&sealed), interrupt(&sealed)] {
                let refused = w.refused(by.clone(), command);
                assert!(matches!(refused, Rejected::NotAllowed { .. }), "{who}: {refused}");
            }
            continue;
        }
        // No turn runs: the steer is refused for that, and an interrupt has
        // nothing to stop; neither says the thread is not there.
        let refused = w.refused(by.clone(), steer(&sealed));
        assert!(matches!(refused, Rejected::Conflict { .. }) && refused.to_string().contains("send"), "{who}: {refused}");
        let skipped = w.send(by.clone(), interrupt(&sealed)).unwrap_or_else(|r| panic!("{who}, thread.interrupt: {r}"));
        assert!(matches!(skipped.output, Output::Skipped { .. }), "{who}: {:?}", skipped.output);
    }

    // A running turn is steered from inside by its Hive, and stopped; a
    // worker of another project does neither.
    w.hub(wants(&sealed)).unwrap();
    assert_eq!(row(&w, &sealed).state, ThreadState::Running);
    let steered = w.ok(World::agent(&client_hive), steer(&sealed));
    assert_eq!(events_of(&steered.events, EventKind::ThreadSteered).len(), 1);
    for command in [steer(&sealed), interrupt(&sealed)] {
        let refused = w.refused(World::agent(&neighbour), command);
        assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused}");
    }
    // A neighbour sees it but does not answer for it: it does not stop it.
    let before = row(&w, &sealed);
    let refused = w.refused(World::agent(&neighbour), interrupt(&sealed));
    assert!(matches!(refused, Rejected::NotAllowed { .. }), "same compartment, thread.interrupt: {refused:?}");
    untouched(&w, &sealed, &before, "same compartment, thread.interrupt");
    let stopped = w.ok(World::agent(&client_hive), interrupt(&sealed));
    assert_eq!(events_of(&stopped.events, EventKind::ThreadInterruptAsked).len(), 1);

    // Archived, it is refused from inside as archived, as before: only an
    // outsider is told it is not there. The member's message is the one
    // thing that brings it back (below).
    let archived = w.thread(Some(&client_a), "Client A, last year");
    w.ok(w.member(), command("thread.archive", json!({ "thread": archived })));
    for (who, by) in [("member", w.member()), ("own Hive", World::agent(&client_hive)), ("same compartment", World::agent(&neighbour))] {
        for (what, make) in [("thread.send", says as Make), ("thread.interrupt", interrupt)] {
            if who == "member" && what == "thread.send" {
                continue;
            }
            let refused = w.refused(by.clone(), make(&archived));
            if who == "same compartment" && what == "thread.interrupt" {
                // Who answers for it is asked first: never told it is not there.
                assert!(matches!(refused, Rejected::NotAllowed { .. }), "{who}, {what}: {refused:?}");
                continue;
            }
            assert!(matches!(refused, Rejected::Conflict { .. }) && refused.to_string().contains("archived"), "{who}, {what}: {refused}");
        }
    }
    // The member writing in it brings it back, and the message is queued.
    let sent = w.ok(w.member(), says(&archived));
    assert_eq!(events_of(&sent.events, EventKind::ThreadUnarchived).len(), 1);
    assert_eq!(row(&w, &archived).state, ThreadState::Asleep);
}

/// Between open threads a Hive, a thread outside projects, the owner's
/// assistant and a worker write to one another as before. Who interrupts
/// is `run::may_manage_thread`: the owner's assistant and a thread outside
/// projects any thread they see; a Hive any of its own project; a Hive
/// elsewhere and a project's worker only what they answer for, else refused
/// as not allowed, never as not there.
#[test]
fn open_threads_still_write_to_one_another() {
    let mut w = World::new();
    let Walls { launch, .. } = walls(&mut w);
    let open_hive = w.hive(&launch);
    let open_worker = w.thread(Some(&launch), "Print quotes");
    let sibling = w.thread(Some(&launch), "Book the venue");
    let home = w.thread(None, "Setting up");
    let assistant = owners_assistant(&mut w);
    for (from, by) in [("open Hive", &open_hive), ("owner's assistant", &assistant), ("thread outside projects", &home), ("open worker", &sibling)] {
        for (to, target) in [("open worker", &open_worker), ("thread outside projects", &home)] {
            if by == target {
                continue;
            }
            for (what, make) in [("thread.send", says as Make), ("thread.send_attached", |t: &ThreadId| attached(t, false))] {
                let sent = w.send(World::agent(by), make(target)).unwrap_or_else(|r| panic!("{from} -> {to}, {what}: {r}"));
                assert!(matches!(sent.output, Output::MessageQueued { .. }), "{from} -> {to}, {what}: {:?}", sent.output);
            }
            let what = format!("{from} -> {to}, thread.interrupt");
            if by == &sibling || (by == &open_hive && target == &home) {
                let refused = w.refused(World::agent(by), interrupt(target));
                assert!(matches!(refused, Rejected::NotAllowed { .. }), "{what}: {refused:?}");
                continue;
            }
            // No turn runs: there is nothing to stop.
            let skipped = w.send(World::agent(by), interrupt(target)).unwrap_or_else(|r| panic!("{what}: {r}"));
            assert!(matches!(skipped.output, Output::Skipped { .. }), "{what}: {:?}", skipped.output);
        }
    }
}

/// Lineage: a helper outside projects works for its sealed parent, so it is
/// sealed work. Parent and helper write to each other; every thread outside
/// the compartment is told it is not there. A thread of an open project
/// handed down from a sealed root straddles the wall: no outsider sees it,
/// nor does the compartment's work (it is not wholly inside), and the
/// member still reaches it.
#[test]
fn a_helper_or_straddler_under_a_sealed_thread_is_sealed_work() {
    let mut w = World::new();
    let Walls { client_a, launch, .. } = walls(&mut w);
    let open_worker = w.thread(Some(&launch), "Print quotes");
    let home = w.thread(None, "Setting up");
    let parent = w.thread(Some(&client_a), "Client A plans");
    let neighbour = w.thread(Some(&client_a), "Client A notes");
    let helper = helper_of(&mut w, &parent, None, "Client A, the numbers");
    let straddler = helper_of(&mut w, &parent, Some(&launch), "Spring launch, from Client A");

    // Parent and helper, and the compartment's other work, reach the helper.
    for (who, by, to) in [("parent -> helper", &parent, &helper), ("helper -> parent", &helper, &parent), ("same compartment -> helper", &neighbour, &helper)] {
        let sent = w.send(World::agent(by), says(to)).unwrap_or_else(|r| panic!("{who}: {r}"));
        assert!(matches!(sent.output, Output::MessageQueued { .. }), "{who}: {:?}", sent.output);
    }

    // Outsiders see neither the helper nor the straddler.
    for (target, sealed) in [("helper", &helper), ("straddler", &straddler)] {
        for (who, by) in [("open worker", &open_worker), ("thread outside projects", &home)] {
            for (what, make) in sweep() {
                let what = format!("{who} -> {target}, {what}");
                let before = row(&w, sealed);
                let kept = w.refused(World::agent(by), make(sealed));
                let gone = w.refused(World::agent(by), make(&ghost()));
                read_alike(&kept, sealed, &gone, &what);
                untouched(&w, sealed, &before, &what);
            }
        }
    }

    // The straddler is not wholly inside, so the compartment's work does
    // not see it either, as the threads index does not; the member does.
    let kept = w.refused(World::agent(&neighbour), says(&straddler));
    let gone = w.refused(World::agent(&neighbour), says(&ghost()));
    read_alike(&kept, &straddler, &gone, "same compartment -> straddler");
    let sent = w.ok(w.member(), says(&straddler));
    assert!(matches!(sent.output, Output::MessageQueued { .. }), "{:?}", sent.output);
    // And it writes to itself.
    let sent = w.ok(World::agent(&straddler), says(&straddler));
    assert!(matches!(sent.output, Output::MessageQueued { .. }), "{:?}", sent.output);
}

/// A caller whose own row is gone sees no sealed thread: it fails closed,
/// refused alike for a sealed thread and a missing id, and nothing of the
/// sealed thread changes.
///
/// This pins `setting::guard`'s gone-caller refusal, which answers before
/// any command runs and names the caller itself, not the thread it wrote
/// to: so the refusal names `gone_caller`. `kept_from_sender` fails closed
/// on a gone caller too, behind it, as defense in depth.
#[test]
fn a_caller_whose_row_is_gone_sees_no_sealed_thread() {
    let mut w = World::new();
    let Walls { client_a, .. } = walls(&mut w);
    let sealed = w.thread(Some(&client_a), "Client A plans");
    let gone_caller: ThreadId = "thr_01JD0000000000000000000001".parse().unwrap();
    for (what, make) in sweep() {
        let before = row(&w, &sealed);
        let kept = w.refused(World::agent(&gone_caller), make(&sealed));
        let gone = w.refused(World::agent(&gone_caller), make(&ghost()));
        assert!(
            matches!(&kept, Rejected::NotFound { row } if row.kind == RowKind::Thread && row.id == gone_caller.as_str()),
            "gone caller, {what}: refused as {kept:?}, not as the gone caller itself (setting::guard)"
        );
        assert_eq!(
            format!("{kept} | {kept:?}").replace(sealed.as_str(), "<id>"),
            format!("{gone} | {gone:?}").replace(GHOST, "<id>"),
            "gone caller, {what}: a sealed thread and a missing one read apart"
        );
        untouched(&w, &sealed, &before, what);
    }
}

/// Refused as a missing id, word for word, and nothing of `target` changes;
/// or, when the message was let through or refused for anything else, the
/// leak is noted (so one run names every path that lets work out).
fn kept_or_leaked(w: &mut World, by: &ThreadId, target: &ThreadId, make: Make, what: &str, leaks: &mut Vec<String>) {
    let before = row(w, target);
    match w.send(World::agent(by), make(target)) {
        Err(kept @ Rejected::NotFound { .. }) => {
            let gone = w.refused(World::agent(by), make(&ghost()));
            read_alike(&kept, target, &gone, what);
            untouched(w, target, &before, what);
        }
        Ok(applied) => leaks.push(format!("{what}: let through ({:?})", applied.output)),
        Err(other) => leaks.push(format!("{what}: refused as {other:?}, not as a missing thread")),
    }
}

fn no_leaks(leaks: Vec<String>) {
    assert!(leaks.is_empty(), "work left the sealed compartment:\n{}", leaks.join("\n"));
}

/// Nothing leaves a sealed compartment by a thread's message: a thread of
/// sealed work (a project's thread, its Hive, a helper outside projects
/// held to a sealed root) writing to, steering or interrupting an open
/// project's thread (live, archived or running), a thread outside projects or the
/// owner's assistant is told, word for word, that it is not there, by
/// every command of the sweep, `thread.send_attached` and plain
/// `thread.send` alike. Nothing of the open thread changes.
#[test]
fn nothing_leaves_a_sealed_compartment_by_a_threads_message() {
    let mut w = World::new();
    let Walls { client_a, client_c, launch, .. } = walls(&mut w);
    let open_hive = w.hive(&launch);
    let open_worker = w.thread(Some(&launch), "Print quotes");
    let open_archived = w.thread(Some(&launch), "Spring launch, last year");
    w.ok(w.member(), command("thread.archive", json!({ "thread": open_archived })));
    let open_running = running_open(&mut w, &launch, "Spring launch, running");
    let home = w.thread(None, "Setting up");
    let assistant = owners_assistant(&mut w);

    let sealed_worker = w.thread(Some(&client_a), "Client A plans");
    let sealed_hive = w.hive(&client_a);
    let sealed_helper = helper_of(&mut w, &sealed_worker, None, "Client A, the numbers");
    let other_sealed = w.thread(Some(&client_c), "Client C notes");

    let insiders = [("sealed worker", &sealed_worker), ("sealed Hive", &sealed_hive), ("sealed helper outside projects", &sealed_helper), ("other sealed compartment", &other_sealed)];
    let open = [("open Hive", &open_hive), ("open worker", &open_worker), ("archived open thread", &open_archived), ("running open thread", &open_running), ("thread outside projects", &home), ("owner's assistant", &assistant)];
    let mut leaks = Vec::new();
    for (who, by) in insiders {
        for (target, to) in open {
            for (what, make) in sweep() {
                kept_or_leaked(&mut w, by, to, make, &format!("{who} -> {target}, {what}"), &mut leaks);
            }
        }
    }
    no_leaks(leaks);
    assert_eq!(row(&w, &open_running).state, ThreadState::Running, "the open thread's turn runs on, untouched");
}

/// A thread that straddles the wall (an open project's thread handed down
/// from a sealed root) bridges nothing: it writes to no open thread either
/// (an open project's, running or not, one outside projects, the owner's
/// assistant), and is
/// told each is not there, word for word as a missing id. The member still
/// reaches it, and it writes to itself.
#[test]
fn a_straddler_writes_to_no_open_thread() {
    let mut w = World::new();
    let Walls { client_a, launch, .. } = walls(&mut w);
    let open_hive = w.hive(&launch);
    let open_worker = w.thread(Some(&launch), "Print quotes");
    let home = w.thread(None, "Setting up");
    let assistant = owners_assistant(&mut w);
    let parent = w.thread(Some(&client_a), "Client A plans");
    let straddler = helper_of(&mut w, &parent, Some(&launch), "Spring launch, from Client A");
    let open_running = running_open(&mut w, &launch, "Spring launch, running");

    let mut leaks = Vec::new();
    for (target, to) in [("open Hive", &open_hive), ("open worker", &open_worker), ("running open thread", &open_running), ("thread outside projects", &home), ("owner's assistant", &assistant)] {
        for (what, make) in sweep() {
            kept_or_leaked(&mut w, &straddler, to, make, &format!("straddler -> {target}, {what}"), &mut leaks);
        }
    }
    no_leaks(leaks);
    assert_eq!(row(&w, &open_running).state, ThreadState::Running, "the open thread's turn runs on, untouched");
    let sent = w.ok(w.member(), says(&straddler));
    assert!(matches!(sent.output, Output::MessageQueued { .. }), "{:?}", sent.output);
    let sent = w.ok(World::agent(&straddler), says(&straddler));
    assert!(matches!(sent.output, Output::MessageQueued { .. }), "{:?}", sent.output);
}

/// A thread with sides in two sealed compartments (Client A's thread handed
/// down from a Client C root) is wholly inside neither, so it bridges
/// nothing: it writes to no open thread, running or not, and to no thread
/// of either compartment, its own root's included, and is told each is not
/// there, word for word as a missing id. Nothing of any target changes.
#[test]
fn a_straddler_of_two_sealed_compartments_writes_to_no_thread_but_itself() {
    let mut w = World::new();
    let Walls { client_a, client_b, client_c, launch } = walls(&mut w);
    let open_worker = w.thread(Some(&launch), "Print quotes");
    let open_running = running_open(&mut w, &launch, "Spring launch, running");
    let in_a = w.thread(Some(&client_a), "Client A plans");
    let in_a_too = w.thread(Some(&client_b), "Client B notes");
    let root_in_c = w.thread(Some(&client_c), "Client C notes");
    let in_c = w.thread(Some(&client_c), "Client C, more notes");
    let straddler = helper_of(&mut w, &root_in_c, Some(&client_a), "Client A, from Client C");

    let mut leaks = Vec::new();
    for (target, to) in [
        ("open worker", &open_worker),
        ("running open thread", &open_running),
        ("thread in A", &in_a),
        ("thread in A, another project", &in_a_too),
        ("thread in C", &in_c),
        ("its root in C", &root_in_c),
    ] {
        for (what, make) in sweep() {
            kept_or_leaked(&mut w, &straddler, to, make, &format!("A+C straddler -> {target}, {what}"), &mut leaks);
        }
    }
    no_leaks(leaks);
    assert_eq!(row(&w, &open_running).state, ThreadState::Running, "the open thread's turn runs on, untouched");
    let sent = w.ok(w.member(), says(&straddler));
    assert!(matches!(sent.output, Output::MessageQueued { .. }), "{:?}", sent.output);
    let sent = w.ok(World::agent(&straddler), says(&straddler));
    assert!(matches!(sent.output, Output::MessageQueued { .. }), "{:?}", sent.output);
}

/// What the two-way rule leaves alone: open threads of different open
/// projects and outside projects write to one another; a sealed thread
/// writes to itself by every command and to its compartment's other work;
/// and the member and a routine's run reach sealed and open threads alike.
#[test]
fn the_two_way_rule_keeps_open_inside_self_member_and_routine_messages() {
    let mut w = World::new();
    let Walls { client_a, client_b, launch, .. } = walls(&mut w);
    let fair = w.project("Autumn fair");
    let open_worker = w.thread(Some(&launch), "Print quotes");
    let fair_worker = w.thread(Some(&fair), "Stalls");
    let home = w.thread(None, "Setting up");
    let assistant = owners_assistant(&mut w);
    let sealed = w.thread(Some(&client_a), "Client A plans");
    let neighbour = w.thread(Some(&client_b), "Client B notes");

    // Open to open, across open projects and outside them.
    for (from, by, to, target) in [
        ("Spring launch", &open_worker, "Autumn fair", &fair_worker),
        ("Autumn fair", &fair_worker, "Spring launch", &open_worker),
        ("thread outside projects", &home, "Autumn fair", &fair_worker),
        ("Autumn fair", &fair_worker, "thread outside projects", &home),
        ("owner's assistant", &assistant, "Autumn fair", &fair_worker),
    ] {
        for (what, make) in [("thread.send", says as Make), ("thread.send_attached", |t: &ThreadId| attached(t, false))] {
            let sent = w.send(World::agent(by), make(target)).unwrap_or_else(|r| panic!("{from} -> {to}, {what}: {r}"));
            assert!(matches!(sent.output, Output::MessageQueued { .. }), "{from} -> {to}, {what}: {:?}", sent.output);
        }
        for (what, make) in sweep() {
            not_hidden(w.send(World::agent(by), make(target)), target, &format!("{from} -> {to}, {what}"));
        }
    }

    // Sealed to the same compartment, both ways, and to itself.
    for (from, by, target) in [("Client A -> Client B", &sealed, &neighbour), ("Client B -> Client A", &neighbour, &sealed)] {
        let sent = w.send(World::agent(by), says(target)).unwrap_or_else(|r| panic!("{from}: {r}"));
        assert!(matches!(sent.output, Output::MessageQueued { .. }), "{from}: {:?}", sent.output);
        for (what, make) in sweep() {
            not_hidden(w.send(World::agent(by), make(target)), target, &format!("{from}, {what}"));
        }
    }
    for (what, make) in sweep() {
        not_hidden(w.send(World::agent(&sealed), make(&sealed)), &sealed, &format!("itself, {what}"));
    }

    // The member, and a routine's run (which may only `thread.send`).
    let routine: RoutineId = made(&w.ok(
        w.member(),
        Command::AssistantRoutineUpsert(RoutineUpsert {
            routine: None,
            name: "Morning plan".into(),
            owner: None,
            line: "imessage".into(),
            when: RoutineWhen::Manual,
            text: "Send the plan".into(),
            on: true,
            model: None,
            harness: None,
            effort: None,
            target: None,
            to: None,
            speed: None,
        }),
    ));
    w.hub(Command::HubRunStarted(RunStart { id: None, routine: routine.clone(), asked: true, cause: None })).unwrap();
    let as_routine = Actor::Routine { routine };
    for (to, target) in [("sealed thread", &sealed), ("open worker", &open_worker), ("thread outside projects", &home)] {
        let sent = w.send(w.member(), says(target)).unwrap_or_else(|r| panic!("member -> {to}: {r}"));
        assert!(matches!(sent.output, Output::MessageQueued { .. }), "member -> {to}: {:?}", sent.output);
        let sent = w.send(as_routine.clone(), says(target)).unwrap_or_else(|r| panic!("routine -> {to}: {r}"));
        assert!(matches!(sent.output, Output::MessageQueued { .. }), "routine -> {to}: {:?}", sent.output);
    }
}
