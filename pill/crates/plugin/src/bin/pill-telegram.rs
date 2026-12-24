//! `dev.pill.telegram`: a Telegram bot through the Bot API, a channel
//! plugin like any other. It speaks the channel protocol (spec 2) on its
//! standard input and output and reaches Telegram only through the proxy its
//! host gives it. The bot's token is in memory only, and never in a log, an
//! error or a health reason: every one of those is redacted on its way out.
//!
//! The channel is texting-native: one-to-one chats and groups, quoted
//! replies, reactions both ways, typing, inline choice buttons, edits and
//! deletes of what it sent, pictures, voice notes, files and places. No
//! drafts streamed, no stop button, no topics.
//!
//! In: no webhooks, no public address. The plugin long-polls `getUpdates`
//! itself (a webhook left on the bot is removed at `configure`, else
//! Telegram answers `409`), from the offset kept in `cursor.json`. A fresh
//! channel keeps a floor (when it was made, less 5 s) and skips what came
//! before it until a poll finds nothing waiting. Messages are passed on once,
//! by `<chat>:<message>` (Telegram numbers messages per chat), files by their
//! `file_id`, fetched later by `fetch_media` (`getFile`, then the bytes). The
//! last messages in are kept in `recent.json`, and `backfill` answers from
//! them: the durable offset makes the poll gap-free.
//!
//! Buttons: each goes out with a short random `callback_data` of ours
//! (`cb:<hex>`), kept with its label, chat and message in `callbacks.json`.
//! A tap is always answered (so Telegram stops its spinner), then passed on
//! as a message whose text is the button's label, only when the token is
//! one we sent to that chat; the message's buttons are spent and taken off.
//!
//! Pairing: `pair_start` gives a `t.me/<bot>?start=<nonce>` link, a fresh
//! single-use nonce for ten minutes. The owner's `/start <nonce>` in a
//! private chat with the bot claims it; anything else (a wrong, late, used
//! or group `/start`) claims nothing and comes in as any message does.
//! `pair_cancel` voids the link given out, so it then claims nothing too.
//! A link posted in a group is void at once, and a `pair_finish` waiting
//! hears so (`voided`, with why).
//!
//! A check (`configure` with `check_only`, before the channel is kept):
//! the token is checked with `getMe` and nothing else. No poll, no webhook
//! removed, nothing read from or written to `data_dir`, nothing sent.
//!
//! Out: one send at a time to each chat, paced to Telegram's limits, and
//! each idempotency key kept in `sends.json`, so a send that may have landed
//! is never sent blind again.
//!
//! Profile photo: `set_profile_photo` sets the bot's own picture from the
//! JPEG the host staged (`setMyProfilePhoto`, a static photo uploaded as
//! `attach://avatar`), or with none clears it (`removeMyProfilePhoto`).
//! Telegram takes only a JPEG: anything else is skipped, never sent. A
//! refusal or Telegram's limit is a skip, said in words, and never asked
//! again here: the host tries once more when the picture changes.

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
use hyper_util::rt::TokioIo;
use pill_plugin::manifest::{Address, ConversationKind, PartKind};
use pill_plugin::pairing::Swallowed;
use pill_plugin::protocol::{code, method, Backfill, Button, Configure, ConversationIn, ConversationRef, Delete, Edit, FetchMedia, Health, HealthState, InboundEvent, Paired, Pairing, Part, ProfilePhotoResult, Received, Send, SendState, SetProfilePhoto, Target, VOIDED_IN_GROUP};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Digest;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio::task::JoinHandle;
use tokio::time::Instant;

const TELEGRAM: &str = "https://api.telegram.org";
/// The longest text message, in characters.
const TEXT_MOST: usize = 4096;
/// The longest caption on a file.
const CAPTION_MOST: usize = 1024;
/// A picture sent as a photo; a larger one goes as a document.
const PHOTO_MOST: u64 = 10_000_000;
/// The bot's profile photo, as Telegram takes one: a JPEG of at most this.
const PROFILE_PHOTO_MOST: u64 = 10_000_000;
/// Telegram's 20 MB download cap, in its decimal megabytes; uploads are held to it too.
const MEDIA_MOST: u64 = 20_000_000;
/// Messages remembered, so one given twice is passed on once.
const SEEN_MOST: usize = 2048;
/// The last messages in, kept for `backfill`.
const RECENT_MOST: usize = 200;
/// The buttons sent, kept so a tap is known after a restart.
const CALLBACKS_MOST: usize = 2048;
/// How long Telegram holds a poll open (at most 25 s here).
const POLL_HOLD_S: u64 = 25;
const POLL_LIMIT: u32 = 100;
const ALLOWED_UPDATES: &[&str] = &["message", "edited_message", "callback_query", "message_reaction"];
/// A fresh channel skips what came in before it was made, less this.
const FLOOR_SKEW_MS: i64 = 5_000;
/// A poll that answers at once with nothing waits this long before the next.
const POLL_GAP: Duration = Duration::from_secs(1);
/// Beyond the hold, how long a poll's answer may take.
const POLL_SLACK: Duration = Duration::from_secs(25);
/// The token's check at `configure`: well within the host's wait.
const PROBE_WAIT: Duration = Duration::from_secs(10);
const RETRY_FIRST: Duration = Duration::from_secs(2);
const RETRY_MOST: Duration = Duration::from_secs(60);
/// A request's answer (not a poll's).
const WAIT: Duration = Duration::from_secs(20);
/// A download that stalls this long is cut off.
const IDLE: Duration = Duration::from_secs(60);
/// A download all told.
const MEDIA_WHOLE: Duration = Duration::from_secs(600);
/// The pacers' window.
const WINDOW: Duration = Duration::from_secs(60);
const PACER_MARGIN: Duration = Duration::from_secs(2);
/// Telegram allows about one message a second to a chat and 20 a minute
/// to a group: the host paces a channel to its manifest's 30 a minute and
/// one a second, and the plugin keeps to the same.
const MESSAGES_PER_MINUTE: usize = 30;
/// Typing and reactions.
const ACTIONS_PER_MINUTE: usize = 30;
/// Sends kept in `sends.json`: a week, at most this many.
const JOURNAL_MS: i64 = 7 * 24 * 3600 * 1000;
const JOURNAL_MOST: usize = 4096;
/// How long a pairing link holds.
const PAIR_TTL: Duration = Duration::from_secs(600);
/// How long `pair_finish` waits: within the host's 300 s.
const PAIR_WAIT: Duration = Duration::from_secs(290);
/// Buttons with labels this short go two to a row.
const SHORT_LABEL: usize = 20;
/// The most buttons a message carries, as the host allows.
const BUTTONS_MOST: usize = 16;
/// The longest button label, in characters.
const BUTTON_LABEL_MOST: usize = 64;
/// How long a button sent may be tapped: a week, shorter only in tests.
const CALLBACK_TTL_MS: u64 = 7 * 24 * 3600 * 1000;
/// Why the channel stays degraded while `cursor.json` cannot be read.
const CURSOR_UNREADABLE: &str = "cursor.json could not be read and is left as it is; polling goes on from what Telegram last confirmed, and the offset is not kept";
/// What a message may hold that this channel cannot show: said, not dropped.
const NOT_SHOWN: &[&str] = &["contact", "poll", "dice", "game", "story", "invoice", "giveaway", "paid_media", "checklist"];
const EXTENSIONS: &[(&str, &str)] = &[
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("png", "image/png"),
    ("webp", "image/webp"),
    ("gif", "image/gif"),
    ("oga", "audio/ogg"),
    ("ogg", "audio/ogg"),
    ("opus", "audio/ogg"),
    ("mp3", "audio/mpeg"),
    ("m4a", "audio/mp4"),
    ("mp4", "video/mp4"),
    ("mov", "video/quicktime"),
    ("webm", "video/webm"),
    ("tgs", "application/x-tgsticker"),
    ("pdf", "application/pdf"),
    ("txt", "text/plain"),
    ("zip", "application/zip"),
];

type Out = Arc<Mutex<std::io::Stdout>>;
/// One chat's turn to be sent to.
type Turn = Arc<tokio::sync::Mutex<()>>;

fn locked<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// The tokens configured, newest last, kept only to take them out of
/// words: a call still in flight on the one before is covered too.
static TOKENS: Mutex<Vec<String>> = Mutex::new(Vec::new());
const TOKENS_KEPT: usize = 4;

fn remember_token(token: &str) {
    if token.len() < 8 {
        return;
    }
    let mut tokens = locked(&TOKENS);
    tokens.retain(|kept| kept != token);
    tokens.push(token.to_owned());
    let extra = tokens.len().saturating_sub(TOKENS_KEPT);
    tokens.drain(..extra);
}

/// Words with every token taken out: each token itself, and any
/// `/bot<...>` path piece, whatever it holds.
fn redact(text: &str) -> String {
    static BOT: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let mut text = text.to_owned();
    for token in locked(&TOKENS).iter() {
        text = text.replace(token.as_str(), "<redacted>");
    }
    BOT.get_or_init(|| regex::Regex::new(r"/bot[^/\s]+").expect("a sound pattern")).replace_all(&text, "/bot<redacted>").into_owned()
}

