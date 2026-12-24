// The fault-injection proxy (lib/fault-proxy.mjs), against a local stand-in
// provider: every fault on every wire, the stream faults' timing and
// framing, byte-exact passthrough of a large binary body, script order, and
// nothing left running after close().

import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { test } from "node:test";
import {
  CONTEXT_LIMIT,
  EDGE_TEXT,
  FAULT_KINDS,
  INVALID_ARGUMENT,
  INVALID_TOOL_CALLS,
  UNKNOWN_TOKEN_MESSAGE,
  USAGE_LIMIT_BANNER,
  WIRES,
  FOREIGN_THOUGHT_SIGNATURE,
  INVALID_TOOL_CALL_HISTORY,
  INVALID_WORD_RATE_LIMIT,
  RETRY_AFTER_STYLES,
  checkStep,
  codexChatgptModelDetail,
  detectWire,
  parseRetryAfter,
  parseSse,
  proxiedAddress,
  retryAfterHeaders,
  splitAddress,
  faultResponse,
  hasTerminal,
  sseEvent,
  startFaultProxy,
  textDeltas,
} from "../lib/fault-proxy.mjs";

/**
 * The silence holds the timing tests use, and the least of it a test must
 * see between two of the proxy's writes. The client shares one event loop
 * with the proxy and `node --test` runs files side by side, so the margin is
 * wide (400 ms) and nothing is held to an absolute "came before" time.
 */
const HOLD_MS = 1_000;
const HOLD_FLOOR_MS = 600;

const PATHS = { messages: "/v1/messages", responses: "/v1/responses", chat: "/v1/chat/completions", gemini: "/v1beta/models/m:streamGenerateContent" };

/** A stand-in provider: answers every request with `answer(req, body)` → { status, headers, body }. */
async function standin(answer = () => ({ status: 200, headers: { "content-type": "application/json" }, body: '{"ok":true}' })) {
  const got = [];
  const server = createServer((req, res) => {
    const parts = [];
    req.on("data", (c) => parts.push(c));
    req.on("end", () => {
      const body = Buffer.concat(parts);
      got.push({ method: req.method, url: req.url, headers: req.headers, body });
      const a = answer(req, body);
      res.writeHead(a.status, a.headers);
      res.end(a.body);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, got, close: () => new Promise((r) => server.close(r)) };
}

/** One request with no keep-alive: status, headers, body, whether it ended properly, and when each piece came. */
function call(url, { method = "POST", path = "/v1/messages", body = '{"model":"m","messages":[]}', headers = {}, abortAfterMs = null } = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const pieces = [];
    const req = request(`${url}${path}`, { method, agent: false, headers: { "content-type": "application/json", ...headers } }, (res) => {
      let ended = false;
      res.on("data", (c) => pieces.push({ ms: Date.now() - t0, c }));
      res.on("end", () => (ended = true));
      const finish = (error) => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(pieces.map((p) => p.c)), ended, error, pieces, ms: Date.now() - t0 });
      res.on("close", () => finish(null));
      res.on("error", (e) => finish(e));
    });
    req.on("error", (e) => resolve({ status: 0, error: e, body: Buffer.alloc(0), ended: false, pieces, ms: Date.now() - t0 }));
    if (abortAfterMs != null) setTimeout(() => req.destroy(), abortAfterMs);
    req.end(body);
  });
}

test("detectWire: each wire by path, a non-model path is none", () => {
  assert.equal(detectWire("/v1/messages"), "messages");
  assert.equal(detectWire("/v1/messages?beta=true"), "messages");
  assert.equal(detectWire("/v1/messages/count_tokens"), null);
  assert.equal(detectWire("/v1/responses"), "responses");
  assert.equal(detectWire("/v1/chat/completions"), "chat");
  assert.equal(detectWire("/v1beta/models/gemini-x:generateContent"), "gemini");
  // Codex's standalone web search is no model turn, whatever its body holds.
  const search = JSON.stringify({ model: "gpt-x", input: [{ role: "user", content: "q" }], commands: [{ type: "search", query: "q" }] });
  assert.equal(detectWire("/v1/alpha/search", search), null);
  assert.equal(detectWire("/v1/alpha/search?x=1", search), null);
  assert.equal(detectWire("/v1/alpha/search/extra", search), null);
  assert.equal(detectWire("/elsewhere", search), "responses");
  assert.equal(detectWire("/v1beta/models/gemini-x:streamGenerateContent?alt=sse"), "gemini");
  assert.equal(detectWire("/v1internal:streamGenerateContent?alt=sse"), "gemini");
  assert.equal(detectWire("/v1/models"), null);
  assert.equal(detectWire("/x", '{"contents":[]}'), "gemini");
  assert.equal(detectWire("/x", '{"model":"m","input":"hi"}'), "responses");
});

