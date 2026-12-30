// What sidebar-text-scale.test.mjs and sidebar-text-scale-shots.mjs share: a project whose sidebar holds a row of every
// kind, the frames it is drawn in, the member's text size as the member sets it, and the probe that measures the rows.
//
// The probe reads the page as the eye does: the middle of a row's first line of words (the text's own box, from a
// Range, so a clamp, a wrap or a padded box cannot move it) against the middle of each thing on that line; and a
// letter's own box against its tile's.

import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { cmd, rows } from "./ask-options-probes.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const VIEWS = [
  { view: "desktop", width: 1440, height: 900 },
  { view: "ipad-landscape", width: 1376, height: 1032, finger: true },
  { view: "ipad-portrait", width: 834, height: 1194, finger: true },
  { view: "phone", width: 390, height: 844, finger: true, phone: true },
];

/**
 * The sizes measured, percent. 85, 100 and 125 are picked on Settings > Appearance > Text size itself (its smallest, its
 * default and its largest). 150 is more than it offers today (`TEXT_STEPS`, src/appearance/device.ts), so it is put on
 * the root as the setting puts its own (`--u-scale`, src/appearance/apply.ts): the same tokens, a step further.
 */
export const SIZES = [85, 100, 125, 150];
const OFFERED = 125;

/** The hub must offer Appearance: for `openApp`, before it is called. */
export const offerAppearance = () => {
  process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "appearance_customization", ...JSON.parse(process.env.PILL_DEMO_HUB_ENV || "{}") });
};

const LONG = "Keep the reading column steady when the side panel opens beside a long discussion";
const T = {
  pinned: "Release checklist",
  long: LONG,
  short: "Voice notes",
  typed: "Search ranking notes",
  snoozed: "Compare the two onboarding drafts with the support team's notes",
  settled: "Old icon set",
  running: "Measure first paint on a cold start across slow networks",
};

/** A project with a row of every kind; `stop` ends the turn that keeps one running. */
export async function seed(app) {
  const make = (name, args, thread) => {
    const r = cmd(app.hub, name, args, thread);
    if (r?.ok === false) throw new Error(`${name}: ${J(r).slice(0, 300)}`);
    return r?.result?.output?.row?.id ?? r?.output?.row?.id ?? r?.result?.row?.id ?? r?.row?.id ?? null;
  };
  const project = make("project.create", { name: "Meridian" });
  for (const name of ["Wayfinder", "Quarry"]) make("project.create", { name });
  const place = rows(app.hub, "place").find((p) => p.name === "This Mac")?.id;
  const ids = {};
  const talk = (key, text) => {
    ids[key] = make("thread.create", { project, title: T[key], harness: "claude-code", ...(place ? { place } : {}) });
    make("thread.send", { thread: ids[key], text });
  };
  for (const key of ["settled", "snoozed", "typed", "short", "long", "pinned"]) talk(key, "Look into it.");
  for (const end = Date.now() + 120_000; ; await sleep(500)) {
    const now = rows(app.hub, "thread").filter((t) => Object.values(ids).includes(t.id));
    if (now.every((t) => !t.turn && t.last_turn && !["running", "queued"].includes(t.state))) break;
    if (Date.now() > end) throw new Error(`the seeded turns never ended: ${J(now.map((t) => [t.title, t.state]))}`);
  }
  make("thread.pin", { thread: ids.pinned, on: true });
  make("thread.archive", { thread: ids.settled });
  make("thread.snooze", { thread: ids.snoozed, until: Date.now() + 7 * 86_400_000 });
  for (const title of ["Attachments open where they were dropped, on every screen", "Faster first load"]) make("outcome.create", { project, title });
  make("outcome.park", { outcome: make("outcome.create", { project, title: "Offline reading" }), wake: Date.now() + 7 * 86_400_000 });
  // One to answer: the Inbox's count, in its pill.
  make("ask.raise", { thread: ids.short, title: "Which wait?", context: "Two ways to wait.", parts: [{ kind: "choice", question: "Which one?", options: [{ id: "a", label: "The first", consequence: "Longer." }, { id: "b", label: "The second", consequence: "Shorter." }] }] }, ids.short);
  talk("running", "show me a long stream 900");
  return { project, ids, stop: () => cmd(app.hub, "thread.interrupt", { thread: ids.running }) };
}

