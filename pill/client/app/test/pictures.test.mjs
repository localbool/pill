// Project icons load fast and always load: a picture read once is drawn at
// once from memory (no blank first), and after a reload from the device's
// store, line or no line; what the device lacks is asked of the hub when the
// line is open and asked again each time it opens, so an icon never stays a
// letter because the client opened before its line did. The hub saying no
// picture is kept there holds for that line only; saying it keeps no pictures
// holds for the session. Only PNG, JPEG, GIF or WebP whose first bytes say so
// is drawn or kept. The device keeps at most 256 pictures and 32 MiB, letting
// the least recently used go, and forgets everything on sign-out, a reload
// before that is done doing it first. An uploaded icon is drawn down to 256px
// when that makes it smaller.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

// The browser's Solid, so effects run (Node's export is the server build).
const SOLID = import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js");
const solid = await import(SOLID);
const stubs = {
  "solid-js": `import { createEffect, createRoot, createSignal, runWithOwner, untrack } from ${JSON.stringify(SOLID)};`,
  "./sync": "const { link, status, the } = globalThis.__pictures;",
};

const DAY = 24 * 60 * 60 * 1000;
const b64 = (bytes) => Buffer.from(bytes).toString("base64");
/** Where the hub keeps a picture: `sha256:` and 64 hex digits. */
const H = (hex) => `sha256:${hex.padEnd(64, "0")}`;
/** The smallest PNG there is, and others with the right first bytes. */
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const JPEG = b64([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00]);
const GIF = b64(Buffer.concat([Buffer.from("GIF89a"), Buffer.from([1, 0, 1, 0, 0, 0, 0, 0x2c])]));
const WEBP = b64(Buffer.concat([Buffer.from("RIFF"), Buffer.from([26, 0, 0, 0]), Buffer.from("WEBPVP8L"), Buffer.alloc(8)]));
/** A PNG the hub would give for `at`: a real PNG's bytes, then `at`'s, so each is its own. */
const pngOf = (at) => b64(Buffer.concat([Buffer.from(PNG, "base64"), Buffer.from(at)]));
const srcOf = (at) => `data:image/png;base64,${pngOf(at)}`;

const tick = () => new Promise((r) => setTimeout(r, 0));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function settle(n = 30) {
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
/** A promise and its resolve, for a hub that answers when told. */
function later() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}

/**
 * Just enough IndexedDB for the device's store: one database, an object store by key path, an index walked newest
 * first, transactions that complete when their requests have, abort. Each open answers with a connection of its own;
 * once `close()` is called on one, it refuses new transactions (those begun before it still finish), as a real one
 * does. `openDelays` holds each open back that many ms in turn (`null`: it never answers, as a hung WebKit store;
 * `"error"` or `"blocked"`: it fails at once, as a refused or blocked open does); `getDelay` holds each read back;
 * `holdClears()` holds every clear asked from then on until `releaseClear()` lets the oldest held go (`heldClears()`
 * counts them; `stats.cleared` counts the clears done); `quotaOnce` fails the next put as a full device does, calling `onQuota` as it does; `closing(n)` makes the next `n`
 * transactions refused, as a connection that is closing refuses them; `failClears(n)` aborts the next `n` clears, as a
 * backing store's error does; `lose()` closes the newest connection still open under the client (as WebKit does to a
 * backgrounded page): it fires `onclose`, and that connection refuses every transaction from then on. False when none is.
 */
function fakeIndexedDB({ openDelays = [], getDelay = 0, quotaOnce = false, onQuota = () => {} } = {}) {
  const dbs = new Map();
  const stats = { opens: 0, gets: 0, puts: 0, closed: 0, refused: 0, cleared: 0 };
  let refuseNext = 0;
  let clearsFail = 0;
  let holdingClears = false;
  /** Clears held by `holdClears()`, oldest first: each runs when `releaseClear()` lets it go. */
  const held = [];
  /** Every connection opened, oldest first: `lose()` closes the newest still open. */
  const conns = [];
  const later = (f, ms = 0) => setTimeout(f, ms);
  const sortedBy = (rows, field, dir) => [...rows.values()].sort((a, b) => (dir === "prev" ? b[field] - a[field] : a[field] - b[field]));
  function transaction(db) {
    let pending = 0;
    let completing = false;
    let aborted = false;
    const t = { oncomplete: null, onabort: null, onerror: null, error: null };
    const check = () => {
      if (pending || completing || aborted) return;
      completing = true;
      later(() => {
        completing = false;
        if (!pending && !aborted) t.oncomplete?.();
      });
    };
    const request = (run, delay = 0, hold = false) => {
      const r = { result: undefined, error: null, onsuccess: null, onerror: null };
      pending++;
      const go = () => later(() => {
        if (aborted) return;
        try {
          r.result = run();
          r.onsuccess?.({ target: r });
        } catch (error) {
          r.error = error;
          t.error = error;
          aborted = true;
          r.onerror?.({ target: r });
          later(() => t.onabort?.());
          return;
        }
        pending--;
        check();
      }, delay);
      if (hold) held.push(go);
      else go();
      return r;
    };
    const s = db.stores.get("pictures");
    const objectStore = {
      transaction: t,
      get: (key) => (stats.gets++, request(() => (s.rows.has(key) ? structuredClone(s.rows.get(key)) : undefined), getDelay)),
      put: (value) =>
        request(() => {
          if (quotaOnce) {
            quotaOnce = false;
            onQuota();
            throw Object.assign(new Error("full"), { name: "QuotaExceededError" });
          }
          stats.puts++;
          s.rows.set(value[s.keyPath], structuredClone(value));
          return value[s.keyPath];
        }),
      delete: (key) => request(() => void s.rows.delete(key)),
      clear: () =>
        request(() => {
          if (clearsFail) {
            clearsFail--;
            throw Object.assign(new Error("The backing store failed."), { name: "UnknownError" });
          }
          s.rows.clear();
          stats.cleared++;
        }, 0, holdingClears),
      index: (field) => ({
        openCursor: (_range, dir) => {
          const list = sortedBy(s.rows, field, dir);
          let i = 0;
          const r = { result: null, onsuccess: null, onerror: null };
          const step = () => {
            pending++;
            later(() => {
              const value = list[i];
              r.result = value
                ? {
                    value: structuredClone(value),
                    delete: () => s.rows.delete(value[s.keyPath]),
                    continue: () => {
                      i++;
                      step();
                    },
                  }
                : null;
              r.onsuccess?.({ target: r });
              pending--;
              check();
            });
          };
          step();
          return r;
        },
      }),
    };
    t.objectStore = () => objectStore;
    return t;
  }
  /** The database itself: its object stores, kept across connections. */
  const makeDb = (name) => {
    const db = {
      stores: new Map(),
      objectStoreNames: { contains: (n) => db.stores.has(n) },
      createObjectStore: (n, { keyPath }) => {
        const s = { keyPath, rows: new Map() };
        db.stores.set(n, s);
        return { createIndex: () => {} };
      },
    };
    dbs.set(name, db);
    return db;
  };
  /** A connection to `db`: closed by `close()` or `lose()`, after which it refuses every new transaction. */
  const connect = (db) => {
    const conn = {
      objectStoreNames: db.objectStoreNames,
      createObjectStore: db.createObjectStore,
      closed: false,
      transaction: () => {
        if (refuseNext || conn.closed) {
          if (refuseNext) refuseNext--;
          stats.refused++;
          throw Object.assign(new Error("The database connection is closing."), { name: "InvalidStateError" });
        }
        return transaction(db);
      },
      close: () => {
        stats.closed++;
        conn.closed = true;
      },
      onversionchange: null,
      onclose: null,
    };
    conns.push(conn);
    return conn;
  };
  return {
    stats,
    open(name) {
      stats.opens++;
      const req = { result: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
      const delay = openDelays.shift();
      if (delay === null) return req;
      if (delay === "error" || delay === "blocked") {
        later(() => (delay === "error" ? req.onerror : req.onblocked)?.());
        return req;
      }
      later(() => {
        let db = dbs.get(name);
        const fresh = !db;
        if (fresh) db = makeDb(name);
        req.result = connect(db);
        if (fresh) req.onupgradeneeded?.();
        req.onsuccess?.();
      }, delay ?? 0);
      return req;
    },
    closing(n = 1) {
      refuseNext = n;
    },
    failClears(n = 1) {
      clearsFail = n;
    },
    holdClears() {
      holdingClears = true;
    },
    heldClears: () => held.length,
    releaseClear() {
      const go = held.shift();
      if (!go) return false;
      go();
      return true;
    },
    lose() {
      const conn = conns.findLast((c) => !c.closed);
      if (!conn) return false;
      conn.closed = true;
      conn.onclose?.();
      return true;
    },
    /** Pictures already on the device, as a reload finds them. */
    seed(rows) {
      const db = dbs.get("pill-pictures") ?? makeDb("pill-pictures");
      if (!db.stores.has("pictures")) db.createObjectStore("pictures", { keyPath: "at" });
      for (const row of rows) db.stores.get("pictures").rows.set(row.at, row);
    },
    rows: () => dbs.get("pill-pictures")?.stores.get("pictures")?.rows ?? new Map(),
  };
}

/** Just enough `localStorage`: `rows` is what it keeps. */
function fakeStorage() {
  const rows = new Map();
  return {
    rows,
    getItem: (k) => rows.get(k) ?? null,
    setItem: (k, v) => void rows.set(k, String(v)),
    removeItem: (k) => void rows.delete(k),
  };
}
const OWED = "pill.pictures.clearOwed";

/**
 * A fresh client: its own module, line and hub. `answer` is what the hub does with each ask. `storage` is its
 * `localStorage` (a fresh one unless given: the same one again is a reload); `"blocked"`, one that throws as it is
 * reached, as a restricted page's does.
 */
async function client({ line = "open", answer, idb = null, storage = fakeStorage() } = {}) {
  const [link, setLink] = solid.createSignal(0, { ownedWrite: true });
  const [status, setStatus] = solid.createSignal({ line }, { ownedWrite: true });
  const asked = [];
  const hub = {
    picture: async (at) => {
      asked.push(at);
      if (answer) return answer(at, asked.length);
      return { at, media_type: "image/png", data: pngOf(at) };
    },
  };
  globalThis.__pictures = { link, status, the: () => hub };
  if (idb) globalThis.indexedDB = idb;
  else delete globalThis.indexedDB;
  if (storage === "blocked")
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw Object.assign(new Error("The operation is insecure."), { name: "SecurityError" });
      },
    });
  else Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: storage });
  const mod = await load("pictures", stubs);
  /** The line opens (again): the status says so and the count goes up, as `sync.ts` does it. */
  const open = () => {
    setStatus({ line: "open" });
    setLink((n) => n + 1);
  };
  const drop = () => setStatus({ line: "dialling" });
  /** Signed in again on the line already counted: open, with no new count. */
  const resume = () => setStatus({ line: "open" });
  const signOut = () => setStatus({ line: "stopped", signedOut: "this device was unpaired" });
  const mount = (at) => {
    let src;
    const seen = [];
    const dispose = solid.createRoot((d) => {
      src = mod.usePicture(typeof at === "function" ? at : () => at);
      solid.createEffect(src, (v) => void seen.push(v));
      return d;
    });
    return { src, seen, dispose };
  };
  return { mod, asked, open, drop, resume, signOut, mount, storage };
}

