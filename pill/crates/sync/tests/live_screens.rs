//! Live pictures of the screens threads drive (`cua_pip`, `integration_pip`)
//! on a slow link (`cua_frame_deferral`): held back only from a line that is
//! on one and whose client asked for it, said in words instead, and sent
//! again, the newest at once, when the client asks for a thread's or its
//! link is slow no more. Any other line is sent every picture, as before.

mod common;

use std::time::Duration;

use common::*;
use pill_proto::client::{ClientFrame, FeedFrame, Hello, LiveScreenHeld, Pace, CLIENT_FEATURES, CUA_FRAME_DEFERRAL_FEATURE, SLOW_LINK_TUNING_FEATURE};
use pill_proto::cua::CuaPipFrameEvent;
use pill_proto::*;

const SESSION: &str = "ise_01JD0000000000000000000001";
/// A picture's base64, as large as the hub takes one of a desktop.
const LARGE: usize = pill_proto::cua::PIP_MAX_BASE64;

fn with(features: &[&str]) -> Hello {
    Hello { features: features.iter().map(|f| f.to_string()).collect(), ..hello("owner") }
}

fn able() -> Hello {
    with(&[SLOW_LINK_TUNING_FEATURE, CUA_FRAME_DEFERRAL_FEATURE])
}

fn pace(low_bandwidth: bool, defer_live_screens: bool, shown: &[&ThreadId]) -> ClientFrame {
    ClientFrame::Pace(Pace { low_bandwidth, defer_live_screens, live_screen_threads: shown.iter().map(|thread| (*thread).clone()).collect() })
}

/// Base64 that does not deflate to nothing.
fn picture(seq: u64, len: usize) -> String {
    const LETTERS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut at = seq.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
    (0..len)
        .map(|_| {
            at ^= at << 13;
            at ^= at >> 7;
            at ^= at << 17;
            LETTERS[(at % 64) as usize] as char
        })
        .collect()
}

fn desktop(thread: &ThreadId, seq: u64, step: &str, len: usize) -> CuaPipFrameEvent {
    CuaPipFrameEvent {
        thread_id: thread.clone(),
        seq,
        timestamp_ms: 1_000 + seq as i64,
        mime_type: "image/jpeg".into(),
        width: 960,
        height: 600,
        data_base64: picture(seq, len),
        active_app: Some("Safari".into()),
        last_action_label: Some(step.into()),
        cursor: None,
    }
}

fn browser(thread: &ThreadId, seq: u64, url: &str) -> IntegrationPipFrameEvent {
    IntegrationPipFrameEvent {
        session_id: SESSION.parse().unwrap(),
        thread_id: Some(thread.clone()),
        kind: IntegrationSessionKind::BrowserUseCloud,
        seq,
        timestamp_ms: 1_000 + seq as i64,
        mime_type: "image/png".into(),
        width: 960,
        height: 600,
        data_base64: picture(seq, 4_000),
        last_action_label: Some("Opened a page".into()),
        url: Some(url.into()),
    }
}

/// What a client was sent of live screens since it was last asked.
#[derive(Debug, Default)]
struct Seen {
    /// Thread and number of each picture: computer use, then sessions.
    desktop: Vec<(ThreadId, u64)>,
    sessions: Vec<(ThreadId, u64)>,
    held: Vec<LiveScreenHeld>,
    live_urls: usize,
}

impl Seen {
    fn nothing(&self) -> bool {
        self.desktop.is_empty() && self.sessions.is_empty() && self.held.is_empty() && self.live_urls == 0
    }
}

/// Everything sent before now, told by a ping's answer behind it.
async fn seen(client: &mut Client, n: u64) -> Seen {
    client.send(ClientFrame::Ping(pill_proto::client::Ping { n })).await;
    let mut seen = Seen::default();
    loop {
        match client.next(Duration::from_secs(20)).await.unwrap_or_else(|| panic!("the line ended: {:?}", client.bye)) {
            FeedFrame::CuaPip(frame) => seen.desktop.push((frame.thread_id, frame.seq)),
            FeedFrame::IntegrationPip(frame) => seen.sessions.push((frame.thread_id.expect("a thread's"), frame.seq)),
            FeedFrame::LiveScreenHeld(held) => seen.held.push(held),
            FeedFrame::IntegrationSessionLiveUrl(_) => seen.live_urls += 1,
            FeedFrame::Pong(pong) if pong.n == n => return seen,
            _ => {}
        }
    }
}

