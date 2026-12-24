//! The edges of waits and health that part 14's first tests left open,
//! each found by a surviving mutation: which waits a change touches and
//! which it leaves, what a refusal and an ask name, and where a routine's
//! waits count their silence from.
//!
//! Run with `cargo test -p pill-record --test items wait_edges::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use proptest::prelude::*;

fn connection(name: &str) -> Command {
    Command::ConnectionMake(ConnectionMake {
        id: None,
        name: name.into(),
        reader: "blob:reader-1".into(),
        runs_on: RunsOn::Kind { kind: "any".into() },
        declares: Declares {
            reads: vec![Readable {
                what: "#launch".into(),
                options: Vec::new(),
            }],
            ..Declares::default()
        },
        credential: Some("team-chat".into()),
        kind: None,
        backend: ConnectionBackend::Reader,
        summary: None,
        use_when: None,
        reach: None,
        reader_text: None,
    })
}

fn health(of: &Needs, state: HealthState) -> Command {
    Command::HubHealthChecked(HealthChecked { tier: None, error_kind: None,
        of: of.clone(),
        state,
        reason: format!("found {}", state.as_str()),
        next_check_at: None,
    })
}

fn place_needs(place: &PlaceId) -> Needs {
    Needs::Place {
        place: place.clone(),
    }
}

fn connection_needs(connection: &ConnectionId) -> Needs {
    Needs::Connection {
        connection: connection.clone(),
    }
}

fn add(waiter: Waiter, on: WaitOn) -> Command {
    Command::WaitAdd(WaitAdd {
        retention_sources: Default::default(),
        waiter,
        on,
        why: String::new(),
        stuck_after: None,
    })
}

fn remove(waiter: Waiter, on: WaitOn) -> Command {
    Command::WaitRemove(WaitRemove { waiter, on })
}

fn needs(of: &Needs) -> WaitOn {
    WaitOn::Needs { of: of.clone() }
}

fn on_item(item: &ItemId) -> Waiter {
    Waiter::Item { item: item.clone() }
}

fn on_routine(routine: &RoutineId) -> Waiter {
    Waiter::Routine {
        routine: routine.clone(),
    }
}

fn routine(w: &World, id: &RoutineId) -> Routine {
    w.store.find::<Routine>(id.as_str()).unwrap().unwrap()
}

fn routine_in(
    w: &mut World,
    project: &ProjectId,
    reads: &ConnectionId,
    when: RoutineWhen,
) -> RoutineId {
    made(&w.ok(
        w.member(),
        Command::RoutineCreate(RoutineCreate {
            id: None,
            scope: Scope::Project {
                project: project.clone(),
            },
            name: "The morning sweep".into(),
            note: "Every morning.".into(),
            reads: Some(Reads {
                connection: reads.clone(),
                what: "#launch".into(),
            }),
            when,
            does: RoutineDoes::File { outcome: None },
            settings: RoutineSettings::default(),
            gate: None,
        }),
    ))
}

/// Its reader tested and found ok, so a run may start through it.
fn checked_ok(w: &mut World, connection: &ConnectionId) {
    w.hub(Command::HubConnectionChecked(ConnectionChecked {
        connection: connection.clone(),
        version: 1,
        state: ConnectionState::Ok,
        reason: None,
    }))
    .unwrap();
}

fn silence(project: &ProjectId, minutes: u32) -> Command {
    Command::ProjectSetStuckIfSilent(ProjectSetStuckIfSilent {
        project: project.clone(),
        minutes: Some(minutes),
    })
}

fn open_on(item: &Item, on: &WaitOn) -> bool {
    item.waits_on.iter().any(|w| &w.on == on && w.open())
}

