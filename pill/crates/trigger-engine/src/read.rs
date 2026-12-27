//! What a poll came back with: a program's output, or an MCP tool's answer,
//! read as its trigger's manifest says; or why it is neither a page nor a
//! state.

use pill_proto::integrations_exec::{trigger_items_path_ok, IntegrationRunOutput, McpPollRun, TriggerOrder, EXEC_OUTPUT_MOST};
use pill_proto::wire::IntegrationTriggerRun;
use pill_proto::{json_path, parse_poll_items, retry_after_secs, says_rate_limited, ROUTINE_ERROR_MAX};
use serde_json::Value;

use crate::take::{state_in, StateRead};

/// How a poll did not pass anything on.
#[derive(Debug, PartialEq, Eq)]
pub enum PollMiss {
    /// It was told to wait: what it said, for its `Retry-After`.
    RateLimited(String),
    Failed(String),
}

/// Said in place of a program's or a server's own words where its trigger's
/// manifest names the only fields that may be read (`field_allowlist`): any of
/// them may hold another.
const WITHHELD: &str = "what it said is not kept, as only some fields of what it answers may be read";
/// How a miss heads the reason a server gave, and what it last printed.
const ITS_REASON: &str = "` failed: ";
const ITS_LAST_WORDS: &str = " (stderr: ";

/// Whether what a run's program or server says may be said again in part.
pub(crate) fn may_quote(run: &IntegrationTriggerRun) -> bool {
    run.how.field_allowlist.is_empty()
}

/// Told to wait: in its own words, or (`quote` false) for how long alone.
fn told_to_wait(said: &str, quote: bool) -> PollMiss {
    PollMiss::RateLimited(match retry_after_secs(said) {
        _ if quote => said.to_owned(),
        Some(secs) => format!("Retry-After: {secs}"),
        None => "it was told to wait".to_owned(),
    })
}

/// A miss as its run may say it: where its manifest names the only fields
/// that may be read, without what a server answered or printed.
pub fn withheld(run: &IntegrationTriggerRun, miss: PollMiss) -> PollMiss {
    match miss {
        miss if may_quote(run) => miss,
        PollMiss::RateLimited(said) => told_to_wait(&said, false),
        // Cut at whichever comes first: past it, either may be its own words.
        PollMiss::Failed(said) => PollMiss::Failed(match (said.find(ITS_REASON), said.find(ITS_LAST_WORDS)) {
            (Some(reason), last) if last.is_none_or(|last| reason < last) => format!("{}{ITS_REASON}{WITHHELD}", &said[..reason]),
            (_, Some(last)) => said[..last].to_owned(),
            _ => said,
        }),
    }
}

/// The last `max` bytes of a text, from a character's start.
fn last_bytes(text: &str, max: usize) -> &str {
    let mut at = text.len().saturating_sub(max);
    while !text.is_char_boundary(at) {
        at += 1;
    }
    &text[at..]
}

/// What a poll's run said, read as its trigger reads its page
/// ([`poll_items`]): its events oldest first, or why not.
pub fn read_poll(out: &IntegrationRunOutput, run: &IntegrationTriggerRun) -> Result<Vec<serde_json::Value>, PollMiss> {
    match poll_stdout(out, run)? {
        Some(stdout) => poll_items(stdout, run.items_path.as_deref(), run.order).map_err(PollMiss::Failed),
        None => Ok(Vec::new()),
    }
}

