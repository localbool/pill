//! `dev.pill.whatsapp`: WhatsApp through Meta's Agent Platform API (v1), a
//! channel plugin like any other. It speaks the channel protocol (spec 2)
//! on its standard input and output and reaches WhatsApp only through the
//! proxy its host gives it. The agent's key is in memory only.
//!
//! An agent made in WhatsApp (Settings > Agents) talks with its creator
//! alone, so the channel is `self_only`, 1:1, and every address is a
//! `user:<id>` (an id that may change: the host knows the member's own).
//!
//! In: no webhooks, no public address. The plugin long-polls
//! `GET /updates` itself (one poller per key: Meta answers `409` to the one
//! replaced), always from an offset: the one kept in `cursor.json`, else 0.
//! A fresh channel keeps a floor (when it was made, less 5 s) and skips
//! what WhatsApp kept from before it, so a 30-day backlog is never
//! replayed, and nothing is missed between one poll and the next. Messages
//! (text, pictures, voice notes, files, stickers, reactions) are passed on
//! once, by their `wamid`, files by an opaque `media_ref` fetched later by
//! `fetch_media` in two hops (the metadata, then the bytes, both with the
//! key) and checked against the SHA-256 WhatsApp gave. Delivery and read
//! receipts of our own messages become `status`. The last messages in are
//! kept in `recent.json`, and `backfill` answers from them: the durable
//! offset already makes the poll gap-free, so a backfill never pages
//! WhatsApp again.
//!
//! Out: `POST /messages` (text, or a file uploaded first with
//! `POST /media`: the Agent API takes no file by address), `POST /statuses`
//! for read receipts and typing. Sends to one person go one at a time
//! (WhatsApp keeps no order between concurrent ones), every endpoint is
//! paced to Meta's per-minute quota, and each idempotency key is kept in
//! `sends.json`, so a send that may have landed is never sent blind again.
//! The Agent API keeps no history of what was sent, so `uncertain` is
//! final: it cannot be reconciled later.
//!
//! No profile photo: the Agent Platform API (`api.whatsapp.com/agent/v1`)
//! has no endpoint that sets or clears the agent's picture, so the
//! manifest leaves `profile_photo` off and the host never asks it
//! `set_profile_photo` (the assistant's picture is set in WhatsApp itself).
//!
//! Health: the key is tried once at `configure` (`GET /updates` with no
//! offset and no hold: WhatsApp answers at its head and confirms nothing),
//! then the live poll says how it is. `health` never asks WhatsApp again
//! itself: a second reader of the key's updates would replace the live
//! poller (`409`).
//!
//! A check (`configure` with `check_only`, before the channel is kept):
//! the key is tried as above and nothing else. No poll, nothing read from
//! or written to `data_dir`, nothing sent.

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;

use http_body_util::combinators::BoxBody;
use http_body_util::{BodyExt, Full, Limited};
use hyper::body::{Body, Bytes, Frame, Incoming, SizeHint};
use hyper::HeaderMap;
use hyper_util::rt::TokioIo;
use pill_plugin::manifest::{Address, PartKind};
use pill_plugin::protocol::{code, method, Backfill, Configure, DeliveryState, FetchMedia, Health, HealthState, InboundEvent, Part, Received, Send, SendState, Status, Target};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Digest;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio::task::JoinHandle;
use tokio::time::Instant;

const WHATSAPP: &str = "https://api.whatsapp.com/agent/v1";
/// The longest text message, in characters.
const TEXT_MOST: usize = 4096;
/// The longest caption on a picture, a video or a document.
const CAPTION_MOST: usize = 1024;
/// Meta's caps, in its decimal megabytes.
const IMAGE_MOST: u64 = 5_000_000;
const STICKER_MOST: u64 = 500_000;
const MEDIA_MOST: u64 = 16_000_000;
/// Messages remembered, so one given twice is passed on once.
const SEEN_MOST: usize = 2048;
/// The last messages in, kept for `backfill`.
const RECENT_MOST: usize = 200;
/// The last message of each person kept, for typing and read receipts.
const LAST_MOST: usize = 256;
/// How long WhatsApp holds a poll open (it clamps to 0-25 s).
const POLL_HOLD_S: u64 = 20;
const POLL_LIMIT: u32 = 50;
/// A fresh channel skips what came in before it was made, less this.
const FLOOR_SKEW_MS: i64 = 5_000;
/// A poll that answers at once with nothing waits this long before the next.
const POLL_GAP: Duration = Duration::from_secs(1);
/// Beyond the hold, how long a poll's answer may take.
const POLL_SLACK: Duration = Duration::from_secs(25);
/// The key's check at `configure`, all told: well within the host's wait.
const PROBE_WAIT: Duration = Duration::from_secs(10);
const RETRY_FIRST: Duration = Duration::from_secs(2);
const RETRY_MOST: Duration = Duration::from_secs(60);
/// A request's answer (not a poll's).
const WAIT: Duration = Duration::from_secs(20);
/// A download that stalls this long is cut off.
const IDLE: Duration = Duration::from_secs(60);
/// A download all told.
const MEDIA_WHOLE: Duration = Duration::from_secs(600);
/// Meta's quotas, per rolling minute.
const WINDOW: Duration = Duration::from_secs(60);
/// Meta counts a request when it arrives, the pacer when it leaves: a
/// minute's window is kept this much longer.
const PACER_MARGIN: Duration = Duration::from_secs(2);
const MESSAGES_PER_MINUTE: usize = 12;
const STATUSES_PER_MINUTE: usize = 12;
const UPDATES_PER_MINUTE: usize = 15;
const MEDIA_PER_MINUTE: usize = 12;
/// Sends kept in `sends.json`: a week, at most this many.
const JOURNAL_MS: i64 = 7 * 24 * 3600 * 1000;
const JOURNAL_MOST: usize = 4096;

/// Meta's error codes.
const META_AUTH: i64 = 190;
const META_PARAM: i64 = 100;
const META_CREATOR_ONLY: i64 = 131_005;
const META_POLLER_REPLACED: i64 = 1_752_041;

const AUDIO_MIMES: &[&str] = &["audio/aac", "audio/mp4", "audio/mpeg", "audio/amr", "audio/ogg"];
/// The document types WhatsApp names; any other file goes as
/// `application/octet-stream`.
const DOCUMENT_MIMES: &[&str] = &[
    "application/pdf",
    "text/plain",
    "application/msword",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.ms-excel",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.ms-powerpoint",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "application/octet-stream",
];
const EXTENSIONS: &[(&str, &str)] = &[
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("png", "image/png"),
    ("webp", "image/webp"),
    ("aac", "audio/aac"),
    ("m4a", "audio/mp4"),
    ("mp3", "audio/mpeg"),
    ("amr", "audio/amr"),
    ("ogg", "audio/ogg"),
    ("opus", "audio/ogg"),
    ("mp4", "video/mp4"),
    ("3gp", "video/3gpp"),
    ("pdf", "application/pdf"),
    ("txt", "text/plain"),
    ("doc", "application/msword"),
    ("docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    ("xls", "application/vnd.ms-excel"),
    ("xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    ("ppt", "application/vnd.ms-powerpoint"),
    ("pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
];

type Out = Arc<Mutex<std::io::Stdout>>;
/// One person's turn to be sent to.
type Turn = Arc<tokio::sync::Mutex<()>>;

fn locked<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn log(line: &str) {
    eprintln!("{line}");
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |since| since.as_millis() as i64)
}

/// A JSON-RPC error: its code, its words, and data when there is some.
#[derive(Debug)]
struct Fail {
    code: i64,
    message: String,
    data: Option<Value>,
}

fn fail(code: i64, message: impl Into<String>) -> Fail {
    Fail { code, message: message.into(), data: None }
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let plugin = Arc::new(Plugin::new(Arc::new(Mutex::new(std::io::stdout()))));
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let Ok(message) = serde_json::from_str::<Value>(&line) else { continue };
        let id = message.get("id").cloned();
        let name = message.get("method").and_then(Value::as_str).unwrap_or_default().to_owned();
        let params = message.get("params").cloned().unwrap_or(Value::Null);
        // `configure` before anything else, `stop` last; the rest at once,
        // so a slow send never holds a backfill or a download. The poller
        // stops while it is configured and starts again after.
        if name == method::CONFIGURE || name == method::STOP {
            plugin.stop_poller();
            let answer = plugin.handle(&name, params).await;
            let configured = name == method::CONFIGURE && answer.is_ok();
            plugin.answer(id, answer);
            if name == method::STOP {
                break;
            }
            if configured {
                plugin.start_poller();
            }
            continue;
        }
        let plugin = plugin.clone();
        tokio::spawn(async move {
            let answer = plugin.handle(&name, params).await;
            plugin.answer(id, answer);
        });
    }
    plugin.stop_poller();
}

// --- memory -----------------------------------------------------------------

/// A bounded set that forgets its oldest.
struct Seen {
    order: VecDeque<String>,
    set: HashSet<String>,
    most: usize,
}

impl Seen {
    fn new(most: usize) -> Seen {
        Seen { order: VecDeque::new(), set: HashSet::new(), most }
    }

    /// False when it was already there.
    fn insert(&mut self, key: &str) -> bool {
        if self.set.contains(key) {
            return false;
        }
        self.set.insert(key.to_owned());
        self.order.push_back(key.to_owned());
        while self.order.len() > self.most {
            if let Some(old) = self.order.pop_front() {
                self.set.remove(&old);
            }
        }
        true
    }
}

/// `cursor.json`: where the poll goes on from, the floor a fresh channel
/// skips what came before, and the last message of each person (a typing
/// indicator and a read receipt need one). No key, no message text.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
struct Cursor {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    next_offset: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    floor_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    last_inbound: BTreeMap<String, String>,
}

/// A JSON file read back, or its default when it is missing or unreadable
/// (an unreadable one is moved aside).
fn load_json<T: serde::de::DeserializeOwned + Default>(path: &Path, what: &str) -> T {
    match std::fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|err| {
            log(&format!("{what} is not readable ({err}); starting a new one"));
            let _ = std::fs::rename(path, path.with_extension("json.unreadable"));
            T::default()
        }),
        Err(_) => T::default(),
    }
}

/// Written whole, then moved into place; whether it was.
fn save_json(path: &Path, value: &impl Serialize, what: &str) -> bool {
    match write_whole(path, &serde_json::to_vec(value).unwrap_or_default()) {
        Ok(()) => true,
        Err(err) => {
            log(&format!("{what} could not be written: {err}"));
            false
        }
    }
}

fn write_whole(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let temporary = path.with_extension("json.tmp");
    let mut file = std::fs::File::create(&temporary)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    std::fs::rename(&temporary, path)
}

/// One idempotency key's send, or one message of it (`<key>#<n>`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Entry {
    #[serde(default)]
    id: String,
    state: SendState,
    at: i64,
}

/// `sends.json`: what each idempotency key came to.
#[derive(Default)]
struct Journal {
    path: Option<PathBuf>,
    entries: BTreeMap<String, Entry>,
}

impl Journal {
    fn load(path: PathBuf) -> Journal {
        let entries = load_json(&path, "sends.json");
        Journal { path: Some(path), entries }
    }

    fn get(&self, key: &str) -> Option<&Entry> {
        self.entries.get(key)
    }

    fn put(&mut self, key: String, id: String, state: SendState) {
        self.entries.insert(key, Entry { id, state, at: now_ms() });
        self.save();
    }

    /// Bounded, written whole, then moved into place.
    fn save(&mut self) {
        let horizon = now_ms() - JOURNAL_MS;
        self.entries.retain(|_, entry| entry.at >= horizon);
        if self.entries.len() > JOURNAL_MOST {
            let mut ages: Vec<(i64, String)> = self.entries.iter().map(|(key, entry)| (entry.at, key.clone())).collect();
            ages.sort();
            for (_, key) in ages.into_iter().take(self.entries.len() - JOURNAL_MOST) {
                self.entries.remove(&key);
            }
        }
        if let Some(path) = &self.path {
            save_json(path, &self.entries, "sends.json");
        }
    }
}

/// A rolling-minute pacer for one endpoint: a call waits for its slot
/// rather than drawing a 429.
struct Pacer {
    most: usize,
    stamps: tokio::sync::Mutex<VecDeque<Instant>>,
}

