//! Pages away from the live tail (`page_window`): older pages say whether
//! more is left, newer pages read on from a window, and a jump far back is
//! one window centred on the piece jumped to, bounded in pieces and bytes.

mod common;

use std::time::Duration;

use common::*;
use pill_proto::client::{ClientFrame, FeedFrame, PageRequest, Pieces, CLIENT_FEATURES, PAGE_WINDOW_FEATURE};
use pill_proto::ThreadId;
use pill_sync::{Config, Warmth};

fn cold() -> Config {
    Config { warmth: Warmth { most: 0, ..Warmth::default() }, ..quick() }
}

enum Ask {
    Before(u64),
    After(u64),
    Around(u64),
    Last,
}

fn ask(req: u64, thread: &ThreadId, how: Ask, limit: Option<u32>) -> ClientFrame {
    let (before, after, around) = match how {
        Ask::Before(seq) => (Some(seq), None, None),
        Ask::After(seq) => (None, Some(seq), None),
        Ask::Around(seq) => (None, None, Some(seq)),
        Ask::Last => (None, None, None),
    };
    ClientFrame::Page(PageRequest { req, thread: thread.clone(), before, after, around, limit })
}

async fn answer(client: &mut Client, req: u64) -> Pieces {
    assert!(client.until(Duration::from_secs(10), |c| c.replies.contains_key(&req)).await, "request {req} was not answered");
    assert!(client.broken.is_empty(), "{:?}", client.broken);
    match client.replies.get(&req) {
        Some(FeedFrame::Pieces(pieces)) => pieces.clone(),
        other => panic!("request {req} was answered with {other:?}"),
    }
}

/// The first and last stored piece a page holds: `(after + 1, last)`.
fn span(pieces: &Pieces) -> (u64, u64) {
    (pieces.after + 1, pieces.pieces.last().map_or(pieces.after, |piece| piece.seq))
}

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