/// A client with `threads` open, its first `pace` said.
async fn watching(hub: &Hub, hello: Hello, first: Option<ClientFrame>, threads: &[&ThreadId]) -> Client {
    let mut client = Client::dial(hub.addr, hello).await;
    client.catch_up().await;
    if let Some(first) = first {
        client.send(first).await;
    }
    for thread in threads {
        client.open(thread, 0).await;
        let live = client.until(Duration::from_secs(20), |client| client.tail(thread).live).await;
        assert!(live, "the thread is open");
    }
    client.settle().await;
    client
}

async fn hub_with(titles: &[&str]) -> (Hub, Vec<ThreadId>) {
    let hub = Hub::start(quick()).await;
    let threads = titles.iter().map(|title| hub.record.thread(None, title)).collect();
    hub.level().await;
    (hub, threads)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_feature_is_said_to_a_client_that_named_it() {
    assert!(CLIENT_FEATURES.contains(&CUA_FRAME_DEFERRAL_FEATURE));
    let (hub, _) = hub_with(&[]).await;
    for (hello, says) in [(able(), true), (with(&[SLOW_LINK_TUNING_FEATURE]), false)] {
        let mut client = Client::dial(hub.addr, hello).await;
        client.catch_up().await;
        let features = client.welcomed.clone().expect("a welcome").features;
        assert_eq!(features.iter().any(|f| f == CUA_FRAME_DEFERRAL_FEATURE), says, "{features:?}");
    }
}

/// An app with no way to ask for a held picture is never left without one:
/// slow alone holds nothing back, nor does asking on a quick line, nor
/// asking without having agreed the feature.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_line_that_did_not_ask_or_is_not_slow_is_sent_every_picture() {
    let (hub, threads) = hub_with(&["At work"]).await;
    let thread = &threads[0];
    let ways = [
        ("an older app on a slow link", with(&[SLOW_LINK_TUNING_FEATURE]), Some(pace(true, false, &[]))),
        ("slow from its hello", Hello { low_bandwidth: true, ..with(&[SLOW_LINK_TUNING_FEATURE]) }, None),
        ("slow, able, and never asked", able(), Some(pace(true, false, &[]))),
        ("asked on a quick link", able(), Some(pace(false, true, &[]))),
        ("asked, the feature never agreed", with(&[SLOW_LINK_TUNING_FEATURE]), Some(pace(true, true, &[]))),
        ("agreed nothing", hello("owner"), Some(pace(true, true, &[]))),
    ];
    for (n, (what, hello, first)) in ways.into_iter().enumerate() {
        let mut client = watching(&hub, hello, first, &[thread]).await;
        let seq = 10 * n as u64;
        hub.feed.cua_pip(&desktop(thread, seq + 1, "Clicked", 4_000));
        hub.feed.integration_pip(&browser(thread, seq + 1, "https://example.com/"));
        let seen = seen(&mut client, 7).await;
        assert_eq!((seen.desktop.len(), seen.sessions.len(), seen.held.len()), (1, 1, 0), "{what}: {seen:?}");
    }
}

/// Not a byte of a picture goes down a slow line that asked for none: only
/// what it shows, and that again only when it changed.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_slow_line_that_asked_is_told_in_words_alone() {
    let (hub, threads) = hub_with(&["At work"]).await;
    let thread = &threads[0];
    let mut slow = watching(&hub, able(), Some(pace(true, true, &[])), &[thread]).await;
    let mut other = watching(&hub, able(), None, &[thread]).await;
    let before = slow.bytes;
    let mut others = 0;
    for seq in 1..=6 {
        let step = if seq <= 4 { "Clicked Save" } else { "Typed a name" };
        assert_eq!(hub.feed.cua_pip(&desktop(thread, seq, step, LARGE)), 1, "the other line's alone");
        hub.feed.integration_pip(&browser(thread, seq, if seq <= 3 { "https://example.com/a" } else { "https://example.com/b" }));
        others += seen(&mut other, 100 + seq).await.desktop.len();
    }
    assert_eq!(others, 6, "any other line is sent each");
    let event = IntegrationSessionLiveUrlEvent { session_id: SESSION.parse().unwrap(), thread_id: Some(thread.clone()), seq: 1, live_url: "https://live.example.com/".into() };
    assert_eq!(hub.feed.integration_session_live_url(&event), 2, "an address is no picture");

    let seen = seen(&mut slow, 7).await;
    assert_eq!((seen.desktop.len(), seen.sessions.len(), seen.live_urls), (0, 0, 1), "{seen:?}");
    // The words of one screen waiting are replaced by its next: the last stand.
    let last = |session: bool| seen.held.iter().rfind(|held| held.session_id.is_some() == session).expect("its words");
    assert_eq!((last(false).active_app.as_deref(), last(false).last_action_label.as_deref()), (Some("Safari"), Some("Typed a name")));
    assert_eq!((last(true).url.as_deref(), last(true).last_action_label.as_deref()), (Some("https://example.com/b"), Some("Opened a page")));
    assert!(seen.held.len() <= 4, "once for each change: {seen:?}");
    let sent = slow.bytes - before;
    assert!(sent < 4_096, "{sent} bytes, of 9 MB of pictures");
    assert_eq!(slow.behind, 0);
}

