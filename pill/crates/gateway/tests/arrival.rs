//! How long a caller is given to send its request's body.
//!
//! A body may pause for `head_ms` at a time, counted only while the gateway
//! is waiting on the caller: never while it asks the hub whose the token is,
//! nor while it reaches an account (its credential, its address) to pass a
//! large body on to. However steadily it comes, all of it must arrive within
//! `upload_ms`. These tests set `head_ms` to half a second.

mod common;

use std::sync::Arc;
use std::time::{Duration, Instant};

use common::*;
use pill_gateway::hub::{
    AccountView, Credential, CredentialError, Credentials, Ended, Fut, Threads, Whose,
};
use pill_gateway::memory::MemoryHub;
use pill_gateway::Config;
use tokio::io::AsyncWriteExt;
use tokio::net::TcpStream;

const HEAD_MS: u64 = 500;
const HOLD: usize = 16 * 1024;

/// Waits short enough for a test, and a pause in a body of half a second.
fn quick(config: &mut Config) {
    short_waits(config, 10_000);
    config.waits.head_ms = HEAD_MS;
}

/// The same, holding no more than 16 KiB of a request: a larger one is
/// passed on as it arrives.
fn quick_and_holding_little(config: &mut Config) {
    quick(config);
    config.hold_request_bytes = HOLD;
}

/// A request of about `size` bytes that names its model first and says
/// `"stream": true` last.
fn large_body(size: usize) -> String {
    format!(
        r#"{{"model":"{MODEL}","max_tokens":64,"messages":[{{"role":"user","content":"{}"}}],"stream":true}}"#,
        "a question that is nobody's business. ".repeat(size / 38)
    )
}

/// What the provider should have received for `body`.
fn as_sent_to(account: &str, body: &str) -> String {
    body.replacen(
        &format!("\"{MODEL}\""),
        &format!("\"{MODEL}-at-{account}\""),
        1,
    )
}

fn head_of(path: &str, token: &str, length: usize) -> String {
    format!(
        "POST {path} HTTP/1.1\r\nhost: gateway.test\r\nauthorization: Bearer {token}\r\ncontent-type: application/json\r\ncontent-length: {length}\r\n\r\n"
    )
}

/// Writes `head`, then each piece `gap_ms` after the last, for as long as
/// the other side takes them.
async fn write_slowly(
    mut stream: tokio::net::tcp::OwnedWriteHalf,
    head: String,
    pieces: Vec<Vec<u8>>,
    gap_ms: u64,
) {
    if stream.write_all(head.as_bytes()).await.is_err() {
        return;
    }
    for (n, piece) in pieces.into_iter().enumerate() {
        if n > 0 {
            tokio::time::sleep(Duration::from_millis(gap_ms)).await;
        }
        if stream.write_all(&piece).await.is_err() {
            return;
        }
    }
    // Then nothing, with the connection left open.
    tokio::time::sleep(Duration::from_secs(60)).await;
}

/// Sends `head` and `pieces` on a raw connection and reads the answer.
/// Gives its status, its body, and how long it took from the first write.
fn send_raw(addr: std::net::SocketAddr, head: String, pieces: Vec<Vec<u8>>, gap_ms: u64) -> (u16, String, Duration) {
    run(async move {
        let stream = TcpStream::connect(addr).await.unwrap();
        let _ = stream.set_nodelay(true);
        let (mut reading, writing) = stream.into_split();
        let began = Instant::now();
        let writer = tokio::spawn(write_slowly(writing, head, pieces, gap_ms));
        let (status, said) = read_answer(&mut reading, 8_000).await;
        writer.abort();
        (status, said, began.elapsed())
    })
}

/// The hub's threads, slow to say whose a token is, as a hub under load
/// is. The loop is not stopped meanwhile.
struct SlowThreads {
    inner: Arc<dyn Threads>,
    ms: u64,
}

impl Threads for SlowThreads {
    fn whose<'a>(&'a self, token: &'a str) -> Fut<'a, Whose> {
        Box::pin(async move {
            tokio::time::sleep(Duration::from_millis(self.ms)).await;
            self.inner.whose(token).await
        })
    }
}

