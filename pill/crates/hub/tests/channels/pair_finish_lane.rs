//! A device's `channel.pair_finish`, held by the hub while it waits for the
//! member's claim (up to 20 s, asked again and again for the link's ten
//! minutes), never holds up the commands the same device sends after it on
//! its line to the hub (Save, Enable, Remove): they are answered at once.
//!
//! The plugin is the legacy webhook fixture
//! (`crates/plugin/tests/fixtures/webhook-channel`), copied,
//! declaring pairing; its `pair_finish` waits for a claim the test writes
//! as `claim.json` in its data folder, as a bot waits for `/start`. It
//! needs `node` on the machine, as the plugin crate's tests do.
//!
//! The member's Cancel (`channel.pair_cancel`) ends that wait: the held
//! finish answers not paired at once, the plugin is told to void its
//! link, and a claim after it is never kept. With a plugin that does not
//! know `pair_cancel`, its call for the cancelled wait stays parked; a
//! claim it is handed after the member pressed Connect again is the new
//! wait's, and pairs.
//!
//! Run with `cargo test -p pill-hub --test channels pair_finish_lane::`.

use crate::common;

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use common::*;
use futures_util::{SinkExt, StreamExt};
use pill_plugin::manifest::Package;
use pill_proto::client::{ClientFrame, FeedFrame};
use pill_proto::PluginSource;
use pill_sync::codec::{decode, encode, Packing};
use serde_json::{json, Value};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::Message;

const LINE: &str = "Pairing line";

/// The legacy webhook fixture, copied, offering pairing: a fresh link each start, a
/// finish that waits (10 s at a time) for `claim.json`, and a cancel,
/// written down in `calls.jsonl`, that answers a waiting finish not
/// paired at once and leaves a claim after it untaken, as a bot does.
fn package(dir: &Path) -> PathBuf {
    let from = Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugin/tests/fixtures/webhook-channel");
    let to = dir.join("pairing-channel");
    std::fs::create_dir_all(&to).unwrap();
    std::fs::copy(from.join("icon.svg"), to.join("icon.svg")).unwrap();
    let main = std::fs::read_to_string(from.join("main.mjs")).unwrap();
    let handlers = concat!(
        "let cancels = 0;\n",
        "const handlers = {\n",
        "  async pair_start() { return { show: { kind: \"link\", value: \"https://pair.example/start?nonce=n-1\", code: \"/start n-1\" } }; },\n",
        "  async pair_finish() { const file = `${config.data_dir}/claim.json`; const mine = cancels; for (let i = 0; i < 100; i++) { if (cancels !== mine) return { paired: false }; try { const claim = JSON.parse(readFileSync(file, \"utf8\")); unlinkSync(file); return claim; } catch {} await new Promise((done) => setTimeout(done, 100)); } return { paired: false }; },\n",
        "  async pair_cancel() { cancels += 1; appendFileSync(`${config.data_dir}/calls.jsonl`, JSON.stringify({ method: \"pair_cancel\" }) + \"\\n\"); return {}; },\n",
    );
    let patched = main.replacen("import { createWriteStream,", "import { appendFileSync, unlinkSync, createWriteStream,", 1).replacen("const handlers = {\n", handlers, 1);
    for patch in ["appendFileSync, unlinkSync, createWriteStream", "async pair_finish", "async pair_cancel"] {
        assert!(patched.contains(patch), "the fixture was patched: {patch}");
    }
    std::fs::write(to.join("main.mjs"), patched).unwrap();
    let mut manifest: Value = serde_json::from_str(&std::fs::read_to_string(from.join("pill-plugin.json")).unwrap()).unwrap();
    manifest["features"] = json!(["pairing"]);
    std::fs::write(to.join("pill-plugin.json"), manifest.to_string()).unwrap();
    to
}

type Line = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<TcpStream>>;

/// A device on the hub's feed: what it is sent, kept.
struct Device {
    line: Line,
    frames: Vec<FeedFrame>,
}

impl Device {
    async fn dial(address: &str, token: &str) -> Device {
        let (line, _) = tokio_tungstenite::connect_async(format!("ws://{address}")).await.expect("the feed's port");
        let mut device = Device { line, frames: Vec::new() };
        device.say(json!({ "t": "hello", "token": token })).await;
        device
    }

