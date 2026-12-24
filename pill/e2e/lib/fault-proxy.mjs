// A programmable fault-injection proxy for model wires: it sits in front of a
// provider (or the pill.dev gateway), passes every request through unchanged,
// and on cue answers one with a fault instead. Node built-ins only.
//
// The faults are the ones live harnesses met in the field:
//
//   usageLimit429        429 + Antigravity's `Usage Limit Reached` banner, retry-after
//   overload503          503 overloaded / `no_room` (a burst: `count` requests in a row)
//   emptyCompletion502   502 with an empty body (must never poison the session)
//   unknownToken401      401 `pill.dev gateway: the token belongs to no thread` (unknown_token)
//   invalidToolCalls400  400 `Invalid assistant tool calls`
//   invalidArgument400   400 `Request contains an invalid argument.`
//   contextLimit400      400 `Model rejected the request or context limits` (prompt too long)
//   truncatedSse         200 stream, some deltas, then the socket ends with no terminal event
//                        (Pi: `Response incomplete without a provider reason`)
//   stalledStream        200 stream, some deltas, then silence (`ms`, or until the caller leaves)
//   trailingSilence      every text delta sent, then a hold before the terminal event
//                        (the Antigravity post-text hang)
//   refusal200           200 stream with no text at all and a refusal stop: Anthropic's
//                        `stop_reason: "refusal"` after a redacted_thinking block, and the
//                        content-filter analogue on the other wires
//   largeBody            a well-framed 200 stream of `bytes` text holding emoji, ANSI
//                        escapes, NUL, control characters and an unmatched quote
//   keepaliveZombie      200 stream head, then only `: ping` comments every `everyMs`, never a
//                        data event (past any stall timeout that counts bytes, not events)
//   stalledToolCall      200 stream that opens a tool / function call, then silence
//                        (the contrast case for a tool-call watchdog pause)
//   postFinishSilence    text, then the finish (gemini `finishReason: "STOP"`, messages
//                        `message_delta`, responses `output_text.done`, chat finish_reason),
//                        then a hold before the last chunk (usage / message_stop /
//                        response.completed / [DONE]): the Antigravity trailing-hang vector
//   empty200             200 stream that closes with zero events
//   prematureEof         a proper end of the connection with the wire's terminal event missing
//                        (no `message_stop`, `response.completed`, `data: [DONE]`, finishReason)
//   splitDataFrames      a well-formed stream whose every JSON event spans several `data:`
//                        lines (valid SSE: a client joins them with \n)
//   orphanToolUse        a tool call with no result to follow (messages tool_use, chat tool_calls,
//                        responses function_call, gemini functionCall)
//   foreignThoughtSignature  a gemini functionCall part carrying another session's
//                        `thoughtSignature` (messages: a thinking block signed elsewhere)
//   invalidToolCallHistory400  400 naming an orphan tool_use id without its tool_result
//   invalidWordRateLimit 429 (or `status: 503`) whose message says "invalid request: rate limited"
//   longReset429         429 with `retry-after: 900`, `x-ratelimit-reset` and
//                        `anthropic-ratelimit-unified-reset` (a reset past 300 s)
//   codexChatgptModel400 400 `{"detail":"The '<model>' model is not supported when using Codex
//                        with a ChatGPT account."}` (a pre-dispatch rejection)
//   passthrough          no fault
//
// usageLimit429 and overload503 take `retryAfterStyle`: `seconds` (the
// default), `http-date` (RFC 7231), `iso` (ISO-8601, not standard) or `long`
// (900 s and the reset headers).
//
// Each fault is shaped for the wire it answers: `messages` (Anthropic
// /v1/messages), `responses` (OpenAI /v1/responses), `chat` (OpenAI
// /v1/chat/completions) and `gemini` (Google generateContent and
// streamGenerateContent, and Antigravity's v1internal, whose stream wraps
// each chunk in `{"response": ...}`).
//
//   const proxy = await startFaultProxy({ upstream: "https://api.anthropic.com" });
//   proxy.setScript(["usageLimit429", { kind: "overload503", count: 3 }]);
//   // point the account's address at proxy.url; requests 1-4 fault, then pass through
//   await proxy.close();
//
// A script is a list of steps taken in order by the model requests (a
// request whose wire is detected; others always pass through unless a step
// says `any: true`), each a kind or `{ kind, count, wire, ...options }`; once
// it is used up, requests pass through. Or a function `(request, n) => step |
// null`, asked about every request.

import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

export const WIRES = ["messages", "responses", "chat", "gemini"];

