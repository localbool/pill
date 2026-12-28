// A project's wiki through the real feed: its pages and its Hive Review
// schedule arrive as core rows and stay current, a write that read an old
// version comes back refused with the page as it is now, and the wiki's
// reads answer through the client's `read`. Its pictures are never held:
// read on demand, and taken off a device an older version kept them on.

import "fake-indexeddb/auto";
import { test } from "node:test";
import assert from "node:assert/strict";

import { startLocal } from "../src/local.js";
import { LISTS } from "../src/lists.js";
import { COLLECTIONS, KINDS, collectionOf, keyOf } from "../src/frames.js";
import type { Row } from "../src/frames.js";
import { Copy, SEP } from "../src/copy.js";
import { IdbDisk, caughtUpFor } from "../src/disk.js";
import type { Delta } from "../src/disk.js";
import { StandIn, until } from "./hub.js";
import { assertEqualsRecord } from "./util.js";

const quick = { waitFirst: 20, waitMost: 200, dialMost: 1_000 };

test("wiki pages and the review schedule are core rows", () => {
  assert.equal(collectionOf("wiki_page"), "core");
  assert.equal(collectionOf("wiki_review_schedule"), "core");
  assert.equal(collectionOf("wiki_revision"), undefined, "revisions are read, not held");
  assert.equal(keyOf("wiki_review_schedule", { project: "prj_x", cadence: "off" }), "prj_x");
  assert.equal(keyOf("wiki_page", { id: "wk_x", project: "prj_x" }), "wk_x");
  // A wiki's pictures: read on demand (`wiki.asset_list`, `wiki.asset_read`), in no collection.
  assert.equal(collectionOf("wiki_asset"), undefined, "pictures are read on demand, not held");
  assert.ok(COLLECTIONS.every((c) => !KINDS[c].includes("wiki_asset")));
  // Outward actions: core rows, by their id.
  assert.equal(collectionOf("outward_action"), "core");
  assert.equal(keyOf("outward_action", { id: "oac_x", kind: "payment" }), "oac_x");
  // Sidebar pages: core rows, by their id; their entries are read on demand.
  assert.equal(collectionOf("sidebar_page"), "core");
  assert.equal(keyOf("sidebar_page", { id: "spg_x", slug: "release-board" }), "spg_x");
  // Decisions: core rows, by their id.
  assert.equal(collectionOf("decision"), "core");
  assert.equal(keyOf("decision", { id: "dec_x", project: "prj_x" }), "dec_x");
});

