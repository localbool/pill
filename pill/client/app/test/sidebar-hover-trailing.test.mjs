// A column row's trailing zone gives way whole to the row's actions (#40984 -r4). With a mouse, a hovered unsettled
// row shows its `[···][✓]` tray (`···` and Settle; Open in split pane lives in the `···` menu now, never on the row):
// a tray wider than the time's zone, whose faded start once lay over half of a status mark kept beside the time. While
// the actions show (hovered, focused, or the `···` menu open once the pointer has gone into it) no time, wake time or
// mark is drawn under them. With a finger the actions never show, so a row's mark stays drawn even under a hover a tap
// leaves behind; with no hover but a keyboard (a tablet with one and no trackpad) a keyboard's focus on Settle shows
// them, and the zone gives way as it does under a mouse.

import { test } from "node:test";
import assert from "node:assert/strict";
import { demoAtRest, openApp } from "./browser.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mouse = (app, type, [x, y]) => app.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1 });

/** The row marked `data-t` (its li): its actions, and each trailing piece (Draft too), drawn or not and under the actions or not. */
const MEASURE = `(() => {
  const li = document.querySelector('.col li.trw[data-t]');
  if (!li) return null;
  const ra = li.querySelector(':scope>.ra');
  // Drawn: a finger's actions stay in the page for a screen reader, cut to a clipped 1px box (settle-touch.css).
  const box = ra && getComputedStyle(ra).display !== 'none' ? ra.getBoundingClientRect() : null;
  const rb = box && box.width > 2 && box.height > 2 ? box : null;
  const parts = [...li.querySelectorAll(':scope>.tr-at, :scope>.wk, :scope>.row>.mk, :scope>.row>.dft')].map((e) => {
    const b = e.getBoundingClientRect();
    const cs = getComputedStyle(e);
    const shown = cs.visibility !== 'hidden' && cs.display !== 'none' && +cs.opacity > 0 && b.width > 0;
    return { cls: e.className, shown, under: !!rb && shown && b.left < rb.right && b.right > rb.left && b.top < rb.bottom && b.bottom > rb.top };
  });
  // The hover tray: the menu button and Settle on an unsettled row; no Open in split pane on the row (it is in the menu).
  const stl = li.querySelector(':scope>.ra>.stl');
  return { actions: !!rb, settle: !!rb && !!stl && stl.checkVisibility({ visibilityProperty: true, opacityProperty: true }), split: !!li.querySelector(':scope>.ra .sp-row'), parts };
})()`;

/** Marks one row `data-t` (and unmarks the rest): `which` picks it from the column's rows, best first. */
const pick = (which) => `(() => {
  for (const l of document.querySelectorAll('.col li.trw[data-t]')) delete l.dataset.t;
  const cur = location.hash;
  const rows = [...document.querySelectorAll('.col li.trw[data-row-id]')].filter((l) => l.getBoundingClientRect().height > 0);
  const mine = (l) => cur.includes(l.dataset.rowId);
  const has = (l, s) => !!l.querySelector(s);
  const order = ${which === "current" ? `rows.filter(mine)` : `[
    ...rows.filter((l) => !mine(l) && has(l, ':scope>.row>.mk') && has(l, ':scope>.tr-at, :scope>.wk')),
    ...rows.filter((l) => !mine(l) && has(l, ':scope>.row>.mk')),
    ...rows.filter((l) => !mine(l) && has(l, ':scope>.tr-at, :scope>.wk')),
  ]`};
  const l = order[0];
  if (!l) return null;
  l.dataset.t = '1';
  l.scrollIntoView({ block: 'center' });
  return { id: l.dataset.rowId, mark: has(l, ':scope>.row>.mk'), time: has(l, ':scope>.tr-at, :scope>.wk') };
})()`;
/** A row other than the thread on screen's, drawn, with a mark beside its time (the seed's rows arrive as it syncs). */
const MARK_AND_TIME = `[...document.querySelectorAll('.col li.trw[data-row-id]')].some((l) => l.getBoundingClientRect().height > 0 && !location.hash.includes(l.dataset.rowId) && !!l.querySelector(':scope>.row>.mk') && !!l.querySelector(':scope>.tr-at, :scope>.wk'))`;
const centreOf = (sel) => `(() => { const e = document.querySelector(${J(sel)}); if (!e) return null; const b = e.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`;

