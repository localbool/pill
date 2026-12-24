//! Run Cloud's billing guard: the hub's own fence around a hosted server
//! that bills per active simulator minute (`dev.pill.run-cloud`).
//!
//! Run Cloud's server stops nothing on its own until its connector's
//! limits (5 minutes idle, 30 at most), and an agent that forgets a
//! simulator, or two threads that drive the same one, cost the member.
//! Every `tools/call` to it passes through here twice, from
//! [`crate::mcp_proxy`]'s hosted-server exchange:
//!
//! - **Before** ([`Ledger::before_call`]): an upload (`create_app_upload`,
//!   `upload_app`) is checked for size and shape before anything is billed
//!   or sent ([`check_upload`]): an Xcode archive, a DerivedData folder
//!   itself or its intermediates (anything but a built product under
//!   `Build/Products`) is refused, one past
//!   [`GuardConfig::upload_most_bytes`] is refused, one past
//!   [`GuardConfig::upload_warn_bytes`] or an uncompressed bundle is let
//!   through with a warning. A call that names a simulator another thread
//!   started is let through with a warning that never names that thread
//!   (it may be another project's), unless the owner handed it to the
//!   caller, who then owns it.
//! - **After** ([`Ledger::after_call`]): a started simulator is kept in the
//!   ledger with its owning thread, profile and times; a stopped one is let
//!   go; any call of the owner on it counts as its heartbeat; a handoff tag
//!   (`set_simulator_tags` with `pill-handoff=<thread id>`) names the
//!   thread it goes to. What the guard says is added to the call's result
//!   as one more text item ([`annotate`]), so the agent reads it.
//!
//! The hub's sweep asks [`Ledger::due`] for simulators past
//! [`HEARTBEAT_EVERY_MS`] without a touch, once per that interval each, and
//! nudges the owning thread's sessions with the same profile's server. The
//! ledger is the hub's memory alone (never a secret, never written to disk),
//! by profile and simulator: the same id under two accounts is two
//! simulators. One untouched past [`FORGET_AFTER_MS`] is let go, as Run
//! Cloud closes it by then.
//!
//! Run Cloud's tools name a simulator by `sessionId` (or `session_id`,
//! `simulatorId`, `simulator_id`, `id`); their exact argument names were
//! read from its documentation, and every one of them is looked for.

use std::collections::BTreeMap;

use serde_json::{json, Value};

/// The catalog id the guard holds (`dev.pill.run-cloud`).
pub const INTEGRATION: &str = "run-cloud";
/// How long a simulator may go untouched by its owner before it is
/// reminded: 15 minutes.
pub const HEARTBEAT_EVERY_MS: i64 = 15 * 60_000;
/// How long a simulator untouched is kept in the ledger: just past Run
/// Cloud's own caps (5 minutes idle, 30 at most for one an agent started),
/// it is closed upstream.
pub const FORGET_AFTER_MS: i64 = 35 * 60_000;
/// The most simulators the ledger keeps (the oldest let go past it).
pub const LEDGER_MOST: usize = 256;
/// The tag that hands a simulator to another thread.
pub const HANDOFF_TAG: &str = "pill-handoff";
/// An upload past this many bytes is let through with a warning.
pub const UPLOAD_WARN_BYTES: u64 = 256 * 1024 * 1024;
/// An upload past this many bytes is refused before it is billed.
pub const UPLOAD_MOST_BYTES: u64 = 1024 * 1024 * 1024;

const START: &str = "start_simulator";
const STOP: &str = "stop_simulator";
const TAG: &str = "set_simulator_tags";
const UPLOADS: [&str; 2] = ["create_app_upload", "upload_app"];
const ID_KEYS: [&str; 5] = ["sessionId", "session_id", "simulatorId", "simulator_id", "id"];
const SIZE_KEYS: [&str; 10] = ["sizeBytes", "size_bytes", "byteSize", "byte_size", "fileSize", "file_size", "contentLength", "content_length", "size", "bytes"];
/// Xcode's intermediates and index folders (names only Xcode uses): never a
/// product to upload, wherever they are.
const INTERMEDIATES: [&str; 3] = ["intermediates.noindex", "index.noindex", "modulecache.noindex"];
const NAME_KEYS: [&str; 6] = ["filename", "fileName", "file_name", "name", "path", "localPath"];

/// The upload size limits, in bytes: as the hub's environment sets them
/// (`PILL_RUN_CLOUD_UPLOAD_WARN_MIB`, `PILL_RUN_CLOUD_UPLOAD_MOST_MIB`),
/// else [`UPLOAD_WARN_BYTES`] and [`UPLOAD_MOST_BYTES`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GuardConfig {
    pub upload_warn_bytes: u64,
    pub upload_most_bytes: u64,
}

impl Default for GuardConfig {
    fn default() -> Self {
        GuardConfig { upload_warn_bytes: UPLOAD_WARN_BYTES, upload_most_bytes: UPLOAD_MOST_BYTES }
    }
}