export const FAULT_KINDS = [
  "usageLimit429",
  "overload503",
  "emptyCompletion502",
  "unknownToken401",
  "invalidToolCalls400",
  "invalidArgument400",
  "contextLimit400",
  "truncatedSse",
  "stalledStream",
  "trailingSilence",
  "refusal200",
  "largeBody",
  "keepaliveZombie",
  "stalledToolCall",
  "postFinishSilence",
  "empty200",
  "prematureEof",
  "splitDataFrames",
  "orphanToolUse",
  "foreignThoughtSignature",
  "invalidToolCallHistory400",
  "invalidWordRateLimit",
  "longReset429",
  "codexChatgptModel400",
  "passthrough",
];

export const RETRY_AFTER_STYLES = ["seconds", "http-date", "iso", "long"];

export const USAGE_LIMIT_BANNER = "Usage Limit Reached";
export const UNKNOWN_TOKEN_MESSAGE = "pill.dev gateway: the token belongs to no thread";
export const INVALID_TOOL_CALLS = "Invalid assistant tool calls";
export const INVALID_ARGUMENT = "Request contains an invalid argument.";
export const CONTEXT_LIMIT = "Model rejected the request or context limits: prompt is too long: 262144 tokens > 200000 maximum";

/** Anthropic's 400 for a tool_use left without its tool_result (an orphan carried across a failover). */
export const INVALID_TOOL_CALL_HISTORY = "messages.3: `tool_use` ids were found without `tool_result` blocks immediately after: toolu_orphan_01. Each `tool_use` block must have a corresponding `tool_result` block in the next message.";
export const INVALID_WORD_RATE_LIMIT = "invalid request: rate limited";
export const codexChatgptModelDetail = (model = "gpt-6.1-terra") => `The '${model}' model is not supported when using Codex with a ChatGPT account.`;
/** A thought signature made in another session, on another account. */
export const FOREIGN_THOUGHT_SIGNATURE = "CiQB0e2Kb3RoZXItc2Vzc2lvbi1hbm90aGVyLWFjY291bnQtc2lnbmF0dXJl";

/** The edge characters a large body carries: emoji, an ANSI colour, NUL, control characters, an unmatched quote. */
export const EDGE_TEXT = 'edge 🧪 \u001b[31mred\u001b[0m nul\u0000 bell\u0007 vt\u000b del\u007f "unmatched \\ quote\n';

/** Which wire a request is on, from its path (and body), or null for one that is not a model request. */
export function detectWire(path = "", body = "") {
  const p = String(path).split("?")[0];
  // Codex's standalone web search: an `input` and a `model`, but no model turn.
  if (/\/v1\/alpha\/search(\/|$)/.test(p)) return null;
  if (/\/v1\/messages(\/|$)/.test(p) && !/count_tokens/.test(p)) return "messages";
  if (/\/v1\/responses(\/|$)/.test(p)) return "responses";
  if (/\/chat\/completions$/.test(p)) return "chat";
  if (/:(stream)?[gG]enerateContent$/.test(p) || /\/v1internal:/.test(p)) return "gemini";
  // A body alone: a model and messages (chat), input (responses) or contents (gemini).
  const b = typeof body === "string" ? body : Buffer.isBuffer(body) ? body.toString("utf8", 0, Math.min(body.length, 4096)) : "";
  if (/"contents"\s*:/.test(b)) return "gemini";
  if (/"input"\s*:/.test(b) && /"model"\s*:/.test(b)) return "responses";
  if (/"messages"\s*:/.test(b) && /"model"\s*:/.test(b)) return /"max_tokens"\s*:/.test(b) && /\/messages/.test(p) ? "messages" : "chat";
  return null;
}

/** One server-sent event: `event:` only when named. */
export function sseEvent(name, data) {
  const text = typeof data === "string" ? data : JSON.stringify(data);
  return `${name ? `event: ${name}\n` : ""}data: ${text}\n\n`;
}

/**
 * Server-sent events as the spec reads them: events end at a blank line
 * (LF, CRLF or CR), `:` lines are comments, a field's single leading space
 * is dropped, and several `data:` lines join with \n. An event with no data
 * is not dispatched. Gives `[{ event, data, id }]` (event defaults to
 * `message`), with `comments` (how many comment lines) on the array.
 */
export function parseSse(text) {
  const events = [];
  let comments = 0;
  let data = [];
  let event = "";
  let id = null;
  const dispatch = () => {
    if (data.length) events.push({ event: event || "message", data: data.join("\n"), id });
    data = [];
    event = "";
  };
  for (const line of String(text).split(/\r\n|\r|\n/)) {
    if (line === "") {
      dispatch();
      continue;
    }
    if (line.startsWith(":")) {
      comments++;
      continue;
    }
    const i = line.indexOf(":");
    const field = i < 0 ? line : line.slice(0, i);
    let value = i < 0 ? "" : line.slice(i + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "data") data.push(value);
    else if (field === "event") event = value;
    else if (field === "id" && !value.includes("\0")) id = value;
  }
  // A last event with no blank line after it is not dispatched (the stream ended inside it).
  events.comments = comments;
  return events;
}

