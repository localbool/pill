// The palette's Recent (Wave N10): where the member goes and what they run from ⌘K, kept on this device alone, ranked
// by frecency (how often, weighted by how lately). Each visit adds one to a target's score; a score halves every
// seven days, so a place opened often last month falls behind one opened twice today. At most 60 targets are kept
// (the lowest scores dropped first), and a second visit to the same target within 15 seconds is the same visit (a
// reload, Back and Forward, a palette run that lands on a screen the screen's own effect records too).
//
// Kept per member (`frecencyStoreKey`): a device signed out and paired again as someone else never shows the last
// member's places, and signing out here wipes every member's (`clearAllFrecency`). Another tab's visits are read before
// each visit is kept and as they land (the `storage` event), so two tabs never write over each other. Pure apart from
// `loadFrecency`, `saveFrecency` and the page's copy, which read and write the browser's store behind a try (private
// mode, a full store, no store at all): Search's own file never names that store.

/** The device's own store's key: versioned, so a new shape starts afresh rather than misreading an old one. */
export const FRECENCY_KEY = "pill.search.frecency.v1";
/** The store's key for a member's entries: the bare key for none (no hub yet), else the member's own. */
export const frecencyStoreKey = (member: string | null | undefined): string => (typeof member === "string" && member ? `${FRECENCY_KEY}:${member}` : FRECENCY_KEY);
/** What every key of the palette's Recent starts with, of any version and any member: what signing out wipes. */
export const FRECENCY_PREFIX = "pill.search.frecency.";

/** A score halves every seven days. */
export const HALF_LIFE_MS = 7 * 24 * 60 * 60 * 1000;
/** The most targets kept. */
export const FRECENCY_CAP = 60;
/**
 * However high older scores run, the places visited most lately are kept (the target just visited and the 11 before
 * it): new work opened a few times this week is never pushed out by 60 places visited more often last month.
 */
export const FRECENCY_RECENT = 12;
/** A second visit to the same target this soon after the last is the same visit. */
export const DEDUPE_MS = 15_000;

/** What a Recent row opens: a thread, an outcome, a View, a screen by its kind, or a palette command. */
export type FrecencyKind = "thread" | "outcome" | "view" | "screen" | "command";

export interface FrecencyTarget {
  kind: FrecencyKind;
  /** A thread's, outcome's or View's id, a screen's kind, a command's id. */
  id: string;
  /** The place it is in: a project's id, or null for Home (or a command, which is in none). */
  project: string | null;
  /** Its name when last seen: a row draws the live name where it has one, this where it has not. */
  title?: string;
}

export interface FrecencyEntry extends FrecencyTarget {
  /** The score as it stood at `at`. */
  score: number;
  /** When it was last visited (ms). */
  at: number;
}

/** One key per target: its kind, its place and its id. */
export const frecencyKey = (t: Pick<FrecencyTarget, "kind" | "id" | "project">): string => `${t.kind}:${t.project ?? ""}:${t.id}`;

/** A score as it stands at `now`: halved for each `HALF_LIFE_MS` since `at`. */
export function decayed(score: number, at: number, now: number): number {
  const age = Math.max(0, now - at);
  return score * Math.pow(0.5, age / HALF_LIFE_MS);
}

const KINDS: ReadonlySet<string> = new Set(["thread", "outcome", "view", "screen", "command"]);

/** Whether a stored value is an entry this version reads: anything else is dropped, never misread. */
function isEntry(v: unknown): v is FrecencyEntry {
  if (!v || typeof v !== "object") return false;
  const e = v as Record<string, unknown>;
  return (
    typeof e.kind === "string" &&
    KINDS.has(e.kind) &&
    typeof e.id === "string" &&
    e.id !== "" &&
    (e.project === null || typeof e.project === "string") &&
    (e.title === undefined || typeof e.title === "string") &&
    typeof e.score === "number" &&
    Number.isFinite(e.score) &&
    e.score > 0 &&
    typeof e.at === "number" &&
    Number.isFinite(e.at)
  );
}

/** The entries a stored text holds: none for nothing, broken text or another shape. */
export function parseFrecency(text: string | null | undefined): FrecencyEntry[] {
  if (!text) return [];
  try {
    const v = JSON.parse(text) as unknown;
    const list = Array.isArray(v) ? v : v && typeof v === "object" && Array.isArray((v as { entries?: unknown }).entries) ? (v as { entries: unknown[] }).entries : [];
    const seen = new Set<string>();
    const out: FrecencyEntry[] = [];
    for (const e of list) {
      if (!isEntry(e)) continue;
      const k = frecencyKey(e);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ kind: e.kind, id: e.id, project: e.project, ...(e.title ? { title: e.title } : {}), score: e.score, at: e.at });
    }
    return out;
  } catch {
    return [];
  }
}

