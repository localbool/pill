// A watch's `stop` lets go once: a stale `stop` called again, after the same key was let go and watched anew, is a
// no-op and never takes the newer watch (its entry, its subscription, its listeners) with it. On a page that keeps
// nothing it let go of; what one that does keeps is `switching.test.ts`'s.

import { test } from "node:test";
import assert from "node:assert/strict";

import { Pill } from "../src/client.js";
import type { Port } from "../src/client.js";
import type { ToPage, ToWorker } from "../src/protocol.js";
import { KEEP_NOTHING } from "./util.js";

/** A page face over a port that records what it is posted and can be handed what the worker sends. */
function recorded(): { pill: Pill; sent: ToWorker[]; deliver(m: ToPage): void } {
  const sent: ToWorker[] = [];
  let listener: ((e: MessageEvent) => void) | null = null;
  const port: Port = {
    postMessage: (m) => sent.push(m as ToWorker),
    addEventListener: (_t, fn) => (listener = fn),
  };
  const pill = new Pill(port, KEEP_NOTHING);
  return { pill, sent, deliver: (m) => listener?.({ data: m } as MessageEvent) };
}

/** The subscriptions and unsubscriptions posted, in order, whatever message carried them. */
function subsOf(sent: ToWorker[]): { subs: number[]; unsubs: number[] } {
  const subs: number[] = [];
  const unsubs: number[] = [];
  for (const m of sent) {
    if (m.op === "sub") subs.push(m.sub);
    else if (m.op === "unsub") unsubs.push(m.sub);
    else if (m.op === "subs") {
      subs.push(...m.subs.map((s) => s.sub));
      unsubs.push(...m.unsubs);
    }
  }
  return { subs, unsubs };
}

test("a stale stop called twice after the key is watched again leaves the newer watch whole", async () => {
  const { pill, sent, deliver } = recorded();
  const seenOld: unknown[] = [];
  const seenNew: unknown[] = [];

  const stopOld = pill.watchRow("thread", "a", (row) => seenOld.push(row));
  await Promise.resolve();
  const first = subsOf(sent).subs[0]!;
  deliver({ op: "values", values: [{ sub: first, value: { id: "a", rev: 1 } }], rev: 1 });
  assert.deepEqual(pill.row("thread", "a"), { id: "a", rev: 1 });

  stopOld();
  await Promise.resolve();
  assert.deepEqual(subsOf(sent).unsubs, [first], "the first stop lets the subscription go");
  assert.equal(pill.row("thread", "a"), undefined);

  // The same key watched anew: a new subscription.
  const stopNew = pill.watchRow("thread", "a", (row) => seenNew.push(row));
  await Promise.resolve();
  const { subs } = subsOf(sent);
  assert.equal(subs.length, 2);
  const second = subs[1]!;
  assert.notEqual(second, first);

  // The stale stop again, twice: nothing happens.
  stopOld();
  stopOld();
  await Promise.resolve();
  assert.deepEqual(subsOf(sent).unsubs, [first], "no unsubscription is owed for the stale stop");

  // The newer watch still holds its entry and still hears its values.
  deliver({ op: "values", values: [{ sub: second, value: { id: "a", rev: 2 } }], rev: 2 });
  assert.deepEqual(pill.row("thread", "a"), { id: "a", rev: 2 });
  assert.deepEqual(seenNew, [{ id: "a", rev: 2 }]);
  assert.deepEqual(seenOld, [{ id: "a", rev: 1 }], "the stopped listener hears nothing more");

  // And lets go cleanly on its own stop, once.
  stopNew();
  stopNew();
  await Promise.resolve();
  assert.deepEqual(subsOf(sent).unsubs, [first, second]);
  assert.equal(pill.row("thread", "a"), undefined);
});

test("a stop called twice while another listener shares the key leaves the other listening", async () => {
  const { pill, sent, deliver } = recorded();
  const seenB: unknown[] = [];
  const stopA = pill.watchRow("thread", "a", () => {});
  const stopB = pill.watchRow("thread", "a", (row) => seenB.push(row));
  await Promise.resolve();
  const { subs } = subsOf(sent);
  assert.equal(subs.length, 1, "one subscription is shared");

  stopA();
  stopA();
  await Promise.resolve();
  assert.deepEqual(subsOf(sent).unsubs, []);
  deliver({ op: "values", values: [{ sub: subs[0]!, value: { id: "a", rev: 3 } }], rev: 3 });
  assert.deepEqual(seenB, [{ id: "a", rev: 3 }]);

  stopB();
  await Promise.resolve();
  assert.deepEqual(subsOf(sent).unsubs, [subs[0]]);
});

test("the revision a message of values brings is told once its rows are, until the listener stops", () => {
  const { pill, deliver } = recorded();
  const told: unknown[] = [];
  pill.watchRow("thread", "a", (row) => told.push(row));
  const stop = pill.onRows((rev) => told.push(rev));
  deliver({ op: "values", values: [{ sub: 1, value: { id: "a", rev: 4 } }], rev: 5 });
  deliver({ op: "values", values: [], rev: 6 });
  stop();
  deliver({ op: "values", values: [], rev: 7 });
  assert.deepEqual(told, [{ id: "a", rev: 4 }, 5, 6]);
});
