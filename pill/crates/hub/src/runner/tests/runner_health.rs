//! The runner's watch end to end, on a real hub (P0-A, bugs/triage
//! #44976): a runner held inside one message is said stalled on `/healthz`
//! (503, `ok: false`) and in the watch's own counts, and healthy again once
//! it moves; a shadow hub's runner is never watched.

use std::sync::Arc;
use std::time::{Duration, Instant};

use pill_proto::command::NodePair;
use pill_proto::{Actor, Command, Envelope};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::runner::health::{RunnerPublic, RunnerState};

/// `GET /healthz` on `address`: its status and body.
async fn healthz(address: &str) -> (u16, serde_json::Value) {
    let mut stream = tokio::net::TcpStream::connect(address).await.expect("the clients' address");
    stream.write_all(b"GET /healthz HTTP/1.1\r\nhost: hub\r\nconnection: close\r\n\r\n").await.unwrap();
    let mut answer = Vec::new();
    tokio::time::timeout(Duration::from_secs(10), stream.read_to_end(&mut answer)).await.expect("answered in time").unwrap();
    let answer = String::from_utf8(answer).unwrap();
    let (head, body) = answer.split_once("\r\n\r\n").unwrap_or_else(|| panic!("{answer}"));
    let status = head.split_whitespace().nth(1).and_then(|code| code.parse().ok()).unwrap_or_else(|| panic!("{head}"));
    (status, serde_json::from_str(body).unwrap_or_else(|_| panic!("{answer}")))
}

/// Asks `/healthz` until `wanted` holds of an answer (the phase is the
/// process's, and another test's hub starting moves it for a moment), and
/// returns that answer.
async fn healthz_until(address: &str, what: &str, wanted: impl Fn(u16, &serde_json::Value) -> bool) -> (u16, serde_json::Value) {
    let began = Instant::now();
    loop {
        let (status, body) = healthz(address).await;
        if wanted(status, &body) {
            return (status, body);
        }
        assert!(began.elapsed() < Duration::from_secs(20), "{what}: last said {status} {body}");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

fn folder(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("pill-hub-runner-health-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_held_runner_fails_healthz_with_its_stage_and_recovers_once_it_moves() {
    let dir = folder("stall");
    let clock = Arc::new(crate::ManualClock::at(1_900_000_000_000));
    let mut config = crate::Config::at(&dir);
    config.clients = Some("127.0.0.1:0".into());
    config.runner_canary_ms = 25;
    config.runner_warn_ms = 50;
    config.runner_stall_ms = 120;
    config.runner_diag_every_ms = 50;
    let owner = crate::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    let hub = crate::Hub::start(config, clock.clone()).await.unwrap();
    hub.settle().await;
    let address = std::fs::read_to_string(dir.join(crate::CLIENTS_ADDRESS_FILE)).unwrap();
    let health = hub.runner_health();

    // Healthy: 200, the runner healthy and caught up.
    let (status, body) = healthz_until(&address, "healthy at first", |_, body| body["phase"] == "healthy" && body["runner_rev_lag"] == 0 && body["runner"] == "healthy").await;
    assert_eq!((status, body["ok"].as_bool()), (200, Some(true)), "{body}");
    // A slow debug start may have been warned of: what is counted from here
    // is this test's own, once any episode before it has cleared.
    let began = Instant::now();
    while health.snapshot().in_episode {
        assert!(began.elapsed() < Duration::from_secs(10), "{:?}", health.snapshot());
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let before = health.snapshot();

    // Held inside one message, while the record moves on past it.
    let release = hub.pause_runner().await;
    let pair = NodePair { id: None, name: "A machine".into(), public_key: crate::keys::digest("runner-health") };
    hub.record.apply(Envelope::new("pair", Actor::Member { member: owner }, Command::NodePair(pair))).await.unwrap();
    let began = Instant::now();
    while health.snapshot().stall_count == before.stall_count {
        assert!(began.elapsed() < Duration::from_secs(5), "the watch trips within a few looks: {:?}", health.snapshot());
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let snap = health.snapshot();
    assert_eq!(snap.last_stall_stage, Some("msg:pause"), "{snap:?}");
    assert!(snap.last_diagnostic.as_deref().is_some_and(|line| line.starts_with("pill-hub: runner stalled: stage=msg:pause ")), "{snap:?}");
    assert!(snap.pending_batches >= 1 && snap.rev_lag >= 1, "{snap:?}");

    // `/healthz` fails while the hub is otherwise healthy, in a word and
    // two numbers.
    let (status, body) = healthz_until(&address, "stalled while healthy", |_, body| body["phase"] == "healthy").await;
    assert_eq!((status, body["ok"].as_bool(), body["runner"].as_str()), (503, Some(false), Some("stalled")), "{body}");
    assert!(body["runner_lag_ms"].as_u64().unwrap() >= 120, "{body}");
    assert!(body["runner_rev_lag"].as_u64().unwrap() >= 1, "{body}");
    let text = body.to_string();
    for never in ["msg:", "pause", "tid", "thr_", "nod_", "/", "pid", "error"] {
        assert!(!text.contains(never), "`{never}` in {text}");
    }

    // Let go: it takes in what waited, and is healthy and caught up again.
    let _ = release.send(());
    hub.settle().await;
    let (status, body) = healthz_until(&address, "healthy again", |_, body| body["phase"] == "healthy" && body["runner"] == "healthy" && body["runner_rev_lag"] == 0).await;
    assert_eq!((status, body["ok"].as_bool()), (200, Some(true)), "{body}");
    let began = Instant::now();
    while health.snapshot().cleared_count == before.cleared_count {
        assert!(began.elapsed() < Duration::from_secs(5), "the clearing is said: {:?}", health.snapshot());
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    // Caught up: nothing waits for it (polled, as what it does next may
    // hand it more for a moment).
    let began = Instant::now();
    loop {
        let snap = health.snapshot();
        if snap.canary_acked >= 1 && snap.pending_batches == 0 && snap.rev_lag == 0 {
            break;
        }
        assert!(began.elapsed() < Duration::from_secs(10), "caught up: {snap:?}");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    hub.stop().await;
    let _ = std::fs::remove_dir_all(&dir);
}

/// A shadow hub runs no runner: never watched, never stalled.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_shadow_hubs_runner_is_never_watched() {
    let dir = folder("shadow");
    let clock = Arc::new(crate::ManualClock::at(1_900_000_000_000));
    let mut config = crate::Config::at(&dir);
    config.shadow = true;
    config.runner_canary_ms = 25;
    config.runner_warn_ms = 50;
    config.runner_stall_ms = 120;
    crate::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    let hub = crate::Hub::start(config, clock).await.unwrap();
    let health = hub.runner_health();
    assert!(!health.enabled());
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(health.public(), RunnerPublic::DISABLED);
    let snap = health.snapshot();
    assert_eq!((snap.state, snap.canary_sent, snap.stall_count, snap.pending_batches), (Some(RunnerState::Disabled), 0, 0, 0), "{snap:?}");
    hub.stop().await;
    let _ = std::fs::remove_dir_all(&dir);
}
