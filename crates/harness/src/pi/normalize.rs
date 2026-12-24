use serde_json::Value;
use std::collections::HashMap;
use zeron_proto::{AgentEvent, DoneStatus, ToolCall, ToolDiff, ToolResultImage};

/// A tool a Code Mode script (`codemode`) called: the call it runs under,
/// its name and arguments, and whether its end was said yet. Said once
/// each, however Pi tells of it (its own `tool_execution_start`/`_end`
/// carrying `parentToolCallId`, or the parent's `tool_execution_update`
/// listing it in `partialResult.details.calls`).
struct Nested {
    parent: String,
    name: String,
    args: Value,
    ended: bool,
}

#[derive(Default)]
pub(super) struct Normalizer {
    text: HashMap<usize, String>,
    thinking: HashMap<usize, String>,
    tools: HashMap<String, (String, Value)>,
    /// The calls Code Mode scripts made this turn, by their ids ([`Nested`]).
    nested: HashMap<String, Nested>,
    pub error: Option<String>,
    pub aborted: bool,
    pub window: Option<u64>,
    /// MCP tools registered by their bare names (mcp.mjs `eagerUnprefixed`),
    /// each with its server: a call of one is shown as that server's tool.
    pub bare: HashMap<String, String>,
}

/// Pi's own tools: never an MCP tool's bare name (mcp.mjs
/// `PI_BUILTIN_TOOL_NAMES` keeps the prefix on these).
const PI_BUILTIN_TOOL_NAMES: [&str; 7] = ["bash", "read", "write", "edit", "grep", "find", "ls"];

/// The MCP tools the bridge registers by their bare names, by name, each
/// with its server: those a server names in `PI_MCP_EAGER_TOOLS` (comma
/// separated) when it asks `PI_MCP_EAGER_UNPREFIXED=1`, never one of Pi's
/// own names. The first server to name a tool keeps it.
pub(super) fn bare_tools<'a>(servers: impl IntoIterator<Item = &'a zeron_proto::McpServer>) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for server in servers {
        if server.env.get("PI_MCP_EAGER_UNPREFIXED").map(String::as_str) != Some("1") {
            continue;
        }
        let names = server.env.get("PI_MCP_EAGER_TOOLS").map(String::as_str).unwrap_or_default();
        for name in names.split(',').map(str::trim).filter(|name| !name.is_empty() && !PI_BUILTIN_TOOL_NAMES.contains(name)) {
            out.entry(name.to_owned()).or_insert_with(|| server.name.clone());
        }
    }
    out
}

