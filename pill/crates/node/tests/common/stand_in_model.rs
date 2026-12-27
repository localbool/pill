//! A model that is none, for the real harnesses in tests: it has an agent run one
//! command when the test says so, and is done otherwise. It speaks the two wires
//! they are run on: `messages` (Claude Code, OpenCode, Pi, Antigravity) and
//! `responses` (Codex, Muse Code).

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

/// The file the command of the `nth` armed turn writes, in its thread's folder.
/// Each has its own: one the machine deleted is not written again by the guest
/// within the second it keeps a name for.
fn written(nth: usize) -> String {
    format!("ran-by-agent-{nth}")
}

/// The command the stand-in model has an agent run.
fn asked_to_run(nth: usize) -> String {
    let file = written(nth);
    format!("id -u > {file}; uname -s >> {file}")
}

/// The tool of an agent's that runs a command, by the names the harnesses give
/// theirs, and what it is to be given to run `run`: what its own description says
/// it must have.
fn shell(asked: &serde_json::Value, run: &str) -> Option<(String, serde_json::Value)> {
    const NAMES: [&str; 8] = ["Bash", "bash", "exec_command", "shell_command", "shell", "run_command", "run_shell_command", "run_terminal_cmd"];
    let tools = asked["tools"].as_array()?;
    let tool = NAMES.iter().find_map(|name| tools.iter().find(|tool| tool["name"] == *name))?;
    let schema = ["input_schema", "parameters"].into_iter().map(|field| &tool[field]).find(|schema| schema.is_object())?;
    let must: Vec<&str> = schema["required"].as_array().into_iter().flatten().filter_map(|name| name.as_str()).collect();
    let mut given = serde_json::Map::new();
    for (name, of) in schema["properties"].as_object()? {
        let runs = ["command", "cmd", "commandline"].contains(&name.to_ascii_lowercase().as_str());
        if !runs && !must.contains(&name.as_str()) {
            continue;
        }
        let value = match of["type"].as_str() {
            Some("array") if runs => serde_json::json!(["bash", "-c", run]),
            _ if runs => run.into(),
            Some("boolean") => false.into(),
            Some("integer" | "number") => 10_000.into(),
            Some("array") => serde_json::json!([]),
            _ if name.to_ascii_lowercase().contains("cwd") || name.to_ascii_lowercase().contains("dir") => ".".into(),
            _ => "Say who runs".into(),
        };
        given.insert(name.clone(), value);
    }
    Some((tool["name"].as_str()?.to_owned(), given.into()))
}

/// A model for the harnesses, as far as one turn needs it: where it is
/// asked, who asked it, and whether it is to have the next agent that can run
/// [`asked_to_run`].
pub struct Model {
    pub address: String,
    noted: Arc<Mutex<Vec<String>>>,
    /// Which armed turn it is; 0 once its command was asked for.
    armed: Arc<AtomicUsize>,
    turns: AtomicUsize,
}

impl Model {
    pub async fn start() -> Self {
        let (noted, armed) = (Arc::new(Mutex::new(Vec::new())), Arc::new(AtomicUsize::new(0)));
        Self { address: serve(noted.clone(), armed.clone()).await, noted, armed, turns: AtomicUsize::new(0) }
    }

    /// Has the next turn's agent run the command, once: said by the test and
    /// never read off what is asked, where each agent keeps the turns before
    /// this one in its own way. The file that command writes.
    pub fn arm(&self) -> String {
        let nth = self.turns.fetch_add(1, Ordering::SeqCst) + 1;
        self.armed.store(nth, Ordering::SeqCst);
        written(nth)
    }

    /// How often it was asked so far.
    pub fn asked(&self) -> usize {
        self.noted.lock().unwrap().len()
    }

    /// Whether an agent, asking for the first time since the first `from` with
    /// anything said before, went on with a conversation it had.
    pub fn went_on(&self, from: usize) -> bool {
        self.since(from).iter().any(|line| line.rsplit_once(" | answered before: ").is_some_and(|(_, n)| n != "0"))
    }

    /// Each time since the first `from`: what for, with which key, and what the
    /// command before it came to.
    pub fn since(&self, from: usize) -> Vec<String> {
        self.noted.lock().unwrap()[from..].to_vec()
    }
}

async fn serve(noted: Arc<Mutex<Vec<String>>>, armed: Arc<AtomicUsize>) -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let (noted, armed) = (noted.clone(), armed.clone());
            tokio::spawn(async move {
                let (mut raw, mut buf) = (Vec::new(), [0u8; 16 * 1024]);
                let (head, body) = loop {
                    let Ok(n @ 1..) = stream.read(&mut buf).await else { return };
                    raw.extend(&buf[..n]);
                    let Some(end) = raw.windows(4).position(|w| w == b"\r\n\r\n") else { continue };
                    let head = String::from_utf8_lossy(&raw[..end]).into_owned();
                    let of = |name: &str| head.lines().find_map(|line| line.split_once(':').filter(|(key, _)| key.eq_ignore_ascii_case(name)).map(|(_, value)| value.trim().to_owned()));
                    let rest = &raw[end + 4..];
                    if let Some(length) = of("content-length").and_then(|n| n.parse::<usize>().ok()) {
                        if rest.len() >= length {
                            break (head, rest[..length].to_vec());
                        }
                    } else if of("transfer-encoding").is_some() {
                        if let Some(body) = unchunked(rest) {
                            break (head, body);
                        }
                    } else {
                        break (head, Vec::new());
                    }
                };
                let line = head.lines().next().unwrap_or_default().to_owned();
                let key = head.lines().find(|line| line.to_ascii_lowercase().starts_with("authorization:") || line.to_ascii_lowercase().starts_with("x-api-key:")).unwrap_or_default().to_owned();
                let asked: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
                let nth = {
                    let mut noted = noted.lock().unwrap();
                    noted.push(format!("{line} | {key} | {} | answered before: {}", came_to(&asked), answered(&asked)));
                    noted.len()
                };
                let (kind, body) = answer(&line, &asked, &armed, nth);
                let _ = stream.write_all(format!("HTTP/1.1 200 OK\r\ncontent-type: {kind}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len()).as_bytes()).await;
            });
        }
    });
    address
}

