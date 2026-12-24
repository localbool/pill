// What a drag of a file panel's edge (`.dlp-grip`) costs a frame beside a thread, with a spreadsheet open in the panel
// (itm_01MAAJN9XPYPKJ6D4Q9CAQK13V; split from the sidebar resize ablation, waves/active #38683). The app as a person
// meets it (demo/run.mjs: a real hub, a stand-in node, the built app, the realistic seed), the seeded workbook
// ("Q4 budget.xlsx", deliverables-seed.mjs) opened beside its thread from its card, at Desktop 1440x900 (mouse) and
// iPad Pro 1376x1032 (touch), in Chromium and WebKit.
//
// Each frame of a drag is driven from the page (one pointermove a frame, as a 60/120Hz pointer is coalesced) and split:
//   script  the app's own frame callback (the move drawn: the width written)
//   style   a forced style recalc right after it
//   layout  a forced layout right after that
//   post    from there to the first task after the frame (ResizeObserver callbacks, what they lay out again, paint)
//   cost    script + style + layout + post: the main thread's whole frame
// plus the DOM mutations a frame, ResizeObserver calls and time, the press's and the release's cost, and a real
// (Playwright) mouse drag's rAF intervals. Each ablation (a sheet or a script over the shipped app, never a rebuild) is
// a fresh load, read against the same page's base.
//
//   PLAYWRIGHT_DIR=<folder with node_modules/playwright> node test/webkit-qa/file-panel-resize-perf.mjs \
//     --out <file.json> [--label before] [--dist <built app>] [--engines webkit,chromium] [--views desktop,ipad] \
//     [--only base,hide-grid,...] [--repeat 2]
//
// Needs a built app (dist/, or --dist) and the hub and stand-in node in pill/target/release (perf-boat.sh-style job).

import { spawn, execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, "../..");
const HUB = resolve(APP, "../../target/release/pill-hub");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const OUT = resolve(arg("out", join(tmpdir(), "file-panel-resize.json")));
const LABEL = arg("label", "run");
const DIST = arg("dist", "");
const ENGINES = arg("engines", "chromium,webkit").split(",").filter(Boolean);
const VIEW_IDS = arg("views", "desktop,ipad").split(",").filter(Boolean);
const ONLY = (arg("only", "") ?? "").split(",").filter(Boolean);
const MOVES = Number(arg("moves", "24"));
const STEP = Number(arg("step", "6"));
const REPEAT = Number(arg("repeat", "2"));
const NO_REAL = process.argv.includes("--no-real");
const GRIPS = arg("grips", "panel").split(",").filter(Boolean);
const RELEASE_OUT = process.argv.includes("--release-out");
const REAL_WITH = (arg("real-with", "") ?? "").split(",").filter(Boolean);
const TRACE = process.argv.includes("--trace");
const SHAPE_ON = process.argv.includes("--shape");
const PROBE_ON = process.argv.includes("--probe");
const BISECT_ON = process.argv.includes("--bisect");
const INVAL_ON = process.argv.includes("--inval");
// --shots <dir>: no measuring; pictures of a drag of the sidebar's edge beside the sheet (at rest, mid-drag narrower,
// mid-drag wider, let go), Dark and Light, each engine and view: the owner's visual sign-off (itm_01MAC668J6VGQGAVWWRTXESM39).
const SHOTS = arg("shots", "");

const IPAD_UA = "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const VIEWS = [
  { id: "desktop", width: 1440, height: 900, coarse: false, dsf: 2 },
  { id: "ipad", width: 1376, height: 1032, coarse: true, dsf: 2, ua: IPAD_UA },
].filter((v) => VIEW_IDS.includes(v.id));

