// What a creating call made, as chips under its line (`.al .alx`, inline-composer.css), wrapped onto more than one
// line (Step 0 spec waves/active #45263; the owner's iPad Pro report: "Reduce gap between the two lines"). With a mouse
// the rows stand 6px apart and the chips stay compact; under a finger each chip is 36px tall and the rows stand 8px
// apart, so a chip's 44px reach (4px above and below) meets the next row's edge to edge and never lies over it.
// The stylesheet is read as source; the page is measured in a real browser, against a real hub, when CHROME is set:
// the built CSS, and the rules as they stood before (20px rows of 21.5px chips) laid over it, which the contract refuses.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GEOMETRY, PRE_FIX_CSS, TRACKPAD_FLAGS, VIEWS, coarseBroken, desktopBroken, openAlx, seedAlx } from "./alx-chips.mjs";

const J = JSON.stringify;
const live = !!process.env.CHROME;
const step = (what) => console.log(`step: ${what}`);
const CSS = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../src/design/inline-composer.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** Every rule for `selector` at the top level (outside any @media) and inside `@media (pointer:coarse)` blocks. */
function rulesFor(selector) {
  const top = [];
  const coarse = [];
  let depth = 0;
  let media = [];
  for (const m of CSS.matchAll(/([^{};]+)\{|\}|([^{}]+)(?=\})/g)) {
    if (m[1] !== undefined) {
      const head = m[1].trim();
      media.push(head);
      depth++;
      continue;
    }
    if (m[0] === "}") {
      media.pop();
      depth--;
      continue;
    }
    const head = media.at(-1) ?? "";
    const outer = media.slice(0, -1);
    if (head.split(",").map((s) => s.trim()).includes(selector)) {
      if (outer.length === 0) top.push(m[2].trim());
      else if (outer.every((o) => /^@media\s*\(pointer:\s*coarse\)$/.test(o))) coarse.push(m[2].trim());
    }
  }
  return { top, coarse, depth };
}

