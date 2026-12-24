//! One kind of wait, on anything, and the health of what work needs.
//!
//! Work waits on a place, a connection or an account as on another item:
//! the wait stands, open while what it needs is down or signed out and
//! resolved while it is up. A routine's run that falls due while a wait is
//! open is held and runs once when it clears. Nothing that open work needs
//! is removed.
//!
//! Run with `cargo test -p pill-record --test items waits::`.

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

fn needs_place(place: &PlaceId) -> Needs {
    Needs::Place {
        place: place.clone(),
    }
}

fn add(waiter: Waiter, of: &Needs, why: &str) -> Command {
    Command::WaitAdd(WaitAdd {
        retention_sources: Default::default(),
        waiter,
        on: WaitOn::Needs { of: of.clone() },
        why: why.into(),
        stuck_after: None,
    })
}

fn on_item(item: &ItemId) -> Waiter {
    Waiter::Item { item: item.clone() }
}

fn on_routine(routine: &RoutineId) -> Waiter {
    Waiter::Routine {
        routine: routine.clone(),
    }
}

fn silence(project: &ProjectId, minutes: u32) -> Command {
    Command::ProjectSetStuckIfSilent(ProjectSetStuckIfSilent {
        project: project.clone(),
        minutes: Some(minutes),
    })
}

fn open(w: &World, item: &ItemId) -> usize {
    w.item(item).open_waits().count()
}

fn routine(w: &World, id: &RoutineId) -> Routine {
    w.store.find::<Routine>(id.as_str()).unwrap().unwrap()
}

fn sweep(project: &ProjectId, connection: &ConnectionId) -> Command {
    Command::RoutineCreate(RoutineCreate {
        id: None,
        scope: Scope::Project {
            project: project.clone(),
        },
        name: "The morning sweep".into(),
        note: "The member asks for this every morning.".into(),
        reads: Some(Reads {
            connection: connection.clone(),
            what: "#launch".into(),
        }),
        when: RoutineWhen::Every {
            interval: 60 * MINUTE,
        },
        does: RoutineDoes::File { outcome: None },
        settings: RoutineSettings::default(),
        gate: None,
    })
}

fn start(routine: &RoutineId) -> Command {
    Command::HubRunStarted(RunStart {
        id: None,
        routine: routine.clone(),
        asked: false,
        cause: None,
    })
}

fn held(routine: &RoutineId) -> Command {
    Command::HubRunHeld(RunHeldBack {
        routine: routine.clone(),
    })
}

/// The studio machine is off overnight. An item that needs it waits from
/// when it went down, stuck only after the project's silence timeout; one
/// good check is not enough, the second moves it on. A wait set while the
/// place is up stands and opens when it goes down.
#[test]
fn work_that_needs_a_place_waits_while_it_is_down() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    w.ok(w.member(), silence(&launch, 30));
    let studio = w.place("The studio machine", 2);
    let outcome = w.outcome(&launch, "The launch");
    let (item, _) = w.file(w.member(), item_under(&outcome, "Render the video"));
    let place = needs_place(&studio);

    let set = w.ok(
        w.member(),
        add(on_item(&item), &place, "the footage is on that machine"),
    );
    assert_eq!(events_of(&set.events, EventKind::WaitAdded).len(), 1);
    assert_eq!(open(&w, &item), 0, "up: it only ties the item there");
    assert_eq!(
        w.item(&item).waits_on[0].why,
        "the footage is on that machine"
    );
    // The same again: nothing more.
    assert!(matches!(
        w.ok(w.member(), add(on_item(&item), &place, "again"))
            .output,
        Output::Skipped { .. }
    ));

    let down_at = w.now;
    let down = w.hub(health(&place, HealthState::Down)).unwrap();
    assert_eq!(
        events_of(&down.events, EventKind::ConnectionHealthChanged).len(),
        1
    );
    assert_eq!(events_of(&down.events, EventKind::WaitOpened).len(), 1);
    let wait = w.item(&item).waits_on[0].clone();
    assert!(wait.open());
    assert_eq!(wait.since, Some(down_at));
    assert_eq!(wait.stuck_after, Some(down_at + 30 * MINUTE));
    // Down again, as it was: the row is checked, nothing is told.
    assert!(w
        .hub(Command::HubHealthChecked(HealthChecked { tier: None, error_kind: None,
            of: place.clone(),
            state: HealthState::Down,
            reason: "found down".into(),
            next_check_at: None,
        }))
        .unwrap()
        .events
        .is_empty());

    w.pass(8 * 60 * MINUTE);
    let once = w.hub(health(&place, HealthState::Good)).unwrap();
    assert!(once.events.is_empty(), "{:?}", once.events);
    assert_eq!(open(&w, &item), 1, "one good check is not a recovery");
    let twice = w.hub(health(&place, HealthState::Good)).unwrap();
    let resolved = events_of(&twice.events, EventKind::ItemWaitResolved);
    assert_eq!(resolved.len(), 1);
    assert_eq!(resolved[0].detail["ready"], true);
    assert_eq!(open(&w, &item), 0);

    // It stands: down again, the item waits again.
    w.hub(health(&place, HealthState::Down)).unwrap();
    assert_eq!(open(&w, &item), 1);
    // Taken off, nothing holds the item, and the place may go.
    w.ok(
        w.member(),
        Command::WaitRemove(WaitRemove {
            waiter: on_item(&item),
            on: WaitOn::Needs { of: place.clone() },
        }),
    );
    assert!(w.item(&item).waits_on.is_empty());
}

