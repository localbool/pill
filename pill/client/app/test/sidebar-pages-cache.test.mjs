// Sidebar Pages (S3): a Page's bundle kept on the device by its SHA-256. A hit is the bundle (checked against its
// hash), a damaged copy is dropped, a bundle that does not hash to its key or is over 2 MiB is refused, and the least
// recently used go first past a count or a size. The IndexedDB store is driven through a small stand-in IndexedDB.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { load } from "./ts.mjs";

const { BundleCache, memoryStore, idbStore, sha256Hex, BUNDLE_MOST } = await load("sidebar-pages/cache");

const sha = (s) => createHash("sha256").update(s, "utf8").digest("hex");
const page = (i) => `<main class="u-page">${"x".repeat(100)}${i}</main>`;

test("sha256Hex is SHA-256 of the UTF-8 bytes", async () => {
  for (const s of ["", "abc", "Ledger − 12 → ✓"]) assert.equal(await sha256Hex(s), sha(s));
});

test("a hit is the bundle, and touching it makes it recent; a miss is null", async () => {
  let t = 100;
  const store = memoryStore();
  const c = new BundleCache(store, { now: () => t });
  const b = page(1);
  await c.put(sha(b), b);
  assert.equal((await store.getMeta(sha(b))).used, 100);
  t = 200;
  assert.equal(await c.get(sha(b)), b);
  assert.equal((await store.getMeta(sha(b))).used, 200);
  assert.equal(await c.get(sha("other")), null);
  assert.equal(await c.get("not-a-sha"), null);
});

test("refused: a bundle that does not hash to its key, a bad key, one over 2 MiB", async () => {
  const c = new BundleCache(memoryStore());
  await assert.rejects(c.put(sha("a"), "b"), /hashes to/);
  await assert.rejects(c.put("ABC", "a"), /64 lowercase hex/);
  const big = "x".repeat(BUNDLE_MOST + 1);
  await assert.rejects(c.put(sha(big), big), /at most/);
});

test("a damaged copy is dropped and read again", async () => {
  const store = memoryStore();
  const c = new BundleCache(store);
  const b = page(2);
  await c.put(sha(b), b);
  store.bodies.set(sha(b), b.replace("x", "y"));
  assert.equal(await c.get(sha(b)), null);
  assert.equal(await store.getMeta(sha(b)), undefined, "gone");
  let fetched = 0;
  assert.equal(await c.load(sha(b), async () => (fetched++, b)), b);
  assert.equal(await c.load(sha(b), async () => (fetched++, b)), b);
  assert.equal(fetched, 1, "fetched once, then kept");
});

test("least recently used go first, past the count and past the bytes; the one just put stays", async () => {
  let t = 0;
  const store = memoryStore();
  const c = new BundleCache(store, { maxEntries: 3, maxBytes: 10_000, now: () => ++t });
  const bs = [1, 2, 3].map(page);
  for (const b of bs) await c.put(sha(b), b);
  await c.get(sha(bs[0])); // 1 is now the most recent
  const b4 = page(4);
  await c.put(sha(b4), b4);
  const kept = (await store.metas()).map((m) => m.sha).sort();
  assert.deepEqual(kept, [bs[0], bs[2], b4].map(sha).sort(), "2 was least recent");
  const big = "z".repeat(9_000);
  await c.put(sha(big), big);
  const left = (await store.metas()).map((m) => m.sha);
  assert.ok(left.includes(sha(big)), "the one just put stays even as it pushes the size");
  assert.ok((await store.metas()).reduce((n, m) => n + m.size, 0) <= 10_000);
});

