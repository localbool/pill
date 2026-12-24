// A finger on a workbook, in a real Chromium on the real demo hub (waves/active #29545, P2-1 #29302 and P2-4 #29450):
// the File Format Showcase's "Q4 budget.xlsx" (its Budget sheet filtered) with a note on one of its cells, opened
// Expanded on a phone (390 by 844), a tablet upright (834 by 1194) and an iPad on its side (1376 by 1032), each under
// a finger (`pointer: coarse`).
//
//   - A column's filter button: the cell's own box is 44 tall (the 45px row less its collapsed border), and every
//     point of its 44 by 44 touch area is the button's (`elementFromPoint`), none of it in row 1.
//   - A cell's note marker: its badge 28 by 28, its touch area 44 by 44, and a press 21px from its centre up, down,
//     left and right is the marker's, past its cell's edges included; the noted cell's words stay in their cell.
//
// The source rules these come from are held in deliverables-touch.test.mjs, which needs no page.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { HUB, cmd } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MAIN = "section.dlv:not([data-placement=inline])";

/** In the page: the filter buttons' and the noted cell's marker's boxes, and what is under a finger at each point. */
const MEASURE = `(async () => {
  const s = document.querySelector(${J(MAIN)});
  const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const box = (r) => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height });
  const inView = (r) => r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
  const out = { coarse: matchMedia("(pointer: coarse)").matches, placement: s?.dataset.placement ?? null, filter: null, marker: null };
  if (!s) return out;
  // The filter button of a column in view, whole, with its touch area in view too.
  const wrap = s.querySelector(".dlv-grid-wrap").getBoundingClientRect();
  const btn = [...s.querySelectorAll(".dlv-filter-btn")].find((b) => {
    const r = b.getBoundingClientRect();
    return r.width > 0 && r.left - 30 >= wrap.left && r.right <= wrap.right && inView(r);
  });
  if (btn) {
    const r = btn.getBoundingClientRect();
    const th = btn.closest("th").getBoundingClientRect();
    const a = getComputedStyle(btn, "::after");
    const aw = parseFloat(a.width), ah = parseFloat(a.height);
    // The touch area: the button's inline end, as wide as it says, from the button's top.
    const area = { left: r.right - aw, top: r.top, right: r.right, bottom: r.top + ah };
    const pts = [];
    for (const fx of [0.02, 0.25, 0.5, 0.75, 0.98]) for (const fy of [0.02, 0.25, 0.5, 0.75, 0.98]) pts.push([area.left + (area.right - area.left) * fx, area.top + (area.bottom - area.top) * fy]);
    const misses = pts.filter(([x, y]) => document.elementFromPoint(x, y)?.closest(".dlv-filter-btn") !== btn).map(([x, y]) => ({ x: Math.round(x), y: Math.round(y), hit: document.elementFromPoint(x, y)?.outerHTML.slice(0, 80) }));
    // Just under the header row: row 1's own cell, never the filter.
    const below = document.elementFromPoint(area.left + 4, th.bottom + 3);
    out.filter = { button: box(r), th: box(th), after: { w: aw, h: ah }, area, misses, row1: !!below?.closest("tbody td"), row1Hit: below?.outerHTML.slice(0, 80) ?? null };
  }
  // The noted cell, in the middle of the grid's view, then its marker.
  const td = s.querySelector(".dlv-grid td.has-note");
  const m = td?.querySelector(".dlv-marker");
  if (m) {
    td.scrollIntoView({ block: "center", inline: "center" });
    await frame();
    const r = m.getBoundingClientRect();
    const c = td.getBoundingClientRect();
    const a = getComputedStyle(m, "::after");
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const probes = { centre: [cx, cy], up: [cx, cy - 21], down: [cx, cy + 21], left: [cx - 21, cy], right: [cx + 21, cy] };
    const hits = {};
    for (const [k, [x, y]] of Object.entries(probes)) {
      const el = document.elementFromPoint(x, y);
      hits[k] = { marker: el?.closest(".dlv-marker") === m, at: [Math.round(x), Math.round(y)], hit: el === m ? "marker" : el?.outerHTML.slice(0, 80) ?? null };
    }
    const words = td.querySelector(".dlv-cell-v");
    const wr = words?.getBoundingClientRect();
    out.marker = { badge: box(r), cell: box(c), after: { w: parseFloat(a.width), h: parseFloat(a.height) }, overflow: getComputedStyle(td).overflow, z: getComputedStyle(m).zIndex, hits, words: wr ? box(wr) : null, wordsClip: words ? getComputedStyle(words).overflow : null, pastCell: { up: cy - 21 < c.top, down: cy + 21 > c.bottom, right: cx + 21 > c.right, left: cx - 21 < c.left } };
  }
  return out;
})()`;

