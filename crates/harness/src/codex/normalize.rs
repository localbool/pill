//! Codex app-server notification/item → [`AgentEvent`] mapping, ported from
//! codex.ts's `mapItem`/notification switch.
//!
//! Tolerant by construction: both field spellings the app server has shipped
//! (`delta`/`textDelta`, `exitCode`/`exit_code`, camelCase/snake_case item
//! types) are accepted, and unknown item types map to nothing.

use serde_json::Value;
use zeron_proto::run_errors::{
    is_gateway_token_refusal, is_terminal_gateway_token_refusal,
    is_terminal_upstream_empty_completion,
};
use zeron_proto::{
    AgentEvent, DoneStatus, TodoItem, TodoStatus, ToolCall, ToolReview, ToolReviewStatus,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Phase {
    Started,
    Completed,
}

fn field<'a>(v: &'a Value, keys: &[&str]) -> Option<&'a Value> {
    keys.iter().find_map(|k| v.get(*k))
}

/// The first of `keys` holding a string that is not blank, trimmed.
fn said(v: &Value, keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|k| {
        v.get(*k)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    })
}

fn str_field(v: &Value, keys: &[&str]) -> String {
    field(v, keys)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned()
}

/// Delta text under either spelling the app server has used
/// (`delta` on agentMessage, `textDelta` on some reasoning builds).
pub(crate) fn delta_text(params: &Value) -> Option<String> {
    field(params, &["delta", "textDelta"])
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

/// Codex streams independent reasoning items and indexed parts without text
/// separators. Preserve those boundaries before the document folds deltas
/// together; otherwise adjacent Markdown headings become `**one****two**`.
/// One instance belongs to one thread, so child activity cannot split a
/// parent's in-flight paragraph.
#[derive(Default)]
pub(crate) struct ReasoningStream {
    last_part: Option<(String, bool, u64)>,
    announced_summary: Option<(String, u64)>,
    trailing_newlines: usize,
}

impl ReasoningStream {
    pub(crate) fn map(&mut self, method: &str, params: &Value) -> Vec<AgentEvent> {
        let id = item_id(params);
        let summary = method != "item/reasoning/textDelta";
        let index = field(
            params,
            if summary {
                &["summaryIndex", "summary_index"]
            } else {
                &["contentIndex", "content_index"]
            },
        )
        .and_then(Value::as_u64)
        .or_else(|| {
            self.announced_summary
                .as_ref()
                .filter(|(item, _)| summary && item == &id)
                .map(|(_, index)| *index)
        })
        .unwrap_or(0);
        if method == "item/reasoning/summaryPartAdded" {
            self.announced_summary = Some((id, index));
            return Vec::new();
        }
        let Some(text) = delta_text(params) else {
            return Vec::new();
        };
        let part = (id, summary, index);
        let mut events = Vec::new();
        if self.last_part.as_ref().is_some_and(|last| last != &part) {
            let leading_newlines = text.chars().take_while(|&c| c == '\n').count();
            let missing = 2usize.saturating_sub(self.trailing_newlines + leading_newlines);
            if missing > 0 {
                events.push(AgentEvent::ReasoningDelta {
                    text: "\n".repeat(missing),
                });
                self.trailing_newlines += missing;
            }
        }
        let trailing = text.chars().rev().take_while(|&c| c == '\n').count();
        self.trailing_newlines = if trailing == text.len() {
            self.trailing_newlines + trailing
        } else {
            trailing
        };
        self.last_part = Some(part);
        events.push(AgentEvent::ReasoningDelta { text });
        events
    }
}

/// `item/autoApprovalReview/started` and `/completed` (Auto's reviewer,
/// codex's auto-review): its verdict on the call it names, for the call's
/// part. Nothing for a review that names no call (a network check) or that
/// was aborted with its turn. (Codex marks this payload unstable: read
/// tolerantly, and an unknown status is no verdict.)
pub(crate) fn auto_review_event(params: &Value) -> Option<AgentEvent> {
    let id = str_field(params, &["targetItemId", "target_item_id"]);
    if id.is_empty() {
        return None;
    }
    let review = params.get("review")?;
    let status = match str_field(review, &["status"]).as_str() {
        "inProgress" | "in_progress" => ToolReviewStatus::Reviewing,
        "approved" => ToolReviewStatus::Approved,
        "denied" => ToolReviewStatus::Denied,
        "timedOut" | "timed_out" => ToolReviewStatus::TimedOut,
        _ => return None,
    };
    let text = |keys: &[&str]| Some(str_field(review, keys)).filter(|s| !s.trim().is_empty());
    Some(AgentEvent::ToolReviewed {
        id,
        review: ToolReview {
            status,
            risk: text(&["riskLevel", "risk_level"]),
            reason: text(&["rationale"]),
        },
    })
}

pub(crate) fn item_id(params: &Value) -> String {
    str_field(params, &["itemId", "item_id"])
}

/// `params.turn.id` on the turn/* lifecycle notifications.
pub(crate) fn turn_id(params: &Value) -> String {
    params
        .get("turn")
        .map(|t| str_field(t, &["id"]))
        .unwrap_or_default()
}

/// `params.turn.error` as display text (turn/completed carries an optional
/// error; turn/failed always should). `limits` is the account's latest
/// `account/rateLimits/updated` snapshot, for a limit error's reset time.
pub(crate) fn turn_error_message(params: &Value, limits: Option<&Value>) -> Option<String> {
    params
        .get("turn")
        .and_then(|t| t.get("error"))
        .filter(|e| !e.is_null())
        .map(|e| codex_error_text(e, limits))
}

/// What the person reads when the provider refuses Codex's credentials (a
/// 401): a missing or expired ChatGPT login, or an API key — OpenAI's or a
/// custom provider's — that is wrong or revoked. The UI offers its sign-in
/// action on this text (`zeron_proto::run_errors` matches "run codex login").
pub(crate) const SIGNED_OUT_MESSAGE: &str = "Codex's credentials were rejected. Run codex login \
     (or check the API key for your model provider), then send again.";

/// A Codex `TurnError` (`turn.error`, or an `error` notification's `error`)
/// as display text. The structured `codexErrorInfo` decides the sign-in and
/// limit cases instead of the prose (a retry note mentioning "rate limit"
/// is not a limit); `additionalDetails`, when present, says more than the
/// generic message.
pub(crate) fn codex_error_text(error: &Value, limits: Option<&Value>) -> String {
    let message = str_field(error, &["message"]);
    let details = error_details(error);
    let (code, http_status) = error_code_and_status(error);
    let limit = match (code, http_status) {
        // A 401 the pill.dev gateway answered about its own token is not the
        // provider refusing Codex's credentials: its words stand, and no
        // sign-in is offered (`zeron_proto::run_errors`).
        (Some("unauthorized"), _) | (_, Some(401)) => {
            return details
                .filter(|d| is_gateway_token_refusal(d))
                .map(str::to_owned)
                .or_else(|| is_gateway_token_refusal(&message).then_some(message))
                .unwrap_or_else(|| SIGNED_OUT_MESSAGE.to_owned());
        }
        (Some("usageLimitExceeded"), _) => Some("Usage limit reached"),
        (Some("rateLimitExceeded"), _) | (_, Some(429)) => Some("Rate limit reached"),
        _ => None,
    };
    let text = details.map(str::to_owned).unwrap_or_else(|| {
        if message.is_empty() {
            error.to_string()
        } else {
            message
        }
    });
    let Some(limit) = limit else {
        return text;
    };
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64);
    match limits.and_then(|limits| limit_reset_in(limits, now)) {
        Some(wait) => format!("{limit} — it resets in {}.", describe_wait(wait)),
        None if text.is_empty() => format!("{limit}."),
        None => format!("{limit}. {text}"),
    }
}

/// A `TurnError`'s `additionalDetails`, trimmed, when it says anything.
fn error_details(error: &Value) -> Option<&str> {
    error
        .get("additionalDetails")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|d| !d.is_empty())
}

/// A `TurnError`'s `codexErrorInfo` code and the upstream HTTP status its
/// transport variant carries: a missing or dead login fails as
/// `httpConnectionFailed { httpStatusCode: 401 }` (live, 0.164.0), the
/// pill.dev gateway's token 401 as `responseStreamDisconnected {
/// httpStatusCode: 401 }` (live, 0.167.1), and retries exhausted on a 429
/// are a rate limit.
fn error_code_and_status(error: &Value) -> (Option<&str>, Option<u64>) {
    let info = error.get("codexErrorInfo").unwrap_or(&Value::Null);
    let code = match info {
        Value::String(code) => Some(code.as_str()),
        Value::Object(variant) => variant.keys().next().map(String::as_str),
        _ => None,
    };
    let http_status = info
        .as_object()
        .and_then(|variant| variant.values().next())
        .and_then(|detail| detail.get("httpStatusCode"))
        .and_then(Value::as_u64);
    (code, http_status)
}

/// Seconds until an exhausted rate-limit window of `limits` (a
/// `RateLimitSnapshot`) resets: the latest one, since usage resumes only
/// when every exhausted window has. `None` when no window is exhausted —
/// the limit hit is one the snapshot doesn't describe.
fn limit_reset_in(limits: &Value, now: i64) -> Option<i64> {
    ["primary", "secondary"]
        .iter()
        .filter_map(|key| limits.get(*key))
        .filter(|window| {
            window
                .get("usedPercent")
                .and_then(Value::as_f64)
                .is_some_and(|used| used >= 100.0)
        })
        .filter_map(|window| window.get("resetsAt").and_then(Value::as_i64))
        .max()
        .map(|at| (at - now).max(0))
}

fn describe_wait(secs: i64) -> String {
    let minutes = (secs + 59) / 60;
    let (days, hours, minutes) = (minutes / 1440, minutes / 60 % 24, minutes % 60);
    match (days, hours, minutes) {
        (0, 0, 0) => "under a minute".into(),
        (0, 0, m) => format!("{m}m"),
        (0, h, 0) => format!("{h}h"),
        (0, h, m) => format!("{h}h {m}m"),
        (d, 0, _) => format!("{d}d"),
        (d, h, _) => format!("{d}d {h}h"),
    }
}

/// Fold a sparse `account/rateLimits/updated` snapshot into the last one:
/// a window or field the update leaves out (or null) keeps its value.
pub(crate) fn merge_rate_limits(held: &mut Option<Value>, params: &Value) {
    let Some(update) = params.get("rateLimits").and_then(Value::as_object) else {
        return;
    };
    let held = held.get_or_insert_with(|| Value::Object(Default::default()));
    if let Some(held) = held.as_object_mut() {
        for (key, value) in update {
            if !value.is_null() {
                held.insert(key.clone(), value.clone());
            }
        }
    }
}

/// An `error` notification. 0.146.x nests it (`params.error`); older builds
/// were flat (`params.message`).
pub(crate) struct ErrorNotice {
    pub(crate) message: String,
    /// Codex is retrying the request itself ("Reconnecting… 2/5"): progress,
    /// not an outcome. Missing on old builds, which only sent final errors.
    pub(crate) will_retry: bool,
    /// A 401 the pill.dev gateway answered about a token no retry can mend
    /// (`no_token`, `unknown_token`, `thread_ended`). Codex 0.167.1 ignores
    /// `x-should-retry: false` and would run all its reconnects into it
    /// (3–5, the provider's `stream_max_retries`); the harness ends the turn
    /// on the first. Never `turn_closed`: that one is good
    /// once the thread's turn opens (B50).
    pub(crate) terminal_gateway_token_refusal: bool,
    /// A 502 the pill-router answered for a turn whose upstream gave an
    /// empty completion on every target it tried (`upstream returned an
    /// empty completion on 2 targets; not trying further targets`). The same
    /// request gets the same answer every time; Codex 0.178.0 ignores
    /// `x-should-retry: false` and nests `request_max_retries` inside
    /// `stream_max_retries` (30 identical requests a turn). The harness
    /// interrupts the turn on the first. A 502 of anything else is not.
    pub(crate) terminal_upstream_refusal: bool,
}

/// What an `error` that says nothing of itself reads as: no harness's name,
/// since Codex Security's runs come through here too.
const UNSAID_ERROR: &str = "Something went wrong, but no reason was given";

pub(crate) fn error_notice(params: &Value, limits: Option<&Value>) -> ErrorNotice {
    let (message, terminal_gateway_token_refusal, terminal_upstream_refusal) =
        match params.get("error").filter(|e| e.is_object()) {
            Some(error) => {
                let (code, http_status) = error_code_and_status(error);
                let raw = str_field(error, &["message"]);
                // The structured info first; the words of a 401 when the
                // info is missing or another variant's.
                let unauthorized = code == Some("unauthorized")
                    || http_status == Some(401)
                    || error_details(error).is_some_and(says_401)
                    || says_401(&raw);
                let terminal = unauthorized
                    && (error_details(error).is_some_and(is_terminal_gateway_token_refusal)
                        || is_terminal_gateway_token_refusal(&raw));
                // The same for the router's empty-completion 502: the
                // status from the info, else in so many words.
                let is_502 = http_status == Some(502)
                    || error_details(error).is_some_and(says_502)
                    || says_502(&raw);
                let upstream = is_502
                    && (error_details(error).is_some_and(is_terminal_upstream_empty_completion)
                        || is_terminal_upstream_empty_completion(&raw));
                (codex_error_text(error, limits), terminal, upstream)
            }
            None => {
                let message = str_field(params, &["message"]);
                let terminal =
                    message.contains("401") && is_terminal_gateway_token_refusal(&message);
                let upstream =
                    message.contains("502") && is_terminal_upstream_empty_completion(&message);
                (message, terminal, upstream)
            }
        };
    ErrorNotice {
        terminal_gateway_token_refusal,
        terminal_upstream_refusal,
        message: if message.is_empty() {
            UNSAID_ERROR.into()
        } else {
            message
        },
        will_retry: params
            .get("willRetry")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    }
}

