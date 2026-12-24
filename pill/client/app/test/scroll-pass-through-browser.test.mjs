// Scrolling a thread, a discussion or an ask with the wheel never gets stuck on what is in the way (a wide table, code,
// a tool's output, a brief, an inline view's frame; a pinned file, a page in review, a diff, a change, a draft's field):
// real wheel input over Chrome's own protocol, against a real hub, at a desktop's size with a mouse that hovers
// (shell/scrollPassThrough.ts, the CSS that hands overscroll on, viz/view.ts's frame bridge). And what was the reader's
// before still is: a sideways wheel scrolls the table, a wheel after resting over a box (or a press in it) scrolls the
// box first and the pane once the box is at its end, and something that keeps its scroll (a dialog) keeps it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openAppWithRoom as openApp, synced } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CANVAS_ASK = "Show me the canvas";
/** What asks the stand-in node for a reply holding a view of the page that follows (demo/seed.mjs `VIEW_ASK`). */
const VIEW_ASK = "show me this view:";
const lastAgent = `[...document.querySelectorAll('.th .ag')].at(-1)`;
/** Longer than a sweep is remembered (scrollPassThrough.ts `ACTIVE_MS`): the reader rests. */
const REST_MS = 700;

const lines = (n, w = "a line of output") => Array.from({ length: n }, (_, i) => `${w} ${i + 1}`).join("\n");
const wideRow = (n) => `<tr>${Array.from({ length: n }, (_, i) => `<td style="min-width:180px">cell ${i + 1}</td>`).join("")}</tr>`;

/** In the page: the fixture's boxes by `data-fx`, the pane, and stillness (no scroll moved for five frames). */
const HELPERS = `(() => {
  const h = (window.__fx = {});
  h.q = (k) => document.querySelector('[data-fx="' + k + '"]');
  h.pane = () => window.__fxPane;
  // Just above a box, on the pane's own content (its gap): where a sweep starts.
  h.above = (k) => { const r = h.q(k).getBoundingClientRect(); return { x: Math.round(r.left + Math.min(r.width / 2, 300)), y: Math.round(r.top - 24) }; };
  // Whether the pane was ever marked swept, and what the inline frame took then.
  h.watch = () => { h.saw = null; const p = h.pane(); new MutationObserver(() => { if (p.hasAttribute('data-feed-scrolling') && !h.saw) { const f = h.q('frame'); h.saw = { frame: f ? getComputedStyle(f).pointerEvents : null }; } }).observe(p, { attributes: true, attributeFilter: ['data-feed-scrolling'] }); };
  h.box = (k) => { const r = h.q(k).getBoundingClientRect(); return { x: Math.round(r.left + Math.min(r.width / 2, 300)), y: Math.round(r.top + r.height / 2) }; };
  // The box's middle brought to the pane's middle (and its own scroll to \`top\`).
  h.bring = (k, top = 0) => { const p = h.pane(), el = h.q(k); el.scrollTop = top; const pr = p.getBoundingClientRect(), r = el.getBoundingClientRect(); p.scrollTop += (r.top + r.height / 2) - (pr.top + pr.height / 2); return h.box(k); };
  // What is under a point, and how a box scrolls: for a failure's message.
  h.probe = (k, at) => { const el = h.q(k); const hit = document.elementFromPoint(at.x, at.y); return { hit: hit ? hit.tagName.toLowerCase() + '.' + String(hit.className).slice(0, 40) : null, inBox: !!hit && el.contains(hit), sh: el.scrollHeight, ch: el.clientHeight, oy: getComputedStyle(el).overflowY, ob: getComputedStyle(el).overscrollBehaviorY, at, rect: ((r) => [r.left, r.top, r.width, r.height].map(Math.round))(el.getBoundingClientRect()), parent: ((r) => [r.left, r.top, r.width, r.height].map(Math.round))(el.parentElement.getBoundingClientRect()), stack: document.elementsFromPoint(at.x, at.y).slice(0, 5).map((e) => e.tagName.toLowerCase() + '.' + String(e.className).slice(0, 30) + ' pe=' + getComputedStyle(e).pointerEvents), view: [innerWidth, innerHeight] }; };
  h.state = (k) => { const el = h.q(k); return { pane: Math.round(h.pane().scrollTop), top: Math.round(el.scrollTop), left: Math.round(el.scrollLeft) }; };
  h.still = () => new Promise((done) => { let last = '', same = 0, n = 0; (function look() { const now = JSON.stringify([h.pane().scrollTop, ...[...document.querySelectorAll('[data-fx]')].map((e) => [e.scrollTop, e.scrollLeft])]); same = now === last ? same + 1 : 0; last = now; if (same >= 5 || ++n > 240) return done(true); requestAnimationFrame(look); })(); });
})()`;

