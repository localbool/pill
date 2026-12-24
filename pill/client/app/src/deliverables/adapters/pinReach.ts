// A note's pin on a page or a picture under a finger: its 22px number and its box paint what they paint, and a 44 by 44
// press reaches past them, invisible (adapters.css, the marks' `::before` and `::after`). A press that lands on that
// reach is not the pin's to swallow: a drag from it boxes or pans, a second finger pinches, as anywhere on the file
// (#44546 N3), and a tap there (a press that barely moved) still opens the note. A press on the painted number or box
// stays the pin's own, as under a mouse, which has no reach.

/** How far a press may move (px on screen) and still be a tap on the pin whose reach it began on. */
export const REACH_TAP = 10;

type Box = { left: number; top: number; right: number; bottom: number };

/** A press at (x, y) on a pin itself, not its number: outside the box it paints (a point's or the page's pin paints none). */
export function outsidePaint(box: Box, x: number, y: number): boolean {
  if (box.right - box.left <= 0 || box.bottom - box.top <= 0) return true;
  return x < box.left || x > box.right || y < box.top || y > box.bottom;
}

/** A pin's own press began on its reach: the press landed on the pin's button (never its number) outside its painted box. */
export function pressOnReach(e: PointerEvent): boolean {
  const pin = e.currentTarget as HTMLElement | null;
  if (!pin || e.target !== pin) return false;
  return outsidePaint(pin.getBoundingClientRect(), e.clientX, e.clientY);
}

/** A press that ended within REACH_TAP of where it began: a tap. */
export function isReachTap(from: { x: number; y: number } | null, x: number, y: number): boolean {
  return !!from && Math.hypot(x - from.x, y - from.y) <= REACH_TAP;
}

/** A press on a model's pin (`.dla-3d-pin`, beside the model's canvas): its reach is its number's own `::after`, so a
 *  press is on the reach where it lands outside the number it paints. */
export function pressOnNumberReach(e: PointerEvent): boolean {
  const n = (e.currentTarget as HTMLElement | null)?.querySelector?.(".dla-pin-n");
  return !!n && outsidePaint(n.getBoundingClientRect(), e.clientX, e.clientY);
}

type At = { clientX: number; clientY: number };

/**
 * One view's presses on its pins' reach (a picture's, a page's, a model's), shared so each says it once:
 *
 *   - `pin(e, id)`, the pin's own press (before the view's): on its reach, the view's to take; on its paint, the pin's;
 *   - `take()`, the view's press starting: the note whose reach it began on, if any;
 *   - `begin(id, e)`, the view's press under way from there; `cancel()`, taken over by the browser;
 *   - `move(e)`, where it is now: past REACH_TAP it is no tap (`held` goes false: the live mark shows);
 *   - `end(e)`, the press over: the note a tap opens, or null. Either way it leaves one click to skip (`click`): a tap's
 *     note is open by now, and a drag past REACH_TAP may still get a click (a finger's platform slop is its own), on
 *     whichever pin stands where it ended;
 *   - `click(e)`, a pin's click: whether it opens the note (never the click of a press the view took, whichever
 *     pin's; never a key's skipped).
 *
 * `onHeld` hears whether a press from a reach is still a tap in the making (its live mark is not shown, so a tap that
 * opens a note never flashes a ring or a dot first).
 */
export function reachTracker(onHeld?: (held: boolean) => void) {
  let reach: string | null = null;
  let press: string | null = null;
  let from: { x: number; y: number } | null = null;
  let skip = false;
  let held = false;
  const hold = (h: boolean) => {
    if (h === held) return;
    held = h;
    onHeld?.(h);
  };
  return {
    pin(e: PointerEvent, id: string, onReach: (e: PointerEvent) => boolean = pressOnReach): boolean {
      skip = false;
      if (onReach(e)) {
        reach = id;
        return true;
      }
      e.stopPropagation();
      return false;
    },
    take(): string | null {
      const v = reach;
      reach = null;
      press = null;
      skip = false;
      hold(false);
      return v;
    },
    begin(id: string | null, e: At) {
      press = id;
      from = { x: e.clientX, y: e.clientY };
      hold(!!id);
    },
    move(e: At) {
      if (held && !isReachTap(from, e.clientX, e.clientY)) hold(false);
    },
    cancel() {
      press = null;
      hold(false);
    },
    end(e: At): string | null {
      const v = press;
      press = null;
      hold(false);
      if (!v) return null;
      skip = true;
      return isReachTap(from, e.clientX, e.clientY) ? v : null;
    },
    click(e: MouseEvent): boolean {
      // A key's press (Enter, Space) is a click of no pointer (`detail` 0): never that press's.
      if (!skip || e.detail === 0) return true;
      skip = false;
      return false;
    },
  };
}
