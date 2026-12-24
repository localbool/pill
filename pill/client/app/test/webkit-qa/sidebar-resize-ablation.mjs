// What a drag of the sidebar's edge (and a file panel's edge) costs a frame in Safari's engine against Chrome's, on the
// app as a person meets it (demo/run.mjs: a real hub, a stand-in node, the built app, the realistic seed and one thread
// of a long history), with the page made live-dense (~2,000+ elements: 30+ sidebar rows, 15+ turns of markdown with
// lists, tables and code), at iPad Pro 1376x1032 (coarse) and Desktop 1440x900 (waves/active #30331, round 2).
//
// Each frame of a drag is driven from the page (one pointermove a frame, as a 60/120Hz pointer is coalesced) and split:
//   script  the app's own frame callback (the move drawn: signals, the width written)
//   style   a forced style recalc of the document right after it
//   layout  a forced layout right after that
//   post    from there to the first task after the frame (ResizeObserver callbacks, what they lay out again, paint)
//   cost    script + style + layout + post: the main thread's whole frame
// plus the rAF-to-rAF interval, ResizeObservers called a frame and their time, and a press's and a release's cost.
// Every cell is run under a list of ablations (a flag, a sheet or a patch over the shipped app, never a rebuild), each on
// a fresh load, so what each one saves is read against the same page.
//
//   PLAYWRIGHT_DIR=<folder with node_modules/playwright> node test/webkit-qa/sidebar-resize-ablation.mjs \
//     --out <file.json> [--engines webkit,chromium] [--views ipad,desktop] [--only base,no-cq,...] [--dist <built app>]
//
// Needs `npm run build` (dist/) and the hub and stand-in node in pill/target/release (test/webkit-qa/boat.sh builds them).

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
const OUT = resolve(arg("out", join(tmpdir(), "sidebar-resize-ablation.json")));
const DIST = arg("dist", "");
const ENGINES = arg("engines", "webkit,chromium").split(",").filter(Boolean);
const VIEW_IDS = arg("views", "ipad,desktop").split(",").filter(Boolean);
const ONLY = (arg("only", "") ?? "").split(",").filter(Boolean);
const MOVES = Number(arg("moves", "24"));
const STEP = Number(arg("step", "6"));
const REPEAT = Number(arg("repeat", "2"));
const DOM_TARGET = Number(arg("dom", "2200"));
const CENSUS = process.argv.includes("--census");
const PANEL_PAD = arg("panel-pad", "1") !== "0";
const NO_REAL = process.argv.includes("--no-real");
const SCREENS = arg("screens", "thread").split(",").filter(Boolean);

const IPAD_UA = "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const VIEWS = [
  { id: "ipad", width: 1376, height: 1032, coarse: true, dsf: 2, ua: IPAD_UA },
  { id: "desktop", width: 1440, height: 900, coarse: false, dsf: 2 },
].filter((v) => VIEW_IDS.includes(v.id));

/** Kills every container query: the frame, the pane and everything in them are plain boxes (visual: ablation only). */
const NO_CQ = `*,*::before,*::after{container-type:normal!important;container-name:none!important}`;