test("sseEvent frames named and unnamed events", () => {
  assert.equal(sseEvent("a", { b: 1 }), 'event: a\ndata: {"b":1}\n\n');
  assert.equal(sseEvent(null, "[DONE]"), "data: [DONE]\n\n");
});

test("every error fault has its status and its wire's error shape", () => {
  const cases = [
    ["usageLimit429", 429, USAGE_LIMIT_BANNER],
    ["overload503", 503, "no_room"],
    ["unknownToken401", 401, UNKNOWN_TOKEN_MESSAGE],
    ["invalidToolCalls400", 400, INVALID_TOOL_CALLS],
    ["invalidArgument400", 400, INVALID_ARGUMENT],
    ["contextLimit400", 400, CONTEXT_LIMIT],
  ];
  for (const wire of WIRES) {
    for (const [kind, status, words] of cases) {
      const f = faultResponse(kind, wire);
      assert.equal(f.status, status, `${kind} on ${wire}`);
      const body = JSON.parse(f.chunks.join(""));
      const message = body.error.message;
      assert.ok(String(message).includes(words), `${kind} on ${wire}: ${message}`);
      if (wire === "messages") assert.equal(body.type, "error");
      if (wire === "gemini") {
        assert.equal(body.error.code, status);
        assert.equal(typeof body.error.status, "string");
      }
      if (wire === "responses" || wire === "chat") assert.equal(typeof body.error.type, "string");
    }
  }
  assert.equal(faultResponse("usageLimit429", "messages", { retryAfter: 7 }).headers["retry-after"], "7");
  assert.equal(faultResponse("unknownToken401", "messages").headers["x-pill-origin"], "gateway");
  // The gateway's own refusals in its own shape: code and origin inside `error`.
  const unknown = JSON.parse(faultResponse("unknownToken401", "messages").chunks[0]);
  assert.deepEqual(unknown, { type: "error", error: { type: "authentication_error", message: UNKNOWN_TOKEN_MESSAGE, code: "unknown_token", origin: "gateway" } });
  const noRoom = faultResponse("overload503", "messages");
  assert.equal(noRoom.headers["x-pill-origin"], "gateway");
  assert.deepEqual([JSON.parse(noRoom.chunks[0]).error.code, JSON.parse(noRoom.chunks[0]).error.origin], ["no_room", "gateway"]);
  // A provider's own error carries no origin.
  assert.equal(JSON.parse(faultResponse("invalidToolCalls400", "messages").chunks[0]).error.origin, undefined);
  const empty = faultResponse("emptyCompletion502", "chat");
  assert.equal(empty.status, 502);
  assert.deepEqual(empty.chunks, []);
  assert.equal(faultResponse("passthrough", "messages"), null);
  assert.throws(() => faultResponse("nope", "messages"), /unknown fault/);
});

test("refusal200 has no text delta and a refusal stop on every wire", () => {
  for (const wire of WIRES) {
    const f = faultResponse("refusal200", wire);
    const body = f.chunks.join("");
    assert.equal(f.status, 200);
    assert.deepEqual(textDeltas(wire, body), [], wire);
  }
  const m = faultResponse("refusal200", "messages").chunks.join("");
  assert.match(m, /"stop_reason":"refusal"/);
  assert.match(m, /"type":"redacted_thinking"/);
  assert.match(m, /event: message_stop/);
  assert.match(faultResponse("refusal200", "responses").chunks.join(""), /content_filter/);
  assert.match(faultResponse("refusal200", "chat").chunks.join(""), /"finish_reason":"content_filter"/);
  assert.match(faultResponse("refusal200", "gemini").chunks.join(""), /"finishReason":"SAFETY"/);
});

test("largeBody is well framed: every delta parses back, edge characters intact, terminal at the end", () => {
  for (const wire of WIRES) {
    const f = faultResponse("largeBody", wire, { bytes: 256 * 1024 });
    const body = f.chunks.join("");
    const texts = textDeltas(wire, body);
    const joined = texts.join("");
    assert.ok(Buffer.byteLength(joined) >= 256 * 1024, `${wire}: ${Buffer.byteLength(joined)}`);
    assert.ok(joined.includes(EDGE_TEXT), wire);
    for (const ch of ["🧪", "\u001b[31m", "\u0000", "\u0007", '"unmatched']) assert.ok(joined.includes(ch), `${wire} carries ${JSON.stringify(ch)}`);
    assert.ok(hasTerminal(wire, body), wire);
  }
});

