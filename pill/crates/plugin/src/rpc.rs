//! One plugin process and the JSON-RPC line to it: calls with an answer,
//! notifications from it, and its standard error kept as its log.

use std::collections::{HashMap, VecDeque};
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{mpsc, oneshot};

use crate::protocol::RpcError;

/// The most lines of a plugin's log kept.
const LOG_LINES: usize = 200;
/// The longest line read from a plugin.
const LINE_MOST: usize = 32 << 20;

/// A notification the plugin sent.
#[derive(Clone, Debug, PartialEq)]
pub struct Note {
    pub method: String,
    pub params: Value,
}

type Waiting = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, RpcError>>>>>;

fn locked<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// How a plugin is started.
pub struct Spawn<'a> {
    pub program: &'a Path,
    pub args: &'a [String],
    /// Its working folder: the package's.
    pub cwd: &'a Path,
    /// Its whole environment: nothing of the host's is passed but these.
    pub env: Vec<(String, String)>,
}

pub struct Process {
    child: Mutex<Option<Child>>,
    /// Its exit status once it was waited for.
    status: Mutex<Option<i32>>,
    stdin: tokio::sync::Mutex<Option<ChildStdin>>,
    waiting: Waiting,
    next: AtomicU64,
    log: Arc<Mutex<VecDeque<String>>>,
    /// Set when its output closed: the process is gone or going.
    gone: Arc<tokio::sync::watch::Sender<bool>>,
}

