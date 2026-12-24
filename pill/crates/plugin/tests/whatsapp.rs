//! The built-in WhatsApp plugin (Meta's Agent Platform API v1), run as the
//! host runs it and straight over its standard input and output, against a
//! stand-in WhatsApp that answers as the developer manual says: the long
//! poll (`GET /updates`, held, `204` when empty, `409` when another poller
//! took over), messages and statuses, uploads, the two-hop media download,
//! and every refusal a send can meet. Synthetic fixtures only.

mod common;

use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use common::{allow, pill_dir, scratch, spec, until};
use pill_plugin::book::{Book, ChannelSpec, Fut};
use pill_plugin::conformance;
use pill_plugin::host::{Host, Options};
use pill_plugin::manifest::{Address, Audience, Inbound, Package, PartKind};
use pill_plugin::protocol::{code, method, DeliveryState, Health, HealthState, InboundEvent, Part, Received, RpcError, Send, Status, Target};
use pill_plugin::rpc::{Note, Process, Spawn};
use serde_json::{json, Value};
use sha2::Digest;

const KEY: &str = "test-agent-key";
const PERSON: &str = "user:10001";
const CHANNEL: &str = "wa";

fn programs() -> PathBuf {
    Path::new(env!("CARGO_BIN_EXE_pill-whatsapp")).parent().unwrap().to_path_buf()
}

fn person() -> Target {
    Target { kind: Address::UserId, address: PERSON.into() }
}

// --- a stand-in WhatsApp ----------------------------------------------------------

#[derive(Clone, Debug)]
struct Seen {
    method: String,
    /// The path under the API's base, with its query.
    path: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
    at: Instant,
}

impl Seen {
    fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or(Value::Null)
    }

    fn route(&self) -> &str {
        self.path.split('?').next().unwrap_or_default()
    }

    fn query(&self) -> HashMap<String, String> {
        query(&self.path)
    }
}

fn query(path: &str) -> HashMap<String, String> {
    path.split_once('?').map(|(_, query)| query).unwrap_or_default().split('&').filter_map(|pair| pair.split_once('=')).map(|(key, value)| (key.to_owned(), value.to_owned())).collect()
}

#[derive(Clone, Debug)]
struct Upload {
    kind: String,
    filename: String,
    mime: String,
    bytes: Vec<u8>,
}

struct File {
    bytes: Vec<u8>,
    mime: String,
    /// What the metadata says its SHA-256 is, in hex.
    sha_hex: String,
    /// What the metadata says its size is.
    size: Option<u64>,
    /// Where the metadata says it is, when not on this stand-in.
    url: Option<String>,
}

/// An answer queued for the live poll: status, body, extra headers.
type Answer = (u16, Value, Vec<(String, String)>);

#[derive(Default)]
struct State {
    seen: Vec<Seen>,
    /// Answers to the live poll, in order; held polls wait for one.
    live: VecDeque<Answer>,
    /// Answers to the key's check (no offset, no hold), in order, before
    /// its 204.
    probe: VecDeque<Answer>,
    /// Texts (`flaky: ...`) already failed once.
    flaked: std::collections::HashSet<String>,
    /// The next this many live polls are answered 409.
    busy: usize,
    next: u32,
    uploads: Vec<Upload>,
    files: HashMap<String, File>,
    in_flight: HashMap<String, usize>,
    most_in_flight: usize,
}

#[derive(Clone)]
struct Meta {
    addr: SocketAddr,
    key: String,
    state: Arc<(Mutex<State>, Condvar)>,
}

fn error(code: i64, message: &str) -> Value {
    json!({ "error": { "message": message, "type": "OAuthException", "code": code, "fbtrace_id": "trace.test" } })
}

fn updates(messages: Value, statuses: Value, next: i64) -> Value {
    json!({ "entry": [{ "id": "agent:1", "changes": [{ "field": "messages", "value": { "messaging_product": "whatsapp",
        "contacts": [{ "wa_id": PERSON, "profile": { "name": "Test Person" } }], "messages": messages, "statuses": statuses } }] }], "next_offset": next })
}

fn text(id: &str, body: &str, seconds: i64) -> Value {
    json!({ "id": id, "from": PERSON, "timestamp": seconds.to_string(), "type": "text", "text": { "body": body } })
}

impl Meta {
    fn start() -> Meta {
        Meta::with_key(KEY)
    }

