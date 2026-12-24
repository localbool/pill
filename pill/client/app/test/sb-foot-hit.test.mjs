// The foot's Health under a mouse, beside the column's edge. A mouse's strip is 12px centred on the column's edge, so it
// lies over the column's last 6px. Under Unified UX the foot keeps the sidebar's end inset (`--side-end`,
// sidebar-ux.css: 8px less the tablet's gap), so Health ends 8px inside the column at 1440, clear of the strip with room
// between, and on the column's edge at 834 (the tablet's 20px gap leaves no inset), where the strip lies over its last
// 6px. Health is one icon (a fault turns it red; its words are its title, never a row beside it), 32px, and never runs
// past the column, so it sits above the strip either way: every point of it is Health's, a press on its last pixels
// opens Health and begins no resize, and the strip keeps what lies past the column, a drag there still resizing it.
//
// The demo's Home server is always offline, so the real Health says a fault: it is measured as drawn, and once more as
// the Sidebar draws it when all is well (its copy, same icon, without the fault's class), set in its place.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SPLIT = `document.querySelector('.app.r27 > .sb-split')`;
const HEALTH = `document.querySelector('.app.r27 > .sft .hm')`;
const COL_W = `Math.round(document.querySelector('.app.r27 > .col')?.getBoundingClientRect().width ?? 0)`;
const RECT = (el) => `(() => { const r = (${el}).getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; })()`;

const mouse = (app, type, [x, y], buttons = 0) => app.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" && !buttons ? "none" : "left", buttons, clickCount: type === "mouseMoved" ? 0 : 1 });

/** Keeps what each pointerdown and click reached, by name: Health, the edge, or something else. */
const LOG = `(() => {
  const names = [['.sft .hm', 'health'], ['.sb-split', 'split']];
  const name = (t) => (t instanceof Element ? (names.find(([s]) => t.closest(s))?.[1] ?? t.tagName.toLowerCase() + '.' + t.className) : String(t));
  window.__hit = [];
  if (!window.__hitOn) for (const type of ['pointerdown', 'click']) document.addEventListener(type, (e) => window.__hit.push([type, name(e.target)]), { capture: true });
  window.__hitOn = true;
  return true;
})()`;

/** The column to `to` px by a mouse's drag on its edge (from `at`, a point on the strip; left out, its middle). */
async function narrow(app, to, at = null) {
  const s = await app.run(RECT(SPLIT));
  const from = at ?? [(s.left + s.right) / 2, 300];
  const dx = to - (await app.run(COL_W));
  await mouse(app, "mouseMoved", from);
  await mouse(app, "mousePressed", from, 1);
  for (let i = 1; i <= 10; i++) await mouse(app, "mouseMoved", [from[0] + (dx * i) / 10, from[1]], 1);
  await mouse(app, "mouseReleased", [from[0] + dx, from[1]]);
  await app.until(`${COL_W} === ${to}`);
  await app.until(`document.documentElement.dataset.resizing === undefined`, 5_000);
}

/** A mouse's press and release at a point: what each pointerdown and click reached. */
async function press(app, [x, y]) {
  await app.run(`(window.__hit = [], true)`);
  await mouse(app, "mouseMoved", [x, y]);
  await mouse(app, "mousePressed", [x, y], 1);
  await mouse(app, "mouseReleased", [x, y]);
  await app.until(`window.__hit.some(([t]) => t === 'click')`, 3_000).catch(() => null);
  await sleep(150);
  return app.run(`window.__hit`);
}

/** Every point of Health's middle line, and of its middle column, that reaches something other than Health. */
const LOST = `(() => {
  const h = ${HEALTH}, r = h.getBoundingClientRect(), out = [];
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  for (let x = Math.ceil(r.left); x < r.right; x += 1) { const e = document.elementFromPoint(x, cy); if (!e || !h.contains(e)) out.push([x, Math.round(cy), e ? e.tagName.toLowerCase() + '.' + e.className : null]); }
  for (let y = Math.ceil(r.top); y < r.bottom; y += 1) { const e = document.elementFromPoint(cx, y); if (!e || !h.contains(e)) out.push([Math.round(cx), y, e ? e.tagName.toLowerCase() + '.' + e.className : null]); }
  return out;
})()`;

