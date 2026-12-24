//! `pill-zoho-cliq`: Zoho Cliq's REST API (v2) for the built-in Zoho Cliq
//! integration (`dev.pill.zoho-cliq`), in every Zoho data center, signed
//! in by the hub (`oauth_pkce`), with no webhook anywhere.
//!
//! - **Signed in by the hub.** It reads a short-lived access token from
//!   `ZOHO_CLIQ_ACCESS_TOKEN` (the hub renews it and hands it to the
//!   machine) and the profile's data center from `ZOHO_CLIQ_DC` (`us`,
//!   `eu`, `in`, `au`, `ca`, `sa`, `jp`, `ae`, `uk`), and sends
//!   `Authorization: Zoho-oauthtoken <token>` to `https://cliq.<domain>`
//!   alone ([`DataCenter::api`]). It keeps nothing: no token, no cache.
//! - **Levels by subcommand.** Reading (`chats`, `channels`, `read`,
//!   `find`, `user`, `download`, `new`, `check`) asks only for the
//!   `*.READ` scopes; writing (`send`, `edit`, `upload`) is Standard's, held
//!   by the manifest's `tier_subcommands` and by the scopes the hub asked
//!   for at that level. Nothing here runs forever: there is no `watch`.
//! - **Polled, never pushed.** `new --since <ms>` lists what is new across
//!   the chats and channels that moved since then (`modified_after`), each
//!   chat's messages since then (`fromtime`), oldest first: one page per
//!   call for the node's `messages.new` trigger (`cursor_field: time`,
//!   `dedupe_key: id`), every 30 s.
//! - **Through the run's own proxy.** Every request goes through
//!   `HTTPS_PROXY` (`CONNECT`) when the node sets one, verified with
//!   rustls (the system's roots, else Mozilla's).
//!
//! Output is JSON on stdout; an error is one line on stderr and a non-zero
//! exit (`2` a usage error, `3` signed out, `4` rate limited, `1` else). No
//! token is ever printed.

use std::collections::{BTreeMap, BTreeSet};
use std::io::Write as _;
use std::sync::Arc;
use std::time::Duration;

use http_body_util::{BodyExt, Full, Limited};
use hyper::body::Bytes;
use hyper_util::rt::TokioIo;
use serde_json::{json, Value};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpStream;

/// The variable the access token is in.
const TOKEN_ENV: &str = "ZOHO_CLIQ_ACCESS_TOKEN";
/// The variable the data center is in.
const DC_ENV: &str = "ZOHO_CLIQ_DC";
/// The longest answer read.
const ANSWER_MOST: usize = 8 << 20;
/// The longest file uploaded.
const UPLOAD_MOST: u64 = 25 << 20;
/// How long one request may take.
const WAIT: Duration = Duration::from_secs(20);
/// What `new` reads at most in one call: chats, and messages per chat.
const POLL_CHATS_MOST: usize = 50;
const POLL_MESSAGES_MOST: usize = 100;
/// How far back `new` looks with no cursor yet (a trigger's first poll only
/// takes note of what is there).
const FIRST_LOOK_MS: i64 = 10 * 60 * 1000;

const USAGE: &str = "usage: pill-zoho-cliq <command> [options]
reading:
  chats [--limit N] [--modified-after MS]     the chats you are in, last moved first
  channels [--limit N] [--name NAME]          the channels you are in
  read <CHAT_ID> [--limit N] [--from MS] [--to MS]
                                              a chat's messages
  find <TEXT> [--chats N] [--limit N]         messages with TEXT in your recent chats
  user <USER_ID>                              one user's profile
  download <FILE_ID> --out <FILE>             an attachment, to a new file
  new [--since MS]                            what is new since MS, oldest first (a poll)
  check                                       whether the sign-in works
writing (Standard):
  send <CHAT_ID> <TEXT>                       post a message to a chat
  edit <CHAT_ID> <MESSAGE_ID> <TEXT>          change a message you sent
  upload <CHAT_ID> <FILE>                     share a file in a chat
every command prints JSON; --json is accepted and changes nothing";

// ------------------------------------------------------------ data centers

/// One of Zoho's data centers, by the code a profile keeps.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DataCenter {
    pub code: &'static str,
    /// The domain Zoho serves it on (`zoho.eu`, `zohocloud.ca`).
    pub domain: &'static str,
}

/// All nine, in the order the sign-in offers them.
pub const DATA_CENTERS: [DataCenter; 9] = [
    DataCenter { code: "us", domain: "zoho.com" },
    DataCenter { code: "eu", domain: "zoho.eu" },
    DataCenter { code: "in", domain: "zoho.in" },
    DataCenter { code: "au", domain: "zoho.com.au" },
    DataCenter { code: "ca", domain: "zohocloud.ca" },
    DataCenter { code: "sa", domain: "zoho.sa" },
    DataCenter { code: "jp", domain: "zoho.jp" },
    DataCenter { code: "ae", domain: "zoho.ae" },
    DataCenter { code: "uk", domain: "zoho.uk" },
];

