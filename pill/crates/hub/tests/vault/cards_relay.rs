//! Cards through the pill.link relay, end to end: a relay in the process
//! (`vendor/pill-link`), a hub connection that dialed with `?cards=1` and
//! answers each card request with the hub's own cards
//! ([`pill_hub::relay::serve_card`]), and plain HTTP to the relay's
//! `/c/{hub_id}/{token}` as a browser would ask. A public card shows its
//! page and its preview picture; a locked one opens with its password,
//! through the cookie the relay scoped to the card, and then serves its
//! files; a revoked one says only that it is gone.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use pill_hub::cards::{secret, Cards};
use pill_hub::clock::{Clock, SystemClock};
use pill_link_client::{HubConnection, HubIdentity, HubOptions};
use pill_link_server::{Config, Rate, RunningRelay};
use pill_proto::cards::{Card, CardAsset, CardOgMode, CardPayload, CardTemplate, CardVisibility};
use pill_proto::{Actor, AttachmentId, CardId, ThreadId};
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

const SEED: [u8; 32] = [7; 32];
const PASSWORD: &str = "opensesame1";

async fn relay() -> RunningRelay {
    let config = Config {
        listen: "127.0.0.1:0".parse().unwrap(),
        ping_interval: Duration::from_secs(1),
        shutdown_grace: Duration::from_secs(2),
        rate_tunnel: Rate::UNLIMITED,
        rate_hub_connect: Rate::UNLIMITED,
        rate_hub_takeover: Rate::UNLIMITED,
        rate_status: Rate::UNLIMITED,
        rate_stream_open: Rate::UNLIMITED,
        rate_card: Rate::UNLIMITED,
        // Off by default: a relay serves no cards until it is told where.
        cards_allow_relay_origin: true,
        ..Config::default()
    };
    RunningRelay::start(config).await.expect("the relay starts")
}

fn scratch() -> PathBuf {
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes).unwrap();
    std::env::temp_dir().join(format!("pill-cards-relay-{}-{}", std::process::id(), u64::from_le_bytes(bytes)))
}

/// The hub's cards on `dir`, and a connection to `relay` answering every
/// card request with them, as the hub's relay session does. Answers the
/// cards and the hub's id.
async fn hub(relay: &RunningRelay, dir: &std::path::Path) -> (Arc<Cards>, String) {
    let identity = Arc::new(HubIdentity::from_secret_bytes(&SEED));
    let hub_id = identity.hub_id().to_string();
    let cards = Arc::new(Cards::open(dir, Some(&SEED), Some(hub_id.clone()), Arc::new(SystemClock)).expect("the cards open"));
    let mut connection = HubConnection::connect_with(&relay.url(), identity, HubOptions { cards: true, ..HubOptions::default() }).await.expect("the hub connects");
    let answering = cards.clone();
    tokio::spawn(async move {
        while let Some(card) = connection.accept_card().await {
            tokio::spawn(pill_hub::relay::serve_card(answering.clone(), card));
        }
    });
    (cards, hub_id)
}

fn thread() -> ThreadId {
    ThreadId::parse("thr_01JD0000000000000000000001").unwrap()
}

fn card(n: u8, payload: CardPayload) -> Card {
    let now = SystemClock.now();
    Card {
        id: CardId::parse(&format!("crd_01JD00000000000000000000{n:02}")).unwrap(),
        token: secret::new_token().unwrap(),
        version: 1,
        project: None,
        thread: Some(thread()),
        created_by: Actor::Thread { thread: thread() },
        created_at: now,
        updated_at: now,
        payload,
        visibility: CardVisibility::PublicLink,
        og_mode: CardOgMode::Rich,
        password_hash: None,
        password_by_member: false,
        password_epoch: 0,
        expires_at: Some(now + 7 * 86_400_000),
        revoked_at: None,
    }
}

/// What came back from one HTTP exchange: header names in lower case,
/// values as sent, the body de-chunked.
struct Answer {
    status: u16,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl Answer {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }

    fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }
}

