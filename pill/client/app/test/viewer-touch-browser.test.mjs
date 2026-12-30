// The file viewer with High Contrast off (itm_01MB04DX8ZT7267ERAEFA6QGJF), in the running app on the demo hub:
//
//   - under a finger the chosen tab of a Word file's Tracked changes is a pill: each corner of its face as far across as
//     down, half the face's height, and its target still 44px;
//   - the bar of an older revision, of a file with a proposal waiting, and of both, lays nothing over anything at any width
//     from 600px, with a long name, two figures in its numbers, or a save that failed; and the name keeps its 72px.
//
// Skipped where there is no built hub or no Chrome. The scenes are viewer-touch-shots.mjs's.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BAR, MAIN, MODES, STATES, THUMBS, VIEWS, hold, load, openRedline, openViewer } from "./viewer-touch-shots.mjs";

const skip = !(existsSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub")) && process.env.CHROME) && "needs target/release/pill-hub and CHROME";
const J = JSON.stringify;

for (const v of [...VIEWS, { view: "tablet on its side", width: 1194, height: 834, finger: true }])
  test(`${v.view}: the chosen tab is round, and nothing in the bar lies over anything`, { skip }, async (t) => {
    const app = await openViewer({ ...v, signal: t.signal });
    try {
      for (const mode of MODES) {
        await load(app, v, mode);
        await openRedline(app);
        const tabs = await app.run(THUMBS);
        assert.ok(tabs.length >= 2, `${mode}: both tracks have a chosen tab: ${J(tabs)}`);
        for (const c of tabs) {
          if (v.finger) assert.ok(c.target >= 43.5, `${mode}: ${c.words}: a finger's target: ${J(c)}`);
          for (const [across, down] of c.corners) assert.ok(Math.abs(across - down) < 0.1 && Math.abs(down - c.tall / 2) < 0.1, `${mode}: ${c.words}: an egg, not a pill: ${J(c)}`);
        }
      }
      for (const s of STATES) {
        await load(app, v, "ink");
        await s.open(app);
        const bars = [await app.run(BAR)];
        // A phone's is its window's width alone.
        if (v.width > 600) for (let w = Math.floor(await app.run(`document.querySelector(${J(MAIN)}).getBoundingClientRect().width`)); w >= 600; w -= 7) await hold(app, w), bars.push(await app.run(BAR));
        for (const b of bars) {
          assert.deepEqual(b.over, [], `${s.name} at ${b.surface}: ${J(b)}`);
          if (b.surface >= 600) assert.ok(b.least >= 2 && b.name >= 71, `${s.name} at ${b.surface}: room between, and a name to read: ${J(b)}`);
        }
      }
    } finally {
      await app.close();
    }
  });