test("passthrough: method, path, headers and a 512 KiB binary body go and come back byte-exact", async () => {
  const blob = Buffer.alloc(512 * 1024);
  for (let i = 0; i < blob.length; i++) blob[i] = (i * 131 + 7) & 0xff; // NUL, invalid UTF-8, everything
  const up = await standin((req, body) => ({ status: 200, headers: { "content-type": "application/octet-stream", "x-up": "1" }, body: Buffer.concat([Buffer.from([0xff, 0xfe, 0x00]), body]) }));
  const proxy = await startFaultProxy({ upstream: up.url });
  try {
    const r = await call(proxy.url, { path: "/v1/messages?x=1", body: blob, headers: { "x-api-key": "k-test", "content-type": "application/octet-stream" } });
    assert.equal(r.status, 200);
    assert.equal(r.headers["x-up"], "1");
    assert.ok(r.body.equals(Buffer.concat([Buffer.from([0xff, 0xfe, 0x00]), blob])), "byte-exact");
    assert.equal(up.got[0].url, "/v1/messages?x=1");
    assert.equal(up.got[0].headers["x-api-key"], "k-test");
    assert.ok(up.got[0].body.equals(blob));
    assert.equal(proxy.stats.passed, 1);
    assert.equal(proxy.seen[0].fault, null);
  } finally {
    await proxy.close();
    await up.close();
  }
});

test("splitAddress: the origin for the proxy, the path for the account, a trailing slash trimmed", () => {
  assert.deepEqual(splitAddress("https://api.openai.com/v1"), { upstream: "https://api.openai.com", path: "/v1" });
  assert.deepEqual(splitAddress("https://api.openai.com/v1/"), { upstream: "https://api.openai.com", path: "/v1" });
  assert.deepEqual(splitAddress("https://api.anthropic.com"), { upstream: "https://api.anthropic.com", path: "" });
  assert.deepEqual(splitAddress("http://127.0.0.1:8080/base/v1beta"), { upstream: "http://127.0.0.1:8080", path: "/base/v1beta" });
  assert.equal(proxiedAddress("http://127.0.0.1:9/", "/v1"), "http://127.0.0.1:9/v1");
  assert.equal(proxiedAddress("http://127.0.0.1:9", ""), "http://127.0.0.1:9");
});

test("an account at https://api.openai.com/v1 behind the proxy: /v1/responses goes on to /v1/responses, never /v1/v1/responses", async () => {
  const up = await standin();
  // The same split, with the stand-in in place of api.openai.com.
  const route = splitAddress(`${up.url}/v1`);
  assert.equal(route.upstream, up.url);
  const proxy = await startFaultProxy({ upstream: route.upstream });
  // What the gateway sends the proxy: the account's address and the caller's
  // /v1/responses, the shared /v1 folded (gateway/src/subscription.rs).
  const account = new URL(proxiedAddress(proxy.url, route.path));
  assert.equal(account.pathname, "/v1");
  const wrong = await startFaultProxy({ upstream: `${up.url}/v1` });
  try {
    await call(proxy.url, { path: "/v1/responses", body: '{"model":"gpt","input":"hi"}' });
    assert.equal(up.got[0].url, "/v1/responses");
    // Starting the proxy on the whole address is what doubled the prefix.
    await call(wrong.url, { path: "/v1/responses", body: '{"model":"gpt","input":"hi"}' });
    assert.equal(up.got[1].url, "/v1/v1/responses");
  } finally {
    await proxy.close();
    await wrong.close();
    await up.close();
  }
});

test("an unknown fault kind is refused when the script is given, never inside a request", async () => {
  const up = await standin();
  await assert.rejects(startFaultProxy({ upstream: up.url, script: ["nope"] }), /unknown fault nope/);
  const proxy = await startFaultProxy({ upstream: up.url });
  try {
    assert.throws(() => proxy.setScript([{ kind: "usageLimit429" }, { kind: "notAFault" }]), /unknown fault notAFault/);
    // A known kind with an option it would refuse: refused here too, not passed through at request time.
    assert.throws(() => proxy.setScript([{ kind: "usageLimit429", retryAfterStyle: "bogus" }]), /unknown retry-after style bogus/);
    assert.throws(() => proxy.setScript({ kind: "overload503", wire: "chat", retryAfterStyle: "bogus" }), /unknown retry-after style bogus/);
    assert.throws(() => checkStep({ kind: "usageLimit429", retryAfterStyle: "bogus" }), /unknown retry-after style bogus/);
    // A misspelled wire, or a count that is not a whole number >= 1: refused when the script is given.
    assert.throws(() => proxy.setScript([{ kind: "empty200", wire: "anthropic" }]), /unknown wire anthropic/);
    assert.throws(() => checkStep({ kind: "empty200", wire: "anthropic" }), /unknown wire anthropic/);
    for (const count of ["three", 0, -1, 1.5]) {
      assert.throws(() => proxy.setScript([{ kind: "empty200", count }]), /count must be a whole number >= 1/, String(count));
      assert.throws(() => checkStep({ kind: "empty200", count }), /count must be a whole number >= 1/, String(count));
    }
    assert.equal(checkStep({ kind: "empty200", wire: "gemini", count: 3 }).count, 3);
    // Good options still pass.
    proxy.setScript([{ kind: "usageLimit429", retryAfterStyle: "http-date", retryAfter: 2 }]);
    proxy.setScript([]);
    // A function script that names an unknown kind: that request passes through, the proxy stays up.
    proxy.setScript(() => ({ kind: "alsoNotAFault" }));
    const r = await call(proxy.url);
    assert.equal(r.status, 200);
    assert.equal(proxy.seen.at(-1).fault, null);
    proxy.setScript([]);
    assert.equal((await call(proxy.url)).status, 200);
    // A refused list script leaves the function script in force untouched.
    proxy.setScript(() => ({ kind: "emptyCompletion502" }));
    assert.throws(() => proxy.setScript([{ kind: "empty200", count: 0 }]), /count must be/);
    assert.throws(() => proxy.setScript([{ kind: "notAFault" }]), /unknown fault notAFault/);
    assert.equal((await call(proxy.url)).status, 502);
    assert.equal(proxy.seen.at(-1).fault, "emptyCompletion502");
    proxy.setScript([]);
    assert.equal((await call(proxy.url)).status, 200);
  } finally {
    await proxy.close();
    await up.close();
  }
});

