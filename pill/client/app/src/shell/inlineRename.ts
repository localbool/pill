// Renaming a thread or discussion in place: from its row in the sidebar (a double-click, a double-tap, F2) or from its
// title in the thread's header. What is typed is sent as `thread.rename` only when it says something new; the hub's
// refusal comes back in plain words. The pieces here hold no view: the words typed, the taps, the keys.

import { send } from "../sync";
import "../i18n/catalogs/en/shell";
import { t } from "../i18n/t";
import { isImeComposing } from "../kit/ime";
import { plainWords } from "./refusals";

/** What a rename the hub refused says, in plain words. */
export const renameRefused = (): string => t("shell.rename.refused");

/**
 * Sends a thread's new title; the name is drawn at once and taken back if the hub refuses it. The promise holds the
 * refusal in plain words, or null once it is done.
 */
export function sendRename(thread: string, title: string): Promise<string | null> {
  try {
    return send("thread.rename", { thread, title })
      .answer.then((a) => (a.ok ? null : plainWords((a as { reason?: unknown }).reason, renameRefused())))
      .catch((e: unknown) => plainWords(e, renameRefused()));
  } catch (e) {
    return Promise.resolve(plainWords(e, renameRefused()));
  }
}

/** What a rename typed comes to: a title to send, or nothing (empty, or the name it has). */
export function renamed(typed: string, current: string): string | null {
  const title = typed.trim();
  if (!title || title === current.trim()) return null;
  return title;
}

/** A key pressed while an input method is still composing a word (Japanese, Chinese, an accent): not the field's. */
export const composing = isImeComposing;

/** Two taps this close in time (ms) and place (px) are a double-tap, of the row the first was on. */
export const DOUBLE_TAP_MS = 350;
export const DOUBLE_TAP_PX = 24;
/** After a double-tap, the browser's own `dblclick` for it (some fire one for a touch) is the same gesture. */
const SAME_GESTURE_MS = 600;

/** One tap let go: on which row, with what, where and when (the event's own `timeStamp`). */
export interface Tap {
  key: string;
  pointer: string;
  x: number;
  y: number;
  at: number;
}

/**
 * Tells a double-tap by a finger or a pen apart from two taps: the second within `DOUBLE_TAP_MS` of the first and
 * `DOUBLE_TAP_PX` of where it was, by the same kind of pointer. It is the first tap's row that is renamed: the first tap
 * opens its thread, which can move the list (a draft row, a row drawn anew), so what lies under the second may be
 * another row by then. A mouse is left to its own double-click; `dblclick` says whether one is a gesture of its own,
 * or the browser's echo of a double-tap that renamed already.
 */
export function doubleTaps(opts: { ms?: number; px?: number } = {}) {
  const ms = opts.ms ?? DOUBLE_TAP_MS;
  const px = opts.px ?? DOUBLE_TAP_PX;
  let last: Tap | null = null;
  let fired: { key: string; at: number } | null = null;
  return {
    /**
     * A tap let go (`key` null: not on a row). It makes a double-tap with the tap before when that one was on a row:
     * the tap before is given back, whose row it renames.
     */
    second(t: Omit<Tap, "key"> & { key: string | null }): Tap | null {
      if (t.pointer === "mouse") return (last = null), null;
      const before = last;
      last = t.key === null ? null : (t as Tap);
      if (!before || before.pointer !== t.pointer) return null;
      if (t.at - before.at > ms || t.at < before.at) return null;
      if (Math.hypot(t.x - before.x, t.y - before.y) > px) return null;
      last = null;
      fired = { key: before.key, at: t.at };
      return before;
    },
    /** A tap let go on a row; true when it makes a double-tap on that same row with the one before. */
    tap(t: Tap): boolean {
      return this.second(t)?.key === t.key;
    },
    /** A double-click on a row; true when it is a gesture of its own, not the echo of a double-tap that renamed. */
    dblclick(key: string, at: number): boolean {
      const echo = !!fired && fired.key === key && at - fired.at <= SAME_GESTURE_MS && at >= fired.at;
      fired = null;
      last = null;
      return !echo;
    },
    /** Forgets the tap before: the row was pressed for something else (a swipe, a sweep, an action). */
    reset(): void {
      last = null;
    },
  };
}