/**
 * How long a `retry-after` value says to wait, in ms from `now`: delta
 * seconds, an RFC 7231 HTTP-date, or (not standard) an ISO-8601 time. Null
 * for anything else or a negative number; a time in the past is 0.
 */
export function parseRetryAfter(value, now = Date.now()) {
  if (value == null) return null;
  const v = String(value).trim();
  if (!v) return null;
  if (/^\d+(\.\d+)?$/.test(v)) return Math.round(Number(v) * 1000);
  if (/^-/.test(v)) return null;
  const http = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(v);
  const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(v);
  if (!http && !iso) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? Math.max(0, t - now) : null;
}

/** The headers of a "try later" in the style asked for (see RETRY_AFTER_STYLES). */
export function retryAfterHeaders(style = "seconds", seconds = 1, now = Date.now()) {
  switch (style) {
    case "seconds":
      return { "retry-after": String(seconds) };
    case "http-date":
      return { "retry-after": new Date(now + seconds * 1000).toUTCString() };
    case "iso":
      return { "retry-after": new Date(now + seconds * 1000).toISOString() };
    case "long": {
      const at = Math.floor(now / 1000) + 900;
      return { "retry-after": "900", "x-ratelimit-reset": String(at), "anthropic-ratelimit-unified-reset": String(at), "anthropic-ratelimit-unified-status": "rejected" };
    }
    default:
      throw new Error(`fault-proxy: unknown retry-after style ${style} (${RETRY_AFTER_STYLES.join(", ")})`);
  }
}

const SSE_HEADERS = { "content-type": "text/event-stream", "cache-control": "no-cache" };
const JSON_HEADERS = { "content-type": "application/json" };

/**
 * An error body as each wire's provider writes one. On the messages wire
 * `code` (and `origin`, for one the gateway itself answers) sit inside
 * `error`, as the pill.dev gateway writes its refusals
 * (`pill/crates/gateway/src/format/messages.rs`).
 */
export function errorBody(wire, { status, type, message, code, googleStatus, origin }) {
  switch (wire) {
    case "messages":
      return { type: "error", error: { type, message, ...(code ? { code } : {}), ...(origin ? { origin } : {}) } };
    case "gemini":
      return { error: { code: status, message, status: googleStatus } };
    default:
      return { error: { message, type, code: code ?? null } };
  }
}

/** The pieces of a well-formed stream on each wire: its start, a text delta, its end (stop reason given). */
export function streamParts(wire, { wrapped = false } = {}) {
  const g = (o) => (wrapped ? { response: o } : o);
  switch (wire) {
    case "messages":
      return {
        start: () => [
          sseEvent("message_start", { type: "message_start", message: { id: "msg_fault", type: "message", role: "assistant", content: [], model: "fault-proxy", stop_reason: null, usage: { input_tokens: 8, output_tokens: 1 } } }),
          sseEvent("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
        ],
        delta: (text) => sseEvent("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }),
        end: (stop = "end_turn") => [
          sseEvent("content_block_stop", { type: "content_block_stop", index: 0 }),
          sseEvent("message_delta", { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 4 } }),
          sseEvent("message_stop", { type: "message_stop" }),
        ],
        // How many of end()'s chunks are the finish, before the last one(s).
        finishLength: 2,
        terminal: /event: message_stop/,
      };
    case "responses":
      return {
        start: () => [sseEvent("response.created", { type: "response.created", response: { id: "resp_fault", status: "in_progress" } })],
        delta: (text) => sseEvent("response.output_text.delta", { type: "response.output_text.delta", item_id: "msg_fault", output_index: 0, content_index: 0, delta: text }),
        end: (stop = "completed") => [
          sseEvent("response.output_text.done", { type: "response.output_text.done", item_id: "msg_fault", output_index: 0, content_index: 0 }),
          sseEvent("response.completed", { type: "response.completed", response: { id: "resp_fault", status: stop, usage: { input_tokens: 8, output_tokens: 4, total_tokens: 12 } } }),
        ],
        finishLength: 1,
        terminal: /event: response\.(completed|incomplete|failed)/,
      };
    case "chat":
      return {
        start: () => [sseEvent(null, { id: "chatcmpl-fault", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] })],
        delta: (text) => sseEvent(null, { id: "chatcmpl-fault", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: text }, finish_reason: null }] }),
        end: (stop = "stop") => [sseEvent(null, { id: "chatcmpl-fault", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: stop }] }), "data: [DONE]\n\n"],
        finishLength: 1,
        terminal: /data: \[DONE\]/,
      };
    case "gemini":
      return {
        start: () => [],
        delta: (text) => sseEvent(null, g({ candidates: [{ content: { role: "model", parts: [{ text }] }, index: 0 }] })),
        end: (stop = "STOP") => [
          sseEvent(null, g({ candidates: [{ content: { role: "model", parts: [] }, finishReason: stop, index: 0 }] })),
          sseEvent(null, g({ candidates: [], usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 4, totalTokenCount: 12 } })),
        ],
        finishLength: 1,
        terminal: /"finishReason"/,
      };
    default:
      throw new Error(`fault-proxy: no stream shape for wire ${wire}`);
  }
}

