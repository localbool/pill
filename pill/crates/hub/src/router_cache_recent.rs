//! pill-router's cache readout, joined to the usage events read from
//! harnesses' own transcripts.
//!
//! A request the gateway relays carries what pill-router said of its route
//! and cache in the answer's `x-pill-router-*` headers, kept on its record
//! (`pill_gateway::hub::RequestRecord::router`). A harness that reaches
//! pill-router itself (its own CLI, on an account leased from pill-router)
//! leaves only its transcript, whose events name the provider's id of each
//! answer and nothing of the route. For those, while pill-router is
//! connected and on, the hub asks every [`EVERY`] about the ids of such
//! events of the last [`LOOKBACK_MS`] that say nothing of it yet
//! ([`Requests::unattributed_message_ids`]), [`IDS_PER_ASK`] at a time and
//! [`IDS_MOST`] in a round, with pill-router's key as a bearer where the hub
//! holds one, and puts the rows each ask answers on their events at once
//! ([`Requests::attach_router_diagnostics_batch`]): a later ask that fails
//! loses none of them.
//!
//! It asks pill-router's read-only MCP tool `diagnostics_cache_recent`
//! through `POST {root}/mcp` (stateless JSON-RPC `tools/call`, outside the
//! portal's login). A pill-router that refuses that or has no `/mcp`
//! (401, 403, 404, 405 or 501) is asked `GET {root}/api/diagnostics/cache-recent`
//! instead, each address [`URL_MOST`] bytes at most; refused there too, or
//! the tool not known or refused, it is said once in the hub's log (both
//! refusals, and what to set on `/mcp`) and asked again only
//! after [`BACK_OFF`].
//!
//! Each row is read on its own ([`rows_of`]): one that is not an object, or
//! whose fields are of other types, is passed over and never loses the rest.
//! Each value goes through the same checks as the headers do (hashes of
//! their fixed shape and names of the closed sets, never text of a
//! request). An id asked about [`TRIES_MOST`] times and never answered (a
//! request that did not go through pill-router, or one it has forgotten)
//! is not asked about again.
//!
//! The same client as the look at pill-router (`pill_router::get`): never a
//! redirect followed, 5 s to connect and 10 s in all, 2 MiB at most read.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use pill_proto::{Millis, PillRouter, Workspace, WORKSPACE_KEY};
use serde_json::Value;

use crate::clock::Clock;
use crate::keys::Keys;
use crate::pill_router::{client, get, post_json, Answer};
use crate::record::Record;
use crate::usage::ingest::{RouterDiagnostics, RouterFields};
use crate::usage::Requests;

/// How often pill-router is asked.
pub const EVERY: Duration = Duration::from_secs(60);
/// How long to wait before asking again a pill-router that refused or has
/// no readout.
pub const BACK_OFF: Duration = Duration::from_secs(30 * 60);
/// How far back events are asked about: pill-router keeps its last 8192
/// answers, and a transcript is read within minutes.
pub const LOOKBACK_MS: i64 = 2 * 60 * 60 * 1000;
/// The most ids one ask names (pill-router takes 256).
pub const IDS_PER_ASK: usize = 64;
/// The most ids asked about in one round.
pub const IDS_MOST: usize = 256;
/// The most bytes of a `GET` address (its ids in its query).
pub const URL_MOST: usize = 4096;
/// The most times an id is asked about.
pub const TRIES_MOST: u8 = 3;
/// The events read to find [`IDS_MOST`] not yet asked about too often.
const SCAN_MOST: usize = 4 * IDS_MOST;

/// The rows of a `cache-recent` answer (`{"entries": [...]}`, or a bare
/// list), each read on its own: one of another JSON type, or with no
/// usable message id or nothing of the route or cache, is passed over.
pub fn rows_of(body: &[u8]) -> Vec<RouterDiagnostics> {
    let Ok(value) = serde_json::from_slice::<Value>(body) else { return Vec::new() };
    let entries = match value {
        Value::Array(entries) => entries,
        Value::Object(mut object) => match object.remove("entries") {
            Some(Value::Array(entries)) => entries,
            _ => return Vec::new(),
        },
        _ => return Vec::new(),
    };
    entries
        .into_iter()
        .filter_map(|entry| serde_json::from_value::<RouterFields>(entry).ok())
        .map(|fields| RouterDiagnostics::from_fields(&fields))
        .filter(|diagnostics| diagnostics.message_id.is_some() && diagnostics.says_anything())
        .collect()
}

