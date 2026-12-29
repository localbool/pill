//! A metered integration session's live frames and its live view go to an
//! owner's lines alone, whoever has its thread on screen: the view drives a
//! browser or a simulator signed in as the owner.
//!
//! Run with `cargo test -p pill-sync --test live_frames`.

mod common;

use std::time::Duration;

use common::*;
use pill_proto::client::{FeedFrame, Ping};
use pill_proto::command::ReviewPairing;
use pill_proto::cua::CuaPipFrameEvent;
use pill_proto::{Actor, AnyRow, Command, IdGen, IntegrationPipFrameEvent, IntegrationSessionId, IntegrationSessionKind, IntegrationSessionLiveUrlEvent, MemberId, MemberRole};

/// A member who is no owner: the reviewer a review hub's link pairs screens as.
fn another_member(record: &Record) -> MemberId {
    record.ok(Actor::Hub, Command::HubReviewPairing(ReviewPairing { digest: Some(format!("sha256:{}", "51".repeat(32))), member: String::new(), days: 30, max_uses: 3 }));
    let (_, rows) = record.copy();
    let others: Vec<MemberId> = rows
        .iter()
        .flat_map(|rows| rows.values())
        .filter_map(|row| match row {
            AnyRow::Member(member) if member.role == MemberRole::Member => Some(member.id.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(others.len(), 1, "the premise: one member who is no owner");
    others.into_iter().next().unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_sessions_live_view_goes_to_an_owners_lines_alone() {
    let hub = Hub::start(quick()).await;
    let bea = another_member(&hub.record);
    hub.tokens.pair("bea", &bea);
    let thread = hub.record.thread(None, "Book the room");
    hub.level().await;
    let mut owners = Client::dial(hub.addr, hello("owner")).await;
    let mut hers = Client::dial(hub.addr, hello("bea")).await;
    for client in [&mut owners, &mut hers] {
        client.catch_up().await;
        client.open(&thread, 0).await;
        client.settle().await;
    }
    assert_eq!(hers.member.as_ref(), Some(&bea), "the premise: her own line");

    // Both have the thread on screen: a picture every watcher is sent goes to
    // both.
    let desktop: CuaPipFrameEvent = serde_json::from_value(serde_json::json!({ "thread_id": thread, "seq": 1, "timestamp_ms": 1, "mime_type": "image/png", "width": 1, "height": 1, "data_base64": "AA==" })).unwrap();
    assert_eq!(hub.feed.cua_pip(&desktop), 2, "the premise: both lines watch the thread");

    let session: IntegrationSessionId = IdGen::new().id(9);
    let frame = IntegrationPipFrameEvent {
        session_id: session.clone(),
        thread_id: Some(thread.clone()),
        kind: IntegrationSessionKind::BrowserUseCloud,
        seq: 1,
        timestamp_ms: 1,
        mime_type: "image/png".into(),
        width: 1,
        height: 1,
        data_base64: "AA==".into(),
        last_action_label: None,
        url: None,
    };
    let live = IntegrationSessionLiveUrlEvent { session_id: session, thread_id: Some(thread), seq: 1, live_url: "https://live.browser-use.com/a-view".into() };
    assert_eq!(hub.feed.integration_pip(&frame), 1, "the owner's line alone");
    assert_eq!(hub.feed.integration_session_live_url(&live), 1, "the owner's line alone");

    // A frame of each member's own after them: by then hers has read all it
    // was sent, and neither was among it.
    assert_eq!(hub.feed.to_member(&hub.record.owner, &FeedFrame::Pong(Ping { n: 77 })), 1);
    assert_eq!(hub.feed.to_member(&bea, &FeedFrame::Pong(Ping { n: 77 })), 1);
    for client in [&mut owners, &mut hers] {
        assert!(client.until(Duration::from_secs(10), |c| c.pongs.contains(&77)).await, "{:?}", client.bye);
    }
    let kinds = ["integration_pip", "integration_session_live_url"];
    assert!(kinds.iter().all(|kind| owners.by_kind.contains_key(kind)), "{:?}", owners.by_kind);
    assert!(kinds.iter().all(|kind| !hers.by_kind.contains_key(kind)), "{:?}", hers.by_kind);
    hub.stop();
}
