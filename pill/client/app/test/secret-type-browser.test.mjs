// The secret form's page in Chrome, from the bundle that ships (`dist-secrets/`, vite.secrets.config.ts) under its own
// headers: its words are drawn in the app's own typefaces, from its own origin, not in the browser's. The page takes one
// sheet of the app's (design/unified.css) and none of the Appearance choices', so what that sheet reads it must have.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "./playwright-launch.mjs";

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(APP, "dist-secrets");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2" };

test("the secret form's page is set in Instrument Sans and JetBrains Mono", { skip: !process.env.CHROME && "CHROME is not set", timeout: 180_000 }, async () => {
  execFileSync(process.execPath, [join(APP, "node_modules/vite/bin/vite.js"), "build", "-c", "vite.secrets.config.ts", "--logLevel", "error"], { cwd: APP, stdio: "inherit" });
  const policy = Object.fromEntries(readFileSync(join(DIST, "_headers"), "utf8").split(/^\/assets/m)[0].split("\n").filter((l) => /^  [\w-]+: /.test(l)).map((l) => [l.trim().split(": ")[0], l.trim().split(": ").slice(1).join(": ")]));
  const server = createServer((req, res) => {
    const path = normalize(new URL(req.url, "http://x").pathname);
    const file = extname(path) && existsSync(join(DIST, path)) ? join(DIST, path) : join(DIST, "index.html");
    res.writeHead(200, { ...policy, "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" });
    res.end(readFileSync(file));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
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
