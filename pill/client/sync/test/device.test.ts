// The copy kept on the device (IndexedDB; here the in-memory one from
// `fake-indexeddb`, which runs the same code). The page is closed and
// opened again: it draws from the device with no network, then catches up
// with only what changed, and ends equal to the record. Commands made
// offline survive the page being closed.

import "fake-indexeddb/auto";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";

import { IdbDisk, carriesSecret } from "../src/disk.js";
import type { Waiting } from "../src/disk.js";
import { startLocal } from "../src/local.js";
import type { Local } from "../src/local.js";
import { LISTS } from "../src/lists.js";
import type { Row } from "../src/frames.js";
import { StandIn, until } from "./hub.js";
import { assertEqualsRecord, checkIns, sleep } from "./util.js";

const quick = { waitFirst: 20, waitMost: 200, dialMost: 1_000, saveEvery: 30 };

/**
 * The pages still open. A test closes each when it passes; one that fails leaves its line and timers up, and the
 * file never ends: those are closed after it, whatever happened.
 */
const pages = new Set<Local>();
async function open(opts: Parameters<typeof startLocal>[0]): Promise<Local> {
  const local = await startLocal(opts);
  const page: Local = {
    ...local,
    close: async () => {
      if (pages.delete(page)) await local.close();
    },
  };
  pages.add(page);
  return page;
}
afterEach(async () => {
  for (const page of [...pages]) await page.close().catch(() => {});
});

test("a page closed and opened again draws from the device, then catches up and equals the record", async () => {
  const hub = await StandIn.start();
  try {
    const world = await hub.ask("world", { threads: 1_000, items: 300, outcomes: 20, asks: 40 });
    const project = world.projects[0] as string;
    const thread = world.first_threads[5] as string;
    await hub.ask("say", { thread, count: 120, per_block: 30 });

    // The first visit: caught up, a thread read, saved.
    const first = await open({ url: hub.url, token: hub.token, disk: new IdbDisk("reopen"), ...quick });
    const rows = await assertEqualsRecord(hub, first.engine);
    const watch = first.pill.watchThread(thread, () => {});
    await until(() => first.pill.thread(thread)?.last === 120);
    watch.stop();
    const before = { rev: first.engine.copy.rev, rows: first.engine.copy.size(), member: first.engine.member };
    await first.close();

    // While the page is closed the workspace goes on.
    for (let n = 0; n < 50; n++) await hub.cmd("thread.rename", { thread: world.first_threads[n], title: `Later ${n}` });
    await hub.ask("say", { thread, count: 30, per_block: 30 });

    // Opened again with no network: everything from the device.
    const second = await open({
      url: hub.url,
      token: hub.token,
      disk: new IdbDisk("reopen"),
      offline: true,
      ...quick,
    });
    try {
      const e = second.engine;
      assert.equal(e.line.state, "offline");
      assert.equal(e.copy.size(), before.rows);
      assert.equal(e.copy.rev, before.rev);
      assert.equal(e.member, before.member);
      assert.equal(e.counts.loaded, rows);
      // Runs are not read at the start: each is read when its thread is opened (below, it goes on from it).
      assert.equal(e.threads.run(thread), undefined, "no run read before its thread is opened");
      const kept = new IdbDisk("reopen");
      assert.equal((await kept.loadRuns([thread]))[0]?.last, 120, "the thread's last pieces are on the device");
      kept.close();
      // A screen draws at once: a list and a row.
      second.pill.watchList(LISTS.discussions(project), () => {});
      second.pill.watchRow("thread", world.first_threads[0], () => {});
      await until(() => second.pill.list(LISTS.discussions(project)) !== undefined);
      // The project's threads, and the check-in its Hive was opened with to place the items.
      assert.equal(second.pill.list(LISTS.discussions(project))!.length, 1_000 / 20 + (await checkIns(hub, project)));
      assert.notEqual(second.pill.row("thread", world.first_threads[0])?.title, "Later 0");

      // Then the network: only what changed comes, and the copy equals the record.
      e.handle({ op: "online" });
      await assertEqualsRecord(hub, e);
      assert.equal(e.copy.resets, 0, "nothing was sent whole");
      await until(() => second.pill.row("thread", world.first_threads[0])?.title === "Later 0");
      const w = second.pill.watchThread(thread, () => {});
      await until(() => second.pill.thread(thread)?.last === 150);
      assert.equal(e.threads.anew, 0, "the thread went on from what the device held");
      assert.ok((e.threads.run(thread)?.pieces[0]?.seq ?? Infinity) <= 120, "the device's pieces were joined in front of the new ones");
      w.stop();
    } finally {
      await second.close();
    }
  } finally {
    await hub.stop();
  }
});

