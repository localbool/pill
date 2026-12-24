// The board's channel tree (Tree.tsx `.ab-li` rows, `.ab-more` Options buttons) under a finger on a wide board, where
// the tree keeps its own column (the board 860 and over): 44px rows and a 44x44 Options target, as the narrow board's
// sheet already takes under `@container board (max-width:859px)`. The 232 (Stream) and 200/220 (Inspect) columns still
// hold every row: no horizontal overflow, the Options button beside its row rather than over it. A desktop mouse keeps
// the compact 30px rows and 26x26 button (app.css).
//
// The rest of the wide board under a finger (app.css's coarse block after `.ab-dlg`): the bar's buttons, the
// Stream/Inspect pill's parts, search and picker, the inspector's tabs, Close and actions, a lease's Release, the label
// field and the New channel dialog, each 44, in a bar that holds them on one line with even room above and below; a
// mouse keeps every compact size. And Inspect under a board of 960 (`width < 960px`, Board.tsx `float`), a finger's or
// a mouse's: the stream takes the room beside the tree and the inspector floats over it, shut until a thread or task
// is picked (or the bar's Inspector button), shut again by Close or Escape; 960 and over it stays docked, three columns.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { ensureLiveSchedule } from "./layout-lint.mjs";

const J = JSON.stringify;

async function byTouch(app) {
  await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  assert.equal(await app.run(`matchMedia('(any-hover: none) and (pointer: coarse)').matches`), true, "the page is a touch screen");
}

async function openBoard(app) {
  const project = app.world.projects[0];
  await app.run(`localStorage.removeItem('pill.board.layout')`);
  await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "board" } })`);
  await app.until(`document.querySelectorAll('.s10m .ab-log .ab-row').length > 5`, 15_000);
  await app.until(`document.querySelectorAll('.s10m .ab-tree .ab-more').length > 2`, 10_000);
}

async function inspect(app) {
  await app.run(`[...document.querySelectorAll('.s10m .ab-seg [data-slot=segmented-control-item]')].find(e => e.textContent === 'Inspect').click()`);
  await app.until(`!!document.querySelector('.s10m.ab-b')`, 10_000);
}

/** Every channel row and its Options button: sizes, and how they sit in the tree's column. */
async function tree(app) {
  await app.until(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`, 5_000);
  return app.run(`(() => {
    const r1 = (v) => Math.round(v * 10) / 10;
    const box = (e) => { const r = e.getBoundingClientRect(); return { l: r1(r.left), t: r1(r.top), r: r1(r.right), b: r1(r.bottom), w: r1(r.width), h: r1(r.height) }; };
    const t = document.querySelector('.s10m .ab-tree');
    const list = document.querySelector('.s10m .ab-tree-list');
    const cs = getComputedStyle(t);
    const lb = box(list);
    const lis = [...t.querySelectorAll('.ab-li')];
    const mores = [...t.querySelectorAll('.ab-more')];
    const byRow = new Map(lis.map((e) => [e.style.gridRow, e]));
    return {
      board: r1(document.querySelector('.s10m').getBoundingClientRect().width),
      sheet: cs.position === 'absolute',
      visible: cs.visibility === 'visible',
      column: r1(t.getBoundingClientRect().width),
      overflowX: t.scrollWidth - t.clientWidth,
      pageOverflowX: document.documentElement.scrollWidth - innerWidth,
      rows: lis.map((e) => ({ name: e.querySelector('.ab-nm')?.textContent.trim(), ...box(e) })),
      mores: mores.map((e) => {
        const b = box(e);
        const li = byRow.get(e.style.gridRow);
        const lr = li && box(li);
        return {
          label: e.getAttribute('aria-label'),
          ...b,
          // beside its own row: centred on it, clear of its right edge, inside the list
          centred: !!lr && Math.abs((b.t + b.b) / 2 - (lr.t + lr.b) / 2) <= 1,
          clear: !!lr && b.l >= lr.r - 0.5,
          inside: b.l >= lb.l - 0.5 && b.r <= lb.r + 0.5,
        };
      }),
      // a row's count stays inside its row (the name ellipsises first, never pushing it out)
      spilled: lis.filter((e) => {
        const c = e.querySelector('.ab-ct');
        if (!c || !c.textContent.trim()) return false;
        return c.getBoundingClientRect().right > e.getBoundingClientRect().right + 0.5;
      }).map((e) => e.querySelector('.ab-nm')?.textContent.trim()),
    };
  })()`);
}

function wideTouch(m, colMax) {
  assert.ok(m.board >= 860, `a wide board keeps its tree column: ${J(m.board)}`);
  assert.equal(m.sheet, false, "the tree is a column, not a sheet");
  assert.equal(m.visible, true);
  assert.ok(m.column <= colMax + 0.5, J(m.column));
  assert.ok(m.rows.length > 2 && m.mores.length > 2, J(m));
  assert.deepEqual(m.rows.filter((r) => r.h < 44), [], J(m.rows));
  assert.deepEqual(m.mores.filter((b) => b.w < 44 || b.h < 44), [], J(m.mores));
  assert.deepEqual(m.mores.filter((b) => !b.centred || !b.clear || !b.inside), [], J(m.mores));
  assert.ok(m.overflowX <= 0, `no horizontal scroll in the tree: ${m.overflowX}`);
  assert.ok(m.pageOverflowX <= 0, `no horizontal scroll on the page: ${m.pageOverflowX}`);
  assert.deepEqual(m.spilled, [], J(m.spilled));
}

for (const [width, height] of [[1194, 834], [1366, 1024]]) {
  test(`an iPad landscape ${width}x${height} by touch: the wide board's tree rows are 44px and Options 44x44, Stream and Inspect`, async (t) => {
    const app = await openApp({ width, height, signal: t.signal });
    try {
      await byTouch(app);
      await openBoard(app);
      wideTouch(await tree(app), 232);
      await inspect(app);
      wideTouch(await tree(app), 220);
    } finally {
      await app.close();
    }
  });
}

test("a desktop with a mouse: the board's tree keeps its compact 30px rows and 26x26 Options", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    assert.equal(await app.run(`matchMedia('(any-hover: hover) and (pointer: fine)').matches`), true, "a mouse");
    await openBoard(app);
    for (const m of [await tree(app), (await inspect(app), await tree(app))]) {
      assert.equal(m.sheet, false, J(m));
      assert.ok(m.rows.length > 2 && m.mores.length > 2, J(m));
      assert.deepEqual(m.rows.filter((r) => Math.abs(r.h - 30) >= 0.5), [], J(m.rows));
      assert.deepEqual(m.mores.filter((b) => Math.abs(b.w - 26) >= 0.5 || Math.abs(b.h - 26) >= 0.5), [], J(m.mores));
      assert.ok(m.overflowX <= 0, `no horizontal scroll in the tree: ${m.overflowX}`);
    }
  } finally {
    await app.close();
  }
});

test("a narrow desktop window with a mouse: the tree sheet's rows stay 44px, as before", async (t) => {
  const app = await openApp({ width: 760, height: 900, hover: true, signal: t.signal });
  try {
    assert.equal(await app.run(`matchMedia('(any-hover: hover) and (pointer: fine)').matches`), true, "a mouse");
    await openBoard(app);
    if (await app.run(`getComputedStyle(document.querySelector('.s10m .ab-tree')).visibility === 'hidden'`)) {
      await app.run(`document.querySelector('.s10m .ab-bar .ab-ib[aria-controls=ab-tree]').click()`);
      await app.until(`getComputedStyle(document.querySelector('.s10m .ab-tree')).visibility === 'visible'`);
    }
    const m = await tree(app);
    assert.ok(m.board < 860, J(m.board));
    assert.deepEqual(m.rows.filter((r) => r.h < 44), [], J(m.rows));
    assert.deepEqual(m.mores.filter((b) => b.w < 44 || b.h < 44), [], J(m.mores));
  } finally {
    await app.close();
  }
});