/// An id as it goes in a query: every byte but the unreserved ones
/// percent-encoded.
fn encoded(id: &str) -> String {
    let mut out = String::with_capacity(id.len());
    for byte in id.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// The address asked for `ids`, under pill-router's address as the member
/// gave it (with its `/v1` or without).
pub fn ask_url(url: &str, ids: &[String]) -> String {
    let base = url.trim().trim_end_matches('/');
    let root = base.strip_suffix("/v1").unwrap_or(base);
    let joined = ids.iter().map(|id| encoded(id)).collect::<Vec<_>>().join(",");
    format!("{root}/api/diagnostics/cache-recent?message_ids={joined}&limit={}", ids.len().max(1))
}

/// How a round went.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Round {
    /// pill-router is not connected, or switched off.
    Off,
    /// Nothing to ask about.
    Idle,
    /// Asked: how many ids, and how many events took something new.
    Asked { ids: usize, attached: u64 },
    /// Refused or not there: why, in words that never carry the key.
    Unavailable(String),
    /// Could not be asked or read this time.
    Failed(String),
}

/// The poller: its round, its tries, and what it said last.
pub struct Poller {
    record: Record,
    keys: Arc<Keys>,
    requests: Arc<Requests>,
    clock: Arc<dyn Clock>,
    /// The times each id was asked about and not answered.
    tries: HashMap<String, u8>,
    /// What was said in the log last, so a state is said once.
    said: Option<String>,
}

impl Poller {
    pub fn new(record: Record, keys: Arc<Keys>, requests: Arc<Requests>, clock: Arc<dyn Clock>) -> Poller {
        Poller { record, keys, requests, clock, tries: HashMap::new(), said: None }
    }

    /// Starts it: a round every [`EVERY`], or after [`BACK_OFF`] where
    /// pill-router refused or had no readout.
    pub fn start(self) -> tokio::task::JoinHandle<()> {
        tokio::spawn(async move {
            let mut poller = self;
            loop {
                let wait = match poller.round().await {
                    Round::Unavailable(_) => BACK_OFF,
                    _ => EVERY,
                };
                tokio::time::sleep(wait).await;
            }
        })
    }

    /// pill-router as the record has it, while it is connected and on, and
    /// the key the hub holds for it (none where the record says it holds
    /// none: a key left in the store is never sent).
    async fn current(&self) -> Option<(PillRouter, Option<String>)> {
        let pr = self.record.read(|store| Ok(store.find::<Workspace>(WORKSPACE_KEY)?.and_then(|ws| ws.pill_router))).await.ok()??;
        if !pr.enabled {
            return None;
        }
        let key = if pr.has_key { self.keys.secret(crate::way_in::PILL_ROUTER_KEY_SECRET).map(|(value, _)| value) } else { None };
        Some((pr, key))
    }

    /// One round: the ids to ask about, asked, and what came back kept.
    pub async fn round(&mut self) -> Round {
        let Some((pr, key)) = self.current().await else {
            self.tries.clear();
            return Round::Off;
        };
        let key = key.as_deref().map(str::trim).filter(|key| !key.is_empty());
        let round = ask(&self.requests, &mut self.tries, &pr.url, key, self.clock.now()).await;
        self.say(&round);
        round
    }

    /// A refusal or failure said once in the hub's log, until it changes.
    fn say(&mut self, round: &Round) {
        let now = match round {
            Round::Unavailable(why) | Round::Failed(why) => Some(why.clone()),
            _ => None,
        };
        if now != self.said {
            if let Some(why) = &now {
                eprintln!("pill-hub: pill-router's cache readout: {why}");
            }
            self.said = now;
        }
    }
}

/// How pill-router is asked.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Way {
    Mcp,
    /// By `GET`, once `/mcp` refused or was not there (its status).
    Rest(u16),
}

/// Why an ask went unanswered.
enum Unanswered {
    /// Refused, or not there: asked again only after [`BACK_OFF`].
    Unavailable(String),
    /// Could not be asked or read this time.
    Failed(String),
    /// `/mcp` refused or is not there (its status): the `GET` may answer.
    NoMcp(u16),
}

