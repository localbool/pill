// The sidebar's header fits its column at every width the column takes near its narrowest, and on a wide window at the
// wider ones up to the widest a drag goes (the responsive defaults among them), for a mouse and a finger, in Dark and
// Light, on a desktop and a tablet, with nowhere back to go (no Back drawn) and with somewhere (the one Back drawn): the
// lockup (or, where it does not fit, the buddy alone), Back at every width, Search and New thread all end inside the
// column, before a finger's strip and the main pane, each wholly its own to a pointer, and the main pane's first control
// beside them (the Board's, at the main pane's very edge) wholly its own too. The row never moves as the lockup gives
// way. There is no Forward button, and no count beside search (#45478): the header draws none even while Personal & Home
// has an open ask (the seeded "Which brunch place?").
// Widths are swept by setting the column's `--col-w` directly: layout only, measured in the page. Real drags, clicks and
// taps at the narrowest column follow.

import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp, synced } from "./browser.mjs";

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
// New thread, or New discussion in a project: the header's last button.
const NEW = `document.querySelector('.app.r27 > .sh > .tn:not([aria-label=Search]):not(.sh-back)')`;
const BACK = `document.querySelector('.app.r27 > .sh > .sh-back')`;
// The count beside search that the header no longer draws (#45478): never anywhere in the header.
const NP = `document.querySelector('.app.r27 > .sh .np')`;
const BOARD_BTN = `document.querySelector('.app.r27 > .main .ab-bar button')`;
const COL_W = `Math.round(document.querySelector('.app.r27 > .col')?.getBoundingClientRect().width ?? 0)`;
const RECT = (el) => `(() => { const r = (${el}).getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; })()`;
const mid = (r) => [(r.left + r.right) / 2, (r.top + r.bottom) / 2];

/**
 * In the page: for each column width, where the header's parts sit, whether the lockup or the buddy shows, whether any
 * count is drawn in the header, and every point of the header's controls and the main pane's first control that a
 * pointer would give to something else. Puts the width back as it was.
 */
const SWEEP = (widths, coarse) => `(async () => {
  const app = document.querySelector('.app.r27');
  const sh = app.querySelector(':scope > .sh');
  const keep = app.style.getPropertyValue('--col-w');
  const mode = document.documentElement.dataset.mode;
  const name = (el) => el ? (el.getAttribute('aria-label') || el.tagName.toLowerCase() + '.' + el.className) : null;
  const box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
  // Every point of a control's middle line, and of its top and bottom lines between its rounded ends, that reaches
  // something else.
  const lost = (el) => {
    const b = el.getBoundingClientRect();
    const r = Math.min(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0, b.height / 2);
    const out = [];
    for (let x = Math.ceil(b.left); x < b.right; x += 1) {
      for (const y of x >= b.left + r && x <= b.right - r ? [b.top + 2, b.top + b.height / 2, b.bottom - 2] : [b.top + b.height / 2]) {
        const hit = document.elementFromPoint(x, y);
        if (!hit || !el.contains(hit)) out.push([x, Math.round(y), name(hit)]);
      }
    }
    return out;
  };
  const drawn = (el) => !!el && el.getClientRects().length > 0;
  const rows = [];
  try {
    for (const w of ${J(widths)}) {
      // The header's steps are read from its width as tokens, written before the next frame is drawn (shell/viewport.ts
      // watchPane, waves/active #30331): each width is read as it is drawn, two frames after it is set.
      app.style.setProperty('--col-w', w + 'px');
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const wmk = sh.querySelector(':scope > .wmk');
      const search = sh.querySelector(':scope > [aria-label=Search]');
      const add = sh.querySelector(':scope > .tn:not([aria-label=Search]):not(.sh-back)');
      const board = app.querySelector(':scope > .main .ab-bar button');
      const back = sh.querySelector(':scope > .sh-back');
      const history = [['Back', back]].filter(([, el]) => drawn(el));
      const svgs = [...wmk.querySelectorAll(':scope > svg')];
      const shown = svgs.map((s) => getComputedStyle(s).display !== 'none');
      const buddy = getComputedStyle(wmk, '::before');
      const cs = getComputedStyle(sh);
      rows.push({
        w,
        np: !!sh.querySelector('.np'),
        col: box(app.querySelector(':scope > .col')),
        main: box(app.querySelector(':scope > :is(.main,.th)')),
        split: box(app.querySelector(':scope > .sb-split')),
        sh: box(sh),
        room: sh.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight),
        parts: [['lockup', wmk], ...history, ['Search', search], ['New thread', add]].map(([n, el]) => [n, box(el)]),
        hasBack: !!back, back: drawn(back), backLabel: back ? back.getAttribute('aria-label') : null,
        forward: !!sh.querySelector(':scope > .sh-nav, :scope [aria-label^=Forward]'),
        shown,
        buddy: buddy.content === 'none' ? null : { width: parseFloat(buddy.width), height: parseFloat(buddy.height), image: buddy.backgroundImage.slice(0, 22) },
        lost: { lockup: lost(wmk), ...Object.fromEntries(history.map(([n, el]) => [n, lost(el)])), Search: lost(search), 'New thread': lost(add), board: board ? lost(board) : null },
      });
    }
  } finally {
    if (keep) app.style.setProperty('--col-w', keep); else app.style.removeProperty('--col-w');
  }
  return { mode, rows };
})()`;

