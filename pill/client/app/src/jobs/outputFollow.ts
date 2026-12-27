// A job's output follows its end as it streams (jobs/Output.tsx: a Play's, the terminal's, the job sheet's): held there
// (`stuck`) from the moment it is drawn, whatever it already printed, and through every piece that comes after; let go
// of by the reader's own scroll up alone, at once, and never written to again until they come back down to its end.
// No framework here: a box, its events and its frames, so a unit test drives it line for line (test/output-follow).

import { movedPast } from "../kit/contextMenuModel";
import { isPassedThroughWheel } from "../shell/scrollPassThrough";

/** How far a finger has gone before a pointer the browser cancels is one it took to scroll with (as thread/follow.ts). */
export const PAN_FROM = 5;
/** Scrolled back down to within this of the end, it is held there again. */
export const NEAR_END = 8;
/** How long a scroll up is the reader's: nothing takes them back down meanwhile. */
const UP_MS = 1200;

export interface OutputFollow {
  /** Held at the end: the reader has not scrolled away (or came back down). */
  readonly stuck: boolean;
  /** A pointer held on the box (its scrollbar's thumb, a selection being dragged): nothing under it moves meanwhile. */
  readonly pressed: boolean;
  /** The box drawn (`<pre class="jop">`): held at its end at once, and listened to. The one before, let go of. */
  attach(el: HTMLElement): void;
  /** Its listeners and watches taken off (the output gone from the page). */
  detach(): void;
  /** A piece came in (or the box's words changed): put at the end in the next frame, held there only. */
  appended(): void;
  /** Another job drawn in the same box: held at its end again. */
  reset(): void;
  /**
   * The oldest output is about to be let go of above the reader (a trim while scrolled up or held): what they read is
   * measured now, before the words change, and held in place once the page has them (`appended`).
   */
  trimming(): void;
  /** The box's scroll (its `scroll` event). */
  onScroll(): void;
  /** The reader's own input on the box (a wheel, a finger, a press, a key). */
  reader(e: Event): void;
}

