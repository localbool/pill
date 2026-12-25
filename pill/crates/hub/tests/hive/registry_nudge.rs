//! The work registry's hourly check-in through the hub, on a clock moved by
//! hand: a project thread registers itself from its first message and is
//! never told to register before its first turn (Wave L3); while
//! a turn runs it is steered a reminder when its registration is stale,
//! never twice in the hour and never a second one into a turn that has not
//! answered the first (B75), and registering again starts the hour over; a
//! thread between turns is never woken for it, and one that comes back
//! quiet is told neither before its turn nor in it until that turn has run
//! the hour (HM-1); archived and snoozed threads, and the member's
//! discussion that started it, hear nothing. A turn
//! is never sent the role, rules or index again for the note alone: the
//! turn after registering is sent no opening, the stale reminder goes on
//! its own, and the turn after it is sent nothing again.
//!
//! Run with `cargo test -p pill-hub --test hive registry_nudge::`.

use crate::common;

use std::sync::Arc;
use std::time::Duration;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::wire::{Applied, HubFrame, NodeFrame, StartTurn, Steer, ToolCallFrame, ToolResult, TurnOutcome};
use pill_proto::{IdGen, NodeId, ThreadId};
use serde_json::{json, Value};

const MINUTE: i64 = 60_000;

fn turn_of(frame: &HubFrame) -> Option<StartTurn> {
    match frame {
        HubFrame::StartTurn(turn) => Some(turn.clone()),
        _ => None,
    }
}

fn steer_of(thread: &ThreadId) -> impl Fn(&HubFrame) -> Option<Steer> + '_ {
    move |frame| match frame {
        HubFrame::Steer(steer) if &steer.thread == thread => Some(steer.clone()),
        _ => None,
    }
}

/// No steer, and no turn, for these threads in the time the hub ticks many
/// times over.
async fn nothing_for(node: &mut StandIn, threads: &[&ThreadId]) {
    loop {
        match node.next(Duration::from_millis(1_200)).await {
            Ok(HubFrame::Steer(steer)) if threads.contains(&&steer.thread) => panic!("{} was steered: {}", steer.thread, steer.message.text),
            Ok(HubFrame::StartTurn(turn)) if threads.contains(&&turn.thread) => panic!("{} was woken: {}", turn.thread, turn.message.text),
            Ok(_) => continue,
            Err(_) => return,
        }
    }
}