/**
 * The row's width below which the buddy stands for the lockup (sidebar-ux.css): the lockup, search and New thread, with
 * Back where there is somewhere to go; a mouse's buttons 32, a finger's 44.
 */
const lockupNeed = (coarse, back) => (coarse ? [236, 288] : [212, 252])[back ? 1 : 0];

/** Asserts every row of a sweep: see the file's header. `def`: the window's default column; `back`: somewhere to go. */
function checkSweep(sweep, { coarse, def, what, back }) {
  assert.equal(sweep.error, undefined, `${what}: ${sweep.error}`);
  const { mode, rows } = sweep;
  what = `${what} ${back ? "with somewhere back to go" : "with nowhere back to go"}`;
  const at = (r) => `${what} ${mode}, column ${r.w}px`;
  const heights = new Set(rows.map((r) => Math.round(r.sh.height * 100)));
  const tops = new Set(rows.map((r) => Math.round(r.col.top * 100)));
  assert.equal(heights.size, 1, `${what} ${mode}: the header row keeps one height as the lockup gives way: ${J([...heights])}`);
  assert.equal(tops.size, 1, `${what} ${mode}: the column below it never moves: ${J([...tops])}`);
  for (const r of rows) {
    const where = at(r);
    // No count in the header, even with Personal & Home's open ask (#45478).
    assert.equal(r.np, false, `${where}: no count in the header`);
    assert.ok(Math.abs(r.col.width - r.w) < 0.5, `${where}: the column is drawn at its width: ${J(r.col)}`);
    // Inside the column, before the main pane, and before a finger's strip (a mouse's sits over New thread's last 6px,
    // under it: the hit test below says whose they are).
    const end = Math.min(r.col.right, r.main.left, coarse ? r.split.left : Infinity);
    let prev = r.sh.left;
    for (const [n, b] of r.parts) {
      assert.ok(b.left >= prev - 0.5, `${where}: ${n} starts after what is before it (${b.left} < ${prev}): ${J(r.parts)}`);
      assert.ok(b.right <= end + 0.5, `${where}: ${n} ends inside the column, by ${end} (${b.right}): ${J({ col: r.col, main: r.main, split: r.split })}`);
      prev = b.right;
    }
    // No Forward button, ever; Back in the header exactly when there is somewhere to go.
    assert.equal(r.forward, false, `${where}: no Forward button`);
    assert.equal(r.hasBack, back, `${where}: Back ${back ? "in" : "out of"} the header`);
    // Back at every width the column takes, under a mouse and a finger alike (sidebar-ux.css).
    assert.equal(r.back, back, `${where}: Back drawn ${back ? "at every width" : "never"} (${r.room}px)`);
    if (r.back) assert.match(r.backLabel, /^Back to \S/, `${where}: Back says where it goes`);
    // One drawing: the mode's lockup, or the buddy alone at the lockup's height, and the buddy only where the lockup
    // has no room (Back allowed for).
    const need = lockupNeed(coarse, r.back);
    assert.equal(!!r.buddy, r.room < need, `${where}: the buddy exactly where the lockup has no room (${r.room}px of ${need})`);
    if (r.buddy) {
      assert.deepEqual(r.shown, [false, false], `${where}: with the buddy, neither lockup drawing shows`);
      assert.ok(r.buddy.width === 32 && Math.abs(r.buddy.height - LOCKUP_H) < 0.01, `${where}: the buddy is 32px wide at the lockup's height: ${J(r.buddy)}`);
      assert.match(r.buddy.image, /^url\(/, `${where}: the buddy is drawn`);
    } else {
      assert.deepEqual(r.shown, mode === "paper" ? [false, true] : [true, false], `${where}: the ${mode} lockup alone`);
    }
    for (const [n, out] of Object.entries(r.lost)) {
      if (out === null) continue;
      assert.deepEqual(out.slice(0, 12), [], `${where}: points of ${n} reached something else (${out.length} in all)`);
    }
  }
  // The full lockup wherever the row has room for it with Back beside it, and such widths swept.
  const most = lockupNeed(coarse, true);
  const wide = rows.filter((r) => r.room >= most);
  assert.ok(wide.length >= 4, `${what} ${mode}: some column wide enough for the lockup with Back is swept`);
  assert.ok(wide.every((r) => !r.buddy), `${what} ${mode}: the lockup from ${most}px: ${J(wide.filter((r) => r.buddy).map((r) => r.w))}`);
  // Back at the window's default column whenever there is somewhere to go.
  const deflt = rows.filter((r) => r.w === def);
  assert.equal(deflt.length, 1, `${what} ${mode}: the default column ${def}px swept`);
  assert.equal(deflt[0].back, back, `${what} ${mode}: Back ${back ? "drawn" : "not drawn"} at the default ${def}px`);
  // The narrowest column a drag gives is swept (each part inside it: the loop above).
  assert.ok(rows.some((r) => r.w === 180), `${what} ${mode}: the narrowest column, 180px, swept`);
  return rows;
}

async function coarsen(app) {
  await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
}
const touch = (app, type, x, y) => app.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }] });
const mouse = (app, type, [x, y], buttons = 0) => app.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" && !buttons ? "none" : "left", buttons, clickCount: type === "mouseMoved" ? 0 : 1 });

