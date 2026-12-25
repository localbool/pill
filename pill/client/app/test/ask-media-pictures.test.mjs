// A picture an ask shows by the hash the hub keeps it under (`sha256:`), through the app's own picture cache
// (`pictures.ts`), nothing of it stood in for: read in its turn with the ask's other media, the ones near the screen
// first; drawn when its read was given up on and its answer comes after all; Source offline while there is no line to
// ask on, and read once there is one; drawn from the device with no line at all.

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadMany } from "./ts.mjs";

// The browser's Solid, so effects run (Node's export is the server build).
const SOLID = import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js");
const solid = await import(SOLID);
const stubs = {
  "solid-js": `import { createEffect, createRoot, createSignal, onCleanup, runWithOwner, untrack } from ${JSON.stringify(SOLID)};`,
  "./sync": "const { link, status, the } = globalThis.__hashed;",
  "../sync": "const { link, read } = globalThis.__hashed;",
  "../files/threadFile": "const { readKept, readWhole, readWholeBlob, nodeFor, extOf, PICTURE, MEDIA, safeMediaType, KEPT_PROBE } = globalThis.__hashed;",
  "../md/imageRef": "const { SVG, SVG_MOST, blobUrl, dropUrl, fileUrl, pictureType } = globalThis.__hashed;",
  "../deliverables/overlayStore": "const blobOfDataUrl = () => null;",
};

const H = (hex) => `sha256:${hex.padEnd(64, "0")}`;
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const SRC = `data:image/png;base64,${PNG}`;
const GIVEN = { media_type: "image/png", data: PNG };

const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle(n = 20) {
  for (let i = 0; i < n; i++) {
    solid.flush();
    await tick();
  }
}
async function until(check, what, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    solid.flush();
    if (check()) return;
    if (Date.now() > end) throw new Error(`not in time: ${what}`);
    await tick();
  }
}

/**
 * The device's picture store, holding `rows` by where each is kept: only what `readKept` reads (`get`), the rest
 * answered as an empty store would. One open connection.
 */
function deviceHolding(rows) {
  const request = (result, tx) => {
    const r = { result, onsuccess: null, onerror: null };
    setTimeout(() => {
      r.onsuccess?.({ target: r });
      setTimeout(() => tx?.oncomplete?.(), 0);
    }, 0);
    return r;
  };
  const db = {
    objectStoreNames: { contains: () => true },
    close: () => {},
    transaction: () => {
      const tx = { oncomplete: null, onabort: null, error: null };
      const objectStore = () => ({
        transaction: tx,
        get: (at) => request(rows.get(at), tx),
        put: (row) => request(void rows.set(row.at, row), tx),
        delete: (at) => request(void rows.delete(at), tx),
        clear: () => request(void rows.clear(), tx),
        index: () => ({ openCursor: () => request(null, tx) }),
      });
      return { objectStore };
    },
  };
  return { open: () => request(db) };
}

/** A client on a line that is `line`; the hub answers a picture with `answer(at, n)`, at once unless said. */
async function client({ line = "open", answer = () => GIVEN, device = null } = {}) {
  const [link, setLink] = solid.createSignal(line === "open" ? 1 : 0, { ownedWrite: true });
  const [status, setStatus] = solid.createSignal({ line }, { ownedWrite: true });
  const asked = [];
  if (device) globalThis.indexedDB = deviceHolding(device);
  else delete globalThis.indexedDB;
  globalThis.__hashed = {
    link,
    status,
    the: () => ({ picture: async (at) => (asked.push(at), answer(at, asked.length)) }),
    read: async () => {
      throw new Error("Not available.");
    },
    nodeFor: () => null,
    extOf: (path) => path.split(".").pop(),
    PICTURE: { png: "image/png" },
    MEDIA: {},
    safeMediaType: () => null,
    SVG: "image/svg+xml",
    SVG_MOST: 1024,
    dropUrl: () => {},
  };
  const [media, pictures] = await loadMany(["asks/askMedia", "pictures"], stubs);
  const mount = (at, priority = () => "high") => {
    let m;
    const dispose = solid.createRoot((d) => {
      m = media.useAskMedia(() => "thr_test", typeof at === "function" ? at : () => at, () => "image", () => undefined, () => null, priority);
      return d;
    });
    return { url: m.url, why: m.why, retry: m.retry, dispose };
  };
  return { media, pictures, asked, mount, count: () => setLink((n) => n + 1), say: (l) => setStatus({ line: l }) };
}

