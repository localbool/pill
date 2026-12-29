//! Muse view items → [`AgentEvent`]s.
//!
//! A turn's work arrives as items, each re-sent whole on `item/started`,
//! `item/updated` and `item/completed` with a rising `revision`, plus
//! `item/delta` appends to one field (`text`, `summary.<n>`, `output`).
//! Text is emitted as the suffix past what was already sent, so a full
//! re-send after deltas never duplicates. Items Zeron does not show:
//! `userMessage` (the prompt itself), `reminderChild` (Muse's per-step
//! housekeeping agents) and `compaction` (only its token count).
//!
//! Muse Code 1.4.28's additive kinds: `webSearch` is a web search call,
//! `backgroundTerminalCompletion` a finished background command (its output
//! and exit code), `bodyCompletion` the result of a call Muse sent to the
//! background (released by its `originCallId`), `monitorFeed` a monitor
//! event; `systemNotice` (warning or
//! error), `damagedRange`, `overdueNotice` and a failed or blocked `hookRun`
//! are said as notes. Any other kind (MSP SS4.10: the enum is open) is
//! ignored.
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};
use zeron_proto::{AgentEvent, DoneStatus, TodoItem, TodoStatus, ToolCall, ToolDiff};

/// Tools whose own item carries the work (subagents, the todo list, a
/// question): their tool row would only duplicate it.
const SHADOWED_TOOLS: &[&str] = &["subagent_spawn", "request_user_input"];

#[derive(Default)]
pub(super) struct Normalizer {
    revisions: HashMap<String, i64>,
    kinds: HashMap<String, String>,
    /// What was emitted of each text-bearing item (message text or
    /// reasoning summary), to emit only new suffixes.
    emitted: HashMap<String, String>,
    /// Whether any assistant text went out this turn (later messages are
    /// separated from it by a blank line).
    wrote_text: bool,
    last_message: Option<String>,
    announced: HashSet<String>,
    finished: HashSet<String>,
    /// Subagents still running: background work the runtime holds.
    pub running_subagents: HashSet<String>,
    /// Tool calls Muse sent to the background (`toolCall.background`), by
    /// item id: background work the runtime holds until each one ends.
    pub background_tools: BTreeMap<String, BackgroundTool>,
    /// Every call Muse ever sent to the background this runtime: its later
    /// re-sends (a status line, its terminal) never open a row again, also
    /// in a later turn.
    backgrounded: HashSet<String>,
    /// Provider call id (`callId`) → item id, for a background call's
    /// `backgroundTerminalCompletion`, which names the call by `toolCallId`.
    call_items: HashMap<String, String>,
    /// Background calls whose own terminal re-send came before the item
    /// that finishes them (`bodyCompletion`, `backgroundTerminalCompletion`):
    /// no longer held as background work, their call kept, by item id, for
    /// that item's row. At most [`ENDED_KEPT`].
    ended_background: BTreeMap<String, BackgroundTool>,
    /// The text and reasoning items that streamed since the last committed
    /// part (a tool call or result): what a retried model attempt takes back.
    since_commit: Vec<String>,
    /// Assistant text went out before the last committed part: it stands
    /// through a retry.
    committed_text: bool,
    /// Text items of an abandoned model attempt: nothing more of them is
    /// said (a late re-send of the partial reply would duplicate it).
    dropped: HashSet<String>,
    /// Streamed `output` per tool item (`item/delta` field `output`), the
    /// result's text when its terminal re-send carries none.
    outputs: HashMap<String, String>,
}

/// A tool call running in the background.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct BackgroundTool {
    pub command: String,
    pub started_at: chrono::DateTime<chrono::Utc>,
    /// The call as its row announced it, for the row its `bodyCompletion`
    /// shows.
    pub call: ToolCall,
    /// The other ids the model was shown for it (a yielded command's
    /// `work_id`, `session_id` and `chunk_id`), which name it to
    /// `wait_on_background` as well as its item id.
    pub aliases: Vec<String>,
}

/// What a streamed `output` delta was for.
pub(super) struct OutputDelta<'a> {
    pub item: &'a str,
    pub chunk: &'a str,
    /// The call runs in the background: its output belongs to the runtime's
    /// background process, not to a tool row.
    pub background: bool,
}

/// The most of one tool's streamed output kept for its result.
const OUTPUT_CAP: usize = 16384;

/// The most background calls kept, once ended, for the item that finishes
/// them ([`Normalizer::release_background`]).
const ENDED_KEPT: usize = 64;

impl Normalizer {
    /// A new turn: item bookkeeping restarts, background work (running
    /// subagents, backgrounded calls) carries over.
    pub fn reset(&mut self) {
        let running = std::mem::take(&mut self.running_subagents);
        let background = std::mem::take(&mut self.background_tools);
        let calls = std::mem::take(&mut self.call_items);
        let backgrounded = std::mem::take(&mut self.backgrounded);
        let ended = std::mem::take(&mut self.ended_background);
        *self = Self::default();
        self.running_subagents = running;
        self.background_tools = background;
        self.call_items = calls;
        self.backgrounded = backgrounded;
        self.ended_background = ended;
    }

    /// One `item/*` notification's item.
    pub fn item(&mut self, item: &Value) -> Vec<AgentEvent> {
        let events = self.item_events(item);
        // A tool row is a committed part: text before it stands through a
        // later retry of the model call.
        // As the transcript's fold (`crates/doc/src/parts.rs`): any part
        // that is not text (a tool row, a note) ends the text a retry takes
        // back.
        if events.iter().any(|e| {
            matches!(
                e,
                AgentEvent::ToolCall { .. } | AgentEvent::ToolResult { .. } | AgentEvent::Error { .. }
            )
        }) {
            self.commit();
        }
        events
    }

    /// A part that is not text went out (a tool row, a note): the text before
    /// it stands through a later retry of the model call.
    pub fn commit(&mut self) {
        self.committed_text |= self.wrote_text;
        self.since_commit.clear();
    }

    /// Keep only the background calls Muse still lists as running
    /// (`task/list`): one whose end went unseen is released.
    pub fn retain_background(&mut self, live: &HashSet<String>) {
        self.background_tools.retain(|id, _| live.contains(id));
        let (held, ended) = (&self.background_tools, &self.ended_background);
        self.call_items.retain(|_, item| held.contains_key(item) || ended.contains_key(item));
    }

    fn item_events(&mut self, item: &Value) -> Vec<AgentEvent> {
        let id = string(item, "itemId");
        if id.is_empty() {
            return vec![];
        }
        let revision = item["revision"].as_i64().unwrap_or(0);
        if self.revisions.get(id).is_some_and(|seen| *seen >= revision) {
            return vec![];
        }
        self.revisions.insert(id.into(), revision);
        self.kinds.insert(id.into(), string(item, "kind").into());
        match string(item, "kind") {
            "agentMessage" => {
                let text = string(item, "text");
                self.text(id, text, false)
            }
            "reasoning" => {
                let text = reasoning_text(item);
                self.text(id, &text, true)
            }
            "toolCall" | "userShell" => self.tool(id, item),
            "subagent" => self.subagent(id, item),
            "workflow" => self.workflow(id, item),
            "webSearch" => self.web_search(id, item),
            "backgroundTerminalCompletion" => self.background_finished(id, item),
            "bodyCompletion" => self.body_completion(id, item),
            "monitorFeed" => self.monitor_feed(id, item),
            "compaction" => compaction(item),
            "systemNotice" | "damagedRange" | "overdueNotice" | "hookRun" => self.notice(id, item),
            // `userMessage`, `reminderChild`, and kinds this driver does not
            // know (MSP SS4.10: open, rendered generically or not at all).
            _ => vec![],
        }
    }

    /// A `backgroundTerminalCompletion` (`toolCallId`) or a `bodyCompletion`
    /// (`originCallId`, on the item or under `bodyCompletion`) names the call
    /// it finished: the runtime no longer holds it (also when the item is not
    /// shown). The call as it was held, when it still was.
    pub fn release_background(&mut self, item: &Value) -> Option<BackgroundTool> {
        let call = item["backgroundTerminalCompletion"]["toolCallId"]
            .as_str()
            .or_else(|| item["originCallId"].as_str())
            .or_else(|| item["bodyCompletion"]["originCallId"].as_str())
            .filter(|call| !call.is_empty())?;
        let item_id = self.call_items.remove(call)?;
        self.background_tools
            .remove(&item_id)
            .or_else(|| self.ended_background.remove(&item_id))
    }

    /// Whether `item` is a call Muse sent to the background.
    pub fn is_background(&self, item: &str) -> bool {
        self.background_tools.contains_key(item)
    }