impl DataCenter {
    /// By its code (or its domain's last part, `com`), in any case; none for
    /// one Zoho does not run Cliq in.
    pub fn of(code: &str) -> Option<DataCenter> {
        let code = code.trim().to_ascii_lowercase();
        let code = match code.as_str() {
            "com" | "" => "us",
            "com.au" => "au",
            "zohocloud.ca" => "ca",
            other => other,
        };
        DATA_CENTERS.into_iter().find(|dc| dc.code == code || dc.domain == code)
    }

    /// Cliq's REST API there.
    pub fn api(&self) -> String {
        format!("https://cliq.{}/api/v2", self.domain)
    }
}

// --------------------------------------------------------------- arguments

#[derive(Debug, PartialEq, Eq)]
pub enum Cmd {
    Chats { limit: usize, modified_after: Option<i64> },
    Channels { limit: usize, name: Option<String> },
    Read { chat: String, limit: usize, from: Option<i64>, to: Option<i64> },
    Find { text: String, chats: usize, limit: usize },
    User { id: String },
    Download { file: String, out: String },
    New { since: Option<i64> },
    Check,
    Send { chat: String, text: String },
    Edit { chat: String, message: String, text: String },
    Upload { chat: String, file: String },
}

/// What a usage error says.
#[derive(Debug, PartialEq, Eq)]
pub struct Usage(pub String);

fn id_ok(id: &str) -> bool {
    // Never only dots: `..` would climb a path segment (`/chats/../messages`).
    !id.is_empty() && id.len() <= 200 && !id.bytes().all(|b| b == b'.') && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b'@'))
}

/// The words after the program's name, read.
pub fn parse_args(args: &[String]) -> Result<Cmd, Usage> {
    let usage = |why: &str| Usage(format!("{why}\n{USAGE}"));
    let mut words: Vec<&str> = Vec::new();
    let mut flags: BTreeMap<&str, &str> = BTreeMap::new();
    let mut iter = args.iter().map(String::as_str);
    let mut rest_plain = false;
    while let Some(arg) = iter.next() {
        if rest_plain || !arg.starts_with("--") || arg == "--" {
            if arg == "--" && !rest_plain {
                rest_plain = true;
                continue;
            }
            words.push(arg);
            continue;
        }
        let (name, inline) = match arg.split_once('=') {
            Some((name, value)) => (name, Some(value)),
            None => (arg, None),
        };
        match name {
            "--json" => {}
            "--limit" | "--modified-after" | "--name" | "--from" | "--to" | "--chats" | "--out" | "--since" => {
                let value = match inline {
                    Some(value) => value,
                    None => iter.next().ok_or_else(|| usage(&format!("{name} needs a value")))?,
                };
                if flags.insert(name, value).is_some() {
                    return Err(usage(&format!("{name} is given twice")));
                }
            }
            other => return Err(usage(&format!("{other} is not an option"))),
        }
    }
    let number = |name: &str, most: usize, default: usize| -> Result<usize, Usage> {
        match flags.get(name) {
            None => Ok(default),
            Some(value) => value.parse::<usize>().ok().filter(|n| (1..=most).contains(n)).ok_or_else(|| usage(&format!("{name} is a number from 1 to {most}"))),
        }
    };
    let millis = |name: &str| -> Result<Option<i64>, Usage> {
        match flags.get(name) {
            None | Some(&"") => Ok(None),
            Some(value) => value.parse::<i64>().ok().filter(|ms| *ms >= 0).map(Some).ok_or_else(|| usage(&format!("{name} is a time in milliseconds since 1970"))),
        }
    };
    let allowed = |names: &[&str]| -> Result<(), Usage> {
        match flags.keys().find(|flag| !names.contains(flag)) {
            Some(flag) => Err(usage(&format!("{flag} is not an option of {}", words.first().copied().unwrap_or("this command")))),
            None => Ok(()),
        }
    };
    let id = |word: Option<&&str>, what: &str| -> Result<String, Usage> {
        let word = word.ok_or_else(|| usage(&format!("name the {what}")))?;
        if !id_ok(word) {
            return Err(usage(&format!("{word:?} is not a {what}")));
        }
        Ok((*word).to_owned())
    };
    let count = |n: usize| -> Result<(), Usage> {
        if words.len() > n {
            return Err(usage(&format!("{:?} is one word too many", words[n])));
        }
        Ok(())
    };
    let cmd = match words.first().copied() {
        Some("chats") => {
            allowed(&["--limit", "--modified-after"])?;
            count(1)?;
            Cmd::Chats { limit: number("--limit", 100, 50)?, modified_after: millis("--modified-after")? }
        }
        Some("channels") => {
            allowed(&["--limit", "--name"])?;
            count(1)?;
            Cmd::Channels { limit: number("--limit", 100, 50)?, name: flags.get("--name").map(|name| (*name).to_owned()) }
        }
        Some("read") => {
            allowed(&["--limit", "--from", "--to"])?;
            count(2)?;
            Cmd::Read { chat: id(words.get(1), "chat id")?, limit: number("--limit", 100, 50)?, from: millis("--from")?, to: millis("--to")? }
        }
        Some("find") => {
            allowed(&["--chats", "--limit"])?;
            count(2)?;
            let text = words.get(1).map(|text| text.trim()).filter(|text| !text.is_empty()).ok_or_else(|| usage("name the text to find"))?;
            Cmd::Find { text: text.to_owned(), chats: number("--chats", POLL_CHATS_MOST, 20)?, limit: number("--limit", 100, 50)? }
        }
        Some("user") => {
            allowed(&[])?;
            count(2)?;
            Cmd::User { id: id(words.get(1), "user id")? }
        }
        Some("download") => {
            allowed(&["--out"])?;
            count(2)?;
            let out = flags.get("--out").filter(|out| !out.is_empty()).ok_or_else(|| usage("name the file to write (--out)"))?;
            Cmd::Download { file: id(words.get(1), "file id")?, out: (*out).to_owned() }
        }
        Some("new") => {
            allowed(&["--since"])?;
            count(1)?;
            Cmd::New { since: millis("--since")? }
        }
        Some("check") => {
            allowed(&[])?;
            count(1)?;
            Cmd::Check
        }
        Some("send") => {
            allowed(&[])?;
            count(3)?;
            let text = words.get(2).filter(|text| !text.trim().is_empty()).ok_or_else(|| usage("give the message's text"))?;
            Cmd::Send { chat: id(words.get(1), "chat id")?, text: (*text).to_owned() }
        }
        Some("edit") => {
            allowed(&[])?;
            count(4)?;
            let text = words.get(3).filter(|text| !text.trim().is_empty()).ok_or_else(|| usage("give the new text"))?;
            Cmd::Edit { chat: id(words.get(1), "chat id")?, message: id(words.get(2), "message id")?, text: (*text).to_owned() }
        }
        Some("upload") => {
            allowed(&[])?;
            count(3)?;
            let file = words.get(2).filter(|file| !file.is_empty()).ok_or_else(|| usage("name the file to share"))?;
            Cmd::Upload { chat: id(words.get(1), "chat id")?, file: (*file).to_owned() }
        }
        Some(other) => return Err(usage(&format!("{other} is not a command"))),
        None => return Err(usage("name a command")),
    };
    Ok(cmd)
}