    fn with_key(key: &str) -> Meta {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let meta = Meta { addr: listener.local_addr().unwrap(), key: key.into(), state: Arc::default() };
        let serving = meta.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(stream) = stream else { return };
                let meta = serving.clone();
                std::thread::spawn(move || meta.serve(stream));
            }
        });
        meta
    }

    fn base(&self) -> String {
        format!("http://{}/agent/v1", self.addr)
    }

    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.0.lock().unwrap()
    }

    fn push(&self, status: u16, body: Value) {
        self.push_with(status, body, &[]);
    }

    /// An answer to the next key's check, in place of its 204.
    fn push_probe(&self, status: u16, body: Value, headers: &[(&str, &str)]) {
        let headers = headers.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect();
        self.state().probe.push_back((status, body, headers));
    }

    fn push_with(&self, status: u16, body: Value, headers: &[(&str, &str)]) {
        let headers = headers.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect();
        self.state().live.push_back((status, body, headers));
        self.state.1.notify_all();
    }

    fn seen(&self) -> Vec<Seen> {
        self.state().seen.clone()
    }

    /// The bodies posted to a route, in order.
    fn posted(&self, route: &str) -> Vec<Value> {
        self.seen().iter().filter(|seen| seen.method == "POST" && seen.route() == route).map(Seen::json).collect()
    }

    fn polls(&self) -> Vec<Seen> {
        self.seen().into_iter().filter(|seen| seen.method == "GET" && seen.route() == "/updates").collect()
    }

    /// The live polls: every one but the key's check at `configure`.
    fn live_polls(&self) -> Vec<Seen> {
        self.polls().into_iter().filter(|poll| poll.query().contains_key("offset")).collect()
    }

    fn add_file(&self, id: &str, bytes: Vec<u8>, mime: &str, sha_hex: Option<String>, size: Option<u64>) {
        let sha_hex = sha_hex.unwrap_or_else(|| pill_plugin::hex(&sha2::Sha256::digest(&bytes)));
        self.state().files.insert(id.into(), File { bytes, mime: mime.into(), sha_hex, size, url: None });
    }

    /// A file whose metadata names an address elsewhere.
    fn add_file_at(&self, id: &str, url: &str) {
        self.state().files.insert(id.into(), File { bytes: Vec::new(), mime: "image/jpeg".into(), sha_hex: String::new(), size: None, url: Some(url.into()) });
    }

    fn serve(&self, mut stream: TcpStream) {
        let Ok(reading) = stream.try_clone() else { return };
        let mut reader = BufReader::new(reading);
        let mut line = String::new();
        if reader.read_line(&mut line).is_err() {
            return;
        }
        let mut words = line.split_whitespace();
        let (method, target) = (words.next().unwrap_or_default().to_owned(), words.next().unwrap_or_default().to_owned());
        // Through the proxy a plain request names the whole address.
        let path = target.split_once("://").map_or(target.clone(), |(_, rest)| rest.find('/').map_or("/".to_owned(), |at| rest[at..].to_owned()));
        let path = path.strip_prefix("/agent/v1").unwrap_or(&path).to_owned();
        let mut headers = HashMap::new();
        loop {
            let mut header = String::new();
            if reader.read_line(&mut header).is_err() || header.trim().is_empty() {
                break;
            }
            if let Some((name, value)) = header.split_once(':') {
                headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_owned());
            }
        }
        let length = headers.get("content-length").and_then(|length| length.parse().ok()).unwrap_or(0usize);
        let mut body = vec![0; length];
        if reader.read_exact(&mut body).is_err() {
            return;
        }
        let seen = Seen { method: method.clone(), path: path.clone(), headers: headers.clone(), body: body.clone(), at: Instant::now() };
        self.state().seen.push(seen.clone());
        let route = seen.route().to_owned();
        let auth = headers.get("authorization").cloned().unwrap_or_default();
        if auth == "Bearer bad-param" {
            return reply(&mut stream, 400, &error(100, "Invalid parameter"));
        }
        if auth != format!("Bearer {}", self.key) {
            return reply(&mut stream, 401, &error(190, "Invalid OAuth access token"));
        }
        match (method.as_str(), route.as_str()) {
            ("GET", "/updates") => self.updates(&mut stream, &seen),
            ("POST", "/messages") => self.message(&mut stream, &seen.json()),
            ("POST", "/statuses") => reply(&mut stream, 200, &json!({ "success": true })),
            ("POST", "/media") => {
                let upload = multipart(&headers, &body);
                let id = {
                    let mut state = self.state();
                    state.uploads.push(upload);
                    format!("media-up{}", state.uploads.len())
                };
                reply(&mut stream, 200, &json!({ "id": id }));
            }
            ("GET", media) if media.starts_with("/media/") => {
                let id = &media["/media/".len()..];
                let found = self.state().files.get(id).map(|file| (file.mime.clone(), file.sha_hex.clone(), file.size, file.url.clone()));
                // As the manual says: an unknown, expired or deleted id is a 400 with code 100.
                let Some((mime, sha_hex, size, url)) = found else {
                    return reply(&mut stream, 400, &error(100, "Invalid parameter: unknown media id"));
                };
                let url = url.unwrap_or_else(|| format!("http://{}/files/{id}", self.addr));
                let mut said = json!({ "messaging_product": "whatsapp", "id": id, "url": url, "mime_type": mime, "sha256": sha_hex });
                if let Some(size) = size {
                    said["file_size"] = json!(size);
                }
                reply(&mut stream, 200, &said);
            }
            ("GET", "/files/hop") => {
                let _ = stream.write_all(format!("HTTP/1.1 302 Found\r\nlocation: http://{}/files/m-ok\r\ncontent-length: 0\r\nconnection: close\r\n\r\n", self.addr).as_bytes());
                let _ = stream.flush();
            }
            ("GET", file) if file.starts_with("/files/") => {
                let id = &file["/files/".len()..];
                let found = self.state().files.get(id).map(|file| (file.bytes.clone(), file.mime.clone()));
                match found {
                    Some((bytes, mime)) => {
                        let _ = stream.write_all(format!("HTTP/1.1 200 OK\r\ncontent-type: {mime}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", bytes.len()).as_bytes());
                        let _ = stream.write_all(&bytes);
                        let _ = stream.flush();
                    }
                    None => reply(&mut stream, 404, &json!({})),
                }
            }
            _ => reply(&mut stream, 404, &error(100, "no such path")),
        }
    }

    /// The long poll: an answer queued, else held up to its `timeout` (at
    /// most 3 s here) for one, else 204. A poll whose caller hung up takes
    /// nothing.
    fn updates(&self, stream: &mut TcpStream, seen: &Seen) {
        let query = seen.query();
        let timeout: u64 = query.get("timeout").and_then(|value| value.parse().ok()).unwrap_or(0);
        // As the manual says: with no offset and no hold, WhatsApp resolves
        // its head as the request arrives, and answers 204.
        if !query.contains_key("offset") && timeout == 0 {
            let scripted = self.state().probe.pop_front();
            if let Some((status, body, headers)) = scripted {
                let headers: Vec<(&str, &str)> = headers.iter().map(|(name, value)| (name.as_str(), value.as_str())).collect();
                return reply_with(stream, status, &body, &headers);
            }
            return no_content(stream);
        }
        {
            let mut state = self.state();
            if state.busy > 0 {
                state.busy -= 1;
                drop(state);
                return reply(stream, 409, &error(1_752_041, "Another poller replaced this one"));
            }
        }
        let deadline = Instant::now() + Duration::from_secs(timeout.min(3));
        let mut state = self.state();
        loop {
            if hung_up(stream) {
                return;
            }
            if let Some((status, body, headers)) = state.live.pop_front() {
                drop(state);
                let headers: Vec<(&str, &str)> = headers.iter().map(|(name, value)| (name.as_str(), value.as_str())).collect();
                return reply_with(stream, status, &body, &headers);
            }
            let now = Instant::now();
            if now >= deadline {
                drop(state);
                return no_content(stream);
            }
            state = self.state.1.wait_timeout(state, (deadline - now).min(Duration::from_millis(100))).unwrap().0;
        }
    }

    fn message(&self, stream: &mut TcpStream, body: &Value) {
        let to = body["to"].as_str().unwrap_or_default().to_owned();
        let kind = body["type"].as_str().unwrap_or_default().to_owned();
        // As the manual says: a file goes by the id `POST /media` gave, else 400.
        if kind != "text" && body[kind.as_str()].get("id").and_then(Value::as_str).is_none() {
            return reply(stream, 400, &error(131_009, "Parameter value is not valid: id is required"));
        }
        let words = body.pointer("/text/body").and_then(Value::as_str).unwrap_or_default().to_owned();
        if words.starts_with("flaky:") && self.state().flaked.insert(words.clone()) {
            return reply(stream, 503, &error(131_016, "Service unavailable"));
        }
        let failure = match words.split(' ').next().unwrap_or_default() {
            "fail:100" => Some((400, error(100, "text.body is over its length cap"))),
            "fail:403" => Some((403, error(131_005, "(#131005) Access denied"))),
            "fail:429" => Some((429, error(130_429, "Rate limit hit"))),
            "fail:503" => Some((503, error(131_016, "Service unavailable"))),
            "fail:400" => Some((400, error(131_009, "Parameter value is not valid"))),
            "fail:500" => Some((500, error(1, "An unknown error occurred"))),
            _ => None,
        };
        if let Some((status, said)) = failure {
            return reply(stream, status, &said);
        }
        let id = {
            let mut state = self.state();
            state.next += 1;
            let now = state.in_flight.entry(to.clone()).or_default();
            *now += 1;
            let now = *now;
            state.most_in_flight = state.most_in_flight.max(now);
            format!("wamid.out{}", state.next)
        };
        if words.starts_with("hold:") {
            std::thread::sleep(Duration::from_millis(300));
        }
        if words.starts_with("slow:") {
            std::thread::sleep(Duration::from_millis(1500));
        }
        *self.state().in_flight.entry(to.clone()).or_default() -= 1;
        reply(stream, 200, &json!({ "messaging_product": "whatsapp", "contacts": [{ "input": to, "wa_id": to }], "messages": [{ "id": id }] }));
    }
}

/// Whether the other end closed the connection.
fn hung_up(stream: &TcpStream) -> bool {
    if stream.set_nonblocking(true).is_err() {
        return false;
    }
    let closed = matches!(stream.peek(&mut [0u8; 1]), Ok(0));
    let _ = stream.set_nonblocking(false);
    closed
}

fn reply(stream: &mut TcpStream, status: u16, body: &Value) {
    reply_with(stream, status, body, &[]);
}

fn reply_with(stream: &mut TcpStream, status: u16, body: &Value, headers: &[(&str, &str)]) {
    let body = body.to_string();
    let extra: String = headers.iter().map(|(name, value)| format!("{name}: {value}\r\n")).collect();
    let _ = stream.write_all(format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\n{extra}connection: close\r\n\r\n{body}", body.len()).as_bytes());
    let _ = stream.flush();
}

fn no_content(stream: &mut TcpStream) {
    let _ = stream.write_all(b"HTTP/1.1 204 No Content\r\nconnection: close\r\n\r\n");
    let _ = stream.flush();
}

fn split<'a>(hay: &'a [u8], needle: &[u8]) -> Vec<&'a [u8]> {
    let mut out = Vec::new();
    let mut rest = hay;
    while let Some(at) = rest.windows(needle.len()).position(|window| window == needle) {
        out.push(&rest[..at]);
        rest = &rest[at + needle.len()..];
    }
    out.push(rest);
    out
}

/// A `multipart/form-data` upload: its `type` field and its file.
fn multipart(headers: &HashMap<String, String>, body: &[u8]) -> Upload {
    let boundary = headers.get("content-type").and_then(|kind| kind.split("boundary=").nth(1)).unwrap_or_default().to_owned();
    let mut upload = Upload { kind: String::new(), filename: String::new(), mime: String::new(), bytes: Vec::new() };
    for part in split(body, format!("--{boundary}").as_bytes()) {
        let part = part.strip_prefix(b"\r\n").unwrap_or(part);
        let Some(end) = part.windows(4).position(|window| window == b"\r\n\r\n") else { continue };
        let head = String::from_utf8_lossy(&part[..end]).into_owned();
        let content = &part[end + 4..];
        let content = content.strip_suffix(b"\r\n").unwrap_or(content);
        if head.contains("name=\"type\"") {
            upload.kind = String::from_utf8_lossy(content).into_owned();
        } else if head.contains("name=\"messaging_product\"") {
            assert_eq!(content, b"whatsapp");
        } else if head.contains("name=\"file\"") {
            upload.filename = head.split("filename=\"").nth(1).and_then(|rest| rest.split('"').next()).unwrap_or_default().to_owned();
            upload.mime = head.split("Content-Type: ").nth(1).map(|rest| rest.trim().to_owned()).unwrap_or_default();
            upload.bytes = content.to_vec();
        }
    }
    upload
}

// --- the plugin over its standard input and output ----------------------------------