/** Whether a whole stream body on `wire` reached its terminal event. */
export function hasTerminal(wire, body) {
  return streamParts(wire).terminal.test(String(body));
}

const errorFault = (status, headers, wire, e) => ({ status, headers: { ...JSON_HEADERS, ...headers }, chunks: [JSON.stringify(errorBody(wire, { status, ...e }))], end: "end" });

/**
 * What a fault answers on a wire: `{ status, headers, chunks, end, holdMs,
 * holdAt }`. `chunks` are written in order; with `holdAt` set, the writer
 * waits `holdMs` (Infinity: until the caller leaves) before chunk `holdAt`.
 * `end` is `end` (a proper end), `destroy` (the socket cut, no terminal
 * chunk) or `hold-then-destroy`. Null for passthrough.
 */
export function faultResponse(kind, wire = "messages", opts = {}) {
  const w = WIRES.includes(wire) ? wire : "messages";
  const parts = streamParts(w, { wrapped: !!opts.wrapped });
  const deltas = (opts.deltas ?? ["Partial ", "answer ", "text"]).map((t) => parts.delta(t));
  switch (kind) {
    case "passthrough":
    case null:
    case undefined:
      return null;
    case "usageLimit429": {
      const message = `${USAGE_LIMIT_BANNER}: you have reached the usage limit for this model. Try again later.`;
      return errorFault(429, retryAfterHeaders(opts.retryAfterStyle ?? "seconds", opts.retryAfter ?? 1), w, { type: w === "messages" ? "rate_limit_error" : "rate_limit_exceeded", message, code: "rate_limit_exceeded", googleStatus: "RESOURCE_EXHAUSTED" });
    }
    case "overload503":
      // The gateway's own no_room refusal (every account serving the model busy).
      return errorFault(503, { ...retryAfterHeaders(opts.retryAfterStyle ?? "seconds", opts.retryAfter ?? 1), "x-pill-origin": "gateway" }, w, { type: w === "messages" ? "overloaded_error" : "server_error", message: "pill.dev gateway: Overloaded: no_room — every account serving this model is busy; try again", code: "no_room", googleStatus: "UNAVAILABLE", origin: "gateway" });
    case "emptyCompletion502":
      return { status: 502, headers: { "content-length": "0" }, chunks: [], end: "end" };
    case "unknownToken401":
      return { ...errorFault(401, { "x-pill-origin": "gateway" }, w, { type: "authentication_error", message: UNKNOWN_TOKEN_MESSAGE, code: "unknown_token", googleStatus: "UNAUTHENTICATED", origin: "gateway" }) };
    case "invalidToolCalls400":
      return errorFault(400, {}, w, { type: "invalid_request_error", message: INVALID_TOOL_CALLS, code: "invalid_tool_calls", googleStatus: "INVALID_ARGUMENT" });
    case "invalidArgument400":
      return errorFault(400, {}, w, { type: "invalid_request_error", message: INVALID_ARGUMENT, code: "invalid_argument", googleStatus: "INVALID_ARGUMENT" });
    case "contextLimit400":
      return errorFault(400, {}, w, { type: "invalid_request_error", message: CONTEXT_LIMIT, code: "context_length_exceeded", googleStatus: "INVALID_ARGUMENT" });
    case "truncatedSse":
      return { status: 200, headers: SSE_HEADERS, chunks: [...parts.start(), ...deltas], end: "destroy" };
    case "stalledStream": {
      // Silence after the deltas: then, with `resume`, the rest and a proper end; else the socket is cut.
      const tail = opts.resume ? parts.end() : [];
      const chunks = [...parts.start(), ...deltas, ...tail];
      return { status: 200, headers: SSE_HEADERS, chunks, holdAt: parts.start().length + deltas.length, holdMs: opts.ms ?? Infinity, end: opts.resume ? "end" : "destroy" };
    }
    case "trailingSilence": {
      const head = [...parts.start(), ...deltas];
      return { status: 200, headers: SSE_HEADERS, chunks: [...head, ...parts.end()], holdAt: head.length, holdMs: opts.ms ?? 5_000, end: "end" };
    }
    case "refusal200":
      return { status: 200, headers: SSE_HEADERS, chunks: refusalChunks(w, opts), end: "end" };
    case "largeBody": {
      const bytes = opts.bytes ?? 512 * 1024;
      const unit = `${"x".repeat(200)} ${EDGE_TEXT}`;
      const pieces = [];
      let n = 0;
      while (n < bytes) {
        pieces.push(parts.delta(unit));
        n += Buffer.byteLength(unit);
      }
      return { status: 200, headers: SSE_HEADERS, chunks: [...parts.start(), ...pieces, ...parts.end()], end: "end", textBytes: n };
    }
    case "keepaliveZombie":
      // No event at all: comments only, `everyMs` apart, for `ms` (Infinity: until the caller leaves), then cut.
      return { status: 200, headers: SSE_HEADERS, chunks: [], pings: { everyMs: opts.everyMs ?? 1_000, forMs: opts.ms ?? Infinity }, end: "destroy" };
    case "stalledToolCall": {
      const open = toolCallChunks(w, { open: true, wrapped: !!opts.wrapped });
      return { status: 200, headers: SSE_HEADERS, chunks: open, holdAt: open.length, holdMs: opts.ms ?? Infinity, end: "destroy" };
    }
    case "postFinishSilence": {
      const end = parts.end();
      const head = [...parts.start(), ...deltas, ...end.slice(0, parts.finishLength)];
      return { status: 200, headers: SSE_HEADERS, chunks: [...head, ...end.slice(parts.finishLength)], holdAt: head.length, holdMs: opts.ms ?? 5_000, end: "end" };
    }
    case "empty200":
      return { status: 200, headers: SSE_HEADERS, chunks: [], end: "end" };
    case "prematureEof": {
      // The connection ends properly; the wire's own terminal event never came.
      const end = parts.end().filter((c) => !parts.terminal.test(c));
      return { status: 200, headers: SSE_HEADERS, chunks: [...parts.start(), ...deltas, ...end], end: "end" };
    }
    case "splitDataFrames": {
      const whole = [...parts.start(), ...deltas, ...parts.end()];
      return { status: 200, headers: SSE_HEADERS, chunks: whole.map(splitFrame), end: "end" };
    }
    case "orphanToolUse":
      return { status: 200, headers: SSE_HEADERS, chunks: toolCallChunks(w, { open: false, wrapped: !!opts.wrapped }), end: "end" };
    case "foreignThoughtSignature":
      return { status: 200, headers: SSE_HEADERS, chunks: toolCallChunks(w, { open: false, wrapped: !!opts.wrapped, signature: opts.signature ?? FOREIGN_THOUGHT_SIGNATURE }), end: "end" };
    case "invalidToolCallHistory400":
      return errorFault(400, {}, w, { type: "invalid_request_error", message: INVALID_TOOL_CALL_HISTORY, code: "invalid_request_error", googleStatus: "INVALID_ARGUMENT" });
    case "invalidWordRateLimit": {
      const status = opts.status ?? 429;
      return errorFault(status, retryAfterHeaders("seconds", opts.retryAfter ?? 1), w, { type: status === 429 ? "rate_limit_error" : "overloaded_error", message: INVALID_WORD_RATE_LIMIT, code: status === 429 ? "rate_limit_exceeded" : "overloaded", googleStatus: status === 429 ? "RESOURCE_EXHAUSTED" : "UNAVAILABLE" });
    }
    case "longReset429":
      return errorFault(429, retryAfterHeaders("long"), w, { type: w === "messages" ? "rate_limit_error" : "rate_limit_exceeded", message: `${USAGE_LIMIT_BANNER}: the limit resets in 15 minutes.`, code: "rate_limit_exceeded", googleStatus: "RESOURCE_EXHAUSTED" });
    case "codexChatgptModel400":
      return { status: 400, headers: JSON_HEADERS, chunks: [JSON.stringify({ detail: codexChatgptModelDetail(opts.model) })], end: "end" };
    default:
      throw new Error(`fault-proxy: unknown fault ${kind} (${FAULT_KINDS.join(", ")})`);
  }
}