test("closed at first, the picture is read once the line opens", async () => {
  const c = await client({ line: "dialling" });
  const icon = c.mount(H("a1"));
  await settle();
  assert.equal(icon.src(), null);
  assert.deepEqual(c.asked, [], "no ask sent down a closed line");
  c.open();
  await until(() => icon.src() === srcOf(H("a1")), "read when the line opened");
  assert.deepEqual(c.asked, [H("a1")]);
  icon.dispose();
});

test("a line that drops mid-read is asked again when it opens", async () => {
  const c = await client({ answer: (at, n) => (n === 1 ? Promise.reject(new Error("the line dropped")) : { at, media_type: "image/png", data: pngOf(at) }) });
  const icon = c.mount(H("b1"));
  await until(() => c.asked.length === 1, "asked once");
  await settle();
  assert.equal(icon.src(), null);
  c.drop();
  await settle(5);
  c.open();
  await until(() => icon.src() === srcOf(H("b1")), "read on the line opening again");
  assert.equal(c.asked.length, 2);
  icon.dispose();
});

test("no picture kept there: not asked again on that line, asked again on the next", async () => {
  const c = await client({ answer: (at, n) => (n === 1 ? Promise.reject(new Error("no picture is kept there")) : { at, media_type: "image/png", data: pngOf(at) }) });
  assert.equal(await c.mod.loadPicture(H("c1")), null);
  assert.equal(await c.mod.loadPicture(H("c1")), null);
  c.mod.warmPicture(H("c1"));
  const icon = c.mount(H("c1"));
  await settle();
  assert.equal(c.asked.length, 1, "once a line");
  // Kept since (a thread's picture the member said yes to): the next line reads it.
  c.open();
  await until(() => icon.src() === srcOf(H("c1")), "read on the next line");
  assert.equal(c.asked.length, 2);
  icon.dispose();
});

test("a hub that keeps no pictures is not asked again this session", async () => {
  const c = await client({ answer: () => Promise.reject(new Error("this hub keeps no pictures")) });
  const icon = c.mount(H("c2"));
  await until(() => c.asked.length === 1, "asked once");
  for (let i = 0; i < 3; i++) {
    c.open();
    await settle(5);
  }
  assert.equal(await c.mod.loadPicture(H("c3")), null);
  assert.equal(icon.src(), null);
  assert.equal(c.asked.length, 1, "never asked again, for any picture");
  icon.dispose();
});

test("after a reload, the device's copy draws with no line and no ask", async () => {
  const idb = fakeIndexedDB();
  const kinds = [
    [H("d1"), `data:image/webp;base64,${WEBP}`],
    [H("d2"), `data:image/jpeg;base64,${JPEG}`],
    [H("d3"), `data:image/gif;base64,${GIF}`],
    [H("d4"), `data:image/png;base64,${PNG}`],
  ];
  idb.seed(kinds.map(([at, src]) => ({ at, src, size: src.length, usedAt: Date.now() - 1000 })));
  const c = await client({ line: "dialling", idb });
  for (const [at, src] of kinds) {
    const icon = c.mount(at);
    await until(() => icon.src() === src, `drawn from the device: ${src.slice(0, 16)}`);
    icon.dispose();
  }
  assert.deepEqual(c.asked, [], "the hub never asked");
});

test("a poisoned or mistyped copy on the device is never drawn, and the hub's takes its place", async () => {
  const idb = fakeIndexedDB();
  const svg = `data:image/svg+xml;base64,${b64(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>"))}`;
  const mistyped = `data:image/png;base64,${GIF}`;
  const notBase64 = "data:image/png;base64,<script>";
  idb.seed([
    { at: H("e1"), src: svg, size: svg.length, usedAt: 1 },
    { at: H("e2"), src: mistyped, size: mistyped.length, usedAt: 1 },
    { at: H("e3"), src: notBase64, size: 10, usedAt: 1 },
  ]);
  const c = await client({
    line: "dialling",
    idb,
    answer: (at) => (at === H("e4") ? { at, media_type: "image/svg+xml", data: b64(Buffer.from("<svg/>")) } : { at, media_type: "image/png", data: pngOf(at) }),
  });
  const icons = [H("e1"), H("e2"), H("e3")].map((at) => c.mount(at));
  await settle();
  assert.deepEqual(
    icons.map((i) => i.src()),
    [null, null, null],
    "none drawn",
  );
  c.open();
  for (const [i, at] of [H("e1"), H("e2"), H("e3")].entries()) await until(() => icons[i].src() === srcOf(at), `the hub's ${at}`);
  await c.mod.picturesIdle();
  for (const at of [H("e1"), H("e2"), H("e3")]) assert.equal(idb.rows().get(at)?.src, srcOf(at), "the hub's kept in its place");
  // The hub's answer is checked too.
  assert.equal(await c.mod.loadPicture(H("e4")), null);
  await c.mod.picturesIdle();
  assert.ok(!idb.rows().has(H("e4")));
  for (const i of icons) i.dispose();
});

test("only where the hub keeps pictures is looked for", async () => {
  const idb = fakeIndexedDB();
  const c = await client({ idb });
  for (const at of ["/tmp/foo.png", "sha256:../../etc/passwd", "sha256:ABC", "https://example.com/a.png", ""]) {
    assert.equal(await c.mod.loadPicture(at), null, at);
    c.mod.warmPicture(at);
    c.mod.seedPicture(at, "image/png", PNG);
  }
  await settle();
  await c.mod.picturesIdle();
  assert.deepEqual(c.asked, []);
  assert.equal(idb.stats.opens, 0, "the device's store never opened");
});

test("a picture already read draws at once, never blank first", async () => {
  const c = await client();
  assert.equal(await c.mod.loadPicture(H("f1")), srcOf(H("f1")));
  const icon = c.mount(H("f1"));
  assert.equal(icon.src(), srcOf(H("f1")), "drawn on mount");
  await settle();
  c.open();
  await settle();
  assert.equal(icon.src(), srcOf(H("f1")));
  assert.ok(!icon.seen.includes(null), `never blank: ${JSON.stringify(icon.seen.map((s) => s && s.slice(0, 12)))}`);
  assert.equal(c.asked.length, 1, "the line opening asks nothing more");
  // Several asking at once: one ask.
  const all = await Promise.all([c.mod.loadPicture(H("f2")), c.mod.loadPicture(H("f2")), c.mod.loadPicture(H("f2"))]);
  assert.deepEqual(new Set(all), new Set([srcOf(H("f2"))]));
  assert.equal(c.asked.filter((a) => a === H("f2")).length, 1);
  icon.dispose();
});

