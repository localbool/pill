//! The hub's cards behind two real pill.link relays, for checks in real
//! browsers (`scripts/cards-browser-check.sh`): the card CSP's
//! `connect-src`, the unlock cookie's path, `?t=` capability links, and
//! `window.pillCard.action(…)` reaching the hub.
//!
//! ```sh
//! cargo run -p pill-hub --example cards_browser_hub
//! ```
//!
//! Starts a relay serving cards on its own origin (`http://127.0.0.1:<a>`)
//! and one serving them on a separate cards origin
//! (`http://localhost:<b>`, its own origin `http://127.0.0.1:<b>`), both
//! with `https://app.pill.link` as the app, and one hub's cards connected
//! to each. With `PILL_CARDS_TLS_ORIGIN` (`https://localhost:<c>`, a TLS
//! proxy of the caller's), a third relay whose cards origin that is, at
//! `tls_backend` for the proxy to forward to. Puts five cards: a public
//! structured one, a public interactive one, a password-guarded one of
//! each (password [`PASSWORD`]), and a public page made with Pill's card
//! kit (`kit: 1`). Prints one line, `ready <json>` (the
//! relays' card origins, the hub id, each card's token, the password), once
//! the relays pass card requests on; then `action <token> <payload>` for each action the
//! hub takes. Stops on Ctrl-C (`SIGINT`), at any point, removing its scratch
//! directory (`$TMPDIR/pill-cards-browser-*`).

use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use pill_hub::cards::{secret, Cards};
use pill_hub::clock::{Clock, SystemClock};
use pill_link_client::{HubConnection, HubIdentity, HubOptions};
use pill_link_server::{Config, Rate, RunningRelay};
use pill_proto::cards::{Card, CardAsset, CardOgMode, CardPayload, CardTemplate, CardVisibility, CARD_KIT};
use pill_proto::{Actor, AttachmentId, CardId, ThreadId};
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

const SEED: [u8; 32] = [11; 32];
const PASSWORD: &str = "opensesame1";

/// An interactive card's page: a stylesheet, a picture and a script of its
/// own (`assets/…`, which the hub makes absolute, with the capability on a
/// guarded card), and `window.__probe()` in `app.js`.
const PAGE: &str = "<!doctype html><html><head><meta charset=\"utf-8\"><title>Poll</title>\
<link rel=\"stylesheet\" href=\"assets/style.css\"></head><body><h1 id=\"title\">Poll</h1>\
<img id=\"logo\" alt=\"\" src=\"assets/logo.svg\"><script src=\"assets/app.js\"></script></body></html>";

/// A page an agent might write with Pill's card kit: its figure, tabs, chart
/// and range, and a press sent as its action.
const KIT_PAGE: &str = r##"<!doctype html><html><head><title>Savings plan</title></head><body class="stack">
<div><pill-figure id="end" currency="AED" value="0"></pill-figure></div>
<pill-chart id="c" height="132"></pill-chart>
<div class="key"><span><i style="--k:var(--blue)"></i>Paid in</span><span><i style="--k:var(--teal)"></i>Growth</span></div>
<pill-tabs id="y" options="5 years,10 years,20 years" value="1"></pill-tabs>
<label><span class="row"><span class="soft">Each month</span><output id="mo"></output></span><input id="m" type="range" min="500" max="10000" step="250" value="3000"></label>
<button id="go" class="primary" type="button">Start this plan</button>
<script>
var $=function(i){return document.getElementById(i)};
function draw(){var years=[5,10,20][$('y').value],m=+$('m').value,paid=[],grown=[],names=[],v=0;
for(var i=0;i<=years*12;i++){if(i)v=v*1.005+m;if(i%(years*2)===0){paid.push(i*m);grown.push(Math.max(0,v-i*m));names.push(String(2026+Math.floor(i/12)))}}
$('c').series=[{name:'Paid in',values:paid},{name:'Growth',values:grown}];$('c').labels=names;$('end').value=Math.round(v);$('mo').textContent='AED '+m.toLocaleString('en-US')}
document.addEventListener('input',draw);document.addEventListener('change',draw);draw();
window.__choice='kit';$('go').onclick=function(){pillCard.action({action:'choose',choice:window.__choice})};
</script></body></html>"##;

