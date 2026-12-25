//! `ask.answered` and `ask.answered:<ask>` are events only the hub fires,
//! when an ask is answered: what waits on one is reached only as the
//! answer's reach allows (the asker's own thread and items for the bare
//! name, the ask's own projects for the named one).
//!
//! `thing.report` naming one is refused, `invalid`, for every caller (a
//! thread of another project, open or sealed, a thread of the ask's own
//! project, the member, a check routine, the hub): before the thing is
//! read, so a thing that does not exist is refused alike and a thing that
//! does is left as it was, even when a state or a version came with it.
//! Nothing is appended, no wake fires, no thread is told, no wait resolves.
//!
//! A real answer still fires them, and any other event reported on a
//! thing (`ci.passed`) still fires the wakes and waits on it.
//!
//! Run with `cargo test -p pill-record --test sealed_routines thing_report_reserved_events::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::RecordStore;

const ANY: &str = "ask.answered";

fn specific(ask: &AskId) -> String {
    format!("{ANY}:{ask}")
}

fn text_part(id: &str) -> NewPart {
    let mut part = PartKind::Text.example();
    part["id"] = id.into();
    part["required"] = true.into();
    serde_json::from_value(part).expect("an example is a part")
}

fn raise(thread: &ThreadId) -> Command {
    Command::AskRaise(AskRaise {
        deliverables: Vec::new(),
        retention_sources: Default::default(),
        kept_media: Vec::new(),
        project: None,
        id: None,
        item: None,
        thread: Some(thread.clone()),
        to: None,
        title: "Which venue for the launch?".into(),
        attachments: Vec::new(),
        blocking: false,
        gate: None,
        gates: Vec::new(),
        parts: vec![text_part("p1")],
        together: false,
        brief: pill_proto::Brief {
            context: "A thread asks so its work can go on: this ask is a test fixture.".into(),
            ..Default::default()
        },
        blocks: Vec::new(),
    })
}

fn answer(ask: &AskId) -> Command {
    Command::AskAnswer(AskAnswer {
        retention_sources: Default::default(),
        note_files: Vec::new(),
        note_stored: Vec::new(),
        note_refs: Vec::new(),
        kept_files: Vec::new(),
        ask: ask.clone(),
        part: "p1".into(),
        value: AnswerValue::Text {
            text: "The rooftop.".into(),
        },
        through: "web".into(),
        note: String::new(),
        expect_rev: None,
    })
}

fn set_wake(target: WakeTarget, event: &str) -> Command {
    Command::WakeSet(WakeSet {
        id: None,
        target,
        due_at: None,
        event: Some(event.into()),
    })
}

fn wake_thread(w: &mut World, thread: &ThreadId, event: &str) -> WakeId {
    made(&w.ok(
        w.member(),
        set_wake(
            WakeTarget::Thread {
                thread: thread.clone(),
            },
            event,
        ),
    ))
}

fn wake_item(w: &mut World, item: &ItemId, event: &str) -> WakeId {
    made(&w.ok(w.member(), set_wake(WakeTarget::Item { item: item.clone() }, event)))
}

fn wait_on(w: &mut World, item: &ItemId, event: &str) {
    w.ok(
        w.member(),
        Command::WaitAdd(WaitAdd {
            retention_sources: Default::default(),
            waiter: Waiter::Item { item: item.clone() },
            on: WaitOn::Event {
                pattern: event.into(),
            },
            why: "Goes on once the venue is picked.".into(),
            stuck_after: None,
        }),
    );
}

fn waits(w: &World, item: &ItemId, event: &str) -> bool {
    w.item(item)
        .open_waits()
        .any(|wait| matches!(&wait.on, WaitOn::Event { pattern } if pattern == event))
}

fn wake_state(w: &World, id: &WakeId) -> WakeState {
    w.store.find::<Wake>(id.as_str()).unwrap().expect("the wake is there").state
}

