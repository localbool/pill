// Where a pane's reader is (`reading`) on a thread's watch shared by its key (`t:${thread}`: a warmer and a pane, say):
// a pane that told the watch it is scrolled up tells it the reader is gone (`reading(null)`) before it lets go of the
// watch, so the watch a warmer keeps alive never stays held for a reader no longer there; one that never said it was
// up (or said it is back at the end) says nothing more. A pane drawn, or switched to another thread, tells its watch
// once that it is at the live end (no jump on its way), so a `readSeq` an earlier screen left on the shared watch is
// cleared and a view held past its cap is cut back; never again while it stays there. A pane out of sight, and a thread
// read ahead of being opened, only keep the thread (`rest`): the same watch, its reader's place with it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { load } from "./ts.mjs";

// Node resolves solid-js to its server build, which runs no effects: these tests need the browser's.
const require = createRequire(import.meta.url);
const solidUrl = pathToFileURL(join(dirname(require.resolve("solid-js/package.json")), "dist/solid.js")).href;
const solid = await import(solidUrl);
const { createRoot, createSignal, createEffect, flush } = solid;

/**
 * A stand-in for the worker's client: a thread's watches share one engine sub by key (`t:${thread}`), kept while any
 * holds it, whose `readSeq` is the last `reading` told on it (as `Engine.reading` keeps it). Every call is logged.
 */
function fakePill() {
  const subs = new Map();
  const log = [];
  return {
    log,
    subs,
    status: { line: "open", caughtUp: true },
    onStatus() {},
    onLineOpen() {},
    watchOtherItemCounts() {},
    onCaughtUp() {},
    until() {
      return new Promise(() => {});
    },
    thread: (t) => subs.get(`t:${t}`)?.value,
    watchThread(t, fn, _limit, { resting = false, fresh } = {}) {
      const key = `t:${t}`;
      log.push(["thread", key]);
      if (resting) log.push(["rest", key, true]);
      let sub = subs.get(key);
      if (!sub) {
        sub = { n: 0, readSeq: null, value: undefined, fns: new Set() };
        subs.set(key, sub);
        // Its window comes a moment later, as the worker's does.
        const made = sub;
        queueMicrotask(() => {
          if (subs.get(key) !== made) return;
          made.value = { thread: t, after: 0, last: 0, pieces: [] };
          for (const f of made.fns) f(made.value);
        });
      }
      sub.n++;
      sub.fns.add(fn);
      sub.fresh = fresh;
      fresh?.(!resting);
      let stopped = false;
      return {
        get value() {
          return sub.value;
        },
        more() {},
        jumpTo() {},
        moreNewer() {},
        jumpToLatest() {},
        reading(seq) {
          if (stopped) throw new Error(`reading on ${key} after its stop`);
          log.push(["reading", key, seq]);
          sub.readSeq = seq;
        },
        rest(on) {
          if (stopped) throw new Error(`rest on ${key} after its stop`);
          log.push(["rest", key, on]);
          // As the page says it: at rest, and shown again until the worker has answered.
          fresh?.(false);
        },
        stop() {
          if (stopped) return;
          stopped = true;
          log.push(["unthread", key]);
          sub.fns.delete(fn);
          if (--sub.n === 0) subs.delete(key);
        },
      };
    },
  };
}

// `sync.ts` as the app has it, its engine swapped for the stand-in and solid-js for the browser's build.
const source = readFileSync(new URL("../src/sync.ts", import.meta.url), "utf8");
const solidImport = source.match(/import\s*\{([^}]*)\}\s*from\s*"solid-js";/);
assert.ok(solidImport, "sync.ts imports from solid-js");
globalThis.Worker = class {};
let current = null;
globalThis.__pillFake = { start: async () => current };
const sync = await load("sync", {
  "@pill/sync": "const Pill = globalThis.__pillFake;",
  "solid-js": `import {${solidImport[1]}} from "${solidUrl}";`,
});
const fresh = async () => {
  current = fakePill();
  await sync.start("wss://hub.test", "token", null);
  return current;
};
const settle = async () => {
  flush();
  await new Promise((r) => setTimeout(r, 0));
  flush();
};
const readings = (p, key) => p.log.filter(([w, k]) => w === "reading" && (key === undefined || k === key)).map(([, k, seq]) => (key === undefined ? [k, seq] : seq));
const at = (p, entry) => p.log.findIndex((e) => e.length === entry.length && e.every((v, i) => v === entry[i]));

