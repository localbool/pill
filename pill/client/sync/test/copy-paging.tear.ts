// A model test (anomalyco/tear, `tear test`) of the client's copy (`copy.ts`'s `Copy`) and a list over it (`lists.ts`'s
// `List`), driven as a working set drives them: a catch-up (in parts, its thread rows whole or cut), live batches, a
// batch that does not start where the copy is (`broken`), pages read on demand at a hub revision and taken in later
// (`ingest`, racing with the batches that move `have` and take rows away), thread rows given whole for the ones held
// cut (`fill`), sign-out (`clear`), and a save (`takeDirty`) then a cold start (`load`) from what was saved.
//
// The hub here is the test's world, not a copy of `Copy`: an authoritative store of thread rows (`t1`..`t3`, two
// projects) that keeps every revision it made, so what the copy holds can be compared with what the hub held at the
// copy's own revision.
//
// What it holds the copy to:
//   - rows-at-have: the keys the copy holds are exactly the hub's at the copy's revision (`have.threads`): nothing
//     taken away comes back, nothing the hub held then is missing.
//   - row-is-a-version: every row the copy holds is one the hub wrote for that key (its cut, if held cut), no older
//     than the hub's at the copy's revision.
//   - no-downgrade / fill-no-reslim / ingest-keeps-have: taking in a page or whole rows never puts an older row over a
//     newer one, never cuts a whole row again, and never moves `have`.
//   - gap-refused: a batch from anywhere but where the copy is, or in the middle of a catch-up, is `broken` and changes
//     nothing.
//   - flush-taken: a batch from exactly where the copy is (the hub's next batch, out of a catch-up) is taken, never
//     refused (a refusal there is the copy's fault, told apart from a gap's).
//   - have-uniform: out of a catch-up, the three collections are at one revision.
//   - list-incremental: the list updated row by row holds the same keys, in the same order, as one built afresh.
//   - save-roundtrip: what `takeDirty` handed out, applied to a device's store, loads back as the same copy.
//
// Planted bug (`--plant-bug`): `ingest-ignores-at`, an `ingest` that forgets the revision a page was read at, so a page
// read before a batch that took a row away brings it back. It breaks rows-at-have.
//
//   bash pill/scripts/tear-run.sh test pill/client/sync/test/copy-paging.tear.ts --runs 200
//   bash pill/scripts/tear-run.sh test pill/client/sync/test/copy-paging.tear.ts --plant-bug

import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";

import { Copy, fresh, splitPlace } from "../src/copy.js";
import type { Applied } from "../src/copy.js";
import { canonical } from "../src/digest.js";
import { cut } from "../src/frames.js";
import type { AnyRow, Change, Collection, Have, Row } from "../src/frames.js";
import { List } from "../src/lists.js";
import type { ListSpec } from "../src/lists.js";

const BUG = "ingest-ignores-at";
const KEYS = ["t1", "t2", "t3"] as const;
const PROJECTS = ["p1", "p2"] as const;
const RANKS = [null, "a", "b"] as const;
/** In-flight reads at most: two is enough for one to overtake the other. */
const FLIGHT = 2;
const SPEC: ListSpec = {
  kind: "thread",
  where: { project: "p1" },
  order: [{ field: "pinned", desc: true }, { field: "rank" }, { field: "bumped_rev", desc: true }, { field: "created_rev", desc: true }],
  limit: 2,
};

/** The planted bug: a page taken in as if read now, whatever revision it was read at. */
class IngestIgnoresAt extends Copy {
  override ingest(rows: AnyRow[], slim: boolean, _at?: number, out: Applied = fresh()): Applied {
    return super.ingest(rows, slim, undefined, out);
  }
}

/** The authoritative store: every revision's rows, and the changes not yet sent to the copy. */
class Hub {
  rev = 0;
  /** rev -> key -> row, for every revision made. */
  readonly at: Array<Map<string, Row>> = [new Map()];
  /** The changes made, by revision. */
  readonly log: Array<{ rev: number; change: Change }> = [];
  /** key -> rev -> row: every version of a row ever written. */
  readonly versions = new Map<string, Map<number, Row>>();

  now(): Map<string, Row> {
    return this.at[this.rev]!;
  }

