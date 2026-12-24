//! Auto-update: the member turns it on (never a thread by itself), and the
//! hub's start of the update it found (`hub.fleet_auto_start`) is checked
//! again against the workspace row before any rollout starts.

use crate::common;

use common::*;
use pill_proto::command::NoArgs;
use pill_proto::fleet::{AutoUpdate, FleetAutoStart, FleetCounts, FleetProgress, RolloutState, SetAutoUpdate, SetReleaseChannel, UpdateAvailable, UpdateChecked};
use pill_proto::*;

fn ws(world: &World) -> Workspace {
    world.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap()
}

fn set(world: &mut World, to: AutoUpdate) -> Applied {
    let member = world.member();
    world.ok(member, Command::WorkspaceSetAutoUpdate(SetAutoUpdate { auto_update: to }))
}

fn found(world: &mut World, version: &str, interrupts_threads: bool, updates_hub: bool) {
    let checked = UpdateChecked {
        available: Some(UpdateAvailable { version: version.into(), manifest_seq: 7, published_at: 1, notes: String::new(), checked_at: 1, interrupts_threads, updates_nodes: true, updates_hub }),
        running: "0.1.0".into(),
        channel: Some("stable".into()),
    };
    world.hub(Command::HubUpdateChecked(checked)).expect("taken");
}

fn auto(version: &str, include_hub: bool) -> Command {
    Command::HubFleetAutoStart(FleetAutoStart { version: version.into(), channel: "stable".into(), include_hub })
}

fn skipped_with(applied: &Applied, words: &str) {
    match &applied.output {
        Output::Skipped { reason } => assert!(reason.contains(words), "skipped for `{reason}`, not `{words}`"),
        other => panic!("not skipped ({words}): {other:?}"),
    }
}

fn settle(world: &mut World, version: &str, state: RolloutState) {
    let started_at = ws(world).fleet.unwrap().started_at;
    let report = FleetProgress { target_version: version.into(), state, wave: 4, halted: None, halted_code: None, counts: FleetCounts::default(), resumed_at: 0, started_at };
    world.hub(Command::HubFleetProgress(report)).expect("taken");
}

#[test]
fn auto_update_is_off_by_default_set_by_the_member_and_kept_off_the_wire_when_off() {
    let mut world = World::new();
    assert_eq!(ws(&world).auto_update, AutoUpdate::Off);
    let json = serde_json::to_value(ws(&world)).unwrap();
    assert!(json.get("auto_update").is_none(), "off is left out: {json}");

    let done = set(&mut world, AutoUpdate::NonInterrupting);
    assert!(matches!(done.output, Output::Done), "{:?}", done.output);
    assert_eq!(ws(&world).auto_update, AutoUpdate::NonInterrupting);
    assert_eq!(serde_json::to_value(ws(&world)).unwrap()["auto_update"], "non_interrupting");

    let again = set(&mut world, AutoUpdate::NonInterrupting);
    skipped_with(&again, "it is that already");

    set(&mut world, AutoUpdate::All);
    assert_eq!(ws(&world).auto_update, AutoUpdate::All);
    set(&mut world, AutoUpdate::Off);
    assert_eq!(ws(&world).auto_update, AutoUpdate::Off);

    // A workspace row from before auto-update reads as off.
    let mut old = serde_json::to_value(ws(&world)).unwrap();
    old.as_object_mut().unwrap().remove("auto_update");
    let read: Workspace = serde_json::from_value(old).unwrap();
    assert_eq!(read.auto_update, AutoUpdate::Off);
}

#[test]
fn only_the_hub_starts_an_auto_update() {
    let mut world = World::new();
    set(&mut world, AutoUpdate::All);
    found(&mut world, "0.2.0", false, true);
    let member = world.member();
    assert!(world.send(member, auto("0.2.0", true)).is_err(), "a member never sends the hub's own start");
    assert!(ws(&world).fleet.is_none());
}

#[test]
fn off_never_starts_anything() {
    let mut world = World::new();
    found(&mut world, "0.2.0", false, true);
    let out = world.hub(auto("0.2.0", true)).expect("not an error");
    skipped_with(&out, "auto-update is off");
    assert!(ws(&world).fleet.is_none());
}

#[test]
fn non_interrupting_skips_an_interrupting_release_and_starts_one_that_is_not() {
    let mut world = World::new();
    set(&mut world, AutoUpdate::NonInterrupting);
    found(&mut world, "0.2.0", true, true);
    let out = world.hub(auto("0.2.0", true)).expect("not an error");
    skipped_with(&out, "non-interrupting only");
    assert!(ws(&world).fleet.is_none());

    // The same release found again, interrupting nothing now.
    found(&mut world, "0.2.0", false, true);
    let out = world.hub(auto("0.2.0", true)).expect("taken");
    assert!(matches!(out.output, Output::Done), "{:?}", out.output);
    let fleet = ws(&world).fleet.unwrap();
    assert_eq!((fleet.target_version.as_str(), fleet.state, fleet.include_hub, fleet.channel.as_str()), ("0.2.0", RolloutState::Rolling, true, "stable"));
    let set_events = events_of(&out.events, EventKind::FleetSet);
    assert_eq!(set_events.len(), 1);
    assert_eq!(set_events[0].detail["auto"], true);
}