/// An item's standing waits: a second on something else is added, the
/// event names the waiter, a place going down opens only its own wait,
/// a wait set on something degraded stands resolved, and a first good
/// check of something never checked keeps no row.
#[test]
fn standing_waits_are_each_their_own() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let studio = w.place("The studio machine", 2);
    let laptop = w.place("The laptop", 2);
    let spare = w.place("The spare machine", 2);
    let chat: ConnectionId = made(&w.ok(w.member(), connection("The team chat")));
    let outcome = w.outcome(&launch, "The launch");
    let (item, _) = w.file(w.member(), item_under(&outcome, "Render the video"));

    let first = w.ok(
        w.member(),
        add(on_item(&item), needs(&place_needs(&studio))),
    );
    let added = events_of(&first.events, EventKind::WaitAdded)[0];
    assert_eq!(added.detail["waiter"]["kind"], "item");
    assert_eq!(added.detail["waiter"]["item"], item.to_string());
    let second = w.ok(
        w.member(),
        add(on_item(&item), needs(&place_needs(&laptop))),
    );
    assert_eq!(second.output, Output::Done);
    assert_eq!(w.item(&item).waits_on.len(), 2);

    w.hub(health(&place_needs(&laptop), HealthState::Down))
        .unwrap();
    let row = w.item(&item);
    assert!(open_on(&row, &needs(&place_needs(&laptop))));
    assert!(
        !open_on(&row, &needs(&place_needs(&studio))),
        "the studio is up"
    );

    w.hub(health(&connection_needs(&chat), HealthState::Degraded))
        .unwrap();
    w.ok(
        w.member(),
        add(on_item(&item), needs(&connection_needs(&chat))),
    );
    assert!(!open_on(&w.item(&item), &needs(&connection_needs(&chat))));

    let good = w
        .hub(health(&place_needs(&spare), HealthState::Good))
        .unwrap();
    // A first check that finds it good keeps a row, and tells nothing.
    assert!(good.events.is_empty());
    let row = w
        .store
        .find::<Health>(&place_needs(&spare).key())
        .unwrap()
        .unwrap();
    assert_eq!((row.state, row.checked_at), (HealthState::Good, w.now));
}

/// Taking off one of an item's waits on items, times or events leaves the
/// others, and cancels only that wait's wake.
#[test]
fn taking_off_one_wait_leaves_the_others() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let outcome = w.outcome(&launch, "The launch");
    let (item, _) = w.file(w.member(), item_under(&outcome, "Post the recap"));
    let (one, _) = w.file(w.member(), item_under(&outcome, "Film it"));
    let (two, _) = w.file(w.member(), item_under(&outcome, "Edit it"));
    let (t1, t2) = (w.now + 60 * MINUTE, w.now + 120 * MINUTE);
    let ons = [
        WaitOn::Item { item: one.clone() },
        WaitOn::Item { item: two.clone() },
        WaitOn::Time { at: t1 },
        WaitOn::Time { at: t2 },
        WaitOn::Event {
            pattern: "pr.merged".into(),
        },
        WaitOn::Event {
            pattern: "pr.checked".into(),
        },
    ];
    for on in &ons {
        w.ok(w.member(), add(on_item(&item), on.clone()));
    }
    for gone in [&ons[0], &ons[2], &ons[4]] {
        assert_eq!(
            w.ok(w.member(), remove(on_item(&item), gone.clone()))
                .output,
            Output::Done
        );
    }
    let row = w.item(&item);
    for (n, on) in ons.iter().enumerate() {
        assert_eq!(open_on(&row, on), n % 2 == 1, "{on:?}");
    }
    let pending: Vec<Wake> = w
        .store
        .all::<Wake>()
        .unwrap()
        .into_iter()
        .filter(|wake| wake.state == WakeState::Pending)
        .collect();
    assert!(pending.iter().any(|wake| wake.due_at == Some(t2)));
    assert!(!pending.iter().any(|wake| wake.due_at == Some(t1)));
    assert!(pending
        .iter()
        .any(|wake| wake.event.as_deref() == Some("pr.checked")));
    assert!(!pending
        .iter()
        .any(|wake| wake.event.as_deref() == Some("pr.merged")));
}

