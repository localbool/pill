// A thread's files (thread/DeliverableCard.tsx `useThreadDeliverables`) are read by the thread id as the hub parses it
// (Thread.tsx `tid`): a malformed route id (a hand-typed or made-up link) asks the hub nothing, on open, when a turn
// settles or on the reread alike, since `deliverables.list` with an id the hub cannot parse is only ever refused.

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const J = JSON.stringify;
const SOLID = import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js");
const solid = await import(SOLID);
const { isThreadId } = await load("ids");

// Each `deliverables.list` asked, as the hub would get it.
const calls = (globalThis.__dlcTidCalls = []);
const { useThreadDeliverables } = await load("thread/DeliverableCard", {
  "solid-js": `import { For, Show, createEffect, createSignal, onCleanup, untrack } from ${J(SOLID)};`,
  "../sync": "const link = () => 0;",
  "../route": "const go = () => {}, phone = () => false, place = () => ({ project: null });",
  "../deliverables/hubBridge":
    "const listDeliverables = (args) => (globalThis.__dlcTidCalls.push(args), Promise.resolve({ deliverables: [{ id: `dlv-${args.thread}` }], more: false })), getDeliverable = () => Promise.reject(new Error(\"none\"));",
  "../deliverables/DeliverableView": "const DeliverableView = () => null;",
  "../deliverables/registry": "const hasNoPreview = () => false;",
  "../deliverables/viewport": "const useNearViewport = () => () => true;",
  "./besideStore": "const besideOf = () => null, openBeside = () => {}, sameTarget = () => false;",
  "../ui": "const Ic = () => null;",
  "../deliverables/release/releaseTypes": "const isReleaseDeliverable = () => false;",
  "./deliverablePlacement": "const keepRecords = (was, got) => got;",
  "../files/desktopNative": "const isLocalAbsolutePath = () => false, localNodeOr = (n, h) => h, mintedStage = (f) => f, useNativeFileDrag = () => ({ available: false, down: () => {}, staging: () => null, bind: () => {} });",
  "./thisComputer": "const useThisComputer = () => () => false;",
  "../shell/popout": "const canOpenNewWindow = () => false, capturePopoutClicks = () => {}, deliverablePopoutTarget = () => null, openInNewWindow = () => {}, takePopoutClick = () => false;",
});

const GOOD = "thr_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const REREAD_MS = 20_000;
const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle(n = 4) {
  for (let i = 0; i < n; i++) {
    solid.flush();
    await tick();
  }
}

/** The hook as Thread.tsx calls it: by `tid`, the route's id or null. */
function mount(route) {
  const [raw, setRaw] = solid.createSignal(route, { ownedWrite: true });
  const [moved, setMoved] = solid.createSignal(0, { ownedWrite: true });
  const tid = () => (isThreadId(raw()) ? raw() : null);
  let files;
  const dispose = solid.createRoot((d) => {
    files = useThreadDeliverables(tid, () => moved());
    return d;
  });
  return { files, setRaw, settleMoved: () => setMoved((n) => n + 1), dispose };
}

test("a malformed route id asks the hub for no files: not on open, a settle, nor the reread", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    calls.length = 0;
    const m = mount("thr_not-a-real-id");
    await settle();
    assert.deepEqual(calls, [], "on open");
    m.settleMoved();
    await settle();
    assert.deepEqual(calls, [], "a turn settled");
    mock.timers.tick(REREAD_MS);
    await settle();
    assert.deepEqual(calls, [], "the reread");
    assert.deepEqual(m.files.list(), []);
    m.dispose();
  } finally {
    mock.timers.reset();
  }
});

test("a thread id the hub parses is read as before; one changed to a malformed id is let go of and not asked", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    calls.length = 0;
    const m = mount(GOOD);
    await settle();
    assert.deepEqual(calls, [{ thread: GOOD, limit: 50 }], "on open");
    assert.deepEqual(m.files.list().map((d) => d.id), [`dlv-${GOOD}`]);
    mock.timers.tick(REREAD_MS);
    await settle();
    assert.equal(calls.length, 2, "the reread");
    m.setRaw("not-a-thread");
    await settle();
    assert.equal(calls.length, 2, "nothing asked for the malformed id");
    assert.deepEqual(m.files.list(), [], "the last thread's files let go of");
    m.settleMoved();
    mock.timers.tick(REREAD_MS);
    await settle();
    assert.equal(calls.length, 2, "nor on a settle or the reread");
    m.dispose();
  } finally {
    mock.timers.reset();
  }
});

test("while the page is hidden no reread is kept; shown again, the files are read at once and the reread runs, until the thread closes", async () => {
  const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const see = (state) => ((page.visibilityState = state), page.dispatchEvent(new Event("visibilitychange")));
  const had = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: page });
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    calls.length = 0;
    const m = mount(GOOD);
    await settle();
    mock.timers.tick(REREAD_MS);
    await settle();
    assert.equal(calls.length, 2, "on open, then the reread");
    see("hidden");
    mock.timers.tick(3 * REREAD_MS);
    await settle();
    assert.equal(calls.length, 2, "nothing while hidden");
    see("visible");
    await settle();
    assert.equal(calls.length, 3, "at once when shown");
    see("visible");
    await settle();
    assert.equal(calls.length, 3, "said again while shown: nothing more");
    mock.timers.tick(REREAD_MS);
    await settle();
    assert.equal(calls.length, 4, "one reread, never two");
    m.dispose();
    see("hidden");
    see("visible");
    mock.timers.tick(REREAD_MS);
    await settle();
    assert.equal(calls.length, 4, "nothing once the thread closed");
  } finally {
    mock.timers.reset();
    if (had) Object.defineProperty(globalThis, "document", had);
    else delete globalThis.document;
  }
});

test("Thread.tsx reads its files by the parsed id, as it reads its children", () => {
  const src = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../src/thread/Thread.tsx"), "utf8");
  assert.match(src, /const tid = \(\) => \(isThreadId\(props\.id\) \? props\.id : null\);/);
  assert.match(src, /useThreadDeliverables\(\s*tid,/);
  assert.match(src, /useChildThreadsLoaded\(\s*tid,/);
});