test("an upstream path prefix is kept, and an upstream nobody answers at is a 502 from the proxy", async () => {
  const up = await standin();
  const proxy = await startFaultProxy({ upstream: `${up.url}/base/` });
  const dead = await startFaultProxy({ upstream: "http://127.0.0.1:1" });
  try {
    await call(proxy.url, { path: "/v1/messages" });
    assert.equal(up.got[0].url, "/base/v1/messages");
    const r = await call(dead.url);
    assert.equal(r.status, 502);
    assert.match(r.body.toString(), /fault-proxy: upstream/);
  } finally {
    await proxy.close();
    await dead.close();
    await up.close();
  }
});

test("each error fault reaches the caller over the wire, then requests pass through", async () => {
  const up = await standin();
  try {
    for (const wire of WIRES) {
      const proxy = await startFaultProxy({ upstream: up.url, script: ["usageLimit429", "overload503", "emptyCompletion502", "unknownToken401", "invalidToolCalls400", "invalidArgument400", "contextLimit400"] });
      try {
        const statuses = [];
        for (let i = 0; i < 8; i++) statuses.push((await call(proxy.url, { path: PATHS[wire] })).status);
        assert.deepEqual(statuses, [429, 503, 502, 401, 400, 400, 400, 200], wire);
        assert.equal(proxy.stats.faulted, 7);
        assert.deepEqual(proxy.seen.map((s) => s.wire), Array(8).fill(wire));
      } finally {
        await proxy.close();
      }
    }
  } finally {
    await up.close();
  }
});

test("a non-model request passes through a waiting script; a step with `any` takes it", async () => {
  const up = await standin();
  const proxy = await startFaultProxy({ upstream: up.url, script: ["overload503"] });
  try {
    assert.equal((await call(proxy.url, { method: "GET", path: "/v1/models", body: "" })).status, 200);
    assert.equal(proxy.pending().length, 1);
    assert.equal((await call(proxy.url)).status, 503);
    proxy.setScript([{ kind: "overload503", any: true }]);
    assert.equal((await call(proxy.url, { method: "GET", path: "/v1/models", body: "" })).status, 503);
  } finally {
    await proxy.close();
    await up.close();
  }
});

test("count makes a burst; wire-matched steps wait for their wire; a function script sees every request", async () => {
  const up = await standin();
  const proxy = await startFaultProxy({ upstream: up.url, script: [{ kind: "overload503", count: 3 }, { kind: "invalidArgument400", wire: "gemini" }] });
  try {
    const s = [];
    for (let i = 0; i < 4; i++) s.push((await call(proxy.url)).status);
    assert.deepEqual(s, [503, 503, 503, 200]);
    assert.equal((await call(proxy.url, { path: PATHS.gemini })).status, 400);
    assert.equal((await call(proxy.url, { path: PATHS.gemini })).status, 200);
    const asked = [];
    proxy.setScript((req, n) => {
      asked.push([n, req.wire, req.method]);
      return n % 2 === 0 ? "unknownToken401" : null;
    });
    assert.equal((await call(proxy.url)).status, 401); // n = 6
    assert.equal((await call(proxy.url)).status, 200); // n = 7
    assert.deepEqual(asked, [[6, "messages", "POST"], [7, "messages", "POST"]]);
    assert.deepEqual(proxy.seen.map((x) => x.n), [0, 1, 2, 3, 4, 5, 6, 7]);
  } finally {
    await proxy.close();
    await up.close();
  }
});