impl Pacer {
    fn new(most: usize) -> Pacer {
        Pacer { most: most.max(1), stamps: tokio::sync::Mutex::default() }
    }

    /// The window as kept: a minute's with a margin.
    fn kept(window: Duration) -> Duration {
        if window >= WINDOW {
            window + PACER_MARGIN
        } else {
            window
        }
    }

    fn forget(stamps: &mut VecDeque<Instant>, window: Duration, now: Instant) {
        while stamps.front().is_some_and(|at| *at + window <= now) {
            stamps.pop_front();
        }
    }

    /// Waits until one more call fits in the window, and counts it. Waiters
    /// go in the order they came.
    async fn take(&self, window: Duration) {
        let window = Pacer::kept(window);
        let mut stamps = self.stamps.lock().await;
        loop {
            let now = Instant::now();
            Pacer::forget(&mut stamps, window, now);
            if stamps.len() < self.most {
                stamps.push_back(now);
                return;
            }
            let free_at = stamps.front().copied().unwrap_or(now) + window;
            tokio::time::sleep_until(free_at).await;
        }
    }

    /// One more call if it fits now, else none: for what can be dropped.
    fn try_take(&self, window: Duration) -> bool {
        let window = Pacer::kept(window);
        let Ok(mut stamps) = self.stamps.try_lock() else { return false };
        let now = Instant::now();
        Pacer::forget(&mut stamps, window, now);
        if stamps.len() < self.most {
            stamps.push_back(now);
            true
        } else {
            false
        }
    }
}

struct Pacers {
    messages: Pacer,
    statuses: Pacer,
    updates: Pacer,
    media_post: Pacer,
    media_get: Pacer,
}

impl Pacers {
    fn new() -> Pacers {
        Pacers {
            messages: Pacer::new(MESSAGES_PER_MINUTE),
            statuses: Pacer::new(STATUSES_PER_MINUTE),
            updates: Pacer::new(UPDATES_PER_MINUTE),
            media_post: Pacer::new(MEDIA_PER_MINUTE),
            media_get: Pacer::new(MEDIA_PER_MINUTE),
        }
    }
}

#[derive(Clone)]
struct Config {
    base: String,
    key: String,
    /// A request's answer.
    wait: Duration,
    /// How long WhatsApp is asked to hold a poll, in seconds.
    hold: u64,
    retry: Duration,
    /// The pacers' window: a minute, shorter only in tests.
    window: Duration,
}

impl Default for Config {
    fn default() -> Config {
        Config { base: WHATSAPP.into(), key: String::new(), wait: WAIT, hold: POLL_HOLD_S, retry: RETRY_FIRST, window: WINDOW }
    }
}

struct Memory {
    seen: Seen,
    cursor: Cursor,
    /// The last messages in, oldest first, for `backfill`.
    recent: VecDeque<Received>,
    dir: Option<PathBuf>,
    health: Health,
}

// --- the plugin -------------------------------------------------------------

struct Plugin {
    config: Mutex<Arc<Config>>,
    memory: Mutex<Memory>,
    journal: tokio::sync::Mutex<Journal>,
    out: Out,
    poller: Mutex<Option<JoinHandle<()>>>,
    pacers: Pacers,
    /// One send at a time to each person.
    recipients: Mutex<HashMap<String, Turn>>,
    saving: Mutex<()>,
    /// Configured only to check the key: nothing polled, kept or sent.
    check_only: AtomicBool,
}

/// The longest a health's reason is, in characters.
const REASON_MOST: usize = 240;

/// What a trouble is, beside its words: its kind (`ERROR_KINDS`), the raw
/// words behind it, when to try again, and the settings it is with.
#[derive(Default)]
struct Trouble {
    error_kind: Option<&'static str>,
    detail: Option<String>,
    retry_after_ms: Option<u64>,
    invalid: Vec<String>,
}

impl Trouble {
    fn of(kind: &'static str) -> Trouble {
        Trouble { error_kind: Some(kind), ..Trouble::default() }
    }
}

/// What a poll came to.
#[derive(Debug)]
enum PollErr {
    /// The key was refused; what WhatsApp said, its code among it.
    Auth(String),
    /// Another poller took over (409).
    Replaced,
    /// 429, and how long WhatsApp asked to wait, if it said.
    RateLimited(Option<Duration>),
    /// The line: WhatsApp could not be reached, or did not answer in time.
    Net(String),
    Other(String),
}

/// Which of WhatsApp's endpoints answered: the same code means different
/// things on each.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Endpoint {
    /// `GET /media/{id}`.
    MediaGet,
    /// `POST /messages`, `/statuses`, `/media`.
    Post,
}

/// What WhatsApp's answer to `GET /updates` held.
#[derive(Debug, Default)]
struct Updates {
    messages: Vec<Inbound>,
    statuses: Vec<(Status, Option<i64>)>,
    next_offset: Option<i64>,
}

#[derive(Debug)]
struct Inbound {
    received: Received,
    /// A reaction is never the message a typing indicator answers.
    reaction: bool,
}

/// One message (or signal) of a send, in order.
#[derive(Debug, PartialEq)]
enum Unit {
    /// `POST /statuses` on a message: read, with typing shown when asked.
    /// Typing alone is cosmetic, and dropped when the window is full; a
    /// read receipt waits for its slot.
    Signal { wamid: String, typing: bool, read: bool },
    Text(String),
    Media(Media),
}

#[derive(Debug, PartialEq)]
struct Media {
    /// WhatsApp's type: `image`, `sticker`, `audio`, `video`, `document`.
    kind: &'static str,
    source: Source,
    /// The type it is uploaded as.
    mime: String,
    /// Its name, for the upload.
    name: String,
    /// Its name as a document shows it.
    filename: Option<String>,
    caption: Option<String>,
}

#[derive(Debug, PartialEq)]
enum Source {
    Path(PathBuf),
    Data(Vec<u8>),
}

/// What one post of a message came to.
enum Posted {
    Accepted(String),
    Uncertain(String),
    Failed(Fail),
}

impl Plugin {
    fn new(out: Out) -> Plugin {
        Plugin {
            config: Mutex::new(Arc::new(Config::default())),
            memory: Mutex::new(Memory {
                seen: Seen::new(SEEN_MOST),
                cursor: Cursor::default(),
                recent: VecDeque::new(),
                dir: None,
                health: Health::of(HealthState::NeedsSetup, Some("not configured yet".into())),
            }),
            journal: tokio::sync::Mutex::default(),
            out,
            poller: Mutex::default(),
            pacers: Pacers::new(),
            recipients: Mutex::default(),
            saving: Mutex::new(()),
            check_only: AtomicBool::new(false),
        }
    }

    fn config(&self) -> Arc<Config> {
        locked(&self.config).clone()
    }

    fn say(&self, message: Value) {
        let mut out = locked(&self.out);
        let _ = writeln!(out, "{message}");
        let _ = out.flush();
    }

    fn notify(&self, name: &str, params: impl Serialize) {
        match serde_json::to_value(params) {
            Ok(params) => self.say(json!({ "jsonrpc": "2.0", "method": name, "params": params })),
            Err(err) => log(&format!("a {name} could not be written: {err}")),
        }
    }

    fn answer(&self, id: Option<Value>, answer: Result<Value, Fail>) {
        let Some(id) = id else { return };
        match answer {
            Ok(result) => self.say(json!({ "jsonrpc": "2.0", "id": id, "result": result })),
            Err(Fail { code, message, data }) => {
                let mut error = json!({ "code": code, "message": message });
                if let Some(data) = data {
                    error["data"] = data;
                }
                self.say(json!({ "jsonrpc": "2.0", "id": id, "error": error }));
            }
        }
    }

    async fn handle(&self, name: &str, params: Value) -> Result<Value, Fail> {
        match name {
            method::CONFIGURE => self.configure(parsed(params)?).await,
            method::HEALTH => Ok(serde_json::to_value(locked(&self.memory).health.clone()).unwrap_or_default()),
            method::SEND => self.send(parsed(params)?).await,
            method::RESOLVE => {
                let address: Target = parsed(params.get("address").cloned().unwrap_or(Value::Null))?;
                Ok(resolve(&address))
            }
            method::FETCH_MEDIA => self.fetch_media(parsed(params)?).await,
            method::BACKFILL => Ok(self.backfill(&parsed(params)?)),
            method::STOP => {
                self.save_memory();
                Ok(json!({}))
            }
            _ => Err(fail(code::NOT_SUPPORTED, format!("`{name}` is not something this plugin does"))),
        }
    }

    /// How it is now; passed on when it changed. Only the poll and the
    /// key's check at `configure` change it: a refused send says why in its
    /// own answer.
    fn set_health(&self, state: HealthState, reason: Option<String>) {
        self.set_trouble(state, reason, Trouble::default());
    }

    /// How it is, with what the trouble is: the reason plain and short.
    fn set_trouble(&self, state: HealthState, reason: Option<String>, trouble: Trouble) {
        let mut health = Health::of(state, reason.map(|reason| reason.chars().take(REASON_MOST).collect()));
        health.error_kind = trouble.error_kind.map(str::to_owned);
        health.detail = trouble.detail;
        health.retry_after_ms = trouble.retry_after_ms;
        health.invalid = trouble.invalid;
        let changed = {
            let mut memory = locked(&self.memory);
            let changed = memory.health != health;
            memory.health = health.clone();
            changed
        };
        if changed {
            self.notify(method::HEALTH_CHANGED, health);
        }
    }

    async fn configure(&self, configure: Configure) -> Result<Value, Fail> {
        let secret = configure.secrets.get("api_key").and_then(Value::as_str).unwrap_or_default().trim().to_owned();
        let setting = |name: &str| configure.settings.get(name).and_then(Value::as_str).map(str::trim).filter(|value| !value.is_empty()).map(str::to_owned);
        // A test may shorten the waits, the hold and the pacers' window;
        // none is a member's setting, and each is held within bounds.
        let number = |name: &str| configure.settings.get(name).and_then(|value| value.as_u64().or_else(|| value.as_str().and_then(|text| text.parse().ok())));
        let ms = |name: &str, or: Duration, least: u64, most: u64| number(name).map_or(or, |ms| Duration::from_millis(ms.clamp(least, most)));
        let config = Config {
            base: setting("base_url").unwrap_or_else(|| WHATSAPP.to_owned()).trim_end_matches('/').to_owned(),
            key: secret,
            wait: ms("timeout_ms", WAIT, 100, 60_000),
            hold: number("poll_hold_s").map_or(POLL_HOLD_S, |hold| hold.min(25)),
            retry: ms("retry_ms", RETRY_FIRST, 10, 60_000),
            window: ms("rate_window_ms", WINDOW, 50, 300_000),
        };
        let base = parse(&config.base).map_err(|why| fail(code::INVALID_PARAMS, format!("base_url: {why}")))?;
        if !base.https && !is_loopback(&base.host) {
            return Err(fail(code::INVALID_PARAMS, "base_url must be https:// (plain http only on this machine)"));
        }
        if config.key.contains(|c: char| c.is_control()) {
            return Err(fail(code::INVALID_PARAMS, "the API key is not one line"));
        }
        let key_set = !config.key.is_empty();
        *locked(&self.config) = Arc::new(config.clone());
        self.check_only.store(configure.check_only, Ordering::Relaxed);
        if configure.check_only {
            // Only the key tried: nothing read or written, no poll after.
            if !key_set {
                let trouble = Trouble { invalid: vec!["api_key".into()], ..Trouble::of("missing_fields") };
                self.set_trouble(HealthState::NeedsSetup, Some("the WhatsApp Agent API key is not set".into()), trouble);
                return Ok(json!({}));
            }
            match self.probe(&config).await {
                Ok(()) => self.set_health(HealthState::Ok, None),
                Err(why) => {
                    let (state, reason, trouble) = trouble_of(&why);
                    // A check that could not reach WhatsApp is a failure,
                    // not a running channel's passing trouble.
                    let state = if state == HealthState::Degraded && matches!(why, PollErr::Net(_) | PollErr::Other(_)) { HealthState::Failing } else { state };
                    self.set_trouble(state, Some(reason), trouble);
                }
            }
            return Ok(json!({}));
        }
        if !configure.data_dir.is_empty() {
            let dir = PathBuf::from(&configure.data_dir);
            let _ = std::fs::create_dir_all(&dir);
            *self.journal.lock().await = Journal::load(dir.join("sends.json"));
            let mut memory = locked(&self.memory);
            if memory.dir.as_ref() != Some(&dir) {
                memory.cursor = load_json(&dir.join("cursor.json"), "cursor.json");
                let recent: Vec<Received> = load_json(&dir.join("recent.json"), "recent.json");
                memory.recent = recent.into_iter().rev().take(RECENT_MOST).rev().collect();
                let ids: Vec<String> = memory.recent.iter().filter_map(|received| received.id.clone()).collect();
                for id in ids {
                    memory.seen.insert(&id);
                }
                memory.dir = Some(dir);
            }
        }
        // A fresh channel takes nothing from before it was made.
        {
            let mut memory = locked(&self.memory);
            if memory.cursor.next_offset.is_none() && memory.cursor.floor_ms.is_none() {
                memory.cursor.floor_ms = Some(now_ms() - FLOOR_SKEW_MS);
            }
        }
        self.save_memory();
        if !key_set {
            self.set_health(HealthState::NeedsSetup, Some("the WhatsApp Agent API key is not set".into()));
            return Ok(json!({}));
        }
        match self.probe(&config).await {
            Ok(()) => self.set_health(HealthState::Ok, None),
            Err(why) => self.poll_failed(&why),
        }
        Ok(json!({}))
    }