// ---------------------------------------------------------------- messages

/// A message as every command prints it: flat, its chat named.
pub fn flat_message(chat_id: &str, chat_name: Option<&str>, message: &Value) -> Option<Value> {
    let id = message.get("id").and_then(Value::as_str).or_else(|| message.get("msguid").and_then(Value::as_str))?;
    let time = match message.get("time") {
        Some(Value::Number(n)) => n.as_i64(),
        Some(Value::String(text)) => text.parse().ok(),
        _ => None,
    }?;
    let sender = message.get("sender").cloned().unwrap_or(Value::Null);
    let sender_id = sender.get("id").or_else(|| sender.get("senderID")).and_then(Value::as_str).map(str::to_owned);
    let sender_name = sender.get("name").or_else(|| sender.get("senderName")).and_then(Value::as_str).map(str::to_owned);
    let content = message.get("content").cloned().unwrap_or(Value::Null);
    let text = match &content {
        Value::String(text) => Some(text.clone()),
        Value::Object(map) => map.get("text").and_then(Value::as_str).map(str::to_owned),
        _ => None,
    };
    let file = content.get("file").cloned();
    Some(json!({
        "id": id,
        "time": time,
        "chat_id": chat_id,
        "chat_name": chat_name,
        "type": message.get("type").and_then(Value::as_str).unwrap_or("text"),
        "sender_id": sender_id,
        "sender_name": sender_name,
        "text": text,
        "file": file,
    }))
}

/// A chat (or a channel's chat) as its list gives it: its id, name, and
/// when it last moved.
pub fn chat_of(item: &Value) -> Option<(String, Option<String>, Option<i64>)> {
    let id = item.get("chat_id").and_then(Value::as_str)?.to_owned();
    let name = item.get("name").or_else(|| item.get("title")).and_then(Value::as_str).map(str::to_owned);
    // The latest of what it says: a chat whose `last_modified_time` Cliq
    // does not move on a new message still moves by `last_message_time`.
    let moved = ["last_modified_time", "last_message_time", "modified_time"]
        .iter()
        .filter_map(|key| match item.get(*key) {
            Some(Value::Number(n)) => n.as_i64(),
            Some(Value::String(text)) => text.parse().ok(),
            _ => None,
        })
        .max();
    Some((id, name, moved))
}

/// Whether a chat that last moved at `moved` (where it says) moved after
/// `since` (where one is asked).
pub fn moved_since(moved: Option<i64>, since: Option<i64>) -> bool {
    match (moved, since) {
        (Some(moved), Some(since)) => moved > since,
        _ => true,
    }
}

