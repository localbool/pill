// When the composer's sync is fetched and started (`composerSyncLater.ts`): once, in its turn after the launch or when the
// hub comes to offer it, and never after this device signed out. That no launch asks for it, and that it is the first to
// come after one, is boot-launch.test.mjs's.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

// The browser build of Solid (the package's `node` export is its server build, which tracks nothing).
const SOLID = import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js");
const { createRoot, createSignal, flush } = await import(SOLID);
const wipes = (globalThis.__syncLaterWiped = new Set());
const { startsOnce, syncSlot } = await load("composerSyncLater", {
  "solid-js": `import { createEffect, createSignal, untrack } from ${JSON.stringify(SOLID)};`,
  "./drafts": "const onDraftsWiped = (fn) => (globalThis.__syncLaterWiped.add(fn), () => {});",
  "./features": "const hasFeature = () => false;",
});
const { ahead } = await load("shell/ahead");

/** A chunk that comes as `come` is called, with how often it was asked for and started. */
function chunk() {
  const said = { asked: 0, started: 0 };
  let come;
  const load = () => (said.asked++, new Promise((r) => (come = () => r({ startComposerSync: () => void said.started++ }))));
  return { said, load, come: () => come() };
}

test("offered, it is fetched and started once, however often it is offered", async () => {
  const c = chunk();
  const sync = startsOnce(c.load);
  assert.deepEqual(c.said, { asked: 0, started: 0 });
  const first = sync.offered();
  await sync.offered();
  assert.deepEqual(c.said, { asked: 1, started: 0 });
  c.come();
  await first;
  await sync.offered();
  assert.deepEqual(c.said, { asked: 1, started: 1 });
});

test("signed out first, it is never fetched; signed out as it is on its way, never started", async () => {
  const c = chunk();
  const sync = startsOnce(c.load);
  sync.wiped();
  await sync.offered();
  assert.deepEqual(c.said, { asked: 0, started: 0 });

  const late = chunk();
  const other = startsOnce(late.load);
  const going = other.offered();
  other.wiped();
  late.come();
  await going;
  assert.deepEqual(late.said, { asked: 1, started: 0 });
});

/** The place in the first wave over a chunk, on a hub that offers it or not (`offer`), mounted as the app is drawn. */
function slotOf(offers, load) {
  const c = chunk();
  const [offered, setOffered] = createSignal(offers);
  const slot = syncSlot(load ?? c.load, offered);
  wipes.clear();
  let gone;
  createRoot((dispose) => ((gone = dispose), slot.mount()));
  flush();
  return { ...c, ...slot, gone, offer: (on) => (setOffered(on), flush()), wipe: () => wipes.forEach((fn) => fn()) };
}
const tick = () => new Promise((r) => setImmediate(r));

test("offered: nothing before its turn; in its turn fetched and started once, the part after it waiting for that", async () => {
  const s = slotOf(true);
  await tick();
  assert.deepEqual([s.said, s.part.here()], [{ asked: 0, started: 0 }, false], "offered alone, before its turn");
  let done = false;
  const turn = s.part.preload().then(() => (done = true));
  flush();
  await tick();
  assert.deepEqual([s.said, done], [{ asked: 1, started: 0 }, false]);
  s.come();
  await turn;
  assert.deepEqual(s.said, { asked: 1, started: 1 });
  flush();
  assert.equal(s.part.here(), true);
  // Asked for again, or offered again (the line lost and back): the same one.
  await s.part.preload();
  s.offer(false);
  s.offer(true);
  await tick();
  assert.deepEqual(s.said, { asked: 1, started: 1 });
  s.gone();
});

test("not offered: its turn fetches nothing and holds up none; offered later, it is fetched and started then", async () => {
  const s = slotOf(false);
  await s.part.preload();
  flush();
  await tick();
  assert.deepEqual([s.said, s.part.here()], [{ asked: 0, started: 0 }, true]);
  s.offer(true);
  await tick();
  assert.equal(s.said.asked, 1);
  s.come();
  await tick();
  assert.deepEqual(s.said, { asked: 1, started: 1 });
  s.gone();
});

test("signed out before its turn, never fetched, offered again or not; signed out as it is on its way, never started", async () => {
  const s = slotOf(true);
  s.wipe();
  await s.part.preload();
  s.offer(false);
  s.offer(true);
  await tick();
  assert.deepEqual(s.said, { asked: 0, started: 0 });
  s.gone();

  const late = slotOf(true);
  const turn = late.part.preload();
  flush();
  late.wipe();
  late.come();
  await turn;
  await tick();
  assert.deepEqual(late.said, { asked: 1, started: 0 });
  late.gone();
});

test("drafts wiped while the page was still the sign-in page stop nothing: signed in with no reload, it starts", async () => {
  const c = chunk();
  const slot = syncSlot(c.load, () => true);
  wipes.forEach((fn) => fn());
  wipes.clear();
  createRoot(() => slot.mount());
  const turn = slot.part.preload();
  c.come();
  await turn;
  assert.deepEqual(c.said, { asked: 1, started: 1 });
});

test("first in the wave, a chunk that fails to come is said, and the part after it still comes", async (t) => {
  const said = t.mock.method(console, "error", () => {});
  const s = slotOf(true, () => Promise.reject(new Error("no chunk")));
  let next = 0;
  const wave = ahead({ soon: [s.part, { here: () => false, preload: async () => void next++ }], later: () => [], test: true, settled: () => true, painted: async () => {} });
  wave.start();
  await wave.soonIn;
  assert.equal(next, 1);
  assert.ok(said.mock.callCount() >= 1);
  s.gone();
});
