// The sidebar at each text size, as pictures, and what sidebar-text-scale.test.mjs measures, as JSON: for a look, and to
// hold one build against another (`--dist`: at 100% the two must be the same to the pixel).
//
//   CHROME=… [PLAYWRIGHT_DIR=…] node test/sidebar-text-scale-shots.mjs <out> [--dist <built app>] [--engines webkit,chrome] [--sizes 100,125,150]
//
// Writes <out>/<engine>-<view>-<size>-<theme>[-rtl].png (the window), …-side.png (the sidebar alone), …-home.png and …-card.png
// (Home, and its In-app card with a count) and measures.json.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openAppWithRoom } from "./browser.mjs";
import { chromeExecutable } from "./playwright-launch.mjs";
import { ROWS, TILES, VIEWS, offerAppearance, open, seed, textSize, webkit } from "./sidebar-text-scale.mjs";

const args = process.argv.slice(2);
const flag = (name, or) => (args.includes(name) ? args.splice(args.indexOf(name), 2)[1] : or);
const dist = flag("--dist", ""), engines = flag("--engines", "webkit,chrome").split(","), sizes = flag("--sizes", "100,125,150").split(",").map(Number);
const out = resolve(args[0] ?? "/tmp/sidebar-text-scale");
mkdirSync(out, { recursive: true });
offerAppearance();
const stop = new AbortController();
const app = await openAppWithRoom({ signal: stop.signal, ...(dist ? { dist: resolve(dist) } : {}) });
const measures = {};
let s;
try {
  s = await seed(app);
  for (const engine of engines) {
    const browser = engine === "webkit" ? await webkit().launch() : await (await import("playwright-core")).chromium.launch({ executablePath: chromeExecutable(), args: ["--no-sandbox"] });
    // Each frame on a page of its own, side by side.
    const one = async (v, theme, rtl) => {
      const at = await open(browser, app.port, s, v, { theme, rtl });
      try {
        for (const size of sizes) {
          await textSize(at, size);
          const name = `${engine}-${v.view}-${size}-${theme}${rtl ? "-rtl" : ""}`;
          measures[name] = { rows: await at.page.evaluate(ROWS), tiles: await at.page.evaluate(TILES) };
          await at.page.evaluate("(window.__pill.toasts?.dismissAll?.(), true)");
          await at.page.screenshot({ path: join(out, `${name}.png`), animations: "disabled" });
          const c = await at.page.locator(".app.r27 > .col").boundingBox();
          const right = rtl ? v.width : Math.ceil(c.x + c.width), left = rtl ? Math.floor(c.x) : 0;
          await at.page.screenshot({ path: join(out, `${name}-side.png`), animations: "disabled", clip: { x: left, y: 0, width: right - left, height: v.height } });
          // Home, its In-app card with a count: the window, and the card alone.
          await at.home();
          measures[name].home = await at.page.evaluate(TILES);
          await at.page.screenshot({ path: join(out, `${name}-home.png`), animations: "disabled" });
          await at.page.locator(".app.r27 > .col .ia-card").screenshot({ path: join(out, `${name}-card.png`), animations: "disabled" });
        }
      } finally {
        await at.close();
      }
    };
    try {
      for (const v of VIEWS) await Promise.all([one(v, "dark", false), one(v, "light", false), one(v, "dark", true)]);
    } finally {
      await browser.close();
    }
  }
} finally {
  writeFileSync(join(out, "measures.json"), JSON.stringify(measures, null, 1));
  try {
    s?.stop();
  } catch {}
  await app.close();
  stop.abort();
}