const STYLE: &str = "#title{color:rgb(1, 2, 3)}";

const LOGO: &str = "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"8\" height=\"8\"><rect width=\"8\" height=\"8\" fill=\"#123\"/></svg>";

/// What the card's own scripts can do, as a browser runs them: its
/// stylesheet and picture loaded, `fetch` of `data:` and `blob:` URLs and
/// of its own `assets/…` (`no-cors`), and `window.pillCard.action(…)`.
const APP: &str = r#"window.__probe = async function (choice) {
  const out = {};
  out.style = getComputedStyle(document.getElementById("title")).color;
  const logo = document.getElementById("logo");
  if (!logo.complete) await new Promise((done) => { logo.onload = done; logo.onerror = done; });
  out.logo = logo.naturalWidth;
  out.logoSrc = logo.getAttribute("src");
  try { out.data = await (await fetch("data:text/plain,from-data")).text(); } catch (e) { out.data = "rejected: " + e; }
  try {
    const url = URL.createObjectURL(new Blob(["from-blob"], { type: "text/plain" }));
    out.blob = await (await fetch(url)).text();
    URL.revokeObjectURL(url);
  } catch (e) { out.blob = "rejected: " + e; }
  try { out.asset = (await fetch(window.pillCard.assetUrl("logo.svg"), { mode: "no-cors" })).type; } catch (e) { out.asset = "rejected: " + e; }
  try { const r = await window.pillCard.action({ action: "choose", choice: choice }); out.action = r.type + ":" + r.status; } catch (e) { out.action = "rejected: " + e; }
  return out;
};
"#;

fn thread() -> ThreadId {
    ThreadId::parse("thr_01JD0000000000000000000001").expect("a thread id")
}

fn card(n: u8, payload: CardPayload) -> Card {
    let now = SystemClock.now();
    Card {
        id: CardId::parse(&format!("crd_01JD00000000000000000000{n:02}")).expect("a card id"),
        token: secret::new_token().expect("a token"),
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
        expires_at: Some(now + 86_400_000),
        revoked_at: None,
    }
}

fn structured(title: &str) -> CardPayload {
    CardPayload::Structured { template: CardTemplate::Stat, title: title.into(), subtitle: None, summary: Some("Down a little".into()), data: json!({ "value": 81.4, "unit": "kg", "change": -1.2 }), accent: None, action_schema: None, actions: Vec::new() }
}

fn interactive(title: &str) -> CardPayload {
    let asset = |path: &str, n: u8| CardAsset { path: path.into(), attachment: AttachmentId::parse(&format!("att_01JD00000000000000000000{n:02}")).expect("an attachment id"), content_type: None };
    CardPayload::InteractiveHtml {
        title: title.into(),
        caption: None,
        subcaption: None,
        summary: None,
        html: None,
        assets: vec![asset("style.css", 1), asset("logo.svg", 2), asset("app.js", 3)],
        og_attachment: None,
        action_schema: Some(json!({ "type": "object", "required": ["choice"], "properties": { "action": { "const": "choose" }, "choice": { "type": "string" } }, "additionalProperties": false })),
        actions: vec!["choose".into()],
        kit: None,
    }
}

/// The page made with the card kit.
fn dressed(title: &str) -> CardPayload {
    let mut page = interactive(title);
    if let CardPayload::InteractiveHtml { assets, kit, .. } = &mut page {
        assets.clear();
        *kit = Some(CARD_KIT);
    }
    page
}

