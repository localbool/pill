// A page of older pieces that failed is not asked for again on every flush:
// pieces that come and windows sent leave it be; `more`, a page that comes,
// or a new line asks again, once. Driven without a hub: the line's sends are
// kept, and the hub's frames are read in by hand.

import { test } from "node:test";
import assert from "node:assert/strict";

import { Engine } from "../src/engine.js";
import type { ClientFrame, HubFrame, Piece } from "../src/frames.js";

const SIZE = { wire: 0, json: 0, heard: 0, readMs: 0 };
const THREAD = "thr_0706167696E670000000000000";

function rig() {
  const sent: ClientFrame[] = [];
  const engine = new Engine({ url: "ws://127.0.0.1:1/", token: "t", post: () => {}, offline: true, locks: null, saveEvery: 60_000 });
  // The line is never dialled: what it would send is kept.
  (engine.line as unknown as { send(f: ClientFrame): boolean }).send = (f) => {
    sent.push(f);
    return true;
  };
  engine.ready = true;
  const read = (f: HubFrame) => (engine as unknown as { frame(f: HubFrame, s: typeof SIZE): void }).frame(f, SIZE);
  const pages = () => sent.filter((f): f is Extract<ClientFrame, { t: "page" }> => f.t === "page");
  const settle = async () => {
    await Promise.resolve();
    await Promise.resolve();
    engine.flush();
  };
  return { engine, sent, read, pages, settle };
}

const piece = (seq: number): Piece => ({ seq, at: seq, block: seq, entry: { kind: "text", text: `p${seq}` } as never });

test("a failed page is not asked for again until `more`, which asks once", async () => {
  const { engine, read, pages, settle } = rig();
  try {
    engine.handle({ op: "sub", sub: 1, what: { thread: THREAD, limit: 200 } });
    // The open's answer: the run starts at 500, with older pieces before it.
    read({ t: "pieces", thread: THREAD, after: 500, pieces: [piece(501), piece(502)], live: true });
    await settle();
    assert.equal(pages().length, 1, "the window short of its limit asks for one page");
    const first = pages()[0]!;
    assert.equal(first.before, 501);

    read({ t: "failed", req: first.req, reason: "the node is down" });
    await settle();
    assert.equal(pages().length, 1, "a failed page is not asked for again at once");

    // Pieces that come, and windows sent with them, leave it be.
    for (let seq = 503; seq < 513; seq++) {
      read({ t: "piece", thread: THREAD, p: piece(seq) });
      await settle();
    }
    engine.flush();
    assert.equal(pages().length, 1, "live pieces ask for no page");

    // The reader asks: one page, from where it failed.
    engine.handle({ op: "more", sub: 1, count: 200 });
    await settle();
    assert.equal(pages().length, 2, "`more` asks again");
    assert.equal(pages()[1]!.before, 501);
    await settle();
    assert.equal(pages().length, 2, "once");

    // It fails again: nothing more until the next ask.
    read({ t: "failed", req: pages()[1]!.req, reason: "the node is down" });
    await settle();
    read({ t: "piece", thread: THREAD, p: piece(513) });
    await settle();
    assert.equal(pages().length, 2);
  } finally {
    engine.stop();
  }
});

test("a page that comes, or a new line, lets pages be asked for again", async () => {
  const { engine, read, pages, settle } = rig();
  try {
    engine.handle({ op: "sub", sub: 1, what: { thread: THREAD, limit: 200 } });
    read({ t: "pieces", thread: THREAD, after: 500, pieces: [piece(501)], live: true });
    await settle();
    read({ t: "failed", req: pages()[0]!.req, reason: "the node is down" });
    await settle();
    assert.equal(pages().length, 1);

    // A new line: the hello's greeting forgets the failure, and the hub's answer to the thread's open asks again.
    (engine as unknown as { greet(): ClientFrame[] }).greet();
    read({ t: "pieces", thread: THREAD, after: 501, pieces: [], live: true });
    await settle();
    assert.equal(pages().length, 2, "a new line asks again");

    // That page comes: the run starts earlier, and the next page is asked for from there.
    read({ t: "pieces", req: pages()[1]!.req, thread: THREAD, after: 400, pieces: [piece(500)] });
    await settle();
    assert.equal(pages().length, 3, "a page that comes asks for the next");
    assert.equal(pages()[2]!.before, 401);
  } finally {
    engine.stop();
  }
});

test("a refusal landing after a thread's last view closed keeps nothing of it (HC-M1 M4)", async () => {
  const { engine, read, pages, settle } = rig();
  const kept = () => {
    const inside = engine as unknown as { failedOpen: Map<string, string>; pageFailed: Map<string, number> };
    return { failedOpen: inside.failedOpen.has(THREAD), pageFailed: inside.pageFailed.has(THREAD) };
  };
  try {
    engine.handle({ op: "sub", sub: 1, what: { thread: THREAD, limit: 200 } });
    read({ t: "pieces", thread: THREAD, after: 500, pieces: [piece(501), piece(502)], live: true });
    await settle();
    assert.equal(pages().length, 1, "a page is asked for");
    const page = pages()[0]!;

    // While on screen, a refusal is kept (so the page is not asked for again at once).
    read({ t: "failed", thread: THREAD, req: 0, reason: "the node is down" });
    assert.deepEqual(kept(), { failedOpen: true, pageFailed: false });

    // The last view closes; the page's refusal and another open's are still on their way, and land after.
    engine.handle({ op: "unsub", sub: 1 });
    assert.deepEqual(kept(), { failedOpen: false, pageFailed: false }, "the close lets go of all of it");
    read({ t: "failed", req: page.req, reason: "the node is down" });
    read({ t: "failed", thread: THREAD, req: 0, reason: "the node is down" });
    await settle();
    assert.deepEqual(kept(), { failedOpen: false, pageFailed: false }, "a late refusal puts nothing back");
  } finally {
    engine.stop();
  }
});
