// PillBench's telemetry proxy (HiveBench and WayBench share it): a
// transparent pass-through in front of pill-router that measures what every
// model request costs, without ever changing a byte of its body.
//
// On a BYO-key run (`inject`), it sets the person's provider key on the way
// out, in the one header the provider reads, and drops the other provider's
// header: the key lives in this process alone. A record keeps no header,
// and `redact` scrubs the key from a record's error and from every JSONL
// line, the only places upstream text could carry it.
//
// The bundled gateway sends each harness's requests to an account address;
// HiveBench points that address here, and every request goes on to the
// router exactly as it came (headers, body, streaming). On the way it reads:
//
// - the answer's token usage, on all three wires (Anthropic Messages, OpenAI
//   Responses, OpenAI Chat Completions), streamed (SSE) or not, normalized
//   to one meaning: `input_tokens` is the uncached input (Anthropic's sense;
//   OpenAI's `input_tokens`/`prompt_tokens` include their cached tokens, so
//   those are taken off), `cached_input_tokens` the cache reads,
//   `cache_creation_input_tokens` the cache writes;
// - the conversation stream it belongs to (the gateway names no thread to
//   the upstream, so streams are linked by content: a request continues the
//   stream whose last history, with Hive blocks stripped, is a strict prefix
//   of its own; a Codex sub-agent, which says so in its body, only ever
//   continues its own), and whether it broke the cached prefix: its system
//   prompt, its tools, or the raw text of a message already sent changed;
// - the bytes of every Hive block it carries (`HIVE_BLOCKS`), both in the
//   whole request and in what is new to its stream (`fresh`).
//
// Every record is kept in memory (and in a JSONL file when asked), and
// `snapshot()` / `diff(before)` attribute them to a scenario.

import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import * as zlib from "node:zlib";
import { ranName } from "./tool-run.mjs";

/**
 * The Hive blocks pill-hub writes into a turn, by the literal it opens with.
 * `source` is the file under pill/crates that holds the literal; `module`,
 * when set, is the file whose presence means the feature has landed (the
 * tests check the literal against the source once it has); `provisional`
 * blocks come from a design not yet built.
 */
export const HIVE_BLOCKS = [
  // `pulse::HEAD` / `HEAD_NO_MEMORY` (opening digest).
  { key: "project_pulse_opening", head: "[Project pulse]", source: "record/src/store.rs" },
  // `pulse::DELTA_HEAD`.
  { key: "project_pulse_delta", head: "[Project pulse delta]", source: "record/src/store.rs" },
  // `RELEVANCE_HEAD` (HM-6).
  { key: "relevance_injection", head: "[Relevant project context]", source: "hub/src/prompt.rs", module: "hub/src/recall/relevance.rs" },
  // `HOME_RELEVANCE_HEAD` (Foundations F1-A): a Home thread's block, a built-in workflow guide's cue.
  { key: "home_relevance_injection", head: "[Relevant context]", source: "hub/src/recall/relevance.rs", module: "hub/src/workflow_guides/mod.rs" },
  // `NOTICE_HEAD` (HM-9b).
  { key: "stale_work_steer", head: "[System message — Stale work detected]", source: "hub/src/stale_work.rs" },
  // Duplicate-drive collapse (HM-10, in design): the steer a running duplicate is told.
  { key: "duplicate_work_steer", head: "[System message — Duplicate work detected]", source: "hub/src/stale_work.rs", provisional: true },
  // Duplicate-drive collapse (HM-10, in design): the turn-start overlap notice.
  { key: "active_duplicate_notice", head: "[Active duplicate work]", source: "hub/src/stale_work.rs", provisional: true },
];
/** HM-7: hub/src/collision.rs adds `"advisories": [...]` to a checked tool's answer. */
export const ADVISORIES_KEY = "collision_advisories";
export const BLOCK_KEYS = [...HIVE_BLOCKS.map((b) => b.key), ADVISORIES_KEY];

/** The estimate of tokens a block costs: a byte count over four, rounded up. */
export const estTokens = (bytes) => Math.ceil(bytes / 4);
const byteLen = (s) => Buffer.byteLength(String(s ?? ""), "utf8");
const sha = (s) => createHash("sha256").update(String(s)).digest("hex").slice(0, 16);

// ------------------------------------------------------------------- blocks

/**
 * Every Hive block in a text: where it starts (its literal head) and where
 * it ends (a blank line, the next block's head, or the end of the text).
 * A head quoted inside a JSON string (a tool's answer) is not a block.
 * `"advisories"` is measured as its JSON member, `"advisories": [ ... ]`.
 * @returns {{ key: string, start: number, end: number, bytes: number }[]}
 */
export function scanHiveBlocks(text) {
  const s = String(text ?? "");
  const found = [];
  const starts = [];
  for (const b of HIVE_BLOCKS) {
    let at = s.indexOf(b.head);
    while (at >= 0) {
      // `[Project pulse]` is not the start of `[Project pulse delta]`: the heads differ at the ']'.
      // A head quoted inside a JSON string (a tool's answer echoing a stored steer or pulse) is data
      // the model read, not a block the hub wrote: the hub writes these as plain text only.
      if (!inJsonString(s, at)) starts.push({ key: b.key, start: at });
      at = s.indexOf(b.head, at + b.head.length);
    }
  }
  starts.sort((a, b) => a.start - b.start);
  for (let i = 0; i < starts.length; i++) {
    const { key, start } = starts[i];
    const next = i + 1 < starts.length ? starts[i + 1].start : s.length;
    const blank = s.indexOf("\n\n", start);
    const end = Math.min(next, blank >= 0 ? blank : s.length);
    found.push({ key, start, end, bytes: byteLen(s.slice(start, end)) });
  }
  let at = s.indexOf('"advisories"');
  while (at >= 0) {
    // `\"advisories\"` (inside a JSON string) is the escaped form, read below.
    if (s[at - 1] === "\\") {
      at = s.indexOf('"advisories"', at + 1);
      continue;
    }
    const end = jsonMemberEnd(s, at + '"advisories"'.length);
    if (end > at) found.push({ key: ADVISORIES_KEY, start: at, end, bytes: byteLen(s.slice(at, end)) });
    at = s.indexOf('"advisories"', Math.max(end, at + 1));
  }
  // A tool answer serialized into a JSON string once more: `\"advisories\":[...]`.
  // Its member is read from the string's decoded text and its bytes counted as sent (escaped).
  const ESC = '\\"advisories\\"';
  at = s.indexOf(ESC);
  while (at >= 0) {
    const close = stringEnd(s, at);
    let end = -1;
    if (close > at) {
      try {
        const decoded = JSON.parse(`"${s.slice(at, close)}"`);
        const member = jsonMemberEnd(decoded, '"advisories"'.length);
        if (member > 0) end = at + JSON.stringify(decoded.slice(0, member)).length - 2;
      } catch {}
    }
    if (end > at) found.push({ key: ADVISORIES_KEY, start: at, end, bytes: byteLen(s.slice(at, end)), escaped: true });
    at = s.indexOf(ESC, Math.max(end, at + 1));
  }
  return found.sort((a, b) => a.start - b.start);
}

/**
 * Whether position `at` sits inside a JSON string literal: an odd number of
 * unescaped `"` before it on its line, and a closing `"` after it before the
 * next raw newline (a JSON string holds none), followed by what may follow a
 * JSON value (`,` `}` `]` `:` or the end). Escaped once or more, its newlines
 * are `\n` text, so a blank line never ends it.
 */