/** A screen that keeps a thread's watch without ever saying where it reads (`hive/warm.ts`). */
const warm = (p, t) => p.watchThread(t, () => {});

/** A pane's `useThread` on the thread `id` says, in a root of its own. */
function hook(first) {
  const [id, setId] = createSignal(first);
  let view, dispose;
  createRoot((d) => {
    dispose = d;
    view = sync.useThread(() => id());
  });
  return { view, setId, dispose: () => dispose() };
}

// ------------------------------------------------------------------------------------------ useThread's cleanup (R1)

test("useThread on a watch a warmer shares: the pane scrolled up, then unmounted, says the reader is gone before it stops", async () => {
  const p = await fresh();
  const warmer = warm(p, "thr_1");
  const pane = hook("thr_1");
  flush();
  pane.view.reading(120);
  assert.equal(p.subs.get("t:thr_1").readSeq, 120);
  pane.dispose();
  const gone = at(p, ["reading", "t:thr_1", null]);
  const stop = p.log.findLastIndex(([w, k]) => w === "unthread" && k === "t:thr_1");
  assert.ok(gone >= 0, "reading(null) sent");
  assert.ok(stop >= 0, "the pane's watch stopped");
  assert.ok(gone < stop, "reading(null) strictly before stop");
  const sub = p.subs.get("t:thr_1");
  assert.ok(sub, "the warmer keeps the shared watch alive");
  assert.equal(sub.readSeq, null, "and it is no longer held for the pane's reader");
  warmer.stop();
  assert.equal(p.subs.size, 0);
});

test("useThread switched to another thread while scrolled up: the old watch is told the reader is gone, then stopped, then the new one watched", async () => {
  const p = await fresh();
  const warmer = warm(p, "thr_1");
  const pane = hook("thr_1");
  flush();
  pane.view.reading(80);
  pane.setId("thr_2");
  flush();
  const gone = at(p, ["reading", "t:thr_1", null]);
  const stop = at(p, ["unthread", "t:thr_1"]);
  const next = p.log.findLastIndex(([w, k]) => w === "thread" && k === "t:thr_2");
  assert.ok(gone >= 0 && stop >= 0 && next >= 0, JSON.stringify(p.log));
  assert.ok(gone < stop && stop < next, "null, then stop, then the next thread");
  assert.equal(p.subs.get("t:thr_1").readSeq, null);
  assert.deepEqual(readings(p, "t:thr_2"), [], "the new watch is told nothing by the hook itself");
  // What the pane reads now is told to the new thread's watch only.
  pane.view.reading(5);
  assert.deepEqual(readings(p, "t:thr_2"), [5]);
  assert.deepEqual(readings(p, "t:thr_1"), [80, null]);
  pane.dispose();
  warmer.stop();
});

test("useThread never sends a spurious reading(null): never up, or already back at the end, it only stops", async () => {
  const p = await fresh();
  const warmer = warm(p, "thr_1");
  // Never up.
  const a = hook("thr_1");
  flush();
  a.dispose();
  assert.deepEqual(readings(p), [], "never told it was up: nothing to take back");
  // Up, then back at the end.
  const b = hook("thr_1");
  flush();
  b.view.reading(40);
  b.view.reading(null);
  b.dispose();
  assert.deepEqual(readings(p, "t:thr_1"), [40, null], "no second null at cleanup");
  // Up, back at the end, switched to another thread: no null for the old one either.
  const c = hook("thr_1");
  flush();
  c.view.reading(40);
  c.view.reading(null);
  c.setId("thr_3");
  flush();
  assert.deepEqual(readings(p, "t:thr_1"), [40, null, 40, null]);
  c.dispose();
  assert.deepEqual(readings(p, "t:thr_3"), []);
  warmer.stop();
  assert.equal(p.subs.size, 0);
});

