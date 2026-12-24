// Drag to put in order on every client surface (waves/active #26877): where the browser starts no drag of its own
// (iPadOS Safari and its home-screen app, with a trackpad, a mouse or a held finger; a phone), a project along the rail,
// a discussion among its list's and an outcome among the ranked ones are put in order on the pointer
// (`pointerRefDrag`'s `reorder`), and the same drag off its list is still a reference. Where WebKit does start one but
// leaves the page's own types out of `dataTransfer.types`, the order is put all the same. Headless Chrome against a
// real hub (demo/run.mjs):
//
//   a. iPadOS trackpad (draggable off, so no `dragstart`): the rail, the discussions and the outcomes reorder, each
//      showing where it lands (`.dpb`/`.dpa`, the outcomes' live preview) and never a reference's mark; pinned rows
//      move only among the pinned; Escape and a cancelled pointer put nothing; no click, no navigation and no rename
//      after a drag; off the list an outcome is a reference again (the composer takes it, the order stays).
//   b. WebKit's HTML drag with `application/x-pill-*` stripped from `types`: discussions and outcomes reorder.
//   c. A finger (touch emulation): held 350ms then moved, a discussion reorders on an iPad (834x1194) and a phone
//      (390x844); a quick move never drags; on a phone the rail runs across: its project lands by the finger's side,
//      left or right, and the line stands upright.
//
// `REORDER_SHOTS=<dir>` also draws the active states, Dark and Light, at 1440x900, 834x1194 (a finger) and 390x844, for
// the Step 3 visual audit.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (what) => console.log(`step: ${what}`);
const cmd = (hub, name, args) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
  } catch (e) {
    return JSON.parse(String(e.stdout || "{}") || "{}");
  }
};

const MSG = `document.querySelector('form.comp #msg')`;
const VALUE = `(${MSG}?.value ?? null)`;
const GHOST = `document.querySelector('.ref-ghost')`;
const RAIL_IDS = `[...document.querySelectorAll('.rail button[data-project]')].map((b) => b.dataset.project)`;
const THREAD_IDS = `[...document.querySelectorAll('.col li.trw[data-thread-id]')].map((li) => li.dataset.threadId)`;
const OUTCOME_IDS = `[...document.querySelectorAll('.col #half-outcomes li.og .ogh[data-id]')].map((b) => b.dataset.id)`;
const RAIL = (id) => `.rail button[data-project="${id}"]`;
const LI = (id) => `.col li.trw[data-thread-id="${id}"]`;
const OG = (id) => `.col li.og:has(.ogh[data-id="${id}"])`;
/** What the page shows of a drag now: its chip (and its mode), the lines, the lifted rows, the marks. */
const STATE = `({
  ghost: !!${GHOST},
  mode: ${GHOST}?.dataset.mode ?? null,
  dragging: document.documentElement.dataset.dragging ?? null,
  lines: [...document.querySelectorAll('.dpb, .dpa')].map((e) => (e.classList.contains('dpb') ? 'before:' : 'after:') + (e.dataset.project || e.dataset.threadId || '')),
  lifted: [...document.querySelectorAll('.rail button.drg, .col li.trw.drg, .col li.og.lift')].length,
  marked: [...document.querySelectorAll('.dpo, form.comp.drop')].length,
  renaming: !!document.querySelector('input.row-rn'),
})`;
const REST = { ghost: false, mode: null, dragging: null, lines: [], lifted: 0, marked: 0, renaming: false };

