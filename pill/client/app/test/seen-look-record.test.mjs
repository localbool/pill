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

test("a look at Home's own Inbox leaves a project's ask new in every place's, and its own rows seen in both", () => {
  const sync = globalThis.__seenSync;
  store.clear();
  const NEEDS = "needs_you";
  const { seen, dispose } = solid.createRoot((dispose) => ({ seen: S.makeSeen(), dispose }));
  /** Looks, then lets the look's task end: an Inbox drawn later reads it in one of its own (Solid 2). */
  const look = (scope, rev, rows) => {
    sync.rev = rev;
    sync.sent.length = 0;
    seen.look(NEEDS, scope, rows);
    solid.flush();
    return sync.sent.map(([, args]) => args.rev);
  };
  look(null, 70, []);
  assert.equal(seen.seen(NEEDS, "home"), 70, "every place's look saw Home's rows too");
  // A project's ask, then Home's, come after that look; then Home's own Inbox is opened.
  const theirs = { row: row(75), project: "p1" };
  const ours = { row: row(78), project: null };
  assert.deepEqual(look("home", 80, [theirs, ours]), [74], "the record's mark: up to just before p1's ask");
  assert.ok(S.madeAt(theirs.row) > seen.seen(NEEDS, null), "in every place's, p1's ask is still new");
  assert.equal(S.unread(seen, NEEDS, ours.row, null), false, "and Home's, seen in Home, is not");
  assert.deepEqual(look("home", 80, [ours]), [80], "with no project's ask waiting, Home's look moves the record's mark all the way");
  dispose();
  const kept = JSON.parse(store.get("pill.seen.rev")).needs_you;
  assert.deepEqual([kept[""], kept.home], [70, 80], "each Inbox's look, by its own name");
});

test("an ask that came live, ahead of the last status, is seen by a look at an Inbox that lists it, and by no other", () => {
  const sync = globalThis.__seenSync;
  store.clear();
  const NEEDS = "needs_you";
  const { seen, dispose } = solid.createRoot((dispose) => ({ seen: S.makeSeen(), dispose }));
  const look = (scope, rows) => {
    sync.rev = 90;
    sync.sent.length = 0;
    seen.look(NEEDS, scope, rows);
    solid.flush();
    return sync.sent.map(([, args]) => args.rev);
  };
  const ours = { row: row(95), project: null };
  const theirs = { row: row(97), project: "p1" };
  // The device's marks outlive a test (the module's own): what every place's stood at before this look.
  const was = seen.seen(NEEDS, null);
  assert.deepEqual(look("home", [ours, theirs]), [95], "as far as Home's own ask, short of p1's");
  assert.equal(S.unread(seen, NEEDS, ours.row, null), false, "Home's, drawn at 95 while the status said 90");
  assert.equal(seen.seen(NEEDS, null), was, "every place's was not looked at");
  assert.equal(seen.seen(NEEDS, "home"), 95, "never as far as p1's ask, which Home does not list");
  dispose();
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