function inJsonString(s, at) {
  const lineStart = s.lastIndexOf("\n", at - 1) + 1;
  let quotes = 0;
  for (let i = lineStart; i < at; i++) {
    if (s[i] === "\\") i++;
    else if (s[i] === '"') quotes++;
  }
  if (quotes % 2 === 0) return false;
  const close = stringEnd(s, at);
  if (close < 0) return false;
  const nl = s.indexOf("\n", at);
  if (nl >= 0 && nl < close) return false;
  return /^\s*(?:[,}\]:]|$)/.test(s.slice(close + 1, close + 64));
}

/** Where the JSON string holding position `from` ends: its next unescaped `"` (or -1). */
function stringEnd(s, from) {
  for (let i = from; i < s.length; i++) {
    if (s[i] === "\\") i++;
    else if (s[i] === '"') return i;
  }
  return -1;
}

/** After a JSON key: past its `:` and its value (an array, object, string or bare word); -1 when malformed. */
function jsonMemberEnd(s, from) {
  let i = from;
  while (i < s.length && /\s/.test(s[i])) i++;
  if (s[i] !== ":") return -1;
  i++;
  while (i < s.length && /\s/.test(s[i])) i++;
  const open = s[i];
  if (open === "[" || open === "{") {
    let depth = 0;
    let inStr = false;
    for (; i < s.length; i++) {
      const c = s[i];
      if (inStr) {
        if (c === "\\") i++;
        else if (c === '"') inStr = false;
      } else if (c === '"') inStr = true;
      else if (c === "[" || c === "{") depth++;
      else if (c === "]" || c === "}") {
        depth--;
        if (depth === 0) return i + 1;
      }
    }
    return -1;
  }
  if (open === '"') {
    for (i++; i < s.length; i++) {
      if (s[i] === "\\") i++;
      else if (s[i] === '"') return i + 1;
    }
    return -1;
  }
  const m = /^[^,}\]\s]+/.exec(s.slice(i));
  return m ? i + m[0].length : -1;
}

/** A text without its Hive blocks (what a stream is linked on: blocks are per-turn and may be re-rendered). */
export function stripHiveBlocks(text) {
  const s = String(text ?? "");
  const blocks = scanHiveBlocks(s);
  if (!blocks.length) return s;
  let out = "";
  let at = 0;
  for (const b of blocks) {
    if (b.start < at) continue;
    out += s.slice(at, b.start);
    at = b.end;
  }
  return out + s.slice(at);
}

/** Bytes, estimated tokens and count of each block kind, over texts. */
export function measureBlocks(texts) {
  const out = Object.fromEntries(BLOCK_KEYS.map((k) => [k, { bytes: 0, tokens: 0, count: 0 }]));
  for (const t of texts) {
    for (const b of scanHiveBlocks(t)) {
      out[b.key].bytes += b.bytes;
      out[b.key].tokens += estTokens(b.bytes);
      out[b.key].count += 1;
    }
  }
  return out;
}
const blockBytes = (m) => Object.values(m).reduce((a, b) => a + b.bytes, 0);

// ------------------------------------------------------------------ requests

/** The wire a request path speaks, or null for anything that is not a model call. */
export function wireOf(path) {
  const p = String(path ?? "").split("?")[0].replace(/\/+$/, "");
  if (p.endsWith("/messages") && !p.endsWith("/count_tokens")) return "anthropic";
  if (p.endsWith("/responses")) return "responses";
  if (p.endsWith("/chat/completions")) return "chat";
  return null;
}

/** All the text in a content value of any wire (strings, parts, tool calls and results); thinking left out. */
function textOf(v) {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map(textOf).filter(Boolean).join("\n");
  if (typeof v !== "object") return String(v);
  switch (v.type) {
    case "thinking":
    case "redacted_thinking":
    case "reasoning":
      return "";
    case "tool_use":
    case "server_tool_use":
      return `${v.name ?? ""} ${JSON.stringify(v.input ?? {})}`;
    case "function_call":
    case "custom_tool_call":
      return `${v.name ?? ""} ${typeof v.arguments === "string" ? v.arguments : JSON.stringify(v.arguments ?? v.input ?? {})}`;
    case "tool_result":
      return toolText(v.content);
    case "function_call_output":
    case "custom_tool_call_output":
      return toolText(v.output);
    default:
      if (typeof v.text === "string") return v.text;
      if (v.content !== undefined) return textOf(v.content);
      if (v.output !== undefined) return textOf(v.output);
      return "";
  }
}

/**
 * A tool's answer as text. A harness that sends an MCP answer's content
 * array as one JSON string (Codex, for text-only results) has it read as
 * its parts' text, so what the hub wrote (`"advisories"` and all) is
 * measured as written.
 */
export function toolText(v) {
  if (typeof v === "string") {
    const t = v.trim();
    if (t.startsWith("[")) {
      try {
        const parts = JSON.parse(t);
        if (Array.isArray(parts) && parts.length && parts.every((p) => p && typeof p === "object" && typeof p.type === "string")) return textOf(parts);
      } catch {}
    }
    return v;
  }
  return textOf(v);
}

const onlyToolResults = (content) => Array.isArray(content) && content.length > 0 && content.every((c) => c?.type === "tool_result");

const idOf = (v) => (typeof v === "string" && v ? v : null);

/**
 * The id of the sub-agent that sent a request, or null for a thread's own
 * request (or one that names its sender in no shape known here).
 *
 * Codex names its thread and that thread's parent in a Responses body's
 * `client_metadata`. Not only a spawned sub-agent (at any depth) has a
 * parent: so does a thread Codex delegates a review or an approval check
 * (its guardian) to. Claude Code sends a sub-agent's id in the
 * `x-claude-code-agent-id` header, and none for the main thread.
 */
export function subagentOf(wire, body, headers = null) {
  if (wire === "anthropic") return idOf(headers?.["x-claude-code-agent-id"]);
  if (wire !== "responses") return null;
  const meta = body?.client_metadata;
  return idOf(meta?.["x-codex-parent-thread-id"]) && idOf(meta.thread_id);
}

/** Each tool of a Codex `additional_tools` item, serialized whole. */
const additionalToolDefs = (it) => (Array.isArray(it.tools) ? it.tools : []).map((t) => JSON.stringify(t));

/**
 * Whether a request's system texts are those of a hub job on Codex (Memory's
 * answer, a thread's name, a dictation's cleanup), not a thread's. Such a job
 * runs bare, yet Codex still sends it tools it has no switch for (`exec`,
 * `apply_patch`, ...), so its tools do not tell it apart. Its instructions do:
 * Pill's driver gives them as both the base and the developer instructions
 * (`bare_thread_params`, crates/harness/src/codex/mod.rs), so the second system
 * text holds the whole of the first, as whole lines. A thread's never does. Codex
 * puts sections of its own (permissions, skills) in that text too, in an order
 * that is its to change, so the match is not tied to the start.
 */
const isCodexHubJob = ([base, developer]) => !!base && developer !== undefined && `\n${developer}\n`.includes(`\n${base}\n`);

