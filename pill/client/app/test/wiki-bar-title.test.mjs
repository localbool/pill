// The Wiki's bar names the open doc only while the pane's own heading is out of sight, and nothing else in the bar ever
// takes the name's room. On the owner's iPad (1376x1032, the sidebar dragged to 404px) "Rules" was drawn "R…" beside
// "Changed 12 d ago by Model Benchmark Evaluation & Scoring Setup", which shrank with it: the name is now the bar's one
// flexible part, and when and who by is one quiet line under the summary.
//
// Held here, on a real hub, at every width the bar is drawn at (a desktop's 1440, 1280 and 2048, an iPad's landscape,
// portrait and Split View beside a default and a dragged sidebar): at the top the name is hidden and the heading, the
// time and who by are whole; scrolled, the name is there, "Rules" whole and a long title cut with an ellipsis; no action
// moves as it comes, none overlaps another, and all stand inside the bar's page part. Then History, Edit, New doc, a
// sub-wiki, an archived doc and a contact's doc; the name over the doc's words at every reading width, 24px under the
// header, the iPad's Docs icon on the words' edge; "Edit" in "More" under 480px of pane; a very long writer; the phone.
//
// WIKI_BAR_SHOTS=<folder> takes the pictures for looking at by eye instead, Dark and Light.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { contactWikis } from "../demo/seed.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const hubCmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const hubRead = (hub, name, args) => JSON.parse(execFileSync(HUB, ["read", name, JSON.stringify(args), "--data", hub]).toString()).result;
const hubRows = (hub) => (kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const q = JSON.stringify;
// The reading width is one of the Appearance choices, which a hub offers or not: on one that does not, the page stays at
// its defaults whatever this device keeps (appearance/store.ts).
process.env.PILL_DEMO_HUB_ENV = q({ PILL_HUB_FEATURES: "appearance_customization", ...JSON.parse(process.env.PILL_DEMO_HUB_ENV || "{}") });
const step = (what) => console.log(`step: ${what}`);
const SHOTS = process.env.WIKI_BAR_SHOTS ? resolve(process.env.WIKI_BAR_SHOTS) : "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

/** Who wrote the docs, as in the owner's picture. */
const AUTHOR = "Model Benchmark Evaluation & Scoring Setup";
const LONG_AUTHOR = "Model Benchmark Evaluation & Scoring Setup (nightly ledger keeper for each arm run)";
const LONG_TITLE = "How every benchmark arm is scored, compared, rerun and signed off before release";
const LONG_SLUG = "scoring-guide";
const NESTED = "runbooks/recovery/restore-a-backup";
const ARCHIVED = "old-scoring";

const RULES = [
  "These hold for every thread in this project. Where an older doc says otherwise, this page wins.",
  "## Before you start\n\nRead the doc for the area you are about to change, and claim its task so nobody else picks it up. A change with no task is filed first.",
  "## Writing code\n\n- One branch a change, cut from the newest main.\n- A fix comes with the test that failed before it.\n- Never commit pictures, build output or anything under a scratch folder.",
  "## Checks\n\nBuilds and test suites run in a sandbox, never on a member's own machine. A passed run is reused while the code it ran on has not changed.",
  "## Reviews\n\n| Change | Who reads it |\n| --- | --- |\n| Docs and copy | One reviewer |\n| A feature or a fix | A reviewer, then a look at the pictures |\n| Sign-in, money or stored data | Two reviewers who have not seen each other's notes |",
  "## Scores\n\nHow a run is scored is in [[scoring-guide#Part 9]].",
  "## Releases\n\nA release is cut from a commit someone has run for themselves. Its notes say what changed in plain words, and leave out anything that cannot be used yet.",
  "## Asking\n\nAsk when the answer changes what you do next. Say what it is about, what each answer leads to, and which one you would pick.",
  "## Handing over\n\nA handover says what was decided, which files changed, what was checked and what is left. It never carries the whole conversation.",
  "## Keeping this current\n\nWhoever finds a rule that no longer holds flags this page and says why. Hive looks at the flags once a day.",
].join("\n\n");
const FILL = Array.from({ length: 16 }, (_, i) => `## Part ${i + 1}\n\nWhat part ${i + 1} covers: the runs it needs, how each is scored, and who looks at the result before it counts.`).join("\n\n");

function seed(hub, project) {
  const write = (slug, title, summary, body, scope = { project }) => {
    const had = (() => {
      try {
        return Number(hubRead(hub, "wiki.read", { ...scope, slug })?.page?.version ?? 0);
      } catch {
        return 0;
      }
    })();
    const w = hubCmd(hub, "wiki.write", { ...scope, slug, title, summary, body, expected_version: had, change_summary: had ? "Rewritten" : "New doc" });
    assert.equal(w.ok, true, `${slug}: ${q(w)}`);
  };
  write("rules", "Rules", "How every thread here works, checks what it did and hands it over", RULES);
  write(LONG_SLUG, LONG_TITLE, "One scale for every arm, whoever runs it", FILL);
  write("runbooks/index", "Runbooks", "What to do when something is down, step by step", FILL);
  write(NESTED, "Restore a backup", "From the newest good copy to a hub that answers, in order", FILL);
  write("runbooks/deploy", "Deploy", "Out in the open, and back again if it is wrong", FILL);
  for (let i = 1; i <= 30; i++) write(`guides/guide-${i}`, `Guide ${i}`, `How part ${i} is done`, `What guide ${i} covers.`);
  write(ARCHIVED, "Old scoring", "The scale used before this one", FILL);
  assert.equal(hubCmd(hub, "wiki.archive", { project, slug: ARCHIVED }).ok, true);
  const by = hubRead(hub, "wiki.read", { project, slug: "rules" })?.page?.updated_by;
  assert.equal(by?.kind, "member", `written by a member: ${q(by)}`);
  rename(hub, by.member, AUTHOR);
  return { member: by.member, write };
}
function rename(hub, member, name) {
  const r = hubCmd(hub, "member.rename", { member, name });
  assert.equal(r.ok, true, q(r));
}

/** Two frames after every finite animation. */
const settle = (app) =>
  app.run(
    `Promise.all(document.getAnimations().filter((a) => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))).then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))`,
  );

/** The bar's page part and the pane's heading, measured. `cut`: wider than its box, so drawn with an ellipsis. */
const BAR = `(() => {
  const R = (e) => { const b = e.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom }; };
  const part = (e) => (e ? { ...R(e), text: e.textContent.trim(), sw: e.scrollWidth, cw: e.clientWidth, cut: e.scrollWidth > e.clientWidth, title: e.getAttribute('title') } : null);
  const wk = document.querySelector('.main.wk'), bp = wk?.querySelector('.wk-bar .wk-bp'), pane = wk?.querySelector('.wk-pane');
  if (!wk || !pane) return null;
  const bn = bp?.querySelector('.wk-bn') ?? null;
  const cs = bp ? getComputedStyle(bp) : null, box = bp ? R(bp) : null;
  const kind = (b) => ['wk-find-open', 'wk-toc-m', 'wk-edit', 'wk-unarch', 'wk-more'].find((c) => b.classList.contains(c)) ?? b.className;
  return {
    pane: Number(wk.dataset.pane), scrolled: pane.scrollTop,
    name: bn && { ...part(bn), shown: getComputedStyle(bn).visibility === 'visible' && getComputedStyle(bn).opacity === '1' },
    old: !!wk.querySelector('.wk-bc'),
    inner: box && { left: box.left + parseFloat(cs.paddingLeft), right: box.right - parseFloat(cs.paddingRight) },
    actions: bp ? [...bp.querySelectorAll('button')].filter((b) => b.getClientRects().length).map((b) => ({ kind: kind(b), ...R(b) })) : [],
    head: part(pane.querySelector('#wk-dt, #wk-ovt, .wk-edt')),
    at: part(pane.querySelector('.wk-dh .wk-dma')), by: part(pane.querySelector('.wk-dh .wk-dmw')), line: part(pane.querySelector('.wk-dh .wk-dm')),
    sideways: [document.documentElement.scrollWidth - document.documentElement.clientWidth, pane.scrollWidth - pane.clientWidth],
  };
})()`;
const kinds = (m) => m.actions.map((a) => a.kind);

/** What the bar shows stands inside its page part, in order, none over the next. */
function assertApart(m, where) {
  const parts = [...(m.name?.shown ? [{ kind: "name", ...m.name }] : []), ...m.actions].sort((a, b) => a.left - b.left);
  for (const [i, p] of parts.entries()) {
    assert.ok(p.left >= m.inner.left - 0.5 && p.right <= m.inner.right + 0.5, `${where}: ${p.kind} inside the bar's page part ${q(m)}`);
    if (i) assert.ok(p.left >= parts[i - 1].right - 0.5, `${where}: ${p.kind} clear of ${parts[i - 1].kind} ${q(m)}`);
  }
}
/** The pane scrolled (`y` null: to its end), then the bar once its name has come or gone. */
async function scrollTo(app, y, shown) {
  await app.run(`(() => { const p = document.querySelector('.wk .wk-pane'); p.scrollTop = ${y === null ? "p.scrollHeight" : y}; return true; })()`);
  await app.until(`(${BAR})?.name?.shown === ${shown}`, 5_000).catch(() => {});
  await settle(app);
  return app.run(BAR);
}

/** The pane at its top and then scrolled: the name hidden, then there, `name` in the bar both times, no action moved. */
async function assertNames(app, name, where, y = 400) {
  await settle(app);
  const top = await app.run(BAR);
  assert.equal(top.name?.text, name, `${where}: the bar's name, in the page while it is hidden ${q(top)}`);
  assert.equal(top.name.shown, false, `${where}: at the top the heading is the title, the bar's name hidden ${q(top)}`);
  assert.equal(top.head.cut, false, `${where}: the heading whole ${q(top)}`);
  assertApart(top, `${where}, top`);
  const down = await scrollTo(app, y, true);
  assert.ok(down.scrolled > 40, `${where}: scrolled ${down.scrolled}`);
  assert.equal(down.name.shown, true, `${where}: the heading gone, the bar says the name ${q(down)}`);
  assert.equal(down.name.text, name);
  assertApart(down, `${where}, scrolled`);
  assert.deepEqual(kinds(down), kinds(top), `${where}: the same actions`);
  for (const [i, a] of top.actions.entries()) assert.ok(Math.abs(a.left - down.actions[i].left) <= 0.5, `${where}: ${a.kind} does not move as the name comes: ${a.left} / ${down.actions[i].left}`);
  const back = await scrollTo(app, 0, false);
  assert.equal(back.name.shown, false, `${where}: back at the top, hidden again`);
  return { top, down };
}

const go = async (app, place, ready) => {
  await app.run(`__pill.go(${q(place)})`);
  await app.until(ready, 20_000);
  await settle(app);
};
const HEAD = (id, words) => `document.getElementById(${q(id)})?.textContent.trim() === ${q(words)}`;
const goDoc = (app, project, slug, title) => go(app, { project, screen: { kind: "wiki", slug } }, `${HEAD("wk-dt", title)} && !!document.querySelector('.wk .wk-pane .wk-md')`);
const goFolder = (app, project, folder, name) => go(app, { project, screen: { kind: "wiki", folder } }, HEAD("wk-ovt", name));

/** The app again in a window this size, the sidebar at its default or dragged to `sidebar`. */
async function windowed(app, { width, height, sidebar = 0, finger = false, mobile = false, reading = "default" }, mode = "ink") {
  await app.run(`(localStorage.setItem('pill.appearance.device', ${q(q({ readingWidth: reading }))}), true)`);
  await app.run(`(${sidebar ? `localStorage.setItem('pill.sidebar.width.v1', '${sidebar}')` : `localStorage.removeItem('pill.sidebar.width.v1')`}, true)`);
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile });
  if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  // The address may be the one it is at, so the page left is marked: else it would answer for the one to come.
  await app.run(`(window.__left = true)`);
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
  await app.until(`!window.__left && typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${q(mode)} && innerWidth === ${width} && (document.documentElement.dataset.uWidth ?? 'default') === ${q(reading)}`, 30_000);
  if (finger) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }] });
}

