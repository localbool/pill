// Pictures a project's icon names: kept by the hub, read over sync by where
// they are kept (`get` picture), as data addresses. Where is a hash of the
// bytes (`sha256:` and 64 hex digits), so what is read once never changes: it
// is kept in memory for the session (drawn at once, with no blank first) and
// on the device (`pill-pictures` in IndexedDB, the least recently used let go
// past 256 or 32 MiB), so a reload or the client opened again draws icons
// before the line is up. What the device lacks is asked of the hub once the
// line is open, and asked again each time it opens. A picture read by one
// surface is given to every other still waiting for it. Only what the hub keeps
// is drawn or kept: PNG, JPEG, GIF or WebP, checked by its first bytes as the
// hub checks them (`Pictures::kind_of`). Signed out, all of it is forgotten:
// a clearing of the device's store not yet done is marked in `localStorage`
// (`pill.pictures.clearOwed`), so a reload before it is done still does it.

import { createEffect, createRoot, createSignal, runWithOwner, untrack } from "solid-js";
import type { Accessor } from "solid-js";
import { link, status, the } from "./sync";

/** The most pictures kept on the device, and the most bytes of them. */
export const MAX_ENTRIES = 256;
export const MAX_BYTES = 32 * 1024 * 1024;

const DB = "pill-pictures";
const STORE = "pictures";
/** Set in `localStorage` while a sign-out's clearing of the device's store is not yet done: a reload does it first. */
const OWED_KEY = "pill.pictures.clearOwed";
/** How long the device's store may take before the hub is asked instead. */
const OPEN_WITHIN = 2000;
/** After an open that never answered in time (a hung IndexedDB, as WebKit's can be), the store is let be this long: reads go to the hub at once. */
const REST_AFTER_HANG = 60_000;
const READ_WITHIN = 1500;
/** How long the hub may take to answer before the picture is asked for again later; an answer after that is still taken. */
const HUB_WITHIN = 15_000;
/** A use is noted at most this often: a read does not rewrite the picture each time. */
const TOUCH_EVERY = 24 * 60 * 60 * 1000;
/** Writes close together are pruned once, this long after the last. */
const PRUNE_AFTER = 250;

/** Where the hub keeps a picture (`Pictures::path`): anything else is never looked for. */
const AT = /^sha256:[0-9a-f]{64}$/;
/** A picture the hub keeps, as a data address. */
const RASTER = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Read this session: where, to its data address. */
const loaded = new Map<string, string>();
/** Being looked for: one look a picture, however many ask. */
const looking = new Map<string, Promise<string | null>>();
/** Surfaces drawn without their picture (`usePicture`), by where: each is given it as it is read, whoever asked. */
const awaiting = new Map<string, Set<(src: string) => void>>();
/** The hub said no picture is kept there, on the line that was open then (its `link()` count): asked again on the next. */
const missingOnLine = new Map<string, number>();
/** The hub said it keeps no pictures at all: not asked again this session. */
let hubUnsupported = false;
/** Warmed while the line was down, to be asked for when it opens. */
const pendingWarm = new Set<string>();
/** Writes to the device's store still going. */
const writes = new Set<Promise<unknown>>();
/** One more each sign-out: a look begun before it keeps nothing after it. */
let epoch = 0;

interface Kept {
  at: string;
  src: string;
  size: number;
  usedAt: number;
}

/** Whether pictures can be asked of the hub now: tracked, so a surface reads again once they can. */
export const picturesOnline = (): boolean => {
  const s = status();
  return !s || s.line === "open";
};
const online = (): boolean => untrack(picturesOnline);
const line = (): number => untrack(link);

/** Read, or just sent: kept for the session and given to every surface waiting for it, one whose own read gave nothing among them. */
function learned(at: string, src: string): void {
  loaded.set(at, src);
  for (const give of [...(awaiting.get(at) ?? [])]) give(src);
}

/** The picture at `at`, when it is in memory: drawn at once, nothing read. */
export const pictureInMemory = (at: string): string | null => loaded.get(at) ?? null;

/**
 * Has `give` called with the picture at `at` when it is read, whoever asked and however late (past `HUB_WITHIN` too);
 * the answer stops that.
 */
