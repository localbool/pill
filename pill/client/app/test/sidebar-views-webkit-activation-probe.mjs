// Does a tap in a View's frame let the app copy (Views Hardening Wave 2, Step 4 P2-3)? A View runs in an opaque
// sandboxed frame (`sandbox="allow-scripts"`) and asks the app to copy over its MessagePort; the app copies only while
// its own page holds a tap or a key press (`userActive` in views/viewHost.ts). This probe rebuilds that wiring in a real
// browser (the frame, its port, the app's `userActive` and `copyText` compiled from their own source) and asks, in
// WebKit and in Chromium: does a real tap in the frame make the app's page active and copy, and does a copy the frame
// asks for on its own (no tap) copy nothing?
//
//   node test/sidebar-views-webkit-activation-probe.mjs [webkit,chromium]   (CHROME names Chromium's headless shell)
//
// Prints one JSON line per browser; exits 1 when a browser that ran answers otherwise than expected. Not a test of the
// suite (no `.test.mjs`): it needs Playwright's WebKit (`node node_modules/playwright-core/cli.js install webkit`).

import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const js = (text) => ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText.replace(/^export /gm, "");

// The app's own: `copyText` (clipboard.ts has no imports) and `userActive`, as viewHost.ts writes it.
const clipboard = js(readFileSync(resolve(SRC, "clipboard.ts"), "utf8"));
const host = readFileSync(resolve(SRC, "views/viewHost.ts"), "utf8");
const m = /export function userActive\(\): boolean \{[\s\S]*?\n\}/.exec(host);
if (!m) throw new Error("viewHost.ts has no userActive()");
const userActive = js(m[0]);

const FRAME = `<!doctype html><button id="cp" style="width:200px;height:60px">Copy</button><script>
  const ch = new MessageChannel();
  parent.postMessage({ hello: 1 }, "*", [ch.port2]);
  document.getElementById("cp").addEventListener("click", () => ch.port1.postMessage({ t: "copy", text: "tapped text", why: "tap" }));
  // A copy the frame asks for on its own, 8 s in: past any activation the opening navigation gave the page (5 s).
  setTimeout(() => ch.port1.postMessage({ t: "copy", text: "no tap text", why: "background" }), 8000);
<\/script>`;
const PAGE = `<!doctype html><meta charset="utf-8">
<script>
${clipboard}
${userActive}
window.__said = [];
window.addEventListener("message", (e) => {
  const port = e.ports && e.ports[0];
  if (!port) return;
  port.onmessage = async (ev) => {
    const ua = navigator.userActivation;
    const active = userActive();
    // The host's rule exactly: copy only while active (viewHost.ts clipboard.write).
    const ok = active ? await copyText(ev.data.text) : false;
    window.__said.push({ why: ev.data.why, hasUserActivation: !!ua, isActive: ua ? ua.isActive : null, active, ok });
  };
});
</script>
<textarea id="paste" style="width:300px;height:40px"></textarea>
<iframe sandbox="allow-scripts" srcdoc="${FRAME.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}" style="width:320px;height:120px;border:0"></iframe>`;

const server = createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(PAGE);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}/`;

const pw = await import("playwright-core");
const want = (process.argv[2] ?? "webkit,chromium").split(",").map((x) => x.trim()).filter(Boolean);
let bad = false;
for (const name of want) {
  const out = { browser: name };
  let browser;
  try {
    browser = name === "chromium" ? await pw.chromium.launch({ executablePath: process.env.CHROME || undefined, args: ["--no-sandbox"] }) : await pw.webkit.launch();
    out.version = browser.version();
    const ctx = await browser.newContext();
    if (name === "chromium") await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: url.replace(/\/$/, "") });
    const page = await ctx.newPage();
    await page.goto(url);
    // The copy the frame asks for on its own (8 s in), with no tap. Nothing touches the page meanwhile: Playwright runs
    // evaluate() as a user gesture, which would make the page active.
    await page.waitForTimeout(9500);
    const early = await page.evaluate(() => window.__said.slice());
    if (!early.some((s) => s.why === "background")) throw new Error(`no copy asked for by 9.5 s: ${JSON.stringify(early)}`);
    // A real tap in the frame.
    await page.frameLocator("iframe").locator("#cp").click();
    await page.waitForFunction(() => window.__said.some((s) => s.why === "tap"), null, { timeout: 10_000 });
    out.said = await page.evaluate(() => window.__said);
    // What is on the clipboard now: pasted into the app's own field.
    await page.locator("#paste").click();
    await page.keyboard.press("ControlOrMeta+V");
    await page.waitForTimeout(300);
    out.pasted = await page.locator("#paste").inputValue();
    const tap = out.said.find((s) => s.why === "tap");
    const bg = out.said.find((s) => s.why === "background");
    out.pass = !!tap && tap.ok === true && !!bg && bg.ok === false && out.pasted !== "no tap text";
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