/// A routine of a project with a thirty-minute silence: its waits count
/// from when what they need went down, by the project's timeout; each
/// wait is its own when added, opened, resolved and taken off; a hold
/// with a wait still open is not released; and the ask comes at the
/// timeout to the minute, naming what it waits on.
#[test]
fn a_routines_waits_are_each_their_own_and_count_by_its_project() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    w.ok(w.member(), silence(&launch, 30));
    let chat: ConnectionId = made(&w.ok(w.member(), connection("The team chat")));
    let mail: ConnectionId = made(&w.ok(w.member(), connection("The mailbox")));
    let (chat_n, mail_n) = (connection_needs(&chat), connection_needs(&mail));
    checked_ok(&mut w, &chat);
    let sweep = routine_in(
        &mut w,
        &launch,
        &chat,
        RoutineWhen::Every {
            interval: 60 * MINUTE,
        },
    );

    // Set while the mailbox is down: stuck by the project's timeout.
    let down_at = w.now;
    w.hub(health(&mail_n, HealthState::Down)).unwrap();
    w.pass(5 * MINUTE);
    w.ok(w.member(), add(on_routine(&sweep), needs(&mail_n)));
    let wait = routine(&w, &sweep).waits_on[0].clone();
    assert_eq!(
        (wait.since, wait.stuck_after),
        (Some(down_at), Some(down_at + 30 * MINUTE))
    );
    assert_eq!(
        w.ok(w.member(), add(on_routine(&sweep), needs(&chat_n)))
            .output,
        Output::Done
    );
    assert_eq!(routine(&w, &sweep).waits_on.len(), 2);

    // The chat goes down: its wait opens by the project's timeout, and
    // nothing else changes.
    w.pass(5 * MINUTE);
    let chat_down = w.now;
    w.hub(health(&chat_n, HealthState::Down)).unwrap();
    let row = routine(&w, &sweep);
    let chat_wait = row
        .waits_on
        .iter()
        .find(|w| w.on == needs(&chat_n))
        .unwrap();
    assert_eq!(chat_wait.stuck_after, Some(chat_down + 30 * MINUTE));
    assert_eq!(
        row.waits_on
            .iter()
            .find(|w| w.on == needs(&mail_n))
            .unwrap()
            .since,
        Some(down_at)
    );

    // Held; the mailbox comes back, the chat's wait stays open, and no run
    // is released.
    w.hub(Command::HubRunHeld(RunHeldBack {
        routine: sweep.clone(),
    }))
    .unwrap();
    let held_at = w.now;
    w.hub(health(&mail_n, HealthState::Good)).unwrap();
    let up = w.hub(health(&mail_n, HealthState::Good)).unwrap();
    assert!(events_of(&up.events, EventKind::RunReleased).is_empty());
    let row = routine(&w, &sweep);
    assert!(row.open_waits().any(|w| w.on == needs(&chat_n)));
    assert!(!row.open_waits().any(|w| w.on == needs(&mail_n)));

    // At the timeout to the minute, one ask naming the chat.
    w.now = held_at + 30 * MINUTE;
    let asked = w
        .hub(Command::HubRunHeld(RunHeldBack {
            routine: sweep.clone(),
        }))
        .unwrap();
    let raised = events_of(&asked.events, EventKind::AskRaised);
    assert_eq!(raised.len(), 1);
    let ask = routine(&w, &sweep).held.unwrap().ask.unwrap();
    let text = serde_json::to_string(&w.ask(&ask).parts).unwrap();
    assert!(text.contains(&chat_n.key()), "{text}");

    // A run asked for now is refused, naming the chat.
    let refused = w
        .hub(Command::HubRunStarted(RunStart {
            id: None,
            routine: sweep.clone(),
            asked: false,
            cause: None,
        }))
        .unwrap_err();
    assert!(refused.to_string().contains(&chat_n.key()), "{refused}");

    // Taking off the mailbox's wait, the chat's stays and the hold too;
    // taking off what it never waited on changes nothing.
    assert_eq!(
        w.ok(w.member(), remove(on_routine(&sweep), needs(&mail_n)))
            .output,
        Output::Done
    );
    let row = routine(&w, &sweep);
    assert_eq!(row.waits_on.len(), 1);
    assert_eq!(row.waits_on[0].on, needs(&chat_n));
    assert!(row.held.as_ref().unwrap().released.is_none());
    assert!(matches!(
        w.ok(w.member(), remove(on_routine(&sweep), needs(&mail_n)))
            .output,
        Output::Skipped { .. }
    ));
}

/// A routine run by hand waits on items of work still owed, each its own;
/// the same again is nothing; a run asked for while one is open is
/// refused naming it.
#[test]
fn a_routine_run_by_hand_waits_on_items() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let chat: ConnectionId = made(&w.ok(w.member(), connection("The team chat")));
    checked_ok(&mut w, &chat);
    let by_hand = routine_in(&mut w, &launch, &chat, RoutineWhen::Manual);
    let outcome = w.outcome(&launch, "The launch");
    let (one, _) = w.file(w.member(), item_under(&outcome, "Sign the contract"));
    let (two, _) = w.file(w.member(), item_under(&outcome, "Pay the deposit"));
    for item in [&one, &two] {
        let done = w.ok(
            w.member(),
            add(on_routine(&by_hand), WaitOn::Item { item: item.clone() }),
        );
        assert_eq!(done.output, Output::Done);
    }
    assert_eq!(routine(&w, &by_hand).open_waits().count(), 2);
    assert!(matches!(
        w.ok(
            w.member(),
            add(on_routine(&by_hand), WaitOn::Item { item: one.clone() })
        )
        .output,
        Output::Skipped { .. }
    ));
    let refused = w
        .hub(Command::HubRunStarted(RunStart {
            id: None,
            routine: by_hand.clone(),
            asked: true,
            cause: None,
        }))
        .unwrap_err();
    assert!(refused.to_string().contains(one.as_str()), "{refused}");
}