    /// One `item/delta` of field `output` (a tool's streamed output), when
    /// `params` is one: kept for its result, or said to be the background
    /// process's.
    pub fn output_delta<'a>(&mut self, params: &'a Value) -> Option<OutputDelta<'a>> {
        if params["field"].as_str() != Some("output") {
            return None;
        }
        let item = params["itemId"].as_str().filter(|id| !id.is_empty())?;
        let chunk = params["delta"].as_str().filter(|d| !d.is_empty())?;
        let background = self.is_background(item);
        if !background && !self.finished.contains(item) {
            let kept = self.outputs.entry(item.into()).or_default();
            if kept.len() < OUTPUT_CAP {
                kept.push_str(chunk);
            }
        }
        Some(OutputDelta {
            item,
            chunk,
            background,
        })
    }

    /// A model attempt is being retried (`turn/retryScheduled`,
    /// `turn/modelRetryScheduled`): what it streamed since the last tool row
    /// is not the reply. [`AgentEvent::AttemptReset`] when it streamed
    /// anything, and those text items are dropped so a late re-send of them
    /// never duplicates the retried reply (a retried attempt commits its
    /// reply under a fresh item id).
    pub fn attempt_reset(&mut self) -> Option<AgentEvent> {
        if self.since_commit.is_empty() {
            return None;
        }
        for id in std::mem::take(&mut self.since_commit) {
            self.emitted.remove(&id);
            self.dropped.insert(id);
        }
        self.wrote_text = self.committed_text;
        self.last_message = None;
        Some(AgentEvent::AttemptReset)
    }

    /// One `item/delta`: `field` names what grows.
    pub fn delta(&mut self, params: &Value) -> Vec<AgentEvent> {
        let id = string(params, "itemId");
        let kind = self.kinds.get(id).map(String::as_str);
        let delta = string(params, "delta");
        if id.is_empty() || delta.is_empty() || self.finished.contains(id) {
            return vec![];
        }
        let field = params["field"].as_str().unwrap_or("text");
        if field == "output" {
            // A tool's output: [`Self::output_delta`] keeps it.
            return vec![];
        }
        let reasoning = match (field, kind) {
            ("text", Some("reasoning")) => true,
            ("text", _) => false,
            (field, _) if field.starts_with("summary.") => true,
            _ => return vec![],
        };
        let mut so_far = self.emitted.get(id).cloned().unwrap_or_default();
        if reasoning && field.starts_with("summary.") && !so_far.is_empty() {
            // Summary parts are separate paragraphs; a new index starts one.
            let index: usize = field[8..].parse().unwrap_or(0);
            let parts = so_far.split("\n\n").count();
            if index >= parts {
                so_far.push_str("\n\n");
            }
        }
        so_far.push_str(delta);
        self.text(id, &so_far, reasoning)
    }

    fn text(&mut self, id: &str, text: &str, reasoning: bool) -> Vec<AgentEvent> {
        if self.dropped.contains(id) {
            return vec![];
        }
        let previous = self.emitted.entry(id.into()).or_default();
        let Some(suffix) = text.strip_prefix(previous.as_str()) else {
            // A rewrite, not a growth: what went out stands.
            return vec![];
        };
        if suffix.is_empty() {
            return vec![];
        }
        let mut suffix = suffix.to_string();
        let first = previous.is_empty();
        *previous = text.into();
        if !self.since_commit.iter().any(|seen| seen == id) {
            self.since_commit.push(id.into());
        }
        if reasoning {
            return vec![AgentEvent::ReasoningDelta { text: suffix }];
        }
        if first && self.wrote_text && self.last_message.as_deref() != Some(id) {
            suffix.insert_str(0, "\n\n");
        }
        self.wrote_text = true;
        self.last_message = Some(id.into());
        vec![AgentEvent::TextDelta { text: suffix }]
    }

    fn tool(&mut self, id: &str, item: &Value) -> Vec<AgentEvent> {
        let tool = string(item, "tool");
        let status = string(item, "status");
        let failed = status == "failed";
        // A backgrounded call's row already ended; once it ends (stopped,
        // failed, or its terminal re-send) the runtime no longer holds it.
        // Its output comes as a `backgroundTerminalCompletion`.
        if self.backgrounded.contains(id) {
            // An in-progress re-send's yield report names it too.
            if status == "inProgress"
                && let Some(report) = yield_of(item)
                && let Some(held) = self.background_tools.get_mut(id)
            {
                add_aliases(&mut held.aliases, report.aliases);
            }
            // Any other re-send ends it, also one that still carries its
            // `backgroundStatus` (Muse Code 1.5.0's terminal revision does).
            if status != "inProgress" {
                // No longer held; its call is kept for the item that
                // finishes it, which may come after.
                if let Some(ended) = self.background_tools.remove(id) {
                    self.ended_background.insert(id.into(), ended);
                    while self.ended_background.len() > ENDED_KEPT {
                        self.ended_background.pop_first();
                    }
                }
            }
            return vec![];
        }
        if SHADOWED_TOOLS.contains(&tool) && !failed {
            return vec![];
        }
        let args = arguments(item);
        // A command that yielded to the background while still in progress
        // (Muse Code 1.5.0's `bash` past its `yield_time_ms`: no
        // `background` or `releaseCause`, its `backgroundStatus` and the
        // result the model was given say so). Only a command: another tool
        // that reports on one (`muse.bash_input`) is never that command.
        let mut report = (status == "inProgress" && is_exec_tool(tool))
            .then(|| yield_of(item))
            .flatten();
        // Work Muse already holds under another call (the same `work_id`):
        // its ids name that one, and this call is no second process.
        if let Some(work) = report.as_ref().and_then(|r| r.work_id.clone())
            && let Some((_, held)) = self
                .background_tools
                .iter_mut()
                .find(|(other, held)| other.as_str() != id && held.aliases.contains(&work))
        {
            add_aliases(&mut held.aliases, report.take().map(|r| r.aliases).unwrap_or_default());
        }
        // Sent to the background, or released from the foreground while it
        // keeps running (`releaseCause`, e.g. `automaticYield`).
        let backgrounded = report.is_some()
            || (status == "inProgress"
                && (item["background"] == true
                    || item["releaseCause"].as_str().is_some_and(|cause| !cause.is_empty())));
        let mut events = Vec::new();
        // Arguments stream as model-authored JSON: announce once they parse,
        // or at the latest when the call ends (or goes to the background).
        if !self.announced.contains(id) && (args.is_some() || status != "inProgress" || backgrounded)
        {
            self.announced.insert(id.into());
            events.push(AgentEvent::ToolCall {
                id: id.into(),
                call: self.call_of(item, tool, args.as_ref()),
            });
        }
        if backgrounded {
            let aliases = report.map(|r| r.aliases).unwrap_or_default();
            events.extend(self.hold_in_background(id, item, tool, args.as_ref(), aliases));
            return events;
        }
        if status != "inProgress" && self.announced.contains(id) && self.finished.insert(id.into())
        {
            let streamed = self.outputs.remove(id);
            let output = item["visibleOutput"]
                .as_str()
                .filter(|text| !text.is_empty())
                .map(str::to_owned)
                .or(streamed.filter(|text| !text.is_empty()))
                .or_else(|| item["failureReason"].as_str().map(str::to_owned))
                .map(|text| cap(&text, OUTPUT_CAP));
            let diff = (!failed && status == "completed")
                .then(|| diff(tool, args.as_ref()?))
                .flatten();
            // `exitCode` is a `userShell`'s (and a background command's) in
            // MSP 1.4.28; a `toolCall` that carries one is read the same way.
            let exit_code = item["exitCode"]
                .as_i64()
                .and_then(|code| i32::try_from(code).ok());
            events.push(AgentEvent::ToolResult {
                id: id.into(),
                is_error: status != "completed" || exit_code.is_some_and(|c| c != 0),
                output,
                diff,
                preview_paths: Vec::new(),
                image_payloads: Vec::new(),
                exit_code,
            });
        }
        events
    }

    /// `id`'s row ends: the call runs on as background work the runtime
    /// holds, named by its item id and by `aliases`. Its row is announced
    /// first if it never was. Nothing when it already went.
    fn hold_in_background(
        &mut self,
        id: &str,
        item: &Value,
        tool: &str,
        args: Option<&Value>,
        aliases: Vec<String>,
    ) -> Vec<AgentEvent> {
        if !self.backgrounded.insert(id.into()) {
            return vec![];
        }
        let mut events = Vec::new();
        let call = self.call_of(item, tool, args);
        if self.announced.insert(id.into()) {
            events.push(AgentEvent::ToolCall {
                id: id.into(),
                call: call.clone(),
            });
        }
        self.finished.insert(id.into());
        if let Some(call) = item["callId"].as_str().filter(|c| !c.is_empty()) {
            self.call_items.insert(call.into(), id.into());
        }
        let command = match &call {
            ToolCall::Exec { command, .. } if !command.is_empty() => command.clone(),
            _ => item["bashTitle"]
                .as_str()
                .filter(|t| !t.is_empty())
                .unwrap_or(if tool.is_empty() { "Background task" } else { tool })
                .to_owned(),
        };
        let mut held = BackgroundTool {
            command,
            started_at: chrono::Utc::now(),
            call,
            aliases: Vec::new(),
        };
        add_aliases(&mut held.aliases, aliases);
        self.background_tools.insert(id.into(), held);
        self.outputs.remove(id);
        events.push(AgentEvent::ToolResult {
            id: id.into(),
            is_error: false,
            output: Some("Running in the background".into()),
            diff: None,
            preview_paths: Vec::new(),
            image_payloads: Vec::new(),
            exit_code: None,
        });
        events
    }

    fn call_of(&self, item: &Value, tool: &str, args: Option<&Value>) -> ToolCall {
        if string(item, "kind") == "userShell" {
            ToolCall::Exec {
                command: string(item, "commandText").into(),
                description: None,
            }
        } else {
            tool_call(tool, args.unwrap_or(&Value::Null))
        }
    }

    /// A `webSearch` item: a search call, ended with the item.
    fn web_search(&mut self, id: &str, item: &Value) -> Vec<AgentEvent> {
        let mut events = Vec::new();
        if self.announced.insert(id.into()) {
            let query = arguments(item)
                .as_ref()
                .and_then(|args| arg(args, &["query", "q"]).map(str::to_owned))
                .or_else(|| item["query"].as_str().map(str::to_owned))
                .or_else(|| item["text"].as_str().map(str::to_owned))
                .or_else(|| item["fallbackText"].as_str().map(str::to_owned))
                .unwrap_or_default();
            events.push(AgentEvent::ToolCall {
                id: id.into(),
                call: ToolCall::WebSearch { query },
            });
        }
        let status = string(item, "status");
        if status != "inProgress" && self.finished.insert(id.into()) {
            events.push(AgentEvent::ToolResult {
                id: id.into(),
                is_error: status != "completed",
                output: item["visibleOutput"]
                    .as_str()
                    .or_else(|| item["failureReason"].as_str())
                    .map(|text| cap(text, OUTPUT_CAP)),
                diff: None,
                preview_paths: Vec::new(),
                image_payloads: Vec::new(),
                exit_code: None,
            });
        }
        events
    }

    /// A background command finished (`backgroundTerminalCompletion`): its
    /// command, output and exit code, as a finished command row.
    fn background_finished(&mut self, id: &str, item: &Value) -> Vec<AgentEvent> {
        self.release_background(item);
        let facts = &item["backgroundTerminalCompletion"];
        if !self.announced.insert(id.into()) {
            return vec![];
        }
        self.finished.insert(id.into());
        let terminal = facts["terminalStatus"].as_str().unwrap_or("completed");
        let exit_code = facts["exitCode"]
            .as_i64()
            .and_then(|code| i32::try_from(code).ok());
        let output = [facts["output"].as_str(), facts["reason"].as_str()]
            .into_iter()
            .flatten()
            .find(|text| !text.trim().is_empty())
            .map(|text| cap(text, OUTPUT_CAP));
        vec![
            AgentEvent::ToolCall {
                id: id.into(),
                call: ToolCall::Exec {
                    command: facts["command"].as_str().unwrap_or("").into(),
                    description: None,
                },
            },
            AgentEvent::ToolResult {
                id: id.into(),
                is_error: terminal != "completed" || exit_code.is_some_and(|c| c != 0),
                output,
                diff: None,
                preview_paths: Vec::new(),
                image_payloads: Vec::new(),
                exit_code,
            },
        ]
    }

    /// The result of a call Muse sent to the background (`bodyCompletion`):
    /// it releases the call and shows once as a finished row with Muse's
    /// result summary (else the item's `fallbackText`). The row is the held
    /// call as its own row announced it, else a generic one (the join is
    /// unresolved, or the call's own terminal re-send released it first).
    fn body_completion(&mut self, id: &str, item: &Value) -> Vec<AgentEvent> {
        let held = self.release_background(item);
        if !self.announced.insert(id.into()) {
            return vec![];
        }
        self.finished.insert(id.into());
        let facts = &item["bodyCompletion"];
        let terminal = [&facts["status"], &facts["terminalStatus"], &item["terminalStatus"]]
            .into_iter()
            .filter_map(Value::as_str)
            .find(|status| !status.is_empty())
            .unwrap_or("completed");
        let output = [facts["resultSummary"].as_str(), item["fallbackText"].as_str()]
            .into_iter()
            .flatten()
            .find(|text| !text.trim().is_empty())
            .map(|text| cap(text, OUTPUT_CAP));
        let call = held.map_or_else(
            || ToolCall::Unknown {
                name: "Background task".into(),
                input: None,
            },
            |tool| tool.call,
        );
        vec![
            AgentEvent::ToolCall { id: id.into(), call },
            AgentEvent::ToolResult {
                id: id.into(),
                is_error: terminal != "completed",
                output,
                diff: None,
                preview_paths: Vec::new(),
                image_payloads: Vec::new(),
                exit_code: None,
            },
        ]
    }

    /// A monitor event (`monitorFeed`), shown once as the monitor's row.
    fn monitor_feed(&mut self, id: &str, item: &Value) -> Vec<AgentEvent> {
        if !self.announced.insert(id.into()) {
            return vec![];
        }
        self.finished.insert(id.into());
        let description = item["monitorDescription"]
            .as_str()
            .filter(|d| !d.trim().is_empty())
            .unwrap_or("event");
        vec![
            AgentEvent::ToolCall {
                id: id.into(),
                call: ToolCall::Unknown {
                    name: format!("Monitor: {}", cap(description.trim(), 200)),
                    input: None,
                },
            },
            AgentEvent::ToolResult {
                id: id.into(),
                is_error: false,
                output: item["text"]
                    .as_str()
                    .or_else(|| item["fallbackText"].as_str())
                    .map(|text| cap(text, OUTPUT_CAP)),
                diff: None,
                preview_paths: Vec::new(),
                image_payloads: Vec::new(),
                exit_code: None,
            },
        ]
    }

    /// Kinds said as a note, once: a `systemNotice` that warns or errs, a
    /// `damagedRange` of the session log, an `overdueNotice`, and a hook run
    /// that failed or blocked.
    fn notice(&mut self, id: &str, item: &Value) -> Vec<AgentEvent> {
        let words = |item: &Value| {
            ["text", "fallbackText"]
                .into_iter()
                .filter_map(|key| item[key].as_str())
                .map(str::trim)
                .find(|text| !text.is_empty())
                .map(str::to_owned)
        };
        let message = match string(item, "kind") {
            "systemNotice" => match string(item, "noticeSeverity") {
                "warning" | "error" => words(item).map(|text| format!("Muse: {text}")),
                _ => None,
            },
            "damagedRange" => {
                let missing = item["damagedRange"]["missingRecords"].as_u64().unwrap_or(0);
                Some(format!(
                    "Muse found a damaged part of this session's log ({missing} earlier \
                     record{} couldn't be read)",
                    if missing == 1 { "" } else { "s" }
                ))
            }
            "overdueNotice" => words(item).map(|text| format!("Muse: {text}")),
            "hookRun" => {
                let status = string(item, "status");
                let blocked = string(item, "runStatus") == "blocked";
                if status == "inProgress" || (status == "completed" && !blocked) {
                    None
                } else {
                    let label = item["label"].as_str().unwrap_or("hook");
                    let reason = item["reason"]
                        .as_str()
                        .filter(|r| !r.trim().is_empty())
                        .unwrap_or(if blocked { "blocked" } else { status });
                    Some(format!("Muse hook {label}: {reason}"))
                }
            }
            _ => None,
        };
        match message {
            Some(message) if self.finished.insert(id.into()) => {
                vec![AgentEvent::Error {
                    message: cap(&message, 2000),
                }]
            }
            _ => vec![],
        }
    }

    /// A subagent is shown as its spawn chip, `Agent: <objective>`; its
    /// result ends the chip. Muse runs it as a child session the host
    /// cannot address, so its own transcript is not streamed.
    fn subagent(&mut self, id: &str, item: &Value) -> Vec<AgentEvent> {
        let status = string(item, "status");
        let mut events = Vec::new();
        if self.announced.insert(id.into()) {
            let label = [string(item, "objective"), string(item, "role")]
                .into_iter()
                .find(|s| !s.trim().is_empty())
                .unwrap_or("Muse agent");
            events.push(AgentEvent::ToolCall {
                id: id.into(),
                call: ToolCall::Unknown {
                    name: format!("Agent: {}", label.trim()),
                    input: Some(json!({
                        "objective": item["objective"],
                        "role": item["role"],
                    })),
                },
            });
        }
        if status == "inProgress" {
            self.running_subagents.insert(id.into());
        } else {
            self.running_subagents.remove(id);
            if self.finished.insert(id.into()) {
                let output = item["result"]["summary"]
                    .as_str()
                    .or_else(|| item["finalSummary"].as_str())
                    .or_else(|| item["failureReason"].as_str())
                    .map(|text| cap(text, 16384));
                events.push(AgentEvent::ToolResult {
                    id: id.into(),
                    is_error: status != "completed",
                    output,
                    diff: None,
                    preview_paths: Vec::new(),
                    image_payloads: Vec::new(),
                    exit_code: None,
                });
            }
        }
        events
    }

    fn workflow(&mut self, id: &str, item: &Value) -> Vec<AgentEvent> {
        let status = string(item, "status");
        let mut events = Vec::new();
        if self.announced.insert(id.into()) {
            let name = item["entryId"].as_str().unwrap_or("Workflow");
            events.push(AgentEvent::ToolCall {
                id: id.into(),
                call: ToolCall::Unknown {
                    name: format!("Workflow: {name}"),
                    input: None,
                },
            });
        }
        if status == "inProgress" {
            self.running_subagents.insert(id.into());
        } else {
            self.running_subagents.remove(id);
            if self.finished.insert(id.into()) {
                events.push(AgentEvent::ToolResult {
                    id: id.into(),
                    is_error: status != "completed",
                    output: item["finalSummary"]
                        .as_str()
                        .or_else(|| item["failureReason"].as_str())
                        .map(|text| cap(text, 16384)),
                    diff: None,
                    preview_paths: Vec::new(),
                    image_payloads: Vec::new(),
                    exit_code: None,
                });
            }
        }
        events
    }
}

