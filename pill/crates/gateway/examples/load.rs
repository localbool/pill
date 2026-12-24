//! Many streams at once through one gateway, and what the gateway adds.
//!
//! ```text
//! load <pill-gateway program> [--streams 300] [--requests 3] [--pieces 200]
//!      [--gap-ms 50] [--body-kb 64] [--workers 0] [--spread-ms 2000]
//!      [--link 0] [--linked-first 0] [--soak-minutes 0] [--sample-s 300]
//! ```
//!
//! A stand-in provider streams each answer as timed pieces, each stamped
//! with the moment it was written. The same streams are run straight to
//! the stand-in, and through the program `pill-gateway` run as its own
//! process. The difference is what the gateway adds to the time of the
//! first word and of each later piece. While a run through the gateway
//! goes on, the gateway's memory, open files, threads and processor time
//! are read from `/proc` (so this runs on Linux).
//!
//! With `--link 1` the streams are run through the gateway a second time,
//! started as a hub starts it: with a link, and with the hub's end of the
//! link in this program, its part held in memory. The difference between
//! the two runs through the gateway is what the link adds.
//!
//! With `--soak-minutes N` the streams through the gateway go on asking
//! for that long instead of a set number of times, and the gateway's
//! memory and open files are noted at the start, every `--sample-s`
//! seconds and at the end.
//!
//! No model is asked anything: the stand-in is in this program.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use http_body_util::{BodyExt, Full};
use hyper::body::Bytes;
use hyper_util::rt::TokioIo;
use pill_gateway::hub::{AccountView, RequestRecord, Usage, Whose};
use pill_gateway::link::{GatewayLink, HubLink, LinkSettings};
use pill_gateway::memory::MemoryHub;
use pill_gateway::standalone::raise_file_limit;
use pill_proto::ThreadId;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

const MODEL: &str = "small-one";
const LIVE: &str = "live-token-of-the-load-run";

#[derive(Clone, Debug)]
struct Plan {
    program: PathBuf,
    streams: usize,
    requests: usize,
    pieces: usize,
    gap_ms: u64,
    body_kb: usize,
    workers: usize,
    spread_ms: u64,
    /// Also run through a gateway that has a link to a hub.
    link: bool,
    /// Run that one before the gateway alone.
    linked_first: bool,
    /// Go on asking for this long, in place of `requests` times.
    soak_minutes: u64,
    /// In a soak, how often the gateway is looked at.
    sample_s: u64,
}

fn plan() -> Result<Plan, String> {
    let mut args = std::env::args().skip(1);
    let program = args
        .next()
        .ok_or("usage: load <pill-gateway program> [--streams N] ...")?;
    let mut plan = Plan {
        program: PathBuf::from(program),
        streams: 300,
        requests: 3,
        pieces: 200,
        gap_ms: 50,
        body_kb: 64,
        workers: 0,
        spread_ms: 2000,
        link: false,
        linked_first: false,
        soak_minutes: 0,
        sample_s: 300,
    };
    while let Some(name) = args.next() {
        let value = args
            .next()
            .ok_or_else(|| format!("{name} needs a number"))?;
        let number: u64 = value
            .parse()
            .map_err(|_| format!("{name} needs a number, not `{value}`"))?;
        match name.as_str() {
            "--streams" => plan.streams = number as usize,
            "--requests" => plan.requests = number as usize,
            "--pieces" => plan.pieces = number as usize,
            "--gap-ms" => plan.gap_ms = number,
            "--body-kb" => plan.body_kb = number as usize,
            "--workers" => plan.workers = number as usize,
            "--spread-ms" => plan.spread_ms = number,
            "--link" => plan.link = number != 0,
            "--linked-first" => plan.linked_first = number != 0,
            "--soak-minutes" => plan.soak_minutes = number,
            "--sample-s" => plan.sample_s = number.max(1),
            other => return Err(format!("no such setting: {other}")),
        }
    }
    Ok(plan)
}

/// Microseconds since this program started. The stand-in and the callers
/// are both in this process, so they share the clock.
fn now_us() -> u64 {
    static START: OnceLock<Instant> = OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_micros() as u64
}

// ---------------------------------------------------------------- stand-in

fn chunk(out: &mut Vec<u8>, bytes: &[u8]) {
    out.extend_from_slice(format!("{:x}\r\n", bytes.len()).as_bytes());
    out.extend_from_slice(bytes);
    out.extend_from_slice(b"\r\n");
}