/** Playwright's WebKit (Safari's engine) from `PLAYWRIGHT_DIR`, or null where there is none. */
export const webkit = () => (process.env.PLAYWRIGHT_DIR ? createRequire(join(resolve(process.env.PLAYWRIGHT_DIR), "package.json"))("playwright").webkit : null);

const COL = ".app.r27 > .col";
/** The count on Home's In-app card, of the assistant's messages not read yet. */
const CARD_COUNT = ".ia-card > .np";
/** One of each thing that stands on a row's first line: the seed puts every one of them in the sidebar. */
const KINDS = [".nvi", ".np", ".run.mv", ".dft", ".tr-at", ".wk", ".ogh", ".og-tag", ".ndx"];
/** A phone's project list has no Inbox row, so no count to answer: its dock has them. */
export const kindsOf = (v) => (v.phone ? KINDS.filter((k) => k !== ".np") : KINDS);

/** The project's sidebar in `v`, every fold open, on a page of its own in `browser`. */
export async function open(browser, port, s, v, { theme = "dark", rtl = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, deviceScaleFactor: 2, hasTouch: !!v.finger, isMobile: !!v.finger, reducedMotion: "reduce" });
  await ctx.addInitScript(`globalThis.__PILL_TEST__ = true; try { localStorage.setItem('pill.theme', ${J(theme)}); localStorage.setItem('pill:draft:new:${s.project}', 'Draft the changelog'); localStorage.setItem('pill:draft:${s.ids.typed}', 'and one more'); } catch {}`);
  const page = await ctx.newPage();
  const until = (e, ms = 30_000) => page.waitForFunction(e, null, { timeout: ms, polling: 100 });
  await page.goto(`http://127.0.0.1:${port}/`);
  await until("typeof __pill !== 'undefined' && __pill.whole !== false && __pill.the().status.caughtUp && typeof __pillAppearance !== 'undefined' && __pillAppearance.offered() === true");
  // When each last took a turn, as the page is told it: every seeded one just did, and says so in no figure.
  await page.evaluate(`(() => {
    const p = __pill.the(), row = p.row.bind(p), watch = p.watchRow.bind(p), at = Date.now() - 65 * 60000;
    const told = (k, r) => (r && k === 'thread' && r.last_turn ? { ...r, last_turn: { ...r.last_turn, at } } : r);
    p.row = (k, id) => told(k, row(k, id));
    p.watchRow = (k, id, fn) => watch(k, id, (r, ...rest) => fn(told(k, r), ...rest));
  })()`);
  const app = { page, v, until, close: () => ctx.close(), coarse: await page.evaluate("matchMedia('(pointer: coarse)').matches") };
  // A new discussion's draft has a row only while no composer for one is on screen: a wide window's project page has one
  // at its foot, so a settled discussion is opened beside the list there; a phone's list is a screen of its own.
  const screen = v.phone ? { kind: "none" } : { kind: "thread", id: s.ids.settled };
  app.list = async () => {
    await page.evaluate(`(__pill.go({ project: ${J(s.project)}, screen: ${J(screen)} }), document.documentElement.dir = ${J(rtl ? "rtl" : "ltr")}, true)`);
    await until(`!!document.querySelector('${COL} li.trw')`);
    const lacks = `(() => {
      const c = document.querySelector('${COL}');
      for (const b of c.querySelectorAll('.tfl > .cl > .fh[aria-expanded=false]')) b.click();
      return ${J(kindsOf(v))}.filter((k) => !c.querySelector(k));
    })()`;
    await until(`${lacks}.length === 0`, 20_000).catch(async () => {
      throw new Error(`the sidebar never held ${J(await page.evaluate(lacks))}: ${await page.evaluate(`document.querySelector('${COL}').innerText`)}`);
    });
    if (!v.finger) await page.mouse.move(rtl ? 200 : v.width - 200, 60);
    await page.evaluate(`(document.activeElement?.blur?.(), document.querySelector('${COL}').scrollTop = 0, document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))))`);
  };
  // Home's list, its In-app card holding a count: the app's own stand-in conversation, one message not read yet.
  app.home = async () => {
    const feed = { rev: 1, thread: "thr_stand_in", typing: false, in_app_read_at: 1, messages: [{ message_id: "m1", side: "in", text: "Moved to Thursday, 15:00.", at: Date.now() - 60_000 }], reactions: {} };
    await page.evaluate(`__pill.inApp.standIn(${J({ feed })}).then(() => (__pill.go({ project: null, screen: { kind: "none" } }), document.documentElement.dir = ${J(rtl ? "rtl" : "ltr")}, true))`);
    await until(`!!document.querySelector('${COL} ${CARD_COUNT}')`);
    await page.evaluate("document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))");
  };
  return app;
}