// Each ablation: flags the init script reads (patches), a sheet added, a script run once the page is shown.
const PANEL_ABLATIONS = (arg("panel", "base,ro-off,no-cq,no-cq-th,contain") ?? "").split(",").filter(Boolean);
const ABLATIONS = [
  { id: "base" },
  { id: "colw-js", flags: { colwJs: true }, what: "--col-w never written: grid-template-columns set inline instead" },
  { id: "colw-length", css: `@property --col-w{syntax:"<length>";inherits:false;initial-value:280px}`, what: '@property --col-w syntax "<length>" (vs "*")' },
  { id: "no-pane-w", flags: { noPaneW: true }, what: "--pane-w never written (watchPane)" },
  { id: "ro-off", flags: { roOff: true }, what: "every ResizeObserver callback dropped while html[data-resizing]" },
  { id: "no-aria", flags: { noAria: true }, what: "aria-valuenow never written on .sb-split mid-drag" },
  { id: "no-cq", css: NO_CQ, what: "no container queries anywhere" },
  { id: "no-cq-th", css: `.th,.th.pane,.bd .app.r27>.th{container-type:normal!important;container-name:none!important}`, what: "the thread pane (.th) not a container" },
  { id: "no-cq-in-th", css: `.th *{container-type:normal!important;container-name:none!important}`, what: "no containers inside .th" },
  { id: "no-cq-sh", css: `.bd .app.r27>.sh{container-type:normal!important;container-name:none!important}`, what: "the sidebar head (.sh) not a container" },
  { id: "no-cq-col", css: `.col,.col *{container-type:normal!important;container-name:none!important}`, what: "no containers in .col" },
  { id: "no-has", js: "dropHas", what: "every :has() rule deleted from every sheet" },
  { id: "contain", css: `.bd .app.r27>.col{contain:layout style}.th .msgs>*{contain:layout style}.col li{contain:layout style}`, what: "contain: layout style on .col, rows, turns" },
  { id: "cv-auto", css: `.th .msgs>[data-k]{content-visibility:auto;contain-intrinsic-size:auto 600px}.col li{content-visibility:auto;contain-intrinsic-size:auto 36px}`, what: "content-visibility:auto on rows and turns" },
  { id: "hide-col", css: `.bd .app.r27>.col{display:none!important}`, what: ".col display:none" },
  { id: "hide-th", css: `.bd .app.r27>.th{display:none!important}`, what: ".th display:none" },
  { id: "hide-both", css: `.bd .app.r27>.col,.bd .app.r27>.th{display:none!important}`, what: ".col and .th display:none" },
  { id: "js-only", flags: { colwJs: true, noPaneW: true, roOff: true, noAria: true }, what: "colw-js + no-pane-w + ro-off + no-aria" },
  { id: "js+contain", flags: { colwJs: true, noPaneW: true, roOff: true, noAria: true }, css: `.bd .app.r27>.col{contain:layout style}.th .msgs>*{contain:layout style}.col li{contain:layout style}`, what: "js-only + contain" },
  { id: "js+no-cq", flags: { colwJs: true, noPaneW: true, roOff: true, noAria: true }, css: NO_CQ, what: "js-only + no container queries" },
  // Round 2: which part of being the thread pane's container costs WebKit (the rules that query it, its units, its axis).
  { id: "th-inline", css: `.bd .app.r27>.th{container-type:inline-size!important}`, what: ".th an inline-size container (not size)" },
  { id: "drop-cq-rules", js: "dropCq:all", what: "every @container rule deleted; every container kept" },
  { id: "drop-cq-unnamed", js: "dropCq:unnamed", what: "unnamed @container rules deleted" },
  { id: "drop-cq-th", js: "dropCq:unnamed,th", what: "unnamed and `th` @container rules deleted" },
  { id: "cq-units-off", js: "cqUnits", what: "every cqw/cqi/cqh/cqb/cqmin/cqmax length swapped for vw/vh" },
  { id: "drop-cq+units", js: "dropCq:all;cqUnits", what: "drop-cq-rules + cq-units-off" },
  // Round 3: the panes of Home and Inbox, and what is left once the thread pane is not a container.
  { id: "no-cq-th-sh", css: `.th,.th.pane,.bd .app.r27>.th,.bd .app.r27>.sh{container-type:normal!important;container-name:none!important}`, what: ".th and .sh not containers" },
  { id: "no-cq-main", css: `.bd .app.r27>.main{container-type:normal!important;container-name:none!important}`, what: "the main pane (.main) not a container" },
  { id: "no-cq-main-tree", css: `.bd .app.r27>.main,.bd .app.r27>.main *{container-type:normal!important;container-name:none!important}`, what: "no containers in .main" },
  { id: "no-cq-panes", css: `.bd .app.r27>.main,.bd .app.r27>.th,.th.pane,.bd .app.r27>.sh{container-type:normal!important;container-name:none!important}`, what: ".main, .th, .sh not containers" },
  // Round 4 (itm_01MABD430GWDPC81YJH8SYYW1D): Inbox (`needs`), what is left there once .th/.sh are not containers.
  { id: "no-cq-akn", css: `.bd .akn .akn-l{container-type:normal!important;container-name:none!important}`, what: "Inbox's list (.akn-l, um-needs) not a container" },
  { id: "no-cq-main-akn", css: `.bd .app.r27>.main,.bd .akn .akn-l{container-type:normal!important;container-name:none!important}`, what: ".main and .akn-l not containers" },
  { id: "hide-main", css: `.bd .app.r27>.main{display:none!important}`, what: ".main display:none" },
  { id: "hide-akn-l", css: `.bd .akn .akn-l{display:none!important}`, what: "Inbox's list display:none (its header kept)" },
  { id: "akr-block", css: `.bd .app ul.al.akrl>li.akr,.bd .app ul.al.akrl>li.akr>.ar.akr{display:block!important}`, what: "Inbox rows not grids (visual: ablation only)" },
  { id: "akr-fixed", css: `.bd .app ul.al.akrl>li.akr>.ar.akr{grid-template-columns:20px minmax(0,1fr) 240px 64px!important}`, what: "Inbox row tracks fixed (no min(240px,38%), no auto)" },
  { id: "akr-cv", css: `.bd .app ul.al.akrl>li.akr{content-visibility:auto;contain-intrinsic-size:auto 56px}`, what: "content-visibility:auto on Inbox rows" },
  { id: "akr-contain", css: `.bd .app ul.al.akrl>li.akr{contain:layout style}`, what: "contain: layout style on Inbox rows" },
  { id: "no-cq-main-akn+cv", css: `.bd .app.r27>.main,.bd .akn .akn-l{container-type:normal!important;container-name:none!important}.bd .app ul.al.akrl>li.akr{content-visibility:auto;contain-intrinsic-size:auto 56px}`, what: "no-cq-main-akn + akr-cv" },
].filter((a) => !ONLY.length || ONLY.includes(a.id) || a.id === "base");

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
  const dir = mkdtempSync(join(tmpdir(), "pill-webkit-resize-"));
  const args = [join(APP, "demo/run.mjs"), "--port", String(port), "--dir", dir, "--threads", "0", "--realistic", "--long", "1", "--entries", "160", ...(DIST ? ["--dist", resolve(DIST)] : [])];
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
  const world = JSON.parse(readFileSync(join(dir, "seeded.json"), "utf8"));
  const hub = join(dir, "hub");
  const id = world.long[0];
  for (let i = 0; ; i++) {
    const t = rows(hub, "thread").find((x) => x.id === id);
    if (t && Number(t.last_seq ?? 0) > 160 && !t.turn && t.state !== "running") break;
    if (i > 600) throw new Error("the long history was not told in time");
    await sleep(500);
  }
  let file = null;
  try {
    const { seedDeliverables } = await import("../deliverables-seed.mjs");
    file = seedDeliverables(hub);
  } catch (e) {
    console.log(`deliverable seed failed (panel drag skipped): ${e.message}`);
  }
  return { port, dir, hub, id, project: rows(hub, "thread").find((x) => x.id === id)?.project ?? null, file, demo };
}

