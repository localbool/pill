// The shared Sheet pictured in the real app (a demo hub, Chrome): Desktop 1440x900, Tablet 834x1194 and 1194x834 and
// Phone 390x844 (a finger), each Dark and Light. At rest (`<surface>-<mode>.png`), and its way in stopped at five moments
// of it (`<surface>-<mode>-in-<ms>.png`). `--against <folder>`: an earlier run's pictures, each held to be the same
// pixel for pixel; how many differ is said and exits 1. Each at rest is held to a redraw of itself as well. With PLAYWRIGHT_DIR (a folder with node_modules/playwright and its
// WebKit) the same sheet opens in Safari's engine too, which draws the iPhone, iPad and Mac apps: `webkit-….png`, and
// nothing of the way in may be held there either.
//
//   CHROME=… node test/sheet-paint-shots.mjs <folder> [--against <folder>]

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pngPixels } from "./docs-paper-selection-probe.mjs";
import { MISSING, SURFACES, openOn, openSheet, picture, seen, sleep, toSettings } from "./sheet-paint-lib.mjs";

const out = resolve(process.argv[2] ?? "shots/sheet-paint");
const against = process.argv.includes("--against") ? resolve(process.argv[process.argv.indexOf("--against") + 1]) : null;
mkdirSync(out, { recursive: true });
const STOPPED = ".u-sheet-in, .u-scrim { animation-play-state: paused !important }";
const OPEN = "(__pill.integrations.openSetup({ integration: 'github' }), true)";
const HELD = "[...document.querySelectorAll('.u-sheet-in, .u-scrim')].flatMap((e) => e.getAnimations().map((a) => a.animationName + ':' + a.playState))";
let bad = 0;

/** How many pixels two pictures draw differently (-1: not the same size). */
function apartBy(a, b) {
  const [p, q] = [pngPixels(a), pngPixels(b)];
  if (p.w !== q.w || p.h !== q.h) return -1;
  let n = 0;
  for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) if (p.rgb(x, y).some((v, i) => v !== q.rgb(x, y)[i])) n++;
  return n;
}
function keep(name, png) {
  writeFileSync(join(out, name), png);
  const was = against && join(against, name);
  if (!was || !existsSync(was)) return;
  const n = apartBy(png, readFileSync(was));
  if (n) bad++;
  console.log(`${n ? "DIFFERS" : "SAME"} ${name}${n ? ` (${n} pixels)` : ""}`);
}

for (const [surface, s] of Object.entries(SURFACES)) {
  const app = await openOn(surface);
  try {
    for (const mode of ["dark", "paper"]) {
      const at = `${surface}-${mode === "paper" ? "light" : "dark"}`;
      const all = s.rise === "u-up" ? 320 : 160;
      await toSettings(app, { mode, css: STOPPED });
      await app.run(OPEN);
      await app.until("!!document.querySelector('.u-sheet-in .u-sheet-f')", 15_000);
      await app.run("(document.activeElement?.blur?.(), true)");
      await sleep(800);
      for (const part of [0, 0.25, 0.5, 0.75, 0.95]) {
        const ms = Math.round(all * part);
        await app.run(`(document.querySelectorAll('.u-sheet-in, .u-scrim').forEach((e) => e.getAnimations().forEach((a) => (a.currentTime = ${ms}))), true)`);
        await sleep(150);
        keep(`${at}-in-${String(ms).padStart(3, "0")}.png`, await picture(app));
      }
      await toSettings(app, { mode });
      await openSheet(app);
      await sleep(800);
      const held = await app.run(HELD);
      const { png, missing } = await seen(app);
      keep(`${at}.png`, png);
      if (missing > MISSING) bad++;
      console.log(`${missing > MISSING ? "NOT DRAWN" : "DRAWN"} ${at}: ${missing}% changed by a redraw, held at rest ${JSON.stringify(held)}`);
    }
  } finally {
    await app.close();
  }
}

if (process.env.PLAYWRIGHT_DIR) {
  const pw = createRequire(join(resolve(process.env.PLAYWRIGHT_DIR), "package.json"))("playwright");
  const browser = await pw.webkit.launch();
  const app = await openOn("desktop");
  try {
    for (const [surface, s] of Object.entries(SURFACES))
      for (const mode of ["dark", "paper"]) {
        const ctx = await browser.newContext({ viewport: { width: s.width, height: s.height }, deviceScaleFactor: 2, ...(s.touch ? { hasTouch: true, isMobile: true } : {}), colorScheme: mode === "paper" ? "light" : "dark" });
        await ctx.addInitScript("globalThis.__PILL_TEST__ = true;");
        const page = await ctx.newPage();
        await page.goto(`http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/`);
        await page.waitForFunction("typeof __pill !== 'undefined' && !!document.querySelector('.col') && __pill.the().status.caughtUp === true", null, { timeout: 60_000 });
        await page.evaluate("(__pill.go({ project: null, screen: { kind: 'settings-page', area: 'integrations', path: ['github'] } }), true)");
        await page.waitForFunction("!!document.querySelector('.us-page')?.textContent", null, { timeout: 30_000 });
        await page.evaluate(OPEN);
        await page.waitForFunction("!!document.querySelector('.u-sheet-in .u-sheet-f')", null, { timeout: 30_000 });
        await sleep(1500);
        const held = await page.evaluate(HELD);
        const at = `webkit-${surface}-${mode === "paper" ? "light" : "dark"}`;
        writeFileSync(join(out, `${at}.png`), await page.screenshot({ animations: "allow" }));
        if (held.length) bad++;
        console.log(`${held.length ? "HELD" : "CLEAR"} ${at} (WebKit ${browser.version()}): ${JSON.stringify(held)}`);
        await ctx.close();
      }
  } finally {
    await app.close();
    await browser.close();
  }
}
console.log(bad ? `FAIL: ${bad}` : "PASS");
process.exit(bad ? 1 : 0);