export function awaitPicture(at: string, give: (src: string) => void): () => void {
  const all = awaiting.get(at) ?? new Set();
  awaiting.set(at, all.add(give));
  return () => {
    all.delete(give);
    if (!all.size && awaiting.get(at) === all) awaiting.delete(at);
  };
}

function within<T>(p: Promise<T>, ms: number, otherwise: T): Promise<T> {
  return new Promise((done) => {
    const timer = setTimeout(() => done(otherwise), ms);
    p.then(
      (v) => (clearTimeout(timer), done(v)),
      () => (clearTimeout(timer), done(otherwise)),
    );
  });
}

/** `p`, or a failure once `ms` pass without its answer. */
function deadline<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((done, fail) => {
    const timer = setTimeout(() => fail(new Error("timed out")), ms);
    p.then(
      (v) => (clearTimeout(timer), done(v)),
      (e) => (clearTimeout(timer), fail(e)),
    );
  });
}

function later(p: Promise<unknown>): void {
  const q = p.catch(() => {}).finally(() => writes.delete(q));
  writes.add(q);
}

/** Settles once every write to the device's store has, prunes included: for tests. */
export async function picturesIdle(): Promise<void> {
  while (writes.size) await Promise.all([...writes]);
}

// ---------------------------------------------------------------------------
// What a picture is
// ---------------------------------------------------------------------------

/** The type a picture's bytes say they are (as `Pictures::kind_of`): PNG, JPEG, GIF or WebP; none for anything else. */
export function detectPictureMediaType(base64Data: string): string | null {
  if (!BASE64.test(base64Data)) return null;
  const head = base64Data.slice(0, 16);
  let bytes: number[];
  try {
    bytes = Array.from(atob(head.slice(0, head.length - (head.length % 4))), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
  const starts = (...b: number[]) => b.every((x, i) => bytes[i] === x);
  const text = (from: number, s: string) => [...s].every((c, i) => bytes[from + i] === c.charCodeAt(0));
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (text(0, "GIF87a") || text(0, "GIF89a")) return "image/gif";
  if (bytes.length >= 12 && text(0, "RIFF") && text(8, "WEBP")) return "image/webp";
  return null;
}

/** A data address the hub could have given: one of its four types, base64, its first bytes that type. */
export function isPictureSrc(src: unknown): src is string {
  if (typeof src !== "string") return false;
  const m = RASTER.exec(src);
  return !!m && detectPictureMediaType(m[2]!) === m[1];
}

// ---------------------------------------------------------------------------
// The device's store
// ---------------------------------------------------------------------------

let opened: Promise<IDBDatabase | null> | null = null;
let current: IDBDatabase | null = null;
/** Not opened again before this (`performance.now()`, which a clock set back does not stretch): the last open hung. */
let restUntil = 0;
/**
 * Signed out and the device's store not yet cleared: the next connection that answers clears it first, a late one too,
 * and one still open before anything else is begun on it. Owed from the last page too when it left the mark.
 */
let clearOwed = owedMarked();
/** Clearings begun and not yet done: the mark is let go only once none is, and none is owed. */
let clearing = 0;

/** The mark a reload finds (`OWED_KEY`); none where `localStorage` cannot be had (private browsing, blocked). */
function owedMarked(): boolean {
  try {
    return globalThis.localStorage?.getItem(OWED_KEY) === "1";
  } catch {
    return false;
  }
}

function markOwed(owed: boolean): void {
  try {
    const ls = globalThis.localStorage;
    if (!ls) return;
    if (owed) ls.setItem(OWED_KEY, "1");
    else ls.removeItem(OWED_KEY);
  } catch {
    // Not kept: a mark not written leaves the debt to this page alone, as before the mark; one not removed makes the
    // next page clear once more.
  }
}

/** The store is opened again on the next read: it closed, changed version, or refused. */
function forgetStore(db?: IDBDatabase): void {
  if (db && current !== db) return;
  current = null;
  opened = null;
}

/**
 * The device's store, or none (no IndexedDB, private browsing, blocked, slow): then memory only, and tried again next
 * read; after an open that hung, not before `REST_AFTER_HANG` (unless `evenResting`, as a sign-out's clearing is).
 */
function store(evenResting = false): Promise<IDBDatabase | null> {
  if (opened) {
    // A clear owed while the store is open (every sign-out's, `clearKept` being `store(true)`, and one that aborted on
    // it) is begun on that connection before what asked: transactions run in the order they were begun. Refused (the
    // store forgotten), it is opened as below and the new connection pays as it answers; a reader during a rest gets none.
    if (!clearOwed || !current || payOwed(current)) return opened;
  }
  if (!evenResting && performance.now() < restUntil) return Promise.resolve(null);
  const idb = (() => {
    try {
      return globalThis.indexedDB ?? null;
    } catch {
      return null;
    }
  })();
  if (!idb) return Promise.resolve(null);
  let gaveUp = false;
  let answered = false;
  /** The rest this open's hang set, lifted if it answers after all. */
  let rest = 0;
  const opening = new Promise<IDBDatabase | null>((done) => {
    const answer = (db: IDBDatabase | null) => {
      answered = true;
      done(db);
    };
    try {
      const req = idb.open(DB, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "at" }).createIndex("usedAt", "usedAt");
      };
      req.onsuccess = () => {
        const db = req.result;
        // Too late: the reads went to the hub; this one is not kept open, but it did answer, so the next read opens again.
        // A sign-out that could not clear while it hung is cleared on it first: closing lets that clear finish.
        if (gaveUp) {
          if (rest && restUntil === rest) restUntil = 0;
          payOwed(db);
          return db.close();
        }
        db.onversionchange = () => {
          db.close();
          forgetStore(db);
        };
        db.onclose = () => forgetStore(db);
        current = db;
        // Before anything asked of it: transactions on the store run in the order they were begun. One refused at once
        // is closing (`begin` forgot it): none, the clear still owed.
        if (!payOwed(db)) {
          db.close();
          return answer(null);
        }
        answer(db);
      };
      req.onerror = () => answer(null);
      req.onblocked = () => answer(null);
    } catch {
      answer(null);
    }
  });
  const mine: Promise<IDBDatabase | null> = within(opening, OPEN_WITHIN, null).then((db) => {
    if (!db) {
      gaveUp = true;
      if (!answered) restUntil = rest = performance.now() + REST_AFTER_HANG;
      if (opened === mine) opened = null;
    }
    return db;
  });
  opened = mine;
  return mine;
}