/// How a `turn/completed` terminal reads: `(status, error)`.
pub(super) fn terminal(params: &Value, interrupted: bool) -> (DoneStatus, Option<String>) {
    let failure = TurnFailure::parse(&params["error"]);
    let reason = failure
        .as_ref()
        .map(TurnFailure::said)
        .or_else(|| params["reason"].as_str().map(str::to_owned));
    match string(params, "terminal") {
        "completed" => (DoneStatus::Completed, None),
        "cancelled" if interrupted => (DoneStatus::Interrupted, None),
        "cancelled" => (
            DoneStatus::Interrupted,
            reason.filter(|r| !r.contains("cancelled")),
        ),
        other => {
            if let Some(failure) = &failure {
                tracing::warn!(
                    target: "zeron_harness::muse",
                    kind = %failure.kind,
                    retryable = ?failure.retryable,
                    request_denied = failure.request_denied,
                    quota = ?failure.quota,
                    "Muse turn failed: {}",
                    failure.message
                );
            }
            (
                DoneStatus::Errored,
                Some(reason.unwrap_or_else(|| format!("Muse turn {other}"))),
            )
        }
    }
}

/// A failed turn's settled `TurnError` (MSP 1.4.28 SS4.5.1): `{kind,
/// message, retryable}`, with `quota` present iff the turn stopped at a
/// quota and `requestDenied` when the provider refused the request. Read
/// from its fields, never from its words.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct TurnFailure {
    /// `TurnErrorKind` (open): `authRequired`, `contextOverflow`,
    /// `reasoningReplayRefused`, `mcpLinkError`, `modelError`, `stepLimit`,
    /// `launchError`, `environmentError`, `configError`, …
    pub kind: String,
    pub message: String,
    pub retryable: Option<bool>,
    pub request_denied: bool,
    pub quota: Option<Quota>,
}