  put(key: string, project: string, pinned: boolean, rank: string | null): void {
    const held = this.now().get(key);
    const rev = ++this.rev;
    const row: Row = { id: key, project, title: `${key}@${rev}`, state: "asleep", pinned, rank, body: `whole ${key}@${rev}`, rev, created_rev: (held?.created_rev as number | undefined) ?? rev };
    const next = new Map(this.at[rev - 1]!);
    next.set(key, row);
    this.at.push(next);
    this.log.push({ rev, change: { change: "put", row: { kind: "thread", row } } });
    let of = this.versions.get(key);
    if (!of) this.versions.set(key, (of = new Map()));
    of.set(rev, row);
  }

  gone(key: string): void {
    const next = new Map(this.now());
    const rev = ++this.rev;
    next.delete(key);
    this.at.push(next);
    this.log.push({ rev, change: { change: "gone", row: { kind: "thread", id: key }, rev } });
  }

  /** The changes after `from`, up to now. */
  since(from: number): Change[] {
    return this.log.filter((l) => l.rev > from).map((l) => l.change);
  }
}

/** A device's own store, as a save leaves it. */
interface Saved {
  rows: Map<string, Row>;
  have: Have;
  slim: string[];
}

type Read = { kind: "page" | "got"; at: number; slim: boolean; rows: Row[] };

type Act =
  | { op: "put"; key: string; project: string; pinned: boolean; rank: string | null }
  | { op: "gone"; key: string }
  | { op: "flush" }
  | { op: "gapped" }
  | { op: "catchBegin"; slim: boolean }
  | { op: "catchEnd" }
  | { op: "read"; slim: boolean }
  | { op: "got" }
  | { op: "land"; i: number }
  | { op: "save" }
  | { op: "restart" }
  | { op: "signOut" };

type Reply =
  | { op: "take"; kind: "page" | "got"; before: Record<string, number>; after: Record<string, number>; slimBefore: string[]; slimAfter: string[]; haveBefore: Have; haveAfter: Have }
  | { op: "refused"; broken: boolean; same: boolean }
  | { op: "flushRefused"; from: number; to: number; rev: number; broken: string }
  | { op: "restart"; before: string; after: string }
  | null;

interface Snap {
  have: Have;
  catching: boolean;
  /** Where the hub's batches start: what the copy was last caught up or batched to. */
  sent: number;
  hubRev: number;
  /** The thread rows held, by key, and the keys held cut. */
  rows: Record<string, Row>;
  slim: string[];
  /** The hub's rows at the copy's revision (`have.threads`). */
  expected: Record<string, Row>;
  /** For each row held: the hub's version of it at the row's own revision (null: none written). */
  version: Record<string, Row | null>;
  listKeys: string[];
  rebuiltKeys: string[];
  inFlight: Array<{ kind: "page" | "got"; at: number }>;
  /** A catch-up began and has not ended; or the copy was let go and needs one. */
  needsCatchUp: boolean;
  /** How often each thing happened so far this trial (for coverage). */
  seen: Seen;
}

interface Seen {
  flushed: number;
  gapsRefused: number;
  pagesLanded: number;
  fillsLanded: number;
  restarts: number;
  signOuts: number;
}

interface App {
  bug: boolean;
  hub: Hub;
  copy: Copy;
  list: List;
  sent: number;
  catchRev: number;
  needsCatchUp: boolean;
  reads: Read[];
  disk: Saved;
  seen: Seen;
}

const makeCopy = (bug: boolean): Copy => (bug ? new IngestIgnoresAt() : new Copy());
const threads = (copy: Copy) => copy.kind("thread");

/** Feeds what a frame changed to the list, as the engine does. */
function touch(app: App, applied: Applied): void {
  const changed: Array<[string, Row | undefined]> = [];
  for (const [place, row] of applied.changed) {
    const [kind, key] = splitPlace(place);
    if (kind === "thread") changed.push([key, row]);
  }
  app.list.update(changed);
}

function catchBegin(app: App, slim: boolean): void {
  app.copy.beginCatchUp();
  app.catchRev = app.hub.rev;
  const rows = [...app.hub.now().values()].map((row) => ({ change: "put" as const, row: { kind: "thread", row: slim ? cut(row) : row } }));
  const applied = app.copy.applyRows({ t: "rows", reset: ["threads"], changes: rows, ...(slim ? { slim: true } : {}) } as never);
  app.copy.caughtUp(app.catchRev, "threads");
  touch(app, applied);
  app.needsCatchUp = true;
}