/// Reads one request and throws it away. False when the caller has gone.
async fn read_request(stream: &mut TcpStream, buf: &mut Vec<u8>) -> bool {
    let head_end = loop {
        if let Some(at) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break at + 4;
        }
        let mut read = [0u8; 16 * 1024];
        match stream.read(&mut read).await {
            Ok(0) | Err(_) => return false,
            Ok(n) => buf.extend_from_slice(&read[..n]),
        }
    };
    let head = String::from_utf8_lossy(&buf[..head_end]).to_ascii_lowercase();
    let length: usize = head
        .lines()
        .find_map(|line| line.strip_prefix("content-length:"))
        .and_then(|value| value.trim().parse().ok())
        .unwrap_or(0);
    let mut read = vec![0u8; 64 * 1024];
    while buf.len() < head_end + length {
        match stream.read(&mut read).await {
            Ok(0) | Err(_) => return false,
            Ok(n) => buf.extend_from_slice(&read[..n]),
        }
    }
    buf.drain(..head_end + length);
    true
}

/// Answers every request on one connection with a stream of timed pieces.
async fn provide(mut stream: TcpStream, pieces: usize, gap: Duration, served: Arc<AtomicUsize>) {
    let _ = stream.set_nodelay(true);
    let mut buf = Vec::with_capacity(128 * 1024);
    let mut out = Vec::with_capacity(1024);
    while read_request(&mut stream, &mut buf).await {
        out.clear();
        out.extend_from_slice(
            b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncache-control: no-cache\r\ntransfer-encoding: chunked\r\n\r\n",
        );
        chunk(
            &mut out,
            b"event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"m\",\"usage\":{\"input_tokens\":12000,\"output_tokens\":1}}}\n\n",
        );
        if stream.write_all(&out).await.is_err() {
            return;
        }
        let mut due = tokio::time::Instant::now();
        for n in 0..pieces {
            out.clear();
            // Stamped as it is written.
            let event = format!(
                "event: content_block_delta\ndata: {{\"type\":\"content_block_delta\",\"index\":0,\"delta\":{{\"type\":\"text_delta\",\"text\":\"piece {n:05} of the answer \"}},\"t\":{}}}\n\n",
                now_us()
            );
            chunk(&mut out, event.as_bytes());
            if stream.write_all(&out).await.is_err() {
                return;
            }
            due += gap;
            tokio::time::sleep_until(due).await;
        }
        out.clear();
        let last = format!(
            "event: message_delta\ndata: {{\"type\":\"message_delta\",\"delta\":{{\"stop_reason\":\"end_turn\"}},\"usage\":{{\"output_tokens\":{pieces}}}}}\n\n"
        );
        chunk(&mut out, last.as_bytes());
        chunk(
            &mut out,
            b"event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n",
        );
        out.extend_from_slice(b"0\r\n\r\n");
        if stream.write_all(&out).await.is_err() {
            return;
        }
        served.fetch_add(1, Ordering::Relaxed);
    }
}

// ------------------------------------------------------------------ callers

#[derive(Default)]
struct Samples {
    /// Request sent until the first word, on a connection just opened.
    first_cold: Vec<u32>,
    /// The same on a connection already used.
    first_warm: Vec<u32>,
    /// Each later piece: written by the provider until read by the caller.
    piece: Vec<u32>,
    answers: usize,
    failed: Vec<String>,
}

impl Samples {
    fn take(&mut self, other: Samples) {
        self.first_cold.extend(other.first_cold);
        self.first_warm.extend(other.first_warm);
        self.piece.extend(other.piece);
        self.answers += other.answers;
        self.failed.extend(other.failed);
    }
}

fn stamp(event: &[u8]) -> Option<u64> {
    let at = event.windows(4).rposition(|w| w == b"\"t\":")? + 4;
    let digits: Vec<u8> = event[at..]
        .iter()
        .copied()
        .take_while(u8::is_ascii_digit)
        .collect();
    std::str::from_utf8(&digits).ok()?.parse().ok()
}