/// A chunked body whole, once it all came.
fn unchunked(mut rest: &[u8]) -> Option<Vec<u8>> {
    let mut body = Vec::new();
    loop {
        let end = rest.windows(2).position(|w| w == b"\r\n")?;
        let size = usize::from_str_radix(std::str::from_utf8(&rest[..end]).ok()?.split(';').next()?.trim(), 16).ok()?;
        if size == 0 {
            return Some(body);
        }
        body.extend(rest.get(end + 2..end + 2 + size)?);
        rest = rest.get(end + 2 + size + 2..)?;
    }
}

/// What the last command came to, as an agent sends it back.
fn came_to(asked: &serde_json::Value) -> String {
    let last = |list: &serde_json::Value| list.as_array().and_then(|list| list.last()).cloned().unwrap_or_default();
    let claude = last(&asked["messages"])["content"].as_array().and_then(|parts| parts.iter().find(|part| part["type"] == "tool_result").cloned());
    let codex = Some(last(&asked["input"])).filter(|item| item["type"] == "function_call_output");
    claude.map(|result| result["content"].to_string()).or(codex.map(|result| result["output"].to_string())).unwrap_or_default()
}

/// How many answers of a model's are in what an agent sends: none in the first of
/// a conversation, and some in one it goes on with.
fn answered(asked: &serde_json::Value) -> usize {
    [&asked["messages"], &asked["input"]].into_iter().filter_map(|list| list.as_array()).flatten().filter(|item| item["role"] == "assistant").count()
}

/// `nth`: of all it was asked. No two calls have one name: a result whose
/// call was named before is not sent back by Claude Code.
fn answer(line: &str, asked: &serde_json::Value, armed: &AtomicUsize, nth: usize) -> (&'static str, String) {
    use serde_json::json;
    // Armed once: for the first who asks and can run something.
    let call = || shell(asked, "").and_then(|_| Some(armed.swap(0, Ordering::SeqCst)).filter(|turn| *turn > 0)).and_then(|turn| shell(asked, &asked_to_run(turn)));
    let events = |all: Vec<(&str, serde_json::Value)>| {
        all.into_iter()
            .map(|(name, mut data)| {
                data["type"] = name.into();
                format!("event: {name}\ndata: {data}\n\n")
            })
            .collect::<String>()
    };
    if line.contains("/messages") && !line.contains("count_tokens") {
        if asked["stream"] != true {
            return ("application/json", json!({ "id": "m", "type": "message", "role": "assistant", "model": "a-model", "content": [{ "type": "text", "text": "Done." }], "stop_reason": "end_turn", "stop_sequence": null, "usage": { "input_tokens": 1, "output_tokens": 1 } }).to_string());
        }
        let (block, delta, stop) = if let Some((name, given)) = call() {
            (json!({ "type": "tool_use", "id": format!("toolu_{nth}"), "name": name, "input": {} }), json!({ "type": "input_json_delta", "partial_json": given.to_string() }), "tool_use")
        } else {
            (json!({ "type": "text", "text": "" }), json!({ "type": "text_delta", "text": "Done." }), "end_turn")
        };
        return (
            "text/event-stream",
            events(vec![
                ("message_start", json!({ "message": { "id": "m", "type": "message", "role": "assistant", "model": "a-model", "content": [], "stop_reason": null, "stop_sequence": null, "usage": { "input_tokens": 1, "output_tokens": 1 } } })),
                ("content_block_start", json!({ "index": 0, "content_block": block })),
                ("content_block_delta", json!({ "index": 0, "delta": delta })),
                ("content_block_stop", json!({ "index": 0 })),
                ("message_delta", json!({ "delta": { "stop_reason": stop, "stop_sequence": null }, "usage": { "output_tokens": 1 } })),
                ("message_stop", json!({})),
            ]),
        );
    }
    if line.starts_with("POST") && line.contains("/responses") {
        let item = match call() {
            Some((name, arguments)) => json!({ "type": "function_call", "id": format!("fc_{nth}"), "call_id": format!("call_{nth}"), "name": name, "arguments": arguments.to_string(), "status": "completed" }),
            None => json!({ "type": "message", "id": "m_1", "role": "assistant", "status": "completed", "content": [{ "type": "output_text", "text": "Done.", "annotations": [] }] }),
        };
        let whole = |status: &str, output: serde_json::Value| json!({ "response": { "id": "r_1", "object": "response", "status": status, "model": "a-model", "output": output, "usage": { "input_tokens": 1, "input_tokens_details": { "cached_tokens": 0 }, "output_tokens": 1, "output_tokens_details": { "reasoning_tokens": 0 }, "total_tokens": 2 } } });
        return (
            "text/event-stream",
            events(vec![
                ("response.created", whole("in_progress", json!([]))),
                ("response.output_item.added", json!({ "output_index": 0, "item": item })),
                ("response.output_item.done", json!({ "output_index": 0, "item": item })),
                ("response.completed", whole("completed", json!([item]))),
            ]),
        );
    }
    ("application/json", json!({ "data": [], "models": [], "input_tokens": 1 }).to_string())
}