/**
 * A request's text, split as the prompt cache sees it: `statics` (system
 * prompt, instructions, tools: the fixed head) and `messages` in order,
 * each with the role that sent it (`tool` for a tool's answer). The head
 * is also given in its two parts: `systemStatics` (and `systemText`, them
 * joined) without the tools, and `toolDefs`, each tool serialized whole,
 * so a tool loaded later (Claude Code's ToolSearch) is told from a
 * changed system prompt. `subagent` is the sending sub-agent (`subagentOf`,
 * which reads Claude Code's off the request's `headers`, names in lowercase).
 * `hubJob`: a hub job's request that sends tools all the same (`isCodexHubJob`).
 * @returns {{ model: string|null, subagent: string|null, hubJob: boolean, statics: string[], systemStatics: string[], systemText: string, toolDefs: string[], messages: { role: string, text: string }[], tools: number }}
 */
export function requestTexts(wire, body, headers = null) {
  const b = body && typeof body === "object" ? body : {};
  const statics = [];
  const messages = [];
  // Every tool as sent, whole: Codex groups its MCP tools in `{type: "namespace", tools: [...]}`.
  const tools = Array.isArray(b.tools) ? b.tools.map((t) => JSON.stringify(t)) : [];
  // Only the leading system/developer items are the fixed head; one appended later is a message.
  let head = true;
  if (wire === "anthropic") {
    if (b.system != null) statics.push(textOf(b.system));
    for (const m of Array.isArray(b.messages) ? b.messages : []) {
      const role = m.role === "user" && onlyToolResults(m.content) ? "tool" : (m.role ?? "user");
      messages.push({ role, text: textOf(m.content) });
    }
  } else if (wire === "responses") {
    if (b.instructions != null) statics.push(textOf(b.instructions));
    const input = typeof b.input === "string" ? [{ type: "message", role: "user", content: b.input }] : Array.isArray(b.input) ? b.input : [];
    for (const it of input) {
      if (it?.type === "reasoning") continue;
      if (it?.type === "additional_tools") {
        // Codex sends some models' tools (gpt-6-luna's) here, with no top-level `tools`: at the head they are the
        // request's own; ones appended later are a message, like a later developer item.
        const defs = additionalToolDefs(it);
        if (head) tools.push(...defs);
        else messages.push({ role: it.role ?? "developer", text: defs.join("\n") });
        continue;
      }
      if (head && (it?.role === "system" || it?.role === "developer")) {
        statics.push(textOf(it.content));
        continue;
      }
      head = false;
      if (it?.type === "function_call_output" || it?.type === "custom_tool_call_output") messages.push({ role: "tool", text: textOf(it) });
      else if (it?.type === "function_call" || it?.type === "custom_tool_call") messages.push({ role: "assistant", text: textOf(it) });
      else messages.push({ role: it?.role ?? "user", text: textOf(it?.content ?? it) });
    }
  } else if (wire === "chat") {
    for (const m of Array.isArray(b.messages) ? b.messages : []) {
      if (head && (m.role === "system" || m.role === "developer")) {
        statics.push(textOf(m.content));
        continue;
      }
      head = false;
      if (m.role === "tool") messages.push({ role: "tool", text: toolText(m.content) });
      else {
        const calls = Array.isArray(m.tool_calls) ? m.tool_calls.map((c) => `${c.function?.name ?? ""} ${c.function?.arguments ?? ""}`) : [];
        messages.push({ role: m.role ?? "user", text: [textOf(m.content), ...calls].filter(Boolean).join("\n") });
      }
    }
  }
  const systemStatics = [...statics];
  if (tools.length) statics.push(tools.join("\n"));
  return { model: typeof b.model === "string" ? b.model : null, subagent: subagentOf(wire, b, headers), hubJob: wire === "responses" && isCodexHubJob(systemStatics), statics, systemStatics, systemText: systemStatics.join("\n"), toolDefs: tools, messages, tools: tools.length };
}

// ------------------------------------------------------------------ origins

/**
 * The harnesses' own shell and file tools, lowercase: what they answer was
 * read off the host, not told by Pill. An exact list on purpose: a tool not
 * on it (any MCP tool, Pill's above all) counts as context.
 */
export const LOCAL_HOST_TOOLS = new Set([
  "bash", "read", "grep", "glob", "ls", "edit", "write", "notebookread",
  "shell", "shell_command", "exec_command", "local_shell", "read_file", "list_dir", "grep_files", "apply_patch",
  "run_command", "view_file", "grep_search", "find_by_name",
]);

/** Whether `name` is a harness's own shell or file tool; an unknown or missing name is not. */
export const isLocalHostTool = (name) => typeof name === "string" && LOCAL_HOST_TOOLS.has(name.toLowerCase());

/**
 * A reminder the harness itself wrote into a tool's answer: Claude Code can
 * fold a message sent mid-turn (a Pill steer) into the last tool result.
 * Its tag opens a raw line, so one quoted in a JSON session log read off the
 * disk is not it; it runs to a closing tag that ends a line (one quoted
 * mid-line closes nothing), else to the end.
 */
const FOLDED_REMINDER = /(?:^|\n)<system-reminder\b[^>]*>[\s\S]*?(?:<\/system-reminder>[ \t]*(?=\r?\n|$)|$)/g;

/**
 * A request's messages as parts in order, each with where its text came
 * from: `disk` (a local host tool's answer), `assistant` (the model's own
 * words and tool calls) or `context` (all else: the member, the harness,
 * the hub, an MCP tool). A tool's answer is named by the call open under its
 * id, which it closes (some providers use an id again); one with no open
 * call, an id two different calls held open at once, or a namespaced (MCP)
 * tool, is `context`.
 * @returns {{ origin: "context"|"disk"|"assistant", text: string }[]}
 */
export function textOrigins(wire, body) {
  const b = body && typeof body === "object" ? body : {};
  const parts = [];
  const names = new Map();
  // The calls open, by id. "" names none: an id once held by two different calls stays so, for whose answer is whose is never told.
  const called = (id, name) => {
    if (id) names.set(id, names.has(id) && names.get(id) !== name ? "" : (name ?? ""));
  };
  const spoken = (role, text) => parts.push({ origin: role === "assistant" ? "assistant" : "context", text });
  const answered = (id, text, fallback) => {
    const name = names.get(id);
    if (name) names.delete(id);
    if (!isLocalHostTool(name ?? fallback)) return parts.push({ origin: "context", text });
    parts.push({ origin: "disk", text: text.replace(FOLDED_REMINDER, "\n") });
    for (const r of text.match(FOLDED_REMINDER) ?? []) parts.push({ origin: "context", text: r });
  };
  if (wire === "anthropic") {
    for (const m of Array.isArray(b.messages) ? b.messages : []) {
      // Block by block: one user message may mix tool results with the harness's own text.
      for (const c of Array.isArray(m.content) ? m.content : [m.content]) {
        const type = String(c?.type ?? "");
        // A server tool's call (`mcp_tool_use`, ...) holds its id under its type, no local tool's name: its result is
        // context, whoever's message holds it.
        if (type.endsWith("tool_use")) called(c.id, type === "tool_use" ? c.name : type);
        if (type.endsWith("tool_result")) answered(c.tool_use_id, textOf(c));
        else spoken(m.role, textOf(c));
      }
    }
  } else if (wire === "responses") {
    for (const it of typeof b.input === "string" ? [{ role: "user", content: b.input }] : Array.isArray(b.input) ? b.input : []) {
      if (it?.type === "reasoning") continue;
      // Tools are told to the model, never its own words, whatever role the item gives.
      if (it?.type === "additional_tools") spoken("developer", additionalToolDefs(it).join("\n"));
      else if (it?.type === "function_call_output" || it?.type === "custom_tool_call_output") answered(it.call_id, textOf(it));
      else if (it?.type === "function_call" || it?.type === "custom_tool_call") {
        // Codex names an MCP tool's server apart from the tool: `{namespace: "mcp__x", name: "read_file"}` is no local tool.
        called(it.call_id, it.namespace ? `${it.namespace}__${it.name}` : it.name);
        spoken("assistant", textOf(it));
      } else {
        // Any other call (`tool_search_call`, ...) holds its id under its type, no local tool's name.
        if (String(it?.type ?? "").endsWith("_call")) called(it.call_id, it.type === "local_shell_call" ? "local_shell" : it.type);
        spoken(it?.role, textOf(it?.content ?? it));
      }
    }
  } else if (wire === "chat") {
    for (const m of Array.isArray(b.messages) ? b.messages : []) {
      if (m.role === "tool") {
        answered(m.tool_call_id, toolText(m.content), m.name);
        continue;
      }
      spoken(m.role, textOf(m.content));
      for (const c of Array.isArray(m.tool_calls) ? m.tool_calls : []) {
        called(c.id, c.function?.name);
        spoken(m.role, `${c.function?.name ?? ""} ${c.function?.arguments ?? ""}`);
      }
    }
  }
  return parts;
}

