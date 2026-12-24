// OPT-1 Review 1 M11: the engine's own overlay-aware `all(kind)` (`engine.ts` `rebuildOverlay`), through the real feed
// and `Engine.command`, never a fold of the test's own. An outcome closed while the task under it is dropped, both on
// their way: the close reads every task as the drop drew it (gone), so it is drawn Done at once, before either answer.
// Alone, with the task still owed, it draws nothing: the hub refuses it, and the screen never shows it Done.

import { test } from "node:test";
import assert from "node:assert/strict";

import { startLocal } from "../src/local.js";
import type { Row } from "../src/frames.js";
import { StandIn, until } from "./hub.js";

const quick = { waitFirst: 20, waitMost: 200, dialMost: 1_000 };

test("an outcome closed behind its task's drop is drawn Done at once; alone, with the task owed, it draws nothing", async () => {
  const hub = await StandIn.start();
  try {
    const project = (await hub.ask("project", { name: "Launch" })).id as string;
    const outcome = await hub.made("outcome.create", { project, title: "Ship the notes" });
    const item = await hub.made("item.file", { project, outcome, title: "Write the notes" });
    const { pill, close } = await startLocal({ url: hub.url, token: hub.token, ...quick });
    try {
      await pill.until((s) => s.caughtUp);
      // Watched, as the outcome's page and the task's row watch them (`pill.row` reads what is watched).
      const seen: Array<[string | null, boolean]> = [];
      const stop = pill.watchRow("outcome", outcome, (row: Row | null, pending: boolean) => seen.push([row ? String(row.state) : null, pending]));
      const stopItem = pill.watchRow("item", item, () => {});
      await until(() => pill.row("item", item)?.state === "open" && pill.row("outcome", outcome)?.state === "open", 10_000, "the task and its outcome in the copy");

      // Alone, the task still owed: nothing drawn, and the hub refuses it.
      const alone = await pill.send("outcome.close", { outcome }).answer;
      assert.equal(alone.ok, false, "the hub refuses an outcome with a task owed under it");
      assert.ok(seen.every(([state]) => state !== "done"), `never drawn Done: ${JSON.stringify(seen)}`);

      // Behind the drop, both waiting: drawn Done at once, marked as waiting on the hub.
      const before = seen.length;
      const drop = pill.send("item.drop", { item, note: "Covered elsewhere" });
      const shut = pill.send("outcome.close", { outcome });
      await until(() => seen.length > before, 5_000, "the outcome redrawn");
      assert.deepEqual(seen[before], ["done", true], JSON.stringify(seen.slice(before)));
      assert.ok(!pill.row("item", item), "the dropped task gone from the open tasks at once");
      assert.deepEqual([(await drop.answer).ok, (await shut.answer).ok], [true, true]);
      await until(() => !pill.pending("outcome", outcome), 10_000, "the hub's rows in");
      assert.equal(pill.row("outcome", outcome)?.state, "done");
      assert.ok(seen.slice(before).every(([state]) => state === "done"), `never drawn back open: ${JSON.stringify(seen.slice(before))}`);
      stop();
      stopItem();
    } finally {
      await close();
    }
  } finally {
    await hub.stop();
  }
});

test("a message sent to a thread that rests is in its queue once from Send on, under the command's id and then the hub's, and never draws it running", async () => {
  const hub = await StandIn.start();
  try {
    const thread = (await hub.ask("thread", { title: "Launch" })).id as string;
    const { pill, close } = await startLocal({ url: hub.url, token: hub.token, ...quick });
    try {
      await pill.until((s) => s.caughtUp);
      const seen: Array<{ state: string; ids: string[]; texts: unknown[] }> = [];
      const stop = pill.watchRow("thread", thread, (row: Row | null) => {
        const queued = (row?.queued as Row[] | undefined) ?? [];
        if (row) seen.push({ state: String(row.state), ids: queued.map((m) => String(m.id)), texts: queued.map((m) => m.text) });
      });
      await until(() => pill.row("thread", thread)?.state === "asleep", 10_000, "the thread in the copy");
      const before = seen.length;
      const sent = pill.send("thread.send", { thread, text: "Plan the launch" });
      await until(() => seen.length > before, 5_000, "the message drawn");
      assert.deepEqual(seen[before]!.ids, [sent.id], "the device's own copy, at once");
      assert.equal((await sent.answer).ok, true);
      await until(() => !pill.pending("thread", thread) && seen.at(-1)!.ids[0] !== sent.id, 10_000, "the hub's row in");
      // No turn is started here (the stand-in runs none): the row says so, for the page to draw what it waits for.
      for (const look of seen.slice(before)) assert.deepEqual([look.state, look.texts], ["asleep", ["Plan the launch"]], JSON.stringify(seen.slice(before)));
      stop();
    } finally {
      await close();
    }
  } finally {
    await hub.stop();
  }
});
