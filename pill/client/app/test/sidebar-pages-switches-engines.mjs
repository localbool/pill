// The Views kit's wide switch (`.u-seg`, kit.css and switches.ts) in WebKit and in Chromium, from the frame's own
// serialized bootstrap and stylesheet: its ends are marked and masked, a real mouse reaches its last choice by pressing
// what shows and loses no press, the keyboard brings a choice into view, and nothing but the track moves (a board it
// stands on would). Left to right and right to left, and however a Page draws it on a press (HOW, below; #60664 P2-1).
// Then a switch drawn empty and filled later opens at its choice (n1); in High Contrast neither way of writing fades (n3,
// Chromium alone: Playwright's WebKit has no forced colours); and a long table's `scrollTo` from the Page's own key
// handler lands on its row under `scroll-behavior: smooth`, though rows grow on the way (n2). Not the live app:
// test/sidebar-pages-kit-rows-shots.mjs is that, in Chromium alone. Prints one JSON line per run; exits 1 when one
// misses, or a browser asked for does not start.
//
//   PLAYWRIGHT_DIR=<folder with node_modules/playwright> CHROME=… node test/sidebar-pages-switches-engines.mjs [webkit,chromium]
//
// Not a test of the suite (no `.test.mjs`): it needs Playwright's WebKit.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src/sidebar-pages");
const { frameScript } = await load("sidebar-pages/frame");
const kit = readFileSync(join(SRC, "kit.css"), "utf8");
const WORDS = ["X", "Search", "Newsletter", "Product Hunt", "Hacker News", "YouTube", "Podcasts", "Partners", "Direct", "Conferences", "Referrals", "Communities"];
/** What a Page does with its switch on a press: marks the choice made; draws the whole switch anew; fills the same one
 *  again, at once or once its answer came; empties it till then; or, where several can be made, fills it again. */
const HOW = ["marks", "replaces", "refills", "refills-later", "empties-first", "toggles"];
/** The document as the app assembles one (sandbox.ts `assemble`): its mode, frame and pointer are on it from the start. */
const head = (rtl, pointer = "fine") => `<!doctype html><html${rtl ? ' dir="rtl"' : ""} data-mode="dark" data-frame="desk" data-pointer="${pointer}"><head><meta charset="utf-8"><script>${frameScript({ token: "0".repeat(32), kit: 2, mode: "dark", frame: "desk", pointer, scrollY: 0 })}<\/script><style>${kit}</style></head>`;
const page = (rtl, how) => `${head(rtl)}
<body><main class="u-page"><div id="board" style="overflow-x:auto;width:420px"><div style="width:1200px;padding:40px"><div class="u-seg" id="s" role="${how === "toggles" ? "group" : "radiogroup"}" aria-label="Source" style="width:340px"></div></div></div></main>
<script>
const WORDS = ${JSON.stringify(WORDS)}, how = ${JSON.stringify(how)}, many = how === "toggles", late = how === "late";
let made = new Set([late ? 8 : 0]);
const at = () => document.getElementById("s");
function fill(seg) { seg.textContent = ""; WORDS.forEach((w, i) => { const b = document.createElement("button"); b.type = "button"; b.dataset.i = i; if (!many) b.setAttribute("role", "radio"); b.setAttribute(many ? "aria-pressed" : "aria-checked", String(made.has(i))); b.textContent = w; seg.append(b); }); }
if (late) setTimeout(() => fill(at()), 300); else fill(at());
document.addEventListener("click", (e) => {
  const b = e.target.closest("#s > button"); if (!b) return;
  const i = Number(b.dataset.i);
  if (many) made.has(i) ? made.delete(i) : made.add(i); else made = new Set([i]);
  if (how === "marks") for (const c of at().children) c.setAttribute("aria-checked", String(c === b));
  else if (how === "replaces") { const n = at().cloneNode(false); fill(n); at().replaceWith(n); }
  else if (how === "refills" || many) fill(at());
  else if (how === "refills-later") setTimeout(() => fill(at()), 80);
  else { at().textContent = ""; setTimeout(() => fill(at()), 120); }
});
<\/script></body></html>`;
/** A long table whose rows hold a button from row 100 on, under a finger, and a Page's own key that goes to row 200. */
const table = `${head(false, "coarse")}
<body><main class="u-page"><div id="t"></div></main><style>html{scroll-behavior:smooth}</style><script>
const t = pill.ui.virtualTable(document.getElementById("t"), { label: "Far", columns: [{ key: "w", label: "What" }, { key: "act", label: "Next" }], rows: Array.from({ length: 300 }, (_, i) => ({ w: "Row " + i })), render: (r, c) => { if (c.key !== "act") return r[c.key]; if (Number(r.w.slice(4)) < 100) return ""; const b = document.createElement("button"); b.type = "button"; b.className = "u-btn soft"; b.textContent = "Open"; return b; } });
document.addEventListener("keydown", (e) => { if (e.key === "j") t.scrollTo(200); });
<\/script></body></html>`;
const WHERE = `(() => { const s = document.getElementById('s'), b = s.getBoundingClientRect(), rtl = document.dir === 'rtl'; const more = s.hasAttribute('data-more'), back = s.hasAttribute('data-scrolled'); const [l, r] = rtl ? [more ? 32 : 0, back ? 24 : 0] : [back ? 24 : 0, more ? 32 : 0]; const kids = [...s.children]; const shows = kids.map((c, i) => [i, c.getBoundingClientRect()]).filter(([, c]) => { const x = c.left + c.width / 2; return x >= b.left + l && x <= b.right - r; }).map(([i]) => i); const m = getComputedStyle(s); return { more, back, mask: /linear-gradient/.test(m.maskImage || m.webkitMaskImage || ''), last: shows.at(-1) ?? -1, made: kids.findLastIndex((c) => c.matches('[aria-checked="true"], [aria-pressed="true"]')), at: Math.round(s.scrollLeft), board: document.getElementById('board').scrollLeft, page: scrollX, bar: s.offsetHeight - s.clientHeight }; })()`;