/**
 * Which watched needles a request holds as context and which as a local
 * tool's answer (one may be both). The model's own words count as context
 * unless its stream read the needle off the disk before them: then they
 * only repeat it. `fromDisk` is the stream's needles so read, added to here.
 */
function needleOrigins(needles, statics, parts, fromDisk) {
  const context = [];
  const disk = [];
  for (const n of needles) {
    let inContext = statics.some((t) => t.includes(n));
    let onDisk = false;
    for (const p of parts) {
      if (!p.text.includes(n)) continue;
      if (p.origin === "disk") {
        onDisk = true;
        fromDisk.add(n);
      } else if (p.origin === "context" || !fromDisk.has(n)) inContext = true;
    }
    if (inContext) context.push(n);
    if (onDisk) disk.push(n);
  }
  return { context, disk };
}

/**
 * Which watched needles the Hive blocks of some texts hold, by block key:
 * told by the hub's own reaction, where a needle elsewhere in the request
 * (a rule in its turn setup, a tool's answer) is not.
 */
export function blockNeedles(texts, needles) {
  const out = {};
  if (!needles.length) return out;
  for (const t of texts) {
    const s = String(t ?? "");
    for (const b of scanHiveBlocks(s)) {
      const block = s.slice(b.start, b.end);
      for (const n of needles) if (block.includes(n) && !out[b.key]?.includes(n)) (out[b.key] ??= []).push(n);
    }
  }
  return out;
}

// --------------------------------------------------------------------- usage

const num = (v) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Number(v) : null);

/**
 * One answer's usage in one meaning across wires: `input_tokens` uncached,
 * `cached_input_tokens` read from cache, `cache_creation_input_tokens`
 * written to it; `raw_input_tokens` as the wire reported it.
 */
export function normalizeUsage(wire, u) {
  if (!u || typeof u !== "object") return null;
  if (wire === "anthropic") {
    const input = num(u.input_tokens) ?? 0;
    const cached = num(u.cache_read_input_tokens) ?? 0;
    const creation = num(u.cache_creation_input_tokens) ?? 0;
    const output = num(u.output_tokens) ?? 0;
    return { input_tokens: input, raw_input_tokens: input, cached_input_tokens: cached, cache_creation_input_tokens: creation, output_tokens: output, total_tokens: input + cached + creation + output };
  }
  if (wire === "gemini") {
    // Gemini's `usageMetadata` (Antigravity's grants): the prompt count includes the cached tokens; thoughts are output.
    const raw = num(u.promptTokenCount) ?? 0;
    const cached = num(u.cachedContentTokenCount) ?? 0;
    const output = (num(u.candidatesTokenCount) ?? 0) + (num(u.thoughtsTokenCount) ?? 0);
    const input = Math.max(0, raw - cached);
    return { input_tokens: input, raw_input_tokens: raw, cached_input_tokens: cached, cache_creation_input_tokens: 0, output_tokens: output, total_tokens: input + cached + output };
  }
  // OpenAI (Responses or Chat): the input count includes the cached tokens.
  const raw = num(u.input_tokens) ?? num(u.prompt_tokens) ?? 0;
  const cached = num(u.input_tokens_details?.cached_tokens) ?? num(u.prompt_tokens_details?.cached_tokens) ?? num(u.cached_tokens) ?? 0;
  const output = num(u.output_tokens) ?? num(u.completion_tokens) ?? 0;
  const creation = num(u.cache_creation_input_tokens) ?? 0;
  const input = Math.max(0, raw - cached);
  return { input_tokens: input, raw_input_tokens: raw, cached_input_tokens: cached, cache_creation_input_tokens: creation, output_tokens: output, total_tokens: input + cached + creation + output };
}

/**
 * The weights of PillBench's Cost Units: what a token of each kind costs
 * relative to one uncached input token (close to every launch provider's
 * price ratios), so runs on different models compare on one number.
 */
export const COST_WEIGHTS = Object.freeze({ input: 1, cache_write: 1.25, cache_read: 0.1, output: 5 });

/**
 * The Cost Units of a normalized usage (or `aggregate`'s sums):
 * `uncached_input * 1 + cache_write * 1.25 + cache_read * 0.1 + output * 5`.
 * Null when there is no usage to cost (an unmetered or static trial): never
 * 0, which would read as free. The raw components are reported beside it.
 */
export function costUnits(u, weights = COST_WEIGHTS) {
  if (!u || typeof u !== "object") return null;
  const v = (k) => (Number.isFinite(u[k]) ? u[k] : 0);
  const cu = v("input_tokens") * weights.input + v("cache_creation_input_tokens") * weights.cache_write + v("cached_input_tokens") * weights.cache_read + v("output_tokens") * weights.output;
  return Math.round(cu * 100) / 100;
}

const normQuery = (q) => String(q ?? "").toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Tool discovery and waste counters from a turn's tool calls, in order:
 * `trace` is a list of `{ tool, args, ok, error?, found?, tokens? }`
 * (`found`: the tool names a `tool_find` answered; `tokens`: what the call
 * cost, when known). A call through `tool_run` counts as a call of the tool
 * it names (`ranName`).
 *
 * - `tool_find_hops`: `tool_find` calls;
 * - `unused_finds`: finds none of whose found tools was ever called after;
 * - `duplicate_queries`: finds whose query (case and spaces aside) was asked before;
 * - `invalid_first_try`: tools whose first call failed (bad arguments, unknown tool);
 * - `first_try_valid_rate`: the share of tools called whose first call was valid;
 * - `invalid_call_tokens`: the tokens of every failed call (0 when none is known).
 */