/// Puts `card`, with the interactive page and its files when it is one.
async fn put(cards: &Cards, mut card: Card, guarded: bool) -> Card {
    if guarded {
        card.password_hash = Some(secret::hash_password(PASSWORD.to_owned()).await.expect("a password hash"));
        card.password_epoch = 1;
    }
    let files = if card.payload.has_kit() {
        vec![cards.store().keep("index", KIT_PAGE.as_bytes(), "text/html; charset=utf-8").expect("the page")]
    } else if matches!(card.payload, CardPayload::InteractiveHtml { .. }) {
        let store = cards.store();
        vec![
            store.keep("index", PAGE.as_bytes(), "text/html; charset=utf-8").expect("the page"),
            store.keep("asset:style.css", STYLE.as_bytes(), "text/css; charset=utf-8").expect("the stylesheet"),
            store.keep("asset:logo.svg", LOGO.as_bytes(), "image/svg+xml").expect("the picture"),
            store.keep("asset:app.js", APP.as_bytes(), "text/javascript; charset=utf-8").expect("the script"),
        ]
    } else {
        Vec::new()
    };
    cards.store().put(&card, Some(&files)).expect("the card is kept");
    card
}

/// A relay on `listener`: generous limits (one run asks for a few dozen
/// card URLs from one address), and the cards origin when one is given,
/// else cards on its own.
fn relay(listener: TcpListener, cards_origin: Option<String>) -> RunningRelay {
    let addr = listener.local_addr().expect("an address");
    let config = Config {
        listen: addr,
        ping_interval: Duration::from_secs(1),
        shutdown_grace: Duration::from_secs(1),
        rate_tunnel: Rate::UNLIMITED,
        rate_hub_connect: Rate::UNLIMITED,
        rate_hub_takeover: Rate::UNLIMITED,
        rate_status: Rate::UNLIMITED,
        rate_stream_open: Rate::UNLIMITED,
        rate_card: Rate::UNLIMITED,
        app_url: Some("https://app.pill.link".into()),
        public_url: Some(format!("http://{addr}")),
        cards_allow_relay_origin: cards_origin.is_none(),
        cards_origin,
        ..Config::default()
    };
    RunningRelay::start_on(listener, config).expect("the relay starts")
}

/// Connects `cards` to `relay` and answers each card request with them, as
/// the hub's relay session does.
async fn connect(relay: &RunningRelay, identity: Arc<HubIdentity>, cards: Arc<Cards>) {
    let mut connection = HubConnection::connect_with(&relay.url(), identity, HubOptions { cards: true, ..HubOptions::default() }).await.expect("the hub connects");
    tokio::spawn(async move {
        while let Some(card) = connection.accept_card().await {
            tokio::spawn(pill_hub::relay::serve_card(cards.clone(), card));
        }
    });
}

/// The status of a `GET` of `path` on `addr`, with `Host: host`.
async fn status(addr: SocketAddr, host: &str, path: &str) -> u16 {
    let Ok(mut stream) = TcpStream::connect(addr).await else { return 0 };
    let request = format!("GET {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n");
    if stream.write_all(request.as_bytes()).await.is_err() {
        return 0;
    }
    let mut raw = Vec::new();
    let _ = tokio::time::timeout(Duration::from_secs(5), stream.read_to_end(&mut raw)).await;
    String::from_utf8_lossy(&raw).split(' ').nth(1).and_then(|s| s.parse().ok()).unwrap_or(0)
}

/// Waits until the relay passes card requests for `path` on (its first
/// moments answer the offline page, 503).
async fn wait_up(addr: SocketAddr, host: &str, path: &str) {
    for _ in 0..200 {
        if !matches!(status(addr, host, path).await, 0 | 503) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("the relay at {addr} never passed {path} on to the hub");
}

/// The scratch directory the cards live in, removed however the example
/// ends (Ctrl-C, its action queue closing, or a panic).
struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[tokio::main(flavor = "multi_thread", worker_threads = 4)]
async fn main() {
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes).expect("random bytes");
    let scratch = Scratch(std::env::temp_dir().join(format!("pill-cards-browser-{}-{}", std::process::id(), u64::from_le_bytes(bytes))));
    // One Ctrl-C future for the whole run, set up before anything else: a
    // caller that stops early (a failed check, before `ready` or after)
    // still ends it here, the relays dropped and the scratch removed.
    let stop = tokio::signal::ctrl_c();
    tokio::pin!(stop);
    tokio::select! {
        () = serve(&scratch.0) => {}
        _ = &mut stop => {}
    }
}