/**
 * Where something's ink starts, in the window's px: the first column of a picture of `box` (its ground plain) that is
 * not the ground's colour. What the eye lines up, where a box may hold its glyph anywhere.
 */
async function inkAt(app, box) {
  const clip = { x: Math.floor(box.left), y: Math.floor(box.top), width: Math.ceil(box.right) - Math.floor(box.left), height: Math.ceil(box.bottom) - Math.floor(box.top), scale: 1 };
  const { data } = await app.send("Page.captureScreenshot", { format: "png", clip });
  const col = await app.run(`(async () => {
    const bits = Uint8Array.from(atob(${q(data)}), (c) => c.charCodeAt(0));
    const img = await createImageBitmap(new Blob([bits], { type: 'image/png' }));
    const g = new OffscreenCanvas(img.width, img.height).getContext('2d');
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, img.width, img.height).data;
    for (let x = 0; x < img.width; x++) for (let y = 0; y < img.height; y++) {
      const i = (y * img.width + x) * 4;
      if (Math.abs(d[i] - d[0]) + Math.abs(d[i + 1] - d[1]) + Math.abs(d[i + 2] - d[2]) > 90) return x / (img.width / ${clip.width});
    }
    return null;
  })()`);
  assert.notEqual(col, null, `ink in ${q(clip)}`);
  return clip.x + col;
}
/** The first line, whole and on screen, of the doc's own words (a paragraph or a heading, never a list's indent), as a box to look for ink in. */
const WORDS = `(() => {
  const pane = document.querySelector('.wk .wk-pane').getBoundingClientRect();
  for (const e of document.querySelectorAll('.wk .wk-pane .wk-md :is(p,h2,h3)')) {
    if (e.closest('li,table,blockquote')) continue;
    const b = e.getBoundingClientRect();
    if (b.top < pane.top + 4 || b.bottom > pane.bottom) continue;
    return { left: b.left - 6, right: b.left + 60, top: b.top, bottom: b.bottom, start: b.left };
  }
  return null;
})()`;
/** The pane's scrollbar, the room under the header, and where the heading starts. */
const PAGE = `(() => {
  const p = document.querySelector('.wk .wk-pane'), h = p.querySelector('.wk-doc>.wk-dh');
  let next = h.nextElementSibling;
  while (next && !next.getClientRects().length) next = next.nextElementSibling;
  return { bar: p.offsetWidth - p.clientWidth, gap: next.getBoundingClientRect().top - h.getBoundingClientRect().bottom, head: h.querySelector('h2')?.getBoundingClientRect().left ?? null };
})()`;

