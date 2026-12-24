// Needs you's record mark (seen.ts `look`): looking at a place sees every row in it, so the mark the record is sent
// moves up to the look's revision when nothing is unread anywhere else, the first look included. A signal read in the
// same task as its write still says what it was (Solid 2): read back after `setHere`, this place's rows looked unread
// and held the record's mark just below the oldest of them (TEAR-W13, test/seen-intersection.tear.tsx).

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const J = JSON.stringify;
const SOLID = import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js");
const solid = await import(SOLID);
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
globalThis.__seenSync = { rev: 20, sent: [] };
const S = await load("seen", {
  "solid-js": `import { createMemo, createSignal } from ${J(SOLID)};`,
  "./sync": "const status = () => ({ rev: globalThis.__seenSync.rev }); const send = (name, args) => { globalThis.__seenSync.sent.push([name, args]); }; const usePicks = () => () => ({ keys: [], picked: {} }); const useRows = () => () => [];",
  "./shell/grouping": "const runsNow = () => false;",
  "./ui": "const str = (v) => (v == null ? '' : String(v));",
});

const row = (rev) => ({ id: `ask${rev}`, created_rev: rev });

beforeEach(() => {
  globalThis.__seenSync.sent.length = 0;
});

test("the first look at a place with every row in it sends the look's revision", () => {
  const sync = globalThis.__seenSync;
  sync.rev = 20;
  solid.createRoot((dispose) => {
    const seen = S.makeSeen();
    seen.look("needs_you", null, [5, 7, 12].map((r) => ({ row: row(r), project: null })));
    dispose();
  });
  assert.deepEqual(sync.sent, [["member.seen", { list: "needs_you", rev: 20 }]], "every row was in the place looked at: nothing is unread");
});

test("a row in a place not looked at holds the record's mark just below it, the place looked at does not", () => {
  const sync = globalThis.__seenSync;
  sync.rev = 30;
  solid.createRoot((dispose) => {
    const seen = S.makeSeen();
    seen.look("needs_you", "p1", [
      { row: row(22), project: "p1" },
      { row: row(25), project: null },
      { row: row(28), project: "p1" },
    ]);
    dispose();
  });
  assert.deepEqual(sync.sent, [["member.seen", { list: "needs_you", rev: 24 }]], "up to just before Home's unread row at 25, past p1's 22 and 28 seen now");
});

test("two looks in one task keep both places' marks, and the record's mark moves past both", () => {
  const sync = globalThis.__seenSync;
  sync.rev = 40;
  store.clear();
  solid.createRoot((dispose) => {
    const seen = S.makeSeen();
    const rows = [
      { row: row(33), project: null },
      { row: row(36), project: "p2" },
    ];
    // Home, then p2, in the same task (a list drawn for both at once): the second must not build on a stale read.
    seen.look("needs_you", null, rows);
    seen.look("needs_you", "p2", rows);
    dispose();
  });
  const kept = JSON.parse(store.get([...store.keys()].find((k) => k.includes("seen")) ?? "{}"));
  assert.equal(kept.needs_you?.[""], 40, "Home's mark kept after p2's look");
  assert.equal(kept.needs_you?.p2, 40, "p2's mark kept");
  assert.deepEqual(sync.sent.at(-1), ["member.seen", { list: "needs_you", rev: 40 }], "both places seen: nothing unread holds the record's mark");
});

test("an ask brought back to the member since their last look is unread, and holds the record's mark just below when it came back", () => {
  const sync = globalThis.__seenSync;
  sync.rev = 60;
  store.clear();
  // Made at 41, before the member's look at 50; passed on by Hive (or released, merged into, opened again) at 55.
  const back = { id: "askBack", created_rev: 41, rev: 55, surfaced_rev: 55 };
  // A notice and an ask an older hub wrote: no surfaced revision, as they were made.
  const notice = { id: "notice1", created_rev: 44, rev: 44 };
  const legacy = { id: "askOld", created_rev: 46, rev: 52 };
  // `unread` against p1 looked at, at 50 (a mark read in another task than the look's: Solid 2).
  const at50 = { mark: () => 0, seen: () => 50, look: () => {} };
  assert.equal(S.unread(at50, "needs_you", back, "p1"), true, "came back at 55, after the look at 50");
  assert.equal(S.unread(at50, "needs_you", { ...back, surfaced_rev: undefined }, "p1"), false, "without its surfaced revision it would read as seen");
  assert.equal(S.unread(at50, "needs_you", notice, "p1"), false, "a notice made before the look: seen");
  assert.equal(S.unread(at50, "needs_you", legacy, "p1"), false, "an older hub's ask: as it was made");
  solid.createRoot((dispose) => {
    const seen = S.makeSeen();
    sync.rev = 50;
    seen.look("needs_you", "p1", [{ row: { id: "askBack", created_rev: 41, rev: 41 }, project: "p1" }]);
    assert.deepEqual(sync.sent.at(-1), ["member.seen", { list: "needs_you", rev: 50 }], "p1 looked at, at 50");
    sync.sent.length = 0;
    sync.rev = 60;
    // Looking at Home: p1's ask that came back is still unread there, so the record's mark stops just below it.
    seen.look("needs_you", null, [
      { row: back, project: "p1" },
      { row: notice, project: null },
      { row: legacy, project: "p1" },
    ]);
    dispose();
  });
  assert.deepEqual(sync.sent, [["member.seen", { list: "needs_you", rev: 54 }]], "up to just before p1's ask that came back at 55, not past it on its made revision 41");
});
