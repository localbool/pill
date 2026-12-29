// Whether the phone's list is drawn under a pane that moves: an edge swipe back (`shell/swipeBack.ts` `onPeek`), or a
// push from the list, which stays under the screen sliding in (`shell/spatialTransition.ts` `holdList`). The frame counts
// the rail and the column as shown (`App.tsx`, so their scroll is put back, or never lost).

import { createSignal, untrack } from "solid-js";

const [peek, setPeek] = createSignal<"swipe" | "push" | null>(null, { ownedWrite: true });
// Kept apart from `peek`: a push's start and end tell nothing that asks only about a swipe, so the list under the screen
// sliding in is not worked out again as the slide begins.
const [swipe, setSwipe] = createSignal(false, { ownedWrite: true });

/** Whether the phone's list is drawn under a swipe back or a push now. */
export const peeking = (): boolean => peek() !== null;

/** Whether it is a swipe back's peek: the dock is drawn under the pane with the list then (`Dock.tsx`). */
export const swipePeeking = (): boolean => swipe();

/** Starts a peek (a swipe's unless said) or ends one. Starting again while on keeps the first. */
export function setPeeking(on: boolean, by: "swipe" | "push" = "swipe"): void {
  if (on && untrack(peek) !== null) return;
  setPeek(on ? by : null);
  setSwipe(on && by === "swipe");
}