fn log(line: &str) {
    eprintln!("{}", redact(line));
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
        // so a slow send never holds a backfill, a download or a pairing.
        // The poller stops while it is configured and starts again after; a
        // configure refused before anything changed leaves it running.
        if name == method::CONFIGURE || name == method::STOP {
            if name == method::CONFIGURE {
                if let Err(refused) = parsed::<Configure>(params.clone()).and_then(|configure| checked(&configure)) {
                    plugin.answer(id, Err(refused));
                    continue;
                }
            }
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

/// `cursor.json`: the bot it is for, where the poll goes on from, and the
/// floor a fresh channel skips what came before. No token, no message text.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
struct Cursor {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    bot_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    next_offset: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    floor_ms: Option<i64>,
    /// The `/start <nonce>` claims it swallowed, by message, for as long as
    /// a link holds: one read again (the poll stopped before its offset
    /// was confirmed, a restart right after the claim) is never passed on.
    #[serde(default, skip_serializing_if = "Swallowed::is_empty")]
    swallowed: Swallowed,
}

/// A JSON file read back.
#[derive(Debug, PartialEq)]
enum Loaded<T> {
    Read(T),
    /// There is none: a fresh channel.
    Fresh,
    /// It was not JSON: moved aside, kept, and a new one may be written.
    Damaged,
    /// It is there and could not be read now: left as it is, and never
    /// written over.
    Unreadable,
}

fn load_json<T: serde::de::DeserializeOwned>(path: &Path, what: &str) -> Loaded<T> {
    match std::fs::read(path) {
        Ok(bytes) => match serde_json::from_slice(&bytes) {
            Ok(value) => Loaded::Read(value),
            Err(err) => {
                log(&format!("{what} is not readable ({err}); it is kept aside as {what}.unreadable"));
                let _ = std::fs::rename(path, path.with_extension("json.unreadable"));
                Loaded::Damaged
            }
        },
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Loaded::Fresh,
        Err(err) => {
            log(&format!("{what} could not be read ({err}); it is left as it is and not written over"));
            Loaded::Unreadable
        }
    }
}

/// What was read, or the default; and whether it may be written.
fn read_or_default<T: Default>(loaded: Loaded<T>) -> (T, bool) {
    match loaded {
        Loaded::Read(value) => (value, true),
        Loaded::Fresh | Loaded::Damaged => (T::default(), true),
        Loaded::Unreadable => (T::default(), false),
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

/// One idempotency key's send (`k:<key>`), or one message of it
/// (`u:<n>:<key>`): the prefixes keep a key from ever meeting another's piece.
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
        let (entries, writable) = read_or_default(load_json(&path, "sends.json"));
        Journal { path: writable.then_some(path), entries }
    }

    fn get(&self, key: &str) -> Option<&Entry> {
        self.entries.get(key)
    }

    /// Another bot's sends are none of this one's.
    fn clear(&mut self) {
        self.entries.clear();
        self.save();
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

/// A button sent: its token (`callback_data`), the label the member saw,
/// the chat, the message once Telegram gave its number, and the batch it
/// went out with (one message's keyboard: spent whole by one tap).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Callback {
    token: String,
    label: String,
    chat_id: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    message_id: Option<i64>,
    #[serde(default)]
    batch: String,
    at: i64,
    /// From an edit that may have landed, or may yet land late: a tap on
    /// the keyboard it was to replace never takes it (see `take_tap`).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    may_land: bool,
}

/// A rolling-window pacer: a call waits for its slot rather than drawing a
/// 429.
struct Pacer {
    most: usize,
    stamps: tokio::sync::Mutex<VecDeque<Instant>>,
}

impl Pacer {
    fn new(most: usize) -> Pacer {
        Pacer { most: most.max(1), stamps: tokio::sync::Mutex::default() }
    }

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

    /// Waits until one more call fits in the window, and counts it.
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

#[derive(Clone)]
struct Config {
    base: String,
    token: String,
    /// A request's answer.
    wait: Duration,
    /// How long Telegram is asked to hold a poll, in seconds.
    hold: u64,
    retry: Duration,
    /// The pacers' window: a minute, shorter only in tests.
    window: Duration,
    /// How long a pairing link holds: ten minutes, shorter only in tests.
    pair_ttl: Duration,
    /// How long a button may be tapped: a week, shorter only in tests.
    callback_ttl: Duration,
}

impl Default for Config {
    fn default() -> Config {
        Config {
            base: TELEGRAM.into(),
            token: String::new(),
            wait: WAIT,
            hold: POLL_HOLD_S,
            retry: RETRY_FIRST,
            window: WINDOW,
            pair_ttl: PAIR_TTL,
            callback_ttl: Duration::from_millis(CALLBACK_TTL_MS),
        }
    }
}

/// The bot, as `getMe` says.
#[derive(Clone, Debug, PartialEq)]
struct Bot {
    id: i64,
    username: String,
    /// Its name as BotFather set it (`first_name`).
    name: Option<String>,
}

impl Bot {
    /// What the member knows the bot by: its `@username`, else its name.
    fn label(&self) -> Option<String> {
        if self.username.is_empty() {
            self.name.clone()
        } else {
            Some(format!("@{}", self.username))
        }
    }

    /// Where the member opens a chat with it.
    fn chat_url(&self) -> Option<String> {
        (!self.username.is_empty()).then(|| format!("https://t.me/{}", self.username))
    }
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

/// A health with what is known of the bot on it.
fn with_bot(mut health: Health, bot: Option<&Bot>) -> Health {
    if let Some(bot) = bot {
        health.account_label = bot.label();
        health.own_address = Some(Target { kind: Address::UserId, address: bot.id.to_string() });
        health.chat_url = bot.chat_url();
    }
    health
}

/// A pairing link given out and not yet used.
struct Claim {
    nonce: String,
    expires_at: Instant,
}

struct Memory {
    seen: Seen,
    cursor: Cursor,
    /// `cursor.json` may be written (it was not there, or was read).
    cursor_writable: bool,
    cursor_changed: bool,
    /// Why the kept cursor was damaged, said once when the token checks
    /// out. One that cannot be read is said for as long as it cannot.
    cursor_note: Option<String>,
    /// The last messages in, oldest first, for `backfill`.
    recent: VecDeque<Received>,
    recent_writable: bool,
    recent_changed: bool,
    callbacks: VecDeque<Callback>,
    callbacks_writable: bool,
    /// Batches of buttons whose send or edit is still going: never pruned
    /// for age, nor too old to tap, nor taken by a tap on the keyboard
    /// they replace, until it is done (see [`Outgoing`]).
    outgoing: HashSet<String>,
    dir: Option<PathBuf>,
    health: Health,
    bot: Option<Bot>,
    claim: Option<Claim>,
    /// A claim made and not yet taken by `pair_finish`.
    claimed: Option<Paired>,
}

// --- the plugin -------------------------------------------------------------

struct Plugin {
    config: Mutex<Arc<Config>>,
    memory: Mutex<Memory>,
    journal: tokio::sync::Mutex<Journal>,
    out: Out,
    poller: Mutex<Option<JoinHandle<()>>>,
    messages: Pacer,
    actions: Pacer,
    /// One send at a time to each chat.
    chats: Mutex<HashMap<i64, Turn>>,
    saving: Mutex<()>,
    /// Woken when a pairing link is used.
    paired: tokio::sync::Notify,
    /// Configured only to check the token: nothing polled, kept or sent.
    check_only: AtomicBool,
}

/// What a poll came to.
#[derive(Debug)]
enum PollErr {
    Auth(String),
    /// Another poller uses the token (409).
    Replaced,
    /// A webhook is set on the bot (409).
    Webhook,
    /// 429, and how long Telegram asked to wait.
    RateLimited(Option<Duration>),
    /// The line: Telegram could not be reached, or did not answer in time.
    Net(String),
    Other(String),
}

impl PollErr {
    fn words(&self) -> String {
        match self {
            PollErr::Auth(words) | PollErr::Net(words) | PollErr::Other(words) => words.clone(),
            PollErr::Replaced => "another poller is using this Telegram bot token (409)".into(),
            PollErr::Webhook => "a webhook is set on this Telegram bot (409)".into(),
            PollErr::RateLimited(_) => "Telegram asked to slow down (429)".into(),
        }
    }
}

/// Why a Bot API call came to nothing: the line, or Telegram's refusal.
#[derive(Debug)]
enum ApiErr {
    Net(Net),
    Said { status: u16, description: String, retry_after: Option<Duration> },
}

impl ApiErr {
    fn said(&self, status: u16, words: &str) -> bool {
        matches!(self, ApiErr::Said { status: said, description, .. } if *said == status && description.to_ascii_lowercase().contains(words))
    }
}

/// One message (or signal) of a send, in order.
#[derive(Debug, PartialEq)]
enum Unit {
    /// Cosmetic: dropped when the window is full.
    Typing,
    Reaction { to: String, emoji: String },
    Text(String),
    Location { lat: f64, lon: f64 },
    Media(Media),
}

impl Unit {
    fn is_message(&self) -> bool {
        matches!(self, Unit::Text(_) | Unit::Location { .. } | Unit::Media(_))
    }
}

#[derive(Debug, PartialEq)]
struct Media {
    /// The Bot API method: `sendPhoto`, `sendVoice`, `sendAudio`,
    /// `sendVideo`, `sendDocument`.
    method: &'static str,
    /// The form field the file goes in.
    field: &'static str,
    source: Source,
    mime: String,
    name: String,
    caption: Option<String>,
}

#[derive(Debug, PartialEq)]
enum Source {
    Path(PathBuf),
    Data(Vec<u8>),
}

/// What one post of a message came to.
enum Posted {
    Accepted(i64),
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
                cursor_writable: true,
                cursor_changed: false,
                cursor_note: None,
                recent: VecDeque::new(),
                recent_writable: true,
                recent_changed: false,
                callbacks: VecDeque::new(),
                callbacks_writable: true,
                outgoing: HashSet::new(),
                dir: None,
                health: Health::of(HealthState::NeedsSetup, Some("not configured yet".to_owned())),
                bot: None,
                claim: None,
                claimed: None,
            }),
            journal: tokio::sync::Mutex::default(),
            out,
            poller: Mutex::default(),
            messages: Pacer::new(MESSAGES_PER_MINUTE),
            actions: Pacer::new(ACTIONS_PER_MINUTE),
            chats: Mutex::default(),
            saving: Mutex::new(()),
            paired: tokio::sync::Notify::new(),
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
                let mut error = json!({ "code": code, "message": redact(&message) });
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
            method::HEALTH => {
                let memory = locked(&self.memory);
                Ok(serde_json::to_value(with_bot(memory.health.clone(), memory.bot.as_ref())).unwrap_or_default())
            }
            method::SEND => self.send(parsed(params)?).await,
            method::EDIT => self.edit(parsed(params)?).await,
            method::DELETE => self.delete(parsed(params)?).await,
            method::RESOLVE => {
                let address: Target = parsed(params.get("address").cloned().unwrap_or(Value::Null))?;
                Ok(resolve(&address))
            }
            method::PAIR_START => self.pair_start().await,
            method::PAIR_FINISH => self.pair_finish().await,
            method::PAIR_CANCEL => Ok(self.pair_cancel()),
            method::FETCH_MEDIA => self.fetch_media(parsed(params)?).await,
            method::BACKFILL => Ok(self.backfill(&parsed(params)?)),
            method::SET_PROFILE_PHOTO => self.set_profile_photo(parsed(params)?).await,
            method::STOP => {
                self.save_memory();
                Ok(json!({}))
            }
            _ => Err(fail(code::NOT_SUPPORTED, format!("`{name}` is not something this plugin does"))),
        }
    }

    /// How it is now; passed on when it changed. Only `configure` and the
    /// live poll change it: a refused send, edit, delete or download says
    /// why in its own answer.
    fn set_health(&self, state: HealthState, reason: Option<String>) {
        self.set_trouble(state, reason, Trouble::default());
    }

    /// How it is, with what the trouble is and what is known of the bot:
    /// the reason plain and short, every word redacted.
    fn set_trouble(&self, state: HealthState, reason: Option<String>, trouble: Trouble) {
        let mut health = Health::of(state, reason.map(|reason| redact(&reason).chars().take(REASON_MOST).collect()));
        health.error_kind = trouble.error_kind.map(str::to_owned);
        health.detail = trouble.detail.map(|detail| redact(&detail));
        health.retry_after_ms = trouble.retry_after_ms;
        health.invalid = trouble.invalid;
        let (health, changed) = {
            let mut memory = locked(&self.memory);
            let health = with_bot(health, memory.bot.as_ref());
            let changed = memory.health != health;
            memory.health = health.clone();
            (health, changed)
        };
        if changed {
            self.notify(method::HEALTH_CHANGED, health);
        }
    }

    fn check_only(&self) -> bool {
        self.check_only.load(Ordering::Relaxed)
    }

    async fn configure(&self, configure: Configure) -> Result<Value, Fail> {
        let config = checked(&configure)?;
        remember_token(&config.token);
        *locked(&self.config) = Arc::new(config.clone());
        {
            // Another token may be another bot: what was known of it goes,
            // and a `pair_finish` waiting on it hears so at once.
            let mut memory = locked(&self.memory);
            memory.bot = None;
            memory.claim = None;
            memory.claimed = None;
        }
        self.paired.notify_waiters();
        self.check_only.store(configure.check_only, Ordering::Relaxed);
        if configure.check_only {
            // Only the token checked: no poll, no webhook removed (that
            // would change the bot), nothing read or written, nothing sent.
            if config.token.is_empty() {
                let trouble = Trouble { invalid: vec!["bot_token".into()], ..Trouble::of("missing_fields") };
                self.set_trouble(HealthState::NeedsSetup, Some("the Telegram bot token is not set".to_owned()), trouble);
                return Ok(json!({}));
            }
            match self.identify(&config).await {
                Ok(_) => self.set_health(HealthState::Ok, None),
                Err(why) => {
                    let (state, reason, trouble) = trouble_of(&why);
                    // A check that could not reach Telegram is a failure,
                    // not a running channel's passing trouble.
                    let state = if state == HealthState::Degraded && matches!(why, PollErr::Net(_) | PollErr::Other(_)) { HealthState::Failing } else { state };
                    self.set_trouble(state, Some(reason), trouble);
                }
            }
            return Ok(json!({}));
        }
        self.load_memory(&configure.data_dir).await;
        self.save_memory();
        if config.token.is_empty() {
            self.set_health(HealthState::NeedsSetup, Some("the Telegram bot token is not set".to_owned()));
            return Ok(json!({}));
        }
        match self.identify(&config).await {
            Ok(_) => {
                self.delete_webhook(&config).await;
                self.healthy();
            }
            Err(why) => self.poll_failed(&why),
        }
        Ok(json!({}))
    }

    /// All is well with Telegram: `Ok`, unless the kept cursor cannot be
    /// read (said for as long as it cannot) or was damaged (said once).
    fn healthy(&self) {
        let note = {
            let mut memory = locked(&self.memory);
            let damaged = memory.cursor_note.take();
            if memory.cursor_writable { damaged } else { Some(CURSOR_UNREADABLE.to_owned()) }
        };
        match note {
            Some(note) => self.set_health(HealthState::Degraded, Some(note)),
            None => self.set_health(HealthState::Ok, None),
        }
    }

    /// What is kept in `data_dir`, read once per folder. Only a missing
    /// `cursor.json` is a fresh channel: one there and unreadable is never
    /// written over, and one damaged is kept aside.
    async fn load_memory(&self, data_dir: &str) {
        if data_dir.is_empty() {
            let mut memory = locked(&self.memory);
            if memory.dir.is_none() && memory.cursor == Cursor::default() {
                memory.cursor.floor_ms = Some(now_ms() - FLOOR_SKEW_MS);
            }
            return;
        }
        let dir = PathBuf::from(data_dir);
        if locked(&self.memory).dir.as_ref() == Some(&dir) {
            return;
        }
        let _ = std::fs::create_dir_all(&dir);
        *self.journal.lock().await = Journal::load(dir.join("sends.json"));
        let cursor = load_json::<Cursor>(&dir.join("cursor.json"), "cursor.json");
        let (recent, recent_writable) = read_or_default(load_json::<Vec<Received>>(&dir.join("recent.json"), "recent.json"));
        let (callbacks, callbacks_writable) = read_or_default(load_json::<Vec<Callback>>(&dir.join("callbacks.json"), "callbacks.json"));
        let mut memory = locked(&self.memory);
        let (cursor, writable, note) = match cursor {
            Loaded::Read(cursor) => (cursor, true, None),
            Loaded::Fresh => (Cursor { floor_ms: Some(now_ms() - FLOOR_SKEW_MS), ..Cursor::default() }, true, None),
            Loaded::Damaged => (Cursor::default(), true, Some("cursor.json was damaged and is kept aside; polling goes on from what Telegram last confirmed".to_owned())),
            Loaded::Unreadable => (Cursor::default(), false, None),
        };
        memory.cursor = cursor;
        memory.cursor_writable = writable;
        memory.cursor_changed = true;
        memory.cursor_note = note;
        memory.recent = recent.into_iter().rev().take(RECENT_MOST).rev().collect();
        memory.recent_writable = recent_writable;
        memory.recent_changed = false;
        let ids: Vec<String> = memory.recent.iter().filter_map(|received| received.id.clone()).collect();
        for id in ids {
            memory.seen.insert(&id);
        }
        memory.callbacks = callbacks.into_iter().rev().take(CALLBACKS_MOST).rev().collect();
        memory.callbacks_writable = callbacks_writable;
        memory.dir = Some(dir);
        drop(memory);
        // Taps on buttons this old are never taken: they go now.
        self.save_callbacks();
    }

    /// `getMe`, within [`PROBE_WAIT`]: the bot, kept.
    async fn identify(&self, config: &Config) -> Result<Bot, PollErr> {
        let wait = config.wait.min(PROBE_WAIT);
        let said = match tokio::time::timeout(PROBE_WAIT, api(config, "getMe", &json!({}), wait)).await {
            Ok(said) => said.map_err(poll_err)?,
            Err(_) => return Err(PollErr::Net(format!("Telegram did not answer within {} s", PROBE_WAIT.as_secs()))),
        };
        let id = said.get("id").and_then(Value::as_i64).filter(|id| *id > 0).ok_or_else(|| PollErr::Other("Telegram gave no bot id".into()))?;
        let username = said.get("username").and_then(Value::as_str).filter(|name| username_ok(name)).unwrap_or_default().to_owned();
        let name = said.get("first_name").and_then(Value::as_str).map(str::trim).filter(|name| !name.is_empty()).map(|name| name.chars().take(64).collect());
        let bot = Bot { id, username, name };
        // A check keeps nothing: what is kept is never bound to the bot.
        if !self.check_only() {
            self.bind(bot.id).await;
        }
        locked(&self.memory).bot = Some(bot.clone());
        Ok(bot)
    }

    /// What is kept is this bot's: another bot's offset, messages, buttons
    /// and sends mean nothing to it, so a channel pointed at another bot
    /// starts fresh, with a new floor.
    async fn bind(&self, bot: i64) {
        let reset = {
            let mut memory = locked(&self.memory);
            match memory.cursor.bot_id {
                Some(kept) if kept == bot => false,
                Some(_) => {
                    memory.cursor = Cursor { bot_id: Some(bot), next_offset: None, floor_ms: Some(now_ms() - FLOOR_SKEW_MS), ..Cursor::default() };
                    memory.cursor_changed = true;
                    memory.recent.clear();
                    memory.recent_changed = true;
                    memory.seen = Seen::new(SEEN_MOST);
                    memory.callbacks.clear();
                    true
                }
                None => {
                    memory.cursor.bot_id = Some(bot);
                    memory.cursor_changed = true;
                    false
                }
            }
        };
        if reset {
            log("the bot token is for another bot: its offset, messages, buttons and sends start fresh");
            self.journal.lock().await.clear();
            self.save_callbacks();
        }
        self.save_memory();
    }

    /// No webhook on the bot, so `getUpdates` is never refused for one.
    /// Updates waiting are kept.
    async fn delete_webhook(&self, config: &Config) {
        let wait = config.wait.min(PROBE_WAIT);
        match tokio::time::timeout(PROBE_WAIT, api(config, "deleteWebhook", &json!({ "drop_pending_updates": false }), wait)).await {
            Ok(Ok(_)) => {}
            Ok(Err(err)) => log(&format!("the bot's webhook could not be removed: {}", err_words(&err))),
            Err(_) => log("the bot's webhook could not be removed: Telegram did not answer"),
        }
    }

    // --- in -----------------------------------------------------------------

    fn start_poller(self: &Arc<Self>) {
        if self.config().token.is_empty() || self.check_only() {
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

    /// `recent.json` when the ring changed, then `cursor.json` when it did,
    /// each written whole, and `cursor.json` only once `recent.json` is
    /// saved: the kept offset never gets ahead of the kept ring, so a
    /// message kept but not yet confirmed comes again after a crash and is
    /// known by its id. A file not written stays marked changed, and the
    /// next save tries it again. (When `recent.json` was unreadable at load
    /// and is left untouched, `cursor.json` is still written.)
    fn save_memory(&self) {
        let _saving = locked(&self.saving);
        let (dir, cursor, recent) = {
            let mut memory = locked(&self.memory);
            let cursor = (memory.cursor_writable && memory.cursor_changed).then(|| memory.cursor.clone());
            let recent = (memory.recent_writable && memory.recent_changed).then(|| memory.recent.iter().cloned().collect::<Vec<_>>());
            if memory.dir.is_some() {
                memory.cursor_changed = false;
                memory.recent_changed = false;
            }
            (memory.dir.clone(), cursor, recent)
        };
        let Some(dir) = dir else { return };
        let recent_saved = match recent {
            Some(recent) => save_json(&dir.join("recent.json"), &recent, "recent.json"),
            None => true,
        };
        let cursor_saved = match cursor {
            Some(cursor) if recent_saved => save_json(&dir.join("cursor.json"), &cursor, "cursor.json"),
            Some(_) => false,
            None => true,
        };
        if !recent_saved || !cursor_saved {
            let mut memory = locked(&self.memory);
            memory.recent_changed |= !recent_saved;
            memory.cursor_changed |= !cursor_saved;
        }
    }

    /// `callbacks.json`, without buttons too old to tap.
    fn save_callbacks(&self) {
        self.save_callbacks_with(|_, _| true);
    }

    /// `callbacks.json` after `edit` (given the one `now` the old are
    /// pruned against), or nothing written when it changed nothing. A
    /// button stamped `now` by `edit` is never pruned by the same save, however
    /// long its message took to go; nor is one of a batch still going out,
    /// whoever saves.
    fn save_callbacks_with(&self, edit: impl FnOnce(&mut Memory, i64) -> bool) {
        let ttl = self.config().callback_ttl.as_millis() as i64;
        let _saving = locked(&self.saving);
        let (dir, callbacks) = {
            let mut memory = locked(&self.memory);
            let now = now_ms();
            if !edit(&mut memory, now) {
                return;
            }
            let horizon = now.saturating_sub(ttl);
            let Memory { callbacks, outgoing, .. } = &mut *memory;
            callbacks.retain(|callback| callback.at >= horizon || outgoing.contains(&callback.batch));
            (memory.dir.clone().filter(|_| memory.callbacks_writable), memory.callbacks.iter().cloned().collect::<Vec<_>>())
        };
        if let Some(dir) = dir {
            save_json(&dir.join("callbacks.json"), &callbacks, "callbacks.json");
        }
    }

    /// The long poll, kept going: after a refusal or a lost line it asks
    /// again from the same offset after a growing, jittered wait (or as
    /// long as Telegram asked, when it said).
    async fn poll_loop(self: Arc<Self>) {
        let config = self.config();
        let mut wait = config.retry;
        loop {
            let started = Instant::now();
            let polled = match self.bot() {
                Some(bot) => self.poll_once(&config, &bot).await,
                None => self.identify(&config).await.map(|_| true),
            };
            let asked = match polled {
                Ok(moved) => {
                    self.healthy();
                    wait = config.retry;
                    // Nothing came, or nothing new: never ask again at once.
                    if !moved && started.elapsed() < POLL_GAP {
                        tokio::time::sleep(POLL_GAP).await;
                    }
                    continue;
                }
                Err(why) => {
                    self.poll_failed(&why);
                    match why {
                        PollErr::Webhook => {
                            self.delete_webhook(&config).await;
                            None
                        }
                        PollErr::RateLimited(asked) => asked,
                        _ => None,
                    }
                }
            };
            tokio::time::sleep(jittered(wait).max(asked.unwrap_or_default())).await;
            wait = (wait * 2).min(RETRY_MOST.max(config.retry));
        }
    }

    fn bot(&self) -> Option<Bot> {
        locked(&self.memory).bot.clone()
    }

    fn poll_failed(&self, why: &PollErr) {
        log(&format!("the poll failed: {}", why.words()));
        let (state, reason, trouble) = trouble_of(why);
        self.set_trouble(state, Some(reason), trouble);
    }

    /// One `getUpdates` from the kept offset, what it held passed on, and
    /// the offset kept after: the batch's highest `update_id` + 1, even when
    /// that is lower than before (after a quiet week Telegram numbers its
    /// updates afresh, from anywhere, and answers an offset past its end
    /// with its oldest updates, confirming none). Whether it moved: the
    /// offset changed, or something new came in.
    async fn poll_once(&self, config: &Config, bot: &Bot) -> Result<bool, PollErr> {
        let (offset, floor) = {
            let memory = locked(&self.memory);
            (memory.cursor.next_offset, memory.cursor.floor_ms)
        };
        let mut body = json!({ "limit": POLL_LIMIT, "timeout": config.hold, "allowed_updates": ALLOWED_UPDATES });
        if let Some(offset) = offset {
            body["offset"] = json!(offset);
        }
        let wait = Duration::from_secs(config.hold) + POLL_SLACK.max(config.wait);
        let said = api(config, "getUpdates", &body, wait).await.map_err(poll_err)?;
        let Some(updates) = said.as_array() else { return Err(PollErr::Other("Telegram's updates were not a list".into())) };
        let mut new = 0;
        for update in updates {
            if update.get("update_id").and_then(Value::as_i64).is_some() && self.take_update(config, bot, update, floor).await {
                new += 1;
            }
        }
        let next = updates.iter().filter_map(|update| update.get("update_id").and_then(Value::as_i64)).max().map(|most| most + 1);
        let moved = {
            let mut memory = locked(&self.memory);
            let moved = next.is_some_and(|next| memory.cursor.next_offset != Some(next));
            if let Some(next) = next.filter(|_| moved) {
                if offset.is_some_and(|offset| next < offset) {
                    log(&format!("Telegram numbered its updates afresh: the offset goes back from {} to {next}", offset.unwrap_or_default()));
                }
                memory.cursor.next_offset = Some(next);
                memory.cursor_changed = true;
            }
            // Caught up: from now on nothing is skipped, even if this
            // machine's clock ran fast when the floor was set.
            if updates.is_empty() && memory.cursor.floor_ms.is_some() {
                memory.cursor.floor_ms = None;
                memory.cursor_changed = true;
            }
            moved
        };
        self.save_memory();
        Ok(moved || new > 0)
    }

    /// One update taken: whether anything new came of it.
    async fn take_update(&self, config: &Config, bot: &Bot, update: &Value, floor: Option<i64>) -> bool {
        if let Some(message) = update.get("message") {
            if self.was_swallowed(bot, message) {
                return false;
            }
            if self.try_claim(bot, message) {
                return true;
            }
            read_message(message, false, bot.id).filter(|received| after_floor(received.at, floor)).is_some_and(|received| self.pass_on(received))
        } else if let Some(message) = update.get("edited_message") {
            if self.was_swallowed(bot, message) {
                return false;
            }
            read_message(message, true, bot.id).filter(|received| after_floor(received.at, floor)).is_some_and(|received| self.pass_on(received))
        } else if let Some(query) = update.get("callback_query") {
            self.take_tap(config, bot, query).await
        } else if let Some(reaction) = update.get("message_reaction") {
            let mut new = false;
            for received in read_reaction(reaction, bot.id).into_iter().filter(|received| after_floor(received.at, floor)) {
                new |= self.pass_on(received);
            }
            new
        } else {
            false
        }
    }

    /// Passed on, when it is new.
    fn pass_on(&self, received: Received) -> bool {
        match self.take(received) {
            Some(received) => {
                self.notify(method::RECEIVED, received);
                true
            }
            None => false,
        }
    }

    /// A message passed on once: the first time its id is seen. It is kept
    /// for `backfill`.
    fn take(&self, received: Received) -> Option<Received> {
        let mut memory = locked(&self.memory);
        if let Some(id) = received.id.as_deref() {
            if !memory.seen.insert(id) {
                return None;
            }
        }
        memory.recent.push_back(received.clone());
        while memory.recent.len() > RECENT_MOST {
            memory.recent.pop_front();
        }
        memory.recent_changed = true;
        Some(received)
    }

    /// Whether a message is a claim this channel swallowed before (kept in
    /// `cursor.json`, so a restart reading it again never passes it on).
    fn was_swallowed(&self, bot: &Bot, message: &Value) -> bool {
        let (Some(chat), Some(id)) = (message.pointer("/chat/id").and_then(Value::as_i64), message.get("message_id").and_then(Value::as_i64)) else { return false };
        locked(&self.memory).cursor.swallowed.contains(&message_ref(bot.id, chat, id), now_ms())
    }

    /// A `/start <nonce>` in a private chat with the bot that matches the
    /// pairing link given out, unexpired: the link is used up and the
    /// sender is the owner. Nothing is sent back: the agent says what it
    /// says, on `channel_send`. True when it claimed the bot. The
    /// link's nonce posted in a group claims nothing and voids the link, so
    /// no one who saw it there can claim it in private. Anything else (a
    /// wrong guess anywhere, a late or used link) claims nothing and leaves
    /// a pending link as it was.
    fn try_claim(&self, bot: &Bot, message: &Value) -> bool {
        let Some(payload) = message.get("text").and_then(Value::as_str).and_then(|text| start_payload(text, &bot.username)) else { return false };
        let private = message.pointer("/chat/type").and_then(Value::as_str) == Some("private");
        let owner = message.get("from").and_then(|from| from.get("id").and_then(Value::as_i64).filter(|id| *id > 0 && *id != bot.id).map(|id| (from, id)));
        if private && owner.is_none() {
            return false;
        }
        {
            let mut memory = locked(&self.memory);
            let Some(claim) = memory.claim.as_ref() else { return false };
            if Instant::now() >= claim.expires_at {
                memory.claim = None;
                return false;
            }
            if !pill_plugin::same(payload.as_bytes(), claim.nonce.as_bytes()) {
                return false;
            }
            memory.claim = None;
            let Some((from, from_id)) = owner.filter(|_| private) else {
                // Void, and said to a `pair_finish` waiting, with why.
                memory.claimed = Some(Paired { voided: true, reason: Some(VOIDED_IN_GROUP.to_owned()), chat_url: bot.chat_url(), ..Paired::default() });
                drop(memory);
                log("the pairing link was posted outside a private chat: it is void, and claims nothing");
                self.paired.notify_waiters();
                return false;
            };
            memory.claimed = Some(Paired {
                paired: true,
                member_address: Some(Target { kind: Address::UserId, address: from_id.to_string() }),
                own_address: Some(Target { kind: Address::UserId, address: bot.id.to_string() }),
                label: Some(name_of(from).unwrap_or_else(|| from_id.to_string())),
                chat_url: bot.chat_url(),
                ..Paired::default()
            });
            // Kept before anyone hears of the claim: what it sets off (its
            // own line written, the channel started again) may read it again.
            if let (Some(chat), Some(id)) = (message.pointer("/chat/id").and_then(Value::as_i64), message.get("message_id").and_then(Value::as_i64)) {
                let now = now_ms();
                memory.cursor.swallowed.prune(now);
                memory.cursor.swallowed.insert(&message_ref(bot.id, chat, id), now);
                memory.cursor_changed = true;
            }
        }
        self.save_memory();
        self.paired.notify_waiters();
        true
    }

    /// A button tap: always answered, so Telegram stops its spinner. It is
    /// passed on as the button's label only when the token is one this bot
    /// sent to that chat (and that message, once known) and is not too old;
    /// then (and for an old one) the whole keyboard it was in is spent and
    /// taken off. A tap on a message sent inline (no `message`) is never
    /// one of ours. Passed on before anything is spent: a tap cut off
    /// between the two comes again and is known by its id.
    async fn take_tap(&self, config: &Config, bot: &Bot, query: &Value) -> bool {
        let Some(query_id) = query.get("id").and_then(Value::as_str).filter(|id| !id.is_empty()) else { return false };
        if let Err(err) = api(config, "answerCallbackQuery", &json!({ "callback_query_id": query_id }), config.wait).await {
            log(&format!("a button tap could not be answered: {}", err_words(&err)));
        }
        let token = query.get("data").and_then(Value::as_str).unwrap_or_default();
        let (Some(chat), Some(message)) = (query.pointer("/message/chat/id").and_then(Value::as_i64), query.pointer("/message/message_id").and_then(Value::as_i64)) else {
            log("a button tap on no message of this bot's was dropped");
            return false;
        };
        let Some(from) = query.get("from") else { return false };
        let Some(from_id) = from.get("id").and_then(Value::as_i64).filter(|id| *id > 0 && *id != bot.id) else { return false };
        let found = {
            let memory = locked(&self.memory);
            memory
                .callbacks
                .iter()
                .find(|callback| !token.is_empty() && callback.token == token && callback.chat_id == chat && callback.message_id.is_none_or(|sent| sent == message))
                .map(|callback| (callback.clone(), memory.outgoing.contains(&callback.batch)))
        };
        let Some((callback, going)) = found else {
            log("a button tap that was not one this bot sent there was dropped");
            return false;
        };
        // A tap on a message still going out is as fresh as its message.
        let new = if !going && now_ms().saturating_sub(callback.at) > config.callback_ttl.as_millis() as i64 {
            log("a tap on a button too old to take was dropped");
            false
        } else {
            let tapped = message_ref(bot.id, chat, message);
            let received = Received {
                from: Target { kind: Address::UserId, address: from_id.to_string() },
                parts: vec![Part::text(callback.label.clone())],
                at: now_ms(),
                id: Some(format!("{tapped}:tap:{query_id}")),
                thread_hint: None,
                conversation: Some(conversation_of(chat, query.pointer("/message/chat"))),
                event: InboundEvent::Message,
                reply_to: Some(tapped),
                transport: None,
                from_name: name_of(from),
                from_handle: username_of(from),
                reply_to_text: tapped_text(query),
            };
            self.pass_on(received)
        };
        {
            // An edit still going out on this message keeps its new
            // buttons, and so does one that may have landed or land late
            // (no sure answer, or a server error): its keyboard may be
            // about to replace the one tapped, and were they taken here,
            // the clear below landing first would leave that keyboard
            // showing with none of its taps known. Never shown, they age
            // out.
            let mut memory = locked(&self.memory);
            let Memory { callbacks, outgoing, .. } = &mut *memory;
            callbacks.retain(|other| {
                let same_batch = !callback.batch.is_empty() && other.batch == callback.batch;
                let spared = other.may_land || outgoing.contains(&other.batch);
                let same_message = other.chat_id == chat && other.message_id == Some(message) && !spared;
                !(other.token == callback.token || same_batch || same_message)
            });
        }
        self.save_callbacks();
        let body = json!({ "chat_id": chat, "message_id": message, "reply_markup": { "inline_keyboard": [] } });
        if let Err(err) = api(config, "editMessageReplyMarkup", &body, config.wait).await {
            log(&format!("a tapped message's buttons could not be taken off: {}", err_words(&err)));
        }
        new
    }

    /// What came in since `since`, from the messages kept: Telegram is
    /// never asked again, and the live poll goes on undisturbed.
    fn backfill(&self, backfill: &Backfill) -> Value {
        let received: Vec<Received> = locked(&self.memory).recent.iter().filter(|received| received.at >= backfill.since).cloned().collect();
        json!({ "received": received })
    }

    // --- pairing --------------------------------------------------------------

    /// The bot, as known, else asked of Telegram now.
    async fn bot_now(&self, config: &Config) -> Result<Bot, Fail> {
        match self.bot() {
            Some(bot) => Ok(bot),
            None => self.identify(config).await.map_err(|why| match why {
                PollErr::Auth(words) => fail(code::AUTH_FAILED, words),
                other => fail(code::PROVIDER, format!("Telegram could not be reached: {}", other.words())),
            }),
        }
    }

    async fn pair_start(&self) -> Result<Value, Fail> {
        let config = self.config();
        if config.token.is_empty() {
            return Err(fail(code::AUTH_FAILED, "the Telegram bot token is not set"));
        }
        let bot = self.bot_now(&config).await?;
        if bot.username.is_empty() {
            return Err(fail(code::PROVIDER, "Telegram gave this bot no username to link to"));
        }
        let nonce = nonce()?;
        {
            let mut memory = locked(&self.memory);
            memory.claim = Some(Claim { nonce: nonce.clone(), expires_at: Instant::now() + config.pair_ttl });
            memory.claimed = None;
        }
        let show = Pairing { kind: "link".into(), value: format!("https://t.me/{}?start={nonce}", bot.username), code: Some(format!("/start {nonce}")), to: Some(format!("@{}", bot.username)) };
        Ok(json!({ "show": show }))
    }

    /// Waits for the link to be used, while it holds (and within the host's
    /// wait): who claimed the bot, else not paired.
    async fn pair_finish(&self) -> Result<Value, Fail> {
        let deadline = Instant::now() + PAIR_WAIT;
        loop {
            let notified = self.paired.notified();
            tokio::pin!(notified);
            let _ = notified.as_mut().enable();
            let until = {
                let mut memory = locked(&self.memory);
                if let Some(paired) = memory.claimed.take() {
                    return Ok(serde_json::to_value(paired).unwrap_or_default());
                }
                match memory.claim.as_ref().map(|claim| claim.expires_at) {
                    None => return Ok(serde_json::to_value(Paired::default()).unwrap_or_default()),
                    Some(expires_at) if Instant::now() >= expires_at => {
                        memory.claim = None;
                        return Ok(serde_json::to_value(Paired::default()).unwrap_or_default());
                    }
                    Some(expires_at) => expires_at.min(deadline),
                }
            };
            if Instant::now() >= deadline {
                return Ok(serde_json::to_value(Paired::default()).unwrap_or_default());
            }
            tokio::select! {
                _ = &mut notified => {}
                _ = tokio::time::sleep_until(until) => {}
            }
        }
    }

    /// The link given out is void: it claims nothing from now on, a claim
    /// made and not yet taken is dropped, and a `pair_finish` waiting on
    /// it hears so at once. Nothing given out: nothing to do.
    fn pair_cancel(&self) -> Value {
        {
            let mut memory = locked(&self.memory);
            memory.claim = None;
            memory.claimed = None;
        }
        self.paired.notify_waiters();
        json!({})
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
        if config.token.is_empty() {
            return Err(fail(code::AUTH_FAILED, "the Telegram bot token is not set"));
        }
        let dest = PathBuf::from(&fetch.dest);
        match std::fs::symlink_metadata(&dest) {
            Ok(meta) if !meta.file_type().is_file() => return Err(fail(code::INVALID_PARAMS, format!("{} is not a plain file", dest.display()))),
            Ok(_) => {}
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => return Err(fail(code::PROVIDER, format!("{}: {err}", dest.display()))),
        }
        if !media_ref_ok(&fetch.media_ref) {
            return Err(fail(code::INVALID_PARAMS, "not a Telegram file id"));
        }
        let most = fetch.max_bytes.min(MEDIA_MOST);
        // Hop one: where the file is, and how big.
        let said = api(&config, "getFile", &json!({ "file_id": fetch.media_ref }), config.wait).await.map_err(|err| match err {
            ApiErr::Said { status: 400, description, .. } if description.to_ascii_lowercase().contains("file is too big") => fail(code::REFUSED, format!("the file is too big for a bot to fetch (400): {description}")),
            ApiErr::Said { status: 400, description, .. } => fail(code::PROVIDER, format!("Telegram has no such file, or no longer (400): {description}")),
            other => refusal(other),
        })?;
        let path = said.get("file_path").and_then(Value::as_str).unwrap_or_default().to_owned();
        if !file_path_ok(&path) {
            return Err(fail(code::PROVIDER, "Telegram gave no usable path for the file"));
        }
        let file_size = said.get("file_size").and_then(Value::as_u64);
        if let Some(size) = file_size.filter(|size| *size > most) {
            return Err(fail(code::REFUSED, format!("the file is {size} bytes, over the {most} allowed")));
        }
        // Hop two: the bytes, through the proxy. A redirect is never
        // followed: the token goes nowhere else.
        let url = format!("{}/file/bot{}/{path}", config.base, config.token);
        let response = request("GET", &url, &[], empty(), None, config.wait).await.map_err(|net| fail(code::PROVIDER, format!("the file could not be fetched: {}", net.words())))?;
        let status = response.status().as_u16();
        if !(200..300).contains(&status) {
            let why = match status {
                401 => format!("Telegram refused the bot token for the file ({status})"),
                404 | 410 => format!("the file is gone ({status})"),
                300..=399 => format!("the file's address redirected ({status}), which is never followed"),
                _ => format!("the file's address answered {status}"),
            };
            return Err(fail(if status == 401 { code::AUTH_FAILED } else { code::PROVIDER }, why));
        }
        let typed = response.headers().get("content-type").and_then(|value| value.to_str().ok()).and_then(|value| value.split(';').next()).map(|value| value.trim().to_ascii_lowercase()).filter(|value| !value.is_empty() && value != "application/octet-stream");
        let mime = typed.or_else(|| mime_of_name(&path).map(str::to_owned));
        let mut file = open_dest(&dest).map_err(|why| fail(code::PROVIDER, why))?;
        let mut body = response.into_body();
        let mut size: u64 = 0;
        loop {
            let frame = match tokio::time::timeout(IDLE, body.frame()).await {
                Err(_) => return Err(fail(code::PROVIDER, "the download stalled")),
                Ok(None) => break,
                Ok(Some(Err(err))) => return Err(fail(code::PROVIDER, format!("the download broke off: {err}"))),
                Ok(Some(Ok(frame))) => frame,
            };
            let Ok(data) = frame.into_data() else { continue };
            size += data.len() as u64;
            if size > most {
                return Err(fail(code::PROVIDER, format!("media integrity check failed: the file is over the {most} bytes allowed")));
            }
            file.write_all(&data).map_err(|err| fail(code::PROVIDER, format!("{}: {err}", dest.display())))?;
        }
        file.flush().map_err(|err| fail(code::PROVIDER, format!("{}: {err}", dest.display())))?;
        drop(file);
        if file_size.is_some_and(|want| want != size) {
            return Err(fail(code::PROVIDER, "media integrity check failed: the file is not the size Telegram said"));
        }
        Ok(json!({ "size": size, "mime": mime }))
    }

    // --- out ----------------------------------------------------------------

    fn chat_turn(&self, chat: i64) -> Turn {
        let mut chats = locked(&self.chats);
        if chats.len() > 1024 {
            chats.retain(|_, lock| Arc::strong_count(lock) > 1);
        }
        chats.entry(chat).or_default().clone()
    }

    async fn send(&self, send: Send) -> Result<Value, Fail> {
        let config = self.config();
        if config.token.is_empty() {
            return Err(fail(code::AUTH_FAILED, "the Telegram bot token is not set"));
        }
        let chat = chat_of(&send.to, send.conversation.as_ref())?;
        let bot = self.bot_now(&config).await?;
        // One send at a time to a chat, the idempotency key looked up
        // within it: a second copy of a send waits for the first's outcome.
        let lock = self.chat_turn(chat);
        let _one_at_a_time = lock.lock().await;
        let key = send.idempotency_key.clone().filter(|key| !key.trim().is_empty());
        if let Some(key) = &key {
            if let Some(entry) = self.journal.lock().await.get(&format!("k:{key}")).cloned() {
                return Ok(sent(&entry.id, entry.state));
            }
        }
        let units = plan(&send)?;
        let first = units.iter().position(Unit::is_message);
        let last = units.iter().rposition(Unit::is_message);
        if !send.buttons.is_empty() && last.is_none() {
            return Err(fail(code::INVALID_PARAMS, "buttons go on a message"));
        }
        let threaded = send.reply_to.as_deref().filter(|id| !id.trim().is_empty()).and_then(|id| match message_in(id, bot.id, chat) {
            Ok(number) => Some(number),
            Err(why) => {
                log(&format!("the message replied to is not threaded on: {why}"));
                None
            }
        });
        // The buttons' tokens are kept before the message goes, so a tap
        // is known however soon it comes, as one batch: one tap spends all.
        let batch = batch()?;
        let buttons = buttons_of(chat, None, &send.buttons, &batch)?;
        let markup = (!buttons.is_empty()).then(|| keyboard(&buttons));
        let mut outgoing = self.remember_buttons(&buttons, &batch);
        let mut last_id = String::new();
        // Messages are numbered alone (`u:<n>:<key>`): typing and
        // reactions never shift a message's number.
        let mut n = 0;
        for (at, unit) in units.iter().enumerate() {
            match unit {
                Unit::Typing => self.typing(&config, chat).await,
                Unit::Reaction { to, emoji } => {
                    if let Err(failed) = self.react(&config, bot.id, chat, to, emoji).await {
                        outgoing.forget();
                        return Err(failed);
                    }
                }
                Unit::Text(_) | Unit::Location { .. } | Unit::Media(_) => {
                    let sub = key.as_ref().map(|key| format!("u:{n}:{key}"));
                    n += 1;
                    if let Some(sub) = &sub {
                        let done = self.journal.lock().await.get(sub).cloned();
                        match done {
                            Some(Entry { id, state: SendState::Accepted, .. }) => {
                                last_id = id;
                                continue;
                            }
                            // Never sent blind again.
                            Some(Entry { state: SendState::Uncertain, .. }) => {
                                outgoing.forget();
                                return Ok(sent("", SendState::Uncertain));
                            }
                            None => {}
                        }
                    }
                    let reply = if Some(at) == first { threaded } else { None };
                    let markup = if Some(at) == last { markup.as_ref() } else { None };
                    self.messages.take(config.window).await;
                    match post(&config, chat, unit, reply, markup).await {
                        Posted::Accepted(number) => {
                            let id = message_ref(bot.id, chat, number);
                            if let Some(sub) = sub {
                                self.journal.lock().await.put(sub, id.clone(), SendState::Accepted);
                            }
                            if markup.is_some() {
                                outgoing.settle(number);
                            }
                            last_id = id;
                        }
                        Posted::Uncertain(why) => {
                            // It may have landed. Carrying the buttons, they
                            // are kept and age from now (as `outgoing` ends);
                            // not (it is not the last message), they never
                            // went out.
                            log(&format!("a message may or may not have landed: {why}"));
                            if markup.is_none() {
                                outgoing.forget();
                            }
                            let mut journal = self.journal.lock().await;
                            if let Some(sub) = sub {
                                journal.put(sub, String::new(), SendState::Uncertain);
                            }
                            if let Some(key) = &key {
                                journal.put(format!("k:{key}"), String::new(), SendState::Uncertain);
                            }
                            return Ok(sent("", SendState::Uncertain));
                        }
                        Posted::Failed(failed) => {
                            outgoing.forget();
                            return Err(failed);
                        }
                    }
                }
            }
        }
        // Still going out: the message they were for landed on an earlier
        // try (journaled accepted), so this try's buttons never went out.
        outgoing.forget();
        if let Some(key) = key {
            if !last_id.is_empty() {
                self.journal.lock().await.put(format!("k:{key}"), last_id.clone(), SendState::Accepted);
            }
        }
        Ok(sent(&last_id, SendState::Accepted))
    }

    /// Typing, shown when the window has room; dropped rather than hold the
    /// next real message, and never a failure.
    async fn typing(&self, config: &Config, chat: i64) {
        if !self.actions.try_take(config.window) {
            log("typing not shown: the window is full");
            return;
        }
        if let Err(err) = api(config, "sendChatAction", &json!({ "chat_id": chat, "action": "typing" }), config.wait).await {
            log(&format!("typing not shown: {}", err_words(&err)));
        }
    }

    /// A reaction on a message, or none (an empty emoji takes it away).
    async fn react(&self, config: &Config, bot: i64, chat: i64, to: &str, emoji: &str) -> Result<(), Fail> {
        let message = match message_in(to, bot, chat) {
            Ok(number) => json!(number),
            // Not one of ours: as given, and Telegram decides.
            Err(_) if !to.contains(':') && to.len() <= 64 && !to.chars().any(|c| c.is_control() || c.is_whitespace()) => json!(to),
            Err(why) => return Err(fail(code::INVALID_PARAMS, format!("a reaction on {to:?}: {why}"))),
        };
        let reaction = if emoji.trim().is_empty() { json!([]) } else { json!([{ "type": "emoji", "emoji": emoji.trim() }]) };
        self.actions.take(config.window).await;
        api(config, "setMessageReaction", &json!({ "chat_id": chat, "message_id": message, "reaction": reaction }), config.wait).await.map(|_| ()).map_err(refusal)
    }

    /// New words, and new buttons or none, on a message this bot sent.
    /// Telegram's "message is not modified" is done already.
    async fn edit(&self, edit: Edit) -> Result<Value, Fail> {
        let config = self.config();
        if config.token.is_empty() {
            return Err(fail(code::AUTH_FAILED, "the Telegram bot token is not set"));
        }
        let chat = chat_of(&edit.to, edit.conversation.as_ref())?;
        let bot = self.bot_now(&config).await?;
        let message = message_in(&edit.id, bot.id, chat).map_err(|why| fail(code::INVALID_PARAMS, why))?;
        let words = edit.text.trim();
        if words.is_empty() {
            return Err(fail(code::INVALID_PARAMS, "an edit with no words"));
        }
        if words.chars().count() > TEXT_MOST {
            return Err(fail(code::REFUSED, format!("an edit is at most {TEXT_MOST} characters on Telegram")));
        }
        let lock = self.chat_turn(chat);
        let _one_at_a_time = lock.lock().await;
        // The new buttons are kept before the edit goes, as a send's are.
        let batch = batch()?;
        let buttons = buttons_of(chat, Some(message), &edit.buttons, &batch)?;
        let markup = keyboard(&buttons);
        let mut outgoing = self.remember_buttons(&buttons, &batch);
        self.messages.take(config.window).await;
        let body = json!({ "chat_id": chat, "message_id": message, "text": words, "reply_markup": markup });
        let edited = match api(&config, "editMessageText", &body, config.wait).await {
            Ok(_) => Ok(()),
            Err(err) if err.said(400, "message is not modified") => Ok(()),
            // A file's words are its caption.
            Err(err) if err.said(400, "no text in the message") => {
                if words.chars().count() > CAPTION_MOST {
                    Err(EditFail { fail: fail(code::REFUSED, format!("a file's words are at most {CAPTION_MOST} characters on Telegram")), may_have_landed: false })
                } else {
                    let body = json!({ "chat_id": chat, "message_id": message, "caption": words, "reply_markup": markup });
                    match api(&config, "editMessageCaption", &body, config.wait).await {
                        Ok(_) => Ok(()),
                        Err(err) if err.said(400, "message is not modified") => Ok(()),
                        Err(err) => Err(edit_failed(err)),
                    }
                }
            }
            Err(err) => Err(edit_failed(err)),
        };
        match edited {
            Ok(()) => {
                outgoing.replace(chat, message);
                Ok(json!({}))
            }
            // It may have landed, or land late, its keyboard showing: the
            // new buttons are kept, aging from now, and spared by a tap on
            // the old ones it may not have replaced, which are kept too.
            Err(EditFail { fail: failed, may_have_landed: true }) => {
                outgoing.may_land();
                Err(failed)
            }
            Err(EditFail { fail: failed, .. }) => {
                outgoing.forget();
                Err(failed)
            }
        }
    }

    /// A message this bot sent, taken back. One already gone is gone.
    async fn delete(&self, delete: Delete) -> Result<Value, Fail> {
        let config = self.config();
        if config.token.is_empty() {
            return Err(fail(code::AUTH_FAILED, "the Telegram bot token is not set"));
        }
        let chat = chat_of(&delete.to, delete.conversation.as_ref())?;
        let bot = self.bot_now(&config).await?;
        let message = message_in(&delete.id, bot.id, chat).map_err(|why| fail(code::INVALID_PARAMS, why))?;
        let lock = self.chat_turn(chat);
        let _one_at_a_time = lock.lock().await;
        self.messages.take(config.window).await;
        match api(&config, "deleteMessage", &json!({ "chat_id": chat, "message_id": message }), config.wait).await {
            Ok(_) => {}
            Err(err) if err.said(400, "message to delete not found") => {}
            Err(err) => return Err(refusal(err)),
        }
        self.replace_buttons(chat, message, None);
        Ok(json!({}))
    }

    /// The bot's own picture set from the JPEG the host staged, or with no
    /// `path` taken off. Telegram's refusal or its limit is a skip, in
    /// words, not a failure: the channel's health is left as it is, and
    /// nothing is tried again here. A check sets nothing.
    async fn set_profile_photo(&self, photo: SetProfilePhoto) -> Result<Value, Fail> {
        let answer = |result: ProfilePhotoResult| Ok(serde_json::to_value(result).unwrap_or_default());
        if self.check_only() {
            return answer(ProfilePhotoResult::skipped("only checking: the bot's photo is left as it is"));
        }
        let config = self.config();
        if config.token.is_empty() {
            return Err(fail(code::AUTH_FAILED, "the Telegram bot token is not set"));
        }
        let (call, done) = if photo.is_clear() {
            ("removeMyProfilePhoto", api(&config, "removeMyProfilePhoto", &json!({}), config.wait).await)
        } else {
            let path = PathBuf::from(photo.path.as_deref().unwrap_or_default().trim());
            let bytes = match profile_jpeg(&path, photo.media_type.as_deref())? {
                Ok(bytes) => bytes,
                Err(why) => {
                    log(&format!("the bot's profile photo was not set: {why}"));
                    return answer(ProfilePhotoResult::skipped(why));
                }
            };
            ("setMyProfilePhoto", upload_profile_photo(&config, bytes).await)
        };
        match done {
            Ok(_) => {
                log(&format!("{call}: done"));
                answer(ProfilePhotoResult::applied())
            }
            Err(err) => match profile_refusal(err) {
                Ok(why) => {
                    log(&format!("{call}: skipped: {why}"));
                    answer(ProfilePhotoResult::skipped(why))
                }
                Err(failed) => {
                    log(&format!("{call}: failed: {}", failed.message));
                    Err(failed)
                }
            },
        }
    }

    // --- buttons kept ---------------------------------------------------------

    /// Buttons about to go out, stamped now, their batch going out until
    /// the [`Outgoing`] given back is done with.
    fn remember_buttons<'a>(&'a self, buttons: &[Callback], batch: &str) -> Outgoing<'a> {
        if buttons.is_empty() {
            return Outgoing { plugin: self, batch: None };
        }
        self.save_callbacks_with(|memory, now| {
            memory.outgoing.insert(batch.to_owned());
            memory.callbacks.extend(buttons.iter().cloned().map(|callback| Callback { at: now, ..callback }));
            while memory.callbacks.len() > CALLBACKS_MOST {
                memory.callbacks.pop_front();
            }
            true
        });
        Outgoing { plugin: self, batch: Some(batch.to_owned()) }
    }

    /// A batch no longer going out, neither settled nor forgotten: what is
    /// left of it ages from now. Nothing is written when it was not going
    /// out.
    fn done_buttons(&self, batch: &str) {
        self.save_callbacks_with(|memory, now| {
            if !memory.outgoing.remove(batch) {
                return false;
            }
            for callback in memory.callbacks.iter_mut().filter(|callback| callback.batch == batch) {
                callback.at = now;
            }
            true
        });
    }

    /// The message the batch went out on: its age counts from now, not
    /// from before the send, however long it took. None left (a tap spent
    /// it first, the most kept pushed it out, or what is kept was reset
    /// while it went) is said.
    fn settle_buttons(&self, batch: &str, message: i64) {
        let mut found = false;
        self.save_callbacks_with(|memory, now| {
            memory.outgoing.remove(batch);
            for callback in memory.callbacks.iter_mut().filter(|callback| callback.batch == batch) {
                callback.message_id = Some(message);
                callback.at = now;
                found = true;
            }
            true
        });
        if !found {
            log(&format!("the buttons sent on message {message} were gone as it landed: {BUTTONS_GONE}"));
        }
    }

    /// An edit's batch that may have landed, or may land late: done as
    /// [`Self::done_buttons`], and marked so that a tap on the keyboard it
    /// was to replace never takes it.
    fn may_land_buttons(&self, batch: &str) {
        self.save_callbacks_with(|memory, now| {
            let ended = memory.outgoing.remove(batch);
            for callback in memory.callbacks.iter_mut().filter(|callback| callback.batch == batch) {
                callback.at = now;
                callback.may_land = true;
            }
            ended
        });
    }

    /// A batch that never went out.
    fn forget_buttons(&self, batch: &str) {
        self.save_callbacks_with(|memory, _| {
            memory.outgoing.remove(batch);
            memory.callbacks.retain(|callback| callback.batch != batch);
            true
        });
    }

    /// A message's buttons, now only the batch kept (or none); the batch
    /// kept is stamped now, its edit done. A batch kept with none left is
    /// said, as when settled.
    fn replace_buttons(&self, chat: i64, message: i64, keep: Option<&str>) {
        let mut refreshed = false;
        self.save_callbacks_with(|memory, now| {
            let ended = keep.is_some_and(|batch| memory.outgoing.remove(batch));
            let on = |callback: &Callback| callback.chat_id == chat && callback.message_id == Some(message);
            let before = memory.callbacks.len();
            memory.callbacks.retain(|callback| !(on(callback) && Some(callback.batch.as_str()) != keep));
            let removed = before != memory.callbacks.len();
            for callback in memory.callbacks.iter_mut().filter(|callback| on(callback) && Some(callback.batch.as_str()) == keep) {
                callback.at = now;
                refreshed = true;
            }
            removed || refreshed || ended
        });
        if keep.is_some() && !refreshed {
            log(&format!("the buttons edited onto message {message} were gone as the edit was done: {BUTTONS_GONE}"));
        }
    }
}

/// Why a batch's buttons can be gone before its send or edit is done.
const BUTTONS_GONE: &str = "tapped already, pushed out by newer ones, or reset while it went (what is kept read from another folder, or the bot token now another bot's)";

/// A batch of buttons going out with a send or an edit. Until it is
/// settled on its message, replaced, or forgotten, no save prunes it for
/// age, no tap on it is too old, and no tap on the keyboard it replaces
/// takes it, however long the message takes (pacing, a slow Telegram,
/// retries). An edit that may have landed (no sure answer, or a server
/// error) marks it [`Outgoing::may_land`]: it ages from then, and a tap on
/// the keyboard it was to replace still never takes it, as the edit may
/// land late. Dropped any other way (a send that may have landed, or its
/// task stopped before its answer came), what is left of it ages from
/// then: so it is never let go at once.
#[must_use = "dropped, the batch is no longer going out and ages from now"]
struct Outgoing<'a> {
    plugin: &'a Plugin,
    batch: Option<String>,
}

