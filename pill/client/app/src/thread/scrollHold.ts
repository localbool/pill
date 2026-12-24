// While a picker is open the page behind it holds still, on a phone and an iPad as on a wide screen. The app's
// page never scrolls as a document (`html, body` are fixed): it scrolls in its panes, and a dialog drawn in place
// (the top layer, no portal) sits inside them in the DOM, so a drag that reaches no scroller of the picker's own would
// be handed to a pane behind it. Here every wheel and one-finger drag that would not move something inside the
// picker is stopped; a pinch, and panning a page zoomed in, stay the browser's. It fails open: with no picker panel
// on the page (one gone while still counted open) it stops nothing. Only listeners: nothing on the page is restyled,
// so letting go puts back nothing.

/** What `canScroll` reads of an element: its overflow and how far it has to go. */
export interface Scrollable {
  scrollTop: number;
  scrollLeft: number;
  scrollHeight: number;
  scrollWidth: number;
  clientHeight: number;
  clientWidth: number;
}

/** Whether an element with this overflow can still scroll by `dx`, `dy` (a wheel's delta, a drag's step). */
export function canScroll(el: Scrollable, overflowX: string, overflowY: string, dx: number, dy: number): boolean {
  const scrolls = (o: string) => o === "auto" || o === "scroll" || o === "overlay";
  if (dy !== 0 && scrolls(overflowY) && el.scrollHeight > el.clientHeight + 1) {
    if (dy < 0 ? el.scrollTop > 0 : el.scrollTop + el.clientHeight < el.scrollHeight - 1) return true;
  }
  if (dx !== 0 && scrolls(overflowX) && el.scrollWidth > el.clientWidth + 1) {
    // Right to left scrolls with a negative scrollLeft: room is measured from either edge.
    const left = Math.abs(el.scrollLeft);
    if (dx < 0 ? left > 0 : left + el.clientWidth < el.scrollWidth - 1) return true;
  }
  return false;
}

/**
 * Whether a gesture from `target` by `dx`, `dy` moves a scroller inside `keep` (the open picker): the first element on
 * the way up from `target` to `keep` that has room in that direction. Outside `keep`, never.
 */
export function movesInside(target: Element | null, keep: Element, dx: number, dy: number, style: (el: Element) => { overflowX: string; overflowY: string }): boolean {
  if (!target || !keep.contains(target)) return false;
  for (let el: Element | null = target; el; el = el.parentElement) {
    const s = style(el);
    if (canScroll(el as unknown as Scrollable, s.overflowX, s.overflowY, dx, dy)) return true;
    if (el === keep) break;
  }
  return false;
}

/** How many holds are on now: while any is, nothing else moves a pane for a wheel (shell/scrollPassThrough.ts). */
let holds = 0;
/** Whether a picker holds the page still now. */
export const pageHeld = (): boolean => holds > 0;

/**
 * Holds the page still until the returned call lets it go: a wheel or a one-finger drag that would not scroll
 * something in `keep()` is stopped before the browser scrolls a pane behind. With no `keep()` panel on the page it
 * stops nothing (fails open), and a page zoomed in pans freely. Letting go twice is harmless.
 */
export function holdPage(keep: () => Element | null, doc: Document = document): () => void {
  const view = doc.defaultView ?? window;
  const style = (el: Element) => view.getComputedStyle(el);
  // Pinched in: a drag pans the zoomed page (to reach Close or OK), as ui-sdk's own touch guard leaves it.
  const zoomed = () => (view.visualViewport?.scale ?? 1) > 1;
  let x = 0;
  let y = 0;
  // Where the finger still down is: on a touch starting, and on one lifting (after a pinch, the finger left on).
  const from = (e: TouchEvent) => {
    const t = e.touches[0];
    if (t) (x = t.clientX), (y = t.clientY);
  };
  const move = (e: TouchEvent) => {
    // Two fingers: a pinch to zoom, which stays the browser's.
    if (!e.cancelable || e.touches.length !== 1 || zoomed()) return;
    const t = e.touches[0]!;
    const dx = x - t.clientX;
    const dy = y - t.clientY;
    (x = t.clientX), (y = t.clientY);
    const k = keep();
    if (!k) return;
    if (!movesInside(e.target as Element | null, k, dx, dy, style)) e.preventDefault();
  };
  const wheel = (e: WheelEvent) => {
    // Ctrl with the wheel (and a trackpad's pinch) zooms: the browser's.
    if (e.ctrlKey || !e.cancelable) return;
    const k = keep();
    if (!k) return;
    if (!movesInside(e.target as Element | null, k, e.deltaX, e.deltaY, style)) e.preventDefault();
  };
  const passive = { capture: true, passive: true } as const;
  const opts = { capture: true, passive: false } as const;
  doc.addEventListener("touchstart", from, passive);
  doc.addEventListener("touchend", from, passive);
  doc.addEventListener("touchcancel", from, passive);
  doc.addEventListener("touchmove", move, opts);
  doc.addEventListener("wheel", wheel, opts);
  let held = true;
  holds++;
  return () => {
    if (!held) return;
    held = false;
    holds--;
    doc.removeEventListener("touchstart", from, { capture: true });
    doc.removeEventListener("touchend", from, { capture: true });
    doc.removeEventListener("touchcancel", from, { capture: true });
    doc.removeEventListener("touchmove", move, { capture: true });
    doc.removeEventListener("wheel", wheel, { capture: true });
  };
}
