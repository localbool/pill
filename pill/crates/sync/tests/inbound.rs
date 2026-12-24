//! How much a connection may send: before its hello names a paired
//! device, no more than a hello is (so nobody unknown has the hub hold a
//! dictation's worth of bytes); after, a frame as large as a dictation.
//!
//! Run with `cargo test -p pill-sync --test inbound`.

mod common;

use std::time::Duration;

use common::*;
use pill_proto::client::{ClientFrame, GetRequest, Hello, Wanted};
use pill_sync::codec::encode;
use pill_sync::Packing;
use tokio_tungstenite::tungstenite::Message;

/// Bytes that do not deflate much, as base64 of a recording does not.
fn noise(len: usize) -> String {
    let mut x: u64 = 0x9e37_79b9_7f4a_7c15;
    (0..len)
        .map(|_| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            char::from(b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"[(x % 64) as usize])
        })
        .collect()
}

const PLAIN: Packing = Packing { deflate_over: usize::MAX, level: 1 };

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_oversized_first_frame_is_refused_before_hello_and_a_dictation_frame_is_taken_after() {
    let hub = Hub::start(quick()).await;

    // Before hello: a 2 MiB "hello" is never taken, whoever it says it is.
    let mut stranger = tokio::time::timeout(Duration::from_secs(20), Client::dial(hub.addr, Hello { token: noise(2 << 20), ..Hello::default() })).await.expect("the hub ends the line rather than stop reading");
    stranger.read_for(Duration::from_secs(2)).await;
    assert!(stranger.welcomed.is_none() && stranger.closed, "an oversized hello is not taken");

    let mut early = Client::dial(hub.addr, hello("owner")).await;
    let big = ClientFrame::Get(GetRequest { req: 1, what: Wanted::DictationTranscribe { project: None, thread: None, audio_base64: noise(3 << 20), mime_type: "audio/webm".into(), filename: None, skip_cleanup: None } });
    early.catch_up().await;
    assert!(early.welcomed.is_some(), "a small hello from a paired device is welcomed");

    // After hello: a 3 MiB dictation frame is read and answered, the line kept.
    tokio::time::timeout(Duration::from_secs(20), early.send_raw(Message::Binary(encode(&big, PLAIN).to_vec()))).await.expect("the frame is taken");
    assert!(
        early.until(Duration::from_secs(20), |client| client.failed.iter().any(|f| f.req == 1) || client.replies.contains_key(&1)).await,
        "the dictation frame was answered (bye: {:?})",
        early.bye
    );
    early.read_for(Duration::from_millis(200)).await;
    assert!(!early.closed, "the line stays open: {:?}", early.bye);

    // A stranger sending that frame before any hello is cut off.
    let raw = tokio::net::TcpStream::connect(hub.addr).await.unwrap();
    let (mut socket, _) = tokio_tungstenite::client_async(format!("ws://{}/", hub.addr), raw).await.unwrap();
    use futures_util::{SinkExt as _, StreamExt as _};
    let _ = tokio::time::timeout(Duration::from_secs(10), socket.send(Message::Binary(encode(&big, PLAIN).to_vec()))).await;
    let ended = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            match socket.next().await {
                Some(Ok(Message::Binary(_) | Message::Ping(_) | Message::Pong(_))) => continue,
                _ => return,
            }
        }
    })
    .await;
    assert!(ended.is_ok(), "the hub ends a line that sends megabytes before hello");
    hub.stop();
}
