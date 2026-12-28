// A turn that failed, as a thread reads it (thread/blocks.ts): its end's error kept on the part that closed it (never
// on an earlier part a steer ended, never twice), and the notice AgentTurn draws from it (`turnFailure`): a line that
// it failed, why in a line with no ids, the error as it came behind Details when the line does not say all of it, and
// never an empty notice, whether the turn said nothing before it failed or said something first.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SYNC_FRAMES, load } from "./ts.mjs";

const { read, turnFailure, runningAbove, safeGoogleVerificationHref, safeGoogleVerificationActionHref } = await load("thread/blocks", SYNC_FRAMES);
const { failureNews } = await load("thread/failureNews", SYNC_FRAMES);

const start = (seq) => ({ seq, at: seq, block: 0, turn: { mark: "started", harness: "claude-code", model: "claude-opus-5-5" } });
const ended = (seq, mark) => ({ seq, at: seq, block: 0, turn: { mark: "ended", ...mark } });
const words = (seq, text) => ({ seq, at: seq, block: seq, entry: { kind: "text", text } });
const msg = (seq, text) => ({ seq, at: seq, block: seq, entry: { kind: "message", text, from: { kind: "member", member: "mem" }, mentions: [] } });
const ags = (pieces) => read(pieces).filter((t) => t.kind === "ag");

test("a turn that fails before it says anything keeps how it ended and why, with no blocks", () => {
  const [t] = ags([msg(1, "go"), start(2), ended(3, { outcome: "failed", error: "  gateway 503 no_room: no capacity right now  " })]);
  assert.deepEqual([t.live, t.how, t.error, t.blocks], [false, "failed", "gateway 503 no_room: no capacity right now", []]);
  assert.equal(runningAbove(t), null);
});

test("a failed turn whose end says no error, or only spaces, keeps none", () => {
  for (const mark of [{ outcome: "failed" }, { outcome: "failed", error: "" }, { outcome: "failed", error: "   \n " }, { outcome: "failed", error: null }]) {
    const [t] = ags([start(1), ended(2, mark)]);
    assert.deepEqual([t.how, t.error], ["failed", null], JSON.stringify(mark));
  }
});

test("the outcome alone says how a turn went: an end's `how` is not read for it", () => {
  // The wire always sends `outcome`; the one end with `how: "failed"` and another outcome is a lost turn.
  assert.equal(ags([start(1), ended(2, { outcome: "interrupted", how: "failed", error: "lost" })])[0].how, "interrupted");
  assert.equal(turnFailure(ags([start(1), ended(2, { outcome: "interrupted", how: "failed", error: "lost" })])[0]), null);
  assert.equal(ags([start(1), ended(2, { outcome: "failed", how: "cut" })])[0].how, "failed");
  assert.equal(ags([start(1), ended(2, { how: "failed", error: "x" })])[0].how, null);
});

test("a completed turn has no error, and a running one none yet", () => {
  const [done] = ags([start(1), words(2, "All done."), ended(3, { outcome: "completed" })]);
  assert.deepEqual([done.how, done.error], ["completed", null]);
  const [live] = ags([start(1), words(2, "Working")]);
  assert.deepEqual([live.live, live.how, live.error], [true, null, null]);
  assert.equal(turnFailure(done), null);
  assert.equal(turnFailure(live), null);
});

test("a steered turn that fails: the error is on the part that closed it, never on the part before the steer", () => {
  // Said something after the steer, then failed: the second part holds it.
  let ts = ags([start(1), words(2, "Looking."), msg(3, "also X"), words(4, "On X."), ended(5, { outcome: "failed", error: "model overloaded" })]);
  assert.equal(ts.length, 2);
  assert.deepEqual([ts[0].how, ts[0].error, ts[0].live], [null, null, false]);
  assert.deepEqual([ts[1].how, ts[1].error], ["failed", "model overloaded"]);
  assert.equal(ts[1].head, ts[0].key, "the same turn");
  assert.equal(ts.filter((t) => t.error).length, 1, "said once");

  // Nothing said after the steer: the last part closes the turn and holds it, once.
  ts = ags([start(1), words(2, "Looking."), msg(3, "also X"), ended(4, { outcome: "failed", error: "model overloaded" })]);
  assert.equal(ts.length, 1);
  assert.deepEqual([ts[0].how, ts[0].error, ts[0].end], ["failed", "model overloaded", 2]);

  // Two steers, then a failure: only the last part holds it.
  ts = ags([start(1), words(2, "A"), msg(3, "s1"), words(4, "B"), msg(5, "s2"), words(6, "C"), ended(7, { outcome: "failed", error: "boom" })]);
  assert.deepEqual(ts.map((t) => t.error), [null, null, "boom"]);
});

test("the next turn after a failed one starts clean", () => {
  const ts = ags([start(1), ended(2, { outcome: "failed", error: "boom" }), msg(3, "again"), start(4), words(5, "OK"), ended(6, { outcome: "completed" })]);
  assert.deepEqual(ts.map((t) => [t.how, t.error]), [["failed", "boom"], ["completed", null]]);
});

