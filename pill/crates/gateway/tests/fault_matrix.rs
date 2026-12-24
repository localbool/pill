//! The fault matrix of the harness reliability sweep, at the gateway: each
//! provider fault a harness saw live, played by the stand-in provider, and
//! what reaches the harness through the gateway. Faults already pinned in
//! `providers.rs` (stalls, cuts, 429 with a short or long time, a refused
//! key) are not repeated here.
//!
//! - A content-free HTTP 200 policy refusal, passed on whole.
//! - An empty HTTP 200 stream, asked for once more before anything reaches
//!   the caller, and a 502 empty completion: nothing invented, nothing
//!   learned against the account, the next request served.
//! - A keepalive-only (`: ping`) zombie stream, ended at the silence bound.
//! - A stream that ends without its terminal event (ended as cut, with the
//!   gateway's error event), one that ends cleanly inside an event (cut,
//!   broken off, nothing glued onto its unfinished line), and one whose
//!   JSON is split across several `data:` lines.
//! - An empty HTTP 200 stream on the only account, then a short lock from
//!   another request on it: waited for, and its one more ask still made.
//! - 512 KiB of answer with NUL, ANSI escapes and bytes that are not UTF-8.
//! - A 400 naming invalid assistant tool calls, passed on as the provider's.
//! - A 400 saying "Model rejected the request or context limits" (Lyber's
//!   context overflow, P0-D), named an overflow in each format's words, still
//!   the provider's; an overflow already named, other 400s and other statuses
//!   saying the same words, passed on as they came.
//! - 429/503 whose body says "invalid", with an HTTP-date, an ISO timestamp
//!   or a reset past 300 s for its time.
//! - The link's negative cache of unknown tokens: a thread's token refused
//!   `401 unknown_token` before the hub knew it, then asked again at the
//!   pace a harness retries.
//! - The gateway's own token refusals and `x-should-retry`: `no_token`,
//!   `unknown_token` and `thread_ended` say `false` in every format, so an
//!   SDK that honours it fails at once; `turn_closed` and every other fault
//!   say nothing, so a request racing its turn's opening may still retry.
//!
//! Where `origin/main` leaves a gap, the test says `GAP:` and pins what it
//! does today, so a fix shows up as a deliberate change here.

mod common;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use common::*;
use pill_gateway::hub::{Ended, Fut, Threads, Whose};
use pill_gateway::link::{GatewayLink, HubLink, LinkSettings};
use pill_gateway::memory::{MemoryHub, MemoryThreads};
use pill_gateway::{Config, Gateway};
use pill_proto::AccountState;

fn ms(n: u64) -> Duration {
    Duration::from_millis(n)
}

fn sse(raw: &str) -> Vec<u8> {
    raw.as_bytes().to_vec()
}