/// Credentials slow to come, as from a hub under load.
struct SlowCredentials {
    inner: Arc<dyn Credentials>,
    ms: u64,
}

impl Credentials for SlowCredentials {
    fn current<'a>(&'a self, account: &'a AccountView) -> Fut<'a, Result<Credential, CredentialError>> {
        Box::pin(async move {
            tokio::time::sleep(Duration::from_millis(self.ms)).await;
            self.inner.current(account).await
        })
    }

    fn refresh<'a>(
        &'a self,
        account: &'a AccountView,
        stale: &'a Credential,
    ) -> Fut<'a, Result<Credential, CredentialError>> {
        self.inner.refresh(account, stale)
    }
}

/// Reads a whole streamed answer from a raw connection, to the chunk that
/// ends it, and gives its status: 0 if it did not all come within `ms`. A
/// caller that hangs up any sooner has left, and is recorded so.
async fn read_status(stream: &mut (impl tokio::io::AsyncRead + Unpin), ms: u64) -> u16 {
    use tokio::io::AsyncReadExt;
    let until = Instant::now() + Duration::from_millis(ms);
    let mut got = Vec::new();
    let mut buf = vec![0u8; 16 * 1024];
    while !got.ends_with(b"\r\n0\r\n\r\n") {
        let Some(left) = until.checked_duration_since(Instant::now()) else {
            return 0;
        };
        match tokio::time::timeout(left, stream.read(&mut buf)).await {
            Ok(Ok(n)) if n > 0 => got.extend_from_slice(&buf[..n]),
            _ => return 0,
        }
    }
    String::from_utf8_lossy(&got)
        .split(' ')
        .nth(1)
        .and_then(|status| status.parse().ok())
        .unwrap_or(0)
}

// ------------------------------------------------------------------- tests

#[test]
fn the_time_the_hub_takes_to_say_whose_a_token_is_is_not_the_callers() {
    let provider = Standin::start(|_, _| messages_stream());
    // The hub takes 1.2 s to answer: more than twice the body's pause.
    let world = World::start_with(
        MemoryHub::default(),
        vec![account("a", "messages", provider.addr)],
        quick,
        |hub| {
            let mut wired = hub.hub();
            wired.threads = Arc::new(SlowThreads {
                inner: hub.threads.clone(),
                ms: 1_200,
            });
            wired
        },
    );
    let token = world.thread(1);
    let body = messages_body(MODEL, true);
    // Half the body at once, the rest 1.4 s later: long after half a second
    // from accept, and soon after the hub has answered.
    let slowly = Slowly::new(body.as_bytes(), body.len() / 2 + 1, 1_400, true);
    let reply = run(ask_with(world.addr, "/v1/messages", &token, slowly));
    assert_eq!(reply.status, 200, "{}", reply.text());
    assert!(!reply.broken);
    assert!(reply.text().contains("message_stop"));
    assert!(String::from_utf8_lossy(&provider.seen()[0].body) == as_sent_to("a", &body));
    let record = &world.records(1)[0];
    assert_eq!((record.status, record.ended), (200, Ended::Done));
}

#[test]
fn a_body_held_whole_that_keeps_coming_may_take_longer_than_one_pause() {
    let provider = Standin::start(|_, _| messages_stream());
    let world = World::start(vec![account("a", "messages", provider.addr)], quick);
    let token = world.thread(1);
    let body = messages_body(MODEL, true);
    // Eight pieces 200 ms apart: 1.4 s in all, no pause as long as 500 ms.
    let slowly = Slowly::new(body.as_bytes(), body.len() / 8 + 1, 200, true);
    let sent = slowly.sent.clone();
    let reply = run(ask_with(world.addr, "/v1/messages", &token, slowly));
    assert_eq!(reply.status, 200, "{}", reply.text());
    let sent = sent.lock().unwrap().clone();
    assert!(*sent.last().unwrap() - sent[0] > Duration::from_millis(3 * HEAD_MS / 2));
    assert!(String::from_utf8_lossy(&provider.seen()[0].body) == as_sent_to("a", &body));
    let record = &world.records(1)[0];
    assert_eq!((record.status, record.ended), (200, Ended::Done));
}

