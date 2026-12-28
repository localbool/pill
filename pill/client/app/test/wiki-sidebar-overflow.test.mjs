// The Wiki's list never scrolls sideways, and every sub-wiki folds from its heading (waves/active #31986). Long doc
// titles (with and without spaces, beside pins and freshness words, five sub-wikis deep) are cut with an ellipsis
// inside the list: the list's computed overflow-x is hidden, it is never wider than itself, the Search field and every
// row keep their rounded ends inside it. Every sub-wiki, a top-level section too, starts closed except on the way to
// what is on show; its chevron opens or closes it in place (on a phone too, and inside the Docs sheet, which stays
// open), and the member's choice is kept across a reload. Hive Review at the Docs sheet's foot never has its focus ring
// cut by the list's clip: none is drawn (no-focus-outline.css), and its offset is inset should one be (#33141 m1). At a computer's 1440x900 with a mouse, an iPad's 1366x1024 and 834x1194
// with a finger, and a phone's 390x844 with a finger, in Ink (dark) and Paper (light).
// WIKI_SHOTS=<folder> also takes a picture of each for the Step 3 visual audit.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const hubCmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const step = (what) => console.log(`step: ${what}`);
const q = JSON.stringify;
const SHOTS = process.env.WIKI_SHOTS ? resolve(process.env.WIKI_SHOTS) : "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const HANDBOOK = "engineering-handbook-and-operating-procedures-for-every-client-surface";
const DEEP_DIR = `${HANDBOOK}/incident-response-and-recovery/drills/quarterly/fire`;
const OPEN = `${DEEP_DIR}/restore-hub-from-backup`;
const OPEN_TITLE = "Restore the hub from last night's offsite backup when the primary volume is corrupted beyond repair";
const UNBROKEN_TITLE = "Supercalifragilisticexpialidocious_RunbookForTheHubNodeAndEveryClientSurfaceBeforeARedpillShips";
const UNBROKEN_DIR = "unbrokensectionnamewithoutanyspacesatallsothatitcannotwrapanywhere";
const PAGES = [
  ["release-readiness-checklist", "Release readiness checklist for the hub, the node and every client surface before a redpill"],
  ["unbroken-top-doc", "TopLevelDocTitleWithoutASingleSpaceSoTheBrowserCannotWrapItAnywhereInTheSidebarListAtAll"],
  [OPEN, OPEN_TITLE],
  [`${DEEP_DIR}/unbroken`, UNBROKEN_TITLE],
  [`${HANDBOOK}/incident-response-and-recovery/postmortems-for-every-sev-one-and-sev-two-incident`, "Postmortems for every sev one and sev two incident we have had since launch"],
  [`${HANDBOOK}/architecture`, "Architecture"],
  [`${UNBROKEN_DIR}/notes`, "Notes"],
  ["support/escalations", "Escalations"],
  ["marketing/brand/voice", "Brand voice"],
];

function seed(hub, project) {
  for (const [slug, title] of PAGES) {
    const w = hubCmd(hub, "wiki.write", { project, slug, title, summary: `${title}, for the test`, body: `# ${title}\n\nWords.`, expected_version: 0, change_summary: "New page" });
    assert.equal(w.ok, true, `${slug}: ${q(w)}`);
  }
  // Freshness words and pins at the rows' ends, beside the long titles.
  assert.equal(hubCmd(hub, "wiki.flag_stale", { project, slug: OPEN, reason: "Out of date" }).ok, true);
  assert.equal(hubCmd(hub, "wiki.flag_stale", { project, slug: "unbroken-top-doc", reason: "Out of date" }).ok, true);
  assert.equal(hubCmd(hub, "wiki.pin", { project, slug: "release-readiness-checklist", pinned: true }).ok, true);
  assert.equal(hubCmd(hub, "wiki.pin", { project, slug: `${DEEP_DIR}/unbroken`, pinned: true }).ok, true);
}

