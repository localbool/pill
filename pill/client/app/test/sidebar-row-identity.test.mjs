// Opening another thread while one is open keeps every sidebar thread row where it is: each `li.trw` is the same DOM
// node before and after, never taken out of the page and put back, and the list is never empty for a moment. Only the
// current row's mark (`aria-current`) moves. A full redraw of the list blanked it for a frame, dropped what a row held
// (a hover, a press, a rename's field) and kept the page busy for a few hundred milliseconds.
//
// It came from the list a column draws being asked for afresh on every switch: the column passed `place().project`,
// which every screen change writes, so the thread list's spec was made again, and `usePicks` (read straight through an
// effect) dropped its subscription and asked again: the list read empty until the worker answered, and `<For>` threw
// every row away and drew it anew. Two things keep it away now, each enough alone: the list hooks keep a subscription
// while a new spec asks for the same list (`useSpec`, `sync.ts`; its unit test is `sync-spec-memo.test.mjs`), and the
// column hands its lists a memo of the project (`projectId`, `Column`), so a switch makes no new spec at all.
//
// A row that comes into the list meanwhile is drawn once too: `useRow` (`sync.ts`) drew it from a watch elsewhere that
// let go in the same change, then blank until the worker answered, then again (its unit test is beside `useSpec`'s).

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const HOME = '.col section[aria-label="Threads"]';
const DISCUSSIONS = '.col section[aria-label="Discussions"]';

/**
 * Holds every thread row drawn in `section` now, by id, and watches the list from here on: every row taken out of the
 * page (not one only moved), every check that found no rows (after each change to the list, and on every frame), and
 * the stack of the DOM call that took a row out, so a failure points at what redrew the list.
 */
const HOLD = (section) => `(() => {
  const sec = document.querySelector(${J(section)});
  const rows = () => [...sec.querySelectorAll('li.trw[data-row-id]')];
  const k = (window.__rows = { held: new Map(rows().map((li) => [li.dataset.rowId, li])), removed: [], empty: 0, emptyFrames: 0, stacks: [], undo: [] });
  k.see = (records) => {
    for (const r of records)
      for (const n of r.removedNodes) {
        if (n.nodeType !== 1) continue;
        for (const li of n.matches('li.trw') ? [n] : [...n.querySelectorAll('li.trw')]) if (!li.isConnected) k.removed.push(li.dataset.rowId);
      }
    if (records.length && rows().length === 0) k.empty++;
  };
  k.obs = new MutationObserver(k.see);
  k.obs.observe(sec, { subtree: true, childList: true });
  let on = true;
  const frame = () => {
    if (!on) return;
    if (rows().length === 0) k.emptyFrames++;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  k.undo.push(() => (on = false));
  const note = (how, node) => {
    if (node?.nodeType === 1 && sec.contains(node) && (node.matches('li.trw') || node.querySelector('li.trw'))) k.stacks.push(how + ': ' + new Error().stack.split('\\n').slice(3, 10).join(' | '));
  };
  for (const [proto, name, pick] of [
    [Node.prototype, 'removeChild', (a) => a[0]],
    [Node.prototype, 'replaceChild', (a) => a[1]],
    [Element.prototype, 'remove', (a, self) => self],
    [Element.prototype, 'replaceWith', (a, self) => self],
  ]) {
    const was = proto[name];
    proto[name] = function (...a) {
      note(name, pick(a, this));
      return was.apply(this, a);
    };
    k.undo.push(() => (proto[name] = was));
  }
  for (const name of ['replaceChildren']) {
    const was = Element.prototype[name];
    Element.prototype[name] = function (...a) {
      if (sec.contains(this)) for (const li of this.querySelectorAll('li.trw')) note(name, li);
      return was.apply(this, a);
    };
    k.undo.push(() => (Element.prototype[name] = was));
  }
  const text = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent');
  Object.defineProperty(Node.prototype, 'textContent', { ...text, set(v) { if (this.nodeType === 1 && sec.contains(this)) for (const li of this.querySelectorAll('li.trw')) note('textContent=', li); return text.set.call(this, v); } });
  k.undo.push(() => Object.defineProperty(Node.prototype, 'textContent', text));
  return [...k.held.keys()];
})()`;