/** A transaction on the store; a store that closed under it is opened again next time. */
function begin(db: IDBDatabase, mode: IDBTransactionMode): IDBObjectStore {
  try {
    return db.transaction(STORE, mode).objectStore(STORE);
  } catch (e) {
    forgetStore(db);
    throw e;
  }
}

function asked<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((done, fail) => {
    req.onsuccess = () => done(req.result);
    req.onerror = () => fail(req.error);
  });
}

/** Done when the transaction is; failed (with why) when it aborts, as every unhandled error does. */
function finished(tx: IDBTransaction): Promise<void> {
  return new Promise((done, fail) => {
    tx.oncomplete = () => done();
    tx.onabort = () => fail(tx.error ?? new Error("aborted"));
  });
}

async function readKept(at: string): Promise<string | null> {
  const db = await store();
  if (!db) return null;
  // A transaction refused at once (the store closing) is a miss too.
  const read = (async () => asked<Kept | undefined>(begin(db, "readonly").get(at)))();
  const entry = await within(read, READ_WITHIN, undefined);
  if (!entry) return null;
  if (!isPictureSrc(entry.src)) {
    // Not a picture the hub keeps: never drawn, and let go so the hub's is kept in its place.
    later(drop(db, at));
    return null;
  }
  if (!(Date.now() - (entry.usedAt ?? 0) < TOUCH_EVERY)) later(touch(db, at));
  return entry.src;
}