// --------------------------------------------------------------------------------------------------------- in the page

// Before any of the app's scripts: the patches the ablations turn on, and the ResizeObserver tally.
const INIT = `(() => {
  globalThis.__PILL_TEST__ = true;
  const A = (window.__abl = { flags: {}, ro: { ms: 0, n: 0, skipped: 0, by: {} }, colw: 0, panew: 0, aria: 0 });
  const RO = window.ResizeObserver;
  if (RO) {
    window.ResizeObserver = class extends RO {
      constructor(cb) {
        const tag = String(new Error().stack || '').split('\\n').slice(1, 4).map((s) => s.trim().replace(/^at\\s+/, '').replace(/https?:\\/\\/[^/]+\\//g, '')).join(' < ').slice(0, 180);
        super(function (entries, obs) {
          if (A.flags.roOff && document.documentElement.dataset.resizing) { A.ro.skipped++; return; }
          const t = performance.now();
          try { return cb.call(this, entries, obs); }
          finally { const d = performance.now() - t; A.ro.ms += d; A.ro.n++; const b = (A.ro.by[tag] ??= { n: 0, ms: 0 }); b.n++; b.ms += d; }
        });
      }
    };
  }
  const sp = CSSStyleDeclaration.prototype.setProperty;
  CSSStyleDeclaration.prototype.setProperty = function (name, value, prio) {
    if (name === '--col-w') {
      A.colw++;
      if (A.flags.colwJs) {
        const app = document.querySelector('.app.r27');
        if (app && app.style === this) { this.removeProperty('--col-w'); return sp.call(this, 'grid-template-columns', '52px ' + value + ' minmax(0,1fr)'); }
      }
    }
    if (name === '--pane-w') { A.panew++; if (A.flags.noPaneW) return; }
    return sp.call(this, name, value, prio);
  };
  const sa = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (n, v) {
    if (n === 'aria-valuenow') { A.aria++; if (A.flags.noAria && this.classList && this.classList.contains('sb-split') && document.documentElement.dataset.resizing) return; }
    return sa.call(this, n, v);
  };
})()`;

/** Deletes every rule whose selector holds :has(), in every sheet and every group rule in it. */
const DROP_HAS = `(() => {
  let n = 0;
  const walk = (list, owner) => { for (let i = list.length - 1; i >= 0; i--) { const r = list[i]; if (r.cssRules && !(r instanceof CSSStyleRule)) walk(r.cssRules, r); else if (r.selectorText && r.selectorText.includes(':has(')) { owner.deleteRule(i); n++; } else if (r.cssRules && r.cssRules.length) walk(r.cssRules, r); } };
  for (const s of document.styleSheets) { try { walk(s.cssRules, s); } catch {} }
  return n;
})()`;

/** Deletes the @container rules whose container name is in `names` ("" for unnamed; "all" for every one). */
const DROP_CQ = (names) => `(() => {
  const want = ${J(names)};
  let n = 0;
  const nameOf = (r) => { const t = (r.containerName ?? (r.conditionText || '').trim().match(/^([a-z][\\w-]*)\\s*(?=\\(|$)/i)?.[1] ?? '') || ''; return /^(not|style)$/i.test(t) ? '' : t; };
  const walk = (list, owner) => { for (let i = list.length - 1; i >= 0; i--) { const r = list[i]; if (typeof CSSContainerRule !== 'undefined' && r instanceof CSSContainerRule) { if (want.includes('all') || want.includes(nameOf(r))) { owner.deleteRule(i); n++; continue; } } if (r.cssRules && r.cssRules.length) walk(r.cssRules, r); } };
  for (const s of document.styleSheets) { try { walk(s.cssRules, s); } catch {} }
  return n;
})()`;

