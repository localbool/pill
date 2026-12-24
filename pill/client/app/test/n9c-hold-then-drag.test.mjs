// A held finger on a sidebar row is both its context menu's (Wave N9c, kit/ContextMenuHost.tsx: 420ms) and its drag's
// (attach/drag.ts `pointerRefDrag`: lifted at 350ms, dragged by a move), as iOS has a menu and a drag on one hold:
//
//   a. Held past 420ms and let go where it is: the menu stays, under the finger; a still finger's jitter (2px) is the
//      menu's too; the lift opens nothing. A tap on the scrim closes it, and a swipe on a row opens its tray after.
//   b. Held past 420ms (the menu up), then moved on: the menu goes at once (no scrim left over the list) and the row is
//      put in order where it is let go, with nothing of the drag or the menu left after.
//   c. Held past 420ms, then moved onto the composer: the menu goes, the box is ringed, and the row lands as a chip.
//   d. Lifted (350ms) with the menu still to come (420ms): a jitter of 3px or less is the menu's, which opens; a move
//      past it drags at once, and the menu never comes. The menu's timer is held back for this (`HOLD_MENU_BACK`), so
//      the 70ms between the two is as long as the test needs it.
//   e. The browser takes the finger away (a real `touchCancel`) with the menu up: nothing is lifted, the menu stays and
//      closes as ever, and the next hold drags.
//   f. A project along the rail: held into its menu, then moved, it is put in order as a discussion is. An outcome's row
//      has no menu of its own: held as long, it only drags.
//
// Headless Chrome against a real hub (demo/run.mjs), a finger at 834x1194 (an iPad) and 390x844 (a phone).

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (what) => console.log(`step: ${what}`);
const skip = process.env.CHROME ? false : "CHROME is not set (a headless Chrome and a release pill-hub run the app)";

const FINGER = [
  { name: "hover", value: "none" },
  { name: "pointer", value: "coarse" },
  { name: "any-hover", value: "none" },
  { name: "any-pointer", value: "coarse" },
];
const MSG = `document.querySelector('form.comp #msg')`;
const VALUE = `(${MSG}?.value ?? null)`;
const RING = `!!document.querySelector('form.comp.drop')`;
const THREAD_IDS = `[...document.querySelectorAll('.col li.trw[data-thread-id]')].map((li) => li.dataset.threadId)`;
const LI = (id) => `.col li.trw[data-thread-id="${id}"]`;
const RAIL_IDS = `[...document.querySelectorAll('.rail button[data-project]')].map((b) => b.dataset.project)`;
const RAIL = (id) => `.rail button[data-project="${id}"]`;
const RAIL_LINES = `[...document.querySelectorAll('.rail .dpb, .rail .dpa')].map((e) => (e.classList.contains('dpb') ? 'before:' : 'after:') + e.dataset.project)`;
const OUTCOME_IDS = `[...document.querySelectorAll('.col #half-outcomes li.og .ogh[data-id]')].map((b) => b.dataset.id)`;
const OG = (id) => `.col li.og:has(.ogh[data-id="${id}"])`;
const PRESSING = `document.querySelectorAll('[data-ctx-pressing]').length`;
const REST = { ghost: false, mode: null, dragging: null, lines: [], menu: null, scrim: false };
const MENU = `(() => { const s = __pillContextMenu.state(); return s ? { touch: s.touch, target: s.target } : null; })()`;
const SCRIM = `!!document.querySelector('.cxm-scrim')`;
/** What the page shows of a drag and of the menu now. */
const STATE = `({
  ghost: !!document.querySelector('.ref-ghost'),
  mode: document.querySelector('.ref-ghost')?.dataset.mode ?? null,
  dragging: document.documentElement.dataset.dragging ?? null,
  lines: [...document.querySelectorAll('.col .dpb, .col .dpa')].map((e) => (e.classList.contains('dpb') ? 'before:' : 'after:') + (e.dataset.threadId || '')),
  menu: ${MENU},
  scrim: ${SCRIM},
})`;
/** Why the last hold did what it did (`__pillContextMenu.why()`), and what is under the point: for a failure's reader. */
const WHY = (at) => `({ why: __pillContextMenu.why(), under: (() => { const e = document.elementFromPoint(${at.x}, ${at.y}); return e ? e.tagName + '.' + e.className : null; })() })`;

