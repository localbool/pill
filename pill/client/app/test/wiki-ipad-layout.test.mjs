// The wiki's layout at an iPad's width (UNIFIED_SPEC 7.9, slice Wiki 4; Spec Wiki S4d before it). With the app's
// sidebar open the Wiki's own pane is under 720px, so the list, tree and all, goes behind a "Docs" icon button: the
// page has the whole pane and scrolls inside it, and the tall tree is in the kit's sheet, scrolling inside that, never
// over or under the page, in Dark and in Light, with a finger; Hive Review sits at the sheet's foot. Whatever is opened
// from the sheet (a page, a sub-wiki, a new page) closes it and shows at the pane's top with the focus on its title. A
// computer keeps the list beside the page; a phone keeps one pane at a time, each scrolling inside itself. Nothing runs
// off the side.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const hubCmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const step = (what) => console.log(`step: ${what}`);
const q = JSON.stringify;

/** The page opened in every view: three folders down, with a body long enough to scroll. */
const OPEN = "marketing/brand/guidelines";
const OPEN_TITLE = "Brand guidelines";
const LONG = Array.from({ length: 24 }, (_, i) => `## Part ${i + 1}\n\nHow the brand is used in part ${i + 1}: the mark, its clear space, the colours beside it and the words around it.`).join("\n\n");

/** Folders nested and open, so the tree is taller than half an iPad's screen. */
const PAGES = [
  ["engineering/architecture", "Engineering architecture"],
  ["engineering/runbooks/deploy", "Deploy runbook"],
  ["engineering/runbooks/rollback", "Rollback runbook"],
  ["marketing/brand/tokens", "Brand tokens"],
  ["marketing/brand/voice", "Brand voice"],
  ["marketing/launch-plan", "Launch plan"],
  ["playbooks/release", "Release"],
  ["playbooks/onboarding", "Onboarding"],
  ["design/system/colours", "Colours"],
  ["design/system/type", "Type"],
  ["design/reviews", "Design reviews"],
  ["support/escalations", "Escalations"],
];

function seed(hub, project) {
  for (const [slug, title] of PAGES) {
    const w = hubCmd(hub, "wiki.write", { project, slug, title, summary: `${title}, for the test`, body: `# ${title}\n\nWhat ${title.toLowerCase()} covers.`, expected_version: 0, change_summary: "New page" });
    assert.equal(w.ok, true, q(w));
  }
  const w = hubCmd(hub, "wiki.write", { project, slug: OPEN, title: OPEN_TITLE, summary: "How the brand is used, everywhere it shows", body: LONG, expected_version: 0, change_summary: "New page" });
  assert.equal(w.ok, true, q(w));
}

/** The open page's title: the page's heading on a computer and an iPad, the bar's name on a phone; both `#wk-dt`. */
const TITLE = `document.getElementById('wk-dt')`;