// ------------------------------------------------------------------ the rest of the wide board, and Inspect under 960

/** Every Part A control on screen now (drawn, its box measured even while a drawer hides it): its size per selector. */
const CONTROLS = {
  // selector: whether its width is held to 44 too (an icon or mini button), not only its height
  ".s10m .ab-bar .ab-ib": true,
  ".s10m .ab-x": true,
  ".s10m .ab-mini": true,
  ".s10m .ab-bar .ab-btn": false,
  ".s10m .ab-seg>[data-slot=segmented-control-item]": false,
  ".s10m .ab-search input": false,
  ".s10m .ab-pick": false,
  ".s10m .ab-newp": false,
  ".s10m .ab-tab": false,
  ".s10m .ab-acts .ab-btn": false,
  ".s10m .ab-addl input": false,
  ".s10m .ab-addl .ab-btn": false,
  ".ab-dlg .ab-fld :is(input,select)": false,
  ".ab-dlg .ab-btn": false,
};

async function settle(app) {
  await app.until(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`, 5_000);
}

async function controls(app) {
  await settle(app);
  return app.run(`(() => {
    const r1 = (v) => Math.round(v * 10) / 10;
    const out = {};
    for (const sel of ${J(Object.keys(CONTROLS))}) {
      const els = [...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length);
      if (els.length) out[sel] = els.map((e) => { const r = e.getBoundingClientRect(); return { w: r1(r.width), h: r1(r.height), t: (e.getAttribute('aria-label') || e.textContent).trim().slice(0, 24) }; });
    }
    return out;
  })()`);
}

/** The bar: its height, what spills from it, and the room above and below the Stream/Inspect pill. */
async function bar(app) {
  await settle(app);
  return app.run(`(() => {
    const b = document.querySelector('.s10m .ab-bar'), br = b.getBoundingClientRect();
    const kids = [...b.children].filter((e) => e.getClientRects().length && !e.classList.contains('ab-grow'));
    const seg = b.querySelector('.ab-seg')?.getBoundingClientRect();
    const mid = (br.top + br.bottom) / 2;
    return {
      h: Math.round(br.height * 10) / 10,
      overflowX: b.scrollWidth - b.clientWidth,
      out: kids.filter((e) => { const r = e.getBoundingClientRect(); return r.left < br.left - 0.5 || r.right > br.right + 0.5 || r.top < br.top - 0.5 || r.bottom > br.bottom + 0.5; }).map((e) => e.className.baseVal ?? e.className),
      offLine: kids.filter((e) => { const r = e.getBoundingClientRect(); return Math.abs((r.top + r.bottom) / 2 - mid) > 1; }).map((e) => e.className.baseVal ?? e.className),
      segRoom: seg ? [Math.round(seg.top - br.top), Math.round(br.bottom - seg.bottom)] : null,
      labels: [...b.querySelectorAll('.ab-lb')].filter((e) => getComputedStyle(e).display !== 'none').map((e) => e.textContent.trim()),
      pageOverflowX: document.documentElement.scrollWidth - innerWidth,
    };
  })()`);
}

/** Inspect's columns: the stream's width and a message's, and where the inspector sits and whether it shows. */
async function inspectLayout(app) {
  await settle(app);
  // the drawer's slide at rest (finite animations only: a spinner never ends)
  await app.run(`Promise.all(document.getAnimations().filter((a) => a.playState === 'running' && a.effect && a.effect.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => null)))`);
  return app.run(`(() => {
    const r1 = (v) => Math.round(v);
    const board = document.querySelector('.s10m').getBoundingClientRect().width;
    const appEl = document.querySelector('.s10m .ab-app'), ar = appEl.getBoundingClientRect();
    const st = document.querySelector('.s10m .ab-stream').getBoundingClientRect();
    const i = document.querySelector('.s10m .ab-insp'), ir = i.getBoundingClientRect(), ics = getComputedStyle(i);
    const bodies = [...document.querySelectorAll('.s10m .ab-stream .ab-log .ab-row .ab-body')].map((e) => e.getBoundingClientRect().width).sort((a, b) => a - b);
    const toggle = document.querySelector('.s10m .ab-bar .ab-ib[aria-controls=ab-insp]');
    return {
      board: r1(board),
      cols: getComputedStyle(appEl).gridTemplateColumns.split(' ').length,
      stream: r1(st.width),
      body: r1(bodies[bodies.length >> 1] ?? 0),
      floats: ics.position === 'absolute',
      open: i.classList.contains('open'),
      shown: ics.visibility === 'visible' && ir.right <= ar.right + 0.5 && ir.left >= ar.left - 0.5,
      insp: { l: r1(ir.left), r: r1(ir.right), w: r1(ir.width), right: r1(ar.right - ir.right), over: ir.left < st.right - 0.5 },
      toggle: toggle ? toggle.getAttribute('aria-expanded') : null,
      close: !!i.querySelector('.ab-x'),
      tab: i.querySelector('.ab-tab[data-selected]')?.textContent.trim() ?? null,
    };
  })()`);
}

function atLeast44(m, where) {
  const small = [];
  for (const [sel, els] of Object.entries(m)) for (const e of els) if (e.h < 44 - 0.5 || (CONTROLS[sel] && e.w < 44 - 0.5)) small.push({ sel, ...e });
  assert.deepEqual(small, [], `${where}: every control 44 under a finger: ${J(small)}`);
}

function wideBar(b, where) {
  // The pane's bar, the sidebar header's height (`--u-bar` and its rule, 45; #35548): the 44px pill fits it whole.
  assert.ok(b.h >= 45 && b.h <= 46, `${where}: the bar is the sidebar header's height and holds the 44px pill: ${J(b)}`);
  assert.deepEqual(b.out, [], `${where}: nothing spills from the bar: ${J(b)}`);
  assert.deepEqual(b.offLine, [], `${where}: one line, every control centred: ${J(b)}`);
  assert.ok(b.overflowX <= 0 && b.pageOverflowX <= 0, `${where}: no horizontal scroll: ${J(b)}`);
  // The pill centred in the bar, even room above and below (the bar is full-bleed by design: layout-lint's edge
  // clearance leaves what sits in a bar's box to the bar, `.u-bar, .ab-bar`).
  assert.ok(b.segRoom && b.segRoom[0] >= 0 && b.segRoom[1] >= 0 && Math.abs(b.segRoom[0] - b.segRoom[1]) <= 1, `${where}: even room above and below the pill: ${J(b)}`);
  assert.deepEqual(b.labels, ["Channel"], `${where}: the bar's buttons keep their words on a wide board: ${J(b)}`);
}

const rowOf = (words) => `(() => { const r = [...document.querySelectorAll('.s10m .ab-log .ab-row')].find(r => r.textContent.includes(${J(words)})); if (!r) return false; r.click(); return true; })()`;
const pickTree = (name) => `(() => { const e = [...document.querySelectorAll('.s10m .ab-li')].find(e => e.querySelector('.ab-nm')?.textContent.trim() === ${J(name)}); if (!e) return false; e.click(); return true; })()`;
const TASK = "Cursor pagination for board reads";
const escape = `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`;

