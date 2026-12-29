// Sidebar Pages S5b: pictures of the host's sign-in sheet (auth-sheet.ts) for the 4-Layer UI Gate's visual audit. The
// shipped build of `src/sidebar-pages`, the app's own token sheet (`design/unified.css`) and fonts, a View's frame under
// it, and the sheet opened to connect this View's own (its fields filled), to connect one for all the member's Views
// (its reach said, the provider's id beside the View's name for it) and to disconnect one for all of them, at Desktop
// 1440x900 (mouse), Tablet 834x1194 and Phone 390x844 (finger), in Dark and Light.
//
// Not part of `npm test`: run where Playwright and Chromium are installed, as
// `PLAYWRIGHT_DIR=<folder with node_modules/playwright> node test/sidebar-pages-auth-shots.mjs <out dir> [dark|light]`.

import { createServer } from "node:http";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, "..");
const OUT = resolve(process.argv[2] ?? "/tmp/pill-auth-shots");
const MODES = process.argv[3] ? [process.argv[3]] : ["dark", "light"];
const TYPE = process.env.SHOT_TYPE === "jpeg" ? "jpeg" : "png";
// The View's frame loads the sandbox host page, served as the hub serves it (front.rs `SANDBOX_FRAME_CSP`).
const SANDBOX_FRAME_CSP = /pub const SANDBOX_FRAME_CSP: &str = "([^"]+)";/.exec(readFileSync(resolve(APP, "../../crates/hub/src/front.rs"), "utf8"))[1];
const FRAME_HTML = readFileSync(resolve(APP, "public/sandbox/frame.html"), "utf8");

async function playwright() {
  const dir = process.env.PLAYWRIGHT_DIR;
  if (dir) return createRequire(join(resolve(dir), "package.json"))("playwright");
  return import("playwright");
}

async function bundle() {
  const { build } = await import("vite");
  const out = await build({
    configFile: false,
    logLevel: "silent",
    root: APP,
    build: { write: false, minify: true, target: "es2022", lib: { entry: resolve(APP, "src/sidebar-pages/index.ts"), formats: ["es"], fileName: "sidebar-pages" }, rolldownOptions: { output: { codeSplitting: false } } },
  });
  return (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === "chunk").code;
}

const VIEW = `<main class="u-page"><h2>Release board</h2>
<table><tr><th>PR</th><th data-prio="2">Author</th><th class="u-num">Checks</th></tr>
<tr><td>Ship the vault</td><td data-prio="2">ana</td><td class="u-num">12</td></tr>
<tr><td>Cookie jars</td><td data-prio="2">bea</td><td class="u-num">9</td></tr>
<tr><td>Writeback</td><td data-prio="2">ana</td><td class="u-num">4</td></tr></table>
<script>pill.ready()</script></main>`;

const HOST = (mode, at) => `<!doctype html><html data-mode="${mode === "light" ? "paper" : "ink"}" data-u-at="${at}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>@font-face{font-family:"Instrument Sans";src:url(/fonts/InstrumentSans-latin.woff2) format("woff2");font-weight:400 700;font-display:block}
@font-face{font-family:"JetBrains Mono";src:url(/fonts/JetBrainsMono-latin.woff2) format("woff2");font-weight:100 800;font-display:block}</style>
<link rel="stylesheet" href="/unified.css">
<style>html,body{margin:0;height:100%;background:var(--u-ground);color:var(--u-text);font:var(--u-t-ui)}
.host{display:grid;grid-template-rows:var(--u-bar) 1fr;height:100%}
.bar{display:flex;align-items:center;padding:0 var(--u-gutter);border-bottom:1px solid var(--u-rule);font:var(--u-t-name)}
#view{min-height:0}#view iframe{width:100%;height:100%;border:0}</style></head>
<body><div class="host"><div class="bar">Release board</div><div id="view"></div></div><script type="module" src="/host.js"></script></body></html>`;

const HOST_JS = `
import * as sp from "/bundle.js";
const page = "spg_01JD0000000000000000000019";
const kept = new Map();
const client = {
  pageAuthStatus: async (p, o) => kept.get(p) ?? { connected: false, provider: p, scope: o.scope, expired: false },
  pageAuthConnect: async (p, b, o) => ({ connected: true, provider: p, scope: o.scope, kind: b.kind, expired: false, version: 1 }),
  pageAuthDisconnect: async (p, o) => ({ connected: false, provider: p, scope: o.scope, expired: false }),
  onSidebarPageAuthChanged: () => () => {},
};
const mode = document.documentElement.dataset.mode === "paper" ? "light" : "dark";
const frame = document.documentElement.dataset.uAt === "phone" ? "phone" : "desk";
const pointer = matchMedia("(pointer: coarse)").matches ? "coarse" : "fine";
sp.mountPage({ parent: document.getElementById("view"), html: ${JSON.stringify(VIEW)}, kitCss: sp.kitCss, theme: { mode, frame, pointer, safeB: 0, kb: 0 }, title: "Release board", host: {} }, { doc: document, win: window });
const auth = sp.createHostAuth({ client, page, view: "Release board", doc: document });
window.connect = () => { auth.connect("github", { kind: "oauth", scope: "page", label: "GitHub", loginUrl: "https://github.com/settings/tokens" }); };
window.connectWorkspace = () => { auth.connect("github", { kind: "bearer", scope: "workspace", label: "GitHub", loginUrl: "https://github.com/settings/tokens" }); };
window.disconnect = () => {
  kept.set("github", { connected: true, provider: "github", scope: "workspace", kind: "oauth", account_label: "octo@example.com", expired: false, version: 3 });
  auth.disconnect("github", { scope: "workspace" });
};
window.ready = true;
`;