impl Outgoing<'_> {
    fn settle(&mut self, message: i64) {
        if let Some(batch) = self.batch.take() {
            self.plugin.settle_buttons(&batch, message);
        }
    }

    fn replace(&mut self, chat: i64, message: i64) {
        let batch = self.batch.take();
        self.plugin.replace_buttons(chat, message, batch.as_deref());
    }

    fn forget(&mut self) {
        if let Some(batch) = self.batch.take() {
            self.plugin.forget_buttons(&batch);
        }
    }

    /// An edit that may have landed, or may land late.
    fn may_land(&mut self) {
        if let Some(batch) = self.batch.take() {
            self.plugin.may_land_buttons(&batch);
        }
    }
}

impl Drop for Outgoing<'_> {
    fn drop(&mut self) {
        if let Some(batch) = self.batch.take() {
            self.plugin.done_buttons(&batch);
        }
    }
}

/// One message posted: `sendMessage`, `sendLocation`, or a file uploaded.
async fn post(config: &Config, chat: i64, unit: &Unit, reply: Option<i64>, markup: Option<&Value>) -> Posted {
    let extras = |body: &mut Value| {
        if let Some(reply) = reply {
            body["reply_parameters"] = json!({ "message_id": reply, "allow_sending_without_reply": true });
        }
        if let Some(markup) = markup {
            body["reply_markup"] = markup.clone();
        }
    };
    let called = match unit {
        Unit::Text(text) => {
            let mut body = json!({ "chat_id": chat, "text": text });
            extras(&mut body);
            api(config, "sendMessage", &body, config.wait).await
        }
        Unit::Location { lat, lon } => {
            let mut body = json!({ "chat_id": chat, "latitude": lat, "longitude": lon });
            extras(&mut body);
            api(config, "sendLocation", &body, config.wait).await
        }
        Unit::Media(media) => upload(config, chat, media, reply, markup).await,
        Unit::Typing | Unit::Reaction { .. } => return Posted::Failed(fail(code::INVALID_PARAMS, "not a message")),
    };
    match called {
        Ok(said) => match said.get("message_id").and_then(Value::as_i64) {
            Some(number) => Posted::Accepted(number),
            None => Posted::Uncertain("Telegram took it and gave no message id".into()),
        },
        Err(ApiErr::Net(Net::NotSent(why))) => Posted::Failed(fail(code::PROVIDER, format!("Telegram could not be reached: {why}"))),
        Err(ApiErr::Net(Net::Uncertain(why))) => Posted::Uncertain(why),
        // A server error after the request went out: it may have landed.
        Err(ApiErr::Said { status, description, .. }) if status >= 500 => Posted::Uncertain(format!("Telegram answered {status}: {description}")),
        Err(err) => Posted::Failed(refusal(err)),
    }
}

