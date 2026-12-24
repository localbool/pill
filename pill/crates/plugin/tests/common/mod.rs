//! What the plugin tests share: a stand-in record, a stand-in Sendblue,
//! and where the packages are.

#![allow(dead_code)]

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use pill_plugin::book::{Book, ChannelSpec, Fut, Source};
use pill_plugin::manifest::{Package, Permissions};
use pill_plugin::protocol::{Health, Membership, Received, Status, Target, Typing};
use serde_json::Value;

pub fn pill_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

pub fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").join(name)
}

/// The folder the built-in programs were built into.
pub fn programs() -> PathBuf {
    Path::new(env!("CARGO_BIN_EXE_pill-sendblue")).parent().unwrap().to_path_buf()
}

pub fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("pill-plugin-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// A record that holds a list of channels and keeps what it is told.
#[derive(Default)]
pub struct StandInBook {
    pub channels: Mutex<Vec<ChannelSpec>>,
    pub secrets: Mutex<Vec<(String, String)>>,
    pub received: Mutex<Vec<(String, Received)>>,
    pub health: Mutex<Vec<(String, Health)>>,
    /// Beside each health passed on: how long until the next ask.
    pub next_checks: Mutex<Vec<(String, Option<Duration>)>>,
    pub hook_base: Mutex<Option<String>>,
    pub typing: Mutex<Vec<(String, Typing)>>,
    pub status: Mutex<Vec<(String, Status)>>,
    pub membership: Mutex<Vec<(String, Membership)>>,
}

impl StandInBook {
    pub fn secret_is(&self, name: &str, value: &str) {
        self.secrets.lock().unwrap().push((name.into(), value.into()));
    }

    pub fn received(&self) -> Vec<(String, Received)> {
        self.received.lock().unwrap().clone()
    }

    pub fn health(&self) -> Vec<(String, Health)> {
        self.health.lock().unwrap().clone()
    }

    pub fn next_checks(&self) -> Vec<(String, Option<Duration>)> {
        self.next_checks.lock().unwrap().clone()
    }
}

impl Book for StandInBook {
    fn channels(&self) -> Fut<'_, Result<Vec<ChannelSpec>, String>> {
        let channels = self.channels.lock().unwrap().clone();
        Box::pin(async move { Ok(channels) })
    }

    fn secret(&self, name: &str) -> Option<String> {
        self.secrets.lock().unwrap().iter().rev().find(|(kept, _)| kept == name).map(|(_, value)| value.clone())
    }

    fn received(&self, channel: &str, received: Received) -> Fut<'_, Result<(), String>> {
        self.received.lock().unwrap().push((channel.to_owned(), received));
        Box::pin(async { Ok(()) })
    }

    fn health(&self, channel: &str, health: Health, next: Option<Duration>) -> Fut<'_, ()> {
        self.health.lock().unwrap().push((channel.to_owned(), health));
        self.next_checks.lock().unwrap().push((channel.to_owned(), next));
        Box::pin(async {})
    }

    fn webhook_url(&self, channel: &str) -> Option<String> {
        self.hook_base.lock().unwrap().as_ref().map(|base| format!("{base}/hooks/{channel}"))
    }

    fn typing(&self, channel: &str, typing: Typing) -> Fut<'_, ()> {
        self.typing.lock().unwrap().push((channel.to_owned(), typing));
        Box::pin(async {})
    }

    fn status(&self, channel: &str, status: Status) -> Fut<'_, ()> {
        self.status.lock().unwrap().push((channel.to_owned(), status));
        Box::pin(async {})
    }

    fn membership(&self, channel: &str, membership: Membership) -> Fut<'_, ()> {
        self.membership.lock().unwrap().push((channel.to_owned(), membership));
        Box::pin(async {})
    }
}

/// A channel of a package, with what it declares approved.
pub fn spec(id: &str, package: &Path, data: &Path) -> ChannelSpec {
    let manifest = Package::open(package).unwrap().manifest;
    ChannelSpec {
        id: id.into(),
        package: package.to_path_buf(),
        source: if manifest.built_in { Source::BuiltIn } else { Source::File },
        approved: manifest.permissions.clone(),
        settings: Value::Object(Default::default()),
        secrets: Vec::new(),
        own_address: None,
        data_dir: data.join(id),
    }
}

pub fn own(kind: pill_plugin::manifest::Address, address: &str) -> Option<Target> {
    Some(Target { kind, address: address.into() })
}

pub fn allow(mut permissions: Permissions, host: &str) -> Permissions {
    permissions.network.push(host.into());
    permissions
}