/** Entries cut to the `FRECENCY_CAP` highest scores at `now`. */
export function capped(entries: readonly FrecencyEntry[], now: number, cap = FRECENCY_CAP): FrecencyEntry[] {
  if (entries.length <= cap) return [...entries];
  return [...entries].sort((a, b) => decayed(b.score, b.at, now) - decayed(a.score, a.at, now) || b.at - a.at).slice(0, cap);
}

/**
 * The entries after a visit to `t` at `now`: its score decayed to now plus one, or the same entry with its name brought
 * up to date when it was visited within `DEDUPE_MS`. Cut to `FRECENCY_CAP`: the target just visited and the
 * `FRECENCY_RECENT - 1` visited before it always kept, the rest by score (so new places opened in turn are never
 * locked out by older ones with higher scores).
 */
export function bump(entries: readonly FrecencyEntry[], t: FrecencyTarget, now: number): FrecencyEntry[] {
  const k = frecencyKey(t);
  const was = entries.find((e) => frecencyKey(e) === k);
  const rest = entries.filter((e) => e !== was);
  const title = t.title || was?.title;
  const next: FrecencyEntry = was && now - was.at < DEDUPE_MS
    ? { ...was, ...(title ? { title } : {}) }
    : { kind: t.kind, id: t.id, project: t.project, ...(title ? { title } : {}), score: (was ? decayed(was.score, was.at, now) : 0) + 1, at: now };
  const byAt = [...rest].sort((a, b) => b.at - a.at);
  const recent = byAt.slice(0, FRECENCY_RECENT - 1);
  const older = byAt.slice(FRECENCY_RECENT - 1);
  return [next, ...recent, ...capped(older, now, FRECENCY_CAP - 1 - recent.length)];
}

/** Entries without `t` (a thread settled for good, a View deleted). */
export function forget(entries: readonly FrecencyEntry[], t: Pick<FrecencyTarget, "kind" | "id" | "project">): FrecencyEntry[] {
  const k = frecencyKey(t);
  return entries.filter((e) => frecencyKey(e) !== k);
}

/**
 * The entries in rank order at `now`: highest decayed score first, the latest visit breaking a tie. `keep` leaves out
 * those it refuses (the screen shown now, commands for Recent); `limit` the most listed.
 */
export function ranked(entries: readonly FrecencyEntry[], now: number, opts: { keep?: (e: FrecencyEntry) => boolean; limit?: number } = {}): FrecencyEntry[] {
  const out = entries
    .filter((e) => !opts.keep || opts.keep(e))
    .map((e) => ({ e, s: decayed(e.score, e.at, now) }))
    .sort((a, b) => b.s - a.s || b.e.at - a.e.at)
    .map((x) => x.e);
  return opts.limit === undefined ? out : out.slice(0, Math.max(0, opts.limit));
}

/** Each command's decayed score at `now`, by its id: what orders the palette's empty-open Actions. */
export function commandScores(entries: readonly FrecencyEntry[], now: number): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of entries) if (e.kind === "command") out.set(e.id, decayed(e.score, e.at, now));
  return out;
}

/** A store the frecency is read from and written to: the browser's own, or a test's. */
export interface FrecencyStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  /** What a wipe needs besides (`clearAllFrecency`): the browser's store has all three. */
  removeItem?(key: string): void;
  key?(index: number): string | null;
  readonly length?: number;
}