/** The thread of a claimed task, picked from #dev/hub's stream: its Claimed block's actions and the label field. */
async function openTask(app) {
  await app.until(pickTree("#hub"), 10_000);
  await app.until(`document.querySelector('.s10m h1')?.textContent === '#dev/hub'`, 10_000);
  await app.until(rowOf(TASK), 10_000);
  await app.until(`document.querySelector('.s10m .ab-insp.open .ab-th')?.textContent === ${J(TASK)} && !!document.querySelector('.s10m .ab-insp .ab-acts .ab-btn') && !!document.querySelector('.s10m .ab-insp .ab-addl input')`, 10_000);
}

/** The New channel dialog's fields and buttons, opened from the bar and shut by Escape. */
async function dialog(app) {
  await app.run(`document.querySelector('.s10m .ab-new-ch').click()`);
  await app.until(`!!document.querySelector('.ab-dlg .ab-fld input')`, 10_000);
  const m = await controls(app);
  await app.run(`document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await app.until(`!document.querySelector('.ab-dlg .ab-fld input')`, 10_000);
  return Object.fromEntries(Object.entries(m).filter(([k]) => k.startsWith(".ab-dlg")));
}

/** Inspect on a board 860 to 959: the stream wide, the inspector a drawer shut until a pick, shut again by Close or Escape. */
async function floatingInspect(app, where) {
  let l = await inspectLayout(app);
  assert.ok(l.board >= 860 && l.board < 960, `${where}: a board 860 to 959: ${J(l)}`);
  assert.equal(l.cols, 2, `${where}: two columns, the tree and the stream: ${J(l)}`);
  assert.ok(l.stream >= 500, `${where}: the stream keeps a readable width: ${J(l)}`);
  assert.ok(l.body >= 280, `${where}: a message's words are not crushed: ${J(l)}`);
  assert.equal(l.floats, true, `${where}: the inspector floats: ${J(l)}`);
  assert.equal(l.open || l.shown, false, `${where}: nothing picked, no empty drawer over the stream: ${J(l)}`);
  assert.equal(l.toggle, "false", `${where}: the bar's Inspector button says it is shut: ${J(l)}`);

  // A task picked from the stream: the drawer opens over the stream's right, on its thread, with Close.
  await openTask(app);
  l = await inspectLayout(app);
  assert.ok(l.open && l.shown && l.floats && l.insp.over, `${where}: picked, the drawer shows over the stream: ${J(l)}`);
  assert.ok(l.insp.w <= 400.5 && Math.abs(l.insp.right - 8) <= 1, `${where}: 400 wide at most, 8 from the edge: ${J(l)}`);
  assert.equal(l.close, true, `${where}: the floating drawer has Close: ${J(l)}`);
  assert.equal(l.toggle, "true", J(l));
  const picked = await controls(app);

  // Escape shuts it, and the stream is the reader's again.
  await app.run(escape);
  await app.until(`!document.querySelector('.s10m .ab-insp.open')`, 5_000);
  l = await inspectLayout(app);
  assert.equal(l.shown, false, `${where}: Escape shuts the drawer: ${J(l)}`);

  // The bar's button opens it on Claimed (a lease's Release among its rows) and shuts it again; Escape from inside it
  // hands the keyboard back to the button.
  const toggle = `document.querySelector('.s10m .ab-bar .ab-ib[aria-controls=ab-insp]')`;
  await app.run(`${toggle}.click()`);
  await app.until(`!!document.querySelector('.s10m .ab-insp.open') && document.querySelectorAll('.s10m .ab-insp .ab-lt tbody tr').length > 0`, 10_000);
  l = await inspectLayout(app);
  assert.ok(l.shown && l.tab?.startsWith("Claimed") && l.toggle === "true", `${where}: opened from the bar, on Claimed: ${J(l)}`);
  const claimed = await controls(app);
  await app.run(`${toggle}.click()`);
  await app.until(`!document.querySelector('.s10m .ab-insp.open')`, 5_000);
  await app.run(`${toggle}.click()`);
  await app.until(`!!document.querySelector('.s10m .ab-insp.open')`, 5_000);
  await app.run(`document.querySelector('.s10m .ab-insp .ab-tab[data-selected]').focus()`);
  await app.run(escape);
  await app.until(`!document.querySelector('.s10m .ab-insp.open')`, 5_000);
  assert.equal(await app.run(`document.activeElement === ${toggle}`), true, `${where}: Escape hands the keyboard back to the Inspector button`);
  await app.run(`${toggle}.click()`);
  await app.until(`document.querySelectorAll('.s10m .ab-insp.open .ab-tlink').length > 0`, 10_000);
  // A task picked from Claimed: the same drawer, on its thread.
  await app.until(`(() => { const b = [...document.querySelectorAll('.s10m .ab-insp .ab-tlink')].find(b => b.textContent.trim() === ${J(TASK)}); if (!b) return false; b.click(); return true; })()`, 10_000);
  await app.until(`document.querySelector('.s10m .ab-insp.open .ab-th')?.textContent === ${J(TASK)}`, 10_000);
  await app.run(`document.querySelector('.s10m .ab-insp .ab-x').focus(); document.querySelector('.s10m .ab-insp .ab-x').click()`);
  await app.until(`!document.querySelector('.s10m .ab-insp.open')`, 5_000);
  l = await inspectLayout(app);
  assert.equal(l.shown, false, `${where}: Close shuts the drawer: ${J(l)}`);
  return { picked, claimed };
}

/** Inspect on a board 960 and over: docked, three columns, nothing to open or shut. */
async function dockedInspect(app, where) {
  const l = await inspectLayout(app);
  assert.ok(l.board >= 960, `${where}: ${J(l)}`);
  assert.equal(l.cols, 3, `${where}: three columns: ${J(l)}`);
  assert.ok(l.open && l.shown && !l.floats && !l.insp.over, `${where}: the inspector docked beside the stream: ${J(l)}`);
  assert.equal(l.toggle, null, `${where}: no Inspector button: ${J(l)}`);
  assert.equal(l.close, false, `${where}: no Close: ${J(l)}`);
  await app.until(`document.querySelectorAll('.s10m .ab-insp .ab-lt tbody tr').length > 0`, 10_000);
  const claimed = await controls(app);
  await openTask(app);
  const picked = await controls(app);
  return { picked, claimed };
}

/** The window resized (the board with it) to `width`x`height`: docked (960 and over) when `wide`, else floating. */
async function resize(app, width, height, wide) {
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false });
  await app.until(`(() => { const w = document.querySelector('.s10m')?.getBoundingClientRect().width ?? 0; return ${wide ? "w >= 960" : "w >= 860 && w < 960"}; })()`, 10_000);
  await settle(app);
}

/** Across 960 both ways (1194 to 1366 and back): a drawer opened from the bar docks, then comes back shut (its peek let
 *  go); a thread open docks with it and floats again still open, with Close. */
