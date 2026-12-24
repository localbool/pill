// A wheel over something inside a thread, a discussion, an ask, a notice or a wiki page (a wide table, a draft, a tool's
// output, a pinned file, an inline view) scrolls the pane it sits in whenever that is what the reader is doing: it never
// holds them at that box's edge, so they never have to move the mouse out around it to keep scrolling.
//
// Three cases the browser leaves to the box (CSS alone cannot say them):
// - A box that scrolls only sideways (a wide table, code), under a wheel going mostly down with a little sideways
//   noise (a trackpad's diagonal): the browser latches onto the box for the sideways part and the pane never moves. The
//   wheel's down part is handed to the pane.
// - A box that scrolls down itself, met while the reader is sweeping the pane with the wheel (a wheel moved the pane
//   less than `ACTIVE_MS` ago): the sweep goes on past it. Once the reader rests over it (`ACTIVE_MS` with no wheel on
//   the pane) or has pressed or focused in it, the wheel is the box's, as before.
// - A box at its end in the wheel's way: the pane goes on (the browser would keep a latched gesture on the box).
//
// Never: a pinch (Ctrl) or Cmd with the wheel (a zoom), a sideways wheel or Shift (the box's own sideways scroll), a
// touch (fingers are the browser's: nothing here listens to them), a wheel a handler that ran before this one already
// took (`defaultPrevented`: this listens first, on the document's capture, so only the browser's own or an earlier
// capture's), anything over an overlay, a menu, a dialog, a sheet or an Expanded or Compared file (`CONTAINED`), or
// while a picker holds the page still (thread/scrollHold.ts).
//
// A wheel the browser does not let be taken (`!cancelable`) belongs to a gesture it has latched already, on whatever
// the gesture's first wheel went to (`wheelStep`): taking it here would scroll twice. It is never decided again: on a
// box, it is the box's to the end of the gesture (the pane is not swept by it); on the pane, the pane is still swept.
//
// An inline view's frame (viz/HtmlView.tsx) hands on the wheels it cannot use (`forwardWheel`); while a pane is being
// swept, `data-feed-scrolling` on it lets inline frames take no wheel at all (canvas.css, ask-view.css), so the sweep
// goes over them as over anything else. A wheel handed on is marked (`isPassedThroughWheel`): the thread
// (thread/follow.ts) reads it as the reader's own scroll of the thread, so a scroll up over a table lets go of the end.

import { canScroll, pageHeld } from "../thread/scrollHold";

/** The panes that scroll as a whole: a thread or discussion, a screen's main pane, a transcript, a wiki page. */
export const FEEDS = ".msgs, .main, .trx, .wk-pane";

/** What keeps its own scroll whatever happens: overlays, menus, dialogs, sheets, Expanded and Compared files. */
export const CONTAINED = [
  ".dlo",
  '.akp-file[data-placement="compare"]',
  '.akp-file[data-placement="fullpage"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  "dialog",
  "[popover]",
  ".upop",
  ".pksh",
  ".pkst",
  ".lns-bd",
  ".lnp-bd",
  ".dp",
  ".vhv-scrim",
  "[data-scroll-contain]",
].join(", ");

/** A wheel on the pane this recently (ms) is a sweep still going on. */
export const ACTIVE_MS = 350;
/** How long after the last wheel on a pane it stays marked `data-feed-scrolling` (ms): as long as a sweep is one. */
export const SCROLLING_MS = ACTIVE_MS;
/** A wheel's line, in pixels, as browsers that count lines (Firefox) are read elsewhere. */
export const LINE_PX = 40;
/** The most one wheel event moves a pane, in pixels (a page's `deltaY` from a frame, a page's worth of lines). */
export const MOST_PX = 4000;

/** Pixels for a wheel's delta in its unit: pixels, lines, or pages (`page` the pane's height). */
export function normalizeDelta(delta: number, mode: number, page: number): number {
  if (!Number.isFinite(delta)) return 0;
  const px = mode === 1 ? delta * LINE_PX : mode === 2 ? delta * (page > 0 ? page : 800) : delta;
  return Math.max(-MOST_PX, Math.min(MOST_PX, px));
}