test("commands made offline are kept on the device and sent, in order, when the page is opened again", async () => {
  const hub = await StandIn.start();
  try {
    const thread = (await hub.ask("thread", { title: "A thread" })).id as string;
    const first = await open({ url: hub.url, token: hub.token, disk: new IdbDisk("outbox"), ...quick });
    await assertEqualsRecord(hub, first.engine);
    await hub.ask("offline", { on: true });
    await until(() => first.engine.line.state !== "open");
    for (let n = 0; n < 5; n++) first.pill.send("thread.send", { thread, text: `Kept ${n}` });
    await until(() => first.pill.status.waiting === 5);
    await first.close();
    await hub.ask("offline", { on: false });

    const second = await open({ url: hub.url, token: hub.token, disk: new IdbDisk("outbox"), ...quick });
    try {
      await until(() => second.pill.status.waiting === 0 && second.pill.status.caughtUp, 10_000, "the kept commands answered");
      await assertEqualsRecord(hub, second.engine);
      const row = second.engine.copy.get("thread", thread) as Row;
      assert.deepEqual((row.queued as Row[]).map((m) => m.text), [0, 1, 2, 3, 4].map((n) => `Kept ${n}`));
    } finally {
      await second.close();
    }
  } finally {
    await hub.stop();
  }
});

test("a command that carries a secret is sent from memory and never kept on the device", async () => {
  // Which commands are kept off the device.
  assert.ok(carriesSecret("account.finish_sign_in", { account: "Claude", pasted: "x" }));
  assert.ok(carriesSecret("account.finish_sign_in", { account: "Claude" }), "finishing a sign-in, whatever it carries");
  assert.ok(carriesSecret("account.add", { name: "OpenAI", kind: "key", key: "sk-x" }));
  assert.ok(carriesSecret("anything.else", { refresh_token: "r" }));
  assert.ok(!carriesSecret("account.add", { name: "OpenAI", kind: "key", credential: "openai" }));
  assert.ok(!carriesSecret("thread.send", { thread: "t", text: "the key is under the mat" }));

  const SECRET = "sk-ant-oat-kept-nowhere-on-the-device";
  const hub = await StandIn.start();
  try {
    const thread = (await hub.ask("thread", { title: "A thread" })).id as string;
    const first = await open({ url: hub.url, token: hub.token, disk: new IdbDisk("secrets"), ...quick });
    await assertEqualsRecord(hub, first.engine);
    await hub.ask("offline", { on: true });
    await until(() => first.engine.line.state !== "open");
    first.pill.send("thread.send", { thread, text: "Kept" });
    first.pill.send("account.finish_sign_in", { account: "Claude", pasted: SECRET, refresh_token: SECRET });
    first.pill.send("account.add", { name: "OpenAI", kind: "key", format: "responses", address: "https://api.openai.com", key: SECRET });
    await until(() => first.pill.status.waiting === 3);
    // Written while the tab stands, and again when another takes over.
    await sleep(200);
    await first.close();

    const kept = await new IdbDisk("secrets").loadOutbox();
    assert.deepEqual(kept.map((c) => c.name), ["thread.send"]);
    assert.ok(!JSON.stringify(kept).includes(SECRET), "a secret was written to the device");
    // The disk refuses one too, whoever hands it over.
    const disk = new IdbDisk("secrets");
    await disk.putCommand({ n: 99, id: "c-99", name: "account.finish_sign_in", args: { account: "Claude", pasted: SECRET }, made: Date.now() });
    await disk.replaceOutbox([...kept, { n: 100, id: "c-100", name: "account.add", args: { name: "X", key: SECRET }, made: Date.now() }]);
    assert.ok(!JSON.stringify(await disk.loadOutbox()).includes(SECRET));
  } finally {
    await hub.stop();
  }
});

