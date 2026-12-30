// A notice's head and its sheet, at the largest text, right to left, and under a finger, in Chrome and in WebKit, the
// engine of an iPhone, an iPad and Safari (itm_01MB1WFVC02WK9DBTX1T67NJDW). Measured in the real app on the demo hub, on a
// desktop, an iPad both ways and a phone both ways, left to right and right to left, at 100% and 150% text (and at 125%,
// the largest the app's own setting offers, where the names give way):
//
//   - the file's revision ("Rev 1", its menu's "Rev 1 of 2", and the long "Viewing rev 1, latest is 2") stands whole in its pill, top to foot, on one line;
//   - the thread a notice (or an ask) came from is named from its first letter, and cut at its last, whichever way the
//     name and the page read: an English name on an Arabic page, an Arabic one on an English page;
//   - the title stands between the same two edges as the line under it, on a phone as on a desktop, the page's own way;
//   - a project's name stands whole while the thread's can still give way, on an ask as on a notice; and nothing on that
//     line stands over what comes after it, with a long project's name, three files and last year's date on an upright iPad;
//   - every action in a plain notice's sheet is a finger's 44px, pressed at its very edges, on an iPad as on a phone.
//
//   CHROME=… PLAYWRIGHT_DIR=<folder with node_modules/playwright and its WebKit> node --test test/notice-header-scale-rtl.test.mjs
//
// Without PLAYWRIGHT_DIR the WebKit half is skipped, and says so. `NOTICE_HEAD_SHOTS=<folder>` keeps pictures of each,
// Dark and Light; `NOTICE_HEAD_DIST=<built app>` measures another build.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const J = JSON.stringify;
const HUB = resolve(here, "../../../target/release/pill-hub");
const DIST = process.env.NOTICE_HEAD_DIST ? resolve(process.env.NOTICE_HEAD_DIST) : resolve(here, "../dist");
const skip = (!process.env.CHROME && "CHROME is not set") || (!existsSync(HUB) && "no pill-hub build") || (!existsSync(DIST) && "no build");
const shots = process.env.NOTICE_HEAD_SHOTS ? resolve(process.env.NOTICE_HEAD_SHOTS) : null;

const NAME = "User Persona Simulations (5x gpt-6.3-astra Isolated Live E2E) for the whole checkout, address form and receipts, on every storefront we run";
const ARABIC = "محاكاة شخصيات المستخدمين للتحقق من صفحة الدفع ونموذج العنوان والإيصالات في كل واجهات المتجر التي نديرها هذا العام وفي العام القادم أيضا";
const TITLE = "The five personas' report is ready, and two of them stopped at the address form before they paid for anything at all in the store";

const LONG_PROJECT = "Northwind Storefront Migration and Checkout";
// A finger reads the moment itself, and its year once that is over: the longest date a notice says (`dayClock`).
const LAST_YEAR = "28 Dec 2025, 14:02";

const VIEWS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "tablet", width: 834, height: 1194, finger: true, sheet: true },
  { name: "ipad-mini", width: 744, height: 1133, finger: true, only: ["many"] },
  { name: "ipad-landscape", width: 1194, height: 834, finger: true, sheet: true },
  { name: "phone", width: 390, height: 844, finger: true, sheet: true },
  { name: "phone-landscape", width: 844, height: 390, finger: true, sheet: true },
];
const STATES = [
  { dir: "ltr", scale: 1 },
  { dir: "ltr", scale: 1.5 },
  { dir: "rtl", scale: 1 },
  { dir: "rtl", scale: 1.5 },
];

/** With the largest text the app itself offers between the two. */
const NAMED = [...STATES, { dir: "ltr", scale: 1.25 }, { dir: "rtl", scale: 1.25 }];

const TOOLS = `
  const box = (e) => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height }; };
  const seen = (e) => !!e && e.getClientRects().length > 0;
  // Its words as laid out, cut or not: how high they stand, how wide they would be, and its first and last letters.
  const words = (e) => {
    const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT), all = [];
    for (let n; (n = walk.nextNode()); ) if (n.data.trim()) all.push(n);
    const at = (n, i) => { const g = document.createRange(); g.setStart(n, i); g.setEnd(n, i + 1); const r = g.getBoundingClientRect(); return { l: r.left, r: r.right }; };
    const g = document.createRange();
    g.selectNodeContents(e);
    const lines = [...g.getClientRects()].filter((r) => r.width > 0), last = all.at(-1);
    return { l: Math.min(...lines.map((r) => r.left)), r: Math.max(...lines.map((r) => r.right)), t: Math.min(...lines.map((r) => r.top)), b: Math.max(...lines.map((r) => r.bottom)), first: at(all[0], all[0].data.search(/\\S/)), last: at(last, last.data.trimEnd().length - 1), said: e.textContent.trim() };
  };
`;