impl GuardConfig {
    /// The defaults, each replaced where the hub's environment gives a
    /// whole number of MiB above zero; a warning never above the limit.
    pub fn from_env() -> Self {
        let mib = |name: &str| std::env::var(name).ok().and_then(|value| value.trim().parse::<u64>().ok()).filter(|value| *value > 0).map(|value| value.saturating_mul(1024 * 1024));
        let most = mib("PILL_RUN_CLOUD_UPLOAD_MOST_MIB").unwrap_or(UPLOAD_MOST_BYTES);
        let warn = mib("PILL_RUN_CLOUD_UPLOAD_WARN_MIB").unwrap_or(UPLOAD_WARN_BYTES).min(most);
        GuardConfig { upload_warn_bytes: warn, upload_most_bytes: most }
    }
}

/// One simulator a thread started and has not stopped.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ActiveSimulator {
    pub simulator_id: String,
    /// The thread that started it, or took it by handoff.
    pub thread: String,
    /// The profile's server it runs under (the bridged server's id).
    pub profile: String,
    pub started_at_ms: i64,
    pub last_heartbeat_at_ms: i64,
    pub last_reminded_at_ms: Option<i64>,
    /// The thread it is being handed to, until that thread touches it.
    pub handoff_to: Option<String>,
}

/// A reminder the sweep sends a simulator's owning thread.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Reminder {
    pub thread: String,
    pub profile: String,
    pub simulator_id: String,
    pub text: String,
}

/// What a call may do, worked out before it is sent.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Before {
    /// Never sent: the words say why and what to do instead.
    Refuse(String),
    /// Sent, these said with its result.
    Go(Vec<String>),
}

/// The active simulators, by profile and id ([`slot`]).
#[derive(Debug, Default)]
pub struct Ledger {
    simulators: BTreeMap<String, ActiveSimulator>,
}

/// Where a simulator is kept in the ledger: its profile's server and its id,
/// so the same id under two accounts is never one simulator.
fn slot(profile: &str, simulator: &str) -> String {
    format!("{profile}\u{0}{simulator}")
}

fn minutes(ms: i64) -> i64 {
    (ms.max(0) + 30_000) / 60_000
}

/// The text of a JSON value as the guard reads an id: a string, or a
/// whole number written out; at most 128 printable characters.
fn id_text(value: &Value) -> Option<String> {
    let text = match value {
        Value::String(text) => text.trim().to_owned(),
        Value::Number(number) if number.is_u64() || number.is_i64() => number.to_string(),
        _ => return None,
    };
    (!text.is_empty() && text.len() <= 128 && text.bytes().all(|b| b.is_ascii_graphic())).then_some(text)
}

/// The simulator a tool's arguments name, by any of [`ID_KEYS`].
pub fn simulator_named(args: &Value) -> Option<String> {
    ID_KEYS.iter().find_map(|key| args.get(*key).and_then(id_text))
}

/// The simulator a `start_simulator` result names: in its
/// `structuredContent`, or a text item that is one JSON object; at the top,
/// or under `session` or `simulator`.
pub fn started_simulator(result: &Value) -> Option<String> {
    let mut found: Vec<Value> = Vec::new();
    if let Some(structured) = result.get("structuredContent") {
        found.push(structured.clone());
    }
    for item in result.get("content").and_then(Value::as_array).into_iter().flatten() {
        if let Some(text) = item.get("text").and_then(Value::as_str) {
            if let Ok(parsed) = serde_json::from_str::<Value>(text) {
                found.push(parsed);
            }
        }
    }
    found.iter().find_map(|value| simulator_named(value).or_else(|| ["session", "simulator"].iter().find_map(|key| value.get(*key).and_then(simulator_named))))
}

/// Whether a result is a tool's success: not `isError`.
fn succeeded(result: Option<&Value>) -> bool {
    result.is_some_and(|result| result.get("isError").and_then(Value::as_bool) != Some(true))
}

/// The thread a `set_simulator_tags` call hands its simulator to: a tag
/// [`HANDOFF_TAG`] whose value is a thread id, written as an object's key
/// (`{"pill-handoff": "thr_…"}`), a `key=value` or `key:value` string, or a
/// `{key, value}` item.
pub fn handoff_target(args: &Value) -> Option<String> {
    let thread = |value: &str| {
        let value = value.trim();
        (value.len() == 30 && value.starts_with("thr_") && value[4..].bytes().all(|b| b.is_ascii_alphanumeric())).then(|| value.to_owned())
    };
    let tags = args.get("tags")?;
    match tags {
        Value::Object(map) => map.iter().find(|(key, _)| key.eq_ignore_ascii_case(HANDOFF_TAG)).and_then(|(_, value)| value.as_str()).and_then(thread),
        Value::Array(items) => items.iter().find_map(|item| match item {
            Value::String(text) => text.split_once(['=', ':']).filter(|(key, _)| key.trim().eq_ignore_ascii_case(HANDOFF_TAG)).and_then(|(_, value)| thread(value)),
            Value::Object(pair) => pair.get("key").and_then(Value::as_str).filter(|key| key.eq_ignore_ascii_case(HANDOFF_TAG)).and(pair.get("value").and_then(Value::as_str)).and_then(thread),
            _ => None,
        }),
        _ => None,
    }
}

