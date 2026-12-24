//! A model reported off straight from up may only be blinking: its queued
//! turns wait a moment (`MODEL_OFF_DEBOUNCE_MS`, 5 s) in their own harness
//! rather than move at once onto a fallback in another. A blip that ends
//! inside it leaves them where they were; one that lasts moves them, woken
//! by the hub's tick; any other kind of off (no account serves it, signed
//! out, limited, down, an older row) moves them at once, as before. A
//! fallback in the same harness is never held back.
//!
//! Run with `cargo test -p pill-record --test models model_off_debounce::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::{RecordStore, SqliteStore};

const DEBOUNCE: Millis = 5_000;

/// The primary model's own harness, an alias of it, and another.
const PRIMARY_HARNESS: &str = "antigravity";
const ALIAS_HARNESS: &str = "agy";
const OTHER_HARNESS: &str = "claude-code";

fn model(w: &mut World, name: &str, harness: &str) {
    w.ok(
        w.member(),
        Command::ModelAdd(ModelAdd {
            name: name.into(),
            names: ModelNames {
                harnesses: vec![HarnessName {
                    harness: harness.into(),
                    name: format!("{name}-in-{harness}"),
                }],
                providers: Vec::new(),
            },
            efforts: Vec::new(),
            accounts: Vec::new(),
        }),
    );
}

fn account(name: &str, models: &[&str]) -> Command {
    Command::AccountAdd(AccountAdd {
        name: name.into(),
        provider: "a provider".into(),
        kind: AccountKind::Key,
        plan: String::new(),
        format: "messages".into(),
        address: "https://models.example".into(),
        credential: format!("key:{name}"),
        key_in: None,
        models: models
            .iter()
            .map(|m| ((*m).to_owned(), String::new()))
            .collect(),
        billed_by_use: false,
        serves: Serves::Any,
        key: None,
    })
}

fn fallback(model: &str, harness: &str) -> Fallback {
    Fallback {
        model: model.into(),
        harness: Some(harness.into()),
        effort: None,
        speed: None,
    }
}

/// `primary` in antigravity, `cross` in claude-code, `same` in antigravity
/// and `aliased` in `agy` (antigravity by another name), each served by an
/// account of its own so one can go without the others. `primary_served`
/// false leaves `primary` added with no account, as `model.add` makes it.
fn workspace_with(primary_served: bool) -> World {
    let mut w = World::new();
    setup(&mut w, primary_served);
    w
}

fn workspace() -> World {
    workspace_with(true)
}

fn setup(w: &mut World, primary_served: bool) {
    for harness in [PRIMARY_HARNESS, ALIAS_HARNESS, OTHER_HARNESS] {
        w.harness(harness);
    }
    model(w, "primary", PRIMARY_HARNESS);
    model(w, "cross", OTHER_HARNESS);
    model(w, "same", PRIMARY_HARNESS);
    model(w, "aliased", ALIAS_HARNESS);
    if primary_served {
        w.ok(w.member(), account("for-primary", &["primary"]));
    }
    w.ok(
        w.member(),
        account("for-fallbacks", &["cross", "same", "aliased"]),
    );
}

/// A role on `primary` in its harness, falling back on these.
fn worker_role(w: &mut World, fallbacks: Vec<Fallback>) -> RoleId {
    w.role("worker", |role| {
        role.model = Some("primary".into());
        role.harness = Some(PRIMARY_HARNESS.into());
        role.fallbacks = fallbacks;
    })
}

/// A thread in that role, in a project of its own.
fn thread_of(w: &mut World, role: &RoleId, project: &str) -> ThreadId {
    let p = w.project(project);
    let t = w.thread_in(&p, role, "The figures");
    let row = thread(w, &t);
    assert_eq!(
        (row.model.as_deref(), row.harness.as_deref()),
        (Some("primary"), Some(PRIMARY_HARNESS))
    );
    t
}