test("the notice: a line, why, and nothing behind Details when the line says it all", () => {
  const [t] = ags([start(1), ended(2, { outcome: "failed", error: "The model is overloaded. Try again soon." })]);
  assert.deepEqual(turnFailure(t), { head: "Turn failed", reason: "The model is overloaded. Try again soon.", detail: "" });
});

test("the notice with no error says whether the turn replied first, and is never empty", () => {
  const [bare] = ags([start(1), ended(2, { outcome: "failed" })]);
  assert.deepEqual(turnFailure(bare), { head: "Turn failed before replying", reason: "", detail: "" });
  const [said] = ags([start(1), words(2, "Half an answer"), ended(3, { outcome: "failed" })]);
  assert.deepEqual(turnFailure(said), { head: "Turn failed before it finished", reason: "", detail: "" });
  assert.equal(said.blocks.length, 1, "what it said before it failed stays");
});

test("a long, many-line or JSON error: its message in a line, the whole behind Details, laid out", () => {
  const json = JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded", request_id: "req_011CXabc" } });
  const [a] = ags([start(1), ended(2, { outcome: "failed", error: `API Error: 529 ${json}` })]);
  const fa = turnFailure(a);
  assert.equal(fa.head, "Turn failed");
  assert.equal(fa.reason, "API Error: 529: Overloaded");
  assert.equal(fa.detail, `API Error: 529 ${json}`);

  const [b] = ags([start(1), ended(2, { outcome: "failed", error: json })]);
  const fb = turnFailure(b);
  assert.equal(fb.reason, "Overloaded");
  assert.equal(fb.detail, JSON.stringify(JSON.parse(json), null, 2), "laid out");

  const stack = "connection refused\n    at connect (net.js:10:5)\n    at main (index.js:2:1)";
  const [c] = ags([start(1), ended(2, { outcome: "failed", error: stack })]);
  assert.deepEqual(turnFailure(c), { head: "Turn failed", reason: "connection refused", detail: stack });

  // A body that is a list of errors: its first says why.
  const list = JSON.stringify([{ error: { code: 503, message: "The service is currently unavailable.", status: "UNAVAILABLE" } }]);
  const [e] = ags([start(1), ended(2, { outcome: "failed", error: `Gemini 503 ${list}` })]);
  const fe = turnFailure(e);
  assert.equal(fe.reason, "Gemini 503: The service is currently unavailable.");
  assert.equal(fe.detail, `Gemini 503 ${list}`);
  const [e2] = ags([start(1), ended(2, { outcome: "failed", error: list })]);
  assert.equal(turnFailure(e2).reason, "The service is currently unavailable.");
  assert.equal(turnFailure(e2).detail, JSON.stringify(JSON.parse(list), null, 2));

  // Brackets that are not the JSON, before it or after it: never read as it, never raw JSON in the line.
  const inner = JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } });
  for (const [raw, want] of [
    [`[pill-router] upstream 529: ${inner}`, "[pill-router] upstream 529: Overloaded"],
    [`API Error: 529 ${inner} [attempt 3/3]`, "API Error: 529: Overloaded"],
    [`2026-12-10T09:00:00Z [ERROR] request failed: ${inner}`, "2026-12-10T09:00:00Z [ERROR] request failed: Overloaded"],
    [`{not json} then ${inner}`, "{not json} then: Overloaded"],
    [`retry [1/3] ${JSON.stringify({ error: { message: "Bad gateway [upstream]" } })} [done]`, "retry [1/3]: Bad gateway [upstream]"],
  ]) {
    const [t] = ags([start(1), ended(2, { outcome: "failed", error: raw })]);
    const f = turnFailure(t);
    assert.equal(f.reason, want, raw);
    assert.doesNotMatch(f.reason, /[{}"]{2}|"type"/, `no raw JSON in the line: ${raw}`);
    assert.equal(f.detail, raw);
  }
  // Brackets that parse but are no body (an index, a code, a job number, empty ones) are words: the line stays whole.
  // The first two are the engine's own Gemini errors (crates/proto/src/agent.rs).
  for (const raw of [
    "Request contains an invalid argument. GenerateContentRequest.contents[4].parts: must not be empty",
    "INVALID_ARGUMENT: * GenerateContentRequest.tools[0].function_declarations[3]: Request contains an invalid argument",
    "HTTP [503] Service Unavailable",
    "[1] Killed",
  ]) {
    const [t] = ags([start(1), ended(2, { outcome: "failed", error: raw })]);
    assert.deepEqual(turnFailure(t), { head: "Turn failed", reason: raw, detail: "" }, raw);
  }
  // JSON that says nothing is never the line: the words before it are.
  const [quiet] = ags([start(1), ended(2, { outcome: "failed", error: `upstream 502 ${JSON.stringify({ retry_after_ms: 3000, tried: ["a", "b"] })}` })]);
  assert.equal(turnFailure(quiet).reason, "upstream 502");
  const [bare] = ags([start(1), ended(2, { outcome: "failed", error: JSON.stringify({ retry_after_ms: 3000 }) })]);
  assert.deepEqual([turnFailure(bare).head, turnFailure(bare).reason], ["Turn failed before replying", ""]);

  const long = "x".repeat(400);
  const [d] = ags([start(1), ended(2, { outcome: "failed", error: long })]);
  const fd = turnFailure(d);
  assert.equal(fd.reason.length, 160);
  assert.ok(fd.reason.endsWith("…"));
  assert.equal(fd.detail, long);
});

