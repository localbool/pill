// The drafts' journal: what was last kept or thrown away under each of `drafts.ts`'s names, in IndexedDB. WebKit (Safari,
// an app on the Home Screen, a WKWebView) puts `localStorage` on disk some time after a write returns, and a page let go
// before then starts next time from an older copy: a draft thrown away is back. This says what the older copy missed.
//
// Only the store is here: `drafts.ts` numbers the writes and decides what the journal says of the device's copy. With no
// IndexedDB (a unit test, a browser that refuses it, a full disk) nothing is journaled and nothing throws.

/** One of `drafts.ts`'s names, as last written: its value, or null once thrown away. */
export interface DraftRecord {
  name: string;
  value: string | null;
  /** The write's number, of all the device's drafts' writes. */
  gen: number;
  at: number;
  /** The values thrown away under this name, newest last, as `fingerprint`s, not the words: what the member deleted is
   *  not kept readable for the sake of knowing it again. No secret either (see there), and they outlive a sign-out. */
  cleared?: string[];
  /** How many of `cleared`, its first, went as this device signed out or before then: what a sign-out takes off the device
   *  the member did not throw away. */
  past?: number;
}

/** The journal's own record, beside the names'. */
interface Meta {
  name: typeof META;
  /** The highest number written. */
  gen: number;
  /** The number of the last time every draft was thrown away at once; 0 for never. */
  clearedAllGen: number;
  /** When that was; missing in a record from before it was kept. */
  clearedAllAt?: number;
  at: number;
}

export interface Journaled {
  records: Map<string, DraftRecord>;
  gen: number;
  clearedAllGen: number;
  /** 0 for never, or not known. */
  clearedAllAt: number;
}

const DB = "pill-drafts-v1";
const STORE = "entries";
const META = "__meta__";
/** How long words typed wait to be written together. A draft thrown away never waits. */
const TYPED_MS = 250;

/** A value's fingerprint: its exact length and 64 bits of an unsalted hash, enough to tell one value from another. Not
 *  cryptographic: a short value can be guessed from it by trying. */
export function fingerprint(value: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `${value.length.toString(36)}.${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}`;
}

function idbOf(): IDBFactory | null {
  try {
    return globalThis.indexedDB ?? null;
  } catch {
    return null;
  }
}

/** Whether this browser has a journal at all, to be read now or not. */
export const hasJournal = () => idbOf() !== null;

let db: IDBDatabase | null = null;
let opening: Promise<IDBDatabase | null> | null = null;

/** The store's connection, opened when first asked for and again after it was lost; null when it cannot be had. */
function connect(): Promise<IDBDatabase | null> {
  if (db) return Promise.resolve(db);
  if (opening) return opening;
  const idb = idbOf();
  if (!idb) return Promise.resolve(null);
  opening = new Promise<IDBDatabase | null>((done) => {
    try {
      const req = idb.open(DB, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: "name" });
      };
      req.onsuccess = () => {
        const got = req.result;
        got.onversionchange = () => (got.close(), lose(got));
        got.onclose = () => lose(got);
        db = got;
        done(got);
      };
      req.onerror = () => done(null);
    } catch {
      done(null);
    }
  }).then((got) => ((opening = null), got));
  return opening;
}

function lose(gone: IDBDatabase): void {
  if (db === gone) db = null;
}

/** What waits to be written, the latest of each name; and whether every record goes first (every draft thrown away). */
let pending = new Map<string, DraftRecord>();
let wipeGen: number | null = null;
let wipeAt = 0;
let wipeTold = () => {};
let timer: ReturnType<typeof setTimeout> | null = null;
let soon = false;
/** The page is going: nothing waits for a timer that may never come. */
let leaving = false;

/** Journals a write. A draft thrown away goes at the end of this task, as does one that is to go `now`; words typed go
 *  together, a moment later. */
export function journal(record: DraftRecord, now = false): void {
  if (!idbOf()) return;
  pending.set(record.name, record);
  const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
  if (now || record.value === null || leaving || hidden) return flushSoon();
  timer ??= setTimeout(flushJournal, TYPED_MS);
}

/** Journals that every draft was thrown away, as write `gen`, `at` that time: the records go, and `tombs` stand in their
 *  place. `told`: called once that is done. */
export function journalWipe(gen: number, at: number, tombs: DraftRecord[], told: () => void): void {
  if (!idbOf()) return;
  wipeGen = gen;
  wipeAt = at;
  wipeTold = told;
  pending = new Map(tombs.map((t) => [t.name, t]));
  flushSoon();
}

function flushSoon(): void {
  if (soon) return;
  soon = true;
  queueMicrotask(() => {
    soon = false;
    flushJournal();
  });
}