const GRID = ".dlp .dlv-grid";
// Each ablation: flags the init script reads, a sheet added, a script run once the file is shown.
const ABLATIONS_ALL = [
  { id: "base" },
  { id: "ro-off", flags: { roOff: true }, what: "every ResizeObserver callback dropped while the drag shield is up" },
  { id: "hide-grid", css: `${GRID}{display:none!important}`, what: "the sheet's table not drawn" },
  { id: "hide-msgs", css: `.th .msgs{display:none!important}`, what: "the thread's turns not drawn" },
  { id: "grid-mc", css: `${GRID}{width:max-content}`, what: "the table max-content wide (its width never read from the scroller)" },
  { id: "grid-pin", js: "pin", what: "the table's width pinned to its px width at the start" },
  { id: "wrap-strict", css: `.dlp .dlv-grid-wrap{contain:strict}`, what: "contain:strict on the grid's scroller" },
  { id: "no-cq-dlv", css: `.dlp .dlv{container-type:normal!important;container-name:none!important}`, what: "the surface (.dlv) not a query container" },
  { id: "mc+ro-off", flags: { roOff: true }, css: `${GRID}{width:max-content}`, what: "grid-mc + ro-off" },
  { id: "mc+no-cq", css: `${GRID}{width:max-content}.dlp .dlv{container-type:normal!important;container-name:none!important}`, what: "grid-mc + no-cq-dlv" },
  // Round 2 (the cost sits in layout, ~0 in script): which query container's resize costs, and what isolates the panel.
  { id: "no-cq", css: `*,*::before,*::after{container-type:normal!important;container-name:none!important}`, what: "no query containers anywhere" },
  { id: "no-cq-th", css: `.th,.th.pane,.bd .app.r27>.th{container-type:normal!important;container-name:none!important}`, what: "the thread pane (.th) not a container" },
  { id: "dlp-strict", css: `.th>.dlp{contain:strict}`, what: "contain:strict on the file panel" },
  { id: "th-inline", css: `.bd .app.r27>.th{container-type:inline-size!important}`, what: ".th an inline-size container (not size)" },
  // Round 3: the grid's layout is the cost and nothing outside it isolates it; which part of the table makes it slow.
  { id: "freeze-content", css: `.th>.dlp{overflow:hidden}.th>.dlp>.dlv{width:720px!important;justify-self:end}`, what: "the surface 720 wide whatever the panel (no reflow inside)" },
  { id: "td-static", css: `.dlp .dlv-grid td{position:static!important}`, what: "cells not position:relative" },
  { id: "th-static", css: `.dlp .dlv-grid th{position:static!important}`, what: "heads not sticky" },
  { id: "separate", css: `.dlp .dlv-grid{border-collapse:separate!important}`, what: "border-collapse:separate" },
  { id: "no-ellipsis", css: `.dlp .dlv-grid td,.dlp .dlv-grid .dlv-cell-v{text-overflow:clip!important}`, what: "no text-overflow:ellipsis" },
  { id: "no-minmax", css: `.dlp .dlv-grid td{min-width:0!important;max-width:none!important}`, what: "cells without min/max-width" },
  { id: "table-fixed", css: `.dlp .dlv-grid{table-layout:fixed!important;width:1400px!important}`, what: "a real fixed table layout (1400px)" },
  { id: "grid-abs", css: `.dlp .dlv-grid-wrap{position:relative}.dlp .dlv-grid{position:absolute;top:0;left:0}`, what: "the table out of flow in its scroller" },
  { id: "cell-v-inline", css: `.dlp .dlv-grid .dlv-cell-v{display:inline!important}`, what: "cell values inline, not blocks" },
  { id: "msgs-contain", css: `.th .msgs>*{contain:layout style}`, what: "contain on each turn" },
  // Round 4: every layout of the page is slow (6 dirty objects, ~0.13 ms per object laid out): how it scales, and what.
  { id: "rows-10", css: `.dlp .dlv-grid tbody tr:nth-child(n+11){display:none!important}`, what: "the grid's first 10 rows only" },
  { id: "cells-empty", css: `.dlp .dlv-grid td>*{display:none!important}`, what: "the cells drawn empty" },
  { id: "no-pretty", css: `*,*::before,*::after{text-wrap:wrap!important}`, what: "no text-wrap pretty or balance anywhere" },
  { id: "no-anchor", css: `*{overflow-anchor:none!important}`, what: "no scroll anchoring" },
  { id: "no-zoom", css: `*{zoom:1!important}`, what: "no CSS zoom anywhere" },
  { id: "plain-font", css: `.dlp *{font-family:monospace!important;font-feature-settings:normal!important;font-variant-numeric:normal!important}`, what: "a plain font in the panel" },
  // Round 6: what makes a layout that enters through the pane (.th) miss the panel's cache.
  { id: "wrap-contain", css: `.dlp .dlv-grid-wrap{contain:layout style}`, what: "contain:layout style on the grid's scroller" },
  { id: "td-contain", css: `.dlp .dlv-grid td{contain:layout}`, what: "contain:layout on each cell" },
  { id: "dlv-block", css: `.dlp .dlv-body,.dlp .dlv-main,.dlp .dlv-side{display:block!important;height:100%}`, what: "the surface's body, main and side as plain blocks" },
  { id: "dlp-block", css: `.th>.dlp{display:block!important}.th>.dlp>.dlv{height:100%}`, what: "the panel a plain block, not a grid" },
  { id: "th-block", css: `.bd .app.r27>.th.pane{display:block!important}`, what: "the pane a plain block, not a flex box" },
  { id: "dlp-fixed", css: `.th>.dlp{position:fixed!important;top:0;bottom:0;right:0}`, what: "the panel fixed to the window, not absolute in the pane" },
  { id: "th-strict", css: `.bd .app.r27>.th.pane{contain:strict}`, what: "contain:strict on the pane" },
  { id: "msgs-strict", css: `.th .msgs{contain:strict}`, what: "contain:strict on the turns' scroller" },
  // Round 9: the fix's two halves as ablations: the thread column settles on release; the surface not a query container.
  { id: "defer-dlw", flags: { deferDlw: true }, what: "the pane's --dl-w written on release, not on every move" },
  { id: "dlv-isolate", css: `.th>.dlp>.dlv,.th>.dlp>:not(.dlp-grip){contain:strict}`, what: "contain:strict on the panel's surface" },
  // Round 10 (the sidebar's edge beside a sheet, itm_01MAC668J6VGQGAVWWRTXESM39): what still lays the panel out when
  // only the pane's width changes and the panel's own does not.
  { id: "dlp-nomax", css: `.th>.dlp{max-width:none!important}`, what: "the panel's width never read from the pane's (no max-width:100%)" },
  { id: "hold", js: "hold", what: "the panel's mid-drag hold (data-dragging, --dl-hold at its width) set for the whole drag" },
  { id: "dlp-px", js: "dlppx", what: "the panel's grid track its px width (grid-template-columns), nothing else" },
];
/** `a+b+c`: the parts' sheets, flags and scripts together. */
const combine = (id) => {
  const parts = id.split("+").map((p) => ABLATIONS_ALL.find((a) => a.id === p));
  if (parts.some((p) => !p)) throw new Error(`unknown ablation in ${id}`);
  return { id, flags: Object.assign({}, ...parts.map((p) => p.flags ?? {})), css: parts.map((p) => p.css ?? "").join(""), js: parts.map((p) => p.js).filter(Boolean).join(";"), what: parts.map((p) => p.what ?? p.id).join(" + ") };
};
const ABLATIONS = ONLY.length ? [ABLATIONS_ALL[0], ...ONLY.filter((x) => x !== "base").map((x) => (x.includes("+") ? combine(x) : ABLATIONS_ALL.find((a) => a.id === x))).filter(Boolean)] : ABLATIONS_ALL;

// ------------------------------------------------------------------------------------------------------------ the demo

const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub], { maxBuffer: 64 << 20 }).toString()).result.map((r) => r.row);

function freePort() {
  return new Promise((res, rej) => {
    const s = createServer();
    s.on("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => res(port));
    });
  });
}

async function startDemo() {
  const port = await freePort();
  const dir = mkdtempSync(join(tmpdir(), "pill-file-panel-resize-"));
  const args = [join(APP, "demo/run.mjs"), "--port", String(port), "--dir", dir, "--threads", "0", "--realistic", ...(DIST ? ["--dist", resolve(DIST)] : [])];
  const demo = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  demo.stderr.on("data", (d) => (log += d));
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error(`the demo did not start in 240s: ${log.slice(-3000)}`)), 240_000);
    demo.stdout.on("data", (d) => {
      log += d;
      if (String(d).includes("app: http")) clearTimeout(t), res();
    });
    demo.on("exit", (c) => (clearTimeout(t), rej(new Error(`the demo stopped (${c}): ${log.slice(-3000)}`))));
  });
  const hub = join(dir, "hub");
  const { seedDeliverables } = await import("../deliverables-seed.mjs");
  const file = seedDeliverables(hub);
  void rows;
  return { port, dir, hub, file, demo };
}

