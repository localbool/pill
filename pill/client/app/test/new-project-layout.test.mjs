// New project's layout at the four sizes the owner uses it (itm_01MAC1VXYFHXX1ACW7J2S0RGXX, waves/active #43105):
// what each reading must be is new-project-layout.mjs (`layoutFaults`); the pictures are new-project-clean-shots.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { at } from "./input-counter-sizing.mjs";
import { CAPSULED, MEASURE, SHEET, VIEWS, capsuledFaults, layoutFaults } from "./new-project-layout.mjs";

/**
 * The app on a hub told whether to offer capsules (`craft/which.ts`). With them, as every hub is unless told otherwise, no
 * role has a Pill Pal and its words take the pal's place; without them each role's pal stands beside its words.
 */
async function opened(t, v, capsules) {
  const had = process.env.PILL_DEMO_HUB_ENV;
  process.env.PILL_DEMO_HUB_ENV = JSON.stringify({ PILL_HUB_FEATURES: capsules ? "capsules" : "-capsules" });
  try {
    return await openApp({ width: v.width, height: v.height, hover: !v.finger, signal: t.signal });
  } finally {
    if (had === undefined) delete process.env.PILL_DEMO_HUB_ENV;
    else process.env.PILL_DEMO_HUB_ENV = had;
  }
}

const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const OPEN = `(document.querySelector('.rail button.npr') ? (document.querySelector('.rail button.npr').click(), true) : (window.__pillNewProject?.open(), true))`;

for (const v of VIEWS) {
  test(`New project: two start edges, the roles stacked, their controls on one line and one height: ${v.view} (${v.width}x${v.height}, ${v.finger ? "a finger" : "a mouse"})`, async (t) => {
    const app = await opened(t, v, false);
    try {
      for (const mode of ["ink", "paper"]) {
        await at(app, { ...v, mode, hash: "", ready: `typeof __pill !== 'undefined' && __pill.the().status.caughtUp` });
        await app.run(OPEN);
        await app.until(`${SHEET}?.querySelectorAll('.np-role .nst').length === 2`, 15_000);
        // The second pal arrives a beat after the first; the sheet's way in plays out.
        await wait(700);
        await app.run(`(() => { document.activeElement?.blur?.(); return true; })()`);
        await wait(150);
        const m = await app.run(MEASURE);
        assert.deepEqual(layoutFaults(m, v), [], `${mode}: ${J(m)}`);
        // A long model name keeps the line: its chip ellipsizes, never wraps under (the desktop and the tablet).
        if (v.view !== "phone") {
          const long = await app.run(`(() => { const n = ${SHEET}.querySelector('.np-role[data-role=workhorse] .u-mp-chip-n'); if (!n) return null; n.textContent = 'claude-opus-5-5 with a much longer name than any model has'; return true; })()`);
          if (long) {
            await wait(100);
            const l = await app.run(MEASURE);
            assert.ok(Math.abs(l.workhorse.chipTop - l.workhorse.stTop) <= 2 && l.workhorse.chipRight <= l.workhorse.colRight + 0.5, `${mode} long name: ${J(l.workhorse)}`);
          }
        }
        await app.run(`${SHEET}?.querySelector('.u-sheet-x')?.click()`);
        await app.until(`!${SHEET}`, 10_000);
      }
    } finally {
      await app.close();
    }
  });
}

for (const v of VIEWS) {
  test(`New project beside capsules: no pal and no column kept for one, the controls on one line: ${v.view} (${v.width}x${v.height}, ${v.finger ? "a finger" : "a mouse"})`, async (t) => {
    const app = await opened(t, v, true);
    try {
      for (const mode of ["ink", "paper"]) {
        await at(app, { ...v, mode, hash: "", ready: `typeof __pill !== 'undefined' && __pill.the().status.caughtUp && document.documentElement.hasAttribute('data-capsule')` });
        await app.run(OPEN);
        await app.until(`${SHEET}?.querySelectorAll('.np-role .nst').length === 2`, 15_000);
        await wait(700);
        const m = await app.run(CAPSULED);
        assert.deepEqual(capsuledFaults(m, v), [], `${mode}: ${J(m)}`);
        await app.run(`${SHEET}?.querySelector('.u-sheet-x')?.click()`);
        await app.until(`!${SHEET}`, 10_000);
      }
    } finally {
      await app.close();
    }
  });
}