    async fn say(&mut self, frame: Value) {
        let frame: ClientFrame = serde_json::from_value(frame).expect("a client's frame");
        self.line.send(Message::Binary(encode(&frame, Packing::default()).to_vec())).await.expect("the frame is sent");
    }

    async fn command(&mut self, id: &str, name: &str, args: Value) {
        self.say(json!({ "t": "cmd", "id": id, "name": name, "args": args })).await;
    }

    /// The answer to the command `id`, once it has come.
    fn answer(&self, id: &str) -> Option<Result<Value, String>> {
        self.frames.iter().find_map(|frame| match frame {
            FeedFrame::Done(done) if done.id == id => Some(Ok(serde_json::to_value(&done.output).unwrap())),
            FeedFrame::Refused(refused) if refused.id == id => Some(Err(refused.reason.clone())),
            _ => None,
        })
    }

    /// Reads until `done` holds, for at most `within`. False if it never did.
    async fn until(&mut self, within: Duration, done: impl Fn(&Device) -> bool) -> bool {
        let end = Instant::now() + within;
        while !done(self) {
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return false;
            }
            match tokio::time::timeout(left, self.line.next()).await {
                Ok(Some(Ok(Message::Binary(bytes)))) => self.frames.push(decode(&bytes, 64 << 20).expect("a frame of the feed's")),
                Ok(Some(Ok(_))) => {}
                Ok(None | Some(Err(_))) => panic!("the feed closed the line"),
                Err(_) => return done(self),
            }
        }
        true
    }

    async fn answered(&mut self, id: &str, within: Duration) -> Result<Value, String> {
        assert!(self.until(within, |device| device.answer(id).is_some()).await, "`{id}` was not answered within {within:?}");
        self.answer(id).unwrap()
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_held_pairing_finish_never_holds_up_the_devices_other_commands() {
    let scratch = Scratch::new("pair-finish-lane");
    // The hub's own hold for a pending finish: 20 s, as it runs for members.
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_CLIENTS", "127.0.0.1:0"), ("PILL_HUB_HOOKS", "127.0.0.1:0"), ("PILL_HUB_HOOKS_URL", "https://hub.example"), ("PILL_HUB_PAIR_POLL_MS", "20000")]);
    let mut client = hub.client();
    client.get("secret", json!({ "name": "pairing/token", "value": "a-token" }));
    client.get("secret", json!({ "name": "pairing/webhook", "value": "a-webhook-secret" }));
    let dir = package(&scratch.dir);
    let install = pill_hub::channels::install_of(&Package::open(&dir).unwrap(), PluginSource::File { path: dir.display().to_string() }).unwrap();
    client.done("plugin.install", serde_json::to_value(&install).unwrap());
    client.done(
        "channel.add",
        json!({
            "name": LINE,
            "plugin": "dev.example.channel",
            "secrets": [{ "name": "token", "secret_ref": "pairing/token" }, { "name": "webhook", "secret_ref": "pairing/webhook" }]
        }),
    );
    // Running once the hub gives a link for it.
    wait("the channel, running", SOON, || client.cmd("channel.pair_start", json!({ "channel": LINE })).ok());

    let paired = hub.cli(&["device", "A laptop"]);
    assert_eq!(paired["ok"], true, "{paired}");
    let address = client.get("status", json!({}))["clients_address"].as_str().expect("where clients dial").to_owned();
    let mut device = Device::dial(&address, paired["token"].as_str().unwrap()).await;
    assert!(device.until(SOON, |device| device.frames.iter().any(|frame| matches!(frame, FeedFrame::Welcome(_)))).await, "welcomed");

    // The member's Connect: a link, then the wait for his claim, held.
    let start = device.answered_after("start-1", "channel.pair_start", json!({ "channel": LINE })).await;
    assert_eq!(start.as_ref().map(|output| output["kind"].clone()), Ok(json!("channel_pairing")), "{start:?}");
    device.command("finish-1", "channel.pair_finish", json!({ "channel": LINE })).await;
    // Let it reach the hub and be held there before the others go.
    assert!(!device.until(Duration::from_millis(500), |device| device.answer("finish-1").is_some()).await, "a pending finish is held");

    // Other commands meanwhile (Save, Enable, Remove), from the same
    // device: answered at once. (None of the channel's own: a change to
    // it starts its plugin again.)
    let asked = Instant::now();
    device.command("save-1", "project.create", json!({ "name": "Made while pairing waits" })).await;
    device.command("save-2", "harness.add", json!({ "name": "a-harness", "version": "1" })).await;
    let made = device.answered("save-1", Duration::from_secs(10)).await;
    assert!(made.is_ok(), "{made:?}");
    let added = device.answered("save-2", Duration::from_secs(10)).await;
    assert!(added.is_ok(), "{added:?}");
    assert!(asked.elapsed() < Duration::from_secs(5), "answered only after {:?}, behind the held finish", asked.elapsed());
    assert!(device.answer("finish-1").is_none(), "the finish is still held: {:?}", device.frames);

    // The member taps the link: the held finish answers paired, soon.
    claim(&hub.data, "@owner");
    let finished = device.answered("finish-1", Duration::from_secs(30)).await.expect("paired");
    assert_eq!((&finished["kind"], &finished["paired"], &finished["member_address"]["address"]), (&json!("channel_paired"), &json!(true), &json!("@owner")), "{finished}");
}

impl Device {
    async fn answered_after(&mut self, id: &str, name: &str, args: Value) -> Result<Value, String> {
        self.command(id, name, args).await;
        self.answered(id, Duration::from_secs(30)).await
    }
}

/// The channel's data folders: where the plugin reads `claim.json` and
/// writes `calls.jsonl`.
fn folders(data: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(data.join("channels")).unwrap().flatten().map(|folder| folder.path()).collect()
}

/// The member's claim, as the plugin reads it: written whole under
/// another name, then renamed, so the plugin's poll never reads half of
/// it (and the plugin takes a claim away only once it has parsed it).
fn claim(data: &Path, address: &str) {
    for folder in folders(data) {
        let part = folder.join("claim.json.tmp");
        std::fs::write(&part, json!({ "paired": true, "member_address": { "kind": "username", "address": address }, "label": "The owner" }).to_string()).unwrap();
        std::fs::rename(&part, folder.join("claim.json")).unwrap();
    }
}

fn cancels(data: &Path) -> usize {
    folders(data).iter().filter_map(|folder| std::fs::read_to_string(folder.join("calls.jsonl")).ok()).map(|calls| calls.lines().filter(|line| line.contains("\"pair_cancel\"")).count()).sum()
}

/// The legacy webhook fixture, copied, offering pairing with no `pair_cancel` (it
/// answers `-32601`), as a plugin written before it: a fresh link each
/// start, and each `pair_finish` parked (up to 60 s) in a queue, a claim
/// written as `claim.json` handed to the oldest one parked, as a bot that
/// keeps one link hands its claim to whichever call takes it first.
fn package_without_cancel(dir: &Path) -> PathBuf {
    let from = Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugin/tests/fixtures/webhook-channel");
    let to = dir.join("fifo-channel");
    std::fs::create_dir_all(&to).unwrap();
    std::fs::copy(from.join("icon.svg"), to.join("icon.svg")).unwrap();
    let main = std::fs::read_to_string(from.join("main.mjs")).unwrap();
    let handlers = concat!(
        "const parked = [];\n",
        "setInterval(() => { if (!config || parked.length === 0) return; const file = `${config.data_dir}/claim.json`; let claim; try { claim = JSON.parse(readFileSync(file, \"utf8\")); unlinkSync(file); } catch { return; } parked.shift()(claim); }, 100);\n",
        "const handlers = {\n",
        "  async pair_start() { return { show: { kind: \"link\", value: \"https://pair.example/start?nonce=n-1\", code: \"/start n-1\" } }; },\n",
        "  async pair_finish() { return await new Promise((done) => { parked.push(done); setTimeout(() => { const at = parked.indexOf(done); if (at >= 0) { parked.splice(at, 1); done({ paired: false }); } }, 60000); }); },\n",
    );
    let patched = main.replacen("import { createWriteStream,", "import { unlinkSync, createWriteStream,", 1).replacen("const handlers = {\n", handlers, 1);
    for patch in ["unlinkSync, createWriteStream", "parked.shift()", "async pair_finish"] {
        assert!(patched.contains(patch), "the fixture was patched: {patch}");
    }
    assert!(!patched.contains("pair_cancel"), "it knows no pair_cancel");
    std::fs::write(to.join("main.mjs"), patched).unwrap();
    let mut manifest: Value = serde_json::from_str(&std::fs::read_to_string(from.join("pill-plugin.json")).unwrap()).unwrap();
    manifest["features"] = json!(["pairing"]);
    std::fs::write(to.join("pill-plugin.json"), manifest.to_string()).unwrap();
    to
}

/// A hub with the pairing channel running and a device on its feed.
async fn pairing_hub(scratch: &Scratch) -> (HubProcess, Client, Device) {
    let dir = package(&scratch.dir);
    pairing_hub_with(scratch, &dir).await
}

/// [`pairing_hub`] with the plugin at `dir`.
async fn pairing_hub_with(scratch: &Scratch, dir: &Path) -> (HubProcess, Client, Device) {
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_CLIENTS", "127.0.0.1:0"), ("PILL_HUB_HOOKS", "127.0.0.1:0"), ("PILL_HUB_HOOKS_URL", "https://hub.example"), ("PILL_HUB_PAIR_POLL_MS", "20000")]);
    let mut client = hub.client();
    client.get("secret", json!({ "name": "pairing/token", "value": "a-token" }));
    client.get("secret", json!({ "name": "pairing/webhook", "value": "a-webhook-secret" }));
    let install = pill_hub::channels::install_of(&Package::open(dir).unwrap(), PluginSource::File { path: dir.display().to_string() }).unwrap();
    client.done("plugin.install", serde_json::to_value(&install).unwrap());
    client.done(
        "channel.add",
        json!({
            "name": LINE,
            "plugin": "dev.example.channel",
            "secrets": [{ "name": "token", "secret_ref": "pairing/token" }, { "name": "webhook", "secret_ref": "pairing/webhook" }]
        }),
    );
    wait("the channel, running", SOON, || client.cmd("channel.pair_start", json!({ "channel": LINE })).ok());
    // That start's wait, ended: the test begins from none.
    client.done("channel.pair_cancel", json!({ "channel": LINE }));
    let paired = hub.cli(&["device", "A laptop"]);
    assert_eq!(paired["ok"], true, "{paired}");
    let address = client.get("status", json!({}))["clients_address"].as_str().expect("where clients dial").to_owned();
    let mut device = Device::dial(&address, paired["token"].as_str().unwrap()).await;
    assert!(device.until(SOON, |device| device.frames.iter().any(|frame| matches!(frame, FeedFrame::Welcome(_)))).await, "welcomed");
    (hub, client, device)
}

fn member_address(client: &mut Client) -> Value {
    let rows = client.get("rows", json!({ "kind": "channel" }));
    let row = rows.as_array().unwrap().iter().map(|row| row["row"].clone()).find(|row| row["name"] == LINE).expect("the channel's row");
    row["member_address"].clone()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_cancelled_pairing_answers_the_held_finish_at_once_and_keeps_no_claim_after_it() {
    let scratch = Scratch::new("pair-cancel");
    let (hub, mut client, mut device) = pairing_hub(&scratch).await;
    let told_before = cancels(&hub.data);

    // Connect, then the held wait for the claim.
    let start = device.answered_after("start-1", "channel.pair_start", json!({ "channel": LINE })).await;
    assert_eq!(start.as_ref().map(|output| output["kind"].clone()), Ok(json!("channel_pairing")), "{start:?}");
    device.command("finish-1", "channel.pair_finish", json!({ "channel": LINE })).await;
    assert!(!device.until(Duration::from_millis(500), |device| device.answer("finish-1").is_some()).await, "a pending finish is held");

    // Cancel: not paired, and the held finish hears so at once, long
    // before its 20 s hold is up.
    let asked = Instant::now();
    let cancelled = device.answered_after("cancel-1", "channel.pair_cancel", json!({ "channel": LINE })).await.expect("cancelled");
    assert_eq!((&cancelled["kind"], &cancelled["paired"]), (&json!("channel_paired"), &json!(false)), "{cancelled}");
    let finished = device.answered("finish-1", Duration::from_secs(5)).await.expect("not paired, never an error");
    assert_eq!((&finished["kind"], &finished["paired"]), (&json!("channel_paired"), &json!(false)), "{finished}");
    assert!(asked.elapsed() < Duration::from_secs(5), "the held finish answered only after {:?}", asked.elapsed());
    assert_eq!(cancels(&hub.data), told_before + 1, "the plugin was told to void its link");

    // The link tapped after the cancel: nobody waits on it any more, and
    // nothing of it is kept.
    claim(&hub.data, "@late");
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert!(folders(&hub.data).iter().all(|folder| folder.join("claim.json").exists()), "nobody took the late claim");
    assert_eq!(member_address(&mut client), Value::Null, "a claim after the cancel is never kept");
    let asked = Instant::now();
    let after = device.answered_after("finish-2", "channel.pair_finish", json!({ "channel": LINE })).await.expect("not paired");
    assert_eq!(after["paired"], false, "{after}");
    assert!(asked.elapsed() < Duration::from_secs(2), "no wait left to hold it: {:?}", asked.elapsed());

    // Nothing to cancel: the same answer, never an error.
    let again = device.answered_after("cancel-2", "channel.pair_cancel", json!({ "channel": LINE })).await.expect("idempotent");
    assert_eq!((&again["kind"], &again["paired"]), (&json!("channel_paired"), &json!(false)), "{again}");
    assert_eq!(cancels(&hub.data), told_before + 2, "told again all the same: a link it may hold is voided");

    // A pairing started after pairs as ever (on a claim of its own).
    for folder in folders(&hub.data) {
        std::fs::remove_file(folder.join("claim.json")).unwrap();
    }
    let start = device.answered_after("start-2", "channel.pair_start", json!({ "channel": LINE })).await;
    assert!(start.is_ok(), "{start:?}");
    claim(&hub.data, "@owner");
    let finished = device.answered_after("finish-3", "channel.pair_finish", json!({ "channel": LINE })).await.expect("paired");
    assert_eq!((&finished["paired"], &finished["member_address"]["address"]), (&json!(true), &json!("@owner")), "{finished}");
    wait("the claim, kept in the record", SOON, || (member_address(&mut client)["address"] == "@owner").then_some(()));
    // Cancelled once paired: the pairing kept is the answer, not undone.
    let late = device.answered_after("cancel-3", "channel.pair_cancel", json!({ "channel": LINE })).await.expect("answered");
    assert_eq!((&late["paired"], &late["member_address"]["address"]), (&json!(true), &json!("@owner")), "{late}");
    assert_eq!(member_address(&mut client)["address"], "@owner");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_claim_handed_to_a_cancelled_waits_parked_call_pairs_the_newer_wait() {
    let scratch = Scratch::new("pair-cancel-fifo");
    let dir = package_without_cancel(&scratch.dir);
    // Setting up started a wait and cancelled it: its call is parked at
    // the plugin, the oldest in its queue, and stays so.
    let (hub, mut client, mut device) = pairing_hub_with(&scratch, &dir).await;

    // Connect, Cancel, Connect again: each Connect parks one more call.
    let start = device.answered_after("start-1", "channel.pair_start", json!({ "channel": LINE })).await;
    assert!(start.is_ok(), "{start:?}");
    let cancelled = device.answered_after("cancel-1", "channel.pair_cancel", json!({ "channel": LINE })).await.expect("a plugin without pair_cancel is no error");
    assert_eq!(cancelled["paired"], false, "{cancelled}");
    let start = device.answered_after("start-2", "channel.pair_start", json!({ "channel": LINE })).await;
    assert!(start.is_ok(), "{start:?}");

    // The member taps the link: the plugin hands the claim to a cancelled
    // wait's parked call. It is the new wait's all the same.
    claim(&hub.data, "@owner");
    wait("the claim, kept in the record", Duration::from_secs(15), || (member_address(&mut client)["address"] == "@owner").then_some(()));
    let finished = device.answered_after("finish-1", "channel.pair_finish", json!({ "channel": LINE })).await.expect("paired");
    assert_eq!((&finished["kind"], &finished["paired"], &finished["member_address"]["address"]), (&json!("channel_paired"), &json!(true), &json!("@owner")), "{finished}");
}
