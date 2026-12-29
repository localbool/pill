//! A turn that stops at a usage or rate limit is held and run again, with
//! a stand-in node: it keeps running in the record (and its room) while it
//! waits, waits as long as `Retry-After` says or else the hub's interval,
//! is tried as often as it takes, and ends well once capacity is back. A
//! stop while it waits ends it there. Nobody is told along the way.
//!
//! Run with `cargo test -p pill-hub --test resumes retry::`.

use crate::common;

use std::time::{Duration, Instant};

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::wire::{Applied, HubFrame, NodeFrame, StartTurn, TurnEnd, TurnMark, TurnOutcome};
use pill_proto::{Actor, Command, Envelope, Millis, ThreadId};
use serde_json::json;

fn failed(error: &str) -> TurnMark {
    TurnMark::Ended { outcome: TurnOutcome::Failed, error: Some(error.into()), how: Some(TurnEnd::Failed), grant: None, prompt_persisted: false, turn_id: None }
}

async fn a_turn(node: &mut StandIn, within: Duration) -> StartTurn {
    tokio::time::timeout(
        within,
        node.until("a turn", |frame| match frame {
            HubFrame::StartTurn(turn) => Some(turn.clone()),
            _ => None,
        }),
    )
    .await
    .expect("a turn in time")
}