pub async fn until<T>(what: &str, mut look: impl FnMut() -> Option<T>) -> T {
    for _ in 0..200 {
        if let Some(found) = look() {
            return found;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("waited 10 s for {what}");
}

// --- a stand-in Sendblue ----------------------------------------------------

#[derive(Clone, Debug)]
pub struct Seen {
    pub method: String,
    pub path: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Seen {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(key, _)| key.eq_ignore_ascii_case(name)).map(|(_, value)| value.as_str())
    }

    pub fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or(Value::Null)
    }
}

pub struct StandInSendblue {
    pub addr: SocketAddr,
    pub seen: Arc<Mutex<Vec<Seen>>>,
}

pub const KEY_ID: &str = "stand-in-key-id";
pub const SECRET: &str = "stand-in-secret-key";

impl StandInSendblue {
    /// Answers as Sendblue does: any request without the key refused (401),
    /// the key tried on one row of its message list (the plugin's health
    /// check), a send queued, one to a number it cannot reach refused in its
    /// words, an empty message list.
    pub fn start() -> StandInSendblue {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let seen: Arc<Mutex<Vec<Seen>>> = Arc::default();
        let kept = seen.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(stream) = stream else { return };
                let kept = kept.clone();
                std::thread::spawn(move || serve(stream, &kept));
            }
        });
        StandInSendblue { addr, seen }
    }

    pub fn url(&self) -> String {
        format!("http://{}", self.addr)
    }

    /// How many times its message list was read (a backfill), but for the
    /// one-row health check (`limit=1`).
    pub fn listed(&self) -> usize {
        self.seen.lock().unwrap().iter().filter(|seen| seen.method == "GET" && seen.path.contains("/api/v2/messages") && seen.path != "/api/v2/messages?limit=1").count()
    }

    /// The files uploaded to it, each as it was posted (multipart).
    pub fn uploads(&self) -> Vec<Seen> {
        self.seen.lock().unwrap().iter().filter(|seen| seen.method == "POST" && seen.path == "/api/upload-file").cloned().collect()
    }

    pub fn sent(&self) -> Vec<Value> {
        self.seen.lock().unwrap().iter().filter(|seen| seen.path == "/api/send-message").map(Seen::json).collect()
    }
}

fn answer(seen: &Seen) -> (u16, String) {
    let keyed = seen.header("sb-api-key-id") == Some(KEY_ID) && seen.header("sb-api-secret-key") == Some(SECRET);
    match (seen.method.as_str(), seen.path.as_str()) {
        _ if !keyed => (401, r#"{"message":"Unauthorized"}"#.into()),
        ("POST", "/api/send-message") if seen.json()["number"] == "+15550000999" => (200, r#"{"status":"ERROR","error_message":"the number is not a valid one"}"#.into()),
        ("POST", "/api/send-message") => (200, format!(r#"{{"status":"QUEUED","message_handle":"out-{}"}}"#, seen.json()["number"].as_str().unwrap_or_default())),
        ("POST", "/api/send-typing-indicator" | "/api/mark-read") => (200, r#"{"status":"OK"}"#.into()),
        ("POST", "/api/send-reaction") => (200, r#"{"status":"OK"}"#.into()),
        ("POST", "/api/upload-file") => (200, r#"{"status":"OK","media_url":"https://cdn.sendblue.co/uploads/conformance"}"#.into()),
        ("GET", path) if path.contains("/api/v2/messages") => (200, r#"{"data":[]}"#.into()),
        _ => (404, r#"{"message":"no such path"}"#.into()),
    }
}

fn serve(stream: std::net::TcpStream, kept: &Mutex<Vec<Seen>>) {
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    if reader.read_line(&mut line).is_err() {
        return;
    }
    let mut words = line.split_whitespace();
    let (method, path) = (words.next().unwrap_or_default().to_owned(), words.next().unwrap_or_default().to_owned());
    let mut headers = Vec::new();
    let mut length = 0usize;
    loop {
        let mut header = String::new();
        if reader.read_line(&mut header).is_err() || header.trim().is_empty() {
            break;
        }
        let (name, value) = header.split_once(':').unwrap_or_default();
        if name.trim().eq_ignore_ascii_case("content-length") {
            length = value.trim().parse().unwrap_or(0);
        }
        headers.push((name.trim().to_owned(), value.trim().to_owned()));
    }
    let mut body = vec![0; length];
    if reader.read_exact(&mut body).is_err() {
        return;
    }
    let seen = Seen { method, path, headers, body };
    let (status, said) = answer(&seen);
    kept.lock().unwrap().push(seen);
    let reply = format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{said}", said.len());
    let stream = reader.get_mut();
    let _ = stream.write_all(reply.as_bytes());
    let _ = stream.flush();
}
