// A window that is seen leaving (Wave N9d): the kit's Sheet and Confirm, Settings' drawer and confirm, the model picker,
// Go to file.
// Each of them draws its body only while it is open (a body that reads what opened it is never drawn closed), so there
// is nothing left to move once it closes; a picture of it, taken as it closes, leaves in its stead (kit/motion.ts).

import { createEffect, onCleanup, untrack } from "solid-js";
import { leave } from "./motion";
import type { LeaveHow } from "./motion";

/** The scrim a library window stands on: drawn just before it, or none. */
export const ownScrim = (win: HTMLElement): HTMLElement | null => {
  const before = win.previousElementSibling;
  return before instanceof HTMLElement && before.matches(".u-scrim, .pdk, .veil") ? before : null;
};

/**
 * Watches a window: as `open()` turns false, or the window is unmade while open, its picture leaves. It decides nothing
 * and is read by nothing. The turn is seen in the effect's first half, which runs before anything of that change is
 * written to the page, so the window is still there as it was drawn.
 */
export function useLeaving(open: () => boolean, win: () => HTMLElement | null | undefined, how: () => LeaveHow, scrim: (win: HTMLElement) => HTMLElement | null = ownScrim): void {
  const go = () => {
    const w = win();
    if (w) leave(w, how(), scrim(w));
  };
  let was = false;
  createEffect(
    () => {
      const o = open();
      if (was && !o) untrack(go);
      return (was = o);
    },
    () => {},
  );
  onCleanup(() => {
    if (was) untrack(go);
    was = false;
  });
}