test("a wiki page is written, kept current, refused on a stale version and read back", async () => {
  const hub = await StandIn.start();
  try {
    const project = (await hub.ask("project", { name: "Engineering" })).id as string;
    const { pill, engine, close } = await startLocal({ url: hub.url, token: hub.token, ...quick });
    try {
      await pill.until((s) => s.caughtUp);
      let pages: string[] = [];
      const stop = pill.watchList(LISTS.wiki(project), (keys) => (pages = keys));

      const made = await pill.send("wiki.write", { project, slug: "architecture", title: "Architecture", summary: "How the parts fit", body: "# Parts\n\nThree." }).answer;
      assert.equal(made.ok, true, JSON.stringify(made));
      if (made.ok) assert.equal(made.output.version, 1);
      // Beside the project's fixed Rules page.
      await until(() => pages.length === 2, 10_000, "the page in the list");
      const watched = pages.map((key) => pill.watchRow("wiki_page", key, () => {}));
      await until(() => pages.some((key) => pill.row("wiki_page", key)?.slug === "architecture"), 10_000, "the page row");
      const id = pages.find((key) => pill.row("wiki_page", key)?.slug === "architecture")!;
      assert.ok(pages.some((key) => pill.row("wiki_page", key)?.slug === "rules"), "the Rules page is there too");
      const stopPage = () => watched.forEach((stop) => stop());
      const stopSchedule = pill.watchRow("wiki_review_schedule", project, () => {});

      // Rewritten at the version read: one more.
      const again = await pill.send("wiki.write", { project, slug: "architecture", summary: "How the parts fit together", body: "# Parts\n\nFour.", expected_version: 1, change_summary: "A fourth part" }).answer;
      assert.equal(again.ok, true, JSON.stringify(again));
      await until(() => pill.row("wiki_page", id)?.version === 2, 10_000, "version 2");

      // Written from the old version: refused with the page as it is.
      const stale = await pill.send("wiki.write", { project, slug: "architecture", summary: "Old", body: "Old", expected_version: 1, change_summary: "Stale" }).answer;
      assert.equal(stale.ok, false);
      if (!stale.ok) {
        assert.equal(stale.rejected.why, "wiki_conflict");
        assert.equal(stale.rejected.version, 2);
        assert.equal(stale.rejected.body, "# Parts\n\nFour.");
      }
      await until(() => pill.row("wiki_page", id)?.body === "# Parts\n\nFour." && !pill.pending("wiki_page", id), 10_000, "the page as written");

      // Flagged, then checked: the row follows.
      await pill.send("wiki.flag_stale", { project, slug: "architecture", reason: "The fourth part moved" }).answer;
      await until(() => pill.row("wiki_page", id)?.stale_reason === "The fourth part moved", 10_000, "the flag");
      await pill.send("wiki.verify", { project, slug: "architecture" }).answer;
      await until(() => !pill.row("wiki_page", id)?.stale_reason, 10_000, "the flag cleared");

      // The schedule is off until the member sets it.
      const set = await pill.send("wiki.review_schedule_set", { project, cadence: "every_day" }).answer;
      assert.equal(set.ok, true, JSON.stringify(set));
      await until(() => pill.row("wiki_review_schedule", project)?.cadence === "every_day", 10_000, "the schedule");

      // The reads, as the member.
      const index = await pill.read<{ pages: Row[] }>("wiki.index", { project });
      assert.deepEqual(index.pages.map((p) => [p.slug, p.version, p.freshness]), [["rules", 1, "fresh"], ["architecture", 2, "fresh"]], "the fixed Rules page first, pinned");
      const history = await pill.read<{ revisions: Row[] }>("wiki.history", { project, slug: "architecture" });
      assert.deepEqual(history.revisions.map((r) => [r.version, r.change_summary]), [[2, "A fourth part"], [1, "First version"]]);
      const found = await pill.read<{ pages: Row[] }>("wiki.search", { project, query: "four" });
      assert.deepEqual(found.pages.map((p) => p.slug), ["architecture"]);

      // Archived, its slug is refused as archived, not as a stale version, until it is unarchived.
      await pill.send("wiki.archive", { project, slug: "architecture" }).answer;
      await until(() => pill.row("wiki_page", id)?.archived === true, 10_000, "archived");
      const hidden = await pill.read<{ pages: Row[] }>("wiki.search", { project, query: "four" });
      assert.deepEqual(hidden.pages, [], "an archived page is not searched");
      const onArchived = await pill.send("wiki.write", { project, slug: "architecture", summary: "Again", body: "Again", expected_version: 2, change_summary: "Again" }).answer;
      assert.equal(onArchived.ok, false);
      if (!onArchived.ok) {
        assert.equal(onArchived.rejected.why, "wiki_archived");
        assert.equal(onArchived.rejected.slug, "architecture");
        assert.equal(onArchived.rejected.title, "Architecture");
      }
      assert.equal(pill.row("wiki_page", id)?.version, 2, "nothing written");
      await pill.send("wiki.unarchive", { project, slug: "architecture" }).answer;
      const back = await pill.send("wiki.write", { project, slug: "architecture", summary: "Again", body: "Again", expected_version: 2, change_summary: "Again" }).answer;
      assert.equal(back.ok, true, JSON.stringify(back));
      await until(() => pill.row("wiki_page", id)?.version === 3 && pill.row("wiki_page", id)?.archived === false, 10_000, "written once unarchived");
      stop();
      stopPage();
      stopSchedule();
      await assertEqualsRecord(hub, engine);
    } finally {
      await close();
    }
  } finally {
    await hub.stop();
  }
});