/** A device database that takes its time over the second read. */
class SlowRest extends IdbDisk {
  constructor(name: string, private wait: number) {
    super(name);
  }
  override async loadRest() {
    await new Promise((r) => setTimeout(r, this.wait));
    return super.loadRest();
  }
}

async function someItems(hub: StandIn, count: number): Promise<string[]> {
  const copy = await hub.ask("copy");
  return (copy.rows.open as Array<{ kind: string; row: Row }>).filter((r) => r.kind === "item").slice(0, count).map((r) => r.row.id as string);
}

test("from the device a first screen draws before the rest is read; what the hub sends is applied at once, never under the device's older rows, and it ends equal to the record", async () => {
  const hub = await StandIn.start();
  try {
    const world = await hub.ask("world", { threads: 1_000, items: 300, outcomes: 20, asks: 40 });
    const project = world.projects[0] as string;
    const first = await open({ url: hub.url, token: hub.token, disk: new IdbDisk("two-steps"), ...quick });
    await assertEqualsRecord(hub, first.engine);
    const outcomes = first.engine.copy.kind("outcome").size;
    assert.ok(outcomes > 0);
    await first.close();

    // Away: threads renamed, items closed (a kind of the second read).
    for (let n = 0; n < 30; n++) await hub.cmd("thread.rename", { thread: world.first_threads[n], title: `Away ${n}` });
    for (const item of await someItems(hub, 10)) await hub.ask("close", { item });

    const second = await open({ url: hub.url, token: hub.token, disk: new SlowRest("two-steps", 400), ...quick }).catch((e) => {
      throw e;
    });
    // `startLocal` waits for the whole copy; a screen waits only for `ready`.
    try {
      const e = second.engine;
      assert.ok(e.whole);
      assert.ok(e.counts.loadMs < e.counts.wholeMs && e.counts.wholeMs >= 400, JSON.stringify(e.counts));
      await assertEqualsRecord(hub, e);
      assert.equal(e.copy.resets, 0, "nothing was sent whole");
      assert.equal(second.pill.status.whole, true);
    } finally {
      await second.close();
    }

    // The same, watched from the page while the second read is held up.
    const disk = new SlowRest("two-steps", 2_000);
    const { Engine } = await import("../src/engine.js");
    const posted: Array<{ op: string; status?: { ready: boolean; whole: boolean } }> = [];
    const threads = 1_000 + (await checkIns(hub));
    const engine = new Engine({ url: hub.url, token: hub.token, disk, post: (m) => posted.push(m as never), ...quick });
    const started = engine.start();
    // Stopped whatever fails: an engine left running keeps its line and timers, and the file never ends.
    try {
      await until(() => engine.ready, 5_000, "the first read");
      assert.equal(engine.whole, false);
      assert.equal(engine.copy.kind("outcome").size, 0, "outcomes come with the second read");
      assert.equal(engine.copy.kind("thread").size, threads, "the thread index came with the first");
      engine.handle({ op: "sub", sub: 1, what: { list: LISTS.discussions(project) } });
      engine.handle({ op: "sub", sub: 2, what: { list: { kind: "outcome" } } });
      await until(() => posted.some((m) => m.op === "values"), 1_000, "a list drawn");
      // The line is up, and its frames are applied as they come, while the second read is still out: the catch-up
      // ends before it, and the second read never writes over what the hub sent (the items closed stay closed).
      await until(() => engine.line.state === "open", 5_000, "the line up before the copy is whole");
      await until(() => engine.caughtUp, 5_000, "caught up while the second read is out");
      assert.equal(engine.whole, false, "the catch-up did not wait for the second read");
      await started;
      assert.equal(engine.copy.kind("outcome").size, outcomes);
      await assertEqualsRecord(hub, engine);
      assert.equal(engine.copy.resets, 0);
    } finally {
      engine.stop();
      await started.catch(() => {});
      await engine.saveNow();
      disk.close();
    }
  } finally {
    await hub.stop();
  }
});