fn woken(w: &World, thread: &ThreadId) -> Vec<QueuedMessage> {
    w.store
        .find::<Thread>(thread.as_str())
        .unwrap()
        .expect("the thread is there")
        .queued
        .into_iter()
        .filter(|m| m.id.starts_with("wake:"))
        .collect()
}

/// The hub's told messages waiting in a thread's queue.
fn told(w: &World, thread: &ThreadId) -> Vec<QueuedMessage> {
    w.store
        .find::<Thread>(thread.as_str())
        .unwrap()
        .expect("the thread is there")
        .queued
        .into_iter()
        .filter(|m| m.id.starts_with("told:"))
        .collect()
}

fn thing(w: &World, id: &ThingId) -> Thing {
    w.store.find::<Thing>(id.as_str()).unwrap().expect("the thing is there")
}

fn report(thing: &ThingId, event: &str, state: Option<&str>, version: Option<&str>) -> Command {
    Command::ThingReport(ThingReport {
        thing: thing.clone(),
        state: state.map(Into::into),
        version: version.map(Into::into),
        event: Some(event.into()),
        check: None,
    })
}

fn sealed_project(w: &mut World, name: &str) -> ProjectId {
    let project = w.project(name);
    let compartment: CompartmentId = made(&w.ok(
        w.member(),
        Command::CompartmentCreate(CompartmentCreate {
            id: None,
            name: format!("{name}'s"),
            sealed: true,
        }),
    ));
    w.ok(
        w.member(),
        Command::ProjectSetCompartment(ProjectSetCompartment {
            project: project.clone(),
            compartment: Some(compartment),
        }),
    );
    project
}

/// A check routine of `project`, mid-run: it may report on a thing.
fn check_routine(w: &mut World, project: &ProjectId) -> Actor {
    let create = serde_json::json!({ "name": "routine.create", "args": {
        "scope": { "kind": "project", "project": project },
        "name": "CI watch", "when": { "kind": "manual" },
        "does": { "kind": "check", "name": "ci" },
    } });
    let routine: RoutineId = made(&w.ok(w.member(), serde_json::from_value(create).unwrap()));
    w.hub(Command::HubRunStarted(RunStart {
        id: None,
        routine: routine.clone(),
        asked: true,
        cause: None,
    }))
    .unwrap();
    Actor::Routine { routine }
}

/// Everything a report could touch, to compare before and after.
#[derive(Debug, PartialEq)]
struct Snapshot {
    revision: Revision,
    events: usize,
    things: Vec<Thing>,
    wakes: Vec<Wake>,
    items: Vec<Item>,
    threads: Vec<Thread>,
}

fn snapshot(w: &World) -> Snapshot {
    Snapshot {
        revision: w.store.revision(),
        events: w.store.events_since(Revision::ZERO).unwrap().len(),
        things: w.store.all::<Thing>().unwrap(),
        wakes: w.store.all::<Wake>().unwrap(),
        items: w.store.all::<Item>().unwrap(),
        threads: w.store.all::<Thread>().unwrap(),
    }
}

/// An ask of a launch project, open, with what waits on its answer: the
/// asker's own wakes and claimed item on the bare name, a sibling thread
/// and items of the project on the ask's own name. A sealed project's
/// thread waits alike on one of its own asks. A thing a report could name.
struct Scene {
    w: World,
    launch: ProjectId,
    vault: ProjectId,
    asker: ThreadId,
    sibling: ThreadId,
    vault_thread: ThreadId,
    outsider: ThreadId,
    ask: AskId,
    vault_ask: AskId,
    claimed: ItemId,
    by_name: ItemId,
    with_wake: ItemId,
    vault_item: ItemId,
    asker_any: WakeId,
    asker_by_name: WakeId,
    sibling_by_name: WakeId,
    item_by_name: WakeId,
    vault_any: WakeId,
    vault_by_name: WakeId,
    pr: ThingId,
}