test("JSON cut off, nested, quiet or out of the way never stands raw in the line; the whole stays behind Details", () => {
  const fail = (raw) => turnFailure(ags([start(1), ended(2, { outcome: "failed", error: raw })])[0]);
  const inner = JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } });
  const RAW_JSON = /\{\s*["']|\[\s*\{|"\w+"\s*:/;

  // A JSON stderr line the engine clipped (700 a line, 1400 of tail: crates/harness/src/lib.rs `crash_message`): the
  // words before it, else the plain head.
  for (const [raw, reason] of [
    ['opencode exited unexpectedly (exit status: 1): {"type":"error","error":{"type":"', "opencode exited unexpectedly (exit status: 1)"],
    ['opencode exited unexpectedly (exit status: 1): first line\n{"type":"error","error":{"type":"overl', "opencode exited unexpectedly (exit status: 1): first line"],
    ['upstream 502 [{"code":1,"message":"Ov', "upstream 502"],
    ["Error: {'error': {'message': 'Overloaded'}}", "Error"],
  ]) {
    const f = fail(raw);
    assert.deepEqual(f, { head: "Turn failed", reason, detail: raw }, raw);
    assert.doesNotMatch(f.reason, RAW_JSON, raw);
  }
  for (const raw of ['{"type":"error","error":{"type":"overloaded_err', '[{"error":{"code":503,"mess', '{\n  "type": "error",\n  "error": {\n    "mess']) {
    assert.deepEqual(fail(raw), { head: "Turn failed before replying", reason: "", detail: raw }, raw);
  }

  // Quiet JSON before the one that says, on its line: never in the words before it.
  assert.equal(fail(`upstream 502 ${JSON.stringify({ retry_after_ms: 3000 })} then ${inner}`).reason, "upstream 502 then: Overloaded");
  assert.equal(fail(`${JSON.stringify({ retry_after_ms: 3000 })} ${inner}`).reason, "Overloaded");
  assert.equal(fail(`x {"a": ${JSON.stringify({ error: { message: "m" } })}`).reason, "x: m", "cut-off JSON before it is cut away");

  // A message that is itself JSON, or holds some: read for what it says, never raw.
  const said = (m) => JSON.stringify({ error: { message: m } });
  assert.equal(fail(`API Error: 400 ${said(JSON.stringify({ error: { message: "inner" } }))}`).reason, "API Error: 400: inner");
  assert.equal(fail(`API Error: 529 ${said(`upstream said: ${inner}`)}`).reason, "API Error: 529: upstream said: Overloaded");
  assert.equal(fail(said(JSON.stringify({ error: { message: "inner" } }))).reason, "inner");
  assert.equal(fail(`upstream 502 ${said(JSON.stringify({ retry_after_ms: 3000 }))}`).reason, "upstream 502", "quiet JSON as a message");
  assert.equal(fail(`upstream 502 ${said('{"type":"error","error":{"type":"')}`).reason, "upstream 502", "cut-off JSON as a message");
  assert.equal(fail(said("Bad gateway [upstream] at contents[4]")).reason, "Bad gateway [upstream] at contents[4]", "brackets in a message stay");

  // Many brackets before the JSON (more than the 24 once tried): the JSON is still read, or at least never shown.
  assert.equal(fail(`${"[x] ".repeat(30)}API Error: 529 ${inner}`).reason, `${"[x] ".repeat(30)}API Error: 529: Overloaded`);
  assert.equal(fail(`${"[1] ".repeat(30)}${inner}`).reason, `${"[1] ".repeat(30).trim()}: Overloaded`);
  assert.equal(fail(`${"[x] ".repeat(30)}opencode exited: {"type":"error","error":{"type":"`).reason, `${"[x] ".repeat(30)}opencode exited`);
  // Brackets that could not start JSON use none of the 64 tries; past the 64 that could, the JSON is still cut away.
  assert.equal(fail(`${"[x]\n".repeat(70)}API Error: 529 ${inner}`).reason, "API Error: 529: Overloaded");
  assert.equal(fail(`${"[]".repeat(70)}upstream 502 ${inner}`).reason, "upstream 502", "past the tries, whole JSON is cut away");
  assert.equal(fail(`${"[]".repeat(70)}upstream 502 {"type":"error","error":{"type":"`).reason, "upstream 502", "and cut-off JSON");

  // A message nested two levels deep is still read.
  assert.equal(fail(said(said(said("deep")))).reason, "deep");

  // Lists that are not a body (nested, or led by an empty or null entry): what one of their entries says, else none.
  assert.equal(fail('upstream 502 [[{"code":1}]]').reason, "upstream 502");
  assert.equal(fail("upstream 502 [[1,2],[3,4]]").reason, "upstream 502");
  assert.equal(fail('[{}, {"error":"x"}]').reason, "x");
  for (const raw of ['[null, {"code":1}]', "[[1,2],[3,4]]"]) assert.deepEqual([fail(raw).head, fail(raw).reason], ["Turn failed before replying", ""], raw);

  // An empty object that ends the line (an Error through JSON.stringify) is dropped; one inside a sentence stays.
  assert.deepEqual(fail("Agent execution error: {}"), { head: "Turn failed", reason: "Agent execution error", detail: "Agent execution error: {}" });
  assert.equal(fail("Agent execution error: {} {}").reason, "Agent execution error");
  assert.equal(fail("{}").head, "Turn failed before replying");
  // A `{}` that says something (not after a colon) stays.
  for (const raw of ["ValueError: expected a non-empty dict, got {}", "Invalid params: foo, received {}"]) {
    assert.deepEqual(fail(raw), { head: "Turn failed", reason: raw, detail: "" }, raw);
  }

  // A list of strings that is the whole error says what its first entry says; inside a sentence it is words.
  assert.deepEqual(fail('["upstream timed out"]'), {
    head: "Turn failed",
    reason: "upstream timed out",
    detail: JSON.stringify(["upstream timed out"], null, 2),
  });
  assert.equal(fail(said('["upstream timed out"]')).reason, "upstream timed out");
  // Whole means nothing after it either: words after the list keep it as words.
  assert.deepEqual(fail('["low","high"] are the allowed values'), { head: "Turn failed", reason: '["low","high"] are the allowed values', detail: "" });

  // Brackets that are words stay whole.
  for (const raw of [
    "Request contains an invalid argument. GenerateContentRequest.contents[4].parts: must not be empty",
    "INVALID_ARGUMENT: * GenerateContentRequest.tools[0].function_declarations[3]: Request contains an invalid argument",
    "HTTP [503] Service Unavailable",
    "[1] Killed",
    "TypeError: {} is not a function",
    'Allowed values ["low","high"]',
    'Validation failed: ["name is required"]',
    // A brace quoted on its own is the token a parser names, not JSON cut off.
    "json: invalid character '{' after top-level value",
    "SyntaxError: '{' was never closed",
    "SyntaxError: Unexpected token '{'",
    'Expected "{" or "[" but "x" found.',
  ]) {
    assert.deepEqual(fail(raw), { head: "Turn failed", reason: raw, detail: "" }, raw);
  }
  assert.equal(fail("[] no models available").reason, "no models available");
  // A quoted brace in the words before a body is no cut: the lead keeps it whole.
  assert.equal(fail(`json: invalid character '{' after top-level value\n${said("bad body")}`).reason, "json: invalid character '{' after top-level value: bad body");
  // A brace in quotes that opens an object (V8's snippet) is no word: the JSON after it is still cut.
  assert.doesNotMatch(fail(`SyntaxError: Unexpected token 'b', "{"a": 1, b}" is not valid JSON`).reason, RAW_JSON);
  // A quoted brace blanked is as long as it was, so the cut falls where the JSON starts.
  assert.equal(fail(`Expected '{' but got {"type":"error","error":{"type":"`).reason, "Expected '{' but got");
  assert.equal(fail(`Expected '{' but got{"type":"error","error":{"type":"`).reason, "Expected '{' but got", "not a character short");
  assert.equal(
    fail(`API Error: 400 ${said("Unexpected token '{' in tools[0].input_schema")}`).reason,
    "API Error: 400: Unexpected token '{' in tools[0].input_schema",
  );
});

