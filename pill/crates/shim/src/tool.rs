//! `pill-tool`: an integration, run from a shell (a cloud sandbox's, a
//! remote machine's) through the hub, on the machine that keeps it.
//!
//! ```text
//! pill-tool <integration> [--profile P] [--timeout S] [--] <args...>
//! pill-tool --list [words...]
//! ```
//!
//! It is the same program as `pill-shim` (called `pill-tool`, or
//! `pill-shim tool ...`). It speaks to the thread's own tool server, the
//! one its harness is given (`PILL_TOOLS_AT`, `PILL_TOOLS_KEY`: the key
//! only ever in the environment, never an argument `ps` would show), as an
//! MCP client: `integration_exec` (`integration_catalog` for `--list`),
//! held by the hub to the thread's access like any call of the thread's.
//! What the program printed comes back on stdout and stderr, and its exit
//! code is this one's. Nothing runs here: no credential is on this machine.

use std::io::{BufRead, BufReader, Write};
use std::net::TcpStream;
use std::time::Duration;

use serde_json::{json, Value};

/// Where the thread's tool server is.
pub const ADDRESS_VAR: &str = "PILL_TOOLS_AT";
/// The thread's key at it.
pub const KEY_VAR: &str = "PILL_TOOLS_KEY";
pub const USAGE: &str = "pill-tool <integration> [--profile P] [--timeout S] [--] <args...>\n       pill-tool --list [words...]";
/// How an error for a tool the server does not know begins.
const UNKNOWN_TOOL: &str = "unknown tool: ";
/// How long the hub has past a run's own timeout.
const GRACE: Duration = Duration::from_secs(60);
const DEFAULT_TIMEOUT_S: u64 = 120;

/// What was asked on the command line.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Asked {
    Run { integration: String, profile: Option<String>, timeout_s: Option<u64>, args: Vec<String> },
    List { query: Vec<String> },
    Help,
}

/// Reads the command line (after the program's name).
pub fn parse(args: &[String]) -> Result<Asked, String> {
    let mut it = args.iter();
    let Some(first) = it.next() else { return Ok(Asked::Help) };
    match first.as_str() {
        "-h" | "--help" => return Ok(Asked::Help),
        "--list" | "-l" => return Ok(Asked::List { query: it.cloned().collect() }),
        other if other.starts_with('-') => return Err(format!("name the integration first, then its options: {other}")),
        _ => {}
    }
    let integration = first.clone();
    let (mut profile, mut timeout_s, mut rest) = (None, None, Vec::new());
    while let Some(arg) = it.next() {
        match arg.as_str() {
            "--profile" => profile = Some(it.next().ok_or("--profile needs a value")?.clone()),
            "--timeout" => timeout_s = Some(it.next().ok_or("--timeout needs a value")?.parse::<u64>().map_err(|_| "--timeout takes seconds")?),
            "--" => {
                rest.extend(it.by_ref().cloned());
                break;
            }
            _ => {
                // The first word of the program's own ends pill-tool's options.
                rest.push(arg.clone());
                rest.extend(it.by_ref().cloned());
                break;
            }
        }
    }
    Ok(Asked::Run { integration, profile, timeout_s, args: rest })
}

/// The tool and its arguments a request calls.
pub fn call_of(asked: &Asked) -> Option<(&'static str, Value)> {
    match asked {
        Asked::Run { integration, profile, timeout_s, args } => {
            let mut arguments = json!({ "integration": integration, "args": args });
            if let Some(profile) = profile {
                arguments["profile"] = json!(profile);
            }
            if let Some(secs) = timeout_s {
                arguments["timeout_s"] = json!(secs);
            }
            Some(("integration_exec", arguments))
        }
        Asked::List { query } if query.is_empty() => Some(("integration_catalog", json!({}))),
        Asked::List { query } => Some(("integration_catalog", json!({ "query": query.join(" ") }))),
        Asked::Help => None,
    }
}

/// The text of an MCP `tools/call` result, and whether it is an error.
pub fn result_text(result: &Value) -> (String, bool) {
    let text = result
        .get("content")
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(|item| item.get("text").and_then(Value::as_str)).collect::<Vec<_>>().join("\n"))
        .unwrap_or_default();
    (text, result.get("isError").and_then(Value::as_bool).unwrap_or(false))
}

/// What a run's answer says: stdout, stderr and the exit code to exit with
/// (1 for one ended by a signal).
pub fn run_output(text: &str) -> Result<(String, String, i32), String> {
    let answer: Value = serde_json::from_str(text).map_err(|_| format!("the hub answered something else: {text}"))?;
    let out = answer.get("stdout").and_then(Value::as_str).unwrap_or_default().to_owned();
    let err = answer.get("stderr").and_then(Value::as_str).unwrap_or_default().to_owned();
    let code = answer.get("exit_code").and_then(Value::as_i64).map_or(1, |c| i32::try_from(c).unwrap_or(1));
    Ok((out, err, code))
}