/**
 * What was seen since `HOLD`: the rows held that are out of the page though their thread is still listed, or are
 * another node now, the moments with no rows, and the threads that left the list meanwhile, with what they are doing
 * now. A thread whose turn began meanwhile (the demo's busy threads are sent a turn every so often) leaves for the
 * Working fold: its row goes, and that is the list changing, not the list drawn anew. Working is as the list tells it
 * (`runsNow`): running, or with a turn and not queued; a queued thread stays in the list.
 */
const SEEN = (section) => `(() => {
  const k = window.__rows;
  // Changes not yet told to the observer are counted too.
  k.see(k.obs.takeRecords());
  const sec = document.querySelector(${J(section)});
  const now = new Map([...sec.querySelectorAll('li.trw[data-row-id]')].map((li) => [li.dataset.rowId, li]));
  const left = [...k.held.keys()].filter((id) => !now.has(id)).map((id) => {
    const r = __pill.the().row('thread', id);
    return { id, working: !!r && (r.state === 'running' || (!!r.turn && r.state !== 'queued')) };
  });
  const disconnected = [...k.held].filter(([id, li]) => now.has(id) && !li.isConnected).map(([id]) => id);
  const replaced = [...k.held].filter(([id, li]) => now.has(id) && now.get(id) !== li).map(([id]) => id);
  const removed = [...new Set(k.removed)].filter((id) => now.has(id));
  return { removed, empty: k.empty, emptyFrames: k.emptyFrames, disconnected, replaced, left, held: k.held.size, stacks: [...new Set(k.stacks)].slice(0, 6) };
})()`;
const LET_GO = `(() => { const k = window.__rows; k.obs.disconnect(); for (const f of k.undo) f(); delete window.__rows; })()`;

/** The id of the row marked current in `section` (its `.row` carries `aria-current`), and how many are. */
const CURRENT = (section) => `(() => { const c = [...document.querySelectorAll(${J(`${section} li.trw > .row[aria-current="true"]`)})]; return { id: c[0]?.closest('li.trw')?.dataset.rowId ?? null, n: c.length }; })()`;

/** Opens thread `id` by a real click on its row's name, and waits for its pane drawn with its row current. */
async function clickOpen(app, section, id) {
  const box = await app.run(`(() => { const r = document.querySelector(${J(`${section} li.trw[data-row-id="${id}"] > .row`)}).getBoundingClientRect(); return { x: r.left + 24, y: r.top + r.height / 2 }; })()`);
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y });
  await app.send("Input.dispatchMouseEvent", { type: "mousePressed", x: box.x, y: box.y, button: "left", buttons: 1, clickCount: 1 });
  await app.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: box.x, y: box.y, button: "left", buttons: 0, clickCount: 1 });
  await opened(app, section, id, { marked: true });
}

/**
 * Waits for thread `id` on screen: its row the one current, its pane's title its own (the pane before it has a title
 * too), and, opened through `go()` (a click ends there), the switch's mark saying its pane was drawn.
 */
async function opened(app, section, id, { marked = false } = {}) {
  const title = `(__pill.the().row('thread', ${J(id)})?.title ?? null)`;
  const drawn = marked ? ` && __pill.marks.thread === ${J(id)} && __pill.marks.shown > 0` : "";
  await app.until(`${CURRENT(section)}.id === ${J(id)} && !!${title} && document.getElementById('th-title')?.textContent === ${title}${drawn}`, 15_000).catch(async (e) => {
    const state = await app.run(`({ hash: location.hash, current: ${CURRENT(section)}, title: document.getElementById('th-title')?.textContent ?? null, want: ${title}, marks: __pill.marks })`);
    throw new Error(`${e.message}\n  state: ${J(state)}`);
  });
}

/**
 * From thread A open, opens B (by a click on its row, and by the address: `location.hash` written as Back, Forward or a
 * pasted link write it, put up by the route's `hashchange`): every row held before is the same node after, still in the
 * page, none taken out on the way, and the list never empty; `aria-current` moves from A to B alone.
 *
 * The whole list is drawn first (its "Show N more" row), so a seeded thread whose turn ends meanwhile, back from Working, is
 * a row added: with only the first few drawn it would push the last of them out of the list.
 */
