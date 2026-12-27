//! A thread's pieces: putting one on screen, live pieces, older pages, and
//! the threads kept warm.

mod common;

use std::time::Duration;

use common::*;
use pill_proto::client::{ClientFrame, DetailRequest, FeedFrame, Hello, PageRequest, Pieces, View};
use pill_proto::command::OnThread;
use pill_proto::wire::ActionDetail;
use pill_proto::*;
use pill_sync::{Config, Warmth};
use tokio_tungstenite::tungstenite::Message;

/// Settings with no warm set: a thread is held only while a client has it
/// on screen.
fn cold() -> Config {
    Config { warmth: Warmth { most: 0, ..Warmth::default() }, ..quick() }
}

/// [`cold`], and nothing is kept of a thread no client holds.
fn forgetful() -> Config {
    Config { idle_tails: 0, ..cold() }
}

fn page(client: &Client, req: u64) -> Pieces {
    match client.replies.get(&req) {
        Some(FeedFrame::Pieces(pieces)) => pieces.clone(),
        other => panic!("request {req} was answered with {other:?}"),
    }
}

/// The text of a run of pieces.
fn text_of(pieces: &Pieces) -> String {
    pieces
        .pieces
        .iter()
        .filter_map(|piece| match &piece.entry {
            Some(pill_proto::transcript::EntryBody::Text { text }) => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

/// Asserts a client's run of a thread is whole, and is the hub's pieces.
fn assert_run(client: &Client, hub: &Hub, thread: &ThreadId) -> Tail {
    let tail = client.tail(thread);
    assert!(client.broken.is_empty(), "rules of the frames were broken: {:?}", client.broken);
    assert!(tail.whole(), "the run of {thread} has a gap or a piece twice");
    assert_eq!((tail.holes, tail.repeats), (0, 0), "the run of {thread} started anew");
    assert_eq!(tail.last, hub.store.last(thread), "the run of {thread} is not at the hub's last piece");
    assert_eq!(tail.text(), hub.store.text(thread, tail.after, tail.last), "the text of {thread} differs");
    tail
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_thread_opened_in_the_middle_of_a_turn_has_no_gap_and_nothing_twice_and_closed_gets_nothing_more() {
    let hub = Hub::start(forgetful()).await;
    let thread = hub.record.thread(None, "Writing");
    // The hub's store can be read only a little after a piece arrived, as
    // one that writes in groups has it.
    hub.store.written_after(Duration::from_millis(30));
    hub.store.fill(&thread, 600, 12);
    let mut client = Client::dial(hub.addr, hello("owner")).await;
    client.catch_up().await;

    // A turn: a few pieces every millisecond.
    let store = hub.store.clone();
    let writing = thread.clone();
    let writer = tokio::spawn(async move {
        for n in 0..1_800u64 {
            store.fill(&writing, 1, 12);
            if n % 3 == 0 {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        }
    });
    tokio::time::sleep(Duration::from_millis(150)).await;
    let at_open = hub.store.last(&thread);
    client.open(&thread, 0).await;
    while !writer.is_finished() {
        client.next(Duration::from_millis(20)).await;
    }
    writer.await.unwrap();
    let last = hub.store.last(&thread);
    assert_eq!(last, 2_400);
    client.reach_piece(&thread, last).await;
    let tail = assert_run(&client, &hub, &thread);
    // It began with the last screenful as of the opening, not the thread.
    assert!(tail.after > 0 && tail.after + 1_000 > at_open, "opened at {at_open}, sent from {}", tail.after);
    assert!(tail.live);
    let live = client.by_kind.get("piece").map_or(0, |kind| kind.0);
    assert!(live > 500, "only {live} pieces came one by one");
    assert_eq!(hub.feed.stats().holes, 0);

    // Off the screen: nothing more comes, and the feed lets the thread go.
    client.close(&thread).await;
    client.settle().await;
    let had = client.tail(&thread);
    hub.store.fill(&thread, 60, 12);
    client.read_for(Duration::from_millis(300)).await;
    let now = client.tail(&thread);
    assert_eq!((now.last, now.frames), (had.last, had.frames), "pieces came for a thread that was closed");
    assert_eq!(hub.feed.stats().tails, 0, "the feed still keeps the thread");

    // On screen again with what it has: only what it lacks comes.
    client.open(&thread, had.last).await;
    client.reach_piece(&thread, 2_460).await;
    let tail = assert_run(&client, &hub, &thread);
    assert_eq!(tail.after, had.after);
    assert_eq!(tail.frames, had.frames + 1);
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn pieces_the_hub_did_not_pass_on_are_read_and_put_in_their_place() {
    let hub = Hub::start(forgetful()).await;
    let thread = hub.record.thread(None, "Writing");
    hub.store.fill(&thread, 40, 8);
    let mut client = Client::dial(hub.addr, hello("owner")).await;
    client.catch_up().await;
    client.open(&thread, 0).await;
    client.reach_piece(&thread, 40).await;

    // Every fifth piece is not passed on to the feed.
    hub.store.drop_every(5);
    for n in 0..600 {
        hub.store.fill(&thread, 1, 8);
        if n % 4 == 0 {
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
    }
    hub.store.drop_every(0);
    hub.store.fill(&thread, 1, 8);
    client.reach_piece(&thread, 641).await;
    assert_run(&client, &hub, &thread);
    let stats = hub.feed.stats();
    assert!(stats.fills >= 50, "pieces were read only {} times", stats.fills);
    assert_eq!(stats.holes, 0);

    // A listener with no room is let go by the hub. The feed listens
    // again and reads what passed, with no further piece to show it.
    client.close(&thread).await;
    client.settle().await;
    hub.store.room(4);
    let frames = client.tail(&thread).frames;
    client.open(&thread, 641).await;
    assert!(client.until(Duration::from_secs(5), |c| c.tails[&thread].frames > frames).await);
    let listens = hub.store.listens();
    // Three hundred pieces at once: more than the line holds.
    hub.store.fill(&thread, 300, 8);
    client.reach_piece(&thread, 941).await;
    assert_run(&client, &hub, &thread);
    assert!(hub.store.listens() > listens, "the feed did not listen again");
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_thread_not_held_opens_with_its_last_screenful_and_older_pieces_come_by_range() {
    let hub = Hub::start(cold()).await;
    let thread = hub.record.thread(None, "A long one");
    hub.store.fill(&thread, 2_000, 10);
    let mut client = Client::dial(hub.addr, hello("owner")).await;
    client.catch_up().await;
    assert_eq!(client.welcomed.as_ref().map(|welcome| welcome.screenful), Some(400));

    let reads = hub.store.reads();
    client.open(&thread, 0).await;
    client.reach_piece(&thread, 2_000).await;
    let tail = assert_run(&client, &hub, &thread);
    // One frame: the last 400 stored pieces, their text joined block by
    // block, from one read of the hub's store.
    assert_eq!((tail.frames, tail.after, tail.last, tail.live), (1, 1_600, 2_000, true));
    assert_eq!(tail.pieces.len(), 40);
    assert_eq!(hub.store.reads() - reads, 1);

    // Older pieces, by range.
    let ask = |req: u64, before: u64, limit: Option<u32>| {
        ClientFrame::Page(PageRequest { req, thread: thread.clone(), before: Some(before), after: None, around: None, limit })
    };
    client.send(ask(1, 1_601, None)).await;
    client.send(ask(2, 1_201, Some(5_000))).await;
    client.send(ask(3, 201, Some(500))).await;
    client.send(ask(4, 1, None)).await;
    assert!(client.until(Duration::from_secs(10), |c| (1..=4).all(|req| c.replies.contains_key(&req))).await);
    assert!(client.broken.is_empty(), "{:?}", client.broken);
    let ends = |pieces: &Pieces| (pieces.after, pieces.pieces.last().map_or(pieces.after, |piece| piece.seq));
    // Without a number: a screenful.
    let first = page(&client, 1);
    assert_eq!(ends(&first), (1_200, 1_600));
    assert!(!first.live);
    assert_eq!(text_of(&first), hub.store.text(&thread, 1_200, 1_600));
    // More than a page may hold: as many as it may.
    let second = page(&client, 2);
    assert_eq!(ends(&second), (200, 1_200));
    assert_eq!(text_of(&second), hub.store.text(&thread, 200, 1_200));
    // More than there are: what there is.
    assert_eq!(ends(&page(&client, 3)), (0, 200));
    // Before the first: nothing.
    let none = page(&client, 4);
    assert_eq!((none.after, none.pieces.len()), (0, 0));
    // The pages changed nothing of what is held live.
    assert_eq!(client.tail(&thread).after, 1_600);

    // A screenful is bounded in bytes too: of a thread whose pieces are
    // large, fewer are sent.
    let wide = hub.record.thread(None, "Large pieces");
    for block in 1..=100 {
        hub.store.say(&wide, block, false, &"x".repeat(4_000));
    }
    client.open(&wide, 0).await;
    client.reach_piece(&wide, 100).await;
    let tail = assert_run(&client, &hub, &wide);
    assert!((10..=16).contains(&tail.stored()), "{} pieces of 4,000 bytes came", tail.stored());

    // A thread with no pieces opens empty, and its first piece comes live.
    let empty = hub.record.thread(None, "Not begun");
    client.open(&empty, 0).await;
    assert!(client.until(Duration::from_secs(5), |c| c.tails.get(&empty).is_some_and(|tail| tail.live)).await);
    hub.store.say(&empty, 1, true, "It begins.");
    client.reach_piece(&empty, 1).await;
    assert_run(&client, &hub, &empty);
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_page_of_large_pieces_holds_the_nearest_that_fit() {
    let hub = Hub::start(Config { page_bytes: 20_000, ..cold() }).await;
    let thread = hub.record.thread(None, "Large pieces");
    for block in 1..=50 {
        hub.store.say(&thread, block, false, &"x".repeat(4_000));
    }
    let mut client = Client::dial(hub.addr, hello("owner")).await;
    client.catch_up().await;
    let ask = |req: u64, before: u64, limit: u32| {
        ClientFrame::Page(PageRequest { req, thread: thread.clone(), before: Some(before), after: None, around: None, limit: Some(limit) })
    };
    // Forty were asked for. Four of 4,000 bytes fit 20,000: the four
    // nearest, and the page says where it starts.
    client.send(ask(1, 51, 40)).await;
    assert!(client.until(Duration::from_secs(5), |c| c.replies.contains_key(&1)).await);
    let first = page(&client, 1);
    assert_eq!(first.pieces.len(), 4);
    assert_eq!((first.after, first.pieces[0].seq, first.pieces[3].seq), (46, 47, 50));
    // Reading on from where it starts loses nothing.
    client.send(ask(2, first.after + 1, 40)).await;
    assert!(client.until(Duration::from_secs(5), |c| c.replies.contains_key(&2)).await);
    let second = page(&client, 2);
    assert_eq!((second.after, second.pieces.len(), second.pieces[3].seq), (42, 4, 46));
    // A piece larger than the bound comes by itself.
    hub.store.say(&thread, 51, false, &"y".repeat(30_000));
    client.send(ask(3, 52, 40)).await;
    assert!(client.until(Duration::from_secs(5), |c| c.replies.contains_key(&3)).await);
    let third = page(&client, 3);
    assert_eq!((third.after, third.pieces.len(), third.pieces[0].seq), (50, 1, 51));
    assert!(client.broken.is_empty(), "{:?}", client.broken);
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_thread_gone_back_to_opens_with_no_read_and_one_archived_is_not_kept() {
    let hub = Hub::start(cold()).await;
    let threads: Vec<ThreadId> = (0..3).map(|n| hub.record.thread(None, &format!("Thread {n}"))).collect();
    for thread in &threads {
        hub.store.fill(thread, 40, 10);
    }
    let mut client = Client::dial(hub.addr, hello("owner")).await;
    client.catch_up().await;
    client.reach(hub.record.rev()).await;
    for thread in &threads {
        client.open(thread, 0).await;
        client.reach_piece(thread, 40).await;
        client.close(thread).await;
    }
    client.settle().await;
    let kept = |hub: &Hub| (hub.feed.stats().tails, hub.feed.stats().tails_idle);
    assert_eq!(kept(&hub), (3, 3));

    // What comes meanwhile is there on the way back, for another client
    // too, and nothing is read.
    hub.store.fill(&threads[0], 25, 10);
    let reads = hub.store.reads();
    client.open(&threads[0], 40).await;
    client.reach_piece(&threads[0], 65).await;
    assert_run(&client, &hub, &threads[0]);
    let mut other = Client::dial(hub.addr, hello("owner")).await;
    other.catch_up().await;
    other.open(&threads[1], 0).await;
    other.reach_piece(&threads[1], 40).await;
    assert_run(&other, &hub, &threads[1]);
    assert_eq!(hub.store.reads(), reads, "going back to a thread read the hub's store");
    assert_eq!(kept(&hub), (3, 1));

    // Archived: one no client holds goes at once, one on screen once it is
    // closed.
    for thread in [&threads[2], &threads[0]] {
        hub.record.ok(hub.record.owner(), Command::ThreadArchive(OnThread { thread: thread.clone() }));
    }
    client.reach(hub.record.rev()).await;
    for _ in 0..500 {
        if kept(&hub) == (2, 0) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(kept(&hub), (2, 0));
    client.close(&threads[0]).await;
    client.settle().await;
    assert_eq!(kept(&hub), (1, 0));
    hub.stop();
}

/// Pieces written over in the hub's store reach no client as they were from
/// the moment that is done, whether another client has the thread on screen,
/// it is warm, or it is kept for whoever comes back.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn pieces_written_over_are_sent_to_no_one_as_they_were() {
    // One warm thread, the project's Hive: the others are held only while on
    // screen.
    let hub = Hub::start(Config { warmth: Warmth { most: 1, ..Warmth::default() }, ..quick() }).await;
    let project = hub.record.project("A launch");
    let (warm, open, left) = (hub.record.hive(&project, "Warm"), hub.record.thread(None, "On screen"), hub.record.thread(None, "Gone back to"));
    for thread in [&warm, &open, &left] {
        hub.store.fill(thread, 40, 10);
    }
    hub.level().await;
    let mut client = Client::dial(hub.addr, hello("owner")).await;
    client.catch_up().await;
    client.reach_piece(&warm, 40).await;
    for thread in [&open, &left] {
        client.open(thread, 0).await;
        client.reach_piece(thread, 40).await;
    }
    client.close(&left).await;
    client.settle().await;
    assert_eq!((client.warm.clone(), hub.feed.stats().tails_idle), (vec![warm.clone()], 1));

    for round in 0..10 {
        let words = format!("[redacted {round}] ");
        hub.store.write_over(&warm, &words);
        let mut other = Client::dial(hub.addr, hello("owner")).await;
        other.catch_up().await;
        for thread in [&open, &left] {
            hub.store.write_over(thread, &words);
            other.open(thread, 0).await;
        }
        for thread in [&warm, &open, &left] {
            other.reach_piece(thread, 40).await;
            assert_eq!(other.tail(thread).text(), words.repeat(40), "{thread} came as it was");
            assert_run(&other, &hub, thread);
        }
    }

    // The client that had them all along goes on with what comes next, and
    // is sent nothing twice.
    client.open(&left, 40).await;
    for thread in [&warm, &open, &left] {
        hub.store.fill(thread, 5, 10);
        client.reach_piece(thread, 45).await;
        let tail = client.tail(thread);
        assert!(client.broken.is_empty() && tail.whole(), "{:?}", client.broken);
        assert_eq!((tail.last, tail.holes, tail.repeats), (45, 0, 0));
        assert!(tail.text().ends_with("w41 w42 w43 w44 w45 "));
    }
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_thread_closed_and_opened_again_at_once_is_sent_nothing_twice() {
    let hub = Hub::start(cold()).await;
    let thread = hub.record.thread(None, "Writing");
    hub.store.written_after(Duration::from_millis(10));
    hub.store.fill(&thread, 100, 9);
    let mut client = Client::dial(hub.addr, hello("owner")).await;
    client.catch_up().await;
    tokio::time::sleep(Duration::from_millis(20)).await;
    client.open(&thread, 0).await;
    client.reach_piece(&thread, 100).await;

    let store = hub.store.clone();
    let writing = thread.clone();
    let writer = tokio::spawn(async move {
        for n in 0..2_000u64 {
            store.fill(&writing, 1, 9);
            if n % 2 == 0 {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        }
    });
    // Off the screen and on again, over and over, with pieces on their
    // way each time.
    let mut turns = 0;
    while !writer.is_finished() {
        client.read_for(Duration::from_millis(15)).await;
        client.close(&thread).await;
        let have = client.last_of(&thread);
        client.open(&thread, have).await;
        turns += 1;
    }
    writer.await.unwrap();
    assert!(turns >= 10, "the thread was closed and opened only {turns} times");
    client.reach_piece(&thread, 2_100).await;
    let tail = assert_run(&client, &hub, &thread);
    assert_eq!(tail.after, 0);
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_thread_whose_pieces_cannot_be_read_says_so_and_opens_once_they_can() {
    let hub = Hub::start(cold()).await;
    let thread = hub.record.thread(None, "Out of reach");
    hub.store.fill(&thread, 20, 5);
    let mut client = Client::dial(hub.addr, hello("owner")).await;
    client.catch_up().await;
    hub.store.fail_next_reads(1_000_000);
    client.open(&thread, 0).await;
    assert!(client.until(Duration::from_secs(10), |c| !c.failed.is_empty()).await, "no failure was said");
    assert_eq!(client.failed[0].thread.as_ref(), Some(&thread));
    assert!(!client.failed[0].reason.is_empty());
    assert_eq!(client.last_of(&thread), 0);

    hub.store.fail_next_reads(0);
    client.open(&thread, 0).await;
    client.reach_piece(&thread, 20).await;
    assert_run(&client, &hub, &thread);
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn what_an_action_was_given_and_returned_comes_only_when_asked_for() {
    let hub = Hub::start(cold()).await;
    let thread = hub.record.thread(None, "Doing");
    hub.store.say(&thread, 1, false, "Listing them.");
    let detail = ActionDetail {
        tool: "shell".into(),
        input: Some(serde_json::json!({ "command": "ls" })),
        output: Some("a line of a long listing\n".repeat(4_000)),
        exit_code: Some(0),
        closed_by_node: false,
        ..ActionDetail::default()
    };
    let seq = hub.store.act(&thread, 2, "Listed the files", detail.clone());
    let mut client = Client::dial(hub.addr, hello("owner")).await;
    client.catch_up().await;
    client.open(&thread, 0).await;
    client.reach_piece(&thread, 2).await;
    // The pieces came without it: a few hundred bytes, not the listing.
    let (_, bytes) = client.by_kind["pieces"];
    assert!(bytes < 1_000, "the pieces took {bytes} bytes");

    client.send(ClientFrame::Detail(DetailRequest { req: 9, thread: thread.clone(), seq })).await;
    client.send(ClientFrame::Detail(DetailRequest { req: 10, thread: thread.clone(), seq: 1 })).await;
    assert!(client.until(Duration::from_secs(5), |c| c.replies.contains_key(&9) && c.replies.contains_key(&10)).await);
    let Some(FeedFrame::Detail(reply)) = client.replies.get(&9) else {
        panic!("not a detail: {:?}", client.replies.get(&9));
    };
    assert_eq!((reply.seq, &reply.thread), (seq, &thread));
    let got = reply.detail.as_ref().expect("the action has a detail");
    assert_eq!((&got.tool, &got.input, &got.output, got.exit_code), (&detail.tool, &detail.input, &detail.output, Some(0)));
    // A piece that is no action has none.
    let Some(FeedFrame::Detail(reply)) = client.replies.get(&10) else {
        panic!("not a detail: {:?}", client.replies.get(&10));
    };
    assert!(reply.detail.is_none());
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn threads_likely_to_be_opened_are_kept_warm_without_asking_and_within_the_bound() {
    let warmth = Warmth { most: 6, asks: 2, hives: 2, opened: 1, busiest: 1, ..Warmth::default() };
    let hub = Hub::start(Config { warmth, ..quick() }).await;
    let project = hub.record.project("A launch");
    let others: Vec<ThreadId> = (0..20).map(|n| hub.record.thread(Some(&project), &format!("Thread {n}"))).collect();
    // The newest discussion, which is warmed as the project's Hive.
    let hive = hub.record.hive(&project, "Hive");
    let asked = others[3].clone();
    hub.record.ask(&asked, None, "Which date?");
    // A thread of no project, with nothing to ask.
    let elsewhere = hub.record.thread(None, "Elsewhere");
    for thread in others.iter().chain([&hive, &elsewhere]) {
        hub.store.fill(thread, 30, 10);
    }

    // With the project on screen: the thread that asks, Hive, and the
    // project's busiest threads up to the bound. Each comes with its last
    // pieces, unasked.
    hub.level().await;
    let on_screen = Hello { token: "owner".into(), project: Some(project.clone()), ..Hello::default() };
    let mut client = Client::dial(hub.addr, on_screen).await;
    client.catch_up().await;
    assert_eq!(client.welcomed.as_ref().map(|welcome| welcome.warm_most), Some(6));
    assert!(
        client.until(Duration::from_secs(10), |c| c.warm.len() == 6 && c.warm.iter().all(|t| c.last_of(t) == 30)).await,
        "warm: {:?}",
        client.warm
    );
    assert_eq!(&client.warm[..2], &[asked.clone(), hive.clone()]);
    assert!(!client.warm.contains(&elsewhere));
    assert!(client.warm[2..].iter().all(|thread| others.contains(thread)));
    assert_eq!(hub.feed.stats().tails, 6);
    for thread in client.warm.clone() {
        let tail = assert_run(&client, &hub, &thread);
        assert!(!tail.live && tail.frames == 1);
    }

    // A warm thread is kept current: its new pieces come together, a
    // moment later, not one by one.
    hub.store.fill(&hive, 25, 10);
    client.reach_piece(&hive, 55).await;
    let tail = assert_run(&client, &hub, &hive);
    assert!(!tail.live && tail.frames <= 4, "{} frames brought 25 pieces", tail.frames);
    assert!(!client.by_kind.contains_key("piece"));

    // Putting it on screen reads nothing from the hub's store, and sends
    // no piece again: the client has them.
    let reads = hub.store.reads();
    client.open(&hive, 55).await;
    assert!(client.until(Duration::from_secs(5), |c| c.tails[&hive].live).await);
    assert_eq!(hub.store.reads(), reads, "opening a warm thread read the hub's store");
    assert_eq!(client.tail(&hive).frames, tail.frames + 1);
    hub.store.fill(&hive, 5, 10);
    client.reach_piece(&hive, 60).await;
    assert_run(&client, &hub, &hive);
    assert_eq!(client.by_kind["piece"].0, 5);

    // Off the screen it is warm still: kept current, not piece by piece.
    client.close(&hive).await;
    client.settle().await;
    hub.store.fill(&hive, 20, 10);
    client.reach_piece(&hive, 80).await;
    let tail = assert_run(&client, &hub, &hive);
    assert!(!tail.live);
    assert_eq!(client.by_kind["piece"].0, 5);

    // On Home the project's busiest threads are let go for Home's own.
    // What they do next no longer comes.
    let before = client.warm.clone();
    client.send(ClientFrame::View(View { project: None })).await;
    assert!(client.until(Duration::from_secs(5), |c| c.warm.len() == 3 && c.last_of(&elsewhere) == 30).await, "warm: {:?}", client.warm);
    assert_eq!(client.warm, vec![asked.clone(), hive.clone(), elsewhere.clone()]);
    client.settle().await;
    let let_go: Vec<ThreadId> = before.into_iter().filter(|thread| !client.warm.contains(thread)).collect();
    assert_eq!(let_go.len(), 4);
    for thread in &let_go {
        hub.store.fill(thread, 5, 10);
    }
    hub.store.fill(&asked, 5, 10);
    client.reach_piece(&asked, 35).await;
    client.read_for(Duration::from_millis(300)).await;
    for thread in &let_go {
        assert_eq!(client.last_of(thread), 30, "pieces came for a thread no longer warm");
    }
    // The feed keeps them, for whoever comes back to one.
    let stats = hub.feed.stats();
    assert_eq!((stats.tails, stats.tails_idle), (7, 4));

    // A thread that asks is kept warm wherever it is, the latest ask first.
    hub.record.ask(&elsewhere, None, "Which venue?");
    assert!(
        client.until(Duration::from_secs(5), |c| c.warm.first() == Some(&elsewhere)).await,
        "warm: {:?}",
        client.warm
    );
    assert_eq!(client.warm, vec![elsewhere.clone(), asked.clone(), hive.clone()]);
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_client_that_dials_again_says_what_it_has_of_each_thread_and_is_sent_only_what_is_later() {
    let hub = Hub::start(quick()).await;
    let project = hub.record.project("A launch");
    let hive = hub.record.hive(&project, "Hive");
    hub.store.fill(&hive, 50, 10);
    let mut client = Client::dial(hub.addr, hello("owner")).await;
    client.catch_up().await;
    client.reach_piece(&hive, 50).await;

    // The line drops. The thread goes on.
    client.send_raw(Message::Close(None)).await;
    hub.store.fill(&hive, 30, 10);
    let mut back = client.redial(hub.addr, "owner").await;
    back.catch_up().await;
    back.reach_piece(&hive, 80).await;
    let tail = assert_run(&back, &hub, &hive);
    assert_eq!(tail.after, 0);
    // One frame, with the thirty pieces it lacked and not the fifty it
    // had: three blocks of text after the five it held.
    assert_eq!(back.by_kind["pieces"].0, 1);
    assert_eq!(tail.pieces.len(), 8);
    assert_eq!((tail.pieces[5].first(), tail.pieces[7].seq), (51, 80));

    // A client that says it has more than there is holds pieces of a list
    // that is gone: it is sent the thread's last pieces whole.
    let ahead = Hello { token: "owner".into(), tails: [(hive.clone(), 9_999)].into(), ..Hello::default() };
    let mut lost = Client::dial(hub.addr, ahead).await;
    lost.catch_up().await;
    lost.reach_piece(&hive, 80).await;
    assert_eq!(assert_run(&lost, &hub, &hive).after, 0);
    hub.stop();
}