/// Asked for one thread, its pictures come, the newest at once, and no other
/// thread's; let go, they are held back again.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_thread_asked_for_is_sent_and_no_other() {
    let (hub, threads) = hub_with(&["One", "Two"]).await;
    let (one, two) = (&threads[0], &threads[1]);
    let mut client = watching(&hub, able(), Some(pace(true, true, &[])), &[one, two]).await;
    for thread in [one, two] {
        hub.feed.cua_pip(&desktop(thread, 1, "Clicked", 4_000));
        hub.feed.cua_pip(&desktop(thread, 2, "Clicked", 4_000));
        hub.feed.integration_pip(&browser(thread, 5, "https://example.com/"));
    }
    assert_eq!(seen(&mut client, 1).await.desktop, []);

    // The newest held back, with no new one taken.
    client.send(pace(true, true, &[one])).await;
    let now = seen(&mut client, 2).await;
    assert_eq!((now.desktop, now.sessions), (vec![(one.clone(), 2)], vec![(one.clone(), 5)]));
    // Said again, it is not sent again.
    client.send(pace(true, true, &[one])).await;
    assert!(seen(&mut client, 3).await.nothing());

    for thread in [one, two] {
        hub.feed.cua_pip(&desktop(thread, 3, "Clicked", 4_000));
    }
    let now = seen(&mut client, 4).await;
    assert_eq!(now.desktop, [(one.clone(), 3)]);
    assert!(now.held.is_empty(), "the other's words are the same");

    // Let go: held back, and said in words again.
    client.send(pace(true, true, &[])).await;
    client.settle().await;
    hub.feed.cua_pip(&desktop(one, 4, "Clicked", 4_000));
    let now = seen(&mut client, 5).await;
    assert_eq!((now.desktop.len(), now.held.len()), (0, 1), "{now:?}");
    assert_eq!((&now.held[0].thread_id, now.held[0].seq), (one, 4));
}

/// Closing a thread ends its asking and lets go of what was held of it:
/// opened again, it is held back until asked for again.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn closing_a_thread_ends_its_asking() {
    let (hub, threads) = hub_with(&["One"]).await;
    let one = &threads[0];
    let mut client = watching(&hub, able(), Some(pace(true, true, &[one])), &[one]).await;
    hub.feed.cua_pip(&desktop(one, 1, "Clicked", 4_000));
    assert_eq!(seen(&mut client, 1).await.desktop, [(one.clone(), 1)]);

    client.close(one).await;
    client.settle().await;
    assert_eq!(hub.feed.cua_pip(&desktop(one, 2, "Clicked", 4_000)), 0, "to no line without it open");
    // Asked for while closed, there is nothing to send.
    client.send(pace(true, true, &[one])).await;
    client.close(one).await;
    assert!(seen(&mut client, 2).await.nothing());

    let before = client.tail(one).frames;
    client.open(one, 0).await;
    assert!(client.until(Duration::from_secs(20), |client| client.tail(one).frames > before).await);
    client.settle().await;
    hub.feed.cua_pip(&desktop(one, 3, "Clicked", 4_000));
    let now = seen(&mut client, 3).await;
    assert_eq!((now.desktop.len(), now.held.len()), (0, 1), "{now:?}");
}