async function across960(app, where) {
  const toggle = `document.querySelector('.s10m .ab-bar .ab-ib[aria-controls=ab-insp]')`;
  await app.run(`${toggle}.click()`);
  await app.until(`!!document.querySelector('.s10m .ab-insp.open')`, 5_000);
  await resize(app, 1366, 1024, true);
  let l = await inspectLayout(app);
  assert.ok(l.cols === 3 && l.open && l.shown && !l.floats && l.toggle === null && !l.close, `${where}: opened from the bar, then wide: docked, no button, no Close: ${J(l)}`);
  await resize(app, 1194, 834, false);
  l = await inspectLayout(app);
  assert.ok(l.cols === 2 && l.floats && !l.open && !l.shown && l.toggle === "false", `${where}: narrow again, the bar's opening let go: the drawer shut: ${J(l)}`);

  await openTask(app);
  await resize(app, 1366, 1024, true);
  l = await inspectLayout(app);
  assert.ok(l.cols === 3 && l.open && l.shown && !l.floats && l.tab === "Thread" && !l.close, `${where}: a thread open, then wide: docked on it: ${J(l)}`);
  await resize(app, 1194, 834, false);
  l = await inspectLayout(app);
  assert.ok(l.cols === 2 && l.floats && l.open && l.shown && l.close && l.toggle === "true" && l.tab === "Thread", `${where}: narrow again: the thread still open, floating, with Close: ${J(l)}`);
  assert.equal(await app.run(`document.querySelector('.s10m .ab-insp .ab-th')?.textContent`), TASK);
  await app.run(escape);
  await app.until(`!document.querySelector('.s10m .ab-insp.open')`, 5_000);
}

/** A task picked from Claimed in a channel it is not in (its row nowhere in the stream to go back to): Escape, then
 *  Close, hand the keyboard to the bar's Inspector button rather than dropping it on the page. */
async function focusBack(app, where) {
  const toggle = `document.querySelector('.s10m .ab-bar .ab-ib[aria-controls=ab-insp]')`;
  const elsewhere = "Burst test: 50 agents at 10 msg/s for 5 min";
  await app.until(pickTree("#hub"), 10_000);
  await app.until(`document.querySelector('.s10m h1')?.textContent === '#dev/hub'`, 10_000);
  for (const how of ["Escape", "Close"]) {
    await app.run(`${toggle}.click()`);
    await app.until(`[...document.querySelectorAll('.s10m .ab-insp.open .ab-tlink')].some(b => b.textContent.trim() === ${J(elsewhere)})`, 10_000);
    await app.run(`(() => { const b = [...document.querySelectorAll('.s10m .ab-insp .ab-tlink')].find(b => b.textContent.trim() === ${J(elsewhere)}); b.focus(); b.click(); })()`);
    await app.until(`document.querySelector('.s10m .ab-insp.open .ab-th')?.textContent === ${J(elsewhere)}`, 10_000);
    assert.equal(await app.run(`[...document.querySelectorAll('.s10m .ab-log .ab-row')].some(r => r.textContent.includes(${J(elsewhere)}))`), false, `${where}: the task's row is not in #dev/hub's stream`);
    if (how === "Escape") {
      await app.run(`document.querySelector('.s10m .ab-insp .ab-tab[data-selected]').focus()`);
      await app.run(escape);
    } else {
      await app.run(`document.querySelector('.s10m .ab-insp .ab-x').focus(); document.querySelector('.s10m .ab-insp .ab-x').click()`);
    }
    await app.until(`!document.querySelector('.s10m .ab-insp.open')`, 5_000);
    await settle(app);
    assert.equal(await app.run(`document.activeElement === ${toggle}`), true, `${where}: ${how}: the keyboard back on the Inspector button, not ${await app.run(`document.activeElement?.outerHTML.slice(0, 120) ?? 'nothing'`)}`);
  }
}

/** The board mounted straight into Inspect (the layout remembered): what the drawer and the bar did on the way in. */
async function mountInspect(app) {
  const project = app.world.projects[0];
  await app.run(`(() => {
    localStorage.setItem('pill.board.layout', 'b');
    const seen = window.__mount = { opened: 0, slid: 0, toggle: 0, close: 0 };
    const look = (e) => {
      if (e.matches?.('.ab-insp') && e.classList.contains('open')) seen.opened++;
      if (e.querySelector?.('.ab-bar .ab-ib[aria-controls=ab-insp]') || e.matches?.('.ab-bar .ab-ib[aria-controls=ab-insp]')) seen.toggle++;
      if (e.querySelector?.('.ab-insp .ab-x') || e.matches?.('.ab-insp .ab-x')) seen.close++;
    };
    new MutationObserver((rs) => {
      for (const r of rs) {
        if (r.type === 'attributes' && r.target.matches?.('.ab-insp') && /(^|\\s)open(\\s|$)/.test(r.oldValue ?? '')) seen.opened++;
        if (r.type === 'attributes') look(r.target);
        for (const n of r.addedNodes ?? []) if (n.nodeType === 1) look(n);
      }
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true });
    document.addEventListener('transitionstart', (e) => { if (e.target.matches?.('.ab-insp')) seen.slid++; }, true);
    return true;
  })()`);
  await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "board" } })`);
  await app.until(`!!document.querySelector('.s10m.ab-b') && document.querySelectorAll('.s10m .ab-log .ab-row').length > 5`, 15_000);
  await new Promise((r) => setTimeout(r, 800));
  return app.run(`({ ...window.__mount, board: Math.round(document.querySelector('.s10m').getBoundingClientRect().width), open: document.querySelector('.s10m .ab-insp').classList.contains('open') })`);
}

for (const [width, height] of [[1194, 834], [1366, 1024]]) {
  test(`an iPad landscape ${width}x${height} by touch: the wide board's controls are 44, the bar holds them, Inspect fits`, async (t) => {
    const app = await openApp({ width, height, signal: t.signal });
    try {
      await byTouch(app);
      await openBoard(app);
      const where = `${width}x${height} touch`;
      wideBar(await bar(app), `${where} Stream`);
      atLeast44(await controls(app), `${where} Stream`);
      atLeast44(await dialog(app), `${where} New channel`);
      // Stream with a task open: its drawer (floating or docked) with Close, tabs, actions and the label field.
      await openTask(app);
      const stream = await controls(app);
      assert.ok(stream[".s10m .ab-x"] && stream[".s10m .ab-acts .ab-btn"] && stream[".s10m .ab-addl input"] && stream[".s10m .ab-tab"], J(stream));
      atLeast44(stream, `${where} Stream, a task open`);
      await app.run(escape);
      await app.until(`!document.querySelector('.s10m .ab-insp.open')`, 5_000);

      await app.run(pickTree("All channels"));
      await inspect(app);
      wideBar(await bar(app), `${where} Inspect`);
      const got = width === 1194 ? await floatingInspect(app, `${where} Inspect`) : await dockedInspect(app, `${where} Inspect`);
      assert.ok(got.claimed[".s10m .ab-mini"]?.length, `a lease's Release measured: ${J(got.claimed)}`);
      assert.ok(got.picked[".s10m .ab-acts .ab-btn"]?.length, `a task's actions measured: ${J(got.picked)}`);
      atLeast44(got.claimed, `${where} Inspect, Claimed`);
      atLeast44(got.picked, `${where} Inspect, a task open`);
      if (width === 1194) await across960(app, `${where} Inspect`);
    } finally {
      await app.close();
    }
  });
}

test("an iPad-sized window with a mouse, board 863: Inspect's stream keeps its width and the inspector is a drawer", async (t) => {
  const app = await openApp({ width: 1194, height: 834, hover: true, signal: t.signal });
  try {
    assert.equal(await app.run(`matchMedia('(any-hover: hover) and (pointer: fine)').matches`), true, "a mouse");
    await openBoard(app);
    await inspect(app);
    const got = await floatingInspect(app, "1194x834 mouse Inspect");
    // A mouse keeps the compact sizes in the drawer too.
    assert.deepEqual(got.picked[".s10m .ab-x"]?.map((e) => [e.w, e.h]), [[32, 32]], J(got.picked));
    assert.deepEqual([...new Set(got.claimed[".s10m .ab-mini"]?.map((e) => e.h))], [24], J(got.claimed));
    await focusBack(app, "1194x834 mouse Inspect");
  } finally {
    await app.close();
  }
});

