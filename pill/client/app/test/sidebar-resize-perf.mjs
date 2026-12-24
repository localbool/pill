// What a drag of the sidebar's edge costs the page, frame by frame (waves/active #30331): Chrome's own style and layout
// time (`Performance.getMetrics`) for the press, every move drawn, and the release, on Home, on a full-width screen
// (Needs you) and on a thread, then of the divider between two threads side by side. A real mouse over the debugging
// protocol, so the same run measures any build: the one before the change (`--dist`) and the one after.
//
//   CHROME=… node test/sidebar-resize-perf.mjs [--dist <built app>] [--realistic] [--label <name>] [--out <file.json>]
//
// `measure(app)` is what sidebar-resize-smooth.test.mjs holds the drag to.

import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const J = JSON.stringify;
const FRAMES = `new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`;
/** Resolves once the page's element count and the column's width have held for two frames running (or after ~2s). */
const STILL = `new Promise((done) => {
  let last = "", same = 0, n = 0;
  const look = () => {
    const now = document.getElementsByTagName("*").length + ":" + Math.round(document.querySelector(".app.r27 > .col")?.getBoundingClientRect().width ?? -1);
    same = now === last ? same + 1 : 0;
    last = now;
    if (same >= 2 || ++n > 120) return done(same >= 2);
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
})`;
const pct = (xs, p) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};
const r2 = (x) => Math.round(x * 100) / 100;

async function metrics(app) {
  const { metrics: m } = await app.send("Performance.getMetrics", {});
  return Object.fromEntries(m.map((x) => [x.name, x.value]));
}

/** Style, layout and script time (ms) spent from `act` until two frames after it. */
async function cost(app, act) {
  const a = await metrics(app);
  await act();
  await app.run(FRAMES);
  const b = await metrics(app);
  const d = (k) => ((b[k] ?? 0) - (a[k] ?? 0)) * 1000;
  return { style: d("RecalcStyleDuration"), layout: d("LayoutDuration"), script: d("ScriptDuration"), recalcs: (b.RecalcStyleCount ?? 0) - (a.RecalcStyleCount ?? 0) };
}

const mouse = (app, type, x, y, buttons = 0) => app.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" && !buttons ? "none" : "left", buttons, clickCount: type === "mouseMoved" ? 0 : 1 });

/** The two edges dragged: each with what it widens, the column or the first of two panes. */
const SIDEBAR = { edge: ".app.r27 > .sb-split", col: ".app.r27 > .col" };
const DIVIDER = { edge: ".app.r27 > .sp-div", col: ".app.r27 > .th.pane[data-split-role=primary]" };

/** One drag of an edge (the open column's, if none is named): pressed, `moves` moves out and back, let go where it began. */
export async function dragCost(app, { moves = 24, step = 6, edge = SIDEBAR.edge, col = SIDEBAR.col } = {}) {
  const at = await app.run(`(() => { const r = document.querySelector(${J(edge)}).getBoundingClientRect(); return [r.left + r.width / 2, 300]; })()`);
  const [x, y] = at;
  await mouse(app, "mouseMoved", x, y);
  await app.run(FRAMES);
  const down = await cost(app, () => mouse(app, "mousePressed", x, y, 1));
  const frames = [];
  const COL_W = `Math.round(document.querySelector(${J(col)})?.getBoundingClientRect().width ?? 0)`;
  const colStart = await app.run(COL_W);
  let colPeak = colStart;
  let cx = x;
  for (let i = 1; i <= moves; i++) {
    cx += i <= moves / 2 ? step : -step;
    frames.push(await cost(app, () => mouse(app, "mouseMoved", cx, y, 1)));
    if (i === moves / 2) colPeak = await app.run(COL_W);
  }
  const up = await cost(app, () => mouse(app, "mouseReleased", cx, y));
  const frame = frames.map((f) => f.style + f.layout);
  return {
    downMs: r2(down.style + down.layout),
    upMs: r2(up.style + up.layout),
    p50: r2(pct(frame, 50)),
    p95: r2(pct(frame, 95)),
    max: r2(Math.max(...frame)),
    over16: frame.filter((f) => f > 16).length,
    styleP50: r2(pct(frames.map((f) => f.style), 50)),
    layoutP50: r2(pct(frames.map((f) => f.layout), 50)),
    scriptP50: r2(pct(frames.map((f) => f.script), 50)),
    // Style passes a move, whatever the machine's speed: a pane read after another was written adds one.
    recalcsP50: pct(frames.map((f) => f.recalcs), 50),
    frames: frames.length,
    // The drag measured did move the column, or the first pane (a drag that never reached the edge costs nothing and proves nothing).
    colStart,
    colPeak,
    colEnd: await app.run(COL_W),
  };
}

/**
 * What the shield's two ways cost on this screen, alone: a fixed layer added and taken away beside the main pane, and
 * one always there shown and hidden by an attribute (dragShield.tsx). For the record; nothing is held to them.
 */
export async function shieldProbes(app) {
  const ADD = `(() => { const a = document.querySelector('.app.r27'); const d = document.createElement('div'); d.className = 'probe-layer'; d.style.cssText = 'position:fixed;inset:0;z-index:9997;pointer-events:none'; a.insertBefore(d, a.querySelector(':scope > :is(.main,.th)')); window.__probe = d; return true; })()`;
  const DROP = `(window.__probe?.remove(), true)`;
  const SHOW = `(document.querySelector('.sb-shield')?.setAttribute('data-on', ''), true)`;
  const HIDE = `(document.querySelector('.sb-shield')?.removeAttribute('data-on'), true)`;
  const ms = (c) => r2(c.style + c.layout);
  return {
    addMs: ms(await cost(app, () => app.run(ADD))),
    removeMs: ms(await cost(app, () => app.run(DROP))),
    showMs: ms(await cost(app, () => app.run(SHOW))),
    hideMs: ms(await cost(app, () => app.run(HIDE))),
  };
}