/// One caller: one connection, several requests one after another. With
/// `until`, requests go on being sent until then.
async fn call(
    to: SocketAddr,
    token: String,
    plan: Plan,
    body: Bytes,
    until: Option<Instant>,
) -> Samples {
    let mut samples = Samples::default();
    let result: Result<(), String> = async {
        let tcp = TcpStream::connect(to)
            .await
            .map_err(|e| format!("connect: {e}"))?;
        let _ = tcp.set_nodelay(true);
        let (mut sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(tcp))
            .await
            .map_err(|e| format!("handshake: {e}"))?;
        tokio::spawn(connection);
        for number in 0.. {
            let more = match until {
                Some(until) => Instant::now() < until,
                None => number < plan.requests,
            };
            if !more {
                break;
            }
            let request = hyper::Request::builder()
                .method("POST")
                .uri("/v1/messages")
                .header("host", to.to_string())
                .header("content-type", "application/json")
                .header("x-api-key", &token)
                .body(Full::new(body.clone()))
                .map_err(|e| e.to_string())?;
            // Not before the connection is ready for another request.
            sender.ready().await.map_err(|e| format!("ready: {e}"))?;
            let sent = now_us();
            let response = sender
                .send_request(request)
                .await
                .map_err(|e| format!("send: {e}"))?;
            if response.status() != 200 {
                let status = response.status();
                let text = response
                    .into_body()
                    .collect()
                    .await
                    .map(|b| b.to_bytes())
                    .unwrap_or_default();
                return Err(format!(
                    "answered {status}: {}",
                    String::from_utf8_lossy(&text)
                ));
            }
            let mut answer = response.into_body();
            let mut carry: Vec<u8> = Vec::with_capacity(1024);
            let mut pieces = 0usize;
            while let Some(frame) = answer.frame().await {
                let frame = frame.map_err(|e| format!("answer broke off: {e}"))?;
                let Ok(data) = frame.into_data() else {
                    continue;
                };
                let got = now_us();
                carry.extend_from_slice(&data);
                while let Some(end) = carry.windows(2).position(|w| w == b"\n\n") {
                    if let Some(written) = stamp(&carry[..end]) {
                        if pieces == 0 {
                            let first = (got - sent) as u32;
                            if number == 0 {
                                samples.first_cold.push(first);
                            } else {
                                samples.first_warm.push(first);
                            }
                        } else {
                            samples.piece.push(got.saturating_sub(written) as u32);
                        }
                        pieces += 1;
                    }
                    carry.drain(..end + 2);
                }
            }
            if pieces != plan.pieces {
                return Err(format!("{pieces} pieces arrived of {}", plan.pieces));
            }
            samples.answers += 1;
        }
        Ok(())
    }
    .await;
    if let Err(why) = result {
        samples.failed.push(why);
    }
    samples
}

/// Runs every caller against one address, started a little apart.
async fn run_callers(
    to: SocketAddr,
    plan: &Plan,
    body: &Bytes,
    until: Option<Instant>,
) -> (Samples, Duration) {
    let began = Instant::now();
    let mut callers = Vec::with_capacity(plan.streams);
    for n in 0..plan.streams {
        let (plan, body) = (plan.clone(), body.clone());
        let wait = Duration::from_millis(plan.spread_ms * n as u64 / plan.streams.max(1) as u64);
        callers.push(tokio::spawn(async move {
            tokio::time::sleep(wait).await;
            call(to, token(n), plan, body, until).await
        }));
    }
    let mut all = Samples::default();
    for caller in callers {
        match caller.await {
            Ok(samples) => all.take(samples),
            Err(error) => all.failed.push(error.to_string()),
        }
    }
    (all, began.elapsed())
}

fn token(n: usize) -> String {
    format!("token-of-load-thread-{n}")
}

/// A request as large as a real one: the model first, then filler.
fn request_body(kb: usize) -> Bytes {
    let filler = "the quick brown fox jumps over the lazy dog ".repeat(kb.max(1) * 1024 / 44);
    let body = serde_json::json!({
        "model": MODEL,
        "max_tokens": 1024,
        "stream": true,
        "messages": [{ "role": "user", "content": filler }],
    });
    Bytes::from(serde_json::to_vec(&body).expect("a request body"))
}

// -------------------------------------------------------------- the gateway

struct Gateway {
    child: std::process::Child,
    addr: SocketAddr,
    live: SocketAddr,
    files: u64,
}

/// The one account every stream is put on.
fn account(provider: SocketAddr) -> serde_json::Value {
    serde_json::json!({
        "name": "a",
        "kind": "key",
        "format": "messages",
        "address": format!("http://{provider}"),
        "credential": "KEY_A",
        // Named otherwise there, so every request's body is changed the one
        // way a body ever is.
        "models": { MODEL: "small-one-as-the-provider-names-it" },
        "state": "ok",
    })
}

fn thread_of(n: usize) -> String {
    format!("thr_{n:0>26}")
}

