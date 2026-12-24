// Commands through the real feed: drawn at once, confirmed once, a refused
// one taken back with its reason; a line that drops between sending and the
// answer applies it once; commands made offline arrive in order.

import { test } from "node:test";
import assert from "node:assert/strict";

import { startLocal } from "../src/local.js";
import type { Row } from "../src/frames.js";
import { StandIn, until } from "./hub.js";
import { assertEqualsRecord, sleep } from "./util.js";

const quick = { waitFirst: 20, waitMost: 200, dialMost: 1_000 };

async function threadRow(hub: StandIn, id: string): Promise<Row | undefined> {
  const copy = await hub.ask("copy");
  return (copy.rows.threads as Array<{ kind: string; row: Row }>).find((r) => r.kind === "thread" && r.row.id === id)?.row;
}

test("a command shows at once, is confirmed once, and a refused one is taken back with its reason", async () => {
  const hub = await StandIn.start();
  try {
    const thread = (await hub.ask("thread", { title: "Before" })).id as string;
    const { pill, engine, close } = await startLocal({ url: hub.url, token: hub.token, ...quick });
    try {
      await pill.until((s) => s.caughtUp);
      const seen: Array<[string, boolean]> = [];
      const stop = pill.watchRow("thread", thread, (row, pending) => seen.push([row?.title as string, pending]));
      await until(() => seen.length > 0);
      assert.deepEqual(seen, [["Before", false]]);

      // Drawn at once: the next value, before any answer.
      const sent = pill.send("thread.rename", { thread, title: "After" });
      await until(() => seen.length > 1);
      assert.deepEqual(seen[1], ["After", true]);
      const answer = await sent.answer;
      assert.equal(answer.ok, true);
      await until(() => pill.pending("thread", thread) === false, 5_000, "the drawn row standing");
      assert.equal(pill.row("thread", thread)?.title, "After");
      assert.equal((await threadRow(hub, thread))?.title, "After");
      // Confirmed once: one answer, and the title never went back.
      assert.ok(seen.every(([title], i) => i === 0 || title === "After"), JSON.stringify(seen));

      // Refused because the row had moved on: taken back, with the reason.
      const refusals: string[] = [];
      pill.onRefused((a) => refusals.push(a.rejected.why));
      const n = seen.length;
      const stale = pill.send("thread.rename", { thread, title: "Too late" }, { expect: [{ row: { kind: "thread", id: thread }, rev: 1 }] });
      const no = await stale.answer;
      assert.equal(no.ok, false);
      if (!no.ok) {
        assert.equal(no.rejected.why, "expect");
        assert.ok(no.reason.length > 0);
      }
      await until(() => pill.row("thread", thread)?.title === "After" && !pill.pending("thread", thread));
      assert.deepEqual(seen.slice(n).map(([t]) => t), ["Too late", "After"]);

      // Always refused: only the hub says a queued message was delivered.
      await hub.cmd("thread.send", { thread, text: "Waiting" });
      await until(() => ((pill.row("thread", thread)?.queued as Row[]) ?? []).length === 1);
      const message = ((pill.row("thread", thread)!.queued as Row[])[0]!.id) as string;
      const lengths: Array<[number, boolean]> = [];
      const stopLengths = pill.watchRow("thread", thread, (row, pending) => lengths.push([(row?.queued as Row[]).length, pending]));
      const hubOnly = await pill.send("hub.queued_sent", { thread, message }).answer;
      assert.equal(hubOnly.ok, false);
      if (!hubOnly.ok) assert.equal(hubOnly.rejected.why, "hub_only");
      await until(() => ((pill.row("thread", thread)?.queued as Row[]) ?? []).length === 1 && !pill.pending("thread", thread));
      // Drawn as delivered at once, then put back.
      assert.deepEqual(lengths.slice(-2), [[0, true], [1, false]], JSON.stringify(lengths));
      stopLengths();
      assert.deepEqual(refusals, ["expect", "hub_only"]);
      assert.equal(engine.stats().waiting, 0);
      stop();
      await assertEqualsRecord(hub, engine);
    } finally {
      await close();
    }
  } finally {
    await hub.stop();
  }
});

test("the line drops between sending and the answer: the command is applied once", async () => {
  const hub = await StandIn.start();
  try {
    const thread = (await hub.ask("thread", { title: "A thread" })).id as string;
    const { pill, engine, close } = await startLocal({ url: hub.url, token: hub.token, ...quick });
    try {
      await pill.until((s) => s.caughtUp);
      // What the hub sends is lost from now on; what the client sends arrives.
      await hub.ask("hold");
      const sent = pill.send("thread.send", { thread, text: "Only once" });
      await until(async () => ((await threadRow(hub, thread))?.queued as Row[] | undefined)?.length === 1, 5_000, "the hub applying it");
      // Then the line drops. The client dials again and sends it again.
      await hub.ask("cut");
      const answer = await sent.answer;
      assert.equal(answer.ok, true);
      await sleep(200);
      const queued = (await threadRow(hub, thread))!.queued as Row[];
      assert.equal(queued.length, 1, "applied once");
      assert.equal(queued[0]!.text, "Only once");
      assert.ok((await hub.ask("stats")).dialled >= 2);
      await assertEqualsRecord(hub, engine);
      assert.equal((pill.row("thread", thread) ?? engine.read("thread", thread))!.queued instanceof Array, true);
    } finally {
      await close();
    }
  } finally {
    await hub.stop();
  }
});

