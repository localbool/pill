// Pill Pal pictures for the avatars, loaded only when an avatar first shows (its own chunk, with
// three): one shared renderer however many avatars the page holds, one picture drawn at a time
// between frames, and a bounded cache of the pictures as blob URLs keyed by everything that
// changes a pixel. A picture still on screen is never evicted; an evicted one is revoked.
//
// No WebGL2, a renderer that fails, or a context the browser takes back: the avatar keeps its
// capsule. A lost context is rebuilt once on the next picture; a second loss before a good picture
// stops trying.

import { createEngine } from "./engine.js";
import type { Engine } from "./engine.js";
import { palTraits } from "./traits";
import type { PalKey } from "./traits";
import { cutFor, yawOf } from "./cut";
import type { Facing } from "./cut";

export interface SnapRequest extends PalKey {
  /** The pal's height, in CSS pixels (its width follows from its cut). */
  size: number;
  /** The screen's pixel ratio. */
  dpr: number;
  theme: "dark" | "light";
  /** A brighter halo: the agent is running a turn. */
  live?: boolean;
  /** Which way it turns (front by default), or an exact yaw. */
  facing?: Facing;
  yaw?: number;
  /** Stands on a 2D UI edge (the Desk, an ask, a plinth card): a tight contact shadow. Off for a pal standing in the open. */
  edge?: boolean;
}

interface Entry {
  url: string | null;
  done: boolean;
  refs: number;
  used: number;
  wait: Promise<string | null>;
  settle: (u: string | null) => void;
  /** Drawn ahead of need (`prefetch`): drawn though nobody holds it yet. */
  ahead: boolean;
  /** The avatars that want it drawn ahead (each with its own `Twin`): let go before its draw only once the last has gone. */
  aheadHolders: number;
  /** Its draw, while it waits in a queue: moved to the front lane once asked for, or dropped unasked. */
  job?: Job;
}

interface Job {
  key: string;
  entry: Entry;
  run: () => Promise<void>;
}

const MAX = 120;
// Nothing drawn for this long: the renderer and its WebGL context are given back. A page then holds no
// context while it only shows pictures (a GPU's memory, and on software WebGL every frame of the page,
// pay for a live one); the next new picture makes a fresh renderer.
const RETIRE_MS = 4000;
const cache = new Map<string, Entry>();
// Pictures asked for, drawn in turn.
const queue: Job[] = [];
// Pictures drawn ahead of need (`prefetch`): only while no picture asked for waits, and once the page is still.
const later: Job[] = [];
// The reader's last wheel, press, drag, key or touch, and the last picture asked for drawn. A picture drawn ahead waits until
// both are a moment past: on a software renderer its drawing would take the frames the reader's scroll needs, and the
// main thread a picture just drawn needs to be shown. A drag goes on counting while it lasts: a button held down counts
// as input the whole time it is down (a scrollbar's thumb dragged, whose moves the browser keeps to the scrollbar and
// never sends the page; a middle-button autoscroll; a selection dragged), as does a touch moving (dragged or flung). The
// press ends with its button let go, cancelled, seen up on the next move, or the window losing focus. A pointer merely
// passing over counts for nothing. The reader's own input only, never a `scroll` event: the page scrolls itself every
// frame as a thread opens or follows a reply streaming in, and counted, it would never be still (the pictures drawn
// ahead let go, and a turn's start drawing its glow on a fresh renderer after all).
const QUIET_MS = 800;
let input = -Infinity;
// The pointers with a button down, by `pointerId` (two fingers, a pen and a mouse each their own).
const held = new Set<number>();
let drew = -Infinity;
// The last picture drawn, asked for or ahead: the renderer is given back RETIRE_MS after it.
let last = -Infinity;
const hidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";
// Ends the wait for a still page at once: a picture asked for, the page hidden, a picture drawn ahead dropped.
let wake: (() => void) | null = null;
const rouse = () => {
  const w = wake;
  wake = null;
  w?.();
};
if (typeof addEventListener === "function") {
  const seen = () => (input = performance.now());
  const opts = { capture: true, passive: true };
  for (const type of ["wheel", "keydown", "touchstart", "touchmove"]) addEventListener(type, seen, opts);
  addEventListener("pointerdown", (e: Event) => {
    held.add((e as PointerEvent).pointerId);
    seen();
  }, opts);
  const up = (e: Event) => {
    held.delete((e as PointerEvent).pointerId);
    seen();
  };
  addEventListener("pointerup", up, opts);
  addEventListener("pointercancel", up, opts);
  addEventListener("pointermove", (e: Event) => {
    if ((e as PointerEvent).buttons) seen();
    // Its button let go where the page never heard (outside the window, a dialog in between): up after all.
    else if (held.has((e as PointerEvent).pointerId)) up(e);
  }, opts);
  // The window's own blur only (not capturing: an element's blur, as a press moves focus, never reaches here).
  addEventListener("blur", () => {
    held.clear();
    seen();
  });
  addEventListener("visibilitychange", () => hidden() && rouse());
}
/**
 * Waits until a picture drawn ahead may be drawn: `go`. A picture asked for comes first (`asked`). With the page
 * hidden, nothing left to draw ahead, or no still moment within RETIRE_MS (a reader scrolling, a thread streaming and
 * following its end the whole while), the pictures drawn ahead are let go (`drop`), and the renderer with them: it is
 * never held for them past what the page would keep it for anyway.
 */