export function summarizeToolTelemetry(trace = []) {
  const calls = (Array.isArray(trace) ? trace : []).filter((c) => c && typeof c.tool === "string");
  const target = (c) => (c.tool === "tool_run" ? (ranName(c.args) ?? "tool_run") : c.tool);
  const seenQueries = new Set();
  const firstCall = new Map();
  let hops = 0;
  let duplicates = 0;
  let unused = 0;
  calls.forEach((c, i) => {
    if (c.tool === "tool_find") {
      hops += 1;
      const q = normQuery(c.args?.query ?? c.args?.q ?? "");
      if (seenQueries.has(q)) duplicates += 1;
      seenQueries.add(q);
      const found = new Set((c.found ?? []).map(String));
      const later = calls.slice(i + 1).some((d) => d.tool !== "tool_find" && found.has(target(d)));
      if (!later) unused += 1;
      return;
    }
    const t = target(c);
    if (!firstCall.has(t)) firstCall.set(t, c.ok !== false);
  });
  const tools = firstCall.size;
  const invalid = [...firstCall.values()].filter((ok) => !ok).length;
  const invalidTokens = calls.filter((c) => c.tool !== "tool_find" && c.ok === false).reduce((a, c) => a + (Number.isFinite(c.tokens) ? c.tokens : 0), 0);
  return {
    tool_calls: calls.filter((c) => c.tool !== "tool_find").length,
    distinct_tools: tools,
    tool_find_hops: hops,
    unused_finds: unused,
    duplicate_queries: duplicates,
    invalid_first_try: invalid,
    first_try_valid_rate: tools ? (tools - invalid) / tools : null,
    invalid_call_tokens: invalidTokens,
  };
}

/** Every secret in `text` replaced by `[redacted]` (whole values only; empty secrets ignored). */
export function redactSecrets(text, secrets = []) {
  let out = String(text ?? "");
  for (const s of secrets) if (s && String(s).length >= 4) out = out.split(String(s)).join("[redacted]");
  return out;
}

/** The share of an answer's input read from cache, 0..1 (null with no input). */
export function cacheHitRate(u) {
  if (!u) return null;
  const all = (u.input_tokens ?? 0) + (u.cached_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
  return all > 0 ? (u.cached_input_tokens ?? 0) / all : null;
}

/** The usage (and model) of a non-streamed answer. */
export function usageFromJson(wire, json) {
  if (!json || typeof json !== "object") return { usage: null, model: null };
  const usage = json.usage ?? json.response?.usage ?? null;
  return { usage: normalizeUsage(wire, usage), model: json.model ?? json.response?.model ?? null };
}

/** The JSON data of each event in an SSE text. */
export function sseEvents(text) {
  const out = [];
  for (const chunk of String(text).split(/\r?\n\r?\n/)) {
    const data = chunk
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).replace(/^ /, ""))
      .join("\n");
    if (!data || data === "[DONE]") continue;
    try {
      out.push(JSON.parse(data));
    } catch {}
  }
  return out;
}

/** The usage (and model) of a streamed answer: Anthropic's message_start + message_delta, Responses' completed, Chat's usage chunk. */
export function usageFromSse(wire, text) {
  const events = sseEvents(text);
  let model = null;
  if (wire === "anthropic") {
    const merged = {};
    for (const e of events) {
      const u = e.type === "message_start" ? e.message?.usage : e.type === "message_delta" ? e.usage : null;
      if (e.type === "message_start" && e.message?.model) model = e.message.model;
      if (!u) continue;
      // message_delta's counts are cumulative: the later one stands, where it says.
      for (const [k, v] of Object.entries(u)) if (num(v) !== null) merged[k] = num(v);
    }
    return { usage: Object.keys(merged).length ? normalizeUsage(wire, merged) : null, model, events: events.length };
  }
  let usage = null;
  for (const e of events) {
    const r = e.response ?? null;
    if (r?.model) model = r.model;
    if (e.model) model = e.model;
    if (r?.usage) usage = r.usage;
    else if (e.usage) usage = e.usage;
  }
  return { usage: normalizeUsage(wire, usage), model, events: events.length };
}

// ------------------------------------------------------------------ streams

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether `text` holds `tag` as a whole token: `HB-S09-U1` is not found in
 * `HB-S09-U10`, nor `HB-S09-U` in `HB-S09-U1`.
 */
export function hasTag(text, tag) {
  if (!tag) return false;
  return new RegExp(`(^|[^A-Za-z0-9_-])${escapeRe(tag)}(?![A-Za-z0-9_-])`).test(String(text ?? ""));
}

/**
 * The conversation streams the proxy has seen, linked by content (a named
 * sub-agent's requests only to each other), and each request's place in
 * one: its stream, whether it is new, which of its messages are fresh to
 * the stream, and whether the cached prefix broke.
 */
export function createStreamTracker() {
  const streams = new Map();
  let n = 0;
  // The tokens a request's answer says its prompt held in cache (read or written), else its whole input.
  const prefixTokensOf = (usage) => {
    const cached = (usage?.cached_input_tokens ?? 0) + (usage?.cache_creation_input_tokens ?? 0);
    return cached > 0 ? cached : (usage?.raw_input_tokens ?? 0);
  };
  return {
    streams,
    /**
     * @param {{ model: string|null, subagent?: string|null, hubJob?: boolean, statics: string[], systemStatics?: string[], toolDefs?: string[], messages: {role:string,text:string}[], tools?: number }} req
     * @param {{ wire?: string|null, usage?: object|null, usageSeen?: boolean }} [meta] the answer's wire and usage, read before placing
     */
    place(req, meta = {}) {
      // A request from before the head was split (no `systemStatics`) hashes its whole head as the system.
      const split = Array.isArray(req.systemStatics);
      const systemHash = sha((split ? req.systemStatics : req.statics).join("\u0000"));
      const staticHash = sha(req.statics.join("\u0000"));
      const toolSet = new Set(split && Array.isArray(req.toolDefs) ? req.toolDefs : []);
      const usage = meta.usage ?? null;
      const usageSeen = !!meta.usageSeen;
      const core = req.messages.map((m) => sha(`${m.role}\u0000${stripHiveBlocks(m.text)}`));
      const raw = req.messages.map((m) => sha(`${m.role}\u0000${m.text}`));
      // A sub-agent forked with its parent's history opens with the parent's own words, yet is a conversation of
      // its own, never the parent's next turn. Its id tells it apart (`subagentOf`), not its head: Claude Code marks
      // its system prompt `cc_is_subagent`, but a Codex V2 sub-agent is offered `spawn_agent` as its parent is.
      const subagent = req.subagent ?? null;
      let best = null;
      for (const s of streams.values()) {
        if (s.subagent !== subagent || s.model !== req.model || s.core.length >= core.length) continue;
        if (!s.core.every((h, i) => h === core[i])) continue;
        // The longest prefix wins; between equals, the one waiting longest (two threads asked the same opening).
        if (!best || s.core.length > best.core.length || (s.core.length === best.core.length && s.lastAt < best.lastAt)) best = s;
      }
      const now = ++n;
      if (!best) {
        const userTurns = req.messages.filter((m) => m.role === "user").length > 0 ? 1 : 0;
        // The whole of the first request's user words, Hive blocks stripped: Pill's
        // opening (role, rules, registry, wiki index) runs to ~10 KB before the member's words.
        const opening = req.messages
          .filter((m) => m.role === "user")
          .map((m) => stripHiveBlocks(m.text))
          .join("\n");
        // `diskNeedles`: the watched needles a local host tool answered in this stream (`needleOrigins`).
        // A thread's own turns carry its harness's tools: a stream with none is a hub job's one-off call, and so is one
        // on Codex marked `hubJob`, which carries some all the same.
        const s = { id: `s${streams.size + 1}`, model: req.model, subagent, staticHash, systemHash, toolSet, prevPrefixTokens: usageSeen ? prefixTokensOf(usage) : 0, core, raw, requests: 1, userTurns, busts: 0, opening, harness: (req.tools ?? 0) > 0 && !req.hubJob, lastAt: now, diskNeedles: new Set() };
        streams.set(s.id, s);
        return { stream: s.id, fresh_from: 0, request: 1, turn: userTurns, new_stream: true, prefix_bust: false, bust_reason: null };
      }
      let bust = null;
      // A tool load whose answer carried no usage is judged by the next answer that does, against the baseline before it.
      let deferred = false;
      if (best.systemHash !== systemHash) bust = "static";
      else if (best.staticHash !== staticHash) {
        // Only the tools changed. Claude Code's ToolSearch appends the tools it
        // loads while the system and the warm cache stand: a pure addition the
        // cache kept is no bust. A tool removed or changed, a tool change on
        // another wire, or a cache that dropped below 90% of the last prefix
        // is. With no usage seen (an error answer) and a baseline known, the
        // stream's baseline (its tools, its prefix tokens) stays as it was and
        // the check waits for the next answer that carries usage.
        const prev = best.toolSet ?? new Set();
        const additive = [...prev].every((t) => toolSet.has(t));
        if (!(meta.wire === "anthropic" && additive)) bust = "static";
        else if (!usageSeen && best.prevPrefixTokens) deferred = true;
        else if (usageSeen && best.prevPrefixTokens && (usage?.cached_input_tokens ?? 0) < best.prevPrefixTokens * 0.9) bust = "static";
      }
      if (!bust) {
        const at = best.raw.findIndex((h, i) => h !== raw[i]);
        if (at >= 0) bust = `history@${at}`;
      }
      const fresh = req.messages.slice(best.core.length);
      if (fresh.some((m) => m.role === "user")) best.userTurns += 1;
      best.requests += 1;
      if (bust) best.busts += 1;
      const from = best.core.length;
      Object.assign(best, { core, raw, lastAt: now });
      if (deferred) best.pendingToolCheck = true;
      else Object.assign(best, { staticHash, systemHash, toolSet, pendingToolCheck: false });
      if (usageSeen) best.prevPrefixTokens = prefixTokensOf(usage);
      return { stream: best.id, fresh_from: from, request: best.requests, turn: best.userTurns, new_stream: false, prefix_bust: !!bust, bust_reason: bust };
    },
    reset() {
      streams.clear();
    },
  };
}

