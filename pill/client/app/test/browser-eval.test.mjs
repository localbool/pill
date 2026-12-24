// evalInSession (browser.mjs), without a browser: a stand-in page that runs the expressions in a context of their own
// (node:vm) and answers the CDP calls `run` makes as Chrome does, so the page's side of the hold (a promise kept from
// `globalThis` till it settles, never awaited over CDP) runs for real. And cdpError: a reply's error with the caller's
// stack and the method, and the expression it was running.

import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { cdpError, evalInSession, snippetOf } from "./browser.mjs";

/**
 * A page, as far as `Runtime.evaluate`, `Runtime.callFunctionOn` and `Runtime.releaseObject` go: its objects handed
 * out by id (and taken back), values by value as JSON carries them, a thrown exception as `exceptionDetails`.
 * `navigate()` starts a new document (a new realm, nothing of the old one's globals kept). Every call is in `calls`.
 */
function fakePage() {
  const page = { calls: [], objects: new Map(), released: [], failNext: null };
  let ctx;
  let next = 0;
  page.navigate = () => {
    ctx = vm.createContext({ setTimeout, clearTimeout });
  };
  page.navigate();
  page.eval = (src) => vm.runInContext(src, ctx);
  const isObject = (v) => v !== null && (typeof v === "object" || typeof v === "function");
  const handle = (v) => {
    const objectId = `obj-${++next}`;
    page.objects.set(objectId, v);
    return objectId;
  };
  const remote = (v) => {
    if (!isObject(v)) return v === null ? { type: "object", subtype: "null", value: null } : v === undefined ? { type: "undefined" } : { type: typeof v, value: v };
    const subtype = page.eval("(v) => v instanceof Promise ? 'promise' : Array.isArray(v) ? 'array' : v instanceof Error ? 'error' : undefined")(v);
    return { type: typeof v, ...(subtype ? { subtype } : {}), className: v.constructor?.name ?? "Object", description: String(v), objectId: handle(v) };
  };
  const byValue = (v) => (v === undefined ? { type: "undefined" } : { type: v === null ? "object" : typeof v, value: JSON.parse(JSON.stringify(v)) });
  const threw = (e) => ({
    result: remote(e),
    exceptionDetails: { exceptionId: 1, text: "Uncaught", lineNumber: 0, columnNumber: 0, exception: { type: "object", subtype: "error", className: e?.constructor?.name ?? "Error", description: e?.stack ?? String(e), objectId: handle(e) } },
  });
  page.send = async (method, params = {}, sessionId) => {
    page.calls.push({ method, params, sessionId });
    if (page.failNext && page.failNext.method === method) {
      const { error } = page.failNext;
      page.failNext = null;
      throw new Error(error);
    }
    if (method === "Runtime.evaluate") {
      let v;
      try {
        v = page.eval(params.expression);
      } catch (e) {
        return threw(e);
      }
      return { result: params.returnByValue ? byValue(v) : remote(v) };
    }
    if (method === "Runtime.callFunctionOn") {
      if (!page.objects.has(params.objectId)) throw new Error("Could not find object with given id");
      const fn = page.eval(`(${params.functionDeclaration})`);
      let v;
      try {
        v = fn.call(page.objects.get(params.objectId));
      } catch (e) {
        return threw(e);
      }
      return { result: params.returnByValue ? byValue(v) : remote(v) };
    }
    if (method === "Runtime.releaseObject") {
      page.released.push(params.objectId);
      page.objects.delete(params.objectId);
      return {};
    }
    throw new Error(`fake page: ${method} not handled`);
  };
  /** The promises the page holds for evalInSession, now. */
  page.held = () => page.eval("globalThis.__pillEval ? globalThis.__pillEval.held.size : 0");
  return page;
}

const neverAwaited = (page) => assert.ok(page.calls.every((c) => c.params?.awaitPromise !== true), "no call asks CDP to await a promise");
const settle = () => new Promise((r) => setTimeout(r, 0));

test("a primitive comes back in one Runtime.evaluate, never awaited over CDP", async () => {
  for (const [expr, want] of [["undefined", undefined], ["null", null], ["1 + 41", 42], ["'pill'.toUpperCase()", "PILL"], ["3 > 2", true], ["void 0", undefined]]) {
    const page = fakePage();
    assert.deepEqual(await evalInSession(page.send, "S1", expr), want, expr);
    assert.equal(page.calls.length, 1, `${expr}: one round trip`);
    assert.deepEqual(page.calls[0], { method: "Runtime.evaluate", params: { expression: expr, awaitPromise: false, returnByValue: false }, sessionId: "S1" });
  }
});