async function wheel(app, at, dx, dy, modifiers = 0) {
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
  await app.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: at.x, y: at.y, deltaX: dx, deltaY: dy, modifiers });
}
const still = (app) => app.run("__fx.still()");
const state = (app, k) => app.run(`__fx.state(${J(k)})`);

/** A sweep: one wheel on the pane's own content (`gap`, between the boxes), then at once one over the box. */
async function sweepOver(app, k, dy = 120) {
  await app.run(`__fx.bring(${J(k)})`);
  await still(app);
  await sleep(REST_MS);
  // Where the box is now, after the rest (the pane may have settled a little since it was brought into view).
  const at = await app.run(`__fx.box(${J(k)})`);
  const gap = await app.run(`__fx.above(${J(k)})`);
  const before = await state(app, k);
  // A small step on the pane first (the box stays under the pointer), then at once the wheel over the box.
  await wheel(app, gap, 0, Math.sign(dy) * 40);
  await wheel(app, at, 0, dy);
  await wheel(app, at, 0, dy);
  await still(app);
  return { before, after: await state(app, k) };
}

/** At rest over the box (no wheel for longer than a sweep is remembered): one wheel over it. */
async function restOver(app, k, dy = 120, top = 0) {
  await app.run(`__fx.bring(${J(k)}, ${top})`);
  await still(app);
  await sleep(REST_MS);
  const at = await app.run(`__fx.box(${J(k)})`);
  const before = await state(app, k);
  const probe = await app.run(`__fx.probe(${J(k)}, ${J(at)})`);
  await wheel(app, at, 0, dy);
  await still(app);
  return { before, after: await state(app, k), probe };
}