const quiet = async (): Promise<"go" | "asked" | "drop"> => {
  const since = Math.max(last, performance.now() - RETIRE_MS);
  for (;;) {
    if (queue.length) return "asked";
    if (hidden() || !later.length) return "drop";
    const now = performance.now();
    // A button held down is input going on now: still once it is let go.
    const ms = held.size ? QUIET_MS : QUIET_MS - (now - Math.max(input, drew));
    if (ms <= 0) return "go";
    const cap = RETIRE_MS - (now - since);
    if (cap <= 0) return "drop";
    await new Promise<void>((done) => {
      const t = setTimeout(() => {
        wake = null;
        done();
      }, Math.min(ms, cap));
      wake = () => {
        clearTimeout(t);
        done();
      };
    });
  }
};
let engine: Engine | null = null;
let unavailable = false;
let losses = 0;
let engines = 0;
let rendered = 0;
let failures = 0;
let pumping = false;
let tick = 0;
let retire: ReturnType<typeof setTimeout> | undefined;

/** The cut for a pal this tall (cut.ts): Window A or B, the halo, the small cut, and the stage's aspect. */
export function cutForHeight(height: number, harness = true): { win: "A" | "B"; halo: boolean; smallCut: boolean; capsule: boolean; aspect: number } {
  const c = cutFor(height, harness);
  return { win: c.win, halo: c.halo, smallCut: c.small, capsule: c.capsule, aspect: c.aspect };
}

/** Everything that changes a pixel: the bot, its harness, theme, device size, glow, cut, turn and shadow. */
function plan(r: SnapRequest) {
  const t = palTraits(r);
  const dpr = Math.min(3, Math.max(1, r.dpr || 1));
  // The cut follows the CSS height, not the device pixels: 40px at 2.4x and 48px at 2x are both 96 device
  // pixels tall, drawn differently.
  const c = cutForHeight(r.size, !!t.harness);
  const pxH = Math.round(r.size * dpr);
  const pxW = Math.max(1, Math.round(r.size * c.aspect * dpr));
  const yaw = Math.round(yawOf(r.facing, r.yaw) * 100) / 100;
  const edge = !!r.edge;
  return { t, c, pxW, pxH, yaw, edge };
}

export function snapKey(r: SnapRequest): string {
  const { t, c, pxW, pxH, yaw, edge } = plan(r);
  return [t.code, t.harness ?? "-", r.theme, pxW, pxH, r.live ? 1 : 0, c.halo ? 1 : 0, c.smallCut ? 1 : 0, yaw, edge ? 1 : 0].join("|");
}

function getEngine(): Engine | null {
  if (unavailable) return null;
  if (engine && !engine.lost) return engine;
  if (engine) {
    engine.dispose();
    engine = null;
  }
  engine = createEngine({
    onLost: () => {
      losses++;
      if (losses > 1) unavailable = true;
    },
  });
  if (engine) engines++;
  else unavailable = true;
  return engine;
}