impl Normalizer {
    /// A normalizer that shows `bare` (a tool's bare name, with its server)
    /// as that server's MCP tools ([`bare_tools`]).
    pub fn with_bare(bare: HashMap<String, String>) -> Normalizer {
        Normalizer { bare, ..Normalizer::default() }
    }
    pub fn reset(&mut self) {
        self.error = None;
        self.aborted = false;
        self.text.clear();
        self.thinking.clear();
        self.nested.clear();
    }
    pub fn status(&self) -> DoneStatus {
        if self.aborted {
            DoneStatus::Interrupted
        } else if self.error.is_some() {
            DoneStatus::Errored
        } else {
            DoneStatus::Completed
        }
    }
    pub fn map(&mut self, frame: &Value) -> Vec<AgentEvent> {
        let mut events = Vec::new();
        match string(frame, "type") {
            "message_start" if frame["message"]["role"] == "assistant" => {
                self.text.clear();
                self.thinking.clear();
            }
            "message_update" => {
                let update = &frame["assistantMessageEvent"];
                let index = update["contentIndex"].as_u64().unwrap_or(0) as usize;
                let delta = string(update, "delta");
                match string(update, "type") {
                    "text_delta" => {
                        self.text.entry(index).or_default().push_str(delta);
                        events.push(AgentEvent::TextDelta { text: delta.into() });
                    }
                    "thinking_delta" => {
                        self.thinking.entry(index).or_default().push_str(delta);
                        events.push(AgentEvent::ReasoningDelta { text: delta.into() });
                    }
                    _ => {}
                }
            }
            "message_end" if frame["message"]["role"] == "assistant" => {
                let message = &frame["message"];
                self.error = (message["stopReason"] == "error").then(|| {
                    message["errorMessage"]
                        .as_str()
                        .unwrap_or("Pi provider failed")
                        .to_owned()
                });
                self.aborted = message["stopReason"] == "aborted";
                if let Some(content) = message["content"].as_array() {
                    for (index, part) in content.iter().enumerate() {
                        let (cache, value, reasoning) = match string(part, "type") {
                            "text" => (&mut self.text, string(part, "text"), false),
                            "thinking" => (&mut self.thinking, string(part, "thinking"), true),
                            _ => continue,
                        };
                        let previous = cache.entry(index).or_default();
                        if let Some(suffix) = value
                            .strip_prefix(previous.as_str())
                            .filter(|s| !s.is_empty())
                        {
                            events.push(if reasoning {
                                AgentEvent::ReasoningDelta {
                                    text: suffix.into(),
                                }
                            } else {
                                AgentEvent::TextDelta {
                                    text: suffix.into(),
                                }
                            });
                        }
                        *previous = value.into();
                    }
                }
                let usage = &message["usage"];
                if usage.is_object() {
                    let n = |key| usage[key].as_u64().unwrap_or(0);
                    let input = n("input") + n("cacheRead") + n("cacheWrite");
                    // Pi's `input` leaves out what the cache served and
                    // took, and its `output` holds the reasoning.
                    let some = |key| usage[key].as_u64().filter(|count| *count > 0);
                    events.push(AgentEvent::Usage {
                        input_tokens: n("input"),
                        output_tokens: n("output"),
                        cache_read_tokens: some("cacheRead"),
                        cache_write_tokens: some("cacheWrite"),
                        reasoning_tokens: some("reasoning").map(|reasoning| reasoning.min(n("output"))),
                    });
                    events.push(AgentEvent::ContextUsage {
                        tokens: Some(input + n("output")),
                        window: self.window,
                    });
                }
            }
            // A call a Code Mode script made: under the script's call, never
            // one of the turn's own (a duplicate row beside the script).
            "tool_execution_start" if !parent_of(frame).is_empty() => {
                let parent = parent_of(frame).to_owned();
                let id = string(frame, "toolCallId").to_owned();
                self.nested_start(&parent, &id, string(frame, "toolName"), &frame["args"], &mut events);
            }
            "tool_execution_start" => {
                let id = string(frame, "toolCallId").to_owned();
                let name = string(frame, "toolName");
                if !self.tools.contains_key(&id) {
                    let args = frame["args"].clone();
                    let call = self.call_of(name, &args);
                    self.tools.insert(id.clone(), (name.into(), args));
                    events.push(AgentEvent::ToolCall { id, call });
                }
            }
            // A nested call's own progress (a tool a script called, said
            // with `parentToolCallId`): its start and end say it; nothing
            // of the script's own is in it.
            "tool_execution_update" if !parent_of(frame).is_empty() => {}
            // A Code Mode script's progress: the rows of the calls Pi makes
            // no tool call of (`models.*`), each said as it starts and as it
            // ends, live, while the script runs. A tool's row is its nested
            // call's, said by that call's own start and end
            // ([`said_by_its_row`]).
            "tool_execution_update" => {
                let parent = string(frame, "toolCallId").to_owned();
                if let (false, Some(calls)) = (parent.is_empty(), frame["partialResult"]["details"]["calls"].as_array()) {
                    for call in calls.iter().filter(|call| said_by_its_row(&parent, string(call, "id"))) {
                        self.nested_progress(&parent, call, &mut events);
                    }
                }
            }
            "tool_execution_end" if !parent_of(frame).is_empty() => {
                let parent = parent_of(frame).to_owned();
                let id = string(frame, "toolCallId").to_owned();
                if id.is_empty() || self.nested.get(&id).is_some_and(|nested| nested.ended) {
                    return events;
                }
                // Its start never came: said now, so its end has a call.
                if !self.nested.contains_key(&id) {
                    self.nested_start(&parent, &id, string(frame, "toolName"), &frame["args"], &mut events);
                }
                let info = self.nested.get_mut(&id).map(|nested| {
                    nested.ended = true;
                    (nested.name.clone(), nested.args.clone())
                });
                let result = tool_result(id, frame, info.as_ref());
                events.push(AgentEvent::Subagent { parent_tool_use_id: parent, event: Box::new(result) });
            }
            "tool_execution_end" => {
                let id = string(frame, "toolCallId").to_owned();
                let info = self.tools.remove(&id);
                // A script's calls whose end never came end with it.
                let is_error = frame["isError"].as_bool().unwrap_or(false);
                let mut open: Vec<&String> = self.nested.iter().filter(|(_, nested)| nested.parent == id && !nested.ended).map(|(child, _)| child).collect();
                open.sort();
                let open: Vec<String> = open.into_iter().cloned().collect();
                for child in open {
                    if let Some(nested) = self.nested.get_mut(&child) {
                        nested.ended = true;
                    }
                    events.push(AgentEvent::Subagent {
                        parent_tool_use_id: id.clone(),
                        event: Box::new(AgentEvent::ToolResult {
                            id: child,
                            is_error,
                            output: None,
                            diff: None,
                            preview_paths: Vec::new(),
                            image_payloads: Vec::new(),
                            exit_code: None,
                        }),
                    });
                }
                events.push(tool_result(id, frame, info.as_ref()));
            }
            // Pi sends the failed request again by itself (its errored
            // `agent_end`, then `auto_retry_start`, then the retried
            // message): what the failed attempt streamed is not the reply,
            // and would read glued to the retried one (a cut stream's
            // `PARTIAL-TRUNC`). The retried message reconciles afresh.
            "auto_retry_start" => {
                self.text.clear();
                self.thinking.clear();
                events.push(AgentEvent::AttemptReset);
            }
            "compaction_end" => {
                if let Some(tokens) = frame["result"]["estimatedTokensAfter"].as_u64() {
                    events.push(AgentEvent::ContextUsage {
                        tokens: Some(tokens),
                        window: self.window,
                    });
                }
            }
            // A throwing extension handler is the extension's failure, not
            // the turn's: the model run goes on, so it is shown, not fatal.
            "extension_error" => {
                events.push(AgentEvent::Error {
                    message: format!("Pi extension: {}", string(frame, "error")),
                });
            }
            _ => {}
        }
        events
    }

    /// The call `name` with `args` is shown as: one of a server's registered
    /// by its bare name as that server's, else as [`tool`] reads it.
    fn call_of(&self, name: &str, args: &Value) -> ToolCall {
        match self.bare.get(name) {
            Some(server) => ToolCall::Mcp { server: server.clone(), tool: name.into(), input: Some(args.clone()) },
            None => tool(name, args),
        }
    }

    /// A Code Mode script's call `id` started, under `parent`: said once.
    fn nested_start(&mut self, parent: &str, id: &str, name: &str, args: &Value, events: &mut Vec<AgentEvent>) {
        if id.is_empty() || self.nested.contains_key(id) {
            return;
        }
        let call = self.call_of(name, args);
        self.nested.insert(id.to_owned(), Nested { parent: parent.to_owned(), name: name.to_owned(), args: args.clone(), ended: false });
        events.push(AgentEvent::Subagent {
            parent_tool_use_id: parent.to_owned(),
            event: Box::new(AgentEvent::ToolCall { id: id.to_owned(), call }),
        });
    }