/** Keeps what each pointerdown and click reached: Back, New thread, the board's first button, the edge, or something else. */
const LOG = `(() => {
  const names = [['.sh > .sh-back', 'back'], ['.sh > .tn:not([aria-label=Search]):not(.sh-back)', 'new'], ['.main .ab-bar button', 'board'], ['.sb-split', 'split']];
  const name = (t) => (t instanceof Element ? (names.find(([s]) => t.closest(s))?.[1] ?? t.tagName.toLowerCase() + '.' + t.className) : String(t));
  window.__hit = [];
  if (!window.__hitOn) for (const type of ['pointerdown', 'click']) document.addEventListener(type, (e) => window.__hit.push([type, name(e.target)]), { capture: true });
  window.__hitOn = true;
  return true;
})()`;

/** The column to `to` px by its edge: a mouse's drag, or a finger's swipe held still before it lifts. */
async function narrow(app, coarse, to) {
  const s = await app.run(RECT(SPLIT));
  const from = [(s.left + s.right) / 2, 300];
  const dx = to - (await app.run(COL_W));
  if (coarse) {
    await touch(app, "touchStart", ...from);
    for (let i = 1; i <= 10; i++) {
      await touch(app, "touchMove", from[0] + (dx * i) / 10, from[1]);
      await sleep(16);
    }
    await sleep(120);
    await touch(app, "touchEnd");
  } else {
    await mouse(app, "mouseMoved", from);
    await mouse(app, "mousePressed", from, 1);
    for (let i = 1; i <= 10; i++) await mouse(app, "mouseMoved", [from[0] + (dx * i) / 10, from[1]], 1);
    await mouse(app, "mouseReleased", [from[0] + dx, from[1]]);
  }
  await app.until(`${COL_W} === ${to}`);
  await app.until(`document.documentElement.dataset.resizing === undefined`, 5_000);
}