const touch = (app, type, x, y) => app.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }] });
const point = (app, sel, fx = 0.5, fy = 0.5) =>
  app.run(`(() => { const r = document.querySelector(${J(sel)}).getBoundingClientRect(); return { x: Math.round(r.left + Math.min(r.width * ${fx}, 80)), y: Math.round(r.top + r.height * ${fy}) }; })()`);

/**
 * A point on the scrim well clear of the menu and its preview, whichever side the menu took: Chrome gives a tap a few px
 * off the menu to the menu.
 */
async function offMenu(app) {
  const at = await app.run(`(() => { const rs = [...document.querySelectorAll('.cxm, .cxm-pv')].map((e) => e.getBoundingClientRect()); const top = Math.min(...rs.map((r) => r.top)), room = innerHeight - Math.max(...rs.map((r) => r.bottom)); return { x: Math.round(innerWidth / 2), y: Math.round(top > room ? top / 2 : innerHeight - room / 2), room: Math.max(top, room) }; })()`);
  assert.ok(at.room >= 80, `scrim to tap: ${J(at)}`);
  return at;
}

/** The column scrolled so `sel` stands 120px below its top (clear of the edge band that scrolls a drag), held still. */
const park = (app, sel) =>
  app.run(`(async () => {
    const c = document.querySelector('.col'), e = document.querySelector(${J(sel)});
    if (!c || !e) return null;
    let still = 0;
    for (let i = 0; i < 80 && still < 6; i++) {
      const want = Math.max(0, c.scrollTop + e.getBoundingClientRect().top - c.getBoundingClientRect().top - 120);
      if (Math.abs(c.scrollTop - want) > 1) { c.scrollTop = want; still = 0; } else still++;
      await new Promise((r) => setTimeout(r, 50));
    }
    return Math.round(e.getBoundingClientRect().top - c.getBoundingClientRect().top);
  })()`);

async function byFinger(app) {
  await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await app.send("Emulation.setEmulatedMedia", { features: FINGER });
}

/** The page caught up, `screen` on, at least four discussions listed and none working (a working one folds away). */
async function setUp(app, screen) {
  const project = app.world.projects[0];
  await app.until(`__pill.the().status.caughtUp && !document.querySelector('.scr.app.isync')`, 30_000);
  await app.run(`__pill.go(${J({ project, screen })})`);
  await app.until(`${THREAD_IDS}.length >= 4`, 20_000);
  await app.until(`!document.querySelector('.col .tfl[aria-label=Working]')`, 45_000).catch(() => console.log("note: some discussions still working"));
  await app.run(`(() => { window.__hap = 0; window.addEventListener('pill:context-menu-haptic', () => window.__hap++); return true; })()`);
  return project;
}