/// The relays, the hub's cards, `ready`, then each action, until the
/// action queue closes.
async fn serve(dir: &Path) {
    let identity = Arc::new(HubIdentity::from_secret_bytes(&SEED));
    let hub_id = identity.hub_id().to_string();
    let cards = Arc::new(Cards::open(dir, Some(&SEED), Some(hub_id.clone()), Arc::new(SystemClock)).expect("the cards open"));
    let mut actions = cards.take_actions().expect("the action queue");

    let public_structured = put(&cards, card(1, structured("Body weight")), false).await;
    let public_interactive = put(&cards, card(2, interactive("Team poll")), false).await;
    let guarded_interactive = put(&cards, card(3, interactive("Guarded poll")), true).await;
    let guarded_structured = put(&cards, card(4, structured("Guarded weight")), true).await;
    let public_kit = put(&cards, card(5, dressed("Savings plan")), false).await;

    let own = TcpListener::bind("127.0.0.1:0").await.expect("a port");
    let own_addr = own.local_addr().expect("an address");
    let split = TcpListener::bind("127.0.0.1:0").await.expect("a port");
    let split_addr = split.local_addr().expect("an address");
    let cards_origin = format!("http://localhost:{}", split_addr.port());
    let own_relay = relay(own, None);
    let split_relay = relay(split, Some(cards_origin.clone()));
    connect(&own_relay, identity.clone(), cards.clone()).await;
    connect(&split_relay, identity.clone(), cards.clone()).await;
    // Behind a TLS proxy of the caller's (`PILL_CARDS_TLS_ORIGIN`, an
    // `https://` origin it forwards to this relay as is, `Host` included):
    // the cards' Secure unlock cookie is kept by every browser only over
    // `https`. It is the relay's cards origin, not its public URL, which the
    // hub's sign-in names and the hub dials directly.
    let tls_origin = std::env::var("PILL_CARDS_TLS_ORIGIN").ok().filter(|o| o.starts_with("https://"));
    let mut tls = None;
    if let Some(origin) = &tls_origin {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("a port");
        let addr = listener.local_addr().expect("an address");
        let tls_relay = relay(listener, Some(origin.clone()));
        connect(&tls_relay, identity.clone(), cards.clone()).await;
        tls = Some((tls_relay, addr));
    }

    let probe = format!("/c/{hub_id}/{}/", public_structured.token);
    wait_up(own_addr, &own_addr.to_string(), &probe).await;
    wait_up(split_addr, &format!("localhost:{}", split_addr.port()), &probe).await;
    if let Some((_, addr)) = &tls {
        let host = tls_origin.as_deref().and_then(|o| o.strip_prefix("https://")).unwrap_or_default();
        wait_up(*addr, host, &probe).await;
    }
    let mut origins = json!({ "relay-origin": format!("http://{own_addr}"), "cards-origin": cards_origin });
    if let Some(origin) = &tls_origin {
        origins["https-origin"] = json!(origin);
    }

    let ready = json!({
        "hub_id": hub_id,
        "origins": origins,
        "redirecting_origin": format!("http://{split_addr}"),
        "tls_backend": tls.as_ref().map(|(_, addr)| addr.to_string()),
        "password": PASSWORD,
        "cards": {
            "public_structured": public_structured.token,
            "public_interactive": public_interactive.token,
            "guarded_interactive": guarded_interactive.token,
            "guarded_structured": guarded_structured.token,
            "public_kit": public_kit.token,
        },
    });
    println!("ready {ready}");

    let tokens: Vec<(CardId, String)> = [&public_structured, &public_interactive, &guarded_interactive, &guarded_structured, &public_kit].iter().map(|c| (c.id.clone(), c.token.clone())).collect();
    while let Some(action) = actions.recv().await {
        let token = tokens.iter().find(|(id, _)| *id == action.card).map_or("?", |(_, token)| token.as_str());
        println!("action {token} {}", action.payload);
    }
    drop(own_relay);
    drop(split_relay);
    drop(tls);
}
