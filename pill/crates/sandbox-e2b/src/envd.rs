//! A command run in a sandbox through envd, its in-sandbox agent, over
//! ConnectRPC with JSON: `process.Process/Start` streams the process's
//! events back; stdin, when there is any, goes in `SendInput` pieces once the
//! process has started, then `CloseStdin`. Every request carries the
//! sandbox's `X-Access-Token` and is routed by `E2b-Sandbox-Id` and
//! `E2b-Sandbox-Port`; none carries the account's key.

use crate::net::{network, next_data, open, whole, HttpClient, Net};
use crate::rpc::{end_of_stream, envelope, event, start_request, Deframer, End, Event};
use base64::Engine;
use http_body_util::Full;
use hyper::body::{Bytes, Incoming};
use hyper::Request;
use pill_sandbox_sdk::http::{answer_hiding, ApiError, Provider};
use serde_json::{json, Value};
use std::time::Duration;

/// The port envd listens on in every sandbox.
pub const ENVD_PORT: &str = "49983";
/// The most of one frame read.
pub const FRAME_MOST: usize = 16 * 1024 * 1024;
/// The most of a command's output kept: a synced work tree arrives in it.
pub const OUTPUT_MOST: usize = pill_sandbox_sdk::http::ANSWER_MOST;
/// stdin goes in pieces of at most this.
pub const INPUT_PIECE: usize = 1024 * 1024;
/// How long one unary call (`SendInput`, `CloseStdin`, `SendSignal`) may take.
const UNARY: Duration = Duration::from_secs(20);
/// How long a command's stdin may still take to arrive once it has ended.
const FEED_AFTER: Duration = Duration::from_secs(10);
/// How often envd says it is still there, in seconds.
const KEEPALIVE_S: &str = "50";

/// envd as its errors name it.
pub static ENVD: Provider = Provider { name: "E2B's sandbox agent (envd)", passed_on: &[], v12_codes: true };

/// Where a sandbox's envd is reached, and how. Its `Debug` never shows
/// the token.
#[derive(Clone)]
pub struct Target {
    /// `https://sandbox.<domain>`, or a test's stand-in.
    pub base: String,
    pub sandbox: String,
    /// The sandbox's `envdAccessToken` (none for an old unsecured one).
    pub token: Option<String>,
    pub user_agent: &'static str,
}

impl std::fmt::Debug for Target {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Target").field("base", &self.base).field("sandbox", &self.sandbox).field("token", &self.token.as_ref().map(|_| "[redacted]")).finish()
    }
}

impl Target {
    fn request(&self, method: &str, content_type: &str, body: Vec<u8>, timeout: Option<Duration>) -> Result<Request<Full<Bytes>>, ApiError> {
        let mut req = Request::builder()
            .method("POST")
            .uri(format!("{}/process.Process/{method}", self.base.trim_end_matches('/')))
            .header("Content-Type", content_type)
            .header("Connect-Protocol-Version", "1")
            .header("E2b-Sandbox-Id", self.sandbox.as_str())
            .header("E2b-Sandbox-Port", ENVD_PORT)
            .header("User-Agent", self.user_agent);
        if let Some(token) = &self.token {
            req = req.header("X-Access-Token", token.as_str());
        }
        if let Some(timeout) = timeout {
            req = req.header("Connect-Timeout-Ms", timeout.as_millis().to_string()).header("Keepalive-Ping-Interval", KEEPALIVE_S);
        }
        req.body(Full::new(Bytes::from(body))).map_err(|err| network(&ENVD, format!("the request could not be made: {err}")))
    }

    fn secrets(&self) -> Vec<&str> {
        self.token.as_deref().into_iter().collect()
    }
}

/// What a command did.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Ran {
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    /// How it ended; `None` when it ran past its time and was stopped.
    pub end: Option<End>,
}

impl Ran {
    pub fn timed_out(&self) -> bool {
        self.end.is_none()
    }
}

/// What reading the events has got so far, kept when the time runs out.
#[derive(Default)]
struct Reading {
    stdout: Vec<u8>,
    stderr: Vec<u8>,
    pid: Option<u32>,
    end: Option<End>,
    /// envd said the call's deadline passed (`deadline_exceeded`).
    deadline: bool,
}

/// Runs `/bin/sh -c <line>` in the sandbox, with `stdin` if given, for at
/// most `budget`. Past it the process is killed and its output so far kept.
pub fn run(net: &Net, target: &Target, line: &str, stdin: Option<Vec<u8>>, budget: Duration) -> Result<Ran, ApiError> {
    let client = net.client();
    net.block_on(run_async(client, target.clone(), line.to_owned(), stdin.filter(|s| !s.is_empty()), budget))
}

