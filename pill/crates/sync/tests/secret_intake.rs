//! VC-1: a `secrets.pill.link` form's line. It opens with a `secret_intake`
//! frame in place of a hello and is never a device's: at most one
//! `get_spec` and then one `submit`, each answered with a
//! `secret_intake_reply`; a refusal closes it at once; and at most
//! `SECRET_INTAKE_LINES` (8) are served at once, a ninth refused before
//! its frame is answered, while a device's line is never held back.
//!
//! Run with `cargo test -p pill-sync --test secret_intake`.

mod common;

use std::net::SocketAddr;
use std::time::{Duration, Instant};

use common::*;
use futures_util::{SinkExt, StreamExt};
use pill_proto::client::{ClientFrame, FeedFrame};
use pill_proto::vault::SecretIntake;
use pill_sync::codec::{decode, encode, Packing};
use pill_sync::SECRET_INTAKE_LINES;
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

type Line = WebSocketStream<TcpStream>;

async fn open(addr: SocketAddr) -> Line {
    let stream = TcpStream::connect(addr).await.expect("the hub takes the connection");
    let (line, _) = tokio_tungstenite::client_async(format!("ws://{addr}/"), stream).await.expect("the WebSocket opens");
    line
}

async fn say(line: &mut Line, frame: SecretIntake) {
    let bytes = encode(&ClientFrame::SecretIntake(frame), Packing::default());
    let _ = line.send(Message::Binary(bytes.to_vec())).await;
}

/// The next frame, or none when the line closed or nothing came in time.
async fn hear(line: &mut Line) -> Option<FeedFrame> {
    loop {
        match tokio::time::timeout(Duration::from_secs(5), line.next()).await {
            Ok(Some(Ok(Message::Binary(bytes)))) => return decode::<FeedFrame>(&bytes, 1 << 20).ok(),
            Ok(Some(Ok(Message::Ping(_) | Message::Pong(_)))) => continue,
            _ => return None,
        }
    }
}

fn spec(token: &str) -> SecretIntake {
    SecretIntake::GetSpec { token: token.into(), hub_key: None }
}

fn submit(token: &str) -> SecretIntake {
    SecretIntake::Submit { token: token.into(), hub_key: None, label: None, payload: serde_json::json!("sk-a-typed-value"), deny: false, use_recovery_key: false }
}

fn ok(frame: Option<FeedFrame>) -> bool {
    matches!(frame, Some(FeedFrame::SecretIntakeReply(reply)) if reply.ok)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_form_line_is_told_its_spec_takes_one_secret_and_closes() {
    let hub = Hub::start(quick()).await;
    let mut line = open(hub.addr).await;
    say(&mut line, spec("sit_good")).await;
    let told = hear(&mut line).await;
    assert!(matches!(&told, Some(FeedFrame::SecretIntakeReply(reply)) if reply.ok && reply.spec.as_ref().is_some_and(|s| s.name == "A_KEY")), "{told:?}");
    say(&mut line, submit("sit_good")).await;
    let kept = hear(&mut line).await;
    assert!(matches!(&kept, Some(FeedFrame::SecretIntakeReply(reply)) if reply.kept.is_some()), "{kept:?}");
    assert!(hear(&mut line).await.is_none(), "the line closes after its submit");
    // A submit alone, on a line of its own, is answered too.
    let mut alone = open(hub.addr).await;
    say(&mut alone, submit("sit_good")).await;
    assert!(ok(hear(&mut alone).await));
    // Never a device's line: nobody is connected.
    assert_eq!(hub.feed.stats().connected, 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refused_token_or_a_second_spec_closes_the_line() {
    let hub = Hub::start(quick()).await;
    let mut bad = open(hub.addr).await;
    say(&mut bad, spec("sit_made_up")).await;
    let refused = hear(&mut bad).await;
    assert!(matches!(&refused, Some(FeedFrame::SecretIntakeReply(reply)) if !reply.ok), "{refused:?}");
    assert!(hear(&mut bad).await.is_none(), "closed at once on a refusal");

    let mut twice = open(hub.addr).await;
    say(&mut twice, spec("sit_good")).await;
    assert!(ok(hear(&mut twice).await));
    say(&mut twice, spec("sit_good")).await;
    let second = hear(&mut twice).await;
    assert!(matches!(&second, Some(FeedFrame::Bye(bye)) if bye.reason.contains("once")), "{second:?}");
    assert!(hear(&mut twice).await.is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn at_most_eight_form_lines_are_served_at_once() {
    let hub = Hub::start(quick()).await;
    // Eight lines told their spec, each waiting for its secret: every slot
    // is held.
    let mut held = Vec::new();
    for _ in 0..SECRET_INTAKE_LINES {
        let mut line = open(hub.addr).await;
        say(&mut line, spec("sit_good")).await;
        assert!(ok(hear(&mut line).await));
        held.push(line);
    }
    // A ninth is turned away before its frame is answered.
    let mut ninth = open(hub.addr).await;
    say(&mut ninth, spec("sit_good")).await;
    let turned = hear(&mut ninth).await;
    assert!(matches!(&turned, Some(FeedFrame::Bye(bye)) if bye.reason.contains("too many")), "{turned:?}");
    assert!(hear(&mut ninth).await.is_none());

    // A device's line is never held back by them.
    let mut owner = Client::dial(hub.addr, hello("owner")).await;
    let welcomed = loop {
        match owner.next(Duration::from_secs(5)).await {
            Some(FeedFrame::Welcome(_)) => break true,
            Some(_) => continue,
            None => break false,
        }
    };
    assert!(welcomed, "the owner's device connects while the forms are full");

    // One submits and closes: its slot is free again.
    let mut first = held.remove(0);
    say(&mut first, submit("sit_good")).await;
    assert!(ok(hear(&mut first).await));
    assert!(hear(&mut first).await.is_none());
    let end = Instant::now() + Duration::from_secs(5);
    loop {
        let mut again = open(hub.addr).await;
        say(&mut again, spec("sit_good")).await;
        if ok(hear(&mut again).await) {
            break;
        }
        assert!(Instant::now() < end, "a slot came free once a line closed");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}