/// A thread in a role on `primary` in its harness, falling back on these.
fn worker(w: &mut World, fallbacks: Vec<Fallback>) -> ThreadId {
    let role = worker_role(w, fallbacks);
    thread_of(w, &role, "Spring launch")
}

fn thread(w: &World, id: &ThreadId) -> Thread {
    w.store.find::<Thread>(id.as_str()).unwrap().unwrap()
}

fn model_row(w: &World, name: &str) -> Model {
    w.store.find::<Model>(name).unwrap().unwrap()
}

fn wants(thread: &ThreadId) -> Command {
    Command::HubTurnWanted(TurnWanted {
        thread: thread.clone(),
        person_waiting: false,
        move_up_only_if_queued: false,
    })
}

fn found(w: &mut World, name: &str, state: ModelState) -> Applied {
    w.hub(Command::HubModelState(ModelStateSet {
        model: name.into(),
        state,
    }))
    .expect("the hub records what it found")
}

/// The model and harness a `turn.started` among these says, if one does.
fn started(events: &[Event]) -> Option<(String, String)> {
    events_of(events, EventKind::TurnStarted).first().map(|e| {
        (
            e.detail["model"].as_str().unwrap_or_default().to_owned(),
            e.detail["harness"].as_str().unwrap_or_default().to_owned(),
        )
    })
}

fn on(model: &str, harness: &str) -> Option<(String, String)> {
    Some((model.to_owned(), harness.to_owned()))
}

/// The thread asks for a turn and waits for `primary`.
fn queued_on_primary(w: &mut World, t: &ThreadId) {
    let applied = w.hub(wants(t)).unwrap();
    assert!(
        matches!(&applied.output, Output::Queued { waits_for: Capacity::Model { model }, .. } if model == "primary"),
        "{:?}",
        applied.output
    );
    assert_eq!(thread(w, t).state, ThreadState::Queued);
}

/// The thread asks for a turn and starts at once on this.
fn starts_at_once(w: &mut World, t: &ThreadId) -> Option<(String, String)> {
    let applied = w.hub(wants(t)).unwrap();
    assert_eq!(applied.output, Output::Started, "{:?}", applied.output);
    assert_eq!(thread(w, t).state, ThreadState::Running);
    started(&applied.events)
}

/// Scenario 1: A 1–2 s blip: the queued turn waits on its model, and starts on it,
/// in its own harness, the moment it is back. Never on the fallback.
#[test]
fn a_brief_blip_holds_the_turn_on_its_own_model_and_harness() {
    let mut w = workspace();
    let t = worker(&mut w, vec![fallback("cross", OTHER_HARNESS)]);
    let off_at = w.now;
    found(&mut w, "primary", ModelState::Off);
    assert_eq!(
        model_row(&w, "primary").off_since,
        Some(off_at),
        "off straight from up"
    );
    w.pass(1_000);
    queued_on_primary(&mut w, &t);
    w.pass(500);
    assert!(started(&w.tick()).is_none(), "still blinking: it waits");
    w.pass(500);
    let back = found(&mut w, "primary", ModelState::Up);
    assert_eq!(started(&back.events), on("primary", PRIMARY_HARNESS));
    let row = thread(&w, &t);
    assert_eq!(
        (row.state, row.model.as_deref(), row.harness.as_deref()),
        (ThreadState::Running, Some("primary"), Some(PRIMARY_HARNESS))
    );
    assert_eq!(
        model_row(&w, "primary").off_since,
        None,
        "up again: no longer off"
    );
}