/** The kit's menu under the bar's More: its items' names; `pick` presses one, else it is closed. */
async function more(app, pick = "") {
  const NAME = `(m) => (m.querySelector('.u-menu-l')?.firstChild?.textContent ?? m.textContent).trim()`;
  await app.run(`document.querySelector('.wk .wk-bar .wk-more').click()`);
  await app.until(`document.querySelectorAll('.u-menu .u-menu-i').length > 0`, 10_000);
  const names = await app.run(`[...document.querySelectorAll('.u-menu .u-menu-i')].map(${NAME})`);
  if (pick) assert.equal(await app.run(`(() => { const m = [...document.querySelectorAll('.u-menu .u-menu-i')].find((m) => (${NAME})(m) === ${q(pick)}); m?.click(); return !!m; })()`), true, `${pick} under More: ${q(names)}`);
  else for (const type of ["keyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await app.until(`!document.querySelector('.u-menu .u-menu-i')`, 10_000);
  await settle(app);
  return names;
}
const cancelEdit = async (app) => {
  await app.run(`[...document.querySelectorAll('.wk .wk-ed button')].find((b) => b.textContent.trim() === 'Cancel').click()`);
  await app.until(`!document.querySelector('.wk .wk-ed')`, 10_000);
};

/** The owner's own frame: the iPad 13" in landscape, its sidebar dragged wide. */
const OWNERS = { name: "iPad 1376x1032, sidebar 404", width: 1376, height: 1032, sidebar: 404, finger: true, pane: 919 };
const SURFACES = [
  OWNERS,
  { name: "iPad 1376x1032", width: 1376, height: 1032, finger: true, pane: 1048 },
  { name: "iPad 1194x834", width: 1194, height: 834, finger: true, pane: 862 },
  // The narrowest pane that keeps the list beside the doc, so the least room of all but Split View's.
  { name: "iPad 1194x834, sidebar 381", width: 1194, height: 834, sidebar: 381, finger: true, pane: 720 },
  { name: "iPad 1194x834, sidebar 404", width: 1194, height: 834, sidebar: 404, finger: true, pane: 697 },
  { name: "iPad portrait 834x1194", width: 834, height: 1194, finger: true, pane: 509 },
  { name: "iPad Split View 688x1032", width: 688, height: 1032, finger: true, pane: 403 },
  { name: "desktop 1440x900", width: 1440, height: 900, pane: 1099 },
  { name: "desktop 1280x800", width: 1280, height: 800, pane: 971 },
  { name: "desktop 2048x1152", width: 2048, height: 1152, pane: 1585 },
];

if (!SHOTS) {
  for (const finger of [true, false]) {
    test(`the bar's name has its room at every width, ${finger ? "with a finger" : "with a mouse"}: hidden under the heading, whole once it is gone, no action moved`, async (t) => {
      const app = await openApp({ width: finger ? 1376 : 1440, height: finger ? 1032 : 900, hover: !finger, signal: t.signal });
      try {
        const project = app.world.projects[0];
        seed(app.hub, project);
        for (const s of SURFACES.filter((s) => !!s.finger === finger)) {
          step(s.name);
          await windowed(app, s);
          await goDoc(app, project, "rules", "Rules");
          // First, as it fails with the line in the bar: "Rules" itself was cut.
          const first = await app.run(BAR);
          assert.ok(first.name.sw <= first.name.cw, `${s.name}: "Rules" has its room in the bar: ${first.name.sw} > ${first.name.cw} ${q(first)}`);
          assert.equal(first.old, false, `${s.name}: no "Changed" line in the bar`);
          assert.ok(Math.abs(first.pane - s.pane) <= 1, `${s.name}: the Wiki's pane as reckoned: ${first.pane} / ${s.pane}`);
          const { top, down } = await assertNames(app, "Rules", s.name);
          assert.equal(down.name.cut, false, `${s.name}: "Rules" whole ${q(down)}`);
          assert.ok(top.at.text.startsWith("Updated ") && !top.at.cut && top.by.text === AUTHOR, `${s.name}: when, whole, and who by ${q(top)}`);
          // Split View's 361px column is too narrow for this name beside the time: there it ends in an ellipsis.
          assert.equal(top.by.cut, s.pane < 480, `${s.name}: who by, whole ${q(top)}`);
          assert.deepEqual(top.sideways.map((n) => n > 0), [false, false], `${s.name}: nothing off the side ${q(top)}`);
          assert.equal(kinds(top).includes("wk-edit"), s.pane >= 480, `${s.name}: Edit in the bar from 480px of pane ${q(kinds(top))}`);
          assert.equal(kinds(top).includes("wk-toc-m"), s.pane < 1520, `${s.name}: On this doc in the bar under 1520px of pane ${q(kinds(top))}`);
          console.log(`room | ${s.name} | pane ${top.pane} | room ${top.name.cw} | ${kinds(top).join(" ")}`);

          await goDoc(app, project, LONG_SLUG, LONG_TITLE);
          const long = await assertNames(app, LONG_TITLE, `${s.name}, a long title`);
          assert.ok(long.down.name.cw >= 100, `${s.name}: a long title has 100px at least: ${long.down.name.cw}`);
          if (top.name.cw < 500) assert.equal(long.down.name.cut, true, `${s.name}: and ends in an ellipsis ${q(long.down)}`);
          assert.equal(long.down.name.title, LONG_TITLE, "its whole name under the pointer");
        }
      } finally {
        await app.close();
      }
    });
  }

  test("every screen of the pane follows the one rule: another doc, History, Edit, New doc, a sub-wiki, an archived doc, a contact's", async (t) => {
    const app = await openApp({ width: OWNERS.width, height: OWNERS.height, signal: t.signal, listen: true });
    try {
      const project = app.world.projects[0];
      const { write } = seed(app.hub, project);
      const ids = contactWikis({ cmd: (n, a) => hubCmd(app.hub, n, a), rows: hubRows(app.hub) });
      write("trips/plan", "Trip plan", "Where to, when, and what is booked", FILL, { contact: ids.trusted });
      await windowed(app, OWNERS);

      step("another doc opened: from the top its name never shows on the way; from a scrolled one it is hidden again");
      await goDoc(app, project, "rules", "Rules");
      // Every frame from here on: the bar's name and how much of it is drawn.
      const watch = () => app.run(`(() => { window.__seen = []; const look = () => { const b = document.querySelector('.wk .wk-bar .wk-bn'), s = b && getComputedStyle(b); window.__seen.push([b?.textContent.trim(), !s || s.visibility !== 'visible' ? 0 : Number(s.opacity)]); window.__look = requestAnimationFrame(look); }; look(); return true; })()`);
      const never = async (name) => {
        const seen = (await app.run(`(cancelAnimationFrame(window.__look), window.__seen)`)).filter(([n]) => n === name);
        assert.ok(seen.length > 2, `${name}: watched to the end`);
        assert.deepEqual(seen.filter(([, drawn]) => drawn > 0), [], `${name}: not drawn on any frame`);
      };
      await watch();
      await goDoc(app, project, LONG_SLUG, LONG_TITLE);
      await never(LONG_TITLE);
      assert.equal((await scrollTo(app, 400, true)).name.shown, true);
      await watch();
      await app.run(`(() => { const a = [...document.querySelectorAll('.wk .wk-nav .wk-row')].find((r) => r.querySelector('.wk-rn')?.textContent === 'Rules'); a.click(); return true; })()`);
      await app.until(HEAD("wk-dt", "Rules"), 10_000);
      await settle(app);
      await never("Rules");
      const other = await app.run(BAR);
      assert.deepEqual([other.name.text, other.name.shown, other.scrolled], ["Rules", false, 0], `the new doc at its own top, its name hidden: ${q(other)}`);

      step("a link to a heading deep in another doc: opened there, so the bar says which doc it is");
      await scrollTo(app, 400, true);
      await app.run(`(document.querySelector('.wk .wk-md a.wk-lnk').click(), true)`);
      await app.until(`${HEAD("wk-dt", LONG_TITLE)} && document.activeElement?.dataset.anchor === 'part-9'`, 10_000);
      await app.until(`((m) => m?.scrolled > 400 && m.name?.shown === true)(${BAR})`, 10_000);
      await settle(app);
      const deep = await app.run(BAR);
      assert.ok(deep.name.text === LONG_TITLE && deep.scrolled > 400, `at the heading, not the top: ${q(deep)}`);
      await goDoc(app, project, "rules", "Rules");

      step("History: the doc's name, no On this doc");
      await more(app, "History");
      await app.until(`!!document.querySelector('.wk .wk-hist .wk-rev')`, 10_000);
      await app.run(`document.querySelector('.wk .wk-hist .wk-rev').click()`);
      await app.until(`!!document.querySelector('.wk .wk-hist .wk-old .wk-md')`, 10_000);
      const hist = await assertNames(app, "Rules", "History");
      assert.deepEqual(kinds(hist.top), ["wk-find-open", "wk-edit", "wk-more"]);
      await more(app, "Hide history");

      step("Edit: the doc's name, no actions, no line");
      await app.run(`document.querySelector('.wk .wk-bar .wk-edit').click()`);
      await app.until(`document.querySelector('.wk .wk-edt')?.textContent.trim() === 'Edit doc'`, 10_000);
      const edit = await assertNames(app, "Rules", "Edit", null);
      assert.deepEqual([kinds(edit.top), edit.top.line], [[], null]);
      await cancelEdit(app);
      await settle(app);
      const read = await app.run(BAR);
      assert.deepEqual([read.name.text, read.name.shown, read.head.text], ["Rules", false, "Rules"], `read again, the doc's own heading watched: ${q(read)}`);
      assert.equal((await scrollTo(app, 400, true)).name.shown, true, "and still followed after the editor's went");

      step("New doc: its own name, no actions");
      await app.run(`document.querySelector('.wk .wk-bar .wk-new').click()`);
      await app.until(`document.querySelector('.wk .wk-edt')?.textContent.trim() === 'New doc'`, 10_000);
      await app.run(`(() => { const e = document.querySelector('.wk .wk-ed textarea[name=body]'); e.value = ${q(FILL)}; e.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`);
      assert.deepEqual(kinds((await assertNames(app, "New doc", "New doc", null)).top), []);
      await cancelEdit(app);

      step("a sub-wiki with an overview, then one without: what it holds under its name, the bar its name");
      await goFolder(app, project, "runbooks", "Runbooks");
      const ov = await assertNames(app, "Runbooks", "a sub-wiki with an overview");
      assert.deepEqual([ov.top.line.text, kinds(ov.top)], ["2 docs, 1 sub-wiki", ["wk-find-open", "wk-more"]]);
      assert.equal(await app.run(`document.querySelector('.wk .wk-ov > .wk-dh > .wk-sum')?.textContent`), "What to do when something is down, step by step");
      // Straight from one sub-wiki's screen to another: the same heading element, its name changed.
      await scrollTo(app, 400, true);
      await goFolder(app, project, "guides", "Guides");
      await scrollTo(app, 0, false);
      const bare = await assertNames(app, "Guides", "a sub-wiki with no overview");
      assert.equal(bare.top.line.text, "30 docs");
      await goFolder(app, project, "", "All docs");
      const all = await app.run(BAR);
      assert.deepEqual([all.name.text, all.name.shown, all.line, kinds(all)], ["All docs", false, null, ["wk-find-open"]]);

      step("an archived doc: Unarchive in Edit's place");
      await goDoc(app, project, ARCHIVED, "Old scoring");
      assert.deepEqual(kinds((await assertNames(app, "Old scoring", "an archived doc")).top), ["wk-find-open", "wk-toc-m", "wk-unarch", "wk-more"]);

      step("no doc at the address: nothing in the bar's page part");
      await go(app, { project, screen: { kind: "wiki", slug: "no-such-doc" } }, `!!document.querySelector('.wk .wk-gone')`);
      assert.deepEqual(await app.run(`[!!document.querySelector('.wk .wk-bar .wk-bn'), document.querySelectorAll('.wk .wk-bar .wk-bp button').length]`), [false, 0]);

      step("a contact's doc: as a project's");
      await go(app, { project: null, screen: { kind: "wiki", contact: ids.trusted, slug: "trips/plan" } }, HEAD("wk-dt", "Trip plan"));
      const theirs = await assertNames(app, "Trip plan", "a contact's doc");
      assert.ok(theirs.top.at.text.startsWith("Updated ") && theirs.top.by.text === AUTHOR, q(theirs.top));

      const errors = app.said.filter((m) => m.level === "error").map((m) => m.text.slice(0, 600));
      assert.deepEqual(errors.filter((e) => /REACTIVITY|CLEANUP|Uncaught|TypeError/.test(e)), [], "the page threw nothing");
    } finally {
      await app.close();
    }
  });

  test("the bar's name stands over the doc's words, at every reading width; a doc that scrolls starts where a short one does", async (t) => {
    const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
    try {
      const project = app.world.projects[0];
      seed(app.hub, project);
      // Every size and width is measured before any is failed: one run says all that is off.
      const off = [];
      const within = (px, a, b, what) => void (Math.abs(a - b) <= px || off.push(`${what}: ${a} / ${b}`));
      for (const [width, height] of [[1440, 900], [2048, 1152]]) {
        for (const reading of ["default", "narrow", "wide", "full"]) {
          const where = `${width}x${height}, ${reading}`;
          step(where);
          await windowed(app, { width, height, reading });
          await goDoc(app, project, "guides/guide-1", "Guide 1");
          const short = await app.run(PAGE);
          await goDoc(app, project, "rules", "Rules");
          const long = await app.run(PAGE);
          assert.ok(short.bar === 0 && long.bar > 0, `${where}: one doc scrolls, one does not, else this shows nothing: ${short.bar} / ${long.bar}`);
          within(0.5, short.head, long.head, `${where}: the column starts where it did`);
          const { name } = await scrollTo(app, 400, true);
          const words = await app.run(WORDS);
          assert.ok(words, `${where}: words on screen`);
          const ink = [await inkAt(app, { ...name, left: name.left - 6, right: name.left + 60 }), await inkAt(app, words)];
          console.log(`align | ${where} | boxes ${name.left} ${words.start} | ink ${ink.join(" ")} | off by ${(ink[0] - ink[1]).toFixed(2)} | short ${short.head} long ${long.head} | scrollbar ${long.bar}`);
          within(1, name.left, words.start, `${where}: the name's box over the words'`);
          within(1, ink[0], ink[1], `${where}: the name's ink over the words'`);
        }
      }
      assert.deepEqual(off, []);

      step("the name comes as the heading's last 8px go, not before");
      await windowed(app, { width: 1440, height: 900 });
      await goDoc(app, project, "rules", "Rules");
      const line = await app.run(`(() => { const p = document.querySelector('.wk .wk-pane'); return document.getElementById('wk-dt').getBoundingClientRect().bottom - p.getBoundingClientRect().top - 8; })()`);
      assert.equal((await scrollTo(app, Math.floor(line) - 2, false)).name.shown, false, `a sliver over the line: ${line}`);
      assert.equal((await scrollTo(app, Math.ceil(line) + 2, true)).name.shown, true, `just past it: ${line}`);
      assert.equal((await scrollTo(app, Math.floor(line) - 2, false)).name.shown, false, "and back");

      step("24px under the header: a doc, its History, a sub-wiki with an overview and one without");
      const gaps = {};
      await scrollTo(app, 0, false);
      gaps.doc = (await app.run(PAGE)).gap;
      await more(app, "History");
      await app.until(`!!document.querySelector('.wk .wk-hist .wk-rev')`, 10_000);
      gaps.history = (await app.run(PAGE)).gap;
      await goFolder(app, project, "runbooks", "Runbooks");
      gaps.overview = (await app.run(PAGE)).gap;
      await goFolder(app, project, "guides", "Guides");
      gaps.bare = (await app.run(PAGE)).gap;
      console.log(`gap | ${q(gaps)}`);
      for (const [k, gap] of Object.entries(gaps)) assert.ok(Math.abs(gap - 24) <= 0.5, `${k}: ${gap}`);
    } finally {
      await app.close();
    }
  });

  test("an iPad's Docs icon stands on the words' edge in a narrow bar, a finger's target still; with Back before it nothing moves", async (t) => {
    const app = await openApp({ width: 834, height: 1194, signal: t.signal });
    try {
      const project = app.world.projects[0];
      seed(app.hub, project);
      const DOCS = `(() => { const b = document.querySelector('.wk .wk-bar .wk-pages'), r = b.getBoundingClientRect(), back = document.querySelector('.wk .wk-barl>.wk-back')?.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, margin: getComputedStyle(b).marginInlineStart, back: back ? back.right : null, hit: document.elementFromPoint(r.left + 2, (r.top + r.bottom) / 2)?.closest('button') === b }; })()`;
      for (const [width, height] of [[834, 1194], [688, 1032]]) {
        await windowed(app, { width, height, finger: true });
        await goDoc(app, project, "rules", "Rules");
        const d = await app.run(DOCS);
        const ink = [await inkAt(app, d), await inkAt(app, await app.run(WORDS))];
        console.log(`docs | ${width}x${height} | ink ${ink.join(" ")} | off by ${(ink[0] - ink[1]).toFixed(2)} | target ${d.right - d.left}x${d.bottom - d.top}`);
        assert.ok(Math.abs(ink[0] - ink[1]) <= 1, `${width}: the icon's ink on the words' edge: ${ink.join(" / ")}`);
        assert.ok(d.right - d.left >= 44 && d.bottom - d.top >= 44 && d.hit, `${width}: a whole target, its edge pressed too: ${q(d)}`);
      }
      step("the sidebar folded away: Back is first, Docs after it as it was");
      await app.run(`(localStorage.setItem('pill.sidebar.collapsed.v1', '1'), true)`);
      await windowed(app, { width: 834, height: 1194, finger: true });
      await goDoc(app, project, "rules", "Rules");
      const seen = await app.run(`({ back: !!document.querySelector('.wk .wk-barl>.wk-back'), docs: !!document.querySelector('.wk .wk-bar .wk-pages'), pane: document.querySelector('.main.wk').dataset.pane })`);
      console.log(`folded | ${q(seen)}`);
      if (seen.docs) {
        const d = await app.run(DOCS);
        assert.ok(seen.back && d.margin === "0px" && Math.abs(d.left - d.back - 8) <= 0.5, `Docs 8px after Back, not moved: ${q(d)}`);
      } else assert.ok(seen.back && Number(seen.pane) >= 720, `the list is beside the doc here: ${q(seen)}`);
      // Narrow and folded at once: Split View's width.
      await windowed(app, { width: 688, height: 1032, finger: true });
      await goDoc(app, project, "rules", "Rules");
      const n = await app.run(DOCS);
      console.log(`folded 688 | ${q(n)}`);
      assert.ok(n.back !== null && n.margin === "0px" && Math.abs(n.left - n.back - 8) <= 0.5, `688: Docs 8px after Back, not moved: ${q(n)}`);
    } finally {
      await app.close();
    }
  });

  test("a pane under 480px has Edit first in More; a very long writer is cut in place, the time whole", async (t) => {
    const app = await openApp({ width: 688, height: 1032, signal: t.signal });
    try {
      const project = app.world.projects[0];
      const { member } = seed(app.hub, project);
      step("iPad Split View: Edit under More");
      await windowed(app, { width: 688, height: 1032, finger: true });
      await goDoc(app, project, "rules", "Rules");
      assert.equal(await app.run(`!!document.querySelector('.wk .wk-bar .wk-edit')`), false);
      assert.equal((await more(app, "Edit"))[0], "Edit", "the first of its items");
      await app.until(`document.querySelector('.wk .wk-edt')?.textContent.trim() === 'Edit doc'`, 10_000);
      await cancelEdit(app);
      await goDoc(app, project, ARCHIVED, "Old scoring");
      assert.equal(await app.run(`!!document.querySelector('.wk .wk-bar .wk-unarch')`), false);
      const names = await more(app);
      assert.ok(!names.includes("Edit") && names.includes("Unarchive"), q(names));

      step("iPad portrait: a very long writer");
      rename(app.hub, member, LONG_AUTHOR);
      await windowed(app, { width: 834, height: 1194, finger: true });
      await goDoc(app, project, "rules", "Rules");
      await app.until(`document.querySelector('.wk .wk-dmw')?.textContent === ${q(LONG_AUTHOR)}`, 10_000);
      const m = await app.run(BAR);
      assert.ok(m.by.cut && m.by.title === LONG_AUTHOR, `cut with an ellipsis, whole under the pointer ${q(m)}`);
      assert.ok(!m.at.cut && m.at.right <= m.by.left + 0.5, `the time whole before it ${q(m)}`);
      assert.equal(m.line.bottom - m.line.top < 24, true, `on one line ${q(m)}`);
      assert.deepEqual(m.sideways.map((n) => n > 0), [false, false], `nothing off the side ${q(m)}`);
      assert.ok((await more(app)).includes("History") && kinds(m).includes("wk-edit"), "Edit is in the bar here");
    } finally {
      await app.close();
    }
  });

  test("the phone's bar is as it was: the name always there; when and who by are in About this doc", async (t) => {
    const app = await openApp({ width: 390, height: 844, signal: t.signal });
    try {
      const project = app.world.projects[0];
      seed(app.hub, project);
      await windowed(app, { width: 390, height: 844, finger: true, mobile: true });
      await goDoc(app, project, "rules", "Rules");
      const NAME = `(() => { const e = document.querySelector('.wk .wk-bar .wk-pushn'); return [e.textContent.trim(), e.scrollWidth <= e.clientWidth, getComputedStyle(e).visibility]; })()`;
      for (const y of [0, 400]) {
        await app.run(`(document.querySelector('.wk .wk-pane').scrollTop = ${y}, true)`);
        await settle(app);
        assert.deepEqual(await app.run(NAME), ["Rules", true, "visible"], `scrolled ${y}`);
      }
      assert.equal(await app.run(`document.querySelectorAll('.wk .wk-dm, .wk .wk-bn').length`), 0, "said once, in About");
      const rows = await app.run(`[...document.querySelectorAll('.wk .wk-about dl > div')].map((d) => { const v = d.querySelector('dd'); return [d.querySelector('dt').textContent, v.textContent, v.scrollWidth <= v.clientWidth, d.querySelector('dt').getBoundingClientRect().height]; })`);
      assert.deepEqual(rows.map(([k]) => k), ["Place", "Updated", "Updated by", "Pinned"]);
      assert.deepEqual(rows[2].slice(0, 3), ["Updated by", AUTHOR, true], "who by, whole");
      assert.equal(rows[2][3], rows[0][3], `its label on one line, however long the name: ${q(rows)}`);
      // A sub-wiki's screen: its summary alone in the header, and no header where it has none.
      await go(app, { project, screen: { kind: "wiki", folder: "runbooks" } }, `!!document.querySelector('.wk .wk-ov > .wk-dh > .wk-sum')`);
      assert.equal(await app.run(`document.querySelectorAll('.wk .wk-ov > .wk-dh > *').length`), 1);
      await go(app, { project, screen: { kind: "wiki", folder: "guides" } }, `document.querySelectorAll('.wk .wk-ov .wk-sr').length === 30`);
      assert.equal(await app.run(`!!document.querySelector('.wk .wk-ov > .wk-dh')`), false);
    } finally {
      await app.close();
    }
  });
} else {
  const FRAMES = [
    { file: "desktop-1440x900", width: 1440, height: 900, scrolled: true },
    { file: "desktop-2048x1152", width: 2048, height: 1152, scrolled: true },
    { file: "ipad-1376x1032-sidebar404", width: 1376, height: 1032, sidebar: 404, finger: true, scrolled: true, states: true },
    { file: "ipad-1194x834", width: 1194, height: 834, finger: true, scrolled: true },
    { file: "ipad-834x1194", width: 834, height: 1194, finger: true, scrolled: true },
    { file: "ipad-split-688x1032", width: 688, height: 1032, finger: true, more: true, long: true },
    { file: "phone-390x844", width: 390, height: 844, finger: true, mobile: true, about: true },
  ];
  for (const f of FRAMES) {
    test(`pictures: ${f.file}`, async (t) => {
      const app = await openApp({ width: f.width, height: f.height, hover: !f.finger, realistic: true, scale: f.width > 1500 ? 1 : 2, signal: t.signal });
      try {
        const project = app.world.projects[0];
        seed(app.hub, project);
        for (const mode of ["ink", "paper"]) {
          const shot = async (state) => {
            await settle(app);
            await app.shot(join(SHOTS, `${f.file}-${state}-${mode === "ink" ? "dark" : "light"}.png`));
          };
          await windowed(app, f, mode);
          await goDoc(app, project, "rules", "Rules");
          await shot("rules-top");
          if (f.scrolled) {
            await scrollTo(app, 400, true);
            await shot("rules-scrolled");
          }
          if (f.more) {
            await app.run(`document.querySelector('.wk .wk-bar .wk-more').click()`);
            await app.until(`document.querySelectorAll('.u-menu .u-menu-i').length > 0`, 10_000);
            await shot("rules-more");
          }
          if (f.long) {
            await goDoc(app, project, LONG_SLUG, LONG_TITLE);
            await scrollTo(app, 400, true);
            await shot("long-title-scrolled");
          }
          if (f.about) {
            await app.run(`(() => { const p = document.querySelector('.wk .wk-pane'); p.scrollTop = p.scrollHeight; return true; })()`);
            await shot("rules-about");
          }
          if (f.states) {
            await go(app, { project, screen: { kind: "wiki" } }, `[...document.querySelectorAll('.wk .wk-nav .wk-rn')].some((e) => e.textContent === 'Environments')`);
            await app.run(`([...document.querySelectorAll('.wk .wk-nav .wk-row')].find((r) => r.querySelector('.wk-rn')?.textContent === 'Environments').click(), true)`);
            await app.until(`${HEAD("wk-dt", "Environments")} && !!document.querySelector('.wk .wk-note')`, 10_000);
            await shot("environments-stale");
            await goDoc(app, project, NESTED, "Restore a backup");
            await shot("nested-doc");
            await goFolder(app, project, "runbooks", "Runbooks");
            await shot("sub-wiki-overview");
            await goDoc(app, project, "rules", "Rules");
            await more(app, "History");
            await app.until(`!!document.querySelector('.wk .wk-hist .wk-rev')`, 10_000);
            await shot("history");
            await more(app, "Hide history");
            await app.run(`document.querySelector('.wk .wk-bar .wk-edit').click()`);
            await app.until(`!!document.querySelector('.wk .wk-edt')`, 10_000);
            await shot("edit");
            await cancelEdit(app);
          }
        }
      } finally {
        await app.close();
      }
    });
  }
}