test("switching A to B and back to A: B's late answer is not drawn", async () => {
  const slow = later();
  const c = await client({ answer: (at) => (at === H("ab2") ? slow.promise : { at, media_type: "image/png", data: pngOf(at) }) });
  await c.mod.loadPicture(H("ab1"));
  const [at, setAt] = solid.createSignal(H("ab1"), { ownedWrite: true });
  const icon = c.mount(at);
  assert.equal(icon.src(), srcOf(H("ab1")));
  setAt(H("ab2"));
  await until(() => c.asked.includes(H("ab2")), "B asked");
  setAt(H("ab1"));
  await settle(5);
  assert.equal(icon.src(), srcOf(H("ab1")));
  slow.resolve({ at: H("ab2"), media_type: "image/png", data: pngOf(H("ab2")) });
  await settle();
  assert.equal(icon.src(), srcOf(H("ab1")), "still A");
  icon.dispose();
});

test("the line opening while the device is still being read does not miss the ask", async () => {
  const idb = fakeIndexedDB({ getDelay: 300 });
  const c = await client({ line: "dialling", idb });
  const icon = c.mount(H("91"));
  await until(() => idb.stats.gets === 1, "the device asked");
  c.open();
  await until(() => icon.src() === srcOf(H("91")), "read from the hub after the device missed");
  assert.deepEqual(c.asked, [H("91")], "one ask");
  icon.dispose();
});

test("a device that does not answer in time: the hub is asked, and the device is tried again later", async () => {
  // A read that hangs past 1.5 s.
  {
    const idb = fakeIndexedDB({ getDelay: 4000 });
    const c = await client({ idb });
    const t0 = Date.now();
    assert.equal(await c.mod.loadPicture(H("a71")), srcOf(H("a71")));
    assert.ok(Date.now() - t0 < 3000, "not held by the device");
    assert.deepEqual(c.asked, [H("a71")]);
  }
  // An open that hangs past 2 s: closed when it does open, and opened again next time.
  {
    const idb = fakeIndexedDB({ openDelays: [2600] });
    const kept = `data:image/png;base64,${pngOf(H("a73"))}`;
    idb.seed([{ at: H("a73"), src: kept, size: kept.length, usedAt: Date.now() }]);
    const c = await client({ idb });
    assert.equal(await c.mod.loadPicture(H("a72")), srcOf(H("a72")), "the hub's, the device too slow");
    await until(() => idb.stats.closed === 1, "the late one closed", 3000);
    assert.equal(await c.mod.loadPicture(H("a73")), kept, "the device again");
    assert.equal(idb.stats.opens, 2);
    assert.deepEqual(c.asked, [H("a72")]);
  }
});

test("a use is noted at most once a day", async () => {
  const idb = fakeIndexedDB();
  const now = Date.now();
  const fresh = `data:image/png;base64,${pngOf(H("c41"))}`;
  const stale = `data:image/png;base64,${pngOf(H("c42"))}`;
  idb.seed([
    { at: H("c41"), src: fresh, size: fresh.length, usedAt: now - 1000 },
    { at: H("c42"), src: stale, size: stale.length, usedAt: now - 2 * DAY },
  ]);
  const c = await client({ idb });
  assert.equal(await c.mod.loadPicture(H("c41")), fresh);
  assert.equal(await c.mod.loadPicture(H("c42")), stale);
  await c.mod.picturesIdle();
  assert.equal(idb.rows().get(H("c41")).usedAt, now - 1000, "used lately: not rewritten");
  assert.ok(idb.rows().get(H("c42")).usedAt >= now, "used long ago: noted");
  assert.equal(idb.stats.puts, 1);
});

test("the device keeps at most MAX_ENTRIES pictures and MAX_BYTES, letting the least recently used go", async () => {
  {
    const idb = fakeIndexedDB();
    const c = await client({ idb });
    const src = `data:image/png;base64,${PNG}`;
    idb.seed(Array.from({ length: c.mod.MAX_ENTRIES }, (_, i) => ({ at: H(i.toString(16).padStart(4, "0")), src, size: src.length, usedAt: i + 1 })));
    // A burst of writes is pruned once, after the last.
    c.mod.seedPicture(H("ee1"), "image/png", PNG);
    c.mod.seedPicture(H("ee2"), "image/png", PNG);
    await c.mod.picturesIdle();
    assert.equal(idb.rows().size, c.mod.MAX_ENTRIES);
    assert.ok(!idb.rows().has(H("0000")) && !idb.rows().has(H("0001")), "the two oldest went");
    assert.ok(idb.rows().has(H("0002")) && idb.rows().has(H("ee1")) && idb.rows().has(H("ee2")));
  }
  {
    const idb = fakeIndexedDB();
    const c = await client({ idb });
    const big = 12 * 1024 * 1024;
    const src = `data:image/png;base64,${PNG}`;
    idb.seed([1, 2, 3].map((n) => ({ at: H(`b${n}`), src, size: big, usedAt: n })));
    c.mod.seedPicture(H("5a"), "image/png", PNG);
    await c.mod.picturesIdle();
    assert.deepEqual([...idb.rows().keys()].sort(), [H("5a"), H("b2"), H("b3")].sort(), `under ${c.mod.MAX_BYTES} bytes`);
  }
});

test("a full device makes room and keeps the picture", async () => {
  const idb = fakeIndexedDB({ quotaOnce: true });
  const c = await client({ idb });
  c.mod.seedPicture(H("c91"), "image/png", PNG);
  await c.mod.picturesIdle();
  assert.equal(idb.rows().get(H("c91"))?.src, `data:image/png;base64,${PNG}`);
});