/// The items of a list answer: its `data`, `chats` or `channels` array.
pub fn items(answer: &Value, keys: &[&str]) -> Vec<Value> {
    keys.iter().find_map(|key| answer.get(*key).and_then(Value::as_array)).cloned().unwrap_or_default()
}

/// `new`'s page: every message after `since`, once, oldest first, at most
/// [`POLL_MESSAGES_MOST`] per chat.
pub fn new_since(since: i64, per_chat: Vec<(String, Option<String>, Vec<Value>)>) -> Vec<Value> {
    let mut seen = BTreeSet::new();
    let mut out: Vec<Value> = Vec::new();
    for (chat, name, messages) in per_chat {
        for message in messages.iter().take(POLL_MESSAGES_MOST) {
            let Some(flat) = flat_message(&chat, name.as_deref(), message) else { continue };
            let (Some(id), Some(time)) = (flat["id"].as_str().map(str::to_owned), flat["time"].as_i64()) else { continue };
            if time > since && seen.insert(id) {
                out.push(flat);
            }
        }
    }
    out.sort_by(|a, b| a["time"].as_i64().cmp(&b["time"].as_i64()).then_with(|| a["id"].as_str().cmp(&b["id"].as_str())));
    out
}

/// A multipart body of one file, under `files`.
pub fn multipart(boundary: &str, name: &str, bytes: &[u8]) -> Vec<u8> {
    let safe: String = name.chars().map(|c| if c == '"' || c == '\\' || c.is_control() { '_' } else { c }).collect();
    let mut body = format!("--{boundary}\r\ncontent-disposition: form-data; name=\"files\"; filename=\"{safe}\"\r\ncontent-type: application/octet-stream\r\n\r\n").into_bytes();
    body.extend_from_slice(bytes);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    body
}

