// The app's one tooltip in a real page on the demo hub (kit/tooltip.ts, wiki design-system-and-ux/tooltips): when it comes
// and goes, whose words it says, the browser's own tip kept quiet, and what is around it left alone (a sheet's Escape, a
// menu, the toasts, a finger). Its timing and its titles with no page: tooltip.test.mjs.
//
// Runs on a real hub and a headless Chrome (CHROME=…).

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (what) => console.log(`step: ${what}`);
const FRAMES = `new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`;

/** The tip as it stands: null while none is up. */
const TIP = `(() => { const t = document.querySelector('.u-tip'); if (!t?.matches(':popover-open')) return null; const r = t.getBoundingClientRect(); return { words: t.querySelector('.u-tip-w').textContent, keys: t.querySelector('.u-tip-k').textContent, cold: 'cold' in t.dataset, step: 'step' in t.dataset, side: t.dataset.side, tone: getComputedStyle(t).backgroundColor, left: r.left, top: r.top, right: r.right, bottom: r.bottom }; })()`;
const says = (words) => `(${TIP})?.words === ${J(words)}`;
const NONE = `!(${TIP})`;
/** The tip where it comes to stand: its fade, which moves it 2px, over. */
const stood = (app) => app.run(`Promise.all(document.querySelector('.u-tip').getAnimations().map((a) => a.finished)).then(() => ${TIP})`);

/**
 * Controls of the test's own over the app, in a row at the middle of the window: each `{ id, html }` in a box of its own,
 * far enough apart that the pointer between two is on neither.
 */
const put = (items) => `(() => {
  document.getElementById('tt')?.remove();
  const box = document.createElement('div');
  box.id = 'tt';
  box.style.cssText = 'position:fixed;left:300px;top:300px;z-index:5;display:flex;gap:40px;padding:60px;background:var(--u-ground);color:var(--u-text)';
  box.innerHTML = ${J(items.join(""))};
  document.body.append(box);
  return true;
})()`;
const SVG = `<svg width="16" height="16" style="display:block"><rect width="16" height="16"/></svg>`;
const icon = (id, attrs) => `<button type="button" id="${id}" style="padding:8px" ${attrs}>${SVG}</button>`;

/** The time from the pointer reaching a control to its tip opening, by the page's own clock. */
const CLOCK = `(() => {
  if (window.__tt) return true;
  window.__tt = { over: 0, opened: 0, toasts: 0 };
  document.addEventListener('pointerover', (e) => { if (e.target.closest?.('#tt [id], .rail button')) window.__tt.over = performance.now(); }, true);
  document.addEventListener('beforetoggle', (e) => {
    if (e.target.matches?.('.u-tip') && e.newState === 'open') window.__tt.opened = performance.now();
    if (e.target.matches?.('.u-toasts')) window.__tt.toasts++;
  }, true);
  return true;
})()`;
const TOOK = `Math.round(window.__tt.opened - window.__tt.over)`;