/** Swaps every container-relative length in every rule for its viewport one (cqw/cqi to vw, cqh/cqb to vh). */
const CQ_UNITS = `(() => {
  let n = 0;
  const fix = (v) => v.replace(/(\\d)cq(w|i)\\b/g, '$1vw').replace(/(\\d)cq(h|b)\\b/g, '$1vh').replace(/(\\d)cqmin\\b/g, '$1vmin').replace(/(\\d)cqmax\\b/g, '$1vmax');
  const walk = (list) => { for (const r of list) { if (r.style) { for (let i = 0; i < r.style.length; i++) { const p = r.style[i]; const v = r.style.getPropertyValue(p); if (/\\dcq(w|i|h|b|min|max)\\b/.test(v)) { r.style.setProperty(p, fix(v), r.style.getPropertyPriority(p)); n++; } } } if (r.cssRules) walk(r.cssRules); } };
  for (const s of document.styleSheets) { try { walk(s.cssRules); } catch {} }
  return n;
})()`;

/** Which @container rules and cq units reach into the thread pane: each one's elements matched inside .th. */
const CQ_CENSUS = `(() => {
  const th = document.querySelector('.app.r27 > .th');
  const out = { rules: [], units: [], containersInTh: 0 };
  if (!th) return out;
  out.containersInTh = [...th.querySelectorAll('*')].filter((e) => getComputedStyle(e).containerType !== 'normal').length;
  const count = (sel) => { try { return [...document.querySelectorAll(sel)].filter((e) => th.contains(e)).length; } catch { return 0; } };
  const walk = (list, cq) => { for (const r of list) { if (typeof CSSContainerRule !== 'undefined' && r instanceof CSSContainerRule) walk(r.cssRules, (r.conditionText || '').slice(0, 60)); else if (r.selectorText) { const n = cq || /\\dcq(w|i|h|b|min|max)\\b/.test(r.cssText) ? count(r.selectorText) : 0; if (n) (cq ? out.rules : out.units).push({ cq, sel: r.selectorText.slice(0, 90), n }); if (r.cssRules) walk(r.cssRules, cq); } else if (r.cssRules) walk(r.cssRules, cq); } };
  for (const s of document.styleSheets) { try { walk(s.cssRules, ''); } catch {} }
  out.rules.sort((a, b) => b.n - a.n); out.units.sort((a, b) => b.n - a.n);
  out.ruleMatches = out.rules.reduce((m, r) => m + r.n, 0); out.rules = out.rules.slice(0, 25); out.units = out.units.slice(0, 15);
  return out;
})()`;

/** The main pane (Inbox): its size, its query containers and their names and widths, its rows, its markdown. */
const MAIN_CENSUS = `(() => {
  const main = document.querySelector('.app.r27 > .main');
  if (!main) return null;
  const all = [main, ...main.querySelectorAll('*')];
  const containers = all.map((e) => ({ e, s: getComputedStyle(e) })).filter(({ s }) => s.containerType !== 'normal').map(({ e, s }) => ({ el: e.tagName.toLowerCase() + '.' + [...e.classList].slice(0, 3).join('.'), type: s.containerType, name: s.containerName, w: Math.round(e.getBoundingClientRect().width) }));
  const grids = all.filter((e) => /grid/.test(getComputedStyle(e).display)).length;
  const flexes = all.filter((e) => /flex/.test(getComputedStyle(e).display)).length;
  const text = all.filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())).length;
  const cls = main.className;
  return { cls, elements: all.length, rows: main.querySelectorAll('li.akr').length, notices: main.querySelectorAll('li.akno').length, groups: main.querySelectorAll('.ng > *').length, grids, flexes, textEls: text, containers: containers.slice(0, 20), nContainers: containers.length, w: Math.round(main.getBoundingClientRect().width), h: Math.round(main.getBoundingClientRect().height), scrollH: main.scrollHeight };
})()`;

