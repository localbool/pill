// Whether a browser opens a window for a press that reached the app over a View's MessagePort (Kit 3 W6,
// `view_open_links`, `Always from this view`), and what says so: `window.open` with `noopener` gives null whether it opened
// one or not. The app's own `openPage` and `opensUnpressed` (settings/oauthCapture.ts), the View's sandboxed frame and its
// port, in each of Playwright's browsers: a tap in the frame, an open asked for over the port, and one from a click on
// the app's own page.
//
//   node test/view-links-popup-probe.mjs [webkit,chromium,firefox]   (CHROME names Chromium's headless shell)
//
// What it cannot say: Playwright's WebKit opens a window whenever it is asked, press or not, so it stands for Safari in
// nothing but the click (`opensUnpressed` says no there by WebKit's own rule). Nor is what is left of the press after a
// word on it: Chromium spends it as it opens one (`after` false), Firefox opens one from the port and does not.
//
// Prints one JSON line per browser; exits 1 where one that ran opened no window for a click on the app's page, or where
// `opensUnpressed` says it opens one from the port and it did not. Not a test of the suite: it needs Playwright's browsers.

import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const from = readFileSync(resolve(SRC, "settings/oauthCapture.ts"), "utf8");
const own = [/export function openPage\([\s\S]*?\n\}/, /export const opensUnpressed = [\s\S]*?\n\};/].map((re) => {
  const m = re.exec(from);
  if (!m) throw new Error(`oauthCapture.ts has no ${re}`);
  return ts.transpileModule(m[0], { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText.replace(/^export /gm, "");
});

const FRAME = `<!doctype html><button id="go" style="width:200px;height:60px">Open</button><script>
  const ch = new MessageChannel();
  parent.postMessage({ hello: 1 }, "*", [ch.port2]);
  document.getElementById("go").addEventListener("click", () => ch.port1.postMessage({ t: "open" }));
<\/script>`;
const PAGE = `<!doctype html><meta charset="utf-8">
<script>
${own.join("\n")}
window.__said = [];
// openPage takes https alone; this server has none, so the address is one no name answers.
const TO = "https://opened.invalid/";
const active = () => navigator.userActivation?.isActive ?? null;
window.__ask = (how) => { const was = active(), says = opensUnpressed(); const gave = openPage(TO); window.__said.push({ how, says, was, gave, after: active() }); };
window.addEventListener("message", (e) => { const port = e.ports && e.ports[0]; if (port) port.onmessage = () => window.__ask("port"); });
</script>
<button id="own" style="width:200px;height:60px" onclick="window.__ask('click')">Own</button>
<iframe sandbox="allow-scripts" srcdoc="${FRAME.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}" style="width:320px;height:120px;border:0"></iframe>`;

const server = createServer((_, res) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGE));
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}/`;
const pw = await import("playwright-core");
let bad = false;
for (const name of (process.argv[2] ?? "webkit,chromium,firefox").split(",").map((x) => x.trim()).filter(Boolean)) {
  const out = { browser: name };
  let browser;
  try {
    browser = await pw[name].launch(name === "chromium" ? { executablePath: process.env.CHROME || undefined, args: ["--no-sandbox"], ignoreDefaultArgs: ["--disable-popup-blocking"] } : name === "firefox" ? { firefoxUserPrefs: { "dom.disable_open_during_load": true } } : {});
    out.version = browser.version();
    for (const [how, press] of [["port", (p) => p.frameLocator("iframe").locator("#go").click()], ["click", (p) => p.locator("#own").click()]]) {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      await page.goto(url);
      await page.waitForTimeout(500);
      let windows = 0;
      ctx.on("page", () => windows++);
      await press(page);
      await page.waitForTimeout(2500);
      out[how] = { windows, ...(await page.evaluate(() => window.__said.at(-1))) };
      await ctx.close();
    }
    out.pass = out.click.windows === 1 && (!out.port.says || out.port.windows === 1);
    if (!out.pass) bad = true;
  } catch (e) {
    out.error = String(e?.message ?? e).slice(0, 600);
    bad = true;
  } finally {
    await browser?.close();
  }
  console.log(`PROBE ${JSON.stringify(out)}`);
}
server.close();
process.exit(bad ? 1 : 0);
