// A thread, an outcome or a project dragged from the sidebar into the composer lands as a reference chip, never as its
// words and never as nothing (waves/active #25844). Headless Chrome against a real hub (demo/run.mjs):
//
//   a. HTML drag and drop of each kind onto the words (`#msg`, the token input's own drop never reached) and onto the
//      rest of the box (`form.comp`): one `[[pill:ref:<kind>:<id>]]` chip each, the box ringed while one is over it.
//      Dropped on the words, the chip goes where it falls.
//   b. As WebKit (iPadOS Safari, the home-screen app) hands a drag over: `application/x-pill-ref` left out of
//      `dataTransfer.types` and `getData()`, and `data-ui-tokens` stripped from its `text/html`. The drag the page
//      itself began (`markOwnDrag`) still says what it is: the same chip, the same ring.
//   c. This thread onto its own composer, and any reference while a queued message is edited: no chip, no words.
//   d. Where the browser starts no drag of its own (iPadOS: a trackpad's click-and-drag on a row, a finger held then
//      moved): the row drags on its pointer (`pointerRefDrag`). A chip follows the pointer, the box is ringed, the
//      release drops the chip and its click goes nowhere; Escape lets it go, and a drag the browser does start
//      (`dragstart`) ends it at once. A finger's quick move (a swipe, a scroll) never drags.
//   e. Along the rail, a project dropped above another's middle goes before it, below after it (the order the hub
//      keeps, as Chrome and as WebKit hand the drag over). A rail drag whose `dragend` never came (iOS) is forgotten as
//      any other drag starts: a thread then dropped on a project is a reference there, never that project put in order.
//   f. A project with a picture for its icon drags as the project, never as its picture (`Files`, an upload): from the
//      browser's own drag on a mouse's press, as WebKit hands it over, and on the pointer.
//   g. An outcome put off for later (Later, unranked) drags as a reference too, by HTML drag and on an iPad's coarse
//      pointer, and never puts the ranks in order: no `outcome.reorder` is sent.
//
// The HTML drags are sent as the browser would send them (dragstart, dragenter, dragover, drop, dragend), each to the
// element under the point: headless Chrome runs no native drag loop of its own. `DRAG_SHOTS=<dir>` also draws the
// composer with the three chips and a drag over it, Dark and Light, at 1440x900 and 834x1194 (a finger), for the Step 3
// visual audit.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let stepApp = null;
const step = (what) => {
  console.log(`step: ${what}`);
  stepApp?.run(`(window.__step = ${JSON.stringify(what.slice(0, 40))}, true)`).catch(() => {});
};

const LI = (id) => `.col li.trw[data-row-id="${id}"]`;
const OG = (id) => `.col li.og:has(.ogh[data-id="${id}"])`;
const RAIL = (id) => `.rail button[data-project="${id}"]`;
const TOKEN = (kind, id) => `[[pill:ref:${kind}:${id}]]`;
const MSG = `document.querySelector('form.comp #msg')`;
const VALUE = `(${MSG}?.value ?? null)`;
const RING = `!!document.querySelector('form.comp.drop')`;
const GHOST = `!!document.querySelector('.ref-ghost')`;
const openThread = (project, id) => `__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(id)} } })`;

/**
 * The page's own helpers: `__dnd` sends one HTML drag from a source to a point (`degraded`: as WebKit hands it over),
 * `__compPoint` a point on the box off its words, `__msgPoint` one on its words, `__startOf` the left of the words'
 * first letter; counts of the clicks and the browser's own drags that reach the page.
 */
const INSTALL = `(() => {
  const hide = (t) => t.startsWith('application/x-pill-');
  const strip = (dt) => ({
    get types() { return Array.from(dt.types).filter((t) => !hide(t)); },
    getData: (t) => (hide(t) ? '' : t === 'text/html' ? dt.getData(t).replace(/\\sdata-ui-tokens="[^"]*"/g, '') : dt.getData(t)),
    setData: (t, v) => dt.setData(t, v),
    clearData: (t) => dt.clearData(t),
    setDragImage: () => {},
    get files() { return dt.files; },
    get items() { return dt.items; },
    get dropEffect() { return dt.dropEffect; },
    set dropEffect(v) { dt.dropEffect = v; },
    get effectAllowed() { return dt.effectAllowed; },
    set effectAllowed(v) { dt.effectAllowed = v; },
  });
  const fire = (el, type, dt, x, y, degraded) => {
    const ev = new DragEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, dataTransfer: dt });
    if (degraded) Object.defineProperty(ev, 'dataTransfer', { value: strip(dt) });
    return el.dispatchEvent(ev);
  };
  // Solid applies what a handler set a microtask later: the ring is read once that has run.
  const tick = () => new Promise((r) => setTimeout(r, 0));
  window.__dnd = async (src, x, y, { degraded = false } = {}) => {
    const s = document.querySelector(src);
    if (!s) return { error: 'no source ' + src };
    s.scrollIntoView({ block: 'nearest' });
    const r = s.getBoundingClientRect();
    const dt = new DataTransfer();
    // What the page sets as the drop's effect, kept on the object itself (a drag the page made is never the browser's).
    let effectNow = 'none';
    Object.defineProperty(dt, 'dropEffect', { configurable: true, get: () => effectNow, set: (v) => (effectNow = v) });
    const started = fire(s, 'dragstart', dt, r.left + 8, r.top + r.height / 2, false);
    // A browser moves on to the drag's first dragover in a task of its own.
    await tick();
    const t = document.elementFromPoint(x, y);
    if (!t) return { error: 'nothing at ' + x + ',' + y };
    fire(t, 'dragenter', dt, x, y, degraded);
    const accepted = !fire(t, 'dragover', dt, x, y, degraded);
    const effect = dt.dropEffect;
    await tick();
    const ringed = ${RING};
    const dropped = !fire(t, 'drop', dt, x, y, degraded);
    fire(s, 'dragend', dt, x, y, false);
    await tick();
    return { started, accepted, effect, ringed, dropped, on: t.id || t.className || t.tagName, ringAfter: ${RING}, dragging: document.documentElement.dataset.dragging ?? null };
  };
  window.__compPoint = () => {
    const f = document.querySelector('form.comp');
    const w = f.querySelector('.rte-w');
    const r = f.getBoundingClientRect();
    for (let y = r.top + 3; y < r.bottom - 2; y += 4)
      for (let x = r.left + 3; x < r.right - 2; x += 6) {
        const t = document.elementFromPoint(x, y);
        if (t && f.contains(t) && !w.contains(t)) return { x, y };
      }
    return null;
  };
  window.__msgPoint = () => {
    const r = ${MSG}.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + Math.min(r.height / 2, 12) };
  };
  window.__startOf = () => {
    const walk = document.createTreeWalker(${MSG}, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.textContent.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) });
    const n = walk.nextNode();
    if (!n) return null;
    const range = document.createRange();
    range.setStart(n, 0);
    range.setEnd(n, 1);
    const b = range.getBoundingClientRect();
    return { x: b.left + 1, y: b.top + b.height / 2 };
  };
  window.__clicks = 0;
  window.__dragstarts = 0;
  document.addEventListener('click', () => window.__clicks++);
  window.addEventListener('dragstart', (e) => { window.__dragstarts++; const t = e.target; (window.__dragLog ??= []).push({ step: window.__step ?? null, tag: t?.tagName, cls: String(t?.className?.baseVal ?? t?.className ?? ''), project: t?.closest?.('[data-project]')?.dataset.project ?? null, draggable: t?.getAttribute?.('draggable') ?? null, trusted: e.isTrusted }); }, true);
  return true;
})()`;

