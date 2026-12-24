// What drawing takes on this device, measured (src/craft/stage.ts), with only the graphics chip stood in: asked for by a
// large stage about to open (`gauge`) or while the page is idle (`prepare`), a slow device is found out either way, and
// one slow moment is not one.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

globalThis.document ??= { createElement: () => ({}) };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A stage module of its own, on a chip that takes `per(n)` ms for a million looks at its nth picture. */
async function on(per) {
  const chip = (globalThis.__chip = { drawn: 0, slow: 0, looks: 0 });
  chip.draw = (cv, _scene, _look, spp) => ((chip.looks = (cv.width * cv.height * spp) / 1e6), true);
  chip.drained = async () => {
    // (the engine waits 400 ms for one at the most)
    const ms = Math.min(400, 1 + chip.looks * per(chip.drawn++));
    await sleep(ms);
    return ms;
  };
  const stage = await load("craft/stage", {
    "./engine": "const C = globalThis.__chip, draw = C.draw, drained = C.drained, ready = () => true, share = () => 1, tooSlow = () => void C.slow++, warm = (then) => then();",
    "./ring": "class Ring { rise = { set() {} }; play() { return { scene: { caps: [] } }; } }",
  });
  return { ...stage, chip };
}
/** The pictures one measuring takes: one for the chip to make ready, three small, two large. */
const ONCE = 6;

for (const per of [200, 400, 2000]) test(`a device that takes ${per} ms for a million looks is shown pictures, though it is a large stage that asks first`, async () => {
  const { gauge, prepare, chip } = await on(() => per);
  const from = performance.now();
  let doubted = 0;
  await gauge(() => true, () => (doubted ||= performance.now() - from));
  assert.equal(chip.slow, 1, "told once, by the time the stage would open");
  assert.ok(doubted > 0 && doubted < 300, `who waits is told in time to go on waiting: ${doubted.toFixed(0)} ms`);
  assert.ok(performance.now() - from < 3000, "before the flat ones would stand in anyway");
  const { drawn } = chip;
  prepare();
  await sleep(50);
  assert.deepEqual([chip.drawn, chip.slow], [drawn, 1], "known: not measured again");
});

test("a fast one is measured once, holds nothing up, and is drawn on", async () => {
  const { gauge, prepare, chip } = await on(() => 20);
  let doubted = 0;
  await gauge(() => true, () => doubted++);
  prepare();
  await sleep(50);
  assert.deepEqual([chip.drawn, chip.slow, doubted], [ONCE, 0, 0]);
});

test("one busy moment as it is measured: looked at once more, and drawn on", async () => {
  const { gauge, chip } = await on((n) => (n < ONCE ? 200 : 20));
  await gauge(() => true);
  assert.deepEqual([chip.drawn, chip.slow], [2 * ONCE, 0]);
});

test("left between the two looks, a slow one is still found out, once the page is idle", { timeout: 20_000 }, async () => {
  const { gauge, prepare, chip } = await on(() => 200);
  let here = true;
  await gauge(() => here, () => setTimeout(() => (here = false), 200));
  assert.equal(chip.slow, 0, "not on the first word of it");
  prepare();
  for (let i = 0; i < 100 && !chip.slow; i++) await sleep(100);
  assert.equal(chip.slow, 1);
});