/// Runs one turn on the stand-in to its end: started at `seq`, ended at
/// `seq + 1` with `end`.
async fn run(node: &mut StandIn, thread: &ThreadId, turn: &StartTurn, seq: u64, end: TurnMark) {
    node.applied(&turn.id).await;
    node.send(&NodeFrame::Entry(mark_piece(thread, seq, started()))).await;
    node.send(&NodeFrame::Entry(mark_piece(thread, seq + 1, end))).await;
    node.until("the end, acknowledged", |frame| acked(frame, thread, seq + 1)).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_turn_at_a_limit_is_held_and_tried_again_until_it_gets_through() {
    let scratch = Scratch::new("retry");
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_RETRY_MS", "400")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let thread = client.created("thread.create", json!({ "title": "Count the files", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));

    // The first try stops at a limit that says to wait a second.
    let first = a_turn(&mut node, QUICK).await;
    assert_eq!(first.message.text, "Count the files");
    let at = Instant::now();
    run(&mut node, &tid, &first, 1, failed("429 Too Many Requests: rate limit reached. Retry-After: 1")).await;
    // Held: still running in the record, nothing failed.
    let (row, _) = client.thread(&thread);
    assert_eq!(row["state"], "running", "{row}");
    assert!(row.get("last_turn").is_none_or(|last| last.is_null()), "{row}");

    // Run again after the second it named, with its own message: its
    // harness never read it.
    let second = a_turn(&mut node, QUICK).await;
    assert!(at.elapsed() >= Duration::from_millis(900), "{:?}", at.elapsed());
    assert_eq!(second.message.text, "Count the files");
    assert_ne!(second.message.id, first.message.id);
    // A limit that names no wait: the hub's own interval.
    run(&mut node, &tid, &second, 3, failed("usage limit exceeded for this account")).await;
    assert_eq!(client.thread(&thread).0["state"], "running");
    let third = a_turn(&mut node, QUICK).await;

    // Capacity is back: it gets through, and the turn ends well.
    run(&mut node, &tid, &third, 5, ended(TurnOutcome::Completed)).await;
    let row = wait("the turn's end in the record", QUICK, || {
        let (row, _) = client.thread(&thread);
        (row["state"] != "running").then_some(row)
    });
    assert_eq!(row["last_turn"]["how"], "completed", "{row}");
    // One turn in the record, never failed, and nobody was told of it.
    let events = client.events();
    let ended = events_of(&events, "thread.turn_ended", &thread);
    assert_eq!(ended.len(), 1, "{ended:?}");
    assert!(ended.iter().all(|e| e["detail"]["how"] != "failed"), "{ended:?}");
    assert!(
        events.iter().all(|e| e["kind"] != "notice.posted" || !e.to_string().contains(thread.as_str())),
        "a notice was posted about the thread"
    );

    // An error that trying again does not change fails the turn at once.
    client.done("thread.send", json!({ "thread": thread, "text": "And the folders" }));
    let fourth = a_turn(&mut node, QUICK).await;
    run(&mut node, &tid, &fourth, 7, failed("the prompt is too long for the model's context window")).await;
    let row = wait("the failed turn's end", QUICK, || {
        let (row, _) = client.thread(&thread);
        (row["state"] != "running").then_some(row)
    });
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_held_turn_that_is_stopped_ends_where_it_waits() {
    let scratch = Scratch::new("retry-stop");
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_RETRY_MS", "60000")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let thread = client.created("thread.create", json!({ "title": "Count the files", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = a_turn(&mut node, QUICK).await;
    run(&mut node, &tid, &first, 1, failed("529 overloaded")).await;
    // The hub has the end in hand before it is stopped.
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(client.thread(&thread).0["state"], "running");

    client.done("thread.interrupt", json!({ "thread": thread }));
    let row = wait("the held turn's end", QUICK, || {
        let (row, _) = client.thread(&thread);
        (row["state"] != "running").then_some(row)
    });
    assert_eq!(row["last_turn"]["how"], "interrupted", "{row}");
    // It is not tried again.
    assert!(tokio::time::timeout(
        Duration::from_millis(1_500),
        node.until("no turn", |frame| match frame {
            HubFrame::StartTurn(turn) => Some(turn.clone()),
            _ => None,
        })
    )
    .await
    .is_err());
}

/// B71: a member's message for a turn held after a limit is never sent to
/// its node, where no turn runs and the thread's token may be gone (a turn
/// it began would fail for want of one). It is kept, and goes with the
/// message the turn is run again with, which brings a token.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_steer_while_a_turn_is_held_goes_with_its_run_again_never_to_the_node() {
    let scratch = Scratch::new("retry-steer");
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_RETRY_MS", "2500"), ("PILL_HUB_RETRY_LEAST_MS", "2500")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let thread = client.created("thread.create", json!({ "title": "Count the files", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = a_turn(&mut node, QUICK).await;
    run(&mut node, &tid, &first, 1, failed("429 Too Many Requests")).await;
    // The hub has the end in hand: the turn is held, still running.
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(client.thread(&thread).0["state"], "running");

    // The member's message while it waits reaches no node.
    client.done("thread.steer", json!({ "thread": thread, "text": "Use March" }));
    let (sent, retried) = tokio::time::timeout(QUICK, async {
        let mut sent = Vec::new();
        let turn = node
            .until("the turn run again", |frame| match frame {
                HubFrame::Steer(steer) if steer.thread == tid => {
                    sent.push(steer.message.text.clone());
                    None
                }
                HubFrame::StartTurn(turn) => Some(turn.clone()),
                _ => None,
            })
            .await;
        (sent, turn)
    })
    .await
    .expect("the turn is run again in time");
    assert!(sent.is_empty(), "a steer reached the node while its turn was held: {sent:?}");
    // It goes with the message the turn is run again with, and its token.
    // Its harness wrote nothing: the turn runs again with its own message.
    assert!(retried.message.text.starts_with("Count the files"), "{}", retried.message.text);
    assert_ne!(retried.message.id, first.message.id);
    assert!(retried.message.text.contains("Use March"), "the member's message is not lost: {}", retried.message.text);
    assert!(!retried.token.is_empty(), "the turn run again brings a token");
    run(&mut node, &tid, &retried, 3, ended(TurnOutcome::Completed)).await;
    let row = wait("the turn's end in the record", QUICK, || {
        let (row, _) = client.thread(&thread);
        (row["state"] != "running").then_some(row)
    });
    assert_eq!(row["last_turn"]["how"], "completed", "{row}");
}

/// B71 Review 1, P2-1: a member's message the hub sent into the turn
/// before it stopped at a limit, which the node then hands back (no turn
/// runs there, and no token to begin one), is not lost: it goes with the
/// message the turn is run again with.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_steer_handed_back_while_a_turn_is_held_goes_with_its_run_again() {
    let scratch = Scratch::new("retry-steer-back");
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_RETRY_MS", "2500"), ("PILL_HUB_RETRY_LEAST_MS", "2500")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let thread = client.created("thread.create", json!({ "title": "Count the files", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = a_turn(&mut node, QUICK).await;
    node.applied(&first.id).await;
    node.send(&NodeFrame::Entry(mark_piece(&tid, 1, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, &tid, 1)).await;

    // The member's message goes to the running turn.
    client.done("thread.steer", json!({ "thread": thread, "text": "Use March" }));
    let steer = tokio::time::timeout(
        QUICK,
        node.until("the steer", |frame| match frame {
            HubFrame::Steer(steer) if steer.thread == tid => Some(steer.clone()),
            _ => None,
        }),
    )
    .await
    .expect("the steer reaches the node");
    assert_eq!(steer.message.text, "Use March");

    // The turn stops at a limit, and the node hands the steer back.
    node.send(&NodeFrame::Entry(mark_piece(&tid, 2, failed("429 Too Many Requests")))).await;
    node.until("the end, acknowledged", |frame| acked(frame, &tid, 2)).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(client.thread(&thread).0["state"], "running", "held");
    let why = "no turn is running and the thread has no token to begin one: the hub carries it into the thread's next turn";
    node.send(&NodeFrame::Applied(Applied { id: steer.id.clone(), ok: false, error: Some(why.into()), stopped: false, rotated: false })).await;

    // It goes with the turn run again, which brings a token.
    let retried = a_turn(&mut node, QUICK).await;
    // Its harness wrote nothing: the turn runs again with its own message.
    assert!(retried.message.text.starts_with("Count the files"), "{}", retried.message.text);
    assert_ne!(retried.message.id, first.message.id);
    assert!(retried.message.text.contains("Use March"), "the member's message is not lost: {}", retried.message.text);
    assert!(!retried.token.is_empty());
    run(&mut node, &tid, &retried, 3, ended(TurnOutcome::Completed)).await;
    let row = wait("the turn's end in the record", QUICK, || {
        let (row, _) = client.thread(&thread);
        (row["state"] != "running").then_some(row)
    });
    assert_eq!(row["last_turn"]["how"], "completed", "{row}");
    // Nothing is left over to run once more.
    assert!(
        tokio::time::timeout(
            Duration::from_millis(1_500),
            node.until("no turn", |frame| match frame {
                HubFrame::StartTurn(turn) => Some(turn.clone()),
                _ => None,
            })
        )
        .await
        .is_err(),
        "the message was run twice"
    );
}

/// Once a held turn has been run again it is on its node like any other:
/// a stop then goes to the node, and the turn ends as the node says.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_turn_run_again_after_a_limit_is_stopped_on_its_node() {
    let scratch = Scratch::new("retry-stop-live");
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_RETRY_MS", "400"), ("PILL_HUB_RETRY_LEAST_MS", "100")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let thread = client.created("thread.create", json!({ "title": "Count the files", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = a_turn(&mut node, QUICK).await;
    run(&mut node, &tid, &first, 1, failed("429 Too Many Requests")).await;

    // Run again, and begun on the node.
    let second = a_turn(&mut node, QUICK).await;
    assert_eq!(second.message.text, "Count the files", "run again with its own message");
    node.applied(&second.id).await;
    node.send(&NodeFrame::Entry(mark_piece(&tid, 3, started()))).await;
    tokio::time::sleep(Duration::from_millis(300)).await;

    // The stop reaches the node.
    client.done("thread.interrupt", json!({ "thread": thread }));
    let order = tokio::time::timeout(
        QUICK,
        node.until("the stop", |frame| match frame {
            HubFrame::Interrupt(order) => Some(order.clone()),
            _ => None,
        }),
    )
    .await
    .expect("the stop reaches the node");
    assert_eq!(order.thread, tid);
    node.send(&NodeFrame::Entry(mark_piece(
        &tid,
        4,
        TurnMark::Ended { outcome: TurnOutcome::Interrupted, error: None, how: Some(TurnEnd::Stopped), grant: None, prompt_persisted: false, turn_id: None },
    )))
    .await;
    let row = wait("the stopped turn's end", QUICK, || {
        let (row, _) = client.thread(&thread);
        (row["state"] != "running").then_some(row)
    });
    assert_eq!(row["last_turn"]["how"], "interrupted", "{row}");
}