async function switchesKeepRows(app, section, project, [a, b, c]) {
  await app.until(`${J([a, b, c])}.every((id) => !!document.querySelector(${J(section)} + ' li.trw[data-row-id="' + id + '"]'))`, 20_000);
  const more = `document.querySelector(${J(`${section} .row.sb-more`)})`;
  if (await app.run(`${more}?.dataset.moreToggle === 'expand'`)) {
    await app.run(`${more}.click()`);
    await app.until(`${more}?.dataset.moreToggle === 'collapse'`, 10_000);
  }
  await clickOpen(app, section, a);
  // What opening the first thread set off (its reads, the column's counts) settles before the rows are held.
  await sleep(800);

  for (const [how, from, to] of [
    ["click", a, b],
    ["click", b, c],
    ["address", c, a],
    ["click", a, c],
  ]) {
    const held = await app.run(HOLD(section));
    assert.ok(held.length >= 3, `${section}: three rows or more drawn (${held.length})`);
    assert.ok(held.includes(from) && held.includes(to), `${section}: both ${from} and ${to} drawn`);
    assert.deepEqual(await app.run(CURRENT(section)), { id: from, n: 1 }, `${section}: ${from} is the one current row before`);
    if (how === "click") await clickOpen(app, section, to);
    else {
      await app.run(`location.hash = __pillRoute.hashOf({ project: ${J(project)}, screen: { kind: "thread", id: ${J(to)} } })`);
      await opened(app, section, to);
    }
    // Long enough for a late redraw (the opened thread's own reads coming in) to have happened too.
    await sleep(700);
    const seen = await app.run(SEEN(section));
    await app.run(LET_GO);
    const where = `${section} ${from} → ${to} by ${how}`;
    const why = seen.stacks.length ? `\n  taken out by:\n  ${seen.stacks.join("\n  ")}` : "";
    // Only a thread that began a turn meanwhile leaves the list, and never the two switched between.
    assert.deepEqual(seen.left.filter((l) => !l.working), [], `${where}: no row gone from the list but a thread now working`);
    assert.ok(!seen.left.some((l) => l.id === from || l.id === to), `${where}: the rows switched between are both still listed`);
    assert.ok(seen.held - seen.left.length >= 3, `${where}: three rows or more held through the switch (${seen.held - seen.left.length})`);
    assert.deepEqual(seen.disconnected, [], `${where}: every row held is still in the page${why}`);
    assert.deepEqual(seen.replaced, [], `${where}: each row is the same <li> node as before${why}`);
    assert.deepEqual(seen.removed, [], `${where}: no row taken out of the page on the way${why}`);
    assert.equal(seen.empty, 0, `${where}: the list never empty after a change to it`);
    assert.equal(seen.emptyFrames, 0, `${where}: the list never empty on a frame`);
    assert.deepEqual(await app.run(CURRENT(section)), { id: to, n: 1 }, `${where}: ${to} is now the one current row`);
  }
}

/** The id `thread.create` gave; anything else fails with what it said. */
const made = (out) => {
  const id = out?.result?.output?.row?.id;
  if (typeof id !== "string" || !id) throw new Error(`thread.create made no thread: ${J(out)}`);
  return id;
};

test("switching between open threads keeps every Home thread row's <li> node", async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const ids = ["Row kept 1", "Row kept 2", "Row kept 3", "Row kept 4"].map((title) => made(cmd(app.hub, "thread.create", { title, harness: "claude-code" })));
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
    await switchesKeepRows(app, HOME, null, ids);
  } finally {
    await app.close();
  }
});

test("switching between open discussions keeps every project Discussions row's <li> node", async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    // With a default model set, the composer reads no recent threads (`startModel.ts`): no watch of its own on every
    // thread hides a row that lost its last one.
    const set = cmd(app.hub, "workspace.set_default_model", { model: "Sonnet 5.5", harness: "claude-code", effort: "Medium" });
    assert.ok(set.ok !== false, `the default model set: ${J(set).slice(0, 400)}`);
    const project = await app.until(`document.querySelector('.rail button[data-project]')?.dataset.project ?? null`, 20_000);
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
    // The member's own threads in a project are discussions (with its Hive).
    const ids = ["Discussion kept 1", "Discussion kept 2", "Discussion kept 3", "Discussion kept 4"].map((title) => made(cmd(app.hub, "thread.create", { project, title, harness: "claude-code" })));
    await switchesKeepRows(app, DISCUSSIONS, project, ids);
  } finally {
    await app.close();
  }
});
