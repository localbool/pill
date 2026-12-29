//! A line on a slow link (`slow_link_tuning`): what is live is gathered into
//! fewer frames, a catch-up comes in smaller ones, answers are deflated
//! harder, and what the client holds is what any other's does. A client that
//! never says so, or never agreed the feature, is sent everything as before.

mod common;

use std::time::Duration;

use common::*;
use pill_proto::client::{ClientFrame, FeedFrame, GetRequest, Have, Hello, Pace, ThreadPageBucket, Wanted, CLIENT_FEATURES, SLOW_LINK_TUNING_FEATURE};
use pill_proto::*;
use pill_sync::Config;

fn agreed(token: &str) -> Hello {
    Hello { features: vec![SLOW_LINK_TUNING_FEATURE.into()], ..hello(token) }
}

fn pace(low_bandwidth: bool) -> ClientFrame {
    ClientFrame::Pace(Pace { low_bandwidth, ..Pace::default() })
}

/// Batches 10 ms apart, gathered for 300 ms on a slow line. Nothing is kept
/// warm, so pieces come of the threads on screen alone.
fn gathering() -> Config {
    Config { slow_batch: Duration::from_millis(300), warm_every: Duration::from_secs(3_600), choose_every: Duration::from_secs(3_600), ..quick() }
}

fn count(client: &Client, kind: &str) -> u64 {
    client.by_kind.get(kind).map_or(0, |(frames, _)| *frames)
}

/// What a client went through was as the frames' rules have it.
fn sound(client: &Client) {
    assert!(client.broken.is_empty(), "{:?}", client.broken);
    assert_eq!(client.behind, 0, "never behind");
}

#[test]
fn the_defaults_leave_room_for_a_satellite_link() {
    let config = Config::default();
    assert_eq!((config.hello_within, config.stall), (Duration::from_secs(20), Duration::from_secs(12)));
    assert_eq!((config.batch, config.slow_batch), (Duration::from_millis(100), Duration::from_millis(600)));
    assert_eq!((config.chunk_bytes, config.parts_chunk_bytes, config.slow_chunk_bytes), (256 * 1024, 768 * 1024, 128 * 1024));
    assert_eq!((config.packing.level, config.slow_level), (1, 6));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_feature_is_said_to_a_client_that_named_it() {
    assert!(CLIENT_FEATURES.contains(&SLOW_LINK_TUNING_FEATURE));
    let hub = Hub::start(quick()).await;
    for (hello, says) in [(agreed("owner"), true), (hello("owner"), false)] {
        let mut client = Client::dial(hub.addr, hello).await;
        client.catch_up().await;
        let features = client.welcomed.clone().expect("a welcome").features;
        assert_eq!(features.iter().any(|f| f == SLOW_LINK_TUNING_FEATURE), says, "{features:?}");
    }
}

/// A thread at work changes its row over and over: a slow line hears of it
/// in few frames, each saying the row once, and ends up with the same rows.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn live_rows_are_gathered_on_a_slow_line_alone() {
    let hub = Hub::start(gathering()).await;
    let threads: Vec<ThreadId> = (0..3).map(|n| hub.record.thread(None, &format!("Thread {n}"))).collect();
    hub.level().await;
    let mut slow = Client::dial(hub.addr, agreed("owner")).await;
    let mut plain = Client::dial(hub.addr, agreed("owner")).await;
    // It says so having agreed nothing: it is not heard.
    let mut older = Client::dial(hub.addr, hello("owner")).await;
    for client in [&mut slow, &mut plain, &mut older] {
        client.catch_up().await;
        client.settle().await;
    }
    slow.send(pace(true)).await;
    older.send(pace(true)).await;
    slow.settle().await;
    older.settle().await;
    let before = [count(&slow, "rows"), count(&plain, "rows"), count(&older, "rows")];
    slow.changes.clear();

    let record = hub.record.clone();
    let writer = tokio::spawn(async move {
        for n in 0..45 {
            for thread in &threads {
                record.rename(thread, &format!("Title {n}"));
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    });
    writer.await.unwrap();
    let rev = hub.record.rev();
    for client in [&mut slow, &mut plain, &mut older] {
        client.reach(rev).await;
        client.assert_holds(&hub.record);
        sound(client);
    }
    let sent = [count(&slow, "rows") - before[0], count(&plain, "rows") - before[1], count(&older, "rows") - before[2]];
    assert!(sent[1] > 20 && sent[2] > 20, "any other line is sent each batch: {sent:?}");
    assert!(sent[0] * 3 < sent[1] && sent[0] * 3 < sent[2], "a slow line's are gathered: {sent:?}");
    // Each frame said each row once at most: no more puts than three a frame.
    let puts = slow.changes.iter().filter(|c| matches!(c, Change::Put { row: AnyRow::Thread(_) })).count() as u64;
    assert!(puts <= 3 * sent[0], "{puts} thread rows in {} frames", sent[0]);
}

/// The words of a thread on screen come joined, whole and in order.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn live_pieces_are_gathered_whole_and_in_order() {
    let hub = Hub::start(gathering()).await;
    let thread = hub.record.thread(None, "At work");
    hub.level().await;
    let mut slow = Client::dial(hub.addr, agreed("owner")).await;
    let mut plain = Client::dial(hub.addr, agreed("owner")).await;
    slow.catch_up().await;
    plain.catch_up().await;
    slow.send(pace(true)).await;
    slow.open(&thread, 0).await;
    plain.open(&thread, 0).await;
    slow.settle().await;
    plain.settle().await;
    let (at, before) = ((slow.tail(&thread).frames, plain.tail(&thread).frames), hub.store.last(&thread));

    let mut last = before;
    for n in 0..60 {
        last = hub.store.say(&thread, 1, true, &format!("word{n} "));
        tokio::time::sleep(Duration::from_millis(15)).await;
    }
    slow.reach_piece(&thread, last).await;
    plain.reach_piece(&thread, last).await;
    let text = hub.store.text(&thread, 0, last);
    assert_eq!(slow.tail(&thread).text(), text);
    assert_eq!(plain.tail(&thread).text(), text);
    assert_eq!(slow.tail(&thread).holes, 0);
    sound(&slow);
    let sent = (slow.tail(&thread).frames - at.0, plain.tail(&thread).frames - at.1);
    assert!(sent.0 * 4 < sent.1, "{sent:?}");
}

/// Many large pieces in one spell of gathering go before their time, so none
/// falls off the tail's start while it waits.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_flood_of_pieces_leaves_no_hole_on_a_slow_line() {
    let hub = Hub::start(Config { slow_batch: Duration::from_secs(2), ..gathering() }).await;
    let thread = hub.record.thread(None, "At work");
    hub.level().await;
    let mut slow = Client::dial(hub.addr, agreed("owner")).await;
    slow.catch_up().await;
    slow.send(pace(true)).await;
    slow.open(&thread, 0).await;
    slow.settle().await;
    let mut last = 0;
    // Far more than a tail keeps (64 KiB), some of it at a time.
    for n in 0..150u64 {
        last = hub.store.say(&thread, n + 1, false, &noise(n, 2_000));
        tokio::time::sleep(Duration::from_millis(4)).await;
    }
    slow.reach_piece(&thread, last).await;
    assert_eq!(slow.tail(&thread).holes, 0, "nothing was lost off the tail's start");
    sound(&slow);
}