/// How a settled turn reports its error, given the last final `error`
/// notification it raised (`held`). The doc writes an error part for both
/// an [`AgentEvent::Error`] and a `Done` error, so a message goes to exactly
/// one: `turn.error` wins; a failed turn without one takes `held`; a turn
/// that did not fail keeps `held` as a standalone notice. Returns the Done
/// error and that notice.
///
/// A `turn.error` that reads as [`SIGNED_OUT_MESSAGE`] only for its 401
/// (Codex's "exceeded retry limit" once its reconnects ran out) gives way
/// to a held pill.dev gateway token refusal: the gateway's words say whose
/// token it was, and no provider sign-in fixes it.
pub(crate) fn settle_turn_error(
    params: &Value,
    held: Option<String>,
    limits: Option<&Value>,
) -> (Option<String>, Option<String>) {
    let failed = params.pointer("/turn/status").and_then(Value::as_str) == Some("failed");
    match turn_error_message(params, limits) {
        Some(error)
            if error == SIGNED_OUT_MESSAGE
                && held.as_deref().is_some_and(is_gateway_token_refusal) =>
        {
            (held, None)
        }
        Some(error) => (Some(error), None),
        None if failed => (
            Some(held.unwrap_or_else(|| "No reason given".to_owned())),
            None,
        ),
        None => (None, held),
    }
}

/// A turn's settled error, with [`SIGNED_OUT_MESSAGE`] (a 401 that said no
/// more) replaced by `gateway`: the pill.dev gateway's own token refusal
/// seen earlier in the turn, when there was one. Any other error stands.
pub(crate) fn prefer_gateway_refusal(error: String, gateway: Option<String>) -> String {
    match gateway {
        Some(gateway) if error == SIGNED_OUT_MESSAGE => gateway,
        _ => error,
    }
}

/// A turn's settled error, given `retried`: the pill-router's terminal
/// empty-completion 502 the harness interrupted the turn on. The final
/// error Codex settles with (a bare 502, "exceeded retry limit", nothing
/// about the router) gives way to the router's words, so whoever reads it
/// (the person, the hub's retry policy) sees why no retry can help. An
/// error that already says so stands.
pub(crate) fn prefer_terminal_upstream_refusal(error: String, retried: Option<String>) -> String {
    match retried {
        Some(retried) if !is_terminal_upstream_empty_completion(&error) => retried,
        _ => error,
    }
}

/// Whether `text` names an HTTP 502 status in so many words.
fn says_502(text: &str) -> bool {
    let text = text.to_ascii_lowercase();
    ["status 502", "http 502", "(502)", "502 bad gateway"]
        .iter()
        .any(|needle| text.contains(needle))
}

/// The turn an `error` notification is about (`params.turnId`); empty
/// when it does not say.
pub(crate) fn error_turn_id(params: &Value) -> String {
    str_field(params, &["turnId", "turn_id"])
}

/// Whether `text` names an HTTP 401 status in so many words.
fn says_401(text: &str) -> bool {
    let text = text.to_ascii_lowercase();
    ["status 401", "http 401", "(401)", "401 unauthorized"]
        .iter()
        .any(|needle| text.contains(needle))
}

/// `thread/tokenUsage/updated` → a [`AgentEvent::Usage`] snapshot of the LAST
/// turn's tokens (held by the session loop, emitted before `Done`).
pub(crate) fn usage_event(params: &Value) -> Option<AgentEvent> {
    let last = field(params, &["tokenUsage", "token_usage"])?.get("last")?;
    let count = |keys: &[&str]| {
        field(last, keys)
            .and_then(Value::as_u64)
            .unwrap_or_default()
    };
    Some(AgentEvent::Usage {
        input_tokens: count(&["inputTokens", "input_tokens"]),
        output_tokens: count(&["outputTokens", "output_tokens"]),
        cache_read_tokens: None,
        cache_write_tokens: None,
        reasoning_tokens: None,
    })
}

pub(crate) fn context_usage_event(params: &Value) -> Option<AgentEvent> {
    let usage = field(params, &["tokenUsage", "token_usage"])?;
    let last = usage.get("last");
    let tokens = last
        .and_then(|last| field(last, &["totalTokens", "total_tokens"]).and_then(Value::as_u64))
        .or_else(|| {
            let last = last?;
            let input = field(last, &["inputTokens", "input_tokens"])?.as_u64()?;
            Some(
                input.saturating_add(
                    field(last, &["outputTokens", "output_tokens"])
                        .and_then(Value::as_u64)
                        .unwrap_or(0),
                ),
            )
        });
    let window = field(usage, &["modelContextWindow", "model_context_window"])
        .and_then(Value::as_u64)
        .filter(|n| *n > 0);
    (tokens.is_some() || window.is_some()).then_some(AgentEvent::ContextUsage { tokens, window })
}

/// Tool-shaped Codex items must always close the lifecycle they open: started
/// opens the ToolCall, completed refreshes its metadata and resolves the same
/// stable id (port of codex.ts `toolLifecycle`).
fn tool_lifecycle(phase: Phase, id: String, call: ToolCall, is_error: bool) -> Vec<AgentEvent> {
    match phase {
        Phase::Started => vec![AgentEvent::ToolCall { id, call }],
        Phase::Completed => vec![
            AgentEvent::ToolCall {
                id: id.clone(),
                call,
            },
            AgentEvent::ToolResult {
                id,
                is_error,
                output: None,
                diff: None,
                preview_paths: Vec::new(),
                image_payloads: Vec::new(),
                exit_code: None,
            },
        ],
    }
}

/// One entry of a `fileChange` item's (or its approval request's) `changes`:
/// the file it names, how it changes it (`add`, `delete` or `update`), and
/// for an update that renames the file, where it moves to. Codex v1 sends the
/// kind as a word, v2 as `{ "type": "update", "move_path": "…" }`; an unknown
/// kind degrades to `update`, like codex.ts.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct FileChange {
    pub path: String,
    pub kind: &'static str,
    pub move_to: Option<String>,
}

impl FileChange {
    pub(crate) fn of(change: &Value) -> FileChange {
        let kind = change.get("kind");
        let word = kind.and_then(|k| k.as_str().or_else(|| k.get("type")?.as_str()));
        let kind = match word {
            Some("add") => "add",
            Some("delete") => "delete",
            _ => "update",
        };
        let path = str_field(change, &["path"]);
        let move_to = [change.get("kind"), Some(change)]
            .into_iter()
            .flatten()
            .find_map(|v| {
                ["move_path", "movePath"]
                    .iter()
                    .find_map(|k| v.get(*k)?.as_str())
            })
            .map(str::trim)
            .filter(|to| kind == "update" && !to.is_empty() && *to != path)
            .map(str::to_owned);
        FileChange {
            path,
            kind,
            move_to,
        }
    }

    /// The files it names: its own, then the one it moves to.
    pub(crate) fn paths(&self) -> impl Iterator<Item = &str> {
        std::iter::once(self.path.as_str()).chain(self.move_to.as_deref())
    }
}

/// A `fileChange` item's `changes` array reduced to the typed [`ToolCall`] the
/// UI renders: a lone `add` is a file write, a lone in-place `update` an edit,
/// anything else (deletes, moves, multi-file changes) a patch naming every
/// file it changes, a moved file by where it was and where it moves to.
fn file_change_call(changes: &[FileChange]) -> ToolCall {
    match changes {
        [
            FileChange {
                path, kind: "add", ..
            },
        ] => ToolCall::WriteFile {
            path: path.clone(),
            content: None,
        },
        [
            FileChange {
                path,
                kind: "update",
                move_to: None,
            },
        ] => ToolCall::EditFile {
            path: path.clone(),
            old_string: None,
            new_string: None,
        },
        _ => ToolCall::apply_patch(changes.iter().flat_map(FileChange::paths)),
    }
}

/// `turn/plan/updated` → the live checklist chip. Steps carry
/// `pending | inProgress | completed`; like ACP plans the update has no item
/// id, so it refreshes the singleton [`zeron_proto::LIVE_PLAN_TOOL_ID`] in place.
pub(crate) fn plan_update_events(params: &Value) -> Vec<AgentEvent> {
    let Some(plan) = params.get("plan").and_then(Value::as_array) else {
        return Vec::new();
    };
    let items = plan
        .iter()
        .map(|step| {
            TodoItem::new(
                str_field(step, &["step"]),
                TodoStatus::parse(&str_field(step, &["status"])),
            )
        })
        .collect();
    tool_lifecycle(
        Phase::Completed,
        zeron_proto::LIVE_PLAN_TOOL_ID.into(),
        ToolCall::Todo { items },
        false,
    )
}

/// Whether a function call failed: `success: false`, or a failed status.
fn tool_call_failed(item: &Value, status: &str) -> bool {
    item.get("success").and_then(Value::as_bool) == Some(false) || matches!(status, "failed" | "errored" | "error" | "declined")
}

/// The text a call returned in its `contentItems` (`inputText`/`text`
/// items), joined; none where it returned no text. Cut to the command
/// output's cap.
fn content_items_text(item: &Value) -> Option<String> {
    let joined = field(item, &["contentItems", "content_items"])
        .and_then(Value::as_array)
        .map(|a| a.as_slice())
        .unwrap_or_default()
        .iter()
        .filter_map(|c| c.get("text").and_then(Value::as_str))
        .collect::<Vec<_>>()
        .join("\n");
    zeron_proto::command_output_cap(&joined)
}

/// Whether an MCP call failed: a failed status, an `error` said, or a
/// result its own tool says is one (`isError`).
fn mcp_call_failed(item: &Value, status: &str) -> bool {
    let error = item.get("error").is_some_and(|error| !error.is_null());
    let said = item.get("result").and_then(|result| field(result, &["isError", "is_error"])).and_then(Value::as_bool);
    error || said == Some(true) || tool_call_failed(item, status)
}

/// What an MCP call came to, as text: its error's words; else its
/// result's `content`, each `text` block and each link (its name and
/// address), joined; else, where that says nothing, its
/// `structuredContent` as JSON. Never a picture's or a recording's bytes.
/// Secrets put out of sight, then cut to the command output's cap; none
/// where nothing was said.
fn mcp_result_text(item: &Value) -> Option<String> {
    let said = |value: Option<&Value>| value.filter(|value| !value.is_null()).cloned();
    if let Some(error) = said(item.get("error")) {
        let words = match error.as_str().or_else(|| error.get("message").and_then(Value::as_str)) {
            Some(words) => words.to_owned(),
            None => error.to_string(),
        };
        return zeron_proto::command_output_cap(&crate::redact_secrets(&words));
    }
    let result = said(item.get("result"))?;
    let block = |block: &Value| -> Option<String> {
        if item_type(block) == "resource_link" {
            let (name, uri) = (str_field(block, &["name"]), str_field(block, &["uri"]));
            return (!uri.is_empty()).then(|| if name.is_empty() { uri.clone() } else { format!("{name}: {uri}") });
        }
        let text = block.get("text").or_else(|| block.pointer("/resource/text")).and_then(Value::as_str)?;
        (!text.trim().is_empty()).then(|| text.to_owned())
    };
    let blocks = result.get("content").and_then(Value::as_array).map(|a| a.as_slice()).unwrap_or_default();
    let mut text = blocks.iter().filter_map(block).collect::<Vec<_>>().join("\n");
    if text.is_empty() {
        text = match (said(field(&result, &["structuredContent", "structured_content"])), result.as_str()) {
            (Some(structured), _) => structured.to_string(),
            (None, Some(words)) => words.to_owned(),
            (None, None) => String::new(),
        };
    }
    zeron_proto::command_output_cap(&crate::redact_secrets(&text))
}

pub(crate) fn item_type(item: &Value) -> &str {
    item.get("type").and_then(Value::as_str).unwrap_or("")
}

pub(super) fn is_collab_spawn(item: &Value) -> bool {
    matches!(
        item_type(item),
        "collabAgentToolCall" | "collab_agent_tool_call"
    ) && matches!(
        item.get("tool").and_then(Value::as_str),
        Some("spawnAgent" | "spawn_agent")
    )
}

/// A v1 spawn names its child in the completed result. Other collaboration
/// tools can address several receivers, but only a spawn owns a transcript.
pub(super) fn collab_spawn_child(item: &Value) -> Option<&str> {
    if !is_collab_spawn(item)
        || matches!(
            item.get("status").and_then(Value::as_str),
            Some("failed" | "errored")
        )
    {
        return None;
    }
    let receivers = field(item, &["receiverThreadIds", "receiver_thread_ids"])?.as_array()?;
    match receivers.as_slice() {
        [child] => child.as_str().filter(|id| !id.is_empty()),
        _ => None,
    }
}

