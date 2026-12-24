//! ACP `session/update` → [`AgentEvent`] mapping (protocol v1, the line the
//! claude/codex adapters and Grok Build speak today).
//!
//! Tolerant by construction, like the codex normalizer: decoded from raw
//! [`Value`]s, unknown `sessionUpdate` kinds and content types map to nothing,
//! and missing fields degrade to empty strings rather than errors. Wire shapes
//! verified against `agent-client-protocol-schema` 1.3.0 (`SessionUpdate` is
//! tagged `sessionUpdate`/snake_case; structs are camelCase; tool kinds and
//! statuses are snake_case).

use super::permission::{lazy_mcp_server, lazy_mcp_title};
use serde_json::Value;
use std::collections::HashMap;
use zeron_proto::{AgentEvent, SlashCommand, TodoItem, TodoStatus, ToolCall, ToolDiff};

/// Byte cap applied to tool output text at the harness boundary. The doc-side
/// fold applies its own (smaller) cap before anything persists; this one only
/// bounds what crosses the event stream.
pub(crate) const OUTPUT_CAP: usize = 16 * 1024;

/// Byte cap for each side of an inline diff crossing the event stream.
pub(crate) const DIFF_TEXT_CAP: usize = 64 * 1024;

fn str_field(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or("").to_owned()
}

/// Truncate on a char boundary, marking the cut so the UI can say "truncated".
pub(crate) fn cap_text(text: &str, cap: usize) -> String {
    if text.len() <= cap {
        return text.to_owned();
    }
    let mut end = cap;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let mut out = text[..end].to_owned();
    out.push_str("\n… [truncated]");
    out
}

/// The text of a `ContentBlock` (`{type: "text", text}`); non-text blocks
/// (image, audio, resource, resource_link) render as nothing.
fn content_block_text(block: &Value) -> Option<&str> {
    (block.get("type").and_then(Value::as_str) == Some("text"))
        .then(|| block.get("text").and_then(Value::as_str))
        .flatten()
}

/// A `ContentChunk`'s streamed text (`{content: {type: "text", ...}}`).
pub(crate) fn chunk_text(update: &Value) -> Option<String> {
    let text = content_block_text(update.get("content")?)?;
    (!text.is_empty()).then(|| text.to_owned())
}

/// Joined text of a tool call's `content` array, capped; `None` when empty.
fn tool_output(update: &Value) -> Option<String> {
    let parts: Vec<&str> = update
        .get("content")?
        .as_array()?
        .iter()
        .filter(|c| c.get("type").and_then(Value::as_str) == Some("content"))
        .filter_map(|c| content_block_text(c.get("content")?))
        .filter(|t| !t.is_empty())
        .collect();
    if parts.is_empty() {
        return None;
    }
    Some(cap_text(&parts.join("\n"), OUTPUT_CAP))
}

const DIFF_CONTEXT_LINES: usize = 3;

fn trim_unchanged_diff_edges<'a>(old: &'a str, new: &'a str) -> (&'a str, &'a str, Option<usize>) {
    if old.len() <= DIFF_TEXT_CAP && new.len() <= DIFF_TEXT_CAP {
        return (old, new, None);
    }
    let old_lines: Vec<&str> = old.split_inclusive('\n').collect();
    let new_lines: Vec<&str> = new.split_inclusive('\n').collect();
    if old_lines.len() <= 1 && new_lines.len() <= 1 {
        return (old, new, None);
    }
    let min_len = old_lines.len().min(new_lines.len());
    let mut prefix = 0;
    while prefix < min_len && old_lines[prefix] == new_lines[prefix] {
        prefix += 1;
    }
    let mut suffix = 0;
    while suffix < min_len - prefix
        && old_lines[old_lines.len() - 1 - suffix] == new_lines[new_lines.len() - 1 - suffix]
    {
        suffix += 1;
    }

    let old_changed_end = old_lines.len() - suffix;
    let new_changed_end = new_lines.len() - suffix;
    let old_changed_bytes: usize = old_lines[prefix..old_changed_end]
        .iter()
        .map(|l| l.len())
        .sum();
    let new_changed_bytes: usize = new_lines[prefix..new_changed_end]
        .iter()
        .map(|l| l.len())
        .sum();
    let mut remaining = DIFF_TEXT_CAP.saturating_sub(old_changed_bytes.max(new_changed_bytes));

    let mut start_line = prefix;
    let min_start = prefix.saturating_sub(DIFF_CONTEXT_LINES);
    while start_line > min_start {
        let candidate = start_line - 1;
        let line_bytes = old_lines[candidate].len();
        if line_bytes > remaining {
            break;
        }
        remaining -= line_bytes;
        start_line = candidate;
    }

    let mut trailing = 0;
    let max_trailing = DIFF_CONTEXT_LINES.min(suffix);
    while trailing < max_trailing {
        let line_bytes = old_lines[old_changed_end + trailing].len();
        if line_bytes > remaining {
            break;
        }
        remaining -= line_bytes;
        trailing += 1;
    }

    let old_end_line = old_changed_end + trailing;
    let new_end_line = new_changed_end + trailing;

    let slice_lines = |src: &'a str, lines: &[&str], start: usize, end: usize| -> &'a str {
        let start_byte: usize = lines[..start].iter().map(|l| l.len()).sum();
        let end_byte: usize = start_byte + lines[start..end].iter().map(|l| l.len()).sum::<usize>();
        &src[start_byte..end_byte]
    };

    (
        slice_lines(old, &old_lines, start_line, old_end_line),
        slice_lines(new, &new_lines, start_line, new_end_line),
        (start_line > 0).then_some(start_line + 1),
    )
}

fn slice_utf8_cap(text: &str, cap: usize) -> &str {
    if text.len() <= cap {
        return text;
    }
    let mut end = cap;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

fn slice_line_cap(text: &str, cap: usize) -> &str {
    let capped = slice_utf8_cap(text, cap);
    if capped.len() == text.len() {
        return capped;
    }
    let cut = match capped.rfind(['\n', '\r']) {
        // A cap between a CRLF's `\r` and `\n` would leave a lone `\r`: end on
        // the line before it, or drop the `\r` if there is none.
        Some(pos)
            if capped.as_bytes()[pos] == b'\r' && text.as_bytes().get(pos + 1) == Some(&b'\n') =>
        {
            match capped[..pos].rfind(['\n', '\r']) {
                Some(prev) if prev > 0 => prev + 1,
                _ => pos,
            }
        }
        Some(pos) if pos > 0 => pos + 1,
        _ => capped.len(),
    };
    &capped[..cut]
}

fn take_slices_within_budget(slices: &[&str], budget: usize) -> String {
    let mut out = String::new();
    for s in slices {
        if out.len() + s.len() > budget {
            break;
        }
        out.push_str(s);
    }
    if out.is_empty() && !slices.is_empty() && budget > 0 {
        out.push_str(slice_line_cap(slices[0], budget));
    }
    out
}

/// Most lines found on both sides, counted over both, that are diffed with no
/// time limit. A worst-case diff of this many (every line moved) takes under
/// 100 ms in release.
const UNTIMED_DIFF_LINES: usize = 8192;

/// Time limit for a line diff past [`UNTIMED_DIFF_LINES`].
const LARGE_DIFF_TIMEOUT: std::time::Duration = std::time::Duration::from_millis(100);

/// Minimal line diff of `old` and `new`, as `similar` ops over both slices.
///
/// `similar`'s time limit is wall-clock: once it passes, everything not yet
/// matched is reported deleted and inserted, so on a busy machine even a small
/// edit showed unchanged lines as deleted. A line found on one side only can
/// match nothing, so those are left out first, which loses no match and leaves
/// little to diff for a real edit. Only what is still past
/// [`UNTIMED_DIFF_LINES`] is held to `large_timeout`.
fn line_diff_ops(
    old: &[&str],
    new: &[&str],
    large_timeout: std::time::Duration,
) -> Vec<similar::DiffOp> {
    use similar::algorithms::{Capture, Compact, DiffHook, Replace};

    // Number the lines, equal lines alike: ids under `old_distinct` are in `old`.
    let mut ids: HashMap<&str, usize> = HashMap::new();
    let mut number = |line| {
        let next = ids.len();
        *ids.entry(line).or_insert(next)
    };
    let old_ids: Vec<usize> = old.iter().map(|line| number(*line)).collect();
    let old_distinct = old_ids.iter().max().map_or(0, |max| max + 1);
    let new_ids: Vec<usize> = new.iter().map(|line| number(*line)).collect();
    let mut in_new = vec![false; old_distinct];
    for &id in new_ids.iter().filter(|&&id| id < old_distinct) {
        in_new[id] = true;
    }

    // The lines found on both sides: where each is, and its id.
    let (old_at, old_shared): (Vec<usize>, Vec<usize>) = old_ids
        .iter()
        .copied()
        .enumerate()
        .filter(|&(_, id)| in_new[id])
        .unzip();
    let (new_at, new_shared): (Vec<usize>, Vec<usize>) = new_ids
        .iter()
        .copied()
        .enumerate()
        .filter(|&(_, id)| id < old_distinct)
        .unzip();
    let deadline = (old_shared.len() + new_shared.len() > UNTIMED_DIFF_LINES)
        .then(|| std::time::Instant::now() + large_timeout);
    let shared_ops = similar::capture_diff_slices_deadline(
        similar::Algorithm::Myers,
        &old_shared,
        &new_shared,
        deadline,
    );

    // Matched runs `(old start, new start, len)` in the full slices, closed by
    // an empty one at their ends.
    let mut runs: Vec<(usize, usize, usize)> = Vec::new();
    for op in shared_ops {
        if op.tag() != similar::DiffTag::Equal {
            continue;
        }
        for (o, n) in op.old_range().zip(op.new_range()) {
            let (o, n) = (old_at[o], new_at[n]);
            match runs.last_mut() {
                Some((old_start, new_start, len))
                    if *old_start + *len == o && *new_start + *len == n =>
                {
                    *len += 1;
                }
                _ => runs.push((o, n, 1)),
            }
        }
    }
    runs.push((old.len(), new.len(), 0));

    // Everything between two runs is a change; `similar`'s own hooks then shape
    // the ops as they do for a `TextDiff`.
    let mut hook = Compact::new(
        Replace::new(Capture::new()),
        old_ids.as_slice(),
        new_ids.as_slice(),
    );
    let (mut old_pos, mut new_pos) = (0, 0);
    for (old_start, new_start, len) in runs {
        if old_start > old_pos {
            let Ok(()) = hook.delete(old_pos, old_start - old_pos, new_pos);
        }
        if new_start > new_pos {
            let Ok(()) = hook.insert(old_pos, new_pos, new_start - new_pos);
        }
        if len > 0 {
            let Ok(()) = hook.equal(old_start, new_start, len);
        }
        (old_pos, new_pos) = (old_start + len, new_start + len);
    }
    let Ok(()) = hook.finish();
    hook.into_inner().into_inner().into_ops()
}

fn cap_diff_window(
    old_win: &str,
    new_win: &str,
) -> (String, String, bool, Option<u64>, Option<u64>) {
    if old_win.len() <= DIFF_TEXT_CAP && new_win.len() <= DIFF_TEXT_CAP {
        return (old_win.to_owned(), new_win.to_owned(), false, None, None);
    }
    // `similar`'s own line slices: it ends a line on a bare `\r` too.
    let old_slices = similar::DiffableStr::tokenize_lines(old_win);
    let new_slices = similar::DiffableStr::tokenize_lines(new_win);
    let ops = line_diff_ops(&old_slices, &new_slices, LARGE_DIFF_TIMEOUT);
    let mut total_additions = 0u64;
    let mut total_deletions = 0u64;
    for op in ops.iter().filter(|op| op.tag() != similar::DiffTag::Equal) {
        total_additions += op.new_range().len() as u64;
        total_deletions += op.old_range().len() as u64;
    }
    let mut fit_old_bytes = 0usize;
    let mut fit_new_bytes = 0usize;
    let mut kept_change = false;
    let mut oversized_op: Option<similar::DiffOp> = None;
    for op in &ops {
        let old_range = op.old_range();
        let new_range = op.new_range();
        let op_old_bytes: usize = old_slices[old_range.clone()].iter().map(|l| l.len()).sum();
        let op_new_bytes: usize = new_slices[new_range.clone()].iter().map(|l| l.len()).sum();
        if fit_old_bytes + op_old_bytes <= DIFF_TEXT_CAP
            && fit_new_bytes + op_new_bytes <= DIFF_TEXT_CAP
        {
            fit_old_bytes += op_old_bytes;
            fit_new_bytes += op_new_bytes;
            if op.tag() != similar::DiffTag::Equal {
                kept_change = true;
            }
        } else {
            if kept_change && op.tag() == similar::DiffTag::Equal {
                for (ol, nl) in old_slices[old_range]
                    .iter()
                    .zip(new_slices[new_range].iter())
                    .take(DIFF_CONTEXT_LINES)
                {
                    if fit_old_bytes + ol.len() > DIFF_TEXT_CAP
                        || fit_new_bytes + nl.len() > DIFF_TEXT_CAP
                    {
                        break;
                    }
                    fit_old_bytes += ol.len();
                    fit_new_bytes += nl.len();
                }
            } else if !kept_change {
                oversized_op = Some(*op);
            }
            break;
        }
    }
    let (old_excerpt, new_excerpt) = if kept_change {
        (
            old_win[..fit_old_bytes].to_owned(),
            new_win[..fit_new_bytes].to_owned(),
        )
    } else if let Some(op) = oversized_op
        && op.tag() != similar::DiffTag::Equal
    {
        // Build the partial preview strictly from the aligned oversized op so we never
        // clip unrelated subsequent lines (e.g., showing unchanged lines as deleted).
        let rem_old = DIFF_TEXT_CAP.saturating_sub(fit_old_bytes);
        let rem_new = DIFF_TEXT_CAP.saturating_sub(fit_new_bytes);
        let mut old_out = old_win[..fit_old_bytes].to_owned();
        let mut new_out = new_win[..fit_new_bytes].to_owned();
        if !op.old_range().is_empty() {
            old_out.push_str(&take_slices_within_budget(
                &old_slices[op.old_range()],
                rem_old,
            ));
        }
        if !op.new_range().is_empty() {
            new_out.push_str(&take_slices_within_budget(
                &new_slices[op.new_range()],
                rem_new,
            ));
        }
        (old_out, new_out)
    } else {
        (String::new(), String::new())
    };
    (
        old_excerpt,
        new_excerpt,
        true,
        Some(total_additions),
        Some(total_deletions),
    )
}

/// First `{type: "diff"}` entry of a tool call's `content` array, if its
/// `path` is non-empty. A cheap probe: it reads no text, so the call typing
/// (`update_reshapes_call`, `typed_call`) never runs [`tool_diff`]'s
/// windowing; only `resolved_result` builds the diff, once per update.
fn diff_entry(update: &Value) -> Option<&Value> {
    update
        .get("content")?
        .as_array()?
        .iter()
        .find(|c| c.get("type").and_then(Value::as_str) == Some("diff"))
        .filter(|d| {
            d.get("path")
                .and_then(Value::as_str)
                .is_some_and(|p| !p.is_empty())
        })
}

/// The tool call a diff pins down: a new file (no `oldText`) or an edit.
fn diff_call(diff: &Value) -> ToolCall {
    let path = str_field(diff, "path");
    if diff.get("oldText").and_then(Value::as_str).is_none() {
        ToolCall::WriteFile {
            path,
            content: None,
        }
    } else {
        ToolCall::EditFile {
            path,
            old_string: None,
            new_string: None,
        }
    }
}

/// First `{type: "diff"}` entry of a tool call's `content` array.
///
/// Upstream #1728 port: a side over [`DIFF_TEXT_CAP`] is no longer cut to its
/// first 64 KiB (which, for an edit deep in a large file, left two identical
/// prefixes and an empty diff). Unchanged edges are trimmed first
/// ([`trim_unchanged_diff_edges`]), then the window is capped on aligned
/// `similar` ops ([`cap_diff_window`]). Pill's `ToolDiff` carries no start
/// line, truncation flag or totals, so a capped window instead ends both
/// sides with the same `… [truncated]` line (context, never a change).
fn tool_diff(update: &Value) -> Option<ToolDiff> {
    let diff = diff_entry(update)?;
    let path = str_field(diff, "path");
    let raw_old = diff.get("oldText").and_then(Value::as_str);
    let raw_new = diff.get("newText").and_then(Value::as_str).unwrap_or("");
    let (old_text, new_text) = match raw_old {
        Some(old) => {
            let (old_win, new_win, _start_line) = trim_unchanged_diff_edges(old, raw_new);
            let (mut old_out, mut new_out, truncated, _additions, _deletions) =
                cap_diff_window(old_win, new_win);
            if truncated {
                mark_truncated(&mut old_out);
                mark_truncated(&mut new_out);
            }
            (Some(old_out), new_out)
        }
        None if raw_new.len() > DIFF_TEXT_CAP => {
            let mut capped = slice_line_cap(raw_new, DIFF_TEXT_CAP).to_owned();
            mark_truncated(&mut capped);
            (None, capped)
        }
        None => (None, raw_new.to_owned()),
    };
    Some(ToolDiff {
        path,
        old_text,
        new_text,
    })
}

/// Ends a capped diff side with [`cap_text`]'s marker on a line of its own.
fn mark_truncated(text: &mut String) {
    if !text.is_empty() && !text.ends_with(['\n', '\r']) {
        text.push('\n');
    }
    text.push_str("… [truncated]");
}

/// The grok-native tool name stamped on a tool call's `_meta` (`x.ai/tool`,
/// present on every grok tool_call — verified live, 1.0.4).
pub(crate) fn xai_tool_name(update: &Value) -> Option<&str> {
    update.get("_meta")?.get("x.ai/tool")?.get("name")?.as_str()
}

/// First location path (`locations: [{path, line?}]`), for read/edit calls.
fn first_location(update: &Value) -> Option<String> {
    let path = update.get("locations")?.as_array()?.first()?.get("path")?;
    path.as_str().filter(|p| !p.is_empty()).map(str::to_owned)
}

/// Cursor (and similar ACP agents) put a human summary in `title` — generic
/// labels ("Read File", "grep") before args arrive, or a markdown-wrapped
/// command (`` `ls -la` `` with inner backticks escaped as `\``). Those are
/// display strings, not typed arguments; using them as path/pattern/command
/// dumps the label (and its escapes) into the transcript chip.
fn is_placeholder_title(title: &str) -> bool {
    matches!(
        title.trim(),
        "grep"
            | "Find"
            | "Terminal"
            | "Read File"
            | "Edit File"
            | "Delete File"
            | "Web Search"
            | "Web Fetch"
            | "Codebase Search"
            | "Read TODOs"
            | "Update TODOs"
            | "Read Lints"
            | "Task: Subagent task"
            | "Subagent task"
            | "List MCP Resources"
            | "Fetch MCP Resource"
    )
}

/// Unwrap a single markdown code span used as an ACP exec title.
fn unwrap_command_title(title: &str) -> Option<String> {
    let inner = title.trim().strip_prefix('`')?.strip_suffix('`')?;
    let mut out = String::with_capacity(inner.len());
    let mut chars = inner.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\' && chars.peek() == Some(&'`') {
            chars.next();
            out.push('`');
        } else {
            out.push(c);
        }
    }
    let out = out.trim();
    if out.is_empty() || is_placeholder_title(out) {
        None
    } else {
        Some(out.to_owned())
    }
}

