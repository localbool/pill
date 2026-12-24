// Older pieces of a thread, read in so its opening message is never out of reach. A turn of hundreds of actions folds
// into a few rows: the thread's first window (its last 200 pieces) can draw shorter than the pane, so nothing scrolls,
// and the opening message used to be gone. Older pieces are now read in on their own while the top of the thread is
// on screen (once per window, at most MAX_AUTO_PAGES times per open: autoMore.ts), never for a thread that fills the
// pane, and Show earlier at the top reads in more whatever came before. Older pieces that join the turn at the top
// give it another key: the turn on screen stays where it was (virtual.ts). The guard and the list with no page; then
// real threads against a real hub, in a headless Chrome, with no scroll and no key from the reader unless said.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";
import { openAppWithRoom as openApp } from "./browser.mjs";

const J = JSON.stringify;

const { autoMore, nearTop, newPager, resetPager, MAX_AUTO_PAGES, NEAR_TOP, AHEAD_VIEWS, AHEAD_MIN } = await load("thread/autoMore");

const win = (after, pieces, more = true, extra = {}) => ({ after, pieces: Array.from({ length: pieces }), more, loading: false, ...extra });

test("older pieces are asked for once per window, near the top, with the first turn drawn", () => {
  const p = newPager();
  assert.equal(autoMore(p, 0, win(400, 200), 0), true, "the top on screen: asked");
  assert.equal(autoMore(p, 0, win(400, 200), 0), false, "the same window (a line down, an ask that failed): not asked again");
  assert.equal(autoMore(p, 0, win(200, 400), 0), true, "a new window: asked again");
  const q = newPager();
  assert.equal(autoMore(q, 3, win(400, 200), 0), false, "the first turn not drawn");
  assert.equal(autoMore(q, 0, win(0, 200, false), 0), false, "the thread's start is here");
  assert.equal(autoMore(q, 0, win(400, 200, true, { loading: true }), 0), false, "older pieces on the way");
  assert.equal(autoMore(q, 0, win(400, 200, true, { failed: "gone" }), 0), false, "the thread failed to open");
  assert.equal(autoMore(q, 0, win(400, 200), NEAR_TOP), false, "the screen not near the top");
  assert.equal(autoMore(q, 0, undefined, 0), false, "no window yet");
  assert.equal(autoMore(q, 0, win(400, 200), NEAR_TOP - 1), true);
});

test("only so many pages are read in on their own; the reader's scroll or Show earlier asks again", () => {
  const p = newPager();
  let asked = 0;
  for (let i = 0; i < MAX_AUTO_PAGES * 3; i++) if (autoMore(p, 0, win(50_000 - i * 200, 200 + i * 200), 0)) asked++;
  assert.equal(asked, MAX_AUTO_PAGES, "a pathological run of work never pages without end");
  const last = win(1_000, 9_000);
  assert.equal(autoMore(p, 0, last, 0), false, "capped");
  resetPager(p);
  assert.equal(autoMore(p, 0, last, 0), true, "asked again once reset");
  assert.equal(autoMore(p, 0, last, 0), false, "and once per window still");
  resetPager(p);
  assert.equal(autoMore(p, 0, last, 0), true, "a reset forgets the window too: Show earlier tries a failed one again");
});