/** In the page: the head of the notice or the ask that is open. */
const HEAD = `(() => {
  ${TOOLS}
  const main = document.querySelector('.main.akv'), h1 = [...main.querySelectorAll('h1.akv-t')].find(seen), line = main.querySelector('.akv-h .akv-m');
  const link = line.querySelector('.akv-from .ask-from-l'), project = line.querySelector('.akp > .akp-n'), rev = [...main.querySelectorAll('.dlv-bar .dlv-rev')].find(seen);
  const ways = [...main.querySelectorAll('.akv-tr>.akv-acts,.pgh>.akv-acts')].find(seen);
  const col = box(line), t = box(h1);
  return {
    finger: matchMedia('(pointer: coarse)').matches, rtl: getComputedStyle(h1).direction === 'rtl', col,
    title: { ...t, words: words(h1), whole: h1.dataset.whole !== undefined, row: !!ways && box(ways).t < t.b - 1 && box(ways).b > t.t + 1 && !h1.closest('.pgh[data-trail=stacked]') ? box(ways) : null },
    // Its words are cut by the bdi they are isolated in (To, AskOrigin.tsx).
    link: link && { ...box(link), words: words(link), over: getComputedStyle(link.querySelector('bdi') ?? link).textOverflow },
    project: project && { ...box(project), words: words(project), over: getComputedStyle(project).textOverflow },
    // What stands on the source's line, by itself: the project, the thread, then the state, the files and the date.
    line: [...line.querySelectorAll('.akv-from>.akp,.akv-from .ask-from-l,.akn-chip,.akv-st,.akv-fact')].filter(seen).map((e) => ({ said: e.textContent.trim(), fact: e.matches('.akv-fact'), ...box(e) })),
    chips: [...line.querySelectorAll('.akn-chip,.akv-st')].filter(seen).map((e) => ({ ...box(e), words: words(e) })),
    rev: rev ? { menu: rev.matches('.dlv-rev-btn'), ...box(rev), words: words(rev), over: getComputedStyle(rev).textOverflow, scroll: rev.scrollHeight, client: rev.clientHeight, bar: box(rev.closest('.dlv-bar')), radius: getComputedStyle(rev).borderRadius } : null,
    wide: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };
})()`;

/** In the page: the sheet's actions, each with how far a finger reaches of it, up and down from its middle. */
const FOOT = `(() => {
  ${TOOLS}
  const s = document.querySelector('.u-sheet.mbi-sheet'), meta = box(s.querySelector('.mbi-sm')), chip = s.querySelector('.mbi-chip');
  const acts = [...s.querySelectorAll('.u-sheet-f > .u-btn')].filter(seen).map((e) => {
    const b = box(e), x = (b.l + b.r) / 2, y = (b.t + b.b) / 2, on = (dx, dy) => e.contains(document.elementFromPoint(x + dx, y + dy));
    let tall = on(0, 0) ? 1 : 0, wide = tall;
    for (let d = 1; d < 40 && on(0, d); d++) tall++;
    for (let d = 1; d < 40 && on(0, -d); d++) tall++;
    for (let d = 1; d < 400 && on(d, 0); d++) wide++;
    for (let d = 1; d < 400 && on(-d, 0); d++) wide++;
    const c = getComputedStyle(e);
    return { said: e.textContent.trim(), tag: e.tagName, ...b, tall, wide, face: b.h - parseFloat(c.borderTopWidth) - parseFloat(c.borderBottomWidth), clip: c.backgroundClip, words: words(e) };
  });
  return { solo: s.classList.contains('mbi-solo'), acts, gap: Math.min(...acts.map((a) => a.t)) - meta.b, chip: chip && { clips: getComputedStyle(chip).overflow !== 'visible', ...box(chip), words: words(chip) }, sheet: box(s) };
})()`;