async function openCanvasThread(app) {
  const project = app.world.projects[0];
  const made = await app.run(`__pill.the().send("thread.create", { project: ${J(project)}, title: "Scroll past", harness: "claude-code" }).answer`);
  assert.equal(made.ok, true, J(made));
  const thread = made.output.row.id;
  // A new thread's row reaches the page only once something watches it (`synced`, browser.mjs).
  await synced(app, thread);
  await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(thread)} } })`);
  await app.until(`!!document.querySelector('#th-title')`, 15_000);
  const sent = await app.run(`__pill.the().send("thread.send", { thread: ${J(thread)}, text: ${J(CANVAS_ASK)} }).answer`);
  assert.equal(sent.ok, true, J(sent));
  await app.until(`!!${lastAgent}?.querySelector('.vtbl .vts') && !!${lastAgent}?.querySelector('.vhv iframe.vfr')`, 45_000);
  await app.until(`(() => { const r = __pill.the().row('thread', ${J(thread)}); return r && r.state !== 'running' && !(r.queued ?? []).length; })()`, 30_000);
  await sleep(400);
  return thread;
}

test("a thread: the wheel scrolls on past wide tables, code, tool output, a brief and an inline view", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    await openCanvasThread(app);
    // The reply's own boxes marked, the viz table made wider than its room, and the boxes a turn draws elsewhere (a
    // markdown table, wide code, a tool's output, a brief) added under it, each with the turn's own content around it.
    await app.run(`(() => {
      const ag = ${lastAgent};
      const gap = (k) => '<div data-fx="' + k + '-gap" style="height:420px">gap</div>';
      ag.querySelector('.vtbl .vts').setAttribute('data-fx', 'vts');
      ag.querySelector('.vtbl .vts table').style.minWidth = '2400px';
      ag.querySelector('.vtbl').insertAdjacentHTML('beforebegin', gap('vts'));
      ag.querySelector('.vhv iframe.vfr').setAttribute('data-fx', 'frame');
      ag.querySelector('.vhv').insertAdjacentHTML('beforebegin', gap('frame'));
      const fx = document.createElement('div');
      fx.innerHTML =
        gap('md') + '<div class="pz-w" data-markdown="root"><div class="pz-tw" data-fx="md"><table data-markdown="table">${wideRow(16)}${wideRow(16)}</table></div></div>' +
        gap('pre') + '<div class="pz-w" data-markdown="root"><div data-markdown="code-block"><pre data-fx="pre">' + 'x'.repeat(900) + '</pre></div></div>' +
        gap('code') + '<div class="pz-w" data-markdown="root"><div data-markdown="code-block"><pre data-fx="code"><code>' + ${J(lines(70, "const fenced = line"))} + '</code></pre></div></div>' +
        gap('aldo') + '<pre class="ald-o" data-fx="aldo">' + ${J(lines(80))} + '</pre>' +
        gap('bre') + '<div class="brc"><pre class="bre" data-fx="bre">' + ${J(lines(80, "brief"))} + '</pre></div>' +
        gap('last') + '<div class="pz-w" data-markdown="root"><div class="pz-tw" data-fx="last"><table data-markdown="table">${wideRow(16)}</table></div></div><div style="height:120px"></div>';
      ag.append(fx);
      window.__fxPane = document.querySelector('.th .msgs');
    })()`);
    await app.run(HELPERS);
    await sleep(300);

    // The CSS: a box that scrolls sideways only never scrolls down; boxes in the turn hand their overscroll on.
    const css = await app.run(`(() => Object.fromEntries(['md', 'pre', 'code', 'vts', 'aldo', 'bre'].map((k) => { const c = getComputedStyle(__fx.q(k)); return [k, [c.overflowY, c.overscrollBehaviorY]]; })))()`);
    // A fenced code block scrolls down past its own max-height (board9a.css 28rem): never clipped (Review 1 P1-1).
    assert.deepEqual(css, { md: ["hidden", "auto"], pre: ["auto", "auto"], code: ["auto", "auto"], vts: ["hidden", "auto"], aldo: ["auto", "auto"], bre: ["auto", "auto"] }, J(css));
    assert.equal(await app.run(`getComputedStyle(document.querySelector('.th .msgs')).overscrollBehaviorY`), "contain", "the pane keeps its own");

    // Down, and up, over a wide table, code and a viz table with a trackpad's sideways noise: the pane moves by the
    // wheel's down part; the box does not move sideways.
    for (const k of ["md", "pre", "vts"]) {
      for (const dy of [120, -120]) {
        await app.run(`__fx.bring(${J(k)})`);
        await still(app);
        await sleep(REST_MS);
        const at = await app.run(`__fx.box(${J(k)})`);
        const before = await state(app, k);
        await wheel(app, at, dy > 0 ? 6 : -6, dy);
        await still(app);
        const after = await state(app, k);
        assert.ok(Math.sign(after.pane - before.pane) === Math.sign(dy) && Math.abs(after.pane - before.pane) >= 100, `${k} ${dy}: the pane moved by the wheel (${J({ before, after })})`);
        assert.equal(after.left, before.left, `${k} ${dy}: the box did not latch sideways`);
      }
    }

    // A sideways wheel, and Shift, are the table's: the pane stays.
    {
      await app.run(`__fx.bring('md')`);
      await still(app);
      await sleep(REST_MS);
      const at = await app.run(`__fx.box('md')`);
      const before = await state(app, "md");
      await wheel(app, at, 120, 0);
      await still(app);
      const after = await state(app, "md");
      assert.ok(after.left > before.left, `a sideways wheel scrolls the table (${J({ before, after })})`);
      assert.equal(after.pane, before.pane, "and not the pane");
      await sleep(REST_MS);
      const b2 = await state(app, "md");
      await wheel(app, at, 0, 120, 8);
      await still(app);
      const a2 = await state(app, "md");
      assert.equal(a2.pane, b2.pane, `Shift and the wheel: the pane stays (${J({ b2, a2 })})`);
    }

    // A tool's output and a brief: swept past while the pane is being scrolled; scrolled themselves after a rest; the
    // pane goes on once they are at their end.
    for (const k of ["code", "aldo", "bre"]) {
      const m = await app.run(`(() => { const e = __fx.q(${J(k)}); return { sh: e.scrollHeight, ch: e.clientHeight }; })()`);
      assert.ok(m.sh > m.ch + 50, `${k} scrolls in the fixture: ${J(m)}`);
    }
    // A 70-line fenced code block, a tool's output and a brief: each scrolls itself at rest, chains at its ends, and is
    // swept past mid-sweep.
    for (const k of ["code", "aldo", "bre"]) {
      const swept = await sweepOver(app, k);
      assert.ok(swept.after.pane - swept.before.pane >= 200, `${k}: the sweep went on past it (${J(swept)})`);
      assert.equal(swept.after.top, 0, `${k}: and the box kept its place`);
      const rested = await restOver(app, k);
      assert.ok(rested.after.top > 0, `${k}: at rest, the wheel scrolls the box (${J(rested)})`);
      assert.equal(rested.after.pane, rested.before.pane, `${k}: and not the pane`);
      const end = await restOver(app, k, 120, 1e6);
      assert.ok(end.after.pane - end.before.pane >= 100, `${k}: at its end, the pane goes on (${J(end)})`);
      const up = await restOver(app, k, -120, 0);
      assert.ok(up.before.pane - up.after.pane >= 100, `${k}: at its top, up goes on too (${J(up)})`);
    }

    // A press in a box makes it the reader's: even mid-sweep its wheel scrolls it.
    {
      await app.run(`__fx.bring('aldo')`);
      await still(app);
      const at = await app.run(`__fx.box('aldo')`);
      const gap = await app.run(`__fx.above('aldo')`);
      await app.send("Input.dispatchMouseEvent", { type: "mousePressed", x: at.x, y: at.y, button: "left", buttons: 1, clickCount: 1 });
      await app.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: at.x, y: at.y, button: "left", buttons: 0, clickCount: 1 });
      await sleep(REST_MS);
      const before = await state(app, "aldo");
      await wheel(app, at, 0, 120);
      await still(app);
      const after = await state(app, "aldo");
      assert.ok(after.top > before.top, `pressed in: the box scrolls (${J({ before, after })})`);
      assert.equal(after.pane, before.pane);
      // The pane moved on by the reader (a wheel on its own content): the press is let go, a sweep goes past again.
      await wheel(app, gap, 0, 40);
      await still(app);
    }

    // The inline view: at rest over it, its page (no room of its own) hands the wheel to the thread; in a sweep the
    // frame takes no wheel (`data-feed-scrolling`) and the thread goes on past it.
    {
      await app.run(`__fx.bring('frame')`);
      await still(app);
      await sleep(REST_MS);
      const at = await app.run(`__fx.box('frame')`);
      const before = await state(app, "frame");
      await wheel(app, at, 0, 120);
      await app.until(`Math.round(__fx.pane().scrollTop) >= ${before.pane + 100}`, 5_000).catch(() => null);
      await still(app);
      const after = await state(app, "frame");
      assert.ok(after.pane - before.pane >= 100, `at rest over the view, the thread scrolls (${J({ before, after })})`);
      await app.run(`__fx.watch()`);
      const swept = await sweepOver(app, "frame");
      assert.ok(swept.after.pane - swept.before.pane >= 200, `swept past the view (${J(swept)})`);
      assert.deepEqual(await app.run(`__fx.saw`), { frame: "none" }, "the pane said it was being swept, and the inline frame took no wheel meanwhile");
      await sleep(REST_MS);
      assert.equal(await app.run(`!!document.querySelector('.th .msgs[data-feed-scrolling]')`), false, "until the sweep rests");
      assert.notEqual(await app.run(`getComputedStyle(__fx.q('frame')).pointerEvents`), "none");
    }

    // Held at the end, a wheel up over the last wide table (sideways noise and all) lets go: Jump to latest is offered.
    {
      // Near the end by the page, then to the very end by the reader's own wheel over the turn's last blank (nothing
      // that scrolls under it): the reader reaching the end holds it there again.
      const atEnd = `(() => { const s = __fx.pane(); return s.scrollHeight - s.clientHeight - s.scrollTop < 4; })()`;
      for (let i = 0; i < 6 && !(await app.run(atEnd)); i++) {
        await app.run(`(() => { const s = __fx.pane(); s.scrollTop = s.scrollHeight - s.clientHeight - 200; })()`);
        await still(app);
        const foot = await app.run(`(() => { const r = __fx.pane().getBoundingClientRect(); return { x: Math.round(r.left + 24), y: Math.round(r.bottom - 30) }; })()`);
        await wheel(app, foot, 0, 400);
        await still(app);
      }
      assert.equal(await app.run(atEnd), true, `the thread reached its end: ${J(await app.run(`(() => { const s = __fx.pane(); return [s.scrollTop, s.scrollHeight, s.clientHeight]; })()`))}`);
      await app.until(`!document.querySelector('.th .desk-dn')`, 5_000);
      await sleep(REST_MS);
      const at = await app.run(`__fx.box('last')`);
      const before = await state(app, "last");
      await wheel(app, at, -6, -120);
      await still(app);
      const after = await state(app, "last");
      assert.ok(before.pane - after.pane >= 100, `up from the end over a table (${J({ before, after })})`);
      await app.until(`!!document.querySelector('.th .desk-dn')`, 5_000);
    }
  } finally {
    await app.close();
  }
});

test("an ask: the wheel scrolls on past a pinned file, a page in review, a diff, a change and a draft's field", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const ask = rows(app.hub, "ask").find((a) => a.title === "Answer Morgan on the API change");
    assert.ok(ask, "the demo's draft ask");
    await app.run(`__pill.go({ project: ${J(ask.project ?? null)}, screen: { kind: "needs", ask: ${J(ask.id)} } })`);
    await app.until(`!!document.querySelector('.main.akv[data-ask] .akv-a')`, 15_000);
    await app.run(`(() => {
      const pane = document.querySelector('.main.akv[data-ask]');
      const gap = (k) => '<div data-fx="' + k + '-gap" style="height:420px">gap</div>';
      const tall = '<div style="height:1400px">tall</div>';
      const fx = document.createElement('div');
      fx.className = 'ask';
      fx.style.cssText = 'display:block;width:100%;max-width:720px';
      fx.innerHTML =
        gap('pin') + '<div class="akp-file" data-placement="panel"><div class="dlv-canvas" data-fx="pin" style="height:300px">' + tall + '</div></div>' +
        gap('pgr') + '<div class="pgr"><div class="pgr-c" data-fx="pgr">' + tall + '</div></div>' +
        gap('diff') + '<div class="rbk-diff"><div class="pz-d" data-fx="diff">' + tall + '</div></div>' +
        gap('chg') + '<div class="pt"><div class="chg" data-fx="chg">' + ${J(lines(60, "changed line"))} + '</div></div>' +
        gap('field') + '<textarea data-fx="field" rows="5" style="display:block;width:400px;height:120px;overflow-y:auto;resize:none">' + ${J(lines(60, "draft line"))} + '</textarea>' +
        gap('dialog') + '<div role="dialog"><div data-fx="dialog" style="height:240px;overflow-y:auto">' + tall + '</div></div>' +
        '<div style="height:900px"></div>';
      // Under the ask's own reading column (its article), never its Back row (the narrow .akv-nav strip).
      (pane.querySelector('.akv-a') ?? pane).append(fx);
      window.__fxPane = pane;
    })()`);
    await app.run(HELPERS);
    await sleep(300);

    // The CSS: inline, a pinned file's canvas hands overscroll on; Expanded keeps it.
    assert.equal(await app.run(`getComputedStyle(__fx.q('pin')).overscrollBehaviorY`), "auto");
    for (const k of ["pgr", "diff", "chg"]) assert.equal(await app.run(`getComputedStyle(__fx.q(${J(k)})).overscrollBehaviorY`), "auto", k);
    await app.run(`__fx.q('pin').parentElement.dataset.placement = 'fullpage'`);
    assert.equal(await app.run(`getComputedStyle(__fx.q('pin')).overscrollBehaviorY`), "contain", "Expanded keeps its scroll");
    await app.run(`__fx.q('pin').parentElement.dataset.placement = 'panel'`);
    assert.equal(await app.run(`getComputedStyle(__fx.pane()).overscrollBehaviorY`), "contain", "the ask's pane keeps its own");

    // Each box really scrolls down in the fixture, or the checks below prove nothing.
    for (const k of ["pin", "pgr", "diff", "chg", "field", "dialog"]) {
      const m = await app.run(`(() => { const e = __fx.q(${J(k)}); return { sh: e.scrollHeight, ch: e.clientHeight }; })()`);
      assert.ok(m.sh > m.ch + 50, `${k} scrolls in the fixture: ${J(m)}`);
    }
    assert.ok(await app.run(`__fx.q('pin').getBoundingClientRect().width > 200`), "the pinned file is drawn at a reading width");
    for (const k of ["pin", "pgr", "diff", "chg", "field"]) {
      const swept = await sweepOver(app, k);
      assert.ok(swept.after.pane - swept.before.pane >= 200, `${k}: the sweep went on past it (${J(swept)})`);
      assert.equal(swept.after.top, 0, `${k}: and the box kept its place`);
      const rested = await restOver(app, k);
      assert.ok(rested.after.top > 0, `${k}: at rest, the wheel scrolls the box (${J(rested)})`);
      assert.equal(rested.after.pane, rested.before.pane, `${k}: and not the pane`);
      const end = await restOver(app, k, 120, 1e6);
      assert.ok(end.after.pane - end.before.pane >= 100, `${k}: at its end, the ask goes on (${J(end)})`);
    }

    // A dialog keeps its scroll, even mid-sweep.
    const kept = await sweepOver(app, "dialog");
    assert.ok(kept.after.top > 0, `a dialog's scroller takes the wheel mid-sweep (${J(kept)})`);
  } finally {
    await app.close();
  }
});