test("scrolled up, older pieces are asked for ahead of the window's top: within AHEAD_VIEWS screens of turns above those drawn, never held at the end", () => {
  const view = 900;
  const edge = Math.max(AHEAD_MIN, AHEAD_VIEWS * view);
  assert.equal(nearTop(4, 5_000, { above: edge - 1, view, held: false }), true, "just inside the ahead zone");
  assert.equal(nearTop(4, 5_000, { above: edge, view, held: false }), false, "at its edge: not yet");
  assert.equal(nearTop(4, 5_000, { above: 10, view, held: true }), false, "held at the end (a thread opening, a reply streaming): never");
  assert.equal(nearTop(4, 0), false, "turns above those drawn, and not told where the screen is: never");
  // A short screen: never less than AHEAD_MIN ahead.
  assert.equal(nearTop(4, 5_000, { above: AHEAD_MIN - 1, view: 300, held: false }), true, `a short screen asks ${AHEAD_MIN}px ahead`);
  assert.equal(nearTop(0, NEAR_TOP - 1), true, "the first turn drawn, the top near: as before");
  assert.equal(nearTop(0, NEAR_TOP, { above: 0, view, held: false }), false, "the first turn drawn: the screen's top decides");
  const p = newPager();
  const w = win(400, 200);
  const ahead = { above: 100, view, held: false };
  assert.equal(autoMore(p, 4, w, 5_000, MAX_AUTO_PAGES, ahead), true, "asked ahead");
  assert.equal(autoMore(p, 4, w, 5_000, MAX_AUTO_PAGES, { ...ahead, held: true }), false, "held at the end");
});

test("ahead of the window's top, the reader's scrolls never ask again for a window already asked from (a line down, a page that failed)", () => {
  const p = newPager();
  const w = win(400, 200);
  const ahead = { above: 100, view: 900, held: false };
  let asked = 0;
  // A fling through the ahead zone: a scroll a frame, each one the reader's own (`onScroll` resets the count only).
  for (let i = 0; i < 60; i++) {
    resetPager(p, true);
    if (autoMore(p, 4, w, 5_000, MAX_AUTO_PAGES, ahead)) asked++;
  }
  assert.equal(asked, 1, "asked once for the window");
  // The window moved on (a page came): asked for the next one.
  assert.equal(autoMore(p, 4, win(200, 400), 5_000, MAX_AUTO_PAGES, ahead), true);
  // At the window's top (the first turn drawn) the reader's scroll forgets it, as before: Show earlier's way.
  resetPager(p);
  assert.equal(autoMore(p, 0, win(200, 400), 0), true, "asked again at the top once the reader scrolls there");
});

test("while the thread is still opening, nothing is asked on its own (the first turn drawn or not); once it has opened, asked as before", () => {
  const view = 900;
  const w = win(400, 200);
  // The first turn drawn, the top on screen.
  const p = newPager();
  const top = { above: 0, view, held: false, opening: true };
  assert.equal(nearTop(0, 0, top), false, "opening, the first turn drawn: not near the top");
  for (let i = 0; i < 5; i++) assert.equal(autoMore(p, 0, w, 0, MAX_AUTO_PAGES, top), false, "opening: not asked");
  assert.deepEqual(p, newPager(), "a check while opening counts nothing and remembers no window");
  assert.equal(autoMore(p, 0, w, 0, MAX_AUTO_PAGES, { ...top, opening: false }), true, "opened: asked");
  assert.equal(p.cursor, `400:200`);
  assert.equal(p.pages, 1);
  // Turns above those drawn, within the ahead zone (Back from Expanded, the live tail put back).
  const q = newPager();
  const ahead = { above: 100, view, held: false, opening: true };
  assert.equal(nearTop(4, 5_000, ahead), false, "opening, turns above: not near");
  for (let i = 0; i < 5; i++) assert.equal(autoMore(q, 4, w, 5_000, MAX_AUTO_PAGES, ahead), false, "opening: not asked ahead");
  assert.equal(q.cursor, null, "no window remembered while opening");
  assert.equal(q.pages, 0, "no page counted while opening");
  assert.equal(autoMore(q, 4, w, 5_000, MAX_AUTO_PAGES, { ...ahead, opening: false }), true, "opened: asked ahead");
  assert.equal(q.pages, 1);
  // Told nothing of the opening: as before.
  assert.equal(nearTop(0, 0, { above: 0, view, held: false }), true, "no `opening`: as before");
  assert.equal(nearTop(0, NEAR_TOP - 1), true, "no `ahead` at all: as before");
});