test("the hub names the command each message came with: the member's same words from another device are never a send's copy", async () => {
  const hub = await StandIn.start();
  try {
    const thread = (await hub.ask("thread", { title: "A thread" })).id as string;
    // The hub's clock at the device's (#1771 N1): stamps land where the words alone cannot tell the two apart.
    await hub.ask("clock", { at: Date.now() });
    const { pill, engine, close } = await startLocal({ url: hub.url, token: hub.token, ...quick });
    try {
      await pill.until((s) => s.caughtUp);
      const drawn: Row[][] = [];
      const stop = pill.watchRow("thread", thread, (row) => drawn.push(((row?.queued as Row[]) ?? []).map((m) => ({ ...m }))));
      // What the hub sends is lost from now on: the phone's message comes with the catch-up, after this send was made.
      await hub.ask("hold");
      await hub.cmd("thread.send", { thread, text: "continue" });
      const sent = pill.send("thread.send", { thread, text: "continue" });
      await until(async () => ((await threadRow(hub, thread))?.queued as Row[] | undefined)?.length === 2, 5_000, "the hub applying both");
      await hub.ask("cut");
      assert.equal((await sent.answer).ok, true);
      await until(() => !pill.pending("thread", thread) && ((pill.row("thread", thread)?.queued as Row[]) ?? []).length === 2, 5_000, "the answer standing");
      const shown = ((pill.row("thread", thread)!.queued as Row[]) ?? []).map((m) => [m.id, m.cmd ?? null]);
      stop();

      const record = (await threadRow(hub, thread))!;
      const [phone, own] = record.queued as Row[];
      const sentWith = record.sent_with as Record<string, string>;
      assert.equal(sentWith[own!.id as string], sent.id, "the device's own message named with its command");
      assert.ok(typeof sentWith[phone!.id as string] === "string" && sentWith[phone!.id as string] !== sent.id, JSON.stringify(sentWith));
      // Both stamped by the hub's clock, set to the device's: inside the minute the words alone go by.
      for (const m of [phone!, own!]) assert.ok(Math.abs((m.at as number) - Date.now()) < 60_000, `stamped at ${m.at}`);
      // Listed once all along, and the phone's message never taken for this send's copy.
      for (const queue of drawn) {
        assert.ok(queue.length <= 2, JSON.stringify(drawn));
        assert.ok(!queue.some((m) => m.id === phone!.id && m.cmd !== undefined), JSON.stringify(drawn));
      }
      assert.deepEqual(shown, [[phone!.id, null], [own!.id, null]]);
      await assertEqualsRecord(hub, engine);
    } finally {
      await close();
    }
  } finally {
    await hub.stop();
  }
});

test("twenty commands made offline arrive in order", async () => {
  const hub = await StandIn.start();
  try {
    const thread = (await hub.ask("thread", { title: "A thread" })).id as string;
    const { pill, engine, close } = await startLocal({ url: hub.url, token: hub.token, ...quick });
    try {
      await pill.until((s) => s.caughtUp);
      await hub.ask("offline", { on: true });
      await until(() => engine.line.state !== "open");
      const answers = [];
      for (let n = 0; n < 20; n++) answers.push(pill.send("thread.send", { thread, text: `Message ${n}` }).answer);
      // Drawn at once, all twenty, with no line.
      const stop = pill.watchRow("thread", thread, () => {});
      await until(() => ((pill.row("thread", thread)?.queued as Row[]) ?? []).length === 20);
      assert.equal(pill.status.waiting, 20);
      await sleep(300);
      await hub.ask("offline", { on: false });
      engine.handle({ op: "online" });
      const all = await Promise.all(answers);
      assert.ok(all.every((a) => a.ok));
      const queued = (await threadRow(hub, thread))!.queued as Row[];
      assert.deepEqual(queued.map((m) => m.text), Array.from({ length: 20 }, (_, n) => `Message ${n}`));
      await until(() => !pill.pending("thread", thread));
      assert.deepEqual(((pill.row("thread", thread)!.queued as Row[]).map((m) => m.text)), queued.map((m) => m.text));
      stop();
      await assertEqualsRecord(hub, engine);
    } finally {
      await close();
    }
  } finally {
    await hub.stop();
  }
});
