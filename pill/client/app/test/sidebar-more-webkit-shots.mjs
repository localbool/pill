// Show N more and Show less in WebKit, the iPad app's engine (#37062 Review 2 residuals, itm_01MABFGX2BHFCY2BHDT8F3D7FY).
// The real app in Playwright's WebKit, an iPad held landscape (1366x1024, a finger), Ink, left to right and right to
// left, a project's Discussions past their first six:
//   1. A Show N more row made too narrow for its words (its row 40px short of what it needs, in the narrowest column, 180, so part of them shows): its words
//      drawn as the app draws them now (`display:block`), and again under the rule it had before (the column's two-line
//      `-webkit-box`, put back for the picture alone), each its own picture, so the "…" can be seen drawn or not.
//   2. All drawn in a column of 192 to 226px: Show less beside "Showing all M" keeps every letter (its words never
//      cut, `scrollWidth <= clientWidth`), the token gives way; from a 212px column the token shows beside it, whole
//      words and token together in at least two of those widths (#42462 M5).
//   The cut in 1. is measured from the row's natural width summed from the DOM (its padding, borders, gaps, arrow, and
//   each label's text by a Range, as they would stand uncut), never from a box WebKit sized, so it is 40px deep (#42462 M4).
// What each measured goes to webkit-notes.json; it exits 1 when a reading is wrong, Playwright or the demo throws.
//   PLAYWRIGHT_DIR=… node test/sidebar-more-webkit-shots.mjs <folder>
// (PLAYWRIGHT_DIR: a folder where `npm i playwright && npx playwright install --with-deps webkit` ran.)

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseAppPort } from "./browser.mjs";

const J = JSON.stringify;
const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(process.argv[2] ?? "sidebar-more-webkit-shots");
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const LIST = ".app.r27 > .col > section:not(.tfl)";
const MORE = `${LIST} .row.sb-more[data-more-toggle=expand]`;
const LESS = `${LIST} .row.sb-more[data-more-toggle=collapse]`;
// The rule Show N more's words had before: the column's two-line box (board9c.css), which WebKit clips with no "…".
// The narrow band (#42462 M5). On the iPad at 1366 the row's content box is the column less 52px (8px start, 20px end,
// 12px each side of the row), so its token, off under 160px of it (`@container`), shows from a 212px column: three
// widths under that (the token gives way) and three over it (Show less whole beside "Showing all M").
const BAND = [192, 198, 204, 214, 220, 226];
const OLD = `.bd .app .col li>.row.sb-more>.one{display:-webkit-box!important;-webkit-box-orient:vertical!important;-webkit-line-clamp:2!important}`;

async function playwright() {
  const dir = process.env.PLAYWRIGHT_DIR;
  const require = createRequire(dir ? join(resolve(dir), "package.json") : import.meta.url);
  const mod = dir ? require("playwright") : await import("playwright");
  let version = null;
  try {
    version = require("playwright/package.json").version;
  } catch {}
  return { webkit: mod.webkit, version };
}

/** A more row as WebKit lays it out: its words' box and whether they are cut, its token, its display. */
const READ = (sel) => `(() => {
  const b = document.querySelector(${J(sel)});
  if (!b) return null;
  const one = b.querySelector('.one'), t = b.querySelector('.sb-meta, .sb-unread');
  const seen = (e) => !!e && getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0;
  return { words: one.textContent.trim(), display: getComputedStyle(one).display, overflow: getComputedStyle(one).textOverflow, cut: one.scrollWidth > one.clientWidth, wordsW: Math.round(one.getBoundingClientRect().width), wordsNeed: one.scrollWidth, token: t ? t.textContent.trim() : null, tokenShown: seen(t), tokenW: seen(t) ? Math.round(t.getBoundingClientRect().width) : 0, rowW: Math.round(b.getBoundingClientRect().width), dir: getComputedStyle(b).direction };
})()`;

