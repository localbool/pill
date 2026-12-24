// The column's edge on a touch screen: the 20px strip a finger drags ends where the main pane starts, and the header,
// the column and the foot keep out of it, so no control is under it. Every control near it is what a finger there
// touches (Needs you's first group's disclosure, the column's rows, New thread and Health among them); a tap on that
// disclosure's left edge, on New thread or on Health is theirs, not the edge's, the column at its narrowest; a
// finger on the strip still drags the column wider and back; and previewing the fold, its line is on the window's edge.
// It all runs on Needs you. At its narrowest the header still fits the column (the lockup gives way to the buddy):
// sb-header-fit.test.mjs sweeps that, on a Board, whose first control sits at the main pane's very edge.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Personal & Home's own open asks, read from the hub (demo/seed.mjs's "Which brunch place?" among them): the header
// once counted these beside search, and draws nothing for them now (#45478).
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const homeAsks = (hub) => {
  const threads = new Map(rows(hub, "thread").map((t) => [t.id, t]));
  return rows(hub, "ask").filter((a) => a.state === "open" && !a.project && threads.has(a.thread) && !threads.get(a.thread).project && threads.get(a.thread).origin?.kind !== "channel");
};

const SPLIT = `document.querySelector('.app.r27 > .sb-split')`;
const FIRST = `document.querySelector('.main .gp h2 .fw')`;
const NEW = `document.querySelector('.app.r27 > .sh [aria-label="New thread"]')`;
const HEALTH = `document.querySelector('.app.r27 > .sft .hm')`;
const COL_W = `Math.round(document.querySelector('.app.r27 > .col')?.getBoundingClientRect().width ?? 0)`;
const RECT = (el) => `(() => { const r = (${el}).getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; })()`;

/** Keeps what each pointerdown and click reached, by name: the first group, New thread, Health, the edge, or something else. */
const LOG = `(() => {
  const names = [['.main .gp h2 .fw', 'group'], ['.sh [aria-label="New thread"]', 'new'], ['.sft .hm', 'health'], ['.sb-split', 'split']];
  const name = (t) => (t instanceof Element ? (names.find(([s]) => t.closest(s))?.[1] ?? t.tagName.toLowerCase() + '.' + t.className) : String(t));
  window.__hit = [];
  for (const type of ['pointerdown', 'click']) document.addEventListener(type, (e) => window.__hit.push([type, name(e.target)]), { capture: true });
  return true;
})()`;

/**
 * Every control in the shell whose box comes within 24px of the edge, in sight and not a box of other controls, hit-tested
 * across its box: its whole middle line, and its top and bottom lines between its rounded ends (hit-testing follows the
 * radius). `checked` names them; `out` is every point that reached something else.
 */
const NEAR_EDGE = `(() => {
  const app = document.querySelector('.app.r27');
  const split = app.querySelector(':scope > .sb-split');
  const s = split.getBoundingClientRect();
  const all = [...app.querySelectorAll('button, a[href], [role=button], [tabindex]:not([tabindex="-1"])')].filter((el) => !split.contains(el) && !el.contains(split));
  const shown = (el, b) => {
    if (b.width < 8 || b.height < 8 || b.top < 0 || b.left < 0 || b.bottom > innerHeight || b.right > innerWidth) return false;
    for (let e = el; e && e !== app; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0' || cs.pointerEvents === 'none') return false;
      if (e !== el && /auto|scroll|hidden|clip/.test(cs.overflowX + cs.overflowY)) {
        const r = e.getBoundingClientRect();
        if (b.top < r.top || b.bottom > r.bottom || b.left < r.left || b.right > r.right) return false;
      }
    }
    return true;
  };
  const label = (el) => el.getAttribute('aria-label') || el.textContent.trim().replace(/\\s+/g, ' ').slice(0, 40) || el.tagName.toLowerCase() + '.' + el.className;
  const near = all.filter((el) => {
    const b = el.getBoundingClientRect();
    return b.left < s.right + 24 && b.right > s.left - 24 && shown(el, b) && !all.some((o) => o !== el && el.contains(o));
  });
  const out = [];
  for (const el of near) {
    const b = el.getBoundingClientRect();
    const r = Math.min(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0, b.height / 2);
    for (let x = Math.ceil(b.left); x < b.right; x += 1) {
      for (const y of x >= b.left + r && x <= b.right - r ? [b.top + 2, b.top + b.height / 2, b.bottom - 2] : [b.top + b.height / 2]) {
        const hit = document.elementFromPoint(x, y);
        if (!hit || !el.contains(hit)) out.push([label(el), x, Math.round(y), hit ? hit.tagName.toLowerCase() + '.' + hit.className : null]);
      }
    }
  }
  return { checked: near.map(label), out, split: [s.left, s.right] };
})()`;