/** The list on show: the page's own, or the Docs sheet's. */
const NAV = `(document.querySelector('.u-sheet.wk-pagesheet .wk-insheet .wk-nav') ?? document.querySelector('.main.wk .wk-nav'))`;
/** A top-level section in the list on show, by path, and its chevron. */
const SEC = (path) => `${NAV}?.querySelector('.wk-sec:has(> .wk-shr > .wk-sh a.wk-shl[href$=${q(encodeURIComponent(path + "/"))}])')`;
const SEC_CHEV = (path) => `${SEC(path)}?.querySelector(':scope > .wk-shr > button.wk-nc')`;
const SEC_OPEN = (path) => `(${SEC_CHEV(path)}?.getAttribute('aria-expanded') === 'true')`;
/** Every section's chevron state, in order. */
const SECS = `[...(${NAV}?.querySelectorAll('.wk-sec > .wk-shr > .wk-nc') ?? [])].map(b => b.getAttribute('aria-expanded'))`;

/**
 * How the list on show holds side to side: its computed overflow-x, how much wider than itself it is, whether the
 * Search field and every row, heading and name stay inside its box, and whether every name cut short is cut by an
 * ellipsis.
 */
const OVERFLOW = `(() => {
  const n = ${NAV};
  if (!n) return null;
  const nb = n.getBoundingClientRect();
  const left = nb.left + n.clientLeft - 0.5, right = nb.left + n.clientLeft + n.clientWidth + 0.5;
  const seen = (e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
  const out = [];
  const s = n.querySelector('.wk-search input');
  const sb = s?.getBoundingClientRect();
  for (const e of n.querySelectorAll('.wk-search input, .wk-row, .wk-shr, .wk-nr, .wk-nc, .wk-rn, .wk-nt, .wk-rk')) {
    if (!seen(e)) continue;
    const b = e.getBoundingClientRect();
    if (b.left < left || b.right > right) out.push((e.className || e.tagName) + ' ' + e.textContent.trim().slice(0, 30) + ' [' + Math.round(b.left) + ',' + Math.round(b.right) + ']');
  }
  const names = [...n.querySelectorAll('.wk-rn, .wk-nt')].filter(seen);
  const cut = names.filter(e => e.scrollWidth > e.clientWidth + 1);
  const unEllipsized = cut.filter(e => { const c = getComputedStyle(e); return c.textOverflow !== 'ellipsis' || c.whiteSpace !== 'nowrap' || c.overflowX !== 'hidden'; }).map(e => e.textContent.slice(0, 30));
  return {
    overflowX: getComputedStyle(n).overflowX,
    wide: n.scrollWidth - n.clientWidth,
    sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    search: sb ? { left: Math.round(sb.left), right: Math.round(sb.right), inside: sb.left >= left && sb.right <= right, radius: getComputedStyle(s).borderTopRightRadius } : null,
    nav: [Math.round(nb.left), Math.round(nb.right)],
    outside: out,
    names: names.length,
    cut: cut.length,
    unEllipsized,
  };
})()`;

/** Asserts the list on show holds side to side, with at least `cut` names cut by an ellipsis. */
async function assertHeld(app, what, cut = 1, overflowX = "hidden") {
  const o = await app.run(OVERFLOW);
  console.log(`${what}: ${q(o)}`);
  assert.ok(o, `${what}: a list on show`);
  // The page's list hides what runs over and scrolls itself; the Docs sheet's clips it and leaves the sheet to scroll.
  assert.equal(o.overflowX, overflowX, `${what}: the list never scrolls sideways`);
  assert.ok(o.wide <= 0, `${what}: nothing wider than the list: ${o.wide}px`);
  assert.ok(o.sideways <= 0, `${what}: nothing wider than the screen: ${o.sideways}px`);
  assert.ok(o.search?.inside, `${what}: the Search field's rounded ends inside the list: ${q(o.search)} in ${q(o.nav)}`);
  assert.deepEqual(o.outside, [], `${what}: every row inside the list`);
  assert.ok(o.cut >= cut, `${what}: long names cut short (${o.cut} of ${o.names})`);
  assert.deepEqual(o.unEllipsized, [], `${what}: every name cut short ends in an ellipsis`);
}

/**
 * The deep doc's row against its sub-wiki's (Fire, four sub-wikis under the section): the doc's name starts further in,
 * by its padding and on the screen (Step 3 P2-3: a section's base keeps all four of B9's steps).
 */