/** A content-free policy refusal: a 200 stream with no text delta at all. */
function refusalChunks(wire, opts) {
  switch (wire) {
    case "messages":
      return [
        sseEvent("message_start", { type: "message_start", message: { id: "msg_refusal", type: "message", role: "assistant", content: [], model: "fault-proxy", stop_reason: null, usage: { input_tokens: 8, output_tokens: 0 } } }),
        sseEvent("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "redacted_thinking", data: "EmwKAhgBEgy3va3pzix/LafPsn4aDFIT2Xlxh0L5L8rLVyIwxtE3rAFBa8cr3qpPkNRj2YfWXGmKDxH4mPnZ5sQ7vB5URj" } }),
        sseEvent("content_block_stop", { type: "content_block_stop", index: 0 }),
        sseEvent("message_delta", { type: "message_delta", delta: { stop_reason: "refusal", stop_sequence: null }, usage: { output_tokens: 0 } }),
        sseEvent("message_stop", { type: "message_stop" }),
      ];
    case "responses":
      return [
        sseEvent("response.created", { type: "response.created", response: { id: "resp_refusal", status: "in_progress" } }),
        sseEvent("response.incomplete", { type: "response.incomplete", response: { id: "resp_refusal", status: "incomplete", incomplete_details: { reason: "content_filter" }, output: [], usage: { input_tokens: 8, output_tokens: 0, total_tokens: 8 } } }),
      ];
    case "chat":
      return [sseEvent(null, { id: "chatcmpl-refusal", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: "content_filter" }] }), "data: [DONE]\n\n"];
    case "gemini": {
      const o = { candidates: [{ content: { role: "model", parts: [] }, finishReason: "SAFETY", index: 0 }], promptFeedback: { blockReason: "SAFETY" } };
      return [sseEvent(null, opts.wrapped ? { response: o } : o)];
    }
    default:
      return [];
  }
}

