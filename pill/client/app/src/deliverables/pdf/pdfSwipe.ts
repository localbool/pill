// A trackpad's sideways swipe over a PDF turns its page (PdfAdapter.tsx), as Preview's does: pure, so it is tested
// with no page. Fed every wheel the view hears (a trackpad's two-finger swipe is a run of horizontal wheels, then the
// system's own momentum, a decaying tail of them):
//
//   - sideways only: `|dx|` past `SWIPE_DOMINANCE` times `|dy|` (a scroll down the page that drifts is never a turn);
//   - a page zoomed past the view's width scrolls sideways first: a gesture that starts where the view can still scroll
//     the way it goes is a scroll (`mode` "scroll") until it stops, so a pan across the page never turns it when the
//     scroll meets its edge mid-swipe; the next swipe from that edge does. A page swipe that turns back, and one
//     unlocked, ask again: a wheel's wobble the wrong way at the edge never makes the pan after it a page turn;
//   - `SWIPE_THRESHOLD_PX` of it in one direction turns one page, then the swipe is spent (`locked`): its momentum tail
//     turns nothing more (one flick, one page). Unlocked by a pause (`SWIPE_IDLE_MS`), a clear swipe the other way, or
//     a new flick once the tail had decayed: well below the swipe's own peak (`peakAbsAfterLock`), then a push well
//     above where it fell to (`troughAfterDecay`). A swipe that starts slowly and speeds up has only risen, never
//     decayed, so it is one flick still;
//   - a wheel down the page starts the count over: the sideways drift of a long scroll never adds up to a turn;
//   - every sideways wheel of a page swipe is cancelled (`prevent`), at the first page and the last too, so a swipe
//     there is never the browser's Back or Forward (macOS Safari, Chrome, Dia; iPadOS).

export const SWIPE_THRESHOLD_PX = 60;
/** A pause this long (ms) between wheels ends a gesture and its momentum. */
export const SWIPE_IDLE_MS = 250;
/** How much more sideways than down a wheel is to be a swipe. */
export const SWIPE_DOMINANCE = 1.25;
/** The least sideways movement counted at all (px). */
export const SWIPE_LEAST_PX = 0.5;
/** A swipe back the other way this strong (px) unlocks at once: the person, never momentum. */
export const SWIPE_REVERSE_PX = 8;
/** After a turn, the tail must have decayed to this (px), and to `SWIPE_DECAYED_OF_PEAK` of its peak, before a stronger push is a new flick. */
export const SWIPE_DECAYED_PX = 6;
export const SWIPE_DECAYED_OF_PEAK = 0.35;
/** A swipe whose peak stayed under this (px) is a slow start still, not a flick: its wobble (3px, 1px, 3px) is no decay. */
export const SWIPE_PEAK_LEAST_PX = 12;
/** A new flick comes at least this long (ms) after the turn. */
export const SWIPE_REFLICK_MS = 140;
/** A new flick pushes at least this hard (px), and at least `SWIPE_REFLICK_GAIN` times the decayed tail. */
export const SWIPE_REFLICK_PX = 18;
export const SWIPE_REFLICK_GAIN = 2.5;

export interface SwipeInput {
  deltaX: number;
  deltaY: number;
  /** The wheel's unit: 0 pixels, 1 lines (16px), 2 pages (400px). */
  deltaMode?: number;
  timeStamp: number;
  /** The view can scroll that way (a page zoomed past its width). */
  canScrollLeft: boolean;
  canScrollRight: boolean;
  canPrevPage: boolean;
  canNextPage: boolean;
}

export type SwipeAction = "next" | "prev" | "none";

export interface SwipeResult {
  action: SwipeAction;
  /** Cancel the wheel: a page swipe's, so the browser never goes Back or Forward, nor scrolls a frame round the view. */
  prevent: boolean;
}

export type SwipeMode = "idle" | "scroll" | "page" | "locked";

export interface SwipeState {
  mode: SwipeMode;
  /** What the page swipe has gone so far, signed (positive: towards the next page). */
  accumX: number;
  /** The last wheel's time; -Infinity before any. */
  lastTs: number;
  /** The way the page last turned (1 next, -1 previous), while locked. */
  lockDir: number;
  lockTime: number;
  /** The strongest wheel since the turn (the one that turned it counts): what the momentum tail decays from. */
  peakAbsAfterLock: number;
  /** The weakest wheel since the tail decayed well below that peak; Infinity until it has. */
  troughAfterDecay: number;
}

const unit = (d: number, mode = 0) => d * (mode === 1 ? 16 : mode === 2 ? 400 : 1);
const NONE: SwipeResult = { action: "none", prevent: false };

export function swipeStart(): SwipeState {
  return { mode: "idle", accumX: 0, lastTs: Number.NEGATIVE_INFINITY, lockDir: 0, lockTime: 0, peakAbsAfterLock: 0, troughAfterDecay: Number.POSITIVE_INFINITY };
}