/// The plugin's program run straight, as a host would, with no proxy in
/// between: every call and every notification seen.
struct Direct {
    process: Arc<Process>,
    notes: Arc<Mutex<Vec<Note>>>,
    dir: PathBuf,
}

fn settings(meta: &Meta, more: &Value) -> Value {
    let mut settings = json!({ "base_url": meta.base(), "poll_hold_s": 1, "retry_ms": 100, "rate_window_ms": 1000, "timeout_ms": 2000 });
    for (name, value) in more.as_object().into_iter().flatten() {
        settings[name] = value.clone();
    }
    settings
}

impl Direct {
    async fn start(dir: &Path, meta: &Meta, key: &str, more: Value) -> (Direct, Result<Value, RpcError>) {
        Direct::start_as(dir, meta, key, more, false).await
    }

    /// Configured only to check the key (`check_only`), as `channel.check` does.
    async fn checking(dir: &Path, meta: &Meta, key: &str) -> (Direct, Result<Value, RpcError>) {
        Direct::start_as(dir, meta, key, json!({}), true).await
    }

    async fn start_as(dir: &Path, meta: &Meta, key: &str, more: Value, check_only: bool) -> (Direct, Result<Value, RpcError>) {
        let program = programs().join("pill-whatsapp");
        let env = vec![("PATH".to_owned(), std::env::var("PATH").unwrap_or_default()), ("HOME".to_owned(), dir.display().to_string())];
        let (process, mut notified) = Process::start(Spawn { program: &program, args: &[], cwd: dir, env }).unwrap();
        let notes: Arc<Mutex<Vec<Note>>> = Arc::default();
        let kept = notes.clone();
        tokio::spawn(async move {
            while let Some(note) = notified.recv().await {
                kept.lock().unwrap().push(note);
            }
        });
        let mut params = json!({ "channel": CHANNEL, "settings": settings(meta, &more), "secrets": { "api_key": key }, "own_address": person(), "data_dir": dir.join("data").display().to_string(), "protocol": { "version": 2 } });
        if check_only {
            params["check_only"] = json!(true);
        }
        let configured = process.call(method::CONFIGURE, params, Duration::from_secs(30)).await;
        (Direct { process, notes, dir: dir.to_path_buf() }, configured)
    }

    async fn call(&self, name: &str, params: Value) -> Result<Value, RpcError> {
        self.process.call(name, params, Duration::from_secs(30)).await
    }

    async fn send(&self, send: Send) -> Result<Value, RpcError> {
        self.call(method::SEND, serde_json::to_value(send).unwrap()).await
    }

    fn notes(&self, name: &str) -> Vec<Value> {
        self.notes.lock().unwrap().iter().filter(|note| note.method == name).map(|note| note.params.clone()).collect()
    }

    fn received(&self) -> Vec<Received> {
        self.notes(method::RECEIVED).into_iter().map(|params| serde_json::from_value(params).unwrap()).collect()
    }

    fn healths(&self) -> Vec<Health> {
        self.notes(method::HEALTH_CHANGED).into_iter().map(|params| serde_json::from_value(params).unwrap()).collect()
    }

    async fn health(&self) -> Health {
        serde_json::from_value(self.call(method::HEALTH, json!({})).await.unwrap()).unwrap()
    }

    fn cursor(&self) -> Value {
        serde_json::from_slice(&std::fs::read(self.dir.join("data/cursor.json")).unwrap_or_default()).unwrap_or(Value::Null)
    }

    async fn stop(&self) {
        assert!(self.process.stop(Duration::from_secs(5)).await, "it stops when asked");
    }
}

async fn direct(name: &str, meta: &Meta) -> Direct {
    let dir = scratch(&format!("whatsapp-{name}"));
    let (plugin, configured) = Direct::start(&dir, meta, KEY, json!({})).await;
    configured.unwrap();
    plugin
}

fn send_text(words: &str) -> Send {
    Send::to(person(), vec![Part::text(words)])
}

// --- the plugin as the host runs it ---------------------------------------------------

#[derive(Default)]
struct Kept {
    key: String,
    received: Mutex<Vec<Received>>,
    status: Mutex<Vec<Status>>,
    health: Mutex<Vec<Health>>,
}

impl Book for Kept {
    fn channels(&self) -> Fut<'_, Result<Vec<ChannelSpec>, String>> {
        Box::pin(async { Ok(Vec::new()) })
    }

    fn secret(&self, name: &str) -> Option<String> {
        (name == "key").then(|| self.key.clone())
    }

    fn received(&self, _channel: &str, received: Received) -> Fut<'_, Result<(), String>> {
        self.received.lock().unwrap().push(received);
        Box::pin(async { Ok(()) })
    }

    fn health(&self, _channel: &str, health: Health, _next: Option<Duration>) -> Fut<'_, ()> {
        self.health.lock().unwrap().push(health);
        Box::pin(async {})
    }

    fn status(&self, _channel: &str, status: Status) -> Fut<'_, ()> {
        self.status.lock().unwrap().push(status);
        Box::pin(async {})
    }
}

struct Hosted {
    host: Arc<Host>,
    kept: Arc<Kept>,
    health: Health,
    data: PathBuf,
}

async fn hosted(name: &str, meta: &Meta, key: &str) -> Hosted {
    let dir = scratch(&format!("whatsapp-hosted-{name}"));
    let mut channel = spec(CHANNEL, &pill_dir().join("plugins/whatsapp"), &dir);
    channel.approved = allow(channel.approved, "127.0.0.1");
    channel.settings = settings(meta, &json!({}));
    channel.secrets = vec![("api_key".into(), "key".into())];
    channel.own_address = Some(person());
    let data = channel.data_dir.clone();
    let kept = Arc::new(Kept { key: key.into(), ..Kept::default() });
    let options = Options { built_in_programs: vec![programs()], call_wait: Duration::from_secs(10), check_every: None, restart: false, ..Options::default() };
    let host = Host::new(kept.clone(), options);
    let health = host.start(channel).await.unwrap();
    Hosted { host, kept, health, data }
}


/// Now, in WhatsApp's seconds: fixtures are newer than a fresh channel's floor.
fn now_s() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64
}

// --- the package ---------------------------------------------------------------------

#[test]
fn the_package_is_sound_built_in_and_takes_no_webhooks() {
    let dir = pill_dir().join("plugins/whatsapp");
    let package = Package::open(&dir).unwrap();
    assert_eq!(package.manifest.check(Some(&dir)), Vec::<String>::new());
    let manifest = package.manifest;
    assert!(manifest.built_in && manifest.id == "dev.pill.whatsapp" && manifest.run.command == "pill-whatsapp");
    assert_eq!(manifest.capabilities.inbound, Some(Inbound::Poll), "it polls; nothing posts to it");
    assert!(manifest.webhook_secret().is_none() && !manifest.permissions.public_webhook);
    assert_eq!(manifest.capabilities.audience, Audience::SelfOnly);
    assert!(manifest.capabilities.backfill);
    assert!(!manifest.capabilities.send.contains(&PartKind::Reaction), "the Agent API sends no reactions");
    assert!(!manifest.capabilities.send.contains(&PartKind::VoiceNote), "audio goes as a plain attachment");
    assert!(manifest.capabilities.receive.contains(&PartKind::VoiceNote));
    assert_eq!(manifest.capabilities.limits.media_bytes, Some(16_000_000), "Meta's decimal megabytes");
    assert!(manifest.capabilities.limits.takes_mime("application/zip"), "any file goes, as a document");
    assert!(manifest.address_ok(Address::UserId, PERSON).is_ok() && manifest.address_ok(Address::UserId, "+15550000001").is_err());
    assert_eq!(manifest.permissions.network, vec!["api.whatsapp.com".to_owned(), "lookaside.fbsbx.com".to_owned()]);
}

// --- configure and the long poll -------------------------------------------------------

#[tokio::test]
async fn configure_tries_the_key_and_a_fresh_channel_keeps_a_floor_and_polls_from_zero() {
    let meta = Meta::start();
    let run = hosted("fresh", &meta, KEY).await;
    assert_eq!(run.health.state, HealthState::Ok, "{:?}", run.health);
    let probe = &meta.polls()[0];
    assert_eq!(probe.query(), HashMap::from([("limit".to_owned(), "1".to_owned()), ("timeout".to_owned(), "0".to_owned())]), "the key's check alone");
    assert_eq!(probe.headers.get("authorization").map(String::as_str), Some(&*format!("Bearer {KEY}")));
    let cursor: Value = serde_json::from_slice(&std::fs::read(run.data.join("cursor.json")).unwrap()).unwrap();
    let floor = cursor["floor_ms"].as_i64().expect("a fresh channel keeps its floor");
    assert!((now_s() * 1000 - floor - 5_000).abs() < 10_000, "made now, less 5 s: {floor}");
    assert!(cursor.get("next_offset").is_none());
    let next = until("a long poll", || meta.live_polls().into_iter().next()).await;
    assert_eq!(next.query().get("offset").map(String::as_str), Some("0"), "from 0, never with no offset");
    assert_eq!(next.query().get("limit").map(String::as_str), Some("50"));
    assert_eq!(next.query().get("timeout").map(String::as_str), Some("1"), "the hold as configured");
    run.host.stop(CHANNEL).await;
}

