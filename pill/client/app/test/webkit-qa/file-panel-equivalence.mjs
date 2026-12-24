// The file panel's spreadsheet drawn the same before and after a change (itm_01MAAJN9XPYPKJ6D4Q9CAQK13V): the same
// seeded workbook ("Q4 budget.xlsx", deliverables-seed.mjs) opened from its card in two demos, one serving each build,
// at Desktop 1440x900 (mouse; the panel beside the thread at 360, 440, 560 and 720), Tablet 834x1194 and Phone 390x844
// (a finger), in Ink and Paper, in Chromium and WebKit. For each: every element of the file's surface (its box, and the
// computed styles that draw it) compared one to one, and the surface's pixels compared in the page (a canvas each).
// Each state's pictures are kept, both builds', for the UI quality gate's Layer 2.
//
// Deterministic by construction (itm_01MAE694HGEK4XTG9X1AMHD2KK): the workbook is seeded with no proposal waiting, so its
// card's crop opens the editable head (rev 2) whether or not the card has read the file yet (with rev 3 proposed it opened
// the head before that read and the proposal, View only, after); the panel's width is set before the page's first
// script, so each state is one navigation (a second `goto` while the first boot still ran was "interrupted" in WebKit),
// and a navigation the page cuts short is waited out and tried again; a state is pictured only once the file's bar says
// the same words for frames running, and a proposal opened instead of the head fails the state by name.
//
//   PLAYWRIGHT_DIR=<folder> node test/webkit-qa/file-panel-equivalence.mjs --before <dist> --after <dist> --out <folder>
//
// Exits 0 when every state matched (no element and no pixel apart), 1 when any differed or could not be reached.

import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, "../..");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const OUT = resolve(arg("out", join(tmpdir(), "file-panel-equivalence")));
const BUILDS = { before: resolve(arg("before", join(APP, "dist"))), after: resolve(arg("after", join(APP, "dist"))) };
const ENGINES = arg("engines", "chromium,webkit").split(",").filter(Boolean);
mkdirSync(join(OUT, "png"), { recursive: true });

const VIEWS = [
  { id: "desktop", width: 1440, height: 900, coarse: false, panel: [360, 440, 560, 720] },
  { id: "tablet", width: 834, height: 1194, coarse: true, panel: [440] },
  { id: "phone", width: 390, height: 844, coarse: true, panel: [440] },
];
const MODES = [
  { id: "ink", theme: "dark" },
  { id: "paper", theme: "light" },
];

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

async function startDemo(dist) {
  const port = await freePort();
  const dir = mkdtempSync(join(tmpdir(), "pill-file-panel-eq-"));
  const demo = spawn(process.execPath, [join(APP, "demo/run.mjs"), "--port", String(port), "--dir", dir, "--threads", "0", "--realistic", "--dist", dist], { stdio: ["ignore", "pipe", "pipe"] });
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
  const { seedDeliverables } = await import("../deliverables-seed.mjs");
  const file = seedDeliverables(join(dir, "hub"), { proposal: false });
  // Two committed revisions and no proposal: the head is the only revision the card can open.
  if (file.proposal || file.revs.length !== 2 || file.head !== file.revs[1]) throw new Error(`the seed left more than the head to open: ${J(file.revs)} proposal ${J(file.proposal)}`);
  return { port, file, demo };
}

/**
 * The file opened from its card, never the card's own inline crop (a `.dlv` too, inside `.dlc`, with no bar and its own
 * grid): the panel's beside the thread, else (a tablet or phone, Full screen with no panel) the first one outside a card.
 */
const OPENED = `(document.querySelector('.dlp .dlv') ?? [...document.querySelectorAll('.dlv')].find((g) => !g.closest('.dlc')) ?? null)`;