/// What a refusal at the readout means, in words that never carry the key:
/// `/mcp` refused (or not there) with `mcp`, then the `GET` with `rest`;
/// `keyed`: whether the hub sent a key (none held: a 401 asks for one,
/// never says one was refused).
/// The fix is always on `/mcp`: with a portal password, pill-router's
/// `/api` takes a portal session only, never a key, and an open one is
/// refused on an address other than its own machine.
fn refused(mcp: u16, rest: u16, keyed: bool) -> String {
    let mcp = match mcp {
        401 if !keyed => "pill-router wants a key at /mcp (401) and the hub holds none: give the hub pill-router's key, one with no model allowlist, with `auth.mcp_accept_api_keys = true` there".to_owned(),
        401 => "pill-router refused the hub's key at /mcp (401): it takes it there with `auth.mcp_accept_api_keys = true` and a key with no model allowlist".to_owned(),
        403 => "pill-router refused /mcp to the hub (403): on an address other than its own machine it wants `auth.mcp = \"bearer_tokens\"` with `auth.mcp_accept_api_keys = true` and a key with no model allowlist for the hub (or `server.allow_insecure_remote = true`)".to_owned(),
        _ => format!("pill-router has no /mcp ({mcp}): one from before v0.1.22"),
    };
    let rest = match rest {
        401 if !keyed => "nor does its `GET /api/diagnostics/cache-recent` answer without one (401: it takes a portal session only)".to_owned(),
        401 => "nor does its `GET /api/diagnostics/cache-recent` take the key (401: it takes a portal session only)".to_owned(),
        403 => "nor is its `GET /api/diagnostics/cache-recent` open to the hub (403)".to_owned(),
        _ => format!("nor has it a `GET /api/diagnostics/cache-recent` ({rest})"),
    };
    format!("{mcp}; {rest}")
}

/// The JSON-RPC `tools/call` for `ids`.
pub fn mcp_call(ids: &[String]) -> Value {
    serde_json::json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": { "name": "diagnostics_cache_recent", "arguments": { "message_ids": ids, "limit": ids.len().max(1) } },
    })
}

/// The rows of a `tools/call` answer: its `structuredContent`, else the
/// JSON in its first text part. A JSON-RPC error saying the tool is not
/// known or not the hub's, or a tool error, is unavailable; any other is a
/// failure.
fn mcp_rows(answer: &Answer) -> Result<Vec<RouterDiagnostics>, Unanswered> {
    let Ok(value) = serde_json::from_slice::<Value>(&answer.body) else {
        return Err(Unanswered::Failed("pill-router's MCP answer could not be read".to_owned()));
    };
    if let Some(error) = value.get("error") {
        let code = error.get("code").and_then(Value::as_i64).unwrap_or(0);
        return Err(match code {
            -32601 | -32602 | -32003 => Unanswered::Unavailable(format!("pill-router's MCP refused `diagnostics_cache_recent` ({code}): one from before v0.1.22, or a token that may not read it")),
            _ => Unanswered::Failed(format!("pill-router's MCP answered an error ({code})")),
        });
    }
    let Some(result) = value.get("result") else {
        return Err(Unanswered::Failed("pill-router's MCP answer held no result".to_owned()));
    };
    if result.get("isError").and_then(Value::as_bool) == Some(true) {
        return Err(Unanswered::Unavailable("pill-router's `diagnostics_cache_recent` answered a tool error".to_owned()));
    }
    let rows = match result.get("structuredContent") {
        Some(content) => serde_json::to_vec(content).map(|body| rows_of(&body)).unwrap_or_default(),
        None => result.pointer("/content/0/text").and_then(Value::as_str).map(|text| rows_of(text.as_bytes())).unwrap_or_default(),
    };
    Ok(rows)
}