/** What `decide` reads of a wheel. */
export interface WheelLike {
  target: EventTarget | null;
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
  /** Cmd with the wheel: a zoom (an image pin's own), never a scroll of the pane. */
  metaKey?: boolean;
  shiftKey: boolean;
  defaultPrevented: boolean;
  cancelable: boolean;
}

/** What `decide` reads of an element: its place in the page and how far it scrolls. */
export interface Box {
  parentElement: Box | null;
  scrollTop: number;
  scrollLeft: number;
  scrollHeight: number;
  scrollWidth: number;
  clientHeight: number;
  clientWidth: number;
}

/** What `decide` reads of the page around the wheel. */
export interface Env<E extends Box = Box> {
  /** The element's computed overflow and vertical overscroll. */
  style(el: E): { overflowX: string; overflowY: string; overscrollBehaviorY: string };
  /** Whether it is one of the panes (`FEEDS`). */
  isFeed(el: E): boolean;
  /** Whether it keeps its own scroll (`CONTAINED`). */
  isContained(el: E): boolean;
  /**
   * Whether its scroll is the reader's: focus is inside it now (a field or a focusable output being worked in), or the
   * reader's last press landed inside it and no wheel has moved the pane since (`startScrollPassThrough`'s `pressed`).
   */
  engaged(el: E): boolean;
  /** When a wheel last moved this pane (ms, `now`'s clock). */
  activeAt(feed: E): number;
  now: number;
}

/**
 * Where a wheel goes. `feed`: to the pane, `pass` when it is to be handed on here (the browser would give it to a box
 * in the way), `dy` how far in pixels. `inner`: a box inside the pane takes it (the reader's own scroll of it). `null`:
 * none of this module's business (a pinch, a sideways wheel, nothing that scrolls).
 */
export type Decision<E extends Box = Box> = { kind: "feed"; feed: E; pass: boolean; dy: number } | { kind: "inner" } | null;

const scrolls = (o: string) => o === "auto" || o === "scroll" || o === "overlay";

/** The pane a box is in: the nearest one that scrolls down, or none. */
export function feedOf<E extends Box>(from: E | null, env: Pick<Env<E>, "style" | "isFeed">): E | null {
  for (let n = from; n; n = n.parentElement as E | null) {
    if (!env.isFeed(n)) continue;
    if (scrolls(env.style(n).overflowY) && n.scrollHeight > n.clientHeight + 1) return n;
  }
  return null;
}

/** Where the wheel `e` goes (see `Decision`). Reads only what `env` gives it. */
export function decide<E extends Box>(e: WheelLike, env: Env<E>): Decision<E> {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.shiftKey || !e.deltaY) return null;
  // Sideways, or as much sideways as down: the box's own sideways scroll.
  if (Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return null;
  const target = e.target as E | null;
  if (!target || typeof (target as { parentElement?: unknown }).parentElement === "undefined") return null;
  const feed = feedOf(target, env);
  if (!feed) return null;
  const dy = normalizeDelta(e.deltaY, e.deltaMode, feed.clientHeight);
  // The pane itself has no room that way: nothing to hand on, the browser's as ever.
  if (!canScroll(feed, "hidden", "auto", 0, dy)) return null;
  const active = env.now - env.activeAt(feed) < ACTIVE_MS;
  let pass = false;
  for (let n: E | null = target; n && n !== feed; n = n.parentElement as E | null) {
    if (env.isContained(n)) return null;
    const s = env.style(n);
    const down = scrolls(s.overflowY) && n.scrollHeight > n.clientHeight + 1;
    if (down) {
      if (canScroll(n, "hidden", s.overflowY, 0, dy)) {
        // Room in it: the sweep goes past unless the reader rests over it or is working in it.
        if (active && !env.engaged(n)) {
          pass = true;
          continue;
        }
        return { kind: "inner" };
      }
      // At its end: one that keeps its scroll to itself (overscroll contained) still does; any other hands it on.
      if (s.overscrollBehaviorY === "contain" || s.overscrollBehaviorY === "none") return { kind: "inner" };
      pass = true;
      continue;
    }
    // Only sideways: a down wheel with sideways noise would latch onto it.
    if (e.deltaX !== 0 && scrolls(s.overflowX) && n.scrollWidth > n.clientWidth + 1) pass = true;
  }
  return { kind: "feed", feed, pass: pass && e.cancelable, dy };
}