/// One MCP session with the thread's tool server.
pub struct Session {
    writer: TcpStream,
    reader: BufReader<TcpStream>,
    next: u64,
}

impl Session {
    /// Connects, shows the key, and initializes.
    pub fn open(address: &str, key: &str, wait: Duration) -> Result<Session, String> {
        let stream = TcpStream::connect(address).map_err(|err| format!("the tool server at {address}: {err}"))?;
        let _ = stream.set_nodelay(true);
        stream.set_read_timeout(Some(wait)).map_err(|err| err.to_string())?;
        let reader = BufReader::new(stream.try_clone().map_err(|err| err.to_string())?);
        let mut session = Session { writer: stream, reader, next: 1 };
        session.line(&json!({ "key": key }))?;
        session.request("initialize", json!({ "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "pill-tool", "version": crate::VERSION } }))?;
        session.line(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }))?;
        Ok(session)
    }

    fn line(&mut self, message: &Value) -> Result<(), String> {
        let mut text = message.to_string();
        text.push('\n');
        self.writer.write_all(text.as_bytes()).and_then(|()| self.writer.flush()).map_err(|err| format!("the tool server went away: {err}"))
    }

    /// A request and its answer's `result`, or its error.
    pub fn request(&mut self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next;
        self.next += 1;
        self.line(&json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }))?;
        loop {
            let mut text = String::new();
            let read = self.reader.read_line(&mut text).map_err(|err| format!("the tool server did not answer: {err}"))?;
            if read == 0 {
                return Err("the tool server closed the line".into());
            }
            let Ok(message) = serde_json::from_str::<Value>(text.trim()) else { continue };
            if message.get("id").and_then(Value::as_u64) != Some(id) {
                continue;
            }
            if let Some(error) = message.get("error") {
                let said = error.get("message").and_then(Value::as_str).unwrap_or("the call failed");
                // A tool the server does not know (JSON-RPC's method not
                // found, or invalid params naming an unknown tool).
                let unknown = error.get("code").and_then(Value::as_i64) == Some(-32601) || said.to_ascii_lowercase().contains("unknown tool");
                return Err(if unknown { format!("{UNKNOWN_TOOL}{said}") } else { said.to_owned() });
            }
            return Ok(message.get("result").cloned().unwrap_or(Value::Null));
        }
    }

    /// A tool's call: directly, or through `tool_run` only when the
    /// server does not know the tool by its own name (a JSON-RPC error
    /// saying so). A refusal from the hub is the answer, never retried.
    pub fn call(&mut self, tool: &str, arguments: Value) -> Result<(String, bool), String> {
        match self.request("tools/call", json!({ "name": tool, "arguments": arguments })) {
            Ok(result) => Ok(result_text(&result)),
            Err(why) if why.starts_with(UNKNOWN_TOOL) => {
                let result = self.request("tools/call", json!({ "name": "tool_run", "arguments": { "name": tool, "args": arguments } }))?;
                Ok(result_text(&result))
            }
            Err(why) => Err(why),
        }
    }
}

/// The program. Returns its exit code.
pub fn main(args: &[String]) -> i32 {
    let asked = match parse(args) {
        Ok(asked) => asked,
        Err(why) => {
            eprintln!("pill-tool: {why}\nusage: {USAGE}");
            return 2;
        }
    };
    let Some((tool, arguments)) = call_of(&asked) else {
        let _ = writeln!(std::io::stdout().lock(), "usage: {USAGE}");
        return 0;
    };
    let (Ok(address), Ok(key)) = (std::env::var(ADDRESS_VAR), std::env::var(KEY_VAR)) else {
        eprintln!("pill-tool: {ADDRESS_VAR} and {KEY_VAR} are not set: run it where a thread's harness runs");
        return 2;
    };
    let timeout = match &asked {
        Asked::Run { timeout_s, .. } => Duration::from_secs(timeout_s.unwrap_or(DEFAULT_TIMEOUT_S).clamp(1, 600)) + GRACE,
        _ => GRACE,
    };
    let answered = Session::open(&address, &key, timeout).and_then(|mut session| session.call(tool, arguments));
    let (text, error) = match answered {
        Ok(answered) => answered,
        Err(why) => {
            eprintln!("pill-tool: {why}");
            return 1;
        }
    };
    if error {
        eprintln!("pill-tool: {text}");
        return 1;
    }
    match asked {
        Asked::Run { .. } => match run_output(&text) {
            Ok((out, err, code)) => {
                // A reader that went away (`| head`) is no reason to panic.
                let _ = std::io::stdout().lock().write_all(out.as_bytes()).and_then(|()| std::io::stdout().flush());
                let _ = std::io::stderr().lock().write_all(err.as_bytes());
                code
            }
            Err(why) => {
                eprintln!("pill-tool: {why}");
                1
            }
        },
        _ => {
            let _ = writeln!(std::io::stdout().lock(), "{text}");
            0
        }
    }
}