/** The wiki opened at the nested page, in a mode, the page's title in place (and, where the list is beside it, its rows). */
async function openPage(app, project, mode, rows = []) {
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${q(mode)}`, 30_000);
  await app.run(`__pill.go({ project: ${q(project)}, screen: { kind: "wiki", slug: ${q(OPEN)} } })`);
  await app.until(`${TITLE}?.textContent === ${q(OPEN_TITLE)} && ${ROWS(rows)}`, 20_000);
  await settle(app);
}

/** Every one of these rows drawn in the list (the page's own, or the "Docs" sheet's). */
const ROWS = (titles) => `${q(titles)}.every(t => [...document.querySelectorAll('.wk .wk-nav .wk-rn')].some(e => e.textContent === t))`;
/** Two frames: the layout settled after the last row was drawn, and anything scrolled into view. */
// Settled: every finite animation done (a sheet rises from 0.985 of its size in 160ms, and a box measured on its first
// frame is that much short), then two frames.
const settle = (app) =>
  app.run(
    `Promise.all(document.getAnimations().filter((a) => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))).then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))`,
  );
/** Where a part sits against what the page's pane shows: `seen` when its top and its bottom are both in view. */
const SEEN = (sel) => `(() => {
  const a = document.querySelector('.wk .wk-pane'), t = document.querySelector(${q(sel)});
  if (!a || !t) return null;
  const box = a.getBoundingClientRect(), b = t.getBoundingClientRect();
  const top = box.top + a.clientTop, bottom = top + a.clientHeight;
  return { top: Math.round(b.top), bottom: Math.round(b.bottom), view: [Math.round(top), Math.round(bottom)], scrolled: Math.round(a.scrollTop), seen: b.top >= top - 1 && b.bottom <= bottom + 1 };
})()`;
/** The "Docs" sheet, its list and what scrolls it: measured once it is open. */
const SHEET = `(() => {
  const s = document.querySelector('.u-sheet.wk-pagesheet'), nav = s?.querySelector('.wk-insheet .wk-nav');
  if (!s || !nav) return null;
  let scroller = null;
  for (let e = nav; e && e !== s.parentElement; e = e.parentElement) { const o = getComputedStyle(e).overflowY; if ((o === 'auto' || o === 'scroll') && e.scrollHeight > e.clientHeight) { scroller = e; break; } }
  const b = s.getBoundingClientRect();
  const rows = [...nav.querySelectorAll('.wk-row, .wk-shl, .wk-nn, .wk-nc')].filter(e => e.getBoundingClientRect().height > 0);
  return {
    top: b.top, bottom: b.bottom, left: b.left, right: b.right,
    rows: rows.length,
    shortest: Math.min(...rows.map(e => e.getBoundingClientRect().height)),
    scrolls: !!scroller, scrollerIn: !!scroller && s.contains(scroller),
    wide: nav.scrollWidth - nav.clientWidth,
    foot: s.querySelector('.wk-foot .wk-hive')?.textContent.trim() ?? null,
    focus: document.activeElement === s.querySelector('.wk-search input'),
  };
})()`;
/** How far the page and every box around it have been scrolled: none, where each pane scrolls on its own. */
const MOVED = `(() => { let n = 0; for (let e = document.querySelector('.wk .wk-pane'); e; e = e.parentElement) n += e.scrollTop; return n + scrollY; })()`;

/** Every box that matters, measured with the column scrolled to its top. */
const MEASURE = `(() => {
  const r = (e) => { const b = e.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, width: b.width, height: b.height }; };
  const wk = document.querySelector('.main.wk'), app = wk.querySelector('.wk-app'), nav = wk.querySelector('.wk-nav'), pane = wk.querySelector('.wk-pane');
  if (app) app.scrollTop = 0;
  const title = pane?.querySelector('.wk-doc #wk-dt');
  const rows = nav ? [...nav.querySelectorAll('.wk-row, .wk-fh, button, a, input, .wk-arch')].filter(e => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; }) : [];
  const low = rows.reduce((m, e) => { const b = e.getBoundingClientRect(); return !m || b.bottom > m.bottom ? { bottom: b.bottom, what: e.className || e.tagName, text: e.textContent.trim().slice(0, 40) } : m; }, null);
  const cs = (e) => e ? getComputedStyle(e) : null;
  return {
    phone: wk.classList.contains('wk-ph'),
    wk: r(wk),
    app: app && { ...r(app), scrollHeight: app.scrollHeight, clientHeight: app.clientHeight, overflowY: cs(app).overflowY },
    nav: nav && { ...r(nav), scrollHeight: nav.scrollHeight, clientHeight: nav.clientHeight, overflowY: cs(nav).overflowY, minHeight: cs(nav).minHeight },
    pane: pane && { ...r(pane), scrollHeight: pane.scrollHeight, clientHeight: pane.clientHeight, overflowY: cs(pane).overflowY, minHeight: cs(pane).minHeight },
    title: title && r(title),
    rows: rows.length,
    low,
    sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    // A wiki scroller turns overflow-x to auto, so a part too wide scrolls inside it and never reaches the page.
    wide: Object.fromEntries([['app', app], ['nav', nav], ['pane', pane]].filter(([, e]) => e).map(([k, e]) => [k, e.scrollWidth - e.clientWidth])),
  };
})()`;

/** Nothing wider than the column, the topics or the page: each holds what is in it side to side. */
function assertNarrow(m) {
  for (const [k, over] of Object.entries(m.wide)) assert.ok(over <= 1, `nothing wider than the ${k}: ${over}px`);
  assert.ok("app" in m.wide && ("nav" in m.wide || "pane" in m.wide), `measured: ${q(m.wide)}`);
}

/** Every top-level sub-wiki, each a section of the list that starts closed off the way to what is on show. */
const SECTIONS = ["engineering", "marketing", "playbooks", "design", "support"];
/** A closed section's chevron in the list on show (the page's, or the Docs sheet's), by its path; null when open. */
const CLOSED_CHEV = (path) => `(document.querySelector('.u-sheet.wk-pagesheet .wk-insheet .wk-nav') ?? document.querySelector('.main.wk .wk-nav'))?.querySelector('.wk-sec:has(> .wk-shr > .wk-sh a.wk-shl[href$=${q(encodeURIComponent(path + "/"))}]) > .wk-shr > button.wk-nc[aria-expanded=false]')`;
/**
 * Opens each closed section named, by its own chevron, one press at a time as a member does: in place, never closing
 * the sheet. Says how many it opened.
 */
async function openSections(app, paths) {
  let n = 0;
  for (const p of paths) {
    if (!(await app.run(`(() => { const b = ${CLOSED_CHEV(p)}; b?.click(); return !!b; })()`))) continue;
    n++;
    await app.until(`!${CLOSED_CHEV(p)}`);
  }
  return n;
}

/** Opens "Docs", opens the sections named in it (the sheet stays open), and waits for its sheet to hold those rows. */
async function openPages(app, rows, sections = []) {
  await app.run(`document.querySelector('.wk .wk-bar .wk-pages').click()`);
  await app.until(`!!document.querySelector('.u-sheet.wk-pagesheet .wk-insheet .wk-nav')`, 10_000);
  if (sections.length) {
    await openSections(app, sections);
    assert.equal(await app.run(`!!document.querySelector('.u-sheet.wk-pagesheet')`), true, "a section opened in place leaves the sheet open");
  }
  await app.until(`!!document.querySelector('.u-sheet.wk-pagesheet .wk-insheet .wk-nav') && ${ROWS(rows)}`, 10_000);
  await settle(app);
}

for (const mode of ["ink", "paper"]) {
  test(`the wiki at an iPad's 834x1194 with a finger, in ${mode}: the list behind Docs, the page alone in its pane, the tall tree in a sheet`, async (t) => {
    const app = await openApp({ width: 834, height: 1194, signal: t.signal });
    try {
      await app.send("Emulation.setDeviceMetricsOverride", { width: 834, height: 1194, deviceScaleFactor: 2, mobile: false });
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      const project = app.world.projects[0];
      seed(app.hub, project);
      await openPage(app, project, mode);
      assert.equal(await app.run(`matchMedia('(any-hover: none)').matches`), true, "a finger, not a mouse");

      step(`834 ${mode}: the narrow wiki beside the sidebar: the list behind Docs, the page has the pane`);
      const m = await app.run(MEASURE);
      console.log(`834 ${mode}: ${q({ wk: Math.round(m.wk.width), pane: m.pane && [Math.round(m.pane.top), m.pane.scrollHeight, m.pane.clientHeight], title: m.title && Math.round(m.title.top) })}`);
      assert.equal(m.phone, false, "an iPad is no phone");
      assert.ok(m.wk.width < 720 && m.wk.width > 400, `the Wiki's pane is under 720px beside the sidebar: ${m.wk.width}`);
      assert.equal(await app.run(`document.querySelector('.main.wk').classList.contains('wk-narrow')`), true);
      assert.equal(m.nav, null, "no list beside or over the page");
      const pages = await app.run(`(() => { const b = document.querySelector('.wk .wk-bar .wk-pages'); const r = b?.getBoundingClientRect(); return b && { name: b.getAttribute('aria-label'), popup: b.getAttribute('aria-haspopup'), h: r.height, w: r.width }; })()`);
      assert.deepEqual([pages?.name, pages?.popup], ["Docs", "dialog"], q(pages));
      assert.ok(pages.h >= 44 && pages.w >= 44, `Docs is a finger's size: ${q(pages)}`);
      assert.equal(await app.run(`document.querySelectorAll('.main.wk .wk-hive').length`), 0, "Hive Review goes with the list");

      step(`834 ${mode}: the page opened at its top, scrolling inside its own pane; nothing runs off the side`);
      const opened = await app.run(SEEN(".wk .wk-doc #wk-dt"));
      assert.ok(opened?.seen && opened.scrolled === 0, `the page's title in view at the pane's top: ${q(opened)}`);
      assert.equal(m.pane.overflowY, "auto", "the page scrolls on its own");
      assert.ok(m.pane.scrollHeight > m.pane.clientHeight, `a long page scrolls inside its pane: ${m.pane.scrollHeight} / ${m.pane.clientHeight}`);
      assert.ok(m.pane.bottom <= m.wk.bottom + 0.5, "the pane held to the screen");
      assert.ok(m.sideways <= 0, `nothing wider than the screen: ${m.sideways}px`);
      assertNarrow(m);

      step(`834 ${mode}: Docs opens the tall tree in the kit's sheet, scrolling inside it, Hive Review at its foot`);
      // Beside the doc only its way (Marketing, Brand) is open; the rest opened by their chevrons, in the sheet.
      await openPages(app, [OPEN_TITLE]);
      assert.equal(await app.run(ROWS(["Engineering architecture"])), false, "a section off the way starts closed");
      assert.equal(await openSections(app, SECTIONS), SECTIONS.length - 1, "every section but Marketing opened in the sheet");
      await app.until(ROWS(["Engineering architecture", OPEN_TITLE, "Escalations"]), 10_000);
      assert.equal(await app.run(`!!document.querySelector('.u-sheet.wk-pagesheet')`), true, "the sheet stays open");
      await settle(app);
      const sh = await app.run(SHEET);
      console.log(`834 ${mode} sheet: ${q(sh)}`);
      assert.ok(sh, "the sheet is open");
      assert.ok(sh.rows >= 12, `a tall tree: ${sh.rows} rows`);
      assert.ok(sh.shortest >= 44, `every row and control a finger's height: ${sh.shortest}`);
      assert.ok(sh.top >= -0.5 && sh.bottom <= 1194 + 0.5, `the sheet on the screen: ${q(sh)}`);
      assert.ok(sh.scrolls && sh.scrollerIn, `the tree scrolls inside the sheet, not the page: ${q(sh)}`);
      assert.ok(sh.wide <= 1, `nothing wider than the sheet: ${sh.wide}px`);
      assert.equal(sh.foot, "Hive Review");
      assert.equal(sh.focus, true, "the focus starts in the search");
      assert.equal(await app.run(MOVED), 0, "nothing behind the sheet scrolled");

      step(`834 ${mode}: a row picked in the sheet closes it and opens its page at the pane's top, the focus on its title`);
      await app.run(`[...document.querySelectorAll('.u-sheet.wk-pagesheet .wk-row')].find(e => e.querySelector('.wk-rn')?.textContent === 'Escalations').click()`);
      await app.until(`!document.querySelector('.u-sheet.wk-pagesheet') && ${TITLE}?.textContent === 'Escalations'`, 10_000);
      await app.until(`document.activeElement === ${TITLE}`);
      const picked = await app.run(SEEN(".wk .wk-doc #wk-dt"));
      assert.ok(picked?.seen && picked.scrolled === 0, `the picked page at the pane's top: ${q(picked)}`);
    } finally {
      await app.close();
    }
  });
}