/// `QuotaDetail`: which quota ran out, and when the provider says it resets.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Quota {
    /// `LimitKind` (open): `tierLimit`, …
    pub limit_kind: String,
    pub resets_at_ms: Option<i64>,
}

/// A `LimitKind` in words: `weeklyLimit` is the "weekly" one.
fn limit_words(kind: &str) -> String {
    let mut words = String::new();
    for c in kind.strip_suffix("Limit").unwrap_or(kind).chars() {
        if c.is_ascii_uppercase() && !words.is_empty() {
            words.push(' ');
        }
        words.push(c.to_ascii_lowercase());
    }
    words
}

impl TurnFailure {
    /// The `error` member of `turn/completed`; `None` when there is none.
    pub fn parse(error: &Value) -> Option<Self> {
        if !error.is_object() {
            return None;
        }
        let quota = error["quota"].is_object().then(|| Quota {
            limit_kind: error["quota"]["limitKind"]
                .as_str()
                .unwrap_or("")
                .to_owned(),
            resets_at_ms: error["quota"]["resetsAtMs"].as_i64(),
        });
        Some(Self {
            kind: string(error, "kind").to_owned(),
            message: string(error, "message").trim().to_owned(),
            retryable: error["retryable"].as_bool(),
            request_denied: error["requestDenied"] == true,
            quota,
        })
    }

    /// The failure in plain words, led by what it means, Muse's own message
    /// after it. The lead keeps the words pill reads a limit (with its reset
    /// time), a sign-in or a full context from.
    pub fn said(&self) -> String {
        let lead = if let Some(quota) = &self.quota {
            let which = match quota.limit_kind.as_str() {
                "tierLimit" => "plan ".to_owned(),
                "" => String::new(),
                other => format!("{} ", limit_words(other)),
            };
            let resets = quota
                .resets_at_ms
                .filter(|ms| *ms > 0)
                .and_then(chrono::DateTime::from_timestamp_millis)
                .map(|at| {
                    format!(
                        "; it resets at {}",
                        at.to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
                    )
                })
                .unwrap_or_default();
            Some(format!("Muse hit its {which}usage limit{resets}"))
        } else {
            match self.kind.as_str() {
                "authRequired" => Some(
                    "Muse Code isn't signed in. Run `muse` and sign in with /login".to_owned(),
                ),
                "contextOverflow" => Some(
                    "Muse's context window is full: compact the thread or start a new one"
                        .to_owned(),
                ),
                "reasoningReplayRefused" => Some(
                    "Muse's model refused to replay this session's earlier reasoning"
                        .to_owned(),
                ),
                "mcpLinkError" => Some("Muse couldn't reach an MCP server".to_owned()),
                "stepLimit" => Some("Muse stopped at its step limit".to_owned()),
                _ if self.request_denied => {
                    Some("Muse's model provider refused this request".to_owned())
                }
                _ => None,
            }
        };
        match (lead, self.message.is_empty()) {
            (Some(lead), true) => lead,
            (Some(lead), false) => format!("{lead}. Muse said: {}", self.message),
            (None, false) => self.message.clone(),
            (None, true) if !self.kind.is_empty() => format!("Muse turn failed ({})", self.kind),
            (None, true) => "Muse turn failed".to_owned(),
        }
    }
}

/// A finished compaction's token count, as the context's occupancy.
fn compaction(item: &Value) -> Vec<AgentEvent> {
    match (string(item, "status"), item["tokensAfter"].as_u64()) {
        ("completed", Some(tokens)) => vec![AgentEvent::ContextUsage {
            tokens: Some(tokens),
            window: None,
        }],
        _ => vec![],
    }
}

fn reasoning_text(item: &Value) -> String {
    match item["summary"].as_array() {
        Some(parts) if !parts.is_empty() => parts
            .iter()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>()
            .join("\n\n"),
        _ => string(item, "text").into(),
    }
}

/// What a command that yielded to the background told the model of
/// itself: its `work_id` (the one id Muse Code never reuses in a session)
/// and every id it may be named by (`work_id`, `session_id`, `chunk_id`; a
/// later command may reuse the last two).
#[derive(Debug, Default, PartialEq)]
struct YieldReport {
    work_id: Option<String>,
    aliases: Vec<String>,
}

/// The ids of a yield report's JSON (`report`).
fn report_ids(report: &Value) -> YieldReport {
    let id = |key: &str| match &report[key] {
        Value::String(id) => Some(id.trim().to_owned()).filter(|id| !id.is_empty()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    };
    YieldReport {
        work_id: id("work_id"),
        aliases: ["work_id", "session_id", "chunk_id"].into_iter().filter_map(id).collect(),
    }
}

/// `text` as a yield report, when it is one: Muse Code 1.5.0's yielded
/// `bash` answers the model with JSON whose `execution_state` is
/// `background_running`. `None` for any other text.
fn yield_report(text: &str) -> Option<YieldReport> {
    let text = text.trim();
    if !text.starts_with('{') || !text.contains("background_running") {
        return None;
    }
    let report: Value = serde_json::from_str(text).ok()?;
    (report["execution_state"].as_str() == Some("background_running")).then(|| report_ids(&report))
}

/// Whether an in-progress call's item says it yielded to the background,
/// and what it was named: its `backgroundStatus` (`state: backgrounded`,
/// its ids in `detail`, the report as JSON text), else the yield report
/// the model was given (`visibleOutput`). Read only while the call is in
/// progress: Muse Code 1.5.0 leaves `backgroundStatus` on its end.
fn yield_of(item: &Value) -> Option<YieldReport> {
    let status = &item["backgroundStatus"];
    if status["state"].as_str() == Some("backgrounded") {
        let detail = match &status["detail"] {
            Value::String(text) => serde_json::from_str::<Value>(text.trim()).ok(),
            detail @ Value::Object(_) => Some(detail.clone()),
            _ => None,
        };
        return Some(
            detail
                .map(|detail| report_ids(&detail))
                .filter(|report| !report.aliases.is_empty())
                .or_else(|| item["visibleOutput"].as_str().and_then(yield_report))
                .unwrap_or_default(),
        );
    }
    item["visibleOutput"].as_str().and_then(yield_report)
}

/// A tool that runs a command (and may yield it to the background).
fn is_exec_tool(tool: &str) -> bool {
    matches!(tool, "bash" | "shell" | "exec_command")
}

/// `more` added to `aliases`, each once.
fn add_aliases(aliases: &mut Vec<String>, more: Vec<String>) {
    for alias in more {
        if !aliases.contains(&alias) {
            aliases.push(alias);
        }
    }
}

fn arguments(item: &Value) -> Option<Value> {
    match &item["args"] {
        Value::String(raw) => serde_json::from_str::<Value>(raw)
            .ok()
            .filter(Value::is_object),
        Value::Object(_) => Some(item["args"].clone()),
        _ => None,
    }
}

fn arg<'a>(args: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter().find_map(|key| args[*key].as_str())
}

fn tool_call(tool: &str, args: &Value) -> ToolCall {
    let path = || {
        arg(args, &["file_path", "path", "filePath"])
            .unwrap_or("")
            .to_string()
    };
    match tool {
        tool if is_exec_tool(tool) => ToolCall::Exec {
            command: arg(args, &["command", "cmd"]).unwrap_or("").into(),
            description: arg(args, &["description"])
                .map(str::trim)
                .filter(|d| !d.is_empty())
                .map(str::to_owned),
        },
        "read" | "read_file" | "view" => ToolCall::ReadFile { path: path() },
        "write" | "write_file" | "create_file" => ToolCall::WriteFile {
            path: path(),
            content: arg(args, &["content", "text"]).map(str::to_owned),
        },
        "edit" | "edit_file" | "str_replace" | "replace" => ToolCall::EditFile {
            path: path(),
            old_string: arg(args, &["old_string", "old_str", "oldText"]).map(str::to_owned),
            new_string: arg(args, &["new_string", "new_str", "newText"]).map(str::to_owned),
        },
        "apply_patch" | "patch" => ToolCall::apply_patch(zeron_proto::patch_input_files(args)),
        "grep" | "search" | "rg" => ToolCall::Search {
            pattern: arg(args, &["pattern", "query"]).unwrap_or("").into(),
            path: arg(args, &["path"]).map(str::to_owned),
        },
        "glob" | "find" | "list_files" => ToolCall::Glob {
            pattern: arg(args, &["pattern", "glob"]).unwrap_or("").into(),
        },
        "web_fetch" | "fetch" | "browse" => ToolCall::WebFetch {
            url: arg(args, &["url"]).unwrap_or("").into(),
            prompt: arg(args, &["prompt"]).map(str::to_owned),
        },
        "web_search" => ToolCall::WebSearch {
            query: arg(args, &["query"]).unwrap_or("").into(),
        },
        "write_todos" | "todo_write" => ToolCall::Todo {
            items: args["todos"]
                .as_array()
                .or_else(|| args["items"].as_array())
                .into_iter()
                .flatten()
                .filter_map(|todo| {
                    let text = arg(todo, &["content", "text", "description"])?.trim();
                    (!text.is_empty())
                        .then(|| TodoItem::new(text, TodoStatus::parse(string(todo, "status"))))
                })
                .collect(),
        },
        name if name.starts_with("zeron_") => ToolCall::Mcp {
            server: "zeron".into(),
            tool: name[6..].into(),
            input: Some(args.clone()),
        },
        name => match name.split_once("__") {
            // MCP tools arrive as `<server>__<tool>`.
            Some((server, tool)) if !server.is_empty() && !tool.is_empty() => ToolCall::Mcp {
                server: server.into(),
                tool: tool.into(),
                input: Some(args.clone()),
            },
            _ => ToolCall::Unknown {
                name: name.into(),
                input: (!args.is_null()).then(|| args.clone()),
            },
        },
    }
}