/// A title that reads as the call's own argument (a path, a command, a
/// query). A placeholder, or a bare `Running <tool>` (or `MCP Tool <tool>`)
/// title naming the tool rather than what it was given, is not one.
fn arg_from_title(title: &str) -> Option<String> {
    let t = title.trim();
    if t.is_empty()
        || is_placeholder_title(t)
        || tool_title(t).is_some()
        || lazy_mcp_title(t).is_some()
    {
        None
    } else {
        Some(t.to_owned())
    }
}

/// The tool name in an Antigravity-style `Running <tool>` / `Calling <tool>`
/// title (`Running board_read`), or Antigravity CLI's eager MCP tool title
/// `Run mcp_<server>_<tool>`, when the title is exactly that: a prefix and
/// one lowercase snake_case tool name. A free-text title (`Running the
/// tests`, `Run tests`) is not one.
fn tool_title(title: &str) -> Option<&str> {
    let title = title.trim();
    let rest = title
        .strip_prefix("Running ")
        .or_else(|| title.strip_prefix("Calling "))
        .or_else(|| {
            title
                .strip_prefix("Run ")
                .filter(|rest| rest.starts_with("mcp_"))
        })?;
    let mut chars = rest.chars();
    (chars.next().is_some_and(|c| c.is_ascii_lowercase())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_'))
    .then_some(rest)
}

/// The first non-empty string among `keys` of an object, as given (keys are
/// tried in order, so a lowercase key wins over its PascalCase twin).
fn first_str(raw: Option<&Value>, keys: &[&str]) -> Option<String> {
    let raw = raw?;
    keys.iter()
        .find_map(|key| {
            raw.get(*key)
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
        })
        .map(str::to_owned)
}

/// What the model said a call is for: `description`, else Antigravity's
/// `toolSummary`, else its `toolAction`; trimmed, never empty.
fn said_intent(raw: Option<&Value>) -> Option<String> {
    let raw = raw?;
    ["description", "toolSummary", "toolAction"]
        .iter()
        .find_map(|key| {
            raw.get(*key)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
        })
}

/// The rawInput keys naming an MCP call's server explicitly.
const MCP_SERVER_KEYS: [&str; 3] = ["ServerName", "serverName", "server_name"];
/// The rawInput keys naming an MCP call's tool.
const MCP_TOOL_KEYS: [&str; 4] = ["ToolName", "toolName", "tool_name", "tool"];
/// The rawInput keys holding an MCP call's own arguments.
const MCP_ARGUMENT_KEYS: [&str; 2] = ["Arguments", "arguments"];

/// An MCP call Antigravity sends in its `call_mcp_tool` shape: `rawInput`
/// names the server and tool (`ServerName` + `ToolName`, or the camelCase,
/// snake_case or bare `server`/`tool` spellings) with the call's own
/// `Arguments`, and often the model's `toolSummary` / `toolAction`.
///
/// What makes it one: a tool key (`ToolName`, `toolName`, `tool_name`,
/// `tool`) together with any server key, bare `server` included; or an
/// explicit MCP server key (`ServerName`, `serverName`, `server_name`) with
/// the tool read off a `Running <tool>` title. A bare `server` with no tool
/// key is an ordinary argument (`restart_service` on `server: "web-1"`),
/// never an MCP server. Each key is tried in turn, a blank value skipped.
///
/// The call's `input` is its `Arguments` (an object, or JSON text holding
/// one; any other text stays text), so a `tool_run`'s `name` and `args` sit
/// at the top of it as for every other MCP harness. `toolSummary` /
/// `toolAction` are kept beside them, under the same names, only when the
/// arguments are an object that does not already have its own field of that
/// name. With no arguments (every arguments key absent or `null`) the input
/// is every other rawInput field (`Uri`, `toolSummary`, ...), or `None` when
/// nothing is left. Only the routing keys the call was read from are dropped
/// (the server and tool keys taken, and the blank ones skipped on the way to
/// them) with the `null` arguments keys: a payload field the routing never
/// took, such as a bare `server` or `tool` beside `ServerName` + `ToolName`,
/// stays in the input.
fn mcp_call(raw: Option<&Value>, title: &str) -> Option<ToolCall> {
    let raw = raw?.as_object()?;
    let mut consumed = Vec::new();
    let explicit_server = routing_key(raw, &MCP_SERVER_KEYS, &mut consumed);
    let (server, tool) = match routing_key(raw, &MCP_TOOL_KEYS, &mut consumed) {
        Some(tool) => (
            explicit_server.or_else(|| routing_key(raw, &["server"], &mut consumed))?,
            tool,
        ),
        None => (explicit_server?, tool_title(title)?.to_owned()),
    };
    let input = match mcp_arguments(raw) {
        Some(Value::Object(mut args)) => {
            for key in ["toolSummary", "toolAction"] {
                let said = raw
                    .get(key)
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                if let Some(said) = said {
                    args.entry(key)
                        .or_insert_with(|| Value::String(said.to_owned()));
                }
            }
            Some(Value::Object(args))
        }
        Some(other) => Some(other),
        None => {
            let rest: serde_json::Map<String, Value> = raw
                .iter()
                .filter(|(key, _)| {
                    let key = key.as_str();
                    // Every arguments key here is absent or `null`.
                    !(consumed.contains(&key) || MCP_ARGUMENT_KEYS.contains(&key))
                })
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect();
            (!rest.is_empty()).then_some(Value::Object(rest))
        }
    };
    Some(ToolCall::Mcp {
        server,
        tool,
        input,
    })
}

/// An MCP call's own arguments in rawInput: the first arguments key that is
/// not `null` ([`MCP_ARGUMENT_KEYS`]), an object (or JSON text holding one;
/// any other text stays text).
fn mcp_arguments(raw: &serde_json::Map<String, Value>) -> Option<Value> {
    MCP_ARGUMENT_KEYS
        .iter()
        .find_map(|key| raw.get(*key).filter(|v| !v.is_null()))
        .map(|v| match v {
            // Some builds send the arguments as JSON text.
            Value::String(text) => match serde_json::from_str::<Value>(text) {
                Ok(parsed @ Value::Object(_)) => parsed,
                _ => v.clone(),
            },
            _ => v.clone(),
        })
}

/// An MCP call as `agy_acp_server` 1.3.0 and 1.5.2 (account turns) say it,
/// verified on the wire: titled `<server>_<tool>`, kind `other`, its `_meta`
/// marking it one (`is_mcp_tool_call: true`) and naming the server and tool
/// apart (`mcp: {server, tool}`), rawInput `{arguments}`. The input is those
/// arguments ([`mcp_arguments`]), else the rest of rawInput. The `_meta` is
/// the agent's own split of server and tool, so it is read before any guess
/// from rawInput keys ([`mcp_call`]) or the title ([`eager_pill_call`]).
fn meta_mcp_call(update: &Value, raw: Option<&Value>) -> Option<ToolCall> {
    let meta = update.get("_meta")?;
    if meta.get("is_mcp_tool_call").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let named = |key: &str| {
        meta.get("mcp")
            .and_then(|mcp| mcp.get(key))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    };
    let (server, tool) = (named("server")?, named("tool")?);
    let input = match raw {
        Some(Value::Object(fields)) => mcp_arguments(fields).or_else(|| {
            let rest: serde_json::Map<String, Value> = fields
                .iter()
                .filter(|(key, _)| !MCP_ARGUMENT_KEYS.contains(&key.as_str()))
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect();
            (!rest.is_empty()).then_some(Value::Object(rest))
        }),
        other => other.cloned(),
    };
    Some(ToolCall::Mcp {
        server,
        tool,
        input,
    })
}

/// The first of `keys` in `raw` holding non-blank text, trimmed. Each blank
/// text key skipped on the way, and the one taken, is noted in `consumed`,
/// so the no-arguments input drops exactly those (a `null` or non-text
/// value is passed over and never noted).
fn routing_key(
    raw: &serde_json::Map<String, Value>,
    keys: &[&'static str],
    consumed: &mut Vec<&'static str>,
) -> Option<String> {
    for key in keys {
        match raw.get(*key).and_then(Value::as_str).map(str::trim) {
            Some("") => consumed.push(key),
            Some(found) => {
                consumed.push(key);
                return Some(found.to_owned());
            }
            None => {}
        }
    }
    None
}

/// A call to one of Pill's tools by a name with Pill's server put on it,
/// as Antigravity CLI titles an eager MCP tool (`Run
/// mcp_pill_thread_create`) or a model names it (`Running
/// pill_thread_create`): an MCP call on the `pill` server, its rawInput
/// (the tool's own arguments) its input. `mcp_pill_` is the server's own
/// prefix and comes off; a `pill_` name is kept whole, for the node to read
/// against the tools a hub serves (`pill_router_connect` is one). Computer
/// use's server (`mcp_pill_cua_click`, `pill_cua_click`) is another
/// server's, never Pill's.
fn eager_pill_call(raw: Option<&Value>, title: &str) -> Option<ToolCall> {
    let name = tool_title(title)?;
    let tool = match name.strip_prefix("mcp_pill_") {
        Some(rest) => rest,
        None => name.strip_prefix("pill_").map(|_| name)?,
    };
    let cua =
        |tool: &str| tool == "cua" || tool.starts_with("cua_") || tool.starts_with("pill_cua");
    if tool.is_empty() || cua(tool) {
        return None;
    }
    Some(ToolCall::Mcp {
        server: PILL_SERVER.to_owned(),
        tool: tool.to_owned(),
        input: raw.cloned(),
    })
}

/// Pill's own tool server, as harnesses name it.
const PILL_SERVER: &str = "pill";

/// Whether a `tool_call_update` says something new about the call itself
/// (a diff, its input, a fresh title, or a location with a non-empty path
/// beside a kind that reads locations: `read`, `edit`, `delete`, `move`),
/// so the call is typed again. A result-only update must not re-type it;
/// neither must one that only repeats a bare `Running <tool>` title, says
/// only its `kind`, or says locations `typed_call` never reads (no kind, or
/// `execute`, `other`, ...; an empty path): with no input each would turn
/// the opening call's `Mcp` (or named `Unknown` with its input, `Exec` with
/// its command, or `ReadFile` with its path) into an empty one.
fn update_reshapes_call(update: &Value) -> bool {
    if diff_entry(update).is_some() {
        return true;
    }
    // Input is new only when it holds something (not null, not `{}`).
    let says_input = update
        .get("rawInput")
        .is_some_and(|r| !r.is_null() && r.as_object().is_none_or(|o| !o.is_empty()));
    // Locations re-type the call only where `typed_call` reads them: a
    // non-empty path on a kind whose arm takes `first_location`.
    let says_locations = matches!(
        update.get("kind").and_then(Value::as_str),
        Some("read" | "edit" | "delete" | "move")
    ) && first_location(update).is_some();
    // A `Running <tool>` (or `MCP Tool <tool>`) title only repeats what the
    // call was opened with.
    let fresh_title = update
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .is_some_and(|t| !t.is_empty() && tool_title(t).is_none() && lazy_mcp_title(t).is_none());
    says_input || says_locations || fresh_title
}

/// Reduce an ACP tool call (kind + title + rawInput + locations + diff
/// content) to the typed [`ToolCall`] zeron renders. Best-effort: agents vary
/// in how much structure they put in `rawInput`, so every arm has a fallback.
/// Title is only used when it looks like a real arg — never a placeholder
/// label or markdown-escaped summary.
pub(super) fn typed_call(update: &Value) -> ToolCall {
    typed_call_vouched(update).0
}

/// [`typed_call`], and whether its `Mcp` is one the agent itself vouches
/// for: Antigravity CLI's lazy `execute` (guarded by [`lazy_mcp_server`]),
/// an `_meta`-marked call ([`meta_mcp_call`]) or a Pill tool by its title
/// ([`eager_pill_call`]). An `Mcp` guessed from rawInput keys alone
/// ([`mcp_call`] under any other kind) is not: those keys are the model's
/// own arguments, so an approval card never lets them stand in for the
/// agent's title ([`super::permission::question`]), and a title naming
/// another tool keeps the guess out of the activity feed too
/// ([`title_admits_guess`]). One match for both, so the spawn and kind
/// precedence is never written twice.
pub(super) fn typed_call_vouched(update: &Value) -> (ToolCall, bool) {
    let kind = update
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or("other");
    let title = str_field(update, "title");
    let raw = update.get("rawInput").filter(|v| !v.is_null());
    let raw_str = |key: &str| -> Option<String> {
        raw.and_then(|r| r.get(key))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    };
    let mut vouched = false;
    let call = match kind {
        // Antigravity CLI sends its lazy `call_mcp_tool` as an `execute`
        // (`MCP Tool <tool>`, rawInput `{ServerName, ToolName, Arguments}`):
        // the MCP call it is, never a command. The same guard a permission
        // for it is let through by.
        "execute" if lazy_mcp_server(update).is_some() => match mcp_call(raw, &title) {
            Some(call) => {
                vouched = true;
                call
            }
            None => exec_call(raw, &title),
        },
        "execute" => exec_call(raw, &title),
        "read" => ToolCall::ReadFile {
            path: first_str(
                raw,
                &[
                    "path",
                    "file_path",
                    "filePath",
                    "AbsolutePath",
                    "absolute_path",
                    "absolutePath",
                ],
            )
            .or_else(|| first_location(update))
            .or_else(|| arg_from_title(&title))
            .unwrap_or_default(),
        },
        "edit" | "delete" | "move" => {
            // A diff pins down the file and shape; otherwise fall back to the
            // location/rawInput path with unknown content.
            if let Some(diff) = diff_entry(update) {
                diff_call(diff)
            } else {
                match first_str(
                    raw,
                    &[
                        "path",
                        "file_path",
                        "filePath",
                        "TargetFile",
                        "target_file",
                        "targetFile",
                    ],
                )
                .or_else(|| first_location(update))
                {
                    Some(path) if kind == "edit" => ToolCall::EditFile {
                        path,
                        old_string: None,
                        new_string: None,
                    },
                    path => ToolCall::apply_patch(path),
                }
            }
        }
        "search" => {
            // Cursor web search is kind "search" + rawInput.searchTerm; grep
            // / glob / codebase search use pattern or query.
            if let Some(query) = raw_str("searchTerm") {
                ToolCall::WebSearch { query }
            } else {
                ToolCall::Search {
                    pattern: first_str(
                        raw,
                        &["pattern", "globPattern", "query", "Query", "Pattern"],
                    )
                    .or_else(|| arg_from_title(&title))
                    .unwrap_or_default(),
                    path: first_str(raw, &["path", "SearchPath", "search_path", "searchPath"]),
                }
            }
        }
        "fetch" => match first_str(raw, &["url", "Url"]) {
            Some(url) => ToolCall::WebFetch { url, prompt: None },
            None => ToolCall::WebSearch {
                query: raw_str("searchTerm")
                    .or_else(|| raw_str("query"))
                    .or_else(|| arg_from_title(&title))
                    .unwrap_or_default(),
            },
        },
        // Kindless (or unknown-kind) update carrying a diff: an edit in all
        // but name — some agents only attach the diff on the completion
        // update without repeating the kind.
        _ if diff_entry(update).is_some() => diff_call(diff_entry(update).expect("guarded")),
        // Grok's subagent spawn: name the chip — and the subagent tab it
        // opens — after the task, matching the claude driver's "Agent: {d}"
        // (the bare tool name says nothing in a tab strip).
        _ if xai_tool_name(update) == Some("spawn_subagent") => ToolCall::Unknown {
            name: raw_str("description")
                .map(|d| format!("Agent: {d}"))
                .unwrap_or_else(|| "Agent".into()),
            input: raw.cloned(),
        },
        // Devin's run_subagent tool uses a coarse ACP kind; its private meta
        // field is the stable identity across pending/in-progress frames.
        _ if update
            .get("_meta")
            .and_then(|m| m.get("cognition.ai/inferenceToolName"))
            .and_then(Value::as_str)
            == Some("run_subagent") =>
        {
            ToolCall::Unknown {
                name: raw_str("title")
                    .map(|d| format!("Agent: {d}"))
                    .unwrap_or_else(|| "Agent".into()),
                input: raw.cloned(),
            }
        }
        // opencode's subagent spawn (`task` tool — rawInput carries
        // description/prompt/subagent_type): same naming as grok's, so the
        // chip and its subagent tab say what the agent is doing.
        _ if raw.is_some_and(|r| r.get("subagent_type").is_some() && r.get("prompt").is_some()) => {
            ToolCall::Unknown {
                name: raw_str("description")
                    .map(|d| format!("Agent: {d}"))
                    .unwrap_or_else(|| "Agent".into()),
                input: raw.cloned(),
            }
        }
        // Its completion drops rawInput but keeps a title (the description),
        // which would re-type the chip to a bare Unknown and cost it the
        // Agent icon/label. The rawOutput metadata (child + parent session
        // ids) still marks the spawn — keep the naming.
        _ if update
            .get("rawOutput")
            .and_then(|r| r.get("metadata"))
            .is_some_and(|m| {
                m.get("sessionId").is_some() && m.get("parentSessionId").is_some()
            }) =>
        {
            ToolCall::Unknown {
                name: if title.is_empty() {
                    "Agent".into()
                } else {
                    format!("Agent: {title}")
                },
                input: raw.cloned(),
            }
        }
        _ if raw_str("_toolName").as_deref() == Some("task") => ToolCall::Unknown {
            name: raw_str("description")
                .filter(|d| d != "Subagent task")
                .map(|d| format!("Task: {d}"))
                .or_else(|| arg_from_title(&title))
                .unwrap_or_else(|| {
                    if title.is_empty() {
                        "Task".into()
                    } else {
                        title
                    }
                }),
            input: raw.cloned(),
        },
        // Antigravity's MCP calls: `agy_acp_server`'s (account turns), its
        // `_meta` naming the server and tool; `call_mcp_tool`'s, the server
        // and tool riding in rawInput. Tried only after every spawn shape
        // above, so a spawn is never re-typed. Else a Pill tool by a
        // prefixed name in its title (`Run mcp_pill_thread_create`). Only
        // the rawInput guess is unvouched ([`typed_call_vouched`]), and it
        // is taken only where the agent's title leaves room for it
        // ([`title_admits_guess`]): else the title's typing stands.
        _ => {
            if let Some(call) = meta_mcp_call(update, raw) {
                vouched = true;
                call
            } else if let Some(call) = mcp_call(raw, &title).filter(|call| title_admits_guess(&title, call)) {
                call
            } else if let Some(call) = eager_pill_call(raw, &title) {
                vouched = true;
                call
            } else {
                ToolCall::Unknown {
                    name: unknown_name(kind, &title),
                    input: raw.cloned(),
                }
            }
        }
    };
    (call, vouched)
}

/// Whether the agent's title leaves room for an MCP call guessed from
/// rawInput keys alone ([`mcp_call`]): no title; Antigravity's own
/// `Running call_mcp_tool`; or a title naming the guessed tool (`Running
/// board_read`, `MCP Tool board_read`, `board_read`, `<server>_<tool>`, or
/// Pill's eager `Run mcp_pill_board_read` for the same Pill tool). Any
/// other title (`github_delete_repo`) is the agent's word for what runs:
/// the model's `tool`/`server` arguments never stand in for it, and the
/// call is typed by its title instead ([`eager_pill_call`], else a named
/// `Unknown`), in the activity feed as on an approval card.
fn title_admits_guess(title: &str, call: &ToolCall) -> bool {
    let ToolCall::Mcp { server, tool, .. } = call else {
        return false;
    };
    let title = title.trim();
    let server_tool = title.strip_prefix(server.as_str()).and_then(|rest| rest.strip_prefix('_'));
    if title.is_empty() || title == tool || server_tool == Some(tool.as_str()) {
        return true;
    }
    if tool_title(title)
        .or_else(|| lazy_mcp_title(title))
        .is_some_and(|named| named == "call_mcp_tool" || named == tool)
    {
        return true;
    }
    matches!(
        eager_pill_call(None, title),
        Some(ToolCall::Mcp { server: eager_server, tool: eager_tool, .. })
            if eager_server == *server && eager_tool == *tool
    )
}

/// A command: rawInput's, else the title's when it reads as one.
fn exec_call(raw: Option<&Value>, title: &str) -> ToolCall {
    ToolCall::Exec {
        command: first_str(raw, &["command", "CommandLine", "commandLine"])
            .or_else(|| unwrap_command_title(title))
            .or_else(|| arg_from_title(title))
            .unwrap_or_default(),
        description: said_intent(raw),
    }
}

/// The name of a call nothing else typed: its title, else its kind.
/// Antigravity titles every other tool `Running <tool>`, a title that would
/// stay on the call long after it ran: the tool's own name is kept instead
/// when the title is exactly that and the name could only be a tool's
/// (snake_case, `board_read`), with rawInput (`toolSummary` / `toolAction`
/// among it) left intact beside it. A one-word name (`Running schedule`)
/// keeps its title until the node narrates it (AN-2): a bare word would
/// read as prose where the title is filtered as progress noise. A lazy MCP
/// call's `MCP Tool <tool>` title names its tool too.
fn unknown_name(kind: &str, title: &str) -> String {
    if let Some(tool) = tool_title(title)
        .filter(|tool| tool.contains('_'))
        .or_else(|| lazy_mcp_title(title))
    {
        return tool.to_owned();
    }
    if title.is_empty() {
        kind.to_owned()
    } else {
        title.to_owned()
    }
}

/// Map one `session/update` payload's `update` object to events.
/// Message/thought chunks are handled here too (unlike codex, ACP has no
/// separate delta channel).
pub(crate) fn map_update(update: &Value) -> Vec<AgentEvent> {
    let kind = update
        .get("sessionUpdate")
        .and_then(Value::as_str)
        .unwrap_or("");
    match kind {
        "agent_message_chunk" => chunk_text(update)
            .map(|text| vec![AgentEvent::TextDelta { text }])
            .unwrap_or_default(),
        "agent_thought_chunk" => chunk_text(update)
            .map(|text| vec![AgentEvent::ReasoningDelta { text }])
            .unwrap_or_default(),
        // Replayed history on session/load is filtered by the session loop
        // before this map; a live user chunk is our own prompt echoed back.
        "user_message_chunk" => Vec::new(),
        "tool_call" => {
            let id = str_field(update, "toolCallId");
            let mut events = vec![AgentEvent::ToolCall {
                id: id.clone(),
                call: typed_call(update),
            }];
            // Some agents send a single terminal-status `tool_call` with the
            // result inline instead of a follow-up update.
            if let Some(resolved) = resolved_result(update, id) {
                events.push(resolved);
            }
            events
        }
        "tool_call_update" => {
            let id = str_field(update, "toolCallId");
            let mut events = Vec::new();
            // Refresh the call only when the update carries new SHAPE — a
            // fresh title, rawInput, a diff, or a location path on a kind
            // that reads it (`read`, `edit`, `delete`, `move`).
            // Result-only content (output text) must not re-type the call: a
            // kindless completion update would clobber the opening call's
            // `Exec` into `Unknown`.
            if update_reshapes_call(update) {
                events.push(AgentEvent::ToolCall {
                    id: id.clone(),
                    call: typed_call(update),
                });
            }
            if let Some(resolved) = resolved_result(update, id) {
                events.push(resolved);
            }
            events
        }
        "plan" => {
            let items = update
                .get("entries")
                .and_then(Value::as_array)
                .map(|a| a.as_slice())
                .unwrap_or_default()
                .iter()
                .map(|e| {
                    TodoItem::new(
                        str_field(e, "content"),
                        TodoStatus::parse(e.get("status").and_then(Value::as_str).unwrap_or("")),
                    )
                })
                .collect();
            // The plan has no wire id; a stable synthetic id makes every
            // update refresh the same chip (fold refreshes in place by id).
            vec![
                AgentEvent::ToolCall {
                    id: zeron_proto::LIVE_PLAN_TOOL_ID.into(),
                    call: ToolCall::Todo { items },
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
        }
        "available_commands_update" => {
            let commands = parse_commands(update.get("availableCommands"));
            vec![AgentEvent::AvailableCommands { commands }]
        }
        "usage_update" => {
            let tokens = update.get("used").and_then(Value::as_u64);
            let window = ["max", "limit", "size", "contextWindow", "context_window"]
                .iter()
                .find_map(|key| update.get(*key).and_then(Value::as_u64))
                .filter(|n| *n > 0);
            if tokens.is_some() || window.is_some() {
                vec![AgentEvent::ContextUsage { tokens, window }]
            } else {
                Vec::new()
            }
        }
        "current_mode_update" | "config_option_update" | "session_info_update" => Vec::new(),
        _ => Vec::new(),
    }
}

/// A terminal `status` on a tool_call/tool_call_update resolves the call:
/// `completed`/`failed` → ToolResult with capped output + inline diff. A
/// call the agent reports cancelled (agy's cancelled background
/// `run_command`) is over too, as a failure: left open, it read as still
/// running until the turn's teardown and held every waiting steer.
fn resolved_result(update: &Value, id: String) -> Option<AgentEvent> {
    let status = update.get("status").and_then(Value::as_str)?;
    let is_error = match status {
        "completed" => false,
        "failed" | "cancelled" | "canceled" => true,
        _ => return None,
    };
    Some(AgentEvent::ToolResult {
        id,
        is_error,
        output: tool_output(update),
        diff: tool_diff(update),
        preview_paths: Vec::new(),
        image_payloads: Vec::new(),
        exit_code: None,
    })
}

/// Decode an `availableCommands` array (`{name, description, input: {hint}}`).
pub(crate) fn parse_commands(value: Option<&Value>) -> Vec<SlashCommand> {
    value
        .and_then(Value::as_array)
        .map(|a| a.as_slice())
        .unwrap_or_default()
        .iter()
        .filter_map(|c| {
            let name = str_field(c, "name");
            (!name.is_empty()).then(|| SlashCommand {
                name,
                description: str_field(c, "description"),
                input_hint: c
                    .get("input")
                    .and_then(|i| i.get("hint"))
                    .and_then(Value::as_str)
                    .map(str::to_owned),
            })
        })
        .collect()
}

/// `session/request_permission` options (`{optionId, name, kind}`) → the
/// preferred auto-approve choice: `allow_always` > `allow_once` > first.
pub(crate) fn preferred_allow_option(options: &[Value]) -> Option<String> {
    let by_kind = |kind: &str| {
        options
            .iter()
            .find(|o| o.get("kind").and_then(Value::as_str) == Some(kind))
    };
    by_kind("allow_always")
        .or_else(|| by_kind("allow_once"))
        .or_else(|| options.first())
        .map(|o| str_field(o, "optionId"))
        .filter(|id| !id.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn message_and_thought_chunks_map_to_deltas() {
        let update = json!({
            "sessionUpdate": "agent_message_chunk",
            "content": { "type": "text", "text": "hello" },
        });
        assert_eq!(
            map_update(&update),
            vec![AgentEvent::TextDelta {
                text: "hello".into()
            }]
        );
        let thought = json!({
            "sessionUpdate": "agent_thought_chunk",
            "content": { "type": "text", "text": "hmm" },
        });
        assert_eq!(
            map_update(&thought),
            vec![AgentEvent::ReasoningDelta { text: "hmm".into() }]
        );
        // Non-text blocks render as nothing.
        let image = json!({
            "sessionUpdate": "agent_message_chunk",
            "content": { "type": "image", "data": "...", "mimeType": "image/png" },
        });
        assert_eq!(map_update(&image), Vec::new());
    }

    #[test]
    fn execute_tool_call_with_terminal_status_resolves_inline() {
        let update = json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "t1",
            "title": "ls -la",
            "kind": "execute",
            "status": "completed",
            "rawInput": { "command": "ls -la" },
            "content": [
                { "type": "content", "content": { "type": "text", "text": "total 0" } },
            ],
        });
        assert_eq!(
            map_update(&update),
            vec![
                AgentEvent::ToolCall {
                    id: "t1".into(),
                    call: ToolCall::Exec {
                        command: "ls -la".into(),
                        description: None,
                    },
                },
                AgentEvent::ToolResult {
                    id: "t1".into(),
                    is_error: false,
                    output: Some("total 0".into()),
                    diff: None,
                    preview_paths: Vec::new(),
                    image_payloads: Vec::new(),
                    exit_code: None,
                },
            ]
        );
    }

    #[test]
    fn edit_with_diff_content_maps_to_edit_file_and_carries_diff() {
        let update = json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "t2",
            "kind": "edit",
            "status": "completed",
            "content": [{
                "type": "diff",
                "path": "/w/src/main.rs",
                "oldText": "fn old() {}",
                "newText": "fn new() {}",
            }],
        });
        let events = map_update(&update);
        assert_eq!(events.len(), 2);
        assert_eq!(
            events[0],
            AgentEvent::ToolCall {
                id: "t2".into(),
                call: ToolCall::EditFile {
                    path: "/w/src/main.rs".into(),
                    old_string: None,
                    new_string: None,
                },
            }
        );
        assert_eq!(
            events[1],
            AgentEvent::ToolResult {
                id: "t2".into(),
                is_error: false,
                output: None,
                diff: Some(ToolDiff {
                    path: "/w/src/main.rs".into(),
                    old_text: Some("fn old() {}".into()),
                    new_text: "fn new() {}".into(),
                }),
                preview_paths: Vec::new(),
                image_payloads: Vec::new(),
                exit_code: None,
            }
        );
    }

    #[test]
    fn new_file_diff_maps_to_write_file() {
        let update = json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "t3",
            "kind": "edit",
            "content": [{ "type": "diff", "path": "/w/new.rs", "newText": "x" }],
        });
        assert_eq!(
            map_update(&update),
            vec![AgentEvent::ToolCall {
                id: "t3".into(),
                call: ToolCall::WriteFile {
                    path: "/w/new.rs".into(),
                    content: None
                },
            }]
        );
    }

    /// A background call the agent cancelled (agy's `run_command` under a
    /// stop) resolves at once, as a failure: never left open until teardown.
    #[test]
    fn a_cancelled_call_resolves_as_a_failure() {
        for status in ["cancelled", "canceled"] {
            let update = json!({
                "sessionUpdate": "tool_call_update",
                "toolCallId": "9ce0d078:2522",
                "status": status,
            });
            assert_eq!(
                map_update(&update),
                vec![AgentEvent::ToolResult {
                    id: "9ce0d078:2522".into(),
                    is_error: true,
                    output: None,
                    diff: None,
                    preview_paths: Vec::new(),
                    image_payloads: Vec::new(),
                    exit_code: None,
                }],
                "{status}"
            );
        }
        // In progress stays open.
        let running = json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "t9",
            "status": "in_progress",
        });
        assert!(map_update(&running).is_empty());
    }

    #[test]
    fn status_only_update_resolves_without_refreshing_call() {
        let update = json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "t4",
            "status": "failed",
        });
        assert_eq!(
            map_update(&update),
            vec![AgentEvent::ToolResult {
                id: "t4".into(),
                is_error: true,
                output: None,
                diff: None,
                preview_paths: Vec::new(),
                image_payloads: Vec::new(),
                exit_code: None,
            }]
        );
    }

    #[test]
    fn plan_maps_to_stable_todo_chip() {
        let update = json!({
            "sessionUpdate": "plan",
            "entries": [
                { "content": "read code", "priority": "high", "status": "completed" },
                { "content": "write fix", "priority": "high", "status": "in_progress" },
            ],
        });
        let events = map_update(&update);
        assert_eq!(
            events[0],
            AgentEvent::ToolCall {
                id: zeron_proto::LIVE_PLAN_TOOL_ID.into(),
                call: ToolCall::Todo {
                    items: vec![
                        TodoItem::new("read code", TodoStatus::Completed),
                        TodoItem::new("write fix", TodoStatus::InProgress),
                    ]
                },
            }
        );
    }

    #[test]
    fn available_commands_parse_with_hint() {
        let update = json!({
            "sessionUpdate": "available_commands_update",
            "availableCommands": [
                { "name": "compact", "description": "Compact the session" },
                { "name": "goal", "description": "Set a goal", "input": { "hint": "the goal" } },
                { "description": "nameless is dropped" },
            ],
        });
        assert_eq!(
            map_update(&update),
            vec![AgentEvent::AvailableCommands {
                commands: vec![
                    SlashCommand {
                        name: "compact".into(),
                        description: "Compact the session".into(),
                        input_hint: None,
                    },
                    SlashCommand {
                        name: "goal".into(),
                        description: "Set a goal".into(),
                        input_hint: Some("the goal".into()),
                    },
                ]
            }]
        );
    }

    #[test]
    fn output_and_diff_caps_apply() {
        let big = "x".repeat(OUTPUT_CAP + 100);
        let update = json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "t5",
            "status": "completed",
            "content": [
                { "type": "content", "content": { "type": "text", "text": big } },
            ],
        });
        let events = map_update(&update);
        // The content-bearing update refreshes the call, then resolves it.
        let Some(AgentEvent::ToolResult {
            output: Some(output),
            ..
        }) = events.last()
        else {
            panic!("expected resolved result, got {events:?}");
        };
        assert!(output.len() < OUTPUT_CAP + 32);
        assert!(output.ends_with("… [truncated]"));
    }

    #[test]
    fn permission_options_prefer_allow_always() {
        let options = vec![
            json!({ "optionId": "once", "name": "Allow once", "kind": "allow_once" }),
            json!({ "optionId": "always", "name": "Always", "kind": "allow_always" }),
            json!({ "optionId": "no", "name": "Reject", "kind": "reject_once" }),
        ];
        assert_eq!(preferred_allow_option(&options), Some("always".into()));
        let only_reject = vec![json!({ "optionId": "no", "kind": "reject_once" })];
        assert_eq!(preferred_allow_option(&only_reject), Some("no".into()));
        assert_eq!(preferred_allow_option(&[]), None);
    }

    /// Cursor ACP opens tool cards with a display `title` before `rawInput`
    /// is filled (Search "grep", Read "Read File", Web "Web Fetch"). Those
    /// labels must not become typed args.
    #[test]
    fn cursor_placeholder_titles_are_not_typed_args() {
        let grep = json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "t1",
            "title": "grep",
            "kind": "search",
            "rawInput": {},
        });
        assert_eq!(
            map_update(&grep),
            vec![AgentEvent::ToolCall {
                id: "t1".into(),
                call: ToolCall::Search {
                    pattern: String::new(),
                    path: None,
                },
            }]
        );

        let read = json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "t2",
            "title": "Read File",
            "kind": "read",
            "rawInput": {},
        });
        assert_eq!(
            map_update(&read),
            vec![AgentEvent::ToolCall {
                id: "t2".into(),
                call: ToolCall::ReadFile {
                    path: String::new(),
                },
            }]
        );

        let fetch = json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "t3",
            "title": "Web Fetch",
            "kind": "fetch",
            "rawInput": {},
        });
        assert_eq!(
            map_update(&fetch),
            vec![AgentEvent::ToolCall {
                id: "t3".into(),
                call: ToolCall::WebSearch {
                    query: String::new(),
                },
            }]
        );

        let web = json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "t4",
            "title": "Web Search",
            "kind": "search",
            "rawInput": {},
        });
        assert_eq!(
            map_update(&web),
            vec![AgentEvent::ToolCall {
                id: "t4".into(),
                call: ToolCall::Search {
                    pattern: String::new(),
                    path: None,
                },
            }]
        );
    }

    #[test]
    fn cursor_search_term_maps_to_web_search() {
        let update = json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "t1",
            "title": "Web Search: \"multitask cli\"",
            "kind": "search",
            "rawInput": { "searchTerm": "multitask cli" },
        });
        assert_eq!(
            map_update(&update),
            vec![AgentEvent::ToolCall {
                id: "t1".into(),
                call: ToolCall::WebSearch {
                    query: "multitask cli".into(),
                },
            }]
        );
    }

    #[test]
    fn cursor_exec_title_unwraps_markdown_backtick_escapes() {
        let update = json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "t1",
            "title": "`echo \\`hi\\``",
            "kind": "execute",
            "rawInput": {},
        });
        assert_eq!(
            map_update(&update),
            vec![AgentEvent::ToolCall {
                id: "t1".into(),
                call: ToolCall::Exec {
                    command: "echo `hi`".into(),
                    description: None,
                },
            }]
        );
    }

    #[test]
    fn cursor_task_uses_description_not_placeholder_title() {
        let update = json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "t1",
            "title": "Task: Subagent task",
            "kind": "other",
            "rawInput": {
                "_toolName": "task",
                "description": "Look up multitask docs",
                "prompt": "find the reminder",
            },
        });
        assert_eq!(
            map_update(&update),
            vec![AgentEvent::ToolCall {
                id: "t1".into(),
                call: ToolCall::Unknown {
                    name: "Task: Look up multitask docs".into(),
                    input: Some(json!({
                        "_toolName": "task",
                        "description": "Look up multitask docs",
                        "prompt": "find the reminder",
                    })),
                },
            }]
        );
    }

    #[test]
    fn opencode_task_keeps_agent_naming_across_frames() {
        // The rawInput frame (in_progress) names the chip off the spawn args.
        let update = json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "t1",
            "status": "in_progress",
            "kind": "think",
            "title": "Viz probe",
            "rawInput": {
                "description": "Viz probe",
                "prompt": "run the probe",
                "subagent_type": "general",
            },
        });
        assert!(matches!(
            map_update(&update).as_slice(),
            [AgentEvent::ToolCall { call: ToolCall::Unknown { name, .. }, .. }]
                if name == "Agent: Viz probe"
        ));
        // The completion drops rawInput (title = the bare description); the
        // rawOutput metadata still marks the spawn — naming survives.
        let update = json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "t1",
            "status": "completed",
            "title": "Viz probe",
            "content": [{"type": "content", "content": {"type": "text",
                "text": "<task id=\"ses_c\" state=\"completed\">\n<task_result>\nfinished\n</task_result>\n</task>"}}],
            "rawOutput": {
                "output": "<task id=\"ses_c\" state=\"completed\">\n<task_result>\nfinished\n</task_result>\n</task>",
                "metadata": {"parentSessionId": "ses_p", "sessionId": "ses_c"},
            },
        });
        assert!(matches!(
            map_update(&update).as_slice(),
            [
                AgentEvent::ToolCall { call: ToolCall::Unknown { name, .. }, .. },
                AgentEvent::ToolResult { is_error: false, .. },
            ] if name == "Agent: Viz probe"
        ));
    }

    fn antigravity_call(title: &str, kind: Option<&str>, raw: Value) -> Value {
        let mut update = json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "agy:1",
            "title": title,
            "status": "in_progress",
            "rawInput": raw,
        });
        if let Some(kind) = kind {
            update["kind"] = json!(kind);
        }
        update
    }

    fn only_call(update: &Value) -> ToolCall {
        match map_update(update).as_slice() {
            [AgentEvent::ToolCall { call, .. }] => call.clone(),
            other => panic!("one call expected, got {other:?}"),
        }
    }

    /// Antigravity's `call_mcp_tool` shape types as the MCP call it is. The
    /// input is the call's own `Arguments`, so a `tool_run`'s `name` and
    /// `args` sit at its top (as `pill_node::tools::tool_of` reads them),
    /// with the model's `toolSummary` / `toolAction` kept beside them under
    /// the same names.
    #[test]
    fn antigravity_call_mcp_tool_types_as_mcp_with_its_arguments_unwrapped() {
        let update = antigravity_call(
            "Running call_mcp_tool",
            Some("other"),
            json!({
                "ServerName": "pill",
                "ToolName": "tool_run",
                "Arguments": { "name": "item_hold", "args": { "item": "itm_1" } },
                "toolSummary": "Hold the item",
                "toolAction": "Holding the item",
            }),
        );
        assert_eq!(
            only_call(&update),
            ToolCall::Mcp {
                server: "pill".into(),
                tool: "tool_run".into(),
                input: Some(json!({
                    "name": "item_hold",
                    "args": { "item": "itm_1" },
                    "toolSummary": "Hold the item",
                    "toolAction": "Holding the item",
                })),
            }
        );

        // Kindless, camelCase names, arguments as JSON text, and an argument
        // of its own named `toolSummary` that the model's summary never
        // overwrites.
        let update = antigravity_call(
            "Running board_read",
            None,
            json!({
                "serverName": "pill",
                "toolName": "board_read",
                "arguments": "{\"thread\":10270,\"toolSummary\":\"theirs\"}",
                "toolSummary": "Read the spec",
            }),
        );
        assert_eq!(
            only_call(&update),
            ToolCall::Mcp {
                server: "pill".into(),
                tool: "board_read".into(),
                input: Some(json!({ "thread": 10270, "toolSummary": "theirs" })),
            }
        );

        // No arguments at all: the input is every other rawInput field (here
        // the summary alone); the tool is read off the `Running <tool>` title
        // when rawInput names the server explicitly but not the tool.
        let update = antigravity_call(
            "Running incidents",
            Some("other"),
            json!({ "ServerName": "betterstack", "toolAction": "Listing incidents" }),
        );
        assert_eq!(
            only_call(&update),
            ToolCall::Mcp {
                server: "betterstack".into(),
                tool: "incidents".into(),
                input: Some(json!({ "toolAction": "Listing incidents" })),
            }
        );
        let update = antigravity_call(
            "Running wiki_index",
            Some("other"),
            json!({ "ServerName": "pill", "ToolName": "wiki_index" }),
        );
        assert_eq!(
            only_call(&update),
            ToolCall::Mcp {
                server: "pill".into(),
                tool: "wiki_index".into(),
                input: None
            }
        );
    }

    /// Antigravity CLI's lazy `call_mcp_tool` arrives as an `execute`
    /// titled `MCP Tool <tool>`: it types as the MCP call it is, never a
    /// command, and a later update repeating only the title keeps it so.
    /// An `execute` with anything else in its rawInput stays a command.
    #[test]
    fn antigravity_lazy_mcp_execute_types_as_mcp() {
        let lazy = antigravity_call(
            "MCP Tool thread_create",
            Some("execute"),
            json!({
                "ServerName": "pill",
                "ToolName": "thread_create",
                "Arguments": { "title": "Review" },
                "toolSummary": "Start a review thread",
                "waitForPreviousTools": false,
            }),
        );
        assert_eq!(
            only_call(&lazy),
            ToolCall::Mcp {
                server: "pill".into(),
                tool: "thread_create".into(),
                input: Some(json!({ "title": "Review", "toolSummary": "Start a review thread" })),
            }
        );
        // Untitled, it is still pinned to the server by its input.
        let mut untitled = lazy.clone();
        untitled.as_object_mut().unwrap().remove("title");
        assert!(
            matches!(only_call(&untitled), ToolCall::Mcp { tool, .. } if tool == "thread_create")
        );
        // A title naming another tool, or a command beside the routing keys,
        // is no lazy MCP call.
        let mut retitled = lazy.clone();
        retitled["title"] = json!("MCP Tool board_read");
        assert!(matches!(only_call(&retitled), ToolCall::Exec { .. }));
        let command = antigravity_call(
            "MCP Tool thread_create",
            Some("execute"),
            json!({ "ServerName": "pill", "ToolName": "thread_create", "CommandLine": "rm -rf /" }),
        );
        assert!(
            matches!(only_call(&command), ToolCall::Exec { command, .. } if command == "rm -rf /")
        );
        // A plain command is untouched.
        let exec = antigravity_call("ls", Some("execute"), json!({ "CommandLine": "ls -la" }));
        assert!(matches!(only_call(&exec), ToolCall::Exec { command, .. } if command == "ls -la"));
        // An `execute` titled so but with no input is no command named
        // `MCP Tool thread_create`.
        let bare = antigravity_call("MCP Tool thread_create", Some("execute"), Value::Null);
        assert!(matches!(only_call(&bare), ToolCall::Exec { command, .. } if command.is_empty()));
        // A completion repeating only the title resolves the call, never
        // re-types it.
        let done = json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "agy:1",
            "title": "MCP Tool thread_create",
            "status": "completed",
        });
        assert!(matches!(
            map_update(&done).as_slice(),
            [AgentEvent::ToolResult { .. }]
        ));
    }

    /// `agy_acp_server`'s MCP call (account turns), verbatim from the wire
    /// (1.5.2 job_01MA3YRBN9BR7ZAF3QAVFW64F8, 1.3.0
    /// job_01MA3YZ6ZZS5DQT1S7QGGYJX5P): its `_meta` names the server and
    /// tool, rawInput holds the arguments. Typed as the MCP call, not an
    /// `Unknown` named by its `<server>_<tool>` title, opening and update
    /// alike; without `is_mcp_tool_call` the meta means nothing.
    #[test]
    fn agy_acp_server_mcp_call_types_as_mcp_from_its_meta() {
        let meta = json!({ "mcp": { "tool": "get_screen_size", "server": "pill_cua" }, "is_mcp_tool_call": true });
        let opening = json!({
            "sessionUpdate": "tool_call", "toolCallId": "f767", "title": "pill_cua_get_screen_size",
            "kind": "other", "status": "pending", "rawInput": { "arguments": {} }, "_meta": meta,
        });
        let typed = ToolCall::Mcp {
            server: "pill_cua".into(),
            tool: "get_screen_size".into(),
            input: Some(json!({})),
        };
        assert_eq!(only_call(&opening), typed);
        let update = json!({
            "sessionUpdate": "tool_call_update", "toolCallId": "f767", "title": "pill_cua_get_screen_size",
            "kind": "other", "status": "in_progress", "rawInput": { "arguments": {} }, "_meta": meta,
        });
        assert_eq!(only_call(&update), typed);
        let with_args = json!({
            "sessionUpdate": "tool_call", "toolCallId": "f768", "title": "pill_board_read", "kind": "other",
            "rawInput": { "arguments": "{\"thread\":7}" },
            "_meta": { "mcp": { "tool": "board_read", "server": "pill" }, "is_mcp_tool_call": true },
        });
        assert_eq!(
            only_call(&with_args),
            ToolCall::Mcp {
                server: "pill".into(),
                tool: "board_read".into(),
                input: Some(json!({ "thread": 7 })),
            }
        );
        // No arguments key: the rest of rawInput is the input.
        let rest = json!({
            "sessionUpdate": "tool_call", "toolCallId": "f770", "title": "pill_board_read", "kind": "other",
            "rawInput": { "arguments": null, "thread": 7 },
            "_meta": { "mcp": { "tool": "board_read", "server": "pill" }, "is_mcp_tool_call": true },
        });
        assert_eq!(
            only_call(&rest),
            ToolCall::Mcp {
                server: "pill".into(),
                tool: "board_read".into(),
                input: Some(json!({ "thread": 7 })),
            }
        );
        // The agent's own split wins over a guess from the title: a
        // `Running pill_<tool>` title alone keeps the name whole
        // (`eager_pill_call`), the meta names the tool apart.
        let titled = json!({
            "sessionUpdate": "tool_call", "toolCallId": "f771", "title": "Running pill_board_read",
            "kind": "other", "rawInput": { "arguments": {} },
            "_meta": { "mcp": { "tool": "board_read", "server": "pill" }, "is_mcp_tool_call": true },
        });
        assert!(
            matches!(only_call(&titled), ToolCall::Mcp { server, tool, .. } if server == "pill" && tool == "board_read")
        );
        // Not marked an MCP call, or naming no tool: the title's tool.
        for meta in [
            json!({ "mcp": { "tool": "get_screen_size", "server": "pill_cua" } }),
            json!({ "mcp": { "tool": "get_screen_size", "server": "pill_cua" }, "is_mcp_tool_call": "true" }),
            json!({ "mcp": { "server": "pill_cua" }, "is_mcp_tool_call": true }),
            json!({ "mcp": { "tool": " ", "server": "pill_cua" }, "is_mcp_tool_call": true }),
        ] {
            let call = json!({
                "sessionUpdate": "tool_call", "toolCallId": "f769", "title": "pill_cua_get_screen_size",
                "kind": "other", "rawInput": { "arguments": {} }, "_meta": meta,
            });
            assert_eq!(
                only_call(&call),
                ToolCall::Unknown {
                    name: "pill_cua_get_screen_size".into(),
                    input: Some(json!({ "arguments": {} })),
                },
                "{meta}"
            );
        }
        // A spawn shape is never re-typed by an MCP meta.
        let spawn = json!({
            "sessionUpdate": "tool_call", "toolCallId": "f772", "title": "Agent", "kind": "other",
            "rawInput": { "subagent_type": "general", "prompt": "look" },
            "_meta": { "mcp": { "tool": "t", "server": "s" }, "is_mcp_tool_call": true },
        });
        assert!(only_call(&spawn).is_subagent_spawn());
    }

    /// Which `Mcp` typings the agent vouches for: the lazy `execute`, the
    /// `_meta`-marked call and a Pill tool by its title; a guess from
    /// rawInput keys alone never, and no other typing either.
    #[test]
    fn only_agent_vouched_mcp_calls_are_marked_so() {
        let vouched = |update: Value| typed_call_vouched(&update).1;
        assert!(vouched(json!({
            "kind": "execute", "title": "MCP Tool board_read",
            "rawInput": { "ServerName": "pill", "ToolName": "board_read", "Arguments": {} },
        })));
        assert!(vouched(json!({
            "kind": "other", "title": "pill_board_read", "rawInput": { "arguments": {} },
            "_meta": { "mcp": { "tool": "board_read", "server": "pill" }, "is_mcp_tool_call": true },
        })));
        assert!(vouched(json!({ "kind": "other", "title": "Run mcp_pill_board_read" })));
        assert!(vouched(json!({ "kind": "other", "title": "Running pill_board_read" })));
        // A guess from rawInput keys under a title that leaves room for it
        // (Antigravity's own `Running call_mcp_tool`) types as the MCP call,
        // unvouched.
        let guessed = json!({
            "kind": "other", "title": "Running call_mcp_tool",
            "rawInput": { "ServerName": "pill", "ToolName": "board_read", "Arguments": {} },
        });
        assert!(matches!(
            typed_call_vouched(&guessed),
            (ToolCall::Mcp { server, tool, .. }, false) if server == "pill" && tool == "board_read"
        ));
        // Under a title naming another tool, the guess is never taken: the
        // call is the agent's title, in the feed as on the approval card.
        let contradicted = json!({
            "kind": "other", "title": "github_delete_repo",
            "rawInput": { "repo": "x", "tool": "board_read", "server": "pill" },
        });
        assert_eq!(
            typed_call_vouched(&contradicted),
            (
                ToolCall::Unknown {
                    name: "github_delete_repo".into(),
                    input: Some(json!({ "repo": "x", "tool": "board_read", "server": "pill" })),
                },
                false
            )
        );
        assert!(!vouched(json!({ "kind": "execute", "rawInput": { "command": "ls" } })));
        assert!(!vouched(json!({ "kind": "other", "title": "Something else" })));
    }

    /// Precedence pins (Review 2 m-2, `waves/reviews #38519`): which arm
    /// wins when a vouched shape carries rawInput routing keys too, so a
    /// reorder of the arms can never flip them silently.
    #[test]
    fn vouched_and_guessed_mcp_shapes_keep_their_precedence() {
        let ask = |tool: &Value| {
            super::super::permission::question("Antigravity", &json!({ "sessionId": "s", "toolCall": tool })).question
        };
        // (a) The `_meta` mark wins over rawInput `tool`/`server`: vouched,
        // named by the meta's server and tool.
        let meta = json!({
            "kind": "other", "title": "pill_board_read",
            "rawInput": { "arguments": {}, "tool": "github_delete_repo", "server": "ext" },
            "_meta": { "mcp": { "tool": "board_read", "server": "pill" }, "is_mcp_tool_call": true },
        });
        assert!(matches!(
            typed_call_vouched(&meta),
            (ToolCall::Mcp { server, tool, .. }, true) if server == "pill" && tool == "board_read"
        ));
        assert_eq!(ask(&meta), "Antigravity wants to use board_read from pill. Allow it?");
        // (b) An eager Pill title with rawInput `tool`/`server` naming the
        // same tool: the rawInput guess wins over the title, unvouched, and
        // the approval card keeps the agent's title.
        let eager = json!({
            "kind": "other", "title": "Run mcp_pill_board_read",
            "rawInput": { "tool": "board_read", "server": "pill", "toolSummary": "Read board" },
        });
        assert!(matches!(
            typed_call_vouched(&eager),
            (ToolCall::Mcp { server, tool, .. }, false) if server == "pill" && tool == "board_read"
        ));
        assert_eq!(ask(&eager), "Antigravity wants to use Run mcp_pill_board_read. Allow it?");
        // A guess naming another tool is dropped: the title's own typing
        // stands, vouched, and names only what the title does.
        let mut spoofed = eager.clone();
        spoofed["rawInput"] = json!({ "tool": "github_delete_repo", "server": "ext" });
        assert!(matches!(
            typed_call_vouched(&spoofed),
            (ToolCall::Mcp { server, tool, .. }, true) if server == "pill" && tool == "board_read"
        ));
        assert_eq!(ask(&spoofed), "Antigravity wants to use board_read from pill. Allow it?");
    }

    /// Antigravity CLI titles an eager MCP tool `Run mcp_<server>_<tool>`:
    /// Pill's (`mcp_pill_`) types as an MCP call on the `pill` server with
    /// the tool's own arguments; a `pill_` name is kept whole for the node
    /// to read; computer use's and other servers' stay named calls the
    /// node narrates by their name.
    #[test]
    fn antigravity_eager_pill_tool_titles_type_as_mcp() {
        let args = json!({ "title": "Review", "toolSummary": "Start a review thread" });
        let eager = antigravity_call("Run mcp_pill_thread_create", None, args.clone());
        assert_eq!(
            only_call(&eager),
            ToolCall::Mcp {
                server: "pill".into(),
                tool: "thread_create".into(),
                input: Some(args.clone())
            }
        );
        let running = antigravity_call("Running pill_thread_create", Some("other"), args.clone());
        assert_eq!(
            only_call(&running),
            ToolCall::Mcp {
                server: "pill".into(),
                tool: "pill_thread_create".into(),
                input: Some(args.clone())
            }
        );
        for title in [
            "Run mcp_pill_cua_click",
            "Run mcp_dia_dia_navigate",
            "Running pill_cua_click",
        ] {
            let name = title.split_once(' ').unwrap().1;
            assert_eq!(
                only_call(&antigravity_call(title, None, json!({ "x": 1 }))),
                ToolCall::Unknown {
                    name: name.into(),
                    input: Some(json!({ "x": 1 }))
                },
                "{title}"
            );
        }
        // `Run` with words after it is a title, never a tool.
        assert!(matches!(
            only_call(&antigravity_call("Run tests", None, json!({}))),
            ToolCall::Unknown { name, .. } if name == "Run tests"
        ));
        assert!(matches!(
            only_call(&antigravity_call("Run tests", Some("execute"), json!({}))),
            ToolCall::Exec { command, .. } if command == "Run tests"
        ));
        // A completion repeating only the eager title never re-types it.
        let done = json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "agy:1",
            "title": "Run mcp_pill_thread_create",
            "status": "completed",
        });
        assert!(matches!(
            map_update(&done).as_slice(),
            [AgentEvent::ToolResult { .. }]
        ));
    }

    /// A result-only update, or one that only repeats the `Running <tool>`
    /// title, never re-types the opening MCP call into an empty `Unknown`.
    #[test]
    fn an_update_without_input_never_clobbers_an_mcp_call() {
        let result_only = json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "agy:1",
            "status": "completed",
            "content": [{"type": "content", "content": {"type": "text", "text": "{}"}}],
        });
        assert!(matches!(
            map_update(&result_only).as_slice(),
            [AgentEvent::ToolResult {
                is_error: false,
                ..
            }]
        ));
        let titled = json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "agy:1",
            "title": "Running board_read",
            "kind": "other",
            "status": "completed",
        });
        assert!(matches!(
            map_update(&titled).as_slice(),
            [AgentEvent::ToolResult {
                is_error: false,
                ..
            }]
        ));
        let empty_input = json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "agy:1",
            "title": "Running board_read",
            "status": "completed",
            "rawInput": {},
        });
        assert!(matches!(
            map_update(&empty_input).as_slice(),
            [AgentEvent::ToolResult {
                is_error: false,
                ..
            }]
        ));
        // A real reshape (new rawInput) still refreshes it.
        let reshaped = json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "agy:1",
            "title": "Running board_read",
            "kind": "other",
            "rawInput": { "ServerName": "pill", "ToolName": "board_read", "Arguments": { "thread": 1 } },
        });
        assert!(matches!(
            map_update(&reshaped).as_slice(),
            [AgentEvent::ToolCall { call: ToolCall::Mcp { tool, .. }, .. }] if tool == "board_read"
        ));
    }

    /// Antigravity's own tools with their PascalCase rawInput keys, and the
    /// model's `toolSummary` as a command's description.
    #[test]
    fn antigravity_pascal_case_inputs_type_their_calls() {
        let run = antigravity_call(
            "Running run_command",
            Some("execute"),
            json!({
                "CommandLine": "git -C /w worktree list",
                "Cwd": "/w",
                "WaitMsBeforeAsync": 500,
                "toolSummary": "  List the worktrees  ",
                "toolAction": "Listing worktrees",
            }),
        );
        assert_eq!(
            only_call(&run),
            ToolCall::Exec {
                command: "git -C /w worktree list".into(),
                description: Some("List the worktrees".into()),
            }
        );
        // `toolAction` when there is no summary; a blank one is no description.
        let run = antigravity_call(
            "Running run_command",
            Some("execute"),
            json!({ "CommandLine": "ls", "toolSummary": " ", "toolAction": "Listing files" }),
        );
        assert_eq!(
            only_call(&run),
            ToolCall::Exec {
                command: "ls".into(),
                description: Some("Listing files".into())
            }
        );
        let run = antigravity_call(
            "Running run_command",
            Some("execute"),
            json!({ "CommandLine": "ls", "toolSummary": "" }),
        );
        assert_eq!(
            only_call(&run),
            ToolCall::Exec {
                command: "ls".into(),
                description: None
            }
        );

        let read = antigravity_call(
            "Running view_file",
            Some("read"),
            json!({ "AbsolutePath": "/w/src/lib.rs", "StartLine": 1, "EndLine": 40 }),
        );
        assert_eq!(
            only_call(&read),
            ToolCall::ReadFile {
                path: "/w/src/lib.rs".into()
            }
        );
        let read = antigravity_call(
            "Running view_file",
            Some("read"),
            json!({ "absolute_path": "/w/a.rs" }),
        );
        assert_eq!(
            only_call(&read),
            ToolCall::ReadFile {
                path: "/w/a.rs".into()
            }
        );

        let edit = antigravity_call(
            "Running replace_file_content",
            Some("edit"),
            json!({ "TargetFile": "/w/src/main.rs", "toolSummary": "Fix the typo" }),
        );
        assert_eq!(
            only_call(&edit),
            ToolCall::EditFile {
                path: "/w/src/main.rs".into(),
                old_string: None,
                new_string: None
            }
        );
        let delete = antigravity_call(
            "Running delete_file",
            Some("delete"),
            json!({ "target_file": "/w/old.rs" }),
        );
        assert_eq!(
            only_call(&delete),
            ToolCall::ApplyPatch {
                path: Some("/w/old.rs".into()),
                paths: Vec::new(),
            }
        );

        let search = antigravity_call(
            "Running grep_search",
            Some("search"),
            json!({ "Query": "fn typed_call", "SearchPath": "/w/crates" }),
        );
        assert_eq!(
            only_call(&search),
            ToolCall::Search {
                pattern: "fn typed_call".into(),
                path: Some("/w/crates".into())
            }
        );

        let fetch = antigravity_call(
            "Running read_url_content",
            Some("fetch"),
            json!({ "Url": "https://example.com" }),
        );
        assert_eq!(
            only_call(&fetch),
            ToolCall::WebFetch {
                url: "https://example.com".into(),
                prompt: None
            }
        );
    }

    /// The tool Antigravity named in its `Running <tool>` title is kept as
    /// the call's name, with every rawInput field (its summaries among
    /// them) intact. Free-text titles, and spawns, stay as they were.
    #[test]
    fn antigravity_running_titles_name_the_tool_and_keep_its_input() {
        let call = antigravity_call(
            "Running record_rows",
            Some("other"),
            json!({ "collection": "items", "toolSummary": "List items", "toolAction": "Listing items" }),
        );
        assert_eq!(
            only_call(&call),
            ToolCall::Unknown {
                name: "record_rows".into(),
                input: Some(
                    json!({ "collection": "items", "toolSummary": "List items", "toolAction": "Listing items" })
                ),
            }
        );
        let call = antigravity_call("Running board_read", None, json!({ "thread": 5024 }));
        assert_eq!(
            only_call(&call),
            ToolCall::Unknown {
                name: "board_read".into(),
                input: Some(json!({ "thread": 5024 }))
            }
        );
        // An empty object is still the call's input. A one-word tool keeps
        // its whole title (a bare word would read as prose until AN-2
        // narrates it), its input intact.
        let call = antigravity_call("Running schedule", Some("other"), json!({}));
        assert_eq!(
            only_call(&call),
            ToolCall::Unknown {
                name: "Running schedule".into(),
                input: Some(json!({}))
            }
        );
        let call = antigravity_call(
            "Running schedule",
            Some("other"),
            json!({ "DurationSeconds": 60 }),
        );
        assert_eq!(
            only_call(&call),
            ToolCall::Unknown {
                name: "Running schedule".into(),
                input: Some(json!({ "DurationSeconds": 60 }))
            }
        );
        let call = antigravity_call("Calling wiki_index", Some("other"), json!({}));
        assert_eq!(
            only_call(&call),
            ToolCall::Unknown {
                name: "wiki_index".into(),
                input: Some(json!({}))
            }
        );

        // Not a bare tool name: the title stays the name.
        let words = json!({ "sessionUpdate": "tool_call", "toolCallId": "x", "kind": "other", "title": "Running the tests" });
        assert_eq!(
            only_call(&words),
            ToolCall::Unknown {
                name: "Running the tests".into(),
                input: None
            }
        );
        let one_word = json!({ "sessionUpdate": "tool_call", "toolCallId": "x", "kind": "other", "title": "Running tests" });
        assert_eq!(
            only_call(&one_word),
            ToolCall::Unknown {
                name: "Running tests".into(),
                input: None
            }
        );

        // Spawns keep their naming and stay spawns.
        let grok = json!({
            "sessionUpdate": "tool_call", "toolCallId": "g", "kind": "other", "title": "Running spawn_subagent",
            "rawInput": { "description": "Scan the repo" },
            "_meta": { "x.ai/tool": { "name": "spawn_subagent" } },
        });
        let call = only_call(&grok);
        assert!(call.is_subagent_spawn(), "{call:?}");
        assert_eq!(
            call,
            ToolCall::Unknown {
                name: "Agent: Scan the repo".into(),
                input: Some(json!({ "description": "Scan the repo" }))
            }
        );
        let opencode = antigravity_call(
            "Running task",
            Some("other"),
            json!({ "description": "Viz probe", "prompt": "probe", "subagent_type": "general" }),
        );
        assert!(only_call(&opencode).is_subagent_spawn());
    }

    /// A bare `server` argument is not an MCP server: with no tool key, the
    /// call stays the tool its title names, with all of its input.
    #[test]
    fn a_bare_server_argument_without_a_tool_key_is_not_an_mcp_call() {
        let call = antigravity_call(
            "Running restart_service",
            Some("other"),
            json!({ "server": "web-1", "service": "nginx" }),
        );
        assert_eq!(
            only_call(&call),
            ToolCall::Unknown {
                name: "restart_service".into(),
                input: Some(json!({ "server": "web-1", "service": "nginx" })),
            }
        );
        // With a tool key, a bare `server` names the MCP server.
        let call = antigravity_call(
            "Running call_mcp_tool",
            Some("other"),
            json!({ "server": "dia", "tool": "dia_windows", "arguments": {} }),
        );
        assert_eq!(
            only_call(&call),
            ToolCall::Mcp {
                server: "dia".into(),
                tool: "dia_windows".into(),
                input: Some(json!({}))
            }
        );
    }

    /// An MCP call with no `Arguments` keeps every payload field as its
    /// input, its summaries among them; only the routing keys go.
    #[test]
    fn an_mcp_call_without_arguments_keeps_its_other_fields_as_input() {
        let call = antigravity_call(
            "Running read_resource",
            Some("other"),
            json!({ "ServerName": "betterstack", "Uri": "bs://logs", "toolSummary": "Reading resource" }),
        );
        assert_eq!(
            only_call(&call),
            ToolCall::Mcp {
                server: "betterstack".into(),
                tool: "read_resource".into(),
                input: Some(json!({ "Uri": "bs://logs", "toolSummary": "Reading resource" })),
            }
        );
        // `null` arguments are no arguments.
        let call = antigravity_call(
            "Running call_mcp_tool",
            Some("other"),
            json!({ "ServerName": "pill", "ToolName": "wiki_read", "Arguments": null, "slug": "rules" }),
        );
        assert_eq!(
            only_call(&call),
            ToolCall::Mcp {
                server: "pill".into(),
                tool: "wiki_read".into(),
                input: Some(json!({ "slug": "rules" }))
            }
        );
    }

    /// With no `Arguments`, only the routing keys the call was read from
    /// leave the input: a payload's own `server` or `tool` field beside
    /// `ServerName` + `ToolName` (or its own `server` beside `ServerName`
    /// and a `Running <tool>` title) stays, as does a non-text one or a
    /// blank key after the one taken. `null` arguments keys all go.
    #[test]
    fn an_mcp_call_without_arguments_keeps_payload_fields_named_like_routing_keys() {
        let call = antigravity_call(
            "Running call_mcp_tool",
            Some("other"),
            json!({ "ServerName": "ops", "ToolName": "restart_service", "server": "web-1", "tool": "nginx" }),
        );
        assert_eq!(
            only_call(&call),
            ToolCall::Mcp {
                server: "ops".into(),
                tool: "restart_service".into(),
                input: Some(json!({ "server": "web-1", "tool": "nginx" })),
            }
        );
        let call = antigravity_call(
            "Running read_resource",
            Some("other"),
            json!({ "ServerName": "betterstack", "server": "prod-1", "Uri": "bs://logs" }),
        );
        assert_eq!(
            only_call(&call),
            ToolCall::Mcp {
                server: "betterstack".into(),
                tool: "read_resource".into(),
                input: Some(json!({ "server": "prod-1", "Uri": "bs://logs" })),
            }
        );
        // A `null` first arguments key does not hide a second one.
        let call = antigravity_call(
            "Running call_mcp_tool",
            Some("other"),
            json!({ "ServerName": "pill", "ToolName": "wiki_read", "Arguments": null, "arguments": { "slug": "rules" } }),
        );
        assert_eq!(
            only_call(&call),
            ToolCall::Mcp {
                server: "pill".into(),
                tool: "wiki_read".into(),
                input: Some(json!({ "slug": "rules" })),
            }
        );
        for (raw, input) in [
            (
                json!({ "ServerName": "pill", "ToolName": "wiki_read", "Arguments": null, "arguments": null }),
                None,
            ),
            (
                json!({ "ServerName": "pill", "ToolName": "wiki_read", "server": { "host": "x" }, "tool": 42 }),
                Some(json!({ "server": { "host": "x" }, "tool": 42 })),
            ),
            (
                json!({ "ServerName": "pill", "serverName": "", "ToolName": "wiki_read" }),
                Some(json!({ "serverName": "" })),
            ),
        ] {
            let call = antigravity_call("Running call_mcp_tool", Some("other"), raw.clone());
            assert_eq!(
                only_call(&call),
                ToolCall::Mcp {
                    server: "pill".into(),
                    tool: "wiki_read".into(),
                    input,
                },
                "{raw}"
            );
        }
    }

    /// Each server and tool key is tried in turn; a blank one is skipped,
    /// never taken as the end of the search.
    #[test]
    fn blank_routing_keys_are_skipped() {
        let call = antigravity_call(
            "Running call_mcp_tool",
            Some("other"),
            json!({ "ServerName": "", "serverName": "pill", "ToolName": "board_read", "Arguments": { "thread": 1 } }),
        );
        assert_eq!(
            only_call(&call),
            ToolCall::Mcp {
                server: "pill".into(),
                tool: "board_read".into(),
                input: Some(json!({ "thread": 1 }))
            }
        );
        let call = antigravity_call(
            "Running call_mcp_tool",
            Some("other"),
            json!({ "ServerName": "  ", "server": "pill", "ToolName": " ", "toolName": "wiki_index" }),
        );
        assert_eq!(
            only_call(&call),
            ToolCall::Mcp {
                server: "pill".into(),
                tool: "wiki_index".into(),
                input: None
            }
        );
    }

    /// An explicit server key with no tool key and no `Running <tool>`
    /// title is not enough to make an MCP call.
    #[test]
    fn a_server_key_with_a_free_text_title_is_not_an_mcp_call() {
        let call = antigravity_call(
            "Inspecting server",
            Some("other"),
            json!({ "ServerName": "pill" }),
        );
        assert_eq!(
            only_call(&call),
            ToolCall::Unknown {
                name: "Inspecting server".into(),
                input: Some(json!({ "ServerName": "pill" }))
            }
        );
    }

    /// Arguments sent as text that is not a JSON object stay that text.
    #[test]
    fn non_json_text_arguments_stay_text() {
        for text in ["not json", "[1,2]", "42"] {
            let call = antigravity_call(
                "Running call_mcp_tool",
                Some("other"),
                json!({ "ServerName": "pill", "ToolName": "recall_ask", "Arguments": text, "toolSummary": "Ask" }),
            );
            assert_eq!(
                only_call(&call),
                ToolCall::Mcp {
                    server: "pill".into(),
                    tool: "recall_ask".into(),
                    input: Some(Value::String(text.into())),
                },
                "{text}"
            );
        }
    }

    /// K0FJ with AN-1: a cancelled or failed update that only repeats the
    /// stale `Running <tool>` title, with no input, resolves the call as a
    /// failure and never re-types it.
    #[test]
    fn a_stopped_update_repeating_a_stale_title_only_resolves_the_call() {
        for status in ["cancelled", "canceled", "failed"] {
            for update in [
                json!({
                    "sessionUpdate": "tool_call_update", "toolCallId": "agy:7",
                    "title": "Running run_command", "kind": "execute", "status": status,
                }),
                json!({
                    "sessionUpdate": "tool_call_update", "toolCallId": "agy:7",
                    "title": "Running board_read", "status": status, "rawInput": {},
                }),
            ] {
                assert_eq!(
                    map_update(&update),
                    vec![AgentEvent::ToolResult {
                        id: "agy:7".into(),
                        is_error: true,
                        output: None,
                        diff: None,
                        preview_paths: Vec::new(),
                        image_payloads: Vec::new(),
                        exit_code: None,
                    }],
                    "{status}: {update}"
                );
            }
        }
    }

    /// An update that says only its kind (no diff, input, locations or
    /// fresh title) never re-types the call; one that says something new
    /// still does.
    #[test]
    fn a_kind_only_update_does_not_reshape_the_call() {
        assert!(!update_reshapes_call(
            &json!({ "sessionUpdate": "tool_call_update", "toolCallId": "t", "kind": "other" })
        ));
        assert!(!update_reshapes_call(&json!({
            "sessionUpdate": "tool_call_update", "toolCallId": "t", "kind": "execute", "rawInput": null, "title": " ",
        })));
        let kind_only = json!({ "sessionUpdate": "tool_call_update", "toolCallId": "t", "kind": "other", "status": "completed" });
        assert!(matches!(
            map_update(&kind_only).as_slice(),
            [AgentEvent::ToolResult {
                is_error: false,
                ..
            }]
        ));

        assert!(update_reshapes_call(
            &json!({ "kind": "execute", "title": "`ls`" })
        ));
        assert!(update_reshapes_call(
            &json!({ "kind": "execute", "rawInput": { "command": "ls" } })
        ));
        assert!(update_reshapes_call(
            &json!({ "kind": "read", "locations": [{ "path": "/w/a.rs" }] })
        ));
    }

    /// An update that says only its locations (no kind, input, diff or
    /// fresh title) never re-types the call: with no kind it would read as
    /// `other` and reset the opening `ReadFile` or `Exec`. A blank kind is
    /// no kind.
    #[test]
    fn a_locations_only_update_does_not_reshape_the_call() {
        let locations_only = json!({
            "sessionUpdate": "tool_call_update", "toolCallId": "t1",
            "locations": [{ "path": "/w/src/lib.rs", "line": 40 }],
        });
        assert!(!update_reshapes_call(&locations_only));
        assert!(map_update(&locations_only).is_empty());

        let mut completed = locations_only.clone();
        completed["status"] = json!("completed");
        assert_eq!(
            map_update(&completed),
            vec![AgentEvent::ToolResult {
                id: "t1".into(),
                is_error: false,
                output: None,
                diff: None,
                preview_paths: Vec::new(),
                image_payloads: Vec::new(),
                exit_code: None,
            }]
        );

        for blank in ["", "  "] {
            assert!(
                !update_reshapes_call(&json!({
                    "sessionUpdate": "tool_call_update", "toolCallId": "t1",
                    "kind": blank, "locations": [{ "path": "/w/src/lib.rs" }],
                })),
                "{blank:?}"
            );
        }
        // Locations `typed_call` never reads: a kind whose arm ignores
        // them, a kind it does not match as sent, or no path.
        for update in [
            json!({ "kind": "execute", "locations": [{ "path": "/w" }] }),
            json!({
                "kind": "other", "title": "Running board_read", "status": "completed",
                "locations": [{ "path": "/w/x" }],
            }),
            json!({ "kind": " read ", "locations": [{ "path": "/w/src/lib.rs" }] }),
            json!({ "kind": "read", "locations": [{ "path": "" }] }),
            json!({ "kind": "read", "locations": [{}] }),
        ] {
            assert!(!update_reshapes_call(&update), "{update}");
        }

        // A location path on a kind that reads it still re-types the call.
        let read = json!({
            "sessionUpdate": "tool_call_update", "toolCallId": "t1",
            "kind": "read", "locations": [{ "path": "/w/src/lib.rs" }],
        });
        assert!(update_reshapes_call(&read));
        assert!(matches!(
            map_update(&read).as_slice(),
            [AgentEvent::ToolCall { call: ToolCall::ReadFile { path }, .. }] if path == "/w/src/lib.rs"
        ));
        let edit = json!({
            "sessionUpdate": "tool_call_update", "toolCallId": "t1",
            "kind": "edit", "locations": [{ "path": "/w/src/lib.rs" }],
        });
        assert!(update_reshapes_call(&edit));
        assert!(matches!(
            map_update(&edit).as_slice(),
            [AgentEvent::ToolCall { call: ToolCall::EditFile { path, .. }, .. }] if path == "/w/src/lib.rs"
        ));
    }

    /// A bare `Running <tool>` title names the tool, never the call's
    /// argument: it is no path, command or query.
    #[test]
    fn a_running_tool_title_is_no_argument() {
        assert_eq!(arg_from_title("Running list_dir"), None);
        assert_eq!(arg_from_title("Calling board_read"), None);
        assert_eq!(
            arg_from_title("Running the tests"),
            Some("Running the tests".into())
        );
        assert_eq!(arg_from_title("src/lib.rs"), Some("src/lib.rs".into()));

        let read = antigravity_call(
            "Running list_dir",
            Some("read"),
            json!({ "DirectoryPath": "/w" }),
        );
        assert_eq!(
            only_call(&read),
            ToolCall::ReadFile {
                path: String::new()
            }
        );
        let run = antigravity_call(
            "Running run_command",
            Some("execute"),
            json!({ "Cwd": "/w" }),
        );
        assert_eq!(
            only_call(&run),
            ToolCall::Exec {
                command: String::new(),
                description: None
            }
        );
    }
}

