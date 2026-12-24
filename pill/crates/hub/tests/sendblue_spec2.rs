//! Plugin protocol spec 2 through the hub: a channel's plugin announces
//! files by reference; the hub has the plugin fetch the member's into a
//! staging file and stores them by content, never fetches a stranger's
//! (they are held until the owner reveals one), and never makes a request
//! to an address a plugin gives.
//!
//! The plugin is the stand-in spec-2 fixture (crates/plugin/tests/fixtures/
//! spec2): a webhook body `{"emit": [...]}` comes back as those
//! notifications, and each `fetch_media` is logged to its folder's
//! `fetched.jsonl`. It needs `node`, as the plugin crate's tests do.
//!
//! Run with `cargo test -p pill-hub --test sendblue_spec2`.

mod common;

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use common::*;
use pill_plugin::manifest::Package;
use pill_proto::PluginSource;
use serde_json::{json, Value};

const PROOF: &str = "the-proof";
const MEMBER: &str = "+15550000001";
const STRANGER: &str = "+15550009999";

fn fixture() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugin/tests/fixtures/spec2")
}

fn post(address: &str, path: &str, body: &Value) -> u16 {
    let body = body.to_string();
    let mut stream = std::net::TcpStream::connect(address).unwrap();
    let request = format!(
        "POST {path} HTTP/1.1\r\nHost: {address}\r\nContent-Type: application/json\r\nx-proof: {PROOF}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(request.as_bytes()).unwrap();
    let mut answer = String::new();
    let _ = stream.read_to_string(&mut answer);
    answer.split_whitespace().nth(1).and_then(|code| code.parse().ok()).unwrap_or(0)
}

fn received(client: &mut Client) -> Vec<Value> {
    client.events().into_iter().filter(|event| event["kind"] == "channel.received").collect()
}

/// Every `fetch_media` the line's plugin was asked for.
fn fetched(data: &Path) -> Vec<Value> {
    let Ok(dirs) = std::fs::read_dir(data.join("channels")) else { return Vec::new() };
    dirs.flatten()
        .filter_map(|dir| std::fs::read_to_string(dir.path().join("fetched.jsonl")).ok())
        .flat_map(|text| text.lines().filter_map(|line| serde_json::from_str(line).ok()).collect::<Vec<Value>>())
        .collect()
}

/// Every file stored by content under a folder.
fn stored(root: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let Ok(level) = std::fs::read_dir(root) else { return found };
    for two in level.flatten().filter(|entry| entry.file_name().len() == 2) {
        for sha in std::fs::read_dir(two.path()).into_iter().flatten().flatten() {
            for file in std::fs::read_dir(sha.path()).into_iter().flatten().flatten() {
                found.push(file.path());
            }
        }
    }
    found
}

fn message(from: &str, id: &str, parts: Value) -> Value {
    json!({ "method": "received", "params": { "from": { "kind": "phone", "address": from }, "at": now_ms(), "id": id, "parts": parts, "transport": "rich" } })
}

#[test]
fn the_members_files_are_fetched_by_the_plugin_and_strangers_never_are() {
    let scratch = Scratch::new("spec2-files");
    // A stand-in an address could point at: the hub must never dial it.
    let trap = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    trap.set_nonblocking(true).unwrap();
    let trap_url = format!("http://{}/media/a.png", trap.local_addr().unwrap());

    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_HOOKS", "127.0.0.1:0"), ("PILL_HUB_HOOKS_URL", "https://hub.example")]);
    let mut client = hub.client();
    client.get("secret", json!({ "name": "spec2/webhook", "value": PROOF }));
    let dir = fixture();
    let install = pill_hub::channels::install_of(&Package::open(&dir).unwrap(), PluginSource::File { path: dir.display().to_string() }).unwrap();
    client.done("plugin.install", serde_json::to_value(&install).unwrap());
    client.done(
        "channel.add",
        json!({
            "name": "Line",
            "plugin": "dev.test.spec2",
            "assistant": true,
            "member_address": { "kind": "phone", "address": MEMBER },
            "secrets": [{ "name": "webhook", "secret_ref": "spec2/webhook" }]
        }),
    );
    let address = wait("the webhook listener", SOON, || std::fs::read_to_string(hub.data.join("hooks.addr")).ok());
    let path = "/hooks/Line";
    let probe = json!({ "emit": [] });
    wait("the channel, running", SOON, || (post(&address, path, &probe) == 200).then_some(()));

    // A stranger's photo, a stranger's group, and a file named by an
    // address the hub could reach: none is fetched.
    let strangers = json!({ "emit": [
        message(STRANGER, "s-1", json!([{ "kind": "text", "text": "hi, who is this?" }, { "kind": "image", "media_ref": "bytes:10", "mime": "image/png" }])),
        { "method": "received", "params": {
            "from": { "kind": "phone", "address": MEMBER }, "at": now_ms(), "id": "g-1",
            "conversation": { "kind": "group", "key": "group:new-1", "name": "New group", "participants": [{ "kind": "phone", "address": MEMBER }, { "kind": "phone", "address": STRANGER }] },
            "parts": [{ "kind": "text", "text": "a group" }, { "kind": "image", "media_ref": "bytes:11", "mime": "image/png" }] } },
        message(STRANGER, "s-2", json!([{ "kind": "file", "url": trap_url, "mime": "image/png" }, { "kind": "text", "text": "and this" }]))
    ] });
    assert_eq!(post(&address, path, &strangers), 200);

    // The member's photo: fetched through the plugin and stored by content.
    let own = json!({ "emit": [message(MEMBER, "m-1", json!([{ "kind": "text", "text": "my screenshot" }, { "kind": "image", "media_ref": "png", "mime": "image/heic", "name": "../../IMG 1.png" }]))] });
    assert_eq!(post(&address, path, &own), 200);
    let files = wait("the member's file, stored", SOON, || Some(stored(&hub.data.join("uploads"))).filter(|files| !files.is_empty()));
    wait("the member's message, in the record", SOON, || received(&mut client).into_iter().next());
    let asked = fetched(&hub.data);
    assert_eq!(asked.iter().map(|one| one["media_ref"].as_str().unwrap_or_default()).collect::<Vec<_>>(), vec!["png"], "only the member's file was fetched: {asked:?}");
    let dest = PathBuf::from(asked[0]["dest"].as_str().unwrap());
    assert!(dest.starts_with(hub.data.join("channels")), "fetched into the plugin's own folder: {}", dest.display());
    assert!(!dest.exists(), "the staging file is gone");
    assert_eq!(files.len(), 1, "{files:?}");
    let file = &files[0];
    assert_eq!(file.file_name().unwrap(), "IMG 1.png", "a safe name, no way out of its folder");
    let sha = file.parent().unwrap().file_name().unwrap().to_str().unwrap().to_owned();
    assert_eq!(file.parent().unwrap().parent().unwrap().file_name().unwrap().to_str().unwrap(), &sha[..2]);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(file).unwrap().permissions().mode() & 0o777, 0o600);
    }

    // Give the strangers' messages every chance to be fetched: they are not.
    std::thread::sleep(Duration::from_secs(5));
    let asked = fetched(&hub.data);
    assert!(asked.iter().all(|one| one["media_ref"] == "png"), "a held sender's file was fetched: {asked:?}");
    assert!(trap.accept().is_err(), "the hub dialled an address a plugin gave");
    assert!(stored(&hub.data.join("quarantine")).is_empty(), "nothing revealed, nothing in quarantine");

    // A stranger's picture and an SVG said to be one. Unrevealed, the member
    // is shown neither; revealed, the picture alone, by its bytes.
    let pictures = json!({ "emit": [message(STRANGER, "s-3", json!([{ "kind": "text", "text": "look" }, { "kind": "image", "media_ref": "png", "mime": "image/png" }, { "kind": "image", "media_ref": "svg", "mime": "image/png" }]))] });
    assert_eq!(post(&address, path, &pictures), 200);
    let (request, parts) = wait("the stranger's pictures, held", SOON, || {
        let listed = client.get("read", json!({ "name": "assistant.requests.list", "args": {} }));
        listed["requests"].as_array()?.iter().find_map(|r| {
            let held = r["held"].as_array()?.iter().find(|m| m["id"] == "s-3")?;
            Some((r["id"].as_str()?.to_owned(), held["parts"].as_array()?.len()))
        })
    });
    assert_eq!(parts, 2, "two files held");
    let shown = |client: &mut Client, part: usize| client.try_get("read", json!({ "name": "assistant.request.attachment", "args": { "request": request, "message": "s-3", "part": part } }));
    for part in 0..2 {
        let refused = shown(&mut client, part).expect_err("an unrevealed file is never shown");
        assert!(refused.to_string().contains("no revealed picture"), "{refused}");
    }
    for part in 0..2 {
        client.done("assistant.request.reveal", json!({ "request": request, "message": "s-3", "part": part }));
    }
    wait("both revealed files, in quarantine", SOON, || (stored(&hub.data.join("quarantine")).len() == 2).then_some(()));
    let picture = wait("the revealed picture", SOON, || shown(&mut client, 0).ok());
    assert_eq!(picture["media_type"], "image/png", "{picture}");
    let bytes = pill_hub::pictures::base64_decode(picture["bytes_b64"].as_str().unwrap()).unwrap();
    assert!(bytes.starts_with(b"\x89PNG"), "the picture's own bytes");
    std::thread::sleep(Duration::from_millis(500));
    let svg = shown(&mut client, 1).expect_err("an SVG is never shown as a picture");
    assert!(svg.to_string().contains("no revealed picture"), "{svg}");
}