/** The mouse onto the marked row, where it stands now: a place read any earlier may be another row's by the time it is there. */
const hoverRow = async (app) => mouse(app, "mouseMoved", await app.run(centreOf(".col li.trw[data-t]")));

async function openThread(app) {
  const id = app.world.threads[0];
  await app.run(`(__pill.go({ project: __pill.the().row('thread', ${J(id)})?.project ?? null, screen: { kind: "thread", id: ${J(id)} } }), true)`);
  await app.until(`location.hash.includes(${J(id)}) && !!document.querySelector('.app.r27>.th .thh')`, 30_000);
  await sleep(400);
}

const covered = (m) => m.parts.filter((p) => p.under).map((p) => p.cls);
const marks = (m) => m.parts.filter((p) => p.cls.split(/\s+/).includes("mk"));
const FINGER = [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-pointer", value: "coarse" }];
const key = async (app, key, code, vk) => {
  await app.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk });
};

test("with a mouse, no time, wake time or mark is drawn under a row's actions: hovered (`···` and Settle), or its menu open", { timeout: 240_000 }, async (t) => {
  const app = await openApp({ hover: true, quiet: true, signal: t.signal });
  try {
    assert.equal(await app.run(`matchMedia('(any-hover: hover)').matches`), true, "the page has a mouse");
    await openThread(app);
    // The seed's first turns told: until then rows move under the mouse, and the thread on screen may be in Working.
    await demoAtRest(app);
    await app.until(`!!document.querySelector('.col li.trw>.ra>.stl')`, 10_000).catch(() => {});
    await app.until(MARK_AND_TIME, 20_000).catch(() => {});
    const t = await app.run(pick("other"));
    assert.ok(t && t.mark && t.time, `a row with a mark beside its time, beside the thread on screen: ${J(t)}`);
    // At rest its trailing pieces are drawn, the actions not.
    await mouse(app, "mouseMoved", [1200, 600]);
    await sleep(200);
    const rest = await app.run(MEASURE);
    assert.equal(rest.actions, false, "no actions at rest");
    assert.ok(rest.parts.length && rest.parts.every((p) => p.shown), `drawn at rest: ${J(rest)}`);

    // Hovered: `···` and Settle; nothing of the trailing zone under them, and nothing of it drawn.
    await hoverRow(app);
    await sleep(250);
    const hov = await app.run(MEASURE);
    assert.equal(hov.actions, true, `the actions show on hover: ${J(hov)}`);
    assert.equal(hov.settle, true, `Settle beside \`···\` on an unsettled row's hover: ${J(hov)}`);
    assert.equal(hov.split, false, `no Open in split pane on the row (it is in the \`···\` menu): ${J(hov)}`);
    assert.deepEqual(covered(hov), [], `nothing under the actions on hover: ${J(hov)}`);
    assert.ok(hov.parts.every((p) => !p.shown), `the trailing zone gives way on hover: ${J(hov)}`);

    // The menu open, the pointer gone into it: the row is neither hovered nor focused, its actions still show.
    const more = await app.run(centreOf(".col li.trw[data-t]>.ra .row-more"));
    await mouse(app, "mouseMoved", more);
    await mouse(app, "mousePressed", more);
    await mouse(app, "mouseReleased", more);
    await app.until(`!!document.querySelector('.upop.rmn')`, 5_000);
    const menu = await app.run(centreOf(".upop.rmn"));
    await mouse(app, "mouseMoved", menu);
    await sleep(250);
    assert.equal(await app.run(`document.querySelector('.col li.trw[data-t]').matches(':hover')`), false, "the pointer is in the menu");
    const open = await app.run(MEASURE);
    assert.equal(open.actions, true, `the actions show while the menu is open: ${J(open)}`);
    assert.deepEqual(covered(open), [], `nothing under the actions with the menu open: ${J(open)}`);
    await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await app.run(`(document.activeElement?.blur?.(), true)`);
    await mouse(app, "mouseMoved", [1200, 600]);
    await sleep(250);
    const back = await app.run(MEASURE);
    assert.ok(back.parts.every((p) => p.shown), `drawn again once the menu is closed and the pointer gone: ${J(back)}`);

    // The thread on screen's own row (unsettled): `[···][✓]` too, and its trailing zone gives way to it as well.
    const ownRow = await app.run(pick("current"));
    assert.ok(ownRow, "the thread on screen's own row in the column");
    await hoverRow(app);
    await sleep(250);
    const own = await app.run(MEASURE);
    assert.equal(own.actions, true, `\`···\` shows on the own row's hover: ${J(own)}`);
    assert.equal(own.settle, true, `Settle beside \`···\` on the own (unsettled) row: ${J(own)}`);
    assert.equal(own.split, false, "no split on the thread on screen's own row");
    assert.ok(marks(own).length > 0, `the own row has a mark to give way: ${J(own)}`);
    assert.deepEqual(covered(own), [], `nothing under \`[···][✓]\`: ${J(own)}`);
    assert.ok(own.parts.every((p) => !p.shown), `the own row's trailing zone gives way under \`[···][✓]\`: ${J(own)}`);
  } finally {
    await app.close();
  }
});