#[tokio::test]
async fn a_fresh_channel_skips_what_came_before_it_and_takes_the_offset_whatsapp_gives() {
    let meta = Meta::start();
    let plugin = direct("floor", &meta).await;
    until("three polls from 0", || (meta.live_polls().len() >= 3).then_some(())).await;
    assert!(meta.live_polls().iter().all(|poll| poll.query().get("offset").map(String::as_str) == Some("0")), "a 204 keeps offset 0");
    let old = text("wamid.old", "from before the channel", 1_000);
    let old_receipt = json!({ "id": "wamid.out0", "status": "read", "recipient_id": PERSON, "timestamp": "1000" });
    meta.push(200, updates(json!([old, text("wamid.new", "hello", now_s())]), json!([old_receipt]), 9));
    let got = until("the new message", || plugin.received().first().cloned()).await;
    assert_eq!(got.id.as_deref(), Some("wamid.new"));
    let after = until("a poll from the given offset", || meta.live_polls().into_iter().find(|poll| poll.query().get("offset").map(String::as_str) == Some("9"))).await;
    assert_eq!(after.query().get("limit").map(String::as_str), Some("50"));
    assert_eq!(plugin.received().len(), 1, "what came before the floor is skipped");
    assert!(plugin.notes(method::STATUS).is_empty(), "and its receipts too");
    assert_eq!(plugin.cursor()["next_offset"], 9);
    // Skipped, never seen: a backfill does not have it either.
    let answer = plugin.call(method::BACKFILL, json!({ "since": 0 })).await.unwrap();
    assert_eq!(answer["received"].as_array().unwrap().len(), 1);
    plugin.stop().await;
}

#[tokio::test]
async fn a_refused_key_needs_setup_in_words_the_member_can_act_on() {
    for (name, key, sent) in [("revoked", "not-the-key", code::AUTH_FAILED), ("bad-param", "bad-param", code::REFUSED)] {
        let meta = Meta::start();
        let run = hosted(name, &meta, key).await;
        assert_eq!(run.health.state, HealthState::NeedsSetup, "{name}: {:?}", run.health);
        let reason = run.health.reason.as_deref().unwrap_or_default();
        assert!(reason.contains("Invalid or revoked WhatsApp Agent API key") && !reason.chars().any(|c| c.is_ascii_digit()), "plain words, no provider code: {:?}", run.health);
        assert!(run.health.detail.as_deref().is_some_and(|detail| detail.starts_with("WhatsApp answered ")), "Meta's answer is in detail: {:?}", run.health);
        assert_eq!((run.health.error_kind.as_deref(), run.health.invalid.clone()), (Some("auth_failed"), vec!["api_key".to_owned()]), "{name}: {:?}", run.health);
        // On a post, a 400 with code 100 is a field, not the key.
        let send = run.host.send(CHANNEL, send_text("hello")).await.unwrap_err();
        assert_eq!(send.code, sent, "{name}: {send:?}");
        run.host.stop(CHANNEL).await;
    }
}

#[tokio::test]
async fn every_kind_of_message_and_receipt_comes_in_through_the_host_once() {
    let meta = Meta::start();
    let run = hosted("inbound", &meta, KEY).await;
    let sha = pill_plugin::base64_encode(&[9u8; 32]);
    let t = now_s();
    let at = |n: i64| (t + n).to_string();
    let messages = json!([
        { "id": "wamid.t1", "from": PERSON, "timestamp": at(0), "type": "text", "text": { "body": "hello" }, "context": { "id": "wamid.out1", "from": "agent:1" } },
        { "id": "wamid.t2", "from": PERSON, "timestamp": at(1), "type": "image", "image": { "id": "m1", "mime_type": "image/jpeg", "sha256": sha, "caption": "look" } },
        { "id": "wamid.t3", "from": PERSON, "timestamp": at(2), "type": "audio", "audio": { "id": "m2", "mime_type": "audio/ogg", "voice": true } },
        { "id": "wamid.t4", "from": PERSON, "timestamp": at(3), "type": "audio", "audio": { "id": "m3", "mime_type": "audio/mpeg", "voice": false } },
        { "id": "wamid.t5", "from": PERSON, "timestamp": at(4), "type": "video", "video": { "id": "m4", "mime_type": "video/mp4", "caption": "watch" } },
        { "id": "wamid.t6", "from": PERSON, "timestamp": at(5), "type": "document", "document": { "id": "m5", "mime_type": "application/pdf", "filename": "report.pdf", "caption": "read" } },
        { "id": "wamid.t7", "from": PERSON, "timestamp": at(6), "type": "sticker", "sticker": { "id": "m6" } },
        { "id": "wamid.t8", "from": PERSON, "timestamp": at(7), "type": "reaction", "reaction": { "message_id": "wamid.out1", "emoji": "👍" } },
        { "id": "wamid.t9", "from": PERSON, "timestamp": at(8), "type": "reaction", "reaction": { "message_id": "wamid.out1", "emoji": "" } },
        { "id": "wamid.t10", "from": PERSON, "timestamp": at(9), "type": "unsupported" }
    ]);
    let statuses = json!([
        { "id": "wamid.out1", "status": "delivered", "recipient_id": PERSON, "timestamp": at(10) },
        { "id": "wamid.out1", "status": "read", "recipient_id": PERSON, "timestamp": at(11) }
    ]);
    meta.push(200, updates(messages, statuses, 11));
    let got = until("ten messages", || {
        let got = run.kept.received.lock().unwrap().clone();
        (got.len() >= 10).then_some(got)
    })
    .await;
    let kinds = |n: usize| got[n].parts.iter().map(|part| part.kind).collect::<Vec<_>>();
    assert_eq!(got[0].id.as_deref(), Some("wamid.t1"));
    assert_eq!((got[0].at, got[0].reply_to.as_deref(), got[0].from_name.as_deref()), (t * 1000, Some("wamid.out1"), Some("Test Person")));
    assert_eq!(got[0].from, person());
    assert_eq!(got[0].parts, vec![Part::text("hello")]);
    assert_eq!(kinds(1), vec![PartKind::Image, PartKind::Text]);
    assert_eq!(got[1].parts[0].media_ref.as_deref(), Some(&*format!("m1|{sha}")), "a file by reference, with its digest");
    assert_eq!(got[1].parts[1].text.as_deref(), Some("look"));
    assert_eq!(kinds(2), vec![PartKind::VoiceNote]);
    assert_eq!(kinds(3), vec![PartKind::File], "audio that is not a voice note is a file");
    assert_eq!(kinds(4), vec![PartKind::File, PartKind::Text]);
    assert_eq!((kinds(5), got[5].parts[0].name.as_deref()), (vec![PartKind::File, PartKind::Text], Some("report.pdf")));
    assert_eq!((kinds(6), got[6].parts[0].mime.as_deref()), (vec![PartKind::Image], Some("image/webp")));
    for (n, emoji) in [(7, "👍"), (8, "")] {
        assert_eq!(got[n].event, InboundEvent::Reaction);
        assert_eq!((got[n].parts[0].to.as_deref(), got[n].parts[0].emoji.as_deref()), (Some("wamid.out1"), Some(emoji)), "an empty emoji takes the reaction away");
    }
    assert!(got[9].parts[0].text.as_deref().unwrap_or_default().contains("unsupported"));
    let statuses = until("two receipts", || {
        let statuses = run.kept.status.lock().unwrap().clone();
        (statuses.len() >= 2).then_some(statuses)
    })
    .await;
    assert_eq!(statuses.iter().map(|status| (status.id.as_str(), status.state)).collect::<Vec<_>>(), vec![("wamid.out1", DeliveryState::Delivered), ("wamid.out1", DeliveryState::Read)]);
    // The same message again is passed on once.
    meta.push(200, updates(json!([text("wamid.t1", "hello", t), text("wamid.t11", "again", t + 20)]), json!([]), 12));
    until("the new one", || run.kept.received.lock().unwrap().iter().find(|got| got.id.as_deref() == Some("wamid.t11")).cloned()).await;
    assert_eq!(run.kept.received.lock().unwrap().iter().filter(|got| got.id.as_deref() == Some("wamid.t1")).count(), 1);
    run.host.stop(CHANNEL).await;
}