test("a pane of no height (hidden, collapsed) asks for nothing on its own, whatever its scroll says", () => {
  const w = win(400, 200);
  const p = newPager();
  for (const view of [0, -1]) {
    assert.equal(nearTop(0, 0, { above: 0, view, held: false }), false, `view ${view}, the first turn drawn: not near`);
    assert.equal(nearTop(4, 0, { above: 0, view, held: false }), false, `view ${view}, turns above: not near`);
    assert.equal(autoMore(p, 0, w, 0, MAX_AUTO_PAGES, { above: 0, view, held: false }), false, `view ${view}: not asked`);
  }
  assert.deepEqual(p, newPager(), "nothing counted, no window remembered");
  assert.equal(autoMore(p, 0, w, 0, MAX_AUTO_PAGES, { above: 0, view: 1, held: false }), true, "shown again: asked");
});

// The browser's Solid, so effects run (Node's export is the server build).
const SOLID = import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js");
const solid = await import(SOLID);
const { useVirtual, BETWEEN } = await load("thread/virtual", { "solid-js": `import { createEffect, createMemo, createSignal, flush, onCleanup } from ${J(SOLID)};` });
globalThis.CSS ??= { escape: (s) => s };
globalThis.requestAnimationFrame ??= (f) => setTimeout(f, 0);
globalThis.cancelAnimationFrame ??= (h) => clearTimeout(h);

const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle(n = 10) {
  for (let i = 0; i < n; i++) {
    solid.flush();
    await tick();
  }
}

/** A thread's scroller, laid out: each turn a `[data-k]` node `h` tall with what comes before the next. */
function pane(turns, height = 600) {
  const el = { scrollTop: 0, clientHeight: height, clientWidth: 800, turns };
  const nodes = () => {
    let top = 0;
    return el.turns.map((t) => {
      const n = { dataset: { k: t.k }, offsetTop: top, offsetHeight: t.h - BETWEEN };
      top += t.h;
      return n;
    });
  };
  Object.defineProperty(el, "scrollHeight", { get: () => el.turns.reduce((a, t) => a + t.h, 0) });
  el.querySelectorAll = () => nodes();
  el.querySelector = (sel) => nodes().find((n) => n.dataset.k === /data-k="([^"]*)"/.exec(sel)?.[1]) ?? null;
  return el;
}

/** A list on the scroller, its window starting after stored piece `from` (300 unless said). */
async function listOn(el, from = 300) {
  const [items, setItems] = solid.createSignal(el.turns.map((t) => ({ k: t.k })), { ownedWrite: true });
  const [after, setAfter] = solid.createSignal(from, { ownedWrite: true });
  let v;
  const dispose = solid.createRoot((d) => {
    v = useVirtual({ items, key: (t) => t.k, scroller: () => el, atEnd: () => false, after });
    return d;
  });
  await settle();
  return {
    v,
    dispose,
    /** The scroller laid out anew, and the list given its turns; `from`, the window's start, when older pieces came. */
    async become(turns, from = after()) {
      el.turns = turns;
      setAfter(from);
      setItems(turns.map((t) => ({ k: t.k })));
      await settle();
    },
  };
}

test("older pieces that join the turn at the top of the screen keep what is on screen where it was", async () => {
  // The top turn's start was not in the window (keyed by its first piece there, t300); older pieces join it, and it
  // is keyed by its start (t2) under the opening message.
  const el = pane([{ k: "t300", h: 400 }, { k: "m400", h: 100 }, { k: "t401", h: 400 }]);
  const l = await listOn(el);
  el.scrollTop = 250;
  l.v.scrolled();
  await settle();
  // m400 was 150 below the screen's top.
  await l.become([{ k: "m1", h: 100 }, { k: "t2", h: 700 }, { k: "m400", h: 100 }, { k: "t401", h: 400 }], 0);
  assert.equal(el.scrollTop, 800 - 150, "the next turn still drawn holds the screen");
  l.dispose();
});

test("with no turn on screen left, the screen moves down by what was read in above", async () => {
  const el = pane([{ k: "t300", h: 400 }]);
  const l = await listOn(el);
  el.scrollTop = 100;
  l.v.scrolled();
  await settle();
  await l.become([{ k: "m1", h: 100 }, { k: "t2", h: 700 }], 0);
  assert.equal(el.scrollTop, 100 + 400);
  l.dispose();
});