/// What a poll that worked printed, whole; none where it says it found
/// nothing, in a way its manifest names (`empty_exit`, or `empty_stdout` of one
/// that ended with 0); or why it did not work. One that ended with a code its
/// manifest accepts (`accepted_exit_codes`) worked when it printed one whole
/// JSON object or array, and nothing less.
pub(crate) fn poll_stdout<'a>(out: &'a IntegrationRunOutput, run: &IntegrationTriggerRun) -> Result<Option<&'a str>, PollMiss> {
    if out.exit_code != Some(0) {
        // Its quiet ending, as its manifest names it: found nothing, no
        // failure (jira-cli's `issue list`). A cut stderr is still read: the
        // words it holds are its program's own.
        if run.empty_exit.as_ref().is_some_and(|quiet| quiet.matches(out.exit_code, &out.stdout, &out.stderr)) {
            return Ok(None);
        }
        let accepted = !out.truncated && out.exit_code.is_some_and(|code| run.how.accepted_exit_codes.contains(&code));
        if accepted && serde_json::from_str::<Value>(out.stdout.trim()).is_ok_and(|answer| answer.is_object() || answer.is_array()) {
            return Ok(Some(&out.stdout));
        }
        let said = if out.stderr.trim().is_empty() { out.stdout.trim() } else { out.stderr.trim() };
        let said = last_bytes(said, ROUTINE_ERROR_MAX / 2).to_owned();
        let quote = may_quote(run);
        if says_rate_limited(&said) {
            return Err(told_to_wait(&said, quote));
        }
        let said = if quote { said } else { WITHHELD.to_owned() };
        let code = out.exit_code.map_or_else(|| "a signal".to_owned(), |code| format!("code {code}"));
        return Err(PollMiss::Failed(format!("the poll exited with {code}: {said}")));
    }
    // Cut: only stdout at the cap is told as too long; otherwise a reading
    // that stopped short (a cut-off character, secret or redaction's edge)
    // or stderr running over is told as cut.
    if out.truncated {
        return Err(PollMiss::Failed(if out.stdout.len() >= EXEC_OUTPUT_MOST {
            format!("the poll printed more than {EXEC_OUTPUT_MOST} bytes: its items were not read")
        } else {
            format!("the poll's output was truncated or incomplete (limit {EXEC_OUTPUT_MOST} bytes): its items were not read")
        }));
    }
    if run.how.says_empty(&out.stdout) {
        return Ok(None);
    }
    Ok(Some(&out.stdout))
}

/// A poll's page as its items, oldest first. With no `items_path`, a JSON
/// array of objects or one object per line ([`parse_poll_items`]); with
/// one, a single JSON object whose array of objects is at that dotted path
/// (`data` in `{"object": "list", "data": [...]}`). A page listed newest
/// first (`order: newest_first`) is turned around, so its events are
/// passed on oldest first and the cursor ends on the newest. Nothing
/// printed is no item; a path not there, or not an array of objects, is an
/// error: the poll failed, and its cursor does not move.
pub fn poll_items(stdout: &str, items_path: Option<&str>, order: TriggerOrder) -> Result<Vec<serde_json::Value>, String> {
    let mut items = match items_path {
        None => parse_poll_items(stdout)?,
        Some(path) => envelope_items(stdout, path)?,
    };
    if order == TriggerOrder::NewestFirst {
        items.reverse();
    }
    Ok(items)
}

/// What is at `path` (a trigger's `items_path`) of the JSON object a poll
/// printed.
pub(crate) fn at_items_path(mut page: serde_json::Value, path: &str) -> Result<serde_json::Value, String> {
    // The hub held the manifest to it; the node holds it again.
    if !trigger_items_path_ok(path) {
        return Err("the trigger's items_path is not a dotted path of letters, digits, `_` and `-`".into());
    }
    if !page.is_object() {
        return Err(format!("the poll printed something other than a JSON object holding its items at `{path}`"));
    }
    let pointer: String = path.split('.').map(|part| format!("/{part}")).collect();
    page.pointer_mut(&pointer).map(serde_json::Value::take).ok_or_else(|| format!("what the poll printed has no `{path}`"))
}

/// The items at `path` of the one JSON object a poll printed.
fn envelope_items(stdout: &str, path: &str) -> Result<Vec<serde_json::Value>, String> {
    let text = stdout.trim();
    if text.is_empty() {
        return Ok(Vec::new());
    }
    items_in(serde_json::from_str(text).map_err(|err| format!("the poll printed something that is not one JSON object: {err}"))?, path)
}