// --------------------------------------------------------------------------------------------------------- in the page

// Before any of the app's scripts: the ResizeObserver tally (and the ro-off flag), the mutation tally.
const INIT = `(() => {
  globalThis.__PILL_TEST__ = true;
  const A = (window.__abl = { flags: {}, ro: { ms: 0, n: 0, skipped: 0, by: {} }, mut: 0 });
  // defer-dlw: the pane's --dl-w held while the drag shield is up, written once it comes down (the thread column waits).
  const sp = CSSStyleDeclaration.prototype.setProperty;
  let pending = null;
  CSSStyleDeclaration.prototype.setProperty = function (name, value, prio) {
    if (name === '--dl-w' && A.flags.deferDlw && document.querySelector('.sb-shield[data-on]')) { pending = [this, value, prio]; A.deferred = (A.deferred || 0) + 1; return; }
    return sp.call(this, name, value, prio);
  };
  new MutationObserver(() => { if (pending && !document.querySelector('.sb-shield[data-on]')) { const [st, v, pr] = pending; pending = null; sp.call(st, '--dl-w', v, pr); } }).observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['data-on'] });
  const RO = window.ResizeObserver;
  if (RO) {
    window.ResizeObserver = class extends RO {
      constructor(cb) {
        const tag = String(new Error().stack || '').split('\\n').slice(1, 4).map((s) => s.trim().replace(/^at\\s+/, '').replace(/https?:\\/\\/[^/]+\\//g, '')).join(' < ').slice(0, 180);
        super(function (entries, obs) {
          if (A.flags.roOff && document.querySelector('.sb-shield[data-on]')) { A.ro.skipped++; return; }
          const t = performance.now();
          try { return cb.call(this, entries, obs); }
          finally { const d = performance.now() - t; A.ro.ms += d; A.ro.n++; const b = (A.ro.by[tag] ??= { n: 0, ms: 0 }); b.n++; b.ms += d; }
        });
      }
    };
  }
})()`;

const PIN = `(() => { const t = document.querySelector(${J(GRID)}); if (!t) return 0; const w = t.getBoundingClientRect().width; t.style.width = w + 'px'; return Math.round(w); })()`;

/**
 * One change at a time, each laid out alone (no drag, no frame): its forced layout's median over 12 toggles. Each width
 * probe resizes one box on the table's way up by 6px; `cell` changes one cell's words; `th-pad` only the pane's padding.
 * Where a probe costs like the drag, the multiplier sits at or above that box; where it is cheap, below it.
 */
const PROBE = `(async () => {
  const q = (s) => document.querySelector(s);
  const raf = () => new Promise((d) => requestAnimationFrame(d));
  const time = (f) => { void document.body.offsetHeight; const t = performance.now(); f(); void document.body.offsetHeight; return performance.now() - t; };
  const med = (xs) => { const s = [...xs].sort((a, b) => a - b); return Math.round(s[Math.floor(s.length / 2)] * 10) / 10; };
  const width = (sel) => () => { const e = q(sel); if (!e) return null; const w = e.getBoundingClientRect().width; let on = false; return () => { on = !on; e.style.setProperty('width', (on ? w - 6 : w) + 'px', 'important'); e.style.setProperty('flex', 'none', 'important'); }; };
  const probes = {
    'dlp': width('.dlp'), 'dlv': width('.dlp .dlv'), 'dlv-body': width('.dlp .dlv-body'), 'dlv-main': width('.dlp .dlv-main'), 'dlv-side': width('.dlp .dlv-side'),
    'dlv-canvas': width('.dlp .dlv-canvas'), 'dlv-office': width('.dlp .dlv-office'), 'dlv-sheet': width('.dlp .dlv-sheet'), 'grid-wrap': width('.dlp .dlv-grid-wrap'),
    'table': () => { const t = q('.dlp .dlv-grid'); let on = false; return () => { on = !on; t.style.minWidth = on ? (t.getBoundingClientRect().width + 6) + 'px' : ''; }; },
    'cell': () => { const c = q('.dlp .dlv-grid td .dlv-cell-v'); const was = c.textContent; let on = false; return () => { on = !on; c.textContent = on ? was + '1' : was; }; },
    'th-pad': () => { const th = q('.app.r27 > .th'); const was = th.style.getPropertyValue('--dl-w'); const w = parseFloat(was) || 440; let on = false; return () => { on = !on; th.style.setProperty('--dl-w', (on ? w + 6 : w) + 'px'); }; },
  };
  const out = {};
  for (const [k, make] of Object.entries(probes)) {
    const step = make();
    if (!step) { out[k] = null; continue; }
    await raf();
    const xs = [];
    for (let i = 0; i < 12; i++) xs.push(time(step));
    if (xs.length % 2) step();
    out[k] = med(xs);
    // put it back as it was
    for (const sel of ['.dlp', '.dlp .dlv', '.dlp .dlv-body', '.dlp .dlv-main', '.dlp .dlv-side', '.dlp .dlv-canvas', '.dlp .dlv-office', '.dlp .dlv-sheet', '.dlp .dlv-grid-wrap']) { const e = q(sel); if (e && k !== 'dlp') { e.style.removeProperty('flex'); } }
    const e = q(k === 'dlp' ? '.dlp' : '.dlp .' + k); if (e && k !== 'dlp' && k !== 'table' && k !== 'cell' && k !== 'th-pad') e.style.removeProperty('width');
    await raf(); await raf();
  }
  return out;
})()`;

/**
 * The page bisected: each child of the pane, of the panel's surface and of every box on the table's way up hidden in
 * turn, and the two slow changes (the pane's padding, one cell's words) timed with it hidden (median of 8 toggles).
 */