/** Writes what waits, in one transaction. */
export function flushJournal(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  if (!pending.size && wipeGen === null) return;
  if (db) return put(db, true);
  void connect().then((got) => {
    if (got) return put(got, true);
    // No store to be had: `localStorage` is all there is, as before the journal.
    pending.clear();
    wipeGen = null;
  });
}

function put(on: IDBDatabase, again: boolean): void {
  const records = pending;
  const wipe = wipeGen;
  if (!records.size && wipe === null) return;
  pending = new Map();
  wipeGen = null;
  // The connection is lost while an app rests in the background (WebKit), or the write was refused: once more on a new
  // one, never over what was written since.
  const failed = () => {
    if (!again) return;
    lose(on);
    if (wipeGen === null) {
      wipeGen = wipe;
      for (const [name, r] of records) if (!pending.has(name)) pending.set(name, r);
    }
    void connect().then((got) => got && put(got, false));
  };
  try {
    const sure = wipe !== null || [...records.values()].some((r) => r.value === null);
    // Nothing is read first: a page on its way out runs no more callbacks, and a transaction still waiting on one is lost.
    const tx = on.transaction(STORE, "readwrite", sure ? { durability: "strict" } : undefined);
    const s = tx.objectStore(STORE);
    let top = wipe ?? 0;
    if (wipe !== null) {
      s.clear();
      s.put({ name: META, gen: wipe, clearedAllGen: wipe, clearedAllAt: wipeAt, at: Date.now() } satisfies Meta);
    }
    for (const r of records.values()) {
      s.put(r);
      top = Math.max(top, r.gen);
    }
    tx.onabort = failed;
    if (wipe !== null) tx.oncomplete = wipeTold;
    tx.commit?.();
    raiseMeta(on, top);
  } catch {
    failed();
  }
}

/** The highest number, said in the journal's own record too: it outlives the records pruned. Apart from the write it
 *  follows, which never waits for this read. */
function raiseMeta(on: IDBDatabase, gen: number): void {
  try {
    const s = on.transaction(STORE, "readwrite").objectStore(STORE);
    const req = s.get(META);
    req.onsuccess = () => {
      const was = req.result as Meta | undefined;
      if (!was || was.gen < gen) s.put({ clearedAllGen: 0, ...was, name: META, gen, at: Date.now() } satisfies Meta);
    };
  } catch {
    // The records say their own numbers.
  }
}

/** Says that every draft was thrown away, as write `gen`, `at` that time, once the journal is to be had: its records stay, for
 *  `drafts.ts` to write over. */
export function journalWiped(gen: number, at: number): void {
  if (!db) return;
  try {
    const s = db.transaction(STORE, "readwrite").objectStore(STORE);
    const req = s.get(META);
    req.onsuccess = () => {
      const was = req.result as Meta | undefined;
      if (was && (was.clearedAllAt ?? 0) >= at) return;
      s.put({ name: META, gen: Math.max(was?.gen ?? 0, gen), clearedAllGen: Math.max(was?.clearedAllGen ?? 0, gen), clearedAllAt: at, at: Date.now() } satisfies Meta);
    };
  } catch {
    // Its records are written over all the same.
  }
}

/** Everything journaled; null when it cannot be read. */
export async function readJournal(): Promise<Journaled | null> {
  for (let tries = 0; tries < 2; tries++) {
    const on = await connect();
    if (!on) return null;
    const rows = await new Promise<(DraftRecord | Meta)[] | null>((done) => {
      try {
        const req = on.transaction(STORE, "readonly").objectStore(STORE).getAll() as IDBRequest<(DraftRecord | Meta)[]>;
        req.onsuccess = () => done(req.result);
        req.onerror = () => done(null);
        req.transaction!.onabort = () => done(null);
      } catch {
        done(null);
      }
    });
    if (!rows) {
      lose(on);
      continue;
    }
    const out: Journaled = { records: new Map(), gen: 0, clearedAllGen: 0, clearedAllAt: 0 };
    for (const r of rows) {
      out.gen = Math.max(out.gen, r.gen);
      if ("clearedAllGen" in r) [out.clearedAllGen, out.clearedAllAt] = [r.clearedAllGen, r.clearedAllAt ?? 0];
      else out.records.set(r.name, r);
    }
    return out;
  }
  return null;
}

/** Drops tombstones no longer needed, unless they were written again since they were read. */
export function pruneJournal(tombs: DraftRecord[]): void {
  if (!tombs.length || !db) return;
  try {
    const s = db.transaction(STORE, "readwrite").objectStore(STORE);
    for (const t of tombs) {
      const req = s.get(t.name);
      req.onsuccess = () => {
        const now = req.result as DraftRecord | undefined;
        if (now && now.value === null && now.gen === t.gen) s.delete(t.name);
      };
    }
  } catch {
    // Pruned another time.
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    leaving = true;
    flushJournal();
  });
  window.addEventListener("pageshow", () => void (leaving = false));
  document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && flushJournal());
}