const count = (app, tok) => app.run(`(${VALUE} ?? '').split(${J(tok)}).length - 1`);
/** The words with every reference token taken out: none of a dragged thing's name may be left there. */
const bare = (app) => app.run(`(${VALUE} ?? '').replace(/\\[\\[pill:[^\\]]+\\]\\]/g, '').trim()`);
const clear = (app) => app.run(`(${MSG}.value = '', true)`);
const center = (app, sel) => app.run(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 40), y: r.top + r.height / 2 }; })()`);
const mouse = (app, type, x, y, extra = {}) => app.send("Input.dispatchMouseEvent", { type, x, y, ...extra });
const key = async (app, k, code, vk) => {
  await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
};

/**
 * The row under a point as iPadOS Safari takes a button or a list row: no drag of the browser's own starts from it
 * (`draggable` off). This headless Chrome does start one from a mouse's press and move (and the pointer's drag rightly
 * stands down for it); with it off, the pointer's is the drag under test. Gives back a function that puts it back.
 */
// Every sidebar row, not only the pressed one: an outcome put in order on the pointer previews its new place as it
// moves, so another row comes to stand under the press, and Blink looks for what to drag at the press's point.
const noNativeDrag = async (app, at) => {
  await app.run(`(() => { const off = (e) => { if (e.dataset.wasDraggable === undefined) e.dataset.wasDraggable = e.getAttribute('draggable'); e.setAttribute('draggable', 'false'); }; for (const e of document.querySelectorAll('.rail button[draggable], .col li[draggable]')) off(e); const e = document.elementFromPoint(${at.x}, ${at.y})?.closest('[draggable="true"]'); if (!e) return false; off(e); return true; })()`);
  return () => app.run(`(() => { for (const e of document.querySelectorAll('[data-was-draggable]')) { e.setAttribute('draggable', e.dataset.wasDraggable); delete e.dataset.wasDraggable; } return true; })()`);
};

/** What the page shows of a drag, and what is under `at`, for a failure's message. */
const why = (app, at) => app.run(`({ ghost: !!document.querySelector('.ref-ghost'), dragging: document.documentElement.dataset.dragging ?? null, dragstarts: window.__dragstarts, clicks: window.__clicks, hash: location.hash, under: (() => { const e = document.elementFromPoint(${at.x}, ${at.y}); return e ? (e.closest('[data-project]')?.dataset.project ?? e.className ?? e.tagName) : null; })(), dragLog: window.__dragLog ?? [], icon: (() => { const b = document.querySelector('.rail button[data-project]'); return b ? [...b.querySelectorAll('*')].map((e) => e.tagName + (e.getAttribute('draggable') ? '[' + e.getAttribute('draggable') + ']' : '')).join(' ') : null; })(), rail: [...document.querySelectorAll('.rail button[data-project]')].map((b) => b.dataset.project + (b.classList.contains('drg') ? '*' : '') + (b.getAttribute('draggable') === 'false' ? '-' : '')) })`);
/** Presses on `from`, moves to `to` in steps with the button down (a trackpad's click-and-drag); `release` lets go. */
async function pointerDrag(app, from, to, { release = true, steps = 14, pointerType = "mouse" } = {}) {
  const restore = await noNativeDrag(app, from);
  await mouse(app, "mouseMoved", from.x, from.y, { pointerType });
  await mouse(app, "mousePressed", from.x, from.y, { button: "left", buttons: 1, clickCount: 1, pointerType });
  for (let i = 1; i <= steps; i++) {
    const x = from.x + ((to.x - from.x) * i) / steps;
    const y = from.y + ((to.y - from.y) * i) / steps;
    await mouse(app, "mouseMoved", x, y, { button: "left", buttons: 1, pointerType });
    await sleep(16);
  }
  const during = await app.run(`({ ghost: ${GHOST}, ring: ${RING}, dragging: document.documentElement.dataset.dragging ?? null })`);
  if (release) await mouse(app, "mouseReleased", to.x, to.y, { button: "left", buttons: 0, clickCount: 1, pointerType });
  await sleep(60);
  if (release) await restore();
  return during;
}

/** A finger held on `from` (`holdMs`), then moved to `to` and lifted. */
async function fingerDrag(app, from, to, { holdMs = 450, steps = 14 } = {}) {
  await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from.x, y: from.y, id: 1 }] });
  await sleep(holdMs);
  for (let i = 1; i <= steps; i++) {
    const x = from.x + ((to.x - from.x) * i) / steps;
    const y = from.y + ((to.y - from.y) * i) / steps;
    await app.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y, id: 1 }] });
    await sleep(16);
  }
  const during = await app.run(`({ ghost: ${GHOST}, ring: ${RING} })`);
  await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(60);
  return during;
}

/** Thread A open in the first project; B another discussion, O an outcome and P another project, all in the sidebar. */
async function setUp(app) {
  const project = app.world.projects[0];
  const other = app.world.projects[1];
  const A = app.world.threads[0];
  await app.until(`__pill.the().status.caughtUp && !document.querySelector('.scr.app.isync')`, 30_000);
  await app.run(openThread(project, A));
  await app.until(`!!${MSG} && !!document.querySelector(${J(LI(A))})`, 20_000);
  await app.run(INSTALL);
  const got = await app.until(`(() => {
    const B = [...document.querySelectorAll('.col li.trw[data-row-id]')].map((li) => li.dataset.rowId).find((id) => id !== ${J(A)});
    const O = document.querySelector('.col li.og .ogh[data-id]')?.dataset.id;
    const P = document.querySelector(${J(RAIL(other))}) ? ${J(other)} : null;
    return B && O && P ? { B, O, P } : null;
  })()`, 15_000);
  const title = (kind, id) => app.run(`__pill.the().row(${J(kind)}, ${J(id)})?.title ?? __pill.the().row(${J(kind)}, ${J(id)})?.name ?? ''`);
  const sources = [
    { kind: "thread", id: got.B, sel: LI(got.B), title: await title("thread", got.B) },
    { kind: "outcome", id: got.O, sel: OG(got.O), title: await title("outcome", got.O) },
    { kind: "project", id: got.P, sel: RAIL(got.P), title: await title("project", got.P) },
  ];
  return { project, A, ...got, sources };
}

test("a thread, an outcome or a project dragged into the composer lands as a chip (HTML drag, as Chrome and as WebKit hand it over)", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const s = await setUp(app);
    const comp = await app.run(`__compPoint()`);
    assert.ok(comp, "a point on the box, off its words");
    for (const degraded of [false, true]) {
      for (const src of s.sources) {
        for (const where of ["words", "box"]) {
          step(`${degraded ? "WebKit" : "Chrome"} drag of the ${src.kind} onto the ${where}`);
          await clear(app);
          const at = where === "words" ? await app.run(`__msgPoint()`) : comp;
          const r = await app.run(`__dnd(${J(src.sel)}, ${at.x}, ${at.y}, { degraded: ${degraded} })`);
          assert.ok(!r.error, J(r));
          assert.equal(r.accepted, true, `the drag is taken over the ${where}: ${J(r)}`);
          assert.equal(r.effect, "copy", `as a copy (every engine takes it): ${J(r)}`);
          assert.equal(r.ringed, true, `the box ringed while it is over the ${where}: ${J(r)}`);
          assert.equal(r.dropped, true, `the drop is the page's (never the browser's): ${J(r)}`);
          assert.equal(r.ringAfter, false, `the ring gone with the drop: ${J(r)}`);
          assert.equal(r.dragging, null, `no drag marked on the page after it: ${J(r)}`);
          await app.until(`(${VALUE} ?? '').includes(${J(TOKEN(src.kind, src.id))})`, 3_000).catch(async () => {
            throw new Error(`no ${src.kind} chip from a ${degraded ? "WebKit" : "Chrome"} drop on the ${where}: ${J(await app.run(VALUE))} ${J(r)}`);
          });
          assert.equal(await count(app, TOKEN(src.kind, src.id)), 1, `one chip, never two: ${await app.run(VALUE)}`);
          assert.equal(await bare(app), "", `nothing but the chip (never its name as words): ${J(await app.run(VALUE))}`);
          assert.equal(await app.run(`${MSG}.querySelectorAll('.ich[data-kind=${J(src.kind)}]').length`), 1, "drawn as a chip of its kind");
        }
      }
    }

    step("dropped on the words, the chip goes where it falls");
    await app.run(`(${MSG}.value = 'hello world', true)`);
    await app.until(`!!__startOf()`);
    const start = await app.run(`__startOf()`);
    const thread = s.sources[0];
    const r = await app.run(`__dnd(${J(thread.sel)}, ${start.x}, ${start.y})`);
    assert.equal(r.dropped, true, J(r));
    await app.until(`(${VALUE} ?? '').startsWith(${J(`${TOKEN("thread", thread.id)} hello world`)})`, 3_000).catch(async () => {
      throw new Error(`not where it fell: ${J(await app.run(VALUE))}`);
    });

    step("this thread onto its own composer: nothing");
    const selfTitle = await app.run(`__pill.the().row('thread', ${J(s.A)})?.title ?? ''`);
    for (const degraded of [false, true]) {
      for (const at of [await app.run(`__msgPoint()`), comp]) {
        await clear(app);
        const self = await app.run(`__dnd(${J(LI(s.A))}, ${at.x}, ${at.y}, { degraded: ${degraded} })`);
        assert.ok(!self.error, J(self));
        assert.equal(self.ringed, false, `never ringed for itself: ${J(self)}`);
        assert.equal(self.effect, "none", `turned away: ${J(self)}`);
        await sleep(100);
        assert.equal(await app.run(VALUE), "", `no chip and no words for itself (${selfTitle}): ${J(self)}`);
      }
    }

    step("a project dragged onto another along the rail (as WebKit hands it over): put in order, never a discussion there");
    for (const degraded of [false, true]) {
      const hash = await app.run(`location.hash`);
      const onto = await center(app, RAIL(s.project));
      const before = await app.run(`[...document.querySelectorAll('.rail button[data-project]')].map((b) => b.dataset.project)`);
      const r = await app.run(`__dnd(${J(RAIL(s.P))}, ${onto.x}, ${onto.y}, { degraded: ${degraded} })`);
      assert.ok(!r.error, J(r));
      assert.equal(r.accepted, true, `the rail takes its own project's drag: ${J(r)}`);
      assert.equal(r.effect, "move", `as a move, never a reference's copy: ${J(r)}`);
      assert.equal(r.dropped, true, J(r));
      await sleep(400);
      assert.equal(await app.run(`location.hash`), hash, `nothing opened (no discussion started in the neighbour): ${J(r)}`);
      assert.equal(await app.run(`!!document.querySelector('.rail button.dpo')`), false, "no project marked as a place to drop");
      const after = await app.run(`[...document.querySelectorAll('.rail button[data-project]')].map((b) => b.dataset.project)`);
      assert.deepEqual([...after].sort(), [...before].sort(), "the same projects, at most in another order");
    }
  } finally {
    await app.close();
  }
});