#[test]
fn a_large_body_passed_on_that_keeps_coming_may_take_longer_than_one_pause() {
    let provider = Standin::start(|_, _| messages_stream());
    let world = World::start(
        vec![account("a", "messages", provider.addr)],
        quick_and_holding_little,
    );
    let token = world.thread(1);
    let body = large_body(300 * 1024);
    // Twice: once saying how long it is, once sent in chunks. Twelve pieces
    // 200 ms apart: 2.2 s in all.
    for (turn, says_length) in [true, false].into_iter().enumerate() {
        let slowly = Slowly::new(body.as_bytes(), body.len() / 12 + 1, 200, says_length);
        let sent = slowly.sent.clone();
        let reply = run(ask_with(world.addr, "/v1/messages", &token, slowly));
        assert_eq!(reply.status, 200, "{}", reply.text());
        assert!(!reply.broken);
        assert!(reply.text().contains("message_stop"));
        let seen = &provider.seen()[turn];
        let last_sent = *sent.lock().unwrap().last().unwrap();
        // It was passed on while it was still arriving.
        assert!(seen.began + Duration::from_millis(1_000) < last_sent);
        assert!(String::from_utf8_lossy(&seen.body) == as_sent_to("a", &body));
    }
    for record in world.records(2) {
        assert_eq!((record.status, record.ended), (200, Ended::Done));
        assert_eq!(record.bytes_in, body.len() as u64);
    }
}

#[test]
fn the_time_taken_to_reach_an_account_is_not_the_callers() {
    let provider = Standin::start(|_, _| messages_stream());
    // The account's credential takes 1.2 s to come: the rest of the body is
    // asked for only after that.
    let world = World::start_with(
        MemoryHub::default(),
        vec![account("a", "messages", provider.addr)],
        quick_and_holding_little,
        |hub| {
            let mut wired = hub.hub();
            wired.credentials = Arc::new(SlowCredentials {
                inner: wired.credentials.clone(),
                ms: 1_200,
            });
            wired
        },
    );
    let token = world.thread(1);
    let body = large_body(300 * 1024);
    // Twenty pieces 100 ms apart: still coming well after the account is
    // reached.
    let slowly = Slowly::new(body.as_bytes(), body.len() / 20 + 1, 100, true);
    let reply = run(ask_with(world.addr, "/v1/messages", &token, slowly));
    assert_eq!(reply.status, 200, "{}", reply.text());
    assert!(!reply.broken);
    assert!(String::from_utf8_lossy(&provider.seen()[0].body) == as_sent_to("a", &body));
    let record = &world.records(1)[0];
    assert_eq!((record.status, record.ended), (200, Ended::Done));
}

#[test]
fn a_body_held_whole_that_stops_coming_is_given_up_on_after_one_pause() {
    let provider = Standin::start(|_, _| messages_stream());
    let world = World::start(vec![account("a", "messages", provider.addr)], quick);
    let token = world.thread(1);
    let body = messages_body(MODEL, true);
    // Half of it, then nothing.
    let half = body.as_bytes()[..body.len() / 2].to_vec();
    let (status, said, took) = send_raw(world.addr, head_of("/v1/messages", &token, body.len()), vec![half], 0);
    assert_eq!(status, 400, "{said}");
    assert!(said.contains("did not arrive within 0.5 s"), "{said}");
    assert!(said.contains("nothing more of it came"), "{said}");
    assert!(
        took >= Duration::from_millis(HEAD_MS - 50) && took < Duration::from_millis(HEAD_MS + 1_000),
        "{took:?}"
    );
    assert!(provider.seen().is_empty());
    assert!(provider.short().is_empty());
    let record = &world.records(1)[0];
    assert_eq!((record.status, record.ended), (400, Ended::CallerStalled));
}