/** A pointer's press and release at a point: what each pointerdown and click reached. */
async function press(app, coarse, [x, y]) {
  await app.run(`(window.__hit = [], true)`);
  if (coarse) {
    await touch(app, "touchStart", x, y);
    await sleep(30);
    await touch(app, "touchEnd");
  } else {
    await mouse(app, "mouseMoved", [x, y]);
    await mouse(app, "mousePressed", [x, y], 1);
    await mouse(app, "mouseReleased", [x, y]);
  }
  await app.until(`window.__hit.some(([t]) => t === 'click')`, 3_000).catch(() => null);
  await sleep(150);
  return app.run(`window.__hit`);
}

/**
 * The middle line of every drawn control in the sidebar's header and in the first row of the board's bar beside it
 * (its buttons and the Stream/Inspect pill's segments): `[name, y]` each.
 */
const LINE = `(() => {
  const shown = (e) => e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden';
  const mid = (e) => { const r = e.getBoundingClientRect(); return Math.round(((r.top + r.bottom) / 2) * 10) / 10; };
  const name = (e) => e.getAttribute('aria-label') || e.textContent.trim() || e.className;
  const sh = [...document.querySelectorAll('.app.r27 > .sh > button')].filter(shown);
  const bar = document.querySelector('.app.r27 > .main .ab-bar');
  const top = bar ? bar.getBoundingClientRect().top : 0;
  const ctl = bar ? [...bar.querySelectorAll('button, [data-slot=segmented-control-item]')].filter(shown).filter((e) => e.getBoundingClientRect().top < top + 46) : [];
  return { sh: sh.map((e) => [name(e), mid(e)]), bar: ctl.map((e) => [name(e), mid(e)]) };
})()`;

/** The lockup's height at its 120px width (its drawing is 1011.07 by 331.4). */
const LOCKUP_H = (120 * 331.4) / 1011.07;
const WIDTHS = Array.from({ length: 81 }, (_, i) => 180 + i);
/**
 * The wider columns a window `width` wide gives: from the 1440 window's default (288) to the widest the window lets a
 * drag go, up to `MAX_COL_W` (560; sidebarResize.ts maxSidebarWidth), every 4px and the widest itself. The responsive
 * defaults (288 to 480) are among them: 288 to 560 at 1440, 288 to 406 on the 834 tablet (its gaps keep more room).
 */
const WIDE = (width, gap) => {
  const max = Math.min(560, width - (52 + 2 * gap + 16) - 320);
  if (max < 288) return [];
  const ws = Array.from({ length: Math.floor((max - 288) / 4) + 1 }, (_, i) => 288 + 4 * i);
  return ws.at(-1) === max ? ws : [...ws, max];
};

