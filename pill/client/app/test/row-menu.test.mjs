// A thread row's one action on hover or focus, its `···` menu, and Don't auto settle (owner, 2026-12-20: "Replace hover
// menu with ellipsis menu. Also if auto settle is turned on, add an option called Don't auto settle for a particular
// discussion").
//
// With a mouse, a row shows its `···` and Settle (✓, at the row's end) on hover (owner, 2026-12-22: "Sidebar ellipsis
// menu needs the settle and drag to settle back please. The side pane icon can go into the ellipsis menu"), never over
// its title and never a split button; its menu holds Open in split pane first (where two panes fit and another thread
// is on screen), Settle, Snooze (a submenu of the presets), Pin or Unpin, Don't auto settle (only while the workspace
// auto-settles, a tick while it is on), Rename, Select and Copy ID; a settled row shows its `···` alone, Restore, Rename
// and Copy ID in it. The thread's own More
// offers Don't auto settle too, and a swiped row's sheet under a finger. Each toggle reaches the hub
// (`thread.set_auto_settle`) and says so in a toast.
//
// CHROME=… node --test test/row-menu.test.mjs (a release pill-hub built: target/release/pill-hub)

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const madeId = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? out?.result?.row?.id ?? out?.row?.id ?? null;
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (what) => console.log(`step: ${what}`);
const waitFor = async (what, ok, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`not in time: ${what}`);
    await sleep(100);
  }
};

const DONT = "Don\u2019t auto settle";
// A year: on, but no seeded thread is quiet that long, so nothing is settled under the test.
const YEAR = 365 * 86_400_000;
const LIST = ".col section[aria-label=Discussions]";
const liOf = (id) => `document.querySelector(${J(LIST)} + ' li.trw[data-thread-id="${id}"]')`;
const MENU = ".rmn:popover-open";
/** The open row menu's items: words, and a checkbox item's state. */
const items = `[...document.querySelectorAll(${J(`${MENU} .mi`)})].map((m) => ({ t: m.querySelector(':scope > span')?.textContent.trim() || m.textContent.trim(), checked: m.getAttribute('aria-checked'), tick: !!m.querySelector('.chk-i svg') }))`;
const box = (app, el) => app.run(`(() => { const r = (${el}).getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
const thread = (app, id) => rows(app.hub, "thread").find((t) => t.id === id);
const toastSaid = (words) => `[...document.querySelectorAll('.u-toast-item:not([data-leaving]) .u-toast-t')].some((t) => t.textContent === ${J(words)})`;

function seed(app, name, n) {
  const project = madeId(cmd(app.hub, "project.create", { name }));
  assert.ok(project, "a project made");
  const ids = Array.from({ length: n }, (_, i) => madeId(cmd(app.hub, "thread.create", { project, title: `${name} ${i + 1}`, harness: "claude-code" })));
  return { project, ids };
}

async function openRowMenu(app, li) {
  await app.run(`(${li}).querySelector('.ra .row-more').click()`);
  await app.until(`!!document.querySelector(${J(MENU)})`, 5000);
}
async function choose(app, label) {
  await app.until(`[...document.querySelectorAll(${J(`${MENU} .mi`)})].some((m) => (m.querySelector(':scope > span')?.textContent.trim() || m.textContent.trim()) === ${J(label)})`, 5000);
  await app.run(`[...document.querySelectorAll(${J(`${MENU} .mi`)})].find((m) => (m.querySelector(':scope > span')?.textContent.trim() || m.textContent.trim()) === ${J(label)}).click()`);
}
/** The menu a choice was made in, shut by the choice alone: no Escape, its trigger no longer said to be open. */
async function shutByChoice(app, trigger) {
  await app.until(`!document.querySelector('[data-slot=menu-content]:popover-open') && (${trigger})?.getAttribute('aria-expanded') !== 'true'`, 5000);
}
async function closeMenus(app) {
  for (let i = 0; i < 3 && (await app.run(`!!document.querySelector('[data-slot=menu-content]:popover-open')`)); i++) {
    await app.run(`document.querySelector('[data-slot=menu-content]:popover-open')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await sleep(150);
  }
}