    /// One call of `partialResult.details.calls` (`{id, name, args, status,
    /// durationMs, error, cost}`) of `parent`'s update: its start, if not
    /// said yet, and its end once its status says it ended, each once.
    fn nested_progress(&mut self, parent: &str, call: &Value, events: &mut Vec<AgentEvent>) {
        let id = string(call, "id");
        if id.is_empty() {
            return;
        }
        self.nested_start(parent, id, string(call, "name"), &row_args(&call["args"]), events);
        let status = string(call, "status").trim().to_ascii_lowercase();
        if matches!(status.as_str(), "" | "running" | "pending" | "started" | "queued" | "in_progress") {
            return;
        }
        let Some(nested) = self.nested.get_mut(id).filter(|nested| !nested.ended) else { return };
        nested.ended = true;
        let error = match &call["error"] {
            Value::Null | Value::Bool(false) => None,
            Value::String(text) => Some(text.trim().to_owned()).filter(|text| !text.is_empty()),
            other => other["message"].as_str().map(str::to_owned).or_else(|| Some(other.to_string())),
        };
        let is_error = error.is_some() || matches!(status.as_str(), "error" | "errored" | "failed" | "failure" | "aborted" | "cancelled");
        events.push(AgentEvent::Subagent {
            parent_tool_use_id: parent.to_owned(),
            event: Box::new(AgentEvent::ToolResult {
                id: id.to_owned(),
                is_error,
                output: error.map(|text| cap(&text, 16384)),
                diff: None,
                preview_paths: Vec::new(),
                image_payloads: Vec::new(),
                exit_code: None,
            }),
        });
    }
}

/// Whether a row `id` of Code Mode call `parent`'s
/// `partialResult.details.calls` is said from the row itself: only a call
/// Pi makes no tool call of, a `models.*` call (`<parent>/<name>/<n>`,
/// Pi 1.10's `extensions/codemode/execute.js`). A tool's row is first a
/// placeholder (`<parent>/?`, its arguments a cut preview) and then takes
/// its nested call's id (`<parent>/<n>`), whose own
/// `tool_execution_start`/`_end` (with `parentToolCallId`) say it whole:
/// said from its row as well, it would be a step twice.
fn said_by_its_row(parent: &str, id: &str) -> bool {
    let Some(rest) = id.strip_prefix(parent).and_then(|rest| rest.strip_prefix('/')) else { return false };
    let number = |part: &str| !part.is_empty() && part.chars().all(|c| c.is_ascii_digit());
    let mut parts = rest.split('/');
    match (parts.next(), parts.next(), parts.next()) {
        (Some(name), Some(n), None) => !name.is_empty() && !number(name) && number(n),
        _ => false,
    }
}

/// A row's `args` as a call's arguments: Pi gives them as a string (a JSON
/// preview of the arguments, cut short, or a `models.*` call's model),
/// read as JSON where it reads, else kept as the string it is.
fn row_args(args: &Value) -> Value {
    match args {
        Value::String(text) => serde_json::from_str(text).unwrap_or_else(|_| args.clone()),
        other => other.clone(),
    }
}

/// The Code Mode call a frame's call was made under (`parentToolCallId`),
/// empty for one of the turn's own.
fn parent_of(frame: &Value) -> &str {
    string(frame, "parentToolCallId").trim()
}

/// A `tool_execution_end` as the call's result: its text, the edit or write
/// it made (`info`: the call's name and arguments, when known), and the
/// images it returned.
fn tool_result(id: String, frame: &Value, info: Option<&(String, Value)>) -> AgentEvent {
    let result = &frame["result"];
    let output = result["content"].as_array().map(|items| {
        items
            .iter()
            .filter_map(|v| v["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n")
    });
    let diff = info.and_then(|(name, args)| {
        if frame["isError"] == true {
            return None;
        }
        match name.as_str() {
            "edit" => Some(ToolDiff {
                path: string(args, "path").into(),
                old_text: Some(cap(string(args, "oldText"), 65536)),
                new_text: cap(string(args, "newText"), 65536),
            }),
            "write" => Some(ToolDiff {
                path: string(args, "path").into(),
                old_text: None,
                new_text: cap(string(args, "content"), 65536),
            }),
            _ => None,
        }
    });
    AgentEvent::ToolResult {
        id,
        is_error: frame["isError"].as_bool().unwrap_or(false),
        output: output.map(|s| cap(&s, 16384)),
        diff,
        preview_paths: Vec::new(),
        image_payloads: images_of(&result["content"]),
        exit_code: None,
    }
}

/// The most images one result carries to the engine.
const MAX_RESULT_IMAGES: usize = 4;
/// The most base64 characters one image may hold: the engine's own cap on
/// an image ([`zeron_proto::IMAGE_MAX_BYTES`]), as Claude Code's results are
/// held to it.
const MAX_IMAGE_BASE64: usize = zeron_proto::IMAGE_MAX_BYTES.div_ceil(3) * 4;

/// The images a result's `content` holds (`{type: "image", data, mimeType}`,
/// a Code Mode script's `image()` among them), each named
/// `image-<n>.<ext>` by its type, at most [`MAX_RESULT_IMAGES`]. One whose
/// data is not standard base64 (`A-Z a-z 0-9 + / =`, whitespace taken out),
/// or is past [`MAX_IMAGE_BASE64`], is left out.
fn images_of(content: &Value) -> Vec<ToolResultImage> {
    let mut out = Vec::new();
    for item in content.as_array().into_iter().flatten() {
        if out.len() >= MAX_RESULT_IMAGES {
            break;
        }
        if string(item, "type") != "image" {
            continue;
        }
        let data: String = string(item, "data").chars().filter(|c| !c.is_ascii_whitespace()).collect();
        let base64 = |c: char| c.is_ascii_alphanumeric() || matches!(c, '+' | '/' | '=');
        if data.is_empty() || data.len() > MAX_IMAGE_BASE64 || !data.chars().all(base64) {
            continue;
        }
        let ext = match string(item, "mimeType").trim().to_ascii_lowercase().as_str() {
            "image/jpeg" | "image/jpg" => "jpg",
            "image/gif" => "gif",
            "image/webp" => "webp",
            "image/svg+xml" => "svg",
            _ => "png",
        };
        out.push(ToolResultImage { name: format!("image-{}.{ext}", out.len() + 1), data_base64: data });
    }
    out
}
pub(super) fn string<'a>(v: &'a Value, key: &str) -> &'a str {
    v[key].as_str().unwrap_or("")
}
fn cap(text: &str, limit: usize) -> String {
    if text.len() <= limit {
        return text.into();
    }
    let mut at = limit;
    while !text.is_char_boundary(at) {
        at -= 1;
    }
    format!("{}\n… [truncated]", &text[..at])
}
const CALL: &str = "_call_tool";
const SEARCH: &str = "_search_tools";

