// "Add to Applications" in WebKit, the engine Pill's Linux app draws its page with (WebKitGTK): the real app on its demo
// hub in Playwright's WebKit, the shell's AppImage stood in as in appimage-shots.mjs (Chrome, every state and size).
// What an engine could draw otherwise is held here: the card by its own width (a container query), the confirm in the
// middle of the window, though it is asked for in a container, and a path cut in its folder and never at its end.
// A picture of each is kept; it exits 1 when one is wrong.
//   PLAYWRIGHT_DIR=… node test/appimage-webkit.mjs <folder> [--dist <build>]
// (PLAYWRIGHT_DIR: a folder where `npm i playwright && npx playwright install --with-deps webkit` ran.)

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseAppPort } from "./browser.mjs";

const J = JSON.stringify;
const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(process.argv[2] ?? "appimage-webkit");
const dist = process.argv.includes("--dist") ? resolve(process.argv[process.argv.indexOf("--dist") + 1]) : "";
mkdirSync(out, { recursive: true });

const HOME = "/home/maya";
const STATE = {
  state: "not_added", move_mode: "move", home: HOME, running_from: `${HOME}/Downloads/Pill-v1.0.1-linux-aarch64.AppImage`, canonical_path: `${HOME}/.local/bin/Pill.AppImage`, current_version: "1.0.1",
  other_copy: false, copy_there: false, other_version: null, can_replace: false, external_entry: null, bytes_done: null, bytes_total: null, bytes_needed: null, bytes_free: null, error_code: null, error_folder: null,
  prompt: true, busy: false, just_added: false, original_kept: null,
};
const SHELL = `(() => {
  globalThis.__PILL_TEST__ = true;
  try { localStorage.setItem('pill.welcome-seen', '1'); } catch (e) {}
  const heard = new Set();
  const s = (window.__ai = { state: ${J(STATE)}, move(to) { Object.assign(s.state, to); for (const cb of heard) cb({ ...s.state }); return true; } });
  const now = () => Promise.resolve({ ...s.state });
  window.__PILL_TEST_APPIMAGE__ = { version: 1, getState: now, add: now, restart: now, remove: now, undoRemove: now, dismiss: now, ackNotice: now, onState: (cb) => (heard.add(cb), () => heard.delete(cb)) };
})();`;

const wrong = [];
const hold = (where, ok, why) => void (ok || wrong.push(`${where}: ${J(why)}`));
let demo, dir, browser;
try {
  const require = createRequire(process.env.PLAYWRIGHT_DIR ? join(resolve(process.env.PLAYWRIGHT_DIR), "package.json") : import.meta.url);
  const { webkit } = require("playwright");
  dir = mkdtempSync(join(tmpdir(), "pill-appimage-webkit-"));
  // Not quiet: its busy discussions keep threads at work, so Restart asks first.
  demo = spawn(process.execPath, [resolve(here, "../demo/run.mjs"), "--port", "0", "--dir", dir, "--realistic", ...(dist ? ["--dist", dist] : [])], { env: { ...process.env, PILL_DEMO_HUB_ENV: J({ PILL_HUB_FEATURES: "redpill" }) }, stdio: ["ignore", "pipe", "pipe"] });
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
  browser = await webkit.launch();
  console.log(`WebKit ${browser.version()}`);
  for (const [name, width, height, tall] of [["desktop", 1440, 900, 56], ["tiled", 834, 900, 100], ["narrow", 390, 600, 116]]) {
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 });
    try {
      await ctx.addInitScript(SHELL);
      const page = await ctx.newPage();
      const shot = (what) => page.screenshot({ path: join(out, `${name}-${what}.png`) });
      await page.goto(`http://127.0.0.1:${port}/?mode=ink#/`);
      await page.waitForFunction(`document.querySelector('.aip')?.dataset.appimage === 'not_added'`, null, { timeout: 90_000 });
      await page.waitForTimeout(500);
      await shot("card");
      const card = await page.evaluate(`(() => { const r = document.querySelector('.aip-c').getBoundingClientRect(); const x = document.querySelector('.aip-x').getBoundingClientRect(); return { width: Math.round(r.width), height: Math.round(r.height), inside: r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, close: x.right <= r.right && x.top >= r.top }; })()`);
      hold(`${name} card`, Math.abs(card.height - tall) <= 1 && card.inside && card.close, card);
      await page.evaluate(`__ai.move({ state: 'restart_pending' })`);
      await page.waitForFunction(`document.querySelector('.aip')?.dataset.appimage === 'restart_pending'`);
      await page.locator(".aip-a button", { hasText: "Restart" }).click();
      await page.waitForFunction(`!!document.querySelector('.pcf') && getComputedStyle(document.querySelector('.pcf')).opacity === '1'`, null, { timeout: 10_000 });
      await page.waitForTimeout(400);
      await shot("confirm");
      const confirm = await page.evaluate(`(() => { const r = document.querySelector('.pcf').getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(innerWidth - r.right), top: Math.round(r.top), bottom: Math.round(innerHeight - r.bottom) }; })()`);
      hold(`${name} confirm`, Math.abs(confirm.left - confirm.right) <= 2 && Math.abs(confirm.top - confirm.bottom) <= 2 && confirm.top > 0, confirm);
      await page.goto(`http://127.0.0.1:${port}/?mode=ink&at=settings#/settings/general`);
      await page.waitForFunction(`!!document.querySelector('[data-applications]')`, null, { timeout: 60_000 });
      await page.evaluate(`document.querySelector('[data-applications]').scrollIntoView({ block: 'center' })`);
      await page.waitForTimeout(400);
      await shot("settings");
      const paths = await page.evaluate(`[...document.querySelectorAll('.apl-p, .apl-l')].map((p) => { const e = p.querySelector('.apl-e') ?? p; const r = e.getBoundingClientRect(), row = p.closest('.us-row').getBoundingClientRect(); return { text: p.textContent, whole: e.scrollWidth <= e.clientWidth + 1 && r.right <= row.right + 1 && r.left >= row.left - 1 }; })`);
      hold(`${name} paths`, paths.length === 2 && paths.every((p) => p.whole && p.text.endsWith(".AppImage")), paths);
    } catch (e) {
      wrong.push(`${name}: ${String(e?.message ?? e).split("\n")[0]}`);
    } finally {
      await ctx.close();
    }
  }
} catch (e) {
  wrong.push(String(e?.stack ?? e));
} finally {
  await browser?.close();
  demo?.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 1_500));
  if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
for (const w of wrong) console.log(`WRONG ${w}`);
console.log(wrong.length ? `${wrong.length} wrong` : "all as it should be");
process.exit(wrong.length ? 1 : 0);
