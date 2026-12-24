// The selection menu stands over the words selected, never pulled toward the column's start by a word told to a screen
// reader alone (Review 1 P2-2, itm_01MAD6GRTMFQCXKPPY37XC44KN). A person chip for anyone but the reader says "Person: "
// in a `.u-sr` (entityMarks.ts `personChip`); the chip itself is unplaced (`.ech` `all:unset`), so that hidden word is
// placed by the turn or the thread, and held at their start edge (`inset-inline-start:0`). A range's own box counts it,
// so a one-line selection over the chip reached back to that edge and the menu, centred on the box, moved off the words.
// The menu now centres on the shown words alone (thread/shownRect.ts). The chip is the app's own markup, put in a
// settled reply of the seeded thread; each run prints one `SELPROBE <json>` line (the range's box, the shown words' box,
// the menu's middle) for the handoff.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DIST = process.env.SELPROBE_DIST || "";

/** Puts a person chip (personChip's markup: hidden "Person: ", the icon, the name) inside a settled paragraph of the
 *  reply, a few words in, and selects from five letters before it to five after: one line. */
const PLACE = `(() => {
  const SVG = 'http://www.w3.org/2000/svg';
  for (const p of document.querySelectorAll('.msgs .ag p')) {
    const walk = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    for (let n; (n = walk.nextNode()); ) {
      const m = /^(.{24,}?\\s)(\\S.{12,})$/s.exec(n.textContent);
      if (!m) continue;
      const after = n.splitText(m[1].length);
      const chip = document.createElement('span');
      chip.className = 'ech'; chip.dataset.kind = 'person'; chip.dataset.person = 'mem_01MADTESTPERS0NCH1P00000Z';
      const said = document.createElement('span'); said.className = 'u-sr'; said.textContent = 'Person: ';
      const svg = document.createElementNS(SVG, 'svg'); svg.setAttribute('class', 'ic s'); svg.setAttribute('aria-hidden', 'true');
      const use = document.createElementNS(SVG, 'use'); use.setAttribute('href', '#i-user'); svg.append(use);
      const name = document.createElement('span'); name.className = 'echt'; name.textContent = 'Sam Rivera';
      chip.append(said, svg, name);
      after.before(chip, ' ');
      const r = document.createRange();
      r.setStart(n, n.textContent.length - 5);
      r.setEnd(after, 5);
      const s = getSelection(); s.removeAllRanges(); s.addRange(r);
      return { text: s.toString(), para: p.getBoundingClientRect().left };
    }
  }
  return null;
})()`;

/** Selects the same words again, by element boundaries: the selection's start and end texts split at its edges, the
 *  range set before the first part and after the last, so both its ends are (paragraph, child index). */
const REBOUND = `(() => {
  const s = getSelection();
  const r0 = s.getRangeAt(0);
  const text = s.toString();
  const head = r0.startContainer.splitText(r0.startOffset);
  r0.endContainer.splitText(r0.endOffset);
  const tail = r0.endContainer;
  const r = document.createRange();
  r.setStartBefore(head);
  r.setEndAfter(tail);
  s.removeAllRanges(); s.addRange(r);
  const kind = (c) => (c.nodeType === 1 ? 'element' : 'text');
  return { text: s.toString(), was: text, start: kind(r.startContainer), end: kind(r.endContainer) };
})()`;