/// Degraded holds nothing but shows. A good check followed by down is no
/// recovery: the count starts again.
#[test]
fn degraded_holds_nothing_and_a_flap_is_no_recovery() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let chat: ConnectionId = made(&w.ok(w.member(), connection("The team chat")));
    let outcome = w.outcome(&launch, "The launch");
    let (item, _) = w.file(w.member(), item_under(&outcome, "Answer the press"));
    let of = Needs::Connection {
        connection: chat.clone(),
    };
    w.ok(w.member(), add(on_item(&item), &of, "replies go out there"));

    w.hub(health(&of, HealthState::Degraded)).unwrap();
    assert_eq!(open(&w, &item), 0);
    w.hub(health(&of, HealthState::SignedOut)).unwrap();
    assert_eq!(open(&w, &item), 1);
    w.hub(health(&of, HealthState::Good)).unwrap();
    w.hub(health(&of, HealthState::SignedOut)).unwrap();
    w.hub(health(&of, HealthState::Good)).unwrap();
    assert_eq!(open(&w, &item), 1, "the flap reset the count");
    w.hub(health(&of, HealthState::Degraded)).unwrap();
    assert_eq!(open(&w, &item), 0, "two checks that hold nothing: up");
    let row = w.store.find::<Health>(&of.key()).unwrap().unwrap();
    assert_eq!(row.state, HealthState::Degraded);

    // A wait set while it is down opens at once, from when it went down.
    w.hub(health(&of, HealthState::Down)).unwrap();
    let since = w.now;
    w.pass(5 * MINUTE);
    let (late, _) = w.file(w.member(), item_under(&outcome, "Post the recap"));
    w.ok(w.member(), add(on_item(&late), &of, "posted there"));
    assert_eq!(open(&w, &late), 1);
    assert_eq!(w.item(&late).waits_on[0].since, Some(since));
}

