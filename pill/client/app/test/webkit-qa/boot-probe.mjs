// Why the app does not boot under the demo: its console, its errors, its failed requests and its state after 45s, in
// Chrome's engine (`--dist` a build; HEAD's by default).
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { startRichDemo } from "./pane-cq-census.mjs";

const arg = (n, f) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : f; };
const req = createRequire(join(resolve(process.env.PLAYWRIGHT_DIR || "/tmp/pw-webkit"), "package.json"));
const pw = req("playwright");
const demo = await startRichDemo({ dist: arg("dist", "") });
const browser = await pw.chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript("globalThis.__PILL_TEST__ = true;");
  const page = await ctx.newPage();
  const seen = [];
  page.on("console", (m) => seen.push(`console.${m.type()}: ${m.text().slice(0, 400)}`));
  page.on("pageerror", (e) => seen.push(`pageerror: ${String(e?.stack ?? e).slice(0, 800)}`));
  page.on("requestfailed", (r) => seen.push(`requestfailed: ${r.url().slice(0, 200)} ${r.failure()?.errorText}`));
  page.on("response", (r) => { if (r.status() >= 400) seen.push(`http ${r.status()}: ${r.url().slice(0, 200)}`); });
  await page.goto(`http://127.0.0.1:${demo.port}/?mode=ink`);
  await new Promise((r) => setTimeout(r, 45_000));
  const state = await page.evaluate(`({ pill: typeof __pill, app: !!document.querySelector('.app.r27'), col: !!document.querySelector('.col'), classes: document.body.className, text: document.body.innerText.slice(0, 600), html: document.body.innerHTML.length })`);
  console.log("BOOT", JSON.stringify(state));
  for (const s of seen.slice(0, 60)) console.log(" ", s);
} finally {
  await browser.close();
  demo.demo.kill("SIGTERM");
}
process.exit(0);
