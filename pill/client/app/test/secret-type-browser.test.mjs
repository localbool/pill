// The secret form's page in Chrome, from the bundle that ships (`dist-secrets/`, vite.secrets.config.ts) under its own
// headers: its words are drawn in the app's own typefaces, from its own origin, not in the browser's. The page takes one
// sheet of the app's (design/unified.css) and none of the Appearance choices', so what that sheet reads it must have.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "./playwright-launch.mjs";

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(APP, "dist-secrets");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2" };

/** Builds the page (`offered`: with the app's languages, into `dist`) and serves it as Pages does, its policy with it. */
async function served(dist, offered = false) {
  const env = { ...process.env };
  delete env.VITE_PILL_SECRETS_I18N;
  if (offered) env.VITE_PILL_SECRETS_I18N = "1";
  execFileSync(process.execPath, [join(APP, "node_modules/vite/bin/vite.js"), "build", "-c", "vite.secrets.config.ts", "--logLevel", "error", ...(offered ? ["--outDir", dist, "--emptyOutDir"] : [])], { cwd: APP, stdio: "inherit", env });
  const policy = Object.fromEntries(readFileSync(join(dist, "_headers"), "utf8").split(/^\/assets/m)[0].split("\n").filter((l) => /^  [\w-]+: /.test(l)).map((l) => [l.trim().split(": ")[0], l.trim().split(": ").slice(1).join(": ")]));
  const server = createServer((req, res) => {
    const path = normalize(new URL(req.url, "http://x").pathname);
    const file = extname(path) && existsSync(join(dist, path)) ? join(dist, path) : join(dist, "index.html");
    res.writeHead(200, { ...policy, "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" });
    res.end(readFileSync(file));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return server;
}

test("the secret form's page is set in Instrument Sans and JetBrains Mono", { skip: !process.env.CHROME && "CHROME is not set", timeout: 180_000 }, async () => {
  const server = await served(DIST);
  let browser;
  try {
    browser = await launchBrowser();
    const page = await browser.newPage();
    // No key and no token: the page says the link is not whole, in the type it says everything in.
    await page.goto(`http://127.0.0.1:${server.address().port}/hub_test`);
    await page.waitForSelector("h1");
    await page.evaluate(() => document.fonts.ready);
    const got = await page.evaluate(() => {
      const face = (font) => {
        const e = document.createElement("p");
        e.style.font = `var(${font})`;
        document.body.append(e);
        const cs = getComputedStyle(e);
        const out = `${cs.fontWeight} ${cs.fontSize}/${cs.lineHeight} ${cs.fontFamily}`;
        e.remove();
        return out;
      };
      return { heading: getComputedStyle(document.querySelector("h1")).fontFamily, ui: face("--u-t-ui"), title: face("--u-t-title"), code: face("--u-t-code") };
    });
    const SANS = '"Instrument Sans", ui-sans-serif, system-ui, sans-serif';
    assert.equal(got.heading, SANS);
    assert.deepEqual([got.ui, got.title], [`500 13px/20px ${SANS}`, `600 18px/26px ${SANS}`]);
    assert.match(got.code, /px "JetBrains Mono", ui-monospace, monospace$/);
    // What was drawn, not only what was asked for.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("DOM.enable");
    await cdp.send("CSS.enable");
    const { root } = await cdp.send("DOM.getDocument");
    const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: "h1" });
    const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
    assert.deepEqual(fonts.map((f) => [f.familyName, f.isCustomFont]), [["Instrument Sans", true]]);
    if (process.env.SHOTS_OUT) await page.screenshot({ path: join(process.env.SHOTS_OUT, "secret-type.png") });
  } finally {
    await browser?.close();
    server.close();
  }
});

/** The page with no link, on a device that speaks `locale`: what it says, how it says it is written, and what it fetched. */
async function spoken(browser, server, locale) {
  const context = await browser.newContext({ locale });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    // Another language's words, each a chunk by its catalog's name.
    const words = [];
    page.on("request", (r) => /\/secretForm-[\w-]+\.js$/.test(r.url()) && words.push(r.url()));
    await page.goto(`http://127.0.0.1:${server.address().port}/hub_test`);
    await page.waitForSelector("h1");
    if (process.env.SHOTS_OUT) await page.screenshot({ path: join(process.env.SHOTS_OUT, `secret-${locale}.png`) });
    const got = await page.evaluate(() => ({
      device: navigator.language,
      lang: document.documentElement.lang,
      title: document.title,
      heading: document.querySelector("h1").textContent.trim(),
      face: getComputedStyle(document.querySelector("h1")).fontFamily,
      kept: [localStorage.length, sessionStorage.length],
    }));
    return { ...got, words: words.length, errors };
  } finally {
    await context.close();
  }
}

test("its language: English on any device as it ships; built to offer the app's, the device's own", { skip: !process.env.CHROME && "CHROME is not set", timeout: 240_000 }, async () => {
  const out = mkdtempSync(join(tmpdir(), "pill-secrets-i18n-"));
  const servers = [];
  let browser;
  try {
    servers.push(await served(DIST), await served(out, true));
    const [ships, offers] = servers;
    browser = await launchBrowser();
    const english = { lang: "en", title: "Secret request", heading: "No link", face: '"Instrument Sans", ui-sans-serif, system-ui, sans-serif', kept: [0, 0], errors: [] };
    for (const device of ["zh-CN", "zh-TW"]) assert.deepEqual(await spoken(browser, ships, device), { device, ...english, words: 0 }, `as it ships, ${device}`);
    assert.deepEqual(await spoken(browser, offers, "en-US"), { device: "en-US", ...english, words: 0 }, "in English nothing more is fetched");
    const chinese = (font) => `"Instrument Sans", ui-sans-serif, ${font}, sans-serif`;
    for (const [device, own] of [
      ["zh-CN", { lang: "zh-Hans", title: "机密请求", heading: "没有链接", face: chinese('"PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei"') }],
      ["zh-TW", { lang: "zh-Hant", title: "機密請求", heading: "沒有連結", face: chinese('"PingFang TC", "Microsoft JhengHei UI", "Microsoft JhengHei"') }],
    ]) assert.deepEqual(await spoken(browser, offers, device), { device, ...own, kept: [0, 0], words: 1, errors: [] }, `offered, ${device}: its words, and no other's`);
  } finally {
    await browser?.close();
    for (const s of servers) s.close();
    rmSync(out, { recursive: true, force: true });
  }
});

