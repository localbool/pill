//! A hub in this process, a device that pairs with it, and where `pill`
//! runs.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use pill_hub::clock::{Clock, SystemClock};
use pill_hub::config::Config;
use pill_hub::Hub;
use pill_proto::client::{ClientFrame, FeedFrame};
use pill_sync::codec::{decode, encode, Packing};
use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::Message;

pub const PILL: &str = env!("CARGO_BIN_EXE_pill");
pub const TAILNET: &str = "https://atlas.tail1a2b3.ts.net";

/// Puts the program `from` at `at`, to be run from there. This process never
/// has it open for writing: what another test starts just then would hold it
/// so a moment longer, and a file held so cannot be run (`ETXTBSY`).
#[track_caller]
pub fn put(from: impl AsRef<Path>, at: impl AsRef<Path>) {
    let (from, at) = (from.as_ref(), at.as_ref());
    assert!(Command::new("/bin/cp").args([from, at]).status().unwrap().success(), "{} is not built, or not copied", from.display());
}

/// As [`put`], a program whose text is `script`.
#[track_caller]
pub fn put_script(script: &str, at: impl AsRef<Path>) {
    assert!(Command::new("/bin/sh").args(["-c", r#"printf %s "$1" >"$0" && chmod 755 "$0""#]).arg(at.as_ref()).arg(script).status().unwrap().success());
}

/// A folder of the test's own, gone with it.
pub struct Scratch(pub PathBuf);

impl Scratch {
    pub fn new(name: &str) -> Scratch {
        // Short: a socket's path has to fit in 104 bytes.
        let dir = std::env::temp_dir().join(format!("pt-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("home")).expect("a scratch folder");
        Scratch(dir)
    }

    pub fn home(&self) -> PathBuf {
        self.0.join("home")
    }

    /// `program` as a person here would run it: a home of its own, and the
    /// stand-ins for this machine's systemd and Tailscale before its own.
    pub fn command(&self, program: impl AsRef<Path>, args: &[&str]) -> Command {
        let mut command = Command::new(program.as_ref());
        let stand_ins = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/tui/bin");
        command.env_clear().args(args).current_dir(&self.0).envs([("HOME", self.home().display().to_string()), ("PATH", format!("{stand_ins}:/usr/bin:/bin")), ("LANG", "C.UTF-8".into()), ("TZ", "UTC".into())]);
        command
    }

    pub fn pill(&self, args: &[&str]) -> Command {
        self.command(PILL, args)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        if !std::thread::panicking() {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
}

/// The machine's clock, moved by hand: a device seen three days ago.
#[derive(Default)]
pub struct Moved(AtomicI64);

impl Moved {
    pub fn by(&self, ms: i64) {
        self.0.store(ms, Ordering::Release);
    }
}

impl Clock for Moved {
    fn now(&self) -> i64 {
        SystemClock.now() + self.0.load(Ordering::Acquire)
    }
}

pub struct Rig {
    pub scratch: Scratch,
    pub data: PathBuf,
    pub clock: Arc<Moved>,
    pub hub: Hub,
    asker: Value,
}

impl Rig {
    pub async fn start(name: &str, set: impl FnOnce(&mut Config)) -> Rig {
        Rig::start_at(name, 0, set).await
    }

    /// A hub whose clock is `moved` from the machine's as it starts. Its ids
    /// only ever go up, so what is to be old is made first.
    pub async fn start_at(name: &str, moved: i64, set: impl FnOnce(&mut Config)) -> Rig {
        let scratch = Scratch::new(name);
        let data = scratch.0.join("hub");
        std::fs::create_dir_all(&data).unwrap();
        let clock = Arc::new(Moved::default());
        clock.by(moved);
        let mut config = Config::at(&data);
        config.clients = Some("127.0.0.1:0".into());
        config.local_node_name = "atlas".into();
        config.tailscale_url = Some("off".into());
        set(&mut config);
        let owner = pill_hub::record::init(&config.record_path(), "My hive", "Sam", clock.as_ref()).unwrap().to_string();
        std::fs::write(config.owner_path(), &owner).unwrap();
        let hub = Hub::start(config, clock.clone()).await.expect("the hub starts");
        let asker = json!({ "kind": "member", "member": owner, "key": std::fs::read_to_string(hub.config.local_key_path()).unwrap().trim() });
        Rig { scratch, data, clock, hub, asker }
    }

    /// `pill` on this hub.
    pub fn pill(&self, args: &[&str]) -> Command {
        let mut command = self.scratch.pill(args);
        command.env("PILL_HUB_DATA", &self.data);
        command
    }

    /// Asks the hub's socket.
    pub async fn ask(&self, mut request: Value) -> Value {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        request["as"] = self.asker.clone();
        let mut line = tokio::net::UnixStream::connect(&self.hub.config.socket).await.unwrap();
        line.write_all(format!("{request}\n").as_bytes()).await.unwrap();
        let mut answer = String::new();
        BufReader::new(line).read_line(&mut answer).await.unwrap();
        let answer: Value = serde_json::from_str(&answer).unwrap();
        assert_eq!(answer["ok"], true, "{request}: {answer}");
        answer["result"].clone()
    }

    pub async fn command(&self, name: &str, args: Value) -> Value {
        self.ask(json!({ "do": "command", "name": name, "args": args })).await["output"].clone()
    }

    pub async fn devices(&self) -> Vec<Value> {
        self.ask(json!({ "do": "rows", "kind": "device" })).await.as_array().unwrap().iter().map(|row| row["row"].clone()).filter(|row| row["revoked"] != true).collect()
    }

    pub async fn feed(&self) -> String {
        self.ask(json!({ "do": "status" })).await["clients_address"].as_str().unwrap().to_owned()
    }
}

/// A phone or a browser, as it opens a pairing link.
pub struct Device {
    line: tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>,
}

impl Device {
    async fn dial(feed: &str) -> Device {
        Device { line: tokio_tungstenite::connect_async(format!("ws://{feed}")).await.expect("the feed").0 }
    }

    async fn say(&mut self, frame: Value) {
        let frame: ClientFrame = serde_json::from_value(frame).unwrap();
        self.line.send(Message::Binary(encode(&frame, Packing::default()).to_vec())).await.unwrap();
    }

    /// The next frame that says how it went: the hub's word, or why not.
    async fn hears<T>(&mut self, mut wanted: impl FnMut(FeedFrame) -> Option<T>) -> Result<T, String> {
        loop {
            match tokio::time::timeout(Duration::from_secs(30), self.line.next()).await.expect("an answer in time") {
                Some(Ok(Message::Binary(bytes))) => match decode(&bytes, 64 << 20).expect("a frame") {
                    FeedFrame::Bye(bye) => return Err(bye.reason),
                    frame => {
                        if let Some(found) = wanted(frame) {
                            return Ok(found);
                        }
                    }
                },
                Some(Ok(Message::Close(_)) | Err(_)) | None => return Err("the line closed".into()),
                Some(Ok(_)) => {}
            }
        }
    }

    /// Opens `link`, whatever address it names, at this hub's feed: it then
    /// waits to be let in, or is told why it may not.
    pub async fn opens(feed: &str, link: &str, name: &str, os: &str, client: &str) -> Result<Device, String> {
        let (_, after) = link.split_once('#').expect("a pairing link");
        let part = |key: &str| after.split('&').find_map(|p| p.strip_prefix(key)).expect("its part").to_owned();
        let mut device = Device::dial(feed).await;
        // Through the relay a link names the hub's other key, which the
        // relay's own handshake checks.
        let key = Some(part("k=")).filter(|key| key.starts_with("hpk_"));
        device.say(json!({ "t": "pair", "token": part("t="), "hub_key": key, "name": name, "os": os, "client": client })).await;
        device.hears(|frame| matches!(frame, FeedFrame::PairWaiting(_)).then_some(())).await?;
        Ok(device)
    }

    /// A command as this device: what came of it.
    pub async fn done(&mut self, name: &str, args: Value) -> Value {
        self.say(json!({ "t": "cmd", "id": format!("{name}-{}", SystemClock.now()), "name": name, "args": args })).await;
        let answer = self
            .hears(|frame| match frame {
                FeedFrame::Done(done) => Some(serde_json::to_value(&done).unwrap()),
                FeedFrame::Refused(refused) => panic!("`{name}` was refused: {}", serde_json::to_string(&refused).unwrap()),
                _ => None,
            })
            .await
            .expect("its answer");
        answer["output"].clone()
    }

    /// Let in: the token it is given.
    pub async fn let_in(&mut self) -> Result<String, String> {
        self.hears(|frame| match frame {
            FeedFrame::Paired(paired) => Some(paired.token),
            _ => None,
        })
        .await
    }

    /// Signs in with the token it was given.
    pub async fn signed_in(feed: &str, token: &str) -> Result<Device, String> {
        let mut device = Device::dial(feed).await;
        device.say(json!({ "t": "hello", "token": token })).await;
        device.hears(|frame| matches!(frame, FeedFrame::Welcome(_)).then_some(())).await?;
        Ok(device)
    }
}

/// Runs a hub's test with room for the hub's unoptimised frames.
pub fn on_hub_stacks<F: std::future::Future<Output = ()>>(test: impl FnOnce() -> F + Send + 'static) {
    const STACK: usize = 16 * 1024 * 1024;
    let run = move || tokio::runtime::Builder::new_multi_thread().worker_threads(4).thread_stack_size(STACK).enable_all().build().unwrap().block_on(test());
    let test = std::thread::Builder::new().stack_size(STACK).spawn(run).unwrap();
    test.join().unwrap_or_else(|panic| std::panic::resume_unwind(panic));
}

/// Machines that are a hub's nodes, for as long as this is held.
pub struct Machines(pub Vec<tokio::task::JoinHandle<()>>);

impl Drop for Machines {
    fn drop(&mut self) {
        self.0.iter().for_each(tokio::task::JoinHandle::abort);
    }
}

impl Rig {
    /// What stands in for this machine's own node: the hub starts it, and
    /// [`Rig::machines`] speaks for it.
    pub fn local_node(config: &mut Config) {
        config.local_node = Some(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/tui/bin/pill-node").into());
    }

    /// This machine's node and another machine's, `studio`, connected. `by`
    /// is a paired device: letting a machine in is asked of one.
    pub async fn machines(&self, by: &mut Device) -> Machines {
        let here = own_node(&self.data).await;
        let token = by.done("node.join_token", json!({})).await["token"].as_str().unwrap().to_owned();
        let (away, _) = tokio_tungstenite::connect_async(format!("ws://{}", self.hub.node_address())).await.unwrap();
        let studio = pill_proto::IdGen::new().id::<pill_proto::NodeId>(self.clock.now()).to_string();
        Machines(vec![here, node(away, json!({ "node": studio, "key": "k".repeat(40), "join": token, "machine": "studio", "os": "macOS 26" })).await.expect("it is let in")])
    }

    /// A device let in without a terminal: its line, signed in.
    pub async fn device(&self, name: &str, os: &str, client: &str) -> Device {
        let feed = self.feed().await;
        let link = self.command("device.pair_link", json!({ "via": "local" })).await["url"].as_str().unwrap().to_owned();
        let mut device = Device::opens(&feed, &link, name, os, client).await.unwrap();
        let waiting = self.ask(json!({ "do": "read", "name": "device.pairing_requests", "args": {} })).await;
        self.command("device.approve_pairing", json!({ "request": waiting["waiting"][0]["id"] })).await;
        let token = device.let_in().await.unwrap();
        Device::signed_in(&feed, &token).await.unwrap()
    }
}

/// The node of the hub's own machine, whose data is `data`: connected as
/// the hub's own is, once the hub has made it one.
pub async fn own_node(data: &Path) -> tokio::task::JoinHandle<()> {
    let within = std::time::Instant::now() + Duration::from_secs(60);
    loop {
        let folder = std::fs::read_dir(data).into_iter().flatten().flatten().map(|entry| entry.path()).find(|path| path.join("key").exists() && path.join("id").exists());
        if let (Some(folder), Ok(line)) = (folder, tokio::net::UnixStream::connect(data.join("run/node.sock")).await) {
            let read = |name: &str| std::fs::read_to_string(folder.join(name)).unwrap().trim().to_owned();
            let (local, _) = tokio_tungstenite::client_async("ws://localhost/", line).await.expect("the hub's own socket");
            // Turned away until the hub has paired it, as it starts: it dials
            // again, as a node does.
            if let Ok(node) = node(local, json!({ "node": read("id"), "key": read("key"), "os": "Ubuntu 24.04" })).await {
                return node;
            }
        }
        assert!(std::time::Instant::now() < within, "the hub made no node of its own in {}", data.display());
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// Says hello as a node and stays connected. It says each turn it is given
/// has begun, and never ends one. Or why it was not let in.
async fn node<S>(mut line: tokio_tungstenite::WebSocketStream<S>, says: Value) -> Result<tokio::task::JoinHandle<()>, String>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    use pill_proto::wire::{HubFrame, NodeFrame, WIRE_VERSION};
    let mut hello = json!({ "wire": WIRE_VERSION, "engine": "stand-in", "version": "0" });
    hello.as_object_mut().unwrap().extend(says.as_object().unwrap().clone());
    let hello = NodeFrame::Hello(serde_json::from_value(hello).expect("a hello"));
    line.send(Message::Text(serde_json::to_string(&hello).unwrap())).await.unwrap();
    loop {
        match line.next().await {
            Some(Ok(Message::Text(text))) if matches!(serde_json::from_str(&text), Ok(HubFrame::Welcome(_))) => break,
            Some(Ok(Message::Close(why))) => return Err(format!("{why:?}")),
            Some(Ok(_)) => {}
            other => return Err(format!("{other:?}")),
        }
    }
    Ok(tokio::spawn(async move {
        while let Some(Ok(said)) = line.next().await {
            let Message::Text(text) = said else { continue };
            let (id, begun) = match serde_json::from_str(&text) {
                Ok(HubFrame::CreateThread(made)) => (made.id, None),
                Ok(HubFrame::StartTurn(turn)) => (turn.id, Some(turn.thread)),
                _ => continue,
            };
            let at = SystemClock.now();
            let mut say = vec![json!({ "frame": "applied", "id": id, "ok": true })];
            say.extend(begun.map(|thread| json!({ "frame": "entry", "thread": thread, "seq": 1, "at": at, "block": 0, "turn": { "mark": "started" } })));
            for frame in say {
                let frame: NodeFrame = serde_json::from_value(frame).expect("a node's frame");
                if line.send(Message::Text(serde_json::to_string(&frame).unwrap())).await.is_err() {
                    return;
                }
            }
        }
    }))
}