async fn call(node: &mut StandIn, n: &str, thread: &ThreadId, tool: &str, arguments: Value) -> ToolResult {
    node.send(&NodeFrame::ToolCall(ToolCallFrame { call: n.into(), thread: thread.clone(), tool: tool.into(), arguments, at: now_ms() })).await;
    node.until("the tool's result", |frame| match frame {
        HubFrame::ToolResult(result) if result.call == n => Some(result.clone()),
        _ => None,
    })
    .await
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_running_thread_is_steered_once_an_hour_and_a_quiet_one_never_told() {
    let scratch = Scratch::new("registry-nudge");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let start = 1_900_000_000_000;
    let clock = Arc::new(ManualClock::at(start));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    assert_eq!(config.registry_nudge_ms, 3_600_000, "an hour by default");
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let node_id: NodeId = IdGen::new().id(1);
    let key = "the-key-this-node-was-given";
    let mut client = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    client.done("node.pair", json!({ "id": node_id, "name": "the machine", "public_key": pill_hub::keys::digest(key) }));
    client.harness("a-harness");
    let (project, _) = client.project_with("Spring launch", json!({ "harness": "a-harness" }));

    // Threads that must never be woken: archived, snoozed.
    let archived = client.created("thread.create", json!({ "title": "Done", "project": project }));
    client.done("thread.register", json!({ "thread": archived, "title": "Done work", "short_desc": "Finished already." }));
    client.done("thread.archive", json!({ "thread": archived }));
    let snoozed = client.created("thread.create", json!({ "title": "Later", "project": project }));
    client.done("thread.register", json!({ "thread": snoozed, "title": "Later work", "short_desc": "Snoozed for a day." }));
    client.done("thread.snooze", json!({ "thread": snoozed, "until": start + 24 * 60 * MINUTE }));
    let (archived, snoozed) = (thread_id(&archived), thread_id(&snoozed));

    // A task thread: a discussion (the Hive role) is never reminded (HM-1).
    let roles = client.get("rows", json!({ "kind": "role" }));
    let workhorse = roles
        .as_array()
        .and_then(|rows| rows.iter().find(|row| row["row"]["scope"]["project"] == project.as_str() && row["row"]["project_role"] == "workhorse"))
        .and_then(|row| row["row"]["id"].as_str())
        .expect("the project's workhorse role")
        .to_owned();
    client.done("role.update", json!({ "role": workhorse, "harness": "a-harness" }));
    // The member's discussion starts it, in its first turn.
    let lead = client.created("thread.create", json!({ "title": "Lead", "project": project }));
    let lead_id = thread_id(&lead);
    client.done("thread.send", json!({ "thread": lead, "text": "Get the gateway work going" }));
    let (mut node, _) = StandIn::welcomed(&format!("ws://{}", hub.node_address()), node_id.as_str(), key).await;
    let led = node.until("the discussion's first turn", |frame| turn_of(frame).filter(|turn| turn.thread == lead_id)).await;
    node.applied(&led.id).await;
    node.send(&NodeFrame::Entry(mark_piece(&lead_id, 1, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, &lead_id, 1)).await;
    let made = call(&mut node, "c1", &lead_id, "thread_create", json!({ "project": project, "role": workhorse, "title": "Gateway" })).await;
    assert_eq!(made.error, None, "{made:?}");
    node.send(&NodeFrame::Entry(mark_piece(&lead_id, 2, ended(TurnOutcome::Completed)))).await;
    node.until("the end, acknowledged", |frame| acked(frame, &lead_id, 2)).await;
    client.at_rest(&lead, 0, Duration::from_secs(10));
    let thread = {
        let mut at = 0;
        loop {
            let found = at + made.content[at..].find("thr_").expect("the new thread named");
            let named: String = made.content[found..].chars().take(30).collect();
            if named != lead && ThreadId::parse(&named).is_ok() {
                break named;
            }
            at = found + 4;
        }
    };
    let id = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Restrict the gateway's pick" }));

    // Its first turn: registered already from the member's message, so no
    // note to register in what opens it; the message is the member's own.
    let turn = node.until("the first turn", turn_of).await;
    node.applied(&turn.id).await;
    assert_eq!(turn.message.text, "Restrict the gateway's pick");
    let opening = turn.opening.as_ref().expect("the first turn carries the whole opening");
    assert!(!opening.rules.is_empty(), "the first turn carries the rules: {opening:?}");
    assert_eq!(opening.registry, None, "a project thread is never told to register first");
    let auto: Vec<Value> = events_of(&client.events(), "thread.registered", id.as_str()).into_iter().cloned().collect();
    assert_eq!(auto.len(), 1, "registered from its first message: {auto:?}");
    assert_eq!((auto[0]["detail"]["title"].as_str(), auto[0]["detail"]["short_desc"].as_str()), (Some("Gateway"), Some("Restrict the gateway's pick")));
    node.send(&NodeFrame::Entry(mark_piece(&id, 1, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, &id, 1)).await;

    // It says more through its tool, optionally.
    let done = call(&mut node, "r1", &id, "thread_register", json!({ "title": "Gateway pick", "short_desc": "Restricting pick to eligible accounts.", "focus_paths": ["crates/gateway/src/pick.rs"] })).await;
    assert_eq!(done.error, None, "{done:?}");

    // That turn ends; the next, within the hour and registered now, is sent
    // no opening again: the note cleared, and the role, rules and index the
    // node has are not said twice (T4).
    node.send(&NodeFrame::Entry(mark_piece(&id, 2, ended(TurnOutcome::Completed)))).await;
    node.until("the end, acknowledged", |frame| acked(frame, &id, 2)).await;
    client.at_rest(&thread, 0, Duration::from_secs(10));
    clock.set(start + 10 * MINUTE);
    client.done("thread.send", json!({ "thread": thread, "text": "Now the tests" }));
    let turn2 = node.until("the second turn", turn_of).await;
    node.applied(&turn2.id).await;
    assert_eq!(turn2.message.text, "Now the tests");
    assert_eq!(turn2.opening, None, "a registered thread's opening is not sent again");
    node.send(&NodeFrame::Entry(mark_piece(&id, 3, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, &id, 3)).await;

    // At the hour: one steer into the running turn.
    clock.set(start + 60 * MINUTE);
    let steer = node.until("the hourly steer", steer_of(&id)).await;
    assert!(steer.message.text.contains("Hourly check-in") && steer.message.text.contains("Gateway pick"), "{}", steer.message.text);
    assert_eq!(steer.ephemeral, Some(true), "a reminder is only for the turn it is steered into");
    node.applied(&steer.id).await;
    // Not again five minutes on; nothing for the archived or snoozed.
    clock.set(start + 65 * MINUTE);
    nothing_for(&mut node, &[&id, &archived, &snoozed]).await;
    // Not again at two hours either: the turn has not answered the first,
    // and one unanswered check-in per turn is enough (B75).
    clock.set(start + 120 * MINUTE);
    nothing_for(&mut node, &[&id]).await;

    // Registering again starts the hour over.
    clock.set(start + 130 * MINUTE);
    let same = call(&mut node, "r2", &id, "thread_register", json!({ "title": "Gateway pick", "short_desc": "Restricting pick to eligible accounts.", "focus_paths": ["crates/gateway/src/pick.rs"], "reason": "hourly_refresh" })).await;
    assert_eq!(same.error, None, "{same:?}");
    clock.set(start + 185 * MINUTE);
    nothing_for(&mut node, &[&id]).await;
    clock.set(start + 190 * MINUTE);
    let third = node.until("the steer an hour after the confirmation", steer_of(&id)).await;
    assert_eq!(third.ephemeral, Some(true));
    // The node could not take it (B67): a reminder is only for its turn, so
    // it is dropped, never folded into a next turn nobody asked for.
    node.send(&NodeFrame::Applied(Applied { id: third.id.clone(), ok: false, error: Some("the turn has ended".into()), stopped: false, rotated: false })).await;

    // The turn ends; between turns it is never woken, however stale.
    node.send(&NodeFrame::Entry(mark_piece(&id, 4, ended(TurnOutcome::Completed)))).await;
    node.until("the end, acknowledged", |frame| acked(frame, &id, 4)).await;
    client.at_rest(&thread, 2, Duration::from_secs(10));
    clock.set(start + 280 * MINUTE);
    nothing_for(&mut node, &[&id, &archived, &snoozed]).await;

    // Its next turn, an hour and a half after its last turn ended, quiet and
    // holding nothing: the member coming back is not met with the reminder
    // (HM-1). The message is left as it was.
    client.done("thread.send", json!({ "thread": thread, "text": "And the failover" }));
    let next = node.until("the next turn", turn_of).await;
    node.applied(&next.id).await;
    assert_eq!(next.message.text, "And the failover", "the message is left as it was");
    assert_eq!(next.opening.as_ref().and_then(|o| o.registry.clone()), None, "a quiet thread is not told before its turn");
    let events = client.events();
    let nudged: Vec<&Value> = events_of(&events, "thread.registry_nudged", id.as_str());
    let by: Vec<&str> = nudged.iter().filter_map(|e| e["detail"]["delivery"].as_str()).collect();
    assert_eq!(by, ["steer", "steer"], "{nudged:?}");
    for quiet in [&archived, &snoozed] {
        assert!(events_of(&events, "thread.registry_nudged", quiet.as_str()).is_empty(), "{quiet}");
    }
    // The turn it came back for started quiet: twenty minutes in, well past
    // the 30 s grace, it is not steered either.
    node.send(&NodeFrame::Entry(mark_piece(&id, 5, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, &id, 5)).await;
    clock.set(start + 300 * MINUTE);
    nothing_for(&mut node, &[&id]).await;
    let events = client.events();
    let by: Vec<&str> = events_of(&events, "thread.registry_nudged", id.as_str()).iter().filter_map(|e| e["detail"]["delivery"].as_str()).collect();
    assert_eq!(by, ["steer", "steer"], "not steered twenty minutes in");
    // Once that turn has itself run the hour: one steer into it.
    clock.set(start + 340 * MINUTE);
    let fourth = node.until("the steer into the turn an hour in", steer_of(&id)).await;
    assert!(fourth.message.text.contains("Hourly check-in") && fourth.message.text.contains("Gateway pick"), "{}", fourth.message.text);
    node.applied(&fourth.id).await;

    // That turn ends; the next, within the hour of that steer, is sent
    // nothing: the reminder said, and nothing else changed (T4).
    node.send(&NodeFrame::Entry(mark_piece(&id, 6, ended(TurnOutcome::Completed)))).await;
    node.until("the end, acknowledged", |frame| acked(frame, &id, 6)).await;
    client.at_rest(&thread, 4, Duration::from_secs(10));
    clock.set(start + 345 * MINUTE);
    client.done("thread.send", json!({ "thread": thread, "text": "And the docs" }));
    let turn4 = node.until("the turn after the reminder", turn_of).await;
    node.applied(&turn4.id).await;
    assert_eq!(turn4.message.text, "And the docs");
    assert_eq!(turn4.opening, None, "no opening again within the hour");
    let events = client.events();
    let by: Vec<&str> = events_of(&events, "thread.registry_nudged", id.as_str()).iter().filter_map(|e| e["detail"]["delivery"].as_str()).collect();
    assert_eq!(by, ["steer", "steer", "steer"], "stamped once more");
    nothing_for(&mut node, &[&archived, &snoozed, &lead_id]).await;
    assert!(events_of(&events, "thread.registry_nudged", lead_id.as_str()).is_empty(), "a discussion is never reminded (HM-1)");

    // A thread that never calls the tool is registered from its first
    // message and told nothing; nor on its next turn.
    let quiet = client.created("thread.create", json!({ "title": "Docs", "project": project }));
    let quiet_id = thread_id(&quiet);
    client.done("thread.send", json!({ "thread": quiet, "text": "Write the docs" }));
    let first = node.until("the unregistered thread's first turn", |frame| turn_of(frame).filter(|turn| turn.thread == quiet_id)).await;
    node.applied(&first.id).await;
    assert!(first.opening.is_some(), "its first turn is opened");
    assert_eq!(first.opening.as_ref().and_then(|o| o.registry.clone()), None, "never told to register first");
    assert_eq!(events_of(&client.events(), "thread.registered", quiet_id.as_str()).len(), 1, "registered from its first message");
    node.send(&NodeFrame::Entry(mark_piece(&quiet_id, 1, started()))).await;
    node.send(&NodeFrame::Entry(mark_piece(&quiet_id, 2, ended(TurnOutcome::Completed)))).await;
    node.until("the end, acknowledged", |frame| acked(frame, &quiet_id, 2)).await;
    client.at_rest(&quiet, 0, Duration::from_secs(10));
    client.done("thread.send", json!({ "thread": quiet, "text": "And the examples" }));
    let second = node.until("the unregistered thread's second turn", |frame| turn_of(frame).filter(|turn| turn.thread == quiet_id)).await;
    node.applied(&second.id).await;
    assert_eq!(second.opening, None, "nothing about the registry on its next turn");
    node.send(&NodeFrame::Entry(mark_piece(&quiet_id, 3, started()))).await;
    node.send(&NodeFrame::Entry(mark_piece(&quiet_id, 4, ended(TurnOutcome::Completed)))).await;
    node.until("the end, acknowledged", |frame| acked(frame, &quiet_id, 4)).await;
    client.at_rest(&quiet, 2, Duration::from_secs(10));

    // A Home thread, opened outside every project: no note. Moved into the
    // project, its first turn there is opened again whole (the project's
    // rules), with no note to register: it registered from its first
    // message at Home, and its registration moved with it. Its next turn is
    // sent nothing.
    let moved = client.created("thread.create", json!({ "title": "Notes", "harness": "a-harness" }));
    let moved_id = thread_id(&moved);
    client.done("thread.send", json!({ "thread": moved, "text": "Jot this down" }));
    let at_home = node.until("the Home thread's first turn", |frame| turn_of(frame).filter(|turn| turn.thread == moved_id)).await;
    node.applied(&at_home.id).await;
    let home_opening = at_home.opening.clone().expect("a Home thread's first turn is opened");
    assert_eq!(home_opening.registry, None, "Home is never told to register");
    node.send(&NodeFrame::Entry(mark_piece(&moved_id, 1, started()))).await;
    node.send(&NodeFrame::Entry(mark_piece(&moved_id, 2, ended(TurnOutcome::Completed)))).await;
    node.until("the end, acknowledged", |frame| acked(frame, &moved_id, 2)).await;
    client.at_rest(&moved, 0, Duration::from_secs(10));
    client.done("thread.move", json!({ "thread": moved, "project": project }));
    client.done("thread.send", json!({ "thread": moved, "text": "Now for the project" }));
    let in_project = node.until("the moved thread's first project turn", |frame| turn_of(frame).filter(|turn| turn.thread == moved_id)).await;
    node.applied(&in_project.id).await;
    let opening = in_project.opening.as_ref().expect("a moved thread is opened again whole");
    assert!(!opening.rules.is_empty() && opening.rules != home_opening.rules, "the project's rules: {opening:?}");
    assert_eq!(opening.registry, None, "a moved thread is never told to register first");
    assert_eq!(events_of(&client.events(), "thread.registered", moved_id.as_str()).len(), 1, "registered at Home, once");
    node.send(&NodeFrame::Entry(mark_piece(&moved_id, 3, started()))).await;
    node.send(&NodeFrame::Entry(mark_piece(&moved_id, 4, ended(TurnOutcome::Completed)))).await;
    node.until("the end, acknowledged", |frame| acked(frame, &moved_id, 4)).await;
    client.at_rest(&moved, 2, Duration::from_secs(10));
    client.done("thread.send", json!({ "thread": moved, "text": "And one more" }));
    let after_move = node.until("the moved thread's next turn", |frame| turn_of(frame).filter(|turn| turn.thread == moved_id)).await;
    node.applied(&after_move.id).await;
    assert_eq!(after_move.opening, None, "nothing again on its own");
    hub.stop().await;
}