/// A link that is slow no more, or a client that asks no more, has the
/// newest picture at once and every one after.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_quick_link_has_its_pictures_back_at_once() {
    let (hub, threads) = hub_with(&["One"]).await;
    let one = &threads[0];
    for back in [pace(false, true, &[]), pace(true, false, &[])] {
        let mut client = watching(&hub, able(), Some(pace(true, true, &[])), &[one]).await;
        hub.feed.cua_pip(&desktop(one, 1, "Clicked", 4_000));
        hub.feed.cua_pip(&desktop(one, 2, "Clicked", 4_000));
        assert_eq!(seen(&mut client, 1).await.desktop, []);
        client.send(back).await;
        assert_eq!(seen(&mut client, 2).await.desktop, [(one.clone(), 2)]);
        hub.feed.cua_pip(&desktop(one, 3, "Clicked", 4_000));
        let now = seen(&mut client, 3).await;
        assert_eq!((now.desktop, now.held.len()), (vec![(one.clone(), 3)], 0));
        // Slow again: held back again, in words.
        client.send(pace(true, true, &[])).await;
        client.settle().await;
        hub.feed.cua_pip(&desktop(one, 4, "Clicked", 4_000));
        let now = seen(&mut client, 4).await;
        assert_eq!((now.desktop.len(), now.held.len()), (0, 1));
    }
}

/// Said straight after the hello, ahead of the threads it opens (a client
/// back on a new line), it holds from the first picture; and one with an id
/// that does not read changes nothing and closes nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn said_with_the_hello_it_holds_from_the_first_picture() {
    let (hub, threads) = hub_with(&["One", "Two"]).await;
    let (one, two) = (&threads[0], &threads[1]);
    let mut client = Client::dial(hub.addr, Hello { low_bandwidth: true, ..able() }).await;
    client.send(pace(true, true, &[two])).await;
    for thread in [one, two] {
        client.open(thread, 0).await;
        assert!(client.until(Duration::from_secs(20), |client| client.tail(thread).live).await);
    }
    client.settle().await;
    let bad = serde_json::json!({ "t": "pace", "low_bandwidth": false, "live_screen_threads": ["thr_bad"] });
    let message = pill_sync::codec::encode(&bad, pill_sync::codec::Packing::default());
    client.send_raw(tokio_tungstenite::tungstenite::Message::Binary(message.to_vec())).await;
    client.settle().await;
    for thread in [one, two] {
        hub.feed.cua_pip(&desktop(thread, 1, "Clicked", 4_000));
    }
    let now = seen(&mut client, 1).await;
    assert_eq!(now.desktop, [(two.clone(), 1)]);
    assert_eq!(now.held.iter().map(|held| &held.thread_id).collect::<Vec<_>>(), [one]);
}

/// Pictures, words, and a client that changes its mind, all at once: none
/// waits on another for good, and it ends as it last said.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn pictures_and_a_client_that_changes_its_mind_never_block_each_other() {
    let (hub, threads) = hub_with(&["One"]).await;
    let one = &threads[0];
    let mut client = watching(&hub, able(), Some(pace(true, true, &[])), &[one]).await;
    let (feed, record, thread) = (hub.feed.clone(), hub.record.clone(), one.clone());
    let sending = tokio::task::spawn_blocking(move || {
        for seq in 1..=400 {
            feed.cua_pip(&desktop(&thread, seq, &format!("Step {}", seq / 7), 20_000));
            record.rename(&thread, &format!("Title {seq}"));
        }
    });
    for n in 0..100u64 {
        client.send(match n % 4 {
            0 => pace(true, true, &[one]),
            1 => pace(true, true, &[]),
            2 => pace(false, true, &[]),
            _ => pace(true, true, &[]),
        })
        .await;
        seen(&mut client, 1_000 + n).await;
    }
    tokio::time::timeout(Duration::from_secs(60), sending).await.expect("no lock is waited on for good").unwrap();
    seen(&mut client, 1).await;
    client.send(pace(true, true, &[one])).await;
    hub.feed.cua_pip(&desktop(one, 401, "Done", 4_000));
    let last = seen(&mut client, 2).await.desktop;
    // Asked for as it was sent: held and then released, or sent straight.
    assert_eq!(last.last(), Some(&(one.clone(), 401)));
    client.reach(hub.record.rev()).await;
    assert!(client.broken.is_empty(), "{:?}", client.broken);
}