test("useThread's last screen on a thread: told the reader is gone even with no warmer, then let go of", async () => {
  const p = await fresh();
  const pane = hook("thr_1");
  flush();
  pane.view.reading(7);
  pane.dispose();
  assert.ok(at(p, ["reading", "t:thr_1", null]) < at(p, ["unthread", "t:thr_1"]));
  assert.equal(p.subs.size, 0);
});

// ------------------------------------------------------------------------------------------ out of sight, and read ahead

test("useThread of a pane out of sight: the same watch rests and is shown again, where its reader is said no differently", async () => {
  const p = await fresh();
  const [away, setAway] = createSignal(false);
  const [id, setId] = createSignal("thr_1");
  let view, dispose;
  createRoot((d) => ((dispose = d), (view = sync.useThread(id, 200, away))));
  await settle();
  view.reading(120);
  assert.deepEqual(p.log, [["thread", "t:thr_1"], ["reading", "t:thr_1", 120]], "on screen it says nothing of resting");
  const window = view.window();
  assert.ok(window);
  p.log.length = 0;
  setAway(true);
  await settle();
  setAway(false);
  await settle();
  assert.deepEqual(p.log, [["rest", "t:thr_1", true], ["rest", "t:thr_1", false]], "never let go of, nor watched again");
  assert.equal(view.window(), window);
  assert.equal(view.fresh(), false, "what came just before it was shown again is still on its way");
  p.subs.get("t:thr_1").fresh(true);
  flush();
  assert.equal(view.fresh(), true);
  assert.equal(p.subs.get("t:thr_1").readSeq, 120, "its reader's place stands");
  // Made out of sight, or turned to another thread there: at rest from the first, said once.
  setAway(true);
  await settle();
  p.log.length = 0;
  setId("thr_2");
  await settle();
  assert.deepEqual(p.log, [["reading", "t:thr_1", null], ["unthread", "t:thr_1"], ["thread", "t:thr_2"], ["rest", "t:thr_2", true]]);
  // Both at once: the thread it turns to is shown, never the one it left.
  p.log.length = 0;
  setAway(false);
  setId("thr_3");
  await settle();
  assert.deepEqual(p.log.filter(([w, k]) => w === "rest" && k === "t:thr_3"), []);
  assert.deepEqual(p.log.filter(([w]) => w === "thread"), [["thread", "t:thr_3"]]);
  dispose();
  assert.equal(p.subs.size, 0);
});

test("a thread read ahead of being opened, by a press or a pointer resting on it, rests: never taken as watched", async () => {
  const p = await fresh();
  sync.warm("thr_7");
  sync.warmIntent("thr_8", 1);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(p.log, [["thread", "t:thr_7"], ["rest", "t:thr_7", true], ["thread", "t:thr_8"], ["rest", "t:thr_8", true]]);
  // Opened meanwhile, the pane's own watch shows it.
  const pane = hook("thr_7");
  await settle();
  assert.deepEqual(p.log.slice(4), [["thread", "t:thr_7"]]);
  pane.dispose();
});

test("a thread's pane says whether it is out of sight to its watch", () => {
  assert.match(readFileSync(new URL("../src/thread/Thread.tsx", import.meta.url), "utf8"), /= useThread\(tid, 200, parked\);/);
});

// ------------------------------------------------------------------------------------------ the pane's `reading` (R1)

// `Thread.tsx` draws a whole pane (no unit can), so its `reading` effect is stood in for below: the same compute and
// apply, over the real `useThread`. Pinned to the source, so a change there that this does not follow fails here.
const thread = readFileSync(new URL("../src/thread/Thread.tsx", import.meta.url), "utf8");
for (const line of [
  "let readingOf: string | null = null;",
  "let readingSent: number | null | undefined;",
  "const of = w?.thread ?? props.id;",
  "if (!w || detached()) return [of, undefined] as const;",
  "if (!away()) return [of, w.jumping == null && locating() === 0 ? null : undefined] as const;",
  "if (readingOf !== id) {",
  "readingOf = id;",
  "readingSent = undefined;",
  "if (seq === undefined || seq === readingSent) return;",
  "readingSent = seq;",
  "reading(seq);",
  // `locate` counts itself in and out around the whole span, its jump and its walk.
  "const [locating, setLocating] = createSignal(0, { ownedWrite: true });",
  "setLocating((n) => n + 1);",
  "return await locateHit(hit, live);",
  "setLocating((n) => n - 1);",
]) {
  assert.ok(thread.includes(line), `Thread.tsx's reading effect still reads: ${line}`);
}
// The walk puts the pane away from the end before `locate` counts itself out.
const walkSrc = thread.slice(thread.indexOf("const walkTo = "), thread.indexOf("const locateHit = "));
assert.ok(walkSrc.includes("if (!away()) setAway(true);"), "walkTo puts the pane away from the end");