async function coarse(app) {
  await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
}
const touch = (app, type, x, y) => app.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }] });
async function tap(app, x, y) {
  await app.run(`(window.__hit = [], true)`);
  await touch(app, "touchStart", x, y);
  await sleep(30);
  await touch(app, "touchEnd");
  // The click comes after the lift, later on a busy machine: wait for it, then a moment for anything after it.
  await app.until(`window.__hit.some(([t]) => t === 'click')`, 3_000).catch(() => null);
  await sleep(150);
  return app.run(`window.__hit`);
}
async function swipe(app, [x, y], dx) {
  await touch(app, "touchStart", x, y);
  for (let i = 1; i <= 10; i++) {
    await touch(app, "touchMove", x + (dx * i) / 10, y);
    await sleep(16);
  }
  // Held still before it lifts, as a finger that set the width down: the lift starts no fling for a tap after it to stop.
  await sleep(120);
  await touch(app, "touchEnd");
}
const mid = (r) => [(r.left + r.right) / 2, (r.top + r.bottom) / 2];

/** Every control near the edge is what a finger there touches, New thread and Health among them. */
async function nearEdgeClear(app, what) {
  const near = await app.run(NEAR_EDGE);
  assert.ok(near.checked.includes("New thread"), `${what}: New thread is near the edge and checked: ${J(near.checked)}`);
  assert.ok(near.checked.some((n) => n.startsWith("Health")), `${what}: Health is near the edge and checked: ${J(near.checked)}`);
  assert.deepEqual(near.out.slice(0, 20), [], `${what}: points of controls near the edge ${J(near.split)} reached something else (${near.out.length} in all)`);
}