/// A connection's new version keeps answering `health()`: one that still
/// does is taken, one that stops is refused.
#[test]
fn a_connections_new_version_still_answers_health() {
    let mut w = World::new();
    let chat: ConnectionId = made(&w.ok(w.member(), connection("The team chat")));
    let update = |health: bool| {
        Command::ConnectionUpdate(ConnectionUpdate {
            connection: chat.clone(),
            reader: "blob:reader-2".into(),
            declares: Some(Declares {
                health,
                ..Declares::default()
            }),
            runs_on: None,
            kind: None,
            backend: None,
            summary: None,
            use_when: None,
            reader_text: None,
        })
    };
    w.ok(w.member(), update(true));
    assert!(matches!(
        w.refused(w.member(), update(false)),
        Rejected::Invalid { .. }
    ));
}

/// `item.wait` adds what it does not wait on yet, and never a second
/// standing wait on the same thing, even while that one is resolved.
#[test]
fn item_wait_adds_each_once() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let studio = w.place("The studio machine", 2);
    let outcome = w.outcome(&launch, "The launch");
    let (item, _) = w.file(w.member(), item_under(&outcome, "Post the recap"));
    let (one, _) = w.file(w.member(), item_under(&outcome, "Film it"));
    let (two, _) = w.file(w.member(), item_under(&outcome, "Edit it"));
    let wait = |on: WaitOn| {
        Command::ItemWait(ItemWait {
            item: item.clone(),
            on: vec![NewWait {
                on,
                stuck_after: None,
                when: None,
                on_skip: Default::default(),
            }],
            replace: false,
        })
    };
    let studio_on = needs(&place_needs(&studio));
    w.ok(w.member(), wait(studio_on.clone()));
    w.ok(w.member(), wait(studio_on.clone()));
    w.ok(w.member(), wait(WaitOn::Item { item: one.clone() }));
    w.ok(w.member(), wait(WaitOn::Item { item: two.clone() }));
    let row = w.item(&item);
    assert_eq!(row.waits_on.iter().filter(|w| w.on == studio_on).count(), 1);
    assert!(open_on(&row, &WaitOn::Item { item: one }));
    assert!(open_on(&row, &WaitOn::Item { item: two }));
}

/// Replacing an item's waits clears those not kept, and the wakes set for
/// a time or an event that went with them; the kept ones' wakes stay.
#[test]
fn replacing_an_items_waits_clears_the_rest_and_their_wakes() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let outcome = w.outcome(&launch, "The launch");
    let (item, _) = w.file(w.member(), item_under(&outcome, "Post the recap"));
    let (film, _) = w.file(w.member(), item_under(&outcome, "Film it"));
    let (soon, later) = (w.now + HOUR, w.now + 2 * HOUR);
    let ons = [
        WaitOn::Time { at: soon },
        WaitOn::Time { at: later },
        WaitOn::Event {
            pattern: "deploy.done".into(),
        },
        WaitOn::Event {
            pattern: "review.done".into(),
        },
        WaitOn::Item { item: film.clone() },
    ];
    let wait = |on: &[WaitOn], replace: bool| {
        Command::ItemWait(ItemWait {
            item: item.clone(),
            on: on
                .iter()
                .map(|on| NewWait {
                    on: on.clone(),
                    stuck_after: None,
                    when: None,
                    on_skip: Default::default(),
                })
                .collect(),
            replace,
        })
    };
    w.ok(w.member(), wait(&ons, false));
    // Each time and event waited on has its wake, set with the wait.
    let kept = [ons[1].clone(), ons[3].clone(), ons[4].clone()];
    w.ok(w.member(), wait(&kept, true));
    let row = w.item(&item);
    for on in &ons {
        assert_eq!(open_on(&row, on), kept.contains(on), "{on:?}");
    }
    let mut wakes: Vec<(Option<Millis>, Option<String>, WakeState)> = w
        .store
        .all::<Wake>()
        .unwrap()
        .into_iter()
        .map(|wake| (wake.due_at, wake.event, wake.state))
        .collect();
    wakes.sort_by_key(|(at, event, _)| (*at, event.clone()));
    assert_eq!(
        wakes,
        [
            (None, Some("deploy.done".into()), WakeState::Cancelled),
            (None, Some("review.done".into()), WakeState::Pending),
            (Some(soon), None, WakeState::Cancelled),
            (Some(later), None, WakeState::Pending),
        ]
    );
}