#[test]
fn all_starts_an_interrupting_release_and_a_catch_up_of_the_machines() {
    let mut world = World::new();
    set(&mut world, AutoUpdate::All);
    found(&mut world, "v0.2.0", true, true);
    let out = world.hub(auto("v0.2.0", true)).expect("taken");
    assert!(matches!(out.output, Output::Done), "{:?}", out.output);
    assert_eq!(ws(&world).fleet.unwrap().target_version, "0.2.0");
    settle(&mut world, "0.2.0", RolloutState::Done);

    // A catch-up of the machines alone: the hub stays as it is.
    found(&mut world, "0.2.1", true, false);
    let out = world.hub(auto("0.2.1", false)).expect("taken");
    assert!(matches!(out.output, Output::Done), "{:?}", out.output);
    let fleet = ws(&world).fleet.unwrap();
    assert_eq!((fleet.target_version.as_str(), fleet.include_hub), ("0.2.1", false));
}

#[test]
fn a_start_of_another_offer_or_channel_than_the_one_held_is_skipped() {
    let mut world = World::new();
    set(&mut world, AutoUpdate::All);
    let none = world.hub(auto("0.2.0", true)).expect("not an error");
    skipped_with(&none, "no update is available");

    found(&mut world, "0.2.0", false, true);
    skipped_with(&world.hub(auto("0.3.0", true)).unwrap(), "not the update available now");
    skipped_with(&world.hub(auto("0.2.0", false)).unwrap(), "not the update available now");
    let other = world.hub(Command::HubFleetAutoStart(FleetAutoStart { version: "0.2.0".into(), channel: "redpill".into(), include_hub: true })).unwrap();
    skipped_with(&other, "another channel");
    assert!(ws(&world).fleet.is_none());

    // Switched tracks: what stable found is dropped, so a stable start is skipped.
    let member = world.member();
    world.ok(member, Command::WorkspaceSetReleaseChannel(SetReleaseChannel { release_channel: "redpill".into() }));
    skipped_with(&world.hub(auto("0.2.0", true)).unwrap(), "another channel");
    assert!(ws(&world).fleet.is_none());
}

#[test]
fn a_rollout_under_way_is_never_replaced() {
    let mut world = World::new();
    set(&mut world, AutoUpdate::All);
    found(&mut world, "0.2.0", false, true);
    world.hub(auto("0.2.0", true)).expect("taken");
    found(&mut world, "0.3.0", false, true);
    skipped_with(&world.hub(auto("0.3.0", true)).unwrap(), "a rollout is under way");
    let member = world.member();
    world.ok(member, Command::FleetUpdatePause(NoArgs::default()));
    skipped_with(&world.hub(auto("0.3.0", true)).unwrap(), "a rollout is under way");
    assert_eq!(ws(&world).fleet.unwrap().target_version, "0.2.0");
}

#[test]
fn a_version_halted_cancelled_or_done_is_never_started_again_by_itself_but_a_newer_one_is() {
    for stop in [RolloutState::Halted, RolloutState::Cancelled, RolloutState::Done] {
        let mut world = World::new();
        set(&mut world, AutoUpdate::All);
        found(&mut world, "0.2.0", false, true);
        world.hub(auto("0.2.0", true)).expect("taken");
        world.pass(MINUTE);
        if stop == RolloutState::Cancelled {
            let member = world.member();
            world.ok(member, Command::FleetUpdateCancel(NoArgs::default()));
        } else {
            settle(&mut world, "0.2.0", stop);
        }
        assert_eq!(ws(&world).fleet.unwrap().state, stop);
        let first = ws(&world).fleet.unwrap().started_at;

        skipped_with(&world.hub(auto("0.2.0", true)).unwrap(), "already attempted or stopped");
        assert_eq!(ws(&world).fleet.unwrap().state, stop, "{stop:?} left as it was");

        // A newer release found after it: started, later than the one before.
        world.pass(MINUTE);
        found(&mut world, "0.3.0", false, true);
        let out = world.hub(auto("0.3.0", true)).expect("taken");
        assert!(matches!(out.output, Output::Done), "{stop:?}: {:?}", out.output);
        let fleet = ws(&world).fleet.unwrap();
        assert_eq!((fleet.target_version.as_str(), fleet.state), ("0.3.0", RolloutState::Rolling));
        assert!(fleet.started_at > first);
    }
}