/// A size as a number of bytes: a whole number, a decimal or scientific one
/// (`2.0e9`), or text of one with an optional unit (`"1.5 GB"`, `"700MiB"`).
/// Anything else, or a negative or endless number, is no size.
pub fn bytes_of(value: &Value) -> Option<u64> {
    let whole = |n: f64| (n.is_finite() && n >= 0.0).then(|| if n >= u64::MAX as f64 { u64::MAX } else { n.ceil() as u64 });
    match value {
        Value::Number(number) => number.as_u64().or_else(|| number.as_f64().and_then(whole)),
        Value::String(text) => {
            let text = text.trim();
            let split = text.find(|c: char| c.is_ascii_alphabetic() && c != 'e' && c != 'E').unwrap_or(text.len());
            let (number, unit) = text.split_at(split);
            let unit = unit.trim().to_ascii_lowercase();
            let scale: f64 = match unit.as_str() {
                "" | "b" | "bytes" => 1.0,
                "kb" => 1e3,
                "mb" => 1e6,
                "gb" => 1e9,
                "kib" | "k" => 1024.0,
                "mib" | "m" => 1024.0 * 1024.0,
                "gib" | "g" => 1024.0 * 1024.0 * 1024.0,
                _ => return None,
            };
            number.trim().parse::<f64>().ok().and_then(|n| whole(n * scale))
        }
        _ => None,
    }
}

/// An upload's declared size and name, as its arguments give them.
fn upload_of(args: &Value) -> (Option<u64>, Option<String>) {
    let size = SIZE_KEYS.iter().find_map(|key| args.get(*key).and_then(bytes_of));
    let name = NAME_KEYS.iter().find_map(|key| args.get(*key).and_then(Value::as_str)).map(str::to_owned);
    (size, name)
}

/// Why a path (lower case, `/`-separated) is not a product to upload: a
/// DerivedData folder itself or a project's whole folder in it, anything in
/// its intermediates or indexes, or anything in it outside `Build/Products`.
/// A built product there (`…/DerivedData/<project>/Build/Products/Debug-iphonesimulator/MyApp.app.zip`)
/// is fine: it is where Xcode puts it.
pub fn derived_data_problem(path: &str) -> Option<&'static str> {
    let parts: Vec<&str> = path.split('/').filter(|part| !part.is_empty() && *part != ".").collect();
    if parts.iter().any(|part| INTERMEDIATES.contains(part)) {
        return Some("is in Xcode's intermediates or indexes, not a built product");
    }
    let at = parts.iter().position(|part| *part == "deriveddata")?;
    let rest = &parts[at + 1..];
    // DerivedData itself, or one project's whole folder in it.
    if rest.len() <= 1 {
        return Some("is a DerivedData folder, which carries intermediates and indexes");
    }
    // Only a product under <project>/Build/Products/<config>/.
    let products = rest.len() >= 5 && rest[1] == "build" && rest[2] == "products";
    if !products {
        return Some("is inside DerivedData but not a built product under Build/Products");
    }
    None
}

fn mib(bytes: u64) -> u64 {
    bytes.div_ceil(1024 * 1024)
}

/// An upload checked before it is billed or sent: refused for an Xcode
/// archive, a DerivedData folder or a size past the limit; warned for a
/// size past the warning, an unzipped bundle or a device build.
pub fn check_upload(config: &GuardConfig, args: &Value) -> Before {
    let (size, name) = upload_of(args);
    let mut notes = Vec::new();
    if let Some(name) = &name {
        let lower = name.to_ascii_lowercase().replace('\\', "/");
        if lower.contains(".xcarchive") {
            return Before::Refuse(format!("Pill refused this upload before it was sent: {name} is an Xcode archive (.xcarchive), which holds symbols and every build product. Export the simulator .app from it, zip that (ditto -c -k --keepParent MyApp.app MyApp.app.zip), and upload the zip."));
        }
        if let Some(why) = derived_data_problem(&lower) {
            return Before::Refuse(format!("Pill refused this upload before it was sent: {name} {why}. Upload only the built .app from DerivedData/<project>/Build/Products/<config>-iphonesimulator, zipped (ditto -c -k --keepParent MyApp.app MyApp.app.zip)."));
        }
        if lower.ends_with(".app") || lower.ends_with(".tar") {
            notes.push(format!("{name} is not compressed: zip it first (ditto -c -k --keepParent) so the upload is smaller."));
        }
        if lower.ends_with(".ipa") {
            notes.push(format!("{name} is a device build (.ipa): iOS simulators need a simulator .app, zipped."));
        }
    }
    if let Some(size) = size {
        if size > config.upload_most_bytes {
            return Before::Refuse(format!(
                "Pill refused this upload before it was sent: {} MiB is past the {} MiB limit for one app. Upload a Debug simulator build of the .app alone, zipped, without dSYMs, an .xcarchive or DerivedData.",
                mib(size),
                mib(config.upload_most_bytes)
            ));
        }
        if size > config.upload_warn_bytes {
            notes.push(format!("This upload is {} MiB, past {} MiB: check it is the simulator .app alone, zipped, without dSYMs or DerivedData.", mib(size), mib(config.upload_warn_bytes)));
        }
    }
    Before::Go(notes)
}