const mouse = (app, type, x, y, extra = {}) => app.send("Input.dispatchMouseEvent", { type, x, y, ...extra });
const key = async (app, k, code, vk) => {
  await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
};
/** A point in an element: `fx`, `fy` its fraction across and down (the middle by default), brought into view first. */
const point = (app, sel, fx = 0.5, fy = 0.5) =>
  app.run(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return null; e.scrollIntoView({ block: 'nearest', inline: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.left + Math.min(r.width * ${fx}, 60), y: r.top + r.height * ${fy} }; })()`);

/** As iPadOS takes a button or a list row: no drag of the browser's own starts from any sidebar row. */
const NO_NATIVE = `(() => { for (const e of document.querySelectorAll('.rail button[draggable], .col li[draggable]')) { if (e.dataset.wasDraggable === undefined) e.dataset.wasDraggable = e.getAttribute('draggable'); e.setAttribute('draggable', 'false'); } return true; })()`;
const NATIVE_BACK = `(() => { for (const e of document.querySelectorAll('[data-was-draggable]')) { e.setAttribute('draggable', e.dataset.wasDraggable); delete e.dataset.wasDraggable; } return true; })()`;

/** A trackpad's click-and-drag from `from` to `to` in steps; `release` lets go there. What the page showed at `to`. */
async function pointerDrag(app, from, to, { release = true, steps = 14 } = {}) {
  await app.run(NO_NATIVE);
  await mouse(app, "mouseMoved", from.x, from.y);
  await mouse(app, "mousePressed", from.x, from.y, { button: "left", buttons: 1, clickCount: 1 });
  for (let i = 1; i <= steps; i++) {
    await mouse(app, "mouseMoved", from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps, { button: "left", buttons: 1 });
    await sleep(16);
  }
  await sleep(40);
  const during = await app.run(STATE);
  if (release) {
    await mouse(app, "mouseReleased", to.x, to.y, { button: "left", buttons: 0, clickCount: 1 });
    await sleep(80);
  }
  return during;
}

/** A finger held on `from` (`holdMs`), then moved to `to` in steps; `release` lifts it. What the page showed at `to`. */
async function fingerDrag(app, from, to, { holdMs = 600, steps = 14, release = true } = {}) {
  await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from.x, y: from.y, id: 1 }] });
  await sleep(holdMs);
  // On a busy machine the page may still be behind: once it has run what was due (its hold's timer among it), the
  // finger moves. Chrome runs input ahead of an overdue timer, so a move sent sooner could beat the hold it waits for.
  if (holdMs > 0) await app.run(`new Promise((r) => setTimeout(r, 0))`);
  for (let i = 1; i <= steps; i++) {
    await app.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps, id: 1 }] });
    await sleep(16);
  }
  await sleep(40);
  const during = await app.run(STATE);
  if (release) {
    await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await sleep(80);
  }
  return during;
}

/**
 * The column scrolled so `sel` stands `at` px below its top, and held there until no scroll moves it (a fling after a
 * finger's scroll runs on for a while): a held finger then lands clear of the column's edges, where it would scroll it.
 */
const park = (app, sel, at = 120) =>
  app.run(`(async () => {
    const c = document.querySelector('.col'), e = document.querySelector(${JSON.stringify(sel)});
    if (!c || !e) return null;
    let still = 0;
    for (let i = 0; i < 80 && still < 6; i++) {
      const want = Math.max(0, c.scrollTop + e.getBoundingClientRect().top - c.getBoundingClientRect().top - ${at});
      if (Math.abs(c.scrollTop - want) > 1) { c.scrollTop = want; still = 0; } else still++;
      await new Promise((r) => setTimeout(r, 50));
    }
    return Math.round(e.getBoundingClientRect().top - c.getBoundingClientRect().top);
  })()`);

/** Ids with `id` moved to just before `before`. */
const movedBefore = (ids, id, before) => {
  const rest = ids.filter((x) => x !== id);
  rest.splice(rest.indexOf(before), 0, id);
  return rest;
};
/** Waits until `id` is listed just before `before` (rows a turn folds into Working or back may come and go meanwhile). */
const untilBefore = (app, expr, id, before, what) =>
  app.until(`(() => { const ids = ${expr}; const a = ids.indexOf(${J(id)}); return a >= 0 && ids.indexOf(${J(before)}) === a + 1; })()`, 8_000).catch(async () => {
    throw new Error(`${what}: ${J(await app.run(expr))}, wanted ${id} just before ${before}`);
  });
/** Whether `a` is still listed before `b`. */
const stillBefore = (app, expr, a, b) => app.run(`(() => { const ids = ${expr}; return ids.indexOf(${J(a)}) < ids.indexOf(${J(b)}); })()`);

/** The first project's first discussion open: the rail, its discussions and its outcomes in the sidebar. */
async function setUp(app, { open = true } = {}) {
  const project = app.world.projects[0];
  const A = app.world.threads[0];
  await app.until(`__pill.the().status.caughtUp && !document.querySelector('.scr.app.isync')`, 30_000);
  await app.run(`__pill.go(${J(open ? { project, screen: { kind: "thread", id: A } } : { project, screen: { kind: "none" } })})`);
  await app.until(`${THREAD_IDS}.length >= 4 && ${RAIL_IDS}.length >= 2 && (${!open} || !!${MSG})`, 20_000);
  // The seeded discussions' first turns over (a turn running folds its row into Working, out of the list's order).
  await app.until(`!document.querySelector('.col .tfl[aria-label=Working]')`, 45_000).catch(() => console.log("note: some discussions still working"));
  await app.run(`(() => { window.__clicks = 0; window.__dragstarts = 0; document.addEventListener('click', () => window.__clicks++); window.addEventListener('dragstart', () => window.__dragstarts++, true); return true; })()`);
  return { project, A };
}

test("iPadOS trackpad (no drag of the browser's own): the rail, the discussions and the outcomes are put in order on the pointer", async (t) => {
  const app = await openApp({ width: 1194, height: 834, hover: true, signal: t.signal });
  try {
    const s = await setUp(app);
    const hash = await app.run(`location.hash`);

    step("a project dragged onto the top half of the first: put before it, the line shown, no reference mark");
    const rail = await app.run(RAIL_IDS);
    const p = rail.at(-1);
    const during = await pointerDrag(app, await point(app, RAIL(p)), await point(app, RAIL(rail[0]), 0.5, 0.25));
    assert.deepEqual({ ghost: during.ghost, mode: during.mode, lines: during.lines, lifted: during.lifted, marked: during.marked }, { ghost: true, mode: "reorder", lines: [`before:${rail[0]}`], lifted: 1, marked: 0 }, J(during));
    await untilBefore(app, RAIL_IDS, p, rail[0], "the rail's order");
    assert.deepEqual(await app.run(STATE), REST, "nothing left of the drag");
    assert.equal(await app.run(`window.__dragstarts`), 0, "the browser started no drag (else this is not the case under test)");
    assert.equal(await app.run(`window.__clicks`), 0, "its click went nowhere");
    assert.equal(await app.run(`location.hash`), hash, "nothing opened");

    step("a discussion dragged onto the top half of the first: put before it");
    const threads = await app.run(THREAD_IDS);
    const t = threads[3];
    const from = await point(app, LI(t));
    const tDuring = await pointerDrag(app, from, await point(app, LI(threads[0]), 0.5, 0.25));
    assert.deepEqual({ ghost: tDuring.ghost, mode: tDuring.mode, lines: tDuring.lines, lifted: tDuring.lifted, marked: tDuring.marked }, { ghost: true, mode: "reorder", lines: [`before:${threads[0]}`], lifted: 1, marked: 0 }, J(tDuring));
    // A second press where the drag began, at once: no double-click rename of the row.
    await mouse(app, "mousePressed", from.x, from.y, { button: "left", buttons: 1, clickCount: 2 });
    await mouse(app, "mouseReleased", from.x, from.y, { button: "left", buttons: 0, clickCount: 2 });
    await sleep(150);
    assert.equal(await app.run(`!!document.querySelector('input.row-rn')`), false, "no rename after a drag");
    await untilBefore(app, THREAD_IDS, t, threads[0], "the discussions' order");
    await app.run(`__pill.go(${J({ project: s.project, screen: { kind: "thread", id: s.A } })})`);
    await app.until(`location.hash === ${J(hash)}`, 5_000);

    step("an outcome dragged onto the top half of the first: previewed in its place as it moves, then ranked there");
    const outcomes = await app.run(OUTCOME_IDS);
    assert.ok(outcomes.length >= 3, J(outcomes));
    const o = outcomes[2];
    const oDuring = await pointerDrag(app, await point(app, OG(o), 0.6), await point(app, OG(outcomes[0]), 0.6, 0.25), { release: false });
    assert.deepEqual({ ghost: oDuring.ghost, mode: oDuring.mode, lifted: oDuring.lifted, marked: oDuring.marked }, { ghost: true, mode: "reorder", lifted: 1, marked: 0 }, J(oDuring));
    assert.deepEqual(await app.run(OUTCOME_IDS), movedBefore(outcomes, o, outcomes[0]), "the preview shows it in its new place");
    const at = await point(app, OG(o), 0.6);
    await mouse(app, "mouseReleased", at.x, at.y, { button: "left", buttons: 0, clickCount: 1 });
    await sleep(600);
    assert.deepEqual(await app.run(OUTCOME_IDS), movedBefore(outcomes, o, outcomes[0]), "ranked there on the hub");
    assert.deepEqual(await app.run(STATE), REST);
    assert.equal(await app.run(`location.hash`), hash, "nothing opened");

    step("an outcome dragged off its list onto the composer: a reference again, the order as it was");
    const ranked = await app.run(OUTCOME_IDS);
    await app.run(`(${MSG}.value = '', true)`);
    const comp = await app.run(`(() => { const r = ${MSG}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + Math.min(r.height / 2, 12) }; })()`);
    const off = await pointerDrag(app, await point(app, OG(ranked[1]), 0.6), comp);
    assert.equal(off.mode, null, `no longer put in order off the list: ${J(off)}`);
    assert.deepEqual(off.lines, []);
    assert.equal(off.marked, 1, "the composer ringed");
    await app.until(`(${VALUE} ?? '').includes(${J(`[[pill:ref:outcome:${ranked[1]}]]`)})`, 3_000);
    await sleep(300);
    assert.deepEqual(await app.run(OUTCOME_IDS), ranked, "the outcomes' order untouched");

    step("pinned discussions move only among the pinned");
    const before = await app.run(THREAD_IDS);
    const pin = before.at(-1);
    cmd(app.hub, "thread.pin", { thread: pin, on: true });
    await app.until(`${THREAD_IDS}[0] === ${J(pin)}`, 8_000);
    const pinnedOrder = await app.run(THREAD_IDS);
    const across = await pointerDrag(app, await point(app, LI(pinnedOrder[2])), await point(app, LI(pin), 0.5, 0.25));
    assert.equal(across.mode, "reorder", "still over its list");
    assert.deepEqual(across.lines, [], "no line across the pinned's rule");
    await sleep(400);
    assert.equal(await app.run(`${THREAD_IDS}[0]`), pin, "nothing moved across it");
    cmd(app.hub, "thread.pin", { thread: pin, on: false });

    for (const [what, end] of [
      ["Escape", () => key(app, "Escape", "Escape", 27)],
      ["a cancelled pointer", () => app.run(`(window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true })), true)`)],
    ]) {
      step(`${what} puts nothing`);
      await sleep(300);
      const now = await app.run(THREAD_IDS);
      const held = await pointerDrag(app, await point(app, LI(now[3])), await point(app, LI(now[1]), 0.5, 0.25), { release: false });
      assert.equal(held.lines.length, 1, J(held));
      await end();
      await sleep(60);
      assert.deepEqual(await app.run(STATE), REST, `all of it gone with ${what}`);
      const p0 = await point(app, LI(now[1]), 0.5, 0.25);
      await mouse(app, "mouseReleased", p0.x, p0.y, { button: "left", buttons: 0, clickCount: 1 });
      await sleep(400);
      assert.equal(await stillBefore(app, THREAD_IDS, now[1], now[3]), true, `nothing moved after ${what}`);
    }
    await app.run(NATIVE_BACK);
  } finally {
    await app.close();
  }
});

/** One HTML drag from `src` through `points` (dragenter and dragover at each), dropped at the last; as WebKit hands it over. */
const DND = `(async (src, points) => {
  const hide = (t) => t.startsWith('application/x-pill-');
  const strip = (dt) => ({
    get types() { return Array.from(dt.types).filter((t) => !hide(t)); },
    getData: (t) => (hide(t) ? '' : dt.getData(t)),
    setData: (t, v) => dt.setData(t, v),
    setDragImage: () => {},
    get files() { return dt.files; },
    get items() { return dt.items; },
    get dropEffect() { return dt.dropEffect; },
    set dropEffect(v) { dt.dropEffect = v; },
    get effectAllowed() { return dt.effectAllowed; },
    set effectAllowed(v) { dt.effectAllowed = v; },
  });
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const dt = new DataTransfer();
  const fire = (el, type, x, y) => {
    const ev = new DragEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, dataTransfer: dt });
    Object.defineProperty(ev, 'dataTransfer', { value: strip(dt) });
    return el.dispatchEvent(ev);
  };
  const s = document.querySelector(src);
  const r = s.getBoundingClientRect();
  fire(s, 'dragstart', r.left + 8, r.top + r.height / 2);
  await tick();
  let last = null;
  for (const p of points) {
    last = document.elementFromPoint(p.x, p.y);
    fire(last, 'dragenter', p.x, p.y);
    fire(last, 'dragover', p.x, p.y);
    await tick();
  }
  const p = points.at(-1);
  const dropped = !fire(last, 'drop', p.x, p.y);
  fire(s, 'dragend', p.x, p.y);
  await tick();
  return dropped;
})`;

test("WebKit's HTML drag, its own types stripped: discussions and outcomes are put in order all the same", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    await setUp(app);
    step("a discussion");
    const threads = await app.run(THREAD_IDS);
    const t = threads[3];
    const onto = await point(app, LI(threads[1]), 0.5, 0.25);
    assert.equal(await app.run(`${DND}(${J(LI(t))}, [${J(onto)}])`), true, "the drop is the page's");
    await untilBefore(app, THREAD_IDS, t, threads[1], "the discussions' order");

    step("an outcome, through its neighbours");
    const outcomes = await app.run(OUTCOME_IDS);
    const o = outcomes[2];
    const pts = [await point(app, OG(outcomes[1]), 0.6, 0.25), await point(app, OG(outcomes[0]), 0.6, 0.25)];
    assert.equal(await app.run(`${DND}(${J(OG(o))}, ${J(pts)})`), true, "the drop is the page's");
    await sleep(600);
    assert.deepEqual(await app.run(OUTCOME_IDS), movedBefore(outcomes, o, outcomes[0]), "ranked first");
    assert.deepEqual(await app.run(STATE), REST);
  } finally {
    await app.close();
  }
});

/**
 * A drag the page began whose end was never heard (an iOS lift called off): `dragstart` on `src`, no `dragend`. Its
 * signals stay set (the thread's order and settle, an outcome's lift, a project's move).
 */
const LIFT_CALLED_OFF = `((src) => { const s = document.querySelector(src); return s.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() })); })`;
/** A file from another app dragged over `sel`'s middle and dropped there: whether the page took the drag, then the drop. */
const FILES_OVER = `(async (sel) => {
  const t = document.querySelector(sel);
  if (!t) return { error: 'no ' + sel };
  const r = t.getBoundingClientRect(), x = r.left + Math.min(r.width / 2, 40), y = r.top + r.height / 4;
  const at = document.elementFromPoint(x, y) ?? t;
  const dt = new DataTransfer();
  dt.items.add(new File(['x'], 'photo.png', { type: 'image/png' }));
  const fire = (type) => !at.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, dataTransfer: dt }));
  fire('dragenter');
  const taken = fire('dragover');
  await new Promise((res) => setTimeout(res, 0));
  const lines = document.querySelectorAll('.dpb, .dpa').length;
  const dropped = fire('drop');
  return { taken, lines, dropped, types: [...dt.types] };
})`;

test("a lift called off leaves its signals set: a file dragged in later is never taken as the stale row's order or settle", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    await setUp(app);
    const threads = await app.run(THREAD_IDS);
    const outcomes = await app.run(OUTCOME_IDS);
    const rail = await app.run(RAIL_IDS);
    const settled = () => app.run(`Number(document.querySelector('.col .tfl[aria-label=Settled] .rc')?.textContent ?? 0)`);
    const settled0 = await settled();
    step("each kind lifted and never let go: a discussion, an outcome, a project");
    await app.run(`${LIFT_CALLED_OFF}(${J(LI(threads[3]))})`);
    await app.run(`${LIFT_CALLED_OFF}(${J(OG(outcomes[2]))})`);
    await app.run(`${LIFT_CALLED_OFF}(${J(RAIL(rail.at(-1)))})`);
    await sleep(100);
    assert.equal(await app.run(`!!document.querySelector('.stz')`), true, "the settle zone is up (a thread's drag is still marked)");
    for (const [where, sel] of [
      // First: any drop the window hears ends the settle zone (its own `drop` listener), the other signals stay.
      ["the settle zone", ".stz"],
      ["a discussion", LI(threads[0])],
      ["an outcome", OG(outcomes[0])],
      ["a project in the rail", RAIL(rail[0])],
    ]) {
      step(`a file dragged over ${where}: refused`);
      const r = await app.run(`${FILES_OVER}(${J(sel)})`);
      assert.ok(!r.error, J(r));
      assert.ok(r.types.includes("Files"), J(r));
      assert.equal(r.taken, false, `the page never takes a file's drag over ${where}: ${J(r)}`);
      assert.equal(r.lines, 0, `no line drawn over ${where}: ${J(r)}`);
      assert.equal(r.dropped, false, `its drop is not the page's over ${where}: ${J(r)}`);
    }
    await sleep(500);
    assert.deepEqual(await app.run(THREAD_IDS), threads, "no discussion put in order");
    assert.deepEqual(await app.run(OUTCOME_IDS), outcomes, "no outcome put in order");
    assert.deepEqual(await app.run(RAIL_IDS), rail, "no project put in order");
    assert.equal(await settled(), settled0, "nothing settled");
  } finally {
    await app.close();
  }
});