    /// The key tried, and nothing more: with no offset and no hold
    /// WhatsApp answers 204 at its head, and confirms nothing. Within
    /// PROBE_WAIT all told.
    async fn probe(&self, config: &Config) -> Result<(), PollErr> {
        let probing = Config { wait: config.wait.min(PROBE_WAIT), ..config.clone() };
        self.pacers.updates.take(config.window).await;
        match tokio::time::timeout(PROBE_WAIT, updates(&probing, "/updates?limit=1&timeout=0", probing.wait)).await {
            Ok(probed) => probed.map(|_| ()),
            Err(_) => Err(PollErr::Net(format!("WhatsApp did not answer within {} s", PROBE_WAIT.as_secs()))),
        }
    }

    // --- in -----------------------------------------------------------------

    fn start_poller(self: &Arc<Self>) {
        if self.config().key.is_empty() || self.check_only.load(Ordering::Relaxed) {
            return;
        }
        let task = tokio::spawn(self.clone().poll_loop());
        if let Some(old) = locked(&self.poller).replace(task) {
            old.abort();
        }
    }

    fn stop_poller(&self) {
        if let Some(task) = locked(&self.poller).take() {
            task.abort();
            self.save_memory();
        }
    }

    /// `recent.json`, then `cursor.json` only once `recent.json` is
    /// written, each written whole: the kept offset never gets ahead of
    /// the ring `seen` is rebuilt from on load, so a message kept whose
    /// offset was not yet kept comes again after a crash and is known by
    /// its id. Every save rewrites both, so a failed one is tried again by
    /// the next.
    fn save_memory(&self) {
        let _saving = locked(&self.saving);
        let (dir, cursor, recent) = {
            let memory = locked(&self.memory);
            (memory.dir.clone(), memory.cursor.clone(), memory.recent.iter().cloned().collect::<Vec<_>>())
        };
        if let Some(dir) = dir {
            if save_json(&dir.join("recent.json"), &recent, "recent.json") {
                save_json(&dir.join("cursor.json"), &cursor, "cursor.json");
            }
        }
    }

    /// The long poll, kept going: after a refusal or a lost connection it
    /// asks again from the same offset after a growing, jittered wait (or
    /// as long as WhatsApp asked, when it said).
    async fn poll_loop(self: Arc<Self>) {
        let config = self.config();
        let mut wait = config.retry;
        loop {
            self.pacers.updates.take(config.window).await;
            let started = Instant::now();
            let asked = match self.poll_once(&config).await {
                Ok(count) => {
                    self.set_health(HealthState::Ok, None);
                    wait = config.retry;
                    if count == 0 && started.elapsed() < POLL_GAP {
                        tokio::time::sleep(POLL_GAP).await;
                    }
                    continue;
                }
                Err(why) => {
                    self.poll_failed(&why);
                    match why {
                        PollErr::RateLimited(asked) => asked,
                        _ => None,
                    }
                }
            };
            tokio::time::sleep(jittered(wait).max(asked.unwrap_or_default())).await;
            wait = (wait * 2).min(RETRY_MOST.max(config.retry));
        }
    }

    fn poll_failed(&self, why: &PollErr) {
        let (state, reason, trouble) = trouble_of(why);
        self.set_trouble(state, Some(reason), trouble);
    }

    /// One `GET /updates` from the kept offset (0 until WhatsApp gives
    /// one), what it held passed on, and the offset kept after. The count
    /// of what it held.
    async fn poll_once(&self, config: &Config) -> Result<usize, PollErr> {
        let (offset, floor) = {
            let memory = locked(&self.memory);
            (memory.cursor.next_offset.unwrap_or(0), memory.cursor.floor_ms)
        };
        let path = format!("/updates?offset={offset}&limit={POLL_LIMIT}&timeout={}", config.hold);
        let wait = Duration::from_secs(config.hold) + POLL_SLACK.max(config.wait);
        let Some(said) = updates(config, &path, wait).await? else { return Ok(0) };
        let read = read_updates(&said);
        let count = read.messages.len() + read.statuses.len();
        let new = |at: Option<i64>| floor.is_none_or(|floor| at.is_none_or(|at| at >= floor));
        for (status, at) in read.statuses {
            if new(at) {
                self.notify(method::STATUS, status);
            }
        }
        for inbound in read.messages {
            // Kept from before the channel was made: skipped, never seen.
            if !new(Some(inbound.received.at)) {
                continue;
            }
            if let Some(received) = self.take(inbound) {
                self.notify(method::RECEIVED, received);
            }
        }
        if let Some(next) = read.next_offset {
            let mut memory = locked(&self.memory);
            if memory.cursor.next_offset.is_none_or(|kept| next > kept) {
                memory.cursor.next_offset = Some(next);
            }
        }
        self.save_memory();
        Ok(count)
    }

    /// A message passed on once: the first time its id is seen. It is kept
    /// for `backfill`, and its sender's last message for typing and read
    /// receipts.
    fn take(&self, inbound: Inbound) -> Option<Received> {
        let Inbound { received, reaction } = inbound;
        let mut memory = locked(&self.memory);
        if let Some(id) = received.id.as_deref() {
            if !memory.seen.insert(id) {
                return None;
            }
            if !reaction {
                let from = received.from.address.clone();
                memory.cursor.last_inbound.remove(&from);
                if memory.cursor.last_inbound.len() >= LAST_MOST {
                    memory.cursor.last_inbound.clear();
                }
                memory.cursor.last_inbound.insert(from, id.to_owned());
            }
        }
        memory.recent.push_back(received.clone());
        while memory.recent.len() > RECENT_MOST {
            memory.recent.pop_front();
        }
        Some(received)
    }

    /// What came in since `since`, from the messages kept. The poll's
    /// durable offset already leaves no gap for 30 days, so WhatsApp is
    /// never paged again for it.
    fn backfill(&self, backfill: &Backfill) -> Value {
        let received: Vec<Received> = locked(&self.memory).recent.iter().filter(|received| received.at >= backfill.since).cloned().collect();
        json!({ "received": received })
    }

    // --- files in -------------------------------------------------------------

    /// A file fetched into the host's staging file, within [`MEDIA_WHOLE`]
    /// all told; what was written of one cut off is removed.
    async fn fetch_media(&self, fetch: FetchMedia) -> Result<Value, Fail> {
        let dest = PathBuf::from(&fetch.dest);
        let done = match tokio::time::timeout(MEDIA_WHOLE, self.fetch_media_once(&fetch)).await {
            Ok(done) => done,
            Err(_) => Err(fail(code::PROVIDER, format!("the download took longer than {} s", MEDIA_WHOLE.as_secs()))),
        };
        if done.is_err() && std::fs::symlink_metadata(&dest).is_ok_and(|meta| meta.file_type().is_file()) {
            let _ = std::fs::remove_file(&dest);
        }
        done
    }

    async fn fetch_media_once(&self, fetch: &FetchMedia) -> Result<Value, Fail> {
        let config = self.config();
        let dest = PathBuf::from(&fetch.dest);
        match std::fs::symlink_metadata(&dest) {
            Ok(meta) if !meta.file_type().is_file() => return Err(fail(code::INVALID_PARAMS, format!("{} is not a plain file", dest.display()))),
            Ok(_) => {}
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => return Err(fail(code::PROVIDER, format!("{}: {err}", dest.display()))),
        }
        let (media_id, inbound_sha) = decode_media_ref(&fetch.media_ref).map_err(|why| fail(code::INVALID_PARAMS, why))?;
        // Hop one: where the file is, how big, and its digest.
        self.pacers.media_get.take(config.window).await;
        let (status, headers, said) = api(&config, "GET", &format!("/media/{media_id}"), None).await.map_err(|net| fail(code::PROVIDER, format!("the file's details could not be fetched: {}", net.words())))?;
        if !(200..300).contains(&status) {
            return Err(refusal(status, &headers, &said, Endpoint::MediaGet));
        }
        let url = said.get("url").and_then(Value::as_str).unwrap_or_default().to_owned();
        let mime = said.get("mime_type").and_then(Value::as_str).map(|mime| mime.trim().to_ascii_lowercase()).filter(|mime| !mime.is_empty());
        let meta_sha = said.get("sha256").and_then(Value::as_str).map(|hex| hex.trim().to_ascii_lowercase()).filter(|hex| !hex.is_empty());
        let file_size = said.get("file_size").and_then(|size| size.as_u64().or_else(|| size.as_str().and_then(|text| text.trim().parse().ok())));
        if let Some(size) = file_size.filter(|size| *size > fetch.max_bytes) {
            return Err(fail(code::REFUSED, format!("the file is {size} bytes, over the {} allowed", fetch.max_bytes)));
        }
        let target = parse(&url).map_err(|why| fail(code::PROVIDER, format!("WhatsApp gave no usable address for the file: {why}")))?;
        if !download_allowed(&config, &target) {
            return Err(fail(code::PROVIDER, "WhatsApp gave an address for the file that is not its own"));
        }
        // Hop two: the bytes, with the key, through the proxy. A redirect
        // is never followed: the key goes nowhere else.
        let auth = format!("Bearer {}", config.key);
        let response = request("GET", &url, &[("authorization", auth.as_str())], empty(), None, config.wait).await.map_err(|net| fail(code::PROVIDER, format!("the file could not be fetched: {}", net.words())))?;
        let status = response.status().as_u16();
        if !(200..300).contains(&status) {
            let why = match status {
                404 | 410 => format!("the file is gone ({status})"),
                300..=399 => format!("the file's address redirected ({status}), which is never followed"),
                _ => format!("the file's address answered {status}"),
            };
            return Err(fail(code::PROVIDER, why));
        }
        let mime = mime.or_else(|| response.headers().get("content-type").and_then(|value| value.to_str().ok()).and_then(|value| value.split(';').next()).map(|value| value.trim().to_ascii_lowercase()).filter(|value| !value.is_empty()));
        let mut file = open_dest(&dest).map_err(|why| fail(code::PROVIDER, why))?;
        let mut body = response.into_body();
        let mut size: u64 = 0;
        let mut hasher = sha2::Sha256::new();
        loop {
            let frame = match tokio::time::timeout(IDLE, body.frame()).await {
                Err(_) => return Err(fail(code::PROVIDER, "the download stalled")),
                Ok(None) => break,
                Ok(Some(Err(err))) => return Err(fail(code::PROVIDER, format!("the download broke off: {err}"))),
                Ok(Some(Ok(frame))) => frame,
            };
            let Ok(data) = frame.into_data() else { continue };
            size += data.len() as u64;
            if size > fetch.max_bytes {
                return Err(fail(code::PROVIDER, format!("media integrity check failed: the file is over the {} bytes allowed", fetch.max_bytes)));
            }
            hasher.update(&data);
            // Local disk, a frame at a time (tokio's fs is not in this build).
            file.write_all(&data).map_err(|err| fail(code::PROVIDER, format!("{}: {err}", dest.display())))?;
        }
        file.flush().map_err(|err| fail(code::PROVIDER, format!("{}: {err}", dest.display())))?;
        drop(file);
        let digest = hasher.finalize();
        let hex = pill_plugin::hex(&digest);
        let meta_ok = meta_sha.as_deref().is_none_or(|want| want == hex);
        let inbound_ok = inbound_sha.as_deref().is_none_or(|want| pill_plugin::base64_decode(want).is_ok_and(|want| pill_plugin::same(&want, &digest)));
        let size_ok = file_size.is_none_or(|want| want == size);
        if !(meta_ok && inbound_ok && size_ok) {
            return Err(fail(code::PROVIDER, "media integrity check failed"));
        }
        Ok(json!({ "size": size, "mime": mime }))
    }