/** Makes the page live-dense: the turns' markdown blocks and the sidebar's rows cloned until the targets. */
const PAD = (target) => `(() => {
  const all = () => document.getElementsByTagName('*').length;
  const before = all();
  // Sidebar: 30+ rows, each with a two-line title.
  const rowsNow = () => document.querySelectorAll('.app.r27 > .col li').length;
  const li = document.querySelector('.app.r27 > .col li.trw') || document.querySelector('.app.r27 > .col li');
  let rowClones = 0;
  while (li && rowsNow() < 34 && rowClones < 60) {
    const c = li.cloneNode(true);
    c.removeAttribute('id'); c.setAttribute('data-pad', '');
    c.querySelectorAll('[id]').forEach((e) => e.removeAttribute('id'));
    li.parentElement.append(c); rowClones++;
  }
  // Turns: the richest markdown block (a table, a list, code) copied into the turns until the page is dense.
  const msgs = document.querySelector('.th .msgs');
  const table = msgs && msgs.querySelector('table');
  let block = table; while (block && block.parentElement && !(block.parentElement.querySelector(':scope > ul, :scope > pre, :scope > h3, :scope > ol'))) block = block.parentElement;
  const host = block && block.parentElement;
  let blockClones = 0;
  if (host) {
    const kids = [...host.children];
    while (all() < ${target} && blockClones < 400) {
      for (const k of kids) { const c = k.cloneNode(true); c.setAttribute('data-pad', ''); c.querySelectorAll('[id]').forEach((e) => e.removeAttribute('id')); host.append(c); }
      blockClones++;
    }
  }
  return { before, after: all(), rows: rowsNow(), rowClones, blockClones, turns: msgs ? msgs.querySelectorAll(':scope > [data-k]').length : 0, tables: document.querySelectorAll('.th table').length, pres: document.querySelectorAll('.th pre').length, cssRules: [...document.styleSheets].reduce((n, s) => { try { const c = (l) => [...l].reduce((m, r) => m + 1 + (r.cssRules ? c(r.cssRules) : 0), 0); return n + c(s.cssRules); } catch { return n; } }, 0) };
})()`;

/**
 * One drag, driven a frame at a time from the page: a press on `sel`, `moves` moves `step` px out (`dir`) and back, a
 * release where it began. Each frame split into script, forced style, forced layout and what follows to the next task.
 */
const DRAG = ({ sel, moves, step, dir, pointerType, widthOf }) => `(async () => {
  const A = window.__abl;
  const el = document.querySelector(${J(sel)});
  if (!el) return { error: 'no ' + ${J(sel)} };
  const r = el.getBoundingClientRect();
  const x0 = r.left + r.width / 2, y = Math.round(Math.min(r.top + r.height / 2, r.top + 300));
  const id = 41;
  const fire = (type, x, at) => (at || el).dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: ${J(pointerType)}, isPrimary: true, button: type === 'pointermove' ? -1 : 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y, bubbles: true, cancelable: true, composed: true }));
  const W = () => { const w = document.querySelector(${J(widthOf)}); return w ? Math.round(w.getBoundingClientRect().width) : -1; };
  const raf = () => new Promise((d) => requestAnimationFrame(d));
  const forced = () => { const t0 = performance.now(); getComputedStyle(document.documentElement).getPropertyValue('color'); const t1 = performance.now(); void document.body.offsetHeight; const t2 = performance.now(); return { style: t1 - t0, layout: t2 - t1, t2 }; };
  const nextTask = () => new Promise((d) => { const ch = new MessageChannel(); ch.port1.onmessage = () => d(performance.now()); ch.port2.postMessage(0); });
  await raf(); await raf();
  const colStart = W();
  // The press.
  let ro0 = A.ro.ms, ron0 = A.ro.n;
  const tD = performance.now(); fire('pointerdown', x0); const fd = forced(); const downScript = fd.t2 - tD - fd.style - fd.layout;
  const downPost = (await nextTask()) - fd.t2;
  const down = { script: downScript, style: fd.style, layout: fd.layout, post: downPost, ro: A.ro.ms - ro0, roN: A.ro.n - ron0 };
  await raf(); await raf();
  // The moves: one a frame. The app's own frame callback (registered as the move is heard) runs before 'tick', and
  // 'pre' (registered before the move) runs before both.
  const frames = [];
  let peak = colStart;
  await new Promise((done) => {
    let i = 0, x = x0, tPre = 0, lastTs = 0;
    const pre = () => { tPre = performance.now(); };
    const tick = (ts) => {
      const tA = performance.now();
      if (i > 0) {
        const f = forced();
        const rec = { i, ts, interval: lastTs ? ts - lastTs : 0, script: tA - tPre, style: f.style, layout: f.layout, roMs0: A.ro.ms, roN0: A.ro.n, colw0: A.colw };
        frames.push(rec);
        const ch = new MessageChannel();
        ch.port1.onmessage = () => { rec.post = performance.now() - f.t2; rec.ro = A.ro.ms - rec.roMs0; rec.roN = A.ro.n - rec.roN0; rec.cost = rec.script + rec.style + rec.layout + rec.post; rec.w = W(); };
        ch.port2.postMessage(0);
        if (i === ${moves / 2}) peak = W();
      }
      lastTs = ts;
      if (i >= ${moves}) { requestAnimationFrame(() => requestAnimationFrame(() => done())); return; }
      i++;
      x += i <= ${moves / 2} ? ${dir * step} : ${-dir * step};
      requestAnimationFrame(pre);
      fire('pointermove', x);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  // The release, where it began: then still for two frames running (the DOM and the width) before it is read.
  ro0 = A.ro.ms; ron0 = A.ro.n;
  const tU = performance.now(); fire('pointerup', x0); const fu = forced(); const upScript = fu.t2 - tU - fu.style - fu.layout;
  const upPost = (await nextTask()) - fu.t2;
  const up = { script: upScript, style: fu.style, layout: fu.layout, post: upPost, ro: A.ro.ms - ro0, roN: A.ro.n - ron0 };
  let last = '', same = 0;
  for (let n = 0; n < 120 && same < 2; n++) { await raf(); const now = document.getElementsByTagName('*').length + ':' + W(); same = now === last ? same + 1 : 0; last = now; }
  return { colStart, colPeak: peak, colEnd: W(), down, up, frames, colwWrites: A.colw, paneWrites: A.panew, ariaWrites: A.aria };
})()`;

