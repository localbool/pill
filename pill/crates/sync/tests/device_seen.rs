//! What a line says tells the hub its device is in use, at most once every
//! `Config::seen_every`, and never for a device that says nothing.
//!
//! Run with `cargo test -p pill-sync --test device_seen`.

mod common;

use std::time::Duration;

use common::*;
use pill_sync::codec::pack;
use pill_sync::{Config, Packing};
use tokio_tungstenite::tungstenite::Message;

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_line_that_says_much_says_its_device_is_in_use_once_a_while() {
    // Longer than the test: nothing is said of either line, however much
    // one of them sends. Its hello was the first word of it.
    let hub = Hub::start(Config { seen_every: Duration::from_secs(600), ..quick() }).await;
    let mut busy = Client::dial(hub.addr, hello("owner")).await;
    busy.catch_up().await;
    for _ in 0..20 {
        busy.settle().await;
    }
    assert_eq!(hub.tokens.seen("owner"), 0);
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_line_in_use_past_the_wait_says_so_and_a_quiet_one_does_not() {
    let every = Duration::from_millis(300);
    let hub = Hub::start(Config { seen_every: every, ..quick() }).await;
    let owner = hub.record.owner.clone();
    hub.tokens.pair("quiet", &owner);
    let mut busy = Client::dial(hub.addr, hello("owner")).await;
    busy.catch_up().await;
    let mut quiet = Client::dial(hub.addr, hello("quiet")).await;
    quiet.catch_up().await;
    let quiet_said = hub.tokens.seen("quiet");

    tokio::time::sleep(every).await;
    // Many frames at once: one word of them.
    let began = std::time::Instant::now();
    for _ in 0..10 {
        busy.settle().await;
    }
    let most = 1 + (began.elapsed().as_millis() / every.as_millis()) as usize;
    let said = hub.tokens.seen("owner");
    assert!((1..=most + 1).contains(&said), "said {said} times, at most {most}");
    assert_eq!(hub.tokens.seen("quiet"), quiet_said, "a line that sent nothing says nothing");
    hub.stop();
}

/// A message that does not read is no word of a device in use, whether the
/// line stays open after it or closes on it; the next that reads is.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_message_that_does_not_read_does_not_say_its_device_is_in_use() {
    let every = Duration::from_millis(200);
    let hub = Hub::start(Config { seen_every: every, ..quick() }).await;
    let mut client = Client::dial(hub.addr, hello("owner")).await;
    client.catch_up().await;
    tokio::time::sleep(every).await;
    let said = hub.tokens.seen("owner");
    // A read whose id is bad: answered as failed, the line left open.
    let bad = r#"{"t":"get","req":11,"what":"threads","threads":["thr_bad"]}"#;
    client.send_raw(Message::Binary(pack(bad.as_bytes(), Packing::default()).to_vec())).await;
    assert!(client.until(Duration::from_secs(5), |c| c.replies.contains_key(&11)).await, "the bad read was not answered");
    assert_eq!(hub.tokens.seen("owner"), said, "a read that failed to parse said so");
    client.settle().await;
    assert_eq!(hub.tokens.seen("owner"), said + 1, "a frame that reads says so");
    // Not a frame at all: the line closes.
    tokio::time::sleep(every).await;
    client.send_raw(Message::Binary(vec![1, 0, b'{'])).await;
    assert!(client.until(Duration::from_secs(5), |c| c.bye.is_some() || c.closed).await, "the line was not closed");
    assert_eq!(hub.tokens.seen("owner"), said + 1, "a message that is no frame said so");
    hub.stop();
}
