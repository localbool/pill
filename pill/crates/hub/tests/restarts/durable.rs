//! What a hub that stops or restarts keeps: a drain tells the node the hub is
//! restarting and writes everything it took in; a steer and a stop accepted
//! while the turn's node is away outlive a restart and reach the node when it
//! is back, once, and are gone once it answers them. And the node line's
//! version: the highest both speak, a node from before ranges welcomed as it
//! was, a range the hub's does not meet refused naming both.

use crate::common;

use std::time::Duration;

use common::*;
use futures_util::{SinkExt, StreamExt};
use pill_proto::wire::{CreateThread, HubFrame, StartTurn, WIRE_MIN_VERSION, WIRE_VERSION};
use pill_proto::ThreadId;
use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::Message;

const QUICK: Duration = Duration::from_secs(10);

fn create_of(frame: &HubFrame) -> Option<CreateThread> {
    match frame {
        HubFrame::CreateThread(create) => Some(create.clone()),
        _ => None,
    }
}

fn turn_of(frame: &HubFrame) -> Option<StartTurn> {
    match frame {
        HubFrame::StartTurn(turn) => Some(turn.clone()),
        _ => None,
    }
}

/// A steer's id and words, or a stop's id.
fn order_of(frame: &HubFrame) -> Option<(String, Option<String>)> {
    match frame {
        HubFrame::Steer(steer) => Some((steer.id.clone(), Some(steer.message.text.clone()))),
        HubFrame::Interrupt(stop) => Some((stop.id.clone(), None)),
        _ => None,
    }
}