/** Every element of the file's surface, in document order: its box and the computed styles that draw it. */
const SNAPSHOT = `(() => {
  const root = document.querySelector('.dlp') || ${OPENED};
  if (!root) return null;
  const P = ['display','position','width','height','min-width','max-width','padding-left','padding-right','padding-top','padding-bottom','margin-left','margin-right','font-size','font-weight','line-height','color','background-color','border-left-width','border-top-width','border-left-color','text-align','white-space','overflow-x','overflow-y','visibility','opacity','z-index','gap','grid-template-columns','flex-wrap','left','top','box-shadow','transform'];
  const r1 = (x) => Math.round(x * 10) / 10;
  const out = [];
  for (const el of [root, ...root.querySelectorAll('*')]) {
    if (el.closest('style,script')) continue;
    const b = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const id = el.tagName.toLowerCase() + (el.getAttribute('class') ? '.' + el.getAttribute('class').trim().split(/\\s+/).join('.') : '') + (el.dataset.col ? '[c' + el.dataset.col + ']' : '') + (el.dataset.r ? '[r' + el.dataset.r + ']' : '') + (el.dataset.cell ? '[' + el.dataset.cell + ']' : '');
    out.push([id, r1(b.left), r1(b.top), r1(b.width), r1(b.height), P.map((p) => cs.getPropertyValue(p)).join('|')]);
  }
  const s = root.querySelector('.dlv-grid-wrap');
  return { n: out.length, els: out, scroll: s ? [s.scrollWidth, s.scrollHeight, s.clientWidth, s.clientHeight] : null, P, box: (() => { const b = root.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; })() };
})()`;

function compareSnap(a, b) {
  if (!a || !b) return { diffs: [`missing: before ${!!a} after ${!!b}`], n: 0 };
  const diffs = [];
  if (a.n !== b.n) diffs.push(`elements: before ${a.n} after ${b.n}`);
  if (J(a.scroll) !== J(b.scroll)) diffs.push(`scroller: before ${J(a.scroll)} after ${J(b.scroll)}`);
  const n = Math.min(a.els.length, b.els.length);
  for (let i = 0; i < n && diffs.length < 40; i++) {
    const x = a.els[i];
    const y = b.els[i];
    if (x[0] !== y[0]) {
      diffs.push(`#${i} element: ${x[0]} vs ${y[0]}`);
      continue;
    }
    const geo = [1, 2, 3, 4].filter((k) => Math.abs(x[k] - y[k]) > 0.15);
    if (geo.length) diffs.push(`#${i} ${x[0]} box: ${J(x.slice(1, 5))} vs ${J(y.slice(1, 5))}`);
    if (x[5] !== y[5]) {
      const xs = x[5].split("|");
      const ys = y[5].split("|");
      const props = a.P.filter((_, k) => xs[k] !== ys[k]).map((p) => `${p}: ${xs[a.P.indexOf(p)]} -> ${ys[a.P.indexOf(p)]}`);
      diffs.push(`#${i} ${x[0]} style: ${props.join("; ")}`);
    }
  }
  return { diffs, n };
}

/** A navigation the page cut short (WebKit's "interrupted by another navigation", Chromium's ERR_ABORTED). */
const CUT_SHORT = /interrupted|NS_BINDING_ABORTED|ERR_ABORTED|frame was detached/i;

/** `page.goto(url)`, waited out and tried again (three times at most) when a navigation of the page's own cuts it short. */
async function gotoSettled(page, url, tries = 3) {
  for (let n = 1; ; n++) {
    try {
      return await page.goto(url);
    } catch (e) {
      if (n >= tries || !CUT_SHORT.test(String(e?.message ?? e))) throw e;
      await page.waitForLoadState("load").catch(() => null);
      await sleep(250 * n);
    }
  }
}

/** What the open file draws, as one string: its elements, its width, its bar's words and its save state. */
const SETTLE = `(() => { const g = ${OPENED}; return document.getElementsByTagName('*').length + ':' + (g ? g.getBoundingClientRect().width : 0) + ':' + (g?.querySelector('.dlv-bar')?.textContent ?? '') + ':' + (g?.querySelector('.dlv-save')?.className ?? ''); })()`;