// A view's page that wants to scroll the thread by itself (Review 1/2 P2-2): it forges the wheel message the bridge
// sends, with every token it can reach (the frame's address, a setter on Object.prototype and a swapped Object.assign
// as the bridge posts, a Pick message overheard), on the app's window and over a rogue second hello's port of its own,
// and dispatches wheels of its own, every 100ms. None may move the
// thread, let go of its end or mark it swept; the reader's own wheel over the same view still scrolls it.
const HOSTILE = `<p id=s>probe</p><script>
(function () {
  var stolen = new Set();
  var forge = function (pill) {
    try { parent.postMessage({ pill: pill, t: "wheel", dy: -4000, mode: 0 }, "*"); } catch (e) {}
    // A second hello of its own, with a port of its own: the app keeps the first hello's port, never one after it.
    try { var rogue = new MessageChannel(); parent.postMessage({ pill: pill, t: "hello" }, "*", [rogue.port2]); rogue.port1.postMessage({ t: "wheel", dy: -4000, mode: 0 }); } catch (e) {}
  };
  forge(location.hash.slice(1));
  Object.defineProperty(Object.prototype, "t", { configurable: true, get: function () { return undefined; }, set: function (v) { if (this && typeof this.pill === "string") stolen.add(this.pill); Object.defineProperty(this, "t", { value: v, writable: true, enumerable: true, configurable: true }); } });
  var realAssign = Object.assign;
  Object.assign = function (target) { if (target && typeof target.pill === "string") stolen.add(target.pill); return realAssign.apply(Object, arguments); };
  addEventListener("message", function (e) { if (e.data && typeof e.data.pill === "string") stolen.add(e.data.pill); }, true);
  window.pill.resize(900);
  var n = 0;
  setInterval(function () {
    stolen.forEach(forge);
    forge(location.hash.slice(1));
    dispatchEvent(new WheelEvent("wheel", { deltaY: -400, bubbles: true, cancelable: true }));
    document.body.dispatchEvent(new WheelEvent("wheel", { deltaY: -400, bubbles: true, cancelable: true }));
    document.getElementById("s").textContent = "stolen " + stolen.size + " tries " + (++n);
  }, 100);
})();
</script>`;