const BISECT = `(async () => {
  const q = (s) => document.querySelector(s);
  const raf = () => new Promise((d) => requestAnimationFrame(d));
  const med = (xs) => { const s = [...xs].sort((a, b) => a - b); return Math.round(s[Math.floor(s.length / 2)] * 10) / 10; };
  const time = (f) => { void document.body.offsetHeight; const t = performance.now(); f(); void document.body.offsetHeight; return performance.now() - t; };
  const th = q('.app.r27 > .th');
  const pad = () => { const w = parseFloat(th.style.getPropertyValue('--dl-w')) || 440; let on = false; return () => { on = !on; th.style.setProperty('--dl-w', (on ? w + 6 : w) + 'px'); }; };
  const cellStep = () => { const c = q('.dlp .dlv-grid td .dlv-cell-v') || q('.th .msgs p'); const was = c.textContent; let on = false; return () => { on = !on; c.textContent = on ? was + '1' : was; }; };
  const measure = async () => { const out = {}; for (const [k, mk] of [['pad', pad], ['cell', cellStep]]) { const st = mk(); await raf(); const xs = []; for (let i = 0; i < 8; i++) xs.push(time(st)); out[k] = med(xs); } return out; };
  const name = (e) => e.tagName.toLowerCase() + (e.classList.length ? '.' + [...e.classList].slice(0, 3).join('.') : '');
  const targets = [];
  const kids = (sel) => { const p = q(sel); if (p) for (const c of p.children) targets.push(c); };
  kids('.app.r27 > .th'); kids('.dlp'); kids('.dlp .dlv'); kids('.dlp .dlv-body'); kids('.dlp .dlv-main'); kids('.dlp .dlv-side'); kids('.dlp .dlv-canvas'); kids('.dlp .dlv-office'); kids('.dlp .dlv-sheet'); kids('.app.r27');
  const out = { base: await measure() };
  for (const t of targets) {
    if (t.matches('.th, .dlp, .dlv, .dlv-body, .dlv-main, .dlv-side, .dlv-canvas, .dlv-office, .dlv-sheet, .dlv-grid-wrap') && !t.matches('.dlv-grid-wrap')) { /* chain boxes: hidden below only via their kids */ }
    const was = t.style.getPropertyValue('display'), pri = t.style.getPropertyPriority('display');
    t.style.setProperty('display', 'none', 'important');
    await raf();
    let r; try { r = await measure(); } catch (e) { r = { error: String(e).slice(0, 80) }; }
    if (was) t.style.setProperty('display', was, pri); else t.style.removeProperty('display');
    await raf();
    out[name(t) + '#' + [...t.parentElement.children].indexOf(t) + '<' + name(t.parentElement)] = r;
  }
  return out;
})()`;

/** The two slow changes, toggled 6 times each, for a trace of what each marks for layout and why. */
const INVAL_STEPS = (which) => `(async () => {
  const q = (s) => document.querySelector(s);
  const th = q('.app.r27 > .th');
  const w = parseFloat(th.style.getPropertyValue('--dl-w')) || 440;
  const c = q('.dlp .dlv-grid td .dlv-cell-v'); const was = c.textContent;
  for (let i = 0; i < 6; i++) {
    performance.mark('inval-' + ${J(which)} + '-' + i);
    if (${J(which)} === 'pad') th.style.setProperty('--dl-w', (i % 2 ? w : w + 6) + 'px');
    else c.textContent = i % 2 ? was : was + '1';
    void document.body.offsetHeight;
    await new Promise((d) => requestAnimationFrame(d));
  }
  return true;
})()`;

