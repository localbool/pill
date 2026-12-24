// The device's copy written and read a chunk at a time (`disk.ts`, "How rows are kept"): a large base goes in several
// records, never one text of every row; a kind's chunks are its own alone, and go when it shrinks or empties; a copy an
// older client kept in one record reads as it always did, and that client never builds on one kept in chunks; and the
// commands waiting outlive all of it.

import "fake-indexeddb/auto";
import { test } from "node:test";
import assert from "node:assert/strict";

import { IdbDisk, baseRange, chunkKey, chunksOf } from "../src/disk.js";
import type { Delta, Waiting } from "../src/disk.js";
import { KINDS } from "../src/frames.js";
import type { Row } from "../src/frames.js";

const SMALL = 400;
const HAVE = { core: 7, open: 7, threads: 7 };

const rowsFor = (n: number, prefix: string, rev = 1): Row[] => Array.from({ length: n }, (_, k) => ({ id: `${prefix}_${String(k).padStart(4, "0")}`, title: `Row ${k} "quoted" \u0001 é`, rev }));
const saveOf = (more: Partial<Delta>): Delta => ({ wholes: [], emptied: [], rows: new Map(), have: HAVE, partial: false, runs: [], runsGone: [], ...more });
const command = (n: number): Waiting => ({ n, id: `cmd_${n}`, name: "thread.send", args: { text: `words ${n}` }, made: 1 });

function asked<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Runs `fn` on the device's own database, as it is. */
async function raw<T>(name: string, fn: (tx: IDBTransaction) => Promise<T> | T): Promise<T> {
  const db = await asked(indexedDB.open(`pill-sync:${name}`));
  const tx = db.transaction(["base", "rows", "meta", "outbox"], "readwrite");
  const over = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
  const out = await fn(tx);
  await over;
  db.close();
  return out;
}
const baseKeys = (name: string) => raw(name, async (tx) => (await asked(tx.objectStore("base").getAllKeys())).map(String));
const metaKeys = (name: string) => raw(name, async (tx) => (await asked(tx.objectStore("meta").getAllKeys())).map(String));

/** What a launch reads: both reads, by kind. */
async function read(name: string): Promise<{ first: Awaited<ReturnType<IdbDisk["loadFirst"]>>; rows: Record<string, Row[]> }> {
  const disk = new IdbDisk(name, indexedDB, { chunkChars: SMALL });
  const first = await disk.loadFirst();
  const rest = await disk.loadRest();
  disk.close();
  const rows: Record<string, Row[]> = {};
  for (const [kind, , row] of [...(first?.rows ?? []), ...rest.rows]) (rows[kind] ??= []).push(row);
  return { first, rows };
}

const small = (name: string) => new IdbDisk(name, indexedDB, { chunkChars: SMALL });

test("rows go to text in chunks of about the size asked, one at a time, and are the same rows back", () => {
  const rows = rowsFor(50, "a");
  const chunks = [...chunksOf(rows, SMALL)];
  assert.ok(chunks.length > 5);
  assert.ok(chunks.every((text) => text.length <= SMALL + 2), "none past the size asked, but for its brackets");
  assert.deepEqual(chunks.flatMap((text) => JSON.parse(text) as Row[]), rows);
  // A row larger than a chunk is one of its own; no row is none.
  const big = { id: "big", text: "x".repeat(3 * SMALL) };
  assert.deepEqual([...chunksOf([rows[0]!, big, rows[1]!], SMALL)].map((text) => (JSON.parse(text) as Row[]).length), [1, 1, 1]);
  assert.deepEqual([...chunksOf([], SMALL)], []);
  // One at a time: nothing past the chunk asked for is turned into text yet but the row that did not fit it.
  let taken = 0;
  const counted = (function* () {
    for (const row of rows) {
      taken++;
      yield row;
    }
  })();
  chunksOf(counted, SMALL).next();
  assert.ok(taken < 10, `${taken} of 50 rows read for the first chunk`);
});

test("a kind's range holds its own base and chunks alone, never those of a kind whose name starts with it", () => {
  const range = baseRange("item");
  for (const key of ["item", chunkKey("item", 0), chunkKey("item", 9_999), chunkKey("item", 12_345)]) assert.ok(range.includes(key), JSON.stringify(key));
  for (const key of ["item_thing", chunkKey("item_thing", 0), "items", "ite", "its", "hold"]) assert.ok(!range.includes(key), JSON.stringify(key));
  // Every kind held, against every other.
  const kinds = Object.values(KINDS).flat();
  for (const a of kinds) for (const b of kinds) assert.equal(baseRange(a).includes(b) || baseRange(a).includes(chunkKey(b, 0)), a === b, `${a} and ${b}`);
});