#[tokio::test]
async fn the_offset_the_last_message_in_and_the_recent_ones_survive_a_restart() {
    let meta = Meta::start();
    let dir = scratch("whatsapp-restart");
    let (first, configured) = Direct::start(&dir, &meta, KEY, json!({})).await;
    configured.unwrap();
    meta.push(200, updates(json!([text("wamid.in42", "hello", now_s())]), json!([]), 42));
    until("the message", || first.received().first().cloned()).await;
    until("the offset kept", || (first.cursor()["next_offset"] == 42).then_some(())).await;
    first.stop().await;
    let polls_before = meta.polls().len();
    let (second, configured) = Direct::start(&dir, &meta, KEY, json!({})).await;
    configured.unwrap();
    let resumed = until("the first live poll", || meta.polls().into_iter().skip(polls_before).find(|poll| poll.query().contains_key("offset"))).await;
    assert_eq!(resumed.query().get("offset").map(String::as_str), Some("42"), "it goes on from where it was");
    // Typing, with no message named: on the last one in, from before the restart.
    let sent = second.send(Send::to(person(), vec![Part::of(PartKind::Typing)])).await.unwrap();
    assert_eq!(sent, json!({ "id": "", "state": "accepted" }));
    assert_eq!(meta.posted("/statuses"), vec![json!({ "messaging_product": "whatsapp", "status": "read", "message_id": "wamid.in42", "typing_indicator": { "type": "text" } })]);
    // A backfill after the restart still has it, from recent.json.
    let answer = second.call(method::BACKFILL, json!({ "since": 0 })).await.unwrap();
    assert_eq!(answer["received"][0]["id"], "wamid.in42");
    second.stop().await;
}

#[tokio::test]
async fn a_replaced_poller_backs_off_says_so_and_recovers() {
    let meta = Meta::start();
    meta.state().busy = 1000;
    let plugin = direct("replaced", &meta).await;
    let degraded = until("degraded health", || plugin.healths().into_iter().find(|health| health.state == HealthState::Degraded)).await;
    assert_eq!(degraded.reason.as_deref(), Some("another program is reading this WhatsApp agent's messages; polling again shortly"), "plain words: the status is in the detail");
    assert!(degraded.detail.as_deref().unwrap_or_default().contains("409"), "{degraded:?}");
    assert_eq!(degraded.error_kind.as_deref(), Some("conflict_in_use"));
    let since = meta.live_polls().len();
    tokio::time::sleep(Duration::from_millis(1500)).await;
    let tried = meta.live_polls().len() - since;
    assert!(tried <= 6, "it backs off instead of asking again at once: {tried} polls in 1.5 s");
    meta.state().busy = 0;
    until("health back to ok", || plugin.healths().last().filter(|health| health.state == HealthState::Ok).cloned()).await;
    plugin.stop().await;
}

#[tokio::test]
async fn a_429_or_a_server_error_on_the_poll_asks_again_later_from_the_same_offset() {
    let meta = Meta::start();
    let plugin = direct("poll-errors", &meta).await;
    meta.push(200, updates(json!([]), json!([]), 30));
    until("the offset kept", || (plugin.cursor()["next_offset"] == 30).then_some(())).await;
    meta.push_with(429, error(130_429, "Rate limit hit"), &[("retry-after", "1")]);
    meta.push(500, error(1, "An unknown error occurred"));
    meta.push(200, updates(json!([text("wamid.after", "made it", now_s())]), json!([]), 31));
    until("the message after the errors", || plugin.received().first().cloned()).await;
    let polls = meta.live_polls();
    let from_30: Vec<&Seen> = polls.iter().filter(|poll| poll.query().get("offset").map(String::as_str) == Some("30")).collect();
    assert!(from_30.len() >= 3, "each try asks from the same offset: {}", from_30.len());
    let limited = from_30[0];
    let next = from_30[1];
    assert!(next.at.duration_since(limited.at) >= Duration::from_millis(950), "Retry-After is honoured: {:?}", next.at.duration_since(limited.at));
    assert!(plugin.healths().iter().any(|health| health.state == HealthState::Degraded && health.error_kind.as_deref() == Some("rate_limited") && health.detail.as_deref().unwrap_or_default().contains("429")));
    assert!(plugin.healths().iter().any(|health| health.state == HealthState::Degraded && health.error_kind.as_deref() == Some("provider_error") && health.detail.as_deref().unwrap_or_default().contains("500")));
    assert!(plugin.healths().iter().filter_map(|health| health.reason.as_deref()).all(|reason| !reason.contains("429") && !reason.contains("500")), "plain words in the reason: {:?}", plugin.healths());
    until("health back to ok", || plugin.healths().last().filter(|health| health.state == HealthState::Ok).cloned()).await;
    plugin.stop().await;
}

// --- sending ----------------------------------------------------------------------------

#[tokio::test]
async fn text_goes_with_its_preview_and_its_thread_and_long_text_in_pieces() {
    let meta = Meta::start();
    let plugin = direct("text", &meta).await;
    let sent = plugin.send(Send { reply_to: Some("wamid.in1".into()), ..send_text("see https://example.com") }).await.unwrap();
    assert_eq!(sent["state"], "accepted");
    assert!(sent["id"].as_str().unwrap().starts_with("wamid.out"));
    let posted = meta.posted("/messages");
    assert_eq!(posted[0], json!({ "messaging_product": "whatsapp", "to": PERSON, "type": "text", "text": { "body": "see https://example.com", "preview_url": true }, "context": { "message_id": "wamid.in1" } }), "only the manual's fields");
    plugin.send(send_text("no link here")).await.unwrap();
    assert_eq!(meta.posted("/messages")[1]["text"]["preview_url"], false);
    assert!(meta.posted("/messages")[1].get("context").is_none());
    // Over 4096 characters, of two bytes each: two messages, the thread on the first only.
    let long = "é".repeat(5000);
    let sent = plugin.send(Send { reply_to: Some("wamid.in2".into()), ..send_text(&long) }).await.unwrap();
    let posted = meta.posted("/messages");
    let pieces = &posted[2..];
    assert_eq!(pieces.len(), 2);
    assert_eq!(pieces.iter().map(|piece| piece["text"]["body"].as_str().unwrap().chars().count()).collect::<Vec<_>>(), vec![4096, 904]);
    assert_eq!(pieces[0]["context"]["message_id"], "wamid.in2");
    assert!(pieces[1].get("context").is_none());
    assert_eq!(pieces.iter().map(|piece| piece["text"]["body"].as_str().unwrap()).collect::<String>(), long, "nothing lost, no character broken");
    assert_eq!(sent["id"], "wamid.out4", "the last piece's id");
    plugin.stop().await;
}

#[tokio::test]
async fn read_receipts_and_typing_name_a_message_or_do_nothing_and_one_message_is_one_call() {
    let meta = Meta::start();
    let plugin = direct("signals", &meta).await;
    // Nothing in yet: typing has no message to show on, and is a no-op.
    assert_eq!(plugin.send(Send::to(person(), vec![Part::of(PartKind::Typing)])).await.unwrap(), json!({ "id": "", "state": "accepted" }));
    assert!(meta.posted("/statuses").is_empty());
    meta.push(200, updates(json!([text("wamid.in7", "hello", now_s())]), json!([]), 3));
    until("the message", || plugin.received().first().cloned()).await;
    plugin.send(Send::to(person(), vec![Part::of(PartKind::Typing), Part::of(PartKind::ReadReceipt)])).await.unwrap();
    plugin.send(Send::to(person(), vec![Part { to: Some("wamid.named".into()), ..Part::of(PartKind::ReadReceipt) }])).await.unwrap();
    assert_eq!(
        meta.posted("/statuses"),
        vec![
            json!({ "messaging_product": "whatsapp", "status": "read", "message_id": "wamid.in7", "typing_indicator": { "type": "text" } }),
            json!({ "messaging_product": "whatsapp", "status": "read", "message_id": "wamid.named" }),
        ],
        "read and typing on one message are one call"
    );
    assert!(meta.posted("/messages").is_empty(), "signals are never messages");
    plugin.stop().await;
}