/// Scenario 2: Off for the whole window: the tick at exactly 5_000 ms, and
/// never the one at 4_999 ms, weighs the queue again, and the turn moves to
/// the fallback.
#[test]
fn a_sustained_off_moves_the_turn_on_the_tick_at_the_boundary() {
    let mut w = workspace();
    let t = worker(&mut w, vec![fallback("cross", OTHER_HARNESS)]);
    found(&mut w, "primary", ModelState::Off);
    queued_on_primary(&mut w, &t);
    w.pass(DEBOUNCE - 1);
    assert!(started(&w.tick()).is_none(), "4 999 ms: still held");
    assert_eq!(thread(&w, &t).state, ThreadState::Queued);
    w.pass(1);
    assert_eq!(
        started(&w.tick()),
        on("cross", OTHER_HARNESS),
        "5 000 ms: moved"
    );
    let row = thread(&w, &t);
    assert_eq!(
        (row.state, row.model.as_deref(), row.harness.as_deref()),
        (ThreadState::Running, Some("cross"), Some(OTHER_HARNESS))
    );
    // The model is still off, as its last report left it; only its
    // debounce is over, said by the tick with an event.
    let p = model_row(&w, "primary");
    assert_eq!((p.state, p.off_since), (ModelState::Off, None));
}

/// Scenario 2b: A clock that jumps well past the window (a sleeping hub) moves it on
/// its first tick, and a turn asked for then starts on the fallback at once.
#[test]
fn a_large_jump_past_the_window_moves_the_turn_on_the_next_tick() {
    let mut w = workspace();
    let role = worker_role(&mut w, vec![fallback("cross", OTHER_HARNESS)]);
    let t = thread_of(&mut w, &role, "Spring launch");
    let later = thread_of(&mut w, &role, "Autumn fair");
    found(&mut w, "primary", ModelState::Off);
    queued_on_primary(&mut w, &t);
    w.pass(MINUTE);
    assert_eq!(started(&w.tick()), on("cross", OTHER_HARNESS));
    assert_eq!(thread(&w, &t).state, ThreadState::Running);
    assert_eq!(starts_at_once(&mut w, &later), on("cross", OTHER_HARNESS));
}