/**
 * `Thread.tsx`'s `reading` effect, as it is there, over a window (`win`), the thread it is keyed to when there is none
 * (`id`), the pane away from the end or not (`away`), the earliest seq drawn when away (`top`) and the `locate`s running
 * (`locating`): told to `reading`. Made in the caller's root.
 */
function readingEffect({ win, id, away, top, locating, reading }) {
  let readingOf = null;
  let readingSent;
  createEffect(
    () => {
      const w = win();
      const of = w?.thread ?? id();
      if (!w || w.detached) return [of, undefined];
      if (!away()) return [of, w.jumping == null && locating() === 0 ? null : undefined];
      return [of, top()];
    },
    ([id, seq]) => {
      if (readingOf !== id) {
        readingOf = id;
        readingSent = undefined;
      }
      if (seq === undefined || seq === readingSent) return;
      readingSent = seq;
      reading(seq);
    },
  );
}

/**
 * `locate` as `Thread.tsx` runs it: counted in, the jump asked (`jump`) and waited for (`landed`), then the list walked
 * to the hit (`walk`: the pane away from the end), counted out whatever happens.
 */
async function locating(pane, { jump, landed, walk }) {
  pane.setLocating((n) => n + 1);
  try {
    jump?.();
    if (landed && !(await landed())) return false;
    walk?.();
    return true;
  } finally {
    pane.setLocating((n) => n - 1);
  }
}

/**
 * A pane over the real `useThread`: its window (`useThread`'s, with what the test says of it laid over: `win`, none
 * until set), scrolled away from the end or not (`away`), and, away, the earliest seq drawn (`top`).
 */
function pane(first) {
  const [id, setId] = createSignal(first);
  const [win, setWin] = createSignal(undefined);
  const [away, setAway] = createSignal(false);
  const [top, setTop] = createSignal(1);
  const [locatingN, setLocating] = createSignal(0);
  let view, dispose;
  createRoot((d) => {
    dispose = d;
    view = sync.useThread(() => id());
    const merged = () => {
      const base = view.window();
      const over = win();
      return base && over ? { ...base, ...over } : undefined;
    };
    readingEffect({ win: merged, id, away, top, locating: locatingN, reading: view.reading });
  });
  return { setId, setWin, setAway, setTop, setLocating, dispose: () => dispose() };
}
const W = (more = {}) => ({ after: 0, pieces: [], ...more });

test("a pane drawn at the live end on a watch a screen left held up: reading(null) once, clearing the stale readSeq", async () => {
  const p = await fresh();
  const warmer = warm(p, "thr_1");
  // An earlier screen's place left on the shared watch (as a pane gone without its cleanup, or another tab's model).
  warmer.reading(300);
  p.log.length = 0;
  const a = pane("thr_1");
  await settle();
  assert.deepEqual(readings(p), [], "no window yet: nothing said");
  a.setWin(W({ after: 100 }));
  await settle();
  assert.deepEqual(readings(p, "t:thr_1"), [null], "at the end: said once");
  assert.equal(p.subs.get("t:thr_1").readSeq, null, "the stale place cleared");
  // Live pieces, the window moved: still at the end, nothing more said.
  for (let i = 0; i < 5; i++) {
    a.setWin(W({ after: 100 + i, pieces: [{ seq: 400 + i }] }));
    await settle();
  }
  assert.deepEqual(readings(p, "t:thr_1"), [null], "never again while it stays there");
  a.dispose();
  assert.deepEqual(readings(p, "t:thr_1"), [null], "never up: nothing more at cleanup");
  warmer.stop();
});