/// Whether a program called this is `pill-tool`.
pub fn called_as_tool(argv0: &std::ffi::OsStr) -> bool {
    // Any case: Windows names it `pill-tool.exe`, `PILL-TOOL.EXE` alike.
    std::path::Path::new(argv0).file_name().is_some_and(|name| name.to_string_lossy().to_ascii_lowercase().starts_with("pill-tool"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    fn v(words: &[&str]) -> Vec<String> {
        words.iter().map(|w| (*w).to_owned()).collect()
    }

    #[test]
    fn the_command_line_reads_as_one_call() {
        assert_eq!(
            parse(&v(&["github", "--profile", "work", "pr", "list", "--profile", "x"])).unwrap(),
            Asked::Run { integration: "github".into(), profile: Some("work".into()), timeout_s: None, args: v(&["pr", "list", "--profile", "x"]) },
            "the program's own words, its flags too, are its own"
        );
        assert_eq!(parse(&v(&["aws", "--timeout", "30", "--", "--version"])).unwrap(), Asked::Run { integration: "aws".into(), profile: None, timeout_s: Some(30), args: v(&["--version"]) });
        assert_eq!(parse(&v(&["--list", "cloud"])).unwrap(), Asked::List { query: v(&["cloud"]) });
        assert_eq!(parse(&[]).unwrap(), Asked::Help);
        assert!(parse(&v(&["--profile", "x"])).is_err());
        let (tool, arguments) = call_of(&parse(&v(&["github", "pr", "list"])).unwrap()).unwrap();
        assert_eq!((tool, arguments), ("integration_exec", json!({ "integration": "github", "args": ["pr", "list"] })));
        assert!(called_as_tool(std::ffi::OsStr::new("/usr/local/bin/pill-tool")) && !called_as_tool(std::ffi::OsStr::new("pill-shim")));
        // Windows' names, in any case.
        assert!(called_as_tool(std::ffi::OsStr::new("pill-tool.exe")) && called_as_tool(std::ffi::OsStr::new("PILL-TOOL.EXE")));
        assert!(!called_as_tool(std::ffi::OsStr::new("PILL-SHIM.EXE")));
    }

    #[test]
    fn a_run_is_asked_of_the_tool_server_and_its_output_comes_back() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap().to_string();
        let server = std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut writer = stream;
            let mut seen = Vec::new();
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap() == 0 {
                    break;
                }
                let message: Value = serde_json::from_str(line.trim()).unwrap();
                seen.push(message.clone());
                let Some(id) = message.get("id").cloned() else { continue };
                if message["method"] == "tools/call" && message["params"]["name"] == "integration_exec" {
                    writeln!(writer, "{}", json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": "Unknown tool: integration_exec" } })).unwrap();
                    continue;
                }
                let result = match message["method"].as_str() {
                    Some("initialize") => json!({ "protocolVersion": "2025-06-18" }),
                    Some("tools/call") => {
                        let ran = json!({ "stdout": "#1 a pull request\n", "stderr": "", "exit_code": 3 });
                        json!({ "content": [{ "type": "text", "text": ran.to_string() }] })
                    }
                    _ => json!({}),
                };
                writeln!(writer, "{}", json!({ "jsonrpc": "2.0", "id": id, "result": result })).unwrap();
                if message["params"]["name"] == "tool_run" {
                    break;
                }
            }
            seen
        });
        let mut session = Session::open(&address, "tk_thread", Duration::from_secs(5)).unwrap();
        let (text, error) = session.call("integration_exec", json!({ "integration": "github", "args": ["pr", "list"] })).unwrap();
        assert!(!error);
        assert_eq!(run_output(&text).unwrap(), ("#1 a pull request\n".to_owned(), String::new(), 3));
        drop(session);
        let seen = server.join().unwrap();
        assert_eq!(seen[0], json!({ "key": "tk_thread" }), "the key first, as the relay shows it");
        assert_eq!(seen.last().unwrap()["params"]["arguments"], json!({ "name": "integration_exec", "args": { "integration": "github", "args": ["pr", "list"] } }));
    }

    #[test]
    fn a_refusal_is_the_answer_and_never_retried_through_tool_run() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap().to_string();
        let server = std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut writer = stream;
            let mut calls = 0;
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap() == 0 {
                    break;
                }
                let message: Value = serde_json::from_str(line.trim()).unwrap();
                let Some(id) = message.get("id").cloned() else { continue };
                let result = if message["method"] == "tools/call" {
                    calls += 1;
                    json!({ "content": [{ "type": "text", "text": "`integration_exec`: this thread may not use github here; `tool_run` will not help" }], "isError": true })
                } else {
                    json!({})
                };
                writeln!(writer, "{}", json!({ "jsonrpc": "2.0", "id": id, "result": result })).unwrap();
            }
            calls
        });
        let mut session = Session::open(&address, "tk", Duration::from_secs(5)).unwrap();
        let (text, error) = session.call("integration_exec", json!({})).unwrap();
        assert!(error && text.contains("may not use"));
        drop(session);
        assert_eq!(server.join().unwrap(), 1, "one call, no retry");
    }
}