// Between frames: a picture never lands in the middle of one, so scrolling and opening stay smooth.
const idle = (): Promise<void> =>
  new Promise((r) => {
    const ric = (globalThis as { requestIdleCallback?: (cb: () => void, o: { timeout: number }) => number }).requestIdleCallback;
    if (ric && document.visibilityState === "visible") ric(() => r(), { timeout: 120 });
    else setTimeout(r, 16);
  });

function retireLater(ms = RETIRE_MS): void {
  clearTimeout(retire);
  retire = setTimeout(() => {
    if (queue.length || later.length || pumping || !engine) return;
    engine.dispose();
    engine = null;
  }, ms);
}

async function pump(): Promise<void> {
  if (pumping) return;
  pumping = true;
  clearTimeout(retire);
  try {
    while (queue.length || later.length) {
      if (!queue.length) {
        const now = await quiet();
        if (now === "drop") {
          dropAhead();
          continue;
        }
        if (now === "asked") continue;
      }
      await idle();
      const asked = queue.shift();
      if (asked) {
        await asked.run();
        drew = performance.now();
      } else await later.shift()?.run();
      last = performance.now();
    }
  } finally {
    pumping = false;
    // Given back RETIRE_MS after the last picture drawn, however long pictures drawn ahead were waited for.
    retireLater(Math.max(0, RETIRE_MS - (performance.now() - last)));
  }
}

function evict(): void {
  if (cache.size <= MAX) return;
  const old = [...cache.entries()].filter(([, e]) => e.refs <= 0 && e.done).sort((a, b) => a[1].used - b[1].used);
  for (const [k, e] of old) {
    if (cache.size <= MAX) break;
    if (e.url) URL.revokeObjectURL(e.url);
    cache.delete(k);
  }
}

/** Lets a picture drawn ahead go before its draw starts: out of its queue and the cache, settled with no picture. */
function unqueue(job: Job): void {
  const { entry, key } = job;
  entry.job = undefined;
  entry.done = true;
  if (cache.get(key) === entry) cache.delete(key);
  entry.settle(null);
}

/** Every picture drawn ahead not yet started and held by nobody: let go (the page hidden, or never still). */
function dropAhead(): void {
  for (const job of later.splice(0)) {
    if (job.entry.refs > 0) queue.push(job);
    else unqueue(job);
  }
}

/** Puts a picture in the cache, drawn in its turn: now (`queue`) or once nothing asked for waits (`later`). */
function draw(r: SnapRequest, key: string, refs: number, to: Job[]): Entry {
  const { t, c, pxW, pxH, yaw, edge } = plan(r);
  let settle!: (u: string | null) => void;
  const wait = new Promise<string | null>((res) => (settle = res));
  const entry: Entry = { url: null, done: false, refs, used: ++tick, wait, settle, ahead: refs === 0, aheadHolders: 0 };
  cache.set(key, entry);
  const job: Job = { key, entry, run: async () => {
    entry.job = undefined;
    let url: string | null = null;
    try {
      // Nobody is waiting any more (scrolled away, closed), and it was not drawn ahead: not drawn, and drawn again if
      // asked. Drawn ahead and asked for by nobody, with the renderer given back or its context lost while it waited:
      // not drawn either, as a renderer made for it alone would cost the very compile it saves.
      if (entry.refs > 0 || (entry.ahead && engine && !engine.lost)) {
        const e = getEngine();
        if (e) {
          url = URL.createObjectURL(await e.render({ combo: t.combo, harness: t.harness, theme: r.theme, w: pxW, h: pxH, halo: c.halo, small: c.smallCut, badge: 1.3, live: !!r.live, yaw, edge }));
          rendered++;
          // A good picture: earlier slips (a lost context, a failed draw) no longer count towards giving up.
          failures = 0;
          losses = 0;
        }
      }
    } catch {
      failures++;
      if (failures > 3) unavailable = true;
    } finally {
      // Whatever happened, the entry settles and the queue moves on.
      entry.url = url;
      entry.done = true;
      if (!url && cache.get(key) === entry) cache.delete(key);
      settle(url);
      evict();
    }
  } };
  entry.job = job;
  to.push(job);
  // A picture asked for never waits on the still moment pictures drawn ahead wait for.
  if (to === queue) rouse();
  void pump();
  return entry;
}