const RAIL_ORDER = `[...document.querySelectorAll('.rail button[data-project]')].map((b) => b.dataset.project)`;
/** A point on a project's rail button, `frac` of the way down it. */
const railAt = (app, id, frac) => app.run(`(() => { const e = document.querySelector(${J(RAIL(id))}); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height * ${frac} }; })()`);
/** The rail's order once `moving` is put before (or after) `target`, as `Rail.moveTo` puts it. */
const putInOrder = (ids, moving, target, after) => {
  const rest = ids.filter((id) => id !== moving);
  rest.splice(rest.indexOf(target) + (after ? 1 : 0), 0, moving);
  return rest;
};

test("a project dragged along the rail is put in order: above another's middle before it, below after it (Chrome, WebKit)", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const s = await setUp(app);
    const rankOf = (id) => rows(app.hub, "project").find((p) => p.id === id)?.rank ?? null;
    for (const degraded of [false, true]) {
      for (const after of [false, true]) {
        step(`${degraded ? "WebKit" : "Chrome"} drag of a project onto the ${after ? "lower" : "upper"} half of another`);
        const hash = await app.run(`location.hash`);
        const before = await app.run(RAIL_ORDER);
        const rank = rankOf(s.P);
        const want = putInOrder(before, s.P, s.project, after);
        // The lower half comes second: the project then sits just before its target, so the drop must move it.
        if (after) assert.notDeepEqual(want, before, "a drop that changes the order");
        const at = await railAt(app, s.project, after ? 0.8 : 0.2);
        const r = await app.run(`__dnd(${J(RAIL(s.P))}, ${at.x}, ${at.y}, { degraded: ${degraded} })`);
        assert.ok(!r.error, J(r));
        assert.equal(r.accepted, true, `the rail takes its own project's drag: ${J(r)}`);
        assert.equal(r.effect, "move", `as a move: ${J(r)}`);
        assert.equal(r.dropped, true, J(r));
        await app.until(`JSON.stringify(${RAIL_ORDER}) === ${J(J(want))}`, 5_000).catch(async () => {
          throw new Error(`not put in order: ${J(await app.run(RAIL_ORDER))}, wanted ${J(want)} (${J(r)})`);
        });
        if (J(want) !== J(before)) assert.notEqual(rankOf(s.P), rank, "the hub keeps its new place (`project.rank`)");
        assert.equal(await app.run(`location.hash`), hash, "nothing opened");
        assert.equal(await app.run(`!!document.querySelector('.rail button.dpb, .rail button.dpa, .rail button.dpo')`), false, "no mark left on the rail");
      }
    }
  } finally {
    await app.close();
  }
});