test("truncatedSse: deltas arrive, then the socket ends with no terminal event", async () => {
  const up = await standin();
  try {
    for (const wire of WIRES) {
      const proxy = await startFaultProxy({ upstream: up.url, script: ["truncatedSse"] });
      try {
        const r = await call(proxy.url, { path: PATHS[wire] });
        assert.equal(r.status, 200);
        const body = r.body.toString();
        assert.deepEqual(textDeltas(wire, body), ["Partial ", "answer ", "text"], wire);
        assert.equal(hasTerminal(wire, body), false, `${wire} has no terminal event`);
        assert.equal(r.ended, false, `${wire}: the stream did not end properly`);
      } finally {
        await proxy.close();
      }
    }
  } finally {
    await up.close();
  }
});

test("stalledStream: silence for its time, then cut (or resumed to a proper end)", async () => {
  const up = await standin();
  const proxy = await startFaultProxy({ upstream: up.url, script: [{ kind: "stalledStream", ms: HOLD_MS }, { kind: "stalledStream", ms: HOLD_MS, resume: true }] });
  try {
    const cut = await call(proxy.url);
    const lastDelta = Math.max(...cut.pieces.map((p) => p.ms));
    // The silence came after the deltas, and lasted: judged relative to them.
    assert.ok(cut.ms - lastDelta >= HOLD_FLOOR_MS, `silent ${cut.ms - lastDelta} ms after the last delta (at ${lastDelta} ms)`);
    assert.equal(hasTerminal("messages", cut.body.toString()), false);
    assert.equal(cut.ended, false);
    const resumed = await call(proxy.url);
    assert.ok(resumed.ms >= HOLD_FLOOR_MS, `${resumed.ms}`);
    assert.ok(hasTerminal("messages", resumed.body.toString()));
    assert.equal(resumed.ended, true);
  } finally {
    await proxy.close();
    await up.close();
  }
});

test("stalledStream forever: held until the caller leaves, and the proxy notices", async () => {
  const up = await standin();
  const proxy = await startFaultProxy({ upstream: up.url, script: ["stalledStream"] });
  try {
    const r = await call(proxy.url, { abortAfterMs: 250 });
    assert.ok(r.ms >= 240 && r.ms < 2_000, `${r.ms}`);
    assert.deepEqual(textDeltas("messages", r.body.toString()), ["Partial ", "answer ", "text"]);
  } finally {
    const t0 = Date.now();
    await proxy.close();
    assert.ok(Date.now() - t0 < 1_000, "close does not wait out a held stream");
    await up.close();
  }
});

test("trailingSilence: every text delta at once, the terminal event only after the hold", async () => {
  const up = await standin();
  try {
    for (const wire of WIRES) {
      const proxy = await startFaultProxy({ upstream: up.url, script: [{ kind: "trailingSilence", ms: HOLD_MS }] });
      try {
        const r = await call(proxy.url, { path: PATHS[wire] });
        const texts = textDeltas(wire, r.body.toString());
        assert.deepEqual(texts, ["Partial ", "answer ", "text"], wire);
        assert.ok(hasTerminal(wire, r.body.toString()), wire);
        assert.equal(r.ended, true);
        // The terminal event came at least the hold after the last text.
        const textAt = firstAt(r.pieces, (b) => textDeltas(wire, b).length === 3);
        const terminalAt = firstAt(r.pieces, (b) => hasTerminal(wire, b));
        assert.ok(terminalAt - textAt >= HOLD_FLOOR_MS, `${wire}: terminal ${terminalAt} ms, text ${textAt} ms`);
      } finally {
        await proxy.close();
      }
    }
  } finally {
    await up.close();
  }
});

/** When the body read so far first met `pred`, in ms from the request. */
function firstAt(pieces, pred) {
  let body = "";
  for (const p of pieces) {
    body += p.c.toString();
    if (pred(body)) return p.ms;
  }
  return Infinity;
}

