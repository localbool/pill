// When the composer's sync is fetched and started (`composerSyncLater.ts`): once, and never after this device signed
// out. That no launch asks for it, nor a hub that offers neither part, is boot-launch.test.mjs's.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const { startsOnce } = await load("composerSyncLater", {
  "./drafts": "const onDraftsWiped = () => () => {};",
  "./features": "const hasFeature = () => false;",
});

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