async fn back(hub: &HubProcess, id: &str, key: &str, live: &ThreadId) -> StandIn {
    match StandIn::hello_with(&hub.address(), id, key, Some(std::slice::from_ref(live))).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_steer_and_a_stop_for_an_away_node_outlive_a_restart_and_a_drain_loses_nothing() {
    let scratch = Scratch::new("durable");
    let mut hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (id, key) = hub.pair("the machine");
    let thread = client.created("thread.create", json!({ "title": "Plan the launch", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Book the venue" }));
    let (mut node, _) = StandIn::welcomed(&hub.address(), &id, &key).await;
    let create = node.until("the thread's making", create_of).await;
    node.applied(&create.id).await;
    let turn = node.until("a turn", turn_of).await;
    node.applied(&turn.id).await;
    node.send(&pill_proto::wire::NodeFrame::Entry(mark_piece(&tid, 1, started()))).await;
    node.send(&pill_proto::wire::NodeFrame::Entry(text_piece(&tid, 2, 1, false, "Looking at venues.\n"))).await;

    // A drain for a stop: the node is told the hub is stopping (never that
    // it restarts), and what it sent just before is written.
    drop(client);
    hub.stop();
    let said = loop {
        match node.next(QUICK).await {
            Ok(_) => continue,
            Err(why) => break why,
        }
    };
    assert!(said.contains("the hub is stopping"), "the node was told: {said}");
    assert!(hub.log_tail().contains("pill-hub: drained"), "{}", hub.log_tail());
    hub.start_again();
    let mut client = hub.client();
    assert!(joined(&client.list(&thread)).iter().any(|text| text.contains("Looking at venues.")), "a piece taken in before the drain was lost");

    // Its node away: a steer and a stop are accepted and kept.
    client.done("thread.steer", json!({ "thread": thread, "text": "Use March" }));
    client.done("thread.interrupt", json!({ "thread": thread }));

    // The hub restarts with them kept, and the node comes back with its turn
    // live: they reach it, in order.
    drop(client);
    hub.stop();
    hub.start_again();
    let mut node = back(&hub, &id, &key, &tid).await;
    let (steer, words) = node.until("the kept steer", order_of).await;
    assert!(steer.starts_with("steer:"), "{steer}");
    assert_eq!(words.as_deref(), Some("Use March"));
    let (stop, none) = node.until("the kept stop", order_of).await;
    assert!(stop.starts_with("interrupt:") && none.is_none(), "{stop}");
    // Answered: they are done with, on disk too.
    node.applied(&steer).await;
    node.applied(&stop).await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    node.close().await;

    // Restarted again: nothing is sent a second time.
    hub.stop();
    hub.start_again();
    let mut node = back(&hub, &id, &key, &tid).await;
    let deadline = tokio::time::Instant::now() + Duration::from_millis(1_500);
    while let Ok(frame) = node.next(deadline.saturating_duration_since(tokio::time::Instant::now())).await {
        assert!(order_of(&frame).is_none(), "sent again after it was answered: {frame:?}");
    }
}

/// Says a hello as raw JSON and gives the welcome, or the close's reason.
async fn hello(address: &str, said: Value) -> Result<Value, String> {
    let (mut socket, _) = tokio_tungstenite::connect_async(address).await.expect("the hub's port");
    socket.send(Message::Text(said.to_string())).await.expect("the hello is sent");
    loop {
        match tokio::time::timeout(QUICK, socket.next()).await.expect("an answer to the hello") {
            Some(Ok(Message::Text(text))) => return Ok(serde_json::from_str(&text).unwrap()),
            Some(Ok(Message::Close(frame))) => return Err(frame.map(|frame| frame.reason.to_string()).unwrap_or_default()),
            Some(Ok(_)) => continue,
            other => return Err(format!("the line broke: {other:?}")),
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_node_and_the_hub_agree_on_the_highest_version_both_speak() {
    let scratch = Scratch::new("wire-version");
    let hub = HubProcess::start(&scratch.dir, &[]);
    let (id, key) = hub.pair("the machine");
    let base = json!({ "frame": "hello", "node": id, "key": key, "engine": "stand-in", "version": "0" });
    let with = |more: Value| {
        let mut said = base.clone();
        for (name, value) in more.as_object().unwrap() {
            said[name] = value.clone();
        }
        said
    };

    // From before ranges: its one version, no features.
    let welcome = hello(&hub.address(), with(json!({ "wire": WIRE_VERSION }))).await.unwrap();
    assert_eq!((welcome["frame"].as_str(), welcome["wire"].as_u64()), (Some("welcome"), Some(WIRE_VERSION as u64)), "{welcome}");
    assert!(welcome.get("features").is_none(), "{welcome}");

    // A newer node that still speaks this hub's: the highest both speak, and
    // the features both have.
    let newer = with(json!({ "wire": WIRE_VERSION + 2, "min_version": WIRE_MIN_VERSION, "max_version": WIRE_VERSION + 2,
        "features": ["sends_bodies", "a_later_feature"] }));
    let welcome = hello(&hub.address(), newer).await.unwrap();
    assert_eq!(welcome["wire"].as_u64(), Some(WIRE_VERSION as u64), "{welcome}");
    assert_eq!(welcome["features"], json!(["sends_bodies"]));

    // Too new, and too old: refused, naming both ranges.
    let too_new = with(json!({ "wire": WIRE_VERSION + 4, "min_version": WIRE_VERSION + 1, "max_version": WIRE_VERSION + 4 }));
    let why = hello(&hub.address(), too_new).await.unwrap_err();
    assert!(why.contains("too new") && why.contains(&format!("{}-{}", WIRE_VERSION + 1, WIRE_VERSION + 4)), "{why}");
    let why = hello(&hub.address(), with(json!({ "wire": 0 }))).await.unwrap_err();
    assert!(why.contains("too old"), "{why}");
}

/// A hub with one paired node whose thread has a turn running on it.
async fn running(scratch: &Scratch, env: &[(&str, &str)]) -> (HubProcess, Client, String, ThreadId, String, String, StandIn) {
    let hub = HubProcess::start(&scratch.dir, env);
    let mut client = hub.client();
    client.harness("a-harness");
    let (id, key) = hub.pair("the machine");
    let thread = client.created("thread.create", json!({ "title": "Plan the launch", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Book the venue" }));
    let (mut node, _) = StandIn::welcomed(&hub.address(), &id, &key).await;
    let create = node.until("the thread's making", create_of).await;
    node.applied(&create.id).await;
    let turn = node.until("a turn", turn_of).await;
    node.applied(&turn.id).await;
    node.send(&pill_proto::wire::NodeFrame::Entry(mark_piece(&tid, 1, started()))).await;
    (hub, client, thread, tid, id, key, node)
}

/// A steer that went out to the node, which the hub restarted before the
/// node answered, is not folded into the thread's next message when the
/// node comes back without the turn: the node may have carried it out. It
/// may be sent again only under its own frame id (B67), which the node
/// does once: it answers what the steer came to, and says nothing twice.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_steer_sent_before_a_restart_is_never_said_twice() {
    let scratch = Scratch::new("durable-ghost");
    let (mut hub, mut client, thread, tid, id, key, mut node) = running(&scratch, &[]).await;
    client.done("thread.steer", json!({ "thread": thread, "text": "Use March" }));
    let (steer, words) = node.until("the steer", order_of).await;
    assert!(steer.starts_with("steer:") && words.as_deref() == Some("Use March"), "{steer}");

    // The node carries it out, but the hub restarts before it hears so.
    drop(client);
    hub.stop();
    drop(node);
    hub.start_again();

    // The node comes back with the turn over: the hub cuts the turn and
    // carries on, and the steer is in neither the carry-on nor a frame.
    let mut node = match StandIn::hello_with(&hub.address(), &id, &key, Some(&[])).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    };
    // (The hub's own stop of the turn it cut, `interrupt:...:away:...`, may
    // come first: it is not the steer.) The steer may come again, under
    // the same frame id, and is answered as done: the node did it.
    let mut resent = Vec::new();
    let again = loop {
        let frame = node.next(Duration::from_secs(30)).await.expect("the carry-on turn");
        match frame {
            HubFrame::Steer(again) => {
                assert_eq!(again.id, steer, "only ever under its own frame id");
                resent.push(again.id.clone());
                node.applied(&again.id).await;
            }
            other => {
                if let Some(turn) = turn_of(&other) {
                    break turn;
                }
            }
        }
    };
    assert!(resent.len() <= 1, "{resent:?}");
    assert!(!again.message.text.contains("Use March"), "the steer was folded in again: {}", again.message.text);
    drop(node);
    let mut client = hub.client();
    let said: usize = joined(&client.list(&thread)).iter().map(|text| text.matches("Use March").count()).sum();
    assert!(said <= 1, "the steer is said {said} times in the thread");
    let _ = tid;
}

/// B47 follow-up 2 (#5178 P2-1): a stop accepted while the turn's node is
/// away outlives a hub restart as the turn's stop too. The node comes back
/// without the turn: it ends stopped, never cut and carried on.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_stop_kept_across_a_restart_still_ends_a_turn_its_node_comes_back_without() {
    let scratch = Scratch::new("durable-stop-away");
    let (mut hub, mut client, thread, tid, id, key, mut node) = running(&scratch, &[]).await;
    node.until("the start, acknowledged", |frame| acked(frame, &tid, 1)).await;
    node.close().await;
    wait("the node, away", QUICK, || (client.get("nodes", json!({}))["nodes"][0]["connected"] == false).then_some(()));
    client.done("thread.interrupt", json!({ "thread": thread }));

    // The hub restarts with the stop kept; the node comes back with nothing
    // live.
    drop(client);
    hub.stop();
    hub.start_again();
    let mut node = match StandIn::hello_with(&hub.address(), &id, &key, Some(&[])).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    };
    let mut client = hub.client();
    let row = wait("the turn's end", QUICK, || {
        let (row, _) = client.thread(&thread);
        (row["state"] != "running").then_some(row)
    });
    assert_eq!(row["last_turn"]["how"], "interrupted", "{row}");
    assert!(row["last_turn"].to_string().contains("stopped while its node was away"), "{row}");
    let deadline = tokio::time::Instant::now() + Duration::from_millis(2_000);
    while let Ok(Ok(frame)) = tokio::time::timeout_at(deadline, node.next(Duration::from_millis(2_000))).await {
        assert!(turn_of(&frame).is_none(), "carried on: {frame:?}");
    }
}

/// A node so slow its queue overflows is cut, and a stop that was sent
/// into the lost connection, or kept while it was away, reaches it when it
/// dials again: without the hub restarting. What filled the line was for
/// another thread, whose turn the node no longer has: that is not sent
/// again.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_stop_lost_with_an_overflowed_connection_reaches_the_node_when_it_dials_again() {
    let scratch = Scratch::new("durable-overflow");
    let (hub, mut client, thread, tid, id, key, mut node) = running(&scratch, &[("PILL_HUB_NODE_QUEUE", "8")]).await;
    // A second thread with a turn on the same node.
    let other = client.created("thread.create", json!({ "title": "Write the brief", "harness": "a-harness" }));
    let other_id = thread_id(&other);
    client.done("thread.send", json!({ "thread": other, "text": "Draft it" }));
    let create = node.until("the second thread's making", create_of).await;
    node.applied(&create.id).await;
    let turn = node.until("the second turn", turn_of).await;
    node.applied(&turn.id).await;
    node.send(&pill_proto::wire::NodeFrame::Entry(mark_piece(&other_id, 1, started()))).await;
    tokio::time::sleep(Duration::from_millis(300)).await;

    // The node stops reading. Large steers into the second turn fill the
    // line's buffers and then its queue, and the connection is cut; the stop
    // for the first turn goes after them.
    let big = "x".repeat(256 * 1024);
    for n in 0..60 {
        client.done("thread.steer", json!({ "thread": other, "text": format!("steer {n} {big}") }));
    }
    client.done("thread.interrupt", json!({ "thread": thread }));
    wait("the slow node to be cut", Duration::from_secs(30), || hub.log_tail().contains("is cut:").then_some(()));
    // Whatever reached the old connection before the cut is read and let go.
    while node.next(Duration::from_millis(500)).await.is_ok() {}
    drop(node);

    // It dials again with only the first turn live: the stop arrives.
    let mut node = back(&hub, &id, &key, &tid).await;
    let wanted = format!("interrupt:{tid}:");
    let stop = node
        .until("the stop", |frame| match frame {
            HubFrame::Interrupt(stop) if stop.id.starts_with(&wanted) && !stop.id.contains(":away:") => Some(stop.id.clone()),
            HubFrame::Steer(steer) => {
                assert_ne!(steer.thread, other_id, "a steer for the turn the node no longer has was sent again");
                None
            }
            _ => None,
        })
        .await;
    assert!(stop.starts_with(&wanted), "{stop}");
    assert_eq!(hub.log_tail().matches("is cut:").count(), 1, "the node was cut again: {}", hub.log_tail());
}

/// A drain that runs out of time stops anyway, within its budget: a node
/// that never closes its line does not hold the hub. And a second stop
/// while it drains ends the hub at once.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_drain_keeps_to_its_budget_and_a_second_stop_ends_it() {
    let scratch = Scratch::new("drain-budget");
    let mut hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_DRAIN_MS", "300")]);
    let (id, key) = hub.pair("the machine");
    // A node that never reads, so never answers the hub's close.
    let (_silent, _) = StandIn::welcomed(&hub.address(), &id, &key).await;
    // The welcome goes out a moment before the hub counts the connection as
    // one a drain waits for.
    tokio::time::sleep(Duration::from_millis(500)).await;
    let took = hub.stop_timed(&[libc::SIGTERM], Duration::ZERO, Duration::from_secs(20)).expect("the hub stops");
    assert!(took < Duration::from_millis(300 + 1_500), "a drain of 300 ms took {took:?}");
    assert!(hub.log_tail().contains("not everything was written within 300 ms"), "{}", hub.log_tail());

    let scratch = Scratch::new("drain-twice");
    let mut hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_DRAIN_MS", "10000")]);
    let (id, key) = hub.pair("the machine");
    let (_silent, _) = StandIn::welcomed(&hub.address(), &id, &key).await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    let took = hub.stop_timed(&[libc::SIGTERM, libc::SIGTERM], Duration::from_millis(100), Duration::from_secs(20)).expect("the hub stops");
    assert!(took < Duration::from_millis(1_500), "a second stop while draining took {took:?}");
    assert!(hub.log_tail().contains("stopped again while draining"), "{}", hub.log_tail());
}