/// Map one `item/started` or `item/completed` payload's item to events.
/// `agentMessage` and `reasoning` flow through their delta channels and are
/// handled by the session loop, not here.
pub(crate) fn map_item(phase: Phase, item: &Value) -> Vec<AgentEvent> {
    let id = str_field(item, &["id"]);
    let status = str_field(item, &["status"]);
    match item_type(item) {
        "imageGeneration" | "image_generation" => {
            let call = ToolCall::Unknown {
                name: "Generate image".into(),
                input: None,
            };
            if phase == Phase::Started {
                return vec![AgentEvent::ToolCall { id, call }];
            }
            // `result` can be megabytes of inline media. Never inspect, clone,
            // log, or forward it: savedPath is the sole supported source.
            let path = str_field(item, &["savedPath", "saved_path"]);
            let failure = item.get("failure").filter(|v| !v.is_null());
            let error = if let Some(failure) = failure {
                Some(
                    if matches!(
                        failure.get("type").and_then(Value::as_str),
                        Some("usageLimitExceeded" | "usage_limit_exceeded")
                    ) {
                        "Image generation usage limit exceeded"
                    } else {
                        "Image generation failed"
                    },
                )
            } else if matches!(status.as_str(), "failed" | "cancelled" | "canceled") {
                Some("Image generation failed")
            } else if path.trim().is_empty() {
                Some("Image generation completed without a saved file")
            } else {
                None
            };
            let mut events = vec![
                AgentEvent::ToolCall {
                    id: id.clone(),
                    call,
                },
                AgentEvent::ToolResult {
                    id: id.clone(),
                    is_error: error.is_some(),
                    output: None,
                    diff: None,
                    preview_paths: Vec::new(),
                    image_payloads: Vec::new(),
                    exit_code: None,
                },
            ];
            if let Some(message) = error {
                events.push(AgentEvent::Error {
                    message: message.into(),
                });
            } else {
                let name = std::path::Path::new(&path)
                    .file_name()
                    .and_then(|v| v.to_str())
                    .unwrap_or("generated.png")
                    .to_owned();
                events.push(AgentEvent::GeneratedImage {
                    id: format!("{id}:image"),
                    path,
                    name,
                    mime_type: String::new(),
                });
            }
            events
        }
        "commandExecution" | "command_execution" => match phase {
            Phase::Started => vec![AgentEvent::ToolCall {
                id,
                call: ToolCall::Exec {
                    command: str_field(item, &["command"]),
                    description: said(item, &["description", "summary"]),
                },
            }],
            Phase::Completed => {
                // Absent when the command never ran (declined) or Codex lost
                // it; the doc keeps the output's tail (see zeron-doc's
                // `command_output_tail`), this its end only.
                let exit_code = field(item, &["exitCode", "exit_code"])
                    .and_then(Value::as_i64)
                    .and_then(|code| i32::try_from(code).ok());
                let output = field(item, &["aggregatedOutput", "aggregated_output"])
                    .and_then(Value::as_str)
                    .and_then(zeron_proto::command_output_cap);
                vec![AgentEvent::ToolResult {
                    id,
                    is_error: status == "failed" || exit_code.is_some_and(|code| code != 0),
                    output,
                    diff: None,
                    preview_paths: Vec::new(),
                    image_payloads: Vec::new(),
                    exit_code,
                }]
            }
        },
        "fileChange" | "file_change" => {
            let changes: Vec<FileChange> = item
                .get("changes")
                .and_then(Value::as_array)
                .map(|a| a.as_slice())
                .unwrap_or_default()
                .iter()
                .map(FileChange::of)
                .collect();
            tool_lifecycle(
                phase,
                id,
                file_change_call(&changes),
                status == "failed" || status == "declined",
            )
        }
        // `view_image`: the model looked at an image on disk. It reads like
        // any file read, so the chip opens the file and previews the image
        // instead of the turn showing nothing (#962).
        "imageView" | "image_view" => tool_lifecycle(
            phase,
            id,
            ToolCall::ReadFile {
                path: str_field(item, &["path"]),
            },
            false,
        ),
        "mcpToolCall" | "mcp_tool_call" => match phase {
            Phase::Started => {
                let input = item.get("arguments").filter(|v| !v.is_null()).cloned();
                vec![AgentEvent::ToolCall {
                    id,
                    call: ToolCall::Mcp {
                        server: str_field(item, &["server"]),
                        tool: str_field(item, &["tool"]),
                        input,
                    },
                }]
            }
            Phase::Completed => vec![AgentEvent::ToolResult {
                id,
                is_error: mcp_call_failed(item, &status),
                output: mcp_result_text(item),
                diff: None,
                preview_paths: Vec::new(),
                image_payloads: Vec::new(),
                exit_code: None,
            }],
        },
        // A tool Codex gave the model at run time (app-server v2
        // `dynamicToolCall`: `{id, namespace, tool, arguments, status,
        // contentItems, success, durationMs}`): a server's by its
        // namespace, else by its own name; its result from its
        // `contentItems`, failed by `success: false` or a failed status.
        "dynamicToolCall" | "dynamic_tool_call" => {
            let tool = str_field(item, &["tool"]);
            let namespace = str_field(item, &["namespace"]);
            match phase {
                Phase::Started => {
                    let input = item.get("arguments").filter(|v| !v.is_null()).cloned();
                    let call = if namespace.trim().is_empty() {
                        ToolCall::Unknown { name: tool, input }
                    } else {
                        ToolCall::Mcp { server: namespace, tool, input }
                    };
                    vec![AgentEvent::ToolCall { id, call }]
                }
                Phase::Completed => vec![AgentEvent::ToolResult {
                    id,
                    is_error: tool_call_failed(item, &status),
                    output: content_items_text(item),
                    diff: None,
                    preview_paths: Vec::new(),
                    image_payloads: Vec::new(),
                    exit_code: None,
                }],
            }
        }
        "webSearch" | "web_search" => tool_lifecycle(
            phase,
            id,
            ToolCall::WebSearch {
                query: str_field(item, &["query"]),
            },
            false,
        ),
        "todoList" | "todo_list" => {
            let items = item
                .get("items")
                .and_then(Value::as_array)
                .map(|a| a.as_slice())
                .unwrap_or_default()
                .iter()
                .map(|t| {
                    let done =
                        field(t, &["completed", "done"]).and_then(Value::as_bool) == Some(true);
                    TodoItem::new(
                        str_field(t, &["text"]),
                        if done {
                            TodoStatus::Completed
                        } else {
                            TodoStatus::Pending
                        },
                    )
                })
                .collect();
            tool_lifecycle(phase, id, ToolCall::Todo { items }, false)
        }
        "error" => vec![AgentEvent::Error {
            message: str_field(item, &["message"]),
        }],
        "collabAgentToolCall" | "collab_agent_tool_call" => {
            let tool = str_field(item, &["tool"]);
            let name = if is_collab_spawn(item) {
                "Agent".to_owned()
            } else {
                match tool.as_str() {
                    "sendInput" | "send_input" => "Send agent message".to_owned(),
                    "wait" => "Wait for agents".to_owned(),
                    "closeAgent" | "close_agent" => "Close agent".to_owned(),
                    "resumeAgent" | "resume_agent" => "Resume agent".to_owned(),
                    _ => format!("Agent control: {tool}"),
                }
            };
            tool_lifecycle(
                phase,
                id,
                ToolCall::Unknown {
                    name,
                    input: Some(item.clone()),
                },
                matches!(status.as_str(), "failed" | "errored"),
            )
        }
        // A subagent spawn/lifecycle marker on the PARENT thread (multi-agent
        // v2, codex 0.146.x): the parent-feed chip for the child thread. The
        // child's own traffic routes separately (see `route_child_notification`
        // in mod.rs); this is only the spawn tool call the chip folds from.
        "subAgentActivity" | "sub_agent_activity" => {
            // A lifecycle marker has its own item id. It is not another
            // spawn; the child's turn notifications carry its terminal state.
            if !matches!(
                item.get("kind").and_then(Value::as_str),
                Some("started" | "spawned")
            ) {
                return Vec::new();
            }
            let name = str_field(item, &["agentPath"])
                .rsplit('/')
                .find(|s| !s.is_empty())
                .map(|leaf| format!("Agent: {leaf}"))
                .unwrap_or_else(|| "Agent".to_owned());
            tool_lifecycle(
                phase,
                id,
                ToolCall::Unknown {
                    name,
                    input: Some(item.clone()),
                },
                matches!(str_field(item, &["kind"]).as_str(), "failed" | "errored"),
            )
        }
        // reasoning / agentMessage flow through delta channels; the PARENT
        // feed's userMessage items are echoes of prompts we sent (already in
        // the doc). A CHILD thread's userMessage is different — the parent
        // steering its subagent — and is mapped where child items route
        // (mod.rs child branch), not here.
        _ => Vec::new(),
    }
}

/// The text of a `userMessage` thread item. Codex builds have carried both
/// shapes: a plain `text` field and a `content` array of text blocks.
pub(crate) fn user_message_text(item: &Value) -> Option<String> {
    let text = str_field(item, &["text"]);
    if !text.trim().is_empty() {
        return Some(text);
    }
    let joined: String = item
        .get("content")
        .and_then(Value::as_array)
        .map(|a| a.as_slice())
        .unwrap_or_default()
        .iter()
        .filter_map(|b| b.get("text").and_then(Value::as_str))
        .collect::<Vec<_>>()
        .join("\n\n");
    (!joined.trim().is_empty()).then_some(joined)
}

/// Whether an item starting closes the model request in flight, for a
/// retry's rewind (`error {willRetry: true}`): anything but the reply's own
/// words, a message, its reasoning or Plan mode's proposed plan (Codex
/// lifts `<proposed_plan>` out of the message mid-response). A tool call, a
/// compaction or a message given the agent: what streamed before it is no
/// longer the attempt a retry abandons.
pub(crate) fn ends_attempt(item: &Value) -> bool {
    !matches!(
        item_type(item),
        "agentMessage" | "agent_message" | "reasoning" | "plan"
    )
}

/// How long after Codex says a compaction the same one may be said again:
/// its completed `contextCompaction` item and `thread/compacted` come
/// together, in either order; two compactions are whole model calls apart.
pub(crate) const COMPACTION_ECHO: std::time::Duration = std::time::Duration::from_secs(30);

/// The compaction Codex said last: when, and its item's id where it gave
/// one. Keeps one compaction said twice to one [`AgentEvent::Compacted`].
#[derive(Debug, Default)]
pub(crate) struct CompactionSaid {
    last: Option<(tokio::time::Instant, Option<String>)>,
}

impl CompactionSaid {
    /// Whether a compaction said now (`id`, its item's, where given) is
    /// one not said yet. Said again within [`COMPACTION_ECHO`], it is the
    /// same one, unless both carry ids and they differ.
    pub(crate) fn fresh(&mut self, id: Option<&str>, now: tokio::time::Instant) -> bool {
        if let Some((at, last_id)) = self.last.clone()
            && now.saturating_duration_since(at) < COMPACTION_ECHO
        {
            let other_item = matches!((last_id.as_deref(), id), (Some(was), Some(is)) if was != is);
            if !other_item {
                // The item's id, where this word gave it and the first did not.
                if last_id.is_none() && id.is_some() {
                    self.last = Some((at, id.map(str::to_owned)));
                }
                return false;
            }
        }
        self.last = Some((now, id.map(str::to_owned)));
        true
    }
}

/// Per-child stream state, retained across parent turns and follow-up tasks.
/// Completion-only messages need the same text fallback as the root. Replayed
/// user items must not reopen a finished document or duplicate a steering entry.
#[derive(Default)]
pub(super) struct ChildStream {
    reasoning: ReasoningStream,
    streamed_text: std::collections::HashSet<String>,
    completed_items: std::collections::VecDeque<String>,
    completed_turns: std::collections::VecDeque<String>,
    settled: bool,
    /// The last final `error` notification, reported by the turn's end.
    held_error: Option<String>,
    /// The pill-router's terminal empty-completion 502 the child's turn was
    /// interrupted on ([`ChildStream::abort_upstream_retry`]): its end
    /// settles Errored with these words, not Interrupted.
    aborted_retry: Option<String>,
    /// The child's turn in flight, as its `turn/started` named it: the turn
    /// to interrupt when an `error` notification names none.
    active_turn: Option<String>,
    /// The request in flight streamed words since its last boundary
    /// ([`ends_attempt`], a turn's start or end): only then does a retry take
    /// anything back.
    attempt_streamed: bool,
}

fn remember(ids: &mut std::collections::VecDeque<String>, id: String) -> bool {
    if id.is_empty() {
        return true;
    }
    if ids.contains(&id) {
        return false;
    }
    if ids.len() == 256 {
        ids.pop_front();
    }
    ids.push_back(id);
    true
}

impl ChildStream {
    /// An `error` notification on this child: when it is a retry Codex would
    /// run into the router's terminal empty-completion 502, the words are
    /// kept for the turn's end and the turn to interrupt is returned, once a
    /// turn (`None` after the first, and for anything else): the one the
    /// notification names, else the one last started, else empty (none
    /// known: nothing can be interrupted, and the turn's end still settles
    /// Errored in the router's words).
    pub(super) fn abort_upstream_retry(&mut self, params: &Value) -> Option<String> {
        if self.settled || self.aborted_retry.is_some() {
            return None;
        }
        let notice = error_notice(params, None);
        if !(notice.will_retry && notice.terminal_upstream_refusal) {
            return None;
        }
        self.aborted_retry = Some(notice.message);
        let turn = error_turn_id(params);
        Some(if turn.is_empty() {
            self.active_turn.clone().unwrap_or_default()
        } else {
            turn
        })
    }

