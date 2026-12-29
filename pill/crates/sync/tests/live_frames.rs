//! A metered integration session's live frames and its live view go to an
//! owner's lines alone, whoever has its thread on screen: the view drives a
//! browser or a simulator signed in as the owner. So do a frame kept for a
//! line that opens the thread later, and the words of what it shows
//! (`cua_frame_deferral`).
//!
//! Run with `cargo test -p pill-sync --test live_frames`.

mod common;

use std::time::Duration;

use common::*;
use pill_proto::client::{ClientFrame, FeedFrame, Hello, Pace, Ping, CUA_FRAME_DEFERRAL_FEATURE, SLOW_LINK_TUNING_FEATURE};
use pill_proto::command::ReviewPairing;
use pill_proto::cua::CuaPipFrameEvent;
use pill_proto::{Actor, AnyRow, Command, IdGen, IntegrationPipFrameEvent, IntegrationSessionId, IntegrationSessionKind, IntegrationSessionLiveUrlEvent, MemberId, MemberRole, ThreadId};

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

fn desktop(thread: &ThreadId) -> CuaPipFrameEvent {
    serde_json::from_value(serde_json::json!({ "thread_id": thread, "seq": 1, "timestamp_ms": 1, "mime_type": "image/png", "width": 1, "height": 1, "data_base64": "AA==" })).unwrap()
}

fn browser(thread: &ThreadId, session: &IntegrationSessionId) -> IntegrationPipFrameEvent {
    IntegrationPipFrameEvent {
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
    }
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
    assert_eq!(hub.feed.cua_pip(&desktop(&thread)), 2, "the premise: both lines watch the thread");

    let session: IntegrationSessionId = IdGen::new().id(9);
    let frame = browser(&thread, &session);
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

/// A slow line's word: its live pictures are held back, but those of `shown`.
fn holding_back(shown: &[&ThreadId]) -> ClientFrame {
    ClientFrame::Pace(Pace { low_bandwidth: true, defer_live_screens: true, live_screen_threads: shown.iter().map(|thread| (*thread).clone()).collect(), live_screens_received: Vec::new() })
}

/// What a line was sent of live screens, each counted: the desktop's, then
/// the session's, a picture and the words of one alike.
#[derive(Debug, Default, PartialEq)]
struct Screens {
    desktop: usize,
    session: usize,
}

/// What comes of live screens until the desktop's did, and for a moment
/// more, so one that should not come is seen.
async fn screens(client: &mut Client) -> Screens {
    let mut seen = Screens::default();
    let mut end = tokio::time::Instant::now() + Duration::from_secs(20);
    loop {
        let left = end.saturating_duration_since(tokio::time::Instant::now());
        if left.is_zero() {
            assert!(seen.desktop > 0, "the desktop's never came: {seen:?}");
            return seen;
        }
        let first = seen.desktop == 0;
        match client.next(left).await {
            Some(FeedFrame::CuaPip(_)) => seen.desktop += 1,
            Some(FeedFrame::IntegrationPip(_) | FeedFrame::IntegrationSessionLiveUrl(_)) => seen.session += 1,
            Some(FeedFrame::LiveScreenHeld(held)) if held.session_id.is_some() => seen.session += 1,
            Some(FeedFrame::LiveScreenHeld(_)) => seen.desktop += 1,
            _ => {}
        }
        assert!(!client.closed, "the line ended: {:?}", client.bye);
        if first && seen.desktop > 0 {
            end = tokio::time::Instant::now() + Duration::from_millis(300);
        }
    }
}

/// The newest frame of a session is kept while an owner's slow line holds it
/// back, for the lines that open its thread next: an owner's is given it, and
/// another member's never is, nor told in words of what it shows, whichever
/// way the line comes to hold its pictures back.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_kept_frame_of_a_session_is_resumed_to_an_owners_lines_alone() {
    let hub = Hub::start(quick()).await;
    let bea = another_member(&hub.record);
    hub.tokens.pair("bea", &bea);
    let thread = hub.record.thread(None, "Book the room");
    hub.level().await;
    let able = |token: &str| Hello { features: [SLOW_LINK_TUNING_FEATURE, CUA_FRAME_DEFERRAL_FEATURE].map(str::to_owned).to_vec(), ..hello(token) };
    let both = Screens { desktop: 1, session: 1 };
    let desktops_alone = Screens { desktop: 1, session: 0 };

    let mut keeps = Client::dial(hub.addr, able("owner")).await;
    keeps.catch_up().await;
    keeps.send(holding_back(&[])).await;
    keeps.open(&thread, 0).await;
    // Hers is open too, and holds nothing back yet.
    let mut hers = Client::dial(hub.addr, able("bea")).await;
    hers.catch_up().await;
    hers.open(&thread, 0).await;
    for client in [&mut keeps, &mut hers] {
        assert!(client.until(Duration::from_secs(20), |client| client.tail(&thread).live).await, "the thread is open");
        client.settle().await;
    }
    assert_eq!(hers.member.as_ref(), Some(&bea), "the premise: her own line");

    assert_eq!(hub.feed.integration_pip(&browser(&thread, &IdGen::new().id(9))), 0, "held back from the owner's, and never hers");
    assert_eq!(hub.feed.cua_pip(&desktop(&thread)), 1, "hers, the owner's held back");
    assert_eq!(screens(&mut keeps).await, both, "told in words of each");
    assert_eq!(screens(&mut hers).await, desktops_alone);

    // Holding back from now on, with the thread open: what is kept is looked
    // at then.
    hers.send(holding_back(&[])).await;
    assert_eq!(screens(&mut hers).await, desktops_alone, "as her line begins to hold back");

    // On a line that opens the thread later: held back, and asked for.
    for shown in [&[][..], &[&thread][..]] {
        for (token, sees) in [("owner", &both), ("bea", &desktops_alone)] {
            let mut later = Client::dial(hub.addr, able(token)).await;
            later.send(holding_back(shown)).await;
            later.open(&thread, 0).await;
            assert_eq!(&screens(&mut later).await, sees, "{token}'s later line, asking for {} threads", shown.len());
        }
    }
    hub.stop();
}
