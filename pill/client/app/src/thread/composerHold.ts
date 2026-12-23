// The composers on screen, for what is opened over one (the ⌘K palette's "Add item to vault", the `/vault` picker's) and
// puts a chip back into it once done. A hold is taken while the composer has the focus and is good only for the draft it
// was taken on: the composer gone since, showing another draft, or taking words alone (a queued message edited), nothing
// is put in and no focus moves.

import type { Chip } from "./composerModel";

/** A composer as it says itself: read live, never kept. */
export interface HeldComposer {
  /** Its field, to tell whether the focus is in it. */
  field(): HTMLElement | undefined;
  /** The draft it shows. */
  draft(): string;
  /** Whether its words take chips now. */
  takesChips(): boolean;
  /** Puts a chip in where its caret last stood. */
  insert(chip: Chip): void;
  /** Gives its words the focus, the caret where it last stood. */
  focus(): void;
}

/** One composer, as it stood when something was opened over it. */
export interface ComposerHold {
  /** Puts the chip in at the caret; false when the composer is no longer there to take it. */
  attach(chip: Chip): boolean;
  /** Gives the words the focus back, if the composer still shows them. */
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

/** A hold on `c` as it is now. */
export function holdComposer(c: HeldComposer): ComposerHold {
  const draft = c.draft();
  const there = () => composers.has(c) && c.draft() === draft && !!c.field()?.isConnected;
  return {
    attach(chip) {
      if (!there() || !c.takesChips()) return false;
      c.insert(chip);
      return true;
    },
    focus() {
      if (there()) c.focus();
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
