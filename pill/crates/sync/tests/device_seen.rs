//! What a line says tells the hub its device is in use, at most once every
//! `Config::seen_every`, and never for a device that says nothing.
//!
//! Run with `cargo test -p pill-sync --test device_seen`.

mod common;

use std::time::Duration;

use common::*;
use pill_sync::Config;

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