/// Scenario 3: The record on disk, reopened inside the window, still holds the
/// turn; reopened past it, its first tick moves it. The same report sent
/// again (a replay) leaves the window where it began.
#[test]
fn a_reopened_record_keeps_the_window_and_a_replay_does_not_restart_it() {
    let dir = std::env::temp_dir().join(format!("pill-model-off-debounce-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let mut w = World::with(SqliteStore::open(&path).unwrap());
    setup(&mut w, true);
    let t = worker(&mut w, vec![fallback("cross", OTHER_HARNESS)]);
    let off_at = w.now;
    let report = w.envelope(
        Actor::Hub,
        Command::HubModelState(ModelStateSet {
            model: "primary".into(),
            state: ModelState::Off,
        }),
    );
    let first = w.store.apply(&report, w.now).unwrap();
    assert!(!first.replayed);
    queued_on_primary(&mut w, &t);
    w.pass(2_000);
    let again = w.store.apply(&report, w.now).unwrap();
    assert!(again.replayed);
    assert_eq!(
        model_row(&w, "primary").off_since,
        Some(off_at),
        "a replay leaves the window where it began"
    );
    let now = w.now;
    drop(w);

    // Reopened inside the window: still held.
    let mut store = SqliteStore::open(&path).unwrap();
    assert_eq!(
        store.find::<Model>("primary").unwrap().unwrap().off_since,
        Some(off_at),
        "kept on disk"
    );
    assert!(started(&store.tick(now).unwrap()).is_none());
    assert_eq!(
        store.find::<Thread>(t.as_str()).unwrap().unwrap().state,
        ThreadState::Queued
    );
    assert!(started(&store.tick(off_at + DEBOUNCE - 1).unwrap()).is_none());
    drop(store);

    // Reopened past it: the first tick moves it.
    let mut store = SqliteStore::open(&path).unwrap();
    assert_eq!(
        started(&store.tick(off_at + DEBOUNCE).unwrap()),
        on("cross", OTHER_HARNESS)
    );
    let row = store.find::<Thread>(t.as_str()).unwrap().unwrap();
    assert_eq!(
        (row.state, row.model.as_deref()),
        (ThreadState::Running, Some("cross"))
    );
    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Scenario 3b: The same commands at the same times give the same record: the
/// window comes from the command's own time, nothing else.
#[test]
fn the_same_history_gives_the_same_outcome() {
    let run = || {
        let mut w = workspace();
        let t = worker(
            &mut w,
            vec![
                fallback("cross", OTHER_HARNESS),
                fallback("same", PRIMARY_HARNESS),
            ],
        );
        found(&mut w, "primary", ModelState::Off);
        queued_on_primary(&mut w, &t);
        let mut seen = Vec::new();
        for step in [1_000, 2_000, 1_999, 1, 3_000] {
            w.pass(step);
            let events = w.tick();
            let p = model_row(&w, "primary");
            let row = thread(&w, &t);
            seen.push((
                w.now - START,
                p.state,
                p.off_since.map(|at| at - START),
                row.state,
                row.model,
                row.harness,
                started(&events),
            ));
        }
        seen
    };
    let once = run();
    assert_eq!(once, run());
    // Held at 1 000, 3 000 and 4 999 ms; moved at 5 000.
    let held: Vec<ThreadState> = once.iter().map(|s| s.3).collect();
    assert_eq!(
        held,
        vec![
            ThreadState::Queued,
            ThreadState::Queued,
            ThreadState::Queued,
            ThreadState::Running,
            ThreadState::Running
        ]
    );
    assert_eq!(once[3].6, on("cross", OTHER_HARNESS));
}

/// Scenario 4: Every other kind of off, and a model not up for another reason, moves
/// the turn to the fallback at once, as before.
#[test]
fn any_other_kind_of_not_up_falls_back_at_once() {
    type Make = fn(&mut World);
    let cases: [(&str, Make); 7] = [
        ("signed out", |w| {
            found(w, "primary", ModelState::SignIn);
        }),
        ("limited", |w| {
            found(w, "primary", ModelState::Limited { until: None });
        }),
        ("down", |w| {
            let since = w.now;
            found(w, "primary", ModelState::Down { since });
        }),
        ("off from limited", |w| {
            found(w, "primary", ModelState::Limited { until: None });
            found(w, "primary", ModelState::Off);
        }),
        ("off from down", |w| {
            let since = w.now;
            found(w, "primary", ModelState::Down { since });
            found(w, "primary", ModelState::Off);
        }),
        ("its accounts taken away", |w| {
            w.ok(
                w.member(),
                Command::ModelUpdate(ModelUpdate {
                    model: "primary".into(),
                    names: None,
                    efforts: None,
                    accounts: Some(Vec::new()),
                }),
            );
        }),
        ("a blip, then its accounts taken away", |w| {
            found(w, "primary", ModelState::Off);
            w.ok(
                w.member(),
                Command::ModelUpdate(ModelUpdate {
                    model: "primary".into(),
                    names: None,
                    efforts: None,
                    accounts: Some(Vec::new()),
                }),
            );
        }),
    ];
    for (why, make) in cases {
        let mut w = workspace();
        let t = worker(&mut w, vec![fallback("cross", OTHER_HARNESS)]);
        make(&mut w);
        let p = model_row(&w, "primary");
        assert_ne!(p.state, ModelState::Up, "{why}");
        assert_eq!(p.off_since, None, "{why}: no window");
        assert_eq!(
            starts_at_once(&mut w, &t),
            on("cross", OTHER_HARNESS),
            "{why}"
        );
    }
}

/// Scenario 4, removal: its only account removed takes the model out of
/// the record (no provider is left for it), and nothing names it any more:
/// the turn is never held for it, and starts at once.
#[test]
fn its_only_account_removed_never_holds_the_turn() {
    let mut w = workspace();
    let t = worker(&mut w, vec![fallback("cross", OTHER_HARNESS)]);
    found(&mut w, "primary", ModelState::Off);
    w.ok(
        w.member(),
        Command::AccountRemove(OnAccount {
            account: "for-primary".into(),
        }),
    );
    assert_eq!(w.store.find::<Model>("primary").unwrap(), None, "pruned");
    let applied = w.hub(wants(&t)).unwrap();
    assert_eq!(applied.output, Output::Started, "{:?}", applied.output);
    let (model, _) = started(&applied.events).expect("a turn started");
    assert_ne!(model, "primary");
}

/// Scenario 4b: A model added with no account is off, never having been up: no
/// window.
#[test]
fn a_model_added_with_no_account_falls_back_at_once() {
    let mut w = workspace_with(false);
    let p = model_row(&w, "primary");
    assert_eq!((p.state, p.off_since), (ModelState::Off, None));
    let t = worker(&mut w, vec![fallback("cross", OTHER_HARNESS)]);
    assert_eq!(starts_at_once(&mut w, &t), on("cross", OTHER_HARNESS));
}

/// Scenario 4c: An off row an older hub wrote has no `off_since`: no window.
#[test]
fn an_older_off_row_falls_back_at_once() {
    let dir = std::env::temp_dir().join(format!("pill-model-off-legacy-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let mut w = World::with(SqliteStore::open(&path).unwrap());
    setup(&mut w, true);
    let t = worker(&mut w, vec![fallback("cross", OTHER_HARNESS)]);
    found(&mut w, "primary", ModelState::Off);
    assert!(model_row(&w, "primary").off_since.is_some());
    // As an older hub wrote it: no such field at all.
    let raw = rusqlite::Connection::open(&path).unwrap();
    let changed = raw
        .execute(
            "UPDATE r_model SET body = json_remove(body, '$.off_since') WHERE id = 'primary'",
            [],
        )
        .unwrap();
    assert_eq!(changed, 1);
    drop(raw);
    let p = model_row(&w, "primary");
    assert_eq!((p.state, p.off_since), (ModelState::Off, None));
    assert_eq!(starts_at_once(&mut w, &t), on("cross", OTHER_HARNESS));
    drop(w);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Scenario 5: A fallback in the same harness, by its name or another of its names,
/// runs at once inside the window: nothing moves harness.
#[test]
fn a_fallback_in_the_same_harness_runs_at_once_inside_the_window() {
    for (model, harness) in [("same", PRIMARY_HARNESS), ("aliased", ALIAS_HARNESS)] {
        let mut w = workspace();
        let t = worker(&mut w, vec![fallback(model, harness)]);
        found(&mut w, "primary", ModelState::Off);
        assert!(model_row(&w, "primary").off_since.is_some());
        w.pass(1_000);
        assert_eq!(starts_at_once(&mut w, &t), on(model, harness), "{harness}");
    }
}

/// Scenario 6: The first fallback that is up is in another harness, a later one in
/// the same: inside the window the turn waits, never skipping to the later
/// one, and after it runs on the first, in the role's order.
#[test]
fn the_roles_order_is_kept_inside_the_window() {
    let mut w = workspace();
    let t = worker(
        &mut w,
        vec![
            fallback("cross", OTHER_HARNESS),
            fallback("same", PRIMARY_HARNESS),
        ],
    );
    found(&mut w, "primary", ModelState::Off);
    queued_on_primary(&mut w, &t);
    w.pass(DEBOUNCE - 1);
    assert!(
        started(&w.tick()).is_none(),
        "never the second ahead of the first"
    );
    w.pass(1);
    assert_eq!(started(&w.tick()), on("cross", OTHER_HARNESS));

    // The first not up: the same-harness one is first, and runs at once.
    let mut w = workspace();
    let t = worker(
        &mut w,
        vec![
            fallback("cross", OTHER_HARNESS),
            fallback("same", PRIMARY_HARNESS),
        ],
    );
    found(&mut w, "cross", ModelState::SignIn);
    found(&mut w, "primary", ModelState::Off);
    assert_eq!(starts_at_once(&mut w, &t), on("same", PRIMARY_HARNESS));
}

/// Scenario 7: Back up and off again later: a fresh window, from the second report.
#[test]
fn a_second_blip_after_recovery_gets_a_fresh_window() {
    let mut w = workspace();
    let t = worker(&mut w, vec![fallback("cross", OTHER_HARNESS)]);
    let first = w.now;
    found(&mut w, "primary", ModelState::Off);
    w.pass(1_000);
    found(&mut w, "primary", ModelState::Up);
    assert_eq!(model_row(&w, "primary").off_since, None);
    w.pass(MINUTE);
    let second = w.now;
    found(&mut w, "primary", ModelState::Off);
    assert_eq!(model_row(&w, "primary").off_since, Some(second));
    assert!(second - first > DEBOUNCE);
    queued_on_primary(&mut w, &t);
    w.pass(DEBOUNCE - 1);
    assert!(started(&w.tick()).is_none(), "the second window holds");
    w.pass(1);
    assert_eq!(started(&w.tick()), on("cross", OTHER_HARNESS));
}

/// Scenario 7b: A clock that stepped back, to before the report, is never inside the
/// window: the turn is never stuck waiting for a time that already came.
#[test]
fn a_clock_stepped_back_does_not_hold_the_turn() {
    let mut w = workspace();
    let t = worker(&mut w, vec![fallback("cross", OTHER_HARNESS)]);
    found(&mut w, "primary", ModelState::Off);
    w.now -= 1_000;
    assert_eq!(starts_at_once(&mut w, &t), on("cross", OTHER_HARNESS));
}

/// Scenario 8: A thread that runs in a cloud sandbox of its own waits out the
/// window the same way, and moves when it is over.
#[test]
fn a_thread_in_a_cloud_sandbox_waits_out_the_window_too() {
    let sandboxed = |w: &mut World| {
        // A place on the host it would otherwise run at.
        w.place("The office machine", 4);
        w.ok(
            w.member(),
            Command::SandboxProviderAdd(SandboxProviderAdd {
                kind: SandboxKind::Integrated,
                plugin: "boat.dev".into(),
                name: None,
                credential: Some("boat-api-key".into()),
                fields: None,
                capabilities: None,
                key: None,
                setup_url: None,
                tier: None,
                use_for_heavy_jobs: false,
            }),
        );
        let boat = w
            .store
            .find::<Workspace>(WORKSPACE_KEY)
            .unwrap()
            .unwrap()
            .sandbox_providers[0]
            .id
            .clone();
        w.ok(
            w.member(),
            Command::WorkspaceSetTarget(SetTarget {
                target: Some(ExecTarget::Sandbox { provider: boat }),
            }),
        );
    };
    let at_no_place = |w: &World, t: &ThreadId| {
        assert_eq!(thread(w, t).place, None, "in its sandbox, at no place")
    };

    // A blip: back on its own model.
    let mut w = workspace();
    sandboxed(&mut w);
    let t = worker(&mut w, vec![fallback("cross", OTHER_HARNESS)]);
    found(&mut w, "primary", ModelState::Off);
    queued_on_primary(&mut w, &t);
    w.pass(2_000);
    assert!(started(&w.tick()).is_none());
    assert_eq!(
        started(&found(&mut w, "primary", ModelState::Up).events),
        on("primary", PRIMARY_HARNESS)
    );
    at_no_place(&w, &t);

    // Off for good: moved on the tick at the boundary.
    let mut w = workspace();
    sandboxed(&mut w);
    let t = worker(&mut w, vec![fallback("cross", OTHER_HARNESS)]);
    found(&mut w, "primary", ModelState::Off);
    queued_on_primary(&mut w, &t);
    w.pass(DEBOUNCE - 1);
    assert!(started(&w.tick()).is_none());
    w.pass(1);
    assert_eq!(started(&w.tick()), on("cross", OTHER_HARNESS));
    at_no_place(&w, &t);
}

fn queue_entry(w: &World, id: &ThreadId) -> QueueEntry {
    let key = Runner::Thread { thread: id.clone() }.key();
    w.store
        .queue_order()
        .unwrap()
        .into_iter()
        .find(|e| e.who.key() == key)
        .unwrap_or_else(|| panic!("{id} is not in the queue"))
}

/// No queued row is written at a revision the record has not reached.
fn no_queue_entry_ahead(w: &World) {
    let at = w.store.revision();
    for entry in w.store.queue_order().unwrap() {
        assert!(
            entry.rev <= at,
            "{:?} is at {:?}, ahead of the record at {at:?}",
            entry.who,
            entry.rev
        );
    }
}

fn ends(thread: &ThreadId) -> Command {
    Command::HubTurnEnded(OnThread {
        thread: thread.clone(),
    })
}

/// One place with room for one thread, taken by a turn on `primary`; then
/// `primary` is reported off, and a second thread waits for it.
fn a_full_place_and_primary_off(w: &mut World) -> (ThreadId, ThreadId, Millis) {
    w.place("The office machine", 1);
    let role = worker_role(w, vec![fallback("cross", OTHER_HARNESS)]);
    let first = thread_of(w, &role, "Spring launch");
    assert_eq!(starts_at_once(w, &first), on("primary", PRIMARY_HARNESS));
    assert!(thread(w, &first).place.is_some());
    let off_at = w.now;
    found(w, "primary", ModelState::Off);
    let second = thread_of(w, &role, "Autumn fair");
    queued_on_primary(w, &second);
    (first, second, off_at)
}

/// Review 1, P1: the window ends with an event of its own. The waiting
/// turn, weighed again then, now waits for the full place, and its entry
/// is written in that change, never ahead of the record.
#[test]
fn the_window_ends_with_an_event_and_the_queue_is_weighed_in_that_change() {
    let mut w = workspace();
    let (_, second, off_at) = a_full_place_and_primary_off(&mut w);
    let waited = queue_entry(&w, &second).why;
    assert!(
        waited.as_deref().is_some_and(|why| why.contains("primary")),
        "{waited:?}"
    );

    w.pass(DEBOUNCE - 1);
    let before = w.store.revision();
    let events = w.tick();
    assert!(
        events.is_empty(),
        "inside the window the tick says nothing: {:?}",
        events.iter().map(|e| e.kind).collect::<Vec<_>>()
    );
    assert_eq!(w.store.revision(), before);
    assert_eq!(queue_entry(&w, &second).why, waited);
    assert_eq!(model_row(&w, "primary").off_since, Some(off_at));
    no_queue_entry_ahead(&w);

    w.pass(1);
    let events = w.tick();
    let over = events_of(&events, EventKind::ModelUpdated);
    assert_eq!(over.len(), 1, "{events:?}");
    assert_eq!(over[0].row.id, "primary");
    assert_eq!(over[0].detail["why"], "its debounce ended");
    assert_eq!(w.store.revision(), before.next());
    assert_eq!(model_row(&w, "primary").off_since, None);
    // Still queued, now for the place: the fallback is up, the place full.
    assert_eq!(thread(&w, &second).state, ThreadState::Queued);
    let now = queue_entry(&w, &second).why;
    assert_ne!(now, waited);
    assert!(
        now.as_deref()
            .is_some_and(|why| why.contains("The office machine")),
        "{now:?}"
    );
    no_queue_entry_ahead(&w);
}

/// Review 1, P2-1: once the window has ended, later ticks while the model
/// stays off say nothing and write nothing.
#[test]
fn ticks_after_the_window_ended_say_and_write_nothing() {
    let mut w = workspace();
    let (_, second, _) = a_full_place_and_primary_off(&mut w);
    w.pass(DEBOUNCE);
    assert_eq!(events_of(&w.tick(), EventKind::ModelUpdated).len(), 1);
    let at = w.store.revision();
    let entry = queue_entry(&w, &second);
    for step in [1_000, 10_000] {
        w.pass(step);
        let events = w.tick();
        assert!(
            events.is_empty(),
            "+{step} ms: {:?}",
            events.iter().map(|e| e.kind).collect::<Vec<_>>()
        );
        assert_eq!(w.store.revision(), at, "+{step} ms");
        assert_eq!(queue_entry(&w, &second), entry, "+{step} ms");
        let p = model_row(&w, "primary");
        assert_eq!((p.state, p.off_since), (ModelState::Off, None));
    }
}

/// The gateway reports off again, under a new id, inside the window: the
/// model is already so, and the window still ends five seconds after the
/// first report.
#[test]
fn a_second_off_report_with_a_new_id_does_not_restart_the_window() {
    let mut w = workspace();
    let t = worker(&mut w, vec![fallback("cross", OTHER_HARNESS)]);
    let off_at = w.now;
    found(&mut w, "primary", ModelState::Off);
    queued_on_primary(&mut w, &t);
    w.pass(2_000);
    let again = found(&mut w, "primary", ModelState::Off);
    assert!(!again.replayed, "a new id, not the store's dedupe");
    assert!(
        matches!(again.output, Output::Skipped { .. }),
        "{:?}",
        again.output
    );
    assert_eq!(model_row(&w, "primary").off_since, Some(off_at));
    w.pass(DEBOUNCE - 1 - 2_000);
    assert!(
        started(&w.tick()).is_none(),
        "4 999 ms after the first report"
    );
    w.pass(1);
    assert_eq!(
        started(&w.tick()),
        on("cross", OTHER_HARNESS),
        "5 000 ms after the first report"
    );
}

/// The WS1 case: a turn already waiting for room (its role at its limit)
/// gets room while its model blinks off. It waits the blip out, never
/// moving to the fallback in another harness, and starts on its own model
/// and harness once the model is back.
#[test]
fn a_turn_given_room_during_a_blip_waits_for_its_own_model() {
    let mut w = workspace();
    let role = w.role("worker", |role| {
        role.model = Some("primary".into());
        role.harness = Some(PRIMARY_HARNESS.into());
        role.fallbacks = vec![fallback("cross", OTHER_HARNESS)];
        role.at_once = Some(1);
    });
    let first = thread_of(&mut w, &role, "Spring launch");
    let second = thread_of(&mut w, &role, "Autumn fair");
    assert_eq!(
        starts_at_once(&mut w, &first),
        on("primary", PRIMARY_HARNESS)
    );
    let applied = w.hub(wants(&second)).unwrap();
    assert!(
        matches!(
            &applied.output,
            Output::Queued {
                waits_for: Capacity::Role { .. },
                ..
            }
        ),
        "{:?}",
        applied.output
    );

    found(&mut w, "primary", ModelState::Off);
    w.pass(1_000);
    // Room: the first turn ends inside the window.
    let ended = w.hub(ends(&first)).unwrap();
    assert!(
        started(&ended.events).is_none(),
        "never on the fallback: {:?}",
        started(&ended.events)
    );
    assert_eq!(thread(&w, &second).state, ThreadState::Queued);
    no_queue_entry_ahead(&w);

    w.pass(1_000);
    let back = found(&mut w, "primary", ModelState::Up);
    assert_eq!(started(&back.events), on("primary", PRIMARY_HARNESS));
    let row = thread(&w, &second);
    assert_eq!(
        (row.state, row.model.as_deref(), row.harness.as_deref()),
        (ThreadState::Running, Some("primary"), Some(PRIMARY_HARNESS))
    );
}
