// The Health popover's Fix (the wrench at a wrong item's end) is a 44px target on any touch screen: a tablet's (834
// wide, past the phone layout) as well as a phone's; a mouse keeps its own 28px. The demo's Home server is offline, so
// its Machines row always carries one.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";

const FIX = `document.querySelector('.hp .hs[aria-label=Machines] .hl.bad .hfx')`;

/** Opens Health: the sidebar foot's mark where there is a foot; on the phone, the dock's More and its Health row. */
async function openHealth(app) {
  await app.until(`!!document.querySelector('.sft .hm, .u-dock-b[data-tab=more]')`, 20_000);
  if (await app.run(`!!document.querySelector('.sft .hm')`)) return app.run(`document.querySelector('.sft .hm').click()`);
  await app.run(`document.querySelector('.u-dock-b[data-tab=more]').click()`);
  await app.until(`!!document.querySelector('.u-more .u-more-health')`, 20_000);
  await app.run(`document.querySelector('.u-more .u-more-health').click()`);
  await app.until(`!!document.querySelector('.u-more .u-more-hp')`, 20_000);
  // Measured at rest: the sheet rises from the foot (its way in runs a moment), never mid-way up the screen.
  await app.run(`Promise.race([Promise.all(document.getAnimations().filter((a) => a.playState === 'running' && a.effect && a.effect.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => null))), new Promise((r) => setTimeout(r, 3000))]).then(() => true)`);
  await app.until(`(() => { const s = document.querySelector('.u-sheet-in:has(.u-more-hp)')?.getBoundingClientRect(); return !!s && s.bottom <= innerHeight + 0.5 && s.top >= -0.5; })()`, 5_000);
}

/** Opens the Health popover: the Fix's box, its row's and the popover's. */
async function fixBox(app) {
  await openHealth(app);
  await app.until(`!!${FIX}`, 20_000);
  return app.run(`(() => {
    const b = (e) => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
    const fix = ${FIX};
    return { fix: b(fix), row: b(fix.closest('.hl')), pop: b(fix.closest('.hp')) };
  })()`);
}

async function coarse(app) {
  await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
}

for (const [width, height] of [[834, 1194], [1194, 834], [390, 844]]) {
  test(`coarse pointer at ${width}x${height}: the Fix is at least 44px each way, inside its row`, async (t) => {
    const app = await openApp({ width, height, signal: t.signal });
    try {
      await coarse(app);
      assert.equal(await app.run(`matchMedia('(pointer:coarse)').matches`), true);
      const g = await fixBox(app);
      const at = JSON.stringify(g);
      assert.ok(g.fix.width >= 44 && g.fix.height >= 44, `the Fix is ${g.fix.width}x${g.fix.height} at ${width}x${height}: ${at}`);
      assert.ok(g.fix.left >= g.row.left - 0.5 && g.fix.right <= g.row.right + 0.5 && g.fix.top >= g.row.top - 0.5 && g.fix.bottom <= g.row.bottom + 0.5, `the Fix stays in its row: ${at}`);
      assert.ok(g.fix.right <= g.pop.right + 0.5, `the Fix stays in the popover: ${at}`);
      // The whole of it is the Fix's: no neighbour drawn over its edges.
      const lost = await app.run(`(() => {
        const f = ${FIX}, r = f.getBoundingClientRect(), out = [];
        for (const [x, y] of [[r.left + 1, r.top + r.height / 2], [r.right - 1, r.top + r.height / 2], [r.left + r.width / 2, r.top + 1], [r.left + r.width / 2, r.bottom - 1]]) {
          const h = document.elementFromPoint(x, y);
          if (!h || !f.contains(h)) out.push([Math.round(x), Math.round(y), h ? h.tagName.toLowerCase() + '.' + h.className : null]);
        }
        return out;
      })()`);
      assert.deepEqual(lost, [], `the Fix's edges are its own: ${at}`);
    } finally {
      await app.close();
    }
  });
}

test("a mouse at 834x1194: the Fix keeps its own 28px", async (t) => {
  const app = await openApp({ width: 834, height: 1194, signal: t.signal });
  try {
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "hover" }, { name: "pointer", value: "fine" }, { name: "any-hover", value: "hover" }, { name: "any-pointer", value: "fine" }] });
    assert.equal(await app.run(`matchMedia('(pointer:coarse)').matches`), false);
    const g = await fixBox(app);
    assert.deepEqual([g.fix.width, g.fix.height], [28, 28], `the Fix under a mouse at 834x1194: ${JSON.stringify(g)}`);
  } finally {
    await app.close();
  }
});
