// Which ends of a sideways strip have more to scroll to, said on the strip for its fades. Pure DOM: it registers no
// cleanup of its own (a `ref` has no scope to clean up in) and hands back the one that lets it all go, for the effect
// that owns the strip to return.

import { stripEnds, watchStripBoxes } from "../kit/stripBoxes";

/**
 * Marks which ends of a sideways strip have more to scroll to (`data-more-start`: where it starts, the left or the
 * right when right to left; `data-more-end`: its far end), for its fades, read the same in either direction of writing
 * and never by a bounce past an edge (`stripEnds`): on mount, as it scrolls, as it or any chip's own box changes size
 * (a late web font's reflow, no words changed), and a frame after its chips or their words change (`watchStripBoxes`).
 * A strip whose chips all fit has neither. Returns what stops the watching (its listener, its observers, a mark still
 * waiting for a frame).
 */
export function moreEnds(el: HTMLElement): () => void {
  let frame: number | null = null;
  const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame : null;
  const mark = () => {
    const { near, far } = stripEnds(el);
    if (near) el.setAttribute("data-more-start", "");
    else el.removeAttribute("data-more-start");
    if (far) el.setAttribute("data-more-end", "");
    else el.removeAttribute("data-more-end");
  };
  // Only the frame's own run clears it: a scroll or resize marking at once leaves a waiting frame known, so the
  // disposer still cancels it.
  const onFrame = () => {
    frame = null;
    mark();
  };
  const later = () => {
    if (!raf) return mark();
    if (frame === null) frame = raf(onFrame);
  };
  el.addEventListener("scroll", mark, { passive: true });
  const unwatch = watchStripBoxes(el, mark, later);
  later();
  return () => {
    el.removeEventListener("scroll", mark);
    unwatch();
    if (frame !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
    frame = null;
  };
}