impl Ledger {
    pub fn len(&self) -> usize {
        self.simulators.len()
    }

    pub fn is_empty(&self) -> bool {
        self.simulators.is_empty()
    }

    /// A simulator of `profile`'s, by id.
    pub fn get(&self, profile: &str, simulator: &str) -> Option<&ActiveSimulator> {
        self.simulators.get(&slot(profile, simulator))
    }

    /// Every kept simulator's times moved back by `ms` (tests: time passing).
    #[cfg(test)]
    pub fn backdate(&mut self, ms: i64) {
        for sim in self.simulators.values_mut() {
            sim.started_at_ms -= ms;
            sim.last_heartbeat_at_ms -= ms;
            sim.last_reminded_at_ms = sim.last_reminded_at_ms.map(|at| at - ms);
        }
    }

    /// A thread's simulators, oldest first.
    pub fn owned_by(&self, thread: &str) -> Vec<&ActiveSimulator> {
        let mut owned: Vec<&ActiveSimulator> = self.simulators.values().filter(|sim| sim.thread == thread).collect();
        owned.sort_by_key(|sim| sim.started_at_ms);
        owned
    }

    /// Simulators untouched past [`FORGET_AFTER_MS`] let go, then the
    /// oldest past [`LEDGER_MOST`].
    fn prune(&mut self, now: i64) {
        self.simulators.retain(|_, sim| now.saturating_sub(sim.last_heartbeat_at_ms) < FORGET_AFTER_MS);
        while self.simulators.len() > LEDGER_MOST {
            let Some(oldest) = self.simulators.iter().min_by_key(|(_, sim)| sim.last_heartbeat_at_ms).map(|(at, _)| at.clone()) else { break };
            self.simulators.remove(&oldest);
        }
    }

    /// A call of `tool` with `args` by `thread` on `profile`'s server,
    /// before it is sent ([`Before`]).
    pub fn before_call(&mut self, config: &GuardConfig, thread: &str, profile: &str, tool: &str, args: &Value, now: i64) -> Before {
        self.prune(now);
        let mut notes = Vec::new();
        if UPLOADS.contains(&tool) {
            match check_upload(config, args) {
                Before::Refuse(why) => return Before::Refuse(why),
                Before::Go(said) => notes.extend(said),
            }
        }
        let Some(id) = simulator_named(args) else { return Before::Go(notes) };
        let Some(sim) = self.simulators.get_mut(&slot(profile, &id)) else { return Before::Go(notes) };
        if sim.thread == thread {
            return Before::Go(notes);
        }
        if sim.handoff_to.as_deref() == Some(thread) {
            notes.push(format!("Simulator {id} was handed to this thread: it is yours now. Stop it with stop_simulator when done."));
            sim.thread = thread.to_owned();
            sim.handoff_to = None;
            sim.last_heartbeat_at_ms = now;
            sim.last_reminded_at_ms = None;
            return Before::Go(notes);
        }
        // Its owner is never named: it may be another project's thread.
        notes.push(format!(
            "Warning: simulator {id} belongs to another thread (started {} min ago), not this one. Don't drive or stop it without its owner: it hands it over with set_simulator_tags and {HANDOFF_TAG}={thread}.",
            minutes(now.saturating_sub(sim.started_at_ms))
        ));
        Before::Go(notes)
    }