/// A routine that is off runs only when asked for; one in an archived
/// project never; one in a paused project only when the pause keeps it.
#[test]
fn a_routines_run_starts_only_where_it_may() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let chat: ConnectionId = made(&w.ok(w.member(), connection("The team chat")));
    checked_ok(&mut w, &chat);
    let start = |routine: &RoutineId, asked: bool| {
        Command::HubRunStarted(RunStart {
            id: None,
            routine: routine.clone(),
            asked,
            cause: None,
        })
    };
    let off = routine_in(&mut w, &launch, &chat, RoutineWhen::Manual);
    w.ok(
        w.member(),
        Command::RoutineTurnOff(OnRoutine {
            routine: off.clone(),
        }),
    );
    let refused = w.hub(start(&off, false)).unwrap_err();
    assert!(refused.to_string().contains("off"), "{refused}");
    w.hub(start(&off, true)).unwrap();

    let office = w.project("The office move");
    let other: ConnectionId = made(&w.ok(w.member(), connection("The office chat")));
    checked_ok(&mut w, &other);
    let kept = routine_in(&mut w, &office, &other, RoutineWhen::Manual);
    let dropped: RoutineId = {
        let create = RoutineCreate {
            id: None,
            scope: Scope::Project {
                project: office.clone(),
            },
            name: "The evening sweep".into(),
            note: "Every evening.".into(),
            reads: Some(Reads {
                connection: other.clone(),
                what: "#launch".into(),
            }),
            when: RoutineWhen::Manual,
            does: RoutineDoes::File { outcome: None },
            settings: RoutineSettings::default(),
            gate: None,
        };
        made(&w.ok(w.member(), Command::RoutineCreate(create)))
    };
    w.ok(
        w.member(),
        Command::ProjectPause(ProjectPause {
            project: office.clone(),
            reason: "Moving".into(),
            keep: Keep {
                routines: vec![kept.clone()],
                ..Keep::default()
            },
        }),
    );
    let refused = w.hub(start(&dropped, true)).unwrap_err();
    assert!(refused.to_string().contains("not kept"), "{refused}");
    w.hub(start(&kept, true)).unwrap();

    let archived = w.project("Old work");
    let old: ConnectionId = made(&w.ok(w.member(), connection("The old chat")));
    checked_ok(&mut w, &old);
    let gone = routine_in(&mut w, &archived, &old, RoutineWhen::Manual);
    w.ok(
        w.member(),
        Command::ProjectArchive(OnProject {
            project: archived.clone(),
        }),
    );
    let refused = w.hub(start(&gone, true)).unwrap_err();
    assert!(refused.to_string().contains("archived"), "{refused}");
}

/// Something going down opens only its own closed waits: another wait
/// that stood resolved stays so.
#[test]
fn going_down_opens_only_its_own_closed_waits() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let chat: ConnectionId = made(&w.ok(w.member(), connection("The team chat")));
    let mail: ConnectionId = made(&w.ok(w.member(), connection("The mailbox")));
    let (chat_n, mail_n) = (connection_needs(&chat), connection_needs(&mail));
    checked_ok(&mut w, &chat);
    w.hub(health(&chat_n, HealthState::Good)).unwrap();
    w.hub(health(&mail_n, HealthState::Good)).unwrap();
    let sweep = routine_in(
        &mut w,
        &launch,
        &chat,
        RoutineWhen::Every {
            interval: 60 * MINUTE,
        },
    );
    w.ok(w.member(), add(on_routine(&sweep), needs(&chat_n)));
    w.ok(w.member(), add(on_routine(&sweep), needs(&mail_n)));
    assert_eq!(routine(&w, &sweep).open_waits().count(), 0);
    w.hub(health(&chat_n, HealthState::Down)).unwrap();
    let open: Vec<WaitOn> = routine(&w, &sweep)
        .open_waits()
        .map(|wait| wait.on.clone())
        .collect();
    assert_eq!(open, [needs(&chat_n)]);
}