/**
 * Cut at its end and never at its start: its first letter stands in its box, on the side its own words start. A letter the
 * ellipsis took is laid out past the box in Chrome, and has no width in WebKit.
 */
function named(what, e, arabic) {
  const bad = [];
  const cut = e.words.r - e.words.l > e.w + 0.5;
  const taken = (x) => x.r - x.l < 0.01;
  if (taken(e.words.first) || e.words.first.l < e.l - 1 || e.words.first.r > e.r + 1) bad.push(`${what} is cut at its start: its first letter ${J(e.words.first)} in ${J([e.l, e.r])}`);
  if (cut && !taken(e.words.last) && (arabic ? e.words.last.l >= e.l : e.words.last.r <= e.r)) bad.push(`${what} is too long for its room, and not cut at its end: ${J(e.words.last)} in ${J([e.l, e.r])}`);
  if (cut && e.over && e.over !== "ellipsis") bad.push(`${what} is cut with no ellipsis`);
  return { cut, bad };
}
const stands = (what, e) => (e.words.t < e.t - 0.5 || e.words.b > e.b + 0.5 ? [`${what} is cut by its pill: ${e.words.t.toFixed(1)} to ${e.words.b.toFixed(1)} in ${e.t.toFixed(1)} to ${e.b.toFixed(1)}`] : []);

/** Nothing on the source's line stands over anything else on it, or past the line's ends. */
function lineFaults({ line, col }) {
  const bad = [];
  const mid = (e) => (e.t + e.b) / 2;
  line.forEach((a, i) => {
    if (a.l < col.l - 0.5 || a.r > col.r + 0.5) bad.push(`${J(a.said)} runs off its line: ${J([a.l, a.r])} in ${J([col.l, col.r])}`);
    for (const b of line.slice(i + 1)) {
      const over = Math.min(a.r, b.r) - Math.max(a.l, b.l);
      if (Math.abs(mid(a) - mid(b)) < 12 && over > 0.5) bad.push(`${J(a.said)} stands ${over.toFixed(1)}px over ${J(b.said)}`);
    }
  });
  return bad;
}

function headFaults(at, m, { arabic = false, facts = null, rev = "", state }) {
  const bad = [];
  const say = (...x) => bad.push(...x.map((s) => `${at}: ${s}`));
  if (m.rtl !== (state.dir === "rtl")) say(`not ${state.dir}`);
  if (m.wide > 0) say(`the page is ${m.wide}px too wide`);
  // The title: from the column's start edge, to its end edge or to what stands beside it.
  const start = m.rtl ? m.col.r - m.title.r : m.title.l - m.col.l;
  const end = m.title.row ? (m.rtl ? m.title.l - m.title.row.r : m.title.row.l - m.title.r) : m.rtl ? m.title.l - m.col.l : m.col.r - m.title.r;
  if (Math.abs(start) > 0.5) say(`the title starts ${start.toFixed(1)}px off the page's own start edge`);
  if (end < -0.5) say(`the title runs ${(-end).toFixed(1)}px past ${m.title.row ? "the actions beside it" : "the page's end edge"}`);
  const title = named("the title", m.title, false);
  say(...title.bad);
  if (!title.cut) {
    const off = m.rtl ? m.title.r - m.title.words.r : m.title.words.l - m.title.l;
    if (Math.abs(off) > 1) say(`the title, whole, stands ${off.toFixed(1)}px off its start edge`);
  }
  say(...lineFaults(m));
  if (!m.link) say("no thread is named");
  // Beside a long project and three facts the thread's name may have no room left at all.
  else if (!facts) say(...named("the thread's name", m.link, arabic).bad);
  if (!m.project) say("no project is named");
  else if (facts) {
    const read = m.line.filter((e) => e.fact).map((e) => e.said);
    if (J(read) !== J(facts)) say(`the facts read ${J(read)}, not ${J(facts)}`);
    if (m.project.words.said !== LONG_PROJECT) say(`the project is ${J(m.project.words.said)}`);
    // Its first letter has to have room to stand in.
    if (m.project.w >= 24) say(...named("the project's name", m.project, false).bad);
  } else {
    // A short one: the thread's gives way, and it stands whole.
    const p = named("the project's name", m.project, false);
    say(...p.bad);
    if (p.cut || m.project.words.last.r - m.project.words.last.l < 0.01) say("the project's short name is cut");
  }
  for (const c of m.chips) say(...stands(`"${c.words.said}"`, c));
  if (rev) {
    if (m.rev?.words.said !== rev) say(`the file says ${J(m.rev?.words.said)}, not ${J(rev)}`);
    else {
      say(...stands("the revision", m.rev), ...named("the revision", m.rev, false).bad);
      if (m.rev.scroll > m.rev.client + 0.5) say(`the revision holds ${m.rev.scroll}px in ${m.rev.client}`);
      if (m.rev.words.b - m.rev.words.t > 40) say("the revision stands on two lines");
      if (parseFloat(m.rev.radius) < m.rev.h / 2) say(`the revision's pill is a box: ${m.rev.radius} round ${m.rev.h}px`);
      if (m.rev.t < m.rev.bar.t || m.rev.b > m.rev.bar.b) say(`the revision is taller than its bar: ${J([m.rev.t, m.rev.b, m.rev.bar.t, m.rev.bar.b])}`);
      if (state.scale === 1 && !m.rev.menu && Math.abs(m.rev.h - 20) > 0.5) say(`the revision's pill is ${m.rev.h}px tall at the default text, not 20`);
    }
  }
  return bad;
}

