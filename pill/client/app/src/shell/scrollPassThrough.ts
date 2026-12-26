// A wheel over something inside a thread, a discussion, an ask, a notice or a wiki page (a wide table, a draft, a tool's
// output, a pinned file, an inline view) scrolls the pane it sits in whenever that is what the reader is doing: it never
// holds them at that box's edge, so they never have to move the mouse out around it to keep scrolling.
//
// Five cases the browser leaves to the box (CSS alone cannot say them):
// - A box that scrolls only sideways (a wide table, code), under a wheel going mostly down with a little sideways
//   noise (a trackpad's diagonal): the browser latches onto the box for the sideways part and the pane never moves. The
//   wheel's down part is handed to the pane.
// - A box that scrolls down itself, met while the reader is sweeping the pane with the wheel (a wheel moved the pane
//   less than `ACTIVE_MS` ago): the sweep goes on past it. Once the reader rests over it (`ACTIVE_MS` with no wheel on
//   the pane) or has pressed or focused in it, the wheel is the box's, as before.
// - A box at its end in the wheel's way: the pane goes on (the browser would keep a latched gesture on the box).
// - A box that keeps its overscroll (`contain`) with nothing in it to scroll: the browser stops the wheel there all the
//   same, and the pane never moves. It holds nothing back: the wheel is handed to the pane.
// - A part of a pane beside what scrolls in it (its bar, its composer, its margin, the setup guide's room, a docked tree
//   too short to scroll): the wheel goes to the pane's one scroller (`besideFeed`). Only the panes' own (`FEEDS`) are
//   counted: a list or a tree beside one that scrolls is no second. With two of them, the one that is the pane's direct
//   child; with none or several of those, nothing moves.
//
// Never: a pinch (Ctrl) or Cmd with the wheel (a zoom), a sideways wheel or Shift (the box's own sideways scroll), a
// touch (fingers are the browser's: one put down only ends a move under way), a wheel a handler that ran before this one
// already took (`defaultPrevented`: this listens first, on the document's capture, so only the browser's own or an earlier
// capture's), anything over an overlay, a menu, a dialog, a sheet, a scrim, a panel of content beside the pane or an
// Expanded or Compared file (`CONTAINED`), a pane that is inert, or while a picker holds the page still
// (thread/scrollHold.ts).
//
// How the pane moves for a wheel taken here (a notch eased, a swipe's glide on WebKitGTK) is shell/paneMotion.ts.
//
// A wheel the browser does not let be taken (`!cancelable`) belongs to a gesture it has latched already, on whatever
// the gesture's first wheel went to (`wheelStep`): taking it here would scroll twice. It is never decided again: on a
// box, it is the box's to the end of the gesture (the pane is not swept by it); on the pane, the pane is still swept.
//
// An inline view's frame (viz/HtmlView.tsx) hands on the wheels it cannot use (`forwardWheel`); while a pane is being
// swept, `data-feed-scrolling` on it lets inline frames take no wheel at all (canvas.css, ask-view.css), so the sweep
// goes over them as over anything else. A wheel handed on is marked (`isPassedThroughWheel`): the thread
// (thread/follow.ts) reads it as the reader's own scroll of the thread, so a scroll up over a table lets go of the end.

import { lessMotion } from "../appearance/motion";
import { canScroll, pageHeld } from "../thread/scrollHold";
import { isWebKitGtk, moveBy, paneMotion, wheelKind, type PaneMotion } from "./paneMotion";

/**
 * The panes that scroll as a whole: a thread or discussion, a screen's main pane, a transcript, a wiki page, a page's
 * body, a project's overview, the board's stream, the Assistant's detail, the setup guide. Where two are nested
 * (Settings' `.main` round a page's `.u-body`), the nearest that has something to scroll is the one (`feedOf`).
 */
export const FEEDS = ".msgs, .main, .trx, .wk-pane, .u-body, .pj-gl, .ab-logw, .adp, .ofl-pane, .ofl-main";

/** What a wheel beside a pane's scroller is still in: a thread, a screen, the setup guide. */
export const HOSTS = ".th, .main, .ofl";
/** What reads the wheel itself (a file on a page of its own, its zoom and pan; a terminal): never handed to a pane from
 *  beside it. A file in a side panel is the panel's (`CONTAINED`). */
export const OWN_WHEEL = ".dlv-page, .tm-host";

/**
 * What keeps its own scroll whatever happens: overlays, menus, dialogs, sheets, scrims, Expanded and Compared files, and
 * the panels of content beside a pane, docked or over it (a thread's side panels, Board's inspector, a chat's About).
 * Board's channel tree is a way round the pane, not content: docked, its rows (a listbox like a picker's) hand the wheel
 * on; as the narrow board's drawer over the stream it is contained.
 */
