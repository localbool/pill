// A real (Playwright) drag of a file panel's edge beside a spreadsheet, probed and pictured mid-drag, for the owner's
// sign-off of itm_01MAAJN9XPYPKJ6D4Q9CAQK13V (the reading column and the file's contents wait for the release).
// For each build, engine, view and theme: widening (440 -> 560) and narrowing (560 -> 400) held mid-drag, and the
// settled release; each step logs the panel's width, the surface's, the pane's --dl-w and the reading column's box. With
// Find open (desktop), the point where the panel overlaps the column must be the panel's (it is drawn over Find's bar).
//
//   PLAYWRIGHT_DIR=<folder> node test/webkit-qa/file-panel-drag-probe.mjs --after <dist> [--before <dist>] --out <folder>
//
// Exits 1 when any cell could not be driven or a check failed, 0 otherwise.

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
const OUT = resolve(arg("out", join(tmpdir(), "file-panel-drag-probe")));
const BUILDS = Object.fromEntries(
  [
    ["after", arg("after", join(APP, "dist"))],
    ["before", arg("before", "")],
  ]
    .filter(([, d]) => d)
    .map(([k, d]) => [k, resolve(d)]),
);
const ENGINES = arg("engines", "chromium,webkit").split(",").filter(Boolean);
const VIEWS = [
  { id: "desktop", width: 1440, height: 900, coarse: false },
  { id: "ipad-landscape", width: 1194, height: 834, coarse: true, fallback: { width: 1376, height: 1032 } },
];
const THEMES = [
  { mode: "ink", theme: "dark" },
  { mode: "paper", theme: "light" },
];
mkdirSync(OUT, { recursive: true });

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
  const dir = mkdtempSync(join(tmpdir(), "pill-drag-probe-"));
  const demo = spawn(process.execPath, [join(APP, "demo/run.mjs"), "--port", String(port), "--dir", dir, "--threads", "0", "--realistic", "--dist", dist], { stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  demo.stderr.on("data", (d) => (log += d));
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error(`the demo did not start: ${log.slice(-2000)}`)), 240_000);
    demo.stdout.on("data", (d) => {
      log += d;
      if (String(d).includes("app: http")) clearTimeout(t), res();
    });
    demo.on("exit", (c) => (clearTimeout(t), rej(new Error(`the demo stopped (${c}): ${log.slice(-2000)}`))));
  });
  const { seedDeliverables } = await import("../deliverables-seed.mjs");
  return { port, file: seedDeliverables(join(dir, "hub")), demo };
}

const STATE = `(() => {
  const th = document.querySelector('.app.r27 > .th.pane'), dlp = document.querySelector('.dlp'), cs = th && getComputedStyle(th);
  const surf = dlp?.querySelector('.dlv, .dlv-state-shell');
  const col = th?.querySelector('.msgs [data-k]') ?? th?.querySelector('.msgs > *');
  const r = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.width)]; };
  return { shield: !!document.querySelector('.sb-shield[data-on]'), dragging: dlp?.hasAttribute('data-dragging') ?? false, dlp: r(dlp), surface: r(surf), dlw: cs?.getPropertyValue('--dl-w').trim(), turn: r(col), mode: dlp?.dataset.mode };
})()`;

const frames = (page) => page.evaluate(`new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(d)))`);

async function openFile(page, demo, theme, panel) {
  const until = async (expr, ms = 30_000) => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await page.evaluate(expr).catch(() => null);
      if (v) return v;
      if (Date.now() > end) throw new Error(`not in time: ${expr.slice(0, 160)}`);
      await sleep(80);
    }
  };
  await page.goto(`http://127.0.0.1:${demo.port}/?mode=${theme.mode}`);
  await page.evaluate(`(localStorage.setItem('dl.panel', ${J(String(panel))}), true)`);
  await page.goto(`http://127.0.0.1:${demo.port}/?mode=${theme.mode}`);
  await until(`typeof __pill !== 'undefined' && !!document.querySelector('.app.r27')`, 60_000);
  await page.evaluate(`(__pill.go({ project: ${J(demo.file.project)}, screen: { kind: "thread", id: ${J(demo.file.thread)} } }), true)`);
  const { openDeliverableBeside } = await import("../sidebar-resize-panel.mjs");
  await openDeliverableBeside({ run: (e) => page.evaluate(e), until }, demo.file.deliverable);
  await until(`document.querySelectorAll('.dlv-grid tbody tr').length > 10 && !!document.querySelector('.dlp[data-mode=beside] > .dlp-grip')`);
  await page.evaluate(`document.fonts.ready.then(() => true)`);
  await sleep(1200);
}

/** One drag by `dx` (negative widens), held mid-drag for a picture, then let go there. */
async function drag(page, dx, shot) {
  const g = await page.evaluate(`(() => { const r = document.querySelector('.dlp[data-mode=beside] > .dlp-grip').getBoundingClientRect(); return [r.left + r.width / 2, r.top + 300]; })()`);
  const log = [{ step: "rest", ...(await page.evaluate(STATE)) }];
  await page.mouse.move(g[0], g[1]);
  await page.mouse.down();
  const n = 12;
  for (let i = 1; i <= n; i++) await page.mouse.move(g[0] + (dx * i) / n, g[1]);
  await frames(page);
  await sleep(120);
  log.push({ step: `mid ${dx}`, ...(await page.evaluate(STATE)) });
  if (shot) await page.screenshot({ path: shot });
  return {
    log,
    async release(settledShot) {
      await page.mouse.up();
      await frames(page);
      await sleep(400);
      log.push({ step: "released", ...(await page.evaluate(STATE)) });
      if (settledShot) await page.screenshot({ path: settledShot });
      return log;
    },
  };
}