let app = null;
let project = "";
let northwind = "";
const notices = {};
const asks = {};
const stop = new AbortController();
before(async () => {
  if (skip) return;
  const had = process.env.PILL_DEMO_HUB_ENV;
  process.env.PILL_HUB_BIN = HUB;
  process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "redpill,inbox_history" });
  const { openApp } = await import("./browser.mjs");
  const { cmd, registerKept, rows, uploadKept } = await import("./deliverables-seed.mjs");
  const { createHash } = await import("node:crypto");
  const { madeId } = await import("./asks-interactive-world.mjs");
  try {
    app = await openApp({ quiet: true, room: 64, signal: stop.signal, ...(process.env.NOTICE_HEAD_DIST ? { dist: DIST } : {}) });
  } finally {
    if (had === undefined) delete process.env.PILL_DEMO_HUB_ENV;
    else process.env.PILL_DEMO_HUB_ENV = had;
  }
  const { hub } = app;
  project = madeId(cmd(hub, "project.create", { name: "Atlas Store" }));
  const thread = madeId(cmd(hub, "thread.create", { project, title: NAME, harness: "claude-code" }));
  const arabic = madeId(cmd(hub, "thread.create", { project, title: ARABIC, harness: "claude-code" }));
  const post = (key, text, from = thread) => {
    cmd(hub, "notice.post", { project, thread: from, text, key }, from);
    return rows(hub, "notice").find((n) => n.text === text).id;
  };
  const report = (n) => Buffer.from(`# Persona report\n\nThree of five finished the checkout.\n\n## What stopped the others\n\nThe address form asked for a county, and neither had one to give.\n${"\nChecked again.\n".repeat(n)}`);
  const file = (name, from = thread, of = project) => registerKept(hub, { project: of, thread: from, name, mime: "text/markdown", bytes: report(0) });
  const pin = (notice, deliverable, from = thread) => cmd(hub, "deliverable.pin", { notice, deliverables: [{ deliverable, revision: rows(hub, "deliverable").find((d) => d.id === deliverable).head_revision }] }, from);
  notices.file = post("head-file", `${TITLE}\n\nThree finished the checkout.`);
  pin(notices.file, file("Persona report.md"));
  // Pinned at its first revision, and written again since.
  notices.old = post("head-old", "The report was pinned\n\nAnd then written again.");
  const again = file("Second report.md");
  pin(notices.old, again);
  const bytes = report(1);
  cmd(hub, "deliverable.commit_revision", { deliverable: again, content_ref: { kind: "attachment", attachment: uploadKept(hub, "Second report.md", "text/markdown", bytes) }, sha256: createHash("sha256").update(bytes).digest("hex"), byte_size: bytes.length, summary: "Checked again", expect_head: rows(hub, "deliverable").find((d) => d.id === again).head_revision }, thread);
  notices.arabic = post("head-arabic", "A report from the Arabic storefront\n\nThree finished the checkout.", arabic);
  pin(notices.arabic, file("Arabic report.md", arabic), arabic);
  // Three files, from a project with a long name.
  northwind = madeId(cmd(hub, "project.create", { name: LONG_PROJECT }));
  const moving = madeId(cmd(hub, "thread.create", { project: northwind, title: NAME, harness: "claude-code" }));
  cmd(hub, "notice.post", { project: northwind, thread: moving, text: "Three reports from the move\n\nEach is on its own.", key: "head-many" }, moving);
  notices.many = rows(hub, "notice").find((n) => n.text.startsWith("Three reports from the move")).id;
  const three = ["Moved.md", "Left behind.md", "Next.md"].map((name) => file(name, moving, northwind));
  cmd(hub, "deliverable.pin", { notice: notices.many, deliverables: three.map((deliverable) => ({ deliverable, revision: rows(hub, "deliverable").find((d) => d.id === deliverable).head_revision })) }, moving);
  notices.plain = post("head-plain", "All five personas ran overnight\n\nThree finished the checkout and two stopped at the address form.");
  notices.solo = post("head-solo", "All five personas ran again");
  notices.past = post("head-past", "The first run was called off\n\nNothing was charged.");
  cmd(hub, "notice.dismiss", { notice: notices.past });
  const ask = (title, from) => madeId(cmd(hub, "ask.raise", { title, context: "Two of the five stopped at the address form.", parts: [{ id: "a", kind: "choice", question: "Run them again?", recommended: "y", options: [{ id: "y", label: "Run again", consequence: "Tonight." }, { id: "n", label: "Leave it", consequence: "Nothing runs." }] }] }, from)) ?? rows(hub, "ask").find((a) => a.title === title).id;
  asks.name = ask(`${TITLE}?`, thread);
  asks.arabic = ask("Run the Arabic storefront again?", arabic);
  if (shots) mkdirSync(shots, { recursive: true });
});
after(async () => {
  await app?.close();
  stop.abort();
});