test("long runs of spaces or of marks at its ends take time in step with an error's length, and still read clean", () => {
  // Nothing caps a turn's error, and its notice is worked out as the thread draws: a regex tried at each start of a
  // long run (`\s+[,.]`, `[\s:]+$`, `\s+$`) took tens of seconds on a crafted megabyte. Each here takes milliseconds.
  const fail = (raw) => turnFailure(ags([start(1), ended(2, { outcome: "failed", error: raw })])[0]);
  const MOST_MS = 500;
  const cpu = (prev) => (process.threadCpuUsage ?? process.cpuUsage).call(process, prev);
  const timed = (raw) => {
    const t = cpu();
    const f = fail(raw);
    const { user, system } = cpu(t);
    const ms = (user + system) / 1000;
    assert.ok(ms < MOST_MS, `${ms.toFixed(0)} ms of CPU for ${raw.length} characters`);
    return f;
  };
  const run = " ".repeat(16 * 1024);
  const body = JSON.stringify({ error: { message: "Overloaded" } });

  // A megabyte of words between 16 KB runs of spaces: one space between them in the line, clipped to its length.
  const parts = Array.from({ length: 64 }, (_, i) => `w${i}`);
  const line = parts.join(" ");
  let f = timed(parts.join(run));
  assert.equal(f.reason, `${line.slice(0, 159).trimEnd()}…`);
  assert.equal(f.detail, parts.join(run));

  // A run of spaces before a mark is taken (256 KB runs too, and one that ends the error); one between words is a space.
  f = timed(`upstream${" ".repeat(256 * 1024)}, retry${"\t \u00a0".repeat(1024)}!${" ".repeat(256 * 1024)}`);
  assert.equal(f.reason, "upstream, retry!");
  f = timed(`a${" ".repeat(256 * 1024)}b`);
  assert.deepEqual([f.reason, f.detail], ["a b", ""]);

  // Marks and spaces at its ends, about 300 KB at each: taken off both ends.
  f = timed(`${" :,;-\t".repeat(48 * 1024)}gateway 503 no capacity${" :,; -".repeat(48 * 1024)}`);
  assert.equal(f.reason, "gateway 503 no capacity");
  // A run of them inside, not at an end: kept, and the line clipped.
  f = timed(`boom${" :".repeat(128 * 1024)} bang`);
  assert.equal(f.reason, `boom${":".repeat(155)}…`);

  // The words before a body: marks and dashes at their end taken off, and a run inside them (that ends nothing) kept.
  f = timed(`API Error: 529${" : - \u2013 \u2014".repeat(32 * 1024)}${body}`);
  assert.equal(f.reason, "API Error: 529: Overloaded");
  f = timed(`API Error${" :".repeat(128 * 1024)} 529 ${body}`);
  assert.equal(f.reason, `API Error${":".repeat(150)}…`);
});