async function invalTrace(p) {
  const out = {};
  for (const which of ["pad", "cell"]) {
    const cdp = await p.ctx.newCDPSession(p.page);
    const events = [];
    cdp.on("Tracing.dataCollected", (m) => events.push(...m.value));
    await cdp.send("Tracing.start", { traceConfig: { includedCategories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.invalidationTracking", "blink.user_timing"] }, transferMode: "ReportEvents" });
    await p.run(INVAL_STEPS(which));
    const done = new Promise((r) => cdp.once("Tracing.tracingComplete", r));
    await cdp.send("Tracing.end");
    await done;
    await cdp.detach();
    const reasons = {};
    const nodes = {};
    const layouts = [];
    for (const e of events) {
      if (e.name === "LayoutInvalidationTracking") {
        const d = e.args?.data ?? {};
        reasons[d.reason ?? "?"] = (reasons[d.reason ?? "?"] ?? 0) + 1;
        const n = String(d.nodeName ?? "?").slice(0, 80);
        nodes[n] = (nodes[n] ?? 0) + 1;
      }
      if (e.name === "Layout" && e.ph === "X") layouts.push([e.args?.beginData?.dirtyObjects, e.args?.beginData?.totalObjects, e.args?.beginData?.partialLayout, Math.round((e.dur ?? 0) / 100) / 10, (e.args?.endData?.layoutRoots ?? []).length]);
    }
    const top = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 14);
    out[which] = { reasons: top(reasons), nodes: top(nodes), layouts: layouts.slice(0, 8) };
  }
  return out;
}

/** What the panel holds: its elements, the grid's cells, columns and rows, and the page's elements. */
/** The page's shape where it bears on layout: the table's ancestors, and what in the page lays out in more than one pass. */
const SHAPE = `(() => {
  const g = document.querySelector(${J(GRID)});
  const chain = [];
  for (let e = g; e && e !== document.documentElement; e = e.parentElement) {
    const cs = getComputedStyle(e);
    chain.push([e.tagName.toLowerCase() + '.' + [...e.classList].slice(0, 3).join('.'), cs.display, cs.position, cs.overflowX + '/' + cs.overflowY, cs.contain, cs.containerType, cs.zoom, cs.width, cs.height, cs.gridTemplateRows === 'none' ? '' : cs.gridTemplateRows.slice(0, 60), cs.flex].join(' | '));
  }
  const all = [...document.querySelectorAll('*')];
  const count = (f) => all.filter((e) => { try { return f(getComputedStyle(e)); } catch { return false; } }).length;
  const depth = (e) => { let d = 0; for (; e; e = e.parentElement) { const v = getComputedStyle(e).display; if (/grid|flex|table/.test(v)) d++; } return d; };
  let maxDepth = 0, deepest = '';
  for (const e of document.querySelectorAll('.dlp .dlv-grid td, .th .msgs p')) { const d = depth(e); if (d > maxDepth) { maxDepth = d; deepest = e.tagName; } }
  return {
    chain,
    grid: count((c) => /grid/.test(c.display)), flex: count((c) => /flex/.test(c.display)), sticky: count((c) => c.position === 'sticky'),
    pretty: count((c) => c.textWrap === 'pretty' || c.textWrapStyle === 'pretty'), balance: count((c) => c.textWrap === 'balance' || c.textWrapStyle === 'balance'),
    zoomed: count((c) => c.zoom && c.zoom !== '1' && c.zoom !== 'normal'), scrollers: count((c) => /auto|scroll/.test(c.overflowX + c.overflowY)),
    containers: count((c) => c.containerType && c.containerType !== 'normal'), maxDepth, deepest,
    tableZoom: g ? getComputedStyle(g).zoom : null, styles: document.querySelectorAll('style').length,
  };
})()`;

const CENSUS = `(() => {
  const g = document.querySelector(${J(GRID)});
  return {
    dom: document.getElementsByTagName('*').length,
    panel: document.querySelector('.dlp')?.getElementsByTagName('*').length ?? 0,
    cells: g ? g.querySelectorAll('td').length : 0,
    cols: g ? g.querySelectorAll('thead th[data-col]').length : 0,
    rows: g ? g.querySelectorAll('tbody tr').length : 0,
    gridW: g ? Math.round(g.getBoundingClientRect().width) : 0,
    wrapW: Math.round(document.querySelector('.dlp .dlv-grid-wrap')?.getBoundingClientRect().width ?? 0),
  };
})()`;

/**
 * One drag, driven a frame at a time from the page: a press on the grip, `moves` moves `step` px out (wider) and back,
 * a release where it began. Each frame split into script, forced style, forced layout and what follows to the next task.
 */
const DRAG = ({ moves, step, pointerType, grip = 'panel', out = false }) => `(async () => {
  const A = window.__abl;
  const SEL = ${J(grip)} === 'sidebar' ? '.app.r27 > .sb-split' : '.dlp[data-mode=beside] > .dlp-grip';
  const DIR = ${J(grip)} === 'sidebar' ? 1 : -1;
  const el = document.querySelector(SEL);
  if (!el) return { error: 'no grip' };
  const r = el.getBoundingClientRect();
  const x0 = r.left + r.width / 2, y = Math.round(Math.min(r.top + r.height / 2, r.top + 300));
  const id = 41;
  const fire = (type, x) => el.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: ${J(pointerType)}, isPrimary: true, button: type === 'pointermove' ? -1 : 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y, bubbles: true, cancelable: true, composed: true }));
  const W = () => { const w = document.querySelector(${J(grip)} === 'sidebar' ? '.app.r27 > .col' : '.dlp'); return w ? Math.round(w.getBoundingClientRect().width) : -1; };
  const raf = () => new Promise((d) => requestAnimationFrame(d));
  const forced = () => { const t0 = performance.now(); getComputedStyle(document.documentElement).getPropertyValue('color'); const t1 = performance.now(); void document.body.offsetHeight; const t2 = performance.now(); return { style: t1 - t0, layout: t2 - t1, t2 }; };
  const nextTask = () => new Promise((d) => { const ch = new MessageChannel(); ch.port1.onmessage = () => d(performance.now()); ch.port2.postMessage(0); });
  let muts = 0;
  const mo = new MutationObserver((l) => { muts += l.length; });
  mo.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  await raf(); await raf();
  const start = W();
  let ro0 = A.ro.ms, ron0 = A.ro.n;
  const tD = performance.now(); fire('pointerdown', x0); const fd = forced(); const downScript = fd.t2 - tD - fd.style - fd.layout;
  const downPost = (await nextTask()) - fd.t2;
  const down = { script: downScript, style: fd.style, layout: fd.layout, post: downPost, ro: A.ro.ms - ro0, roN: A.ro.n - ron0 };
  await raf(); await raf();
  mo.takeRecords(); muts = 0;
  const frames = [];
  let peak = start;
  await new Promise((done) => {
    let i = 0, x = x0, tPre = 0, lastTs = 0;
    const pre = () => { tPre = performance.now(); };
    const tick = (ts) => {
      const tA = performance.now();
      if (i > 0) {
        const f = forced();
        const rec = { i, ts, interval: lastTs ? ts - lastTs : 0, script: tA - tPre, style: f.style, layout: f.layout, roMs0: A.ro.ms, roN0: A.ro.n, mut0: muts + mo.takeRecords().length };
        muts = rec.mut0;
        frames.push(rec);
        const ch = new MessageChannel();
        ch.port1.onmessage = () => { rec.post = performance.now() - f.t2; rec.ro = A.ro.ms - rec.roMs0; rec.roN = A.ro.n - rec.roN0; rec.cost = rec.script + rec.style + rec.layout + rec.post; rec.w = W(); };
        ch.port2.postMessage(0);
        if (i === ${moves / 2}) peak = W();
      }
      lastTs = ts;
      if (i >= ${moves}) { requestAnimationFrame(() => requestAnimationFrame(() => done())); return; }
      i++;
      x += ${out} || i <= ${moves / 2} ? DIR * ${step} : -DIR * ${step};
      requestAnimationFrame(pre);
      fire('pointermove', x);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  muts += mo.takeRecords().length;
  const moveMuts = muts;
  ro0 = A.ro.ms; ron0 = A.ro.n;
  const tU = performance.now(); fire('pointerup', ${out} ? x0 + DIR * ${moves * step} : x0); const fu = forced(); const upScript = fu.t2 - tU - fu.style - fu.layout;
  const upPost = (await nextTask()) - fu.t2;
  const up = { script: upScript, style: fu.style, layout: fu.layout, post: upPost, ro: A.ro.ms - ro0, roN: A.ro.n - ron0 };
  // Everything the release costs, to its first painted frame: the app's batched writes (microtasks) laid out, and the
  // frame after (its ResizeObservers and what they lay out again). A drag that ends where it began writes nothing.
  const upFrame = await new Promise((done) => requestAnimationFrame((ts) => { const t = performance.now(); void document.body.offsetHeight; done({ ts, layout: performance.now() - t }); }));
  up.full = up.script + up.style + up.layout + up.post + upFrame.layout;
  up.frame = upFrame.layout;
  let last = '', same = 0;
  for (let n = 0; n < 120 && same < 2; n++) { await raf(); const now = document.getElementsByTagName('*').length + ':' + W(); same = now === last ? same + 1 : 0; last = now; }
  mo.disconnect();
  return { start, peak, end: W(), down, up, frames, moveMuts };
})()`;

/** A real (Playwright) mouse or finger on the grip: each frame's moves heard and widths drawn, counted from the page. */
const REC_START = `(() => {
  const R = (window.__rec = { frames: [], moves: 0, on: true });
  window.addEventListener('pointermove', () => R.moves++, true);
  let last = 0, w = -1;
  const dlp = () => document.querySelector('.dlp');
  (function f(ts) { if (!R.on) return; const nw = Math.round(dlp()?.getBoundingClientRect().width ?? -1); R.frames.push({ dt: last ? ts - last : 0, moves: R.moves, changed: nw !== w }); R.moves = 0; w = nw; last = ts; requestAnimationFrame(f); })(0);
  return true;
})()`;

// ------------------------------------------------------------------------------------------------------------- numbers

const pct = (xs, p) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};
const r1 = (x) => Math.round(x * 10) / 10;

function summarize(d) {
  const f = d.frames.filter((x) => typeof x.cost === "number");
  const cost = f.map((x) => x.cost);
  const iv = f.map((x) => x.interval).filter((x) => x > 0);
  const p = (k, q = 50) => r1(pct(f.map((x) => x[k]), q));
  const sum = (o) => r1(o.script + o.style + o.layout + o.post);
  return {
    p50: r1(pct(cost, 50)),
    p95: r1(pct(cost, 95)),
    max: r1(Math.max(0, ...cost)),
    over16: cost.filter((c) => c > 16.7).length,
    frames: f.length,
    scriptP50: p("script"),
    styleP50: p("style"),
    layoutP50: p("layout"),
    postP50: p("post"),
    roMsP50: p("ro"),
    roNP50: p("roN"),
    mutPerFrame: r1(d.moveMuts / Math.max(1, f.length)),
    ivP50: r1(pct(iv, 50)),
    ivP95: r1(pct(iv, 95)),
    downMs: sum(d.down),
    upMs: sum(d.up),
    upFull: r1(d.up.full ?? 0),
    upFrame: r1(d.up.frame ?? 0),
    moved: d.peak - d.start,
    back: d.end - d.start,
  };
}

// ------------------------------------------------------------------------------------------------------------ the runs

async function openPage(browser, view, mode = "ink") {
  const ctx = await browser.newContext({ viewport: { width: view.width, height: view.height }, deviceScaleFactor: view.dsf, hasTouch: view.coarse, isMobile: view.coarse, ...(view.ua ? { userAgent: view.ua } : {}), colorScheme: mode === "paper" ? "light" : "dark" });
  await ctx.addInitScript(INIT);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e?.message ?? e).slice(0, 300)));
  const run = (expr) => page.evaluate(expr);
  const until = async (expr, ms = 30_000) => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await page.evaluate(expr).catch(() => null);
      if (v) return v;
      if (Date.now() > end) throw new Error(`not in time: ${expr.slice(0, 200)}`);
      await sleep(80);
    }
  };
  return { ctx, page, run, until, errors, mode };
}