for (const [width, height, phone] of [
  [834, 1194, false],
  [390, 844, true],
]) {
  test(`a finger at ${width}x${height}: held then moved, it puts in order; a quick move never drags${phone ? "; the phone's rail runs across" : ""}`, async (t) => {
    const app = await openApp({ width, height, signal: t.signal });
    try {
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      // A phone's sidebar is its drawer: the project's own screen keeps it up.
      await setUp(app, { open: !phone });

      step("a quick move, no hold: no drag");
      const threads = await app.run(THREAD_IDS);
      await park(app, LI(threads[0]));
      const quick = await fingerDrag(app, await point(app, LI(threads[3])), await point(app, LI(threads[0]), 0.5, 0.25), { holdMs: 0, steps: 4 });
      assert.equal(quick.ghost, false, J(quick));
      await sleep(300);
      assert.equal(await stillBefore(app, THREAD_IDS, threads[0], threads[3]), true, "nothing moved");

      step("while a sweep of the ticks is under way (`data-sweeping`), a held row never drags: the sweep has the finger");
      await park(app, LI(threads[0]));
      await app.run(`(document.documentElement.dataset.sweeping = '', true)`);
      const swept = await fingerDrag(app, await point(app, LI(threads[3])), await point(app, LI(threads[0]), 0.5, 0.25));
      await app.run(`(delete document.documentElement.dataset.sweeping, true)`);
      assert.equal(swept.ghost, false, J(swept));
      await sleep(300);
      assert.equal(await stillBefore(app, THREAD_IDS, threads[0], threads[3]), true, "nothing moved");

      step("held, then moved: a discussion put before the first");
      const parked = await park(app, LI(threads[0]));
      const t = threads[3];
      const during = await fingerDrag(app, await point(app, LI(t)), await point(app, LI(threads[0]), 0.5, 0.25));
      assert.deepEqual({ ghost: during.ghost, mode: during.mode, lines: during.lines }, { ghost: true, mode: "reorder", lines: [`before:${threads[0]}`] }, `${J(during)} (the first row ${parked}px below the column's top)`);
      await untilBefore(app, THREAD_IDS, t, threads[0], "the discussions' order");
      assert.deepEqual(await app.run(STATE), REST, "nothing left of the drag");

      step("a row lifted in the list's edge band and let go where it is: the list never scrolls under it, nothing moves");
      const now = await app.run(THREAD_IDS);
      const edgeRow = now[3];
      const SCROLL = `Math.round(document.querySelector('.col').scrollTop)`;
      const pointIn = `(() => { const r = document.querySelector(${J(LI(edgeRow))}).getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 60), y: r.top + r.height / 2 }; })()`;
      // The seeded list is short (it scrolls ~100px on an iPad): room under it lets any row be brought up to the top band.
      await app.run(`(document.querySelector('.col').style.paddingBottom = '1600px', true)`);
      const inBand = await park(app, LI(edgeRow), 4);
      const top0 = await app.run(SCROLL);
      assert.ok(inBand !== null && inBand <= 8, `the row at the column's top, in its edge band (else this is not the case under test): ${inBand}px`);
      assert.ok(top0 > 40, `the list can scroll up from here (else this is not the case under test): ${top0}`);
      const at = await app.run(pointIn);
      const lifted = await fingerDrag(app, at, { x: at.x + 4, y: at.y }, { steps: 2, release: false });
      assert.equal(lifted.ghost, true, `lifted: ${J(lifted)}`);
      await sleep(500);
      assert.equal(await app.run(SCROLL), top0, "the list never scrolled under a row lifted where it is");
      await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await sleep(400);
      assert.equal((await app.run(THREAD_IDS)).indexOf(edgeRow), now.indexOf(edgeRow), "nothing put in order");
      assert.deepEqual(await app.run(STATE), REST);

      step("moved on towards that edge, the list scrolls");
      await park(app, LI(edgeRow), 4);
      const top1 = await app.run(SCROLL);
      const from = await app.run(pointIn);
      const heading = await fingerDrag(app, from, { x: from.x, y: from.y - 14 }, { steps: 4, release: false });
      await app.until(`${SCROLL} < ${top1}`, 3_000).catch(async () => {
        const c = await app.run(`(() => { const c = document.querySelector('.col').getBoundingClientRect(); return { top: Math.round(c.top), bottom: Math.round(c.bottom) }; })()`);
        throw new Error(`no edge scroll towards the top: ${await app.run(SCROLL)} (from ${top1}); pressed at ${J(from)}, column ${J(c)}, after the moves ${J(heading)}, now ${J(await app.run(STATE))}`);
      });
      const hashHeld = await app.run(`location.hash`);
      await key(app, "Escape", "Escape", 27);
      await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await sleep(300);
      assert.deepEqual(await app.run(STATE), REST, "let go with Escape: nothing left of it");
      // The finger's lift after Escape is a tap to the browser (it moved under its slop): still no click on the row.
      assert.equal(await app.run(`location.hash`), hashHeld, "the lift after Escape opened nothing");
      await app.run(`(document.querySelector('.col').style.paddingBottom = '', true)`);

      if (phone) {
        step("the rail runs across: a project held then moved onto the left half of the first lands before it, an upright line");
        const rail = await app.run(RAIL_IDS);
        assert.equal(await app.run(`getComputedStyle(document.querySelector('.rail')).flexDirection`), "row");
        const p = rail[1];
        const held = await fingerDrag(app, await point(app, RAIL(p)), await point(app, RAIL(rail[0]), 0.2, 0.5), { release: false });
        assert.deepEqual(held.lines, [`before:${rail[0]}`], J(held));
        const bar = await app.run(`(() => { const s = getComputedStyle(document.querySelector(${J(RAIL(rail[0]))}), '::before'); return { w: parseFloat(s.width), h: parseFloat(s.height) }; })()`);
        assert.ok(bar.w === 2 && bar.h > 20, `an upright 2px line: ${J(bar)}`);
        await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await untilBefore(app, RAIL_IDS, p, rail[0], "the rail's order");
      }
    } finally {
      await app.close();
    }
  });
}