export const CONTAINED = [
  ".dlo",
  '.akp-file[data-placement="compare"]',
  '.akp-file[data-placement="fullpage"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]:not(.ab-lb)',
  "dialog",
  "[popover]",
  ".upop",
  ".pksh",
  ".pkst",
  ".lns-bd",
  ".lnp-bd",
  ".lnp",
  ".lnp-scrim",
  ".dlp",
  ".te-ol-scrim",
  ".pdfe-scrim",
  ".ab-insp",
  ".s10m.compact .ab-tree",
  ".s10k .ccx",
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
  /** The one scroller of the pane this element is (`HOSTS`), null where it has none or several; undefined: no pane. */
  feedIn?(el: E): E | null | undefined;
  /** Whether it reads the wheel itself (`OWN_WHEEL`). */
  ownWheel?(el: E): boolean;
  /** Whether this browser moves nothing for a diagonal wheel over a box that fits what is in it (Chrome). */
  stallsOnFit?: boolean;
}

/**
 * Where a wheel goes. `feed`: to the pane, `pass` when it is to be handed on here (the browser would give it to a box
 * in the way), `dy` how far in pixels, `beside` when the wheel was not over the pane's scroller at all (nothing in it
 * hears that wheel, so it is told of it). `inner`: a box inside the pane takes it (the reader's own scroll of it). `null`:
 * none of this module's business (a pinch, a sideways wheel, nothing that scrolls).
 */
export type Decision<E extends Box = Box> = { kind: "feed"; feed: E; pass: boolean; dy: number; beside?: true } | { kind: "inner" } | null;

const scrolls = (o: string) => o === "auto" || o === "scroll" || o === "overlay";

/** The pane a box is in: the nearest one that scrolls down, or none. */
export function feedOf<E extends Box>(from: E | null, env: Pick<Env<E>, "style" | "isFeed">): E | null {
  for (let n = from; n; n = n.parentElement as E | null) {
    if (!env.isFeed(n)) continue;
    if (scrolls(env.style(n).overflowY) && n.scrollHeight > n.clientHeight + 1) return n;
  }
  return null;
}