test("with a finger, a row's mark stays drawn even under a hover a tap leaves behind", { timeout: 180_000 }, async (t) => {
  const app = await openApp({ quiet: true, signal: t.signal });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: 834, height: 1194, deviceScaleFactor: 0, mobile: false });
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.send("Emulation.setEmulatedMedia", { features: FINGER });
    assert.equal(await app.run(`matchMedia('(any-hover: none)').matches`), true, "the page has a finger");
    await openThread(app);
    await app.until(MARK_AND_TIME, 20_000).catch(() => {});
    const t = await app.run(pick("other"));
    assert.ok(t && t.mark, `a row with a mark: ${J(t)}`);
    // A hover a tap leaves behind, held on the row.
    await app.send("DOM.enable", {});
    await app.send("CSS.enable", {});
    const { root } = await app.send("DOM.getDocument", { depth: 0 });
    const { nodeId } = await app.send("DOM.querySelector", { nodeId: root.nodeId, selector: ".col li.trw[data-t]" });
    await app.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["hover"] });
    await sleep(200);
    const m = await app.run(MEASURE);
    assert.equal(m.actions, false, `no actions under a finger: ${J(m)}`);
    const mk = marks(m);
    assert.ok(mk.length > 0, `the row's mark is measured: ${J(m)}`);
    assert.ok(mk.every((p) => p.shown), `a finger's row keeps its mark: ${J(m)}`);
  } finally {
    await app.close();
  }
});