/// Starts the program. Alone, it is given its accounts, threads and secrets
/// as a lone program is; with a link, nothing but where the hub is.
fn start_gateway(
    plan: &Plan,
    provider: SocketAddr,
    dir: &std::path::Path,
    link: Option<&std::path::Path>,
) -> Result<Gateway, String> {
    let gateway = serde_json::json!({
        "listen": ["127.0.0.1:0"],
        "live": "127.0.0.1:0",
        "live_token": "LIVE",
        "workers": plan.workers,
    });
    let mut command = Command::new(&plan.program);
    let setup = match link {
        // With a file for what the hub has not taken, as a hub would start it.
        Some(path) => serde_json::json!({
            "gateway": gateway,
            "link": { "path": path, "spool": dir.join("spool") },
        }),
        None => {
            command
                .env("LIVE", LIVE)
                .env("KEY_A", "key-of-the-load-account");
            for n in 0..plan.streams {
                command.env(format!("TOKEN_{n}"), token(n));
            }
            let threads: Vec<_> = (0..plan.streams)
                .map(|n| serde_json::json!({ "token": format!("TOKEN_{n}"), "thread": thread_of(n) }))
                .collect();
            serde_json::json!({
                "gateway": gateway,
                "accounts": [account(provider)],
                "threads": threads,
                "state": dir.join("state.json"),
                "usage": dir.join("usage.ndjson"),
            })
        }
    };
    let file = dir.join("setup.json");
    std::fs::write(
        &file,
        serde_json::to_vec(&setup).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;

    command
        .arg(&file)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    let mut child = command
        .spawn()
        .map_err(|e| format!("cannot start {}: {e}", plan.program.display()))?;
    let mut line = String::new();
    BufReader::new(child.stdout.take().ok_or("no output")?)
        .read_line(&mut line)
        .map_err(|e| e.to_string())?;
    let said: serde_json::Value =
        serde_json::from_str(&line).map_err(|_| "the gateway did not start".to_string())?;
    let address = |value: &serde_json::Value| -> Result<SocketAddr, String> {
        value
            .as_str()
            .and_then(|s| s.parse().ok())
            .ok_or_else(|| format!("no address in `{}`", line.trim()))
    };
    Ok(Gateway {
        addr: address(&said["listen"][0])?,
        live: address(&said["live"])?,
        files: said["files"].as_u64().unwrap_or(0),
        child,
    })
}

/// The gateway's own account of itself, from its liveness address.
/// How busy the machine is with everything on it: the system's average
/// over the last minute of how many things wanted a processor.
fn load_average() -> Option<f64> {
    let said = std::fs::read_to_string("/proc/loadavg").ok()?;
    said.split(' ').next()?.parse().ok()
}

fn live(at: SocketAddr) -> Option<serde_json::Value> {
    let mut stream = std::net::TcpStream::connect(at).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    let ask = format!("GET /live HTTP/1.1\r\nhost: {at}\r\nauthorization: Bearer {LIVE}\r\nconnection: close\r\n\r\n");
    stream.write_all(ask.as_bytes()).ok()?;
    let mut answer = String::new();
    stream.read_to_string(&mut answer).ok()?;
    serde_json::from_str(answer.split_once("\r\n\r\n")?.1).ok()
}

// ------------------------------------------------------------------ the hub

/// Counts the records the hub is given, and keeps none.
#[derive(Default)]
struct Counting {
    records: AtomicU64,
    batches: AtomicU64,
    lost: AtomicU64,
}

impl Usage for Counting {
    fn write(&self, batch: &[RequestRecord]) {
        self.records
            .fetch_add(batch.len() as u64, Ordering::Relaxed);
        self.batches.fetch_add(1, Ordering::Relaxed);
    }

    fn lost(&self, count: u64) {
        self.lost.fetch_add(count, Ordering::Relaxed);
    }
}

/// The hub's end of the link, in this program, with the hub's part held in
/// memory: the same account, threads and secrets the lone program is given.
struct LoadHub {
    served: HubLink,
    usage: Arc<Counting>,
    hub: MemoryHub,
}

fn start_hub(plan: &Plan, provider: SocketAddr, path: &std::path::Path) -> Result<LoadHub, String> {
    let hub = MemoryHub::default();
    hub.secrets.put("LIVE", LIVE);
    hub.secrets.put("KEY_A", "key-of-the-load-account");
    let row: AccountView = serde_json::from_value(account(provider)).map_err(|e| e.to_string())?;
    hub.accounts.put(row);
    for n in 0..plan.streams {
        let thread = ThreadId::parse(&thread_of(n)).map_err(|e| e.to_string())?;
        hub.threads.start(&token(n), thread, None, None);
    }
    let usage = Arc::new(Counting::default());
    let mut wired = hub.hub();
    wired.usage = usage.clone();
    let served = HubLink::serve(path, wired).map_err(|e| format!("the hub's end: {e}"))?;
    Ok(LoadHub { served, usage, hub })
}

// ---------------------------------------------------------- reading /proc

#[derive(Clone, Copy, Debug, Default)]
struct Seen {
    at_ms: u64,
    rss_kb: u64,
    files: u64,
    threads: u64,
    /// Processor time used so far, in milliseconds.
    cpu_ms: u64,
}

fn look(pid: u32, began: Instant) -> Option<Seen> {
    let status = std::fs::read_to_string(format!("/proc/{pid}/status")).ok()?;
    let field = |name: &str| -> u64 {
        status
            .lines()
            .find_map(|line| line.strip_prefix(name))
            .and_then(|rest| rest.split_whitespace().next())
            .and_then(|n| n.parse().ok())
            .unwrap_or(0)
    };
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let after: Vec<&str> = stat.rsplit_once(')')?.1.split_whitespace().collect();
    let ticks: u64 = after.get(11)?.parse::<u64>().ok()? + after.get(12)?.parse::<u64>().ok()?;
    // SAFETY: asks the system a constant; no memory is passed.
    #[cfg(unix)]
    let per_second = unsafe { libc::sysconf(libc::_SC_CLK_TCK) }.max(1) as u64;
    // No `/proc` elsewhere (libc is the gateway's on Unix alone): never
    // reached, as reading the status above fails first.
    #[cfg(not(unix))]
    let per_second = 100u64;
    Some(Seen {
        at_ms: began.elapsed().as_millis() as u64,
        rss_kb: field("VmRSS:"),
        files: std::fs::read_dir(format!("/proc/{pid}/fd")).ok()?.count() as u64,
        threads: field("Threads:"),
        cpu_ms: ticks * 1000 / per_second,
    })
}

// ------------------------------------------------------------------ results

fn spread(samples: &mut [u32]) -> serde_json::Value {
    if samples.is_empty() {
        return serde_json::Value::Null;
    }
    samples.sort_unstable();
    let at = |part: f64| samples[((samples.len() - 1) as f64 * part) as usize] as f64 / 1000.0;
    serde_json::json!({
        "count": samples.len(),
        "median_ms": at(0.5),
        "p90_ms": at(0.9),
        "p99_ms": at(0.99),
        "longest_ms": at(1.0),
    })
}

fn summary(samples: &mut Samples, took: Duration) -> serde_json::Value {
    serde_json::json!({
        "answers": samples.answers,
        "failed": samples.failed.len(),
        "why": samples.failed.iter().take(3).collect::<Vec<_>>(),
        "took_s": took.as_secs_f64(),
        "first_word_new_connection": spread(&mut samples.first_cold),
        "first_word_used_connection": spread(&mut samples.first_warm),
        "later_piece": spread(&mut samples.piece),
    })
}

fn added(through: &serde_json::Value, direct: &serde_json::Value, what: &str) -> serde_json::Value {
    let mut out = serde_json::Map::new();
    for stat in ["median_ms", "p90_ms", "p99_ms", "longest_ms"] {
        if let (Some(a), Some(b)) = (through[what][stat].as_f64(), direct[what][stat].as_f64()) {
            out.insert(
                stat.into(),
                serde_json::json!(((a - b) * 1000.0).round() / 1000.0),
            );
        }
    }
    out.into()
}

/// What one question over the link costs, measured with both ends in this
/// program and nothing else going on: whose a token is, the first time it
/// is seen (one round trip) and after (from the gateway's memory).
fn link_round_trip() -> Result<serde_json::Value, String> {
    const TOKENS: usize = 2_000;
    let dir = std::env::temp_dir().join(format!("pill-gateway-trip-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join("hub.sock");
    let hub = MemoryHub::default();
    for n in 0..TOKENS {
        let thread = ThreadId::parse(&thread_of(n)).map_err(|e| e.to_string())?;
        hub.threads.start(&token(n), thread, None, None);
    }
    let served = HubLink::serve(&path, hub.hub()).map_err(|e| format!("the hub's end: {e}"))?;
    let link = GatewayLink::connect(LinkSettings {
        path,
        ..LinkSettings::default()
    })?;
    let asked = link.hub();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| e.to_string())?;
    let (mut first, mut later) = (Vec::new(), Vec::new());
    runtime.block_on(async {
        for n in 0..TOKENS {
            let token = token(n);
            let began = Instant::now();
            let whose = asked.threads.whose(&token).await;
            first.push(began.elapsed().as_nanos() as u64);
            if !matches!(whose, Whose::Thread(_)) {
                return Err(format!("the hub did not know token {n}"));
            }
            let began = Instant::now();
            let _ = asked.threads.whose(&token).await;
            later.push(began.elapsed().as_nanos() as u64);
        }
        Ok(())
    })?;
    let questions = link.view().asked;
    link.stop();
    served.stop();
    let _ = std::fs::remove_dir_all(&dir);
    let part = |all: &mut Vec<u64>, at: f64| {
        all.sort_unstable();
        all[((all.len() - 1) as f64 * at) as usize]
    };
    Ok(serde_json::json!({
        "tokens": TOKENS,
        "questions_asked": questions,
        "first_sight_us": {
            "median": part(&mut first, 0.5) / 1_000,
            "p90": part(&mut first, 0.9) / 1_000,
            "p99": part(&mut first, 0.99) / 1_000,
        },
        "later_ns": {
            "median": part(&mut later, 0.5),
            "p90": part(&mut later, 0.9),
            "p99": part(&mut later, 0.99),
        },
    }))
}

/// One run of every stream through the gateway, and what the gateway used
/// meanwhile.
fn through_gateway(
    runtime: &tokio::runtime::Runtime,
    plan: &Plan,
    provider: SocketAddr,
    body: &Bytes,
    linked: bool,
) -> Result<serde_json::Value, String> {
    let dir = std::env::temp_dir().join(format!(
        "pill-gateway-load-{}-{}",
        std::process::id(),
        if linked { "linked" } else { "alone" }
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let socket = dir.join("hub.sock");
    let hub = match linked {
        true => Some(start_hub(plan, provider, &socket)?),
        false => None,
    };
    let mut gateway = start_gateway(plan, provider, &dir, hub.as_ref().map(|_| socket.as_path()))?;
    let pid = gateway.child.id();
    std::thread::sleep(Duration::from_millis(500));
    let began = Instant::now();
    let idle = look(pid, began).ok_or("cannot read /proc for the gateway")?;

    // In a soak: when the gateway is looked at, and what each look is called.
    let soak_ms = plan.soak_minutes * 60_000;
    let mut looks: Vec<(String, u64)> = Vec::new();
    if soak_ms > 0 {
        looks.push(("start".into(), plan.spread_ms + 2_000));
        let mut at = plan.sample_s * 1_000;
        while at + 2_000 < soak_ms {
            looks.push((format!("{} s", at / 1_000), at));
            at += plan.sample_s * 1_000;
        }
        looks.push(("end".into(), soak_ms.saturating_sub(2_000)));
    }

    let stop = Arc::new(AtomicBool::new(false));
    let watching = {
        let stop = stop.clone();
        let live_at = gateway.live;
        let usage = hub.as_ref().map(|hub| hub.usage.clone());
        let spool = dir.join("spool");
        std::thread::spawn(move || {
            let mut seen = Vec::new();
            let mut noted = Vec::new();
            while !stop.load(Ordering::Relaxed) {
                if let Some(now) = look(pid, began) {
                    if noted.len() < looks.len() && now.at_ms >= looks[noted.len()].1 {
                        let asked = Instant::now();
                        let said = live(live_at).unwrap_or_default();
                        let live_ms = (asked.elapsed().as_secs_f64() * 10_000.0).round() / 10.0;
                        let called = looks[noted.len()].0.clone();
                        let mib = |name: &str| {
                            let bytes = said["memory"][name].as_u64()?;
                            Some((bytes as f64 / 104_857.6).round() / 10.0)
                        };
                        let noticed = serde_json::json!({
                            "at": called,
                            "at_s": now.at_ms / 1_000,
                            "in_use_mib": mib("in_use"),
                            "held_mib": mib("held"),
                            "resident_mib": mib("resident"),
                            "live_ms": live_ms,
                            "host_load_average": load_average(),
                            "rss_mib": (now.rss_kb as f64 / 102.4).round() / 10.0,
                            "files": now.files,
                            "threads": now.threads,
                            "cpu_s": now.cpu_ms / 1_000,
                            "requests": said["requests"],
                            "in_flight": said["in_flight"],
                            "held_most": said["held_most"],
                            "closed_at_deadline": said["closed_at_deadline"],
                            "notes_dropped": said["notes_dropped"],
                            "link": said["link"],
                            "spool_bytes": std::fs::metadata(&spool).ok().map(|file| file.len()),
                            "records_at_the_hub": usage.as_ref().map(|u| u.records.load(Ordering::Relaxed)),
                        });
                        // Said as it is seen as well, so that a long soak
                        // that is cut short has still said something.
                        eprintln!("LOOK {noticed}");
                        noted.push(noticed);
                    }
                    seen.push(now);
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            (seen, noted)
        })
    };
    let until = (soak_ms > 0).then(|| Instant::now() + Duration::from_millis(soak_ms));
    let (mut samples, took) = runtime.block_on(run_callers(gateway.addr, plan, body, until));
    stop.store(true, Ordering::Relaxed);
    let (seen, noted) = watching.join().map_err(|_| "the watcher stopped")?;
    let answers = samples.answers + samples.failed.len();
    let through = summary(&mut samples, took);
    std::thread::sleep(Duration::from_millis(1500));
    let after = look(pid, began).unwrap_or_default();
    let said = live(gateway.live);

    // Told to stop, as a hub would.
    let _ = Command::new("kill")
        .arg("-TERM")
        .arg(pid.to_string())
        .status();
    let ended = gateway.child.wait().map_err(|e| e.to_string())?;
    let (records, lost, hub_said) = match &hub {
        Some(hub) => (
            hub.usage.records.load(Ordering::Relaxed) as usize,
            hub.usage.lost.load(Ordering::Relaxed),
            serde_json::json!({
                "link": hub.served.view(),
                "batches": hub.usage.batches.load(Ordering::Relaxed),
                "bindings": hub.hub.accounts.bindings().len(),
            }),
        ),
        None => (
            std::fs::read_to_string(dir.join("usage.ndjson"))
                .map(|text| text.lines().count())
                .unwrap_or(0),
            0,
            serde_json::Value::Null,
        ),
    };
    drop(hub);
    let spool_left = std::fs::metadata(dir.join("spool"))
        .ok()
        .map(|file| file.len());
    let left_behind: Vec<String> = std::fs::read_dir(&dir)
        .map(|entries| {
            entries
                .filter_map(|entry| Some(entry.ok()?.file_name().to_string_lossy().into_owned()))
                .collect()
        })
        .unwrap_or_default();
    let _ = std::fs::remove_dir_all(&dir);

    // The steady part: every stream under way, none yet done.
    let one = (plan.pieces as u64 * plan.gap_ms).max(1);
    let steady_until = match soak_ms {
        0 => plan.spread_ms + one * plan.requests as u64,
        soak_ms => soak_ms,
    };
    let steady: Vec<&Seen> = seen
        .iter()
        .filter(|s| s.at_ms > plan.spread_ms + 500 && s.at_ms + 500 < steady_until)
        .collect();
    let cpu = match (steady.first(), steady.last()) {
        (Some(a), Some(b)) if b.at_ms > a.at_ms => {
            (b.cpu_ms - a.cpu_ms) as f64 / (b.at_ms - a.at_ms) as f64
        }
        _ => 0.0,
    };
    // The busiest second.
    let busiest = seen
        .windows(11)
        .map(|w| (w[10].cpu_ms - w[0].cpu_ms) as f64 / (w[10].at_ms - w[0].at_ms).max(1) as f64)
        .fold(0.0f64, f64::max);
    let pieces_a_second = plan.streams as f64 * 1000.0 / plan.gap_ms.max(1) as f64;
    let steady_rss: Vec<u64> = steady.iter().map(|s| s.rss_kb).collect();
    let mib = |kb: Option<&u64>| kb.copied().unwrap_or(0) as f64 / 1024.0;

    Ok(serde_json::json!({
        "through": through,
        "gateway": {
            "files_limit": gateway.files,
            "idle": { "rss_mib": idle.rss_kb as f64 / 1024.0, "files": idle.files, "threads": idle.threads },
            "most": {
                "rss_mib": seen.iter().map(|s| s.rss_kb).max().unwrap_or(0) as f64 / 1024.0,
                "files": seen.iter().map(|s| s.files).max().unwrap_or(0),
                "threads": seen.iter().map(|s| s.threads).max().unwrap_or(0),
            },
            "steady": {
                "rss_mib_least": mib(steady_rss.iter().min()),
                "rss_mib_most": mib(steady_rss.iter().max()),
                "files_least": steady.iter().map(|s| s.files).min().unwrap_or(0),
                "files_most": steady.iter().map(|s| s.files).max().unwrap_or(0),
            },
            "after": { "rss_mib": after.rss_kb as f64 / 1024.0, "files": after.files },
            "processors_used_steady": (cpu * 1000.0).round() / 1000.0,
            "processors_used_busiest_second": (busiest * 1000.0).round() / 1000.0,
            "cpu_ms_in_all": seen.last().map_or(0, |s| s.cpu_ms).saturating_sub(idle.cpu_ms),
            "cpu_us_a_piece": if pieces_a_second > 0.0 { (cpu * 1_000_000.0 / pieces_a_second).round() } else { 0.0 },
            "looks": noted,
            "live": said,
            "records_written": records,
            "records_expected": answers,
            "records_lost": lost,
            "ended_cleanly": ended.success(),
            "files_left_behind": left_behind,
            "spool_bytes_left": spool_left,
        },
        "hub": hub_said,
    }))
}

/// What one run's times have over another's, statistic by statistic.
fn over(more: &serde_json::Value, less: &serde_json::Value) -> serde_json::Value {
    serde_json::json!({
        "first_word_new_connection": added(more, less, "first_word_new_connection"),
        "first_word_used_connection": added(more, less, "first_word_used_connection"),
        "later_piece": added(more, less, "later_piece"),
    })
}

fn main() -> Result<(), String> {
    let plan = plan()?;
    let my_files = raise_file_limit();
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(8)
        .enable_all()
        .build()
        .map_err(|e| e.to_string())?;
    let body = request_body(plan.body_kb);

    // The stand-in provider.
    let served = Arc::new(AtomicUsize::new(0));
    let provider = runtime.block_on(async {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| e.to_string())?;
        let addr = listener.local_addr().map_err(|e| e.to_string())?;
        let (pieces, gap, served) = (
            plan.pieces,
            Duration::from_millis(plan.gap_ms),
            served.clone(),
        );
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                tokio::spawn(provide(stream, pieces, gap, served.clone()));
            }
        });
        Ok::<_, String>(addr)
    })?;

    // Straight to the stand-in: a set number of requests, in a soak too.
    let (mut direct, direct_took) = runtime.block_on(run_callers(provider, &plan, &body, None));
    let direct = summary(&mut direct, direct_took);

    // Through the gateway, run as its own process: alone, with a link, or
    // both. A soak is run once, with the link if there is to be one.
    let soak = plan.soak_minutes > 0;
    let mut alone = serde_json::Value::Null;
    let mut linked = serde_json::Value::Null;
    let order = match (plan.link, soak, plan.linked_first) {
        (false, _, _) => vec![false],
        (true, true, _) => vec![true],
        (true, false, false) => vec![false, true],
        (true, false, true) => vec![true, false],
    };
    for with_link in order {
        let mut run = through_gateway(&runtime, &plan, provider, &body, with_link)?;
        run["added"] = over(&run["through"], &direct);
        match with_link {
            true => linked = run,
            false => alone = run,
        }
    }
    let round_trip = match plan.link {
        true => link_round_trip()?,
        false => serde_json::Value::Null,
    };
    let link_adds = match (&alone, &linked) {
        (serde_json::Value::Null, _) | (_, serde_json::Value::Null) => serde_json::Value::Null,
        (alone, linked) => over(&linked["through"], &alone["through"]),
    };

    let report = serde_json::json!({
        "plan": {
            "streams": plan.streams,
            "requests_each": plan.requests,
            "pieces_each": plan.pieces,
            "gap_ms": plan.gap_ms,
            "request_body_kb": plan.body_kb,
            "gateway_workers_setting": plan.workers,
            "pieces_a_second": plan.streams as f64 * 1000.0 / plan.gap_ms.max(1) as f64,
            "processors": std::thread::available_parallelism().map_or(0, |n| n.get()),
            "soak_minutes": plan.soak_minutes,
            "linked_first": plan.linked_first,
        },
        "direct": direct,
        "alone": alone,
        "linked": linked,
        "link_adds": link_adds,
        "link_round_trip": round_trip,
        "load_program": { "files_limit": my_files, "provider_answers": served.load(Ordering::Relaxed) },
    });
    println!(
        "{}",
        serde_json::to_string_pretty(&report).map_err(|e| e.to_string())?
    );
    Ok(())
}