test("turns that take other keys in place, with no older pieces read in, leave the screen where it is", async () => {
  // The opening message edited: its other version is another message, and the turn after it another turn, both
  // newly keyed, with the window's start where it was. Nothing was read in above: the screen does not move.
  const el = pane([{ k: "m1", h: 100 }, { k: "t2", h: 700 }]);
  const l = await listOn(el, 0);
  el.scrollTop = 250;
  l.v.scrolled();
  await settle();
  await l.become([{ k: "m5", h: 160 }, { k: "t6", h: 900 }]);
  assert.equal(el.scrollTop, 250, "another version shown: the screen is not moved by the change in height");
  l.dispose();

  // The same change of keys with older pieces read in above (the window's start dropping from 300 to 0) still moves
  // the screen down by what was added.
  const el2 = pane([{ k: "t300", h: 400 }]);
  const l2 = await listOn(el2, 300);
  el2.scrollTop = 250;
  l2.v.scrolled();
  await settle();
  await l2.become([{ k: "m1", h: 160 }, { k: "t2", h: 900 }], 0);
  assert.equal(el2.scrollTop, 250 + (1060 - 400), "older pieces read in: the screen moves down by them");
  l2.dispose();
});

test("a turn that keeps its key still holds the screen itself", async () => {
  const el = pane([{ k: "m400", h: 100 }, { k: "t401", h: 400 }]);
  const l = await listOn(el);
  el.scrollTop = 50;
  l.v.scrolled();
  await settle();
  await l.become([{ k: "m1", h: 100 }, { k: "t2", h: 500 }, { k: "m400", h: 100 }, { k: "t401", h: 400 }], 0);
  assert.equal(el.scrollTop, 600 + 50);
  l.dispose();
});

// --- In a browser, against a real hub ----------------------------------------------------------------------------

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (what) => console.log(`step: ${what}`);
/** What asks the stand-in node for a long run of work, word for word (demo/seed.mjs `LONG_RUN_ASK`). */
const LONG_RUN_ASK = "show me a long run of work";

async function eventually(f, what, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v) return v;
    if (Date.now() > end) throw new Error(`not in time: ${what}`);
    await sleep(200);
  }
}

/** A discussion that asked for `text` and holds every piece of its answer, not yet opened on this device. */
async function told(app, project, title, text, pieces) {
  cmd(app.hub, "thread.create", { project, title, harness: "claude-code" });
  const id = await eventually(() => rows(app.hub, "thread").find((t) => t.project === project && t.title === title)?.id, `${title} made`);
  cmd(app.hub, "thread.send", { thread: id, text });
  await eventually(
    () => {
      const t = rows(app.hub, "thread").find((x) => x.id === id);
      return t && Number(t.last_seq ?? 0) >= pieces && !t.turn && t.state !== "running" && t.state !== "queued";
    },
    `${title}: every piece told`,
    240_000,
  );
  return id;
}

const msgs = `document.querySelector('.th .msgs')`;
const opening = (text) => `[...document.querySelectorAll('.th article.me')].find((e) => e.textContent.includes(${J(text)}))`;
const held = (id) => `__pill.the().thread(${J(id)})`;
/** Input the reader gave the page (wheel, keys, pointer, touch): none unless the test gives it. */
const INPUTS = `(() => { window.__input = 0; for (const e of ['wheel', 'keydown', 'pointerdown', 'touchstart']) addEventListener(e, () => window.__input++, { capture: true }); return true; })()`;

