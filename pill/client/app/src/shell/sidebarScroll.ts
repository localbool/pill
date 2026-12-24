// The sidebar keeps where it was scrolled. On a phone the drawer (the rail and the column) is taken out of the page
// (`display: none`) while a screen is open, and the browser forgets an element's scroll when it is not laid out: Back
// would bring the drawer back at its top. Where each was scrolled is kept while it is on screen, per project for the
// column, and put back as it shows again (the drawer, or an edge swipe's peek at it: `shell/swipeBack.ts` `onPeek`), or
// as another project's column takes its place.

import { createEffect, onCleanup } from "solid-js";

/** Where a scroller was: its scrollTop and scrollLeft. */
export interface ScrollPos {
  top: number;
  left: number;
}

/** What a scroller said of itself when it was read. */
export interface ScrollSeen extends ScrollPos {
  /** Its box: both 0 while it is not laid out (`display: none`), when what it says of its scroll is not to be kept. */
  width: number;
  height: number;
}

/**
 * How long a put-back position is held against a list still coming in (layout, windowing, the worker's answer).
 * Positions are kept in pixels: across the phone breakpoint (600px) rows change height, so the same offset lands on
 * other rows. Only the drawer is ever hidden and shown again at phone width, where the offset is the drawer's own.
 */
export const RESTORE_FOR_MS = 1000;

/** The positions a scroller was left at, by key (a project, or `""` for Home). Pure: no page. */
export class ScrollMemory {
  private readonly saved = new Map<string, ScrollPos>();

  /** Keeps where it is, unless it is not laid out: a hidden scroller says 0, and that is not where it was left. */
  save(key: string, seen: ScrollSeen): boolean {
    if (seen.width <= 0 && seen.height <= 0) return false;
    this.saved.set(key, { top: seen.top, left: seen.left });
    return true;
  }

  /** Where it was left, if it was. */
  get(key: string): ScrollPos | undefined {
    return this.saved.get(key);
  }

  /** Where to put it back for `key`: where it was left, or the top for a key never seen. */
  target(key: string): ScrollPos {
    return this.saved.get(key) ?? { top: 0, left: 0 };
  }
}

/** What the scroller's showing was, and is now. */
export interface Showing {
  visible: boolean;
  key: string;
}

/**
 * Whether the scroller is to be put back: as it shows again, or when another key's content takes its place while it
 * shows. A screen changing within the same key (a thread, a discussion picked) leaves it alone.
 */
export function shouldRestore(prev: Showing | null, next: Showing): boolean {
  if (!next.visible || !prev) return false;
  return !prev.visible || prev.key !== next.key;
}

/** Within a pixel: the browser rounds a scroll to device pixels. */
export function reached(at: ScrollPos, want: ScrollPos): boolean {
  return Math.abs(at.top - want.top) <= 1 && Math.abs(at.left - want.left) <= 1;
}

/** The user's own hand on the scroller: a put-back in progress gives way to it. */
const HANDS = ["touchstart", "wheel", "pointerdown", "keydown"] as const;
/** About to leave (a row picked): where it is now is kept first, before the screen it opens can hide it. */
const LEAVING = ["pointerdown", "click", "keydown"] as const;

/**
 * Keeps a sidebar scroller's place across being hidden and shown (a phone's drawer) and across keys (each project's
 * column). `visible`: on screen (not `display: none`). `key`: whose content it holds. Returns its `ref`.
 */
export function keepScroll(visible: () => boolean, key: () => string = () => ""): (el: HTMLElement) => void {
  const memory = new ScrollMemory();
  let el: HTMLElement | undefined;
  let showing: Showing | null = null;
  let restoring: { want: ScrollPos; until: number } | null = null;
  let frame = 0;

  const seen = (e: HTMLElement): ScrollSeen => ({ top: e.scrollTop, left: e.scrollLeft, width: e.clientWidth, height: e.clientHeight });
  const capture = () => {
    if (!el || restoring || !showing?.visible) return;
    memory.save(showing.key, seen(el));
  };
  const stop = () => {
    restoring = null;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  };
  const put = (e: HTMLElement, want: ScrollPos) => {
    if (e.scrollTop !== want.top) e.scrollTop = want.top;
    if (e.scrollLeft !== want.left) e.scrollLeft = want.left;
  };
  // Every frame for a while after (layout settling, windowed rows drawn, the worker's answers filling the list), put
  // back again whenever it drifted: held until the time is up or the user's own hand takes over (`HANDS`), never let go
  // at the first frame that happens to be right. Its scroll events are not kept meanwhile (`capture`).
  const settle = () => {
    frame = 0;
    const r = restoring;
    if (!el || !r) return;
    if (!showing?.visible) return stop();
    // Told it shows a moment before it is laid out (an edge swipe's peek: `onPeek`, then the list drawn under the pane):
    // put back on the first frame it is, before that frame is painted, and never from its top.
    if (el.clientHeight + el.clientWidth === 0) {
      if (performance.now() < r.until) frame = requestAnimationFrame(settle);
      else stop();
      return;
    }
    if (!reached(seen(el), r.want)) put(el, r.want);
    if (performance.now() < r.until) {
      frame = requestAnimationFrame(settle);
      return;
    }
    // Done: where it is now is where it was left, so a clamp later does not stand for it.
    restoring = null;
    capture();
  };
  const restore = (key: string) => {
    if (!el) return;
    stop();
    const want = memory.target(key);
    // At once, in the same turn the drawer came back: no frame drawn at the top.
    put(el, want);
    restoring = { want, until: performance.now() + RESTORE_FOR_MS };
    frame = requestAnimationFrame(settle);
  };

  createEffect(
    () => `${visible() ? 1 : 0}\u0000${key()}`,
    (v) => {
      const next: Showing = { visible: v.startsWith("1"), key: v.slice(2) };
      const prev = showing;
      showing = next;
      if (!next.visible) stop();
      else if (shouldRestore(prev, next)) restore(next.key);
    },
  );

  const onHand = () => {
    if (restoring) stop();
  };
  // A press during a put-back that is not a scroll (a row tapped): the put-back gives way first, so the place kept
  // before the screen it opens hides the drawer is where the drawer is now.
  const onLeave = () => {
    onHand();
    capture();
  };
  onCleanup(() => {
    stop();
    if (!el) return;
    el.removeEventListener("scroll", capture);
    for (const t of HANDS) el.removeEventListener(t, onHand, { capture: true });
    for (const t of LEAVING) el.removeEventListener(t, onLeave, { capture: true });
  });

  return (e: HTMLElement) => {
    el = e;
    e.addEventListener("scroll", capture, { passive: true });
    for (const t of HANDS) e.addEventListener(t, onHand, { capture: true, passive: true });
    for (const t of LEAVING) e.addEventListener(t, onLeave, { capture: true, passive: true });
  };
}