/** Notes a use: in one transaction, so a picture pruned meanwhile is not put back. */
async function touch(db: IDBDatabase, at: string): Promise<void> {
  const s = begin(db, "readwrite");
  const done = finished(s.transaction);
  const req = s.get(at);
  req.onsuccess = () => {
    const entry = req.result as Kept | undefined;
    if (entry && !(Date.now() - entry.usedAt < TOUCH_EVERY)) s.put({ ...entry, usedAt: Date.now() });
  };
  await done;
}

async function drop(db: IDBDatabase, at: string): Promise<void> {
  const s = begin(db, "readwrite");
  s.delete(at);
  await finished(s.transaction);
}

async function put(db: IDBDatabase, entry: Kept): Promise<void> {
  const s = begin(db, "readwrite");
  s.put(entry);
  await finished(s.transaction);
}

async function keep(at: string, src: string, from = epoch): Promise<void> {
  if (!AT.test(at) || !isPictureSrc(src)) return;
  const db = await store();
  if (!db || from !== epoch) return;
  const entry: Kept = { at, src, size: src.length, usedAt: Date.now() };
  try {
    await put(db, entry);
  } catch (e) {
    if ((e as { name?: string } | null)?.name !== "QuotaExceededError") throw e;
    // The device is full: make room, then once more (unless signed out meanwhile).
    await prune(db);
    if (from !== epoch) return;
    await put(db, entry);
  }
  schedulePrune();
}

let pruneDue = false;
let pruning: Promise<void> | null = null;
/** One prune for writes close together, after the last of them. */
function schedulePrune(): void {
  pruneDue = true;
  if (pruning) return;
  const run = (async () => {
    while (pruneDue) {
      pruneDue = false;
      await new Promise((r) => setTimeout(r, PRUNE_AFTER));
      const db = await store();
      if (db) await prune(db).catch(() => {});
    }
  })().finally(() => {
    if (pruning === run) pruning = null;
  });
  pruning = run;
  later(run);
}

/** Lets go of the least recently used past `MAX_ENTRIES` or `MAX_BYTES`: newest first, the rest deleted. */
async function prune(db: IDBDatabase): Promise<void> {
  const s = begin(db, "readwrite");
  const done = finished(s.transaction);
  const cursor = s.index("usedAt").openCursor(null, "prev");
  let count = 0;
  let bytes = 0;
  cursor.onsuccess = () => {
    const c = cursor.result;
    if (!c) return;
    const entry = c.value as Partial<Kept> | undefined;
    count += 1;
    bytes += typeof entry?.size === "number" ? entry.size : typeof entry?.src === "string" ? entry.src.length : 0;
    if (count > MAX_ENTRIES || bytes > MAX_BYTES) c.delete();
    c.continue();
  };
  await done;
}

/**
 * Signed out: everything read is forgotten, in memory and on the device. Also a sign-out here (`signOutHere`), offline
 * or before the engine says so: the clear is marked first, so the page loaded next finishes it before anything is read.
 */
export function forgetPictures(): void {
  forgetAll();
}

function forgetAll(): void {
  epoch += 1;
  loaded.clear();
  looking.clear();
  awaiting.clear();
  pendingWarm.clear();
  missingOnLine.clear();
  hubUnsupported = false;
  clearOwed = true;
  markOwed(true);
  later(clearKept());
}

/**
 * Empties the device's store on `db`, begun now (or thrown, as `begin`): owed no more once begun, owed again if it
 * aborts. The mark a reload reads is let go once it is done, unless another clearing is still going or owed.
 */
function clearOn(db: IDBDatabase): Promise<void> {
  const s = begin(db, "readwrite");
  // Asked first: a clear refused here leaves the debt owed and nothing counted, and the store forgotten as `begin` does.
  try {
    s.clear();
  } catch (e) {
    forgetStore(db);
    throw e;
  }
  clearOwed = false;
  clearing += 1;
  return finished(s.transaction).then(
    () => {
      clearing -= 1;
      if (!clearing && !clearOwed) markOwed(false);
    },
    (e) => {
      clearing -= 1;
      clearOwed = true;
      markOwed(true);
      throw e;
    },
  );
}