/// The morning sweep needs the team chat. Down at seven, its run is held,
/// not skipped; the ticks while held make one run, which says it was held,
/// for how long and on what. A hold past the silence timeout asks the
/// member once.
#[test]
fn a_routine_run_is_held_and_runs_once_when_its_wait_clears() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    w.ok(w.member(), silence(&launch, 90));
    let chat: ConnectionId = made(&w.ok(w.member(), connection("The team chat")));
    w.hub(Command::HubConnectionChecked(ConnectionChecked {
        connection: chat.clone(),
        version: 1,
        state: ConnectionState::Ok,
        reason: None,
    }))
    .unwrap();
    let sweep: RoutineId = made(&w.ok(w.member(), sweep(&launch, &chat)));
    let of = Needs::Connection {
        connection: chat.clone(),
    };
    w.ok(
        w.member(),
        add(on_routine(&sweep), &of, "it reads the team chat"),
    );

    let since = w.now;
    w.hub(health(&of, HealthState::Down)).unwrap();
    assert!(matches!(
        w.hub(start(&sweep)).unwrap_err(),
        Rejected::Conflict { .. }
    ));
    w.hub(held(&sweep)).unwrap();
    w.pass(60 * MINUTE);
    w.hub(held(&sweep)).unwrap();
    let row = routine(&w, &sweep);
    let hold = row.held.clone().unwrap();
    assert_eq!((hold.since, hold.ticks, hold.ask.clone()), (since, 2, None));
    assert_eq!(hold.on, vec![WaitOn::Needs { of: of.clone() }]);

    // Past the project's ninety minutes: one ask, not one a tick.
    w.pass(60 * MINUTE);
    let asked = w.hub(held(&sweep)).unwrap();
    assert_eq!(events_of(&asked.events, EventKind::AskRaised).len(), 1);
    w.pass(60 * MINUTE);
    let again = w.hub(held(&sweep)).unwrap();
    assert!(events_of(&again.events, EventKind::AskRaised).is_empty());
    assert_eq!(routine(&w, &sweep).held.unwrap().ticks, 4);

    w.hub(health(&of, HealthState::Good)).unwrap();
    let up = w.hub(health(&of, HealthState::Good)).unwrap();
    assert_eq!(events_of(&up.events, EventKind::RunReleased).len(), 1);
    let run: RunId = made(&w.hub(start(&sweep)).unwrap());
    let run = w.store.find::<Run>(run.as_str()).unwrap().unwrap();
    let was = run.held.unwrap();
    assert_eq!((was.since, was.ticks), (since, 4));
    assert!(was.released.is_some());
    assert!(routine(&w, &sweep).held.is_none());
    // Nothing holds it: a held run is refused.
    assert!(matches!(
        w.hub(held(&sweep)).unwrap_err(),
        Rejected::Conflict { .. }
    ));
}

/// The member's answer to a held routine's ask: turned off, it stops and
/// the held run is dropped.
#[test]
fn a_held_routine_turned_off_drops_its_run() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    w.ok(w.member(), silence(&launch, 30));
    let chat: ConnectionId = made(&w.ok(w.member(), connection("The team chat")));
    w.hub(Command::HubConnectionChecked(ConnectionChecked {
        connection: chat.clone(),
        version: 1,
        state: ConnectionState::Ok,
        reason: None,
    }))
    .unwrap();
    let sweep: RoutineId = made(&w.ok(w.member(), sweep(&launch, &chat)));
    let of = Needs::Connection {
        connection: chat.clone(),
    };
    w.ok(w.member(), add(on_routine(&sweep), &of, "it reads there"));
    w.hub(health(&of, HealthState::Down)).unwrap();
    w.hub(held(&sweep)).unwrap();
    w.pass(31 * MINUTE);
    w.hub(held(&sweep)).unwrap();
    let ask = routine(&w, &sweep).held.unwrap().ask.unwrap();
    w.ok(
        w.member(),
        Command::AskAnswer(AskAnswer {
            retention_sources: Default::default(),
            note_files: Vec::new(),
            note_stored: Vec::new(),
            note_refs: Vec::new(),
            kept_files: Vec::new(),
            ask,
            part: "p1".into(),
            value: AnswerValue::Chosen {
                options: vec!["off".into()],
            },
            through: "the app".into(),
            note: String::new(),
            expect_rev: None,
        }),
    );
    let row = routine(&w, &sweep);
    assert_eq!(row.state, RoutineState::Off);
    assert!(row.held.is_none());
}

