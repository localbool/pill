// Which container queries and container units resolve to a screen's pane (`.app.r27 > .th`, `> .main`, `> .sh`): for
// every @container rule and every rule holding a cq* length, the elements it matches whose query container is the
// pane itself (waves/active #30331, round 2, option A: the panes stop being query containers, so whatever reads them
// has to be read another way first). Walked over Home, Inbox, every thread of the rich + realistic seed (and a file
// beside its thread) at Desktop 1440x900, iPad 834x1194 and Phone 390x844 (`--views` adds `phone-land` 844x390 and
// `phone-kb` 390x500), in Chrome's engine (the same resolution rules as WebKit's) or `--engine webkit`. The frame itself
// counts as a pane (`frame`): a phone's frame was a query container too (itm_01MADGC702TKDTENNP4TVFYRE7).
//
//   PLAYWRIGHT_DIR=<folder with node_modules/playwright> node test/webkit-qa/pane-cq-census.mjs --out <file.json> [--max 120]
//
// Needs `npm run build` (dist/) and the hub and stand-in node in pill/target/release.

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
const OUT = resolve(arg("out", join(tmpdir(), "pane-cq-census.json")));
const MAX = Number(arg("max", "120"));
const DIST = arg("dist", "");
const ENGINE = arg("engine", "chromium");
let PROJECT = null;
const VIEWS = [
  { id: "desktop", width: 1440, height: 900, coarse: false, dsf: 1 },
  { id: "ipad", width: 834, height: 1194, coarse: true, dsf: 1 },
  { id: "phone", width: 390, height: 844, coarse: true, dsf: 1 },
  // A phone on its side (still \`.phn\`: a finger on a screen whose short side is a phone's) and one the keys shorten.
  { id: "phone-land", width: 844, height: 390, coarse: true, dsf: 1 },
  { id: "phone-kb", width: 390, height: 500, coarse: true, dsf: 1 },
].filter((v) => (arg("views", "desktop,ipad,phone") ?? "").split(",").includes(v.id));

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

export async function startRichDemo({ dist = DIST, long = true } = {}) {
  const port = await freePort();
  const dir = mkdtempSync(join(tmpdir(), "pill-pane-cq-"));
  const args = [join(APP, "demo/run.mjs"), "--port", String(port), "--dir", dir, "--threads", "0", "--rich", "--realistic", ...(long ? ["--long", "1", "--entries", "60"] : []), ...(dist ? ["--dist", resolve(dist)] : [])];
  const demo = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  demo.stderr.on("data", (d) => (log += d));
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error(`the demo did not start in 300s: ${log.slice(-3000)}`)), 300_000);
    demo.stdout.on("data", (d) => {
      log += d;
      if (String(d).includes("app: http")) clearTimeout(t), res();
    });
    demo.on("exit", (c) => (clearTimeout(t), rej(new Error(`the demo stopped (${c}): ${log.slice(-3000)}`))));
  });
  // Settled: the realistic threads told their first turns.
  for (let i = 0; i < 240 && !log.includes("realistic: settled"); i++) await sleep(500);
  const hub = join(dir, "hub");
  let file = null;
  try {
    const { seedDeliverables } = await import("../deliverables-seed.mjs");
    file = seedDeliverables(hub);
  } catch (e) {
    console.log(`deliverable seed failed: ${e.message}`);
  }
  return { port, dir, hub, file, demo, log: () => log };
}