async function launch(engine) {
  if (engine === "webkit") return createRequire(join(resolve(process.env.PLAYWRIGHT_DIR), "package.json"))("playwright").webkit.launch();
  const { chromeExecutable } = await import("./playwright-launch.mjs");
  const { chromium } = await import("playwright-core");
  return chromium.launch({ args: ["--no-sandbox"], executablePath: chromeExecutable() });
}

/** What the page answers, or a failure that says what was asked: an evaluate has no timeout of its own. */
function said(page, expr, ms = 30_000) {
  let timer;
  const late = new Promise((_, no) => (timer = setTimeout(() => no(new Error(`the page did not answer in ${ms} ms: ${expr.replace(/\s+/g, " ").slice(0, 120)}`)), ms)));
  return Promise.race([page.evaluate(expr), late]).finally(() => clearTimeout(timer));
}
const laid = (page) => said(page, `document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => r(true), 80)))))`);
const until = (page, expr, ms = 20_000) => page.waitForFunction(expr, null, { timeout: ms, polling: 100 });
const still = (page) => said(page, `Promise.race([Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))), new Promise((r) => setTimeout(r, 1500))]).then(() => true)`).then(() => laid(page));
const go = (page, screen, of = project) => said(page, `(__pill.go(${J({ project: of, screen: { kind: "needs", ...screen } })}), true)`);

/** The app from the start, in this mode: nothing kept from the last. */
async function fresh(page, mode) {
  await page.goto("about:blank");
  await page.goto(`http://127.0.0.1:${app.port}/?mode=${mode}`);
  await until(page, `typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp === true`, 40_000);
}
async function openHead(page, screen, file, of) {
  await go(page, screen, of);
  const id = screen.notice ?? screen.ask;
  await until(page, `!!document.querySelector(${J(screen.notice ? `.main.akv[data-notice="${id}"] .akv-m .ask-from-l` : ".main.akv:not([data-notice]) .akv-m .ask-from-l")})`);
  if (file) {
    await until(page, `[...document.querySelectorAll('.main.akv .dlv-bar .dlv-rev')].some((e) => e.getClientRects().length)`);
    await until(page, `!document.querySelector('.akp-wait')`, 5000).catch(() => {});
  }
  await still(page);
}
/** A plain notice's sheet, opened as its member opens it: pressed in the Inbox's list. */
async function openSheet(page, id) {
  await go(page, {});
  await until(page, `!!document.querySelector(':is(.main.akn,.main.mbi) li, .main.mbi #mbi-tab-notices')`);
  await said(page, `(document.querySelector('.main.mbi #mbi-tab-notices')?.click(), true)`);
  const face = `document.querySelector(${J(`:is(.main.akn,.main.mbi) li[data-notice-id="${id}"] > :is(.ar,.mbi-face,.akno-face)`)})`;
  await until(page, `!!${face}`);
  await said(page, `(${face}.click(), true)`);
  await until(page, `!!document.querySelector('.u-sheet.mbi-sheet .u-sheet-f > .u-btn')`);
  await still(page);
}
/** One that is past, opened from Inbox History. */
async function openPast(page, id) {
  await go(page, { history: true });
  const row = `document.querySelector(${J(`.ih-row[data-kind="notice"][data-entry*="${id}"]`)})`;
  await until(page, `!!${row}`);
  await said(page, `(${row}.click(), true)`);
  await until(page, `!!document.querySelector('.u-sheet.mbi-sheet .mbi-chip')`);
  await still(page);
}
async function closeSheet(page) {
  await page.keyboard.press("Escape");
  await until(page, `!document.querySelector('.u-sheet.mbi-sheet')`).catch(() => said(page, `(document.querySelector('.u-sheet.mbi-sheet .u-sheet-x')?.click(), true)`));
  await until(page, `!document.querySelector('.u-sheet.mbi-sheet')`);
}