// 1440 has no gap between the column and the main pane; 834 has the tablet's 20px one. `def`: the column's default
// there, a fifth of the window, never under 232 (sidebarResize.ts defaultSidebarWidth).
for (const [width, height, gap, def] of [[1440, 900, 0, 288], [834, 1194, 20, 232]]) {
  for (const coarse of [false, true]) {
    const pointer = coarse ? "coarse" : "fine";
    const wide = WIDE(width, gap);
    const span = wide.length ? ` and ${wide[0]} to ${wide.at(-1)}px` : "";
    test(`${pointer} pointer at ${width}x${height}: the header fits the column from 180 to 260px${span}, with no count beside search even with a Personal & Home ask open, with and without Back, Dark and Light`, async (t) => {
      const app = await openApp({ width, height, signal: t.signal });
      try {
        if (coarse) await coarsen(app);
        assert.equal(await app.run(`matchMedia('(pointer:coarse)').matches`), coarse);
        const project = app.world.projects[0];
        const base = (await app.run(`location.origin`)) + "/";
        let load = 0;
        // Personal & Home has an open ask (the hub holds it, and the page has it: a header that drew a count would have
        // drawn it by then), and the header draws no count for it, at Home either.
        const asks = homeAsks(app.hub);
        assert.ok(asks.length > 0, "Personal & Home has an open ask");
        const askId = asks[0].id;
        await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col')`, 30_000);
        await app.run(`__pill.go({ project: null, screen: { kind: "needs" } })`);
        await app.until(`!!${NEW}`, 20_000);
        await synced(app, askId, { kind: "ask" });
        assert.equal(await app.run(`!${NP}`), true, "no count beside search with Personal & Home's ask open");
        for (const mode of ["ink", "paper"]) {
          for (const back of [false, true]) {
            // A fresh load each time (its own address), so the session's stack starts at one: the board written over
            // its entry leaves nowhere back to go; the board opened from Home leaves Home behind it.
            await app.send("Page.navigate", { url: `${base}?${mode === "paper" ? "mode=paper&" : ""}h=${++load}#/` });
            await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
            await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "board" } }${back ? "" : ", { replace: true }"})`);
            await app.until(`!!${SPLIT} && !!${NEW} && !!${BOARD_BTN} && !!${BACK} === ${back}`, 20_000);
            await synced(app, askId, { kind: "ask" });
            assert.equal(await app.run(`!${NP}`), true, `${mode}${back ? ", Back" : ""}: no count beside search once the ask is on the page`);
            const sweep = await app.run(SWEEP([...WIDTHS, ...wide], coarse));
            const rows = checkSweep(sweep, { coarse, def, what: `${pointer} ${width}`, back });
            // The responsive defaults up to the widest a drag goes, every one swept.
            assert.equal(sweep.rows.filter((r) => r.w >= 288).length, wide.length, `${pointer} ${width}: every wide column swept`);
            assert.equal(await app.run(COL_W), def, "the sweep put the width back");
            // The defaults the spec names (#35548): at 1440 with a mouse and on the 834 tablet under a finger, the lockup
            // beside Back (where there is somewhere to go) and search.
            const named = rows.find((r) => r.w === def);
            if ((width === 1440 && !coarse) || (width === 834 && coarse)) assert.ok(!named.buddy && named.back === back, `${width} ${pointer} default: the lockup beside ${back ? "Back" : "search"}`);

            // One line across the divider (#35548 sign-off): every drawn control of the sidebar's header and of the
            // board's bar's first row stands on the same middle line, within a pixel, at the default column.
            const line = await app.run(LINE);
            assert.ok(line.sh.length >= 2 && line.bar.length >= 1, `${pointer} ${width} ${mode}: the header's and the bar's controls measured: ${J(line)}`);
            const mids = [...line.sh, ...line.bar].map(([, y]) => y);
            assert.ok(Math.max(...mids) - Math.min(...mids) <= 1, `${pointer} ${width} ${mode} ${back ? "with" : "without"} Back: the header's and the board bar's controls on one middle line: ${J(line)}`);

            if (process.env.SB_HEADER_SHOTS) {
              // The whole top line, the sidebar's header and the board's bar beside it, at the default column.
              const full = await app.send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width, height: 64, scale: 1 } });
              await writeFile(join(process.env.SB_HEADER_SHOTS, `fullbar-${pointer}-${width}-${mode}-${back ? "back" : "noback"}.png`), Buffer.from(full.data, "base64"));
              // Evidence for the eye: the header and the main pane's edge, at the narrowest and the default widths.
              for (const w of [180, 188, 216, 232, 244, 260, def]) {
                await app.run(`(document.querySelector('.app.r27').style.setProperty('--col-w', '${w}px'), true)`);
                await sleep(100);
                const g = await app.send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: 52 + gap + w + 96, height: 64, scale: 1 } });
                await writeFile(join(process.env.SB_HEADER_SHOTS, `${pointer}-${width}-${mode}-${back ? "back" : "noback"}-col${w}.png`), Buffer.from(g.data, "base64"));
              }
              await app.run(`(document.querySelector('.app.r27').style.removeProperty('--col-w'), true)`);
            }
          }
        }

        // For real, in Dark: the column dragged to its narrowest, no count beside search. A press on New thread's
        // last pixels (a mouse's strip lies over them) and on its middle is New thread's; a press on the board's first
        // button's first pixels (the main pane's edge) is the board's; and no resize begins.
        await app.send("Page.navigate", { url: `${base}?h=${++load}#/` });
        await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === 'ink'`, 30_000);
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "board" } })`);
        await app.until(`!!${SPLIT} && !!${NEW} && !!${BOARD_BTN} && !!${BACK}`, 20_000);
        await synced(app, askId, { kind: "ask" });
        assert.equal(await app.run(`!${NP}`), true, "no count beside search once the ask is on the page");
        await app.run(LOG);
        await narrow(app, coarse, 180);
        const geo = await app.run(`({ add: ${RECT(NEW)}, board: ${RECT(BOARD_BTN)}, split: ${RECT(SPLIT)}, col: ${RECT(`document.querySelector('.app.r27 > .col')`)} })`);
        assert.ok(geo.add.right <= geo.col.right + 0.5, `New thread ends inside the column at 180: ${J(geo)}`);
        const boardHits = await press(app, coarse, [geo.board.left + 2, (geo.board.top + geo.board.bottom) / 2]);
        assert.ok(boardHits.length > 0 && boardHits.every(([, t]) => t === "board"), `a press on the board's first button's edge is the board's: ${J(boardHits)}`);
        assert.equal(await app.run(`document.documentElement.dataset.resizing ?? null`), null, "no resize began");
        assert.equal(await app.run(COL_W), 180);
        if (await app.run(`${BOARD_BTN}.getAttribute('aria-expanded') !== null`)) await app.run(`(${BOARD_BTN}.click(), true)`);
        // A loaded machine sometimes gives a touch no click: a press that reached New thread alone is pressed again, up
        // to three times, and one of them must click it.
        const at = coarse ? mid(geo.add) : [geo.add.right - 2, (geo.add.top + geo.add.bottom) / 2];
        const tries = [];
        for (let i = 0; i < 3 && !tries.at(-1)?.some(([t]) => t === "click"); i++) {
          tries.push(await press(app, coarse, at));
          assert.ok(tries.at(-1).length > 0 && tries.at(-1).every(([, t]) => t === "new"), `a press on New thread at ${J(at)} is all New thread's: ${J(tries)}`);
        }
        assert.deepEqual(tries.at(-1), [["pointerdown", "new"], ["click", "new"]], `the press on New thread at its narrowest: ${J(tries)}`);
        assert.equal(await app.run(`document.documentElement.dataset.resizing ?? null`), null, "no resize began");
        await app.until(`location.hash.includes('new')`, 5_000);
        // Back at the narrowest column, between the buddy and search: a press on its middle is Back's alone, and goes
        // back to the board.
        const backAt = mid(await app.run(RECT(BACK)));
        const backs = [];
        for (let i = 0; i < 3 && !backs.at(-1)?.some(([t]) => t === "click"); i++) backs.push(await press(app, coarse, backAt));
        assert.deepEqual(backs.at(-1), [["pointerdown", "back"], ["click", "back"]], `the press on Back at its narrowest: ${J(backs)}`);
        await app.until(`!location.hash.includes('new') && !!${BOARD_BTN}`, 5_000);
        assert.equal(await app.run(COL_W), 180, "the column stays at its narrowest");
      } finally {
        await app.close();
      }
    });
  }
}