    pub(super) fn map(&mut self, child: &str, method: &str, params: &Value) -> Vec<AgentEvent> {
        if method == "turn/started" {
            self.attempt_streamed = false;
            let id = turn_id(params);
            if !id.is_empty() && !self.completed_turns.contains(&id) {
                self.active_turn = Some(id.clone());
            }
            if !id.is_empty() && self.completed_turns.contains(&id) {
                return Vec::new();
            }
            if self.settled {
                self.settled = false;
                // v2 followup_task starts a new child turn without echoing a
                // userMessage. Reopen the existing document without inventing
                // a user prompt or attributing an activity id as a new spawn.
                return vec![AgentEvent::Steered {
                    assistant_message_id: None,
                    next_assistant_message_id: None,
                    message_id: None,
                }];
            }
            return Vec::new();
        }
        if matches!(method, "item/started" | "item/completed") {
            let item = params.get("item").unwrap_or(&Value::Null);
            let phase = if method == "item/started" {
                Phase::Started
            } else {
                Phase::Completed
            };
            if phase == Phase::Started && ends_attempt(item) {
                self.attempt_streamed = false;
            }
            if phase == Phase::Completed
                && !remember(&mut self.completed_items, str_field(item, &["id"]))
            {
                return Vec::new();
            }
            if matches!(item_type(item), "userMessage" | "user_message") {
                return if phase == Phase::Completed {
                    user_message_text(item)
                        .map(|text| {
                            self.settled = false;
                            AgentEvent::UserMessage { text }
                        })
                        .into_iter()
                        .collect()
                } else {
                    Vec::new()
                };
            }
            if self.settled {
                return Vec::new();
            }
            if matches!(item_type(item), "agentMessage" | "agent_message") {
                if phase == Phase::Started {
                    return Vec::new();
                }
                let mut events = Vec::new();
                if !self.streamed_text.remove(&str_field(item, &["id"])) {
                    let text = str_field(item, &["text"]);
                    if !text.is_empty() {
                        events.push(AgentEvent::TextDelta { text });
                    }
                }
                events.push(AgentEvent::TextDelta {
                    text: "\n\n".into(),
                });
                return events;
            }
            return map_item(phase, item);
        }
        if self.settled {
            return Vec::new();
        }
        match method {
            "item/agentMessage/delta" => {
                let id = item_id(params);
                if !id.is_empty() && self.completed_items.contains(&id) {
                    return Vec::new();
                }
                self.streamed_text.insert(id);
                let delta: Vec<AgentEvent> = delta_text(params)
                    .map(|text| AgentEvent::TextDelta { text })
                    .into_iter()
                    .collect();
                self.attempt_streamed |= !delta.is_empty();
                delta
            }
            "item/reasoning/textDelta"
            | "item/reasoning/summaryTextDelta"
            | "item/reasoning/summaryPartAdded" => {
                let thought = self.reasoning.map(method, params);
                self.attempt_streamed |= !thought.is_empty();
                thought
            }
            "turn/completed" | "turn/failed" | "turn/aborted" | "thread/closed" => {
                if method != "thread/closed"
                    && !remember(&mut self.completed_turns, turn_id(params))
                {
                    return Vec::new();
                }
                self.settled = true;
                self.attempt_streamed = false;
                self.streamed_text.clear();
                self.active_turn = None;
                let (error, notice) = match settle_turn_error(params, self.held_error.take(), None)
                {
                    (None, held) if method == "turn/failed" => (held, None),
                    settled => settled,
                };
                // Interrupted on the router's terminal 502: it errored, in
                // the router's words, whatever Codex settled it as.
                let (error, notice) = match self.aborted_retry.take() {
                    Some(aborted) => (
                        Some(match error {
                            Some(error) => prefer_terminal_upstream_refusal(error, Some(aborted)),
                            None => aborted,
                        }),
                        notice,
                    ),
                    None => (error, notice),
                };
                let status = if method == "turn/failed"
                    || error.is_some()
                    || params.pointer("/turn/status").and_then(Value::as_str) == Some("failed")
                {
                    DoneStatus::Errored
                } else if method == "turn/aborted"
                    || params.pointer("/turn/status").and_then(Value::as_str) == Some("interrupted")
                {
                    DoneStatus::Interrupted
                } else {
                    DoneStatus::Completed
                };
                notice
                    .map(|message| AgentEvent::Error { message })
                    .into_iter()
                    .chain([AgentEvent::Done {
                        status,
                        result: None,
                        error,
                        session_id: Some(child.to_owned()),
                    }])
                    .collect()
            }
            // Same rules as the parent turn: a retry is progress, and a final
            // error is reported once, by the turn's end.
            "error" => {
                let notice = error_notice(params, None);
                if notice.will_retry {
                    tracing::debug!(
                        target: "zeron_harness::codex",
                        child, "subagent retrying: {}", notice.message
                    );
                    // The request goes again whole: what it streamed so far
                    // is not the reply. Its messages never completed, and
                    // its reasoning's paragraph state starts over with it.
                    // One refused at its start streamed nothing: nothing
                    // is taken back.
                    self.streamed_text.clear();
                    self.reasoning = ReasoningStream::default();
                    if std::mem::take(&mut self.attempt_streamed) {
                        vec![AgentEvent::AttemptReset]
                    } else {
                        Vec::new()
                    }
                } else {
                    self.held_error = Some(notice.message);
                    Vec::new()
                }
            }
            _ => Vec::new(),
        }
    }
}

/// The thread a notification is addressed to: `thread/started` carries it at
/// `params.thread.id`, everything else at `params.threadId`. `None` for
/// thread-less methods (old builds, account noise).
pub(crate) fn notification_thread_id(method: &str, params: &Value) -> Option<String> {
    if method == "thread/started" {
        return params
            .get("thread")
            .and_then(|t| t.get("id"))
            .and_then(Value::as_str)
            .map(str::to_owned);
    }
    field(params, &["threadId", "thread_id"])
        .and_then(Value::as_str)
        .map(str::to_owned)
}

/// How a notification addressed to a REGISTERED child thread is handled.
///
/// Exported and pure so the table can be asserted directly. The shape (and
/// the fail-open default) is load-bearing: two shipped bugs in t3code's codex
/// runtime came from a catch-all that swallowed everything a child emitted —
/// a child's `error` vanished (the agent card stayed running forever) and a
/// swallowed `serverRequest/resolved` left the parent's approvals stuck.
///
/// - `Subagent`: content/lifecycle attributed to the child (item lifecycles,
///   errors, closure) — mapped to tagged [`AgentEvent::Subagent`] events.
/// - `Consumed`: child bookkeeping with no parent or subagent-doc meaning,
///   plus child thread-lifecycle methods that would rewrite PARENT state if
///   let through (`thread/started` repeats, status/name/usage updates).
/// - `Parent`: pass through to the parent path — unknown methods land here BY
///   DESIGN, so a codex update that adds a notification degrades to "the
///   parent sees it", never to silent loss.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ChildRoute {
    Subagent,
    Consumed,
    Parent,
}

