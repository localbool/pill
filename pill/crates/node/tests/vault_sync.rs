//! Password manager sync and origin-pinned login fill (VS-1), against a
//! stand-in hub: a machine of the owner's says `vault_sync` (and, with a
//! desktop, `vault_login_fill`) in its hello and answers each order under
//! its id with a fixed code, never a value; a cloud sandbox says neither
//! and refuses every one, `not_this_machine`, its values dropped unread.
//!
//! A pull and a push through a manager, and the fill against a stand-in
//! browser, are `vault_sync`'s and `vault_fill`'s own tests.

mod common;

use std::time::Duration;

use common::*;
use pill_proto::vault::{ExternalItem, LoginField, VaultProvider, VAULT_FILL_FRAME_HOST_FEATURE, VAULT_LOGIN_ANYWHERE_FEATURE, VAULT_LOGIN_FILL_FEATURE, VAULT_SYNC_FEATURE};
use pill_proto::wire::{HubFrame, VaultLoginFill, VaultSyncProbe, VaultSyncPull, VaultSyncPush, WritebackOp};

const SOON: Duration = Duration::from_secs(60);
const PASSWORD: &str = "correct-horse-battery-staple-91";
const CREDENTIAL: &str = "kdbx-passphrase-77";

fn login_fill(id: &str, origins: Vec<String>) -> HubFrame {
    HubFrame::VaultLoginFill(VaultLoginFill {
        id: id.into(),
        login: "kpx/github".into(),
        field: LoginField::Password,
        value: PASSWORD.into(),
        origins,
        allow_domains: Vec::new(),
        thread: None,
        target: Some("T1".into()),
        selector: Some("#password".into()),
        frame_host: None,
        cua: None,
    })
}

fn pull(id: &str) -> HubFrame {
    HubFrame::VaultSyncPull(VaultSyncPull {
        id: id.into(),
        source: "vs_a".into(),
        provider: VaultProvider::KeePassXc,
        scope: Default::default(),
        mode: Default::default(),
        since: None,
        salt: "abcd".into(),
        credential: Some(CREDENTIAL.into()),
        settings: Default::default(),
    })
}