/** Runs `run` with the hub's 15 s wait (`HUB_WITHIN`) passing in 20 ms; every other wait as it is. */
async function hurried(run) {
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (f, ms, ...rest) => realSetTimeout(f, ms === 15_000 ? 20 : ms, ...rest);
  try {
    return await run();
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
}

test("a surface whose read timed out draws the picture once another surface reads it, on the same line, with no ask of its own", () =>
  hurried(async () => {
    const never = new Promise(() => {});
    const c = await client({ answer: (at, n) => (n === 1 ? never : { at, media_type: "image/png", data: pngOf(at) }) });
    const card = c.mount(H("5a"));
    await until(() => c.asked.length === 1, "asked once");
    assert.equal(await c.mod.loadPicture(H("5a")), null, "given up on");
    await settle();
    assert.equal(card.src(), null, "left without it, the line still open");
    const header = c.mount(H("5a"));
    await until(() => header.src() === srcOf(H("5a")), "read by the surface mounted since");
    await until(() => card.src() === srcOf(H("5a")), "and drawn by the one that gave up");
    assert.deepEqual(card.seen, [null, srcOf(H("5a"))]);
    assert.equal(c.asked.length, 2, "one ask each, none more for the card's sake");
    card.dispose();
    header.dispose();
  }));

test("an answer that comes after its read was given up on is still drawn and kept, with no other ask", () =>
  hurried(async () => {
    const slow = later();
    const idb = fakeIndexedDB();
    const c = await client({ idb, answer: () => slow.promise });
    const card = c.mount(H("1a7"));
    await until(() => c.asked.length === 1, "asked once");
    assert.equal(await c.mod.loadPicture(H("1a7")), null, "given up on");
    await settle();
    assert.equal(card.src(), null, "left without it");
    slow.resolve({ at: H("1a7"), media_type: "image/png", data: pngOf(H("1a7")) });
    await until(() => card.src() === srcOf(H("1a7")), "drawn from the late answer");
    assert.deepEqual(card.seen, [null, srcOf(H("1a7"))]);
    assert.equal(await c.mod.loadPicture(H("1a7")), srcOf(H("1a7")), "in memory");
    await c.mod.picturesIdle();
    assert.equal(idb.rows().get(H("1a7"))?.src, srcOf(H("1a7")), "and on the device");
    assert.equal(c.asked.length, 1, "never asked again");
    card.dispose();
  }));

test("a late answer from before a sign-out, a late no, and one that is no picture are let go; one read meanwhile is not written again", () =>
  hurried(async () => {
    const slow = new Map(["1b1", "1b2", "1b3", "1b4"].map((k) => [H(k), later()]));
    const idb = fakeIndexedDB();
    const c = await client({ idb, answer: (at) => slow.get(at).promise });
    const picture = (at) => ({ at, media_type: "image/png", data: pngOf(at) });
    const giveUp = async (at) => {
      const surface = c.mount(at);
      assert.equal(await c.mod.loadPicture(at), null, "given up on");
      return surface;
    };
    const [no, bad, sent, old] = [await giveUp(H("1b1")), await giveUp(H("1b2")), await giveUp(H("1b3")), await giveUp(H("1b4"))];
    slow.get(H("1b1")).resolve(Promise.reject(new Error("no picture is kept there")));
    slow.get(H("1b2")).resolve({ at: H("1b2"), media_type: "image/svg+xml", data: PNG });
    c.mod.seedPicture(H("1b3"), "image/png", PNG);
    await c.mod.picturesIdle();
    slow.get(H("1b3")).resolve(picture(H("1b3")));
    await settle();
    await c.mod.picturesIdle();
    assert.deepEqual([no.src(), bad.src()], [null, null]);
    assert.equal(sent.src(), `data:image/png;base64,${PNG}`, "as it was sent");
    assert.deepEqual([...idb.rows().keys()], [H("1b3")]);
    assert.equal(idb.stats.puts, 1, "written once");
    const asksBefore = c.asked.length;
    assert.equal(await c.mod.loadPicture(H("1b1")), null);
    assert.equal(c.asked.length, asksBefore + 1, "a late no holds for nothing: asked again on the same line");

    c.signOut();
    await settle();
    await c.mod.picturesIdle();
    slow.get(H("1b4")).resolve(picture(H("1b4")));
    await settle();
    await c.mod.picturesIdle();
    assert.equal(old.src(), null, "asked for by the session that ended: not drawn");
    assert.equal(idb.rows().size, 0, "nor kept");
    c.resume();
    await settle();
    const asks = c.asked.length;
    assert.equal(await c.mod.loadPicture(H("1b4")), srcOf(H("1b4")));
    assert.equal(c.asked.length, asks + 1, "nor in memory: asked anew");
    for (const s of [no, bad, sent, old]) s.dispose();
  }));

test("a picture read late, or sent from here, while a second read waits on the hub is written once, and is what that read gives", async () => {
  const [first, second, third] = [later(), later(), later()];
  const idb = fakeIndexedDB();
  const c = await client({ idb, answer: (_, n) => [first, second, third][n - 1].promise });
  const picture = (at) => ({ at, media_type: "image/png", data: pngOf(at) });
  const card = c.mount(H("1c1"));
  // Only the first read's wait is hurried: the second is still on time however long this takes.
  await hurried(async () => {
    await until(() => c.asked.length === 1, "asked once");
    assert.equal(await c.mod.loadPicture(H("1c1")), null, "given up on");
  });
  const again = c.mod.loadPicture(H("1c1"));
  await until(() => c.asked.length === 2, "asked again on the same line");
  first.resolve(picture(H("1c1")));
  await until(() => card.src() === srcOf(H("1c1")), "drawn from the first read's late answer");
  await c.mod.picturesIdle();
  assert.equal(idb.stats.puts, 1);
  second.resolve(picture(H("1c1")));
  assert.equal(await again, srcOf(H("1c1")));
  await c.mod.picturesIdle();
  assert.equal(idb.stats.puts, 1, "not written again by the second");

  const reading = c.mod.loadPicture(H("1c2"));
  await until(() => c.asked.length === 3, "another asked for");
  c.mod.seedPicture(H("1c2"), "image/png", PNG);
  third.resolve(picture(H("1c2")));
  assert.equal(await reading, `data:image/png;base64,${PNG}`, "as it was sent");
  await c.mod.picturesIdle();
  assert.equal(idb.stats.puts, 2, "written once, as it was sent");
  assert.equal(idb.rows().get(H("1c2"))?.src, `data:image/png;base64,${PNG}`);
  card.dispose();
});

test("a surface left without its picture draws it when it is sent from here, or read by a look no surface made", async () => {
  const c = await client({ answer: (at, n) => (n <= 2 ? Promise.reject(new Error("the hub is busy")) : { at, media_type: "image/png", data: pngOf(at) }) });
  const sent = c.mount(H("5b"));
  const looked = c.mount(H("5c"));
  await until(() => c.asked.length === 2, "both asked");
  await settle();
  assert.deepEqual([sent.src(), looked.src()], [null, null]);
  c.mod.seedPicture(H("5b"), "image/png", PNG);
  solid.flush();
  assert.equal(sent.src(), `data:image/png;base64,${PNG}`, "drawn from what was sent");
  assert.equal(looked.src(), null, "another picture's news is not its own");
  assert.equal(await c.mod.loadPicture(H("5c")), srcOf(H("5c")));
  solid.flush();
  assert.equal(looked.src(), srcOf(H("5c")));
  assert.equal(c.asked.length, 3);
  sent.dispose();
  looked.dispose();
});

test("a surface that moved on to another picture, or is gone, is not given the one it waited for", async () => {
  const c = await client({ answer: () => Promise.reject(new Error("the hub is busy")) });
  const [at, setAt] = solid.createSignal(H("5d"), { ownedWrite: true });
  const moved = c.mount(at);
  const gone = c.mount(H("5d"));
  await until(() => c.asked.length === 1, "one look for both");
  await settle();
  setAt(H("5e"));
  gone.dispose();
  await settle();
  c.mod.seedPicture(H("5d"), "image/png", PNG);
  await settle();
  assert.equal(moved.src(), null, "it waits for the other now");
  assert.deepEqual(moved.seen, [null]);
  // Its effects ended with it, so `seen` could not tell: the signal itself shows it no longer waits.
  assert.equal(gone.src(), null, "gone: given nothing");
  c.mod.seedPicture(H("5e"), "image/png", PNG);
  solid.flush();
  assert.equal(moved.src(), `data:image/png;base64,${PNG}`);
  moved.dispose();
});

test("an uploaded picture draws at once, is kept on the device, and outdoes an earlier no", async () => {
  const idb = fakeIndexedDB();
  const c = await client({ idb, answer: () => Promise.reject(new Error("no picture is kept there")) });
  assert.equal(await c.mod.loadPicture(H("0f")), null);
  const [at, setAt] = solid.createSignal(null, { ownedWrite: true });
  const icon = c.mount(at);
  // What is not a picture the hub keeps is never seeded.
  c.mod.seedPicture(H("0f"), "image/svg+xml", PNG);
  c.mod.seedPicture(H("0f"), "image/gif", PNG);
  assert.equal(await c.mod.loadPicture(H("0f")), null);
  c.mod.seedPicture(H("0f"), "image/png", PNG);
  setAt(H("0f"));
  solid.flush();
  assert.equal(icon.src(), `data:image/png;base64,${PNG}`, "drawn with no ask");
  await c.mod.picturesIdle();
  assert.equal(idb.rows().get(H("0f"))?.src, `data:image/png;base64,${PNG}`);
  assert.equal(c.asked.length, 1, "only the earlier ask");
  icon.dispose();
});

test("warmed with no line: the device's copy at once, the rest from the hub when the line opens", async () => {
  const idb = fakeIndexedDB();
  const kept = `data:image/png;base64,${pngOf(H("d71"))}`;
  idb.seed([{ at: H("d71"), src: kept, size: kept.length, usedAt: Date.now() }]);
  const c = await client({ line: "dialling", idb });
  c.mod.warmPicture(H("d71"));
  c.mod.warmPicture(H("d72"));
  await settle();
  assert.deepEqual(c.asked, []);
  const first = c.mount(H("d71"));
  assert.equal(first.src(), kept, "warm in memory before it is drawn");
  c.open();
  await until(() => c.asked.includes(H("d72")), "asked when the line opened");
  await settle();
  const second = c.mount(H("d72"));
  assert.equal(second.src(), srcOf(H("d72")), "warm by the time it is drawn");
  assert.deepEqual(c.asked, [H("d72")]);
  first.dispose();
  second.dispose();
});

test("signed out, every picture is forgotten in memory and on the device", async () => {
  const idb = fakeIndexedDB();
  const kept = `data:image/png;base64,${pngOf(H("5e2"))}`;
  idb.seed([{ at: H("5e2"), src: kept, size: kept.length, usedAt: Date.now() }]);
  const c = await client({ idb });
  assert.equal(await c.mod.loadPicture(H("5e1")), srcOf(H("5e1")));
  assert.equal(await c.mod.loadPicture(H("5e2")), kept);
  await c.mod.picturesIdle();
  assert.equal(idb.rows().size, 2);
  idb.holdClears();
  c.signOut();
  await until(() => idb.heldClears() === 1, "the clear begun");
  await settle();
  // The clear is begun, not done: a reload now must still find it owed.
  assert.equal(idb.rows().size, 2, "the clear still going");
  assert.equal(c.storage.rows.get(OWED), "1", "marked until it is done");
  idb.releaseClear();
  await c.mod.picturesIdle();
  assert.equal(idb.rows().size, 0, "the device's store emptied");
  assert.ok(!c.storage.rows.has(OWED), "done: no mark left for a reload");
  const icon = c.mount(H("5e1"));
  assert.equal(icon.src(), null, "not in memory");
  icon.dispose();
});

test("signed out before any picture is looked up, the device's store is still emptied", async () => {
  const idb = fakeIndexedDB();
  const kept = `data:image/png;base64,${pngOf(H("5f1"))}`;
  idb.seed([{ at: H("5f1"), src: kept, size: kept.length, usedAt: Date.now() }]);
  const c = await client({ idb });
  // No loadPicture, warmPicture, seedPicture or usePicture: the module is only loaded.
  c.signOut();
  await settle();
  await c.mod.picturesIdle();
  assert.equal(idb.rows().size, 0, "the device's store emptied");
});

test("a sign-out whose store is closing under it opens the store again and still empties it", async () => {
  const idb = fakeIndexedDB();
  const kept = `data:image/png;base64,${pngOf(H("5f2"))}`;
  idb.seed([{ at: H("5f2"), src: kept, size: kept.length, usedAt: Date.now() }]);
  const c = await client({ idb });
  assert.equal(await c.mod.loadPicture(H("5f2")), kept, "the store open");
  assert.equal(idb.stats.opens, 1);
  idb.closing();
  c.signOut();
  await settle();
  await c.mod.picturesIdle();
  assert.equal(idb.stats.refused, 1, "the first clear refused");
  assert.equal(idb.stats.opens, 2, "opened again, once");
  assert.equal(idb.rows().size, 0, "the device's store emptied");
});

test("a store closed under the client before a sign-out is opened again for the clearing", async () => {
  const idb = fakeIndexedDB();
  const kept = `data:image/png;base64,${pngOf(H("5f3"))}`;
  idb.seed([{ at: H("5f3"), src: kept, size: kept.length, usedAt: Date.now() }]);
  const c = await client({ idb });
  assert.equal(idb.lose(), false, "nothing open to lose yet");
  assert.equal(await c.mod.loadPicture(H("5f3")), kept, "the store open");
  assert.equal(idb.lose(), true);
  c.signOut();
  await settle();
  await c.mod.picturesIdle();
  assert.equal(idb.stats.refused, 0, "nothing begun on the closed connection");
  assert.equal(idb.stats.opens, 2, "opened again");
  assert.equal(idb.rows().size, 0, "the device's store emptied");
});

test("a sign-out's clearing refused twice gives up rather than trying forever", async () => {
  const idb = fakeIndexedDB();
  const kept = `data:image/png;base64,${pngOf(H("5f4"))}`;
  idb.seed([{ at: H("5f4"), src: kept, size: kept.length, usedAt: Date.now() }]);
  const c = await client({ idb });
  assert.equal(await c.mod.loadPicture(H("5f4")), kept);
  idb.closing(5);
  c.signOut();
  await settle();
  await c.mod.picturesIdle();
  assert.equal(idb.stats.refused, 2, "tried twice");
  assert.equal(idb.stats.opens, 2, "opened again once");
  // Memory is forgotten all the same: signed in again, the next look goes to the store (refused) and then the hub.
  c.resume();
  await settle();
  assert.equal(await c.mod.loadPicture(H("5f4")), srcOf(H("5f4")));
  assert.deepEqual(c.asked, [H("5f4")]);
});

test("a hub that never answers is given up on after 15 s, and asked again next time", async () => {
  const realSetTimeout = globalThis.setTimeout;
  const held = [];
  // The 15 s wait runs in 20 ms; every other wait as it is.
  globalThis.setTimeout = (f, ms, ...rest) => {
    if (ms === 15_000) {
      held.push(ms);
      return realSetTimeout(f, 20, ...rest);
    }
    return realSetTimeout(f, ms, ...rest);
  };
  try {
    const never = new Promise(() => {});
    const c = await client({ answer: (at, n) => (n === 1 ? never : { at, media_type: "image/png", data: pngOf(at) }) });
    assert.equal(await c.mod.loadPicture(H("d15")), null, "given up on");
    assert.deepEqual(held, [15_000], "after 15 s");
    assert.equal(await c.mod.loadPicture(H("d15")), srcOf(H("d15")), "asked again, on the same line");
    assert.deepEqual(c.asked, [H("d15"), H("d15")]);
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
});

test("a no from the hub asked before a sign-out holds for nothing after it", async () => {
  const unsupported = later();
  const missing = later();
  const c = await client({
    // Each first ask is held, then told no; any after it is answered.
    answer: (at, n) => (n === 1 ? unsupported.promise : n === 2 ? missing.promise : { at, media_type: "image/png", data: pngOf(at) }),
  });
  const first = c.mod.loadPicture(H("e51"));
  const second = c.mod.loadPicture(H("e52"));
  await until(() => c.asked.length === 2, "both asked");
  c.signOut();
  await settle();
  unsupported.resolve(Promise.reject(new Error("this hub keeps no pictures")));
  missing.resolve(Promise.reject(new Error("no picture is kept there")));
  assert.equal(await first, null);
  assert.equal(await second, null);
  // Signed in again, on the same line count: neither no carried over.
  c.resume();
  await settle();
  assert.equal(await c.mod.loadPicture(H("e53")), srcOf(H("e53")), "the hub still asked");
  assert.equal(await c.mod.loadPicture(H("e52")), srcOf(H("e52")), "asked again on this line");
  assert.deepEqual(c.asked, [H("e51"), H("e52"), H("e53"), H("e52")]);
});

test("a picture warmed before a sign-out is not asked for after it", async () => {
  const c = await client({ line: "dialling" });
  c.mod.warmPicture(H("e61"));
  c.signOut();
  solid.flush();
  await settle();
  c.open();
  await settle();
  assert.deepEqual(c.asked, [], "nothing of the last session asked");
});

test("a full device signed out from while it makes room does not keep the picture", async () => {
  let c;
  const idb = fakeIndexedDB({
    quotaOnce: true,
    onQuota: () => {
      c.signOut();
      solid.flush();
    },
  });
  c = await client({ idb });
  c.mod.seedPicture(H("c92"), "image/png", PNG);
  await settle();
  await c.mod.picturesIdle();
  assert.ok(!idb.rows().has(H("c92")), "not written after the sign-out");
  assert.equal(idb.stats.puts, 0);
});

test("a store whose open hangs is let be for a minute: the hub at once, then the store again; a sign-out still empties it", async () => {
  // The rest is timed by the monotonic clock: a minute on is that clock moved on.
  const realNow = performance.now;
  let skew = 0;
  performance.now = () => realNow.call(performance) + skew;
  try {
    const idb = fakeIndexedDB({ openDelays: [null] });
    const kept = `data:image/png;base64,${pngOf(H("a82"))}`;
    idb.seed([{ at: H("a82"), src: kept, size: kept.length, usedAt: Date.now() }]);
    const c = await client({ idb });
    assert.equal(await c.mod.loadPicture(H("a81")), srcOf(H("a81")), "the hub's, after the open gave up");
    assert.equal(idb.stats.opens, 1);
    // Within the minute: not opened again, and not held 2 s.
    const t0 = Date.now();
    assert.equal(await c.mod.loadPicture(H("a82")), srcOf(H("a82")), "the hub's, at once");
    assert.ok(Date.now() - t0 < 1000, `not held by the store: ${Date.now() - t0} ms`);
    c.mod.seedPicture(H("a83"), "image/png", pngOf(H("a83")));
    await c.mod.picturesIdle();
    assert.equal(idb.stats.opens, 1, "the store let be");
    assert.ok(!idb.rows().has(H("a83")), "not kept while the store is let be");
    // A minute on: the store again.
    skew = 61_000;
    c.mod.seedPicture(H("a84"), "image/png", pngOf(H("a84")));
    await c.mod.picturesIdle();
    assert.equal(idb.stats.opens, 2, "opened again");
    assert.equal(idb.rows().get(H("a84"))?.src, srcOf(H("a84")), "this picture's own bytes kept");
    assert.deepEqual(c.asked, [H("a81"), H("a82")], "only what was looked up asked of the hub");
  } finally {
    performance.now = realNow;
  }
  // Signed out while the store is let be: it is opened for the clearing all the same.
  {
    const idb = fakeIndexedDB({ openDelays: [null] });
    const kept = `data:image/png;base64,${pngOf(H("a85"))}`;
    idb.seed([{ at: H("a85"), src: kept, size: kept.length, usedAt: Date.now() }]);
    const c = await client({ idb });
    assert.equal(await c.mod.loadPicture(H("a86")), srcOf(H("a86")));
    c.signOut();
    await settle();
    await c.mod.picturesIdle();
    assert.equal(idb.stats.opens, 2);
    assert.equal(idb.rows().size, 0, "the device's store emptied");
  }
});

test("signed out while the store's open hangs: the clear is owed, and paid on the late open before it is closed", async () => {
  const idb = fakeIndexedDB({ openDelays: [3000] });
  const kept = `data:image/png;base64,${pngOf(H("a91"))}`;
  idb.seed([{ at: H("a91"), src: kept, size: kept.length, usedAt: Date.now() }]);
  const c = await client({ idb });
  // The look opens the store, which hangs; signed out within its 2 s, the clear waits on that same open.
  const look = c.mod.loadPicture(H("a92"));
  await settle(3);
  assert.equal(idb.stats.opens, 1);
  c.signOut();
  await settle();
  assert.equal(await look, null, "a look from before the sign-out keeps nothing");
  await c.mod.picturesIdle();
  assert.equal(idb.rows().size, 1, "given up on in 2 s: nothing cleared yet");
  // A second later the open answers after all.
  await until(() => idb.stats.closed === 1, "the late open closed", 3000);
  await c.mod.picturesIdle();
  assert.equal(idb.rows().size, 0, "the device's store emptied by the late open");
  assert.equal(idb.stats.opens, 1, "no other open");
});

test("a store refused or blocked at once is not let be: the next read opens it again", async () => {
  const idb = fakeIndexedDB({ openDelays: ["error", "blocked"] });
  // Bytes of its own: the device's copy is told from the hub's by itself.
  const kept = `data:image/png;base64,${pngOf("b12 on the device")}`;
  idb.seed([{ at: H("b12"), src: kept, size: kept.length, usedAt: Date.now() }]);
  const c = await client({ idb });
  const t0 = Date.now();
  assert.equal(await c.mod.loadPicture(H("b11")), srcOf(H("b11")), "the hub's, the open refused");
  // Keeping the hub's opens the store again at once (blocked, this time), where a hang would have let it be.
  await c.mod.picturesIdle();
  assert.equal(idb.stats.opens, 2, "opened again at once, not let be");
  assert.ok(!idb.rows().has(H("b11")), "not kept: that open was blocked");
  assert.equal(await c.mod.loadPicture(H("b12")), kept, "the device's, opened a third time");
  assert.equal(idb.stats.opens, 3);
  assert.ok(Date.now() - t0 < 1000, `never held: ${Date.now() - t0} ms`);
  assert.deepEqual(c.asked, [H("b11")]);
});

test("a sign-out's clear that aborts is owed again, and paid by the next open before anything is read", async () => {
  const idb = fakeIndexedDB();
  // Bytes of its own: the device's copy is told from the hub's. `b22` is never read: only a clear lets it go.
  const kept = `data:image/png;base64,${pngOf("b21 on the device")}`;
  const other = `data:image/png;base64,${pngOf("b22 on the device")}`;
  idb.seed([
    { at: H("b21"), src: kept, size: kept.length, usedAt: Date.now() },
    { at: H("b22"), src: other, size: other.length, usedAt: Date.now() },
  ]);
  const c = await client({ idb });
  assert.equal(await c.mod.loadPicture(H("b21")), kept, "the store open");
  idb.failClears();
  c.signOut();
  await settle();
  await c.mod.picturesIdle();
  assert.equal(idb.rows().get(H("b21"))?.src, kept, "the clear aborted: nothing cleared yet");
  assert.equal(c.storage.rows.get(OWED), "1", "still owed: marked for a reload");
  assert.equal(idb.stats.opens, 1);
  // The connection closes under the client; signed in again, the next read opens the store, which pays the debt first.
  assert.equal(idb.lose(), true);
  c.resume();
  await settle();
  assert.equal(await c.mod.loadPicture(H("b21")), srcOf(H("b21")), "the hub's: the device's copy was cleared first");
  assert.equal(idb.stats.opens, 2, "opened again");
  assert.deepEqual(c.asked, [H("b21")]);
  await c.mod.picturesIdle();
  assert.deepEqual([...idb.rows().keys()], [H("b21")], "only the hub's kept since: the unread one cleared too");
  assert.equal(idb.rows().get(H("b21")).src, srcOf(H("b21")));
  assert.equal(idb.stats.refused, 0, "nothing begun on the lost connection");
  assert.ok(!c.storage.rows.has(OWED), "paid: the mark let go");
});

test("a sign-out's clear that aborts on a connection still open is paid on it before the next read", async () => {
  const idb = fakeIndexedDB();
  const kept = `data:image/png;base64,${pngOf("b31 on the device")}`;
  const other = `data:image/png;base64,${pngOf("b32 on the device")}`;
  idb.seed([
    { at: H("b31"), src: kept, size: kept.length, usedAt: Date.now() },
    { at: H("b32"), src: other, size: other.length, usedAt: Date.now() },
  ]);
  const c = await client({ idb });
  assert.equal(await c.mod.loadPicture(H("b31")), kept, "the store open");
  idb.failClears();
  c.signOut();
  await settle();
  await c.mod.picturesIdle();
  assert.equal(idb.rows().size, 2, "the clear aborted: nothing cleared yet");
  assert.equal(c.storage.rows.get(OWED), "1");
  // The connection stays open: the next read is given it, and the debt is paid on it first.
  c.resume();
  await settle();
  assert.equal(await c.mod.loadPicture(H("b31")), srcOf(H("b31")), "the hub's: the device's copy was cleared first");
  assert.equal(idb.stats.opens, 1, "the same connection");
  assert.deepEqual(c.asked, [H("b31")]);
  await c.mod.picturesIdle();
  assert.deepEqual([...idb.rows().keys()], [H("b31")], "only the hub's kept since: the unread one cleared too");
  assert.equal(idb.rows().get(H("b31")).src, srcOf(H("b31")));
  assert.equal(idb.stats.refused, 0);
  assert.ok(!c.storage.rows.has(OWED), "paid: the mark let go");
});

test("a reload before a sign-out's clear is done clears the device's store before any picture is read from it", async () => {
  const idb = fakeIndexedDB();
  const storage = fakeStorage();
  const kept = `data:image/png;base64,${pngOf("b41 on the device")}`;
  const other = `data:image/png;base64,${pngOf("b42 on the device")}`;
  idb.seed([
    { at: H("b41"), src: kept, size: kept.length, usedAt: Date.now() },
    { at: H("b42"), src: other, size: other.length, usedAt: Date.now() },
  ]);
  {
    const c = await client({ idb, storage });
    assert.equal(await c.mod.loadPicture(H("b41")), kept, "the store open");
    idb.failClears();
    c.signOut();
    await settle();
    await c.mod.picturesIdle();
    assert.equal(idb.rows().size, 2, "the clear aborted: nothing cleared yet");
    assert.equal(storage.rows.get(OWED), "1", "marked for the reload");
  }
  // The page reloads: a new module, the same device. What the last page owed is paid before anything is read.
  const c = await client({ idb, storage, line: "dialling" });
  const gets = idb.stats.gets;
  assert.equal(await c.mod.loadPicture(H("b41")), null, "not the last session's copy");
  assert.equal(await c.mod.loadPicture(H("b42")), null);
  assert.equal(idb.stats.gets, gets + 2, "both read from the device, and missed");
  assert.equal(idb.stats.opens, 2, "this page's own open");
  await c.mod.picturesIdle();
  assert.equal(idb.rows().size, 0, "the device's store emptied");
  assert.ok(!storage.rows.has(OWED), "paid: the mark let go");
  assert.equal(idb.stats.refused, 0);
  // A reload after that owes nothing: the device's copies are drawn again.
  idb.seed([{ at: H("b43"), src: kept, size: kept.length, usedAt: Date.now() }]);
  const after = await client({ idb, storage, line: "dialling" });
  assert.equal(await after.mod.loadPicture(H("b43")), kept, "owed nothing: drawn from the device");
  await after.mod.picturesIdle();
  assert.ok(idb.rows().has(H("b43")));
});

test("a page loaded with a clear owed and nothing read still empties the device's store", async () => {
  const idb = fakeIndexedDB();
  const storage = fakeStorage();
  storage.setItem(OWED, "1");
  const kept = `data:image/png;base64,${pngOf("b61 on the device")}`;
  idb.seed([{ at: H("b61"), src: kept, size: kept.length, usedAt: Date.now() }]);
  // As the page "Sign in again" reloads into: the module loads, and no picture is read.
  const c = await client({ idb, storage, line: "dialling" });
  await settle();
  await c.mod.picturesIdle();
  assert.equal(idb.stats.opens, 1, "opened for the clearing alone");
  assert.equal(idb.stats.gets, 0, "nothing read");
  assert.equal(idb.rows().size, 0, "the device's store emptied");
  assert.ok(!storage.rows.has(OWED), "paid: the mark let go");
  assert.deepEqual(c.asked, []);
});

test("two sign-outs whose clears overlap keep the mark until the last of them is done", async () => {
  const idb = fakeIndexedDB();
  const kept = `data:image/png;base64,${pngOf(H("b71"))}`;
  idb.seed([{ at: H("b71"), src: kept, size: kept.length, usedAt: Date.now() }]);
  const c = await client({ idb });
  assert.equal(await c.mod.loadPicture(H("b71")), kept, "the store open");
  idb.holdClears();
  c.signOut();
  await until(() => idb.heldClears() === 1, "the first clear begun");
  // Signed in again and out again while the first clear is still going: a second clear, on the same connection.
  c.resume();
  await settle();
  c.signOut();
  await until(() => idb.heldClears() === 2, "the second clear begun");
  assert.equal(c.storage.rows.get(OWED), "1");
  // The first is done, the second not: a reload now must still find the debt.
  idb.releaseClear();
  await until(() => idb.stats.cleared === 1, "the first clear done");
  await settle();
  assert.equal(c.storage.rows.get(OWED), "1", "kept while the second clear is going");
  idb.releaseClear();
  await c.mod.picturesIdle();
  assert.equal(idb.stats.cleared, 2);
  assert.ok(!c.storage.rows.has(OWED), "both done: the mark let go");
  assert.equal(idb.stats.opens, 1, "one connection throughout");
  assert.equal(idb.rows().size, 0);
});

test("a page whose localStorage cannot be reached still loads, draws and empties the device's store on sign-out", async () => {
  const idb = fakeIndexedDB();
  const kept = `data:image/png;base64,${pngOf(H("b51"))}`;
  idb.seed([{ at: H("b51"), src: kept, size: kept.length, usedAt: Date.now() }]);
  const c = await client({ idb, storage: "blocked" });
  assert.equal(await c.mod.loadPicture(H("b51")), kept);
  c.signOut();
  await settle();
  await c.mod.picturesIdle();
  assert.equal(idb.rows().size, 0, "the device's store emptied");
});

// ---------------------------------------------------------------------------
// An icon chosen to upload
// ---------------------------------------------------------------------------

const BROWSER = ["FileReader", "createImageBitmap", "document"];
const before = new Map(BROWSER.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
/** Puts back what `browserish` stood in for, so no later test runs in a pretend browser. */
function unbrowser() {
  for (const [k, d] of before) {
    if (d) Object.defineProperty(globalThis, k, d);
    else delete globalThis[k];
  }
}
/** `run` with a browser's file reading, decoding and canvas stood in, put back after whatever happens. */
async function inBrowser(run) {
  try {
    return await run();
  } finally {
    unbrowser();
  }
}

/** A browser's file reading, decoding and canvas, as far as an upload uses them. */
function browserish({ decoded = { width: 600, height: 300 }, decodeFails = false, out = [] } = {}) {
  const calls = { decoded: 0, toBlob: [], canvas: null };
  globalThis.FileReader = class {
    readAsDataURL(blob) {
      blob.arrayBuffer().then((b) => {
        this.result = `data:${blob.type};base64,${Buffer.from(b).toString("base64")}`;
        this.onload();
      });
    }
  };
  globalThis.createImageBitmap = async () => {
    calls.decoded++;
    if (decodeFails) throw new Error("not a picture this browser draws");
    return { ...decoded, close() {} };
  };
  globalThis.document = {
    createElement: () => {
      const canvas = {
        width: 0,
        height: 0,
        getContext: () => ({ drawImage() {} }),
        toBlob(done, type) {
          calls.toBlob.push(type);
          const next = out.shift();
          done(next ? new Blob([next.bytes], { type: next.type }) : null);
        },
      };
      calls.canvas = canvas;
      return canvas;
    },
  };
  return calls;
}
const fileOf = (head, size, type, name = "icon") => new File([Buffer.concat([Buffer.from(head, "base64"), Buffer.alloc(size)])], name, { type });
const webpBytes = (n) => Buffer.concat([Buffer.from(WEBP, "base64"), Buffer.alloc(n)]);
const pngBytes = (n) => Buffer.concat([Buffer.from(PNG, "base64"), Buffer.alloc(n)]);

test("a large icon is drawn down to 256px on its longest side, its shape kept", () =>
  inBrowser(async () => {
    const c = await client();
    const calls = browserish({ out: [{ bytes: webpBytes(2000), type: "image/webp" }] });
    const got = await c.mod.prepareIconUpload(fileOf(PNG, 40 * 1024, "image/png"));
    assert.deepEqual([calls.canvas.width, calls.canvas.height], [256, 128]);
    assert.deepEqual(calls.toBlob, ["image/webp"]);
    assert.equal(got.mediaType, "image/webp");
    assert.equal(c.mod.detectPictureMediaType(got.data), "image/webp");
    assert.ok(Buffer.from(got.data, "base64").length < 40 * 1024);
  }));

test("a browser that writes no WebP gives its PNG, used as it is", () =>
  inBrowser(async () => {
    const c = await client();
    const calls = browserish({ decoded: { width: 300, height: 900 }, out: [{ bytes: pngBytes(3000), type: "image/png" }] });
    const got = await c.mod.prepareIconUpload(fileOf(JPEG, 50 * 1024, "image/jpeg"));
    assert.deepEqual([calls.canvas.width, calls.canvas.height], [85, 256]);
    assert.deepEqual(calls.toBlob, ["image/webp"], "drawn once");
    assert.equal(got.mediaType, "image/png");
  }));

test("drawn down only when that is smaller; GIFs and small files as they are; a failure sends the file", () =>
  inBrowser(async () => {
    const c = await client();
    {
      const file = fileOf(PNG, 40 * 1024, "image/png");
      browserish({ out: [{ bytes: webpBytes(60 * 1024), type: "image/webp" }] });
      const got = await c.mod.prepareIconUpload(file);
      assert.equal(got.data, Buffer.from(await file.arrayBuffer()).toString("base64"), "larger drawn: the file");
      assert.equal(got.mediaType, "image/png");
    }
    {
      const file = fileOf(GIF, 80 * 1024, "image/gif");
      const calls = browserish();
      const got = await c.mod.prepareIconUpload(file);
      assert.equal(calls.decoded, 0, "a GIF is never drawn");
      assert.equal(got.mediaType, "image/gif");
      assert.equal(got.data, Buffer.from(await file.arrayBuffer()).toString("base64"));
    }
    {
      const file = fileOf(PNG, 1000, "image/png");
      const calls = browserish();
      const got = await c.mod.prepareIconUpload(file);
      assert.equal(calls.decoded, 0, "a small file is never drawn");
      assert.equal(got.data, Buffer.from(await file.arrayBuffer()).toString("base64"));
    }
    {
      const file = fileOf(WEBP, 40 * 1024, "");
      browserish({ decodeFails: true });
      const got = await c.mod.prepareIconUpload(file);
      assert.equal(got.data, Buffer.from(await file.arrayBuffer()).toString("base64"), "not decoded: the file");
      assert.equal(got.mediaType, "image/webp", "typed by its bytes");
    }
    {
      const file = fileOf(PNG, 40 * 1024, "image/png");
      const calls = browserish({ out: [] });
      calls.canvas = null;
      globalThis.document.createElement = () => ({ getContext: () => null });
      const got = await c.mod.prepareIconUpload(file);
      assert.equal(got.data, Buffer.from(await file.arrayBuffer()).toString("base64"), "no canvas: the file");
    }
    // A canvas that writes nothing: the file.
    {
      const file = fileOf(PNG, 40 * 1024, "image/png");
      browserish({ out: [] });
      const got = await c.mod.prepareIconUpload(file);
      assert.equal(got.data, Buffer.from(await file.arrayBuffer()).toString("base64"));
    }
  }));

test("an icon goes up at most ICON_MOST, so it never closes a pill.link relay: a large GIF drawn down, one that cannot be refused", () =>
  inBrowser(async () => {
    const c = await client();
    assert.equal(c.mod.ICON_MOST, 512 * 1024);
    {
      // A GIF at the most goes as it is.
      const file = fileOf(GIF, c.mod.ICON_MOST - Buffer.from(GIF, "base64").length, "image/gif");
      const calls = browserish();
      const got = await c.mod.prepareIconUpload(file);
      assert.equal(calls.decoded, 0);
      assert.equal(got.mediaType, "image/gif");
    }
    {
      // A GIF past it is drawn down (its first frame), as any picture.
      const file = fileOf(GIF, 2 * 1024 * 1024, "image/gif");
      const calls = browserish({ out: [{ bytes: webpBytes(9000), type: "image/webp" }] });
      const got = await c.mod.prepareIconUpload(file);
      assert.equal(calls.decoded, 1);
      assert.equal(got.mediaType, "image/webp");
      assert.ok(Buffer.from(got.data, "base64").length < c.mod.ICON_MOST);
    }
    {
      // A GIF past it that cannot be drawn: refused before anything is read or sent.
      const file = fileOf(GIF, c.mod.ICON_MOST + 1, "image/gif");
      browserish({ decodeFails: true });
      let read = 0;
      const Reader = globalThis.FileReader;
      globalThis.FileReader = class extends Reader {
        readAsDataURL(blob) {
          read++;
          super.readAsDataURL(blob);
        }
      };
      await assert.rejects(c.mod.prepareIconUpload(file), (e) => e.message === c.mod.ICON_TOO_LARGE);
      assert.equal(read, 0, "never read");
    }
    {
      // A PNG whose drawing is still too large, or larger: refused.
      const file = fileOf(PNG, 900 * 1024, "image/png");
      browserish({ out: [{ bytes: webpBytes(600 * 1024), type: "image/webp" }] });
      await assert.rejects(c.mod.prepareIconUpload(file), (e) => e.message === c.mod.ICON_TOO_LARGE);
    }
    {
      // Drawn down under the most: that goes, though the file is far over.
      const file = fileOf(PNG, 900 * 1024, "image/png");
      browserish({ out: [{ bytes: webpBytes(500 * 1024), type: "image/webp" }] });
      const got = await c.mod.prepareIconUpload(file);
      assert.equal(got.mediaType, "image/webp");
    }
    // The words say what to do.
    assert.match(c.mod.ICON_TOO_LARGE, /under 512 KB/);
  }));

test("a picture's type is what its first bytes say", async () => {
  const c = await client();
  const t = c.mod.detectPictureMediaType;
  assert.deepEqual([t(PNG), t(JPEG), t(GIF), t(WEBP)], ["image/png", "image/jpeg", "image/gif", "image/webp"]);
  assert.equal(t(b64(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"))), null);
  assert.equal(t(b64(Buffer.from("RIFF0000AVI LIST"))), null);
  assert.equal(t("not base64!"), null);
  assert.equal(t(""), null);
  assert.ok(c.mod.isPictureSrc(`data:image/png;base64,${PNG}`));
  assert.ok(!c.mod.isPictureSrc(`data:image/jpeg;base64,${PNG}`), "typed one way, another inside");
  assert.ok(!c.mod.isPictureSrc(`data:image/svg+xml;base64,${PNG}`));
  assert.ok(!c.mod.isPictureSrc(`data:image/png,${PNG}`), "not base64");
});

// ---------------------------------------------------------------------------
// The assistant's picture chosen to upload
// ---------------------------------------------------------------------------

/** A canvas that keeps what was drawn on it: the fill, the drawing's source and target squares, each JPEG asked for. */
function avatarBrowser({ decoded = { width: 1200, height: 800 }, decodeFails = false, out = [] } = {}) {
  const calls = browserish({ decoded, decodeFails, out });
  const make = globalThis.document.createElement;
  calls.drawn = [];
  calls.qualities = [];
  globalThis.document.createElement = () => {
    const canvas = make();
    const ops = [];
    calls.ops = ops;
    canvas.getContext = () => ({
      set fillStyle(v) {
        ops.push(["fillStyle", v]);
      },
      fillRect: (...a) => ops.push(["fillRect", ...a]),
      drawImage: (_src, ...a) => (ops.push(["drawImage"]), calls.drawn.push(a)),
    });
    const toBlob = canvas.toBlob;
    canvas.toBlob = (done, type, quality) => (calls.qualities.push(quality), toBlob.call(canvas, done, type, quality));
    return canvas;
  };
  return calls;
}
const jpegBytes = (n) => Buffer.concat([Buffer.from(JPEG, "base64"), Buffer.alloc(n)]);

test("an assistant's picture goes up a square JPEG of at most 512px: its middle square, on white first", () =>
  inBrowser(async () => {
    const c = await client();
    const calls = avatarBrowser({ decoded: { width: 1200, height: 800 }, out: [{ bytes: jpegBytes(40 * 1024), type: "image/jpeg" }] });
    const got = await c.mod.prepareAvatarUpload(fileOf(PNG, 300 * 1024, "image/png"));
    assert.deepEqual([calls.canvas.width, calls.canvas.height], [512, 512], "square, drawn down to 512");
    assert.deepEqual(calls.drawn, [[200, 0, 800, 800, 0, 0, 512, 512]], "the middle square of the shorter side");
    assert.deepEqual(calls.ops.slice(0, 3), [["fillStyle", "#ffffff"], ["fillRect", 0, 0, 512, 512], ["drawImage"]], "white under a transparent picture, before it is drawn");
    assert.deepEqual(calls.toBlob, ["image/jpeg"]);
    assert.equal(got.mediaType, "image/jpeg");
    assert.equal(c.mod.detectPictureMediaType(got.data), "image/jpeg");
  }));

test("an assistant's picture smaller than 512px stays its size, square; a tall one keeps its middle", () =>
  inBrowser(async () => {
    const c = await client();
    const calls = avatarBrowser({ decoded: { width: 300, height: 900 }, out: [{ bytes: jpegBytes(9000), type: "image/jpeg" }] });
    await c.mod.prepareAvatarUpload(fileOf(WEBP, 1000, "image/webp"));
    assert.deepEqual([calls.canvas.width, calls.canvas.height], [300, 300], "never drawn up");
    assert.deepEqual(calls.drawn, [[0, 300, 300, 300, 0, 0, 300, 300]]);
    // Even a small JPEG is drawn again: square, and on white.
    const again = avatarBrowser({ decoded: { width: 64, height: 64 }, out: [{ bytes: jpegBytes(500), type: "image/jpeg" }] });
    await c.mod.prepareAvatarUpload(fileOf(JPEG, 500, "image/jpeg"));
    assert.equal(again.decoded, 1);
    assert.deepEqual([again.canvas.width, again.canvas.height], [64, 64]);
  }));

test("an assistant's picture is written at lower qualities until it is at most ICON_MOST; past them, refused", () =>
  inBrowser(async () => {
    const c = await client();
    const big = c.mod.ICON_MOST + 1;
    {
      const calls = avatarBrowser({ out: [{ bytes: jpegBytes(big), type: "image/jpeg" }, { bytes: jpegBytes(big), type: "image/jpeg" }, { bytes: jpegBytes(300 * 1024), type: "image/jpeg" }] });
      const got = await c.mod.prepareAvatarUpload(fileOf(PNG, 2 * 1024 * 1024, "image/png"));
      assert.deepEqual(calls.qualities, [0.9, 0.82, 0.72], "stops at the first that fits");
      assert.ok(Buffer.from(got.data, "base64").length <= c.mod.ICON_MOST);
    }
    {
      const calls = avatarBrowser({ out: [0, 1, 2, 3].map(() => ({ bytes: jpegBytes(big), type: "image/jpeg" })) });
      await assert.rejects(c.mod.prepareAvatarUpload(fileOf(PNG, 2 * 1024 * 1024, "image/png")), (e) => e.message === c.mod.AVATAR_TOO_LARGE);
      assert.deepEqual(calls.qualities, [0.9, 0.82, 0.72, 0.6]);
    }
  }));

test("an assistant's picture that cannot be read, or a browser that writes no JPEG, is refused before anything goes", () =>
  inBrowser(async () => {
    const c = await client();
    avatarBrowser({ decodeFails: true });
    await assert.rejects(c.mod.prepareAvatarUpload(fileOf(PNG, 1000, "image/png")), (e) => e.message === c.mod.AVATAR_UNREADABLE);
    avatarBrowser({ decoded: { width: 0, height: 0 } });
    await assert.rejects(c.mod.prepareAvatarUpload(fileOf(PNG, 1000, "image/png")), (e) => e.message === c.mod.AVATAR_UNREADABLE);
    avatarBrowser({ out: [{ bytes: pngBytes(900), type: "image/png" }] });
    await assert.rejects(c.mod.prepareAvatarUpload(fileOf(PNG, 1000, "image/png")), (e) => e.message === c.mod.AVATAR_UNREADABLE, "a PNG where a JPEG was asked: never sent");
    avatarBrowser({ out: [] });
    await assert.rejects(c.mod.prepareAvatarUpload(fileOf(PNG, 1000, "image/png")), (e) => e.message === c.mod.AVATAR_UNREADABLE, "nothing written");
    // The words say what to do.
    assert.match(c.mod.AVATAR_UNREADABLE, /PNG, JPEG, GIF or WebP/);
    assert.match(c.mod.AVATAR_TOO_LARGE, /smaller/);
    assert.equal(c.mod.AVATAR_EDGE, 512);
  }));

test("the upload tests leave no pretend browser behind", () => {
  for (const [k, d] of before) assert.deepEqual(Object.getOwnPropertyDescriptor(globalThis, k), d, k);
});