/** Held still for `ms` at `from` (the page's due timers run first), then, finger still down, moved to `to` in steps. */
async function holdThenMove(app, from, to, { ms = 600, steps = 14 } = {}) {
  await touch(app, "touchStart", from.x, from.y);
  await sleep(ms);
  await app.run(`new Promise((r) => setTimeout(r, 0))`);
  const held = await app.run(STATE);
  for (let i = 1; i <= steps; i++) {
    await touch(app, "touchMove", from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
    await sleep(16);
  }
  await sleep(40);
  return { held, moved: await app.run(STATE) };
}

/**
 * The page's timers of the menu's own delay (`LONG_PRESS.COMMIT_MS`) held back from now, and what lets them go: the time
 * between a row's lift (350ms) and its menu (420ms) lasts until `menuDue`. A timer cleared meanwhile never runs, as ever.
 * Also the last touch move the page heard (`__at`), so a move sent is known to have come.
 */
const HOLD_MENU_BACK = `(() => {
  const at = __pillContextMenu.LONG_PRESS.COMMIT_MS;
  const set = window.setTimeout, clear = window.clearTimeout, held = new Map();
  // Far past any id the browser gives, so clearing one of its own never clears one held here.
  let n = 1e9;
  window.setTimeout = (fn, ms, ...a) => { if (ms !== at) return set.call(window, fn, ms, ...a); held.set(--n, () => fn(...a)); return n; };
  window.clearTimeout = (t) => { if (!held.delete(t)) clear.call(window, t); };
  window.__menuDue = () => { window.setTimeout = set; window.clearTimeout = (t) => { if (!held.delete(t)) clear.call(window, t); }; const due = [...held.values()]; held.clear(); due.forEach((f) => f()); return due.length; };
  window.__at = null;
  if (!window.__atHeard) { window.__atHeard = true; window.addEventListener('pointermove', (e) => (window.__at = { x: Math.round(e.clientX), y: Math.round(e.clientY) }), true); }
  return true;
})()`;
const menuDue = (app) => app.run(`window.__menuDue()`);

/** A finger put down at `at` and held past its row's lift, its menu held back: the row gives a little, nothing else. */
async function heldBeforeMenu(app, at) {
  await app.run(HOLD_MENU_BACK);
  await touch(app, "touchStart", at.x, at.y);
  await sleep(500);
  await app.run(`new Promise((r) => setTimeout(r, 0))`);
  const now = await app.run(`({ ...${STATE}, pressing: ${PRESSING} })`);
  assert.deepEqual(now, { ...REST, pressing: 1 }, `lifted, its menu still to come (else this is not the case under test): ${J(now)} ${J(await app.run(WHY(at)))}`);
}
/** The finger moved to a point, and the page known to have heard it there. */
async function moveTo(app, x, y) {
  await touch(app, "touchMove", x, y);
  await app.until(`window.__at?.x === ${x} && window.__at?.y === ${y}`, 3000);
}
/** The open menu shut by a tap on its scrim, once the hold's own lift and click are long past. */
async function shutMenu(app) {
  await sleep(1000);
  const off = await offMenu(app);
  await touch(app, "touchStart", off.x, off.y);
  await touch(app, "touchEnd");
  await app.until(`__pillContextMenu.state() === null && !${SCRIM}`, 3000);
}
const untilFirst = (app, ids, id, before) => app.until(`(() => { const ids = ${ids}; return ids.indexOf(${J(id)}) >= 0 && ids.indexOf(${J(id)}) < ids.indexOf(${J(before)}); })()`, 5000);

for (const [width, height] of [
  [834, 1194],
  [390, 844],
]) {
  test(`a finger at ${width}x${height}: held into a row's menu and let go, the menu stays; moved on, the menu goes and the row is put in order; a swipe after`, { skip, timeout: 300_000 }, async (t) => {
    const app = await openApp({ width, height, signal: t.signal });
    try {
      await byFinger(app);
      await setUp(app, { kind: "none" });
      const hash = await app.run(`location.hash`);
      const threads = await app.run(THREAD_IDS);

      step("held 600ms, a 2px wobble, let go: the menu stays up, nothing drags, the lift opens nothing");
      await park(app, LI(threads[1]));
      await sleep(300);
      const at = await point(app, LI(threads[1]));
      const still = await holdThenMove(app, at, { x: at.x + 2, y: at.y }, { steps: 2 });
      assert.equal(still.held.menu?.touch, true, `the menu under the finger: ${J(still.held)} ${J(await app.run(WHY(at)))}`);
      assert.equal(still.held.menu?.target?.id, threads[1], J(still.held));
      assert.deepEqual({ ghost: still.moved.ghost, dragging: still.moved.dragging, open: !!still.moved.menu }, { ghost: false, dragging: null, open: true }, `a still finger's wobble is the menu's: ${J(still.moved)}`);
      await touch(app, "touchEnd");
      await sleep(400);
      const lifted = await app.run(STATE);
      assert.deepEqual({ ghost: lifted.ghost, open: !!lifted.menu, scrim: lifted.scrim }, { ghost: false, open: true, scrim: true }, `let go: the menu stays: ${J(lifted)}`);
      assert.equal(await app.run(`location.hash`), hash, "the lift opened nothing");
      assert.equal(await app.run(`window.__hap`), 1, "the device's tap, once");
      assert.deepEqual(await app.run(THREAD_IDS), threads, "nothing put in order");
      await shutMenu(app);

      step("held 600ms (the menu up), then moved onto the first row's top half: the menu goes, the row is put before it");
      const t = threads[3];
      await park(app, LI(threads[0]));
      const drag = await holdThenMove(app, await point(app, LI(t)), await point(app, LI(threads[0]), 0.5, 0.25));
      assert.equal(drag.held.menu?.touch, true, `the menu was up before the move (else this is not the case under test): ${J(drag.held)} ${J(await app.run(WHY(await point(app, LI(t)))))}`);
      assert.deepEqual(
        { ghost: drag.moved.ghost, mode: drag.moved.mode, lines: drag.moved.lines, menu: drag.moved.menu, scrim: drag.moved.scrim },
        { ghost: true, mode: "reorder", lines: [`before:${threads[0]}`], menu: null, scrim: false },
        `moved on: the drag's, the menu gone: ${J(drag.moved)}`,
      );
      await touch(app, "touchEnd");
      await app.until(`(() => { const ids = ${THREAD_IDS}; return ids.indexOf(${J(t)}) >= 0 && ids.indexOf(${J(t)}) < ids.indexOf(${J(threads[0])}); })()`, 5000);
      await sleep(400);
      const after = await app.run(STATE);
      assert.deepEqual(after, { ghost: false, mode: null, dragging: null, lines: [], menu: null, scrim: false }, "nothing left of the drag or the menu");
      assert.equal(await app.run(`location.hash`), hash, "the drag's lift opened nothing");

      step("a quick swipe on a row after: its tray opens (the menu holds nothing over the list)");
      const now = await app.run(THREAD_IDS);
      const sw = await app.run(`(() => { const r = document.querySelector(${J(LI(now[2]))}).getBoundingClientRect(); return { x: Math.round(r.right - 24), y: Math.round(r.top + r.height / 2) }; })()`);
      const away = (await app.run(`getComputedStyle(document.documentElement).direction`)) === "rtl" ? 1 : -1;
      await touch(app, "touchStart", sw.x, sw.y);
      for (let i = 1; i <= 10; i++) {
        await touch(app, "touchMove", sw.x + (away * 150 * i) / 10, sw.y);
        await sleep(20);
      }
      await touch(app, "touchEnd");
      await app.until(`document.querySelector(${J(LI(now[2]))})?.dataset.sw === 'open'`, 3000);
      assert.equal(await app.run(MENU), null, "a swipe never opens the menu");
    } finally {
      await app.close();
    }
  });
}

test("a finger at 834x1194: held into a row's menu, then moved onto the composer: the menu goes, the box ringed, the row lands as a chip", { skip, timeout: 300_000 }, async (t) => {
  const app = await openApp({ width: 834, height: 1194, signal: t.signal });
  try {
    await byFinger(app);
    const A = app.world.threads[0];
    await setUp(app, { kind: "thread", id: A });
    await app.until(`!!${MSG}`, 20_000);
    const B = (await app.run(THREAD_IDS)).find((id) => id !== A);
    assert.ok(B, "another discussion in the list");
    const to = await app.run(`(() => { const r = ${MSG}.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + Math.min(r.height / 2, 12)) }; })()`);
    const drag = await holdThenMove(app, await point(app, LI(B)), to);
    assert.equal(drag.held.menu?.touch, true, `the menu was up before the move (else this is not the case under test): ${J(drag.held)}`);
    const ring = await app.run(RING);
    assert.deepEqual({ ghost: drag.moved.ghost, ring, menu: drag.moved.menu, scrim: drag.moved.scrim }, { ghost: true, ring: true, menu: null, scrim: false }, `moved on: the chip follows the finger over the ringed box, the menu gone: ${J(drag.moved)}`);
    await touch(app, "touchEnd");
    await app.until(`(${VALUE} ?? '').includes(${J(`[[pill:ref:thread:${B}]]`)})`, 3000);
    await sleep(300);
    assert.deepEqual({ ghost: await app.run(`!!document.querySelector('.ref-ghost')`), menu: await app.run(MENU), scrim: await app.run(SCRIM) }, { ghost: false, menu: null, scrim: false }, "nothing left of the drag or the menu");
  } finally {
    await app.close();
  }
});

for (const [width, height, phone] of [
  [834, 1194, false],
  [390, 844, true],
]) {
  test(`a finger at ${width}x${height}: a jitter before the menu is the menu's, a move on the drag's; the finger taken away; a project held, then moved${phone ? "" : "; an outcome"}`, { skip, timeout: 300_000 }, async (t) => {
    const app = await openApp({ width, height, signal: t.signal });
    try {
      await byFinger(app);
      await setUp(app, { kind: "none" });
      const hash = await app.run(`location.hash`);
      let threads = await app.run(THREAD_IDS);

      step("lifted, the menu still to come: a 2px then a 3px jitter drags nothing, and the menu opens");
      await park(app, LI(threads[1]));
      await sleep(300);
      let at = await point(app, LI(threads[1]));
      await heldBeforeMenu(app, at);
      await moveTo(app, at.x + 2, at.y);
      await moveTo(app, at.x + 3, at.y);
      const jitter = await app.run(`({ ...${STATE}, pressing: ${PRESSING} })`);
      assert.deepEqual(jitter, { ...REST, pressing: 1 }, `a jitter before the menu is the menu's: ${J(jitter)}`);
      assert.equal(await menuDue(app), 1, "the menu's timer was still waiting");
      const opened = await app.run(STATE);
      assert.deepEqual(opened, { ...REST, menu: { touch: true, target: { kind: "thread", id: threads[1] } }, scrim: true }, `the held row's menu, nothing dragged: ${J(opened)} ${J(await app.run(WHY(at)))}`);
      step("the slop is counted again from where the menu opened: 3px more is still a jitter");
      await moveTo(app, at.x + 6, at.y);
      const more = await app.run(STATE);
      assert.deepEqual({ ghost: more.ghost, dragging: more.dragging, open: !!more.menu }, { ghost: false, dragging: null, open: true }, J(more));
      await touch(app, "touchEnd");
      await sleep(400);
      assert.equal((await app.run(STATE)).menu?.touch, true, "let go: the menu stays");
      await shutMenu(app);
      assert.deepEqual(await app.run(THREAD_IDS), threads, "nothing put in order");

      step("lifted, the menu still to come: a move of 4px drags at once, the row's give let go; the menu never comes");
      await park(app, LI(threads[0]));
      const t = threads[3];
      at = await point(app, LI(t));
      const top = await point(app, LI(threads[0]), 0.5, 0.25);
      await heldBeforeMenu(app, at);
      await moveTo(app, at.x, at.y - 4);
      const lifted = await app.run(`({ ...${STATE}, pressing: ${PRESSING} })`);
      assert.deepEqual({ ghost: lifted.ghost, dragging: lifted.dragging, pressing: lifted.pressing, menu: lifted.menu }, { ghost: true, dragging: "ref", pressing: 0, menu: null }, `moved on: the drag's: ${J(lifted)}`);
      assert.equal(await menuDue(app), 0, "the menu's timer was let go with the hold");
      for (let i = 1; i <= 10; i++) {
        await touch(app, "touchMove", at.x + ((top.x - at.x) * i) / 10, at.y - 4 + ((top.y - at.y + 4) * i) / 10);
        await sleep(16);
      }
      await sleep(40);
      const over = await app.run(STATE);
      assert.deepEqual(over, { ghost: true, mode: "reorder", dragging: "ref", lines: [`before:${threads[0]}`], menu: null, scrim: false }, J(over));
      await touch(app, "touchEnd");
      await untilFirst(app, THREAD_IDS, t, threads[0]);
      await sleep(400);
      assert.deepEqual(await app.run(STATE), REST, "nothing left of the drag");

      step("the browser takes the finger away with the menu up: nothing lifted, the menu stays and closes by its scrim");
      threads = await app.run(THREAD_IDS);
      await park(app, LI(threads[1]));
      await sleep(300);
      at = await point(app, LI(threads[1]));
      await app.run(`(() => { window.__cancels = 0; window.addEventListener('pointercancel', (e) => { if (e.isTrusted) window.__cancels++; }, true); return true; })()`);
      await touch(app, "touchStart", at.x, at.y);
      await sleep(600);
      await app.run(`new Promise((r) => setTimeout(r, 0))`);
      assert.equal(await app.run(`${MENU}?.target?.id ?? null`), threads[1], `the menu was up (else this is not the case under test): ${J(await app.run(WHY(at)))}`);
      await app.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
      await app.until(`window.__cancels === 1`, 3000);
      await sleep(300);
      const taken = await app.run(STATE);
      assert.deepEqual(taken, { ...REST, menu: { touch: true, target: { kind: "thread", id: threads[1] } }, scrim: true }, `the menu stays, nothing is lifted: ${J(taken)}`);
      await shutMenu(app);
      assert.deepEqual(await app.run(STATE), REST);
      assert.deepEqual(await app.run(THREAD_IDS), threads, "nothing put in order");
      assert.equal(await app.run(`location.hash`), hash, "nothing opened");

      step("the same row held again after it, then moved: its menu, then its drag");
      await park(app, LI(threads[0]));
      const again = await holdThenMove(app, await point(app, LI(threads[1])), await point(app, LI(threads[0]), 0.5, 0.25));
      assert.equal(again.held.menu?.target?.id, threads[1], J(again.held));
      assert.deepEqual(again.moved, { ghost: true, mode: "reorder", dragging: "ref", lines: [`before:${threads[0]}`], menu: null, scrim: false }, J(again.moved));
      await touch(app, "touchEnd");
      await untilFirst(app, THREAD_IDS, threads[1], threads[0]);
      await sleep(400);
      assert.deepEqual(await app.run(STATE), REST);

      step("a project on the rail held into its menu, then moved onto the first's near half: the menu goes, it is put before it");
      const rail = await app.run(RAIL_IDS);
      assert.ok(rail.length >= 2, `projects on the rail: ${J(rail)}`);
      const p = rail[1];
      const from = await point(app, RAIL(p));
      // A phone's rail runs across: the near half is the left one.
      const held = await holdThenMove(app, from, await point(app, RAIL(rail[0]), phone ? 0.2 : 0.5, phone ? 0.5 : 0.25));
      assert.deepEqual(held.held.menu, { touch: true, target: { kind: "project", id: p } }, `the project's menu was up before the move: ${J(held.held)} ${J(await app.run(WHY(from)))}`);
      assert.deepEqual({ ghost: held.moved.ghost, mode: held.moved.mode, menu: held.moved.menu, scrim: held.moved.scrim }, { ghost: true, mode: "reorder", menu: null, scrim: false }, J(held.moved));
      assert.deepEqual(await app.run(RAIL_LINES), [`before:${rail[0]}`], "the line where it lands");
      await touch(app, "touchEnd");
      await untilFirst(app, RAIL_IDS, p, rail[0]);
      await sleep(400);
      assert.deepEqual(await app.run(STATE), REST);
      assert.deepEqual(await app.run(RAIL_LINES), []);
      assert.equal(await app.run(`location.hash`), hash, "the drag opened no project");

      if (phone) return;
      step("an outcome held as long: no menu (it has none), a jitter drags nothing, a move on puts it in order");
      const outcomes = await app.run(OUTCOME_IDS);
      assert.ok(outcomes.length >= 3, `outcomes listed: ${J(outcomes)}`);
      const o = outcomes[2];
      await park(app, OG(outcomes[0]));
      at = await point(app, OG(o), 0.6);
      const near = await point(app, OG(outcomes[0]), 0.6, 0.25);
      const still = await holdThenMove(app, at, { x: at.x + 3, y: at.y }, { steps: 1 });
      assert.deepEqual(still.held, REST, `an outcome has no menu: ${J(still.held)}`);
      assert.deepEqual(still.moved, REST, `a jitter lifts nothing: ${J(still.moved)}`);
      for (let i = 1; i <= 14; i++) {
        await touch(app, "touchMove", at.x + 3 + ((near.x - at.x - 3) * i) / 14, at.y + ((near.y - at.y) * i) / 14);
        await sleep(16);
      }
      await sleep(40);
      const carried = await app.run(STATE);
      assert.deepEqual({ ghost: carried.ghost, mode: carried.mode, menu: carried.menu }, { ghost: true, mode: "reorder", menu: null }, J(carried));
      await touch(app, "touchEnd");
      await untilFirst(app, OUTCOME_IDS, o, outcomes[0]);
      await sleep(600);
      assert.equal((await app.run(OUTCOME_IDS))[0], o, "ranked there on the hub");
      assert.deepEqual(await app.run(STATE), REST);
    } finally {
      await app.close();
    }
  });
}