test("a thread whose last turn ran hundreds of actions opens with its first message, and reads in no more than it needs", async (t) => {
  const app = await openApp({ long: 1, entries: 400, width: 1280, height: 800, signal: t.signal });
  try {
    const project = app.world.projects[0];
    await app.run(INPUTS);

    step("one message, then a turn of 240 actions compacted twice: more pieces than a first window, folded into a few rows");
    const short = await told(app, project, "A long run of work", LONG_RUN_ASK, 240);
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(short)} } })`);
    await app.until(`!!(${opening(LONG_RUN_ASK)})`, 30_000);
    const w = await app.run(`(() => { const w = ${held(short)}; return { after: w.after, more: w.more, n: w.pieces.length }; })()`);
    assert.equal(w.after, 0, `the thread's start was read in: ${J(w)}`);
    assert.equal(w.more, false);
    assert.ok(w.n > 200, `more than the first window: ${w.n}`);
    const box = await app.run(`(() => { const r = ${opening(LONG_RUN_ASK)}.getBoundingClientRect(), m = ${msgs}.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, mTop: m.top, mBottom: m.bottom }; })()`);
    assert.ok(box.top >= box.mTop - 1 && box.bottom <= box.mBottom + 1, `the opening message is on screen without a scroll: ${J(box)}`);
    assert.equal(await app.run(`!!document.querySelector('.th .th-earlier')`), false, "nothing older left to show");
    // Nothing is above it: the first turn gets no gap for what is not shown. "Loading earlier…" is said by the app's
    // announcer, so the list holds no live region (the pane goes inert whole behind a modal).
    const top = await app.run(`(() => { const m = ${msgs}, o = ${opening(LONG_RUN_ASK)}; return { first: m.firstElementChild === o, margin: getComputedStyle(o).marginTop, live: m.querySelectorAll(':scope > :is([aria-live]:not([aria-live=off]), [role=status], [role=alert], [role=log], output)').length }; })()`);
    assert.equal(top.first, true, `the opening message is the list's first child: ${J(top)}`);
    assert.equal(top.margin, "0px", `nothing above it, so no gap: ${J(top)}`);
    assert.equal(top.live, 0, `the list holds no live region of its own: ${J(top)}`);

    step("a long thread that fills the pane opens at its end and reads in nothing more");
    const long = app.world.long[0];
    await eventually(() => {
      const t = rows(app.hub, "thread").find((x) => x.id === long);
      return t && Number(t.last_seq ?? 0) > 300 && !t.turn && t.state !== "running";
    }, "the long history told", 120_000);
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(long)} } })`);
    const gap = `(${msgs}.scrollHeight - ${msgs}.scrollTop - ${msgs}.clientHeight)`;
    await app.until(`${msgs} && ${held(long)} && ${msgs}.scrollHeight > ${msgs}.clientHeight * 2 && ${gap} < 2`, 30_000);
    await sleep(2_000);
    const lw = await app.run(`(() => { const w = ${held(long)}; return { n: w.pieces.length, more: w.more, loading: w.loading }; })()`);
    assert.equal(lw.n, 200, `only its first window: ${J(lw)}`);
    assert.equal(lw.more, true);
    assert.equal(lw.loading, false, "and nothing on the way");
    assert.equal(await app.run(`!!document.querySelector('.th .th-earlier')`), false, "the top is not drawn: no Show earlier");
    assert.equal(await app.run(`window.__input`), 0, "no input from the reader so far");

    step("scrolled up to its top by the reader: older pieces read in, and the screen is not thrown to the top");
    const at = await app.run(`(() => { const r = ${msgs}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    for (let i = 0; i < 80; i++) {
      await app.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: at.x, y: at.y, deltaX: 0, deltaY: -1500 });
      if (await app.run(`${held(long)}.pieces.length > 200`)) break;
      await sleep(60);
    }
    await app.until(`${held(long)}.pieces.length > 200 && !${held(long)}.loading`, 15_000);
    await sleep(500);
    assert.ok((await app.run(`${msgs}.scrollTop`)) > 0, "what was read in went above the screen");
  } finally {
    await app.close();
  }
});