async function main() {
  const req = createRequire(join(resolve(process.env.PLAYWRIGHT_DIR || "/tmp/pw-perf"), "package.json"));
  const pw = req("playwright");
  const report = [];
  let bad = 0;
  const fail = (what) => {
    bad++;
    console.log(`FAIL ${what}`);
  };
  for (const [which, dist] of Object.entries(BUILDS)) {
    const demo = await startDemo(dist);
    try {
      for (const engine of ENGINES) {
        const browser = await pw[engine].launch();
        try {
          for (const view of VIEWS) {
            // Main's build is pictured on the desktop only, for comparison.
            if (which === "before" && view.id !== "desktop") continue;
            for (const theme of THEMES) {
              const tag = `${which}-${engine}-${view.id}-${theme.theme}`;
              let size = { width: view.width, height: view.height };
              for (let attempt = 0; attempt < 2; attempt++) {
                const ctx = await browser.newContext({ viewport: size, deviceScaleFactor: 2, hasTouch: view.coarse, isMobile: view.coarse, colorScheme: theme.theme });
                await ctx.addInitScript(`globalThis.__PILL_TEST__ = true`);
                const page = await ctx.newPage();
                try {
                  // Widening 440 -> 560, held, then let go there: the settled state.
                  await openFile(page, demo, theme, 440);
                  const w = await drag(page, -120, join(OUT, `${tag}-widen-mid.png`));
                  const wl = await w.release(join(OUT, `${tag}-settled-560.png`));
                  // Narrowing 560 -> 400, held, then let go.
                  const nd = await drag(page, 160, join(OUT, `${tag}-narrow-mid.png`));
                  const nl = await nd.release(null);
                  const row = { tag, size, widen: wl, narrow: nl };
                  if (which === "after") {
                    const [wr, wm, ws] = wl;
                    const [, nm, ns] = nl;
                    if (!(wm.dragging && wm.dlw === wr.dlw && wm.surface?.[1] === wr.surface?.[1] && wm.dlp?.[1] > wr.dlp?.[1])) fail(`${tag} widen mid: the panel follows, the column and the surface hold ${J(wm)} vs rest ${J(wr)}`);
                    if (!(!ws.dragging && ws.dlw === `${ws.dlp?.[1]}px` && ws.surface?.[1] < ws.dlp?.[1] + 2 && ws.surface?.[1] > ws.dlp?.[1] - 3)) fail(`${tag} widen released: the column and the surface take the new width ${J(ws)}`);
                    if (!(nm.dragging && nm.dlp?.[1] < ws.dlp?.[1] && nm.surface?.[1] === ws.surface?.[1])) fail(`${tag} narrow mid: the surface holds while the panel narrows ${J(nm)}`);
                    if (!(!ns.dragging && ns.dlw === `${ns.dlp?.[1]}px`)) fail(`${tag} narrow released ${J(ns)}`);
                  }
                  // Find open (desktop, dark): the overlap mid-drag is the panel's, not Find's bar.
                  if (view.id === "desktop" && theme.theme === "dark") {
                    let opened = await page.evaluate(`(() => { const b = document.querySelector('.th .tf-open'); if (!b || !b.getClientRects().length) return false; b.click(); return true; })()`);
                    if (!opened) {
                      await page.evaluate(`(document.querySelector('.th .msgs')?.focus?.(), true)`);
                      await page.keyboard.press("Control+f");
                      opened = true;
                    }
                    await sleep(600);
                    const dock = await page.evaluate(`(() => { const d = document.querySelector('.tf-dock .tf-bar, .tf-bar'); if (!d) return null; const r = d.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right), Math.round(r.top + r.height / 2)]; })()`);
                    if (opened && dock) {
                      const f = await drag(page, -200, join(OUT, `${tag}-find-widen-mid.png`));
                      const hit = await page.evaluate(`(() => { const d = document.querySelector('.dlp').getBoundingClientRect(); const x = Math.round(d.left + 24), y = ${dock[2]}; const sh = document.querySelector('.sb-shield'); const was = sh.style.display; sh.style.display = 'none'; const e = document.elementFromPoint(x, y); sh.style.display = was; return { x, y, inPanel: !!e?.closest('.dlp'), in: e ? e.tagName + '.' + [...e.classList].slice(0, 2).join('.') : null }; })()`);
                      await f.release(null);
                      row.find = { dock, hit };
                      if (which === "after" && !hit.inPanel) fail(`${tag} find: mid-drag the overlap is not the panel's ${J(hit)}`);
                    } else row.find = { skipped: !opened ? "no Find control" : "no Find bar" };
                  }
                  report.push(row);
                  for (const l of [...wl, ...nl]) console.log(`${tag} ${J(l)}`);
                  if (row.find) console.log(`${tag} find ${J(row.find)}`);
                  break;
                } catch (e) {
                  const msg = String(e?.message ?? e);
                  if (attempt === 0 && view.fallback && /dlp-grip|not in time/.test(msg)) {
                    console.log(`${tag}: no panel beside at ${size.width}x${size.height}, trying ${view.fallback.width}x${view.fallback.height}`);
                    size = view.fallback;
                    continue;
                  }
                  fail(`${tag} ERROR ${msg.slice(0, 300)}`);
                  break;
                } finally {
                  await ctx.close();
                }
              }
            }
          }
        } finally {
          await browser.close();
        }
      }
    } finally {
      demo.demo.kill("SIGTERM");
    }
  }
  writeFileSync(join(OUT, "probe.json"), J(report, null, 1));
  console.log(`DRAG-PROBE ${bad ? `${bad} FAILED` : "all passed"}`);
  return bad ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e);
    process.exit(2);
  },
);