/** The same drag from a real mouse (Playwright's), each frame's moves heard and widths drawn counted from the page. */
const REC_START = `(() => {
  const R = (window.__rec = { frames: [], moves: 0, on: true });
  window.addEventListener('pointermove', () => R.moves++, true);
  let last = 0, w = -1;
  const col = () => document.querySelector('.app.r27 > .col');
  (function f(ts) { if (!R.on) return; const nw = Math.round(col()?.getBoundingClientRect().width ?? -1); R.frames.push({ dt: last ? ts - last : 0, moves: R.moves, changed: nw !== w }); R.moves = 0; w = nw; last = ts; requestAnimationFrame(f); })(0);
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
    over8: cost.filter((c) => c > 8.3).length,
    frames: f.length,
    scriptP50: p("script"),
    styleP50: p("style"),
    layoutP50: p("layout"),
    postP50: p("post"),
    roMsP50: p("ro"),
    roNP50: p("roN"),
    ivP50: r1(pct(iv, 50)),
    ivP95: r1(pct(iv, 95)),
    downMs: sum(d.down),
    upMs: sum(d.up),
    down: Object.fromEntries(Object.entries(d.down).map(([k, v]) => [k, r1(v)])),
    up: Object.fromEntries(Object.entries(d.up).map(([k, v]) => [k, r1(v)])),
    moved: d.colPeak - d.colStart,
    back: d.colEnd - d.colStart,
    colwWrites: d.colwWrites,
    paneWrites: d.paneWrites,
  };
}

// ------------------------------------------------------------------------------------------------------------ the runs

async function openPage(browser, view, demo) {
  const ctx = await browser.newContext({ viewport: { width: view.width, height: view.height }, deviceScaleFactor: view.dsf, hasTouch: view.coarse, isMobile: view.coarse, ...(view.ua ? { userAgent: view.ua } : {}), colorScheme: "dark" });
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
  return { ctx, page, run, until, errors };
}

async function openThread(p, demo, screen = "thread") {
  await p.page.goto(`http://127.0.0.1:${demo.port}/?mode=ink`);
  await p.until(`typeof __pill !== 'undefined' && !!document.querySelector('.app.r27 > .col')`, 60_000);
  if (screen === "home") {
    await p.run(`(__pill.go({ project: null, screen: { kind: "none" } }), true)`);
    await p.until(`!!document.querySelector('.app.r27 > .th.home-th') && !!document.querySelector('.app.r27 > .sb-split')`, 30_000);
  } else if (screen === "needs") {
    await p.run(`(__pill.go({ project: null, screen: { kind: "needs" } }), true)`);
    await p.until(`!!document.querySelector('.app.r27 > .main') && !!document.querySelector('.app.r27 > .sb-split')`, 30_000);
  } else {
    await p.run(`(__pill.go({ project: ${J(demo.project)}, screen: { kind: "thread", id: ${J(demo.id)} } }), true)`);
    await p.until(`!!document.querySelector('.app.r27 > .th .msgs') && document.querySelectorAll('.th .msgs > [data-k]').length > 3 && !!document.querySelector('.th .msgs table') && !!document.querySelector('.app.r27 > .sb-split')`, 30_000);
  }
  await sleep(1500);
  return p.run(PAD(DOM_TARGET));
}

async function ablate(p, a) {
  if (a.flags) await p.run(`(Object.assign(window.__abl.flags, ${J(a.flags)}), true)`);
  if (a.css) await p.page.addStyleTag({ content: a.css });
  let note = null;
  if (a.js === "dropHas") note = { hasRulesDropped: await p.run(DROP_HAS) };
  for (const part of (a.js ?? "").split(";")) {
    if (part.startsWith("dropCq:")) note = { ...note, cqRulesDropped: await p.run(DROP_CQ(part.slice(7).split(",").map((x) => (x === "unnamed" ? "" : x)))) };
    if (part === "cqUnits") note = { ...note, cqUnitsSwapped: await p.run(CQ_UNITS) };
  }
  await p.run(`new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(d)))`);
  await sleep(300);
  return note;
}

