// Threads through the real feed: opened in the middle of a turn, every piece
// once and in order; closed, nothing more comes piece by piece; opened
// again, only what it lacks. Older pieces by range.

import { test } from "node:test";
import assert from "node:assert/strict";

import { startLocal } from "../src/local.js";
import type { Piece } from "../src/frames.js";
import type { Window } from "../src/protocol.js";
import { StandIn, until } from "./hub.js";
import { AT_ONCE, KEEP_NOTHING, sleep } from "./util.js";

const quick = { waitFirst: 20, waitMost: 200, dialMost: 1_000 };

function text(pieces: Piece[]): string {
  return pieces.map((p) => ((p.entry?.kind === "text" ? p.entry.text : "") as string) ?? "").join("");
}

/** The pieces hold every stored piece from `after` on, once and in order. */
function assertWhole(w: Window) {
  let next = w.after + 1;
  for (const p of w.pieces) {
    const first = p.first || p.seq;
    assert.equal(first, next, `a piece starting at ${first} where ${next} was next`);
    next = p.seq + 1;
  }
  assert.equal(next - 1, w.last);
}

test("a thread opened in the middle of a turn has every piece once and in order; closed it gets nothing more; opened again only what it lacks", async () => {
  const hub = await StandIn.start();
  try {
    const project = (await hub.ask("project", { name: "A launch" })).id as string;
    const thread = (await hub.ask("thread", { project, title: "Writing the plan" })).id as string;
    await hub.ask("say", { thread, count: 300, per_block: 25 });
    const { pill, engine, close } = await startLocal({ url: hub.url, token: hub.token, ...quick, closeGrace: AT_ONCE }, KEEP_NOTHING);
    try {
      await pill.until((s) => s.caughtUp);
      // The turn goes on: a piece every 2 ms, 600 of them, in one block.
      await hub.ask("stream", { thread, count: 600, every_ms: 2, block: 100 });
      await sleep(150);
      let woken = 0;
      const watch = pill.watchThread(thread, () => woken++, 100_000);
      await until(async () => (await hub.ask("last", { thread })).last === 900, 20_000, "the turn ending");
      await until(() => pill.thread(thread)?.last === 900, 10_000, "the last piece reaching the screen");
      let w = pill.thread(thread)!;
      assertWhole(w);
      assert.ok(w.live);
      const stored = await hub.ask("last", { thread, after: w.after });
      assert.equal(text(w.pieces), stored.text, "the text on screen is the thread's");
      // The streamed block is one piece on screen, joined as it came.
      assert.equal(w.pieces.filter((p) => p.block === 100).length, 1);
      assert.ok((engine.counts.types.piece ?? 0) > 100, "pieces came one by one");
      assert.equal(engine.threads.anew, 0, "no hole: the run never started anew");

      // Older pieces by range, to the thread's start.
      while (pill.thread(thread)!.after > 0) {
        const before = pill.thread(thread)!.after;
        watch.more(1_000);
        await until(() => pill.thread(thread)!.after < before, 5_000, "older pieces");
      }
      w = pill.thread(thread)!;
      assertWhole(w);
      assert.equal(text(w.pieces), (await hub.ask("last", { thread })).text);
      assert.ok(woken > 10);

      // Closed: nothing more comes piece by piece.
      watch.stop();
      await sleep(100);
      const pieceFrames = engine.counts.types.piece ?? 0;
      await hub.ask("say", { thread, count: 50, per_block: 10 });
      await sleep(400);
      assert.equal(engine.counts.types.piece ?? 0, pieceFrames, "a closed thread was sent pieces one by one");
      assert.equal(engine.threads.run(thread)?.live, false);

      // Opened again: only what it lacks, after what it holds.
      const held = engine.threads.run(thread)!.last;
      const piecesFrames = engine.counts.types.pieces ?? 0;
      const again = pill.watchThread(thread, () => {}, 100_000);
      await until(() => pill.thread(thread)?.last === 950, 5_000, "the pieces it lacked");
      assert.ok(held <= 950);
      assert.equal(engine.threads.anew, 0, "opened again it was sent only what follows what it held");
      assert.ok((engine.counts.types.pieces ?? 0) - piecesFrames <= 2);
      w = pill.thread(thread)!;
      assertWhole(w);
      assert.equal(text(w.pieces), (await hub.ask("last", { thread, after: w.after })).text);
      again.stop();
    } finally {
      await close();
    }
  } finally {
    await hub.stop();
  }
});