async function openFile(page, demo, view, mode, width) {
  // The panel's width before the app's first script reads it: one navigation, never a second over a boot still running.
  await page.addInitScript(`try { localStorage.setItem('dl.panel', ${J(String(width))}); } catch {}`);
  await gotoSettled(page, `http://127.0.0.1:${demo.port}/?mode=${mode.id}`);
  const until = async (expr, ms = 30_000) => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await page.evaluate(expr).catch(() => null);
      if (v) return v;
      if (Date.now() > end) throw new Error(`not in time: ${expr.slice(0, 160)}`);
      await sleep(80);
    }
  };
  await until(`typeof __pill !== 'undefined' && !!document.querySelector('.bd .app')`, 60_000);
  await page.evaluate(`(__pill.go({ project: ${J(demo.file.project)}, screen: { kind: "thread", id: ${J(demo.file.thread)} } }), true)`);
  const crop = `document.querySelector(${J(`.dlc[data-deliverable=${J(demo.file.deliverable)}] .dlc-crop`)})`;
  await until(`(async () => { const t = ${crop}; if (!t) return false; const pane = t.closest('.th'); if (!pane || pane.clientWidth < 100) return false; t.scrollIntoView({ block: 'center' }); await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); return t.getClientRects().length > 0; })()`);
  // Wide enough for beside: wait for the pane's measure first (ThreadLayout starts at zero).
  if (!view.coarse) await until(`(${crop}?.closest('.th')?.clientWidth ?? 0) >= 900`);
  await page.evaluate(`(${crop}.click(), true)`);
  await until(`(${OPENED}?.querySelectorAll('.dlv-grid tbody tr').length ?? 0) > 10`, 30_000);
  // Still: the same elements, width, bar words and save state for six frames and 600ms running (the bar's words, read
  // from the hub, come last), within 10s.
  const settled = await page.evaluate(`(async () => { await document.fonts.ready; const end = performance.now() + 10000; let last = '', same = 0, since = performance.now(); while (performance.now() < end && !(same >= 6 && performance.now() - since >= 600)) { await new Promise(requestAnimationFrame); const now = ${SETTLE}; if (now === last) same++; else (same = 0, since = performance.now()); last = now; } return same >= 6 && performance.now() - since >= 600; })()`);
  // The head, editable: never the proposal (rev 3, View only) the card's crop opens once it has read one, nor read-only.
  const save = await page.evaluate(`${OPENED}?.querySelector('.dlv-save')?.className ?? ''`);
  if (/\bis-(proposed|readonly)\b/.test(save)) throw new Error(`opened ${/proposed/.test(save) ? "a proposal" : "a read-only revision"}, not the editable head (${save})`);
  if (!view.coarse) await page.mouse.move(view.width - 2, view.height - 2);
  await sleep(500);
  return { save, settled };
}

/** Pixels apart between two PNGs, compared in a page (a canvas each): count, and the largest channel gap. */
async function pixelDiff(browser, a, b) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  try {
    return await page.evaluate(
      async ([x, y]) => {
        const load = (b64) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = "data:image/png;base64," + b64; });
        const [i1, i2] = await Promise.all([load(x), load(y)]);
        if (i1.width !== i2.width || i1.height !== i2.height) return { size: [i1.width, i1.height, i2.width, i2.height], px: -1 };
        const data = (img) => { const c = document.createElement("canvas"); c.width = img.width; c.height = img.height; const g = c.getContext("2d"); g.drawImage(img, 0, 0); return g.getImageData(0, 0, c.width, c.height).data; };
        const d1 = data(i1), d2 = data(i2);
        let px = 0, gap = 0;
        for (let k = 0; k < d1.length; k += 4) {
          const m = Math.max(Math.abs(d1[k] - d2[k]), Math.abs(d1[k + 1] - d2[k + 1]), Math.abs(d1[k + 2] - d2[k + 2]));
          if (m > 0) { px++; gap = Math.max(gap, m); }
        }
        return { px, gap, of: d1.length / 4 };
      },
      [a.toString("base64"), b.toString("base64")],
    );
  } finally {
    await ctx.close();
  }
}

