//! What a poll came back with: a program's output, or an MCP tool's answer,
//! read as its trigger's manifest says; or why it is neither a page nor a
//! state.

use pill_proto::integrations_exec::{trigger_items_path_ok, IntegrationRunOutput, McpPollRun, ToolTextFormat, TriggerOrder, EXEC_OUTPUT_MOST};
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

/// Why a poll was not answered, as whoever asked for it says it: what Pill
/// says of it, told apart from words that may be its program's or server's
/// by who made it, never by how it reads. Words from anywhere else are
/// [`PollRefusal::theirs`], so what nobody told apart is withheld, not said.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PollRefusal {
    /// All of it, as it is said where nothing is held back.
    whole: String,
    /// What is said in its place where only some fields may be read; none
    /// where all of it is Pill's own.
    instead: Option<String>,
    told_to_wait: bool,
}

impl PollRefusal {
    /// Pill's own words, every one of them.
    pub fn ours(why: impl Into<String>) -> PollRefusal {
        let whole = why.into();
        PollRefusal { told_to_wait: says_rate_limited(&whole), whole, instead: None }
    }

    /// Words that may be its program's or server's own (`whole`), and what
    /// Pill alone says of the same (`ours`).
    pub fn theirs(whole: impl Into<String>, ours: &str) -> PollRefusal {
        let whole = whole.into();
        PollRefusal { told_to_wait: says_rate_limited(&whole), whole, instead: Some(format!("{ours}: {WITHHELD}")) }
    }

    /// Told to wait, whatever its words say of it.
    pub fn waits(self) -> PollRefusal {
        PollRefusal { told_to_wait: true, ..self }
    }

    /// All of it, for whoever may read what a server says.
    pub fn whole(&self) -> &str {
        &self.whole
    }