// Wheels handed on here (to the thread's own reading of them, thread/follow.ts).
const passed = new WeakSet<Event>();
/** Whether this wheel was handed on to its pane here: the thread reads it as a scroll of its own, not of a box in it. */
export const isPassedThroughWheel = (e: Event): boolean => passed.has(e);

// When a wheel last moved each pane, and the timers that clear `data-feed-scrolling`.
const lastWheel = new WeakMap<Element, number>();
const clearing = new WeakMap<Element, ReturnType<typeof setTimeout>>();

/** A wheel moved this pane now: a sweep is under way, and inline frames in it take no wheel until it rests. */
function swept(feed: Element, at: number): void {
  lastWheel.set(feed, at);
  if (!feed.hasAttribute("data-feed-scrolling")) feed.setAttribute("data-feed-scrolling", "1");
  const was = clearing.get(feed);
  if (was !== undefined) clearTimeout(was);
  clearing.set(
    feed,
    setTimeout(() => {
      clearing.delete(feed);
      feed.removeAttribute("data-feed-scrolling");
    }, SCROLLING_MS),
  );
}

/** Moves the pane by `dy` at once (a wheel's own step, no easing of its own to fight the next one). */
function scrollFeed(feed: Element, dy: number): void {
  if (typeof (feed as HTMLElement).scrollBy === "function") (feed as HTMLElement).scrollBy({ top: dy, behavior: "instant" });
  else feed.scrollTop += dy;
}

/** The page's own reading of it: computed style, the selectors above, what was pressed or focused. */
function pageEnv(doc: Document, engagedEl: () => Element | null, now: number): Env<Element> {
  const view = doc.defaultView ?? window;
  return {
    style: (el) => view.getComputedStyle(el),
    isFeed: (el) => el.matches(FEEDS),
    isContained: (el) => el.matches(CONTAINED) || el.hasAttribute("inert"),
    engaged: (el) => {
      const a = doc.activeElement;
      if (a && a !== doc.body && a !== doc.documentElement && el.contains(a)) return true;
      const p = engagedEl();
      return !!p && el.contains(p);
    },
    activeAt: (feed) => lastWheel.get(feed) ?? -Infinity,
    now,
  };
}

/**
 * A wheel from an inline view's frame (viz/HtmlView.tsx) that the page in it could not use: the pane around the frame
 * scrolls by it, and the thread hears it as the reader's (a wheel on the pane, marked handed on). True if a pane moved.
 */
export function forwardWheel(frame: Element, deltaY: number, deltaMode: number): boolean {
  if (!frame.isConnected || !Number.isFinite(deltaY) || !deltaY || pageHeld()) return false;
  const doc = frame.ownerDocument;
  const view = doc.defaultView ?? window;
  const env: Pick<Env<Element>, "style" | "isFeed"> = { style: (el) => view.getComputedStyle(el), isFeed: (el) => el.matches(FEEDS) };
  const feed = feedOf<Element>(frame.parentElement, env);
  if (!feed) return false;
  for (let n: Element | null = frame; n && n !== feed; n = n.parentElement) if (n.matches(CONTAINED) || n.hasAttribute("inert")) return false;
  const dy = normalizeDelta(deltaY, deltaMode, feed.clientHeight);
  if (!canScroll(feed, "hidden", "auto", 0, dy)) return false;
  swept(feed, performance.now());
  // Told to the pane as a wheel of its own (the thread reads which way the reader goes from it), then moved.
  const W = (view as unknown as { WheelEvent?: typeof WheelEvent }).WheelEvent;
  if (W) {
    const told = new W("wheel", { deltaY: dy, deltaMode: 0, bubbles: true, cancelable: false });
    passed.add(told);
    feed.dispatchEvent(told);
  }
  scrollFeed(feed, dy);
  return true;
}

/**
 * Wheels handed on from a view's frame, at most one a frame and none lost: the first at once (no wait), any more before
 * the next frame summed (in pixels, held to `MOST_PX`) and handed on as one there. `cancel` drops what is held (the view
 * gone, or full screen). `raf`/`caf` are the page's frames; a test gives its own.
 */