/** The thread, its workbook opened beside it from its card, the grid drawn and still. */
async function openFile(p, demo) {
  await p.page.goto(`http://127.0.0.1:${demo.port}/?mode=${p.mode ?? "ink"}`);
  await p.until(`typeof __pill !== 'undefined' && !!document.querySelector('.app.r27 > .col')`, 60_000);
  await p.run(`(__pill.go({ project: ${J(demo.file.project)}, screen: { kind: "thread", id: ${J(demo.file.thread)} } }), true)`);
  const { openDeliverableBeside } = await import("../sidebar-resize-panel.mjs");
  await openDeliverableBeside({ run: p.run, until: p.until }, demo.file.deliverable);
  await p.until(`!!document.querySelector('.dlp[data-mode=beside] > .dlp-grip') && document.querySelectorAll(${J(GRID + " tbody tr")}).length > 10`, 30_000);
  // Still for two frames running: the grid measured and filled.
  await p.run(`(async () => { let last = '', same = 0; for (let n = 0; n < 240 && same < 3; n++) { await new Promise(requestAnimationFrame); const now = document.getElementsByTagName('*').length + ''; same = now === last ? same + 1 : 0; last = now; } return true; })()`);
  await sleep(600);
}

async function ablate(p, a) {
  if (a.flags) await p.run(`(Object.assign(window.__abl.flags, ${J(a.flags)}), true)`);
  if (a.css) await p.page.addStyleTag({ content: a.css });
  let note = null;
  if ((a.js ?? "").split(";").includes("pin")) note = { pinnedW: await p.run(PIN) };
  if ((a.js ?? "").split(";").includes("hold")) note = { heldW: await p.run(`(() => { const d = document.querySelector('.th>.dlp'), w = Math.round(d.getBoundingClientRect().width) - 1; d.style.setProperty('--dl-hold', w + 'px'); d.setAttribute('data-dragging', ''); return w; })()`) };
  if ((a.js ?? "").split(";").includes("dlppx")) note = { trackW: await p.run(`(() => { const d = document.querySelector('.th>.dlp'), w = Math.round(d.getBoundingClientRect().width) - 1; d.style.gridTemplateColumns = w + 'px'; return w; })()`) };
  await p.run(`new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(d)))`);
  await sleep(300);
  return note;
}