function catchEnd(app: App): void {
  app.copy.caughtUp(app.catchRev);
  app.sent = app.catchRev;
  app.needsCatchUp = false;
}

/** The copy as one string: its thread rows, `have`, and the keys held cut. */
function state(copy: Copy): string {
  const rows = [...threads(copy).entries()].sort(([a], [b]) => (a < b ? -1 : 1));
  return canonical({ rows: rows as never, have: { ...copy.have } as never, slim: [...copy.slim].sort() });
}

function revs(copy: Copy): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, row] of threads(copy)) out[key] = row.rev as number;
  return out;
}

/** A save: what `takeDirty` hands out, applied to the device's store as the engine writes it. */
function save(app: App): void {
  const taken = app.copy.takeDirty();
  for (const c of taken.emptied) if (c === "threads") app.disk.rows.clear();
  for (const [place, row] of taken.rows) {
    const [kind, key] = splitPlace(place);
    if (kind !== "thread") continue;
    if (row) app.disk.rows.set(key, row);
    else app.disk.rows.delete(key);
  }
  if (taken.have) app.disk.have = { ...taken.have };
  if (taken.slim) app.disk.slim = [...taken.slim];
}

const copyHost = host<App, Act, Reply, Snap>({
  open(ctx) {
    const bug = ctx.bug === BUG;
    const hub = new Hub();
    hub.put("t1", "p1", false, null);
    hub.put("t2", "p1", true, "a");
    const copy = makeCopy(bug);
    const app: App = { bug, hub, copy, list: new List(SPEC, []), sent: 0, catchRev: 0, needsCatchUp: true, reads: [], disk: { rows: new Map(), have: { core: 0, open: 0, threads: 0 }, slim: [] }, seen: { flushed: 0, gapsRefused: 0, pagesLanded: 0, fillsLanded: 0, restarts: 0, signOuts: 0 } };
    catchBegin(app, false);
    catchEnd(app);
    return app;
  },
  act(app, a) {
    switch (a.op) {
      case "put":
        app.hub.put(a.key, a.project, a.pinned, a.rank);
        return null;
      case "gone":
        app.hub.gone(a.key);
        return null;
      case "flush": {
        // The hub's next batch, from where it last left the copy: one the copy must take.
        const from = app.sent;
        const applied = app.copy.applyRows({ t: "rows", from, to: app.hub.rev, changes: app.hub.since(from) });
        if (applied.broken) return { op: "flushRefused", from, to: app.hub.rev, rev: app.copy.rev, broken: String(applied.broken) };
        app.sent = app.hub.rev;
        app.seen.flushed += 1;
        touch(app, applied);
        return null;
      }
      case "gapped": {
        // A batch the copy must refuse: one that skips a revision, or any batch while a catch-up goes on.
        const before = state(app.copy);
        const from = app.copy.catching ? app.copy.rev : app.copy.rev + 1;
        const applied = app.copy.applyRows({ t: "rows", from, to: app.hub.rev + 1, changes: app.hub.since(from) });
        if (applied.broken !== undefined) app.seen.gapsRefused += 1;
        return { op: "refused", broken: applied.broken !== undefined, same: state(app.copy) === before && applied.changed.size === 0 };
      }
      case "catchBegin":
        catchBegin(app, a.slim);
        return null;
      case "catchEnd":
        catchEnd(app);
        return null;
      case "read": {
        const rows = [...app.hub.now().values()];
        app.reads.push({ kind: "page", at: app.hub.rev, slim: a.slim, rows: a.slim ? rows.map(cut) : rows });
        return null;
      }
      case "got": {
        // `get threads` for the rows held cut, answered whole from the hub as it is now.
        const rows = [...app.copy.slim].map((key) => app.hub.now().get(key)).filter((r): r is Row => r !== undefined);
        app.reads.push({ kind: "got", at: app.hub.rev, slim: false, rows });
        return null;
      }
      case "land": {
        const [read] = app.reads.splice(a.i, 1);
        if (!read) return null;
        const before = revs(app.copy);
        const slimBefore = [...app.copy.slim].sort();
        const haveBefore = { ...app.copy.have };
        const applied = read.kind === "page" ? app.copy.ingest(read.rows.map((row) => ({ kind: "thread", row })), read.slim, read.at) : app.copy.fill(read.rows);
        if (read.kind === "page") app.seen.pagesLanded += 1;
        else app.seen.fillsLanded += 1;
        touch(app, applied);
        return { op: "take", kind: read.kind, before, after: revs(app.copy), slimBefore, slimAfter: [...app.copy.slim].sort(), haveBefore, haveAfter: { ...app.copy.have } };
      }
      case "save":
        save(app);
        return null;
      case "restart": {
        save(app);
        const before = state(app.copy);
        const copy = makeCopy(app.bug);
        copy.load([...app.disk.rows.entries()].map(([key, row]) => ["thread", key, row] as [string, string, Row]), app.disk.have, app.disk.slim);
        app.copy = copy;
        app.list = new List(SPEC, threads(copy).entries());
        // Pages asked on the line that closed never land.
        app.reads = [];
        app.seen.restarts += 1;
        return { op: "restart", before, after: state(copy) };
      }
      case "signOut":
        app.copy.clear();
        app.disk = { rows: new Map(), have: { core: 0, open: 0, threads: 0 }, slim: [] };
        app.list = new List(SPEC, []);
        app.sent = 0;
        app.reads = [];
        app.needsCatchUp = true;
        app.seen.signOuts += 1;
        return null;
    }
  },
  observe(app) {
    const rows: Record<string, Row> = {};
    const version: Record<string, Row | null> = {};
    for (const [key, row] of threads(app.copy)) {
      rows[key] = row;
      version[key] = app.hub.versions.get(key)?.get(row.rev as number) ?? null;
    }
    const expected: Record<string, Row> = {};
    for (const [key, row] of app.hub.at[app.copy.have.threads] ?? new Map<string, Row>()) expected[key] = row;
    return {
      have: { ...app.copy.have },
      catching: app.copy.catching,
      sent: app.sent,
      hubRev: app.hub.rev,
      rows,
      slim: [...app.copy.slim].sort(),
      expected,
      version,
      listKeys: [...app.list.keys],
      rebuiltKeys: [...new List(SPEC, threads(app.copy).entries()).keys],
      inFlight: app.reads.map((r) => ({ kind: r.kind, at: r.at })),
      needsCatchUp: app.needsCatchUp,
      seen: { ...app.seen },
    };
  },
});