test("Inspect remembered and the board opened straight into it: nothing drawn first and taken back, at 863 and 1041", async (t) => {
  for (const [width, height, floats] of [[1194, 834, true], [1366, 1024, false]]) {
    const app = await openApp({ width, height, hover: true, signal: t.signal });
    try {
      const m = await mountInspect(app);
      if (floats) {
        assert.ok(m.board >= 860 && m.board < 960, J(m));
        // The drawer never opened (then slid shut) on the way in; the bar's button is there, shut.
        assert.equal(m.opened, 0, `${width}: the floating drawer never drawn open on mount: ${J(m)}`);
        assert.equal(m.slid, 0, `${width}: no slide on mount: ${J(m)}`);
        assert.equal(m.open, false, J(m));
        assert.equal(await app.run(`document.querySelector('.s10m .ab-bar .ab-ib[aria-controls=ab-insp]')?.getAttribute('aria-expanded')`), "false");
      } else {
        assert.ok(m.board >= 960, J(m));
        // Docked: the floating drawer's button and Close never drawn, not even for a frame.
        assert.equal(m.toggle, 0, `${width}: no Inspector button ever drawn on a docked board: ${J(m)}`);
        assert.equal(m.close, 0, `${width}: no Close ever drawn on a docked board: ${J(m)}`);
        assert.equal(m.open, true, J(m));
      }
    } finally {
      await app.close();
    }
  }
});

test("a desktop with a mouse, 1440x900: every board control keeps its compact size and Inspect stays docked", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    assert.equal(await app.run(`matchMedia('(any-hover: hover) and (pointer: fine)').matches`), true, "a mouse");
    await openBoard(app);
    const compact = {
      ".s10m .ab-bar .ab-ib": [32, 32],
      ".s10m .ab-x": [32, 32],
      ".s10m .ab-mini": [null, 24],
      ".s10m .ab-bar .ab-btn": [null, 32],
      ".s10m .ab-seg>[data-slot=segmented-control-item]": [null, 26],
      ".s10m .ab-search input": [null, 32],
      ".s10m .ab-pick": [null, 32],
      ".s10m .ab-newp": [null, 32],
      ".s10m .ab-tab": [null, 32],
      ".s10m .ab-acts .ab-btn": [null, 30],
      ".s10m .ab-addl input": [null, 30],
      ".s10m .ab-addl .ab-btn": [null, 32],
      ".ab-dlg .ab-fld :is(input,select)": [null, 38],
      // the dialog's buttons: whatever a mouse had before, never the finger's 44
      ".ab-dlg .ab-btn": [null, "<44"],
    };
    const wrong = (e, [w, h]) => (h === "<44" ? e.h >= 44 - 0.5 : Math.abs(e.h - h) >= 0.5) || (w !== null && Math.abs(e.w - w) >= 0.5);
    const off = (m) => Object.entries(m).flatMap(([sel, els]) => els.filter((e) => wrong(e, compact[sel])).map((e) => ({ sel, ...e })));
    const b = await bar(app);
    assert.equal(b.h, 45, `the bar is the sidebar header's height, 45 (#35548): ${J(b)}`);
    const seen = new Set();
    const check = (m, where) => {
      for (const k of Object.keys(m)) seen.add(k);
      assert.deepEqual(off(m), [], `${where}: compact with a mouse: ${J(m)}`);
    };
    check(await controls(app), "Stream");
    check(await dialog(app), "New channel");
    await openTask(app);
    check(await controls(app), "Stream, a task open");
    await app.run(escape);
    await app.until(`!document.querySelector('.s10m .ab-insp.open')`, 5_000);
    await app.run(pickTree("All channels"));
    await inspect(app);
    const got = await dockedInspect(app, "1440x900 mouse Inspect");
    check(got.claimed, "Inspect, Claimed");
    check(got.picked, "Inspect, a task open");
    assert.deepEqual(Object.keys(compact).filter((k) => !seen.has(k)), [], "every control measured somewhere");
  } finally {
    await app.close();
  }
});

// ------------------------------------------------------- the stream, the inspector and the filter chips under a finger
//
// A wide board's stream under a finger (app.css's `@media (pointer:coarse){@container board (min-width:640px)}`): rows
// 44 tall, the time, the author and the replies each 44 each way in their columns. A row's labels, channel and Details
// are words there (Row.tsx `still`, Board.tsx `coarse`): a tap on them is the row's, opening its thread, so no small
// target sits in a row and no row triples to hold 44px pills. In the inspector (a drawer, a pane, a phone's sheet) each
// of them is a finger's target again, 44 each way, as Claimed's task titles and holders and a filter's chip are. A
// mouse keeps every compact size and every control.

const allChannels = pickTree("All channels");

/** Every control drawn in `root` and wholly in view (inside the window and the scroller holding it): its size, and
 *  whether a tap at its centre and at its tap area's four edges lands on it (nothing drawn over it). Inline #channel
 *  links in a message's words (`a.ab-chl`) are running text (WCAG 2.5.8), measured by the lint's exemption, not here. */
async function targetsIn(app, root) {
  await settle(app);
  // a drawer's slide at rest first: mid-slide, what sits at its right edge is still past the window
  await app.run(`Promise.all(document.getAnimations().filter((a) => a.playState === 'running' && a.effect && a.effect.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => null))).then(() => true)`);
  return app.run(`(() => {
    const r1 = (v) => Math.round(v * 10) / 10;
    const root = document.querySelector(${J(root)});
    if (!root) return null;
    const out = [];
    for (const e of root.querySelectorAll('a[href], button, input, select, [role=tab]')) {
      if (!e.getClientRects().length || e.closest('.sr') || e.matches('a.ab-chl')) continue;
      const cs = getComputedStyle(e);
      if (cs.visibility === 'hidden') continue;
      const r = e.getBoundingClientRect();
      const sc = e.closest('.ab-logw, .ab-ipane, .ab-ltw');
      const v = sc ? sc.getBoundingClientRect() : { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
      if (r.left < Math.max(0, v.left) - 0.5 || r.top < Math.max(0, v.top) - 0.5 || r.right > Math.min(innerWidth, v.right) + 0.5 || r.bottom > Math.min(innerHeight, v.bottom) + 0.5) continue;
      const cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2;
      const on = (x, y) => { const h = document.elementFromPoint(x, y); return !!h && (h === e || e.contains(h)); };
      const hw = Math.min(22, r.width / 2) - 1, hh = Math.min(22, r.height / 2) - 1;
      out.push({
        sel: e.tagName.toLowerCase() + [...e.classList].map((c) => '.' + c).join(''),
        t: (e.getAttribute('aria-label') || e.textContent).trim().slice(0, 24),
        w: r1(r.width), h: r1(r.height),
        hit: on(cx, cy) && on(cx - hw, cy) && on(cx + hw, cy) && on(cx, cy - hh) && on(cx, cy + hh),
      });
    }
    return out;
  })()`);
}

function fingerTargets(list, where, { need = [] } = {}) {
  assert.ok(list && list.length, `${where}: controls measured: ${J(list)}`);
  const small = list.filter((e) => e.w < 44 - 0.5 || e.h < 44 - 0.5);
  assert.deepEqual(small, [], `${where}: every control 44x44 under a finger: ${J(small)}`);
  const covered = list.filter((e) => !e.hit);
  assert.deepEqual(covered, [], `${where}: a tap anywhere on a control is its own: ${J(covered)}`);
  // `tag.class`: a control of that tag carrying that class among its own
  const is = (e, want) => { const [tag, cls] = want.split("."); const [t, ...c] = e.sel.split("."); return t === tag && c.includes(cls); };
  for (const sel of need) assert.ok(list.some((e) => is(e, sel)), `${where}: ${sel} measured: ${J(list.map((e) => e.sel))}`);
}

