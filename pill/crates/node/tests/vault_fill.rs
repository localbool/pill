//! A vaulted card's field to type into a page (VC-4), against a stand-in
//! hub: the node says `vault_card_fill` in its hello, answers each
//! `vault_card_fill` under its id with a fixed reason and never the value,
//! keeps the value out of its log, and a browser that never answers holds
//! up neither the hub line nor the answer past its bound.
//!
//! The fill itself, against a stand-in browser (frames in their own
//! process, masked and controlled fields, lists), is `vault_fill`'s own
//! tests.

mod common;

use std::time::{Duration, Instant};

use common::*;
use pill_proto::vault::{CardField, VAULT_CARD_FILL_FEATURE, VAULT_FILL_FRAME_HOST_FEATURE};
use pill_proto::wire::{HubFrame, Settings, VaultCardFill, VaultCardFilled};

const SOON: Duration = Duration::from_secs(60);
const PAN: &str = "4242424242424242";

fn fill(id: &str, frame_host: Option<&str>) -> HubFrame {
    HubFrame::VaultCardFill(VaultCardFill {
        id: id.into(),
        card: "TRAVEL_CARD".into(),
        field: CardField::CardNumber,
        value: PAN.into(),
        thread: None,
        // The agent's own tab, by its CDP target id.
        target: Some("T1".into()),
        selector: Some("#cc-number".into()),
        frame_host: frame_host.map(str::to_owned),
    })
}

fn refused(filled: &VaultCardFilled, code: &str) {
    assert!(!filled.ok, "{filled:?}");
    let error = filled.error.as_deref().unwrap_or_default();
    assert!(error.starts_with(&format!("{code}: ")), "{error}");
    assert!(!error.contains(PAN), "never the value: {error}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_card_fill_is_answered_beside_the_line_and_never_with_its_value() {
    let scratch = Scratch::new("vault-fill");
    // No browser here: a port nothing listens on.
    let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let nothing = format!("http://127.0.0.1:{}", closed.local_addr().unwrap().port());
    drop(closed);
    let hub = Hub::start().await;
    // A desktop (a display, on Linux): only such a machine says it fills cards.
    let mut node = NodeProcess::start(&scratch.dir, &hub.address(), free_port(), &[("PILL_VAULT_CDP_ENDPOINT", &nothing), ("DISPLAY", ":0")]);
    hub.hellos(1, SOON).await;
    let features = hub.wait("the hello", SOON, |seen| seen.hellos.first().map(|hello| hello.features.clone())).await;
    assert!(features.iter().any(|feature| feature == VAULT_CARD_FILL_FEATURE) && features.iter().any(|feature| feature == VAULT_FILL_FRAME_HOST_FEATURE), "{features:?}");

    // One that names its frame is read, and answered, as any other.
    for (id, frame_host) in [("vf-1", None), ("vf-1f", Some("js.chargebee.com"))] {
        assert!(hub.send(&fill(id, frame_host)));
        let filled = hub.wait("the fill's answer", SOON, |seen| seen.vault_fills.get(id).cloned()).await;
        refused(&filled, "no_browser");
    }
    node.stop();
    assert!(!node.log().contains(PAN), "the value is never in the node's log");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_browser_that_never_answers_holds_up_neither_the_line_nor_the_answer() {
    let scratch = Scratch::new("vault-fill-stalled");
    // A browser that takes the connection and never says a word.
    let silent = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://127.0.0.1:{}", silent.local_addr().unwrap().port());
    let hub = Hub::start().await;
    let mut node = NodeProcess::start(&scratch.dir, &hub.address(), free_port(), &[("PILL_VAULT_CDP_ENDPOINT", &endpoint)]);
    hub.hellos(1, SOON).await;

    let sent = Instant::now();
    assert!(hub.send(&fill("vf-2", None)));
    // An order behind it is taken at once.
    let applied = hub.order("settings-1", &HubFrame::Settings(Settings { id: "settings-1".into(), ..Settings::default() })).await;
    assert!(applied.ok, "{applied:?}");
    assert!(hub.seen(|seen| seen.vault_fills.is_empty()), "the fill still waits on the browser");
    let filled = hub.wait("the fill's answer", SOON, |seen| seen.vault_fills.get("vf-2").cloned()).await;
    refused(&filled, "timed_out");
    let took = sent.elapsed();
    assert!(took >= Duration::from_secs(14) && took < Duration::from_secs(20), "within the node's bound, before the hub's: {took:?}");
    node.stop();
    drop(silent);
    assert!(!node.log().contains(PAN));
}
