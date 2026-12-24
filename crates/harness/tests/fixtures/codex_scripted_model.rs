//! A scripted model on loopback for the real Codex (no account, no spend):
//! it calls one tool a request, then answers.

use std::path::Path;
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};

/// What an `apply_patch` step does, unless it has a patch of its own.
pub const PATCH: &str = "*** Begin Patch\n*** Add File: patched.txt\n+hi\n*** End Patch\n";

/// A Codex home whose model is the one listening on `port`, `SCRIPTED_KEY`
/// its key, with `features` (TOML lines) on besides Code Mode's host.
pub fn write_config(home: &Path, port: u16, features: &str) {
    std::fs::write(
        home.join("config.toml"),
        format!(
            "model_provider = \"scripted\"\n\n[features]\ncode_mode_host = true\n{features}\n[model_providers.scripted]\nname = \"scripted\"\nbase_url = \"http://127.0.0.1:{port}/v1\"\nwire_api = \"responses\"\nenv_key = \"SCRIPTED_KEY\"\nsupports_websockets = false\n"
        ),
    )
    .unwrap();
}

/// The step as the model calls it: a Code Mode script, or the tool itself.
fn call_item(n: usize, code_mode: bool, tool: &str, arg: &Value) -> Value {
    let (name, input) = match (code_mode, tool) {
        (true, _) => ("exec", format!("text(await tools.{tool}({arg}));")),
        (false, "apply_patch") => ("apply_patch", arg.as_str().expect("a patch").to_owned()),
        (false, _) => {
            return json!({ "type": "function_call", "id": format!("fc_{n}"), "call_id": format!("call_{n}"), "name": tool, "arguments": arg.to_string() });
        }
    };
    json!({ "type": "custom_tool_call", "id": format!("ctc_{n}"), "call_id": format!("call_{n}"), "name": name, "input": input })
}

/// One HTTP request: its method and body.
async fn read_request(stream: &mut BufReader<TcpStream>) -> Option<(String, Vec<u8>)> {
    let mut first = String::new();
    if stream.read_line(&mut first).await.ok()? == 0 {
        return None;
    }
    let mut length = 0;
    loop {
        let mut line = String::new();
        stream.read_line(&mut line).await.ok()?;
        let line = line.trim().to_ascii_lowercase();
        if line.is_empty() {
            break;
        }
        assert!(
            !line.starts_with("content-encoding"),
            "a compressed request: {line}"
        );
        if let Some(value) = line.strip_prefix("content-length:") {
            length = value.trim().parse().ok()?;
        }
    }
    let mut body = vec![0; length];
    stream.read_exact(&mut body).await.ok()?;
    Some((first.split(' ').next()?.to_owned(), body))
}

/// The scripted model: every request of the turn's kept, each answered with
/// the next step, then with a message.
pub async fn serve(
    listener: TcpListener,
    steps: Vec<(&'static str, Value)>,
    code_mode: bool,
    seen: Arc<Mutex<Vec<Value>>>,
) {
    let steps = Arc::new(steps);
    while let Ok((stream, _)) = listener.accept().await {
        let (seen, steps) = (seen.clone(), steps.clone());
        tokio::spawn(async move {
            let mut stream = BufReader::new(stream);
            while let Some((method, body)) = read_request(&mut stream).await {
                if method != "POST" {
                    let _ = stream
                        .write_all(b"HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\n\r\n")
                        .await;
                    continue;
                }
                let n = {
                    let mut seen = seen.lock().unwrap();
                    seen.push(serde_json::from_slice(&body).expect("a JSON request"));
                    seen.len() - 1
                };
                let item = match steps.get(n) {
                    Some((tool, arg)) => call_item(n, code_mode, tool, arg),
                    None => {
                        json!({ "type": "message", "id": "msg_1", "role": "assistant", "content": [{ "type": "output_text", "text": "Done." }] })
                    }
                };
                let id = format!("resp_{n}");
                let events = [
                    json!({ "type": "response.created", "response": { "id": id } }),
                    json!({ "type": "response.output_item.done", "output_index": 0, "item": item }),
                    json!({ "type": "response.completed", "response": { "id": id, "usage": { "input_tokens": 1, "input_tokens_details": null, "output_tokens": 1, "output_tokens_details": null, "total_tokens": 2 } } }),
                ];
                let out: String = events
                    .iter()
                    .map(|e| format!("event: {}\ndata: {e}\n\n", e["type"].as_str().unwrap()))
                    .collect();
                let head = format!(
                    "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-length: {}\r\n\r\n",
                    out.len()
                );
                if stream
                    .write_all(format!("{head}{out}").as_bytes())
                    .await
                    .is_err()
                {
                    return;
                }
            }
        });
    }
}

/// What the model was given for its call `n`, as text.
pub fn output_of(seen: &[Value], n: usize) -> String {
    let id = format!("call_{n}");
    seen.last()
        .and_then(|request| request["input"].as_array())
        .into_iter()
        .flatten()
        .find(|item| {
            item["call_id"] == id.as_str()
                && item["type"]
                    .as_str()
                    .is_some_and(|t| t.ends_with("_output"))
        })
        .map(|item| item["output"].to_string())
        .unwrap_or_else(|| panic!("no output of {id}"))
}