test("a thread of a few tall turns that fills the pane opens at its end and reads in no older pieces", async (t) => {
  const app = await openApp({ width: 1280, height: 800, signal: t.signal });
  try {
    const project = app.world.projects[0];
    await app.run(INPUTS);

    step("two turns of 120 actions, each ending in a reply taller than the pane: past the first window, a few turns drawn");
    const ask = `${LONG_RUN_ASK}: 120 actions, tall`;
    const id = await told(app, project, "Tall turns", ask, 120);
    const firstSeq = Number(rows(app.hub, "thread").find((x) => x.id === id).last_seq);
    cmd(app.hub, "thread.send", { thread: id, text: ask });
    await eventually(
      () => {
        const t = rows(app.hub, "thread").find((x) => x.id === id);
        return t && Number(t.last_seq ?? 0) >= firstSeq + 123 && !t.turn && t.state !== "running" && t.state !== "queued";
      },
      "the second turn told",
      240_000,
    );

    step("opened: held at its end before older pieces are thought of, so none are asked for");
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(id)} } })`);
    const gap = `(${msgs}.scrollHeight - ${msgs}.scrollTop - ${msgs}.clientHeight)`;
    await app.until(`${msgs} && ${held(id)} && !${held(id)}.loading && ${msgs}.querySelectorAll(':scope > [data-k]').length > 0 && ${gap} < 2`, 30_000);
    await sleep(2_000);
    const w = await app.run(`(() => { const w = ${held(id)}; return { n: w.pieces.length, more: w.more, loading: w.loading }; })()`);
    assert.equal(w.more, true, J(w));
    assert.equal(w.loading, false, J(w));
    assert.equal(w.n, 200, `only its first window: ${J(w)}`);
    const laid = await app.run(`(() => { const m = ${msgs}; return { turns: m.querySelectorAll(':scope > [data-k]').length, spacer: !!m.querySelector(':scope > .vsp'), earlier: !!m.querySelector(':scope > .th-earlier'), over: m.scrollHeight - m.clientHeight, top: m.scrollTop, gap: m.scrollHeight - m.scrollTop - m.clientHeight }; })()`);
    assert.ok(laid.turns <= 4, `a few turns: ${J(laid)}`);
    assert.equal(laid.spacer, false, `every turn drawn, the first among them: ${J(laid)}`);
    assert.equal(laid.earlier, true, `the way to older turns is drawn at the top: ${J(laid)}`);
    assert.ok(laid.over >= 200, `taller than the pane by 200 or more: ${J(laid)}`);
    assert.ok(laid.gap < 2 && laid.top >= 200, `at its end, far from its top: ${J(laid)}`);
    assert.equal(await app.run(`window.__input`), 0, "no input from the reader");
  } finally {
    await app.close();
  }
});

/** A thread past the pages read in on their own, opened: Show earlier drawn at its top, and where to press it. */
async function capped(app, title) {
  const project = app.world.projects[0];
  await app.run(INPUTS);
  // 2,600 actions: past the first window and MAX_AUTO_PAGES more (200 + 10 x 200), still a few rows.
  const id = await told(app, project, title, `${LONG_RUN_ASK}: 2600 actions`, 2_600);
  await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(id)} } })`);

  step("read in on their own up to the cap, then Show earlier at the top");
  const cap = 200 * (1 + MAX_AUTO_PAGES);
  await app.until(`${held(id)} && ${held(id)}.pieces.length >= ${cap} && !${held(id)}.loading && !!document.querySelector('.th .th-earlier button')`, 60_000);
  // Nothing more comes on its own.
  await sleep(2_000);
  const now = await app.run(`(() => { const w = ${held(id)}; return { n: w.pieces.length, more: w.more, loading: w.loading }; })()`);
  assert.equal(now.more, true, J(now));
  assert.equal(now.loading, false, J(now));
  assert.equal(now.n, cap, `the first window and ${MAX_AUTO_PAGES} pages: ${J(now)}`);
  assert.equal(await app.run(`!!(${opening(LONG_RUN_ASK)})`), false, "the opening message is further back");
  assert.equal(await app.run(`window.__input`), 0, "all of it with no input from the reader");
  // Still drawn at the top once nothing more comes on its own; if not, how the pane stands says why.
  const laid = `(() => { const m = ${msgs}, w = ${held(id)}; return { spacer: !!m.querySelector(':scope > .vsp'), earlier: !!m.querySelector(':scope > .th-earlier'), turns: m.querySelectorAll(':scope > [data-k]').length, top: m.scrollTop, height: m.scrollHeight, view: m.clientHeight, more: w.more, loading: w.loading, n: w.pieces.length }; })()`;
  try {
    await app.until(`!!document.querySelector('.th .th-earlier button')`, 10_000);
  } catch (e) {
    throw new Error(`Show earlier is not drawn: ${J(await app.run(laid))}`, { cause: e });
  }
  const button = await app.run(`(() => { const b = document.querySelector('.th .th-earlier button'); const r = b.getBoundingClientRect(); return { text: b.textContent.trim(), type: b.type, x: r.left + r.width / 2, y: r.top + r.height / 2, h: r.height }; })()`);
  return { id, button };
}