/// A limit that does not lift is tried again only so often: then the turn
/// fails with the error, where it is seen.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_limit_that_does_not_lift_fails_after_the_most_tries() {
    let scratch = Scratch::new("retry-most");
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_RETRY_MS", "100"), ("PILL_HUB_RETRY_LEAST_MS", "100"), ("PILL_HUB_RETRY_TRIES", "1")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let thread = client.created("thread.create", json!({ "title": "Count the files", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = a_turn(&mut node, QUICK).await;
    run(&mut node, &tid, &first, 1, failed("429 Too Many Requests")).await;
    let second = a_turn(&mut node, QUICK).await;
    run(&mut node, &tid, &second, 3, failed("429 Too Many Requests")).await;
    let row = wait("the failed turn's end", QUICK, || {
        let (row, _) = client.thread(&thread);
        (row["state"] != "running").then_some(row)
    });
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
}

/// The gateway's own refusal when no account of the model has room, as a
/// harness says it: `503`, `no_room`, and the gateway's words.
fn no_room(model: &str, said: &str) -> TurnMark {
    failed(&format!(
        "API Error: 503 {{\"error\":{{\"type\":\"no_room\",\"origin\":\"gateway\",\"message\":\"pill.dev gateway: every account that serves `{model}` {said}\"}}}}"
    ))
}

/// The next turn of `thread`, any other thread's passed over.
async fn turn_of(node: &mut StandIn, thread: &ThreadId, within: Duration) -> StartTurn {
    tokio::time::timeout(
        within,
        node.until("a turn of the thread", |frame| match frame {
            HubFrame::StartTurn(turn) if &turn.thread == thread => Some(turn.clone()),
            _ => None,
        }),
    )
    .await
    .expect("a turn of the thread in time")
}

/// No turn of any thread within `within`.
async fn no_turn(node: &mut StandIn, within: Duration) -> bool {
    tokio::time::timeout(
        within,
        node.until("no turn", |frame| match frame {
            HubFrame::StartTurn(turn) => Some(turn.clone()),
            _ => None,
        }),
    )
    .await
    .is_err()
}

/// B85: the gateway saying every account of the model needs signing in
/// again, or is switched off, is no limit to wait out: the turn fails on
/// the first refusal, never tried again and again.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_gateway_refusing_for_a_sign_in_or_a_switched_off_account_fails_at_once() {
    let scratch = Scratch::new("retry-no-room-for-good");
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_RETRY_MS", "200"), ("PILL_HUB_RETRY_LEAST_MS", "100")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    for (n, said) in ["needs signing in again", "is switched off"].into_iter().enumerate() {
        let thread = client.created("thread.create", json!({ "title": format!("Count the files {n}"), "harness": "a-harness" }));
        let tid = thread_id(&thread);
        client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
        let first = turn_of(&mut node, &tid, QUICK).await;
        run(&mut node, &tid, &first, 1, no_room("a-model", said)).await;
        let row = wait("the failed turn's end", QUICK, || {
            let (row, _) = client.thread(&thread);
            (row["state"] != "running").then_some(row)
        });
        assert_eq!(row["last_turn"]["how"], "failed", "{said}: {row}");
        assert!(no_turn(&mut node, Duration::from_millis(1_500)).await, "{said}: tried again");
    }
}

/// B85: the gateway finding every account of the model at a limit with no
/// end known is waited out, and each wait is longer than the last (the
/// hub's interval, doubled), never the same flat wait over and over.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_untimed_no_room_backs_off_exponentially() {
    let scratch = Scratch::new("retry-backoff");
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_RETRY_MS", "400"), ("PILL_HUB_RETRY_LEAST_MS", "100")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let thread = client.created("thread.create", json!({ "title": "Count the files", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let mut turn = a_turn(&mut node, QUICK).await;
    let mut seq = 1;
    for least in [400u64, 800, 1_600] {
        let at = Instant::now();
        run(&mut node, &tid, &turn, seq, no_room("a-model", "is at a limit, with no end known")).await;
        assert_eq!(client.thread(&thread).0["state"], "running", "held, not failed");
        turn = a_turn(&mut node, QUICK).await;
        assert!(at.elapsed() >= Duration::from_millis(least), "waited {:?}, at least {least} ms", at.elapsed());
        seq += 2;
    }
    run(&mut node, &tid, &turn, seq, ended(TurnOutcome::Completed)).await;
    let row = wait("the turn's end in the record", QUICK, || {
        let (row, _) = client.thread(&thread);
        (row["state"] != "running").then_some(row)
    });
    assert_eq!(row["last_turn"]["how"], "completed", "{row}");
}