fn diff(tool: &str, args: &Value) -> Option<ToolDiff> {
    let path = arg(args, &["file_path", "path", "filePath"])?.to_string();
    match tool {
        "edit" | "edit_file" | "str_replace" | "replace" => Some(ToolDiff {
            path,
            old_text: arg(args, &["old_string", "old_str", "oldText"]).map(|s| cap(s, 65536)),
            new_text: cap(arg(args, &["new_string", "new_str", "newText"])?, 65536),
        }),
        "write" | "write_file" | "create_file" => Some(ToolDiff {
            path,
            old_text: None,
            new_text: cap(arg(args, &["content", "text"])?, 65536),
        }),
        _ => None,
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    /// A shell call keeps the model's own description of the command, when
    /// it gave one that is not blank.
    #[test]
    fn a_shell_call_keeps_its_description() {
        assert_eq!(
            tool_call("bash", &json!({"command": "cargo test", "description": " Run the tests "})),
            ToolCall::Exec { command: "cargo test".into(), description: Some("Run the tests".into()) }
        );
        assert_eq!(
            tool_call("exec_command", &json!({"cmd": "ls", "description": ""})),
            ToolCall::Exec { command: "ls".into(), description: None }
        );
    }

    fn item(id: &str, kind: &str, revision: i64, status: &str, extra: Value) -> Value {
        let mut item = json!({"itemId":id,"kind":kind,"revision":revision,"status":status});
        item.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        item
    }

    #[test]
    fn message_text_streams_once_across_deltas_and_full_resends() {
        let mut n = Normalizer::default();
        assert!(
            n.item(&item(
                "m",
                "agentMessage",
                1,
                "inProgress",
                json!({"text":""})
            ))
            .is_empty()
        );
        let events = n.delta(&json!({"itemId":"m","field":"text","delta":"Hel"}));
        assert!(matches!(&events[..], [AgentEvent::TextDelta { text }] if text == "Hel"));
        n.delta(&json!({"itemId":"m","field":"text","delta":"lo"}));
        // The completed re-send adds only what deltas did not carry.
        let events = n.item(&item(
            "m",
            "agentMessage",
            2,
            "completed",
            json!({"text":"Hello!"}),
        ));
        assert!(matches!(&events[..], [AgentEvent::TextDelta { text }] if text == "!"));
        // A stale revision is ignored.
        assert!(
            n.item(&item(
                "m",
                "agentMessage",
                1,
                "inProgress",
                json!({"text":"x"})
            ))
            .is_empty()
        );
        // A second message is its own paragraph.
        let events = n.item(&item(
            "m2",
            "agentMessage",
            1,
            "completed",
            json!({"text":"Next"}),
        ));
        assert!(matches!(&events[..], [AgentEvent::TextDelta { text }] if text == "\n\nNext"));
    }

    #[test]
    fn reasoning_summaries_stream_as_reasoning() {
        let mut n = Normalizer::default();
        n.item(&item("r", "reasoning", 1, "inProgress", json!({})));
        let a = n.delta(&json!({"itemId":"r","field":"summary.0","delta":"Plan"}));
        let b = n.delta(&json!({"itemId":"r","field":"summary.1","delta":"Then"}));
        assert!(matches!(&a[..], [AgentEvent::ReasoningDelta { text }] if text == "Plan"));
        assert!(matches!(&b[..], [AgentEvent::ReasoningDelta { text }] if text == "\n\nThen"));
        let done = n.item(&item(
            "r",
            "reasoning",
            2,
            "completed",
            json!({"summary":["Plan","Then"]}),
        ));
        assert!(done.is_empty());
    }

    #[test]
    fn tools_announce_once_and_end_with_their_output() {
        let mut n = Normalizer::default();
        let args = r#"{"command":"touch x","description":"marker"}"#;
        let started = n.item(&item(
            "t",
            "toolCall",
            1,
            "inProgress",
            json!({"tool":"bash","args":args}),
        ));
        assert!(
            matches!(&started[..], [AgentEvent::ToolCall { id, call: ToolCall::Exec { command, .. } }]
            if id == "t" && command == "touch x")
        );
        let done = n.item(&item(
            "t",
            "toolCall",
            2,
            "completed",
            json!({"tool":"bash","args":args,"visibleOutput":"ok"}),
        ));
        assert!(
            matches!(&done[..], [AgentEvent::ToolResult { id, is_error: false, output: Some(o), .. }]
            if id == "t" && o == "ok")
        );
        // A failed edit reports its reason, and no diff.
        let edit = r#"{"file_path":"a.rs","old_string":"a","new_string":"b"}"#;
        n.item(&item(
            "e",
            "toolCall",
            1,
            "inProgress",
            json!({"tool":"edit","args":edit}),
        ));
        let failed = n.item(&item(
            "e",
            "toolCall",
            2,
            "failed",
            json!({"tool":"edit","args":edit,"failureReason":"denied"}),
        ));
        assert!(
            matches!(&failed[..], [AgentEvent::ToolResult { is_error: true, output: Some(o), diff: None, .. }]
            if o == "denied")
        );
        // A completed edit carries its diff.
        n.item(&item(
            "e2",
            "toolCall",
            1,
            "inProgress",
            json!({"tool":"edit","args":edit}),
        ));
        let ok = n.item(&item(
            "e2",
            "toolCall",
            2,
            "completed",
            json!({"tool":"edit","args":edit}),
        ));
        assert!(
            matches!(&ok[..], [AgentEvent::ToolResult { diff: Some(d), .. }] if d.new_text == "b")
        );
    }

    #[test]
    fn subagents_are_spawn_chips_and_background_work() {
        let mut n = Normalizer::default();
        // The spawn tool's own row is shadowed by the subagent item.
        assert!(
            n.item(&item(
                "s",
                "toolCall",
                1,
                "inProgress",
                json!({"tool":"subagent_spawn"})
            ))
            .is_empty()
        );
        let started = n.item(&item(
            "a",
            "subagent",
            1,
            "inProgress",
            json!({"objective":"Reply with exactly: Hello","role":"hello agent"}),
        ));
        assert!(
            matches!(&started[..], [AgentEvent::ToolCall { call: ToolCall::Unknown { name, .. }, .. }]
            if name == "Agent: Reply with exactly: Hello")
        );
        assert!(n.running_subagents.contains("a"));
        n.reset();
        assert!(
            n.running_subagents.contains("a"),
            "a new turn keeps background work"
        );
        let done = n.item(&item(
            "a",
            "subagent",
            9,
            "completed",
            json!({"result":{"summary":"Hello"}}),
        ));
        assert!(
            done.iter().any(
                |e| matches!(e, AgentEvent::ToolResult { output: Some(o), .. } if o == "Hello")
            )
        );
        assert!(n.running_subagents.is_empty());
    }

    #[test]
    fn housekeeping_items_are_not_shown() {
        let mut n = Normalizer::default();
        for kind in ["userMessage", "reminderChild", "compaction"] {
            assert!(
                n.item(&item(kind, kind, 1, "completed", json!({"text":"x"})))
                    .is_empty()
            );
        }
    }

    #[test]
    fn terminals_map_to_done_statuses() {
        let t = |v: Value, i| terminal(&v, i);
        assert_eq!(
            t(json!({"terminal":"completed"}), false),
            (DoneStatus::Completed, None)
        );
        assert_eq!(
            t(
                json!({"terminal":"cancelled","reason":"cancelled during model step"}),
                true
            ),
            (DoneStatus::Interrupted, None)
        );
        assert_eq!(
            t(
                json!({"terminal":"failed","error":{"message":"usage limit reached"}}),
                false
            ),
            (DoneStatus::Errored, Some("usage limit reached".into()))
        );
    }

    #[test]
    fn a_shells_exit_code_reaches_its_result() {
        let mut n = Normalizer::default();
        n.item(&item("u", "userShell", 1, "inProgress", json!({"commandText":"false"})));
        let done = n.item(&item(
            "u",
            "userShell",
            2,
            "completed",
            json!({"commandText":"false","exitCode":1,"visibleOutput":""}),
        ));
        assert!(
            matches!(&done[..], [
                AgentEvent::ToolCall { call: ToolCall::Exec { command, .. }, .. },
                AgentEvent::ToolResult { is_error: true, exit_code: Some(1), .. },
            ] if command == "false"),
            "{done:?}"
        );
        n.item(&item("ok", "userShell", 1, "inProgress", json!({"commandText":"true"})));
        let ok = n.item(&item("ok", "userShell", 2, "completed", json!({"exitCode":0})));
        assert!(matches!(ok.last(), Some(AgentEvent::ToolResult { is_error: false, exit_code: Some(0), .. })));
        // A call that reports none says none.
        n.item(&item("t", "toolCall", 1, "inProgress", json!({"tool":"read","args":"{\"path\":\"a\"}"})));
        let read = n.item(&item("t", "toolCall", 2, "completed", json!({"tool":"read"})));
        assert!(matches!(&read[..], [AgentEvent::ToolResult { exit_code: None, .. }]));
    }

    #[test]
    fn streamed_output_is_the_result_when_the_terminal_carries_none() {
        let mut n = Normalizer::default();
        let args = r#"{"command":"make"}"#;
        n.item(&item("t", "toolCall", 1, "inProgress", json!({"tool":"bash","args":args})));
        for chunk in ["building", " done"] {
            let params = json!({"itemId":"t","field":"output","delta":chunk});
            let out = n.output_delta(&params).expect("an output delta");
            assert!(!out.background);
            assert!(n.delta(&params).is_empty(), "output is no text");
        }
        assert!(n.output_delta(&json!({"itemId":"t","field":"text","delta":"x"})).is_none());
        let done = n.item(&item("t", "toolCall", 2, "completed", json!({"tool":"bash","args":args})));
        assert!(
            matches!(&done[..], [AgentEvent::ToolResult { output: Some(o), .. }] if o == "building done"),
            "{done:?}"
        );
    }

    #[test]
    fn a_backgrounded_call_ends_its_row_and_is_held_until_it_finishes() {
        let mut n = Normalizer::default();
        let args = r#"{"command":"npm run dev"}"#;
        n.item(&item("t", "toolCall", 1, "inProgress", json!({"tool":"bash","args":args,"callId":"call_1"})));
        let sent = n.item(&item(
            "t",
            "toolCall",
            2,
            "inProgress",
            json!({"tool":"bash","args":args,"callId":"call_1","background":true}),
        ));
        assert!(
            matches!(&sent[..], [AgentEvent::ToolResult { is_error: false, exit_code: None, output: Some(o), .. }] if o == "Running in the background"),
            "{sent:?}"
        );
        assert_eq!(n.background_tools["t"].command, "npm run dev");
        n.reset();
        assert!(n.is_background("t"), "a new turn keeps background work");
        let params = json!({"itemId":"t","field":"output","delta":"ready"});
        assert!(n.output_delta(&params).unwrap().background);
        // Its finish: the command's output and exit code, as a finished row.
        let finished = n.item(&item(
            "b",
            "backgroundTerminalCompletion",
            1,
            "completed",
            json!({"backgroundTerminalCompletion":{"command":"npm run dev","output":"killed",
                "outputTruncated":false,"terminalStatus":"failed","toolCallId":"call_1","exitCode":137}}),
        ));
        assert!(matches!(&finished[..], [
            AgentEvent::ToolCall { call: ToolCall::Exec { command, .. }, .. },
            AgentEvent::ToolResult { is_error: true, exit_code: Some(137), output: Some(o), .. },
        ] if command == "npm run dev" && o == "killed"), "{finished:?}");
        assert!(n.background_tools.is_empty());
        // The call's own terminal re-send says nothing more.
        assert!(n.item(&item("t", "toolCall", 3, "failed", json!({"tool":"bash"}))).is_empty());
    }

    #[test]
    fn a_retried_attempt_takes_back_only_what_it_streamed() {
        let mut n = Normalizer::default();
        assert_eq!(n.attempt_reset(), None, "nothing streamed, nothing to take back");
        n.item(&item("m1", "agentMessage", 1, "completed", json!({"text":"Looking."})));
        let args = r#"{"command":"ls"}"#;
        n.item(&item("t", "toolCall", 1, "inProgress", json!({"tool":"bash","args":args})));
        n.item(&item("t", "toolCall", 2, "completed", json!({"tool":"bash","args":args})));
        n.item(&item("r", "reasoning", 1, "inProgress", json!({})));
        n.delta(&json!({"itemId":"r","field":"summary.0","delta":"Hmm"}));
        n.item(&item("m2", "agentMessage", 1, "inProgress", json!({"text":""})));
        n.delta(&json!({"itemId":"m2","field":"text","delta":"PARTIAL-TR"}));
        assert_eq!(n.attempt_reset(), Some(AgentEvent::AttemptReset));
        assert_eq!(n.attempt_reset(), None, "once per abandoned attempt");
        // The abandoned attempt's items say nothing more, even re-sent.
        assert!(n.delta(&json!({"itemId":"m2","field":"text","delta":"UNC"})).is_empty());
        assert!(n.item(&item("m2", "agentMessage", 2, "failed", json!({"text":"PARTIAL-TRUNC"}))).is_empty());
        // The retried reply streams afresh, a paragraph after the text that stood.
        let retried = n.item(&item("m3", "agentMessage", 1, "completed", json!({"text":"Done."})));
        assert!(
            matches!(&retried[..], [AgentEvent::TextDelta { text }] if text == "\n\nDone."),
            "{retried:?}"
        );
        // An attempt with no text before it: no separator.
        let mut fresh = Normalizer::default();
        fresh.delta(&json!({"itemId":"a","field":"text","delta":"cut"}));
        fresh.item(&item("a", "agentMessage", 1, "inProgress", json!({"text":"cut"})));
        assert!(fresh.attempt_reset().is_some());
        let again = fresh.item(&item("b", "agentMessage", 1, "completed", json!({"text":"Whole"})));
        assert!(matches!(&again[..], [AgentEvent::TextDelta { text }] if text == "Whole"), "{again:?}");
    }

    /// A Muse Code 1.5.0 yield report, as the model is given it (and as
    /// its `backgroundStatus.detail` carries it).
    fn yielded(session: i64, chunk: &str, work: &str) -> String {
        serde_json::to_string_pretty(&json!({
            "chunk_id": chunk, "command": "sleep 120", "description": "probe",
            "execution_state": "background_running", "session_id": session, "work_id": work,
            "model_guidance": "Do not poll.", "output": "", "original_output_bytes": 0,
            "original_output_tokens": 0, "truncated": false,
        }))
        .unwrap()
    }

    /// A `bash` call's item as Muse Code 1.5.0 sends it (`extra` on top).
    fn bash(id: &str, revision: i64, status: &str, extra: Value) -> Value {
        let mut fields = json!({"tool":"bash","callId":format!("call_{id}"),
            "args":r#"{"command":"sleep 120","description":"probe","yield_time_ms":1000}"#});
        fields.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        item(id, "toolCall", revision, status, fields)
    }

    /// Its yield (rev 5 live): still in progress, its `backgroundStatus`
    /// and its `visibleOutput` both the report.
    fn backgrounded(report: &str) -> Value {
        json!({"statusLine":"terminal process running","visibleOutput":report,
            "backgroundStatus":{"state":"backgrounded","detail":report}})
    }

    #[test]
    fn a_yield_report_names_its_work_and_every_id_it_goes_by() {
        let report = yield_report(&yielded(1, "exec-1-1", "work.v1.managed_bash.sha256.ab")).unwrap();
        assert_eq!(report.work_id.as_deref(), Some("work.v1.managed_bash.sha256.ab"));
        assert_eq!(report.aliases, ["work.v1.managed_bash.sha256.ab", "1", "exec-1-1"]);
        let finished = json!({"chunk_id":"exec-1-2","terminal_status":"completed","exit_code":0,"output":"background_running"});
        assert_eq!(yield_report(&finished.to_string()), None);
        assert_eq!(yield_report("background_running"), None);
        assert_eq!(yield_report("{ not json background_running"), None);
        // `backgroundStatus` says so, whatever `visibleOutput` holds by then.
        let report = yielded(1, "exec-1-1", "w");
        let mut later = backgrounded(&report);
        later["visibleOutput"] = json!("PROBE\n");
        assert_eq!(yield_of(&later).unwrap().aliases, ["w", "1", "exec-1-1"]);
        later["backgroundStatus"]["detail"] = json!("not json");
        assert_eq!(yield_of(&later), Some(YieldReport::default()), "backgrounded, named by nothing more");
        later["backgroundStatus"]["state"] = json!("foreground");
        assert_eq!(yield_of(&later), None);
    }

    /// The live Muse Code 1.5.0 lifecycle of a yielded `bash` (session
    /// 01a28923, ords 22-121): held at its yield (rev 5), unchanged by its
    /// raw output (rev 6), released by its `backgroundTerminalCompletion`,
    /// and its terminal re-send (rev 7, `backgroundStatus` still set) says
    /// nothing and holds nothing.
    #[test]
    fn a_yielded_command_is_held_from_its_yield_until_its_completion() {
        let mut n = Normalizer::default();
        let started = n.item(&bash("t", 1, "inProgress", json!({})));
        assert!(matches!(&started[..], [AgentEvent::ToolCall { call: ToolCall::Exec { .. }, .. }]), "{started:?}");
        assert!(!n.is_background("t"));
        let report = yielded(1, "exec-1-1", "work.v1.w");
        let yielded_at = n.item(&bash("t", 5, "inProgress", backgrounded(&report)));
        assert!(
            matches!(&yielded_at[..], [AgentEvent::ToolResult { id, output: Some(o), is_error: false, .. }] if id == "t" && o == "Running in the background"),
            "{yielded_at:?}"
        );
        assert_eq!(n.background_tools["t"].aliases, ["work.v1.w", "1", "exec-1-1"]);
        assert_eq!(n.background_tools["t"].command, "sleep 120");
        let mut raw = backgrounded(&report);
        raw["visibleOutput"] = json!("PROBE\n");
        assert!(n.item(&bash("t", 6, "inProgress", raw.clone())).is_empty());
        assert!(n.is_background("t"));
        let done = n.item(&item("c", "backgroundTerminalCompletion", 1, "completed", json!({
            "turnId": null, "backgroundTerminalCompletion": {"command":"probe","exitCode":0,
            "output":"PROBE","outputTruncated":false,"terminalStatus":"completed","toolCallId":"call_t"}})));
        assert!(matches!(&done[..], [AgentEvent::ToolCall { .. }, AgentEvent::ToolResult { is_error: false, exit_code: Some(0), .. }]), "{done:?}");
        assert!(!n.is_background("t"));
        assert!(n.item(&bash("t", 7, "completed", raw)).is_empty(), "its terminal re-send says nothing more");
        assert!(!n.is_background("t") && n.background_tools.is_empty(), "and never holds it again");
    }

    /// Its terminal re-send ends it when its completion went unseen, though
    /// `backgroundStatus` still says backgrounded.
    #[test]
    fn a_yielded_commands_terminal_resend_releases_it() {
        let mut n = Normalizer::default();
        let report = yielded(1, "exec-1-1", "w");
        n.item(&bash("t", 1, "inProgress", json!({})));
        n.item(&bash("t", 5, "inProgress", backgrounded(&report)));
        assert!(n.is_background("t"));
        n.reset();
        let mut end = backgrounded(&report);
        end["visibleOutput"] = json!("PROBE\n");
        assert!(n.item(&bash("t", 7, "completed", end)).is_empty());
        assert!(!n.is_background("t"));
    }

    /// Only a command that is still running yields: a finished `jq` whose
    /// output is a report is a finished row with its output, and another
    /// tool that reports on a command (`muse.bash_input`) is never held.
    #[test]
    fn only_a_running_command_yields() {
        let mut n = Normalizer::default();
        let report = yielded(1, "exec-1-1", "w");
        n.item(&bash("jq", 1, "inProgress", json!({})));
        let finished = n.item(&bash("jq", 2, "completed", json!({"visibleOutput": report.clone()})));
        assert!(
            matches!(&finished[..], [AgentEvent::ToolResult { output: Some(o), .. }] if o == &report),
            "{finished:?}"
        );
        assert!(!n.is_background("jq"));
        let input = item("in", "toolCall", 1, "inProgress", json!({"tool":"muse.bash_input",
            "args":r#"{"session_id":1}"#,"visibleOutput":report,
            "backgroundStatus":{"state":"backgrounded","detail":report}}));
        let events = n.item(&input);
        assert!(!events.iter().any(|e| matches!(e, AgentEvent::ToolResult { .. })), "{events:?}");
        assert!(n.background_tools.is_empty());
    }

    /// A second call that yields work Muse already holds (the same
    /// `work_id`) is no second process: its ids name the first.
    #[test]
    fn the_same_work_yielded_again_is_one_process() {
        let mut n = Normalizer::default();
        n.item(&bash("t", 1, "inProgress", json!({})));
        n.item(&bash("t", 5, "inProgress", backgrounded(&yielded(1, "exec-1-1", "w"))));
        n.item(&bash("u", 1, "inProgress", json!({})));
        let again = n.item(&bash("u", 5, "inProgress", backgrounded(&yielded(1, "exec-1-3", "w"))));
        assert!(!again.iter().any(|e| matches!(e, AgentEvent::ToolResult { .. })), "{again:?}");
        assert_eq!(n.background_tools.keys().collect::<Vec<_>>(), ["t"]);
        assert_eq!(n.background_tools["t"].aliases, ["w", "1", "exec-1-1", "exec-1-3"]);
    }

    #[test]
    fn a_call_released_from_the_foreground_is_background_work() {
        let mut n = Normalizer::default();
        let args = r#"{"server":"slow","tool":"crawl"}"#;
        n.item(&item("m", "toolCall", 1, "inProgress", json!({"tool":"slow__crawl","args":args})));
        let released = n.item(&item(
            "m",
            "toolCall",
            2,
            "inProgress",
            json!({"tool":"slow__crawl","args":args,"releaseCause":"automaticYield","callId":"call_9"}),
        ));
        assert!(matches!(&released[..], [AgentEvent::ToolResult { output: Some(o), .. }] if o == "Running in the background"));
        assert!(n.is_background("m"));
        // A call never backgrounded leaves no call id behind.
        n.item(&item("t", "toolCall", 1, "inProgress", json!({"tool":"read","args":"{}","callId":"call_1"})));
        n.item(&item("t", "toolCall", 2, "completed", json!({"tool":"read","callId":"call_1"})));
        assert_eq!(n.call_items.len(), 1);
        // Muse no longer lists it: released.
        n.retain_background(&HashSet::new());
        assert!(n.background_tools.is_empty() && n.call_items.is_empty());
    }

    #[test]
    fn a_body_completion_releases_its_call_and_shows_its_result() {
        let mut n = Normalizer::default();
        let args = r#"{"server":"slow","tool":"crawl"}"#;
        n.item(&item("m", "toolCall", 1, "inProgress", json!({"tool":"slow__crawl","args":args})));
        n.item(&item(
            "m",
            "toolCall",
            2,
            "inProgress",
            json!({"tool":"slow__crawl","args":args,"releaseCause":"automaticYield","callId":"call_9"}),
        ));
        assert!(n.is_background("m"));
        n.reset();
        // Its result, joined back by `originCallId`: the call is released and
        // shows once as a finished row of the same call with Muse's summary.
        let body = item(
            "bc",
            "bodyCompletion",
            1,
            "completed",
            json!({"fallbackText":"crawl finished","bodyCompletion":{"correlation":"resolved",
                "originCallId":"call_9","receipt":false,"resultSummary":"12 pages","status":"completed"}}),
        );
        let shown = n.item(&body);
        assert!(matches!(&shown[..], [
            AgentEvent::ToolCall { id, call: ToolCall::Mcp { server, tool, .. } },
            AgentEvent::ToolResult { id: result, is_error: false, output: Some(o), exit_code: None, .. },
        ] if id == "bc" && result == "bc" && server == "slow" && tool == "crawl" && o == "12 pages"), "{shown:?}");
        assert!(n.background_tools.is_empty() && n.call_items.is_empty());
        let mut again = body.clone();
        again["revision"] = json!(2);
        assert!(n.item(&again).is_empty(), "shown once");
        // An `originCallId` on the item itself releases too; a failed one is
        // an error with the item's `fallbackText` when the summary is empty.
        let cmd = r#"{"command":"cargo build"}"#;
        n.item(&item("t", "toolCall", 1, "inProgress", json!({"tool":"bash","args":cmd,"callId":"call_2","background":true})));
        assert!(n.is_background("t"));
        let failed = n.item(&item(
            "bc2",
            "bodyCompletion",
            1,
            "completed",
            json!({"originCallId":"call_2","fallbackText":"build failed","bodyCompletion":{
                "correlation":"resolved","receipt":false,"resultSummary":"","status":"failed"}}),
        ));
        assert!(matches!(&failed[..], [
            AgentEvent::ToolCall { call: ToolCall::Exec { command, .. }, .. },
            AgentEvent::ToolResult { is_error: true, output: Some(o), .. },
        ] if command == "cargo build" && o == "build failed"), "{failed:?}");
        assert!(n.background_tools.is_empty());
        // An unresolved join (no origin) still shows its result, generically.
        let unresolved = n.item(&item(
            "bc3",
            "bodyCompletion",
            1,
            "completed",
            json!({"bodyCompletion":{"correlation":"unresolved","receipt":false,
                "resultSummary":"done","status":"completed"}}),
        ));
        assert!(matches!(&unresolved[..], [
            AgentEvent::ToolCall { call: ToolCall::Unknown { name, .. }, .. },
            AgentEvent::ToolResult { is_error: false, output: Some(o), .. },
        ] if name == "Background task" && o == "done"), "{unresolved:?}");
    }

    /// The likely order: the call's own terminal re-send first (it is no
    /// longer held), then its `bodyCompletion`, which still shows the call
    /// as its row announced it.
    #[test]
    fn a_body_completion_after_the_calls_terminal_resend_keeps_its_call() {
        let mut n = Normalizer::default();
        let args = r#"{"server":"slow","tool":"crawl"}"#;
        n.item(&item("m", "toolCall", 1, "inProgress", json!({"tool":"slow__crawl","args":args})));
        n.item(&item(
            "m",
            "toolCall",
            2,
            "inProgress",
            json!({"tool":"slow__crawl","args":args,"releaseCause":"automaticYield","callId":"call_9"}),
        ));
        assert!(n.is_background("m"));
        assert!(n.item(&item("m", "toolCall", 3, "completed", json!({"tool":"slow__crawl","callId":"call_9"}))).is_empty());
        assert!(!n.is_background("m"), "its terminal re-send ends the background work");
        n.reset();
        // Muse no longer lists it as running: its call is still kept.
        n.retain_background(&HashSet::new());
        let shown = n.item(&item(
            "bc",
            "bodyCompletion",
            1,
            "completed",
            json!({"bodyCompletion":{"correlation":"resolved","originCallId":"call_9","receipt":false,
                "resultSummary":"12 pages","status":"completed"}}),
        ));
        assert!(matches!(&shown[..], [
            AgentEvent::ToolCall { call: ToolCall::Mcp { server, tool, .. }, .. },
            AgentEvent::ToolResult { is_error: false, output: Some(o), .. },
        ] if server == "slow" && tool == "crawl" && o == "12 pages"), "{shown:?}");
        assert!(n.call_items.is_empty() && n.ended_background.is_empty());
        // Kept for so many at most.
        for k in 0..ENDED_KEPT + 3 {
            let (id, call) = (format!("x{k}"), format!("call_x{k}"));
            n.item(&item(&id, "toolCall", 1, "inProgress", json!({"tool":"bash","args":r#"{"command":"sleep 9"}"#,"callId":call.as_str(),"background":true})));
            n.item(&item(&id, "toolCall", 2, "completed", json!({"tool":"bash","callId":call.as_str()})));
        }
        assert_eq!(n.ended_background.len(), ENDED_KEPT);
    }

    #[test]
    fn a_note_is_a_part_a_retry_keeps_text_before() {
        let mut n = Normalizer::default();
        n.item(&item("m1", "agentMessage", 1, "completed", json!({"text":"Before."})));
        let note = n.item(&item("s", "systemNotice", 1, "completed", json!({"noticeSeverity":"warning","text":"careful"})));
        assert!(matches!(&note[..], [AgentEvent::Error { .. }]));
        // Nothing streamed since the note: nothing to take back.
        assert_eq!(n.attempt_reset(), None);
        // A note said by the run itself commits the same way.
        n.delta(&json!({"itemId":"m2","field":"text","delta":"cut"}));
        n.commit();
        assert_eq!(n.attempt_reset(), None);
    }

    #[test]
    fn muse_1_4_28_item_kinds_map_or_are_ignored() {
        let mut n = Normalizer::default();
        let search = n.item(&item("w", "webSearch", 1, "inProgress", json!({"text":"rust msp"})));
        assert!(matches!(&search[..], [AgentEvent::ToolCall { call: ToolCall::WebSearch { query }, .. }] if query == "rust msp"));
        let done = n.item(&item("w", "webSearch", 2, "completed", json!({"text":"rust msp"})));
        assert!(matches!(&done[..], [AgentEvent::ToolResult { is_error: false, .. }]));
        // A compaction says the context it left.
        assert_eq!(
            n.item(&item("c", "compaction", 1, "completed", json!({"tokensAfter": 12000}))),
            [AgentEvent::ContextUsage { tokens: Some(12000), window: None }]
        );
        // Notices worth a note, once.
        let warn = item("s", "systemNotice", 1, "completed", json!({"noticeSeverity":"warning","text":"Skills failed to load"}));
        assert_eq!(n.item(&warn), [AgentEvent::Error { message: "Muse: Skills failed to load".into() }]);
        let mut again = warn.clone();
        again["revision"] = json!(2);
        assert!(n.item(&again).is_empty());
        assert!(n.item(&item("i", "systemNotice", 1, "completed", json!({"noticeSeverity":"info","text":"fyi"}))).is_empty());
        let damaged = n.item(&item("d", "damagedRange", 1, "completed", json!({"damagedRange":{"missingRecords":3,"unreadableLines":1,"readableAfterAt":"x"}})));
        assert!(matches!(&damaged[..], [AgentEvent::Error { message }] if message.contains("3 earlier records")));
        assert!(n.item(&item("h", "hookRun", 1, "completed", json!({"label":"fmt","runStatus":"ok"}))).is_empty());
        let blocked = n.item(&item("h2", "hookRun", 1, "rejected", json!({"label":"guard","runStatus":"blocked","reason":"secret in diff"})));
        assert_eq!(blocked, [AgentEvent::Error { message: "Muse hook guard: secret in diff".into() }]);
        let overdue = n.item(&item("o", "overdueNotice", 1, "completed", json!({"fallbackText":"A scheduled check is overdue"})));
        assert_eq!(overdue.len(), 1);
        let feed = n.item(&item("f", "monitorFeed", 1, "completed", json!({"monitorDescription":"CI","text":"build green"})));
        assert!(matches!(&feed[..], [
            AgentEvent::ToolCall { call: ToolCall::Unknown { name, .. }, .. },
            AgentEvent::ToolResult { output: Some(o), .. },
        ] if name == "Monitor: CI" && o == "build green"));
        // Kinds this driver does not know, today's or a future one's.
        for kind in ["sideChat", "scheduledFire", "earlierHistory", "peerMessage", "someFutureKind"] {
            assert!(n.item(&item(kind, kind, 1, "completed", json!({"text":"x","fallbackText":"y"}))).is_empty(), "{kind}");
        }
    }

    #[test]
    fn a_typed_turn_error_is_said_from_its_fields() {
        let failed = |error: Value| terminal(&json!({"terminal":"failed","error":error}), false);
        // Quota: the limit and its reset time, in words pill reads.
        let (status, said) = failed(json!({"kind":"modelError","message":"You've reached your limit",
            "retryable":false,"quota":{"limitKind":"tierLimit","resetsAtMs":1796990400000_i64}}));
        assert_eq!(status, DoneStatus::Errored);
        assert_eq!(
            said.as_deref(),
            Some("Muse hit its plan usage limit; it resets at 2026-12-11T12:00:00Z. Muse said: You've reached your limit")
        );
        let quota = TurnFailure::parse(&json!({"kind":"modelError","message":"","retryable":false,
            "quota":{"limitKind":"weeklyLimit","resetsAtMs":0}})).unwrap();
        assert_eq!(quota.quota.as_ref().unwrap().limit_kind, "weeklyLimit");
        // A reset time of 0 says none: never "resets at 1970-01-01".
        assert_eq!(quota.said(), "Muse hit its weekly usage limit");
        // A limit of no kind, empty or left out, is just the usage limit.
        for (limit, said) in [
            (json!({"limitKind":""}), "Muse hit its usage limit"),
            // One this driver does not know, in words.
            (json!({"limitKind":"fiveHourLimit"}), "Muse hit its five hour usage limit"),
            (json!({"limitKind":"daily"}), "Muse hit its daily usage limit"),
            (
                json!({"resetsAtMs":1796990400000_i64}),
                "Muse hit its usage limit; it resets at 2026-12-11T12:00:00Z",
            ),
        ] {
            let quota = TurnFailure::parse(&json!({"kind":"modelError","message":"","retryable":false,
                "quota":limit})).unwrap();
            assert_eq!(quota.said(), said);
        }
        // Sign-in, a full context, a refused replay, a denied request.
        let auth = failed(json!({"kind":"authRequired","message":"no credential","retryable":false})).1.unwrap();
        assert!(auth.starts_with("Muse Code isn't signed in."), "{auth}");
        assert!(auth.ends_with("Muse said: no credential"));
        let full = failed(json!({"kind":"contextOverflow","message":"too many tokens","retryable":false})).1.unwrap();
        assert!(full.contains("context window is full"), "{full}");
        let replay = failed(json!({"kind":"reasoningReplayRefused","message":"","retryable":false})).1.unwrap();
        assert_eq!(replay, "Muse's model refused to replay this session's earlier reasoning");
        assert!(zeron_proto::is_poisoned_session_error_for(zeron_proto::HarnessId::Muse, &replay));
        let denied = failed(json!({"kind":"modelError","message":"blocked","retryable":false,"requestDenied":true})).1.unwrap();
        assert_eq!(denied, "Muse's model provider refused this request. Muse said: blocked");
        // Any other kind is Muse's own message; an empty one names the kind.
        assert_eq!(
            failed(json!({"kind":"launchError","message":"could not launch","retryable":true})).1.as_deref(),
            Some("could not launch")
        );
        assert_eq!(
            failed(json!({"kind":"configError","message":"","retryable":false})).1.as_deref(),
            Some("Muse turn failed (configError)")
        );
        // A synthesized host-death terminal carries `reason`, no error.
        assert_eq!(
            terminal(&json!({"terminal":"failed","reason":"host died"}), false).1.as_deref(),
            Some("host died")
        );
        // pill reads the limit, the sign-in and the reset time from the words.
        use zeron_proto::run_errors::{ProviderProblem, provider_problem};
        assert_eq!(provider_problem(&said.unwrap()), Some(ProviderProblem::LimitReached));
        assert_eq!(provider_problem(&auth), Some(ProviderProblem::SignedOut));
        let parsed = TurnFailure::parse(&json!({"kind":"stepLimit","message":"m","retryable":true})).unwrap();
        assert_eq!(parsed.retryable, Some(true));
        assert!(!parsed.request_denied && parsed.quota.is_none());
        assert_eq!(TurnFailure::parse(&Value::Null), None);
    }

    #[test]
    fn tool_names_map_to_typed_calls() {
        assert!(
            matches!(tool_call("write_todos", &json!({"todos":[{"content":"a","status":"in_progress"}]})),
            ToolCall::Todo { items } if items.len() == 1 && items[0].status() == TodoStatus::InProgress)
        );
        assert!(matches!(tool_call("github__create_pr", &json!({})),
            ToolCall::Mcp { server, tool, .. } if server == "github" && tool == "create_pr"));
        assert!(matches!(tool_call("web_search", &json!({"query":"q"})),
            ToolCall::WebSearch { query } if query == "q"));
    }

    /// An `apply_patch` names every file its patch changes, so a
    /// multi-file patch reaches the hub's watched paths and a delegation's
    /// changed files; a one-file patch keeps its lone `path`.
    #[test]
    fn a_patch_names_every_file_it_changes() {
        let text = "*** Begin Patch\n*** Update File: src/a.rs\n*** Add File: src/b.rs\n*** Move to: src/c.rs\n*** End Patch";
        for tool in ["apply_patch", "patch"] {
            assert_eq!(
                tool_call(tool, &json!({ "input": text })),
                ToolCall::ApplyPatch { path: None, paths: vec!["src/a.rs".into(), "src/b.rs".into(), "src/c.rs".into()] },
                "{tool}"
            );
        }
        assert_eq!(
            tool_call("apply_patch", &json!({ "paths": ["src/a.rs", "src/b.rs"] })),
            ToolCall::ApplyPatch { path: None, paths: vec!["src/a.rs".into(), "src/b.rs".into()] }
        );
        assert_eq!(
            tool_call("apply_patch", &json!({ "path": "src/a.rs", "patch": "*** Update File: src/a.rs" })),
            ToolCall::ApplyPatch { path: Some("src/a.rs".into()), paths: Vec::new() }
        );
    }
}