/// `<server>_call_tool {name}`: the server and the tool it runs, the name
/// without an optional `<server>_` before it.
fn deferred_call<'a>(name: &'a str, args: &'a Value) -> Option<(&'a str, &'a str)> {
    let server = name.strip_suffix(CALL).filter(|s| !s.is_empty())?;
    let called = args["name"].as_str()?.trim();
    let tool = called
        .strip_prefix(server)
        .and_then(|rest| rest.strip_prefix('_'))
        .filter(|rest| !rest.is_empty())
        .unwrap_or(called);
    (!tool.is_empty()).then_some((server, tool))
}

/// The arguments a deferred call passes on, read as the bridge's
/// `prepareArguments` reads them: an object, `{}` when left out or null
/// (the JSON string `"null"` too), a JSON string parsed, and keys put
/// beside `name` folded in (a key given in `arguments` wins). Arguments
/// that are not an object stay as given.
fn deferred_arguments(args: &Value) -> Value {
    let given = &args["arguments"];
    let parsed = match given {
        Value::Null => Value::Object(Default::default()),
        Value::String(text) if text.trim().is_empty() => Value::Object(Default::default()),
        Value::String(text) => match serde_json::from_str(text) {
            Ok(Value::Null) => Value::Object(Default::default()),
            Ok(parsed) => parsed,
            Err(_) => given.clone(),
        },
        given => given.clone(),
    };
    let Value::Object(inside) = parsed else {
        return parsed;
    };
    let mut folded: serde_json::Map<String, Value> = args
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(key, _)| key.as_str() != "name" && key.as_str() != "arguments")
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    folded.extend(inside);
    Value::Object(folded)
}