impl Scene {
    fn new() -> Scene {
        let mut w = World::new();
        let launch = w.project("Spring launch");
        let outcome = w.outcome(&launch, "The launch");
        let asker = w.thread(Some(&launch), "Booking the venue");
        let sibling = w.thread(Some(&launch), "Printing the flyers");
        let (claimed, _) = w.file(w.member(), item_under(&outcome, "Book the venue"));
        let (by_name, _) = w.file(w.member(), item_under(&outcome, "Send the invites"));
        let (with_wake, _) = w.file(w.member(), item_under(&outcome, "Tell the press"));
        w.claim(&asker, &claimed, HOUR).unwrap();

        let vault = sealed_project(&mut w, "Vault");
        let vault_outcome = w.outcome(&vault, "Rotate the keys");
        let vault_thread = w.thread(Some(&vault), "Sealed rotation");
        let (vault_item, _) = w.file(w.member(), item_under(&vault_outcome, "Rotate the broker keys"));
        w.claim(&vault_thread, &vault_item, HOUR).unwrap();

        let open = w.project("Broker merges");
        let outsider = w.thread(Some(&open), "Merge #670");

        let ask: AskId = made(&w.ok(w.member(), raise(&asker)));
        let vault_ask: AskId = made(&w.ok(w.member(), raise(&vault_thread)));

        let asker_any = wake_thread(&mut w, &asker, ANY);
        let asker_by_name = wake_thread(&mut w, &asker, &specific(&ask));
        let sibling_by_name = wake_thread(&mut w, &sibling, &specific(&ask));
        let item_by_name = wake_item(&mut w, &with_wake, &specific(&ask));
        wait_on(&mut w, &claimed, ANY);
        wait_on(&mut w, &by_name, &specific(&ask));
        let vault_any = wake_thread(&mut w, &vault_thread, ANY);
        let vault_by_name = wake_thread(&mut w, &vault_thread, &specific(&vault_ask));
        wait_on(&mut w, &vault_item, ANY);

        let pr: ThingId = made(&w.ok(
            w.member(),
            Command::ThingUpsert(ThingUpsert {
                id: None,
                key: "pr-670".into(),
                kind: "pull_request".into(),
                source: "github".into(),
                title: Some("Rotate the broker keys".into()),
                url: None,
                state: Some("open".into()),
                version: Some("v1".into()),
                project: None,
            }),
        ));

        Scene {
            w,
            launch,
            vault,
            asker,
            sibling,
            vault_thread,
            outsider,
            ask,
            vault_ask,
            claimed,
            by_name,
            with_wake,
            vault_item,
            asker_any,
            asker_by_name,
            sibling_by_name,
            item_by_name,
            vault_any,
            vault_by_name,
            pr,
        }
    }

    fn all_wakes(&self) -> [&WakeId; 6] {
        [
            &self.asker_any,
            &self.asker_by_name,
            &self.sibling_by_name,
            &self.item_by_name,
            &self.vault_any,
            &self.vault_by_name,
        ]
    }

    /// Nothing that waits on an answer has moved.
    fn all_still_wait(&self) {
        let w = &self.w;
        for id in self.all_wakes() {
            assert_eq!(wake_state(w, id), WakeState::Pending, "{id} stays pending");
        }
        assert!(waits(w, &self.claimed, ANY));
        assert!(waits(w, &self.by_name, &specific(&self.ask)));
        assert!(waits(w, &self.vault_item, ANY));
        for thread in [&self.asker, &self.sibling, &self.vault_thread] {
            assert!(woken(w, thread).is_empty(), "{thread} is told nothing");
        }
        let pr = thing(w, &self.pr);
        assert_eq!(pr.state.as_deref(), Some("open"));
        assert_eq!(pr.version.as_deref(), Some("v1"));
    }

    /// Every reserved name a report might try, for the ask of each project.
    fn reserved_names(&self) -> Vec<String> {
        vec![
            ANY.to_owned(),
            specific(&self.ask),
            specific(&self.vault_ask),
            format!("{ANY}:"),
        ]
    }
}