/// Query text, percent-encoded.
fn encoded(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

// ------------------------------------------------------------------ HTTPS

/// What went wrong, and the exit it is.
#[derive(Debug)]
pub enum Fail {
    Usage(String),
    SignedOut(String),
    Limited(String),
    Other(String),
}

impl Fail {
    fn code(&self) -> i32 {
        match self {
            Fail::Usage(_) => 2,
            Fail::SignedOut(_) => 3,
            Fail::Limited(_) => 4,
            Fail::Other(_) => 1,
        }
    }

    fn text(&self) -> &str {
        match self {
            Fail::Usage(text) | Fail::SignedOut(text) | Fail::Limited(text) | Fail::Other(text) => text,
        }
    }
}

trait Io: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Io for T {}

struct Target {
    host: String,
    path: String,
}

fn target_of(url: &str) -> Result<Target, String> {
    let rest = url.strip_prefix("https://").ok_or("https:// alone")?;
    let (host, path) = rest.split_once('/').map_or((rest, "/".to_owned()), |(host, path)| (host, format!("/{path}")));
    if host.is_empty() || host.contains(['@', ':']) {
        return Err("a plain host alone".into());
    }
    Ok(Target { host: host.to_ascii_lowercase(), path })
}

fn proxy() -> Option<(String, u16)> {
    let value = ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"].iter().find_map(|key| std::env::var(key).ok().filter(|value| !value.is_empty()))?;
    let rest = value.strip_prefix("http://").unwrap_or(&value);
    let authority = rest.split('/').next().unwrap_or_default();
    let authority = authority.rsplit('@').next().unwrap_or(authority);
    let (host, port) = authority.rsplit_once(':').map_or((authority, Some(80)), |(host, port)| (host, port.parse().ok()));
    Some((host.trim_matches(['[', ']']).to_owned(), port?))
}

async fn connect(target: &Target) -> Result<Box<dyn Io>, String> {
    let via = proxy();
    let (dial, port) = via.clone().unwrap_or_else(|| (target.host.clone(), 443));
    let mut stream = tokio::time::timeout(WAIT, TcpStream::connect((dial.as_str(), port))).await.map_err(|_| format!("{dial}:{port} did not answer"))?.map_err(|err| format!("{dial}:{port}: {err}"))?;
    if via.is_some() {
        let authority = format!("{}:443", target.host);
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
        tokio::time::timeout(WAIT, reading).await.map_err(|_| "the proxy did not answer".to_owned())??;
        let first = String::from_utf8_lossy(&head).lines().next().unwrap_or_default().to_owned();
        if first.split_whitespace().nth(1) != Some("200") {
            return Err(format!("the proxy refused {authority}: {first}"));
        }
    }
    use tokio_rustls::rustls;
    let mut roots = rustls::RootCertStore::empty();
    if roots.add_parsable_certificates(rustls_native_certs::load_native_certs().certs).0 == 0 {
        roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    }
    let config = rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_protocol_versions(&[&rustls::version::TLS13, &rustls::version::TLS12])
        .map_err(|err| err.to_string())?
        .with_root_certificates(roots)
        .with_no_client_auth();
    let name = rustls::pki_types::ServerName::try_from(target.host.clone()).map_err(|err| format!("TLS to {}: {err}", target.host))?;
    let tls = tokio::time::timeout(WAIT, tokio_rustls::TlsConnector::from(Arc::new(config)).connect(name, stream))
        .await
        .map_err(|_| format!("TLS to {} did not finish", target.host))?
        .map_err(|err| format!("TLS to {}: {err}", target.host))?;
    Ok(Box::new(tls))
}

/// One request to Cliq, its answer's status and body.
async fn call(method: &str, url: &str, token: &str, body: Option<(&str, Vec<u8>)>) -> Result<(u16, Vec<u8>), Fail> {
    let target = target_of(url).map_err(Fail::Other)?;
    let io = connect(&target).await.map_err(Fail::Other)?;
    let (mut sender, connection) = hyper::client::conn::http1::handshake::<_, Full<Bytes>>(TokioIo::new(io)).await.map_err(|err| Fail::Other(err.to_string()))?;
    tokio::spawn(async move {
        let _ = connection.await;
    });
    let mut builder = hyper::Request::builder().method(method).uri(target.path.as_str()).header("host", target.host.as_str()).header("authorization", format!("Zoho-oauthtoken {token}")).header("accept", "application/json").header("user-agent", "pill-zoho-cliq");
    let bytes = match body {
        Some((kind, bytes)) => {
            builder = builder.header("content-type", kind).header("content-length", bytes.len());
            bytes
        }
        None => Vec::new(),
    };
    let request = builder.body(Full::new(Bytes::from(bytes))).map_err(|err| Fail::Other(err.to_string()))?;
    let response = tokio::time::timeout(WAIT, sender.send_request(request)).await.map_err(|_| Fail::Other(format!("{} did not answer within {} s", target.host, WAIT.as_secs())))?.map_err(|err| Fail::Other(err.to_string()))?;
    let status = response.status().as_u16();
    let body = tokio::time::timeout(WAIT, Limited::new(response.into_body(), ANSWER_MOST).collect())
        .await
        .map_err(|_| Fail::Other("the answer did not finish".into()))?
        .map_err(|_| Fail::Other("the answer is too long".into()))?
        .to_bytes()
        .to_vec();
    Ok((status, body))
}

/// A status read: signed out, rate limited, or Cliq's own error code.
fn checked(status: u16, body: &[u8]) -> Result<Value, Fail> {
    let value: Value = if body.is_empty() { Value::Null } else { serde_json::from_slice(body).unwrap_or(Value::Null) };
    let code: String = value.get("code").or_else(|| value.get("error")).and_then(Value::as_str).unwrap_or_default().chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').take(64).collect();
    match status {
        200..=299 => Ok(value),
        401 => Err(Fail::SignedOut(format!("Zoho Cliq refused the sign-in ({}): sign in again in Settings, Integrations", if code.is_empty() { "401" } else { &code }))),
        429 => Err(Fail::Limited("Zoho Cliq is rate limiting: wait, then retry. 429 Retry-After: 60".into())),
        403 => Err(Fail::Other(format!("Zoho Cliq refused this at the profile's level ({}): it may need Standard", if code.is_empty() { "403" } else { &code }))),
        other => Err(Fail::Other(format!("Zoho Cliq answered {other}{}", if code.is_empty() { String::new() } else { format!(" ({code})") }))),
    }
}

struct Cliq {
    api: String,
    token: String,
}

impl Cliq {
    async fn get(&self, path: &str) -> Result<Value, Fail> {
        let (status, body) = call("GET", &format!("{}{path}", self.api), &self.token, None).await?;
        checked(status, &body)
    }

    async fn send(&self, method: &str, path: &str, body: Value) -> Result<Value, Fail> {
        let (status, answer) = call(method, &format!("{}{path}", self.api), &self.token, Some(("application/json", body.to_string().into_bytes()))).await?;
        checked(status, &answer)
    }

    async fn messages(&self, chat: &str, limit: usize, from: Option<i64>, to: Option<i64>) -> Result<Vec<Value>, Fail> {
        let mut query = format!("limit={limit}");
        if let Some(from) = from {
            query.push_str(&format!("&fromtime={from}"));
        }
        if let Some(to) = to {
            query.push_str(&format!("&totime={to}"));
        }
        Ok(items(&self.get(&format!("/chats/{}/messages?{query}", encoded(chat))).await?, &["data", "messages"]))
    }

    /// The chats and channels that moved since `after`, each once, last
    /// moved first.
    async fn moved(&self, after: Option<i64>, most: usize) -> Result<Vec<(String, Option<String>)>, Fail> {
        let since = after.map(|ms| format!("&modified_after={ms}")).unwrap_or_default();
        let chats = items(&self.get(&format!("/chats?limit={most}{since}")).await?, &["chats", "data"]);
        let channels = match self.get(&format!("/channels?limit={most}{since}")).await {
            Ok(answer) => items(&answer, &["channels", "data"]),
            // A profile kept before the channels scope was asked: its chats alone.
            Err(Fail::Other(_)) => Vec::new(),
            Err(fail) => return Err(fail),
        };
        let mut seen = BTreeSet::new();
        // Held here too, whatever the server did with `modified_after`: a
        // chat that says when it moved, and moved no later, is passed over.
        let mut all: Vec<(String, Option<String>, Option<i64>)> = chats
            .iter()
            .chain(channels.iter())
            .filter_map(chat_of)
            .filter(|(_, _, moved)| moved_since(*moved, after))
            .filter(|(id, _, _)| seen.insert(id.clone()))
            .collect();
        all.sort_by_key(|chat| std::cmp::Reverse(chat.2));
        Ok(all.into_iter().take(most).map(|(id, name, _)| (id, name)).collect())
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

async fn run(cmd: Cmd, cliq: &Cliq) -> Result<Value, Fail> {
    match cmd {
        Cmd::Chats { limit, modified_after } => {
            let since = modified_after.map(|ms| format!("&modified_after={ms}")).unwrap_or_default();
            Ok(json!(items(&cliq.get(&format!("/chats?limit={limit}{since}")).await?, &["chats", "data"])))
        }
        Cmd::Channels { limit, name } => {
            let name = name.map(|name| format!("&name={}", encoded(&name))).unwrap_or_default();
            Ok(json!(items(&cliq.get(&format!("/channels?limit={limit}{name}")).await?, &["channels", "data"])))
        }
        Cmd::Read { chat, limit, from, to } => {
            let messages = cliq.messages(&chat, limit, from, to).await?;
            Ok(json!(messages.iter().filter_map(|message| flat_message(&chat, None, message)).collect::<Vec<_>>()))
        }
        Cmd::Find { text, chats, limit } => {
            let needle = text.to_lowercase();
            let mut found = Vec::new();
            for (chat, name) in cliq.moved(None, chats).await? {
                for message in cliq.messages(&chat, 100, None, None).await? {
                    if let Some(flat) = flat_message(&chat, name.as_deref(), &message) {
                        if flat["text"].as_str().is_some_and(|said| said.to_lowercase().contains(&needle)) {
                            found.push(flat);
                        }
                    }
                }
                if found.len() >= limit {
                    break;
                }
            }
            found.sort_by(|a, b| b["time"].as_i64().cmp(&a["time"].as_i64()));
            found.truncate(limit);
            Ok(json!(found))
        }
        Cmd::User { id } => cliq.get(&format!("/users/{}", encoded(&id))).await,
        Cmd::Download { file, out } => {
            let (status, body) = call("GET", &format!("{}/files/{}", cliq.api, encoded(&file)), &cliq.token, None).await?;
            if !(200..300).contains(&status) {
                checked(status, &body)?;
            }
            let mut opened = std::fs::OpenOptions::new().write(true).create_new(true).open(&out).map_err(|err| Fail::Other(format!("{out}: {err}")))?;
            opened.write_all(&body).map_err(|err| Fail::Other(format!("{out}: {err}")))?;
            Ok(json!({ "file": file, "path": out, "bytes": body.len() }))
        }
        Cmd::New { since } => {
            let since = since.unwrap_or_else(|| now_ms().saturating_sub(FIRST_LOOK_MS));
            let mut per_chat = Vec::new();
            for (chat, name) in cliq.moved(Some(since), POLL_CHATS_MOST).await? {
                let messages = cliq.messages(&chat, POLL_MESSAGES_MOST, Some(since.saturating_add(1)), None).await?;
                per_chat.push((chat, name, messages));
            }
            Ok(json!(new_since(since, per_chat)))
        }
        Cmd::Check => {
            cliq.get("/chats?limit=1").await?;
            Ok(json!({ "ok": true, "api": cliq.api }))
        }
        Cmd::Send { chat, text } => cliq.send("POST", &format!("/chats/{}/message", encoded(&chat)), json!({ "text": text })).await.map(|answer| if answer.is_null() { json!({ "sent": true, "chat_id": chat }) } else { answer }),
        Cmd::Edit { chat, message, text } => cliq.send("PUT", &format!("/chats/{}/messages/{}", encoded(&chat), encoded(&message)), json!({ "text": text })).await.map(|answer| if answer.is_null() { json!({ "edited": true, "id": message }) } else { answer }),
        Cmd::Upload { chat, file } => {
            let meta = std::fs::metadata(&file).map_err(|err| Fail::Other(format!("{file}: {err}")))?;
            if !meta.is_file() || meta.len() > UPLOAD_MOST {
                return Err(Fail::Other(format!("{file} is not a file of at most {} MB", UPLOAD_MOST >> 20)));
            }
            let bytes = std::fs::read(&file).map_err(|err| Fail::Other(format!("{file}: {err}")))?;
            let name = std::path::Path::new(&file).file_name().and_then(|name| name.to_str()).unwrap_or("file");
            let boundary = format!("pill{:x}", now_ms());
            let body = multipart(&boundary, name, &bytes);
            let (status, answer) = call("POST", &format!("{}/chats/{}/files", cliq.api, encoded(&chat)), &cliq.token, Some((&format!("multipart/form-data; boundary={boundary}"), body))).await?;
            checked(status, &answer).map(|answer| if answer.is_null() { json!({ "uploaded": true, "chat_id": chat }) } else { answer })
        }
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|arg| arg == "--help" || arg == "-h") || args.first().is_some_and(|arg| arg == "help") {
        println!("{USAGE}");
        return;
    }
    let code = match go(&args) {
        Ok(value) => {
            let mut out = std::io::stdout().lock();
            let _ = writeln!(out, "{}", serde_json::to_string_pretty(&value).unwrap_or_default());
            0
        }
        Err(fail) => {
            eprintln!("pill-zoho-cliq: {}", fail.text());
            fail.code()
        }
    };
    std::process::exit(code);
}

fn go(args: &[String]) -> Result<Value, Fail> {
    let cmd = parse_args(args).map_err(|Usage(why)| Fail::Usage(why))?;
    let token = std::env::var(TOKEN_ENV).ok().filter(|token| !token.trim().is_empty()).ok_or_else(|| Fail::SignedOut(format!("{TOKEN_ENV} is not set: sign in to Zoho Cliq in Settings, Integrations")))?;
    if token.contains(['\r', '\n', ' ']) {
        return Err(Fail::SignedOut(format!("{TOKEN_ENV} is not a token")));
    }
    let dc_code = std::env::var(DC_ENV).unwrap_or_default();
    let dc = DataCenter::of(&dc_code).ok_or_else(|| Fail::Usage(format!("{DC_ENV} {dc_code:?} is not a Zoho data center ({})", DATA_CENTERS.iter().map(|dc| dc.code).collect::<Vec<_>>().join(", "))))?;
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().map_err(|err| Fail::Other(err.to_string()))?;
    let cliq = Cliq { api: dc.api(), token };
    runtime.block_on(run(cmd, &cliq))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn a(words: &[&str]) -> Vec<String> {
        words.iter().map(|word| (*word).to_owned()).collect()
    }

    #[test]
    fn every_data_center_has_its_own_cliq_address() {
        let apis: Vec<String> = DATA_CENTERS.iter().map(DataCenter::api).collect();
        assert_eq!(
            apis,
            [
                "https://cliq.zoho.com/api/v2",
                "https://cliq.zoho.eu/api/v2",
                "https://cliq.zoho.in/api/v2",
                "https://cliq.zoho.com.au/api/v2",
                "https://cliq.zohocloud.ca/api/v2",
                "https://cliq.zoho.sa/api/v2",
                "https://cliq.zoho.jp/api/v2",
                "https://cliq.zoho.ae/api/v2",
                "https://cliq.zoho.uk/api/v2",
            ]
        );
        assert_eq!(DataCenter::of("EU").unwrap().domain, "zoho.eu");
        assert_eq!(DataCenter::of("com").unwrap().code, "us");
        assert_eq!(DataCenter::of("com.au").unwrap().code, "au");
        assert_eq!(DataCenter::of("").unwrap().code, "us", "left out: the US one, as Zoho's own default");
        assert!(DataCenter::of("cn").is_none() && DataCenter::of("evil.example").is_none());
    }

    #[test]
    fn its_words_are_read_strictly() {
        assert_eq!(parse_args(&a(&["chats", "--json"])), Ok(Cmd::Chats { limit: 50, modified_after: None }));
        assert_eq!(parse_args(&a(&["read", "CT_1_2", "--limit=10", "--from", "5"])), Ok(Cmd::Read { chat: "CT_1_2".into(), limit: 10, from: Some(5), to: None }));
        assert_eq!(parse_args(&a(&["new", "--since", "1700000000000", "--json"])), Ok(Cmd::New { since: Some(1_700_000_000_000) }));
        assert_eq!(parse_args(&a(&["new", "--json"])), Ok(Cmd::New { since: None }), "a first poll names no cursor");
        assert_eq!(parse_args(&a(&["send", "CT_1", "hello there"])), Ok(Cmd::Send { chat: "CT_1".into(), text: "hello there".into() }));
        assert_eq!(parse_args(&a(&["send", "CT_1", "--", "--not a flag"])), Ok(Cmd::Send { chat: "CT_1".into(), text: "--not a flag".into() }));
        assert_eq!(parse_args(&a(&["download", "F1", "--out", "a.bin"])), Ok(Cmd::Download { file: "F1".into(), out: "a.bin".into() }));
        assert!(!id_ok("..") && !id_ok(".") && !id_ok("...") && id_ok("CT_1.2") && id_ok("a..b"), "never only dots");
        assert!(moved_since(Some(20), Some(10)) && !moved_since(Some(10), Some(10)) && !moved_since(Some(5), Some(10)));
        assert!(moved_since(None, Some(10)) && moved_since(Some(5), None), "a chat that says nothing is read");
        for bad in [&["watch"][..], &[], &["chats", "--limit", "0"], &["read", ".."], &["user", "."], &["chats", "--limit", "101"], &["chats", "--token", "x"], &["read"], &["read", "../x"], &["read", "CT", "--since", "1"], &["new", "--since", "-5"], &["send", "CT_1"], &["download", "F1"], &["chats", "extra"], &["read", "CT", "--limit", "1", "--limit", "2"]] {
            assert!(parse_args(&a(bad)).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn a_message_is_flattened_whatever_shape_cliq_gave() {
        let text = json!({ "id": "1542711601585_349430767610289", "time": 1542798001273_i64, "type": "text", "sender": { "name": "Jane Doe", "id": "55743307" }, "content": { "text": "hi" } });
        let flat = flat_message("CT_1", Some("Team"), &text).unwrap();
        assert_eq!(flat, json!({ "id": "1542711601585_349430767610289", "time": 1542798001273_i64, "chat_id": "CT_1", "chat_name": "Team", "type": "text", "sender_id": "55743307", "sender_name": "Jane Doe", "text": "hi", "file": null }));
        let older = json!({ "id": "m2", "time": "1542798001274", "sender": { "senderName": "Sam Roe", "senderID": "7" }, "content": "Hello world" });
        let flat = flat_message("CT_1", None, &older).unwrap();
        assert_eq!((flat["time"].as_i64(), flat["text"].as_str(), flat["sender_name"].as_str()), (Some(1542798001274), Some("Hello world"), Some("Sam Roe")));
        assert!(flat_message("CT_1", None, &json!({ "time": 1 })).is_none(), "no id");
        assert!(flat_message("CT_1", None, &json!({ "id": "x" })).is_none(), "no time");
    }

    #[test]
    fn a_poll_page_holds_each_new_message_once_oldest_first() {
        let m = |id: &str, time: i64| json!({ "id": id, "time": time, "content": { "text": id } });
        let page = new_since(100, vec![("CT_a".into(), Some("A".into()), vec![m("a3", 300), m("a1", 100), m("a2", 200)]), ("CT_b".into(), None, vec![m("b1", 150), m("a2", 200)])]);
        let ids: Vec<&str> = page.iter().map(|item| item["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["b1", "a2", "a3"], "after the cursor alone, each once, oldest first");
        assert_eq!(page[0]["chat_id"], "CT_b");
        assert!(new_since(500, vec![("CT_a".into(), None, vec![m("a3", 300)])]).is_empty());
    }

    #[test]
    fn chats_and_channels_are_read_from_their_lists() {
        let chats = json!({ "chats": [{ "chat_id": "CT_1", "name": "Jane", "last_modified_time": "20" }, { "name": "no id" }] });
        let got: Vec<_> = items(&chats, &["chats", "data"]).iter().filter_map(chat_of).collect();
        assert_eq!(got, [("CT_1".to_owned(), Some("Jane".to_owned()), Some(20))]);
        let channels = json!({ "channels": [{ "chat_id": "CT_9", "name": "#support", "last_modified_time": 30 }] });
        assert_eq!(items(&channels, &["channels", "data"]).iter().filter_map(chat_of).next().unwrap().2, Some(30));
        let later = json!({ "chat_id": "CT_2", "last_modified_time": 10, "last_message_time": "40" });
        assert_eq!(chat_of(&later).unwrap().2, Some(40), "the latest it says, a new message's too");
        assert!(items(&json!({}), &["chats"]).is_empty());
    }

    #[test]
    fn statuses_say_signed_out_limited_or_the_code_alone() {
        assert!(matches!(checked(401, br#"{"code":"oauthtoken_invalid","message":"<html>"}"#), Err(Fail::SignedOut(why)) if why.contains("oauthtoken_invalid") && !why.contains("html")));
        assert!(matches!(checked(429, b""), Err(Fail::Limited(why)) if why.contains("429")));
        assert!(matches!(checked(403, br#"{"code":"scope_mismatch"}"#), Err(Fail::Other(why)) if why.contains("scope_mismatch")));
        assert_eq!(checked(204, b"").unwrap(), Value::Null);
        assert_eq!(checked(200, br#"{"data":[]}"#).unwrap(), json!({ "data": [] }));
    }

    #[test]
    fn an_upload_is_one_file_under_files_with_a_safe_name() {
        let body = String::from_utf8(multipart("b0", "re\"port\n.pdf", b"PDF")).unwrap();
        assert_eq!(body, "--b0\r\ncontent-disposition: form-data; name=\"files\"; filename=\"re_port_.pdf\"\r\ncontent-type: application/octet-stream\r\n\r\nPDF\r\n--b0--\r\n");
    }

    #[test]
    fn only_https_to_a_plain_host_is_called() {
        assert_eq!(target_of("https://cliq.zoho.eu/api/v2/chats?limit=1").map(|t| (t.host, t.path)), Ok(("cliq.zoho.eu".into(), "/api/v2/chats?limit=1".into())));
        assert!(target_of("http://cliq.zoho.eu/").is_err() && target_of("https://user@cliq.zoho.eu/").is_err() && target_of("https://cliq.zoho.eu:8443/").is_err());
        assert_eq!(encoded("a b/c"), "a%20b%2Fc");
    }
}