/**
 * Everything the proxy records about one request, from its body and its
 * answer: pure, so a test can feed it a request and an answer directly.
 */
export function describeExchange({ tracker, path, reqBody, reqHeaders = null, status, contentType, resText, latencyMs, needles = [] }) {
  const wire = wireOf(path);
  const req = requestTexts(wire, reqBody, reqHeaders);
  // The answer's usage is read first: whether a tool added mid-stream broke the cache is told by it.
  const isSse = /event-stream/i.test(contentType ?? "") || /^\s*(event|data):/.test(resText ?? "");
  let parsed = { usage: null, model: null };
  if (isSse) parsed = usageFromSse(wire, resText ?? "");
  else {
    try {
      parsed = usageFromJson(wire, JSON.parse(resText ?? ""));
    } catch {}
  }
  const place = tracker.place(req, { wire, usage: parsed.usage, usageSeen: !!parsed.usage });
  const allTexts = [...req.statics, ...req.messages.map((m) => m.text)];
  const freshTexts = [...(place.new_stream || place.bust_reason === "static" ? req.statics : []), ...req.messages.slice(place.fresh_from).map((m) => m.text)];
  const hiveTotal = measureBlocks(allTexts);
  const hiveFresh = measureBlocks(freshTexts);
  const usage = parsed.usage ?? { input_tokens: 0, raw_input_tokens: 0, cached_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 0, total_tokens: 0 };
  const promptBytes = allTexts.reduce((a, t) => a + byteLen(t), 0);
  const hiveTotalBytes = blockBytes(hiveTotal);
  const held = needles.filter((n) => n && allTexts.some((t) => t.includes(n)));
  const origins = needleOrigins(held, req.statics, held.length ? textOrigins(wire, reqBody) : [], tracker.streams.get(place.stream).diskNeedles);
  return {
    wire,
    path,
    stream: place.stream,
    stream_request: place.request,
    turn: place.turn,
    new_stream: place.new_stream,
    subagent: req.subagent !== null,
    prefix_bust: place.prefix_bust,
    bust_reason: place.bust_reason,
    model: parsed.model ?? req.model,
    status_code: status,
    latency_ms: latencyMs,
    streamed: isSse,
    usage_seen: !!parsed.usage,
    ...usage,
    cache_hit_rate: cacheHitRate(usage),
    prompt_bytes: promptBytes,
    fresh_bytes: freshTexts.reduce((a, t) => a + byteLen(t), 0),
    hive_total_bytes: hiveTotalBytes,
    hive_fresh_bytes: blockBytes(hiveFresh),
    hive_overhead_pct: promptBytes > 0 ? (100 * hiveTotalBytes) / promptBytes : 0,
    hive: hiveFresh,
    hive_total: hiveTotal,
    needles: held,
    // The same needles by where they came from: told in context (or by a tool that is not the host's own), or read off the local disk.
    context_needles: origins.context,
    disk_needles: origins.disk,
    // Those a Hive block new to its stream holds, by the block's key.
    hive_needles: blockNeedles(held.length ? freshTexts : [], held),
  };
}

/** The sums of a list of records: tokens, cache hit rate, busts and Hive bytes. */
export function aggregate(records) {
  const out = {
    requests: 0,
    model_requests: 0,
    errors: 0,
    usage_missing: 0,
    client_aborted: 0,
    // Answered in full, then closed by the harness before the socket ended: never counted as cut.
    closed_after_answer: 0,
    input_tokens: 0,
    cached_input_tokens: 0,
    cache_creation_input_tokens: 0,
    output_tokens: 0,
    total_tokens: 0,
    prefix_busts: 0,
    // A conversation stream's first request is cold (nothing cached yet): its uncached input (cache writes included, as
    // `cacheHitRate` counts them) split from the rest's, so a hill-climb tells a cold opening from a cache lost mid-session.
    new_streams: 0,
    cold_input_tokens: 0,
    prompt_bytes: 0,
    hive_total_bytes: 0,
    hive_fresh_bytes: 0,
    latency_ms: 0,
    blocks: Object.fromEntries(BLOCK_KEYS.map((k) => [k, { bytes: 0, tokens: 0, count: 0 }])),
  };
  for (const r of records) {
    out.requests += 1;
    if (!r.wire) continue;
    out.model_requests += 1;
    const ok = r.status_code >= 200 && r.status_code < 300;
    if (!ok) out.errors += 1;
    // A model call that answered but whose usage was never seen is counted, not silently zero.
    if (ok && !r.usage_seen && !r.client_aborted) out.usage_missing += 1;
    if (r.client_aborted) out.client_aborted += 1;
    if (r.closed_after_answer) out.closed_after_answer += 1;
    for (const k of ["input_tokens", "cached_input_tokens", "cache_creation_input_tokens", "output_tokens", "total_tokens", "prompt_bytes", "hive_total_bytes", "hive_fresh_bytes", "latency_ms"]) out[k] += r[k] ?? 0;
    if (r.prefix_bust) out.prefix_busts += 1;
    if (r.new_stream) {
      out.new_streams += 1;
      out.cold_input_tokens += (r.input_tokens ?? 0) + (r.cache_creation_input_tokens ?? 0);
    }
    for (const k of BLOCK_KEYS) {
      const b = r.hive?.[k];
      if (!b) continue;
      out.blocks[k].bytes += b.bytes;
      out.blocks[k].tokens += b.tokens;
      out.blocks[k].count += b.count;
    }
  }
  out.cache_hit_rate = cacheHitRate(out);
  out.cost_units = costUnits(out);
  out.hive_overhead_pct = out.prompt_bytes > 0 ? (100 * out.hive_total_bytes) / out.prompt_bytes : 0;
  return out;
}