test("a large base is kept in chunks and read back whole, a first screen's kind and another's; a small one is one record", async () => {
  const name = "chunks-round";
  const disk = small(name);
  const threads = rowsFor(40, "thr");
  const jobs = rowsFor(60, "job");
  const items = rowsFor(2, "itm");
  await disk.save(saveOf({ wholes: [["thread", threads], ["job", jobs], ["item", items]], rows: new Map<string, Row | undefined>([["job\u0001job_0003", { id: "job_0003", title: "Changed", rev: 9 }], ["job\u0001job_0004", undefined]]) }));
  disk.close();
  const keys = await baseKeys(name);
  assert.ok(keys.includes("item"), "one that fits is one record under its kind, as it always was");
  for (const kind of ["thread", "job"]) {
    assert.ok(!keys.includes(kind));
    assert.ok(keys.filter((key) => key.startsWith(`${kind}\u0001`)).length > 3, `${kind} is in chunks`);
  }
  const { first, rows } = await read(name);
  assert.deepEqual(first!.have, HAVE);
  assert.ok(first!.rows.every(([kind]) => kind === "thread"), "the first read takes a first screen's kinds alone");
  assert.deepEqual(rows.thread, threads);
  assert.deepEqual(rows.item, items);
  assert.equal(rows.job!.length, 59);
  assert.equal(rows.job!.find((r) => r.id === "job_0003")!.title, "Changed", "a delta stands over its chunk");
});

test("a base that shrinks or empties leaves no chunk behind, and never touches another kind's", async () => {
  const name = "chunks-shrink";
  const disk = small(name);
  const links = rowsFor(40, "lnk").map((r, k) => ({ item: `itm_${k}`, thing: `thg_${k}`, rev: r.rev! }));
  await disk.save(saveOf({ wholes: [["item", rowsFor(60, "itm")], ["item_thing", links]] }));
  const linkKeys = (await baseKeys(name)).filter((key) => key.startsWith("item_thing"));
  const count = async () => (await baseKeys(name)).filter((key) => key === "item" || key.startsWith("item\u0001")).length;
  const before = await count();
  // Fewer chunks.
  const fewer = rowsFor(20, "itm", 2);
  await disk.save(saveOf({ wholes: [["item", fewer]] }));
  assert.ok((await count()) < before && (await count()) > 1);
  assert.deepEqual((await read(name)).rows.item, fewer);
  // One record.
  const one = rowsFor(1, "itm", 3);
  await disk.save(saveOf({ wholes: [["item", one]] }));
  assert.equal(await count(), 1);
  assert.deepEqual((await read(name)).rows.item, one);
  // Chunks again, then nothing.
  await disk.save(saveOf({ wholes: [["item", rowsFor(60, "itm")]] }));
  await disk.save(saveOf({ emptied: ["item"] }));
  assert.equal(await count(), 0);
  const { rows } = await read(name);
  assert.equal(rows.item, undefined);
  assert.deepEqual((await baseKeys(name)).filter((key) => key.startsWith("item_thing")), linkKeys, "the links' chunks stand");
  assert.deepEqual(rows.item_thing, links);
  disk.close();
});

test("a copy an older client kept, each base one record however large, reads as it did, and goes to chunks when written", async () => {
  const name = "chunks-legacy";
  const seed = small(name);
  await seed.save(saveOf({}));
  await seed.putCommand(command(1));
  seed.close();
  const threads = rowsFor(40, "thr");
  const jobs = rowsFor(60, "job");
  await raw(name, (tx) => {
    tx.objectStore("base").put(JSON.stringify(threads), "thread");
    tx.objectStore("base").put(JSON.stringify(jobs), "job");
  });
  const legacy = await read(name);
  assert.deepEqual(legacy.first!.have, HAVE);
  assert.deepEqual(legacy.rows, { thread: threads, job: jobs });
  // Written whole: its one record goes with its chunks in.
  const disk = small(name);
  await disk.save(saveOf({ wholes: [["job", jobs.slice(0, 50)]] }));
  disk.close();
  assert.ok(!(await baseKeys(name)).includes("job"));
  const after = await read(name);
  assert.deepEqual(after.rows, { thread: threads, job: jobs.slice(0, 50) });
  assert.deepEqual(after.first!.outbox, [command(1)], "the commands waiting stand");
});