/// Refuses `command` as `actor`: `invalid`, saying why in plain words, and
/// nothing at all changed or appended.
fn refused_with_nothing_changed(w: &mut World, actor: Actor, command: Command, what: &str) {
    let before = snapshot(w);
    let no = w.refused(actor, command);
    assert!(matches!(no, Rejected::Invalid { .. }), "{what}: {no:?}");
    assert!(
        no.to_string().contains("an event only the hub fires"),
        "{what}: {no}"
    );
    assert_eq!(snapshot(w), before, "{what}: nothing changes");
}

/// A thread of another open project, and threads across the sealed wall
/// both ways, reporting a reserved name on a thing (alone, or with a state
/// and a version) are refused; nothing is fired, told, resolved or changed.
#[test]
fn a_thread_of_another_project_is_refused_every_reserved_name() {
    let mut s = Scene::new();
    // The outsider names the launch's ask (open to open) and the vault's
    // (open to sealed); the vault's thread names the launch's (sealed to
    // open). Every caller tries every name.
    let callers = [
        ("an open project's thread", s.outsider.clone()),
        ("the sealed project's thread", s.vault_thread.clone()),
    ];
    for (who, thread) in callers {
        for name in s.reserved_names() {
            let pr = s.pr.clone();
            refused_with_nothing_changed(
                &mut s.w,
                World::agent(&thread),
                report(&pr, &name, None, None),
                &format!("{who}, `{name}`"),
            );
            refused_with_nothing_changed(
                &mut s.w,
                World::agent(&thread),
                report(&pr, &name, Some("merged"), Some("v2")),
                &format!("{who}, `{name}` with a state and a version"),
            );
        }
    }
    s.all_still_wait();
    // Nothing was left for the tick to fire either.
    let ticked = s.w.tick();
    for kind in [
        EventKind::WakeFired,
        EventKind::ThreadMessageQueued,
        EventKind::ItemWoken,
        EventKind::ItemWaitResolved,
    ] {
        assert!(events_of(&ticked, kind).is_empty(), "{kind:?}: {ticked:?}");
    }
    s.all_still_wait();
}

/// Within the ask's own project too, by the asker itself or a sibling,
/// by the member, by a check routine, and by the hub: refused alike.
#[test]
fn every_caller_is_refused_every_reserved_name() {
    let mut s = Scene::new();
    let launch_routine = check_routine(&mut s.w, &s.launch);
    let vault_routine = check_routine(&mut s.w, &s.vault);
    let callers = [
        ("the asking thread", World::agent(&s.asker)),
        ("a thread of the ask's project", World::agent(&s.sibling)),
        ("the member", s.w.member()),
        ("a check routine of the ask's project", launch_routine),
        ("a check routine of the sealed project", vault_routine),
        ("the hub", Actor::Hub),
    ];
    for (who, actor) in callers {
        for name in s.reserved_names() {
            let pr = s.pr.clone();
            refused_with_nothing_changed(
                &mut s.w,
                actor.clone(),
                report(&pr, &name, None, None),
                &format!("{who}, `{name}`"),
            );
            refused_with_nothing_changed(
                &mut s.w,
                actor.clone(),
                report(&pr, &name, Some("merged"), Some("v2")),
                &format!("{who}, `{name}` with a state and a version"),
            );
        }
    }
    s.all_still_wait();
}

/// A thing that does not exist is refused the same way, `invalid`, not
/// `not found`: a reserved name tells nothing of which things exist.
#[test]
fn a_missing_thing_is_refused_alike_and_tells_nothing() {
    let mut s = Scene::new();
    let missing = ThingId::parse("thg_01ARZ3NDEKTSV4RRFFQ69G5FAV").unwrap();
    assert!(s.w.store.find::<Thing>(missing.as_str()).unwrap().is_none());
    let (outsider, vault_thread) = (s.outsider.clone(), s.vault_thread.clone());
    for actor in [World::agent(&outsider), World::agent(&vault_thread), s.w.member()] {
        for name in s.reserved_names() {
            let existing = s.pr.clone();
            let on_missing = {
                let before = snapshot(&s.w);
                let no = s.w.refused(actor.clone(), report(&missing, &name, Some("merged"), Some("v2")));
                assert_eq!(snapshot(&s.w), before, "`{name}` on a missing thing changes nothing");
                no
            };
            let on_existing = s.w.refused(actor.clone(), report(&existing, &name, Some("merged"), Some("v2")));
            assert!(matches!(on_missing, Rejected::Invalid { .. }), "{on_missing:?}");
            assert_eq!(
                on_missing.to_string(),
                on_existing.to_string(),
                "the same words whether the thing exists or not"
            );
        }
    }
    s.all_still_wait();
}