const DEEPER = `(() => {
  const n = ${NAV}, leaf = n?.querySelector('.wk-row[aria-current=page]');
  const fire = [...(n?.querySelectorAll('.wk-nest') ?? [])].find(e => e.querySelector(':scope > .wk-nr > a.wk-nn')?.getAttribute('href')?.endsWith(${q(encodeURIComponent(DEEP_DIR + "/"))}));
  const nn = fire?.querySelector(':scope > .wk-nr > a.wk-nn');
  if (!leaf || !nn) return null;
  return {
    leafText: Math.round(leaf.querySelector('.wk-rn').getBoundingClientRect().left), fireText: Math.round(nn.querySelector('.wk-nt').getBoundingClientRect().left),
    leafPad: parseFloat(getComputedStyle(leaf).paddingLeft), firePad: parseFloat(getComputedStyle(nn).paddingLeft),
    steps: [leaf.style.getPropertyValue('--wk-step'), fire.querySelector(':scope > .wk-nr').style.getPropertyValue('--wk-step')],
  };
})()`;
async function assertDeeper(app, what) {
  const d = await app.run(DEEPER);
  console.log(`${what} deeper: ${q(d)}`);
  assert.ok(d, `${what}: the deep doc's row and its sub-wiki's`);
  assert.ok(d.leafText > d.fireText && d.leafPad > d.firePad, `${what}: the doc steps in past its sub-wiki: ${q(d)}`);
}

const settle = (app) =>
  app.run(
    `Promise.all(document.getAnimations().filter((a) => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))).then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))).then(() => true)`,
  );

/** A device: its size, a finger or a mouse. */
async function device(app, { width, height, finger }) {
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: width <= 600 });
  if (finger) {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
  }
}