/// A routine held too long on an item asks the member, naming the item.
#[test]
fn a_routine_held_on_an_item_names_it_when_it_asks() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    w.ok(w.member(), silence(&launch, 30));
    let chat: ConnectionId = made(&w.ok(w.member(), connection("The team chat")));
    checked_ok(&mut w, &chat);
    let sweep = routine_in(&mut w, &launch, &chat, RoutineWhen::Manual);
    let outcome = w.outcome(&launch, "The launch");
    let (contract, _) = w.file(w.member(), item_under(&outcome, "Sign the contract"));
    w.ok(
        w.member(),
        add(
            on_routine(&sweep),
            WaitOn::Item {
                item: contract.clone(),
            },
        ),
    );
    let held = || {
        Command::HubRunHeld(RunHeldBack {
            routine: sweep.clone(),
        })
    };
    w.hub(held()).unwrap();
    w.pass(31 * MINUTE);
    w.hub(held()).unwrap();
    let ask = routine(&w, &sweep).held.unwrap().ask.expect("an ask");
    let text = serde_json::to_string(&w.ask(&ask).parts).unwrap();
    assert!(text.contains(contract.as_str()), "{text}");
    // Shown to be read: the routine, and what it waits on by its title.
    let blocks = &w.ask(&ask).parts[0].blocks;
    let facts: Vec<(String, String)> = blocks.iter().find_map(|b| match b {
        ReviewBlock::Meta(m) => Some(m.items.iter().map(|i| (i.label.clone(), i.value.clone())).collect()),
        _ => None,
    }).expect("facts");
    assert!(facts.contains(&("Waits on".into(), "Sign the contract".into())), "{facts:?}");
    assert!(facts.iter().any(|(l, _)| l == "Routine") && facts.iter().any(|(l, v)| l == "Held for" && !v.is_empty()), "{facts:?}");
}

/// A thread whose role may not use the place an item needs is refused,
/// naming the roles of the item's project, or of the workspace, that may:
/// not one of another project, not one that may not.
#[test]
fn a_refused_claim_names_only_the_roles_that_may() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let legal = w.project("Legal");
    let studio = w.place("The studio machine", 2);
    let laptop = w.place("The laptop", 2);
    w.role("editor", |_| {});
    w.role("counsel", |role| {
        role.scope = Scope::Project {
            project: legal.clone(),
        };
    });
    let outside = w.role("outside", |role| {
        role.may_use.places = vec![laptop.clone()];
    });
    let outcome = w.outcome(&launch, "The launch");
    let (item, _) = w.file(w.member(), item_under(&outcome, "Render the video"));
    w.ok(
        w.member(),
        add(on_item(&item), needs(&place_needs(&studio))),
    );
    let hive = w.hive(&launch);
    let mut create = new_thread(Some(&launch), "Confined");
    create.role = Some(outside);
    create.place = Some(laptop.clone());
    let confined: ThreadId = made(&w.ok(World::agent(&hive), Command::ThreadCreate(create)));
    let refused = w
        .claim(&confined, &item, 10 * MINUTE)
        .unwrap_err()
        .to_string();
    assert!(refused.contains("editor"), "{refused}");
    assert!(!refused.contains("counsel"), "{refused}");
    assert!(!refused.contains("outside"), "{refused}");
}