test("ids never stand in the line: taken out, the sentence kept, and the whole kept behind Details", () => {
  const raw = "thread thr_01M9A0D344T9HCN8G6CY4PVDRA has no room on its place (plc_01M9A0D344T9HCN8G6CY4PVDRB)";
  const [t] = ags([start(1), ended(2, { outcome: "failed", error: raw })]);
  const f = turnFailure(t);
  assert.equal(f.reason, "thread has no room on its place");
  assert.equal(f.detail, raw);
  // An error that is only an id: no line from it, the plain head, and the id only behind Details.
  const [only] = ags([start(1), ended(2, { outcome: "failed", error: "01M9A0D344T9HCN8G6CY4PVDRA" })]);
  assert.deepEqual(turnFailure(only), { head: "Turn failed before replying", reason: "", detail: "01M9A0D344T9HCN8G6CY4PVDRA" });
});

test("an interrupted turn draws no failure notice, whatever its end says", () => {
  const [t] = ags([start(1), ended(2, { outcome: "interrupted", error: "stopped by the member" })]);
  assert.deepEqual([t.how, t.error], ["interrupted", "stopped by the member"]);
  assert.equal(turnFailure(t), null);
});

// ------------------------------------------------------------- told at once (failureNews.ts)

const win = (pieces, live = true, last = pieces.at(-1)?.seq ?? 0) => ({ live, last, pieces });
const failedTurn = (from) => [start(from), ended(from + 1, { outcome: "failed", error: "boom" })];
const failures = (pieces) => ags(pieces).filter((t) => turnFailure(t));

test("a failed turn is known by the piece that ended it, on the part that closed it", () => {
  const [t] = ags([msg(1, "go"), ...failedTurn(2)]);
  assert.equal(t.ended, 3);
  const [done] = ags([start(1), ended(2, { outcome: "completed" })]);
  assert.equal(done.ended, 2);
  const [live] = ags([start(1), words(2, "Working")]);
  assert.equal(live.ended, null);
  // A steered turn: only the part that closed it holds its end.
  const ts = ags([start(1), words(2, "A"), msg(3, "also"), words(4, "B"), ended(5, { outcome: "failed", error: "boom" })]);
  assert.deepEqual(ts.map((x) => x.ended), [null, 5]);
});

test("history is never told: the window the thread opened with, older pages, a version picked", () => {
  const n = failureNews();
  const history = [msg(1, "go"), ...failedTurn(2), msg(4, "again"), ...failedTurn(5)];
  n.see("thr_a", win(history));
  assert.deepEqual(failures(history).map((t) => n.tell(t.ended)), [false, false]);
  // Older pages read in later: lower seqs, still history.
  const older = [msg(-3, "first"), ...failedTurn(-2)];
  n.see("thr_a", win([...older, ...history]));
  assert.equal(n.tell(failures(older)[0].ended), false);
  assert.equal(n.tell(null), false, "a turn with no end is never told");
});

test("before the thread comes live, nothing is told, and what it caught up with is history", () => {
  const n = failureNews();
  const cached = [msg(1, "go"), start(2)];
  n.see("thr_a", win(cached, false));
  const caught = [...cached, ended(3, { outcome: "failed", error: "boom" })];
  assert.equal(n.tell(3), false, "not live yet");
  n.see("thr_a", win(caught));
  assert.equal(n.tell(failures(caught)[0].ended), false, "its end came with the catch-up");
});

test("a turn seen running that then fails is told, once", () => {
  const n = failureNews();
  const running = [msg(1, "go"), start(2), words(3, "Working")];
  n.see("thr_a", win(running));
  const failed = [...running, ended(4, { outcome: "failed", error: "boom" })];
  n.see("thr_a", win(failed));
  const [f] = failures(failed);
  assert.equal(n.tell(f.ended), true);
  assert.equal(n.tell(f.ended), false, "drawn again (the virtual list), never told again");
});