async fn run_async(client: HttpClient, target: Target, line: String, stdin: Option<Vec<u8>>, budget: Duration) -> Result<Ran, ApiError> {
    let start = start_request("/bin/sh", &["-c", &line], stdin.is_some());
    let req = target.request("Start", "application/connect+json", envelope(0, start.to_string().as_bytes()), Some(budget))?;
    // The answer's head, within the budget too.
    let res = match tokio::time::timeout(budget, open(&client, &ENVD, req)).await {
        Ok(res) => res?,
        Err(_) => return Ok(Ran::default()),
    };
    let status = res.status().as_u16();
    if status != 200 {
        let body = http_body_util::BodyExt::collect(http_body_util::Limited::new(res.into_body(), 64 * 1024)).await.map(|b| b.to_bytes()).unwrap_or_default();
        return Err(answer_hiding(&ENVD, status, &body, &target.secrets()).err().unwrap_or_else(|| network(&ENVD, format!("envd answered {status}"))));
    }
    let (pid_tx, pid_rx) = tokio::sync::oneshot::channel::<u32>();
    let feeding = stdin.map(|input| tokio::spawn(feed(client.clone(), target.clone(), pid_rx, input)));
    let mut reading = Reading::default();
    let read = tokio::time::timeout(budget, read_events(res.into_body(), &mut reading, pid_tx)).await;
    let ended = match read {
        Ok(Ok(())) => !reading.deadline,
        Ok(Err(err)) => {
            if let Some(task) = feeding {
                task.abort();
            }
            return Err(err);
        }
        // Past its time: stopped, its output so far kept.
        Err(_) => false,
    };
    if !ended {
        if let Some(pid) = reading.pid {
            let _ = tokio::time::timeout(Duration::from_secs(3), signal(&client, &target, pid, "SIGNAL_SIGKILL")).await;
        }
        if let Some(task) = feeding {
            task.abort();
        }
        return Ok(Ran { stdout: reading.stdout, stderr: reading.stderr, end: None });
    }
    if let Some(task) = feeding {
        let fed = tokio::time::timeout(FEED_AFTER, task).await;
        // stdin that could not all be given fails the command, unless it
        // exited by itself first (`head -c 10` reads no more).
        let exited = reading.end.as_ref().is_some_and(|e| e.exited);
        if let Ok(Ok(Err(err))) = fed {
            if !exited {
                return Err(err);
            }
        }
    }
    Ok(Ran { stdout: reading.stdout, stderr: reading.stderr, end: reading.end })
}

async fn read_events(mut body: Incoming, reading: &mut Reading, pid_tx: tokio::sync::oneshot::Sender<u32>) -> Result<(), ApiError> {
    let mut frames = Deframer::with_limit(FRAME_MOST);
    let mut pid_tx = Some(pid_tx);
    let bad = |why: String| network(&ENVD, format!("envd's answer could not be read: {why}"));
    let held = crate::held::always();
    let secrets: Vec<&str> = held.iter().map(String::as_str).collect();
    while let Some(data) = next_data(&mut body, &ENVD).await? {
        frames.push(&data);
        while let Some(frame) = frames.next_frame().map_err(|err| bad(err.to_string()))? {
            if frame.is_end() {
                return match end_of_stream(&frame.payload) {
                    Ok(()) if reading.end.is_some() => Ok(()),
                    Ok(()) => Err(bad("the stream ended before the command did".into())),
                    // envd's own deadline: the command ran past its time.
                    Err(err) if err.code == "deadline_exceeded" => {
                        reading.deadline = true;
                        Ok(())
                    }
                    Err(err) => Err(err.into_api(&ENVD, &secrets)),
                };
            }
            match event(&frame.payload).map_err(bad)? {
                Event::Start { pid } => {
                    reading.pid = Some(pid);
                    if let Some(tx) = pid_tx.take() {
                        let _ = tx.send(pid);
                    }
                }
                Event::Stdout(bytes) => keep(&mut reading.stdout, bytes, reading.stderr.len())?,
                Event::Stderr(bytes) => keep(&mut reading.stderr, bytes, reading.stdout.len())?,
                Event::End(end) => reading.end = Some(end),
                Event::Other => {}
            }
        }
    }
    if frames.pending() > 0 {
        return Err(bad("it was cut short in a frame".into()));
    }
    match reading.end {
        // An end with no last frame: the command's end is what matters.
        Some(_) => Ok(()),
        None => Err(bad("the stream ended before the command did".into())),
    }
}

fn keep(into: &mut Vec<u8>, bytes: Vec<u8>, other: usize) -> Result<(), ApiError> {
    if into.len() + other + bytes.len() > OUTPUT_MOST {
        return Err(network(&ENVD, format!("the command's output is past {} MiB", OUTPUT_MOST / (1024 * 1024))));
    }
    into.extend(bytes);
    Ok(())
}

/// stdin in pieces once the process has started, then its end. Given up,
/// it kills the process, so the command never waits on stdin that will
/// not come.
async fn feed(client: HttpClient, target: Target, pid: tokio::sync::oneshot::Receiver<u32>, input: Vec<u8>) -> Result<(), ApiError> {
    let Ok(pid) = pid.await else {
        return Ok(());
    };
    let fed = async {
        for piece in input.chunks(INPUT_PIECE) {
            let b64 = base64::engine::general_purpose::STANDARD.encode(piece);
            unary(&client, &target, "SendInput", json!({ "process": { "pid": pid }, "input": { "stdin": b64 } })).await?;
        }
        unary(&client, &target, "CloseStdin", json!({ "process": { "pid": pid } })).await
    }
    .await;
    if fed.is_err() {
        let _ = signal(&client, &target, pid, "SIGNAL_SIGKILL").await;
    }
    fed
}

async fn signal(client: &HttpClient, target: &Target, pid: u32, signal: &str) -> Result<(), ApiError> {
    unary(client, target, "SendSignal", json!({ "process": { "pid": pid }, "signal": signal })).await
}

/// One unary call, JSON in and out.
async fn unary(client: &HttpClient, target: &Target, method: &str, body: Value) -> Result<(), ApiError> {
    let req = target.request(method, "application/json", body.to_string().into_bytes(), None)?;
    let got = match tokio::time::timeout(UNARY, whole(client, &ENVD, req, 64 * 1024)).await {
        Ok(got) => got?,
        Err(_) => return Err(network(&ENVD, format!("`{method}` had no answer within {} s", UNARY.as_secs()))),
    };
    answer_hiding(&ENVD, got.status, &got.body, &target.secrets()).map(|_| ())
}