#[tokio::test]
async fn files_are_uploaded_then_sent_by_id_as_whatsapp_types_them() {
    let meta = Meta::start();
    let plugin = direct("files", &meta).await;
    let write = |name: &str, bytes: &[u8]| {
        let path = plugin.dir.join(name);
        std::fs::write(&path, bytes).unwrap();
        path.display().to_string()
    };
    let file = |kind: PartKind, path: String, mime: &str, words: Option<&str>| Part { path: Some(path), mime: Some(mime.into()), text: words.map(str::to_owned), ..Part::of(kind) };
    let parts = vec![
        file(PartKind::Image, write("photo.png", b"png-bytes"), "image/png", Some("a photo")),
        file(PartKind::File, write("note.ogg", b"ogg-bytes"), "audio/ogg", None),
        file(PartKind::File, write("clip.mp4", b"mp4-bytes"), "video/mp4", Some("a clip")),
        Part { name: Some("report.pdf".into()), ..file(PartKind::File, write("upload-1234", b"pdf-bytes"), "application/pdf", Some("the report")) },
        file(PartKind::Image, write("sticker.webp", b"webp-bytes"), "image/webp", Some("said after")),
        Part { data: Some(pill_plugin::base64_encode(b"inline-bytes")), mime: Some("text/plain".into()), name: Some("notes.txt".into()), ..Part::of(PartKind::File) },
        file(PartKind::File, write("archive.zip", b"zip-bytes"), "application/zip", None),
    ];
    let sent = plugin.send(Send { reply_to: Some("wamid.in1".into()), ..Send::to(person(), parts) }).await.unwrap();
    assert_eq!(sent["state"], "accepted");
    let uploads = meta.state().uploads.clone();
    assert_eq!(
        uploads.iter().map(|upload| (upload.kind.as_str(), upload.filename.as_str(), upload.mime.as_str(), upload.bytes.as_slice())).collect::<Vec<_>>(),
        vec![
            ("image/png", "photo.png", "image/png", &b"png-bytes"[..]),
            ("audio/ogg", "note.ogg", "audio/ogg", &b"ogg-bytes"[..]),
            ("video/mp4", "clip.mp4", "video/mp4", &b"mp4-bytes"[..]),
            ("application/pdf", "report.pdf", "application/pdf", &b"pdf-bytes"[..]),
            ("image/webp", "sticker.webp", "image/webp", &b"webp-bytes"[..]),
            ("text/plain", "notes.txt", "text/plain", &b"inline-bytes"[..]),
            ("application/octet-stream", "archive.zip", "application/octet-stream", &b"zip-bytes"[..]),
        ]
    );
    let posted = meta.posted("/messages");
    let types: Vec<&str> = posted.iter().map(|message| message["type"].as_str().unwrap()).collect();
    assert_eq!(types, vec!["image", "audio", "video", "document", "sticker", "text", "document", "document"]);
    assert_eq!(posted[0]["image"], json!({ "id": "media-up1", "caption": "a photo" }));
    assert_eq!(posted[0]["context"]["message_id"], "wamid.in1", "the thread on the first message only");
    assert!(posted[1..].iter().all(|message| message.get("context").is_none()));
    assert_eq!(posted[1]["audio"], json!({ "id": "media-up2" }), "audio is a plain attachment");
    assert_eq!(posted[2]["video"], json!({ "id": "media-up3", "caption": "a clip" }));
    assert_eq!(posted[3]["document"], json!({ "id": "media-up4", "caption": "the report", "filename": "report.pdf" }));
    assert_eq!(posted[4]["sticker"], json!({ "id": "media-up5" }), "a sticker takes no caption");
    assert_eq!(posted[5]["text"]["body"], "said after", "its words follow it");
    assert_eq!(posted[6]["document"]["filename"], "notes.txt");
    assert_eq!(posted[7]["document"], json!({ "id": "media-up7", "filename": "archive.zip" }));
    assert!(posted.iter().all(|message| message.get("recipient_type").is_none()), "only the manual's fields");
    assert!(!posted.iter().any(|message| message.to_string().contains("\"link\"")), "never a file by address");
    for upload in meta.seen().iter().filter(|seen| seen.route() == "/media") {
        assert_eq!(upload.headers.get("authorization").map(String::as_str), Some(&*format!("Bearer {KEY}")));
    }
    // A caption over 1024 characters is never cut: the file, then all the words.
    let long = "w".repeat(1500);
    plugin.send(Send::to(person(), vec![file(PartKind::Image, write("second.jpg", b"jpg"), "image/jpeg", Some(&long))])).await.unwrap();
    let posted = meta.posted("/messages");
    assert!(posted[8]["image"].get("caption").is_none());
    assert_eq!(posted[9]["text"]["body"], long);
    // A WebP over a sticker's cap goes as a document.
    plugin.send(Send::to(person(), vec![file(PartKind::Image, write("big.webp", &vec![0u8; 500_001]), "image/webp", None)])).await.unwrap();
    assert_eq!(meta.posted("/messages")[10]["type"], "document");
    // Over WhatsApp's limits, or by address only: refused before anything is uploaded.
    let uploads_before = meta.state().uploads.len();
    let big = write("big.png", &vec![0u8; 5_000_001]);
    let refused = plugin.send(Send::to(person(), vec![file(PartKind::Image, big, "image/png", None)])).await.unwrap_err();
    assert_eq!(refused.code, code::REFUSED, "{refused:?}");
    let by_address = Part { url: Some("https://files.example/photo.png".into()), mime: Some("image/png".into()), ..Part::of(PartKind::Image) };
    let refused = plugin.send(Send::to(person(), vec![by_address])).await.unwrap_err();
    assert_eq!((refused.code, refused.message.as_str()), (code::INVALID_PARAMS, "WhatsApp takes uploaded files only: provide a path or data"));
    assert_eq!(meta.state().uploads.len(), uploads_before);
    plugin.stop().await;
}

#[tokio::test]
async fn sends_to_one_person_go_one_at_a_time() {
    let meta = Meta::start();
    let plugin = direct("serial", &meta).await;
    let (a, b, c) = tokio::join!(plugin.send(send_text("hold: one")), plugin.send(send_text("hold: two")), plugin.send(send_text("hold: three")));
    for sent in [a, b, c] {
        assert_eq!(sent.unwrap()["state"], "accepted");
    }
    assert_eq!(meta.posted("/messages").len(), 3);
    assert_eq!(meta.state().most_in_flight, 1, "never two at once to the same person");
    plugin.stop().await;
}

#[tokio::test]
async fn an_idempotency_key_never_lands_a_message_twice() {
    let meta = Meta::start();
    let dir = scratch("whatsapp-journal");
    let (plugin, configured) = Direct::start(&dir, &meta, KEY, json!({ "timeout_ms": 500 })).await;
    configured.unwrap();
    let keyed = |words: &str, key: &str| Send { idempotency_key: Some(key.into()), ..send_text(words) };
    let first = plugin.send(keyed("hello", "k1")).await.unwrap();
    let again = plugin.send(keyed("hello", "k1")).await.unwrap();
    assert_eq!(first, again);
    assert_eq!(first["state"], "accepted");
    assert_eq!(meta.posted("/messages").len(), 1, "the same key is the same message");
    // A server error after it went out: it may have landed.
    let uncertain = plugin.send(keyed("fail:500 boom", "k2")).await.unwrap();
    assert_eq!(uncertain, json!({ "id": "", "state": "uncertain" }));
    assert_eq!(plugin.send(keyed("fail:500 boom", "k2")).await.unwrap()["state"], "uncertain");
    assert_eq!(meta.posted("/messages").len(), 2, "never sent blind again");
    // No answer in time: the same.
    assert_eq!(plugin.send(keyed("slow: hello", "k3")).await.unwrap()["state"], "uncertain");
    plugin.stop().await;
    // The journal outlives the process.
    let (second, configured) = Direct::start(&dir, &meta, KEY, json!({})).await;
    configured.unwrap();
    assert_eq!(second.send(keyed("hello", "k1")).await.unwrap(), first);
    assert_eq!(second.send(keyed("slow: hello", "k3")).await.unwrap()["state"], "uncertain");
    assert_eq!(meta.posted("/messages").len(), 3);
    second.stop().await;
}

#[tokio::test]
async fn a_keyed_send_of_several_messages_goes_on_from_where_it_failed_and_stops_at_an_uncertain_one() {
    let meta = Meta::start();
    let plugin = direct("pieces", &meta).await;
    let bodies = || meta.posted("/messages").iter().map(|message| message["text"]["body"].as_str().unwrap_or_default().to_owned()).collect::<Vec<_>>();
    // The second piece is refused once (not taken): the retry skips the first.
    let pieces = Send { idempotency_key: Some("k5".into()), ..Send::to(person(), vec![Part::text("first piece"), Part::text("flaky: second piece")]) };
    assert_eq!(plugin.send(pieces.clone()).await.unwrap_err().code, code::UNREACHABLE);
    // A typing signal comes and goes between tries; it never shifts the pieces' numbers.
    meta.push(200, updates(json!([text("wamid.in9", "meanwhile", now_s())]), json!([]), 4));
    until("the message in", || plugin.received().first().cloned()).await;
    let retried = Send { parts: [vec![Part::of(PartKind::Typing)], pieces.parts.clone()].concat(), ..pieces.clone() };
    let sent = plugin.send(retried).await.unwrap();
    assert_eq!(sent["state"], "accepted");
    assert_eq!(bodies(), vec!["first piece", "flaky: second piece", "flaky: second piece"], "the accepted piece is never sent again");
    assert_eq!(plugin.send(pieces).await.unwrap(), sent, "done: answered from the journal");
    // An uncertain piece stops the rest, and stays uncertain.
    let uncertain = Send { idempotency_key: Some("k6".into()), ..Send::to(person(), vec![Part::text("a"), Part::text("fail:500 b"), Part::text("c")]) };
    assert_eq!(plugin.send(uncertain.clone()).await.unwrap(), json!({ "id": "", "state": "uncertain" }));
    assert_eq!(plugin.send(uncertain).await.unwrap(), json!({ "id": "", "state": "uncertain" }));
    assert_eq!(bodies()[3..], ["a", "fail:500 b"], "nothing after it, and nothing again");
    plugin.stop().await;
}