test("with no hover but a keyboard (an iPad's, landscape), a keyboard's focus on Settle shows the actions with nothing drawn under them", { timeout: 180_000 }, async (t) => {
  const app = await openApp({ quiet: true, signal: t.signal });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: 1194, height: 834, deviceScaleFactor: 0, mobile: false });
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.send("Emulation.setEmulatedMedia", { features: FINGER });
    assert.equal(await app.run(`matchMedia('(any-hover: none) and (pointer: coarse)').matches`), true, "no hover, a coarse pointer");
    await openThread(app);
    await app.until(`!!document.querySelector('.col li.trw>.ra>.stl')`, 10_000);
    await app.until(MARK_AND_TIME, 20_000).catch(() => {});
    const t = await app.run(pick("other"));
    assert.ok(t && t.mark && t.time, `a row with a mark beside its time, beside the thread on screen: ${J(t)}`);
    await sleep(200);
    const rest = await app.run(MEASURE);
    assert.equal(rest.actions, false, `no actions at rest: ${J(rest)}`);
    assert.ok(marks(rest).length > 0 && marks(rest).every((p) => p.shown), `the mark drawn at rest: ${J(rest)}`);

    // A keyboard's focus: Tab once (the page has had a keyboard), then onto the row's Settle.
    await key(app, "Tab", "Tab", 9);
    const fv = await app.run(`(() => { const b = document.querySelector('.col li.trw[data-t]>.ra>.stl'); if (!b) return null; b.focus({ preventScroll: true }); return document.activeElement === b && b.matches(':focus-visible'); })()`);
    assert.equal(fv, true, "Settle has a keyboard's focus (:focus-visible)");
    await sleep(250);
    const kb = await app.run(MEASURE);
    assert.equal(kb.actions, true, `the actions show for a keyboard's focus: ${J(kb)}`);
    assert.equal(kb.settle, true, `Settle beside \`···\`: ${J(kb)}`);
    assert.equal(kb.split, false, `no Open in split pane on the row: ${J(kb)}`);
    assert.deepEqual(covered(kb), [], `nothing under the actions: ${J(kb)}`);
    assert.ok(marks(kb).length > 0 && marks(kb).every((p) => !p.shown), `the mark gives way: ${J(kb)}`);
    assert.ok(kb.parts.every((p) => !p.shown), `the whole trailing zone gives way: ${J(kb)}`);

    // Focus gone: drawn again.
    await app.run(`(document.activeElement?.blur?.(), true)`);
    await sleep(250);
    const back = await app.run(MEASURE);
    assert.equal(back.actions, false, `no actions once focus has gone: ${J(back)}`);
    assert.ok(marks(back).every((p) => p.shown), `the mark drawn again: ${J(back)}`);
  } finally {
    await app.close();
  }
});

test("with a mouse, Draft gives way by opacity alone: out of sight on hover, still in the row's words for a screen reader", { timeout: 240_000 }, async (t) => {
  const app = await openApp({ hover: true, quiet: true, signal: t.signal });
  try {
    assert.equal(await app.run(`matchMedia('(any-hover: hover)').matches`), true, "the page has a mouse");
    await openThread(app);
    // The seed's first turns told: until then rows move under the mouse, and the thread on screen may be in Working.
    await demoAtRest(app);
    await app.until(MARK_AND_TIME, 20_000).catch(() => {});
    assert.ok(await app.run(pick("other")), "a row beside the thread on screen");
    // The seed keeps no draft: the row's Draft, drawn as Sidebar.tsx draws it, after the row's words.
    const drawn = await app.run(`(() => {
      const row = document.querySelector('.col li.trw[data-t]>.row');
      if (!row.querySelector(':scope>.dft')) row.querySelector(':scope>.one').insertAdjacentHTML('afterend', '<span class="dft">Draft</span>');
      const d = row.querySelector(':scope>.dft'), cs = getComputedStyle(d);
      return { opacity: cs.opacity, visibility: cs.visibility };
    })()`);
    assert.deepEqual(drawn, { opacity: "1", visibility: "visible" }, "Draft drawn at rest");
    await hoverRow(app);
    await sleep(250);
    const hov = await app.run(`(() => { const cs = getComputedStyle(document.querySelector('.col li.trw[data-t]>.row>.dft')); return { opacity: cs.opacity, visibility: cs.visibility }; })()`);
    assert.deepEqual(hov, { opacity: "0", visibility: "visible" }, `Draft out of sight by opacity, not visibility, on hover: ${J(hov)}`);
    // Still part of the row button's name.
    await app.send("DOM.enable", {});
    await app.send("Accessibility.enable", {});
    const { root } = await app.send("DOM.getDocument", { depth: 0 });
    const { nodeId } = await app.send("DOM.querySelector", { nodeId: root.nodeId, selector: ".col li.trw[data-t]>.row" });
    const { nodes } = await app.send("Accessibility.getPartialAXTree", { nodeId, fetchRelatives: false });
    const name = String(nodes?.[0]?.name?.value ?? "");
    assert.match(name, /Draft/, `the row's name keeps Draft on hover: ${J(name)}`);
  } finally {
    await app.close();
  }
});