    // --- out ----------------------------------------------------------------

    fn recipient(&self, to: &str) -> Turn {
        let mut recipients = locked(&self.recipients);
        if recipients.len() > 1024 {
            recipients.retain(|_, lock| Arc::strong_count(lock) > 1);
        }
        recipients.entry(to.to_owned()).or_default().clone()
    }

    async fn send(&self, send: Send) -> Result<Value, Fail> {
        let config = self.config();
        if config.key.is_empty() {
            return Err(fail(code::AUTH_FAILED, "the WhatsApp Agent API key is not set"));
        }
        if send.to.kind != Address::UserId || !user_id_ok(&send.to.address) {
            return Err(fail(code::INVALID_PARAMS, "a WhatsApp agent sends to a user:<id> address only"));
        }
        let to = send.to.address.clone();
        // One send at a time to a person, the idempotency key looked up
        // within it: a second copy of a send waits for the first's outcome.
        let lock = self.recipient(&to);
        let _one_at_a_time = lock.lock().await;
        let key = send.idempotency_key.clone().filter(|key| !key.trim().is_empty());
        if let Some(key) = &key {
            if let Some(entry) = self.journal.lock().await.get(key).cloned() {
                return Ok(sent(&entry.id, entry.state));
            }
        }
        let last = locked(&self.memory).cursor.last_inbound.get(&to).cloned();
        let units = plan(&send, last.as_deref())?;
        let mut threaded = send.reply_to.clone().filter(|id| !id.trim().is_empty());
        let mut last_id = String::new();
        // Messages are numbered alone (`<key>#<n>`): signals come and go
        // with what came in, and never shift a message's number.
        let mut n = 0;
        for unit in &units {
            let (wamid, typing, read) = match unit {
                Unit::Signal { wamid, typing, read } => (wamid, *typing, *read),
                Unit::Text(_) | Unit::Media(_) => {
                    let sub = key.as_ref().map(|key| format!("{key}#{n}"));
                    n += 1;
                    if let Some(sub) = &sub {
                        let done = self.journal.lock().await.get(sub).cloned();
                        match done {
                            Some(Entry { id, state: SendState::Accepted, .. }) => {
                                threaded = None;
                                last_id = id;
                                continue;
                            }
                            // Final: the Agent API keeps no history to look in.
                            Some(Entry { state: SendState::Uncertain, .. }) => return Ok(sent("", SendState::Uncertain)),
                            None => {}
                        }
                    }
                    let mut payload = match unit {
                        Unit::Text(body) => {
                            let preview = body.contains("http://") || body.contains("https://");
                            json!({ "messaging_product": "whatsapp", "to": to, "type": "text", "text": { "body": body, "preview_url": preview } })
                        }
                        Unit::Media(media) => {
                            let media_id = self.upload(&config, media).await?;
                            let mut object = json!({ "id": media_id });
                            if let Some(caption) = &media.caption {
                                object["caption"] = json!(caption);
                            }
                            if let Some(name) = &media.filename {
                                object["filename"] = json!(name);
                            }
                            let mut payload = json!({ "messaging_product": "whatsapp", "to": to, "type": media.kind });
                            payload[media.kind] = object;
                            payload
                        }
                        Unit::Signal { .. } => continue,
                    };
                    if let Some(id) = threaded.take() {
                        payload["context"] = json!({ "message_id": id });
                    }
                    last_id = self.message(&config, payload, key.as_deref(), sub).await?;
                    if last_id.is_empty() {
                        // Uncertain: nothing after it is sent.
                        return Ok(sent("", SendState::Uncertain));
                    }
                    continue;
                }
            };
            self.signal(&config, wamid, typing, read).await?;
        }
        if let Some(key) = key {
            if !last_id.is_empty() {
                self.journal.lock().await.put(key, last_id.clone(), SendState::Accepted);
            }
        }
        Ok(sent(&last_id, SendState::Accepted))
    }

    /// One message posted: its `wamid`, or an empty id when it may or may
    /// not have landed (kept so, under its key, and never sent blind again).
    async fn message(&self, config: &Config, payload: Value, key: Option<&str>, sub: Option<String>) -> Result<String, Fail> {
        self.pacers.messages.take(config.window).await;
        match post_message(config, &payload).await {
            Posted::Accepted(id) => {
                if let Some(sub) = sub {
                    self.journal.lock().await.put(sub, id.clone(), SendState::Accepted);
                }
                Ok(id)
            }
            Posted::Uncertain(why) => {
                log(&format!("a message may or may not have landed: {why}"));
                let mut journal = self.journal.lock().await;
                if let Some(sub) = sub {
                    journal.put(sub, String::new(), SendState::Uncertain);
                }
                if let Some(key) = key {
                    journal.put(key.to_owned(), String::new(), SendState::Uncertain);
                }
                Ok(String::new())
            }
            Posted::Failed(failed) => Err(failed),
        }
    }

    /// A read receipt, typing with it when asked. Typing alone is dropped
    /// when the window is full, rather than hold the next real message.
    async fn signal(&self, config: &Config, wamid: &str, typing: bool, read: bool) -> Result<(), Fail> {
        if read {
            self.pacers.statuses.take(config.window).await;
        } else if !self.pacers.statuses.try_take(config.window) {
            log("typing not shown: the statuses window is full");
            return Ok(());
        }
        let mut payload = json!({ "messaging_product": "whatsapp", "status": "read", "message_id": wamid });
        if typing {
            payload["typing_indicator"] = json!({ "type": "text" });
        }
        match api(config, "POST", "/statuses", Some(payload)).await {
            Ok((status, _, _)) if (200..300).contains(&status) => Ok(()),
            Ok((status, headers, said)) => Err(refusal(status, &headers, &said, Endpoint::Post)),
            Err(net) => Err(fail(code::PROVIDER, format!("WhatsApp could not be reached: {}", net.words()))),
        }
    }

    /// Uploads a file; its media id.
    async fn upload(&self, config: &Config, media: &Media) -> Result<String, Fail> {
        let boundary = format!("pill-{}", &pill_plugin::hex(&sha2::Sha256::digest(format!("{}:{}", now_ms(), std::process::id()).as_bytes()))[..32]);
        let mime = header_mime(&media.mime);
        let head = Bytes::from(format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"messaging_product\"\r\n\r\nwhatsapp\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"type\"\r\n\r\n{mime}\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{file}\"\r\nContent-Type: {mime}\r\n\r\n",
            file = filename(&media.name)
        ));
        let tail = Bytes::from(format!("\r\n--{boundary}--\r\n"));
        let (body, length) = match &media.source {
            Source::Data(bytes) => {
                let length = (head.len() + bytes.len() + tail.len()) as u64;
                let mut whole = Vec::with_capacity(length as usize);
                whole.extend_from_slice(&head);
                whole.extend_from_slice(bytes);
                whole.extend_from_slice(&tail);
                (Full::new(Bytes::from(whole)).map_err(|never| match never {}).boxed(), length)
            }
            Source::Path(path) => {
                let meta = std::fs::symlink_metadata(path).map_err(|err| fail(code::INVALID_PARAMS, format!("{}: {err}", path.display())))?;
                if !meta.file_type().is_file() {
                    return Err(fail(code::INVALID_PARAMS, format!("{} is not a plain file", path.display())));
                }
                let file = std::fs::File::open(path).map_err(|err| fail(code::INVALID_PARAMS, format!("{}: {err}", path.display())))?;
                let body = FileBody { head: Some(head), file: Some(file), left: meta.len(), tail: Some(tail), buf: vec![0; 64 << 10] };
                let length = body.size_hint().exact().unwrap_or_default();
                (body.boxed(), length)
            }
        };
        self.pacers.media_post.take(config.window).await;
        let wait = config.wait + Duration::from_secs(length >> 20);
        let content_type = format!("multipart/form-data; boundary={boundary}");
        let auth = format!("Bearer {}", config.key);
        let headers = [("content-type", content_type.as_str()), ("authorization", auth.as_str())];
        let url = format!("{}/media", config.base);
        let answer = async {
            let response = request("POST", &url, &headers, body, Some(length), wait).await?;
            let status = response.status().as_u16();
            let headers = response.headers().clone();
            let said = read_json(response.into_body(), config.wait).await?;
            Ok::<_, Net>((status, headers, said))
        };
        let (status, headers, said) = answer.await.map_err(|net| fail(code::PROVIDER, format!("the file could not be uploaded to WhatsApp: {}", net.words())))?;
        if !(200..300).contains(&status) {
            return Err(refusal(status, &headers, &said, Endpoint::Post));
        }
        said.get("id").and_then(Value::as_str).filter(|id| !id.is_empty()).map(str::to_owned).ok_or_else(|| fail(code::PROVIDER, "WhatsApp took the file and gave no media id"))
    }
}

async fn post_message(config: &Config, payload: &Value) -> Posted {
    match api(config, "POST", "/messages", Some(payload.clone())).await {
        Ok((status, _, said)) if (200..300).contains(&status) => match said.pointer("/messages/0/id").and_then(Value::as_str).filter(|id| !id.is_empty()) {
            Some(id) => Posted::Accepted(id.to_owned()),
            None => Posted::Uncertain("WhatsApp took it and gave no message id".into()),
        },
        // A server error after the request went out: it may have landed.
        Ok((status, _, said)) if status >= 500 && status != 503 => Posted::Uncertain(format!("WhatsApp answered {status}: {}", words(&said))),
        Ok((status, headers, said)) => Posted::Failed(refusal(status, &headers, &said, Endpoint::Post)),
        Err(Net::NotSent(why)) => Posted::Failed(fail(code::PROVIDER, format!("WhatsApp could not be reached: {why}"))),
        Err(Net::Uncertain(why)) => Posted::Uncertain(why),
    }
}

fn parsed<T: serde::de::DeserializeOwned>(params: Value) -> Result<T, Fail> {
    serde_json::from_value(params).map_err(|err| fail(code::INVALID_PARAMS, err.to_string()))
}

fn sent(id: &str, state: SendState) -> Value {
    json!({ "id": id, "state": state })
}

/// Any well-formed `user:<id>`: the host keeps a self-only channel to the
/// member's own address, and WhatsApp refuses anyone but the creator.
fn resolve(address: &Target) -> Value {
    if address.kind == Address::UserId && user_id_ok(&address.address) {
        json!({ "reachable": true })
    } else {
        json!({ "reachable": false, "reason": "a WhatsApp agent reaches a user:<id> address only" })
    }
}

/// A refused key, in plain words: Meta's code is kept out (`auth_detail`).
const AUTH_WORDS: &str = "Invalid or revoked WhatsApp Agent API key: create the agent's key again in WhatsApp (Settings > Agents > Chat info)";

/// What WhatsApp said refusing the key, its status and Meta's code among it:
/// the raw words behind `AUTH_WORDS`, for `detail`.
fn auth_detail(status: u16, said: &Value) -> String {
    match meta_code(said) {
        Some(code) => format!("WhatsApp answered {status} ({code}): {}", words(said)),
        None => format!("WhatsApp answered {status}: {}", words(said)),
    }
}

/// A refused key as a refused call's message, which carries the provider's
/// code like WhatsApp's other refusals do.
fn auth_words(said: &Value) -> String {
    match meta_code(said) {
        Some(code) => format!("{AUTH_WORDS} ({code})"),
        None => AUTH_WORDS.to_owned(),
    }
}

/// A `user:<id>` address.
fn user_id_ok(address: &str) -> bool {
    address.strip_prefix("user:").is_some_and(|id| (1..=128).contains(&id.len()) && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b':' | b'-')))
}

fn is_loopback(host: &str) -> bool {
    matches!(host.to_ascii_lowercase().as_str(), "127.0.0.1" | "localhost" | "[::1]" | "::1")
}