/** In the page: every rule that resolves a container query or a container unit to a pane, with what it matched. */
export const CENSUS = `(() => {
  const paneOf = new Map();
  for (const e of document.querySelectorAll('.app.r27 > .th, .app.r27 > .main, .app.r27 > .sh')) paneOf.set(e, e.classList.contains('sh') ? 'sh' : e.classList.contains('main') ? (e.classList.contains('akn') ? 'main(akn)' : 'main') : (e.classList.contains('home-th') ? 'th(home)' : 'th'));
  // Inbox's list is a query container of its own inside its pane (um-needs), resized with it on every frame of a drag.
  for (const e of document.querySelectorAll('.app.r27 > .main.akn .akn-l')) paneOf.set(e, 'akn-l');
  // The frame itself (a phone's \`.app.r27.phn\` was board9a's inline-size container, itm_01MADGC702TKDTENNP4TVFYRE7):
  // whatever resolves to it, the sidebar's column, the rail and the frame's sheets included, is listed as \`frame\`.
  for (const e of document.querySelectorAll('.app.r27')) paneOf.set(e, 'frame');
  const cs = new Map();
  const st = (e) => { let s = cs.get(e); if (!s) { const c = getComputedStyle(e); s = { t: c.containerType || 'normal', n: (c.containerName || 'none').split(/\\s+/) }; cs.set(e, s); } return s; };
  const nearest = (e, name, both, self) => {
    for (let a = self ? e : e.parentElement; a; a = a.parentElement) {
      const s = st(a);
      if (s.t === 'normal') continue;
      if (name && !s.n.includes(name)) continue;
      if (both && s.t !== 'size') continue;
      return a;
    }
    return null;
  };
  const PSEUDO_EL = /::?(before|after|placeholder|marker|selection|first-line|first-letter|backdrop|file-selector-button|-webkit-[\\w-]+|-moz-[\\w-]+|scrollbar[\\w-]*|cue|part\\([^)]*\\)|slotted\\([^)]*\\)|view-transition[\\w-]*(\\([^)]*\\))?)/g;
  const DYN = /:(hover|active|focus-visible|focus-within|focus|visited|target|user-invalid|user-valid|autofill|-webkit-autofill)\\b/g;
  const clean = (sel) => sel.replace(PSEUDO_EL, '').replace(DYN, '').replace(/:not\\(\\s*\\)/g, '').replace(/:is\\(\\s*\\)/g, '*');
  const qsa = (sel) => { for (const s of [clean(sel), sel]) { try { return [...document.querySelectorAll(s || '*')]; } catch {} } return []; };
  const out = new Map();
  const ancestorsOfPanes = new Set();
  for (const p of paneOf.keys()) for (let a = p.parentElement; a; a = a.parentElement) if (st(a).t !== 'normal') ancestorsOfPanes.add(a.tagName + '.' + [...a.classList].join('.') + ':' + st(a).t);
  const note = (kind, cond, sel, e, q, extra) => {
    const pane = paneOf.get(q);
    const key = kind + '|' + cond + '|' + sel;
    let r = out.get(key);
    if (!r) out.set(key, (r = { kind, cond, sel: sel.slice(0, 300), viaPane: {}, viaOther: 0, n: 0, ...(extra || {}) }));
    r.n++;
    if (pane) r.viaPane[pane] = (r.viaPane[pane] || 0) + 1;
    else r.viaOther++;
  };
  const CQU = /\\d(cqw|cqi|cqh|cqb|cqmin|cqmax)\\b/;
  const full = (sel, parent) => !parent ? sel : sel.split(',').map((s) => s.includes('&') ? s.replace(/&/g, ':is(' + parent + ')') : ':is(' + parent + ') ' + s).join(',');
  const walk = (list, cq, parentSel) => {
    for (const r of list) {
      if (typeof CSSContainerRule !== 'undefined' && r instanceof CSSContainerRule) {
        const cond = (r.conditionText || '').trim();
        let name = r.containerName ?? (cond.match(/^([a-z_-][\\w-]*)\\s*(?=\\(|$)/i)?.[1] || '');
        if (/^(not|style|scroll-state)$/i.test(name)) name = '';
        const both = /height|block-size|orientation|aspect-ratio/.test(cond.replace(/^[\\w-]+/, ''));
        walk(r.cssRules, { cond, name, both }, parentSel);
        continue;
      }
      if (r.selectorText !== undefined && r.style) {
        const sel = full(r.selectorText, parentSel);
        const hasU = CQU.test(r.style.cssText);
        if (cq || hasU) {
          const els = qsa(sel);
          const pe = PSEUDO_EL.test(sel); PSEUDO_EL.lastIndex = 0;
          for (const e of els) {
            if (![...paneOf.keys()].some((p) => p === e || p.contains(e))) continue;
            if (cq) note('query', cq.cond, sel, e, nearest(e, cq.name, cq.both, pe));
            if (hasU) {
              const props = [...r.style].filter((p) => CQU.test(r.style.getPropertyValue(p)));
              const custom = props.some((p) => p.startsWith('--'));
              const both = props.some((p) => /\\d(cqh|cqb|cqmin|cqmax)\\b/.test(r.style.getPropertyValue(p)));
              note('unit', cq ? cq.cond : '', sel, e, nearest(e, '', both, pe), { props: props.join(' '), custom });
            }
          }
        }
        if (r.cssRules && r.cssRules.length) walk(r.cssRules, cq, sel);
        continue;
      }
      if (r.cssRules) walk(r.cssRules, cq, parentSel);
    }
  };
  for (const s of document.styleSheets) { try { walk(s.cssRules, null, ''); } catch {} }
  return { rules: [...out.values()].filter((r) => Object.keys(r.viaPane).length), ancestorsOfPanes: [...ancestorsOfPanes], panes: [...paneOf.values()] };
})()`;

