// New project's layout at the four sizes the owner uses it (itm_01MAC1VXYFHXX1ACW7J2S0RGXX, waves/active #43105):
// what each reading must be is new-project-layout.mjs (`layoutFaults`); the pictures are new-project-clean-shots.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { at } from "./input-counter-sizing.mjs";
import { CAPSULED, DRAWS, MEASURE, SHEET, UNRESTED, VIEWS, atRest, capsuledFaults, layoutFaults, rested } from "./new-project-layout.mjs";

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
// Something to open it with: the rail's +, or the opener, whose own part of the app loads after the page. Pressed before
// either is there, nothing opens.
const OPENER = `!!(document.querySelector('.rail button.npr') || window.__pillNewProject)`;
const OPEN = `(document.querySelector('.rail button.npr') ? (document.querySelector('.rail button.npr').click(), true) : (window.__pillNewProject?.open(), true))`;

for (const v of VIEWS) {
  test(`New project: two start edges, the roles stacked, their controls on one line and one height: ${v.view} (${v.width}x${v.height}, ${v.finger ? "a finger" : "a mouse"})`, async (t) => {
    const app = await opened(t, v, false);
    try {
      for (const mode of ["ink", "paper"]) {
        // With motion reduced: a pal's jump and the sheet's way in play out frame by frame, and a busy machine with no GPU
        // draws less than one a second. Where they come to rest is the same; that a jump never moves a pal out of its
        // place is pillpal-click.test.mjs's to check, with motion on.
        await at(app, { ...v, mode, hash: "", still: true, ready: `typeof __pill !== 'undefined' && __pill.the().status.caughtUp && ${OPENER}` });
        await app.run(OPEN);
        await app.until(`${SHEET}?.querySelectorAll('.np-role .nst').length === 2`, 15_000);
        await app.run(`(() => { document.activeElement?.blur?.(); return true; })()`);
        // Both pals' pictures in, where this browser draws any. A machine with no GPU, busy, may take longer than this over
        // a first picture: read with its capsule then, which holds the same place.
        const m = await app.until(rested(await app.run(DRAWS)), 10_000).catch(async () => {
          console.log(`${v.view} ${mode}: read before both pals' pictures were in`);
          return app.until(rested(false), 20_000).catch(async () => assert.fail(`${mode}: never at rest: ${J(await app.run(UNRESTED))}`));
        });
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
        await at(app, { ...v, mode, hash: "", still: true, ready: `typeof __pill !== 'undefined' && __pill.the().status.caughtUp && document.documentElement.hasAttribute('data-capsule') && ${OPENER}` });
        await app.run(OPEN);
        await app.until(`${SHEET}?.querySelectorAll('.np-role .nst').length === 2`, 15_000);
        const m = await app.until(atRest(CAPSULED), 20_000);
        assert.deepEqual(capsuledFaults(m, v), [], `${mode}: ${J(m)}`);
        await app.run(`${SHEET}?.querySelector('.u-sheet-x')?.click()`);
        await app.until(`!${SHEET}`, 10_000);
      }
    } finally {
      await app.close();
    }
  });
}