/** The range's own box, the shown words' box (every text in it but the hidden), the hidden word's box and the menu's. */
const MEASURE = `(() => {
  const range = getSelection().getRangeAt(0);
  const raw = range.getBoundingClientRect();
  const UNSEEN = '.sr, .u-sr';
  let l = Infinity, r = -Infinity, t = Infinity, b = -Infinity;
  const root = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const part = document.createRange();
  for (let n; (n = walk.nextNode()); ) {
    if (!range.intersectsNode(n) || n.parentElement.closest(UNSEEN)) continue;
    part.selectNodeContents(n);
    if (n === range.startContainer) part.setStart(n, range.startOffset);
    if (n === range.endContainer) part.setEnd(n, range.endOffset);
    for (const q of part.getClientRects()) if (q.width) { l = Math.min(l, q.left); r = Math.max(r, q.right); t = Math.min(t, q.top); b = Math.max(b, q.bottom); }
  }
  const sr = document.querySelector('.msgs .ag .ech .u-sr');
  const srText = document.createRange(); srText.selectNodeContents(sr);
  const m = document.querySelector('.slm');
  const mb = m && m.getBoundingClientRect();
  return {
    raw: { l: Math.round(raw.left), r: Math.round(raw.right), mid: raw.left + raw.width / 2 },
    shown: { l: Math.round(l), r: Math.round(r), mid: (l + r) / 2, lines: Math.round((b - t) / 18) },
    hidden: { l: Math.round(srText.getBoundingClientRect().left), pos: getComputedStyle(sr).position, inset: getComputedStyle(sr).insetInlineStart },
    menu: mb && { l: Math.round(mb.left), r: Math.round(mb.right), mid: mb.left + mb.width / 2 },
    vw: innerWidth,
  };
})()`;

test("the selection menu centres on the words selected over a person chip, not on its hidden \"Person: \"", { timeout: 300_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, threads: 1, hover: true, ...(DIST ? { dist: DIST } : {}), signal: t.signal });
  try {
    const project = app.world.projects[0];
    const thread = app.world.threads[0];
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(thread)} } })`);
    // The seeded reply streams in: its last words first, so nothing redraws under the chip or the selection.
    await app.until(`[...document.querySelectorAll('.msgs .ag p')].some((p) => p.textContent.includes('once its gateway restarts'))`, 30_000);
    await sleep(500);
    const placed = await app.run(PLACE);
    assert.ok(placed && placed.text.includes("Sam Rivera"), `a selection over the chip: ${J(placed)}`);
    await app.until(`!!document.querySelector('.slm')`, 10_000);
    await sleep(400);
    const m = await app.run(MEASURE);
    console.log(`SELPROBE ${J({ dist: DIST || "dist", ...m })}`);
    assert.equal(m.shown.lines, 1, `one line of words: ${J(m)}`);
    assert.ok(m.menu, "the menu is drawn");
    // The hidden word held at its box's start edge pulls the range's own box well off the words: else nothing here
    // tells the menu centring on the shown words from one centring on the range (a layout shift would pass unseen).
    if (m.hidden.inset === "0px") assert.ok(Math.abs(m.raw.mid - m.shown.mid) > 20, `the hidden word skews the range's own box (${m.raw.mid.toFixed(1)} vs ${m.shown.mid.toFixed(1)}): ${J(m)}`);
    // The menu stands over the shown words' middle (unclamped: the words sit mid-column, far from the screen's edges).
    assert.ok(Math.abs(m.menu.mid - m.shown.mid) <= 2, `the menu's middle on the selected words' (${m.menu.mid.toFixed(1)} vs ${m.shown.mid.toFixed(1)}; the range's own box ${m.raw.l}..${m.raw.r}, its middle ${m.raw.mid.toFixed(1)}): ${J(m)}`);
    // The same words selected by element boundaries (the paragraph and a child index, as a drag across a whole node
    // or a select-all leaves them): shownRect's walk starts at the child the range starts before and stops past its end.
    const again = await app.run(REBOUND);
    assert.ok(again && again.text === placed.text && again.start === "element" && again.end === "element", `the same words by element boundaries: ${J({ again, placed })}`);
    await sleep(400);
    await app.until(`!!document.querySelector('.slm')`, 10_000);
    const e = await app.run(MEASURE);
    console.log(`SELPROBE ${J({ dist: DIST || "dist", bounds: "element", ...e })}`);
    assert.equal(e.shown.lines, 1, `one line of words: ${J(e)}`);
    assert.ok(e.menu && Math.abs(e.menu.mid - e.shown.mid) <= 2, `the menu's middle on the selected words' by element boundaries: ${J(e)}`);
  } finally {
    await app.close();
  }
});