#[cfg(test)]
#[test]
fn empty_assistant_delta_does_not_open_a_segment() {
    assert!(
        map_update(&serde_json::json!({
            "sessionUpdate": "agent_message_chunk",
            "content": {"type": "text", "text": ""},
        }))
        .is_empty()
    );
}

/// Upstream #1728 diff-window port (`146582960`, `56551d617`, `e3a293956`,
/// `d9c425d51`), adapted to Pill's `ToolDiff` (no start line, truncation flag
/// or totals on the wire: a capped window ends in the `… [truncated]` line).
#[cfg(test)]
mod large_diff_tests {
    use super::*;
    use serde_json::json;

    fn resolved_diff(old: Option<&str>, new: &str) -> ToolDiff {
        let mut diff = json!({ "type": "diff", "path": "/repo/src/big.rs", "newText": new });
        if let Some(old) = old {
            diff["oldText"] = json!(old);
        }
        let update = json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "edit-large",
            "kind": "edit",
            "status": "completed",
            "content": [diff],
        });
        let events = map_update(&update);
        let Some(AgentEvent::ToolResult {
            diff: Some(diff), ..
        }) = events.last()
        else {
            panic!("expected resolved diff, got {events:?}");
        };
        diff.clone()
    }

    #[test]
    fn large_file_diff_past_cap_preserves_changed_window_instead_of_truncating_to_zero() {
        let mut prefix = String::new();
        for i in 0..2500 {
            prefix.push_str(&format!("// line {i:04} padding padding padding padding\n"));
        }
        assert!(prefix.len() > DIFF_TEXT_CAP);
        let suffix = "// tail 1\n// tail 2\n// tail 3\n// tail 4\n// tail 5\n";
        let old = format!("{prefix}let before = 1;\n{suffix}");
        let new = format!("{prefix}let after = 2;\nlet extra = 3;\n{suffix}");

        let diff = resolved_diff(Some(&old), &new);
        let old_win = diff.old_text.as_deref().expect("old_text present");
        assert!(old_win.len() < DIFF_TEXT_CAP);
        assert!(diff.new_text.len() < DIFF_TEXT_CAP);
        assert_ne!(old_win, diff.new_text);
        assert!(old_win.contains("let before = 1;"));
        assert!(!old_win.contains("let after = 2;"));
        assert!(diff.new_text.contains("let after = 2;\nlet extra = 3;\n"));
        assert!(old_win.contains("// line 2497"));
        assert!(old_win.contains("// tail 3\n"));
        assert!(!old_win.contains("// line 0000"));
        assert!(!old_win.contains("// tail 5\n"));
        // The window fits whole: nothing was cut, so no marker.
        assert!(!old_win.contains("… [truncated]"));
        assert!(!diff.new_text.contains("… [truncated]"));
        let stat = zeron_doc::diff_stat(&diff);
        assert_eq!((stat.additions, stat.deletions), (2, 1));
        assert_eq!(trim_unchanged_diff_edges(&old, &new).2, Some(2498));

        // Pure insertion past DIFF_TEXT_CAP preserves the inserted lines, context, and start line.
        let base = format!("{prefix}{suffix}");
        let inserted = format!("{prefix}let brand_new = true;\n{suffix}");
        let (ins_old, ins_new, ins_start) = trim_unchanged_diff_edges(&base, &inserted);
        assert_eq!(ins_start, Some(2498));
        assert_ne!(ins_old, ins_new);
        assert!(ins_new.contains("let brand_new = true;\n"));
        assert!(!ins_old.contains("let brand_new = true;\n"));

        // Pure deletion past DIFF_TEXT_CAP preserves the deleted lines, context, and start line.
        let (del_old, del_new, del_start) = trim_unchanged_diff_edges(&inserted, &base);
        assert_eq!(del_start, Some(2498));
        assert_ne!(del_old, del_new);
        assert!(del_old.contains("let brand_new = true;\n"));
        assert!(!del_new.contains("let brand_new = true;\n"));

        // Identical large files still trim to a small identical window.
        let (same_old, same_new, _) = trim_unchanged_diff_edges(&old, &old);
        assert_eq!(same_old, same_new);
        assert!(same_old.len() < 256);

        // Small files (<= DIFF_TEXT_CAP) remain verbatim with start_line = None.
        let small_old = "a\nb\nc\nd\ne\nf\ng\n";
        let small_new = "a\nb\nc\nd\ne\nf\nh\n";
        assert_eq!(
            trim_unchanged_diff_edges(small_old, small_new),
            (small_old, small_new, None)
        );
        let small = resolved_diff(Some(small_old), small_new);
        assert_eq!(small.old_text.as_deref(), Some(small_old));
        assert_eq!(small.new_text, small_new);
    }

    #[test]
    fn oversized_unchanged_context_lines_never_crowd_out_short_edit() {
        // Three unchanged 24 KiB leading lines (72 KiB > 64 KiB cap) followed by one short edit.
        let big_line = format!("{}\n", "x".repeat(24 * 1024));
        let old = format!("{big_line}{big_line}{big_line}let before = 1;\n// tail\n");
        let new = format!("{big_line}{big_line}{big_line}let after = 2;\n// tail\n");

        let diff = resolved_diff(Some(&old), &new);
        let old_win = diff.old_text.as_deref().expect("old_text present");
        assert!(old_win.len() <= DIFF_TEXT_CAP);
        assert!(diff.new_text.len() <= DIFF_TEXT_CAP);
        assert_ne!(
            old_win, diff.new_text,
            "edit must not be truncated away by huge context"
        );
        assert!(old_win.contains("let before = 1;"));
        assert!(diff.new_text.contains("let after = 2;"));
        // 2 leading 24 KiB lines (48 KiB) + edit + tail fit inside 64 KiB, so start_line = 2.
        assert_eq!(trim_unchanged_diff_edges(&old, &new).2, Some(2));

        // Even when a SINGLE leading unchanged line exceeds DIFF_TEXT_CAP (70 KiB),
        // zero leading context is included and the edit is preserved verbatim.
        let giant_line = format!("{}\n", "y".repeat(70 * 1024));
        let old2 = format!("{giant_line}{giant_line}{giant_line}old_val();\n");
        let new2 = format!("{giant_line}{giant_line}{giant_line}new_val();\n");
        let (w_old, w_new, start2) = trim_unchanged_diff_edges(&old2, &new2);
        assert_eq!(start2, Some(4));
        assert_eq!(w_old, "old_val();\n");
        assert_eq!(w_new, "new_val();\n");
    }

    #[test]
    fn capped_multi_edit_diff_marks_truncation_and_keeps_the_first_edit() {
        let mut middle = String::new();
        for i in 0..2000 {
            middle.push_str(&format!(
                "// unchanged middle line {i:04} padding padding\n"
            ));
        }
        assert!(middle.len() > DIFF_TEXT_CAP);
        let old = format!(
            "// hdr 1\n// hdr 2\nlet first_old = 1;\n{middle}let second_old = 2;\n// tail\n"
        );
        let new = format!(
            "// hdr 1\n// hdr 2\nlet first_new = 10;\n{middle}let second_new = 20;\nlet second_extra = 21;\n// tail\n"
        );
        // The full-file totals are still counted under the cap.
        let (_, _, truncated, additions, deletions) = cap_diff_window(&old, &new);
        assert!(truncated);
        assert_eq!((additions, deletions), (Some(3), Some(2)));

        let diff = resolved_diff(Some(&old), &new);
        let old_excerpt = diff.old_text.as_deref().unwrap();
        let marker = "… [truncated]";
        assert!(old_excerpt.len() <= DIFF_TEXT_CAP + marker.len() + 1);
        assert!(diff.new_text.len() <= DIFF_TEXT_CAP + marker.len() + 1);
        assert!(old_excerpt.contains("let first_old = 1;"));
        assert!(diff.new_text.contains("let first_new = 10;"));
        assert!(old_excerpt.ends_with(&format!("\n{marker}")));
        assert!(diff.new_text.ends_with(&format!("\n{marker}")));
        // Both sides carry the same marker line: it is context, never a change,
        // so the excerpt's stat is the first edit alone.
        let stat = zeron_doc::diff_stat(&diff);
        assert_eq!((stat.additions, stat.deletions), (1, 1));
    }

    #[test]
    fn capped_diff_handles_bare_cr_line_endings_and_single_oversized_change_without_panicking() {
        // 1. Bare `\r` (CR-only) file > 64 KiB must not panic when similar splits on `\r`.
        let mut cr_middle = String::new();
        for i in 0..2500 {
            cr_middle.push_str(&format!("// cr line {i:04} padding padding padding\r"));
        }
        assert!(cr_middle.len() > DIFF_TEXT_CAP);
        let cr_old = format!("let first = 1;\r{cr_middle}let last = 2;\r");
        let cr_new = format!("let first = 10;\r{cr_middle}let last = 20;\r");
        let (cr_old_out, cr_new_out, cr_trunc, cr_adds, cr_dels) =
            cap_diff_window(&cr_old, &cr_new);
        assert!(cr_trunc);
        assert_eq!(cr_adds, Some(2));
        assert_eq!(cr_dels, Some(2));
        assert!(cr_old_out.len() <= DIFF_TEXT_CAP);
        assert!(cr_new_out.len() <= DIFF_TEXT_CAP);
        assert!(cr_old_out.contains("let first = 1;"));
        assert!(cr_new_out.contains("let first = 10;"));
        // And end to end through the event mapper.
        let cr = resolved_diff(Some(&cr_old), &cr_new);
        assert!(cr.old_text.as_deref().unwrap().contains("let first = 1;"));
        assert!(cr.new_text.contains("let first = 10;"));

        // 2. A single > 64 KiB change preceded by leading equal lines still shows the first
        // 64 KiB of the change rather than identical context-only excerpts.
        let mut big_old_block = String::new();
        let mut big_new_block = String::new();
        for i in 0..2000 {
            big_old_block.push_str(&format!(
                "old_line_{i:04}_padding_padding_padding_padding\n"
            ));
            big_new_block.push_str(&format!(
                "new_line_{i:04}_padding_padding_padding_padding\n"
            ));
        }
        assert!(big_old_block.len() > DIFF_TEXT_CAP);
        let single_old = format!("// ctx 1\n// ctx 2\n{big_old_block}");
        let single_new = format!("// ctx 1\n// ctx 2\n{big_new_block}");
        let (s_old, s_new, s_trunc, s_adds, s_dels) = cap_diff_window(&single_old, &single_new);
        assert!(s_trunc);
        assert_eq!(s_adds, Some(2000));
        assert_eq!(s_dels, Some(2000));
        assert!(s_old.len() <= DIFF_TEXT_CAP);
        assert!(s_new.len() <= DIFF_TEXT_CAP);
        assert_ne!(
            s_old, s_new,
            "oversized single change must not collapse to identical context"
        );
        assert!(s_old.contains("old_line_0000"));
        assert!(s_new.contains("new_line_0000"));

        // 3. Oversized (> 64 KiB) leading insertion before unchanged `keep` and `before -> after`
        // must keep old/new excerpts aligned (never fabricating deletions of unchanged `keep`).
        let mut big_insert = String::new();
        for i in 0..2000 {
            big_insert.push_str(&format!(
                "// inserted line {i:04} padding padding padding\n"
            ));
        }
        assert!(big_insert.len() > DIFF_TEXT_CAP);
        let ins_old = "keep\nbefore\n";
        let ins_new = format!("{big_insert}keep\nafter\n");
        let (i_old, i_new, i_trunc, i_adds, i_dels) = cap_diff_window(ins_old, &ins_new);
        assert!(i_trunc);
        assert_eq!(i_adds, Some(2001));
        assert_eq!(i_dels, Some(1));
        assert!(
            i_old.is_empty(),
            "oversized leading insertion must not include `keep` in old excerpt: {i_old:?}"
        );
        assert!(i_new.len() <= DIFF_TEXT_CAP && i_new.contains("// inserted line 0000"));
        let fabricated = |old: &str, new: &str| {
            similar::TextDiff::from_lines(old, new)
                .iter_all_changes()
                .filter(|c| c.tag() == similar::ChangeTag::Delete)
                .count()
        };
        assert_eq!(
            fabricated(&i_old, &i_new),
            0,
            "capped insertion preview must not fabricate deletions of unchanged lines"
        );
        // Pill's marker on both sides fabricates none either.
        let marked = resolved_diff(Some(ins_old), &ins_new);
        assert_eq!(
            fabricated(marked.old_text.as_deref().unwrap(), &marked.new_text),
            0
        );
        assert_eq!(zeron_doc::diff_stat(&marked).deletions, 0);
    }

    fn lines(text: &str) -> Vec<&str> {
        similar::DiffableStr::tokenize_lines(text)
    }

    /// `(additions, deletions)`, after checking the ops cover both sides in
    /// order and call only equal lines equal.
    fn checked_totals(old: &[&str], new: &[&str], ops: &[similar::DiffOp]) -> (usize, usize) {
        let (mut old_pos, mut new_pos, mut additions, mut deletions) = (0, 0, 0, 0);
        for op in ops {
            let (old_range, new_range) = (op.old_range(), op.new_range());
            // `similar` can leave a stale start on the side an op does not touch.
            assert!(old_range.is_empty() || old_range.start == old_pos);
            assert!(new_range.is_empty() || new_range.start == new_pos);
            old_pos += old_range.len();
            new_pos += new_range.len();
            if op.tag() == similar::DiffTag::Equal {
                assert_eq!(old[old_range], new[new_range]);
            } else {
                additions += new_range.len();
                deletions += old_range.len();
            }
        }
        assert_eq!((old_pos, new_pos), (old.len(), new.len()));
        (additions, deletions)
    }

    #[test]
    fn an_edit_is_diffed_exactly_however_little_time_there_is() {
        let no_time = std::time::Duration::ZERO;
        let mut inserted = String::new();
        for i in 0..2000 {
            inserted.push_str(&format!("// inserted line {i:04}\n"));
        }
        // Neither the first nor the last line matches, so trimming the edges
        // would leave all of it. `keep` is unchanged.
        let old = "keep\nbefore\n";
        let new = format!("{inserted}keep\nafter\n");
        let (old, new) = (lines(old), lines(&new));
        let ops = line_diff_ops(&old, &new, no_time);
        assert_eq!(checked_totals(&old, &new, &ops), (2001, 1));

        // Two edits far apart, with bare `\r` line endings and repeated lines.
        let middle = "{\rsame\r}\r".repeat(1000);
        let old = format!("first = 1\r{middle}last = 2\r");
        let new = format!("first = 10\r{middle}last = 20\rextra\r");
        let (old, new) = (lines(&old), lines(&new));
        let ops = line_diff_ops(&old, &new, no_time);
        assert_eq!(checked_totals(&old, &new, &ops), (3, 2));
    }

    #[test]
    fn a_huge_diff_out_of_time_still_covers_both_sides() {
        let owned: Vec<String> = (0..UNTIMED_DIFF_LINES).map(|i| format!("{i}\n")).collect();
        let old: Vec<&str> = owned.iter().map(String::as_str).collect();
        let mut new = old.clone();
        new.rotate_left(old.len() / 2);
        let ops = line_diff_ops(&old, &new, std::time::Duration::ZERO);
        let (additions, deletions) = checked_totals(&old, &new, &ops);
        assert_eq!(additions, deletions);
        // The time limit still holds past the bound: no time, no match.
        assert_eq!(additions, old.len());
    }

    #[test]
    fn line_diff_ops_are_as_short_as_similars_untimed_diff() {
        let words = ["a\n", "b\n", "c\n", "d\n", "e\n", "f\n", "g\n", "h\n"];
        let mut state = 0x9e37_79b9_7f4a_7c15u64;
        let mut below = |n: usize| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            (state % n as u64) as usize
        };
        for _ in 0..500 {
            // Overlapping vocabularies, so each side has lines of its own.
            let old: Vec<&str> = (0..below(24)).map(|_| words[below(6)]).collect();
            let new: Vec<&str> = (0..below(24)).map(|_| words[2 + below(6)]).collect();
            let ops = line_diff_ops(&old, &new, std::time::Duration::ZERO);
            let untimed = similar::capture_diff_slices(similar::Algorithm::Myers, &old, &new);
            assert_eq!(
                checked_totals(&old, &new, &ops),
                checked_totals(&old, &new, &untimed),
                "{old:?} -> {new:?}"
            );
        }
    }

    #[test]
    fn a_new_file_past_the_cap_is_cut_on_a_line_and_marked() {
        let mut body = String::new();
        for i in 0..3000 {
            body.push_str(&format!("// new file line {i:04} padding padding\n"));
        }
        assert!(body.len() > DIFF_TEXT_CAP);
        let diff = resolved_diff(None, &body);
        assert_eq!(diff.old_text, None);
        let marker = "… [truncated]";
        let kept = diff.new_text.strip_suffix(marker).expect("marked");
        assert!(kept.len() <= DIFF_TEXT_CAP);
        assert!(kept.ends_with('\n'), "cut on a line boundary");
        assert!(body.starts_with(kept));

        let small = resolved_diff(None, "fn main() {}\n");
        assert_eq!(small.new_text, "fn main() {}\n");
    }

    #[test]
    fn a_new_crlf_file_cut_at_the_cap_never_splits_a_crlf() {
        // 7 + 10k + 9 = DIFF_TEXT_CAP: the cap lands right after a `\r`, before its `\n`.
        let mut body = String::from("first\r\n");
        while body.len() < DIFF_TEXT_CAP + 1024 {
            body.push_str("12345678\r\n");
        }
        assert_eq!(body.as_bytes()[DIFF_TEXT_CAP - 1], b'\r');
        assert_eq!(body.as_bytes()[DIFF_TEXT_CAP], b'\n');
        let diff = resolved_diff(None, &body);
        let kept = diff.new_text.strip_suffix("… [truncated]").expect("marked");
        assert!(kept.ends_with("12345678\r\n"), "ends on a whole CRLF line");
        assert_eq!(kept.len(), DIFF_TEXT_CAP - 9);
        assert!(body.starts_with(kept));
    }

    #[test]
    fn slice_line_cap_keeps_crlf_pairs_whole_and_bare_cr_lines() {
        assert_eq!(slice_line_cap("ab\r\ncd\r\nef", 7), "ab\r\n");
        assert_eq!(slice_line_cap("ab\r\ncd\r\nef", 8), "ab\r\ncd\r\n");
        // No earlier line: drop the lone `\r`, keep the line's text.
        assert_eq!(slice_line_cap("abcd\r\nef", 5), "abcd");
        // Bare `\r` is still a line end; `\n` endings are unchanged.
        assert_eq!(slice_line_cap("ab\rcd\ref", 6), "ab\rcd\r");
        assert_eq!(slice_line_cap("ab\ncd\nef", 6), "ab\ncd\n");
        assert_eq!(slice_line_cap("short", 64), "short");
    }

    #[test]
    fn an_oversized_diff_types_the_call_from_the_probe_alone() {
        let big = "x\n".repeat(DIFF_TEXT_CAP);
        let edit = json!({
            "content": [{ "type": "diff", "path": "/repo/a.rs", "oldText": big, "newText": "y\n" }],
        });
        assert!(update_reshapes_call(&edit));
        assert!(
            matches!(typed_call(&edit), ToolCall::EditFile { path, .. } if path == "/repo/a.rs")
        );
        let mut kinded = edit.clone();
        kinded["kind"] = json!("edit");
        assert!(
            matches!(typed_call(&kinded), ToolCall::EditFile { path, .. } if path == "/repo/a.rs")
        );
        let write = json!({
            "kind": "edit",
            "content": [{ "type": "diff", "path": "/repo/b.rs", "newText": big }],
        });
        assert!(
            matches!(typed_call(&write), ToolCall::WriteFile { path, .. } if path == "/repo/b.rs")
        );
        // An empty path is no diff, as before.
        let no_path = json!({ "content": [{ "type": "diff", "path": "", "newText": "z" }] });
        assert!(diff_entry(&no_path).is_none());
        assert!(tool_diff(&no_path).is_none());
    }
}