const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900, at: "desk", touch: false },
  { name: "tablet", width: 834, height: 1194, at: "desk", touch: true },
  { name: "phone", width: 390, height: 844, at: "phone", touch: true },
];

const code = await bundle();
const unified = readFileSync(resolve(APP, "src/design/unified.css"), "utf8");
let host = "";
const server = createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/") return res.writeHead(200, { "content-type": "text/html" }).end(host);
  if (url.pathname === "/host.js") return res.writeHead(200, { "content-type": "text/javascript" }).end(HOST_JS);
  if (url.pathname === "/sandbox/frame.html") return res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": SANDBOX_FRAME_CSP }).end(FRAME_HTML);
  if (url.pathname === "/bundle.js") return res.writeHead(200, { "content-type": "text/javascript" }).end(code);
  if (url.pathname === "/unified.css") return res.writeHead(200, { "content-type": "text/css" }).end(unified);
  if (url.pathname.startsWith("/fonts/")) return res.writeHead(200, { "content-type": "font/woff2" }).end(readFileSync(resolve(APP, "public", url.pathname.slice(1))));
  res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
mkdirSync(OUT, { recursive: true });
const { chromium } = await playwright();
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const shots = [];
try {
  for (const mode of MODES) {
    for (const vp of VIEWPORTS) {
      host = HOST(mode, vp.at);
      const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1, hasTouch: vp.touch, isMobile: vp.touch, colorScheme: mode });
      const page = await context.newPage();
      for (const state of ["connect", "connectWorkspace", "disconnect"]) {
        await page.goto(base);
        await page.waitForFunction(() => window.ready === true);
        await page.evaluate(() => document.fonts.ready);
        await page.evaluate((s) => window[s](), state);
        await page.locator("dialog.pa-sheet[open]").waitFor();
        if (state === "connectWorkspace") {
          await page.locator("dialog.pa-sheet input[name=secret]").fill("ghp_example_value");
          await page.locator("dialog.pa-sheet input[name=account_label]").fill("octo@example.com");
          await page.locator("dialog.pa-sheet input[name=account_label]").blur();
        }
        if (state === "connect") {
          await page.locator("dialog.pa-sheet input[name=access_token]").fill("gho_example_value");
          await page.locator("dialog.pa-sheet input[name=account_label]").fill("octo@example.com");
          await page.locator("dialog.pa-sheet input[name=account_label]").blur();
        }
        await page.waitForTimeout(400);
        const file = join(OUT, `auth-sheet-${state.replace("connectWorkspace", "connect-workspace")}-${vp.name}-${mode}.${TYPE}`);
        await page.screenshot({ path: file, type: TYPE, ...(TYPE === "jpeg" ? { quality: 82 } : {}) });
        // What a finger is given: the sheet's controls at 44px under a coarse pointer.
        const sizes = await page.evaluate(() => [...document.querySelectorAll("dialog.pa-sheet button, dialog.pa-sheet input")].map((e) => Math.round(e.getBoundingClientRect().height)));
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
        // The provider's id beside the title ends where the body's text does: never nearer the sheet's edge.
        const edge = await page.evaluate(() => {
          const id = document.querySelector("dialog.pa-sheet .pa-id");
          const body = document.querySelector("dialog.pa-sheet .pa-kept");
          return id && body ? Math.round(body.getBoundingClientRect().right - id.getBoundingClientRect().right) : 0;
        });
        shots.push({ file, sizes, overflow, edge });
        console.log(`${file} controls=${sizes.join(",")} overflow=${overflow} id-edge=${edge}`);
      }
      await context.close();
    }
  }
} finally {
  await browser.close();
  server.close();
}
const narrow = shots.filter((s) => s.overflow);
if (narrow.length) {
  console.error(`horizontal overflow in ${narrow.map((s) => s.file).join(", ")}`);
  process.exit(1);
}
const kissing = shots.filter((s) => Math.abs(s.edge) > 1);
if (kissing.length) {
  console.error(`the provider's id is off the body's edge in ${kissing.map((s) => `${s.file} (${s.edge}px)`).join(", ")}`);
  process.exit(1);
}
console.log(`${shots.length} pictures in ${OUT}`);