/// `pieces` said one after another, `every` apart, reach a slow line whole.
async fn whole_on_a_slow_line(every: Duration, pieces: &[String]) {
    let hub = Hub::start(Config { slow_batch: Duration::from_secs(2), ..gathering() }).await;
    let thread = hub.record.thread(None, "At work");
    hub.level().await;
    let mut slow = Client::dial(hub.addr, agreed("owner")).await;
    slow.catch_up().await;
    slow.send(pace(true)).await;
    slow.open(&thread, 0).await;
    slow.settle().await;
    let mut last = 0;
    for (n, words) in pieces.iter().enumerate() {
        last = hub.store.say(&thread, n as u64 + 1, false, words);
        tokio::time::sleep(every).await;
    }
    slow.reach_piece(&thread, last).await;
    assert_eq!(slow.tail(&thread).holes, 0, "nothing was lost off the tail's start");
    assert_eq!(slow.tail(&thread).text(), hub.store.text(&thread, 0, last));
    sound(&slow);
}

/// Text that deflates to next to nothing fills a tail as any other does: it
/// is counted as the tail counts it, not as it is sent.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn pieces_that_deflate_well_leave_no_hole_on_a_slow_line() {
    let line = |n: usize| format!("    let value_{n} = compute(value, {n}); // as before\n").repeat(400)[..16_000].to_owned();
    whole_on_a_slow_line(Duration::from_millis(20), &(0..6).map(line).collect::<Vec<_>>()).await;
}

