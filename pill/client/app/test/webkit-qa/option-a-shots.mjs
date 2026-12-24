// The 4-layer gate's pictures for waves/active #30331 option A: Thread, Home and Inbox at Desktop 1440x900 (a mouse),
// Tablet 834x1194 and Phone 390x844 (a finger), Dark and Light, and the sidebar dragged to its narrowest (180) on the
// Desktop and the Tablet, where the head's steps are crossed. Chrome's engine, and Safari's for the Tablet too. And two
// threads side by side (Wave N12's split) at Desktop 1440x900 and Tablet landscape 1194x834 in Safari's engine, Dark and
// Light, each pane under 520 so its own steps are crossed (Review 2 of #30331, P1). And a phone in Safari's engine,
// upright 390x844, on its side 844x390 and with the keys up 390x500 (itm_01MADGC702TKDTENNP4TVFYRE7).
//
//   PLAYWRIGHT_DIR=... node test/webkit-qa/option-a-shots.mjs --out <folder> [--dist <built app>] [--views <id,...>]

import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { startRichDemo } from "./pane-cq-census.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const OUT = resolve(arg("out", "/tmp/option-a-shots"));
const HUB = resolve(import.meta.dirname, "../../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub], { maxBuffer: 64 << 20 }).toString()).result.map((r) => r.row);
const VIEWS = [
  { id: "desktop-1440", engine: "chromium", width: 1440, height: 900, coarse: false, dsf: 2 },
  { id: "tablet-834", engine: "chromium", width: 834, height: 1194, coarse: true, dsf: 2 },
  { id: "tablet-834-webkit", engine: "webkit", width: 834, height: 1194, coarse: true, dsf: 2 },
  { id: "phone-390", engine: "chromium", width: 390, height: 844, coarse: true, dsf: 3 },
  // A phone in Safari's engine, upright, on its side and with the keys up (the window shortened as the keyboard does):
  // its pane and frame no query containers either (itm_01MADGC702TKDTENNP4TVFYRE7).
  { id: "phone-390-webkit", engine: "webkit", width: 390, height: 844, coarse: true, dsf: 3 },
  { id: "phone-844-land-webkit", engine: "webkit", width: 844, height: 390, coarse: true, dsf: 3 },
  { id: "phone-390-keys-webkit", engine: "webkit", width: 390, height: 500, coarse: true, dsf: 3 },
].filter((v) => !arg("views", "") || arg("views", "").split(",").includes(v.id));
// `col`: the column's width, so each of the two panes is under 520 (1440 - 52 - 420 = 968; 1194 - 52 - 20 - 300 = 822).
const SPLIT_VIEWS = [
  { id: "desktop-1440", engine: "chromium", width: 1440, height: 900, coarse: false, dsf: 2, col: 420 },
  { id: "tablet-1194-webkit", engine: "webkit", width: 1194, height: 834, coarse: true, dsf: 2, col: 300 },
];

async function main() {
  mkdirSync(OUT, { recursive: true });
  const req = createRequire(join(resolve(process.env.PLAYWRIGHT_DIR || "/tmp/pw-webkit"), "package.json"));
  const pw = req("playwright");
  const demo = await startRichDemo({ dist: arg("dist", "") });
  const all = rows(demo.hub, "thread");
  const t = all.find((x) => x.title === "Client address in the dashboard") ?? all.find((x) => x.project) ?? all[0];
  const screens = [
    ["thread", `__pill.go({ project: ${J(t.project ?? null)}, screen: { kind: "thread", id: ${J(t.id)} } })`, `!!document.querySelector('.th .msgs > [data-k]')`],
    ["home", `__pill.go({ project: null, screen: { kind: "none" } })`, `!!document.querySelector('.th.home-th, .home-th')`],
    ["inbox", `__pill.go({ project: null, screen: { kind: "needs" } })`, `!!document.querySelector('.app.r27 > .main, .u-inbox, .main')`],
  ];
  const shots = [];
  const browsers = {};
  try {
    for (const view of VIEWS) {
      browsers[view.engine] ??= await pw[view.engine].launch();
      for (const mode of ["ink", "paper"]) {
        const ctx = await browsers[view.engine].newContext({ viewport: { width: view.width, height: view.height }, deviceScaleFactor: view.dsf, hasTouch: view.coarse, isMobile: view.coarse, colorScheme: mode === "ink" ? "dark" : "light", reducedMotion: "reduce" });
        await ctx.addInitScript("globalThis.__PILL_TEST__ = true;");
        const page = await ctx.newPage();
        const until = async (expr, ms = 20_000) => {
          const end = Date.now() + ms;
          for (;;) {
            if (await page.evaluate(expr).catch(() => false)) return;
            if (Date.now() > end) return;
            await sleep(100);
          }
        };
        await page.goto(`http://127.0.0.1:${demo.port}/?mode=${mode}`);
        await until(`typeof __pill !== 'undefined' && !!document.querySelector('.app.r27')`, 60_000);
        for (const [name, go, ready] of screens) {
          await page.evaluate(`(${go}, true)`);
          await until(ready);
          await sleep(1200);
          const file = join(OUT, `${view.id}-${mode === "ink" ? "dark" : "light"}-${name}.png`);
          await page.screenshot({ path: file });
          shots.push(file);
          // The narrowest column a drag leaves (180): the head's steps crossed. Not on a phone (no column).
          if (view.width > 600 && name !== "inbox") {
            await page.evaluate(`(document.querySelector('.app.r27').style.setProperty('--col-w', '180px'), true)`);
            await page.evaluate(`new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(d)))`);
            await sleep(300);
            const narrow = join(OUT, `${view.id}-${mode === "ink" ? "dark" : "light"}-${name}-col180.png`);
            await page.screenshot({ path: narrow });
            shots.push(narrow);
            await page.evaluate(`(document.querySelector('.app.r27').style.removeProperty('--col-w'), true)`);
          }
        }
        await ctx.close();
      }
    }
    // Split: the thread above and a second one beside it; the column widened so each pane is under 520.
    const other = all.find((x) => x.id !== t.id && x.project) ?? all.find((x) => x.id !== t.id);
    for (const view of SPLIT_VIEWS) {
      browsers[view.engine] ??= await pw[view.engine].launch();
      for (const mode of ["ink", "paper"]) {
        const ctx = await browsers[view.engine].newContext({ viewport: { width: view.width, height: view.height }, deviceScaleFactor: view.dsf, hasTouch: view.coarse, isMobile: view.coarse, colorScheme: mode === "ink" ? "dark" : "light", reducedMotion: "reduce" });
        await ctx.addInitScript("globalThis.__PILL_TEST__ = true;");
        const page = await ctx.newPage();
        const until = async (expr, ms = 20_000) => {
          const end = Date.now() + ms;
          for (;;) {
            if (await page.evaluate(expr).catch(() => false)) return true;
            if (Date.now() > end) return false;
            await sleep(100);
          }
        };
        await page.goto(`http://127.0.0.1:${demo.port}/?mode=${mode}`);
        await until(`typeof __pill !== 'undefined' && !!document.querySelector('.app.r27')`, 60_000);
        await page.evaluate(`(${screens[0][1]}, true)`);
        await until(screens[0][2]);
        await until(`!!globalThis.__pill?.split && !!document.querySelector('.app.r27 > .th.pane .thh')`, 20_000);
        await page.evaluate(`(document.querySelector('.app.r27').style.setProperty('--col-w', '${view.col}px'), true)`);
        // Asked again until it opens: the split takes its primary once the first pane is bound.
        if (!(await until(`document.querySelectorAll('.app.r27.sp-on > .th.pane').length === 2 || (__pill.split.open(${J(other.id)}), false)`, 30_000))) throw new Error(`${view.id}: the split never opened`);
        await until(`document.querySelectorAll('.app.r27.sp-on > .th.pane .msgs > [data-k]').length >= 1`);
        await sleep(1500);
        const file = join(OUT, `${view.id}-${mode === "ink" ? "dark" : "light"}-split.png`);
        await page.screenshot({ path: file });
        shots.push(file);
        await ctx.close();
      }
    }
  } finally {
    for (const b of Object.values(browsers)) await b.close();
    demo.demo.kill("SIGTERM");
  }
  console.log(`SHOTS ${shots.length} in ${OUT}`);
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(2);
  },
);