/// The rows pill-router answers for `ids`, the way given.
async fn ask_ids(client: &crate::decisions::Https, root: &str, key: Option<&str>, ids: &[String], way: Way) -> Result<Vec<RouterDiagnostics>, Unanswered> {
    match way {
        Way::Mcp => match post_json(client, &format!("{root}/mcp"), key, &mcp_call(ids)).await {
            Ok(answer) if answer.ok() => mcp_rows(&answer),
            Ok(answer) if matches!(answer.status, 401 | 403 | 404 | 405 | 501) => Err(Unanswered::NoMcp(answer.status)),
            Ok(answer) => Err(Unanswered::Failed(format!("pill-router answered {} at /mcp", answer.status))),
            Err(why) => Err(Unanswered::Failed(why)),
        },
        Way::Rest(mcp) => match get(client, &ask_url(root, ids), key).await {
            Ok(answer) if answer.ok() => Ok(rows_of(&answer.body)),
            Ok(answer) if matches!(answer.status, 401 | 403 | 404 | 405 | 501) => Err(Unanswered::Unavailable(refused(mcp, answer.status, key.is_some()))),
            Ok(answer) => Err(Unanswered::Failed(format!("pill-router answered {} at its cache readout", answer.status))),
            Err(why) => Err(Unanswered::Failed(why)),
        },
    }
}

/// `ids` in asks of [`IDS_PER_ASK`] at most, and for a `GET` of
/// [`URL_MOST`] bytes of address at most.
fn chunks(root: &str, ids: &[String], way: Way) -> Vec<Vec<String>> {
    let mut out: Vec<Vec<String>> = Vec::new();
    for id in ids {
        let fits = |chunk: &Vec<String>| {
            chunk.len() < IDS_PER_ASK && (way == Way::Mcp || ask_url(root, &[chunk.as_slice(), std::slice::from_ref(id)].concat()).len() <= URL_MOST)
        };
        match out.last_mut() {
            Some(chunk) if fits(chunk) => chunk.push(id.clone()),
            _ => out.push(vec![id.clone()]),
        }
    }
    out
}

