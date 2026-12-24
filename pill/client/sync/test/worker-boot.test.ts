// The worker's entry (`worker.ts`) never leaves the page waiting on a `ready` that cannot come: an engine that could
// not be made, or whose start fails before it is ready, says so (`boot_error`), so `Pill.start` fails and the page
// offers a reload; a later `init` starts one. A start that fails once the engine is ready is the engine's own, as
// before: no `boot_error` (the page has its engine), and the failure goes on unhandled. Each case loads the worker's
// module afresh, with a global scope (`self`) of the test's own; how a start ends is stood in for (`startOnce`).

import "fake-indexeddb/auto";
import { test } from "node:test";
import assert from "node:assert/strict";

import { Engine } from "../src/engine.js";
import type { ToPage } from "../src/protocol.js";
import { until } from "./hub.js";

let loads = 0;

/** The worker's module, loaded afresh over a scope the test plays: what it posted, and the page's messages to it. */
async function worker() {
  const posted: ToPage[] = [];
  const listeners = new Map<string, Array<(event: MessageEvent) => void>>();
  (globalThis as { self?: unknown }).self = {
    postMessage: (message: ToPage) => posted.push(message),
    addEventListener: (type: string, fn: (event: MessageEvent) => void) => listeners.set(type, [...(listeners.get(type) ?? []), fn]),
  };
  // A query of its own: a new instance of the module, with no engine yet.
  await import(`../src/worker.js?load=${++loads}`);
  const send = (data: unknown) => {
    for (const fn of listeners.get("message") ?? []) fn({ data } as MessageEvent);
  };
  const failures = () => posted.filter((m): m is Extract<ToPage, { op: "boot_error" }> => m.op === "boot_error");
  return { posted, send, failures };
}

const init = (name: string) => ({ op: "init", url: "wss://hub.example.com/", token: "t", name, offline: true });

test("an engine that cannot be made says so (`boot_error`), and the next init starts one", async () => {
  const w = await worker();
  // An init whose fields cannot be read: the engine is never made.
  const broken = { op: "init", token: "t", name: "worker-boot", offline: true };
  Object.defineProperty(broken, "url", {
    enumerable: true,
    get() {
      throw new Error("the init could not be read");
    },
  });
  w.send(broken);
  assert.equal(w.failures().length, 1, "the page is told");
  assert.match(w.failures()[0]!.message, /the init could not be read/);
  // Not stranded: a later init (the page loaded again) starts the engine, and it is ready.
  w.send(init("worker-boot"));
  await until(() => w.posted.some((m) => m.op === "status" && m.status.ready), 5_000, "ready");
  w.send({ op: "stop" });
});

/** Engine.start stood in for once, by `fn`: what the worker does with how a start ends, whatever made it end so. */
function startOnce(fn: (this: { ready: boolean }) => Promise<void>): () => void {
  const proto = Engine.prototype as unknown as { start: () => Promise<void> };
  const real = proto.start;
  proto.start = function (this: { ready: boolean }) {
    proto.start = real;
    return fn.call(this);
  };
  return () => {
    proto.start = real;
  };
}

test("a start that fails before the engine is ready says so (`boot_error`)", async () => {
  const restore = startOnce(async function () {
    throw new Error("the copy could not be read in time");
  });
  try {
    const w = await worker();
    w.send(init("worker-boot-async"));
    await until(() => w.failures().length > 0, 5_000, "boot_error");
    assert.match(w.failures()[0]!.message, /the copy could not be read in time/);
  } finally {
    restore();
  }
});

test("a start that fails once the engine is ready is the engine's own: no `boot_error`, and it goes on unhandled", async () => {
  // The test runner's own hook would count that failure against this test: set aside, and put back after, while the
  // test hears it itself.
  const unhandled: unknown[] = [];
  const heard = (e: unknown) => unhandled.push(e);
  const runners = process.listeners("unhandledRejection");
  process.removeAllListeners("unhandledRejection");
  process.on("unhandledRejection", heard);
  const restore = startOnce(async function () {
    this.ready = true;
    throw new Error("the second read failed");
  });
  try {
    const w = await worker();
    w.send(init("worker-boot-late"));
    await until(() => unhandled.length > 0, 5_000, "the failure, unhandled");
    assert.match(String((unhandled[0] as Error).message), /the second read failed/);
    assert.equal(w.failures().length, 0, "no boot_error once ready");
  } finally {
    restore();
    process.off("unhandledRejection", heard);
    for (const fn of runners) process.on("unhandledRejection", fn);
  }
});