test("rows saved one by one, and whole when many changed, come back from the device as they were", async () => {
  // Saved only when the test says so.
  const quick = { waitFirst: 20, waitMost: 200, dialMost: 1_000, saveEvery: 600_000 };
  const hub = await StandIn.start();
  try {
    const world = await hub.ask("world", { threads: 1_000, items: 300, outcomes: 20, asks: 40 });
    const page = await open({ url: hub.url, token: hub.token, disk: new IdbDisk("deltas"), ...quick });
    await assertEqualsRecord(hub, page.engine);
    await page.engine.saveNow();
    const deltas = async () => {
      const disk = new IdbDisk("deltas");
      const first = await disk.loadFirst();
      // The `FIRST` kinds' deltas come with the first read, the others' with the second.
      const rest = await disk.loadRest();
      disk.close();
      return new Map([...first!.deltas, ...(rest.deltas ?? new Map<string, Set<string>>())]);
    };
    assert.equal((await deltas()).size, 0, "a first catch-up saved at once is written whole");

    // A few changes: written one by one, a row gone included.
    for (let n = 0; n < 100; n++) await hub.cmd("thread.rename", { thread: world.first_threads[n % 64], title: `Once ${n}` });
    const [gone] = await someItems(hub, 1);
    await hub.ask("close", { item: gone! });
    await assertEqualsRecord(hub, page.engine);
    await page.engine.saveNow();
    let d = await deltas();
    // 64 renamed threads plus up to 1 HM-1 hidden check-in thread updated by closing `gone`.
    assert.ok((d.get("thread")?.size ?? 0) > 0 && (d.get("thread")?.size ?? 0) <= 65, `${d.get("thread")?.size}`);
    assert.ok(d.get("item")?.has(gone!), "a row gone is kept as gone");
    await page.close();
    let back = await open({ url: hub.url, token: hub.token, disk: new IdbDisk("deltas"), offline: true, ...quick });
    await assertEqualsRecord(hub, back.engine);
    await back.close();

    // Many changes: the kind is written whole again.
    const page2 = await open({ url: hub.url, token: hub.token, disk: new IdbDisk("deltas"), ...quick });
    await assertEqualsRecord(hub, page2.engine);
    const copy = await hub.ask("copy");
    const threads = (copy.rows.threads as Array<{ kind: string; row: Row }>).filter((r) => r.kind === "thread").map((r) => r.row.id as string);
    for (let n = 0; n < 300; n++) await hub.cmd("thread.rename", { thread: threads[n]!, title: `Many ${n}` });
    await assertEqualsRecord(hub, page2.engine);
    await page2.engine.saveNow();
    d = await deltas();
    assert.ok((d.get("thread")?.size ?? 0) < 256, `the thread rows were folded in: ${d.get("thread")?.size}`);
    await page2.close();
    back = await open({ url: hub.url, token: hub.token, disk: new IdbDisk("deltas"), offline: true, ...quick });
    try {
      await assertEqualsRecord(hub, back.engine);
      assert.equal(back.engine.copy.get("thread", threads[299]!)?.title, "Many 299");
    } finally {
      await back.close();
    }
  } finally {
    await hub.stop();
  }
});

