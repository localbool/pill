// A model test (anomalyco/tear, `tear test`) of drafts kept on the device (`drafts.ts`), against the real module: a
// deterministic `localStorage` that can fill up (`QuotaExceededError`) and outlives a reload (a fresh copy of
// `drafts.ts` reading it again).
//
// What it holds the code to:
//   - keeps-written: a draft's words are never dropped or changed but by the member, whatever else is written.
//   - kept-across-reload: after a reload, `draftOf`, `hasDraft` and `draftSummary` read what storage keeps.
//   - asked-once: a draft's row asks the hub about an entity it names at most once per 15 s of the trial's clock (never
//     the wall clock: `Date` in `drafts.ts` reads the trial's), and `askedCount` counts every one asked this page.
//
// Planted bug (`--plant-bug`): `clear-drops-others`, one thread's draft cleared that takes the others' words with it.
//
//   bash pill/scripts/tear-run.sh test pill/client/app/test/drafts.tear.ts --runs 200
//   bash pill/scripts/tear-run.sh test pill/client/app/test/drafts.tear.ts --plant-bug

import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";

import { copyFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

import { load } from "./ts.mjs";

type Drafts = typeof import("../src/drafts");

/** The hooks the stood-in imports below read: this trial's clock and its entity reads. */
interface Hooks {
  /** The trial's clock, in ms. */
  now: number;
  asked: string[];
}
const hooks = globalThis as unknown as { __tear: Hooks };

// `drafts.ts` as the app has it; its entity resolver stood in (the hub's titles never come in a trial), and its own
// address told so a reload imports a fresh copy (its caches and counts are module state).
// Its clock is the trial's too: `Date` in that module is one whose `now` reads the model's time (`later` moves it), so
// no wall-clock read is reachable from a trial (when a draft's row asks about an entity again, 15 s on).
const ENTITIES = `const entityOf = () => undefined; const resolveIds = (ids) => (globalThis.__tear.asked.push(...ids), Promise.resolve(new Map())); const titleNow = () => ""; const Date = { now: () => globalThis.__tear.now }; export const __self = import.meta.url;`;
const first = (await load("drafts", { "./attach/entities": ENTITIES })) as Drafts & { __self: string };
// A copy of the compiled module under a new name, beside it (its own imports are the same files): a module of its own.
const compiled = fileURLToPath(first.__self);
let reloads = 0;
const freshDrafts = async () => {
  const copyAt = compiled.replace(/\.mjs$/, `__reload${++reloads}.mjs`);
  copyFileSync(compiled, copyAt);
  return (await import(pathToFileURL(copyAt).href)) as Drafts;
};

const BUG = "clear-drops-others";
/** Two other places a draft is started from, beside the thread's own. */
const OTHERS = ["new:home", "new:prj_1"] as const;
const THREAD = "thr_1";
const THR = "thr_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const WORDS = ["yes, ship it", `see [[pill:ref:thread:${THR}]]`, "  "] as const;

/** A `localStorage` in memory that keeps at most `room` characters of values, as a full one throws. */
class Store {
  readonly kept = new Map<string, string>();
  room = Infinity;
  get length() {
    return this.kept.size;
  }
  key(i: number) {
    return [...this.kept.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.kept.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    const used = [...this.kept].reduce((n, [key, val]) => n + (key === k ? 0 : val.length), 0);
    if (used + v.length > this.room) throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    this.kept.set(k, String(v));
  }
  removeItem(k: string) {
    this.kept.delete(k);
  }
  clear() {
    this.kept.clear();
  }
}

interface App {
  store: Store;
  drafts: Drafts;
  /** What the member last wrote in each other place ("" none). */
  wrote: { [key: string]: string };
  bug: boolean;
  /** Ids asked of the hub on this page (since the last reload). */
  askedHere: string[];
  /** Where in `askedHere` the clock last moved on (`later`): asks after it are this window's. */
  window: number;
}

type Act =
  | { op: "write"; key: string; words: string }
  | { op: "dictated"; on: boolean }
  | { op: "cites"; n: number }
  | { op: "thread"; words: string }
  | { op: "clear" }
  | { op: "summary" }
  | { op: "full" }
  | { op: "room" }
  | { op: "reload" }
  | { op: "later" };

interface Snap {
  wrote: { [key: string]: string };
  /** Each other place's words as the page reads them, and as storage keeps them. */
  page: { [key: string]: string };
  stored: { [key: string]: string };
  thread: { page: string; stored: string; has: boolean; storedHas: boolean; summary: string };
  askedCount: number;
  askedHere: string[];
  window: number;
}

const draftsHost = host<App, Act, null, Snap>({
  async open(ctx) {
    const store = new Store();
    (globalThis as { localStorage?: unknown }).localStorage = store;
    const app: App = {
      store,
      drafts: await freshDrafts(),
      wrote: Object.fromEntries(OTHERS.map((k) => [k, ""])),
      bug: ctx.bug === BUG,
      askedHere: [],
      window: 0,
    };
    hooks.__tear = { now: 0, asked: app.askedHere };
    return app;
  },
  async act(app, a) {
    const d = app.drafts;
    switch (a.op) {
      case "write":
        d.keepDraft(a.key, a.words);
        app.wrote[a.key] = a.words.trim() ? a.words : "";
        break;
      case "dictated":
        d.keepDictated(THREAD, a.on);
        break;
      case "cites":
        d.keepCites(THREAD, Array.from({ length: a.n }, (_, i) => ({ id: `c${i}` })));
        break;
      case "thread":
        d.keepDraft(THREAD, a.words);
        break;
      case "clear":
        d.clearDraft(THREAD);
        if (app.bug) for (const k of OTHERS) d.keepDraft(k, "");
        break;
      case "summary":
        d.draftSummary(THREAD);
        break;
      case "full":
        app.store.room = [...app.store.kept.values()].reduce((n, v) => n + v.length, 0);
        break;
      case "room":
        app.store.room = Infinity;
        break;
      case "later":
        // Past the window a draft's row waits before asking about an entity again.
        hooks.__tear.now += 16_000;
        app.window = app.askedHere.length;
        break;
      case "reload":
        // The page again: what was kept in memory goes, storage stays.
        app.drafts = await freshDrafts();
        app.askedHere.length = 0;
        app.window = 0;
        // What was written and not kept (storage full) is lost with the page.
        for (const k of OTHERS) app.wrote[k] = app.store.getItem(`pill:draft:${k}`) ?? "";
        break;
    }
    for (let i = 0; i < 8; i++) await Promise.resolve();
    return null;
  },
  observe(app) {
    const d = app.drafts;
    const stored = (k: string) => app.store.getItem(`pill:draft:${k}`) ?? "";
    const storedHas = !!stored(THREAD).trim() || ["cites", "notes", "refs"].some((p) => (app.store.getItem(`pill:${p}:${THREAD}`) ?? "") !== "");
    return {
      wrote: { ...app.wrote },
      page: Object.fromEntries(OTHERS.map((k) => [k, d.draftOf(k)])),
      stored: Object.fromEntries(OTHERS.map((k) => [k, stored(k)])),
      thread: { page: d.draftOf(THREAD), stored: stored(THREAD), has: d.hasDraft(THREAD), storedHas, summary: d.draftSummary(THREAD).text },
      askedCount: d.askedCount(),
      askedHere: [...app.askedHere],
      window: app.window,
    };
  },
});

interface State {
  /** Storage is full now: a write may not be kept. */
  full: boolean;
  /** Storage was full at some point since the last reload: the page may hold what storage does not. */
  unkept: boolean;
}

export default test<Act, State, { drafts: typeof draftsHost }>({
  id: "drafts",
  description: "Device drafts survive reloads and are dropped only by the member",
  maxSteps: 16,
  bug: BUG,
  hosts: { drafts: draftsHost },
  // Floors under what --runs 200 reaches on every seed (labels collected in `check`): a path that stops being reached
  // fails the run. Each is the lowest share across seeds 1..12, less 3 binomial SD at that share
  // (job_01MA6HVBJ1C14AWF3HF1SVGWBT); mean (min..max): storage full 43.7% (37.5..47.5).
  // tear 0.4.0 matches a `cover` key against labels collected without a category, so a covered label is collected
  // bare (`w.collect(label)`) in `check`.
  cover: {
    "storage full": 27,
  },
  state: () => ({ full: false, unkept: false }),
  choices(): Choice<Act>[] {
    const out: Choice<Act>[] = [
      choice<Act>({ op: "reload" }, 2),
      choice<Act>({ op: "full" }, 1),
      choice<Act>({ op: "room" }, 1),
      choice<Act>({ op: "dictated", on: true }, 1),
      choice<Act>({ op: "cites", n: 1 }, 1),
      choice<Act>({ op: "cites", n: 0 }, 1),
      choice<Act>({ op: "thread", words: WORDS[1] }, 1),
      choice<Act>({ op: "thread", words: WORDS[0] }, 1),
      choice<Act>({ op: "clear" }, 1),
      choice<Act>({ op: "summary" }, 2),
      choice<Act>({ op: "later" }, 1),
    ];
    for (const key of OTHERS) for (const words of WORDS) out.push(choice<Act>({ op: "write", key, words }, 2));
    return out;
  },
  act(w, a) {
    if (a.op === "full") w.state.full = w.state.unkept = true;
    if (a.op === "room") w.state.full = false;
    if (a.op === "reload") w.state.unkept = w.state.full;
    w.hosts.drafts.send(a);
  },
  check(w) {
    const s = w.snapshots.drafts;
    // Words stay as the member last wrote them, whatever is done to another draft meanwhile.
    for (const k of OTHERS) expect(s.page[k], "keeps-written").toEqual(s.wrote[k]);
    // Storage and the page agree, unless storage was full when something was written since the last reload.
    if (!w.state.unkept) {
      expect(s.page, "kept-across-reload").toEqual(s.stored);
      expect(s.thread.page, "kept-across-reload:thread").toEqual(s.thread.stored);
      expect(s.thread.has, "kept-across-reload:has").toEqual(s.thread.storedHas);
    }
    // Within one window of the clock an entity is asked about once; the count is every entity asked this page.
    const now = s.askedHere.slice(s.window);
    expect(now.length, "asked-once").toEqual(new Set(now).size);
    expect(s.askedCount, "asked-once:count").toEqual(new Set(s.askedHere).size);
    w.collect(w.state.unkept ? "storage full" : "storage fine");
  },
});