test("a pane keyed onto a jumping window locates a match: no null while the jump lands with the pane still at the end; walked to it, it says the hit", async () => {
  const p = await fresh();
  const a = pane("thr_1");
  // Drawn while a jump is on its way: no null said yet (`readingSent` unset).
  a.setWin(W({ jumping: 1_700 }));
  await settle();
  assert.deepEqual(readings(p), [], "a jump on its way: no null");
  const done = locating(a, {
    landed: async () => {
      // Landed: the window holds the hit and says no jump on its way, the pane not yet walked (still at the end).
      a.setWin(W({ jumped: 1_700, after: 1_699 }));
      await settle();
      assert.deepEqual(readings(p), [], "no null between the landing and the walk");
      return true;
    },
    walk: () => {
      a.setAway(true);
      a.setTop(1_700);
    },
  });
  assert.equal(await done, true);
  await settle();
  assert.deepEqual(readings(p, "t:thr_1"), [1_700], "the hit, once walked to it, never a null before it");
  a.setAway(false);
  await settle();
  assert.deepEqual(readings(p, "t:thr_1"), [1_700, null], "back at the end");
  a.dispose();
  assert.deepEqual(readings(p, "t:thr_1"), [1_700, null], "already back at the end: no null at cleanup");
});

test("a locate that ends without walking (refused, let go of, or the hit already on screen at the end): null once it is over", async () => {
  const p = await fresh();
  const a = pane("thr_1");
  a.setWin(W({ jumping: 20 }));
  await settle();
  const done = locating(a, {
    landed: async () => {
      a.setWin(W({ jumpFailed: "refused" }));
      await settle();
      assert.deepEqual(readings(p), [], "nothing while it runs");
      return false;
    },
  });
  assert.equal(await done, false);
  await settle();
  assert.deepEqual(readings(p, "t:thr_1"), [null], "at the end once it is over: null, any stale anchor let go of");
  a.dispose();
});

test("overlapping locates: the one let go of ending never ends the newer one's span early", async () => {
  const p = await fresh();
  const a = pane("thr_1");
  a.setWin(W({ jumping: 50 }));
  await settle();
  let landFirst, landSecond;
  const first = locating(a, { landed: () => new Promise((r) => (landFirst = r)) });
  const second = locating(a, {
    landed: () => new Promise((r) => (landSecond = r)),
    walk: () => {
      a.setAway(true);
      a.setTop(60);
    },
  });
  // The second's jump lands; the first (stepped past) ends, not walked.
  a.setWin(W({ jumped: 60, after: 59 }));
  landFirst(false);
  assert.equal(await first, false);
  await settle();
  assert.deepEqual(readings(p), [], "the second still locating: no null");
  landSecond(true);
  assert.equal(await second, true);
  await settle();
  assert.deepEqual(readings(p, "t:thr_1"), [60], "the hit the second walked to, never a null before it");
  a.dispose();
});

test("a pane switched to another thread at the end: the new watch is told null once (said afresh per thread), the old one nothing more", async () => {
  const p = await fresh();
  const warmer2 = warm(p, "thr_2");
  warmer2.reading(55); // the other thread's shared watch held for a reader gone
  p.log.length = 0;
  const a = pane("thr_1");
  a.setWin(W());
  await settle();
  assert.deepEqual(readings(p), [["t:thr_1", null]]);
  a.setId("thr_2");
  await settle();
  assert.deepEqual(readings(p), [["t:thr_1", null], ["t:thr_2", null]], "null for the new thread, though null was the last sent");
  assert.equal(p.subs.get("t:thr_2").readSeq, null, "its stale place cleared");
  assert.equal(p.subs.has("t:thr_1"), false, "the old watch let go of");
  a.dispose();
  warmer2.stop();
});