/// A file uploaded as Telegram's form wants it: the chat, its caption, the
/// message it answers and its buttons, then the file, streamed from disk.
async fn upload(config: &Config, chat: i64, media: &Media, reply: Option<i64>, markup: Option<&Value>) -> Result<Value, ApiErr> {
    let random = random::<16>().map_err(|failed| ApiErr::Net(Net::NotSent(failed.message)))?;
    let boundary = format!("pill-{}", pill_plugin::hex(&random));
    let mut head = String::new();
    let mut field = |name: &str, value: &str| head.push_str(&format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n"));
    field("chat_id", &chat.to_string());
    if let Some(caption) = &media.caption {
        field("caption", caption);
    }
    if let Some(reply) = reply {
        field("reply_parameters", &json!({ "message_id": reply, "allow_sending_without_reply": true }).to_string());
    }
    if let Some(markup) = markup {
        field("reply_markup", &markup.to_string());
    }
    head.push_str(&format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"; filename=\"{file}\"\r\nContent-Type: {mime}\r\n\r\n",
        name = media.field,
        file = filename(&media.name),
        mime = header_mime(&media.mime)
    ));
    let head = Bytes::from(head);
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
            let failed = |why: String| ApiErr::Net(Net::NotSent(why));
            let meta = std::fs::symlink_metadata(path).map_err(|err| failed(format!("{}: {err}", path.display())))?;
            if !meta.file_type().is_file() {
                return Err(failed(format!("{} is not a plain file", path.display())));
            }
            let file = std::fs::File::open(path).map_err(|err| failed(format!("{}: {err}", path.display())))?;
            let body = FileBody { head: Some(head), file: Some(file), left: meta.len(), tail: Some(tail), buf: vec![0; 64 << 10] };
            let length = body.size_hint().exact().unwrap_or_default();
            (body.boxed(), length)
        }
    };
    let wait = config.wait + Duration::from_secs(length >> 20);
    let content_type = format!("multipart/form-data; boundary={boundary}");
    let url = format!("{}/bot{}/{}", config.base, config.token, media.method);
    let response = request("POST", &url, &[("content-type", content_type.as_str())], body, Some(length), wait).await.map_err(ApiErr::Net)?;
    answered(response, config.wait).await
}