impl Process {
    /// Starts it. Its notifications arrive on the receiver, in order.
    pub fn start(spawn: Spawn<'_>) -> Result<(Arc<Process>, mpsc::UnboundedReceiver<Note>), String> {
        let mut command = Command::new(spawn.program);
        command
            .args(spawn.args)
            .current_dir(spawn.cwd)
            .env_clear()
            .envs(spawn.env.iter().map(|(key, value)| (key.as_str(), value.as_str())))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let mut child = command.spawn().map_err(|err| format!("{} could not start: {err}", spawn.program.display()))?;
        let stdin = child.stdin.take();
        let stdout = child.stdout.take().ok_or("no output")?;
        let stderr = child.stderr.take().ok_or("no error output")?;
        let (notes, notified) = mpsc::unbounded_channel();
        let (gone, _) = tokio::sync::watch::channel(false);
        let process = Arc::new(Process {
            child: Mutex::new(Some(child)),
            status: Mutex::new(None),
            stdin: tokio::sync::Mutex::new(stdin),
            waiting: Arc::default(),
            next: AtomicU64::new(1),
            log: Arc::default(),
            gone: Arc::new(gone),
        });
        let (waiting, log, gone) = (process.waiting.clone(), process.log.clone(), process.gone.clone());
        tokio::spawn(async move {
            let mut lines = BufReader::with_capacity(64 << 10, stdout);
            let mut line = Vec::new();
            loop {
                line.clear();
                match read_line(&mut lines, &mut line).await {
                    Ok(true) => {}
                    _ => break,
                }
                let Ok(message) = serde_json::from_slice::<Value>(&line) else {
                    push(&log, format!("(not JSON on its output) {}", String::from_utf8_lossy(&line).chars().take(200).collect::<String>()));
                    continue;
                };
                if let Some(method) = message.get("method").and_then(Value::as_str) {
                    if message.get("id").is_none() {
                        let _ = notes.send(Note { method: method.to_owned(), params: message.get("params").cloned().unwrap_or(Value::Null) });
                    } else {
                        push(&log, format!("(it called the host's `{method}`, which takes no calls)"));
                    }
                    continue;
                }
                let Some(id) = message.get("id").and_then(Value::as_u64) else { continue };
                let answer = match message.get("error") {
                    Some(error) => Err(serde_json::from_value::<RpcError>(error.clone()).unwrap_or_else(|_| RpcError::new(-32603, error.to_string()))),
                    None => Ok(message.get("result").cloned().unwrap_or(Value::Null)),
                };
                if let Some(waiter) = locked(&waiting).remove(&id) {
                    let _ = waiter.send(answer);
                }
            }
            // Gone: every call still waiting is answered.
            for (_, waiter) in locked(&waiting).drain() {
                let _ = waiter.send(Err(RpcError::new(-32000, "the plugin's process ended")));
            }
            gone.send_replace(true);
        });
        let log = process.log.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                push(&log, line);
            }
        });
        Ok((process, notified))
    }

    /// A call and its answer, or an error when it takes longer than `within`.
    pub async fn call(&self, method: &str, params: Value, within: Duration) -> Result<Value, RpcError> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (done, wait) = oneshot::channel();
        locked(&self.waiting).insert(id, done);
        let line = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        if let Err(err) = self.write(&line).await {
            locked(&self.waiting).remove(&id);
            return Err(RpcError::new(-32000, err));
        }
        match tokio::time::timeout(within, wait).await {
            Ok(Ok(answer)) => answer,
            Ok(Err(_)) => Err(RpcError::new(-32000, "the plugin's process ended")),
            Err(_) => {
                locked(&self.waiting).remove(&id);
                Err(RpcError::new(-32001, format!("`{method}` had no answer within {} s", within.as_secs())))
            }
        }
    }

    async fn write(&self, message: &Value) -> Result<(), String> {
        // U+2028 and U+2029 escaped: a plugin made from the old template
        // splits its input with node:readline, which ends a line at each.
        let text = pill_proto::json_line::line(message).map_err(|err| err.to_string())?;
        let mut stdin = self.stdin.lock().await;
        let Some(pipe) = stdin.as_mut() else { return Err("the plugin's input is closed".into()) };
        pipe.write_all(&text).await.map_err(|err| format!("the plugin's input: {err}"))?;
        pipe.flush().await.map_err(|err| format!("the plugin's input: {err}"))
    }

    /// Whether its output has closed.
    pub fn is_gone(&self) -> bool {
        *self.gone.borrow()
    }

    /// Waits until its output closes.
    pub async fn gone(&self) {
        let mut watch = self.gone.subscribe();
        while !*watch.borrow_and_update() {
            if watch.changed().await.is_err() {
                return;
            }
        }
    }

    /// Asks it to stop, then ends it if it has not within `within`.
    /// Whether it ended by itself.
    pub async fn stop(&self, within: Duration) -> bool {
        let _ = tokio::time::timeout(within, self.call(crate::protocol::method::STOP, json!({}), within)).await;
        *self.stdin.lock().await = None;
        let child = locked(&self.child).take();
        let Some(mut child) = child else { return true };
        match tokio::time::timeout(within, child.wait()).await {
            Ok(Ok(status)) => {
                *locked(&self.status) = Some(status.code().unwrap_or(-1));
                true
            }
            _ => {
                let _ = child.start_kill();
                if let Ok(Ok(status)) = tokio::time::timeout(within, child.wait()).await {
                    *locked(&self.status) = Some(status.code().unwrap_or(-1));
                }
                false
            }
        }
    }

    pub fn kill(&self) {
        if let Some(child) = locked(&self.child).as_mut() {
            let _ = child.start_kill();
        }
    }

    /// Its exit status, once it has one.
    pub fn exited(&self) -> Option<i32> {
        if let Some(status) = *locked(&self.status) {
            return Some(status);
        }
        locked(&self.child).as_mut().and_then(|child| child.try_wait().ok().flatten()).map(|status| status.code().unwrap_or(-1))
    }

    /// The last lines of its log.
    pub fn log(&self) -> Vec<String> {
        locked(&self.log).iter().cloned().collect()
    }
}

fn push(log: &Mutex<VecDeque<String>>, line: String) {
    let mut log = locked(log);
    if log.len() >= LOG_LINES {
        log.pop_front();
    }
    log.push_back(line);
}

/// One line, without its end; false at the end of the output. A line
/// longer than the most is cut.
async fn read_line<R: tokio::io::AsyncBufRead + Unpin>(reader: &mut R, line: &mut Vec<u8>) -> std::io::Result<bool> {
    loop {
        let buffer = reader.fill_buf().await?;
        if buffer.is_empty() {
            return Ok(!line.is_empty());
        }
        match buffer.iter().position(|byte| *byte == b'\n') {
            Some(at) => {
                if line.len() < LINE_MOST {
                    line.extend_from_slice(&buffer[..at]);
                }
                reader.consume(at + 1);
                if line.last() == Some(&b'\r') {
                    line.pop();
                }
                return Ok(true);
            }
            None => {
                let n = buffer.len();
                if line.len() < LINE_MOST {
                    line.extend_from_slice(buffer);
                }
                reader.consume(n);
            }
        }
    }
}