/** As `client`, each picture answered when the test says. */
async function gated(opts = {}) {
  const gates = new Map();
  const c = await client({ ...opts, answer: (at) => new Promise((resolve) => gates.set(at, resolve)) });
  const finish = async (at) => {
    await until(() => gates.has(at), `${at} asked for`);
    gates.get(at)(GIVEN);
    await settle();
  };
  return { ...c, finish };
}

/** Runs `run` with the 15 s a picture's read is given cut to 20 ms. */
async function hurried(run) {
  const real = globalThis.setTimeout;
  globalThis.setTimeout = (f, ms, ...rest) => real(f, ms === 15_000 ? 20 : ms, ...rest);
  try {
    return await run();
  } finally {
    globalThis.setTimeout = real;
  }
}

test("pictures by their hash take their turn: at most MEDIA_CONCURRENCY at once, those near the screen first", async () => {
  const c = await gated();
  const at = Array.from({ length: 6 }, (_, i) => H(`a${i}`));
  const [where, setWhere] = solid.createSignal("low", { ownedWrite: true });
  const views = [...at.slice(0, 4).map((a) => c.mount(a)), c.mount(at[4], () => "low"), c.mount(at[5], where)];
  await settle();
  assert.deepEqual(c.asked, at.slice(0, 4), "four at once");
  assert.deepEqual(c.media.mediaReads(), { running: 4, waiting: 2 });
  setWhere("high");
  await settle();
  await c.finish(at[0]);
  assert.equal(c.asked[4], at[5], "scrolled near: ahead of the one further away");
  for (const a of at.slice(1)) await c.finish(a);
  await until(() => views.every((v) => v.url() === SRC), "every one drawn");
  assert.equal(c.asked.length, 6, "each asked for once");
  assert.deepEqual(c.media.mediaReads(), { running: 0, waiting: 0 });
  // In memory now: drawn at once, taking no turn; and kept by the picture cache alone, never here too.
  const again = c.mount(at[0]);
  solid.flush();
  assert.equal(again.url(), SRC);
  for (const v of [...views, again]) v.dispose();
  await settle();
  assert.deepEqual(c.media.keptMedia(), { count: 0, bytes: 0 });
});

test("one scrolled away before its turn is never read", async () => {
  const c = await gated();
  const busy = [0, 1, 2, 3].map((i) => c.mount(H(`b${i}`)));
  const gone = c.mount(H("b9"));
  await settle();
  gone.dispose();
  for (let i = 0; i < 4; i++) await c.finish(H(`b${i}`));
  assert.ok(!c.asked.includes(H("b9")));
  assert.deepEqual(c.media.mediaReads(), { running: 0, waiting: 0 });
  for (const v of busy) v.dispose();
});

test("a picture whose read was given up on is drawn when its answer comes after all, with no other ask", () =>
  hurried(async () => {
    const c = await gated();
    const at = H("1a7e");
    const card = c.mount(at);
    const reading = c.mount(at);
    await until(() => card.why() === "Preview unavailable" && reading.why() === "Preview unavailable", "given up on");
    assert.deepEqual(c.media.mediaReads(), { running: 0, waiting: 0 }, "its turn given back meanwhile");
    await c.finish(at);
    for (const v of [card, reading]) {
      assert.equal(v.url(), SRC, "drawn");
      assert.equal(v.why(), "", "and no longer said to be unavailable");
    }
    assert.equal(c.asked.length, 1);
    card.dispose();
    reading.dispose();
  }));

test("one waiting its turn is drawn as another surface reads it, and gives its turn up", async () => {
  const c = await gated();
  const busy = [0, 1, 2, 3].map((i) => c.mount(H(`c${i}`)));
  const waits = c.mount(H("c9"));
  await settle();
  assert.equal(c.media.mediaReads().waiting, 1);
  c.pictures.seedPicture(H("c9"), "image/png", PNG);
  await until(() => waits.url() === SRC, "drawn from the other's");
  assert.equal(c.media.mediaReads().waiting, 0);
  assert.ok(!c.asked.includes(H("c9")));
  for (const v of [...busy, waits]) v.dispose();
});

test("a late answer reaches neither a view that moved on to another picture nor one that is gone", () =>
  hurried(async () => {
    const c = await gated();
    const [at, setAt] = solid.createSignal(H("d1"), { ownedWrite: true });
    const moved = c.mount(at);
    const gone = c.mount(H("d1"));
    await until(() => moved.why() === "Preview unavailable", "given up on");
    gone.dispose();
    setAt(H("d2"));
    await settle();
    await c.finish(H("d1"));
    assert.equal(moved.url(), null, "the picture it left is not drawn");
    assert.equal(gone.url(), null);
    await c.finish(H("d2"));
    await until(() => moved.url() === SRC, "its own is");
    moved.dispose();
  }));