test("a rail drag whose end never came (iOS) is forgotten as another drag starts: a thread dropped on a project is a reference there", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const s = await setUp(app);
    const B = s.sources[0];
    for (const degraded of [false, true]) {
      step(`${degraded ? "WebKit" : "Chrome"}: a project's drag along the rail, its dragend never sent`);
      await app.run(openThread(s.project, s.A));
      await app.until(`!!${MSG} && location.hash.includes(${J(s.A)}) && !!document.querySelector(${J(B.sel)})`, 10_000);
      const order = await app.run(RAIL_ORDER);
      await app.run(`(() => { document.querySelector(${J(RAIL(s.P))}).dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() })); return true; })()`);
      await sleep(50);
      // The rail still holds that drag: a drag over it with no dragstart of its own is taken as that project's move.
      const on = await center(app, RAIL(s.project));
      const stale = await app.run(`(() => {
        const t = document.querySelector(${J(RAIL(s.project))});
        const dt = new DataTransfer();
        // As __dnd keeps it: a DataTransfer the page made takes no dropEffect of its own.
        let effect = 'none';
        Object.defineProperty(dt, 'dropEffect', { configurable: true, get: () => effect, set: (v) => (effect = v) });
        const ev = new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: ${on.x}, clientY: ${on.y}, dataTransfer: dt });
        t.dispatchEvent(ev);
        return { taken: ev.defaultPrevented, effect: dt.dropEffect };
      })()`);
      assert.deepEqual(stale, { taken: true, effect: "move" }, "the rail's drag left standing (else this is not the case under test)");
      await app.run(`(document.querySelector(${J(RAIL(s.project))}).dispatchEvent(new DragEvent('dragleave', { bubbles: true })), true)`);

      step(`${degraded ? "WebKit" : "Chrome"}: a thread then dropped on a project`);
      const r = await app.run(`__dnd(${J(B.sel)}, ${on.x}, ${on.y}, { degraded: ${degraded} })`);
      assert.ok(!r.error, J(r));
      assert.equal(r.accepted, true, `taken: ${J(r)}`);
      assert.equal(r.effect, "copy", `as a reference, never the stale project's move: ${J(r)}`);
      assert.equal(r.dropped, true, J(r));
      const started = `(() => { const p = __pillRoute.place(); return p.project === ${J(s.project)} && p.screen.kind === 'new'; })()`;
      await app.until(started, 5_000).catch(async () => {
        throw new Error(`no discussion started there with it: ${J(await app.run("__pillRoute.place()"))} (${J(r)})`);
      });
      await sleep(300);
      assert.deepEqual(await app.run(RAIL_ORDER), order, "the rail's order untouched");
    }
  } finally {
    await app.close();
  }
});

const LATER = `.col ol.ord > li.og-later`;
/** Every command the page sends from here on, by name (`__pill.the().send`, which `sync.ts` sends all of them through). */
const SPY = `(() => { const t = __pill.the(), send = t.send; window.__sent = []; t.send = function (name, ...a) { window.__sent.push(name); return send.call(this, name, ...a); }; return true; })()`;
const SENT = (name) => `window.__sent.filter((n) => n === ${J(name)}).length`;
const RANKED = `[...document.querySelectorAll('.col ol.ord > li.og > .ogh')].map((b) => b.dataset.id)`;

