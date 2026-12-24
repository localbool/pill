//! Providers that misbehave on purpose, and what the gateway does with
//! each: an answer that never ends, one that stalls in the middle, one that
//! arrives in a single burst, "try again after" with and without a time, a
//! server error, a cut connection, an address nobody answers at, a key that
//! is refused.
//!
//! A slow first byte, an unbounded opening part and a caller that leaves
//! are in `requirements.rs`, under the requirements they belong to.

mod common;

use std::time::Duration;

use common::*;
use pill_gateway::hub::ModelState;
use pill_gateway::hub::{Ended, Learned, Why};
use pill_proto::AccountState;

fn ms(n: u64) -> Duration {
    Duration::from_millis(n)
}

fn tick() -> Vec<u8> {
    event("tick", r#"{"type":"tick"}"#)
}

/// The last event of an answer, as JSON.
fn last_event(reply: &Reply) -> serde_json::Value {
    let text = reply.text();
    let data = text.rsplit("data: ").next().unwrap_or_default();
    serde_json::from_str(data.trim()).unwrap_or(serde_json::Value::Null)
}

#[test]
fn an_answer_that_never_ends_is_ended_when_the_requests_time_is_up() {
    let provider =
        Standin::start(|_, _| vec![Step::Head(200, event_stream()), Step::Forever(tick(), 20)]);
    let world = World::start(vec![account("a", "messages", provider.addr)], |c| {
        short_waits(c, 600)
    });
    let token = world.thread(1);
    run(async {
        let reply = ask_messages(world.addr, &token, true).await;
        assert_eq!(reply.status, 200);
        // It ran until its time was up, and no longer.
        assert!(
            reply.ended_after >= ms(600) && reply.ended_after < ms(1_200),
            "{:?}",
            reply.ended_after
        );
        assert!(reply.pieces.len() > 10);
        // The last thing in the stream says what happened, and that it was the gateway.
        let last = last_event(&reply);
        assert_eq!(last["error"]["code"], "deadline", "{}", reply.text());
        assert_eq!(last["error"]["origin"], "gateway");
        // And the connection was broken off: half an answer is not taken for a whole one.
        assert!(reply.broken);
        assert!(within(1_000, || provider.left().len() == 1).await);
    });
    assert_eq!(world.records(1)[0].ended, Ended::Deadline);
    assert!(world.hub.accounts.learnings().is_empty());
}

#[test]
fn an_answer_that_stalls_in_the_middle_is_given_up_on_and_nobody_is_blamed() {
    let provider = Standin::start(|_, number| {
        if number == 0 {
            vec![
                Step::Head(200, event_stream()),
                Step::Piece(tick()),
                Step::Piece(tick()),
                Step::Hang,
            ]
        } else {
            messages_stream()
        }
    });
    // A silence of 600 ms is given up on.
    let world = World::start(vec![account("a", "messages", provider.addr)], |c| {
        short_waits(c, 3_000);
        c.waits.silence_ms = 600;
        c.waits.keep_alive_ms = 100;
    });
    let token = world.thread(1);
    run(async {
        let reply = ask_messages(world.addr, &token, true).await;
        assert_eq!(reply.status, 200);
        assert!(
            reply.ended_after >= ms(600) && reply.ended_after < ms(1_500),
            "{:?}",
            reply.ended_after
        );
        let last = last_event(&reply);
        assert_eq!(last["error"]["code"], "provider_silent", "{}", reply.text());
        assert_eq!(last["error"]["origin"], "provider");
        assert!(reply.broken);
        assert!(within(1_000, || provider.left().len() == 1).await);
        // Nothing is held against the account, and it is not sent again.
        let next = ask_messages(world.addr, &token, true).await;
        assert_eq!(next.status, 200);
        assert!(!next.broken);
    });
    assert_eq!(provider.seen().len(), 2);
    assert!(world.hub.accounts.learnings().is_empty());
    let records = world.records(2);
    assert_eq!(
        (records[0].ended, records[1].ended),
        (Ended::Silent, Ended::Done)
    );
}

#[test]
fn an_answer_that_arrives_in_one_burst_is_passed_on_whole() {
    let piece = event(
        "delta",
        r#"{"type":"delta","text":"0123456789012345678901234567890123456789"}"#,
    );
    // The stream ends with its terminal event: one without it is cut short.
    let end = event(
        "message_stop",
        r#"{"type":"message_stop","usage":{"input_tokens":5,"output_tokens":4000}}"#,
    );
    let (one, last) = (piece.clone(), end.clone());
    let provider = Standin::start(move |_, _| {
        vec![
            Step::Head(200, event_stream()),
            Step::Burst(one.clone(), 4_000),
            Step::Piece(last.clone()),
            Step::End,
        ]
    });
    let world = World::start(vec![account("a", "messages", provider.addr)], |_| {});
    let token = world.thread(1);
    let reply = run(ask_messages(world.addr, &token, true));
    assert_eq!(reply.status, 200);
    assert!(!reply.broken);
    let mut expected = piece.repeat(4_000);
    expected.extend_from_slice(&end);
    assert!(
        reply.body() == expected,
        "the burst was changed on the way: {} of {} bytes",
        reply.body().len(),
        expected.len()
    );
    let record = &world.records(1)[0];
    assert_eq!(record.bytes_out, expected.len() as u64);
    assert_eq!(
        (record.sizes.input, record.sizes.output),
        (Some(5), Some(4000))
    );
}

#[test]
fn try_again_after_a_short_time_is_waited_for_on_the_same_account() {
    let provider = Standin::start(|_, number| {
        if number == 0 {
            vec![Step::Whole(
                429,
                vec![("retry-after", "1".into())],
                b"busy".to_vec(),
            )]
        } else {
            messages_whole()
        }
    });
    let other = Standin::start(|_, _| messages_whole());
    let world = World::start(
        vec![
            account("a", "messages", provider.addr),
            account("b", "messages", other.addr),
        ],
        |_| {},
    );
    let token = world.thread(1);
    let reply = run(ask_messages(world.addr, &token, false));
    // Waited for, and answered by the same account: the thread did not move.
    assert_eq!(reply.status, 200);
    assert!(
        reply.ended_after >= ms(900) && reply.ended_after < ms(2_000),
        "{:?}",
        reply.ended_after
    );
    assert_eq!((provider.seen().len(), other.seen().len()), (2, 0));
    assert_eq!(world.hub.accounts.bindings().len(), 1);
    let record = &world.records(1)[0];
    assert_eq!(record.attempts, 2);
    assert!(record.waited_ms >= 900, "waited {} ms", record.waited_ms);
    let learned = world.hub.accounts.learnings();
    assert!(
        matches!(&learned[..], [(name, Learned::Locked { model, .. }, _)] if name == "a" && model == MODEL)
    );
}

#[test]
fn try_again_after_a_long_time_moves_the_thread_and_says_so() {
    let busy = Standin::start(|_, _| {
        vec![Step::Whole(
            429,
            vec![("retry-after", "3600".into())],
            b"busy".to_vec(),
        )]
    });
    let free = Standin::start(|_, _| messages_whole());
    let world = World::start(
        vec![
            account("a", "messages", busy.addr),
            account("b", "messages", free.addr),
        ],
        |_| {},
    );
    let token = world.thread(1);
    let reply = run(ask_messages(world.addr, &token, false));
    assert_eq!(reply.status, 200);
    assert_eq!((busy.seen().len(), free.seen().len()), (1, 1));
    // The move is reported, with the account it left and why.
    let bindings = world.hub.accounts.bindings();
    assert_eq!(bindings.len(), 2);
    assert_eq!(
        (bindings[1].account.as_str(), bindings[1].from.as_deref()),
        ("b", Some("a"))
    );
    assert!(matches!(bindings[1].why, Why::Locked { .. }));
    assert_eq!(bindings[1].thread, thread_id(1));
    // The thread stays where it was moved to.
    assert_eq!(run(ask_messages(world.addr, &token, false)).status, 200);
    assert_eq!((busy.seen().len(), free.seen().len()), (1, 2));
    assert_eq!(world.hub.accounts.bindings().len(), 2);
}

#[test]
fn try_again_after_a_long_time_with_nowhere_to_go_passes_through_then_the_gateway_answers() {
    let theirs = br#"{"error":{"type":"rate_limit_error","message":"come back in an hour"}}"#;
    let provider = Standin::start(move |_, _| {
        vec![Step::Whole(
            429,
            vec![
                ("retry-after", "3600".into()),
                ("content-type", "application/json".into()),
            ],
            theirs.to_vec(),
        )]
    });
    let world = World::start(vec![account("a", "messages", provider.addr)], |_| {});
    let token = world.thread(1);
    run(async {
        // The provider's own refusal, as it came, with its time.
        let first = ask_messages(world.addr, &token, false).await;
        assert_eq!(first.status, 429);
        assert_eq!(first.body(), theirs);
        assert_eq!(first.header("retry-after"), Some("3600"));
        assert_eq!(first.header("x-pill-origin"), Some("provider"));
        // After that the gateway knows, and answers itself without asking again.
        let second = ask_messages(world.addr, &token, false).await;
        assert_eq!(second.status, 503);
        assert_eq!(second.header("x-pill-origin"), Some("gateway"));
        assert_eq!(second.json()["error"]["code"], "no_room");
        let after: u64 = second.header("retry-after").unwrap().parse().unwrap();
        assert!((3_500..=3_600).contains(&after), "retry-after {after}");
    });
    assert_eq!(provider.seen().len(), 1);
    // The model's state says it is limited, and until when.
    world.gateway.flush();
    assert!(matches!(
        world.hub.reports.state_of(MODEL),
        Some(ModelState::Limited { .. })
    ));
}

#[test]
fn try_again_with_no_time_is_waited_for_a_set_time_that_grows() {
    let provider = Standin::start(|_, number| {
        if number < 2 {
            vec![Step::Whole(429, vec![], b"busy".to_vec())]
        } else {
            messages_whole()
        }
    });
    let world = World::start(vec![account("a", "messages", provider.addr)], |c| {
        c.rules.untimed_lock_ms = 200
    });
    let token = world.thread(1);
    let reply = run(ask_messages(world.addr, &token, false));
    // 200 ms after the first, 400 ms after the second, then served.
    assert_eq!(reply.status, 200);
    assert!(
        reply.ended_after >= ms(550) && reply.ended_after < ms(1_500),
        "{:?}",
        reply.ended_after
    );
    assert_eq!(provider.seen().len(), 3);
    let locks: Vec<i64> = world
        .hub
        .accounts
        .learnings()
        .iter()
        .map(|(_, learned, at)| match learned {
            Learned::Locked { until, .. } => until - at,
            other => panic!("{other:?}"),
        })
        .collect();
    assert_eq!(locks, [200, 400]);
}

/// B73: an API key or a router that answers 402 for one model is locked
/// for that model only, and for a bounded time. Its other models are served
/// as before, the account itself stays fine, and nothing holds it for good.
#[test]
fn a_402_for_one_model_locks_that_model_for_a_while_and_spares_the_others() {
    const SIBLING: &str = "sibling-one";
    let theirs = br#"{"error":{"type":"billing_error","message":"insufficient credits for this model"}}"#;
    let provider = Standin::start(move |seen, _| {
        let body = String::from_utf8_lossy(&seen.body).into_owned();
        if body.contains(SIBLING) {
            messages_whole()
        } else {
            vec![Step::Whole(402, json(), theirs.to_vec())]
        }
    });
    let mut router = account("router", "messages", provider.addr);
    router.models.insert(SIBLING.into(), format!("{SIBLING}-at-router"));
    let world = World::start(vec![router], |_| {});
    let token = world.thread(1);
    run(async {
        // The provider's refusal for the first model passes through as it came.
        let first = ask_messages(world.addr, &token, false).await;
        assert_eq!(first.status, 402);
        assert_eq!(first.body(), theirs);
        // The sibling model on the same account is served.
        let bearer = format!("Bearer {token}");
        let body = messages_body(SIBLING, false);
        let headers = [("authorization", bearer.as_str()), ("content-type", "application/json")];
        let sibling = ask(world.addr, "POST", "/v1/messages", &headers, body.as_bytes()).await;
        assert_eq!(sibling.status, 200, "{}", sibling.text());
    });
    assert_eq!(provider.seen().len(), 2);
    let learned = world.hub.accounts.learnings();
    let default_lock = pill_gateway::pick::Rules::default().spent_lock_ms;
    assert!(
        matches!(&learned[..], [(name, Learned::Locked { model, until, .. }, at)]
            if name == "router" && model == MODEL && until - at == default_lock),
        "{learned:?}"
    );
    // Never the account as a whole, and never with no end.
    assert_eq!(world.hub.accounts.get("router").unwrap().state, AccountState::Ok);
}

/// The 402 locks learned, each as (its end, how long from when it was learned).
fn spent_locks(world: &World) -> Vec<(i64, i64)> {
    world
        .hub
        .accounts
        .learnings()
        .iter()
        .map(|(_, learned, at)| match learned {
            Learned::Locked { until, .. } => (*until, until - at),
            other => panic!("{other:?}"),
        })
        .collect()
}

/// A 402 lock is not waited for here (it is longer than a short lock), so
/// with nowhere else to go the provider's 402 passes through.
fn short_402_locks(c: &mut pill_gateway::Config) {
    c.rules.spent_lock_ms = 200;
    c.rules.short_lock_ms = 50;
}

fn always_402() -> Standin {
    Standin::start(|_, _| vec![Step::Whole(402, json(), br#"{"error":{"message":"no credits"}}"#.to_vec())])
}

/// B73: a 402 after the last one's lock has ended locks for longer: its own
/// count, apart from 429s'.
#[test]
fn a_402_again_after_its_lock_ended_locks_for_longer() {
    let provider = always_402();
    let world = World::start(vec![account("a", "messages", provider.addr)], short_402_locks);
    let token = world.thread(1);
    run(async {
        assert_eq!(ask_messages(world.addr, &token, false).await.status, 402);
        tokio::time::sleep(ms(300)).await;
        assert_eq!(ask_messages(world.addr, &token, false).await.status, 402);
    });
    assert_eq!(provider.seen().len(), 2);
    let lengths: Vec<i64> = spent_locks(&world).iter().map(|(_, len)| *len).collect();
    assert_eq!(lengths, [200, 400]);
}

/// B73: an answer served between two 402s starts their count again.
#[test]
fn a_402_after_the_model_was_served_starts_its_count_again() {
    let provider = Standin::start(|_, number| {
        if number == 1 {
            messages_whole()
        } else {
            vec![Step::Whole(402, json(), br#"{"error":{"message":"no credits"}}"#.to_vec())]
        }
    });
    let world = World::start(vec![account("a", "messages", provider.addr)], short_402_locks);
    let token = world.thread(1);
    run(async {
        assert_eq!(ask_messages(world.addr, &token, false).await.status, 402);
        tokio::time::sleep(ms(300)).await;
        assert_eq!(ask_messages(world.addr, &token, false).await.status, 200);
        assert_eq!(ask_messages(world.addr, &token, false).await.status, 402);
    });
    assert_eq!(provider.seen().len(), 3);
    let lengths: Vec<i64> = spent_locks(&world).iter().map(|(_, len)| *len).collect();
    assert_eq!(lengths, [200, 200]);
}

/// B73: two requests in flight that both come back 402 set one lock, not
/// one longer than the other.
#[test]
fn two_402s_in_flight_at_once_set_one_lock() {
    let provider = Standin::start(|_, _| {
        vec![
            Step::Sleep(150),
            Step::Whole(402, json(), br#"{"error":{"message":"no credits"}}"#.to_vec()),
        ]
    });
    // The lock is timed from when the request was sent, so it is longer
    // here than the provider takes to answer: neither request waits for it.
    let world = World::start(vec![account("a", "messages", provider.addr)], |c| {
        c.rules.spent_lock_ms = 1_000;
        c.rules.short_lock_ms = 50;
    });
    let (one, two) = (world.thread(1), world.thread(2));
    let (first, second) = run(async {
        tokio::join!(ask_messages(world.addr, &one, false), ask_messages(world.addr, &two, false))
    });
    assert_eq!((first.status, second.status), (402, 402));
    assert_eq!(provider.seen().len(), 2);
    let locks = spent_locks(&world);
    assert!(!locks.is_empty());
    // Every lock learned ends at the same time (one learned again only
    // where the hub did not hold it yet), and that is the first count's.
    let until = locks[0].0;
    assert!(locks.iter().all(|(u, _)| *u == until), "{locks:?}");
    assert_eq!(locks.iter().map(|(_, len)| *len).max(), Some(1_000), "{locks:?}");
}

/// Every lock learned, each as (how long from when it was learned, the
/// status that set it).
fn lock_lengths(world: &World) -> Vec<(i64, u16)> {
    world
        .hub
        .accounts
        .learnings()
        .iter()
        .map(|(_, learned, at)| match learned {
            Learned::Locked { until, cause, .. } => {
                let status = [402, 429]
                    .into_iter()
                    .find(|s| cause.contains(&s.to_string()))
                    .unwrap_or_else(|| panic!("{cause}"));
                (until - at, status)
            }
            other => panic!("{other:?}"),
        })
        .collect()
}

/// The gateway answered itself: the account is locked and there is
/// nowhere else to go.
fn assert_no_room(reply: &Reply) {
    assert_eq!(reply.status, 503, "{}", reply.text());
    assert_eq!(reply.header("x-pill-origin"), Some("gateway"));
    assert_eq!(reply.json()["error"]["code"], "no_room");
}

/// B73: a 429 with no time does not count toward a 402's lock. After the
/// 429's lock has ended, the first 402 locks for the first 402 step, not
/// the second.
#[test]
fn a_402_after_an_untimed_429_locks_for_the_first_402_step() {
    let provider = Standin::start(|_, number| {
        if number == 0 {
            vec![Step::Whole(429, vec![], b"busy".to_vec())]
        } else {
            vec![Step::Whole(
                402,
                json(),
                br#"{"error":{"message":"no credits"}}"#.to_vec(),
            )]
        }
    });
    // Both locks are longer than a short lock, so neither is waited for
    // and each refusal passes through.
    let world = World::start(vec![account("a", "messages", provider.addr)], |c| {
        short_402_locks(c);
        c.rules.untimed_lock_ms = 300;
    });
    let token = world.thread(1);
    run(async {
        assert_eq!(ask_messages(world.addr, &token, false).await.status, 429);
        tokio::time::sleep(ms(400)).await;
        assert_eq!(ask_messages(world.addr, &token, false).await.status, 402);
    });
    assert_eq!(provider.seen().len(), 2);
    // The 429's lock, then the 402's: its first step, 200, not 400.
    assert_eq!(lock_lengths(&world), [(300, 429), (200, 402)]);
}

/// B73: the other way round, a 402 does not count toward an untimed 429's
/// lock, and a 429 between two 402s does not start the 402s' count again.
#[test]
fn an_untimed_429_after_a_402_locks_for_the_first_429_step() {
    let provider = Standin::start(|_, number| {
        if number == 1 {
            vec![Step::Whole(429, vec![], b"busy".to_vec())]
        } else {
            vec![Step::Whole(
                402,
                json(),
                br#"{"error":{"message":"no credits"}}"#.to_vec(),
            )]
        }
    });
    let world = World::start(vec![account("a", "messages", provider.addr)], |c| {
        short_402_locks(c);
        c.rules.untimed_lock_ms = 200;
    });
    let token = world.thread(1);
    run(async {
        assert_eq!(ask_messages(world.addr, &token, false).await.status, 402);
        tokio::time::sleep(ms(300)).await;
        assert_eq!(ask_messages(world.addr, &token, false).await.status, 429);
        tokio::time::sleep(ms(300)).await;
        assert_eq!(ask_messages(world.addr, &token, false).await.status, 402);
    });
    assert_eq!(provider.seen().len(), 3);
    // The 402's first step, the 429's first step, then the 402's second.
    assert_eq!(lock_lengths(&world), [(200, 402), (200, 429), (400, 402)]);
}

/// B73: when the hub no longer holds a 402's lock (a passing key test lifts
/// it) and a 402 comes back while the gateway's lock is still on, the same
/// lock is learned again: same end, the count not grown. The next 402
/// after that lock ends is the second step, not the third.
#[test]
fn a_402_after_its_lock_was_lifted_learns_the_same_lock_again() {
    let provider = always_402();
    let world = World::start(vec![account("a", "messages", provider.addr)], |c| {
        c.rules.spent_lock_ms = 500;
        c.rules.short_lock_ms = 50;
    });
    let token = world.thread(1);
    run(async {
        assert_eq!(ask_messages(world.addr, &token, false).await.status, 402);
        // Locked: the gateway answers itself.
        assert_no_room(&ask_messages(world.addr, &token, false).await);
        assert_eq!(provider.seen().len(), 1);
        // Learned again later than the first, so its length from then is
        // shorter, whatever the clock's grain.
        tokio::time::sleep(ms(10)).await;
        world.hub.accounts.change("a", |a| a.locks.clear());
        // Lifted: sent again, and refused again while the first lock is on.
        assert_eq!(ask_messages(world.addr, &token, false).await.status, 402);
        assert_eq!(provider.seen().len(), 2);
        // Held again: the gateway answers itself.
        assert_no_room(&ask_messages(world.addr, &token, false).await);
        // Once the lock has ended, one more 402.
        tokio::time::sleep(ms(550)).await;
        assert_eq!(ask_messages(world.addr, &token, false).await.status, 402);
    });
    assert_eq!(provider.seen().len(), 3);
    let locks = spent_locks(&world);
    assert_eq!(locks.len(), 3, "{locks:?}");
    let (first, again, next) = (locks[0], locks[1], locks[2]);
    assert_eq!(first.1, 500);
    // The same end, so shorter from when it was learned again; not doubled.
    assert_eq!(again.0, first.0, "{locks:?}");
    assert!(again.1 <= 490, "{locks:?}");
    // The count did not grow: the second step, not the third.
    assert_eq!(next.1, 1_000, "{locks:?}");
    let held = world.hub.accounts.get("a").unwrap().locks;
    assert!(
        matches!(&held[..], [lock] if lock.model == MODEL && lock.until == next.0),
        "{held:?}"
    );
}

#[test]
fn a_server_error_passes_through_is_not_sent_again_and_marks_the_model_down_when_it_goes_on() {
    let theirs = br#"{"error":{"type":"api_error","message":"something broke on our side"}}"#;
    let provider = Standin::start(move |_, number| {
        if number < 3 {
            vec![Step::Whole(500, json(), theirs.to_vec())]
        } else {
            messages_whole()
        }
    });
    let world = World::start(vec![account("a", "messages", provider.addr)], |_| {});
    let token = world.thread(1);
    run(async {
        let reply = ask_messages(world.addr, &token, false).await;
        assert_eq!(reply.status, 500);
        assert_eq!(reply.body(), theirs);
        assert_eq!(reply.header("x-pill-origin"), Some("provider"));
        assert_eq!(provider.seen().len(), 1, "a server error was sent again");
        world.gateway.flush();
        assert_eq!(world.hub.reports.state_of(MODEL), Some(ModelState::Up));

        // It goes on failing: after three in a row the model is down.
        for _ in 0..2 {
            assert_eq!(ask_messages(world.addr, &token, false).await.status, 500);
        }
        world.gateway.flush();
        assert!(matches!(
            world.hub.reports.state_of(MODEL),
            Some(ModelState::Down { .. })
        ));
        // Down locks nothing: the next request is still sent, and when it is
        // answered the model is up again.
        assert_eq!(ask_messages(world.addr, &token, false).await.status, 200);
        world.gateway.flush();
        assert_eq!(world.hub.reports.state_of(MODEL), Some(ModelState::Up));
    });
    assert!(world.hub.accounts.learnings().is_empty());
    assert_eq!(world.hub.accounts.get("a").unwrap().state, AccountState::Ok);
}

#[test]
fn a_connection_cut_before_any_answer_is_the_providers_fault_and_says_so() {
    let provider = Standin::start(|_, _| vec![Step::Cut]);
    let world = World::start(vec![account("a", "messages", provider.addr)], |_| {});
    let token = world.thread(1);
    let reply = run(ask_messages(world.addr, &token, false));
    assert_eq!(reply.status, 502);
    assert_eq!(reply.header("x-pill-origin"), Some("provider"));
    assert_eq!(reply.json()["error"]["code"], "provider_cut");
    assert!(reply.json()["error"]["message"]
        .as_str()
        .unwrap()
        .starts_with("pill.dev gateway, about the provider: "));
    assert_eq!(provider.seen().len(), 1);
    assert_eq!(world.records(1)[0].ended, Ended::Cut);
    assert!(world.hub.accounts.learnings().is_empty());
}

#[test]
fn a_connection_cut_in_the_middle_of_an_answer_breaks_the_callers_off_too() {
    let provider = Standin::start(|_, _| {
        vec![
            Step::Head(200, event_stream()),
            Step::Piece(tick()),
            Step::Sleep(150),
            Step::Cut,
        ]
    });
    let world = World::start(vec![account("a", "messages", provider.addr)], |_| {});
    let token = world.thread(1);
    let reply = run(ask_messages(world.addr, &token, true));
    assert_eq!(reply.status, 200);
    assert!(reply.body().starts_with(&tick()));
    assert_eq!(
        last_event(&reply)["error"]["code"],
        "provider_cut",
        "{}",
        reply.text()
    );
    assert_eq!(last_event(&reply)["error"]["origin"], "provider");
    assert!(reply.broken, "a cut answer ended as if it were whole");
    assert_eq!(provider.seen().len(), 1);
    assert_eq!(world.records(1)[0].ended, Ended::Cut);
}

#[test]
fn an_address_nobody_answers_at_is_the_providers_fault_and_marks_the_model_down() {
    // A port nobody answers at, held so no other test can take it.
    let gone = Held::port();
    let world = World::start(vec![account("a", "messages", gone.addr())], |_| {});
    let token = world.thread(1);
    run(async {
        for _ in 0..3 {
            let reply = ask_messages(world.addr, &token, false).await;
            assert_eq!(reply.status, 502);
            assert_eq!(reply.header("x-pill-origin"), Some("provider"));
            assert_eq!(reply.json()["error"]["code"], "provider_unreachable");
        }
    });
    world.gateway.flush();
    assert!(matches!(
        world.hub.reports.state_of(MODEL),
        Some(ModelState::Down { .. })
    ));
    assert_eq!(world.records(3)[0].ended, Ended::Unreachable);
    assert!(world.hub.accounts.learnings().is_empty());
}

/// The one program every request goes through stops, stays stopped for a
/// long time, and comes back where it was.
#[test]
fn an_address_that_refuses_for_a_long_time_and_comes_back_is_served_again_with_nothing_restarted() {
    let provider = Standin::start(|_, _| messages_whole());
    let at = provider.addr;
    let world = World::start(vec![account("a", "messages", at)], |_| {});
    let token = world.thread(1);
    run(async {
        // It works, and the gateway keeps a connection to it.
        assert_eq!(ask_messages(world.addr, &token, false).await.status, 200);

        // Its port held while it refuses: no other test takes it meanwhile.
        provider.stop();
        let held = Held::at(at);
        tokio::time::sleep(ms(50)).await;

        // Down, for a long time as requests go: every caller is told at
        // once, and told what is wrong and whose it is.
        let began = std::time::Instant::now();
        let mut asked = 0;
        while began.elapsed() < ms(1_500) {
            let reply = ask_messages(world.addr, &token, false).await;
            asked += 1;
            assert_eq!(reply.status, 502, "{}", reply.text());
            assert_eq!(reply.header("x-pill-origin"), Some("provider"));
            assert_eq!(reply.json()["error"]["code"], "provider_unreachable");
            assert!(
                reply.text().contains("could not be reached"),
                "{}",
                reply.text()
            );
            assert!(
                reply.ended_after < ms(250),
                "told only after {:?}",
                reply.ended_after
            );
            tokio::time::sleep(ms(20)).await;
        }
        assert!(asked > 20);
        world.gateway.flush();
        assert!(matches!(
            world.hub.reports.state_of(MODEL),
            Some(ModelState::Down { .. })
        ));

        // Nothing is held against the account: no lock, no state, and the
        // thread is still on it.
        assert!(world.hub.accounts.learnings().is_empty());
        let account = world.hub.accounts.get("a").unwrap();
        assert_eq!(account.state, AccountState::Ok);
        assert!(account.locks.is_empty());
        assert_eq!(world.hub.accounts.bindings().len(), 1);

        // It comes back. The first request after that goes through.
        let back = Standin::start_held(held, |_, _| messages_whole());
        let reply = ask_messages(world.addr, &token, false).await;
        assert_eq!(reply.status, 200, "{}", reply.text());
        assert_eq!(back.seen().len(), 1);
        world.gateway.flush();
        assert_eq!(world.hub.reports.state_of(MODEL), Some(ModelState::Up));
    });
    // Nobody restarted anything.
    let snapshot = world.gateway.snapshot();
    assert_eq!(snapshot.workers_replaced, 0);
    assert!(snapshot.ok);
}

#[test]
fn while_one_address_is_not_answering_another_account_serves_and_it_is_taken_again_when_it_answers()
{
    let a = Standin::start(|_, _| messages_whole());
    let b = Standin::start(|_, _| messages_whole());
    let at = a.addr;
    let world = World::start(
        vec![
            account("a", "messages", at),
            account("b", "messages", b.addr),
        ],
        |config| config.rules.retry_down_ms = 300,
    );
    let (one, two) = (world.thread(1), world.thread(2));
    run(async {
        // One thread on each.
        assert_eq!(ask_messages(world.addr, &one, false).await.status, 200);
        assert_eq!(ask_messages(world.addr, &two, false).await.status, 200);
        assert_eq!((a.seen().len(), b.seen().len()), (1, 1));

        // Its port held while it refuses: no other test takes it meanwhile.
        a.stop();
        let held = Held::at(at);
        tokio::time::sleep(ms(50)).await;

        // Until the address is known not to answer, a failed request is
        // not sent anywhere else.
        for _ in 0..2 {
            let reply = ask_messages(world.addr, &one, false).await;
            assert_eq!(reply.status, 502);
            assert_eq!(reply.json()["error"]["code"], "provider_unreachable");
        }
        assert_eq!(b.seen().len(), 1);
        // Once it is known, a request that never reached it goes to the
        // other account, and the thread moves there.
        let reply = ask_messages(world.addr, &one, false).await;
        assert_eq!(reply.status, 200, "{}", reply.text());
        assert_eq!(b.seen().len(), 2);
        let moved = world.hub.accounts.bindings().into_iter().last().unwrap();
        assert_eq!(moved.thread, thread_id(1));
        assert_eq!(
            (moved.account.as_str(), moved.from.as_deref()),
            ("b", Some("a"))
        );
        assert_eq!(moved.why, Why::Unreachable);
        let record = world.records(5).pop().unwrap();
        assert_eq!(
            (record.attempts, record.moved_from.as_deref()),
            (2, Some("a"))
        );

        // A new thread passes the silent address over.
        let three = world.thread(3);
        assert_eq!(ask_messages(world.addr, &three, false).await.status, 200);
        assert_eq!(b.seen().len(), 3);
        // The model was up throughout: another account answered.
        world.gateway.flush();
        assert_eq!(world.hub.reports.state_of(MODEL), Some(ModelState::Up));
        assert!(world.hub.accounts.learnings().is_empty());

        // It comes back. Within the set time one request is sent to it,
        // and from then on it is an account like any other.
        let back = Standin::start_held(held, |_, _| messages_whole());
        tokio::time::sleep(ms(350)).await;
        let four = world.thread(4);
        assert_eq!(ask_messages(world.addr, &four, false).await.status, 200);
        assert_eq!(
            back.seen().len(),
            1,
            "the account that came back was not taken again"
        );
        let five = world.thread(5);
        assert_eq!(ask_messages(world.addr, &five, false).await.status, 200);
    });
}

#[test]
fn a_refused_key_marks_the_account_and_the_thread_moves() {
    let refusing =
        Standin::start(|_, _| vec![Step::Whole(401, json(), br#"{"error":"bad key"}"#.to_vec())]);
    let fine = Standin::start(|_, _| messages_whole());
    let world = World::start(
        vec![
            account("a", "messages", refusing.addr),
            account("b", "messages", fine.addr),
        ],
        |_| {},
    );
    let token = world.thread(1);
    let reply = run(ask_messages(world.addr, &token, false));
    assert_eq!(reply.status, 200);
    assert_eq!((refusing.seen().len(), fine.seen().len()), (1, 1));
    let account = world.hub.accounts.get("a").unwrap();
    assert_eq!(account.state, AccountState::SignIn);
    let bindings = world.hub.accounts.bindings();
    assert_eq!(
        (
            bindings[1].account.as_str(),
            bindings[1].from.as_deref(),
            &bindings[1].why
        ),
        ("b", Some("a"), &Why::SignIn)
    );
}

#[test]
fn a_refused_key_with_nowhere_to_go_passes_through_and_the_model_says_sign_in() {
    let theirs = br#"{"error":"bad key"}"#;
    let provider = Standin::start(move |_, _| vec![Step::Whole(401, json(), theirs.to_vec())]);
    let world = World::start(vec![account("a", "messages", provider.addr)], |_| {});
    let token = world.thread(1);
    run(async {
        let first = ask_messages(world.addr, &token, false).await;
        assert_eq!(first.status, 401);
        assert_eq!(first.body(), theirs);
        assert_eq!(first.header("x-pill-origin"), Some("provider"));
        let second = ask_messages(world.addr, &token, false).await;
        assert_eq!(second.status, 503);
        assert!(second.json()["error"]["message"]
            .as_str()
            .unwrap()
            .contains("signing in again"));
    });
    assert_eq!(provider.seen().len(), 1);
    world.gateway.flush();
    assert_eq!(world.hub.reports.state_of(MODEL), Some(ModelState::SignIn));
}