/** A lock manager like the browser's (`navigator.locks`), for tabs in one process. */
class Locks {
  private held = new Set<string>();
  private queue = new Map<string, Array<() => void>>();
  async request(name: string, options: { ifAvailable?: boolean }, fn: (lock: unknown) => unknown): Promise<unknown> {
    if (this.held.has(name)) {
      if (options.ifAvailable) return fn(null);
      await new Promise<void>((resolve) => {
        const waiting = this.queue.get(name) ?? [];
        waiting.push(resolve);
        this.queue.set(name, waiting);
      });
    }
    this.held.add(name);
    try {
      return await fn({ name });
    } finally {
      const next = this.queue.get(name)?.shift();
      if (next) next();
      else this.held.delete(name);
    }
  }
}

test("two tabs on one device database: one writes, the other reads and takes over with the commands left waiting when the first goes", async () => {
  const hub = await StandIn.start();
  try {
    const world = await hub.ask("world", { threads: 400, items: 100, outcomes: 10, asks: 20 });
    const thread = world.first_threads[1] as string;
    const locks = new Locks();
    // The first tab has no line: what it is sent to do waits on the device.
    const first = await open({ url: hub.url, token: hub.token, disk: new IdbDisk("tabs"), locks, offline: true, ...quick });
    await until(() => first.pill.status.writer, 2_000, "the first tab writing");
    const second = await open({ url: hub.url, token: hub.token, disk: new IdbDisk("tabs"), locks, ...quick });
    try {
      await assertEqualsRecord(hub, second.engine);
      assert.equal(second.pill.status.writer, false, "the second tab reads");
      for (let n = 0; n < 3; n++) first.pill.send("thread.send", { thread, text: `Left ${n}` });
      await until(() => first.pill.status.waiting === 3);
      // The reader follows the record and writes nothing.
      await hub.cmd("thread.rename", { thread: world.first_threads[2], title: "Seen in both" });
      await assertEqualsRecord(hub, second.engine);
      await sleep(200);
      assert.equal(second.engine.counts.saves, 0, "a tab that reads does not save");

      // The first tab goes: the second writes, sends what the first left
      // waiting, and writes its copy whole.
      await first.close();
      await until(() => second.pill.status.writer, 2_000, "the second tab taking over");
      await until(() => second.pill.status.waiting === 0, 10_000, "the commands left waiting answered");
      await assertEqualsRecord(hub, second.engine);
      const row = second.engine.copy.get("thread", thread) as Row;
      assert.deepEqual((row.queued as Row[]).map((m) => m.text), ["Left 0", "Left 1", "Left 2"], "each applied once");
      await second.engine.saveNow();
      assert.ok(second.engine.counts.saves > 0);
    } finally {
      await second.close();
    }

    // What the second tab wrote is the record, and nothing waits.
    const third = await open({ url: hub.url, token: hub.token, disk: new IdbDisk("tabs"), locks, offline: true, ...quick });
    try {
      await until(() => third.pill.status.writer, 2_000, "the third tab writing");
      await assertEqualsRecord(hub, third.engine);
      assert.equal(third.pill.status.waiting, 0);
      assert.equal((await new IdbDisk("tabs").loadOutbox()).length, 0);
    } finally {
      await third.close();
    }
  } finally {
    await hub.stop();
  }
});

test("a copy saved while a collection held fewer kinds is caught up from nothing in that collection only", async () => {
  const { caughtUpFor } = await import("../src/disk.js");
  const { COLLECTIONS, KINDS } = await import("../src/frames.js");
  const now = Object.fromEntries(COLLECTIONS.map((c) => [c, KINDS[c].join(",")]));
  const have = { core: 40, open: 41, threads: 42 };
  // Saved with the kinds held now: nothing is asked again.
  assert.deepEqual(caughtUpFor({ ...have, held: now }), have);
  // Saved before `plugin` was held: core from nothing, the rest kept.
  const before = { ...now, core: KINDS.core.filter((k) => k !== "plugin").join(",") };
  assert.deepEqual(caughtUpFor({ ...have, held: before }), { core: 0, open: 41, threads: 42 });
  // Saved before the kinds were kept at all, by the client of then: as before `plugin`, so core alone.
  assert.deepEqual(caughtUpFor(have), { core: 0, open: 41, threads: 42 });
  // A collection whose kinds are not today's in some other way: that one alone.
  assert.deepEqual(caughtUpFor({ ...have, held: { ...now, threads: "thread" } }), { core: 40, open: 41, threads: 0 });
});