/** The stream's rows in view: their heights, what each row draws its labels, channel and Details as, and overflow. */
async function streamRows(app) {
  await settle(app);
  return app.run(`(() => {
    const log = document.querySelector('.s10m .ab-stream .ab-logw'), lr = log.getBoundingClientRect();
    const rows = [...log.querySelectorAll('.ab-log .ab-row')].filter((r) => { const b = r.getBoundingClientRect(); return b.top >= lr.top - 0.5 && b.bottom <= lr.bottom + 0.5; });
    const count = (sel) => log.querySelectorAll('.ab-log ' + sel).length;
    // the words' first line on the time's and the author's: the three share a baseline
    const offLine = rows.filter((r) => {
      const t = r.querySelector('.ab-ts time'), w = r.querySelector('.ab-who'), b = r.querySelector('.ab-body');
      if (!t || !w || !b) return false;
      const rng = document.createRange(); rng.selectNodeContents(b);
      const first = [...rng.getClientRects()].find((x) => x.height > 0);
      const mid = (x) => (x.top + x.bottom) / 2;
      return !first || Math.abs(mid(t.getBoundingClientRect()) - mid(first)) > 3 || Math.abs(mid(w.getBoundingClientRect()) - mid(t.getBoundingClientRect())) > 3;
    }).map((r) => r.dataset.seq);
    return {
      heights: rows.map((r) => Math.round(r.getBoundingClientRect().height * 10) / 10),
      buttons: { lbl: count('button.ab-lbl'), chn: count('a.ab-chn'), data: count('button.ab-data') },
      words: { lbl: count('span.ab-lbl'), chn: count('span.ab-chn'), data: count('span.ab-data') },
      offLine,
      overflowX: log.scrollWidth - log.clientWidth,
      pageOverflowX: document.documentElement.scrollWidth - innerWidth,
    };
  })()`);
}

/** A row with labels (not a reply) tapped on one of its labels: the seq it opened, and whether a filter came with it. */
const tapLabel = `(() => {
  const r = [...document.querySelectorAll('.s10m .ab-log .ab-row:not(.reply)')].find((r) => r.querySelector('.ab-lbl') && r.querySelector('.ab-rep'));
  if (!r) return null;
  r.querySelector('.ab-lbl').click();
  return Number(r.dataset.seq);
})()`;

/** The inspector's thread pane scrolled top, middle and bottom, its targets measured at each. */
async function inspectorTargets(app) {
  const all = [];
  for (const at of [0, 0.5, 1]) {
    await app.run(`(() => { const p = document.querySelector('.s10m .ab-insp .ab-ipane[data-selected]'); p.scrollTop = (p.scrollHeight - p.clientHeight) * ${at}; return true; })()`);
    all.push(...(await targetsIn(app, ".s10m .ab-insp.open")));
  }
  return all;
}

for (const [width, height] of [[1194, 834], [1366, 1024]]) {
  test(`an iPad landscape ${width}x${height} by touch: stream rows 44 with 44 targets, a row's labels its tap, the inspector's and the chips' targets 44`, async (t) => {
    const app = await openApp({ width, height, signal: t.signal });
    try {
      await byTouch(app);
      await openBoard(app);
      const where = `${width}x${height} touch`;
      await app.until(allChannels, 10_000);
      await app.until(`!!document.querySelector('.s10m .ab-log .ab-row .ab-chn')`, 10_000);

      // The stream: rows 44 at the least, one line in, every control in them 44x44, its labels, channel and Details words.
      const s = await streamRows(app);
      assert.ok(s.heights.length > 5, J(s));
      assert.deepEqual(s.heights.filter((h) => h < 44 - 0.5), [], `${where}: rows 44 at the least: ${J(s)}`);
      assert.ok(s.heights.filter((h) => Math.abs(h - 44) <= 0.5).length >= 3, `${where}: a one-line row is 44, no taller: ${J(s)}`);
      assert.deepEqual(s.buttons, { lbl: 0, chn: 0, data: 0 }, `${where}: no label, channel or Details control in a row: ${J(s)}`);
      assert.ok(s.words.lbl > 0 && s.words.chn > 0 && s.words.data > 0, `${where}: labels, channels and Details drawn as words: ${J(s)}`);
      assert.deepEqual(s.offLine, [], `${where}: time, author and words on one line: ${J(s)}`);
      assert.ok(s.overflowX <= 0 && s.pageOverflowX <= 0, J(s));
      fingerTargets(await targetsIn(app, ".s10m .ab-stream .ab-logw"), `${where} Stream`, { need: ["a.ab-who"] });
      assert.ok((await targetsIn(app, ".s10m .ab-stream .ab-logw")).some((e) => e.sel === "a" && /^\d/.test(e.t)), `${where}: a row's time measured`);

      // A tap on a row's label opens its thread and filters nothing.
      const seq = await app.run(tapLabel);
      assert.ok(seq, "a row with labels and replies");
      await app.until(`!!document.querySelector('.s10m .ab-insp.open .ab-meta .ab-chn') && document.querySelector('.s10m .ab-log .ab-row.sel')?.dataset.seq === ${J(String(seq))}`, 10_000);
      assert.equal(await app.run(`document.querySelectorAll('.s10m .ab-chips .ab-chip').length`), 0, `${where}: tapping a label in a row filters nothing`);

      // The thread's drawer (or the docked pane): its labels, channel, Copy link, author, times and Details each 44x44.
      fingerTargets(await inspectorTargets(app), `${where} Stream, a thread open`, { need: ["button.ab-lbl", "a.ab-chn", "button.ab-rep", "a.ab-who", "button.ab-x"] });

      // One of its labels pressed: the filter's chip beside search, 44x44.
      await app.run(`document.querySelector('.s10m .ab-insp.open .ab-blk button.ab-lbl').click()`);
      await app.run(escape);
      await app.until(`!!document.querySelector('.s10m .ab-chips .ab-chip') && !document.querySelector('.s10m .ab-insp.open')`, 10_000);
      fingerTargets(await targetsIn(app, ".s10m .ab-chips"), `${where} filter chips`, { need: ["button.ab-chip"] });
      // filtered to a label's threads: their roots, with their replies' counts
      fingerTargets(await targetsIn(app, ".s10m .ab-stream .ab-logw"), `${where} Stream, filtered`, { need: ["a.ab-who", "button.ab-rep"] });
      assert.ok((await bar(app)).pageOverflowX <= 0);
      await app.run(`document.querySelector('.s10m .ab-chips .ab-chip').click()`);
      await app.until(`!document.querySelector('.s10m .ab-chips .ab-chip')`, 5_000);

      // A task's thread: its data's Details in the drawer too.
      await openTask(app);
      fingerTargets(await inspectorTargets(app), `${where} a task open`, { need: ["button.ab-lbl", "button.ab-rep", "a.ab-who", "button.ab-data"] });
      await app.run(escape);
      await app.until(`!document.querySelector('.s10m .ab-insp.open')`, 5_000);

      // Inspect: Claimed's task titles, holders and Release; Schedules' holders and Cancel.
      await app.run(allChannels);
      await inspect(app);
      if (width === 1194) await app.run(`document.querySelector('.s10m .ab-bar .ab-ib[aria-controls=ab-insp]').click()`);
      await app.until(`document.querySelectorAll('.s10m .ab-insp.open .ab-tlink').length > 0`, 10_000);
      fingerTargets(await targetsIn(app, ".s10m .ab-insp.open"), `${where} Inspect, Claimed`, { need: ["button.ab-tlink", "a.ab-who", "button.ab-mini"] });
      // Schedules' rows by an agent (its link) with Cancel, however long the run has taken: the demo's fire 20 and 60
      // minutes in, so one is set on the hub first if none is live.
      ensureLiveSchedule(app.hub, app.world.projects[0]);
      await app.run(`[...document.querySelectorAll('.s10m .ab-insp .ab-tab')].find((t) => t.textContent.trim().startsWith('Schedules')).click()`);
      await app.until(`document.querySelectorAll('.s10m .ab-insp .ab-ipane[data-selected] .ab-lt tbody tr').length > 0`, 10_000);
      fingerTargets(await targetsIn(app, ".s10m .ab-insp.open"), `${where} Inspect, Schedules`, { need: ["a.ab-who", "button.ab-mini"] });
    } finally {
      await app.close();
    }
  });
}