const pw = process.env.PLAYWRIGHT_DIR ? createRequire(join(resolve(process.env.PLAYWRIGHT_DIR), "package.json"))("playwright") : await import("playwright-core");
let bad = false;
for (const name of (process.argv[2] ?? "webkit,chromium").split(",")) {
  let browser;
  try {
    browser = await pw[name].launch(name === "chromium" ? { executablePath: process.env.CHROME || undefined, args: ["--no-sandbox"] } : {});
    const say = (o) => {
      bad ||= !o.ok;
      console.log(JSON.stringify({ browser: name, version: browser.version(), ...o }));
    };
    const open = async (html, media) => {
      const ctx = await browser.newContext({ viewport: { width: 900, height: 600 }, ...media });
      const p = await ctx.newPage();
      const errors = [];
      p.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
      await p.setContent(html);
      return { p, errors, close: () => ctx.close() };
    };
    for (const how of HOW) for (const rtl of [false, true]) {
      const { p, errors, close } = await open(page(rtl, how));
      await p.waitForTimeout(500);
      const start = await p.evaluate(WHERE);
      let w = start, lost = 0, both = false, n = 0;
      for (; n < 16 && w.made !== WORDS.length - 1 && w.last >= 0; n++) {
        const to = w.last, b = await p.locator(`#s > :nth-child(${to + 1})`).boundingBox();
        await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
        await p.mouse.down();
        await p.waitForTimeout(150);
        await p.mouse.up();
        await p.waitForTimeout(900);
        w = await p.evaluate(WHERE);
        if (w.made !== to) lost++;
        both ||= w.more && w.back && w.mask;
      }
      await p.evaluate(() => document.querySelector("#s > :nth-child(1)").focus({ focusVisible: true, preventScroll: true }));
      await p.keyboard.press("Shift");
      await p.waitForTimeout(900);
      const key = await p.evaluate(WHERE);
      const ok = start.more && !start.back && start.mask && start.bar === 0 && w.made === WORDS.length - 1 && !w.more && w.back && w.mask && both && !lost && key.at === 0 && [start, w, key].every((x) => x.board === start.board && x.page === 0) && !errors.length;
      say({ ok, how, rtl, presses: n, lost, both, start, end: w, key, errors });
      await close();
    }
    for (const rtl of [false, true]) {
      const { p, errors, close } = await open(page(rtl, "late"));
      const empty = await p.evaluate(WHERE);
      await p.waitForTimeout(900);
      const w = await p.evaluate(WHERE);
      const shows = await p.evaluate(() => { const s = document.getElementById("s").getBoundingClientRect(), c = document.querySelector("#s > :nth-child(9)").getBoundingClientRect(); return Math.round(Math.abs(c.left + c.width / 2 - s.left - s.width / 2)); });
      say({ ok: empty.made === -1 && w.made === 8 && shows <= 1 && w.more && w.back && !errors.length, how: "late", rtl, offCentre: shows, end: w, errors });
      await close();
    }
    if (name === "chromium")
      for (const rtl of [false, true]) {
        const { p, errors, close } = await open(page(rtl, "marks"), { forcedColors: "active" });
        await p.waitForTimeout(500);
        const on = await p.evaluate(() => matchMedia("(forced-colors: active)").matches);
        const w = await p.evaluate(WHERE);
        say({ ok: on && w.more && !w.mask && !errors.length, how: "high-contrast", rtl, on, end: w, errors });
        await close();
      }
    {
      const { p, errors, close } = await open(table);
      await p.waitForTimeout(500);
      await p.keyboard.press("j");
      const got = await p.evaluate(async () => {
        let was = -1, same = 0;
        for (let n = 0; n < 300 && same < 10; n++) { await new Promise((r) => setTimeout(r, 50)); same = Math.abs(scrollY - was) < 0.5 ? same + 1 : 0; was = scrollY; }
        const row = [...document.querySelectorAll(".u-vt-row")].find((r) => r.getAttribute("aria-rowindex") === "202");
        return { y: Math.round(scrollY), smooth: getComputedStyle(document.documentElement).scrollBehavior, off: row ? Math.round((row.getBoundingClientRect().top - document.querySelector(".u-vt-head").getBoundingClientRect().bottom) * 10) / 10 : null, high: row ? row.getBoundingClientRect().height : null };
      });
      say({ ok: got.smooth === "smooth" && got.off !== null && Math.abs(got.off) <= 2 && got.high === 52 && !errors.length, how: "scrollTo-from-a-key", ...got, errors });
      await close();
    }
  } catch (e) {
    bad = true;
    console.log(JSON.stringify({ ok: false, browser: name, error: String(e?.message ?? e).slice(0, 400) }));
  } finally {
    await browser?.close();
  }
}
process.exit(bad ? 1 : 0);