/** The lean seed's outcome put off for later, in the sidebar's list, with the commands watched. */
async function setUpLater(app) {
  const s = await setUp(app);
  const row = rows(app.hub, "outcome").find((o) => o.project === s.project && !o.parent && o.state === "later");
  assert.ok(row, "the lean seed parks an outcome");
  await app.until(`!!document.querySelector(${J(LATER)})`, 10_000);
  assert.equal(await app.run(`document.querySelector(${J(LATER)}).querySelector('.row .one').textContent`), row.title, "its row");
  await app.run(SPY);
  const ranked = await app.run(RANKED);
  assert.ok(ranked.length >= 2, "ranked outcomes a drag could put in order");
  /** The chip is in the words, alone, and nothing was put in another order: not sent, not drawn, not kept by the hub. */
  const landed = async (what) => {
    await app.until(`(${VALUE} ?? '').includes(${J(TOKEN("outcome", row.id))})`, 3_000).catch(async () => {
      throw new Error(`no chip of the Later outcome (${what}): ${J(await app.run(VALUE))} (the browser's drags: ${await app.run("window.__dragstarts")})`);
    });
    assert.equal(await count(app, TOKEN("outcome", row.id)), 1, `one chip, never two (${what})`);
    assert.equal(await bare(app), "", `nothing but the chip (${what})`);
    await unordered(what);
  };
  const unordered = async (what) => {
    await sleep(150);
    assert.equal(await app.run(SENT("outcome.reorder")), 0, `outcome.reorder is never sent (${what})`);
    assert.deepEqual(await app.run(RANKED), ranked, `the ranks as they were (${what})`);
    const now = rows(app.hub, "outcome").find((o) => o.id === row.id);
    assert.deepEqual([now.state, now.rank], [row.state, row.rank], `still Later, its own rank untouched (${what})`);
  };
  /** The watch sees a reorder when one is sent (the first rank moved down with the arrow key): its 0 means something. */
  const control = async () => {
    await app.run(`(() => { const b = document.querySelector('.col ol.ord > li.og > .ogh'); b.focus(); b.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })); return true; })()`);
    await app.until(`${SENT("outcome.reorder")} === 1`, 5_000);
  };
  return { ...s, row, ranked, landed, unordered, control };
}

test("an outcome put off for later dragged into the composer lands as a chip and puts nothing in order (HTML drag, Chrome and WebKit)", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const s = await setUpLater(app);
    for (const degraded of [false, true]) {
      const as = degraded ? "WebKit" : "Chrome";
      for (const where of ["words", "box"]) {
        step(`${as} drag of the Later outcome onto the ${where}`);
        await clear(app);
        const at = await app.run(where === "words" ? `__msgPoint()` : `__compPoint()`);
        const r = await app.run(`__dnd(${J(LATER)}, ${at.x}, ${at.y}, { degraded: ${degraded} })`);
        assert.ok(!r.error, J(r));
        assert.deepEqual([r.accepted, r.effect, r.ringed, r.dropped, r.ringAfter, r.dragging], [true, "copy", true, true, false, null], J(r));
        await s.landed(`${as}, ${where}`);
      }
      step(`${as} drag of the Later outcome onto a ranked one: not a place for it`);
      await clear(app);
      const on = await center(app, OG(s.ranked[0]));
      const r = await app.run(`__dnd(${J(LATER)}, ${on.x}, ${on.y}, { degraded: ${degraded} })`);
      assert.ok(!r.error, J(r));
      assert.deepEqual([r.accepted, r.dropped], [false, false], `the ranks take no Later outcome: ${J(r)}`);
      await s.unordered(`${as}, onto a rank`);
    }
    await s.control();
  } finally {
    await app.close();
  }
});

test("on an iPad (834x1194, coarse) an outcome put off for later drags by a held finger and by a trackpad: a chip, nothing put in order", async (t) => {
  const app = await openApp({ width: 834, height: 1194, signal: t.signal });
  try {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const s = await setUpLater(app);
    assert.equal(await app.run(`matchMedia('(pointer: coarse)').matches`), true, "a coarse pointer");
    const to = await app.run(`__msgPoint()`);
    for (const [what, drag] of [
      ["a held finger", (from) => fingerDrag(app, from, to)],
      ["a trackpad", (from) => pointerDrag(app, from, to)],
    ]) {
      step(`${what} drags the Later outcome`);
      await clear(app);
      const hash = await app.run(`location.hash`);
      const during = await drag(await center(app, LATER));
      assert.deepEqual([during.ghost, during.ring], [true, true], `a chip follows it, the box ringed (${what})`);
      await s.landed(what);
      assert.deepEqual(await app.run(`({ ghost: ${GHOST}, ring: ${RING} })`), { ghost: false, ring: false }, `gone with the release (${what})`);
      assert.equal(await app.run(`location.hash`), hash, `nothing opened (${what})`);
    }
    step("a held finger lets the Later outcome go over a ranked one: nothing put in order");
    await clear(app);
    const during = await fingerDrag(app, await center(app, LATER), await center(app, OG(s.ranked[0])));
    assert.equal(during.ghost, true, "a drag was under way over the rank, its chip following the finger");
    await s.unordered("a finger, onto a rank");
    await s.control();
  } finally {
    await app.close();
  }
});