pub(crate) fn route_child_notification(method: &str) -> ChildRoute {
    match method {
        // Child message/reasoning deltas DO stream on this wire tagged with
        // the child's threadId (live-verified against codex-cli 0.146.1
        // multi-agent capture) — the subagent transcript is token-level live
        // without touching the rollout file. Child TURN ends are the
        // subagent's terminal signal: `thread/closed` fires only via the
        // collab close_agent tool, which real fan-outs never call
        // (live-verified — chips stayed "running" forever without this).
        "item/started"
        | "item/completed"
        | "item/agentMessage/delta"
        | "item/reasoning/textDelta"
        | "item/reasoning/summaryTextDelta"
        | "item/reasoning/summaryPartAdded"
        | "turn/started"
        | "turn/completed"
        | "turn/failed"
        | "turn/aborted"
        | "error"
        | "thread/closed" => ChildRoute::Subagent,
        // Child status bookkeeping with no subagent meaning: consumed
        // so it can never settle the PARENT turn (the exact bug class the
        // explicit table exists for).
        "thread/status/changed"
        | "thread/tokenUsage/updated"
        // Child chatter with no consumer on this wire.
        | "item/commandExecution/outputDelta"
        | "item/fileChange/outputDelta"
        | "item/fileChange/patchUpdated"
        | "item/plan/delta"
        | "turn/plan/updated"
        | "turn/diff/updated"
        | "thread/name/updated"
        | "thread/settings/updated"
        | "rawResponseItem/completed"
        // Child-owned thread lifecycle that maps onto PARENT state in a
        // naive passthrough (archived/compacted), plus repeat thread/started.
        | "thread/archived"
        | "thread/unarchived"
        | "thread/compacted"
        | "thread/started" => ChildRoute::Consumed,
        // Unknown or parent-owned (approvals bookkeeping, account noise).
        _ => ChildRoute::Parent,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A run-time tool's call as Codex 0.179's app-server says it (v2
    /// `dynamicToolCall`, `codex app-server generate-ts`): a server's tool by
    /// its namespace, else by its name; its result from its text
    /// `contentItems`; failed by `success: false` or status `failed`. Never
    /// under another call: no v2 item names a parent.
    #[test]
    fn a_dynamic_tool_call_is_said_as_its_servers_tool() {
        let started = serde_json::json!({
            "type": "dynamicToolCall", "id": "call_d1", "namespace": "pill", "tool": "item_file",
            "arguments": {"title": "t"}, "status": "inProgress", "contentItems": null, "success": null, "durationMs": null,
        });
        match map_item(Phase::Started, &started).as_slice() {
            [AgentEvent::ToolCall { id, call: ToolCall::Mcp { server, tool, input } }] => {
                assert_eq!((id.as_str(), server.as_str(), tool.as_str()), ("call_d1", "pill", "item_file"));
                assert_eq!(input.as_ref().unwrap()["title"], "t");
            }
            other => panic!("{other:?}"),
        }
        let completed = serde_json::json!({
            "type": "dynamicToolCall", "id": "call_d1", "namespace": "pill", "tool": "item_file",
            "arguments": {"title": "t"}, "status": "completed", "success": true, "durationMs": 41,
            "contentItems": [{"type": "inputText", "text": "itm_1"}, {"type": "inputImage", "imageUrl": "data:image/png;base64,AAAA"}],
        });
        assert!(matches!(
            map_item(Phase::Completed, &completed).as_slice(),
            [AgentEvent::ToolResult { id, is_error: false, output: Some(text), .. }] if id == "call_d1" && text == "itm_1"
        ));
        let mut failed = completed.clone();
        failed["success"] = serde_json::json!(false);
        failed["status"] = serde_json::json!("failed");
        assert!(matches!(map_item(Phase::Completed, &failed).as_slice(), [AgentEvent::ToolResult { is_error: true, .. }]));
        let mut no_namespace = started.clone();
        no_namespace["namespace"] = serde_json::Value::Null;
        assert!(matches!(
            map_item(Phase::Started, &no_namespace).as_slice(),
            [AgentEvent::ToolCall { call: ToolCall::Unknown { name, .. }, .. }] if name == "item_file"
        ));
        let mut said_parent = started.clone();
        said_parent["parentItemId"] = serde_json::json!("cm1");
        assert!(matches!(map_item(Phase::Started, &said_parent).as_slice(), [AgentEvent::ToolCall { .. }]), "never nested: v2 names no parent");
    }

    /// An MCP call's end as Codex's app-server says it (v2 `mcpToolCall`:
    /// `{result: {content, structuredContent}, error: {message}}`): its text
    /// and links, its structured content where there is no text, or why it
    /// failed; a picture's bytes never, and a secret put out of sight.
    #[test]
    fn an_mcp_calls_result_or_error_is_its_output() {
        let ended = |status: &str, result: Value, error: Value| {
            let item = json!({ "type": "mcpToolCall", "id": "m1", "server": "sound", "tool": "generate_audio", "arguments": {}, "status": status, "result": result, "error": error });
            match map_item(Phase::Completed, &item).as_slice() {
                [AgentEvent::ToolResult { id, is_error, output, diff: None, exit_code: None, .. }] if id == "m1" => (*is_error, output.clone()),
                other => panic!("{other:?}"),
            }
        };
        let said = r#"{"file":{"attachment_id":"att_1","url":"pill-att://att_1"},"status":"completed"}"#;
        let result = json!({
            "content": [
                { "type": "text", "text": said },
                { "type": "image", "data": "AAAABBBB", "mimeType": "image/png" },
                { "type": "resource_link", "uri": "pill-att://att_1", "name": "rain.wav", "mimeType": "audio/wav" },
            ],
            "structuredContent": { "status": "completed" },
        });
        assert_eq!(ended("completed", result, Value::Null), (false, Some(format!("{said}\nrain.wav: pill-att://att_1"))));
        // Nothing but structured content: said as JSON.
        assert_eq!(ended("completed", json!({ "content": [], "structuredContent": { "task_id": "snd_1" } }), Value::Null), (false, Some(r#"{"task_id":"snd_1"}"#.into())));
        // A tool's own error, the call's own, and one with no words.
        let refused = json!({ "content": [{ "type": "text", "text": "sound task not found" }], "isError": true });
        assert_eq!(ended("completed", refused, Value::Null), (true, Some("sound task not found".into())));
        assert_eq!(ended("failed", Value::Null, json!({ "message": "timed out with Bearer abc123" })), (true, Some("timed out with Bearer [REDACTED]".into())));
        assert_eq!(ended("failed", Value::Null, Value::Null), (true, None));
        assert_eq!(ended("completed", json!({ "content": [{ "type": "image", "data": "AAAA" }] }), Value::Null), (false, None));
        // Held to the cap, its end kept.
        let long = format!("{}end", "x".repeat(zeron_proto::COMMAND_OUTPUT_CAP + 100));
        let (_, kept) = ended("completed", json!({ "content": [{ "type": "text", "text": long }] }), Value::Null);
        let kept = kept.unwrap();
        assert!(kept.len() == zeron_proto::COMMAND_OUTPUT_CAP && kept.ends_with("end"));
    }
    use serde_json::json;

    /// One compaction Codex says twice (its item and `thread/compacted`, in
    /// either order, or its item again) is said once; another item, or one
    /// past the echo window, is a compaction of its own.
    #[test]
    fn a_compaction_said_twice_is_said_once() {
        let t0 = tokio::time::Instant::now();
        let soon = t0 + std::time::Duration::from_secs(1);
        let later = t0 + COMPACTION_ECHO + std::time::Duration::from_secs(1);

        let mut said = CompactionSaid::default();
        assert!(said.fresh(Some("cc-1"), t0), "the item");
        assert!(!said.fresh(None, soon), "thread/compacted after it");
        assert!(!said.fresh(Some("cc-1"), soon), "the item again");
        assert!(said.fresh(Some("cc-2"), soon), "another item");
        assert!(said.fresh(None, later + COMPACTION_ECHO), "a later compaction");

        let mut said = CompactionSaid::default();
        assert!(said.fresh(None, t0), "thread/compacted first");
        assert!(!said.fresh(Some("cc-1"), soon), "its item after it");
        assert!(said.fresh(Some("cc-2"), soon), "another item after the id was learned");
        assert!(said.fresh(None, later + COMPACTION_ECHO), "past the window");
    }

    #[test]
    fn auto_review_notifications_become_reviews_on_their_call() {
        let completed = json!({
            "threadId": "t", "turnId": "u", "reviewId": "r", "targetItemId": "call_1",
            "review": { "status": "denied", "riskLevel": "high", "rationale": "Deletes files outside the workspace." },
            "action": { "type": "command", "command": "rm -rf ~/x", "cwd": "/w", "source": "shell" }
        });
        assert_eq!(
            auto_review_event(&completed),
            Some(AgentEvent::ToolReviewed {
                id: "call_1".into(),
                review: ToolReview {
                    status: ToolReviewStatus::Denied,
                    risk: Some("high".into()),
                    reason: Some("Deletes files outside the workspace.".into()),
                },
            })
        );
        let started = json!({ "targetItemId": "call_1", "review": { "status": "inProgress" } });
        assert!(matches!(
            auto_review_event(&started),
            Some(AgentEvent::ToolReviewed {
                review: ToolReview {
                    status: ToolReviewStatus::Reviewing,
                    risk: None,
                    reason: None
                },
                ..
            })
        ));
        // A network check names no call; an aborted review is no verdict.
        assert_eq!(
            auto_review_event(&json!({ "targetItemId": null, "review": { "status": "approved" } })),
            None
        );
        assert_eq!(
            auto_review_event(&json!({ "targetItemId": "c", "review": { "status": "aborted" } })),
            None
        );
    }

    #[test]
    fn reasoning_parts_preserve_chunking_and_existing_paragraph_breaks() {
        let mut stream = ReasoningStream::default();
        let mut text = String::new();
        for params in [
            json!({"itemId":"r1", "contentIndex":0, "textDelta":"**First"}),
            json!({"itemId":"r1", "contentIndex":0, "textDelta":" heading**\n"}),
            json!({"itemId":"r1", "contentIndex":1, "delta":"\nSecond paragraph.\n\n"}),
            // An empty delta must not consume the next item's boundary.
            json!({"itemId":"r2", "contentIndex":0, "delta":""}),
            json!({"item_id":"r2", "content_index":0, "delta":"Third paragraph."}),
        ] {
            for event in stream.map("item/reasoning/textDelta", &params) {
                if let AgentEvent::ReasoningDelta { text: delta } = event {
                    text.push_str(&delta);
                }
            }
        }
        assert_eq!(
            text,
            "**First heading**\n\nSecond paragraph.\n\nThird paragraph."
        );
    }

    #[test]
    fn user_message_text_accepts_both_shapes() {
        assert_eq!(
            user_message_text(&json!({"text": "steer"})),
            Some("steer".into())
        );
        assert_eq!(
            user_message_text(&json!({"content": [
                {"type": "text", "text": "a"},
                {"type": "text", "text": "b"},
            ]})),
            Some("a\n\nb".into())
        );
        assert_eq!(user_message_text(&json!({"text": "  "})), None);
        assert_eq!(user_message_text(&json!({})), None);
    }

    #[test]
    fn delta_accepts_both_spellings() {
        assert_eq!(delta_text(&json!({"delta": "a"})), Some("a".into()));
        assert_eq!(delta_text(&json!({"textDelta": "b"})), Some("b".into()));
        assert_eq!(delta_text(&json!({"delta": ""})), None);
        assert_eq!(delta_text(&json!({})), None);
    }

    /// A command's aggregated output and exit code ride its result, and the
    /// doc keeps only their tail: 10 lines / 1 KB, flagged, redacted.
    #[test]
    fn command_execution_output_folds_to_a_short_tail() {
        let output: String = (1..=400)
            .map(|i| format!("line {i}: compiling crate-{i}\n"))
            .collect::<String>()
            + "error: GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789 rejected\n";
        let mut parts = Vec::new();
        for event in map_item(
            Phase::Started,
            &json!({"type": "commandExecution", "id": "c1", "command": "cargo build"}),
        )
        .into_iter()
        .chain(map_item(
            Phase::Completed,
            &json!({"type": "commandExecution", "id": "c1", "status": "failed",
                    "exitCode": 101, "aggregatedOutput": output}),
        )) {
            zeron_doc::fold_event_into_parts(&mut parts, &event);
        }
        let zeron_doc::MessagePart::Tool {
            is_error,
            output: Some(tail),
            output_bytes,
            output_truncated,
            exit_code,
            ..
        } = &parts[0]
        else {
            panic!("no tail: {parts:?}");
        };
        assert!(*is_error);
        assert_eq!(*exit_code, Some(101));
        assert!(*output_truncated);
        assert_eq!(*output_bytes, Some(output.len() as u64));
        assert!(tail.lines().count() <= 10, "{} lines", tail.lines().count());
        assert!(tail.len() <= 1024, "{} bytes", tail.len());
        assert!(tail.contains("line 400: compiling crate-400"));
        assert!(!tail.contains("line 300:"));
        assert!(!tail.contains("ghp_abcdef"), "token survived: {tail}");
        assert!(tail.contains("[redacted]"));
    }

    /// Codex's other tools (an MCP call here) still leave no output in the doc.
    #[test]
    fn a_non_command_tool_keeps_no_output() {
        let mut parts = Vec::new();
        for event in [
            AgentEvent::ToolCall {
                id: "m1".into(),
                call: ToolCall::Mcp {
                    server: "s".into(),
                    tool: "t".into(),
                    input: None,
                },
            },
            AgentEvent::ToolResult {
                image_payloads: Vec::new(),
                preview_paths: Vec::new(),
                id: "m1".into(),
                is_error: false,
                output: Some("secret file contents\n".repeat(10)),
                diff: None,
                exit_code: Some(0),
            },
        ] {
            zeron_doc::fold_event_into_parts(&mut parts, &event);
        }
        assert!(matches!(
            &parts[0],
            zeron_doc::MessagePart::Tool {
                output: None,
                output_bytes: None,
                exit_code: None,
                output_truncated: false,
                resolved: true,
                ..
            }
        ));
    }

    /// A command item carries the model's own words for it when it has
    /// them (`description`, else `summary`); none when blank or absent.
    #[test]
    fn command_execution_keeps_its_description() {
        let started = |item: Value| match map_item(Phase::Started, &item).as_slice() {
            [AgentEvent::ToolCall { call, .. }] => call.clone(),
            other => panic!("{other:?}"),
        };
        assert_eq!(
            started(
                json!({"type": "commandExecution", "id": "c1", "command": "cargo test", "description": " Run the tests "})
            ),
            ToolCall::Exec {
                command: "cargo test".into(),
                description: Some("Run the tests".into())
            }
        );
        assert_eq!(
            started(
                json!({"type": "command_execution", "id": "c1", "command": "ls", "summary": "List files"})
            ),
            ToolCall::Exec {
                command: "ls".into(),
                description: Some("List files".into())
            }
        );
        assert_eq!(
            started(
                json!({"type": "commandExecution", "id": "c1", "command": "ls", "description": "", "summary": ["not text"]})
            ),
            ToolCall::Exec {
                command: "ls".into(),
                description: None
            }
        );
    }

    #[test]
    fn command_execution_maps_exit_code_to_error() {
        let started = map_item(
            Phase::Started,
            &json!({"type": "commandExecution", "id": "c1", "command": "ls"}),
        );
        assert_eq!(
            started,
            vec![AgentEvent::ToolCall {
                id: "c1".into(),
                call: ToolCall::Exec {
                    command: "ls".into(),
                    description: None,
                },
            }]
        );
        let completed = map_item(
            Phase::Completed,
            &json!({"type": "command_execution", "id": "c1", "status": "completed", "exit_code": 2}),
        );
        assert_eq!(
            completed,
            vec![AgentEvent::ToolResult {
                id: "c1".into(),
                is_error: true,
                output: None,
                diff: None,
                preview_paths: Vec::new(),
                image_payloads: Vec::new(),
                exit_code: Some(2),
            }]
        );
    }

    #[test]
    fn file_change_variants_map_to_typed_calls() {
        let add = map_item(
            Phase::Started,
            &json!({"type": "fileChange", "id": "f1", "changes": [{"path": "/a.rs", "kind": "add"}]}),
        );
        assert_eq!(
            add,
            vec![AgentEvent::ToolCall {
                id: "f1".into(),
                call: ToolCall::WriteFile {
                    path: "/a.rs".into(),
                    content: None
                },
            }]
        );
        let update = map_item(
            Phase::Completed,
            &json!({"type": "fileChange", "id": "f2", "status": "declined",
                    "changes": [{"path": "/b.rs", "kind": "update"}]}),
        );
        assert_eq!(
            update,
            vec![
                AgentEvent::ToolCall {
                    id: "f2".into(),
                    call: ToolCall::EditFile {
                        path: "/b.rs".into(),
                        old_string: None,
                        new_string: None
                    },
                },
                AgentEvent::ToolResult {
                    id: "f2".into(),
                    is_error: true,
                    output: None,
                    diff: None,
                    preview_paths: Vec::new(),
                    image_payloads: Vec::new(),
                    exit_code: None,
                },
            ]
        );
        let multi = map_item(
            Phase::Started,
            &json!({"type": "fileChange", "id": "f3",
                    "changes": [{"path": "/a"}, {"path": "/b", "kind": "delete"}]}),
        );
        assert_eq!(
            multi,
            vec![AgentEvent::ToolCall {
                id: "f3".into(),
                call: ToolCall::ApplyPatch {
                    path: None,
                    paths: vec!["/a".into(), "/b".into()],
                },
            }]
        );
    }

    /// Codex v2 sends each change's kind as `{ type, move_path }`: a moved
    /// file is named by where it was and where it moves to, so its chip and
    /// a delegation's changed files keep its destination.
    #[test]
    fn v2_file_change_kinds_keep_a_moved_files_destination() {
        let call = |changes: Value| match map_item(
            Phase::Started,
            &json!({"type": "fileChange", "id": "f", "changes": changes}),
        )
        .as_slice()
        {
            [AgentEvent::ToolCall { call, .. }] => call.clone(),
            other => panic!("{other:?}"),
        };
        assert_eq!(
            call(json!([{"path": "/w/a.rs", "kind": {"type": "add"}, "diff": "+x"}])),
            ToolCall::WriteFile {
                path: "/w/a.rs".into(),
                content: None
            }
        );
        assert_eq!(
            call(json!([{"path": "/w/a.rs", "kind": {"type": "update", "move_path": null}}])),
            ToolCall::EditFile {
                path: "/w/a.rs".into(),
                old_string: None,
                new_string: None
            }
        );
        let moved = ToolCall::ApplyPatch {
            path: None,
            paths: vec!["/w/old.rs".into(), "/w/new.rs".into()],
        };
        assert_eq!(
            call(
                json!([{"path": "/w/old.rs", "kind": {"type": "update", "move_path": "/w/new.rs"}}])
            ),
            moved
        );
        assert_eq!(
            call(
                json!([{"path": "/w/old.rs", "kind": {"type": "update", "movePath": "/w/new.rs"}}])
            ),
            moved
        );
        // A move onto itself, or a blank one, is an edit in place.
        assert_eq!(
            call(json!([{"path": "/w/a.rs", "kind": {"type": "update", "move_path": "/w/a.rs"}}])),
            ToolCall::EditFile {
                path: "/w/a.rs".into(),
                old_string: None,
                new_string: None
            }
        );
        assert_eq!(
            call(json!([{"path": "/w/a.rs", "kind": {"type": "update", "move_path": " "}}])),
            ToolCall::EditFile {
                path: "/w/a.rs".into(),
                old_string: None,
                new_string: None
            }
        );
        // Several changes, a delete and a move among them, each file once, in order.
        assert_eq!(
            call(json!([
                {"path": "/w/a.rs", "kind": {"type": "delete"}},
                {"path": "/w/b.rs", "kind": {"type": "update", "move_path": "/w/c.rs"}},
                {"path": "/w/c.rs", "kind": {"type": "update", "move_path": null}},
            ])),
            ToolCall::ApplyPatch {
                path: None,
                paths: vec!["/w/a.rs".into(), "/w/b.rs".into(), "/w/c.rs".into()],
            }
        );
        // Only an update moves a file; an unknown kind is an update.
        let change = FileChange::of(
            &json!({"path": "/w/a.rs", "kind": {"type": "add", "move_path": "/w/b.rs"}}),
        );
        assert_eq!(change.paths().collect::<Vec<_>>(), ["/w/a.rs"]);
        let change = FileChange::of(&json!({"path": "/w/a.rs", "kind": {"type": "rename"}}));
        assert_eq!(change.kind, "update");
    }

    #[test]
    fn image_view_maps_to_a_file_read() {
        let read = ToolCall::ReadFile {
            path: "/Users/me/Documents/Codex/mockup.png".into(),
        };
        for kind in ["imageView", "image_view"] {
            let item =
                json!({"type": kind, "id": "v1", "path": "/Users/me/Documents/Codex/mockup.png"});
            assert_eq!(
                map_item(Phase::Started, &item),
                vec![AgentEvent::ToolCall {
                    id: "v1".into(),
                    call: read.clone(),
                }]
            );
            assert_eq!(
                map_item(Phase::Completed, &item),
                vec![
                    AgentEvent::ToolCall {
                        id: "v1".into(),
                        call: read.clone(),
                    },
                    AgentEvent::ToolResult {
                        id: "v1".into(),
                        is_error: false,
                        output: None,
                        diff: None,
                        preview_paths: Vec::new(),
                        image_payloads: Vec::new(),
                        exit_code: None,
                    },
                ]
            );
        }
    }

    #[test]
    fn plan_update_maps_to_the_live_checklist_with_in_progress() {
        let events = plan_update_events(&json!({
            "threadId": "t", "turnId": "u", "explanation": null,
            "plan": [
                { "step": "read", "status": "completed" },
                { "step": "fix", "status": "inProgress" },
                { "step": "test", "status": "pending" },
            ],
        }));
        assert_eq!(
            events,
            vec![
                AgentEvent::ToolCall {
                    id: zeron_proto::LIVE_PLAN_TOOL_ID.into(),
                    call: ToolCall::Todo {
                        items: vec![
                            TodoItem::new("read", TodoStatus::Completed),
                            TodoItem::new("fix", TodoStatus::InProgress),
                            TodoItem::new("test", TodoStatus::Pending),
                        ]
                    },
                },
                AgentEvent::ToolResult {
                    id: zeron_proto::LIVE_PLAN_TOOL_ID.into(),
                    is_error: false,
                    output: None,
                    diff: None,
                    preview_paths: Vec::new(),
                    image_payloads: Vec::new(),
                    exit_code: None,
                },
            ]
        );
        assert!(plan_update_events(&json!({ "threadId": "t" })).is_empty());
    }

    #[test]
    fn usage_reads_last_snapshot_under_both_spellings() {
        assert_eq!(
            usage_event(&json!({"tokenUsage": {"last": {"inputTokens": 42, "outputTokens": 7}}})),
            Some(AgentEvent::Usage {
                input_tokens: 42,
                output_tokens: 7,
                cache_read_tokens: None,
                cache_write_tokens: None,
                reasoning_tokens: None,
            })
        );
        assert_eq!(
            usage_event(&json!({"token_usage": {"last": {"input_tokens": 1, "output_tokens": 2}}})),
            Some(AgentEvent::Usage {
                input_tokens: 1,
                output_tokens: 2,
                cache_read_tokens: None,
                cache_write_tokens: None,
                reasoning_tokens: None,
            })
        );
        assert_eq!(usage_event(&json!({})), None);
    }

    #[test]
    fn v1_spawns_and_controls_have_distinct_roles() {
        for tool in ["spawnAgent", "spawn_agent"] {
            let mut item = json!({"type":"collabAgentToolCall", "id":"spawn", "tool":tool,
                "status":"completed", "receiverThreadIds":["child"], "model":"child-model"});
            assert_eq!(collab_spawn_child(&item), Some("child"));
            let events = map_item(Phase::Completed, &item);
            assert!(matches!(&events[0], AgentEvent::ToolCall { call, .. }
                if call.is_subagent_spawn() && call.subagent_model() == Some("child-model")));
            assert!(matches!(
                &events[1],
                AgentEvent::ToolResult {
                    is_error: false,
                    ..
                }
            ));
            item["status"] = "failed".into();
            assert_eq!(collab_spawn_child(&item), None);
            assert!(matches!(
                map_item(Phase::Completed, &item).last(),
                Some(AgentEvent::ToolResult { is_error: true, .. })
            ));
        }
        for tool in [
            "sendInput",
            "send_input",
            "wait",
            "closeAgent",
            "resumeAgent",
            "futureControl",
        ] {
            let item = json!({"type":"collabAgentToolCall", "id":"control", "tool":tool,
                "receiverThreadIds":["child"]});
            assert_eq!(collab_spawn_child(&item), None);
            assert!(
                matches!(&map_item(Phase::Started, &item)[0], AgentEvent::ToolCall { call, .. } if !call.is_subagent_spawn())
            );
        }
        for receivers in [json!([]), json!(["one", "two"]), json!([""])] {
            assert_eq!(
                collab_spawn_child(
                    &json!({"type":"collabAgentToolCall", "tool":"spawnAgent", "receiverThreadIds":receivers})
                ),
                None
            );
        }
    }

    #[test]
    fn activity_updates_are_not_spawns_in_either_item_phase() {
        for kind in [
            "interacted",
            "completed",
            "failed",
            "errored",
            "futureActivity",
        ] {
            let item = json!({"type":"subAgentActivity", "id":"activity", "kind":kind,
                "agentThreadId":"child", "agentPath":"/root/alpha"});
            assert!(map_item(Phase::Started, &item).is_empty());
            assert!(map_item(Phase::Completed, &item).is_empty());
        }
    }

    #[test]
    fn sub_agent_activity_maps_to_a_named_parent_chip() {
        let started = map_item(
            Phase::Started,
            &json!({"type": "subAgentActivity", "id": "call_1", "kind": "started",
                    "agentThreadId": "child-1", "agentPath": "/root/alpha"}),
        );
        assert_eq!(started.len(), 1);
        assert!(matches!(
            &started[0],
            AgentEvent::ToolCall { id, call: ToolCall::Unknown { name, .. } }
                if id == "call_1" && name == "Agent: alpha"
        ));
        let completed = map_item(
            Phase::Completed,
            &json!({"type": "subAgentActivity", "id": "call_1", "kind": "started",
                    "agentThreadId": "child-1", "agentPath": "/root/alpha"}),
        );
        assert!(matches!(
            completed.last(),
            Some(AgentEvent::ToolResult { id, is_error: false, .. }) if id == "call_1"
        ));
    }

    #[test]
    fn child_routing_table_fails_open_to_parent() {
        // Child content/lifecycle → the subagent path, deltas included
        // (live-verified: child threads stream them on this wire).
        for m in [
            "item/started",
            "item/completed",
            "item/agentMessage/delta",
            "item/reasoning/textDelta",
            "error",
            "thread/closed",
        ] {
            assert_eq!(route_child_notification(m), ChildRoute::Subagent, "{m}");
        }
        // Child TURN ENDS are the subagent's terminal signal…
        for m in ["turn/completed", "turn/aborted", "turn/failed"] {
            assert_eq!(route_child_notification(m), ChildRoute::Subagent, "{m}");
        }
        // A child turn start can reopen a completed assignment. It must never
        // reach the parent turn router.
        assert_eq!(
            route_child_notification("turn/started"),
            ChildRoute::Subagent
        );
        // Child-owned thread lifecycle would rewrite parent state — consumed.
        for m in ["thread/archived", "thread/compacted", "thread/started"] {
            assert_eq!(route_child_notification(m), ChildRoute::Consumed, "{m}");
        }
        // Unknown methods degrade to "parent sees it", never silent loss
        // (the two-shipped-bugs rule).
        for m in [
            "serverRequest/resolved",
            "thread/somethingBrandNew",
            "account/rateLimits/updated",
        ] {
            assert_eq!(route_child_notification(m), ChildRoute::Parent, "{m}");
        }
    }

    #[test]
    fn notification_thread_ids_read_both_shapes() {
        assert_eq!(
            notification_thread_id("thread/started", &json!({"thread": {"id": "th-c"}})),
            Some("th-c".into())
        );
        assert_eq!(
            notification_thread_id(
                "turn/completed",
                &json!({"threadId": "th-1", "turn": {"id": "t"}})
            ),
            Some("th-1".into())
        );
        assert_eq!(
            notification_thread_id("error", &json!({"message": "x"})),
            None
        );
    }

    #[test]
    fn turn_error_extraction() {
        assert_eq!(
            turn_error_message(
                &json!({"turn": {"id": "t", "error": {"message": "boom"}}}),
                None
            ),
            Some("boom".into())
        );
        assert_eq!(
            turn_error_message(&json!({"turn": {"id": "t"}}), None),
            None
        );
        assert_eq!(
            turn_error_message(&json!({"turn": {"error": null}}), None),
            None
        );
        // The longer explanation wins over the generic message.
        assert_eq!(
            turn_error_message(
                &json!({"turn": {"error": {"message": "stream error", "additionalDetails": "  upstream 502 from the model  "}}}),
                None
            ),
            Some("upstream 502 from the model".into())
        );
    }

    #[test]
    fn structured_error_info_decides_sign_in_and_limit_text() {
        use zeron_proto::run_errors::{ProviderProblem, provider_problem};
        let signed_out = codex_error_text(
            &json!({"message": "401 Unauthorized: token_expired", "codexErrorInfo": "unauthorized"}),
            None,
        );
        assert_eq!(signed_out, SIGNED_OUT_MESSAGE);
        // Live 0.164.0 with no login at all: the 401 rides a transport variant.
        assert_eq!(
            codex_error_text(
                &json!({"message": "unexpected status 401 Unauthorized: Missing bearer or basic authentication in header", "codexErrorInfo": {"httpConnectionFailed": {"httpStatusCode": 401}}, "additionalDetails": null}),
                None
            ),
            SIGNED_OUT_MESSAGE
        );
        assert_eq!(
            provider_problem(&signed_out),
            Some(ProviderProblem::SignedOut)
        );
        // A 401 is not always a ChatGPT login: API-key users are told too.
        assert!(signed_out.contains("API key"), "{signed_out}");

        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs() as i64;
        let limits = json!({
            "primary": {"usedPercent": 100, "resetsAt": now + 2 * 3600 + 14 * 60 - 5},
            "secondary": {"usedPercent": 40, "resetsAt": now + 6 * 86400},
        });
        let limited = codex_error_text(
            &json!({"message": "You've hit your usage limit.", "codexErrorInfo": "usageLimitExceeded"}),
            Some(&limits),
        );
        assert_eq!(limited, "Usage limit reached — it resets in 2h 14m.");
        assert_eq!(
            provider_problem(&limited),
            Some(ProviderProblem::LimitReached)
        );
        // No exhausted window known: keep Codex's own explanation.
        assert_eq!(
            codex_error_text(
                &json!({"message": "Slow down", "codexErrorInfo": "rateLimitExceeded"}),
                None
            ),
            "Rate limit reached. Slow down"
        );
        // Retries exhausted on a 429 are a rate limit too.
        assert!(
            codex_error_text(
                &json!({"message": "exceeded retry limit", "codexErrorInfo": {"responseTooManyFailedAttempts": {"httpStatusCode": 429}}}),
                None
            )
            .starts_with("Rate limit reached")
        );
        // Prose alone never classifies: a 500 that mentions limits stays as is.
        assert_eq!(
            codex_error_text(
                &json!({"message": "internal error near rate limit middleware", "codexErrorInfo": {"responseTooManyFailedAttempts": {"httpStatusCode": 500}}}),
                None
            ),
            "internal error near rate limit middleware"
        );
    }

    #[test]
    fn rate_limit_updates_merge_sparsely() {
        let mut held = None;
        merge_rate_limits(
            &mut held,
            &json!({"rateLimits": {"primary": {"usedPercent": 10, "resetsAt": 5}, "secondary": {"usedPercent": 1}}}),
        );
        merge_rate_limits(
            &mut held,
            &json!({"rateLimits": {"primary": {"usedPercent": 100, "resetsAt": 7}, "secondary": null}}),
        );
        let held = held.unwrap();
        assert_eq!(held["primary"]["usedPercent"], 100);
        assert_eq!(held["secondary"]["usedPercent"], 1);
        assert_eq!(limit_reset_in(&held, 0), Some(7));
        assert_eq!(describe_wait(0), "under a minute");
        assert_eq!(describe_wait(3600), "1h");
        assert_eq!(describe_wait(3 * 86400 + 5 * 3600), "3d 5h");
    }

    /// The pill.dev gateway's own-token 401s, as Codex 0.167.1 reports them
    /// (live: attempt 1/5 of its reconnects, `responseStreamDisconnected`
    /// with the 401, the gateway's words in `additionalDetails`): never
    /// "run codex login", and only `no_token`, `unknown_token` and
    /// `thread_ended` end the turn at once. `turn_closed` keeps its words
    /// and is let retry (B50); a provider's own 401 is still a sign-out.
    #[test]
    fn a_gateway_token_401_keeps_its_words_and_only_three_are_terminal() {
        use zeron_proto::run_errors::provider_problem;
        const URL: &str = ", url: http://127.0.0.1:4100/v1/responses";
        for (code, words, terminal) in [
            (
                "unknown_token",
                "pill.dev gateway: the token belongs to no thread",
                true,
            ),
            (
                "no_token",
                "pill.dev gateway: the request carries no token",
                true,
            ),
            (
                "thread_ended",
                "pill.dev gateway: the token's thread has ended",
                true,
            ),
            (
                "turn_closed",
                "pill.dev gateway: the token's thread has no open turn",
                false,
            ),
        ] {
            let said = format!("unexpected status 401 Unauthorized: {words}{URL}");
            let shapes = [
                // Live 0.167.1: the words in `additionalDetails`.
                json!({"error": {"message": "Reconnecting... 1/5", "codexErrorInfo": {"responseStreamDisconnected": {"httpStatusCode": 401}}, "additionalDetails": said}, "willRetry": true, "threadId": "t", "turnId": "u"}),
                // The words in `message`, `unauthorized` for the code.
                json!({"error": {"message": said, "codexErrorInfo": "unauthorized", "additionalDetails": null}, "willRetry": true, "threadId": "t", "turnId": "u"}),
                // A transport variant with no details.
                json!({"error": {"message": said, "codexErrorInfo": {"httpConnectionFailed": {"httpStatusCode": 401}}}, "willRetry": true}),
                // Old builds: flat.
                json!({"message": said, "willRetry": true}),
            ];
            for params in shapes {
                let notice = error_notice(&params, None);
                assert!(notice.will_retry, "{code}: {params}");
                assert_eq!(notice.message, said, "{code}: {params}");
                assert_ne!(notice.message, SIGNED_OUT_MESSAGE, "{code}");
                assert_eq!(provider_problem(&notice.message), None, "{code}");
                assert_eq!(
                    notice.terminal_gateway_token_refusal, terminal,
                    "{code}: {params}"
                );
                // And as `turn.error` at the turn's end.
                if let Some(error) = params.get("error") {
                    assert_eq!(
                        turn_error_message(&json!({"turn": {"error": error}}), None),
                        Some(said.clone()),
                        "{code}"
                    );
                }
            }
        }

        // A provider's own 401: still a sign-out, never terminal here.
        for params in [
            json!({"error": {"message": "401 Unauthorized: token_expired", "codexErrorInfo": "unauthorized"}, "willRetry": true}),
            json!({"error": {"message": "Reconnecting... 1/5", "codexErrorInfo": {"responseStreamDisconnected": {"httpStatusCode": 401}}, "additionalDetails": "unexpected status 401 Unauthorized: Missing bearer or basic authentication in header"}, "willRetry": true}),
            json!({"message": "unexpected status 401 Unauthorized", "willRetry": true}),
        ] {
            let notice = error_notice(&params, None);
            assert!(!notice.terminal_gateway_token_refusal, "{params}");
            if params.get("error").is_some() {
                assert_eq!(notice.message, SIGNED_OUT_MESSAGE, "{params}");
            }
        }

        // The gateway's words without a 401 are no token refusal of it.
        for params in [
            json!({"error": {"message": "pill.dev gateway: the token belongs to no thread", "codexErrorInfo": {"responseStreamDisconnected": {"httpStatusCode": 503}}}, "willRetry": true}),
            json!({"message": "pill.dev gateway: the token belongs to no thread", "willRetry": true}),
            json!({"error": {"message": "Reconnecting... 2/5 (rate limit)"}, "willRetry": true}),
        ] {
            assert!(
                !error_notice(&params, None).terminal_gateway_token_refusal,
                "{params}"
            );
        }
    }

    /// A nested `TurnError` whose 401 is said only in words (no
    /// `codexErrorInfo`, or another variant's without the status) is still a
    /// 401: a terminal gateway refusal in it ends the turn at once. Without a
    /// 401 in its info or words it is not; `turn_closed` never is.
    #[test]
    fn a_nested_401_named_only_in_words_is_still_terminal() {
        const WORDS: &str = "pill.dev gateway: the token belongs to no thread";
        for said in [
            format!(
                "unexpected status 401 Unauthorized: {WORDS}, url: http://127.0.0.1:4100/v1/responses"
            ),
            format!("HTTP 401: {WORDS}"),
            format!("pill API error (401): {WORDS}"),
            format!("401 UNAUTHORIZED {WORDS}"),
        ] {
            for params in [
                json!({"error": {"message": "Reconnecting... 1/3", "codexErrorInfo": null, "additionalDetails": said}, "willRetry": true}),
                json!({"error": {"message": said, "codexErrorInfo": "other"}, "willRetry": true}),
                json!({"error": {"message": "Reconnecting... 1/3", "codexErrorInfo": {"responseStreamDisconnected": {}}, "additionalDetails": said}, "willRetry": true}),
            ] {
                let notice = error_notice(&params, None);
                assert!(notice.terminal_gateway_token_refusal, "{params}");
                assert!(notice.message.contains(WORDS), "{params}");
            }
        }
        for params in [
            // Another status, and no 401 in the words.
            json!({"error": {"message": "Reconnecting... 1/3", "codexErrorInfo": {"responseStreamDisconnected": {"httpStatusCode": 503}}, "additionalDetails": format!("unexpected status 503 Service Unavailable: {WORDS}")}, "willRetry": true}),
            json!({"error": {"message": WORDS, "codexErrorInfo": null}, "willRetry": true}),
            // A 401 in words, but turn_closed.
            json!({"error": {"message": "Reconnecting... 1/3", "codexErrorInfo": null, "additionalDetails": "unexpected status 401 Unauthorized: pill.dev gateway: the token's thread has no open turn"}, "willRetry": true}),
        ] {
            assert!(
                !error_notice(&params, None).terminal_gateway_token_refusal,
                "{params}"
            );
        }
    }

    /// Codex's reconnects ran out on a gateway token 401 (`turn_closed`
    /// raced past them): the turn's own error says only "exceeded retry
    /// limit" with the 401, which alone reads as [`SIGNED_OUT_MESSAGE`]. The
    /// gateway's words, held from the last notice or from a retried one,
    /// win: no "run codex login", no "Log in". Any other error stands.
    #[test]
    fn a_bare_401_turn_error_gives_way_to_the_gateways_words() {
        use zeron_proto::run_errors::provider_problem;
        const WORDS: &str = "unexpected status 401 Unauthorized: pill.dev gateway: the token's thread has no open turn, url: http://127.0.0.1:4100/v1/responses";
        let bare = json!({"turn": {"id": "t", "status": "failed", "error": {"message": "exceeded retry limit", "codexErrorInfo": {"responseStreamDisconnected": {"httpStatusCode": 401}}}}});
        assert_eq!(
            turn_error_message(&bare, None).as_deref(),
            Some(SIGNED_OUT_MESSAGE)
        );
        // Held from the final notice.
        let (error, notice) = settle_turn_error(&bare, Some(WORDS.into()), None);
        assert_eq!((error.as_deref(), notice), (Some(WORDS), None));
        assert_eq!(provider_problem(WORDS), None);
        // Held words that are not the gateway's leave the sign-out as is.
        assert_eq!(
            settle_turn_error(&bare, Some("stream disconnected".into()), None),
            (Some(SIGNED_OUT_MESSAGE.into()), None)
        );
        assert_eq!(
            settle_turn_error(&bare, None, None),
            (Some(SIGNED_OUT_MESSAGE.into()), None)
        );
        // A retried refusal replaces only the bare sign-out.
        assert_eq!(
            prefer_gateway_refusal(SIGNED_OUT_MESSAGE.into(), Some(WORDS.into())),
            WORDS
        );
        assert_eq!(
            prefer_gateway_refusal(SIGNED_OUT_MESSAGE.into(), None),
            SIGNED_OUT_MESSAGE
        );
        assert_eq!(
            prefer_gateway_refusal("Rate limit reached.".into(), Some(WORDS.into())),
            "Rate limit reached."
        );
        // A turn.error carrying its own words keeps them.
        let worded = json!({"turn": {"id": "t", "status": "failed", "error": {"message": WORDS, "codexErrorInfo": "unauthorized"}}});
        assert_eq!(
            settle_turn_error(&worded, Some("held".into()), None),
            (Some(WORDS.into()), None)
        );
    }

    const ROUTER_EMPTY: &str = "upstream returned an empty completion on 2 targets; not trying further targets (last: empty completion from upstream (stop_reason=end_turn, output_tokens=4)).";

    /// pill-router's empty-completion 502 as Codex 0.178.0 reports it live
    /// (`responseStreamDisconnected { httpStatusCode: 502 }`, the router's
    /// words in `additionalDetails`), in its other shapes, and flat on old
    /// builds: a terminal upstream refusal, said in the router's words. A
    /// 502 of anything else, a 503 or 401 with the words, or the words with
    /// no 502 are not.
    #[test]
    fn the_routers_empty_completion_502_is_a_terminal_upstream_refusal() {
        let said = format!(
            "unexpected status 502 Bad Gateway: {ROUTER_EMPTY}, url: http://127.0.0.1:4100/v1/responses"
        );
        for params in [
            // Live 0.178.0.
            json!({"error": {"message": "Reconnecting... 1/5", "codexErrorInfo": {"responseStreamDisconnected": {"httpStatusCode": 502}}, "additionalDetails": said}, "willRetry": true, "threadId": "t", "turnId": "u"}),
            // The status only in the words.
            json!({"error": {"message": "Reconnecting... 2/5", "codexErrorInfo": null, "additionalDetails": said}, "willRetry": true}),
            json!({"error": {"message": said, "codexErrorInfo": "other"}, "willRetry": true}),
            // Old builds: flat.
            json!({"message": said, "willRetry": true}),
        ] {
            let notice = error_notice(&params, None);
            assert!(notice.will_retry, "{params}");
            assert!(notice.terminal_upstream_refusal, "{params}");
            assert!(!notice.terminal_gateway_token_refusal, "{params}");
            assert!(notice.message.contains(ROUTER_EMPTY), "{params}: {}", notice.message);
        }
        assert_eq!(
            error_turn_id(&json!({"turnId": "u", "threadId": "t"})),
            "u"
        );
        assert_eq!(error_turn_id(&json!({"threadId": "t"})), "");

        for params in [
            // A 502 of anything else.
            json!({"error": {"message": "Reconnecting... 1/5", "codexErrorInfo": {"responseStreamDisconnected": {"httpStatusCode": 502}}, "additionalDetails": "unexpected status 502 Bad Gateway: upstream connect error"}, "willRetry": true}),
            json!({"message": "unexpected status 502 Bad Gateway", "willRetry": true}),
            // The words under another status.
            json!({"error": {"message": "Reconnecting... 1/5", "codexErrorInfo": {"responseStreamDisconnected": {"httpStatusCode": 503}}, "additionalDetails": format!("unexpected status 503 Service Unavailable: {ROUTER_EMPTY}")}, "willRetry": true}),
            json!({"error": {"message": "Reconnecting... 1/5", "codexErrorInfo": {"responseStreamDisconnected": {"httpStatusCode": 401}}, "additionalDetails": format!("unexpected status 401 Unauthorized: {ROUTER_EMPTY}")}, "willRetry": true}),
            // The words with no status at all.
            json!({"error": {"message": ROUTER_EMPTY, "codexErrorInfo": null}, "willRetry": true}),
            json!({"message": ROUTER_EMPTY, "willRetry": true}),
        ] {
            assert!(
                !error_notice(&params, None).terminal_upstream_refusal,
                "{params}"
            );
        }
    }

    /// The turn's final error after the harness interrupted it on the
    /// router's 502 (a bare 502, "exceeded retry limit") gives way to the
    /// router's words; one that already says them stands, and nothing
    /// changes without a retried refusal.
    #[test]
    fn a_bare_final_error_gives_way_to_the_routers_words() {
        let said = format!("unexpected status 502 Bad Gateway: {ROUTER_EMPTY}");
        for bare in ["exceeded retry limit, last status: 502 Bad Gateway", "502 Bad Gateway", "No reason given"] {
            assert_eq!(
                prefer_terminal_upstream_refusal(bare.into(), Some(said.clone())),
                said,
                "{bare}"
            );
            assert_eq!(prefer_terminal_upstream_refusal(bare.into(), None), bare);
        }
        let own = format!("stream error: {ROUTER_EMPTY}");
        assert_eq!(
            prefer_terminal_upstream_refusal(own.clone(), Some(said.clone())),
            own
        );
    }

    /// A child's turn retrying into the router's 502: it is interrupted
    /// once (the turn named), and its end settles Errored in the router's
    /// words, not Interrupted. A generic 502 asks nothing.
    #[test]
    fn a_childs_router_502_settles_it_errored() {
        let said = format!("unexpected status 502 Bad Gateway: {ROUTER_EMPTY}");
        let retry = json!({"error": {"message": "Reconnecting... 1/5", "codexErrorInfo": {"responseStreamDisconnected": {"httpStatusCode": 502}}, "additionalDetails": said}, "willRetry": true, "threadId": "c", "turnId": "ct"});
        let mut stream = ChildStream::default();
        stream.map("c", "turn/started", &json!({"threadId": "c", "turn": {"id": "ct"}}));
        assert_eq!(stream.abort_upstream_retry(&retry).as_deref(), Some("ct"));
        assert_eq!(stream.abort_upstream_retry(&retry), None, "once a turn");
        assert!(stream.map("c", "error", &retry).is_empty());
        let events = stream.map(
            "c",
            "turn/completed",
            &json!({"threadId": "c", "turn": {"id": "ct", "status": "interrupted"}}),
        );
        match events.as_slice() {
            [AgentEvent::Done { status, error, .. }] => {
                assert_eq!(*status, DoneStatus::Errored);
                assert_eq!(error.as_deref(), Some(said.as_str()));
            }
            other => panic!("{other:?}"),
        }

        // An error naming no turn: the one last started is interrupted.
        let unnamed = json!({"error": {"message": "Reconnecting... 1/5", "codexErrorInfo": {"responseStreamDisconnected": {"httpStatusCode": 502}}, "additionalDetails": said}, "willRetry": true, "threadId": "c"});
        let mut fallback = ChildStream::default();
        fallback.map("c", "turn/started", &json!({"threadId": "c", "turn": {"id": "ct-2"}}));
        assert_eq!(fallback.abort_upstream_retry(&unnamed).as_deref(), Some("ct-2"));
        // Neither named nor started: no turn to interrupt, and its end
        // still settles Errored in the router's words.
        let mut unknown = ChildStream::default();
        assert_eq!(unknown.abort_upstream_retry(&unnamed).as_deref(), Some(""));
        let events = unknown.map("c", "turn/failed", &json!({"threadId": "c", "turn": {"id": "", "status": "failed"}}));
        match events.as_slice() {
            [AgentEvent::Done { status, error, .. }] => {
                assert_eq!(*status, DoneStatus::Errored);
                assert_eq!(error.as_deref(), Some(said.as_str()));
            }
            other => panic!("{other:?}"),
        }
        // A settled turn is no longer the one to interrupt.
        fallback.map("c", "turn/completed", &json!({"threadId": "c", "turn": {"id": "ct-2", "status": "interrupted"}}));
        fallback.map("c", "turn/started", &json!({"threadId": "c", "turn": {"id": "ct-3"}}));
        assert_eq!(fallback.abort_upstream_retry(&unnamed).as_deref(), Some("ct-3"));

        let mut generic = ChildStream::default();
        let other = json!({"error": {"message": "Reconnecting... 1/5", "codexErrorInfo": {"responseStreamDisconnected": {"httpStatusCode": 502}}, "additionalDetails": "unexpected status 502 Bad Gateway"}, "willRetry": true, "threadId": "c", "turnId": "ct"});
        assert_eq!(generic.abort_upstream_retry(&other), None);
        let events = generic.map(
            "c",
            "turn/completed",
            &json!({"threadId": "c", "turn": {"id": "ct", "status": "interrupted"}}),
        );
        assert!(
            matches!(events.as_slice(), [AgentEvent::Done { status: DoneStatus::Interrupted, error: None, .. }]),
            "{events:?}"
        );
    }

    #[test]
    fn error_notices_separate_retries_from_final_errors() {
        let retry = error_notice(
            &json!({"error": {"message": "Reconnecting... 2/5 (rate limit)"}, "willRetry": true, "threadId": "t", "turnId": "u"}),
            None,
        );
        assert!(retry.will_retry);
        let last = error_notice(&json!({"message": "flat legacy error"}), None);
        assert!(!last.will_retry);
        assert_eq!(last.message, "flat legacy error");
        assert_eq!(error_notice(&json!({}), None).message, "Something went wrong, but no reason was given");

        // turn.error wins and the held notice is dropped (never both).
        let failed = json!({"turn": {"id": "t", "status": "failed", "error": {"message": "boom"}}});
        assert_eq!(
            settle_turn_error(&failed, Some("held".into()), None),
            (Some("boom".into()), None)
        );
        // A failed turn without its own error takes the held one.
        let bare = json!({"turn": {"id": "t", "status": "failed"}});
        assert_eq!(
            settle_turn_error(&bare, Some("held".into()), None),
            (Some("held".into()), None)
        );
        assert_eq!(
            settle_turn_error(&bare, None, None),
            (Some("No reason given".into()), None)
        );
        // A turn that did not fail keeps it as a notice.
        let done = json!({"turn": {"id": "t", "status": "completed"}});
        assert_eq!(
            settle_turn_error(&done, Some("held".into()), None),
            (None, Some("held".into()))
        );
    }

    #[test]
    fn child_retry_notices_vanish_and_final_errors_report_once() {
        let mut stream = ChildStream::default();
        // A retry shows nothing (and, nothing streamed, takes nothing back).
        assert!(
            stream
                .map(
                    "c",
                    "error",
                    &json!({"error": {"message": "Reconnecting... 1/5"}, "willRetry": true})
                )
                .is_empty()
        );
        assert!(
            stream
                .map(
                    "c",
                    "error",
                    &json!({"error": {"message": "stream failed"}, "willRetry": false})
                )
                .is_empty()
        );
        let events = stream.map(
            "c",
            "turn/completed",
            &json!({"turn": {"id": "ct", "status": "failed", "error": {"message": "stream failed"}}}),
        );
        assert_eq!(
            events,
            vec![AgentEvent::Done {
                status: DoneStatus::Errored,
                result: None,
                error: Some("stream failed".into()),
                session_id: Some("c".into()),
            }]
        );
    }
}

#[cfg(test)]
mod context_tests {
    use super::*;
    use serde_json::json;

    /// A child's stream cut mid-reply, then `willRetry`: the subagent's
    /// transcript holds the retried answer alone. The retry re-sends the
    /// whole request, so a message it completed is said again too; the
    /// tool step before the request stays.
    #[test]
    fn a_child_retry_drops_what_the_cut_stream_said() {
        let mut stream = ChildStream::default();
        let mut parts = Vec::new();
        let mut feed = |method: &str, params: Value| {
            for event in stream.map("c", method, &params) {
                zeron_doc::fold_event_into_parts(&mut parts, &event);
            }
        };
        feed(
            "item/agentMessage/delta",
            json!({"itemId": "m0", "delta": "Checking files..."}),
        );
        feed(
            "item/completed",
            json!({"item": {"type": "agentMessage", "id": "m0", "text": "Checking files..."}}),
        );
        feed(
            "item/started",
            json!({"item": {"type": "commandExecution", "id": "c1", "command": "ls"}}),
        );
        feed(
            "item/completed",
            json!({"item": {"type": "commandExecution", "id": "c1", "status": "completed", "exitCode": 0, "aggregatedOutput": "a\n"}}),
        );
        feed(
            "item/reasoning/summaryTextDelta",
            json!({"itemId": "r1", "delta": "hmm"}),
        );
        feed(
            "item/agentMessage/delta",
            json!({"itemId": "m1", "delta": "Commentary."}),
        );
        feed(
            "item/completed",
            json!({"item": {"type": "agentMessage", "id": "m1", "text": "Commentary."}}),
        );
        feed(
            "item/agentMessage/delta",
            json!({"itemId": "m2", "delta": "PARTIAL-TRUNC"}),
        );
        feed(
            "error",
            json!({"error": {"message": "Reconnecting... 1/5", "codexErrorInfo": "responseStreamDisconnected"}, "willRetry": true}),
        );
        feed(
            "item/agentMessage/delta",
            json!({"itemId": "m3", "delta": "Commentary."}),
        );
        feed(
            "item/completed",
            json!({"item": {"type": "agentMessage", "id": "m3", "text": "Commentary."}}),
        );
        feed(
            "item/agentMessage/delta",
            json!({"itemId": "m4", "delta": "1027"}),
        );
        feed(
            "item/completed",
            json!({"item": {"type": "agentMessage", "id": "m4", "text": "1027"}}),
        );
        let text: Vec<&str> = parts
            .iter()
            .filter_map(|p| match p {
                zeron_doc::MessagePart::Text { text, .. } => Some(text.as_str()),
                zeron_doc::MessagePart::Tool { id, .. } => Some(id.as_str()),
                zeron_doc::MessagePart::Reasoning { .. } => Some("reasoning"),
                _ => None,
            })
            .collect();
        assert_eq!(
            text,
            vec!["Checking files...\n\n", "c1", "Commentary.\n\n1027\n\n"]
        );
    }

    /// A message the abandoned request had begun streaming never
    /// completed: when the retry sends it completion-only (no deltas), its
    /// text still lands, once.
    #[test]
    fn a_child_retry_forgets_the_abandoned_message_s_deltas() {
        let mut stream = ChildStream::default();
        let mut parts = Vec::new();
        let mut feed = |method: &str, params: Value| {
            for event in stream.map("c", method, &params) {
                zeron_doc::fold_event_into_parts(&mut parts, &event);
            }
        };
        feed(
            "item/agentMessage/delta",
            json!({"itemId": "m1", "delta": "PART"}),
        );
        feed(
            "error",
            json!({"error": {"message": "Reconnecting... 1/5"}, "willRetry": true}),
        );
        feed(
            "item/completed",
            json!({"item": {"type": "agentMessage", "id": "m1", "text": "whole"}}),
        );
        assert!(matches!(
            &parts[..],
            [zeron_doc::MessagePart::Text { text, .. }] if text == "whole\n\n"
        ));
    }

    /// Plan mode's proposed plan starting mid-response is the reply's own
    /// words (P1-H residual P2-B): a retry after it still takes the
    /// preamble back, never glued to its retried copy.
    #[test]
    fn a_plan_starting_is_not_an_attempt_boundary() {
        assert!(!ends_attempt(&json!({"type": "plan", "id": "p1"})));
        assert!(ends_attempt(&json!({"type": "commandExecution", "id": "c1"})));
        let mut stream = ChildStream::default();
        let mut parts = Vec::new();
        let mut events = Vec::new();
        let mut feed = |method: &str, params: Value| {
            for event in stream.map("c", method, &params) {
                zeron_doc::fold_event_into_parts(&mut parts, &event);
                events.push(event);
            }
        };
        feed(
            "item/agentMessage/delta",
            json!({"itemId": "m0", "delta": "Drafting a plan."}),
        );
        feed(
            "item/started",
            json!({"item": {"type": "plan", "id": "p1", "text": ""}}),
        );
        feed(
            "error",
            json!({"error": {"message": "Reconnecting... 1/5"}, "willRetry": true}),
        );
        feed(
            "item/agentMessage/delta",
            json!({"itemId": "m1", "delta": "Drafting a plan."}),
        );
        assert!(events.contains(&AgentEvent::AttemptReset), "{events:?}");
        let text: String = parts
            .iter()
            .filter_map(|p| match p {
                zeron_doc::MessagePart::Text { text, .. } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(text, "Drafting a plan.");
    }

    /// A retry refused at its request's start (after a tool step closed the
    /// last request, before a word streamed) takes nothing back: the
    /// finished words before the step stay.
    #[test]
    fn a_child_retry_at_a_requests_start_takes_nothing_back() {
        let mut stream = ChildStream::default();
        let mut parts = Vec::new();
        let mut events = Vec::new();
        let mut feed = |method: &str, params: Value| {
            for event in stream.map("c", method, &params) {
                zeron_doc::fold_event_into_parts(&mut parts, &event);
                events.push(event);
            }
        };
        feed(
            "item/agentMessage/delta",
            json!({"itemId": "m0", "delta": "Checking."}),
        );
        feed(
            "item/started",
            json!({"item": {"type": "commandExecution", "id": "c1", "command": "ls"}}),
        );
        feed(
            "item/completed",
            json!({"item": {"type": "commandExecution", "id": "c1", "status": "completed", "exitCode": 0}}),
        );
        feed(
            "error",
            json!({"error": {"message": "Reconnecting... 1/5 (429)"}, "willRetry": true}),
        );
        feed(
            "item/agentMessage/delta",
            json!({"itemId": "m1", "delta": "Found it."}),
        );
        assert!(!events.contains(&AgentEvent::AttemptReset), "{events:?}");
        let text: Vec<&str> = parts
            .iter()
            .filter_map(|p| match p {
                zeron_doc::MessagePart::Text { text, .. } => Some(text.as_str()),
                zeron_doc::MessagePart::Tool { id, .. } => Some(id.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(text, vec!["Checking.", "c1", "Found it."]);
    }
    #[test]
    fn context_uses_latest_call_not_thread_total() {
        assert_eq!(
            context_usage_event(&json!({"tokenUsage": {
                "last": {"totalTokens": 42000}, "total": {"totalTokens": 900000}, "modelContextWindow": 200000
            }})),
            Some(AgentEvent::ContextUsage {
                tokens: Some(42000),
                window: Some(200000)
            })
        );
        assert_eq!(
            context_usage_event(&json!({"token_usage": {
                "last": {"input_tokens": 0, "output_tokens": 0}, "model_context_window": 0
            }})),
            Some(AgentEvent::ContextUsage {
                tokens: Some(0),
                window: None
            })
        );
        assert_eq!(
            context_usage_event(&json!({"tokenUsage": {"total": {"totalTokens": 100}}})),
            None
        );
    }
}

#[cfg(test)]
mod generated_image_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn image_generation_lifecycle_ignores_inline_result_and_preserves_ids() {
        for (kind, path_key) in [
            ("imageGeneration", "savedPath"),
            ("image_generation", "saved_path"),
        ] {
            let mut item = json!({"id":"img-1", "type":kind, "status":"completed", "result":"INLINE_IMAGE_SENTINEL".repeat(200_000), "revisedPrompt":"private prompt", "failure":null});
            item[path_key] = json!("/codex/generated_images/picture.png");
            let started = map_item(Phase::Started, &item);
            assert_eq!(
                started,
                vec![AgentEvent::ToolCall {
                    id: "img-1".into(),
                    call: ToolCall::Unknown {
                        name: "Generate image".into(),
                        input: None
                    }
                }]
            );
            let completed = map_item(Phase::Completed, &item);
            assert_eq!(completed.len(), 3);
            assert_eq!(completed[0], started[0]);
            assert!(
                matches!(&completed[1], AgentEvent::ToolResult { id, is_error: false, output: None, .. } if id == "img-1")
            );
            assert!(
                matches!(&completed[2], AgentEvent::GeneratedImage { id, path, name, .. } if id == "img-1:image" && path == "/codex/generated_images/picture.png" && name == "picture.png")
            );
            assert_eq!(map_item(Phase::Completed, &item), completed);
            let wire = serde_json::to_string(&completed).unwrap();
            assert!(wire.len() < 500);
            assert!(!wire.contains("INLINE_IMAGE_SENTINEL"));
            assert!(!wire.contains("private prompt"));
        }
    }

    #[test]
    fn image_generation_errors_resolve_the_chip_without_an_image() {
        for (extra, expected) in [
            (
                json!({"failure":{"type":"usageLimitExceeded"}, "savedPath":"/must/not/use.png"}),
                "Image generation usage limit exceeded",
            ),
            (
                json!({"failure":{"type":"futureFailure","message":"untrusted payload"}}),
                "Image generation failed",
            ),
            (
                json!({"status":"failed", "savedPath":"/must/not/use.png"}),
                "Image generation failed",
            ),
            (
                json!({"savedPath":null}),
                "Image generation completed without a saved file",
            ),
            (
                json!({"savedPath":"  "}),
                "Image generation completed without a saved file",
            ),
            (json!({}), "Image generation completed without a saved file"),
        ] {
            let mut item = json!({"type":"imageGeneration", "id":"i", "status":"completed", "result":"INLINE_SENTINEL"});
            item.as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            let events = map_item(Phase::Completed, &item);
            assert_eq!(events.len(), 3);
            assert!(matches!(events[0], AgentEvent::ToolCall { .. }));
            assert!(matches!(
                events[1],
                AgentEvent::ToolResult { is_error: true, .. }
            ));
            assert_eq!(
                events[2],
                AgentEvent::Error {
                    message: expected.into()
                }
            );
        }
    }
}
