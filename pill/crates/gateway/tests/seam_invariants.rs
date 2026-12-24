//! The seams a request crosses between its arrival and its record, held
//! to what they promise whatever happens at them, over the real gateway, a
//! hub held in memory and the stand-in provider.
//!
//! - Failover and usage: a failure before anything of an answer reached
//!   the caller goes to another account, and the request is recorded once,
//!   with the sizes of the answer that served it alone. Once a stream has
//!   passed anything on, a cut, a clean end short of its last event or a
//!   silence never goes to another account: nothing passed on is sent
//!   twice, the second account is asked nothing, and the request is
//!   recorded once.
//! - Cancellation: a caller that leaves while its request waits out a short
//!   lock, waits behind a trial's canary, is the canary itself, has its
//!   opening held back, or is being streamed to, leaves nothing counted in
//!   flight, under way or held; a canary's caller that leaves frees its
//!   slot at once for the request waiting behind it; and every request
//!   that left is recorded exactly once.

mod common;

use std::net::SocketAddr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use common::*;
use pill_gateway::hub::{Ended, ModelState, RequestRecord};
use pill_gateway::Config;
use pill_proto::ModelLock;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

fn ms(n: u64) -> Duration {
    Duration::from_millis(n)
}

/// Every byte a script sends in its pieces.
fn sent(steps: &[Step]) -> Vec<u8> {
    steps
        .iter()
        .flat_map(|step| match step {
            Step::Piece(bytes) => bytes.clone(),
            _ => Vec::new(),
        })
        .collect()
}

/// How often `needle` is found in `hay`.
fn count(hay: &[u8], needle: &[u8]) -> usize {
    hay.windows(needle.len()).filter(|w| *w == needle).count()
}

/// When the caller had `marker` whole, counted from when it asked.
fn arrived_at(reply: &Reply, marker: &[u8]) -> Option<Duration> {
    let mut got = Vec::new();
    for (at, bytes) in &reply.pieces {
        got.extend_from_slice(bytes);
        if count(&got, marker) > 0 {
            return Some(*at);
        }
    }
    None
}

/// Opens a connection and sends a model request on it, then reads
/// nothing: the caller decides when to go away, by dropping it.
async fn open(addr: SocketAddr, token: &str, stream: bool) -> TcpStream {
    let mut caller = TcpStream::connect(addr).await.unwrap();
    let _ = caller.set_nodelay(true);
    caller
        .write_all(&raw_post("/v1/messages", token, &messages_body(MODEL, stream)))
        .await
        .unwrap();
    caller
}

/// Whether nothing at all reached a caller for `ms`.
async fn nothing_for(caller: &mut TcpStream, ms: u64) -> bool {
    let mut byte = [0u8; 1];
    tokio::time::timeout(Duration::from_millis(ms), caller.read(&mut byte))
        .await
        .is_err()
}

/// Nothing in flight, under way or held, now.
fn idle(world: &World) -> bool {
    let now = world.gateway.snapshot();
    now.in_flight == 0 && now.answers_under_way == 0 && now.held_now == 0
}

fn in_flight(world: &World) -> usize {
    world.gateway.snapshot().in_flight
}

/// Waits for the gateway to have nothing in flight, then for its ledger
/// to hand the hub every record: exactly `expected` of them, none dropped
/// on the way, none given twice.
fn settled(world: &World, expected: usize) -> Vec<RequestRecord> {
    let until = Instant::now() + Duration::from_secs(5);
    while !idle(world) {
        assert!(Instant::now() < until, "left in flight: {:?}", world.gateway.snapshot());
        std::thread::sleep(ms(5));
    }
    world.records(expected);
    // Once more: everything noted by now is written.
    world.gateway.flush();
    let records = world.hub.usage.records();
    assert_eq!(records.len(), expected, "{records:#?}");
    assert_eq!(world.gateway.snapshot().notes_dropped, 0, "a record was dropped");
    assert_eq!(*world.hub.usage.lost.lock().unwrap(), 0, "a record was lost");
    assert_eq!(*world.hub.usage.given_twice.lock().unwrap(), 0, "a record was given twice");
    records
}

/// The records of one thread's requests.
fn of_thread(records: &[RequestRecord], n: u32) -> Vec<&RequestRecord> {
    records.iter().filter(|r| r.thread.as_ref() == Some(&thread_id(n))).collect()
}

// --------------------------------------------- failover and usage, counted

/// A failure before anything was said: an answer with no usage of its own
/// that could be counted with the next one's.
fn opening_that_says_nothing() -> Vec<u8> {
    event(
        "message_start",
        r#"{"type":"message_start","message":{"id":"m0","content":[],"usage":{"input_tokens":3333,"output_tokens":0}}}"#,
    )
}