test("the Assistant's rows are core: a copy saved before they were held catches up core alone", async () => {
  const { caughtUpFor } = await import("../src/disk.js");
  const { COLLECTIONS, KINDS, collectionOf, keyOf } = await import("../src/frames.js");
  const ASSISTANT = ["assistant_request", "preapproval", "audit_entry", "a2a_message", "subscription"];
  // Held in core, as the hub's Core collection holds them (`SyncCollection::Core`), and nowhere else.
  for (const kind of ASSISTANT) {
    assert.equal(collectionOf(kind), "core", kind);
    assert.equal(KINDS.open.includes(kind) || KINDS.threads.includes(kind), false, kind);
    // Each is keyed by its id.
    assert.equal(keyOf(kind, { id: `${kind}-1` }), `${kind}-1`);
  }
  // A copy saved by a client from before them: its core is caught up from nothing, open and threads kept.
  const now = Object.fromEntries(COLLECTIONS.map((c) => [c, KINDS[c].join(",")]));
  const before = { ...now, core: KINDS.core.filter((k) => !ASSISTANT.includes(k)).join(",") };
  const have = { core: 50, open: 51, threads: 52 };
  assert.deepEqual(caughtUpFor({ ...have, held: before }), { core: 0, open: 51, threads: 52 });
  assert.deepEqual(caughtUpFor({ ...have, held: now }), have);
});

test("a routine's runs are open rows: a copy saved before they were held catches up open alone", async () => {
  const { caughtUpFor } = await import("../src/disk.js");
  const { COLLECTIONS, KINDS, collectionOf, keyOf } = await import("../src/frames.js");
  // Held in open, as the hub's Open collection holds them (`SyncCollection::Open`), keyed by their id.
  assert.equal(collectionOf("run"), "open");
  assert.equal(keyOf("run", { id: "run_1" }), "run_1");
  const now = Object.fromEntries(COLLECTIONS.map((c) => [c, KINDS[c].join(",")]));
  const before = { ...now, open: KINDS.open.filter((k) => k !== "run").join(",") };
  const have = { core: 60, open: 61, threads: 62 };
  assert.deepEqual(caughtUpFor({ ...have, held: before }), { core: 60, open: 0, threads: 62 });
  assert.deepEqual(caughtUpFor({ ...have, held: now }), have);
});