/// One HTTP/1.1 exchange with the relay.
async fn http(addr: SocketAddr, method: &str, path: &str, headers: &[(&str, &str)], body: &[u8]) -> Answer {
    let mut stream = TcpStream::connect(addr).await.unwrap();
    let mut request = format!("{method} {path} HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\nContent-Length: {}\r\n", body.len());
    for (name, value) in headers {
        request.push_str(&format!("{name}: {value}\r\n"));
    }
    request.push_str("\r\n");
    stream.write_all(request.as_bytes()).await.unwrap();
    stream.write_all(body).await.unwrap();
    let mut raw = Vec::new();
    tokio::time::timeout(Duration::from_secs(20), stream.read_to_end(&mut raw)).await.expect("the relay answers in time").unwrap();
    let at = raw.windows(4).position(|w| w == b"\r\n\r\n").expect("a head");
    let head = String::from_utf8_lossy(&raw[..at]).into_owned();
    let mut lines = head.split("\r\n");
    let status = lines.next().and_then(|l| l.split(' ').nth(1)).and_then(|s| s.parse().ok()).unwrap_or(0);
    let headers: Vec<(String, String)> = lines.filter_map(|l| l.split_once(':')).map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_owned())).collect();
    let mut rest = raw[at + 4..].to_vec();
    let chunked = headers.iter().any(|(k, v)| k == "transfer-encoding" && v.eq_ignore_ascii_case("chunked"));
    if chunked && method != "HEAD" {
        let mut out = Vec::new();
        loop {
            let line = rest.windows(2).position(|w| w == b"\r\n").unwrap();
            let size = usize::from_str_radix(std::str::from_utf8(&rest[..line]).unwrap().trim(), 16).unwrap();
            if size == 0 {
                break;
            }
            out.extend_from_slice(&rest[line + 2..line + 2 + size]);
            rest = rest[line + 2 + size + 2..].to_vec();
        }
        rest = out;
    }
    Answer { status, headers, body: rest }
}

/// The CSP the relay puts on a hub's answer for the card at `base`: its
/// scripts may connect to that card's own URL (`<origin><base>/`), `data:`
/// and `blob:`, its forms go to that URL, and neither anywhere else.
fn csp(relay: &RunningRelay, base: &str) -> String {
    format!("sandbox allow-scripts allow-forms; default-src 'self' 'unsafe-inline' data: blob:; connect-src {0}{base}/ data: blob:; form-action {0}{base} {0}{base}/; frame-ancestors 'self'; base-uri 'none'", relay.url())
}