/// Account "a" fails before any byte of an answer reached the caller (a
/// 503, a stream cut before it said anything, a stream that ended having
/// said nothing) and "b" serves. The caller gets "b"'s stream byte for
/// byte and nothing of "a"'s; each account is asked once; the gateway
/// began one request; and the usage sink holds exactly one record of it:
/// two attempts, served by "b", moved from "a", with "b"'s sizes alone.
#[test]
fn a_failure_before_the_answer_began_goes_to_another_account_and_is_recorded_once() {
    let failures: Vec<(&str, Vec<Step>)> = vec![
        ("a 503", vec![Step::Whole(503, json(), br#"{"error":{"message":"overloaded"}}"#.to_vec())]),
        (
            "a cut before anything was said",
            vec![
                Step::Head(200, event_stream()),
                Step::Piece(opening_that_says_nothing()),
                Step::Sleep(50),
                Step::Cut,
            ],
        ),
        (
            "an end before anything was said",
            vec![
                Step::Head(200, event_stream()),
                Step::Piece(opening_that_says_nothing()),
                Step::Piece(event("message_stop", r#"{"type":"message_stop"}"#)),
                Step::End,
            ],
        ),
    ];
    for (what, steps) in failures {
        let a = Standin::start(move |_, _| steps.clone());
        let b = Standin::start(|_, _| messages_stream());
        let world = World::start(
            vec![account("a", "messages", a.addr), account("b", "messages", b.addr)],
            |_| {},
        );
        let token = world.thread(1);
        let reply = run(ask_messages(world.addr, &token, true));
        assert_eq!(reply.status, 200, "{what}: {}", reply.text());
        assert!(!reply.broken, "{what}");
        assert_eq!(reply.body(), sent(&messages_stream()), "{what}: each byte of b's once, none of a's");
        assert_eq!((a.seen().len(), b.seen().len()), (1, 1), "{what}: each asked once");
        assert_eq!(world.gateway.snapshot().requests, 1, "{what}");

        let records = settled(&world, 1);
        let record = &records[0];
        assert_eq!((record.status, record.ended, record.attempts), (200, Ended::Done, 2), "{what}");
        assert_eq!(record.account.as_deref(), Some("b"), "{what}");
        assert_eq!(record.moved_from.as_deref(), Some("a"), "{what}");
        assert!(record.streamed, "{what}");
        assert_eq!((record.sizes.input, record.sizes.output), (Some(12), Some(9)), "{what}: b's usage alone");
        assert_eq!(record.bytes_out, sent(&messages_stream()).len() as u64, "{what}");
    }
}

#[derive(Clone, Copy, Debug)]
enum Wire {
    Messages,
    Responses,
}

impl Wire {
    fn account_format(self) -> &'static str {
        match self {
            Wire::Messages => "messages",
            Wire::Responses => "responses",
        }
    }

    async fn ask(self, addr: SocketAddr, token: &str) -> Reply {
        match self {
            Wire::Messages => ask_messages(addr, token, true).await,
            Wire::Responses => ask_responses(addr, token, true).await,
        }
    }

    /// The first event of a stream, which says nothing yet.
    fn opening(self) -> Vec<u8> {
        match self {
            Wire::Messages => event(
                "message_start",
                r#"{"type":"message_start","message":{"id":"m7","content":[],"usage":{"input_tokens":7,"output_tokens":1}}}"#,
            ),
            Wire::Responses => event("response.created", r#"{"type":"response.created","response":{"id":"r7"}}"#),
        }
    }

    /// Something said: the stream is the caller's from here.
    fn said(self) -> Vec<u8> {
        match self {
            Wire::Messages => event(
                "content_block_delta",
                r#"{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"half an ans"}}"#,
            ),
            Wire::Responses => event(
                "response.output_text.delta",
                r#"{"type":"response.output_text.delta","delta":"half an ans"}"#,
            ),
        }
    }

    fn good(self) -> Vec<Step> {
        match self {
            Wire::Messages => messages_stream(),
            Wire::Responses => responses_stream(),
        }
    }
}

/// How a stream that had begun went wrong.
#[derive(Clone, Copy, Debug)]
enum Break {
    /// Its connection was cut.
    Cut,
    /// It ended cleanly, short of its last event.
    Short,
    /// It went silent.
    Silent,
}

/// A stream that has passed something on to the caller (its opening and
/// one piece of text, then a pause the caller sees through) and is then
/// cut, ended short or goes silent, in each format, while a second account
/// could serve. Nothing is sent to the second account; the caller gets
/// every byte that was passed on exactly once, followed only by the
/// gateway's own error event, and the answer is broken off; and the usage
/// sink holds exactly one record: one attempt, on "a", with "a"'s sizes.
#[test]
fn a_stream_that_began_and_then_broke_is_never_sent_again_nor_counted_twice() {
    for wire in [Wire::Messages, Wire::Responses] {
        for how in [Break::Cut, Break::Short, Break::Silent] {
            let what = format!("{wire:?} {how:?}");
            let mut steps = vec![
                Step::Head(200, event_stream()),
                Step::Piece(wire.opening()),
                Step::Piece(wire.said()),
                Step::Sleep(200),
            ];
            steps.push(match how {
                Break::Cut => Step::Cut,
                Break::Short => Step::End,
                Break::Silent => Step::Hang,
            });
            let passed = sent(&steps);
            let a = Standin::start(move |_, _| steps.clone());
            let b = Standin::start(move |_, _| wire.good());
            let world = World::start(
                vec![
                    account("a", wire.account_format(), a.addr),
                    account("b", wire.account_format(), b.addr),
                ],
                |config: &mut Config| {
                    short_waits(config, 3_000);
                    config.waits.silence_ms = 600;
                    config.waits.keep_alive_ms = 100;
                },
            );
            let token = world.thread(1);
            let reply = run(wire.ask(world.addr, &token));
            let body = reply.body();
            assert_eq!(reply.status, 200, "{what}: {}", reply.text());
            assert!(body.starts_with(&passed), "{what}: {}", reply.text());
            assert_eq!(count(&body, b"half an ans"), 1, "{what}: {}", reply.text());
            assert_eq!(count(&body, &wire.opening()), 1, "{what}: {}", reply.text());
            assert_eq!(count(&body, b"nobody's business"), 0, "{what}: b's answer reached the caller");
            let code: &[u8] = if matches!(how, Break::Silent) { b"\"provider_silent\"" } else { b"\"provider_cut\"" };
            assert!(count(&body, code) > 0, "{what}: {}", reply.text());
            assert!(reply.broken, "{what}: half an answer ended as if it were whole");
            // The text reached the caller before the stream broke: it had
            // begun, and was the caller's.
            let said_at = arrived_at(&reply, b"half an ans").expect("the text came");
            assert!(reply.ended_after >= said_at + ms(150), "{what}: {said_at:?} then {:?}", reply.ended_after);
            assert_eq!(a.seen().len(), 1, "{what}: a asked again");
            assert!(b.seen().is_empty(), "{what}: b asked after the answer began");
            assert_eq!(world.gateway.snapshot().requests, 1, "{what}");

            let records = settled(&world, 1);
            let record = &records[0];
            let ended = if matches!(how, Break::Silent) { Ended::Silent } else { Ended::Cut };
            assert_eq!((record.status, record.ended, record.attempts), (200, ended, 1), "{what}");
            assert_eq!(record.account.as_deref(), Some("a"), "{what}");
            assert!(record.moved_from.is_none(), "{what}");
            if matches!(wire, Wire::Messages) {
                assert_eq!(record.sizes.input, Some(7), "{what}: a's usage alone");
            }
        }
    }
}

// ------------------------------------------------- a caller that goes away

/// A caller whose request waits out a short lock on the only account goes
/// away before the lock ends: its request leaves flight at once, never
/// waiting the lock out; nothing is ever sent for it, even once the lock
/// is over; it is recorded once, as the caller's leaving; and the next
/// request, once the lock is over, is served.
#[test]
fn a_caller_that_leaves_while_its_request_waits_out_a_lock_leaves_nothing_in_flight() {
    for stream in [false, true] {
        let provider = Standin::start(|_, _| messages_whole());
        let world = World::start(vec![account("a", "messages", provider.addr)], |_| {});
        let (leaving, next) = (world.thread(1), world.thread(2));
        let lock_ends = Instant::now() + ms(1_000);
        world.hub.accounts.change("a", |a| {
            a.locks = vec![ModelLock { model: MODEL.into(), until: now_ms() + 1_000 }];
        });
        run(async {
            let mut caller = open(world.addr, &leaving, stream).await;
            assert!(within(1_000, || in_flight(&world) == 1).await, "{stream}: {:?}", world.gateway.snapshot());
            assert!(nothing_for(&mut caller, 150).await, "{stream}: answered while locked");
            assert!(provider.seen().is_empty(), "{stream}: sent while locked");
            drop(caller);
            let left = Instant::now();
            assert!(within(500, || idle(&world)).await, "{stream}: {:?}", world.gateway.snapshot());
            assert!(Instant::now() < lock_ends, "{stream}: only let go once the lock was over ({:?})", left.elapsed());
            // Nothing is sent for it once the lock is over.
            let until_after = lock_ends.saturating_duration_since(Instant::now()) + ms(300);
            assert!(
                !within(until_after.as_millis() as u64, || !provider.seen().is_empty()).await,
                "{stream}: sent for a caller that had left"
            );
            assert_eq!(ask_messages(world.addr, &next, false).await.status, 200, "{stream}");
        });
        let records = settled(&world, 2);
        let gone = of_thread(&records, 1);
        assert_eq!(gone.len(), 1, "{stream}: {records:#?}");
        assert_eq!((gone[0].ended, gone[0].status, gone[0].attempts), (Ended::CallerLeft, 0, 0), "{stream}");
        let served = of_thread(&records, 2);
        assert_eq!((served.len(), served[0].ended), (1, Ended::Done), "{stream}");
        assert_eq!(provider.seen().len(), 1, "{stream}: only the next request was sent");
    }
}

/// How long a canary may be out with no word with the default waits: half
/// the 300 s first-byte wait, at most 60 s (relay `failover_first_byte`).
const CANARY_DUE: Duration = Duration::from_secs(60);

fn quick_probes(config: &mut Config) {
    config.rules.probe_down_ms = 40;
    config.rules.probe_down_max_ms = 320;
    config.rules.probe_timeout_ms = 500;
}

fn state(world: &World) -> Option<ModelState> {
    world.gateway.flush();
    world.hub.reports.state_of(MODEL)
}

/// The `POST`s a stand-in was sent: real requests, not probes.
fn sends(provider: &Standin) -> usize {
    provider.seen().iter().filter(|seen| seen.method == "POST").count()
}

/// An account a probe lifted is on trial: its first request (the canary)
/// goes alone and every other waits for its word. A request waiting
/// behind the canary whose caller leaves is let go and lets nothing else
/// go. The canary's own caller leaving, its answer not yet begun, frees
/// its slot at once: the request still waiting goes promptly, long before
/// the canary's due time, as the next canary, and is served. Nothing is
/// left in flight, and each request that left is recorded exactly once.
#[test]
fn callers_that_leave_a_trial_free_the_canary_slot_and_leave_nothing_in_flight() {
    // Its sends fail three times (down), then the first canary is never
    // answered, then every send is served.
    let posts = Arc::new(AtomicUsize::new(0));
    let provider = Standin::start(move |seen, _| {
        if seen.method == "GET" {
            return vec![Step::Whole(200, json(), br#"{"data":[]}"#.to_vec())];
        }
        match posts.fetch_add(1, Ordering::SeqCst) {
            0..=2 => vec![Step::Whole(503, json(), br#"{"error":{"message":"overloaded"}}"#.to_vec())],
            3 => vec![Step::Hang],
            _ => messages_whole(),
        }
    });
    let world = World::start(vec![account("a", "messages", provider.addr)], quick_probes);
    let (down, canary, gives_up, waits) = (world.thread(1), world.thread(2), world.thread(3), world.thread(4));
    let addr = world.addr;
    run(async {
        for _ in 0..3 {
            assert_eq!(ask_messages(addr, &down, false).await.status, 503);
        }
        assert!(matches!(state(&world), Some(ModelState::Down { .. })), "{:?}", state(&world));
        // A probe lifts it: on trial.
        assert!(within(3_000, || state(&world) == Some(ModelState::Up)).await, "{:?}", state(&world));

        // The canary goes, and is not answered.
        let canary_caller = open(addr, &canary, false).await;
        assert!(within(2_000, || sends(&provider) == 4).await, "the canary was not sent");
        // Two more wait for its word.
        let leaving = open(addr, &gives_up, false).await;
        assert!(within(1_000, || in_flight(&world) == 2).await, "{:?}", world.gateway.snapshot());
        let waiting = tokio::spawn(async move { ask_messages(addr, &waits, false).await });
        assert!(within(1_000, || in_flight(&world) == 3).await, "{:?}", world.gateway.snapshot());
        assert!(!within(250, || sends(&provider) > 4).await, "sent while the canary was out");

        // One that waits leaves: counted out at once, and nothing goes.
        drop(leaving);
        assert!(within(1_000, || in_flight(&world) == 2).await, "{:?}", world.gateway.snapshot());
        assert_eq!(sends(&provider), 4, "a waiter's leaving let one go while the canary was out");

        // The canary's caller leaves: the one still waiting goes at once,
        // not at the canary's due time. That is `CANARY_DUE` off (the
        // relay's `failover_first_byte` with the default waits), so a bound
        // of a quarter of it tells the two apart however slow the runner.
        drop(canary_caller);
        let dropped = Instant::now();
        let bound = CANARY_DUE / 4;
        assert!(within(bound.as_millis() as u64, || sends(&provider) == 5).await, "the canary's slot was never freed");
        let admitted_after = dropped.elapsed();
        assert!(admitted_after < bound, "admitted only after {admitted_after:?}, near the canary's due time {CANARY_DUE:?}");
        let reply = waiting.await.unwrap();
        assert_eq!(reply.status, 200, "{}", reply.text());
        assert!(within(1_000, || provider.left().len() == 1).await, "the canary's send was left open");
        assert!(within(1_000, || idle(&world)).await, "{:?}", world.gateway.snapshot());
    });
    // Three that put it down, the canary, the one that left, the one served.
    let records = settled(&world, 6);
    let gone = of_thread(&records, 2);
    assert_eq!(gone.len(), 1, "the canary: {records:#?}");
    assert_eq!((gone[0].ended, gone[0].status, gone[0].attempts), (Ended::CallerLeft, 0, 1));
    assert_eq!(gone[0].account.as_deref(), Some("a"));
    let gone = of_thread(&records, 3);
    assert_eq!(gone.len(), 1, "the waiter that left: {records:#?}");
    assert_eq!((gone[0].ended, gone[0].status, gone[0].attempts), (Ended::CallerLeft, 0, 0));
    let served = of_thread(&records, 4);
    assert_eq!(served.len(), 1, "the waiter served: {records:#?}");
    assert_eq!((served[0].ended, served[0].status, served[0].attempts), (Ended::Done, 200, 1));
    assert!(served[0].waited_ms >= 200, "it went without waiting for the canary: {:?}", served[0]);
    assert_eq!(sends(&provider), 5, "each request sent at most once");
}

/// Callers that leave a streamed answer: one while its opening, which has
/// said nothing yet, is held back and nothing has reached it, and three at
/// once in the middle of their answers. The provider is let go each time;
/// nothing is left in flight, under way or held; and each request is
/// recorded exactly once, as the caller's leaving.
#[test]
fn callers_that_leave_a_stream_leave_nothing_in_flight_and_are_recorded_once() {
    let provider = Standin::start(|_, number| match number {
        // An opening of nothing but comments: held back.
        0 => vec![Step::Head(200, event_stream()), Step::Forever(b": ping\n\n".to_vec(), 20)],
        _ => vec![
            Step::Head(200, event_stream()),
            Step::Piece(Wire::Messages.opening()),
            Step::Piece(Wire::Messages.said()),
            Step::Forever(event("ping", r#"{"type":"ping"}"#), 20),
        ],
    });
    let world = World::start(vec![account("a", "messages", provider.addr)], |_| {});
    let tokens: Vec<String> = (1..=4).map(|n| world.thread(n)).collect();
    let addr = world.addr;
    run(async {
        let mut held_back = open(addr, &tokens[0], true).await;
        assert!(within(2_000, || provider.seen().len() == 1).await, "never sent");
        assert!(nothing_for(&mut held_back, 150).await, "an opening that said nothing was passed on");
        drop(held_back);
        assert!(within(1_000, || provider.left().len() == 1).await, "the provider was left sending");
        assert!(within(1_000, || idle(&world)).await, "{:?}", world.gateway.snapshot());

        let body = messages_body(MODEL, true);
        let leaving: Vec<_> = tokens[1..]
            .iter()
            .cloned()
            .map(|token| {
                let body = body.clone();
                tokio::spawn(async move {
                    hang_up_after(addr, "/v1/messages", &token, &body, "half an ans", 3_000).await
                })
            })
            .collect();
        for caller in leaving {
            let (got, came) = caller.await.unwrap();
            assert!(came, "{got}");
        }
        assert!(within(1_000, || provider.left().len() == 4).await, "the provider was left sending");
        assert!(within(1_000, || idle(&world)).await, "{:?}", world.gateway.snapshot());
    });
    let records = settled(&world, 4);
    let held = of_thread(&records, 1);
    assert_eq!(held.len(), 1, "{records:#?}");
    assert_eq!((held[0].ended, held[0].status), (Ended::CallerLeft, 0));
    for n in 2..=4 {
        let streamed = of_thread(&records, n);
        assert_eq!(streamed.len(), 1, "thread {n}: {records:#?}");
        assert_eq!((streamed[0].ended, streamed[0].status, streamed[0].attempts), (Ended::CallerLeft, 200, 1), "thread {n}");
    }
    assert_eq!(provider.seen().len(), 4, "each request sent once");
}