/// `GET /updates`: its body on a 200, none on a 204. Here alone a 400 with
/// code 100 is the key (it has no other cause on this endpoint).
async fn updates(config: &Config, path: &str, wait: Duration) -> Result<Option<Value>, PollErr> {
    let waiting = Config { wait, ..config.clone() };
    let (status, headers, said) = api(&waiting, "GET", path, None).await.map_err(|net| PollErr::Net(net.words().to_owned()))?;
    if status == 204 || ((200..300).contains(&status) && said.is_null()) {
        return Ok(None);
    }
    match status {
        200..=299 => Ok(Some(said)),
        401 | 403 => Err(PollErr::Auth(auth_detail(status, &said))),
        400 if matches!(meta_code(&said), Some(META_AUTH | META_PARAM)) => Err(PollErr::Auth(auth_detail(status, &said))),
        409 => Err(PollErr::Replaced),
        429 => Err(PollErr::RateLimited(retry_after(&headers))),
        _ if meta_code(&said) == Some(META_POLLER_REPLACED) => Err(PollErr::Replaced),
        _ => Err(PollErr::Other(format!("WhatsApp answered {status}: {}", words(&said)))),
    }
}

/// How a failed poll (or the key's check) leaves the channel: its state,
/// plain words, and what the trouble is.
fn trouble_of(why: &PollErr) -> (HealthState, String, Trouble) {
    match why {
        PollErr::Auth(said) => (HealthState::NeedsSetup, AUTH_WORDS.into(), Trouble { detail: Some(said.clone()), invalid: vec!["api_key".into()], ..Trouble::of("auth_failed") }),
        PollErr::Replaced => (HealthState::Degraded, "another program is reading this WhatsApp agent's messages; polling again shortly".into(), Trouble { detail: Some("WhatsApp answered 409: another poller replaced this connection".into()), ..Trouble::of("conflict_in_use") }),
        PollErr::RateLimited(asked) => {
            let trouble = Trouble { retry_after_ms: asked.map(|wait| wait.as_millis() as u64), detail: Some("WhatsApp answered 429".into()), ..Trouble::of("rate_limited") };
            (HealthState::Degraded, "WhatsApp asked to slow down; polling again shortly".into(), trouble)
        }
        PollErr::Net(words) => (HealthState::Degraded, "WhatsApp could not be reached; trying again shortly".into(), Trouble { detail: Some(words.clone()), ..Trouble::of("unreachable") }),
        PollErr::Other(words) => (HealthState::Degraded, "WhatsApp answered with an error; polling again shortly".into(), Trouble { detail: Some(words.clone()), ..Trouble::of("provider_error") }),
    }
}

/// `Retry-After` in seconds, at most a minute.
fn retry_after(headers: &HeaderMap) -> Option<Duration> {
    let seconds = headers.get("retry-after").and_then(|value| value.to_str().ok()).and_then(|value| value.trim().parse::<f64>().ok()).filter(|seconds| seconds.is_finite() && *seconds >= 0.0)?;
    Some(Duration::from_millis((seconds.min(60.0) * 1000.0) as u64))
}

// --- reading what came in -----------------------------------------------------

/// Everything a `GET /updates` answer held, in order.
fn read_updates(said: &Value) -> Updates {
    let mut read = Updates { next_offset: said.get("next_offset").and_then(|next| next.as_i64().or_else(|| next.as_str().and_then(|text| text.trim().parse().ok()))), ..Updates::default() };
    let entries = said.get("entry").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    for entry in entries {
        let changes = entry.get("changes").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
        for change in changes {
            let Some(value) = change.get("value") else { continue };
            let contacts = value.get("contacts").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
            for message in value.get("messages").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default() {
                match read_message(message, contacts) {
                    Some(inbound) => read.messages.push(inbound),
                    None => log("a message with no id or sender was not taken"),
                }
            }
            for row in value.get("statuses").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default() {
                if let Some(status) = read_status(row) {
                    read.statuses.push((status, seconds_ms(row.get("timestamp"))));
                }
            }
        }
    }
    read
}

fn text_of(row: &Value, pointer: &str) -> Option<String> {
    row.pointer(pointer).and_then(Value::as_str).map(str::to_owned).filter(|text| !text.is_empty())
}

/// A unix time in seconds, as a string or a number, in milliseconds.
fn seconds_ms(value: Option<&Value>) -> Option<i64> {
    let value = value?;
    let seconds = value.as_i64().or_else(|| value.as_str().and_then(|text| text.trim().parse::<i64>().ok()))?;
    seconds.checked_mul(1000)
}

fn read_message(message: &Value, contacts: &[Value]) -> Option<Inbound> {
    let id = text_of(message, "/id")?;
    let from = text_of(message, "/from")?;
    let at = seconds_ms(message.get("timestamp")).unwrap_or_else(now_ms);
    let from_name = contacts.iter().find(|contact| contact.get("wa_id").and_then(Value::as_str) == Some(from.as_str())).and_then(|contact| text_of(contact, "/profile/name"));
    let reply_to = text_of(message, "/context/id");
    let kind = message.get("type").and_then(Value::as_str).unwrap_or("unknown");
    let mut parts = Vec::new();
    let mut event = InboundEvent::Message;
    let captioned = |parts: &mut Vec<Part>, object: &Value| {
        if let Some(caption) = text_of(object, "/caption").filter(|caption| !caption.trim().is_empty()) {
            parts.push(Part::text(caption));
        }
    };
    match kind {
        "text" => {
            if let Some(body) = text_of(message, "/text/body") {
                parts.push(Part::text(body));
            }
        }
        "image" => {
            let object = &message["image"];
            parts.extend(media_part(PartKind::Image, object, None));
            captioned(&mut parts, object);
        }
        "audio" => {
            let object = &message["audio"];
            let kind = if object.get("voice").and_then(Value::as_bool) == Some(true) { PartKind::VoiceNote } else { PartKind::File };
            parts.extend(media_part(kind, object, None));
        }
        "video" => {
            let object = &message["video"];
            parts.extend(media_part(PartKind::File, object, None));
            captioned(&mut parts, object);
        }
        "document" => {
            let object = &message["document"];
            parts.extend(media_part(PartKind::File, object, None).map(|part| Part { name: text_of(object, "/filename"), ..part }));
            captioned(&mut parts, object);
        }
        "sticker" => parts.extend(media_part(PartKind::Image, &message["sticker"], Some("image/webp"))),
        "reaction" => {
            event = InboundEvent::Reaction;
            parts.push(Part { to: text_of(message, "/reaction/message_id"), emoji: Some(text_of(message, "/reaction/emoji").unwrap_or_default()), ..Part::of(PartKind::Reaction) });
        }
        other => {
            log(&format!("a {other} message is not one this channel reads"));
            parts.push(Part::text(format!("[a WhatsApp {other} message, which this channel cannot show]")));
        }
    }
    if event == InboundEvent::Message && parts.is_empty() {
        parts.push(Part::text(format!("[a WhatsApp {kind} message with nothing this channel can show]")));
    }
    let received = Received {
        from: Target { kind: Address::UserId, address: from },
        parts,
        at,
        id: Some(id),
        thread_hint: None,
        conversation: None,
        event,
        reply_to,
        transport: None,
        from_name,
        from_handle: None,
        reply_to_text: None,
    };
    Some(Inbound { received, reaction: event == InboundEvent::Reaction })
}

/// A file named by reference: its media id, and the SHA-256 WhatsApp gave
/// with the message, checked when it is fetched.
fn media_part(kind: PartKind, object: &Value, mime_default: Option<&str>) -> Option<Part> {
    let Some(id) = text_of(object, "/id").filter(|id| media_id_ok(id)) else {
        log("a file with no usable media id was not taken");
        return None;
    };
    let mime = text_of(object, "/mime_type").or_else(|| mime_default.map(str::to_owned));
    Some(Part { media_ref: Some(encode_media_ref(&id, text_of(object, "/sha256").as_deref())), mime, ..Part::of(kind) })
}

fn media_id_ok(id: &str) -> bool {
    (1..=256).contains(&id.len()) && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

/// `<media id>` or `<media id>|<base64 SHA-256>`.
fn encode_media_ref(id: &str, sha256: Option<&str>) -> String {
    match sha256.map(str::trim).filter(|sha| !sha.is_empty() && !sha.contains('|')) {
        Some(sha) => format!("{id}|{sha}"),
        None => id.to_owned(),
    }
}

fn decode_media_ref(media_ref: &str) -> Result<(String, Option<String>), String> {
    let (id, sha) = match media_ref.trim().split_once('|') {
        Some((id, sha)) => (id, Some(sha.trim().to_owned()).filter(|sha| !sha.is_empty())),
        None => (media_ref.trim(), None),
    };
    if !media_id_ok(id) {
        return Err("not a WhatsApp media reference".into());
    }
    if let Some(sha) = &sha {
        if !matches!(pill_plugin::base64_decode(sha), Ok(bytes) if bytes.len() == 32) {
            return Err("the media reference's digest is not a SHA-256".into());
        }
    }
    Ok((id.to_owned(), sha))
}

fn read_status(row: &Value) -> Option<Status> {
    let id = text_of(row, "/id")?;
    let state = match row.get("status").and_then(Value::as_str)? {
        "sent" => DeliveryState::Sent,
        "delivered" => DeliveryState::Delivered,
        "read" => DeliveryState::Read,
        "failed" => DeliveryState::Failed,
        _ => return None,
    };
    let error = (state == DeliveryState::Failed).then(|| text_of(row, "/errors/0/title").or_else(|| text_of(row, "/errors/0/message")).unwrap_or_else(|| "WhatsApp could not deliver it".into()));
    Some(Status { id, state, error, transport: None })
}

/// Only WhatsApp's own file addresses are fetched with the key: https at
/// `lookaside.fbsbx.com` (the one CDN host the manifest lets it reach), or
/// the configured API address itself, scheme, host and port alike.
fn download_allowed(config: &Config, target: &Url) -> bool {
    let host = target.host.to_ascii_lowercase();
    let same_origin = parse(&config.base).is_ok_and(|base| base.https == target.https && base.host.eq_ignore_ascii_case(&host) && base.port == target.port);
    (target.https && host == "lookaside.fbsbx.com" && target.port == 443) || same_origin
}

// --- shaping what goes out ------------------------------------------------------

/// A send as the messages and signals it becomes, in order. Files are
/// checked against WhatsApp's limits before anything goes. Signals on one
/// message become one call.
fn plan(send: &Send, last_inbound: Option<&str>) -> Result<Vec<Unit>, Fail> {
    let mut units: Vec<Unit> = Vec::new();
    for part in &send.parts {
        match part.kind {
            PartKind::Typing | PartKind::ReadReceipt => {
                // WhatsApp needs a message to show typing on or mark read;
                // with none known, nothing is sent.
                let Some(wamid) = part.to.as_deref().filter(|id| !id.trim().is_empty()).or(last_inbound) else { continue };
                let (typing, read) = (part.kind == PartKind::Typing, part.kind == PartKind::ReadReceipt);
                let same = units.iter_mut().find_map(|unit| match unit {
                    Unit::Signal { wamid: known, typing, read } if *known == wamid => Some((typing, read)),
                    _ => None,
                });
                match same {
                    Some((was_typing, was_read)) => {
                        *was_typing |= typing;
                        *was_read |= read;
                    }
                    None => units.push(Unit::Signal { wamid: wamid.to_owned(), typing, read }),
                }
            }
            PartKind::Text => {
                for chunk in chunks(part.text.as_deref().unwrap_or_default(), TEXT_MOST) {
                    units.push(Unit::Text(chunk));
                }
            }
            PartKind::Image | PartKind::VoiceNote | PartKind::File => {
                let media = media_of(part)?;
                let words = part.text.as_deref().map(str::trim).filter(|text| !text.is_empty());
                let takes_caption = matches!(media.kind, "image" | "video" | "document");
                let (caption, after) = match words {
                    Some(words) if takes_caption && words.chars().count() <= CAPTION_MOST => (Some(words.to_owned()), None),
                    Some(words) => (None, Some(words.to_owned())),
                    None => (None, None),
                };
                units.push(Unit::Media(Media { caption, ..media }));
                for chunk in after.map(|words| chunks(&words, TEXT_MOST)).unwrap_or_default() {
                    units.push(Unit::Text(chunk));
                }
            }
            other => return Err(fail(code::INVALID_PARAMS, format!("WhatsApp sends no {}", other.as_str()))),
        }
    }
    Ok(units)
}

/// What WhatsApp calls a file of this kind, type and size, and the type it
/// is uploaded as: a WebP over a sticker's cap, or a type WhatsApp does not
/// name, goes as a document (any file up to its cap, as
/// `application/octet-stream`).
fn wa_kind(mime: &str, size: u64) -> (&'static str, String) {
    match mime {
        _ if AUDIO_MIMES.contains(&mime) => ("audio", mime.to_owned()),
        "image/jpeg" | "image/png" => ("image", mime.to_owned()),
        "image/webp" if size <= STICKER_MOST => ("sticker", mime.to_owned()),
        "video/mp4" | "video/3gpp" => ("video", mime.to_owned()),
        _ if DOCUMENT_MIMES.contains(&mime) => ("document", mime.to_owned()),
        _ => ("document", "application/octet-stream".to_owned()),
    }
}

fn media_of(part: &Part) -> Result<Media, Fail> {
    let path = part.path.as_deref().filter(|path| !path.is_empty()).map(PathBuf::from);
    let named = part.name.clone().filter(|name| !name.trim().is_empty()).or_else(|| path.as_ref().and_then(|path| path.file_name()).map(|name| name.to_string_lossy().into_owned()));
    let mime = part
        .mime
        .as_deref()
        .map(|mime| mime.split(';').next().unwrap_or_default().trim().to_ascii_lowercase())
        .filter(|mime| mime.contains('/'))
        .or_else(|| named.as_deref().and_then(mime_of_name).map(str::to_owned))
        .unwrap_or_else(|| "application/octet-stream".into());
    let (source, size) = if let Some(path) = path {
        let meta = std::fs::symlink_metadata(&path).map_err(|err| fail(code::INVALID_PARAMS, format!("{}: {err}", path.display())))?;
        if !meta.file_type().is_file() {
            return Err(fail(code::INVALID_PARAMS, format!("{} is not a plain file", path.display())));
        }
        let size = meta.len();
        (Source::Path(path), size)
    } else if let Some(data) = part.data.as_deref().filter(|data| !data.is_empty()) {
        if (data.len() as u64) / 4 * 3 > MEDIA_MOST + 3 {
            return Err(fail(code::REFUSED, format!("the file is over WhatsApp's {MEDIA_MOST} bytes")));
        }
        let bytes = pill_plugin::base64_decode(data).map_err(|why| fail(code::INVALID_PARAMS, why))?;
        let size = bytes.len() as u64;
        (Source::Data(bytes), size)
    } else {
        // The Agent API takes only a media id from `POST /media`: a file is
        // never sent by address.
        return Err(fail(code::INVALID_PARAMS, "WhatsApp takes uploaded files only: provide a path or data"));
    };
    let (kind, mime) = wa_kind(&mime, size);
    let most = match kind {
        "image" => IMAGE_MOST,
        "sticker" => STICKER_MOST,
        _ => MEDIA_MOST,
    };
    if size > most {
        return Err(fail(code::REFUSED, format!("{} is {size} bytes, over WhatsApp's {most} for {kind} files", named.as_deref().unwrap_or("the file"))));
    }
    let name = named.unwrap_or_else(|| default_name(kind, &mime));
    let filename = (kind == "document").then(|| name.clone());
    Ok(Media { kind, source, mime, name, filename, caption: None })
}

/// A type safe in a multipart header: a token pair, else
/// `application/octet-stream`.
fn header_mime(mime: &str) -> &str {
    let token = |part: &str| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"!#$&^_.+-".contains(&byte));
    match mime.split_once('/') {
        Some((top, sub)) if token(top) && token(sub) => mime,
        _ => "application/octet-stream",
    }
}