const DEVICES = [
  { name: "phone", width: 390, height: 844, mobile: true },
  { name: "tablet upright", width: 834, height: 1194, mobile: false },
  { name: "iPad on its side", width: 1376, height: 1032, mobile: false },
];

for (const d of DEVICES) {
  test(`${d.name} (${d.width}×${d.height}), a finger: a workbook's filter and note marker take a 44 by 44 press`, { skip: !existsSync(HUB) && "needs target/release/pill-hub", timeout: 300_000 }, async (t) => {
    const { openApp } = await import("./browser.mjs");
    const { seedShowcase } = await import("../demo/deliverables-showcase.mjs");
    const app = await openApp({ width: d.width, height: d.height, signal: t.signal });
    try {
      await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 0, mobile: d.mobile });
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      const w = await seedShowcase(app.hub);
      const x = w.files.xlsx;
      // A note on a cell inside the sheet (C4: a number, right-aligned, its marker in the left corner), with cells on
      // every side of it.
      cmd(app.hub, "deliverable.note_add", { deliverable: x.deliverable, revision: x.head, selector: { kind: "cells", sheet_name: "Budget", range: "C4" }, body: "Check this against the October actuals.", send: true }, w.thread);
      await sleep(500);
      await app.run(`__pill.go({ project: ${J(w.project)}, screen: { kind: "deliverable", id: ${J(x.deliverable)} } })`);
      await app.until(`!!document.querySelector(${J(`${MAIN} .dlv-grid td.has-note .dlv-marker`)}) && !!document.querySelector(${J(`${MAIN} .dlv-filter-btn`)})`, 40_000);
      await sleep(600);
      const got = await app.run(MEASURE);
      console.log(`  ${d.name}: ${J(got)}`);
      assert.equal(got.coarse, true, "the page is under a finger");

      const f = got.filter;
      assert.ok(f, "a filter button in view");
      assert.ok(f.button.h >= 44 - 0.01, `the filter button is 44 tall: ${J(f)}`);
      assert.ok(f.after.w >= 44 - 0.01 && f.after.h >= 44 - 0.01, `its touch area is 44 by 44: ${J(f.after)}`);
      assert.deepEqual(f.misses, [], "every point of the touch area is the button's");
      assert.ok(f.area.bottom <= f.th.bottom + 0.5, `the touch area stays in the header row: ${J(f)}`);
      assert.ok(f.row1, `just under the header, row 1's cell: ${f.row1Hit}`);

      const m = got.marker;
      assert.ok(m, "a noted cell with its marker");
      assert.ok(Math.abs(m.badge.w - 28) <= 0.5 && Math.abs(m.badge.h - 28) <= 0.5, `the badge stays 28 by 28: ${J(m.badge)}`);
      assert.ok(m.badge.top >= m.cell.top && m.badge.right <= m.cell.right + 0.5, `the badge inside its cell: ${J(m)}`);
      assert.equal(m.after.w, 44);
      assert.equal(m.after.h, 44);
      assert.equal(m.overflow, "visible", "the noted cell lets the touch area out");
      for (const [k, h] of Object.entries(m.hits)) assert.ok(h.marker, `a press ${k === "centre" ? "on the centre" : `21px ${k}`} is the marker's: ${J(h)}`);
      // A number's marker rides its cell's left corner (its column keeps one right edge), any other's the end corner.
      assert.ok(m.pastCell.down && (m.pastCell.right || m.pastCell.left), `the probes reach past the cell's edges: ${J(m.pastCell)}`);
      assert.equal(m.wordsClip, "hidden", "the cell's words clip in their own box");
      if (m.words) assert.ok(m.words.right <= m.cell.right + 0.5, `the words stay in their cell: ${J(m)}`);
    } finally {
      await app.close();
    }
  });
}
