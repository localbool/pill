//! A hub never asks the release mirror for a release unless it is told
//! to look. A hub started as a library (`Hub::start(Config::at(..))`, as
//! every test and demo starts one) sends nothing to `PILL_RELEASE_URL`, at
//! start, at its rollout's ticks, or when the workspace switches tracks;
//! one whose `release_check_ms` is `None` or `Some(ms > 0)` looks at once.
//! The `pill-hub` program looks by default (every 6 hours on `stable`,
//! every 10 minutes on `redpill`, the first at start), and not when
//! `PILL_HUB_RELEASE_CHECK_MS=0`, as the tests' hubs are started; a value
//! that is not a number stops it from starting at all.
//!
//! The mirror here is a local server that counts what it is asked; it
//! answers 404, as `releases.pill.dev` answered the test hubs that asked
//! it ~150k times a day.
//!
//! Run with `cargo test -p pill-hub --test release_check_default`.

mod common;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const T0: i64 = 1_900_000_000_000;

/// A release mirror on 127.0.0.1 that keeps the request line of every
/// request it is sent, and answers each 404.
struct Mirror {
    base: String,
    seen: Arc<Mutex<Vec<String>>>,
    serving: tokio::task::JoinHandle<()>,
}

impl Mirror {
    async fn start() -> Mirror {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let seen = Arc::new(Mutex::new(Vec::new()));
        let kept = seen.clone();
        let serving = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else { return };
                let kept = kept.clone();
                tokio::spawn(async move {
                    let mut head = Vec::new();
                    let mut buf = [0u8; 1024];
                    while !head.windows(4).any(|w| w == b"\r\n\r\n") {
                        match socket.read(&mut buf).await {
                            Ok(0) | Err(_) => break,
                            Ok(n) => head.extend_from_slice(&buf[..n]),
                        }
                    }
                    let line = String::from_utf8_lossy(&head).lines().next().unwrap_or("(a connection that said nothing)").to_owned();
                    kept.lock().unwrap().push(line);
                    let _ = socket.write_all(b"HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\nconnection: close\r\n\r\n").await;
                });
            }
        });
        Mirror { base, seen, serving }
    }

    fn seen(&self) -> Vec<String> {
        self.seen.lock().unwrap().clone()
    }

    /// Names this mirror to the hubs this process starts next: a hub reads
    /// it from the environment as it starts. One test in this binary, so
    /// no other hub reads it meanwhile.
    fn name_to_hubs(&self) {
        std::env::set_var("PILL_RELEASE_URL", &self.base);
        std::env::set_var("PILL_RELEASE_ALLOW_HTTP", "1");
        std::env::set_var("PILL_RELEASE_GITHUB", "off");
    }

    /// The environment a `pill-hub` program needs to ask this mirror.
    fn env(&self) -> Vec<(&'static str, String)> {
        vec![("PILL_RELEASE_URL", self.base.clone()), ("PILL_RELEASE_ALLOW_HTTP", "1".into()), ("PILL_RELEASE_GITHUB", "off".into()), ("PILL_HUB_LOCAL_NODE", "off".into())]
    }
}

impl Drop for Mirror {
    fn drop(&mut self) {
        self.serving.abort();
    }
}

/// A hub as a library, in `scratch`, with `config` changed by `set`; its
/// member's client.
async fn hub(scratch: &Scratch, set: impl FnOnce(&mut Config)) -> (Hub, Client) {
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(T0));
    let mut config = Config::at(&data);
    set(&mut config);
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock).await.unwrap();
    let member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    (hub, member)
}

/// What a hub that looks asks for first: its channel's releases. Its
/// notes are asked for beside it, and may come before it.
const RELEASES: &str = "GET /channels/stable.json ";