test("the chips' line: a mouse's 6px rows, a finger's 36px pills 8px apart, nothing else touched", () => {
  const alx = rulesFor(".al .alx");
  assert.equal(alx.depth, 0, "the stylesheet's braces balance");
  assert.deepEqual(alx.top, ["display:flex;flex-wrap:wrap;gap:6px;margin:2px 0 6px 28px"], "a mouse's line: 6px each way");
  assert.deepEqual(alx.coarse, ["gap:8px"], "under a finger: 8px each way");
  assert.doesNotMatch(CSS, /\.al \.alx\{row-gap:20px\}/, "the 20px rows are gone");
  const chip = rulesFor(".al .alx>.ech");
  assert.deepEqual(chip.top, [], "a mouse's chip is the words' chip as it was");
  assert.deepEqual(chip.coarse, ["min-height:36px;padding-block:4px;padding-inline:10px 12px;border-radius:var(--u-r-pill)"], "a finger's chip: a 36px pill, its sides logical");
  // The chip in words, everywhere else: no finger's 36px of its own (only the line's chips grow).
  const base = rulesFor(".ech");
  assert.equal(base.top.length, 1, "the chip in words has its one rule");
  assert.doesNotMatch(base.top[0], /min-height/, "the chip in words takes no height of its own");
  assert.deepEqual(base.coarse, [], "nor under a finger");
  // A finger's reach on a chip that does something: 44px tall, from its middle (36px: 4px above and below).
  assert.match(CSS, /:is\(a,button\)\.ech::after\{[^}]*inset:min\(0px,calc\(50% - 22px\)\) 0/);
  // A table cell's chips (canvas.css) are their own.
  const canvas = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../src/design/canvas.css"), "utf8");
  assert.match(canvas, /\.vtbl td \.ech[^{]*\{[^}]*min-height:32px/);
});

test("the contract refuses the rows as they stood and holds the fix (pure)", () => {
  const chip = (i, t, h, more = {}) => ({ i, t, b: t + h, h, whole: true, up: "self", down: "self", ...more });
  const fixed = { coarse: true, rowGap: 8, colGap: 8, rows: [[0, 1], [2]], chips: [chip(0, 0, 36), chip(1, 0, 36), chip(2, 44, 36)], gaps: [8], pitch: [44], overflow: 0 };
  assert.deepEqual(coarseBroken(fixed), []);
  const before = { ...fixed, rowGap: 20, colGap: 6, chips: [chip(0, 0, 21.5), chip(1, 0, 21.5), chip(2, 41.5, 21.5)], gaps: [20], pitch: [41.5] };
  const said = coarseBroken(before).join("; ");
  for (const w of ["row gap 20, not 8", "column gap 6, not 8", "chip 0 is 21.5px tall, under 36", "pitch 41.5, under 44", "stand 20px apart, not 8"]) assert.ok(said.includes(w), `${w} in: ${said}`);
  assert.match(coarseBroken({ ...fixed, chips: [chip(0, 0, 36), chip(1, 0, 36), chip(2, 44, 36, { up: "chip 0" })] }).join(), /chip 2: 21px above hits chip 0/);
});

test("the chips' line as drawn, against a real hub", { skip: !live && "CHROME is not set", timeout: 600_000 }, async (t) => {
  const { openApp } = await import("./browser.mjs");
  const mouse = await openApp({ hover: true, signal: t.signal });
  let pad = null;
  const measured = {};
  try {
    step("three closed tasks and a thread whose filed-task line names them");
    const seed = await seedAlx(mouse);
    for (const view of VIEWS) {
      let app = mouse;
      let s = seed;
      if (view.trackpad) {
        // The iPad's trackpad: its pointer is its own Chrome's, on a hub of its own.
        step("the iPad with its trackpad: its own Chrome and hub");
        pad = await openApp({ chrome: TRACKPAD_FLAGS, signal: t.signal });
        app = pad;
        s = await seedAlx(pad);
      }
      step(`${view.name} ${view.width}x${view.height} ${view.trackpad ? "trackpad" : view.touch ? "finger" : "mouse"}`);
      await openAlx(app, s, view);
      const g = await app.run(GEOMETRY(s.tasks));
      console.log(`${view.name}: ${J(g)}`);
      measured[view.name] = g;
      if (!view.touch) {
        assert.deepEqual(desktopBroken(g), [], `${view.name}: ${J(g)}`);
      } else {
        assert.deepEqual(coarseBroken(g), [], `${view.name}: the coarse contract: ${J(g)}`);
        if (view.name === "phone") assert.ok(g.rows.length >= 3, `phone: three rows (${J(g.rows)})`);
        // The rules as they stood before, laid over the built CSS: the same contract refuses them.
        await openAlx(app, s, view, { css: PRE_FIX_CSS });
        const was = await app.run(GEOMETRY(s.tasks));
        const broken = coarseBroken(was);
        console.log(`${view.name} pre-fix: ${J({ rowGap: was.rowGap, heights: was.chips.map((c) => c.h), gaps: was.gaps, pitch: was.pitch })} refused: ${J(broken)}`);
        assert.ok(broken.some((b) => b.startsWith("row gap 20")), `${view.name}: pre-fix rows refused: ${J(broken)}`);
        assert.ok(broken.some((b) => / under 36$/.test(b)), `${view.name}: pre-fix chips refused: ${J(broken)}`);
        // The reach as it stood lay over the next row's chip: a press under one landed on the other.
        assert.ok(broken.some((b) => /hits chip \d/.test(b)), `${view.name}: pre-fix overlap refused: ${J(broken)}`);
      }
      // The trackpad: a coarse first pointer that does not hover, a fine one beside it that does.
      if (view.trackpad) assert.equal(g.anyHover, true, "the trackpad hovers (any-hover)");
    }
    console.log(`ALX_GEOMETRY ${J(Object.fromEntries(Object.entries(measured).map(([k, g]) => [k, { coarse: g.coarse, rowGap: g.rowGap, colGap: g.colGap, rows: g.rows, heights: g.chips.map((c) => c.h), gaps: g.gaps, pitch: g.pitch, probes: g.chips.map((c) => `${c.up}/${c.down}`), overflow: g.overflow, next: g.next }])))}`);
  } finally {
    await mouse.close();
    if (pad) await pad.close();
  }
});
