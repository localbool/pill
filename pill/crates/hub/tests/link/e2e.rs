//! Screens straight to a real hub, end to end encrypted (`/e2e` on the
//! clients' address, `crate::e2e`):
//!
//! - every welcome says the hub's Ed25519 key, the one the relay proves, and
//!   `/pill.json` names the relay key only while the relay is on;
//! - a screen holding that key reaches the feed through the pill.link
//!   handshake straight on the hub's port, says hello and works;
//! - a screen expecting another key never gets a stream, so it never sends
//!   its token;
//! - a stream that proves nothing is closed after the hub's timeout, and
//!   streams still proving themselves are capped, the rest turned away
//!   before the upgrade, until those there have had their grace;
//! - a welcomed screen's socket is probed while quiet (TCP keepalive), so
//!   a screen gone without a word is found and its line ended, though the
//!   hub never pings it itself.
//!
//! Run with `cargo test -p pill-hub --test link e2e::`.

use crate::common;

use std::time::{Duration, Instant};

use common::*;
use pill_link_client::{connect_device_url, ClientError, DeviceOptions, HubKey, SecureStream};
use pill_proto::client::{ClientFrame, FeedFrame};
use pill_proto::WORKSPACE_KEY;
use pill_sync::codec::{decode, encode, Packing};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const QUICK: Duration = Duration::from_secs(15);
/// The hub's timeout for a stream that proves nothing, shortened.
const UNAUTH_MS: u64 = 1500;

async fn say(stream: &mut SecureStream, frame: Value) {
    let frame: ClientFrame = serde_json::from_value(frame).expect("a client's frame");
    stream.send(&encode(&frame, Packing::default())).await.expect("sent end to end");
}

/// The next frame from the hub, or None once the stream has ended.
async fn next(stream: &mut SecureStream) -> Option<FeedFrame> {
    match tokio::time::timeout(QUICK, stream.recv()).await.expect("a frame in time") {
        Ok(Some(bytes)) => Some(decode(&bytes, 64 << 20).expect("a feed frame")),
        Ok(None) | Err(_) => None,
    }
}

async fn next_of<T>(stream: &mut SecureStream, what: &str, mut wanted: impl FnMut(&FeedFrame) -> Option<T>) -> T {
    loop {
        let frame = next(stream).await.unwrap_or_else(|| panic!("the stream ended waiting for {what}"));
        if let Some(found) = wanted(&frame) {
            return found;
        }
    }
}

/// A device paired as the owner's, and its token.
fn a_device(client: &mut Client, name: &str) -> String {
    let token = format!("dt_{name}_{}", now_ms());
    client.created("device.pair", json!({ "name": name, "public_key": pill_hub::keys::digest(&token) }));
    token
}

/// A plain `GET` on the clients' address: its status line and body.
async fn plain_get(address: &str, path: &str) -> (String, String) {
    let mut stream = tokio::net::TcpStream::connect(address).await.expect("the clients' address");
    stream.write_all(format!("GET {path} HTTP/1.1\r\nhost: hub\r\nconnection: close\r\n\r\n").as_bytes()).await.unwrap();
    let mut all = Vec::new();
    stream.read_to_end(&mut all).await.unwrap();
    let text = String::from_utf8_lossy(&all).into_owned();
    let (head, body) = text.split_once("\r\n\r\n").expect("a head");
    (head.lines().next().unwrap_or_default().to_owned(), body.to_owned())
}