/// Waits until the mirror was asked for what starts with `wanted`, at most
/// `within`: everything it was asked for by then.
async fn asked(mirror: &Mirror, wanted: &str, within: Duration) -> Vec<String> {
    let until = tokio::time::Instant::now() + within;
    loop {
        let seen = mirror.seen();
        if seen.iter().any(|line| line.starts_with(wanted)) || tokio::time::Instant::now() >= until {
            return seen;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_hub_asks_for_releases_only_when_told_to_look() {
    // 1. `Config::at`'s hub: off. Nothing asked at start, at several of
    //    the rollout's ticks (the first is at once), nor when the
    //    workspace switches tracks.
    {
        let mirror = Mirror::start().await;
        mirror.name_to_hubs();
        let scratch = Scratch::new("release-check-default-off");
        let (hub, mut member) = hub(&scratch, |_| {}).await;
        assert_eq!(hub.config.release_check_ms, Some(0), "a hub as a library never looks");
        assert_eq!(hub.fleet.release_check_override(), Some(0));
        assert_eq!(hub.fleet.release_check_ms(pill_proto::fleet::DEFAULT_CHANNEL), 0);
        assert_eq!(hub.fleet.release_check_ms(pill_proto::fleet::REDPILL_CHANNEL), 0);
        tokio::time::sleep(Duration::from_millis(2_500)).await;
        member.cmd("workspace.set_release_channel", json!({ "release_channel": pill_proto::fleet::REDPILL_CHANNEL })).expect("the switch of tracks");
        member.cmd("workspace.set_release_channel", json!({ "release_channel": pill_proto::fleet::DEFAULT_CHANNEL })).expect("and back");
        tokio::time::sleep(Duration::from_millis(1_500)).await;
        assert_eq!(mirror.seen(), Vec::<String>::new(), "a hub started from Config::at asked the release mirror");
        hub.stop().await;
    }

    // 2. The same hub told to look: it asks at once, for its channel.
    {
        let mirror = Mirror::start().await;
        mirror.name_to_hubs();
        let scratch = Scratch::new("release-check-default-on");
        let (hub, _member) = hub(&scratch, |config| config.release_check_ms = Some(3_600_000)).await;
        assert_eq!(hub.fleet.release_check_override(), Some(3_600_000));
        assert_eq!(hub.fleet.release_check_ms(pill_proto::fleet::DEFAULT_CHANNEL), 3_600_000);
        assert_eq!(hub.fleet.release_check_ms(pill_proto::fleet::REDPILL_CHANNEL), 3_600_000);
        let seen = asked(&mirror, RELEASES, Duration::from_secs(30)).await;
        assert!(seen.iter().any(|line| line.starts_with(RELEASES)), "a hub told to look never asked: {seen:?}");
        hub.stop().await;
    }

    // 2b. The same hub left to the program's default (`None`): it follows
    //     each channel's default cadence (6 h on stable, 10 min on redpill),
    //     and the first look comes at once.
    {
        let mirror = Mirror::start().await;
        mirror.name_to_hubs();
        let scratch = Scratch::new("release-check-default-none");
        let (hub, _member) = hub(&scratch, |config| config.release_check_ms = None).await;
        assert_eq!(hub.fleet.release_check_override(), None);
        assert_eq!(hub.fleet.release_check_ms(pill_proto::fleet::DEFAULT_CHANNEL), pill_hub::fleet::STABLE_CHECK_MS);
        assert_eq!(hub.fleet.release_check_ms(pill_proto::fleet::REDPILL_CHANNEL), pill_hub::fleet::REDPILL_CHECK_MS);
        let seen = asked(&mirror, RELEASES, Duration::from_secs(30)).await;
        assert!(seen.iter().any(|line| line.starts_with(RELEASES)), "a hub left to the default never asked: {seen:?}");
        hub.stop().await;
    }

    // 3. The `pill-hub` program as the tests start it
    //    (`PILL_HUB_RELEASE_CHECK_MS=0`): nothing asked.
    let scratch = Scratch::new("release-check-program");
    {
        let mirror = Mirror::start().await;
        let env = mirror.env();
        let env: Vec<(&str, &str)> = env.iter().map(|(k, v)| (*k, v.as_str())).collect();
        let dir = scratch.dir.join("off");
        std::fs::create_dir_all(&dir).unwrap();
        let program = tokio::task::block_in_place(|| HubProcess::start(&dir, &env));
        tokio::time::sleep(Duration::from_millis(2_500)).await;
        assert_eq!(mirror.seen(), Vec::<String>::new(), "a test's pill-hub asked the release mirror");
        tokio::task::block_in_place(|| drop(program));
    }

    // 4. The `pill-hub` program left to its default (the variable blank,
    //    as unset): it looks at start.
    {
        let mirror = Mirror::start().await;
        let mut env = mirror.env();
        env.push(("PILL_HUB_RELEASE_CHECK_MS", String::new()));
        let env: Vec<(&str, &str)> = env.iter().map(|(k, v)| (*k, v.as_str())).collect();
        let dir = scratch.dir.join("default");
        std::fs::create_dir_all(&dir).unwrap();
        let program = tokio::task::block_in_place(|| HubProcess::start(&dir, &env));
        let seen = asked(&mirror, RELEASES, Duration::from_secs(30)).await;
        assert!(seen.iter().any(|line| line.starts_with(RELEASES)), "the pill-hub program never looked by default: {seen:?}");
        tokio::task::block_in_place(|| drop(program));
    }

    // 5. The `pill-hub` program told something that is not a number
    //    (`PILL_HUB_RELEASE_CHECK_MS=off`): it refuses to start, and asks
    //    nothing, rather than guessing a cadence.
    {
        let mirror = Mirror::start().await;
        let mut env = mirror.env();
        env.push(("PILL_HUB_RELEASE_CHECK_MS", "off".into()));
        let env: Vec<(&str, &str)> = env.iter().map(|(k, v)| (*k, v.as_str())).collect();
        let dir = scratch.dir.join("not-a-number");
        std::fs::create_dir_all(&dir).unwrap();
        let ran = tokio::task::block_in_place(|| HubProcess::run_briefly(&dir, &env, Duration::from_secs(30)));
        let (started, log) = ran.expect("the pill-hub program kept running with PILL_HUB_RELEASE_CHECK_MS=off");
        assert!(!started, "the pill-hub program exited cleanly with PILL_HUB_RELEASE_CHECK_MS=off: {log}");
        assert!(log.contains("PILL_HUB_RELEASE_CHECK_MS is not a number"), "the refusal does not say why: {log}");
        assert_eq!(mirror.seen(), Vec::<String>::new(), "a pill-hub refusing to start asked the release mirror");
    }
}