// --------------------------------------------------------------------- proxy

/** Each coding's decoder, and how it reads a stream flushed but not ended (no trailer yet). */
const DECODERS = {
  gzip: [zlib.gunzipSync, { finishFlush: zlib.constants.Z_SYNC_FLUSH }],
  "x-gzip": [zlib.gunzipSync, { finishFlush: zlib.constants.Z_SYNC_FLUSH }],
  deflate: [zlib.inflateSync, { finishFlush: zlib.constants.Z_SYNC_FLUSH }],
  br: [zlib.brotliDecompressSync, { finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH }],
};

/**
 * A body's plain bytes, or null when its coding is unknown or unreadable. A
 * compressed stream cut before its end (a client closing after the last
 * event while upstream holds the stream open) is read as far as it was flushed.
 */
export function decode(buf, encoding) {
  const e = String(encoding ?? "").toLowerCase().trim();
  if (!e || e === "identity") return buf;
  if (e === "zstd" && typeof zlib.zstdDecompressSync === "function") {
    try {
      return zlib.zstdDecompressSync(buf);
    } catch {
      return null;
    }
  }
  // Own keys only: `constructor` or `__proto__` is no coding.
  if (!Object.hasOwn(DECODERS, e)) return null;
  const coder = DECODERS[e];
  const [fn, partial] = coder;
  try {
    return fn(buf);
  } catch {}
  try {
    return fn(buf, partial);
  } catch {
    return null;
  }
}

/** Whether a request's `x-api-key` or `authorization` header carries `placeholder` (as the key, or the bearer token). */
export function carriesPlaceholder(headers = {}, placeholder) {
  if (!placeholder) return false;
  const key = String(headers["x-api-key"] ?? "").trim();
  const auth = String(headers.authorization ?? "").trim().replace(/^bearer\s+/i, "");
  return key === placeholder || auth === placeholder;
}

/** An SSE answer's last event, on any wire: Responses' `response.completed` (or failed, incomplete), Messages' `message_stop`, Chat's `[DONE]`. */
export const TERMINAL_SSE = /(?:^|\n)(?:event:\s*(?:response\.(?:completed|failed|incomplete)|message_stop)\b|data:\s*\[DONE\])|"type"\s*:\s*"(?:response\.(?:completed|failed|incomplete)|message_stop)"/;
/** How much of a stream's newest bytes are carried into the next chunk, so a last event split across two is found. */
const TERMINAL_TAIL = 4096;
const TERMINAL_TYPES = new Set(["response.completed", "response.failed", "response.incomplete", "message_stop"]);
const TERMINAL_EVENT_LINE = /(?:^|\n)event:\s*(?:response\.(?:completed|failed|incomplete)|message_stop)\b/;
const TERMINAL_DONE_LINE = /(?:^|\n)data:\s*\[DONE\](?:\r?\n|$)/;

/** Whether a (plain) SSE text holds its answer's last event: a parsed event of a terminal type, a terminal `event:` line, or `data: [DONE]`. */
export function hasTerminalSse(text) {
  const s = String(text ?? "");
  if (TERMINAL_EVENT_LINE.test(s) || TERMINAL_DONE_LINE.test(s)) return true;
  return sseEvents(s).some((e) => TERMINAL_TYPES.has(e?.type));
}

const HOP = new Set(["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade", "te", "trailer"]);

/**
 * Starts the proxy on 127.0.0.1 (a free port), forwarding to `upstream`.
 *
 * A client that goes away before its answer ends (a harness interrupting a
 * turn) takes the upstream request with it, so the router stops generating;
 * the record says `client_aborted`. An upstream silent for `idleMs` is cut
 * (`error: upstream idle`), so a stalled request never holds a run.
 *
 * `inject` sets headers on the way out (a value of null drops the header):
 * a BYO-key run's provider key. With `placeholder`, it is set only on a
 * request carrying that placeholder credential (the one the hub holds),
 * in `x-api-key` or `authorization`; any other request is answered 401
 * here and never forwarded, so nothing else on 127.0.0.1 can spend the
 * key. `redact` lists values never written to a record's error or a JSONL
 * line (the key itself).
 * @param {{ upstream: string, jsonl?: string|null, port?: number, host?: string, idleMs?: number, inject?: Record<string,string|null>|null, placeholder?: string|null, redact?: string[] }} opts
 */