export default test<Act, undefined, { copy: typeof copyHost }>({
  id: "copy-working-set-paging",
  description: "The copy holds the hub's rows at its revision through batches, gaps, catch-ups, pages, fills, saves and sign-out",
  maxSteps: 18,
  bug: BUG,
  hosts: { copy: copyHost },
  // Floors well under what --runs 200 sees (labels collected in `check`): a path that stops being reached fails.
  // Measured at --runs 200 (job_01MA5XT2H5NQ2Y9E670P8H7RXM): held cut 67.5%, a page in flight 98%, copy behind 100%,
  // flushed 82.5%, gap refused 57.5%, page landed 67.5%, fill landed 8.5%, restarted 46.5%, signed out 52%.
  // tear 0.4.0 matches a `cover` key against labels collected without a category, so a covered label is collected
  // bare (`w.collect(label)`) in `check`.
  cover: {
    "held cut": 50,
    "a page in flight": 85,
    "copy behind": 90,
    flushed: 65,
    "gap refused": 40,
    "page landed": 50,
    "fill landed": 3,
    restarted: 30,
    "signed out": 35,
  },

  choices(w): Choice<Act>[] {
    const s = w.snapshots.copy;
    const out: Choice<Act>[] = [];
    for (const key of KEYS) {
      for (const project of PROJECTS) out.push(choice<Act>({ op: "put", key, project, pinned: key === "t3", rank: RANKS[(s.hubRev + key.length) % RANKS.length]! }, 1));
      out.push(choice<Act>({ op: "gone", key }, 1));
    }
    if (s.catching) out.push(choice<Act>({ op: "catchEnd" }, 4));
    else if (s.needsCatchUp) {
      out.push(choice<Act>({ op: "catchBegin", slim: false }, 3), choice<Act>({ op: "catchBegin", slim: true }, 3));
    } else {
      if (s.sent < s.hubRev) out.push(choice<Act>({ op: "flush" }, 4));
      out.push(choice<Act>({ op: "catchBegin", slim: true }, 1));
      out.push(choice<Act>({ op: "save" }, 1), choice<Act>({ op: "restart" }, 1), choice<Act>({ op: "signOut" }, 1));
      // Pages are taken in only out of a catch-up, as the engine does (`ingestPaged`).
      s.inFlight.forEach((_r, i) => out.push(choice<Act>({ op: "land", i }, 3)));
    }
    out.push(choice<Act>({ op: "gapped" }, 1));
    if (s.inFlight.length < FLIGHT) {
      out.push(choice<Act>({ op: "read", slim: false }, 2), choice<Act>({ op: "read", slim: true }, 2));
      if (s.slim.length) out.push(choice<Act>({ op: "got" }, 2));
    }
    return out;
  },
  act(w, a) {
    w.hosts.copy.send(a);
  },
  reply(_w, _sent, reply) {
    const r = reply as Reply;
    if (!r) return;
    if (r.op === "flushRefused") {
      assert(false, "flush-taken", `the hub's next batch (${r.from} to ${r.to}) was refused (${r.broken}) by a copy at ${r.rev}`);
    } else if (r.op === "refused") {
      assert(r.broken, "gap-refused", "a batch from the wrong place was taken");
      assert(r.same, "gap-refused", "a refused batch changed the copy");
    } else if (r.op === "take") {
      for (const [key, was] of Object.entries(r.before)) {
        const now = r.after[key];
        assert(now !== undefined, "no-downgrade", `${r.kind} took ${key} away`);
        assert(now >= was, "no-downgrade", `${r.kind} put ${key}@${now} over ${key}@${was}`);
      }
      expect(r.haveAfter, "ingest-keeps-have").toEqual(r.haveBefore);
      if (r.kind === "got") {
        const cutAgain = r.slimAfter.filter((k) => !r.slimBefore.includes(k));
        assert(cutAgain.length === 0, "fill-no-reslim", `fill cut ${cutAgain.join(", ")} again`);
      }
    } else if (r.op === "restart") {
      expect(r.after, "save-roundtrip").toEqual(r.before);
    }
  },
  check(w) {
    const s = w.snapshots.copy;
    expect(Object.keys(s.rows).sort(), "rows-at-have").toEqual(Object.keys(s.expected).sort());
    for (const [key, row] of Object.entries(s.rows)) {
      const v = s.version[key];
      assert(v, "row-is-a-version", `${key}@${String(row.rev)} is no row the hub wrote`);
      const want = s.slim.includes(key) ? cut(v) : v;
      expect(canonical(row), "row-is-a-version").toEqual(canonical(want));
      const then = s.expected[key];
      assert(!then || (row.rev as number) >= (then.rev as number), "row-is-a-version", `${key}@${String(row.rev)} is older than the hub's at ${s.have.threads}`);
    }
    if (!s.catching) {
      const c: Collection[] = ["core", "open", "threads"];
      assert(c.every((k) => s.have[k] === s.have.threads), "have-uniform", `have ${JSON.stringify(s.have)}`);
      assert(s.needsCatchUp || s.have.threads === s.sent, "have-uniform", `have ${s.have.threads}, last batch to ${s.sent}`);
    }
    expect(s.listKeys, "list-incremental").toEqual(s.rebuiltKeys);
    w.collect(s.slim.length ? "held cut" : "held whole");
    w.collect(s.inFlight.length ? "a page in flight" : "no page in flight");
    w.collect(s.hubRev > s.sent ? "copy behind" : "copy current");
    if (s.seen.flushed > 0) w.collect("flushed");
    if (s.seen.gapsRefused > 0) w.collect("gap refused");
    if (s.seen.pagesLanded > 0) w.collect("page landed");
    if (s.seen.fillsLanded > 0) w.collect("fill landed");
    if (s.seen.restarts > 0) w.collect("restarted");
    if (s.seen.signOuts > 0) w.collect("signed out");
  },
});