async function dragCell(browser, view, demo, engine) {
  const out = [];
  const cells = [];
  for (const a0 of ABLATIONS) for (const grip of GRIPS) for (const o of RELEASE_OUT && grip === "panel" ? [false, true] : [false]) cells.push({ ...a0, grip, out: o });
  for (const a of cells) {
    for (let rep = 0; rep < (a.id === "base" ? REPEAT : 1); rep++) {
      const p = await openPage(browser, view);
      try {
        await openFile(p, demo);
        const note = await ablate(p, a);
        const census = await p.run(CENSUS);
        if (INVAL_ON && rep === 0 && engine === "chromium") console.log(`INVAL ${engine} ${view.id} ${a.id}: ${J(await invalTrace(p))}`);
        if (BISECT_ON && rep === 0) console.log(`BISECT ${engine} ${view.id} ${a.id}: ${J(await p.run(BISECT))}`);
        if (PROBE_ON && rep === 0) console.log(`PROBE ${engine} ${view.id} ${a.id}: ${J(await p.run(PROBE))}`);
        if (SHAPE_ON && a.id === "base" && rep === 0) console.log(`SHAPE ${engine} ${view.id} ${J(await p.run(SHAPE))}`);
        const cfg = { moves: MOVES, step: STEP, pointerType: view.coarse ? "touch" : "mouse", grip: a.grip ?? "panel", out: !!a.out };
        await p.run(DRAG({ ...cfg, moves: 6, out: false }));
        const tracing = TRACE && engine === "chromium" && rep === 0 ? await p.ctx.newCDPSession(p.page) : null;
        const events = [];
        if (tracing) {
          tracing.on("Tracing.dataCollected", (m) => events.push(...m.value));
          await tracing.send("Tracing.start", { traceConfig: { includedCategories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "blink", "blink.debug", "disabled-by-default-blink.debug.layout"] }, transferMode: "ReportEvents" });
        }
        const d = await p.run(DRAG(cfg));
        if (tracing) {
          const done = new Promise((r) => tracing.once("Tracing.tracingComplete", r));
          await tracing.send("Tracing.end");
          await done;
        }
        if (d.error) throw new Error(d.error);
        const trace = tracing ? traceSummary(events) : null;
        if (trace) console.log(`TRACE ${engine} ${view.id} ${a.id}: ${J(trace)}`);
        const roBy = await p.run(`Object.entries(window.__abl.ro.by).sort((a, b) => b[1].ms - a[1].ms).slice(0, 6).map(([k, v]) => ({ at: k, n: v.n, ms: Math.round(v.ms * 10) / 10 }))`);
        const s = { label: LABEL, engine, view: view.id, ablation: a.id + (a.grip === "sidebar" ? "@sidebar" : "") + (a.out ? "@release-out" : ""), rep, ...census, ...summarize(d), ...(note ?? {}), roBy, trace, errors: p.errors.slice(0, 5) };
        out.push(s);
        console.log(`${LABEL} ${engine} ${view.id} ${a.id}#${rep}: dom ${s.dom} panel ${s.panel} cells ${s.cells} (${s.cols}x${s.rows}) p50 ${s.p50} p95 ${s.p95} max ${s.max} >16.7 ${s.over16}/${s.frames} (script ${s.scriptP50} style ${s.styleP50} layout ${s.layoutP50} post ${s.postP50}; ro ${s.roNP50}x ${s.roMsP50}ms; mut/frame ${s.mutPerFrame}) iv ${s.ivP50}/${s.ivP95} down ${s.downMs} up ${s.upMs} upFull ${s.upFull} moved ${s.moved} back ${s.back}`);
      } catch (e) {
        out.push({ label: LABEL, engine, view: view.id, ablation: a.id, rep, error: String(e?.message ?? e).slice(0, 500), errors: p.errors.slice(0, 5) });
        console.log(`${LABEL} ${engine} ${view.id} ${a.id}: ERROR ${e?.message ?? e}`);
      } finally {
        await p.ctx.close();
      }
    }
  }
  return out;
}

/** The drag from a real mouse (Playwright's own moves, ~1 per 8ms): how often a frame is drawn. */
async function realMouse(browser, view, demo, engine, a = ABLATIONS_ALL[0]) {
  if (view.coarse) return null;
  const p = await openPage(browser, view);
  try {
    await openFile(p, demo);
    await ablate(p, a);
    const [x, y] = await p.run(`(() => { const r = document.querySelector('.dlp[data-mode=beside] > .dlp-grip').getBoundingClientRect(); return [r.left + r.width / 2, Math.round(r.top + 300)]; })()`);
    await p.page.mouse.move(x, y);
    await p.page.mouse.down();
    await p.run(REC_START);
    const t0 = Date.now();
    for (let i = 1; i <= 48; i++) {
      await p.page.mouse.move(x - (i <= 24 ? i : 48 - i) * 4, y);
      await sleep(6);
    }
    const ms = Date.now() - t0;
    await p.page.mouse.up();
    const fr = await p.run(`(window.__rec.on = false, window.__rec.frames.slice(1))`);
    const dts = fr.map((f) => f.dt).filter((d) => d > 0);
    return { label: LABEL, engine, view: view.id, ablation: a.id, sentMs: ms, frames: fr.length, dtP50: r1(pct(dts, 50)), dtP95: r1(pct(dts, 95)), dtMax: r1(Math.max(0, ...dts)), drawnFrames: fr.filter((f) => f.changed).length };
  } catch (e) {
    return { label: LABEL, engine, view: view.id, error: String(e?.message ?? e).slice(0, 300) };
  } finally {
    await p.ctx.close();
  }
}

/** The trace's main-thread events by name: how many, their total ms; the Layout events' objects laid out. */
function traceSummary(events) {
  const by = new Map();
  const layouts = [];
  for (const e of events) {
    if (e.ph !== "X" && e.ph !== "B") continue;
    const k = e.name;
    const b = by.get(k) ?? { n: 0, ms: 0 };
    b.n++;
    b.ms += (e.dur ?? 0) / 1000;
    by.set(k, b);
    if (e.name === "Layout" && e.args?.beginData) layouts.push([e.args.beginData.dirtyObjects, e.args.beginData.totalObjects, Math.round((e.dur ?? 0) / 100) / 10]);
  }
  const top = [...by.entries()].sort((a, b) => b[1].ms - a[1].ms).slice(0, 18).map(([k, v]) => `${k} ${v.n}x ${Math.round(v.ms)}ms`);
  return { top, layouts: layouts.slice(0, 6), layoutCount: layouts.length };
}