// The Hive Review schedule and a project's check-in settings, chosen in a row's select or switch: drawn at once from
// the command (src/predict.ts), never back to what was saved while the answer and its rows are on their way, and back
// to what is saved when the hub refuses one. What the device holds then matches the record.
test("a schedule chosen is drawn at once and never goes back while on its way; refused, it goes back", async () => {
  const hub = await StandIn.start();
  try {
    const project = (await hub.ask("project", { name: "Atlas" })).id as string;
    const { pill, engine, close } = await startLocal({ url: hub.url, token: hub.token, ...quick });
    try {
      await pill.until((s) => s.caughtUp);
      const shown: Array<[string | null, unknown, boolean]> = [];
      const stopSchedule = pill.watchRow("wiki_review_schedule", project, (row, pending) =>
        shown.push([(row?.cadence as string | undefined) ?? null, row && Object.prototype.hasOwnProperty.call(row, "skip_when_inactive") ? row.skip_when_inactive : "left out", pending]),
      );
      await until(() => shown.length > 0, 10_000, "the schedule watched");
      assert.deepEqual(shown, [[null, "left out", false]], "none until the member sets it");

      // Off to every 6 hours, then the skip turned off before the first is answered: each drawn at once.
      const first = pill.send("wiki.review_schedule_set", { project, cadence: "every_6h" });
      await until(() => shown.length > 1, 5_000, "drawn");
      assert.deepEqual(shown[1], ["every_6h", "left out", true], "drawn before any answer, the skip left out (G35)");
      const second = pill.send("wiki.review_schedule_set", { project, skip_when_inactive: false });
      const answers = await Promise.all([first.answer, second.answer]);
      assert.ok(answers.every((a) => a.ok), JSON.stringify(answers));
      await until(() => !pill.pending("wiki_review_schedule", project), 10_000, "the hub's row");
      assert.ok(
        shown.slice(1).every(([cadence]) => cadence === "every_6h"),
        `never back to Off while on its way: ${JSON.stringify(shown)}`,
      );
      assert.deepEqual(shown.at(-1), ["every_6h", false, false]);
      assert.equal(pill.row("wiki_review_schedule", project)?.cadence, "every_6h");

      // Refused (the project's row has moved on from the revision it names): drawn, then back to what is saved.
      const n = shown.length;
      const stale = await pill.send("wiki.review_schedule_set", { project, cadence: "every_day" }, { expect: [{ row: { kind: "project", id: project }, rev: 1 }] }).answer;
      assert.equal(stale.ok, false);
      await until(() => pill.row("wiki_review_schedule", project)?.cadence === "every_6h" && !pill.pending("wiki_review_schedule", project), 10_000, "back to what is saved");
      // Each value once, however many times the row was told (a pending mark changing, say).
      const went = shown.slice(n).map(([c]) => c).filter((c, i, all) => i === 0 || c !== all[i - 1]);
      assert.deepEqual(went, ["every_day", "every_6h"]);

      // Hive check-in and Stuck if silent for on the project's row: drawn at once, the skip alone keeping the minutes.
      const seen: Row[] = [];
      const stopProject = pill.watchRow("project", project, (row) => row && seen.push(row.settings as Row));
      await until(() => seen.length > 0, 10_000, "the project watched");
      const beat = pill.send("project.set_hive_heartbeat", { project, minutes: 30 });
      const skip = pill.send("project.set_hive_heartbeat", { project, skip_when_inactive: false });
      const quiet = pill.send("project.set_stuck_if_silent", { project, minutes: 60 });
      await until(() => (seen.at(-1)?.stuck_if_silent as number | undefined) === 60, 5_000, "drawn");
      const drawnFirst = seen.findIndex((s) => s.hive_heartbeat_mins === 30);
      assert.ok(drawnFirst > 0, JSON.stringify(seen));
      const all = await Promise.all([beat.answer, skip.answer, quiet.answer]);
      assert.ok(all.every((a) => a.ok), JSON.stringify(all));
      await until(() => !pill.pending("project", project), 10_000, "the hub's row");
      assert.ok(seen.slice(drawnFirst).every((s) => s.hive_heartbeat_mins === 30), `never back while on its way: ${JSON.stringify(seen)}`);
      const settings = pill.row("project", project)?.settings as Row;
      assert.deepEqual([settings.hive_heartbeat_mins, settings.hive_check_in_skip_when_inactive, settings.stuck_if_silent], [30, false, 60]);
      // Memory filters: Filter out by default and the interests' mode, drawn at once and then the hub's, the same.
      const other = (await hub.ask("project", { name: "Northwind" })).id as string;
      const memory = () => ((pill.row("project", project)?.settings as Row).memory ?? {}) as Row;
      const filters = pill.send("project.set_memory_filters", { project, default_excluded: true, interests: { mode: "except", projects: [other, project, other], projectless: true } });
      await until(() => memory().default_excluded === true, 5_000, "drawn");
      const drawnMemory = memory();
      assert.ok(pill.pending("project", project) || (await filters.answer).ok, "drawn before the hub's row, or answered already");
      assert.equal((await filters.answer).ok, true);
      await until(() => !pill.pending("project", project), 10_000, "the hub's row");
      assert.deepEqual(memory(), drawnMemory, "the hub writes what was drawn");
      assert.deepEqual(memory(), { on: true, since: null, default_excluded: true, interests: { mode: "except", projects: [other], projectless: true } });
      const toAll = await pill.send("project.set_memory_filters", { project, default_excluded: false, interests: { mode: "all" } }).answer;
      assert.equal(toAll.ok, true);
      await until(() => !pill.pending("project", project) && memory().default_excluded === undefined, 10_000, "back to the default");
      assert.deepEqual(memory(), { on: true, since: null });

      // Refused: back to what is saved.
      const no = await pill.send("project.set_stuck_if_silent", { project, minutes: 120 }, { expect: [{ row: { kind: "project", id: project }, rev: 1 }] }).answer;
      assert.equal(no.ok, false);
      await until(() => (pill.row("project", project)?.settings as Row).stuck_if_silent === 60 && !pill.pending("project", project), 10_000, "back to what is saved");
      assert.ok(seen.some((s) => s.stuck_if_silent === 120), "drawn before the refusal");

      stopSchedule();
      stopProject();
      await assertEqualsRecord(hub, engine);
    } finally {
      await close();
    }
  } finally {
    await hub.stop();
  }
});

