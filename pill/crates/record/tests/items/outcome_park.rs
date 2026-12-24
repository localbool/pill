//! Parking an outcome: until a time, or (the app's "Move to Later") until
//! someone resumes it. `wake` left out or null is the second; a number is
//! the first, as before.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

fn outcome_row(w: &World, id: &OutcomeId) -> Outcome {
    w.store
        .find::<Outcome>(id.as_str())
        .expect("the store reads")
        .unwrap_or_else(|| panic!("{id} is not in the record"))
}

fn park_from_json(args: serde_json::Value) -> Command {
    serde_json::from_value(serde_json::json!({ "name": "outcome.park", "args": args }))
        .unwrap_or_else(|e| panic!("`outcome.park` {args} does not parse: {e}"))
}

#[test]
fn wake_left_out_or_null_parses_as_until_resumed() {
    let id = "out_00000000000000000000000000";
    for args in [
        serde_json::json!({ "outcome": id }),
        serde_json::json!({ "outcome": id, "wake": null }),
    ] {
        match park_from_json(args.clone()) {
            Command::OutcomePark(p) => assert_eq!(p.wake, None, "{args}"),
            other => panic!("{args} parsed as {other:?}"),
        }
    }
    match park_from_json(serde_json::json!({ "outcome": id, "wake": START + DAY })) {
        Command::OutcomePark(p) => assert_eq!(p.wake, Some(START + DAY)),
        other => panic!("parsed as {other:?}"),
    }
    // A wake that is not a time is still refused.
    assert!(serde_json::from_value::<Command>(serde_json::json!({
        "name": "outcome.park",
        "args": { "outcome": id, "wake": "soon" },
    }))
    .is_err());
}

#[test]
fn move_to_later_parks_until_resumed() {
    let mut w = World::new();
    let project = w.project("Launch");
    let outcome = w.outcome(&project, "Press kit ready");

    // What the app's "Move to Later" sends: no time to wake at.
    let applied = w.ok(
        w.member(),
        park_from_json(serde_json::json!({ "outcome": outcome.as_str() })),
    );
    let parked = events_of(&applied.events, EventKind::OutcomeParked);
    assert_eq!(parked.len(), 1, "{:?}", applied.events);
    assert!(parked[0].detail["wake"].is_null(), "{}", parked[0].detail);
    let row = outcome_row(&w, &outcome);
    assert_eq!(row.state, OutcomeState::Later);
    assert_eq!(row.wake, None, "parked until resumed");

    // Days later, nothing brings it back by itself.
    w.pass(30 * DAY);
    w.tick();
    assert_eq!(outcome_row(&w, &outcome).state, OutcomeState::Later);

    w.ok(
        w.member(),
        Command::OutcomeResume(OnOutcome {
            outcome: outcome.clone(),
        }),
    );
    let row = outcome_row(&w, &outcome);
    assert_eq!(row.state, OutcomeState::Open);
    assert_eq!(row.wake, None);

    // An older client's explicit null is taken the same way.
    w.ok(
        w.member(),
        park_from_json(serde_json::json!({ "outcome": outcome.as_str(), "wake": null })),
    );
    let row = outcome_row(&w, &outcome);
    assert_eq!(row.state, OutcomeState::Later);
    assert_eq!(row.wake, None);
}

#[test]
fn park_until_a_time_keeps_the_time() {
    let mut w = World::new();
    let project = w.project("Launch");
    let outcome = w.outcome(&project, "Press kit ready");
    let wake = START + 7 * DAY;
    w.ok(
        w.member(),
        Command::OutcomePark(OutcomePark {
            outcome: outcome.clone(),
            wake: Some(wake),
        }),
    );
    let row = outcome_row(&w, &outcome);
    assert_eq!(row.state, OutcomeState::Later);
    assert_eq!(row.wake, Some(wake));

    // Just before its time, the hub's tick leaves it parked.
    w.pass(7 * DAY - 1);
    w.tick();
    assert_eq!(outcome_row(&w, &outcome).state, OutcomeState::Later);

    // At its time, the tick brings it back.
    w.pass(1);
    let events = w.tick();
    let row = outcome_row(&w, &outcome);
    assert_eq!(row.state, OutcomeState::Open);
    assert_eq!(row.wake, None);
    let resumed: Vec<_> = events_of(&events, EventKind::OutcomeResumed)
        .into_iter()
        .filter(|e| e.row.id == outcome.as_str())
        .collect();
    assert_eq!(resumed.len(), 1, "{events:?}");
    assert_eq!(resumed[0].detail["why"], "due");
}

#[test]
fn a_done_outcome_is_not_parked() {
    let mut w = World::new();
    let project = w.project("Launch");
    let outcome = w.outcome(&project, "Press kit ready");
    w.ok(
        w.member(),
        Command::OutcomeClose(OnOutcome {
            outcome: outcome.clone(),
        }),
    );
    let rejected = w.refused(
        w.member(),
        Command::OutcomePark(OutcomePark {
            outcome,
            wake: None,
        }),
    );
    match rejected {
        Rejected::Conflict { reason } => {
            assert!(reason.contains("the outcome is done"), "{reason}")
        }
        other => panic!("refused as {other:?}"),
    }
}