async function sidebarCell(browser, view, demo, engine) {
  const out = [];
  for (const screen of SCREENS) for (const a of ABLATIONS) {
    for (let rep = 0; rep < (a.id === "base" ? REPEAT : 1); rep++) {
      const p = await openPage(browser, view, demo);
      try {
        const dom = await openThread(p, demo, screen);
        const note = await ablate(p, a);
        const domNow = await p.run(`document.getElementsByTagName('*').length`);
        const cfg = { sel: ".app.r27 > .sb-split", moves: MOVES, step: STEP, dir: 1, pointerType: view.coarse ? "touch" : "mouse", widthOf: ".app.r27 > .col" };
        await p.run(DRAG({ ...cfg, moves: 6 }));
        const d = await p.run(DRAG(cfg));
        if (d.error) throw new Error(d.error);
        const roBy = await p.run(`Object.entries(window.__abl.ro.by).sort((a, b) => b[1].ms - a[1].ms).slice(0, 8).map(([k, v]) => ({ at: k, n: v.n, ms: Math.round(v.ms * 10) / 10 }))`);
        const s = { engine, view: view.id, screen, ablation: a.id, rep, dom: domNow, pad: dom, ...summarize(d), ...(note ?? {}), roBy, errors: p.errors.slice(0, 5) };
        if (a.id === "base" && rep === 0 && CENSUS) {
          s.census = await p.run(CQ_CENSUS);
          console.log(`CENSUS ${engine} ${view.id} ${J(s.census)}`);
          if (screen !== "thread") {
            s.mainCensus = await p.run(MAIN_CENSUS);
            console.log(`MAIN_CENSUS ${engine} ${view.id} ${screen} ${J(s.mainCensus)}`);
          }
        }
        if (a.flags?.colwJs && !d.colwWrites) s.warning = "colw-js patch never saw a --col-w write: not applied";
        out.push(s);
        console.log(`${engine} ${view.id} ${screen} ${a.id}#${rep}: dom ${domNow} p50 ${s.p50} p95 ${s.p95} max ${s.max} >16.7 ${s.over16}/${s.frames} (script ${s.scriptP50} style ${s.styleP50} layout ${s.layoutP50} post ${s.postP50}; ro ${s.roNP50}x ${s.roMsP50}ms) iv ${s.ivP50}/${s.ivP95} down ${s.downMs} up ${s.upMs} moved ${s.moved} back ${s.back}`);
      } catch (e) {
        out.push({ engine, view: view.id, screen, ablation: a.id, rep, error: String(e?.message ?? e).slice(0, 500), errors: p.errors.slice(0, 5) });
        console.log(`${engine} ${view.id} ${a.id}: ERROR ${e?.message ?? e}`);
      } finally {
        await p.ctx.close();
      }
    }
  }
  return out;
}

/** The drag from a real mouse: Playwright's own moves, ~1 per 8ms, as fast as the protocol takes them. */
async function realMouse(browser, view, demo, engine) {
  const p = await openPage(browser, view, demo);
  try {
    await openThread(p, demo);
    const [x, y] = await p.run(`(() => { const r = document.querySelector('.app.r27 > .sb-split').getBoundingClientRect(); return [r.left + r.width / 2, Math.round(r.top + 300)]; })()`);
    await p.page.mouse.move(x, y);
    await p.page.mouse.down();
    await p.run(REC_START);
    const t0 = Date.now();
    for (let i = 1; i <= 48; i++) {
      await p.page.mouse.move(x + (i <= 24 ? i : 48 - i) * 4, y);
      await sleep(6);
    }
    const ms = Date.now() - t0;
    await p.page.mouse.up();
    const fr = await p.run(`(window.__rec.on = false, window.__rec.frames.slice(1))`);
    const dts = fr.map((f) => f.dt).filter((d) => d > 0);
    return { engine, view: view.id, sentMs: ms, frames: fr.length, dtP50: r1(pct(dts, 50)), dtP95: r1(pct(dts, 95)), dtMax: r1(Math.max(0, ...dts)), drawnFrames: fr.filter((f) => f.changed).length, movesPerFrameP50: pct(fr.map((f) => f.moves), 50), framesWithMoves: fr.filter((f) => f.moves > 0).length };
  } catch (e) {
    return { engine, view: view.id, error: String(e?.message ?? e).slice(0, 300) };
  } finally {
    await p.ctx.close();
  }
}