test("the wiki on a computer at 1440x900: the list beside the page", async (t) => {
  const app = await openApp({ hover: true, signal: t.signal });
  try {
    const project = app.world.projects[0];
    seed(app.hub, project);
    // On the way to the page, Marketing and its Brand are open; a section off the way (Engineering) is not.
    await openPage(app, project, "ink", [OPEN_TITLE]);
    assert.equal(await app.run(ROWS(["Engineering architecture", "Escalations"])), false, "a section off the way starts closed");
    assert.equal(await openSections(app, SECTIONS), 4, "every section but Marketing opened by its chevron");
    await app.until(ROWS(["Engineering architecture", OPEN_TITLE, "Escalations"]));
    // A nested sub-wiki off the way (Engineering's Runbooks) stays closed in an opened section.
    assert.equal(await app.run(ROWS(["Rollback runbook"])), false, "a nested sub-wiki off the way starts closed");
    assert.equal(await app.run(`${TITLE}?.textContent`), OPEN_TITLE, "opened in place");
    await settle(app);
    assert.equal(await app.run(`matchMedia('(any-hover: hover)').matches`), true, "a mouse");
    assert.equal(await app.run(MOVED), 0, "the page opened beside the list: nothing scrolled to it");
    const m = await app.run(MEASURE);
    console.log(`1440: ${q({ wk: Math.round(m.wk.width), nav: [Math.round(m.nav.left), Math.round(m.nav.right)], pane: Math.round(m.pane.left) })}`);
    assert.ok(m.wk.width >= 720, `wide: ${m.wk.width}`);
    assert.equal(await app.run(`!!document.querySelector('.wk .wk-bar .wk-pages')`), false, "no Docs button");
    assert.ok(m.nav.right <= m.pane.left + 0.5, `side by side: ${m.nav.right} / ${m.pane.left}`);
    assert.ok(Math.abs(m.nav.top - m.pane.top) <= 1, "the list and the page start level");
    assert.equal(m.nav.overflowY, "auto", "the list scrolls on its own");
    assert.equal(m.pane.overflowY, "auto", "the page scrolls on its own");
    assert.ok(m.nav.bottom <= m.wk.bottom + 0.5 && m.pane.bottom <= m.wk.bottom + 0.5, "both held to the screen");
    assert.ok(m.sideways <= 0, `nothing wider than the screen: ${m.sideways}px`);
    assertNarrow(m);
  } finally {
    await app.close();
  }
});