test("an older client finds no revisions over a copy kept in chunks; what it writes since stands, and its leavings go", async () => {
  const name = "chunks-older";
  const disk = small(name);
  await disk.putCommand(command(1));
  await disk.save(saveOf({ wholes: [["thread", rowsFor(40, "thr")], ["job", rowsFor(60, "job")]], partial: true, wsJobsBounded: true, wsSeedJobs: 60, jobsKept: 60 }));
  let meta = await metaKeys(name);
  assert.ok(!meta.includes("have") && !meta.includes("wsHave"), "no revisions it would read over rows it cannot find");
  let first = (await read(name)).first!;
  assert.deepEqual([first.have, first.partial, first.wsJobsBounded, first.jobsKept], [HAVE, true, true, 60]);

  // It took everything afresh, and wrote its own: a base in one record, its revisions, and nothing of what it does not know.
  const theirs = rowsFor(3, "thr", 8);
  await raw(name, (tx) => {
    tx.objectStore("base").put(JSON.stringify(theirs), "thread");
    tx.objectStore("meta").put({ core: 8, open: 8, threads: 8 }, "wsHave");
  });
  const back = await read(name);
  first = back.first!;
  assert.equal(first.have.threads, 8, "by the revisions it kept");
  assert.equal(first.partial, true);
  assert.deepEqual([first.wsJobsBounded, first.jobsKept], [undefined, undefined], "what was said of the copy before is not of this one");
  assert.deepEqual(back.rows, { thread: theirs }, "never a job of the copy it did not build on");
  // The next save, of a change alone, takes the chunks off the device.
  await disk.save(saveOf({ have: null, partial: true, rows: new Map([["thread\u0001thr_0001", { id: "thr_0001", title: "New", rev: 9 }]]) }));
  assert.deepEqual(await baseKeys(name), ["thread"]);
  meta = await metaKeys(name);
  assert.ok(meta.includes("wsHave") && !meta.includes("chunkedHave") && !meta.includes("have"));
  assert.equal((await read(name)).first!.have.threads, 8);

  // One from before working sets writes `have`: every row again.
  await disk.save(saveOf({ wholes: [["job", rowsFor(60, "job")]], partial: true }));
  await raw(name, (tx) => void tx.objectStore("meta").put({ core: 9, open: 9, threads: 9 }, "have"));
  first = (await read(name)).first!;
  assert.deepEqual([first.partial, first.have.threads], [false, 9]);
  assert.deepEqual(first.outbox, [command(1)]);
  disk.close();
});

test("the revisions move with the way the bases are kept, though they did not change", async () => {
  const name = "chunks-move";
  const disk = small(name);
  await disk.save(saveOf({ wholes: [["job", rowsFor(1, "job")]], partial: true }));
  const kept = async () => (await metaKeys(name)).filter((key) => /have/i.test(key));
  assert.deepEqual(await kept(), ["wsHave"]);
  await disk.save(saveOf({ wholes: [["job", rowsFor(60, "job")]], have: null, partial: true }));
  assert.deepEqual(await kept(), ["chunkedHave"]);
  assert.deepEqual((await read(name)).first!.have, HAVE);
  await disk.save(saveOf({ wholes: [["job", rowsFor(1, "job")]], have: null, partial: true }));
  assert.deepEqual(await kept(), ["wsHave"]);
  assert.deepEqual((await read(name)).first!.have, HAVE);
  disk.close();
});

test("a save cut short among its chunks leaves the save before it whole, its revisions and commands too", async () => {
  const name = "chunks-cut";
  const disk = small(name);
  const jobs = rowsFor(60, "job");
  await disk.save(saveOf({ wholes: [["job", jobs]], outbox: [command(1)] }));
  // The last row cannot be written out, long after the first chunks went to the database.
  const loop: Record<string, unknown> = { id: "job_9999" };
  loop.self = loop;
  await assert.rejects(disk.save(saveOf({ wholes: [["thread", rowsFor(40, "thr")], ["job", [...rowsFor(50, "job", 2), loop as Row]]], have: { core: 9, open: 9, threads: 9 }, outbox: [] })), TypeError);
  const { first, rows } = await read(name);
  assert.deepEqual(first!.have, HAVE);
  assert.deepEqual(rows, { job: jobs });
  assert.deepEqual(first!.outbox, [command(1)]);
  // And the disk goes on.
  await disk.save(saveOf({ wholes: [["job", rowsFor(50, "job", 2)]], have: { core: 9, open: 9, threads: 9 } }));
  assert.equal((await read(name)).first!.have.open, 9);
  disk.close();
});