test("a turn that began and failed in one push, after the thread came live, is told, once", () => {
  const n = failureNews();
  const opened = [msg(1, "go"), start(2), ended(3, { outcome: "completed" })];
  n.see("thr_a", win(opened));
  const pushed = [...opened, msg(4, "again"), ...failedTurn(5)];
  // Asked as the notice is drawn, before the pane's effect saw the push: judged on the window that brought it.
  n.see("thr_a", win(pushed));
  const [f] = failures(pushed);
  assert.equal(f.ended, 6);
  assert.equal(n.tell(f.ended), true);
  assert.equal(n.tell(f.ended), false);
});

test("another thread starts again: its history is silent, and the last thread's told ends are forgotten", () => {
  const n = failureNews();
  const a = [msg(1, "go"), start(2)];
  n.see("thr_a", win(a));
  const b = [msg(1, "go"), ...failedTurn(2)];
  n.see("thr_b", win(b));
  assert.equal(n.tell(failures(b)[0].ended), false);
  // A window that could not be opened is never the history's mark.
  const m = failureNews();
  m.see("thr_c", { ...win(b), failed: "no such thread" });
  assert.equal(m.tell(failures(b)[0].ended), false);
});

// The pane holds the thread's last pieces only (sync.ts: useThread, 200), so its window slides as pieces come: a turn
// whose start has slid out is read anew, keyed by its first piece left. Here the window keeps the last N, and every
// failed turn drawn is asked as its notice is drawn (as a remount, keyed anew, asks again).
const N = 10;
function sliding(all, openAt) {
  const n = failureNews();
  let told = 0;
  const keys = new Set();
  for (let i = openAt; i <= all.length; i++) {
    const shown = all.slice(Math.max(0, i - N), i);
    n.see("thr_a", win(shown));
    for (const t of failures(shown)) {
      keys.add(t.key);
      if (n.tell(t.ended)) told++;
    }
  }
  return { told, keys: [...keys] };
}

test("a slide of the window: a failed turn keyed anew as it slides is told once in all", () => {
  // The reader has the thread open from the start; a long turn runs past the window, fails, and the next turn runs.
  const all = [msg(1, "go"), start(2)];
  for (let seq = 3; seq <= 14; seq++) all.push(words(seq, `part ${seq}`));
  all.push(ended(15, { outcome: "failed", error: "Lost the connection to the model." }), msg(16, "again"), start(17));
  for (let seq = 18; seq <= 23; seq++) all.push(words(seq, `next ${seq}`));
  const { told, keys } = sliding(all, 2);
  assert.ok(keys.length > 1, `the failed turn was keyed anew as the window slid: ${keys}`);
  assert.equal(told, 1);
});

test("opened partway through a long turn whose start has slid out, then it fails: told once", () => {
  const all = [msg(1, "go"), start(2)];
  for (let seq = 3; seq <= 30; seq++) all.push(words(seq, `part ${seq}`));
  all.push(words(31, "Almost there."), ended(32, { outcome: "failed", error: "Context window exceeded." }), msg(33, "and now?"), start(34), words(35, "Starting over."));
  // Opened when 30 pieces were in: its start (2) is long out of a 10-piece window.
  const opened = all.slice(20, 30);
  assert.equal(ags(opened)[0].live, false, "read as not running: its start is out of the window");
  const { told } = sliding(all, 30);
  assert.equal(told, 1);
});

test("came live just after a steer, then the turn ends failed with nothing said after it: told once", () => {
  const all = [msg(1, "go"), start(2), words(3, "Looking."), msg(4, "also X"), ended(5, { outcome: "failed", error: "model overloaded" }), msg(6, "retry"), start(7), words(8, "OK.")];
  const at4 = ags(all.slice(0, 4));
  assert.equal(at4[0].live, false, "the part before the steer reads as not running once the steer is in");
  const { told } = sliding(all, 4);
  assert.equal(told, 1);
  assert.equal(failures(all)[0].ended, 5);
});

const GOOGLE = "https://accounts.google.com/v3/signin/continue";
const REFUSAL = `E1228 onboard.py:77] google3.ccpa_connection.onboard.IneligibleUserError: User is ineligible for free-tier. Reason: Your current account is not eligible for Antigravity. Verify your account to continue. Alternatively, try signing in with another personal Google account.. Verification URL: ${GOOGLE}`;
const WHY = "Your current account is not eligible for Antigravity. Verify your account to continue. Alternatively, try signing in with another personal Google account.";
const failed = (raw) => turnFailure(ags([start(1), ended(2, { outcome: "failed", error: raw })])[0]);