test("a pane switched to another thread while scrolled up: the old watch is told the reader is gone before its stop, the new one null once at its end", async () => {
  const p = await fresh();
  const warmer = warm(p, "thr_1");
  const a = pane("thr_1");
  a.setWin(W());
  await settle();
  a.setAway(true);
  a.setTop(70);
  await settle();
  assert.deepEqual(readings(p, "t:thr_1"), [null, 70]);
  // Switched: the new thread drawn at its end.
  a.setAway(false);
  a.setId("thr_2");
  await settle();
  assert.deepEqual(readings(p, "t:thr_1"), [null, 70, null], "the old watch told the reader is gone");
  assert.ok(at(p, ["reading", "t:thr_1", null]) >= 0);
  assert.ok(p.log.findLastIndex(([w, k, s]) => w === "reading" && k === "t:thr_1" && s === null) < at(p, ["unthread", "t:thr_1"]), "before its stop");
  assert.equal(p.subs.get("t:thr_1").readSeq, null, "the warmer's watch no longer held");
  assert.deepEqual(readings(p, "t:thr_2"), [null], "the new one told once");
  a.dispose();
  warmer.stop();
});

// ------------------------------------------------------------------------------------------ with the real engine (P2-1)

// The engine as built (`npm --prefix pill/client/sync run build`), driven without a hub as its own tests drive it
// (`thread-window-anchor.test.ts`): the line's sends kept, the hub's frames read in by hand, its windows read back. The
// pane's `reading` effect and `locate`'s count run over it, as `Thread.tsx` runs them.
const T = "thr_01MAANCH0R0000000000000000";
const piece = (seq) => ({ seq, at: seq, block: seq, entry: { kind: "text", text: `p${seq}` } });
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => piece(from + i));
/** A hub's answer to a page, from a thread whose stored pieces are 1..`last`. */
function answer(page, last) {
  const limit = page.limit ?? 400;
  let from, to;
  if (page.around !== undefined) {
    from = Math.max(1, page.around - Math.floor(limit / 2) + 1);
    to = Math.min(last, from + limit - 1);
  } else if (page.after !== undefined) {
    from = page.after + 1;
    to = Math.min(last, page.after + limit);
  } else {
    to = Math.min(last, (page.before ?? last + 1) - 1);
    from = Math.max(1, to - limit + 1);
  }
  return { t: "pieces", req: page.req, thread: T, after: from - 1, pieces: range(from, to), ...(from > 1 ? { has_older: true } : {}), ...(to < last ? { has_newer: true } : {}), ...(page.around !== undefined ? { window: true } : {}) };
}

async function enginePane() {
  const { Engine } = await import(new URL("../../sync/dist/src/engine.js", import.meta.url).href);
  const sent = [];
  const [win, setWin] = createSignal(undefined);
  const post = (m) => {
    if (m?.op !== "values") return;
    for (const v of m.values ?? []) if (v.sub === 1 && v.value && typeof v.value === "object" && "pieces" in v.value) setWin(() => v.value);
  };
  const engine = new Engine({ url: "ws://127.0.0.1:1/", token: "t", post, offline: true, locks: null, saveEvery: 60_000 });
  engine.line.send = (f) => {
    sent.push(f);
    return true;
  };
  engine.ready = true;
  engine.windows = true;
  const read = (f) => engine.frame(f, { wire: 0, json: 0, heard: 0, readMs: 0 });
  const said = [];
  const [away, setAway] = createSignal(false);
  const [top, setTop] = createSignal(1);
  const [locatingN, setLocating] = createSignal(0);
  let dispose;
  createRoot((d) => {
    dispose = d;
    readingEffect({
      win,
      id: () => T,
      away,
      top,
      locating: locatingN,
      reading: (seq) => {
        said.push(seq);
        engine.handle({ op: "reading", sub: 1, seq });
      },
    });
  });
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await Promise.resolve();
      await Promise.resolve();
      engine.flush();
      flush();
      await new Promise((r) => setTimeout(r, 0));
    }
  };
  const view = () => {
    const w = win();
    assert.ok(w, "a window was posted");
    return w;
  };
  const holds = (seq) => view().pieces.some((p) => p.seq === seq);
  const live = async (from, to) => {
    for (let seq = from; seq <= to; seq++) read({ t: "piece", thread: T, p: piece(seq) });
    await settle();
  };
  return {
    engine, sent, read, said, settle, view, holds, live, setAway, setTop, setLocating,
    pages: () => sent.filter((f) => f.t === "page"),
    stop: () => {
      dispose();
      engine.stop();
    },
  };
}