test("on the device: the kinds are saved with the revisions, and a copy from before they were kept catches up core alone", async () => {
  const empty = { wholes: [], emptied: [], rows: new Map(), runs: [], runsGone: [] };
  const have = { core: 7, open: 8, threads: 9 };
  // Saved by this client: read back as it was.
  const disk = new IdbDisk("held-now");
  await disk.save({ ...empty, have, member: "m1" });
  assert.deepEqual((await disk.loadFirst())?.have, have);
  disk.close();
  const again = new IdbDisk("held-now");
  assert.deepEqual((await again.loadFirst())?.have, have);
  again.close();

  // Saved by a client from before: a `have` with no kinds in it.
  const old = new IdbDisk("held-before");
  await old.save({ ...empty, have, member: "m1" });
  old.close();
  const db: IDBDatabase = await new Promise((res, rej) => {
    const open = indexedDB.open("pill-sync:held-before");
    open.onsuccess = () => res(open.result);
    open.onerror = () => rej(open.error);
  });
  await new Promise<void>((res, rej) => {
    const tx = db.transaction("meta", "readwrite");
    tx.objectStore("meta").put(have, "have");
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
  db.close();
  const reopened = new IdbDisk("held-before");
  assert.deepEqual((await reopened.loadFirst())?.have, { core: 0, open: 8, threads: 9 });
  reopened.close();
});

test("a yes to a View's action pressed offline is never kept on the device, nor sent after a reload", async () => {
  const hub = await StandIn.start();
  try {
    const thread = (await hub.ask("thread", { title: "A thread" })).id as string;
    const first = await open({ url: hub.url, token: hub.token, disk: new IdbDisk("view-yes"), ...quick });
    await assertEqualsRecord(hub, first.engine);
    await hub.ask("offline", { on: true });
    await until(() => first.engine.line.state !== "open");
    first.pill.send("thread.send", { thread, text: "Kept" });
    const yes = { page: "spg_01JD0000000000000000000001", action: "prs", expected_closure_sha256: `sha256:${"a".repeat(64)}`, expected_schedule_ms: 60_000 };
    first.pill.send("sidebar_page.action_approve", yes);
    await until(() => first.pill.status.waiting === 2);
    await sleep(200);
    await first.close();
    assert.deepEqual((await new IdbDisk("view-yes").loadOutbox()).map((c) => c.name), ["thread.send"], "the yes was never written");

    // Opened again, still offline: only what was kept waits to be sent.
    const second = await open({ url: hub.url, token: hub.token, disk: new IdbDisk("view-yes"), ...quick });
    await until(() => second.pill.status.waiting === 1);
    await sleep(200);
    assert.equal(second.pill.status.waiting, 1);
    await second.close();
  } finally {
    await hub.stop();
  }
});

/** A device database an older version wrote a file's piece into: it comes back with its outbox. */
class StaleUpload extends IdbDisk {
  override async loadFirst() {
    const got = await super.loadFirst();
    const piece: Waiting = { n: 500, id: "c-up", name: "attachment.upload", args: { upload_id: "ul_stale", offset: 0, done: false, data: "AAAA" }, made: Date.now() };
    if (got) got.outbox = [...got.outbox, piece];
    return got;
  }
}

test("a file's piece is never kept on the device: not written, stripped when the outbox is rewritten, and one an older version kept is not sent again", async () => {
  const hub = await StandIn.start();
  try {
    const thread = (await hub.ask("thread", { title: "A thread" })).id as string;
    const first = await open({ url: hub.url, token: hub.token, disk: new IdbDisk("uploads"), ...quick });
    await assertEqualsRecord(hub, first.engine);
    await hub.ask("offline", { on: true });
    await until(() => first.engine.line.state !== "open");
    first.pill.send("thread.send", { thread, text: "Kept" });
    first.pill.send("attachment.upload", { upload_id: "ul_1", offset: 0, done: false, data: "AAAA" });
    await until(() => first.pill.status.waiting === 2);
    await sleep(200);
    await first.close();
    assert.deepEqual((await new IdbDisk("uploads").loadOutbox()).map((c) => c.name), ["thread.send"], "the piece was never written");

    // The disk refuses one too, whoever hands it over.
    const disk = new IdbDisk("uploads");
    const kept = await disk.loadOutbox();
    await disk.putCommand({ n: 98, id: "c-98", name: "attachment.upload", args: { data: "AAAA", name: "a.png" }, made: Date.now() });
    await disk.replaceOutbox([...kept, { n: 99, id: "c-99", name: "attachment.upload", args: { data: "AAAA", name: "b.png" }, made: Date.now() }]);
    assert.deepEqual((await disk.loadOutbox()).map((c) => c.name), ["thread.send"]);

    // One an older version wrote down comes back with the copy: not waiting, not sent, and numbers go on past it.
    const second = await open({ url: hub.url, token: hub.token, disk: new StaleUpload("uploads"), ...quick });
    await until(() => second.pill.status.waiting === 1);
    second.pill.send("thread.send", { thread, text: "After" });
    await until(() => second.pill.status.waiting === 2);
    await sleep(200);
    await second.close();
    const after = await new IdbDisk("uploads").loadOutbox();
    assert.deepEqual(after.map((c) => c.name), ["thread.send", "thread.send"]);
    assert.ok(after[1]!.n > 500, `numbered past the stale piece: ${after[1]!.n}`);
  } finally {
    await hub.stop();
  }
});
