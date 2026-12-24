// Where a note on audio or video is anchored while the surface's Notes is open (`#19158`), pure so it is tested with
// no page: the moment the playhead stands at, and the range a drag on a timeline marks.

import { seekAt } from "./docs";

/** The least drag (in pixels) on a timeline that marks a range; less is a seek to a moment. */
export const RANGE_DRAG_PX = 6;

/**
 * The range a drag on a timeline marks, in seconds (`[from, to]`, ordered), from where it was pressed and let go (in
 * pixels from the timeline's start) over its width and the media's length; null for a press shorter than
 * `RANGE_DRAG_PX` or a timeline with no length yet.
 */
export function rangeFromDrag(x0: number, x1: number, width: number, duration: number): [number, number] | null {
  if (!(width > 0) || !(duration > 0) || Math.abs(x1 - x0) < RANGE_DRAG_PX) return null;
  const a = seekAt(Math.min(x0, x1), width, duration);
  const b = seekAt(Math.max(x0, x1), width, duration);
  return b > a ? [a, b] : null;
}

/** The moment the playhead anchors: the whole second while it plays (the chip's own precision), exact once it stops. */
export function anchorMoment(time: number, playing: boolean): number {
  const t = Math.max(0, Number.isFinite(time) ? time : 0);
  return playing ? Math.floor(t) : t;
}