#[tokio::test]
async fn whatsapps_refusals_are_the_protocols_and_only_the_poll_changes_health() {
    let meta = Meta::start();
    let plugin = direct("refusals", &meta).await;
    let creator = plugin.send(send_text("fail:403")).await.unwrap_err();
    assert_eq!(creator.code, code::REFUSED);
    assert!(creator.message.contains("131005"), "{creator:?}");
    let limited = plugin.send(send_text("fail:429")).await.unwrap_err();
    assert_eq!((limited.code, limited.data.as_ref().and_then(|data| data.get("retry_after_ms")).is_some()), (code::RATE_LIMITED, true));
    assert_eq!(plugin.send(send_text("fail:503")).await.unwrap_err().code, code::UNREACHABLE, "not taken: safe to try again");
    assert_eq!(plugin.send(send_text("fail:400")).await.unwrap_err().code, code::REFUSED);
    // A 400 with code 100 on a send is a field over its cap: refused, and the key is fine.
    let capped = plugin.send(send_text("fail:100")).await.unwrap_err();
    assert_eq!(capped.code, code::REFUSED, "{capped:?}");
    assert!(capped.message.contains("(100)") && capped.message.contains("length cap"), "{capped:?}");
    assert_eq!(plugin.health().await.state, HealthState::Ok);
    assert!(!plugin.healths().iter().any(|health| health.state == HealthState::NeedsSetup), "a send never says the key is gone");
    assert_eq!(plugin.call(method::SEND, json!({ "to": { "kind": "user_id", "address": "agent:1" }, "parts": [{ "kind": "text", "text": "x" }] })).await.unwrap_err().code, code::INVALID_PARAMS);
    plugin.stop().await;
    // A key revoked after it was configured: the send fails, and the poll says so.
    let meta = Meta::start();
    let dir = scratch("whatsapp-revoked-later");
    let (plugin, configured) = Direct::start(&dir, &meta, KEY, json!({})).await;
    configured.unwrap();
    plugin.call(method::CONFIGURE, json!({ "channel": CHANNEL, "settings": settings(&meta, &json!({})), "secrets": { "api_key": "revoked" }, "data_dir": dir.join("data").display().to_string() })).await.unwrap();
    assert_eq!(plugin.send(send_text("hello")).await.unwrap_err().code, code::AUTH_FAILED);
    assert_eq!(plugin.health().await.state, HealthState::NeedsSetup);
    plugin.stop().await;
}

#[tokio::test]
async fn configure_refuses_a_plain_http_address_but_on_this_machine() {
    let meta = Meta::start();
    let dir = scratch("whatsapp-plain-http");
    let (plugin, configured) = Direct::start(&dir, &meta, KEY, json!({ "base_url": "http://api.whatsapp.com/agent/v1" })).await;
    let refused = configured.unwrap_err();
    assert_eq!(refused.code, code::INVALID_PARAMS, "{refused:?}");
    assert!(meta.seen().is_empty());
    plugin.stop().await;
}

// --- files in -------------------------------------------------------------------------------

#[tokio::test]
async fn a_file_is_fetched_in_two_hops_with_the_key_and_checked_against_its_digest() {
    let meta = Meta::start();
    let plugin = direct("fetch", &meta).await;
    let bytes: Vec<u8> = (0..1000u32).map(|i| (i % 251) as u8).collect();
    let digest = sha2::Sha256::digest(&bytes);
    meta.add_file("m-ok", bytes.clone(), "image/jpeg", None, Some(1000));
    meta.add_file("m-lies", bytes.clone(), "image/jpeg", Some(pill_plugin::hex(&[0u8; 32])), Some(1000));
    meta.add_file("m-quiet", bytes.clone(), "image/jpeg", None, None);
    let fetch = |media_ref: String, name: &str, most: u64| {
        let dest = plugin.dir.join(name);
        std::fs::write(&dest, b"").unwrap();
        (json!({ "media_ref": media_ref, "dest": dest.display().to_string(), "max_bytes": most }), dest)
    };
    let (params, dest) = fetch(format!("m-ok|{}", pill_plugin::base64_encode(&digest)), "ok.jpg", 1 << 20);
    let fetched = plugin.call(method::FETCH_MEDIA, params).await.unwrap();
    assert_eq!(fetched, json!({ "size": 1000, "mime": "image/jpeg" }));
    assert_eq!(std::fs::read(&dest).unwrap(), bytes);
    let download = meta.seen().into_iter().find(|seen| seen.route() == "/files/m-ok").unwrap();
    assert_eq!(download.headers.get("authorization").map(String::as_str), Some(&*format!("Bearer {KEY}")), "the bytes are fetched with the key too");
    // The digest WhatsApp's metadata gives does not match: nothing kept.
    let (params, dest) = fetch("m-lies".into(), "lies.jpg", 1 << 20);
    let refused = plugin.call(method::FETCH_MEDIA, params).await.unwrap_err();
    assert_eq!((refused.code, refused.message.contains("media integrity check failed")), (code::PROVIDER, true), "{refused:?}");
    assert!(!dest.exists(), "the partial file is removed");
    // The digest the message came with does not match.
    let (params, dest) = fetch(format!("m-ok|{}", pill_plugin::base64_encode(&[1u8; 32])), "wrong.jpg", 1 << 20);
    assert_eq!(plugin.call(method::FETCH_MEDIA, params).await.unwrap_err().code, code::PROVIDER);
    assert!(!dest.exists());
    // Larger than allowed, said up front: never downloaded.
    let downloads = meta.seen().iter().filter(|seen| seen.route().starts_with("/files/")).count();
    let (params, _) = fetch("m-ok".into(), "big.jpg", 500);
    assert_eq!(plugin.call(method::FETCH_MEDIA, params).await.unwrap_err().code, code::REFUSED);
    assert_eq!(meta.seen().iter().filter(|seen| seen.route().starts_with("/files/")).count(), downloads);
    // Larger than allowed, found on the way: cut off and removed.
    let (params, dest) = fetch("m-quiet".into(), "quiet.jpg", 500);
    let overflow = plugin.call(method::FETCH_MEDIA, params).await.unwrap_err();
    assert!(overflow.message.contains("media integrity check failed"), "{overflow:?}");
    assert!(!dest.exists());
    // Not a media id: never a path.
    let (params, _) = fetch("../../etc/passwd".into(), "path.jpg", 500);
    assert_eq!(plugin.call(method::FETCH_MEDIA, params).await.unwrap_err().code, code::INVALID_PARAMS);
    // Unknown or expired (400 with code 100 on GET /media/{id}): the file is gone, and the key is fine.
    let (params, _) = fetch("m-expired".into(), "expired.jpg", 1 << 20);
    let gone = plugin.call(method::FETCH_MEDIA, params).await.unwrap_err();
    assert_eq!((gone.code, gone.message.as_str()), (code::PROVIDER, "WhatsApp media expired or not found (100)"));
    assert_eq!(plugin.health().await.state, HealthState::Ok);
    assert!(!plugin.healths().iter().any(|health| health.state == HealthState::NeedsSetup));
    plugin.stop().await;
}