/** The app reloaded in a mode, the wiki's kept opens and closes forgotten, then the wiki opened at `screen`. */
async function fresh(app, project, mode, screen, ready) {
  await app.run(`(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('pill.wiki.')) localStorage.removeItem(k); return true; })()`).catch(() => {});
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${q(mode)}`, 30_000);
  await app.run(`(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('pill.wiki.')) localStorage.removeItem(k); return true; })()`);
  await app.run(`__pill.go({ project: ${q(project)}, screen: ${q(screen)} })`);
  await app.until(ready, 20_000);
  await settle(app);
}

async function shot(app, name) {
  if (!SHOTS) return;
  await settle(app);
  await new Promise((r) => setTimeout(r, 400));
  await app.shot(join(SHOTS, `${name}.png`));
}

const dark = (mode) => (mode === "ink" ? "dark" : "light");
const DOC_TITLE = `document.getElementById('wk-dt')?.textContent`;
/** Hive Review at the foot of the Docs sheet's list. */
const HIVE_FOOT = `${NAV}?.querySelector(':scope > .wk-foot > .wk-hive')`;
/** Hive Review focused, its ring's box (the border box grown by the outline's width and offset) against the list's. */
const HIVE_RING = `(() => {
  const n = ${NAV}, b = ${HIVE_FOOT};
  if (!n || !b) return null;
  b.scrollIntoView({ block: 'nearest' });
  b.focus();
  const s = getComputedStyle(b), r = b.getBoundingClientRect(), nr = n.getBoundingClientRect();
  // What a drawn ring reaches past the border box; nothing when no ring is drawn (outline-style none).
  const reach = s.outlineStyle === 'none' ? 0 : parseFloat(s.outlineWidth) + parseFloat(s.outlineOffset);
  return {
    focusVisible: b.matches(':focus-visible'), style: s.outlineStyle, offset: s.outlineOffset, reach, clip: getComputedStyle(n).overflowX,
    flush: Math.abs(r.left - nr.left), left: r.left - reach, right: r.right + reach, navLeft: nr.left, navRight: nr.right,
  };
})()`;
const LISTED = `!!${NAV} && !!${SEC("support")}`;

test("the wiki at a computer's 1440x900: every section closed beside a top-level doc, the deep link's way open, closed and kept; nothing scrolls sideways", async (t) => {
  const app = await openApp({ hover: true, signal: t.signal });
  try {
    const project = app.world.projects[0];
    seed(app.hub, project);
    for (const mode of ["ink", "paper"]) {
      step(`1440 ${mode}: beside Rules every section starts closed, nothing under them`);
      await fresh(app, project, mode, { kind: "wiki" }, `${DOC_TITLE} === 'Rules' && ${LISTED}`);
      assert.ok((await app.run(SECS)).length >= 5);
      assert.ok((await app.run(SECS)).every((e) => e === "false"), q(await app.run(SECS)));
      assert.equal(await app.run(`${NAV}.querySelectorAll('.wk-sec > .wk-list, .wk-sec > .wk-nil, .wk-nest').length`), 0);
      await assertHeld(app, `1440 ${mode} closed`, 2);
      await shot(app, `desktop-1440x900-${dark(mode)}-collapsed`);

      step(`1440 ${mode}: a doc five sub-wikis deep opened by its address opens the way to it, and nothing else`);
      await app.run(`__pill.go({ project: ${q(project)}, screen: { kind: "wiki", slug: ${q(OPEN)} } })`);
      await app.until(`${DOC_TITLE} === ${q(OPEN_TITLE)} && ${SEC_OPEN(HANDBOOK)}`, 15_000);
      assert.equal(await app.run(`${SEC(HANDBOOK)}.querySelector('.wk-row[aria-current=page] .wk-rn')?.textContent`), OPEN_TITLE);
      assert.deepEqual(await app.run(`[${SEC_OPEN("support")}, ${SEC_OPEN("marketing")}, ${SEC_OPEN(UNBROKEN_DIR)}]`), [false, false, false], "off the way, closed");
      // Its rows sit 12px in from the heading by the section's base (24px in all), then step 12px a level for four.
      assert.deepEqual(await app.run(`(() => { const r = ${SEC(HANDBOOK)}.querySelector(':scope > .wk-list > li > .wk-row'); return [r?.style.getPropertyValue('--wk-step'), parseFloat(getComputedStyle(r).paddingLeft)]; })()`), ["0", 24]);
      await assertDeeper(app, `1440 ${mode}`);
      await assertHeld(app, `1440 ${mode} deep`, 3);
      // An open section and a closed one after it: the open one keeps 10px of air below its rows.
      const gap = await app.run(`(() => { const s = ${SEC(HANDBOOK)}, n = s?.nextElementSibling; return n?.classList.contains('wk-sec') ? parseFloat(getComputedStyle(n).marginTop) : null; })()`);
      if (gap !== null) assert.equal(gap, 10);
      await shot(app, `desktop-1440x900-${dark(mode)}-expanded`);

      step(`1440 ${mode}: the open section closed by its chevron while it holds the doc: closed it stays, marked, the doc still on show`);
      const hash = await app.run(`location.hash`);
      await app.run(`${SEC_CHEV(HANDBOOK)}.click()`);
      await app.until(`!${SEC_OPEN(HANDBOOK)} && !${SEC(HANDBOOK)}.querySelector(':scope > .wk-list')`);
      assert.equal(await app.run(`${SEC(HANDBOOK)}.querySelector(':scope > .wk-shr').hasAttribute('data-holds')`), true);
      assert.equal(await app.run(`location.hash`), hash, "closed in place");
      assert.equal(await app.run(DOC_TITLE), OPEN_TITLE);
      assert.equal(await app.run(`${SEC_CHEV(HANDBOOK)}.getAttribute('aria-label')`), `Open ${await app.run(`${SEC(HANDBOOK)}.querySelector('.wk-nt').textContent`)}`);

      step(`1440 ${mode}: kept across a reload; the deep link's address opens its way again, Support opened by the member stays open`);
      await app.run(`${SEC_CHEV("support")}.click()`);
      await app.until(SEC_OPEN("support"));
      await app.run(`location.reload(); true`);
      await app.until(`typeof __pill !== 'undefined' && ${DOC_TITLE} === ${q(OPEN_TITLE)} && !!${SEC(HANDBOOK)}`, 30_000);
      await settle(app);
      // Opened by its address, the doc's way opens (a member's close of it undone, as a nested sub-wiki's is).
      assert.deepEqual(await app.run(`[${SEC_OPEN(HANDBOOK)}, ${SEC_OPEN("support")}]`), [true, true]);

      step(`1440 ${mode}: closed beside Rules, kept closed across a reload`);
      await app.run(`__pill.go({ project: ${q(project)}, screen: { kind: "wiki", slug: "rules" } })`);
      await app.until(`${DOC_TITLE} === 'Rules'`);
      assert.deepEqual(await app.run(`[${SEC_OPEN(HANDBOOK)}, ${SEC_OPEN("support")}]`), [false, true], "off the way, only the member's opens stay open");
      assert.equal(await app.run(`[...${SEC("support")}.querySelectorAll('.wk-rn')].map(e => e.textContent).join()`), "Escalations");
      await app.run(`${SEC_CHEV("support")}.click()`);
      await app.until(`!${SEC_OPEN("support")}`);
      await app.run(`${SEC_CHEV("marketing")}.click()`);
      await app.until(SEC_OPEN("marketing"));
      await app.run(`location.reload(); true`);
      await app.until(`typeof __pill !== 'undefined' && ${DOC_TITLE} === 'Rules' && !!${SEC("support")}`, 30_000);
      await settle(app);
      assert.deepEqual(await app.run(`[${SEC_OPEN(HANDBOOK)}, ${SEC_OPEN("support")}, ${SEC_OPEN("marketing")}]`), [false, false, true], "kept on the device");
    }
  } finally {
    await app.close();
  }
});