/** A one-pixel PNG: a project's picture for its icon. */
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test("a project with a picture for its icon drags as the project, never as its picture", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const s = await setUp(app);
    const P = s.sources[2];
    const PIC = `${RAIL(s.P)} img.pic`;
    step("the other project given a picture for its icon");
    const set = await app.run(`(async () => {
      const up = await __pill.the().send('picture.upload', { data: ${J(PNG)} }).answer;
      const at = up?.output?.at ?? up?.result?.at ?? up?.at;
      if (!at) return 'upload: ' + JSON.stringify(up);
      const a = await __pill.the().send('project.set_icon', { project: ${J(s.P)}, icon: { kind: 'picture', at } }).answer;
      return a?.ok ? true : 'set_icon: ' + JSON.stringify(a);
    })()`);
    assert.equal(set, true, String(set));
    await app.until(`!!document.querySelector(${J(PIC)})`, 10_000);
    assert.deepEqual(
      await app.run(`(() => { const i = document.querySelector(${J(PIC)}); return { attr: i.getAttribute('draggable'), draggable: i.draggable, userDrag: getComputedStyle(i).getPropertyValue('-webkit-user-drag') }; })()`),
      { attr: "false", draggable: false, userDrag: "none" },
      "the picture itself is never a drag's source",
    );
    const attachments = `document.querySelectorAll('form.comp li.ach').length`;
    const none = await app.run(attachments);

    step("the browser's own drag, from a mouse pressed on the picture: the project's button is what drags");
    await app.run(`(() => {
      window.__picDrag = null;
      window.addEventListener('dragstart', (e) => {
        if (window.__picDrag) return;
        const t = e.target;
        window.__picDrag = { tag: t.tagName, project: t.dataset?.project ?? null, types: Array.from(e.dataTransfer?.types ?? []) };
      });
      return true;
    })()`);
    await app.send("Input.setInterceptDrags", { enabled: true });
    try {
      const from = await center(app, PIC);
      await mouse(app, "mouseMoved", from.x, from.y);
      await mouse(app, "mousePressed", from.x, from.y, { button: "left", buttons: 1, clickCount: 1 });
      for (let i = 1; i <= 10; i++) {
        await mouse(app, "mouseMoved", from.x + 12 * i, from.y + 6 * i, { button: "left", buttons: 1 });
        await sleep(16);
      }
      await app.until(`!!window.__picDrag`, 3_000).catch(() => {
        throw new Error("the browser started no drag from a mouse pressed on the picture");
      });
      const got = await app.run(`window.__picDrag`);
      assert.equal(got.tag, "BUTTON", `the project's button drags, never its picture: ${J(got)}`);
      assert.equal(got.project, s.P, J(got));
      assert.ok(got.types.includes("application/x-pill-ref"), `carries the project as a reference: ${J(got)}`);
      assert.ok(!got.types.includes("Files"), `never the picture as a file: ${J(got)}`);
      await app.send("Input.dispatchDragEvent", { type: "dragCancel", x: from.x, y: from.y, data: { items: [], dragOperationsMask: 1 } }).catch(() => {});
      await mouse(app, "mouseReleased", from.x + 120, from.y + 60, { button: "left", buttons: 0, clickCount: 1 });
    } finally {
      await app.send("Input.setInterceptDrags", { enabled: false }).catch(() => {});
      await app.run(`(document.querySelector(${J(RAIL(s.P))})?.dispatchEvent(new DragEvent('dragend', { bubbles: true })), true)`);
    }
    await app.run(openThread(s.project, s.A));
    await app.until(`!!${MSG} && location.hash.includes(${J(s.A)})`, 10_000);
    await sleep(200);

    for (const degraded of [false, true]) {
      step(`${degraded ? "WebKit" : "Chrome"} drag from the picture into the composer: the project's chip, no picture`);
      await clear(app);
      const to = await app.run(`__msgPoint()`);
      const r = await app.run(`__dnd(${J(PIC)}, ${to.x}, ${to.y}, { degraded: ${degraded} })`);
      assert.ok(!r.error, J(r));
      assert.equal(r.effect, "copy", J(r));
      assert.equal(r.dropped, true, J(r));
      await app.until(`(${VALUE} ?? '').includes(${J(TOKEN("project", s.P))})`, 3_000).catch(async () => {
        throw new Error(`no project chip: ${J(await app.run(VALUE))} ${J(r)}`);
      });
      assert.equal(await bare(app), "", "nothing but the chip");
      assert.equal(await app.run(attachments), none, "no picture attached");
    }

    step("on the pointer (iPadOS trackpad), pressed on the picture: the project's chip");
    await clear(app);
    const starts = await app.run(`window.__dragstarts`);
    const during = await pointerDrag(app, await center(app, PIC), await app.run(`__msgPoint()`));
    assert.deepEqual(during, { ghost: true, ring: true, dragging: "ref" }, "a chip follows the pointer, the box ringed");
    assert.equal(await app.run(`window.__dragstarts`), starts, "the browser started no drag of its own");
    await app.until(`(${VALUE} ?? '').includes(${J(TOKEN("project", P.id))})`, 3_000).catch(async () => {
      throw new Error(`no project chip from the pointer: ${J(await app.run(VALUE))}`);
    });
    assert.equal(await app.run(attachments), none, "no picture attached");

    step("from the picture along the rail, onto another's lower half: put after it");
    const before = await app.run(RAIL_ORDER);
    const at = await railAt(app, s.project, 0.8);
    const moved = await app.run(`__dnd(${J(PIC)}, ${at.x}, ${at.y})`);
    assert.equal(moved.effect, "move", J(moved));
    const want = putInOrder(before, s.P, s.project, true);
    await app.until(`JSON.stringify(${RAIL_ORDER}) === ${J(J(want))}`, 5_000).catch(async () => {
      throw new Error(`not put in order: ${J(await app.run(RAIL_ORDER))}, wanted ${J(want)}`);
    });
  } finally {
    await app.close();
  }
});

