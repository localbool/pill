// Signing this device out here (`stop({ forget: true })`): the engine stops with no last save, its disk is closed,
// and the page is told once it is, so the copy it deletes next is never opened again by anything late (a save, a
// command kept, a route). A plain stop still saves last.

import "fake-indexeddb/auto";
import { test } from "node:test";
import assert from "node:assert/strict";

import { IdbDisk } from "../src/disk.js";
import { startLocal } from "../src/local.js";
import { StandIn } from "./hub.js";
import { sleep } from "./util.js";

const quick = { waitFirst: 20, waitMost: 200, dialMost: 1_000, saveEvery: 30 };

const named = async (name: string) => ((await indexedDB.databases()) as Array<{ name?: string }>).some((d) => d.name === name);

test("a sign-out stop closes the disk and says so: the copy deleted after it is never made again", async () => {
  const hub = await StandIn.start();
  try {
    const thread = (await hub.ask("thread", { title: "A thread" })).id as string;
    await hub.ask("say", { thread, count: 10, per_block: 5 });
    await hub.ask("pair", { token: "phone" });
    const phone = await startLocal({ url: hub.url, token: "phone", disk: new IdbDisk("signed-out-here"), ...quick });
    try {
      await sleep(150); // saved
      assert.ok(await named("pill-sync:signed-out-here"), "the copy was kept");
      await phone.pill.stop({ forget: true });
      assert.equal(phone.engine.stopped, true);
      // Anything late: a command made after the stop, a save asked for.
      void phone.pill.send("thread.rename", { thread, title: "After the sign-out" }).answer.catch(() => {});
      void phone.engine.saveNow();
      // The delete is never blocked by this engine, and nothing opens the copy again after it.
      const gone = await new Promise<string>((resolve) => {
        const r = indexedDB.deleteDatabase("pill-sync:signed-out-here");
        r.onsuccess = () => resolve("deleted");
        r.onblocked = () => resolve("blocked");
        r.onerror = () => resolve("failed");
      });
      assert.equal(gone, "deleted");
      await sleep(200);
      assert.equal(await named("pill-sync:signed-out-here"), false, "the copy was made again after its delete");
    } finally {
      await phone.close();
    }
    assert.equal(await named("pill-sync:signed-out-here"), false, "closing the page made it again");
  } finally {
    await hub.stop();
  }
});