const mouse = (app, x, y) => app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none", pointerType: "mouse" });
const middle = (app, sel) => app.run(`(() => { const r = document.querySelector(${J(sel)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
async function hover(app, sel) {
  const { x, y } = await middle(app, sel);
  await mouse(app, x, y);
}
const away = (app) => mouse(app, 700, 850);
async function press(app, sel) {
  const { x, y } = await middle(app, sel);
  for (const type of ["mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1, pointerType: "mouse" });
}
async function key(app, k, code, keyCode, modifiers = 0) {
  await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code, windowsVirtualKeyCode: keyCode, modifiers });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: keyCode, modifiers });
}
async function tap(app, sel) {
  const { x, y } = await middle(app, sel);
  await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}
/** From nothing: no tip up, and none warm. */
async function cold(app) {
  await away(app);
  await app.until(NONE, 3_000);
  await sleep(450);
}

test("a mouse and a keyboard: when the tip comes, what it says, and all it leaves alone", { timeout: 170_000 }, async (t) => {
  // A sandboxed frame in the page's own process: in one of its own, a pointer sent over CDP goes to the frame alone, where
  // a real one tells the page around it too.
  const app = await openApp({ quiet: true, width: 1440, height: 900, hover: true, chrome: ["--disable-features=IsolateSandboxedIframes"], signal: t.signal });
  try {
    await app.until(`!!document.querySelector('.rail button[data-project]')`, 20_000);
    await app.run(CLOCK);

    step("an icon from cold, the next one warm, a text's later, words on the screen never");
    await app.run(put([icon("a", 'aria-label="Alpha (Esc)"'), icon("b", 'title="Beta" aria-label="Beta of the plan"'), icon("c", 'data-tip="Remove" aria-label="Remove report.pdf"'), `<span id="d" title="Friday 19 December, 15:41">2h</span>`, `<span id="e" title="Whole">Whole</span>`, `<span id="f" title="A name that is cut off" style="width:60px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">A name that is cut off</span>`]));
    await cold(app);
    await hover(app, "#a");
    await app.until(says("Alpha"), 3_000);
    let took = await app.run(TOOK);
    assert.ok(took >= 290 && took < 440, `an icon's came at ${took}ms`);
    let tip = await app.run(TIP);
    assert.deepEqual([tip.keys, tip.cold, tip.side], ["Esc", true, "top"], "its keys apart, faded in, over it");
    tip = await stood(app);
    const at = await app.run(`(() => { const r = document.querySelector('#a').getBoundingClientRect(); return { x: r.left + r.width / 2, top: r.top }; })()`);
    assert.ok(Math.abs((tip.left + tip.right) / 2 - at.x) <= 1 && Math.abs(at.top - 8 - tip.bottom) <= 0.5, `centred, 8px over it: ${J(tip)} ${J(at)}`);
    await hover(app, "#b");
    await app.until(says("Beta"), 1_000);
    took = await app.run(TOOK);
    assert.ok(took < 60, `the next one's came at ${took}ms`);
    assert.equal((await app.run(TIP)).cold, false, "with no motion");
    await hover(app, "#c");
    await app.until(says("Remove"), 1_000);
    await hover(app, "#d");
    await app.until(says("Friday 19 December, 15:41"), 3_000);
    took = await app.run(TOOK);
    assert.ok(took >= 440 && took < 600, `a text's came at ${took}ms, beside a warm icon or not`);
    await hover(app, "#e");
    assert.equal(await app.run(`document.querySelector('#e').getAttribute('title')`), "", "blank as the pointer lands");
    await sleep(700);
    assert.equal(await app.run(TIP), null, "words on the screen in full");
    assert.equal(await app.run(`document.querySelector('#e').getAttribute('title')`), "", "nor the browser's own");
    await hover(app, "#f");
    await app.until(says("A name that is cut off"), 3_000);

    step("a name on the screen that ends as a shortcut does is a name; cut off, all of it is said");
    const CUT = `style="display:block;width:50px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis"`;
    await app.run(put([`<button type="button" id="n" title="Plan (B)">Plan (B)</button>`, `<button type="button" id="h" title="Layout (Home)"><span>Layout (Home)</span></button>`, `<button type="button" id="k" title="Save (⌘S)">Save as</button>`, `<a href="#/" id="l" title="Layout (Home)" data-tip-keys="" ${CUT}>Layout (Home)</a>`]));
    await cold(app);
    for (const sel of ["#n", "#h"]) {
      await hover(app, sel);
      await sleep(700);
      assert.equal(await app.run(TIP), null, sel);
      assert.equal(await app.run(`document.querySelector('${sel}').getAttribute('title')`), "", "nor the browser's own");
    }
    await hover(app, "#k");
    await app.until(says("Save"), 3_000);
    assert.equal((await app.run(TIP)).keys, "⌘S");
    await hover(app, "#l");
    await app.until(says("Layout (Home)"), 3_000);

    step("a page in a frame has none, and keeps the title that names it");
    await app.run(put([icon("by", 'aria-label="By"'), `<iframe id="fr" title="Weekly report" sandbox="allow-scripts" srcdoc="<p>Report</p>" style="width:240px;height:160px;border:0"></iframe>`]));
    const framed = `document.querySelector('#fr').getAttribute('title')`;
    await cold(app);
    const fr = await middle(app, "#fr");
    await mouse(app, fr.x, fr.y);
    await sleep(900);
    assert.equal(await app.run(`document.querySelector('#fr').matches(':hover')`), true, "the pointer is in it");
    assert.deepEqual([await app.run(TIP), await app.run(framed)], [null, "Weekly report"]);
    for (let i = 1; i <= 5; i++) await mouse(app, fr.x + i * 6, fr.y + i * 4);
    await sleep(900);
    assert.deepEqual([await app.run(TIP), await app.run(framed)], [null, "Weekly report"]);
    // And one that is up goes as the pointer enters it.
    await hover(app, "#by");
    await app.until(says("By"), 3_000);
    await mouse(app, fr.x, fr.y);
    await app.until(NONE, 1_000);
    await sleep(700);
    assert.deepEqual([await app.run(TIP), await app.run(framed)], [null, "Weekly report"]);

    step("the browser's own tip: every title blank while the tip is up, there before and back after");
    await app.run(put([`<div id="row" title="The row">${icon("in", 'title="Inner"')}</div>`]));
    await cold(app);
    const titles = `['#row', '#in'].map((s) => document.querySelector(s).getAttribute('title'))`;
    await hover(app, "#in");
    assert.deepEqual(await app.run(titles), ["The row", "Inner"], "the app's own until the tip comes");
    await app.until(says("Inner"), 3_000);
    assert.deepEqual(await app.run(titles), ["", ""]);
    await away(app);
    await app.until(NONE, 3_000);
    assert.deepEqual(await app.run(titles), ["The row", "Inner"]);

    step("a title the app changes, then takes off, under the pointer");
    await hover(app, "#in");
    await app.until(says("Inner"), 3_000);
    await app.run(`document.querySelector('#in').title = 'Later (⌘B)', true`);
    await app.until(says("Later"), 1_000);
    assert.equal((await app.run(TIP)).keys, "⌘B");
    assert.deepEqual(await app.run(titles), ["", ""], "the new one is blanked in turn");
    await app.run(`document.querySelector('#in').removeAttribute('title'), true`);
    await app.until(NONE, 1_000);
    await away(app);
    await sleep(200);
    assert.deepEqual(await app.run(titles), ["The row", null], "one taken off stays off");

    step("a control gone, inert, or its menu opened: its tip goes with it");
    for (const how of [`el.remove()`, `el.parentElement.setAttribute('inert', '')`, `el.setAttribute('aria-haspopup', 'menu'), el.setAttribute('aria-expanded', 'true')`, `document.documentElement.dataset.dragging = 'ref'`]) {
      await app.run(put([`<div>${icon("g", 'aria-label="Gone"')}</div>`]));
      await cold(app);
      await hover(app, "#g");
      await app.until(says("Gone"), 3_000);
      await app.run(`(() => { const el = document.querySelector('#g'); ${how}; return true; })()`);
      await app.until(NONE, 1_000);
      await app.run(`delete document.documentElement.dataset.dragging, true`);
    }

    step("a press closes it until the pointer leaves; the pointer may move onto it");
    await app.run(put([icon("p", 'aria-label="Press" title="Press"')]));
    await cold(app);
    await hover(app, "#p");
    await app.until(says("Press"), 3_000);
    tip = await stood(app);
    await mouse(app, (tip.left + tip.right) / 2, tip.bottom + 4);
    await mouse(app, (tip.left + tip.right) / 2, (tip.top + tip.bottom) / 2);
    await sleep(400);
    assert.ok(await app.run(says("Press")), "it stays under the pointer (WCAG 1.4.13)");
    await hover(app, "#p");
    await press(app, "#p");
    await app.until(NONE, 1_000);
    await sleep(700);
    assert.equal(await app.run(TIP), null);
    const title = `document.querySelector('#p').getAttribute('title')`;
    assert.equal(await app.run(title), "Press");
    const on = await middle(app, "#p");
    await mouse(app, on.x + 3, on.y);
    assert.equal(await app.run(title), "", "moved again there, the browser's own stays away too");
    await away(app);
    assert.equal(await app.run(title), "Press");

    step("what the tip covers is there to press; the pointer on it, over one thing, then off it");
    await app.run(put([`<div style="display:grid;justify-items:center;gap:12px">${icon("under", 'aria-label="Under"')}${icon("top", 'aria-label="Top"')}</div>`]));
    await cold(app);
    await hover(app, "#top");
    await app.until(says("Top"), 3_000);
    const under = await middle(app, "#under");
    tip = await stood(app);
    assert.ok(under.x > tip.left && under.x < tip.right && under.y > tip.top && under.y < tip.bottom, `it covers the one over it: ${J([tip, under])}`);
    assert.equal(await app.run(`document.elementFromPoint(${under.x}, ${under.y}).closest('button')?.id`), "under");
    await app.run(`document.querySelector('#under').addEventListener('click', () => (window.__tt.under = true)), true`);
    await hover(app, "#under");
    await app.until(says("Under"), 1_000);
    await press(app, "#under");
    assert.equal(await app.run(`window.__tt.under`), true, "the press is its own");
    await app.run(put([`<div style="display:grid;justify-items:center;gap:10px"><div id="beneath" title="Beneath" style="width:200px;height:60px"></div>${icon("p", 'aria-label="Press"')}</div>`]));
    await cold(app);
    await hover(app, "#p");
    await app.until(says("Press"), 3_000);
    tip = await stood(app);
    const x = (tip.left + tip.right) / 2;
    await mouse(app, x, tip.bottom + 2);
    await mouse(app, x, tip.bottom - 4);
    await sleep(400);
    assert.ok(await app.run(says("Press")), "it stays");
    assert.equal(await app.run(`document.querySelector('#beneath').getAttribute('title')`), "", "and what is under it says nothing beside it");
    await mouse(app, x, tip.top - 6);
    await app.until(NONE, 1_000);
    await app.until(says("Beneath"), 3_000);

    step("a disabled icon button says what it is");
    await app.run(put([icon("off", 'aria-label="Move up" disabled')]));
    await cold(app);
    await hover(app, "#off");
    await app.until(says("Move up"), 3_000);

    step("the rail: at once, beside it, and its next");
    await app.run(`document.getElementById('tt').remove(), true`);
    await cold(app);
    // The project's name, and that it waits on the member where it does.
    const [name, words] = await app.run(`(() => { const b = document.querySelector('.rail button[data-project]'); return [b.title, b.dataset.tip]; })()`);
    assert.ok(name && (words === name || words === `${name} · Needs your answer`), J([name, words]));
    await hover(app, ".rail button[data-project]");
    await app.until(says(words), 1_000);
    took = await app.run(TOOK);
    assert.ok(took < 60, `the rail's came at ${took}ms`);
    tip = await stood(app);
    assert.equal(tip.side, "right");

    step("a thread's row in the sidebar: beside it, over no other row");
    await cold(app);
    const ROW = `[...document.querySelectorAll('.col li.trw > .row')].find((el) => (el.title || el.dataset.tip) && el.getBoundingClientRect().top > 0 && el.getBoundingClientRect().bottom < innerHeight)`;
    await app.until(`!!${ROW}`, 10_000);
    const row = await app.run(`(() => { const r = ${ROW}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, right: r.right }; })()`);
    await mouse(app, row.x, row.y);
    await app.until(TIP, 3_000);
    tip = await stood(app);
    assert.equal(tip.side, "right");
    assert.ok(tip.left >= row.right, `clear of the column's rows: ${J(tip)} ${J(row)}`);

    step("Tab shows one at once; a menu that hands the focus back does not");
    await cold(app);
    await app.run(`document.querySelector('.rail .hmi.fxr').focus(), true`);
    await sleep(100);
    assert.equal(await app.run(TIP), null, "a focus of the app's own opens none");
    await key(app, "Tab", "Tab", 9, 8);
    await app.until(says("Home"), 1_000);
    assert.equal(await app.run(`document.querySelector('.rail .hmi').getAttribute('data-tip')`), "Home");
    await key(app, "Tab", "Tab", 9);
    await app.until(says("Files"), 1_000);
    await key(app, "Escape", "Escape", 27);
    await app.until(NONE, 1_000);
    await app.run(`document.activeElement.blur(), true`);

    step("the toasts are never raised again as tips open");
    await app.run(`(__pill.toast({ id: "tt-t", text: "Saved", duration: 600000 }), true)`);
    await app.until(`!!document.querySelector('.u-toasts:popover-open .u-toast-item')`, 5_000);
    await sleep(500);
    await app.run(`window.__tt.toasts = 0, true`);
    await app.run(put([icon("a", 'aria-label="One"'), icon("b", 'aria-label="Two"')]));
    for (const [sel, words] of [["#a", "One"], ["#b", "Two"], ["#a", "One"]]) {
      await hover(app, sel);
      await app.until(says(words), 3_000);
    }
    await away(app);
    await app.until(NONE, 3_000);
    assert.equal(await app.run(`window.__tt.toasts`), 0);
    await app.run(`(__pill.toasts.dismissAll(), document.getElementById('tt').remove(), true)`);

    step("in a sheet: over it, and one Escape closes the sheet");
    await app.run(`document.querySelector('.rail .npr').click(), true`);
    await app.until(`!!document.querySelector('.u-sheet.np-sh .u-sheet-x')?.getClientRects().length`, 10_000);
    await sleep(500);
    await hover(app, ".u-sheet.np-sh .u-sheet-x");
    await app.until(TIP, 3_000);
    tip = await stood(app);
    assert.deepEqual([tip.words, tip.keys], ["Close", "Esc"]);
    assert.ok(await app.run(`(() => { const t = document.querySelector('.u-tip'); t.style.pointerEvents = 'auto'; const r = t.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('.u-tip') === t; })()`), "it stands over the sheet");
    await key(app, "Escape", "Escape", 27);
    await app.until(`!document.querySelector('.u-sheet.np-sh')?.getClientRects().length`, 3_000);
    assert.equal(await app.run(TIP), null);
  } finally {
    await app.close();
  }
});

