// One clear layer over the whole window while an edge is dragged (the sidebar's, or a file panel's beside a thread):
// it keeps the resize pointer everywhere, selects no words, and keeps a page drawn in a frame (an HTML view, a PDF, an
// Office file) from taking the pointer. It is always in the page and only shown (`data-on`), never added or taken
// away mid-drag: a child added beside the main pane can restyle the whole pane under it (waves/active #30331).

import { createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";

/** How many drags show the shield now: two at once (a finger on each edge) each keep it up until both are over. */
const [held, setHeld] = createSignal(0, { ownedWrite: true });

/**
 * One drag's hold on the shield: shown once that drag has moved, hidden when it is over. Each holder counts once,
 * however often it says so, so hiding one drag's (or hiding one that never showed) never hides another's.
 */
export function shieldHolder(): (shown: boolean) => void {
  let mine = false;
  return (shown) => {
    if (shown === mine) return;
    mine = shown;
    setHeld((n) => Math.max(0, n + (shown ? 1 : -1)));
  };
}

/** The shield itself, drawn by the desktop frame (sidebar-ux.css `.sb-shield`). */
export function DragShield(): JSX.Element {
  return <div class="sb-shield" aria-hidden="true" data-on={held() > 0 ? "" : undefined} />;
}