#[test]
fn the_hub_says_it_reads_windows() {
    assert!(CLIENT_FEATURES.contains(&PAGE_WINDOW_FEATURE));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_jump_far_back_is_one_window_centred_on_the_piece() {
    let hub = Hub::start(cold()).await;
    let thread = hub.record.thread(None, "Six months of it");
    hub.store.fill(&thread, 50_000, 10);
    let mut client = Client::dial(hub.addr, hello("owner")).await;
    client.catch_up().await;

    let reads = hub.store.reads();
    client.send(ask(1, &thread, Ask::Around(12_345), Some(200))).await;
    let window = answer(&mut client, 1).await;
    // Both sides are read at once.
    assert!(hub.store.reads() - reads <= 2, "{} reads for one window", hub.store.reads() - reads);
    assert!(window.window && !window.live);
    assert!(window.has_older && window.has_newer);
    // 200 pieces, the one jumped to in the middle: 100 at or below it, 100 above.
    assert_eq!(span(&window), (12_246, 12_445));
    assert!(window.pieces.iter().any(|piece| piece.first() <= 12_345 && 12_345 <= piece.seq));
    assert_eq!(text_of(&window), hub.store.text(&thread, 12_245, 12_445));

    // Read on from it, both ways, losing nothing.
    client.send(ask(2, &thread, Ask::After(12_445), Some(300))).await;
    let newer = answer(&mut client, 2).await;
    assert_eq!(span(&newer), (12_446, 12_745));
    assert!(!newer.window && newer.has_newer && newer.has_older);
    assert_eq!(text_of(&newer), hub.store.text(&thread, 12_445, 12_745));
    client.send(ask(3, &thread, Ask::Before(12_246), Some(300))).await;
    let older = answer(&mut client, 3).await;
    assert_eq!(span(&older), (11_946, 12_245));
    assert!(older.has_older && !older.has_newer);
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_window_near_an_end_of_the_thread_is_as_full_and_says_which_end() {
    let hub = Hub::start(cold()).await;
    let thread = hub.record.thread(None, "A thousand");
    hub.store.fill(&thread, 1_000, 10);
    let mut client = Client::dial(hub.addr, hello("owner")).await;
    client.catch_up().await;

    // Near the start: the window grows on past the piece.
    client.send(ask(1, &thread, Ask::Around(10), Some(200))).await;
    let start = answer(&mut client, 1).await;
    assert_eq!(span(&start), (1, 200));
    assert_eq!(start.after, 0);
    assert!(!start.has_older && start.has_newer);

    // Near the end: the window grows back.
    client.send(ask(2, &thread, Ask::Around(995), Some(200))).await;
    let end = answer(&mut client, 2).await;
    assert_eq!(span(&end), (801, 1_000));
    assert!(end.has_older && !end.has_newer);

    // Past the end: the last pieces.
    client.send(ask(3, &thread, Ask::Around(5_000), Some(50))).await;
    let past = answer(&mut client, 3).await;
    assert_eq!(span(&past), (951, 1_000));
    assert!(past.has_older && !past.has_newer && past.window);

    // At zero: the first pieces.
    client.send(ask(4, &thread, Ask::Around(0), Some(50))).await;
    let zero = answer(&mut client, 4).await;
    assert_eq!(span(&zero), (1, 50));
    assert!(!zero.has_older && zero.has_newer);

    // The whole thread fits: nothing left either way.
    client.send(ask(5, &thread, Ask::Around(500), Some(1_000))).await;
    let whole = answer(&mut client, 5).await;
    assert_eq!(span(&whole), (1, 1_000));
    assert!(!whole.has_older && !whole.has_newer);
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_window_of_large_pieces_is_bounded_in_bytes_and_stays_centred() {
    let hub = Hub::start(Config { page_bytes: 20_000, ..cold() }).await;
    let thread = hub.record.thread(None, "Large pieces");
    for block in 1..=50 {
        hub.store.say(&thread, block, false, &"x".repeat(4_000));
    }
    let mut client = Client::dial(hub.addr, hello("owner")).await;
    client.catch_up().await;
    // Four of 4,000 bytes fit 20,000: the piece, then newer and older in turn.
    client.send(ask(1, &thread, Ask::Around(25), Some(40))).await;
    let window = answer(&mut client, 1).await;
    assert_eq!(span(&window), (24, 27));
    assert!(window.has_older && window.has_newer);

    // A piece larger than the bound comes by itself, and is the one jumped to.
    hub.store.say(&thread, 51, false, &"y".repeat(30_000));
    hub.store.say(&thread, 52, false, "z");
    client.send(ask(2, &thread, Ask::Around(51), Some(40))).await;
    let big = answer(&mut client, 2).await;
    assert_eq!(span(&big), (51, 51));
    assert!(big.has_older && big.has_newer);
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn newer_pages_are_bounded_and_say_when_the_end_is_reached() {
    let hub = Hub::start(Config { page_bytes: 20_000, ..cold() }).await;
    let thread = hub.record.thread(None, "Large pieces");
    for block in 1..=10 {
        hub.store.say(&thread, block, false, &"x".repeat(4_000));
    }
    let mut client = Client::dial(hub.addr, hello("owner")).await;
    client.catch_up().await;
    client.send(ask(1, &thread, Ask::After(2), Some(40))).await;
    let first = answer(&mut client, 1).await;
    assert_eq!(span(&first), (3, 6));
    assert!(first.has_newer && first.has_older);
    client.send(ask(2, &thread, Ask::After(6), Some(40))).await;
    let second = answer(&mut client, 2).await;
    assert_eq!(span(&second), (7, 10));
    assert!(!second.has_newer);
    // From the end: nothing, and nothing left.
    client.send(ask(3, &thread, Ask::After(10), None)).await;
    let none = answer(&mut client, 3).await;
    assert_eq!((none.after, none.pieces.len(), none.has_newer), (10, 0, false));
    // From the start: nothing before it.
    client.send(ask(4, &thread, Ask::After(0), Some(2))).await;
    let start = answer(&mut client, 4).await;
    assert_eq!(span(&start), (1, 2));
    assert!(!start.has_older && start.has_newer);
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn older_pages_say_whether_more_is_left_and_read_as_before() {
    let hub = Hub::start(cold()).await;
    let thread = hub.record.thread(None, "A thousand");
    hub.store.fill(&thread, 1_000, 10);
    let empty = hub.record.thread(None, "Not begun");
    let mut client = Client::dial(hub.addr, hello("owner")).await;
    client.catch_up().await;

    client.send(ask(1, &thread, Ask::Before(601), Some(200))).await;
    let page = answer(&mut client, 1).await;
    assert_eq!(span(&page), (401, 600));
    assert!(page.has_older && !page.has_newer && !page.window);
    // Exactly the rest: nothing left.
    client.send(ask(2, &thread, Ask::Before(201), Some(200))).await;
    let rest = answer(&mut client, 2).await;
    assert_eq!(span(&rest), (1, 200));
    assert!(!rest.has_older);
    // Below the first: nothing.
    client.send(ask(3, &thread, Ask::Before(1), None)).await;
    let none = answer(&mut client, 3).await;
    assert_eq!((none.after, none.pieces.len(), none.has_older), (0, 0, false));
    // Nothing said: the last page.
    client.send(ask(4, &thread, Ask::Last, Some(100))).await;
    let last = answer(&mut client, 4).await;
    assert_eq!(span(&last), (901, 1_000));
    assert!(last.has_older);
    // Of a thread with no pieces: empty, from its start, in every way.
    client.send(ask(5, &empty, Ask::Last, None)).await;
    client.send(ask(6, &empty, Ask::Around(40), None)).await;
    client.send(ask(7, &empty, Ask::After(0), None)).await;
    for req in 5..=7 {
        let page = answer(&mut client, req).await;
        assert!(page.pieces.is_empty() && !page.has_older && !page.has_newer, "{req}: {page:?}");
    }
    assert_eq!(answer(&mut client, 5).await.after, 0);

    // A legacy page, as a client from before `page_window` writes it, reads the same.
    let legacy = format!(r#"{{"t":"page","req":8,"thread":"{thread}","before":601,"limit":200}}"#);
    let frame: ClientFrame = serde_json::from_str(&legacy).unwrap();
    client.send(frame).await;
    assert_eq!(span(&answer(&mut client, 8).await), (401, 600));
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn pages_from_past_the_highest_number_a_store_holds_have_no_gap() {
    let hub = Hub::start(cold()).await;
    let thread = hub.record.thread(None, "A hundred");
    hub.store.fill(&thread, 100, 10);
    let mut client = Client::dial(hub.addr, hello("owner")).await;
    client.catch_up().await;
    let high = i64::MAX as u64 + 1;

    // Newer than a number no store holds: nothing, from where it was asked.
    for (req, after) in [(1, high), (2, u64::MAX), (3, i64::MAX as u64)] {
        client.send(ask(req, &thread, Ask::After(after), Some(50))).await;
        let none = answer(&mut client, req).await;
        assert_eq!((none.after, none.pieces.len(), none.has_newer), (after, 0, false), "after {after}");
    }
    // A window around one: the thread's last pieces, whole and in order.
    for (req, around) in [(4, high), (5, u64::MAX)] {
        client.send(ask(req, &thread, Ask::Around(around), Some(50))).await;
        let window = answer(&mut client, req).await;
        assert_eq!(span(&window), (51, 100), "around {around}");
        assert!(window.has_older && !window.has_newer && window.window);
        assert_eq!(text_of(&window), hub.store.text(&thread, 50, 100));
    }
    hub.stop();
}