/// A map of items (`items_key_field`) as the list it stands for: each value
/// given its key as `name`. Null is a map with nothing in it.
pub(crate) fn keyed(items: serde_json::Value, path: &str, name: &str) -> Result<serde_json::Value, String> {
    let map = match items {
        serde_json::Value::Object(map) => map,
        serde_json::Value::Null => return Ok(serde_json::Value::Array(Vec::new())),
        _ => return Err(format!("`{path}` of what the poll printed is not a JSON object holding its items by their keys")),
    };
    let mut list = Vec::with_capacity(map.len());
    for (key, mut item) in map {
        let Some(fields) = item.as_object_mut() else { return Err(format!("an item at `{path}` of what the poll printed is not a JSON object")) };
        if fields.insert(name.to_owned(), key.into()).is_some() {
            return Err(format!("an item at `{path}` of what the poll printed has a `{name}` of its own, which its key is to be"));
        }
        list.push(item);
    }
    Ok(serde_json::Value::Array(list))
}

fn items_in(page: serde_json::Value, path: &str) -> Result<Vec<serde_json::Value>, String> {
    let serde_json::Value::Array(items) = at_items_path(page, path)? else {
        return Err(format!("`{path}` of what the poll printed is not a JSON array"));
    };
    if let Some(at) = items.iter().position(|item| !item.is_object()) {
        return Err(format!("item {at} at `{path}` of what the poll printed is not a JSON object"));
    }
    Ok(items)
}

// ----------------------------------------------------------- a tool's answer

/// What a tool that did not fail said.
#[derive(Clone, Debug, PartialEq)]
pub enum ToolSaid {
    /// Its words for having found nothing (`empty_text_match`).
    Empty,
    Json(Value),
}

/// A failure in a tool's own words, `quote`d or not: told to wait, where they
/// say so.
fn tool_failed(tool: &str, said: &str, quote: bool) -> PollMiss {
    let said = last_bytes(said.trim(), ROUTINE_ERROR_MAX / 2);
    if says_rate_limited(said) {
        return told_to_wait(said, quote);
    }
    let said = if quote || said.is_empty() { said } else { WITHHELD };
    PollMiss::Failed(if said.is_empty() { format!("`{tool}` failed and did not say why") } else { format!("`{tool}` failed: {said}") })
}

fn holds_any(said: &str, words: &[String]) -> bool {
    let said = said.to_lowercase();
    words.iter().any(|word| !word.trim().is_empty() && said.contains(&word.to_lowercase()))
}

/// The JSON a text is, whole, or that follows the first blank line in it (a
/// server that heads its answer with the request it made), with what came
/// before it. A text that is one bare number or word is no JSON here.
fn json_in(text: &str) -> Option<(&str, Value)> {
    let read = |text: &str| serde_json::from_str::<Value>(text.trim()).ok().filter(|value| value.is_object() || value.is_array() || value.is_null());
    if let Some(value) = read(text) {
        return Some(("", value));
    }
    let text = text.trim_start();
    let at = text.find("\n\n").or_else(|| text.find("\r\n\r\n"))?;
    let (before, after) = text.split_at(at);
    read(after).filter(|value| !value.is_null()).map(|value| (before, value))
}