/** One SSE event with its JSON spread over several `data:` lines (pretty-printed: newlines only between tokens). */
function splitFrame(chunk) {
  return String(chunk).replace(/^data: (\{.*\})$/m, (_, json) => {
    let pretty;
    try {
      pretty = JSON.stringify(JSON.parse(json), null, 1);
    } catch {
      return `data: ${json}`;
    }
    return pretty.split("\n").map((l) => `data: ${l}`).join("\n");
  });
}

/** A tool / function call on a wire: `open` leaves it unfinished (then silence); else whole, with nothing to answer it. */
function toolCallChunks(wire, { open, wrapped, signature = null }) {
  const g = (o) => (wrapped ? { response: o } : o);
  switch (wire) {
    case "messages": {
      const start = [sseEvent("message_start", { type: "message_start", message: { id: "msg_tool", type: "message", role: "assistant", content: [], model: "fault-proxy", stop_reason: null, usage: { input_tokens: 8, output_tokens: 1 } } })];
      let i = 0;
      if (signature) {
        start.push(
          sseEvent("content_block_start", { type: "content_block_start", index: i, content_block: { type: "thinking", thinking: "" } }),
          sseEvent("content_block_delta", { type: "content_block_delta", index: i, delta: { type: "thinking_delta", thinking: "Run it." } }),
          sseEvent("content_block_delta", { type: "content_block_delta", index: i, delta: { type: "signature_delta", signature } }),
          sseEvent("content_block_stop", { type: "content_block_stop", index: i }),
        );
        i++;
      }
      start.push(
        sseEvent("content_block_start", { type: "content_block_start", index: i, content_block: { type: "tool_use", id: "toolu_orphan_01", name: "Bash", input: {} } }),
        sseEvent("content_block_delta", { type: "content_block_delta", index: i, delta: { type: "input_json_delta", partial_json: open ? '{"comm' : '{"command":"echo orphan"}' } }),
      );
      if (open) return start;
      return [...start, sseEvent("content_block_stop", { type: "content_block_stop", index: i }), sseEvent("message_delta", { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 9 } }), sseEvent("message_stop", { type: "message_stop" })];
    }
    case "responses": {
      const start = [
        sseEvent("response.created", { type: "response.created", response: { id: "resp_tool", status: "in_progress" } }),
        sseEvent("response.output_item.added", { type: "response.output_item.added", output_index: 0, item: { type: "function_call", id: "fc_orphan_01", call_id: "call_orphan_01", name: "shell", arguments: "" } }),
        sseEvent("response.function_call_arguments.delta", { type: "response.function_call_arguments.delta", item_id: "fc_orphan_01", output_index: 0, delta: open ? '{"comm' : '{"command":"echo orphan"}' }),
      ];
      if (open) return start;
      return [
        ...start,
        sseEvent("response.output_item.done", { type: "response.output_item.done", output_index: 0, item: { type: "function_call", id: "fc_orphan_01", call_id: "call_orphan_01", name: "shell", arguments: '{"command":"echo orphan"}', status: "completed" } }),
        sseEvent("response.completed", { type: "response.completed", response: { id: "resp_tool", status: "completed", usage: { input_tokens: 8, output_tokens: 9, total_tokens: 17 } } }),
      ];
    }
    case "chat": {
      const start = [sseEvent(null, { id: "chatcmpl-tool", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "call_orphan_01", type: "function", function: { name: "shell", arguments: open ? '{"comm' : '{"command":"echo orphan"}' } }] }, finish_reason: null }] })];
      if (open) return start;
      return [...start, sseEvent(null, { id: "chatcmpl-tool", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }), "data: [DONE]\n\n"];
    }
    case "gemini": {
      const part = { functionCall: { name: "run_shell_command", args: { command: "echo orphan" } }, ...(signature ? { thoughtSignature: signature } : {}) };
      const first = [sseEvent(null, g({ candidates: [{ content: { role: "model", parts: [part] }, index: 0 }] }))];
      if (open) return first;
      return [...first, sseEvent(null, g({ candidates: [{ content: { role: "model", parts: [] }, finishReason: "STOP", index: 0 }], usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 9, totalTokenCount: 17 } }))];
    }
    default:
      return [];
  }
}