test("the wiki on a phone at 390x844 with a finger: one pane at a time, each scrolling inside itself", async (t) => {
  const app = await openApp({ width: 390, height: 844, signal: t.signal });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const project = app.world.projects[0];
    seed(app.hub, project);
    await app.until(`typeof __pill !== 'undefined'`, 30_000);
    assert.equal(await app.run(`matchMedia('(any-hover: none)').matches`), true, "a finger, not a mouse");

    step("390: the list alone, scrolling inside itself");
    await app.run(`__pill.go({ project: ${q(project)}, screen: { kind: "wiki" } })`);
    // On a phone a nested sub-wiki is a row of its own (Runbooks, Brand). Every section starts closed on the root
    // list; each one's chevron opens it in place, the list still on show.
    await app.until(`!!document.querySelector('.wk.wk-ph .wk-nav') && !document.querySelector('.wk .wk-pane') && document.querySelectorAll('.wk .wk-nav .wk-sec').length === ${SECTIONS.length}`, 20_000);
    assert.equal(await app.run(ROWS(["Engineering architecture"])), false, "sections start closed");
    assert.equal(await openSections(app, SECTIONS), SECTIONS.length);
    await app.until(`!!document.querySelector('.wk.wk-ph .wk-nav') && !document.querySelector('.wk .wk-pane') && ${ROWS(["Engineering architecture", "Runbooks", "Brand", "Escalations"])}`, 20_000);
    await settle(app);
    let m = await app.run(MEASURE);
    console.log(`390 list: ${q({ app: [Math.round(m.app.top), Math.round(m.app.bottom)], nav: [Math.round(m.nav.bottom), m.nav.scrollHeight, m.nav.clientHeight] })}`);
    assert.equal(m.phone, true);
    assert.equal(m.app.overflowY, "hidden", "the column itself does not scroll on a phone");
    assert.equal(m.nav.overflowY, "auto");
    assert.equal(m.nav.minHeight, "0px");
    assert.ok(m.nav.bottom <= m.app.bottom + 0.5, `the list held to the screen: ${m.nav.bottom} / ${m.app.bottom}`);
    assert.ok(m.nav.scrollHeight > m.nav.clientHeight, `the tree scrolls inside the list: ${m.nav.scrollHeight} / ${m.nav.clientHeight}`);
    assert.ok((await app.run(`(() => { const n = document.querySelector('.wk .wk-nav'); n.scrollTop = 120; return n.scrollTop; })()`)) > 0, "and scrolls when asked");
    assert.ok(m.sideways <= 0, `nothing wider than the phone: ${m.sideways}px`);
    assertNarrow(m);

    step("390: the page alone, scrolling inside itself");
    await app.run(`__pill.go({ project: ${q(project)}, screen: { kind: "wiki", slug: ${q(OPEN)} } })`);
    await app.until(`${TITLE}?.textContent === ${q(OPEN_TITLE)} && !document.querySelector('.wk .wk-nav')`, 20_000);
    await settle(app);
    assert.equal(await app.run(MOVED), 0, "the page alone, at its top: nothing scrolled to it");
    m = await app.run(MEASURE);
    console.log(`390 page: ${q({ app: [Math.round(m.app.top), Math.round(m.app.bottom)], pane: [Math.round(m.pane.bottom), m.pane.scrollHeight, m.pane.clientHeight] })}`);
    assert.equal(m.pane.overflowY, "auto");
    assert.equal(m.pane.minHeight, "0px");
    assert.ok(m.pane.bottom <= m.app.bottom + 0.5, `the page held to the screen: ${m.pane.bottom} / ${m.app.bottom}`);
    assert.ok(m.pane.scrollHeight > m.pane.clientHeight, `the page scrolls inside itself: ${m.pane.scrollHeight} / ${m.pane.clientHeight}`);
    assert.ok((await app.run(`(() => { const p = document.querySelector('.wk .wk-pane'); p.scrollTop = 200; return p.scrollTop; })()`)) > 0, "and scrolls when asked");
    assert.ok(m.sideways <= 0, `nothing wider than the phone: ${m.sideways}px`);
    assertNarrow(m);
  } finally {
    await app.close();
  }
});