export function frameWheels(forward: (dy: number) => void, raf: (fn: () => void) => number = (fn) => requestAnimationFrame(fn), caf: (id: number) => void = (id) => cancelAnimationFrame(id)) {
  let frame = 0;
  let held = 0;
  const hold = (dy: number) => Math.max(-MOST_PX, Math.min(MOST_PX, dy));
  const flush = () => {
    frame = 0;
    if (!held) return;
    const dy = held;
    held = 0;
    forward(dy);
    frame = raf(flush);
  };
  return {
    push(dy: number): void {
      if (!Number.isFinite(dy) || !dy) return;
      if (frame) {
        held = hold(held + dy);
        return;
      }
      forward(hold(dy));
      frame = raf(flush);
    },
    cancel(): void {
      if (frame) caf(frame);
      frame = 0;
      held = 0;
    },
  };
}

/** What the gesture under way was latched to, as its last wheel the page could take was decided. */
export interface Latch<E> {
  kind: "inner" | "feed" | null;
  feed: E | null;
}

/** What one wheel does: the pane to mark swept (`sweep`), the step to take from the browser and move here (`take`), and
 * whether a press in a box is let go of (`letGoPress`, the pane moved). */
export interface Step<E> {
  sweep: E | null;
  take: { feed: E; dy: number } | null;
  letGoPress: boolean;
}

const NOTHING = { sweep: null, take: null, letGoPress: false } as const;

/**
 * One wheel through the browser's own latch. A wheel that may be taken (`cancelable`) is decided (`decideNow`) and the
 * gesture is latched to what it went to. One that may not is the rest of a gesture already latched: on a box (or on
 * nothing of ours), nothing at all, never a sweep of the pane it would not move; on the pane (still in the page), the
 * pane is still swept, and never taken from the browser.
 */
export function wheelStep<E extends Box & { isConnected?: boolean }>(latch: Latch<E>, cancelable: boolean, decideNow: () => Decision<E>): Step<E> {
  if (!cancelable) {
    if (latch.kind !== "feed" || !latch.feed || latch.feed.isConnected === false) return NOTHING;
    return { sweep: latch.feed, take: null, letGoPress: false };
  }
  const d = decideNow();
  latch.kind = d ? d.kind : null;
  latch.feed = d?.kind === "feed" ? d.feed : null;
  if (!d || d.kind === "inner") return NOTHING;
  return { sweep: d.feed, take: d.pass ? { feed: d.feed, dy: d.dy } : null, letGoPress: true };
}

let stopAll: (() => void) | null = null;

/**
 * Listens on the page (once; again only after the returned call): every wheel is decided before anything in the page
 * hears it (capture on the document), and a wheel handed on is taken from the browser (`preventDefault`) and moved here.
 * Press and focus are only read. Touch is never listened to.
 */
export function startScrollPassThrough(doc: Document = document): () => void {
  if (stopAll) return stopAll;
  // What the reader last pressed: a box pressed in is theirs to scroll until the pane moves on.
  let pressed: Element | null = null;
  // What the gesture under way is latched to (`wheelStep`); a press starts afresh.
  const latch: Latch<Element> = { kind: null, feed: null };
  const press = (e: Event) => {
    pressed = e.target instanceof Element ? e.target : null;
    latch.kind = null;
    latch.feed = null;
  };
  const wheel = (e: WheelEvent) => {
    if (!e.isTrusted || pageHeld()) return;
    const now = performance.now();
    const step = wheelStep<Element>(latch, e.cancelable, () => decide<Element>(e, pageEnv(doc, () => pressed, now)));
    // The pane moves (the browser's own scroll, or handed on): a sweep under way, and a press in a box is let go.
    if (step.letGoPress) pressed = null;
    if (step.sweep) swept(step.sweep, now);
    if (!step.take) return;
    e.preventDefault();
    passed.add(e);
    scrollFeed(step.take.feed, step.take.dy);
  };
  const opts = { capture: true, passive: false } as const;
  const quiet = { capture: true, passive: true } as const;
  doc.addEventListener("wheel", wheel, opts);
  doc.addEventListener("pointerdown", press, quiet);
  const stop = () => {
    doc.removeEventListener("wheel", wheel, opts);
    doc.removeEventListener("pointerdown", press, quiet);
    if (stopAll === stop) stopAll = null;
  };
  stopAll = stop;
  return stop;
}