/** A stand-in IndexedDB: object stores of keys to cloned values, requests that settle on the next tick. */
function fakeIDB() {
  const dbs = new Map();
  const later = (f) => setTimeout(f, 0);
  const request = (fn) => {
    const r = { result: undefined, error: null };
    later(() => {
      try {
        r.result = fn();
        r.onsuccess?.();
      } catch (e) {
        r.error = e;
        r.onerror?.();
      }
    });
    return r;
  };
  return {
    opened: 0,
    open(name) {
      this.opened++;
      const req = { result: null, error: null };
      later(() => {
        let db = dbs.get(name);
        const fresh = !db;
        if (!db) {
          const stores = new Map();
          db = {
            stores,
            closed: 0,
            close() {
              this.closed++;
            },
            objectStoreNames: { contains: (n) => stores.has(n) },
            createObjectStore: (n, o = {}) => stores.set(n, { keyPath: o.keyPath, data: new Map() }),
            transaction(names, mode) {
              const tx = { error: null };
              let open = 0;
              const done = () => later(() => open === 0 && tx.oncomplete?.());
              tx.objectStore = (n) => {
                if (!names.includes(n)) throw new Error(`${n} is not in this transaction`);
                const s = stores.get(n);
                const key = (v, k) => (s.keyPath ? v[s.keyPath] : k);
                const op = (fn) => {
                  open++;
                  const r = request(fn);
                  const was = r;
                  setTimeout(() => {
                    open--;
                    done();
                  }, 0);
                  return was;
                };
                return {
                  get: (k) => op(() => structuredClone(s.data.get(k))),
                  getAll: () => op(() => Array.from(s.data.values(), (v) => structuredClone(v))),
                  put: (v, k) => {
                    if (mode !== "readwrite") throw new Error("read-only");
                    return op(() => s.data.set(key(v, k), structuredClone(v)));
                  },
                  delete: (k) => op(() => s.data.delete(k)),
                };
              };
              done();
              return tx;
            },
          };
          dbs.set(name, db);
        }
        req.result = db;
        if (fresh) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
    dbs,
  };
}

test("the IndexedDB store: bodies and their use apart, opened once, eviction reads no body", async () => {
  const idb = fakeIDB();
  const store = idbStore(idb, "pill-sidebar-pages-test");
  let t = 0;
  const c = new BundleCache(store, { maxEntries: 2, now: () => ++t });
  const bs = [1, 2, 3].map(page);
  for (const b of bs) await c.put(sha(b), b);
  assert.equal(idb.opened, 1);
  const db = idb.dbs.get("pill-sidebar-pages-test");
  assert.deepEqual(Array.from(db.stores.keys()).sort(), ["bodies", "metas"]);
  assert.equal(db.stores.get("bodies").data.size, 2);
  assert.deepEqual(Array.from(db.stores.get("metas").data.keys()).sort(), [bs[1], bs[2]].map(sha).sort());
  assert.equal(await c.get(sha(bs[0])), null, "evicted");
  assert.equal(await c.get(sha(bs[2])), bs[2]);
  const m = await store.getMeta(sha(bs[2]));
  assert.equal(m.size, new TextEncoder().encode(bs[2]).length);
  assert.ok(!("html" in m) && !("body" in m), "a meta holds no body");
});

test("touch is one read-and-write: it updates a kept bundle's use, and never brings back one just dropped", async () => {
  const idb = fakeIDB();
  const store = idbStore(idb, "pill-sidebar-pages-touch");
  const b = page(7);
  await new BundleCache(store, { now: () => 10 }).put(sha(b), b);
  const size = new TextEncoder().encode(b).length;
  await store.touch({ sha: sha(b), size: 1, used: 50 });
  assert.deepEqual(await store.getMeta(sha(b)), { sha: sha(b), size, used: 50 }, "only its use changes");
  // Read, then dropped by another call (eviction), then touched: it stays dropped.
  assert.equal(await store.getBody(sha(b)), b);
  await store.delete(sha(b));
  await store.touch({ sha: sha(b), size, used: 60 });
  assert.equal(await store.getMeta(sha(b)), undefined);
  assert.equal(await store.getBody(sha(b)), undefined);
  await store.touch({ sha: sha("never kept"), size: 1, used: 1 });
  assert.deepEqual(await store.metas(), []);
  // The stand-in store behaves the same.
  const mem = memoryStore();
  await mem.touch({ sha: sha(b), size, used: 1 });
  assert.deepEqual(await mem.metas(), []);
});

test("another tab opening a newer database: this one closes it and opens it again when next used", async () => {
  const idb = fakeIDB();
  const store = idbStore(idb, "pill-sidebar-pages-version");
  await store.metas();
  assert.equal(idb.opened, 1);
  const db = idb.dbs.get("pill-sidebar-pages-version");
  assert.equal(typeof db.onversionchange, "function");
  db.onversionchange();
  assert.equal(db.closed, 1, "let go, so the other tab's upgrade is not blocked");
  await store.metas();
  assert.equal(idb.opened, 2, "opened again");
  await store.metas();
  assert.equal(idb.opened, 2, "and kept");
  db.onclose();
  await store.metas();
  assert.equal(idb.opened, 3, "a database the browser closed is opened again too");
});

test("no Web Crypto (not a secure context): nothing can be checked, so nothing is kept and every read is a miss", async () => {
  const store = memoryStore();
  const c = new BundleCache(store, { subtle: null });
  assert.equal(c.enabled, false);
  const b = page(8);
  await c.put(sha(b), b);
  assert.deepEqual(await store.metas(), [], "kept nothing, and said nothing");
  store.bodies.set(sha(b), b);
  assert.equal(await c.get(sha(b)), null, "a miss, never an error");
  let fetched = 0;
  assert.equal(await c.load(sha(b), async () => (fetched++, b)), b);
  assert.equal(await c.load(sha(b), async () => (fetched++, b)), b);
  assert.equal(fetched, 2, "from the hub each time");
  await assert.rejects(c.put("ABC", b), /64 lowercase hex/, "a bad key is still the caller's mistake");
  await assert.rejects(sha256Hex("x", null), /secure context/);
  assert.equal(new BundleCache(memoryStore()).enabled, true, "here, Web Crypto is there");
});