/** The text size, set as a member sets it: by its own buttons in Settings > Appearance (past its largest, on the root). */
export async function textSize(app, size) {
  const { page, until } = app;
  await page.evaluate("(document.documentElement.style.removeProperty('--u-scale'), location.hash = '#/settings/appearance', true)");
  const step = `document.querySelector('.us-step[aria-labelledby="ap-size-n"]')`;
  await until(`!!${step}`);
  const want = Math.min(size, OFFERED);
  for (let i = 0; i < 12; i++) {
    const now = await page.evaluate(`parseInt(${step}.querySelector('output').textContent, 10)`);
    if (now === want) break;
    await page.evaluate(`(${step}.querySelectorAll('button')[${now < want ? 1 : 0}].click(), true)`);
    await until(`parseInt(${step}.querySelector('output').textContent, 10) !== ${now}`, 5_000);
  }
  if (size > OFFERED) await page.evaluate(`(document.documentElement.style.setProperty('--u-scale', '${size / 100}'), true)`);
  await until(`getComputedStyle(document.documentElement).getPropertyValue('--u-scale').trim() === '${size / 100}'`, 5_000);
  await app.list();
}

const TOOLS = `
  const box = (e) => e.getBoundingClientRect(), r2 = (n) => Math.round(n * 100) / 100;
  // Drawn: a touch screen keeps a row's actions for a screen reader alone, in a 1px box.
  const seen = (e) => !!e && box(e).width > 1 && box(e).height > 1 && getComputedStyle(e).visibility !== 'hidden' && getComputedStyle(e).display !== 'none';
  /** The first line of an element's own words (none said to a screen reader alone): its box, and how many lines. */
  const line1 = (el) => {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.textContent.trim() && !n.parentElement.closest('.sr') ? 1 : 2) }), rects = [];
    for (let n; (n = w.nextNode()); ) { const g = document.createRange(); g.selectNodeContents(n); rects.push(...[...g.getClientRects()].filter((r) => r.width > 0 && r.height > 0)); }
    if (!rects.length) return null;
    const top = Math.min(...rects.map((r) => r.top)), first = rects.filter((r) => r.top < top + 8);
    const b = { top, bottom: Math.max(...first.map((r) => r.bottom)), left: Math.min(...first.map((r) => r.left)), right: Math.max(...first.map((r) => r.right)) };
    return { ...b, mid: (b.top + b.bottom) / 2, lines: Math.round((Math.max(...rects.map((r) => r.bottom)) - b.top) / (b.bottom - b.top)) };
  };
  const mid = (e) => line1(e)?.mid ?? box(e).top + box(e).height / 2;
  const col = document.querySelector('${COL}');
`;

/** What may stand on a row's first line: in its button, and beside it in its `li`. */
const IN_ROW = ":scope > :is(.nvi, .mk, .rc, .np, .dft, .nda, .vw-trail)";
const BESIDE = ":scope > :is(.tr-at, .wk, .og-tag), :scope > .ogh > :is(.og-n, .ic), :scope > :is(.ra, .ndx) > .ib, :scope > .cpr";