test("desktop: one `···` on hover, its menu, Don't auto settle while the workspace auto-settles, and the thread's More", async (t) => {
  const app = await openApp({ hover: true, signal: t.signal });
  try {
    cmd(app.hub, "workspace.set_auto_settle", { after_ms: null });
    const { project, ids } = seed(app, "Row menu", 3);
    const [a, b, c] = ids;
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
    await app.until(`!!${liOf(a)} && !!${liOf(b)} && !!${liOf(c)}`, 20_000);

    step("hovered, a row shows its `···` and Settle, at its end, clear of its title; no split button");
    const r = await box(app, liOf(a));
    await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: r.x + 24, y: r.y + Math.min(r.h, 32) / 2, button: "none" });
    const hover = await app.until(`(() => { const l = ${liOf(a)}; const shown = [...l.querySelectorAll(':scope > .ra button')].filter((x) => x.checkVisibility()); if (!shown.length) return null; const ra = l.querySelector(':scope > .ra').getBoundingClientRect(); const one = l.querySelector('.row .one'); const range = document.createRange(); range.selectNodeContents(one); const words = range.getBoundingClientRect(); return { shown: shown.map((x) => x.getAttribute('aria-label')), w: Math.round(ra.width), raLeft: Math.round(ra.left), wordsRight: Math.round(words.right), liRight: Math.round(l.getBoundingClientRect().right), raRight: Math.round(ra.right) }; })()`, 5000);
    assert.deepEqual(hover.shown, [`More actions for Row menu 1`, `Settle Row menu 1`], J(hover));
    assert.ok(hover.w <= 76, `compact: ${J(hover)}`);
    assert.equal(await app.run(`${liOf(a)}.querySelectorAll('.ra .sp-row').length`), 0, "no split button on the row");
    // Settle at the row's outer end, the `···` before it; a press on either never starts the row's own drag.
    const order = await app.run(`(() => { const l = ${liOf(a)}; const m = l.querySelector(':scope > .ra > .row-more').getBoundingClientRect(); const t = l.querySelector(':scope > .ra > .stl').getBoundingClientRect(); return { mRight: Math.round(m.right), tLeft: Math.round(t.left) }; })()`);
    assert.ok(order.mRight <= order.tLeft + 0.5, `the \`···\` before Settle, side by side: ${J(order)}`);
    assert.ok(hover.wordsRight <= hover.raLeft + 1, `the title is never under it: ${J(hover)}`);
    assert.ok(hover.liRight - hover.raRight >= 4, `kept off the row's edge: ${J(hover)}`);
    // A fine pointer: the `···`'s face alone, no wider target (that is a coarse pointer's: the test below).
    assert.notEqual(await app.run(`getComputedStyle(${liOf(a)}.querySelector(':scope > .ra > .row-more'), '::before').position`), "absolute", "no 44px target under a fine pointer");
    assert.notEqual(await app.run(`getComputedStyle(${liOf(a)}.querySelector(':scope > .ra > .stl'), '::before').position`), "absolute", "nor Settle's");

    step("the row and its actions are one surface: over the row, over Settle and over the `···`; the one pointed at a step up");
    /** The row's fill, whether the actions' plate fades into that same tone, and each action's own face. */
    const surface = () => app.run(`(() => { const l = ${liOf(a)}; const cs = (e) => getComputedStyle(e); const row = cs(l.querySelector(':scope > .row')).backgroundColor; return { row, same: cs(l.querySelector(':scope > .ra')).backgroundImage.includes(row), more: cs(l.querySelector(':scope > .ra > .row-more')).backgroundColor, stl: cs(l.querySelector(':scope > .ra > .stl')).backgroundColor }; })()`);
    const CLEAR = "rgba(0, 0, 0, 0)";
    const over = async (sel) => {
      const t = await box(app, `${liOf(a)}.querySelector(${J(sel)})`);
      await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: t.x + t.w / 2, y: t.y + t.h / 2, button: "none" });
      await app.until(`${liOf(a)}.querySelector(${J(sel)}).matches(':hover')`, 3000);
      return surface();
    };
    const rest = await surface();
    assert.ok(rest.row !== CLEAR && rest.same && rest.more === CLEAR && rest.stl === CLEAR, J(rest));
    const onSettle = await over(":scope > .ra > .stl");
    assert.ok(onSettle.row === rest.row && onSettle.same, `the row keeps its fill under Settle: ${J(onSettle)}`);
    assert.ok(![CLEAR, rest.row].includes(onSettle.stl) && onSettle.more === CLEAR, `Settle's own face shows: ${J(onSettle)}`);
    const onMore = await over(":scope > .ra > .row-more");
    assert.ok(onMore.row === rest.row && onMore.more === onSettle.stl && onMore.stl === CLEAR, `and the \`···\`'s: ${J(onMore)}`);

    step("auto-settle off: Settle, Snooze, Pin, Rename, Select, Copy ID, and no Don't auto settle");
    await openRowMenu(app, liOf(a));
    assert.deepEqual((await app.run(items)).map((x) => x.t), ["Settle", "Snooze", "Pin", "Rename", "Select", "Copy ID"]);
    const open = await surface();
    assert.ok(open.row === rest.row && open.same && open.more === onMore.more, `its menu open, the row stays filled and the \`···\` pressed: ${J(open)}`);
    const rhythm = await app.run(`[...document.querySelectorAll(${J(`${MENU} .mi`)})].map((m) => { const r = m.getBoundingClientRect(); const w = document.createRange(); w.selectNodeContents(m.querySelector(':scope > span') ?? m); const t = w.getBoundingClientRect(); return { h: Math.round(r.height), off: Math.round(t.top + t.height / 2 - r.top - r.height / 2) }; })`);
    assert.ok(rhythm.every((x) => x.h === rhythm[0].h && Math.abs(x.off) <= 1), `every row as tall, its words on its middle: ${J(rhythm)}`);
    await closeMenus(app);

    step("auto-settle on: Don't auto settle offered, unticked; toggled on, the hub keeps it out, said in a toast");
    cmd(app.hub, "workspace.set_auto_settle", { after_ms: YEAR });
    for (const end = Date.now() + 10_000; Date.now() < end; await sleep(300)) {
      await openRowMenu(app, liOf(a));
      if ((await app.run(items)).some((x) => x.t === DONT)) break;
      await closeMenus(app);
    }
    let shown = await app.run(items);
    assert.deepEqual(shown.map((x) => x.t), ["Settle", "Snooze", "Pin", DONT, "Rename", "Select", "Copy ID"]);
    assert.deepEqual(shown.find((x) => x.t === DONT), { t: DONT, checked: "false", tick: false });
    await choose(app, DONT);
    await shutByChoice(app, `${liOf(a)}.querySelector('.ra .row-more')`);
    await waitFor("kept out on the hub", () => thread(app, a)?.no_auto_settle === true);
    await app.until(toastSaid("Won\u2019t auto settle"), 5000);
    await openRowMenu(app, liOf(a));
    await app.until(`(${items}).some((x) => x.t === ${J(DONT)} && x.checked === 'true' && x.tick)`, 5000);
    await closeMenus(app);

    step("reloaded with no copy on the device (a catch-up in parts, its thread rows cut to SLIM_THREAD): ticked while still cut");
    // The device's copy (IndexedDB) would give the row back whole: cleared, the row comes only as the catch-up cuts it.
    // The tick is read first and the copy asked after (`digest().slim`) whether it still holds the row cut: a row once
    // filled whole is never cut again, so a tick read from a cut row is one `no_auto_settle` came in (#39895 R1). Were it
    // missing from SLIM_THREAD, the tick would show only once the idle fill (every 2s) made the row whole: never while cut.
    // Seen whole by the time it was read (a slow machine, the fill first), it is reloaded and read again.
    let seen = null;
    for (let tries = 1; tries <= 3 && !seen?.cut; tries++) {
      await app.send("Page.navigate", { url: "about:blank" });
      await app.send("Storage.clearDataForOrigin", { origin: `http://127.0.0.1:${app.port}`, storageTypes: "indexeddb" });
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/` });
      await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col, .main')`, 30_000);
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
      await app.until(`!!${liOf(a)}`, 20_000);
      await openRowMenu(app, liOf(a));
      const ticked = await app.until(`(${items}).some((x) => x.t === ${J(DONT)} && x.checked === 'true' && x.tick)`, 10_000).catch(async (e) => {
        throw new Error(`${e.message}: after a reload the menu says ${J(await app.run(items))}`);
      });
      const slim = await app.run(`__pill.the().digest().then((d) => d.slim)`);
      seen = { ticked, cut: slim.includes(a), tries };
      await closeMenus(app);
    }
    assert.ok(seen?.cut, `ticked while the row was still cut to SLIM_THREAD: ${J(seen)}`);
    await openRowMenu(app, liOf(a));

    step("toggled off: let settle again, said in a toast");
    await choose(app, DONT);
    await shutByChoice(app, `${liOf(a)}.querySelector('.ra .row-more')`);
    await waitFor("let settle again on the hub", () => thread(app, a)?.no_auto_settle !== true);
    await app.until(toastSaid("Auto settle restored"), 5000);

    step("Snooze: its presets in a submenu, each with its time; a pick snoozes the row");
    await openRowMenu(app, liOf(b));
    await app.run(`document.querySelector(${J(`${MENU} .rmn-sub`)}).click()`);
    await app.until(`[...document.querySelectorAll('.snz:popover-open .mi')].some((m) => m.firstElementChild?.textContent === '1 hour' && /\\d/.test(m.querySelector('.mt')?.textContent ?? ''))`, 5000);
    await app.run(`[...document.querySelectorAll('.snz:popover-open .mi')].find((m) => m.firstElementChild?.textContent === '1 hour').click()`);
    await waitFor("snoozed", () => Number(thread(app, b)?.snoozed_until ?? 0) > Date.now());

    step("Unsnooze from the snoozed row's menu: first in Snooze's submenu, with when it would wake");
    const snoozedLi = `document.querySelector('.col .tfl[aria-label=Snoozed] li.trw[data-row-id="${b}"]')`;
    await app.until(`(() => { const f = document.querySelector('.col .tfl[aria-label=Snoozed] .fh'); if (f && f.getAttribute('aria-expanded') !== 'true') f.click(); return !!${snoozedLi}; })()`, 20_000);
    await openRowMenu(app, snoozedLi);
    await app.run(`document.querySelector(${J(`${MENU} .rmn-sub`)}).click()`);
    await app.until(`(() => { const m = document.querySelector('.snz:popover-open .mi'); return !!m && m.firstElementChild?.textContent === 'Unsnooze' && /\\d/.test(m.querySelector('.mt')?.textContent ?? ''); })()`, 5000);
    await app.run(`document.querySelector('.snz:popover-open .mi').click()`);
    await waitFor("woken from its menu", () => !(Number(thread(app, b)?.snoozed_until ?? 0) > Date.now()));
    await app.until(`!!${liOf(b)}`, 20_000);

    step("Pin from the menu; then the menu says Unpin");
    await app.until(`!!${liOf(c)}`, 10_000);
    await openRowMenu(app, liOf(c));
    await choose(app, "Pin");
    await waitFor("pinned", () => thread(app, c)?.pinned === true);
    await closeMenus(app);
    await openRowMenu(app, liOf(c));
    await app.until(`(${items}).some((x) => x.t === 'Unpin')`, 5000);
    await choose(app, "Unpin");
    await waitFor("unpinned", () => thread(app, c)?.pinned !== true);

    step("settled: Restore, Rename and Copy ID; Restore brings it back");
    cmd(app.hub, "thread.archive", { thread: c });
    const settledLi = `document.querySelector('.col .tfl[aria-label=Settled] li.trw[data-row-id="${c}"]')`;
    await app.until(`(() => { const f = document.querySelector('.col .tfl[aria-label=Settled] .fh'); if (f && f.getAttribute('aria-expanded') !== 'true') f.click(); return !!${settledLi}; })()`, 20_000);
    const sr = await box(app, settledLi);
    await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: sr.x + 24, y: sr.y + Math.min(sr.h, 32) / 2, button: "none" });
    const settledShown = await app.until(`(() => { const l = ${settledLi}; const shown = [...l.querySelectorAll(':scope > .ra button')].filter((x) => x.checkVisibility()).map((x) => x.getAttribute('aria-label')); return shown.length && shown; })()`, 5000);
    assert.deepEqual(settledShown, [`More actions for Row menu 3`], "a settled row hovered: its `···` alone, Restore in it");
    await openRowMenu(app, settledLi);
    assert.deepEqual((await app.run(items)).map((x) => x.t), ["Restore", "Rename", "Copy ID"]);
    await choose(app, "Restore");
    await waitFor("restored", () => thread(app, c)?.state !== "archived");

    step("the thread's More: Don't auto settle below Pin, ticked once on");
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(a)} } })`);
    await app.until(`!!document.querySelector('.th .thh [aria-label=More]')`, 15_000);
    const more = `[...document.querySelectorAll('[data-slot=menu-content]:popover-open .mi')].map((m) => ({ t: m.querySelector(':scope > span')?.textContent.trim() || m.textContent.trim(), checked: m.getAttribute('aria-checked') }))`;
    await app.run(`document.querySelector('.th .thh [aria-label=More]').click()`);
    const head = await app.until(`(() => { const l = ${more}; return l.length && l; })()`, 5000);
    const at = head.findIndex((x) => x.t === DONT);
    assert.ok(at > 0 && head[at - 1].t === "Pin", `below Pin: ${J(head.map((x) => x.t))}`);
    assert.equal(head[at].checked, "false");
    await app.run(`[...document.querySelectorAll('[data-slot=menu-content]:popover-open .mi')].find((m) => m.textContent.trim().startsWith(${J(DONT)})).click()`);
    await shutByChoice(app, `document.querySelector('.th .thh [aria-label=More]')`);
    await waitFor("kept out from the thread's More", () => thread(app, a)?.no_auto_settle === true);
    await app.run(`document.querySelector('.th .thh [aria-label=More]').click()`);
    await app.until(`(${more}).some((x) => x.t === ${J(DONT)} && x.checked === 'true')`, 5000);
    await closeMenus(app);

    step("auto-settle off again: Don't auto settle is offered nowhere, and the thread keeps the choice");
    cmd(app.hub, "workspace.set_auto_settle", { after_ms: null });
    for (const end = Date.now() + 10_000; Date.now() < end; await sleep(300)) {
      await app.run(`document.querySelector('.th .thh [aria-label=More]').click()`);
      await app.until(`(${more}).length > 0`, 5000);
      const l = await app.run(more);
      await closeMenus(app);
      if (!l.some((x) => x.t === DONT)) break;
    }
    await app.run(`document.querySelector('.th .thh [aria-label=More]').click()`);
    await app.until(`(${more}).length > 0`, 5000);
    assert.ok(!(await app.run(more)).some((x) => x.t === DONT), "not in the thread's More");
    await closeMenus(app);
    assert.equal(thread(app, a)?.no_auto_settle, true, "the choice is kept for when it is on again");
  } finally {
    await app.close();
  }
});

test("coarse pointer (an iPad's trackpad or a keyboard): the row's `···` takes a finger's 44×44 around its face, within the row", async (t) => {
  // A pointer that hovers but is coarse (Blink's settings, said at launch: CDP's emulated media leaves `pointer` as it
  // is): the `···` is shown on hover, and `(pointer: coarse)` widens what it takes.
  const app = await openApp({ width: 834, height: 1194, chrome: ["--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=2,availablePointerTypes=2"], signal: t.signal });
  try {
    await app.until(`matchMedia('(pointer: coarse)').matches && matchMedia('(hover: hover)').matches`, 5000);
    const { project, ids } = seed(app, "Coarse menu", 2);
    const [a] = ids;
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
    await app.until(`!!${liOf(a)}`, 20_000);
    const r = await box(app, liOf(a));
    await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: r.x + 24, y: r.y + Math.min(r.h, 32) / 2, button: "none" });
    await app.until(`!!${liOf(a)}.querySelector(':scope > .ra > .row-more')?.checkVisibility()`, 5000);

    step("its hit area: the face and its ::before, 44×44 or more, kept inside the row, and every corner of it takes a press");
    const hit = await app.run(`(() => {
      const li = ${liOf(a)};
      const b = li.querySelector(':scope > .ra > .row-more');
      const f = b.getBoundingClientRect();
      const cs = getComputedStyle(b, '::before');
      const px = (v) => parseFloat(v) || 0;
      const rtl = getComputedStyle(b).direction === 'rtl';
      // Physical insets, as drawn: negative ones reach past the face.
      const ins = { top: px(cs.top), bottom: px(cs.bottom), left: px(cs.left), right: px(cs.right) };
      const area = { left: Math.min(f.left, f.left + ins.left), right: Math.max(f.right, f.right - ins.right), top: Math.min(f.top, f.top + ins.top), bottom: Math.max(f.bottom, f.bottom - ins.bottom) };
      const row = li.getBoundingClientRect();
      const at = (x, y) => { const e = document.elementFromPoint(x, y); return !!e && (e === b || b.contains(e)); };
      const corners = [[area.left + 1, area.top + 1], [area.right - 1, area.top + 1], [area.left + 1, area.bottom - 1], [area.right - 1, area.bottom - 1]];
      return { content: cs.content, position: cs.position, face: { w: Math.round(f.width), h: Math.round(f.height) }, w: Math.round(area.right - area.left), h: Math.round(area.bottom - area.top), inRow: area.right <= row.right + 0.5 && area.left >= row.left - 0.5, corners: corners.map(([x, y]) => at(x, y)), rtl };
    })()`);
    assert.equal(hit.position, "absolute", `its ::before is drawn: ${J(hit)}`);
    assert.ok(hit.w >= 44 && hit.h >= 44, `a 44×44 target: ${J(hit)}`);
    assert.ok(hit.inRow, `never past the row's own edge: ${J(hit)}`);
    assert.deepEqual(hit.corners, [true, true, true, true], `each corner of it is the \`···\`'s: ${J(hit)}`);

    step("beside it Settle takes its own 44×44, the two never over each other, left to right and right to left");
    for (const dir of ["ltr", "rtl"]) {
      await app.run(`(document.documentElement.dir = ${J(dir)}, true)`);
      await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 4, y: 4, button: "none" });
      await sleep(100);
      const rr = await box(app, liOf(a));
      await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: rr.x + rr.w / 2, y: rr.y + Math.min(rr.h, 32) / 2, button: "none" });
      await app.until(`!!${liOf(a)}.querySelector(':scope > .ra > .stl')?.checkVisibility()`, 5000);
      const pair = await app.run(`(() => {
        const li = ${liOf(a)};
        const px = (v) => parseFloat(v) || 0;
        const areaOf = (b) => { const f = b.getBoundingClientRect(); const cs = getComputedStyle(b, '::before'); return { left: Math.min(f.left, f.left + px(cs.left)), right: Math.max(f.right, f.right - px(cs.right)), top: Math.min(f.top, f.top + px(cs.top)), bottom: Math.max(f.bottom, f.bottom - px(cs.bottom)), position: cs.position }; };
        const m = li.querySelector(':scope > .ra > .row-more'), t = li.querySelector(':scope > .ra > .stl');
        const am = areaOf(m), at = areaOf(t);
        const row = li.getBoundingClientRect();
        const owns = (b, x, y) => { const e = document.elementFromPoint(x, y); return !!e && (e === b || b.contains(e)); };
        const mid = (a) => (a.top + a.bottom) / 2;
        return { dir: getComputedStyle(li).direction, m: { w: Math.round(am.right - am.left), h: Math.round(am.bottom - am.top), pos: am.position }, t: { w: Math.round(at.right - at.left), h: Math.round(at.bottom - at.top), pos: at.position }, overlap: Math.round(Math.max(0, Math.min(am.right, at.right) - Math.max(am.left, at.left))), inRow: Math.max(am.right, at.right) <= row.right + 0.5 && Math.min(am.left, at.left) >= row.left - 0.5, settleOuter: ${J(dir)} === 'rtl' ? at.left < am.left : at.right > am.right, edges: [owns(m, am.left + 1, mid(am)), owns(m, am.right - 1, mid(am)), owns(t, at.left + 1, mid(at)), owns(t, at.right - 1, mid(at))] };
      })()`);
      assert.equal(pair.dir, dir, J(pair));
      assert.ok(pair.m.pos === "absolute" && pair.t.pos === "absolute", `both drawn: ${J(pair)}`);
      assert.ok(pair.m.w >= 44 && pair.m.h >= 44 && pair.t.w >= 44 && pair.t.h >= 44, `two 44×44 targets: ${J(pair)}`);
      assert.equal(pair.overlap, 0, `never over each other: ${J(pair)}`);
      assert.ok(pair.inRow, `never past the row's own edge: ${J(pair)}`);
      assert.ok(pair.settleOuter, `Settle at the row's outer end: ${J(pair)}`);
      assert.deepEqual(pair.edges, [true, true, true, true], `each edge of each is its own: ${J(pair)}`);
    }
    await app.run(`(document.documentElement.dir = 'ltr', true)`);
  } finally {
    await app.close();
  }
});