/** One wheel through the swipe: the state after it (a new object) and what to do. */
export function swipeStep(prev: SwipeState, i: SwipeInput): { state: SwipeState; result: SwipeResult } {
  const s: SwipeState = { ...prev };
  const dx = unit(Number(i.deltaX) || 0, i.deltaMode);
  const dy = unit(Number(i.deltaY) || 0, i.deltaMode);
  const ts = Number(i.timeStamp) || 0;
  const gap = ts - s.lastTs;
  s.lastTs = ts;
  // A pause ends the gesture, and its momentum with it.
  if (!(gap <= SWIPE_IDLE_MS)) {
    s.mode = "idle";
    s.accumX = 0;
  }
  const abs = Math.abs(dx);
  const sideways = abs > Math.abs(dy) * SWIPE_DOMINANCE && abs > SWIPE_LEAST_PX;
  const dir = Math.sign(dx);

  if (s.mode === "locked") {
    if (!sideways) return { state: s, result: NONE };
    const reversed = dir !== s.lockDir && abs >= SWIPE_REVERSE_PX;
    // Infinity until the tail has decayed: no push is a new flick before.
    const reflick = ts - s.lockTime > SWIPE_REFLICK_MS && abs >= Math.max(SWIPE_REFLICK_PX, s.troughAfterDecay * SWIPE_REFLICK_GAIN);
    if (!reversed && !reflick) {
      // The flick's own momentum: spent, still cancelled (never Back or Forward).
      s.peakAbsAfterLock = Math.max(s.peakAbsAfterLock, abs);
      if (s.peakAbsAfterLock >= SWIPE_PEAK_LEAST_PX && abs <= Math.min(SWIPE_DECAYED_PX, s.peakAbsAfterLock * SWIPE_DECAYED_OF_PEAK)) s.troughAfterDecay = Math.min(s.troughAfterDecay, abs);
      return { state: s, result: { action: "none", prevent: true } };
    }
    // Unlocked: a new swipe, asked again below whether the view scrolls that way first.
    s.mode = "idle";
    s.accumX = 0;
  }

  if (!sideways) {
    // A wheel down the page: whatever drifted sideways before it is no swipe's start.
    if (s.mode === "page" && Math.abs(dy) > abs) {
      s.mode = "idle";
      s.accumX = 0;
    }
    return { state: s, result: NONE };
  }

  // A page swipe that turns back is another swipe, asked again whether the view scrolls that way. A scroll stays one
  // until it stops: a pan's wobble at the page's edge never turns it.
  if (s.mode === "page" && s.accumX !== 0 && Math.sign(s.accumX) !== dir) s.mode = "idle";

  if (s.mode === "idle") {
    // Where the view can still scroll the way the swipe goes, the whole gesture is a scroll.
    s.mode = (dx > 0 && i.canScrollRight) || (dx < 0 && i.canScrollLeft) ? "scroll" : "page";
    s.accumX = 0;
  }
  if (s.mode === "scroll") return { state: s, result: NONE };

  s.accumX += dx;
  if (Math.abs(s.accumX) < SWIPE_THRESHOLD_PX) return { state: s, result: { action: "none", prevent: true } };
  const way = Math.sign(s.accumX);
  const action: SwipeAction = way > 0 ? (i.canNextPage ? "next" : "none") : i.canPrevPage ? "prev" : "none";
  s.mode = "locked";
  s.lockDir = way;
  s.lockTime = ts;
  s.peakAbsAfterLock = abs;
  s.troughAfterDecay = Number.POSITIVE_INFINITY;
  s.accumX = 0;
  return { state: s, result: { action, prevent: true } };
}

/** A swipe's state kept between wheels: `feed` each one. */
export function createPdfSwipe() {
  let state = swipeStart();
  return {
    feed(i: SwipeInput): SwipeResult {
      const r = swipeStep(state, i);
      state = r.state;
      return r.result;
    },
    reset() {
      state = swipeStart();
    },
    state: (): SwipeState => ({ ...state }),
  };
}

/**
 * Whether an element's own scroll can still move left and right: a page zoomed past the view's width. Either way
 * round a right-to-left view's `scrollLeft` runs (0 down to minus its range, as browsers do now).
 *
 * With a scrollbar's gutter kept at both edges (`.dla-pdf-view`, where scrollbars take room), Chrome's `scrollWidth` is
 * one gutter more than the view ever scrolls (`offsetWidth` tells the gutters), and the spare one is at the right edge
 * either way: left to right the view stops a gutter short of its range (391 of 406), right to left it starts a gutter in
 * (-15, never 0) and does reach the range's end (-406). The right edge is met that much sooner, or a swipe from it would
 * be a scroll that goes nowhere and never turns the page.
 */
export function sidewaysRoom(el: { scrollLeft: number; scrollWidth: number; clientWidth: number; offsetWidth?: number }, rtl = false): { left: boolean; right: boolean } {
  const gutter = Math.max(0, (el.offsetWidth ?? el.clientWidth) - el.clientWidth) / 2;
  const range = el.scrollWidth - el.clientWidth;
  if (!(range - gutter > 0.5)) return { left: false, right: false };
  const at = el.scrollLeft;
  if (rtl) return { left: at > -range + 0.5, right: at < -gutter - 0.5 };
  return { left: at > 0.5, right: at < range - gutter - 0.5 };
}