/// A `GET` once the relay passes card requests to the hub (its first
/// moments may still answer the offline page).
async fn get_when_up(addr: SocketAddr, path: &str) -> Answer {
    for _ in 0..100 {
        let answer = http(addr, "GET", path, &[], b"").await;
        if answer.status != 503 {
            return answer;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("the relay never passed {path} on to the hub");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cards_answer_through_the_relay_locked_unlocked_and_revoked() {
    let relay = relay().await;
    let dir = scratch();
    let (cards, hub_id) = hub(&relay, &dir).await;
    let addr = relay.addr();

    // A public structured card: its page, and its preview picture.
    let public = card(1, CardPayload::Structured { template: CardTemplate::Stat, title: "Body weight".into(), subtitle: None, summary: Some("Down a little".into()), data: json!({ "value": 81.4, "unit": "kg", "change": -1.2 }), accent: None, action_schema: None, actions: Vec::new() });
    cards.store().put(&public, Some(&[])).unwrap();
    let base = format!("/c/{hub_id}/{}", public.token);
    let page = get_when_up(addr, &format!("{base}/")).await;
    assert_eq!(page.status, 200, "{}", page.text());
    assert!(page.text().contains("Body weight"), "{}", page.text());
    assert_eq!(page.header("content-security-policy"), Some(csp(&relay, &base).as_str()), "the relay's card headers are on");
    assert_eq!(page.header("x-content-type-options"), Some("nosniff"));
    let og = http(addr, "GET", &format!("{base}/og.png"), &[], b"").await;
    assert_eq!(og.status, 200, "{}", og.text());
    assert_eq!(og.header("content-type"), Some("image/png"));
    assert!(og.body.starts_with(b"\x89PNG\r\n\x1a\n"), "a PNG, whole");
    // A HEAD is the head alone.
    let head = http(addr, "HEAD", &format!("{base}/"), &[], b"").await;
    assert_eq!(head.status, 200);
    assert!(head.body.is_empty());

    // A locked interactive card with a file of its own.
    let mut locked = card(
        2,
        CardPayload::InteractiveHtml {
            title: "Poll".into(),
            caption: None,
            subcaption: None,
            summary: None,
            html: None,
            assets: vec![CardAsset { path: "app.js".into(), attachment: AttachmentId::parse("att_01JD0000000000000000000001").unwrap(), content_type: None }],
            og_attachment: None,
            action_schema: None,
            actions: vec!["vote".into()],
            kit: None,
        },
    );
    locked.password_hash = Some(secret::hash_password(PASSWORD.to_owned()).await.unwrap());
    locked.password_epoch = 1;
    let index = cards.store().keep("index", b"<!doctype html><p>the poll itself</p>", "text/html; charset=utf-8").unwrap();
    let js = cards.store().keep("asset:app.js", b"console.log('poll')", "text/javascript; charset=utf-8").unwrap();
    cards.store().put(&locked, Some(&[index, js])).unwrap();
    let base = format!("/c/{hub_id}/{}", locked.token);

    let form = http(addr, "GET", &format!("{base}/"), &[], b"").await;
    assert_eq!(form.status, 200);
    assert!(!form.text().contains("the poll itself"), "locked: the form, not the card");
    let refused = http(addr, "GET", &format!("{base}/assets/app.js"), &[], b"").await;
    assert_eq!(refused.status, 401);
    // The relay's own pages (here: a hub that is not connected) carry no
    // scripts and connect nowhere.
    let offline_hub = HubIdentity::from_secret_bytes(&[9; 32]).hub_id().to_string();
    let offline = http(addr, "GET", &format!("/c/{offline_hub}/{}/", locked.token), &[], b"").await;
    assert_eq!(offline.status, 503, "{}", offline.text());
    assert!(offline.header("content-security-policy").is_some_and(|csp| csp.contains("connect-src 'none'")), "{:?}", offline.header("content-security-policy"));

    let unlock = http(addr, "POST", &format!("{base}/unlock"), &[("Content-Type", "application/x-www-form-urlencoded")], format!("password={PASSWORD}").as_bytes()).await;
    assert_eq!(unlock.status, 303, "{}", unlock.text());
    assert!(unlock.header("location").is_some_and(|l| l.ends_with(&format!("{base}/"))), "{:?}", unlock.header("location"));
    assert!(unlock.headers.iter().all(|(k, _)| !k.starts_with("x-pill-")), "the verdict stays between the hub and the relay");
    let set_cookie = unlock.header("set-cookie").expect("an unlock cookie");
    assert!(set_cookie.contains(&format!("Path={base}")), "scoped to the card: {set_cookie}");
    assert!(!set_cookie.to_ascii_lowercase().contains("domain="), "{set_cookie}");
    let cookie = set_cookie.split(';').next().unwrap().trim().to_owned();

    let opened = http(addr, "GET", &format!("{base}/"), &[("Cookie", &cookie)], b"").await;
    assert_eq!(opened.status, 200, "{}", opened.text());
    assert!(opened.text().contains("the poll itself"), "{}", opened.text());
    let file = http(addr, "GET", &format!("{base}/assets/app.js"), &[("Cookie", &cookie)], b"").await;
    assert_eq!(file.status, 200, "{}", file.text());
    assert_eq!(file.body, b"console.log('poll')");
    assert_eq!(file.header("content-security-policy"), Some(csp(&relay, &base).as_str()), "every answer of the card's carries its scope");

    // An action with the unlock cookie (`text/plain`): the relay passes
    // the cookie on and it reaches the card's thread.
    let mut actions = cards.take_actions().expect("the action queue");
    let acted = http(addr, "POST", &format!("{base}/action"), &[("Cookie", &cookie), ("Content-Type", "text/plain;charset=UTF-8")], br#"{"action":"vote","vote":"yes"}"#).await;
    assert_eq!(acted.status, 202, "{}", acted.text());
    assert_eq!(acted.header("content-security-policy"), Some(csp(&relay, &base).as_str()));
    let got = tokio::time::timeout(Duration::from_secs(5), actions.recv()).await.expect("the action in time").expect("an action");
    assert_eq!((got.card.clone(), got.payload.clone()), (locked.id.clone(), json!({ "action": "vote", "vote": "yes" })));

    // An action as `window.pillCard.action` really posts it: the card's
    // page is sandboxed (an opaque origin), so its `no-cors` request goes
    // with no cookie, only the page's capability (`?t=`) in the URL the
    // helper names. It too reaches the card's thread through the relay.
    let page = opened.text();
    let cap = page.split("/action?t=").nth(1).and_then(|rest| rest.split('"').next()).expect("the helper posts with a capability").to_owned();
    let acted = http(addr, "POST", &format!("{base}/action?t={cap}"), &[("Content-Type", "text/plain;charset=UTF-8")], br#"{"action":"vote","vote":"no"}"#).await;
    assert_eq!(acted.status, 202, "{}", acted.text());
    assert_eq!(acted.header("content-security-policy"), Some(csp(&relay, &base).as_str()));
    let got = tokio::time::timeout(Duration::from_secs(5), actions.recv()).await.expect("the action in time").expect("an action");
    assert_eq!((got.card.clone(), got.payload.clone()), (locked.id.clone(), json!({ "action": "vote", "vote": "no" })));
    // Neither cookie nor capability: refused, and nothing reaches the hub.
    let refused = http(addr, "POST", &format!("{base}/action"), &[("Content-Type", "text/plain;charset=UTF-8")], br#"{"action":"vote","vote":"maybe"}"#).await;
    assert_eq!(refused.status, 401, "{}", refused.text());
    assert!(tokio::time::timeout(Duration::from_millis(300), actions.recv()).await.is_err(), "no action without a key");

    // A public card with no password: another site's page that has not got
    // the page's key is refused, and the relay answers no preflight for a
    // JSON post. Nor does the page's answer let another origin read the key.
    let mut open = card(3, locked.payload.clone());
    open.password_hash = None;
    let index = cards.store().keep("index", b"<!doctype html><p>an open poll</p>", "text/html; charset=utf-8").unwrap();
    cards.store().put(&open, Some(&[index])).unwrap();
    let base = format!("/c/{hub_id}/{}", open.token);
    let served = http(addr, "GET", &format!("{base}/"), &[("Origin", "https://evil.example")], b"").await;
    assert!(served.header("access-control-allow-origin").is_none());
    assert_eq!(served.header("referrer-policy"), Some("no-referrer"));
    assert!(served.header("content-security-policy").is_some_and(|csp| csp.contains("frame-ancestors")), "{:?}", served.header("content-security-policy"));
    let page = served.text();
    let key = page.split("/action?t=").nth(1).and_then(|rest| rest.split('"').next()).expect("the helper posts with a key").to_owned();
    let evil = [("Origin", "https://evil.example"), ("Sec-Fetch-Site", "cross-site"), ("Content-Type", "text/plain;charset=UTF-8")];
    let refused = http(addr, "POST", &format!("{base}/action"), &evil, br#"{"action":"vote","vote":"evil"}"#).await;
    assert_eq!(refused.status, 403, "{}", refused.text());
    let preflight = http(addr, "OPTIONS", &format!("{base}/action"), &[("Origin", "https://evil.example"), ("Access-Control-Request-Method", "POST"), ("Access-Control-Request-Headers", "content-type")], b"").await;
    assert_eq!(preflight.status, 405, "{}", preflight.text());
    assert!(preflight.header("access-control-allow-origin").is_none());
    // That is as far as it goes. Whoever holds the link reads the key with a
    // plain GET, as here, and their post with it is taken, `cross-site` or
    // not; so is JSON sent outside a browser, with no key at all.
    let acted = http(addr, "POST", &format!("{base}/action?t={key}"), &[("Origin", "null"), ("Sec-Fetch-Site", "cross-site"), ("Content-Type", "text/plain;charset=UTF-8")], br#"{"action":"vote","vote":"open"}"#).await;
    assert_eq!(acted.status, 202, "{}", acted.text());
    let got = tokio::time::timeout(Duration::from_secs(5), actions.recv()).await.expect("the action in time").expect("an action");
    assert_eq!((got.card, got.payload), (open.id.clone(), json!({ "action": "vote", "vote": "open" })), "the one with the key, not the one without");
    let direct = http(addr, "POST", &format!("{base}/action"), &[("Content-Type", "application/json")], br#"{"action":"vote","vote":"direct"}"#).await;
    assert_eq!(direct.status, 202, "{}", direct.text());
    let got = tokio::time::timeout(Duration::from_secs(5), actions.recv()).await.expect("the action in time").expect("an action");
    assert_eq!(got.payload, json!({ "action": "vote", "vote": "direct" }));
    let base = format!("/c/{hub_id}/{}", locked.token);

    // Revoked: only that it is gone, cookie or not.
    cards.revoke(&locked.id).await.unwrap();
    let gone = http(addr, "GET", &format!("{base}/"), &[("Cookie", &cookie)], b"").await;
    assert_eq!(gone.status, 410, "{}", gone.text());
    assert!(!gone.text().contains("the poll itself"));
    cards.revoke(&public.id).await.unwrap();
    let gone = http(addr, "GET", &format!("/c/{hub_id}/{}/", public.token), &[], b"").await;
    assert_eq!(gone.status, 410);

    let _ = std::fs::remove_dir_all(&dir);
}
