// The column's 20px edge under a finger, at the widths with no gap between the column and the main pane (601–767 and
// 1200 up) and at the gate's tablet width (834, in 768–1199's 20px gap, which the edge fills): it ends where the main
// pane starts, on the Inbox (`.main`) and on a thread (`.th`) alike, so not one pixel of the pane is under it. Every point on the pane's first 8px
// column, top to bottom, is the pane's. sb-split-hit.test.mjs checks the controls beside the edge; this, the pane.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;

async function coarse(app) {
  await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
}

const MEASURE = `(() => {
  const a = document.querySelector('.app.r27');
  const split = a.querySelector(':scope > .sb-split');
  const pane = a.querySelector(':scope > :is(.main,.th)');
  const col = a.querySelector(':scope > .col');
  if (!split || !pane || !col) return null;
  const s = split.getBoundingClientRect();
  const p = pane.getBoundingClientRect();
  const c = col.getBoundingClientRect();
  const out = [];
  for (let y = Math.max(p.top, 1) + 4; y < Math.min(p.bottom, innerHeight) - 1; y += 16) {
    for (let x = p.left; x < p.left + 8; x += 1) {
      const hit = document.elementFromPoint(x + 0.5, y);
      if (hit && split.contains(hit)) out.push([x, Math.round(y)]);
    }
  }
  return {
    pane: pane.className.split(' ')[0],
    gap: getComputedStyle(a).getPropertyValue('--sb-gap').trim(),
    off: a.classList.contains('sb-off'),
    col: [c.left, c.right],
    split: [s.left, s.right],
    paneAt: [p.left, p.right],
    overlap: Math.max(0, s.right - p.left),
    splitHits: out.length,
    first: out.slice(0, 4),
  };
})()`;

for (const width of [601, 640, 700, 767, 834, 1200, 1280, 1440]) {
  test(`coarse pointer at ${width}x900: the column's edge covers none of the main pane or a thread`, async (t) => {
    const app = await openApp({ width, height: 900, signal: t.signal });
    try {
      await coarse(app);
      assert.equal(await app.run(`matchMedia('(pointer:coarse)').matches`), true);
      const made = await app.run(`__pill.the().send("thread.create", { project: null, title: "Edge check", harness: "claude-code" }).answer`);
      assert.equal(made.ok, true, J(made));
      const thread = made.output.row.id;
      await app.until(`!!__pill.the().row('thread', ${J(thread)})`);
      for (const [what, screen, ready] of [
        ["Inbox", { kind: "needs" }, `!!document.querySelector('.app.r27 > .main')`],
        ["a thread", { kind: "thread", id: thread }, `!!document.querySelector('.app.r27 > .th #th-title')`],
      ]) {
        await app.run(`__pill.go({ project: null, screen: ${J(screen)} })`);
        await app.until(`${ready} && !!document.querySelector('.app.r27 > .sb-split')`, 20_000);
        const m = await app.run(MEASURE);
        console.log(`measure ${width} ${what}: ${J(m)}`);
        assert.ok(m, `${what}: the shell is drawn`);
        assert.equal(m.off, false, `${what}: the column is open at ${width}`);
        assert.equal(m.split[1] - m.split[0], 20, `${what}: a finger's edge is 20px: ${J(m)}`);
        assert.ok(m.overlap <= 0.5, `${what}: the edge ends where the pane starts: ${J(m)}`);
        assert.equal(m.splitHits, 0, `${what}: no point of the pane's first 8px is the edge's: ${J(m)}`);
      }
    } finally {
      await app.close();
    }
  });
}