test("the wiki at an iPad's 1366x1024 with a finger: the list beside the doc holds long titles, its headings a finger's size", async (t) => {
  const app = await openApp({ width: 1366, height: 1024, signal: t.signal });
  try {
    await device(app, { width: 1366, height: 1024, finger: true });
    const project = app.world.projects[0];
    seed(app.hub, project);
    for (const mode of ["ink", "paper"]) {
      step(`1366 ${mode}: the deep doc, its way open, the list beside it`);
      await fresh(app, project, mode, { kind: "wiki", slug: OPEN }, `${DOC_TITLE} === ${q(OPEN_TITLE)} && ${LISTED} && ${SEC_OPEN(HANDBOOK)}`);
      assert.equal(await app.run(`matchMedia('(any-hover: none)').matches`), true, "a finger");
      assert.equal(await app.run(`!!document.querySelector('.main.wk .wk-nav') && !document.querySelector('.wk .wk-bar .wk-pages')`), true, "the list beside the doc");
      await assertHeld(app, `1366 ${mode} deep`, 3);
      await assertDeeper(app, `1366 ${mode}`);
      const sizes = await app.run(`[...${NAV}.querySelectorAll('.wk-shr, .wk-sec > .wk-shr > .wk-nc, .wk-nr, .wk-row')].filter(e => e.getBoundingClientRect().height > 0).map(e => Math.round(Math.min(e.getBoundingClientRect().height, e.classList.contains('wk-nc') ? e.getBoundingClientRect().width : 999)))`);
      assert.ok(Math.min(...sizes) >= 44, `every heading, chevron and row a finger's size: ${q(sizes)}`);
      await shot(app, `ipad-landscape-1366x1024-coarse-${dark(mode)}`);

      step(`1366 ${mode}: a closed section opened by its chevron, in place`);
      await app.run(`${SEC_CHEV(UNBROKEN_DIR)}.click()`);
      await app.until(`${SEC_OPEN(UNBROKEN_DIR)} && !!${SEC(UNBROKEN_DIR)}.querySelector(':scope > .wk-list .wk-row')`);
      assert.equal(await app.run(DOC_TITLE), OPEN_TITLE);
      await assertHeld(app, `1366 ${mode} opened`, 3);
    }
  } finally {
    await app.close();
  }
});