/// What is gathered goes once it is much as a tail counts it, however little
/// it deflates to, and long before a tail is full: not only at its time.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn pieces_that_deflate_well_go_before_their_time_on_a_slow_line() {
    let hub = Hub::start(Config { slow_batch: Duration::from_secs(3_600), ..gathering() }).await;
    let thread = hub.record.thread(None, "At work");
    hub.level().await;
    let mut slow = Client::dial(hub.addr, agreed("owner")).await;
    slow.catch_up().await;
    slow.send(pace(true)).await;
    slow.open(&thread, 0).await;
    slow.settle().await;
    // The answer to a ping says the open was heard, not that its thread's tail was joined.
    assert!(slow.until(Duration::from_secs(5), |c| c.tail(&thread).frames > 0).await, "opened");
    // 48 KB in all, less than a tail keeps. One may go at once; any three
    // are over the 32 KiB that a slow line gathers.
    let mut said = Vec::new();
    for n in 0..4 {
        said.push(hub.store.say(&thread, n + 1, false, &"the same words ".repeat(800)));
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(slow.until(Duration::from_secs(5), |c| c.last_of(&thread) >= said[2]).await, "at {} of {said:?}", slow.last_of(&thread));
    assert_eq!(slow.tail(&thread).holes, 0);
    sound(&slow);
}

/// One piece larger than a whole tail lets every other go from it: those a
/// slow line gathers are sent first.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn small_pieces_gathered_go_before_one_that_fills_the_tail() {
    let mut pieces: Vec<String> = (0..5).map(|n| format!("small {n} ")).collect();
    pieces.push("a large one ".repeat(6_000));
    pieces.push("the last".into());
    whole_on_a_slow_line(Duration::from_millis(10), &pieces).await;
}

/// A quiet slow line that gathers more batches than it may hold is caught up
/// at once, though nothing it is sent would show that it is behind.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_slow_line_that_gathers_too_many_batches_is_caught_up_at_once() {
    let hub = Hub::start(Config { slow_batch: Duration::from_secs(3_600), held_most: 4, ..gathering() }).await;
    let thread = hub.record.thread(None, "A thread");
    hub.level().await;
    let mut slow = Client::dial(hub.addr, agreed("owner")).await;
    slow.catch_up().await;
    slow.settle().await;
    slow.send(pace(true)).await;
    slow.settle().await;
    // One goes at once, four are gathered, and the next is one too many.
    for n in 0..6 {
        hub.record.rename(&thread, &format!("Title {n}"));
        hub.level().await;
    }
    let rev = hub.record.rev();
    assert!(slow.until(Duration::from_secs(5), |c| c.rev >= rev).await, "at {} of {rev}", slow.rev);
    slow.assert_holds(&hub.record);
    assert!(slow.broken.is_empty(), "{:?}", slow.broken);
}

/// A line no longer slow is sent what waited at once, and each batch after.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_line_no_longer_slow_is_sent_what_waited_at_once() {
    let hub = Hub::start(Config { slow_batch: Duration::from_secs(3_600), ..gathering() }).await;
    let thread = hub.record.thread(None, "A thread");
    hub.level().await;
    let mut client = Client::dial(hub.addr, agreed("owner")).await;
    client.catch_up().await;
    client.send(pace(true)).await;
    client.open(&thread, 0).await;
    client.settle().await;
    // The first goes at once; what follows waits.
    hub.record.rename(&thread, "One");
    client.reach(hub.record.rev()).await;
    hub.record.rename(&thread, "Two");
    let last = hub.store.say(&thread, 1, true, "words");
    hub.level().await;
    let was = client.rev;
    client.read_for(Duration::from_millis(200)).await;
    assert_eq!(client.rev, was, "gathered still");
    client.send(pace(false)).await;
    client.reach(hub.record.rev()).await;
    client.reach_piece(&thread, last).await;
    for title in ["Three", "Four"] {
        hub.record.rename(&thread, title);
        client.reach(hub.record.rev()).await;
    }
    client.assert_holds(&hub.record);
    sound(&client);
}