/// The staged profile photo's bytes, when it is a JPEG Telegram takes;
/// else why not, as a skip. A file that is not there, or not a plain
/// file, is the host's mistake.
fn profile_jpeg(path: &Path, media_type: Option<&str>) -> Result<Result<Vec<u8>, String>, Fail> {
    let not_there = |why: String| fail(code::INVALID_PARAMS, format!("the profile photo could not be read: {why}"));
    let meta = std::fs::symlink_metadata(path).map_err(|err| not_there(format!("{}: {err}", path.display())))?;
    if !meta.file_type().is_file() {
        return Err(not_there(format!("{} is not a plain file", path.display())));
    }
    let jpeg = |mime: &str| matches!(mime.trim().to_ascii_lowercase().as_str(), "image/jpeg" | "image/jpg");
    if media_type.is_some_and(|mime| !jpeg(mime)) {
        return Ok(Err(JPEG_ONLY.to_owned()));
    }
    if meta.len() > PROFILE_PHOTO_MOST {
        return Ok(Err(format!("the profile photo is {} bytes, over the {PROFILE_PHOTO_MOST} Telegram takes", meta.len())));
    }
    let bytes = std::fs::read(path).map_err(|err| not_there(format!("{}: {err}", path.display())))?;
    if !bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Ok(Err(JPEG_ONLY.to_owned()));
    }
    Ok(Ok(bytes))
}

const JPEG_ONLY: &str = "Telegram takes only a JPEG profile photo";

/// The bot's photo uploaded as Telegram's form wants it: a static photo
/// (`photo`) naming the file sent beside it (`avatar`).
async fn upload_profile_photo(config: &Config, bytes: Vec<u8>) -> Result<Value, ApiErr> {
    let random = random::<16>().map_err(|failed| ApiErr::Net(Net::NotSent(failed.message)))?;
    let boundary = format!("pill-{}", pill_plugin::hex(&random));
    let photo = json!({ "type": "static", "photo": "attach://avatar" });
    let head = format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"photo\"\r\n\r\n{photo}\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"avatar\"; filename=\"avatar.jpg\"\r\nContent-Type: image/jpeg\r\n\r\n"
    );
    let tail = format!("\r\n--{boundary}--\r\n");
    let mut whole = Vec::with_capacity(head.len() + bytes.len() + tail.len());
    whole.extend_from_slice(head.as_bytes());
    whole.extend_from_slice(&bytes);
    whole.extend_from_slice(tail.as_bytes());
    let length = whole.len() as u64;
    let body = Full::new(Bytes::from(whole)).map_err(|never| match never {}).boxed();
    let wait = config.wait + Duration::from_secs(length >> 20);
    let content_type = format!("multipart/form-data; boundary={boundary}");
    let url = format!("{}/bot{}/setMyProfilePhoto", config.base, config.token);
    let response = request("POST", &url, &[("content-type", content_type.as_str())], body, Some(length), wait).await.map_err(ApiErr::Net)?;
    answered(response, config.wait).await
}

/// A refused profile photo: Telegram's refusal or its limit is a skip, in
/// words (`Ok`); a token it does not know, a server error or no answer is
/// a failure (`Err`). A 404 to these methods is a Bot API server that does
/// not know them (a self-hosted one older than profile photos; Telegram's
/// own answers a token it does not know with 401): a skip, never a bad
/// token.
fn profile_refusal(err: ApiErr) -> Result<String, Fail> {
    match err {
        ApiErr::Said { status: 404, description, .. } => Ok(format!("this Telegram Bot API server does not set profile photos (404: {description}); the bot's photo is left as it is")),
        ApiErr::Said { status: 429, description, retry_after } => {
            let wait = retry_after.unwrap_or(RETRY_MOST).as_secs();
            Ok(format!("Telegram asked to slow down (429, {wait} s): {description}; tried again when the picture changes"))
        }
        ApiErr::Said { status, description, .. } if (400..=499).contains(&status) && !matches!(status, 401 | 404) => Ok(format!("Telegram refused the profile photo ({status}): {description}")),
        err => Err(refusal(err)),
    }
}

fn parsed<T: serde::de::DeserializeOwned>(params: Value) -> Result<T, Fail> {
    serde_json::from_value(params).map_err(|err| fail(code::INVALID_PARAMS, err.to_string()))
}

fn sent(id: &str, state: SendState) -> Value {
    json!({ "id": id, "state": state })
}

/// Any well-formed user or group: whether a person has started the bot,
/// or the bot is in the group, only a send can tell.
fn resolve(address: &Target) -> Value {
    let ok = match address.kind {
        Address::UserId => user_chat(&address.address).is_some(),
        Address::GroupId => group_chat(&address.address).is_some(),
        _ => false,
    };
    if ok {
        json!({ "reachable": true })
    } else {
        json!({ "reachable": false, "reason": "Telegram reaches a user_id or a group_id address only" })
    }
}

fn auth_words() -> String {
    "Invalid or revoked Telegram bot token: make a new one with @BotFather (/token) and paste it here".into()
}

/// What `configure` asks for, checked before anything changes: a token
/// that stays in its URL path, an https address (plain http only on this
/// machine), and test-only settings held within bounds.
fn checked(configure: &Configure) -> Result<Config, Fail> {
    let token = configure.secrets.get("bot_token").and_then(Value::as_str).unwrap_or_default().trim().to_owned();
    let setting = |name: &str| configure.settings.get(name).and_then(Value::as_str).map(str::trim).filter(|value| !value.is_empty()).map(str::to_owned);
    // A test may shorten the waits, the hold, the pacers' window, a pairing
    // link's life and a button's; none is a member's setting.
    let number = |name: &str| configure.settings.get(name).and_then(|value| value.as_u64().or_else(|| value.as_str().and_then(|text| text.parse().ok())));
    let ms = |name: &str, or: Duration, least: u64, most: u64| number(name).map_or(or, |ms| Duration::from_millis(ms.clamp(least, most)));
    let config = Config {
        base: setting("base_url").unwrap_or_else(|| TELEGRAM.to_owned()).trim_end_matches('/').to_owned(),
        token,
        wait: ms("timeout_ms", WAIT, 100, 60_000),
        hold: number("poll_hold_s").map_or(POLL_HOLD_S, |hold| hold.min(25)),
        retry: ms("retry_ms", RETRY_FIRST, 10, 60_000),
        window: ms("rate_window_ms", WINDOW, 50, 300_000),
        pair_ttl: ms("pair_ttl_ms", PAIR_TTL, 100, 600_000),
        callback_ttl: ms("callback_ttl_ms", Duration::from_millis(CALLBACK_TTL_MS), 100, CALLBACK_TTL_MS),
    };
    let base = parse(&config.base).map_err(|why| fail(code::INVALID_PARAMS, format!("base_url: {why}")))?;
    if !base.https && !is_loopback(&base.host) {
        return Err(fail(code::INVALID_PARAMS, "base_url must be https:// (plain http only on this machine)"));
    }
    if base.path != "/" {
        return Err(fail(code::INVALID_PARAMS, "base_url is the API's address alone, with no path"));
    }
    if !token_ok(&config.token) {
        return Err(fail(code::INVALID_PARAMS, "the bot token is not one line of the letters, digits, `:`, `_` and `-` a Telegram token has"));
    }
    Ok(config)
}

/// A token as BotFather gives one (`<digits>:<letters>`), or none: never
/// anything that could leave the URL path it goes in.
fn token_ok(token: &str) -> bool {
    token.len() <= 256 && token.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b':' | b'_' | b'-'))
}

fn username_ok(name: &str) -> bool {
    (1..=64).contains(&name.len()) && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

/// A user's chat: a positive number.
fn user_chat(address: &str) -> Option<i64> {
    let ok = (1..=20).contains(&address.len()) && !address.starts_with('0') && address.bytes().all(|byte| byte.is_ascii_digit());
    ok.then(|| address.parse::<i64>().ok()).flatten().filter(|chat| *chat > 0)
}

/// A group's chat: a negative number, with no leading zero.
fn group_chat(address: &str) -> Option<i64> {
    let digits = address.strip_prefix('-')?;
    let ok = (1..=20).contains(&digits.len()) && !digits.starts_with('0') && digits.bytes().all(|byte| byte.is_ascii_digit());
    ok.then(|| address.parse::<i64>().ok()).flatten().filter(|chat| *chat < 0)
}

/// The chat a send, an edit or a delete goes to: a group's key in a group
/// conversation (or a `group_id` address), else the person's own.
fn chat_of(to: &Target, conversation: Option<&ConversationRef>) -> Result<i64, Fail> {
    if !matches!(to.kind, Address::UserId | Address::GroupId) {
        return Err(fail(code::INVALID_PARAMS, "Telegram sends to a user_id or a group_id address only"));
    }
    let in_group = conversation.map_or(to.kind == Address::GroupId, |conversation| conversation.kind == ConversationKind::Group);
    if in_group {
        let key = conversation.filter(|conversation| conversation.kind == ConversationKind::Group).map_or(to.address.as_str(), |conversation| conversation.key.as_str());
        group_chat(key).ok_or_else(|| fail(code::INVALID_PARAMS, "a Telegram group is a negative number"))
    } else if to.kind == Address::UserId {
        user_chat(&to.address).ok_or_else(|| fail(code::INVALID_PARAMS, "a Telegram user is a positive number"))
    } else {
        Err(fail(code::INVALID_PARAMS, "a group's address goes to a group conversation"))
    }
}

/// A message's id as this plugin gives it: Telegram numbers messages per
/// chat, and per bot in private chats and basic groups, so
/// `<bot>:<chat>:<message>`.
fn message_ref(bot: i64, chat: i64, message: i64) -> String {
    format!("{bot}:{chat}:{message}")
}

/// A message's number in `chat` from an id: `<bot>:<chat>:<message>` as
/// this plugin gives them (anything after is the event's: an edit, a tap),
/// `<chat>:<message>`, or the bare number. Another bot's or another chat's
/// is refused.
fn message_in(id: &str, bot: i64, chat: i64) -> Result<i64, String> {
    let pieces: Vec<&str> = id.trim().split(':').collect();
    let number = match pieces.as_slice() {
        [number] => *number,
        [in_chat, number] => {
            if in_chat.parse::<i64>().ok() != Some(chat) {
                return Err("the message is in another chat".into());
            }
            *number
        }
        [of_bot, in_chat, number, ..] => {
            if of_bot.parse::<i64>().ok() != Some(bot) {
                return Err("the message is another bot's".into());
            }
            if in_chat.parse::<i64>().ok() != Some(chat) {
                return Err("the message is in another chat".into());
            }
            *number
        }
        [] => "",
    };
    number.parse::<i64>().ok().filter(|number| *number > 0).ok_or_else(|| "not a Telegram message id".to_owned())
}

/// `/start <payload>` or `/start@<this bot> <payload>`: the payload.
fn start_payload<'a>(text: &'a str, bot_username: &str) -> Option<&'a str> {
    let text = text.trim();
    let (command, rest) = text.split_once(char::is_whitespace).map_or((text, ""), |(command, rest)| (command, rest.trim()));
    let named = command.strip_prefix("/start")?;
    if !named.is_empty() {
        let at = named.strip_prefix('@')?;
        if bot_username.is_empty() || !at.eq_ignore_ascii_case(bot_username) {
            return None;
        }
    }
    Some(rest)
}

/// Bytes from the operating system's CSPRNG, through `ring`.
fn random<const N: usize>() -> Result<[u8; N], Fail> {
    let provider = tokio_rustls::rustls::crypto::ring::default_provider();
    let mut bytes = [0u8; N];
    tokio_rustls::rustls::crypto::SecureRandom::fill(provider.secure_random, &mut bytes).map_err(|_| fail(code::PROVIDER, "this machine gave no secure randomness"))?;
    Ok(bytes)
}

/// One send's (or edit's) keyboard, as a random name.
fn batch() -> Result<String, Fail> {
    Ok(pill_plugin::hex(&random::<8>()?))
}

/// A pairing nonce: `pill_` and 24 URL-safe characters (144 random bits),
/// as a `/start` payload takes them.
fn nonce() -> Result<String, Fail> {
    let text: String = pill_plugin::base64_encode(&random::<18>()?)
        .chars()
        .filter(|c| *c != '=')
        .map(|c| match c {
            '+' => '-',
            '/' => '_',
            c => c,
        })
        .collect();
    Ok(format!("pill_{text}"))
}

/// The buttons as kept: each a fresh token (`cb:<16 hex>`, never the
/// caller's id) with the label the member sees, all in one batch. Held to
/// the host's limits here too: at most 16, each label on one line, at most
/// 64 characters, and no two the same, case aside.
fn buttons_of(chat: i64, message: Option<i64>, buttons: &[Button], batch: &str) -> Result<Vec<Callback>, Fail> {
    if buttons.len() > BUTTONS_MOST {
        return Err(fail(code::INVALID_PARAMS, format!("at most {BUTTONS_MOST} buttons")));
    }
    let mut labels = HashSet::new();
    let mut kept = Vec::with_capacity(buttons.len());
    for button in buttons {
        let label = button.label.trim();
        if label.is_empty() {
            return Err(fail(code::INVALID_PARAMS, "a button with no label"));
        }
        if label.chars().count() > BUTTON_LABEL_MOST || label.chars().any(char::is_control) {
            return Err(fail(code::INVALID_PARAMS, format!("a button's label is one line of at most {BUTTON_LABEL_MOST} characters")));
        }
        if !labels.insert(label.to_lowercase()) {
            return Err(fail(code::INVALID_PARAMS, format!("two buttons say {label:?}")));
        }
        kept.push(Callback { token: format!("cb:{}", pill_plugin::hex(&random::<8>()?)), label: label.to_owned(), chat_id: chat, message_id: message, batch: batch.to_owned(), at: now_ms(), may_land: false });
    }
    Ok(kept)
}

/// Telegram's inline keyboard: two to a row while both labels are short,
/// else one. None at all is an empty keyboard, which takes buttons off.
fn keyboard(buttons: &[Callback]) -> Value {
    let short = |callback: &Callback| callback.label.chars().count() <= SHORT_LABEL;
    let button = |callback: &Callback| json!({ "text": callback.label, "callback_data": callback.token });
    let mut rows: Vec<Vec<Value>> = Vec::new();
    let mut at = 0;
    while at < buttons.len() {
        if at + 1 < buttons.len() && short(&buttons[at]) && short(&buttons[at + 1]) {
            rows.push(vec![button(&buttons[at]), button(&buttons[at + 1])]);
            at += 2;
        } else {
            rows.push(vec![button(&buttons[at])]);
            at += 1;
        }
    }
    json!({ "inline_keyboard": rows })
}

