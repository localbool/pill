// Reloading into the app the hub serves now, cleanly, and by itself only when that is safe.
//
// A page kept open a long time (a home-screen app on iOS, a tab left in the background) can miss the moment its hub
// updates: its line was asleep, so it never saw the hub say it was updating (`Updating.tsx`). When it comes back to
// the front after a while away and the hub welcomes it serving another app (`status.updateAvailable`), it reloads by
// itself, unless something would be lost or interrupted (`autoReloadHold`): words typed and not kept, a hold
// (`unsaved.ts`: an upload under way, a hub move), a recording, a window open over the page, a field with the focus,
// commands still unanswered, or no line. Then "Update ready" (`Update.tsx`) waits for the person, as it does for an
// update met with the page in front. Before it reloads, the page's own address is asked (`probeHub`): a reload that
// would land on an error page, or on an app other than the one offered, is not made.
//
// A guard kept for the tab's session stops a loop: one reload by itself per version a minute, and none at all into a
// version this tab already reloaded into and is still offered (the reload did not take: the page that came back is
// not the one the hub names).
//
// The reload itself (`freshReload`), whoever asks for it: a service worker left from an earlier build (the app has
// none now) is let go first, with the caches it kept, so the page comes back from the hub and not from one.

/** The last reload this tab made by itself, for which version and when: `{ "target": "1.2.0", "at": 1765400000000 }`. */
export const AUTO_RELOAD_KEY = "pill.update-reload";
/** At most one reload by itself per version in this long. */
export const AUTO_RELOAD_MS = 60_000;
/** How long after the page comes back to the front a welcome naming another app still counts as met on coming back. */
export const RESUME_MS = 30_000;
/** The least time away for a page shown again to count as coming back idle: a quick return is the person mid-task. */
export const MIN_AWAY_MS = 60_000;
/** The longest the page's own address is waited on before a reload by itself. */
export const PROBE_MS = 3_000;

type Store = Pick<Storage, "getItem" | "setItem">;

/** The page as an update is met, as `autoReloadHold` reads it. */
export interface Moment {
  /** The app version the hub serves now. */
  target: string;
  now: number;
  /** When this page loaded (`performance.timeOrigin`): a guard written before it was written by the page before. */
  loadedAt: number;
  /** A reload would lose something (`unsaved()`: typed words not kept, a hold such as an upload under way). */
  unsaved: boolean;
  /** A recording is under way (dictation). */
  recording: boolean;
  /** A window is open over the page (a dialog, a sheet, a confirmation). */
  modal: boolean;
  /** A field the person types into has the focus (a reload takes the keyboard, and words an input method holds). */
  editing: boolean;
  /** Commands sent and not yet answered. */
  waiting: number;
  /** The line to the hub is open, and the device has a network. */
  reachable: boolean;
}

/** Why the page does not reload by itself now ("Update ready" offers it instead), or null when it may. */
export type Hold = "unreachable" | "waiting" | "unsaved" | "recording" | "modal" | "editing" | "stuck" | "looped";

/** The last reload this tab made by itself, or null (none, or a record that does not read). */
export function lastAutoReload(store: Store | null): { target: string; at: number } | null {
  if (!store) return null;
  try {
    const v = JSON.parse(store.getItem(AUTO_RELOAD_KEY) ?? "null") as { target?: unknown; at?: unknown } | null;
    if (v && typeof v.target === "string" && typeof v.at === "number" && Number.isFinite(v.at)) return { target: v.target, at: v.at };
  } catch {
    // Not ours, or torn: as if none.
  }
  return null;
}

/**
 * Said just before a reload by itself into `target`: true once the guard is kept. False when storage refuses it
 * (private mode, full): with no guard to stop a loop, the page does not reload by itself.
 */
export function markAutoReload(target: string, now: number, store: Store | null): boolean {
  if (!store) return false;
  try {
    store.setItem(AUTO_RELOAD_KEY, JSON.stringify({ target, at: now }));
  } catch {
    return false;
  }
  const kept = lastAutoReload(store);
  return kept?.target === target && kept.at === now;
}

/**
 * Whether the page may reload by itself into `m.target` now: null when it may, else why not. `guard: false` (the
 * hub's own update, `Updating.tsx`) reads what is on the page alone, not the tab's guard.
 * - `stuck`: this tab reloaded by itself into this version before this page loaded, and is offered it still: that
 *   reload did not take, and another would not either (for the rest of the tab's session).
 * - `looped`: a reload into this version within `AUTO_RELOAD_MS` of the last from this page, or a clock gone back
 *   past it; and a tab with no storage to keep the guard in.
 */