    /// A call of `tool` with `args` by `thread` on `profile`'s server, after
    /// it answered `result` (the JSON-RPC `result`, none for an error): the
    /// ledger kept, and what is said with the result.
    pub fn after_call(&mut self, thread: &str, profile: &str, tool: &str, args: &Value, result: Option<&Value>, now: i64) -> Vec<String> {
        let mut notes = Vec::new();
        let ok = succeeded(result);
        match tool {
            START if ok => match result.and_then(started_simulator) {
                Some(id) => {
                    self.simulators.insert(
                        slot(profile, &id),
                        ActiveSimulator { simulator_id: id.clone(), thread: thread.to_owned(), profile: profile.to_owned(), started_at_ms: now, last_heartbeat_at_ms: now, last_reminded_at_ms: None, handoff_to: None },
                    );
                    notes.push(format!(
                        "Simulator {id} is billed per active minute to this thread ({thread}). Touch it at least every {} minutes while you need it, and stop it with stop_simulator as soon as you are done. To hand it to another thread: set_simulator_tags with {HANDOFF_TAG}=<thread id>.",
                        HEARTBEAT_EVERY_MS / 60_000
                    ));
                }
                None => notes.push("Pill could not read this simulator's id: stop it with stop_simulator as soon as you are done, since it is billed per active minute.".to_owned()),
            },
            STOP if ok => {
                if let Some(id) = simulator_named(args) {
                    if let Some(sim) = self.simulators.remove(&slot(profile, &id)) {
                        notes.push(format!("Simulator {id} stopped after {} min.", minutes(now.saturating_sub(sim.started_at_ms))));
                    }
                }
            }
            _ => {}
        }
        if ok && tool != STOP {
            if let Some(id) = simulator_named(args) {
                if let Some(sim) = self.simulators.get_mut(&slot(profile, &id)).filter(|sim| sim.thread == thread) {
                    sim.last_heartbeat_at_ms = now;
                    sim.last_reminded_at_ms = None;
                    if tool == TAG {
                        if let Some(to) = handoff_target(args).filter(|to| to != thread) {
                            notes.push(format!("Simulator {id} is being handed to {to}: it becomes that thread's once it touches it. Until then it stays yours."));
                            sim.handoff_to = Some(to);
                        }
                    }
                }
            }
        }
        // This thread's other simulators it has let go quiet.
        for sim in self.simulators.values().filter(|sim| sim.thread == thread && now.saturating_sub(sim.last_heartbeat_at_ms) >= HEARTBEAT_EVERY_MS) {
            notes.push(format!("Simulator {} has not been touched for {} min and may still be billed: use it or stop it with stop_simulator.", sim.simulator_id, minutes(now.saturating_sub(sim.last_heartbeat_at_ms))));
        }
        self.prune(now);
        notes
    }

    /// The reminders due at `now`: each simulator untouched past
    /// [`HEARTBEAT_EVERY_MS`], at most once per that interval, marked
    /// reminded.
    pub fn due(&mut self, now: i64) -> Vec<Reminder> {
        self.prune(now);
        let mut due = Vec::new();
        for sim in self.simulators.values_mut() {
            let quiet = now.saturating_sub(sim.last_heartbeat_at_ms);
            let reminded_lately = sim.last_reminded_at_ms.is_some_and(|at| now.saturating_sub(at) < HEARTBEAT_EVERY_MS);
            if quiet < HEARTBEAT_EVERY_MS || reminded_lately {
                continue;
            }
            sim.last_reminded_at_ms = Some(now);
            due.push(Reminder {
                thread: sim.thread.clone(),
                profile: sim.profile.clone(),
                simulator_id: sim.simulator_id.clone(),
                text: format!(
                    "Run Cloud simulator {} started by this thread has not been touched for {} min and may still be billed per active minute: use it, or stop it with stop_simulator.",
                    sim.simulator_id,
                    minutes(quiet)
                ),
            });
        }
        due
    }
}

/// A refused call's answer: a tool result marked `isError`, its words for
/// the agent.
pub fn refused_answer(id: Option<&Value>, why: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id.cloned().unwrap_or(Value::Null), "result": { "content": [{ "type": "text", "text": why }], "isError": true } })
}

/// `notes` said with a call's result: one more text item, prefixed
/// "Pill:", at the end of its `content`.
pub fn annotate(result: &mut Value, notes: &[String]) {
    if notes.is_empty() {
        return;
    }
    let Some(object) = result.as_object_mut() else { return };
    let text = format!("Pill: {}", notes.join("\n"));
    match object.get_mut("content").and_then(Value::as_array_mut) {
        Some(content) => content.push(json!({ "type": "text", "text": text })),
        None => {
            object.insert("content".into(), json!([{ "type": "text", "text": text }]));
        }
    }
}