// A phone by touch (#35548 Round 2): the board's bar is the phone's pane bar (`--u-bar` and its 1px rule, 53), every
// control of it on its middle line, Dark and Light; with SB_HEADER_SHOTS, the whole top line as evidence.
test("a phone by touch, 390x844: the board's bar is the pane's bar, its controls on its middle line, Dark and Light", async (t) => {
  const app = await openApp({ width: 390, height: 844, signal: t.signal });
  try {
    await coarsen(app);
    const project = app.world.projects[0];
    const base = (await app.run(`location.origin`)) + "/";
    let load = 0;
    for (const mode of ["ink", "paper"]) {
      await app.send("Page.navigate", { url: `${base}?${mode === "paper" ? "mode=paper&" : ""}h=phone${++load}#/` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "board" } })`);
      await app.until(`!!document.querySelector('.s10m .ab-bar button') && document.querySelectorAll('.s10m .ab-log .ab-row').length > 0`, 20_000);
      await sleep(300);
      const b = await app.run(`(() => {
        const bar = document.querySelector('.s10m .ab-bar'), br = bar.getBoundingClientRect();
        const ubar = parseFloat(getComputedStyle(bar).getPropertyValue('--u-bar'));
        const mid = (br.top + br.bottom) / 2;
        const kids = [...bar.querySelectorAll('button, [data-slot=segmented-control-item]')].filter((e) => e.getClientRects().length > 0);
        return { h: Math.round(br.height * 10) / 10, ubar, bottom: br.bottom, off: kids.map((e) => { const r = e.getBoundingClientRect(); return [e.getAttribute('aria-label') || e.textContent.trim(), Math.round(((r.top + r.bottom) / 2 - mid) * 10) / 10]; }) };
      })()`);
      assert.equal(b.ubar, 52, `${mode}: a phone's pane bar token: ${J(b)}`);
      assert.equal(b.h, b.ubar + 1, `${mode}: the board's bar is the pane's bar, 53: ${J(b)}`);
      assert.ok(b.off.length >= 2 && b.off.every(([, d]) => Math.abs(d) <= 1), `${mode}: every control of the bar on its middle line: ${J(b)}`);
      if (process.env.SB_HEADER_SHOTS) {
        const g = await app.send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: 390, height: Math.ceil(b.bottom) + 24, scale: 1 } });
        await writeFile(join(process.env.SB_HEADER_SHOTS, `fullbar-phone-390-${mode}.png`), Buffer.from(g.data, "base64"));
      }
    }
  } finally {
    await app.close();
  }
});