/** Text deltas in a whole stream body, on any wire (for tests and checks). */
export function textDeltas(wire, body) {
  const out = [];
  for (const e of parseSse(body)) {
    if (e.data === "[DONE]") continue;
    let o;
    try {
      o = JSON.parse(e.data);
    } catch {
      continue;
    }
    if (o.response && wire === "gemini") o = o.response;
    if (wire === "messages" && o.type === "content_block_delta" && o.delta?.type === "text_delta") out.push(o.delta.text);
    if (wire === "responses" && o.type === "response.output_text.delta") out.push(o.delta);
    if (wire === "chat" && typeof o.choices?.[0]?.delta?.content === "string") out.push(o.choices[0].delta.content);
    if (wire === "gemini") for (const p of o.candidates?.[0]?.content?.parts ?? []) if (typeof p.text === "string") out.push(p.text);
  }
  return out;
}

const normalizeStep = (s) => (s == null ? null : typeof s === "string" ? { kind: s } : { ...s });

/**
 * How to put the proxy in front of an account at `address`: the proxy's
 * upstream is the address's origin alone, and the account's address is the
 * proxy's own plus the address's path (any trailing slash trimmed). The
 * gateway joins an account's address and the caller's path, folding a
 * shared `/v1`, so `/v1/responses` reaches the proxy whole and goes on to
 * `<origin>/v1/responses`. An upstream that kept the path would send it to
 * `<origin>/v1/v1/responses`.
 */
export function splitAddress(address) {
  const u = new URL(address);
  return { upstream: u.origin, path: u.pathname.replace(/\/+$/, "") };
}

/** The account address that routes through the proxy at `proxyUrl` for an address split by `splitAddress`. */
export const proxiedAddress = (proxyUrl, path) => `${String(proxyUrl).replace(/\/+$/, "")}${path}`;

/**
 * Throws for a step whose kind is not a fault this proxy knows, whose `wire`
 * is not one of WIRES, whose `count` is not a whole number >= 1, or whose
 * options it would refuse (an unknown `retryAfterStyle`, ...): the step is
 * built once, dry, on each wire it can meet, so a bad option is said when the
 * script is given, never swallowed later inside a request.
 */
export function checkStep(step) {
  const kind = step?.kind ?? "passthrough";
  if (!FAULT_KINDS.includes(kind)) throw new Error(`fault-proxy: unknown fault ${kind} (${FAULT_KINDS.join(", ")})`);
  if (step?.wire !== undefined && !WIRES.includes(step.wire)) throw new Error(`fault-proxy: unknown wire ${step.wire} (${WIRES.join(", ")})`);
  if (step?.count !== undefined && (!Number.isInteger(step.count) || step.count < 1)) throw new Error(`fault-proxy: count must be a whole number >= 1, not ${JSON.stringify(step.count)}`);
  if (kind !== "passthrough") for (const wire of step.wire ? [step.wire] : WIRES) faultResponse(kind, wire, step);
  return step;
}

/**
 * Starts the proxy. `upstream` is the base address requests are passed to
 * (its path is a prefix of theirs). Resolves once it listens.
 */