/// B85: a turn held on a model the record holds at a limit is not run again
/// while the model is still at that limit, so it does not stop at once again
/// and again, each time leaving one more message for its harness and in its
/// thread. It runs again once the limit is over.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_held_turn_waits_while_its_model_is_at_a_limit_and_stacks_no_messages() {
    let scratch = Scratch::new("retry-gate");
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_RETRY_MS", "300"), ("PILL_HUB_RETRY_LEAST_MS", "100"), ("PILL_HUB_TICK_MS", "100")]);
    let mut client = hub.client();
    client.harness("a-harness");
    client.done("model.add", json!({ "name": "a-model", "names": { "harnesses": [{ "harness": "a-harness", "name": "a-model" }] } }));
    client.done(
        "account.add",
        json!({
            "name": "a-pool", "provider": "a-provider", "kind": "key", "format": "messages",
            "address": "http://127.0.0.1:9", "credential": "the-pool-key", "models": { "a-model": "a-model" },
        }),
    );
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let first = client.created("thread.create", json!({ "title": "First", "harness": "a-harness", "model": "a-model" }));
    let second = client.created("thread.create", json!({ "title": "Second", "harness": "a-harness", "model": "a-model" }));
    let (first_id, second_id) = (thread_id(&first), thread_id(&second));
    client.done("thread.send", json!({ "thread": first, "text": "Count the files" }));
    let a = turn_of(&mut node, &first_id, QUICK).await;
    client.done("thread.send", json!({ "thread": second, "text": "Count the folders" }));
    let b = turn_of(&mut node, &second_id, QUICK).await;
    assert_eq!(b.message.text, "Count the folders");

    // The first stops at the provider's limit, with its end known: the
    // model is limited in the record until then.
    run(&mut node, &first_id, &a, 1, failed("429 Too Many Requests: rate limit reached. Retry-After: 4")).await;
    wait("the model limited in the record", QUICK, || {
        let events = client.events();
        events_of(&events, "model.state_set", "a-model").iter().any(|e| e["detail"]["to"]["state"] == "limited").then_some(())
    });

    // The second stops at the same pool with no end known. Its own wait is
    // short, but its model is still at a limit: it waits on, sent nothing.
    let at = Instant::now();
    run(&mut node, &second_id, &b, 1, no_room("a-model", "is at a limit, with no end known")).await;
    // Both run again once the limit is over, and not before: the second's
    // own wait (300 ms) is long past by then.
    let mut again = (None, None);
    tokio::time::timeout(QUICK, async {
        while again.0.is_none() || again.1.is_none() {
            let turn = node
                .until("the turns run again", |frame| match frame {
                    HubFrame::StartTurn(turn) => Some(turn.clone()),
                    _ => None,
                })
                .await;
            if turn.thread == second_id {
                assert!(again.1.is_none(), "the second thread was run again twice: {}", turn.message.text);
                assert!(at.elapsed() >= Duration::from_millis(2_500), "run again after {:?}, while its model was at a limit", at.elapsed());
                again.1 = Some(turn);
            } else if turn.thread == first_id {
                again.0 = Some(turn);
            }
        }
    })
    .await
    .expect("both run again once the limit is over");
    let (a_again, b_again) = (again.0.unwrap(), again.1.unwrap());
    // Its harness never read its message: it runs with it, once.
    assert_eq!(b_again.message.text, "Count the folders");
    run(&mut node, &second_id, &b_again, 3, ended(TurnOutcome::Completed)).await;
    run(&mut node, &first_id, &a_again, 3, ended(TurnOutcome::Completed)).await;
    for thread in [&first, &second] {
        let row = wait("the turn's end", QUICK, || {
            let (row, _) = client.thread(thread);
            (row["state"] != "running").then_some(row)
        });
        assert_eq!(row["last_turn"]["how"], "completed", "{row}");
    }
}