// Back taken out by its own press (#35548 M1, N4): from the board opened from Home, a click on Back lands on Home with
// nowhere left to go back to, and Back is out of the header (not only hidden); pressed from the keyboard on a screen
// that takes no focus of its own, the focus it held goes to Search beside it, never dropped to the page.
test("Back's own press back to the first screen takes it out of the header, and a focus it held goes to Search", async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const project = app.world.projects[0];
    const base = (await app.run(`location.origin`)) + "/";
    let load = 0;
    const SEARCH = `document.querySelector('.app.r27 > .sh > [aria-label=Search]')`;
    const fresh = async () => {
      await app.send("Page.navigate", { url: `${base}?h=back${++load}#/` });
      await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && !${BACK}`, 30_000);
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "board" } })`);
      await app.until(`!!${BACK} && !!${BOARD_BTN}`, 20_000);
    };

    // A click.
    await fresh();
    const b = await app.run(RECT(BACK));
    await press(app, false, mid(b));
    await app.until(`!location.hash.includes('board') && !${BACK}`, 5_000).catch(async () => assert.fail(`a click on Back lands on Home and takes Back out: ${await app.run(`({ hash: location.hash, back: !!${BACK} })`)}`));
    assert.equal(await app.run(`document.querySelectorAll('.app.r27 > .sh .sh-back').length`), 0, "Back is out of the header, not only hidden");

    // The keyboard: Back focused, Enter. Home's composer takes the focus as Home opens, so the first screen here is a
    // project's board (written over the load's entry), and Back from another project's board goes there.
    await app.send("Page.navigate", { url: `${base}?h=back${++load}#/` });
    await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col')`, 30_000);
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "board" } }, { replace: true })`);
    await app.until(`!!${BOARD_BTN} && !${BACK}`, 20_000);
    await app.run(`__pill.go({ project: ${J(app.world.projects[1])}, screen: { kind: "board" } })`);
    await app.until(`!!${BACK} && !!${BOARD_BTN}`, 20_000);
    await app.run(`(${BACK}.focus(), true)`);
    assert.equal(await app.run(`document.activeElement === ${BACK}`), true, "Back holds the focus");
    await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: "\r" });
    await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
    await app.until(`__pillRoute.place().project === ${J(project)} && !${BACK}`, 5_000).catch(async () => assert.fail(`Enter on Back lands on the first board and takes Back out: ${await app.run(`({ hash: location.hash, back: !!${BACK} })`)}`));
    await app.until(`document.activeElement === ${SEARCH}`, 3_000).catch(async () => assert.fail(`the focus Back held goes to Search: ${await app.run(`(() => { const a = document.activeElement; return a ? a.tagName + '.' + a.className + ' ' + (a.getAttribute('aria-label') ?? '') : null; })()`)}`));
  } finally {
    await app.close();
  }
});
