// "Load more" kept from its press until the rows it read are on the device (shell/moreKept.ts), under Solid's own flush
// and a clock of the test's: a final page slower than the wait is still waited out; the time runs only once the read has
// settled; rows that land in another fold count as come; another project's list lets go at once; a press on the kept
// row asks nothing.

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadMany } from "./ts.mjs";

// The browser's Solid, so effects run (Node's export is the server build).
const SOLID = import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js");
const solid = await import(SOLID);
const [K] = await loadMany(["shell/moreKept"], { "solid-js": `import { createEffect, createSignal, onCleanup, untrack } from ${JSON.stringify(SOLID)};` });

/** A list's pages as `usePage` gives them, moved by hand: `answer` lands a page, `loading` starts a read. */
function fakePage() {
  const [state, setState] = solid.createSignal({ loading: false, started: true, hasMore: true, total: null, nextCursor: "c1", loaded: 30, ids: Array.from({ length: 30 }, (_, i) => `t${i}`), error: null, stale: false }, { ownedWrite: true });
  let asked = 0;
  const page = {
    state,
    active: () => true,
    hasMore: () => state().hasMore || state().error !== null,
    label: () => (state().loading ? "Loading" : "Load more · 4"),
    more: () => {
      asked++;
      setState((s) => ({ ...s, loading: true }));
    },
  };
  return {
    page,
    asked: () => asked,
    answer: (ids, hasMore = false) => setState((s) => ({ ...s, loading: false, hasMore, nextCursor: hasMore ? "c2" : null, loaded: s.loaded + ids.length, ids: [...s.ids, ...ids] })),
    fail: () => setState((s) => ({ ...s, loading: false, error: "offline" })),
  };
}

/** A clock run by hand: what is set waits until `advance` passes it. */
function clock() {
  let now = 0;
  let id = 0;
  const due = new Map();
  return {
    timers: { set: (fn, ms) => (due.set(++id, { fn, at: now + ms }), id), clear: (t) => due.delete(t) },
    advance(ms) {
      now += ms;
      for (const [k, t] of [...due]) if (t.at <= now) (due.delete(k), t.fn());
      solid.flush();
    },
    pending: () => due.size,
  };
}

function mount({ held = new Set(), scope = "prj_a" } = {}) {
  const p = fakePage();
  const c = clock();
  const [have, setHave] = solid.createSignal(new Set(held), { ownedWrite: true });
  const [where, setWhere] = solid.createSignal(scope, { ownedWrite: true });
  let more;
  const dispose = solid.createRoot((d) => {
    more = K.useMoreKept(() => p.page, { scope: where, has: (id) => have().has(id), timers: c.timers });
    return d;
  });
  solid.flush();
  const arrive = (...ids) => (setHave((s) => new Set([...s, ...ids])), solid.flush());
  return { p, c, more, arrive, setWhere: (s) => (setWhere(s), solid.flush()), dispose };
}

test("a final page slower than the wait is still waited out: the time runs only once the read has settled", () => {
  const m = mount();
  assert.equal(m.more.shown(), true);
  m.more.more();
  solid.flush();
  assert.equal(m.p.asked(), 1);
  // The read takes 10s (a line catching up, a run of pages): kept the whole time, no time running.
  m.c.advance(10_000);
  assert.equal(m.more.shown(), true, "kept while the page is read");
  assert.equal(m.c.pending(), 0, "no time runs while the read is under way");
  // The last page lands, its rows not on the device yet: still kept, saying it loads, and now the time runs.
  m.p.answer(["t30", "t31"]);
  solid.flush();
  assert.equal(m.more.shown(), true, "kept until its rows come");
  assert.equal(m.more.label(), "Loading");
  assert.equal(m.c.pending(), 1, "the wait starts once the read has settled");
  m.c.advance(1_000);
  assert.equal(m.more.shown(), true);
  // Its rows come: it goes at once, the wait cleared.
  m.arrive("t30", "t31");
  assert.equal(m.more.shown(), false, "gone once its rows are on the device");
  assert.equal(m.c.pending(), 0);
  m.dispose();
});

test("rows that never come: it goes once the wait is up after the read settled; a failed read stays offered as Load more", () => {
  const m = mount();
  m.more.more();
  m.p.answer(["t30"]);
  solid.flush();
  m.c.advance(K.MORE_KEPT_MS - 1);
  assert.equal(m.more.shown(), true);
  m.c.advance(1);
  assert.equal(m.more.shown(), false, "the wait is up");
  m.dispose();

  const f = mount();
  f.more.more();
  f.p.fail();
  solid.flush();
  // A failed read is offered again (`offersMore` counts the error): the row stays, as Load more to press again, never as a
  // kept Loading.
  assert.equal(f.more.label(), "Load more · 4");
  f.dispose();

  const z = mount();
  z.more.more();
  z.p.answer([]);
  solid.flush();
  assert.equal(z.more.shown(), false, "a last page with no rows: nothing to wait for");
  z.dispose();
});

test("rows that land in another fold (Working, Waiting, Snoozed) count as come", () => {
  // `has` is the list's picks (`id in groups().picked`): a row drawn under a fold is on the device all the same.
  const m = mount();
  m.more.more();
  m.p.answer(["t30", "t31"]);
  solid.flush();
  m.arrive("t30");
  assert.equal(m.more.shown(), true, "one of two");
  m.arrive("t31");
  assert.equal(m.more.shown(), false);
  m.dispose();
});

test("another project's list lets go of a kept row at once, and a press on the kept row asks nothing", () => {
  const m = mount();
  m.more.more();
  m.p.answer(["t30"]);
  solid.flush();
  assert.equal(m.more.shown(), true);
  // Pressed again while kept: no second read, the wait not restarted.
  m.more.more();
  solid.flush();
  assert.equal(m.p.asked(), 1, "a kept row asks nothing");
  assert.equal(m.c.pending(), 1);
  m.setWhere("prj_b");
  assert.equal(m.more.shown(), false, "no phantom Loading in another project");
  assert.equal(m.c.pending(), 0, "its wait cleared");
  m.dispose();
});

test("still offered (more pages after this one): shown as Load more, and kept no longer than the hub offers", () => {
  const m = mount();
  m.more.more();
  m.p.answer(["t30"], true);
  solid.flush();
  assert.equal(m.more.label(), "Load more · 4");
  assert.equal(m.c.pending(), 0, "no wait while offered");
  m.dispose();
});