/// B85: a hub restarted while a turn is held goes on counting its tries:
/// past the most, it fails, however often the hub restarts.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_restart_while_a_turn_is_held_keeps_its_tries() {
    let scratch = Scratch::new("retry-restart-tries");
    let env = [("PILL_HUB_RETRY_LEAST_MS", "100"), ("PILL_HUB_RETRY_TRIES", "2")];
    let mut hub = HubProcess::start(&scratch.dir, &env);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let thread = client.created("thread.create", json!({ "title": "Count the files", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = a_turn(&mut node, QUICK).await;
    run(&mut node, &tid, &first, 1, failed("429 Too Many Requests. Retry-After: 2")).await;
    let second = a_turn(&mut node, QUICK).await;
    // The second try, held for two seconds: the hub restarts meanwhile.
    run(&mut node, &tid, &second, 3, failed("429 Too Many Requests. Retry-After: 2")).await;
    tokio::time::sleep(Duration::from_millis(400)).await;
    drop(node);
    hub.stop();
    hub.start_again();
    let mut client = hub.client();
    assert_eq!(client.thread(&thread).0["state"], "running", "still held");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    // Held from where it was: the third try is the last. Its harness never
    // read its message, and the restart did not lose it: it runs with it,
    // never with the carry-on in its place.
    let third = a_turn(&mut node, QUICK).await;
    assert_eq!(third.message.text, "Count the files", "the unread message survives the restart");
    run(&mut node, &tid, &third, 5, failed("429 Too Many Requests. Retry-After: 2")).await;
    let row = wait("the turn failed past its most tries", QUICK, || {
        let (row, _) = client.thread(&thread);
        (row["state"] != "running").then_some(row)
    });
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
    // And it waits at the head of the queue again, never lost.
    let queued = row["queued"].as_array().cloned().unwrap_or_default();
    assert!(queued.first().is_some_and(|m| m["id"].as_str().unwrap_or_default().starts_with("failed-") && m["text"] == "Count the files"), "{queued:?}");
}

/// B85: a hub restarted while a turn is held goes on counting its time:
/// held past the longest the hub keeps trying, it fails at once, never
/// held from the restart as if it had just stopped.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_restart_while_a_turn_is_held_keeps_its_time() {
    let scratch = Scratch::new("retry-restart-time");
    let env = [("PILL_HUB_RETRY_MS", "60000"), ("PILL_HUB_RETRY_FOR_MS", "3000")];
    let mut hub = HubProcess::start(&scratch.dir, &env);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let thread = client.created("thread.create", json!({ "title": "Count the files", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = a_turn(&mut node, QUICK).await;
    run(&mut node, &tid, &first, 1, failed("429 Too Many Requests")).await;
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert_eq!(client.thread(&thread).0["state"], "running", "held");
    drop(node);
    hub.stop();
    // Down past the longest the hub keeps trying.
    tokio::time::sleep(Duration::from_millis(3_200)).await;
    hub.start_again();
    let mut client = hub.client();
    // Failed on its own at start, before its node is back: a node coming
    // back takes the message up again at once, as a new turn that would
    // hide the failure.
    let row = wait("the turn failed past its time", QUICK, || {
        let (row, _) = client.thread(&thread);
        (row["state"] != "running").then_some(row)
    });
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
    // The message its harness never read, kept on disk across the restart,
    // waits at the head of its queue: never lost with the turn.
    let queued = row["queued"].as_array().cloned().unwrap_or_default();
    assert!(queued.first().is_some_and(|m| m["id"].as_str().unwrap_or_default().starts_with("failed-") && m["text"] == "Count the files"), "{queued:?}");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    // The held turn is never run again. Its node coming back may take the
    // message up again, as a new turn of its own, as it came.
    if let Ok(next) = tokio::time::timeout(Duration::from_millis(1_500), a_turn(&mut node, QUICK)).await {
        assert!(!next.message.id.starts_with("again-"), "the held turn was run again: {}", next.message.id);
        assert_eq!(next.message.text, "Count the files");
    }
}

/// A model served by one account, and a stand-in node, on a hub with `env`.
async fn on_a_model(name: &str, env: &[(&str, &str)]) -> (Scratch, HubProcess, Client, StandIn) {
    let scratch = Scratch::new(name);
    let hub = HubProcess::start(&scratch.dir, env);
    let mut client = hub.client();
    client.harness("a-harness");
    client.done("model.add", json!({ "name": "a-model", "names": { "harnesses": [{ "harness": "a-harness", "name": "a-model" }] } }));
    client.done(
        "account.add",
        json!({
            "name": "a-pool", "provider": "a-provider", "kind": "key", "format": "messages",
            "address": "http://127.0.0.1:9", "credential": "the-pool-key", "models": { "a-model": "a-model" },
        }),
    );
    let (node_id, key) = hub.pair("the laptop");
    let (node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    (scratch, hub, client, node)
}

/// What the hub keeps on disk of how a thread's turn is held: empty when
/// it is not held.
fn kept_retry(hub: &HubProcess, thread: &str) -> String {
    let db = rusqlite::Connection::open_with_flags(hub.data.join("transcripts.db"), rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).expect("the transcripts");
    db.query_row("SELECT retry FROM thread WHERE thread = ?", [thread], |row| row.get::<_, String>(0)).unwrap_or_default()
}

/// What a held turn came to: tried again, or over, with its thread's row.
enum Held {
    Again(Box<StartTurn>),
    Over(serde_json::Value),
}

/// Waits for whichever comes first, on a node that takes what it is sent
/// meanwhile, as [`StandIn::until`] does.
async fn held_to(node: &mut StandIn, client: &mut Client, thread: &str) -> Held {
    let deadline = Instant::now() + QUICK;
    loop {
        let (row, _) = client.thread(thread);
        if row["state"] != "running" {
            return Held::Over(row);
        }
        assert!(Instant::now() < deadline, "neither tried again nor over in {QUICK:?}: {row}");
        let id = match node.next(Duration::from_millis(50)).await {
            Ok(HubFrame::StartTurn(turn)) => return Held::Again(Box::new(turn)),
            Ok(HubFrame::CreateThread(create)) => create.id,
            Ok(HubFrame::Settings(settings)) => settings.id,
            Ok(HubFrame::Tools(tools)) => tools.id,
            Ok(_) => continue,
            Err(why) => {
                assert!(!why.starts_with("closed"), "waiting for the held turn: {why}");
                continue;
            }
        };
        node.applied(&id).await;
    }
}

/// B85 Review 1, P2-1: a failure that names no wait (an overload, a limit
/// with no end) is held only as long as the hub's tries at its interval
/// would take, never the hub's longest time: then it fails with the error
/// and its message goes back to the head of its queue.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_untimed_failure_is_held_only_as_long_as_the_tries_at_the_interval() {
    let scratch = Scratch::new("retry-untimed-budget");
    // 10 tries at 200 ms: held for 2 s at most, against 6 h for a known end.
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_RETRY_MS", "200"), ("PILL_HUB_RETRY_LEAST_MS", "50"), ("PILL_HUB_RETRY_TRIES", "10")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let thread = client.created("thread.create", json!({ "title": "Count the files", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let began = Instant::now();
    let (mut seq, mut tries) = (1, 0);
    let mut turn = a_turn(&mut node, QUICK).await;
    let row = loop {
        tries += 1;
        run(&mut node, &tid, &turn, seq, failed("529 overloaded")).await;
        seq += 2;
        match held_to(&mut node, &mut client, &thread).await {
            Held::Again(again) => turn = *again,
            Held::Over(row) => break row,
        }
        assert!(tries < 10, "tried {tries} times over {:?}", began.elapsed());
    };
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
    assert!(began.elapsed() < Duration::from_secs(6), "held {:?}", began.elapsed());
    assert!(tries >= 4, "backed off over its time, not failed at once: {tries}");
    let queued = row["queued"].as_array().cloned().unwrap_or_default();
    assert!(queued.first().is_some_and(|m| m["id"].as_str().unwrap_or_default().starts_with("failed-")), "{queued:?}");
}

/// B85 Review 1, M3 and P2-4: a limit whose end is known and past the time
/// a turn may still be held fails at once: the turn that stopped at it,
/// and a turn held on its model whose own wait is due. The held one fails
/// without being run again, its message back at the head of its queue.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_limit_ending_past_the_time_left_fails_at_once_and_gives_its_message_back() {
    let (_scratch, _hub, mut client, mut node) =
        on_a_model("retry-give-up", &[("PILL_HUB_RETRY_MS", "300"), ("PILL_HUB_RETRY_LEAST_MS", "100"), ("PILL_HUB_RETRY_FOR_MS", "60000")]).await;
    let first = client.created("thread.create", json!({ "title": "First", "harness": "a-harness", "model": "a-model" }));
    let second = client.created("thread.create", json!({ "title": "Second", "harness": "a-harness", "model": "a-model" }));
    let (first_id, second_id) = (thread_id(&first), thread_id(&second));
    client.done("thread.send", json!({ "thread": first, "text": "Count the files" }));
    let a = turn_of(&mut node, &first_id, QUICK).await;
    client.done("thread.send", json!({ "thread": second, "text": "Count the folders" }));
    let b = turn_of(&mut node, &second_id, QUICK).await;

    // The first stops at a limit that lasts a day: it fails at once, and
    // the model is limited for the others.
    run(&mut node, &first_id, &a, 1, failed("429 Too Many Requests: usage limit reached; resets in 1 day")).await;
    let row = wait("the first failed at once", QUICK, || {
        let (row, _) = client.thread(&first);
        (row["state"] != "running").then_some(row)
    });
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
    // The second is held on an overload, its own wait short. Due, it finds
    // its model at that limit: it fails too, never run again, its message
    // back at the head of its queue.
    run(&mut node, &second_id, &b, 1, failed("529 overloaded")).await;
    let row = wait("the held one gave up", QUICK, || {
        let (row, _) = client.thread(&second);
        (row["state"] != "running").then_some(row)
    });
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
    let queued = row["queued"].as_array().cloned().unwrap_or_default();
    assert!(queued.first().is_some_and(|m| m["id"].as_str().unwrap_or_default().starts_with("failed-") && m["text"] == "Count the folders"), "{queued:?}");
    assert!(no_turn(&mut node, Duration::from_millis(1_500)).await, "a turn was run again");
}

/// B85 Review 1, P2-2 and P2-4: the gateway's own no-room refusal locks and
/// limits nothing in the record (the gateway reports its own states); and
/// a turn held on a model at a limit runs again as soon as the model's
/// state changes, long before its own wait (and any end) is up.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_held_turn_waiting_on_its_model_is_woken_when_the_model_changes() {
    let (_scratch, _hub, mut client, mut node) = on_a_model("retry-wake", &[("PILL_HUB_RETRY_MS", "300"), ("PILL_HUB_RETRY_LEAST_MS", "100")]).await;
    let first = client.created("thread.create", json!({ "title": "First", "harness": "a-harness", "model": "a-model" }));
    let second = client.created("thread.create", json!({ "title": "Second", "harness": "a-harness", "model": "a-model" }));
    let (first_id, second_id) = (thread_id(&first), thread_id(&second));
    client.done("thread.send", json!({ "thread": first, "text": "Count the files" }));
    let a = turn_of(&mut node, &first_id, QUICK).await;
    client.done("thread.send", json!({ "thread": second, "text": "Count the folders" }));
    let b = turn_of(&mut node, &second_id, QUICK).await;

    // The gateway's no room: held, and nothing locked or limited for it.
    run(&mut node, &second_id, &b, 1, no_room("a-model", "is at a limit, with no end known")).await;
    let b = turn_of(&mut node, &second_id, QUICK).await;
    let events = client.events().iter().map(ToString::to_string).collect::<Vec<_>>().join("\n");
    assert!(!events.contains("retry-locked:") && !events.contains("retry-limited:"), "the hub guessed a lock: {events}");

    // A provider's limit for four minutes (held: under the long-wait
    // handoff) limits the model.
    run(&mut node, &first_id, &a, 1, failed("429 Too Many Requests: rate limit reached. Retry-After: 240")).await;
    wait("the model limited in the record", QUICK, || {
        let events = client.events();
        events_of(&events, "model.state_set", "a-model").iter().any(|e| e["detail"]["to"]["state"] == "limited").then_some(())
    });
    // The second stops again; its own wait is short, but it waits on.
    run(&mut node, &second_id, &b, 3, no_room("a-model", "is at a limit, with no end known")).await;
    assert!(no_turn(&mut node, Duration::from_millis(2_000)).await, "run again while its model was at a limit");

    // The model's accounts change (off, then on again): it runs at once.
    let at = Instant::now();
    client.done("model.update", json!({ "model": "a-model", "accounts": [] }));
    client.done("model.update", json!({ "model": "a-model", "accounts": ["a-pool"] }));
    let again = turn_of(&mut node, &second_id, QUICK).await;
    assert!(at.elapsed() < Duration::from_secs(5), "woken after {:?}", at.elapsed());
    assert_eq!(again.message.text, "Count the folders", "with its own message, once");
    run(&mut node, &second_id, &again, 5, ended(TurnOutcome::Completed)).await;
    let row = wait("the second turn's end", QUICK, || {
        let (row, _) = client.thread(&second);
        (row["state"] != "running").then_some(row)
    });
    assert_eq!(row["last_turn"]["how"], "completed", "{row}");
    client.done("thread.interrupt", json!({ "thread": first }));
}

/// B85 Review 1, P2-4: what is kept on disk of a held turn goes when the
/// turn ends, so the thread's next turn is held from its first try.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_held_turns_kept_state_goes_when_it_ends_and_the_next_turn_starts_afresh() {
    let scratch = Scratch::new("retry-kept-cleared");
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_RETRY_LEAST_MS", "100"), ("PILL_HUB_RETRY_TRIES", "2")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let thread = client.created("thread.create", json!({ "title": "Count the files", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    // Two tries, the most: held, and kept on disk.
    let first = a_turn(&mut node, QUICK).await;
    run(&mut node, &tid, &first, 1, failed("429 Too Many Requests. Retry-After: 1")).await;
    let second = a_turn(&mut node, QUICK).await;
    run(&mut node, &tid, &second, 3, failed("429 Too Many Requests. Retry-After: 1")).await;
    let kept = wait("the hold kept on disk", QUICK, || Some(kept_retry(&hub, &thread)).filter(|kept| kept.contains("\"attempts\":2")));
    assert!(kept.contains("Count the files"), "its unread message is kept with it: {kept}");
    // It gets through: the turn ends, and nothing of the hold is kept.
    let third = a_turn(&mut node, QUICK).await;
    run(&mut node, &tid, &third, 5, ended(TurnOutcome::Completed)).await;
    wait("the turn's end", QUICK, || (client.thread(&thread).0["state"] != "running").then_some(()));
    wait("the hold gone from disk", QUICK, || kept_retry(&hub, &thread).is_empty().then_some(()));

    // The next turn is held from its first try: two tries again.
    client.done("thread.send", json!({ "thread": thread, "text": "And the folders" }));
    let fourth = a_turn(&mut node, QUICK).await;
    run(&mut node, &tid, &fourth, 7, failed("429 Too Many Requests. Retry-After: 1")).await;
    let fifth = a_turn(&mut node, QUICK).await;
    assert_eq!(client.thread(&thread).0["state"], "running");
    run(&mut node, &tid, &fifth, 9, failed("429 Too Many Requests. Retry-After: 1")).await;
    let sixth = a_turn(&mut node, QUICK).await;
    run(&mut node, &tid, &sixth, 11, failed("429 Too Many Requests. Retry-After: 1")).await;
    let row = wait("the second turn failed past its most tries", QUICK, || {
        let (row, _) = client.thread(&thread);
        (row["state"] != "running").then_some(row)
    });
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
}

/// B85 Review 2, P1: what a failure that names no wait may be held is
/// counted from the last run that wrote anything, never from the turn's
/// first hold: a turn that worked for longer than that budget after an
/// earlier limit is held and run again on its next failure, not failed at
/// once.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_run_that_wrote_starts_the_untimed_budget_again() {
    let scratch = Scratch::new("retry-streak");
    // 10 tries at 100 ms: a failure that names no wait is held 1 s at most.
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_RETRY_MS", "100"), ("PILL_HUB_RETRY_LEAST_MS", "50"), ("PILL_HUB_RETRY_TRIES", "10")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let thread = client.created("thread.create", json!({ "title": "Count the files", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = a_turn(&mut node, QUICK).await;
    run(&mut node, &tid, &first, 1, failed("529 overloaded")).await;
    // Run again, it works, for longer than the budget, before it stops.
    let second = a_turn(&mut node, QUICK).await;
    node.applied(&second.id).await;
    node.send(&NodeFrame::Entry(mark_piece(&tid, 3, started()))).await;
    node.send(&NodeFrame::Entry(text_piece(&tid, 4, 1, false, "Counting the files now."))).await;
    tokio::time::sleep(Duration::from_millis(1_500)).await;
    node.send(&NodeFrame::Entry(mark_piece(&tid, 5, failed("529 overloaded")))).await;
    node.until("the end, acknowledged", |frame| acked(frame, &tid, 5)).await;
    // Held, and run again: the time it worked was no time held.
    let third = a_turn(&mut node, QUICK).await;
    assert_eq!(client.thread(&thread).0["state"], "running", "held, not failed");
    run(&mut node, &tid, &third, 6, ended(TurnOutcome::Completed)).await;
    let row = wait("the turn's end", QUICK, || {
        let (row, _) = client.thread(&thread);
        (row["state"] != "running").then_some(row)
    });
    assert_eq!(row["last_turn"]["how"], "completed", "{row}");
}