fn mime_of_name(name: &str) -> Option<&'static str> {
    let extension = name.rsplit_once('.').map(|(_, extension)| extension.to_ascii_lowercase())?;
    EXTENSIONS.iter().find(|(known, _)| *known == extension).map(|(_, mime)| *mime)
}

fn default_name(kind: &str, mime: &str) -> String {
    let extension = EXTENSIONS.iter().find(|(_, known)| *known == mime).map_or("bin", |(extension, _)| *extension);
    format!("{kind}.{extension}")
}

/// A name safe in a multipart header.
fn filename(name: &str) -> String {
    let safe: String = name.chars().map(|c| if c == '"' || c == '\\' || c.is_control() { '_' } else { c }).collect();
    if safe.trim().is_empty() {
        "file".into()
    } else {
        safe
    }
}

/// Text in pieces of at most `most` characters, cut at a paragraph, a
/// line or a word where one is in the second half of a piece, else within a
/// word (never within a character).
fn chunks(text: &str, most: usize) -> Vec<String> {
    let most = most.max(1);
    let mut out = Vec::new();
    let mut rest = text.trim();
    while !rest.is_empty() {
        let Some((cut, _)) = rest.char_indices().nth(most) else {
            out.push(rest.to_owned());
            break;
        };
        let window = &rest[..cut];
        let half = |at: &usize| window[..*at].chars().count() >= most / 2;
        let split = window.rfind("\n\n").filter(half).or_else(|| window.rfind('\n').filter(half)).or_else(|| window.char_indices().filter(|(_, c)| c.is_whitespace()).map(|(at, _)| at).rfind(half));
        let (head, tail) = match split {
            Some(at) => (&rest[..at], &rest[at..]),
            None => (window, &rest[cut..]),
        };
        let head = head.trim_end();
        if !head.is_empty() {
            out.push(head.to_owned());
        }
        rest = tail.trim_start();
    }
    out
}

/// A multipart body: its head, the file streamed from disk, its tail.
struct FileBody {
    head: Option<Bytes>,
    file: Option<std::fs::File>,
    left: u64,
    tail: Option<Bytes>,
    buf: Vec<u8>,
}

impl Body for FileBody {
    type Data = Bytes;
    type Error = std::io::Error;

    fn poll_frame(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, std::io::Error>>> {
        let this = self.get_mut();
        if let Some(head) = this.head.take() {
            return Poll::Ready(Some(Ok(Frame::data(head))));
        }
        if this.left > 0 {
            if let Some(file) = this.file.as_mut() {
                // A bounded read from local disk per frame: never the whole
                // file in memory.
                use std::io::Read as _;
                let want = this.buf.len().min(usize::try_from(this.left).unwrap_or(usize::MAX));
                return match file.read(&mut this.buf[..want]) {
                    Err(err) => Poll::Ready(Some(Err(err))),
                    Ok(0) => Poll::Ready(Some(Err(std::io::Error::new(std::io::ErrorKind::UnexpectedEof, "the file shrank while it was sent")))),
                    Ok(n) => {
                        this.left -= n as u64;
                        Poll::Ready(Some(Ok(Frame::data(Bytes::copy_from_slice(&this.buf[..n])))))
                    }
                };
            }
        }
        this.file = None;
        Poll::Ready(this.tail.take().map(|tail| Ok(Frame::data(tail))))
    }

    fn is_end_stream(&self) -> bool {
        self.head.is_none() && self.left == 0 && self.tail.is_none()
    }

    fn size_hint(&self) -> SizeHint {
        SizeHint::with_exact(self.head.as_ref().map_or(0, |head| head.len() as u64) + self.left + self.tail.as_ref().map_or(0, |tail| tail.len() as u64))
    }
}

/// `O_NOFOLLOW`: an open that refuses a link where the name was.
#[cfg(any(target_os = "linux", target_os = "android"))]
const NO_FOLLOW: i32 = 0o400_000;
#[cfg(any(target_os = "macos", target_os = "ios", target_os = "freebsd", target_os = "netbsd", target_os = "openbsd", target_os = "dragonfly"))]
const NO_FOLLOW: i32 = 0x0100;

/// Opens the host's file for writing, refusing a link. Nothing is cut
/// until the file opened is known to be the plain file the name is.
fn open_dest(dest: &Path) -> Result<std::fs::File, String> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true);
    #[cfg(any(target_os = "linux", target_os = "android", target_os = "macos", target_os = "ios", target_os = "freebsd", target_os = "netbsd", target_os = "openbsd", target_os = "dragonfly"))]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(NO_FOLLOW);
    }
    let file = options.open(dest).map_err(|err| format!("{}: {err}", dest.display()))?;
    let now = std::fs::symlink_metadata(dest).map_err(|err| format!("{}: {err}", dest.display()))?;
    if !now.file_type().is_file() {
        return Err(format!("{} is not a plain file", dest.display()));
    }
    let opened = file.metadata().map_err(|err| err.to_string())?;
    if !opened.file_type().is_file() {
        return Err(format!("{} is not a plain file", dest.display()));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if (opened.dev(), opened.ino()) != (now.dev(), now.ino()) {
            return Err(format!("{} changed while it was opened", dest.display()));
        }
    }
    file.set_len(0).map_err(|err| format!("{}: {err}", dest.display()))?;
    Ok(file)
}

fn jittered(wait: Duration) -> Duration {
    let spread = u64::try_from(wait.as_millis() / 4).unwrap_or(u64::MAX);
    if spread == 0 {
        return wait;
    }
    let noise = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |since| u64::from(since.subsec_nanos()));
    wait + Duration::from_millis(noise % (spread + 1))
}

// --- WhatsApp's errors -----------------------------------------------------------

fn meta_code(said: &Value) -> Option<i64> {
    said.pointer("/error/code").and_then(|code| code.as_i64().or_else(|| code.as_str().and_then(|text| text.trim().parse().ok())))
}

fn words(said: &Value) -> String {
    let text = text_of(said, "/error/message").or_else(|| said.as_str().map(str::to_owned)).unwrap_or_else(|| said.to_string());
    text.chars().take(200).collect()
}

/// A refusal in the protocol's terms, by WhatsApp's status and code and the
/// endpoint that gave it: a 400 with code 100 is a media id unknown or
/// expired on `GET /media/{id}`, and a field over its cap (or the like) on a
/// post. Only a 401 is the key here.
fn refusal(status: u16, headers: &HeaderMap, said: &Value, endpoint: Endpoint) -> Fail {
    let meta = meta_code(said);
    let reason = words(said);
    let coded = |what: &str| match meta {
        Some(code) => format!("{what} ({code}): {reason}"),
        None => format!("{what} ({status}): {reason}"),
    };
    match (status, meta) {
        (401, _) => fail(code::AUTH_FAILED, auth_words(said)),
        (400, Some(META_PARAM)) if endpoint == Endpoint::MediaGet => fail(code::PROVIDER, "WhatsApp media expired or not found (100)"),
        (403, Some(META_CREATOR_ONLY)) => fail(code::REFUSED, "WhatsApp Agent can only message its creator (131005)"),
        (429, _) => {
            let retry = retry_after(headers).map_or(60_000, |wait| wait.as_millis() as u64);
            Fail { code: code::RATE_LIMITED, message: coded("WhatsApp's limit"), data: Some(json!({ "retry_after_ms": retry })) }
        }
        (503, _) => fail(code::UNREACHABLE, coded("WhatsApp is not taking messages now, and did not take this one")),
        (400..=499, _) => fail(code::REFUSED, coded("WhatsApp refused it")),
        _ => fail(code::PROVIDER, coded("WhatsApp failed")),
    }
}

// --- HTTP through the host's proxy -------------------------------------------

/// Why a request came to nothing: surely never sent, or perhaps taken.
#[derive(Debug)]
enum Net {
    NotSent(String),
    Uncertain(String),
}

impl Net {
    fn words(&self) -> &str {
        match self {
            Net::NotSent(why) | Net::Uncertain(why) => why,
        }
    }
}

type ReqBody = BoxBody<Bytes, std::io::Error>;

fn empty() -> ReqBody {
    Full::new(Bytes::new()).map_err(|never| match never {}).boxed()
}

/// One JSON request to WhatsApp's API, with the key: its status, headers
/// and body (null when there is none).
async fn api(config: &Config, method: &str, path: &str, body: Option<Value>) -> Result<(u16, HeaderMap, Value), Net> {
    let url = format!("{}{path}", config.base);
    let auth = format!("Bearer {}", config.key);
    let headers = [("content-type", "application/json"), ("authorization", auth.as_str())];
    let (body, length) = match body {
        Some(body) => {
            let bytes = Bytes::from(body.to_string());
            let length = bytes.len() as u64;
            (Full::new(bytes).map_err(|never| match never {}).boxed(), Some(length))
        }
        None => (empty(), None),
    };
    let response = request(method, &url, if length.is_some() { &headers } else { &headers[1..] }, body, length, config.wait).await?;
    let status = response.status().as_u16();
    let headers = response.headers().clone();
    let said = read_json(response.into_body(), config.wait).await?;
    Ok((status, headers, said))
}