/// Positive control: the answer itself still fires what waits on it, each
/// as far as its reach goes, after the refused reports.
#[test]
fn a_real_answer_still_fires_the_wakes_and_waits_on_it() {
    let mut s = Scene::new();
    let pr = s.pr.clone();
    for name in s.reserved_names() {
        let outsider = s.outsider.clone();
        s.w.refused(World::agent(&outsider), report(&pr, &name, None, None));
    }
    s.all_still_wait();

    let applied = s.w.ok(s.w.member(), answer(&s.ask));
    assert_eq!(s.w.ask(&s.ask).state, AskState::Answered);
    for id in [&s.asker_any, &s.asker_by_name, &s.sibling_by_name, &s.item_by_name] {
        assert_eq!(wake_state(&s.w, id), WakeState::Fired, "{id} fires on the answer");
    }
    assert!(!waits(&s.w, &s.claimed, ANY));
    assert!(!waits(&s.w, &s.by_name, &specific(&s.ask)));
    assert!(!events_of(&applied.events, EventKind::ThreadMessageQueued).is_empty());
    // The sibling hears its wake. The asker hears the answer itself, in
    // the answerer's words, and no wake message beside it.
    assert_eq!(woken(&s.w, &s.sibling).len(), 1, "{:?}", applied.events);
    assert!(woken(&s.w, &s.asker).is_empty(), "{:?}", woken(&s.w, &s.asker));
    let told = told(&s.w, &s.asker);
    assert!(told.iter().any(|m| m.text.contains("The rooftop.")), "{told:?}");
    // The sealed project's own ask is another ask: its waiters still wait.
    assert_eq!(wake_state(&s.w, &s.vault_any), WakeState::Pending);
    assert_eq!(wake_state(&s.w, &s.vault_by_name), WakeState::Pending);
    assert!(waits(&s.w, &s.vault_item, ANY));

    s.w.ok(s.w.member(), answer(&s.vault_ask));
    assert_eq!(wake_state(&s.w, &s.vault_any), WakeState::Fired);
    assert_eq!(wake_state(&s.w, &s.vault_by_name), WakeState::Fired);
    assert!(!waits(&s.w, &s.vault_item, ANY));
}