/** A connection that just answered, or the one open, pays the clear a sign-out owes before anything else is begun on it; false if refused. */
function payOwed(db: IDBDatabase): boolean {
  if (!clearOwed) return true;
  try {
    later(clearOn(db));
    return true;
  } catch {
    // Still owed, to the next connection that answers.
    return false;
  }
}

/**
 * Empties the device's store: the connection `store` gives pays the clear first (`payOwed`). The one open pays it; one
 * closing under it (`begin` forgets it) is opened again, once, and the new connection pays as it answers, or leaves it
 * owed if it refuses it too. One that does not answer in time leaves the clear owed, for whichever connection answers next.
 */
async function clearKept(): Promise<void> {
  await store(true);
}

// ---------------------------------------------------------------------------
// Looking a picture up
// ---------------------------------------------------------------------------

/** From the module's load: each line opening asks for what was warmed while it was down, and a sign-out forgets everything (looked up yet or not). */
function watch(): void {
  runWithOwner(null, () =>
    createRoot(() => {
      createEffect(link, (n) => {
        for (const [at, on] of missingOnLine) if (on !== n) missingOnLine.delete(at);
        const s = status();
        if ((s && s.line !== "open") || !pendingWarm.size) return;
        const waiting = [...pendingWarm];
        pendingWarm.clear();
        for (const at of waiting) warmPicture(at);
      });
      createEffect(
        () => Boolean(status()?.signedOut),
        (out) => {
          if (out) forgetAll();
        },
      );
    }),
  );
}
watch();
// The last page signed out and could not finish clearing: done now, before anything is read from the device.
if (clearOwed) later(clearKept());

/** Not to be asked of the hub now: it keeps no pictures, or said this one is not kept, on this line. */
const refused = (at: string): boolean => hubUnsupported || missingOnLine.get(at) === line();

/**
 * The picture kept at `at`, as a data address: from memory, else the device's store, else the hub when the line is
 * open. None when it cannot be had now; asked again, it is looked for again (once a line, when the hub said it has none).
 */
export function loadPicture(at: string): Promise<string | null> {
  if (!AT.test(at)) return Promise.resolve(null);
  const hit = loaded.get(at);
  if (hit) return Promise.resolve(hit);
  const going = looking.get(at);
  if (going) return going;
  const from = epoch;
  const look = (async (): Promise<string | null> => {
    const kept = await readKept(at).catch(() => null);
    if (from !== epoch) return null;
    if (kept) {
      learned(at, kept);
      return kept;
    }
    if (refused(at) || !online()) return null;
    const on = line();
    const asking = Promise.resolve().then(() => the().picture(at));
    try {
      return answered(at, await deadline(asking, HUB_WITHIN), from);
    } catch (e) {
      // Asked before a sign-out: its no holds for nothing after it.
      if (from !== epoch) return null;
      // Given up on, not called off: its answer, if it still comes, reaches the surfaces left waiting with no other ask.
      // (Where the ask itself failed, there is none to come.)
      void asking.then((r) => answered(at, r, from)).catch(() => {});
      const why = e instanceof Error ? e.message : String(e);
      if (why.includes("this hub keeps no pictures")) hubUnsupported = true;
      else if (why.includes("no picture is kept there")) missingOnLine.set(at, on);
      return null;
    }
  })();
  const p: Promise<string | null> = look.then((v) => {
    if (looking.get(at) === p) looking.delete(at);
    return v;
  });
  looking.set(at, p);
  return p;
}

/** The picture kept at `at` where this device has it, in memory or in its store; null otherwise, the hub never asked. */
export async function pictureOnDevice(at: string): Promise<string | null> {
  if (!AT.test(at)) return null;
  const hit = loaded.get(at);
  if (hit) return hit;
  const from = epoch;
  const kept = await readKept(at).catch(() => null);
  if (!kept || from !== epoch) return null;
  learned(at, kept);
  return kept;
}

/**
 * What the hub answered, asked in the session `from`: given out and kept if it is a picture, and that session is still
 * on. One read or sent meanwhile stands instead, and is not written again.
 */
