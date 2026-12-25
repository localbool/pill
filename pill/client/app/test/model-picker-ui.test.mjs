// `settle` (model-picker-ui.mjs): when a picker's box is at rest, from the samples a test's page would give it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { settle } from "./model-picker-ui.mjs";

/** An app whose box is at each of these `[top, bottom]` in turn, then stays at the last, in a window 844 tall. */
const boxes = (...at) => ({ run: async () => { const b = at.length > 1 ? at.shift() : at[0]; return b && [...b, 844]; } });
const held = (n, b) => Array.from({ length: n }, () => b);

test("a finger's sheet held under the window's foot is not at rest, however long it is held or from no box at all", async () => {
  assert.deepEqual((await settle(boxes([0, 0], ...held(20, [964, 1354]), [700, 1090], [454, 844]), "x")).at(-1), [454, 844]);
  assert.deepEqual((await settle(boxes(null, ...held(5, [964, 1354]), [454, 844]), "x")).at(-1), [454, 844]);
});

test("a sheet that slides rests where it stops; a popover that never moves rests where it stands", async () => {
  assert.deepEqual((await settle(boxes([700, 1090], [500, 890], [454, 844]), "x")).at(-1), [454, 844]);
  assert.deepEqual((await settle(boxes([200, 600]), "x")).at(-1), [200, 600]);
});

test("a sheet that never comes is given up on, where it was", async () => {
  assert.deepEqual((await settle(boxes([964, 1354]), "x", 400)).at(-1), [964, 1354]);
});
