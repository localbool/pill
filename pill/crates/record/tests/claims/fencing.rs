//! Old runs can't overwrite newer work: a task's Done, Failed or Dropped from
//! a run that no longer holds it changes nothing. Silence never hands a task
//! on; only a stuck verdict with a reason does, and that verdict fences the
//! run it took the task from.
//!
//! Run with `cargo test -p pill-record --test claims fencing::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

fn row(w: &World, thread: &ThreadId) -> Thread {
    w.store.find::<Thread>(thread.as_str()).unwrap().unwrap()
}

fn close(item: &ItemId, epoch: Option<u64>) -> Command {
    Command::ItemClose(ItemClose {
        retention_sources: Default::default(),
        item: item.clone(),
        proof: ProofOf::Manual { note: "Done, as far as this run knows".into() },
        version: None,
        epoch,
        result: None,
        tags: Vec::new(),
    })
}

fn place_for(w: &mut World, project: &ProjectId) {
    let office = w.place("The office machine", 4);
    w.ok(
        w.member(),
        Command::ProjectSetPlaces(ProjectSetPlaces {
            project: project.clone(),
            threads: Some(vec![PlaceSwitch { place: office, on: true }]),
            jobs: None,
            job_box: None,
        }),
    );
}

/// A lapsed lease another thread took: the first run's late Done is refused,
/// whether it names its old claim or not; the new holder's goes through.
#[test]
fn a_late_done_from_an_earlier_run_never_overwrites_the_new_holders_work() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let kit = w.outcome(&launch, "Press kit");
    let first = w.thread(Some(&launch), "First writer");
    let second = w.thread(Some(&launch), "Second writer");
    let mut text = item_under(&kit, "Write the release text");
    text.holder = Some(Holder::Agent { role: None });
    let (text, _) = w.file(w.member(), text);

    w.claim(&first, &text, HOUR).unwrap();
    let old = w.item(&text).claim.unwrap().epoch;
    assert!(old > 0, "a claim has an epoch");
    w.pass(2 * HOUR);
    w.claim(&second, &text, HOUR).unwrap();
    let new = w.item(&text).claim.unwrap();
    assert_eq!(new.thread, second);
    assert!(new.epoch > old, "a later claim has a higher epoch");
    assert_eq!(w.item(&text).fenced.as_ref().map(|f| &f.thread), Some(&first));

    // The first run comes back late and says it is done.
    for epoch in [None, Some(old)] {
        let refused = w.refused(World::agent(&first), close(&text, epoch));
        assert!(refused.to_string().contains("stale run"), "{refused}");
        assert_eq!(w.item(&text).state, ItemState::Open);
    }
    let refused = w.refused(World::agent(&first), Command::ItemDrop(ItemNote { retention_sources: Default::default(), item: text.clone(), note: "No longer needed".into() }));
    assert!(refused.to_string().contains("stale run"), "{refused}");
    // An epoch that is not the claim's is refused even from the holder.
    let refused = w.refused(World::agent(&second), close(&text, Some(old)));
    assert!(refused.to_string().contains("stale run"), "{refused}");
    // The holder's own close, naming its claim, goes through.
    w.ok(World::agent(&second), close(&text, Some(new.epoch)));
    assert_eq!(w.item(&text).state, ItemState::Closed);
}