/**
 * The click the second press or tap of a rename makes, told apart from every other. `expect` says one may come: it is
 * the click right after the next `mouseUp` (within `ms`), in that release's own task, and `click` is true for it alone.
 * A release often makes no click (the row pressed gave way to its field), and on a busy page the timer that ends the
 * wait fires late, so whatever begins another gesture ends it first:
 * - a `pointerDown` is always a new press: nothing is waited for any more;
 * - a `mouseDown` ends only a wait whose release has come. A finger's tap is told at its `pointerup`, and the browser
 *   makes that same tap's mousedown, mouseup and click after it: what `expect` said still stands;
 * - a click with `detail` 0 is no pointer's (a key, a script, an assistive tool), so it is never the one.
 */
export function trailingClick(ms = 500) {
  let until = 0;
  let armed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const disarm = () => {
    clearTimeout(timer);
    armed = false;
  };
  return {
    expect(now: number): void {
      until = now + ms;
    },
    pointerDown(): void {
      disarm();
      until = 0;
    },
    mouseDown: disarm,
    mouseUp(now: number): void {
      const live = until > 0 && now <= until;
      until = 0;
      if (!live) return;
      disarm();
      armed = true;
      timer = setTimeout(disarm, 0);
    },
    /** Whether this click is the one to swallow. */
    click(detail: number): boolean {
      if (!armed || detail === 0) return false;
      disarm();
      return true;
    },
  };
}

/** How a rename in a field ended: `focus` when it ended by a key, and the focus goes back to what opened it. */
export interface RenameEnd {
  title: string | null;
  focus: boolean;
}

/**
 * The rename field's keys and blur, the same in the sidebar and the header. Enter saves, Escape leaves it as it was,
 * and leaving the field saves what it says; neither key counts while a word is being composed. Every key stays in the
 * field (the sidebar's Alt+arrows and the app's shortcuts never see it). `end` is called once, whichever comes first.
 */
export function bindRename(input: HTMLInputElement, current: () => string, end: (how: RenameEnd) => void): () => void {
  let done = false;
  const finish = (save: boolean, focus: boolean) => {
    if (done) return;
    done = true;
    end({ title: save ? renamed(input.value, current()) : null, focus });
  };
  const key = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (composing(e)) return;
    if (e.key === "Enter") {
      e.preventDefault();
      finish(true, true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      finish(false, true);
    }
  };
  // The window or the tab losing the focus (another app, another tab) is no leaving of the field: it is still open,
  // with what was typed, when the member comes back.
  const blur = () => {
    const doc = input.ownerDocument;
    if (doc && typeof doc.hasFocus === "function" && !doc.hasFocus()) return;
    finish(true, false);
  };
  input.addEventListener("keydown", key);
  input.addEventListener("blur", blur);
  return () => {
    done = true;
    input.removeEventListener("keydown", key);
    input.removeEventListener("blur", blur);
  };
}

/** Puts the caret in a rename field just drawn, its name selected: typing replaces it, the arrows edit it. */
export function focusRename(input: HTMLInputElement): void {
  input.focus({ preventScroll: true });
  input.select();
}

/**
 * Holds a name's box at its resting height while its words give way to a one-line field: a name wrapped to two lines
 * keeps its box, so nothing under it moves, and the field sits on its first line (the box's own alignment). Set on the
 * box itself, read as its own `height` (its `box-sizing`'s), so `min-height` gives back exactly that and nothing a
 * stylesheet says is overridden once it is let go; `on` false lets go. Gives back the height held, "" for none.
 */
export function holdRestHeight(el: HTMLElement | null | undefined, on: boolean): string {
  if (!el) return "";
  if (!on) el.style.removeProperty("min-height");
  else {
    const h = parseFloat(getComputedStyle(el).height);
    if (Number.isFinite(h) && h > 0) return (el.style.minHeight = `${h}px`);
  }
  return "";
}