test("a menu, and a tip in it told from its tone", { timeout: 120_000 }, async (t) => {
  const app = await openApp({ quiet: true, width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    // Dark's has the tone of what floats, so in a menu it takes a step. Light's is ink, on the page and in a menu alike.
    for (const mode of ["ink", "paper"]) {
      step(mode);
      if (mode === "paper") {
        await app.send("Page.navigate", { url: "about:blank" });
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=paper` });
      }
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.rail button[data-project]')`, 20_000);
      // A menu as the kit draws one, an icon button in it.
      await app.run(`(() => {
        const m = document.createElement('div');
        m.className = 'u-menu u-on-float'; m.id = 'tt'; m.setAttribute('popover', 'manual'); m.setAttribute('role', 'menu');
        m.style.cssText = 'position:fixed;inset:auto;left:500px;top:300px;padding:40px;background:var(--u-float);border:0;margin:0';
        m.innerHTML = ${J(icon("x", 'aria-label="Pin (Esc)"'))};
        document.body.append(m); m.showPopover(); return true;
      })()`);
      await sleep(200);
      await hover(app, "#x");
      await app.until(says("Pin"), 3_000);
      const tip = await stood(app);
      const [under, words, keys] = await app.run(`['#tt', '.u-tip-w', '.u-tip-k'].map((s) => { const c = getComputedStyle(document.querySelector(s)); return s === '#tt' ? c.backgroundColor : c.color; })`);
      assert.equal(tip.step, mode === "ink", `${mode}: a step`);
      assert.notEqual(tip.tone, under, mode);
      assert.ok(words !== tip.tone && keys !== tip.tone && words !== keys, `${mode}: its words and keys on it ${J([tip.tone, words, keys])}`);
      assert.equal(await app.run(`(() => { const p = document.createElement('i'); p.style.color = 'var(--u-text)'; document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c; })()`) === tip.tone, mode === "paper", `${mode}: ink in Light alone`);
      assert.ok(await app.run(`document.querySelector('#tt').matches(':popover-open')`), "the menu stays open under it");
    }
  } finally {
    await app.close();
  }
});

test("a finger leaves none: on an iPad, on a phone; a trackpad on the same iPad has them", { timeout: 170_000 }, async (t) => {
  const app = await openApp({ quiet: true, width: 834, height: 1194, hover: true, signal: t.signal });
  const media = (hovers) => app.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "any-pointer", value: "coarse" }, { name: "hover", value: hovers ? "hover" : "none" }, { name: "any-hover", value: hovers ? "hover" : "none" }] });
  try {
    step("the iPad's trackpad");
    await media(true);
    await app.run(CLOCK);
    await app.run(put([icon("a", 'aria-label="Alpha"')]));
    await hover(app, "#a");
    await app.until(says("Alpha"), 3_000);
    await away(app);
    await app.until(NONE, 3_000);
    step("its finger");
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await tap(app, "#a");
    await sleep(900);
    assert.equal(await app.run(TIP), null);
    for (const [width, height] of [[390, 844]]) {
      step(`a phone, ${width}x${height}`);
      await media(false);
      await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: true });
      await app.until(`document.documentElement.dataset.uAt === 'phone'`, 10_000);
      await app.run(put([icon("a", 'aria-label="Alpha"')]).replace("left:300px", "left:40px"));
      await app.run(FRAMES);
      await tap(app, "#a");
      await sleep(900);
      assert.equal(await app.run(TIP), null);
      await app.run(`document.querySelector('#a').focus(), true`);
      await key(app, "Tab", "Tab", 9, 8);
      await sleep(300);
      assert.equal(await app.run(TIP), null, "nor a keyboard's");
    }
  } finally {
    await app.close();
  }
});