async fn read_json(body: Incoming, wait: Duration) -> Result<Value, Net> {
    let bytes = match tokio::time::timeout(wait, Limited::new(body, 8 << 20).collect()).await {
        Err(_) => return Err(Net::Uncertain(format!("WhatsApp's answer did not finish in {} s", wait.as_secs()))),
        Ok(Err(err)) => return Err(Net::Uncertain(format!("WhatsApp's answer broke off: {err}"))),
        Ok(Ok(collected)) => collected.to_bytes(),
    };
    if bytes.iter().all(u8::is_ascii_whitespace) {
        return Ok(Value::Null);
    }
    Ok(serde_json::from_slice(&bytes).unwrap_or_else(|_| json!(String::from_utf8_lossy(&bytes))))
}

#[derive(Clone, Debug, PartialEq)]
struct Url {
    https: bool,
    host: String,
    port: u16,
    path: String,
}

fn parse(url: &str) -> Result<Url, String> {
    let (https, rest) = match url.split_once("://") {
        Some((scheme, rest)) if scheme.eq_ignore_ascii_case("https") => (true, rest),
        Some((scheme, rest)) if scheme.eq_ignore_ascii_case("http") => (false, rest),
        _ => return Err("not an http(s) address".into()),
    };
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let (authority, path) = (&rest[..end], &rest[end..]);
    if authority.contains('@') {
        return Err("an address with a user in it".into());
    }
    let path = path.split('#').next().unwrap_or_default();
    let path = if path.is_empty() { "/".to_owned() } else if path.starts_with('?') { format!("/{path}") } else { path.to_owned() };
    let (host, port) = match authority.rsplit_once(':') {
        Some((host, port)) if !host.is_empty() => (host.to_owned(), port.parse().map_err(|_| "not a port".to_owned())?),
        _ => (authority.to_owned(), if https { 443 } else { 80 }),
    };
    if host.is_empty() {
        return Err("an address with no host".into());
    }
    Ok(Url { https, host, port, path })
}

fn proxy_of(https: bool) -> Option<String> {
    let keys: &[&str] = if https { &["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"] } else { &["HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"] };
    keys.iter().find_map(|key| std::env::var(key).ok().filter(|value| !value.is_empty()))
}

trait Io: AsyncRead + AsyncWrite + Unpin + std::marker::Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + std::marker::Send> Io for T {}

/// TLS over a connection already open to `host` (through the proxy's
/// tunnel). The one place the TLS library is named: rustls with `ring`,
/// never the system's OpenSSL, TLS 1.2 and 1.3 only, the system's
/// certificates else the built-in Mozilla roots (as Sendblue's). Made once.
async fn tls(host: &str, stream: TcpStream, wait: Duration) -> Result<Box<dyn Io>, String> {
    use tokio_rustls::rustls;
    type Made = Result<Arc<rustls::ClientConfig>, String>;
    static TLS: std::sync::OnceLock<Made> = std::sync::OnceLock::new();
    let config = TLS
        .get_or_init(|| {
            let mut roots = rustls::RootCertStore::empty();
            if roots.add_parsable_certificates(rustls_native_certs::load_native_certs().certs).0 == 0 {
                roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
            }
            let provider = Arc::new(rustls::crypto::ring::default_provider());
            let config = rustls::ClientConfig::builder_with_provider(provider)
                .with_protocol_versions(&[&rustls::version::TLS13, &rustls::version::TLS12])
                .map_err(|err| err.to_string())?
                .with_root_certificates(roots)
                .with_no_client_auth();
            Ok(Arc::new(config))
        })
        .clone()?;
    let name = rustls::pki_types::ServerName::try_from(host.to_owned()).map_err(|err| format!("TLS to {host}: {err}"))?;
    let stream = tokio::time::timeout(wait, tokio_rustls::TlsConnector::from(config).connect(name, stream))
        .await
        .map_err(|_| format!("TLS to {host} did not finish"))?
        .map_err(|err| format!("TLS to {host}: {err}"))?;
    Ok(Box::new(stream))
}

/// A connection to `target`: through `CONNECT` on the proxy for HTTPS, to
/// the proxy itself for HTTP, or straight when there is none.
async fn connect(target: &Url, wait: Duration) -> Result<(Box<dyn Io>, bool), String> {
    let proxy = proxy_of(target.https).map(|proxy| parse(&proxy)).transpose().map_err(|why| format!("the proxy: {why}"))?;
    let (dial_host, dial_port) = proxy.as_ref().map_or((target.host.clone(), target.port), |proxy| (proxy.host.clone(), proxy.port));
    let mut stream = tokio::time::timeout(wait, TcpStream::connect((dial_host.as_str(), dial_port)))
        .await
        .map_err(|_| format!("{dial_host}:{dial_port} did not answer"))?
        .map_err(|err| format!("{dial_host}:{dial_port}: {err}"))?;
    if !target.https {
        return Ok((Box::new(stream), proxy.is_some()));
    }
    let authority = format!("{}:{}", target.host, target.port);
    if proxy.is_some() {
        stream.write_all(format!("CONNECT {authority} HTTP/1.1\r\nhost: {authority}\r\n\r\n").as_bytes()).await.map_err(|err| err.to_string())?;
        let mut head = Vec::new();
        let mut byte = [0u8; 1];
        let reading = async {
            while !head.ends_with(b"\r\n\r\n") {
                if stream.read(&mut byte).await.map_err(|err| err.to_string())? == 0 || head.len() > 16 << 10 {
                    return Err("the proxy closed the line".to_owned());
                }
                head.push(byte[0]);
            }
            Ok(())
        };
        tokio::time::timeout(wait, reading).await.map_err(|_| "the proxy did not answer".to_owned())??;
        let first = String::from_utf8_lossy(&head).lines().next().unwrap_or_default().to_owned();
        if first.split_whitespace().nth(1) != Some("200") {
            return Err(format!("the proxy refused {authority}: {first}"));
        }
    }
    Ok((tls(&target.host, stream, wait).await?, false))
}