/**
 * Every row on screen: `[{ row, kind, lines, h, top, on: [{ what, off, top, h }] }]`, `off` how far a thing's middle is
 * from the first line's (+ is low), `top` from the row's own top.
 */
export const ROWS = `(() => {
  ${TOOLS}
  return [...col.querySelectorAll('li > .row')].filter((row) => seen(row) && seen(row.querySelector(':scope > .one'))).map((row) => {
    const li = row.parentElement, one = line1(row.querySelector(':scope > .one')), t = box(row).top;
    const on = [...row.querySelectorAll(${J(IN_ROW)}), ...li.querySelectorAll(${J(BESIDE)})].filter(seen);
    return {
      row: row.querySelector(':scope > .one').textContent.trim().slice(0, 28),
      kind: li.matches('.trw') ? 'discussion' : li.matches('.ndr') ? 'draft' : li.closest('ol.ord') ? 'outcome' : row.matches('.nvw') ? 'nav' : row.matches('.sb-more') ? 'more' : 'other',
      lines: one.lines, h: r2(box(row).height), top: r2(one.mid - t),
      on: on.map((e) => ({ what: [...e.classList].filter((c) => !['num', 'ic', 's'].includes(c)).slice(0, 2).join('.') || 'ic', off: r2(mid(e) - one.mid), top: r2(box(e).top - t), h: r2(box(e).height) })),
    };
  });
})()`;

/**
 * Every letter in a tile and count in a pill in the sidebar: how far its middle is from its box's, and how far it runs
 * out of it (0: inside). The unread count on the rail's Home is drawn from a copy, whatever the seed's assistant said.
 */
export const TILES = `(() => {
  ${TOOLS}
  const home = document.querySelector('.app.r27 > .rail > .hmi');
  let made = null;
  if (home && !home.querySelector('.rail-n')) { made = document.createElement('b'); made.className = 'rail-n num'; made.textContent = '3'; home.append(made); }
  const out = [...document.querySelectorAll('.app.r27 > :is(.rail, .sft) .pic.ltr, .app.r27 > .rail .rail-n, .app.r27 > .col .np')].filter(seen).map((e) => {
    const b = box(e), l = line1(e);
    return { what: e.matches('.pic') ? (e.closest('.wsb') ? 'member tile' : 'project tile') : e.matches('${CARD_COUNT}') ? 'card count' : e.matches('.np') ? 'count pill' : 'rail count', text: e.textContent.trim().slice(0, 3), w: r2(b.width), h: r2(b.height), off: r2(l.mid - (b.top + b.height / 2)), out: r2(Math.max(0, b.top - l.top, l.bottom - b.bottom, b.left - l.left, l.right - b.right)) };
  });
  made?.remove();
  return out;
})()`;

/** The rows whose actions a pointer's hover shows, and what then stands on the first line. */
export const HOVERS = [
  ["a discussion", `li.trw:not(.tfl *) > .row`, ".ra"],
  ["an outcome", "ol.ord li.og:not(.og-later) > .row", ".cpr"],
  ["a draft", "li.ndr > .row", ".ndx"],
];
/** Hover each row of a kind in turn (`HOVERS`); the same measure as ROWS, of the hovered row alone. */
export async function hovered(app, sel) {
  const out = [];
  const n = await app.page.evaluate(`document.querySelectorAll('${COL} ' + ${J(sel)}).length`);
  for (let i = 0; i < Math.min(n, 4); i++) {
    const row = app.page.locator(`${COL} ${sel}`).nth(i);
    await row.scrollIntoViewIfNeeded();
    const b = await row.boundingBox();
    await app.page.mouse.move(b.x + b.width / 2, b.y + 10);
    await app.page.evaluate("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))");
    const name = await row.evaluate((e) => e.querySelector(":scope > .one").textContent.trim().slice(0, 28));
    out.push(...(await app.page.evaluate(ROWS)).filter((r) => r.row === name));
  }
  await app.page.mouse.move(app.v.width - 200, 60);
  return out;
}