test("the wiki at an iPad's 834x1194 with a finger: whatever is opened from Docs shows at the pane's top with the focus on its name", async (t) => {
  const app = await openApp({ width: 834, height: 1194, signal: t.signal });
  let project;
  /** Opened by its address, as a link from elsewhere or a reload does. */
  const load = (path) => app.run(`location.hash = '#/p/' + encodeURIComponent(${q(project)}) + '/wiki' + ${q(path)}; location.reload(); true`);
  /** Asserts a part is at the top of the page's pane, in view, the pane not scrolled. */
  const atTop = async (sel, what) => {
    await settle(app);
    const at = await app.run(SEEN(sel));
    console.log(`834 ${what}: ${q(at)}`);
    assert.ok(at?.seen, `${what}: in view: ${q(at)}`);
    assert.equal(at.scrolled, 0, `${what}: the pane at its top: ${q(at)}`);
  };
  const ALL = ["Engineering architecture", "Escalations"];
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: 834, height: 1194, deviceScaleFactor: 2, mobile: false });
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    project = app.world.projects[0];
    seed(app.hub, project);

    step("834: the wiki opened at its top: the first page in the pane at its top, the list behind Docs");
    await load("");
    await app.until(`typeof __pill !== 'undefined' && ${TITLE}?.textContent === 'Rules' && !!document.querySelector('.wk .wk-bar .wk-pages')`, 30_000);
    assert.equal(await app.run(`matchMedia('(any-hover: none)').matches`), true, "a finger, not a mouse");
    await atTop(".wk .wk-doc #wk-dt", "the wiki's top");

    step("834: a low row picked in Docs, its page at the pane's top");
    await app.run(`(() => { const p = document.querySelector('.wk .wk-pane'); p.scrollTop = p.scrollHeight; return true; })()`);
    // Beside Rules every section starts closed; opened in the sheet by its chevron, and closed and opened again, the
    // sheet stays open.
    await openPages(app, ["Rules"]);
    assert.equal(await app.run(ROWS(["Engineering architecture"])), false, "sections start closed beside Rules");
    assert.equal(await openSections(app, ["support"]), 1);
    await app.until(ROWS(["Escalations"]));
    await app.run(`document.querySelector('.u-sheet.wk-pagesheet .wk-sec[data-open] > .wk-shr > .wk-nc').click()`);
    await app.until(`!${ROWS(["Escalations"])}`);
    assert.equal(await app.run(`!!document.querySelector('.u-sheet.wk-pagesheet')`), true, "closed in place, the sheet left open");
    assert.equal(await openSections(app, ["engineering", "support"]), 2);
    await app.until(ROWS(ALL));
    assert.equal(await app.run(`!!document.querySelector('.u-sheet.wk-pagesheet')`), true, "the sheet stays open");
    await settle(app);
    await app.run(`[...document.querySelectorAll('.u-sheet.wk-pagesheet .wk-row')].find(e => e.querySelector('.wk-rn')?.textContent === 'Escalations').click()`);
    await app.until(`!document.querySelector('.u-sheet.wk-pagesheet') && ${TITLE}?.textContent === 'Escalations'`, 10_000);
    await app.until(`document.activeElement === ${TITLE}`);
    await atTop(".wk .wk-doc #wk-dt", "a row picked");

    step("834: New doc in Docs, the editor at the pane's top");
    await openPages(app, ALL);
    await app.run(`document.querySelector('.u-sheet.wk-pagesheet .wk-new').click()`);
    await app.until(`!document.querySelector('.u-sheet.wk-pagesheet') && !!document.querySelector('.wk .wk-pane .wk-edt')`, 10_000);
    await atTop(".wk .wk-pane .wk-edt", "New doc");
    await app.run(`[...document.querySelectorAll('.wk .wk-pane button')].find(b => b.textContent.trim() === 'Cancel').click()`);
    await app.until(`!document.querySelector('.wk .wk-pane .wk-edt')`, 10_000);

    step("834: a sub-wiki's heading in Docs, its screen at the pane's top with the focus on its name");
    await openPages(app, ALL);
    await app.run(`[...document.querySelectorAll('.u-sheet.wk-pagesheet a.wk-shl')].find(a => a.getAttribute('href').endsWith(${q(encodeURIComponent("support/"))})).click()`);
    await app.until(`!document.querySelector('.u-sheet.wk-pagesheet') && document.querySelector('.wk #wk-ovt')?.textContent === 'Support'`, 10_000);
    await app.until(`document.activeElement?.id === 'wk-ovt'`);
    await atTop(".wk #wk-ovt", "a sub-wiki opened");

    step("834: a page opened by its address, at the pane's top once the wiki is drawn");
    await load(`/${encodeURIComponent(OPEN)}`);
    await app.until(`typeof __pill !== 'undefined' && ${TITLE}?.textContent === ${q(OPEN_TITLE)}`, 30_000);
    await atTop(".wk .wk-doc #wk-dt", "a page by its address");

    step("834: its row in Docs marked as on show; picked again, the page back at its top");
    await app.run(`(() => { const p = document.querySelector('.wk .wk-pane'); p.scrollTop = 400; return true; })()`);
    await openPages(app, [OPEN_TITLE]);
    assert.equal(await app.run(`document.querySelector('.u-sheet.wk-pagesheet .wk-row[aria-current=page] .wk-rn')?.textContent`), OPEN_TITLE);
    await app.run(`document.querySelector('.u-sheet.wk-pagesheet .wk-row[aria-current=page]').click()`);
    await app.until(`!document.querySelector('.u-sheet.wk-pagesheet')`, 10_000);
    assert.equal(await app.run(`${TITLE}.textContent`), OPEN_TITLE);
    await app.until(`document.activeElement === ${TITLE}`);
  } finally {
    await app.close();
  }
});