/** The picture for an avatar (null: keep the capsule). Every acquire is paired with a release. */
export function acquire(r: SnapRequest): { key: string; url: Promise<string | null> } {
  const key = snapKey(r);
  const hit = cache.get(key);
  if (hit) {
    hit.refs++;
    hit.used = ++tick;
    // Asked for while still waiting to be drawn ahead (a turn that starts before its glowing picture was drawn): drawn
    // now, in the front lane, ahead of every other picture drawn ahead.
    const job = hit.job;
    const at = job && hit.ahead ? later.indexOf(job) : -1;
    if (job && at >= 0) {
      hit.ahead = false;
      later.splice(at, 1);
      queue.push(job);
      rouse();
      void pump();
    }
    return { key, url: hit.wait };
  }
  // Under 28px there is no figure: the capsule stays, and nothing is drawn.
  if (plan(r).c.capsule) return { key, url: Promise.resolve(null) };
  return { key, url: draw(r, key, 1, queue).wait };
}

/** One avatar's want of a picture drawn ahead (`prefetch`), given back with `cancelPrefetch`. */
export interface Twin {
  readonly key: string;
}
// Each twin handed out, to the entry it was handed out for: a twin kept past its entry (drawn, let go, evicted, then
// drawn ahead again for another avatar under the same key) names the old entry, and never lets the new one go.
const twins = new WeakMap<Twin, Entry>();
/** The entry still waiting to be drawn ahead, not yet started, a draw another avatar may share. */
const waitingAhead = (e: Entry | undefined): e is Entry => !!e && !!e.job && e.ahead && !e.done && later.includes(e.job);
const twin = (key: string, e: Entry): Twin => {
  const t: Twin = Object.freeze({ key });
  e.aheadHolders++;
  twins.set(t, e);
  return t;
};

/**
 * A picture the avatar will likely ask for next (its glow as a turn starts or ends) drawn ahead, while the renderer is
 * still up from the pictures just drawn: asked for then, it is in the cache, and no turn's start waits on a fresh
 * WebGL context, its studio lighting and every program compiled again on the page's main thread (hundreds of
 * milliseconds on a software renderer). Drawn only once nothing asked for waits; held by nobody, so the cache may let
 * it go like any picture off screen. The renderer already given back (a picture from the cache, drawn long ago), or
 * its context lost (when asked, or later while it waits): nothing is drawn ahead, as a renderer made for it alone would
 * cost the very compile it saves.
 * Another avatar's twin of the same picture, still waiting: shared, each avatar with its own `Twin`.
 */
export function prefetch(r: SnapRequest): Twin | null {
  // A hidden page draws nothing ahead: nobody would see it, and it would hold the renderer.
  if (unavailable || hidden()) return null;
  const key = snapKey(r);
  const hit = cache.get(key);
  if (waitingAhead(hit)) return twin(key, hit);
  if (hit || plan(r).c.capsule || !engine || engine.lost) return null;
  return twin(key, draw(r, key, 0, later));
}

/**
 * An avatar that wanted a picture drawn ahead went: once every avatar that wanted it has gone, before its draw started
 * and with nobody asking for it, it is let go. A twin given back twice, or kept past its entry, does nothing.
 */
export function cancelPrefetch(t: Twin): void {
  const e = twins.get(t);
  if (!e) return;
  twins.delete(t);
  e.aheadHolders = Math.max(0, e.aheadHolders - 1);
  if (e.aheadHolders > 0 || !waitingAhead(e) || e.refs > 0 || cache.get(t.key) !== e) return;
  const job = e.job!;
  later.splice(later.indexOf(job), 1);
  unqueue(job);
  // Nothing left to draw ahead: the wait for a still page ends.
  if (!later.length) rouse();
}

export function release(key: string): void {
  const e = cache.get(key);
  if (!e) return;
  e.refs = Math.max(0, e.refs - 1);
  evict();
}

/** How the pictures stand (the tests read it). */
export function stats() {
  return { engines, live: engine && !engine.lost ? 1 : 0, unavailable, losses, rendered, failures, cached: cache.size, queued: queue.length + later.length, gpu: engine && !engine.lost ? engine.info() : null };
}

if ((globalThis as { __PILL_TEST__?: boolean }).__PILL_TEST__) (globalThis as { __pillPal?: unknown }).__pillPal = { stats, snapKey, cutForHeight, palTraits, acquire, release, prefetch, cancelPrefetch };
