// A queued message moved in line through the real feed (`thread.queued_move`): drawn in its new place at once, before
// the hub answers, and standing once it does; moves sent one behind another land as drawn; a refused one is taken
// back, the queue drawn as the hub has it.

import { test } from "node:test";
import assert from "node:assert/strict";

import { startLocal } from "../src/local.js";
import type { Row } from "../src/frames.js";
import { StandIn, until } from "./hub.js";
import { assertEqualsRecord } from "./util.js";

const quick = { waitFirst: 20, waitMost: 200, dialMost: 1_000 };

async function hubQueue(hub: StandIn, id: string): Promise<string[]> {
  const copy = await hub.ask("copy");
  const row = (copy.rows.threads as Array<{ kind: string; row: Row }>).find((r) => r.kind === "thread" && r.row.id === id)?.row;
  return ((row?.queued as Row[] | undefined) ?? []).map((m) => String(m.id));
}

test("a queued message moved is drawn in its new place at once, stands once answered, and a refused move is taken back", async () => {
  const hub = await StandIn.start();
  try {
    const thread = (await hub.ask("thread", { title: "Queue order" })).id as string;
    for (const text of ["first", "second", "third", "fourth"]) await hub.cmd("thread.send", { thread, text });
    const { pill, engine, close } = await startLocal({ url: hub.url, token: hub.token, ...quick });
    try {
      await pill.until((s) => s.caughtUp);
      const ids = () => ((pill.row("thread", thread)?.queued as Row[] | undefined) ?? []).map((m) => String(m.id));
      const texts = () => ((pill.row("thread", thread)?.queued as Row[] | undefined) ?? []).map((m) => String(m.text));
      // Watched, as the strip on screen watches it.
      const seen: Array<[string[], boolean]> = [];
      const stop = pill.watchRow("thread", thread, (row, pending) => seen.push([((row?.queued as Row[]) ?? []).map((m) => String(m.id)), pending]));
      await until(() => ids().length === 4, 10_000, `the four queued: ${JSON.stringify({ copy: pill.row("thread", thread), hub: await hubQueue(hub, thread) })}`);
      const [a, b, c, d] = ids() as [string, string, string, string];
      assert.deepEqual(texts(), ["first", "second", "third", "fourth"]);

      // Drawn at once: the next order, marked as waiting on the hub, before any answer.
      const before = seen.length;
      const sent = pill.send("thread.queued_move", { thread, message: d, to: 0 });
      await until(() => seen.length > before);
      assert.deepEqual(seen[before], [[d, a, b, c], true]);
      assert.equal((await sent.answer).ok, true);
      await until(() => !pill.pending("thread", thread));
      assert.deepEqual(ids(), [d, a, b, c]);
      assert.deepEqual(await hubQueue(hub, thread), [d, a, b, c]);
      // Never drawn back in the old order on the way.
      assert.ok(seen.slice(before).every(([order]) => order.join() === [d, a, b, c].join()), JSON.stringify(seen));

      // Moves sent one behind another, none answered yet: each drawn over the one before, and the hub ends the same.
      const one = pill.send("thread.queued_move", { thread, message: a, to: 3 });
      const two = pill.send("thread.queued_move", { thread, message: b, to: 0 });
      await until(() => ids().join() === [b, d, c, a].join(), 5_000, "drawn, the second over the first");
      assert.deepEqual([(await one.answer).ok, (await two.answer).ok], [true, true]);
      await until(() => !pill.pending("thread", thread));
      assert.deepEqual(ids(), [b, d, c, a]);
      assert.deepEqual(await hubQueue(hub, thread), [b, d, c, a]);

      // Past the end: last, as the hub clamps it.
      assert.equal((await pill.send("thread.queued_move", { thread, message: b, to: 40 }).answer).ok, true);
      await until(() => !pill.pending("thread", thread));
      assert.deepEqual(ids(), [d, c, a, b]);
      assert.deepEqual(await hubQueue(hub, thread), [d, c, a, b]);

      // Refused (the row moved on since): drawn moved, then put back as the hub has it.
      const refusals: string[] = [];
      pill.onRefused((r) => refusals.push(r.rejected.why));
      const n = seen.length;
      const stale = pill.send("thread.queued_move", { thread, message: b, to: 0 }, { expect: [{ row: { kind: "thread", id: thread }, rev: 1 }] });
      const no = await stale.answer;
      assert.equal(no.ok, false);
      await until(() => !pill.pending("thread", thread));
      assert.deepEqual(ids(), [d, c, a, b], "taken back");
      const orders = seen
        .slice(n)
        .map(([order]) => order.join())
        .filter((o, i, all) => i === 0 || o !== all[i - 1]);
      assert.deepEqual(orders, [[b, d, c, a].join(), [d, c, a, b].join()], JSON.stringify(seen.slice(n)));
      assert.deepEqual(refusals, ["expect"]);

      // A message the queue no longer holds: refused by the hub, and nothing was drawn for it.
      await hub.cmd("thread.queued_cancel", { thread, message: c });
      await until(() => !ids().includes(c));
      const m = seen.length;
      const gone = await pill.send("thread.queued_move", { thread, message: c, to: 0 }).answer;
      assert.equal(gone.ok, false);
      await until(() => !pill.pending("thread", thread));
      assert.deepEqual(ids(), [d, a, b]);
      assert.ok(seen.slice(m).every(([order]) => order.join() === [d, a, b].join()), JSON.stringify(seen.slice(m)));

      stop();
      assert.equal(engine.stats().waiting, 0);
      await assertEqualsRecord(hub, engine);
    } finally {
      await close();
    }
  } finally {
    await hub.stop();
  }
});