export function createOutputFollow(
  o: {
    /** Told each time it is held at its end again after the reader let go of it (the output trimmed back then). */
    onRepin?: () => void;
    /** Told each time it is held or let go of. */
    onStuckChange?: (stuck: boolean) => void;
    now?: () => number;
    frame?: (f: () => void) => number;
    cancelFrame?: (h: number) => void;
  } = {},
): OutputFollow {
  const now = o.now ?? (() => performance.now());
  const frame = o.frame ?? ((f: () => void) => requestAnimationFrame(f));
  const cancelFrame = o.cancelFrame ?? ((h: number) => cancelAnimationFrame(h));
  let el: HTMLElement | undefined;
  let stuck = true;
  // A pointer held on the box (its scrollbar's thumb, a selection being dragged): the box is the reader's until it is let
  // go of, and not put at its end meanwhile.
  let pressed = false;
  let upAt = -Infinity;
  const goingUp = () => now() - upAt < UP_MS;
  // The scroll as the next one is read against; past either end (a WebKit rubber band) read as at it.
  let lastTop = 0;
  let lastHeight = 0;
  let lastView = 0;
  const seen = (top: number, height: number, view: number) => {
    lastTop = Math.max(0, Math.min(top, height - view));
    lastHeight = height;
    lastView = view;
  };
  const set = (s: boolean) => {
    if (s === stuck) return;
    stuck = s;
    o.onStuckChange?.(s);
    if (s) {
      upAt = -Infinity;
      o.onRepin?.();
    }
  };
  // To the end now: one read, one write only when it is short of it.
  const pin = () => {
    if (!el) return;
    const h = el.scrollHeight;
    const view = el.clientHeight;
    if (h - el.scrollTop - view > 1) el.scrollTop = h;
    seen(el.scrollTop, h, view);
  };
  // To the end in the next frame: asked for as often as pieces come, done once a frame.
  let ending = 0;
  const schedule = () => {
    if (!stuck || ending || !el) return;
    ending = frame(() => {
      ending = 0;
      if (stuck && !pressed && el?.isConnected !== false) pin();
    });
  };
  // Held in place while the oldest lines are let go of above the reader: the last line drawn before, measured before and
  // after.
  let trim: { ref: HTMLElement; at: number; top: number } | null = null;
  const trimmed = () => {
    const t = trim;
    trim = null;
    if (!t || !el || (stuck && !pressed) || !t.ref.isConnected) return;
    const delta = t.ref.offsetTop - t.at;
    if (delta === 0) return;
    el.scrollTop = t.top + delta;
    seen(el.scrollTop, el.scrollHeight, el.clientHeight);
  };
  const onScroll = () => {
    if (!el) return;
    const height = el.scrollHeight;
    const view = el.clientHeight;
    const top = Math.max(0, Math.min(el.scrollTop, height - view));
    const gap = height - top - view;
    // Only the output getting shorter (trimmed at its end) or the box resizing pulls the scroll up on its own.
    const clamped = height < lastHeight || view !== lastView;
    const up = top < lastTop - 1 && !clamped;
    // However slowly (a fling's last frames on a trackpad or an iPad move by a fraction of a pixel).
    const down = top > lastTop + 0.05;
    // Down to the end as it stood at the last scroll, more output having come below it in the same frame.
    const reached = top + view >= lastHeight - 4;
    seen(top, height, view);
    if (stuck) {
      if (up) {
        upAt = now();
        set(false);
      } else if (gap > 1) schedule();
    } else if (down && !goingUp() && (gap <= NEAR_END || reached)) {
      set(true);
      if (gap > 1) schedule();
    }
  };
  // Which way the reader's input scrolls the box: up (-1), down (1), or none said (0: a press, a tap, a pinch).
  // `slop`: not yet further than a tap's wobble from where it landed; `dx`, `dy`: how far that has gone, as last heard.
  // `id`: the finger it follows; another finger's move (one of two lifted) starts again from where that one is.
  let touch: { x: number; y: number; slop: boolean; dx: number; dy: number; id: number } | undefined;
  const way = (e: Event): number => {
    if (e.type === "wheel") return (e as WheelEvent).ctrlKey ? 0 : Math.sign((e as WheelEvent).deltaY);
    if (e.type === "keydown") {
      const k = (e as KeyboardEvent).key;
      if (k === "ArrowUp" || k === "PageUp" || k === "Home" || (k === " " && (e as KeyboardEvent).shiftKey)) return -1;
      return k === "ArrowDown" || k === "PageDown" || k === "End" || k === " " ? 1 : 0;
    }
    if (e.type === "touchstart" || e.type === "touchmove") {
      const t = (e as TouchEvent).touches[0];
      if (!t) return (touch = undefined), 0;
      if (e.type === "touchstart" || !touch || touch.id !== t.identifier) return (touch = { x: t.clientX, y: t.clientY, slop: true, dx: 0, dy: 0, id: t.identifier }), 0;
      const dy = t.clientY - touch.y;
      const dx = t.clientX - touch.x;
      // A tap's wobble: nothing, until the finger has gone further than that from where it landed. No menu of Pill's opens
      // on a job's output (its words stay the browser's to pick): `movedPast` is here so a finger is read as it is on the
      // thread around it (thread/follow.ts).
      if (touch.slop ? !movedPast(dx, dy) : Math.abs(dy) <= 1 && Math.abs(dx) <= 1) return (touch.dx = dx), (touch.dy = dy), 0;
      touch = { x: t.clientX, y: t.clientY, slop: false, dx: 0, dy: 0, id: t.identifier };
      // A finger moving down the screen scrolls the box up.
      return Math.abs(dy) > Math.abs(dx) ? (dy > 0 ? -1 : 1) : 0;
    }
    return 0;
  };
  // Up lets go at once, however little: nothing is written to the box from now on. A box with nowhere to go up to stays as
  // it is.
  const goUp = () => {
    if (!el || !(el.scrollHeight - el.clientHeight > 1)) return;
    upAt = now();
    set(false);
  };
  // The browser took the finger to scroll with before it went further than a tap's wobble (Android does from 8px). Going
  // up, let go of here, before the press is (`release`), which would catch up with what came meanwhile, the output pulled
  // down under the finger. Only the browser's own cancel, as thread/follow.ts.
  const panned = (e: Event) => {
    if (e.type !== "pointercancel" || !e.isTrusted || !touch?.slop) return;
    const { x, y, dx, dy, id } = touch;
    if (dy < PAN_FROM || dy <= Math.abs(dx)) return;
    touch = { x: x + dx, y: y + dy, slop: false, dx: 0, dy: 0, id };
    goUp();
  };
  const reader = (e: Event) => {
    if (!el) return;
    // A pinch (a wheel with Ctrl), or a wheel the page handed on to the thread over this box (shell/scrollPassThrough.ts:
    // the thread swept past it), or one something else took: the box did not move, nothing of the reader's on it.
    if (e.type === "wheel" && ((e as WheelEvent).ctrlKey || e.defaultPrevented || isPassedThroughWheel(e))) return;
    const dir = way(e);
    if (dir < 0) return goUp();
    if (dir > 0) {
      upAt = -Infinity;
      // Down at (or within a few pixels of) the end: held again now, not a frame later, when another piece may have come.
      const at = () => el && el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_END;
      if (!stuck && at()) set(true);
      // And once the scroll it makes has happened.
      if (!stuck)
        frame(() => {
          if (!stuck && !goingUp() && at()) set(true);
          if (stuck) schedule();
        });
    }
  };
  const press = (e: PointerEvent) => {
    if (e.button === 0) pressed = true;
  };
  const release = () => {
    if (!pressed) return;
    pressed = false;
    // Held at the end, what was kept while the pointer held the box is let go of now.
    if (stuck) o.onRepin?.();
    schedule();
  };
  const ended = (e: Event) => {
    panned(e);
    release();
  };
  const lifted = (e: Event) => {
    if ((e as TouchEvent).touches?.length === 0) {
      touch = undefined;
      release();
    }
  };
  const moved = (e: PointerEvent) => e.buttons === 0 && release();
  let ro: ResizeObserver | undefined;
  const INPUTS = ["wheel", "touchstart", "touchmove", "keydown"] as const;
  const ENDS = ["pointerup", "pointercancel", "mouseup", "lostpointercapture", "contextmenu"] as const;
  const detach = () => {
    if (ending) cancelFrame(ending);
    ending = 0;
    trim = null;
    ro?.disconnect();
    ro = undefined;
    const box = el;
    el = undefined;
    pressed = false;
    if (!box) return;
    box.removeEventListener("scroll", onScroll);
    for (const t of INPUTS) box.removeEventListener(t, reader);
    box.removeEventListener("pointerdown", press as EventListener);
    for (const t of ENDS) globalThis.removeEventListener?.(t, ended, { capture: true });
    for (const t of ["touchend", "touchcancel"] as const) globalThis.removeEventListener?.(t, lifted, { capture: true });
    globalThis.removeEventListener?.("blur", release);
    globalThis.removeEventListener?.("pointermove", moved as EventListener, { capture: true });
  };
  const attach = (box: HTMLElement) => {
    if (box === el) return;
    detach();
    el = box;
    box.addEventListener("scroll", onScroll, { passive: true });
    for (const t of INPUTS) box.addEventListener(t, reader, { passive: true });
    box.addEventListener("pointerdown", press as EventListener, { passive: true });
    for (const t of ENDS) globalThis.addEventListener?.(t, ended, { capture: true, passive: true });
    for (const t of ["touchend", "touchcancel"] as const) globalThis.addEventListener?.(t, lifted, { capture: true, passive: true });
    globalThis.addEventListener?.("blur", release, { passive: true });
    globalThis.addEventListener?.("pointermove", moved as EventListener, { capture: true, passive: true });
    // The box resized (its font, the sheet laid out, the window or the keyboard): held at its end, still there.
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => {
        if (stuck && !pressed) pin();
        else if (el) seen(el.scrollTop, el.scrollHeight, el.clientHeight);
      });
      ro.observe(box);
    }
    // At its end from the first frame, however much it printed before it was drawn.
    if (stuck) {
      pin();
      schedule();
    } else seen(box.scrollTop, box.scrollHeight, box.clientHeight);
  };
  return {
    get stuck() {
      return stuck;
    },
    get pressed() {
      return pressed;
    },
    attach,
    detach,
    appended: () => {
      if (trim) trimmed();
      schedule();
    },
    reset: () => {
      trim = null;
      set(true);
      if (el) {
        pin();
        schedule();
      }
    },
    trimming: () => {
      if (!el || (stuck && !pressed) || trim) return;
      const ref = el.lastElementChild as HTMLElement | null;
      if (ref) trim = { ref, at: ref.offsetTop, top: el.scrollTop };
    },
    onScroll,
    reader,
  };
}