#[test]
fn a_large_body_passed_on_that_stops_coming_is_given_up_on_after_one_pause() {
    let provider = Standin::start(|_, _| messages_stream());
    let world = World::start(
        vec![account("a", "messages", provider.addr)],
        quick_and_holding_little,
    );
    let token = world.thread(1);
    let body = large_body(300 * 1024);
    // A third of it, and then nothing more.
    let part = body.as_bytes()[..100 * 1024].to_vec();
    let (status, said, took) = send_raw(world.addr, head_of("/v1/messages", &token, body.len()), vec![part], 0);
    assert_eq!(status, 400, "{said}");
    assert!(said.contains("nothing more of it came"), "{said}");
    assert!(
        took >= Duration::from_millis(HEAD_MS - 50) && took < Duration::from_millis(HEAD_MS + 1_500),
        "{took:?}"
    );
    // The provider's request was broken off with it.
    assert!(run(within(2_000, || provider.short().len() == 1)));
    assert!(provider.seen().is_empty());
    let record = &world.records(1)[0];
    assert_eq!((record.status, record.ended), (400, Ended::CallerStalled));
    assert!(world.hub.accounts.learnings().is_empty());
}

#[test]
fn a_body_held_whole_that_trickles_in_is_given_up_on_at_the_upload_cap() {
    let provider = Standin::start(|_, _| messages_stream());
    let world = World::start(vec![account("a", "messages", provider.addr)], |config| {
        quick(config);
        config.waits.upload_ms = 1_500;
    });
    let token = world.thread(1);
    let body = messages_body(MODEL, true);
    // A few bytes every 200 ms, never pausing long enough to be stalled,
    // and never finishing.
    let pieces: Vec<Vec<u8>> = body.as_bytes()[..body.len() - 1].chunks(4).map(<[u8]>::to_vec).collect();
    assert!(pieces.len() * 200 > 3_000, "the body must trickle past the cap");
    let (status, said, took) = send_raw(world.addr, head_of("/v1/messages", &token, body.len()), pieces, 200);
    assert_eq!(status, 400, "{said}");
    assert!(said.contains("did not arrive within 1.5 s"), "{said}");
    assert!(said.contains("too slowly"), "{said}");
    assert!(
        took >= Duration::from_millis(1_400) && took < Duration::from_millis(2_500),
        "{took:?}"
    );
    assert!(provider.seen().is_empty());
    let record = &world.records(1)[0];
    assert_eq!((record.status, record.ended), (400, Ended::CallerStalled));
}

#[test]
fn a_large_body_passed_on_that_trickles_in_is_given_up_on_at_the_upload_cap() {
    let provider = Standin::start(|_, _| messages_stream());
    let world = World::start(vec![account("a", "messages", provider.addr)], |config| {
        quick_and_holding_little(config);
        config.waits.upload_ms = 1_500;
    });
    let token = world.thread(1);
    let body = large_body(300 * 1024);
    // More than is held at once, then 64 bytes every 200 ms.
    let mut pieces = vec![body.as_bytes()[..20 * 1024].to_vec()];
    pieces.extend(body.as_bytes()[20 * 1024..20 * 1024 + 64 * 40].chunks(64).map(<[u8]>::to_vec));
    let (status, said, took) = send_raw(world.addr, head_of("/v1/messages", &token, body.len()), pieces, 200);
    assert_eq!(status, 400, "{said}");
    assert!(said.contains("too slowly"), "{said}");
    assert!(
        took >= Duration::from_millis(1_400) && took < Duration::from_millis(3_000),
        "{took:?}"
    );
    assert!(run(within(2_000, || provider.short().len() == 1)));
    assert!(provider.seen().is_empty());
    let record = &world.records(1)[0];
    assert_eq!((record.status, record.ended), (400, Ended::CallerStalled));
    assert!(world.hub.accounts.learnings().is_empty());
}