/// An MCP `notifications/message` carrying a reminder, as the hub passes a
/// hosted server's own messages on.
pub fn reminder_notice(reminder: &Reminder) -> Value {
    json!({ "jsonrpc": "2.0", "method": "notifications/message", "params": { "level": "warning", "logger": "pill.run-cloud", "data": reminder.text } })
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "thr_01ARZ3NDEKTSV4RRFFQ69G5FAV";
    const B: &str = "thr_01ARZ3NDEKTSV4RRFFQ69G5FBV";
    const MIN: i64 = 60_000;

    fn started(id: &str) -> Value {
        json!({ "content": [{ "type": "text", "text": json!({ "session": { "id": id, "status": "booting" } }).to_string() }] })
    }

    fn start(ledger: &mut Ledger, thread: &str, id: &str, now: i64) -> Vec<String> {
        ledger.after_call(thread, "srv", START, &json!({ "platform": "ios" }), Some(&started(id)), now)
    }

    #[test]
    fn a_started_simulator_is_owned_reminded_and_let_go_when_stopped() {
        let mut ledger = Ledger::default();
        let notes = start(&mut ledger, A, "sim-1", 0);
        assert!(notes[0].contains("sim-1") && notes[0].contains("stop_simulator") && notes[0].contains(A), "{notes:?}");
        let sim = ledger.get("srv", "sim-1").unwrap();
        assert_eq!((sim.thread.as_str(), sim.profile.as_str(), sim.started_at_ms), (A, "srv", 0));
        assert!(ledger.due(14 * MIN).is_empty(), "not yet");
        // A touch by its owner is its heartbeat.
        ledger.after_call(A, "srv", "take_screenshot", &json!({ "sessionId": "sim-1" }), Some(&json!({ "content": [] })), 10 * MIN);
        assert!(ledger.due(24 * MIN).is_empty(), "heartbeat at 10");
        let due = ledger.due(25 * MIN);
        assert_eq!(due.len(), 1);
        assert_eq!((due[0].thread.as_str(), due[0].simulator_id.as_str()), (A, "sim-1"));
        assert!(due[0].text.contains("15 min") && due[0].text.contains("stop_simulator"), "{}", due[0].text);
        assert!(ledger.due(30 * MIN).is_empty(), "once per interval");
        assert_eq!(ledger.due(40 * MIN).len(), 1, "again after another interval");
        // A call by the owner on another tool says the quiet one.
        start(&mut ledger, A, "sim-2", 41 * MIN);
        let said = ledger.after_call(A, "srv", "list_simulators", &json!({}), Some(&json!({})), 42 * MIN);
        assert!(said.iter().any(|note| note.contains("sim-1") && note.contains("may still be billed")), "{said:?}");
        let stopped = ledger.after_call(A, "srv", STOP, &json!({ "sessionId": "sim-1" }), Some(&json!({ "content": [] })), 43 * MIN);
        assert!(stopped[0].contains("stopped after 43 min"), "{stopped:?}");
        assert!(ledger.get("srv", "sim-1").is_none() && ledger.get("srv", "sim-2").is_some());
        // A failed stop keeps it.
        ledger.after_call(A, "srv", STOP, &json!({ "sessionId": "sim-2" }), Some(&json!({ "isError": true, "content": [] })), 44 * MIN);
        assert!(ledger.get("srv", "sim-2").is_some(), "still running");
        ledger.after_call(A, "srv", STOP, &json!({ "sessionId": "sim-2" }), None, 44 * MIN);
        assert!(ledger.get("srv", "sim-2").is_some(), "an error is not a stop");
    }

    #[test]
    fn a_failed_or_unreadable_start_keeps_nothing_but_says_to_stop() {
        let mut ledger = Ledger::default();
        assert!(ledger.after_call(A, "srv", START, &json!({}), Some(&json!({ "isError": true })), 0).is_empty());
        let said = ledger.after_call(A, "srv", START, &json!({}), Some(&json!({ "content": [{ "type": "text", "text": "booting" }] })), 0);
        assert!(ledger.is_empty() && said[0].contains("could not read"), "{said:?}");
        // structuredContent and every id key are read.
        for (result, id) in [
            (json!({ "structuredContent": { "sessionId": "s-a" } }), "s-a"),
            (json!({ "structuredContent": { "simulator": { "simulator_id": "s-b" } } }), "s-b"),
            (json!({ "content": [{ "type": "text", "text": "{\"session_id\": 42}" }] }), "42"),
        ] {
            assert_eq!(started_simulator(&result).as_deref(), Some(id), "{result}");
        }
        assert_eq!(started_simulator(&json!({ "structuredContent": { "id": "has space" } })), None, "an id is printable");
    }

    #[test]
    fn another_threads_simulator_is_warned_unless_handed_over() {
        let mut ledger = Ledger::default();
        start(&mut ledger, A, "sim-1", 0);
        let config = GuardConfig::default();
        let Before::Go(warned) = ledger.before_call(&config, B, "srv", "tap", &json!({ "sessionId": "sim-1", "x": 0.5 }), 5 * MIN) else { panic!("warned, not refused") };
        assert!(warned[0].starts_with("Warning") && warned[0].contains("another thread") && warned[0].contains(&format!("{HANDOFF_TAG}={B}")), "{warned:?}");
        assert!(!warned[0].contains(A), "the owner, maybe another project's thread, is never named: {warned:?}");
        // B's touch is no heartbeat of A's.
        ledger.after_call(B, "srv", "tap", &json!({ "sessionId": "sim-1" }), Some(&json!({})), 5 * MIN);
        assert_eq!(ledger.get("srv", "sim-1").unwrap().last_heartbeat_at_ms, 0);
        // A hands it to B by tag; B's next call takes it.
        let said = ledger.after_call(A, "srv", TAG, &json!({ "sessionId": "sim-1", "tags": { "pill-handoff": B } }), Some(&json!({})), 6 * MIN);
        assert!(said[0].contains("being handed to") && said[0].contains(B), "{said:?}");
        assert_eq!(ledger.get("srv", "sim-1").unwrap().handoff_to.as_deref(), Some(B));
        let Before::Go(took) = ledger.before_call(&config, B, "srv", "tap", &json!({ "sessionId": "sim-1" }), 7 * MIN) else { panic!() };
        assert!(took[0].contains("it is yours now"), "{took:?}");
        let sim = ledger.get("srv", "sim-1").unwrap();
        assert_eq!((sim.thread.as_str(), sim.handoff_to.as_ref(), sim.last_heartbeat_at_ms), (B, None, 7 * MIN));
        // Now A is the stranger.
        let Before::Go(warned) = ledger.before_call(&config, A, "srv", "tap", &json!({ "sessionId": "sim-1" }), 8 * MIN) else { panic!() };
        assert!(warned[0].contains("another thread") && !warned[0].contains(B), "{warned:?}");
        // The same id under another account is another simulator: no warning.
        assert_eq!(ledger.before_call(&config, A, "other-srv", "tap", &json!({ "sessionId": "sim-1" }), 8 * MIN), Before::Go(Vec::new()));
        assert_eq!(ledger.owned_by(B).len(), 1);
        assert!(ledger.owned_by(A).is_empty());
    }

    #[test]
    fn a_handoff_tag_is_read_in_every_shape_and_only_names_a_thread() {
        for tags in [json!({ "pill-handoff": B }), json!([format!("pill-handoff={B}")]), json!([format!("PILL-HANDOFF: {B}")]), json!([{ "key": "pill-handoff", "value": B }])] {
            assert_eq!(handoff_target(&json!({ "tags": tags })).as_deref(), Some(B), "{tags}");
        }
        for tags in [json!({ "pill-handoff": "someone" }), json!(["owner=thr_x"]), json!("pill-handoff=thr_01ARZ3NDEKTSV4RRFFQ69G5FBV"), json!({ "pill-handoff": "thr_01ARZ3NDEKTSV4RRFFQ69G5F!V" })] {
            assert_eq!(handoff_target(&json!({ "tags": tags })), None, "{tags}");
        }
        // A handoff to oneself, or by a stranger, names nobody.
        let mut ledger = Ledger::default();
        start(&mut ledger, A, "sim-1", 0);
        ledger.after_call(A, "srv", TAG, &json!({ "sessionId": "sim-1", "tags": { "pill-handoff": A } }), Some(&json!({})), MIN);
        ledger.after_call(B, "srv", TAG, &json!({ "sessionId": "sim-1", "tags": { "pill-handoff": B } }), Some(&json!({})), MIN);
        assert_eq!(ledger.get("srv", "sim-1").unwrap().handoff_to, None);
    }

    #[test]
    fn uploads_are_checked_for_size_and_shape_before_they_are_billed() {
        let config = GuardConfig { upload_warn_bytes: 100 * 1024 * 1024, upload_most_bytes: 500 * 1024 * 1024 };
        let mut ledger = Ledger::default();
        let refuse = |args: Value| matches!(Ledger::default().before_call(&config, A, "srv", "create_app_upload", &args, 0), Before::Refuse(_));
        assert!(refuse(json!({ "filename": "MyApp.xcarchive.zip", "sizeBytes": 10 })), "an archive");
        assert!(refuse(json!({ "path": "/Users/me/Library/Developer/Xcode/DerivedData/MyApp/Build/x.zip" })), "DerivedData");
        assert!(refuse(json!({ "fileName": "MyApp.app.zip", "fileSize": 600 * 1024 * 1024 })), "past the limit");
        assert!(refuse(json!({ "name": "MyApp.app.zip", "size": "734003200" })), "a size as text");
        match ledger.before_call(&config, A, "srv", "upload_app", &json!({ "filename": "MyApp.app.zip", "sizeBytes": 600 * 1024 * 1024 }), 0) {
            Before::Refuse(why) => assert!(why.contains("600 MiB") && why.contains("500 MiB") && why.contains("zipped"), "{why}"),
            other => panic!("{other:?}"),
        }
        let Before::Go(warned) = ledger.before_call(&config, A, "srv", "create_app_upload", &json!({ "filename": "MyApp.app", "sizeBytes": 200 * 1024 * 1024 }), 0) else { panic!() };
        assert_eq!(warned.len(), 2, "{warned:?}");
        let Before::Go(ipa) = ledger.before_call(&config, A, "srv", "create_app_upload", &json!({ "filename": "MyApp.ipa", "sizeBytes": 5 }), 0) else { panic!() };
        assert!(ipa[0].contains("simulator .app"), "{ipa:?}");
        assert_eq!(ledger.before_call(&config, A, "srv", "create_app_upload", &json!({ "filename": "MyApp.app.zip", "sizeBytes": 5 }), 0), Before::Go(Vec::new()));
        assert_eq!(ledger.before_call(&config, A, "srv", "create_app_upload", &json!({}), 0), Before::Go(Vec::new()), "nothing declared, nothing to hold");
        // A built product under DerivedData's Build/Products is what Xcode
        // makes, and fine; DerivedData itself, a project's whole folder, its
        // intermediates and indexes are not (Review 1 P2-2).
        let products = "/Users/me/Library/Developer/Xcode/DerivedData/MyApp-abc/Build/Products/Debug-iphonesimulator/MyApp.app.zip";
        assert_eq!(ledger.before_call(&config, A, "srv", "create_app_upload", &json!({ "path": products, "sizeBytes": 5 }), 0), Before::Go(Vec::new()), "the advice's own path");
        for refused in [
            "/Users/me/Library/Developer/Xcode/DerivedData",
            "/Users/me/Library/Developer/Xcode/DerivedData/",
            "/Users/me/Library/Developer/Xcode/DerivedData/MyApp-abc",
            "/Users/me/Library/Developer/Xcode/DerivedData/MyApp-abc/Build/Intermediates.noindex/MyApp.build.zip",
            "/Users/me/Library/Developer/Xcode/DerivedData/MyApp-abc/Index.noindex/x.zip",
            "/Users/me/Library/Developer/Xcode/DerivedData/MyApp-abc/SourcePackages/checkouts.zip",
            "C:\\Users\\me\\DerivedData\\MyApp\\Logs\\Build.zip",
            "/tmp/ModuleCache.noindex.zip/ModuleCache.noindex/x",
        ] {
            assert!(refuse(json!({ "path": refused })), "{refused}");
        }
        assert_eq!(derived_data_problem("/home/me/logs/myapp.app.zip"), None, "a folder named logs elsewhere is fine");
        // Sizes in any shape a caller may give (Review 1 M2).
        for (size, bytes) in [(json!(2_000_000_000u64), Some(2_000_000_000)), (json!(2.0e9), Some(2_000_000_000)), (json!("1.2e9"), Some(1_200_000_000)), (json!("1.5 GB"), Some(1_500_000_000)), (json!("700MiB"), Some(700 * 1024 * 1024)), (json!(" 12 "), Some(12)), (json!(-1.0), None), (json!("big"), None), (json!("3 parsecs"), None), (json!(true), None)] {
            assert_eq!(bytes_of(&size), bytes, "{size}");
        }
        assert!(refuse(json!({ "filename": "MyApp.app.zip", "fileSize": 2.0e9 })), "a float past the limit");
        assert!(refuse(json!({ "filename": "MyApp.app.zip", "size": "1.5 GB" })), "a size with its unit past the limit");
        // Only uploads are size-checked.
        assert_eq!(ledger.before_call(&config, A, "srv", "open_url", &json!({ "url": "x.xcarchive" }), 0), Before::Go(Vec::new()));
    }

    #[test]
    fn the_ledger_forgets_what_run_cloud_has_closed_and_stays_bounded() {
        let mut ledger = Ledger::default();
        start(&mut ledger, A, "old", 0);
        assert!(ledger.due(FORGET_AFTER_MS).is_empty() && ledger.is_empty(), "closed upstream long since");
        for n in 0..(LEDGER_MOST + 5) {
            start(&mut ledger, A, &format!("sim-{n}"), n as i64);
        }
        assert_eq!(ledger.len(), LEDGER_MOST);
        assert!(ledger.get("srv", "sim-0").is_none() && ledger.get("srv", &format!("sim-{}", LEDGER_MOST + 4)).is_some(), "the oldest let go");
    }

    #[test]
    fn notes_ride_on_the_result_and_a_refusal_is_a_tool_error() {
        let mut result = json!({ "content": [{ "type": "text", "text": "ok" }] });
        annotate(&mut result, &["one".into(), "two".into()]);
        assert_eq!(result["content"][1]["text"], "Pill: one\ntwo");
        let mut bare = json!({});
        annotate(&mut bare, &["x".into()]);
        assert_eq!(bare["content"][0]["text"], "Pill: x");
        let mut untouched = json!({ "content": [] });
        annotate(&mut untouched, &[]);
        assert_eq!(untouched, json!({ "content": [] }));
        let refused = refused_answer(Some(&json!(7)), "no");
        assert_eq!((refused["id"].clone(), refused["result"]["isError"].clone(), refused["result"]["content"][0]["text"].clone()), (json!(7), json!(true), json!("no")));
        let notice = reminder_notice(&Reminder { thread: A.into(), profile: "srv".into(), simulator_id: "s".into(), text: "t".into() });
        assert_eq!((notice["method"].as_str(), notice["params"]["data"].as_str()), (Some("notifications/message"), Some("t")));
    }

    #[test]
    fn upload_limits_come_from_the_environment_within_reason() {
        assert_eq!(GuardConfig::default(), GuardConfig { upload_warn_bytes: UPLOAD_WARN_BYTES, upload_most_bytes: UPLOAD_MOST_BYTES });
        // from_env with nothing set is the default (the variables are the
        // hub's own; tests never set them).
        if std::env::var_os("PILL_RUN_CLOUD_UPLOAD_MOST_MIB").is_none() && std::env::var_os("PILL_RUN_CLOUD_UPLOAD_WARN_MIB").is_none() {
            assert_eq!(GuardConfig::from_env(), GuardConfig::default());
        }
    }
}
