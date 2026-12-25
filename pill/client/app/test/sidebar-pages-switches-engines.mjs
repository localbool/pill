// The Views kit's wide switch (`.u-seg`, kit.css and switches.ts) in WebKit and in Chromium, from the frame's own
// serialized bootstrap and stylesheet: its ends are marked and masked, a real mouse reaches its last choice by pressing
// what shows and loses no press, the keyboard brings a choice into view, and nothing but the track moves (a board it
// stands on would). Left to right and right to left, and however a Page draws it on a press (HOW, below; #60664 P2-1).
// Where several can be made, one turned off stays in view, though its words change with it (#65082 n6) and the whole switch
// is drawn anew (n7). But a choice the Page takes away itself (a Reset, what its data says) is let go: the switch opens at
// the one made since, however it says so, and so does each of several of one name, a switch in every row of a table
// (#67664 P2-1). A switch that runs the other way from its page fades by its own direction (#60664 n5).
// Then a switch drawn empty and filled later opens at its choice (n1); in High Contrast neither way of writing fades (n3,
// Chromium alone: Playwright's WebKit has no forced colours); and a long table's `scrollTo` from the Page's own key
// handler lands on its row under `scroll-behavior: smooth`, though rows grow on the way (n2); one asked for a row before
// the app put the page back where it was left stays there (n4); and one with a switch in its rows stands 4px clear of it
// under a finger, on a tablet and a phone (#59099 m2). Not the live app:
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
 *  again, at once or once its answer came; empties it till then; or, where several can be made, fills it again or draws
 *  it anew, each choice not made with its count or without. */