fn options() -> DeviceOptions {
    DeviceOptions { handshake_timeout: Duration::from_secs(5), ..DeviceOptions::default() }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_screen_reaches_the_hub_straight_end_to_end_only_with_its_key() {
    let scratch = Scratch::new("e2e-direct");
    let unauth = UNAUTH_MS.to_string();
    let hub = HubProcess::start(
        &scratch.dir,
        &[("PILL_HUB_CLIENTS", "127.0.0.1:0"), ("PILL_HUB_TAILSCALE_URL", "off"), ("PILL_HUB_LOCAL_NODE", "off"), ("PILL_HUB_RELAY_UNAUTH_MS", unauth.as_str()), ("PILL_HUB_RELAY_UNAUTH_LIMIT", "2")],
    );
    let mut client = hub.client();
    let address = client.get("status", json!({}))["clients_address"].as_str().unwrap().to_owned();
    let ws = client.get("row", json!({ "kind": "workspace", "id": WORKSPACE_KEY }))["row"].clone();
    let e2e = ws["connection"]["relay"]["hub_key"].as_str().expect("the hub's Ed25519 key").to_owned();
    let key = HubKey::parse(&e2e).unwrap();
    let token = a_device(&mut client, "Laptop");

    // The relay is off: `/pill.json` does not name its key.
    let (status, body) = plain_get(&address, "/pill.json").await;
    assert!(status.contains(" 200 "), "{status}");
    let said: Value = serde_json::from_str(&body).unwrap();
    assert!(said["hub_key"].as_str().is_some_and(|k| k.starts_with("hpk_")), "{said}");
    assert!(said.get("relay_hub_key").is_none(), "no relay key while the relay is off: {said}");

    // Straight to the hub with its key: the feed welcomes the screen, and
    // the welcome says the Ed25519 key it was reached by.
    let url = format!("ws://{address}/e2e");
    let mut screen = connect_device_url(&url, &key, options()).await.expect("an end-to-end stream straight to the hub");
    say(&mut screen, json!({ "t": "hello", "token": token })).await;
    let welcome = next_of(&mut screen, "a welcome", |f| match f {
        FeedFrame::Welcome(w) => Some(w.clone()),
        FeedFrame::Bye(bye) => panic!("refused: {}", bye.reason),
        _ => None,
    })
    .await;
    assert_eq!(welcome.hub_e2e_key.as_deref(), Some(e2e.as_str()), "the key a screen pins");
    assert_eq!(welcome.hub_key.as_deref(), said["hub_key"].as_str());
    say(&mut screen, json!({ "t": "get", "req": 7, "what": "read", "name": "places.list" })).await;
    next_of(&mut screen, "the read", |f| match f {
        FeedFrame::ReadGot(got) if got.req == 7 => Some(()),
        _ => None,
    })
    .await;
    drop(screen);

    // The welcomed screen gave its slot back before its welcome, so both
    // are free. Two streams that prove nothing hold both; a third is turned
    // away at once, before the upgrade.
    let silent: Vec<SecureStream> = vec![connect_device_url(&url, &key, options()).await.unwrap(), connect_device_url(&url, &key, options()).await.unwrap()];
    let started = Instant::now();
    let refused = connect_device_url(&url, &key, options()).await.err().expect("past the cap: turned away");
    assert!(refused.to_string().contains("503"), "{refused}");
    assert!(started.elapsed() < Duration::from_millis(UNAUTH_MS), "turned away at once, not after a timeout");
    // Each is closed for saying nothing, and there is room again.
    for mut stream in silent {
        let gone = tokio::time::timeout(Duration::from_millis(UNAUTH_MS * 3), stream.recv()).await.expect("closed in time");
        assert!(!matches!(gone, Ok(Some(_))), "nothing but its end: {gone:?}");
    }
    let mut again = connect_device_url(&url, &key, options()).await.expect("room again");
    say(&mut again, json!({ "t": "hello", "token": token })).await;
    next_of(&mut again, "a welcome", |f| matches!(f, FeedFrame::Welcome(_)).then_some(())).await;

    // A plain WebSocket that sends a hello in the clear to `/e2e` is no
    // handshake: the hub takes nothing from it.
    let (mut plain, _) = tokio_tungstenite::connect_async(url.as_str()).await.expect("the upgrade");
    use futures_util::{SinkExt, StreamExt};
    let hello = encode(&serde_json::from_value::<ClientFrame>(json!({ "t": "hello", "token": token })).unwrap(), Packing::default());
    plain.send(tokio_tungstenite::tungstenite::Message::Binary(hello.to_vec())).await.unwrap();
    let answer = tokio::time::timeout(QUICK, plain.next()).await.expect("closed in time");
    assert!(!matches!(answer, Some(Ok(tokio_tungstenite::tungstenite::Message::Binary(_)))), "no frame of the feed's: {answer:?}");

    // Expecting another hub's key: no stream, so nothing of the screen's is
    // ever sent. Refused for the key, not for want of a slot (the plain
    // stream above holds one at most). Last: the hub may hold this one's slot
    // a moment after the screen has given up on it.
    let other = pill_link_client::HubIdentity::generate().hub_key();
    let err = connect_device_url(&url, &other, options()).await.err().expect("another key never makes a stream");
    assert!(matches!(err, ClientError::Crypto(_)), "refused for its key, not for want of a slot or timeout: {err}");
}

/// With the hub's own 30 seconds, streams that say nothing and hold every slot
/// keep nobody out for longer than their grace: a screen then signs in, though
/// none of them left, and the one it took the slot of loses its socket.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn streams_that_say_nothing_keep_no_screen_out_past_their_grace() {
    let scratch = Scratch::new("e2e-silent");
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_CLIENTS", "127.0.0.1:0"), ("PILL_HUB_TAILSCALE_URL", "off"), ("PILL_HUB_LOCAL_NODE", "off")]);
    let mut client = hub.client();
    let address = client.get("status", json!({}))["clients_address"].as_str().unwrap().to_owned();
    let ws = client.get("row", json!({ "kind": "workspace", "id": WORKSPACE_KEY }))["row"].clone();
    let key = HubKey::parse(ws["connection"]["relay"]["hub_key"].as_str().unwrap()).unwrap();
    let token = a_device(&mut client, "Phone");
    let url = format!("ws://{address}/e2e");

    let mut silent = Vec::new();
    for _ in 0..pill_hub::relay::UNAUTH_TUNNEL_LIMIT {
        silent.push(connect_device_url(&url, &key, options()).await.expect("a slot each"));
    }
    tokio::time::sleep(pill_hub::knocks::GRACE + Duration::from_millis(200)).await;
    let mut screen = connect_device_url(&url, &key, options()).await.expect("the oldest gave way");
    say(&mut screen, json!({ "t": "hello", "token": token })).await;
    next_of(&mut screen, "a welcome", |f| matches!(f, FeedFrame::Welcome(_)).then_some(())).await;
    let gone = tokio::time::timeout(Duration::from_secs(5), silent[0].recv()).await.expect("its socket went, long before its 30 seconds");
    assert!(!matches!(gone, Ok(Some(_))), "nothing but its end: {gone:?}");
}