test("the expression is sent as it is: statements, a trailing comment, an object literal", async () => {
  const page = fakePage();
  const expr = "let x = 2;\nconst y = 3;\nx * y // six";
  assert.equal(await evalInSession(page.send, "S", expr), 6);
  assert.equal(page.calls[0].params.expression, expr);
  assert.deepEqual(await evalInSession(page.send, "S", "({ a: 1, b: [2, 'three'], c: { d: null } })"), { a: 1, b: [2, "three"], c: { d: null } });
});

test("an object or array comes back by value and its handle is released", async () => {
  const page = fakePage();
  assert.deepEqual(await evalInSession(page.send, "S", "[...'abc'].map((c, i) => ({ c, i }))"), [{ c: "a", i: 0 }, { c: "b", i: 1 }, { c: "c", i: 2 }]);
  assert.deepEqual(
    page.calls.map((c) => c.method),
    ["Runtime.evaluate", "Runtime.callFunctionOn", "Runtime.releaseObject"]
  );
  const objectId = page.calls[1].params.objectId;
  assert.equal(page.calls[2].params.objectId, objectId);
  assert.equal(page.objects.size, 0, "nothing left in the page's object table");
  assert.equal(page.held(), 0);
  neverAwaited(page);
});

test("a promise is held by the page, polled till it fulfils, its value returned and the hold let go", async () => {
  const page = fakePage();
  const v = await evalInSession(page.send, "S", "new Promise((r) => setTimeout(() => r({ ok: 42, list: [1, 2] }), 60))", { pollMs: 5 });
  assert.deepEqual(v, { ok: 42, list: [1, 2] });
  neverAwaited(page);
  assert.ok(page.calls.filter((c) => c.method === "Runtime.evaluate").length > 3, "polled more than once");
  assert.equal(page.held(), 0, "the hold let go");
  await settle();
  assert.equal(page.objects.size, 0, "the promise's handle released");
});

test("while pending the promise is held strongly from globalThis, keyed by the document's token", async () => {
  const page = fakePage();
  let seen = null;
  const send = async (method, params, s) => {
    const r = await page.send(method, params, s);
    if (method === "Runtime.evaluate" && params.expression.includes("__pillEval") && !seen) seen = page.eval("JSON.stringify([...globalThis.__pillEval.held.values()].map((e) => e.p instanceof Promise))");
    return r;
  };
  assert.equal(await evalInSession(send, "S", "(async () => { await new Promise((r) => setTimeout(r, 30)); return 7; })()", { pollMs: 5 }), 7);
  assert.equal(seen, "[true]");
  assert.equal(page.eval("Object.keys(globalThis).includes('__pillEval')"), false, "not enumerable");
  assert.match(page.eval("globalThis.__pillEval.token"), /^[a-z0-9]{6,}$/);
});

test("a thenable that is not a promise is adopted as awaitPromise did", async () => {
  const page = fakePage();
  assert.equal(await evalInSession(page.send, "S", "({ then(r) { setTimeout(() => r(5), 10); } })", { pollMs: 5 }), 5);
  assert.equal(page.held(), 0);
});

test("a rejection is thrown with its exceptionDetails, and the hold let go", async () => {
  const page = fakePage();
  const e = await evalInSession(page.send, "S", "new Promise((_, no) => setTimeout(() => no(new TypeError('nope')), 20))", { pollMs: 5 }).catch((x) => x);
  assert.ok(e instanceof Error);
  assert.equal(e.exceptionDetails.text, "Uncaught (in promise)");
  assert.equal(e.exceptionDetails.exception.subtype, "error");
  assert.equal(e.exceptionDetails.exception.className, "TypeError");
  assert.match(e.exceptionDetails.exception.description, /^TypeError: nope/);
  assert.equal(page.held(), 0);
  neverAwaited(page);
  // Not an Error: its value, as CDP gives a thrown primitive.
  const s = await evalInSession(page.send, "S", "new Promise((_, no) => setTimeout(() => no('plain'), 5))", { pollMs: 5 }).catch((x) => x);
  assert.equal(s.exceptionDetails.exception.type, "string");
  assert.equal(s.exceptionDetails.exception.value, "plain");
  assert.equal(page.held(), 0);
});