fn after_floor(at: i64, floor: Option<i64>) -> bool {
    floor.is_none_or(|floor| at >= floor)
}

// --- reading what came in -----------------------------------------------------

fn text_of(row: &Value, pointer: &str) -> Option<String> {
    row.pointer(pointer).and_then(Value::as_str).map(str::to_owned).filter(|text| !text.is_empty())
}

/// A person's name as Telegram gives it, with their username: never proof
/// of who they are.
fn name_of(user: &Value) -> Option<String> {
    let name = [text_of(user, "/first_name"), text_of(user, "/last_name")].into_iter().flatten().collect::<Vec<_>>().join(" ");
    let handle = text_of(user, "/username").map(|handle| format!("@{handle}"));
    match (name.trim().is_empty(), handle) {
        (false, Some(handle)) => Some(format!("{} ({handle})", name.trim())),
        (false, None) => Some(name.trim().to_owned()),
        (true, handle) => handle,
    }
}

/// A person's `@username`, as Telegram gives it with their id: the handle
/// a pre-approval by username matches, never read from their name.
fn username_of(user: &Value) -> Option<String> {
    text_of(user, "/username").map(|handle| format!("@{handle}"))
}

/// The conversation of a chat: a group's by its id and title, else a
/// person's own.
fn conversation_of(chat_id: i64, chat: Option<&Value>) -> ConversationIn {
    let group = chat.and_then(|chat| chat.get("type")).and_then(Value::as_str).map_or(chat_id < 0, |kind| matches!(kind, "group" | "supergroup"));
    if group {
        ConversationIn { kind: ConversationKind::Group, key: Some(chat_id.to_string()), name: chat.and_then(|chat| text_of(chat, "/title")), participants: Vec::new() }
    } else {
        ConversationIn { kind: ConversationKind::Direct, key: Some(chat_id.to_string()), name: None, participants: Vec::new() }
    }
}

/// The most characters of a quoted message a `received` carries: the hub
/// keeps only a short preview of it.
const QUOTED_MOST: usize = 512;

/// A text Telegram gave, trimmed and at most [`QUOTED_MOST`] characters;
/// none when it is not text or has nothing in it.
fn bounded_text(value: Option<&Value>) -> Option<String> {
    let text = value.and_then(Value::as_str).map(str::trim).filter(|text| !text.is_empty())?;
    Some(text.chars().take(QUOTED_MOST).collect::<String>().trim_end().to_owned())
}

/// The words of the message whose button was tapped, as a tap's
/// `callback_query` carries it: its text, else its caption.
fn tapped_text(query: &Value) -> Option<String> {
    let shown = query.get("message");
    bounded_text(shown.and_then(|shown| shown.get("text"))).or_else(|| bounded_text(shown.and_then(|shown| shown.get("caption"))))
}

/// What the message a reply answers said, as Telegram gives it: the part
/// the sender quoted (`quote.text`), else that message's text, else its
/// caption.
fn quoted_text(message: &Value) -> Option<String> {
    let answered = message.get("reply_to_message");
    bounded_text(message.pointer("/quote/text")).or_else(|| bounded_text(answered.and_then(|reply| reply.get("text")))).or_else(|| bounded_text(answered.and_then(|reply| reply.get("caption"))))
}

/// A `message` or an `edited_message` as a `received`: none from the bot
/// itself, from a channel, sent as a chat (an anonymous admin, a linked
/// channel's post), or with nothing in it. A live location's moves come as
/// edits, one every few seconds: none of them comes in.
fn read_message(message: &Value, edited: bool, bot_id: i64) -> Option<Received> {
    if message.get("sender_chat").is_some() {
        return None;
    }
    let live = message.get("location").and_then(|place| place.get("live_period")).is_some();
    if edited && live && message.get("text").is_none() && message.get("caption").is_none() {
        return None;
    }
    let chat = message.get("chat")?;
    let chat_id = chat.get("id").and_then(Value::as_i64)?;
    if !matches!(chat.get("type").and_then(Value::as_str)?, "private" | "group" | "supergroup") {
        return None;
    }
    let from = message.get("from")?;
    let from_id = from.get("id").and_then(Value::as_i64).filter(|id| *id > 0 && *id != bot_id)?;
    let number = message.get("message_id").and_then(Value::as_i64)?;
    let date = message.get("date").and_then(Value::as_i64).unwrap_or_default();
    let edit_date = message.get("edit_date").and_then(Value::as_i64).unwrap_or(date);
    let seconds = if edited { edit_date } else { date };
    let at = seconds.checked_mul(1000).filter(|at| *at > 0).unwrap_or_else(now_ms);
    let own = message_ref(bot_id, chat_id, number);
    // In a forum group a message's reply is its topic's first message
    // when it answers nothing: not a reply.
    let reply_to = message.get("reply_to_message").filter(|reply| reply.get("forum_topic_created").is_none()).and_then(|reply| reply.get("message_id")).and_then(Value::as_i64).map(|reply| message_ref(bot_id, chat_id, reply));
    let reply_to_text = reply_to.as_ref().and_then(|_| quoted_text(message));
    let mut received = Received {
        from: Target { kind: Address::UserId, address: from_id.to_string() },
        parts: parts_of(message),
        at,
        id: Some(own.clone()),
        thread_hint: None,
        conversation: Some(conversation_of(chat_id, Some(chat))),
        event: InboundEvent::Message,
        reply_to,
        transport: None,
        from_name: name_of(from),
        from_handle: username_of(from),
        reply_to_text,
    };
    if edited {
        // Two edits in one second differ by what they say.
        let said = serde_json::to_vec(&received.parts).unwrap_or_default();
        let digest = pill_plugin::hex(&sha2::Sha256::digest(&said));
        received.event = InboundEvent::Edit;
        received.id = Some(format!("{own}:edit:{edit_date}:{}", &digest[..12]));
        for part in &mut received.parts {
            part.to = Some(own.clone());
        }
    }
    if received.parts.is_empty() {
        return None;
    }
    Some(received)
}

/// What a message holds: its words, or its file (by `file_id`) and
/// caption, or its place. A kind it cannot show is said; a service message
/// (someone joined, a pin) is nothing.
fn parts_of(message: &Value) -> Vec<Part> {
    let mut parts = Vec::new();
    if let Some(text) = text_of(message, "/text") {
        parts.push(Part::text(text));
        return parts;
    }
    let file = |kind: PartKind, object: &Value, mime: &str| -> Option<Part> {
        let Some(id) = text_of(object, "/file_id").filter(|id| media_ref_ok(id)) else {
            log("a file with no usable file id was not taken");
            return None;
        };
        Some(Part {
            media_ref: Some(id),
            mime: Some(text_of(object, "/mime_type").unwrap_or_else(|| mime.to_owned())),
            name: text_of(object, "/file_name"),
            size: object.get("file_size").and_then(Value::as_u64),
            ..Part::of(kind)
        })
    };
    if let Some(sizes) = message.get("photo").and_then(Value::as_array) {
        let area = |size: &Value| size.get("width").and_then(Value::as_u64).unwrap_or_default() * size.get("height").and_then(Value::as_u64).unwrap_or_default();
        let largest = sizes.iter().max_by_key(|size| (size.get("file_size").and_then(Value::as_u64).unwrap_or_default(), area(size)));
        parts.extend(largest.and_then(|size| file(PartKind::Image, size, "image/jpeg")));
    } else if let Some(object) = message.get("voice") {
        parts.extend(file(PartKind::VoiceNote, object, "audio/ogg"));
    } else if let Some(object) = message.get("animation") {
        parts.extend(file(PartKind::File, object, "video/mp4"));
    } else if let Some(object) = message.get("audio") {
        parts.extend(file(PartKind::File, object, "audio/mpeg"));
    } else if let Some(object) = message.get("video") {
        parts.extend(file(PartKind::File, object, "video/mp4"));
    } else if let Some(object) = message.get("video_note") {
        parts.extend(file(PartKind::File, object, "video/mp4"));
    } else if let Some(object) = message.get("sticker") {
        let moving = |key: &str| object.get(key).and_then(Value::as_bool) == Some(true);
        let sticker = if moving("is_video") {
            file(PartKind::File, object, "video/webm")
        } else if moving("is_animated") {
            file(PartKind::File, object, "application/x-tgsticker")
        } else {
            file(PartKind::Image, object, "image/webp").map(|part| Part { mime: Some("image/webp".to_owned()), ..part })
        };
        parts.extend(sticker);
    } else if let Some(object) = message.get("document") {
        parts.extend(file(PartKind::File, object, "application/octet-stream"));
    } else if let Some(place) = message.get("location") {
        let (lat, lon) = (place.get("latitude").and_then(Value::as_f64), place.get("longitude").and_then(Value::as_f64));
        if let (Some(lat), Some(lon)) = (lat, lon) {
            parts.push(Part { lat: Some(lat), lon: Some(lon), ..Part::of(PartKind::Location) });
        }
    }
    if let Some(caption) = text_of(message, "/caption").filter(|caption| !caption.trim().is_empty()) {
        parts.push(Part::text(caption));
    }
    if parts.is_empty() {
        if let Some(kind) = NOT_SHOWN.iter().find(|kind| message.get(**kind).is_some()) {
            parts.push(Part::text(format!("[a Telegram {kind} message, which this channel cannot show]")));
        }
    }
    parts
}

/// A `message_reaction`: one `reaction` for each emoji added, or one with
/// an empty emoji when some were taken away and none added. Only a person's
/// (an anonymous admin's is not one), and never the bot's own.
fn read_reaction(reaction: &Value, bot_id: i64) -> Vec<Received> {
    let emojis = |key: &str| -> Vec<String> {
        reaction.get(key).and_then(Value::as_array).into_iter().flatten().filter(|one| one.get("type").and_then(Value::as_str) == Some("emoji")).filter_map(|one| text_of(one, "/emoji")).collect()
    };
    let Some(chat) = reaction.get("chat") else { return Vec::new() };
    let Some(chat_id) = chat.get("id").and_then(Value::as_i64) else { return Vec::new() };
    if !matches!(chat.get("type").and_then(Value::as_str), Some("private" | "group" | "supergroup")) {
        return Vec::new();
    }
    let Some(user) = reaction.get("user") else { return Vec::new() };
    let Some(user_id) = user.get("id").and_then(Value::as_i64).filter(|id| *id > 0 && *id != bot_id) else { return Vec::new() };
    let Some(number) = reaction.get("message_id").and_then(Value::as_i64) else { return Vec::new() };
    let date = reaction.get("date").and_then(Value::as_i64).unwrap_or_default();
    let at = date.checked_mul(1000).filter(|at| *at > 0).unwrap_or_else(now_ms);
    let (old, new) = (emojis("old_reaction"), emojis("new_reaction"));
    let added: Vec<String> = new.iter().filter(|emoji| !old.contains(emoji)).cloned().collect();
    let taken = old.iter().any(|emoji| !new.contains(emoji));
    let said = if !added.is_empty() {
        added
    } else if taken {
        vec![String::new()]
    } else {
        return Vec::new();
    };
    let target = message_ref(bot_id, chat_id, number);
    said.into_iter()
        .map(|emoji| Received {
            from: Target { kind: Address::UserId, address: user_id.to_string() },
            parts: vec![Part { to: Some(target.clone()), emoji: Some(emoji.clone()), ..Part::of(PartKind::Reaction) }],
            at,
            id: Some(format!("{target}:reaction:{user_id}:{date}:{emoji}")),
            thread_hint: None,
            conversation: Some(conversation_of(chat_id, Some(chat))),
            event: InboundEvent::Reaction,
            reply_to: None,
            transport: None,
            from_name: name_of(user),
            from_handle: username_of(user),
            reply_to_text: None,
        })
        .collect()
}