async function main() {
  const req = createRequire(join(resolve(process.env.PLAYWRIGHT_DIR || "/tmp/pw-webkit"), "package.json"));
  const pw = req("playwright");
  const demo = await startRichDemo();
  const all = rows(demo.hub, "thread").filter((t) => !t.archived_at);
  const threads = all.slice(0, MAX);
  PROJECT = all.find((t) => t.project)?.project ?? null;
  console.log(`demo up: ${threads.length} threads`);
  const union = new Map();
  const ancestors = new Set();
  const visited = [];
  const browser = await pw[ENGINE].launch();
  try {
    for (const view of VIEWS) {
      const ctx = await browser.newContext({ viewport: { width: view.width, height: view.height }, deviceScaleFactor: view.dsf, hasTouch: view.coarse, isMobile: view.coarse, colorScheme: "dark" });
      await ctx.addInitScript("globalThis.__PILL_TEST__ = true;");
      const page = await ctx.newPage();
      const run = (e) => page.evaluate(e);
      const until = async (expr, ms = 20_000) => {
        const end = Date.now() + ms;
        for (;;) {
          const v = await page.evaluate(expr).catch(() => null);
          if (v) return v;
          if (Date.now() > end) return null;
          await sleep(80);
        }
      };
      await page.goto(`http://127.0.0.1:${demo.port}/?mode=ink`);
      await until(`typeof __pill !== 'undefined' && !!document.querySelector('.app.r27')`, 60_000);
      const states = [
        ["home", `__pill.go({ project: null, screen: { kind: "none" } })`],
        ["needs", `__pill.go({ project: null, screen: { kind: "needs" } })`],
        // Inbox with its Snoozed and Settled groups open, then with a notice read (its sheet), then one project's.
        ["needs:open", `(__pill.go({ project: null, screen: { kind: "needs" } }), setTimeout(() => document.querySelectorAll('.app.r27 > .main.akn .fw[aria-expanded=false]').forEach((b) => b.click()), 400))`],
        ["needs:notice", `(__pill.go({ project: null, screen: { kind: "needs" } }), setTimeout(() => document.querySelector('.app.r27 > .main.akn .akno-face')?.click(), 400))`],
        ...(PROJECT ? [["needs:project", `__pill.go({ project: ${J(PROJECT)}, screen: { kind: "needs" } })`]] : []),
        ...threads.map((t) => [`thread:${t.title}`, `__pill.go({ project: ${J(t.project ?? null)}, screen: { kind: "thread", id: ${J(t.id)} } })`]),
      ];
      for (const [name, go] of states) {
        await run(`(${go}, true)`).catch(() => null);
        await until(`!!document.querySelector('.app.r27 > .th, .app.r27 > .main')`, 10_000);
        await sleep(name.startsWith("needs:") ? 1200 : 700);
        const c = await run(CENSUS).catch((e) => ({ error: String(e) }));
        if (c.error) {
          console.log(`${view.id} ${name}: ${c.error.slice(0, 200)}`);
          continue;
        }
        visited.push(`${view.id}:${name}`);
        for (const a of c.ancestorsOfPanes) ancestors.add(a);
        for (const r of c.rules) {
          const key = `${r.kind}|${r.cond}|${r.sel}`;
          const u = union.get(key) ?? { ...r, viaPane: {}, viaOther: 0, n: 0, states: [] };
          for (const [k, v] of Object.entries(r.viaPane)) u.viaPane[k] = (u.viaPane[k] ?? 0) + v;
          u.viaOther += r.viaOther;
          u.n += r.n;
          if (u.states.length < 6) u.states.push(`${view.id}:${name}`);
          union.set(key, u);
        }
      }
      // A file beside its thread (desktop only: beside needs 900px of pane).
      if (demo.file && view.id === "desktop") {
        try {
          await run(`(__pill.go({ project: ${J(demo.file.project)}, screen: { kind: "thread", id: ${J(demo.file.thread)} } }), true)`);
          const { openDeliverableBeside } = await import("../sidebar-resize-panel.mjs");
          await openDeliverableBeside({ run, until: async (e, ms) => { const v = await until(e, ms); if (!v) throw new Error("not in time"); return v; } }, demo.file.deliverable);
          await until(`!!document.querySelector('.dlp[data-mode=beside]')`, 20_000);
          await sleep(1200);
          const c = await run(CENSUS);
          visited.push(`${view.id}:file-beside`);
          for (const r of c.rules) {
            const key = `${r.kind}|${r.cond}|${r.sel}`;
            const u = union.get(key) ?? { ...r, viaPane: {}, viaOther: 0, n: 0, states: [] };
            for (const [k, v] of Object.entries(r.viaPane)) u.viaPane[k] = (u.viaPane[k] ?? 0) + v;
            u.viaOther += r.viaOther;
            u.n += r.n;
            if (u.states.length < 6) u.states.push(`${view.id}:file-beside`);
            union.set(key, u);
          }
        } catch (e) {
          console.log(`file beside: ${e.message}`);
        }
      }
      await ctx.close();
    }
  } finally {
    await browser.close();
    demo.demo.kill("SIGTERM");
  }
  const rulesOut = [...union.values()].sort((a, b) => b.n - a.n);
  const report = { visited: visited.length, ancestorsOfPanes: [...ancestors], rules: rulesOut };
  writeFileSync(OUT, J(report, null, 1));
  console.log(`visited ${visited.length} states; ancestors of panes that are containers: ${J([...ancestors])}`);
  for (const r of rulesOut) console.log(`CQ ${r.kind} viaPane=${J(r.viaPane)} other=${r.viaOther} | ${r.cond} | ${r.sel.slice(0, 160)}${r.props ? ` | ${r.props}${r.custom ? " (custom)" : ""}` : ""} | e.g. ${r.states[0]}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    () => process.exit(0),
    (e) => {
      console.error(e);
      process.exit(2);
    },
  );
}