test("refusal200 and largeBody over the wire, gemini v1internal wrapped", async () => {
  const up = await standin();
  const proxy = await startFaultProxy({ upstream: up.url, script: ["refusal200", { kind: "largeBody", bytes: 300 * 1024 }, "refusal200"] });
  try {
    const refusal = await call(proxy.url);
    assert.equal(refusal.status, 200);
    assert.deepEqual(textDeltas("messages", refusal.body.toString()), []);
    assert.match(refusal.body.toString(), /"stop_reason":"refusal"/);
    const large = await call(proxy.url, { path: PATHS.chat });
    const joined = textDeltas("chat", large.body.toString()).join("");
    assert.ok(Buffer.byteLength(joined) >= 300 * 1024);
    assert.ok(joined.includes("🧪") && joined.includes("\u0000"));
    const wrapped = await call(proxy.url, { path: "/v1internal:streamGenerateContent?alt=sse" });
    assert.match(wrapped.body.toString(), /data: \{"response":\{"candidates"/);
  } finally {
    await proxy.close();
    await up.close();
  }
});

test("every fault kind is known and has a shape on every wire", () => {
  for (const kind of FAULT_KINDS) for (const wire of WIRES) faultResponse(kind, wire);
});

test("close() leaves no handle behind", async () => {
  const up = await standin();
  const before = process.getActiveResourcesInfo().filter((r) => r !== "TTYWrap").length;
  const proxy = await startFaultProxy({ upstream: up.url, script: [{ kind: "trailingSilence", ms: 60_000 }] });
  const pending = call(proxy.url);
  await new Promise((r) => setTimeout(r, 100));
  await proxy.close();
  await pending;
  await new Promise((r) => setTimeout(r, 50));
  const after = process.getActiveResourcesInfo().filter((r) => r !== "TTYWrap").length;
  assert.ok(after <= before, `resources ${before} -> ${after}: ${process.getActiveResourcesInfo().join(", ")}`);
  await up.close();
});

// ---------------------------------------------------------------- SSE framing

test("parseSse follows the spec: blank-line events, comments, one leading space, data lines joined with \\n, CRLF", () => {
  const ev = parseSse('event: a\ndata: {"x":\ndata:  1}\n\n: ping\n\ndata:plain\r\n\r\nid: 7\ndata: last\n\nevent: nodata\n\ndata: unterminated');
  assert.deepEqual(ev.map((e) => [e.event, e.data, e.id]), [
    ["a", '{"x":\n 1}', null],
    ["message", "plain", null],
    ["message", "last", "7"],
  ]);
  assert.equal(ev.comments, 1);
  assert.deepEqual(JSON.parse(ev[0].data), { x: 1 });
});

test("splitDataFrames: every event spans several data: lines and still parses back, on every wire", () => {
  for (const wire of WIRES) {
    const body = faultResponse("splitDataFrames", wire).chunks.join("");
    const multi = body.split("\n\n").filter((b) => (b.match(/^data: /gm) ?? []).length > 1);
    assert.ok(multi.length >= 2, `${wire}: events split over several data lines`);
    for (const e of parseSse(body)) if (e.data !== "[DONE]") JSON.parse(e.data);
    assert.deepEqual(textDeltas(wire, body), ["Partial ", "answer ", "text"], wire);
    assert.ok(hasTerminal(wire, body), wire);
  }
});

test("prematureEof: a proper end, the text, and no terminal event, on every wire", () => {
  const missing = { messages: /event: message_stop/, responses: /response\.completed/, chat: /\[DONE\]/, gemini: /"finishReason"/ };
  for (const wire of WIRES) {
    const f = faultResponse("prematureEof", wire);
    const body = f.chunks.join("");
    assert.equal(f.end, "end");
    assert.doesNotMatch(body, missing[wire], wire);
    assert.equal(hasTerminal(wire, body), false, wire);
    assert.deepEqual(textDeltas(wire, body), ["Partial ", "answer ", "text"], wire);
  }
  // The finish itself stays where it is not the terminal: messages keeps message_delta, chat its finish_reason.
  assert.match(faultResponse("prematureEof", "messages").chunks.join(""), /"stop_reason":"end_turn"/);
  assert.match(faultResponse("prematureEof", "chat").chunks.join(""), /"finish_reason":"stop"/);
});

test("empty200 is a 200 stream with zero events; refusal200 is its contrast with events but no text", () => {
  for (const wire of WIRES) {
    const empty = faultResponse("empty200", wire);
    assert.equal(empty.status, 200);
    assert.equal(parseSse(empty.chunks.join("")).length, 0);
    assert.ok(parseSse(faultResponse("refusal200", wire).chunks.join("")).length >= 1);
  }
});

test("orphanToolUse and foreignThoughtSignature: a whole tool call and nothing to answer it; the gemini part carries another session's signature", () => {
  const m = parseSse(faultResponse("orphanToolUse", "messages").chunks.join(""));
  assert.ok(m.some((e) => /"type":"tool_use"/.test(e.data) && /toolu_orphan_01/.test(e.data)));
  assert.match(m.at(-2).data, /"stop_reason":"tool_use"/);
  assert.equal(m.at(-1).event, "message_stop");
  assert.match(faultResponse("orphanToolUse", "chat").chunks.join(""), /"finish_reason":"tool_calls"/);
  assert.match(faultResponse("orphanToolUse", "responses").chunks.join(""), /"type":"function_call"/);
  const g = parseSse(faultResponse("foreignThoughtSignature", "gemini").chunks.join(""));
  const part = JSON.parse(g[0].data).candidates[0].content.parts[0];
  assert.equal(part.thoughtSignature, FOREIGN_THOUGHT_SIGNATURE);
  assert.equal(part.functionCall.name, "run_shell_command");
  const wrapped = parseSse(faultResponse("foreignThoughtSignature", "gemini", { wrapped: true }).chunks.join(""));
  assert.equal(JSON.parse(wrapped[0].data).response.candidates[0].content.parts[0].thoughtSignature, FOREIGN_THOUGHT_SIGNATURE);
  assert.match(faultResponse("foreignThoughtSignature", "messages").chunks.join(""), new RegExp(FOREIGN_THOUGHT_SIGNATURE));
  for (const wire of WIRES) assert.deepEqual(textDeltas(wire, faultResponse("orphanToolUse", wire).chunks.join("")), [], wire);
});

test("invalidToolCallHistory400, invalidWordRateLimit, longReset429 and codexChatgptModel400 bodies", () => {
  for (const wire of WIRES) {
    const h = faultResponse("invalidToolCallHistory400", wire);
    assert.equal(h.status, 400);
    assert.equal(JSON.parse(h.chunks[0]).error.message, INVALID_TOOL_CALL_HISTORY);
    for (const status of [429, 503]) {
      const r = faultResponse("invalidWordRateLimit", wire, { status });
      assert.equal(r.status, status);
      assert.match(JSON.parse(r.chunks[0]).error.message, /\binvalid\b/);
      assert.equal(JSON.parse(r.chunks[0]).error.message, INVALID_WORD_RATE_LIMIT);
    }
    const long = faultResponse("longReset429", wire);
    assert.equal(long.headers["retry-after"], "900");
    assert.ok(Number(long.headers["x-ratelimit-reset"]) > Date.now() / 1000 + 300);
    assert.equal(long.headers["anthropic-ratelimit-unified-reset"], long.headers["x-ratelimit-reset"]);
    const c = faultResponse("codexChatgptModel400", wire);
    assert.equal(c.status, 400);
    assert.deepEqual(JSON.parse(c.chunks[0]), { detail: "The 'gpt-6.1-terra' model is not supported when using Codex with a ChatGPT account." });
  }
  assert.equal(codexChatgptModelDetail("gpt-x"), "The 'gpt-x' model is not supported when using Codex with a ChatGPT account.");
});

test("parseRetryAfter reads delta seconds, an HTTP-date and an ISO-8601 time; refuses the rest", () => {
  const now = Date.parse("2026-12-10T12:00:00Z");
  assert.equal(parseRetryAfter("30", now), 30_000);
  assert.equal(parseRetryAfter(" 1.5 ", now), 1_500);
  assert.equal(parseRetryAfter("900", now), 900_000);
  assert.equal(parseRetryAfter("Thu, 10 Dec 2026 12:00:45 GMT", now), 45_000);
  assert.equal(parseRetryAfter("2026-12-10T12:01:00Z", now), 60_000);
  assert.equal(parseRetryAfter("2026-12-10T12:01:00.000+00:00", now), 60_000);
  assert.equal(parseRetryAfter("Thu, 10 Dec 2026 11:00:00 GMT", now), 0, "a date in the past is now");
  for (const bad of ["-3", "soon", "", null, "10s", "1e3"]) assert.equal(parseRetryAfter(bad, now), null, String(bad));
});

test("retry-after styles on 429 and 503, each read back to the wait it means", () => {
  const now = Date.now();
  for (const kind of ["usageLimit429", "overload503"]) {
    for (const style of RETRY_AFTER_STYLES) {
      const f = faultResponse(kind, "messages", { retryAfterStyle: style, retryAfter: 120 });
      const ms = parseRetryAfter(f.headers["retry-after"], now);
      const want = style === "long" ? 900_000 : 120_000;
      assert.ok(ms !== null && Math.abs(ms - want) <= 2_000, `${kind} ${style}: ${f.headers["retry-after"]} -> ${ms}`);
    }
  }
  assert.match(retryAfterHeaders("http-date", 1)["retry-after"], / GMT$/);
  assert.match(retryAfterHeaders("iso", 1)["retry-after"], /Z$/);
  assert.throws(() => retryAfterHeaders("weeks"), /unknown retry-after style/);
  // GAP: the gateway's `pick::retry_after` (pill/crates/gateway/src/pick.rs) reads delta seconds and an
  // HTTP-date but not an ISO-8601 time, and `limit_hint` reads `x-ratelimit-reset` but not
  // `anthropic-ratelimit-unified-reset`: the `iso` style and the unified header are vectors it does not
  // parse today. This test proves only that the proxy sends them well-formed.
});

// ------------------------------------------------------------- over the wire

test("keepaliveZombie: comments every everyMs, never one event, past a stall timeout that counts bytes", async () => {
  const up = await standin();
  try {
    for (const wire of WIRES) {
      const proxy = await startFaultProxy({ upstream: up.url, script: [{ kind: "keepaliveZombie", everyMs: 50, ms: 400 }] });
      try {
        const r = await call(proxy.url, { path: PATHS[wire] });
        const body = r.body.toString();
        const parsed = parseSse(body);
        assert.equal(r.status, 200);
        assert.equal(parsed.length, 0, `${wire}: no event at all`);
        assert.ok(parsed.comments >= 3, `${wire}: ${parsed.comments} pings`);
        assert.ok(r.ms >= 380, `${wire}: kept busy ${r.ms} ms`);
        // A watchdog that resets on any byte never fires here: the pings keep every gap far under a stall timeout of seconds.
        const gaps = r.pieces.slice(1).map((p, i) => p.ms - r.pieces[i].ms);
        assert.ok(Math.max(0, ...gaps) < 1_000, `${wire}: gaps ${gaps}`);
        assert.equal(r.ended, false, "cut at the end, never a proper end");
      } finally {
        await proxy.close();
      }
    }
  } finally {
    await up.close();
  }
  // GAP: the gateway's silence watchdog (`carry` in pill/crates/gateway/src/relay.rs) counts any bytes
  // in, so a comment-only stream is never `provider_silent`; only the request's hard deadline ends it.
});

test("keepaliveZombie forever: held until the caller leaves, close() ends it at once", async () => {
  const up = await standin();
  const proxy = await startFaultProxy({ upstream: up.url, script: [{ kind: "keepaliveZombie", everyMs: 30 }] });
  const r = await call(proxy.url, { abortAfterMs: 200 });
  assert.ok(parseSse(r.body.toString()).comments >= 3);
  const t0 = Date.now();
  await proxy.close();
  assert.ok(Date.now() - t0 < 1_000);
  await up.close();
});

test("stalledToolCall: a tool call opened, then silence, then cut; never a finished call", async () => {
  const up = await standin();
  try {
    for (const wire of WIRES) {
      const proxy = await startFaultProxy({ upstream: up.url, script: [{ kind: "stalledToolCall", ms: 250 }] });
      try {
        const r = await call(proxy.url, { path: PATHS[wire] });
        const body = r.body.toString();
        assert.match(body, /tool_use|function_call|tool_calls|functionCall/, wire);
        assert.equal(hasTerminal(wire, body), false, wire);
        assert.doesNotMatch(body, /"stop_reason":"tool_use"|"finish_reason":"tool_calls"|response\.output_item\.done/, wire);
        assert.ok(r.ms >= 230, `${wire}: ${r.ms}`);
        assert.equal(r.ended, false);
      } finally {
        await proxy.close();
      }
    }
  } finally {
    await up.close();
  }
});

test("postFinishSilence: the finish arrives with the text, the last chunk only after the hold, on every wire", async () => {
  const finish = { messages: /"stop_reason":"end_turn"/, responses: /response\.output_text\.done/, chat: /"finish_reason":"stop"/, gemini: /"finishReason":"STOP"/ };
  const last = { messages: /event: message_stop/, responses: /response\.completed/, chat: /\[DONE\]/, gemini: /usageMetadata/ };
  const up = await standin();
  try {
    for (const wire of WIRES) {
      const proxy = await startFaultProxy({ upstream: up.url, script: [{ kind: "postFinishSilence", ms: HOLD_MS }] });
      try {
        const r = await call(proxy.url, { path: PATHS[wire] });
        const finishAt = firstAt(r.pieces, (b) => finish[wire].test(b) && textDeltas(wire, b).length === 3);
        const lastAt = firstAt(r.pieces, (b) => last[wire].test(b));
        assert.ok(lastAt - finishAt >= HOLD_FLOOR_MS, `${wire}: finish ${finishAt} ms, last chunk ${lastAt} ms`);
        assert.equal(r.ended, true);
      } finally {
        await proxy.close();
      }
    }
  } finally {
    await up.close();
  }
});

test("empty200, prematureEof and splitDataFrames over the wire", async () => {
  const up = await standin();
  const proxy = await startFaultProxy({ upstream: up.url, script: ["empty200", "prematureEof", "splitDataFrames"] });
  try {
    const empty = await call(proxy.url, { path: PATHS.chat });
    assert.equal(empty.status, 200);
    assert.equal(empty.body.length, 0);
    assert.equal(empty.ended, true);
    const eof = await call(proxy.url, { path: PATHS.chat });
    assert.equal(eof.ended, true, "a proper end of the connection");
    assert.equal(hasTerminal("chat", eof.body.toString()), false, "but no [DONE]");
    const split = await call(proxy.url, { path: PATHS.responses });
    assert.deepEqual(textDeltas("responses", split.body.toString()), ["Partial ", "answer ", "text"]);
  } finally {
    await proxy.close();
    await up.close();
  }
});