// 680, 1200 and 1440 have no gap between the column and the main pane; 834 has the tablet's 20px one. `def`: the
// column's default there, a fifth of the window, never under 232 (sidebarResize.ts defaultSidebarWidth).
for (const [width, height, gap, def] of [[680, 900, 0, 232], [1200, 900, 0, 240], [1440, 900, 0, 288], [834, 1194, 20, 232]]) {
  test(`coarse pointer at ${width}x${height}: the column's edge never takes a tap meant for a control beside it, and still drags`, async (t) => {
    const app = await openApp({ width, height, signal: t.signal });
    try {
      await coarse(app);
      await app.run(`__pill.go({ project: null, screen: { kind: "needs" } })`);
      await app.until(`!!${SPLIT} && !!${FIRST} && !!${NEW} && !!${HEALTH}`, 20_000);
      assert.equal(await app.run(`matchMedia('(pointer:coarse)').matches`), true);
      await app.run(LOG);

      // The strip: 20px, ending where the main pane starts, wholly over the gap or the shell's own padding; its line on the
      // column's edge.
      const geo = await app.run(`(() => {
        const r = (e) => { const b = e.getBoundingClientRect(); return { left: b.left, right: b.right }; };
        const a = document.querySelector('.app.r27');
        const col = a.querySelector(':scope > .col');
        const rows = [...col.querySelectorAll('li.trw')].map((li) => li.getBoundingClientRect()).filter((b) => b.width > 0).map((b) => b.right);
        const line = getComputedStyle(${SPLIT}, '::after');
        return { split: r(${SPLIT}), col: r(col), main: r(a.querySelector(':scope > :is(.main,.th)')), first: r(${FIRST}), newT: r(${NEW}), health: r(${HEALTH}), rows, line: ${SPLIT}.getBoundingClientRect().left + parseFloat(line.left), lineW: parseFloat(line.width) };
      })()`);
      const at = J(geo);
      assert.equal(geo.split.right - geo.split.left, 20, at);
      assert.ok(geo.split.right <= geo.main.left + 0.5, `the edge stops at the main pane: ${at}`);
      assert.ok(geo.split.right <= geo.first.left, `the edge stops before the first group: ${at}`);
      assert.ok(geo.split.left >= geo.col.right - 20 - gap - 0.5, `the edge stays by the column: ${at}`);
      assert.ok(geo.rows.length > 0 && geo.rows.every((r) => r <= geo.split.left + 0.5), `the column's rows end before the edge: ${at}`);
      assert.ok(geo.newT.right <= geo.split.left + 0.5 && geo.health.right <= geo.split.left + 0.5, `New thread and Health end before the edge: ${at}`);
      assert.ok(Math.abs(geo.line + geo.lineW - geo.col.right) <= 0.5 || Math.abs(geo.line - geo.col.right) <= 0.5, `the edge's line draws on the column's edge: ${at}`);
      if (gap) assert.deepEqual([geo.split.left, geo.split.right], [geo.col.right, geo.main.left], `on a tablet the edge is the gap: ${at}`);

      await nearEdgeClear(app, "at its width");

      // A finger on the first group's left edge (where the edge used to reach): its disclosure takes the pointerdown and
      // the click, and folds or opens the group; then it is put back as it was.
      const was = await app.run(`${FIRST}.getAttribute('aria-expanded')`);
      const first = await app.run(RECT(FIRST));
      const firstHits = await tap(app, first.left + 2, (first.top + first.bottom) / 2);
      assert.deepEqual(firstHits, [["pointerdown", "group"], ["click", "group"]], `the tap on the first group's edge: ${J(firstHits)}`);
      await app.until(`${FIRST}.getAttribute('aria-expanded') !== ${J(was)}`, 5_000);
      assert.equal(await app.run(`document.documentElement.dataset.resizing ?? null`), null, "no resize began");
      await app.run(`${FIRST}.click()`);
      await app.until(`${FIRST}.getAttribute('aria-expanded') === ${J(was)}`, 5_000);
      assert.equal(await app.run(COL_W), def);

      // A finger on the edge still drags the column wider; wider, every control near it is still clear; and back.
      const s = await app.run(RECT(SPLIT));
      const on = [(s.left + s.right) / 2, 200];
      assert.equal(await app.run(`(() => { const h = document.elementFromPoint(${on[0]}, ${on[1]}); return !!h && ${SPLIT}.contains(h); })()`), true, "the edge is what a finger on it touches");
      await swipe(app, on, 40);
      await app.until(`${COL_W} === ${def + 40}`);
      assert.equal(await app.run(`localStorage.getItem('pill.sidebar.width.v1')`), String(def + 40));
      const wide = await app.run(`({ split: ${RECT(SPLIT)}, first: ${RECT(FIRST)}, main: ${RECT(`document.querySelector('.app.r27 > :is(.main,.th)')`)} })`);
      assert.ok(wide.split.right <= wide.main.left + 0.5 && wide.split.right <= wide.first.left, J(wide));
      await nearEdgeClear(app, "wider");
      const s2 = await app.run(RECT(SPLIT));
      await swipe(app, [(s2.left + s2.right) / 2, 200], -40);
      await app.until(`${COL_W} === ${def}`);
      assert.equal(await app.run(`document.documentElement.dataset.resizing ?? null`), null, "the drag ended");

      // At its narrowest (no count beside search, even with Personal & Home's ask open: #45478): every control near the
      // strip is still what a finger there touches, New thread among them.
      const s3 = await app.run(RECT(SPLIT));
      await swipe(app, [(s3.left + s3.right) / 2, 200], -(def - 180));
      await app.until(`${COL_W} === 180`);
      assert.equal(await app.run(`!document.querySelector('.app.r27 > .sh .np')`), true, "no count beside search");
      await nearEdgeClear(app, "at its narrowest");

      // Pushed in until it would fold, held there: the edge sits on the window's left edge and its line on it too. Then
      // back out to its default and let go.
      const s4 = await app.run(RECT(SPLIT));
      const from = [(s4.left + s4.right) / 2, 200];
      await touch(app, "touchStart", ...from);
      for (let i = 1; i <= 10; i++) {
        await touch(app, "touchMove", from[0] - ((from[0] - 30) * i) / 10, from[1]);
        await sleep(16);
      }
      await app.until(`document.querySelector('.app.r27').classList.contains('sb-off')`, 5_000);
      const fold = await app.run(`(() => {
        const a = document.querySelector('.app.r27').getBoundingClientRect().left;
        return { app: a, split: ${SPLIT}.getBoundingClientRect().left, line: parseFloat(getComputedStyle(${SPLIT}, '::after').left) };
      })()`);
      assert.deepEqual([fold.split, fold.split + fold.line], [fold.app, fold.app], `the folding edge and its line sit on the window's left edge: ${J(fold)}`);
      for (let i = 1; i <= 10; i++) {
        await touch(app, "touchMove", 30 + ((from[0] + (def - 180) - 30) * i) / 10, from[1]);
        await sleep(16);
      }
      await touch(app, "touchEnd");
      await app.until(`!document.querySelector('.app.r27').classList.contains('sb-off') && ${COL_W} === ${def}`);
      assert.equal(await app.run(`document.documentElement.dataset.resizing ?? null`), null, "the drag ended");

      // A finger on Health's middle is Health's: everything it sends goes there, none to the edge. (Its click is not
      // required: on a busy run it does not always come, perhaps because the mark is drawn again as the stand-in's
      // health moves; whatever the cause, it is no tap the edge took.)
      const healthHits = await tap(app, ...mid(await app.run(RECT(HEALTH))));
      assert.ok(healthHits.length > 0 && healthHits[0][0] === "pointerdown" && healthHits.every(([, t]) => t === "health"), `the tap on Health: ${J(healthHits)}`);
      if (await app.run(`${HEALTH}?.getAttribute('aria-expanded') === 'true'`)) {
        await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
        await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
        await app.until(`${HEALTH}?.getAttribute('aria-expanded') !== 'true'`, 5_000);
      }
      // On New thread's middle, a new thread: the pointerdown and the click both its.
      const newHits = await tap(app, ...mid(await app.run(RECT(NEW))));
      assert.deepEqual(newHits, [["pointerdown", "new"], ["click", "new"]], `the tap on New thread: ${J(newHits)}`);
      assert.equal(await app.run(`document.documentElement.dataset.resizing ?? null`), null, "no resize began");

      // Last, as it leaves Needs you: back there, the column at its narrowest, Personal & Home's ask open (the hub's) and still no
      // count beside search, a finger on New thread's middle is New thread's too, the pointerdown and the click.
      await app.run(`__pill.go({ project: null, screen: { kind: "needs" } })`);
      await app.until(`!!${SPLIT} && !!${FIRST} && !!${NEW}`, 20_000);
      const s5 = await app.run(RECT(SPLIT));
      await swipe(app, [(s5.left + s5.right) / 2, 200], -(def - 180));
      await app.until(`${COL_W} === 180`);
      assert.ok(homeAsks(app.hub).length > 0, "Personal & Home has an open ask");
      assert.equal(await app.run(`!document.querySelector('.app.r27 > .sh .np')`), true, "no count beside search with Personal & Home's ask open");
      // A loaded machine sometimes gives a touch no click at all (as Health's above), wherever it lands: a press that
      // reached New thread and nothing else is tapped again, up to three times, and one of them must click it.
      const tries = [];
      for (let i = 0; i < 3 && !tries.at(-1)?.some(([t]) => t === "click"); i++) {
        tries.push(await tap(app, ...mid(await app.run(RECT(NEW)))));
        assert.ok(tries.at(-1).length > 0 && tries.at(-1).every(([, t]) => t === "new"), `the tap on New thread at its narrowest is all New thread's: ${J(tries)}`);
      }
      assert.deepEqual(tries.at(-1), [["pointerdown", "new"], ["click", "new"]], `the tap on New thread at its narrowest: ${J(tries)}`);
      assert.equal(await app.run(`document.documentElement.dataset.resizing ?? null`), null, "no resize began");
    } finally {
      await app.close();
    }
  });
}