fn tool(name: &str, args: &Value) -> ToolCall {
    // A large server's tools are reached through its deferred
    // `<server>_call_tool` (see mcp.mjs): shown as the tool it runs, so a
    // delegation (`zeron` `send_message`) or a hub call (`pill`
    // `board_post`) reads the same either way.
    if let Some((server, tool)) = deferred_call(name, args) {
        return ToolCall::Mcp {
            server: server.into(),
            tool: tool.into(),
            input: Some(deferred_arguments(args)),
        };
    }
    match name {
        "bash" => ToolCall::Exec {
            command: string(args, "command").into(),
            description: Some(string(args, "description").trim())
                .filter(|d| !d.is_empty())
                .map(str::to_owned),
        },
        "read" => ToolCall::ReadFile {
            path: string(args, "path").into(),
        },
        "write" => ToolCall::WriteFile {
            path: string(args, "path").into(),
            content: args["content"].as_str().map(str::to_owned),
        },
        "edit" => ToolCall::EditFile {
            path: string(args, "path").into(),
            old_string: args["oldText"].as_str().map(str::to_owned),
            new_string: args["newText"].as_str().map(str::to_owned),
        },
        "grep" => ToolCall::Search {
            pattern: string(args, "pattern").into(),
            path: args["path"].as_str().map(str::to_owned),
        },
        "find" => ToolCall::Glob {
            pattern: string(args, "pattern").into(),
        },
        name if name.len() > SEARCH.len() && name.ends_with(SEARCH) => ToolCall::Mcp {
            server: name[..name.len() - SEARCH.len()].into(),
            tool: "search_tools".into(),
            input: Some(args.clone()),
        },
        // A server's tool as a Code Mode script calls it (mcp.mjs
        // `codeMode`: `<server>__<tool>`).
        name if name.split_once("__").is_some_and(|(server, tool)| !server.is_empty() && !tool.is_empty()) => {
            let (server, tool) = name.split_once("__").expect("checked");
            ToolCall::Mcp { server: server.into(), tool: tool.into(), input: Some(args.clone()) }
        }
        name if name.starts_with("zeron_") => ToolCall::Mcp {
            server: "zeron".into(),
            tool: name[6..].into(),
            input: Some(args.clone()),
        },
        _ => ToolCall::Unknown {
            name: name.into(),
            input: Some(args.clone()),
        },
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// `bash` keeps the model's own description of the command, when it
    /// gave one that is not blank.
    #[test]
    fn bash_keeps_its_description() {
        assert_eq!(
            tool("bash", &json!({"command": "cargo test", "description": " Run the tests "})),
            ToolCall::Exec { command: "cargo test".into(), description: Some("Run the tests".into()) }
        );
        for blank in [json!({"command": "ls"}), json!({"command": "ls", "description": "  "}), json!({"command": "ls", "description": 3})] {
            assert_eq!(tool("bash", &blank), ToolCall::Exec { command: "ls".into(), description: None }, "{blank}");
        }
    }

    /// A code-mode call reaches the node as itself, its `code` (leading
    /// intent comment and `tools.*` calls) intact, for the node to narrate.
    #[test]
    fn codemode_keeps_its_code() {
        let args = json!({"code": "// List the open items\nconst rows = await tools.record_rows({collection: \"items\"});\nreturn rows.length;"});
        let call = tool("codemode", &args);
        assert_eq!(call, ToolCall::Unknown { name: "codemode".into(), input: Some(args.clone()) });
        let ToolCall::Unknown { input: Some(input), .. } = &call else { unreachable!() };
        assert!(input["code"].as_str().unwrap().starts_with("// List the open items\n"));
        assert!(!call.is_subagent_spawn());
    }
    #[test]
    fn final_message_reconciles_without_duplicate_text_and_retry_clears_error() {
        let mut n = Normalizer::default();
        n.map(&json!({"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":"hel"}}));
        let events = n.map(&json!({"type":"message_end","message":{"role":"assistant","stopReason":"error","errorMessage":"temporary","content":[{"type":"text","text":"hello"}]}}));
        assert!(matches!(&events[0], AgentEvent::TextDelta {text} if text == "lo"));
        assert_eq!(n.status(), DoneStatus::Errored);
        n.map(&json!({"type":"message_end","message":{"role":"assistant","stopReason":"stop","content":[]}}));
        assert_eq!(n.status(), DoneStatus::Completed);
    }
    /// WS3: Pi's stream cut mid-reply (`Stream ended without
    /// finish_reason`), its errored message, `auto_retry_start`, then the
    /// retried message: the reply is the retried answer alone, never
    /// `PARTIAL-TRUNC395`, and the turn ends clean.
    #[test]
    fn an_auto_retry_drops_what_the_failed_attempt_streamed() {
        let mut n = Normalizer::default();
        let mut parts = Vec::new();
        let frames = [
            json!({"type":"message_start","message":{"role":"assistant"}}),
            json!({"type":"message_update","assistantMessageEvent":{"type":"thinking_delta","contentIndex":0,"delta":"hmm"}}),
            json!({"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":1,"delta":"PARTIAL-"}}),
            json!({"type":"message_end","message":{"role":"assistant","stopReason":"error","errorMessage":"Stream ended without finish_reason",
                "content":[{"type":"thinking","thinking":"hmm"},{"type":"text","text":"PARTIAL-TRUNC"}]}}),
            json!({"type":"agent_end","messages":[]}),
            json!({"type":"auto_retry_start","attempt":1,"maxAttempts":3,"delayMs":2000,"errorMessage":"Stream ended without finish_reason"}),
            json!({"type":"message_start","message":{"role":"assistant"}}),
            json!({"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":"395"}}),
            json!({"type":"message_end","message":{"role":"assistant","stopReason":"stop","content":[{"type":"text","text":"395"}]}}),
            json!({"type":"auto_retry_end","success":true,"attempt":1}),
        ];
        for frame in &frames {
            for event in n.map(frame) {
                zeron_doc::fold_event_into_parts(&mut parts, &event);
            }
        }
        assert_eq!(
            parts,
            vec![zeron_doc::MessagePart::Text {
                id: "t0".into(),
                text: "395".into()
            }]
        );
        assert_eq!(n.status(), DoneStatus::Completed);
    }

    /// The retry re-sends only the request after the last tool result: the
    /// finished step stays, and a retried message that only arrives whole
    /// (no deltas) still lands, once.
    #[test]
    fn an_auto_retry_keeps_the_finished_step_before_it() {
        let mut n = Normalizer::default();
        let mut parts = Vec::new();
        let frames = [
            json!({"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":"Checking files..."}}),
            json!({"type":"message_end","message":{"role":"assistant","stopReason":"toolUse","content":[{"type":"text","text":"Checking files..."}]}}),
            json!({"type":"tool_execution_start","toolCallId":"read-1","toolName":"read","args":{"path":"src/lib.rs"}}),
            json!({"type":"tool_execution_end","toolCallId":"read-1","isError":false,"result":{"content":[{"type":"text","text":"fn main() {}"}]}}),
            json!({"type":"message_start","message":{"role":"assistant"}}),
            json!({"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":"PARTIAL"}}),
            json!({"type":"auto_retry_start","attempt":1,"maxAttempts":3,"delayMs":2000,"errorMessage":"terminated"}),
            json!({"type":"message_start","message":{"role":"assistant"}}),
            json!({"type":"message_end","message":{"role":"assistant","stopReason":"stop","content":[{"type":"text","text":"PARTIAL answer"}]}}),
        ];
        for frame in &frames {
            for event in n.map(frame) {
                zeron_doc::fold_event_into_parts(&mut parts, &event);
            }
        }
        let shown: Vec<&str> = parts
            .iter()
            .map(|p| match p {
                zeron_doc::MessagePart::Text { text, .. } => text.as_str(),
                other => other.id(),
            })
            .collect();
        assert_eq!(shown, vec!["Checking files...", "read-1", "PARTIAL answer"]);
    }

    #[test]
    fn usage_carries_the_cache_and_the_reasoning_apart_from_the_fresh_input() {
        let mut n = Normalizer { window: Some(200_000), ..Normalizer::default() };
        let events = n.map(&json!({"type":"message_end","message":{"role":"assistant","stopReason":"stop","content":[],
            "usage":{"input":137065,"output":1042,"cacheRead":6080,"cacheWrite":0,"reasoning":751,"totalTokens":144187}}}));
        assert!(events.contains(&AgentEvent::Usage {
            input_tokens: 137065,
            output_tokens: 1042,
            cache_read_tokens: Some(6080),
            cache_write_tokens: None,
            reasoning_tokens: Some(751),
        }));
        // The context is the whole prompt and the answer, as before.
        assert!(events.contains(&AgentEvent::ContextUsage { tokens: Some(144187), window: Some(200_000) }));
        // No cache, no reasoning: none said.
        let events = n.map(&json!({"type":"message_end","message":{"role":"assistant","stopReason":"stop","content":[],"usage":{"input":10,"output":2}}}));
        assert!(events.contains(&AgentEvent::Usage { input_tokens: 10, output_tokens: 2, cache_read_tokens: None, cache_write_tokens: None, reasoning_tokens: None }));
    }
    #[test]
    fn bare_registered_mcp_tools_read_as_their_servers_and_pi_s_own_stay_native() {
        let server = |name: &str, env: &[(&str, &str)]| zeron_proto::McpServer {
            name: name.into(),
            command: "x".into(),
            args: Vec::new(),
            env: env.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(),
            ..Default::default()
        };
        let pill = server("pill", &[("PI_MCP_EAGER_TOOLS", "tool_find, tool_run,board_read,item_claim,read"), ("PI_MCP_EAGER_UNPREFIXED", "1")]);
        // Named, but not asked unprefixed: still prefixed, so not bare.
        let other = server("docs", &[("PI_MCP_EAGER_TOOLS", "search")]);
        let mut n = Normalizer { bare: bare_tools([&pill, &other]), ..Normalizer::default() };
        assert!(!n.bare.contains_key("read") && !n.bare.contains_key("search"), "{:?}", n.bare);
        let call = |n: &mut Normalizer, id: &str, name: &str, args: Value| match n.map(&json!({"type":"tool_execution_start","toolCallId":id,"toolName":name,"args":args})).remove(0) {
            AgentEvent::ToolCall { call, .. } => call,
            other => panic!("{other:?}"),
        };
        for name in ["board_read", "item_claim", "tool_find", "tool_run"] {
            match call(&mut n, name, name, json!({"x": 1})) {
                ToolCall::Mcp { server, tool, input } => assert_eq!((server.as_str(), tool.as_str(), input), ("pill", name, Some(json!({"x": 1})))),
                other => panic!("{name}: {other:?}"),
            }
        }
        // Pi's own tools stay native; an unknown bare name stays unknown.
        assert!(matches!(call(&mut n, "b", "bash", json!({"command": "ls"})), ToolCall::Exec { .. }));
        assert!(matches!(call(&mut n, "r", "read", json!({"path": "a"})), ToolCall::ReadFile { .. }));
        assert!(matches!(call(&mut n, "u", "wiki_write", json!({})), ToolCall::Unknown { .. }));
        // With no server asking for bare names, nothing changes.
        assert!(bare_tools([&other]).is_empty());
    }
    /// A Code Mode script's calls (Pi's `tool_execution_start`/`_end` with
    /// `parentToolCallId`) are said under the script's call, never as calls
    /// of the turn's own: the script is the one row, its calls inside it.
    #[test]
    fn a_code_mode_scripts_calls_are_said_under_its_call_and_never_beside_it() {
        let mut n = Normalizer::default();
        let start = n.map(&json!({"type":"tool_execution_start","toolCallId":"cm","toolName":"codemode","args":{"code":"await tools.pill.board_read({})"}}));
        assert!(matches!(&start[..], [AgentEvent::ToolCall { id, call: ToolCall::Unknown { name, .. } }] if id == "cm" && name == "codemode"), "{start:?}");
        let inner = n.map(&json!({"type":"tool_execution_start","toolCallId":"c1","toolName":"pill__board_read","parentToolCallId":"cm","args":{"channel":"dev/hub"}}));
        match &inner[..] {
            [AgentEvent::Subagent { parent_tool_use_id, event }] => {
                assert_eq!(parent_tool_use_id, "cm");
                assert_eq!(**event, AgentEvent::ToolCall { id: "c1".into(), call: ToolCall::Mcp { server: "pill".into(), tool: "board_read".into(), input: Some(json!({"channel":"dev/hub"})) } });
            }
            other => panic!("{other:?}"),
        }
        // Said again: nothing new.
        assert!(n.map(&json!({"type":"tool_execution_start","toolCallId":"c1","toolName":"pill__board_read","parentToolCallId":"cm","args":{}})).is_empty());
        let end = n.map(&json!({"type":"tool_execution_end","toolCallId":"c1","toolName":"pill__board_read","parentToolCallId":"cm","isError":false,"result":{"content":[{"type":"text","text":"3 posts"}]}}));
        match &end[..] {
            [AgentEvent::Subagent { parent_tool_use_id, event }] => {
                assert_eq!(parent_tool_use_id, "cm");
                assert!(matches!(&**event, AgentEvent::ToolResult { id, is_error: false, output: Some(out), .. } if id == "c1" && out == "3 posts"), "{event:?}");
            }
            other => panic!("{other:?}"),
        }
        assert!(n.map(&json!({"type":"tool_execution_end","toolCallId":"c1","parentToolCallId":"cm","isError":false,"result":{"content":[]}})).is_empty(), "its end said once");
        // The script's own end: the turn's call, at the top.
        let done = n.map(&json!({"type":"tool_execution_end","toolCallId":"cm","isError":false,"result":{"content":[{"type":"text","text":"done"}]}}));
        assert!(matches!(&done[..], [AgentEvent::ToolResult { id, .. }] if id == "cm"), "{done:?}");
        // No top-level call ever named the inner one.
        for event in start.iter().chain(&inner).chain(&end).chain(&done) {
            if let AgentEvent::ToolCall { id, .. } | AgentEvent::ToolResult { id, .. } = event {
                assert_ne!(id, "c1");
            }
        }
    }

    /// A nested end whose start never came says its start first; a script
    /// that ends with calls still open ends them, with its own outcome.
    #[test]
    fn a_code_mode_scripts_calls_always_start_before_they_end_and_end_with_it() {
        let mut n = Normalizer::default();
        n.map(&json!({"type":"tool_execution_start","toolCallId":"cm","toolName":"codemode","args":{"code":"x"}}));
        let end = n.map(&json!({"type":"tool_execution_end","toolCallId":"c1","toolName":"read","parentToolCallId":"cm","args":{"path":"a.rs"},"isError":false,"result":{"content":[{"type":"text","text":"fn a() {}"}]}}));
        assert_eq!(end.len(), 2, "{end:?}");
        assert!(matches!(&end[0], AgentEvent::Subagent { event, .. } if matches!(&**event, AgentEvent::ToolCall { id, call: ToolCall::ReadFile { path } } if id == "c1" && path == "a.rs")));
        assert!(matches!(&end[1], AgentEvent::Subagent { event, .. } if matches!(&**event, AgentEvent::ToolResult { id, .. } if id == "c1")));
        n.map(&json!({"type":"tool_execution_start","toolCallId":"c2","toolName":"bash","parentToolCallId":"cm","args":{"command":"sleep 9"}}));
        let done = n.map(&json!({"type":"tool_execution_end","toolCallId":"cm","isError":true,"result":{"content":[{"type":"text","text":"Script failed"}]}}));
        assert_eq!(done.len(), 2, "{done:?}");
        assert!(matches!(&done[0], AgentEvent::Subagent { parent_tool_use_id, event } if parent_tool_use_id == "cm" && matches!(&**event, AgentEvent::ToolResult { id, is_error: true, .. } if id == "c2")));
        assert!(matches!(&done[1], AgentEvent::ToolResult { id, is_error: true, .. } if id == "cm"));
    }

    /// A Code Mode script's run as Pi 1.10 says it over RPC
    /// (`testdata/codemode-rpc.jsonl`, the shapes of its
    /// `extensions/codemode/execute.js` rows and `core/nested-tool-calls.js`
    /// events): a tool's row is a placeholder (`<call>/?`, its arguments a
    /// cut JSON string) until its nested call runs as `<call>/<n>` with its
    /// own start and end; a `models.*` call is said by its row alone. Each
    /// real call is one step, with its whole arguments, said once; no
    /// placeholder is ever a step, and a nested call's own update says
    /// nothing.
    #[test]
    fn a_code_mode_scripts_steps_are_each_real_call_once_as_pi_says_them() {
        let mut n = Normalizer::default();
        let mut events = Vec::new();
        for line in include_str!("testdata/codemode-rpc.jsonl").lines().filter(|line| !line.trim().is_empty()) {
            events.extend(n.map(&serde_json::from_str::<Value>(line).unwrap()));
        }
        let said: Vec<String> = events
            .iter()
            .map(|event| match event {
                AgentEvent::ToolCall { id, .. } => format!("call {id}"),
                AgentEvent::ToolResult { id, is_error, .. } => format!("result {id} {}", if *is_error { "failed" } else { "ok" }),
                AgentEvent::Subagent { parent_tool_use_id, event } => match &**event {
                    AgentEvent::ToolCall { id, .. } => format!("{parent_tool_use_id} > call {id}"),
                    AgentEvent::ToolResult { id, is_error, .. } => format!("{parent_tool_use_id} > result {id} {}", if *is_error { "failed" } else { "ok" }),
                    other => panic!("{other:?}"),
                },
                other => panic!("{other:?}"),
            })
            .collect();
        assert_eq!(
            said,
            vec![
                "call call_9f2",
                "call_9f2 > call call_9f2/1",
                "call_9f2 > result call_9f2/1 ok",
                "call_9f2 > call call_9f2/models.generateText/1",
                "call_9f2 > result call_9f2/models.generateText/1 ok",
                "call_9f2 > call call_9f2/2",
                "call_9f2 > result call_9f2/2 failed",
                "result call_9f2 ok",
            ],
            "{events:?}"
        );
        let call_of = |want: &str| {
            events.iter().find_map(|event| match event {
                AgentEvent::Subagent { event, .. } => match &**event {
                    AgentEvent::ToolCall { id, call } if id == want => Some(call.clone()),
                    _ => None,
                },
                _ => None,
            })
        };
        assert_eq!(call_of("call_9f2/1"), Some(tool("read", &json!({"path": "src/a.rs"}))), "the nested call's whole arguments, never the row's cut preview");
        assert_eq!(call_of("call_9f2/2"), Some(tool("bash", &json!({"command": "cargo test"}))));
        assert_eq!(
            call_of("call_9f2/models.generateText/1"),
            Some(ToolCall::Unknown { name: "models.generateText".into(), input: Some(json!("openai/gpt-6")) }),
            "a models call's row says its model as it is"
        );
    }

    /// Which rows of a script's progress are said from the row itself: a
    /// `models.*` call's alone, never a placeholder or a nested tool call's.
    #[test]
    fn only_a_models_calls_row_is_said_from_its_row() {
        assert!(said_by_its_row("c", "c/models.generateText/1"));
        assert!(said_by_its_row("c", "c/models.generateImages/12"));
        for id in ["c/?", "c/1", "c/12", "c/1/?", "c/1/2", "c/models.x", "c/models.x/?", "other/models.x/1", "", "c"] {
            assert!(!said_by_its_row("c", id), "{id}");
        }
        assert_eq!(row_args(&json!("{\"path\":\"a.rs\"}")), json!({"path": "a.rs"}));
        assert_eq!(row_args(&json!("{\"command\":\"cargo te…")), json!("{\"command\":\"cargo te…"), "a cut preview stays the string it is");
        assert_eq!(row_args(&json!({"path": "a.rs"})), json!({"path": "a.rs"}));
    }

    /// The images a result returns (a script's `image()` among them) reach
    /// the engine, named by their type; text alone, none.
    #[test]
    fn a_results_images_are_carried_to_the_engine() {
        let mut n = Normalizer::default();
        n.map(&json!({"type":"tool_execution_start","toolCallId":"cm","toolName":"codemode","args":{"code":"image(x)"}}));
        let done = n.map(&json!({"type":"tool_execution_end","toolCallId":"cm","isError":false,"result":{"content":[
            {"type":"text","text":"rendered"},
            {"type":"image","data":"iVBORw0K\nGgo=","mimeType":"image/png"},
            {"type":"image","data":"/9j/4AAQ","mimeType":"image/jpeg"},
            {"type":"image","data":"not base64!","mimeType":"image/png"},
            {"type":"image","data":"url-safe_only","mimeType":"image/png"},
            {"type":"image","data":"","mimeType":"image/png"}
        ]}}));
        let [AgentEvent::ToolResult { image_payloads, output, .. }] = &done[..] else { panic!("{done:?}") };
        assert_eq!(output.as_deref(), Some("rendered"));
        assert_eq!(
            image_payloads,
            &vec![
                ToolResultImage { name: "image-1.png".into(), data_base64: "iVBORw0KGgo=".into() },
                ToolResultImage { name: "image-2.jpg".into(), data_base64: "/9j/4AAQ".into() },
            ]
        );
        let many: Vec<Value> = (0..9).map(|_| json!({"type":"image","data":"AAAA","mimeType":"image/webp"})).collect();
        assert_eq!(images_of(&Value::Array(many)).len(), MAX_RESULT_IMAGES);
        assert!(images_of(&json!([{"type":"text","text":"x"}])).is_empty());
        assert!(images_of(&Value::Null).is_empty());
    }

    /// A server's tool as a Code Mode script names it (`<server>__<tool>`)
    /// reads as that server's tool; Pi's own names stay native.
    #[test]
    fn a_code_mode_registered_tool_reads_as_its_servers() {
        assert_eq!(tool("pill__item_file", &json!({"title":"t"})), ToolCall::Mcp { server: "pill".into(), tool: "item_file".into(), input: Some(json!({"title":"t"})) });
        assert_eq!(tool("plugin-focus__start", &json!({})), ToolCall::Mcp { server: "plugin-focus".into(), tool: "start".into(), input: Some(json!({})) });
        assert!(matches!(tool("__x", &json!({})), ToolCall::Unknown { .. }));
        assert!(matches!(tool("x__", &json!({})), ToolCall::Unknown { .. }));
        assert!(matches!(tool("read", &json!({"path":"a"})), ToolCall::ReadFile { .. }));
    }

    #[test]
    fn extension_errors_show_without_failing_the_turn() {
        let mut n = Normalizer::default();
        let events = n.map(&json!({"type":"extension_error","extensionPath":"/x.ts","event":"tool_call","error":"boom"}));
        assert!(
            matches!(&events[0], AgentEvent::Error {message} if message == "Pi extension: boom")
        );
        assert_eq!(n.status(), DoneStatus::Completed);
    }
    #[test]
    fn tools_preserve_identity_and_edit_diff() {
        let mut n = Normalizer::default();
        let start = json!({"type":"tool_execution_start","toolCallId":"t","toolName":"edit","args":{"path":"a","oldText":"old","newText":"new"}});
        assert_eq!(n.map(&start).len(), 1);
        assert!(n.map(&start).is_empty());
        let events=n.map(&json!({"type":"tool_execution_end","toolCallId":"t","isError":false,"result":{"content":[{"type":"text","text":"ok"}]}}));
        assert!(
            matches!(&events[0],AgentEvent::ToolResult{id,diff:Some(diff),..} if id=="t" && diff.new_text=="new")
        );
    }
    #[test]
    fn deferred_call_tool_reads_as_the_tool_it_runs_on_any_server() {
        let mcp = |name: &str, args: Value| match tool(name, &args) {
            ToolCall::Mcp {
                server,
                tool,
                input,
            } => (server, tool, input),
            other => panic!("{name}: {other:?}"),
        };
        // Zeron: delegation still reads as send_message.
        assert_eq!(
            mcp(
                "zeron_call_tool",
                json!({"name":"zeron_send_message","arguments":{"chat":"a","text":"x"}})
            ),
            (
                "zeron".into(),
                "send_message".into(),
                Some(json!({"chat":"a","text":"x"}))
            )
        );
        assert_eq!(
            mcp("zeron_call_tool", json!({"name":"whoami"})),
            ("zeron".into(), "whoami".into(), Some(json!({})))
        );
        // Pill, raw and prefixed names; a JSON-string `arguments` as Pi
        // reports it before prepareArguments.
        assert_eq!(
            mcp(
                "pill_call_tool",
                json!({"name":"board_post","arguments":{"body":"hi"}})
            ),
            (
                "pill".into(),
                "board_post".into(),
                Some(json!({"body":"hi"}))
            )
        );
        assert_eq!(
            mcp(
                "pill_call_tool",
                json!({"name":" pill_item_claim ","arguments":"{\"item\":\"i\"}"})
            ),
            (
                "pill".into(),
                "item_claim".into(),
                Some(json!({"item":"i"}))
            )
        );
        assert_eq!(
            mcp(
                "plugin-focus_call_tool",
                json!({"name":"start","arguments":null})
            ),
            ("plugin-focus".into(), "start".into(), Some(json!({})))
        );
        // B80: keys beside `name` fold into the input, as the bridge's
        // prepareArguments folds them; a key in `arguments` wins.
        assert_eq!(
            mcp(
                "pill_call_tool",
                json!({"name":"board_post","body":"hi","channel":"ops"})
            ),
            (
                "pill".into(),
                "board_post".into(),
                Some(json!({"body":"hi","channel":"ops"}))
            )
        );
        assert_eq!(
            mcp(
                "pill_call_tool",
                json!({"name":"board_post","body":"beside","channel":"ops","arguments":{"body":"inside"}})
            ),
            (
                "pill".into(),
                "board_post".into(),
                Some(json!({"body":"inside","channel":"ops"}))
            )
        );
        assert_eq!(
            mcp(
                "pill_call_tool",
                json!({"name":"board_post","body":"beside","arguments":"{\"body\":\"inside\"}"})
            ),
            (
                "pill".into(),
                "board_post".into(),
                Some(json!({"body":"inside"}))
            )
        );
        // The JSON string `"null"` reads as `{}`, as the bridge runs it:
        // keys beside `name` fold in, and alone it runs with none.
        assert_eq!(
            mcp(
                "pill_call_tool",
                json!({"name":"board_post","body":"hi","channel":"ops","arguments":"null"})
            ),
            (
                "pill".into(),
                "board_post".into(),
                Some(json!({"body":"hi","channel":"ops"}))
            )
        );
        assert_eq!(
            mcp(
                "pill_call_tool",
                json!({"name":"board_post","arguments":" null "})
            ),
            ("pill".into(), "board_post".into(), Some(json!({})))
        );
        // The search asked for through call_tool, with its query beside
        // `name`.
        assert_eq!(
            mcp(
                "pill_call_tool",
                json!({"name":"pill_search_tools","query":"board","limit":3})
            ),
            (
                "pill".into(),
                "search_tools".into(),
                Some(json!({"query":"board","limit":3}))
            )
        );
        // Arguments that are not an object stay as given, keys beside
        // `name` or not.
        for given in [json!([1]), json!(3), json!("not json")] {
            assert_eq!(
                mcp(
                    "pill_call_tool",
                    json!({"name":"board_post","body":"hi","arguments":given.clone()})
                ),
                ("pill".into(), "board_post".into(), Some(given))
            );
        }
        // Search, on any server.
        assert_eq!(
            mcp("pill_search_tools", json!({"query":"board"})),
            (
                "pill".into(),
                "search_tools".into(),
                Some(json!({"query":"board"}))
            )
        );
        assert_eq!(
            mcp("zeron_search_tools", json!({})),
            ("zeron".into(), "search_tools".into(), Some(json!({})))
        );
        // No name, an empty name, or no server: not a deferred call.
        assert!(
            matches!(tool("pill_call_tool", &json!({})), ToolCall::Unknown { name, .. } if name == "pill_call_tool")
        );
        assert!(matches!(
            tool("pill_call_tool", &json!({"name":"  "})),
            ToolCall::Unknown { .. }
        ));
        assert!(matches!(
            tool("_call_tool", &json!({"name":"x"})),
            ToolCall::Unknown { .. }
        ));
        assert!(matches!(
            tool("_search_tools", &json!({})),
            ToolCall::Unknown { .. }
        ));
        // A server's own tool still reads as before.
        assert_eq!(
            mcp("zeron_create_chat", json!({"prompt":"p"})),
            (
                "zeron".into(),
                "create_chat".into(),
                Some(json!({"prompt":"p"}))
            )
        );
    }
}
