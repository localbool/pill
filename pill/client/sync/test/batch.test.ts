// Many rows on screen at once cost one message each way, not one per row;
// a long list is grouped from a snapshot of a few fields, not from a
// subscription per member.

import { test } from "node:test";
import assert from "node:assert/strict";

import { Pill } from "../src/client.js";
import type { Port } from "../src/client.js";
import { Engine } from "../src/engine.js";
import { startLocal } from "../src/local.js";
import type { Picks, ToPage, ToWorker } from "../src/protocol.js";
import { StandIn, until } from "./hub.js";
import { KEEP_NOTHING } from "./util.js";

const quick = { waitFirst: 20, waitMost: 200, dialMost: 1_000 };

/** A page face over a port that only records what it is posted. */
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

test("ten thousand rows watched in one tick go to the worker as one message", async () => {
  const { pill, sent } = recorded();
  const rows = Array.from({ length: 10_000 }, (_, n) => ({ kind: "thread", key: `t${n}` }));
  const stop = pill.subMany(rows, () => {});
  assert.equal(sent.length, 0, "nothing is posted until the tick ends");
  await Promise.resolve();
  assert.equal(sent.length, 1);
  const m = sent[0]!;
  assert.equal(m.op, "subs");
  assert.equal((m as Extract<ToWorker, { op: "subs" }>).subs.length, 10_000);
  stop();
  await Promise.resolve();
  assert.equal(sent.length, 2);
  assert.equal((sent[1] as Extract<ToWorker, { op: "subs" }>).unsubs.length, 10_000);
});

test("a subscription made and let go in the same tick is never sent", async () => {
  const { pill, sent } = recorded();
  const stop = pill.watchRow("thread", "a", () => {});
  stop();
  await Promise.resolve();
  assert.equal(sent.length, 0);
});

test("subscriptions owed go before any other message, so the worker sees them in order", async () => {
  const { pill, sent } = recorded();
  pill.watchRow("thread", "a", () => {});
  pill.watchRow("thread", "b", () => {});
  void pill.send("thread.rename", { thread: "a", title: "x" });
  assert.deepEqual(
    sent.map((m) => m.op),
    ["subs", "cmd"],
  );
});

test("the worker answers a batch of subscriptions in one values message", async () => {
  const posted: ToPage[] = [];
  const engine = new Engine({ url: "ws://127.0.0.1:9/", token: "t", offline: true, post: (m) => posted.push(m) });
  await engine.start();
  posted.length = 0;
  engine.handle({
    op: "subs",
    subs: Array.from({ length: 5_000 }, (_, n) => ({ sub: n + 1, what: { row: { kind: "thread", key: `t${n}` } } })),
    unsubs: [],
  });
  const values = posted.filter((m) => m.op === "values");
  assert.equal(values.length, 1);
  assert.equal((values[0] as Extract<ToPage, { op: "values" }>).values.length, 5_000);
  // Let go, and made again, in one batch: one message again.
  posted.length = 0;
  engine.handle({ op: "subs", subs: [{ sub: 9_001, what: { row: { kind: "thread", key: "t1" } } }], unsubs: Array.from({ length: 5_000 }, (_, n) => n + 1) });
  assert.equal(posted.filter((m) => m.op === "values").length, 1);
  engine.stop();
});

test("against the hub: a long list grouped from a snapshot, its visible rows watched in one message each way", async () => {
  const hub = await StandIn.start();
  try {
    const world = await hub.ask("world", { threads: 3_000, items: 50, outcomes: 5, asks: 5 });
    const { pill, engine, close } = await startLocal({ url: hub.url, token: hub.token, ...quick });
    try {
      const spec = { kind: "thread", order: [{ field: "last_at", desc: true }, { field: "created_rev", desc: true }] };
      const fields = ["state", "snoozed_until"];
      let woke = 0;
      let latest: Picks | undefined;
      const stopPicks = pill.watchPicks(spec, fields, (p) => {
        woke++;
        latest = p;
      });
      await until(() => latest !== undefined && latest.keys.length >= 3_000, 10_000, "the snapshot");
      assert.equal(Object.keys(latest!.picked).length, latest!.keys.length);
      for (const k of latest!.keys.slice(0, 50)) {
        const p = latest!.picked[k]!;
        assert.deepEqual(Object.keys(p).filter((f) => !fields.includes(f)), [], "only the fields asked for");
      }

      // The rows on screen, and only those, in one message each way.
      const visible = latest!.keys.slice(0, 40);
      const postedBefore = pill.counts.posted;
      const valuesBefore = pill.counts.messages;
      const got = new Map<string, unknown>();
      const stopRows = pill.subMany(
        visible.map((key) => ({ kind: "thread", key })),
        (_kind, key, row) => got.set(key, row),
      );
      await until(() => got.size === visible.length, 5_000, "the visible rows");
      assert.equal(pill.counts.posted - postedBefore, 1, "one message to the worker");
      assert.equal(pill.counts.messages - valuesBefore, 1, "one message back");

      // A change to a field the snapshot does not carry leaves it asleep.
      const thread = world.first_threads[0] as string;
      const before = woke;
      await hub.cmd("thread.rename", { thread, title: "Renamed, nothing grouped by it" });
      await until(() => engine.copy.get("thread", thread)?.title === "Renamed, nothing grouped by it", 5_000, "the rename");
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(woke, before, "a rename does not wake the snapshot");

      // A field it carries wakes it.
      const until_ = Date.now() + 3_600_000;
      await hub.cmd("thread.snooze", { thread, until: until_ });
      await until(() => Number(latest!.picked[thread]?.snoozed_until ?? 0) === until_, 5_000, "the snooze in the snapshot");
      assert.ok(woke > before);

      stopRows();
      stopPicks();
    } finally {
      await close();
    }
  } finally {
    await hub.stop();
  }
});
