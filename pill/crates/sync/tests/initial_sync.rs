//! A freshly paired device's first catch-up: over a slow line (a phone
//! through the relay) it is sent once, never started again because a write
//! took a while; a first part that is small however large the workspace;
//! and the counts a screen shows its progress by.

mod common;

use std::time::{Duration, Instant};

use common::world::{bulk, world, world_of};
use common::*;
use pill_proto::client::{FeedFrame, Hello, Part};
use pill_proto::command::*;
use pill_proto::*;
use pill_sync::Config;

/// One part of a catch-up as it came: the part its `caught_up` names, its
/// changes, the `part_total` said, its frames and their bytes.
type PartSeen = (Option<Part>, usize, Option<u32>, u64, u64);

/// Every `rows` frame of a catch-up as it comes: its part (the one its
/// `caught_up` names), its changes, and the counts it says.
#[derive(Debug, Default)]
struct Seen {
    /// Per part, in order.
    parts: Vec<PartSeen>,
    catch_up_total: Option<u32>,
    /// How many frames said a total: one for the catch-up, one per part at most.
    totals_said: usize,
    took: Vec<Duration>,
}

/// Reads one catch-up to its end, `pause` after each of the first `slow` frames.
async fn read_catch_up(client: &mut Client, slow: usize, pause: Duration) -> Seen {
    let started = Instant::now();
    let mut seen = Seen::default();
    let (mut changes, mut said, mut frames, mut bytes) = (0usize, None, 0u64, 0u64);
    let mut read = 0usize;
    let end = Instant::now() + Duration::from_secs(120);
    loop {
        assert!(Instant::now() < end, "the catch-up did not end: {seen:?}");
        let before = client.bytes;
        let Some(frame) = client.next(Duration::from_secs(60)).await else {
            panic!("the line ended or went quiet mid catch-up (bye: {:?}, closed: {})", client.bye, client.closed);
        };
        read += 1;
        if read <= slow {
            tokio::time::sleep(pause).await;
        }
        match frame {
            FeedFrame::Rows(rows) if rows.to.is_none() => {
                if let Some(total) = rows.catch_up_total {
                    assert!(seen.catch_up_total.is_none(), "the catch-up's total was said twice");
                    assert_eq!(seen.parts.len() + usize::from(changes > 0), 0, "the catch-up's total came after its first frame");
                    seen.catch_up_total = Some(total);
                    seen.totals_said += 1;
                }
                if let Some(total) = rows.part_total {
                    assert!(said.is_none(), "a part's total was said twice");
                    assert_eq!(changes, 0, "a part's total came after its first frame");
                    said = Some(total);
                    seen.totals_said += 1;
                }
                changes += rows.changes.len();
                frames += 1;
                bytes += client.bytes - before;
            }
            FeedFrame::Rows(rows) => {
                assert!(rows.catch_up_total.is_none() && rows.part_total.is_none(), "a batch said a total");
            }
            FeedFrame::CaughtUp(caught_up) => {
                seen.parts.push((caught_up.part, changes, said, frames, bytes));
                seen.took.push(started.elapsed());
                (changes, said, frames, bytes) = (0, None, 0, 0);
                if caught_up.part.is_none() {
                    return seen;
                }
            }
            _ => {}
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_slow_line_takes_its_first_catch_up_in_one_pass_while_changes_go_on() {
    // A workspace whose catch-up is many frames, sockets that hold little,
    // and a `stall` far below how long the client leaves each early frame.
    let built = world_of(2_000, 200, 20, 40, true);
    let project = built.projects[0].clone();
    let threads = built.threads.clone();
    let config = Config { stall: Duration::from_millis(100), dead: Duration::from_secs(30), chunk_bytes: 16 * 1024, parts_chunk_bytes: 16 * 1024, ..quick() };
    let hub = Hub::over(built.record, Store::default(), Tokens::default(), config, Some(8 * 1024)).await;
    hub.level().await;

    // Changes go on all the while: batches are held behind the catch-up.
    let record = hub.record.clone();
    let writer = tokio::spawn(async move {
        for n in 0..60u64 {
            record.rename(&threads[(n as usize * 7) % threads.len()], &noise(n, 200));
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    });

    let on_screen = Hello { token: "owner".into(), project: Some(project), parts: true, ..Hello::default() };
    let mut client = Client::dial_with(hub.addr, on_screen, Some(8 * 1024)).await;
    let seen = read_catch_up(&mut client, 20, Duration::from_millis(300)).await;
    writer.await.unwrap();
    client.reach(hub.record.rev()).await;
    client.assert_holds(&hub.record);

    let stats = hub.feed.stats();
    println!("slow line: {} stalls, parts {:?}, {:?}", stats.stalls, seen.parts, seen.took);
    // At least one write took longer than `stall` while the catch-up was
    // sent: before, that alone sent the client behind and started it again.
    assert!(stats.stalls >= 1, "the line was never slow enough to test: {} stalls", stats.stalls);
    assert_eq!(seen.parts.iter().map(|p| p.0).collect::<Vec<_>>(), vec![Some(Part::Core), Some(Part::First), Some(Part::Threads), None]);
    assert_eq!(stats.catch_ups, 1, "the catch-up was started again");
    assert_eq!(client.behind, 0, "the client was told it fell behind");
    assert_eq!(stats.lagged, 0);
    assert!(client.broken.is_empty(), "{:?}", client.broken);
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_live_line_that_stalls_still_falls_behind_and_one_that_takes_nothing_is_closed() {
    let config = Config { stall: Duration::from_millis(100), dead: Duration::from_millis(1_500), queue_frames: 64, queue_bytes: 256 * 1024, ..quick() };
    let built = world_of(300, 20, 5, 5, true);
    let threads = built.threads.clone();
    let hub = Hub::over(built.record, Store::default(), Tokens::default(), config, Some(8 * 1024)).await;
    hub.level().await;
    let mut client = Client::dial_with(hub.addr, hello("owner"), Some(8 * 1024)).await;
    client.catch_up().await;
    client.reach(hub.record.rev()).await;
    client.keep_changes = false;

    // Live, it reads nothing for a while: it is marked as behind, then
    // caught up once it reads again.
    for n in 0..40u64 {
        hub.record.rename(&threads[n as usize % threads.len()], &noise(n, 4_000));
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    tokio::time::sleep(Duration::from_millis(400)).await;
    client.reach(hub.record.rev()).await;
    client.assert_holds(&hub.record);
    let stats = hub.feed.stats();
    assert!(stats.stalls >= 1, "the live line never stalled");
    assert!(stats.lagged >= 1 && client.behind >= 1, "a live line that stalled was not marked as behind");
    assert_eq!(stats.catch_ups, 1 + client.behind);

    // It takes nothing at all for longer than `dead`: the line is closed.
    let connected = hub.feed.stats().connected;
    assert_eq!(connected, 1);
    for n in 0..80u64 {
        hub.record.rename(&threads[n as usize % threads.len()], &noise(100 + n, 4_000));
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let end = Instant::now() + Duration::from_secs(20);
    while hub.feed.stats().connected > 0 {
        assert!(Instant::now() < end, "a line that took nothing for longer than `dead` was kept");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_phone_that_takes_nothing_for_three_seconds_is_not_behind() {
    // Under Notification Center, or as its radio changes state, a phone's
    // socket takes nothing for a few seconds: what waits is within the
    // queue's bounds and goes when it reads again, with no catch-up.
    let stall = Config::default().stall;
    assert_eq!(stall, Duration::from_secs(12));
    assert_eq!((Config::default().queue_frames, Config::default().queue_bytes, Config::default().dead), (1_024, 8 * 1024 * 1024, Duration::from_secs(60)));
    let config = Config { stall, ..quick() };
    let built = world_of(300, 20, 5, 5, true);
    let threads = built.threads.clone();
    let hub = Hub::over(built.record, Store::default(), Tokens::default(), config, Some(8 * 1024)).await;
    hub.level().await;
    let mut client = Client::dial_with(hub.addr, hello("owner"), Some(8 * 1024)).await;
    client.catch_up().await;
    client.reach(hub.record.rev()).await;
    client.keep_changes = false;

    for n in 0..40u64 {
        hub.record.rename(&threads[n as usize % threads.len()], &noise(n, 4_000));
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    tokio::time::sleep(Duration::from_secs(3)).await;
    client.reach(hub.record.rev()).await;
    client.assert_holds(&hub.record);
    let stats = hub.feed.stats();
    assert_eq!((stats.stalls, stats.lagged, client.behind), (0, 0, 0), "a pause of 3 s cost a catch-up");
    assert_eq!(stats.catch_ups, 1);
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn with_ten_thousand_threads_the_first_part_is_what_a_first_screen_draws_and_the_counts_are_exact() {
    let built = world(10_000, 1_000, 50, 100);
    let record = built.record.clone();
    let project = built.projects[0].clone();
    // A project's threads: some archived.
    let in_project: Vec<ThreadId> = built.threads.iter().enumerate().filter(|(n, _)| n % 20 == 0).map(|(_, t)| t.clone()).collect();
    let archived: Vec<ThreadId> = in_project.iter().skip(1).take(50).cloned().collect();
    bulk(&record, archived.iter().map(|thread| Command::ThreadArchive(OnThread { thread: thread.clone() })).collect());
    // Home: more threads than a first screen takes, a few archived.
    let home: Vec<ThreadId> =
        bulk(&record, (0..300).map(|n| Command::ThreadCreate(new_thread(None, &format!("Home {n}")))).collect()).iter().map(made::<ThreadId>).collect();
    bulk(&record, home.iter().take(20).map(|thread| Command::ThreadArchive(OnThread { thread: thread.clone() })).collect());

    let hub = Hub::over(record, Store::default(), Tokens::default(), quick(), None).await;
    hub.level().await;
    let (_, copy) = hub.record.copy();
    let thread_rows = |pick: &dyn Fn(&Thread) -> bool| {
        copy[2].values().filter(|row| matches!(row, AnyRow::Thread(t) if pick(t))).count()
    };
    let all_threads = thread_rows(&|_| true);
    let asks = copy[1].keys().filter(|key| key.kind == RowKind::Ask).count();

    for on_screen in [None, Some(project.clone())] {
        let hello = Hello { token: "owner".into(), project: on_screen.clone(), parts: true, ..Hello::default() };
        let mut client = Client::dial(hub.addr, hello).await;
        let seen = read_catch_up(&mut client, 0, Duration::ZERO).await;
        client.reach(hub.record.rev()).await;
        client.assert_holds(&hub.record);

        // The counts said are exact: the catch-up's, and each part's.
        let total: usize = seen.parts.iter().map(|p| p.1).sum();
        assert_eq!(seen.catch_up_total, Some(total as u32));
        for (part, changes, said, _, _) in &seen.parts {
            if *changes > 0 {
                assert_eq!(*said, Some(*changes as u32), "part {part:?}");
            }
        }
        assert!(seen.totals_said <= 1 + seen.parts.len());

        // The first part: the asks, and only the threads a first screen draws.
        let first = &client.changes[client.parts_seen[0].1..client.parts_seen[1].1];
        let first_threads: Vec<&Thread> = first
            .iter()
            .filter_map(|c| match c {
                Change::Put { row: AnyRow::Thread(t) } => Some(t),
                _ => None,
            })
            .collect();
        assert_eq!(first.iter().filter(|c| c.row_ref().kind == RowKind::Ask).count(), asks);
        for thread in &first_threads {
            assert_eq!(thread.project, on_screen, "{} came with another place's first screen", thread.id);
            assert_ne!(thread.state, ThreadState::Archived, "{} is archived", thread.id);
        }
        match &on_screen {
            // Home: the most recent 200 of the 280 not archived.
            None => assert_eq!(first_threads.len(), 200),
            // The project: its 500 discussions less the 50 archived.
            Some(_) => assert_eq!(first_threads.len(), 500 - 50),
        }
        let (_, first_changes, _, first_frames, first_bytes) = seen.parts[1];
        let (_, threads_changes, _, threads_frames, threads_bytes) = seen.parts[2];
        println!(
            "10k threads, {} on screen: first part {first_changes} rows in {first_frames} frames, {first_bytes} bytes, at {:?}; \
             thread index {threads_changes} rows in {threads_frames} frames, {threads_bytes} bytes; all {total} rows by {:?}",
            if on_screen.is_some() { "a project" } else { "Home" },
            seen.took[1],
            seen.took[3],
        );
        assert_eq!(client.slim.len(), all_threads, "every thread row came, cut");
        assert_eq!(hub.feed.stats().lagged, 0);
    }
    assert_eq!(hub.feed.stats().catch_ups, 2);
    hub.stop();
}