const SHOTS = process.env.REORDER_SHOTS;
test("shots: putting in order on the pointer (Dark, Light; desktop, iPad, phone)", { skip: !SHOTS && "REORDER_SHOTS not set" }, async (t) => {
  mkdirSync(SHOTS, { recursive: true });
  for (const [width, height, finger, phone] of [
    [1440, 900, false, false],
    [834, 1194, true, false],
    [390, 844, true, true],
  ]) {
    const app = await openApp({ width, height, hover: !finger, signal: t.signal });
    try {
      if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      for (const mode of ["ink", "paper"]) {
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col')`, 30_000);
        await setUp(app, { open: !phone });
        const name = (what) => join(SHOTS, `${width}x${height}-${mode === "ink" ? "dark" : "light"}-${what}.png`);
        const drag = finger ? fingerDrag : pointerDrag;
        const end = async (at) => {
          if (finger) await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
          else await mouse(app, "mouseReleased", at.x, at.y, { button: "left", buttons: 0, clickCount: 1 });
          await sleep(100);
        };
        const shot = async (what, from, to) => {
          await drag(app, from, to, { release: false });
          await sleep(120);
          await app.shot(name(what));
          // Escape first: let go, nothing is put.
          await key(app, "Escape", "Escape", 27);
          await end(to);
          await app.run(NATIVE_BACK);
          console.log(`shot: ${name(what)}`);
        };
        const rail = await app.run(RAIL_IDS);
        await shot("01-rail", await point(app, RAIL(rail[1])), await point(app, RAIL(rail[0]), phone ? 0.2 : 0.5, phone ? 0.5 : 0.25));
        const threads = await app.run(THREAD_IDS);
        await shot("02-discussions", await point(app, LI(threads[3])), await point(app, LI(threads[1]), 0.5, 0.25));
        if (!phone) {
          const outcomes = await app.run(OUTCOME_IDS);
          if (outcomes.length >= 3) await shot("03-outcomes", await point(app, OG(outcomes[2]), 0.6), await point(app, OG(outcomes[0]), 0.6, 0.25));
          // Off the list, over the composer: a reference's chip and ring again.
          if (await app.run(`!!${MSG}`)) {
            const comp = await app.run(`(() => { const r = ${MSG}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + Math.min(r.height / 2, 12) }; })()`);
            await shot("04-ref-drop", await point(app, LI(threads[2])), comp);
          }
        }
      }
    } finally {
      await app.close();
    }
  }
});
