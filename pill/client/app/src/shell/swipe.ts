// A row swiped on a touch screen shows its actions, as iOS's swipe actions do: the engine is `kit/swipeRow.ts`, both
// ways (left: the row's trailing actions, `.ra`, and a long swipe takes the last, Settle; right: its leading ones,
// `.sw-lead`, Pin and Unread, and a long swipe takes the first). The row's face never slides left: its title stays where
// it stands and is cut short at the actions, which slide in from the row's end (settle-touch.css reads `--sx`, how far
// the finger has gone). Only a touch or a pen swipes: a mouse has the row's actions on hover. Vertical movement is left
// to the page (`touch-action: pan-y`), so a list still scrolls under a finger.

import { swipeRow, type SwipeRowOptions } from "../kit/swipeRow";

export { closeSwiped, closeSwipedRow, fullAt, isFullSwipe, inHorizontalScroller } from "../kit/swipeRow";

/**
 * Makes `el` swipe to show its actions (`actions`, a selector inside it). `off`: not now (a selection under way).
 * `full`: what a long swipe left does. `fullLead`: what a long swipe right does, where the row has leading actions
 * (`SwipeLead`).
 */
export function swipeable(el: HTMLElement, opts: Pick<SwipeRowOptions, "actions" | "lead" | "off" | "full" | "fullLead">): void {
  swipeRow(el, opts);
}

// ------------------------------------------------------------ a sweep's edges (#20442)
//
// A sweep (sweep.ts) moves the list by itself near its scroller's top or foot (`edgeStep`), and let go a little past
// the list (`within`) it still settles.

/** How near a scroller's top or foot a sweep moves the list, and at most how far a frame. */
export const EDGE_PX = 44;
export const EDGE_MAX_STEP = 14;

/**
 * How far a scroller moves this frame under a sweep held at `y`, its box from `top` to `bottom`: up (negative) within
 * `EDGE_PX` of its top, down within that of its foot, faster the nearer the edge (and past it), never more than
 * `EDGE_MAX_STEP`; 0 elsewhere.
 */
export function edgeStep(y: number, top: number, bottom: number, zone = EDGE_PX, max = EDGE_MAX_STEP): number {
  if (bottom - top <= zone * 2) return 0;
  const up = top + zone - y;
  const down = y - (bottom - zone);
  const pace = (d: number) => Math.max(1, Math.round(max * Math.min(1, d / zone)));
  if (up > 0) return -pace(up);
  if (down > 0) return pace(down);
  return 0;
}

/** Whether a point lies in a box grown by `slack` on every side: a sweep let go there still settles. */
export function within(x: number, y: number, box: { left: number; top: number; right: number; bottom: number }, slack = 24): boolean {
  return x >= box.left - slack && x <= box.right + slack && y >= box.top - slack && y <= box.bottom + slack;
}