/// On a line where both said `binary_bytes`, a file goes up as its own bytes
/// after each piece's command and comes back the same way: no base64 either
/// way, a quarter less on the line. A line that did not say so still sends
/// and reads base64, and is never sent a binary message; a binary message on
/// it is refused, as a hub from before it refuses one.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_binary_line_moves_a_files_own_bytes_both_ways_and_an_old_line_base64() {
    use pill_proto::client::{binary_message, split_binary, BINARY_BYTES_FEATURE, FLAG_BINARY};
    let scratch = Scratch::new("e2e-binary");
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_CLIENTS", "127.0.0.1:0"), ("PILL_HUB_TAILSCALE_URL", "off"), ("PILL_HUB_LOCAL_NODE", "off")]);
    let mut client = hub.client();
    let address = client.get("status", json!({}))["clients_address"].as_str().unwrap().to_owned();
    let ws = client.get("row", json!({ "kind": "workspace", "id": WORKSPACE_KEY }))["row"].clone();
    let key = HubKey::parse(ws["connection"]["relay"]["hub_key"].as_str().unwrap()).unwrap();
    let token = a_device(&mut client, "Phone");
    let url = format!("ws://{address}/e2e");

    let mut screen = connect_device_url(&url, &key, options()).await.unwrap();
    say(&mut screen, json!({ "t": "hello", "token": token, "features": [BINARY_BYTES_FEATURE] })).await;
    let welcome = next_of(&mut screen, "a welcome", |f| match f {
        FeedFrame::Welcome(w) => Some(w.clone()),
        _ => None,
    })
    .await;
    assert!(welcome.features.iter().any(|f| f == BINARY_BYTES_FEATURE), "{:?}", welcome.features);

    // 3 MiB and a bit, in two pieces of its own bytes.
    let whole: Vec<u8> = b"%PDF-1.4\n".iter().copied().chain((0..(3u32 << 20) + 777).map(|n| (n % 251) as u8)).collect();
    let cut = 2 << 20;
    for (n, (offset, piece)) in [(0, &whole[..cut]), (cut, &whole[cut..])].into_iter().enumerate() {
        let done = offset + piece.len() == whole.len();
        let frame = json!({ "t": "cmd", "id": format!("bin-{n}"), "name": "attachment.upload", "args": { "upload_id": "ul_binary", "offset": offset, "done": done, "name": "report.pdf" } });
        let message = binary_message(&serde_json::to_vec(&frame).unwrap(), piece);
        screen.send(&message).await.unwrap();
    }
    let kept = next_of(&mut screen, "the last piece's answer", |f| match f {
        FeedFrame::Done(done) if done.id == "bin-1" => Some(serde_json::to_value(&done.output).unwrap()),
        FeedFrame::Refused(refused) => panic!("refused: {}", refused.reason),
        _ => None,
    })
    .await;
    assert_eq!((kept["size"].as_u64(), kept["mime"].as_str()), (Some(whole.len() as u64), Some("application/pdf")), "{kept}");
    let id = kept["id"].as_str().unwrap().to_owned();

    // Read back in pieces: each answer's JSON, then the bytes as they are.
    let mut back = Vec::new();
    let mut req = 100;
    while back.len() < whole.len() {
        req += 1;
        say(&mut screen, json!({ "t": "get", "req": req, "what": "read", "name": "attachment.file", "args": { "attachment": id, "offset": back.len(), "length": 1 << 20 } })).await;
        let message = loop {
            let message = tokio::time::timeout(QUICK, screen.recv()).await.unwrap().unwrap().unwrap();
            if message[1] == FLAG_BINARY {
                break message;
            }
            // Something else of the feed's (a row, a health frame); never this read in base64 or refused.
            match decode::<FeedFrame>(&message, 64 << 20).unwrap() {
                FeedFrame::ReadGot(got) if got.req == req => panic!("base64 on a binary line: {}", got.answer),
                FeedFrame::Failed(failed) if failed.req == req => panic!("refused: {}", failed.reason),
                _ => {}
            }
        };
        let parts = split_binary(&message).unwrap();
        let got: Value = serde_json::from_slice(parts.json).unwrap();
        assert_eq!(got["req"].as_u64(), Some(req), "{got}");
        assert!(got["answer"].get("bytes_b64").is_none(), "no base64: {got}");
        assert_eq!(got["answer"]["size"].as_u64(), Some(whole.len() as u64));
        back.extend_from_slice(parts.raw.unwrap());
    }
    assert!(back == whole, "the same bytes back");

    // Told again in base64 under the same id (a line dropped before its answer came; the engine resends what is
    // unanswered with its hello, in base64, before it knows the line takes bytes). Here past the feed's answer cache, as
    // after a hub restart: the record knows the command by its bytes, not how they came, and answers as the first time.
    let uploads = std::path::Path::new(&hub.data).join("uploads/.index");
    let indexed = || std::fs::read_dir(&uploads).map(|d| d.flatten().filter(|e| e.file_name().to_string_lossy().ends_with(".json")).count()).unwrap_or(0);
    let before = indexed();
    let last = json!({ "upload_id": "ul_binary", "offset": cut, "done": true, "name": "report.pdf", "data": pill_hub::pictures::base64_encode(&whole[cut..]) });
    let again = client.ask(json!({ "do": "command", "id": "bin-1", "name": "attachment.upload", "args": last }));
    assert_eq!(again["ok"], true, "the same command, not a reused id: {again}");
    assert_eq!(again["result"]["output"]["id"], kept["id"], "the same file: {again}");
    assert_eq!(indexed(), before, "nothing kept again");
    // A small file sent whole as its bytes, then told again in base64: the same.
    let small = b"%PDF-1.4\n small".to_vec();
    let frame = json!({ "t": "cmd", "id": "bin-whole", "name": "attachment.upload", "args": { "name": "small.pdf" } });
    screen.send(&binary_message(&serde_json::to_vec(&frame).unwrap(), &small)).await.unwrap();
    let first = next_of(&mut screen, "the whole file's answer", |f| match f {
        FeedFrame::Done(done) if done.id == "bin-whole" => Some(serde_json::to_value(&done.output).unwrap()),
        FeedFrame::Refused(refused) if refused.id == "bin-whole" => panic!("refused: {}", refused.reason),
        _ => None,
    })
    .await;
    let resent = client.ask(json!({ "do": "command", "id": "bin-whole", "name": "attachment.upload", "args": { "name": "small.pdf", "data": pill_hub::pictures::base64_encode(&small) } }));
    assert_eq!(resent["ok"], true, "{resent}");
    assert_eq!(resent["result"]["output"]["id"], first["id"], "{resent}");
    // Other bytes under the same id are still a reused id.
    let other = client.ask(json!({ "do": "command", "id": "bin-whole", "name": "attachment.upload", "args": { "name": "small.pdf", "data": pill_hub::pictures::base64_encode(b"%PDF-1.4\n other") } }));
    assert_ne!(other["ok"], true, "other bytes under the same id: {other}");

    // A line that did not say `binary_bytes`: base64 both ways, as ever, and never a binary message.
    let mut old = connect_device_url(&url, &key, options()).await.unwrap();
    say(&mut old, json!({ "t": "hello", "token": token })).await;
    next_of(&mut old, "a welcome", |f| matches!(f, FeedFrame::Welcome(w) if !w.features.iter().any(|f| f == BINARY_BYTES_FEATURE)).then_some(())).await;
    say(&mut old, json!({ "t": "get", "req": 7, "what": "read", "name": "attachment.file", "args": { "attachment": id, "offset": 0, "length": 64 } })).await;
    let b64 = next_of(&mut old, "the read", |f| match f {
        FeedFrame::ReadGot(got) if got.req == 7 => Some(got.answer["bytes_b64"].as_str().map(str::to_owned)),
        _ => None,
    })
    .await
    .expect("base64 on an old line");
    assert_eq!(pill_hub::pictures::base64_decode(&b64).unwrap(), whole[..64].to_vec());
    // A binary message on it is refused, and the line ends.
    let frame = json!({ "t": "cmd", "id": "old-bin", "name": "attachment.upload", "args": { "name": "x.bin" } });
    old.send(&binary_message(&serde_json::to_vec(&frame).unwrap(), b"xyz")).await.unwrap();
    let bye = next_of(&mut old, "the hub's bye", |f| match f {
        FeedFrame::Bye(bye) => Some(bye.reason.clone()),
        FeedFrame::Done(done) if done.id == "old-bin" => panic!("an old line took bytes after a command"),
        _ => None,
    })
    .await;
    assert!(bye.contains("flags"), "{bye}");
}

