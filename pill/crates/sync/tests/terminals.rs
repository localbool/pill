//! Review 1 P2-9 (ii): a terminal's asks through the feed's own `handle()`.
//! Typing, a resize and an unsubscribe are taken at once on the line's own
//! task, in the order sent, never waiting behind the line's reads; a
//! subscribe is told to the rows as it arrives, in that same order, before
//! it waits its turn (and long before it is answered), so an unsubscribe
//! sent right after it is never taken before it.
//!
//! Run with `cargo test -p pill-sync --test terminals`.

mod common;

use std::time::Duration;

use common::*;
use pill_proto::client::{ClientFrame, FeedFrame, GetRequest, Wanted};
use pill_proto::NodeId;

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn typing_is_taken_in_order_and_a_subscribe_is_told_as_it_arrives() {
    let hub = Hub::start(quick()).await;
    // Every read waits: a subscribe is answered long after what follows it.
    hub.record.asks_take(Duration::from_millis(1_500));
    let mut client = Client::dial(hub.addr, hello("owner")).await;
    client.catch_up().await;
    let node = NodeId::parse("nod_01JD0000000000000000000008").unwrap();
    let id = || "pty-1".to_owned();

    let mut req = 1u64;
    let mut send = |what: Wanted| {
        req += 1;
        (req, ClientFrame::Get(GetRequest { req, what }))
    };
    let (subscribed, frame) = send(Wanted::TerminalSubscribe { node: node.clone(), terminal_id: id(), after_seq: None });
    client.send(frame).await;
    let (unsubscribed, frame) = send(Wanted::TerminalUnsubscribe { node: node.clone(), terminal_id: id() });
    client.send(frame).await;
    let mut typed = Vec::new();
    for seq in 1..=50u64 {
        let (at, frame) = send(Wanted::TerminalInput { node: node.clone(), terminal_id: id(), viewer_id: "tab".into(), seq, data_b64: "aw==".into() });
        typed.push(at);
        client.send(frame).await;
    }
    let (resized, frame) = send(Wanted::TerminalResize { node: node.clone(), terminal_id: id(), cols: 120, rows: 40 });
    client.send(frame).await;

    // Everything taken at once is answered while the subscribe still waits.
    let at_once: Vec<u64> = std::iter::once(unsubscribed).chain(typed.iter().copied()).chain(std::iter::once(resized)).collect();
    assert!(client.until(Duration::from_secs(1), |c| at_once.iter().all(|req| c.replies.contains_key(req))).await, "typing waited behind a read");
    assert!(!client.replies.contains_key(&subscribed), "the subscribe was answered before its read's delay");
    assert!(at_once.iter().all(|req| matches!(client.replies.get(req), Some(FeedFrame::TerminalAck(_)))));
    assert!(client.until(Duration::from_secs(10), |c| c.replies.contains_key(&subscribed)).await, "the subscribe was never answered");

    let mut want = vec![format!("arrived subscribe {subscribed}"), format!("unsubscribe {unsubscribed}")];
    want.extend((1..=50).map(|seq| format!("input {seq}")));
    want.push("resize 120".into());
    want.push(format!("answered subscribe {subscribed}"));
    assert_eq!(hub.record.terminal_log(), want);
}