/// Every check is kept on the row, an unchanged one too, with when the
/// hub checks next, and none of them is told but a change of state; the
/// changes of the last day make its 24 hourly cells, each the worst state
/// of its hour.
#[test]
fn every_check_moves_the_row_and_changes_make_the_day() {
    let mut w = World::new();
    let studio = w.place("The studio machine", 2);
    let of = place_needs(&studio);
    let check = |state: HealthState, next: Option<Millis>| {
        Command::HubHealthChecked(HealthChecked { tier: None, error_kind: None,
            of: of.clone(),
            state,
            reason: format!("found {}", state.as_str()),
            next_check_at: next,
        })
    };
    let row = |w: &World| w.store.find::<Health>(&of.key()).unwrap().unwrap();
    let start = w.now;

    let first = w
        .hub(check(HealthState::Good, Some(start + 5 * MINUTE)))
        .unwrap();
    assert_eq!(first.output, Output::Done);
    assert!(first.events.is_empty());
    assert_eq!(row(&w).next_check_at, Some(start + 5 * MINUTE));
    w.pass(5 * MINUTE);
    let again = w
        .hub(check(HealthState::Good, Some(w.now + 5 * MINUTE)))
        .unwrap();
    assert!(again.events.is_empty());
    let kept = row(&w);
    assert_eq!(
        (
            kept.checked_at,
            kept.next_check_at,
            kept.since,
            kept.changes.len()
        ),
        (start + 5 * MINUTE, Some(start + 10 * MINUTE), start, 1)
    );
    // Checked with no next time said, the one it had stands.
    w.pass(MINUTE);
    w.hub(check(HealthState::Good, None)).unwrap();
    assert_eq!(row(&w).next_check_at, Some(start + 10 * MINUTE));

    // Down at three hours in, two good checks bring it back by 3h40.
    w.now = start + 3 * 60 * MINUTE;
    let down = w.hub(check(HealthState::Down, None)).unwrap();
    assert_eq!(
        events_of(&down.events, EventKind::ConnectionHealthChanged).len(),
        1
    );
    w.now += 10 * MINUTE;
    assert!(w
        .hub(check(HealthState::Down, None))
        .unwrap()
        .events
        .is_empty());
    assert_eq!(row(&w).checked_at, w.now);
    w.now = start + 210 * MINUTE;
    w.hub(check(HealthState::Good, None)).unwrap();
    assert_eq!(row(&w).state, HealthState::Down, "one good check");
    w.now = start + 220 * MINUTE;
    w.hub(check(HealthState::Good, None)).unwrap();
    let day = row(&w);
    let states: Vec<HealthState> = day.changes.iter().map(|c| c.state).collect();
    assert_eq!(
        states,
        [HealthState::Good, HealthState::Down, HealthState::Good]
    );

    let hours = day.hours(start + 24 * 60 * MINUTE);
    let good = Some(HealthState::Good);
    assert_eq!(
        &hours[..5],
        &[good, good, good, Some(HealthState::Down), good]
    );
    assert!(hours[5..].iter().all(|cell| *cell == good));
    // Before anything was known of it: nothing.
    assert_eq!(day.hours(start + 23 * 60 * MINUTE)[0], None);

    // Days on, a change keeps only the last day and the one before.
    w.now = start + 3 * 24 * 60 * MINUTE;
    w.hub(check(HealthState::Degraded, None)).unwrap();
    let states: Vec<HealthState> = row(&w).changes.iter().map(|c| c.state).collect();
    assert_eq!(states, [HealthState::Good, HealthState::Degraded]);
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 64, ..ProptestConfig::default() })]

    /// Each hourly cell is the worst state the thing was in at any minute
    /// of that hour, and none for an hour before anything was known.
    #[test]
    fn each_hour_is_its_worst_minute(
        steps in prop::collection::vec((1i64..300, 0usize..4), 1..20),
        later in 0i64..(48 * 60),
    ) {
        let states = [HealthState::Good, HealthState::Degraded, HealthState::SignedOut, HealthState::Down];
        let mut health = Health {
            of: Needs::Account { account: "a".into() },
            state: HealthState::Good,
            reason: String::new(),
            since: 0,
            good_in_a_row: 0,
            checked_at: 0,
            next_check_at: None,
            changes: Vec::new(),
            tier: None,
            error_kind: None,
            rev: Revision::ZERO,
            created_rev: Revision::ZERO,
        };
        let mut at = 0;
        let mut all = Vec::new();
        for (gap, n) in steps {
            at += gap * MINUTE;
            health.record_change(at, states[n]);
            all.push((at, states[n]));
        }
        let now = at + later * MINUTE;
        let state_at = |t: Millis| all.iter().rev().find(|(c, _)| *c <= t).map(|(_, s)| *s);
        let hours = health.hours(now);
        for (n, cell) in hours.iter().enumerate() {
            let start = now - HEALTH_DAY + n as i64 * HEALTH_HOUR;
            let worst = (0..60)
                .filter_map(|m| state_at(start + m * MINUTE))
                .chain(all.iter().filter(|(c, _)| *c > start && *c < start + HEALTH_HOUR).map(|(_, s)| *s))
                .max_by_key(|s| s.severity());
            prop_assert_eq!(*cell, worst, "hour {}", n);
        }
    }
}