/**
 * The divider's drag, on a thread already open with a second one put beside it, then one pane again with the share as it
 * was. Two drags: one between two steps (`data-pw`), what nearly every move of a divider is, and `crossing`, one that
 * takes both panes over steps and back. `steps` counts the marks each pane was given on the way.
 */
async function measureSplit(app) {
  const PANES = `[...document.querySelectorAll('.app.r27.sp-on > .th.pane')]`;
  const other = await app.run(`(${J(app.world.threads)}).find((id) => !location.hash.includes(id)) ?? null`);
  if (!other) throw new Error("no second thread to open beside");
  const was = await app.run(`__pill.split.state().ratio`);
  const counted = async (opts) => {
    await app.run(`(() => { const n = { primary: 0, secondary: 0 }; const mo = new MutationObserver((rs) => { for (const r of rs) n[r.target.dataset.splitRole]++; }); for (const p of ${PANES}) mo.observe(p, { attributes: true, attributeFilter: ["data-pw"] }); window.__steps = { n, mo }; return true; })()`);
    const drag = await dragCost(app, { ...DIVIDER, ...opts });
    return { ...drag, steps: await app.run(`(() => { const { n, mo } = window.__steps; mo.disconnect(); delete window.__steps; return n; })()`) };
  };
  try {
    // Asked again until it opens: the split takes its primary once the first pane is bound (shell/splitPane.ts).
    await app.until(`${PANES}.length === 2 || (__pill.split.open(${J(other)}), false)`, 20_000);
    // Even panes at 1440: about 549px each, 28px and more from any step.
    await app.run(`(__pill.split.ratio(0.5), true)`);
    if (!(await app.run(STILL))) throw new Error("never settled: its elements or the column still changing after ~2s");
    const dom = await app.run(`document.getElementsByTagName('*').length`);
    await dragCost(app, { ...DIVIDER, moves: 6, step: 2 });
    return { dom, ...(await counted({ step: 2 })), crossing: await counted({ step: 12 }) };
  } finally {
    await app.run(`(__pill.split.state().shown && __pill.split.close(), __pill.split.ratio(${J(was)}), true)`);
  }
}

/**
 * The sidebar's edge dragged on Home, on Needs you (a full-width screen) and on the first thread in the sidebar, then the
 * divider with a second thread beside that one (`split`).
 */
export async function measure(app) {
  await app.send("Performance.enable", { timeDomain: "threadTicks" }).catch(() => app.send("Performance.enable", {}));
  const out = {};
  // A thread opened from its row in the sidebar, as a person opens it (its project with it).
  const OPEN_THREAD = `(() => { const r = document.querySelector('.col li.trw[data-thread-id] .row'); if (!r) return false; r.click(); return true; })()`;
  const screens = [
    // Home is a pane of threads (`.th.home-th`), not `.main`: named so, or it was never measured at all.
    ["home", `(__pill.go({ project: null, screen: { kind: "none" } }), true)`, ".th.home-th"],
    ["needs", `(__pill.go({ project: null, screen: { kind: "needs" } }), true)`, ".main"],
    ["thread", OPEN_THREAD, ".th"],
  ];
  // A screen that never opens is a failure, not a skip: a measure of two screens must never pass as one of three.
  const missed = [];
  for (const [name, open, pane] of screens) {
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
    if (!(await app.run(open))) {
      missed.push(`${name} (nothing to open)`);
      continue;
    }
    const shown = await app
      .until(`!!document.querySelector('.app.r27 > .sb-split') && !!document.querySelector('.app.r27 > ${pane}')`, 20_000)
      .then(() => true)
      .catch(() => false);
    if (!shown) {
      missed.push(`${name} (never showed ${pane} beside the edge)`);
      continue;
    }
    // Settled: the page's element count and the column's width the same over two frames running (a busy runner can
    // still be drawing the screen at any fixed wait).
    if (!(await app.run(STILL))) {
      missed.push(`${name} (never settled: its elements or the column still changing after ~2s)`);
      continue;
    }
    const dom = await app.run(`document.getElementsByTagName('*').length`);
    // One drag to warm the page, then the one measured.
    await dragCost(app, { moves: 6 });
    out[name] = { dom, ...(await dragCost(app)), probes: await shieldProbes(app) };
  }
  if (out.thread) {
    const split = await measureSplit(app).catch((e) => void missed.push(`split (${e.message})`));
    if (split) out.split = split;
  }
  if (missed.length) throw new Error(`sidebar-resize-perf: not measured: ${missed.join(", ")}`);
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (k) => {
    const i = args.indexOf(k);
    return i >= 0 ? args[i + 1] : "";
  };
  const { openApp } = await import("./browser.mjs");
  const dist = opt("--dist") ? resolve(opt("--dist")) : "";
  const app = await openApp({ width: 1440, height: 900, hover: true, realistic: args.includes("--realistic"), dist });
  try {
    const result = { label: opt("--label") || (dist ? dist : "head"), realistic: args.includes("--realistic"), ...(await measure(app)) };
    console.log(J(result));
    if (opt("--out")) writeFileSync(resolve(opt("--out")), J(result, null, 1));
  } finally {
    await app.close();
  }
}