test("where the browser starts no drag (iPadOS trackpad), a sidebar row drags on its pointer", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  stepApp = app;
  try {
    const s = await setUp(app);
    const to = await app.run(`__msgPoint()`);
    for (const src of s.sources) {
      step(`a click-and-drag of the ${src.kind} to the composer`);
      await clear(app);
      const from = await center(app, src.sel);
      const hash = await app.run(`location.hash`);
      const clicks = await app.run(`window.__clicks`);
      const during = await pointerDrag(app, from, to);
      assert.deepEqual(during, { ghost: true, ring: true, dragging: "ref" }, `a chip follows the pointer and the box is ringed: ${src.kind}`);
      assert.equal(await app.run(`window.__dragstarts`), 0, "the browser started no drag of its own (else this is not the case under test)");
      await app.until(`(${VALUE} ?? '').includes(${J(TOKEN(src.kind, src.id))})`, 3_000).catch(async () => {
        throw new Error(`no ${src.kind} chip from a pointer drag: ${J(await app.run(VALUE))}`);
      });
      assert.equal(await bare(app), "", "nothing but the chip");
      assert.deepEqual(await app.run(`({ ghost: ${GHOST}, ring: ${RING}, dragging: document.documentElement.dataset.dragging ?? null })`), { ghost: false, ring: false, dragging: null }, "all of it gone with the release");
      assert.equal(await app.run(`window.__clicks`), clicks, "its click went nowhere");
      assert.equal(await app.run(`location.hash`), hash, "nothing opened");
    }

    step("a click on a row still opens it, a short wobble still a click");
    const B = s.sources[0];
    const at = await center(app, B.sel);
    // As iPadOS takes the row (no drag of the browser's own), as everywhere in this test. Left draggable, Chrome at its
    // 2x launch scale reads the 3px wobble as 6 device pixels, past its own 3px drag threshold, and starts a native drag
    // that takes the click (#27025): not the case under test, and not what an iPad does.
    const wobbleBack = await noNativeDrag(app, at);
    const drags0 = await app.run(`window.__dragstarts`);
    await mouse(app, "mouseMoved", at.x, at.y);
    await mouse(app, "mousePressed", at.x, at.y, { button: "left", buttons: 1, clickCount: 1 });
    await mouse(app, "mouseMoved", at.x + 3, at.y + 1, { button: "left", buttons: 1 });
    assert.equal(await app.run(GHOST), false, "no chip for a wobble");
    await mouse(app, "mouseReleased", at.x + 3, at.y + 1, { button: "left", buttons: 0, clickCount: 1 });
    await app.until(`location.hash.includes(${J(B.id)})`, 5_000).catch(async () => {
      throw new Error(`the wobble opened nothing (the browser's drags meanwhile: ${(await app.run(`window.__dragstarts`)) - drags0}; hash ${await app.run(`location.hash`)})`);
    });
    await wobbleBack();
    await app.run(openThread(s.project, s.A));
    await app.until(`!!${MSG} && ${MSG}.isConnected && location.hash.includes(${J(s.A)})`, 10_000);
    await sleep(200);

    step("Escape lets a pointer drag go");
    await clear(app);
    const from = await center(app, B.sel);
    const held = await pointerDrag(app, from, to, { release: false });
    assert.equal(held.ghost, true, "dragging");
    await key(app, "Escape", "Escape", 27);
    assert.deepEqual(await app.run(`({ ghost: ${GHOST}, ring: ${RING} })`), { ghost: false, ring: false }, "let go");
    await mouse(app, "mouseReleased", to.x, to.y, { button: "left", buttons: 0, clickCount: 1 });
    await sleep(100);
    assert.equal(await app.run(VALUE), "", "nothing dropped");

    step("a drag the browser does start ends the pointer's at once");
    const s0 = await center(app, B.sel);
    // Its own drag sent by hand below, at a point of the test's choosing: Chrome's is kept out of it.
    const back = await noNativeDrag(app, s0);
    await mouse(app, "mouseMoved", s0.x, s0.y);
    await mouse(app, "mousePressed", s0.x, s0.y, { button: "left", buttons: 1, clickCount: 1 });
    await mouse(app, "mouseMoved", s0.x + 4, s0.y, { button: "left", buttons: 1 });
    await app.run(`(() => { window.__dt2 = new DataTransfer(); document.querySelector(${J(B.sel)}).dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: window.__dt2 })); return true; })()`);
    for (let i = 1; i <= 10; i++) await mouse(app, "mouseMoved", s0.x + ((to.x - s0.x) * i) / 10, s0.y + ((to.y - s0.y) * i) / 10, { button: "left", buttons: 1 });
    assert.equal(await app.run(GHOST), false, "no chip of the pointer's: the browser's drag is the drag");
    await app.run(`(document.querySelector(${J(B.sel)}).dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: window.__dt2 })), true)`);
    await mouse(app, "mouseReleased", to.x, to.y, { button: "left", buttons: 0, clickCount: 1 });
    await sleep(100);
    assert.equal(await app.run(VALUE), "", "nothing dropped by the pointer");
    await back();

    step("this thread on the pointer onto its own composer: nothing");
    const own = await center(app, LI(s.A));
    const self = await pointerDrag(app, own, to);
    assert.equal(self.ghost, true, "it drags");
    assert.equal(self.ring, false, "never ringed for itself");
    await sleep(100);
    assert.equal(await app.run(VALUE), "", "no chip and no words for itself");

    step("onto a project in the rail: marked as a place to start a discussion with it, never for itself");
    const rail = await center(app, RAIL(s.P));
    const onRail = await pointerDrag(app, await center(app, B.sel), rail, { release: false });
    assert.equal(onRail.ghost, true, "dragging");
    assert.equal(await app.run(`document.querySelector(${J(RAIL(s.P))}).classList.contains('dpo')`), true, "the project is marked");
    await key(app, "Escape", "Escape", 27);
    await mouse(app, "mouseReleased", rail.x, rail.y, { button: "left", buttons: 0, clickCount: 1 });
    // The project itself, out to the composer and back over its own button.
    const out = await pointerDrag(app, rail, to, { release: false });
    if (out.ghost !== true) assert.fail(`the project drags (out and back): ${J(await why(app, rail))}`);
    for (let i = 1; i <= 8; i++) await mouse(app, "mouseMoved", to.x + ((rail.x - to.x) * i) / 8, to.y + ((rail.y - to.y) * i) / 8, { button: "left", buttons: 1 });
    assert.equal(await app.run(GHOST), true, "still dragging over its own button");
    assert.equal(await app.run(`document.querySelector(${J(RAIL(s.P))}).classList.contains('dpo')`), false, "a project never marked for itself");
    await key(app, "Escape", "Escape", 27);
    await mouse(app, "mouseReleased", rail.x, rail.y, { button: "left", buttons: 0, clickCount: 1 });

    step("a project on the pointer onto another project: never marked, never a discussion there");
    const other = await center(app, RAIL(s.project));
    const hash0 = await app.run(`location.hash`);
    const clicks0 = await app.run(`window.__clicks`);
    // Out to the composer (so it drags), then onto the other project, and let go there.
    const outP = await pointerDrag(app, rail, to, { release: false });
    if (outP.ghost !== true) assert.fail(`the project drags (onto another project): ${J(await why(app, rail))}`);
    for (let i = 1; i <= 8; i++) await mouse(app, "mouseMoved", to.x + ((other.x - to.x) * i) / 8, to.y + ((other.y - to.y) * i) / 8, { button: "left", buttons: 1 });
    assert.equal(await app.run(`document.querySelector(${J(RAIL(s.project))}).classList.contains('dpo')`), false, "another project is never marked for a project");
    await mouse(app, "mouseReleased", other.x, other.y, { button: "left", buttons: 0, clickCount: 1 });
    await sleep(400);
    assert.equal(await app.run(GHOST), false, "let go");
    assert.equal(await app.run(`location.hash`), hash0, "nothing opened");
    assert.equal(await app.run(`window.__clicks`), clicks0, "its click went nowhere");
    await app.run(`(() => { for (const e of document.querySelectorAll('[data-was-draggable]')) { e.setAttribute('draggable', e.dataset.wasDraggable); delete e.dataset.wasDraggable; } return true; })()`);

    step("a project on the pointer onto Home: a thread there starts with it, as on the desktop (marked only)");
    const home = await center(app, `.rail button.hmi[aria-label="Home"]`);
    const toHome = await pointerDrag(app, rail, to, { release: false });
    if (toHome.ghost !== true) assert.fail(`the project drags (onto Home): ${J(await why(app, rail))}`);
    for (let i = 1; i <= 8; i++) await mouse(app, "mouseMoved", to.x + ((home.x - to.x) * i) / 8, to.y + ((home.y - to.y) * i) / 8, { button: "left", buttons: 1 });
    assert.equal(await app.run(`document.querySelector('.rail button.hmi[aria-label="Home"]').classList.contains('dpo')`), true, "Home takes a project");
    await key(app, "Escape", "Escape", 27);
    await mouse(app, "mouseReleased", home.x, home.y, { button: "left", buttons: 0, clickCount: 1 });
  } finally {
    stepApp = null;
    await app.close();
  }
});