/// An HTTP/1.1 request, its response's head within `wait`. Up to the
/// request going out, a failure is `NotSent`; after, `Uncertain`.
async fn request(method: &str, url: &str, headers: &[(&str, &str)], body: ReqBody, length: Option<u64>, wait: Duration) -> Result<hyper::Response<Incoming>, Net> {
    let target = parse(url).map_err(Net::NotSent)?;
    let (io, absolute) = connect(&target, wait).await.map_err(Net::NotSent)?;
    let uri = if absolute { url.to_owned() } else { target.path.clone() };
    let host = if target.port == if target.https { 443 } else { 80 } { target.host.clone() } else { format!("{}:{}", target.host, target.port) };
    let mut builder = hyper::Request::builder().method(method).uri(uri).header("host", host);
    for (name, value) in headers {
        builder = builder.header(*name, *value);
    }
    if let Some(length) = length {
        builder = builder.header("content-length", length);
    }
    let request = builder.body(body).map_err(|err| Net::NotSent(err.to_string()))?;
    let (mut sender, connection) = hyper::client::conn::http1::handshake::<_, ReqBody>(TokioIo::new(io)).await.map_err(|err| Net::NotSent(err.to_string()))?;
    tokio::spawn(async move {
        let _ = connection.await;
    });
    match tokio::time::timeout(wait, sender.send_request(request)).await {
        Err(_) => Err(Net::Uncertain(format!("no answer in {} s", wait.as_secs_f32()))),
        Ok(Err(err)) => Err(Net::Uncertain(err.to_string())),
        Ok(Ok(response)) => Ok(response),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn updates_of(messages: Value, statuses: Value) -> Value {
        json!({ "entry": [{ "id": "agent:1", "changes": [{ "field": "messages", "value": { "messaging_product": "whatsapp",
            "contacts": [{ "wa_id": "user:10001", "profile": { "name": "Test Person" } }], "messages": messages, "statuses": statuses } }] }], "next_offset": 42 })
    }

    #[test]
    fn every_kind_of_message_is_read_with_its_sender_time_and_reply() {
        let said = updates_of(
            json!([
                { "id": "wamid.t1", "from": "user:10001", "timestamp": "1756123456", "type": "text", "text": { "body": "hello" }, "context": { "id": "wamid.out1", "from": "agent:1" } },
                { "id": "wamid.t2", "from": "user:10001", "timestamp": "1756123457", "type": "image", "image": { "id": "m1", "mime_type": "image/jpeg", "sha256": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", "caption": "look" } },
                { "id": "wamid.t3", "from": "user:10001", "timestamp": 1756123458, "type": "audio", "audio": { "id": "m2", "mime_type": "audio/ogg", "voice": true } },
                { "id": "wamid.t4", "from": "user:10001", "timestamp": "1756123459", "type": "audio", "audio": { "id": "m3", "mime_type": "audio/mpeg", "voice": false } },
                { "id": "wamid.t5", "from": "user:10001", "timestamp": "1756123460", "type": "document", "document": { "id": "m4", "mime_type": "application/pdf", "filename": "a.pdf" } },
                { "id": "wamid.t6", "from": "user:10001", "timestamp": "1756123461", "type": "sticker", "sticker": { "id": "m5" } },
                { "id": "wamid.t7", "from": "user:10001", "timestamp": "1756123462", "type": "reaction", "reaction": { "message_id": "wamid.out1", "emoji": "" } },
                { "id": "wamid.t8", "from": "user:10001", "timestamp": "1756123463", "type": "unsupported" },
                { "from": "user:10001", "type": "text", "text": { "body": "no id" } }
            ]),
            json!([{ "id": "wamid.out1", "status": "delivered", "recipient_id": "user:10001", "timestamp": "1756123470" }, { "id": "wamid.out1", "status": "deleted" }]),
        );
        let read = read_updates(&said);
        assert_eq!(read.next_offset, Some(42));
        assert_eq!(read.messages.len(), 8, "the one with no id is not taken");
        let first = &read.messages[0].received;
        assert_eq!((first.at, first.from_name.as_deref(), first.reply_to.as_deref()), (1_756_123_456_000, Some("Test Person"), Some("wamid.out1")));
        assert_eq!(first.from, Target { kind: Address::UserId, address: "user:10001".into() });
        let kinds = |n: usize| read.messages[n].received.parts.iter().map(|part| part.kind).collect::<Vec<_>>();
        assert_eq!(kinds(1), vec![PartKind::Image, PartKind::Text]);
        assert_eq!(read.messages[1].received.parts[0].media_ref.as_deref(), Some("m1|AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="));
        assert_eq!(kinds(2), vec![PartKind::VoiceNote]);
        assert_eq!(kinds(3), vec![PartKind::File]);
        assert_eq!(read.messages[4].received.parts[0].name.as_deref(), Some("a.pdf"));
        assert_eq!(read.messages[5].received.parts[0].mime.as_deref(), Some("image/webp"));
        let reaction = &read.messages[6];
        assert!(reaction.reaction && reaction.received.event == InboundEvent::Reaction);
        assert_eq!((reaction.received.parts[0].to.as_deref(), reaction.received.parts[0].emoji.as_deref()), (Some("wamid.out1"), Some("")));
        assert_eq!(kinds(7), vec![PartKind::Text], "an unknown kind is said, not dropped");
        assert_eq!(read.statuses, vec![(Status { id: "wamid.out1".into(), state: DeliveryState::Delivered, error: None, transport: None }, Some(1_756_123_470_000))]);
    }

    #[test]
    fn media_references_go_there_and_back_and_refuse_a_path() {
        let sha = pill_plugin::base64_encode(&[7u8; 32]);
        assert_eq!(decode_media_ref(&encode_media_ref("123_ab-C", Some(&sha))).unwrap(), ("123_ab-C".to_owned(), Some(sha)));
        assert_eq!(decode_media_ref("456").unwrap(), ("456".to_owned(), None));
        for bad in ["../etc/passwd", "a/b", "", "a b", "x|notbase64!", "x|AAAA"] {
            assert!(decode_media_ref(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn long_text_is_split_within_the_limit_without_breaking_a_character() {
        let text = "é".repeat(5000);
        let pieces = chunks(&text, TEXT_MOST);
        assert_eq!(pieces.iter().map(|piece| piece.chars().count()).collect::<Vec<_>>(), vec![4096, 904]);
        let paragraphs = format!("{}\n\n{}", "a".repeat(3000), "b".repeat(3000));
        assert_eq!(chunks(&paragraphs, TEXT_MOST), vec!["a".repeat(3000), "b".repeat(3000)]);
    }

    fn data(bytes: usize, mime: &str, kind: PartKind) -> Part {
        Part { data: Some(pill_plugin::base64_encode(&vec![0u8; bytes])), mime: Some(mime.into()), ..Part::of(kind) }
    }

    #[test]
    fn files_are_typed_as_whatsapp_types_them_and_held_to_its_limits() {
        assert_eq!(wa_kind("image/png", 10), ("image", "image/png".to_owned()));
        assert_eq!(wa_kind("image/webp", 500_000), ("sticker", "image/webp".to_owned()));
        assert_eq!(wa_kind("image/webp", 500_001), ("document", "application/octet-stream".to_owned()), "a large WebP is a document");
        assert_eq!(wa_kind("audio/mpeg", 10), ("audio", "audio/mpeg".to_owned()));
        assert_eq!(wa_kind("audio/x-caf", 10), ("document", "application/octet-stream".to_owned()), "a type WhatsApp does not play is a file");
        assert_eq!(wa_kind("video/3gpp", 10), ("video", "video/3gpp".to_owned()));
        assert_eq!(wa_kind("application/pdf", 10), ("document", "application/pdf".to_owned()));
        assert_eq!(wa_kind("application/zip", 10), ("document", "application/octet-stream".to_owned()));
        assert_eq!(media_of(&data(5_000_001, "image/jpeg", PartKind::Image)).unwrap_err().code, code::REFUSED, "decimal megabytes");
        assert_eq!(media_of(&data(600_000, "image/webp", PartKind::Image)).unwrap().kind, "document");
        let fine = Part { name: Some("r.pdf".into()), ..data(3, "application/pdf", PartKind::File) };
        let media = media_of(&fine).unwrap();
        assert_eq!((media.kind, media.filename.as_deref()), ("document", Some("r.pdf")));
        let by_address = Part { url: Some("https://files.example/p.png".into()), mime: Some("image/png".into()), ..Part::of(PartKind::Image) };
        assert_eq!(media_of(&by_address).unwrap_err().code, code::INVALID_PARAMS, "never a file by address");
    }

    #[test]
    fn a_long_caption_goes_after_the_file_and_signals_on_one_message_are_one() {
        let to = Target { kind: Address::UserId, address: "user:10001".into() };
        let picture = Part { text: Some("x".repeat(1500)), ..data(3, "image/png", PartKind::Image) };
        let units = plan(&Send::to(to.clone(), vec![picture]), None).unwrap();
        assert!(matches!(&units[0], Unit::Media(Media { kind: "image", caption: None, .. })));
        assert!(matches!(&units[1], Unit::Text(text) if text.len() == 1500));
        let signals = vec![Part::of(PartKind::Typing), Part::of(PartKind::ReadReceipt)];
        assert!(plan(&Send::to(to.clone(), signals.clone()), None).unwrap().is_empty());
        assert_eq!(plan(&Send::to(to.clone(), signals), Some("wamid.in")).unwrap(), vec![Unit::Signal { wamid: "wamid.in".into(), typing: true, read: true }]);
        let apart = vec![Part::of(PartKind::Typing), Part { to: Some("wamid.other".into()), ..Part::of(PartKind::ReadReceipt) }];
        assert_eq!(
            plan(&Send::to(to, apart), Some("wamid.in")).unwrap(),
            vec![Unit::Signal { wamid: "wamid.in".into(), typing: true, read: false }, Unit::Signal { wamid: "wamid.other".into(), typing: false, read: true }]
        );
    }

    #[test]
    fn refusals_say_what_they_are_on_each_endpoint() {
        let headers = HeaderMap::new();
        let error = |code: i64| json!({ "error": { "message": "m", "type": "OAuthException", "code": code, "fbtrace_id": "t" } });
        assert_eq!(refusal(401, &headers, &error(190), Endpoint::Post).code, code::AUTH_FAILED);
        assert_eq!(refusal(401, &headers, &error(190), Endpoint::MediaGet).code, code::AUTH_FAILED);
        assert_eq!(refusal(400, &headers, &error(100), Endpoint::Post).code, code::REFUSED, "a field over its cap is not the key");
        let expired = refusal(400, &headers, &error(100), Endpoint::MediaGet);
        assert_eq!((expired.code, expired.message.as_str()), (code::PROVIDER, "WhatsApp media expired or not found (100)"));
        let creator = refusal(403, &headers, &error(131_005), Endpoint::Post);
        assert_eq!((creator.code, creator.message.contains("131005")), (code::REFUSED, true));
        assert_eq!(refusal(400, &headers, &error(131_009), Endpoint::Post).code, code::REFUSED);
        let limited = refusal(429, &headers, &error(130_429), Endpoint::Post);
        assert_eq!((limited.code, limited.data), (code::RATE_LIMITED, Some(json!({ "retry_after_ms": 60_000 }))));
        assert_eq!(refusal(503, &headers, &error(131_016), Endpoint::Post).code, code::UNREACHABLE);
    }

    #[test]
    fn a_refused_key_says_plain_words_and_keeps_metas_code_in_detail() {
        let said = json!({ "error": { "message": "Invalid OAuth access token", "type": "OAuthException", "code": 190, "fbtrace_id": "t" } });
        let (state, reason, trouble) = trouble_of(&PollErr::Auth(auth_detail(401, &said)));
        assert_eq!(state, HealthState::NeedsSetup);
        assert_eq!(reason, AUTH_WORDS);
        assert!(!reason.contains("190") && !reason.chars().any(|c| c.is_ascii_digit()), "no provider code in the member's words: {reason}");
        assert_eq!(trouble.detail.as_deref(), Some("WhatsApp answered 401 (190): Invalid OAuth access token"));
        assert_eq!((trouble.error_kind, trouble.invalid), (Some("auth_failed"), vec!["api_key".to_owned()]));
        // No code from Meta: the status alone.
        let (_, reason, trouble) = trouble_of(&PollErr::Auth(auth_detail(403, &json!("forbidden"))));
        assert_eq!((reason.as_str(), trouble.detail.as_deref()), (AUTH_WORDS, Some("WhatsApp answered 403: forbidden")));
        // A refused send still names the code, as WhatsApp's other refusals do.
        assert_eq!(refusal(401, &HeaderMap::new(), &said, Endpoint::Post).message, format!("{AUTH_WORDS} (190)"));
    }

    #[test]
    fn addresses_types_and_downloads_are_read_carefully() {
        assert!(user_id_ok("user:10001") && user_id_ok("user:a.b_c:d-e"));
        assert!(!user_id_ok("user:") && !user_id_ok("agent:1") && !user_id_ok("user:a b") && !user_id_ok(&format!("user:{}", "a".repeat(129))));
        let config = Config { base: "https://api.whatsapp.com/agent/v1".into(), ..Config::default() };
        assert!(download_allowed(&config, &parse("https://lookaside.fbsbx.com/x?y=1").unwrap()));
        assert!(download_allowed(&config, &parse("https://api.whatsapp.com/files/1").unwrap()));
        assert!(!download_allowed(&config, &parse("https://scontent.fbsbx.com/x").unwrap()), "only the host the manifest lets it reach");
        assert!(!download_allowed(&config, &parse("https://evil.example/x").unwrap()));
        assert!(!download_allowed(&config, &parse("http://lookaside.fbsbx.com/x").unwrap()));
        let local = Config { base: "http://127.0.0.1:9/agent/v1".into(), ..Config::default() };
        assert!(download_allowed(&local, &parse("http://127.0.0.1:9/files/1").unwrap()));
        assert!(!download_allowed(&local, &parse("http://127.0.0.1:10/files/1").unwrap()), "another port is another server");
        assert!(!download_allowed(&local, &parse("http://10.0.0.1/files/1").unwrap()));
        assert_eq!(parse("http://127.0.0.1:8080/a?b").unwrap(), Url { https: false, host: "127.0.0.1".into(), port: 8080, path: "/a?b".into() });
        assert_eq!(header_mime("image/png"), "image/png");
        assert_eq!(header_mime("text/plain\r\nX-Evil: 1"), "application/octet-stream");
        assert_eq!(header_mime("nonsense"), "application/octet-stream");
        assert!(resolve(&Target { kind: Address::UserId, address: "user:20002".into() })["reachable"] == true, "any id: they rotate");
        assert!(resolve(&Target { kind: Address::Phone, address: "+15550000001".into() })["reachable"] == false);
    }

    #[tokio::test(start_paused = true)]
    async fn the_pacer_lets_a_minutes_quota_through_then_waits_for_the_oldest_to_age_out() {
        let pacer = Pacer::new(3);
        let start = Instant::now();
        for _ in 0..3 {
            pacer.take(WINDOW).await;
        }
        assert_eq!(start.elapsed(), Duration::ZERO);
        assert!(!pacer.try_take(WINDOW), "a full window drops what can be dropped");
        pacer.take(WINDOW).await;
        assert_eq!(start.elapsed(), WINDOW + PACER_MARGIN, "the fourth waits for the first to leave the window, and a margin");
        let quick = Pacer::new(1);
        quick.take(Duration::from_millis(100)).await;
        let again = Instant::now();
        quick.take(Duration::from_millis(100)).await;
        assert_eq!(again.elapsed(), Duration::from_millis(100), "a test's short window has no margin");
    }

    #[test]
    fn the_cursor_and_the_journal_are_written_whole_and_read_back() {
        let dir = std::env::temp_dir().join(format!("pill-whatsapp-unit-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let cursor = Cursor { next_offset: Some(42), floor_ms: Some(7), last_inbound: BTreeMap::from([("user:10001".to_owned(), "wamid.t1".to_owned())]) };
        save_json(&dir.join("cursor.json"), &cursor, "cursor.json");
        assert_eq!(load_json::<Cursor>(&dir.join("cursor.json"), "cursor.json"), cursor);
        std::fs::write(dir.join("broken.json"), b"{not json").unwrap();
        assert_eq!(load_json::<Cursor>(&dir.join("broken.json"), "broken.json"), Cursor::default());
        assert!(dir.join("broken.json.unreadable").exists(), "an unreadable file is moved aside");
        let mut journal = Journal::load(dir.join("sends.json"));
        journal.put("k".into(), "wamid.o1".into(), SendState::Accepted);
        assert_eq!(Journal::load(dir.join("sends.json")).get("k").map(|entry| entry.id.clone()), Some("wamid.o1".to_owned()));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn recent_is_saved_before_the_cursor_and_a_failed_save_is_tried_again() {
        let dir = std::env::temp_dir().join(format!("pill-whatsapp-save-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let plugin = Plugin::new(Arc::new(Mutex::new(std::io::stdout())));
        let message = json!({ "id": "wamid.t1", "from": "user:10001", "timestamp": "1756123456", "type": "text", "text": { "body": "hello" } });
        let received = read_message(&message, &[]).unwrap().received;
        let cursor = Cursor { next_offset: Some(43), floor_ms: Some(7), last_inbound: BTreeMap::new() };
        {
            let mut memory = locked(&plugin.memory);
            memory.dir = Some(dir.clone());
            memory.cursor = cursor.clone();
            memory.recent.push_back(received.clone());
        }
        // A folder where the temporary file goes: that file cannot be written.
        let blocker = dir.join("recent.json.tmp");
        std::fs::create_dir_all(&blocker).unwrap();
        plugin.save_memory();
        assert!(!dir.join("recent.json").exists());
        assert!(!dir.join("cursor.json").exists(), "the offset never gets ahead of the ring kept");

        std::fs::remove_dir_all(&blocker).unwrap();
        plugin.save_memory();
        assert_eq!(load_json::<Vec<Received>>(&dir.join("recent.json"), "recent.json"), vec![received]);
        assert_eq!(load_json::<Cursor>(&dir.join("cursor.json"), "cursor.json"), cursor);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
