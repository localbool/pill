// The line's status as the screens read it (`statusSignal.ts`): the count of commands not answered yet moves several times
// on every thread opened, and only what reads the count works again for it. Anything else that moves is told to all.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

// The browser build of Solid (the package's `node` export is its server build, which tracks nothing).
const SOLID = import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js");
const { createEffect, createMemo, createRoot, flush, untrack } = await import(SOLID);
const { createStatus, onlyWaitingMoved } = await load("statusSignal", { "solid-js": `import { createSignal } from ${JSON.stringify(SOLID)};` });

/** One as the worker posts it: a new object each time, its lists too. */
const said = (over = {}) => ({ line: "open", sync: { phase: "ready", rows: 3 }, ready: true, whole: true, caughtUp: true, first: true, writer: true, rev: 7, member: "mem_a", features: ["feat:a", "feat:b"], waiting: 0, updateAvailable: null, updating: null, ...over });

/** What reads the status, each with how often it worked and what it read last. */
function readers(status) {
  const seen = { features: [], line: [], waiting: [], whole: [] };
  const dispose = createRoot((dispose) => {
    const offers = createMemo(() => (seen.features.push(status()?.features?.includes("feat:a") === true), seen.features.at(-1)));
    createEffect(offers, () => {});
    createEffect(() => status()?.line, (l) => void seen.line.push(l));
    createEffect(() => status()?.waiting ?? 0, (n) => void seen.waiting.push(n));
    // As `Updating.tsx` reads it: several of its parts at once, the count among them.
    createEffect(() => { const s = status(); return s ? `${s.line} ${s.waiting}` : ""; }, (w) => void seen.whole.push(w));
    return dispose;
  });
  flush();
  return { seen, dispose, clear: () => Object.values(seen).forEach((l) => (l.length = 0)) };
}

test("the count of waiting commands is told to who reads it, and to no one else", () => {
  const [status, tell] = createStatus();
  const r = readers(status);
  tell(said());
  flush();
  assert.equal(r.seen.features.at(-1), true);
  r.clear();
  for (const waiting of [1, 2, 1, 0]) {
    tell(said({ waiting }));
    flush();
    assert.equal(untrack(status).waiting, waiting, "read at any moment, it is the count now");
  }
  assert.deepEqual(r.seen, { features: [], line: [], waiting: [1, 2, 1, 0], whole: ["open 1", "open 2", "open 1", "open 0"] });
  r.dispose();
});

test("anything else that moves is told, with the count that came with it", () => {
  const [status, tell] = createStatus();
  const r = readers(status);
  tell(said({ waiting: 2 }));
  flush();
  r.clear();
  tell(said({ waiting: 1, line: "dialling" }));
  flush();
  assert.equal(r.seen.line.at(-1), "dialling");
  assert.equal(r.seen.whole.at(-1), "dialling 1");
  r.clear();
  // The same count: whatever is said is told, as ever (a new revision, or nothing new at all).
  tell(said({ waiting: 1, line: "dialling", rev: 8 }));
  flush();
  assert.deepEqual([r.seen.line, untrack(status).rev], [["dialling"], 8]);
  // A hub that offers something else, as a count moves.
  tell(said({ waiting: 0, line: "dialling", rev: 8, features: ["feat:b"] }));
  flush();
  assert.equal(r.seen.features.at(-1), false);
  tell(null);
  flush();
  assert.equal(untrack(status), null);
  assert.equal(r.seen.whole.at(-1), "");
  tell(said({ waiting: 3 }));
  flush();
  assert.equal(r.seen.whole.at(-1), "open 3");
  r.dispose();
});

test("a part that comes, goes or changes inside is something else that moved", () => {
  const was = said();
  assert.equal(onlyWaitingMoved(was, said({ waiting: 1 })), true);
  assert.equal(onlyWaitingMoved(was, said()), false, "the count did not move");
  assert.equal(onlyWaitingMoved(was, said({ waiting: 1, sync: { phase: "ready", rows: 4 } })), false);
  assert.equal(onlyWaitingMoved(was, said({ waiting: 1, updating: { to: "2.0.0" } })), false);
  assert.equal(onlyWaitingMoved(was, said({ waiting: 1, signedOut: "revoked" })), false);
  assert.equal(onlyWaitingMoved(said({ signedOut: "revoked" }), said({ waiting: 1 })), false);
  assert.equal(onlyWaitingMoved(said({ updating: { to: "2.0.0" } }), said({ waiting: 1 })), false);
  assert.equal(onlyWaitingMoved(said({ why: "a" }), said({ waiting: 1, resent: true })), false, "one for another");
});