/** The inspector's rows, each author drawn as the hub's or a member's name (`Author`'s fallback, `span.ab-who.sys` or
 *  `.mem`: words, not a link) and measured against its time's link: where each one's words sit on the line. The seed's
 *  posts are all agents' (a member never posts), so a row's handle is swapped for that span in place, its classes the
 *  ones Row.tsx gives it. */
async function authorsOnTimeLine(app) {
  await settle(app);
  await app.run(`(() => {
    let i = 0;
    for (const a of document.querySelectorAll('.s10m .ab-insp.open .ab-row a.ab-who')) {
      const s = document.createElement('span');
      s.className = 'ab-who ' + (i++ % 2 ? 'mem' : 'sys');
      s.textContent = a.textContent;
      a.replaceWith(s);
    }
    return true;
  })()`);
  await settle(app);
  return app.run(`(() => {
    const r1 = (v) => Math.round(v * 10) / 10;
    // the first line of an element's words
    const line = (e) => { const g = document.createRange(); g.selectNodeContents(e); return [...g.getClientRects()].find((x) => x.height > 0) ?? null; };
    const mid = (x) => (x.top + x.bottom) / 2;
    return [...document.querySelectorAll('.s10m .ab-insp.open .ab-row')].map((r) => {
      const a = r.querySelector('.ab-ts a'), w = r.querySelector(':scope > span.ab-who');
      if (!a || !w) return null;
      const ta = line(a), tw = line(w);
      return { seq: r.dataset.seq, root: r.classList.contains('root'), kind: w.classList.contains('mem') ? 'mem' : 'sys', time: ta && r1(mid(ta)), who: tw && r1(mid(tw)), off: ta && tw ? r1(Math.abs(mid(ta) - mid(tw))) : null };
    }).filter(Boolean);
  })()`);
}

test("an iPad landscape 1194x834 by touch: the hub's and a member's names sit on their time's line in the inspector's rows", async (t) => {
  const app = await openApp({ width: 1194, height: 834, signal: t.signal });
  try {
    await byTouch(app);
    await openBoard(app);
    // A message's own thread (#dev/hub's reminder): its root row, time and author on one line atop its words.
    await app.until(pickTree("#hub"), 10_000);
    await app.until(`document.querySelector('.s10m h1')?.textContent === '#dev/hub'`, 10_000);
    await app.until(rowOf("Reminder for the reaper"), 10_000);
    await app.until(`!!document.querySelector('.s10m .ab-insp.open .ab-rows .ab-row.root')`, 10_000);
    const root = await authorsOnTimeLine(app);
    assert.ok(root.some((r) => r.root), `the root row measured: ${J(root)}`);
    assert.deepEqual(root.filter((r) => r.off === null || r.off > 3), [], `a root row's author on its time's line: ${J(root)}`);
    await app.run(escape);
    await app.until(`!document.querySelector('.s10m .ab-insp.open')`, 5_000);

    // A task's thread: its replies, each time in the first column and its author beside it.
    await openTask(app);
    const replies = await authorsOnTimeLine(app);
    assert.ok(replies.filter((r) => !r.root).length >= 2, `replies measured: ${J(replies)}`);
    assert.ok(replies.some((r) => r.kind === "sys") && replies.some((r) => r.kind === "mem"), J(replies));
    assert.deepEqual(replies.filter((r) => r.off === null || r.off > 3), [], `a reply's author on its time's line: ${J(replies)}`);
  } finally {
    await app.close();
  }
});

// A narrow board under a finger (UX-03): a phone's, and an iPad's upright beside the sidebar (the board ~550 wide).
// A row is a 44 line (its author a 44 target at its start, its replies a 44 square at its end) over its words; its
// channel, labels, Details and the #channel in its words are words. No two targets touch.
for (const [width, height, where] of [[390, 844, "a phone"], [834, 1194, "an iPad upright"]]) {
  test(`${where} by touch, ${width}x${height}: a narrow board's rows have 44x44 author and replies, nothing else to press; the thread's sheet 44x44`, async (t) => {
    const app = await openApp({ width, height, signal: t.signal });
    try {
      await byTouch(app);
      const project = app.world.projects[0];
      await app.run(`localStorage.removeItem('pill.board.layout')`);
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "board" } })`);
      await app.until(`document.querySelectorAll('.s10m .ab-log .ab-row').length > 5`, 15_000);
      // A row with replies brought into view, so its replies are measured with the authors around it.
      // (Its rows are taller under a finger, so the virtual list may hold none with replies until scrolled back to one.)
      assert.ok(await app.run(`(async () => { const w = document.querySelector('.s10m .ab-stream .ab-logw'); for (let i = 0; i < 80; i++) { const r = [...document.querySelectorAll('.s10m .ab-log .ab-row')].find((r) => r.querySelector('.ab-rep')); if (r) { r.scrollIntoView({ block: 'center' }); await new Promise((d) => setTimeout(d, 200)); return true; } if (!w || w.scrollTop <= 0) return false; w.scrollTop -= 300; await new Promise((d) => setTimeout(d, 120)); } return false; })()`), "a row with replies, scrolled to");
      const board = await app.run(`Math.round(document.querySelector('.s10m').getBoundingClientRect().width)`);
      assert.ok(board < 640, `a narrow board: ${board}`);
      const rows = await app.run(`(() => {
        const rs = [...document.querySelectorAll('.s10m .ab-stream .ab-log .ab-row')].slice(0, 12);
        return { display: [...new Set(rs.map((r) => getComputedStyle(r).display))], controls: document.querySelectorAll('.s10m .ab-log :is(button.ab-lbl, a.ab-chn, button.ab-data, a.ab-chl)').length, chl: document.querySelectorAll('.s10m .ab-log span.ab-chl').length, overflowX: document.documentElement.scrollWidth - innerWidth };
      })()`);
      assert.deepEqual(rows.display, ["grid"], `a row is a line over its words: ${J(rows)}`);
      assert.equal(rows.controls, 0, `labels, channels, Details and #channels are words: ${J(rows)}`);
      assert.ok(rows.overflowX <= 0, J(rows));
      fingerTargets(await targetsIn(app, ".s10m .ab-stream .ab-log"), `${width}x${height} the stream`, { need: ["a.ab-who", "button.ab-rep"] });
      // No two targets in the stream overlap.
      const overlaps = await app.run(`(() => {
        const es = [...document.querySelectorAll('.s10m .ab-stream .ab-log :is(a[href], button)')].filter((e) => e.getClientRects().length).map((e) => [e, e.getBoundingClientRect()]);
        const out = [];
        for (let i = 0; i < es.length; i++) for (let j = i + 1; j < es.length; j++) {
          const [a, ra] = es[i], [b, rb] = es[j];
          if (a.contains(b) || b.contains(a)) continue;
          const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left), h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
          if (w > 0.5 && h > 0.5) out.push([a.className, b.className]);
        }
        return out;
      })()`);
      assert.deepEqual(overlaps, [], `no two targets overlap: ${J(overlaps)}`);
      assert.ok(await app.run(tapLabel), "a row with labels and replies");
      await app.until(`!!document.querySelector('.s10m .ab-insp.open .ab-meta .ab-chn')`, 10_000);
      fingerTargets(await inspectorTargets(app), `${width}x${height} the thread's sheet`, { need: ["button.ab-lbl", "a.ab-chn", "button.ab-rep"] });
    } finally {
      await app.close();
    }
  });
}