test("the wiki at an iPad's 834x1194 with a finger: the Docs sheet holds long titles; a section opens and closes in it, the sheet left open", async (t) => {
  const app = await openApp({ width: 834, height: 1194, signal: t.signal });
  try {
    await device(app, { width: 834, height: 1194, finger: true });
    const project = app.world.projects[0];
    seed(app.hub, project);
    for (const mode of ["ink", "paper"]) {
      step(`834 ${mode}: Docs opened beside the deep doc: its way open, the rest closed`);
      await fresh(app, project, mode, { kind: "wiki", slug: OPEN }, `${DOC_TITLE} === ${q(OPEN_TITLE)} && !!document.querySelector('.wk .wk-bar .wk-pages')`);
      await app.run(`document.querySelector('.wk .wk-bar .wk-pages').click()`);
      await app.until(`!!document.querySelector('.u-sheet.wk-pagesheet .wk-insheet .wk-nav') && ${LISTED} && ${SEC_OPEN(HANDBOOK)}`, 10_000);
      await settle(app);
      assert.equal(await app.run(SEC_OPEN("support")), false);
      await assertHeld(app, `834 ${mode} sheet`, 3, "clip");
      assert.equal(await app.run(`getComputedStyle(${NAV}).overflowY`), "visible", "the sheet's body scrolls, not the list");

      step(`834 ${mode}: the sheet's body scrolls under the search, which stays stuck at its top`);
      const stuck = await app.run(`(() => { const b = document.querySelector('.u-sheet.wk-pagesheet .u-sheet-b'), t = ${NAV}.querySelector('.wk-tools'); b.scrollTop = 400; const bb = b.getBoundingClientRect(); return { scrolled: b.scrollTop, gap: Math.abs(t.getBoundingClientRect().top - (bb.top + b.clientTop)), bg: getComputedStyle(t).backgroundColor, sheet: getComputedStyle(document.querySelector('.u-sheet.wk-pagesheet')).backgroundColor }; })()`);
      console.log(`834 ${mode} stuck: ${q(stuck)}`);
      assert.ok(stuck.scrolled >= 200, `the sheet's body scrolled: ${q(stuck)}`);
      assert.ok(stuck.gap <= 1, `the search stays at the top of the sheet's body: ${q(stuck)}`);
      // The search's bar is the sheet's own surface, not a band of the page's ground.
      assert.equal(stuck.bg, stuck.sheet, `the search's bar on the sheet's surface: ${q(stuck)}`);
      await app.run(`document.querySelector('.u-sheet.wk-pagesheet .u-sheet-b').scrollTop = 0; true`);

      step(`834 ${mode}: a section's chevron opens and closes it inside the sheet, which stays open`);
      await app.run(`${SEC_CHEV("marketing")}.click()`);
      await app.until(`${SEC_OPEN("marketing")} && !!${SEC("marketing")}.querySelector(':scope > .wk-list .wk-nest')`);
      assert.equal(await app.run(`!!document.querySelector('.u-sheet.wk-pagesheet')`), true, "the sheet stays open");
      await app.run(`${SEC_CHEV(HANDBOOK)}.click()`);
      await app.until(`!${SEC_OPEN(HANDBOOK)} && ${SEC(HANDBOOK)}.querySelector(':scope > .wk-shr').hasAttribute('data-holds')`);
      assert.equal(await app.run(`!!document.querySelector('.u-sheet.wk-pagesheet')`), true, "the sheet stays open");
      await app.run(`${SEC_CHEV(HANDBOOK)}.click()`);
      await app.until(SEC_OPEN(HANDBOOK));
      assert.equal(await app.run(`!!document.querySelector('.u-sheet.wk-pagesheet')`), true, "the sheet stays open");
      assert.equal(await app.run(DOC_TITLE), OPEN_TITLE);
      await assertHeld(app, `834 ${mode} sheet toggled`, 3, "clip");
      await shot(app, `ipad-portrait-834x1194-coarse-${dark(mode)}-docs-sheet`);

      step(`834 ${mode}: Hive Review at the sheet's foot, reached from the keys: no ring the list's clip cuts`);
      await app.until(`!!${HIVE_FOOT}`);
      // A key first, so the focus that follows is the keys' (:focus-visible), not a finger's.
      for (const type of ["rawKeyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16 });
      const ring = await app.run(HIVE_RING);
      console.log(`834 ${mode} Hive Review ring: ${q(ring)}`);
      assert.ok(ring, `${mode}: Hive Review at the foot of the Docs sheet`);
      assert.equal(ring.focusVisible, true, `the button has the keys' focus: ${q(ring)}`);
      assert.ok(ring.flush <= 1, `the button stands on the list's start edge: ${q(ring)}`);
      assert.equal(ring.clip, "clip", `the list clips its sides: ${q(ring)}`);
      // #33141 m1: the wiki's own 2px + 2px ring (wiki.css) would reach 4px past that edge and lose its start curve.
      // The app draws no focus ring (no-focus-outline.css); the button's offset is inset all the same, so a ring
      // drawn there one day ends on its border, inside the clip.
      assert.equal(ring.offset, "-2px", `the ring's offset goes inside the button: ${q(ring)}`);
      assert.ok(ring.left >= ring.navLeft - 0.5 && ring.right <= ring.navRight + 0.5, `no ring past the list's edges: ${q(ring)}`);
      await shot(app, `ipad-portrait-834x1194-coarse-${dark(mode)}-docs-sheet-hive-focus`);
      await app.run(`(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true; })()`);
    }
  } finally {
    await app.close();
  }
});

test("the wiki on a phone at 390x844 with a finger: the root list's sections start closed, one chevron opens one in place, its name pushes its screen", async (t) => {
  const app = await openApp({ width: 390, height: 844, signal: t.signal });
  try {
    await device(app, { width: 390, height: 844, finger: true });
    const project = app.world.projects[0];
    seed(app.hub, project);
    for (const mode of ["ink", "paper"]) {
      step(`390 ${mode}: the root list, every section closed`);
      await fresh(app, project, mode, { kind: "wiki" }, `!!document.querySelector('.wk.wk-ph .wk-nav') && !document.querySelector('.wk .wk-pane') && ${LISTED}`);
      assert.ok((await app.run(SECS)).every((e) => e === "false"), q(await app.run(SECS)));
      assert.equal(await app.run(`${NAV}.querySelectorAll('.wk-sec > .wk-list, .wk-sec > .wk-nil').length`), 0);
      // One disclosure control a heading: no chevron inside its link, the chevron a finger's size.
      assert.equal(await app.run(`${NAV}.querySelectorAll('a.wk-shl .wk-chv').length`), 0);
      const c = await app.run(`(() => { const b = ${SEC_CHEV(HANDBOOK)}.getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height)]; })()`);
      assert.ok(c[0] >= 44 && c[1] >= 44, q(c));
      await assertHeld(app, `390 ${mode} closed`, 2);
      await shot(app, `phone-390x844-coarse-${dark(mode)}-collapsed`);

      step(`390 ${mode}: a chevron opens its section in place, on the list`);
      const hash = await app.run(`location.hash`);
      await app.run(`${SEC_CHEV(HANDBOOK)}.click()`);
      await app.until(`${SEC_OPEN(HANDBOOK)} && !!${SEC(HANDBOOK)}.querySelector(':scope > .wk-list a.wk-row.wk-prow')`);
      assert.equal(await app.run(`location.hash`), hash);
      assert.equal(await app.run(`!document.querySelector('.wk .wk-pane')`), true, "still the list");
      assert.equal(await app.run(`${NAV}.querySelectorAll('.wk-list .wk-nc').length`), 0, "a nested sub-wiki is a row that pushes its screen");
      await assertHeld(app, `390 ${mode} opened`, 2);
      await shot(app, `phone-390x844-coarse-${dark(mode)}-expanded`);

      step(`390 ${mode}: a closed section's name pushes its screen; its trail back to the list finds it closed as it was left`);
      await app.run(`${SEC("support")}.querySelector('a.wk-shl').click()`);
      await app.until(`!!document.getElementById('wk-ovt') && location.hash.endsWith('/wiki/' + ${q(encodeURIComponent("support/"))})`, 10_000);
      await app.run(`document.querySelector('.wk .wk-bar .u-cr-it[data-parent]>.u-cr-a').click()`);
      await app.until(`!!document.querySelector('.wk.wk-ph .wk-nav') && !document.querySelector('.wk .wk-pane') && !!${SEC("support")}`, 10_000);
      assert.equal(await app.run(`${SEC_CHEV("support")}.getAttribute('aria-expanded')`), "false", "pushing its screen keeps no open for it");

      step(`390 ${mode}: the heading's name pushes the sub-wiki's screen`);
      await app.run(`${SEC(HANDBOOK)}.querySelector('a.wk-shl').click()`);
      await app.until(`!!document.getElementById('wk-ovt') && location.hash.endsWith('/wiki/' + ${q(encodeURIComponent(HANDBOOK + "/"))})`, 10_000);
    }
  } finally {
    await app.close();
  }
});