const HOW = ["marks", "replaces", "refills", "refills-later", "empties-first", "toggles", "toggles-anew", "toggles-counts", "toggles-counts-anew"];
/** The document as the app assembles one (sandbox.ts `assemble`): its mode, frame and pointer are on it from the start. */
const head = (rtl, pointer = "fine", frame = "desk", scrollY = 0) => `<!doctype html><html${rtl ? ' dir="rtl"' : ""} data-mode="dark" data-frame="${frame}" data-pointer="${pointer}"><head><meta charset="utf-8"><script>${frameScript({ token: "0".repeat(32), kit: 2, mode: "dark", frame, pointer, scrollY })}<\/script><style>${kit}</style></head>`;
const page = (rtl, how, dir) => `${head(rtl)}
<body><main class="u-page"><div id="board" style="overflow-x:auto;width:420px"><div style="width:1200px;padding:40px"><div class="u-seg" id="s"${dir ? ` dir="${dir}"` : ""} role="${how.startsWith("toggles") ? "group" : "radiogroup"}" aria-label="Source" style="width:340px"></div></div></div></main>
<script>
const WORDS = ${JSON.stringify(WORDS)}, how = ${JSON.stringify(how)}, many = how.startsWith("toggles"), counts = how.includes("counts"), late = how === "late";
let made = new Set([late ? 8 : 0]);
const at = () => document.getElementById("s");
function fill(seg) { seg.textContent = ""; WORDS.forEach((w, i) => { const b = document.createElement("button"); b.type = "button"; b.dataset.i = i; if (!many) b.setAttribute("role", "radio"); b.setAttribute(many ? "aria-pressed" : "aria-checked", String(made.has(i))); b.textContent = counts && !made.has(i) ? w + " " + (i + 3) : w; seg.append(b); }); }
if (late) setTimeout(() => fill(at()), 300); else fill(at());
document.addEventListener("click", (e) => {
  const b = e.target.closest("#s > button"); if (!b) return;
  const i = Number(b.dataset.i);
  if (many) made.has(i) ? made.delete(i) : made.add(i); else made = new Set([i]);
  if (how === "marks") for (const c of at().children) c.setAttribute("aria-checked", String(c === b));
  else if (how === "replaces" || how.endsWith("-anew")) { const n = at().cloneNode(false); fill(n); at().replaceWith(n); }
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
/** The same table asked for row 200 before the app puts the page back at 5280 (row 120, where the rows hold a button). */
const back = `${head(false, "coarse", "desk", 5280)}
<body><main class="u-page"><div id="t"></div></main><script>
const t = pill.ui.virtualTable(document.getElementById("t"), { label: "Far", columns: [{ key: "w", label: "What" }, { key: "act", label: "Next" }], rows: Array.from({ length: 300 }, (_, i) => ({ w: "Row " + i })), render: (r, c) => { if (c.key !== "act") return r[c.key]; if (Number(r.w.slice(4)) < 100) return ""; const b = document.createElement("button"); b.type = "button"; b.className = "u-btn soft"; b.textContent = "Open"; return b; } });
t.scrollTo(200);
pill.ready();
<\/script></body></html>`;
/** A long table with a switch in every row. */
const held = (frame) => `${head(false, "coarse", frame)}
<body><main class="u-page"><div id="t"></div></main><script>
pill.ui.virtualTable(document.getElementById("t"), { label: "Hosts", columns: [{ key: "w", label: "Host" }, { key: "on", label: "Alerts", width: "160px" }], rows: Array.from({ length: 5 }, (_, i) => ({ w: "Host " + i })), render: (r, c) => { if (c.key !== "on") return r[c.key]; const s = document.createElement("div"); s.className = "u-seg"; for (const [w, on] of [["On", true], ["Off", false]]) { const b = document.createElement("button"); b.type = "button"; b.setAttribute("aria-pressed", String(on)); b.textContent = w; s.append(b); } return s; } });
<\/script></body></html>`;
/** A switch drawn whole each time, one choice made or several, and `choose(...)`: the Page's own say, from outside it.
 *  `after`: how long the Page takes to answer a press; `inPlace`: a press marks the choice there, and only the Page's own
 *  say draws the switch anew; `refocus`: the keyboard is put back on the choice pressed. */
const outside = ({ role, many, after = 0, inPlace, refocus }) => `${head(false)}
<body><main class="u-page"><div class="u-seg" id="s" role="${role ? "radiogroup" : "group"}" aria-label="Source" style="width:340px"></div></main><script>
const WORDS = ${JSON.stringify(WORDS)}, said = ${JSON.stringify(role ? "aria-checked" : "aria-pressed")};
let made = new Set([0]);
const at = () => document.getElementById("s");
function draw() { const n = at().cloneNode(false); WORDS.forEach((w, i) => { const b = document.createElement("button"); b.type = "button"; b.dataset.i = i; ${role ? 'b.setAttribute("role", "radio"); ' : ""}b.setAttribute(said, String(made.has(i))); b.textContent = w; n.append(b); }); at().replaceWith(n); }
draw();
globalThis.choose = (...to) => { made = new Set(to); draw(); };
document.addEventListener("click", (e) => { const b = e.target.closest("#s > button"); if (!b) return; const i = Number(b.dataset.i); const say = () => { if (${!!many}) made.has(i) ? made.delete(i) : made.add(i); else made = new Set([i]); if (${!!inPlace}) for (const c of at().children) c.setAttribute(said, String(made.has(Number(c.dataset.i)))); else draw(); if (${!!refocus}) at().children[i].focus({ focusVisible: true, preventScroll: true }); }; ${after ? `setTimeout(say, ${after})` : "say()"}; });
<\/script></body></html>`;
/** What is done to one, and the choice that is to be in view at the end: `press`, `key` (come to from the keyboard, not
 *  pressed) and `choose`, each on its own. */
const SAYS = [
  ["reset", {}, [["press", 11], ["choose", 0]], 0],
  ["reset", { role: true }, [["press", 11], ["choose", 0]], 0],
  ["live data", {}, [["press", 11], ["choose", 11], ["choose", 5]], 5],
  ["reset, the keyboard put back", { refocus: true }, [["press", 11], ["choose", 0]], 0],
  ["reset, answered late", { after: 80 }, [["press", 11], ["choose", 0]], 0],
  ["reset, marked in place late", { after: 80, inPlace: true }, [["press", 11], ["choose", 0]], 0],
  ["reset, pressed when made already", {}, [["press", 11], ["press", 11], ["choose", 0]], 0],
  ["live data, the keyboard on it", {}, [["choose", 5], ["key", 11], ["choose", 5]], 5],
  ["drawn again, the same made", {}, [["press", 11], ["choose", 11]], 11],
  ["several, reset", { many: true }, [["press", 11], ["choose", 0]], 0],
  ["several, turned off", { many: true }, [["press", 11], ["press", 11]], 11],
  ["several, turned off, answered late", { many: true, after: 80 }, [["press", 11], ["press", 11]], 11],
  ["several, turned off, drawn again", { many: true }, [["press", 11], ["press", 11], ["choose", 0]], 11],
];
/** A long table with a wide switch of one name in every row, its choice made the last for odd rows and the first else. */
const named = `${head(false)}
<body><main class="u-page"><div id="t"></div></main><script>
const WORDS = ${JSON.stringify(WORDS)}, made = new Map();
globalThis.t = pill.ui.virtualTable(document.getElementById("t"), { label: "Hosts", columns: [{ key: "w", label: "Host" }, { key: "on", label: "Source", width: "340px" }], rows: Array.from({ length: 300 }, (_, i) => ({ i, w: "Host " + i })), render: (r, c) => { if (c.key !== "on") return r[c.key]; const s = document.createElement("div"); s.className = "u-seg"; s.setAttribute("role", "group"); s.setAttribute("aria-label", "Source"); s.dataset.row = r.i; const on = made.get(r.i) ?? (r.i % 2 ? WORDS.length - 1 : 0); WORDS.forEach((w, i) => { const b = document.createElement("button"); b.type = "button"; b.setAttribute("aria-pressed", String(i === on)); b.textContent = w; b.addEventListener("click", () => { made.set(r.i, i); for (const x of s.children) x.setAttribute("aria-pressed", String(x === b)); }); s.append(b); }); return s; } });
<\/script></body></html>`;
/** Whether a choice's middle shows, clear of the fades. */
const SHOWS = `(s, i) => { const b = s.getBoundingClientRect(), c = s.children[i].getBoundingClientRect(), x = c.left + c.width / 2; return x >= b.left + (s.hasAttribute('data-scrolled') ? 24 : 0) && x <= b.right - (s.hasAttribute('data-more') ? 32 : 0); }`;
const WHERE = `(() => { const s = document.getElementById('s'), b = s.getBoundingClientRect(), rtl = getComputedStyle(s).direction === 'rtl'; const more = s.hasAttribute('data-more'), back = s.hasAttribute('data-scrolled'); const [l, r] = rtl ? [more ? 32 : 0, back ? 24 : 0] : [back ? 24 : 0, more ? 32 : 0]; const kids = [...s.children]; const shows = kids.map((c, i) => [i, c.getBoundingClientRect()]).filter(([, c]) => { const x = c.left + c.width / 2; return x >= b.left + l && x <= b.right - r; }).map(([i]) => i); const m = getComputedStyle(s); return { more, back, mask: /linear-gradient/.test(m.maskImage || m.webkitMaskImage || ''), left: /to left/.test(m.maskImage || m.webkitMaskImage || ''), last: shows.at(-1) ?? -1, made: kids.findLastIndex((c) => c.matches('[aria-checked="true"], [aria-pressed="true"]')), at: Math.round(s.scrollLeft), board: document.getElementById('board').scrollLeft, page: scrollX, bar: s.offsetHeight - s.clientHeight }; })()`;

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
    // Every way of drawing it, both ways of writing; then a switch that runs the other way from the page it is on.
    const runs = [...HOW.flatMap((how) => [[how, false], [how, true]]), ["marks", true, "ltr"], ["marks", false, "rtl"]];
    for (const [how, rtl, dir] of runs) {
      const { p, errors, close } = await open(page(rtl, how, dir));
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
      // Turned off again, where several can be made: the track stays at it, its end.
      let off = null;
      if (how.startsWith("toggles") && w.made === WORDS.length - 1) {
        const b = await p.locator(`#s > :nth-child(${WORDS.length})`).boundingBox();
        await p.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
        await p.waitForTimeout(900);
        off = await p.evaluate(WHERE);
      }
      await p.evaluate(() => document.querySelector("#s > :nth-child(1)").focus({ focusVisible: true, preventScroll: true }));
      await p.keyboard.press("Shift");
      await p.waitForTimeout(900);
      const key = await p.evaluate(WHERE);
      // Back at its start: right to left, Chromium may rest 1px past 0 where the words' widths are fractions.
      const stays = !how.startsWith("toggles") || (off !== null && off.made !== WORDS.length - 1 && off.last === WORDS.length - 1 && !off.more && off.back);
      const ok = stays && start.left === (dir ? dir === "rtl" : rtl) && start.more && !start.back && start.mask && start.bar === 0 && w.made === WORDS.length - 1 && !w.more && w.back && w.mask && both && !lost && Math.abs(key.at) <= 1 && !key.back && key.more && [start, w, key].every((x) => x.board === start.board && x.page === 0) && !errors.length;
      say({ ok, how, rtl, dir, presses: n, lost, both, start, end: w, off, key, errors });
      await close();
    }
    for (const [what, kind, steps, want] of SAYS) {
      const { p, errors, close } = await open(outside(kind));
      await p.waitForTimeout(300);
      const seen = [];
      for (const [how, ...to] of steps) {
        if (how === "choose") await p.evaluate((x) => choose(...x), to);
        else if (how === "press") await p.evaluate((i) => document.querySelectorAll("#s > button")[i].click(), to[0]);
        else {
          await p.evaluate((i) => document.querySelectorAll("#s > button")[i].focus({ focusVisible: true, preventScroll: true }), to[0]);
        }
        await p.waitForTimeout(900);
        seen.push(await p.evaluate(`(() => { const s = document.getElementById('s'), shows = ${SHOWS}; return [...s.children].flatMap((c, i) => (shows(s, i) ? [i] : [])); })()`));
      }
      say({ ok: seen.at(-1).includes(want) && !errors.length, how: `said from outside: ${what}`, ...kind, want, seen, errors });
      await close();
    }
    {
      const { p, errors, close } = await open(named);
      await p.waitForTimeout(500);
      const all = () => p.evaluate(`(() => { const shows = ${SHOWS}; return [...document.querySelectorAll('.u-seg')].map((s) => [Number(s.dataset.row), shows(s, [...s.children].findIndex((c) => c.getAttribute('aria-pressed') === 'true'))]); })()`);
      const out = [];
      await p.evaluate(() => scrollTo(0, 60 * 36));
      await p.waitForTimeout(400);
      await p.evaluate(() => document.querySelector('.u-seg[data-row="62"]').lastElementChild.click());
      await p.waitForTimeout(900);
      for (const by of [3, 1, 40, -44]) {
        await p.evaluate((n) => scrollBy(0, n * 36), by);
        await p.waitForTimeout(400);
        const got = await all();
        out.push([got.length, got.filter(([, ok]) => !ok).map(([r]) => r)]);
      }
      say({ ok: out.every(([n, hid]) => n > 10 && !hid.length) && !errors.length, how: "one name in every row of a long table", out, errors });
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
    {
      const { p, errors, close } = await open(back);
      await p.waitForTimeout(900);
      const got = await p.evaluate(() => { const y = document.querySelector(".u-vt-head").getBoundingClientRect().bottom; const row = [...document.querySelectorAll(".u-vt-row")].find((r) => r.getBoundingClientRect().bottom > y + 1); return { y: Math.round(scrollY), top: Number(row.getAttribute("aria-rowindex")) - 2, high: row.getBoundingClientRect().height }; });
      say({ ok: Math.abs(got.top - 120) <= 1 && got.high === 52 && !errors.length, how: "put-back-after-scrollTo", ...got, errors });
      await close();
    }
    for (const frame of ["desk", "phone"]) {
      const { p, errors, close } = await open(held(frame));
      await p.waitForTimeout(500);
      const got = await p.evaluate(() => ({ head: document.querySelector(".u-vt-head").getBoundingClientRect().height, rows: [...document.querySelectorAll(".u-vt-row")].map((r) => { const a = r.getBoundingClientRect(), b = r.querySelector(".u-seg").getBoundingClientRect(); return [a.height, b.top - a.top, a.bottom - b.bottom].map((n) => Math.round(n * 10) / 10); }) }));
      say({ ok: got.rows.length === 5 && got.rows.every(([h, t, b]) => h === 56 && t >= 4 && b >= 4) && got.head === (frame === "phone" ? 52 : 44) && !errors.length, how: "switch-in-a-long-table", frame, ...got, errors });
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