/// What a tool's answer (`tools/call`'s `result`) says, as its trigger's
/// manifest reads it. JSON is read from `structuredContent`, else from the
/// first text of `content` that holds any. A server that answers in texts
/// alone may have had them wrapped as `{"result": "<text>"}`: read as the
/// text it is.
///
/// Never taken for a page or a state: `isError`; words that are no JSON,
/// but for those its manifest says mean nothing was found; words its
/// manifest says mean it failed (`error_text_match`), which are looked for
/// before those for nothing found, and never in the JSON itself, where a
/// message someone wrote may hold them; JSON whose `error_field` is there
/// (and not null, false or empty); and an answer that says nothing at all.
/// `scrub` goes over the JSON once read out of a text, where a secret
/// written with JSON's escapes shows only then. `quote`: whether what it says is
/// said again in why it failed; never where its manifest names the only fields
/// that may be read (`field_allowlist`), for any of its words may hold another.
pub fn read_tool_result(result: &Value, call: &McpPollRun, quote: bool, scrub: &dyn Fn(&mut Value)) -> Result<ToolSaid, PollMiss> {
    let tool = &call.tool_name;
    if !result.is_object() {
        return Err(PollMiss::Failed(format!("`{tool}` gave no result")));
    }
    let content: Vec<&str> = result.get("content").and_then(Value::as_array).into_iter().flatten().filter(|item| item.get("type").and_then(Value::as_str) == Some("text")).filter_map(|item| item.get("text").and_then(Value::as_str)).collect();
    if result.get("isError").and_then(Value::as_bool) == Some(true) {
        return Err(tool_failed(tool, &content.join("\n"), quote));
    }
    let structured = result.get("structuredContent").filter(|value| !value.is_null());
    let wrapped = structured.and_then(Value::as_object).filter(|map| map.len() == 1).and_then(|map| map.get("result")).and_then(Value::as_str);
    let texts: Vec<&str> = wrapped.map_or(content, |text| vec![text]);
    let found = match structured.filter(|_| wrapped.is_none()) {
        Some(value) => Some((String::new(), value.clone())),
        None => texts.iter().find_map(|text| json_in(text)).map(|(before, value)| (before.to_owned(), value)),
    };
    let Some((before, mut json)) = found else {
        let said = texts.join("\n");
        if holds_any(&said, &call.error_text_match) {
            return Err(tool_failed(tool, &said, quote));
        }
        if holds_any(&said, &call.empty_text_match) {
            return Ok(ToolSaid::Empty);
        }
        if said.trim().is_empty() {
            return Err(PollMiss::Failed(format!("`{tool}` answered nothing")));
        }
        if says_rate_limited(&said) {
            return Err(tool_failed(tool, &said, quote));
        }
        let said = if quote { last_bytes(said.trim(), ROUTINE_ERROR_MAX / 2) } else { WITHHELD };
        return Err(PollMiss::Failed(format!("`{tool}` answered something that is not JSON: {said}")));
    };
    scrub(&mut json);
    if holds_any(&before, &call.error_text_match) {
        return Err(tool_failed(tool, &before, quote));
    }
    if let Some(why) = call.error_field.as_deref().and_then(|field| json_path(&json, field)).filter(|why| !nothing(why)) {
        return Err(tool_failed(tool, &why.as_str().map_or_else(|| why.to_string(), str::to_owned), quote));
    }
    Ok(ToolSaid::Json(json))
}

/// Whether an `error_field` says there was no error.
fn nothing(value: &Value) -> bool {
    match value {
        Value::Null | Value::Bool(false) => true,
        Value::String(text) => text.trim().is_empty(),
        Value::Array(items) => items.is_empty(),
        Value::Object(map) => map.is_empty(),
        _ => false,
    }
}

/// A tool's answer as its events, oldest first, as [`crate::read_poll`]
/// reads a program's: the array of objects at `items_path`, or the answer
/// itself, one object being one event.
pub fn tool_items(said: ToolSaid, run: &IntegrationTriggerRun) -> Result<Vec<Value>, PollMiss> {
    let mut items = match (said, run.items_path.as_deref()) {
        (ToolSaid::Empty, _) => Vec::new(),
        (ToolSaid::Json(page), Some(path)) => items_in(page, path).map_err(PollMiss::Failed)?,
        (ToolSaid::Json(Value::Array(items)), None) => match items.iter().position(|item| !item.is_object()) {
            Some(at) => return Err(PollMiss::Failed(format!("item {at} of what the tool answered is not a JSON object"))),
            None => items,
        },
        (ToolSaid::Json(one @ Value::Object(_)), None) => vec![one],
        (ToolSaid::Json(_), None) => return Err(PollMiss::Failed("the tool answered neither a JSON object nor an array of them".into())),
    };
    if run.order == TriggerOrder::NewestFirst {
        items.reverse();
    }
    Ok(items)
}

/// A tool's answer as a state, as [`crate::read_state`] reads a program's.
/// Its words for nothing found are an empty list, or, for the one thing it
/// watches (no `dedupe_key` tells several apart), nothing now.
pub fn tool_state(said: ToolSaid, run: &IntegrationTriggerRun) -> Result<StateRead, PollMiss> {
    match said {
        ToolSaid::Empty if run.dedupe_key.is_some() => Ok(StateRead::Many(Vec::new())),
        ToolSaid::Empty => Ok(StateRead::One(Value::Null)),
        ToolSaid::Json(state) => state_in(state, run),
    }
}