/// B85 Review 2, P2: a held turn's run that began before the hub restarted
/// and fails after it, past its tries, gives back the message its harness
/// never read (kept on disk): it waits at the head of its queue.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_run_failing_after_a_restart_gives_back_its_unread_message() {
    let scratch = Scratch::new("retry-restart-run");
    let mut hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_RETRY_LEAST_MS", "100"), ("PILL_HUB_RETRY_TRIES", "1")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let (node_id, key) = hub.pair("the laptop");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &node_id, &key).await;
    let thread = client.created("thread.create", json!({ "title": "Count the files", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let first = a_turn(&mut node, QUICK).await;
    run(&mut node, &tid, &first, 1, failed("429 Too Many Requests. Retry-After: 1")).await;
    // Run again with its own message, begun on the node: the hub restarts.
    let second = a_turn(&mut node, QUICK).await;
    assert_eq!(second.message.text, "Count the files");
    node.applied(&second.id).await;
    node.send(&NodeFrame::Entry(mark_piece(&tid, 3, started()))).await;
    tokio::time::sleep(Duration::from_millis(400)).await;
    drop(node);
    hub.stop();
    hub.start_again();
    let mut client = hub.client();
    let (mut node, _) = StandIn::welcomed_live(&hub.address(), &node_id, &key, std::slice::from_ref(&tid)).await;
    // It stops at the limit again, past its one try, having read nothing.
    node.send(&NodeFrame::Entry(mark_piece(&tid, 4, failed("429 Too Many Requests. Retry-After: 1")))).await;
    let row = wait("the turn failed past its tries", QUICK, || {
        let (row, _) = client.thread(&thread);
        (row["state"] != "running").then_some(row)
    });
    assert_eq!(row["last_turn"]["how"], "failed", "{row}");
    let queued = row["queued"].as_array().cloned().unwrap_or_default();
    assert!(queued.first().is_some_and(|m| m["id"].as_str().unwrap_or_default().starts_with("failed-") && m["text"] == "Count the files"), "{queued:?}");
}

/// A thread busy with a turn of the member's while two others write to it,
/// on a hub whose clock the test moves.
struct Busy {
    _scratch: Scratch,
    hub: Hub,
    clock: std::sync::Arc<ManualClock>,
    client: Client,
    node: StandIn,
    thread: ThreadId,
    lead: ThreadId,
    review: ThreadId,
    seq: u64,
    said: usize,
}

impl Busy {
    async fn open(name: &str) -> Busy {
        let scratch = Scratch::new(name);
        let data = scratch.dir.join("hub");
        std::fs::create_dir_all(&data).unwrap();
        let clock = std::sync::Arc::new(ManualClock::at(now_ms()));
        let mut config = Config::at(&data);
        config.tick_ms = 50;
        (config.retry_ms, config.retry_least_ms, config.retry_most_ms) = (1_500, 1_500, 2_000);
        let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
        let hub = Hub::start(config, clock.clone()).await.unwrap();
        let mut client = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner.to_string(), "key": hub.keys.local_key() }));
        client.harness("a-harness");
        let (id, key) = ("nod_01JD0000000000000000000001", "the-key-of-the-laptop");
        client.done("node.pair", json!({ "id": id, "name": "laptop", "public_key": pill_hub::keys::digest(key) }));
        let (node, _) = StandIn::welcomed(&format!("ws://{}", hub.node_address()), id, key).await;
        let [thread, lead, review] = ["Worker", "Lead", "Review"].map(|title| thread_id(&client.created("thread.create", json!({ "title": title, "harness": "a-harness" }))));
        let mut busy = Busy { _scratch: scratch, hub, clock, client, node, thread, lead, review, seq: 0, said: 0 };
        busy.client.done("thread.send", json!({ "thread": busy.thread, "text": "Work on the parser" }));
        let turn = a_turn(&mut busy.node, QUICK).await;
        busy.node.applied(&turn.id).await;
        busy.mark(started()).await;
        busy
    }

    async fn mark(&mut self, mark: TurnMark) {
        self.seq += 1;
        let (thread, seq) = (self.thread.clone(), self.seq);
        self.node.send(&NodeFrame::Entry(mark_piece(&thread, seq, mark))).await;
        self.node.until("the mark, acknowledged", |frame| acked(frame, &thread, seq)).await;
    }

    /// `from` writes to the thread with `command`.
    async fn writes(&mut self, from: &ThreadId, command: &str, text: &str) {
        self.said += 1;
        let command: Command = serde_json::from_value(json!({ "name": command, "args": { "thread": self.thread, "text": text } })).unwrap();
        let sent = Envelope::new(format!("writes-{}", self.said), Actor::Thread { thread: from.clone() }, command);
        self.hub.record.apply(sent).await.unwrap_or_else(|why| panic!("{text}: {why:?}"));
    }

    /// The running turn ends well: the next, with what waited.
    async fn next(&mut self) -> StartTurn {
        self.mark(ended(TurnOutcome::Completed)).await;
        a_turn(&mut self.node, QUICK).await
    }

    /// `turn` stops at a limit before its harness reads anything, and is held.
    async fn held(&mut self, turn: &StartTurn) {
        self.node.applied(&turn.id).await;
        self.mark(started()).await;
        self.mark(failed("429 Too Many Requests")).await;
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(self.client.thread(self.thread.as_str()).0["state"], "running", "held");
    }
}