// 1440 has no gap between the column and the main pane; 834 has the tablet's 20px one. The foot's end inset under a
// mouse is `--side-end`, max(0px, 8px - the gap) (sidebar-ux.css): 8px at 1440, none at 834. The strip reaches 6px
// inside the column's edge.
const STRIP_IN = 6;
// `def`: the column's default there, a fifth of the window, never under 232 (sidebarResize.ts defaultSidebarWidth).
for (const [width, height, inset, def] of [[1440, 900, 8, 288], [834, 1194, 0, 232]]) {
  test(`a mouse at ${width}x${height}: Health, red or well, keeps its last pixels from the column's edge`, async (t) => {
    const app = await openApp({ width, height, signal: t.signal });
    try {
      await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "hover" }, { name: "pointer", value: "fine" }, { name: "any-hover", value: "hover" }, { name: "any-pointer", value: "fine" }] });
      await app.run(`__pill.go({ project: null, screen: { kind: "needs" } })`);
      await app.until(`!!${SPLIT} && !!${HEALTH}`, 20_000);
      assert.equal(await app.run(`matchMedia('(pointer:coarse)').matches`), false);

      // Health saying a fault: one icon, no words beside it.
      await app.until(`!!document.querySelector('.app.r27 > .sft .hm.bad')`, 20_000);
      assert.equal(await app.run(`${HEALTH}.textContent.trim()`), "", "Health says its fault in its title, never in words beside it");
      await app.run(LOG);
      assert.equal(await app.run(COL_W), def, "the column starts at its default");
      const cols = [...new Set([def, 232, 180])];
      for (const [col, well] of [false, true].flatMap((w) => cols.map((c) => [c, w]))) {
        if ((await app.run(COL_W)) !== col) await narrow(app, col);
        // Well: the real trigger's copy without the fault's class, as the Sidebar draws it when all is well.
        if (well && (await app.run(`${HEALTH}.classList.contains('bad')`)))
          await app.run(`(() => {
            const real = ${HEALTH};
            const c = real.cloneNode(true);
            c.className = 'hm';
            c.setAttribute('aria-label', 'Health: all well');
            real.replaceWith(c);
            return true;
          })()`);
        assert.equal(await app.run(`${HEALTH}.textContent.trim()`), "", "Health has no words");
        const g = await app.run(`({ h: ${RECT(HEALTH)}, s: ${RECT(SPLIT)}, col: ${RECT(`document.querySelector('.app.r27 > .col')`)}, z: getComputedStyle(${HEALTH}).zIndex })`);
        const at = `col ${col} ${well ? "well" : "fault"}: ${J(g)}`;
        assert.equal(g.h.width, 32, `Health is 32px: ${at}`);
        assert.equal(g.z, "3", `Health sits above the strip: ${at}`);
        assert.ok(g.h.right <= g.col.right + 0.5, `Health ends inside the column: ${at}`);
        assert.ok(Math.abs(g.col.right - g.h.right - inset) <= 0.5, `Health ends ${inset}px inside the column's edge (the foot's end inset): ${at}`);
        assert.ok(g.s.left < g.col.right && g.s.right > g.col.right, `the strip lies over the column's edge and past it: ${at}`);
        if (inset > STRIP_IN) assert.ok(g.s.left - g.h.right >= 1, `Health ends clear of the strip, never under it: ${at}`);
        else assert.ok(g.s.left < g.h.right, `the strip lies over Health's end, Health above it: ${at}`);

        assert.deepEqual((await app.run(LOST)).slice(0, 20), [], `every point of Health is Health's: ${at}`);

        // A press on Health's last 2px is Health's, the pointerdown and the click; no resize begins.
        const y = (g.h.top + g.h.bottom) / 2;
        const hits = await press(app, [g.h.right - 1.5, y]);
        assert.deepEqual(hits, [["pointerdown", "health"], ["click", "health"]], `a press on Health's last pixels: ${at} ${J(hits)}`);
        assert.equal(await app.run(`document.documentElement.dataset.resizing ?? null`), null, "no resize began");
        // The real Health opened its panel: shut again before the next measure.
        if (!well) {
          await app.run(`(document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true`);
          await app.until(`!document.querySelector('.hp.upop:not([hidden]) .hs')`, 5_000).catch(() => null);
        }

        // The strip keeps what lies past the column, beside Health.
        const past = await app.run(`(() => { const e = document.elementFromPoint(${(g.col.right + g.s.right) / 2}, ${y}); return !!e && ${SPLIT}.contains(e); })()`);
        assert.equal(past, true, `past the column, beside Health, is the strip: ${at}`);
        // And a drag from there, beside Health past the column, still resizes it; then back.
        await narrow(app, col + 12, [(g.col.right + g.s.right) / 2, y]);
        assert.deepEqual((await app.run(LOST)).slice(0, 20), [], `every point of Health is Health's after a resize: ${at}`);
        await narrow(app, col);
      }
    } finally {
      await app.close();
    }
  });
}