/// Said in the hello, the catch-up itself comes in smaller frames, deflated
/// harder; a client that did not agree the feature is sent it as before.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_catch_up_is_cut_for_the_link_when_the_hello_says_so() {
    let hub = Hub::start(quick()).await;
    for n in 0..2_500 {
        hub.record.thread(None, &format!("Thread {n} with a title of some length, as threads have"));
    }
    hub.level().await;
    let mut largest = Vec::new();
    let mut wire = Vec::new();
    let ways = [Hello { low_bandwidth: true, ..agreed("owner") }, agreed("owner"), Hello { low_bandwidth: true, ..hello("owner") }];
    for hello in ways {
        let mut client = Client::dial(hub.addr, Hello { parts: true, ..hello }).await;
        let mut most = 0;
        while client.caught_up == 0 {
            let frame = client.next(Duration::from_secs(30)).await.expect("the catch-up goes on");
            if matches!(frame, FeedFrame::Rows(_)) {
                most = most.max(client.last_json);
            }
        }
        assert_eq!(client.rev, hub.record.rev());
        sound(&client);
        largest.push(most);
        wire.push(client.by_kind["rows (catch-up)"].1);
    }
    assert!(largest[0] <= 130 * 1024, "{largest:?}");
    assert!(largest[1] > 256 * 1024 && largest[2] > 256 * 1024, "{largest:?}");
    assert!(wire[0] < wire[1] && wire[0] < wire[2], "deflated harder: {wire:?}");
}

/// A large page read from the copy goes plain on any other line, deflated on
/// a slow one; and though it is packed off the copy's lock, no batch after it
/// gets ahead of it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_large_page_is_deflated_on_a_slow_line_and_never_overtaken() {
    let hub = Hub::start(Config { slow_batch: Duration::from_millis(5), ..gathering() }).await;
    let threads: Vec<ThreadId> = (0..200).map(|n| hub.record.thread(None, &format!("Thread {n} {}", "of some length ".repeat(10)))).collect();
    hub.level().await;
    let page = |req: u64| {
        ClientFrame::Get(GetRequest {
            req,
            what: Wanted::ThreadsPage { project: None, home_only: false, bucket: ThreadPageBucket::All, outcome: None, after: None, limit: Some(200), query: None, hidden_hub: None, contact: None, channel: None, routine: None, origin_thread: None, search_kind: None },
        })
    };
    let mut slow = Client::dial(hub.addr, agreed("owner")).await;
    let mut plain = Client::dial(hub.addr, agreed("owner")).await;
    slow.catch_up().await;
    plain.catch_up().await;
    slow.send(pace(true)).await;
    let mut bytes = Vec::new();
    for client in [&mut slow, &mut plain] {
        client.settle().await;
        client.send(page(1)).await;
        assert!(client.until(Duration::from_secs(10), |c| c.replies.contains_key(&1)).await);
        let FeedFrame::ThreadsPage(got) = &client.replies[&1] else { panic!("{:?}", client.replies[&1]) };
        assert!(got.rows.len() >= 200, "{}", got.rows.len());
        bytes.push(client.by_kind["threads_page"].1);
    }
    assert!(bytes[1] > 64 * 1024, "large: {bytes:?}");
    assert!(bytes[0] * 3 < bytes[1], "{bytes:?}");

    // While the record moves on, page after page.
    let record = hub.record.clone();
    let writer = tokio::spawn(async move {
        for n in 0..150 {
            record.rename(&threads[n % 200], &format!("Changed {n}"));
            tokio::time::sleep(Duration::from_millis(4)).await;
        }
    });
    for req in 2..60 {
        slow.send(page(req)).await;
        assert!(slow.until(Duration::from_secs(10), |c| c.replies.contains_key(&req)).await);
        let FeedFrame::ThreadsPage(got) = &slow.replies[&req] else { panic!("{:?}", slow.replies[&req]) };
        assert!(slow.rev <= got.rev, "a batch to {} came before a page read at {}", slow.rev, got.rev);
    }
    writer.await.unwrap();
    slow.reach(hub.record.rev()).await;
    slow.assert_holds(&hub.record);
    sound(&slow);
}

/// A client that drops and comes back on a slow line builds on what it held.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_slow_line_that_drops_mid_gathering_loses_nothing() {
    let hub = Hub::start(Config { slow_batch: Duration::from_secs(3_600), ..gathering() }).await;
    let thread = hub.record.thread(None, "A thread");
    hub.level().await;
    let mut client = Client::dial(hub.addr, Hello { low_bandwidth: true, ..agreed("owner") }).await;
    client.catch_up().await;
    client.settle().await;
    for title in ["One", "Two", "Three"] {
        hub.record.rename(&thread, title);
        hub.level().await;
    }
    client.settle().await;
    assert!(client.rev < hub.record.rev(), "some of it waits");
    let have: Have = client.have;
    let rows = client.rows.clone();
    drop(client);
    let mut again = Client::dial(hub.addr, Hello { have, low_bandwidth: true, ..agreed("owner") }).await;
    again.rows = rows;
    again.catch_up().await;
    assert!(again.resets.is_empty(), "sent as changes: {:?}", again.resets);
    again.assert_holds(&hub.record);
    sound(&again);
}