/// The refusal a provider streams as a 200: a `redacted_thinking` block,
/// no text at all, `stop_reason: "refusal"`.
fn refusal_stream() -> Vec<u8> {
    let mut out = Vec::new();
    out.extend(event(
        "message_start",
        r#"{"type":"message_start","message":{"id":"msg_r","type":"message","role":"assistant","content":[],"stop_reason":null,"usage":{"input_tokens":10,"output_tokens":0}}}"#,
    ));
    out.extend(event(
        "content_block_start",
        r#"{"type":"content_block_start","index":0,"content_block":{"type":"redacted_thinking","data":"EuYBCkQYAiJA"}}"#,
    ));
    out.extend(event(
        "content_block_stop",
        r#"{"type":"content_block_stop","index":0}"#,
    ));
    out.extend(event(
        "message_delta",
        r#"{"type":"message_delta","delta":{"stop_reason":"refusal","stop_sequence":null},"usage":{"output_tokens":0}}"#,
    ));
    out.extend(event("message_stop", r#"{"type":"message_stop"}"#));
    out
}

/// Asserts nothing was learned against the account and it is fine.
fn account_untouched(world: &World) {
    world.gateway.flush();
    assert!(
        world.hub.accounts.learnings().is_empty(),
        "{:?}",
        world.hub.accounts.learnings()
    );
    assert_eq!(world.hub.accounts.get("a").unwrap().state, AccountState::Ok);
}

#[test]
fn a_content_free_refusal_is_passed_on_whole_and_held_against_nobody() {
    let body = refusal_stream();
    let sent = body.clone();
    let provider = Standin::start(move |_, number| {
        if number == 0 {
            vec![
                Step::Head(200, event_stream()),
                Step::Piece(sent.clone()),
                Step::End,
            ]
        } else {
            messages_stream()
        }
    });
    let world = World::start(vec![account("a", "messages", provider.addr)], |_| {});
    let token = world.thread(1);
    run(async {
        let reply = ask_messages(world.addr, &token, true).await;
        assert_eq!(reply.status, 200);
        assert_eq!(reply.body(), body, "byte for byte: {}", reply.text());
        assert_eq!(reply.header("x-pill-origin"), Some("provider"));
        assert!(!reply.broken);
        assert!(!reply.text().contains("text_delta"));
        let next = ask_messages(world.addr, &token, true).await;
        assert_eq!(next.status, 200);
        assert!(next.text().contains("text_delta"));
    });
    assert_eq!(
        provider.seen().len(),
        2,
        "never sent again behind the caller's back"
    );
    account_untouched(&world);
    assert_eq!(world.records(2)[0].ended, Ended::Done);
}

#[test]
fn an_empty_200_stream_invents_nothing_and_the_next_request_is_served() {
    let provider = Standin::start(|_, number| {
        if number == 0 {
            vec![Step::Head(200, event_stream()), Step::End]
        } else {
            messages_stream()
        }
    });
    let world = World::start(vec![account("a", "messages", provider.addr)], |_| {});
    let token = world.thread(1);
    run(async {
        // The empty stream never reached the caller: before anything of it
        // was passed on, the request was asked of the account once more,
        // and that answer is the caller's, as it came.
        let reply = ask_messages(world.addr, &token, true).await;
        assert_eq!(reply.status, 200, "{}", reply.text());
        assert!(!reply.broken);
        assert!(reply.text().contains("an answer that is nobody's business"), "{}", reply.text());
        assert!(!reply.text().contains("\"origin\""), "nothing of the gateway's own: {}", reply.text());
        let next = ask_messages(world.addr, &token, true).await;
        assert_eq!(next.status, 200);
        assert!(next.text().contains("an answer that is nobody's business"));
    });
    // Asked twice for the first request, once for the next.
    assert_eq!(provider.seen().len(), 3);
    let records = world.records(2);
    assert_eq!((records[0].ended, records[0].attempts), (Ended::Done, 2));
    assert_eq!((records[1].ended, records[1].attempts), (Ended::Done, 1));
    account_untouched(&world);
}

#[test]
fn a_502_empty_completion_passes_through_and_poisons_nothing() {
    let provider = Standin::start(|_, number| {
        if number == 0 {
            vec![Step::Whole(502, vec![], Vec::new())]
        } else {
            messages_whole()
        }
    });
    let world = World::start(vec![account("a", "messages", provider.addr)], |_| {});
    let token = world.thread(1);
    run(async {
        let reply = ask_messages(world.addr, &token, false).await;
        assert_eq!(reply.status, 502);
        assert!(
            reply.body().is_empty(),
            "nothing invented: {}",
            reply.text()
        );
        assert_eq!(reply.header("x-pill-origin"), Some("provider"));
        let next = ask_messages(world.addr, &token, false).await;
        assert_eq!(next.status, 200);
        assert!(next.text().contains("an answer that is nobody's business"));
    });
    assert_eq!(provider.seen().len(), 2, "a 502 was not sent again");
    account_untouched(&world);
}

#[test]
fn a_400_naming_invalid_tool_calls_is_the_providers_and_marks_nothing() {
    let theirs = br#"{"type":"error","error":{"type":"invalid_request_error","message":"Invalid assistant tool calls: messages.3: tool_use ids were found without tool_result blocks immediately after: toolu_01"}}"#;
    let provider = Standin::start(move |_, number| {
        if number == 0 {
            vec![Step::Whole(400, json(), theirs.to_vec())]
        } else {
            messages_whole()
        }
    });
    let world = World::start(vec![account("a", "messages", provider.addr)], |_| {});
    let token = world.thread(1);
    run(async {
        let reply = ask_messages(world.addr, &token, false).await;
        assert_eq!(reply.status, 400);
        assert_eq!(reply.body(), theirs);
        assert_eq!(reply.header("x-pill-origin"), Some("provider"));
        assert_eq!(ask_messages(world.addr, &token, false).await.status, 200);
    });
    assert_eq!(provider.seen().len(), 2);
    account_untouched(&world);
}

/// OSS vector 1: a stream that keeps sending `: ping` comments and never an
/// event. The gateway must not let it hold the caller for the whole request
/// time... or, if it counts the comments as life, it must at least end it at
/// the request's deadline.
#[test]
fn a_keepalive_only_zombie_stream_is_ended_in_bounded_time() {
    let provider = Standin::start(|_, _| {
        vec![
            Step::Head(200, event_stream()),
            Step::Forever(b": ping\n\n".to_vec(), 100),
        ]
    });
    let world = World::start(vec![account("a", "messages", provider.addr)], |c| {
        short_waits(c, 3_000);
        c.waits.silence_ms = 600;
        c.waits.keep_alive_ms = 100;
    });
    let token = world.thread(1);
    let reply = run(ask_messages(world.addr, &token, true));
    // `: ping` comments keep a line open and say nothing: the silence bound
    // (600 ms here) ends the zombie, not the request's whole time (3 s
    // here). Nothing of it had said anything, so nothing was passed on:
    // the caller is told, in its format, that the provider went silent.
    assert_eq!(reply.status, 504, "{}", reply.text());
    assert_eq!(reply.header("x-pill-origin"), Some("provider"));
    assert_eq!(reply.json()["error"]["code"], "provider_silent", "{}", reply.text());
    assert!(
        reply.ended_after >= ms(600) && reply.ended_after < ms(2_000),
        "held for {:?}",
        reply.ended_after
    );
    let ended = world.records(1)[0].ended;
    assert_eq!(ended, Ended::Silent, "ended after {:?}", reply.ended_after);
    assert_eq!(provider.seen().len(), 1, "a silence is not sent again to the same account");
    assert!(world.hub.accounts.learnings().is_empty());
}

/// The same zombie once the answer has begun: its comments do not count as
/// life either, and it is ended at the silence bound, broken off.
#[test]
fn a_keepalive_only_zombie_after_the_answer_began_is_ended_as_silent() {
    let provider = Standin::start(|_, _| {
        vec![
            Step::Head(200, event_stream()),
            Step::Piece(event(
                "content_block_delta",
                r#"{"type":"content_block_delta","delta":{"type":"text_delta","text":"half"}}"#,
            )),
            Step::Forever(b": ping\n\n".to_vec(), 100),
        ]
    });
    let world = World::start(vec![account("a", "messages", provider.addr)], |c| {
        short_waits(c, 3_000);
        c.waits.silence_ms = 600;
        c.waits.keep_alive_ms = 100;
    });
    let token = world.thread(1);
    let reply = run(ask_messages(world.addr, &token, true));
    assert_eq!(reply.status, 200);
    assert!(reply.text().contains("half"));
    assert!(reply.text().contains("provider_silent"), "{}", reply.text());
    assert!(reply.broken, "the zombie is not passed off as a whole answer");
    assert!(
        reply.ended_after >= ms(600) && reply.ended_after < ms(2_000),
        "held for {:?}",
        reply.ended_after
    );
    assert_eq!(world.records(1)[0].ended, Ended::Silent);
}

/// OSS vector 4: a stream that ends cleanly without its terminal event
/// (`message_stop`, `response.completed`). Everything the provider sent is
/// passed on as it came; then, as for a cut, the gateway's own error event
/// says the stream was cut short, and the connection is broken off, so a
/// harness never takes half an answer for a whole one.
#[test]
fn a_stream_without_its_terminal_event_is_passed_on_and_ended_as_cut() {
    let messages = {
        let mut out = event(
            "message_start",
            r#"{"type":"message_start","message":{"id":"m1","usage":{"input_tokens":3,"output_tokens":1}}}"#,
        );
        out.extend(event(
            "content_block_delta",
            r#"{"type":"content_block_delta","delta":{"type":"text_delta","text":"half an ans"}}"#,
        ));
        out
    };
    let responses = {
        let mut out = event(
            "response.created",
            r#"{"type":"response.created","response":{"id":"r1"}}"#,
        );
        out.extend(event(
            "response.output_text.delta",
            r#"{"type":"response.output_text.delta","delta":"half an ans"}"#,
        ));
        out
    };
    let (m, r) = (messages.clone(), responses.clone());
    let provider = Standin::start(move |seen, _| {
        let body = if seen.path.contains("responses") {
            r.clone()
        } else {
            m.clone()
        };
        vec![
            Step::Head(200, event_stream()),
            Step::Piece(body),
            Step::End,
        ]
    });
    let world = World::start(
        vec![
            account("a", "messages", provider.addr),
            account("b", "responses", provider.addr),
        ],
        |_| {},
    );
    let token = world.thread(1);
    run(async {
        let reply = ask_messages(world.addr, &token, true).await;
        assert_eq!(reply.status, 200);
        assert!(reply.body().starts_with(&messages), "{}", reply.text());
        assert!(!reply.text().contains("message_stop"));
        let rest = String::from_utf8_lossy(&reply.body()[messages.len()..]).into_owned();
        assert!(rest.starts_with("event: error\ndata: "), "{rest}");
        assert!(rest.contains("\"provider_cut\""), "{rest}");
        assert!(rest.contains("terminal event"), "{rest}");
        assert!(reply.broken, "half an answer was ended as if it were whole");
        let reply = ask_responses(world.addr, &token, true).await;
        assert_eq!(reply.status, 200);
        assert!(reply.body().starts_with(&responses), "{}", reply.text());
        assert!(!reply.text().contains("response.completed"));
        assert!(reply.text().contains("\"provider_cut\""), "{}", reply.text());
        assert!(reply.broken);
    });
    let records = world.records(2);
    assert_eq!((records[0].ended, records[1].ended), (Ended::Cut, Ended::Cut));
    assert_eq!((records[0].status, records[1].status), (200, 200));
    assert_eq!(provider.seen().len(), 2, "nothing was sent again once the answer had begun");
}

/// P0-B N1: a stream that, once it has begun, closes cleanly in the middle
/// of an event (a line with no end, no blank line after it). Everything the
/// provider sent is passed on as it came and nothing after it: a gateway
/// error event glued onto the unfinished line would be read as part of
/// that event. The connection is broken off, and the request ended as cut.
#[test]
fn a_stream_that_ends_cleanly_inside_an_event_is_broken_off_with_nothing_glued_on() {
    let begun = {
        let mut out = event(
            "message_start",
            r#"{"type":"message_start","message":{"id":"m1","usage":{"input_tokens":3,"output_tokens":1}}}"#,
        );
        out.extend(event(
            "content_block_delta",
            r#"{"type":"content_block_delta","delta":{"type":"text_delta","text":"half an ans"}}"#,
        ));
        out
    };
    let unfinished = sse("event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_de");
    let mut sent = begun.clone();
    sent.extend(&unfinished);
    let (first, rest) = (begun.clone(), unfinished.clone());
    let provider = Standin::start(move |_, _| {
        vec![
            Step::Head(200, event_stream()),
            Step::Piece(first.clone()),
            Step::Sleep(50),
            Step::Piece(rest.clone()),
            Step::End,
        ]
    });
    let world = World::start(vec![account("a", "messages", provider.addr)], |_| {});
    let token = world.thread(1);
    let reply = run(ask_messages(world.addr, &token, true));
    assert_eq!(reply.status, 200);
    assert_eq!(reply.body(), sent, "the provider's bytes and nothing more: {}", reply.text());
    assert!(!reply.text().contains("event: error"), "{}", reply.text());
    assert!(!reply.text().contains("provider_cut"), "{}", reply.text());
    assert!(reply.broken, "half an answer was ended as if it were whole");
    let record = &world.records(1)[0];
    assert_eq!((record.ended, record.status), (Ended::Cut, 200));
    assert_eq!(provider.seen().len(), 1, "nothing was sent again once the answer had begun");
}

/// P0-B N2: the only account's stream says nothing (an empty 200), so the
/// request may ask it once more; meanwhile another thread's request on it
/// is refused with a short 429. The short lock is waited for and the one
/// more ask made, never given up on with a 502 for the empty stream.
#[test]
fn an_empty_200_then_a_short_lock_on_the_same_account_is_waited_for_and_asked_again() {
    let provider = Standin::start(|_, number| match number {
        // The first request's stream: a head, then nothing, then its end.
        0 => vec![Step::Head(200, event_stream()), Step::Sleep(400), Step::End],
        // The other thread's request, while the first is still open.
        1 => vec![Step::Whole(429, vec![("retry-after", "1".into())], b"busy".to_vec())],
        _ => messages_stream(),
    });
    let world = World::start(vec![account("a", "messages", provider.addr)], |_| {});
    let (token, other) = (world.thread(1), world.thread(2));
    let (reply, theirs) = run(async {
        let first = ask_messages(world.addr, &token, true);
        let second = async {
            tokio::time::sleep(ms(100)).await;
            ask_messages(world.addr, &other, true).await
        };
        tokio::join!(first, second)
    });
    assert_eq!(reply.status, 200, "{}", reply.text());
    assert!(!reply.broken);
    assert!(reply.text().contains("an answer that is nobody's business"), "{}", reply.text());
    assert!(!reply.text().contains("\"origin\""), "nothing of the gateway's own: {}", reply.text());
    assert!(reply.ended_after >= ms(900), "the short lock was waited for: {:?}", reply.ended_after);
    assert_eq!(theirs.status, 200, "{}", theirs.text());
    let records = world.records(2);
    let first = records
        .iter()
        .find(|r| r.thread.as_ref() == Some(&thread_id(1)))
        .expect("the first request's record");
    assert_eq!((first.ended, first.attempts), (Ended::Done, 2));
    assert!(first.waited_ms >= 500, "waited {} ms", first.waited_ms);
    // The empty stream, the 429, and one more ask for each request.
    assert_eq!(provider.seen().len(), 4);
}

/// OSS vector 4b: one event whose JSON is split over several `data:` lines
/// (valid SSE: a reader joins them with a newline) is passed on byte for
/// byte, never re-framed.
#[test]
fn an_event_split_across_data_lines_is_passed_on_byte_for_byte() {
    let body = sse(concat!(
        "event: message_start\n",
        "data: {\"type\":\"message_start\",\n",
        "data: \"message\":{\"id\":\"m1\",\"usage\":{\"input_tokens\":1,\"output_tokens\":1}}}\n\n",
        "event: content_block_delta\n",
        "data: {\"type\":\"content_block_delta\",\n",
        "data:  \"delta\":{\"type\":\"text_delta\",\"text\":\"split\"}}\n\n",
        "event: message_stop\n",
        "data: {\"type\":\"message_stop\"}\n\n",
    ));
    let sent = body.clone();
    let provider = Standin::start(move |_, _| {
        vec![
            Step::Head(200, event_stream()),
            Step::Piece(sent.clone()),
            Step::End,
        ]
    });
    let world = World::start(vec![account("a", "messages", provider.addr)], |_| {});
    let token = world.thread(1);
    let reply = run(ask_messages(world.addr, &token, true));
    assert_eq!(reply.status, 200);
    assert_eq!(reply.body(), body, "{}", reply.text());
}

/// 512 KiB of answer with NUL, ANSI escapes, emoji and bytes that are not
/// UTF-8 in its pieces: every byte through, in order.
#[test]
fn a_large_binary_unsafe_stream_is_passed_on_byte_for_byte() {
    let mut text = vec![b'x'; 512 * 1024];
    text.extend_from_slice(b"\x00\x1b[31m\xf0\x9f\xa7\xaa\xff\xfe\"unmatched");
    let mut body = event(
        "message_start",
        r#"{"type":"message_start","message":{"id":"m1"}}"#,
    );
    body.extend(b"event: content_block_delta\ndata: ");
    body.extend(&text);
    body.extend(b"\n\n");
    body.extend(event("message_stop", r#"{"type":"message_stop"}"#));
    let sent = body.clone();
    let provider = Standin::start(move |_, _| {
        let mut steps = vec![Step::Head(200, event_stream())];
        for piece in sent.chunks(64 * 1024) {
            steps.push(Step::Piece(piece.to_vec()));
        }
        steps.push(Step::End);
        steps
    });
    let world = World::start(vec![account("a", "messages", provider.addr)], |_| {});
    let token = world.thread(1);
    let reply = run(ask_messages(world.addr, &token, true));
    assert_eq!(reply.status, 200);
    assert_eq!(reply.body().len(), body.len());
    assert!(reply.body() == body, "the bytes changed on the way");
}

/// OSS vector 6: a 429 whose body says "invalid" and whose time is an
/// HTTP-date, an ISO timestamp, or a reset past 300 s. With nowhere else to
/// go, the provider's answer reaches the caller as it came (status, body,
/// time), the word "invalid" never makes it a permanent refusal of the
/// account, and the gateway answers for the lock after.
#[test]
fn a_429_saying_invalid_with_odd_retry_times_is_passed_on_and_locks_for_a_while() {
    let theirs = br#"{"type":"error","error":{"type":"rate_limit_error","message":"invalid request: rate limited, Usage Limit Reached"}}"#;
    let soon_http_date = httpdate_in(Duration::from_secs(3_600));
    for retry_after in [soon_http_date.as_str(), "2099-01-01T00:00:00Z", "900"] {
        let value = retry_after.to_owned();
        let provider = Standin::start(move |_, _| {
            vec![Step::Whole(
                429,
                vec![
                    ("retry-after", value.clone()),
                    ("content-type", "application/json".into()),
                ],
                theirs.to_vec(),
            )]
        });
        // Short lock waits, so a time it cannot read is not waited out here.
        let world = World::start(vec![account("a", "messages", provider.addr)], |c| {
            c.waits.lock_ms = 300;
            c.rules.untimed_lock_ms = 200;
        });
        let token = world.thread(1);
        run(async {
            let first = ask_messages(world.addr, &token, false).await;
            assert_eq!(first.status, 429, "{retry_after}: {}", first.text());
            assert_eq!(first.body(), theirs, "{retry_after}");
            assert_eq!(first.header("x-pill-origin"), Some("provider"));
            let second = ask_messages(world.addr, &token, false).await;
            // Either the gateway answers for the lock, or (a time it could
            // not read) the provider is asked again: never a 5xx of its own
            // other than no_room, never the account refused for good.
            match second.header("x-pill-origin") {
                Some("gateway") => {
                    assert_eq!(second.status, 503, "{retry_after}");
                    assert_eq!(second.json()["error"]["code"], "no_room");
                }
                _ => assert_eq!(second.status, 429, "{retry_after}"),
            }
            let iso = retry_after.starts_with("2099-");
            let lock_secs: Option<u64> = second.header("retry-after").and_then(|v| v.parse().ok());
            if iso {
                // GAP (pinned, verified on boat): an ISO-8601 time is not
                // read. The 429 is taken as untimed, so the provider is
                // asked again soon, and no lock reaches anywhere near 2099.
                assert!(
                    provider.seen().len() >= 2,
                    "{retry_after}: asked {} time(s)",
                    provider.seen().len()
                );
                assert!(
                    lock_secs.is_none_or(|s| s < 60),
                    "{retry_after}: {lock_secs:?}"
                );
            } else {
                // An HTTP-date and delta-seconds are read: the provider was
                // asked once, and the gateway answers for the lock itself.
                assert_eq!(provider.seen().len(), 1, "{retry_after}");
                assert_eq!(
                    second.header("x-pill-origin"),
                    Some("gateway"),
                    "{retry_after}"
                );
                let s = lock_secs.expect("the gateway says how long");
                assert!(s >= 800, "{retry_after}: {s}");
            }
        });
        world.gateway.flush();
        // "invalid" in a rate limit's words never asks for a sign-in again.
        assert_ne!(
            world.hub.accounts.get("a").unwrap().state,
            AccountState::SignIn,
            "{retry_after}"
        );
    }
}

/// A 503 overload whose body says "invalid": the provider's own, as it
/// came, never sent again behind the caller's back, and the account kept.
#[test]
fn a_503_saying_invalid_is_passed_on_and_the_account_kept() {
    let theirs = br#"{"error":{"code":503,"message":"invalid state: model overloaded (no_room)","status":"UNAVAILABLE"}}"#;
    let provider = Standin::start(move |_, number| {
        if number == 0 {
            vec![Step::Whole(503, json(), theirs.to_vec())]
        } else {
            messages_whole()
        }
    });
    let world = World::start(vec![account("a", "messages", provider.addr)], |_| {});
    let token = world.thread(1);
    run(async {
        let reply = ask_messages(world.addr, &token, false).await;
        assert_eq!(reply.status, 503);
        assert_eq!(reply.body(), theirs);
        assert_eq!(reply.header("x-pill-origin"), Some("provider"));
        assert_eq!(ask_messages(world.addr, &token, false).await.status, 200);
    });
    world.gateway.flush();
    assert_eq!(world.hub.accounts.get("a").unwrap().state, AccountState::Ok);
}

// ------------------------------------------- a context overflow, named

/// Lyber's 400 for a request over the model's context window (P0-D).
const LYBER_OVERFLOW: &[u8] = br#"{"error":{"message":"Model rejected the request or context limits","type":"invalid_request_error","code":null}}"#;

/// A chat completions request, streamed as Pi and Antigravity send it.
async fn ask_chat(addr: std::net::SocketAddr, token: &str) -> Reply {
    let body = format!(
        r#"{{"model":"{MODEL}","stream":true,"messages":[{{"role":"user","content":"a question that is nobody's business"}}]}}"#
    );
    let bearer = format!("Bearer {token}");
    let headers = [
        ("authorization", bearer.as_str()),
        ("content-type", "application/json"),
    ];
    ask(
        addr,
        "POST",
        "/v1/chat/completions",
        &headers,
        body.as_bytes(),
    )
    .await
}

/// What every caller needs of a named overflow: the provider's 400, in
/// JSON, with OpenAI's code and the words pi-ai, Claude Code and Codex
/// read as an overflow, and the provider's own words kept.
fn assert_named_overflow(reply: &Reply, what: &str) {
    assert_eq!(reply.status, 400, "{what}: {}", reply.text());
    assert_eq!(reply.header("x-pill-origin"), Some("provider"), "{what}");
    assert_eq!(
        reply.header("content-type"),
        Some("application/json"),
        "{what}"
    );
    assert!(reply.header("content-encoding").is_none(), "{what}");
    let length = reply
        .header("content-length")
        .unwrap_or_else(|| panic!("{what}: a named overflow says its length"));
    assert_eq!(
        length.parse::<usize>().unwrap(),
        reply.body().len(),
        "{what}"
    );
    assert!(!reply.broken, "{what}");
    let value = reply.json();
    let error = &value["error"];
    assert_eq!(error["code"], "context_length_exceeded", "{what}: {value}");
    assert_eq!(error["type"], "invalid_request_error", "{what}");
    assert_eq!(error["origin"], "provider", "{what}");
    let message = error["message"].as_str().unwrap();
    assert!(
        message.contains("exceeds the context window"),
        "{what}: {message}"
    );
    assert!(message.contains("prompt is too long"), "{what}: {message}");
    assert!(
        message.contains("Model rejected the request or context limits"),
        "the provider's words kept, {what}: {message}"
    );
}

/// The live failure of P0-D: a session over the context window, refused by
/// Lyber in words no harness reads as an overflow, so none compacts and
/// every turn after fails the same way. Named an overflow, in every format
/// a harness asks in, streamed or not, it is still the provider's 400, is
/// held against nobody, and is never sent again behind the caller's back.
#[test]
fn a_400_saying_context_limits_is_named_an_overflow_in_every_format() {
    for format in ["messages", "responses"] {
        let provider =
            Standin::start(|_, _| vec![Step::Whole(400, json(), LYBER_OVERFLOW.to_vec())]);
        let world = World::start(vec![account("a", format, provider.addr)], |_| {});
        let token = world.thread(1);
        run(async {
            for stream in [false, true] {
                let before = provider.seen().len();
                let reply = match format {
                    "messages" => ask_messages(world.addr, &token, stream).await,
                    _ => ask_responses(world.addr, &token, stream).await,
                };
                let what = format!("{format}, stream {stream}");
                assert_named_overflow(&reply, &what);
                assert_eq!(provider.seen().len() - before, 1, "asked once: {what}");
                if format == "messages" {
                    assert_eq!(reply.json()["type"], "error");
                }
            }
            if format == "responses" {
                // Chat completions go to an account of the responses format.
                // A streamed one is sent asking for its usage, and once more
                // as the caller asked when that is refused with a 400: twice.
                let before = provider.seen().len();
                let reply = ask_chat(world.addr, &token).await;
                assert_named_overflow(&reply, "chat");
                assert_eq!(
                    provider.seen().len() - before,
                    2,
                    "chat: with usage, then without"
                );
            }
        });
        account_untouched(&world);
    }
}

/// A refusal longer than the gateway reads before it judges one: named from
/// what was read, the rest dropped, nothing of it after the named body, and
/// the account's next request served.
#[test]
fn a_long_400_saying_context_limits_is_named_from_what_was_read() {
    let padding = "x".repeat(200 * 1024);
    let theirs = format!(
        r#"{{"error":{{"message":"Model rejected the request or context limits","padding":"{padding}"}}}}"#
    );
    let provider = Standin::start(move |_, number| {
        if number == 0 {
            vec![Step::Whole(400, json(), theirs.clone().into_bytes())]
        } else {
            messages_whole()
        }
    });
    let world = World::start(vec![account("a", "messages", provider.addr)], |_| {});
    let token = world.thread(1);
    run(async {
        let reply = ask_messages(world.addr, &token, false).await;
        assert_named_overflow(&reply, "long");
        assert!(
            reply.body().len() < 4096,
            "the rest dropped: {} bytes",
            reply.body().len()
        );
        assert_eq!(provider.seen().len(), 1, "asked once");
        let next = ask_messages(world.addr, &token, false).await;
        assert_eq!(next.status, 200);
        assert!(next.text().contains("an answer that is nobody's business"));
    });
    assert_eq!(provider.seen().len(), 2);
    account_untouched(&world);
}

/// A 400 that says overflow in words the callers know, or that is another
/// kind of refusal, is the provider's as it came, byte for byte.
#[test]
fn a_400_already_named_or_of_another_kind_is_passed_on_as_it_came() {
    let bodies: Vec<&'static [u8]> = vec![
        br#"{"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 262144 tokens > 200000 maximum"}}"#,
        br#"{"error":{"message":"Model rejected the request or context limits: prompt is too long: 262144 tokens > 200000 maximum"}}"#,
        br#"{"error":{"message":"Your input exceeds the context window of this model.","code":"context_length_exceeded"}}"#,
        br#"{"type":"error","error":{"type":"invalid_request_error","message":"Invalid assistant tool calls"}}"#,
        br#"{"error":{"code":400,"message":"Request contains an invalid argument.","status":"INVALID_ARGUMENT"}}"#,
        br#"{"error":{"message":"The model `x` does not exist","code":"model_not_found"}}"#,
        br#"{"error":{"message":"invalid request: rate limited, Usage Limit Reached"}}"#,
        br#"{"error":{"message":"401 Unauthorized"}}"#,
    ];
    let served = bodies.clone();
    let provider = Standin::start(move |_, number| {
        vec![Step::Whole(
            400,
            json(),
            served[number % served.len()].to_vec(),
        )]
    });
    let world = World::start(vec![account("a", "messages", provider.addr)], |_| {});
    let token = world.thread(1);
    run(async {
        for body in &bodies {
            let reply = ask_messages(world.addr, &token, false).await;
            assert_eq!(reply.status, 400);
            assert_eq!(reply.body(), *body, "{}", reply.text());
            assert_eq!(reply.header("x-pill-origin"), Some("provider"));
        }
    });
    assert_eq!(provider.seen().len(), bodies.len());
    account_untouched(&world);
}

/// Lyber's words under any status but 400 are passed on as they came.
#[test]
fn context_limits_words_under_another_status_are_passed_on_as_they_came() {
    for status in [413u16, 422, 429, 500, 503] {
        let provider = Standin::start(move |_, _| {
            vec![Step::Whole(
                status,
                vec![
                    ("retry-after", "900".into()),
                    ("content-type", "application/json".into()),
                ],
                LYBER_OVERFLOW.to_vec(),
            )]
        });
        let world = World::start(vec![account("a", "messages", provider.addr)], |_| {});
        let token = world.thread(1);
        run(async {
            let reply = ask_messages(world.addr, &token, false).await;
            assert_eq!(reply.status, status, "{}", reply.text());
            assert_eq!(reply.body(), LYBER_OVERFLOW, "{status}");
            assert_eq!(reply.header("x-pill-origin"), Some("provider"), "{status}");
        });
    }
}

// ------------------------------------------------- the unknown-token cache

/// A gateway linked to a hub held in memory, as the node runs it.
struct Linked {
    hub: MemoryHub,
    _served: HubLink,
    _gateway: Gateway,
    addr: std::net::SocketAddr,
    /// The test's own folder (the link's socket), removed when it ends.
    dir: PathBuf,
}

impl Drop for Linked {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn room(name: &str) -> PathBuf {
    let dir =
        Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("fm-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn linked(name: &str, provider: std::net::SocketAddr, unknown_ms: u64) -> Linked {
    let dir = room(name);
    let path = dir.join("hub.sock");
    let hub = MemoryHub::default();
    let a = account("a", "messages", provider);
    hub.secrets.put(&a.credential, &key_of(&a.name));
    hub.accounts.put(a);
    hub.secrets.put("live", LIVE_TOKEN);
    let served = HubLink::serve(&path, hub.hub()).unwrap();
    let settings = LinkSettings {
        path: path.clone(),
        ask_ms: 500,
        ping_ms: 100,
        silent_ms: 400,
        start_ms: 5_000,
        unknown_ms,
        ..LinkSettings::default()
    };
    let link = match GatewayLink::connect(settings) {
        Ok(link) => link,
        Err(why) => panic!("{why}"),
    };
    let config = Config {
        listen: vec!["127.0.0.1:0".parse().unwrap()],
        live: Some("127.0.0.1:0".parse().unwrap()),
        live_token: "live".into(),
        workers: 1,
        batch_every_ms: 20,
        ..Config::default()
    };
    let gateway = Gateway::start_linked(config, link).unwrap();
    Linked {
        addr: gateway.addrs()[0],
        hub,
        _served: served,
        _gateway: gateway,
        dir,
    }
}

/// pill-router RCA scenario 2: a harness's first call reaches the gateway
/// before the hub knows the thread's token. The refusal is the gateway's
/// own `401 unknown_token`, in words that say so. The token is then cached
/// as unknown for `unknown_ms` (1 s by default), so a retry that lands
/// inside the cache's window is refused again even though the hub knows the
/// token by then.
///
/// The refusal now says `x-should-retry: false` (see
/// `a_token_no_retry_can_mend_is_refused_with_should_retry_false_in_every_format`):
/// Claude Code makes no retry at all, and the Codex harness ends the turn on
/// Codex's first reconnect notice, so the hub's B50 reseat recovers it
/// rather than a retry. The retry asked here is how an older gateway's
/// callers met the cache: Claude Code retried a 401 about 0.5 s later and
/// gave up the process at the second refusal (`SIGN_IN_REFUSALS = 2`), as
/// it still does for a retried `turn_closed`.
#[test]
fn a_token_refused_before_the_hub_knew_it_is_served_once_the_cache_lets_go() {
    let provider = Standin::start(|_, _| messages_stream());
    let world = linked("unknown", provider.addr, 1_000);
    let token = "token-of-a-thread-not-yet-started";
    run(async {
        // The cache's window starts at the refusal (`unknown_ms` from then),
        // so the clock starts before the request that is refused.
        let asked = Instant::now();
        let first = ask_messages(world.addr, token, true).await;
        assert_eq!(first.status, 401, "{}", first.text());
        assert_eq!(first.header("x-pill-origin"), Some("gateway"));
        let said = first.text();
        assert!(said.contains("unknown_token"), "{said}");
        assert!(
            said.contains("pill.dev gateway: the token belongs to no thread"),
            "{said}"
        );

        // The hub learns the thread now.
        world.hub.threads.start(token, thread_id(7), None, None);

        // The CLI's first retry, ~0.5 s after the refusal.
        tokio::time::sleep(ms(500)).await;
        let retry = ask_messages(world.addr, token, true).await;
        let retry_at = asked.elapsed();

        // Served at last, within the cache's window and a little.
        let until = Instant::now() + ms(3_000);
        let mut served = None;
        while Instant::now() < until {
            let reply = ask_messages(world.addr, token, true).await;
            if reply.status == 200 {
                served = Some(asked.elapsed());
                break;
            }
            tokio::time::sleep(ms(50)).await;
        }
        let served = served.expect("the token is served once the negative cache lets go");
        assert!(served < ms(2_500), "served after {served:?}");
        // GAP (pinned, verified on boat; pill-router RCA): the retry ~0.5 s
        // later is refused again from the negative cache though the hub
        // knows the token by then. No current caller retries it (the
        // refusal says `x-should-retry: false`); an older one read that
        // second 401 as a dead sign-in (`SIGN_IN_REFUSALS = 2`); see
        // claude_fault_matrix.rs.
        assert_eq!(
            retry.status,
            401,
            "retry at +{retry_at:?}: {}",
            retry.text()
        );
        assert!(retry.text().contains("unknown_token"), "{}", retry.text());
        assert!(
            served >= ms(1_000),
            "served only from the cache's end, at +{served:?}"
        );
    });
}

// ------------------------------------------------- token refusals and retry

/// A hub whose threads answer as the hub does, except that the token
/// [`BETWEEN`] belongs to a thread with no turn open.
struct BetweenTurns {
    inner: Arc<MemoryThreads>,
}

const BETWEEN: &str = "token-of-a-thread-between-turns";

/// A token `grace:{token}` is `token`'s thread in its post-turn grace.
const GRACE: &str = "grace:";

/// A token `wakes:{token}` is closed, and `grace:wakes:{token}` in its
/// post-turn grace, until it is asked for as one that may be waking
/// ([`Threads::woken`]): then its thread's.
const WAKES: &str = "wakes:";

impl Threads for BetweenTurns {
    fn whose<'a>(&'a self, token: &'a str) -> Fut<'a, Whose> {
        Box::pin(async move {
            if token == BETWEEN {
                Whose::Closed(thread_id(9))
            } else if let Some(token) = token.strip_prefix(GRACE) {
                match self.inner.whose(token.strip_prefix(WAKES).unwrap_or(token)).await {
                    Whose::Thread(seat) => Whose::SideGrace(seat),
                    other => other,
                }
            } else if token.starts_with(WAKES) {
                Whose::Closed(thread_id(1))
            } else {
                self.inner.whose(token).await
            }
        })
    }

    fn woken<'a>(&'a self, token: &'a str, said: Whose) -> Fut<'a, Whose> {
        match token.strip_prefix(GRACE).unwrap_or(token).strip_prefix(WAKES) {
            Some(token) => self.inner.whose(token),
            None => Box::pin(std::future::ready(said)),
        }
    }
}

fn between_turns(provider: std::net::SocketAddr) -> World {
    between_turns_in(provider, "messages")
}

fn between_turns_in(provider: std::net::SocketAddr, format: &str) -> World {
    World::start_with(
        MemoryHub::default(),
        vec![account("a", format, provider)],
        |_| {},
        |hub| {
            let mut wired = hub.hub();
            wired.threads = Arc::new(BetweenTurns {
                inner: hub.threads.clone(),
            });
            wired
        },
    )
}

/// A request's headers, by name.
type Headers = Vec<(&'static str, String)>;

/// A request of one format: the format's name, its path, its headers and
/// its body.
type InFormat = (&'static str, String, Headers, String);

/// A model request in every format the gateway takes, with the token sent
/// the way that format sends it (`None`: no token at all).
fn asked_in_every_format(token: Option<&str>) -> Vec<InFormat> {
    let bearer = token.map(|t| ("authorization", format!("Bearer {t}")));
    let json = ("content-type", "application/json".to_owned());
    let with = |extra: Option<(&'static str, String)>| {
        let mut headers = vec![json.clone()];
        headers.extend(extra);
        headers
    };
    vec![
        (
            "messages",
            "/v1/messages".to_owned(),
            with(bearer.clone()),
            messages_body(MODEL, true),
        ),
        (
            "responses",
            "/v1/responses".to_owned(),
            with(bearer.clone()),
            format!(r#"{{"model":"{MODEL}","stream":true,"input":"a question"}}"#),
        ),
        (
            "chat",
            "/v1/chat/completions".to_owned(),
            with(bearer.clone()),
            format!(
                r#"{{"model":"{MODEL}","stream":true,"messages":[{{"role":"user","content":"a question"}}]}}"#
            ),
        ),
        (
            "gemini",
            format!("/v1beta/models/{MODEL}:streamGenerateContent"),
            with(token.map(|t| ("x-goog-api-key", t.to_owned()))),
            r#"{"contents":[{"role":"user","parts":[{"text":"a question"}]}]}"#.to_owned(),
        ),
        (
            "plain",
            "/anything/else".to_owned(),
            with(bearer),
            String::new(),
        ),
    ]
}

async fn ask_every_format(
    addr: std::net::SocketAddr,
    token: Option<&str>,
) -> Vec<(&'static str, Reply)> {
    let mut replies = Vec::new();
    for (name, path, headers, body) in asked_in_every_format(token) {
        let headers: Vec<(&str, &str)> = headers.iter().map(|(k, v)| (*k, v.as_str())).collect();
        replies.push((
            name,
            ask(addr, "POST", &path, &headers, body.as_bytes()).await,
        ));
    }
    replies
}

/// A token no attempt can make good is refused `401` by the gateway with
/// `x-should-retry: false`, in every format: Claude Code's SDK then fails
/// at once instead of retrying into the same refusal.
#[test]
fn a_token_no_retry_can_mend_is_refused_with_should_retry_false_in_every_format() {
    let provider = Standin::start(|_, _| messages_stream());
    let world = between_turns(provider.addr);
    let ended = world.thread(2);
    world.hub.threads.end(&thread_id(2));
    run(async {
        let cases = [
            ("no_token", None, "the request carries no token"),
            (
                "unknown_token",
                Some("made-up-token"),
                "the token belongs to no thread",
            ),
            (
                "thread_ended",
                Some(ended.as_str()),
                "the token's thread has ended",
            ),
        ];
        for (code, token, words) in cases {
            for (format, reply) in ask_every_format(world.addr, token).await {
                let what = format!("{code} in {format}: {}", reply.text());
                assert_eq!(reply.status, 401, "{what}");
                assert_eq!(reply.header("x-pill-origin"), Some("gateway"), "{what}");
                assert_eq!(reply.header("x-should-retry"), Some("false"), "{what}");
                assert!(reply.text().contains(code), "{what}");
                assert!(
                    reply.text().contains(&format!("pill.dev gateway: {words}")),
                    "{what}"
                );
            }
        }
    });
    assert!(provider.seen().is_empty(), "none of it reached a provider");
}

/// `[B50]`: a thread between turns is refused `401 turn_closed` and says
/// nothing of retrying, so a request racing its turn's opening may be sent
/// again and served.
#[test]
fn a_closed_turn_is_refused_without_a_word_on_retrying() {
    let provider = Standin::start(|_, _| messages_stream());
    let world = between_turns(provider.addr);
    run(async {
        for (format, reply) in ask_every_format(world.addr, Some(BETWEEN)).await {
            let what = format!("turn_closed in {format}: {}", reply.text());
            assert_eq!(reply.status, 401, "{what}");
            assert_eq!(reply.header("x-pill-origin"), Some("gateway"), "{what}");
            assert_eq!(reply.header("x-should-retry"), None, "{what}");
            assert!(reply.text().contains("turn_closed"), "{what}");
            assert!(
                reply
                    .text()
                    .contains("pill.dev gateway: the token's thread has no open turn"),
                "{what}"
            );
        }
    });
    assert!(provider.seen().is_empty());
}

/// A thread just after a clean turn end (the hub's post-turn grace) is
/// served a request beside the turn alone (`Route::Side`: Codex's
/// `/v1/responses/compact`, a count of tokens), and refused `401
/// turn_closed` for every model request and anything else, exactly as a
/// thread between turns is.
#[test]
fn a_thread_in_its_post_turn_grace_is_served_a_side_request_alone() {
    // Codex compacting in the background as its turn ends.
    let provider = Standin::start(|_, _| {
        vec![Step::Whole(200, vec![("content-type", "application/json".into())], br#"{"output":[]}"#.to_vec())]
    });
    let world = between_turns_in(provider.addr, "responses");
    let graced = format!("{GRACE}{}", world.thread(1));
    run(async {
        let bearer = format!("Bearer {graced}");
        let body = format!(r#"{{"model":"{MODEL}","input":"the conversation so far"}}"#);
        let reply = ask(
            world.addr,
            "POST",
            "/v1/responses/compact",
            &[("authorization", bearer.as_str()), ("content-type", "application/json")],
            body.as_bytes(),
        )
        .await;
        assert_eq!(reply.status, 200, "{}", reply.text());
        // Codex's standalone web search is a request of its turn, not
        // beside it: refused in the grace.
        let search = format!(r#"{{"model":"{MODEL}","commands":[{{"type":"search","query":"x"}}]}}"#);
        let reply = ask(
            world.addr,
            "POST",
            "/v1/alpha/search",
            &[("authorization", bearer.as_str()), ("content-type", "application/json")],
            search.as_bytes(),
        )
        .await;
        assert_eq!(reply.status, 401, "web search in the grace: {}", reply.text());
        assert!(reply.text().contains("turn_closed"), "web search in the grace: {}", reply.text());
        for (format, reply) in ask_every_format(world.addr, Some(&graced)).await {
            let what = format!("{format} in the grace: {}", reply.text());
            assert_eq!(reply.status, 401, "{what}");
            assert!(reply.text().contains("turn_closed"), "{what}");
        }
    });
    let seen: Vec<String> = provider.seen().iter().map(|r| r.path.clone()).collect();
    assert_eq!(seen, ["/v1/responses/compact"], "the side request alone reached a provider");

    // A count of tokens beside a Messages turn, the same.
    let provider = Standin::start(|_, _| {
        vec![Step::Whole(200, vec![("content-type", "application/json".into())], br#"{"input_tokens":41}"#.to_vec())]
    });
    let world = between_turns(provider.addr);
    let graced = format!("{GRACE}{}", world.thread(1));
    run(async {
        let bearer = format!("Bearer {graced}");
        let reply = ask(
            world.addr,
            "POST",
            "/v1/messages/count_tokens",
            &[("authorization", bearer.as_str()), ("content-type", "application/json")],
            messages_body(MODEL, false).as_bytes(),
        )
        .await;
        assert_eq!(reply.status, 200, "{}", reply.text());
        let reply = ask(
            world.addr,
            "POST",
            "/v1/messages",
            &[("authorization", bearer.as_str()), ("content-type", "application/json")],
            messages_body(MODEL, false).as_bytes(),
        )
        .await;
        assert_eq!(reply.status, 401, "{}", reply.text());
        assert!(reply.text().contains("turn_closed"), "{}", reply.text());
        let reply = ask(world.addr, "GET", "/v1/models", &[("authorization", bearer.as_str())], b"").await;
        assert_eq!(reply.status, 401, "the model list is no side request: {}", reply.text());
    });
    let seen: Vec<String> = provider.seen().iter().map(|r| r.path.clone()).collect();
    assert_eq!(seen, ["/v1/messages/count_tokens"]);
}

/// A model request refused as closed, between turns or in the post-turn
/// grace, is asked about once more as one whose thread may be waking, and
/// served where that says so. A side request in the grace never is: it is
/// served as it stands.
#[test]
fn a_model_request_of_a_waking_thread_is_served() {
    let provider = Standin::start(|_, _| messages_stream());
    let world = between_turns(provider.addr);
    let one = world.thread(1);
    run(async {
        for token in [format!("{WAKES}{one}"), format!("{GRACE}{WAKES}{one}")] {
            let reply = ask_messages(world.addr, &token, true).await;
            assert_eq!(reply.status, 200, "{token}: {}", reply.text());
        }
    });
    assert_eq!(provider.seen().len(), 2);
}

/// Faults that are not about the token say nothing of retrying either: no
/// room (503), no such model (404), a provider nobody answers at (502).
#[test]
fn faults_not_about_the_token_say_nothing_of_retrying() {
    // No room: the only account locked by the provider's 429.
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
        let first = ask_messages(world.addr, &token, false).await;
        assert_eq!(first.status, 429, "{}", first.text());
        assert_eq!(first.header("x-should-retry"), None);
        let no_room = ask_messages(world.addr, &token, false).await;
        assert_eq!(no_room.status, 503, "{}", no_room.text());
        assert_eq!(no_room.json()["error"]["code"], "no_room");
        assert_eq!(no_room.header("x-pill-origin"), Some("gateway"));
        assert_eq!(no_room.header("x-should-retry"), None);

        // No account lists the model.
        let body = messages_body("a-model-nobody-serves", false);
        let bearer = format!("Bearer {token}");
        let headers = [
            ("authorization", bearer.as_str()),
            ("content-type", "application/json"),
        ];
        let unknown = ask(
            world.addr,
            "POST",
            "/v1/messages",
            &headers,
            body.as_bytes(),
        )
        .await;
        assert_eq!(unknown.status, 404, "{}", unknown.text());
        assert_eq!(unknown.json()["error"]["code"], "no_such_model");
        assert_eq!(unknown.header("x-should-retry"), None);
    });

    // A provider nobody answers at: its port held, so no other test can
    // take it.
    let gone = Held::port();
    let world = World::start(vec![account("a", "messages", gone.addr())], |_| {});
    let token = world.thread(1);
    run(async {
        let reply = ask_messages(world.addr, &token, false).await;
        assert_eq!(reply.status, 502, "{}", reply.text());
        assert_eq!(reply.json()["error"]["code"], "provider_unreachable");
        assert_eq!(reply.header("x-should-retry"), None);
    });
}

/// An HTTP-date `secs` from now, as RFC 7231 writes it.
fn httpdate_in(secs: Duration) -> String {
    let at = std::time::SystemTime::now() + secs;
    let s = at.duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64;
    let days = s.div_euclid(86_400);
    let rem = s.rem_euclid(86_400);
    let (h, m, sec) = (rem / 3_600, (rem % 3_600) / 60, rem % 60);
    // Civil from days (Howard Hinnant).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let mo = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if mo <= 2 { y + 1 } else { y };
    let wd = ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed"][days.rem_euclid(7) as usize];
    let mon = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ][(mo - 1) as usize];
    format!("{wd}, {d:02} {mon} {y} {h:02}:{m:02}:{sec:02} GMT")
}