/** Watches Show earlier once pressed: the button as it was the first moment it said it loads, and what was said. With
 * `away`, the reader switches app or tab that moment: the button gets a `focusout` with nowhere next, still focused. */
const watchEarlier = (away = false) => `(() => {
  const b = document.querySelector('.th .th-earlier button');
  window.__earlier = { button: b, swapped: 0, loading: null, said: new Set(), away: null };
  const status = document.querySelector('[data-announcer=polite]');
  const watch = new MutationObserver(() => {
    const now = document.querySelector('.th .th-earlier button');
    if (now && now !== b) window.__earlier.swapped++;
    // A page can come and go between two looks.
    if (!window.__earlier.loading && now?.getAttribute('aria-disabled') === 'true') {
      window.__earlier.loading = { same: now === b, text: now.textContent.trim(), disabled: now.disabled, focused: document.activeElement === now, status: status?.getAttribute('aria-live') ?? null, button: { opacity: getComputedStyle(now).opacity, animation: getComputedStyle(now).animationName }, bar: { opacity: getComputedStyle(now.parentElement).opacity, animation: getComputedStyle(now.parentElement).animationName }, words: getComputedStyle(now.querySelector('.th-earlier-l')).animationName };
      if (${away}) {
        now.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
        window.__earlier.away = { focused: document.activeElement === now, bar: !!now.closest('.th-earlier') };
      }
    }
    if (status?.textContent) window.__earlier.said.add(status.textContent);
  });
  watch.observe(document.querySelector('.th .msgs'), { subtree: true, childList: true, characterData: true, attributes: true });
  watch.observe(status, { subtree: true, childList: true, characterData: true });
  return true;
})()`;