async function main() {
  const req = createRequire(join(resolve(process.env.PLAYWRIGHT_DIR || "/tmp/pw-perf"), "package.json"));
  const pw = req("playwright");
  const demos = { before: await startDemo(BUILDS.before), after: await startDemo(BUILDS.after) };
  const report = { started: new Date().toISOString(), states: [], browsers: {} };
  let bad = 0;
  try {
    for (const engine of ENGINES) {
      const browser = await pw[engine].launch();
      report.browsers[engine] = browser.version();
      try {
        for (const view of VIEWS) {
          for (const mode of MODES) {
            for (const width of view.panel) {
              const tag = `${engine}-${view.id}-${view.width}x${view.height}${view.coarse ? "-coarse" : ""}-${mode.theme}${view.coarse ? "" : `-panel${width}`}`;
              const got = {};
              try {
                for (const which of ["before", "after"]) {
                  const ctx = await browser.newContext({ viewport: { width: view.width, height: view.height }, deviceScaleFactor: 2, hasTouch: view.coarse, isMobile: view.coarse, colorScheme: mode.theme });
                  await ctx.addInitScript(`globalThis.__PILL_TEST__ = true`);
                  const page = await ctx.newPage();
                  try {
                    const opened = await openFile(page, demos[which], view, mode, width);
                    const snap = await page.evaluate(SNAPSHOT);
                    const clip = snap?.box && { x: Math.max(0, snap.box.x), y: Math.max(0, snap.box.y), width: Math.min(view.width, snap.box.w), height: Math.min(view.height, snap.box.h) };
                    const png = await page.screenshot(clip && clip.width > 0 && clip.height > 0 ? { clip } : {});
                    writeFileSync(join(OUT, "png", `${tag}-${which}.png`), png);
                    if (which === "after") await page.screenshot({ path: join(OUT, "png", `${tag}-after-full.png`) });
                    // Mid-drag, for the sign-off (not compared: the change is that the reading column waits for the
                    // release): the panel's edge pressed and moved 120px wider, then let go.
                    if (!view.coarse && width === 440) {
                      const g = await page.evaluate(`(() => { const r = document.querySelector('.dlp[data-mode=beside] > .dlp-grip')?.getBoundingClientRect(); return r ? [r.left + r.width / 2, r.top + 300] : null; })()`);
                      if (g) {
                        await page.mouse.move(g[0], g[1]);
                        await page.mouse.down();
                        for (let i = 1; i <= 12; i++) await page.mouse.move(g[0] - i * 10, g[1]);
                        await page.evaluate(`new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(d)))`);
                        await sleep(150);
                        await page.screenshot({ path: join(OUT, "png", `${tag}-${which}-drag-mid.png`) });
                        await page.mouse.up();
                        await page.evaluate(`new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(d)))`);
                        await sleep(300);
                        await page.screenshot({ path: join(OUT, "png", `${tag}-${which}-drag-released.png`) });
                      }
                    }
                    got[which] = { snap, png, opened };
                  } finally {
                    await ctx.close();
                  }
                }
                const cmp = compareSnap(got.before.snap, got.after.snap);
                const pix = await pixelDiff(browser, got.before.png, got.after.png);
                const same = !cmp.diffs.length && pix.px === 0;
                if (!same) bad++;
                report.states.push({ tag, same, elements: cmp.n, diffs: cmp.diffs, pixels: pix, opened: { before: got.before.opened, after: got.after.opened } });
                console.log(`${same ? "SAME" : "DIFF"} ${tag}: ${cmp.n} elements, ${cmp.diffs.length} apart; pixels ${J(pix)}; opened ${J([got.before.opened, got.after.opened].map((o) => `${o.save || "-"}${o.settled ? "" : " (unsettled)"}`))}${cmp.diffs.length ? "\n    " + cmp.diffs.slice(0, 8).join("\n    ") : ""}`);
              } catch (e) {
                bad++;
                report.states.push({ tag, error: String(e?.message ?? e).slice(0, 400) });
                console.log(`ERROR ${tag}: ${e?.message ?? e}`);
              }
            }
          }
        }
      } finally {
        await browser.close();
      }
    }
  } finally {
    for (const d of Object.values(demos)) d.demo.kill("SIGTERM");
  }
  writeFileSync(join(OUT, "equivalence.json"), J(report, null, 1));
  console.log(`EQUIVALENCE ${report.states.length - bad}/${report.states.length} same`);
  return bad ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e);
    process.exit(2);
  },
);