test("what an action was given and returned comes when asked, and a thread kept warm is held without being opened", async () => {
  const hub = await StandIn.start();
  try {
    const project = (await hub.ask("project", { name: "A launch" })).id as string;
    const hive = (await hub.ask("thread", { project, title: "Hive", hive: true })).id as string;
    await hub.ask("say", { thread: hive, count: 40, per_block: 10 });
    const seq = (await hub.ask("act", { thread: hive, block: 9, label: "Read the notes" })).last as number;
    const { pill, engine, close } = await startLocal({ url: hub.url, token: hub.token, ...quick });
    try {
      // A project's Hive is kept warm: its last pieces come unasked.
      await until(() => engine.threads.run(hive)?.last === seq, 5_000, "the Hive kept warm");
      assert.ok(engine.threads.isWarm(hive));
      const detail = (await pill.detail(hive, seq)) as { tool: string; exit_code: number };
      assert.equal(detail.tool, "read");
      assert.equal(detail.exit_code, 0);
      assert.equal(await pill.detail(hive, 1), null);
    } finally {
      await close();
    }
  } finally {
    await hub.stop();
  }
});

test("an account a thread's person must verify reaches a screen that has the thread open, and is kept nowhere", async () => {
  const hub = await StandIn.start();
  try {
    const project = (await hub.ask("project", { name: "A launch" })).id as string;
    const thread = (await hub.ask("thread", { project, title: "Writing the plan" })).id as string;
    await hub.ask("say", { thread, count: 3, per_block: 1 });
    const { pill, engine, close } = await startLocal({ url: hub.url, token: hub.token, ...quick });
    try {
      await pill.until((s) => s.caughtUp);
      const required = { thread, harness: "antigravity", reason: "Verify your account to continue.", verification_url: "https://accounts.google.com/v3/signin/continue?plt=one-time", credentials_cleared: true, expires_at: Date.now() + 60_000 };
      const got: unknown[] = [];
      const over: string[] = [];
      const stops = [pill.onVerificationRequired((v) => got.push(v)), pill.onVerificationCleared((t) => over.push(t))];
      assert.equal((await hub.ask("verification_required", required)).sent, 0, "no screen has it open");
      pill.watchThread(thread, () => {}, 100_000);
      await until(() => pill.thread(thread)?.live === true, 10_000, "the thread open");
      // The thread's own row comes apart from its pieces and may land after them: it belongs in the copy compared with.
      await until(() => !!engine.copy.rows.get("thread")?.has(thread) && !engine.copy.slim.has(thread), 5_000, "the thread's whole row");
      const before = engine.digest().digest;
      assert.equal((await hub.ask("verification_required", required)).sent, 1);
      await until(() => got.length > 0, 5_000, "the address on the page");
      assert.deepEqual(got, [required]);
      assert.equal((await hub.ask("verification_cleared", { thread })).sent, 1);
      await until(() => over.length > 0, 5_000, "its end on the page");
      assert.deepEqual(over, [thread]);
      assert.equal(engine.digest().digest, before, "not in the copy, nor in what is saved");
      assert.doesNotMatch(JSON.stringify(pill.thread(thread)), /one-time/);
      for (const stop of stops) stop();
    } finally {
      await close();
    }
  } finally {
    await hub.stop();
  }
});