test("a large save hands the database about one chunk of text at a time", async () => {
  const name = "chunks-paced";
  const disk = small(name);
  await disk.save(saveOf({}));
  const db = await (disk as unknown as { db: Promise<IDBDatabase> }).db;
  let out = 0;
  let most = 0;
  const proto = Object.getPrototypeOf(db.transaction("base").objectStore("base")) as { put: IDBObjectStore["put"] };
  const put = proto.put;
  proto.put = function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
    const req = put.call(this, value, key);
    if (typeof value === "string" && this.name === "base") {
      const size = value.length;
      out += size;
      most = Math.max(most, out);
      req.addEventListener("success", () => (out -= size));
    }
    return req;
  };
  try {
    await disk.save(saveOf({ wholes: KINDS.open.map((kind) => [kind, rowsFor(40, kind)]) }));
  } finally {
    proto.put = put;
  }
  assert.ok(most > 0 && most <= 2 * SMALL + 4, `${most} characters waited at once`);
  disk.close();
});

/** What a client from before chunks does at its first save after a start with no network: every chunk goes, as a kind it does not know, and no revisions are said. */
const olderSave = (name: string, more: (tx: IDBTransaction) => void = () => {}) =>
  raw(name, async (tx) => {
    for (const key of (await asked(tx.objectStore("base").getAllKeys())).map(String)) if (key.includes("\u0001")) tx.objectStore("base").delete(key);
    more(tx);
  });

test("chunks an older client took away without a word of the revisions: none stands, read or saved over", async () => {
  const name = "chunks-taken";
  const disk = small(name);
  await disk.putCommand(command(1));
  await disk.save(saveOf({ wholes: [["project", rowsFor(2, "prj")], ["thread", rowsFor(3, "thr")], ["job", rowsFor(60, "job")], ["wiki_page", rowsFor(60, "wik")]], partial: true }));
  assert.deepEqual((await read(name)).first!.have, HAVE, "every chunk there: as they were");
  // It also wrote the first rows of a catch-up cut short over a kind that is in no chunks, and said nothing of that either.
  await olderSave(name, (tx) => void tx.objectStore("base").put(JSON.stringify(rowsFor(1, "prj")), "project"));
  const nothing = { core: 0, open: 0, threads: 0 };
  let back = await read(name);
  assert.deepEqual(back.first!.have, nothing, "no collection's revision stands over rows the device may lack");
  assert.equal(back.first!.partial, true);
  assert.equal(back.rows.thread!.length, 3, "what is left is drawn until the hub answers");
  assert.deepEqual(back.first!.outbox, [command(1)]);
  // A save that says no revisions, before the hub answers: the old ones never come back, whatever it writes.
  await disk.save(saveOf({ have: null, partial: true, rows: new Map([["thread\u0001thr_0001", { id: "thr_0001", title: "New", rev: 9 }]]) }));
  assert.deepEqual((await read(name)).first!.have, nothing);
  await disk.save(saveOf({ have: null, partial: true, wholes: [["job", rowsFor(50, "job")]] }));
  assert.deepEqual((await read(name)).first!.have, nothing, "nor with new chunks in");
  // Taken afresh: whole again.
  await disk.save(saveOf({ wholes: [["job", rowsFor(60, "job")]], partial: true, have: { core: 9, open: 9, threads: 9 } }));
  back = await read(name);
  assert.deepEqual([back.first!.have.open, back.rows.job!.length], [9, 60]);
  disk.close();
});

test("one chunk missing is enough, and a base written again in fewer or more is whole", async () => {
  const name = "chunks-counted";
  const disk = small(name);
  for (const n of [60, 20, 90]) {
    await disk.save(saveOf({ wholes: [["job", rowsFor(n, "job")]], have: n === 60 ? HAVE : null, partial: true }));
    const back = await read(name);
    assert.deepEqual([back.first!.have, back.rows.job!.length], [HAVE, n], "the counts move with the chunks, though the revisions did not");
  }
  await raw(name, (tx) => void tx.objectStore("base").delete(chunkKey("job", 1)));
  assert.deepEqual((await read(name)).first!.have, { core: 0, open: 0, threads: 0 });
  disk.close();
});