#[tokio::test]
async fn a_file_address_elsewhere_or_behind_a_redirect_never_gets_the_key() {
    let meta = Meta::start();
    // Another server on this machine: another origin.
    let elsewhere = Meta::with_key("anything");
    let plugin = direct("fetch-elsewhere", &meta).await;
    meta.add_file_at("m-far", &format!("http://{}/files/m-far", elsewhere.addr));
    meta.add_file_at("m-foreign", "https://evil.example/files/m-foreign");
    meta.add_file_at("m-hop", &format!("http://{}/files/hop", meta.addr));
    meta.add_file("m-ok", b"secret-bytes".to_vec(), "image/jpeg", None, None);
    for id in ["m-far", "m-foreign"] {
        let dest = plugin.dir.join(format!("{id}.jpg"));
        std::fs::write(&dest, b"").unwrap();
        let refused = plugin.call(method::FETCH_MEDIA, json!({ "media_ref": id, "dest": dest.display().to_string(), "max_bytes": 1 << 20 })).await.unwrap_err();
        assert_eq!(refused.code, code::PROVIDER, "{id}: {refused:?}");
        assert!(refused.message.contains("not its own"), "{id}: {refused:?}");
    }
    assert!(elsewhere.seen().is_empty(), "nothing, and no key, reached the other server");
    let dest = plugin.dir.join("hop.jpg");
    std::fs::write(&dest, b"").unwrap();
    let refused = plugin.call(method::FETCH_MEDIA, json!({ "media_ref": "m-hop", "dest": dest.display().to_string(), "max_bytes": 1 << 20 })).await.unwrap_err();
    assert!(refused.message.contains("redirected"), "{refused:?}");
    assert!(!dest.exists());
    assert!(!meta.seen().iter().any(|seen| seen.route() == "/files/m-ok"), "the redirect is never followed");
    plugin.stop().await;
}

// --- backfill -------------------------------------------------------------------------------

#[tokio::test]
async fn a_backfill_answers_from_what_came_in_and_never_pages_whatsapp() {
    let meta = Meta::start();
    let plugin = direct("backfill", &meta).await;
    let t = now_s();
    meta.push(200, updates(json!([text("wamid.a", "older", t), text("wamid.b", "newer", t + 100)]), json!([]), 20));
    until("both messages", || (plugin.received().len() == 2).then_some(())).await;
    until("the offset kept", || (plugin.cursor()["next_offset"] == 20).then_some(())).await;
    let polls = meta.polls().len();
    let answer = plugin.call(method::BACKFILL, json!({ "since": (t + 50) * 1000 })).await.unwrap();
    let ids = |answer: &Value| answer["received"].as_array().unwrap().iter().map(|one| one["id"].as_str().unwrap().to_owned()).collect::<Vec<_>>();
    assert_eq!(ids(&answer), vec!["wamid.b"], "only what came in since");
    // A message during the backfill comes in on the live poll as ever.
    let (answer, ()) = tokio::join!(plugin.call(method::BACKFILL, json!({ "since": 0 })), async {
        meta.push(200, updates(json!([text("wamid.c", "live", t + 200)]), json!([]), 21));
    });
    assert_eq!(ids(&answer.unwrap())[..2], ["wamid.a", "wamid.b"]);
    until("the live message", || plugin.received().into_iter().find(|got| got.id.as_deref() == Some("wamid.c"))).await;
    assert!(meta.polls().iter().skip(polls).all(|poll| poll.query().get("limit").map(String::as_str) == Some("50")), "no backfill read of WhatsApp at all");
    assert!(plugin.notes(method::STATUS).is_empty(), "no receipt sent again");
    let last = until("a poll from 21", || meta.live_polls().into_iter().find(|poll| poll.query().get("offset").map(String::as_str) == Some("21"))).await;
    assert_eq!(last.query().get("limit").map(String::as_str), Some("50"));
    plugin.stop().await;
}

// --- conformance ----------------------------------------------------------------------------

#[tokio::test]
async fn the_whatsapp_plugin_passes_conformance_against_a_stand_in() {
    let meta = Meta::start();
    let mut options = conformance::Options { built_in: true, built_in_programs: vec![programs()], allow: vec!["127.0.0.1".into()], ..conformance::Options::default() };
    for (name, value) in settings(&meta, &json!({})).as_object().unwrap() {
        options.settings.insert(name.clone(), value.clone());
    }
    options.secrets.insert("api_key".into(), KEY.into());
    let report = conformance::run(&pill_dir().join("plugins/whatsapp"), options).await;
    println!("{}", report.text());
    assert!(report.passed(), "{}", report.text());
    // Files are uploaded and sent by the id WhatsApp gave; never by address.
    let posted = meta.posted("/messages");
    assert!(posted.iter().any(|message| message["type"] == "text"));
    assert!(!meta.state().uploads.is_empty(), "files are uploaded first");
    assert!(posted.iter().any(|message| message["type"] == "image" && message["image"]["id"].as_str().is_some_and(|id| id.starts_with("media-up"))));
    assert!(posted.iter().any(|message| message["type"] == "document" && message["document"]["id"].as_str().is_some_and(|id| id.starts_with("media-up"))));
    assert!(!posted.iter().any(|message| message.to_string().contains("\"link\"")));
    assert_eq!(meta.posted("/statuses"), vec![json!({ "messaging_product": "whatsapp", "status": "read", "message_id": "conformance-message" })]);
}

#[tokio::test]
async fn without_its_stand_in_allowed_the_whatsapp_plugin_reaches_nothing() {
    let meta = Meta::start();
    let mut options = conformance::Options { built_in: true, built_in_programs: vec![programs()], ..conformance::Options::default() };
    for (name, value) in settings(&meta, &json!({})).as_object().unwrap() {
        options.settings.insert(name.clone(), value.clone());
    }
    options.secrets.insert("api_key".into(), KEY.into());
    let report = conformance::run(&pill_dir().join("plugins/whatsapp"), options).await;
    assert!(!report.passed(), "{}", report.text());
    assert!(meta.seen().is_empty(), "nothing got past the proxy");
}

// --- a check --------------------------------------------------------------------------

#[tokio::test]
async fn a_check_only_tries_the_key_once_and_polls_keeps_and_sends_nothing() {
    let meta = Meta::start();
    let dir = scratch("whatsapp-check-only");
    let (plugin, configured) = Direct::checking(&dir, &meta, KEY).await;
    configured.unwrap();
    let health = plugin.health().await;
    assert_eq!((health.state, health.error_kind.as_deref(), health.chat_url.as_deref()), (HealthState::Ok, None, None), "{health:?}");
    tokio::time::sleep(Duration::from_millis(600)).await;
    let seen: Vec<(String, String)> = meta.seen().iter().map(|seen| (seen.method.clone(), seen.route().to_owned())).collect();
    assert_eq!(seen, [("GET".to_owned(), "/updates".to_owned())], "the key's check alone");
    assert!(meta.live_polls().is_empty(), "no live poll");
    assert!(!dir.join("data").exists(), "nothing kept in its folder");
    plugin.stop().await;
}

#[tokio::test]
async fn a_check_says_what_whatsapp_answered_the_key() {
    type Case<'a> = (&'a str, u16, Value, &'a [(&'a str, &'a str)], HealthState, &'a str);
    let cases: [Case; 4] = [
        ("401", 401, error(190, "Invalid OAuth access token"), &[], HealthState::NeedsSetup, "auth_failed"),
        ("403", 403, error(10, "Permission denied"), &[], HealthState::NeedsSetup, "auth_failed"),
        ("409", 409, error(1_752_041, "Another poller replaced this one"), &[], HealthState::Degraded, "conflict_in_use"),
        ("429", 429, error(130_429, "Rate limit hit"), &[("retry-after", "2")], HealthState::Degraded, "rate_limited"),
    ];
    for (name, status, body, headers, state, kind) in cases {
        let meta = Meta::start();
        let meta_code = body["error"]["code"].clone();
        meta.push_probe(status, body, headers);
        let dir = scratch(&format!("whatsapp-check-{name}"));
        let (plugin, configured) = Direct::checking(&dir, &meta, KEY).await;
        configured.unwrap();
        let health = plugin.health().await;
        assert_eq!((health.state, health.error_kind.as_deref()), (state, Some(kind)), "{name}: {health:?}");
        if kind == "auth_failed" {
            assert_eq!(health.invalid, vec!["api_key".to_owned()], "{name}");
            let reason = health.reason.as_deref().unwrap_or_default();
            assert!(!reason.contains(&format!("({meta_code})")) && !reason.chars().any(|c| c.is_ascii_digit()), "{name}: no provider code in reason: {reason}");
            assert!(health.detail.as_deref().is_some_and(|detail| detail.contains(&format!("{status} ({meta_code})"))), "{name}: code in detail: {health:?}");
        }
        if kind == "rate_limited" {
            assert_eq!(health.retry_after_ms, Some(2000), "{name}");
        }
        assert!(meta.live_polls().is_empty() && !dir.join("data").exists(), "{name}: no poll, nothing kept");
        plugin.stop().await;
    }
    // A key that is not set: named, and nothing asked.
    let meta = Meta::start();
    let dir = scratch("whatsapp-check-no-key");
    let (plugin, configured) = Direct::checking(&dir, &meta, "").await;
    configured.unwrap();
    let health = plugin.health().await;
    assert_eq!((health.state, health.error_kind.as_deref(), health.invalid.clone()), (HealthState::NeedsSetup, Some("missing_fields"), vec!["api_key".to_owned()]));
    assert!(meta.seen().is_empty());
    plugin.stop().await;
}