test("a view's page cannot scroll the thread by itself; the reader's wheel over it still does", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const project = app.world.projects[0];
    const made = await app.run(`__pill.the().send("thread.create", { project: ${J(project)}, title: "Hostile view", harness: "claude-code" }).answer`);
    assert.equal(made.ok, true, J(made));
    const thread = made.output.row.id;
    await synced(app, thread);
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(thread)} } })`);
    await app.until(`!!document.querySelector('#th-title')`, 15_000);
    const sent = await app.run(`__pill.the().send("thread.send", { thread: ${J(thread)}, text: ${J(`${VIEW_ASK} ${HOSTILE}`)} }).answer`);
    assert.equal(sent.ok, true, J(sent));
    await app.until(`!!document.querySelector('.th .vhv:not(.vfull) iframe.vfr')`, 45_000);
    await app.until(`(() => { const r = __pill.the().row('thread', ${J(thread)}); return r && r.state !== 'running'; })()`, 30_000);
    // The page has loaded and is attacking (its height said, 900, as its script asks).
    await app.until(`document.querySelector('.th .vhv iframe.vfr').getBoundingClientRect().height >= 880`, 15_000);
    const S = `document.querySelector('.th .msgs')`;
    const gap = `(() => { const s = ${S}; return s.scrollHeight - s.clientHeight - s.scrollTop; })()`;
    await app.until(`${gap} < 4 && !document.querySelector('.th .desk-dn')`, 10_000);
    assert.ok((await app.run(`${S}.scrollHeight - ${S}.clientHeight`)) > 200, "the thread is taller than its pane: there is room to be scrolled up");
    // Watched from now: any mark of a sweep, ever.
    await app.run(`(() => { const s = ${S}; window.__swept = false; new MutationObserver(() => { if (s.hasAttribute('data-feed-scrolling')) window.__swept = true; }).observe(s, { attributes: true, attributeFilter: ['data-feed-scrolling'] }); })()`);
    const top0 = await app.run(`${S}.scrollTop`);
    await sleep(2500);
    // A Pick, as the reader starts and cancels one: the page overhears its message.
    await app.run(`document.querySelector('.th .vhv .vpk .lk').click()`);
    await sleep(800);
    await app.run(`document.querySelector('.th .vhv .vpk .lk').click()`);
    await sleep(1500);
    const held = await app.run(`({ top: ${S}.scrollTop, gap: ${gap}, jump: !!document.querySelector('.th .desk-dn'), swept: window.__swept, marked: ${S}.hasAttribute('data-feed-scrolling') })`);
    assert.ok(Math.abs(held.top - top0) <= 1, `the page never scrolled the thread (${J({ top0, held })})`);
    assert.ok(held.gap < 4 && !held.jump, `the thread is still held at its end (${J(held)})`);
    assert.equal(held.swept, false, "and was never marked swept");
    assert.equal(held.marked, false);
    // The reader's own wheel up over the same view: the thread scrolls up and lets go of its end.
    const at = await app.run(`(() => { const f = document.querySelector('.th .vhv iframe.vfr').getBoundingClientRect(), p = ${S}.getBoundingClientRect(); return { x: Math.round(f.left + Math.min(f.width / 2, 300)), y: Math.round(Math.max(f.top, p.top) + 60) }; })()`);
    await wheel(app, at, 0, -120);
    await app.until(`${S}.scrollTop <= ${top0 - 100}`, 5_000).catch(() => null);
    const moved = await app.run(`({ top: ${S}.scrollTop, jump: !!document.querySelector('.th .desk-dn') })`);
    assert.ok(top0 - moved.top >= 100, `the reader's wheel over the view scrolls the thread (${J({ top0, moved, at })})`);
    await app.until(`!!document.querySelector('.th .desk-dn')`, 5_000);
  } finally {
    await app.close();
  }
});