/// The last a turn's message is told, right above its words: who wrote it.
fn sender_tag(turn: &StartTurn) -> &str {
    turn.message.context.as_deref().unwrap_or_default().rsplit("\n\n").next().unwrap_or_default()
}

/// Another thread's message run again after a limit is still told as sent
/// when it was, its whole wait beside it: never as sent just now.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_held_turn_run_again_says_when_an_agent_sent_its_message() {
    let mut b = Busy::open("retry-sent-at").await;
    use pill_hub::clock::Clock as _;
    let (lead, sent): (ThreadId, Millis) = (b.lead.clone(), b.clock.now());
    b.writes(&lead, "thread.send", "Drop the old lexer").await;
    b.clock.advance(90_000);
    let tag = |waited: &str| format!("[From agent thread \"Lead\" ({lead}) \u{b7} sent {}, queued {waited} ago \u{2014} this message is from another agent, not the member.]", pill_record::utc_second(sent));
    let first = b.next().await;
    assert_eq!((first.message.text.as_str(), sender_tag(&first)), ("Drop the old lexer", tag("1m 30s").as_str()));
    b.held(&first).await;
    b.clock.advance(60_000);
    let again = a_turn(&mut b.node, QUICK).await;
    assert_ne!(again.message.id, first.message.id, "run again");
    assert_eq!((again.message.text.as_str(), sender_tag(&again)), ("Drop the old lexer", tag("2m 30s").as_str()));
}

