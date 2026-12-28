// When a tooltip comes and goes (wiki design-system-and-ux/tooltips, section 5), over a clock and a stage it is handed, so
// a test runs it with no page. An icon's tip waits for a rest; the next icon's, while one is up or just gone, does not;
// a text's always waits, from the pointer's last move on it: a pointer on its way over words is not asking. A press or Escape keeps it away until the pointer leaves that control.

/** An icon's tip, from cold. */
export const ICON_MS = 300;
/** A text's or a time's, once the pointer is still. */
export const TEXT_MS = 450;
/** How long after an icon's tip closed the next one still comes at once. */
export const WARM_MS = 300;
/** How long a tip outlives the pointer leaving, so the pointer can move onto it (WCAG 1.4.13). */
export const LEAVE_MS = 100;

export interface Timed {
  el: unknown;
  icon: boolean;
  /** Its words are on the screen already: the browser's tip is kept quiet, and none of Pill's comes. */
  shown?: boolean;
  /** It comes at once (the rail). */
  now?: boolean;
}

export type By = "pointer" | "keyboard";

export interface TipStage<T extends Timed> {
  /** Draws it; false when it may not be (its control gone, inert, its menu open). `still`: with no motion. */
  open(tip: T, how: { by: By; still: boolean }): boolean;
  close(): void;
  /** Keeps the browser's own tip from coming too, and lets it be again. */
  quiet(tip: T): void;
  unquiet(): void;
}

export interface TipClock {
  now(): number;
  after(ms: number, run: () => void): unknown;
  stop(timer: unknown): void;
}

export function tipTiming<T extends Timed>(stage: TipStage<T>, clock: TipClock) {
  let up: { tip: T; by: By } | null = null;
  /** What the pointer rests on, and the wait it started. */
  let over: T | null = null;
  let waiting: unknown = null;
  let leaving: unknown = null;
  /** Pressed, or closed by Escape: nothing more until the pointer leaves it. */
  let barred: unknown = null;
  /** The browser's own tip is quiet on it too, from the pointer's next move there. */
  let hushed = false;
  /** When the last icon's tip closed by itself. */
  let iconAt = -Infinity;

  const stopWaiting = () => {
    if (waiting !== null) clock.stop(waiting);
    waiting = null;
  };
  const stay = () => {
    if (leaving !== null) clock.stop(leaving);
    leaving = null;
  };
  const drop = (warm: boolean) => {
    stay();
    if (!up) return;
    iconAt = warm && up.tip.icon ? clock.now() : -Infinity;
    up = null;
    stage.close();
  };
  const show = (tip: T, by: By, still: boolean) => {
    stopWaiting();
    stay();
    if (stage.open(tip, { by, still })) up = { tip, by };
    else drop(false);
  };

  const hush = (tip: T) => {
    hushed = true;
    stage.quiet(tip);
  };
  const wait = (tip: T) => {
    stopWaiting();
    waiting = clock.after(tip.icon ? ICON_MS : TEXT_MS, () => {
      waiting = null;
      // Where in the control the pointer is by now.
      const at = over ?? tip;
      stage.quiet(at);
      show(at, "pointer", false);
    });
  };

  return {
    /** The pointer is on `tip`'s control, or on nothing that has one. */
    point(tip: T | null): void {
      if (barred !== null && tip?.el !== barred) barred = null;
      if (tip && tip.el === barred) {
        over = tip;
        hush(tip);
        return;
      }
      const same = !!tip && tip.el === over?.el;
      over = tip;
      if (!tip) {
        stopWaiting();
        if (up?.by === "pointer") leaving ??= clock.after(LEAVE_MS, () => ((leaving = null), drop(true), stage.unquiet()));
        else stage.unquiet();
        return;
      }
      if (up && up.tip.el === tip.el) {
        stay();
        up.by = "pointer";
        stage.quiet(tip);
        return;
      }
      if (tip.shown) {
        // At once, not after a wait: with no tip to open, nothing is drawn again, and a browser then keeps to the words it
        // read as the pointer came to rest.
        stopWaiting();
        drop(true);
        stage.quiet(tip);
        return;
      }
      if (same && waiting !== null) return;
      stopWaiting();
      const warm = tip.icon && (up?.tip.icon === true || clock.now() - iconAt < WARM_MS);
      if (tip.now || warm) {
        stage.quiet(tip);
        show(tip, "pointer", true);
        return;
      }
      drop(true);
      // The last one's titles go back. This one's stay as the app wrote them until its tip comes, before the browser's would.
      stage.unquiet();
      wait(tip);
    },
    /** The pointer moved, on what it was on already. */
    moved(): void {
      if (over && over.el === barred && !hushed) hush(over);
      if (waiting !== null && over && !over.icon) wait(over);
    },
    /** The pointer is on the tip itself: it stays. */
    hold: stay,
    /** The keyboard moved the focus onto `tip`'s control, or onto nothing that has one. */
    focus(tip: T | null): void {
      if (tip && !tip.shown) return show(tip, "keyboard", true);
      drop(false);
      if (!over) stage.unquiet();
    },
    /** Closes at once, and the next one waits as from cold. `bar`: none for this control until the pointer leaves it. */
    shut(bar = false): void {
      if (bar) barred = over?.el ?? up?.tip.el ?? null;
      hushed = false;
      stopWaiting();
      drop(false);
      stage.unquiet();
    },
    up: (): { tip: T; by: By } | null => up,
  };
}