fn push(id: &str) -> HubFrame {
    HubFrame::VaultSyncPush(VaultSyncPush {
        id: id.into(),
        source: "vs_a".into(),
        provider: VaultProvider::KeePassXc,
        op: WritebackOp::Upsert,
        item: {
            // Built field by field: `ExternalItem` wipes itself when dropped.
            let mut item = ExternalItem::default();
            item.external_id = "e1".into();
            item.label = "GitHub".into();
            item.password = PASSWORD.into();
            item
        },
        base_revision: None,
        changed: Vec::new(),
        urls_given: None,
        salt: "abcd".into(),
        credential: Some(CREDENTIAL.into()),
        settings: Default::default(),
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_owners_machine_syncs_and_pins_a_logins_origin() {
    let scratch = Scratch::new("vault-sync");
    let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let nothing = format!("http://127.0.0.1:{}", closed.local_addr().unwrap().port());
    drop(closed);
    let hub = Hub::start().await;
    let mut node = NodeProcess::start(&scratch.dir, &hub.address(), free_port(), &[("PILL_VAULT_CDP_ENDPOINT", &nothing), ("DISPLAY", ":0")]);
    hub.hellos(1, SOON).await;
    let features = hub.wait("the hello", SOON, |seen| seen.hellos.first().map(|hello| hello.features.clone())).await;
    assert!(features.iter().any(|f| f == VAULT_SYNC_FEATURE), "{features:?}");
    assert!(features.iter().any(|f| f == VAULT_LOGIN_FILL_FEATURE) && features.iter().any(|f| f == VAULT_LOGIN_ANYWHERE_FEATURE) && features.iter().any(|f| f == VAULT_FILL_FRAME_HOST_FEATURE), "{features:?}");

    // A probe: every provider, each said where it stands.
    assert!(hub.send(&HubFrame::VaultSyncProbe(VaultSyncProbe { id: "q1".into(), provider: None, settings: Default::default() })));
    let probed = hub.wait("the probe", SOON, |seen| seen.vault_probes.get("q1").cloned()).await;
    assert!(probed.ok && probed.found.len() == 7, "{probed:?}");

    // A login goes on to the browser (none here), kept to its sites or not.
    for (id, origins) in [("lf-1", Vec::new()), ("lf-2", vec!["https://github.com".to_owned()])] {
        assert!(hub.send(&login_fill(id, origins)));
        let filled = hub.wait("the fill", SOON, |seen| seen.login_fills.get(id).cloned()).await;
        assert!(!filled.ok && filled.error.as_deref().is_some_and(|e| e.starts_with("no_browser: ")), "{filled:?}");
    }
    // One for computer use goes to the desktop, never to a browser: this hub
    // speaks none, so it is off here. One kept to a site goes to neither.
    for (id, allow, code) in [("lf-3", Vec::new(), "cua_disabled: "), ("lf-4", vec!["github.com".to_owned()], "origin_mismatch: ")] {
        let HubFrame::VaultLoginFill(mut order) = login_fill(id, Vec::new()) else { unreachable!() };
        (order.target, order.selector, order.allow_domains, order.cua) = (None, None, allow, Some(Default::default()));
        assert!(hub.send(&HubFrame::VaultLoginFill(order)));
        let filled = hub.wait("the fill", SOON, |seen| seen.login_fills.get(id).cloned()).await;
        assert!(!filled.ok && filled.error.as_deref().is_some_and(|e| e.starts_with(code)), "{filled:?}");
    }

    // KeePassXC with no database set: its pull and push are refused with
    // fixed codes (and a fixed detail alone, VS-1R3), never a value.
    assert!(hub.send(&pull("p1")));
    let batch = hub.wait("the pull", SOON, |seen| seen.vault_batches.get("p1").cloned()).await;
    assert_eq!((batch.ok, batch.error.as_deref()), (false, Some("invalid")), "{batch:?}");
    assert!(batch.detail.as_deref().is_none_or(pill_proto::vault::error_code_ok), "a fixed detail alone: {batch:?}");
    assert!(hub.send(&push("w1")));
    let pushed = hub.wait("the push", SOON, |seen| seen.vault_pushes.get("w1").cloned()).await;
    assert_eq!((pushed.ok, pushed.error.as_deref()), (false, Some("invalid")), "{pushed:?}");
    assert!(pushed.detail.as_deref().is_none_or(pill_proto::vault::error_code_ok), "a fixed detail alone: {pushed:?}");

    node.stop();
    let log = node.log();
    assert!(!log.contains(PASSWORD) && !log.contains(CREDENTIAL), "never a value in the node's log");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_cloud_sandbox_says_neither_and_refuses_every_order() {
    let scratch = Scratch::new("vault-sync-sandbox");
    let hub = Hub::start().await;
    let mut node = NodeProcess::start(&scratch.dir, &hub.address(), free_port(), &[("PILL_SANDBOX_PROVIDER", "test"), ("DISPLAY", ":0")]);
    hub.hellos(1, SOON).await;
    let features = hub.wait("the hello", SOON, |seen| seen.hellos.first().map(|hello| hello.features.clone())).await;
    assert!(!features.iter().any(|f| f == VAULT_SYNC_FEATURE || f == VAULT_LOGIN_FILL_FEATURE || f == VAULT_LOGIN_ANYWHERE_FEATURE || f == VAULT_FILL_FRAME_HOST_FEATURE), "{features:?}");

    assert!(hub.send(&login_fill("lf-s", vec!["https://github.com".into()])));
    assert!(hub.send(&HubFrame::VaultSyncProbe(VaultSyncProbe { id: "q-s".into(), provider: None, settings: Default::default() })));
    assert!(hub.send(&pull("p-s")));
    assert!(hub.send(&push("w-s")));
    let filled = hub.wait("the fill", SOON, |seen| seen.login_fills.get("lf-s").cloned()).await;
    assert!(!filled.ok && filled.error.as_deref().is_some_and(|e| e.starts_with("not_this_machine: ")), "{filled:?}");
    let probed = hub.wait("the probe", SOON, |seen| seen.vault_probes.get("q-s").cloned()).await;
    assert_eq!((probed.ok, probed.error.as_deref(), probed.found.len()), (false, Some("not_this_machine"), 0));
    let batch = hub.wait("the pull", SOON, |seen| seen.vault_batches.get("p-s").cloned()).await;
    assert_eq!((batch.ok, batch.error.as_deref(), batch.items.len()), (false, Some("not_this_machine"), 0));
    let pushed = hub.wait("the push", SOON, |seen| seen.vault_pushes.get("w-s").cloned()).await;
    assert_eq!((pushed.ok, pushed.error.as_deref()), (false, Some("not_this_machine")));

    node.stop();
    let log = node.log();
    assert!(!log.contains(PASSWORD) && !log.contains(CREDENTIAL), "never a value in the node's log");
}