function answered(at: string, r: { media_type: string; data: string }, from: number): string | null {
  if (from !== epoch) return null;
  const hit = loaded.get(at);
  if (hit) return hit;
  const src = `data:${r.media_type};base64,${r.data}`;
  if (!isPictureSrc(src)) return null;
  missingOnLine.delete(at);
  learned(at, src);
  later(keep(at, src, from));
  return src;
}

/** Reads a picture ahead of its first drawing: from the device's store at once, line or not; from the hub when the line opens. */
export function warmPicture(at: string): void {
  if (!AT.test(at) || loaded.has(at)) return;
  const from = epoch;
  void loadPicture(at).then((src) => {
    if (from === epoch && !src && !refused(at)) pendingWarm.add(at);
  });
}

/** A picture just uploaded, kept as read: drawn at once, without asking the hub for what was just sent. */
export function seedPicture(at: string, mediaType: string, base64Data: string): void {
  if (!AT.test(at)) return;
  const src = `data:${mediaType};base64,${base64Data}`;
  if (!isPictureSrc(src)) return;
  missingOnLine.delete(at);
  pendingWarm.delete(at);
  learned(at, src);
  later(keep(at, src));
}

/** The picture kept at `at`, as an address an image can show; none until it is read, or when it cannot be. */
export function usePicture(at: () => string | null): Accessor<string | null> {
  const first = untrack(at);
  let shown: string | null = first && loaded.has(first) ? first : null;
  const [src, setSrc] = createSignal<string | null>(shown ? loaded.get(shown)! : null, { ownedWrite: true });
  // The line opening again asks again for what is not yet read. Until it is read this waits for it, so a surface whose
  // own read gave nothing (the hub too slow) draws it as soon as another's comes good.
  createEffect(
    () => [at(), link()] as const,
    ([where]) => {
      if (!where) {
        shown = null;
        setSrc(null);
        return;
      }
      const hit = loaded.get(where);
      if (hit) {
        shown = where;
        setSrc(hit);
        return;
      }
      if (shown !== where) {
        shown = null;
        setSrc(null);
      }
      const stop = awaitPicture(where, (s) => {
        if (untrack(at) !== where) return;
        shown = where;
        setSrc(s);
      });
      void loadPicture(where);
      return stop;
    },
  );
  return src;
}

/** What a file chooser offers: the kinds of picture the hub keeps. The hub checks, and says why it refuses one. */
export const PICTURE_ACCEPT = "image/png,image/jpeg,image/gif,image/webp";