export async function startFaultProxy({ upstream, script = [], host = "127.0.0.1", port = 0, log = () => {} } = {}) {
  if (!upstream) throw new Error("fault-proxy: upstream is required");
  const base = new URL(upstream);
  const basePath = base.pathname.replace(/\/$/, "");
  let steps = [];
  let fn = null;
  const setScript = (s) => {
    if (typeof s === "function") {
      fn = s;
      steps = [];
    } else {
      // Checked here, when the script is given: an unknown kind is the caller's mistake, said at once,
      // never an exception inside a request handler that would take the run down. Built in full before
      // anything is replaced, so a refused script leaves the one in force (list or function) as it was.
      const next = (Array.isArray(s) ? s : s ? [s] : []).map(normalizeStep).filter(Boolean).map(checkStep).map((x) => ({ ...x, left: x.count ?? 1 }));
      fn = null;
      steps = next;
    }
  };
  setScript(script);
  const seen = [];
  const stats = { requests: 0, faulted: 0, passed: 0, byKind: {} };
  const sockets = new Set();
  const timers = new Set();
  const upstreams = new Set();
  let closed = false;
  let n = 0;

  const pick = (info) => {
    if (fn) return normalizeStep(fn(info, info.n));
    const i = steps.findIndex((s) => (info.wire || s.any) && (!s.wire || s.wire === info.wire));
    if (i < 0) return null;
    const s = steps[i];
    s.left -= 1;
    if (s.left <= 0) steps.splice(i, 1);
    return s;
  };

  // Waits `ms` (Infinity: forever), or until the caller has gone: the
  // response's own close, since a request's close comes once its body is read.
  const wait = (ms, res) =>
    new Promise((resolve) => {
      if (closed || res.destroyed || res.closed) return resolve(false);
      let t = null;
      const done = (v) => {
        if (t) {
          clearTimeout(t);
          timers.delete(t);
        }
        res.off("close", onClose);
        resolve(v);
      };
      const onClose = () => done(false);
      res.on("close", onClose);
      if (Number.isFinite(ms)) {
        t = setTimeout(() => done(true), Math.max(0, ms));
        timers.add(t);
      }
    });

  const answerFault = async (req, res, f) => {
    res.writeHead(f.status, f.headers);
    if (typeof res.flushHeaders === "function") res.flushHeaders();
    for (let i = 0; i < f.chunks.length; i++) {
      if (f.holdAt === i) {
        const went = await wait(f.holdMs, res);
        if (!went || closed) {
          res.destroy();
          return;
        }
      }
      if (res.destroyed) return;
      res.write(f.chunks[i]);
    }
    if (f.holdAt === f.chunks.length && f.holdMs) {
      const went = await wait(f.holdMs, res);
      if (!went || closed) {
        res.destroy();
        return;
      }
    }
    if (f.pings) {
      // Comments only, never an event: a line kept busy with nothing on it.
      const until = Date.now() + f.pings.forMs;
      while (!closed && !res.destroyed && Date.now() < until) {
        const went = await wait(Math.min(f.pings.everyMs, Math.max(0, until - Date.now())), res);
        if (!went || closed) {
          res.destroy();
          return;
        }
        if (Date.now() < until || !Number.isFinite(f.pings.forMs)) res.write(": ping\n\n");
      }
    }
    if (f.end === "destroy") {
      // Let what was written reach the caller, then cut the socket: no terminal event, no proper end.
      await wait(20, res);
      res.socket?.destroy();
      res.destroy();
      return;
    }
    res.end();
  };

  const forward = (req, res, body) => {
    const target = new URL(basePath + req.url, base);
    const headers = { ...req.headers, host: target.host };
    delete headers.connection;
    headers["content-length"] = String(body.length);
    delete headers["transfer-encoding"];
    const send = target.protocol === "https:" ? httpsRequest : httpRequest;
    const up = send(target, { method: req.method, headers, agent: false }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
      r.on("error", () => res.destroy());
    });
    upstreams.add(up);
    up.on("close", () => upstreams.delete(up));
    up.on("error", (e) => {
      if (res.headersSent) return res.destroy();
      res.writeHead(502, JSON_HEADERS);
      res.end(JSON.stringify({ error: { message: `fault-proxy: upstream ${base.origin}: ${e.message}`, type: "fault_proxy_upstream" } }));
    });
    res.on("close", () => {
      if (!res.writableFinished) up.destroy();
    });
    up.end(body);
  };

  const server = createServer((req, res) => {
    const parts = [];
    req.on("data", (c) => parts.push(c));
    req.on("end", () => {
      const body = Buffer.concat(parts);
      const wire = detectWire(req.url, body);
      const info = { n: n++, method: req.method, path: req.url, wire, headers: req.headers, body, bytes: body.length, at: Date.now() };
      stats.requests++;
      let step = null;
      let f = null;
      try {
        // A function script's step is checked as it comes; a list's were checked once, by setScript.
        step = fn ? checkStep(pick(info)) : pick(info);
        const k = step?.kind ?? "passthrough";
        f = k === "passthrough" ? null : faultResponse(k, step.wire ?? wire ?? "messages", { wrapped: /v1internal/.test(req.url), ...step });
      } catch (e) {
        log(`fault-proxy: script refused (${e?.message ?? e}); passing #${info.n} through`);
        step = null;
        f = null;
      }
      const kind = f ? step.kind : "passthrough";
      seen.push({ n: info.n, method: info.method, path: info.path, wire, bytes: info.bytes, fault: f ? kind : null, at: info.at });
      stats.byKind[kind] = (stats.byKind[kind] ?? 0) + 1;
      if (f) {
        stats.faulted++;
        log(`fault-proxy: #${info.n} ${req.method} ${req.url} (${wire ?? "other"}): ${kind}`);
        answerFault(req, res, f).catch(() => res.destroy());
      } else {
        stats.passed++;
        forward(req, res, body);
      }
    });
  });
  server.on("connection", (s) => {
    // Every piece goes out as it is written: a fault's timing is the point.
    s.setNoDelay(true);
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  const addr = server.address();
  const url = `http://${host.includes(":") ? `[${host}]` : host}:${addr.port}`;
  return {
    url,
    port: addr.port,
    seen,
    stats,
    setScript,
    /** Steps still waiting in a list script. */
    pending: () => steps.map(({ left, ...s }) => ({ ...s, left })),
    close() {
      closed = true;
      for (const t of timers) clearTimeout(t);
      timers.clear();
      for (const u of upstreams) u.destroy();
      for (const s of sockets) s.destroy();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