/// Silence alone hands nothing on: a stuck with no reason is skipped and the
/// thread keeps its tasks. A stuck verdict with its reason releases them and
/// fences the stuck run, so its late Done is refused while the task waits for
/// its next holder.
#[test]
fn only_a_stuck_verdict_with_a_reason_hands_a_task_on() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    place_for(&mut w, &launch);
    let kit = w.outcome(&launch, "Press kit");
    let writer = w.thread(Some(&launch), "The press kit");
    let mut text = item_under(&kit, "Write the release text");
    text.holder = Some(Holder::Agent { role: None });
    let (text, _) = w.file(w.member(), text);
    w.claim(&writer, &text, 4 * HOUR).unwrap();
    w.hub(Command::HubTurnWanted(TurnWanted { thread: writer.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap();
    let turn = row(&w, &writer).turn.expect("a turn");
    let on = |reason: Option<&str>| OnTurn { thread: writer.clone(), turn: turn.clone(), reason: reason.map(str::to_owned) };

    w.hub(Command::HubNudged(on(None))).unwrap();
    w.pass(30 * MINUTE);
    // Quiet past its limit, with no verdict: nothing is handed on.
    let silent = w.hub(Command::HubStuck(on(None))).unwrap();
    assert!(matches!(silent.output, Output::Skipped { .. }), "{:?}", silent.output);
    assert_eq!(w.item(&text).claim.map(|c| c.thread), Some(writer.clone()));
    assert!(row(&w, &writer).quiet.unwrap().stuck_at.is_none());

    // The verdict, with its reason: the task is handed on and the run fenced.
    w.hub(Command::HubStuck(on(Some("judged stuck: it waits on nothing that will come")))).unwrap();
    let item = w.item(&text);
    assert!(item.claim.is_none());
    let fenced = item.fenced.expect("the stuck run is fenced");
    assert_eq!(fenced.thread, writer);
    // Never the verdict, which is its thread's own: other projects' threads
    // read the item.
    assert_eq!(fenced.why, pill_record::QUIET);
    assert_eq!(row(&w, &writer).last_turn.unwrap().reason.as_deref(), Some("judged stuck: it waits on nothing that will come"));
    let refused = w.refused(World::agent(&writer), close(&text, None));
    assert!(refused.to_string().contains("stale run"), "{refused}");
    // Claimed again, the same thread may finish it.
    w.claim(&writer, &text, HOUR).unwrap();
    assert!(w.item(&text).fenced.is_none());
    w.ok(World::agent(&writer), close(&text, None));
}

/// A late end of a turn that is not the thread's turn now ends nothing.
#[test]
fn a_late_turn_end_from_an_earlier_run_ends_nothing() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    place_for(&mut w, &launch);
    let writer = w.thread(Some(&launch), "The press kit");
    let want = Command::HubTurnWanted(TurnWanted { thread: writer.clone(), person_waiting: false, move_up_only_if_queued: false });
    w.hub(want.clone()).unwrap();
    let first = row(&w, &writer).turn.unwrap();
    w.hub(Command::HubTurnEnd(TurnEnd { thread: writer.clone(), turn: Some(first.clone()), how: HowEnded::Completed, reason: None })).unwrap();
    w.ok(w.member(), Command::ThreadSend(ThreadText { thread: writer.clone(), text: "Again".into(), mentions: Vec::new(), execution_target: None, draft: None }));
    w.hub(want).unwrap();
    let second = row(&w, &writer).turn.unwrap();
    assert_ne!(first, second);
    let late = w.hub(Command::HubTurnEnd(TurnEnd { thread: writer.clone(), turn: Some(first), how: HowEnded::Failed, reason: Some("late".into()) })).unwrap();
    assert!(matches!(late.output, Output::Skipped { .. }));
    assert_eq!(row(&w, &writer).turn, Some(second));
}

/// A run whose claim was taken over never parks, hands on or says stuck the
/// new holder's work, whether it names its old claim or not; an epoch that
/// is not the claim's is refused even from the holder. The holder, naming
/// its claim, parks it.
#[test]
fn a_late_park_hold_or_stuck_from_an_earlier_run_never_moves_the_new_holders_work() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let kit = w.outcome(&launch, "Press kit");
    let first = w.thread(Some(&launch), "First writer");
    let second = w.thread(Some(&launch), "Second writer");
    let mut text = item_under(&kit, "Write the release text");
    text.holder = Some(Holder::Agent { role: None });
    let (text, _) = w.file(w.member(), text);
    w.claim(&first, &text, HOUR).unwrap();
    let old = w.item(&text).claim.unwrap().epoch;
    w.pass(2 * HOUR);
    w.claim(&second, &text, HOUR).unwrap();
    let new = w.item(&text).claim.unwrap();
    assert_eq!(new.thread, second);

    let park = |epoch: Option<u64>| Command::ItemPark(ItemPark { item: text.clone(), until: None, event: Some("photos.arrived".into()), epoch });
    let hold = |epoch: Option<u64>| Command::ItemHold(ItemHold { retention_sources: Default::default(), clear_target: false, target: None, item: text.clone(), holder: Holder::None, note: None, epoch, auto_dispatch: None, handoff: None, handoff_post: None });
    let stuck = |epoch: Option<u64>| Command::ItemStuck(ItemStuck { retention_sources: Default::default(), item: text.clone(), reason: "No photographer".into(), epoch });
    for epoch in [None, Some(old)] {
        for command in [park(epoch), hold(epoch), stuck(epoch)] {
            let refused = w.refused(World::agent(&first), command);
            assert!(refused.to_string().contains("stale run"), "{refused}");
            let item = w.item(&text);
            assert_eq!(item.state, ItemState::Open);
            assert_eq!(item.claim.as_ref().map(|c| &c.thread), Some(&second), "the new holder keeps it");
            assert!(item.stuck.is_none());
        }
    }
    for command in [park(Some(old)), hold(Some(old)), stuck(Some(old))] {
        let refused = w.refused(World::agent(&second), command);
        assert!(refused.to_string().contains("stale run"), "{refused}");
    }
    w.ok(World::agent(&second), stuck(Some(new.epoch)));
    assert!(w.item(&text).stuck.is_some());
    w.ok(World::agent(&second), park(Some(new.epoch)));
    assert_eq!(w.item(&text).state, ItemState::Later);
}