/** The browser's own store, where there is one and it can be reached. */
function browserStore(): FrecencyStore | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** Where a read or a write goes: whose entries (`member`), and which store (the browser's when left out). */
export interface FrecencyAt {
  member?: string | null;
  store?: FrecencyStore | null;
}
const storeOf = (at: FrecencyAt): FrecencyStore | null => (at.store === undefined ? browserStore() : at.store);

/** The member's entries kept on this device: none where the store cannot be read. */
export function loadFrecency(at: FrecencyAt = {}): FrecencyEntry[] {
  const store = storeOf(at);
  if (!store) return [];
  try {
    return parseFrecency(store.getItem(frecencyStoreKey(at.member)));
  } catch {
    return [];
  }
}

/** Keeps the member's entries on this device: a refused write (private mode, a full store) keeps them for this page only. */
export function saveFrecency(entries: readonly FrecencyEntry[], at: FrecencyAt = {}): void {
  const store = storeOf(at);
  if (!store) return;
  try {
    store.setItem(frecencyStoreKey(at.member), JSON.stringify(entries));
  } catch {
    // Not kept past this page.
  }
}

/**
 * This page's copy of one member's entries: read once, written through on each change, read again for another member
 * or once another tab changed them (`storage`).
 */
let held: { key: string; entries: FrecencyEntry[] } | null = null;
const listeners = new Set<() => void>();
const notify = () => {
  for (const f of listeners) f();
};

/** Another tab kept a visit, pruned or wiped: this page's copy is read again, and whoever listens is told. */
function onStorage(e: StorageEvent): void {
  if (e.key !== null && !e.key.startsWith(FRECENCY_KEY)) return;
  held = null;
  notify();
}
let hearing = false;
/** The `storage` event heard while anyone listens, and only then. */
function hearOtherTabs(on: boolean): void {
  if (on === hearing || typeof window === "undefined" || typeof window.addEventListener !== "function") return;
  hearing = on;
  if (on) window.addEventListener("storage", onStorage);
  else window.removeEventListener("storage", onStorage);
}

/**
 * The member's entries as the store holds them now, read again just before a change (another tab may have kept a visit
 * since): this page's copy where the store cannot be read, or holds none while this page kept some it could not write.
 */
function latest(at: FrecencyAt): FrecencyEntry[] {
  const key = frecencyStoreKey(at.member);
  const store = storeOf(at);
  let text: string | null = null;
  try {
    text = store ? store.getItem(key) : null;
  } catch {
    text = null;
  }
  if (text !== null) return parseFrecency(text);
  return held?.key === key ? held.entries : [];
}

/** Keeps `entries` as the member's, on the page and in the store, and tells whoever listens. */
function keep(entries: FrecencyEntry[], at: FrecencyAt): void {
  held = { key: frecencyStoreKey(at.member), entries };
  saveFrecency(entries, at);
  notify();
}

/** The member's entries as this page holds them. */
export function frecencyEntries(at: FrecencyAt = {}): FrecencyEntry[] {
  const key = frecencyStoreKey(at.member);
  if (held?.key !== key) held = { key, entries: loadFrecency(at) };
  return held.entries;
}

/**
 * Records the member's visit to `t` at `now` over what the store holds now (another tab's visits kept since are kept
 * too), keeps it, and tells whoever listens (the palette's Recent).
 */
export function recordVisit(t: FrecencyTarget, at: FrecencyAt & { now?: number } = {}): void {
  if (!t.id) return;
  keep(bump(latest(at), t, at.now ?? Date.now()), at);
}

/** Forgets one target of the member's (a thread removed, an outcome deleted, a View archived): nothing when not kept. */
export function forgetVisit(t: Pick<FrecencyTarget, "kind" | "id" | "project">, at: FrecencyAt = {}): void {
  pruneFrecency((e) => frecencyKey(e) !== frecencyKey(t), at);
}

/**
 * Keeps only the member's entries `keepIt` keeps (the outcomes and Views still there, once their lists are read), over
 * what the store holds now. Says how many it dropped; with none dropped nothing is written or told.
 */
export function pruneFrecency(keepIt: (e: FrecencyEntry) => boolean, at: FrecencyAt = {}): number {
  const entries = latest(at);
  const kept = entries.filter((e) => keepIt(e));
  if (kept.length === entries.length) return 0;
  keep(kept, at);
  return entries.length - kept.length;
}

/**
 * Wipes the palette's Recent from this device (signed out here): every key it was ever kept under, of any version and
 * any member (`FRECENCY_PREFIX`), and this page's copy; whoever listens is told.
 */
export function clearAllFrecency(store: FrecencyStore | null = browserStore()): void {
  held = null;
  if (store) {
    const names: string[] = [];
    try {
      for (let i = 0; i < (store.length ?? 0); i++) {
        const k = store.key?.(i);
        if (k && k.startsWith(FRECENCY_PREFIX)) names.push(k);
      }
    } catch {
      // A store the page may not read keeps nothing to clear.
    }
    for (const k of names) {
      try {
        store.removeItem?.(k);
      } catch {
        // Blocked: the next sign-in reads per member anyway.
      }
    }
  }
  notify();
}

/** Calls `f` after each change (a visit, a prune, a wipe, another tab's); says how to stop. */
export function onFrecencyChange(f: () => void): () => void {
  listeners.add(f);
  hearOtherTabs(true);
  return () => {
    listeners.delete(f);
    if (listeners.size === 0) hearOtherTabs(false);
  };
}

/** Forgets this page's copy (a test's fresh start). */
export function resetFrecency(): void {
  held = null;
}