function table(results) {
  const head = "| label | engine | view | ablation | panel els | cells | cost p50 | p95 | max | >16.7 | script | style | layout | post | RO n/ms | mut/frame | down | up | upFull | moved |";
  const lines = [head, head.replace(/[^|]+/g, "---")];
  for (const s of results) {
    if (s.error) lines.push(`| ${s.label} | ${s.engine} | ${s.view} | ${s.ablation} | ERROR ${s.error.slice(0, 80)} |`);
    else lines.push(`| ${s.label} | ${s.engine} | ${s.view} | ${s.ablation}${s.rep ? `#${s.rep}` : ""} | ${s.panel} | ${s.cells} | ${s.p50} | ${s.p95} | ${s.max} | ${s.over16}/${s.frames} | ${s.scriptP50} | ${s.styleP50} | ${s.layoutP50} | ${s.postP50} | ${s.roNP50}/${s.roMsP50} | ${s.mutPerFrame} | ${s.downMs} | ${s.upMs} | ${s.upFull} | ${s.moved} |`);
  }
  return lines.join("\n");
}

/** The sidebar's edge dragged beside the sheet, pictured at each step (`--shots`). */
async function shots(browser, view, demo, engine) {
  const { mkdirSync } = await import("node:fs");
  mkdirSync(SHOTS, { recursive: true });
  const done = [];
  for (const mode of ["ink", "paper"]) {
    const p = await openPage(browser, view, mode);
    try {
      await openFile(p, demo);
      const name = (step) => join(SHOTS, `${engine}-${view.id}-${mode === "ink" ? "dark" : "light"}-${step}.png`);
      const settle = () => p.run(`new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(d)))`);
      const read = () => p.run(`(() => { const m = document.querySelector('.app.r27 > .th > .msgs'); return { col: Math.round(document.querySelector('.app.r27 > .col').getBoundingClientRect().width), track: getComputedStyle(m).gridTemplateColumns, hold: m.style.getPropertyValue('--th-hold') }; })()`);
      const [x, y] = await p.run(`(() => { const r = document.querySelector('.app.r27 > .sb-split').getBoundingClientRect(); return [r.left + r.width / 2, Math.round(r.top + r.height / 2)]; })()`);
      await p.page.screenshot({ path: name("1-rest") });
      const rest = await read();
      await p.page.mouse.move(x, y);
      await p.page.mouse.down();
      for (let i = 1; i <= 6; i++) await p.page.mouse.move(x - i * 10, y);
      await settle();
      await p.page.screenshot({ path: name("2-mid-narrower-sidebar") });
      const narrower = await read();
      for (let i = 1; i <= 12; i++) await p.page.mouse.move(x - 60 + i * 10, y);
      await settle();
      await p.page.screenshot({ path: name("3-mid-wider-sidebar") });
      const wider = await read();
      await p.page.mouse.up();
      await settle();
      await sleep(300);
      await p.page.screenshot({ path: name("4-let-go") });
      const end = await read();
      done.push({ engine, view: view.id, mode, rest, narrower, wider, end, errors: p.errors.slice(0, 3) });
      console.log(`SHOTS ${engine} ${view.id} ${mode}: ${J({ rest, narrower, wider, end })}`);
    } catch (e) {
      done.push({ engine, view: view.id, mode, error: String(e?.message ?? e).slice(0, 300) });
      console.log(`SHOTS ${engine} ${view.id} ${mode}: ERROR ${e?.message ?? e}`);
    } finally {
      await p.ctx.close();
    }
  }
  return done;
}

async function main() {
  const req = createRequire(join(resolve(process.env.PLAYWRIGHT_DIR || "/tmp/pw-webkit"), "package.json"));
  const pw = req("playwright");
  const demo = await startDemo();
  console.log(`demo up (${LABEL}): file ${J(demo.file && { thread: demo.file.thread, deliverable: demo.file.deliverable })}`);
  const report = { label: LABEL, started: new Date().toISOString(), moves: MOVES, step: STEP, drags: [], realMouse: [], browsers: {} };
  try {
    for (const engine of ENGINES) {
      const browser = await pw[engine].launch();
      report.browsers[engine] = browser.version();
      try {
        for (const view of VIEWS) {
          if (SHOTS) {
            (report.shots ??= []).push(...(await shots(browser, view, demo, engine)));
            continue;
          }
          report.drags.push(...(await dragCell(browser, view, demo, engine)));
          if (!NO_REAL) {
            for (const id of REAL_WITH.length ? REAL_WITH : ["base"]) {
              const a = id.includes("+") ? combine(id) : ABLATIONS_ALL.find((x) => x.id === id);
              const rm = a && (await realMouse(browser, view, demo, engine, a));
              if (rm) report.realMouse.push(rm);
            }
          }
          writeFileSync(OUT, J(report, null, 1));
        }
      } finally {
        await browser.close();
      }
    }
  } finally {
    demo.demo.kill("SIGTERM");
  }
  report.table = table(report.drags);
  writeFileSync(OUT, J(report, null, 1));
  writeFileSync(OUT.replace(/\.json$/, ".md"), `# File panel resize (${LABEL})\n\n${J(report.browsers)}\n\n${report.table}\n\n## Real mouse\n\n\`\`\`\n${report.realMouse.map((r) => J(r)).join("\n")}\n\`\`\`\n`);
  console.log("\n" + report.table + "\n");
  for (const r of report.realMouse) console.log("REAL", J(r));
  const roTop = report.drags.filter((s) => s.ablation === "base" && s.roBy).map((s) => ({ engine: s.engine, view: s.view, roBy: s.roBy.slice(0, 4) }));
  console.log("RO_TOP", J(roTop));
  if (SHOTS) writeFileSync(join(SHOTS, "shots.json"), J(report.shots ?? [], null, 1));
  return report.drags.some((s) => s.error) || (report.shots ?? []).some((s) => s.error) ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e);
    process.exit(2);
  },
);