const notes = { webkit: null, playwright: null, runs: [], wrong: [] };
let demo, dir, browser;
try {
  const { webkit, version } = await playwright();
  notes.playwright = version;
  dir = mkdtempSync(join(tmpdir(), "pill-sbm-webkit-"));
  demo = spawn(process.execPath, [resolve(here, "../demo/run.mjs"), "--port", "0", "--dir", dir, "--quiet"], { stdio: ["ignore", "pipe", "pipe"] });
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
  notes.webkit = browser.version();
  const project = JSON.parse(readFileSync(join(dir, "seeded.json"), "utf8")).projects[0];
  let made = false;
  for (const d of ["ltr", "rtl"]) {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 1024 }, hasTouch: true, deviceScaleFactor: 2 });
    await ctx.addInitScript("globalThis.__PILL_TEST__ = true;");
    const page = await ctx.newPage();
    try {
      await page.goto(`http://127.0.0.1:${port}/?mode=ink#/`);
      await page.waitForFunction(() => typeof __pill !== "undefined" && __pill.the().status.caughtUp, null, { timeout: 60_000 });
      // Discussions past their first six, once (the hub keeps them for the second direction).
      if (!made) {
        for (let i = 1; i <= 10; i++) await page.evaluate(`__pill.the().send("thread.create", { project: ${J(project)}, title: "Narrow column check ${i}", harness: "claude-code" }).answer`);
        made = true;
      }
      if (d === "rtl") await page.evaluate(`(document.documentElement.dir = 'rtl', true)`);
      await page.evaluate(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
      await page.waitForSelector(MORE, { timeout: 30_000 });
      const col = (w) => page.evaluate(`(document.querySelector('.app.r27').style.setProperty('--col-w', '${w}px'), true)`);
      const row = (sel) => page.locator(sel).first();

      // 1. Show N more's words too wide for their row: cut with "…" now, and as they were drawn before.
      await col(180);
      // 40px short of what the row needs, whatever its token says. What it needs is summed from the DOM, never read off
      // a box WebKit sized: a `max-content` row read 472px there (its size containment and the flex bases between),
      // so the cut never came (#42462 M4). Its padding and borders, the gaps between its shown children, the arrow's
      // box, and each label's own text by a Range (`.one`, and a shown token), as they would stand uncut. Then 40px less.
      const need = await page.evaluate(`(() => {
        const b = document.querySelector(${J(MORE)});
        const cs = getComputedStyle(b);
        const px = (v) => parseFloat(v) || 0;
        const shown = [...b.children].filter((k) => getComputedStyle(k).display !== 'none' && k.getBoundingClientRect().width > 0);
        const text = (e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().width; };
        const own = (k) => (k.matches('.one, .sb-meta, .sb-unread') ? text(k) + px(getComputedStyle(k).paddingLeft) + px(getComputedStyle(k).paddingRight) : k.getBoundingClientRect().width);
        const gap = px(cs.columnGap) || px(cs.gap);
        const w = px(cs.paddingLeft) + px(cs.paddingRight) + px(cs.borderLeftWidth) + px(cs.borderRightWidth) + Math.max(0, shown.length - 1) * gap + shown.reduce((a, k) => a + own(k), 0);
        const need = Math.ceil(w);
        b.style.boxSizing = 'border-box';
        b.style.maxWidth = 'none';
        b.style.width = (need - 40) + 'px';
        return need;
      })()`);
      await wait(300);
      const now = { ...(await page.evaluate(READ(MORE))), need };
      await row(MORE).screenshot({ path: join(out, `webkit-${d}-show-more-cut-now.png`) });
      await page.addStyleTag({ content: OLD });
      await wait(200);
      const before = await page.evaluate(READ(MORE));
      await row(MORE).screenshot({ path: join(out, `webkit-${d}-show-more-cut-before.png`) });
      await page.evaluate(`(document.querySelectorAll('style').forEach((s) => s.textContent.includes('-webkit-line-clamp:2!important') && s.remove()), document.querySelector(${J(MORE)}).style.width = '', document.querySelector(${J(MORE)}).style.maxWidth = '', document.querySelector(${J(MORE)}).style.boxSizing = '', true)`);
      notes.runs.push({ dir: d, what: "show-more-cut", now, before });
      if (!now || now.display !== "block" || now.overflow !== "ellipsis" || !now.cut || now.wordsW < 16) notes.wrong.push(`${d}: Show N more's words not a cut block with an ellipsis: ${J(now)}`);
      if (!now || Math.abs(now.rowW - (now.need - 40)) > 1) notes.wrong.push(`${d}: the row is not 40px short of its natural ${now?.need}px: ${J(now)}`);

      // 2. All drawn, in the band just over the 160px cut: Show less whole, the token gives way.
      await page.click(MORE);
      await page.waitForSelector(LESS, { timeout: 10_000 });
      let whole = 0;
      for (const w of BAND) {
        await col(w);
        await wait(300);
        const r = await page.evaluate(READ(LESS));
        await row(LESS).screenshot({ path: join(out, `webkit-${d}-show-less-${w}.png`) });
        notes.runs.push({ dir: d, what: `show-less-${w}`, read: r });
        if (!r || r.words !== "Show less" || r.cut) notes.wrong.push(`${d} ${w}px: Show less cut beside "${r?.token}": ${J(r)}`);
        else if (r.tokenShown && /^Showing all \d+$/.test(r.token ?? "")) whole++;
      }
      if (whole < 2) notes.wrong.push(`${d}: Show less whole beside a shown "Showing all M" in ${whole} of the narrow widths (want 2 or more)`);
    } finally {
      await ctx.close();
    }
  }
} catch (e) {
  notes.wrong.push(`threw: ${String(e?.stack ?? e).slice(0, 2000)}`);
} finally {
  await browser?.close().catch(() => {});
  if (demo && demo.exitCode === null) {
    demo.kill("SIGTERM");
    await wait(1500);
  }
  writeFileSync(join(out, "webkit-notes.json"), J(notes, null, 2) + "\n");
  if (dir) rmSync(dir, { recursive: true, force: true });
}
console.log(J(notes, null, 2));
process.exit(notes.wrong.length ? 1 : 0);