/// The hub's ends of the connections on `port` it took, as Linux lists
/// them (`/proc/net/tcp`, the address in hex): each one's timer and when
/// it fires, in hundredths of a second.
#[cfg(target_os = "linux")]
fn taken_on(port: u16) -> Vec<(String, u64)> {
    let table = std::fs::read_to_string("/proc/net/tcp").expect("/proc/net/tcp");
    let ours = format!("0100007F:{port:04X}");
    table
        .lines()
        .skip(1)
        .filter_map(|line| {
            let fields: Vec<&str> = line.split_whitespace().collect();
            // Established, on the clients' port.
            if fields.get(1) != Some(&ours.as_str()) || fields.get(3) != Some(&"01") {
                return None;
            }
            let (timer, when) = fields.get(5)?.split_once(':')?;
            Some((timer.to_owned(), u64::from_str_radix(when, 16).ok()?))
        })
        .collect()
}

/// A welcomed screen straight to the hub that then goes quiet is still
/// asked after: the hub's end of its socket has the keepalive timer
/// running, due within the hub's 30 seconds, not the kernel's two hours,
/// so a screen that vanished without a FIN is found and its stream, bridge
/// and line ended.
#[cfg(target_os = "linux")]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_quiet_screen_straight_to_the_hub_is_probed_so_one_gone_without_a_word_is_found() {
    let scratch = Scratch::new("e2e-keepalive");
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_CLIENTS", "127.0.0.1:0"), ("PILL_HUB_TAILSCALE_URL", "off"), ("PILL_HUB_LOCAL_NODE", "off")]);
    let mut client = hub.client();
    let address = client.get("status", json!({}))["clients_address"].as_str().unwrap().to_owned();
    let port: u16 = address.rsplit_once(':').unwrap().1.parse().unwrap();
    let ws = client.get("row", json!({ "kind": "workspace", "id": WORKSPACE_KEY }))["row"].clone();
    let key = HubKey::parse(ws["connection"]["relay"]["hub_key"].as_str().unwrap()).unwrap();
    let token = a_device(&mut client, "Phone");

    let mut screen = connect_device_url(&format!("ws://{address}/e2e"), &key, options()).await.expect("a stream straight to the hub");
    say(&mut screen, json!({ "t": "hello", "token": token })).await;
    next_of(&mut screen, "a welcome", |f| match f {
        FeedFrame::Welcome(_) => Some(()),
        FeedFrame::Bye(bye) => panic!("refused: {}", bye.reason),
        _ => None,
    })
    .await;

    // Quiet now: once what was sent is acknowledged, the hub's end waits
    // on its keepalive timer (2), never on nothing (0).
    let deadline = Instant::now() + QUICK;
    let taken = loop {
        let taken = taken_on(port);
        if !taken.is_empty() && taken.iter().all(|(timer, _)| timer == "02") {
            break taken;
        }
        assert!(Instant::now() < deadline, "the hub's end of a quiet screen's socket is never probed: {taken:?}");
        tokio::time::sleep(Duration::from_millis(100)).await;
    };
    for (_, when) in &taken {
        assert!(*when <= 30 * 100, "probed within the hub's 30 seconds, not the kernel's two hours: {when} hundredths");
    }
    drop(screen);
}