test("an account Google wants verified is said so, in Google's words, whether the harness says it or an older node's stderr does", () => {
  const canonical = failed(`Verify your account to continue.\n\nVerify your account: ${GOOGLE}\n\nReason: ${WHY}\n\nstderr: ${REFUSAL}\nCleared credential file at PosixPath('/x')`);
  assert.deepEqual([canonical.head, canonical.reason, canonical.verification], ["Verification required", WHY, { harness: "antigravity", reason: WHY, credentialsCleared: true }]);
  assert.match(canonical.detail, /IneligibleUserError/, "the error as it came, behind Details");

  const banner = failed(`Verify your account to continue.\n\nVerify your account: ${GOOGLE}`);
  assert.deepEqual(banner.verification, { harness: "antigravity", reason: "Verify your account to continue.", credentialsCleared: false });

  const older = failed(`Antigravity isn't signed in. Open Settings → Providers → Antigravity and connect an account.; stderr: ${REFUSAL}`);
  assert.deepEqual([older.head, older.reason, older.verification.credentialsCleared], ["Verification required", WHY, true]);
  assert.doesNotMatch(older.head + older.reason, /signed in\.|IneligibleUserError|stderr/);
});

test("a one-time sign-in never shows, and no other error reads as one to verify", () => {
  for (const raw of [`Verify your account to continue.\n\nVerify your account: ${GOOGLE}?plt=SECRET#SECRET`, `${REFUSAL}?plt=SECRET&continue=https://x.example/SECRET`]) {
    const f = failed(raw);
    assert.ok(f.verification, raw);
    assert.doesNotMatch(JSON.stringify(f), /SECRET|plt=/);
  }
  for (const raw of [
    "Antigravity isn't signed in. Open Settings → Providers → Antigravity and connect an account.",
    "Verify your account to continue.",
    "Verify your account to continue.\n\nVerify your account: https://evilgoogle.com/x",
    "Note: Verify your account to continue.\nVerify your account: https://accounts.google.com/x",
    "IneligibleUserError: this region is not served.",
    "IneligibleUserError: no. Verification URL: https://google.com.evil.com/x",
  ]) {
    const f = failed(raw);
    assert.equal(f.verification, undefined, raw);
    assert.notEqual(f.head, "Verification required", raw);
  }
});

test("only Google's own https addresses are a person's to open", () => {
  for (const good of [`${GOOGLE}?plt=a&continue=https://x.example/`, "https://accounts.google.com/", "HTTPS://Accounts.Google.COM:443/x", " https://accounts.google.com/v#a "]) assert.equal(safeGoogleVerificationHref(good), new URL(good.trim()).href, good);
  for (const bad of [
    "http://accounts.google.com/x",
    // Google's, but anyone's pages or a way on to any address.
    "https://google.com/",
    "https://myaccount.google.com/v",
    "https://sites.google.com/view/phish?next=https://accounts.google.com/",
    "https://www.google.com/url?q=https://evil.example/&r=https://accounts.google.com/",
    "https://x.accounts.google.com/x",
    "https://evilgoogle.com/x",
    "https://google.com.evil.com/x",
    "https://accounts.google.com@evil.com/x",
    "https://user:pw@accounts.google.com/x",
    "https://accounts.google.com:8443/x",
    "https://evil.com\\@accounts.google.com/x",
    "https://evil.com\\.google.com/x",
    "https://evil.com?.google.com",
    "https://evil.com#.google.com",
    "https://.google.com/x",
    "https://accounts.google.com./x",
    "https://accounts.goog\u200ble.com/x",
    "https://accounts.google.com/a b",
    "https:/accounts.google.com/x",
    "javascript:alert(1)//https://accounts.google.com/",
    `https://accounts.google.com/${"a".repeat(4096)}`,
    "",
    null,
    undefined,
    { href: GOOGLE },
  ]) assert.equal(safeGoogleVerificationHref(bad), "", String(bad));
});

test("the hub, the harness and the app send a verified person on to the same pages of Google's", () => {
  const hosts = (path, list) => {
    const said = list.exec(readFileSync(new URL(path, import.meta.url), "utf8"))?.[1];
    assert.ok(said, path);
    return said.match(/"[^"]+"/g).map((h) => h.slice(1, -1));
  };
  const own = hosts("../src/thread/blocks.ts", /const VERIFY_FINISH = new Set\(\[([^\]]+)\]/);
  // Never one whose pages anyone may write or that sends on.
  assert.deepEqual(own, ["developers.google.com", "cloud.google.com", "codeassist.google.com", "antigravity.google.com", "antigravity.google"]);
  for (const path of ["../../../crates/proto/src/verification.rs", "../../../../crates/proto/src/verification.rs"]) assert.deepEqual(hosts(path, /const FINISH_HOSTS: \[&str; \d+\] = \[([^\]]+)\]/), own, path);
});