test("with no line and nothing on the device: Source offline, read once the line opens", async () => {
  const c = await client({ line: "dialling" });
  const v = c.mount(H("e1"));
  await until(() => v.why() === "Source offline", "not said to be unavailable");
  assert.equal(c.asked.length, 0);
  c.say("open");
  c.count();
  await until(() => v.url() === SRC, "read once the line opened");
  assert.equal(v.why(), "");
  assert.equal(c.asked.length, 1);
  v.dispose();
});

test("the line counted before the status says it is open: read once it says so", async () => {
  const c = await client({ line: "dialling" });
  const v = c.mount(H("e2"));
  await until(() => v.why() === "Source offline", "offline");
  c.count();
  await settle();
  assert.equal(v.why(), "Source offline", "no line to ask on yet");
  c.say("open");
  await until(() => v.url() === SRC, "read once the status said so");
  assert.equal(c.asked.length, 1);
  v.dispose();
});

test("on the device already: drawn with no line, nothing asked", async () => {
  const at = H("f1");
  const c = await client({ line: "dialling", device: new Map([[at, { at, src: SRC, size: SRC.length, usedAt: Date.now() }]]) });
  const v = c.mount(at);
  await until(() => v.url() === SRC, "drawn from the device");
  assert.equal(v.why(), "");
  assert.equal(c.asked.length, 0);
  v.dispose();
  delete globalThis.indexedDB;
});

test("a picture the hub does not keep is still Preview unavailable with the line open, and not asked for again on it", async () => {
  const c = await client({
    answer: () => {
      throw new Error("no picture is kept there");
    },
  });
  const v = c.mount(H("f2"));
  await until(() => v.why() === "Preview unavailable", "said so");
  await settle();
  assert.equal(c.asked.length, 1);
  v.dispose();
});

// The engine fails what was in flight as the line drops, then says the line is down (`engine.ts` `lineState`).
for (const [order, drop] of [
  ["the read fails, then the status says so", async (c, fail) => (fail(), await settle(), c.say("offline"))],
  ["both at once", async (c, fail) => (fail(), c.say("offline"))],
  ["the status says so first", async (c, fail) => (c.say("offline"), await settle(), fail())],
]) {
  test(`the line dropping while a picture is read: Source offline, read again once it is back (${order})`, async () => {
    let fail;
    const c = await client({ answer: (_, n) => (n === 1 ? new Promise((_, no) => (fail = () => no(new Error("the line dropped")))) : GIVEN) });
    const v = c.mount(H("a11"));
    await until(() => c.asked.length === 1, "asked for");
    await drop(c, fail);
    await until(() => v.why() === "Source offline", "its source is offline, not the picture unavailable");
    await settle();
    assert.equal(v.why(), "Source offline");
    assert.equal(c.asked.length, 1, "not asked for with no line");
    c.count();
    await settle();
    assert.equal(v.why(), "Source offline", "no line to ask on yet");
    c.say("open");
    await until(() => v.url() === SRC, "read once the line is back");
    assert.equal(v.why(), "");
    assert.equal(c.asked.length, 2);
    v.dispose();
  });
}

test("the status alone saying the line went and came back reads again what failed with it", async () => {
  let fail;
  const c = await client({ answer: (_, n) => (n === 1 ? new Promise((_, no) => (fail = () => no(new Error("the line dropped")))) : GIVEN) });
  const v = c.mount(H("a12"));
  await until(() => c.asked.length === 1, "asked for");
  fail();
  c.say("offline");
  await until(() => v.why() === "Source offline", "offline");
  c.say("open");
  await until(() => v.url() === SRC, "read again");
  v.dispose();
});

test("a picture drawn stays drawn as the line goes", async () => {
  const c = await client();
  const v = c.mount(H("a13"));
  await until(() => v.url() === SRC, "drawn");
  c.say("offline");
  await settle();
  assert.equal(v.url(), SRC);
  assert.equal(v.why(), "");
  assert.equal(c.asked.length, 1);
  v.dispose();
});

test("signed out: a surface left waiting from before is given nothing read after it", () =>
  hurried(async () => {
    const c = await gated();
    const v = c.mount(H("a14"));
    await until(() => v.why() === "Preview unavailable", "given up on, still waiting for it");
    c.pictures.forgetPictures();
    c.pictures.seedPicture(H("a14"), "image/png", PNG);
    await settle();
    assert.equal(v.url(), null, "the next session's is not given to it");
    c.count();
    await until(() => v.url() === SRC, "read as any other once the line opens again");
    v.dispose();
  }));
