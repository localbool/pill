// The composers on screen, for what is opened over one (the ⌘K palette's "Add item to vault", the `/vault` picker's) and
// puts a chip back into it once done. A hold is taken while the composer has the focus and is good only for the draft it
// was taken on: the composer gone since, showing another draft, or taking words alone (a queued message edited), nothing
// is put in and no focus moves. It keeps the caret as it was taken: what closes over the composer hands it the focus back
// by itself, and the browser then puts the caret at its start.

import type { Chip } from "./composerModel";

/** A place in the words, or a run of them. */
export interface Caret {
  start: number;
  end: number;
}

/** A composer as it says itself: read live, never kept. */
export interface HeldComposer {
  /** Its field, to tell whether the focus is in it. */
  field(): HTMLElement | undefined;
  /** The draft it shows. */
  draft(): string;
  /** Whether its words take chips now. */
  takesChips(): boolean;
  /** Its words as they are now, chips and all. */
  words(): string;
  /** Where its caret stands, or last stood. */
  caret(): Caret | null;
  /** Puts a chip in at `at`, or where its caret last stood. */
  insert(chip: Chip, at: Caret | null): void;
  /** Gives its words the focus, the caret at `at`, or where it last stood. */
  focus(at: Caret | null): void;
}

/** One composer, as it stood when something was opened over it. */
export interface ComposerHold {
  /** Puts the chip in at the caret; false when the composer is no longer there to take it. */
  attach(chip: Chip): boolean;
  /** Gives the words the focus back once the page lets it, if the composer still shows them, the caret where it was. */
  focus(): void;
}

const composers = new Set<HeldComposer>();

/**
 * The composer a press just took the focus from: a tap on Search leaves the words before the palette opens (a finger
 * has no ⌘K), and is as much "from the composer" as the key. Good for the length of a press alone.
 */
let left: { c: HeldComposer; at: number } | null = null;
export const PRESS_MS = 1000;

/** Told as the focus leaves an element: remembers the composer it was in. */
export function noteFocusLeft(from: Element | null, at = Date.now()): void {
  for (const c of composers) if (from && c.field()?.contains(from)) left = { c, at };
}
const onFocusOut = (e: FocusEvent) => noteFocusLeft(e.target instanceof Element ? e.target : null);

/** Counts a composer as on screen until the returned call. */
export function registerComposer(c: HeldComposer): () => void {
  if (!composers.size && typeof document !== "undefined") document.addEventListener("focusout", onFocusOut, true);
  composers.add(c);
  return () => {
    composers.delete(c);
    if (left?.c === c) left = null;
    if (!composers.size && typeof document !== "undefined") document.removeEventListener("focusout", onFocusOut, true);
  };
}

/** The frames a hold waits for a closing sheet to let the page go: it is inert until then. */
const FOCUS_FRAMES = 90;

/** A hold on `c` as it is now. */
export function holdComposer(c: HeldComposer): ComposerHold {
  const draft = c.draft();
  // The caret alone, never a run selected: what is put in goes after those words, not over them.
  const mark = () => {
    const at = c.caret();
    return { words: c.words(), at: at && { start: at.end, end: at.end } };
  };
  let kept = mark();
  /** The caret kept, while the words are still the ones it was kept in. */
  const at = () => (c.words() === kept.words ? kept.at : null);
  const there = () => composers.has(c) && c.draft() === draft && !!c.field()?.isConnected;
  return {
    attach(chip) {
      if (!there() || !c.takesChips()) return false;
      c.insert(chip, at());
      kept = mark();
      return true;
    },
    focus() {
      // A key or a press meanwhile is the member's: the focus and the caret are theirs from then on.
      let theirs = false;
      const mine = () => void (theirs = true);
      window.addEventListener("keydown", mine, true);
      window.addEventListener("pointerdown", mine, true);
      const step = (left: number) => {
        const go = !theirs && there();
        // Asked again until the words have it: the caret is placed only once they do.
        if (go) c.focus(at());
        if (go && left > 0 && !c.field()?.contains(document.activeElement)) return void requestAnimationFrame(() => step(left - 1));
        window.removeEventListener("keydown", mine, true);
        window.removeEventListener("pointerdown", mine, true);
      };
      requestAnimationFrame(() => step(FOCUS_FRAMES));
    },
  };
}

/** The composer whose words have the focus, or had it until the press under way, and take chips; null when none. */
export function focusedComposer(at: Element | null = document.activeElement, now = Date.now()): ComposerHold | null {
  for (const c of composers) if (at && c.field()?.contains(at)) return c.takesChips() ? holdComposer(c) : null;
  const c = left && now - left.at <= PRESS_MS ? left.c : null;
  // Gone to the button pressed, or (Safari, which gives a button none) to the page: never from another field.
  return c && c.takesChips() && !at?.matches("input, textarea, [contenteditable]") ? holdComposer(c) : null;
}
