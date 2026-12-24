// A thread with no pieces at all (made with no first message): the hub answers its open with an empty live `pieces`
// frame, and the window leaves loading at once, so the screen can draw it as new rather than wait forever.

import { test } from "node:test";
import assert from "node:assert/strict";

import { Engine } from "../src/engine.js";
import type { ClientFrame, HubFrame } from "../src/frames.js";
import type { Window } from "../src/protocol.js";

const SIZE = { wire: 0, json: 0, heard: 0, readMs: 0 };
const THREAD = "thr_06E657665725F72756E0000000";

test("an empty thread's window leaves loading on the open's empty answer", async () => {
  const sent: ClientFrame[] = [];
  const engine = new Engine({ url: "ws://127.0.0.1:1/", token: "t", post: () => {}, offline: true, locks: null, saveEvery: 60_000 });
  (engine.line as unknown as { send(f: ClientFrame): boolean }).send = (f) => {
    sent.push(f);
    return true;
  };
  // The line is up (a getter on the line): a thread with no run reads as loading only while it is.
  Object.defineProperty(engine.line, "open", { get: () => true });
  engine.ready = true;
  const read = (f: HubFrame) => (engine as unknown as { frame(f: HubFrame, s: typeof SIZE): void }).frame(f, SIZE);
  const win = () => (engine as unknown as { window(t: string, l: number): Window }).window(THREAD, 200);
  try {
    engine.handle({ op: "sub", sub: 1, what: { thread: THREAD, limit: 200 } });
    const open = sent.find((f) => f.t === "open");
    assert.ok(open, "the thread is opened");
    assert.equal((open as Extract<ClientFrame, { t: "open" }>).have, 0, "it holds nothing of it");
    assert.equal(win().loading, true, "loading until the hub answers");

    read({ t: "pieces", thread: THREAD, after: 0, pieces: [], live: true });
    // Let the engine flush as it would (pages go out only from a flush), so "no page asked" can fail.
    await Promise.resolve();
    await Promise.resolve();
    engine.flush();
    const w = win();
    assert.equal(w.loading, false, "read in: nothing more is coming");
    assert.equal(w.more, false, "nothing older to ask for");
    assert.equal(w.pieces.length, 0);
    assert.equal(w.failed, undefined);
    assert.equal(sent.filter((f) => f.t === "page").length, 0, "no page asked for a thread with nothing in it");
  } finally {
    engine.stop();
  }
});