for (const c of [
  // An older page read back to the hit: 2,001..2,250 held, a jump to 1,700.
  { name: "an older page read back to the hit", after: 2_000, count: 250, hit: 1_700, last: 2_250, page: true, landed: { after: 1_699, n: 551 } },
  // A hit held already: 1,001..1,700 held, a jump to 1,050.
  { name: "a hit already held", after: 1_000, count: 700, hit: 1_050, last: 1_700, page: false, landed: { after: 1_049, n: 651 } },
]) {
  test(`real engine, ${c.name}, the pane keyed onto a jumping window: the anchor holds and the hit stays until the walk, then the reader is at it`, async () => {
    const r = await enginePane();
    try {
      // Opened by a match: the jump asked before the thread's pieces came, so the pane is drawn onto a jumping window
      // and has said nothing yet.
      r.engine.handle({ op: "sub", sub: 1, what: { thread: T, limit: 200 } });
      r.setLocating((n) => n + 1);
      assert.equal(r.engine.jumpTo(T, c.hit), "pending");
      r.read({ t: "pieces", thread: T, after: c.after, pieces: range(c.after + 1, c.after + c.count), live: true });
      await r.settle();
      if (c.page) {
        assert.equal(r.view().jumping, c.hit, "on its way");
        const asked = r.pages().at(-1);
        assert.equal(asked.before, c.after + 1);
        r.read(answer(asked, c.last));
        await r.settle();
      }
      // Landed, the pane still at the end and not yet walked: no null, the anchor held, the hit kept.
      assert.equal(r.view().jumped, c.hit);
      assert.equal(r.view().jumping, undefined);
      assert.deepEqual(r.said, [], "no null between the landing and the walk");
      assert.equal(r.view().after, c.landed.after);
      assert.equal(r.view().pieces.length, c.landed.n, "never cut back to 300");
      assert.ok(r.holds(c.hit), "the hit stays in the window");
      // Walked to it, then counted out: the reader is at the hit.
      r.setAway(true);
      r.setTop(c.hit);
      r.setLocating((n) => n - 1);
      await r.settle();
      assert.deepEqual(r.said, [c.hit]);
      assert.equal(r.engine.anchorRead.get(T), c.hit, "seen at the anchor");
      await r.live(c.last + 1, c.last + 300);
      assert.equal(r.view().after, c.landed.after, "kept from the hit as live pieces come");
      assert.ok(r.holds(c.hit));
      // Back at the end: let go of, cut back to the watch's bound.
      r.setAway(false);
      await r.settle();
      assert.deepEqual(r.said, [c.hit, null]);
      assert.equal(r.view().jumped, undefined);
      assert.equal(r.view().pieces.length, 300);
    } finally {
      r.stop();
    }
  });

  test(`real engine, ${c.name}: a locate that ends without walking says null then, and R2a lets go of the anchor`, async () => {
    const r = await enginePane();
    try {
      r.engine.handle({ op: "sub", sub: 1, what: { thread: T, limit: 200 } });
      r.setLocating((n) => n + 1);
      r.engine.jumpTo(T, c.hit);
      r.read({ t: "pieces", thread: T, after: c.after, pieces: range(c.after + 1, c.after + c.count), live: true });
      await r.settle();
      if (c.page) {
        r.read(answer(r.pages().at(-1), c.last));
        await r.settle();
      }
      assert.deepEqual(r.said, []);
      assert.ok(r.holds(c.hit));
      // Let go of (a later press, the bar closed) with the pane still at the end: counted out, never walked.
      r.setLocating((n) => n - 1);
      await r.settle();
      assert.deepEqual(r.said, [null]);
      assert.equal(r.view().jumped, undefined, "let go of");
      assert.equal(r.view().pieces.length, 300, "the watch's bound again");
    } finally {
      r.stop();
    }
  });
}
