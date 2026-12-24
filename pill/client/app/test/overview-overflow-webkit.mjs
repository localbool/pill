// The overviews held to the screen's width in WebKit, the engine the owner's iPhone and iPad draw them in
// (itm_01MAGNNACKGQ63BBJDH67ZJP35): the real app on its demo hub in Playwright's WebKit, the same rows, measures and
// rules as overview-overflow.test.mjs (Chrome), a picture of each kept. Each measure goes to webkit-notes.json; it
// exits 1 when one is wrong.
//   PLAYWRIGHT_DIR=… node test/overview-overflow-webkit.mjs <folder> [--dist <build>]
// (PLAYWRIGHT_DIR: a folder where `npm i playwright && npx playwright install --with-deps webkit` ran.)

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseAppPort } from "./browser.mjs";
import { DRAWN, MEASURE, OVERLAY, SCREENS, SHAPE, seedOverviews, wrongs } from "./overview-overflow-seed.mjs";

const J = JSON.stringify;
const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(process.argv[2] ?? "overview-overflow-webkit");
const dist = process.argv.includes("--dist") ? resolve(process.argv[process.argv.indexOf("--dist") + 1]) : "";
mkdirSync(out, { recursive: true });

const DEVICES = [
  { name: "phone-320", width: 320, height: 568, mobile: true },
  { name: "phone-360", width: 360, height: 800, mobile: true },
  { name: "phone-375", width: 375, height: 667, mobile: true },
  { name: "phone", width: 390, height: 844, mobile: true },
  { name: "phone-max", width: 440, height: 956, mobile: true },
  { name: "phone-landscape", width: 667, height: 375, mobile: true },
  { name: "tablet", width: 834, height: 1194, mobile: true },
  { name: "tablet-landscape", width: 1194, height: 834, mobile: true },
  { name: "desktop", width: 1440, height: 900, mobile: false },
  { name: "window", width: 480, height: 800, mobile: false },
];

const notes = { webkit: null, runs: [], wrong: [] };
let demo, dir, browser;
try {
  const require = createRequire(process.env.PLAYWRIGHT_DIR ? join(resolve(process.env.PLAYWRIGHT_DIR), "package.json") : import.meta.url);
  const { webkit } = require("playwright");
  dir = mkdtempSync(join(tmpdir(), "pill-overview-webkit-"));
  demo = spawn(process.execPath, [resolve(here, "../demo/run.mjs"), "--port", "0", "--dir", dir, "--bare", ...(dist ? ["--dist", dist] : [])], { stdio: ["ignore", "pipe", "pipe"] });
  let said = "";
  demo.stderr.on("data", (d) => (said += d));
  const port = await new Promise((res, rej) => {
    let text = "";
    demo.stdout.on("data", (d) => {
      text += d;
      const p = parseAppPort(text);
      if (p) res(p);
    });
    demo.on("error", rej);
    demo.on("exit", (c) => rej(new Error(`the demo stopped (${c}): ${said.slice(-2000)}`)));
  });
  const s = seedOverviews(join(dir, "hub"));
  browser = await webkit.launch();
  notes.webkit = browser.version();
  for (const d of DEVICES)
    for (const mode of ["ink", "paper"]) {
      const ctx = await browser.newContext({ viewport: { width: d.width, height: d.height }, isMobile: d.mobile, hasTouch: d.mobile, deviceScaleFactor: 2 });
      try {
        await ctx.addInitScript("globalThis.__PILL_TEST__ = true;");
        const page = await ctx.newPage();
        await page.goto(`http://127.0.0.1:${port}/?mode=${mode}#/`);
        await page.waitForFunction(`typeof __pill !== 'undefined' && __pill.the().status.caughtUp && !!document.querySelector('.app.r27')`, null, { timeout: 60_000 });
        await page.evaluate(OVERLAY(s));
        const phone = await page.evaluate(`!!document.querySelector('.app.phn')`);
        for (const side of ["ltr", "rtl"])
          for (const screen of SCREENS(s, phone)) {
            const where = `${d.name} ${mode} ${side} ${screen.name}`;
            await page.evaluate(`(__pill.go(${J(screen.go)}), true)`);
            await page.waitForFunction(DRAWN(screen), null, { timeout: 20_000 });
            await page.evaluate(SHAPE(side, 0));
            const m = await page.evaluate(MEASURE);
            notes.runs.push({ where, ...m });
            for (const w of wrongs(m)) notes.wrong.push(`${where} (pane ${m.pane}, list ${m.list}): ${w}`);
            await page.screenshot({ path: join(out, `webkit-${d.name}-${screen.name}-${mode}${side === "rtl" ? "-rtl" : ""}.png`) });
          }
      } finally {
        await ctx.close();
      }
    }
} catch (e) {
  notes.wrong.push(String(e?.stack ?? e));
} finally {
  await browser?.close().catch(() => {});
  if (demo && demo.exitCode === null) {
    const gone = new Promise((r) => demo.once("exit", r));
    demo.kill("SIGTERM");
    await Promise.race([gone, new Promise((r) => setTimeout(r, 5_000))]);
    demo.kill("SIGKILL");
  }
  if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
writeFileSync(join(out, "webkit-notes.json"), JSON.stringify(notes, null, 1));
console.log(`webkit ${notes.webkit}: ${notes.runs.length} looks, ${notes.wrong.length} wrong`);
for (const w of notes.wrong) console.log(w);
process.exitCode = notes.wrong.length || !notes.runs.length ? 1 : 0;