/** A wheel over a part of a pane that is not in its scroller: the pane's one scroller takes it, if it has room that way. */
function besideFeed<E extends Box>(e: WheelLike, target: E, env: Env<E>): Decision<E> {
  // Not ours to take: the browser has given the gesture to something already.
  if (!e.cancelable || !env.feedIn) return null;
  for (let n: E | null = target; n; n = n.parentElement as E | null) {
    if (env.ownWheel?.(n)) return null;
    const feed = env.feedIn(n);
    if (feed === null) return null;
    if (feed) {
      const dy = normalizeDelta(e.deltaY, e.deltaMode, feed.clientHeight);
      return canScroll(feed, "hidden", "auto", 0, dy) ? { kind: "feed", feed, pass: true, dy, beside: true } : null;
    }
    if (env.isContained(n)) return null;
    // Something else that scrolls there (a draft, a tree): its own, at its end too.
    if (scrolls(env.style(n).overflowY) && n.scrollHeight > n.clientHeight + 1) return null;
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
  if (!feed) return besideFeed(e, target, env);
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
    // Nothing in it to scroll down, and its overscroll kept in: the browser would stop the wheel at it.
    if ((scrolls(s.overflowY) || s.overflowY === "hidden") && (s.overscrollBehaviorY === "contain" || s.overscrollBehaviorY === "none")) pass = true;
    // A down wheel with sideways noise would latch onto a box that scrolls sideways. In Chrome one that fits, too: it
    // moves nothing for such a wheel over a table or code exactly as wide as its box (seen in 160, test/
    // scroll-dead-zones-browser.test.mjs; why is not known). WebKit scrolls the pane there itself (WebKitGTK 2.50 to 2.54
    // measured), and is left to. So is Chrome over a page's own body that fits, which it scrolls past.
    if (e.deltaX !== 0 && scrolls(s.overflowX) && (n.scrollWidth > n.clientWidth + 1 || (env.stallsOnFit && !env.isFeed(n)))) pass = true;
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

/** Tells the pane of a wheel that was not over it, as a wheel of its own marked handed on (a thread reads from it which
 *  way the reader goes). */
function tell(feed: Element, dy: number): void {
  const W = ((feed.ownerDocument.defaultView ?? window) as unknown as { WheelEvent?: typeof WheelEvent }).WheelEvent;
  if (!W) return;
  const told = new W("wheel", { deltaY: dy, deltaMode: 0, bubbles: true, cancelable: false });
  passed.add(told);
  feed.dispatchEvent(told);
}

/** The one scroller of a pane: the only one of `FEEDS` in it with something to scroll, or its own child among several.
 *  One in an overlay drawn inside the pane is the overlay's; an inert one (under a panel open over it) holds still. */
function feedIn(host: Element, view: Window): Element | null {
  const all = [...host.querySelectorAll(FEEDS)].filter((f) => {
    if (f.clientHeight === 0 || f.scrollHeight <= f.clientHeight + 1 || !scrolls(view.getComputedStyle(f).overflowY) || f.closest("[inert]")) return false;
    const over = f.closest(CONTAINED);
    return !over || over === host || !host.contains(over);
  });
  if (all.length === 1) return all[0]!;
  const own = all.filter((f) => f.parentElement === host);
  return own.length === 1 ? own[0]! : null;
}

/**
 * `feedIn`, looked for once a gesture and not once a wheel: it goes through the whole pane, a long thread's turns too.
 * Looked for again after `ACTIVE_MS`, at a press (`forget`), or as the one found is gone, inert or has nothing to scroll.
 */
function feedFinder(view: Window) {
  let found: { host: Element; feed: Element | null; at: number } | null = null;
  const good = (f: Element | null) => !f || (f.isConnected && f.clientHeight > 0 && f.scrollHeight > f.clientHeight + 1 && !f.closest("[inert]"));
  return {
    find(host: Element, now: number): Element | null {
      if (!found || found.host !== host || now - found.at >= ACTIVE_MS || !good(found.feed)) found = { host, feed: feedIn(host, view), at: now };
      return found.feed;
    },
    forget(): void {
      found = null;
    },
  };
}

/** The page's own reading of it: computed style, the selectors above, what was pressed or focused. */
function pageEnv(doc: Document, engagedEl: () => Element | null, now: number, find: (host: Element, now: number) => Element | null, stallsOnFit: boolean): Env<Element> {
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
    feedIn: (el) => (el.matches(HOSTS) ? find(el, now) : undefined),
    ownWheel: (el) => el.matches(OWN_WHEEL),
    stallsOnFit,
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
  // Told to the pane as a wheel of its own, then moved.
  tell(feed, dy);
  // The frame says how far, never from what: at once, and where a swipe glides, only for a run no mouse's notches make.
  if (motion) motion.take(feed, dy, "step", performance.now(), 5);
  else moveBy(feed, dy);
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

/** What one wheel does: the pane to mark swept (`sweep`), the step to take from the browser and move here (`take`;
 * `beside`: the pane is told of it), and whether a press in a box is let go of (`letGoPress`, the pane moved). */
export interface Step<E> {
  sweep: E | null;
  take: { feed: E; dy: number; beside?: true } | null;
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
  return { sweep: d.feed, take: d.pass ? { feed: d.feed, dy: d.dy, ...(d.beside ? { beside: true as const } : {}) } : null, letGoPress: true };
}

let stopAll: (() => void) | null = null;
/** What moves the panes, while the page is listened to. */
let motion: PaneMotion | null = null;

/**
 * Listens on the page (once; again only after the returned call): every wheel is decided before anything in the page
 * hears it (capture on the document), and a wheel handed on is taken from the browser (`preventDefault`) and moved here.
 * Press and focus are only read; a press, a key or a finger put down ends a move under way.
 */
export function startScrollPassThrough(doc: Document = document): () => void {
  if (stopAll) return stopAll;
  // What the reader last pressed: a box pressed in is theirs to scroll until the pane moves on.
  let pressed: Element | null = null;
  // What the gesture under way is latched to (`wheelStep`); a press starts afresh.
  const latch: Latch<Element> = { kind: null, feed: null };
  const view = doc.defaultView ?? window;
  const ua = view.navigator?.userAgent ?? "";
  const gtk = isWebKitGtk(ua);
  const stallsOnFit = /Chrom(e|ium)\//.test(ua);
  const moves = paneMotion({ now: () => performance.now(), raf: (fn) => view.requestAnimationFrame(fn), caf: (id) => view.cancelAnimationFrame(id), glides: gtk, less: () => lessMotion(view), held: pageHeld });
  motion = moves;
  const finder = feedFinder(view);
  const still = () => moves.stop();
  const press = (e: Event) => {
    pressed = e.target instanceof Element ? e.target : null;
    latch.kind = null;
    latch.feed = null;
    finder.forget();
    still();
  };
  const wheel = (e: WheelEvent) => {
    if (!e.isTrusted) return;
    if (pageHeld()) return still();
    const now = performance.now();
    const step = wheelStep<Element>(latch, e.cancelable, () => decide<Element>(e, pageEnv(doc, () => pressed, now, finder.find, stallsOnFit)));
    // The pane moves (the browser's own scroll, or handed on): a sweep under way, and a press in a box is let go.
    if (step.letGoPress) pressed = null;
    if (step.sweep) swept(step.sweep, now);
    // The browser's own, or nothing's: what was under way here is over, none of a notch lost.
    if (!step.take) return moves.finish();
    e.preventDefault();
    passed.add(e);
    if (step.take.beside) tell(step.take.feed, step.take.dy);
    moves.take(step.take.feed, step.take.dy, wheelKind(e, gtk), e.timeStamp);
  };
  const opts = { capture: true, passive: false } as const;
  const quiet = { capture: true, passive: true } as const;
  doc.addEventListener("wheel", wheel, opts);
  doc.addEventListener("pointerdown", press, quiet);
  for (const t of ["keydown", "touchstart"]) doc.addEventListener(t, still, quiet);
  const stop = () => {
    doc.removeEventListener("wheel", wheel, opts);
    doc.removeEventListener("pointerdown", press, quiet);
    for (const t of ["keydown", "touchstart"]) doc.removeEventListener(t, still, quiet);
    still();
    if (motion === moves) motion = null;
    if (stopAll === stop) stopAll = null;
  };
  stopAll = stop;
  return stop;
}