/// A routine waits on what it needs; on an item only when it runs by hand.
#[test]
fn a_routine_waits_on_what_it_needs() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let chat: ConnectionId = made(&w.ok(w.member(), connection("The team chat")));
    let sweep: RoutineId = made(&w.ok(w.member(), sweep(&launch, &chat)));
    let outcome = w.outcome(&launch, "The launch");
    let (item, _) = w.file(w.member(), item_under(&outcome, "Sign the contract"));
    assert!(matches!(
        w.refused(
            w.member(),
            Command::WaitAdd(WaitAdd {
                retention_sources: Default::default(),
                waiter: on_routine(&sweep),
                on: WaitOn::Item { item: item.clone() },
                why: String::new(),
                stuck_after: None,
            })
        ),
        Rejected::Invalid { .. }
    ));
    assert!(matches!(
        w.refused(
            w.member(),
            Command::WaitAdd(WaitAdd {
                retention_sources: Default::default(),
                waiter: on_routine(&sweep),
                on: WaitOn::Time { at: w.now + MINUTE },
                why: String::new(),
                stuck_after: None,
            })
        ),
        Rejected::Invalid { .. }
    ));
    // What it needs is in the record.
    assert!(matches!(
        w.refused(
            w.member(),
            add(
                on_routine(&sweep),
                &Needs::Account {
                    account: "nobody's".into()
                },
                ""
            )
        ),
        Rejected::NotFound { .. }
    ));
}

/// An item in another project is waited on like one in the same.
#[test]
fn an_item_waits_on_an_item_in_another_project() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let legal = w.project("Legal");
    let one = w.outcome(&launch, "The launch");
    let two = w.outcome(&legal, "The contract");
    let (post, _) = w.file(w.member(), item_under(&one, "Announce the partner"));
    let (sign, _) = w.file(w.member(), item_under(&two, "Sign the contract"));
    w.ok(
        w.member(),
        Command::WaitAdd(WaitAdd {
            retention_sources: Default::default(),
            waiter: on_item(&post),
            on: WaitOn::Item { item: sign.clone() },
            why: "not before it is signed".into(),
            stuck_after: None,
        }),
    );
    assert_eq!(open(&w, &post), 1);
    w.close(&sign, "Signed by both");
    assert_eq!(open(&w, &post), 0);
}

/// An item that needs a place is claimed only by a thread running there.
/// A thread whose role may not use the place is refused, with the roles
/// that may.
#[test]
fn an_item_that_needs_a_place_is_claimed_there() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let studio = w.place("The studio machine", 2);
    let laptop = w.place("The laptop", 2);
    let editor = w.role("editor", |_| {});
    let outside = w.role("outside", |role| {
        role.may_use.places = vec![laptop.clone()];
    });
    let outcome = w.outcome(&launch, "The launch");
    let (item, _) = w.file(w.member(), item_under(&outcome, "Render the video"));
    w.ok(
        w.member(),
        add(
            on_item(&item),
            &needs_place(&studio),
            "the footage is there",
        ),
    );
    let hive = w.hive(&launch);
    let on = |w: &mut World, role: &RoleId, place: &PlaceId, title: &str| {
        let mut create = new_thread(Some(&launch), title);
        create.role = Some(role.clone());
        create.place = Some(place.clone());
        made::<ThreadId>(&w.ok(World::agent(&hive), Command::ThreadCreate(create)))
    };
    let elsewhere = on(&mut w, &editor, &laptop, "On the laptop");
    let there = on(&mut w, &editor, &studio, "On the studio machine");
    let confined = on(&mut w, &outside, &laptop, "Confined");
    let refused = w.claim(&elsewhere, &item, 10 * MINUTE).unwrap_err();
    assert!(
        refused.to_string().contains("hand off there first"),
        "{refused}"
    );
    let refused = w.claim(&confined, &item, 10 * MINUTE).unwrap_err();
    assert!(refused.to_string().contains("editor"), "{refused}");
    assert!(!refused.to_string().contains("outside,"), "{refused}");
    w.claim(&there, &item, 10 * MINUTE).unwrap();
}