/** A file, as the base64 `picture.upload` takes. */
export function base64Of(file: Blob): Promise<string> {
  return new Promise((done, fail) => {
    const r = new FileReader();
    r.onload = () => done(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => fail(r.error);
    r.readAsDataURL(file);
  });
}

/** Sent as it is: a picture this small, or a GIF (it may move) up to `ICON_MOST`. */
const SMALL = 32 * 1024;
/** The longest side an icon is drawn down to. */
const EDGE = 256;
/**
 * The most an icon's picture holds as it goes up. It goes whole, in one `picture.upload`, so it is held to what one
 * message may carry through a pill.link relay beside the rest of the line (`RELAY_CHUNK_BYTES`), whatever the line
 * now: larger, the relay would close the line (4029). The hub keeps up to 1 MiB; a 256px icon is far under either.
 */
export const ICON_MOST = 512 * 1024;

/** Said when a picture cannot be made small enough to go up as an icon. */
export const ICON_TOO_LARGE = "That picture is too large for an icon. Choose one under 512 KB.";

/**
 * A chosen icon, as `picture.upload` takes it: drawn down to 256px on its longest side (WebP where the browser writes
 * it, else PNG, transparency kept) when that is smaller; else the file as it is. A GIF goes as it is (it may move)
 * when it is at most `ICON_MOST`, else drawn down too (its first frame). Its type is what its bytes say. One that is
 * still over `ICON_MOST` fails with `ICON_TOO_LARGE`, before anything is sent.
 */
export async function prepareIconUpload(file: File): Promise<{ data: string; mediaType: string }> {
  const gif = file.type === "image/gif";
  if ((gif && file.size > ICON_MOST) || (!gif && file.size > SMALL)) {
    try {
      const smaller = await shrink(file);
      if (smaller && smaller.size < file.size && smaller.size <= ICON_MOST) {
        const data = await base64Of(smaller);
        return { data, mediaType: detectPictureMediaType(data) ?? smaller.type };
      }
    } catch {
      // Drawn or not, the file itself still goes, if it is small enough.
    }
  }
  if (file.size > ICON_MOST) throw new Error(ICON_TOO_LARGE);
  const data = await base64Of(file);
  return { data, mediaType: detectPictureMediaType(data) ?? (file.type || "image/png") };
}

async function shrink(file: File): Promise<Blob | null> {
  const picture = await decode(file);
  try {
    const { width: w, height: h } = picture;
    if (!w || !h) return null;
    const scale = Math.min(1, EDGE / Math.max(w, h));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(picture.source, 0, 0, canvas.width, canvas.height);
    const blob = (type: string, quality?: number) => new Promise<Blob | null>((done) => canvas.toBlob(done, type, quality));
    const webp = await blob("image/webp", 0.9);
    // A browser that writes no WebP (Safari) gives a PNG instead: that one will do.
    if (webp?.type === "image/webp" || webp?.type === "image/png") return webp;
    const png = await blob("image/png");
    return png?.type === "image/png" ? png : null;
  } finally {
    picture.close();
  }
}

async function decode(file: File): Promise<{ source: CanvasImageSource; width: number; height: number; close: () => void }> {
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(file);
    return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => {} };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** The side an assistant's picture is drawn down to: every channel that takes a profile photo takes this. */
export const AVATAR_EDGE = 512;
/** The JPEG qualities an assistant's picture is tried at in turn, until it is at most `ICON_MOST`. */
const AVATAR_QUALITIES = [0.9, 0.82, 0.72, 0.6] as const;
/** Said when a chosen picture cannot be read as a picture at all. */
export const AVATAR_UNREADABLE = "That file isn't a picture we can use. Choose a PNG, JPEG, GIF or WebP.";
/** Said when an assistant's picture cannot be made small enough to go up. */
export const AVATAR_TOO_LARGE = "That picture is too large. Choose a smaller one.";

/**
 * A chosen assistant picture, as `picture.upload` takes it: always a square JPEG, so every channel that sets a
 * profile photo takes it as it is (Telegram takes JPEG alone). The middle square of the picture (its shorter side),
 * drawn down to at most `AVATAR_EDGE`, on white, so a transparent PNG or WebP never turns black; written at the first
 * quality in `AVATAR_QUALITIES` that is at most `ICON_MOST`, the most one message carries through a pill.link relay.
 * One that cannot be decoded fails with `AVATAR_UNREADABLE`, one still too large with `AVATAR_TOO_LARGE`, before
 * anything is sent.
 */
export async function prepareAvatarUpload(file: File): Promise<{ data: string; mediaType: string }> {
  let picture: Awaited<ReturnType<typeof decode>>;
  try {
    picture = await decode(file);
  } catch {
    throw new Error(AVATAR_UNREADABLE);
  }
  let out: Blob | null = null;
  try {
    const { width: w, height: h } = picture;
    if (!w || !h) throw new Error(AVATAR_UNREADABLE);
    const side = Math.min(w, h);
    const edge = Math.max(1, Math.min(AVATAR_EDGE, side));
    const canvas = document.createElement("canvas");
    canvas.width = edge;
    canvas.height = edge;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error(AVATAR_UNREADABLE);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, edge, edge);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(picture.source, Math.round((w - side) / 2), Math.round((h - side) / 2), side, side, 0, 0, edge, edge);
    for (const q of AVATAR_QUALITIES) {
      const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", q));
      if (!blob || blob.type !== "image/jpeg") throw new Error(AVATAR_UNREADABLE);
      out = blob;
      if (blob.size <= ICON_MOST) break;
    }
  } finally {
    picture.close();
  }
  if (!out || out.size > ICON_MOST) throw new Error(AVATAR_TOO_LARGE);
  const data = await base64Of(out);
  if (detectPictureMediaType(data) !== "image/jpeg") throw new Error(AVATAR_UNREADABLE);
  return { data, mediaType: "image/jpeg" };
}