test("desktop: Open in split pane is first in a row's `···` menu while another thread is on screen, and opens it beside", async (t) => {
  const app = await openApp({ hover: true, signal: t.signal });
  try {
    const { project, ids } = seed(app, "Split menu", 3);
    const [a, b] = ids;
    await app.until(`!!globalThis.__pill?.split`, 10_000);
    step("off a thread's screen (the list alone): not offered");
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
    await app.until(`!!${liOf(b)}`, 20_000);
    await openRowMenu(app, liOf(b));
    assert.ok(!(await app.run(items)).some((x) => x.t === "Open in split pane"), "no thread on screen: none to open beside");
    await closeMenus(app);

    step("a thread on screen: another row's menu offers it first, Settle right below; its own row's never");
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(a)} } })`);
    await app.until(`location.hash.includes(${J(a)}) && !!document.querySelector('.app.r27>.th.pane .thh')`, 20_000);
    const rowAny = (id) => `document.querySelector('.col li.trw[data-row-id="${id}"]')`;
    await app.until(`!!${rowAny(b)}?.querySelector('.ra .row-more')`, 10_000);
    await openRowMenu(app, rowAny(b));
    const list = (await app.run(items)).map((x) => x.t);
    assert.deepEqual(list.slice(0, 2), ["Open in split pane", "Settle"], J(list));
    await closeMenus(app);
    await openRowMenu(app, rowAny(a));
    const own = (await app.run(items)).map((x) => x.t);
    assert.ok(!own.includes("Open in split pane") && own[0] === "Settle", `the thread on screen: ${J(own)}`);
    await closeMenus(app);

    step("chosen: the thread opens in the second pane, the menu shut, nothing settled");
    await openRowMenu(app, rowAny(b));
    await choose(app, "Open in split pane");
    await app.until(`document.querySelector('.app.r27').classList.contains('sp-on') && document.querySelector('.app.r27>.th.pane[data-split-role=secondary] .th-title-tx')?.textContent === 'Split menu 2'`, 15_000);
    await app.until(`!document.querySelector(${J(MENU)})`, 5000);
    assert.notEqual(thread(app, b)?.state, "archived", "nothing settled");

    step("settled: never offered (its menu is Restore, Rename and Copy ID)");
    await app.run(`(__pill.split.close(), true)`);
    cmd(app.hub, "thread.archive", { thread: ids[2] });
    const settledLi = `document.querySelector('.col .tfl[aria-label=Settled] li.trw[data-row-id="${ids[2]}"]')`;
    await app.until(`(() => { const f = document.querySelector('.col .tfl[aria-label=Settled] .fh'); if (f && f.getAttribute('aria-expanded') !== 'true') f.click(); return !!${settledLi}; })()`, 20_000);
    await openRowMenu(app, settledLi);
    assert.deepEqual((await app.run(items)).map((x) => x.t), ["Restore", "Rename", "Copy ID"]);
  } finally {
    await app.close();
  }
});

test("touch: a swiped row's sheet offers Don't auto settle while the workspace auto-settles, ticked once on", async (t) => {
  const app = await openApp({ width: 390, height: 844, signal: t.signal });
  try {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
    cmd(app.hub, "workspace.set_auto_settle", { after_ms: YEAR });
    const { project, ids } = seed(app, "Sheet menu", 2);
    const [a] = ids;
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
    await app.until(`!!${liOf(a)}`, 20_000);
    const touch = (type, x, y) => app.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }] });
    const swipe = async () => {
      const r = await box(app, liOf(a));
      const x = r.x + r.w - 24;
      const y = r.y + r.h / 2;
      await touch("touchStart", x, y);
      for (let i = 1; i <= 10; i++) {
        await touch("touchMove", x - 15 * i, y);
        await sleep(16);
      }
      await touch("touchEnd");
      await app.until(`${liOf(a)}?.dataset.sw === 'open'`, 5000);
      await sleep(350);
    };

    step("swiped: More and Settle alone, never the row's `···`");
    await swipe();
    const tray = await app.run(`[...${liOf(a)}.querySelectorAll(':scope > .ra button')].filter((b) => b.checkVisibility()).map((b) => b.getAttribute('aria-label'))`);
    assert.deepEqual(tray, ["More actions for Sheet menu 1", "Settle Sheet menu 1"]);

    step("More's sheet: Don't auto settle, unticked; a tap keeps it out on the hub and says so");
    await app.run(`${liOf(a)}.querySelector('.ra .sw-more').click()`);
    await app.until(`!!document.querySelector('.sw-sheet .sws-nas')`, 5000);
    const row = await app.run(`(() => { const b = document.querySelector('.sw-sheet .sws-nas'); return { t: b.querySelector('.u-menu-l').textContent, pressed: b.getAttribute('aria-pressed'), tick: !!b.querySelector('.sws-on'), h: Math.round(b.getBoundingClientRect().height) }; })()`);
    // A toggle in a dialog's list of buttons, said as pressed or not (the sheet is no `role=menu`).
    assert.deepEqual(row, { t: DONT, pressed: "false", tick: false, h: 48 });
    await app.run(`document.querySelector('.sw-sheet .sws-nas').click()`);
    await waitFor("kept out from the sheet", () => thread(app, a)?.no_auto_settle === true);
    await app.until(`!document.querySelector('.sw-sheet') && !document.querySelector('li[data-sw]')`, 5000);
    await app.until(toastSaid("Won\u2019t auto settle"), 5000);

    step("swiped again: the sheet shows it ticked");
    await swipe();
    await app.run(`${liOf(a)}.querySelector('.ra .sw-more').click()`);
    await app.until(`document.querySelector('.sw-sheet .sws-nas')?.getAttribute('aria-pressed') === 'true' && !!document.querySelector('.sw-sheet .sws-nas .sws-on')`, 5000);
  } finally {
    await app.close();
  }
});