export async function createTelemetryProxy({ upstream, jsonl = null, port = 0, host = "127.0.0.1", idleMs = 300_000, inject = null, placeholder = null, redact = [] } = {}) {
  if (!upstream) throw new Error("telemetry proxy: no upstream");
  const up = new URL(upstream);
  const basePath = up.pathname.replace(/\/+$/, "");
  const send = up.protocol === "https:" ? httpsRequest : httpRequest;
  const tracker = createStreamTracker();
  let records = [];
  let seq = 0;
  const inflight = new Set();
  const needles = new Set();
  /** The upstream requests open now, to cut when closing. */
  const open = new Set();

  const server = createServer((req, res) => {
    const started = Date.now();
    const reqChunks = [];
    req.on("data", (c) => reqChunks.push(c));
    req.on("end", () => {
      const reqBuf = Buffer.concat(reqChunks);
      const headers = {};
      for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k) && k !== "host") headers[k] = v;
      headers.host = up.host;
      if (inject && placeholder && !carriesPlaceholder(req.headers, placeholder)) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { type: "telemetry_proxy_refused", message: "this proxy adds its provider key only to requests carrying the bench hub's placeholder credential" } }));
        records.push({ path: req.url, method: req.method, wire: wireOf(req.url), status_code: 401, latency_ms: Date.now() - started, refused: "no placeholder credential", seq: ++seq, at: new Date().toISOString() });
        return;
      }
      for (const [k, v] of Object.entries(inject ?? {})) {
        const name = k.toLowerCase();
        if (v == null) delete headers[name];
        else headers[name] = v;
      }
      const done = new Promise((resolve) => {
        let settled = false;
        let aborted = false;
        const finish = (answer) => {
          if (settled) return;
          settled = true;
          open.delete(out);
          resolve({ ...answer, client_aborted: aborted });
        };
        const resChunks = [];
        let upHeaders = {};
        let upStatus = null;
        // Whether a streamed answer already said its last event: a harness that closes then (Codex, after
        // `response.completed`) took the whole answer, so its close is no cut.
        let sse = false;
        let eventStream = false;
        let tail = "";
        let answered = false;
        const out = send(
          { protocol: up.protocol, hostname: up.hostname, port: up.port || (up.protocol === "https:" ? 443 : 80), method: req.method, path: `${basePath}${req.url}`, headers },
          (upRes) => {
            upHeaders = upRes.headers;
            upStatus = upRes.statusCode;
            const resHeaders = {};
            for (const [k, v] of Object.entries(upRes.headers)) if (!HOP.has(k)) resHeaders[k] = v;
            res.writeHead(upRes.statusCode ?? 502, upRes.statusMessage, resHeaders);
            eventStream = /event-stream/i.test(String(upRes.headers["content-type"] ?? ""));
            sse = eventStream && !upRes.headers["content-encoding"];
            upRes.on("data", (c) => {
              resChunks.push(c);
              if (sse && !answered) {
                // The whole chunk is searched (a last event may open a chunk far larger than the tail);
                // only the tail is carried, for an event split across two chunks.
                const window = tail + c.toString("latin1");
                answered = TERMINAL_SSE.test(window);
                tail = window.slice(-TERMINAL_TAIL);
              }
              res.write(c);
            });
            upRes.on("end", () => {
              res.end();
              finish({ status: upRes.statusCode, headers: upRes.headers, body: Buffer.concat(resChunks) });
            });
            upRes.on("error", (err) => {
              res.destroy(err);
              finish({ status: upRes.statusCode, headers: upRes.headers, body: Buffer.concat(resChunks), error: err.message });
            });
            upRes.on("aborted", () => finish({ status: upRes.statusCode, headers: upRes.headers, body: Buffer.concat(resChunks), error: aborted ? "client aborted" : "upstream aborted" }));
          },
        );
        open.add(out);
        out.setTimeout(idleMs, () => out.destroy(new Error(`upstream idle for ${idleMs} ms`)));
        out.on("error", (err) => {
          if (!aborted) {
            // Before any answer: a 502 the harness can read. Mid-answer (an SSE stream
            // already started): cut the connection, never append JSON to the stream.
            if (res.headersSent) res.destroy(err);
            else {
              res.writeHead(502, { "content-type": "application/json" });
              res.end(JSON.stringify({ error: { type: "telemetry_proxy_upstream", message: err.message } }));
            }
          }
          finish({ status: upStatus ?? (aborted ? 499 : 502), headers: upHeaders, body: Buffer.concat(resChunks), error: aborted ? "client aborted" : err.message });
        });
        // The client went away before the answer ended: cut the upstream request too.
        res.on("close", () => {
          if (settled || res.writableFinished) return;
          if (!answered && eventStream && !sse && upStatus >= 200 && upStatus < 300) {
            // A compressed stream (a plain one was searched chunk by chunk) is read whole, as far as upstream flushed it.
            const plain = decode(Buffer.concat(resChunks), upHeaders["content-encoding"]);
            answered = Boolean(plain && hasTerminalSse(plain.toString("utf8")));
          }
          if (answered) {
            // Closed after the answer's last event: done, not cut. What upstream still holds back is dropped.
            out.destroy();
            finish({ status: upStatus, headers: upHeaders, body: Buffer.concat(resChunks), closed_after_answer: true });
            return;
          }
          aborted = true;
          out.destroy(new Error("client aborted"));
          finish({ status: upStatus ?? 499, headers: upHeaders, body: Buffer.concat(resChunks), error: "client aborted" });
        });
        out.end(reqBuf);
      });
      inflight.add(done);
      done.then((answer) => {
        inflight.delete(done);
        record(req, reqBuf, answer, Date.now() - started);
      });
    });
  });

  function record(req, reqBuf, answer, latencyMs) {
    const wire = wireOf(req.url);
    let rec;
    if (!wire) {
      rec = { path: req.url, method: req.method, wire: null, status_code: answer.status, latency_ms: latencyMs };
    } else {
      let body = null;
      const plain = decode(reqBuf, req.headers["content-encoding"]);
      try {
        body = plain ? JSON.parse(plain.toString("utf8")) : null;
      } catch {}
      const resPlain = decode(answer.body, answer.headers?.["content-encoding"]);
      rec = describeExchange({ tracker, path: req.url, reqBody: body, reqHeaders: req.headers, status: answer.status, contentType: answer.headers?.["content-type"], resText: resPlain ? resPlain.toString("utf8") : "", latencyMs, needles: [...needles] });
      rec.method = req.method;
      if (!body) rec.unreadable_request = true;
    }
    if (answer.error) rec.error = redact.length ? redactSecrets(answer.error, redact) : answer.error;
    if (answer.client_aborted) rec.client_aborted = true;
    if (answer.closed_after_answer) rec.closed_after_answer = true;
    rec.seq = ++seq;
    rec.at = new Date().toISOString();
    records.push(rec);
    if (jsonl) {
      try {
        const line = JSON.stringify(rec);
        appendFileSync(jsonl, `${redact.length ? redactSecrets(line, redact) : line}\n`);
      } catch {}
    }
  }

  await new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(port, host, ok);
  });
  const addr = server.address();
  const url = `http://${host}:${addr.port}`;

  return {
    url,
    port: addr.port,
    upstream,
    tracker,
    get records() {
      return records;
    },
    /** Waits for every request in flight to be recorded, at most `ms`; answers whether all were. */
    async settle(ms = 30_000) {
      const end = Date.now() + ms;
      while (inflight.size && Date.now() < end) {
        let timer;
        await Promise.race([Promise.all([...inflight]), new Promise((r) => (timer = setTimeout(r, Math.max(1, end - Date.now()))))]);
        clearTimeout(timer);
      }
      return inflight.size === 0;
    },
    /** Where the record stands now: pass it to `diff` for what came after. */
    snapshot() {
      return { seq, at: Date.now(), totals: aggregate(records) };
    },
    /** The records (and their sums) after a snapshot. */
    diff(before) {
      const from = before?.seq ?? 0;
      const list = records.filter((r) => r.seq > from);
      return { from, to: seq, records: list, totals: aggregate(list) };
    },
    /**
     * The ids of the harness streams whose first user words (Hive blocks
     * stripped) hold `tag` as a whole token; `all` takes hub jobs' streams too.
     */
    streamsMatching(tag, { all = false } = {}) {
      return [...tracker.streams.values()].filter((s) => (all || s.harness) && hasTag(s.opening, tag)).map((s) => s.id);
    },
    /** The records of the streams whose opening holds `tag`, after a snapshot. */
    recordsFor(tag, before = null) {
      const ids = new Set(this.streamsMatching(tag));
      return records.filter((r) => r.seq > (before?.seq ?? 0) && ids.has(r.stream));
    },
    /** Marks every later request whose text holds `needle` (its `needles`): a leak check that keeps no text. */
    watch(needle) {
      if (needle) needles.add(String(needle));
    },
    /**
     * The records holding `needle`, but for the streams whose opening holds
     * a tag of `except`. `kind`: `context` only where it was told in context
     * or by an MCP tool, `disk` only where a local host tool read it.
     */
    leaksOf(needle, { except = [], kind = "all" } = {}) {
      const field = { all: "needles", context: "context_needles", disk: "disk_needles" }[kind];
      if (!field) throw new Error(`leaksOf: kind is all, context or disk: ${kind}`);
      const allowed = new Set(except.flatMap((n) => this.streamsMatching(n)));
      return records.filter((r) => r[field]?.includes(needle) && !allowed.has(r.stream));
    },
    reset() {
      records = [];
      tracker.reset();
    },
    /** Stops: waits at most `ms` for requests in flight, then cuts what is left, and closes. */
    async close(ms = 10_000) {
      await this.settle(ms);
      for (const out of open) out.destroy(new Error("telemetry proxy closing"));
      await this.settle(2_000);
      const closed = new Promise((r) => server.close(() => r()));
      server.closeAllConnections?.();
      await closed;
    },
  };
}
