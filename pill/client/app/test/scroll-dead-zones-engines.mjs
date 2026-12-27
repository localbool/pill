// The walk of scroll-dead-zones-browser.test.mjs in Playwright's WebKit (an iPhone's, an iPad's, a Mac's engine) and
// Chromium, with a picture of each screen kept. Exits 1 when a point does not scroll.
//   PLAYWRIGHT_DIR=… node test/scroll-dead-zones-engines.mjs <folder> [--engine webkit|chromium] [--dist <build>]

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseAppPort, rows } from "./browser.mjs";
import { FRAMES, GUIDE, GUIDE_HUB, SCREENS, deadPoints } from "./scroll-dead-zones-lib.mjs";

const J = JSON.stringify;
const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(process.argv[2] ?? "scroll-dead-zones");
const arg = (n) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : "");
const engines = arg("--engine") ? [arg("--engine")] : ["webkit", "chromium"];
mkdirSync(out, { recursive: true });
const pw = createRequire(process.env.PLAYWRIGHT_DIR ? join(resolve(process.env.PLAYWRIGHT_DIR), "package.json") : import.meta.url)("playwright");
const kids = [];
const dirs = [];
const demo = (flags, env = {}) =>
  new Promise((res, rej) => {
    const dir = mkdtempSync(join(tmpdir(), "pill-dead-zones-"));
    dirs.push(dir);
    const p = spawn(process.execPath, [resolve(here, "../demo/run.mjs"), "--port", "0", "--dir", dir, ...flags, ...(arg("--dist") ? ["--dist", resolve(arg("--dist"))] : [])], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    kids.push(p);
    let said = "";
    p.stderr.on("data", (d) => (said += d));
    p.stdout.on("data", (d) => {
      const port = parseAppPort((said += d));
      if (port) res({ port, hub: join(dir, "hub") });
    });
    p.on("exit", (c) => rej(new Error(`the demo stopped (${c}): ${said.slice(-1500)}`)));
  });
const notes = { runs: [], wrong: [] };
try {
  const [full, guide] = await Promise.all([demo(["--lean", "--quiet"]), demo(["--bare"], { PILL_DEMO_HUB_ENV: GUIDE_HUB })]);
  const thread = rows(full.hub, "thread").find((t) => t.project);
  const walk = async (engine, f, mode) => {
    const browser = await pw[engine].launch();
    try {
      const ctx = await browser.newContext({ viewport: { width: f.width, height: f.height }, hasTouch: f.finger, deviceScaleFactor: 2 });
      await ctx.addInitScript("globalThis.__PILL_TEST__ = true;");
      const page = await ctx.newPage();
      const io = { run: (e) => page.evaluate(e), wheel: async (x, y, dx, dy) => (await page.mouse.move(x, y), await page.mouse.wheel(dx, dy)) };
      const see = async (name, pane, column) => {
        await page.waitForTimeout(700);
        const where = `${engine} ${f.name} ${mode} ${name}`;
        await page.screenshot({ path: join(out, `${where.replaceAll(" ", "-")}.png`) });
        const r = await deadPoints(io, pane, column);
        notes.runs.push({ where, version: browser.version(), ...r });
        if (r.error || r.dead.length || r.scrollers !== 1 || r.wide > 0) notes.wrong.push(`${where}: ${J(r)}`);
      };
      const open = async (port) => {
        await page.goto(`http://127.0.0.1:${port}/?mode=${mode}#/`);
        await page.waitForFunction(`typeof __pill !== 'undefined' && __pill.the().status.caughtUp && !!document.querySelector('.app.r27, .onb')`, null, { timeout: 60_000 });
      };
      await open(full.port);
      for (const s of SCREENS({ project: thread.project, thread: thread.id })) {
        await page.evaluate(`(__pill.go(${J(s.at)}), true)`);
        await page.waitForFunction(`!!document.querySelector(${J(s.pane)})?.querySelector(${J(s.column)})`, null, { timeout: 20_000 });
        await see(s.name, s.pane, s.column);
      }
      await open(guide.port);
      await page.evaluate(`(__pill.onboarding.open(${J(GUIDE.step)}), true)`);
      await page.waitForFunction(`document.querySelector('.ofl-main')?.dataset.step === ${J(GUIDE.step)}`, null, { timeout: 20_000 });
      await see(GUIDE.name, GUIDE.pane, GUIDE.column);
    } catch (e) {
      notes.wrong.push(`${engine} ${f.name} ${mode}: ${e}`);
    } finally {
      await browser.close();
    }
  };
  for (const engine of engines) for (const mode of ["ink", "paper"]) await Promise.all(FRAMES.map((f) => walk(engine, f, mode)));
} finally {
  for (const k of kids) k.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 1500));
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
writeFileSync(join(out, "notes.json"), JSON.stringify(notes, null, 1));
for (const r of notes.runs) console.log(`${r.where}: ${r.points} points, ${r.dead?.length} dead, ${r.scrollers} scroller (${r.version})`);
for (const w of notes.wrong) console.log("WRONG", w.slice(0, 700));
process.exit(notes.wrong.length ? 1 : 0);