const root = (page, { dir = "ltr", scale = 1 } = {}) =>
  said(
    page,
    `(() => { const h = document.documentElement; h.dir = ${J(dir)}; h.toggleAttribute('data-u-sized', ${scale !== 1}); for (const k of ['--u-scale', '--u-read-scale']) ${scale !== 1} ? h.style.setProperty(k, ${J(String(scale))}) : h.style.removeProperty(k); return true; })()`,
  ).then(() => laid(page));

for (const engine of ["chrome", "webkit"]) {
  const off = skip || (engine === "webkit" && !process.env.PLAYWRIGHT_DIR && "PLAYWRIGHT_DIR is not set: WebKit is not measured");
  for (const view of VIEWS)
    test(`${engine}, ${view.name}: a notice's head keeps its edges, its names and its revision, and its sheet a finger's actions`, { skip: off, timeout: 420_000 }, async () => {
      const browser = await launch(engine);
      const bad = [];
      try {
        const ctx = await browser.newContext({ viewport: { width: view.width, height: view.height }, deviceScaleFactor: 2, hasTouch: !!view.finger, isMobile: !!view.finger });
        await ctx.addInitScript("globalThis.__PILL_TEST__ = true;");
        const page = await ctx.newPage();
        const errors = [];
        page.on("pageerror", (e) => errors.push(String(e).slice(0, 300)));
        // One that cannot be opened is said, and the rest are still measured, from the app's start.
        const step = async (what, mode, run) => {
          const from = Date.now();
          try {
            await run();
          } catch (e) {
            bad.push(`${what}: ${String(e?.message ?? e).slice(0, 400)}`);
            if (shots) await page.screenshot({ path: join(shots, `failed-${what.replaceAll(" ", "-")}.png`), timeout: 10_000 }).catch(() => {});
            await fresh(page, mode);
          }
          if (process.env.NOTICE_HEAD_TIMES) console.log(`${what}: ${((Date.now() - from) / 1000).toFixed(1)}s`);
        };
        for (const mode of shots ? ["ink", "paper"] : ["ink"]) {
          const shot = (name, state) => shots && page.screenshot({ path: join(shots, `${engine}-${view.name}-${name}-${state.dir}-${state.scale * 100}-${mode === "ink" ? "dark" : "light"}.png`) });
          await fresh(page, mode);
          for (const [name, screen, want] of [
            ["file", { notice: notices.file }, { rev: "Rev 1" }],
            ["old", { notice: notices.old }, { rev: "Rev 1 of 2" }],
            ["arabic", { notice: notices.arabic }, { rev: "Rev 1", arabic: true }],
            ["many", { notice: notices.many }, { of: northwind, facts: ["3 files", LAST_YEAR], states: NAMED }],
            ["ask", { ask: asks.name }, { states: NAMED }],
            ["ask-arabic", { ask: asks.arabic }, { arabic: true }],
          ].filter(([name]) => (view.only ? view.only.includes(name) : name !== "many" || view.finger)))
            await step(`${engine} ${view.name} ${name} ${mode}`, mode, async () => {
              await root(page);
              await openHead(page, screen, !!(want.rev || want.facts), want.of);
              // The seed is today's: its date is said by hand, as the app would say it next year.
              if (want.facts) await said(page, `(document.querySelector('.main.akv .akv-m .akv-fact time').textContent = ${J(LAST_YEAR)}, true)`);
              for (const state of want.states ?? STATES) {
                await root(page, state);
                const at = `${engine} ${view.name} ${name} ${state.dir} ${state.scale * 100}%`;
                const m = await said(page, HEAD);
                if (m.finger !== !!view.finger) bad.push(`${at}: coarse pointer ${m.finger}`);
                bad.push(...headFaults(at, m, { ...want, state }));
                if (mode === "ink") console.log(`${at}: title ${m.title.l.toFixed(1)} to ${m.title.r.toFixed(1)} in ${m.col.l.toFixed(1)} to ${m.col.r.toFixed(1)}, thread ${m.link && `${m.link.l.toFixed(1)} to ${m.link.r.toFixed(1)}`}, project ${m.project && `${m.project.l.toFixed(1)} to ${m.project.r.toFixed(1)}`}, rev ${m.rev && `${m.rev.h.toFixed(1)}px, words ${(m.rev.words.t - m.rev.t).toFixed(1)} to ${(m.rev.words.b - m.rev.t).toFixed(1)}`}, chips ${J(m.chips.map((c) => [c.words.said, +c.h.toFixed(1), +(c.words.t - c.t).toFixed(1), +(c.words.b - c.t).toFixed(1)]))}`);
                await shot(name, state);
                // The longest a revision says, where the bar offers no menu of them: said by hand, in the same pill.
                if (name === "file") {
                  const long = "Viewing rev 1, latest is 2";
                  const say = (words) => said(page, `([...document.querySelectorAll('.main.akv .dlv-bar .dlv-rev')].find((e) => e.getClientRects().length).firstChild.data = ${J(words)}, true)`).then(() => laid(page));
                  await say(long);
                  bad.push(...headFaults(`${at}, long`, await said(page, HEAD), { ...want, rev: long, state }));
                  await shot("long", state);
                  await say(want.rev);
                }
              }
            });
          await root(page);
          if (view.sheet)
            for (const name of ["plain", "solo", "past"])
              await step(`${engine} ${view.name} sheet ${name} ${mode}`, mode, async () => {
                await (name === "past" ? openPast : openSheet)(page, notices[name]);
                for (const state of STATES) {
                  await root(page, state);
                  const at = `${engine} ${view.name} sheet ${name} ${state.dir} ${state.scale * 100}%`;
                  const m = await said(page, FOOT);
                  if (mode === "ink") console.log(`${at}: ${m.acts.map((a) => `${a.said} ${a.h.toFixed(1)}px box, ${a.face.toFixed(1)}px face, ${a.tall}px pressed`).join("; ")}; ${m.gap.toFixed(1)}px under the line${m.chip ? `; chip ${m.chip.h.toFixed(1)}px, words ${(m.chip.words.t - m.chip.t).toFixed(1)} to ${(m.chip.words.b - m.chip.t).toFixed(1)}` : ""}`);
                  if (m.chip?.clips) bad.push(...stands(`${at}: "${m.chip.words.said}"`, m.chip));
                  if (m.chip && (m.chip.t > m.chip.words.t + 1.5 || m.chip.b < m.chip.words.b - 1.5)) bad.push(`${at}: "${m.chip.words.said}" stands out of its pill`);
                  for (const want of ["Open thread", name === "past" ? "Close" : "Dismiss"]) if (!m.acts.some((a) => a.said === want)) bad.push(`${at}: no ${want}`);
                  for (const a of m.acts) {
                    if (a.h < 43.5 || a.tall < 43 || a.wide < 43) bad.push(`${at}: ${a.said} is ${a.h}px tall, pressed over ${a.tall}x${a.wide}`);
                    if (a.words.t < a.t || a.words.b > a.b) bad.push(`${at}: ${a.said} is cut by its button`);
                  }
                  if (m.solo !== (name === "solo")) bad.push(`${at}: title-only ${m.solo}`);
                  await shot(`sheet-${name}`, state);
                }
                await root(page);
                await closeSheet(page);
              });
        }
        if (errors.length) bad.push(`errors on the page: ${J(errors)}`);
      } finally {
        await browser.close();
      }
      assert.deepEqual(bad, [], bad.join("\n"));
    });
}