/// Positive control: another event reported on a thing still fires the
/// wakes and resolves the waits on it, and the report still lands. A
/// thread of another project on the thing's wall fires none of them
/// (`itm_01M9P2HPGC5ATWV60FP23B3X3N`); a thread of their own project does.
#[test]
fn an_ordinary_event_report_still_fires_its_wakes_and_waits() {
    let mut s = Scene::new();
    let ci_wake = wake_thread(&mut s.w, &s.sibling, "ci.passed");
    wait_on(&mut s.w, &s.with_wake, "ci.passed");
    let pr = s.pr.clone();
    let outsider = s.outsider.clone();
    let asker = s.asker.clone();

    // Another project's report lands, but wakes and resolves nothing of
    // the launch's.
    let applied = s.w.ok(World::agent(&outsider), report(&pr, "ci.passed", None, None));
    assert_eq!(events_of(&applied.events, EventKind::ThingReported).len(), 1);
    assert_eq!(wake_state(&s.w, &ci_wake), WakeState::Pending, "another project's report fired the wake");
    assert!(waits(&s.w, &s.with_wake, "ci.passed"), "another project's report resolved the wait");
    assert!(events_of(&applied.events, EventKind::ThreadMessageQueued).is_empty(), "{:?}", applied.events);

    // The launch's own thread fires them.
    let applied = s.w.ok(World::agent(&asker), report(&pr, "ci.passed", Some("merged"), Some("v2")));
    assert_eq!(events_of(&applied.events, EventKind::ThingReported).len(), 1);
    assert_eq!(wake_state(&s.w, &ci_wake), WakeState::Fired);
    assert!(!waits(&s.w, &s.with_wake, "ci.passed"));
    let queued = events_of(&applied.events, EventKind::ThreadMessageQueued);
    assert_eq!(queued.len(), 1, "{:?}", applied.events);
    assert_eq!(queued[0].detail["event"], "ci.passed");
    let row = thing(&s.w, &pr);
    assert_eq!(row.state.as_deref(), Some("merged"));
    assert_eq!(row.version.as_deref(), Some("v2"));

    // Nothing waiting on an answer moved.
    for id in s.all_wakes() {
        assert_eq!(wake_state(&s.w, id), WakeState::Pending, "{id} stays pending");
    }
    assert!(waits(&s.w, &s.claimed, ANY));
    assert!(waits(&s.w, &s.by_name, &specific(&s.ask)));

    // Names that only start like a reserved one are not reserved.
    for name in ["ask.answered.later", "ask.answeredx", "ci.ask.answered"] {
        let applied = s.w.ok(s.w.member(), report(&pr, name, None, None));
        assert_eq!(events_of(&applied.events, EventKind::ThingReported).len(), 1, "{name}");
    }
}

/// A contact's thread with no tag (opened on their line before threads
/// were tagged, or by hand) is theirs all the same: a workspace thing's
/// event never wakes it, nor names the thing to it. A Home thread of the
/// owner's is woken, told the thing.
#[test]
fn an_untagged_contacts_thread_is_never_woken_by_a_workspace_thing() {
    let mut w = World::new();
    let contact: ContactId = made(&w.ok(
        w.member(),
        Command::ContactAdd(ContactAdd { id: None, name: "Noor".into(), addresses: Vec::new(), place: None, projects: Vec::new() }),
    ));
    let mut create = new_thread(None, "Noor on iMessage");
    create.origin = Some(ThreadOrigin::Channel { channel: "iMessage".into(), contact });
    let theirs: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(create)));
    let row = w.store.find::<Thread>(theirs.as_str()).unwrap().expect("the thread is there");
    assert!(!row.contact_conversation() && row.project.is_none(), "the premise: untagged, outside projects: {row:?}");
    let home = w.thread(None, "Home errands");
    let their_wake = wake_thread(&mut w, &theirs, "ci.passed");
    let home_wake = wake_thread(&mut w, &home, "ci.passed");
    let pr: ThingId = made(&w.ok(
        w.member(),
        Command::ThingUpsert(ThingUpsert {
            id: None,
            key: "pr-880".into(),
            kind: "pull_request".into(),
            source: "github".into(),
            title: Some("Rotate the broker keys".into()),
            url: None,
            state: None,
            version: None,
            project: None,
        }),
    ));

    let applied = w.ok(w.member(), report(&pr, "ci.passed", None, None));
    assert_eq!(wake_state(&w, &their_wake), WakeState::Pending, "a workspace thing woke a contact's thread");
    assert!(woken(&w, &theirs).is_empty());
    for event in &applied.events {
        let said = serde_json::to_string(&event.detail).unwrap();
        assert!(event.row.id != theirs.as_str() && !said.contains(theirs.as_str()) && !said.contains(their_wake.as_str()), "{event:?}");
    }
    assert_eq!(wake_state(&w, &home_wake), WakeState::Fired, "the owner's Home thread is woken");
    let told = woken(&w, &home);
    assert_eq!(told.len(), 1, "{told:?}");
    assert_eq!(told[0].text, format!("Your wake {home_wake} fired: the event `ci.passed` arrived on `Rotate the broker keys` ({pr})."));
}