/// A `file_id`: URL-safe letters, never a path.
fn media_ref_ok(id: &str) -> bool {
    (1..=256).contains(&id.len()) && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

/// A `file_path` from `getFile`: relative, plain, no way up and no address.
fn file_path_ok(path: &str) -> bool {
    (1..=512).contains(&path.len())
        && !path.starts_with('/')
        && path.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-' | b'/'))
        && path.split('/').all(|piece| !piece.is_empty() && piece != "." && piece != "..")
}

// --- shaping what goes out ------------------------------------------------------

/// A send as the messages and signals it becomes, in order. Files are
/// checked against Telegram's limits before anything goes.
fn plan(send: &Send) -> Result<Vec<Unit>, Fail> {
    let mut units: Vec<Unit> = Vec::new();
    for part in &send.parts {
        match part.kind {
            PartKind::Typing => {
                if !units.contains(&Unit::Typing) {
                    units.push(Unit::Typing);
                }
            }
            PartKind::Reaction => {
                let to = part.to.as_deref().map(str::trim).filter(|to| !to.is_empty()).ok_or_else(|| fail(code::INVALID_PARAMS, "a reaction names the message it is on"))?;
                units.push(Unit::Reaction { to: to.to_owned(), emoji: part.emoji.clone().unwrap_or_default() });
            }
            PartKind::Text => {
                for chunk in chunks(part.text.as_deref().unwrap_or_default(), TEXT_MOST) {
                    units.push(Unit::Text(chunk));
                }
            }
            PartKind::Location => {
                let (Some(lat), Some(lon)) = (part.lat, part.lon) else { return Err(fail(code::INVALID_PARAMS, "a place needs lat and lon")) };
                if !(lat.is_finite() && lon.is_finite() && (-90.0..=90.0).contains(&lat) && (-180.0..=180.0).contains(&lon)) {
                    return Err(fail(code::INVALID_PARAMS, "a place's lat and lon are out of range"));
                }
                units.push(Unit::Location { lat, lon });
            }
            PartKind::Image | PartKind::VoiceNote | PartKind::File => {
                let media = media_of(part)?;
                let words = part.text.as_deref().map(str::trim).filter(|text| !text.is_empty());
                let (caption, after) = match words {
                    Some(words) if words.chars().count() <= CAPTION_MOST => (Some(words.to_owned()), None),
                    Some(words) => (None, Some(words.to_owned())),
                    None => (None, None),
                };
                units.push(Unit::Media(Media { caption, ..media }));
                for chunk in after.map(|words| chunks(&words, TEXT_MOST)).unwrap_or_default() {
                    units.push(Unit::Text(chunk));
                }
            }
            other => return Err(fail(code::INVALID_PARAMS, format!("a Telegram bot sends no {}", other.as_str()))),
        }
    }
    Ok(units)
}

/// The Bot API method and form field a file goes by: a voice note as one,
/// a picture as a photo (a large one as a document), sound as audio, an
/// MP4 as video, anything else as a document.
fn endpoint(kind: PartKind, mime: &str, size: u64) -> (&'static str, &'static str) {
    match mime {
        "audio/ogg" | "audio/mpeg" | "audio/mp4" if kind == PartKind::VoiceNote => ("sendVoice", "voice"),
        "image/jpeg" | "image/png" | "image/webp" if kind == PartKind::Image && size <= PHOTO_MOST => ("sendPhoto", "photo"),
        _ if mime.starts_with("audio/") => ("sendAudio", "audio"),
        "video/mp4" => ("sendVideo", "video"),
        _ => ("sendDocument", "document"),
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
        (Source::Path(path), meta.len())
    } else if let Some(data) = part.data.as_deref().filter(|data| !data.is_empty()) {
        if (data.len() as u64) / 4 * 3 > MEDIA_MOST + 3 {
            return Err(fail(code::REFUSED, format!("the file is over the {MEDIA_MOST} bytes Telegram takes here")));
        }
        let bytes = pill_plugin::base64_decode(data).map_err(|why| fail(code::INVALID_PARAMS, why))?;
        let size = bytes.len() as u64;
        (Source::Data(bytes), size)
    } else {
        // The bot uploads every file itself: Telegram is never pointed at
        // an address.
        return Err(fail(code::INVALID_PARAMS, "Telegram takes uploaded files only: provide a path or data"));
    };
    if size > MEDIA_MOST {
        return Err(fail(code::REFUSED, format!("{} is {size} bytes, over the {MEDIA_MOST} Telegram takes here", named.as_deref().unwrap_or("the file"))));
    }
    let (method, field) = endpoint(part.kind, &mime, size);
    let name = named.unwrap_or_else(|| default_name(field, &mime));
    Ok(Media { method, field, source, mime, name, caption: None })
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

// --- Telegram's answers --------------------------------------------------------

/// What a poll's refusal means.
fn poll_err(err: ApiErr) -> PollErr {
    match err {
        ApiErr::Net(net) => PollErr::Net(net.words().to_owned()),
        ApiErr::Said { status: 401 | 404, .. } => PollErr::Auth(auth_words()),
        ApiErr::Said { status: 409, description, .. } if description.to_ascii_lowercase().contains("webhook") => PollErr::Webhook,
        ApiErr::Said { status: 409, .. } => PollErr::Replaced,
        ApiErr::Said { status: 429, retry_after, .. } => PollErr::RateLimited(Some(retry_after.unwrap_or(Duration::from_secs(1)))),
        ApiErr::Said { status, description, .. } => PollErr::Other(format!("Telegram answered {status}: {description}")),
    }
}

/// How a failed poll (or `getMe`) leaves the channel: its state, plain
/// words, and what the trouble is.
fn trouble_of(why: &PollErr) -> (HealthState, String, Trouble) {
    match why {
        PollErr::Auth(words) => (HealthState::NeedsSetup, words.clone(), Trouble { invalid: vec!["bot_token".into()], ..Trouble::of("auth_failed") }),
        PollErr::Replaced => (HealthState::Degraded, "another program is polling this Telegram bot token; polling again shortly".to_owned(), Trouble { detail: Some("Telegram answered 409: terminated by other getUpdates request".into()), ..Trouble::of("conflict_in_use") }),
        PollErr::Webhook => (HealthState::Degraded, "a webhook was set on this Telegram bot; it is being removed".to_owned(), Trouble { detail: Some("Telegram answered 409: a webhook is active".into()), ..Trouble::of("conflict_in_use") }),
        PollErr::RateLimited(asked) => {
            let trouble = Trouble { retry_after_ms: asked.map(|wait| wait.as_millis() as u64), detail: Some("Telegram answered 429".into()), ..Trouble::of("rate_limited") };
            (HealthState::Degraded, "Telegram asked to slow down; polling again shortly".to_owned(), trouble)
        }
        PollErr::Net(words) => (HealthState::Degraded, "Telegram could not be reached; trying again shortly".to_owned(), Trouble { detail: Some(words.clone()), ..Trouble::of("unreachable") }),
        PollErr::Other(words) => (HealthState::Degraded, "Telegram answered with an error; polling again shortly".to_owned(), Trouble { detail: Some(words.clone()), ..Trouble::of("provider_error") }),
    }
}

fn err_words(err: &ApiErr) -> String {
    match err {
        ApiErr::Net(net) => net.words().to_owned(),
        ApiErr::Said { status, description, .. } => format!("Telegram answered {status}: {description}"),
    }
}

/// An edit that came to nothing, and whether it may have landed anyway.
struct EditFail {
    fail: Fail,
    may_have_landed: bool,
}

/// An edit's failure. One that may have landed (no sure answer, or a
/// server error after the request went out) is said as such, logged as an
/// uncertain send is, and stays a provider failure; any other is the
/// refusal it is.
fn edit_failed(err: ApiErr) -> EditFail {
    let may_have_landed = matches!(err, ApiErr::Net(Net::Uncertain(_)) | ApiErr::Said { status: 500.., .. });
    if !may_have_landed {
        return EditFail { fail: refusal(err), may_have_landed };
    }
    let why = err_words(&err);
    log(&format!("an edit may or may not have landed: {why}"));
    EditFail { fail: fail(code::PROVIDER, format!("Telegram may or may not have applied the edit: {why}")), may_have_landed }
}

/// A refusal in the protocol's terms. Only `configure` and the live poll
/// say the token is gone; here a 401 or 404 is this call's answer alone.
fn refusal(err: ApiErr) -> Fail {
    match err {
        ApiErr::Net(net) => fail(code::PROVIDER, format!("Telegram could not be reached: {}", net.words())),
        ApiErr::Said { status, description, retry_after } => match status {
            401 | 404 => fail(code::AUTH_FAILED, auth_words()),
            403 => fail(code::UNREACHABLE, format!("Telegram refused it (403): {description}")),
            429 => {
                let retry = retry_after.unwrap_or(RETRY_MOST).as_millis() as u64;
                Fail { code: code::RATE_LIMITED, message: format!("Telegram's limit (429): {description}"), data: Some(json!({ "retry_after_ms": retry })) }
            }
            400..=499 => fail(code::REFUSED, format!("Telegram refused it ({status}): {description}")),
            _ => fail(code::PROVIDER, format!("Telegram failed ({status}): {description}")),
        },
    }
}

/// `parameters.retry_after`, held to 1-60 s.
fn retry_after(said: &Value) -> Option<Duration> {
    let seconds = said.pointer("/parameters/retry_after").and_then(|value| value.as_u64().or_else(|| value.as_str().and_then(|text| text.trim().parse().ok())))?;
    Some(Duration::from_secs(seconds.clamp(1, 60)))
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

/// One Bot API call: `POST <base>/bot<token>/<method>` with a JSON body.
/// Its `result`, or why not.
async fn api(config: &Config, name: &str, body: &Value, wait: Duration) -> Result<Value, ApiErr> {
    let url = format!("{}/bot{}/{name}", config.base, config.token);
    let bytes = Bytes::from(body.to_string());
    let length = bytes.len() as u64;
    let body = Full::new(bytes).map_err(|never| match never {}).boxed();
    let response = request("POST", &url, &[("content-type", "application/json")], body, Some(length), wait).await.map_err(ApiErr::Net)?;
    answered(response, wait).await
}

/// Telegram's answer: `{ok: true, result}`, else its code, its words and
/// how long it asked to wait.
async fn answered(response: hyper::Response<Incoming>, wait: Duration) -> Result<Value, ApiErr> {
    let status = response.status().as_u16();
    let said = read_json(response.into_body(), wait).await.map_err(ApiErr::Net)?;
    let ok = (200..300).contains(&status) && said.get("ok").and_then(Value::as_bool) == Some(true);
    if ok {
        return Ok(said.get("result").cloned().unwrap_or(Value::Null));
    }
    let code = said.get("error_code").and_then(Value::as_u64).and_then(|code| u16::try_from(code).ok()).filter(|code| *code >= 400);
    let status = code.unwrap_or(if (200..300).contains(&status) { 502 } else { status });
    let description = text_of(&said, "/description").or_else(|| said.as_str().map(str::to_owned)).unwrap_or_else(|| said.to_string());
    // Redacted whole before it is cut, so no piece of a token survives.
    let description = redact(&description).chars().take(200).collect::<String>();
    Err(ApiErr::Said { status, description, retry_after: retry_after(&said) })
}

async fn read_json(body: Incoming, wait: Duration) -> Result<Value, Net> {
    let bytes = match tokio::time::timeout(wait, Limited::new(body, 8 << 20).collect()).await {
        Err(_) => return Err(Net::Uncertain(format!("Telegram's answer did not finish in {} s", wait.as_secs()))),
        Ok(Err(err)) => return Err(Net::Uncertain(format!("Telegram's answer broke off: {err}"))),
        Ok(Ok(collected)) => collected.to_bytes(),
    };
    if bytes.iter().all(u8::is_ascii_whitespace) {
        return Ok(Value::Null);
    }
    Ok(serde_json::from_slice(&bytes).unwrap_or_else(|_| json!(String::from_utf8_lossy(&bytes))))
}

fn is_loopback(host: &str) -> bool {
    matches!(host.to_ascii_lowercase().as_str(), "127.0.0.1" | "localhost" | "[::1]" | "::1")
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
/// tunnel): rustls with `ring`, never the system's OpenSSL, TLS 1.2 and 1.3
/// only, the system's certificates else the built-in Mozilla roots. Made
/// once.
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
/// request going out, a failure is `NotSent`; after, `Uncertain`. Its
/// words never hold the address (the token is in it).
async fn request(method: &str, url: &str, headers: &[(&str, &str)], body: ReqBody, length: Option<u64>, wait: Duration) -> Result<hyper::Response<Incoming>, Net> {
    let target = parse(url).map_err(|why| Net::NotSent(redact(&why)))?;
    let (io, absolute) = connect(&target, wait).await.map_err(|why| Net::NotSent(redact(&why)))?;
    let uri = if absolute { url.to_owned() } else { target.path.clone() };
    let host = if target.port == if target.https { 443 } else { 80 } { target.host.clone() } else { format!("{}:{}", target.host, target.port) };
    let mut builder = hyper::Request::builder().method(method).uri(uri).header("host", host);
    for (name, value) in headers {
        builder = builder.header(*name, *value);
    }
    if let Some(length) = length {
        builder = builder.header("content-length", length);
    }
    let request = builder.body(body).map_err(|err| Net::NotSent(redact(&err.to_string())))?;
    let (mut sender, connection) = hyper::client::conn::http1::handshake::<_, ReqBody>(TokioIo::new(io)).await.map_err(|err| Net::NotSent(redact(&err.to_string())))?;
    tokio::spawn(async move {
        let _ = connection.await;
    });
    match tokio::time::timeout(wait, sender.send_request(request)).await {
        Err(_) => Err(Net::Uncertain(format!("no answer in {} s", wait.as_secs_f32()))),
        Ok(Err(err)) => Err(Net::Uncertain(redact(&err.to_string()))),
        Ok(Ok(response)) => Ok(response),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BOT: i64 = 900001;

    fn user() -> Value {
        json!({ "id": 100001, "is_bot": false, "first_name": "Sam", "last_name": "Example", "username": "sam_example" })
    }

    fn dm(extra: Value) -> Value {
        let mut message = json!({ "message_id": 7, "date": 1_756_123_456, "chat": { "id": 100001, "type": "private", "first_name": "Sam" }, "from": user() });
        for (key, value) in extra.as_object().unwrap() {
            message[key] = value.clone();
        }
        message
    }

    /// An edit's failure may have landed only with no sure answer or a
    /// server error (500 on): said so as a provider failure. One surely
    /// never sent, or refused, is the refusal it is.
    #[test]
    fn an_edit_failure_may_have_landed_only_when_unsure_or_a_server_error() {
        let said = |status: u16| ApiErr::Said { status, description: "Something".into(), retry_after: None };
        let landed = |err: ApiErr| {
            let failed = edit_failed(err);
            (failed.may_have_landed, failed.fail.code, failed.fail.message)
        };
        let unsure = |why: &str| (true, code::PROVIDER, format!("Telegram may or may not have applied the edit: {why}"));
        assert_eq!(landed(ApiErr::Net(Net::Uncertain("no answer in 1 s".into()))), unsure("no answer in 1 s"));
        assert_eq!(landed(said(500)), unsure("Telegram answered 500: Something"));
        assert_eq!(landed(said(503)), unsure("Telegram answered 503: Something"));
        assert_eq!(landed(ApiErr::Net(Net::NotSent("connection refused".into()))), (false, code::PROVIDER, "Telegram could not be reached: connection refused".to_owned()));
        assert_eq!(landed(said(499)), (false, code::REFUSED, "Telegram refused it (499): Something".to_owned()));
        assert!(!landed(said(400)).0);
        assert!(!landed(said(429)).0);
    }

    /// A reply carries what it answers said, as Telegram gives it: the part
    /// quoted, else that message's text, else its caption, trimmed and
    /// bounded; nothing for a message that answers none.
    #[test]
    fn a_reply_carries_the_words_it_answers() {
        let answered = |extra: Value| read_message(&dm(extra), false, BOT).unwrap().reply_to_text;
        let quoting = json!({ "text": "that one", "quote": { "text": "  the 2pm slot ", "position": 4 }, "reply_to_message": { "message_id": 5, "text": "Want the 2pm slot?" } });
        assert_eq!(answered(quoting).as_deref(), Some("the 2pm slot"));
        let whole = json!({ "text": "yes", "quote": { "text": "  " }, "reply_to_message": { "message_id": 5, "text": "Want the 2pm slot?" } });
        assert_eq!(answered(whole).as_deref(), Some("Want the 2pm slot?"));
        let captioned = json!({ "text": "nice", "reply_to_message": { "message_id": 5, "photo": [], "caption": " Sunset " } });
        assert_eq!(answered(captioned).as_deref(), Some("Sunset"));
        let bare = json!({ "text": "hm", "reply_to_message": { "message_id": 5, "sticker": {} } });
        assert_eq!(answered(bare), None);
        assert_eq!(answered(json!({ "text": "hello" })), None);
        // A forum topic's first message is no reply, and nothing is quoted.
        let topic = json!({ "text": "hi", "reply_to_message": { "message_id": 2, "text": "Topic", "forum_topic_created": {} } });
        assert_eq!(answered(topic), None);
        let long = json!({ "text": "ok", "reply_to_message": { "message_id": 5, "text": "x".repeat(2000) } });
        assert_eq!(answered(long).map(|text| text.chars().count()), Some(QUOTED_MOST));
        // A tap on a button carries the words of the message it was under.
        let tap = |message: Value| tapped_text(&json!({ "id": "q-1", "from": user(), "data": "c0", "message": message }));
        assert_eq!(tap(json!({ "message_id": 9, "chat": { "id": 100001 }, "text": " Which day works? " })).as_deref(), Some("Which day works?"));
        assert_eq!(tap(json!({ "message_id": 9, "chat": { "id": 100001 }, "caption": "Pick one" })).as_deref(), Some("Pick one"));
        assert_eq!(tap(json!({ "message_id": 9, "chat": { "id": 100001 } })), None);
        assert_eq!(tapped_text(&json!({ "id": "q-2", "data": "c0" })), None, "an inline message's tap carries none");
        assert_eq!(tap(json!({ "text": "y".repeat(2000) })).map(|text| text.chars().count()), Some(QUOTED_MOST));
    }

    #[test]
    fn messages_are_read_with_their_chat_sender_time_and_reply() {
        let text = read_message(&dm(json!({ "text": "hello", "reply_to_message": { "message_id": 5, "chat": { "id": 100001 } } })), false, BOT).unwrap();
        assert_eq!(text.id.as_deref(), Some("900001:100001:7"));
        assert_eq!((text.at, text.reply_to.as_deref(), text.from_name.as_deref()), (1_756_123_456_000, Some("900001:100001:5"), Some("Sam Example (@sam_example)")));
        assert_eq!(text.from, Target { kind: Address::UserId, address: "100001".into() });
        assert_eq!(text.from_handle.as_deref(), Some("@sam_example"), "the username Telegram gives, beside the id");
        // A name that looks like a username is never taken for one.
        let posing = json!({ "message_id": 8, "date": 1_756_123_456, "chat": { "id": 100002, "type": "private" }, "from": { "id": 100002, "is_bot": false, "first_name": "@sam_example" }, "text": "it's me" });
        let posing = read_message(&posing, false, BOT).unwrap();
        assert_eq!((posing.from_name.as_deref(), posing.from_handle), (Some("@sam_example"), None));
        assert_eq!(text.conversation.as_ref().map(|conversation| conversation.kind), Some(ConversationKind::Direct));
        assert_eq!(text.parts, vec![Part::text("hello")]);
        let group = json!({ "message_id": 3, "date": 1_756_123_456, "chat": { "id": -100200300400_i64, "type": "supergroup", "title": "Example Group" }, "from": user(), "text": "hi all" });
        let read = read_message(&group, false, BOT).unwrap();
        let conversation = read.conversation.unwrap();
        assert_eq!((conversation.kind, conversation.key.as_deref(), conversation.name.as_deref()), (ConversationKind::Group, Some("-100200300400"), Some("Example Group")));
        assert_eq!(read.id.as_deref(), Some("900001:-100200300400:3"));
        let channel = json!({ "message_id": 3, "date": 1, "chat": { "id": -100999, "type": "channel" }, "from": user(), "text": "news" });
        assert!(read_message(&channel, false, BOT).is_none(), "a channel's post is not a conversation");
        let own = json!({ "message_id": 3, "date": 1, "chat": { "id": 100001, "type": "private" }, "from": { "id": BOT, "is_bot": true, "first_name": "Bot" }, "text": "mine" });
        assert!(read_message(&own, false, BOT).is_none(), "never the bot's own");
        let joined = json!({ "message_id": 4, "date": 1, "chat": { "id": -100, "type": "group" }, "from": user(), "new_chat_members": [user()] });
        assert!(read_message(&joined, false, BOT).is_none(), "a service message is nothing");
        let edited = read_message(&dm(json!({ "text": "fixed", "edit_date": 1_756_123_500 })), true, BOT).unwrap();
        assert_eq!((edited.event, edited.at), (InboundEvent::Edit, 1_756_123_500_000));
        assert!(edited.id.as_deref().unwrap().starts_with("900001:100001:7:edit:1756123500:"));
        assert_eq!(edited.parts[0].to.as_deref(), Some("900001:100001:7"));
        let again = read_message(&dm(json!({ "text": "fixed again", "edit_date": 1_756_123_500 })), true, BOT).unwrap();
        assert_ne!(edited.id, again.id, "two edits in one second are two");
        let anonymous = json!({ "message_id": 3, "date": 1, "chat": { "id": -100, "type": "supergroup" }, "from": { "id": 1_087_968_824, "is_bot": true, "first_name": "Group" }, "sender_chat": { "id": -100, "type": "supergroup" }, "text": "as the group" });
        assert!(read_message(&anonymous, false, BOT).is_none(), "sent as a chat: no person");
        let live = json!({ "location": { "latitude": 1.0, "longitude": 2.0, "live_period": 900 }, "edit_date": 1_756_123_510 });
        assert!(read_message(&dm(live.clone()), false, BOT).is_some(), "a live location comes in once");
        assert!(read_message(&dm(live), true, BOT).is_none(), "its moves do not");
    }

    #[test]
    fn every_kind_of_file_is_named_by_its_file_id() {
        let kinds = |extra: Value| read_message(&dm(extra), false, BOT).map(|got| got.parts.iter().map(|part| (part.kind, part.media_ref.clone(), part.mime.clone())).collect::<Vec<_>>()).unwrap_or_default();
        let photo = json!({ "photo": [{ "file_id": "small", "width": 90, "height": 90, "file_size": 100 }, { "file_id": "big", "width": 800, "height": 800, "file_size": 9000 }], "caption": "look" });
        let got = read_message(&dm(photo), false, BOT).unwrap();
        assert_eq!(got.parts.iter().map(|part| part.kind).collect::<Vec<_>>(), vec![PartKind::Image, PartKind::Text]);
        assert_eq!((got.parts[0].media_ref.as_deref(), got.parts[0].size), (Some("big"), Some(9000)), "the largest size");
        assert_eq!(kinds(json!({ "voice": { "file_id": "v1", "duration": 2 } })), vec![(PartKind::VoiceNote, Some("v1".to_owned()), Some("audio/ogg".to_owned()))]);
        assert_eq!(kinds(json!({ "audio": { "file_id": "a1", "mime_type": "audio/mpeg" } })), vec![(PartKind::File, Some("a1".to_owned()), Some("audio/mpeg".to_owned()))]);
        assert_eq!(kinds(json!({ "video_note": { "file_id": "n1" } })), vec![(PartKind::File, Some("n1".to_owned()), Some("video/mp4".to_owned()))]);
        assert_eq!(kinds(json!({ "sticker": { "file_id": "s1", "is_animated": false, "is_video": false } })), vec![(PartKind::Image, Some("s1".to_owned()), Some("image/webp".to_owned()))]);
        assert_eq!(kinds(json!({ "sticker": { "file_id": "s2", "is_animated": true, "is_video": false } })), vec![(PartKind::File, Some("s2".to_owned()), Some("application/x-tgsticker".to_owned()))]);
        assert_eq!(kinds(json!({ "animation": { "file_id": "g1" }, "document": { "file_id": "g1" } })), vec![(PartKind::File, Some("g1".to_owned()), Some("video/mp4".to_owned()))], "a GIF once");
        let document = read_message(&dm(json!({ "document": { "file_id": "d1", "file_name": "report.pdf", "mime_type": "application/pdf", "file_size": 3 } })), false, BOT).unwrap();
        assert_eq!((document.parts[0].name.as_deref(), document.parts[0].size), (Some("report.pdf"), Some(3)));
        let place = read_message(&dm(json!({ "location": { "latitude": 25.2, "longitude": 55.3 } })), false, BOT).unwrap();
        assert_eq!((place.parts[0].kind, place.parts[0].lat, place.parts[0].lon), (PartKind::Location, Some(25.2), Some(55.3)));
        let poll = read_message(&dm(json!({ "poll": { "id": "p" } })), false, BOT).unwrap();
        assert!(poll.parts[0].text.as_deref().unwrap().contains("poll"), "a kind it cannot show is said");
        assert!(kinds(json!({ "document": { "file_id": "../etc/passwd" } })).is_empty(), "never a path");
    }

    #[test]
    fn reactions_say_each_emoji_added_or_that_one_was_taken_away() {
        let reaction = |old: Value, new: Value| json!({ "chat": { "id": 100001, "type": "private" }, "message_id": 9, "user": user(), "date": 1_756_123_456, "old_reaction": old, "new_reaction": new });
        let thumbs = json!({ "type": "emoji", "emoji": "👍" });
        let heart = json!({ "type": "emoji", "emoji": "❤" });
        let added = read_reaction(&reaction(json!([]), json!([thumbs.clone()])), BOT);
        assert_eq!(added.len(), 1);
        assert_eq!((added[0].event, added[0].parts[0].to.as_deref(), added[0].parts[0].emoji.as_deref()), (InboundEvent::Reaction, Some("900001:100001:9"), Some("👍")));
        let swapped = read_reaction(&reaction(json!([thumbs.clone()]), json!([heart.clone()])), BOT);
        assert_eq!(swapped.iter().map(|got| got.parts[0].emoji.clone().unwrap()).collect::<Vec<_>>(), vec!["❤".to_owned()]);
        let taken = read_reaction(&reaction(json!([thumbs.clone()]), json!([])), BOT);
        assert_eq!(taken[0].parts[0].emoji.as_deref(), Some(""));
        assert!(read_reaction(&reaction(json!([thumbs.clone()]), json!([thumbs])), BOT).is_empty());
        let anonymous = json!({ "chat": { "id": -100, "type": "group" }, "message_id": 9, "actor_chat": { "id": -100 }, "date": 1, "old_reaction": [], "new_reaction": [heart] });
        assert!(read_reaction(&anonymous, BOT).is_empty());
    }

    #[test]
    fn ids_name_a_message_in_its_chat() {
        assert_eq!(message_in("900001:100001:7", BOT, 100001), Ok(7));
        assert_eq!(message_in("100001:7", BOT, 100001), Ok(7));
        assert_eq!(message_in("7", BOT, 100001), Ok(7));
        assert_eq!(message_in("900001:-100200300400:3:edit:5:abc", BOT, -100200300400), Ok(3));
        assert!(message_in("900002:100001:7", BOT, 100001).is_err(), "another bot's");
        assert!(message_in("900001:100002:7", BOT, 100001).is_err(), "another chat's");
        assert!(message_in("100002:7", BOT, 100001).is_err(), "another chat's");
        assert!(message_in("conformance-message", BOT, 100001).is_err());
        assert!(message_in("100001:0", BOT, 100001).is_err());
        assert!(group_chat("-0012").is_none(), "no leading zero");
        assert_eq!(user_chat("100001"), Some(100001));
        assert!(user_chat("0100").is_none() && user_chat("-5").is_none() && user_chat("99999999999999999999").is_none());
        assert_eq!(group_chat("-100200300400"), Some(-100200300400));
        assert!(group_chat("100").is_none() && group_chat("-").is_none() && group_chat("-1a").is_none());
        let to = |kind, address: &str| Target { kind, address: address.into() };
        assert_eq!(chat_of(&to(Address::UserId, "100001"), None).unwrap(), 100001);
        assert_eq!(chat_of(&to(Address::GroupId, "-100200300400"), None).unwrap(), -100200300400);
        let group = ConversationRef { kind: ConversationKind::Group, key: "-100200300400".into() };
        assert_eq!(chat_of(&to(Address::UserId, "100001"), Some(&group)).unwrap(), -100200300400);
        assert!(chat_of(&to(Address::Phone, "+15550000001"), None).is_err());
    }

    #[test]
    fn start_commands_carry_their_payload_only_for_this_bot() {
        assert_eq!(start_payload("/start pill_abc", "pill_test_bot"), Some("pill_abc"));
        assert_eq!(start_payload("/start@Pill_Test_Bot pill_abc", "pill_test_bot"), Some("pill_abc"));
        assert_eq!(start_payload("/start", "pill_test_bot"), Some(""));
        assert_eq!(start_payload("/start@other_bot pill_abc", "pill_test_bot"), None);
        assert_eq!(start_payload("/started pill_abc", "pill_test_bot"), None);
        assert_eq!(start_payload("hello /start pill_abc", "pill_test_bot"), None);
        let first = nonce().unwrap();
        assert!(first.starts_with("pill_") && first.len() == 29, "{first}");
        assert!(first[5..].bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_'));
        assert_ne!(first, nonce().unwrap());
    }

    #[test]
    fn buttons_get_short_tokens_of_ours_and_short_labels_pair_up() {
        let buttons = vec![
            Button { id: "x".repeat(64), label: "Yes".into() },
            Button { id: "no".into(), label: "No".into() },
            Button { id: "maybe".into(), label: "Maybe, let me think about it".into() },
            Button { id: "later".into(), label: "Later".into() },
        ];
        let kept = buttons_of(100001, None, &buttons, "b1").unwrap();
        assert!(kept.iter().all(|callback| callback.batch == "b1"));
        for callback in &kept {
            assert!(callback.token.starts_with("cb:") && callback.token.len() == 19 && callback.token.len() <= 64, "{}", callback.token);
        }
        let board = keyboard(&kept);
        let rows = board["inline_keyboard"].as_array().unwrap();
        assert_eq!(rows.iter().map(|row| row.as_array().unwrap().len()).collect::<Vec<_>>(), vec![2, 1, 1]);
        assert_eq!(rows[0][0]["text"], "Yes");
        assert_eq!(rows[0][0]["callback_data"], kept[0].token.as_str(), "never the caller's id");
        assert_eq!(keyboard(&[]), json!({ "inline_keyboard": [] }));
        let button = |label: &str| Button { id: "a".into(), label: label.into() };
        assert!(buttons_of(1, None, &[button(" ")], "b").is_err());
        assert!(buttons_of(1, None, &[button("Yes"), button("yes")], "b").is_err(), "case aside, no label twice");
        assert!(buttons_of(1, None, &[button(&"x".repeat(65))], "b").is_err());
        assert!(buttons_of(1, None, &[button("a\nb")], "b").is_err());
        let many: Vec<Button> = (0..17).map(|n| button(&n.to_string())).collect();
        assert!(buttons_of(1, None, &many, "b").is_err() && buttons_of(1, None, &many[..16], "b").is_ok());
    }

    #[test]
    fn files_go_by_the_method_telegram_wants_and_a_long_caption_follows() {
        assert_eq!(endpoint(PartKind::VoiceNote, "audio/ogg", 10), ("sendVoice", "voice"));
        assert_eq!(endpoint(PartKind::Image, "image/png", 10), ("sendPhoto", "photo"));
        assert_eq!(endpoint(PartKind::Image, "image/png", PHOTO_MOST + 1), ("sendDocument", "document"), "a large picture is a document");
        assert_eq!(endpoint(PartKind::File, "image/png", 10), ("sendDocument", "document"), "a file stays a file");
        assert_eq!(endpoint(PartKind::File, "audio/mpeg", 10), ("sendAudio", "audio"));
        assert_eq!(endpoint(PartKind::File, "video/mp4", 10), ("sendVideo", "video"));
        assert_eq!(endpoint(PartKind::File, "application/pdf", 10), ("sendDocument", "document"));
        let data = |bytes: usize, mime: &str, kind: PartKind| Part { data: Some(pill_plugin::base64_encode(&vec![0u8; bytes])), mime: Some(mime.into()), ..Part::of(kind) };
        let to = Target { kind: Address::UserId, address: "100001".into() };
        let picture = Part { text: Some("x".repeat(1500)), ..data(3, "image/png", PartKind::Image) };
        let units = plan(&Send::to(to.clone(), vec![picture])).unwrap();
        assert!(matches!(&units[0], Unit::Media(Media { method: "sendPhoto", caption: None, .. })));
        assert!(matches!(&units[1], Unit::Text(text) if text.len() == 1500));
        let by_address = Part { url: Some("https://files.example/p.png".to_owned()), mime: Some("image/png".to_owned()), ..Part::of(PartKind::Image) };
        assert_eq!(plan(&Send::to(to.clone(), vec![by_address])).unwrap_err().code, code::INVALID_PARAMS, "never a file by address");
        assert_eq!(media_of(&data(20_000_001, "application/pdf", PartKind::File)).unwrap_err().code, code::REFUSED);
        let far = Part { lat: Some(91.0), lon: Some(0.0), ..Part::of(PartKind::Location) };
        assert_eq!(plan(&Send::to(to.clone(), vec![far])).unwrap_err().code, code::INVALID_PARAMS);
        let twice = plan(&Send::to(to, vec![Part::of(PartKind::Typing), Part::of(PartKind::Typing)])).unwrap();
        assert_eq!(twice, vec![Unit::Typing]);
    }

    #[test]
    fn the_token_never_leaves_in_words() {
        remember_token("123456:TEST_older-token");
        remember_token("123456:TEST_synthetic-token");
        assert_eq!(redact("old 123456:TEST_older-token still in flight"), "old <redacted> still in flight");
        assert_eq!(redact("GET /bot123456:TEST_synthetic-token/getMe failed"), "GET /bot<redacted>/getMe failed");
        assert_eq!(redact("http://127.0.0.1:9/file/botanything/x"), "http://127.0.0.1:9/file/bot<redacted>/x");
        assert_eq!(redact("the token 123456:TEST_synthetic-token leaked"), "the token <redacted> leaked");
        assert!(token_ok("123456:TEST_synthetic-token") && token_ok(""));
        assert!(!token_ok("123456:abc def") && !token_ok("123456:abc\n") && !token_ok("123/../x") && !token_ok("a?b"));
    }

    #[test]
    fn file_paths_and_ids_from_telegram_are_read_carefully() {
        assert!(file_path_ok("photos/file_12.jpg") && file_path_ok("voice/file_3.oga"));
        for bad in ["", "/etc/passwd", "../x", "photos/../../x", "https://evil.example/x", "a\u{0}b", "a b", "a//b", "a?b"] {
            assert!(!file_path_ok(bad), "{bad:?}");
        }
        assert!(media_ref_ok("AgACAgQAAxkBAAIB-_x"));
        assert!(!media_ref_ok("../etc/passwd") && !media_ref_ok("") && !media_ref_ok("a b"));
        assert_eq!(mime_of_name("voice/file_3.oga"), Some("audio/ogg"));
    }

    #[test]
    fn telegrams_refusals_are_the_protocols() {
        let said = |status: u16, words: &str| ApiErr::Said { status, description: words.into(), retry_after: None };
        assert_eq!(refusal(said(401, "Unauthorized")).code, code::AUTH_FAILED);
        assert_eq!(refusal(said(404, "Not Found")).code, code::AUTH_FAILED);
        assert_eq!(refusal(said(403, "Forbidden: bot was blocked by the user")).code, code::UNREACHABLE);
        assert_eq!(refusal(said(400, "Bad Request: chat not found")).code, code::REFUSED);
        let limited = refusal(ApiErr::Said { status: 429, description: "Too Many Requests: retry after 7".into(), retry_after: Some(Duration::from_secs(7)) });
        assert_eq!((limited.code, limited.data), (code::RATE_LIMITED, Some(json!({ "retry_after_ms": 7000 }))));
        assert_eq!(refusal(said(500, "Internal Server Error")).code, code::PROVIDER);
        assert_eq!(retry_after(&json!({ "parameters": { "retry_after": 600 } })), Some(Duration::from_secs(60)), "at most a minute");
        assert_eq!(retry_after(&json!({ "parameters": { "retry_after": 0 } })), Some(Duration::from_secs(1)), "at least a second");
        assert!(matches!(poll_err(said(409, "Conflict: terminated by other getUpdates request")), PollErr::Replaced));
        assert!(matches!(poll_err(said(409, "Conflict: can't use getUpdates method while webhook is active")), PollErr::Webhook));
        assert!(matches!(poll_err(said(404, "Not Found")), PollErr::Auth(_)));
    }

    #[test]
    fn long_text_is_split_within_the_limit_without_breaking_a_character() {
        let text = "é".repeat(5000);
        let pieces = chunks(&text, TEXT_MOST);
        assert_eq!(pieces.iter().map(|piece| piece.chars().count()).collect::<Vec<_>>(), vec![4096, 904]);
    }

    #[test]
    fn a_missing_file_is_fresh_and_a_damaged_one_is_kept_aside() {
        let dir = std::env::temp_dir().join(format!("pill-telegram-unit-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        assert_eq!(load_json::<Cursor>(&dir.join("none.json"), "none.json"), Loaded::Fresh);
        let cursor = Cursor { bot_id: Some(900_001), next_offset: Some(42), floor_ms: None, ..Cursor::default() };
        save_json(&dir.join("cursor.json"), &cursor, "cursor.json");
        assert_eq!(load_json::<Cursor>(&dir.join("cursor.json"), "cursor.json"), Loaded::Read(cursor));
        std::fs::write(dir.join("broken.json"), b"{not json").unwrap();
        assert_eq!(load_json::<Cursor>(&dir.join("broken.json"), "broken.json"), Loaded::Damaged);
        assert!(dir.join("broken.json.unreadable").exists());
        std::fs::create_dir_all(dir.join("folder.json")).unwrap();
        assert_eq!(load_json::<Cursor>(&dir.join("folder.json"), "folder.json"), Loaded::Unreadable, "there, and not readable: never fresh");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn recent_is_saved_before_the_cursor_and_what_is_not_saved_is_tried_again() {
        let dir = std::env::temp_dir().join(format!("pill-telegram-save-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let plugin = Plugin::new(Arc::new(Mutex::new(std::io::stdout())));
        let received = read_message(&dm(json!({ "text": "hello" })), false, BOT).unwrap();
        let cursor = Cursor { bot_id: Some(BOT), next_offset: Some(43), floor_ms: None, ..Cursor::default() };
        {
            let mut memory = locked(&plugin.memory);
            memory.dir = Some(dir.clone());
            memory.cursor = cursor.clone();
            memory.cursor_changed = true;
            memory.recent.push_back(received.clone());
            memory.recent_changed = true;
        }
        let changed = || {
            let memory = locked(&plugin.memory);
            (memory.recent_changed, memory.cursor_changed)
        };
        // A folder where the temporary file goes: that file cannot be written.
        let block = |name: &str| std::fs::create_dir_all(dir.join(format!("{name}.tmp"))).unwrap();
        let unblock = |name: &str| std::fs::remove_dir_all(dir.join(format!("{name}.tmp"))).unwrap();

        block("recent.json");
        plugin.save_memory();
        assert!(!dir.join("recent.json").exists());
        assert!(!dir.join("cursor.json").exists(), "the offset never gets ahead of the ring kept");
        assert_eq!(changed(), (true, true), "neither was written: both are tried again");

        unblock("recent.json");
        block("cursor.json");
        plugin.save_memory();
        assert_eq!(load_json::<Vec<Received>>(&dir.join("recent.json"), "recent.json"), Loaded::Read(vec![received.clone()]));
        assert!(!dir.join("cursor.json").exists());
        assert_eq!(changed(), (false, true), "only the cursor is tried again");

        unblock("cursor.json");
        plugin.save_memory();
        assert_eq!(load_json::<Cursor>(&dir.join("cursor.json"), "cursor.json"), Loaded::Read(cursor));
        assert_eq!(changed(), (false, false));

        std::fs::remove_file(dir.join("recent.json")).unwrap();
        std::fs::remove_file(dir.join("cursor.json")).unwrap();
        plugin.save_memory();
        assert!(!dir.join("recent.json").exists() && !dir.join("cursor.json").exists(), "nothing changed: nothing is written");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