/** The file panel's edge, beside its thread (`--dl-w` on the pane): its drag split the same way. */
async function panelCell(browser, view, demo, engine) {
  if (!demo.file || view.coarse) return null;
  const out = [];
  for (const a of ABLATIONS.filter((x) => PANEL_ABLATIONS.includes(x.id))) {
    const p = await openPage(browser, view, demo);
    try {
      await p.page.goto(`http://127.0.0.1:${demo.port}/?mode=ink`);
      await p.until(`typeof __pill !== 'undefined' && !!document.querySelector('.app.r27 > .col')`, 60_000);
      await p.run(`(__pill.go({ project: ${J(demo.file.project)}, screen: { kind: "thread", id: ${J(demo.file.thread)} } }), true)`);
      const { openDeliverableBeside } = await import("../sidebar-resize-panel.mjs");
      await openDeliverableBeside({ run: p.run, until: p.until }, demo.file.deliverable);
      await p.until(`!!document.querySelector('.dlp[data-mode=beside] > .dlp-grip')`, 20_000);
      await sleep(1200);
      if (PANEL_PAD) await p.run(PAD(DOM_TARGET));
      await ablate(p, a);
      const cfg = { sel: ".dlp[data-mode=beside] > .dlp-grip", moves: MOVES, step: STEP, dir: -1, pointerType: "mouse", widthOf: ".dlp" };
      await p.run(DRAG({ ...cfg, moves: 6 }));
      const d = await p.run(DRAG(cfg));
      if (d.error) throw new Error(d.error);
      const s = { engine, view: view.id, ablation: a.id, dom: await p.run(`document.getElementsByTagName('*').length`), ...summarize(d) };
      out.push(s);
      console.log(`${engine} ${view.id} PANEL ${a.id}: dom ${s.dom} p50 ${s.p50} p95 ${s.p95} max ${s.max} >16.7 ${s.over16}/${s.frames} (style ${s.styleP50} layout ${s.layoutP50} post ${s.postP50}) moved ${s.moved}`);
    } catch (e) {
      out.push({ engine, view: view.id, ablation: a.id, error: String(e?.message ?? e).slice(0, 400) });
      console.log(`${engine} ${view.id} PANEL ${a.id}: ERROR ${e?.message ?? e}`);
    } finally {
      await p.ctx.close();
    }
  }
  return out;
}

function table(results) {
  const head = "| engine | view | screen | ablation | dom | cost p50 | p95 | max | >16.7 | >8.3 | script | style | layout | post | RO n/ms | rAF iv p50/p95 | down | up | moved |";
  const lines = [head, head.replace(/[^|]+/g, "---")];
  for (const s of results) {
    if (s.error) lines.push(`| ${s.engine} | ${s.view} | ${s.screen ?? ''} | ${s.ablation} | ERROR ${s.error.slice(0, 80)} |`);
    else lines.push(`| ${s.engine} | ${s.view} | ${s.screen ?? ''} | ${s.ablation}${s.rep ? `#${s.rep}` : ""} | ${s.dom} | ${s.p50} | ${s.p95} | ${s.max} | ${s.over16}/${s.frames} | ${s.over8}/${s.frames} | ${s.scriptP50} | ${s.styleP50} | ${s.layoutP50} | ${s.postP50} | ${s.roNP50}/${s.roMsP50} | ${s.ivP50}/${s.ivP95} | ${s.downMs} | ${s.upMs} | ${s.moved} |`);
  }
  return lines.join("\n");
}

async function main() {
  const req = createRequire(join(resolve(process.env.PLAYWRIGHT_DIR || "/tmp/pw-webkit"), "package.json"));
  const pw = req("playwright");
  const demo = await startDemo();
  console.log(`demo up: thread ${demo.id}, file ${J(demo.file)}`);
  const report = { started: new Date().toISOString(), moves: MOVES, step: STEP, sidebar: [], panel: [], realMouse: [], browsers: {} };
  try {
    for (const engine of ENGINES) {
      const browser = await pw[engine].launch();
      report.browsers[engine] = browser.version();
      try {
        for (const view of VIEWS) {
          report.sidebar.push(...(await sidebarCell(browser, view, demo, engine)));
          if (!NO_REAL) report.realMouse.push(await realMouse(browser, view, demo, engine));
          const pc = await panelCell(browser, view, demo, engine);
          if (pc) report.panel.push(...pc);
          writeFileSync(OUT, J(report, null, 1));
        }
      } finally {
        await browser.close();
      }
    }
  } finally {
    demo.demo.kill("SIGTERM");
  }
  report.table = table(report.sidebar);
  report.panelTable = table(report.panel);
  writeFileSync(OUT, J(report, null, 1));
  writeFileSync(OUT.replace(/\.json$/, ".md"), `# Sidebar resize ablation\n\n${J(report.browsers)}\n\n## Sidebar edge\n\n${report.table}\n\n## File panel edge\n\n${report.panelTable}\n\n## Real mouse\n\n\`\`\`\n${report.realMouse.map((r) => J(r)).join("\n")}\n\`\`\`\n`);
  console.log("\n" + report.table + "\n\n" + report.panelTable + "\n");
  for (const r of report.realMouse) console.log("REAL", J(r));
  const roTop = report.sidebar.filter((s) => s.ablation === "base" && s.roBy).map((s) => ({ engine: s.engine, view: s.view, roBy: s.roBy.slice(0, 5) }));
  console.log("RO_TOP", J(roTop));
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(2);
  },
);