/// Everything with words the line's plugin was asked to send, as its
/// params: typing and the like are left out.
fn sent(data: &Path) -> Vec<Value> {
    let Ok(dirs) = std::fs::read_dir(data.join("channels")) else { return Vec::new() };
    dirs.flatten()
        .filter_map(|dir| std::fs::read_to_string(dir.path().join("sent.jsonl")).ok())
        .flat_map(|text| text.lines().filter_map(|line| serde_json::from_str(line).ok()).collect::<Vec<Value>>())
        .filter(|send: &Value| send["parts"].as_array().is_some_and(|parts| parts.iter().any(|part| part["text"].as_str().is_some_and(|text| !text.trim().is_empty()))))
        .collect()
}

/// What the record told the owner's assistant thread, waiting in its
/// queue: its told messages' texts.
fn told_assistant(client: &mut Client) -> String {
    let workspace = client.get("row", json!({ "kind": "workspace", "id": pill_proto::WORKSPACE_KEY }));
    let Some(thread) = workspace["row"]["assistant_thread"].as_str().map(str::to_owned) else { return String::new() };
    let row = client.get("row", json!({ "kind": "thread", "id": thread }));
    row["row"]["queued"]
        .as_array()
        .map(|queued| queued.iter().filter(|m| m["id"].as_str().is_some_and(|id| id.starts_with("told:"))).filter_map(|m| m["text"].as_str()).collect::<Vec<_>>().join("\n"))
        .unwrap_or_default()
}

