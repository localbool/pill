// `onAnyDeliverableChanged` (`deliverableBus.ts`): a list hears of every deliverable said changed in its tab, by id, once
// a task however often it was said, whoever else listens; and the Deliverables screen listens by it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load } from "./ts.mjs";

const settle = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

test("each deliverable said changed is heard by id, once a task, with or without a surface showing it", async () => {
  const B = await load("deliverables/deliverableBus");
  const heard = [];
  const stop = B.onAnyDeliverableChanged((id) => heard.push(id));
  B.notifyDeliverableChanged("del_a");
  B.notifyDeliverableChanged("del_a");
  B.notifyDeliverableChanged("del_b");
  B.notifyDeliverableChanged(null);
  assert.deepEqual(heard, [], "a microtask after, as every surface");
  await settle();
  assert.deepEqual(heard, ["del_a", "del_b"]);

  // Found moved by a surface's own read: the surface is not asked to read again, a list is told.
  let surface = 0;
  const own = () => surface++;
  const off = B.onDeliverableChanged("del_c", own);
  B.deliverableSeen("del_c", "r1", false, own);
  B.deliverableSeen("del_c", "r2", true, own);
  await settle();
  assert.deepEqual([heard.at(-1), surface], ["del_c", 0]);

  // One that throws, on either side, keeps the word from nobody.
  const bad = B.onDeliverableChanged("del_c", () => {
    throw new Error("no");
  });
  const worse = B.onAnyDeliverableChanged(() => {
    throw new Error("no");
  });
  const more = [];
  const later = B.onAnyDeliverableChanged((id) => more.push(id));
  B.notifyDeliverableChanged("del_c");
  await settle();
  assert.deepEqual([heard.length, surface, more], [4, 1, ["del_c"]]);
  for (const end of [stop, off, bad, worse, later]) end();
  B.notifyDeliverableChanged("del_c");
  await settle();
  assert.deepEqual([heard.length, surface, more.length], [4, 1, 1], "let go, nobody hears");
});

test("the same function heard twice is let go one at a time", async () => {
  const B = await load("deliverables/deliverableBus");
  let n = 0;
  const fn = () => n++;
  const [a, b] = [B.onAnyDeliverableChanged(fn), B.onAnyDeliverableChanged(fn)];
  a();
  a();
  B.notifyDeliverableChanged("del_a");
  await settle();
  assert.equal(n, 1);
  b();
});

test("the Deliverables screen listens to the hub and to its tab", () => {
  const screen = readFileSync(new URL("../src/deliverables/DeliverablesIndex.tsx", import.meta.url), "utf8");
  assert.match(screen, /watchDeliverables\(project, /);
  assert.match(screen, /onAnyDeliverableChanged\(\(id\) => heard\(\[id\]\)\)/);
});