/// One round's asking: the ids of the events of the last [`LOOKBACK_MS`]
/// before `now` that say nothing of their route, not asked about too
/// often (`tries`, kept from round to round), asked of pill-router at
/// `url`, and what each ask answers put on their events as it comes.
pub async fn ask(requests: &Arc<Requests>, tries: &mut HashMap<String, u8>, url: &str, key: Option<&str>, now: Millis) -> Round {
    let since: Millis = now - LOOKBACK_MS;
    let reading = requests.clone();
    let scanned = match tokio::task::spawn_blocking(move || reading.unattributed_message_ids(since, SCAN_MOST)).await {
        Ok(Ok(ids)) => ids,
        Ok(Err(err)) => return Round::Failed(format!("the usage events could not be read: {err}")),
        Err(_) => return Round::Failed("the usage events could not be read".to_owned()),
    };
    // Ids out of the window, or answered since, are forgotten; the
    // ones asked too often are passed over. pill-router splits a `GET`'s
    // ids at commas: an id with one in it is never asked about.
    let held: std::collections::HashSet<&str> = scanned.iter().map(String::as_str).collect();
    tries.retain(|id, _| held.contains(id.as_str()));
    let ids: Vec<String> = scanned.into_iter().filter(|id| !id.contains(',') && tries.get(id).is_none_or(|n| *n < TRIES_MOST)).take(IDS_MOST).collect();
    if ids.is_empty() {
        return Round::Idle;
    }
    let client = match client() {
        Ok(client) => client,
        Err(why) => return Round::Failed(why),
    };
    let base = url.trim().trim_end_matches('/');
    let root = base.strip_suffix("/v1").unwrap_or(base);
    let (mut way, mut asked, mut attached) = (Way::Mcp, 0usize, 0u64);
    let mut pending: std::collections::VecDeque<Vec<String>> = chunks(root, &ids, way).into();
    while let Some(chunk) = pending.pop_front() {
        let rows = match ask_ids(&client, root, key, &chunk, way).await {
            Ok(rows) => rows,
            // No `/mcp` to ask: the rest of the round by `GET`, this
            // ask's ids again first, in asks its address holds. Only `/mcp`
            // answers so; the `GET`, refused too, says both refusals.
            Err(Unanswered::NoMcp(status)) => {
                way = Way::Rest(status);
                let rest: Vec<String> = std::iter::once(chunk).chain(pending.drain(..)).flatten().collect();
                pending = chunks(root, &rest, way).into();
                continue;
            }
            Err(Unanswered::Unavailable(why)) => return Round::Unavailable(why),
            Err(Unanswered::Failed(why)) if asked == 0 => return Round::Failed(why),
            // Some asked and kept already: what they brought stays.
            Err(Unanswered::Failed(_)) => break,
        };
        asked += chunk.len();
        for id in &chunk {
            if !rows.iter().any(|row| row.message_id.as_deref() == Some(id.as_str())) {
                *tries.entry(id.clone()).or_default() += 1;
            }
        }
        if rows.is_empty() {
            continue;
        }
        let items: Vec<(String, RouterDiagnostics)> = rows.into_iter().map(|row| (String::new(), row)).collect();
        let keeping = requests.clone();
        match tokio::task::spawn_blocking(move || keeping.attach_router_diagnostics_batch(&items)).await {
            Ok(Ok(n)) => attached += n,
            Ok(Err(err)) => return Round::Failed(format!("what pill-router said could not be kept: {err}")),
            Err(_) => return Round::Failed("what pill-router said could not be kept".to_owned()),
        }
    }
    Round::Asked { ids: asked, attached }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn each_row_is_read_on_its_own() {
        let body = json!({
            "buffered": 4,
            "entries": [
                { "message_id": "msg_ok", "at_ms": 1, "cache_cohort": "c1_0123456789abcdef", "route_switch_reason": "sticky_hit", "transport": "http_oauth",
                  "prefix_hash": "p1_0123456789abcdef", "breakpoint_hashes": "b1:t:1h:001122334455", "prev_prefix_match": "hit", "cache_write_1h_tokens": 200, "mode": "passthrough" },
                42,
                "not a row",
                { "message_id": 7, "route_switch_reason": "sticky_hit" },
                { "message_id": "msg_odd", "route_switch_reason": ["sticky_hit"], "transport": "acp", "cache_write_5m_tokens": "lots" },
                { "message_id": "msg_words", "route_switch_reason": "summarise my secret plan" },
                { "message_id": "msg:anthropic:msg_key", "prev_prefix_match": "shrunk" },
                null
            ]
        });
        let rows = rows_of(body.to_string().as_bytes());
        let ids: Vec<_> = rows.iter().map(|row| row.message_id.clone().unwrap()).collect();
        assert_eq!(ids, ["msg_ok", "msg_odd", "msg_key"], "a bad row never drops the batch");
        assert_eq!(rows[0].breakpoint_hashes.as_deref(), Some("b1:t:1h:001122334455"));
        assert_eq!((rows[1].route_switch_reason, rows[1].transport), (None, Some(crate::usage::ingest::RouterTransport::Acp)), "an odd field is read as absent");
        assert_eq!(rows_of(json!([{ "message_id": "msg_bare", "transport": "api" }]).to_string().as_bytes()).len(), 1, "a bare list");
        assert!(rows_of(b"not json").is_empty());
        assert!(rows_of(json!({ "entries": "none" }).to_string().as_bytes()).is_empty());
        assert!(rows_of(json!(7).to_string().as_bytes()).is_empty());
    }

    fn imported(key: &str, at: Millis) -> pill_proto::usage::ImportedUsage {
        pill_proto::usage::ImportedUsage {
            key: key.into(),
            at,
            harness: "claude-code".into(),
            provider: Some("anthropic".into()),
            model: Some("claude-opus-5-5".into()),
            tokens: pill_proto::usage::Tokens { input: 10, output: 5, ..Default::default() },
            ..Default::default()
        }
    }

    const NOW: Millis = 1_795_773_600_000;

    /// A usage store holding transcript events of `ids`, newest first.
    fn store(name: &str, ids: &[String]) -> (std::path::PathBuf, Arc<Requests>) {
        let dir = std::env::temp_dir().join(format!("pill-hub-cache-recent-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let requests = Arc::new(Requests::open(&dir.join("usage.db"), crate::usage::Keep::default()).unwrap());
        let mut events: Vec<_> = ids.iter().enumerate().map(|(n, id)| imported(&format!("msg:anthropic:{id}"), NOW - 60_000 - n as i64 * 1_000)).collect();
        events.push(imported("msg:anthropic:msg_old", NOW - LOOKBACK_MS - 1));
        requests.import("nod_a", &pill_proto::wire::UsageFrame { epoch: "e1".into(), upto: 1, events, progress: vec![] }, NOW).unwrap();
        (dir, requests)
    }

    /// What a stand-in pill-router was asked: its method, path,
    /// `authorization` and body.
    #[derive(Clone, Debug)]
    struct Asked {
        method: String,
        path: String,
        authorization: Option<String>,
        body: String,
    }

    type Answers = dyn Fn(&Asked, usize) -> (u16, String) + Send + Sync;

    /// A stand-in pill-router: each request read whole (its body by its
    /// `content-length`) and answered as `answer` says, given what was
    /// asked and how many were asked before it.
    async fn router(answer: Arc<Answers>) -> (String, Arc<std::sync::Mutex<Vec<Asked>>>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        let noted = seen.clone();
        tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else { return };
                let (noted, answer) = (noted.clone(), answer.clone());
                tokio::spawn(async move {
                    let mut read = Vec::new();
                    let mut chunk = [0u8; 8192];
                    let head_end = loop {
                        if let Some(at) = read.windows(4).position(|w| w == b"\r\n\r\n") {
                            break at + 4;
                        }
                        let Ok(n) = stream.read(&mut chunk).await else { return };
                        if n == 0 {
                            return;
                        }
                        read.extend_from_slice(&chunk[..n]);
                    };
                    let head = String::from_utf8_lossy(&read[..head_end]).into_owned();
                    let header = |name: &str| head.lines().find_map(|l| l.split_once(':').filter(|(n, _)| n.eq_ignore_ascii_case(name)).map(|(_, v)| v.trim().to_owned()));
                    let length: usize = header("content-length").and_then(|v| v.parse().ok()).unwrap_or(0);
                    while read.len() < head_end + length {
                        let Ok(n) = stream.read(&mut chunk).await else { return };
                        if n == 0 {
                            break;
                        }
                        read.extend_from_slice(&chunk[..n]);
                    }
                    let mut words = head.split_whitespace();
                    let asked = Asked {
                        method: words.next().unwrap_or_default().to_owned(),
                        path: words.next().unwrap_or_default().to_owned(),
                        authorization: header("authorization"),
                        body: String::from_utf8_lossy(&read[head_end..]).into_owned(),
                    };
                    let before = {
                        let mut seen = noted.lock().unwrap();
                        seen.push(asked.clone());
                        seen.len() - 1
                    };
                    let (status, body) = answer(&asked, before);
                    let head = format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len());
                    let _ = stream.write_all(head.as_bytes()).await;
                    let _ = stream.write_all(body.as_bytes()).await;
                    let _ = stream.shutdown().await;
                });
            }
        });
        (url, seen)
    }

    /// The ids a `tools/call` asked about.
    fn asked_ids(asked: &Asked) -> Vec<String> {
        let body: Value = serde_json::from_str(&asked.body).unwrap_or_default();
        body.pointer("/params/arguments/message_ids").and_then(Value::as_array).map(|ids| ids.iter().filter_map(|id| id.as_str().map(str::to_owned)).collect()).unwrap_or_default()
    }

    /// A row pill-router keeps of `id`.
    fn row(id: &str) -> Value {
        json!({ "message_id": id, "route_switch_reason": "cold_rotation", "cache_cohort": "c1_00112233aabbccdd", "transport": "http_oauth" })
    }

    /// A `tools/call` answer holding `entries`.
    fn tool_answer(entries: Vec<Value>) -> String {
        json!({ "jsonrpc": "2.0", "id": 1, "result": { "content": [{ "type": "text", "text": "…" }], "structuredContent": { "entries": entries }, "isError": false } }).to_string()
    }

    /// A round asks pill-router's MCP tool about the transcript events that
    /// say nothing of their route, puts what comes back on them, and asks
    /// again only about the ones not answered, [`TRIES_MOST`] times at most.
    #[tokio::test]
    async fn a_round_asks_the_mcp_tool_about_unattributed_transcript_events_and_keeps_the_answers() {
        let (dir, requests) = store("mcp", &["msg_new".to_owned(), "msg_gone".to_owned()]);
        let (url, seen) = router(Arc::new(|asked: &Asked, _: usize| {
            assert_eq!((asked.method.as_str(), asked.path.as_str()), ("POST", "/mcp"));
            let entries = asked_ids(asked).iter().filter(|id| *id == "msg_new").map(|id| row(id)).chain([json!("a broken row"), row("msg_stranger")]).collect();
            (200, tool_answer(entries))
        }))
        .await;
        let mut tries = HashMap::new();
        assert_eq!(ask(&requests, &mut tries, &format!("{url}/v1"), Some("k-1"), NOW).await, Round::Asked { ids: 2, attached: 1 });
        let first = seen.lock().unwrap()[0].clone();
        assert_eq!(first.authorization.as_deref(), Some("Bearer k-1"));
        let call: Value = serde_json::from_str(&first.body).unwrap();
        assert_eq!((call["method"].as_str(), call["params"]["name"].as_str()), (Some("tools/call"), Some("diagnostics_cache_recent")));
        assert_eq!(asked_ids(&first), ["msg_new", "msg_gone"], "newest first, the old one out of the window");
        assert_eq!(requests.unattributed_message_ids(NOW - LOOKBACK_MS, 10).unwrap(), ["msg_gone"], "the answered one says its route now");
        for _ in 1..TRIES_MOST {
            assert_eq!(ask(&requests, &mut tries, &url, None, NOW).await, Round::Asked { ids: 1, attached: 0 });
        }
        assert_eq!(ask(&requests, &mut tries, &url, None, NOW).await, Round::Idle, "asked {TRIES_MOST} times: not again");
        assert_eq!(seen.lock().unwrap().len(), TRIES_MOST as usize);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// What an ask answered is kept as it comes: an ask after it that fails
    /// loses none of it, and its ids are not counted as asked.
    #[tokio::test]
    async fn an_ask_that_fails_keeps_what_the_asks_before_it_brought() {
        let ids: Vec<String> = (0..IDS_PER_ASK + 6).map(|n| format!("msg_{n:03}")).collect();
        let (dir, requests) = store("chunks", &ids);
        let (url, seen) = router(Arc::new(|asked: &Asked, before: usize| match before {
            0 => (200, tool_answer(asked_ids(asked).iter().map(|id| row(id)).collect())),
            _ => (500, "{}".to_owned()),
        }))
        .await;
        let mut tries = HashMap::new();
        assert_eq!(ask(&requests, &mut tries, &url, None, NOW).await, Round::Asked { ids: IDS_PER_ASK, attached: IDS_PER_ASK as u64 });
        assert_eq!(seen.lock().unwrap().len(), 2);
        assert_eq!(requests.unattributed_message_ids(NOW - LOOKBACK_MS, 100).unwrap().len(), 6, "the first ask's kept");
        assert!(tries.is_empty(), "the failed ask's ids are not counted as tried");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A pill-router with no `/mcp`, or one that refuses it, is asked its
    /// `GET` readout instead; refused there too, or the tool unknown, the
    /// round is unavailable (backed off) in words of the refusal.
    #[tokio::test]
    async fn a_router_without_mcp_is_asked_its_readout_and_refusals_back_off() {
        let (dir, requests) = store("rest", &["msg_new".to_owned()]);
        let (url, seen) = router(Arc::new(|asked: &Asked, _: usize| match asked.method.as_str() {
            "POST" => (404, "{}".to_owned()),
            _ => (200, json!({ "entries": [row("msg_new")] }).to_string()),
        }))
        .await;
        assert_eq!(ask(&requests, &mut HashMap::new(), &url, None, NOW).await, Round::Asked { ids: 1, attached: 1 });
        let paths: Vec<String> = seen.lock().unwrap().iter().map(|asked| asked.path.clone()).collect();
        assert_eq!(paths, ["/mcp".to_owned(), ask_url("", &["msg_new".to_owned()])]);
        let _ = std::fs::remove_dir_all(&dir);

        let (dir, requests) = store("refused", &["msg_new".to_owned()]);
        let (url, _) = router(Arc::new(|_: &Asked, _: usize| (401, "{}".to_owned()))).await;
        match ask(&requests, &mut HashMap::new(), &url, Some("k"), NOW).await {
            Round::Unavailable(why) => assert!(why.contains("refused the hub's key") && why.contains("(401)"), "{why}"),
            other => panic!("{other:?}"),
        }
        // The hub holds no key and `/mcp` wants one (`bearer_tokens`, 401):
        // the log asks for a key, never says one was refused.
        match ask(&requests, &mut HashMap::new(), &url, None, NOW).await {
            Round::Unavailable(why) => {
                for says in ["wants a key at /mcp (401)", "the hub holds none", "give the hub pill-router's key", "answer without one (401"] {
                    assert!(why.contains(says), "{says}: {why}");
                }
                assert!(!why.contains("refused the hub's key") && !why.contains("take the key"), "{why}");
            }
            other => panic!("{other:?}"),
        }
        let (url, _) = router(Arc::new(|asked: &Asked, _: usize| match asked.method.as_str() {
            "POST" => (404, "{}".to_owned()),
            _ => (403, "{}".to_owned()),
        }))
        .await;
        match ask(&requests, &mut HashMap::new(), &url, None, NOW).await {
            Round::Unavailable(why) => assert!(why.contains("no /mcp (404)") && why.contains("cache-recent` open to the hub (403)"), "{why}"),
            other => panic!("{other:?}"),
        }
        // pill-router on another address with `auth.mcp = none` (`/mcp`
        // 403) and a portal password (`/api` takes no key, 401): the log
        // says `/mcp`'s refusal, and the fix there, never a portal password.
        let (url, _) = router(Arc::new(|asked: &Asked, _: usize| match asked.method.as_str() {
            "POST" => (403, json!({ "error": { "type": "mcp_remote_refused" } }).to_string()),
            _ => (401, "{}".to_owned()),
        }))
        .await;
        match ask(&requests, &mut HashMap::new(), &url, Some("k"), NOW).await {
            Round::Unavailable(why) => {
                for says in ["refused /mcp to the hub (403)", "`auth.mcp = \"bearer_tokens\"`", "`auth.mcp_accept_api_keys = true`", "`server.allow_insecure_remote = true`", "(401: it takes a portal session only)"] {
                    assert!(why.contains(says), "{says}: {why}");
                }
                assert!(!why.contains("portal password"), "{why}");
            }
            other => panic!("{other:?}"),
        }
        for answer in [
            json!({ "jsonrpc": "2.0", "id": 1, "error": { "code": -32602, "message": "unknown tool `diagnostics_cache_recent`" } }).to_string(),
            json!({ "jsonrpc": "2.0", "id": 1, "result": { "content": [], "isError": true } }).to_string(),
        ] {
            let (url, _) = router(Arc::new(move |_: &Asked, _: usize| (200, answer.clone()))).await;
            assert!(matches!(ask(&requests, &mut HashMap::new(), &url, None, NOW).await, Round::Unavailable(_)));
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A `GET`'s ids go in addresses of [`URL_MOST`] bytes at most; a
    /// `tools/call` takes [`IDS_PER_ASK`] at a time.
    #[test]
    fn asks_hold_their_ids_within_bounds() {
        let ids: Vec<String> = (0..IDS_PER_ASK).map(|n| format!("msg_{n:03}_{}", "x".repeat(100))).collect();
        let root = "http://127.0.0.1:8317";
        let rest = chunks(root, &ids, Way::Rest(403));
        assert!(rest.len() > 1 && rest.iter().all(|chunk| ask_url(root, chunk).len() <= URL_MOST), "{}", rest.len());
        assert_eq!(rest.concat(), ids, "every id once, in order");
        let mcp = chunks(root, &[ids.clone(), ids.clone()].concat(), Way::Mcp);
        assert_eq!(mcp.iter().map(Vec::len).collect::<Vec<_>>(), [IDS_PER_ASK, IDS_PER_ASK]);
    }

    #[test]
    fn the_address_asked_is_under_the_routers_root_and_ids_are_encoded() {
        let ids = vec!["msg_01".to_owned(), "chatcmpl-a.b~c".to_owned(), "id&x=1#y".to_owned()];
        assert_eq!(ask_url("http://127.0.0.1:8317/v1/", &ids), "http://127.0.0.1:8317/api/diagnostics/cache-recent?message_ids=msg_01,chatcmpl-a.b~c,id%26x%3D1%23y&limit=3");
        assert_eq!(ask_url(" https://router.example ", &ids[..1]), "https://router.example/api/diagnostics/cache-recent?message_ids=msg_01&limit=1");
    }
}