/// New senders are never texted to the owner by the hub: his assistant
/// thread is told of the first at once, of one bundled behind it on the
/// hub's tick once the window ends, with nobody writing again; and nothing
/// goes out on the line.
#[test]
fn a_bundled_notice_reaches_the_assistant_on_the_hubs_tick_and_nothing_is_sent() {
    let scratch = Scratch::new("spec2-flush");
    let hub = HubProcess::start(
        &scratch.dir,
        &[("PILL_HUB_HOOKS", "127.0.0.1:0"), ("PILL_HUB_HOOKS_URL", "https://hub.example"), ("PILL_HUB_ASSISTANT_FLUSH_MS", "300")],
    );
    let mut client = hub.client();
    client.get("secret", json!({ "name": "spec2/webhook", "value": PROOF }));
    let dir = fixture();
    let install = pill_hub::channels::install_of(&Package::open(&dir).unwrap(), PluginSource::File { path: dir.display().to_string() }).unwrap();
    client.done("plugin.install", serde_json::to_value(&install).unwrap());
    client.done(
        "channel.add",
        json!({
            "name": "Line",
            "plugin": "dev.test.spec2",
            "assistant": true,
            "member_address": { "kind": "phone", "address": MEMBER },
            "secrets": [{ "name": "webhook", "secret_ref": "spec2/webhook" }]
        }),
    );
    // New senders within 3 s of a notice are bundled into the next one.
    client.done("assistant.policy.set_unknown", json!({ "policy": { "mode": "notify_owner_line", "bundle_ms": 3000 } }));
    let address = wait("the webhook listener", SOON, || std::fs::read_to_string(hub.data.join("hooks.addr")).ok());
    let path = "/hooks/Line";
    wait("the channel, running", SOON, || (post(&address, path, &json!({ "emit": [] })) == 200).then_some(()));

    // The first new sender: the assistant is told at once.
    let first = json!({ "emit": [message(STRANGER, "f-1", json!([{ "kind": "text", "text": "hello there" }]))] });
    assert_eq!(post(&address, path, &first), 200);
    let told = wait("the assistant, told of the first", SOON, || Some(told_assistant(&mut client)).filter(|told| told.contains("hello there")));
    assert!(told.contains(STRANGER), "{told}");

    // A second, inside the window, waits: it is not told on its own.
    let other = "+15550008888";
    let second = json!({ "emit": [message(other, "f-2", json!([{ "kind": "text", "text": "me too" }]))] });
    assert_eq!(post(&address, path, &second), 200);
    wait("the second sender, held", SOON, || {
        let rows = client.get("rows", json!({ "kind": "assistant_request" }));
        rows.as_array().and_then(|rows| (rows.len() == 2).then_some(()))
    });
    assert!(!told_assistant(&mut client).contains(other), "the second waits for the window to end");

    // Nobody writes again: once the window ends, the hub's tick tells it.
    let both = wait("the bundled notice, told on the tick", SOON, || Some(told_assistant(&mut client)).filter(|told| told.contains(other)));
    assert!(both.contains("me too"), "{both}");
    std::thread::sleep(Duration::from_secs(2));
    assert_eq!(told_assistant(&mut client).matches(other).count(), both.matches(other).count(), "a later tick tells nothing again");
    assert!(sent(&hub.data).is_empty(), "nothing went out on the line: {:?}", sent(&hub.data));
}