test("a wiki's picture from an older hub is never held: a put or a gone of one is let be", () => {
  const copy = new Copy();
  copy.beginCatchUp();
  const asset = { id: "was_1", project: "prj_1", at: "sha256:00", filename: "logo.png", rev: 4, created_rev: 4 };
  copy.applyRows({ t: "rows", changes: [{ change: "put", row: { kind: "wiki_asset", row: asset } }] } as never);
  copy.caughtUp(4);
  assert.equal(copy.get("wiki_asset", "was_1"), undefined);
  assert.equal(copy.rows.get("wiki_asset")?.size ?? 0, 0);
  const applied = copy.applyRows({ t: "rows", from: 4, to: 5, changes: [{ change: "gone", row: { kind: "wiki_asset", id: "was_1" }, rev: 5 }] } as never);
  assert.equal(applied.kinds.has("wiki_asset"), false);
});

test("a closed ask said gone again is told to whoever watches it, and nothing of it is held; any other row not held is let be", () => {
  const copy = new Copy();
  copy.beginCatchUp();
  copy.caughtUp(4);
  const gone = (kind: string, id: string, rev: number) => copy.applyRows({ t: "rows", from: rev - 1, to: rev, changes: [{ change: "gone", row: { kind, id }, rev }] } as never);
  const ask = gone("ask", "ask_1", 5);
  assert.deepEqual([...ask.changed.values()], [undefined]);
  assert.equal(copy.get("ask", "ask_1"), undefined);
  assert.equal(copy.dirty.size, 0, "nothing to save");
  assert.equal(gone("item", "itm_1", 6).changed.size, 0);
});

test("a picture uploaded to a wiki is read on demand, and no row of it reaches the copy", async () => {
  const hub = await StandIn.start();
  try {
    const project = (await hub.ask("project", { name: "Brand" })).id as string;
    const { pill, engine, close } = await startLocal({ url: hub.url, token: hub.token, ...quick });
    try {
      await pill.until((s) => s.caughtUp);
      // As the hub hands an upload on once it keeps the bytes: where, what and how large.
      const sent = await hub.cmd("wiki.asset_upload", { project, at: `sha256:${"ab".repeat(32)}`, media_type: "image/png", size: 33, filename: "pixel.png" });
      const id = sent.output.id as string;
      assert.match(id, /^was_/, JSON.stringify(sent));
      // Caught up past the upload: still no row of it. (Its listing and reading on demand are the record's and the
      // hub's: `pill-record`'s and `pill-hub`'s `wiki_assets` tests.)
      await assertEqualsRecord(hub, engine);
      assert.ok(engine.copy.rev >= sent.rev, `${engine.copy.rev} < ${sent.rev}`);
      assert.equal(engine.copy.get("wiki_asset", id), undefined);
      assert.equal(engine.copy.rows.get("wiki_asset")?.size ?? 0, 0);
      const seen: Array<Row | null | undefined> = [];
      const stop = pill.watchRow("wiki_asset", id, (row) => seen.push(row));
      await new Promise((r) => setTimeout(r, 200));
      assert.ok(seen.every((row) => row === undefined || row === null), JSON.stringify(seen));
      assert.equal(pill.row("wiki_asset", id) ?? null, null);
      stop();
    } finally {
      await close();
    }
  } finally {
    await hub.stop();
  }
});

/** A device's database whose first saves fail, and that notes what each save took off it. */
class FailsFirst extends IdbDisk {
  emptied: string[][] = [];
  fails: number;
  saved = 0;
  constructor(name: string, fails: number) {
    super(name);
    this.fails = fails;
  }
  override async save(delta: Delta): Promise<void> {
    this.emptied.push([...delta.emptied]);
    if (this.fails > 0) {
      this.fails--;
      throw new Error("the disk is full");
    }
    await super.save(delta);
    this.saved++;
  }
}