/// Nothing open work or a routine needs is removed: the refusal names
/// them, and once the waits are cleared it goes.
#[test]
fn what_open_work_needs_is_not_removed() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let studio = w.place("The studio machine", 2);
    let chat: ConnectionId = made(&w.ok(w.member(), connection("The team chat")));
    let outcome = w.outcome(&launch, "The launch");
    let (item, _) = w.file(w.member(), item_under(&outcome, "Render the video"));
    w.ok(w.member(), add(on_item(&item), &needs_place(&studio), ""));
    let sweep: RoutineId = made(&w.ok(w.member(), sweep(&launch, &chat)));
    let of = Needs::Connection {
        connection: chat.clone(),
    };
    w.ok(w.member(), add(on_routine(&sweep), &of, ""));
    w.hub(health(&of, HealthState::Down)).unwrap();

    let refused = w.refused(
        w.member(),
        Command::PlaceRemove(OnPlace {
            place: studio.clone(),
        }),
    );
    assert!(
        refused.to_string().contains("Render the video"),
        "{refused}"
    );
    let refused = w.refused(
        w.member(),
        Command::ConnectionRemove(ConnectionRemove {
            connection: chat.clone(),
            then: None,
        }),
    );
    assert!(
        refused.to_string().contains("The morning sweep"),
        "{refused}"
    );
    // A closed item needs nothing.
    w.close(&item, "Rendered");
    w.ok(
        w.member(),
        Command::PlaceRemove(OnPlace {
            place: studio.clone(),
        }),
    );
    w.ok(
        w.member(),
        Command::WaitRemove(WaitRemove {
            waiter: on_routine(&sweep),
            on: WaitOn::Needs { of: of.clone() },
        }),
    );
    assert!(w.store.find::<Health>(&of.key()).unwrap().is_some());
    let removed = w.send(
        w.member(),
        Command::ConnectionRemove(ConnectionRemove {
            connection: chat.clone(),
            then: None,
        }),
    );
    // The routine still reads through it: that refusal is the old one.
    assert!(removed.is_err());
}

/// A connection whose reader does not answer `health()` is not added.
#[test]
fn a_connection_answers_health() {
    let mut w = World::new();
    let mut make = connection("The team chat");
    if let Command::ConnectionMake(m) = &mut make {
        m.declares.health = false;
    }
    assert!(matches!(
        w.refused(w.member(), make),
        Rejected::Invalid { .. }
    ));
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 48, ..ProptestConfig::default() })]

    /// However the checks come, an item's wait on a place is open exactly
    /// while the place's health blocks, and a place that blocked is up again
    /// only after two checks in a row that hold nothing.
    #[test]
    fn a_wait_on_a_place_is_open_exactly_while_it_is_down(
        checks in prop::collection::vec(0usize..4, 1..30),
    ) {
        let mut w = World::new();
        let launch = w.project("Spring launch");
        let studio = w.place("The studio machine", 2);
        let outcome = w.outcome(&launch, "The launch");
        let (item, _) = w.file(w.member(), item_under(&outcome, "Render the video"));
        let place = needs_place(&studio);
        w.ok(w.member(), add(on_item(&item), &place, ""));
        let states = [HealthState::Good, HealthState::Degraded, HealthState::Down, HealthState::SignedOut];
        let mut blocked = false;
        let mut good_run = 0;
        for n in checks {
            let state = states[n];
            let _ = w.hub(health(&place, state));
            if state.blocks() {
                good_run = 0;
                blocked = true;
            } else if blocked {
                good_run += 1;
                if good_run >= 2 {
                    blocked = false;
                    good_run = 0;
                }
            }
            let row = w.store.find::<Health>(&place.key()).unwrap();
            let blocks = row.as_ref().is_some_and(|h| h.state.blocks());
            prop_assert_eq!(blocks, blocked);
            prop_assert_eq!(open(&w, &item) == 1, blocked);
        }
    }
}

/// A plugin's plan is kept across checks that say none, but never shown
/// next to "signed out": that may be another account's.
#[test]
fn a_signed_out_check_forgets_the_plan() {
    let mut w = World::new();
    let chat: ConnectionId = made(&w.ok(w.member(), connection("The team chat")));
    let of = Needs::Connection { connection: chat };
    let mut said = health(&of, HealthState::Good);
    if let Command::HubHealthChecked(checked) = &mut said {
        checked.tier = Some(pill_proto::tier::PluginTier::unknown("Plan pending detection", &["direct_dm"]));
    }
    w.hub(said).unwrap();
    w.hub(health(&of, HealthState::Degraded)).unwrap();
    assert!(w.store.find::<Health>(&of.key()).unwrap().unwrap().tier.is_some(), "a check that says none keeps it");
    w.hub(health(&of, HealthState::SignedOut)).unwrap();
    assert!(w.store.find::<Health>(&of.key()).unwrap().unwrap().tier.is_none());
}