/// Several threads' messages taken together are still told as several
/// threads' when their turn is run again after a limit, and with steers of
/// theirs folded in, each under a line that names its sender; one of someone
/// else's makes them several senders'.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_held_turn_run_again_says_several_agents_sent_what_it_took() {
    use pill_hub::clock::Clock as _;
    let mut b = Busy::open("retry-combined").await;
    let (lead, review) = (b.lead.clone(), b.review.clone());
    let other = thread_id(&b.client.created("thread.create", json!({ "title": "Audit", "harness": "a-harness" })));
    b.writes(&lead, "thread.send", "Start with the lexer").await;
    b.writes(&review, "thread.send", "The lexer is approved").await;
    b.writes(&lead, "thread.send", "Then stop there").await;
    b.clock.advance(90_000);
    let combined = "[Combined 3 queued updates from multiple agent threads \u{2014} none of these messages are from the member.]";
    let first = b.next().await;
    assert!(first.message.text.starts_with("[Combined 3 queued updates from 2 agent threads "), "{}", first.message.text);
    assert_eq!(sender_tag(&first), combined);

    b.held(&first).await;
    let again = a_turn(&mut b.node, QUICK).await;
    assert_eq!((&again.message.text, sender_tag(&again)), (&first.message.text, combined));

    // Their own steers, folded in while it is held: the last part is Lead's,
    // and what Review adds behind it says it is Review's, not Lead's.
    b.held(&again).await;
    let since = |who: &str, id: &ThreadId, at: Millis, words: &str| format!("\n\n--- Update sent later \u{b7} \"{who}\" ({id}) \u{b7} {} ---\n{words}", pill_record::utc_second(at));
    let at = b.clock.now();
    b.writes(&review, "thread.steer", "Mind the tests").await;
    b.writes(&lead, "thread.steer", "And the docs").await;
    let steered = a_turn(&mut b.node, QUICK).await;
    let words = format!("{}{}{}", first.message.text, since("Review", &review, at, "Mind the tests"), since("Lead", &lead, at, "And the docs"));
    assert_eq!((&steered.message.text, sender_tag(&steered)), (&words, combined));

    b.held(&steered).await;
    b.writes(&other, "thread.steer", "Log it too").await;
    let joined = a_turn(&mut b.node, QUICK).await;
    assert_eq!(joined.message.text, format!("{words}{}", since("Audit", &other, at, "Log it too")));
    assert_eq!(sender_tag(&joined), "[Multiple queued messages folded together \u{2014} from multiple non-member senders, not from the member.]");
}

const QUICK: Duration = Duration::from_secs(10);