test("a synchronous throw keeps exceptionDetails as run always has", async () => {
  const page = fakePage();
  const e = await evalInSession(page.send, "S", "throw new Error('boom')").catch((x) => x);
  assert.ok(e.exceptionDetails);
  assert.match(e.exceptionDetails.exception.description, /boom/);
  assert.equal(e.message, JSON.stringify(e.exceptionDetails).slice(0, 1500));
  assert.doesNotMatch(e.message, /while running/, "the page's own exception is said as it is");
  await settle();
  assert.equal(page.objects.size, 0, "the exception's handle released");
});

test("a page that navigates while a promise is pending fails at once, naming the expression", async () => {
  const page = fakePage();
  const at = Date.now();
  const p = evalInSession(page.send, "S", "new Promise(() => {}) /* never */", { pollMs: 5 });
  setTimeout(() => page.navigate(), 40);
  const e = await p.catch((x) => x);
  assert.match(e.message, /document changed \(navigated or reloaded\)/);
  assert.match(e.message, /while running: new Promise\(\(\) => \{\}\) \/\* never \*\//);
  assert.ok(Date.now() - at < 2_000, "not a wait without end");
  assert.ok(!e.exceptionDetails);
});

test("an abort stops the polling at once and lets the hold go", async () => {
  const page = fakePage();
  const stop = new AbortController();
  const p = evalInSession(page.send, "S", "new Promise(() => {})", { signal: stop.signal, pollMs: 5 });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(page.held(), 1);
  const before = page.calls.length;
  stop.abort();
  const e = await p.catch((x) => x);
  assert.equal(e.name, "AbortError");
  await settle();
  assert.equal(page.held(), 0, "let go on abort");
  const after = page.calls.length;
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(page.calls.length, after, "no polling after the abort");
  assert.ok(after - before <= 2, "at most the poll in flight and the release");
  // Already aborted: nothing sent.
  const quiet = fakePage();
  await assert.rejects(evalInSession(quiet.send, "S", "1", { signal: AbortSignal.abort() }), (x) => x.name === "AbortError");
  assert.equal(quiet.calls.length, 0);
});

test("a protocol error keeps the caller's stack and method, and says the expression, cut short", async () => {
  // As openApp's and connectExternal's send do: the origin made before the message goes, the error made in the
  // socket's handler later.
  const send = (method) => {
    const origin = new Error();
    return new Promise((_, reject) => setImmediate(() => reject(cdpError(method, { code: -32000, message: "Promise was collected" }, origin))));
  };
  const long = `window.__pill.showSync(${JSON.stringify({ phase: "history", pad: "x".repeat(800) })})`;
  async function auditTheSyncChrome() {
    return await evalInSession(send, "S", long);
  }
  const e = await auditTheSyncChrome().catch((x) => x);
  assert.equal(e.cdpMethod, "Runtime.evaluate");
  assert.equal(e.code, -32000);
  assert.match(e.message, /^Promise was collected \(Runtime\.evaluate\)\n {2}while running: window\.__pill\.showSync/);
  const ran = e.message.split("while running: ")[1];
  assert.ok(ran.length <= 301 && ran.endsWith("…"), `cut to 300: ${ran.length}`);
  assert.equal(e.stack.split("\n")[0], `Error: ${e.message.split("\n")[0]}`);
  assert.match(e.stack, /auditTheSyncChrome/, "the caller's frame");
  assert.match(e.stack, /evalInSession/);
  assert.doesNotMatch(e.stack, /processImmediate/, "not the handler's");
});

test("a protocol error mid-poll lets the hold go and names the expression", async () => {
  const page = fakePage();
  const p = evalInSession(page.send, "S", "new Promise((r) => setTimeout(r, 1000))", { pollMs: 5 });
  await new Promise((r) => setTimeout(r, 20));
  page.failNext = { method: "Runtime.evaluate", error: "Execution context was destroyed." };
  const e = await p.catch((x) => x);
  assert.match(e.message, /^Execution context was destroyed\.\n {2}while running: new Promise/);
  await settle();
  assert.equal(page.held(), 0);
});

test("cdpError without an origin, and snippetOf", () => {
  const e = cdpError("Page.navigate", { message: "Cannot navigate", data: "bad url" });
  assert.equal(e.message, "Cannot navigate (Page.navigate): bad url");
  assert.equal(snippetOf("a\n\n   b"), "a b");
  assert.equal(snippetOf("y".repeat(10), 4), "yyyy…");
});