const press = async (app, at) => {
  for (const type of ["mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: 1 });
};
const frame = `new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`;
/** Where the focus is: on the page, or in the thread (and the turn's own tabindex). */
const focusNow = `(() => { const a = document.activeElement; return { body: a === document.body, inThread: !!a?.closest('.th .msgs'), k: a?.dataset?.k ?? null, tabindex: a?.getAttribute('tabindex') ?? null }; })()`;

test("past the pages read in on their own, Show earlier reads in more until the first message", async (t) => {
  const app = await openApp({ width: 1280, height: 800, signal: t.signal });
  try {
    const { id, button } = await capped(app, "A very long run of work");
    assert.equal(button.text, "Show earlier");
    assert.equal(button.type, "button");
    assert.ok(button.h >= 32, `a target to press: ${button.h}`);

    step("Show earlier pressed: one button the whole while, saying it loads, until the first message");
    // Motion on, so the pulse runs: only the words pulse, never the button and its focus ring.
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
    await app.run(watchEarlier());
    await press(app, button);
    await app.until(`!!window.__earlier.loading`, 15_000);
    const loadingNow = await app.run(`window.__earlier.loading`);
    assert.equal(loadingNow.same, true, `the same button while it loads: ${J(loadingNow)}`);
    assert.equal(loadingNow.text, "Loading earlier…");
    assert.equal(loadingNow.disabled, false, "aria-disabled, not disabled: it keeps the focus");
    assert.equal(loadingNow.focused, true, `the pressed button keeps the focus: ${J(loadingNow)}`);
    assert.equal(loadingNow.status, "polite");
    await app.until(`!!(${opening(LONG_RUN_ASK)})`, 60_000);
    assert.equal(await app.run(`${held(id)}.after`), 0);
    assert.equal(await app.run(`!!document.querySelector('.th .th-earlier')`), false);
    const seen = await app.run(`({ swapped: window.__earlier.swapped, said: [...window.__earlier.said] })`);
    assert.equal(seen.swapped, 0, `never another button: ${J(seen)}`);
    assert.ok(seen.said.includes("Loading earlier…"), `said to a screen reader: ${J(seen)}`);
    const focus = await app.run(`(() => { window.__tookFocus = document.activeElement; return ${focusNow}; })()`);
    assert.equal(focus.body, false, `the focus did not drop to the page: ${J(focus)}`);
    assert.equal(focus.inThread, true, `it went to the first turn: ${J(focus)}`);
    assert.equal(focus.tabindex, "-1", `made focusable to take it: ${J(focus)}`);

    // Each its own subtest, so one failing never hides another: every one is seen failing on the code before it.
    await t.test("the reader switches app or tab: the turn keeps its tabindex and the focus", async () => {
      // A window losing the focus: `blur` on the turn while it is still the active element.
      await app.run(`window.__tookFocus.dispatchEvent(new FocusEvent('blur')); true`);
      await app.run(frame);
      const away = await app.run(`(() => { const a = window.__tookFocus; return { tabindex: a.getAttribute('tabindex'), focused: document.activeElement === a }; })()`);
      assert.equal(away.tabindex, "-1", `still focusable while it has the focus: ${J(away)}`);
      assert.equal(away.focused, true, `the focus stays on the turn: ${J(away)}`);
    });

    await t.test("the focus moves on: the turn is not left focusable, so a later click inside it does not focus the whole turn", async () => {
      await app.run(`window.__tookFocus.focus({ preventScroll: true }); window.__tookFocus.blur(); true`);
      const after = await app.run(`(() => { const a = window.__tookFocus; return { connected: a.isConnected, tabindex: a.getAttribute('tabindex') }; })()`);
      assert.equal(after.tabindex, null, `tabindex gone once it lost the focus: ${J(after)}`);
    });

    await t.test("while it loads, only its words pulse: the bar and button, and the focus ring, stay whole", () => {
      assert.deepEqual(loadingNow.bar, { opacity: "1", animation: "none" }, `the bar does not fade, its focus ring with it: ${J(loadingNow)}`);
      assert.deepEqual(loadingNow.button, { opacity: "1", animation: "none" }, `nor the button: ${J(loadingNow)}`);
      assert.equal(loadingNow.words, "th-wait", `its words pulse: ${J(loadingNow)}`);
    });
  } finally {
    await app.close();
  }
});

test("the reader switches app or tab while Show earlier loads: the focus still goes to the first turn", async (t) => {
  const app = await openApp({ width: 1280, height: 800, signal: t.signal });
  try {
    const { id, button } = await capped(app, "Switched away from");

    step("Show earlier pressed, and the window loses the focus the moment it loads: the button keeps it");
    await app.run(watchEarlier(true));
    await press(app, button);
    await app.until(`!!window.__earlier.away`, 15_000);
    const away = await app.run(`window.__earlier.away`);
    assert.deepEqual(away, { focused: true, bar: true }, `still the active element, in the bar still there: ${J(away)}`);

    step("the last page read in, the bar gone with the focus in it: the first turn takes it, not the page");
    await app.until(`!!(${opening(LONG_RUN_ASK)})`, 60_000);
    assert.equal(await app.run(`${held(id)}.after`), 0);
    assert.equal(await app.run(`!!document.querySelector('.th .th-earlier')`), false);
    await app.run(frame);
    const focus = await app.run(focusNow);
    assert.equal(focus.body, false, `the focus did not drop to the page: ${J(focus)}`);
    assert.equal(focus.inThread, true, `it went to the first turn: ${J(focus)}`);
  } finally {
    await app.close();
  }
});