#[test]
fn a_connection_resting_between_requests_is_not_charged_to_the_next() {
    let provider = Standin::start(|_, _| messages_stream());
    let world = World::start(vec![account("a", "messages", provider.addr)], quick);
    let token = world.thread(1);
    let body = messages_body(MODEL, true);
    let post = |slowly: Slowly| {
        hyper::Request::builder()
            .method("POST")
            .uri("/v1/messages")
            .header("host", "gateway.test")
            .header("authorization", format!("Bearer {token}"))
            .header("content-type", "application/json")
            .body(slowly)
            .unwrap()
    };
    run(async {
        let stream = TcpStream::connect(world.addr).await.unwrap();
        let _ = stream.set_nodelay(true);
        let (mut sender, conn) =
            hyper::client::conn::http1::handshake(hyper_util::rt::TokioIo::new(stream)).await.unwrap();
        tokio::spawn(async move {
            let _ = conn.await;
        });
        for turn in 0..2 {
            if turn == 1 {
                // The connection rests for three times the pause allowed.
                tokio::time::sleep(Duration::from_millis(3 * HEAD_MS)).await;
            }
            sender.ready().await.expect("the connection is kept open");
            // Its body in two pieces 300 ms apart.
            let slowly = Slowly::new(body.as_bytes(), body.len() / 2 + 1, 300, true);
            let response = sender.send_request(post(slowly)).await.unwrap();
            assert_eq!(response.status(), 200);
            let answer = http_body_util::BodyExt::collect(response.into_body()).await.unwrap().to_bytes();
            assert!(String::from_utf8_lossy(&answer).contains("message_stop"));
        }
    });
    let records = world.records(2);
    assert_eq!(records.len(), 2);
    for record in &records {
        assert_eq!((record.status, record.ended), (200, Ended::Done));
        // The rest before it is not counted as the request's wait: no more
        // than `head` of it ever is.
        assert!(record.queued_ms <= HEAD_MS, "{}", record.queued_ms);
    }
}

#[test]
fn a_mark_left_by_a_drained_refused_body_charges_the_next_request_no_more_than_head() {
    let provider = Standin::start(|_, _| messages_stream());
    // The hub takes 300 ms to say whose a token is, so the tail of the
    // first request's body arrives while it is asked and is left unread.
    let world = World::start_with(
        MemoryHub::default(),
        vec![account("a", "messages", provider.addr)],
        quick,
        |hub| {
            let mut wired = hub.hub();
            wired.threads = Arc::new(SlowThreads {
                inner: hub.threads.clone(),
                ms: 300,
            });
            wired
        },
    );
    let token = world.thread(1);
    let body = messages_body(MODEL, true);
    let half = body.len() / 2;
    let status = run(async {
        let stream = TcpStream::connect(world.addr).await.unwrap();
        let _ = stream.set_nodelay(true);
        let (mut reading, mut writing) = stream.into_split();
        // A token nobody has, its head and half its body at once, the rest
        // 100 ms later. It is refused without its body being read; the
        // rest is drained after the refusal, so the connection can be used
        // again, and that read marks the connection.
        let first = format!("{}{}", head_of("/v1/messages", "a-token-nobody-has", body.len()), &body[..half]);
        writing.write_all(first.as_bytes()).await.unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        writing.write_all(&body.as_bytes()[half..]).await.unwrap();
        let (status, said) = read_answer(&mut reading, 5_000).await;
        assert_eq!(status, 401, "{said}");
        // The connection rests for three times the pause allowed.
        tokio::time::sleep(Duration::from_millis(3 * HEAD_MS)).await;
        // Then a good request on it, its body in pieces 200 ms apart:
        // longer in all than one pause.
        writing
            .write_all(head_of("/v1/messages", &token, body.len()).as_bytes())
            .await
            .unwrap();
        for (n, piece) in body.as_bytes().chunks(body.len() / 4 + 1).enumerate() {
            if n > 0 {
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
            writing.write_all(piece).await.unwrap();
        }
        read_status(&mut reading, 5_000).await
    });
    assert_eq!(status, 200);
    let records = world.records(2);
    let refused = records.iter().find(|r| r.status == 401).expect("the first request's record");
    assert_eq!(refused.ended, Ended::Refused);
    let answered = records.iter().find(|r| r.status == 200).expect("the second request's record");
    assert_eq!(answered.ended, Ended::Done);
    // The mark the drain left is some 1.5 s old when the second request
    // is handled: exactly `head` of that is charged, not all of it.
    assert_eq!(answered.queued_ms, HEAD_MS, "{answered:?}");
    assert!(provider.seen().len() == 1);
}