test("a desktop with a mouse, 1440x900: the stream's labels, channels and Details stay controls at their compact sizes", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    assert.equal(await app.run(`matchMedia('(any-hover: hover) and (pointer: fine)').matches`), true, "a mouse");
    await openBoard(app);
    await app.until(allChannels, 10_000);
    await app.until(`!!document.querySelector('.s10m .ab-log .ab-row a.ab-chn')`, 10_000);
    const s = await streamRows(app);
    assert.ok(s.buttons.lbl > 0 && s.buttons.chn > 0 && s.buttons.data > 0, `controls with a mouse: ${J(s)}`);
    assert.deepEqual(s.words, { lbl: 0, chn: 0, data: 0 }, J(s));
    assert.ok(s.heights.filter((h) => h < 30).length >= 3, `a one-line row stays compact: ${J(s)}`);
    const sizes = await app.run(`(() => {
      const h = (sel) => [...new Set([...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length).map((e) => Math.round(e.getBoundingClientRect().height)))];
      return { lbl: h('.s10m .ab-log button.ab-lbl'), rep: h('.s10m .ab-log .ab-rep'), data: h('.s10m .ab-log button.ab-data') };
    })()`);
    assert.deepEqual(sizes, { lbl: [20], rep: [21], data: [20] }, J(sizes));
    // A label pressed in a row filters by it (its chip compact); its thread's pane keeps the compact sizes too.
    await app.run(`document.querySelector('.s10m .ab-log .ab-row button.ab-lbl').click()`);
    await app.until(`!!document.querySelector('.s10m .ab-chips .ab-chip')`, 10_000);
    assert.equal(await app.run(`Math.round(document.querySelector('.s10m .ab-chips .ab-chip').getBoundingClientRect().height)`), 26);
    await app.run(`document.querySelector('.s10m .ab-chips .ab-chip').click()`);
    await app.until(`!document.querySelector('.s10m .ab-chips .ab-chip')`, 5_000);
    await openTask(app);
    const insp = await app.run(`(() => {
      const h = (sel) => [...new Set([...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length).map((e) => Math.round(e.getBoundingClientRect().height)))];
      return { lbl: h('.s10m .ab-insp.open button.ab-lbl'), copy: h('.s10m .ab-insp.open .ab-meta .ab-rep'), data: h('.s10m .ab-insp.open button.ab-data') };
    })()`);
    assert.deepEqual(insp, { lbl: [20], copy: [21], data: [20] }, J(insp));
  } finally {
    await app.close();
  }
});

test("a pointer that changes under a live board (a finger, then none): a row's labels turn from words to controls", async (t) => {
  const app = await openApp({ width: 1194, height: 834, signal: t.signal });
  try {
    await byTouch(app);
    await openBoard(app);
    await app.until(`document.querySelectorAll('.s10m .ab-log span.ab-lbl').length > 0 && document.querySelectorAll('.s10m .ab-log button.ab-lbl').length === 0`, 10_000);
    // Touch off: no coarse pointer any more (Chrome then reads none, or the launch flags' mouse), and no reload.
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    assert.equal(await app.run(`matchMedia('(pointer: coarse)').matches`), false, "no finger now");
    await app.until(`document.querySelectorAll('.s10m .ab-log button.ab-lbl').length > 0 && document.querySelectorAll('.s10m .ab-log span.ab-lbl').length === 0`, 5_000);
  } finally {
    await app.close();
  }
});

// The handles' hues: none orange (the logo's alone; layout-lint's band is 8 to 50 degrees at a saturation of .45 and
// a lightness of .22 to .82), and every one at least 4.5:1 on every surface a handle sits on, Ink's and Paper's.
test("every handle hue is outside the orange band and AA on the board's ground, surface, raised and hover tones", async () => {
  const { readFileSync } = await import("node:fs");
  const css = (f) => readFileSync(new URL(`../src/design/${f}`, import.meta.url), "utf8");
  const app = css("app.css"), tokens = css("board9c.css");
  const tok = (name) => tokens.match(new RegExp(`--${name}:(#[0-9A-Fa-f]{6})`))?.[1];
  const hues = (mode) => Object.fromEntries([...app.match(new RegExp(`\\.scr\\[data-mode=${mode}\\]\\{(--u0[^}]*)\\}`))[1].matchAll(/--(u\d):(#[0-9A-Fa-f]{6})/g)].map((m) => [m[1], m[2]]));
  const ink = app.match(/\.s10m\{--ab-surface:var\(--pd-ink-2\);--ab-raised:var\(--pd-ink-3\);--ab-hover:(#[0-9A-Fa-f]{6})/);
  const paper = app.match(/\.scr\[data-mode=paper\] \.s10m\{--ab-surface:var\(--pd-paper-2\);--ab-raised:(#[0-9A-Fa-f]{6});--ab-hover:(#[0-9A-Fa-f]{6})/);
  assert.ok(ink && paper, "the board's surfaces read from app.css");
  const surfaces = { ink: [tok("pd-ink"), tok("pd-ink-2"), tok("pd-ink-3"), ink[1]], paper: [tok("pd-paper"), tok("pd-paper-2"), paper[1], paper[2]] };
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const lum = (h) => { const [r, g, b] = rgb(h).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const hsl = (h) => {
    const [r, g, b] = rgb(h), mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
    if (!d) return { h: 0, s: 0, l };
    const s = d / (1 - Math.abs(2 * l - 1));
    const hh = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return { h: (hh * 60 + 360) % 360, s, l };
  };
  const orange = (h) => { const c = hsl(h); return c.h >= 8 && c.h <= 50 && c.s >= 0.45 && c.l >= 0.22 && c.l <= 0.82; };
  for (const mode of ["ink", "paper"]) {
    const u = hues(mode);
    assert.equal(Object.keys(u).length, 10, J(u));
    assert.ok(surfaces[mode].every(Boolean), J(surfaces));
    assert.deepEqual(Object.entries(u).filter(([, c]) => orange(c)), [], `${mode}: no orange handle hue`);
    // every hue AA on every surface (a picked row's ground in the stream is the raised tone)
    for (const k of Object.keys(u)) {
      const low = surfaces[mode].map((s) => [s, Math.round(ratio(u[k], s) * 100) / 100]).filter(([, r]) => r < 4.5);
      assert.deepEqual(low, [], `${mode} ${k} ${u[k]}: 4.5:1 on every surface`);
    }
    assert.notEqual(u.u1, u.u2);
  }
});