test("a link to verify at is offered for Google's own page for it alone, and a refusal at any other is one still", () => {
  const ON = "https://developers.google.com/x";
  for (const good of [
    `${GOOGLE}?plt=AKeyQ&continue=https://developers.google.com/gemini-code-assist/auth/auth_success_gemini&sarp=1&scc=1&flowName=GlifWebSignIn&authuser`,
    `${GOOGLE}?plt=a`,
    `${GOOGLE}?authuser&plt=a#b;c`,
    `${GOOGLE}?continue=https%3A%2F%2Fcloud.google.com%2Fx%3Fa%3Db&plt=a`,
    `${GOOGLE}?plt=a&continue=HTTPS://Cloud.Google.com:443`,
    `${GOOGLE}?plt=a&followup=https://developers.google.com/x`,
    `${GOOGLE}?plt=a&continue=${ON}&followup=https%3A%2F%2Fcloud.google.com%2Fx`,
    `${GOOGLE}?plt=a&FollowUp=https://antigravity.google/x&followup=https://codeassist.google.com/x`,
    // Another name, whatever it says.
    `${GOOGLE}?plt=a&xfollowup=https://sites.google.com/view/x`,
    `${GOOGLE}?plt=a&continue=https://antigravity.google/x`,
    " HTTPS://Accounts.Google.COM:443/v3/signin/continue?plt=a ",
  ]) assert.equal(safeGoogleVerificationActionHref(good), new URL(good.trim()).href, good);
  const other = [
    "/o/oauth2/v2/auth?client_id=x&redirect_uri=https://evil.example/cb&plt=x",
    `/v3/signin/identifier?plt=x&continue=${ON}`,
    `/signin/continue?plt=x&continue=${ON}`,
    "/ServiceLogin?plt=x&continue=https://sites.google.com/view/phish",
    `/AccountChooser?plt=x&continue=${ON}`,
    "/Logout",
    "",
    "/",
    "/V3/signin/continue?plt=x",
    "/v3/signin/continue/?plt=x",
    "/v3//signin/continue?plt=x",
    "/v3/signin/continue/../../../o/oauth2/v2/auth?plt=x",
    "/v3/signin/continue/../../../o/oauth2/v2/auth",
    "/o/../v3/signin/continue?plt=x",
    "/o/%2e%2e/v3/signin/continue?plt=x",
    "/v3/signin%2fcontinue?plt=x",
    "/v3/signin/continue",
    "/v3/signin/continue#?plt=x",
    "/v3/signin/continue?plt",
    `/v3/signin/continue?plt=&continue=${ON}`,
    "/v3/signin/continue?plt=x&plt=",
    "/v3/signin/continue?plt=x;",
    `/v3/signin/continue?plt=x;continue=${ON}`,
    `/v3/signin/continue?plt=x&continue=${ON};y`,
    "/v3/signin/continue?x=plt=x",
  ].map((path) => `https://accounts.google.com${path}`);
  for (const to of ["", "/o/oauth2/v2/auth", "//developers.google.com/x", "http://developers.google.com/x", "https://accounts.google.com/o/oauth2/v2/auth", "https%3A%2F%2Faccounts.google.com%2Fo%2Foauth2%2Fv2%2Fauth", "https://sites.google.com/view/phish", "https://gemini.google.com/share/x", "https://script.google.com/x", "https://docs.google.com/x", "https://www.google.com/url?q=x", "https://developers.google.com.evil.example/", "https://developers.google.com@evil.example/", "https://developers.google.com:8443/", "https://evil.example%5C@developers.google.com/", "https://developers.google.com;@evil.example/x", "https://developers.google.com;@sites.google.com/view/phish", "https://developers.google.com;@gemini.google.com/share/x", "https://developers.google.com:443;@accounts.google.com/o/oauth2/v2/auth", "https://developers.google.com;.evil.example/x", "https://developers.google.com%3B@evil.example/x", "https://developers.google.com/%0d%0ax", "https://developers.google.com/%C3%A9", "https://developers.google.com/%zz"])
    for (const said of [`plt=x&continue=${to}`, `continue=${to}&plt=x`, `plt=x&continue=${ON}&continue=${to}`, `plt=x;continue=${to}`, `plt=x&%63ontinue=${to}`, `plt=x&Continue=${to}`, `plt=x&followup=${to}`, `followup=${to}&plt=x`, `plt=x&continue=${ON}&followup=${to}`, `plt=x&followup=${to}&continue=${ON}`, `plt=x&followup=${ON}&followup=${to}`, `plt=x;followup=${to}`, `plt=x&%66ollowup=${to}`, `plt=x&FollowUp=${to}`]) other.push(`${GOOGLE}?${said}`);
  for (const bad of other) {
    assert.equal(safeGoogleVerificationActionHref(bad), "", bad);
    assert.notEqual(safeGoogleVerificationHref(bad), "", bad);
    // A turn Google refused there is to verify all the same: the card has its way out with no link.
    for (const raw of [`Verify your account to continue.\n\nVerify your account: ${bad}`, `IneligibleUserError: no. Verification URL: ${bad}`]) {
      const f = failed(raw);
      assert.ok(f.verification, raw);
      assert.equal(f.head, "Verification required", raw);
    }
  }
  for (const bad of ["https://evilgoogle.com/v3/signin/continue?plt=x", "http://accounts.google.com/v3/signin/continue?plt=x", "javascript:alert(1)", "", null, undefined, {}]) assert.equal(safeGoogleVerificationActionHref(bad), "", String(bad));
});