    /// The miss it is to `run`: where its manifest names the only fields that
    /// may be read, without a word that may be its program's or server's.
    pub fn miss(self, run: &IntegrationTriggerRun) -> PollMiss {
        let quote = may_quote(run) || self.instead.is_none();
        if self.told_to_wait {
            return told_to_wait(&self.whole, quote);
        }
        PollMiss::Failed(match self.instead {
            Some(instead) if !quote => instead,
            _ => self.whole,
        })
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
        Some(stdout) => poll_items(stdout, run.items_path.as_deref(), run.order, run.how.missing_items_empty).map_err(PollMiss::Failed),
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
/// printed is no item; a path not there (but for one its manifest says an empty
/// answer leaves out: `missing_empty`), or not an array of objects, is an
/// error: the poll failed, and its cursor does not move.
pub fn poll_items(stdout: &str, items_path: Option<&str>, order: TriggerOrder, missing_empty: bool) -> Result<Vec<serde_json::Value>, String> {
    let mut items = match items_path {
        None => parse_poll_items(stdout)?,
        Some(path) => envelope_items(stdout, path, missing_empty)?,
    };
    if order == TriggerOrder::NewestFirst {
        items.reverse();
    }
    Ok(items)
}

/// What is at `path` (a trigger's `items_path`) of the JSON object a poll
/// printed. Where its manifest says an answer with nothing to list leaves it
/// out (`missing_empty`), an empty list for one that does: its last part alone,
/// for a parent that is not there is a path written wrong, and never in an
/// answer that reads as an error ([`reads_as_error`]), itself or anything on
/// the way to the path.
pub(crate) fn at_items_path(mut page: serde_json::Value, path: &str, missing_empty: bool) -> Result<serde_json::Value, String> {
    // The hub held the manifest to it; the node holds it again.
    if !trigger_items_path_ok(path) {
        return Err("the trigger's items_path is not a dotted path of letters, digits, `_` and `-`".into());
    }
    if !page.is_object() {
        return Err(format!("the poll printed something other than a JSON object holding its items at `{path}`"));
    }
    let pointer: String = path.split('.').map(|part| format!("/{part}")).collect();
    if let Some(found) = page.pointer_mut(&pointer) {
        return Ok(found.take());
    }
    if missing_empty {
        // The answer, and each object on the way to where the list would be.
        let mut above = pointer.match_indices('/').map(|(at, _)| page.pointer(&pointer[..at]));
        if above.clone().flatten().any(reads_as_error) {
            return Err(format!("what the poll printed has no `{path}`, and reads as an error"));
        }
        if above.all(|object| object.is_some_and(Value::is_object)) {
            return Ok(Value::Array(Vec::new()));
        }
    }
    Err(format!("what the poll printed has no `{path}`"))
}

/// Whether an answer with no list in it reads as an error rather than as one
/// with nothing to list: a field named for one (`error`, `errorCode`, `fault`),
/// a `message`, a status of 400 or more, a `status` that is a word for failing,
/// or a `success` or `ok` that is false; whatever the case of its names.
/// Rather a poll that fails and says so than every item told as gone.
fn reads_as_error(answer: &Value) -> bool {
    let Some(fields) = answer.as_object() else { return false };
    let number = |value: &Value| value.as_i64().or_else(|| value.as_str().and_then(|text| text.trim().parse().ok()));
    fields.iter().any(|(name, value)| match name.to_ascii_lowercase().as_str() {
        "message" | "fault" => !nothing(value),
        "success" | "ok" => *value == Value::Bool(false),
        name @ ("status" | "statuscode" | "status_code" | "code") => {
            number(value).is_some_and(|code| code >= 400) || (name == "status" && value.as_str().is_some_and(|word| ["error", "fail", "failed", "failure"].contains(&word.trim().to_ascii_lowercase().as_str())))
        }
        // A count of none is none.
        name => name.starts_with("error") && !nothing(value) && number(value) != Some(0),
    })
}

/// The items at `path` of the one JSON object a poll printed.
fn envelope_items(stdout: &str, path: &str, missing_empty: bool) -> Result<Vec<serde_json::Value>, String> {
    let text = stdout.trim();
    if text.is_empty() {
        return Ok(Vec::new());
    }
    items_in(serde_json::from_str(text).map_err(|err| format!("the poll printed something that is not one JSON object: {err}"))?, path, missing_empty)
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

fn items_in(page: serde_json::Value, path: &str, missing_empty: bool) -> Result<Vec<serde_json::Value>, String> {
    let serde_json::Value::Array(items) = at_items_path(page, path, missing_empty)? else {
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

/// How deep an indented answer nests at most.
const INDENTED_DEPTH_MAX: usize = 32;

/// An answer laid out by indentation ([`ToolTextFormat::Indented`]), read a
/// line at a time. Someone else wrote the texts in it: one stays on its line,
/// or under its `|` and further in, so none is ever read as a field.
struct Indented<'a> {
    lines: Vec<&'a str>,
    at: usize,
}

impl<'a> Indented<'a> {
    /// The next line that is not blank: how far in it is, and what it says.
    fn ahead(&mut self) -> Option<(usize, &'a str)> {
        while self.lines.get(self.at).is_some_and(|line| line.trim().is_empty()) {
            self.at += 1;
        }
        let line = self.lines.get(self.at)?;
        let said = line.trim_start_matches(' ');
        Some((line.len() - said.len(), said))
    }

    /// The object or the list whose lines are `indent` in, to its end.
    fn block(&mut self, indent: usize, depth: usize) -> Option<Value> {
        if depth > INDENTED_DEPTH_MAX {
            return None;
        }
        let (mut fields, mut items) = (serde_json::Map::new(), Vec::new());
        while let Some((at, said)) = self.ahead().filter(|(at, _)| *at >= indent) {
            self.at += 1;
            let bare = said.trim_end() == "-";
            let is_item = bare || said.starts_with("- ");
            // Further in than its own, under a line that opened nothing; or an
            // item among fields, or a field among items.
            if at != indent || (is_item && !fields.is_empty()) || (!is_item && !items.is_empty()) {
                return None;
            }
            if bare {
                items.push(self.under(indent, depth)?);
            } else if let Some(item) = said.strip_prefix("- ") {
                items.push(self.value(item, indent)?);
            } else {
                let (name, value) = said.split_once(':')?;
                if name.is_empty() || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b"_-$".contains(&b)) || !(value.is_empty() || value.starts_with(' ')) {
                    return None;
                }
                let value = match value.trim() {
                    "" => self.under(indent, depth)?,
                    value => self.value(value, indent)?,
                };
                // One name twice is no answer to choose from.
                if fields.insert(name.to_owned(), value).is_some() {
                    return None;
                }
            }
        }
        match (fields.is_empty(), items.is_empty()) {
            (false, _) => Some(Value::Object(fields)),
            (_, false) => Some(Value::Array(items)),
            _ => None,
        }
    }

    /// What a line that says no value of its own opens; null for nothing.
    fn under(&mut self, indent: usize, depth: usize) -> Option<Value> {
        match self.ahead() {
            Some((at, _)) if at > indent => self.block(at, depth + 1),
            _ => Some(Value::Null),
        }
    }

    /// What stands on a field's or an item's own line, `indent` in, or the
    /// text of several lines it opens.
    fn value(&mut self, said: &str, indent: usize) -> Option<Value> {
        match opens_text(said.trim()) {
            Some(further) => self.lines_under(indent, further).map(Value::String),
            None => Some(scalar(said)),
        }
    }

    /// A text of several lines: every one further in than `indent`, and the
    /// blank ones among them, without what each is in by. That is as much
    /// `further` as its `|2` says, none of them less; else what the line
    /// least in is, so a text whose first line starts with spaces reads too.
    fn lines_under(&mut self, indent: usize, further: Option<usize>) -> Option<String> {
        let from = self.at;
        let mut least = usize::MAX;
        while let Some(line) = self.lines.get(self.at) {
            if !line.trim().is_empty() {
                let at = line.len() - line.trim_start_matches(' ').len();
                if at <= indent {
                    break;
                }
                least = least.min(at);
            }
            self.at += 1;
        }
        let strip = further.map_or(least, |further| indent + further);
        if strip > least {
            return None;
        }
        let text: Vec<&str> = self.lines[from..self.at].iter().map(|line| line.get(strip..).unwrap_or_default()).collect();
        Some(text.join("\n").trim_end().to_owned())
    }
}

/// Whether a value is the `|` that opens a text of several lines, and how much
/// further in it says they are, where it does (`|2`): its writer says so of a
/// text that starts with spaces. A `-` or `+` before or after that is of the
/// text's last line breaks, which are left out whichever it is.
fn opens_text(said: &str) -> Option<Option<usize>> {
    let said = said.strip_prefix('|')?;
    let further = said.strip_prefix(['-', '+']).or_else(|| said.strip_suffix(['-', '+'])).unwrap_or(said);
    match further.as_bytes() {
        [] => Some(None),
        [digit @ b'1'..=b'9'] => Some(Some(usize::from(digit - b'0'))),
        _ => None,
    }
}

/// A value on its field's own line. Only what cannot be told from a text by
/// how it is written is taken for something else.
fn scalar(said: &str) -> Value {
    let said = said.trim();
    match said {
        "null" => Value::Null,
        "true" => Value::Bool(true),
        "false" => Value::Bool(false),
        "[]" => Value::Array(Vec::new()),
        "{}" => Value::Object(serde_json::Map::new()),
        _ => match said.parse::<i64>() {
            Ok(number) if number.to_string() == said => Value::from(number),
            _ => Value::from(said),
        },
    }
}

/// The object or list a whole text is, laid out by indentation; else the line
/// it was read to. One line that says it failed, found nothing or must wait is
/// words, though `Error: rate limited` could be a field.
fn indented_in(text: &str, call: &McpPollRun) -> Result<Value, usize> {
    let said = text.trim();
    if !said.contains('\n') && (holds_any(said, &call.error_text_match) || holds_any(said, &call.empty_text_match) || says_rate_limited(said)) {
        return Err(1);
    }
    let mut read = Indented { lines: text.split('\n').map(|line| line.strip_suffix('\r').unwrap_or(line)).collect(), at: 0 };
    let value = read.ahead().filter(|(indent, _)| *indent == 0).and_then(|_| read.block(0, 0));
    value.filter(|_| read.ahead().is_none()).ok_or(read.at.max(1))
}

/// What an indented answer that is a failure says, where its server wrote
/// words a field a line (`Error: Too many requests`, `Retry-After: 60`): the
/// lines a failure has, never another field's, which someone else may have
/// written. None for one that holds an object or a list, which no such words
/// do, and for a state that only has a `status` or a `message` of its own.
fn failure_laid_out(answer: &Value) -> Option<String> {
    let fields = answer.as_object().filter(|fields| !fields.values().any(|value| value.is_object() || value.is_array()))?;
    let plain = |name: &str| name.to_ascii_lowercase().replace(['-', '_'], "");
    // By its whole name: an `errorCount` may be what a state is watched for.
    let names_one = |name: &str| ["error", "errors", "errorcode", "errormessage", "errortype", "errordescription", "fault", "retryafter"].contains(&name);
    let of_one = |name: &str| names_one(name) || ["message", "status", "statuscode", "code", "success", "ok"].contains(&name);
    let says_so = fields.iter().any(|(name, value)| names_one(&plain(name)) && !nothing(value) && value.as_i64() != Some(0));
    if !says_so && !(fields.keys().all(|name| of_one(&plain(name))) && reads_as_error(answer)) {
        return None;
    }
    let said = fields.iter().filter(|(name, _)| of_one(&plain(name))).map(|(name, value)| format!("{name}: {}", value.as_str().map_or_else(|| value.to_string(), str::to_owned)));
    Some(said.collect::<Vec<_>>().join("\n"))
}

/// What a tool's answer (`tools/call`'s `result`) says, as its trigger's
/// manifest reads it. JSON is read from `structuredContent`, else from the
/// first text of `content` that holds any. A server that answers in texts
/// alone may have had them wrapped as `{"result": "<text>"}`: read as the
/// text it is.
///
/// Where its manifest says its texts are laid out by indentation
/// (`text_format`), its first text alone is read, as that or as JSON whole: any
/// other may be one someone wrote. For the same reason one of several lines
/// that does not read is searched for no words, and none of it is said again: a
/// comment would say that nothing was found, or how long to wait.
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
    let mut texts: Vec<&str> = wrapped.map_or(content, |text| vec![text]);
    let indented = call.text_format == ToolTextFormat::Indented;
    if indented {
        texts.truncate(1);
    }
    let found = match structured.filter(|_| wrapped.is_none()) {
        Some(value) => Some((String::new(), value.clone())),
        // An indented answer holds texts others wrote: JSON under a blank line
        // in one is no answer of the server's.
        None => texts.iter().find_map(|text| json_in(text).filter(|(before, _)| before.is_empty() || !indented)).map(|(before, value)| (before.to_owned(), value)),
    };
    let mut laid_out = false;
    let mut read_to = 0;
    let found = found.or_else(|| match indented_in(texts.first().filter(|_| indented)?, call) {
        Ok(value) => {
            laid_out = true;
            Some((String::new(), value))
        }
        Err(line) => {
            read_to = line;
            None
        }
    });
    let Some((before, mut json)) = found else {
        let said = texts.join("\n");
        if indented && said.trim().contains('\n') {
            return Err(PollMiss::Failed(format!("`{tool}` answered something that is not laid out as its trigger reads it: it was read to line {read_to}")));
        }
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
        return Err(PollMiss::Failed(format!("`{tool}` answered something that is not {}: {said}", if indented { "laid out as its trigger reads it" } else { "JSON" })));
    };
    scrub(&mut json);
    if holds_any(&before, &call.error_text_match) {
        return Err(tool_failed(tool, &before, quote));
    }
    if let Some((field, why)) = call.error_field.as_deref().and_then(|field| Some((field, json_path(&json, field)?))).filter(|(_, why)| !nothing(why)) {
        return Err(match why {
            // A flag says nothing but that it is set: said by its name, which
            // is the manifest's own word, whatever may be quoted.
            Value::Bool(_) => PollMiss::Failed(format!("`{tool}` failed: its answer says `{field}` is true")),
            Value::Number(code) => tool_failed(tool, &format!("its answer says `{field}` is {code}"), quote),
            why => tool_failed(tool, &why.as_str().map_or_else(|| why.to_string(), str::to_owned), quote),
        });
    }
    if let Some(said) = failure_laid_out(&json).filter(|_| laid_out) {
        return Err(tool_failed(tool, &said, quote));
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
        (ToolSaid::Json(page), Some(path)) => items_in(page, path, run.how.missing_items_empty).map_err(PollMiss::Failed)?,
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