test("a finger held on a row, then moved, drags it; a quick move scrolls or swipes as before", async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const s = await setUp(app);
    const to = await app.run(`__msgPoint()`);
    for (const src of s.sources) {
      step(`a held finger drags the ${src.kind}`);
      await clear(app);
      const from = await center(app, src.sel);
      const during = await fingerDrag(app, from, to);
      assert.deepEqual(during, { ghost: true, ring: true }, `a chip follows the finger, the box ringed: ${src.kind}`);
      await app.until(`(${VALUE} ?? '').includes(${J(TOKEN(src.kind, src.id))})`, 3_000).catch(async () => {
        throw new Error(`no ${src.kind} chip from a finger: ${J(await app.run(VALUE))} (the browser's drags: ${await app.run("window.__dragstarts")})`);
      });
      assert.equal(await app.run(GHOST), false, "gone with the lift");
    }
    step("a quick move, no hold: no drag");
    await clear(app);
    const from = await center(app, s.sources[0].sel);
    const quick = await fingerDrag(app, from, { x: from.x + 120, y: from.y }, { holdMs: 0, steps: 4 });
    assert.equal(quick.ghost, false, "no chip for a quick move");
    assert.equal(await app.run(VALUE), "");
  } finally {
    await app.close();
  }
});

/**
 * The thread's queue strip opened, as the member opens it (as in drafts.test.mjs).
 */
const QUEUE_OPEN = `(() => { const h = document.querySelector('.th .qs .qh'); if (!h) return false; if (h.getAttribute('aria-expanded') !== 'true') h.click(); return h.getAttribute('aria-expanded') === 'true'; })()`;
const queued = (words) => `(${QUEUE_OPEN} && [...document.querySelectorAll('.th .qs .qt')].some((m) => m.textContent.includes(${J(words)})))`;

test("while a queued message is edited, a reference dragged in is turned away", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const s = await setUp(app);
    // While its blocking ask waits, a message goes to the queue and stays there (drafts.test.mjs).
    const held = () => {
      const t = rows(app.hub, "thread").find((x) => x.id === s.A);
      return !!t && !t.turn && !!t.last_turn && rows(app.hub, "ask").some((a) => a.thread === s.A && a.blocking && a.state === "open");
    };
    for (const end = Date.now() + 30_000; !held(); await sleep(150)) assert.ok(Date.now() < end, "its first turn ended, its blocking ask waiting");
    await app.until(`!document.querySelector('.th .live:not(.le)') && !document.querySelector('.th .le [aria-label="Stop this turn"]')`, 30_000);
    await app.run(`(() => { const t = ${MSG}; t.focus(); t.value = 'Queued words to edit'; t.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`);
    await app.run(`document.querySelector('.comp').requestSubmit(); true`);
    await app.until(queued("Queued words to edit"), 15_000);
    await app.until(`${QUEUE_OPEN} && !!document.querySelector('.th .qs button[aria-label="Edit in the composer"]')`);
    await app.run(`document.querySelector('.th .qs button[aria-label="Edit in the composer"]').click()`);
    await app.until(`${VALUE} === "Queued words to edit"`);
    const comp = await app.run(`__compPoint()`);
    for (const src of s.sources) {
      for (const at of [await app.run(`__msgPoint()`), comp]) {
        step(`the ${src.kind} dropped while editing`);
        const r = await app.run(`__dnd(${J(src.sel)}, ${at.x}, ${at.y}, { degraded: true })`);
        assert.ok(!r.error, J(r));
        assert.equal(r.ringed, false, `never ringed while editing: ${J(r)}`);
        await sleep(100);
        assert.equal(await app.run(VALUE), "Queued words to edit", `the edit carries words only: ${J(r)}`);
      }
    }
    step("and on the pointer");
    const during = await pointerDrag(app, await center(app, s.sources[0].sel), await app.run(`__msgPoint()`));
    assert.equal(during.ring, false, "never ringed while editing");
    await sleep(100);
    assert.equal(await app.run(VALUE), "Queued words to edit");
  } finally {
    await app.close();
  }
});

const SHOTS = process.env.DRAG_SHOTS;
test("shots: the composer with the three chips, and a drag over it (Dark, Light; desktop, iPad)", { skip: !SHOTS && "DRAG_SHOTS not set" }, async (t) => {
  mkdirSync(SHOTS, { recursive: true });
  for (const [width, height, finger] of [
    [1440, 900, false],
    [834, 1194, true],
  ]) {
    const app = await openApp({ width, height, hover: !finger, signal: t.signal });
    try {
      if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      for (const mode of ["ink", "paper"]) {
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col')`, 30_000);
        const s = await setUp(app);
        const name = (what) => join(SHOTS, `${width}x${height}-${mode === "ink" ? "dark" : "light"}-${what}.png`);
        await clear(app);
        const to = await app.run(`__msgPoint()`);
        // The three dropped in, each its own way: the thread as a drag, the outcome as WebKit hands one over, the
        // project on the pointer.
        await app.run(`__dnd(${J(s.sources[0].sel)}, ${to.x}, ${to.y})`);
        await app.run(`__dnd(${J(s.sources[1].sel)}, ${to.x}, ${to.y}, { degraded: true })`);
        await pointerDrag(app, await center(app, s.sources[2].sel), to);
        await app.until(s.sources.map((x) => `(${VALUE} ?? '').includes(${J(TOKEN(x.kind, x.id))})`).join(" && "), 5_000);
        await app.run(`(document.activeElement?.blur?.(), true)`);
        await sleep(250);
        await app.shot(name("01-chips"));
        // A thread on the pointer over the composer: the chip under it, the box ringed.
        await pointerDrag(app, await center(app, s.sources[0].sel), to, { release: false });
        await sleep(120);
        await app.shot(name("02-drag-over"));
        await key(app, "Escape", "Escape", 27);
        await mouse(app, "mouseReleased", to.x, to.y, { button: "left", buttons: 0, clickCount: 1 });
        console.log(`shot: ${name("01-chips")} ${name("02-drag-over")}`);
      }
    } finally {
      await app.close();
    }
  }
});