export function autoReloadHold(m: Moment, store: Store | null, { guard = true }: { guard?: boolean } = {}): Hold | null {
  if (!m.reachable) return "unreachable";
  if (m.waiting > 0) return "waiting";
  if (m.unsaved) return "unsaved";
  if (m.recording) return "recording";
  if (m.modal) return "modal";
  if (m.editing) return "editing";
  if (!guard) return null;
  if (!store) return "looped";
  const last = lastAutoReload(store);
  if (!last || last.target !== m.target) return null;
  if (last.at <= m.loadedAt) return "stuck";
  if (m.now < last.at || m.now - last.at < AUTO_RELOAD_MS) return "looped";
  return null;
}

/** What the page's own address says before a reload by itself: it answers, and with the app offered (`probeHub`). */
export type Probe = "ok" | "unreachable" | "other-app";

/**
 * Asks `url` (the page's own `/healthz`) once, never from a cache, waiting at most `ms`: `ok` when it answers 2xx and
 * does not say it is unhealthy, and the app it says it serves (`app_version`, when it says one) is `target`. A host
 * that serves the app alone (app.pill.link) answers its page there, which is no JSON: reachable, and no app named.
 */
export async function probeHub(url: string, target: string, fetcher: typeof fetch = fetch, ms = PROBE_MS): Promise<Probe> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), ms);
  try {
    const res = await fetcher(url, { cache: "no-store", credentials: "omit", signal: stop.signal });
    if (!res.ok) return "unreachable";
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (body && body.ok === false) return "unreachable";
    const said = body?.app_version;
    const app = typeof said === "string" ? said.trim() : "";
    return app && app !== target.trim() ? "other-app" : "ok";
  } catch {
    return "unreachable";
  } finally {
    clearTimeout(timer);
  }
}

type ScriptOf = { scriptURL?: string } | null | undefined;
type Registration = { unregister(): Promise<boolean>; active?: ScriptOf; waiting?: ScriptOf; installing?: ScriptOf };

/**
 * The app's own media stream worker (`files/relayStream.ts` `STREAM_WORKER`): kept by a reload. It caches nothing and
 * serves no page (it answers `/__pill_stream/` alone), so it can never answer the reload with a page it kept.
 */
export const KEPT_WORKER = "/pill-stream-sw.js";

/** Whether a registration is the app's own stream worker, by its script's path. */
export function isKeptWorker(r: Registration): boolean {
  for (const w of [r.active, r.waiting, r.installing]) {
    try {
      if (w?.scriptURL && new URL(w.scriptURL, "http://x").pathname === KEPT_WORKER) return true;
    } catch {
      // Not an address: not ours.
    }
  }
  return false;
}
type Workers = { getRegistrations?: () => Promise<readonly Registration[]> };
type Caches = { keys(): Promise<string[]>; delete(name: string): Promise<boolean> };

/** The longest the reload waits on letting a service worker go: a browser that does not answer never stops it. */
const LET_GO_MS = 1_500;

/**
 * Lets go of any service worker this origin still has, and then of the caches it kept; true when there was one. The
 * app registers one alone, its media stream worker (`KEPT_WORKER`), which is kept: any other, left from an earlier
 * build, could answer the reload with the page it kept.
 *
 * Every other registration on the origin goes, and every cache (the stream worker keeps none). Should the app ever
 * register another worker of its own (Web Push needs one on iOS), keep it here too (match its `scriptURL`), or every
 * reload silently turns its notifications off.
 */
export async function letGoOfWorkers(workers: Workers | undefined, caches: Caches | undefined): Promise<boolean> {
  try {
    const regs = ((await workers?.getRegistrations?.()) ?? []).filter((r) => !isKeptWorker(r));
    if (!regs.length) return false;
    await Promise.all(regs.map((r) => r.unregister().catch(() => false)));
    if (caches) await Promise.all((await caches.keys()).map((k) => caches.delete(k).catch(() => false)));
    return true;
  } catch {
    return false;
  }
}

/** This page's service workers and caches, or none: reading either throws where the page has no origin of its own. */
function own(): { workers: Workers | undefined; caches: Caches | undefined } {
  let workers: Workers | undefined;
  let caches: Caches | undefined;
  try {
    workers = typeof navigator === "undefined" ? undefined : (navigator.serviceWorker as Workers | undefined);
  } catch {
    workers = undefined;
  }
  try {
    caches = typeof globalThis.caches === "undefined" ? undefined : globalThis.caches;
  } catch {
    caches = undefined;
  }
  return { workers, caches };
}

/**
 * Reloads the page from the hub: any service worker let go of first (at most `LET_GO_MS`), then `reload()`, which with
 * the hub's `no-store` page fetches it again. The reload happens whatever letting go does. Whoever reloads into a
 * newer hub's app calls `stampReload()` before it (What's New).
 */
export async function freshReload(reload: () => void = () => location.reload(), from: () => { workers: Workers | undefined; caches: Caches | undefined } = own): Promise<void> {
  try {
    const { workers, caches } = from();
    await Promise.race([letGoOfWorkers(workers, caches), new Promise((r) => setTimeout(r, LET_GO_MS))]);
  } catch {
    // Nothing to let go of that can be reached: the reload goes ahead.
  } finally {
    reload();
  }
}