/** One request of a database, as a promise. */
function asked<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function database(name: string): Promise<IDBDatabase> {
  return asked(indexedDB.open(`pill-sync:${name}`));
}

/** What the device keeps of a kind: its base, and the keys of its deltas. */
async function keptOf(name: string, kind: string): Promise<{ base: string | undefined; deltas: IDBValidKey[] }> {
  const db = await database(name);
  try {
    const tx = db.transaction(["base", "rows"], "readonly");
    const base = await asked(tx.objectStore("base").get(kind));
    const deltas = await asked(tx.objectStore("rows").getAllKeys(IDBKeyRange.bound(kind + SEP, kind + SEP + "\uffff")));
    return { base: base as string | undefined, deltas };
  } finally {
    db.close();
  }
}

test("a device an older version kept pictures on catches up core, never reads them, and takes them off, a failed save tried again", async () => {
  const hub = await StandIn.start();
  const name = "retired-wiki-asset";
  try {
    const project = (await hub.ask("project", { name: "Brand" })).id as string;
    // An older version's copy: core held pictures, a base of them and a delta.
    const first = await startLocal({ url: hub.url, token: hub.token, disk: new IdbDisk(name), ...quick });
    await assertEqualsRecord(hub, first.engine);
    await first.close();
    const legacy = { core: [...KINDS.core, "wiki_asset"].join(","), open: KINDS.open.join(","), threads: KINDS.threads.join(",") };
    const asset = (id: string) => ({ id, project, at: `sha256:${id}`, filename: `${id}.png`, media_type: "image/png", size: 1, rev: 2, created_rev: 2 });
    {
      const db = await database(name);
      const tx = db.transaction(["base", "rows", "meta"], "readwrite");
      tx.objectStore("base").put(JSON.stringify([asset("was_old1")]), "wiki_asset");
      tx.objectStore("rows").put(asset("was_old2"), `wiki_asset${SEP}was_old2`);
      const meta = tx.objectStore("meta");
      const have = (await asked(meta.get("have"))) as Record<string, unknown>;
      assert.ok(have && typeof have.core === "number" && (have.core as number) > 0, JSON.stringify(have));
      meta.put({ ...have, held: legacy }, "have");
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    }
    assert.deepEqual((await keptOf(name, "wiki_asset")).deltas, [`wiki_asset${SEP}was_old2`]);
    // Core is caught up from nothing; open and threads are built on.
    const saved = { core: 9, open: 8, threads: 7 };
    assert.deepEqual(caughtUpFor({ ...saved, held: legacy }), { core: 0, open: 8, threads: 7 });

    // The first save after the device's copy is read fails; the one tried again takes the pictures off.
    const disk = new FailsFirst(name, 1);
    const second = await startLocal({ url: hub.url, token: hub.token, disk, saveEvery: 20, saveRetryEvery: 20, ...quick });
    try {
      await assertEqualsRecord(hub, second.engine);
      assert.equal(second.engine.copy.rows.get("wiki_asset")?.size ?? 0, 0, "never read into memory");
      await until(() => disk.saved > 0 && disk.fails === 0, 10_000, "a save in after the one that failed");
      const tried = disk.emptied.filter((kinds) => kinds.includes("wiki_asset"));
      assert.ok(tried.length >= 2, `the failed save and the one after it both take the pictures off: ${JSON.stringify(disk.emptied)}`);
      assert.ok(disk.emptied[0]!.includes("wiki_asset"), "the first save, the one that failed, took them off");
      assert.equal(second.engine.copy.rows.get("wiki_asset")?.size ?? 0, 0);
    } finally {
      await second.close();
    }
    assert.deepEqual(await keptOf(name, "wiki_asset"), { base: undefined, deltas: [] }, "off the device");

    // Opened again: nothing of them is left to take off.
    const again = new FailsFirst(name, 0);
    const third = await startLocal({ url: hub.url, token: hub.token, disk: again, saveEvery: 20, ...quick });
    try {
      await assertEqualsRecord(hub, third.engine);
      await new Promise((r) => setTimeout(r, 200));
      assert.ok(again.emptied.every((kinds) => !kinds.includes("wiki_asset")), JSON.stringify(again.emptied));
    } finally {
      await third.close();
    }
  } finally {
    await hub.stop();
  }
});
