// A device whose access is taken away: its open line is cut at once with
// the reason, the client shows it signed out, forgets everything it held
// (in memory and on the device), dials no more, and sends nothing it held
// again. A device revoked while it was away is told so at its hello.

import "fake-indexeddb/auto";
import { test } from "node:test";
import assert from "node:assert/strict";

import { IdbDisk } from "../src/disk.js";
import { startLocal } from "../src/local.js";
import { LISTS } from "../src/lists.js";
import { StandIn, until } from "./hub.js";
import { assertEqualsRecord, sleep } from "./util.js";

const quick = { waitFirst: 20, waitMost: 200, dialMost: 1_000, saveEvery: 30 };

test("a device revoked while its line is open is cut off at once, shows it signed out, and forgets what it held", async () => {
  const hub = await StandIn.start();
  try {
    const project = (await hub.ask("project", { name: "A launch" })).id as string;
    const thread = (await hub.ask("thread", { project, title: "A thread" })).id as string;
    await hub.ask("say", { thread, count: 40, per_block: 10 });
    await hub.ask("pair", { token: "phone" });
    const phone = await startLocal({ url: hub.url, token: "phone", disk: new IdbDisk("revoked-phone"), ...quick });
    const desk = await startLocal({ url: hub.url, token: hub.token, ...quick });
    try {
      await assertEqualsRecord(hub, phone.engine);
      const list: string[][] = [];
      phone.pill.watchList(LISTS.discussions(project), (keys) => list.push(keys));
      const watch = phone.pill.watchThread(thread, () => {});
      await until(() => phone.pill.thread(thread)?.last === 40);
      await sleep(100); // saved

      // The device is revoked with its line open.
      const dialled = (await hub.ask("stats")).dialled as number;
      const revoked = await hub.ask("revoke", { token: "phone", reason: "the device was signed out" });
      assert.equal(revoked.cut, 1);
      await until(() => phone.pill.status.signedOut !== undefined, 3_000, "the phone shown signed out");
      assert.equal(phone.pill.status.line, "stopped");
      assert.equal(phone.pill.status.why, "the device was signed out");
      // A command made now is refused here and never sent.
      const sent = phone.pill.send("thread.rename", { thread, title: "From a revoked phone" });
      const answer = await sent.answer;
      assert.equal(answer.ok, false);
      if (!answer.ok) assert.equal(answer.rejected.why, "signed_out");
      assert.equal(phone.pill.status.waiting, 0);
      // Forgotten: the rows, the runs, what a screen shows.
      assert.equal(phone.engine.copy.size(), 0);
      assert.equal(phone.engine.threads.runs.size, 0);
      await until(() => list.at(-1)?.length === 0, 1_000, "the list emptied");
      assert.equal(phone.pill.thread(thread)?.pieces.length, 0);
      watch.stop();
      // It dials no more, and nothing it held is sent again.
      await sleep(600);
      assert.equal((await hub.ask("stats")).dialled, dialled, "a signed-out device dialled again");
      const record = await hub.ask("copy");
      assert.ok(!JSON.stringify(record.rows).includes("From a revoked phone"), "a command of a revoked device was applied");
      // The device's own database holds nothing.
      const disk = new IdbDisk("revoked-phone");
      assert.equal(await disk.loadFirst(), null);
      disk.close();

      // The other device goes on.
      await assertEqualsRecord(hub, desk.engine);
      assert.equal(desk.pill.status.signedOut, undefined);
    } finally {
      await phone.close();
      await desk.close();
    }
  } finally {
    await hub.stop();
  }
});

test("a device revoked while it was away is told at its hello, and its commands made offline are never sent", async () => {
  const hub = await StandIn.start();
  try {
    const thread = (await hub.ask("thread", { title: "A thread" })).id as string;
    await hub.ask("pair", { token: "tablet" });
    const first = await startLocal({ url: hub.url, token: "tablet", disk: new IdbDisk("revoked-tablet"), ...quick });
    await assertEqualsRecord(hub, first.engine);
    await hub.ask("offline", { on: true });
    await until(() => first.engine.line.state !== "open");
    first.pill.send("thread.rename", { thread, title: "Made offline" });
    await until(() => first.pill.status.waiting === 1);
    await first.close();

    await hub.ask("revoke", { token: "tablet" });
    await hub.ask("offline", { on: false });
    const second = await startLocal({ url: hub.url, token: "tablet", disk: new IdbDisk("revoked-tablet"), offline: true, ...quick });
    try {
      assert.ok(second.engine.copy.size() > 0, "it drew from the device first");
      second.engine.handle({ op: "online" });
      await until(() => second.pill.status.signedOut !== undefined, 3_000, "the tablet shown signed out");
      assert.equal(second.engine.copy.size(), 0);
      await sleep(200);
      const record = await hub.ask("copy");
      assert.ok(!JSON.stringify(record.rows).includes("Made offline"));
    } finally {
      await second.close();
    }
  } finally {
    await hub.stop();
  }
});
